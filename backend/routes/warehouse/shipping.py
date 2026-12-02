"""
Shipping & Carrier performance endpoints.
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

from auth import check_section_access, require_section
from services.dashboard_features import enforce_dashboard_feature
from services.dashboard_menu import menu_snapshot
from database import get_db
from services.warehouse.shipping_sync import sync_shipping

router = APIRouter(prefix="/api/shipping", tags=["shipping"])


def _has_standalone_warehouse_access(user: dict, *, need_edit: bool = False) -> bool:
    return check_section_access(user, "warehouse", need_edit=need_edit) and any(
        item["id"] == "warehouse" and item["enabled"] for item in menu_snapshot()["dashboards"]
    )


def _require_product_errors_oos(*keys: str, need_edit: bool = False, inventory_edit: bool = False):
    base = require_section(
        ["warehouse", "product_errors"], need_edit=need_edit,
        need_sub_view={"product_errors": "can_sub_view_product_errors_oos"},
    )

    def checker(user: dict = Depends(base)):
        if _has_standalone_warehouse_access(user, need_edit=need_edit):
            return user
        if not check_section_access(user, "product_errors", need_sub_view="can_sub_view_product_errors_oos"):
            raise HTTPException(status_code=403, detail="Product Errors OOS access required")
        if inventory_edit and not check_section_access(user, "product_errors", need_sub_edit_inventory=True):
            raise HTTPException(status_code=403, detail="Product Errors inventory edit access required")
        for key in keys:
            try:
                enforce_dashboard_feature(user, "product_errors", key)
                return user
            except HTTPException as exc:
                if exc.status_code != 403:
                    raise
        raise HTTPException(status_code=403, detail="Product Errors OOS tab access required")
    return checker


@router.get("/totals")
def get_shipping_totals(
    start_date: str | None = None,
    end_date: str | None = None,
    user: dict = Depends(require_section(['warehouse', 'product_errors'], need_sub_view={'product_errors': 'can_sub_view_product_errors_oos'})),
):
    """Retrieve shipping daily performance metrics, sorted by date ASC."""
    query = "SELECT * FROM shipping_daily_totals WHERE 1=1"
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


@router.get("/carrier")
def get_shipping_carrier(
    carrier: str | None = None,
    limit: int = 100,
    offset: int = 0,
    user: dict = Depends(require_section(['warehouse', 'product_errors'], need_sub_view={'product_errors': 'can_sub_view_product_errors_oos'})),
):
    """Retrieve carrier performance logs, sorted by date DESC."""
    query = "SELECT * FROM shipping_carrier_performance WHERE 1=1"
    params = []

    if carrier:
        query += " AND carrier = ?"
        params.append(carrier)

    query += " ORDER BY date DESC LIMIT ? OFFSET ?"
    params.extend([limit, offset])

    with get_db() as conn:
        rows = conn.execute(query, params).fetchall()

    return [dict(r) for r in rows]


@router.get("/summary-sheet")
def get_shipping_summary_sheet(
    refresh: bool = Query(False),
    user: dict = Depends(_require_product_errors_oos("can_feature_pe_oos_overview", "can_feature_pe_oos_details", "can_feature_pe_oos_connections", "can_feature_pe_connection_sheet")),
):
    """Read saved summary data; fetch the worksheet only for an explicit refresh request."""
    from services.warehouse.shipping_summary_sheet import get_shipstation_summary_sheet
    standalone_access = _has_standalone_warehouse_access(user)
    if refresh and not standalone_access:
        enforce_dashboard_feature(user, "product_errors", "can_feature_pe_oos_refresh")
    can_read_rows = standalone_access
    if not can_read_rows:
        for key in ("can_feature_pe_oos_overview", "can_feature_pe_oos_details"):
            try:
                enforce_dashboard_feature(user, "product_errors", key)
                can_read_rows = True
                break
            except HTTPException as exc:
                if exc.status_code != 403:
                    raise
    data = get_shipstation_summary_sheet(force_refresh=refresh)
    if can_read_rows:
        return data
    # Connection Sheet/Connections only consume source metadata. Do not expose
    # Overview or All OOS Items rows through those alternate readers.
    return {
        **{key: data.get(key) for key in ("spreadsheet_id", "sheet_title", "sheet_gid", "source_url", "fetched_at")},
        "metrics": [], "tables": [], "sections": [], "all_oos_items_sheet": None,
        "loose_rows": [], "raw_rows": [],
    }


@router.post("/sync")
async def trigger_shipping_sync(
    user: dict = Depends(require_section(['warehouse', 'product_errors'], need_edit=True, need_sub_view={'product_errors': 'can_sub_view_product_errors_oos'})),
):
    """Manually trigger Shipping & Carrier Google Sheet synchronization."""
    counts = await asyncio.to_thread(sync_shipping)

    # Bust the summary-sheet Redis cache so the next visit re-fetches fresh data
    try:
        from services.warehouse.shipping_summary_sheet import invalidate_summary_sheet_cache
        invalidate_summary_sheet_cache()
    except Exception:
        pass

    return {"success": True, "counts": counts}


@router.get("/oos-last-synced")
def get_oos_last_synced(
    user: dict = Depends(require_section(['warehouse', 'product_errors'], need_sub_view={'product_errors': 'can_sub_view_product_errors_oos'})),
):
    """Return last sync timestamp from Redis or DB."""
    try:
        from redis_cache import cache_get
        ts = cache_get("oos_last_synced")
        if ts:
            return {"last_synced": ts, "source": "redis"}
    except Exception:
        pass
    with get_db() as conn:
        row = conn.execute(
            "SELECT MAX(imported_at) as last_synced FROM shipstation_oos_shipments"
        ).fetchone()
        return {"last_synced": row["last_synced"] if row else None, "source": "db"}


@router.get("/oos-shipments")
def get_oos_shipments(
    sort_by: str = "created_at",
    sort_dir: str = "desc",
    start_date: str | None = None,
    end_date: str | None = None,
    status: str | None = None,
    user: dict = Depends(require_section(['warehouse', 'product_errors'], need_sub_view={'product_errors': 'can_sub_view_product_errors_oos'})),
):
    """Return non-cancelled OOS tagged shipments with optional date range and status filter."""
    allowed_sort = {"unit_price", "created_at", "customer_name", "shipment_number", "item_sku", "vendor"}
    if sort_by not in allowed_sort:
        sort_by = "created_at"
    if sort_dir not in ("asc", "desc"):
        sort_dir = "desc"

    # Never return cancelled records
    query = "SELECT * FROM shipstation_oos_shipments WHERE shipment_status != 'cancelled'"
    params: list = []

    if start_date:
        query += " AND COALESCE(ship_date, created_at) >= ?"
        params.append(start_date)
    if end_date:
        query += " AND COALESCE(ship_date, created_at) <= ?"
        params.append(end_date)
    if status and status.lower() not in ("all", ""):
        query += " AND shipment_status = ?"
        params.append(status.lower())

    query += f" ORDER BY {sort_by} {sort_dir}"

    with get_db() as conn:
        rows = conn.execute(query, params).fetchall()
    return [dict(r) for r in rows]


@router.post("/sync-oos")
async def trigger_sync_oos(
    user: dict = Depends(require_section(['warehouse', 'product_errors'], need_edit=True, need_sub_view={'product_errors': 'can_sub_view_product_errors_oos'})),
):
    """Fetch all non-cancelled ShipStation OOS tagged shipments and store in DB."""
    from services.oos_sync import sync_oos_shipments
    result = await sync_oos_shipments()
    return {"success": True, **result}


# ── OOS row flags (Confirmed by Manu / Recount checkboxes) ──

class OosFlagUpdate(BaseModel):
    row_key: str
    confirmed_by_manu: bool = False
    recount: bool = False


def _ensure_oos_flags_table(conn) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS oos_row_flags (
            row_key TEXT PRIMARY KEY,
            confirmed_by_manu INTEGER NOT NULL DEFAULT 0,
            recount INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT
        )
        """
    )


