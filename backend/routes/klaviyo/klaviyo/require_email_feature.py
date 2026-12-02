# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations
"""
Klaviyo Analytics endpoints.
"""

import asyncio
import json
import csv
import io
import os
import re
import requests
import httpx
import threading
from concurrent.futures import ThreadPoolExecutor
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from fastapi import APIRouter, Depends, Query, UploadFile, File, HTTPException
from fastapi.responses import JSONResponse
from typing import Any, List
from pathlib import Path

from auth import require_section
from services.dashboard_features import enforce_dashboard_feature
from database import get_db
from config import settings
from redis_cache import cache_get, cache_set, cache_delete
from services.sheets import read_sheet, read_sheet_cached, read_sheet_as_dicts, parse_num, parse_int, get_sheet_title_by_gid
from services.klaviyo.klaviyo_sync import sync_klaviyo, _ensure_sync_log_table, _get_headers

router = APIRouter(prefix="/api/klaviyo", tags=["klaviyo"])


def _require_email_feature(key: str, *, need_edit: bool = False):
    base = require_section("email", need_edit=need_edit)

    def checker(user: dict = Depends(base)):
        enforce_dashboard_feature(user, "email", key)
        return user
    return checker


def _require_email_totals(refresh: bool = False, user: dict = Depends(require_section("email"))):
    # The header refresh exists on every tab; it refetches these same totals.
    # Normal overview queries do not acquire the independent header action.
    key = "can_feature_email_refresh" if refresh else "can_feature_email_overview"
    enforce_dashboard_feature(user, "email", key)
    return user



FLOW_REVENUE_HEADERS = [
    "Flow Name", "Status", "30d Revenue", "Prev 30d Revenue", "Revenue Δ%",
    "30d Delivered", "Open Rate", "Click Rate",
]


def _parse_date(value: str | None):
    if not value:
        return None
    try:
        return datetime.fromisoformat(str(value)[:10]).date()
    except Exception:
        return None


def _money(value: float) -> str:
    return f"${value:,.0f}"


def _pct(value: float | None) -> str:
    return "N/A" if value is None else f"{value:.0f}%"


def _live_flow_map() -> dict[str, str]:
    """Fetch currently live flow id -> name from Klaviyo API."""
    if not settings.KLAVIYO_API_KEY:
        return {}
    flows: dict[str, str] = {}
    url = "https://a.klaviyo.com/api/flows/"
    params = {"page[size]": 50}
    try:
        while url:
            resp = requests.get(url, headers=_get_headers(settings.KLAVIYO_API_KEY), params=params, timeout=25)
            resp.raise_for_status()
            data = resp.json()
            for item in data.get("data", []) or []:
                attrs = item.get("attributes", {}) or {}
                if str(attrs.get("status") or "").lower() == "live":
                    name = attrs.get("name")
                    if item.get("id") and name:
                        flows[item["id"]] = name
            url = (data.get("links") or {}).get("next")
            params = None
    except Exception as e:
        print(f"[Klaviyo] Failed to fetch live flows: {e}")
    return flows


def _flow_revenue_by_name(start_dt: str, end_dt: str, live_flow_map: dict[str, str]) -> dict[str, float]:
    """Fetch Placed Order revenue grouped by Klaviyo $attributed_flow."""
    if not settings.KLAVIYO_API_KEY:
        return {}
    try:
        metric_ids = _resolve_metrics(settings.KLAVIYO_API_KEY)
        revenue_metric = metric_ids.get("revenue")
        if not revenue_metric:
            return {}
        data = _query_metric_aggregate(
            settings.KLAVIYO_API_KEY,
            revenue_metric,
            start_dt,
            end_dt,
            by_dimensions=["$attributed_flow"],
            measurements=["sum_value"],
        )
        out: dict[str, float] = defaultdict(float)
        for series in data.get("data", {}).get("attributes", {}).get("data", []) or []:
            flow_id = (series.get("dimensions") or [""])[0]
            flow_name = live_flow_map.get(flow_id)
            if not flow_name:
                continue
            values = series.get("measurements", {}).get("sum_value", []) or []
            out[flow_name] += sum(float(v or 0) for v in values)
        return out
    except Exception as e:
        print(f"[Klaviyo] Failed to fetch flow revenue: {e}")
        return {}


