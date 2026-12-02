# Loaded with the other parts of this package. Names defined above are shared.
"""
GA4 pageview service Ã¢â‚¬â€ fetches daily pageviews for product URLs.

Auth priority:
  1. token.json / GOOGLE_GA4_TOKEN_JSON (OAuth2 user credentials Ã¢â‚¬â€ auto-refreshes when expired)
  2. service_account.json (service account Ã¢â‚¬â€ never expires)

The GA4 client + credentials are cached in memory.  On every call the code
checks whether the OAuth2 access-token is about to expire (< 5 min left)
and transparently refreshes it, saving the new token back to disk so it
survives server restarts.
"""
import os
import json
import threading
from time import monotonic
from datetime import datetime, timedelta
from config import settings

GA4_PROPERTY_ID = os.getenv("GA4_PROPERTY_ID", "348087917")
_REFRESH_MARGIN_SECONDS = 300  # refresh 5 min before actual expiry

# gRPC timeout for all run_report() calls Ã¢â‚¬â€ prevents threads from hanging
# if a gRPC stream stalls. DeadlineExceeded is caught by existing try/except.
_GA4_TIMEOUT = 8.0


def _ga4_report(client, request):
    """Run a GA4 report with an 8-second gRPC deadline."""
    return client.run_report(request, timeout=_GA4_TIMEOUT)

# Ã¢â€â‚¬Ã¢â€â‚¬ GA4 library imports Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
try:
    from google.analytics.data_v1beta import BetaAnalyticsDataClient
    from google.analytics.data_v1beta.types import (
        RunReportRequest, DateRange, Dimension, Metric,
        FilterExpression, Filter,
    )
    from google.oauth2.credentials import Credentials as UserCredentials
    from google.auth.transport.requests import Request as AuthRequest
    GA4_AVAILABLE = True
except ImportError:
    GA4_AVAILABLE = False

try:
    from google.oauth2 import service_account as sa_module
    SA_AVAILABLE = True
except ImportError:
    SA_AVAILABLE = False


# Ã¢â€â‚¬Ã¢â€â‚¬ In-memory credential cache Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
_lock = threading.Lock()
_cached_creds = None          # google.oauth2 Credentials object
_cached_client = None         # BetaAnalyticsDataClient
_cred_source: str = "none"    # "token.json" | "service_account"
_collection_chart_cache: dict[tuple[str, str, str], tuple[float, list[dict]]] = {}
_COLLECTION_CHART_CACHE_TTL_SECONDS = 300


def _save_refreshed_token(token_path: str, creds) -> None:
    """Persist refreshed OAuth2 token back to disk so it survives restarts."""
    try:
        with open(token_path, "r") as f:
            data = json.load(f)
        data["token"] = creds.token
        if creds.expiry:
            data["expiry"] = creds.expiry.isoformat()
        with open(token_path, "w") as f:
            json.dump(data, f, indent=2)
        print(f"[GA4] Ã°Å¸â€™Â¾ Refreshed token saved to {token_path}")
    except Exception as e:
        print(f"[GA4] Ã¢Å¡Â  Could not persist refreshed token: {e}")


def _needs_refresh(creds) -> bool:
    """True when the access-token is expired or will expire within the margin."""
    if not hasattr(creds, "expiry") or creds.expiry is None:
        return creds.expired if hasattr(creds, "expired") else False
    remaining = (creds.expiry - datetime.utcnow()).total_seconds()
    return remaining < _REFRESH_MARGIN_SECONDS


def _do_refresh(creds, token_path: str | None) -> None:
    """Refresh OAuth2 credentials and save to disk."""
    if not creds.refresh_token:
        raise RuntimeError(
            "token.json has no refresh_token Ã¢â‚¬â€ re-run the OAuth consent flow "
            "to get a new token.json that contains a refresh_token."
        )
    print("[GA4] Ã°Å¸â€â€ž Refreshing expired/expiring OAuth2 token...")
    creds.refresh(AuthRequest())
    print(f"[GA4] Ã¢Å“â€¦ Token refreshed Ã¢â‚¬â€ new expiry: {creds.expiry}")
    if token_path:
        _save_refreshed_token(token_path, creds)


def _load_oauth2(token_path: str):
    """Load OAuth2 user credentials from token.json."""
    with open(token_path, "r", encoding="utf-8-sig") as f:
        token_info = json.load(f)
    creds = UserCredentials.from_authorized_user_info(
        token_info,
        scopes=["https://www.googleapis.com/auth/analytics.readonly"],
    )
    # Immediately refresh if already expired
    if _needs_refresh(creds):
        _do_refresh(creds, token_path)
    return creds


def _load_service_account(sa_path: str):
    """Load service-account credentials."""
    return sa_module.Credentials.from_service_account_file(
        sa_path,
        scopes=["https://www.googleapis.com/auth/analytics.readonly"],
    )


def _clear_dead_local_proxy() -> None:
    """Remove proxy env vars that point at the blocked localhost discard port."""
    dead_proxy_values = {"http://127.0.0.1:9", "https://127.0.0.1:9"}
    for key in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
        if os.environ.get(key) in dead_proxy_values:
            os.environ.pop(key, None)


