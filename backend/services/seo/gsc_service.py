"""
Google Search Console (GSC) Data Service.
Fetches raw GSC queries/pages/devices/countries data in parallel and calculates
derived SEO opportunity, alert, and trend reports dynamically.
"""
from __future__ import annotations

import os
import json
import logging
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, date, timedelta
from pathlib import Path
from typing import Any
from collections import defaultdict

from google.auth.exceptions import RefreshError
from google.auth.transport.requests import Request as AuthRequest
from google.oauth2 import service_account
from google.oauth2.credentials import Credentials as UserCredentials
from googleapiclient.discovery import build
from googleapiclient.errors import HttpError

from config import settings
from redis_cache import cache_get, cache_set

# Logging
logger = logging.getLogger("gsc_service")

# Paths & Defaults
BACKEND_DIR = Path(__file__).parents[2]
DEFAULT_SITE_URL = os.getenv("GSC_SITE_URL", "sc-domain:thedressoutlet.com")
DEFAULT_TOKEN_PATH = Path(os.getenv("GSC_TOKEN_JSON", str(BACKEND_DIR / "gsc_token.json")))
DEFAULT_SA_PATH = Path(os.getenv("GSC_SERVICE_ACCOUNT_JSON", str(BACKEND_DIR / "service_account.json")))
SCOPES = ["https://www.googleapis.com/auth/webmasters.readonly"]
SEARCH_TYPES = ("web", "image", "video")
DEFAULT_BRAND_TERMS = ("the dress outlet", "thedressoutlet", "dress outlet", "tdo")

_GSC_CACHE_TTL = 12 * 3600  # 12 hours caching for GSC search data
_ROW_LIMIT = 15000  # Safe page size limit for quick parallel fetches


def get_gsc_service_client(token_path: Path = DEFAULT_TOKEN_PATH, service_account_path: Path = DEFAULT_SA_PATH):
    """Get authenticated GSC service client."""
    if token_path.exists():
        try:
            token_data = json.loads(token_path.read_text(encoding="utf-8"))
            creds = UserCredentials.from_authorized_user_info(token_data, SCOPES)
            if creds and creds.expired and creds.refresh_token:
                creds.refresh(AuthRequest())
                token_path.write_text(creds.to_json(), encoding="utf-8")
                logger.info(f"Refreshed OAuth token: {token_path}")
            if creds and creds.valid:
                return build("searchconsole", "v1", credentials=creds, cache_discovery=False)
        except RefreshError as exc:
            logger.error(f"OAuth refresh failed: {exc}")
        except Exception as exc:
            logger.error(f"OAuth load failed: {exc}")

    if service_account_path.exists():
        logger.info(f"Using service account: {service_account_path}")
        creds = service_account.Credentials.from_service_account_file(
            str(service_account_path),
            scopes=SCOPES,
        )
        return build("searchconsole", "v1", credentials=creds, cache_discovery=False)

    raise RuntimeError(
        f"No usable Google credentials found. Tried token={token_path} and service_account={service_account_path}"
    )


def fetch_gsc_raw(
    service,
    site_url: str,
    start_date: str,
    end_date: str,
    dimensions: list[str],
    row_limit: int = _ROW_LIMIT,
    search_type: str = "web",
) -> list[dict[str, Any]]:
    """Fetch all rows for a dimension set and search type."""
    all_rows: list[dict[str, Any]] = []
    start_row = 0
    while True:
        body = {
            "startDate": start_date,
            "endDate": end_date,
            "dimensions": dimensions,
            "rowLimit": row_limit,
            "startRow": start_row,
            "searchType": search_type,
            "dataState": "final",
        }
        res = service.searchanalytics().query(siteUrl=site_url, body=body).execute()
        rows = res.get("rows", [])
        if not rows:
            break
        all_rows.extend(rows)
        if len(rows) < row_limit:
            break
        start_row += row_limit
    return all_rows


def metric_row(raw: dict[str, Any], dimensions: list[str]) -> dict[str, Any]:
    row = dict(zip(dimensions, raw.get("keys", [])))
    clicks = float(raw.get("clicks", 0) or 0)
    impressions = float(raw.get("impressions", 0) or 0)
    row["clicks"] = round(clicks, 4)
    row["impressions"] = round(impressions, 4)
    row["ctr"] = round(float(raw.get("ctr", 0) or 0), 6)
    row["position"] = round(float(raw.get("position", 0) or 0), 2)
    return row


