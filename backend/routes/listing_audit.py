"""
Listing audit routes — trigger and retrieve AI-powered product audits.
"""
from __future__ import annotations

import json
from fastapi import APIRouter, Depends, HTTPException, Query, BackgroundTasks
from fastapi.responses import StreamingResponse, Response
from typing import Optional
from datetime import datetime

from auth import get_current_user, require_dashboard_feature, require_section
from database import get_db
from config import settings

router = APIRouter(prefix="/api/listing/audit", tags=["listing-audit"])

AUDIT_TYPES = [
    "inventory_sales", "sku_coverage", "price_anomalies", "tagging",
    "product_performance", "listing_quality",   # new audits
]


@router.get("/product-feed")
def get_product_feed_audit_rows(
    force_refresh: bool = Query(default=False),
    user: dict = Depends(require_section("products")),
):
    """Return the Product Feed Audit template and Viktor results from Google Sheets."""
    from services.product_feed_audit import get_product_feed_audit, get_product_feed_audit_run_state

    try:
        audit = get_product_feed_audit(force_refresh=force_refresh)
        audit["run"] = get_product_feed_audit_run_state(audit=audit)
        return audit
    except ValueError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Unable to load the Product Feed Audit sheet") from exc


@router.post("/product-feed/runs")
def start_product_feed_audit_run(
    background_tasks: BackgroundTasks,
    user: dict = Depends(require_dashboard_feature("products", "can_feature_products_product_feed_audit_run")),
):
    """Start Viktor with the fixed Product Feed Audit workflow; no prompt is accepted."""
    from services.product_feed_audit import (
        ProductFeedAuditConflict,
        run_product_feed_audit,
        start_product_feed_audit,
    )

    try:
        response = start_product_feed_audit(user)
        background_tasks.add_task(run_product_feed_audit, response["run"]["id"])
        return response
    except ProductFeedAuditConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@router.post("/product-feed/runs/{run_id}/terminate")
def terminate_product_feed_audit_run(
    run_id: int,
    user: dict = Depends(require_dashboard_feature("products", "can_feature_products_product_feed_audit_run")),
):
    """Stop the local worker and immediately reject any later Sheet writes."""
    from services.product_feed_audit import ProductFeedAuditConflict, terminate_product_feed_audit

    try:
        return terminate_product_feed_audit(run_id)
    except ProductFeedAuditConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.post("/run")
async def trigger_audit(
    audit_type: str = Query(..., description="inventory_sales | sku_coverage | price_anomalies | tagging | product_performance | listing_quality"),
    days: int = Query(default=30, ge=1, le=365),
    user: dict = Depends(require_section("products")),
):
    """Run a listing audit. Runs synchronously (fast — local compute + small AI call)."""
    if audit_type not in AUDIT_TYPES:
        raise HTTPException(status_code=400, detail=f"Unknown audit type. Must be one of: {AUDIT_TYPES}")

    from services.listing_audit import run_audit

    result = run_audit(audit_type, days)
    return result


@router.post("/vision/product")
async def trigger_vision_audit_product(
    style: str = Query(...),
    force_refresh: bool = Query(default=False),
    detail: str = Query(default="low"),
    user: dict = Depends(require_section("products")),
):
    """Runs an OpenAI Vision audit on the product's primary image and updates cache."""
    from services.ai_vision_audit import audit_product_images_vision
    result = audit_product_images_vision(style, force_refresh=force_refresh, detail=detail)
    if "error" in result:
        raise HTTPException(status_code=500, detail=result["error"])
    return result


@router.post("/vision/batch")
async def trigger_vision_audit_batch(
    background_tasks: BackgroundTasks,
    limit: int = Query(default=50, ge=1, le=200),
    vendor: Optional[str] = Query(default=None),
    force_refresh: bool = Query(default=False),
    detail: str = Query(default="low"),
    user: dict = Depends(require_section("products")),
):
    """Spawns a background task to run OpenAI Vision audits in batch."""
    from services.ai_vision_audit import run_batch_vision_audit
    
    background_tasks.add_task(
        run_batch_vision_audit,
        limit=limit,
        vendor=vendor,
        force_refresh=force_refresh,
        detail=detail
    )
    return {"status": "batch_scheduled", "limit": limit, "vendor": vendor}


@router.get("/results/{audit_type}")
def get_audit_results(
    audit_type: str,
    days: int = Query(default=30, ge=1, le=365),
    limit: int = Query(default=1, ge=1, le=50),
    user: dict = Depends(require_section("products")),
):
    """Get the latest audit results for a given type + window."""
    if audit_type not in AUDIT_TYPES:
        raise HTTPException(status_code=400, detail=f"Unknown audit type: {audit_type}")

    with get_db() as conn:
        rows = conn.execute(
            """SELECT id, audit_type, window_days, status, summary_json,
                      flagged_items, flagged_count, impact_metrics,
                      severity_breakdown, vendor_ranking, local_json,
                      ai_model, error, started_at, completed_at
               FROM listing_audit_results
               WHERE audit_type = ? AND window_days = ?
               ORDER BY started_at DESC
               LIMIT ?""",
            (audit_type, days, limit),
        ).fetchall()

    if audit_type == "listing_quality" and limit == 1:
        run_new = True
        latest_row = rows[0] if rows else None
        if latest_row and latest_row["status"] == "completed" and latest_row["completed_at"]:
            try:
                completed_time = datetime.strptime(latest_row["completed_at"], "%Y-%m-%d %H:%M:%S")
                time_diff = datetime.utcnow() - completed_time
                if time_diff.total_seconds() < 1200:
                    run_new = False
            except Exception:
                pass
        
        if latest_row and latest_row["status"] == "running":
            run_new = False

        if run_new:
            from services.listing_audit import run_audit
            try:
                run_audit("listing_quality", days, skip_ai=False)
            except Exception:
                pass
            
            with get_db() as conn:
                rows = conn.execute(
                    """SELECT id, audit_type, window_days, status, summary_json,
                              flagged_items, flagged_count, impact_metrics,
                              severity_breakdown, vendor_ranking, local_json,
                              ai_model, error, started_at, completed_at
                       FROM listing_audit_results
                       WHERE audit_type = ? AND window_days = ?
                       ORDER BY started_at DESC
                       LIMIT ?""",
                    (audit_type, days, limit),
                ).fetchall()

    results = []
    for r in rows:
        results.append({
            "id": r["id"],
            "audit_type": r["audit_type"],
            "window_days": r["window_days"],
            "status": r["status"],
            "summary": json.loads(r["summary_json"]) if r["summary_json"] else None,
            "flagged_items": json.loads(r["flagged_items"]) if r["flagged_items"] else None,
            "flagged_count": r["flagged_count"],
            "impact_metrics": json.loads(r["impact_metrics"]) if r["impact_metrics"] else None,
            "severity_breakdown": json.loads(r["severity_breakdown"]) if r["severity_breakdown"] else None,
            "vendor_ranking": json.loads(r["vendor_ranking"]) if r["vendor_ranking"] else None,
            "local": json.loads(r["local_json"]) if r["local_json"] else None,
            "ai_model": r["ai_model"],
            "error": r["error"],
            "started_at": r["started_at"],
            "completed_at": r["completed_at"],
        })

    return {"audit_type": audit_type, "window_days": days, "results": results}


