"""
SEO dashboard routes — organic-search-only metrics.

All KPIs are filtered to GA4 sessionDefaultChannelGroup = "Organic Search"
so the numbers represent SEO-driven traffic, not paid/direct/referral.

Revenue attribution priority:
  1. GA4 purchaseRevenue + transactions (if e-commerce events are configured)
  2. Shopify referring_site=google.com fallback (heuristic)

Date convention: requests pass `start_date` + `end_date` (YYYY-MM-DD) so the
frontend's date-range picker controls the exact window queried. Both fields
default to the last 30 calendar days when omitted.
"""
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, date, timedelta
from fastapi import APIRouter, Depends, HTTPException, Query

from auth import require_section
from config import settings
from redis_cache import cache_get, cache_set
from services.seo.gsc_service import (
    get_gsc_dashboard_data,
    get_gsc_overview_data,
    get_gsc_queries_data,
    get_gsc_pages_data,
    get_gsc_opportunities_data,
)
from services.seo.gsc_audit_service import get_gsc_audit_data, migrate_redis_inspections_to_db

_GSC_MIGRATION_DONE = False  # run once per process lifetime

router = APIRouter(prefix="/api/seo", tags=["seo"])

_OVERVIEW_TTL_SECONDS = 30 * 60  # 30 min — KPI cards don't need real-time
_COLLECTIONS_TTL_SECONDS = 30 * 60
_TOP_LIST_LIMIT = 10
_COLLECTIONS_LIMIT = 20
_DATE_FMT = "%Y-%m-%d"


def _load_store_link_map() -> dict[str, str]:
    """
    Load the entire dashboard table into a {slug: link} dict in one query.
    Replaces the old per-slug LIKE loop (which ran N full-table scans).
    Called once per request; the result is shared across all enrich calls.

    Before (N slugs × 4 LIKE full-scans each): ~100–400ms
    After  (1 SELECT * → Python dict lookup):    ~5–15ms
    """
    slug_map: dict[str, str] = {}
    try:
        conn = sqlite3.connect(settings.DATA_DB_PATH)
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT tdo_store_link, wdo_store_link, kos_store_link, im_store_link "
            "FROM dashboard"
        ).fetchall()
        conn.close()
        for row in rows:
            for col in ("tdo_store_link", "wdo_store_link", "kos_store_link", "im_store_link"):
                link = row[col] or ""
                if not link:
                    continue
                # Extract the slug from the store link URL for exact O(1) matching
                clean = link.split("?")[0].rstrip("/")
                for prefix in ("/products/", "/collections/", "/blogs/"):
                    if prefix in clean:
                        slug = clean.split(prefix)[-1]
                        if slug and slug not in slug_map:
                            slug_map[slug] = link
                        break
    except Exception as e:
        print(f"[SEO] ⚠ dashboard prefetch failed: {e}")
    return slug_map


def _enrich_with_store_links(
    rows: list[dict],
    url_key: str = "url",
    link_map: dict[str, str] | None = None,
) -> list[dict]:
    """
    Attach store_link to each row using a pre-built slug→link dict.
    If link_map is None, loads the dashboard table itself (legacy fallback).
    Pass a pre-built map to avoid repeated DB queries across multiple calls.
    """
    if not rows:
        return rows

    if link_map is None:
        link_map = _load_store_link_map()

    for r in rows:
        path = (r.get(url_key) or "").split("?")[0].rstrip("/")
        slug = ""
        for prefix in ("/products/", "/collections/", "/blogs/"):
            if prefix in path:
                slug = path.split(prefix)[-1]
                break
        if not slug:
            slug = path.strip("/").split("/")[-1] if path else ""
        r["store_link"] = link_map.get(slug, "")

    return rows


def _pct_delta(current: float, previous: float) -> float | None:
    """Return % change vs previous period, or None when previous is zero."""
    if not previous:
        return None
    return round(((current - previous) / previous) * 100, 1)


def _trend_pct(daily: list[dict]) -> float | None:
    """
    Trend direction across a daily-sessions series.
    Compares the 2nd-half average to the 1st-half average and returns the
    % change. Smooths single-day noise (a 30-day window splits 15 vs 15).
    Returns None when the series is too short or the 1st half is empty.
    """
    if len(daily) < 4:
        return None
    mid = len(daily) // 2
    first = [d["sessions"] for d in daily[:mid]]
    second = [d["sessions"] for d in daily[mid:]]
    if not first or not second:
        return None
    avg_first = sum(first) / len(first)
    avg_second = sum(second) / len(second)
    if avg_first == 0:
        return None
    return round(((avg_second - avg_first) / avg_first) * 100, 1)


