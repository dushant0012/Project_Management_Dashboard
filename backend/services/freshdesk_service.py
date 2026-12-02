"""
Freshdesk v2 API — Ticket sync, agents, CSAT, workload.
"""
import json
import os
import threading
import time
from typing import Any, Iterable
from urllib.parse import urlparse

import requests

from config import settings


# ── Constants ────────────────────────────────────────────────────

_MAX_RETRIES = 3
_BASE_BACKOFF = 1.5
_MAX_BACKOFF = 30.0
_PAGE_SIZE = 30
# Tickets fetched between writes. Each batch is one short transaction.
_TICKET_WRITE_BATCH = 150

# Per-sync contact email cache — cleared at start of each sync run.
# Avoids repeated /contacts/{id} API calls for the same requester.
_contact_email_cache: dict[int, str] = {}

# Shared across the ticket sync, the OOS import, and the marketplace probe.
# A 429 from any of them holds the others until Freshdesk's Retry-After elapses.
_rate_lock = threading.Lock()
_freshdesk_ready_at = 0.0


def freshdesk_retry_after(headers, default: float = 5) -> float:
    raw = ""
    getter = getattr(headers, "get", None)
    if getter:
        raw = getter("retry-after") or getter("Retry-After") or ""
    try:
        seconds = float(str(raw).strip())
    except (TypeError, ValueError):
        seconds = default
    return min(max(seconds, 1), 60)


def note_freshdesk_limit(seconds: float) -> float:
    """Hold every Freshdesk caller until the shared cooldown elapses."""
    global _freshdesk_ready_at
    wait = min(max(float(seconds), 1), 60)
    with _rate_lock:
        _freshdesk_ready_at = max(_freshdesk_ready_at, time.monotonic() + wait)
    return wait


def wait_for_freshdesk_slot() -> None:
    with _rate_lock:
        delay = _freshdesk_ready_at - time.monotonic()
    if delay > 0:
        time.sleep(min(delay, 60))


def note_freshdesk_budget(headers) -> None:
    """Back off before the account bucket hits zero."""
    getter = getattr(headers, "get", None)
    if not getter:
        return
    raw = getter("x-ratelimit-remaining") or getter("X-Ratelimit-Remaining") or ""
    try:
        remaining = int(str(raw).strip())
    except (TypeError, ValueError):
        return
    if remaining <= 2:
        note_freshdesk_limit(15)


# ── Internal helpers ─────────────────────────────────────────────

def _base_url() -> str:
    domain = settings.FRESHDESK_DOMAIN
    if not domain.startswith("https://"):
        domain = f"https://{domain}"
    return domain


def _auth() -> tuple[str, str]:
    return (settings.FRESHDESK_API_KEY, "X")


def _validation_error_message(response: requests.Response, params: dict | None) -> str | None:
    """Return a safe, actionable Freshdesk 400 message without exposing request URLs."""
    if response.status_code != 400:
        return None
    try:
        errors = response.json().get("errors") or []
    except (AttributeError, ValueError):
        return None
    if not isinstance(errors, list):
        return None
    messages = []
    for error in errors[:3]:
        if not isinstance(error, dict):
            continue
        field = str(error.get("field") or "request").strip()
        message = " ".join(str(error.get("message") or "Invalid value").split())[:240]
        value = str((params or {}).get(field) or "").strip() if field == "email" else ""
        messages.append(f"{field}{f' {value}' if value else ''}: {message}")
    return f"Freshdesk validation failed: {'; '.join(messages)}" if messages else None


def _get(path: str, params: dict | None = None, retries: int = _MAX_RETRIES) -> Any:
    url = f"{_base_url()}{path}"
    for attempt in range(retries + 1):
        wait_for_freshdesk_slot()
        try:
            resp = requests.get(url, auth=_auth(), params=params, timeout=30)
        except requests.RequestException as e:
            if attempt < retries:
                delay = min(_BASE_BACKOFF * (2 ** attempt), _MAX_BACKOFF)
                time.sleep(delay)
                continue
            raise

        if resp.status_code == 429:
            wait = note_freshdesk_limit(freshdesk_retry_after(resp.headers))
            if attempt < retries:
                time.sleep(wait)
                continue
            raise RuntimeError(f"Freshdesk rate limit exceeded after {retries + 1} attempts on {path}")

        if resp.status_code >= 500:
            if attempt < retries:
                delay = min(_BASE_BACKOFF * (2 ** attempt), _MAX_BACKOFF)
                time.sleep(delay)
                continue
            raise RuntimeError(f"Freshdesk server error {resp.status_code} on {path}: {resp.text}")

        if validation_error := _validation_error_message(resp, params):
            raise ValueError(validation_error)
        resp.raise_for_status()
        note_freshdesk_budget(resp.headers)
        return resp.json()

    return None