@router.get("/oos-flags")
def get_oos_flags(user: dict = Depends(_require_product_errors_oos("can_feature_pe_oos_details"))):
    """Return saved Confirmed-by-Manu / Recount flags keyed by OOS row key."""
    with get_db() as conn:
        _ensure_oos_flags_table(conn)
        rows = conn.execute(
            "SELECT row_key, confirmed_by_manu, recount FROM oos_row_flags"
        ).fetchall()
    return {
        r["row_key"]: {
            "confirmed_by_manu": bool(r["confirmed_by_manu"]),
            "recount": bool(r["recount"]),
        }
        for r in rows
    }


@router.post("/oos-flags")
def save_oos_flag(
    payload: OosFlagUpdate,
    user: dict = Depends(_require_product_errors_oos("can_feature_pe_oos_details", need_edit=True, inventory_edit=True)),
):
    """Upsert flags for a single OOS row (auto-save on checkbox click)."""
    with get_db(write=True) as conn:
        _ensure_oos_flags_table(conn)
        conn.execute(
            """
            INSERT INTO oos_row_flags (row_key, confirmed_by_manu, recount, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(row_key) DO UPDATE SET
                confirmed_by_manu = excluded.confirmed_by_manu,
                recount = excluded.recount,
                updated_at = excluded.updated_at
            """,
            (
                payload.row_key,
                int(payload.confirmed_by_manu),
                int(payload.recount),
                datetime.now(timezone.utc).isoformat(),
            ),
        )
    return {"success": True}