def _resolve_window(start_date: str | None, end_date: str | None) -> tuple[str, str]:
    """
    Validate + default the date window. If either bound is missing, default
    to the last 30 days ending today. Raises 400 on bad dates or inverted range.
    """
    today = date.today()
    if not end_date:
        end = today
    else:
        try:
            end = datetime.strptime(end_date, _DATE_FMT).date()
        except ValueError:
            raise HTTPException(status_code=400, detail=f"Bad end_date '{end_date}' (expected YYYY-MM-DD)")
    if not start_date:
        start = end - timedelta(days=29)  # inclusive 30-day window
    else:
        try:
            start = datetime.strptime(start_date, _DATE_FMT).date()
        except ValueError:
            raise HTTPException(status_code=400, detail=f"Bad start_date '{start_date}' (expected YYYY-MM-DD)")

    if start > end:
        raise HTTPException(status_code=400, detail="start_date must be on or before end_date")
    if end > today:
        raise HTTPException(status_code=400, detail="end_date cannot be in the future")
    if (end - start).days > 365:
        raise HTTPException(status_code=400, detail="Date window cannot exceed 365 days")

    return start.isoformat(), end.isoformat()


@router.get("/overview")
async def get_seo_overview(
    start_date: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    end_date: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    force: bool = Query(False, description="Bypass cache and refetch"),
    user: dict = Depends(require_section("seo")),
):
    """
    Aggregate SEO-only KPIs for the requested date window with prior-period
    deltas. Returns 9 headline KPIs (matches SEO Department Dashboard doc),
    a daily time series, the full channel breakdown, top products, and top
    landing pages.
    """
    start_date, end_date = _resolve_window(start_date, end_date)
    cache_key = f"seo_overview:{start_date}:{end_date}"
    if not force:
        cached = cache_get(cache_key)
        if cached:
            cached["_cached"] = True
            return cached

    # ── Import GA4 functions (lazy — raises 503 if credentials missing) ─────
    try:
        from services.ga4_service import (
            fetch_seo_overview, fetch_seo_events,
            fetch_top_organic_products, fetch_top_organic_landing_pages,
            fetch_seo_daily_series, fetch_channel_breakdown,
            fetch_daily_sessions_for_paths,
        )
    except FileNotFoundError as e:
        raise HTTPException(status_code=503, detail=f"GA4 not configured: {e}")

    # ── Round 1: Fire 6 independent GA4 calls simultaneously ─────────────
    # Wall time = slowest single call (~600ms) instead of sum (~3–5s).
    with ThreadPoolExecutor(max_workers=6) as pool:
        f_overview  = pool.submit(fetch_seo_overview,              start_date, end_date)
        f_events    = pool.submit(fetch_seo_events,                start_date, end_date)
        f_daily     = pool.submit(fetch_seo_daily_series,          start_date, end_date)
        f_channels  = pool.submit(fetch_channel_breakdown,         start_date, end_date)
        f_products  = pool.submit(fetch_top_organic_products,      start_date, end_date, _TOP_LIST_LIMIT)
        f_landings  = pool.submit(fetch_top_organic_landing_pages, start_date, end_date, _TOP_LIST_LIMIT)

    try:
        ga4_overview = f_overview.result()
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"GA4 overview fetch failed: {e}")

    current              = ga4_overview["current"]
    previous             = ga4_overview["previous"]
    ga4_revenue_available= ga4_overview["ga4_revenue_available"]
    days                 = current["days"]

    top_products    = f_products.result()   if not f_products.exception()  else []
    top_landing_pages= f_landings.result()  if not f_landings.exception()  else []
    daily_series    = f_daily.result()      if not f_daily.exception()     else []
    channel_breakdown= f_channels.result()  if not f_channels.exception()  else []
    events          = f_events.result()     if not f_events.exception()    else {"add_to_cart": 0, "view_item": 0}

    # ── Round 2: Product sparklines (depends on product URLs from Round 1) ─
    if top_products:
        try:
            # Limit to top 5 — halves the IN_LIST payload and response size
            product_urls     = [p["url"] for p in top_products[:5]]
            daily_by_product = fetch_daily_sessions_for_paths(start_date, end_date, product_urls)
            for p in top_products:
                d = daily_by_product.get(p["url"], [])
                p["daily_sessions"] = d
                p["trend_pct"]      = _trend_pct(d)
        except Exception as e:
            print(f"[SEO] ⚠ product daily sessions failed: {e}")
            for p in top_products:
                p["daily_sessions"] = []
                p["trend_pct"]      = None

    # ── Load store-link map once — used for both products + landing pages ──
    store_link_map = _load_store_link_map()
    _enrich_with_store_links(top_products,     url_key="url", link_map=store_link_map)
    _enrich_with_store_links(top_landing_pages, url_key="url", link_map=store_link_map)

    # ── Revenue attribution — GA4 if available, Shopify fallback ──────────
    revenue_source = "ga4" if ga4_revenue_available else "none"
    seo_revenue    = current["revenue"]
    organic_orders = current["transactions"]
    shopify_items  = 0
    shopify_stores: list[str] = []

    if not ga4_revenue_available:
        try:
            from services.shopify_service import fetch_organic_revenue_attribution
            shopify_attr = fetch_organic_revenue_attribution(days=days)
            if shopify_attr["orders"] > 0:
                seo_revenue    = shopify_attr["revenue"]
                organic_orders = shopify_attr["orders"]
                shopify_items  = shopify_attr["items"]
                shopify_stores = shopify_attr["stores"]
                revenue_source = "shopify"
        except Exception as e:
            print(f"[SEO] ⚠ Shopify organic attribution failed: {e}")

    # ── Derived metrics ───────────────────────────────────────────────────
    add_to_cart_count = events["add_to_cart"]
    view_item_count   = events["view_item"]
    add_to_cart_rate  = (
        round((add_to_cart_count / view_item_count) * 100, 2)
        if view_item_count else 0.0
    )
    conversion_rate = (
        round((organic_orders / current["sessions"]) * 100, 2)
        if current["sessions"] else 0.0
    )
    avg_order_value = (
        round(seo_revenue / organic_orders, 2) if organic_orders else 0.0
    )

    # ── 7. Build response ──────────────────────────────────────────────────
    kpis = {
        "organic_sessions": current["sessions"],
        "organic_users": current["users"],
        "seo_revenue": seo_revenue,
        "organic_orders": organic_orders,
        "conversion_rate": conversion_rate,
        "avg_order_value": avg_order_value,
        "product_views": current["pageviews"],
        "add_to_cart_count": add_to_cart_count,
        "view_item_count": view_item_count,
        "add_to_cart_rate": add_to_cart_rate,
    }

    # Previous-period equivalents for delta calc
    prev_conversion = (
        round((previous["transactions"] / previous["sessions"]) * 100, 2)
        if previous["sessions"] else 0.0
    )
    prev_aov = (
        round(previous["revenue"] / previous["transactions"], 2)
        if previous["transactions"] else 0.0
    )
    deltas = {
        "organic_sessions":  _pct_delta(current["sessions"],     previous["sessions"]),
        "organic_users":     _pct_delta(current["users"],        previous["users"]),
        "product_views":     _pct_delta(current["pageviews"],    previous["pageviews"]),
        # Revenue/orders deltas only meaningful when GA4 provided them for both periods
        "seo_revenue":       _pct_delta(current["revenue"],      previous["revenue"]) if ga4_revenue_available else None,
        "organic_orders":    _pct_delta(current["transactions"], previous["transactions"]) if ga4_revenue_available else None,
        "conversion_rate":   _pct_delta(conversion_rate,         prev_conversion) if ga4_revenue_available else None,
        "avg_order_value":   _pct_delta(avg_order_value,         prev_aov) if ga4_revenue_available else None,
    }

    result = {
        "start_date": start_date,
        "end_date": end_date,
        "days": days,
        "kpis": kpis,
        "deltas": deltas,
        "daily_series": daily_series,
        "channel_breakdown": channel_breakdown,
        "top_products": top_products,
        "top_landing_pages": top_landing_pages,
        "revenue_source": revenue_source,
        "shopify_attribution": {
            "items": shopify_items,
            "stores": shopify_stores,
        } if revenue_source == "shopify" else None,
        "_meta": {
            "generated_at": datetime.utcnow().isoformat() + "Z",
            "channel_filter": "Organic Search",
        },
        "_cached": False,
    }

    cache_set(cache_key, result, ttl=_OVERVIEW_TTL_SECONDS)
    return result