def rows_to_records(rows: list[dict[str, Any]], dimensions: list[str]) -> list[dict[str, Any]]:
    return [metric_row(row, dimensions) for row in rows]


def pct_change(current: float, previous: float) -> float | None:
    if previous == 0:
        return None
    return round(((current - previous) / previous) * 100, 2)


def compare_records(
    current: list[dict[str, Any]],
    previous: list[dict[str, Any]],
    key: str,
    min_previous_impressions: int = 0,
) -> list[dict[str, Any]]:
    curr_map = {str(row.get(key, "")): row for row in current if row.get(key)}
    prev_map = {str(row.get(key, "")): row for row in previous if row.get(key)}
    keys = set(curr_map) | set(prev_map)
    compared = []
    for item_key in keys:
        curr = curr_map.get(item_key, {})
        prev = prev_map.get(item_key, {})
        curr_clicks = float(curr.get("clicks", 0) or 0)
        prev_clicks = float(prev.get("clicks", 0) or 0)
        curr_impr = float(curr.get("impressions", 0) or 0)
        prev_impr = float(prev.get("impressions", 0) or 0)
        if prev_impr < min_previous_impressions and curr_impr < min_previous_impressions:
            continue
        compared.append({
            key: item_key,
            "current_clicks": curr_clicks,
            "previous_clicks": prev_clicks,
            "click_change": round(curr_clicks - prev_clicks, 4),
            "click_change_pct": pct_change(curr_clicks, prev_clicks),
            "current_impressions": curr_impr,
            "previous_impressions": prev_impr,
            "impression_change": round(curr_impr - prev_impr, 4),
            "impression_change_pct": pct_change(curr_impr, prev_impr),
            "current_ctr": curr.get("ctr", 0),
            "previous_ctr": prev.get("ctr", 0),
            "ctr_change": round(float(curr.get("ctr", 0) or 0) - float(prev.get("ctr", 0) or 0), 6),
            "current_position": curr.get("position", 0),
            "previous_position": prev.get("position", 0),
            "position_change": round(float(curr.get("position", 0) or 0) - float(prev.get("position", 0) or 0), 2),
        })
    return compared


def is_brand_query(query: str, brand_terms: list[str]) -> bool:
    q = query.lower()
    return any(term.lower() in q for term in brand_terms)


def aggregate_brand(records: list[dict[str, Any]], brand_terms: list[str]) -> list[dict[str, Any]]:
    buckets = {
        "brand": {"search_group": "brand", "clicks": 0.0, "impressions": 0.0},
        "non_brand": {"search_group": "non_brand", "clicks": 0.0, "impressions": 0.0},
    }
    weighted_position = {"brand": 0.0, "non_brand": 0.0}
    for row in records:
        group = "brand" if is_brand_query(str(row.get("query", "")), brand_terms) else "non_brand"
        clicks = float(row.get("clicks", 0) or 0)
        impressions = float(row.get("impressions", 0) or 0)
        buckets[group]["clicks"] += clicks
        buckets[group]["impressions"] += impressions
        weighted_position[group] += float(row.get("position", 0) or 0) * impressions

    result = []
    for group, row in buckets.items():
        impressions = row["impressions"]
        row["ctr"] = round(row["clicks"] / impressions, 6) if impressions else 0
        row["position"] = round(weighted_position[group] / impressions, 2) if impressions else 0
        row["clicks"] = round(row["clicks"], 4)
        row["impressions"] = round(impressions, 4)
        result.append(row)
    return result


def daily_trends(records: list[dict[str, Any]], item_key: str) -> list[dict[str, Any]]:
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in records:
        if row.get(item_key):
            grouped[str(row[item_key])].append(row)

    trends = []
    for key, rows in grouped.items():
        rows = sorted(rows, key=lambda r: str(r.get("date", "")))
        if len(rows) < 4:
            continue
        mid = len(rows) // 2
        first_clicks = sum(float(r.get("clicks", 0) or 0) for r in rows[:mid])
        second_clicks = sum(float(r.get("clicks", 0) or 0) for r in rows[mid:])
        first_impr = sum(float(r.get("impressions", 0) or 0) for r in rows[:mid])
        second_impr = sum(float(r.get("impressions", 0) or 0) for r in rows[mid:])
        trends.append({
            item_key: key,
            "first_half_clicks": round(first_clicks, 4),
            "second_half_clicks": round(second_clicks, 4),
            "click_trend_pct": pct_change(second_clicks, first_clicks),
            "first_half_impressions": round(first_impr, 4),
            "second_half_impressions": round(second_impr, 4),
            "impression_trend_pct": pct_change(second_impr, first_impr),
        })
    return trends


