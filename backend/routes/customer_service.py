
import json
import time
from datetime import date, datetime, timedelta, timezone
from statistics import median
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from auth import require_section
from config import settings
from database import get_db
from services import freshdesk_service
from services import customer_service_ai
import requests as http_requests

router = APIRouter(prefix="/api/customer-service", tags=["customer-service"])

# ── In-memory conversation cache ──────────────────────────────────
# Structure: {ticket_id: {"convs": [...], "fetched_at": float, "status": int}}
# - Open/Pending (status 2,3,6,7): TTL = 5 minutes
# - Resolved/Closed (status 4,5): cached indefinitely (conversations won't change)
_conv_cache: dict[int, dict] = {}
_OPEN_CONV_TTL = 300  # 5 minutes for open tickets


# ── Promotional/system subject keywords — exclude from inbound emails ──
_PROMO_SUBJECT_KEYWORDS = {
    "sale", "promo", "promotion", "discount", "off today", "off now",
    "newsletter", "marketing", "advertisement", "ad ", "coupon",
    "no-reply", "noreply", "mailer-daemon", "postmaster",
    "automatic reply", "auto reply", "delivery status", "undelivered",
    "mail delivery", "notification", "inventory update",
    "approved as", "business manager", "partner request",
    "wholesale account", "wholesale customer",
    "shopify authentication", "chatgpt", "openai",
    "login code", "connexion", "your first 60 days",
    "harpers bazaar", "featured in", "worn by",
    "complimentary shipping", "pr angles", "upwork",
    "fashionite", "consignment", "invoice receipt",
    "amazon.com", "gym king", "selfridges",
    "private meeting",
}

# Agents who shouldn't appear in the employee performance list (managers /
# admin accounts, not active support agents). Excluded from /employees only —
# their tickets, agent_name on tickets, etc. still flow through everywhere else.
EXCLUDED_AGENT_NAMES: set[str] = {"Frank Hernandez", "Judith Somekh"}

# Freshdesk's default "Customer Service" type is a catch-all assigned when no
# specific category was picked. On a CS-only dashboard this is meaningless
# noise — every ticket is already a customer-service ticket. We hide this
# value from category breakdowns and dropdowns, but the tickets themselves
# still show up in the ticket list.
EXCLUDED_CATEGORIES: set[str] = {"Customer Service"}


