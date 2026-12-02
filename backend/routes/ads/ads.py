"""
Ads routes — dashboard data for the Ads Department.

Live data source: GA4 only (paid-traffic sessions / channels / geo / conversions
/ revenue / transactions). Spend / CTR / Clicks are still placeholder demo values
pending Meta Ads + Google Ads API integration.

Shopify ad-attribution UI was removed 2026-05-27 — Shopify's strict
`utm_medium=paid` filter only captured ~22% of GA4-attributed orders (15 vs 68
for the same period), creating client confusion. We now show GA4's broader
channel-group attribution as the single source of truth.

Shopify is still used for product image / store URL enrichment in the Campaign
Breakdown section — that's a separate concern (presentation, not attribution).
"""
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from pathlib import Path
from fastapi import APIRouter, Depends, HTTPException, Query

from auth import require_dashboard_feature, require_section
from services.dashboard_features import enforce_dashboard_feature
from config import settings
from redis_cache import cache_get, cache_set
from services.shopify_service import graphql_search_product

from auth import require_section
from config import settings
from redis_cache import cache_get, cache_set
from services.shopify_service import graphql_search_product
from services.ads_service import (
    fetch_paid_kpis, fetch_paid_daily_trend,
    fetch_paid_channels, fetch_paid_locations,
    fetch_paid_funnel, fetch_paid_user_breakdown, fetch_paid_top_products,
    fetch_paid_campaigns, fetch_campaign_kpis,
    fetch_campaign_ads, fetch_campaign_top_products,
    fetch_campaign_landing_pages, fetch_campaign_channel_revenue,
    diagnose_paid_event_names, fetch_conversions_live, fetch_shopify_conversion_orders,
)
from services.ads.ads_audit_service import run_ads_audit

router = APIRouter(prefix="/api/ads", tags=["ads"])


async def _require_ads_conversions_view(
    user: dict = Depends(require_section("ads", need_sub_view="can_sub_view_ads_conversions")),
):
    # Summary and Table are two views of this same aggregate response. Both
    # retain the original legacy Conversions entitlement as a prerequisite.
    for key in ("can_feature_ads_conversions_summary", "can_feature_ads_conversions_table"):
        try:
            enforce_dashboard_feature(user, "ads", key)
            return user
        except HTTPException as exc:
            if exc.status_code != 403:
                raise
    raise HTTPException(status_code=403, detail="Ads Conversions view access required")


# ── Channel display palette (UI only) ─────────────────────────
_CHANNEL_COLORS = {
    "Paid Search":   "#3b82f6",
    "Paid Social":   "#8b5cf6",
    "Paid Shopping": "#22c55e",
    "Paid Video":    "#f59e0b",
    "Paid Other":    "#06b6d4",
    "Display":       "#ec4899",
    "Cross-network": "#a855f7",
}

def _daterange(start: str | None, end: str | None) -> tuple[date, date]:
    """Resolve a start/end window. Defaults: last 7 days ending today."""
    today = datetime.now().date()
    
    def parse_dt(d_str: str | None) -> date | None:
        if not d_str or d_str.strip().lower() in ("none", "undefined", "null", ""):
            return None
        try:
            return datetime.strptime(d_str, "%Y-%m-%d").date()
        except ValueError:
            return None

    end_d = parse_dt(end) or today
    start_d = parse_dt(start) or (end_d - timedelta(days=6))
    if start_d > end_d:
        start_d, end_d = end_d, start_d
    return start_d, end_d


def _pct_delta(curr: float, prev: float) -> float:
    """Percent change; 0 when prior period is also 0."""
    if prev <= 0:
        return 0.0
    return round((curr - prev) / prev * 100, 1)


@router.get("/conversions-live")
async def get_conversions_live(
    start: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    end: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    force: bool = Query(False, description="Bypass cache and refetch"),
    user: dict = Depends(_require_ads_conversions_view),
):
    """Return aggregated live conversions from Meta, GA4, and Shopify by date range."""
    if force:
        enforce_dashboard_feature(user, "ads", "can_feature_ads_conversions_refresh")
    start_d, end_d = _daterange(start, end)
    
    cache_key = f"ads:conversions:live:v2:{start_d}:{end_d}"
    if not force:
        cached = cache_get(cache_key)
        if cached is not None:
            return cached

    import asyncio
    try:
        loop = asyncio.get_running_loop()
        res = await loop.run_in_executor(None, fetch_conversions_live, start_d, end_d)
        cache_set(cache_key, res, 300)
        return res
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Live conversions aggregation failed: {e}")


