# Loaded with the other parts of this package. Names defined above are shared.
"""
Shopify Admin API service â€” uses store_credentials from DB.
Includes token refresh, product fetch, variant sync, order queries.
"""
import json
import random
import re
import sqlite3
import threading
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta
from typing import Optional
import requests

from config import settings
from database import get_db


# â”€â”€ Store credential helpers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

def _get_cred_db():
    """Connect to the writable credential DB for updates/listing."""
    import contextlib
    db_path = settings.DB_PATH
    try:
        conn = sqlite3.connect(db_path)
        conn.execute("SELECT 1 FROM store_credentials LIMIT 1")
    except sqlite3.Error:
        try:
            conn.close()
        except Exception:
            pass
        conn = sqlite3.connect(settings.DATA_DB_PATH)
    conn.row_factory = sqlite3.Row
    return contextlib.closing(conn)


def _load_store_creds_from(db_path: str, store_name: str) -> dict | None:
    try:
        with sqlite3.connect(db_path) as conn:
            conn.row_factory = sqlite3.Row
            row = conn.execute(
                "SELECT * FROM store_credentials WHERE LOWER(store_name) = LOWER(?)",
                (store_name,),
            ).fetchone()
            if not row:
                return None
            creds = dict(row)
            creds["_credential_db_path"] = db_path
            return creds
    except sqlite3.Error:
        return None


BAD_STORE_TOKEN_CACHE: set[tuple[str, str, str]] = set()


def _credential_cache_key(row: dict | None) -> tuple[str, str, str] | None:
    if not row:
        return None
    token = (row.get("access_token") or "").strip()
    if not token:
        return None
    return (
        (row.get("store_name") or "").strip().lower(),
        str(row.get("_credential_db_path") or ""),
        token,
    )


def _credential_failed_in_process(row: dict | None) -> bool:
    key = _credential_cache_key(row)
    return bool(key and key in BAD_STORE_TOKEN_CACHE)


def _mark_credential_auth_failed(row: dict | None) -> None:
    key = _credential_cache_key(row)
    if key:
        BAD_STORE_TOKEN_CACHE.add(key)


def _credential_is_bad(row: dict | None) -> bool:
    if not row:
        return True
    token = (row.get("access_token") or "").strip()
    if not token:
        return True
    if _credential_failed_in_process(row):
        return True
    last_error = (row.get("last_error") or "").lower()
    return "app_not_installed" in last_error or "unauthorized" in last_error


def _prefer_data_creds(store_name: str) -> bool:
    return (store_name or "").strip().lower() in {"im", "ia"}


def get_store_credential_candidates(store_name: str) -> list[dict]:
    app_creds = _load_store_creds_from(settings.DB_PATH, store_name)
    data_creds = (_load_store_creds_from(settings.DATA_DB_PATH, store_name)
                  if settings.DATA_DB_PATH != settings.DB_PATH else None)
    rows = [row for row in (app_creds, data_creds) if row is not None]
    preferred = reversed(rows) if _prefer_data_creds(store_name) else rows
    healthy = [row for row in preferred if not _credential_is_bad(row)]
    return healthy + [row for row in rows if row not in healthy]


def get_store_creds(store_name: str) -> dict:
    rows = get_store_credential_candidates(store_name)
    if rows:
        return rows[0]
    raise ValueError(f"Store not found: {store_name}")


def get_all_stores() -> list[dict]:
    with _get_cred_db() as conn:
        rows = conn.execute("SELECT * FROM store_credentials").fetchall()
    return [dict(r) for r in rows]



# â”€â”€ Token validation & refresh â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

TOKEN_VALIDITY_CACHE = {}  # token -> expiration time (timestamp)
TOKEN_CACHE_LOCK = threading.Lock()

def _is_token_valid_for_creds(creds: dict, token: str) -> bool:
    """Check token validity using creds dict (no DB call)."""
    if not token:
        return False

    now = time.time()
    with TOKEN_CACHE_LOCK:
        expires = TOKEN_VALIDITY_CACHE.get(token)
    if expires and now < expires:
        return True

    shop_domain = creds["shop_domain"]
    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    url = f"https://{shop_domain}/admin/api/{api_version}/shop.json"
    try:
        resp = requests.get(
            url,
            headers={"X-Shopify-Access-Token": token, "Content-Type": "application/json"},
            timeout=10,
        )
        is_ok = resp.status_code in (200, 429)
        if is_ok:
            with TOKEN_CACHE_LOCK:
                TOKEN_VALIDITY_CACHE[token] = now + 600  # valid for 10 minutes
        return is_ok
    except requests.RequestException:
        return False


def is_token_valid(store_name: str, token: str | None = None) -> bool:
    creds = get_store_creds(store_name)
    if token is None:
        token = creds.get("access_token", "")
    return _is_token_valid_for_creds(creds, token)


def _refresh_token_in_creds(creds: dict) -> str | None:
    """Refresh token using creds dict (no DB call). Returns new token or None."""
    if not all(creds.get(key) for key in ("shop_domain", "client_id", "client_secret")):
        return None
    url = f"https://{creds['shop_domain']}/admin/oauth/access_token"
    payload = {
        "client_id": creds["client_id"],
        "client_secret": creds["client_secret"],
        "grant_type": "client_credentials",
    }
    try:
        resp = requests.post(url, json=payload, timeout=15)
        if resp.status_code == 200:
            return resp.json().get("access_token")
    except requests.RequestException:
        pass
    return None


def refresh_token(store_name: str, *, credentials: dict | None = None) -> str | None:
    creds = credentials if credentials is not None else get_store_creds(store_name)
    old_cache_key = _credential_cache_key(creds)
    new_token = _refresh_token_in_creds(creds)
    if new_token:
        db_path = creds.get("_credential_db_path") or settings.DB_PATH
        with sqlite3.connect(db_path) as conn:
            conn.execute(
                "UPDATE store_credentials SET access_token = ?, last_checked_at = ?, last_error = NULL WHERE lower(store_name) = lower(?)",
                (new_token, datetime.now().isoformat(), store_name),
            )
            conn.commit()
        if old_cache_key:
            BAD_STORE_TOKEN_CACHE.discard(old_cache_key)
        return new_token
    return None