# ── ShipStation Issues Overview ─────────────────────────────

@router.get("/issues-overview")
def get_issues_overview_route(
    days: int | None = None,
    start_date: str | None = None,
    end_date: str | None = None,
    include_ai: bool = True,
    refresh_ai: bool = False,
    user: dict = Depends(require_section(['warehouse', 'product_errors'], need_sub_view={'product_errors': 'can_sub_view_product_errors_oos'})),
):
    """
    Aggregated ShipStation issues overview with optional date filtering.

    days=1   → last 24 hours
    days=15  → last 15 days
    days=30  → last 30 days
    days=60  → last 60 days
    start_date + end_date → custom calendar range (YYYY-MM-DD)
    no params → all time
    refresh_ai=true → bust Redis cache and regenerate AI
    """
    from services.shipstation_issues_service import get_issues_overview
    data = get_issues_overview(days=days, start_date=start_date, end_date=end_date)

    # Cache key includes the filter so each window gets its own AI response
    if include_ai and data["total_issues"] > 0:
        try:
            from redis_cache import cache_get, cache_set, cache_delete
            window_key = f"d{days}" if days else f"{start_date}_{end_date}" if start_date else "all"
            cache_key = f"ss:issues:ai:{window_key}:{data['total_issues']}"
            if refresh_ai:
                cache_delete(cache_key)
                cached = None
            else:
                cached = cache_get(cache_key)
            if cached:
                data["ai_recommendations"] = cached
            else:
                # Only generate AI recommendations if refresh_ai=true is passed to avoid blocking page load
                if refresh_ai:
                    data["ai_recommendations"] = _generate_issues_ai(data)
                    if data["ai_recommendations"]:
                        cache_set(cache_key, data["ai_recommendations"], ttl=3600)
                else:
                    data["ai_recommendations"] = None
        except Exception:
            data["ai_recommendations"] = None
    else:
        data["ai_recommendations"] = None

    return data