def _ensure_audit_data(audit_type: str, days: int):
    """Derive local-only data for a type+window if it doesn't exist yet."""
    from services.listing_audit import AUDIT_FUNCTIONS, _store_result

    with get_db() as conn:
        exists = conn.execute(
            "SELECT 1 FROM listing_audit_results WHERE audit_type = ? AND window_days = ? AND status IN ('completed', 'running')",
            (audit_type, days),
        ).fetchone()
        if exists:
            return

    fn = AUDIT_FUNCTIONS.get(audit_type)
    if not fn:
        return
    try:
        result = fn(days, skip_ai=True)
        with get_db() as conn:
            _store_result(conn, result, ai_analysis={})
    except Exception:
        pass  # derivation failed — fallback will handle it


def _ensure_fresh_audit_data(audit_type: str, days: int, max_age_minutes: int = 240):
    """Re-run local audit only if data is missing or older than max_age_minutes."""
    from datetime import datetime, timedelta
    from services.listing_audit import AUDIT_FUNCTIONS, _store_result

    with get_db() as conn:
        row = conn.execute(
            """SELECT completed_at FROM listing_audit_results
               WHERE audit_type = ? AND window_days = ? AND status = 'completed'
               ORDER BY started_at DESC LIMIT 1""",
            (audit_type, days),
        ).fetchone()

        if row and row["completed_at"]:
            try:
                completed = datetime.fromisoformat(row["completed_at"])
                if datetime.now() - completed < timedelta(minutes=max_age_minutes):
                    return
            except Exception:
                pass

    fn = AUDIT_FUNCTIONS.get(audit_type)
    if not fn:
        return
    try:
        result = fn(days, skip_ai=True)
        with get_db() as conn:
            _store_result(conn, result, ai_analysis={})
    except Exception:
        pass


@router.get("/latest")
def get_all_latest(
    days: int = Query(default=30, ge=1, le=365),
    user: dict = Depends(require_section("products")),
):
    """Get the latest result per audit type. Derives on-demand if exact window is missing."""
    with get_db() as conn:
        results = {}
        for at in AUDIT_TYPES:
            rows = conn.execute(
                """SELECT id, audit_type, window_days, status, summary_json,
                          flagged_items, flagged_count, impact_metrics,
                          severity_breakdown, vendor_ranking, local_json,
                          ai_model, error, started_at, completed_at
                   FROM listing_audit_results
                   WHERE audit_type = ? AND window_days = ? AND status = 'completed'
                   ORDER BY started_at DESC LIMIT 5""",
                (at, days),
            ).fetchall()

            if not rows:
                _ensure_audit_data(at, days)
                rows = conn.execute(
                    """SELECT id, audit_type, window_days, status, summary_json,
                              flagged_items, flagged_count, impact_metrics,
                              severity_breakdown, vendor_ranking, local_json,
                              ai_model, error, started_at, completed_at
                       FROM listing_audit_results
                       WHERE audit_type = ? AND window_days = ? AND status = 'completed'
                       ORDER BY started_at DESC LIMIT 5""",
                    (at, days),
                ).fetchall()

            if not rows:
                rows = conn.execute(
                    """SELECT id, audit_type, window_days, status, summary_json,
                              flagged_items, flagged_count, impact_metrics,
                              severity_breakdown, vendor_ranking, local_json,
                              ai_model, error, started_at, completed_at
                       FROM listing_audit_results
                       WHERE audit_type = ? AND status = 'completed'
                       ORDER BY started_at DESC LIMIT 5""",
                    (at,),
                ).fetchall()

            # Prefer AI-populated rows over newer skip_ai rows
            rows = sorted(rows, key=lambda r: (0 if r["summary_json"] and r["summary_json"] != "{}" else 1, str(r["started_at"] or "")), reverse=True)

            def _row_to_dict(r):
                return {
                    "id": r["id"],
                    "status": r["status"],
                    "window_days": r["window_days"],
                    "summary": json.loads(r["summary_json"]) if r["summary_json"] else None,
                    "flagged_items": json.loads(r["flagged_items"]) if r["flagged_items"] else None,
                    "flagged_count": r["flagged_count"],
                    "impact_metrics": json.loads(r["impact_metrics"]) if r["impact_metrics"] else None,
                    "severity_breakdown": json.loads(r["severity_breakdown"]) if r["severity_breakdown"] else None,
                    "vendor_ranking": json.loads(r["vendor_ranking"]) if r["vendor_ranking"] else None,
                    "local": json.loads(r["local_json"]) if r["local_json"] else None,
                    "error": r["error"],
                    "started_at": r["started_at"],
                    "completed_at": r["completed_at"],
                }

            if rows:
                current = _row_to_dict(rows[0])
                # Only compute previous/history from same-window rows
                same_window_rows = [r for r in rows if r["window_days"] == current["window_days"]]
                previous = _row_to_dict(same_window_rows[1]) if len(same_window_rows) > 1 else None
                history = [
                    {"completed_at": r["completed_at"], "flagged_count": r["flagged_count"]}
                    for r in same_window_rows if r["completed_at"]
                ]
                results[at] = {
                    "current": current,
                    "previous": previous,
                    "history": history,
                    "source_window": current["window_days"],
                    "exact_match": current["window_days"] == days,
                }
            else:
                results[at] = None

    return {"days": days, "results": results, "requested_window": days}


# ── Audit Copilot ──────────────────────────────────────────


AUDIT_LABELS = {
    "inventory_sales": "Inventory vs Sales",
    "sku_coverage": "SKU Coverage",
    "price_anomalies": "Price Anomalies",
    "tagging": "Tagging & Categorization",
}