def _live_flow_revenue_tab() -> dict:
    """Build Flow Revenue tab from synced Klaviyo API data, active/live flows only."""
    today = datetime.utcnow().date()
    curr_start = today - timedelta(days=29)
    curr_end = today
    prev_start = curr_start - timedelta(days=30)
    prev_end = curr_start - timedelta(days=1)

    live_flow_map = _live_flow_map()
    live_flows = set(live_flow_map.values())
    if not live_flows:
        return {"headers": FLOW_REVENUE_HEADERS, "rows": [], "error": "No live flows found from Klaviyo API"}

    curr_start_dt = datetime.combine(curr_start, datetime.min.time()).strftime("%Y-%m-%dT00:00:00Z")
    curr_end_dt = datetime.combine(curr_end + timedelta(days=1), datetime.min.time()).strftime("%Y-%m-%dT00:00:00Z")
    prev_start_dt = datetime.combine(prev_start, datetime.min.time()).strftime("%Y-%m-%dT00:00:00Z")
    prev_end_dt = datetime.combine(prev_end + timedelta(days=1), datetime.min.time()).strftime("%Y-%m-%dT00:00:00Z")
    curr_revenue_by_flow = _flow_revenue_by_name(curr_start_dt, curr_end_dt, live_flow_map)
    prev_revenue_by_flow = _flow_revenue_by_name(prev_start_dt, prev_end_dt, live_flow_map)

    with get_db() as conn:
        cols = {r["name"] for r in conn.execute("PRAGMA table_info(klaviyo_message_performance)").fetchall()}
        attr_expr = "attribute_name" if "attribute_name" in cols else "message_name"
        has_opened_col = "opened" in cols
        opened_expr = "opened" if has_opened_col else "0"
        clicked_expr = "clicked" if "clicked" in cols else "0"
        rows = [
            dict(r) for r in conn.execute(
                f"""
                SELECT date, {attr_expr} AS flow_name, delivered,
                       {opened_expr} AS opened, {clicked_expr} AS clicked,
                       open_rate_pct, click_rate_pct, revenue_generated
                  FROM klaviyo_message_performance
                 WHERE message_type = 'Flow'
                   AND date >= ? AND date <= ?
                   AND length(coalesce({attr_expr}, '')) > 0
                """,
                (prev_start.isoformat(), curr_end.isoformat()),
            ).fetchall()
        ]

    agg: dict[str, dict] = {}
    prev_rev: dict[str, float] = defaultdict(float)
    for r in rows:
        flow = r.get("flow_name") or ""
        if flow not in live_flows:
            continue
        d = _parse_date(r.get("date"))
        if not d:
            continue
        delivered = int(r.get("delivered") or 0)
        if prev_start <= d <= prev_end:
            continue
        if curr_start <= d <= curr_end:
            item = agg.setdefault(flow, {"revenue": 0.0, "delivered": 0, "open_events": 0.0, "click_events": 0.0})
            item["delivered"] += delivered
            opened_val = int(r.get("opened") or 0)
            clicked_val = int(r.get("clicked") or 0)
            if opened_val or clicked_val:
                item["open_events"] += opened_val
                item["click_events"] += clicked_val
            else:
                # Fallback for rows without opened/clicked columns (legacy data)
                item["open_events"] += delivered * float(r.get("open_rate_pct") or 0) / 100
                item["click_events"] += delivered * float(r.get("click_rate_pct") or 0) / 100

    out_rows = []
    for flow, item in sorted(agg.items(), key=lambda kv: curr_revenue_by_flow.get(kv[0], 0.0), reverse=True):
        revenue = curr_revenue_by_flow.get(flow, 0.0)
        delivered = item["delivered"]
        prior = prev_revenue_by_flow.get(flow, 0.0)
        delta = ((revenue - prior) / prior * 100) if prior else None
        open_rate = (item["open_events"] / delivered * 100) if delivered else 0.0
        click_rate = (item["click_events"] / delivered * 100) if delivered else 0.0
        out_rows.append({
            "Flow Name": flow,
            "Status": "LIVE",
            "30d Revenue": _money(revenue),
            "Prev 30d Revenue": _money(prior),
            "Revenue Δ%": _pct(delta),
            "30d Delivered": str(delivered),
            "Open Rate": f"{open_rate:.1f}%",
            "Click Rate": f"{click_rate:.1f}%",
        })

    return {"headers": FLOW_REVENUE_HEADERS, "rows": out_rows}


def _top_counts(counter: Counter, limit: int = 8) -> list[dict]:
    return [{"name": k, "count": v} for k, v in counter.most_common(limit) if k]


def _customer_intel_ai(aggregate: dict) -> dict:
    from services.llm_fallback import chat_completion_with_fallback, is_llm_configured

    if not is_llm_configured():
        return {
            "summary": "OpenAI/DeepSeek is not configured, so this section is showing the rule-based customer intelligence audit.",
            "opportunities": [],
            "risks": [],
            "campaigns": [],
        }

    prompt_payload = {
        "metric_notes": {
            "date_filter": "Rows are filtered by Last Order Date within the selected range.",
            "total_spend": "total_spend is the sum of each filtered customer's Total Spend (365d), not revenue booked only inside the selected range.",
            "avg_aov": "avg_aov is averaged from the sheet AOV column for filtered customers.",
            "vip_rule": "VIP means spend >= 2000, AOV >= 1000, or frequency >= 4.",
            "risk_rule": "Risk customers are rows with a non-empty Anomaly/Risk Flag.",
        },
        "totals": aggregate.get("totals"),
        "top_stores": aggregate.get("by_store", [])[:8],
        "health": aggregate.get("health", [])[:8],
        "personas": aggregate.get("personas", [])[:8],
        "risks": aggregate.get("risks", [])[:8],
        "recommendations": aggregate.get("recommendations", [])[:8],
    }

    try:
        resp = chat_completion_with_fallback(
            model=settings.OPENAI_MODEL,
            operation="klaviyo.customer_intelligence",
            openai_timeout=35,
            deepseek_timeout=35,
            response_format={"type": "json_object"},
            messages=[
                {
                    "role": "system",
                    "content": (
                        "You are a lifecycle marketing analyst. Analyze aggregated customer intelligence "
                        "for an ecommerce dress retailer. Use only the provided aggregates and metric notes. "
                        "Do not describe Total Spend as range revenue; it is 365d spend for customers active in the selected range. "
                        "Do not ask for more data. Return JSON only with "
                        "keys: summary string, opportunities array of strings, risks array of strings, "
                        "campaigns array of strings. Keep it concise and actionable."
                    ),
                },
                {"role": "user", "content": json.dumps(prompt_payload, ensure_ascii=False)},
            ],
        )
        raw = resp.choices[0].message.content or "{}"
        parsed = json.loads(raw)
        return {
            "summary": str(parsed.get("summary") or ""),
            "opportunities": [str(x) for x in parsed.get("opportunities") or []][:5],
            "risks": [str(x) for x in parsed.get("risks") or []][:5],
            "campaigns": [str(x) for x in parsed.get("campaigns") or []][:5],
        }
    except Exception as exc:
        print(f"[KlaviyoAI] customer intelligence AI failed: {exc}")
        return {
            "summary": _rule_customer_intel_summary(aggregate),
            "opportunities": [],
            "risks": [],
            "campaigns": [],
        }