def _ai_ttl_modifier() -> str:
    """SQLite datetime modifier — 48h cache for insights (patterns don't change hourly)."""
    return "-48 hours"


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso_days_ago(days: int) -> str:
    return (_now() - timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")


def _ticket_window(days: int, date_from: str | None, date_to: str | None) -> tuple[str, str | None]:
    """Use an exclusive next-day bound so fractional seconds on the end day count."""
    try:
        start = date.fromisoformat(date_from) if date_from else None
        end = date.fromisoformat(date_to) if date_to else None
        if (start and start.isoformat() != date_from) or (end and end.isoformat() != date_to):
            raise ValueError
        if start and end and start > end:
            raise ValueError
        until = (end + timedelta(days=1)).isoformat() if end else None
    except (ValueError, OverflowError):
        raise HTTPException(status_code=400, detail="Supply valid YYYY-MM-DD dates with date_from <= date_to")
    return start.isoformat() if start else _iso_days_ago(days), until


def _ticket_time_filter(column: str, since: str, until: str | None) -> tuple[str, list[str]]:
    clause, params = f"{column} >= ?", [since]
    if until is not None:
        clause += f" AND {column} < ?"
        params.append(until)
    return clause, params


# ── Sync ──────────────────────────────────────────────────────

@router.post("/sync")
async def sync_now(
    bg: BackgroundTasks,
    lookback_days: int | None = None,
    user: dict = Depends(require_section("customer_service", need_edit=True)),
):
    """Trigger a sync in the background. Returns immediately."""
    bg.add_task(freshdesk_service.sync_all, lookback_days)
    return {"queued": True, "message": "Sync started in background"}


@router.get("/sync/status")
async def sync_status(user: dict = Depends(require_section("customer_service"))):
    return {"last_sync": freshdesk_service.last_sync_status()}


# ── Overview KPIs ─────────────────────────────────────────────

def _compute_csat(conn, since: str, until: str | None = None) -> tuple[float | None, str | None, int]:
    """
    Return (csat_score_pct, source, sample_size).
    - "freshdesk" if real survey ratings exist in window
    - "ai-sentiment" if a recent cached estimate exists
    - (None, None, 0) if neither
    """
    clause, params = _ticket_time_filter("created_at", since, until)
    row = conn.execute(
        f"""
        SELECT
            SUM(CASE WHEN csat_rating >= 100 THEN 1 ELSE 0 END) AS positive,
            COUNT(csat_rating) AS rated
          FROM freshdesk_tickets
         WHERE {clause} AND csat_rating IS NOT NULL
        """,
        params,
    ).fetchone()
    rated = (row["rated"] if row else 0) or 0
    if rated > 0:
        positive = row["positive"] or 0
        return round(positive / rated * 100, 1), "freshdesk", rated

    # The global cached AI estimate has no historical date range attached.
    if until is not None:
        return None, None, 0

    # Fallback — most recent cached AI CSAT estimate (TTL = CS_AI_CACHE_HOURS)
    est = conn.execute(
        """
        SELECT payload FROM cs_ai_insights
         WHERE window_days = -1
           AND generated_at >= datetime('now', ?)
         ORDER BY id DESC LIMIT 1
        """,
        (_ai_ttl_modifier(),),
    ).fetchone()
    if est:
        data = json.loads(est["payload"])
        return data.get("csat_score"), "ai-sentiment", data.get("sample_count") or 0
    return None, None, 0


@router.get("/overview")
def overview(
    days: int = Query(30, ge=1, le=365),
    date_from: str | None = None,
    date_to: str | None = None,
    user: dict = Depends(require_section('customer_service', need_sub_view='can_sub_view_customer_service_overview')),
):
    """Aggregate KPIs over the last `days` window."""
    since, until = _ticket_window(days, date_from, date_to)
    created_clause, created_params = _ticket_time_filter("created_at", since, until)
    response_clause, response_params = _ticket_time_filter("first_responded_at", since, until)
    resolved_clause, resolved_params = _ticket_time_filter("resolved_at", since, until)
    today_start = date_to or _now().strftime("%Y-%m-%d")

    with get_db() as conn:
        kpis = conn.execute(
            f"""
            SELECT
                COUNT(*)                                             AS total_tickets,
                SUM(CASE WHEN status IN (4,5) THEN 1 ELSE 0 END)     AS solved_tickets,
                SUM(CASE WHEN status IN (2,3,6,7) THEN 1 ELSE 0 END) AS open_tickets,
                AVG(first_response_secs)                             AS avg_first_response_secs,
                AVG(resolution_secs)                                 AS avg_resolution_secs,
                SUM(CASE WHEN substr(created_at,1,10)=? THEN 1 ELSE 0 END) AS today_count,
                SUM(CASE WHEN substr(resolved_at,1,10)=? THEN 1 ELSE 0 END) AS solved_today
              FROM freshdesk_tickets
             WHERE {created_clause}
            """,
            [today_start, today_start, *created_params],
        ).fetchone()

        active_agents = conn.execute(
            "SELECT COUNT(*) AS c FROM freshdesk_agents WHERE active = 1"
        ).fetchone()["c"]

        # Volume trend
        trend = conn.execute(
            f"""
            SELECT substr(created_at,1,10) AS day, COUNT(*) AS count
              FROM freshdesk_tickets
             WHERE {created_clause}
             GROUP BY day
             ORDER BY day ASC
            """,
            created_params,
        ).fetchall()

        # Response/Resolution clock-time series — for each day, the MEDIAN
        # time-of-day (minutes since midnight UTC) when first responses /
        # resolutions actually happened. Answers "what time of day does the
        # team typically respond / resolve?" rather than "how long did it take".
        rt_rows = conn.execute(
            f"""
            SELECT first_responded_at, resolved_at
              FROM freshdesk_tickets
             WHERE ({response_clause}) OR ({resolved_clause})
            """,
            [*response_params, *resolved_params],
        ).fetchall()

        def _tod_mins(iso: str | None) -> int | None:
            """Minutes since midnight UTC from an ISO timestamp, or None."""
            if not iso or len(iso) < 16:
                return None
            try:
                return int(iso[11:13]) * 60 + int(iso[14:16])
            except (ValueError, IndexError):
                return None

        fr_buckets: dict[str, list[int]] = {}
        res_buckets: dict[str, list[int]] = {}
        for r in rt_rows:
            fr_at = r["first_responded_at"]
            if fr_at and fr_at >= since and (until is None or fr_at < until):
                tod = _tod_mins(fr_at)
                if tod is not None:
                    fr_buckets.setdefault(fr_at[:10], []).append(tod)
            res_at = r["resolved_at"]
            if res_at and res_at >= since and (until is None or res_at < until):
                tod = _tod_mins(res_at)
                if tod is not None:
                    res_buckets.setdefault(res_at[:10], []).append(tod)

        all_days = sorted(set(fr_buckets) | set(res_buckets))
        rt_trend = []
        for day in all_days:
            fr = fr_buckets.get(day, [])
            res = res_buckets.get(day, [])
            rt_trend.append({
                "day": day,
                "first_response_clock_mins": int(median(fr))  if fr  else None,
                "resolution_clock_mins":     int(median(res)) if res else None,
                "first_response_count": len(fr),
                "resolution_count": len(res),
            })

        csat_score, csat_source, csat_sample = _compute_csat(conn, since, until)

    k = dict(kpis or {})
    return {
        "window_days": days,
        "kpis": {
            "total_tickets": k.get("total_tickets") or 0,
            "solved_tickets": k.get("solved_tickets") or 0,
            "open_tickets": k.get("open_tickets") or 0,
            "avg_first_response_secs": int(k["avg_first_response_secs"]) if k.get("avg_first_response_secs") else None,
            "avg_resolution_secs": int(k["avg_resolution_secs"]) if k.get("avg_resolution_secs") else None,
            "csat_score": csat_score,
            "csat_source": csat_source,
            "csat_sample_size": csat_sample,
            "active_agents": active_agents,
            "solved_today": k.get("solved_today") or 0,
            "tickets_today": k.get("today_count") or 0,
        },
        "trend": [{"date": r["day"], "count": r["count"]} for r in trend],
        "response_time_trend": [
            {
                "date": r["day"],
                # Median minutes-since-midnight UTC. Frontend renders as HH:MM.
                "first_response_clock_mins": r["first_response_clock_mins"],
                "resolution_clock_mins":     r["resolution_clock_mins"],
                "first_response_count": r["first_response_count"],
                "resolution_count": r["resolution_count"],
            }
            for r in rt_trend
        ],
    }


# ── Per-employee cards ────────────────────────────────────────

@router.get("/employees")
def employees(
    days: int = Query(30, ge=1, le=365),
    date_from: str | None = None,
    date_to: str | None = None,
    user: dict = Depends(require_section("customer_service", need_sub_view="can_sub_view_customer_service_overview")),
):
    """Per-agent performance: assigned, resolved, open, response/resolution times, escalation %."""
    since, until = _ticket_window(days, date_from, date_to)
    created_clause, created_params = _ticket_time_filter("t.created_at", since, until)
    with get_db() as conn:
        rows = conn.execute(
            f"""
            SELECT
                a.id                                                  AS agent_id,
                a.name                                                AS name,
                a.email                                               AS email,
                a.avatar_url                                          AS avatar_url,
                a.active                                              AS active,
                COUNT(t.id)                                           AS total_assigned,
                SUM(CASE WHEN t.status IN (4,5) THEN 1 ELSE 0 END)    AS resolved,
                SUM(CASE WHEN t.status IN (2,3,6,7) THEN 1 ELSE 0 END) AS open_count,
                AVG(t.first_response_secs)                            AS avg_first_response_secs,
                AVG(t.resolution_secs)                                AS avg_resolution_secs,
                SUM(CASE WHEN t.escalated = 1 THEN 1 ELSE 0 END)      AS escalated_count,
                SUM(CASE WHEN t.csat_rating >= 100 THEN 1 ELSE 0 END) AS csat_positive,
                COUNT(t.csat_rating)                                  AS csat_rated
              FROM freshdesk_agents a
              LEFT JOIN freshdesk_tickets t
                     ON t.agent_id = a.id
                    AND {created_clause}
             GROUP BY a.id, a.name, a.email, a.avatar_url, a.active
             ORDER BY total_assigned DESC, a.name ASC
            """,
            created_params,
        ).fetchall()

    # Fallback: per-agent AI CSAT estimate (only used when real CSAT missing)
    ai_csat_by_name: dict[str, dict] = {}
    with get_db() as conn:
        est_row = conn.execute(
            f"""
            SELECT payload FROM cs_ai_insights
             WHERE window_days = -2 AND ? IS NULL
               AND generated_at >= datetime('now', ?)
             ORDER BY id DESC LIMIT 1
            """,
            (until, _ai_ttl_modifier()),
        ).fetchone()
    if est_row:
        try:
            est = json.loads(est_row["payload"])
            for a in est.get("per_agent", []) or []:
                if a.get("name"):
                    ai_csat_by_name[a["name"]] = a
        except Exception:
            pass

    employees = []
    for r in rows:
        total = r["total_assigned"] or 0
        # Hide managers/admins and agents with no activity in the window.
        if r["name"] in EXCLUDED_AGENT_NAMES:
            continue
        if total == 0:
            continue
        resolved = r["resolved"] or 0
        escalated = r["escalated_count"] or 0
        csat_rated = r["csat_rated"] or 0

        if csat_rated > 0:
            csat_score = round((r["csat_positive"] or 0) / csat_rated * 100, 1)
            csat_source = "freshdesk"
            csat_sample = csat_rated
        elif r["name"] in ai_csat_by_name:
            ai = ai_csat_by_name[r["name"]]
            csat_score = ai.get("csat_score")
            csat_source = "ai-sentiment"
            csat_sample = ai.get("sample_count") or 0
        else:
            csat_score = None
            csat_source = None
            csat_sample = 0

        employees.append({
            "agent_id": r["agent_id"],
            "name": r["name"],
            "email": r["email"],
            "avatar_url": r["avatar_url"],
            "active": bool(r["active"]),
            "total_assigned": total,
            "resolved": resolved,
            "open": r["open_count"] or 0,
            "avg_first_response_secs": int(r["avg_first_response_secs"]) if r["avg_first_response_secs"] else None,
            "avg_resolution_secs": int(r["avg_resolution_secs"]) if r["avg_resolution_secs"] else None,
            "csat_score": csat_score,
            "csat_source": csat_source,
            "csat_sample_size": csat_sample,
            "resolution_rate": round(resolved / total * 100, 1) if total else 0,
            "escalation_rate": round(escalated / total * 100, 1) if total else 0,
        })
    return {"window_days": days, "employees": employees}


# ── Ticket list ───────────────────────────────────────────────

_SORT_CLAUSES: dict[str, str] = {
    # Default — most recent first
    "all":               "ORDER BY created_at DESC",
    # Groups same category together, newest in each group first
    "by-category":       "ORDER BY COALESCE(category, 'Uncategorized') ASC, created_at DESC",
    # Urgent → High → Medium → Low (Freshdesk: 4 > 3 > 2 > 1)
    "by-priority":       "ORDER BY priority DESC, created_at DESC",
    # Group tickets by the hour-of-day they were created
    "peak-hours":        "ORDER BY CAST(substr(created_at, 12, 2) AS INTEGER) ASC, created_at DESC",
    # Newest day first, latest tickets within each day
    "daily-trends":      "ORDER BY substr(created_at,1,10) DESC, created_at DESC",
    # Longest resolutions first — surfaces problem tickets
    "resolution-trends": "ORDER BY resolution_secs DESC NULLS LAST, created_at DESC",
    # Escalated only (also adds a WHERE clause — handled below)
    "most-escalated":    "ORDER BY created_at DESC",
    # Opened date sorts
    "opened_desc":       "ORDER BY created_at DESC",
    "opened_asc":        "ORDER BY created_at ASC",
    # Closed date sorts (falling back to resolved_at if closed_at is null)
    "closed_desc":       "ORDER BY COALESCE(closed_at, resolved_at) DESC NULLS LAST",
    "closed_asc":        "ORDER BY COALESCE(closed_at, resolved_at) ASC NULLS LAST",
}


@router.get("/tickets")
def list_tickets(
    days: int = Query(30, ge=1, le=365),
    date_from: str | None = None,
    date_to: str | None = None,
    status: int | None = None,
    priority: int | None = None,
    category: str | None = None,
    agent_id: int | None = None,
    source: int | None = None,
    exclude_tags: str | None = None,
    group_name: str | None = None,
    support_email: str | None = None,
    sort: str = Query("all"),
    limit: int = Query(100, ge=1, le=500),
    offset: int = 0,
    user: dict = Depends(require_section("customer_service")),
):
    since, until = _ticket_window(days, date_from, date_to)
    clause, params = _ticket_time_filter("created_at", since, until)
    where = [clause]
    if status is not None:
        where.append("status = ?"); params.append(status)
    if priority is not None:
        where.append("priority = ?"); params.append(priority)
    if category and category != "All":
        where.append("COALESCE(category, 'Uncategorized') = ?")
        params.append(category)
    if agent_id is not None:
        where.append("agent_id = ?"); params.append(agent_id)
    if source is not None:
        where.append("source = ?"); params.append(source)
    if exclude_tags:
        tags_list = [t.strip() for t in exclude_tags.split(",") if t.strip()]
        for tag in tags_list:
            where.append("(tags IS NULL OR tags NOT LIKE ?)")
            params.append(f"%{tag}%")
    # Enforce strictly INBOUND emails (must have a valid support_email / email_config_id)
    where.append("support_email IS NOT NULL AND support_email != ''")

    if group_name is not None:
        where.append("group_name = ?"); params.append(group_name)
    if support_email:
        where.append("support_email = ?"); params.append(support_email)
    # "Most escalated" view adds an extra WHERE clause
    if sort == "most-escalated":
        where.append("escalated = 1")
    # Exclude automated/promotional subjects for email source tickets
    if source == 1:  # email source only
        for kw in [
            "sale", "promo", "promotion", "newsletter", "no-reply", "noreply",
            "automatic reply", "delivery status", "undelivered", "mail delivery",
            "notification", "approved as", "login code", "inventory update",
        ]:
            where.append("LOWER(COALESCE(subject,'')) NOT LIKE ?")
            params.append(f"%{kw}%")

    order_clause = _SORT_CLAUSES.get(sort, _SORT_CLAUSES["all"])
    where_sql = " AND ".join(where)

    with get_db() as conn:
        total = conn.execute(
            f"SELECT COUNT(*) AS c FROM freshdesk_tickets WHERE {where_sql}",
            params,
        ).fetchone()["c"]
        rows = conn.execute(
            f"""
            SELECT id, subject, status, status_label, priority_label, category,
                   agent_name, created_at, resolved_at, closed_at,
                   first_response_secs, resolution_secs,
                   requester_email, support_email, group_name, tags, source
              FROM freshdesk_tickets
             WHERE {where_sql}
             {order_clause}
             LIMIT ? OFFSET ?
            """,
            [*params, limit, offset],
        ).fetchall()
    return {
        "total": total,
        "limit": limit,
        "offset": offset,
        "sort": sort,
        "category_filter": category,
        "tickets": [dict(r) for r in rows],
    }


@router.get("/tickets/{ticket_id}/conversations")
def ticket_conversations(
    ticket_id: int,
    force_refresh: bool = Query(False),
    user: dict = Depends(require_section("customer_service")),
):
    """Fetch live conversations for a ticket from Freshdesk.
    
    Cache strategy:
    - Open/Pending tickets: 5-min TTL cache. Always returns full history (old+new).
    - Closed/Resolved tickets: cached indefinitely (no new messages possible).
    - force_refresh=true: clears cache entry and fetches fresh regardless.
    """
    domain = settings.FRESHDESK_DOMAIN
    if not domain:
        raise HTTPException(503, "Freshdesk not configured")
    if not domain.startswith("https://"):
        domain = f"https://{domain}"
    auth = (settings.FRESHDESK_API_KEY, "X")

    # Look up ticket info from DB to get the initial message and determine cache strategy
    with get_db() as conn:
        t_row = conn.execute(
            "SELECT status, description_text, requester_email, created_at FROM freshdesk_tickets WHERE id = ?", (ticket_id,)
        ).fetchone()
    ticket_status = t_row["status"] if t_row else None
    is_closed = ticket_status in (4, 5)  # resolved or closed

    initial_msg = None
    if t_row and t_row["description_text"]:
        initial_msg = {
            "id": f"initial-{ticket_id}",
            "ticket_id": ticket_id,
            "is_agent": False,
            "author_name": t_row["requester_email"] or "Customer",
            "body_text": t_row["description_text"],
            "created_at": t_row["created_at"],
            "incoming": True,
        }

    # Check cache (unless force_refresh)
    now = time.time()
    cached = _conv_cache.get(ticket_id)
    if not force_refresh and cached:
        if is_closed:
            # Closed tickets: serve cached forever
            return {"ticket_id": ticket_id, "conversations": cached["convs"], "from_cache": True}
        else:
            # Open tickets: serve if within TTL
            if now - cached["fetched_at"] < _OPEN_CONV_TTL:
                return {"ticket_id": ticket_id, "conversations": cached["convs"], "from_cache": True}

    # Cache miss or force_refresh — fetch from Freshdesk
    if force_refresh and ticket_id in _conv_cache:
        del _conv_cache[ticket_id]

    try:
        resp = http_requests.get(
            f"{domain}/api/v2/tickets/{ticket_id}/conversations",
            auth=auth, params={"per_page": 100}, timeout=20,
        )
        if resp.status_code != 200:
            raise HTTPException(502, f"Freshdesk returned {resp.status_code}")
        data = resp.json()
        conversations = []
        for msg in data:
            # Skip: private notes, automations, bot messages
            if msg.get("private"):
                continue
            if msg.get("source") == 2:  # automation source
                continue
            if msg.get("automation_id"):
                continue
            # Determine if this is an agent or customer message
            # incoming=True  → customer sent it
            # incoming=False → agent sent it (outgoing reply)
            is_incoming = msg.get("incoming", False)
            support_agent = msg.get("support_agent") or {}
            is_agent = bool(support_agent) or (not is_incoming and msg.get("user_type") == "agent")

            # Build author name
            if is_agent:
                contact = (support_agent.get("contact") or support_agent) or {}
                author_name = contact.get("name") or ""
            else:
                author_name = (
                    msg.get("from_email")
                    or (msg.get("requester") or {}).get("email")
                    or "Customer"
                )

            conversations.append({
                "id": msg.get("id"),
                "ticket_id": ticket_id,
                "is_agent": is_agent,
                "author_name": author_name or ("Agent" if is_agent else "Customer"),
                "body_text": msg.get("body_text", "") or "",
                "created_at": msg.get("created_at"),
                "incoming": is_incoming,
            })

        # Prepend initial message if exists
        if initial_msg:
            conversations.insert(0, initial_msg)

        # Store in cache
        _conv_cache[ticket_id] = {
            "convs": conversations,
            "fetched_at": now,
            "status": ticket_status,
        }
        return {"ticket_id": ticket_id, "conversations": conversations, "from_cache": False}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(502, f"Failed to fetch conversations: {e}")


class TicketReply(BaseModel):
    body: str = Field(min_length=1, max_length=100_000)


class TicketUpdate(BaseModel):
    status: int | None = Field(default=None, ge=2, le=6)
    priority: int | None = Field(default=None, ge=1, le=4)


def _ticket_for_inbox(ticket_id: int) -> dict | None:
    """Return the same ticket shape used by the inbox after a mutation."""
    with get_db() as conn:
        row = conn.execute(
            """SELECT id, subject, status, status_label, priority_label, category,
                      agent_name, created_at, resolved_at, closed_at,
                      first_response_secs, resolution_secs, requester_email,
                      support_email, group_name, tags, source
                 FROM freshdesk_tickets WHERE id = ?""",
            (ticket_id,),
        ).fetchone()
    return dict(row) if row else None


@router.post("/tickets/{ticket_id}/reply")
def reply_to_ticket(
    ticket_id: int,
    data: TicketReply,
    user: dict = Depends(require_section("customer_service", need_edit=True)),
):
    """Send a public reply through Freshdesk and invalidate the conversation cache."""
    domain = settings.FRESHDESK_DOMAIN
    if not domain or not settings.FRESHDESK_API_KEY:
        raise HTTPException(503, "Freshdesk is not configured")
    if not domain.startswith("https://"):
        domain = f"https://{domain}"
    with get_db() as conn:
        exists = conn.execute("SELECT 1 FROM freshdesk_tickets WHERE id = ?", (ticket_id,)).fetchone()
    if not exists:
        raise HTTPException(404, "Ticket not found")
    try:
        response = http_requests.post(
            f"{domain}/api/v2/tickets/{ticket_id}/reply",
            auth=(settings.FRESHDESK_API_KEY, "X"),
            json={"body": data.body},
            timeout=30,
        )
        if response.status_code not in (200, 201):
            raise HTTPException(502, f"Freshdesk returned {response.status_code}")
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(502, f"Failed to send Freshdesk reply: {exc}")
    _conv_cache.pop(ticket_id, None)
    return {"ticket_id": ticket_id, "sent": True}


@router.patch("/tickets/{ticket_id}")
def update_ticket(
    ticket_id: int,
    data: TicketUpdate,
    user: dict = Depends(require_section("customer_service", need_edit=True)),
):
    """Update operational ticket fields in Freshdesk and mirror them locally."""
    changes = data.model_dump(exclude_none=True)
    if not changes:
        raise HTTPException(400, "At least one ticket field is required")
    domain = settings.FRESHDESK_DOMAIN
    if not domain or not settings.FRESHDESK_API_KEY:
        raise HTTPException(503, "Freshdesk is not configured")
    if not domain.startswith("https://"):
        domain = f"https://{domain}"
    with get_db() as conn:
        exists = conn.execute("SELECT 1 FROM freshdesk_tickets WHERE id = ?", (ticket_id,)).fetchone()
    if not exists:
        raise HTTPException(404, "Ticket not found")
    try:
        response = http_requests.put(
            f"{domain}/api/v2/tickets/{ticket_id}",
            auth=(settings.FRESHDESK_API_KEY, "X"),
            json=changes,
            timeout=30,
        )
        if response.status_code != 200:
            raise HTTPException(502, f"Freshdesk returned {response.status_code}")
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(502, f"Failed to update Freshdesk ticket: {exc}")

    status = changes.get("status")
    priority = changes.get("priority")
    status_labels = {2: "Open", 3: "Pending", 4: "Resolved", 5: "Closed", 6: "Waiting"}
    priority_labels = {1: "Low", 2: "Medium", 3: "High", 4: "Urgent"}
    with get_db(write=True) as conn:
        if status is not None:
            conn.execute(
                """UPDATE freshdesk_tickets
                      SET status = ?, status_label = ?,
                          resolved_at = CASE WHEN ? IN (4, 5) THEN COALESCE(resolved_at, datetime('now')) ELSE resolved_at END,
                          closed_at = CASE WHEN ? = 5 THEN COALESCE(closed_at, datetime('now')) ELSE closed_at END,
                          updated_at = datetime('now'), synced_at = datetime('now')
                    WHERE id = ?""",
                (status, status_labels[status], status, status, ticket_id),
            )
        if priority is not None:
            conn.execute(
                "UPDATE freshdesk_tickets SET priority = ?, priority_label = ?, updated_at = datetime('now'), synced_at = datetime('now') WHERE id = ?",
                (priority, priority_labels[priority], ticket_id),
            )
    ticket = _ticket_for_inbox(ticket_id)
    return {"ticket": ticket}


@router.get("/support-emails")
def list_support_emails(
    user: dict = Depends(require_section("customer_service")),
):
    """Distinct support_email values — drives the 'Our Mail' filter dropdown."""
    with get_db() as conn:
        rows = conn.execute(
            """SELECT DISTINCT support_email FROM freshdesk_tickets
               WHERE support_email IS NOT NULL AND support_email != ''
               ORDER BY support_email ASC"""
        ).fetchall()
    return [r["support_email"] for r in rows]


# ── Analytics breakdowns ──────────────────────────────────────

@router.get("/group-names")
def list_group_names(
    user: dict = Depends(require_section("customer_service")),
):
    """Distinct group_name values present in freshdesk_tickets."""
    with get_db() as conn:
        rows = conn.execute(
            "SELECT DISTINCT group_name FROM freshdesk_tickets WHERE group_name IS NOT NULL AND group_name != '' ORDER BY group_name ASC"
        ).fetchall()
    return [r["group_name"] for r in rows]


@router.get("/categories")
def categories(
    days: int = Query(30, ge=1, le=365),
    date_from: str | None = None,
    date_to: str | None = None,
    user: dict = Depends(require_section("customer_service")),
):
    """Distinct categories present in the window — drives the Tickets tab dropdown."""
    since = date_from if date_from else _iso_days_ago(days)
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT COALESCE(category, 'Uncategorized') AS category, COUNT(*) AS count
              FROM freshdesk_tickets
             WHERE created_at >= ?
             GROUP BY category
             ORDER BY count DESC
            """,
            (since,),
        ).fetchall()
    return [dict(r) for r in rows if r["category"] not in EXCLUDED_CATEGORIES]


@router.get("/analytics")
def analytics(
    days: int = Query(30, ge=1, le=365),
    date_from: str | None = None,
    date_to: str | None = None,
    category: str | None = None,
    user: dict = Depends(require_section("customer_service", need_sub_view="can_sub_view_customer_service_overview")),
):
    since, until = _ticket_window(days, date_from, date_to)
    created_clause, created_params = _ticket_time_filter("created_at", since, until)
    # Optional category filter — applied to every breakdown except "by_category"
    # (which always shows all categories so you can compare).
    cat_clause = ""
    cat_params: list[Any] = []
    if category and category != "All":
        cat_clause = "AND COALESCE(category, 'Uncategorized') = ?"
        cat_params = [category]

    with get_db() as conn:
        by_category = conn.execute(
            f"""
            SELECT COALESCE(category, 'Uncategorized') AS category, COUNT(*) AS count
              FROM freshdesk_tickets WHERE {created_clause}
             GROUP BY category ORDER BY count DESC
            """,
            created_params,
        ).fetchall()

        by_priority = conn.execute(
            f"""
            SELECT COALESCE(priority_label, 'Unknown') AS priority, COUNT(*) AS count
              FROM freshdesk_tickets WHERE {created_clause} {cat_clause}
             GROUP BY priority ORDER BY priority DESC
            """,
            [*created_params, *cat_params],
        ).fetchall()

        peak_hours = conn.execute(
            f"""
            SELECT CAST(substr(created_at, 12, 2) AS INTEGER) AS hour, COUNT(*) AS count
              FROM freshdesk_tickets WHERE {created_clause} {cat_clause}
             GROUP BY hour ORDER BY hour ASC
            """,
            [*created_params, *cat_params],
        ).fetchall()

        daily = conn.execute(
            f"""
            SELECT substr(created_at,1,10) AS date,
                   COUNT(*) AS opened,
                   SUM(CASE WHEN status IN (4,5) THEN 1 ELSE 0 END) AS resolved
              FROM freshdesk_tickets WHERE {created_clause} {cat_clause}
             GROUP BY date ORDER BY date ASC
            """,
            [*created_params, *cat_params],
        ).fetchall()

        most_escalated = conn.execute(
            f"""
            SELECT COALESCE(category, 'Uncategorized') AS category,
                   SUM(CASE WHEN escalated=1 THEN 1 ELSE 0 END) AS escalated,
                   COUNT(*) AS total
              FROM freshdesk_tickets WHERE {created_clause} {cat_clause}
             GROUP BY category
             HAVING escalated > 0
             ORDER BY escalated DESC LIMIT 10
            """,
            [*created_params, *cat_params],
        ).fetchall()

    return {
        "window_days": days,
        "category_filter": category,
        "by_category":  [dict(r) for r in by_category if r["category"] not in EXCLUDED_CATEGORIES],
        "by_priority":  [dict(r) for r in by_priority],
        "peak_hours":   [dict(r) for r in peak_hours],
        "daily_trend":  [dict(r) for r in daily],
        "most_escalated": [dict(r) for r in most_escalated if r["category"] not in EXCLUDED_CATEGORIES],
    }


# ── AI insights ───────────────────────────────────────────────

@router.get("/ai-insights")
def ai_insights(
    days: int = Query(30, ge=1, le=90),
    refresh: bool = False,
    user: dict = Depends(require_section("customer_service")),
):
    """Return AI-generated pain points & suggestions. Cached 48h. Skips AI if no new tickets."""
    with get_db() as conn:
        if not refresh:
            cached = conn.execute(
                """
                SELECT payload, generated_at
                  FROM cs_ai_insights
                 WHERE window_days = ?
                   AND generated_at >= datetime('now', ?)
                 ORDER BY id DESC LIMIT 1
                """,
                (days, _ai_ttl_modifier()),
            ).fetchone()
            if cached:
                return {
                    "cached": True,
                    "generated_at": cached["generated_at"],
                    **json.loads(cached["payload"]),
                }

    if not customer_service_ai.is_available():
        raise HTTPException(status_code=503, detail="OpenAI API not configured")

    since = _iso_days_ago(days)
    with get_db() as conn:
        # Check if there are any tickets newer than the last cached run
        # If not, skip the AI call and return the old cache even if expired
        if not refresh:
            last_cache = conn.execute(
                "SELECT generated_at FROM cs_ai_insights WHERE window_days = ? ORDER BY id DESC LIMIT 1",
                (days,),
            ).fetchone()
            if last_cache:
                new_tickets = conn.execute(
                    "SELECT COUNT(*) FROM freshdesk_tickets WHERE created_at > ? AND created_at >= ?",
                    (last_cache["generated_at"], since),
                ).fetchone()[0]
                if new_tickets == 0:
                    # No new tickets — return stale cache rather than wasting tokens
                    old = conn.execute(
                        "SELECT payload, generated_at FROM cs_ai_insights WHERE window_days = ? ORDER BY id DESC LIMIT 1",
                        (days,),
                    ).fetchone()
                    if old:
                        return {
                            "cached": True,
                            "generated_at": old["generated_at"],
                            **json.loads(old["payload"]),
                        }

        # Fetch all tickets in window — aggregation happens in the service layer
        tickets = [
            dict(r) for r in conn.execute(
                """
                SELECT id, subject, description_text, category, priority_label,
                       status_label, tags, escalated, first_response_secs, resolution_secs,
                       agent_name
                  FROM freshdesk_tickets
                 WHERE created_at >= ?
                 ORDER BY created_at DESC
                """,
                (since,),
            ).fetchall()
        ]

        workload = [
            dict(r) for r in conn.execute(
                """
                SELECT a.name AS name,
                       COUNT(t.id) AS ticket_count,
                       AVG(t.first_response_secs) AS avg_first_response_secs,
                       SUM(CASE WHEN t.status IN (2,3,6,7) THEN 1 ELSE 0 END) AS open_count
                  FROM freshdesk_agents a
                  LEFT JOIN freshdesk_tickets t
                         ON t.agent_id = a.id AND t.created_at >= ?
                 WHERE a.active = 1
                 GROUP BY a.id, a.name
                HAVING ticket_count > 0
                 ORDER BY ticket_count DESC
                """,
                (since,),
            ).fetchall()
        ]

    if not tickets:
        raise HTTPException(status_code=404, detail="No tickets in window to analyze")

    insights = customer_service_ai.analyze_tickets(
        tickets, window_days=days, agent_workload=workload,
    )
    with get_db() as conn:
        conn.execute(
            "INSERT INTO cs_ai_insights (window_days, payload) VALUES (?, ?)",
            (days, json.dumps(insights)),
        )
    return {"cached": False, **insights}


# ── Per-agent CSAT estimate (AI sentiment, when no Freshdesk surveys) ──

@router.post("/csat-estimate-employees")
def csat_estimate_employees(
    days: int = Query(30, ge=1, le=90),
    user: dict = Depends(require_section("customer_service")),
):
    """
    Generate AI per-agent CSAT proxy when Freshdesk has no surveys.
    Cached for 6h under window_days = -2.
    """
    if not customer_service_ai.is_available():
        raise HTTPException(status_code=503, detail="OpenAI API not configured")

    since = _iso_days_ago(days)
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT a.name AS agent_name,
                   t.id, t.subject, t.description_text, t.escalated
              FROM freshdesk_agents a
              JOIN freshdesk_tickets t ON t.agent_id = a.id
             WHERE a.active = 1 AND t.created_at >= ?
             ORDER BY a.name, t.created_at DESC
            """,
            (since,),
        ).fetchall()

    agent_tickets: dict[str, list[dict]] = {}
    for r in rows:
        agent_tickets.setdefault(r["agent_name"], []).append({
            "subject": r["subject"],
            "description_text": r["description_text"],
            "escalated": r["escalated"],
        })

    if not agent_tickets:
        raise HTTPException(status_code=404, detail="No agent-attributed tickets in window")

    estimate = customer_service_ai.estimate_csat_per_agent(agent_tickets)
    estimate["window_days"] = days
    estimate["source"] = "ai-sentiment"

    with get_db(write=True) as conn:
        conn.execute(
            "INSERT INTO cs_ai_insights (window_days, payload) VALUES (?, ?)",
            (-2, json.dumps(estimate)),
        )
    return estimate