@router.get("/conversion-orders")
async def get_conversion_orders(
    start: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    end: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    force: bool = Query(False, description="Bypass cache and refetch"),
    user: dict = Depends(require_section('ads', need_sub_view='can_sub_view_ads_order_tracking')),
):
    """Return order-level paid conversion journeys from Shopify."""
    if force:
        enforce_dashboard_feature(user, "ads", "can_feature_ads_order_tracking_refresh")
    start_d, end_d = _daterange(start, end)

    cache_key = f"ads:conversion:orders:{start_d}:{end_d}"
    if not force:
        cached = cache_get(cache_key)
        if cached is not None:
            return cached

    import asyncio
    try:
        loop = asyncio.get_running_loop()
        res = await loop.run_in_executor(None, fetch_shopify_conversion_orders, start_d, end_d)
        cache_set(cache_key, res, 300)
        return res
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Shopify conversion orders failed: {e}")
_TDO_STOREFRONT_BASE = "https://thedressoutlet.com/products/"


def _enrich_products_with_store_info(products: list[dict]) -> list[dict]:
    """
    Look up `image_url` and `product_url` for each product from in_stock_3.db.

    Path:
      GA4 itemId (= style_number)
        → product_variants (style_number → product_id, store_name='TDO')
        → product_assets   (product_id → first image URL)
        → products         (product_id → handle, for storefront URL)

    Falls back to empty strings if the SKU isn't found or DB is unavailable —
    endpoint must keep working even without enrichment.
    """
    if not products:
        return products

    def _with_blanks(plist):
        return [{**p, "image_url": "", "product_url": ""} for p in plist]

    skus = [str(p["sku"]).strip() for p in products if p.get("sku")]
    if not skus:
        return _with_blanks(products)

    try:
        db_path = settings.INSTOCK_DB_PATH
        if not Path(db_path).exists():
            return _with_blanks(products)
        conn = sqlite3.connect(db_path)
        conn.row_factory = sqlite3.Row
        try:
            placeholders = ",".join("?" * len(skus))
            # GA4 itemId can map to either `style_number` OR `sku` in variants
            # (depends on the Shopify-GA4 integration config) — try BOTH so we
            # maximise hit rate. Match against TDO store specifically since
            # this is the Ads Department dashboard for TDO.
            rows = conn.execute(
                f"""
                SELECT DISTINCT
                    pv.style_number AS style,
                    pv.sku          AS variant_sku,
                    p.handle        AS handle,
                    (
                        SELECT url FROM product_assets pa
                        WHERE pa.product_id = pv.product_id
                          AND pa.store_name = pv.store_name
                          AND pa.asset_type = 'image'
                        ORDER BY CAST(pa.position AS INTEGER) ASC
                        LIMIT 1
                    ) AS image_url
                FROM product_variants pv
                LEFT JOIN products p
                       ON p.product_id = pv.product_id
                      AND p.store_name = pv.store_name
                WHERE pv.store_name = 'TDO'
                  AND (
                      pv.style_number IN ({placeholders})
                      OR pv.sku       IN ({placeholders})
                  )
                """,
                skus + skus,
            ).fetchall()
        finally:
            conn.close()

        # Index by both style_number and variant sku — the input SKU could
        # match either side, and we want to find it regardless of which.
        lookup: dict[str, dict] = {}
        for r in rows:
            info = {
                "image_url": r["image_url"] or "",
                "handle":    r["handle"] or "",
            }
            if r["style"] and r["style"] not in lookup:
                lookup[r["style"]] = info
            if r["variant_sku"] and r["variant_sku"] not in lookup:
                lookup[r["variant_sku"]] = info
    except Exception as e:
        print(f"[Ads] product enrichment failed: {e}")
        return _with_blanks(products)

    enriched: list[dict] = []
    for p in products:
        info = lookup.get(str(p.get("sku", "")).strip(), {})
        handle = info.get("handle", "")
        enriched.append({
            **p,
            "image_url":   info.get("image_url", "") or "",
            "product_url": f"{_TDO_STOREFRONT_BASE}{handle}" if handle else "",
        })

    # ── Live Shopify fallback for products the local DB couldn't match ──
    # Strategy: try SKU search first (most precise), then title (fuzzy).
    # Try across all 4 stores since a campaign can drive traffic to products
    # that live in WDO / KOS / IM, not just TDO. First store with a hit wins.
    # Cached 24h in Redis so repeat campaign views don't re-hit Shopify.
    #
    # PERF: Capped at _MAX_SHOPIFY_LOOKUPS to prevent 30+ minute hangs when
    # Shopify is slow/down. Products beyond the cap get blank image/URL.
    _STORES = ["tdo", "wdo", "kos", "im"]
    _MAX_SHOPIFY_LOOKUPS = 5
    shopify_lookups_done = 0

    for p in enriched:
        if p["image_url"] and p["product_url"]:
            continue   # already enriched from local DB
        sku  = str(p.get("sku", "")).strip()
        name = str(p.get("name", "")).strip()
        if not (sku or name):
            continue

        cache_key = f"ads_product_lookup:{sku or name}"
        info = cache_get(cache_key)
        if info is None:
            # Check if we've exhausted our Shopify lookup budget
            if shopify_lookups_done >= _MAX_SHOPIFY_LOOKUPS:
                continue  # skip — don't block on more Shopify calls
            shopify_lookups_done += 1

            info = {}
            # Build query candidates in priority order
            queries: list[str] = []
            if sku:
                queries.append(f"sku:'{sku}'")
            if name:
                safe_name = name.replace("'", " ").strip()
                if safe_name:
                    queries.append(f"title:'{safe_name}'")

            # Probe each (store, query) combo until we find a match
            for store in _STORES:
                for q in queries:
                    try:
                        result = graphql_search_product(store, q)
                    except Exception:
                        result = None
                    if result and (result.get("image_url") or result.get("handle")):
                        info = result
                        break
                if info:
                    break
            cache_set(cache_key, info, ttl=86400)   # cache hit OR miss for 24h

        if info:
            shop_handle = info.get("handle", "")
            online_url  = info.get("online_url", "")
            if not p["image_url"]:
                p["image_url"] = info.get("image_url", "") or ""
            if not p["product_url"]:
                # Use Shopify's own onlineStoreUrl if available — handles
                # any store (TDO/WDO/KOS/IM) correctly. Fall back to TDO
                # storefront URL pattern if only handle is known.
                p["product_url"] = online_url or (
                    f"{_TDO_STOREFRONT_BASE}{shop_handle}" if shop_handle else ""
                )

    return enriched