def _rule_customer_intel_summary(aggregate: dict) -> str:
    totals = aggregate.get("totals") or {}
    top_store = (aggregate.get("by_store") or [{}])[0]
    top_risk = (aggregate.get("risks") or [{}])[0]
    customers = int(totals.get("customers") or 0)
    spend = float(totals.get("total_spend") or 0)
    vip = int(totals.get("vip_customers") or 0)
    risk = int(totals.get("risk_customers") or 0)
    risk_pct = round((risk / customers) * 100) if customers else 0
    store_name = top_store.get("store") or "top store"
    store_spend = float(top_store.get("spend") or 0)
    risk_name = top_risk.get("name") or "no major risk segment"
    return (
        f"Klaviyo customer intelligence covers {customers:,} customers with ${spend:,.0f} total spend; "
        f"{vip:,} customers are VIP-level and {risk:,} ({risk_pct}%) are risk flagged. "
        f"{store_name} leads with ${store_spend:,.0f} spend, while the main improvement area is {risk_name}."
    )


@router.get("/totals")
def get_klaviyo_totals(
    start_date: str | None = None,
    end_date: str | None = None,
    user: dict = Depends(_require_email_totals),
):
    """Retrieve Klaviyo daily performance metrics, sorted by date ASC."""
    query = "SELECT * FROM klaviyo_daily_totals WHERE 1=1"
    params = []
    
    if start_date:
        query += " AND date >= ?"
        params.append(start_date)
    if end_date:
        query += " AND date <= ?"
        params.append(end_date)
        
    query += " ORDER BY date ASC"
    
    with get_db() as conn:
        rows = conn.execute(query, params).fetchall()
        
    return [dict(r) for r in rows]


@router.get("/messages")
def get_klaviyo_messages(
    start_date: str | None = None,
    end_date: str | None = None,
    message_type: str | None = None,
    search: str | None = None,
    limit: int = 100,
    offset: int = 0,
    user: dict = Depends(_require_email_feature("can_feature_email_overview")),
):
    """Retrieve message performance logs (campaigns & flows).

    Returns ALL daily snapshot rows within the selected [start_date, end_date]
    window (not just the latest MAX(date) snapshot). The frontend aggregates
    these per message — summing delivered / opened / clicked / revenue /
    bounced / spam and computing rates as (opened|clicked / delivered). This is
    what makes the historical totals (Delivered, Revenue, Open Rate, Click Rate,
    Bounced, Spam) match the reference dashboard.

    Why the previous MAX(date) approach was wrong:
      • It collapsed each message to a single latest-day snapshot, on which
        `delivered` is 0 (the send happened on an earlier day) → totals summed
        to 0 and rendered as "—".
      • It ignored the date range entirely, so the returned snapshot date could
        fall OUTSIDE the selected window → the table showed "No messages".

    Also computes `campaign_send_date` per message (the date carrying the
    maximum `delivered`, i.e. the actual send day) so the "Sent Date" column
    matches the reference regardless of the selected window.
    """
    where_clauses = ["1=1"]
    params: list = []

    if message_type:
        where_clauses.append("p.message_type = ?")
        params.append(message_type)
    if search:
        where_clauses.append("(p.message_name LIKE ? OR p.subject_line LIKE ?)")
        params.extend([f"%{search}%", f"%{search}%"])

    # The message log intentionally stays independent of the dashboard date
    # preset. Klaviyo campaigns/flows often keep accumulating metrics after the
    # original send date; filtering this table by send date made some users see
    # an empty log while others with older saved ranges still saw rows.
    # Exclude orphan "ghost" messages: Klaviyo IDs the sync could not resolve to
    # a human-readable name, so it fell back to "Campaign <26-char ULID>" /
    # "Flow Msg <id>" (see klaviyo_sync.py). These rows carry zero deliveries and
    # only leaked attributed revenue — they show up as nameless "Campaign 01K…"
    # rows that the reference dashboard does not display. The pattern is exact:
    # "Campaign " (9 chars) + a 26-char ULID = length 35, so no real campaign
    # name is ever caught by this filter.
    where_clauses.append(
        "NOT (p.message_name LIKE 'Campaign 01%' AND LENGTH(p.message_name) = 35)"
    )
    where_clauses.append("p.message_name NOT LIKE 'Flow Msg %'")

    where_str = " AND ".join(where_clauses)
    # `campaign_send_date` = the date holding the largest `delivered` value for
    # each message across its FULL history (send day). Computed independently of
    # the date window so a short preset still shows the true send date. MIN(date)
    # breaks ties deterministically.
    query = f"""
        SELECT p.*, sd.campaign_send_date
        FROM klaviyo_message_performance p
        LEFT JOIN (
            SELECT message_name, MIN(date) AS campaign_send_date
            FROM klaviyo_message_performance
            WHERE (message_name, delivered) IN (
                SELECT message_name, MAX(delivered)
                FROM klaviyo_message_performance
                GROUP BY message_name
            )
            GROUP BY message_name
        ) sd ON p.message_name = sd.message_name
        WHERE {where_str}
        ORDER BY p.date ASC
        LIMIT ? OFFSET ?
    """
    full_params = params + [limit, offset]

    with get_db() as conn:
        rows = conn.execute(query, full_params).fetchall()

    return [dict(r) for r in rows]


# =========================================================================
# ACCOUNT USAGE  —  Klaviyo Billing Usage + Account details (live, cached)
# =========================================================================
# Small in-process cache so re-opening the "Klaviyo" tab does not hammer the
# billing-usage rate limit (10/s burst, 150/m steady). TTL is short so the
# figures stay fresh; pass ?refresh=true to force a live re-fetch.
_ACCOUNT_USAGE_CACHE: dict = {"data": None, "ts": 0.0}
_ACCOUNT_USAGE_TTL = 120  # seconds (live API part; derived usage is always fresh)
_ACCOUNT_USAGE_LOCK = threading.Lock()
_ACCOUNT_USAGE_EXECUTOR = ThreadPoolExecutor(max_workers=2, thread_name_prefix="klaviyo-usage")