def _paginate(path: str, params: dict | None = None, max_pages: int = 300) -> Iterable[dict]:
    """Iterate all pages of a Freshdesk list endpoint."""
    params = params or {}
    params.setdefault("per_page", _PAGE_SIZE)
    page = 1
    while page <= max_pages:
        params["page"] = page
        data = _get(path, params)
        if not data:
            break
        for item in data:
            yield item
        if len(data) < _PAGE_SIZE:
            break
        page += 1


def _get_contact_email(requester_id: int) -> str | None:
    """Fetch contact email by requester ID — cached per sync run."""
    if requester_id in _contact_email_cache:
        return _contact_email_cache[requester_id]
    try:
        data = _get(f"/api/v2/contacts/{requester_id}")
        email = data.get("email") or ""
        _contact_email_cache[requester_id] = email
        return email
    except Exception:
        return None


# ── Public sync functions ────────────────────────────────────────

def _fetch_email_configs() -> dict[int, str]:
    """Build mapping: email_config_id → outbound reply email address."""
    try:
        configs = _get("/api/v2/email_configs")
        if not isinstance(configs, list):
            return {}
        result = {}
        for c in configs:
            if not c.get("id"):
                continue
            # Freshdesk returns reply_email (the "from" address) and to_email (inbound)
            email = c.get("reply_email") or c.get("to_email") or ""
            if email:
                result[c["id"]] = email
        return result
    except Exception as e:
        print(f"[Freshdesk] Failed to fetch email configs: {e}")
        return {}


def _fetch_groups() -> dict[int, str]:
    """Build mapping: group_id → group name."""
    try:
        groups = _get("/api/v2/groups")
        if not isinstance(groups, list):
            return {}
        return {g["id"]: g["name"] for g in groups if g.get("id") and g.get("name")}
    except Exception as e:
        print(f"[Freshdesk] Failed to fetch groups: {e}")
        return {}


def _parse_ticket(t: dict, email_config_map: dict[int, str], group_map: dict[int, str]) -> dict:
    """Map a Freshdesk API ticket dict to DB columns."""
    stats = t.get("stats") or {}
    sr = t.get("satisfaction_rating") or {}
    tags_raw = t.get("tags") or []
    if not isinstance(tags_raw, list):
        tags_raw = [tags_raw] if tags_raw else []

    created = t.get("created_at", "")
    first_resp = t.get("first_responded_at") or stats.get("first_responded_at")
    resolved = t.get("resolved_at") or stats.get("resolved_at")

    def _diff_secs(start: str, end: str | None) -> int | None:
        if not end:
            return None
        try:
            from datetime import datetime
            s = datetime.fromisoformat(start.replace("Z", "+00:00"))
            e = datetime.fromisoformat(end.replace("Z", "+00:00"))
            return int((e - s).total_seconds())
        except Exception:
            return None

    first_response = _diff_secs(created, first_resp)
    resolution = _diff_secs(created, resolved)

    gid = t.get("group_id")
    group_name = group_map.get(gid) if gid else None
    if not group_name and tags_raw:
        known = {"wholesale", "refund", "customer service", "escalations",
                 "socials", "customer support", "returns", "shipping",
                 "order inquiry", "cancellation", "technical support"}
        for tg in tags_raw:
            tl = tg.lower().strip()
            if tl in known:
                group_name = tg
                break

    eci = t.get("email_config_id")
    support_email = email_config_map.get(eci) if eci else None

    # Requester email: Freshdesk list API returns "email" on the ticket object
    # only for some ticket types. Fall back to the nested "requester" dict.
    requester = t.get("requester") or {}
    requester_email = (
        t.get("email")
        or requester.get("email")
        or ""
    )
    to_emails = t.get("to_emails") or []
    if not isinstance(to_emails, list):
        to_emails = [to_emails]
    recipient_emails_json = (
        json.dumps(sorted({str(value).strip().casefold() for value in to_emails if str(value).strip()}))
        if "to_emails" in t else None
    )

    return {
        "id": t["id"],
        "subject": t.get("subject", ""),
        "description_text": t.get("description_text", ""),
        "status": t.get("status"),
        "status_label": {2: "Open", 3: "Pending", 4: "Resolved", 5: "Closed", 6: "Waiting"}.get(t.get("status"), f"Status-{t['status']}"),
        "priority": t.get("priority", 1),
        "priority_label": {4: "Urgent", 3: "High", 2: "Medium", 1: "Low"}.get(t.get("priority"), "Unknown"),
        "source": t.get("source"),
        "type": t.get("type") or "",
        "agent_id": (t.get("responder_id") or t.get("agent_id")),
        "group_id": gid,
        "requester_id": t.get("requester_id"),
        "requester_email": requester_email,
        "email_config_id": eci,
        "tags": json.dumps(tags_raw) if tags_raw else None,
        "created_at": t.get("created_at", ""),
        "updated_at": t.get("updated_at", ""),
        "first_responded_at": t.get("first_responded_at") or stats.get("first_responded_at"),
        "resolved_at": t.get("resolved_at") or stats.get("resolved_at"),
        "closed_at": t.get("closed_at") or stats.get("closed_at"),
        "first_response_secs": first_response,
        "resolution_secs": resolution,
        "csat_rating": sr.get("rating"),
        "support_email": support_email,
        "recipient_emails_json": recipient_emails_json,
        "group_name": group_name,
    }