def get_valid_token(store_name: str) -> str:
    creds = get_store_creds(store_name)
    current = creds.get("access_token", "")
    if is_token_valid(store_name, current):
        return current
    new_token = refresh_token(store_name)
    if not new_token:
        raise RuntimeError(f"Could not obtain valid token for {store_name}")
    return new_token


def get_creds_with_valid_token(store_name: str) -> dict:
    """Fetch store creds for REST calls.

    Shopify Admin API access tokens saved as shpat_* tokens are long-lived app
    tokens; they are not refreshed with the OAuth client_credentials grant. Do
    not block a push on a separate /shop.json preflight check, because transient
    validation failures hide the real API response. Use the saved token and let
    the actual Shopify request return 401/403 if the token is truly invalid.
    """
    creds = get_store_creds(store_name)

    token = (creds.get("access_token") or "").strip()
    if token:
        creds["access_token"] = token
        return creds

    new_token = _refresh_token_in_creds(creds)
    if not new_token:
        raise RuntimeError(f"No Shopify access token configured for {store_name}")

    with _get_cred_db() as conn:
        conn.execute(
            "UPDATE store_credentials SET access_token = ?, last_checked_at = ? WHERE lower(store_name) = lower(?)",
            (new_token, datetime.now().isoformat(), store_name),
        )
        conn.commit()

    creds["access_token"] = new_token
    return creds


def refresh_all_stores() -> dict:
    stores = get_all_stores()
    results = {}
    for s in stores:
        name = s["store_name"]
        try:
            token = get_valid_token(name)
            results[name] = f"âœ… {token[:12]}..."
        except Exception as e:
            results[name] = f"âŒ {e}"
    return results


def refresh_store_credentials(store_name: str | None = None) -> dict:
    """Check one selected connection, or all connections, without exposing tokens."""
    stores = get_all_stores()
    if store_name is not None:
        requested = store_name.strip().casefold()
        stores = [s for s in stores if str(s["store_name"]).casefold() == requested]
        if not stores:
            raise ValueError("Store connection not found")

    results = []
    for store in stores:
        name = store["store_name"]
        try:
            get_valid_token(name)
            results.append({"store_name": name, "success": True})
        except Exception:
            results.append({
                "store_name": name,
                "success": False,
                "error": "Could not validate or refresh credentials. Check this store's connection settings.",
            })
    return {"success": bool(results) and all(result["success"] for result in results), "results": results}


# â”€â”€ Shopify API helpers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

_MAX_RETRIES = 5
_BASE_BACKOFF = 1.0  # seconds
_MAX_BACKOFF = 60.0
_JITTER_MAX = 1.0
# Pace Admin API calls per store so webhook + cron + UI refresh do not stampede.
_MIN_REQUEST_INTERVAL = 0.4  # ~2.5 req/s per store
_store_pace_locks: dict[str, threading.Lock] = {}
_store_pace_guard = threading.Lock()
_store_next_allowed: dict[str, float] = {}


def _pace_shopify_store(store_name: str) -> None:
    """Serialize and space requests for one store; honor 429 cooldown."""
    key = (store_name or "").strip().lower() or "_unknown"
    with _store_pace_guard:
        lock = _store_pace_locks.setdefault(key, threading.Lock())
    with lock:
        now = time.monotonic()
        wait = _store_next_allowed.get(key, 0.0) - now
        if wait > 0:
            time.sleep(wait)
        _store_next_allowed[key] = time.monotonic() + _MIN_REQUEST_INTERVAL


def _set_shopify_store_cooldown(store_name: str, seconds: float) -> None:
    """Block further calls to this store for `seconds` after a 429."""
    key = (store_name or "").strip().lower() or "_unknown"
    until = time.monotonic() + max(float(seconds or 0), _MIN_REQUEST_INTERVAL)
    with _store_pace_guard:
        lock = _store_pace_locks.setdefault(key, threading.Lock())
    with lock:
        prev = _store_next_allowed.get(key, 0.0)
        if until > prev:
            _store_next_allowed[key] = until


def _fetch_with_retry(url: str, headers: dict, params: dict | None, timeout: int = 30, context: str = "") -> requests.Response | None:
    """GET with exponential backoff + jitter. Returns response or None on fatal error."""
    for attempt in range(_MAX_RETRIES + 1):
        try:
            resp = requests.get(url, headers=headers, params=params, timeout=timeout)
        except requests.RequestException as e:
            if attempt < _MAX_RETRIES:
                delay = min(_BASE_BACKOFF * (2 ** attempt) + random.random() * _JITTER_MAX, _MAX_BACKOFF)
                print(f"[Shopify] âš  Connection error ({context}) "
                      f"(attempt {attempt + 1}/{_MAX_RETRIES + 1}): {e} â€” "
                      f"retrying in {delay:.1f}s")
                time.sleep(delay)
                continue
            print(f"[Shopify] âš  Connection error ({context}) â€” exhausted retries: {e}")
            return None

        if resp.status_code == 429:
            retry_after = float(resp.headers.get("Retry-After", 5))
            if attempt < _MAX_RETRIES:
                delay = min(retry_after + random.random() * _JITTER_MAX, _MAX_BACKOFF)
                print(f"[Shopify] âš  Rate limited ({context}) "
                      f"(attempt {attempt + 1}/{_MAX_RETRIES + 1}) â€” "
                      f"retrying in {delay:.1f}s")
                time.sleep(delay)
                continue
            print(f"[Shopify] âš  Rate limited ({context}) â€” exhausted retries")
            return None

        if resp.status_code >= 500:
            if attempt < _MAX_RETRIES:
                delay = min(_BASE_BACKOFF * (2 ** attempt) + random.random() * _JITTER_MAX, _MAX_BACKOFF)
                print(f"[Shopify] âš  Server error {resp.status_code} ({context}) "
                      f"(attempt {attempt + 1}/{_MAX_RETRIES + 1}) â€” "
                      f"retrying in {delay:.1f}s")
                time.sleep(delay)
                continue
            print(f"[Shopify] âš  Server error {resp.status_code} ({context}) â€” exhausted retries")
            return None

        return resp
    return None


