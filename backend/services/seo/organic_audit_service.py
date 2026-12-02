"""
SEO Organic Audit Service.
Surfaces what is BAD in your organic SEO performance using GA4 + local product DB.

Product inventory/status/image data comes from data.db products to avoid Shopify API latency.
Exact selected-window order revenue still uses Shopify Orders API until order lines are synced locally.
Parallel fetches via ThreadPoolExecutor.
Redis cache: 30 minutes per date range.

The 10 problem categories surfaced:
  1. Traffic leak pages      — organic sessions but zero revenue
  2. Declining pages         — lost ranking signals
  3. Collection health       — category pages not ranking
  4. Organic funnel          — where visitors drop off
  5. Mobile performance gap  — mobile converts worse than desktop
  6. Blog performance        — which content is working
  7. Low engagement          — visitors leave in <30s
  8. International waste     — countries sending traffic but not converting
  9. Out-of-stock ranked     — Shopify: OOS pages getting organic traffic
 10. Zero-traffic products   — Shopify: active products with 0 organic clicks
"""
from __future__ import annotations

import sqlite3
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from urllib.parse import urljoin

from config import settings
from redis_cache import cache_get, cache_set

_ORGANIC_AUDIT_TTL    = 30 * 60   # 30 minutes
_ORGANIC_AUDIT_AI_TTL = _ORGANIC_AUDIT_TTL   # always equals audit TTL — change once, applies to both

try:
    import openai as _openai_mod
    _OPENAI_AVAILABLE = True
except ImportError:
    _OPENAI_AVAILABLE = False


def is_openai_configured() -> bool:
    return _OPENAI_AVAILABLE and bool(settings.OPENAI_API_KEY)


def _safe(fn, *args, **kwargs):
    """Run a function and return its result or a safe default on error."""
    try:
        return fn(*args, **kwargs)
    except Exception as e:
        print(f"[OrganicAudit] {fn.__name__} failed: {e}")
        return None


_PRODUCT_DB_CACHE_KEY = "seo:product_db:TDO:v1"
_PRODUCT_DB_CACHE_TTL = 3600
_LIVE_404_VERIFY_LIMIT = 80
_STOREFRONT_BASE = "https://www.thedressoutlet.com"


def _product_handle_from_url(url: str) -> str:
    if "/products/" not in (url or ""):
        return ""
    return url.split("/products/")[-1].split("?")[0].rstrip("/")


def _load_product_db_map(store_name: str = "TDO") -> dict[str, dict]:
    """Load product inventory/status/image data from local data.db products table."""
    cached = cache_get(_PRODUCT_DB_CACHE_KEY)
    if cached is not None:
        return cached

    products: dict[str, dict] = {}
    try:
        conn = sqlite3.connect(settings.DATA_DB_PATH)
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            """
            SELECT handle, title, status, total_inventory, image_url, price,
                   compare_at_price, vendor, product_type, updated_at
            FROM products
            WHERE lower(store_name) = lower(?) AND handle IS NOT NULL AND handle != ''
            """,
            (store_name,),
        ).fetchall()
        conn.close()

        for row in rows:
            handle = (row["handle"] or "").strip()
            if not handle:
                continue
            products[handle] = {
                "handle": handle,
                "title": row["title"] or handle,
                "status": (row["status"] or "").lower(),
                "inventory": int(row["total_inventory"] or 0),
                "image_url": row["image_url"],
                "price": row["price"],
                "compare_at_price": row["compare_at_price"],
                "vendor": row["vendor"],
                "product_type": row["product_type"],
                "updated_at": row["updated_at"],
            }
        cache_set(_PRODUCT_DB_CACHE_KEY, products, ttl=_PRODUCT_DB_CACHE_TTL)
        print(f"[ProductDB] Loaded {len(products)} products from data.db")
        return products
    except Exception as e:
        print(f"[ProductDB] load failed: {e}")
        return {}


def _verify_live_404_pages(pages_404: list[dict]) -> tuple[list[dict], list[dict]]:
    """Split GA4 historical 404s into active vs resolved by checking current URL status."""
    if not pages_404:
        return [], []

    import requests

    active: list[dict] = []
    resolved: list[dict] = []
    to_check = pages_404[:_LIVE_404_VERIFY_LIMIT]
    overflow = pages_404[_LIVE_404_VERIFY_LIMIT:]

    def _check(page: dict) -> dict:
        url = page.get("url") or "/"
        full_url = url if str(url).startswith("http") else urljoin(_STOREFRONT_BASE, url)
        result = {**page, "checked_url": full_url, "current_status": None, "resolved": False}
        try:
            # HEAD is fast but some storefront/CDN paths reject it; fallback to GET.
            resp = requests.head(full_url, allow_redirects=True, timeout=8)
            if resp.status_code in (405, 403) or resp.status_code >= 500:
                resp = requests.get(full_url, allow_redirects=True, timeout=10, stream=True)
            status = int(resp.status_code)
            result["current_status"] = status
            result["final_url"] = resp.url
            result["resolved"] = status < 400 and "/404" not in resp.url.lower()
        except Exception as e:
            result["live_check_error"] = str(e)
        return result

    with ThreadPoolExecutor(max_workers=8) as pool:
        for page in pool.map(_check, to_check):
            if page.get("resolved"):
                resolved.append(page)
            else:
                active.append(page)

    # If there are more historical 404 rows than the safety limit, keep overflow
    # active rather than hiding unverified problems.
    active.extend({**p, "current_status": None, "resolved": False, "not_checked": True} for p in overflow)
    print(f"[404Verify] historical={len(pages_404)} active={len(active)} resolved={len(resolved)}")
    return active, resolved