# Klaviyo Billing Usage is a beta API and needs a beta revision header.
_BILLING_USAGE_REVISION = "2026-07-15.pre"


def _prettify_usage_id(usage_id: str) -> str:
    """'email_sends' -> 'Email Sends' for a human-readable card title."""
    parts = [w for w in re.split(r"[_\-\s]+", usage_id or "") if w]
    return " ".join(w.capitalize() for w in parts) or (usage_id or "")


# ── Plan caps for the "what's remaining" view ────────────────────────────────
# Klaviyo's billing-usage endpoint (beta, scope 'usage:read') is the source of
# truth for plan caps. When that scope is not on the key, we fall back to these
# configurable caps so the owner ALWAYS sees "what's left". Defaults mirror the
# account's current plan (Klaviyo → Settings → Billing → Overview) and can be
# overridden per-environment without a code change.
_PLAN_CAPS = {
    "profiles": int(os.getenv("KLAVIYO_CAP_PROFILES", "27000") or 0),
    "emails":   int(os.getenv("KLAVIYO_CAP_EMAILS",   "270000") or 0),
    "mobile":   int(os.getenv("KLAVIYO_CAP_MOBILE",   "1250") or 0),
}


def _period_totals(rows, start_date: str | None, end_date: str | None) -> dict:
    """Aggregate synced daily rows over the inclusive window [start_date, end_date].

    This is what makes the tab honor the dashboard's top date filter: pick a
    short window (e.g. last 7 days) and the period figures reflect exactly that
    window — dropping to zero when nothing was sent, which is the behavior the
    owner asked for.
    """
    s = (start_date or "")[:10]
    e = (end_date or "")[:10]
    emails = subs = 0
    revenue = total_revenue = 0.0
    list_end = 0
    date_end = None
    for r in rows:
        d = (r["date"] or "")[:10]
        if not d or (s and d < s) or (e and d > e):
            continue
        emails += int(r["total_sent"] or 0)
        subs += int(r["net_new_subscribers"] or 0)
        revenue += float(r["klaviyo_attributed_revenue"] or 0.0)
        total_revenue += float(r["total_revenue"] or 0.0)
        if r["total_list_size"] is not None:
            list_end = int(r["total_list_size"])
        date_end = d
    return {
        "start": s or None,
        "end": e or None,
        "emails_sent": emails,
        "net_new_subscribers": subs,
        "klaviyo_revenue": round(revenue, 2),
        "total_revenue": round(total_revenue, 2),
        "active_profiles_end": list_end,
        "as_of": date_end,
    }


def _plan_usage_from_caps(active_profiles: int, emails_month: int, mobile_used: int = 0) -> list[dict]:
    """Build 'remaining' rows from configurable plan caps + current-month usage.

    Used only when the live billing-usage API (usage:read) returns nothing, so
    the Remaining section still renders. Shape matches the live billing-usage
    rows so the frontend has a single rendering path.
    """
    def row(rid: str, label: str, used, cap, unit: str) -> dict:
        used = int(used or 0)
        cap = int(cap or 0)
        remaining = (cap - used) if cap else None
        pct = round(used / cap * 100, 1) if cap else None
        return {
            "id": rid, "label": label, "used": used, "max": cap or None,
            "remaining": remaining, "pct": pct, "unit": unit,
            "period_start": None, "period_end": None, "as_of": None,
        }
    caps = _PLAN_CAPS
    return [
        row("profiles", "Active Profiles", active_profiles, caps["profiles"], "profiles"),
        row("emails", "Email Sends", emails_month, caps["emails"], "emails"),
        row("mobile", "Mobile Messaging", mobile_used, caps["mobile"], "credits"),
    ]


def _compute_derived_usage(start_date: str | None = None, end_date: str | None = None) -> dict | None:
    """Usage figures derived from already-synced Klaviyo data (klaviyo_daily_totals).

    Klaviyo's Billing Usage endpoint (plan caps) needs the beta 'usage:read'
    scope, which not every key has. Independent of that scope, the account
    already syncs the raw numbers that matter for a usage view: email send
    volume, active profiles (list size), net-new subscribers and Klaviyo-
    attributed revenue. We roll those up per calendar month (last 12), a
    current-month summary, AND a `period` block over the selected date window so
    the tab stays in sync with the dashboard's top date filter.
    """
    try:
        with get_db() as conn:
            rows = conn.execute(
                "SELECT date, total_sent, net_new_subscribers, "
                "klaviyo_attributed_revenue, total_list_size, total_revenue "
                "FROM klaviyo_daily_totals ORDER BY date"
            ).fetchall()
    except Exception:
        return None

    if not rows:
        return None

    monthly: dict[str, dict] = {}
    latest_list = 0
    latest_date = None
    for r in rows:
        ym = (r["date"] or "")[:7]
        if not ym:
            continue
        m = monthly.setdefault(ym, {
            "month": ym, "emails_sent": 0, "net_new_subscribers": 0,
            "klaviyo_revenue": 0.0, "list_size": 0,
        })
        m["emails_sent"] += int(r["total_sent"] or 0)
        m["net_new_subscribers"] += int(r["net_new_subscribers"] or 0)
        m["klaviyo_revenue"] += float(r["klaviyo_attributed_revenue"] or 0.0)
        if r["total_list_size"] is not None:
            m["list_size"] = int(r["total_list_size"])   # last (max date) of month
            latest_list = int(r["total_list_size"])
        latest_date = r["date"]

    monthly_list = [
        {**v, "klaviyo_revenue": round(v["klaviyo_revenue"], 2)}
        for v in sorted(monthly.values(), key=lambda x: x["month"])
    ][-12:]
    cur = monthly_list[-1] if monthly_list else None

    # Period block honors the selected window; defaults to the full synced range.
    period = _period_totals(rows, start_date, end_date)

    return {
        "as_of": latest_date,
        "current_month": cur["month"] if cur else None,
        "active_profiles": latest_list,
        "emails_sent_month": cur["emails_sent"] if cur else 0,
        "net_new_subscribers_month": cur["net_new_subscribers"] if cur else 0,
        "klaviyo_revenue_month": cur["klaviyo_revenue"] if cur else 0.0,
        "period": period,
        "monthly": monthly_list,
    }