def _shopify_request(
    store_name: str,
    method: str,
    endpoint: str,
    json_body: dict | None = None,
) -> dict:
    """Make a Shopify REST API request with exponential backoff + jitter on 429/5xx.

    Retry budget:
      - Up to _MAX_RETRIES (5) attempts
      - Sleep: min(_BASE_BACKOFF * (2 ** attempt) + random(0, _JITTER_MAX), _MAX_BACKOFF)
      - Respects Retry-After header when present
      - 401 triggers one token refresh + retry before falling back to normal 4xx handling
    """
    creds = get_creds_with_valid_token(store_name)
    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    url = f"https://{creds['shop_domain']}/admin/api/{api_version}/{endpoint}"
    headers = {"X-Shopify-Access-Token": creds["access_token"], "Content-Type": "application/json"}

    def send_request(active_url: str, active_headers: dict):
        if method == "GET":
            return requests.get(active_url, headers=active_headers, timeout=30)
        return requests.put(active_url, json=json_body, headers=active_headers, timeout=30)

    def retry_with_app_creds_after_auth_failure() -> dict | None:
        if not _prefer_data_creds(store_name):
            return None
        if creds.get("_credential_db_path") != settings.DATA_DB_PATH:
            return None
        fallback_creds = _load_store_creds_from(settings.DB_PATH, store_name)
        if not fallback_creds:
            return None
        fallback_token = (fallback_creds.get("access_token") or "").strip()
        current_token = (creds.get("access_token") or "").strip()
        if not fallback_token or fallback_token == current_token:
            return None
        fallback_api_version = fallback_creds.get("api_version") or settings.SHOPIFY_API_VERSION
        fallback_url = f"https://{fallback_creds['shop_domain']}/admin/api/{fallback_api_version}/{endpoint}"
        fallback_headers = {"X-Shopify-Access-Token": fallback_token, "Content-Type": "application/json"}
        fallback_resp = send_request(fallback_url, fallback_headers)
        if fallback_resp.status_code in (401, 403):
            return None
        fallback_resp.raise_for_status()
        _mark_credential_auth_failed(creds)
        print(f"[Shopify] Used app.db fallback token for {store_name.upper()} after data.db auth failure")
        return fallback_resp.json()

    for attempt in range(_MAX_RETRIES + 1):
        _pace_shopify_store(store_name)
        try:
            resp = send_request(url, headers)
        except requests.RequestException as e:
            if attempt < _MAX_RETRIES:
                delay = min(
                    _BASE_BACKOFF * (2 ** attempt) + random.random() * _JITTER_MAX,
                    _MAX_BACKOFF,
                )
                print(
                    f"[Shopify] ⚠ Connection error on {method} {endpoint} "
                    f"(attempt {attempt + 1}/{_MAX_RETRIES + 1}): {e} — "
                    f"retrying in {delay:.1f}s"
                )
                time.sleep(delay)
                continue
            raise

        if resp.status_code == 429:
            retry_after = float(resp.headers.get("Retry-After", 5))
            if attempt < _MAX_RETRIES:
                delay = min(
                    retry_after + random.random() * _JITTER_MAX,
                    _MAX_BACKOFF,
                )
                _set_shopify_store_cooldown(store_name, delay)
                print(
                    f"[Shopify] ⚠ Rate limited (429) on {method} {endpoint} "
                    f"(attempt {attempt + 1}/{_MAX_RETRIES + 1}) — "
                    f"retrying in {delay:.1f}s"
                )
                time.sleep(delay)
                continue
            raise RuntimeError(
                f"Shopify rate limit exceeded after {_MAX_RETRIES + 1} attempts on {endpoint}"
            )

        if resp.status_code == 401:
            try:
                refreshed_token = refresh_token(store_name)
            except Exception as refresh_exc:
                refreshed_token = None
                print(f"[Shopify] Token refresh failed for {store_name.upper()} after 401: {refresh_exc}")
            if refreshed_token and refreshed_token != headers.get("X-Shopify-Access-Token"):
                headers["X-Shopify-Access-Token"] = refreshed_token
                retry_resp = send_request(url, headers)
                if retry_resp.status_code < 400:
                    print(f"[Shopify] Refreshed token and retried {method} {endpoint} for {store_name.upper()}")
                    return retry_resp.json()
                resp = retry_resp

        if resp.status_code in (401, 403):
            fallback_data = retry_with_app_creds_after_auth_failure()
            if fallback_data is not None:
                return fallback_data
            resp.raise_for_status()

        if resp.status_code >= 500:
            if attempt < _MAX_RETRIES:
                delay = min(
                    _BASE_BACKOFF * (2 ** attempt) + random.random() * _JITTER_MAX,
                    _MAX_BACKOFF,
                )
                print(
                    f"[Shopify] ⚠ Server error {resp.status_code} on {method} {endpoint} "
                    f"(attempt {attempt + 1}/{_MAX_RETRIES + 1}) — "
                    f"retrying in {delay:.1f}s"
                )
                time.sleep(delay)
                continue
            resp.raise_for_status()

        resp.raise_for_status()
        return resp.json()

    raise RuntimeError(f"Exhausted retries for {method} {endpoint}")

def _shopify_get(store_name: str, endpoint: str) -> dict:
    return _shopify_request(store_name, "GET", endpoint)


def _shopify_put(store_name: str, endpoint: str, body: dict) -> dict:
    return _shopify_request(store_name, "PUT", endpoint, json_body=body)


def extract_product_id(admin_link: str) -> str | None:
    """Extract product ID from admin link like https://admin.shopify.com/.../products/12345."""
    for part in admin_link.split("/"):
        if part.isdigit():
            return part
    match = re.search(r"/products/(\d+)", admin_link)
    return match.group(1) if match else None


# â”€â”€ Product data â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

