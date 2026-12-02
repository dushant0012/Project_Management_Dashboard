"""
cs_audit.py — CS Full Audit API

All endpoints are under /api/cs-audit.
Requires customer_service section permission.
"""
from __future__ import annotations

import json
import logging
import statistics
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, field_validator

from config import settings
from database import get_db
from auth import require_section
from redis_cache import cache_get, cache_set, cache_delete_pattern

log = logging.getLogger(__name__)

router = APIRouter(prefix="/api/cs-audit", tags=["cs-audit"])

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------
SLA_FIRST_RESPONSE_SECS = settings.CS_SLA_FIRST_RESPONSE_SECS  # 14_400 = 4h
SLA_RESOLUTION_SECS     = settings.CS_SLA_RESOLUTION_SECS       # 86_400 = 24h


# ---------------------------------------------------------------------------
# Pydantic models
# ---------------------------------------------------------------------------
class OutcomeCreate(BaseModel):
    ticket_id: int
    outcome: str
    customer_email: str | None = None
    order_id: str | None = None
    order_value: float | None = None
    resolution_method: str | None = None

    @field_validator("outcome")
    @classmethod
    def validate_outcome(cls, v: str) -> str:
        """Ensure outcome is one of the allowed CS case result values."""
        allowed = {"refund_given", "refund_refused", "exchange", "escalated", "resolved"}
        if v not in allowed:
            raise ValueError(f"outcome must be one of {allowed}")
        return v


class FraudReviewUpdate(BaseModel):
    review_status: str
    review_note: str | None = None

    @field_validator("review_status")
    @classmethod
    def validate_status(cls, v: str) -> str:
        """Ensure review_status is one of the allowed values."""
        allowed = {"confirmed_fraud", "false_positive", "monitoring"}
        if v not in allowed:
            raise ValueError(f"review_status must be one of {allowed}")
        return v


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def _iso_days_ago(days: int) -> str:
    """Return a YYYY-MM-DD date string for `days` ago (UTC)."""
    return (datetime.now(timezone.utc) - timedelta(days=days)).strftime("%Y-%m-%d")


def _wow_delta(current: float, prior: float) -> float | None:
    """Compute week-over-week % change. Returns None when prior is zero."""
    if prior == 0:
        return None
    return round((current - prior) / prior * 100, 1)