@router.get("/account-usage")
def get_klaviyo_account_usage(
    start_date: str | None = None,
    end_date: str | None = None,
    refresh: bool = False,
    user: dict = Depends(require_section('email', need_sub_view='can_sub_view_email_klaviyo')),
):
    if refresh:
        enforce_dashboard_feature(user, "email", "can_feature_email_account_refresh")
    # Only one request fills the live cache; waiting readers reuse that result.
    with _ACCOUNT_USAGE_LOCK:
        return _get_klaviyo_account_usage(start_date, end_date, refresh)


def _get_klaviyo_account_usage(start_date=None, end_date=None, refresh=False):
    """Live Klaviyo account + billing-usage snapshot powering the 'Klaviyo' tab.

    Aggregates two Klaviyo REST endpoints into one UI-ready payload:
      • GET /api/billing-usage  (beta, revision 2026-07-15.pre, scope usage:read)
        -> current-period usage vs plan cap for every usage type, plus the
           billing period (period_start/period_end) and unit.
      • GET /api/accounts/      -> account metadata (organization, currency,
           timezone, sender info) for the "account basis" view.

    Never raises for API-key / scope / upstream problems: it reports
    status='unavailable' with a human-readable reason so the tab renders a clean
    empty state instead of a 500.
    """
    import time
    now = time.time()
    # Serve the (rate-limited) live API part from cache when fresh, but always
    # re-attach derived usage from the DB so the numbers reflect the latest sync.
    if (not refresh and _ACCOUNT_USAGE_CACHE["data"] is not None
            and (now - _ACCOUNT_USAGE_CACHE["ts"]) < _ACCOUNT_USAGE_TTL):
        cached = dict(_ACCOUNT_USAGE_CACHE["data"])
        derived = _compute_derived_usage(start_date, end_date)
        cached["derived_usage"] = derived
        # 'remaining' fallback tracks the current billing month, not the date
        # window, but rebuild it here in case the live API part had no caps.
        if cached.get("usage_source") == "derived" and derived:
            cached["usage"] = _plan_usage_from_caps(
                derived.get("active_profiles", 0), derived.get("emails_sent_month", 0)
            )
        return cached

    result = {
        "status": "ok",
        "fetched_at": datetime.utcnow().isoformat() + "Z",
        "account": None,
        "account_error": None,
        "usage": [],
        "usage_error": None,
        "usage_source": None,   # "live" (billing-usage API) | "derived" (plan-cap fallback)
        "rate_limit": None,
    }

    if not settings.KLAVIYO_API_KEY:
        result["status"] = "unavailable"
        result["usage_error"] = "KLAVIYO_API_KEY is not configured on the server."
        derived = _compute_derived_usage(start_date, end_date)
        if derived:
            result["usage"] = _plan_usage_from_caps(
                derived.get("active_profiles", 0), derived.get("emails_sent_month", 0)
            )
            result["usage_source"] = "derived"
        _ACCOUNT_USAGE_CACHE.update(data=dict(result), ts=now)
        result["derived_usage"] = derived
        return result

    base_headers = _get_headers(settings.KLAVIYO_API_KEY)
    usage_headers = dict(base_headers)
    usage_headers["revision"] = _BILLING_USAGE_REVISION
    # Independent reads run together, with a bounded, reusable worker pool.
    account_future = _ACCOUNT_USAGE_EXECUTOR.submit(
        requests.get, "https://a.klaviyo.com/api/accounts/", headers=base_headers, timeout=20
    )
    usage_future = _ACCOUNT_USAGE_EXECUTOR.submit(
        requests.get, "https://a.klaviyo.com/api/billing-usage", headers=usage_headers, timeout=20
    )

    # ── 1) Account details ────────────────────────────────────────────────
    try:
        acc_resp = account_future.result()
        if acc_resp.status_code == 200:
            rows = (acc_resp.json() or {}).get("data") or []
            if rows:
                row = rows[0]
                result["account"] = {"id": row.get("id"), **(row.get("attributes") or {})}
        elif acc_resp.status_code in (401, 403):
            result["account_error"] = (
                "Account details not accessible — the API key is missing the "
                "'accounts:read' scope."
            )
        else:
            result["account_error"] = f"Account fetch returned HTTP {acc_resp.status_code}."
    except Exception as e:
        result["account_error"] = f"Account fetch failed: {e}"

    # ── 2) Billing usage (beta) ───────────────────────────────────────────
    try:
        u_resp = usage_future.result()
        # Surface whatever live rate-limit headers Klaviyo returns, alongside the
        # documented tiers, for the rate-limit panel.
        rl_headers = {
            k: u_resp.headers.get(k)
            for k in ("RateLimit-Limit", "RateLimit-Remaining", "RateLimit-Reset",
                      "X-Rate-Limit-Limit", "X-Rate-Limit-Remaining", "X-Rate-Limit-Reset")
            if k in u_resp.headers
        }
        result["rate_limit"] = {
            "burst_per_sec": 10,
            "steady_per_min": 150,
            "headers": rl_headers or None,
        }
        if u_resp.status_code == 200:
            for item in (u_resp.json() or {}).get("data") or []:
                attrs = item.get("attributes") or {}
                used = attrs.get("usage_used")
                cap = attrs.get("usage_max")
                num = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool)
                remaining = (cap - used) if (num(cap) and num(used)) else None
                pct = round(used / cap * 100, 1) if (num(cap) and cap and num(used)) else None
                result["usage"].append({
                    "id": item.get("id"),
                    "label": _prettify_usage_id(item.get("id") or ""),
                    "used": used,
                    "max": cap,
                    "remaining": remaining,
                    "pct": pct,
                    "unit": attrs.get("unit"),
                    "period_start": attrs.get("period_start"),
                    "period_end": attrs.get("period_end"),
                    "as_of": attrs.get("as_of"),
                })
            if result["usage"]:
                result["usage_source"] = "live"
        elif u_resp.status_code in (401, 403):
            result["usage_error"] = (
                "Billing usage not accessible — the API key is missing the "
                "'usage:read' scope (or the plan has no billing-usage access)."
            )
        elif u_resp.status_code == 404:
            result["usage_error"] = "Billing usage endpoint is not available for this account."
        else:
            result["usage_error"] = f"Billing usage returned HTTP {u_resp.status_code}."
    except Exception as e:
        result["usage_error"] = f"Billing usage fetch failed: {e}"

    # Derived usage (honors the selected date window) + a 'remaining' fallback
    # so the Remaining section always renders, even without the usage:read scope.
    derived = _compute_derived_usage(start_date, end_date)
    if not result["usage"] and derived:
        result["usage"] = _plan_usage_from_caps(
            derived.get("active_profiles", 0), derived.get("emails_sent_month", 0)
        )
        result["usage_source"] = "derived"

    if not result["usage"] and result["account"] is None:
        result["status"] = "unavailable"

    # Cache the live API part only; derived usage is attached fresh on return.
    _ACCOUNT_USAGE_CACHE.update(data=dict(result), ts=time.time())
    result["derived_usage"] = derived
    return result