@router.get("/overview")
async def get_ads_overview(
    start: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    end: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    user: dict = Depends(require_dashboard_feature("ads", "can_feature_ads_refresh")),
):
    """
    Top-level Ads dashboard payload — KPIs, trend, sparklines, channels,
    locations, funnel, revenue by platform.

    All metrics are real GA4 data. No spend, ROAS, CPA or CTR.
    Performance: 8 GA4 calls run in parallel via ThreadPoolExecutor.
    Result cached in Redis for 5 minutes per date range.
    """
    start_d, end_d = _daterange(start, end)
    days = (end_d - start_d).days + 1

    prev_end_d   = start_d - timedelta(days=1)
    prev_start_d = prev_end_d - timedelta(days=days - 1)

    # ── Redis cache check (5-minute TTL) ─────────────────────
    cache_key = f"ads:overview:{start_d}:{end_d}"
    cached = cache_get(cache_key)
    if cached is not None:
        print(f"[Ads/Overview] Cache hit for {start_d}:{end_d}")
        return cached

    # ── 8 GA4 calls in parallel — wall time = slowest single call ─
    with ThreadPoolExecutor(max_workers=8) as pool:
        f_curr      = pool.submit(fetch_paid_kpis,           start_d,      end_d)
        f_prev      = pool.submit(fetch_paid_kpis,           prev_start_d, prev_end_d)
        f_trend     = pool.submit(fetch_paid_daily_trend,    start_d,      end_d)
        f_channels  = pool.submit(fetch_paid_channels,       start_d,      end_d)
        f_locations = pool.submit(fetch_paid_locations,      start_d,      end_d, 5)
        f_user_curr = pool.submit(fetch_paid_user_breakdown, start_d,      end_d)
        f_user_prev = pool.submit(fetch_paid_user_breakdown, prev_start_d, prev_end_d)
        f_products  = pool.submit(fetch_paid_top_products,   start_d,      end_d, 10)

    ga_curr         = f_curr.result()
    ga_prev         = f_prev.result()
    ga_trend        = f_trend.result()
    ga_channels_raw = f_channels.result()
    ga_locations    = f_locations.result()
    user_curr       = f_user_curr.result()
    user_prev       = f_user_prev.result()
    top_products    = f_products.result()

    # Funnel needs sessions_top from ga_curr — runs after pool since it
    # uses the sessions count for the top stage display value.
    funnel = fetch_paid_funnel(
        start_d, end_d,
        sessions_top=ga_curr["sessions"],
        purchase_count_fallback=ga_curr["transactions"],
    )

    # ── Revenue / orders ──────────────────────────────────────
    revenue_curr = ga_curr["revenue"]
    revenue_prev = ga_prev["revenue"]
    orders_curr  = ga_curr["transactions"]
    orders_prev  = ga_prev["transactions"]
    aov_curr     = round(revenue_curr / orders_curr, 2) if orders_curr else 0.0

    delta_label = f"vs prev {days} days"

    # ── Compute all real derived metrics first ─────────────────
    sessions_curr  = ga_curr["sessions"]
    sessions_prev  = ga_prev["sessions"]
    conv_rate_curr = round(orders_curr / sessions_curr * 100, 2) if sessions_curr else 0.0
    conv_rate_prev = round(orders_prev / sessions_prev * 100, 2) if sessions_prev else 0.0
    aov_prev       = round(revenue_prev / orders_prev, 2)        if orders_prev   else 0.0

    # ── Primary KPI cards — all real GA4, no spend/ROAS/CPA ───
    kpis = {
        "total_revenue": {"value": revenue_curr,   "delta_pct": _pct_delta(revenue_curr,   revenue_prev),   "delta_label": delta_label},
        "total_orders":  {"value": orders_curr,    "delta_pct": _pct_delta(orders_curr,    orders_prev),    "delta_label": delta_label},
        "conv_rate":     {"value": conv_rate_curr, "delta_pct": _pct_delta(conv_rate_curr, conv_rate_prev), "delta_label": delta_label},
        "aov":           {"value": aov_curr,       "delta_pct": _pct_delta(aov_curr,       aov_prev),       "delta_label": delta_label},
    }

    # ── Secondary KPI strip — all real GA4 metrics ───────────

    returning_curr = (
        round(user_curr["returning_users"] / user_curr["total_users"] * 100, 1)
        if user_curr["total_users"] else 0.0
    )
    returning_prev = (
        round(user_prev["returning_users"] / user_prev["total_users"] * 100, 1)
        if user_prev["total_users"] else 0.0
    )

    extra_kpis = {
        "sessions_from_ads":    {"value": sessions_curr,                    "delta_pct": _pct_delta(sessions_curr,                    sessions_prev),                    "delta_label": delta_label},
        "returning_rate":       {"value": returning_curr,                   "delta_pct": _pct_delta(returning_curr,                   returning_prev),                   "delta_label": delta_label},
        "engagement_rate":      {"value": user_curr["engagement_rate"],     "delta_pct": _pct_delta(user_curr["engagement_rate"],     user_prev["engagement_rate"]),     "delta_label": delta_label},
        "avg_session_duration": {"value": user_curr["avg_session_duration"],"delta_pct": _pct_delta(user_curr["avg_session_duration"],user_prev["avg_session_duration"]),"delta_label": delta_label},
    }

    user_breakdown = {
        "new_users":            user_curr["new_users"],
        "returning_users":      user_curr["returning_users"],
        "total_users":          user_curr["total_users"],
        "engagement_rate":      user_curr["engagement_rate"],
        "avg_session_duration": user_curr["avg_session_duration"],
    }

    # ── Trend: GA4 daily revenue + sessions (no fake spend) ─────
    trend: list[dict] = [
        {
            "date":     row["date"],
            "revenue":  round(row["revenue"], 2),
            "sessions": row.get("sessions", 0),
        }
        for row in ga_trend
    ]

    # ── Sparkline KPIs (conversions + sessions only — CTR removed) ─
    conv_series    = [{"date": r["date"], "value": r.get("transactions", 0)} for r in ga_trend] if ga_trend else []
    session_series = [{"date": r["date"], "value": r.get("sessions", 0)}     for r in ga_trend] if ga_trend else []

    sparkline_kpis = {
        "conversions": {"value": orders_curr,    "series": conv_series},
        "sessions":    {"value": sessions_curr,  "series": session_series},
    }

    # ── Revenue by channel (platform breakdown) ───────────────
    # fetch_paid_channels already returns revenue per channel — expose it
    # so the frontend can show revenue bifurcation by platform.
    total_ch_revenue = sum(c.get("revenue", 0) for c in ga_channels_raw) or 1
    revenue_by_channel = [
        {
            "name":         c["name"],
            "revenue":      round(c.get("revenue", 0), 2),
            "revenue_pct":  round(c.get("revenue", 0) / total_ch_revenue * 100, 1),
            "sessions":     c["sessions"],
            "sessions_pct": c["pct"],
            "color":        _CHANNEL_COLORS.get(c["name"], "#a855f7"),
        }
        for c in ga_channels_raw[:6]
        if c.get("revenue", 0) > 0 or c["sessions"] > 0
    ]

    # ── Channels: session % only (kept for legacy channel donut) ─
    top_channels = [
        {
            "name":  c["name"],
            "pct":   c["pct"],
            "color": _CHANNEL_COLORS.get(c["name"], "#a855f7"),
        }
        for c in ga_channels_raw[:6]
    ]

    # ── Locations: GA4 city dimension ─────────────────────────
    top_locations = [
        {"name": l["name"], "sessions": l["sessions"], "pct": int(l["pct"])}
        for l in ga_locations
    ]

    result = {
        "date_range":         {"start": start_d.isoformat(), "end": end_d.isoformat()},
        "kpis":               kpis,
        "extra_kpis":         extra_kpis,
        "trend":              trend,
        "sparkline_kpis":     sparkline_kpis,
        "top_channels":       top_channels,
        "revenue_by_channel": revenue_by_channel,
        "top_locations":      top_locations,
        "funnel":             funnel,
        "top_products":       top_products,
        "user_breakdown":     user_breakdown,
        "data_sources": {
            "ga4_connected": bool(ga_curr["sessions"] or ga_trend),
        },
    }

    # ── Cache for 5 minutes — warm loads return in ~2ms ──────
    cache_set(cache_key, result, ttl=300)
    return result