@router.get("/collections")
async def get_seo_collections(
    start_date: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    end_date: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    force: bool = Query(False, description="Bypass cache and refetch"),
    user: dict = Depends(require_section("seo")),
):
    """
    Collection Performance — organic-traffic breakdown per /collections/* page.

    GA4 provides per-collection sessions/users/pageviews (page-scoped metrics).
    Revenue/orders come from Shopify `landing_site` attribution because GA4
    cannot attribute purchaseRevenue to a non-checkout pagePath.

    Returns top collections by sessions + landing collections + window totals.
    """
    start_date, end_date = _resolve_window(start_date, end_date)
    cache_key = f"seo_collections:{start_date}:{end_date}"
    if not force:
        cached = cache_get(cache_key)
        if cached:
            cached["_cached"] = True
            return cached

    # ── Import GA4 functions ──────────────────────────────────────────────
    try:
        from services.ga4_service import (
            fetch_top_organic_collections, fetch_top_landing_collections,
            fetch_daily_sessions_for_paths,
        )
    except FileNotFoundError as e:
        raise HTTPException(status_code=503, detail=f"GA4 not configured: {e}")

    days = (datetime.strptime(end_date, _DATE_FMT) -
            datetime.strptime(start_date, _DATE_FMT)).days + 1

    # ── Round 1: top_collections + top_landing in parallel ───────────────
    with ThreadPoolExecutor(max_workers=2) as pool:
        f_colls   = pool.submit(fetch_top_organic_collections, start_date, end_date, _COLLECTIONS_LIMIT)
        f_landing = pool.submit(fetch_top_landing_collections, start_date, end_date, _TOP_LIST_LIMIT)

    try:
        top_collections = f_colls.result()
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"GA4 collections fetch failed: {e}")
    top_landing = f_landing.result() if not f_landing.exception() else []

    # ── Round 2: sparklines + Shopify in parallel ─────────────────────────
    # fetch_daily_sessions_for_paths needs top_collections URLs (from Round 1)
    # Shopify is independent — runs simultaneously.
    def _fetch_shopify():
        try:
            from services.shopify_service import fetch_collection_revenue_attribution
            return fetch_collection_revenue_attribution(days=days)
        except Exception as e:
            print(f"[SEO] ⚠ Shopify collection attribution failed: {e}")
            return {}

    urls = [r["url"] for r in top_collections]
    with ThreadPoolExecutor(max_workers=2) as pool:
        f_daily   = pool.submit(fetch_daily_sessions_for_paths, start_date, end_date, urls)
        f_shopify = pool.submit(_fetch_shopify)

    daily_by_url: dict[str, list[dict]] = f_daily.result()   if not f_daily.exception()   else {}
    shopify_attr: dict[str, dict]       = f_shopify.result() if not f_shopify.exception()  else {}

    revenue_source: str = "shopify" if any(v.get("orders", 0) > 0 for v in shopify_attr.values()) else "none"

    # ── 3. Merge: GA4 traffic + Shopify revenue + daily trend per URL ──────
    enriched: list[dict] = []
    for row in top_collections:
        money = shopify_attr.get(row["url"], {"revenue": 0.0, "orders": 0, "items": 0})
        # Recompute conv rate from Shopify orders (GA4 transactions don't attribute here)
        conv_rate = (
            round((money["orders"] / row["sessions"]) * 100, 2)
            if row["sessions"] else 0.0
        )
        daily = daily_by_url.get(row["url"], [])
        enriched.append({
            "url": row["url"],
            "sessions": row["sessions"],
            "users": row["users"],
            "pageviews": row["pageviews"],
            "transactions": money["orders"],   # use shopify-attributed orders
            "revenue": money["revenue"],       # use shopify-attributed revenue
            "conversion_rate": conv_rate,
            "daily_sessions": daily,
            "trend_pct": _trend_pct(daily),
        })

    # ── Load store-link map once for both enrich calls ───────────────────
    coll_link_map = _load_store_link_map()

    # ── 4. Window totals (weighted) ────────────────────────────────────────
    total_sessions = sum(r["sessions"] for r in enriched)
    total_orders = sum(r["transactions"] for r in enriched)
    total_revenue = round(sum(r["revenue"] for r in enriched), 2)
    avg_conversion_rate = (
        round((total_orders / total_sessions) * 100, 2)
        if total_sessions else 0.0
    )

    result = {
        "start_date": start_date,
        "end_date": end_date,
        "days": days,
        "totals": {
            "sessions": total_sessions,
            "revenue": total_revenue,
            "orders": total_orders,
            "avg_conversion_rate": avg_conversion_rate,
        },
        "top_collections": _enrich_with_store_links(enriched,    url_key="url", link_map=coll_link_map),
        "top_landing_collections": _enrich_with_store_links(top_landing, url_key="url", link_map=coll_link_map),
        "revenue_source": revenue_source,
        "_meta": {
            "generated_at": datetime.utcnow().isoformat() + "Z",
            "channel_filter": "Organic Search",
        },
        "_cached": False,
    }

    cache_set(cache_key, result, ttl=_COLLECTIONS_TTL_SECONDS)
    return result