def _get_ga4_client() -> "BetaAnalyticsDataClient":
    """
    Return a GA4 client with valid credentials.

    - First call: loads from disk, caches in memory.
    - Subsequent calls: returns cached client, auto-refreshing the token
      if it's within 5 min of expiry.
    """
    global _cached_creds, _cached_client, _cred_source

    if not GA4_AVAILABLE:
        raise RuntimeError(
            "google-analytics-data not installed. "
            "Run: pip install google-analytics-data google-auth"
        )

    _clear_dead_local_proxy()

    with _lock:
        token_path = settings.GOOGLE_GA4_TOKEN_JSON
        sa_path = settings.GOOGLE_SERVICE_ACCOUNT_JSON

        # Ã¢â€â‚¬Ã¢â€â‚¬ Already have cached creds Ã¢â€ â€™ check freshness Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
        if _cached_creds is not None and _cached_client is not None:
            if _cred_source == "service_account":
                # Service-account tokens are auto-managed by gRPC
                return _cached_client
            # OAuth2 Ã¢â‚¬â€ check if we need to refresh
            if _needs_refresh(_cached_creds):
                try:
                    _do_refresh(_cached_creds, token_path)
                    # Rebuild client with refreshed creds
                    _cached_client = BetaAnalyticsDataClient(credentials=_cached_creds)
                except Exception as e:
                    print(f"[GA4] Ã¢Å¡Â  Token refresh failed: {e} Ã¢â‚¬â€ will try full reload")
                    _cached_creds = None
                    _cached_client = None
            else:
                return _cached_client

        # Ã¢â€â‚¬Ã¢â€â‚¬ Strategy 1: token.json (OAuth2) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
        if token_path and os.path.exists(token_path):
            print(f"[GA4] Loading OAuth2 credentials from {token_path}")
            try:
                _cached_creds = _load_oauth2(token_path)
                _cached_client = BetaAnalyticsDataClient(credentials=_cached_creds)
                _cred_source = "token.json"
                print(f"[GA4] Ã¢Å“â€¦ OAuth2 client ready (expiry: {_cached_creds.expiry})")
                return _cached_client
            except Exception as e:
                print(f"[GA4] Ã¢Å¡Â  token.json failed: {e}")
                _cached_creds = None
                _cached_client = None

        # Ã¢â€â‚¬Ã¢â€â‚¬ Strategy 2: service_account.json Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
        if sa_path and os.path.exists(sa_path) and SA_AVAILABLE:
            print(f"[GA4] Falling back to service_account.json: {sa_path}")
            try:
                _cached_creds = _load_service_account(sa_path)
                _cached_client = BetaAnalyticsDataClient(credentials=_cached_creds)
                _cred_source = "service_account"
                print("[GA4] Ã¢Å“â€¦ Service-account client ready")
                return _cached_client
            except Exception as e:
                print(f"[GA4] Ã¢Å¡Â  service_account.json failed: {e}")
                _cached_creds = None
                _cached_client = None

        # Ã¢â€â‚¬Ã¢â€â‚¬ Nothing worked Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
        paths_tried = []
        if token_path:
            paths_tried.append(f"token.json={token_path} (exists={os.path.exists(token_path)})")
        if sa_path:
            paths_tried.append(f"service_account.json={sa_path} (exists={os.path.exists(sa_path)})")
        raise FileNotFoundError(
            f"No valid GA4 credentials found. Tried: {'; '.join(paths_tried) or 'none configured'}"
        )


# Ã¢â€â‚¬Ã¢â€â‚¬ Public API Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

def fetch_product_pageviews_daily(product_url_path: str, days: int = 7) -> list[dict]:
    """
    Fetch daily pageviews for a single product URL path from GA4.

    Args:
        product_url_path: URL path like "/products/some-handle"
        days: Number of days to look back (default 7)

    Returns:
        List of {"date": "2026-05-13", "pageviews": 42, "sessions": 30, "users": 25}

    Raises on auth / API errors Ã¢â‚¬â€ caller decides how to handle.
    """
    client = _get_ga4_client()

    # Clean the path
    path = product_url_path.split("?")[0].rstrip("/")
    if not path.startswith("/"):
        from urllib.parse import urlparse
        parsed = urlparse(product_url_path)
        path = parsed.path.rstrip("/")

    if not path:
        print(f"[GA4] Ã¢Å¡Â  Empty path after cleaning: '{product_url_path}'")
        return []

    print(f"[GA4] Querying property {GA4_PROPERTY_ID} | path='{path}' | days={days}")

    request = RunReportRequest(
        property=f"properties/{GA4_PROPERTY_ID}",
        date_ranges=[DateRange(start_date=f"{days}daysAgo", end_date="today")],
        dimensions=[
            Dimension(name="date"),
            Dimension(name="pagePath"),
        ],
        metrics=[
            Metric(name="screenPageViews"),
            Metric(name="sessions"),
            Metric(name="totalUsers"),
        ],
        dimension_filter=FilterExpression(
            filter=Filter(
                field_name="pagePath",
                string_filter=Filter.StringFilter(
                    value=path,
                    match_type=Filter.StringFilter.MatchType.BEGINS_WITH,
                ),
            )
        ),
        limit=1000,
    )

    response = client.run_report(request, timeout=_GA4_TIMEOUT)

    row_count = len(response.rows) if response.rows else 0
    print(f"[GA4] Ã¢Å“â€¦ {row_count} rows returned for '{path}'")

    # Aggregate by date
    date_data: dict[str, dict] = {}
    for row in response.rows:
        raw_date = row.dimension_values[0].value
        dt = datetime.strptime(raw_date, "%Y%m%d").strftime("%Y-%m-%d")
        views = int(row.metric_values[0].value)
        sessions = int(row.metric_values[1].value)
        users = int(row.metric_values[2].value)

        if dt not in date_data:
            date_data[dt] = {"date": dt, "pageviews": 0, "sessions": 0, "users": 0}
        date_data[dt]["pageviews"] += views
        date_data[dt]["sessions"] += sessions
        date_data[dt]["users"] += users

    # Fill missing dates with zeros
    result = []
    today = datetime.now().date()
    for i in range(days, -1, -1):
        d = (today - timedelta(days=i)).isoformat()
        if d in date_data:
            result.append(date_data[d])
        else:
            result.append({"date": d, "pageviews": 0, "sessions": 0, "users": 0})

    total_pv = sum(r["pageviews"] for r in result)
    print(f"[GA4] Ã°Å¸â€œÅ  Total: {total_pv} pageviews over {days} days for '{path}'")
    return result