def _health_score(data: dict) -> int:
    """
    0–100 score. Each issue category has a hard cap so the total can never
    exceed 100 points of deduction even when every category is maxed out.

    Budget allocation (sums to exactly 100):
      404 errors       → 18 pts
      Traffic leaks    → 14 pts
      Declining pages  → 14 pts
      Mobile gap       → 12 pts
      Cart abandonment → 10 pts
      Low ATC          →  8 pts
      Intl waste       →  8 pts
      Low engagement   →  6 pts
      OOS ranked       →  5 pts
      Dead collections →  5 pts
      Total            → 100 pts
    """
    leaks      = data.get("traffic_leaks", [])
    declining  = data.get("declining_pages", [])
    device     = data.get("device_breakdown", {})
    intl       = data.get("international", [])
    oos        = data.get("out_of_stock_ranked", [])
    colls      = data.get("collection_health", [])
    low_eng    = data.get("low_engagement", [])
    low_atc    = data.get("low_atc_products", [])
    pages_404  = data.get("pages_404", [])
    yoy        = data.get("yoy_trend", {})
    cart_ab    = data.get("cart_abandonment", {})

    deductions = []

    # 404 errors — each wasted ranking signal (cap 18)
    deductions.append(("404 errors",       min(len(pages_404) * 3, 18)))

    # Traffic leaks — sessions with $0 revenue (cap 14)
    deductions.append(("traffic leaks",    min(len(leaks) * 1, 14)))

    # Declining pages — weighted by drop severity (cap 14)
    dec_pts = sum(5 if p.get("pct_change", 0) < -50 else 2 for p in declining)
    deductions.append(("declining pages",  min(dec_pts, 14)))

    # Mobile gap — mobile converts < 50% of desktop (cap 12)
    mob_conv  = device.get("mobile",  {}).get("conv_rate", 0)
    desk_conv = device.get("desktop", {}).get("conv_rate", 1)
    if desk_conv > 0 and mob_conv / desk_conv < 0.5:
        gap_ratio = 1 - mob_conv / desk_conv          # e.g. 0.51
        deductions.append(("mobile gap",   min(round(gap_ratio * 12), 12)))
    else:
        deductions.append(("mobile gap",   0))

    # Cart abandonment (cap 10)
    ab_pct = cart_ab.get("abandonment_rate_pct", 0) or 0
    if ab_pct > 80:
        deductions.append(("cart abandon", 10))
    elif ab_pct > 60:
        deductions.append(("cart abandon", 5))
    else:
        deductions.append(("cart abandon", 0))

    # Low ATC products (cap 8)
    deductions.append(("low ATC",          min(len(low_atc), 8)))

    # International waste — 100+ sessions, <0.3% conv (cap 8)
    waste = [c for c in intl if c.get("sessions", 0) > 100 and c.get("conv_rate", 0) < 0.3]
    deductions.append(("intl waste",       min(len(waste) * 2, 8)))

    # Low engagement pages (cap 6)
    deductions.append(("low engagement",   min(len(low_eng), 6)))

    # OOS ranked (cap 5)
    deductions.append(("oos ranked",       min(len(oos) * 2, 5)))

    # Dead collections (cap 5)
    dead_colls = [c for c in colls if c.get("sessions", 0) == 0]
    deductions.append(("dead collections", min(len(dead_colls), 5)))

    total = sum(v for _, v in deductions)
    score = max(0, min(100, round(100 - total)))

    # Debug log
    detail = ", ".join(f"{k}=-{v}" for k, v in deductions if v > 0)
    print(f"[HealthScore] {score}/100 | {detail}")
    return score


def _shopify_headers_and_base(store_name: str = "TDO") -> tuple[dict, str]:
    """Return (headers, base_url) for direct Shopify REST calls."""
    from services.shopify_service import get_creds_with_valid_token
    creds = get_creds_with_valid_token(store_name)
    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    base = f"https://{creds['shop_domain']}/admin/api/{api_version}"
    headers = {"X-Shopify-Access-Token": creds["access_token"]}
    return headers, base


def _shopify_next_url(link_header: str) -> str | None:
    """Extract the next-page URL from a Shopify Link response header.
    Extracted from the 3 places this identical loop was copy-pasted."""
    for part in link_header.split(","):
        if 'rel="next"' in part:
            return part.strip().split(";")[0].strip().strip("<>")
    return None


def _warm_shopify_caches_async() -> None:
    """
    Backward-compatible cache warmer route.
    Product data now comes from data.db, so warming is a fast SQLite read.
    """
    import threading

    def _run() -> None:
        print("[ProductDB] Background warm started...")
        _load_product_db_map()
        print("[ProductDB] Background warm complete.")

    t = threading.Thread(target=_run, daemon=True, name="product-db-cache-warm")
    t.start()


def _get_oos_with_organic(organic_product_sessions: dict, start_date: str = "", end_date: str = "") -> tuple[list[dict], dict[str, dict]]:
    """
    Find ALL organic-traffic products that are out of stock.
    No cache. Covers ALL pages in organic_product_sessions (up to 2000 products).

    Uses local data.db products table instead of live Shopify GraphQL.
    """
    if not organic_product_sessions:
        return [], {}

    # Build handle → (url, sessions) for all organic product URLs
    handle_sessions: dict[str, tuple[str, int]] = {}
    for url, sessions in organic_product_sessions.items():
        if "/products/" not in url or sessions < 1:
            continue
        handle = url.split("/products/")[-1].split("?")[0].rstrip("/")
        if handle:
            existing = handle_sessions.get(handle)
            if existing is None or sessions > existing[1]:
                handle_sessions[handle] = (url, sessions)

    if not handle_sessions:
        return [], {}

    product_map = _load_product_db_map()
    oos_items: list[dict] = []
    full_inv_map: dict[str, dict] = {}

    for handle, (url_path, sessions) in handle_sessions.items():
        rec = product_map.get(handle)
        if not rec:
            continue
        inv = int(rec.get("inventory") or 0)
        full_inv_map[handle] = {
            "inventory": inv,
            "image_url": rec.get("image_url"),
            "status": rec.get("status", ""),
            "title": rec.get("title") or handle,
        }
        if inv <= 0:
            oos_items.append({
                "url": url_path,
                "handle": handle,
                "title": rec.get("title") or handle,
                "sessions": sessions,
                "inventory": inv,
                "image_url": rec.get("image_url"),
                "status": rec.get("status", ""),
                "in_stock": False,
            })

    oos_items.sort(key=lambda x: x["sessions"], reverse=True)
    print(f"[OOS] data.db check: {len(oos_items)} OOS, {len(full_inv_map)} inventory records")
    return oos_items, full_inv_map