@router.get("/ai-insights")
def get_seo_ai_insights(
    days: int = Query(30, ge=1, le=90),
    force: bool = Query(False),
    user: dict = Depends(require_section("seo")),
):
    """Retrieve SEO AI Insights (overall health, conversion leaks, prioritised recommendations)."""
    from services.seo.seo_ai import generate_seo_insights, is_openai_configured
    from fastapi import HTTPException
    
    if not is_openai_configured():
        raise HTTPException(status_code=503, detail="OpenAI API Key is not configured on the server.")
        
    try:
        return generate_seo_insights(lookback_days=days, force=force)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/ai-insights/refresh")
def trigger_seo_ai_insights_refresh(
    days: int = Query(30, ge=1, le=90),
    user: dict = Depends(require_section("seo", need_edit=True)),
):
    """Force regenerate SEO AI Insights."""
    from services.seo.seo_ai import generate_seo_insights, is_openai_configured
    from fastapi import HTTPException

    if not is_openai_configured():
        raise HTTPException(status_code=503, detail="OpenAI API Key is not configured on the server.")

    try:
        return generate_seo_insights(lookback_days=days, force=True)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/sheet-data")
def get_seo_sheet_data_endpoint(
    tab: str | None = Query(None, description="Optional configured sheet tab name"),
    force: bool = Query(False, description="Bypass cache and refetch from Google Sheets"),
    user: dict = Depends(require_section('seo', need_sub_view='can_sub_view_seo_sheet_data')),
):
    """Read configured SEO Google Sheet tabs for display in the SEO dashboard."""
    from services.seo.sheet_data_service import get_seo_sheet_data

    try:
        return get_seo_sheet_data(tab=tab, force=force)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Google Sheets fetch failed: {e}")