@router.get("/recommendations")
def get_klaviyo_recommendations(
    start_date: str | None = None,
    end_date: str | None = None,
    user: dict = Depends(require_section("email")),
):
    """Retrieve AI/operational recommendations, sorted by generated_date DESC."""
    query = "SELECT * FROM klaviyo_recommendations WHERE 1=1"
    params = []
    
    if start_date:
        query += " AND generated_date >= ?"
        params.append(start_date)
    if end_date:
        query += " AND generated_date <= ?"
        params.append(end_date)
        
    query += " ORDER BY generated_date DESC, priority ASC"
    
    with get_db() as conn:
        rows = conn.execute(query, params).fetchall()
        
    return [dict(r) for r in rows]


@router.get("/customer-intelligence")
def get_customer_intelligence(
    start_date: str | None = None,
    end_date: str | None = None,
    include_ai: bool = Query(True),
    user: dict = Depends(require_section("email")),
):
    """Read Customer Intelligence sheet and return aggregate lifecycle audit data."""
    cache_key = f"klaviyo:customer_intel:v4:{start_date or ''}:{end_date or ''}:{int(include_ai)}"
    cached = cache_get(cache_key)
    if cached:
        return cached

    headers, rows = read_sheet_as_dicts(settings.CUSTOMER_INTEL_SHEET_ID, settings.CUSTOMER_INTEL_SHEET_TAB)
    start = _parse_date(start_date)
    end = _parse_date(end_date)

    filtered = []
    for row in rows:
        last_order = _parse_date(row.get("Last Order Date"))
        if start and last_order and last_order < start:
            continue
        if end and last_order and last_order > end:
            continue
        filtered.append(row)

    store_stats: dict[str, dict] = defaultdict(lambda: {
        "store": "",
        "customers": 0,
        "spend": 0.0,
        "avg_aov": 0.0,
        "frequency": 0,
        "vip": 0,
        "growth": 0,
        "nurture": 0,
        "risk": 0,
    })
    health = Counter()
    personas = Counter()
    risks = Counter()
    recommendations = Counter()
    top_opportunities = []

    total_spend = 0.0
    total_aov = 0.0
    total_frequency = 0
    vip_count = 0
    risk_count = 0

    for row in filtered:
        store = (row.get("Store") or "Unknown").strip() or "Unknown"
        persona = (row.get("Primary Persona") or "Unknown").strip() or "Unknown"
        health_status = (row.get("Health Status") or "Unknown").strip() or "Unknown"
        risk_flag = (row.get("Anomaly/Risk Flag") or "").strip()
        recommendation = (row.get("Recommendation") or "No recommendation").strip() or "No recommendation"
        spend = parse_num(row.get("Total Spend (365d)")) or 0.0
        aov = parse_num(row.get("AOV")) or 0.0
        frequency = parse_int(row.get("Frequency")) or 0

        health[health_status] += 1
        personas[persona] += 1
        recommendations[recommendation] += 1
        if risk_flag:
            risks[risk_flag] += 1
            risk_count += 1

        is_vip = spend >= 2000 or aov >= 1000 or frequency >= 4
        if is_vip:
            vip_count += 1

        s = store_stats[store]
        s["store"] = store
        s["customers"] += 1
        s["spend"] += spend
        s["avg_aov"] += aov
        s["frequency"] += frequency
        s["vip"] += 1 if is_vip else 0
        s["growth"] += 1 if health_status.lower() == "growth opportunity" else 0
        s["nurture"] += 1 if health_status.lower() == "nurture" else 0
        s["risk"] += 1 if risk_flag else 0

        if is_vip:
            top_opportunities.append({
                "store": store,
                "persona": persona,
                "spend": round(spend, 2),
                "aov": round(aov, 2),
                "frequency": frequency,
                "health_status": health_status,
                "risk_flag": risk_flag,
                "recommendation": recommendation,
            })

        total_spend += spend
        total_aov += aov
        total_frequency += frequency

    by_store = []
    for item in store_stats.values():
        customers = item["customers"] or 1
        by_store.append({
            **item,
            "spend": round(item["spend"], 2),
            "avg_aov": round(item["avg_aov"] / customers, 2),
            "avg_frequency": round(item["frequency"] / customers, 2),
        })
    by_store.sort(key=lambda x: x["spend"], reverse=True)

    top_opportunities.sort(key=lambda x: (x["spend"], x["aov"], x["frequency"]), reverse=True)
    count = len(filtered)
    aggregate = {
        "source": {
            "sheet_id": settings.CUSTOMER_INTEL_SHEET_ID,
            "tab": settings.CUSTOMER_INTEL_SHEET_TAB,
            "headers": headers,
        },
        "totals": {
            "customers": count,
            "total_spend": round(total_spend, 2),
            "avg_aov": round(total_aov / count, 2) if count else 0,
            "avg_frequency": round(total_frequency / count, 2) if count else 0,
            "vip_customers": vip_count,
            "risk_customers": risk_count,
        },
        "by_store": by_store,
        "health": _top_counts(health),
        "personas": _top_counts(personas),
        "risks": _top_counts(risks),
        "recommendations": _top_counts(recommendations),
        "top_opportunities": top_opportunities[:12],
    }
    aggregate["ai"] = _customer_intel_ai(aggregate) if include_ai else None

    cache_set(cache_key, aggregate, ttl=1800)
    return aggregate