def _get_zero_traffic_products(organic_product_sessions: dict) -> list[dict]:
    """
    Active products with zero organic sessions from local data.db.

    Returns products sorted by title — all products with 0 organic sessions.
    """
    try:
        all_products = _load_product_db_map()
        organic_handles = {
            _product_handle_from_url(url)
            for url in organic_product_sessions.keys()
            if _product_handle_from_url(url)
        }
        zero = []
        for handle, prod in all_products.items():
            if not handle:
                continue
            if (prod.get("status") or "").lower() != "active":
                continue
            url = f"/products/{handle}"
            if handle not in organic_handles:
                zero.append({
                    "url": url,
                    "title": prod.get("title") or handle,
                    "inventory": prod.get("inventory"),
                    "image_url": prod.get("image_url"),
                })

        print(f"[ZeroTraffic] {len(zero)} products with zero organic sessions")
        return sorted(zero, key=lambda x: x.get("title") or "")

    except Exception as e:
        print(f"[OrganicAudit] zero-traffic lookup failed: {e}")
        return []


def run_organic_audit(start_date: str, end_date: str) -> dict:
    """
    Run the full organic SEO audit for the given date range.
    All GA4 calls run in parallel via ThreadPoolExecutor.
    Result cached 30 minutes in Redis.

    Returns the full audit payload including health_score.
    """
    cache_key = f"seo:organic_audit:{start_date}:{end_date}"
    cached = cache_get(cache_key)
    if cached is not None:
        print(f"[OrganicAudit] Cache hit {start_date}:{end_date}")
        return cached

    from services.ga4_service import (
        fetch_organic_traffic_leaks,
        fetch_organic_declining_pages,
        fetch_organic_session_duration,
        fetch_organic_by_device,
        fetch_organic_by_country,
        fetch_organic_blog_performance,
        fetch_organic_bounce_rate,
        fetch_organic_atc_rate_by_product,
        fetch_organic_404_pages,
        fetch_top_organic_collections,
        fetch_top_organic_products,
        fetch_seo_events,
        fetch_seo_overview,
        fetch_organic_yoy_trend,
        fetch_organic_single_page_sessions,
        fetch_organic_cart_abandonment,
        fetch_organic_new_vs_returning,
    )

    # ── All GA4 + Shopify calls in parallel (18 workers) ──────────────────
    with ThreadPoolExecutor(max_workers=18) as pool:
        f_leaks       = pool.submit(_safe, fetch_organic_traffic_leaks,         start_date, end_date)
        f_declining   = pool.submit(_safe, fetch_organic_declining_pages,       start_date, end_date)
        f_duration    = pool.submit(_safe, fetch_organic_session_duration,      start_date, end_date)
        f_device      = pool.submit(_safe, fetch_organic_by_device,             start_date, end_date)
        f_country     = pool.submit(_safe, fetch_organic_by_country,            start_date, end_date)
        f_blogs       = pool.submit(_safe, fetch_organic_blog_performance,       start_date, end_date, 420)
        f_bounce      = pool.submit(_safe, fetch_organic_bounce_rate,           start_date, end_date, 500)
        f_atc         = pool.submit(_safe, fetch_organic_atc_rate_by_product,   start_date, end_date, 500)
        f_404         = pool.submit(_safe, fetch_organic_404_pages,             start_date, end_date)
        f_colls       = pool.submit(_safe, fetch_top_organic_collections,        start_date, end_date, 700)
        f_products    = pool.submit(_safe, fetch_top_organic_products,           start_date, end_date, 2000)
        f_events      = pool.submit(_safe, fetch_seo_events,                    start_date, end_date)
        f_overview    = pool.submit(_safe, fetch_seo_overview,                  start_date, end_date)
        f_yoy         = pool.submit(_safe, fetch_organic_yoy_trend,             start_date, end_date)
        f_singlepage  = pool.submit(_safe, fetch_organic_single_page_sessions,  start_date, end_date)
        f_cart_aband  = pool.submit(_safe, fetch_organic_cart_abandonment,      start_date, end_date)
        f_new_ret     = pool.submit(_safe, fetch_organic_new_vs_returning,      start_date, end_date)
        # Shopify actual order revenue — replaces GA4 landing-page attribution
        f_shop_rev    = pool.submit(_safe, _fetch_shopify_product_revenue,      start_date, end_date)

    leaks        = f_leaks.result()      or []
    declining    = f_declining.result()  or []
    duration     = f_duration.result()   or []
    device       = f_device.result()     or {}
    country      = f_country.result()    or []
    blogs        = f_blogs.result()      or []
    bounce       = f_bounce.result()     or []
    atc_rates    = f_atc.result()        or []
    pages_404    = f_404.result()        or []
    colls_raw    = f_colls.result()      or []
    products_raw = f_products.result()   or []
    events       = f_events.result()     or {}
    overview     = f_overview.result()   or {}
    yoy_trend    = f_yoy.result()       or {}
    single_page  = f_singlepage.result() or []
    cart_aband   = f_cart_aband.result() or {}
    new_ret      = f_new_ret.result()    or {}
    shop_rev     = f_shop_rev.result()   or {}   # Shopify order revenue (all channels)

    active_404, resolved_404 = _verify_live_404_pages(pages_404)
    pages_404 = active_404

    curr = overview.get("current", {})

    # ── Revenue recovery estimates for traffic leaks ──────────────────────
    # Estimate revenue that COULD be recovered if these pages converted normally.
    # Formula: sessions × site_avg_conv_rate × site_avg_AOV
    site_sessions    = curr.get("sessions",     0)
    site_transactions= curr.get("transactions", 0)
    site_revenue     = curr.get("revenue",      0.0)
    site_conv_rate   = site_transactions / site_sessions if site_sessions else 0.0
    site_aov         = site_revenue / site_transactions  if site_transactions else 0.0

    leaks_enriched = []
    for leak in leaks:
        leak_sessions         = leak.get("sessions", 0)
        estimated_recovery    = round(leak_sessions * site_conv_rate * site_aov, 2)
        leaks_enriched.append({**leak, "estimated_revenue_recovery": estimated_recovery})
    leaks_enriched.sort(key=lambda x: x.get("estimated_revenue_recovery", 0), reverse=True)

    # ── Collection health — add status label ─────────────────────────────
    collection_health = []
    for c in colls_raw:
        sessions  = c.get("sessions", 0)
        conv_rate = c.get("conversion_rate", 0.0)
        if sessions == 0:
            status = "critical"     # not ranking at all — zero organic traffic
        elif sessions < 100:
            status = "warning"      # ranking but very low traffic
        else:
            status = "ok"           # collection is ranking and driving meaningful traffic
        # NOTE: GA4 never attributes revenue to collection pagePaths — buyers click through
        # to product pages and revenue is recorded there. Do NOT use conv_rate for collections.
        collection_health.append({
            "url":         c.get("url"),
            "sessions":    sessions,
            "revenue":     c.get("revenue", 0.0),
            "conv_rate":   conv_rate,
            "status":      status,
        })

    # ── Organic funnel ────────────────────────────────────────────────────
    # Note: view_item events can exceed sessions (one session = multiple product views).
    # Drop-off calculated between consecutive stages only.
    total_sessions = curr.get("sessions", 0)
    view_item  = events.get("view_item",   0)
    add_to_cart= events.get("add_to_cart", 0)
    purchases  = curr.get("transactions",  0)

    # ATC rate = add_to_cart / view_item (the real conversion signal)
    # Purchase rate = purchases / add_to_cart
    atc_rate_overall     = round(add_to_cart / view_item * 100, 1) if view_item else 0
    purchase_rate_overall= round(purchases / add_to_cart * 100, 1) if add_to_cart else 0

    funnel = [
        {"stage": "Organic Sessions",    "count": total_sessions, "drop_off_pct": 0.0,  "rate": None},
        {"stage": "Product Views",       "count": view_item,      "drop_off_pct": 0.0,  "rate": None,
         "note": "Can exceed sessions — 1 visitor views multiple products"},
        {"stage": "Add to Cart",         "count": add_to_cart,
         "drop_off_pct": round((view_item - add_to_cart) / view_item * 100, 1) if view_item else 0,
         "rate": atc_rate_overall,
         "rate_label": "ATC rate (atc/views)"},
        {"stage": "Purchase",            "count": purchases,
         "drop_off_pct": round((add_to_cart - purchases) / add_to_cart * 100, 1) if add_to_cart else 0,
         "rate": purchase_rate_overall,
         "rate_label": "Purchase rate (purchases/atc)"},
    ]

    # ── Shopify cross-references ──────────────────────────────────────────
    product_sessions = {p["url"]: p.get("sessions", 0) for p in products_raw if p.get("url")}
    oos_ranked, gql_inv_map = _get_oos_with_organic(product_sessions, start_date, end_date)
    # gql_inv_map = {handle: total_inventory} for all 2000 checked products
    # Passed to _enrich_page_issue_stock to avoid duplicate Shopify API calls
    zero_traffic  = _get_zero_traffic_products(product_sessions)

    # ── Mobile gap ────────────────────────────────────────────────────────
    mob  = device.get("mobile",  {})
    desk = device.get("desktop", {})
    mobile_gap = {
        "desktop_sessions": desk.get("sessions",  0),
        "desktop_conv":     desk.get("conv_rate", 0.0),
        "mobile_sessions":  mob.get("sessions",   0),
        "mobile_conv":      mob.get("conv_rate",  0.0),
        "gap_pct": round(
            (desk.get("conv_rate", 0) - mob.get("conv_rate", 0)) / desk.get("conv_rate", 1) * 100, 1
        ) if desk.get("conv_rate", 0) > 0 else 0.0,
    }

    # ── Collection dead zones — active collections with zero organic traffic ─
    collection_dead_zones = [
        c for c in collection_health if c["sessions"] == 0
    ]

    # ── Blog tier classification ──────────────────────────────────────────
    # Blog posts (/blogs/) never generate direct GA4 revenue — the sale is
    # attributed to the product page the customer visits after reading the blog.
    # Tier is based on sessions + engagement only, NOT revenue.
    # Product/collection pages still require revenue > 0 for WORKING tier.
    blogs_tiered = []
    for b in blogs:
        sessions     = b.get("sessions",     0)
        revenue      = b.get("revenue",      0.0)
        url          = b.get("url",          "")
        avg_duration = b.get("avg_duration_s", 0)
        is_blog      = "/blogs/" in url

        if is_blog:
            # Sessions-only tiering — blogs drive traffic, not direct revenue
            if sessions >= 200:
                tier = "WORKING"        # strong organic traffic driver
            elif sessions >= 50:
                tier = "LOW TRAFFIC"    # some traffic but needs improvement
            else:
                tier = "INVISIBLE"      # barely ranking
        else:
            # Product / collection pages — require revenue signal
            if sessions >= 200 and revenue > 0:
                tier = "WORKING"
            elif sessions >= 50:
                tier = "DEAD WEIGHT"
            else:
                tier = "INVISIBLE"

        blogs_tiered.append({**b, "tier": tier})

    # ── Summary counts ────────────────────────────────────────────────────
    total_est_recovery = round(sum(l.get("estimated_revenue_recovery", 0) for l in leaks_enriched), 2)
    summary = {
        "traffic_leaks_count":      len(leaks_enriched),
        "traffic_leaks_est_recovery": total_est_recovery,
        "declining_pages_count":    len(declining),
        "low_engagement_count":     len(duration),
        "zero_collection_count":    len(collection_dead_zones),
        "oos_ranked_count":         len(oos_ranked),
        "zero_traffic_prod_count":  len(zero_traffic),
        "mobile_gap_pct":           mobile_gap["gap_pct"],
        "intl_waste_count":         sum(1 for c in country if c.get("sessions", 0) > 100 and c.get("conv_rate", 0) < 0.3),
        "high_bounce_count":        len(bounce),
        "low_atc_count":            len(atc_rates),
        "pages_404_count":          len(pages_404),
        "resolved_404_count":       len(resolved_404),
        "single_page_count":        len(single_page),
        "cart_abandonment_pct":     cart_aband.get("abandonment_rate_pct", 0),
        "yoy_trend":                yoy_trend.get("trend", "unknown"),
        "yoy_pct_change":           yoy_trend.get("pct_change", 0),
    }

    result = {
        "date_range":            {"start": start_date, "end": end_date},
        "health_score":          0,   # computed below
        "summary":               summary,
        "pages_404":             pages_404,
        "resolved_404_pages":    resolved_404,
        "traffic_leaks":         leaks_enriched,
        "declining_pages":       declining,
        "collection_health":     collection_health,
        "collection_dead_zones": collection_dead_zones,
        "funnel":                funnel,
        "device_breakdown":      device,
        "mobile_gap":            mobile_gap,
        "blog_performance":      blogs_tiered,
        "low_engagement":        duration,
        "high_bounce_pages":     bounce,
        "low_atc_products":      atc_rates,
        "international":         country,
        "out_of_stock_ranked":   oos_ranked,
        "zero_traffic_products": zero_traffic,
        # ── New enhanced fields ──────────────────────────────────────
        "yoy_trend":             yoy_trend,
        "single_page_sessions":  single_page,
        "cart_abandonment":      cart_aband,
        "new_vs_returning":      new_ret,
        "site_avg_conv_rate":    round(site_conv_rate * 100, 2),
        "site_avg_aov":          round(site_aov, 2),
    }

    result["health_score"]      = _health_score(result)
    result["page_issue_report"] = build_page_issue_report(
        result, revenue_map=shop_rev, inv_map=gql_inv_map)

    # OOS is now checked live for all organic products — no backfill needed

    cache_set(cache_key, result, ttl=_ORGANIC_AUDIT_TTL)
    print(f"[OrganicAudit] Generated score={result['health_score']} "
          f"page_issues={len(result['page_issue_report'])} → cached")
    return result