def unique_by(rows: list[dict[str, Any]], key: str) -> list[dict[str, Any]]:
    seen = set()
    result = []
    for row in rows:
        value = row.get(key)
        if value in seen:
            continue
        seen.add(value)
        result.append(row)
    return result


def summarize_totals(records: list[dict[str, Any]]) -> dict[str, Any]:
    clicks = sum(float(r.get("clicks", 0) or 0) for r in records)
    impressions = sum(float(r.get("impressions", 0) or 0) for r in records)
    weighted_position = sum(float(r.get("position", 0) or 0) * float(r.get("impressions", 0) or 0) for r in records)
    return {
        "clicks": round(clicks, 4),
        "impressions": round(impressions, 4),
        "ctr": round(clicks / impressions, 6) if impressions else 0,
        "avg_position": round(weighted_position / impressions, 2) if impressions else 0,
    }


def fetch_optional_search_appearance(
    site_url: str,
    start_date: str,
    end_date: str,
    row_limit: int = _ROW_LIMIT,
) -> list[dict[str, Any]]:
    rows = []
    service = get_gsc_service_client()
    for search_type in SEARCH_TYPES:
        try:
            raw_rows = fetch_gsc_raw(
                service,
                site_url,
                start_date,
                end_date,
                ["searchAppearance"],
                row_limit,
                search_type=search_type,
            )
            records = rows_to_records(raw_rows, ["searchAppearance"])
            for row in records:
                row["search_type"] = search_type
            rows.extend(records)
        except HttpError as exc:
            logger.warning(f"Search appearance skipped for {search_type}: {exc}")
            continue
    return rows