def get_product(store_name: str, product_id: str) -> dict:
    data = _shopify_get(store_name, f"products/{product_id}.json")
    return data.get("product", {})


def graphql_search_product(store_name: str, search_query: str) -> dict | None:
    """
    Find a single product via Shopify Admin GraphQL using a search query.

    `search_query` follows Shopify's query syntax â€” examples:
      - "sku:'220631'"            â†’ variant SKU match
      - "title:'Cameron Blake'"   â†’ title contains
      - "handle:my-product"       â†’ exact handle

    Returns the first match as:
      {"handle", "title", "online_url", "image_url"}
    or None if nothing matched / an error occurred.

    Retries with exponential backoff + jitter on 429 / 5xx / connection errors.
    """
    creds = get_creds_with_valid_token(store_name)
    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    url = f"https://{creds['shop_domain']}/admin/api/{api_version}/graphql.json"
    headers = {"X-Shopify-Access-Token": creds["access_token"], "Content-Type": "application/json"}

    query = """
    query searchProduct($q: String!) {
      products(first: 1, query: $q) {
        edges {
          node {
            id
            handle
            title
            status
            onlineStoreUrl
            totalInventory
            images(first: 1) { edges { node { url } } }
          }
        }
      }
    }
    """
    # PERF: Fewer retries + shorter timeout than other endpoints â€”
    # product enrichment is best-effort and must not block for minutes.
    _SEARCH_MAX_RETRIES = 2
    _SEARCH_TIMEOUT = 8  # seconds

    for attempt in range(_SEARCH_MAX_RETRIES + 1):
        try:
            resp = requests.post(
                url,
                headers=headers,
                json={"query": query, "variables": {"q": search_query}},
                timeout=_SEARCH_TIMEOUT,
            )
        except requests.RequestException as e:
            if attempt < _SEARCH_MAX_RETRIES:
                delay = min(
                    _BASE_BACKOFF * (2 ** attempt) + random.random() * _JITTER_MAX,
                    _MAX_BACKOFF,
                )
                print(
                    f"[Shopify] âš  Connection error on GraphQL search "
                    f"(attempt {attempt + 1}/{_SEARCH_MAX_RETRIES + 1}): {e} â€” "
                    f"retrying in {delay:.1f}s"
                )
                time.sleep(delay)
                continue
            print(f"[Shopify] product search failed for query={search_query!r}: {e}")
            return None

        if resp.status_code == 429:
            retry_after = float(resp.headers.get("Retry-After", 5))
            if attempt < _SEARCH_MAX_RETRIES:
                delay = min(
                    retry_after + random.random() * _JITTER_MAX,
                    _MAX_BACKOFF,
                )
                print(
                    f"[Shopify] âš  Rate limited (429) on GraphQL search "
                    f"(attempt {attempt + 1}/{_SEARCH_MAX_RETRIES + 1}) â€” "
                    f"retrying in {delay:.1f}s"
                )
                time.sleep(delay)
                continue
            print(
                f"[Shopify] product search failed for query={search_query!r}: "
                f"rate limited after {_SEARCH_MAX_RETRIES + 1} attempts"
            )
            return None

        if resp.status_code >= 500:
            if attempt < _SEARCH_MAX_RETRIES:
                delay = min(
                    _BASE_BACKOFF * (2 ** attempt) + random.random() * _JITTER_MAX,
                    _MAX_BACKOFF,
                )
                print(
                    f"[Shopify] âš  Server error {resp.status_code} on GraphQL search "
                    f"(attempt {attempt + 1}/{_SEARCH_MAX_RETRIES + 1}) â€” "
                    f"retrying in {delay:.1f}s"
                )
                time.sleep(delay)
                continue
            print(
                f"[Shopify] product search failed for query={search_query!r}: "
                f"server error {resp.status_code}"
            )
            return None

        try:
            resp.raise_for_status()
            edges = (
                resp.json()
                .get("data", {})
                .get("products", {})
                .get("edges", [])
            )
            if not edges:
                return None
            node = edges[0]["node"]
            img_edges = node.get("images", {}).get("edges", [])
            raw_id = node.get("id") or ""
            numeric_id = raw_id.rstrip("/").split("/")[-1] if raw_id else ""
            return {
                "id":             numeric_id,
                "handle":          node.get("handle") or "",
                "title":           node.get("title") or "",
                "status":          node.get("status") or "",
                "total_inventory": node.get("totalInventory"),
                "online_url":      node.get("onlineStoreUrl") or "",
                "image_url":       (img_edges[0]["node"]["url"] if img_edges else "") or "",
            }
        except Exception as e:
            print(f"[Shopify] product search failed for query={search_query!r}: {e}")
            return None

    return None


def graphql_search_variant_by_sku(store_name: str, sku: str) -> dict | None:
    """
    Find a single product variant via Shopify Admin GraphQL using its exact SKU.
    Returns:
      {"product_id": str, "variant_id": str, "store_name": str, "title": str, "sku": str}
      or None if not found / error.
    """
    try:
        creds = get_creds_with_valid_token(store_name)
    except Exception as e:
        print(f"[ShopifySearchVariant] Failed to get valid token for {store_name}: {e}")
        return None

    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    url = f"https://{creds['shop_domain']}/admin/api/{api_version}/graphql.json"
    headers = {"X-Shopify-Access-Token": creds["access_token"], "Content-Type": "application/json"}

    query = """
    query searchVariant($q: String!) {
      productVariants(first: 1, query: $q) {
        edges {
          node {
            id
            sku
            product {
              id
              title
            }
          }
        }
      }
    }
    """
    payload = {
        "query": query,
        "variables": {"q": f"sku:'{sku}'"}
    }
    
    for attempt in range(2):
        try:
            resp = requests.post(url, json=payload, headers=headers, timeout=10)
            if resp.status_code == 200:
                data = resp.json()
                edges = data.get("data", {}).get("productVariants", {}).get("edges", [])
                if edges:
                    node = edges[0]["node"]
                    variant_gid = node["id"]
                    product_gid = node["product"]["id"]
                    variant_id = variant_gid.split("/")[-1]
                    product_id = product_gid.split("/")[-1]
                    return {
                        "product_id": product_id,
                        "variant_id": variant_id,
                        "store_name": store_name,
                        "title": node["product"]["title"],
                        "sku": node["sku"]
                    }
                return None
            elif resp.status_code == 429:
                time.sleep(2)
                continue
        except Exception as e:
            print(f"[ShopifySearchVariant] Error on attempt {attempt}: {e}")
            time.sleep(1)
            
    return None