# ── Per-page issue aggregation ────────────────────────────────────────────────

# Issue type → (label, severity, fix recommendation)
_ISSUE_META = {
    "404":          ("404 Error",          "critical", "Set up a 301 redirect to the closest matching in-stock page. Submit old URL to Google Search Console for removal."),
    "no_revenue":   ("No Revenue",         "critical", "Check price vs competitors. Improve product photos and description. Add size guide if apparel. Verify checkout isn't broken."),
    "oos":          ("Out of Stock",       "critical", "Restock immediately OR redirect to a similar in-stock product (301). Add a 'Notify Me' waitlist form to retain SEO value."),
    "declining":    ("Losing Rankings",    "critical", "Update product description and title with current keywords. Add internal links from collection pages. Check if accidentally redirected."),
    "high_bounce":  ("High Bounce Rate",   "warning",  "First product image or title doesn't match what the searcher expected. Rewrite title and use a lifestyle image as the hero photo."),
    "low_atc":      ("Low Add-to-Cart",    "warning",  "Price may be too high vs competitors. Add more product angles/photos, a size guide, and a stronger 'Add to Cart' CTA button."),
    "low_engagement":("Low Engagement",    "warning",  "Visitors leave in under 30 seconds — content mismatch with the ranking keyword. Check Google Search Console for the actual query."),
    "single_page":  ("Single-Page Exit",   "warning",  "Over 65% of visitors view this page and leave without clicking anything. Improve related products section and internal linking."),
}