# ---------------------------------------------------------------------------
# 1. Overview — WoW KPI summary
# ---------------------------------------------------------------------------
@router.get("/overview")
def cs_audit_overview(
    days: int = Query(7, ge=1, le=90),
    user: dict = Depends(require_section("customer_service")),
):
    """WoW KPI cards: refunds, tickets, SLA compliance, revenue saved/lost."""
    since      = _iso_days_ago(days)
    prior_from = _iso_days_ago(days * 2)

    cache_key = f"csaudit:overview:{days}"
    if cached := cache_get(cache_key):
        return cached

    with get_db() as conn:
        # ── This period ──────────────────────────────────────────────
        row = conn.execute(
            """
            SELECT
                COUNT(*)                 AS refund_rows,
                SUM(refund_amount)       AS refund_amount,
                COUNT(DISTINCT order_id) AS refund_orders
              FROM shopify_refunds
             WHERE refund_date >= ?
            """,
            (since,),
        ).fetchone()
        cur_refund_rows   = row["refund_rows"] or 0
        cur_refund_amount = round(row["refund_amount"] or 0, 2)
        cur_refund_orders = row["refund_orders"] or 0

        # ── Prior period ─────────────────────────────────────────────
        row_prior = conn.execute(
            """
            SELECT COUNT(*)                 AS refund_rows,
                   SUM(refund_amount)       AS refund_amount,
                   COUNT(DISTINCT order_id) AS refund_orders
              FROM shopify_refunds
             WHERE refund_date >= ? AND refund_date < ?
            """,
            (prior_from, since),
        ).fetchone()
        prior_refund_rows   = row_prior["refund_rows"] or 0
        prior_refund_amount = round(row_prior["refund_amount"] or 0, 2)
        prior_refund_orders = row_prior["refund_orders"] or 0

        # ── Tickets (Freshdesk) ──────────────────────────────────────
        t_row = conn.execute(
            "SELECT COUNT(*) AS cnt FROM freshdesk_tickets WHERE created_at >= ?",
            (since,),
        ).fetchone()
        cur_tickets = t_row["cnt"] or 0

        t_prior = conn.execute(
            "SELECT COUNT(*) AS cnt FROM freshdesk_tickets WHERE created_at >= ? AND created_at < ?",
            (prior_from, since),
        ).fetchone()
        prior_tickets = t_prior["cnt"] or 0

        # ── SLA compliance ───────────────────────────────────────────
        sla_row = conn.execute(
            """
            SELECT
                COUNT(*) AS total,
                SUM(CASE WHEN first_response_secs <= ? THEN 1 ELSE 0 END) AS within_response,
                SUM(CASE WHEN resolution_secs <= ?     THEN 1 ELSE 0 END) AS within_resolution
              FROM freshdesk_tickets
             WHERE created_at >= ?
               AND first_response_secs IS NOT NULL
            """,
            (SLA_FIRST_RESPONSE_SECS, SLA_RESOLUTION_SECS, since),
        ).fetchone()
        sla_total          = sla_row["total"] or 0
        sla_response_pct   = round((sla_row["within_response"] or 0) / sla_total * 100, 1) if sla_total else None
        sla_resolution_pct = round((sla_row["within_resolution"] or 0) / sla_total * 100, 1) if sla_total else None

        # ── Revenue saved (refund_refused outcomes) ──────────────────
        saved_row = conn.execute(
            """
            SELECT COALESCE(SUM(order_value), 0) AS saved
              FROM cs_case_outcomes
             WHERE outcome = 'refund_refused'
               AND recorded_at >= ?
            """,
            (since,),
        ).fetchone()
        revenue_saved = round(saved_row["saved"] or 0, 2)

        # ── Unreviewed fraud flags ───────────────────────────────────
        flag_cnt = conn.execute(
            "SELECT COUNT(*) AS cnt FROM cs_fraud_flags WHERE flagged_at >= ? AND reviewed = 0",
            (since,),
        ).fetchone()["cnt"] or 0

        # ── First response time (avg) ─────────────────────────────────
        fr_row = conn.execute(
            """SELECT AVG(first_response_secs) AS avg_fr
               FROM freshdesk_tickets
               WHERE created_at >= ? AND first_response_secs IS NOT NULL""",
            (since,),
        ).fetchone()
        avg_first_response_secs = round(fr_row["avg_fr"] or 0)

        # ── Ticket backlog (open 48h+) ────────────────────────────────
        backlog = conn.execute(
            """SELECT COUNT(*) AS cnt FROM freshdesk_tickets
               WHERE status IN (2, 3)
               AND datetime(created_at) < datetime('now', '-48 hours')""",
        ).fetchone()["cnt"] or 0

        # ── Repeat purchase rate ──────────────────────────────────────
        cust_total = conn.execute("SELECT COUNT(*) AS c FROM shopify_customers WHERE orders_count > 0").fetchone()["c"] or 0
        cust_repeat = conn.execute("SELECT COUNT(*) AS c FROM shopify_customers WHERE orders_count > 1").fetchone()["c"] or 0
        repeat_purchase_rate = round(cust_repeat / cust_total * 100, 1) if cust_total else None

    result = {
        "window_days": days,
        "refunds": {
            "count":          cur_refund_rows,
            "orders":         cur_refund_orders,
            "total_amount":   cur_refund_amount,
            "wow_count_pct":  _wow_delta(cur_refund_rows, prior_refund_rows),
            "wow_amount_pct": _wow_delta(cur_refund_amount, prior_refund_amount),
            "wow_orders_pct": _wow_delta(cur_refund_orders, prior_refund_orders),
        },
        "tickets": {
            "count":   cur_tickets,
            "wow_pct": _wow_delta(cur_tickets, prior_tickets),
            "backlog_48h": backlog,
        },
        "sla": {
            "first_response_pct":     sla_response_pct,
            "resolution_pct":         sla_resolution_pct,
            "target_response_secs":   SLA_FIRST_RESPONSE_SECS,
            "target_resolution_secs": SLA_RESOLUTION_SECS,
            "sample_size":            sla_total,
            "avg_first_response_secs": avg_first_response_secs,
        },
        "outcomes": {
            "revenue_saved": revenue_saved,
        },
        "fraud": {
            "unreviewed_flags": flag_cnt,
        },
        "retention": {
            "repeat_purchase_rate": repeat_purchase_rate,
            "repeat_customers":     cust_repeat,
            "total_customers":      cust_total,
        },
    }
    cache_set(cache_key, result, ttl=120)
    return result