# ── Organic Audit ─────────────────────────────────────────────────────────

@router.get("/organic-audit")
def get_seo_organic_audit(
    start_date: str | None = Query(None, description="YYYY-MM-DD"),
    end_date:   str | None = Query(None, description="YYYY-MM-DD"),
    user: dict = Depends(require_section("seo")),
):
    """
    Organic SEO audit — surfaces what is BAD and why.
    All data from GA4 (organic channel) + Shopify inventory cross-reference.
    No crawl required. Cached 30 minutes per date range.

    Returns: health_score, traffic_leaks, declining_pages, collection_health,
             funnel, mobile_gap, blog_performance, low_engagement,
             international, out_of_stock_ranked, zero_traffic_products.
    """
    from services.seo.organic_audit_service import run_organic_audit

    resolved_start, resolved_end = _resolve_window(start_date, end_date)
    return run_organic_audit(resolved_start, resolved_end)


@router.get("/organic-audit/ai")
def get_organic_audit_ai(
    start_date: str | None = Query(None, description="YYYY-MM-DD"),
    end_date:   str | None = Query(None, description="YYYY-MM-DD"),
    force: bool = Query(False),
    user: dict  = Depends(require_section("seo")),
):
    """
    AI insights for the organic audit — executive summary, critical issues,
    quick wins, and data-driven observations.
    Powered by GPT-4o-mini. Cached 30 minutes.
    """
    from services.seo.organic_audit_service import (
        generate_organic_audit_ai,
        is_openai_configured,
    )
    from fastapi import HTTPException

    if not is_openai_configured():
        raise HTTPException(status_code=503, detail="OpenAI API key is not configured.")

    resolved_start, resolved_end = _resolve_window(start_date, end_date)
    try:
        return generate_organic_audit_ai(resolved_start, resolved_end, force=force)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/shopify-cache/warm")
def warm_shopify_caches(user: dict = Depends(require_section("seo"))):
    """
    Trigger background warming of the Shopify inventory caches.
    Warms: OOS handle map + all-active-product handle list.
    Returns immediately — warming runs in a background thread (~7 min).
    Call once after server restart, or schedule hourly via cron / PM2.
    """
    from services.seo.organic_audit_service import _warm_shopify_caches_async
    _warm_shopify_caches_async()
    return {"status": "warming", "message": "Shopify cache warming started in background (~7 min)"}


@router.get("/organic-audit.xlsx")
def export_organic_audit_xlsx(
    start_date: str | None = Query(None, description="YYYY-MM-DD"),
    end_date:   str | None = Query(None, description="YYYY-MM-DD"),
    user: dict = Depends(require_section("seo")),
):
    """
    Generate and return the SEO organic audit report XLSX file.
    """
    from fastapi.responses import Response
    from services.seo.organic_audit_service import run_organic_audit
    from services.seo.seo_exception_board_service import build_organic_audit_xlsx

    resolved_start, resolved_end = _resolve_window(start_date, end_date)
    audit_data = run_organic_audit(resolved_start, resolved_end)
    
    xlsx_bytes = build_organic_audit_xlsx(audit_data)
    
    filename = f"SEO_Organic_Audit_{resolved_end}.xlsx"
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-cache"
        }
    )