def _fetch_shopify_product_revenue(start_date: str, end_date: str) -> dict:
    """
    Fetch actual revenue and units sold per product from Shopify paid orders.

    Uses Shopify Orders API (paginated, 250 per page).
    Returns ALL channels — not organic-only — so revenue is 100% accurate.

    Returns:
        { "/products/handle": {"revenue": 4985.50, "units_sold": 30} }
    """
    import requests as _req

    try:
        headers, base = _shopify_headers_and_base()

        # ── 1. Paginate through paid orders in date range ──────────────
        order_lines: list[dict] = []
        next_url: str | None = f"{base}/orders.json"
        params: dict | None = {
            "status":           "any",
            "financial_status": "paid",
            "created_at_min":   f"{start_date}T00:00:00+00:00",
            "created_at_max":   f"{end_date}T23:59:59+00:00",
            "fields":           "id,line_items",
            "limit":            250,
        }
        page_count = 0

        while next_url:
            resp = _req.get(next_url, headers=headers, params=params, timeout=30)
            params = None   # subsequent pages use URL from Link header directly

            if resp.status_code != 200:
                print(f"[ShopifyRev] Orders API returned {resp.status_code} — stopping pagination")
                break

            orders = resp.json().get("orders", [])
            for order in orders:
                for item in order.get("line_items", []):
                    product_id = item.get("product_id")
                    if not product_id:
                        continue
                    qty      = int(item.get("quantity", 0))
                    price    = float(item.get("price", 0) or 0)
                    discount = float(item.get("total_discount", 0) or 0)
                    order_lines.append({
                        "product_id": str(product_id),
                        "quantity":   qty,
                        "revenue":    round(price * qty - discount, 2),
                    })

            page_count += 1
            next_url = _shopify_next_url(resp.headers.get("Link", ""))

            if not orders:
                break

        print(f"[ShopifyRev] {page_count} page(s) → {len(order_lines)} line items")
        if not order_lines:
            return {}

        # ── 2. Batch-resolve product_id → handle (250 IDs per call, parallel) ─
        product_ids = list({l["product_id"] for l in order_lines})
        id_to_handle: dict[str, str] = {}
        batches = [product_ids[i : i + 250] for i in range(0, len(product_ids), 250)]

        def _lookup_batch(batch: list) -> dict:
            r2 = _req.get(
                f"{base}/products.json",
                headers=headers,
                params={"ids": ",".join(batch), "fields": "id,handle", "limit": 250},
                timeout=15,
            )
            if r2.status_code == 200:
                return {str(p["id"]): p["handle"] for p in r2.json().get("products", [])}
            return {}

        with ThreadPoolExecutor(max_workers=min(len(batches), 8)) as inner:
            for partial in inner.map(_lookup_batch, batches):
                id_to_handle.update(partial)

        # ── 3. Aggregate revenue + units_sold per URL ──────────────────
        result: dict[str, dict] = {}
        for line in order_lines:
            handle = id_to_handle.get(line["product_id"])
            if not handle:
                continue
            key = f"/products/{handle}"
            if key not in result:
                result[key] = {"revenue": 0.0, "units_sold": 0}
            result[key]["revenue"]    += line["revenue"]
            result[key]["units_sold"] += line["quantity"]

        for v in result.values():
            v["revenue"] = round(v["revenue"], 2)

        print(f"[ShopifyRev] {len(result)} products with Shopify sales data")
        return result

    except Exception as ex:
        print(f"[ShopifyRev] Failed: {ex}")
        return {}


