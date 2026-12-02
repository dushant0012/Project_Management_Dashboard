"""Read-only Shopify media URL synchronization for StyleHub."""
from __future__ import annotations

from pathlib import PurePosixPath
from urllib.parse import urlparse
import time
import sqlite3
from concurrent.futures import ThreadPoolExecutor, as_completed

import requests

from database import get_db
from config import settings
from services.shopify_service import (
    _mark_credential_auth_failed,
    get_all_stores,
    get_creds_with_valid_token,
)


PRODUCTS_QUERY = """
query StyleHubProducts($cursor: String, $search: String) {
  products(first: 25, after: $cursor, query: $search) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id title handle vendor updatedAt
      media(first: 100) {
        nodes {
          id mediaContentType alt
          ... on MediaImage { image { url } }
          ... on Video { sources { url mimeType } }
          ... on ExternalVideo { embedUrl }
        }
      }
    }
  }
}
"""

VENDORS_QUERY = """
query StyleHubVendors($cursor: String) {
  products(first: 250, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    nodes { vendor }
  }
}
"""


def init_stylehub_shopify_schema() -> None:
    with get_db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS stylehub_shopify_assets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                store_name TEXT NOT NULL COLLATE NOCASE,
                vendor TEXT NOT NULL DEFAULT '',
                shopify_product_id TEXT NOT NULL,
                shopify_media_id TEXT NOT NULL,
                product_title TEXT NOT NULL DEFAULT '',
                product_handle TEXT NOT NULL DEFAULT '',
                media_url TEXT NOT NULL,
                media_type TEXT NOT NULL,
                filename TEXT NOT NULL DEFAULT '',
                alt_text TEXT NOT NULL DEFAULT '',
                shopify_updated_at TEXT,
                first_synced_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                last_synced_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(store_name, shopify_media_id)
            );
            CREATE INDEX IF NOT EXISTS idx_stylehub_shopify_store_vendor
                ON stylehub_shopify_assets(store_name, vendor);
            CREATE INDEX IF NOT EXISTS idx_stylehub_shopify_product
                ON stylehub_shopify_assets(store_name, shopify_product_id);
            CREATE TABLE IF NOT EXISTS stylehub_shopify_vendors (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                store_name TEXT NOT NULL COLLATE NOCASE,
                vendor TEXT NOT NULL COLLATE NOCASE,
                is_active INTEGER NOT NULL DEFAULT 1,
                first_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(store_name, vendor)
            );
            CREATE INDEX IF NOT EXISTS idx_stylehub_shopify_vendors_active
                ON stylehub_shopify_vendors(store_name, is_active, vendor);
            """
        )


def connected_stores() -> list[str]:
    """Return only usable store names; never return credential fields."""
    stores = {
        str(row.get("store_name") or "").strip().upper()
        for row in get_all_stores()
        if row.get("store_name") and (row.get("access_token") or row.get("client_id"))
    }
    return sorted(stores)


def _graphql_nodes(store: str, query: str, page_size_name: str = "products", search: str | None = None):
    creds = get_creds_with_valid_token(store)
    version = creds.get("api_version") or "2024-04"
    url = f"https://{creds['shop_domain']}/admin/api/{version}/graphql.json"
    headers = {
        "X-Shopify-Access-Token": creds["access_token"],
        "Content-Type": "application/json",
    }
    cursor = None
    while True:
        payload = None
        for attempt in range(4):
            try:
                response = requests.post(
                    url, headers=headers,
                    json={"query": query, "variables": {"cursor": cursor, **({"search": search} if search is not None else {})}},
                    timeout=(15, 90),
                )
                if response.status_code in (401, 403) and attempt < 3:
                    _mark_credential_auth_failed(creds)
                    creds = get_creds_with_valid_token(store)
                    version = creds.get("api_version") or "2024-04"
                    url = f"https://{creds['shop_domain']}/admin/api/{version}/graphql.json"
                    headers["X-Shopify-Access-Token"] = creds["access_token"]
                    continue
                if response.status_code == 429 or response.status_code >= 500:
                    if attempt < 3:
                        time.sleep(min(2 ** attempt, 8))
                        continue
                response.raise_for_status()
                payload = response.json()
                break
            except (requests.Timeout, requests.ConnectionError) as exc:
                if attempt == 3:
                    raise RuntimeError(f"Shopify store {store} timed out after 4 attempts") from exc
                time.sleep(min(2 ** attempt, 8))
        if payload is None:
            raise RuntimeError(f"Shopify did not return data for {store}")
        if payload.get("errors"):
            raise RuntimeError(payload["errors"][0].get("message", "Shopify GraphQL request failed"))
        products = payload.get("data", {}).get(page_size_name, {})
        yield from products.get("nodes", [])
        page = products.get("pageInfo", {})
        if not page.get("hasNextPage"):
            break
        cursor = page.get("endCursor")


def _graphql_products(store: str, vendor: str):
    safe_vendor = vendor.replace("\\", "\\\\").replace("'", "\\'")
    yield from _graphql_nodes(store, PRODUCTS_QUERY, search=f"vendor:'{safe_vendor}'")


def _vendors_for_store(store: str) -> list[str]:
    unique: dict[str, str] = {}
    for product in _graphql_nodes(store, VENDORS_QUERY):
        vendor = str(product.get("vendor") or "").strip()
        if vendor:
            unique.setdefault(vendor.casefold(), vendor)
    return sorted(unique.values(), key=str.casefold)


def _save_vendor_snapshot(store: str, vendors: list[str]) -> None:
    with get_db() as conn:
        conn.execute("UPDATE stylehub_shopify_vendors SET is_active=0 WHERE store_name=?", (store,))
        for vendor in vendors:
            conn.execute(
                """INSERT INTO stylehub_shopify_vendors(store_name,vendor) VALUES(?,?)
                   ON CONFLICT(store_name,vendor) DO UPDATE SET
                     is_active=1,last_seen_at=CURRENT_TIMESTAMP""",
                (store, vendor),
            )


def _seed_vendor_cache(store: str) -> None:
    """Seed an empty cache from the local product database without a Shopify round-trip."""
    column = f"{store.lower()}_product_id"
    try:
        with sqlite3.connect(settings.DATA_DB_PATH) as conn:
            columns = {row[1] for row in conn.execute("PRAGMA table_info(dashboard)")}
            if column not in columns:
                return
            rows = conn.execute(
                f"""SELECT vendor FROM dashboard
                    WHERE {column} IS NOT NULL AND TRIM(CAST({column} AS TEXT)) != ''
                      AND vendor IS NOT NULL AND TRIM(vendor) != ''
                    GROUP BY LOWER(TRIM(vendor)) ORDER BY LOWER(TRIM(vendor))"""
            ).fetchall()
        _save_vendor_snapshot(store, [str(row[0]).strip() for row in rows])
    except sqlite3.Error:
        return


def cached_vendors_for_stores(stores: list[str]) -> dict[str, list[str]]:
    init_stylehub_shopify_schema()
    allowed = set(connected_stores())
    result: dict[str, list[str]] = {}
    for requested in stores:
        store = requested.strip().upper()
        if store not in allowed:
            raise ValueError(f"Unknown or disconnected Shopify store: {requested}")
        with get_db() as conn:
            count = conn.execute(
                "SELECT COUNT(*) FROM stylehub_shopify_vendors WHERE store_name=?", (store,)
            ).fetchone()[0]
        if not count:
            _seed_vendor_cache(store)
        with get_db() as conn:
            rows = conn.execute(
                """SELECT vendor FROM stylehub_shopify_vendors
                   WHERE store_name=? AND is_active=1 ORDER BY vendor COLLATE NOCASE""", (store,)
            ).fetchall()
        result[store] = [str(row["vendor"]) for row in rows]
    return result


def vendors_for_stores(stores: list[str]) -> dict[str, list[str]]:
    """Refresh selected stores from Shopify and replace their cached vendor snapshots."""
    allowed = set(connected_stores())
    selected: list[str] = []
    for requested in stores:
        store = requested.strip().upper()
        if store not in allowed:
            raise ValueError(f"Unknown or disconnected Shopify store: {requested}")
        if store not in selected:
            selected.append(store)
    result: dict[str, list[str]] = {}
    with ThreadPoolExecutor(max_workers=min(4, len(selected))) as executor:
        futures = {executor.submit(_vendors_for_store, store): store for store in selected}
        for future in as_completed(futures):
            store = futures[future]
            result[store] = future.result()
            _save_vendor_snapshot(store, result[store])
    return result


def _numeric_id(gid: str) -> str:
    return str(gid or "").rstrip("/").split("/")[-1]


def _media_urls(media: dict) -> list[tuple[str, str]]:
    kind = str(media.get("mediaContentType") or "").upper()
    if kind == "IMAGE" and media.get("image", {}).get("url"):
        return [(media["image"]["url"], "image")]
    if kind == "VIDEO":
        return [(source["url"], "video") for source in media.get("sources", []) if source.get("url")]
    if kind == "EXTERNAL_VIDEO" and media.get("embedUrl"):
        return [(media["embedUrl"], "video")]
    return []


def sync_shopify_urls(stores: list[str], vendors: list[str]) -> dict:
    init_stylehub_shopify_schema()
    allowed = set(connected_stores())
    selected_vendors = list(dict.fromkeys(v.strip() for v in vendors if v.strip()))
    if not selected_vendors:
        raise ValueError("Select at least one vendor")
    totals = {"productsMatched": 0, "urlsInserted": 0, "urlsUpdated": 0}
    per_store: list[dict] = []
    for requested in stores:
        store = requested.strip().upper()
        if store not in allowed:
            raise ValueError(f"Unknown or disconnected Shopify store: {requested}")
        store_counts = {"store": store, "productsMatched": 0, "urlsInserted": 0, "urlsUpdated": 0}
        seen_products: set[str] = set()
        for selected_vendor in selected_vendors:
            for product in _graphql_products(store, selected_vendor):
                product_id = _numeric_id(product.get("id", ""))
                if product_id in seen_products:
                    continue
                seen_products.add(product_id)
                vendor = str(product.get("vendor") or selected_vendor).strip()
                store_counts["productsMatched"] += 1
                for media in product.get("media", {}).get("nodes", []):
                    media_id = _numeric_id(media.get("id", ""))
                    for index, (media_url, media_type) in enumerate(_media_urls(media)):
                        unique_media_id = media_id if index == 0 else f"{media_id}:{index}"
                        filename = PurePosixPath(urlparse(media_url).path).name or unique_media_id
                        with get_db() as conn:
                            exists = conn.execute(
                            "SELECT id FROM stylehub_shopify_assets WHERE store_name=? AND shopify_media_id=?",
                            (store, unique_media_id),
                        ).fetchone()
                            conn.execute(
                            """INSERT INTO stylehub_shopify_assets
                               (store_name,vendor,shopify_product_id,shopify_media_id,product_title,product_handle,
                                media_url,media_type,filename,alt_text,shopify_updated_at)
                               VALUES(?,?,?,?,?,?,?,?,?,?,?)
                               ON CONFLICT(store_name,shopify_media_id) DO UPDATE SET
                                 vendor=excluded.vendor, shopify_product_id=excluded.shopify_product_id,
                                 product_title=excluded.product_title, product_handle=excluded.product_handle,
                                 media_url=excluded.media_url, media_type=excluded.media_type,
                                 filename=excluded.filename, alt_text=excluded.alt_text,
                                 shopify_updated_at=excluded.shopify_updated_at,
                                 last_synced_at=CURRENT_TIMESTAMP""",
                            (store, vendor, product_id, unique_media_id, product.get("title") or "",
                             product.get("handle") or "", media_url, media_type, filename,
                             media.get("alt") or "", product.get("updatedAt")),
                        )
                        key = "urlsUpdated" if exists else "urlsInserted"
                        store_counts[key] += 1
        for key in totals:
            totals[key] += store_counts[key]
        per_store.append(store_counts)
    return {**totals, "vendors": selected_vendors, "stores": per_store}