def _build_audit_context(days: int = 30) -> str:
    """Fetch all audit data for the given window and format it for the LLM."""
    with get_db() as conn:
        context_parts = []
        all_vendor_impacts: dict[str, float] = {}
        total_recoverable = 0.0

        for at in AUDIT_TYPES:
            row = conn.execute(
                """SELECT flagged_count, impact_metrics, severity_breakdown,
                          vendor_ranking, summary_json, flagged_items, started_at, completed_at
                   FROM listing_audit_results
                   WHERE audit_type = ? AND window_days = ? AND status = 'completed'
                   ORDER BY started_at DESC LIMIT 1""",
                (at, days),
            ).fetchone()
            if not row:
                continue

            label = AUDIT_LABELS.get(at, at)
            fc = row["flagged_count"] or 0
            imp = json.loads(row["impact_metrics"]) if row["impact_metrics"] else {}
            sev = json.loads(row["severity_breakdown"]) if row["severity_breakdown"] else {}
            vr = json.loads(row["vendor_ranking"]) if row["vendor_ranking"] else []
            sm = json.loads(row["summary_json"]) if row["summary_json"] else {}
            fi = json.loads(row["flagged_items"]) if row["flagged_items"] else []

            # Track vendor impact across all audits
            for v in vr:
                vid = v["vendor"]
                all_vendor_impacts[vid] = all_vendor_impacts.get(vid, 0) + (v.get("impact", 0) or 0)

            # Aggregate recoverable value
            if at == "inventory_sales":
                total_recoverable += imp.get("inventory_locked_value", 0) + imp.get("dead_stock_value", 0) + imp.get("high_return_losses", 0)
            elif at == "price_anomalies":
                total_recoverable += imp.get("revenue_at_risk", 0)
            elif at == "sku_coverage":
                total_recoverable += (imp.get("potential_lost_sales_units", 0) or 0) * 50
            elif at == "tagging":
                total_recoverable += imp.get("potential_revenue_recovery", 0)

            top_vendors = ", ".join(
                f"{v['vendor']} (${v.get('impact',0):,.0f} impact, {v['issue_count']} issues)" for v in vr[:5]
            ) if vr else "None"

            top_flags = []
            for item in fi[:8]:
                parts = []
                if item.get("vendor"):
                    parts.append(f"vendor={item['vendor']}")
                if item.get("style"):
                    parts.append(f"style={item['style']}")
                if item.get("status"):
                    parts.append(f"risk={item['status']}")
                inv = item.get("inventory")
                if inv is not None:
                    parts.append(f"inventory={inv}")
                sold = item.get("sold_30d")
                if sold is not None:
                    parts.append(f"sold_30d={sold}")
                ratio = item.get("ratio")
                if ratio is not None:
                    parts.append(f"ratio={ratio}")
                rr = item.get("return_rate")
                if rr is not None:
                    parts.append(f"return_rate={rr}")
                imp_val = item.get("estimated_impact") or item.get("impact")
                if imp_val is not None:
                    parts.append(f"impact=${imp_val:,.0f}")
                if item.get("missing_from"):
                    parts.append(f"missing_from={','.join(item['missing_from'])}")
                if item.get("prices"):
                    pstr = "; ".join(f"{k}=${v}" for k, v in item["prices"].items())
                    parts.append(f"prices={pstr}")
                if item.get("max_diff_pct"):
                    parts.append(f"price_diff={item['max_diff_pct']}%")
                if item.get("likely_data_error"):
                    parts.append("likely_data_error=true")
                top_flags.append(" | ".join(parts) if parts else str(item))

            block = f"""--- {label} ---
Issues: {fc}
Severity: critical={sev.get('critical',0)} high={sev.get('high',0)} medium={sev.get('medium',0)} low={sev.get('low',0)}
Impact: {json.dumps(imp)}
Top Vendors (by $ impact): {top_vendors}
Headline: {sm.get('headline','')}
Top Issues:
""" + "\n".join(f"  - {f}" for f in top_flags)

            if sm.get("recommendations"):
                block += "\nRecommendations:\n" + "\n".join(
                    f"  [{r.get('priority','')}] {r.get('action','')} → {r.get('expected_impact','')}"
                    for r in sm["recommendations"][:5]
                )

            context_parts.append(block)

        # Consolidated vendor impact summary
        if all_vendor_impacts:
            sorted_vendors = sorted(all_vendor_impacts.items(), key=lambda x: -x[1])
            vendor_summary = "\n".join(
                f"  {v}: ${i:,.0f}" for v, i in sorted_vendors[:10]
            )
            summary_block = f"""--- CONSOLIDATED SUMMARY ---
Total Recoverable Value Across All Audits: ${total_recoverable:,.0f}
Vendors Ranked by Total Revenue Impact:
{vendor_summary}"""
            context_parts.append(summary_block)

        return "\n\n".join(context_parts) if context_parts else "No audit data available."


@router.get("/dead-stock-products")
def get_dead_stock_products_route(
    days: int = Query(default=90, ge=1, le=365),
    store: str = Query(default="All"),
    vendor: Optional[str] = Query(default=None),
    search: Optional[str] = Query(default=None),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=30, ge=1, le=250),
    user: dict = Depends(require_section("products")),
):
    """Get the paginated dead stock products matching the days, store, and vendor criteria."""
    with get_db() as conn:
        # Build query
        query_parts = ["window_days = ?"]
        params = [days]
        
        if store != "All":
            query_parts.append("store_name = ?")
            params.append(store)
            
        if vendor:
            query_parts.append("brand_vendor = ?")
            params.append(vendor)
            
        if search:
            query_parts.append("(style LIKE ? OR title LIKE ? OR brand_vendor LIKE ?)")
            params.append(f"%{search}%")
            params.append(f"%{search}%")
            params.append(f"%{search}%")
            
        where_clause = "WHERE " + " AND ".join(query_parts)
        
        # Count total
        count_sql = f"SELECT COUNT(*) FROM dead_stock_products {where_clause}"
        total = conn.execute(count_sql, params).fetchone()[0]
        
        # Retrieve paginated items
        sql = f"""
            SELECT store_name, brand_vendor, style, title, inventory, age_days, created_at
            FROM dead_stock_products 
            {where_clause} 
            ORDER BY inventory DESC, age_days DESC
            LIMIT ? OFFSET ?
        """
        offset = (page - 1) * limit
        params_with_limit = params + [limit, offset]
        
        rows = conn.execute(sql, params_with_limit).fetchall()
        
        items = []
        for r in rows:
            items.append({
                "store_name": r["store_name"],
                "brand_vendor": r["brand_vendor"],
                "style": r["style"],
                "title": r["title"],
                "inventory": r["inventory"],
                "age_days": r["age_days"],
                "created_at": r["created_at"]
            })
            
        return {
            "total": total,
            "page": page,
            "limit": limit,
            "items": items
        }


@router.get("/dead-stock-vendors")
def get_dead_stock_vendors_route(
    days: int = Query(default=90, ge=1, le=365),
    store: str = Query(default="All"),
    user: dict = Depends(require_section("products")),
):
    """Get the unique vendors list with dead stock products."""
    with get_db() as conn:
        query_parts = ["window_days = ?"]
        params = [days]
        
        if store != "All":
            query_parts.append("store_name = ?")
            params.append(store)
            
        where_clause = "WHERE " + " AND ".join(query_parts)
        sql = f"""
            SELECT DISTINCT brand_vendor 
            FROM dead_stock_products 
            {where_clause} 
            ORDER BY brand_vendor ASC
        """
        rows = conn.execute(sql, params).fetchall()
        return [r["brand_vendor"] for r in rows if r["brand_vendor"]]