@router.get("/audit")
async def get_ads_audit(
    start: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    end: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    user: dict = Depends(require_section("ads")),
):
    """
    Audit endpoint — conversion tracking, SEO alignment, international localization.
    All metrics are real GA4 data. No spend/ROAS (those need Google Ads API).
    """
    start_d, end_d = _daterange(start, end)
    return run_ads_audit(start_d, end_d)


@router.get("/insights")
async def get_ads_insights(
    start: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    end: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    user: dict = Depends(require_section("ads")),
):
    """
    AI Insights — 9 data-driven insights + health score powered by GA4 + SerpAPI + OpenAI.
    Results are cached in Redis for 10 minutes per date range.
    """
    from services.ads.ads_insights_service import generate_ads_insights
    start_d, end_d = _daterange(start, end)
    return generate_ads_insights(start_d, end_d)


# ────────────────────────────────────────────────────────────────
# Diagnostic — what event names actually exist in GA4?
# ────────────────────────────────────────────────────────────────


@router.get("/diagnose-events")
async def diagnose_events(
    start: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    end: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    user: dict = Depends(require_section("ads")),
):
    """
    Returns the top 30 GA4 event names firing from paid traffic in the date
    range, with counts. Use this when the Conversion Funnel widget shows zeros
    to discover what the user's actual event names are.

    Example: a property using Meta Pixel forwarding might show `ViewContent`
    instead of the standard GA4 `view_item` — update the alias list in
    `services/ads_service.py:_FUNNEL_STAGE_ALIASES` accordingly.
    """
    start_d, end_d = _daterange(start, end)
    events = diagnose_paid_event_names(start_d, end_d, limit=30)
    return {
        "date_range": {"start": start_d.isoformat(), "end": end_d.isoformat()},
        "events":     events,
        "total":      len(events),
    }


