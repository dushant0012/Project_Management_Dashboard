"""
Google Search Console (GSC) Technical Audit Service.

Fetches all SEO health signals from GSC APIs in parallel and returns a
unified list of issues classified by category and severity.

Data Sources Used:
  1. URL Inspection API   — indexing status, canonical, rich results, crawl health
  2. Search Analytics API — URL discovery for pages with Google Search data
  3. Sitemaps API         — sitemap health, errors, warnings, last fetched

Issue Categories:
  - indexing     : Not indexed, noindex, blocked, crawled/discovered not indexed
  - canonical    : Incorrect canonical, duplicate without canonical
  - schema       : Invalid product schema, missing price/availability, breadcrumb errors
  - crawl_health : Never crawled, desktop-only crawl, stale crawl (90+ days)
  - sitemap      : Sitemap errors, warnings, stale, URL missing from sitemap
  - orphan       : Pages with zero internal links (referringUrls is empty)

Caching Strategy:
  - URL Inspection results are cached for 24 hours in Redis.
  - This ensures the 2,000 req/day GSC URL Inspection quota is never hit twice.
  - Analytics URL discovery is cached for 6 hours.
  - Sitemap health is cached for 6 hours.

Resource Type Classification (by URL path prefix):
  - /products/    → Product
  - /collections/ → Collection
  - /blogs/       → Blog
  - /pages/       → Page
  - everything else → Other
"""
from __future__ import annotations

import json
import logging
import hashlib
import time
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, date, timedelta, timezone
from typing import Any
from urllib.parse import urlparse
from xml.etree import ElementTree

import requests

from googleapiclient.errors import HttpError

from redis_cache import cache_get, cache_set
from services.seo.gsc_service import (
    get_gsc_service_client,
    fetch_gsc_raw,
    rows_to_records,
    DEFAULT_SITE_URL,
)

logger = logging.getLogger("gsc_audit_service")

# Thread-local storage to reuse discovery service client instances across URLs in threads
_thread_local = threading.local()

def _get_thread_safe_service():
    if not getattr(_thread_local, "service", None):
        _thread_local.service = get_gsc_service_client()
    return _thread_local.service

# ── Cache TTLs ─────────────────────────────────────────────────────────────
_INSPECTION_TTL  = 24 * 3600   # 24 h — limited quota, cache aggressively
_ANALYTICS_TTL   =  6 * 3600   # 6 h  — Search Analytics URL data
_SITEMAP_TTL     =  6 * 3600   # 6 h  — sitemap health
_AUDIT_TTL       =  6 * 3600   # 6 h  — full merged result

# ── URL Inspection rate limiting (avoid 429s) ─────────────────────────────
# Google allows 2,000 URL Inspection calls per day per property.
# With 500 URLs, 2 workers, and 0.6 s/call we stay at ~833 calls/day max.
_INSPECT_WORKERS     = 2        # 2 parallel threads — gentle on quota
_INSPECT_DELAY_S     = 0.6      # 600 ms between calls per thread
_MAX_INSPECT_URLS    = 500      # Top 500 high-traffic URLs only

_STALE_CRAWL_DAYS       = 90    # flag if last crawl > 90 days ago
_DEFAULT_SITEMAP_URL     = "https://www.thedressoutlet.com/sitemap.xml"
_SITEMAP_URL_LIMIT       = 50000


# ─────────────────────────────────────────────────────────────────────────────
# Resource Type Classifier
# ─────────────────────────────────────────────────────────────────────────────

def _classify_resource_type(url: str) -> str:
    """Classify a URL path into a human-readable resource type."""
    path = url.lower().split("?")[0].rstrip("/")
    if "/products/" in path:
        return "Product"
    if "/collections/" in path:
        return "Collection"
    if "/blogs/" in path:
        return "Blog"
    if "/pages/" in path:
        return "Page"
    if path in ("", "/"):
        return "Homepage"
    return "Other"


def _relative_path(url: str) -> str:
    """Extract the path component from a full URL."""
    try:
        # Strip protocol + domain
        for prefix in ("https://", "http://"):
            if url.startswith(prefix):
                url = url[len(prefix):]
                idx = url.find("/")
                return url[idx:] if idx != -1 else "/"
        return url if url.startswith("/") else f"/{url}"
    except Exception:
        return url


def _make_issue(
    full_url: str,
    issue: str,
    category: str,
    severity: str,
    extra: dict | None = None,
) -> dict[str, Any]:
    """Build a standardised audit issue dict."""
    record: dict[str, Any] = {
        "resource_type": _classify_resource_type(full_url),
        "url": _relative_path(full_url),
        "full_url": full_url,
        "issue": issue,
        "issue_category": category,
        "severity": severity,
    }
    if extra:
        record.update(extra)
    return record