def _fetch_agents(conn) -> int:
    """Sync all Freshdesk agents into freshdesk_agents. Returns count."""
    return _store_agents(conn, _paginate("/api/v2/agents"))


def _store_agents(conn, agents: Iterable[dict]) -> int:
    """Write already-fetched agents. No network, so the write lock is brief."""
    count = 0
    for a in agents:
        if not isinstance(a, dict) or not a.get("id"):
            continue
        contact = a.get("contact") or {}
        conn.execute(
            """INSERT OR REPLACE INTO freshdesk_agents
               (id, name, email, active, occasional, ticket_scope, avatar_url, synced_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))""",
            (
                a["id"],
                contact.get("name", ""),
                contact.get("email", ""),
                1 if a.get("available") else 0,
                0,
                a.get("ticket_scope"),
                contact.get("avatar_url"),
            ),
        )
        count += 1
    return count


def _fetch_tickets(conn, since_iso: str, email_config_map: dict[int, str], group_map: dict[int, str]) -> int:
    """Sync tickets updated since ISO timestamp. Returns count."""
    return _store_tickets(conn, _ticket_pages(since_iso), email_config_map, group_map)


def _ticket_pages(since_iso: str) -> Iterable[dict]:
    # Fetch with include=requester,stats,description so we get requester.email inline, resolved_at/closed_at, and initial email body
    return _paginate("/api/v2/tickets", {"updated_since": since_iso, "include": "requester,stats,description"})


def _store_tickets(conn, tickets: Iterable[dict], email_config_map: dict[int, str], group_map: dict[int, str]) -> int:
    """Write tickets. sync_all passes an already-fetched batch so no API call
    happens while the write lock is held."""
    count = 0
    for t in tickets:
        if not isinstance(t, dict) or not t.get("id"):
            continue
        row = _parse_ticket(t, email_config_map, group_map)
        conn.execute(
            """INSERT OR REPLACE INTO freshdesk_tickets
               (id, subject, description_text, status, status_label,
                priority, priority_label, source, type, category,
                agent_id, agent_name, group_id, requester_id, requester_email,
                tags, created_at, updated_at,
                first_responded_at, resolved_at, closed_at,
                first_response_secs, resolution_secs, csat_rating,
                escalated, support_email, recipient_emails_json, group_name, email_config_id, synced_at)
               VALUES (?,?,?,?,?, ?,?,?,?,
                        ?,?,?,?,?, ?,?,?, ?,?,?,
                        ?,?,?,?, ?,?,?,?,?, datetime('now'))""",
            (
                row["id"], row["subject"], row["description_text"], row["status"], row["status_label"],
                row["priority"], row["priority_label"], row["source"], row["type"], None,
                row["agent_id"], None, row["group_id"], row["requester_id"], row["requester_email"],
                row["tags"], row["created_at"], row["updated_at"],
                row["first_responded_at"], row["resolved_at"], row["closed_at"],
                row["first_response_secs"], row["resolution_secs"], row["csat_rating"],
                0, row["support_email"], row["recipient_emails_json"], row["group_name"], row["email_config_id"],
            ),
        )
        count += 1
    return count


def _enrich_missing_emails(conn) -> int:
    """For tickets still missing requester_email, fetch via /contacts API (batched).
    Returns number of rows updated."""
    updated = _apply_missing_emails(conn, _lookup_missing_emails(_missing_email_rows(conn)))
    if updated:
        conn.commit()
    return updated