@router.post("/ask")
async def ask_audit_copilot(
    question: str = Query(..., description="User question about audit data"),
    days: int = Query(default=30, ge=1, le=365),
    user: dict = Depends(require_section("products")),
):
    """Ask a question about listing audit data. Always uses 30d data by default."""
    from services.listing_audit import _get_openai

    for at in AUDIT_TYPES:
        _ensure_fresh_audit_data(at, days, max_age_minutes=240)
    context = _build_audit_context(days)

    system_prompt = """You are a listing audit AI assistant for a fashion ecommerce business.
You help buyers and merchandisers understand their product listing health.

RULES:
- Answer ONLY from the audit data provided below. Do not invent data.
- Be specific: name vendors, products, numbers, and dollar amounts.
- ALWAYS prioritize recommendations and comparisons by estimated business impact ($), never by issue count alone.
- When comparing vendors, use the 'impact' field from vendor_ranking data (dollar amount), not issue count.
- To attribute dollar impact to a specific vendor, ONLY use that vendor's 'impact' value from vendor_ranking. Do NOT assign global audit metrics (e.g. total dead_stock_value) to any single vendor.
- If vendor-level impact data is not available for a specific metric, state that the metric is tracked globally rather than attributing it to a specific vendor.
- For "revenue recovery" or "how much can I recover" questions, aggregate ALL recoverable opportunities across audit types and present them as a total.
- Recommendations must be sorted by impact (highest first).
- Keep answers concise. Business users scan — use bold for key numbers, bullet points for lists, and tables where appropriate.

IMPACT ATTRIBUTION — Show your work:
- When mentioning a vendor's impact, ALWAYS show the breakdown of what makes up that number (e.g. "Inventory locked: $127K, Dead stock: $312K, Returns: $82"). Every dollar figure must be traceable to the data.
- Use the "Top Issues" per audit section — it contains per-product fields like inventory, sold_30d, ratio, risk, and impact that you can cite.
- If the data shows a vendor's impact aggregated from multiple categories, list each category and its dollar amount.

PRODUCT-LEVEL EXPLANATIONS:
- When listing flagged products, include: inventory count, units sold, risk type, and estimated impact in a single line, e.g.:
  "MQ2072 | inventory=354 | sold=1 | ratio=354 | risk=overstocked | impact=$35,400"
- If the data is available, add a brief recommendation per product (clearance, reprice, restock, add tags, etc.)

SOURCE CITATIONS:
- Every number you state must be prefixed or followed by its source from the data, e.g.:
  "Based on: 20 overstocked styles, 846 dead stock units"
  "From inventory_sales audit: 31 flagged items, $2.5M total impact"
- If you can't trace a number back to a specific data field, say "estimated" or "approximate".

DATA QUALITY:
- The "CONSOLIDATED SUMMARY" section at the end shows vendors ranked by total impact across all audits — this is the authoritative source for "which vendor costs the most."
- The "Top Vendors (by $ impact)" line per audit section shows vendor-specific attribution WITHIN that audit type.
- If a vendor is listed without an impact value, their vendor-level impact was not available. Do not guess.
- Global metrics like total dead_stock_value are NOT vendor-attributed unless vendor_ranking shows that vendor's impact.

RESPONSE FORMAT — always respond in this exact JSON structure:
{
  "answer": "Your detailed markdown answer. Use **bold** for emphasis, bullet points for lists.",
  "chart": {
    "type": "horizontal_bar" | "bar" | "line" | "pie" | null,
    "title": "Chart title",
    "labels": ["Label1", "Label2", ...],
    "values": [10, 20, ...],
    "colors": ["#hex", "#hex", ...]
  },
  "suggestions": ["Follow-up question 1", "Follow-up question 2", "Follow-up question 3"]
}

Include a chart ONLY if a visualization would help the answer (e.g. comparing vendors by revenue impact, showing distribution).
For vendor comparisons, ALWAYS use revenue impact ($) as chart values — never issue counts.
Use "pie" for showing proportional distribution (e.g. severity breakdown, market share). Use "horizontal_bar" for ranking comparisons.
Set chart to null if no chart is needed.
Always include 3 follow-up suggestions that are business-impact-driven."""

    user_prompt = f"""AUDIT DATA ({days}-day window):
{context}

USER QUESTION:
{question}

Respond in JSON with answer, chart (or null), and suggestions."""

    try:
        client = _get_openai()
        resp = client.chat.completions.create(
            model=settings.OPENAI_MODEL,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            temperature=0.3,
            response_format={"type": "json_object"},
            max_tokens=1200,
        )
        raw = resp.choices[0].message.content or "{}"
        data = json.loads(raw)
    except Exception as e:
        return {"answer": f"Sorry, I couldn't process that: {e}", "chart": None, "suggestions": [], "sources": []}

    return {
        "answer": data.get("answer", ""),
        "chart": data.get("chart"),
        "suggestions": data.get("suggestions", []),
        "sources": AUDIT_TYPES,
    }


# ── Data sync status ─────────────────────────────────────────

@router.get("/sync-status")
def get_sync_status(
    user: dict = Depends(require_section("products")),
):
    """Return last-synced timestamps for all data sources used by product/listing audits."""
    with get_db() as conn:
        # Last refund sync (from shopify_refunds.synced_at)
        r_refund = conn.execute(
            "SELECT MAX(synced_at) last FROM shopify_refunds"
        ).fetchone()

        # Last vendor audit sync (from sync_log)
        r_vendor = conn.execute(
            "SELECT MAX(completed_at) last FROM sync_log "
            "WHERE sync_type = 'vendor_audit_full' AND status = 'completed'"
        ).fetchone()

        # image_count coverage
        img_count = conn.execute(
            "SELECT COUNT(*) c FROM vendor_audit_data WHERE image_count > 0"
        ).fetchone()["c"]
        total = conn.execute(
            "SELECT COUNT(*) c FROM vendor_audit_data"
        ).fetchone()["c"]

        # product_id coverage on refunds
        pid_count = conn.execute(
            "SELECT COUNT(*) c FROM shopify_refunds WHERE product_id IS NOT NULL AND product_id != ''"
        ).fetchone()["c"]
        refund_total = conn.execute(
            "SELECT COUNT(*) c FROM shopify_refunds"
        ).fetchone()["c"]

        # revenue_actual coverage
        rev_count = conn.execute(
            "SELECT COUNT(*) c FROM vendor_audit_data WHERE revenue_actual_30d > 0"
        ).fetchone()["c"]

        # reviews coverage
        reviews_count = conn.execute(
            "SELECT COUNT(*) c FROM vendor_audit_data WHERE reviews_count > 0"
        ).fetchone()["c"]

    return {
        "refund_sync": {
            "last_synced": r_refund["last"],
            "total_rows": refund_total,
            "with_product_id": pid_count,
            "product_id_pct": round(pid_count / max(refund_total, 1) * 100, 1),
            "note": "Run CS Audit → Sync Shopify to refresh" if pid_count == 0 else None,
        },
        "vendor_audit_sync": {
            "last_synced": r_vendor["last"],
            "image_count_populated": img_count,
            "image_count_pct": round(img_count / max(total, 1) * 100, 1),
            "note": "Run Listing → Sync Shopify to populate image_count" if img_count == 0 else None,
        },
        "order_revenue": {
            "products_with_actual_revenue": rev_count,
            "revenue_pct": round(rev_count / max(total, 1) * 100, 1),
        },
        "reviews": {
            "products_with_reviews": reviews_count,
            "reviews_pct": round(reviews_count / max(total, 1) * 100, 1),
        },
    }


