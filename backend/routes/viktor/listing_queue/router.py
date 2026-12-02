"""Real catalog browsing and durable work logs for Viktor's Listing Queue."""

import json
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from auth import get_current_user
from database import get_db
from services.viktor.listing_queue.agent import (
    POLICY_VERSION,
    TERMINAL_PROVIDER_STATUSES,
    cancel_run,
    continue_listing_request,
    get_result,
    get_run,
    log_completed_call,
    normalize_result,
    provider_status,
    result_available,
    start_listing_request,
)
from services.viktor.listing_queue.client import (
    ViktorPublicAPIError,
    get_credits,
    get_usage_daily,
    get_usage_summary,
)
from config import settings
from services.viktor.listing_queue.sync import (
    ListingQueueSyncInProgress,
    get_sync_status,
    run_listing_queue_sync,
    set_auto_sync,
)


router = APIRouter(prefix="/api/viktor/listing-queue", tags=["viktor-listing-queue"])

ACTION_DEFINITIONS = {
    "publish_listing": {"label": "Publish new listing", "section": "listings"},
    "update_listing": {"label": "Update existing listing", "section": "listings"},
    "update_inventory": {"label": "Update inventory", "section": "inventory"},
    "review_question": {"label": "Review & ask a question", "section": "review"},
}
ALLOWED_STOREFRONTS = {"tdo", "wdo", "im", "kos", "faire"}
OPEN_STATUSES = (
    "queued",
    "running",
    "needs_review",
    "partial",
    "failed",
    "timed_out",
)
ACTIVE_STATUSES = {"queued", "running"}
QUEUE_ITEM_FIELDS = (
    "id",
    "batch_id",
    "queue_id",
    "source_file",
    "source_row",
    "vendor",
    "sku",
    "style",
    "color",
    "size",
    "source_quantity",
    "validation_status",
    "tdo_match_status",
    "tdo_product_variant_id",
    "current_quantity",
    "proposed_quantity",
    "reason_evidence",
    "approval_status",
    "applied_evidence",
    "active",
)
ACTIVITY_QUEUE_COLUMNS = ", ".join(
    f"q.{field} AS _queue_{field}" for field in QUEUE_ITEM_FIELDS
)


class ListingQueueActionCreate(BaseModel):
    request_id: str = Field(..., min_length=8, max_length=100)
    catalog_row_id: int = Field(..., gt=0)
    action_type: Literal[
        "publish_listing",
        "update_listing",
        "update_inventory",
        "review_question",
    ]
    storefronts: list[str] = Field(..., min_length=1, max_length=5)
    instructions: str = Field(..., min_length=1, max_length=12000)
    approval_first: bool = False


class ListingQueueActivityUpdate(BaseModel):
    status: Literal[
        "needs_review", "completed", "partial", "failed", "timed_out", "cancelled"
    ]
    result_summary: str | None = Field(default=None, max_length=30000)
    error_message: str | None = Field(default=None, max_length=4000)
    conversation_id: int | None = Field(default=None, gt=0)


class ListingQueueContinuation(BaseModel):
    message: str = Field(..., min_length=1, max_length=8000)


class ListingQueueSyncSettings(BaseModel):
    auto_enabled: bool


def _catalog_row_out(row: sqlite3.Row) -> dict:
    item = dict(row)
    result = {field: item.get(field) for field in QUEUE_ITEM_FIELDS}
    result["active"] = bool(result["active"])
    return result


def _activity_out(row: sqlite3.Row) -> dict:
    item = dict(row)
    for key, fallback in (
        ("storefronts", []),
        ("request_payload", {}),
        ("result_json", None),
    ):
        try:
            item[key] = json.loads(item.get(key) or json.dumps(fallback))
        except (TypeError, json.JSONDecodeError):
            item[key] = fallback
    item["approval_first"] = bool(item.get("approval_first"))
    if "_queue_id" in item:
        queue_item = {
            field: item.pop(f"_queue_{field}") for field in QUEUE_ITEM_FIELDS
        }
        queue_item["active"] = bool(queue_item["active"])
        item["queue_item"] = queue_item
        item["catalog_row_id"] = queue_item["id"]
        item["style"] = queue_item["style"]
        item["vendor"] = queue_item["vendor"]
    for legacy_field in ("image_url", "product_url", "total_inventory", "store_statuses"):
        item.pop(legacy_field, None)
    return item


def _attempt_out(row: sqlite3.Row) -> dict:
    item = dict(row)
    item["usage_reported"] = bool(item.get("usage_reported"))
    return item


def _load_activity(activity_id: int, *, include_attempts: bool = True) -> dict | None:
    with get_db() as conn:
        row = conn.execute(
            f"""
            SELECT a.*, {ACTIVITY_QUEUE_COLUMNS}
            FROM viktor_product_activity a
            JOIN viktor_listing_queue_items q ON q.id = a.catalog_row_id
            WHERE a.id = ? AND (q.active = 1 OR a.status = 'completed')
            """,
            (activity_id,),
        ).fetchone()
        if not row:
            return None
        activity = _activity_out(row)
        if include_attempts:
            attempts = conn.execute(
                """
                SELECT * FROM viktor_product_activity_attempts
                WHERE activity_id = ? ORDER BY attempt_number, id
                """,
                (activity_id,),
            ).fetchall()
            activity["attempts"] = [_attempt_out(item) for item in attempts]
    return activity