def _missing_email_rows(conn) -> list[tuple[int, int]]:
    return [
        (r["id"], r["requester_id"])
        for r in conn.execute(
            """SELECT id, requester_id FROM freshdesk_tickets
               WHERE (requester_email IS NULL OR requester_email = '')
                 AND requester_id IS NOT NULL
               LIMIT 200"""
        ).fetchall()
    ]


def _lookup_missing_emails(rows: list[tuple[int, int]]) -> list[tuple[str, int]]:
    """Contact API calls only — no database connection involved."""
    found = []
    for ticket_id, requester_id in rows:
        email = _get_contact_email(requester_id)
        if email:
            found.append((email, ticket_id))
    return found


def _apply_missing_emails(conn, found: list[tuple[str, int]]) -> int:
    for email, ticket_id in found:
        conn.execute("UPDATE freshdesk_tickets SET requester_email=? WHERE id=?", (email, ticket_id))
    return len(found)


def _purge_old_tickets(conn, retention_days: int) -> int:
    """Delete tickets older than retention_days. Returns count."""
    from datetime import datetime, timedelta
    cutoff = (datetime.utcnow() - timedelta(days=retention_days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    r = conn.execute("DELETE FROM freshdesk_tickets WHERE created_at < ?", (cutoff,))
    return r.rowcount


def _backfill_missing(conn, group_map: dict[int, str], email_config_map: dict[int, str]) -> dict:
    """Backfill group_name and support_email for existing rows where null."""
    filled_group = 0
    filled_email = 0

    rows = conn.execute(
        "SELECT id, group_id FROM freshdesk_tickets WHERE group_name IS NULL AND group_id IS NOT NULL"
    ).fetchall()
    for r in rows:
        gname = group_map.get(r["group_id"])
        if gname:
            conn.execute("UPDATE freshdesk_tickets SET group_name=? WHERE id=?", (gname, r["id"]))
            filled_group += 1

    rows2 = conn.execute(
        "SELECT id, tags FROM freshdesk_tickets WHERE group_name IS NULL"
    ).fetchall()
    known = {"wholesale", "refund", "customer service", "escalations",
             "socials", "customer support", "returns", "shipping",
             "order inquiry", "cancellation", "technical support"}
    for r in rows2:
        tags_raw = r["tags"]
        if not tags_raw:
            continue
        try:
            tags_list = json.loads(tags_raw)
        except Exception:
            continue
        for tg in tags_list:
            if tg.lower().strip() in known:
                conn.execute("UPDATE freshdesk_tickets SET group_name=? WHERE id=?", (tg, r["id"]))
                filled_group += 1
                break

    # Backfill support_email from email_config_id mapping
    rows3 = conn.execute(
        "SELECT id, email_config_id FROM freshdesk_tickets WHERE support_email IS NULL AND email_config_id IS NOT NULL"
    ).fetchall()
    for r in rows3:
        se = email_config_map.get(r["email_config_id"])
        if se:
            conn.execute("UPDATE freshdesk_tickets SET support_email=? WHERE id=?", (se, r["id"]))
            filled_email += 1

    if filled_group or filled_email:
        conn.commit()
    return {"filled_group": filled_group, "filled_email": filled_email}


def sync_all(lookback_days: int | None = None) -> dict:
    """Orchestrator: sync agents, tickets, CSAT, purge old tickets."""
    # Default to 90 days so inbound emails table is fully populated on first run.
    # FRESHDESK_LOOKBACK_DAYS env var still overrides this.
    default_lookback = max(settings.FRESHDESK_LOOKBACK_DAYS, 90)
    lookback = lookback_days if lookback_days is not None else default_lookback
    # Clear contact email cache for this sync run
    _contact_email_cache.clear()
    from datetime import datetime, timedelta
    
    from database import get_db
    with get_db() as conn:
        if lookback_days is not None:
            # Manual override / forced historical sync
            since = (datetime.utcnow() - timedelta(days=lookback)).strftime("%Y-%m-%dT%H:%M:%SZ")
        else:
            # Incremental sync: check last successful run
            last_log = conn.execute(
                "SELECT started_at FROM freshdesk_sync_log WHERE status='completed' AND sync_type='all' ORDER BY started_at DESC LIMIT 1"
            ).fetchone()
            if last_log:
                # Convert SQLite datetime to Freshdesk ISO format (append Z)
                since = last_log["started_at"].replace(" ", "T") + "Z"
            else:
                since = (datetime.utcnow() - timedelta(days=lookback)).strftime("%Y-%m-%dT%H:%M:%SZ")
    retention = settings.FRESHDESK_RETENTION_DAYS

    # Every Freshdesk call below happens with NO database connection open.
    # This sync used to wrap all of its pagination (and rate-limit sleeps) in
    # one transaction, which held the app.db write lock — and the background
    # sync lock — for minutes and made dashboard saves fail with "database is
    # locked". Each write is now its own short transaction. Ticket upserts are
    # idempotent and the next run restarts from the last *completed* log, so a
    # run that fails partway loses nothing.
    def _write():
        return get_db(write=True)

    with _write() as conn:
        log_id = conn.execute(
            "INSERT INTO freshdesk_sync_log (sync_type, status, started_at) VALUES ('all', 'running', datetime('now'))"
        ).lastrowid

    try:
        email_config_map = _fetch_email_configs()
        group_map = _fetch_groups()

        agent_rows = list(_paginate("/api/v2/agents"))
        with _write() as conn:
            agents = _store_agents(conn, agent_rows)

        tickets = 0
        batch: list[dict] = []
        for ticket in _ticket_pages(since):
            batch.append(ticket)
            if len(batch) >= _TICKET_WRITE_BATCH:
                with _write() as conn:
                    tickets += _store_tickets(conn, batch, email_config_map, group_map)
                batch = []
        if batch:
            with _write() as conn:
                tickets += _store_tickets(conn, batch, email_config_map, group_map)

        with _write() as conn:
            backfill = _backfill_missing(conn, group_map, email_config_map)

        # Enrich any tickets still missing requester_email via contact API
        with get_db() as conn:
            missing = _missing_email_rows(conn)
        found = _lookup_missing_emails(missing)
        enriched = 0
        if found:
            with _write() as conn:
                enriched = _apply_missing_emails(conn, found)

        with _write() as conn:
            purged = _purge_old_tickets(conn, retention)

        try:
            with get_db() as conn:
                recipient_ids = _recipient_pending_ids(conn)
            recipients = {"checked": 0, "failed": 0, "pending": 0}
            if recipient_ids:
                recipient_results = _lookup_recipient_emails(recipient_ids)
                with _write() as conn:
                    recipients = _apply_recipient_emails(conn, recipient_ids, recipient_results)
        except Exception as recipient_exc:
            print(f"[Freshdesk] recipient enrichment failed: {recipient_exc}")
            recipients = {"checked": 0, "failed": 0, "pending": 0}

        # Backfill attachment flags for the Inventory Update email feed.
        # Best-effort — never let this fail the sync; retries next tick.
        try:
            with _write() as conn:
                attachment_ids = _attachment_pending_ids(conn)
            attachments = {"checked": 0, "flagged": 0, "pending": 0}
            if attachment_ids:
                attachment_results = _lookup_attachment_flags(attachment_ids)
                with _write() as conn:
                    attachments = _apply_attachment_flags(conn, attachment_ids, attachment_results)
        except Exception as att_exc:
            print(f"[Freshdesk] attachment enrichment failed: {att_exc}")
            attachments = {"checked": 0, "flagged": 0, "pending": 0}

        with _write() as conn:
            conn.execute(
                """UPDATE freshdesk_sync_log SET status='completed', tickets_imported=?,
                   agents_imported=?, completed_at=datetime('now') WHERE id=?""",
                (tickets, agents, log_id),
            )
        return {
            "agents_imported": agents,
            "tickets_imported": tickets,
            "emails_enriched": enriched,
            "csat_ratings_imported": 0,
            "tickets_purged": purged,
            "backfill": backfill,
            "recipient_emails_enriched": recipients,
            "attachments_enriched": attachments,
            "status": "completed",
        }
    except Exception as e:
        try:
            with _write() as conn:
                conn.execute(
                    """UPDATE freshdesk_sync_log SET status='failed', error=?, completed_at=datetime('now') WHERE id=?""",
                    (str(e), log_id),
                )
        except Exception as log_exc:
            print(f"[Freshdesk] could not record sync failure: {log_exc}")
        raise


def last_sync_status() -> dict | None:
    """Return last sync log entry."""
    from database import get_db
    with get_db() as conn:
        r = conn.execute(
            "SELECT * FROM freshdesk_sync_log ORDER BY id DESC LIMIT 1"
        ).fetchone()
        if r:
            return dict(r)
        return None


# ── NEW: Fetch ticket conversations ──────────────────────────────

def fetch_ticket_conversations(ticket_id: int) -> list[dict]:
    """Fetch full conversation thread for a ticket (replies + notes).
    Returns list of messages with: author_type, author_name, body_text, created_at, private.
    """
    try:
        data = _get(f"/api/v2/tickets/{ticket_id}/conversations", {"per_page": 50})
        if not isinstance(data, list):
            return []
        results = []
        for msg in data:
            results.append({
                "id": msg.get("id"),
                "ticket_id": ticket_id,
                "author_type": msg.get("user_type") or "agent" if msg.get("support_agent") else "customer",
                "author_name": msg.get("from_email") or msg.get("support_agent", {}).get("contact", {}).get("name") or "Unknown",
                "body_text": msg.get("body_text") or "",
                "body": msg.get("body") or "",
                "created_at": msg.get("created_at"),
                "private": msg.get("private", False),
                "incoming": msg.get("incoming", False),
            })
        return results
    except Exception as e:
        print(f"[Freshdesk] Failed to fetch conversations for ticket {ticket_id}: {e}")
        return []


def fetch_conversations_batch(ticket_ids: list[int], max_workers: int = 5) -> dict[int, list[dict]]:
    """Fetch conversations for multiple tickets in parallel."""
    from concurrent.futures import ThreadPoolExecutor, as_completed
    results = {}
    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        futures = {pool.submit(fetch_ticket_conversations, tid): tid for tid in ticket_ids}
        for fut in as_completed(futures):
            tid = futures[fut]
            try:
                results[tid] = fut.result()
            except Exception as e:
                print(f"[Freshdesk] Error fetching conversations for {tid}: {e}")
                results[tid] = []
    return results


def get_first_agent_reply(conversations: list[dict]) -> str | None:
    """Extract the first agent (non-private) reply from conversations as plain text."""
    for msg in conversations:
        if msg.get("private"):
            continue
        if msg.get("author_type") == "agent" or (not msg.get("incoming") and msg.get("author_type") != "customer"):
            body = msg.get("body_text") or ""
            if body.strip():
                return body.strip()
    return None


# ── Inventory Update email feed (Listing Maintenance) ────────────
# Inboxes whose inbound emails feed the "Inventory update" tab, and how far
# back the feed looks. Attachment presence is not returned by the list API,
# so it is checked per-ticket and cached in freshdesk_tickets.has_attachments
# (1/0 = checked, NULL = pending).

INVENTORY_UPDATE_INBOXES = ("sales@thedressoutlet.com", "info@thedressoutlet.com")
INVENTORY_UPDATE_WINDOW_DAYS = 7


# Image attachments are almost always customer-sent photos, not inventory files.
# Anything that is NOT an image (pdf / csv / xls / xlsx / doc / txt / zip / …)
# counts as a "document" for the Inventory Update "Inventory" filter.
_IMAGE_EXTS = (
    ".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp",
    ".heic", ".heif", ".svg", ".tif", ".tiff", ".ico",
)


def _attachment_is_image(att: dict) -> bool:
    ct = (att.get("content_type") or "").lower()
    name = (att.get("name") or "").lower()
    return ct.startswith("image/") or name.endswith(_IMAGE_EXTS)


def _classify_attachments(atts: list[dict]) -> str:
    """'doc' if any non-image attachment is present, else 'image' if there are
    only images, else 'none'."""
    if not atts:
        return "none"
    return "doc" if any(not _attachment_is_image(a) for a in atts) else "image"


def ticket_attachment_info(ticket_id: int) -> tuple[bool | None, str | None]:
    """Scan a ticket's initial email + conversation replies and return
    (has_attachments, kind) where kind is 'doc' / 'image' / 'none'.
    Returns (None, None) on a transient error (rate limit) so it can be retried;
    (False, 'none') for a deleted/spam ticket (404)."""
    atts: list[dict] = []
    try:
        t = _get(f"/api/v2/tickets/{ticket_id}")
        atts.extend(t.get("attachments") or [])
    except requests.HTTPError as e:
        if e.response is not None and e.response.status_code == 404:
            return False, "none"
        return None, None
    except Exception:
        return None, None
    try:
        convos = _get(f"/api/v2/tickets/{ticket_id}/conversations", {"per_page": 50})
        if isinstance(convos, list):
            for c in convos:
                atts.extend(c.get("attachments") or [])
    except requests.HTTPError as e:
        # Couldn't read replies. If the ticket itself already had attachments we
        # can still answer; otherwise retry on the next run.
        if not (e.response is not None and e.response.status_code == 404) and not atts:
            return None, None
    except Exception:
        if not atts:
            return None, None
    return (len(atts) > 0), _classify_attachments(atts)


def fetch_ticket_attachments(ticket_id: int) -> list[dict[str, Any]]:
    """Return deduplicated attachment metadata from a ticket and its replies."""
    owners = [_get(f"/api/v2/tickets/{ticket_id}")]
    conversations = _get(f"/api/v2/tickets/{ticket_id}/conversations", {"per_page": 50})
    if isinstance(conversations, list):
        owners.extend(conversations)
    found: dict[str, dict[str, Any]] = {}
    for owner in owners:
        if not isinstance(owner, dict):
            continue
        for attachment in owner.get("attachments") or []:
            if isinstance(attachment, dict) and attachment.get("id"):
                found[str(attachment["id"])] = attachment
    return list(found.values())


def download_ticket_attachment(attachment: dict[str, Any], max_bytes: int) -> bytes:
    """Download one Freshdesk attachment after validating its trusted URL and size."""
    attachment_id = str(attachment.get("id") or "")
    url = str(attachment.get("attachment_url") or attachment.get("url") or "")
    parsed = urlparse(url)
    freshdesk_host = urlparse(_base_url()).hostname or ""

    def trusted(value) -> bool:
        host = (value.hostname or "").casefold()
        return value.scheme == "https" and (
            host == freshdesk_host.casefold()
            or (
                host == "s3.amazonaws.com"
                and value.path.startswith(
                    f"/cdn.freshdesk.com/data/helpdesk/attachments/production/{attachment_id}/"
                )
            )
        )

    if not attachment_id.isdigit() or not trusted(parsed):
        raise ValueError("Freshdesk attachment URL is not trusted")
    wait_for_freshdesk_slot()
    try:
        with requests.get(
            url,
            auth=_auth() if parsed.hostname == freshdesk_host else None,
            stream=True,
            timeout=30,
        ) as response:
            response.raise_for_status()
            if not trusted(urlparse(response.url)):
                raise ValueError("Freshdesk attachment redirected to an untrusted URL")
            content_length = int(response.headers.get("content-length") or 0)
            if content_length > max_bytes:
                raise ValueError("Freshdesk attachment exceeds the listing upload limit")
            content = bytearray()
            for chunk in response.iter_content(1024 * 1024):
                content.extend(chunk)
                if len(content) > max_bytes:
                    raise ValueError("Freshdesk attachment exceeds the listing upload limit")
    except requests.RequestException as exc:
        raise RuntimeError("Freshdesk attachment download failed") from exc
    if not content:
        raise ValueError("Freshdesk attachment is empty")
    return bytes(content)


def ticket_has_attachments(ticket_id: int) -> bool | None:
    """Back-compat wrapper: whether a ticket has any attachment (see
    ticket_attachment_info for the doc/image classification)."""
    has, _ = ticket_attachment_info(ticket_id)
    return has


def enrich_recipient_emails(conn, limit: int = 200, max_workers: int = 4) -> dict:
    """Backfill Freshdesk `to_emails` for attachment tickets created before this field was stored."""
    ids = _recipient_pending_ids(conn, limit)
    if not ids:
        return {"checked": 0, "failed": 0, "pending": 0}
    return _apply_recipient_emails(conn, ids, _lookup_recipient_emails(ids, max_workers))


def _recipient_pending_ids(conn, limit: int = 200) -> list[int]:
    rows = conn.execute(
        """
        SELECT id FROM freshdesk_tickets
        WHERE has_attachments=1 AND recipient_emails_json IS NULL
        ORDER BY updated_at DESC,id DESC LIMIT ?
        """,
        (limit,),
    ).fetchall()
    return [int(row["id"]) for row in rows]


def _lookup_recipient_emails(ids: list[int], max_workers: int = 4) -> dict[int, list[str] | None]:
    """Freshdesk lookups only — no database connection involved."""
    from concurrent.futures import ThreadPoolExecutor, as_completed

    results: dict[int, list[str] | None] = {}

    def fetch(ticket_id: int) -> list[str]:
        ticket = _get(f"/api/v2/tickets/{ticket_id}") or {}
        values = ticket.get("to_emails") or []
        if not isinstance(values, list):
            values = [values]
        return sorted({str(value).strip().casefold() for value in values if str(value).strip()})

    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        futures = {pool.submit(fetch, ticket_id): ticket_id for ticket_id in ids}
        for future in as_completed(futures):
            ticket_id = futures[future]
            try:
                results[ticket_id] = future.result()
            except Exception:
                results[ticket_id] = None
    return results


def _apply_recipient_emails(conn, ids: list[int], results: dict[int, list[str] | None]) -> dict:
    checked = 0
    for ticket_id, recipients in results.items():
        if recipients is None:
            continue
        conn.execute(
            "UPDATE freshdesk_tickets SET recipient_emails_json=? WHERE id=?",
            (json.dumps(recipients), ticket_id),
        )
        checked += 1
    if checked:
        conn.commit()
    return {"checked": checked, "failed": len(ids) - checked, "pending": len(ids) - checked}


def enrich_attachment_flags(
    conn,
    inboxes: Iterable[str] = INVENTORY_UPDATE_INBOXES,
    window_days: int = INVENTORY_UPDATE_WINDOW_DAYS,
    limit: int = 200,
    max_workers: int = 4,
) -> dict:
    """Backfill freshdesk_tickets.has_attachments for recent tickets sent to
    the given inboxes. Only rows with has_attachments IS NULL are checked
    (re-synced/updated tickets reset to NULL, so replies with new attachments
    get re-checked). Bounded by `limit` per run to respect rate limits."""
    ids = _attachment_pending_ids(conn, inboxes, window_days, limit)
    if not ids:
        return {"checked": 0, "flagged": 0, "pending": 0}
    return _apply_attachment_flags(conn, ids, _lookup_attachment_flags(ids, max_workers))


def _attachment_pending_ids(
    conn,
    inboxes: Iterable[str] = INVENTORY_UPDATE_INBOXES,
    window_days: int = INVENTORY_UPDATE_WINDOW_DAYS,
    limit: int = 200,
) -> list[int]:
    """Resolve attachment-free rows in SQL and return the ids that still need
    a Freshdesk lookup. Database only."""
    from datetime import datetime, timedelta, timezone

    inbox_list = [i for i in inboxes if i]
    if not inbox_list:
        return []
    cutoff = (datetime.now(timezone.utc) - timedelta(days=window_days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    placeholders = ",".join("?" for _ in inbox_list)
    inbox_clause = f"""(
        LOWER(support_email) IN ({placeholders})
        OR EXISTS (
            SELECT 1 FROM json_each(
                CASE WHEN json_valid(COALESCE(recipient_emails_json,'[]'))
                     THEN COALESCE(recipient_emails_json,'[]') ELSE '[]' END
            ) recipient
            WHERE LOWER(CAST(recipient.value AS TEXT)) IN ({placeholders})
        )
    )"""
    inbox_params = (*inbox_list, *inbox_list)
    # Rows with no attachments can never be documents — resolve them instantly in
    # SQL (no Freshdesk API call) so the "Inventory" (documents-only) filter
    # converges fast and only real attachment rows consume rate-limited API calls.
    conn.execute(
        f"""UPDATE freshdesk_tickets SET attachment_kind = 'none'
             WHERE {inbox_clause}
               AND created_at >= ?
               AND has_attachments = 0
               AND attachment_kind IS NULL""",
        (*inbox_params, cutoff),
    )
    conn.commit()
    # Only rows that still need a Freshdesk lookup: never-checked, or checked as
    # having attachments but not yet classified as doc/image.
    rows = conn.execute(
        f"""SELECT id FROM freshdesk_tickets
             WHERE {inbox_clause}
               AND created_at >= ?
               AND (has_attachments IS NULL OR (has_attachments = 1 AND attachment_kind IS NULL))
             ORDER BY created_at DESC
             LIMIT ?""",
        (*inbox_params, cutoff, limit),
    ).fetchall()
    return [r["id"] for r in rows]


def _lookup_attachment_flags(ids: list[int], max_workers: int = 4) -> dict[int, tuple[bool | None, str | None]]:
    """Freshdesk lookups only — no database connection involved."""
    from concurrent.futures import ThreadPoolExecutor, as_completed

    results: dict[int, tuple[bool | None, str | None]] = {}
    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        futures = {pool.submit(ticket_attachment_info, tid): tid for tid in ids}
        for fut in as_completed(futures):
            tid = futures[fut]
            try:
                results[tid] = fut.result()
            except Exception:
                results[tid] = (None, None)
    return results


def _apply_attachment_flags(conn, ids: list[int], results: dict[int, tuple[bool | None, str | None]]) -> dict:
    checked = flagged = 0
    for tid, (has, kind) in results.items():
        if has is None:
            continue  # transient failure — retry on next run
        conn.execute(
            "UPDATE freshdesk_tickets SET has_attachments=?, attachment_kind=? WHERE id=?",
            (1 if has else 0, kind or "none", tid),
        )
        checked += 1
        if has:
            flagged += 1
    if checked:
        conn.commit()
    return {"checked": checked, "flagged": flagged, "pending": len(ids) - checked}


# ── Existing helper functions ────────────────────────────────────

def _normalize_category(ticket: dict) -> str | None:
    """Map Freshdesk type/tags to a standard category."""
    # ... existing code
    pass