@router.post("/sync")
async def trigger_klaviyo_sync(
    lookback_days: int | None = Query(90, ge=1, le=365),
    force_full: bool = Query(False),
    user: dict = Depends(_require_email_feature("can_feature_email_sync", need_edit=True)),
):
    """
    Manually trigger Klaviyo REST API progressive synchronization.

    Sync behaviour
    --------------
    * **full** (first sync or no prior log): fetches the full ``lookback_days`` window.
    * **incremental** (last sync < 6 h ago): re-fetches only the last 3 days to capture
      same-day corrections and yesterday's finalised counts.
    * **gap** (last sync >= 6 h ago): fetches from the last sync window start to today,
      bridging any gap without re-fetching the full 60-day history.
    * **force_full=true**: always fetches the full ``lookback_days`` window regardless of last sync.

    In all modes the sync is non-destructive:
    * Existing rows are updated via UPSERT (never bulk-wiped).
    * Rows no longer present in Klaviyo are removed ONLY within the sync window.
    * Data older than the window is never touched.
    """
    counts = await asyncio.to_thread(sync_klaviyo, lookback_days, force_full)
    # Purge backend Redis cache so the exceptions endpoint rebuilds with fresh data
    cache_delete("klaviyo:exceptions:v15")
    return {
        "success": True,
        "sync_mode": counts.get("sync_mode", "unknown"),
        "window": {
            "start": counts.get("sync_window_start"),
            "end": counts.get("sync_window_end"),
        },
        "daily_totals": {
            "upserted": counts.get("daily_totals_upserted", 0),
            "deleted": counts.get("daily_totals_deleted", 0),
        },
        "message_performance": {
            "upserted": counts.get("message_performance_upserted", 0),
            "deleted": counts.get("message_performance_deleted", 0),
        },
    }


@router.get("/sync/log")
def get_sync_log(
    limit: int = Query(20, ge=1, le=100),
    user: dict = Depends(require_section("email")),
):
    """Return recent Klaviyo sync log entries (most recent first)."""
    with get_db() as conn:
        _ensure_sync_log_table(conn)
        rows = conn.execute(
            "SELECT * FROM klaviyo_sync_log ORDER BY synced_at DESC LIMIT ?",
            (limit,)
        ).fetchall()
    return [dict(r) for r in rows]


async def fetch_sheet_async(client, tab_name, gid, sheet_id):
    try:
        csv_url = f"https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=csv&gid={gid}"
        r_csv = await client.get(csv_url, timeout=10.0)
        r_csv.raise_for_status()
        
        # Force UTF-8 decoding of the raw bytes to preserve emojis
        text_content = r_csv.content.decode('utf-8')
        reader = csv.reader(io.StringIO(text_content))
        raw = list(reader)
        
        headers = []
        rows = []
        if len(raw) > 0:
            for i, h in enumerate(raw[0]):
                key = h.strip() or f"Col_{i}"
                if key in headers:
                    key = f"{key}_{i}"
                headers.append(key)
                
            for row in raw[1:]:
                d = {}
                for i, h in enumerate(headers):
                    d[h] = row[i] if i < len(row) else ""
                rows.append(d)
                
        return tab_name, {"headers": headers, "rows": rows}
    except Exception as e:
        return tab_name, {"headers": [], "rows": [], "error": f"Failed to fetch CSV for {tab_name}: {e}"}


# ── Messaging Engagement DB Endpoints ───────────────────────────────────────

_STORE_NAMES = ["wdo", "kos", "im"]
_MESSAGE_STORE_NAMES = ["wdo", "kos", "im", "tdo", "klaviyo"]