def get_gsc_dashboard_data(start_date: str, end_date: str, site_url: str = DEFAULT_SITE_URL, force: bool = False) -> dict[str, Any]:
    """
    Retrieve and calculate GSC metrics for current and previous windows.
    Runs queries in parallel and caches results.
    """
    cache_key = f"seo:gsc_dashboard:{start_date}:{end_date}"
    if not force:
        cached = cache_get(cache_key)
        if cached:
            cached["_cached"] = True
            return cached

    # Resolve date windows
    start = datetime.strptime(start_date, "%Y-%m-%d").date()
    end = datetime.strptime(end_date, "%Y-%m-%d").date()
    days = (end - start).days + 1
    prev_end = start - timedelta(days=1)
    prev_start = prev_end - timedelta(days=days - 1)

    prev_start_str = prev_start.isoformat()
    prev_end_str = prev_end.isoformat()

    raw_specs = {
        "query_page": ["query", "page"],
        "queries": ["query"],
        "pages": ["page"],
        "countries": ["country"],
        "devices": ["device"],
    }


    current_raw: dict[str, list] = {}
    previous_raw: dict[str, list] = {}

    # Parallel GSC calls (14 raw fetches + 3 search types + 1 search appearance)
    # We initialize the service client inside each thread context because
    # discovery client objects are not thread-safe.
    def _fetch_current(name: str, dimensions: list[str]):
        service = get_gsc_service_client()
        res = fetch_gsc_raw(service, site_url, start_date, end_date, dimensions)
        return name, rows_to_records(res, dimensions)

    def _fetch_previous(name: str, dimensions: list[str]):
        service = get_gsc_service_client()
        res = fetch_gsc_raw(service, site_url, prev_start_str, prev_end_str, dimensions)
        return name, rows_to_records(res, dimensions)

    def _fetch_search_type(stype: str):
        service = get_gsc_service_client()
        res = fetch_gsc_raw(service, site_url, start_date, end_date, [], search_type=stype)
        totals = summarize_totals(rows_to_records(res, []))
        totals["search_type"] = stype
        return totals

    with ThreadPoolExecutor(max_workers=20) as executor:
        # Submit raw spec queries
        curr_futures = [executor.submit(_fetch_current, name, dims) for name, dims in raw_specs.items()]
        prev_futures = [executor.submit(_fetch_previous, name, dims) for name, dims in raw_specs.items()]
        
        # Submit search types
        st_futures = [executor.submit(_fetch_search_type, stype) for stype in SEARCH_TYPES]
        
        # Submit search appearance
        sa_future = executor.submit(fetch_optional_search_appearance, site_url, start_date, end_date)

        # Resolve raw specs
        for fut in curr_futures:
            name, recs = fut.result()
            current_raw[name] = recs
            
        for fut in prev_futures:
            name, recs = fut.result()
            previous_raw[name] = recs

        # Resolve search types
        search_types = [fut.result() for fut in st_futures]
        
        # Resolve search appearance
        search_appearance = sa_future.result()

    # Derived Calculations
    brand_terms = list(DEFAULT_BRAND_TERMS)
    queries = current_raw["queries"]
    pages = current_raw["pages"]
    query_page = current_raw["query_page"]
    prev_queries = previous_raw["queries"]
    prev_pages = previous_raw["pages"]

    # Map each query to its top ranking landing page from query_page
    query_top_page: dict[str, str] = {}
    query_page_metrics: dict[str, tuple[float, float]] = {}
    for row in query_page:
        q = row.get("query")
        p = row.get("page")
        if q and p:
            clicks = float(row.get("clicks", 0) or 0)
            impr = float(row.get("impressions", 0) or 0)
            curr_best = query_page_metrics.get(q)
            if curr_best is None or (clicks > curr_best[0]) or (clicks == curr_best[0] and impr > curr_best[1]):
                query_page_metrics[q] = (clicks, impr)
                query_top_page[q] = p

    query_compare = compare_records(queries, prev_queries, "query")
    for r in query_compare:
        q = r.get("query")
        if q and q in query_top_page:
            r["page"] = query_top_page[q]

    page_compare = compare_records(pages, prev_pages, "page")

    trending_queries = sorted(
        [r for r in query_compare if r["current_impressions"] >= 50 and (r["impression_change"] > 0 or r["click_change"] > 0)],
        key=lambda r: (r["impression_change"], r["click_change"]),
        reverse=True,
    )
    declining_queries = sorted(
        [r for r in query_compare if r["previous_clicks"] >= 5 and r["click_change"] < 0],
        key=lambda r: r["click_change"],
    )
    new_queries = sorted(
        [r for r in query_compare if r["previous_impressions"] == 0 and r["current_impressions"] > 0],
        key=lambda r: r["current_impressions"],
        reverse=True,
    )
    lost_queries = sorted(
        [r for r in query_compare if r["current_impressions"] == 0 and r["previous_impressions"] > 0],
        key=lambda r: r["previous_impressions"],
        reverse=True,
    )

    traffic_loss_pages = sorted(
        [r for r in page_compare if r["previous_clicks"] >= 5 and r["click_change"] < 0],
        key=lambda r: r["click_change"],
    )
    fastest_growing_pages = sorted(
        [r for r in page_compare if r["current_impressions"] >= 50 and (r["click_change"] > 0 or r["impression_change"] > 0)],
        key=lambda r: (r["click_change"], r["impression_change"]),
        reverse=True,
    )

    low_ctr_pages = sorted(
        [r for r in pages if float(r.get("impressions", 0) or 0) >= 1000 and float(r.get("ctr", 0) or 0) < 0.05],
        key=lambda r: float(r.get("impressions", 0) or 0),
        reverse=True,
    )
    zero_click_pages = sorted(
        [r for r in pages if float(r.get("clicks", 0) or 0) == 0 and float(r.get("impressions", 0) or 0) > 0],
        key=lambda r: float(r.get("impressions", 0) or 0),
        reverse=True,
    )
    page_2_keywords = sorted(
        [r for r in query_page if 11 <= float(r.get("position", 0) or 0) <= 20],
        key=lambda r: (float(r.get("position", 0) or 0), -float(r.get("impressions", 0) or 0)),
    )
    close_to_top = sorted(
        [r for r in query_page if 4 <= float(r.get("position", 0) or 0) <= 10],
        key=lambda r: (float(r.get("position", 0) or 0), -float(r.get("impressions", 0) or 0)),
    )
    untapped = sorted(
        [r for r in query_page if float(r.get("impressions", 0) or 0) >= 500 and float(r.get("clicks", 0) or 0) <= 5],
        key=lambda r: float(r.get("impressions", 0) or 0),
        reverse=True,
    )

    q_pages: dict[str, set[str]] = defaultdict(set)
    for row in query_page:
        if row.get("query") and row.get("page"):
            q_pages[str(row["query"])].add(str(row["page"]))
    cannibalized = sorted(
        [
            {"query": query, "page_count": len(page_set), "pages": " | ".join(sorted(page_set)[:10])}
            for query, page_set in q_pages.items()
            if len(page_set) > 1
        ],
        key=lambda r: r["page_count"],
        reverse=True,
    )

    # Comparisons for Countries and Devices
    countries_compare = compare_records(current_raw["countries"], previous_raw["countries"], "country")
    devices_compare = compare_records(current_raw["devices"], previous_raw["devices"], "device")

    # Final Payload
    payload = {
        "start_date": start_date,
        "end_date": end_date,
        "days": days,
        "traffic_performance": summarize_totals(queries),
        "previous_traffic_performance": summarize_totals(prev_queries),
        "brand_vs_non_brand": aggregate_brand(queries, brand_terms),
        "trending_queries": trending_queries,
        "new_queries": new_queries,
        "declining_queries": declining_queries,
        "lost_queries": lost_queries,
        "traffic_loss_pages": traffic_loss_pages,
        "fastest_growing_pages": fastest_growing_pages,
        "low_ctr_pages": low_ctr_pages,
        "zero_click_pages": zero_click_pages,
        "page_2_keywords": page_2_keywords,
        "pages_close_to_top": close_to_top,
        "untapped_keyword_opportunities": untapped,
        "cannibalized_queries": cannibalized,
        "significant_traffic_drops": traffic_loss_pages,
        "significant_ranking_losses": sorted(
            [r for r in query_compare if r["position_change"] and r["position_change"] > 3],
            key=lambda r: r["position_change"],
            reverse=True,
        ),
        "ctr_declines": sorted(
            [r for r in query_compare if r["previous_ctr"] and r["ctr_change"] < -0.01],
            key=lambda r: r["ctr_change"],
        ),
        "high_opportunity_pages": unique_by(untapped + page_2_keywords + close_to_top, "page"),
        "countries": sorted(countries_compare, key=lambda x: x["current_clicks"], reverse=True),
        "devices": devices_compare,
        "search_types": search_types,
        "search_appearance": search_appearance,
        "_meta": {
            "generated_at": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        },
        "_cached": False,
    }

    cache_set(cache_key, payload, ttl=_GSC_CACHE_TTL)
    return payload