def _load_product_image_map(handles: set[str]) -> dict[str, str]:
    """Prefetch only relevant product image URLs from both products and dashboard tables."""
    image_map: dict[str, str] = {}
    if not handles:
        return image_map
    try:
        conn = sqlite3.connect(settings.DATA_DB_PATH)
        conn.row_factory = sqlite3.Row
        
        # Guarantee indexes exist for optimal performance
        conn.execute("CREATE INDEX IF NOT EXISTS idx_products_handle ON products(handle)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_dashboard_store_link ON dashboard(tdo_store_link)")
        conn.commit()
        
        # 1. Load from products table (using handle as key)
        placeholders = ",".join("?" for _ in handles)
        p_rows = conn.execute(
            f"SELECT handle, image_url FROM products "
            f"WHERE handle IN ({placeholders}) AND image_url IS NOT NULL AND image_url != ''",
            list(handles)
        ).fetchall()
        for r in p_rows:
            h = r["handle"]
            img = r["image_url"]
            if h and img:
                image_map[h.lower()] = img
                
        # 2. Load from dashboard table (using tdo_store_link slug as key to overwrite or complement)
        urls = []
        for h in handles:
            urls.append(f"https://www.thedressoutlet.com/products/{h}")
            urls.append(f"http://www.thedressoutlet.com/products/{h}")
            urls.append(f"/products/{h}")
            
        url_placeholders = ",".join("?" for _ in urls)
        d_rows = conn.execute(
            f"SELECT tdo_store_link, image_url FROM dashboard "
            f"WHERE tdo_store_link IN ({url_placeholders}) AND image_url IS NOT NULL AND image_url != ''",
            urls
        ).fetchall()
        for r in d_rows:
            link = r["tdo_store_link"] or ""
            img = r["image_url"]
            if link and img:
                clean = link.split("?")[0].rstrip("/")
                if "/products/" in clean:
                    slug = clean.split("/products/")[-1].lower()
                    if slug:
                        image_map[slug] = img
        conn.close()
    except Exception as e:
        print(f"[SEO] ⚠ product image map optimized prefetch failed: {e}")
    return image_map


@router.get("/gsc")
def get_seo_gsc_report(
    start_date: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    end_date: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    force: bool = Query(False, description="Bypass cache and refetch"),
    user: dict = Depends(require_section("seo")),
):
    """
    Get full Google Search Console (GSC) report data including raw and derived tables.
    Runs API requests in parallel and utilizes 12-hour Redis caching.
    """
    resolved_start, resolved_end = _resolve_window(start_date, end_date)
    try:
        report_data = get_gsc_dashboard_data(resolved_start, resolved_end, force=force)
        
        # Enrich with product image URLs
        try:
            page_lists = [
                "traffic_loss_pages",
                "fastest_growing_pages",
                "low_ctr_pages",
                "zero_click_pages",
                "page_2_keywords",
                "pages_close_to_top",
                "untapped_keyword_opportunities",
                "high_opportunity_pages",
                "significant_traffic_drops",
                "trending_queries",
                "new_queries",
                "declining_queries",
                "lost_queries",
                "significant_ranking_losses",
                "ctr_declines",
            ]
            
            # Extract all product handles from GSC report
            handles = set()
            for lst_name in page_lists:
                rows = report_data.get(lst_name) or []
                for r in rows:
                    p_url = r.get("page")
                    if p_url:
                        path = p_url.split("?")[0].rstrip("/")
                        if "/products/" in path:
                            h = path.split("/products/")[-1].lower()
                            if h:
                                handles.add(h)
                                
            image_map = _load_product_image_map(handles)
            
            for lst_name in page_lists:
                rows = report_data.get(lst_name) or []
                for r in rows:
                    p_url = r.get("page")
                    if p_url:
                        # Extract product handle
                        path = p_url.split("?")[0].rstrip("/")
                        if "/products/" in path:
                            h = path.split("/products/")[-1].lower()
                            if h and h in image_map:
                                r["image_url"] = image_map[h]
        except Exception as img_err:
            print(f"[SEO] ⚠ GSC product image enrichment failed: {img_err}")
            
        return report_data
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"GSC report generation failed: {e}")


def _enrich_gsc_images(report_data: dict, page_lists: list[str]) -> None:
    """Helper to enrich GSC report records with SQLite-cached product image URLs."""
    try:
        handles = set()
        for lst_name in page_lists:
            rows = report_data.get(lst_name) or []
            for r in rows:
                p_url = r.get("page")
                if p_url:
                    path = p_url.split("?")[0].rstrip("/")
                    if "/products/" in path:
                        h = path.split("/products/")[-1].lower()
                        if h:
                            handles.add(h)
                            
        image_map = _load_product_image_map(handles)
        
        for lst_name in page_lists:
            rows = report_data.get(lst_name) or []
            for r in rows:
                p_url = r.get("page")
                if p_url:
                    path = p_url.split("?")[0].rstrip("/")
                    if "/products/" in path:
                        h = path.split("/products/")[-1].lower()
                        if h and h in image_map:
                            r["image_url"] = image_map[h]
    except Exception as img_err:
        print(f"[SEO] ⚠ GSC product image enrichment failed: {img_err}")