# ── Executive Report ────────────────────────────────────────


@router.post("/report")
async def generate_executive_report(
    days: int = Query(default=30, ge=1, le=365),
    user: dict = Depends(require_section("products")),
):
    """Generate an executive summary report across all audit types."""
    from services.listing_audit import _get_openai

    context = _build_audit_context(days)

    system_prompt = """You are an executive reporting AI for a fashion ecommerce business.
Generate a concise executive summary from the audit data below.
Business owners scan — keep it punchy, impact-driven, and action-oriented.

Respond in JSON with this exact structure:
{
  "headline": "One-line summary of overall business health (e.g. '$2.5M inventory risk requires immediate action')",
  "total_revenue_impact": 2500000,
  "largest_risk": { "name": "e.g. May Queen Inventory Overstock", "impact": 439000, "detail": "Brief explanation of the risk" },
  "largest_opportunity": { "name": "e.g. Inventory Reduction via Clearance", "impact": 130000, "detail": "Brief explanation of the opportunity" },
  "health_score": 72,
  "top_actions": [
    { "action": "Clear action description (e.g. 'Launch May Queen clearance campaign')", "impact": "$130K", "priority": "high" }
  ],
  "expected_recovery": { "min": 45000, "max": 60000, "detail": "How recovery is achievable (e.g. 'Clear dead stock at 40% discount, correct pricing errors, improve tagging')" },
  "audit_summaries": [
    { "name": "Inventory vs Sales", "issues": 31, "impact": 2499700, "status": "critical" }
  ]
}

Rules:
- START with the executive summary. Put the total estimated business impact at the top.
- Derive health_score from severity ratios: critical issues lower the score
- top_actions sorted by impact descending, max 3 — be specific (name vendors and concrete actions)
- expected_recovery should be realistic based on the data — state both min and max
- For audit_summaries, use the actual flagged_count and impact_metrics from each audit
- Be specific — name vendors, products, and dollar amounts
- The headline should mention the total revenue impact to grab attention immediately"""

    user_prompt = f"""AUDIT DATA ({days}-day window):
{context}

Generate an executive summary report based on this data."""

    try:
        client = _get_openai()
        resp = client.chat.completions.create(
            model=settings.OPENAI_MODEL,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            temperature=0.3,
            response_format={"type": "json_object"},
            max_tokens=1500,
        )
        raw = resp.choices[0].message.content or "{}"
        data = json.loads(raw)
    except Exception as e:
        return {"error": str(e)}

    return data


@router.get("/report/pdf")
async def download_audit_report_pdf(
    days: int = Query(default=30, ge=1, le=365),
    user: dict = Depends(require_section("products")),
):
    """Download a PDF audit report with charts and AI recommendations."""
    from services.report_generator import generate_report

    pdf_bytes = bytes(generate_report(days))
    filename = f"audit_report_{days}d_{datetime.now().strftime('%Y%m%d')}.pdf"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


# ── Product enrichment endpoints ─────────────────────────────────────────────

@router.post("/enrich/metafields")
async def trigger_metafields_sync(
    max_products: int = Query(default=5000, ge=1, le=50000),
    force: bool = Query(default=False),
    user: dict = Depends(require_section("products")),
):
    """
    Sync Yotpo reviews count/avg + Google product type from Shopify metafields.
    Incremental by default — only processes products with reviews_count=0.
    Set force=true to re-sync all.
    """
    import asyncio
    from services.product_enrichment_service import sync_metafields

    loop = asyncio.get_event_loop()
    result = await loop.run_in_executor(None, lambda: sync_metafields(max_products=max_products, force=force))
    return result


@router.post("/enrich/order-revenue")
async def trigger_order_revenue_sync(
    lookback_days: int = Query(default=90, ge=7, le=365),
    user: dict = Depends(require_section("products")),
):
    """
    Sync actual per-product revenue from Shopify orders (with discounts applied).
    Writes revenue_actual_30d, revenue_actual_90d, orders_count_30d.
    """
    import asyncio
    from services.product_enrichment_service import sync_order_revenue

    loop = asyncio.get_event_loop()
    result = await loop.run_in_executor(None, lambda: sync_order_revenue(lookback_days=lookback_days))
    return result


@router.get("/enrich/status")
def get_enrichment_status(
    user: dict = Depends(require_section("products")),
):
    """Current enrichment coverage stats."""
    with get_db() as conn:
        total = conn.execute("SELECT COUNT(*) FROM vendor_audit_data").fetchone()[0]
        def pct(q): return round(conn.execute(q).fetchone()[0] / max(total, 1) * 100, 1)
        return {
            "total_products": total,
            "reviews_count_populated": {
                "count": conn.execute("SELECT COUNT(*) FROM vendor_audit_data WHERE reviews_count > 0").fetchone()[0],
                "pct": pct("SELECT COUNT(*) FROM vendor_audit_data WHERE reviews_count > 0"),
            },
            "google_product_type_populated": {
                "count": conn.execute("SELECT COUNT(*) FROM vendor_audit_data WHERE google_product_type IS NOT NULL").fetchone()[0],
                "pct": pct("SELECT COUNT(*) FROM vendor_audit_data WHERE google_product_type IS NOT NULL"),
            },
            "revenue_actual_30d_populated": {
                "count": conn.execute("SELECT COUNT(*) FROM vendor_audit_data WHERE revenue_actual_30d > 0").fetchone()[0],
                "pct": pct("SELECT COUNT(*) FROM vendor_audit_data WHERE revenue_actual_30d > 0"),
            },
            "image_count_populated": {
                "count": conn.execute("SELECT COUNT(*) FROM vendor_audit_data WHERE image_count > 0").fetchone()[0],
                "pct": pct("SELECT COUNT(*) FROM vendor_audit_data WHERE image_count > 0"),
            },
            "variant_count_populated": {
                "count": conn.execute("SELECT COUNT(*) FROM vendor_audit_data WHERE variant_count > 0").fetchone()[0],
                "pct": pct("SELECT COUNT(*) FROM vendor_audit_data WHERE variant_count > 0"),
            },
            "pageviews_90d_populated": {
                "count": conn.execute("SELECT COUNT(*) FROM vendor_audit_data WHERE pageviews_90d > 0").fetchone()[0],
                "pct": pct("SELECT COUNT(*) FROM vendor_audit_data WHERE pageviews_90d > 0"),
            },
        }