def fetch_query_page_cached(service, site_url: str, start_date: str, end_date: str, force: bool = False) -> list[dict[str, Any]]:
    """Fetch raw query+page GSC records and cache the structured list in Redis for 12h."""
    cache_key = f"seo:gsc_raw_query_page:{start_date}:{end_date}"
    if not force:
        cached = cache_get(cache_key)
        if cached:
            return cached
    res = fetch_gsc_raw(service, site_url, start_date, end_date, ["query", "page"])
    records = rows_to_records(res, ["query", "page"])
    cache_set(cache_key, records, ttl=_GSC_CACHE_TTL)
    return records


def get_gsc_overview_data(start_date: str, end_date: str, site_url: str = DEFAULT_SITE_URL, force: bool = False) -> dict[str, Any]:
    """Retrieve and calculate GSC metrics for current and previous windows (totals, devices, countries, search types, appearances)."""
    cache_key = f"seo:gsc_overview:{start_date}:{end_date}"
    if not force:
        cached = cache_get(cache_key)
        if cached:
            cached["_cached"] = True
            return cached

    # Resolve date windows
    start = datetime.strptime(start_date, "%Y-%m-%d").date()
    end = datetime.strptime(end_date, "%Y-%m-%d").date()
    days = (end - start).days + 1
    prev_end = start - timedelta(days=1)
    prev_start = prev_end - timedelta(days=days - 1)

    prev_start_str = prev_start.isoformat()
    prev_end_str = prev_end.isoformat()

    def _fetch_overall_current():
        service = get_gsc_service_client()
        res = fetch_gsc_raw(service, site_url, start_date, end_date, [])
        return summarize_totals(rows_to_records(res, []))

    def _fetch_overall_previous():
        service = get_gsc_service_client()
        res = fetch_gsc_raw(service, site_url, prev_start_str, prev_end_str, [])
        return summarize_totals(rows_to_records(res, []))

    def _fetch_countries_current():
        service = get_gsc_service_client()
        res = fetch_gsc_raw(service, site_url, start_date, end_date, ["country"])
        return rows_to_records(res, ["country"])

    def _fetch_countries_previous():
        service = get_gsc_service_client()
        res = fetch_gsc_raw(service, site_url, prev_start_str, prev_end_str, ["country"])
        return rows_to_records(res, ["country"])

    def _fetch_devices_current():
        service = get_gsc_service_client()
        res = fetch_gsc_raw(service, site_url, start_date, end_date, ["device"])
        return rows_to_records(res, ["device"])

    def _fetch_devices_previous():
        service = get_gsc_service_client()
        res = fetch_gsc_raw(service, site_url, prev_start_str, prev_end_str, ["device"])
        return rows_to_records(res, ["device"])

    def _fetch_search_type(stype: str):
        service = get_gsc_service_client()
        res = fetch_gsc_raw(service, site_url, start_date, end_date, [], search_type=stype)
        totals = summarize_totals(rows_to_records(res, []))
        totals["search_type"] = stype
        return totals

    with ThreadPoolExecutor(max_workers=14) as executor:
        f_overall_curr = executor.submit(_fetch_overall_current)
        f_overall_prev = executor.submit(_fetch_overall_previous)
        f_countries_curr = executor.submit(_fetch_countries_current)
        f_countries_prev = executor.submit(_fetch_countries_previous)
        f_devices_curr = executor.submit(_fetch_devices_current)
        f_devices_prev = executor.submit(_fetch_devices_previous)
        
        # Submit search types
        st_futures = [executor.submit(_fetch_search_type, stype) for stype in SEARCH_TYPES]
        
        # Submit search appearance
        sa_future = executor.submit(fetch_optional_search_appearance, site_url, start_date, end_date)

        # Resolve
        overall_current = f_overall_curr.result()
        overall_previous = f_overall_prev.result()
        countries_curr = f_countries_curr.result()
        countries_prev = f_countries_prev.result()
        devices_curr = f_devices_curr.result()
        devices_prev = f_devices_prev.result()
        search_types = [fut.result() for fut in st_futures]
        search_appearance = sa_future.result()

    countries_compare = compare_records(countries_curr, countries_prev, "country")
    devices_compare = compare_records(devices_curr, devices_prev, "device")

    payload = {
        "start_date": start_date,
        "end_date": end_date,
        "days": days,
        "traffic_performance": overall_current,
        "previous_traffic_performance": overall_previous,
        "countries": sorted(countries_compare, key=lambda x: x["current_clicks"], reverse=True),
        "devices": devices_compare,
        "search_types": search_types,
        "search_appearance": search_appearance,
        "_meta": {
            "generated_at": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        },
        "_cached": False,
    }

    cache_set(cache_key, payload, ttl=_GSC_CACHE_TTL)
    return payload