def fetch_all_products_pageviews_daily(days: int = 7) -> dict[str, list[dict]]:
    """
    Fetch daily pageviews for ALL product URLs from GA4.
    Returns dict keyed by URL path: { "/products/handle": [daily_data, ...] }
    """
    client = _get_ga4_client()

    request = RunReportRequest(
        property=f"properties/{GA4_PROPERTY_ID}",
        date_ranges=[DateRange(start_date=f"{days}daysAgo", end_date="today")],
        dimensions=[
            Dimension(name="date"),
            Dimension(name="pagePath"),
        ],
        metrics=[
            Metric(name="screenPageViews"),
            Metric(name="sessions"),
            Metric(name="totalUsers"),
        ],
        dimension_filter=FilterExpression(
            filter=Filter(
                field_name="pagePath",
                string_filter=Filter.StringFilter(
                    value="/products/",
                    match_type=Filter.StringFilter.MatchType.BEGINS_WITH,
                ),
            )
        ),
        limit=10000,
    )

    response = client.run_report(request, timeout=_GA4_TIMEOUT)

    path_data: dict[str, dict[str, dict]] = {}
    for row in response.rows:
        raw_date = row.dimension_values[0].value
        raw_path = row.dimension_values[1].value.split("?")[0].rstrip("/")
        dt = datetime.strptime(raw_date, "%Y%m%d").strftime("%Y-%m-%d")
        views = int(row.metric_values[0].value)
        sessions = int(row.metric_values[1].value)
        users = int(row.metric_values[2].value)

        if raw_path not in path_data:
            path_data[raw_path] = {}
        if dt not in path_data[raw_path]:
            path_data[raw_path][dt] = {"date": dt, "pageviews": 0, "sessions": 0, "users": 0}
        path_data[raw_path][dt]["pageviews"] += views
        path_data[raw_path][dt]["sessions"] += sessions
        path_data[raw_path][dt]["users"] += users

    today = datetime.now().date()
    all_dates = [(today - timedelta(days=i)).isoformat() for i in range(days, -1, -1)]

    result = {}
    for path, date_map in path_data.items():
        daily = []
        for d in all_dates:
            if d in date_map:
                daily.append(date_map[d])
            else:
                daily.append({"date": d, "pageviews": 0, "sessions": 0, "users": 0})
        result[path] = daily

    print(f"[GA4] Fetched pageviews for {len(result)} product paths")
    return result


def fetch_listing_audit_metrics(days: int = 30) -> dict[str, dict]:
    """
    Fetch sessions, addToCarts, and bounceRate for ALL product URLs from GA4.
    Returns dict keyed by URL path: { "/products/handle": {"sessions": int, "add_to_carts": int, "bounce_rate": float} }
    """
    client = _get_ga4_client()

    request = RunReportRequest(
        property=f"properties/{GA4_PROPERTY_ID}",
        date_ranges=[DateRange(start_date=f"{days}daysAgo", end_date="today")],
        dimensions=[Dimension(name="pagePath")],
        metrics=[
            Metric(name="sessions"),
            Metric(name="addToCarts"),
            Metric(name="bounceRate"),
        ],
        dimension_filter=FilterExpression(
            filter=Filter(
                field_name="pagePath",
                string_filter=Filter.StringFilter(
                    value="/products/",
                    match_type=Filter.StringFilter.MatchType.BEGINS_WITH,
                ),
            )
        ),
        limit=10000,
    )

    response = client.run_report(request, timeout=_GA4_TIMEOUT)

    result = {}
    for row in response.rows:
        raw_path = row.dimension_values[0].value.split("?")[0].rstrip("/")
        sessions = int(row.metric_values[0].value)
        add_to_carts = int(row.metric_values[1].value)
        bounce_rate = float(row.metric_values[2].value)
        
        if raw_path not in result:
            result[raw_path] = {"sessions": 0, "add_to_carts": 0, "bounce_rate": 0.0}
        
        # Aggregation over days happens implicitly by not having 'date' dimension, but if there are multiple rows for some reason
        result[raw_path]["sessions"] += sessions
        result[raw_path]["add_to_carts"] += add_to_carts
        # Bounce rate is an average metric. If multiple rows exist for the same path, we should ideally weight them, but the query should return 1 row per path since date is not a dimension.
        result[raw_path]["bounce_rate"] = bounce_rate

    print(f"[GA4] Fetched listing audit metrics for {len(result)} product paths")
    return result

# Ã¢â€â‚¬Ã¢â€â‚¬ Diagnostics Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

def ga4_health_check() -> dict:
    """Quick diagnostic: can we connect to GA4 and is the token valid?"""
    token_path = settings.GOOGLE_GA4_TOKEN_JSON
    sa_path = settings.GOOGLE_SERVICE_ACCOUNT_JSON

    info: dict = {
        "ga4_lib_installed": GA4_AVAILABLE,
        "sa_lib_installed": SA_AVAILABLE,
        "property_id": GA4_PROPERTY_ID,
        "token_json_path": token_path,
        "token_json_exists": bool(token_path and os.path.exists(token_path)),
        "service_account_path": sa_path,
        "service_account_exists": bool(sa_path and os.path.exists(sa_path)),
    }

    # Peek inside token.json for diagnostics
    if info["token_json_exists"]:
        try:
            with open(token_path, "r", encoding="utf-8-sig") as f:
                tk = json.load(f)
            info["token_has_refresh_token"] = bool(tk.get("refresh_token"))
            info["token_has_client_id"] = bool(tk.get("client_id"))
            info["token_has_client_secret"] = bool(tk.get("client_secret"))
            info["token_expiry"] = tk.get("expiry", "not set")
        except Exception as e:
            info["token_read_error"] = str(e)

    if not GA4_AVAILABLE:
        info["error"] = "google-analytics-data package not installed"
        return info

    try:
        client = _get_ga4_client()
        # Quick test query
        req = RunReportRequest(
            property=f"properties/{GA4_PROPERTY_ID}",
            date_ranges=[DateRange(start_date="1daysAgo", end_date="today")],
            dimensions=[Dimension(name="pagePath")],
            metrics=[Metric(name="screenPageViews")],
            dimension_filter=FilterExpression(
                filter=Filter(
                    field_name="pagePath",
                    string_filter=Filter.StringFilter(
                        value="/products/",
                        match_type=Filter.StringFilter.MatchType.BEGINS_WITH,
                    ),
                )
            ),
            limit=3,
        )
        resp = client.run_report(req, timeout=_GA4_TIMEOUT)
        info["connected"] = True
        info["credential_source"] = _cred_source
        info["test_rows"] = len(resp.rows) if resp.rows else 0
        if resp.rows:
            info["sample_paths"] = [
                {"path": r.dimension_values[0].value, "views": int(r.metric_values[0].value)}
                for r in resp.rows[:3]
            ]
    except Exception as e:
        info["connected"] = False
        info["error"] = str(e)

    return info





# Ã¢â€â‚¬Ã¢â€â‚¬ Reports / Analytics tab support Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