def _enrich_page_issue_stock(pages: list[dict],
                             inv_map: dict[str, dict] | None = None) -> list[dict]:
    """
    Enrich each page entry with local product stock status.

    Uses the data.db product inventory map from the OOS check when provided;
    otherwise loads the same map directly from local SQLite. No Shopify API calls.

    Non-product pages always get stock_status="n/a".

    Adds: stock_status ("in_stock"|"out_of_stock"|"low_stock"|"n/a"), inventory (int|None)
    """
    # ── Classify pages ────────────────────────────────────────────────────
    product_pages     = [p for p in pages if "/products/" in p.get("url", "")]
    non_product_pages = [p for p in pages if "/products/" not in p.get("url", "")]

    for p in non_product_pages:
        p["stock_status"] = "n/a"
        p["inventory"]    = None
        p["image_url"]    = None

    if not product_pages:
        return pages

    product_map = inv_map if inv_map is not None else _load_product_db_map()
    for p in product_pages:
        handle = _product_handle_from_url(p.get("url", ""))
        rec = product_map.get(handle) if handle else None
        if not rec:
            p["stock_status"] = "not_found"
            p["inventory"]    = None
            p["image_url"]    = None
            continue
        inv = rec.get("inventory", 0) if isinstance(rec, dict) else int(rec)
        img = rec.get("image_url") if isinstance(rec, dict) else None
        status = (rec.get("status", "") if isinstance(rec, dict) else "").lower()
        p["inventory"]    = int(inv or 0)
        p["image_url"]    = img
        p["product_status"] = status
        p["stock_status"] = ("out_of_stock" if p["inventory"] <= 0
                             else "low_stock"  if p["inventory"] <= 5
                             else "in_stock")

    return pages


def build_page_issue_report(audit_data: dict, revenue_map: dict | None = None,
                            inv_map: dict[str, dict] | None = None) -> list[dict]:
    """
    Aggregate all per-URL issue data into a single page-level report.
    Each entry lists every problem found for that URL plus a fix recommendation.

    Args:
        audit_data:  the full organic audit result dict
        revenue_map: optional {url: {"revenue": float, "transactions": int}}
                     from fetch_organic_landing_page_revenue(). When provided,
                     each page entry gains "revenue" and "transactions" fields.

    Enrichment (after aggregation):
      - stock_status + inventory: via OOS Redis cache (_enrich_page_issue_stock, zero API calls)
      - revenue + transactions:   from GA4 landing-page revenue map

    Sorted: critical issues first, then by session count descending.
    Returns top 60 pages.
    """
    pages: dict[str, dict] = {}

    def _add(url: str, sessions: int, issue_key: str, detail: str = "") -> None:
        if not url:
            return
        if url not in pages:
            pages[url] = {"url": url, "sessions": sessions, "issues": []}
        # Keep the highest session count seen for this URL
        if sessions > pages[url]["sessions"]:
            pages[url]["sessions"] = sessions
        meta = _ISSUE_META.get(issue_key, (issue_key, "warning", ""))
        pages[url]["issues"].append({
            "type":        issue_key,
            "label":       meta[0],
            "severity":    meta[1],
            "detail":      detail,
            "fix":         meta[2],
        })

    # 404 pages
    for p in audit_data.get("pages_404", []):
        _add(p["url"], p.get("sessions", 0), "404",
             f"{p.get('sessions', 0):,} organic sessions landing on error page")

    # Traffic leaks (sessions but $0 revenue)
    for p in audit_data.get("traffic_leaks", []):
        est = p.get("estimated_revenue_recovery", 0)
        detail = f"{p.get('sessions', 0):,} sessions → $0 revenue"
        if est:
            detail += f" (est. ${est:,.0f} recovery potential)"
        _add(p["url"], p.get("sessions", 0), "no_revenue", detail)

    # Out of stock ranked
    for p in audit_data.get("out_of_stock_ranked", []):
        _add(p["url"], p.get("sessions", 0), "oos",
             f"{p.get('sessions', 0):,} organic sessions, inventory={p.get('inventory', 0)}")

    # Declining pages
    for p in audit_data.get("declining_pages", []):
        pct = p.get("pct_change", 0)
        _add(p["url"], p.get("sessions_curr", 0), "declining",
             f"Down {pct}% — {p.get('sessions_prev', 0):,} → {p.get('sessions_curr', 0):,} sessions")

    # High bounce
    for p in audit_data.get("high_bounce_pages", []):
        _add(p["url"], p.get("sessions", 0), "high_bounce",
             f"{p.get('bounce_rate', 0)}% bounce rate")

    # Low ATC
    for p in audit_data.get("low_atc_products", []):
        _add(p["url"], p.get("view_item_count", 0), "low_atc",
             f"{p.get('atc_rate_pct', 0)}% ATC rate ({p.get('view_item_count', 0):,} product views)")

    # Low engagement / short sessions
    for p in audit_data.get("low_engagement", []):
        _add(p["url"], p.get("sessions", 0), "low_engagement",
             f"{p.get('avg_duration_s', 0)}s avg session duration")

    # Single-page sessions
    for p in audit_data.get("single_page_sessions", []):
        _add(p["url"], p.get("sessions", 0), "single_page",
             f"{p.get('non_engaged_pct', 0)}% non-engaged visits")

    # Sort by priority tier, then sessions descending.
    # Tier ordering ensures high-impact issue types always appear even when
    # low-session pages compete with high-session "No Revenue" pages.
    _TIER: dict[str, int] = {
        "404":            0,   # infrastructure failure — always show first
        "oos":            1,   # product unavailable — critical business
        "declining":      1,   # losing rankings — critical SEO
        "no_revenue":     2,   # high sessions, $0 revenue — important but numerous
        "high_bounce":    3,
        "low_atc":        3,
        "low_engagement": 3,
        "single_page":    3,
    }

    def _sort_key(page: dict) -> tuple:
        best_tier = min(
            (_TIER.get(i["type"], 9) for i in page["issues"]),
            default=9
        )
        return (best_tier, -page.get("sessions", 0))

    result = list(pages.values())

    # ── Attach Shopify revenue + units_sold ───────────────────────────────
    # revenue_map = {"/products/handle": {"revenue": X, "units_sold": Y}}
    # Source: Shopify paid orders (all channels) — 100% accurate order data.
    # Use `is not None` — empty dict {} is falsy in Python but is valid data.
    if revenue_map is not None:
        for page in result:
            url  = page["url"]
            # Use `in` check — avoids the `or {}` falsy-dict trap (revenue=0.0 is valid data)
            data = (revenue_map[url] if url in revenue_map
                    else revenue_map.get(url.rstrip("/"), {}))
            page["revenue"]    = round(data.get("revenue",    0.0), 2)
            page["units_sold"] = data.get("units_sold", 0)

            # ── Remove "no_revenue" badge if Shopify confirms product has
            #    actual sales. The badge came from GA4 pagePath attribution
            #    which under-counts due to multi-session purchase journeys.
            if page["revenue"] > 0:
                page["issues"] = [
                    i for i in page["issues"] if i.get("type") != "no_revenue"
                ]
    else:
        for page in result:
            page["revenue"]    = None
            page["units_sold"] = None

    # ── Re-compute derived fields after issue list may have changed ────────
    for page in result:
        page["issue_count"]  = len(page["issues"])
        page["has_critical"] = any(i["severity"] == "critical" for i in page["issues"])
        page["issue_labels"] = [i["label"] for i in page["issues"]]

    # ── Remove pages that no longer have any issues after cleanup ──────────
    result = [p for p in result if p["issue_count"] > 0]

    # ── Sort by priority tier, then sessions descending (after cleanup) ──
    result = sorted(result, key=_sort_key)

    # ── Slice to top 60 before stock enrichment to keep the report focused. ──
    result = result[:60]

    # ── Attach stock status from local product DB map ──────────────────────
    _enrich_page_issue_stock(result, inv_map=inv_map)

    return result