def get_gsc_queries_data(start_date: str, end_date: str, site_url: str = DEFAULT_SITE_URL, force: bool = False) -> dict[str, Any]:
    """Retrieve and calculate GSC query metrics and brand split."""
    cache_key = f"seo:gsc_queries:{start_date}:{end_date}"
    if not force:
        cached = cache_get(cache_key)
        if cached:
            cached["_cached"] = True
            return cached

    # Resolve date windows
    start = datetime.strptime(start_date, "%Y-%m-%d").date()
    end = datetime.strptime(end_date, "%Y-%m-%d").date()
    days = (end - start).days + 1
    prev_end = start - timedelta(days=1)
    prev_start = prev_end - timedelta(days=days - 1)

    prev_start_str = prev_start.isoformat()
    prev_end_str = prev_end.isoformat()

    def _fetch_queries_current():
        service = get_gsc_service_client()
        res = fetch_gsc_raw(service, site_url, start_date, end_date, ["query"])
        return rows_to_records(res, ["query"])

    def _fetch_queries_previous():
        service = get_gsc_service_client()
        res = fetch_gsc_raw(service, site_url, prev_start_str, prev_end_str, ["query"])
        return rows_to_records(res, ["query"])

    def _fetch_query_page():
        service = get_gsc_service_client()
        return fetch_query_page_cached(service, site_url, start_date, end_date, force=force)

    with ThreadPoolExecutor(max_workers=3) as executor:
        f_queries_curr = executor.submit(_fetch_queries_current)
        f_queries_prev = executor.submit(_fetch_queries_previous)
        f_query_page = executor.submit(_fetch_query_page)

        queries_curr = f_queries_curr.result()
        queries_prev = f_queries_prev.result()
        query_page = f_query_page.result()

    brand_terms = list(DEFAULT_BRAND_TERMS)
    
    # Map each query to its top ranking landing page from query_page
    query_top_page: dict[str, str] = {}
    query_page_metrics: dict[str, tuple[float, float]] = {}
    for row in query_page:
        q = row.get("query")
        p = row.get("page")
        if q and p:
            clicks = float(row.get("clicks", 0) or 0)
            impr = float(row.get("impressions", 0) or 0)
            curr_best = query_page_metrics.get(q)
            if curr_best is None or (clicks > curr_best[0]) or (clicks == curr_best[0] and impr > curr_best[1]):
                query_page_metrics[q] = (clicks, impr)
                query_top_page[q] = p

    query_compare = compare_records(queries_curr, queries_prev, "query")
    for r in query_compare:
        q = r.get("query")
        if q and q in query_top_page:
            r["page"] = query_top_page[q]

    trending_queries = sorted(
        [r for r in query_compare if r["current_impressions"] >= 50 and (r["impression_change"] > 0 or r["click_change"] > 0)],
        key=lambda r: (r["impression_change"], r["click_change"]),
        reverse=True,
    )
    declining_queries = sorted(
        [r for r in query_compare if r["previous_clicks"] >= 5 and r["click_change"] < 0],
        key=lambda r: r["click_change"],
    )
    new_queries = sorted(
        [r for r in query_compare if r["previous_impressions"] == 0 and r["current_impressions"] > 0],
        key=lambda r: r["current_impressions"],
        reverse=True,
    )
    lost_queries = sorted(
        [r for r in query_compare if r["current_impressions"] == 0 and r["previous_impressions"] > 0],
        key=lambda r: r["previous_impressions"],
        reverse=True,
    )
    significant_ranking_losses = sorted(
        [r for r in query_compare if r["position_change"] and r["position_change"] > 3],
        key=lambda r: r["position_change"],
        reverse=True,
    )
    ctr_declines = sorted(
        [r for r in query_compare if r["previous_ctr"] and r["ctr_change"] < -0.01],
        key=lambda r: r["ctr_change"],
    )

    payload = {
        "start_date": start_date,
        "end_date": end_date,
        "days": days,
        "brand_vs_non_brand": aggregate_brand(queries_curr, brand_terms),
        "trending_queries": trending_queries,
        "new_queries": new_queries,
        "declining_queries": declining_queries,
        "lost_queries": lost_queries,
        "significant_ranking_losses": significant_ranking_losses,
        "ctr_declines": ctr_declines,
        "_meta": {
            "generated_at": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        },
        "_cached": False,
    }

    cache_set(cache_key, payload, ttl=_GSC_CACHE_TTL)
    return payload