def get_product_variants(store_name: str, product_id: str) -> list[dict]:
    product = get_product(store_name, product_id)
    return product.get("variants", [])


def get_product_images(store_name: str, product_id: str) -> list[dict]:
    data = _shopify_get(store_name, f"products/{product_id}/images.json")
    return data.get("images", [])


# â”€â”€ Tag operations â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

def update_tags(store_name: str, product_id: str, action: str, tag: str) -> str:
    product = get_product(store_name, product_id)
    raw_tags = product.get("tags", "")
    current = [t.strip() for t in raw_tags.split(",") if t.strip()]

    # Split incoming tag by comma if it has multiple tags
    tags_to_process = [t.strip() for t in tag.split(",") if t.strip()]

    if action == "tag_add":
        for t in tags_to_process:
            if t not in current:
                current.append(t)
        new_tags = current
    else:
        new_tags = [t for t in current if t not in tags_to_process]

    _shopify_put(store_name, f"products/{product_id}.json", {
        "product": {"id": int(product_id), "tags": ", ".join(new_tags)}
    })
    verb = "added to" if action == "tag_add" else "removed from"
    tags_str = ", ".join(tags_to_process)
    return f'Tags "{tags_str}" {verb} product {product_id}'


# â”€â”€ Price operations â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

def update_price(store_name: str, product_id: str, new_price: str, compare_at: str | None = None) -> str:
    product = get_product(store_name, product_id)
    variants = product.get("variants", [])
    if not variants:
        return f"No variants found for product {product_id}"

    def update_single_variant(v):
        body: dict = {"id": v["id"], "price": new_price}
        if compare_at:
            body["compare_at_price"] = compare_at
        _shopify_put(store_name, f"variants/{v['id']}.json", {"variant": body})

    workers = min(len(variants), 4)
    with ThreadPoolExecutor(max_workers=workers) as executor:
        futures = []
        for v in variants:
            futures.append(executor.submit(update_single_variant, v))
            time.sleep(0.15)
        for f in as_completed(futures):
            f.result()

    return f"Price updated to ${new_price} across {len(variants)} variant(s)"


# â”€â”€ Status operations â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€


def get_publications(store_name: str) -> list[dict]:
    """Return Shopify publications/sales channels available for this store."""
    creds = get_creds_with_valid_token(store_name)
    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    url = f"https://{creds['shop_domain']}/admin/api/{api_version}/graphql.json"
    headers = {"X-Shopify-Access-Token": creds["access_token"], "Content-Type": "application/json"}
    query = """
    query listPublications($first: Int!) {
      publications(first: $first) {
        edges { node { id name } }
      }
    }
    """
    payload = {"query": query, "variables": {"first": 100}}
    resp = _post_graphql_with_retry(url, headers, payload, context=f"publications {store_name}")
    body = resp.json()
    if body.get("errors"):
        raise RuntimeError(body["errors"])
    edges = (((body.get("data") or {}).get("publications") or {}).get("edges") or [])
    return [edge.get("node") for edge in edges if edge.get("node") and edge.get("node", {}).get("id")]


def get_product_publication_channels(store_name: str, product_id: str) -> dict:
    """Return the Shopify sales channels where a product is currently published.

    This is intentionally separate from get_publications()/publish_product_to_all_channels
    so read-only overview status cannot change existing channel push behavior.
    """
    product_id = str(product_id or "").strip()
    if not product_id:
        raise ValueError("Missing Shopify product ID")

    product_gid = product_id if product_id.startswith("gid://shopify/Product/") else f"gid://shopify/Product/{product_id}"
    creds = get_creds_with_valid_token(store_name)
    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    url = f"https://{creds['shop_domain']}/admin/api/{api_version}/graphql.json"
    headers = {"X-Shopify-Access-Token": creds["access_token"], "Content-Type": "application/json"}
    query = """
    query productPublicationChannels($id: ID!) {
      product(id: $id) {
        id
        legacyResourceId
        title
        status
        resourcePublications(first: 100, onlyPublished: true) {
          nodes {
            isPublished
            publishDate
            publication { id name }
            channel {
              id
              name
              handle
              app { id title }
            }
          }
        }
        unpublishedPublications(first: 100) {
          nodes { id name }
        }
      }
    }
    """
    payload = {"query": query, "variables": {"id": product_gid}}
    resp = _post_graphql_with_retry(url, headers, payload, context=f"publication-status {store_name} {product_id}")
    if resp is None:
        raise RuntimeError(f"Failed to load {store_name.upper()} publication status")
    body = resp.json()
    if body.get("errors"):
        raise RuntimeError(body["errors"])

    product = ((body.get("data") or {}).get("product") or None)
    if not product:
        raise ValueError(f"Shopify product {product_id} not found in {store_name.upper()}")

    published = []
    seen_publication_ids = set()
    for node in (((product.get("resourcePublications") or {}).get("nodes")) or []):
        publication = node.get("publication") or {}
        channel = node.get("channel") or {}
        app = channel.get("app") or {}
        publication_id = publication.get("id") or ""
        if publication_id:
            seen_publication_ids.add(publication_id)
        published.append({
            "publication_id": publication_id,
            "publication_name": publication.get("name") or channel.get("name") or "",
            "is_published": bool(node.get("isPublished")),
            "publish_date": node.get("publishDate"),
            "channel_id": channel.get("id"),
            "channel_name": channel.get("name") or publication.get("name") or "",
            "channel_handle": channel.get("handle"),
            "app_id": app.get("id"),
            "app_title": app.get("title"),
        })

    unpublished = []
    for publication in (((product.get("unpublishedPublications") or {}).get("nodes")) or []):
        publication_id = publication.get("id") or ""
        if publication_id and publication_id in seen_publication_ids:
            continue
        unpublished.append({
            "publication_id": publication_id,
            "publication_name": publication.get("name") or "",
            "channel_name": publication.get("name") or "",
        })

    return {
        "store": store_name,
        "product_id": str(product.get("legacyResourceId") or product_id),
        "product_gid": product.get("id") or product_gid,
        "product_title": product.get("title") or "",
        "product_status": product.get("status") or "",
        "published_channels": published,
        "unpublished_channels": unpublished,
    }