# ── AI Insight generation ─────────────────────────────────────────────────────

def generate_organic_audit_ai(start_date: str, end_date: str, force: bool = False) -> dict:
    """
    Generate GPT-4o-mini AI insights for the organic audit.
    Reads audit data from Redis cache (or recomputes it).
    Caches AI output for 30 minutes.

    Output schema:
      executive_summary, health_interpretation,
      critical_issues, revenue_opportunities, quick_wins,
      week_1_plan, conversion_analysis, insights, strengths,
      generated_at, date_range, health_score
    """
    import json
    from datetime import datetime

    cache_key = f"seo:organic_audit_ai:{start_date}:{end_date}"
    if not force:
        cached = cache_get(cache_key)
        if cached is not None:
            print(f"[OrganicAuditAI] Cache hit {start_date}:{end_date}")
            return cached

    audit = run_organic_audit(start_date, end_date)
    s     = audit.get("summary", {})
    yoy   = audit.get("yoy_trend", {})
    ca    = audit.get("cart_abandonment", {})
    mg    = audit.get("mobile_gap", {})
    nr    = audit.get("new_vs_returning", {})
    fn    = audit.get("funnel", [])

    # ── Blog tier counts ──────────────────────────────────────────────
    blogs = audit.get("blog_performance", [])
    blog_working     = sum(1 for b in blogs if b.get("tier") == "WORKING")
    blog_low_traffic = sum(1 for b in blogs if b.get("tier") == "LOW TRAFFIC")
    blog_dead_weight = sum(1 for b in blogs if b.get("tier") == "DEAD WEIGHT")
    blog_invisible   = sum(1 for b in blogs if b.get("tier") == "INVISIBLE")

    # ── Funnel stage counts ───────────────────────────────────────────
    funnel_sessions  = next((f["count"] for f in fn if f["stage"] == "Organic Sessions"),  0)
    funnel_views     = next((f["count"] for f in fn if f["stage"] == "Product Views"),      0)
    funnel_atc       = next((f["count"] for f in fn if f["stage"] == "Add to Cart"),        0)
    funnel_purchase  = next((f["count"] for f in fn if f["stage"] == "Purchase"),           0)
    funnel_atc_rate  = next((f.get("rate", 0) for f in fn if f["stage"] == "Add to Cart"),  0)

    # ── International waste detail ────────────────────────────────────
    intl_waste = [
        c for c in audit.get("international", [])
        if c.get("sessions", 0) > 100 and c.get("conv_rate", 0) < 0.3
    ]
    intl_detail = ", ".join(
        f"{c['country']} ({c.get('sessions',0):,} sess, {c.get('conv_rate',0)}% conv)"
        for c in intl_waste[:4]
    ) or "None"

    # ── Top low-ATC products ──────────────────────────────────────────
    low_atc_lines = "\n".join(
        f"  • {p['url']}  (views={p.get('view_item_count',0):,}, ATC rate={p.get('atc_rate_pct',0)}%)"
        for p in audit.get("low_atc_products", [])[:5]
    ) or "  None"

    # ── Top traffic leaks with recovery ──────────────────────────────
    leak_lines = "\n".join(
        f"  • {p['url']}  ({p.get('sessions',0):,} sessions — $0 rev, ~${p.get('estimated_revenue_recovery',0):,.0f} potential)"
        for p in audit.get("traffic_leaks", [])[:6]
    ) or "  None"

    # ── Top declining pages ───────────────────────────────────────────
    decline_lines = "\n".join(
        f"  • {p['url']}  ({p.get('pct_change',0)}% drop, {p.get('sessions_prev',0):,}→{p.get('sessions_curr',0):,} sessions)"
        for p in audit.get("declining_pages", [])[:5]
    ) or "  None"

    # ── Top 404 pages ─────────────────────────────────────────────────
    p404_lines = "\n".join(
        f"  • {p['url']}  ({p.get('sessions',0):,} sessions)"
        for p in audit.get("pages_404", [])[:5]
    ) or "  None"

    total_est_recovery = s.get("traffic_leaks_est_recovery", 0)

    prompt = f"""You are a senior e-commerce SEO strategist for an online formalwear/dress retailer.
Analyse the following organic search audit data and produce a comprehensive, actionable report.

== DATE RANGE ==
{start_date} to {end_date}
Overall SEO Health Score: {audit.get("health_score", 0)}/100

== CONVERSION FUNNEL ==
  Sessions       : {funnel_sessions:,}
  Product Views  : {funnel_views:,}
  Add to Cart    : {funnel_atc:,}  (ATC rate: {funnel_atc_rate}% of product views)
  Purchases      : {funnel_purchase:,}
  Cart Abandon   : {ca.get("abandonment_rate_pct", 0)}%  ({ca.get("abandoned_count", 0):,} abandoned after ATC)
  Site conv rate : {audit.get("site_avg_conv_rate", 0)}%
  Site AOV       : ${audit.get("site_avg_aov", 0)}

== TRAFFIC & RANKINGS ==
  YoY trend         : {yoy.get("trend","unknown")} ({yoy.get("pct_change",0):+}% sessions, {yoy.get("rev_pct_change",0):+}% revenue)
  Curr sessions     : {yoy.get("curr_sessions",0):,}  |  Curr revenue: ${yoy.get("curr_revenue",0):,.0f}
  Pages losing rank : {s.get("declining_pages_count",0)} pages (>15% drop)
  404 error pages   : {s.get("pages_404_count",0)} getting organic traffic
  Traffic leaks     : {s.get("traffic_leaks_count",0)} products with sessions but $0 revenue
  Est. recovery     : ${total_est_recovery:,.0f}

== DEVICE & AUDIENCE ==
  Desktop conv : {mg.get("desktop_conv",0)}% ({mg.get("desktop_sessions",0):,} sessions)
  Mobile conv  : {mg.get("mobile_conv",0)}% ({mg.get("mobile_sessions",0):,} sessions)
  Mobile gap   : {mg.get("gap_pct",0)}% worse than desktop
  New visitors : {nr.get("new_pct",0)}% ({nr.get("new_conv",0)}% conv, ${nr.get("new_revenue",0):,.0f} rev)
  Returning    : {nr.get("returning_pct",0)}% ({nr.get("returning_conv",0)}% conv, ${nr.get("returning_revenue",0):,.0f} rev)

== PRODUCT & CONTENT HEALTH ==
  Low ATC products      : {s.get("low_atc_count",0)}
  Low engagement pages  : {s.get("low_engagement_count",0)}
  Dead collections      : {s.get("zero_collection_count",0)}
  Zero-traffic products : {s.get("zero_traffic_prod_count",0)}
  Blog posts working    : {blog_working}  |  low traffic: {blog_low_traffic}  |  dead weight: {blog_dead_weight}  |  invisible: {blog_invisible}
  International waste   : {intl_detail}

== TOP TRAFFIC LEAK PAGES ==
{leak_lines}

== TOP DECLINING PAGES ==
{decline_lines}

== TOP 404 PAGES ==
{p404_lines}

== LOW ADD-TO-CART PRODUCTS ==
{low_atc_lines}

Respond with EXACTLY this JSON structure (no extra keys):
{{
  "executive_summary": "3 sentence plain-English overview: current state, biggest problem, top opportunity",
  "health_interpretation": "1–2 sentences explaining specifically WHY the score is {audit.get('health_score',0)}/100",
  "critical_issues": [
    {{
      "title": "issue title ≤8 words",
      "severity": "critical" or "warning",
      "detail": "specific problem + business impact ≤35 words",
      "action": "concrete first step ≤20 words",
      "estimated_impact": "high" or "medium"
    }}
  ],
  "revenue_opportunities": [
    {{
      "title": "opportunity title ≤8 words",
      "estimated_recovery": "$X,XXX",
      "detail": "why this recovers revenue ≤25 words",
      "action": "specific fix ≤20 words"
    }}
  ],
  "quick_wins": [
    {{
      "title": "win title ≤7 words",
      "effort": "low" or "medium",
      "impact": "high" or "medium",
      "action": "specific step ≤20 words",
      "time_estimate": "e.g. 30 min or 2 hours"
    }}
  ],
  "week_1_plan": [
    {{
      "priority": 1,
      "task": "specific action ≤15 words",
      "why": "one-line reason ≤12 words"
    }}
  ],
  "conversion_analysis": "2–3 sentences analysing the conversion funnel: where the biggest drop-off is and what causes it",
  "insights": [
    {{
      "title": "insight title ≤7 words",
      "detail": "data-driven observation not obvious from summary ≤30 words"
    }}
  ],
  "strengths": [
    {{
      "title": "strength title ≤7 words",
      "detail": "what is working well ≤25 words"
    }}
  ]
}}

Rules:
- critical_issues: exactly 3, most urgent first
- revenue_opportunities: exactly 3, highest $ first. Use the real $ figures from the data.
- quick_wins: exactly 3, all doable this week
- week_1_plan: exactly 5 prioritised tasks
- insights: 3–4 items
- strengths: 2–3 items (find positives even in bad data)
- Every title/action/detail must reference THIS store's specific data (URLs, %, $ numbers)
- No generic SEO advice — every recommendation must cite a specific metric from the data above
"""

    from services.ai_utils import call_llm_with_fallback
    resp = call_llm_with_fallback(
        model           = "gpt-4o-mini",
        messages        = [{"role": "user", "content": prompt}],
        response_format = {"type": "json_object"},
        temperature     = 0.25,
        max_tokens      = 2000,
        timeout         = 45,
    )

    result = json.loads(resp.choices[0].message.content)
    result["generated_at"] = datetime.utcnow().isoformat()
    result["date_range"]   = {"start": start_date, "end": end_date}
    result["health_score"] = audit.get("health_score", 0)

    # Attach key metrics so the UI can show them without a second API call
    result["_metrics"] = {
        "sessions":           yoy.get("curr_sessions", 0),
        "revenue":            yoy.get("curr_revenue", 0.0),
        "conv_rate":          audit.get("site_avg_conv_rate", 0),
        "aov":                audit.get("site_avg_aov", 0),
        "cart_abandon_pct":   ca.get("abandonment_rate_pct", 0),
        "mobile_gap_pct":     mg.get("gap_pct", 0),
        "yoy_trend":          yoy.get("trend", "unknown"),
        "yoy_pct":            yoy.get("pct_change", 0),
        "est_recovery":       s.get("traffic_leaks_est_recovery", 0),
        "pages_404":          s.get("pages_404_count", 0),
        "traffic_leaks":      s.get("traffic_leaks_count", 0),
        "declining":          s.get("declining_pages_count", 0),
        "low_atc":            s.get("low_atc_count", 0),
    }

    cache_set(cache_key, result, ttl=_ORGANIC_AUDIT_AI_TTL)
    print(f"[OrganicAuditAI] Generated → cached  score={result['health_score']} "
          f"issues={len(result.get('critical_issues',[]))} "
          f"opps={len(result.get('revenue_opportunities',[]))}")
    return result