@router.post("/issues-sync")
async def trigger_issues_sync(
    user: dict = Depends(require_section(['warehouse', 'product_errors'], need_edit=True, need_sub_view={'product_errors': 'can_sub_view_product_errors_oos'})),
):
    """Sync all ShipStation order issues (awaiting, on_hold, tracking problems)."""
    import threading, json as _json
    from fastapi.responses import StreamingResponse
    import asyncio, queue as _q

    q: _q.Queue = _q.Queue()

    def _run():
        try:
            from services.shipstation_issues_service import sync_shipstation_issues
            result = sync_shipstation_issues(
                progress_cb=lambda step, pct, saved=0: q.put({
                    "step": step, "pct": pct, "saved": saved
                })
            )
            q.put({"step": "Done!", "pct": 100, "done": True, "result": result})
        except Exception as e:
            q.put({"step": f"Error: {e}", "pct": 0, "done": True, "result": {"error": str(e)}})

    threading.Thread(target=_run, daemon=True).start()

    async def _gen():
        yield "retry: 3000\n\n"
        while True:
            try:
                payload = q.get(timeout=0.5)
                yield f"data: {_json.dumps(payload)}\n\n"
                if payload.get("done"):
                    break
            except Exception:
                yield ": heartbeat\n\n"
                await asyncio.sleep(1)

    from fastapi.responses import StreamingResponse
    return StreamingResponse(_gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.post("/exceptions-sync")
def trigger_exceptions_sync(
    user: dict = Depends(require_section(['warehouse', 'product_errors'], need_edit=True, need_sub_view={'product_errors': 'can_sub_view_product_errors_oos'})),
):
    """Sync ShipStation exceptions from Google Sheet to fill issue types V2 API can't fetch."""
    from services.shipstation_issues_service import sync_exceptions_from_sheet
    result = sync_exceptions_from_sheet()
    return result


def _get_enriched_marketing_context(skus: list[str]) -> str:
    """
    Fetch live Shopify product tags/status/price and local database metrics
    (traffic, sales velocity) for a list of SKUs.
    """
    if not skus:
        return "No marketing context available."

    # 1. Fetch live metadata from Shopify
    from services.shopify_service import get_shopify_product_details_by_skus
    shopify_info = {}
    try:
        shopify_info = get_shopify_product_details_by_skus(skus)
    except Exception as e:
        print(f"[AI Recommendation] Live Shopify lookup failed: {e}")

    # 2. Extract style numbers to query local DB for page views & sales velocity
    styles = []
    sku_to_style = {}
    for sku in skus:
        if not sku:
            continue
        style = sku.split("-")[0].strip()
        styles.append(style)
        sku_to_style[sku] = style

    db_metrics = {}
    if styles:
        from database import get_db
        placeholders = ",".join(["?"] * len(styles))
        query = f"""
            SELECT 
                pc.style_number, pc.page_views_90d, pc.conversion_rate,
                va.units_sold_30d, va.units_sold_7d
            FROM product_cache pc
            LEFT JOIN vendor_audit_data va ON pc.style_number = va.style
            WHERE pc.style_number IN ({placeholders})
        """
        try:
            with get_db() as conn:
                rows = conn.execute(query, styles).fetchall()
                for r in rows:
                    d = dict(r)
                    db_metrics[d["style_number"]] = d
        except Exception as e:
            print(f"[AI Recommendation] Database metrics lookup failed: {e}")

    # 3. Format context string per SKU
    lines = []
    for sku in skus:
        style = sku_to_style.get(sku)
        s_info = shopify_info.get(sku) or {}
        d_info = db_metrics.get(style) or {}

        # Merge Shopify and DB values
        title = s_info.get("title") or "Unknown Product"
        status = s_info.get("status") or "active"
        price = s_info.get("price")
        price_str = f"${price:.2f}" if price is not None else "Unknown price"

        raw_tags = s_info.get("tags") or []
        if isinstance(raw_tags, str):
            tags_list = [t.strip() for t in raw_tags.split(",") if t.strip()]
        else:
            tags_list = [str(t).strip() for t in raw_tags if str(t).strip()]

        m_tags = []
        for t in tags_list:
            if t.isdigit() or t.lower() in ("bb", "hitch"):
                continue
            m_tags.append(t)
        tags_str = ", ".join(m_tags[:8]) if m_tags else "None"

        views = f"{d_info['page_views_90d']} views (90d)" if d_info.get('page_views_90d') is not None else "Unknown views"
        sold_30d = f"{d_info['units_sold_30d']} sold (30d)" if d_info.get('units_sold_30d') is not None else ""
        sold_7d = f"{d_info['units_sold_7d']} sold (7d)" if d_info.get('units_sold_7d') is not None else ""
        velocity = ", ".join(filter(None, [sold_7d, sold_30d])) or "Unknown sales velocity"

        sku_line = (
            f"- SKU: {sku} | Title: {title} | Status: {status} | Price: {price_str} | "
            f"Traffic: {views} | Sales Velocity: {velocity} | Marketing Tags: [{tags_str}]"
        )
        lines.append(sku_line)

    return "\n".join(lines)


def _generate_issues_ai(data: dict) -> dict | None:
    """Generate AI recommendations per issue type."""
    try:
        from config import settings
        from openai import OpenAI
        if not settings.OPENAI_API_KEY:
            return None

        by_type  = {r["issue_type"]: r["count"] for r in data.get("by_type", [])}
        top_oos  = data.get("top_oos_skus", [])[:5]
        critical = data.get("critical_shipments", [])[:3]
        total    = data.get("total_issues", 0)
        oldest   = data.get("oldest_issue_days", 0)

        # Group issues into categories for the AI
        oos_count    = sum(v for k, v in by_type.items() if "Out of Stock" in k or "Inventory" in k)
        hold_count   = sum(v for k, v in by_type.items() if "On Hold" in k)
        pending_count = by_type.get("Pending Label Purchase", 0)
        no_move_count = by_type.get("Label Created but No Movement", 0)
        stalled_count = by_type.get("Shipment Stalled", 0) + by_type.get("Shipment Critical", 0)

        # Gather active SKUs to query marketing data
        skus_to_check = set()
        for r in top_oos:
            if r.get("sku"):
                skus_to_check.add(r["sku"])
        for r in critical:
            if r.get("sku"):
                skus_to_check.add(r["sku"])

        marketing_context = _get_enriched_marketing_context(list(skus_to_check))

        prompt = f"""You are a senior warehouse operations and marketing analyst for a fashion e-commerce company.
Given these ShipStation fulfillment issues and product marketing performance metrics, provide specific actionable recommendations per issue type.

For each issue type, you must provide:
1. "action" (Operational Recommendation): Focus ONLY on logistics, warehouse operations, and carriers. Explain concretely how the fulfillment team can physically solve this block (e.g., coordinate stock replenishment, contact carriers for pickup scans, submit customs paperwork, or verify physical credit cards).
2. "marketing_action" (Marketing Recommendation): Focus ONLY on commercial, advertising, and marketing actions. Explain concretely what the marketing team should do (e.g., pause paid social ads for out-of-stock styles, offer a $10 store credit / discount code to retain buyers of stalled packages, or pitch alternative active/in-stock styles to buyers on hold).

ISSUE SUMMARY ({total} total issues, oldest {oldest} days):
{chr(10).join(f"- {t}: {c} orders" for t, c in by_type.items())}

KEY PATTERNS:
- OOS/Inventory blocks: {oos_count} orders blocked due to out-of-stock items
- Orders on hold: {hold_count} (manual holds — vendor pickup, international, expedited)
- Pending labels: {pending_count} orders sitting without a label
- Label no movement: {no_move_count} parcels with labels not picked up by carrier
- Stalled/Critical: {stalled_count} shipments with tracking problems

TOP BLOCKED SKUs:
{chr(10).join(f"- {r['sku']}: {r['orders']} orders blocked — {r['diagnosis']}" for r in top_oos) if top_oos else "None"}

CRITICAL SHIPMENTS SAMPLE:
{chr(10).join(f"- Order {r['order_number']}: {r['diagnosis']}" for r in critical) if critical else "None"}

PRODUCT MARKETING PERFORMANCE & SALES VELOCITY:
{marketing_context}

Return JSON:
{{
  "recommendations": [
    {{
      "issue_type": "exact issue type name",
      "action": "specific operational action (logistics/warehouse/carrier focus)",
      "marketing_action": "specific marketing action (ads/discounts/promotions/retention focus)",
      "impact": "high|medium|low",
      "orders_affected": number
    }}
  ]
}}
IMPORTANT: You must return exactly one recommendation item in the "recommendations" list for EVERY single issue type listed in the ISSUE SUMMARY. Do not skip, combine, or merge any issue types. For example, if there are 9 issue types listed, you must return exactly 9 items in the "recommendations" array.
One recommendation per issue type. Be specific and actionable based on the product marketing data provided."""

        import requests as _requests
        import json as _json

        headers = {
            "Authorization": f"Bearer {settings.OPENAI_API_KEY}",
            "Content-Type": "application/json"
        }
        payload = {
            "model": "gpt-4o-mini",
            "messages": [{"role": "user", "content": prompt}],
            "response_format": {"type": "json_object"},
            "temperature": 0.3,
            "max_tokens": 2500
        }
        
        # 30 seconds timeout to be safe and prevent hanging
        resp = _requests.post(
            "https://api.openai.com/v1/chat/completions",
            headers=headers,
            json=payload,
            timeout=30.0
        )
        resp.raise_for_status()
        resp_data = resp.json()
        content = resp_data["choices"][0]["message"]["content"]
        return _json.loads(content or "{}")
    except Exception as e:
        import traceback
        traceback.print_exc()
        print(f"[AI Recommendation Error] {e}")
        return None