# ────────────────────────────────────────────────────────────────
# Campaign Breakdown — second sub-section of the Ads page.
# ────────────────────────────────────────────────────────────────


@router.get("/campaigns")
async def list_campaigns(
    start: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    end: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    user: dict = Depends(require_section("ads")),
):
    """
    List paid campaigns active in the date range. Used to populate the campaign
    selector on the Campaign Breakdown tab. Empty list if no campaigns are
    UTM-tagged in GA4.
    """
    start_d, end_d = _daterange(start, end)
    campaigns = fetch_paid_campaigns(start_d, end_d, limit=50)
    return {
        "date_range":  {"start": start_d.isoformat(), "end": end_d.isoformat()},
        "campaigns":   campaigns,
        "utm_tagged":  len(campaigns) > 0,
    }


@router.get("/campaign")
async def get_campaign_breakdown(
    name: str = Query(..., description="Campaign name (utm_campaign value)"),
    start: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    end: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    user: dict = Depends(require_section("ads")),
):
    """
    Full Campaign Breakdown payload for a single campaign — KPIs, top/burn ads,
    best-selling products, sales-by-product chart data.

    Per-ad performance ("Top Performing Ads" / "Underperforming Ads") relies on
    `utm_content` being set per ad — empty list otherwise.
    """
    start_d, end_d = _daterange(start, end)
    days = (end_d - start_d).days + 1
    prev_end_d = start_d - timedelta(days=1)
    prev_start_d = prev_end_d - timedelta(days=days - 1)

    # ── Current + prior-period KPIs ──────────────────────────
    kpi_curr = fetch_campaign_kpis(name, start_d, end_d)
    kpi_prev = fetch_campaign_kpis(name, prev_start_d, prev_end_d)

    revenue_curr = kpi_curr["revenue"]
    revenue_prev = kpi_prev["revenue"]
    orders_curr  = kpi_curr["transactions"]
    orders_prev  = kpi_prev["transactions"]

    sessions_curr = kpi_curr["sessions"]
    sessions_prev = kpi_prev["sessions"]
    conv_rate_curr = round(orders_curr / sessions_curr * 100, 2) if sessions_curr else 0.0
    conv_rate_prev = round(orders_prev / sessions_prev * 100, 2) if sessions_prev else 0.0

    delta_label = f"vs prev {days} days"
    kpis = {
        "total_revenue": {"value": revenue_curr,   "delta_pct": _pct_delta(revenue_curr,   revenue_prev),   "delta_label": delta_label},
        "total_orders":  {"value": orders_curr,    "delta_pct": _pct_delta(orders_curr,    orders_prev),    "delta_label": delta_label},
        "conv_rate":     {"value": conv_rate_curr, "delta_pct": _pct_delta(conv_rate_curr, conv_rate_prev), "delta_label": delta_label},
    }

    # ── Per-ad performance (top + burn) ──────────────────────
    # Strategy:
    #   1. Try GA4 `sessionManualAdContent` (utm_content) — gives true per-ad ID.
    #   2. If empty (campaign not utm_content-tagged), fall back to landing pages —
    #      different ads usually point to different URLs, so it's a useful proxy.
    #
    # Same split rule applies to both: top/bottom should never overlap.
    ads = fetch_campaign_ads(name, start_d, end_d, limit=10)
    fallback_type: str | None = None  # null when utm_content data exists

    if not ads:
        landing = fetch_campaign_landing_pages(name, start_d, end_d, limit=10)
        # Reshape landing pages into the same {ad_content, sessions, revenue, transactions}
        # shape the frontend already knows how to render, with the page path in `ad_content`.
        ads = [
            {
                "ad_content":   row["landing_page"],
                "sessions":     row["sessions"],
                "revenue":      row["revenue"],
                "transactions": row["transactions"],
            }
            for row in landing
        ]
        fallback_type = "landing_page" if ads else None
    else:
        fallback_type = "utm_content"

    n = len(ads)
    if n >= 6:
        top_ads, burn_ads = ads[:3], ads[-3:]
    elif n >= 4:
        half = n // 2
        top_ads, burn_ads = ads[:half], ads[-half:]
    else:
        # 1–3 entries: show all as Top; Burn list empty (nothing to flag).
        top_ads, burn_ads = ads, []

    # ── Products ─────────────────────────────────────────────
    products = fetch_campaign_top_products(name, start_d, end_d, limit=6)
    products = _enrich_products_with_store_info(products)

    # ── Revenue by channel — filtered to THIS campaign only ──
    channel_revenue = [
        {**ch, "color": _CHANNEL_COLORS.get(ch["name"], "#a855f7")}
        for ch in fetch_campaign_channel_revenue(name, start_d, end_d)
    ]

    return {
        "campaign":          name,
        "date_range":        {"start": start_d.isoformat(), "end": end_d.isoformat()},
        "kpis":              kpis,
        "top_ads":           top_ads,
        "burn_ads":          burn_ads,
        "ads_total":         n,
        "ads_fallback_type": fallback_type,
        "products":          products,
        "channel_revenue":   channel_revenue,
        "data_sources": {
            "ga4_connected":      bool(kpi_curr["sessions"]),
            "utm_content_tagged": fallback_type == "utm_content",
        },
    }