@router.get("/gsc/overview")
def get_seo_gsc_overview_route(
    start_date: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    end_date: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    force: bool = Query(False, description="Bypass cache and refetch"),
    user: dict = Depends(require_section("seo")),
):
    resolved_start, resolved_end = _resolve_window(start_date, end_date)
    try:
        return get_gsc_overview_data(resolved_start, resolved_end, force=force)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"GSC overview generation failed: {e}")


@router.get("/gsc/queries")
def get_seo_gsc_queries_route(
    start_date: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    end_date: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    force: bool = Query(False, description="Bypass cache and refetch"),
    user: dict = Depends(require_section("seo")),
):
    resolved_start, resolved_end = _resolve_window(start_date, end_date)
    try:
        report_data = get_gsc_queries_data(resolved_start, resolved_end, force=force)
        _enrich_gsc_images(report_data, [
            "trending_queries", "new_queries", "declining_queries", "lost_queries",
            "significant_ranking_losses", "ctr_declines"
        ])
        return report_data
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"GSC queries generation failed: {e}")


@router.get("/gsc/pages")
def get_seo_gsc_pages_route(
    start_date: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    end_date: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    force: bool = Query(False, description="Bypass cache and refetch"),
    user: dict = Depends(require_section("seo")),
):
    resolved_start, resolved_end = _resolve_window(start_date, end_date)
    try:
        report_data = get_gsc_pages_data(resolved_start, resolved_end, force=force)
        _enrich_gsc_images(report_data, [
            "traffic_loss_pages", "fastest_growing_pages", "zero_click_pages"
        ])
        return report_data
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"GSC pages generation failed: {e}")


@router.get("/gsc/opportunities")
def get_seo_gsc_opportunities_route(
    start_date: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    end_date: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    force: bool = Query(False, description="Bypass cache and refetch"),
    user: dict = Depends(require_section("seo")),
):
    resolved_start, resolved_end = _resolve_window(start_date, end_date)
    try:
        report_data = get_gsc_opportunities_data(resolved_start, resolved_end, force=force)
        _enrich_gsc_images(report_data, [
            "page_2_keywords", "pages_close_to_top", "untapped_keyword_opportunities",
            "high_opportunity_pages"
        ])
        return report_data
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"GSC opportunities generation failed: {e}")


@router.get("/gsc/audit")
def get_seo_gsc_audit_route(
    start_date: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    end_date:   str | None = Query(None, description="YYYY-MM-DD inclusive"),
    force:      bool       = Query(False, description="Bypass database checks and inspect next 500 URLs"),
    detail:     bool       = Query(False, description="Include raw inspection data for each URL"),
    user: dict = Depends(require_section("seo")),
):
    """
    GSC Technical Audit — full site health report.

    Returns a unified list of SEO issues across all categories:
      - indexing     : 404, noindex, blocked, crawled/discovered not indexed, duplicate
      - canonical    : Missing canonical, incorrect canonical
      - schema       : Invalid product schema, missing price/availability, breadcrumb errors
      - crawl_health : Never crawled, desktop-only, stale crawl (90+ days)
      - sitemap      : Sitemap errors/warnings, stale, URL missing from sitemap
      - orphan       : Indexed pages with no internal links
      - ctr          : Zero-click, page-2 trap, low CTR, declining impressions

    Caching:
      - URL Inspection results are cached per-URL for 24 hours in Redis + app.db.
      - Full audit result is calculated directly from SQLite database.
      - Pass force=true to inspect next 500 pages.
    """
    global _GSC_MIGRATION_DONE
    resolved_start, resolved_end = _resolve_window(start_date, end_date)

    # ── One-time migration: copy existing Redis inspection keys → app.db ────
    # This ensures the 598 cached results survive the Redis 24h TTL expiry.
    if not _GSC_MIGRATION_DONE and not force:
        try:
            from database import get_db
            with get_db() as conn:
                db_count = conn.execute("SELECT COUNT(*) FROM gsc_url_inspections").fetchone()[0]
            if db_count == 0:
                written = migrate_redis_inspections_to_db()
                import logging
                logging.getLogger("seo.route").info(f"[GSC Route] Migrated {written} Redis keys → app.db")
        except Exception:
            pass
        _GSC_MIGRATION_DONE = True

    try:
        return get_gsc_audit_data(resolved_start, resolved_end, force=force, detail=detail)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"GSC audit generation failed: {e}")