# ── CSAT estimation (AI sentiment fallback when no Freshdesk surveys) ──

@router.post("/csat-estimate")
def csat_estimate(
    days: int = Query(30, ge=1, le=90),
    user: dict = Depends(require_section("customer_service")),
):
    """
    Generate an AI sentiment-based CSAT proxy from ticket text. Only useful
    when Freshdesk satisfaction surveys are not configured (sync produces 0 ratings).
    Cached for 6h under window_days = -1 in cs_ai_insights.
    """
    if not customer_service_ai.is_available():
        raise HTTPException(status_code=503, detail="OpenAI API not configured")

    since = _iso_days_ago(days)
    with get_db() as conn:
        tickets = [
            dict(r) for r in conn.execute(
                """
                SELECT id, subject, description_text
                  FROM freshdesk_tickets
                 WHERE created_at >= ?
                 ORDER BY created_at DESC
                """,
                (since,),
            ).fetchall()
        ]

    if not tickets:
        raise HTTPException(status_code=404, detail="No tickets in window to score")

    estimate = customer_service_ai.estimate_csat_from_sentiment(tickets)
    estimate["window_days"] = days
    estimate["source"] = "ai-sentiment"

    with get_db(write=True) as conn:
        # Use window_days = -1 as the sentinel for CSAT estimates so they don't
        # collide with the main /ai-insights cache rows.
        conn.execute(
            "INSERT INTO cs_ai_insights (window_days, payload) VALUES (?, ?)",
            (-1, json.dumps(estimate)),
        )
    return estimate