def _enrich_issue_with_inspection(issue: dict, inspection: dict) -> dict:
    """Add raw inspection fields to an issue for detail view."""
    idx = inspection.get("indexStatusResult", {})
    rr = inspection.get("richResultsResult", {})
    mus = inspection.get("mobileUsabilityResult", {})
    amp = inspection.get("ampResult", {})

    # Schema info
    schema_type = ""
    schema_message = ""
    if rr.get("detectedItems"):
        for item in rr["detectedItems"]:
            if item.get("issues"):
                schema_type = item.get("richResultType", "")
                schema_message = item["issues"][0].get("issueMessage", "")
                break
            elif item.get("richResultType"):
                schema_type = item["richResultType"]

    enriched = {
        **issue,
        "verdict": idx.get("verdict", ""),
        "coverage_state": idx.get("coverageState", ""),
        "page_fetch_state": idx.get("pageFetchState", ""),
        "indexing_state": idx.get("indexingState", ""),
        "robots_txt_state": idx.get("robotsTxtState", ""),
        "last_crawl": idx.get("lastCrawlTime", ""),
        "crawled_as": idx.get("crawledAs", ""),
        "user_canonical": idx.get("userCanonical", ""),
        "google_canonical": idx.get("googleCanonical", ""),
        "referring_urls_count": len(idx.get("referringUrls", [])),
        "sitemap_membership": bool(idx.get("sitemap")),
        "schema_type": schema_type,
        "schema_message": schema_message,
        "mobile_usability_verdict": mus.get("verdict", ""),
        "mobile_usability_issues": len(mus.get("issues", [])),
        "amp_verdict": amp.get("verdict", ""),
        "amp_issues": len(amp.get("issues", [])),
        "raw_inspection": inspection,
    }
    return enriched


def _inspection_cache_key(url: str) -> str:
    """Redis key for a single URL inspection result.

    Uses the plain URL (not a hash) to stay compatible with the
    598 existing 'seo:gsc_inspect:<url>' keys already in Redis.
    """
    return f"seo:gsc_inspect:{url}"


# Shared quota flag to halt inspections instantly if Google returns 429/403
# NOTE: This is now scoped per-request via a mutable dict passed through call chain
# to avoid process-wide pollution. Kept for backward compatibility in helper functions.

_quota_exceeded_event = threading.Event()


def _make_quota_context() -> dict:
    """Create a fresh quota context for a single audit run."""
    return {"exceeded": False}


def _is_quota_exceeded(ctx: dict) -> bool:
    return ctx.get("exceeded", False)


def _set_quota_exceeded(ctx: dict):
    ctx["exceeded"] = True
    # Also set global for backward compat with any direct callers
    _quota_exceeded_event.set()

# ─────────────────────────────────────────────────────────────────────────────
# 1. URL Inspection Fetching
# ─────────────────────────────────────────────────────────────────────────────

def _inspect_single_url(service, site_url: str, inspect_url: str, quota_ctx: dict) -> dict | None:
    """
    Call URL Inspection API for one URL.
    Returns the raw inspectionResult dict, or None on error.
    """
    if not service or _is_quota_exceeded(quota_ctx):
        return None
    try:
        result = (
            service.urlInspection()
            .index()
            .inspect(body={"inspectionUrl": inspect_url, "siteUrl": site_url})
            .execute(num_retries=0)
        )
        return result.get("inspectionResult", {})
    except HttpError as e:
        logger.warning(f"URL Inspection failed for {inspect_url}: {e}")
        # Detect GSC quota exceeded (429 Too Many Requests or 403 Forbidden)
        if e.resp.status in (429, 403) or "quota" in str(e).lower():
            logger.error("[GSC Audit] Quota exceeded. Halting further URL inspections.")
            _set_quota_exceeded(quota_ctx)
        return None
    except Exception as e:
        logger.warning(f"URL Inspection unexpected error for {inspect_url}: {e}")
        return None


# ── SQLite persistent cache helpers ──────────────────────────────────────
# Results are written to app.db so they survive Redis flushes/restarts.
# The TTL matches _INSPECTION_TTL (24 h).

def _db_get_inspection(site_url: str, url: str) -> dict | None:
    """Read a cached inspection result from app.db. Returns None if missing."""
    try:
        from database import get_db
        with get_db() as conn:
            row = conn.execute(
                "SELECT result_json FROM gsc_url_inspections "
                "WHERE url = ? AND site_url = ?",
                (url, site_url),
            ).fetchone()
        if not row:
            return None
        return json.loads(row["result_json"])
    except Exception as e:
        logger.debug(f"[GSC Audit] DB read failed for {url}: {e}")
        return None


def _db_save_inspection(site_url: str, url: str, result: dict) -> None:
    """Persist an inspection result to app.db (upsert)."""
    try:
        from database import get_db
        now = datetime.now(timezone.utc).isoformat()
        with get_db() as conn:
            conn.execute(
                """
                INSERT INTO gsc_url_inspections (url, site_url, result_json, fetched_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(url, site_url) DO UPDATE SET
                    result_json = excluded.result_json,
                    fetched_at  = excluded.fetched_at
                """,
                (url, site_url, json.dumps(result, default=str), now),
            )
    except Exception as e:
        logger.debug(f"[GSC Audit] DB save failed for {url}: {e}")