def fetch_pageviews_for_url(url: str, end_date: str, days: int = 14) -> list[dict]:
    """
    Fetch daily pageviews for an arbitrary URL (blog / product / collection),
    ending on `end_date`. Used by the Reports tab to chart pageviews around
    the date the user has selected.

    Args:
        url: Full URL or path (path is extracted via urlparse).
        end_date: 'YYYY-MM-DD' Ã¢â‚¬â€ the rightmost day in the returned series.
        days: How many days of data to return, inclusive of end_date (default 14).

    Returns:
        Ascending list of {date, pageviews, sessions, users}, zero-filled for
        days with no data.
    """
    client = _get_ga4_client()

    # Normalize path
    path = url.split("?")[0].rstrip("/")
    if not path.startswith("/"):
        from urllib.parse import urlparse
        path = urlparse(url).path.rstrip("/")
    if not path:
        print(f"[GA4] Ã¢Å¡Â  Empty path for url='{url}'")
        return []

    end_dt = datetime.strptime(end_date, "%Y-%m-%d").date()
    start_dt = end_dt - timedelta(days=days - 1)

    print(f"[GA4] URL pageviews: path='{path}' {start_dt} Ã¢â€ â€™ {end_dt}")

    request = RunReportRequest(
        property=f"properties/{GA4_PROPERTY_ID}",
        date_ranges=[DateRange(
            start_date=start_dt.isoformat(),
            end_date=end_dt.isoformat(),
        )],
        dimensions=[Dimension(name="date"), Dimension(name="pagePath")],
        metrics=[
            Metric(name="screenPageViews"),
            Metric(name="sessions"),
            Metric(name="totalUsers"),
        ],
        dimension_filter=FilterExpression(
            filter=Filter(
                field_name="pagePath",
                string_filter=Filter.StringFilter(
                    value=path,
                    match_type=Filter.StringFilter.MatchType.BEGINS_WITH,
                ),
            )
        ),
        limit=1000,
    )

    response = client.run_report(request, timeout=_GA4_TIMEOUT)

    date_data: dict[str, dict] = {}
    for row in response.rows or []:
        raw_date = row.dimension_values[0].value
        dt = datetime.strptime(raw_date, "%Y%m%d").strftime("%Y-%m-%d")
        if dt not in date_data:
            date_data[dt] = {"date": dt, "pageviews": 0, "sessions": 0, "users": 0}
        date_data[dt]["pageviews"] += int(row.metric_values[0].value)
        date_data[dt]["sessions"]  += int(row.metric_values[1].value)
        date_data[dt]["users"]     += int(row.metric_values[2].value)

    # Zero-fill missing days
    result = []
    for i in range(days):
        d = (start_dt + timedelta(days=i)).isoformat()
        result.append(date_data.get(d, {"date": d, "pageviews": 0, "sessions": 0, "users": 0}))

    total = sum(r["pageviews"] for r in result)
    print(f"[GA4] Ã¢Å“â€¦ {total} pageviews across {days} days for '{path}'")
    return result


def fetch_all_blogs_pageviews_daily(days: int = 30) -> dict[str, list[dict]]:
    """
    Fetch daily pageviews for ALL blog URLs from GA4 (pagePath BEGINS_WITH /blogs/).
    Mirrors fetch_all_products_pageviews_daily but for the blogs path tree.
    Used by /api/analytics/sync-blogs to populate analytics_cache.
    """
    client = _get_ga4_client()

    request = RunReportRequest(
        property=f"properties/{GA4_PROPERTY_ID}",
        date_ranges=[DateRange(start_date=f"{days}daysAgo", end_date="today")],
        dimensions=[Dimension(name="date"), Dimension(name="pagePath")],
        metrics=[
            Metric(name="screenPageViews"),
            Metric(name="sessions"),
            Metric(name="totalUsers"),
        ],
        dimension_filter=FilterExpression(
            filter=Filter(
                field_name="pagePath",
                string_filter=Filter.StringFilter(
                    value="/blogs/",
                    match_type=Filter.StringFilter.MatchType.BEGINS_WITH,
                ),
            )
        ),
        limit=10000,
    )

    response = client.run_report(request, timeout=_GA4_TIMEOUT)

    path_data: dict[str, dict[str, dict]] = {}
    for row in response.rows or []:
        raw_date = row.dimension_values[0].value
        raw_path = row.dimension_values[1].value.split("?")[0].rstrip("/")
        dt = datetime.strptime(raw_date, "%Y%m%d").strftime("%Y-%m-%d")
        views = int(row.metric_values[0].value)
        sessions = int(row.metric_values[1].value)
        users = int(row.metric_values[2].value)

        if raw_path not in path_data:
            path_data[raw_path] = {}
        if dt not in path_data[raw_path]:
            path_data[raw_path][dt] = {"date": dt, "pageviews": 0, "sessions": 0, "users": 0}
        path_data[raw_path][dt]["pageviews"] += views
        path_data[raw_path][dt]["sessions"] += sessions
        path_data[raw_path][dt]["users"] += users

    today = datetime.now().date()
    all_dates = [(today - timedelta(days=i)).isoformat() for i in range(days, -1, -1)]

    result: dict[str, list[dict]] = {}
    for path, date_map in path_data.items():
        daily = []
        for d in all_dates:
            daily.append(date_map.get(d, {"date": d, "pageviews": 0, "sessions": 0, "users": 0}))
        result[path] = daily

    print(f"[GA4] Fetched pageviews for {len(result)} blog paths over {days} days")
    return result