def get_gsc_pages_data(start_date: str, end_date: str, site_url: str = DEFAULT_SITE_URL, force: bool = False) -> dict[str, Any]:
    """Retrieve and calculate GSC page metrics and MoM page performance."""
    cache_key = f"seo:gsc_pages:{start_date}:{end_date}"
    if not force:
        cached = cache_get(cache_key)
        if cached:
            cached["_cached"] = True
            return cached

    # Resolve date windows
    start = datetime.strptime(start_date, "%Y-%m-%d").date()
    end = datetime.strptime(end_date, "%Y-%m-%d").date()
    days = (end - start).days + 1
    prev_end = start - timedelta(days=1)
    prev_start = prev_end - timedelta(days=days - 1)

    prev_start_str = prev_start.isoformat()
    prev_end_str = prev_end.isoformat()

    def _fetch_pages_current():
        service = get_gsc_service_client()
        res = fetch_gsc_raw(service, site_url, start_date, end_date, ["page"])
        return rows_to_records(res, ["page"])

    def _fetch_pages_previous():
        service = get_gsc_service_client()
        res = fetch_gsc_raw(service, site_url, prev_start_str, prev_end_str, ["page"])
        return rows_to_records(res, ["page"])

    with ThreadPoolExecutor(max_workers=2) as executor:
        f_pages_curr = executor.submit(_fetch_pages_current)
        f_pages_prev = executor.submit(_fetch_pages_previous)

        pages_curr = f_pages_curr.result()
        pages_prev = f_pages_prev.result()

    page_compare = compare_records(pages_curr, pages_prev, "page")

    traffic_loss_pages = sorted(
        [r for r in page_compare if r["previous_clicks"] >= 5 and r["click_change"] < 0],
        key=lambda r: r["click_change"],
    )
    fastest_growing_pages = sorted(
        [r for r in page_compare if r["current_impressions"] >= 50 and (r["click_change"] > 0 or r["impression_change"] > 0)],
        key=lambda r: (r["click_change"], r["impression_change"]),
        reverse=True,
    )
    zero_click_pages = sorted(
        [r for r in pages_curr if float(r.get("clicks", 0) or 0) == 0 and float(r.get("impressions", 0) or 0) > 0],
        key=lambda r: float(r.get("impressions", 0) or 0),
        reverse=True,
    )

    payload = {
        "start_date": start_date,
        "end_date": end_date,
        "days": days,
        "traffic_loss_pages": traffic_loss_pages,
        "fastest_growing_pages": fastest_growing_pages,
        "zero_click_pages": zero_click_pages,
        "_meta": {
            "generated_at": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        },
        "_cached": False,
    }

    cache_set(cache_key, payload, ttl=_GSC_CACHE_TTL)
    return payload