def _init_sync_state_table():
    try:
        from database import get_db
        with get_db() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS gsc_sync_state (
                    key TEXT PRIMARY KEY,
                    value TEXT,
                    updated_at TEXT
                )
                """
            )
    except Exception as e:
        logger.debug(f"[GSC Audit] Failed to init gsc_sync_state table: {e}")


def _get_sync_state(key: str) -> str | None:
    try:
        from database import get_db
        with get_db() as conn:
            row = conn.execute("SELECT value FROM gsc_sync_state WHERE key = ?", (key,)).fetchone()
            if row:
                return row["value"]
    except Exception as e:
        logger.debug(f"[GSC Audit] DB read sync state failed for {key}: {e}")
    return None


def _set_sync_state(key: str, value: str) -> None:
    try:
        _init_sync_state_table()
        from database import get_db
        now = datetime.now(timezone.utc).isoformat()
        with get_db() as conn:
            conn.execute(
                """
                INSERT INTO gsc_sync_state (key, value, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET
                    value = excluded.value,
                    updated_at = excluded.updated_at
                """,
                (key, value, now),
            )
    except Exception as e:
        logger.debug(f"[GSC Audit] DB write sync state failed for {key}: {e}")


def _fetch_all_inspections(
    site_url: str,
    urls: list[str],
    force: bool = False,
    quota_ctx: dict | None = None,
) -> tuple[dict[str, dict], int]:
    """
    Inspect top-N URLs using parallel threads.
    Cache strategy (checked in order):
      1. Redis  (fast, in-memory, 24 h TTL)
      2. app.db (durable, survives Redis flushes/restarts, 24 h TTL)
      3. GSC URL Inspection API (only when both caches miss)
    On a new API fetch the result is written to both Redis and app.db.
    Returns: (results_dict, newly_inspected_count)
    """
    if quota_ctx is None:
        quota_ctx = _make_quota_context()
    results: dict[str, dict] = {}
    to_fetch = urls

    if not to_fetch:
        return results, 0

    logger.info(f"[GSC Audit] Processing {len(to_fetch)} URLs (limit={_MAX_INSPECT_URLS})")

    newly_inspected_count = 0
    count_lock = threading.Lock()

    def _inspect_and_cache(url: str) -> tuple[str, dict | None]:
        nonlocal newly_inspected_count
        cache_key = _inspection_cache_key(url)

        # ── 1. Redis (fastest) ──────────────────────────────────────────
        # Always reuse per-URL Redis cache even during a forced audit refresh,
        # because the GSC URL Inspection quota is shared across all runs.
        redis_cached = cache_get(cache_key)
        if redis_cached:
            return url, redis_cached

        # ── 2. SQLite DB (durable fallback) ────────────────────────────
        db_cached = _db_get_inspection(site_url, url)
        if db_cached:
            # Warm Redis from DB so next call is faster
            try:
                cache_set(cache_key, db_cached, ttl=_INSPECTION_TTL)
            except Exception:
                pass
            return url, db_cached

        # ── 3. Google API (only on cache miss) ─────────────────────────
        if _is_quota_exceeded(quota_ctx):
            return url, None

        service = _get_thread_safe_service()
        if not service:
            return url, None
        time.sleep(_INSPECT_DELAY_S)   # 600 ms — keeps well within quota
        res = _inspect_single_url(service, site_url, url, quota_ctx)
        if res:
            # Save to both layers so subsequent requests are instant
            try:
                cache_set(cache_key, res, ttl=_INSPECTION_TTL)
            except Exception:
                pass
            _db_save_inspection(site_url, url, res)
            with count_lock:
                newly_inspected_count += 1
        return url, res

    with ThreadPoolExecutor(max_workers=_INSPECT_WORKERS) as executor:
        futures = {executor.submit(_inspect_and_cache, url): url for url in to_fetch}
        for fut in as_completed(futures):
            url, res = fut.result()
            if res:
                results[url] = res

    logger.info(
        f"[GSC Audit] Inspections complete: {len(results)} results, "
        f"{newly_inspected_count} newly fetched from Google "
        f"(quota_exceeded={_is_quota_exceeded(quota_ctx)})"
    )
    return results, newly_inspected_count


def migrate_redis_inspections_to_db(site_url: str = DEFAULT_SITE_URL) -> int:
    """
    One-time migration: read all existing seo:gsc_inspect:* Redis keys and
    write them to app.db so they survive Redis expiry.
    Returns the number of rows written.
    """
    try:
        from redis_cache import get_redis
        r = get_redis()
        if not r:
            return 0
        keys = r.keys("seo:gsc_inspect:*")
        written = 0
        prefix = "seo:gsc_inspect:"
        for key in keys:
            url = key if isinstance(key, str) else key.decode("utf-8")
            url = url[len(prefix):]  # strip prefix to get bare URL
            try:
                raw = r.get(key)
                if not raw:
                    continue
                result = json.loads(raw)
                _db_save_inspection(site_url, url, result)
                written += 1
            except Exception as e:
                logger.debug(f"[GSC Audit] Migration failed for {url}: {e}")
        logger.info(f"[GSC Audit] Migrated {written}/{len(keys)} Redis keys → app.db")
        return written
    except Exception as e:
        logger.warning(f"[GSC Audit] Redis→DB migration error: {e}")
        return 0


# ─────────────────────────────────────────────────────────────────────────────
# 2. Source URL Collection (Sitemap XML + Search Analytics)
# ─────────────────────────────────────────────────────────────────────────────

def _sitemap_url_from_site_url(site_url: str) -> str:
    if site_url.startswith("sc-domain:"):
        domain = site_url.replace("sc-domain:", "", 1).strip().strip("/")
        return f"https://www.{domain}/sitemap.xml"

    parsed = urlparse(site_url)
    if parsed.scheme and parsed.netloc:
        return f"{parsed.scheme}://{parsed.netloc}/sitemap.xml"

    return _DEFAULT_SITEMAP_URL


def _xml_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1].lower()


def _fetch_sitemap_xml(url: str) -> bytes:
    headers = {
        "User-Agent": "TDO-GSC-Audit/1.0 (+https://www.thedressoutlet.com)",
        "Accept": "application/xml,text/xml,*/*",
    }
    resp = requests.get(url, headers=headers, timeout=20)
    resp.raise_for_status()
    return resp.content


def _parse_sitemap_tree(url: str, seen_sitemaps: set[str]) -> list[str]:
    if url in seen_sitemaps:
        return []
    seen_sitemaps.add(url)

    try:
        root = ElementTree.fromstring(_fetch_sitemap_xml(url))
    except Exception as e:
        logger.warning(f"Could not parse sitemap XML {url}: {e}")
        return []

    root_name = _xml_name(root.tag)
    locs = [
        (node.text or "").strip()
        for node in root.iter()
        if _xml_name(node.tag) == "loc" and (node.text or "").strip()
    ]

    if root_name == "sitemapindex":
        urls: list[str] = []
        for child_sitemap in locs:
            if len(urls) >= _SITEMAP_URL_LIMIT:
                break
            urls.extend(_parse_sitemap_tree(child_sitemap, seen_sitemaps))
        return urls[:_SITEMAP_URL_LIMIT]

    if root_name == "urlset":
        return [loc for loc in locs if loc.startswith(("http://", "https://"))][:_SITEMAP_URL_LIMIT]

    return [loc for loc in locs if loc.startswith(("http://", "https://"))][:_SITEMAP_URL_LIMIT]


# Domain of the target site used to filter out CDN / image URLs from sitemap
_TARGET_DOMAIN = "www.thedressoutlet.com"


def _is_inspectable_url(url: str) -> bool:
    """Return True only for real HTML page URLs on the target domain.

    Filters out:
    - CDN asset URLs (cdn.shopify.com, cdn.shopifycdn.com, etc.)
    - Shopify CDN asset paths on the primary storefront domain (/cdn/shop/files/)
    - Image/video file extensions (.jpg, .png, .webp, .mp4, etc.)
    - Non-target domains
    - Query-string-only variants (keep clean canonical URLs)
    """
    if not url.startswith(("http://", "https://")):
        return False
    try:
        parsed = urlparse(url)
        host = parsed.netloc.lower()
        # Must be on the target domain
        if _TARGET_DOMAIN not in host:
            return False
        # Skip CDN hosts
        if "cdn." in host:
            return False
        # Skip static asset extensions
        path = parsed.path.lower().split("?")[0]
        if path.startswith("/cdn/") or "/cdn/" in path or "/files/" in path:
            return False
        if path.endswith((".jpg", ".jpeg", ".png", ".gif", ".webp",
                          ".svg", ".ico", ".avif", ".mp4", ".mov", ".pdf", ".xml", ".txt",
                          ".js", ".css", ".woff", ".woff2", ".ttf")):
            return False
        page_prefixes = ("/", "/products/", "/collections/", "/pages/", "/blogs/")
        if path != "/" and not path.startswith(page_prefixes[1:]):
            return False
        return True
    except Exception:
        return False


def _fetch_urls_from_sitemaps(service, site_url: str) -> list[str]:
    """Fetch submitted page URLs from the XML sitemap tree.

    Only real HTML pages are returned (CDN/image URLs are filtered out).
    """
    del service  # URL lists are not exposed by the GSC Sitemaps API.
    cache_key = f"seo:gsc_sitemap_urls:{site_url}"
    cached = cache_get(cache_key)
    if cached:
        page_urls = [u for u in cached if _is_inspectable_url(u)]
        if len(page_urls) != len(cached):
            if page_urls:
                cache_set(cache_key, page_urls, ttl=_SITEMAP_TTL)
                return page_urls
        # Validate the cached list isn't the old unfiltered one (which had CDN URLs)
        cdn_count = sum(1 for u in cached[:20] if "cdn." in u)
        if cdn_count > 3:  # old unfiltered cache — bust it
            logger.info("[GSC Audit] Busting stale sitemap URL cache (contains CDN URLs)")
            try:
                from redis_cache import get_redis
                get_redis().delete(cache_key)
            except Exception:
                pass
        elif len(page_urls) == len(cached):
            return cached

    sitemap_url = _sitemap_url_from_site_url(site_url)
    all_urls = _parse_sitemap_tree(sitemap_url, set())
    # Filter to only real HTML pages — remove CDN/image/asset URLs
    page_urls = [u for u in all_urls if _is_inspectable_url(u)]
    deduped = list(dict.fromkeys(page_urls))
    logger.info(f"[GSC Audit] Sitemap: {len(all_urls)} total → {len(deduped)} inspectable page URLs")
    cache_set(cache_key, deduped, ttl=_SITEMAP_TTL)
    return deduped


def _fetch_urls_from_analytics(
    site_url: str, start_date: str, end_date: str, limit: int = 25000
) -> list[str]:
    """
    Get all pages known to Google via Search Analytics, ordered by clicks (highest first).
    Results are cached for 6 hours so the top-500 traffic URLs are always available
    even when the analytics API is slow or quota-limited.
    """
    cache_key = f"seo:gsc_analytics_urls:{site_url}:{start_date}:{end_date}"
    cached = cache_get(cache_key)
    if cached:
        page_urls = [u for u in cached if _is_inspectable_url(u)]
        if len(page_urls) != len(cached):
            cache_set(cache_key, page_urls, ttl=_ANALYTICS_TTL)
        return page_urls

    try:
        service = get_gsc_service_client()
        raw = fetch_gsc_raw(service, site_url, start_date, end_date, ["page"], row_limit=limit)
        records = rows_to_records(raw, ["page"])
        # rows_to_records returns records already sorted by clicks desc (GSC API default)
        urls = [r["page"] for r in records if r.get("page") and _is_inspectable_url(r["page"])]
        if urls:
            cache_set(cache_key, urls, ttl=_ANALYTICS_TTL)
        return urls
    except Exception as e:
        logger.warning(f"Analytics URL fetch failed: {e}")
        return []


# ─────────────────────────────────────────────────────────────────────────────
# 3. Issue Extractors — from URL Inspection Results
# ─────────────────────────────────────────────────────────────────────────────

_INDEXING_REASON_MAP = {
    "Crawled - currently not indexed": ("Crawled – Currently Not Indexed", "warning"),
    "Discovered - currently not indexed": ("Discovered – Currently Not Indexed", "warning"),
    "Excluded by 'noindex' tag": ("Noindex Found", "critical"),
    "Blocked by robots.txt": ("Blocked by robots.txt", "critical"),
    "Duplicate without user-selected canonical": ("Duplicate without Canonical", "warning"),
    "Page with redirect": ("Page is a Redirect", "info"),
    "Soft 404": ("Soft 404", "critical"),
    "Not found (404)": ("URL is a 404", "critical"),
    "Blocked due to unauthorized request (401)": ("Blocked – 401 Unauthorized", "critical"),
    "Blocked due to access forbidden (403)": ("Blocked – 403 Forbidden", "critical"),
    "Server error (5xx)": ("Server Error (5xx)", "critical"),
}

def _extract_indexing_issues(inspections: dict[str, dict]) -> list[dict]:
    issues = []
    for url, result in inspections.items():
        idx = result.get("indexStatusResult", {})
        verdict = idx.get("verdict", "")
        coverage = idx.get("coverageState", "")
        fetch_state = idx.get("pageFetchState", "")

        # 404 detection
        if fetch_state == "NOT_FOUND" or "404" in coverage:
            issues.append(_make_issue(url, "URL is a 404", "indexing", "critical"))
            continue

        # Soft 404
        if fetch_state == "SOFT_404":
            issues.append(_make_issue(url, "Soft 404", "indexing", "critical"))
            continue

        # Map GSC coverage state to human-readable issue
        for pattern, (label, sev) in _INDEXING_REASON_MAP.items():
            if pattern.lower() in coverage.lower():
                issues.append(_make_issue(url, label, "indexing", sev))
                break
        else:
            # verdict-based fallback
            if verdict in ("FAIL", "NEUTRAL"):
                if verdict == "FAIL" and coverage:
                    issues.append(_make_issue(url, coverage, "indexing", "warning"))

    return issues


def _extract_canonical_issues(inspections: dict[str, dict]) -> list[dict]:
    issues = []
    for url, result in inspections.items():
        idx = result.get("indexStatusResult", {})
        google_canonical = idx.get("googleCanonical", "")
        user_canonical   = idx.get("userCanonical", "")

        if not google_canonical and not user_canonical:
            continue

        # Missing canonical — user declared nothing, Google chose a different URL
        if not user_canonical and google_canonical and google_canonical != url:
            issues.append(_make_issue(
                url,
                "Missing Canonical",
                "canonical",
                "warning",
                {"google_canonical": google_canonical},
            ))
            continue

        # Incorrect canonical — declared canonical differs from what Google uses
        if user_canonical and google_canonical and user_canonical != google_canonical:
            issues.append(_make_issue(
                url,
                "Incorrect Canonical",
                "canonical",
                "critical",
                {
                    "user_canonical": user_canonical,
                    "google_canonical": google_canonical,
                },
            ))

    return issues


def _extract_schema_issues(inspections: dict[str, dict]) -> list[dict]:
    issues = []
    for url, result in inspections.items():
        rr = result.get("richResultsResult", {})
        if not rr:
            continue

        rr_verdict = rr.get("verdict", "")
        detected_items = rr.get("detectedItems", [])

        for item in detected_items:
            rich_type = item.get("richResultType", "Unknown")
            item_issues = item.get("issues", [])

            if not item_issues:
                continue

            for iss in item_issues:
                msg = iss.get("issueMessage", "")
                sev_raw = iss.get("severity", "WARNING")
                sev = "critical" if sev_raw == "ERROR" else "warning"

                # Map specific known messages to cleaner labels
                if "price" in msg.lower():
                    label = f"Missing Price ({rich_type})"
                elif "availability" in msg.lower():
                    label = f"Missing Availability ({rich_type})"
                elif "breadcrumb" in rich_type.lower():
                    label = f"Breadcrumb Schema Error"
                elif "invalid" in msg.lower() or "error" in msg.lower():
                    label = f"Invalid {rich_type} Schema"
                else:
                    label = f"{rich_type} Schema: {msg}"

                issues.append(_make_issue(
                    url, label, "schema", sev,
                    {"schema_type": rich_type, "schema_message": msg},
                ))

        # If richResults verdict is FAIL but no items with issues, flag generically
        if rr_verdict == "FAIL" and not any(item.get("issues") for item in detected_items):
            issues.append(_make_issue(
                url,
                "Invalid Product Schema",
                "schema",
                "critical",
                {"schema_type": "Product"},
            ))

    return issues


def _extract_crawl_health_issues(inspections: dict[str, dict]) -> list[dict]:
    issues = []
    cutoff = datetime.utcnow() - timedelta(days=_STALE_CRAWL_DAYS)

    for url, result in inspections.items():
        idx = result.get("indexStatusResult", {})
        last_crawl_str = idx.get("lastCrawlTime", "")
        crawled_as = idx.get("crawledAs", "")

        # Never crawled
        if not last_crawl_str:
            issues.append(_make_issue(
                url,
                "Never Crawled by Google",
                "crawl_health",
                "critical",
            ))
            continue

        # Stale crawl
        try:
            last_crawl_dt = datetime.fromisoformat(last_crawl_str.replace("Z", "+00:00"))
            last_crawl_naive = last_crawl_dt.replace(tzinfo=None)
            if last_crawl_naive < cutoff:
                days_ago = (datetime.utcnow() - last_crawl_naive).days
                issues.append(_make_issue(
                    url,
                    f"Stale Crawl ({days_ago} days ago)",
                    "crawl_health",
                    "warning",
                    {"last_crawl": last_crawl_str, "days_since_crawl": days_ago},
                ))
        except Exception:
            pass

        # Desktop-only crawl (mobile-first indexing issue)
        if crawled_as == "DESKTOP":
            issues.append(_make_issue(
                url,
                "Crawled as Desktop Only (Not Mobile-First)",
                "crawl_health",
                "warning",
                {"crawled_as": crawled_as},
            ))

    return issues


def _extract_orphan_issues(inspections: dict[str, dict]) -> list[dict]:
    """Pages with zero referring internal URLs (orphan pages)."""
    issues = []
    for url, result in inspections.items():
        idx = result.get("indexStatusResult", {})
        referring = idx.get("referringUrls", [])
        if isinstance(referring, list) and len(referring) == 0:
            # Only flag indexed pages as orphans (non-indexed pages may not have internal links yet)
            verdict = idx.get("verdict", "")
            if verdict == "PASS":
                issues.append(_make_issue(
                    url,
                    "Orphan Page (No Internal Links)",
                    "orphan",
                    "warning",
                ))
    return issues


def _extract_sitemap_membership(
    inspections: dict[str, dict],
    sitemap_urls: set[str],
) -> list[dict]:
    """Flag indexed pages that are not present in any sitemap."""
    issues = []
    for url, result in inspections.items():
        idx = result.get("indexStatusResult", {})
        verdict = idx.get("verdict", "")
        if verdict != "PASS":
            continue  # only flag indexed pages missing from sitemap

        sitemap_refs = idx.get("sitemap", [])
        path = _relative_path(url)
        # Check if this URL is in the set of submitted sitemap URLs
        in_sitemap = bool(sitemap_refs) or url in sitemap_urls
        if not in_sitemap:
            issues.append(_make_issue(
                url,
                "Indexed but Missing from Sitemap",
                "sitemap",
                "warning",
            ))
    return issues


# ─────────────────────────────────────────────────────────────────────────────
# 4. Sitemap Health Issues
# ─────────────────────────────────────────────────────────────────────────────

def _fetch_sitemap_health(site_url: str) -> list[dict]:
    """
    Fetch sitemap-level health issues:
    - Sitemap has errors
    - Sitemap has warnings
    - Sitemap not fetched in 7+ days
    """
    cache_key = f"seo:gsc_sitemap_health:{site_url}"
    cached = cache_get(cache_key)
    if cached:
        return cached

    issues = []
    stale_cutoff = datetime.utcnow() - timedelta(days=7)

    try:
        service = get_gsc_service_client()
        resp = service.sitemaps().list(siteUrl=site_url).execute()
        sitemaps = resp.get("sitemap", [])

        for sm in sitemaps:
            path = sm.get("path", "")
            errors   = int(sm.get("errors", 0) or 0)
            warnings = int(sm.get("warnings", 0) or 0)
            is_pending = sm.get("isPending", False)
            last_downloaded = sm.get("lastDownloaded", "")

            display_url = path

            if errors > 0:
                issues.append({
                    "resource_type": "Sitemap",
                    "url": display_url,
                    "full_url": display_url,
                    "issue": f"Sitemap Has {errors} Error(s)",
                    "issue_category": "sitemap",
                    "severity": "critical",
                    "sitemap_errors": errors,
                    "sitemap_warnings": warnings,
                })

            if warnings > 0 and errors == 0:
                issues.append({
                    "resource_type": "Sitemap",
                    "url": display_url,
                    "full_url": display_url,
                    "issue": f"Sitemap Has {warnings} Warning(s)",
                    "issue_category": "sitemap",
                    "severity": "warning",
                    "sitemap_warnings": warnings,
                })

            if is_pending:
                issues.append({
                    "resource_type": "Sitemap",
                    "url": display_url,
                    "full_url": display_url,
                    "issue": "Sitemap Processing Stuck (Pending)",
                    "issue_category": "sitemap",
                    "severity": "warning",
                })

            if last_downloaded:
                try:
                    last_dt = datetime.fromisoformat(last_downloaded.replace("Z", "+00:00"))
                    last_dt_naive = last_dt.replace(tzinfo=None)
                    if last_dt_naive < stale_cutoff:
                        days_ago = (datetime.utcnow() - last_dt_naive).days
                        issues.append({
                            "resource_type": "Sitemap",
                            "url": display_url,
                            "full_url": display_url,
                            "issue": f"Sitemap Not Fetched in {days_ago} Days",
                            "issue_category": "sitemap",
                            "severity": "warning",
                            "last_downloaded": last_downloaded,
                        })
                except Exception:
                    pass

    except Exception as e:
        logger.warning(f"Sitemap health fetch failed: {e}")

    cache_set(cache_key, issues, ttl=_SITEMAP_TTL)
    return issues


# ─────────────────────────────────────────────────────────────────────────────
# 5. Summary Builder
# ─────────────────────────────────────────────────────────────────────────────

def _build_summary(issues: list[dict]) -> dict[str, Any]:
    """Build aggregate counts by category, severity, and resource type."""
    by_category: dict[str, int]       = {}
    by_severity: dict[str, int]       = {}
    by_resource_type: dict[str, int]  = {}

    for iss in issues:
        cat  = iss.get("issue_category", "other")
        sev  = iss.get("severity", "info")
        rtype = iss.get("resource_type", "Other")

        by_category[cat]   = by_category.get(cat, 0) + 1
        by_severity[sev]   = by_severity.get(sev, 0) + 1
        by_resource_type[rtype] = by_resource_type.get(rtype, 0) + 1

    return {
        "total": len(issues),
        "critical": by_severity.get("critical", 0),
        "warning":  by_severity.get("warning", 0),
        "info":     by_severity.get("info", 0),
        "by_category": by_category,
        "by_severity": by_severity,
        "by_resource_type": by_resource_type,
    }


# ─────────────────────────────────────────────────────────────────────────────
# 7. Main Entry Point
# ─────────────────────────────────────────────────────────────────────────────

def get_gsc_audit_data(
    start_date: str,
    end_date: str,
    site_url: str = DEFAULT_SITE_URL,
    force: bool = False,
    detail: bool = False,
) -> dict[str, Any]:
    """
    Fetch all GSC technical audit issues in parallel.

    Data collected:
      - Indexing issues (19 items from your original list)
      - Canonical issues
      - Schema/Rich Results issues
      - Crawl health (never crawled, stale, desktop-only)
      - Sitemap health (errors, warnings, stale, missing URLs)
      - Orphan pages (zero internal links)
      - Search Analytics URLs used only as an additional URL source

    Returns:
      {
        "issues": [...],
        "summary": {...},
        "total_inspected": int,
        "total_urls": int,
        "last_updated": str,
        "_cached": bool (only present if served from Redis),
        "inspections": {...},  # only when detail=True
      }
    """
    logger.info(f"[GSC Audit] Starting full audit for {site_url} | {start_date} → {end_date}")

    # ── Phase 1: Collect URLs in parallel ────────────────────────────────
    with ThreadPoolExecutor(max_workers=3) as pool:
        f_sitemap_urls  = pool.submit(_fetch_urls_from_sitemaps, get_gsc_service_client(), site_url)
        f_analytics_urls = pool.submit(_fetch_urls_from_analytics, site_url, start_date, end_date)
        f_sitemap_health = pool.submit(_fetch_sitemap_health, site_url)

    sitemap_urls_list  = f_sitemap_urls.result()
    analytics_urls     = f_analytics_urls.result()
    sitemap_issues     = f_sitemap_health.result()

    # Merge URL sources with cache-first priority ordering.
    #
    # Strategy:
    #   Tier 1 — Already-cached URLs (Redis or DB):  ZERO quota cost, always use these first
    #   Tier 2 — Analytics URLs not yet cached:       sorted by traffic (high→low), use quota wisely
    #   Tier 3 — Sitemap URLs not yet cached:         fill remaining slots
    #
    # This guarantees we maximise cache hits within the 500-URL limit and never
    # waste quota on URLs we have already inspected.

    # Build the full candidate set (analytics first for traffic ordering, then sitemap)
    seen: set[str] = set()
    all_candidates: list[str] = []
    for url in analytics_urls:
        if url and url not in seen:
            seen.add(url)
            all_candidates.append(url)
    for url in sitemap_urls_list:
        if url and url not in seen:
            seen.add(url)
            all_candidates.append(url)
    sitemap_url_set = set(sitemap_urls_list)

    # Find candidates already stored in SQLite DB
    db_urls: set[str] = set()
    try:
        from database import get_db
        with get_db() as conn:
            rows = conn.execute(
                "SELECT url FROM gsc_url_inspections WHERE site_url = ?",
                (site_url,),
            ).fetchall()
            db_urls = {r["url"] for r in rows}
    except Exception as e:
        logger.error(f"[GSC Audit] Failed to read database URLs: {e}")

    # Uncached URLs are candidates not yet in DB
    uncached_urls: list[str] = [url for url in all_candidates if url not in db_urls]

    # ── Phase 2: URL Inspection (Live API call only on force refresh) ─────
    quota_ctx = _make_quota_context()
    token_error = False
    auth_error_message = ""
    newly_inspected_count = 0
    sync_status = "idle"

    if force:
        try:
            client = get_gsc_service_client()
            if client is None:
                token_error = True
                auth_error_message = "Google Search Console authentication failed. Please check gsc_token.json."
                logger.error(f"[GSC Audit] {auth_error_message}")
        except Exception as e:
            token_error = True
            auth_error_message = f"Google authentication error: {e}"
            logger.error(f"[GSC Audit] {auth_error_message}")

        if token_error:
            sync_status = "token_error"
            _set_sync_state("last_sync_status", "token_error")
            _set_sync_state("last_sync_new_count", "0")
        elif not uncached_urls:
            sync_status = "no_new_urls"
            _set_sync_state("last_sync_status", "no_new_urls")
            _set_sync_state("last_sync_new_count", "0")
            logger.info("[GSC Audit] All candidates already inspected in database. 0 new URLs to inspect.")
        else:
            logger.info(f"[GSC Audit] Force refresh requested. Inspecting next 500 uncached URLs...")
            # Inspect the next batch of 500 uncached URLs
            to_inspect = uncached_urls[:_MAX_INSPECT_URLS]
            # Inspect and save to DB
            _, newly_inspected_count = _fetch_all_inspections(site_url, to_inspect, force=True, quota_ctx=quota_ctx)

            if _is_quota_exceeded(quota_ctx) and newly_inspected_count == 0:
                sync_status = "quota_exceeded"
                _set_sync_state("last_sync_status", "quota_exceeded")
                _set_sync_state("last_sync_new_count", "0")
                logger.warning("[GSC Audit] Quota exceeded with 0 new URLs inspected.")
            elif newly_inspected_count > 0:
                sync_status = "success"
                now_iso = datetime.now(timezone.utc).isoformat()
                _set_sync_state("last_successful_sync_at", now_iso)
                _set_sync_state("last_sync_status", "success")
                _set_sync_state("last_sync_new_count", str(newly_inspected_count))
                logger.info(f"[GSC Audit] Successfully inspected and saved {newly_inspected_count} new URLs.")
            else:
                sync_status = "failed"
                _set_sync_state("last_sync_status", "failed")
                _set_sync_state("last_sync_new_count", "0")
                logger.warning("[GSC Audit] Sync completed with 0 new URLs inspected.")
    else:
        sync_status = _get_sync_state("last_sync_status") or "idle"

    # Now load ALL inspected URLs from SQLite DB (both historical and new)
    inspections: dict[str, dict] = {}
    last_sync = _get_sync_state("last_successful_sync_at")
    try:
        from database import get_db
        with get_db() as conn:
            rows = conn.execute(
                "SELECT url, result_json FROM gsc_url_inspections WHERE site_url = ?",
                (site_url,),
            ).fetchall()
            for r in rows:
                if _is_inspectable_url(r["url"]):
                    inspections[r["url"]] = json.loads(r["result_json"])

            # If last_successful_sync_at is not recorded yet, check historical MAX(fetched_at)
            # but only if sync_status was not a failure/quota error
            if not last_sync and sync_status not in ("quota_exceeded", "failed", "token_error"):
                ts_row = conn.execute(
                    "SELECT MAX(fetched_at) AS last_sync FROM gsc_url_inspections WHERE site_url = ?",
                    (site_url,),
                ).fetchone()
                if ts_row and ts_row["last_sync"]:
                    last_sync = ts_row["last_sync"]
    except Exception as e:
        logger.error(f"[GSC Audit] Failed to load DB inspections or last_sync: {e}")

    logger.info(f"[GSC Audit] Loaded {len(inspections)} inspectable page URLs from database")

    # ── Phase 3: Extract all issue types from inspection results ──────────
    issues: list[dict] = []
    issues += _extract_indexing_issues(inspections)
    issues += _extract_canonical_issues(inspections)
    issues += _extract_schema_issues(inspections)
    issues += _extract_crawl_health_issues(inspections)
    issues += _extract_orphan_issues(inspections)
    issues += _extract_sitemap_membership(inspections, sitemap_url_set)
    issues += sitemap_issues

    # ── Phase 4: Sort — critical first, then warning, then info ──────────
    sev_order = {"critical": 0, "warning": 1, "info": 2}
    issues.sort(key=lambda x: (sev_order.get(x.get("severity", "info"), 3), x.get("url", "")))

    # Enrich issues with raw inspection data when detail=True
    if detail:
        issues = [
            _enrich_issue_with_inspection(issue, inspections.get(issue["full_url"], {}))
            for issue in issues
        ]

    result = {
        "site_url": site_url,
        "issues": issues,
        "summary": _build_summary(issues),
        "total_inspected": len(inspections),
        "total_urls": len(all_candidates),
        "token_error": token_error,
        "auth_error_message": auth_error_message,
        "sync_status": sync_status,
        "new_inspected": newly_inspected_count,
        "quota_exceeded": _is_quota_exceeded(quota_ctx),
        "data_sources": {
            "sitemap_urls": len(sitemap_urls_list),
            "analytics_urls": len(analytics_urls),
            "url_inspection_limit": _MAX_INSPECT_URLS,
            "url_inspection_quota_exceeded": _is_quota_exceeded(quota_ctx),
            "sitemap_issues": len(sitemap_issues),
            "token_error": token_error,
        },
        "last_updated": last_sync,
        "last_synced_at": last_sync,
    }

    if detail:
        result["inspections"] = inspections

    logger.info(f"[GSC Audit] Done — {len(issues)} issues found")
    return result