def _completion_period_starts(now: datetime | None = None) -> dict[str, str]:
    local_now = (now or datetime.now(timezone.utc)).astimezone(
        ZoneInfo(settings.VICTOR_LISTING_QUEUE_SYNC_TIMEZONE)
    )
    day = local_now.replace(hour=0, minute=0, second=0, microsecond=0)
    starts = {
        "day": day,
        "week": day - timedelta(days=day.weekday()),
        "month": day.replace(day=1),
        "year": day.replace(month=1, day=1),
    }
    return {
        period: value.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
        for period, value in starts.items()
    }


def _catalog_product(catalog_row_id: int) -> dict | None:
    with get_db() as conn:
        row = conn.execute(
            "SELECT * FROM viktor_listing_queue_items WHERE id = ? AND active = 1",
            (catalog_row_id,),
        ).fetchone()
        return _catalog_row_out(row) if row else None


def _catalog_count() -> int:
    with get_db() as conn:
        return int(
            conn.execute(
                "SELECT COUNT(*) FROM viktor_listing_queue_items WHERE active = 1"
            ).fetchone()[0]
        )


@router.get("/products")
def list_listing_queue_products(
    page: int = Query(default=1, ge=1),
    per_page: int = Query(default=50, ge=1, le=100),
    search: str = Query(default="", max_length=120),
    sort: Literal["newest", "style", "vendor", "inventory"] = "newest",
    user: dict = Depends(get_current_user),
):
    del user
    with get_db() as conn:
        where = ["active = 1"]
        params: list[object] = []
        needle = search.strip()
        if needle:
            where.append(
                "(COALESCE(style, '') LIKE ? OR COALESCE(vendor, '') LIKE ? "
                "OR COALESCE(sku, '') LIKE ? OR COALESCE(queue_id, '') LIKE ? "
                "OR COALESCE(color, '') LIKE ? OR COALESCE(reason_evidence, '') LIKE ?)"
            )
            like = f"%{needle}%"
            params.extend((like, like, like, like, like, like))

        order_by = {
            "newest": "updated_at DESC, id DESC",
            "style": "CASE WHEN TRIM(COALESCE(style, '')) = '' THEN 1 ELSE 0 END, UPPER(style) ASC, id ASC",
            "vendor": "UPPER(COALESCE(vendor, '')) ASC, CASE WHEN TRIM(COALESCE(style, '')) = '' THEN 1 ELSE 0 END, UPPER(style) ASC, id ASC",
            "inventory": "COALESCE(current_quantity, source_quantity, 0) DESC, id DESC",
        }[sort]
        where_sql = " AND ".join(f"({part})" for part in where)
        total = int(
            conn.execute(
                f"SELECT COUNT(*) FROM viktor_listing_queue_items WHERE {where_sql}", params
            ).fetchone()[0]
        )
        rows = conn.execute(
            f"""
            SELECT * FROM viktor_listing_queue_items
            WHERE {where_sql}
            ORDER BY {order_by}
            LIMIT ? OFFSET ?
            """,
            [*params, per_page, (page - 1) * per_page],
        ).fetchall()
        return {
            "items": [_catalog_row_out(row) for row in rows],
            "total": total,
            "page": page,
            "per_page": per_page,
            "total_pages": max(1, (total + per_page - 1) // per_page),
        }


@router.get("/activities")
def list_listing_queue_activities(
    view: Literal["inventory", "listings", "review", "completed"],
    page: int = Query(default=1, ge=1),
    per_page: int = Query(default=50, ge=1, le=100),
    search: str = Query(default="", max_length=120),
    period: Literal["all", "day", "week", "month", "year"] = "all",
    user: dict = Depends(get_current_user),
):
    del user
    where: list[str] = []
    params: list[object] = []
    if view in {"inventory", "listings"}:
        where.append("a.section = ?")
        params.append(view)
        where.append("a.status <> 'completed'")
    elif view == "review":
        where.append(f"a.status IN ({','.join('?' for _ in OPEN_STATUSES)})")
        params.extend(OPEN_STATUSES)
    else:
        where.append("a.status = 'completed'")
        if period != "all":
            where.append("a.completed_at >= ?")
            params.append(_completion_period_starts()[period])

    needle = search.strip()
    if needle:
        where.append(
            "(q.style LIKE ? OR COALESCE(q.vendor, '') LIKE ? "
            "OR COALESCE(q.sku, '') LIKE ? OR q.queue_id LIKE ? "
            "OR a.action_label LIKE ? OR COALESCE(a.result_summary, '') LIKE ?)"
        )
        like = f"%{needle}%"
        params.extend((like, like, like, like, like, like))

    where_sql = " AND ".join(where)
    active_join = "" if view == "completed" else " AND q.active = 1"
    order_by = (
        "COALESCE(a.completed_at, a.updated_at) DESC, a.id DESC"
        if view == "completed"
        else "a.created_at DESC, a.id DESC"
    )
    with get_db() as conn:
        total = int(
            conn.execute(
                f"""
                SELECT COUNT(*)
                FROM viktor_product_activity a
                JOIN viktor_listing_queue_items q ON q.id = a.catalog_row_id{active_join}
                WHERE {where_sql}
                """,
                params,
            ).fetchone()[0]
        )
        rows = conn.execute(
            f"""
            SELECT a.*, {ACTIVITY_QUEUE_COLUMNS}
            FROM viktor_product_activity a
            JOIN viktor_listing_queue_items q ON q.id = a.catalog_row_id{active_join}
            WHERE {where_sql}
            ORDER BY {order_by}
            LIMIT ? OFFSET ?
            """,
            [*params, per_page, (page - 1) * per_page],
        ).fetchall()
    return {
        "items": [_activity_out(row) for row in rows],
        "total": total,
        "page": page,
        "per_page": per_page,
        "total_pages": max(1, (total + per_page - 1) // per_page),
    }


@router.get("/summary")
def get_listing_queue_summary(user: dict = Depends(get_current_user)):
    del user
    with get_db() as conn:
        row = conn.execute(
            """
            SELECT
                SUM(CASE WHEN a.section = 'inventory' AND a.status <> 'completed' THEN 1 ELSE 0 END) AS inventory,
                SUM(CASE WHEN a.section = 'listings' AND a.status <> 'completed' THEN 1 ELSE 0 END) AS listings,
                SUM(CASE WHEN a.status IN (
                    'queued', 'running', 'needs_review', 'partial', 'failed', 'timed_out'
                ) THEN 1 ELSE 0 END) AS review
            FROM viktor_product_activity a
            JOIN viktor_listing_queue_items q ON q.id = a.catalog_row_id AND q.active = 1
            """
        ).fetchone()
        starts = _completion_period_starts()
        completed = conn.execute(
            """
            SELECT
                COUNT(*) AS completed,
                SUM(CASE WHEN completed_at >= ? THEN 1 ELSE 0 END) AS completed_today,
                SUM(CASE WHEN completed_at >= ? THEN 1 ELSE 0 END) AS completed_week,
                SUM(CASE WHEN completed_at >= ? THEN 1 ELSE 0 END) AS completed_month,
                SUM(CASE WHEN completed_at >= ? THEN 1 ELSE 0 END) AS completed_year
            FROM viktor_product_activity
            WHERE status = 'completed' AND completed_at IS NOT NULL
            """,
            (starts["day"], starts["week"], starts["month"], starts["year"]),
        ).fetchone()
    return {
        "products": _catalog_count(),
        "inventory": int(row["inventory"] or 0),
        "listings": int(row["listings"] or 0),
        "review": int(row["review"] or 0),
        "completed": int(completed["completed"] or 0),
        "completed_today": int(completed["completed_today"] or 0),
        "completed_week": int(completed["completed_week"] or 0),
        "completed_month": int(completed["completed_month"] or 0),
        "completed_year": int(completed["completed_year"] or 0),
    }


@router.get("/sync-status")
def get_listing_queue_sync_status(user: dict = Depends(get_current_user)):
    del user
    return get_sync_status()


@router.patch("/sync-settings")
def update_listing_queue_sync_settings(
    payload: ListingQueueSyncSettings,
    user: dict = Depends(get_current_user),
):
    del user
    return set_auto_sync(payload.auto_enabled)


@router.post("/sync")
def sync_listing_queue(user: dict = Depends(get_current_user)):
    del user
    try:
        result = run_listing_queue_sync("manual")
    except ListingQueueSyncInProgress as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Listing Queue sync failed: {exc}") from exc
    return {"result": result, "status": get_sync_status()}


@router.get("/usage")
def get_listing_queue_usage(
    page: int = Query(default=1, ge=1),
    per_page: int = Query(default=20, ge=1, le=50),
    search: str = Query(default="", max_length=120),
    user: dict = Depends(get_current_user),
):
    """Return Viktor run usage grouped by the originating sheet queue item.

    The public Viktor run API does not always report tokens, credits, or cost. Null
    cost values are intentionally preserved so the UI never presents an estimate
    as provider billing data.
    """
    del user
    where: list[str] = []
    params: list[object] = []
    needle = search.strip()
    if needle:
        where.append(
            "(q.style LIKE ? OR COALESCE(q.vendor, '') LIKE ? "
            "OR COALESCE(q.sku, '') LIKE ? OR q.queue_id LIKE ? "
            "OR a.action_label LIKE ? OR a.viktor_run_id LIKE ?)"
        )
        like = f"%{needle}%"
        params.extend((like, like, like, like, like, like))
    where_sql = f"WHERE {' AND '.join(where)}" if where else ""

    with get_db() as conn:
        summary = conn.execute(
            """
            SELECT
                COUNT(DISTINCT q.id) AS styles,
                COUNT(DISTINCT a.id) AS activities,
                COUNT(t.id) AS calls,
                COALESCE(SUM(t.input_tokens), 0) AS input_tokens,
                COALESCE(SUM(t.output_tokens), 0) AS output_tokens,
                COALESCE(SUM(t.credits), 0) AS credits,
                COALESCE(SUM(t.cost_usd), 0) AS known_cost_usd,
                SUM(CASE WHEN t.id IS NOT NULL AND t.cost_usd IS NOT NULL THEN 1 ELSE 0 END) AS priced_calls,
                SUM(CASE WHEN t.id IS NOT NULL AND t.cost_usd IS NULL THEN 1 ELSE 0 END) AS unpriced_calls,
                SUM(CASE WHEN t.usage_reported = 1 THEN 1 ELSE 0 END) AS token_reported_calls,
                SUM(CASE WHEN t.status = 'completed' THEN 1 ELSE 0 END) AS completed_calls,
                SUM(CASE WHEN t.status IN ('failed', 'timed_out', 'cancelled') THEN 1 ELSE 0 END) AS failed_calls,
                SUM(CASE WHEN t.status IN ('queued', 'running') THEN 1 ELSE 0 END) AS active_calls,
                SUM(CASE WHEN t.status IN ('needs_review', 'partial') THEN 1 ELSE 0 END) AS review_calls,
                AVG(t.request_latency_ms) AS average_api_latency_ms,
                AVG(t.latency_ms) AS average_run_latency_ms
            FROM viktor_product_activity a
            JOIN viktor_listing_queue_items q ON q.id = a.catalog_row_id AND q.active = 1
            LEFT JOIN viktor_product_activity_attempts t ON t.activity_id = a.id
            """
        ).fetchone()

        total = int(
            conn.execute(
                f"""
                SELECT COUNT(DISTINCT q.id)
                FROM viktor_product_activity a
                JOIN viktor_listing_queue_items q ON q.id = a.catalog_row_id AND q.active = 1
                {where_sql}
                """,
                params,
            ).fetchone()[0]
        )
        queue_rows = conn.execute(
            f"""
            SELECT q.id, q.style, q.vendor, q.sku, q.queue_id,
                   MAX(a.created_at) AS latest_at
            FROM viktor_product_activity a
            JOIN viktor_listing_queue_items q ON q.id = a.catalog_row_id AND q.active = 1
            {where_sql}
            GROUP BY q.id
            ORDER BY latest_at DESC, q.id DESC
            LIMIT ? OFFSET ?
            """,
            [*params, per_page, (page - 1) * per_page],
        ).fetchall()
        queue_item_ids = [int(row["id"]) for row in queue_rows]

        activities: list[sqlite3.Row] = []
        attempts: list[sqlite3.Row] = []
        if queue_item_ids:
            placeholders = ",".join("?" for _ in queue_item_ids)
            activities = conn.execute(
                f"""
                SELECT a.*, {ACTIVITY_QUEUE_COLUMNS}
                FROM viktor_product_activity a
                JOIN viktor_listing_queue_items q ON q.id = a.catalog_row_id AND q.active = 1
                WHERE q.id IN ({placeholders})
                ORDER BY a.created_at DESC, a.id DESC
                """,
                queue_item_ids,
            ).fetchall()
            activity_ids = [int(row["id"]) for row in activities]
            activity_placeholders = ",".join("?" for _ in activity_ids)
            attempts = conn.execute(
                f"""
                SELECT * FROM viktor_product_activity_attempts
                WHERE activity_id IN ({activity_placeholders})
                ORDER BY activity_id, attempt_number, id
                """,
                activity_ids,
            ).fetchall()

    attempts_by_activity: dict[int, list[dict]] = {}
    for row in attempts:
        attempt = _attempt_out(row)
        attempt["total_tokens"] = int(attempt.get("input_tokens") or 0) + int(
            attempt.get("output_tokens") or 0
        )
        attempts_by_activity.setdefault(int(row["activity_id"]), []).append(attempt)

    groups: dict[int, dict] = {
        int(row["id"]): {
            "queue_item_id": int(row["id"]),
            "queue_id": str(row["queue_id"] or ""),
            "style": str(row["style"] or ""),
            "sku": str(row["sku"] or ""),
            "vendor": row["vendor"],
            "latest_at": str(row["latest_at"]),
            "calls": 0,
            "input_tokens": 0,
            "output_tokens": 0,
            "credits": 0.0,
            "known_cost_usd": 0.0,
            "priced_calls": 0,
            "unpriced_calls": 0,
            "activities": [],
        }
        for row in queue_rows
    }
    for row in activities:
        activity = _activity_out(row)
        activity_attempts = attempts_by_activity.get(int(row["id"]), [])
        activity["attempts"] = activity_attempts
        group = groups[int(activity["queue_item"]["id"])]
        group["activities"].append(activity)
        group["calls"] += len(activity_attempts)
        for attempt in activity_attempts:
            group["input_tokens"] += int(attempt.get("input_tokens") or 0)
            group["output_tokens"] += int(attempt.get("output_tokens") or 0)
            group["credits"] += float(attempt.get("credits") or 0)
            if attempt.get("cost_usd") is None:
                group["unpriced_calls"] += 1
            else:
                group["priced_calls"] += 1
                group["known_cost_usd"] += float(attempt["cost_usd"])

    summary_out = dict(summary)
    for key in (
        "styles",
        "activities",
        "calls",
        "input_tokens",
        "output_tokens",
        "priced_calls",
        "unpriced_calls",
        "token_reported_calls",
        "completed_calls",
        "failed_calls",
        "active_calls",
        "review_calls",
    ):
        summary_out[key] = int(summary_out.get(key) or 0)
    for key in (
        "credits",
        "known_cost_usd",
        "average_api_latency_ms",
        "average_run_latency_ms",
    ):
        value = summary_out.get(key)
        summary_out[key] = float(value) if value is not None else None
    summary_out["total_tokens"] = (
        summary_out["input_tokens"] + summary_out["output_tokens"]
    )

    return {
        "summary": summary_out,
        "items": [groups[item_id] for item_id in queue_item_ids],
        "total": total,
        "page": page,
        "per_page": per_page,
        "total_pages": max(1, (total + per_page - 1) // per_page),
    }


@router.get("/usage/provider")
def get_viktor_provider_usage(
    period: Literal[
        "today",
        "last_7_days",
        "last_30_days",
        "this_month",
        "last_month",
        "current_billing_period",
        "previous_billing_period",
    ] = Query(default="last_7_days"),
    user: dict = Depends(get_current_user),
):
    """Return the workspace-wide credit data Viktor exposes separately from runs."""
    del user
    timezone_name = settings.VICTOR_LISTING_QUEUE_SYNC_TIMEZONE
    fetched_at = datetime.now(timezone.utc).isoformat()
    try:
        credits = get_credits()
        summary = get_usage_summary(period, timezone_name)
        daily = get_usage_daily(period, timezone_name)
    except ViktorPublicAPIError as exc:
        return {
            "available": False,
            "scope": "workspace",
            "period": period,
            "timezone": timezone_name,
            "fetched_at": fetched_at,
            "error": str(exc),
            "credits": None,
            "summary": None,
            "daily": None,
        }

    request_latency_ms = sum(
        int(payload.pop("_request_latency_ms", 0) or 0)
        for payload in (credits, summary, daily)
    )
    return {
        "available": True,
        "scope": "workspace",
        "period": period,
        "timezone": timezone_name,
        "fetched_at": fetched_at,
        "request_latency_ms": request_latency_ms,
        "error": None,
        "credits": credits,
        "summary": summary,
        "daily": daily,
    }


def _execute_compat_activity(
    activity_id: int,
    local_run_id: str,
    catalog_snapshot: dict | None,
    continuation_message: str | None,
    attempt_number: int,
) -> None:
    """Finish a token-reporting Viktor call without blocking the API response."""
    # ponytail: in-process task; use a durable worker if runs must survive deploy restarts.
    activity = _load_activity(activity_id)
    if (
        not activity
        or activity.get("status") not in ACTIVE_STATUSES
        or activity.get("viktor_run_id") != local_run_id
    ):
        return
    try:
        completed = (
            start_listing_request(activity, catalog_snapshot)
            if catalog_snapshot is not None
            else continue_listing_request(
                activity, continuation_message or "Continue", attempt_number
            )
        )
        normalized = completed["result"]
        duration_ms = completed.get("request_latency_ms")
        local_status = normalized["status"]
        error_message = normalized["summary"] if local_status == "failed" else None
        completed_at = (
            datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
            if local_status == "completed"
            else None
        )
        request_payload = completed.get("request_payload") or activity.get(
            "request_payload"
        ) or {}

        with get_db(write=True) as conn:
            updated = conn.execute(
                """
                UPDATE viktor_product_activity
                SET status = ?, provider_status = ?, result_summary = ?, result_json = ?,
                    requires_action_prompt = ?, error_message = ?, duration_ms = ?,
                    credits = ?, cost_usd = ?, cost_source = ?, request_payload = ?,
                    viktor_thread_id = ?, viktor_run_id = ?, finished_at = datetime('now'),
                    completed_at = ?, updated_at = datetime('now')
                WHERE id = ? AND status IN ('queued', 'running') AND viktor_run_id = ?
                """,
                (
                    local_status,
                    completed["provider_status"],
                    normalized["summary"],
                    json.dumps(normalized.get("result_json"), ensure_ascii=False, default=str),
                    normalized.get("requires_action_prompt"),
                    error_message,
                    duration_ms,
                    normalized.get("credits"),
                    normalized.get("cost_usd"),
                    normalized.get("cost_source"),
                    json.dumps(request_payload, ensure_ascii=False, default=str),
                    completed["thread_id"],
                    completed["run_id"],
                    completed_at,
                    activity_id,
                    local_run_id,
                ),
            )
            if not updated.rowcount:
                return
            conn.execute(
                """
                UPDATE viktor_product_activity_attempts
                SET viktor_run_id = ?, status = ?, request_latency_ms = NULL,
                    latency_ms = ?, input_tokens = ?, output_tokens = ?,
                    usage_reported = ?, credits = ?, cost_usd = ?, cost_source = ?,
                    error_message = ?, completed_at = datetime('now')
                WHERE activity_id = ? AND viktor_run_id = ?
                """,
                (
                    completed["run_id"],
                    local_status,
                    duration_ms,
                    normalized.get("input_tokens"),
                    normalized.get("output_tokens"),
                    int(bool(normalized.get("usage_reported"))),
                    normalized.get("credits"),
                    normalized.get("cost_usd"),
                    normalized.get("cost_source"),
                    error_message,
                    activity_id,
                    local_run_id,
                ),
            )
            totals = conn.execute(
                """
                SELECT SUM(latency_ms) AS duration_ms, SUM(credits) AS credits,
                       SUM(cost_usd) AS cost_usd
                FROM viktor_product_activity_attempts WHERE activity_id = ?
                """,
                (activity_id,),
            ).fetchone()
            conn.execute(
                """
                UPDATE viktor_product_activity
                SET duration_ms = ?, credits = ?, cost_usd = ? WHERE id = ?
                """,
                (
                    totals["duration_ms"],
                    totals["credits"],
                    totals["cost_usd"],
                    activity_id,
                ),
            )

        log_completed_call(
            activity_id=activity_id,
            request_id=activity["request_id"],
            run_id=completed["run_id"],
            operation="initial" if catalog_snapshot is not None else "continuation",
            duration_ms=duration_ms,
            metrics=normalized,
        )
    except Exception as exc:
        message = str(exc) or "Viktor request failed"
        with get_db(write=True) as conn:
            updated = conn.execute(
                """
                UPDATE viktor_product_activity
                SET status = 'failed', provider_status = 'submit_failed',
                    error_message = ?, finished_at = datetime('now'),
                    updated_at = datetime('now')
                WHERE id = ? AND status IN ('queued', 'running') AND viktor_run_id = ?
                """,
                (message, activity_id, local_run_id),
            )
            if updated.rowcount:
                conn.execute(
                    """
                    UPDATE viktor_product_activity_attempts
                    SET status = 'failed', error_message = ?, completed_at = datetime('now')
                    WHERE activity_id = ? AND viktor_run_id = ?
                    """,
                    (message, activity_id, local_run_id),
                )


@router.post("/activities")
def create_listing_queue_activity(
    payload: ListingQueueActionCreate,
    background_tasks: BackgroundTasks,
    user: dict = Depends(get_current_user),
):
    product = _catalog_product(payload.catalog_row_id)
    if not product:
        raise HTTPException(status_code=404, detail="Listing Queue item not found")
    if (
        payload.action_type != "review_question"
        and not product.get("style")
        and not product.get("sku")
    ):
        raise HTTPException(
            status_code=400,
            detail="This sheet row has no style or SKU. Use Review & ask a question.",
        )

    invalid_stores = set(payload.storefronts) - ALLOWED_STOREFRONTS
    if invalid_stores:
        raise HTTPException(status_code=400, detail="Invalid storefront selection")

    definition = ACTION_DEFINITIONS[payload.action_type]
    approval_first = False if payload.action_type == "review_question" else payload.approval_first
    user_id = int(user.get("id") or 0)
    if not user_id:
        raise HTTPException(status_code=401, detail="Authenticated user id is required")
    user_name = str(
        user.get("name") or user.get("email") or user.get("username") or user_id
    ).strip()

    with get_db(write=True) as conn:
        existing = conn.execute(
            "SELECT * FROM viktor_product_activity WHERE request_id = ?",
            (payload.request_id,),
        ).fetchone()
        if existing:
            return {"activity": _load_activity(int(existing["id"])), "created": False}

        cursor = conn.execute(
            """
            INSERT INTO viktor_product_activity (
                request_id, catalog_row_id, style, vendor, action_type,
                action_label, section, storefronts, instructions, approval_first,
                policy_version, created_by, created_by_name, updated_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                payload.request_id,
                product["id"],
                product["style"],
                product.get("vendor"),
                payload.action_type,
                definition["label"],
                definition["section"],
                json.dumps(payload.storefronts),
                payload.instructions.strip(),
                int(approval_first),
                POLICY_VERSION,
                user_id,
                user_name,
                user_id,
            ),
        )
        activity_id = int(cursor.lastrowid)
    local_run_id = f"local-{uuid.uuid4().hex}"
    with get_db(write=True) as conn:
        conn.execute(
            """
            UPDATE viktor_product_activity
            SET status = 'running', viktor_run_id = ?, provider_status = 'running',
                started_at = datetime('now'), updated_at = datetime('now')
            WHERE id = ?
            """,
            (local_run_id, activity_id),
        )
        conn.execute(
            """
            INSERT INTO viktor_product_activity_attempts (
                activity_id, attempt_number, operation, viktor_run_id, status,
                request_latency_ms
            ) VALUES (?, 1, 'initial', ?, ?, ?)
            """,
            (
                activity_id,
                local_run_id,
                "running",
                None,
            ),
        )
    background_tasks.add_task(
        _execute_compat_activity,
        activity_id,
        local_run_id,
        product,
        None,
        1,
    )
    return {"activity": _load_activity(activity_id), "created": True}


def _elapsed_ms(value: str | None) -> int | None:
    if not value:
        return None
    try:
        started = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if started.tzinfo is None:
            started = started.replace(tzinfo=timezone.utc)
        return max(0, round((datetime.now(timezone.utc) - started).total_seconds() * 1000))
    except ValueError:
        return None


def _reconcile_activity(activity_id: int) -> dict:
    activity = _load_activity(activity_id)
    if not activity:
        raise HTTPException(status_code=404, detail="Activity not found")
    if activity["status"] not in ACTIVE_STATUSES or not activity.get("viktor_run_id"):
        return activity
    if str(activity["viktor_run_id"]).startswith("local-"):
        return activity

    run = get_run(str(activity["viktor_run_id"]))
    run_status = provider_status(run)
    if run_status not in TERMINAL_PROVIDER_STATUSES:
        with get_db(write=True) as conn:
            conn.execute(
                """
                UPDATE viktor_product_activity
                SET provider_status = ?, updated_at = datetime('now')
                WHERE id = ?
                """,
                (run_status, activity_id),
            )
            conn.execute(
                """
                UPDATE viktor_product_activity_attempts
                SET status = ? WHERE activity_id = ? AND viktor_run_id = ?
                """,
                (run_status, activity_id, activity["viktor_run_id"]),
            )
        return _load_activity(activity_id) or activity

    result_payload: dict = {}
    if result_available(run) or run_status in {"completed", "complete", "succeeded", "success", "done", "requires_action"}:
        result_payload = get_result(str(activity["viktor_run_id"]))
    normalized = normalize_result(result_payload, run_status)
    attempt = next(
        (
            item
            for item in reversed(activity.get("attempts") or [])
            if item.get("viktor_run_id") == activity["viktor_run_id"]
        ),
        None,
    )
    duration_ms = _elapsed_ms((attempt or {}).get("started_at") or activity.get("started_at"))
    local_status = normalized["status"]
    completed_at = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S") if local_status == "completed" else None
    error_message = normalized["summary"] if local_status == "failed" else None

    finalized = False
    with get_db(write=True) as conn:
        update_result = conn.execute(
            """
            UPDATE viktor_product_activity
            SET status = ?, provider_status = ?, result_summary = ?, result_json = ?,
                requires_action_prompt = ?, error_message = ?, duration_ms = ?,
                credits = ?, cost_usd = ?, cost_source = ?, finished_at = datetime('now'),
                completed_at = ?, updated_at = datetime('now')
            WHERE id = ? AND status IN ('queued', 'running')
            """,
            (
                local_status,
                run_status,
                normalized["summary"],
                json.dumps(normalized.get("result_json"), ensure_ascii=False, default=str),
                normalized.get("requires_action_prompt"),
                error_message,
                duration_ms,
                normalized.get("credits"),
                normalized.get("cost_usd"),
                normalized.get("cost_source"),
                completed_at,
                activity_id,
            ),
        )
        finalized = update_result.rowcount > 0
        if finalized:
            conn.execute(
                """
                UPDATE viktor_product_activity_attempts
                SET status = ?, latency_ms = ?, input_tokens = ?, output_tokens = ?,
                    usage_reported = ?, credits = ?, cost_usd = ?, cost_source = ?, error_message = ?,
                    completed_at = datetime('now')
                WHERE activity_id = ? AND viktor_run_id = ?
                """,
                (
                    local_status,
                    duration_ms,
                    normalized.get("input_tokens"),
                    normalized.get("output_tokens"),
                    int(bool(normalized.get("usage_reported"))),
                    normalized.get("credits"),
                    normalized.get("cost_usd"),
                    normalized.get("cost_source"),
                    error_message,
                    activity_id,
                    activity["viktor_run_id"],
                ),
            )
            totals = conn.execute(
                """
                SELECT SUM(latency_ms) AS duration_ms,
                       SUM(credits) AS credits,
                       SUM(cost_usd) AS cost_usd
                FROM viktor_product_activity_attempts
                WHERE activity_id = ?
                """,
                (activity_id,),
            ).fetchone()
            conn.execute(
                """
                UPDATE viktor_product_activity
                SET duration_ms = ?, credits = ?, cost_usd = ?
                WHERE id = ?
                """,
                (
                    totals["duration_ms"],
                    totals["credits"],
                    totals["cost_usd"],
                    activity_id,
                ),
            )

    if not finalized:
        return _load_activity(activity_id) or activity

    log_completed_call(
        activity_id=activity_id,
        request_id=activity["request_id"],
        run_id=activity["viktor_run_id"],
        operation=(attempt or {}).get("operation") or "run",
        duration_ms=duration_ms,
        metrics=normalized,
    )
    return _load_activity(activity_id) or activity


@router.get("/activities/{activity_id}")
def get_listing_queue_activity(
    activity_id: int,
    user: dict = Depends(get_current_user),
):
    del user
    try:
        activity = _reconcile_activity(activity_id)
    except ViktorPublicAPIError as exc:
        activity = _load_activity(activity_id)
        if not activity:
            raise HTTPException(status_code=404, detail="Activity not found") from exc
        activity["reconciliation_error"] = str(exc)
    return {"activity": activity}


@router.post("/activities/{activity_id}/continue")
def continue_listing_queue_activity(
    activity_id: int,
    payload: ListingQueueContinuation,
    background_tasks: BackgroundTasks,
    user: dict = Depends(get_current_user),
):
    activity = _load_activity(activity_id)
    if not activity:
        raise HTTPException(status_code=404, detail="Activity not found")
    if not activity.get("viktor_thread_id"):
        raise HTTPException(status_code=409, detail="This activity has no Viktor thread")
    if activity["status"] not in {"needs_review", "partial", "failed", "timed_out"}:
        raise HTTPException(status_code=409, detail="This activity is not waiting for a continuation")

    attempt_number = len(activity.get("attempts") or []) + 1
    local_run_id = f"local-{uuid.uuid4().hex}"
    with get_db(write=True) as conn:
        conn.execute(
            """
            UPDATE viktor_product_activity
            SET status = 'running', viktor_run_id = ?, provider_status = ?,
                result_summary = NULL, result_json = NULL,
                requires_action_prompt = NULL, error_message = NULL,
                started_at = datetime('now'), finished_at = NULL,
                completed_at = NULL, updated_at = datetime('now'), updated_by = ?
            WHERE id = ?
            """,
            (local_run_id, "running", int(user.get("id") or 0), activity_id),
        )
        conn.execute(
            """
            INSERT INTO viktor_product_activity_attempts (
                activity_id, attempt_number, operation, viktor_run_id, status,
                request_latency_ms
            ) VALUES (?, ?, 'continuation', ?, ?, ?)
            """,
            (
                activity_id,
                attempt_number,
                local_run_id,
                "running",
                None,
            ),
        )
    background_tasks.add_task(
        _execute_compat_activity,
        activity_id,
        local_run_id,
        None,
        payload.message,
        attempt_number,
    )
    return {"activity": _load_activity(activity_id)}


@router.post("/activities/{activity_id}/cancel")
def cancel_listing_queue_activity(
    activity_id: int,
    user: dict = Depends(get_current_user),
):
    activity = _load_activity(activity_id)
    if not activity:
        raise HTTPException(status_code=404, detail="Activity not found")
    if activity["status"] not in ACTIVE_STATUSES or not activity.get("viktor_run_id"):
        raise HTTPException(status_code=409, detail="This activity is not running")
    if not str(activity["viktor_run_id"]).startswith("local-"):
        try:
            cancel_run(str(activity["viktor_run_id"]))
        except ViktorPublicAPIError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
    with get_db(write=True) as conn:
        conn.execute(
            """
            UPDATE viktor_product_activity
            SET status = 'cancelled', provider_status = 'cancelled',
                finished_at = datetime('now'), updated_at = datetime('now'),
                updated_by = ? WHERE id = ?
            """,
            (int(user.get("id") or 0), activity_id),
        )
        conn.execute(
            """
            UPDATE viktor_product_activity_attempts
            SET status = 'cancelled', completed_at = datetime('now')
            WHERE activity_id = ? AND viktor_run_id = ?
            """,
            (activity_id, activity["viktor_run_id"]),
        )
    return {"activity": _load_activity(activity_id)}


@router.post("/activities/{activity_id}/complete")
def complete_listing_queue_activity(
    activity_id: int,
    user: dict = Depends(get_current_user),
):
    user_id = int(user.get("id") or 0)
    if not user_id:
        raise HTTPException(status_code=401, detail="Authenticated user id is required")

    activity = _load_activity(activity_id)
    if not activity:
        raise HTTPException(status_code=404, detail="Activity not found")
    if activity["status"] == "completed":
        return {"activity": activity}
    if activity["status"] in ACTIVE_STATUSES and activity.get("viktor_run_id"):
        cancel_listing_queue_activity(activity_id, user)

    actor = str(user.get("name") or user.get("email") or "user").strip()
    manual_summary = f"Viktor work log manually closed by {actor}; Shopify was not verified."
    with get_db(write=True) as conn:
        conn.execute(
            """
            UPDATE viktor_product_activity
            SET status = 'completed',
                completed_at = COALESCE(completed_at, datetime('now')),
                finished_at = COALESCE(finished_at, datetime('now')),
                updated_at = datetime('now'), updated_by = ?,
                result_summary = CASE
                    WHEN TRIM(COALESCE(result_summary, '')) = '' THEN ?
                    ELSE result_summary
                END
            WHERE id = ?
            """,
            (user_id, manual_summary, activity_id),
        )
    return {"activity": _load_activity(activity_id)}


@router.patch("/activities/{activity_id}")
def update_listing_queue_activity(
    activity_id: int,
    payload: ListingQueueActivityUpdate,
    user: dict = Depends(get_current_user),
):
    user_id = int(user.get("id") or 0)
    if not user_id:
        raise HTTPException(status_code=401, detail="Authenticated user id is required")

    updates = ["status = ?", "updated_by = ?", "updated_at = datetime('now')"]
    params: list[object] = [payload.status, user_id]
    if payload.result_summary is not None:
        updates.append("result_summary = ?")
        params.append(payload.result_summary.strip())
    if payload.error_message is not None:
        updates.append("error_message = ?")
        params.append(payload.error_message.strip())
    if payload.conversation_id is not None:
        updates.append("conversation_id = ?")
        params.append(payload.conversation_id)
    if payload.status == "completed":
        updates.extend(("completed_at = datetime('now')", "error_message = NULL"))
    else:
        updates.append("completed_at = NULL")

    params.append(activity_id)
    with get_db(write=True) as conn:
        current = conn.execute(
            """
            SELECT a.result_json
            FROM viktor_product_activity a
            JOIN viktor_listing_queue_items q ON q.id = a.catalog_row_id AND q.active = 1
            WHERE a.id = ?
            """,
            (activity_id,),
        ).fetchone()
        if not current:
            raise HTTPException(status_code=404, detail="Activity not found")
        if payload.status == "completed":
            try:
                verified_result = json.loads(current["result_json"] or "null")
            except json.JSONDecodeError:
                verified_result = None
            if not isinstance(verified_result, dict) or str(
                verified_result.get("outcome") or ""
            ).lower() != "completed":
                raise HTTPException(
                    status_code=409,
                    detail="Only a verified Viktor result can complete this activity",
                )
        conn.execute(
            f"UPDATE viktor_product_activity SET {', '.join(updates)} WHERE id = ?",
            params,
        )
    return {"activity": _load_activity(activity_id)}