def get_gsc_opportunities_data(start_date: str, end_date: str, site_url: str = DEFAULT_SITE_URL, force: bool = False) -> dict[str, Any]:
    """Retrieve and calculate GSC opportunities and keyword cannibalization."""
    cache_key = f"seo:gsc_opportunities:{start_date}:{end_date}"
    if not force:
        cached = cache_get(cache_key)
        if cached:
            cached["_cached"] = True
            return cached

    # Resolve date windows
    start = datetime.strptime(start_date, "%Y-%m-%d").date()
    end = datetime.strptime(end_date, "%Y-%m-%d").date()
    days = (end - start).days + 1

    service = get_gsc_service_client()
    query_page = fetch_query_page_cached(service, site_url, start_date, end_date, force=force)

    page_2_keywords = sorted(
        [r for r in query_page if 11 <= float(r.get("position", 0) or 0) <= 20],
        key=lambda r: (float(r.get("position", 0) or 0), -float(r.get("impressions", 0) or 0)),
    )
    close_to_top = sorted(
        [r for r in query_page if 4 <= float(r.get("position", 0) or 0) <= 10],
        key=lambda r: (float(r.get("position", 0) or 0), -float(r.get("impressions", 0) or 0)),
    )
    untapped = sorted(
        [r for r in query_page if float(r.get("impressions", 0) or 0) >= 500 and float(r.get("clicks", 0) or 0) <= 5],
        key=lambda r: float(r.get("impressions", 0) or 0),
        reverse=True,
    )

    q_pages: dict[str, set[str]] = defaultdict(set)
    for row in query_page:
        if row.get("query") and row.get("page"):
            q_pages[str(row["query"])].add(str(row["page"]))
    cannibalized = sorted(
        [
            {"query": query, "page_count": len(page_set), "pages": " | ".join(sorted(page_set)[:10])}
            for query, page_set in q_pages.items()
            if len(page_set) > 1
        ],
        key=lambda r: r["page_count"],
        reverse=True,
    )

    payload = {
        "start_date": start_date,
        "end_date": end_date,
        "days": days,
        "page_2_keywords": page_2_keywords,
        "pages_close_to_top": close_to_top,
        "untapped_keyword_opportunities": untapped,
        "high_opportunity_pages": unique_by(untapped + page_2_keywords + close_to_top, "page"),
        "cannibalized_queries": cannibalized,
        "_meta": {
            "generated_at": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        },
        "_cached": False,
    }

    cache_set(cache_key, payload, ttl=_GSC_CACHE_TTL)
    return payload