def _col_letter(index: int) -> str:
    if index < 0:
        return ""
    result = ""
    while index >= 0:
        result = chr(65 + (index % 26)) + result
        index = (index // 26) - 1
    return result


def _sheet_url_parts(url: str) -> tuple[str, int]:
    match_id = re.search(r"/d/([a-zA-Z0-9-_]+)", url or "")
    match_gid = re.search(r"gid=(\d+)", url or "")
    sheet_id = match_id.group(1) if match_id else "1y59MJxuJeY-OvobF7p1okmUO73zdfRg3iQABxGP9Bn0"
    gid = int(match_gid.group(1)) if match_gid else 0
    return sheet_id, gid


def _campaign_sheet_url_for_store(store: str) -> tuple[str, bool]:
    """The campaign sheet for a store, and whether it is the store's OWN sheet.

    KOS and IM may legitimately share the WDO workbook: the reader below
    filters on a ``store`` column when the sheet has one, so one sheet can
    serve all three. That is why the fallback exists and why it stays.

    What it must NOT do is fall back SILENTLY. If KOS has no sheet of its own
    and the WDO sheet has no ``store`` column to tell the rows apart, every
    WDO row comes back labelled KOS — real-looking numbers for the wrong
    store, with nothing on screen saying so. The second element of the tuple
    lets the caller tell the two cases apart and refuse the unsafe one.
    """
    store = store.lower()
    if store == "kos":
        own = getattr(settings, "KOS_CAMPAIGN_SHEET_URL", "") or ""
        return (own or settings.WDO_CAMPAIGN_SHEET_URL, bool(own))
    if store == "im":
        own = getattr(settings, "IM_CAMPAIGN_SHEET_URL", "") or ""
        return (own or settings.WDO_CAMPAIGN_SHEET_URL, bool(own))
    return (settings.WDO_CAMPAIGN_SHEET_URL, True)


def _sheet_columns_from_raw(raw_rows: list[list[Any]]) -> list[dict[str, Any]]:
    if not raw_rows:
        return []
    width = max(len(raw_rows[0]), max((len(row) for row in raw_rows[1:]), default=0))
    columns: list[dict[str, Any]] = []
    for idx in range(width):
        header = str(raw_rows[0][idx]).strip() if idx < len(raw_rows[0]) else ""
        has_data = any(idx < len(row) and str(row[idx]).strip() for row in raw_rows[1:])
        if not header and not has_data:
            continue
        columns.append({
            "name": header,
            "col_index": idx,
            "letter": _col_letter(idx),
        })
    return columns


def _dict_rows_with_sheet_rows(raw_rows: list[list[Any]], columns: list[dict[str, Any]]) -> tuple[list[str], list[dict[str, Any]]]:
    headers = [str(col["name"] or col["letter"] or f"Column {int(col['col_index']) + 1}") for col in columns]
    rows: list[dict[str, Any]] = []
    for row_idx, source in enumerate(raw_rows[1:], start=2):
        row: dict[str, Any] = {"_sheet_row": row_idx}
        has_data = False
        for col, header in zip(columns, headers):
            col_idx = int(col["col_index"])
            value = source[col_idx] if col_idx < len(source) else ""
            value = str(value or "").strip()
            row[header] = value
            row[f"__sheet_col_{col_idx}"] = value
            if value:
                has_data = True
        if has_data:
            rows.append(row)
    return headers, rows


_MONTH_ABBR = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4,
    "may": 5, "jun": 6, "jul": 7, "aug": 8,
    "sep": 9, "oct": 10, "nov": 11, "dec": 12,
}


def _parse_sheet_date(value: str) -> date | None:
    """Parse 'Mon DD' or 'Mon DD, YYYY' format to date."""
    if not value:
        return None
    cleaned = value.strip()
    parts = cleaned.replace(",", "").split()
    if len(parts) < 2:
        return None
    month = _MONTH_ABBR.get(parts[0].lower()[:3])
    if not month:
        return None
    try:
        day = int(parts[1])
    except ValueError:
        return None
    year = int(parts[2]) if len(parts) >= 3 else datetime.utcnow().year
    try:
        parsed = date(year, month, day)
        # Clamp future dates to previous year
        if parsed > date.today():
            parsed = parsed.replace(year=year - 1)
        return parsed
    except ValueError:
        return None


TDO_MESSAGE_TSV_PATH = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "..", "..", "data", "klaviyo_tdo_messages.tsv")
)


def _tdo_message_tsv_rows(start_date: str | None, end_date: str | None) -> list[dict]:
    """Read the exported TDO message performance TSV used by the dashboard table."""
    if not os.path.exists(TDO_MESSAGE_TSV_PATH):
        return []

    # For TDO this TSV is the explicit source file selected by the user.
    # Show its rows for every preset (7/14/30/60/90); only analytics are zeroed.
    def clean(value) -> str:
        return str(value or "").strip()

    rows: list[dict] = []
    with open(TDO_MESSAGE_TSV_PATH, "r", encoding="utf-8-sig", newline="") as fh:
        reader = csv.DictReader(fh, delimiter="	")
        for src in reader:
            name = clean(src.get("Name"))
            if not name:
                continue

            sent_date = clean(src.get("Sent Date"))
            row_type = clean(src.get("Type")) or "Campaign"
            display_type = "Flow" if row_type.lower() in {"automation", "flow"} else "Campaign"

            # TDO export is used as the source of message identity only here.
            # Analytics are intentionally zeroed for every date preset (7/14/30/60/90).
            rows.append({
                "store": "tdo",
                "email_campaign_name": name,
                "subject_line": "",
                "channel": display_type,
                "type": display_type,
                "status": clean(src.get("Status")) or "—",
                "scheduled_date": "",
                "sent_date_campaign": "",
                "day_name": "",
                "revenue_generated": 0.0,
                "orders_driven": 0,
                "aov": 0.0,
                "top_purchased_styles": "—",
                "spend": 0.0,
                "delivered": 0,
                "delivery_rate": "0%",
                "open_rate": "0%",
                "click_rate": "0%",
                "conversion_rate": "0%",
                "bounced": 0,
                "skipped": 0,
                "spam": 0,
                "unsubscribe": 0,
                "raw_open": 0,
                "raw_click": 0,
            })

    rows.sort(key=lambda x: (_parse_sheet_date(x.get("scheduled_date")) or date.min), reverse=True)
    return rows


def to_int(val) -> int:
    """Best-effort int from sheet cells like '520', '90', '' -> 0."""
    try:
        s = re.sub(r"[^0-9\-]", "", str(val if val is not None else ""))
        return int(s) if s not in ("", "-") else 0
    except Exception:
        return 0


def to_float(val) -> float:
    """Best-effort float from sheet cells like '$1,079.00', '', '-' -> 0.0."""
    try:
        s = re.sub(r"[^0-9.\-]", "", str(val if val is not None else ""))
        return float(s) if s not in ("", "-", ".") else 0.0
    except Exception:
        return 0.0