@router.post("/sitemap/sync")
def sync_sitemap_urls(
    user: dict = Depends(require_section("seo", need_edit=True)),
):
    """
    Sync sitemap URLs from public sitemap.xml files into database.
    
    Fetches sitemap.xml from all 4 stores, parses URLs, and upserts into:
    - gsc_sitemap_urls: all discoverable URLs with metadata
    - gsc_sitemaps: sitemap metadata (errors, warnings, urls_count)
    
    Requires edit permission on seo section.
    """
    import sqlite3
    import hashlib
    import logging
    from datetime import datetime, timezone
    from concurrent.futures import ThreadPoolExecutor, as_completed
    from urllib.parse import urlparse
    
    from services.seo.gsc_audit_service import (
        _parse_sitemap_tree,
        _is_inspectable_url,
        _classify_resource_type,
    )
    
    logger = logging.getLogger("seo.sitemap_sync")
    
    STORE_DOMAINS = {
        "tdo": "thedressoutlet",
        "wdo": "wdress",
        "kos": "kosshops",
        "im": "itsme",
    }
    
    site_url = "sc-domain:thedressoutlet.com"
    
    try:
        logger.info(f"[Sitemap Sync] Starting sync for {site_url} by user {user.get('email', 'unknown')}")
        
        # 1. Parse all store sitemaps
        all_urls = set()
        sitemap_paths = set()
        
        for store_code, domain in STORE_DOMAINS.items():
            sitemap_url = f"https://www.{domain}.com/sitemap.xml"
            logger.info(f"[Sitemap Sync] Fetching {sitemap_url} (store: {store_code})")
            sitemap_paths.add(sitemap_url)
            try:
                urls = _parse_sitemap_tree(sitemap_url, set())
                filtered = [u for u in urls if _is_inspectable_url(u)]
                logger.info(f"[Sitemap Sync] {store_code}: {len(urls)} total -> {len(filtered)} inspectable")
                all_urls.update(filtered)
            except Exception as e:
                logger.warning(f"[Sitemap Sync] Failed to parse {sitemap_url}: {e}")
        
        logger.info(f"[Sitemap Sync] Total unique inspectable URLs from all stores: {len(all_urls)}")
        
        # 2. Upsert sitemap metadata into gsc_sitemaps
        conn = sqlite3.connect('app.db')
        cursor = conn.cursor()
        
        for sitemap_url in sitemap_paths:
            parsed = urlparse(sitemap_url)
            path = parsed.path or "/sitemap.xml"
            
            cursor.execute("""
                INSERT INTO gsc_sitemaps (site_url, path, type, errors, warnings, is_pending, urls_count)
                VALUES (?, ?, 'SITEMAP', 0, 0, 0, 0)
                ON CONFLICT(site_url, path) DO UPDATE SET
                    type = 'SITEMAP'
            """, (site_url, path))
        
        conn.commit()
        conn.close()
        
        # 3. Upsert all URLs into gsc_sitemap_urls
        conn = sqlite3.connect('app.db')
        cursor = conn.cursor()
        
        now = datetime.now(timezone.utc).isoformat()
        inserted = 0
        updated = 0
        
        for url in all_urls:
            url_hash = hashlib.md5(url.encode()).hexdigest()
            resource_type = _classify_resource_type(url)
            
            cursor.execute("""
                INSERT INTO gsc_sitemap_urls 
                (site_url, url, url_hash, source, resource_type, priority_score, needs_reinspect, first_seen, last_seen)
                VALUES (?, ?, ?, 'sitemap', ?, 0, 1, ?, ?)
                ON CONFLICT(url) DO UPDATE SET
                    source = 'sitemap',
                    last_seen = excluded.last_seen,
                    needs_reinspect = 1
            """, (site_url, url, url_hash, resource_type, now, now))
            
            if cursor.rowcount > 0:
                if cursor.lastrowid:
                    inserted += 1
                else:
                    updated += 1
        
        # 4. Update urls_count in gsc_sitemaps
        for sitemap_url in sitemap_paths:
            parsed = urlparse(sitemap_url)
            path = parsed.path or "/sitemap.xml"
            cursor.execute("""
                UPDATE gsc_sitemaps 
                SET urls_count = (
                    SELECT COUNT(*) FROM gsc_sitemap_urls 
                    WHERE site_url = gsc_sitemaps.site_url 
                    AND url LIKE '%' || ? || '%'
                )
                WHERE site_url = ? AND path = ?
            """, (parsed.netloc, site_url, path))
        
        conn.commit()
        conn.close()
        
        logger.info(f"[Sitemap Sync] Done. Inserted: {inserted}, Updated: {updated}")
        
        return {
            "success": True,
            "message": f"Sitemap sync completed. Inserted: {inserted}, Updated: {updated}, Total URLs: {len(all_urls)}",
            "stats": {
                "inserted": inserted,
                "updated": updated,
                "total_urls": len(all_urls),
                "stores_processed": list(STORE_DOMAINS.keys()),
            }
        }
        
    except Exception as e:
        logger.error(f"[Sitemap Sync] Failed: {e}")
        raise HTTPException(status_code=500, detail=f"Sitemap sync failed: {e}")