def publish_product_to_all_channels(store_name: str, product_id: str, publication_ids: list[str] | None = None) -> str:
    """Publish a Shopify product to selected publications/sales channels.

    When publication_ids is omitted, preserve the previous behavior and publish to all.
    """
    publications = get_publications(store_name)
    if publication_ids is not None:
        selected_ids = {str(pid).strip() for pid in publication_ids if str(pid).strip()}
        publications = [publication for publication in publications if publication.get("id") in selected_ids]
    if not publications:
        raise ValueError(f"No Shopify publications selected for {store_name}")

    creds = get_creds_with_valid_token(store_name)
    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    url = f"https://{creds['shop_domain']}/admin/api/{api_version}/graphql.json"
    headers = {"X-Shopify-Access-Token": creds["access_token"], "Content-Type": "application/json"}
    mutation = """
    mutation publishProduct($id: ID!, $input: [PublicationInput!]!) {
      publishablePublish(id: $id, input: $input) {
        userErrors { field message }
      }
    }
    """
    payload = {
        "query": mutation,
        "variables": {
            "id": f"gid://shopify/Product/{product_id}",
            "input": [{"publicationId": publication["id"]} for publication in publications],
        },
    }
    resp = _post_graphql_with_retry(url, headers, payload, context=f"publish-channels {store_name} {product_id}")
    body = resp.json()
    if body.get("errors"):
        raise RuntimeError(body["errors"])
    result = ((body.get("data") or {}).get("publishablePublish") or {})
    errors = result.get("userErrors") or []
    if errors:
        messages = "; ".join(error.get("message", str(error)) for error in errors)
        raise RuntimeError(messages)
    names = ", ".join(publication.get("name") or publication.get("id") for publication in publications)
    return f"Published product {product_id} to {len(publications)} selected channel(s): {names}"


def _chunk_list(values: list, size: int):
    for idx in range(0, len(values), size):
        yield values[idx:idx + size]


def _get_product_variant_gids_graphql(url: str, headers: dict, product_gid: str, store_name: str, product_id: str) -> list[str]:
    query = """
    query getProductVariants($id: ID!, $cursor: String) {
      product(id: $id) {
        variants(first: 250, after: $cursor) {
          edges { node { id } }
          pageInfo { hasNextPage endCursor }
        }
      }
    }
    """
    variant_ids: list[str] = []
    cursor = None
    while True:
        payload = {"query": query, "variables": {"id": product_gid, "cursor": cursor}}
        resp = _post_graphql_with_retry(url, headers, payload, context=f"custom-google-label variants {store_name} {product_id}")
        if resp is None:
            raise RuntimeError("Shopify GraphQL variant fetch failed")
        body = resp.json()
        if body.get("errors"):
            raise RuntimeError(body["errors"])
        product = ((body.get("data") or {}).get("product") or {})
        variants = product.get("variants") or {}
        for edge in variants.get("edges") or []:
            variant_id = ((edge or {}).get("node") or {}).get("id")
            if variant_id:
                variant_ids.append(variant_id)
        page_info = variants.get("pageInfo") or {}
        if not page_info.get("hasNextPage"):
            break
        cursor = page_info.get("endCursor")
        if not cursor:
            break
    return variant_ids


def update_custom_google_label(store_name: str, product_id: str, label: str, key: str = "custom_label_0") -> str:
    """Update Shopify Google/Youtube custom label metafield on a product and its variants."""
    clean_label = str(label or "").strip()
    clean_key = str(key or "custom_label_0").strip() or "custom_label_0"
    if clean_key not in {"custom_label_0", "custom_label_1", "custom_label_2", "custom_label_3", "custom_label_4"}:
        raise ValueError("Invalid Google custom label key")
    creds = get_creds_with_valid_token(store_name)
    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    url = f"https://{creds['shop_domain']}/admin/api/{api_version}/graphql.json"
    headers = {"X-Shopify-Access-Token": creds["access_token"], "Content-Type": "application/json"}
    product_gid = f"gid://shopify/Product/{product_id}"
    try:
        variant_gids = _get_product_variant_gids_graphql(url, headers, product_gid, store_name, product_id)
    except Exception as exc:
        print(f"[Shopify] Google label variant GraphQL fetch failed for {store_name} {product_id}: {exc}; trying REST fallback")
        try:
            variant_gids = [
                f"gid://shopify/ProductVariant/{variant['id']}"
                for variant in get_product_variants(store_name, product_id)
                if variant.get("id")
            ]
        except Exception as rest_exc:
            print(f"[Shopify] Google label variant REST fallback failed for {store_name} {product_id}: {rest_exc}; updating product only")
            variant_gids = []
    owner_ids = list(dict.fromkeys([product_gid, *variant_gids]))

    if _credential_failed_in_process(creds):
        creds = get_creds_with_valid_token(store_name)
        api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
        url = f"https://{creds['shop_domain']}/admin/api/{api_version}/graphql.json"
        headers = {"X-Shopify-Access-Token": creds["access_token"], "Content-Type": "application/json"}
    if not clean_label:
        mutation = """
        mutation deleteGoogleCustomLabel($metafields: [MetafieldIdentifierInput!]!) {
          metafieldsDelete(metafields: $metafields) {
            deletedMetafields { ownerId namespace key }
            userErrors { field message }
          }
        }
        """
        for owner_batch in _chunk_list(owner_ids, 25):
            payload = {
                "query": mutation,
                "variables": {
                    "metafields": [
                        {
                            "ownerId": owner_id,
                            "namespace": "mm-google-shopping",
                            "key": clean_key,
                        }
                        for owner_id in owner_batch
                    ]
                },
            }
            resp = _post_graphql_with_retry(url, headers, payload, context=f"custom-google-label-clear {store_name} {product_id}")
            if resp is None:
                raise RuntimeError("Shopify GraphQL custom label clear failed")
            body = resp.json()
            if body.get("errors"):
                raise RuntimeError(body["errors"])
            user_errors = ((body.get("data") or {}).get("metafieldsDelete") or {}).get("userErrors") or []
            if user_errors:
                raise RuntimeError(user_errors)
        return f"Google custom label {clean_key} cleared on product and {len(variant_gids)} variant(s)"

    mutation = """
    mutation setGoogleCustomLabel($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) {
        metafields { id namespace key value ownerType }
        userErrors { field message }
      }
    }
    """
    for owner_batch in _chunk_list(owner_ids, 25):
        payload = {
            "query": mutation,
            "variables": {
                "metafields": [
                    {
                        "ownerId": owner_id,
                        "namespace": "mm-google-shopping",
                        "key": clean_key,
                        "type": "single_line_text_field",
                        "value": clean_label,
                    }
                    for owner_id in owner_batch
                ]
            },
        }
        resp = _post_graphql_with_retry(url, headers, payload, context=f"custom-google-label {store_name} {product_id}")
        if resp is None:
            raise RuntimeError("Shopify GraphQL custom label update failed")
        body = resp.json()
        if body.get("errors"):
            raise RuntimeError(body["errors"])
        user_errors = ((body.get("data") or {}).get("metafieldsSet") or {}).get("userErrors") or []
        if user_errors:
            raise RuntimeError(user_errors)
    return f"Google custom label {clean_key} updated to {clean_label} on product and {len(variant_gids)} variant(s)"