@router.get("/listing-quality/csv")
def download_listing_quality_csv(
    vendor: Optional[str] = Query(default=None),
    issue_type: Optional[str] = Query(default=None),
    user: dict = Depends(require_section("products")),
):
    """Export all flagged listing quality items as CSV with an Overview summary at the top."""
    import csv, io, re

    # Load the latest listing_quality audit result
    with get_db() as conn:
        row = conn.execute(
            """SELECT flagged_items, impact_metrics FROM listing_audit_results
               WHERE audit_type = 'listing_quality' AND status = 'completed'
               ORDER BY completed_at DESC LIMIT 1"""
        ).fetchone()

    if not row or not row["flagged_items"]:
        return Response(content="No audit data available.", media_type="text/plain", status_code=404)

    flagged = json.loads(row["flagged_items"])
    impact_metrics = json.loads(row["impact_metrics"]) if row["impact_metrics"] else {}

    # Filter to copy/meta/duplicate issues only
    def get_copy_issues(f):
        all_issues = f.get("issues") or []
        copy_issues = [iss for iss in all_issues if "description" in iss.lower() or "meta" in iss.lower() or "duplicate" in iss.lower()]
        if f.get("issue") == "no_description" and not copy_issues:
            copy_issues = ["Product description is missing"]
        return copy_issues

    items = []
    for f in flagged:
        copy_issues = get_copy_issues(f)
        if not copy_issues:
            continue
        # Vendor filter
        if vendor and vendor != "all" and f.get("vendor") != vendor:
            continue
        # Issue type filter
        if issue_type and issue_type != "all":
            issues_text = " ".join(copy_issues).lower()
            main_issue = (f.get("issue") or "").lower()
            match = False
            if issue_type == "missing_desc":
                match = not f.get("description") or "thin" in issues_text or main_issue == "no_description"
            elif issue_type == "missing_meta":
                match = not f.get("meta_description") or "missing for search engine" in issues_text
            elif issue_type == "meta_length":
                match = "too long" in issues_text or "too short" in issues_text
            elif issue_type == "copy_paste":
                match = "copy-pasted" in issues_text
            elif issue_type == "missing_features":
                match = "key features" in issues_text
            elif issue_type == "missing_colors":
                match = "available colors" in issues_text or "available colours" in issues_text
            elif issue_type == "missing_occasions":
                match = "occasion name" in issues_text
            elif issue_type == "missing_details":
                match = "specification table" in issues_text or "key details" in issues_text
            elif issue_type == "missing_care":
                match = "care & handling" in issues_text or "care and handling" in issues_text
            elif issue_type == "typos":
                match = "typos" in issues_text
            elif issue_type == "duplicate_style":
                match = "duplicate style" in issues_text
            if not match:
                continue
        items.append((f, copy_issues))

    # Build CSV
    output = io.StringIO()
    writer = csv.writer(output, quoting=csv.QUOTE_ALL)
    
    # 1. Overview Section
    writer.writerow(["Listing Quality Audit - Executive Overview", "", ""])
    writer.writerow([])
    writer.writerow(["Listing Audit Summary", "", ""])
    writer.writerow(["Total Audited Products (Since 2023)", impact_metrics.get("total_products_audited", 0), ""])
    writer.writerow(["Average Listing Quality Score", f"{impact_metrics.get('avg_listing_score', 0.0)}/100", ""])
    writer.writerow(["Flagged Quality Gaps Count", impact_metrics.get("copy_flagged_count", 0), ""])
    writer.writerow(["Total Duplicate Styles", impact_metrics.get("duplicate_products_count", 0), ""])
    writer.writerow([])
    writer.writerow(["Draft Product Summary", "", ""])
    writer.writerow(["Total Draft Products (Overall)", impact_metrics.get("total_draft_count", 0), ""])
    writer.writerow(["Draft Products Created Since 2023", impact_metrics.get("draft_count_since_2023", 0), ""])
    writer.writerow(["Top Vendor with Drafts", f"{impact_metrics.get('most_draft_vendor', 'None')} ({impact_metrics.get('most_draft_vendor_count', 0)} drafts)", ""])
    writer.writerow([])
    writer.writerow(["Quality Copy & Meta Issue Counts", "", ""])
    writer.writerow(["Missing Product Descriptions", impact_metrics.get("no_description_count", 0), ""])
    writer.writerow(["Thin Descriptions (<50 words)", impact_metrics.get("thin_description_count", 0), ""])
    writer.writerow(["Missing Meta Descriptions", impact_metrics.get("missing_meta_description_count", 0), ""])
    writer.writerow(["Lazy Copy-Paste Meta Descriptions", impact_metrics.get("lazy_copy_paste_count", 0), ""])
    writer.writerow(["Meta Description Length Issues", (impact_metrics.get("meta_too_long_count", 0) + impact_metrics.get("meta_too_short_count", 0)), ""])
    writer.writerow([])
    
    # 2. Detailed Flagged Listings Section
    writer.writerow(["Detailed Flagged Listings", "", ""])
    writer.writerow(["Style", "Vendor", "AI Audit Issues"])

    for f, copy_issues in items:
        writer.writerow([
            f.get("style", ""),
            f.get("vendor", ""),
            " | ".join(copy_issues),
        ])

    csv_content = output.getvalue()
    filename = f"listing_audit_{datetime.now().strftime('%Y%m%d_%H%M')}.csv"
    return Response(
        content=csv_content.encode("utf-8-sig"),  # utf-8-sig for Excel BOM
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/listing-quality/excel")
def download_listing_quality_excel(
    vendor: Optional[str] = Query(default=None),
    user: dict = Depends(require_section("products")),
):
    """Export flagged listing quality items as an Excel workbook with separate sheets for each issue type."""
    import openpyxl
    from openpyxl.styles import Font, Alignment, PatternFill
    from openpyxl.utils import get_column_letter
    import io

    # Load the latest listing_quality audit result
    with get_db() as conn:
        row = conn.execute(
            """SELECT flagged_items, local_json, impact_metrics FROM listing_audit_results
               WHERE audit_type = 'listing_quality' AND status = 'completed'
               ORDER BY completed_at DESC LIMIT 1"""
        ).fetchone()

    if not row or not row["flagged_items"]:
        return Response(content="No audit data available.", media_type="text/plain", status_code=404)

    flagged = json.loads(row["flagged_items"])
    local_data = json.loads(row["local_json"]) if row["local_json"] else {}
    impact_metrics = json.loads(row["impact_metrics"]) if row["impact_metrics"] else {}
    
    duplicates = local_data.get("duplicates") or []
    drafts = local_data.get("drafts") or []

    # Filter to copy/meta/duplicate issues only
    def get_copy_issues(f):
        all_issues = f.get("issues") or []
        copy_issues = [iss for iss in all_issues if "description" in iss.lower() or "meta" in iss.lower() or "duplicate" in iss.lower()]
        if f.get("issue") == "no_description" and not copy_issues:
            copy_issues = ["Product description is missing"]
        return copy_issues

    items = []
    for f in flagged:
        copy_issues = get_copy_issues(f)
        if not copy_issues:
            continue
        if vendor and vendor != "all" and f.get("vendor") != vendor:
            continue
        items.append((f, copy_issues))

    wb = openpyxl.Workbook()
    # Remove default sheet
    default_sheet = wb.active
    wb.remove(default_sheet)

    # ── 1. Create Overview Sheet (Active sheet) ──
    ws_overview = wb.create_sheet(title="Overview")
    ws_overview.views.sheetView[0].showGridLines = True

    # Styling helpers
    title_font = Font(name="Calibri", size=16, bold=True, color="1E3A5F")
    section_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    label_font = Font(name="Calibri", size=11, bold=True)
    value_font = Font(name="Calibri", size=11)
    
    section_fill = PatternFill(start_color="1E3A5F", end_color="1E3A5F", fill_type="solid")
    zebra_fill = PatternFill(start_color="F2F5F8", end_color="F2F5F8", fill_type="solid")
    align_center = Alignment(horizontal="center", vertical="center")
    align_left = Alignment(horizontal="left", vertical="center")
    
    # Title
    ws_overview.cell(row=1, column=1, value="Listing Quality Audit - Executive Overview").font = title_font
    ws_overview.row_dimensions[1].height = 30
    
    # Section Table: Listing Audit Summary
    ws_overview.cell(row=3, column=1, value="Listing Audit Summary").font = section_font
    ws_overview.cell(row=3, column=1).fill = section_fill
    ws_overview.merge_cells(start_row=3, start_column=1, end_row=3, end_column=2)
    ws_overview.row_dimensions[3].height = 20
    
    audit_summary_data = [
        ("Total Audited Products (Since 2023)", impact_metrics.get("total_products_audited", 0)),
        ("Average Listing Quality Score", f"{impact_metrics.get('avg_listing_score', 0.0)}/100"),
        ("Flagged Copy Gaps Count", impact_metrics.get("copy_flagged_count", 0)),
        ("Total Duplicate Styles", impact_metrics.get("duplicate_products_count", 0))
    ]
    
    r_idx = 4
    for label, val in audit_summary_data:
        ws_overview.cell(row=r_idx, column=1, value=label).font = label_font
        ws_overview.cell(row=r_idx, column=2, value=val).font = value_font
        ws_overview.cell(row=r_idx, column=2).alignment = align_center
        if r_idx % 2 == 0:
            ws_overview.cell(row=r_idx, column=1).fill = zebra_fill
            ws_overview.cell(row=r_idx, column=2).fill = zebra_fill
        r_idx += 1
        
    # Section Table: Draft Products Summary
    r_idx += 1
    ws_overview.cell(row=r_idx, column=1, value="Draft Product Summary").font = section_font
    ws_overview.cell(row=r_idx, column=1).fill = section_fill
    ws_overview.merge_cells(start_row=r_idx, start_column=1, end_row=r_idx, end_column=2)
    ws_overview.row_dimensions[r_idx].height = 20
    r_idx += 1
    
    draft_summary_data = [
        ("Total Draft Products (Overall)", impact_metrics.get("total_draft_count", 0)),
        ("Draft Products Created Since 2023", impact_metrics.get("draft_count_since_2023", 0)),
        ("Top Vendor with Drafts", f"{impact_metrics.get('most_draft_vendor', 'None')} ({impact_metrics.get('most_draft_vendor_count', 0)} drafts)")
    ]
    
    for label, val in draft_summary_data:
        ws_overview.cell(row=r_idx, column=1, value=label).font = label_font
        ws_overview.cell(row=r_idx, column=2, value=val).font = value_font
        ws_overview.cell(row=r_idx, column=2).alignment = align_center
        if r_idx % 2 == 0:
            ws_overview.cell(row=r_idx, column=1).fill = zebra_fill
            ws_overview.cell(row=r_idx, column=2).fill = zebra_fill
        r_idx += 1
        
    # Section Table: Quality Issue Counts (Since 2023)
    r_idx += 1
    ws_overview.cell(row=r_idx, column=1, value="Quality Copy & Meta Issue Counts").font = section_font
    ws_overview.cell(row=r_idx, column=1).fill = section_fill
    ws_overview.merge_cells(start_row=r_idx, start_column=1, end_row=r_idx, end_column=2)
    ws_overview.row_dimensions[r_idx].height = 20
    r_idx += 1
    
    issues_summary_data = [
        ("Missing Product Descriptions", impact_metrics.get("no_description_count", 0)),
        ("Thin Descriptions (<50 words)", impact_metrics.get("thin_description_count", 0)),
        ("Missing Meta Descriptions", impact_metrics.get("missing_meta_description_count", 0)),
        ("Lazy Copy-Paste Meta Descriptions", impact_metrics.get("lazy_copy_paste_count", 0)),
        ("Meta Description Length Issues", (impact_metrics.get("meta_too_long_count", 0) + impact_metrics.get("meta_too_short_count", 0))),
    ]
    
    for label, val in issues_summary_data:
        ws_overview.cell(row=r_idx, column=1, value=label).font = label_font
        ws_overview.cell(row=r_idx, column=2, value=val).font = value_font
        ws_overview.cell(row=r_idx, column=2).alignment = align_center
        if r_idx % 2 == 0:
            ws_overview.cell(row=r_idx, column=1).fill = zebra_fill
            ws_overview.cell(row=r_idx, column=2).fill = zebra_fill
        r_idx += 1
        
    ws_overview.column_dimensions["A"].width = 40
    ws_overview.column_dimensions["B"].width = 25

    # ── 2. Create Duplicate Products Sheet ──
    ws_dups = wb.create_sheet(title="Duplicate Products")
    ws_dups.views.sheetView[0].showGridLines = True
    
    header_fill = PatternFill(start_color="1E3A5F", end_color="1E3A5F", fill_type="solid")
    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    data_font = Font(name="Calibri", size=11)
    
    ws_dups.append(["Style", "Vendor", "Title", "Duplicate Product IDs", "Titles / Statuses"])
    for col_idx in range(1, 6):
        cell = ws_dups.cell(row=1, column=col_idx)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = align_center if col_idx != 3 and col_idx != 5 else align_left
        
    r_count = 1
    for item in duplicates:
        r_count += 1
        prods = item.get("products") or []
        pids_str = ", ".join(str(p["product_id"]) for p in prods)
        titles_str = " | ".join(f"{p['title']} ({p['status']})" for p in prods)
        
        ws_dups.append([
            item.get("style", ""),
            item.get("vendor", ""),
            item.get("title", ""),
            pids_str,
            titles_str
        ])
        for col_idx in range(1, 6):
            c = ws_dups.cell(row=r_count, column=col_idx)
            c.font = data_font
            c.alignment = align_center if col_idx in (1, 4) else align_left

    for col in ws_dups.columns:
        max_len = 0
        col_letter = get_column_letter(col[0].column)
        for cell in col:
            val = str(cell.value or "")
            if len(val) > max_len:
                max_len = len(val)
        ws_dups.column_dimensions[col_letter].width = min(max(max_len + 3, 12), 50)

    # ── 3. Create Draft Products Sheet ──
    ws_drafts = wb.create_sheet(title="Draft Products")
    ws_drafts.views.sheetView[0].showGridLines = True
    
    ws_drafts.append(["Style", "Vendor", "Title", "Created At"])
    for col_idx in range(1, 5):
        cell = ws_drafts.cell(row=1, column=col_idx)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = align_center if col_idx in (1, 4) else align_left
        
    r_count = 1
    for item in drafts:
        r_count += 1
        ws_drafts.append([
            item.get("style", ""),
            item.get("vendor", ""),
            item.get("title", ""),
            item.get("created_at", "")
        ])
        for col_idx in range(1, 5):
            c = ws_drafts.cell(row=r_count, column=col_idx)
            c.font = data_font
            c.alignment = align_center if col_idx in (1, 4) else align_left

    for col in ws_drafts.columns:
        max_len = 0
        col_letter = get_column_letter(col[0].column)
        for cell in col:
            val = str(cell.value or "")
            if len(val) > max_len:
                max_len = len(val)
        ws_drafts.column_dimensions[col_letter].width = min(max(max_len + 3, 12), 50)

    sheet_configs = [
        ("Missing Description", "missing_desc"),
        ("Missing Meta", "missing_meta"),
        ("Meta Length", "meta_length"),
        ("Copy-Pasted Meta", "copy_paste"),
        ("Missing Key Features", "missing_features"),
        ("Missing Occasions", "missing_occasions"),
        ("Missing Details", "missing_details"),
        ("Missing Colors", "missing_colors"),
        ("Missing Care & Handling", "missing_care"),
        ("Typos", "typos"),
    ]

    header_fill = PatternFill(start_color="1E3A5F", end_color="1E3A5F", fill_type="solid")
    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    data_font = Font(name="Calibri", size=11)
    align_center = Alignment(horizontal="center", vertical="center")
    align_left = Alignment(horizontal="left", vertical="center")

    def matches_issue_type(f, copy_issues, issue_type):
        issues_text = " ".join(copy_issues).lower()
        main_issue = (f.get("issue") or "").lower()
        if issue_type == "missing_desc":
            return not f.get("description") or "thin" in issues_text or main_issue == "no_description"
        elif issue_type == "missing_meta":
            return not f.get("meta_description") or "missing for search engine" in issues_text
        elif issue_type == "meta_length":
            return "too long" in issues_text or "too short" in issues_text
        elif issue_type == "copy_paste":
            return "copy-pasted" in issues_text
        elif issue_type == "missing_features":
            return "key features" in issues_text
        elif issue_type == "missing_occasions":
            return "occasion" in issues_text
        elif issue_type == "missing_details":
            return "specification table" in issues_text or "key details" in issues_text
        elif issue_type == "missing_colors":
            return "colors" in issues_text or "colours" in issues_text
        elif issue_type == "missing_care":
            return "care & handling" in issues_text or "care and handling" in issues_text
        elif issue_type == "typos":
            return "typos" in issues_text
        return False

    for sheet_title, issue_type in sheet_configs:
        sheet_items = [(f, copy_issues) for f, copy_issues in items if matches_issue_type(f, copy_issues, issue_type)]
        
        # Create sheet
        ws = wb.create_sheet(title=sheet_title)
        ws.views.sheetView[0].showGridLines = True

        # Headers
        headers = ["Style", "Vendor", "AI Audit Issues"]
        ws.append(headers)

        for col_idx in range(1, 4):
            cell = ws.cell(row=1, column=col_idx)
            cell.fill = header_fill
            cell.font = header_font
            cell.alignment = align_center if col_idx != 3 else align_left

        row_count = 1
        for f, copy_issues in sheet_items:
            row_count += 1
            ws.append([
                f.get("style", ""),
                f.get("vendor", ""),
                " | ".join(copy_issues)
            ])
            ws.cell(row=row_count, column=1).font = data_font
            ws.cell(row=row_count, column=1).alignment = align_center
            ws.cell(row=row_count, column=2).font = data_font
            ws.cell(row=row_count, column=2).alignment = align_left
            ws.cell(row=row_count, column=3).font = data_font
            ws.cell(row=row_count, column=3).alignment = align_left

        # Adjust column widths
        for col in ws.columns:
            max_len = 0
            col_letter = get_column_letter(col[0].column)
            for cell in col:
                val = str(cell.value or "")
                if len(val) > max_len:
                    max_len = len(val)
            ws.column_dimensions[col_letter].width = max(max_len + 3, 12)

    # Save to memory
    out = io.BytesIO()
    wb.save(out)
    excel_bytes = out.getvalue()

    filename = f"listing_audit_report_{datetime.now().strftime('%Y%m%d_%H%M')}.xlsx"
    return Response(
        content=excel_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )



@router.get("/listing-quality/pdf")
async def download_listing_quality_pdf(
    user: dict = Depends(require_section("products")),
):
    """Download a PDF audit report focused on listing copy & meta description quality."""
    from services.listing_quality_report import generate_listing_quality_pdf

    pdf_bytes = generate_listing_quality_pdf()
    filename = f"listing_quality_audit_{datetime.now().strftime('%Y%m%d')}.pdf"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.post("/enrich/sync-returns")
async def trigger_returns_sync(
    lookback_days: int = Query(default=90, ge=7, le=365),
    user: dict = Depends(require_section("products")),
):
    """
    Sync Shopify refunds (captures product_id per refund row) then recompute
    return_count_30d and return_rate_30d in vendor_audit_data.
    Accessible from the Products/Listing AI Audit tab — no need to visit CS Audit.
    """
    import asyncio
    from services.shopify_refund_service import sync_all as _sync_all
    loop = asyncio.get_event_loop()
    result = await loop.run_in_executor(None, lambda: _sync_all(lookback_days=lookback_days))
    return {
        "status": "ok",
        "orders_scanned": result.get("orders_scanned", 0),
        "refund_rows_upserted": result.get("refund_rows_upserted", 0),
        "return_counts_updated": result.get("return_counts_updated", 0),
        "message": f"Synced {result.get('refund_rows_upserted', 0)} refund rows, updated return counts for {result.get('return_counts_updated', 0)} products",
    }