# ---------------------------------------------------------------------------
# 2. Ticket Metrics
# ---------------------------------------------------------------------------
@router.get("/ticket-metrics")
def ticket_metrics(
    days: int = Query(7, ge=1, le=90),
    user: dict = Depends(require_section("customer_service")),
):
    """Deep dive into Freshdesk ticket metrics (categories, trends, resolution)."""
    since = (datetime.now(timezone.utc) - timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")

    with get_db() as conn:
        # Daily trend
        trend_rows = conn.execute(
            """
            SELECT date(created_at) as dt, COUNT(*) as cnt
              FROM freshdesk_tickets
             WHERE created_at >= ?
             GROUP BY date(created_at)
             ORDER BY dt ASC
            """,
            (since,),
        ).fetchall()
        daily_trend = [{"date": r["dt"], "count": r["cnt"]} for r in trend_rows]

        # By category
        cat_rows = conn.execute(
            """
            SELECT COALESCE(category, 'Uncategorized') as cat, COUNT(*) as cnt
              FROM freshdesk_tickets
             WHERE created_at >= ?
             GROUP BY cat
             ORDER BY cnt DESC
             LIMIT 15
            """,
            (since,),
        ).fetchall()
        by_category = [{"category": r["cat"], "count": r["cnt"]} for r in cat_rows]

        # By type (reasons)
        type_rows = conn.execute(
            """
            SELECT COALESCE(type, 'Not Specified') as t, COUNT(*) as cnt
              FROM freshdesk_tickets
             WHERE created_at >= ?
             GROUP BY t
             ORDER BY cnt DESC
             LIMIT 15
            """,
            (since,),
        ).fetchall()
        by_type = [{"type": r["t"], "count": r["cnt"]} for r in type_rows]

        # Resolution times
        res_rows = conn.execute(
            "SELECT resolution_secs FROM freshdesk_tickets WHERE created_at >= ? AND resolution_secs IS NOT NULL",
            (since,),
        ).fetchall()
        
        resolutions = [r["resolution_secs"] for r in res_rows]
        avg_res = sum(resolutions) / len(resolutions) if resolutions else 0
        med_res = statistics.median(resolutions) if resolutions else 0

        # Longest unresolved
        longest = conn.execute(
            """
            SELECT id, subject, created_at,
                   CAST(strftime('%s', 'now') - strftime('%s', created_at) AS INTEGER) as open_secs
              FROM freshdesk_tickets
             WHERE status IN (2, 3)
             ORDER BY created_at ASC
             LIMIT 1
            """
        ).fetchone()

        # ── First response time ───────────────────────────────────────
        fr_rows = conn.execute(
            """SELECT first_response_secs FROM freshdesk_tickets
               WHERE created_at >= ? AND first_response_secs IS NOT NULL""",
            (since,),
        ).fetchall()
        fr_values = [r["first_response_secs"] for r in fr_rows]
        avg_first_response_secs  = round(sum(fr_values) / len(fr_values)) if fr_values else None
        med_first_response_secs  = round(statistics.median(fr_values)) if fr_values else None
        first_response_sla_count = sum(1 for v in fr_values if v <= SLA_FIRST_RESPONSE_SECS)
        first_response_sla_pct   = round(first_response_sla_count / len(fr_values) * 100, 1) if fr_values else None

        # ── First Contact Resolution (resolved in ≤1 response time window) ──
        # Proxy: tickets resolved with resolution_secs <= first_response_secs * 3
        # (i.e. resolved very quickly after first contact)
        fcr_rows = conn.execute(
            """SELECT COUNT(*) AS total,
                      SUM(CASE WHEN resolution_secs <= 3600 THEN 1 ELSE 0 END) AS fast
               FROM freshdesk_tickets
               WHERE created_at >= ? AND resolution_secs IS NOT NULL""",
            (since,),
        ).fetchone()
        fcr_total = fcr_rows["total"] or 0
        fcr_count = fcr_rows["fast"] or 0
        fcr_pct   = round(fcr_count / fcr_total * 100, 1) if fcr_total else None

        # ── Ticket backlog (open 48h+) ────────────────────────────────
        backlog = conn.execute(
            """SELECT COUNT(*) AS cnt FROM freshdesk_tickets
               WHERE status IN (2, 3)
               AND datetime(created_at) < datetime('now', '-48 hours')""",
        ).fetchone()["cnt"] or 0

    return {
        "window_days": days,
        "daily_trend": daily_trend,
        "by_category": by_category,
        "by_type": by_type,
        "avg_resolution_secs":       round(avg_res),
        "median_resolution_secs":    round(med_res),
        "longest_unresolved":        dict(longest) if longest else None,
        "avg_first_response_secs":   avg_first_response_secs,
        "median_first_response_secs": med_first_response_secs,
        "first_response_sla_pct":    first_response_sla_pct,
        "first_response_sample":     len(fr_values),
        "fcr_pct":                   fcr_pct,
        "fcr_sample":                fcr_total,
        "backlog_48h":               backlog,
    }


# ---------------------------------------------------------------------------
# 3. Refund Summary — by reason + trend
# ---------------------------------------------------------------------------
@router.get("/refund-summary")
def refund_summary(
    days: int = Query(7, ge=1, le=90),
    user: dict = Depends(require_section("customer_service")),
):
    """Refund totals grouped by reason with WoW delta, plus daily trend."""
    since      = _iso_days_ago(days)
    prior_from = _iso_days_ago(days * 2)

    cache_key = f"csaudit:refunds:summary:{days}"
    if cached := cache_get(cache_key):
        return cached

    with get_db() as conn:
        # By reason — current period
        by_reason = [
            dict(r) for r in conn.execute(
                """
                SELECT refund_reason               AS reason,
                       COUNT(*)                   AS count,
                       SUM(refund_amount)          AS total_amount,
                       COUNT(DISTINCT order_id)    AS orders
                  FROM shopify_refunds
                 WHERE refund_date >= ?
                 GROUP BY refund_reason
                 ORDER BY total_amount DESC
                """,
                (since,),
            ).fetchall()
        ]

        # By reason — prior period (for WoW delta)
        prior_map: dict[str, float] = {
            r["refund_reason"]: float(r["total_amount"] or 0)
            for r in conn.execute(
                """
                SELECT refund_reason, SUM(refund_amount) AS total_amount
                  FROM shopify_refunds
                 WHERE refund_date >= ? AND refund_date < ?
                 GROUP BY refund_reason
                """,
                (prior_from, since),
            ).fetchall()
        }
        for row in by_reason:
            row["total_amount"] = round(row["total_amount"] or 0, 2)
            prior_amt = prior_map.get(row["reason"], 0)
            row["wow_amount_pct"] = _wow_delta(row["total_amount"], prior_amt)

        # Daily trend
        daily = [
            dict(r) for r in conn.execute(
                """
                SELECT refund_date   AS date,
                       COUNT(*)      AS count,
                       SUM(refund_amount) AS total_amount
                  FROM shopify_refunds
                 WHERE refund_date >= ?
                 GROUP BY refund_date
                 ORDER BY refund_date
                """,
                (since,),
            ).fetchall()
        ]
        for row in daily:
            row["total_amount"] = round(row["total_amount"] or 0, 2)

        # By product category (top 10)
        by_category = [
            dict(r) for r in conn.execute(
                """
                SELECT COALESCE(product_category, 'Unknown') AS category,
                       COUNT(*)                              AS count,
                       SUM(refund_amount)                   AS total_amount
                  FROM shopify_refunds
                 WHERE refund_date >= ?
                 GROUP BY category
                 ORDER BY total_amount DESC
                 LIMIT 10
                """,
                (since,),
            ).fetchall()
        ]
        for row in by_category:
            row["total_amount"] = round(row["total_amount"] or 0, 2)

    result = {
        "window_days":  days,
        "by_reason":    by_reason,
        "by_category":  by_category,
        "daily_trend":  daily,   # ← was missing — fixes the chart showing no data
    }
    cache_set(cache_key, result, ttl=settings.CS_REFUND_SYNC_INTERVAL)
    return result


# ---------------------------------------------------------------------------
# 3. Refund list — paginated
# ---------------------------------------------------------------------------
@router.get("/refunds")
def list_refunds(
    days: int = Query(30, ge=1, le=365),
    reason: str | None = None,
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    user: dict = Depends(require_section("customer_service")),
):
    """Paginated list of individual refund records."""
    since   = _iso_days_ago(days)
    filters = ["refund_date >= ?"]
    params: list[Any] = [since]
    
    cache_key = f"csaudit:refunds:list:{days}:{reason}:{limit}:{offset}"
    if cached := cache_get(cache_key):
        return cached

    if reason:
        filters.append("refund_reason = ?")
        params.append(reason)

    where = " AND ".join(filters)
    with get_db() as conn:
        total = conn.execute(
            f"SELECT COUNT(*) FROM shopify_refunds WHERE {where}", params
        ).fetchone()[0]
        rows = [
            dict(r) for r in conn.execute(
                f"""
                SELECT id, order_id, order_name, customer_email,
                       refund_amount, refund_reason, product_title,
                       product_category, refund_date
                  FROM shopify_refunds
                 WHERE {where}
                 ORDER BY refund_date DESC
                 LIMIT ? OFFSET ?
                """,
                [*params, limit, offset],
            ).fetchall()
        ]
    
    result = {"total": total, "limit": limit, "offset": offset, "refunds": rows}
    cache_set(cache_key, result, ttl=settings.CS_REFUND_SYNC_INTERVAL)
    return result


# ---------------------------------------------------------------------------
# 4. Customer intel — high-value customers
# ---------------------------------------------------------------------------
@router.get("/customers/high-value")
def high_value_customers(
    limit: int = Query(25, ge=1, le=100),
    user: dict = Depends(require_section("customer_service")),
):
    """Top customers by LTV, enriched with their Freshdesk ticket count."""
    cache_key = f"csaudit:customers:high_value:{limit}"
    if cached := cache_get(cache_key):
        return cached

    with get_db() as conn:
        customers = [
            dict(r) for r in conn.execute(
                """
                SELECT sc.email, sc.first_name, sc.last_name,
                       sc.orders_count, sc.total_spent,
                       sc.refund_count, sc.refund_total,
                       sc.last_order_date,
                       COUNT(ft.id) AS ticket_count
                  FROM shopify_customers sc
                  LEFT JOIN freshdesk_tickets ft
                         ON LOWER(ft.requester_email) = sc.email
                 WHERE sc.total_spent > 0
                 GROUP BY sc.id
                 ORDER BY sc.total_spent DESC
                 LIMIT ?
                """,
                (limit,),
            ).fetchall()
        ]
    for c in customers:
        c["total_spent"]  = round(c["total_spent"] or 0, 2)
        c["refund_total"] = round(c["refund_total"] or 0, 2)
        c["refund_rate"]  = round(
            (c["refund_count"] or 0) / max(c["orders_count"] or 1, 1) * 100, 1
        )

    # ── Retention summary ─────────────────────────────────────────────
    with get_db() as conn:
        ret = conn.execute("""
            SELECT COUNT(*) AS total,
                   SUM(CASE WHEN orders_count > 1 THEN 1 ELSE 0 END) AS repeat,
                   AVG(CASE WHEN orders_count > 0 THEN orders_count END) AS avg_orders,
                   AVG(CASE WHEN total_spent > 0 THEN total_spent END) AS avg_ltv
            FROM shopify_customers WHERE orders_count > 0
        """).fetchone()

    retention = {
        "total_customers":      ret["total"] or 0,
        "repeat_customers":     ret["repeat"] or 0,
        "repeat_purchase_rate": round((ret["repeat"] or 0) / max(ret["total"] or 1, 1) * 100, 1),
        "avg_orders_per_customer": round(ret["avg_orders"] or 0, 1),
        "avg_ltv": round(ret["avg_ltv"] or 0, 2),
    }

    result = {"customers": customers, "retention": retention}
    cache_set(cache_key, result, ttl=settings.CS_REFUND_SYNC_INTERVAL)
    return result


# ---------------------------------------------------------------------------
# 5. Customer intel — repeat returners
# ---------------------------------------------------------------------------
@router.get("/customers/repeat-returners")
def repeat_returners(
    min_refunds: int = Query(2, ge=2, le=20),
    days: int = Query(90, ge=7, le=365),
    limit: int = Query(50, ge=1, le=200),
    user: dict = Depends(require_section("customer_service")),
):
    """Customers with multiple refunds in the window — sorted by refund count."""
    since = _iso_days_ago(days)
    
    cache_key = f"csaudit:customers:returners:{days}:{min_refunds}:{limit}"
    if cached := cache_get(cache_key):
        return cached

    with get_db() as conn:
        rows = [
            dict(r) for r in conn.execute(
                """
                SELECT sr.customer_email,
                       COUNT(*)              AS refund_count,
                       SUM(sr.refund_amount) AS total_refund_amount,
                       MIN(sr.refund_date)   AS first_refund_date,
                       MAX(sr.refund_date)   AS last_refund_date,
                       sc.orders_count       AS lifetime_orders,
                       sc.total_spent        AS lifetime_spent,
                       sc.first_name, sc.last_name
                  FROM shopify_refunds sr
                  LEFT JOIN shopify_customers sc ON sc.email = sr.customer_email
                 WHERE sr.refund_date >= ?
                   AND sr.customer_email IS NOT NULL
                 GROUP BY sr.customer_email
                HAVING refund_count >= ?
                 ORDER BY refund_count DESC, total_refund_amount DESC
                 LIMIT ?
                """,
                (since, min_refunds, limit),
            ).fetchall()
        ]
    for r in rows:
        r["total_refund_amount"] = round(r["total_refund_amount"] or 0, 2)
        r["lifetime_spent"]      = round(r["lifetime_spent"] or 0, 2)
        # Keep orders_count and total_spent aliases for frontend backward compat
        r["orders_count"] = r.get("lifetime_orders")
        r["total_spent"]  = r.get("lifetime_spent", 0)

    result = {"window_days": days, "min_refunds": min_refunds, "returners": rows}
    cache_set(cache_key, result, ttl=settings.CS_REFUND_SYNC_INTERVAL)
    return result


# ---------------------------------------------------------------------------
# 6. Fraud flags — list + review
# ---------------------------------------------------------------------------
@router.get("/fraud-flags")
def list_fraud_flags(
    severity: str | None = None,
    reviewed: bool | None = None,
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    user: dict = Depends(require_section("customer_service")),
):
    """List fraud-flagged customers with enriched Shopify customer data."""
    filters: list[str] = []
    params: list[Any]  = []
    if severity:
        filters.append("f.severity = ?")
        params.append(severity)
    if reviewed is not None:
        filters.append("f.reviewed = ?")
        params.append(1 if reviewed else 0)
    where = ("WHERE " + " AND ".join(filters)) if filters else ""

    cache_key = f"csaudit:fraud:flags:{severity}:{reviewed}:{limit}:{offset}"
    if cached := cache_get(cache_key):
        return cached

    with get_db() as conn:
        total = conn.execute(
            f"SELECT COUNT(*) FROM cs_fraud_flags f {where}", params
        ).fetchone()[0]
        rows = [
            dict(r) for r in conn.execute(
                f"""
                SELECT f.id, f.customer_email, f.rule_name, f.severity,
                       f.details, f.flagged_at, f.reviewed,
                       f.review_status, f.review_note, f.reviewed_by, f.reviewed_at,
                       sc.first_name, sc.last_name, sc.orders_count,
                       sc.total_spent, sc.refund_count, sc.refund_total
                  FROM cs_fraud_flags f
                  LEFT JOIN shopify_customers sc ON sc.email = f.customer_email
                 {where}
                 ORDER BY
                   CASE f.severity WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
                   f.flagged_at DESC
                 LIMIT ? OFFSET ?
                """,
                [*params, limit, offset],
            ).fetchall()
        ]
    for r in rows:
        try:
            r["details"] = json.loads(r["details"] or "{}")
        except Exception:
            r["details"] = {}
        r["total_spent"]  = round(r["total_spent"] or 0, 2)
        r["refund_total"] = round(r["refund_total"] or 0, 2)
    return {"total": total, "limit": limit, "offset": offset, "flags": rows}


@router.put("/fraud-flags/{flag_id}/review")
def review_fraud_flag(
    flag_id: int,
    body: FraudReviewUpdate,
    user: dict = Depends(require_section("customer_service")),
):
    """Mark a fraud flag as reviewed with a status and optional agent note."""
    reviewer = user.get("email") or user.get("name") or "agent"
    with get_db(write=True) as conn:
        row = conn.execute(
            "SELECT id FROM cs_fraud_flags WHERE id = ?", (flag_id,)
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Fraud flag not found")
        conn.execute(
            """
            UPDATE cs_fraud_flags
               SET reviewed     = 1,
                   review_status = ?,
                   review_note   = ?,
                   reviewed_by   = ?,
                   reviewed_at   = datetime('now')
             WHERE id = ?
            """,
            (body.review_status, body.review_note, reviewer, flag_id),
        )
        
    cache_delete_pattern("csaudit:fraud:*")
    cache_delete_pattern("csaudit:overview:*")
    return {"id": flag_id, "reviewed": True, "review_status": body.review_status}


# ---------------------------------------------------------------------------
# 7. Case outcomes
# ---------------------------------------------------------------------------
@router.get("/outcomes")
def list_outcomes(
    days: int = Query(7, ge=1, le=90),
    user: dict = Depends(require_section("customer_service")),
):
    """Outcome summary breakdown + recent outcome list for the given window."""
    since = _iso_days_ago(days)
    
    cache_key = f"csaudit:outcomes:{days}"
    if cached := cache_get(cache_key):
        return cached

    with get_db() as conn:
        summary = [
            dict(r) for r in conn.execute(
                """
                SELECT outcome,
                       COUNT(*)                      AS count,
                       COALESCE(SUM(order_value), 0) AS total_value
                  FROM cs_case_outcomes
                 WHERE recorded_at >= ?
                 GROUP BY outcome
                """,
                (since,),
            ).fetchall()
        ]
        for s in summary:
            s["total_value"] = round(s["total_value"] or 0, 2)

        # Calculate revenue saved directly from the outcome list
        revenue_saved = sum(s["total_value"] for s in summary if s["outcome"] in ("refund_refused", "exchange"))

        # Unconfirmed outcomes waiting for agent review
        unconfirmed_count = conn.execute(
            "SELECT COUNT(*) FROM cs_case_outcomes WHERE confidence IN ('auto','low') AND recorded_at >= ?",
            (since,),
        ).fetchone()[0] or 0

        # Recent outcomes with ticket subject
        recent = [
            dict(r) for r in conn.execute(
                """
                SELECT co.id, co.ticket_id, co.outcome, co.confidence,
                       co.customer_email, co.order_value, co.resolution_method,
                       co.recorded_at, co.recorded_by,
                       ft.subject AS ticket_subject
                  FROM cs_case_outcomes co
                  LEFT JOIN freshdesk_tickets ft ON ft.id = co.ticket_id
                 WHERE co.recorded_at >= ?
                 ORDER BY co.recorded_at DESC
                 LIMIT 50
                """,
                (since,),
            ).fetchall()
        ]
        for r in recent:
            r["order_value"] = round(r["order_value"] or 0, 2)

        # Best resolution strategies — which methods save the most revenue
        resolution_strategies = [
            dict(r) for r in conn.execute(
                """
                SELECT resolution_method,
                       COUNT(*)                      AS case_count,
                       COALESCE(SUM(order_value), 0) AS total_value,
                       SUM(CASE WHEN outcome = 'refund_refused' THEN 1 ELSE 0 END) AS refusals,
                       SUM(CASE WHEN outcome = 'exchange' THEN 1 ELSE 0 END)       AS exchanges,
                       SUM(CASE WHEN outcome = 'refund_given' THEN 1 ELSE 0 END)   AS refunds_given
                  FROM cs_case_outcomes
                 WHERE recorded_at >= ?
                   AND resolution_method IS NOT NULL
                 GROUP BY resolution_method
                 ORDER BY total_value DESC
                 LIMIT 10
                """,
                (since,),
            ).fetchall()
        ]
        for s in resolution_strategies:
            s["total_value"] = round(s["total_value"] or 0, 2)
            # Win rate = (refusals + exchanges) / total
            win = (s["refusals"] or 0) + (s["exchanges"] or 0)
            s["win_rate_pct"] = round(win / max(s["case_count"], 1) * 100, 1)

        # Escalation cause analysis — tickets that ended up escalated
        escalation_causes = [
            dict(r) for r in conn.execute(
                """
                SELECT ft.category, COUNT(*) AS escalation_count
                  FROM cs_case_outcomes co
                  JOIN freshdesk_tickets ft ON ft.id = co.ticket_id
                 WHERE co.outcome = 'escalated'
                   AND co.recorded_at >= ?
                   AND ft.category IS NOT NULL
                 GROUP BY ft.category
                 ORDER BY escalation_count DESC
                 LIMIT 8
                """,
                (since,),
            ).fetchall()
        ]

    result = {
        "window_days":           days,
        "summary":               summary,
        "revenue_saved":         revenue_saved,
        "unconfirmed":           unconfirmed_count,
        "recent_outcomes":       recent,
        "resolution_strategies": resolution_strategies,
        "escalation_causes":     escalation_causes,
    }
    
    cache_set(cache_key, result, ttl=settings.CS_REFUND_SYNC_INTERVAL)
    return result


@router.post("/outcomes", status_code=201)
def create_outcome(
    body: OutcomeCreate,
    user: dict = Depends(require_section("customer_service")),
):
    """Record a case outcome for a ticket (idempotent — upserts on ticket_id)."""
    recorder = user.get("email") or user.get("name") or "agent"
    with get_db(write=True) as conn:
        existing = conn.execute(
            "SELECT id FROM cs_case_outcomes WHERE ticket_id = ?", (body.ticket_id,)
        ).fetchone()

        if existing:
            conn.execute(
                """
                UPDATE cs_case_outcomes
                   SET outcome           = ?,
                       customer_email    = ?,
                       order_id          = ?,
                       order_value       = ?,
                       resolution_method = ?,
                       recorded_by       = ?,
                       confidence        = 'confirmed',
                       recorded_at       = datetime('now')
                 WHERE ticket_id = ?
                """,
                (
                    body.outcome,
                    body.customer_email,
                    body.order_id,
                    body.order_value,
                    body.resolution_method,
                    recorder,
                    body.ticket_id,
                ),
            )
            cache_delete_pattern("csaudit:outcomes:*")
            cache_delete_pattern("csaudit:overview:*")
            return {"ticket_id": body.ticket_id, "outcome": body.outcome, "action": "updated"}

        conn.execute(
            """
            INSERT INTO cs_case_outcomes
                (ticket_id, outcome, customer_email, order_id, order_value,
                 resolution_method, recorded_by, confidence)
            VALUES (?,?,?,?,?, ?,?,'confirmed')
            """,
            (
                body.ticket_id,
                body.outcome,
                body.customer_email,
                body.order_id,
                body.order_value,
                body.resolution_method,
                recorder,
            ),
        )
        
    cache_delete_pattern("csaudit:outcomes:*")
    cache_delete_pattern("csaudit:overview:*")
    return {"ticket_id": body.ticket_id, "outcome": body.outcome, "action": "created"}


@router.post("/outcomes/auto-infer")
def auto_infer_outcomes(
    days: int = Query(30, ge=1, le=90),
    user: dict = Depends(require_section("customer_service")),
):
    """Scan recently resolved Freshdesk tickets and infer outcomes based on keywords."""
    since = _iso_days_ago(days)
    inferred_count = 0
    skipped_count = 0
    
    with get_db(write=True) as conn:
        tickets = conn.execute(
            """
            SELECT id, subject, requester_email
              FROM freshdesk_tickets
             WHERE resolved_at >= ?
               AND id NOT IN (SELECT ticket_id FROM cs_case_outcomes)
            """,
            (since,)
        ).fetchall()
        
        for t in tickets:
            subj = (t["subject"] or "").lower()
            outcome = None
            
            # Simple keyword heuristic
            if "refused" in subj or "denied" in subj:
                outcome = "refund_refused"
            elif "exchange" in subj or "swapped" in subj:
                outcome = "exchange"
            elif "escalated" in subj:
                outcome = "escalated"
            elif "refund" in subj:
                outcome = "refund_given"
            
            if outcome:
                conn.execute(
                    """
                    INSERT INTO cs_case_outcomes
                        (ticket_id, outcome, customer_email, recorded_by, confidence, recorded_at)
                    VALUES (?, ?, ?, 'auto_infer', 'auto', datetime('now'))
                    """,
                    (t["id"], outcome, t["requester_email"])
                )
                inferred_count += 1
            else:
                skipped_count += 1
                
    if inferred_count > 0:
        cache_delete_pattern("csaudit:outcomes:*")
        cache_delete_pattern("csaudit:overview:*")
        
    return {"inferred": inferred_count, "skipped": skipped_count, "window_days": days}


# ---------------------------------------------------------------------------
# 8. Sync trigger endpoints (admin / on-demand)
# ---------------------------------------------------------------------------
@router.post("/sync/refunds")
def trigger_refund_sync(
    # Ceiling raised from 365 to 3650 days so a historical BACKFILL is possible.
    # The default stays 90: the routine sync runs often and must stay quick,
    # while catching up on years of returns is a deliberate one-off. Orders
    # older than the window were never fetched at all, so no repeat of the
    # routine sync could ever reach them — only a wider window can.
    lookback_days: int = Query(90, ge=7, le=3650),
    user: dict = Depends(require_section("customer_service")),
):
    """Trigger a manual Shopify refund + customer LTV sync.

    A large `lookback_days` is a long job: it pages every refunded order in the
    window and makes one refunds call per order. The response reports
    `truncated_stores` if any store hit its page budget, so a partial backfill
    is visible rather than looking like a complete one.
    """
    try:
        from services.shopify_refund_service import sync_all as _sync_all
        result = _sync_all(lookback_days=lookback_days)
        return {"status": "ok", "result": result}
    except Exception as exc:
        log.error("[CSAudit] Manual refund sync failed: %s", exc, exc_info=True)
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("/sync/fraud-detection")
def trigger_fraud_detection(
    lookback_days: int = Query(90, ge=7, le=365),
    user: dict = Depends(require_section("customer_service")),
):
    """Trigger a manual fraud rule evaluation pass."""
    try:
        from services.cs_fraud_engine import run_fraud_detection
        result = run_fraud_detection(lookback_days=lookback_days)
        return {"status": "ok", "result": result}
    except Exception as exc:
        log.error("[CSAudit] Manual fraud detection failed: %s", exc, exc_info=True)
        raise HTTPException(status_code=500, detail=str(exc))


# Combined sync endpoint (called by frontend api.csAudit.triggerSync)
@router.post("/sync")
async def trigger_full_sync(
    lookback_days: int = Query(90, ge=7, le=365),
    user: dict = Depends(require_section("customer_service")),
):
    """Queue a full Shopify refund + customer + fraud detection sync in the background."""
    import asyncio

    async def _run() -> None:
        try:
            from services.shopify_refund_service import sync_all as _sync_all
            result = await asyncio.to_thread(_sync_all, lookback_days)
            log.info("[CSAudit] Manual sync done: %s", result)
            from services.cs_fraud_engine import run_fraud_detection
            fraud = await asyncio.to_thread(run_fraud_detection, lookback_days)
            log.info("[CSAudit] Fraud detection done: %s", fraud)
        except Exception as exc:
            log.error("[CSAudit] Manual sync failed: %s", exc, exc_info=True)

    asyncio.create_task(_run())
    return {"queued": True, "message": "Shopify refund sync + fraud detection queued in background"}


@router.get("/sync/stream")
async def stream_refund_sync(
    lookback_days: int = Query(90, ge=7, le=365),
    user: dict = Depends(require_section("customer_service")),
):
    """
    SSE endpoint: streams live progress of refund sync + fraud detection.
    Each event: data: {"step": "...", "pct": 0-100, "done": false}
    """
    import queue as _queue, threading, asyncio as _asyncio, json as _json

    q: _queue.Queue = _queue.Queue()

    def _emit(step: str, pct: int, done: bool = False, result: dict | None = None):
        payload = {"step": step, "pct": pct, "done": done}
        if result:
            payload["result"] = result
        q.put(payload)

    def _run():
        try:
            _emit("Starting Shopify refund sync...", 5)
            from services.shopify_refund_service import sync_refunds, sync_customers, _recompute_return_counts
            
            _emit(f"Fetching refunded orders (last {lookback_days} days)...", 10)
            ref_result = sync_refunds(lookback_days)
            _emit(f"Refunds synced — {ref_result.get('refund_rows_upserted', 0)} rows, {ref_result.get('with_product_id', 0)} with product_id", 40)

            _emit("Syncing customer data...", 45)
            cust_result = sync_customers(lookback_days)
            _emit(f"Customers synced — {cust_result.get('customers_upserted', 0)} customers", 60)

            _emit("Recomputing return rates on product catalog...", 65)
            n = _recompute_return_counts(lookback_days=30)
            _emit(f"Return rates updated — {n} products", 75)

            _emit("Running fraud detection...", 80)
            from services.cs_fraud_engine import run_fraud_detection
            fraud = run_fraud_detection(lookback_days)
            _emit(f"Fraud detection done — {fraud.get('flags_created', 0)} flags", 95)

            _emit("All done!", 100, done=True, result={
                "refunds": ref_result,
                "customers": cust_result,
                "return_rates_updated": n,
                "fraud": fraud,
            })
        except Exception as e:
            import traceback; traceback.print_exc()
            _emit(f"Error: {e}", 0, done=True, result={"error": str(e)})

    threading.Thread(target=_run, daemon=True).start()

    async def _generator():
        yield "retry: 3000\n\n"
        while True:
            try:
                payload = q.get(timeout=0.5)
                yield f"data: {_json.dumps(payload)}\n\n"
                if payload.get("done"):
                    break
            except Exception:
                yield ": heartbeat\n\n"
                await _asyncio.sleep(1)

    return StreamingResponse(
        _generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# ---------------------------------------------------------------------------
# 9. AI Insights
# ---------------------------------------------------------------------------
@router.get("/ai-insights")
def get_ai_insights(
    days: int = Query(7, ge=1, le=90),
    force: bool = Query(False),
    user: dict = Depends(require_section("customer_service")),
):
    """Generate or retrieve a cached AI business insights report for the CS Audit."""
    from services.cs_audit_ai import generate_weekly_insights
    json_report_str = generate_weekly_insights(days=days, force=force)
    try:
        data = json.loads(json_report_str)
    except json.JSONDecodeError:
        data = {"error": "Invalid JSON from AI", "raw": json_report_str}
    return data


# ---------------------------------------------------------------------------
# 10. Customer profile — single customer drill-down
# ---------------------------------------------------------------------------
@router.get("/customers/{email}/profile")
def customer_profile(
    email: str,
    user: dict = Depends(require_section("customer_service")),
):
    """Full customer profile: LTV, refund history, tickets, and fraud flags."""
    email_lower = email.strip().lower()
    with get_db() as conn:
        customer = conn.execute(
            "SELECT * FROM shopify_customers WHERE email = ?", (email_lower,)
        ).fetchone()

        refunds = [
            dict(r) for r in conn.execute(
                """
                SELECT order_id, order_name, refund_amount, refund_reason,
                       product_title, product_category, refund_date
                  FROM shopify_refunds
                 WHERE customer_email = ?
                 ORDER BY refund_date DESC
                 LIMIT 50
                """,
                (email_lower,),
            ).fetchall()
        ]

        tickets = [
            dict(r) for r in conn.execute(
                """
                SELECT id, subject, status_label, priority_label,
                       created_at, resolved_at, first_response_secs,
                       resolution_secs, csat_rating
                  FROM freshdesk_tickets
                 WHERE LOWER(requester_email) = ?
                 ORDER BY created_at DESC
                 LIMIT 25
                """,
                (email_lower,),
            ).fetchall()
        ]

        flags = [
            dict(r) for r in conn.execute(
                """
                SELECT rule_name, severity, details, flagged_at,
                       reviewed, review_status, review_note
                  FROM cs_fraud_flags
                 WHERE customer_email = ?
                 ORDER BY flagged_at DESC
                """,
                (email_lower,),
            ).fetchall()
        ]
        for f in flags:
            try:
                f["details"] = json.loads(f["details"] or "{}")
            except Exception:
                f["details"] = {}

        outcomes = [
            dict(r) for r in conn.execute(
                """
                SELECT ticket_id, outcome, confidence, order_value,
                       resolution_method, recorded_at
                  FROM cs_case_outcomes
                 WHERE customer_email = ?
                 ORDER BY recorded_at DESC
                 LIMIT 25
                """,
                (email_lower,),
            ).fetchall()
        ]

    if not customer and not refunds and not tickets:
        raise HTTPException(status_code=404, detail="Customer not found")

    cust_dict = dict(customer) if customer else {}
    cust_dict["total_spent"]  = round(cust_dict.get("total_spent") or 0, 2)
    cust_dict["refund_total"] = round(cust_dict.get("refund_total") or 0, 2)

    return {
        "customer": cust_dict,
        "refunds":  refunds,
        "tickets":  tickets,
        "flags":    flags,
        "outcomes": outcomes,
    }