def update_status(store_name: str, product_id: str, status: str) -> str:
    _shopify_put(store_name, f"products/{product_id}.json", {
        "product": {"id": int(product_id), "status": status}
    })
    return f"Product {product_id} status set to {status}"


# â”€â”€ Order queries for sold data â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

def _post_graphql_with_retry(url: str, headers: dict, payload: dict, timeout: int = 30, context: str = "") -> requests.Response | None:
    for attempt in range(_MAX_RETRIES + 1):
        try:
            resp = requests.post(url, headers=headers, json=payload, timeout=timeout)
        except requests.RequestException as e:
            if attempt < _MAX_RETRIES:
                delay = min(_BASE_BACKOFF * (2 ** attempt) + random.random() * _JITTER_MAX, _MAX_BACKOFF)
                print(f"[Shopify] ? GraphQL connection error ({context}) attempt {attempt + 1}: {e} - retrying in {delay:.1f}s")
                time.sleep(delay)
                continue
            print(f"[Shopify] ? GraphQL connection error ({context}) - exhausted retries: {e}")
            return None

        if resp.status_code == 429:
            if attempt < _MAX_RETRIES:
                retry_after = float(resp.headers.get("Retry-After", 2))
                delay = min(retry_after + random.random() * _JITTER_MAX, _MAX_BACKOFF)
                print(f"[Shopify] ? GraphQL rate limited ({context}) attempt {attempt + 1} - retrying in {delay:.1f}s")
                time.sleep(delay)
                continue
            print(f"[Shopify] ? GraphQL rate limit exhausted ({context})")
            return None

        if resp.status_code >= 500:
            if attempt < _MAX_RETRIES:
                delay = min(_BASE_BACKOFF * (2 ** attempt) + random.random() * _JITTER_MAX, _MAX_BACKOFF)
                print(f"[Shopify] ? GraphQL server error {resp.status_code} ({context}) attempt {attempt + 1} - retrying in {delay:.1f}s")
                time.sleep(delay)
                continue
            print(f"[Shopify] ? GraphQL server error {resp.status_code} ({context}) - exhausted retries")
            return None

        if resp.status_code >= 400:
            print(f"[Shopify] ? GraphQL client error {resp.status_code} ({context}): {resp.text[:300]}")
            return None

        return resp
    return None


def _sku_matches_style(sku: str, style_upper: str) -> bool:
    if not sku or not style_upper:
        return False
    sku_u = sku.strip().upper()
    if sku_u.startswith(style_upper):
        rem = sku_u[len(style_upper):]
        if not rem or not rem[0].isalnum():
            return True
    import re
    return bool(re.search(rf"(^|[^0-9A-Z]){re.escape(style_upper)}([^0-9A-Z]|$)", sku_u))


def _fetch_orders_for_store_graphql(store: dict, style_upper: str, since: str) -> tuple:
    """Fetch sold data for one store using Shopify Admin GraphQL orders."""
    store_name = store["store_name"]
    shop_domain = store["shop_domain"]
    api_version = store.get("api_version") or "2024-04"

    daily = defaultdict(int)
    by_sku = defaultdict(int)

    try:
        creds = get_creds_with_valid_token(store_name)
        token = creds["access_token"]
    except Exception as e:
        print(f"[SoldDailyGraphQL] ? {store_name}: {e}")
        return daily, by_sku

    url = f"https://{shop_domain}/admin/api/{api_version}/graphql.json"
    headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}
    since_date = since[:10]
    query_text = f"created_at:>={since_date} sku:{style_upper}*"
    gql = """
    query styleOrders($query: String!, $cursor: String) {
      orders(first: 250, after: $cursor, query: $query, sortKey: CREATED_AT) {
        pageInfo { hasNextPage endCursor }
        edges {
          node {
            createdAt
            lineItems(first: 250) {
              edges {
                node { sku quantity }
              }
            }
          }
        }
      }
    }
    """

    cursor = None
    page = 0
    while True:
        page += 1
        payload = {"query": gql, "variables": {"query": query_text, "cursor": cursor}}
        resp = _post_graphql_with_retry(url, headers, payload, context=f"[SoldDailyGraphQL] {store_name} page {page}")
        if resp is None:
            raise RuntimeError(f"GraphQL orders failed for {store_name}")

        body = resp.json()
        if body.get("errors"):
            raise RuntimeError(f"GraphQL orders errors for {store_name}: {body['errors']}")

        orders = ((body.get("data") or {}).get("orders") or {})
        for edge in orders.get("edges") or []:
            node = edge.get("node") or {}
            order_date = str(node.get("createdAt") or "")[:10]
            line_items = ((node.get("lineItems") or {}).get("edges") or [])
            for item_edge in line_items:
                item = item_edge.get("node") or {}
                sku = (item.get("sku") or "").strip().upper()
                if _sku_matches_style(sku, style_upper):
                    qty = int(item.get("quantity") or 1)
                    daily[order_date] += qty
                    by_sku[item.get("sku", "").strip()] += qty

        page_info = orders.get("pageInfo") or {}
        if not page_info.get("hasNextPage"):
            break
        cursor = page_info.get("endCursor")
        if not cursor:
            break

    return daily, by_sku