def fetch_blog_snapshot_metrics(
    urls: list[str],
    days: int = 30,
    start_date: str | None = None,
    end_date: str | None = None,
) -> dict[str, dict]:
    """
    Fetch per-URL snapshot metrics from GA4 for a specific list of blog URLs.
    Returns dict keyed by URL path:
      { "/blogs/...": {
          "users": int,                          # unique users (proxy for impressions)
          "pageviews": int,
          "sessions": int,
          "engagement_seconds": float,           # total user engagement duration
          "avg_engagement_per_user": float,      # avg seconds per user
          "purchase_revenue": float,             # revenue from sessions touching this page
          "transactions": int,                   # purchases from sessions touching this page
        }
      }
    Missing metrics fall back to 0.
    """
    if not urls:
        return {}

    client = _get_ga4_client()
    clean_urls = [u.split("?")[0].rstrip("/") for u in urls]
    if start_date and end_date:
        date_range = DateRange(start_date=start_date, end_date=end_date)
        range_label = f"{start_date} Ã¢â€ â€™ {end_date}"
    else:
        date_range = DateRange(start_date=f"{days}daysAgo", end_date="today")
        range_label = f"{days} days"
    print(f"[GA4] Fetching snapshot metrics for {len(clean_urls)} URLs over {range_label}")

    # Try with e-commerce metrics first (purchaseRevenue / transactions)
    base_metrics = [
        Metric(name="screenPageViews"),
        Metric(name="sessions"),
        Metric(name="totalUsers"),
        Metric(name="userEngagementDuration"),
    ]
    ecom_metrics = [
        Metric(name="purchaseRevenue"),
        Metric(name="transactions"),
    ]

    def _build_request(metrics):
        return RunReportRequest(
            property=f"properties/{GA4_PROPERTY_ID}",
            date_ranges=[date_range],
            dimensions=[Dimension(name="pagePath")],
            metrics=metrics,
            dimension_filter=FilterExpression(
                filter=Filter(
                    field_name="pagePath",
                    in_list_filter=Filter.InListFilter(values=clean_urls),
                )
            ),
            limit=100,
        )

    # First try with all metrics including e-commerce
    have_ecom = True
    try:
        response = client.run_report(_build_request(base_metrics + ecom_metrics), timeout=_GA4_TIMEOUT)
    except Exception as e:
        print(f"[GA4] Ã¢Å¡Â  E-commerce metrics not available ({e}); falling back without revenue")
        have_ecom = False
        response = client.run_report(_build_request(base_metrics), timeout=_GA4_TIMEOUT)

    result: dict[str, dict] = {}
    for url in clean_urls:
        result[url] = {
            "users": 0, "pageviews": 0, "sessions": 0,
            "engagement_seconds": 0.0, "avg_engagement_per_user": 0.0,
            "purchase_revenue": 0.0, "transactions": 0,
        }

    for row in response.rows:
        raw_path = row.dimension_values[0].value.split("?")[0].rstrip("/")
        if raw_path not in result:
            # GA4 may return URLs with slight variations Ã¢â‚¬â€ try matching prefix
            continue
        m = row.metric_values
        result[raw_path]["pageviews"] = int(m[0].value)
        result[raw_path]["sessions"] = int(m[1].value)
        result[raw_path]["users"] = int(m[2].value)
        result[raw_path]["engagement_seconds"] = float(m[3].value)
        if result[raw_path]["users"] > 0:
            result[raw_path]["avg_engagement_per_user"] = round(
                result[raw_path]["engagement_seconds"] / result[raw_path]["users"], 1
            )
        if have_ecom and len(m) >= 6:
            result[raw_path]["purchase_revenue"] = float(m[4].value)
            result[raw_path]["transactions"] = int(m[5].value)

    print(f"[GA4] Ã¢Å“â€¦ Snapshot metrics: {len([u for u, d in result.items() if d['users'] > 0])}/{len(clean_urls)} URLs matched")
    return result


# Ã¢â€â‚¬Ã¢â€â‚¬ SEO Dashboard Ã¢â‚¬â€ Organic-traffic-only metrics Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
#
# All functions here filter to sessionDefaultChannelGroup = "Organic Search"
# so the numbers represent SEO-driven traffic only (excludes Paid Search,
# Direct, Referral, etc.). Used by /api/seo/overview.
#
# Date convention: every public function takes explicit YYYY-MM-DD strings
# (`start_date`, `end_date`) so the frontend's date-range picker controls
# the exact window queried.

_ORGANIC_CHANNEL_VALUE = "Organic Search"


def _organic_channel_filter() -> "FilterExpression":
    """Dimension filter restricting results to organic-search sessions."""
    return FilterExpression(
        filter=Filter(
            field_name="sessionDefaultChannelGroup",
            string_filter=Filter.StringFilter(
                value=_ORGANIC_CHANNEL_VALUE,
                match_type=Filter.StringFilter.MatchType.EXACT,
            ),
        )
    )


def _window_days(start_date: str, end_date: str) -> int:
    """Inclusive day count between two YYYY-MM-DD strings."""
    s = datetime.strptime(start_date, "%Y-%m-%d").date()
    e = datetime.strptime(end_date, "%Y-%m-%d").date()
    return (e - s).days + 1


def _previous_window(start_date: str, end_date: str) -> tuple[str, str]:
    """Return the equal-length window immediately before the given range."""
    s = datetime.strptime(start_date, "%Y-%m-%d").date()
    e = datetime.strptime(end_date, "%Y-%m-%d").date()
    delta = e - s + timedelta(days=1)
    return ((s - delta).isoformat(), (e - delta).isoformat())


def _fetch_seo_window(start_date: str, end_date: str) -> tuple[dict, bool]:
    """
    Single GA4 query for one date window with organic filter applied.
    Returns ({sessions, users, pageviews, transactions, revenue, days}, have_ecom).
    `have_ecom` is False when the property doesn't expose purchaseRevenue.
    """
    client = _get_ga4_client()

    base_metrics = [
        Metric(name="sessions"),
        Metric(name="totalUsers"),
        Metric(name="screenPageViews"),
    ]
    ecom_metrics = [
        Metric(name="transactions"),
        Metric(name="purchaseRevenue"),
    ]

    def _build(metrics):
        return RunReportRequest(
            property=f"properties/{GA4_PROPERTY_ID}",
            date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
            metrics=metrics,
            dimension_filter=_organic_channel_filter(),
        )

    have_ecom = True
    try:
        response = client.run_report(_build(base_metrics + ecom_metrics), timeout=_GA4_TIMEOUT)
    except Exception as e:
        print(f"[GA4-SEO] Ã¢Å¡Â  e-commerce metrics unavailable ({e}); base only")
        have_ecom = False
        response = client.run_report(_build(base_metrics), timeout=_GA4_TIMEOUT)

    days = _window_days(start_date, end_date)
    bucket = {"sessions": 0, "users": 0, "pageviews": 0,
              "transactions": 0, "revenue": 0.0, "days": days}
    if response.rows:
        m = response.rows[0].metric_values
        bucket["sessions"] = int(m[0].value)
        bucket["users"] = int(m[1].value)
        bucket["pageviews"] = int(m[2].value)
        if have_ecom and len(m) >= 5:
            bucket["transactions"] = int(m[3].value)
            bucket["revenue"] = float(m[4].value)
    return bucket, have_ecom