# ── FAQ (real customer Q&A from solved tickets) ─────────────

def _faq_cache_window(days: int) -> int:
    # Keep FAQ cache separate from other cs_ai_insights rows and from older
    # experimental FAQ cache entries that used -3.
    return -5000 - days


@router.get("/faq")
def get_faq(
    days: int = Query(60, ge=7, le=180),
    refresh: bool = False,
    user: dict = Depends(require_section("customer_service")),
):
    """Return top 9 real customer questions and agent answers. Cached 24h."""
    cache_window = _faq_cache_window(days)
    with get_db() as conn:
        if not refresh:
            cached = conn.execute(
                """
                SELECT payload, generated_at
                  FROM cs_ai_insights
                 WHERE window_days = ?
                   AND generated_at >= datetime('now', '-1 day')
                 ORDER BY id DESC LIMIT 1
                """,
                (cache_window,),
            ).fetchone()
        if cached:
            return {"cached": True, "generated_at": cached["generated_at"], "faq": json.loads(cached["payload"])}

    since = _iso_days_ago(days)
    with get_db() as conn:
        tickets = [
            dict(r) for r in conn.execute(
                """
                SELECT id, subject, description_text, status, status_label, requester_email
                  FROM freshdesk_tickets
                 WHERE created_at >= ?
                   AND agent_id IS NOT NULL
                   AND first_responded_at IS NOT NULL
                   AND status IN (4, 5)  -- resolved, closed
                   AND (requester_email IS NULL OR (
                       requester_email NOT LIKE '%no-reply%'
                       AND requester_email NOT LIKE '%noreply%'
                       AND requester_email NOT LIKE '%mailer-daemon%'
                       AND requester_email NOT LIKE '%postmaster%'
                       AND requester_email NOT LIKE '%notification%'
                   ))
                   -- exclude automated/system emails
                   AND subject NOT LIKE '%automatic reply%'
                   AND subject NOT LIKE '%delivery status%'
                   AND subject NOT LIKE '%undelivered%'
                   AND subject NOT LIKE '%notification%'
                   AND subject NOT LIKE '%approved as%'
                   AND subject NOT LIKE '%account is now active%'
                   AND subject NOT LIKE '%inventory update%'
                   AND subject NOT LIKE '%escalation%'
                   AND subject NOT LIKE '%assigned to group%'
                   AND subject NOT LIKE '%sale%'
                   AND subject NOT LIKE '%promo%'
                   AND subject NOT LIKE '%marketing%'
                   AND subject NOT LIKE '%business manager%'
                   AND subject NOT LIKE '%partner request%'
                   AND subject NOT LIKE '%wholesale customer%'
                   AND subject NOT LIKE '%wholesale account%'
                   AND subject NOT LIKE '%mail delivery%'
                   AND subject NOT LIKE '%re: need help%'
                   AND subject NOT LIKE '%we''ve received your request%'
                   AND subject NOT LIKE '%your first 60 days%'
                   AND subject NOT LIKE '%temporary % login code%'
                   AND subject NOT LIKE '%votre code de connexion%'
                   AND subject NOT LIKE '%chatgpt%'
                   AND subject NOT LIKE '%openai%'
                   AND subject NOT LIKE '%shopify authentication%'
                   AND subject NOT LIKE '%private meeting%'
                   AND subject NOT LIKE '%harpers bazaar%'
                   AND subject NOT LIKE '%featured in%'
                   AND subject NOT LIKE '%worn by%'
                   AND subject NOT LIKE '%complimentary shipping%'
                   AND subject NOT LIKE '%ai shoppers%'
                   AND subject NOT LIKE '%pr angles%'
                   AND subject NOT LIKE '%upwork%'
                   AND subject NOT LIKE '%fashionite%'
                   AND subject NOT LIKE '%consignment%'
                   AND subject NOT LIKE '%invoice receipt%'
                   AND subject NOT LIKE '%amazon.com%'
                   AND subject NOT LIKE '%gym king%'
                   AND subject NOT LIKE '%selfridges%'
                   -- exclude very short/generic subjects (likely not real questions)
                   AND length(trim(subject)) > 5
                   AND lower(trim(subject)) NOT IN ('return','returns','exchange','exchanges','order','orders','dress','hello','urgent','help','question','issue','problem')
                 ORDER BY created_at DESC
                """,
                (since,),
            ).fetchall()
        ]

    if not tickets:
        return {"cached": False, "faq": []}

    from collections import Counter
    import html
    import re
    import requests

    def clean_text(value: str) -> str:
        value = html.unescape(value or "")
        value = re.sub(r"<[^>]+>", " ", value)
        value = re.sub(r"\s+", " ", value).strip()
        return value

    def sanitize_customer_names(value: str) -> str:
        value = clean_text(value)
        # Genericize greeting lines like "Hi Jamie Scholten," / "Hello Mrs. Smith,"
        value = re.sub(
            r"^(hi|hello|dear)\s+(mr\.?|mrs\.?|ms\.?|miss|dr\.?)?\s*[^,\n]{1,60},",
            lambda m: f"{m.group(1).capitalize()} Customer,",
            value,
            flags=re.IGNORECASE,
        )
        # Remove title-based direct references later in the response.
        value = re.sub(r"\b(Mr\.?|Mrs\.?|Ms\.?|Miss|Dr\.?)\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?", "Customer", value)
        return value

    blocked = [
        "approved as", "business manager", "partner request", "live chat escalation",
        "wholesale account", "wholesale customer", "delivery status", "undelivered",
        "inventory update", "automatic reply", "assigned to group", "temporary",
        "login code", "chatgpt", "openai", "shopify authentication", "memorial day",
        "sale", "discount", "promotion", "notification", "mail delivery", "no inventory",
        "classic bridal collection", "harpers bazaar", "need help? we're here for you",
        "gym king", "selfridges", "athlesure",
    ]

    def is_customer_question(ticket: dict) -> bool:
        subject = (ticket.get("subject") or "").strip().lower()
        desc = clean_text(ticket.get("description_text") or "").lower()
        if not subject or len(subject) <= 5:
            return False
        if subject in {"return", "returns", "exchange", "order", "orders", "dress", "hello", "urgent", "help"}:
            return False
        haystack = f"{subject} {desc}"
        if any(term in haystack for term in blocked):
            return False
        # Real customer questions usually have at least one useful support intent.
        intents = [
            "return", "refund", "exchange", "order", "shipping", "ship", "delivery",
            "size", "sizing", "dress", "cancel", "tracking", "package", "payment",
            "address", "damaged", "wrong", "missing", "availability", "color",
        ]
        return any(term in haystack for term in intents)

    def classify_question(ticket: dict) -> str | None:
        subject = clean_text(ticket.get("subject") or "").lower()
        desc = clean_text(ticket.get("description_text") or "").lower()
        haystack = f"{subject} {desc}"
        if not is_customer_question(ticket):
            return None
        if any(term in haystack for term in ["return", "rma", "label", "send back"]):
            return "How do I return an item?"
        if any(term in haystack for term in ["exchange", "replace", "different size", "different color"]):
            return "How do I exchange an item?"
        if any(term in haystack for term in ["refund", "money back", "credited", "credit back"]):
            return "When will I receive my refund?"
        if any(term in haystack for term in ["tracking", "track", "where is my order", "order status", "status of my order"]):
            return "Where is my order or tracking information?"
        if any(term in haystack for term in ["shipping", "ship", "delivery", "deliver", "arrive", "arrival"]):
            return "When will my order ship or arrive?"
        if any(term in haystack for term in ["cancel", "cancellation", "change my order", "modify my order"]):
            return "Can I cancel or change my order?"
        if any(term in haystack for term in ["size", "sizing", "measurements", "measurement", "fit", "size chart"]):
            return "What size should I order?"
        if any(term in haystack for term in ["available", "availability", "in stock", "stock", "restock", "back in stock"]):
            return "Is this item available or coming back in stock?"
        if any(term in haystack for term in ["damaged", "wrong item", "wrong dress", "missing item", "defective", "stain", "torn"]):
            return "What should I do if my item is damaged, wrong, or missing?"
        if any(term in haystack for term in ["address", "wrong address", "shipping address", "billing address"]):
            return "Can I update my shipping address?"
        return None

    tickets = [dict(t, faq_question=classify_question(t)) for t in tickets]
    tickets = [t for t in tickets if t.get("faq_question")]
    if not tickets:
        return {"cached": False, "faq": []}

    freq = Counter(t["faq_question"] for t in tickets)
    top = freq.most_common(9)

    fd_domain = settings.FRESHDESK_DOMAIN
    if fd_domain and not fd_domain.startswith("http"):
        fd_domain = f"https://{fd_domain}"

    def first_agent_reply(ticket_id: int) -> str | None:
        if not fd_domain or not settings.FRESHDESK_API_KEY:
            return None
        try:
            resp = requests.get(
                f"{fd_domain}/api/v2/tickets/{ticket_id}/conversations",
                auth=(settings.FRESHDESK_API_KEY, "X"),
                params={"per_page": 50},
                timeout=20,
            )
            if resp.status_code != 200:
                return None
            for msg in resp.json() or []:
                if msg.get("private"):
                    continue
                # Freshdesk public agent replies are usually incoming=false.
                if msg.get("incoming") is False:
                    body = clean_text(msg.get("body_text") or msg.get("body") or "")
                    if body and len(body) > 20:
                        return body
        except Exception as e:
            print(f"[CS FAQ] conversation fetch failed for ticket {ticket_id}: {e}")
        return None

    def answer_matches_question(question: str, answer: str) -> bool:
        text = answer.lower()
        terms_by_question = {
            "How do I return an item?": ["return", "rma", "label", "store credit", "restocking"],
            "How do I exchange an item?": ["exchange", "replacement", "different size", "different color"],
            "When will I receive my refund?": ["refund", "credited", "bank", "business days"],
            "Where is my order or tracking information?": ["tracking", "track", "order", "shipment", "processing"],
            "When will my order ship or arrive?": ["ship", "shipping", "arrive", "delivery", "business days", "warehouse"],
            "Can I cancel or change my order?": ["cancel", "change", "modify", "order"],
            "What size should I order?": ["size", "sizing", "measurements", "bust", "waist", "hips"],
            "Is this item available or coming back in stock?": ["stock", "available", "sold out", "restock", "replacement"],
            "What should I do if my item is damaged, wrong, or missing?": ["damaged", "wrong", "missing", "photo", "replacement"],
            "Can I update my shipping address?": ["address", "shipping address", "update", "system"],
        }
        terms = terms_by_question.get(question, [])
        return any(term in text for term in terms)

    faq = []
    for question, count in top:
        reps = [t for t in tickets if t.get("faq_question") == question][:10]
        answer = None
        for rep in reps:
            candidate = first_agent_reply(rep["id"])
            if candidate and answer_matches_question(question, candidate):
                answer = candidate
                break
        if not answer:
            continue
        answer = sanitize_customer_names(answer)
        faq.append({
            "question": question,
            "answer": answer[:800] + ("..." if len(answer) > 800 else ""),
            "frequency": count,
        })

    if faq:
        with get_db() as conn:
            conn.execute(
                "INSERT INTO cs_ai_insights (window_days, payload) VALUES (?, ?)",
                (cache_window, json.dumps(faq)),
            )
    return {"cached": False, "faq": faq}


# ── AI Usage Monitoring ───────────────────────────────────────

@router.get("/ai-usage")
async def ai_usage_stats(
    days: int | None = Query(None, ge=1, le=365),
    user: dict = Depends(require_section("customer_service")),
):
    """
    Get AI token usage and cost statistics for Customer Service.
    
    Query params:
    - days: Number of days to look back (None = all-time)
    
    Returns detailed breakdown by service, model, and operation with costs.
    """
    from services.ai_monitor import get_usage_summary
    return get_usage_summary(days=days, service="customer_service_ai")


# ── Ticket Log ────────────────────────────────────────────────

@router.get("/ticket-log-sheet")
async def get_ticket_log_sheet(user: dict = Depends(require_section('customer_service', need_sub_view='can_sub_view_customer_service_overview'))):
    """Fetch the ticket log spreadsheet."""
    from services.ticket_log_service import get_ticket_log_data
    result = get_ticket_log_data()
    if "error" in result:
        raise HTTPException(status_code=500, detail=result["error"])
    return result