def _fetch_orders_for_store(store: dict, style_upper: str, since: str) -> tuple:
    """Fetch orders for one store â€” meant to run inside ThreadPoolExecutor."""
    store_name = store["store_name"]
    shop_domain = store["shop_domain"]
    api_version = store.get("api_version") or "2024-04"

    daily = defaultdict(int)
    by_sku = defaultdict(int)

    try:
        creds = get_creds_with_valid_token(store_name)
        token = creds["access_token"]
    except Exception as e:
        print(f"[SoldDaily] âš  {store_name}: {e}")
        return daily, by_sku

    url = f"https://{shop_domain}/admin/api/{api_version}/orders.json"
    headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}
    params = {
        "status": "any",
        "created_at_min": since,
        "limit": 250,
        "fields": "id,created_at,line_items",
    }

    page = 0
    while url:
        page += 1
        resp = _fetch_with_retry(url, headers, params, context=f"[SoldDaily] {store_name} page {page}")
        if resp is None:
            break

        data = resp.json()
        orders = data.get("orders", [])

        for order in orders:
            order_date = (order.get("created_at") or "")[:10]
            for item in order.get("line_items", []):
                sku = (item.get("sku") or "").strip().upper()
                if _sku_matches_style(sku, style_upper):
                    qty = item.get("quantity", 1)
                    daily[order_date] += qty
                    by_sku[item.get("sku", "").strip()] += qty

        # Pagination
        link_header = resp.headers.get("Link", "")
        url = None
        params = None
        if 'rel="next"' in link_header:
            for part in link_header.split(","):
                if 'rel="next"' in part:
                    url = part.split("<")[1].split(">")[0]
                    break
        if not orders:
            break

    return daily, by_sku


def fetch_style_orders(style_number: str, days: int = 7, store_name: str | None = None, *, include_faire: bool = False) -> dict:
    """Fetch sold data for a style from one store or all stores in parallel.

    Returns:
        {
            "daily": [{"date": "2026-05-20", "sold": 5}, ...],
            "by_sku": {"SKU-123-RED-M": 3, ...}
        }
    """
    stores = get_all_stores()
    if store_name:
        target_store = str(store_name).strip().lower()
        stores = [store for store in stores if str(store.get("store_name") or "").strip().lower() == target_store]
    since = (datetime.utcnow() - timedelta(days=days)).strftime("%Y-%m-%dT00:00:00Z")
    style_upper = style_number.upper()

    daily_sold = defaultdict(int)
    sku_sold = defaultdict(int)

    def fetch_store_with_fallback(store: dict) -> tuple:
        try:
            return _fetch_orders_for_store_graphql(store, style_upper, since)
        except Exception as e:
            print(f"[SoldDailyGraphQL] ? {store['store_name']}: {e}. Falling back to REST.")
            return _fetch_orders_for_store(store, style_upper, since)

    # Fetch all stores in parallel. GraphQL first, REST fallback per store.
    with ThreadPoolExecutor(max_workers=min(len(stores), 8) or 1) as pool:
        futures = {
            pool.submit(fetch_store_with_fallback, s): s["store_name"]
            for s in stores
        }
        for fut in as_completed(futures):
            try:
                d, s = fut.result()
                for k, v in d.items():
                    daily_sold[k] += v
                for k, v in s.items():
                    sku_sold[k] += v
            except Exception as e:
                print(f"[SoldDaily] ? {futures[fut]}: {e}")

    if include_faire and not store_name:
        from faire_service import fetch_faire_sold_items
        for item in fetch_faire_sold_items(since):
            sku = item["sku"]
            if _sku_matches_style(sku, style_upper):
                daily_sold[item["date"]] += item["quantity"]
                sku_sold[sku] += item["quantity"]

    # Build sorted daily list with all dates filled in
    start = datetime.utcnow() - timedelta(days=days)
    daily = []
    for i in range(days + 1):
        d = (start + timedelta(days=i)).strftime("%Y-%m-%d")
        daily.append({"date": d, "sold": daily_sold.get(d, 0)})

    return {"daily": daily, "by_sku": dict(sku_sold)}


def fetch_live_sold_totals(styles: list[str], days: int = 30) -> dict[str, list[dict]]:
    """Fetch daily Shopify sold quantities for multiple styles in parallel."""
    normalized_styles = sorted({
        str(style).strip()
        for style in (styles or [])
        if str(style).strip()
    })
    days = max(1, min(int(days or 30), 365))
    if not normalized_styles:
        return {}

    def fetch_style(style: str) -> tuple[str, list[dict]]:
        try:
            result = fetch_style_orders(style, days, include_faire=True)
            return style, result.get("daily", []) if isinstance(result, dict) else []
        except Exception as exc:
            print(f"[LiveSoldBatch] ⚠ {style}: {exc}")
            return style, []

    with ThreadPoolExecutor(max_workers=min(len(normalized_styles), 4)) as pool:
        return dict(pool.map(fetch_style, normalized_styles))