def fetch_seo_overview(start_date: str, end_date: str) -> dict:
    """
    Aggregate organic-search KPIs for the given window plus the prior
    equal-length window for delta comparison.

    Returns:
      {
        "current":  {sessions, users, pageviews, transactions, revenue, days},
        "previous": {sessions, users, pageviews, transactions, revenue, days},
        "ga4_revenue_available": bool,
      }
    """
    prev_start, prev_end = _previous_window(start_date, end_date)

    current, have_ecom_curr = _fetch_seo_window(start_date, end_date)
    previous, have_ecom_prev = _fetch_seo_window(prev_start, prev_end)

    ga4_revenue_available = (have_ecom_curr and have_ecom_prev) and (
        current["revenue"] > 0 or previous["revenue"] > 0
    )
    print(
        f"[GA4-SEO] Overview {start_date}Ã¢â€ â€™{end_date}: organic sessions="
        f"{current['sessions']}, prev={previous['sessions']}, "
        f"ga4_revenue_available={ga4_revenue_available}"
    )
    return {
        "current": current,
        "previous": previous,
        "ga4_revenue_available": ga4_revenue_available,
    }


def fetch_seo_daily_series(start_date: str, end_date: str) -> list[dict]:
    """
    Per-day organic-search time series. Powers the Traffic line chart and
    Revenue area chart. Returns ascending, zero-filled list of:
      {date, sessions, users, pageviews, transactions, revenue}
    """
    client = _get_ga4_client()

    base_metrics = [
        Metric(name="sessions"),
        Metric(name="totalUsers"),
        Metric(name="screenPageViews"),
    ]
    ecom_metrics = [
        Metric(name="transactions"),
        Metric(name="purchaseRevenue"),
    ]

    def _build(metrics):
        return RunReportRequest(
            property=f"properties/{GA4_PROPERTY_ID}",
            date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
            dimensions=[Dimension(name="date")],
            metrics=metrics,
            dimension_filter=_organic_channel_filter(),
        )

    have_ecom = True
    try:
        response = client.run_report(_build(base_metrics + ecom_metrics), timeout=_GA4_TIMEOUT)
    except Exception as e:
        print(f"[GA4-SEO] Ã¢Å¡Â  daily e-commerce metrics unavailable ({e}); base only")
        have_ecom = False
        response = client.run_report(_build(base_metrics), timeout=_GA4_TIMEOUT)

    by_date: dict[str, dict] = {}
    for row in response.rows or []:
        raw_date = row.dimension_values[0].value
        dt = datetime.strptime(raw_date, "%Y%m%d").strftime("%Y-%m-%d")
        m = row.metric_values
        by_date[dt] = {
            "date": dt,
            "sessions": int(m[0].value),
            "users": int(m[1].value),
            "pageviews": int(m[2].value),
            "transactions": int(m[3].value) if have_ecom and len(m) >= 5 else 0,
            "revenue": float(m[4].value) if have_ecom and len(m) >= 5 else 0.0,
        }

    # Zero-fill missing days for continuous chart lines.
    s = datetime.strptime(start_date, "%Y-%m-%d").date()
    e = datetime.strptime(end_date, "%Y-%m-%d").date()
    series = []
    cur = s
    while cur <= e:
        d = cur.isoformat()
        series.append(by_date.get(d, {
            "date": d, "sessions": 0, "users": 0, "pageviews": 0,
            "transactions": 0, "revenue": 0.0,
        }))
        cur += timedelta(days=1)

    print(f"[GA4-SEO] Daily series {start_date}Ã¢â€ â€™{end_date}: {len(series)} rows, "
          f"{sum(s['sessions'] for s in series)} sessions, "
          f"${sum(s['revenue'] for s in series):.0f} revenue")
    return series


def fetch_channel_breakdown(start_date: str, end_date: str) -> list[dict]:
    """
    Sessions by sessionDefaultChannelGroup over the given window Ã¢â‚¬â€ no organic
    filter, we want the FULL split. Powers the ChannelDonut. Returns descending
    list of {channel, sessions, users, share}.
    """
    client = _get_ga4_client()
    try:
        from google.analytics.data_v1beta.types import OrderBy
    except ImportError:
        OrderBy = None  # type: ignore

    request_kwargs = dict(
        property=f"properties/{GA4_PROPERTY_ID}",
        date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
        dimensions=[Dimension(name="sessionDefaultChannelGroup")],
        metrics=[Metric(name="sessions"), Metric(name="totalUsers")],
        limit=20,
    )
    if OrderBy is not None:
        request_kwargs["order_bys"] = [
            OrderBy(metric=OrderBy.MetricOrderBy(metric_name="sessions"), desc=True)
        ]

    try:
        response = _ga4_report(client, RunReportRequest(**request_kwargs))
    except Exception as e:
        print(f"[GA4-SEO] Ã¢Å¡Â  channel breakdown failed: {e}")
        return []

    raw = []
    for row in response.rows or []:
        channel = row.dimension_values[0].value or "(unassigned)"
        sessions = int(row.metric_values[0].value)
        users = int(row.metric_values[1].value)
        raw.append({"channel": channel, "sessions": sessions, "users": users})

    total = sum(r["sessions"] for r in raw)
    for r in raw:
        r["share"] = round((r["sessions"] / total) * 100, 1) if total else 0.0

    print(f"[GA4-SEO] Channel breakdown {start_date}Ã¢â€ â€™{end_date}: "
          f"{len(raw)} channels, total={total}")
    return raw


def fetch_seo_events(start_date: str, end_date: str) -> dict:
    """
    Count `add_to_cart` and `view_item` events for organic-search traffic.
    Returns: {"add_to_cart": int, "view_item": int}
    Used to derive add-to-cart rate (add_to_cart / view_item).
    """
    client = _get_ga4_client()

    from google.analytics.data_v1beta.types import FilterExpressionList

    combined_filter = FilterExpression(
        and_group=FilterExpressionList(
            expressions=[
                _organic_channel_filter(),
                FilterExpression(
                    filter=Filter(
                        field_name="eventName",
                        in_list_filter=Filter.InListFilter(
                            values=["add_to_cart", "view_item"]
                        ),
                    )
                ),
            ]
        )
    )

    request = RunReportRequest(
        property=f"properties/{GA4_PROPERTY_ID}",
        date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
        dimensions=[Dimension(name="eventName")],
        metrics=[Metric(name="eventCount")],
        dimension_filter=combined_filter,
    )

    try:
        response = client.run_report(request, timeout=_GA4_TIMEOUT)
    except Exception as e:
        print(f"[GA4-SEO] Ã¢Å¡Â  events query failed: {e}")
        return {"add_to_cart": 0, "view_item": 0}

    out = {"add_to_cart": 0, "view_item": 0}
    for row in response.rows or []:
        name = row.dimension_values[0].value
        count = int(row.metric_values[0].value)
        if name in out:
            out[name] = count
    print(f"[GA4-SEO] Events {start_date}Ã¢â€ â€™{end_date}: {out}")
    return out