@router.get("/campaign-meta-hierarchy")
async def get_campaign_meta_hierarchy_route(
    name: str = Query(..., description="Campaign name to match against Meta campaign_name"),
    start: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    end: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    user: dict = Depends(require_section("ads")),
):
    """Meta Ads Manager-style hierarchy for one campaign: ad sets → ads → placements."""
    from services.ads.meta_ads_service import get_campaign_meta_hierarchy

    start_d, end_d = _daterange(start, end)
    return get_campaign_meta_hierarchy(name, start_d.isoformat(), end_d.isoformat())


@router.get("/campaign-meta-hierarchy/export")
async def export_campaign_meta_hierarchy(
    name: str = Query(..., description="Campaign name to match against Meta campaign_name"),
    start: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    end: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    adset_id: str | None = Query(None, description="Filter export by specific Ad Set ID"),
    ad_id: str | None = Query(None, description="Filter export by specific Ad ID"),
    user: dict = Depends(require_section("ads")),
):
    """Export complete campaign, ad sets, ads, placements, landing pages, and demographics to Excel."""
    from services.ads.meta_ads_service import get_campaign_meta_hierarchy
    from fastapi.responses import Response
    import openpyxl
    from openpyxl.styles import Font, PatternFill, Alignment
    from openpyxl.utils import get_column_letter
    import io

    start_d, end_d = _daterange(start, end)
    data = get_campaign_meta_hierarchy(name, start_d.isoformat(), end_d.isoformat())

    wb = openpyxl.Workbook()
    default_sheet = wb.active
    wb.remove(default_sheet)

    # 1. Campaign Overview Sheet
    ws_ov = wb.create_sheet(title="Campaign Overview")
    ws_ov.views.sheetView[0].showGridLines = True
    ws_ov.append(["Campaign Name", name])
    ws_ov.append(["Date Range", f"{start_d} to {end_d}"])
    ws_ov.append([])
    ws_ov.append(["Ad Set", "Ad Name", "Spend", "Impressions", "Clicks", "Purchases", "ROAS"])

    # 2. Ad Placements Sheet
    ws_pl = wb.create_sheet(title="Ad Placements")
    ws_pl.views.sheetView[0].showGridLines = True
    ws_pl.append(["Ad Name", "Channel", "Position", "Spend", "Impressions", "Clicks", "Purchases", "ROAS"])

    # 3. GA4 Page Visits Sheet
    ws_ga = wb.create_sheet(title="GA4 Page Visits")
    ws_ga.views.sheetView[0].showGridLines = True
    ws_ga.append(["Ad Name", "Landing Page", "Sessions", "Revenue", "Transactions", "Stock Status"])

    # 4. Demographics Sheet
    ws_dm = wb.create_sheet(title="Demographics")
    ws_dm.views.sheetView[0].showGridLines = True
    ws_dm.append(["Ad Name", "Age Group", "Female Spend", "Male Spend", "Other Spend", "Female Purchases", "Male Purchases", "Other Purchases"])

    for adset in data.get("ad_sets", []):
        adset_id_val = str(adset.get("id") or "")
        if adset_id and adset_id_val != adset_id:
            continue
        adset_name = adset.get("name")
        for ad in adset.get("ads", []):
            ad_id_val = str(ad.get("id") or "")
            if ad_id and ad_id_val != ad_id:
                continue
            ad_name = ad.get("name")
            ws_ov.append([
                adset_name,
                ad_name,
                ad.get("spend", 0),
                ad.get("impressions", 0),
                ad.get("clicks", 0),
                ad.get("purchases", 0),
                ad.get("roas", 0)
            ])
            for p in ad.get("placements", []):
                p_roas = p.get("purchase_value", 0) / p.get("spend", 1) if p.get("spend", 0) > 0 else 0
                ws_pl.append([
                    ad_name,
                    p.get("channel"),
                    p.get("position"),
                    p.get("spend"),
                    p.get("impressions"),
                    p.get("clicks"),
                    p.get("purchases"),
                    round(p_roas, 2)
                ])
            for lp in ad.get("ga4_landing_pages", []):
                inv = lp.get("inventory")
                stock_str = "Out of Stock" if inv is not None and inv <= 0 else (f"Stock: {inv}" if inv is not None else "Unknown")
                ws_ga.append([
                    ad_name,
                    lp.get("landing_page"),
                    lp.get("sessions"),
                    lp.get("revenue"),
                    lp.get("transactions"),
                    stock_str
                ])
            demo = ad.get("demographics", {})
            age_groups = demo.get("age_groups", {})
            for age, info in age_groups.items():
                ws_dm.append([
                    ad_name,
                    age,
                    info.get("female", 0),
                    info.get("male", 0),
                    info.get("other", 0),
                    info.get("female_purchases", 0),
                    info.get("male_purchases", 0),
                    info.get("other_purchases", 0)
                ])

    header_fill = PatternFill(start_color="1F4E78", end_color="1F4E78", fill_type="solid")
    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")

    for ws in [ws_ov, ws_pl, ws_ga, ws_dm]:
        start_row = 4 if ws == ws_ov else 1
        for col in range(1, ws.max_column + 1):
            cell = ws.cell(row=start_row, column=col)
            cell.fill = header_fill
            cell.font = header_font
            cell.alignment = Alignment(horizontal="center", vertical="center")
        for col in ws.columns:
            max_len = max(len(str(cell.value or '')) for cell in col)
            col_letter = get_column_letter(col[0].column)
            ws.column_dimensions[col_letter].width = max(max_len + 3, 10)

    out = io.BytesIO()
    wb.save(out)
    out.seek(0)

    filename = f"Campaign_Ads_Export_{name.replace(' ', '_')}.xlsx"
    return Response(
        content=out.read(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-cache"
        }
    )


@router.get("/audit.xlsx")
async def export_ads_audit_xlsx(
    start: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    end: str | None = Query(None, description="YYYY-MM-DD inclusive"),
    user: dict = Depends(require_section("ads")),
):
    """
    Generate and return the Ads exception board XLSX file.
    """
    from fastapi.responses import Response
    from services.ads.ads_audit_service import run_ads_audit
    from services.ads.ads_audit_xlsx_service import build_ads_audit_xlsx

    start_d, end_d = _daterange(start, end)
    audit_data = run_ads_audit(start_d, end_d)
    
    xlsx_bytes = build_ads_audit_xlsx(audit_data)
    
    filename = f"Ads_Audit_Report_{end_d.isoformat()}.xlsx"
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-cache"
        }
    )