def fetch_top_organic_products(start_date: str, end_date: str, limit: int = 10) -> list[dict]:
    """
    Top product pages (pagePath BEGINS_WITH /products/) ranked by organic
    sessions over the given window. Returns descending list of
    {url, sessions, pageviews, users}.
    """
    client = _get_ga4_client()
    try:
        from google.analytics.data_v1beta.types import OrderBy, FilterExpressionList
    except ImportError:
        OrderBy = None  # type: ignore

    request_kwargs = dict(
        property=f"properties/{GA4_PROPERTY_ID}",
        date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
        dimensions=[Dimension(name="pagePath")],
        metrics=[
            Metric(name="sessions"),
            Metric(name="screenPageViews"),
            Metric(name="totalUsers"),
        ],
        dimension_filter=FilterExpression(
            and_group=FilterExpressionList(
                expressions=[
                    _organic_channel_filter(),
                    FilterExpression(
                        filter=Filter(
                            field_name="pagePath",
                            string_filter=Filter.StringFilter(
                                value="/products/",
                                match_type=Filter.StringFilter.MatchType.BEGINS_WITH,
                            ),
                        )
                    ),
                ]
            )
        ),
        limit=limit,
    )
    if OrderBy is not None:
        request_kwargs["order_bys"] = [
            OrderBy(metric=OrderBy.MetricOrderBy(metric_name="sessions"), desc=True)
        ]

    try:
        response = _ga4_report(client, RunReportRequest(**request_kwargs))
    except Exception as e:
        print(f"[GA4-SEO] Ã¢Å¡Â  top organic products query failed: {e}")
        return []

    results = []
    for row in response.rows or []:
        path = row.dimension_values[0].value.split("?")[0].rstrip("/")
        m = row.metric_values
        results.append({
            "url": path,
            "sessions": int(m[0].value),
            "pageviews": int(m[1].value),
            "users": int(m[2].value),
        })
    print(f"[GA4-SEO] Top organic products: {len(results)} rows")
    return results




######################   SEO COLLECTION PARTS   ######################




def fetch_top_organic_collections(start_date: str, end_date: str, limit: int = 20) -> list[dict]:
    """
    Top /collections/* pages by organic sessions for the given window. Returns
    descending list of:
      {url, sessions, users, pageviews, transactions, revenue, conversion_rate}
    conversion_rate is transactions/sessions Ãƒâ€” 100 (rounded 2dp).
    Falls back to base metrics if e-commerce events aren't configured.
    """
    client = _get_ga4_client()
    try:
        from google.analytics.data_v1beta.types import OrderBy, FilterExpressionList
    except ImportError:
        OrderBy = None  # type: ignore

    base_metrics = [
        Metric(name="sessions"),
        Metric(name="totalUsers"),
        Metric(name="screenPageViews"),
    ]
    ecom_metrics = [
        Metric(name="transactions"),
        Metric(name="purchaseRevenue"),
    ]

    combined_filter = FilterExpression(
        and_group=FilterExpressionList(
            expressions=[
                _organic_channel_filter(),
                FilterExpression(
                    filter=Filter(
                        field_name="pagePath",
                        string_filter=Filter.StringFilter(
                            value="/collections/",
                            match_type=Filter.StringFilter.MatchType.BEGINS_WITH,
                        ),
                    )
                ),
            ]
        )
    )

    def _build(metrics):
        kwargs = dict(
            property=f"properties/{GA4_PROPERTY_ID}",
            date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
            dimensions=[Dimension(name="pagePath")],
            metrics=metrics,
            dimension_filter=combined_filter,
            limit=limit,
        )
        if OrderBy is not None:
            kwargs["order_bys"] = [
                OrderBy(metric=OrderBy.MetricOrderBy(metric_name="sessions"), desc=True)
            ]
        return RunReportRequest(**kwargs)

    have_ecom = True
    try:
        response = client.run_report(_build(base_metrics + ecom_metrics), timeout=_GA4_TIMEOUT)
    except Exception as e:
        print(f"[GA4-SEO] Ã¢Å¡Â  collections e-commerce metrics unavailable ({e}); base only")
        have_ecom = False
        try:
            response = client.run_report(_build(base_metrics), timeout=_GA4_TIMEOUT)
        except Exception as e2:
            print(f"[GA4-SEO] Ã¢Å¡Â  collections base query failed: {e2}")
            # An API/auth failure is not an empty analytics report. Propagate it
            # so sync runs are marked failed instead of overwriting valid values
            # with zeroes and reporting a misleading success.
            raise RuntimeError(f"GA4 collections query failed: {e2}") from e2

    results = []
    for row in response.rows or []:
        path = row.dimension_values[0].value.split("?")[0].rstrip("/")
        m = row.metric_values
        sessions = int(m[0].value)
        users = int(m[1].value)
        pageviews = int(m[2].value)
        transactions = int(m[3].value) if have_ecom and len(m) >= 5 else 0
        revenue = float(m[4].value) if have_ecom and len(m) >= 5 else 0.0
        conv_rate = round((transactions / sessions) * 100, 2) if sessions else 0.0
        results.append({
            "url": path,
            "sessions": sessions,
            "users": users,
            "pageviews": pageviews,
            "transactions": transactions,
            "revenue": revenue,
            "conversion_rate": conv_rate,
        })
    print(f"[GA4-SEO] Top organic collections {start_date}Ã¢â€ â€™{end_date}: {len(results)} rows")
    return results


def fetch_daily_sessions_for_paths(
    start_date: str, end_date: str, urls: list[str]
) -> dict[str, list[dict]]:
    """
    Daily organic sessions per page path. Used for in-row sparklines on the
    SEO dashboard (both Top Collections and Top Products tables).

    Returns dict keyed by pagePath:
      { "/collections/prom-dresses": [{date, sessions}, ...] }
    Each list is ascending and zero-filled across the whole window.
    """
    if not urls:
        return {}

    client = _get_ga4_client()
    try:
        from google.analytics.data_v1beta.types import FilterExpressionList
    except ImportError:
        return {}

    request = RunReportRequest(
        property=f"properties/{GA4_PROPERTY_ID}",
        date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
        dimensions=[Dimension(name="pagePath"), Dimension(name="date")],
        metrics=[Metric(name="sessions")],
        dimension_filter=FilterExpression(
            and_group=FilterExpressionList(
                expressions=[
                    _organic_channel_filter(),
                    FilterExpression(
                        filter=Filter(
                            field_name="pagePath",
                            in_list_filter=Filter.InListFilter(values=urls),
                        )
                    ),
                ]
            )
        ),
        limit=10000,  # ~urls Ãƒâ€” days, ample headroom
    )

    try:
        response = client.run_report(request, timeout=_GA4_TIMEOUT)
    except Exception as e:
        print(f"[GA4-SEO] Ã¢Å¡Â  collections daily sessions failed: {e}")
        return {url: [] for url in urls}

    raw: dict[str, dict[str, int]] = {url: {} for url in urls}
    for row in response.rows or []:
        path = row.dimension_values[0].value.split("?")[0].rstrip("/")
        raw_date = row.dimension_values[1].value
        dt = datetime.strptime(raw_date, "%Y%m%d").strftime("%Y-%m-%d")
        sessions = int(row.metric_values[0].value)
        if path in raw:
            raw[path][dt] = sessions

    # Zero-fill missing days so the sparkline is continuous
    s = datetime.strptime(start_date, "%Y-%m-%d").date()
    e = datetime.strptime(end_date, "%Y-%m-%d").date()
    all_dates: list[str] = []
    cur = s
    while cur <= e:
        all_dates.append(cur.isoformat())
        cur += timedelta(days=1)

    result: dict[str, list[dict]] = {}
    for url in urls:
        result[url] = [
            {"date": d, "sessions": raw[url].get(d, 0)} for d in all_dates
        ]

    print(f"[GA4-SEO] Per-collection daily sessions: {len(urls)} URLs Ãƒâ€” {len(all_dates)} days")
    return result


def fetch_collection_daily_rank_chart(start_date: str, end_date: str, target_path: str, window_days: int = 1, refresh: bool = False) -> list[dict]:
    """Return daily organic GA4 pageviews for one collection path.

    The detail chart only renders pageviews, so querying every collection merely to
    calculate a rank made the first chart unnecessarily slow.  Keep the historical
    ``rank`` key for response compatibility, but fetch only the selected path.
    """
    target = (target_path or "").split("?")[0].rstrip("/").lower()
    if not target.startswith("/collections/"):
        return []

    cache_key = (start_date, end_date, target)
    now = monotonic()
    if not refresh:
        with _lock:
            cached = _collection_chart_cache.get(cache_key)
            if cached and now - cached[0] < _COLLECTION_CHART_CACHE_TTL_SECONDS:
                return cached[1]

    try:
        window_days = max(1, int(window_days or 1))
    except Exception:
        window_days = 1

    chart_start = datetime.strptime(start_date, "%Y-%m-%d").date()
    chart_end = datetime.strptime(end_date, "%Y-%m-%d").date()
    client = _get_ga4_client()
    try:
        from google.analytics.data_v1beta.types import FilterExpressionList
    except ImportError:
        return []

    request = RunReportRequest(
        property=f"properties/{GA4_PROPERTY_ID}",
        date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
        dimensions=[Dimension(name="date")],
        metrics=[Metric(name="screenPageViews")],
        dimension_filter=FilterExpression(
            and_group=FilterExpressionList(
                expressions=[
                    _organic_channel_filter(),
                    FilterExpression(
                        filter=Filter(
                            field_name="pagePath",
                            string_filter=Filter.StringFilter(
                                value=target,
                                match_type=Filter.StringFilter.MatchType.EXACT,
                            ),
                        )
                    ),
                ]
            )
        ),
        limit=100000,
    )

    chart_dates: list[str] = []
    cur = chart_start
    while cur <= chart_end:
        chart_dates.append(cur.isoformat())
        cur += timedelta(days=1)

    views_by_date: dict[str, int] = {d: 0 for d in chart_dates}
    try:
        response = _ga4_report(client, request)
    except Exception as exc:
        print(f"[GA4-SEO] collections daily rank chart failed: {exc}")
        return [{"date": d, "views": 0, "rank": 0} for d in chart_dates]

    for row in response.rows or []:
        raw_date = row.dimension_values[0].value
        dt = datetime.strptime(raw_date, "%Y%m%d").strftime("%Y-%m-%d")
        views = int(row.metric_values[0].value or 0)
        if dt in views_by_date:
            views_by_date[dt] += views

    points = [{"date": dt, "views": views_by_date[dt], "rank": 0} for dt in chart_dates]
    with _lock:
        _collection_chart_cache[cache_key] = (monotonic(), points)
    return points

def fetch_top_landing_collections(start_date: str, end_date: str, limit: int = 10) -> list[dict]:
    """
    Top /collections/* pages as session entry points (organic-filtered).
    Returns descending list of {url, sessions, users}.
    """
    client = _get_ga4_client()
    try:
        from google.analytics.data_v1beta.types import OrderBy, FilterExpressionList
    except ImportError:
        OrderBy = None  # type: ignore

    combined_filter = FilterExpression(
        and_group=FilterExpressionList(
            expressions=[
                _organic_channel_filter(),
                FilterExpression(
                    filter=Filter(
                        field_name="landingPage",
                        string_filter=Filter.StringFilter(
                            value="/collections/",
                            match_type=Filter.StringFilter.MatchType.BEGINS_WITH,
                        ),
                    )
                ),
            ]
        )
    )

    request_kwargs = dict(
        property=f"properties/{GA4_PROPERTY_ID}",
        date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
        dimensions=[Dimension(name="landingPage")],
        metrics=[Metric(name="sessions"), Metric(name="totalUsers")],
        dimension_filter=combined_filter,
        limit=limit,
    )
    if OrderBy is not None:
        request_kwargs["order_bys"] = [
            OrderBy(metric=OrderBy.MetricOrderBy(metric_name="sessions"), desc=True)
        ]

    try:
        response = _ga4_report(client, RunReportRequest(**request_kwargs))
    except Exception as e:
        print(f"[GA4-SEO] Ã¢Å¡Â  top landing collections query failed: {e}")
        return []

    results = []
    for row in response.rows or []:
        path = row.dimension_values[0].value.split("?")[0].rstrip("/")
        results.append({
            "url": path or "/",
            "sessions": int(row.metric_values[0].value),
            "users": int(row.metric_values[1].value),
        })
    print(f"[GA4-SEO] Top landing collections {start_date}Ã¢â€ â€™{end_date}: {len(results)} rows")
    return results
