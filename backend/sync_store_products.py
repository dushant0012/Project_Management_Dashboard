"""
Store Products → data.db Sync
==============================
Backfills / refreshes the `products` table in data.db for any store
(TDO / WDO / KOS / IM) directly from the Shopify Admin GraphQL API.

Why: the Product Errors dashboard resolves Vendor Name / Dress Image
locally from data.db. WDO/KOS/IM had only a few hundred rows there, so
newer styles showed blanks. This script fills the gap and keeps it fresh.

Safe by design:
  - UPSERTs Shopify rows and marks products missing from a successful full sync as deleted.
  - Never overwrites an existing image_url/vendor with an empty value.
  - Reuses the project's own credential/token handling (services.shopify_service).

Usage (from the backend folder, with your venv active):
  python sync_store_products.py                     # sync TDO, WDO, KOS, IM (default)
  python sync_store_products.py --stores WDO,KOS,IM,TDO
  python sync_store_products.py --since 2026-06-01  # only products updated since date
  python sync_store_products.py --dry-run           # fetch + report, write nothing
"""

import argparse
import json
import os
import re
import sqlite3
import sys
import time
from datetime import datetime, timezone

import requests

sys.path.append(os.path.dirname(os.path.abspath(__file__)))

from config import settings  # noqa: E402
from services.product_data_db import ensure_dashboard_created_at_index  # noqa: E402
from services.shopify_service import get_creds_with_valid_token  # noqa: E402

DEFAULT_STORES = ("TDO", "WDO", "KOS", "IM")
PAGE_SIZE = 250
PAGE_SLEEP_SECONDS = 0.3
INVENTORY_ITEM_PAGE_SIZE = 250
INVENTORY_LEVEL_PAGE_SIZE = 10
CATALOG_WEBHOOK_TOPICS = (
    "PRODUCTS_CREATE",
    "PRODUCTS_UPDATE",
    "PRODUCTS_DELETE",
    "INVENTORY_LEVELS_UPDATE",
)

PRODUCTS_QUERY = """
query getProducts($cursor: String, $pageSize: Int!%(query_decl)s) {
  products(first: $pageSize, after: $cursor%(query_arg)s) {
    pageInfo { hasNextPage endCursor }
    edges {
      node {
        id
        handle
        title
        vendor
        productType
        tags
        status
        totalInventory
        createdAt
        publishedAt
        updatedAt
        featuredImage { url }
        variants(first: 1) {
          edges { node { sku price compareAtPrice } }
        }
      }
    }
  }
}
"""

INVENTORY_ITEMS_QUERY = """
query getInventoryItems($cursor: String, $pageSize: Int!, $levelPageSize: Int!) {
  inventoryItems(first: $pageSize, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id
      variant {
        id
        product { id vendor }
      }
      inventoryLevels(first: $levelPageSize) {
        pageInfo { hasNextPage endCursor }
        nodes {
          location { id }
          updatedAt
          quantities(names: ["available", "on_hand", "committed", "incoming", "reserved", "damaged", "safety_stock", "quality_control"]) { name quantity updatedAt }
        }
      }
    }
  }
}
"""

INVENTORY_LEVELS_QUERY = """
query getInventoryLevels($id: ID!, $cursor: String) {
  inventoryItem(id: $id) {
    inventoryLevels(first: 100, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes {
        location { id }
        updatedAt
        quantities(names: ["available", "on_hand", "committed", "incoming", "reserved", "damaged", "safety_stock", "quality_control"]) { name quantity updatedAt }
      }
    }
  }
}
"""

WEBHOOK_SUBSCRIPTIONS_QUERY = """
query getWebhookSubscriptions {
  webhookSubscriptions(first: 250) {
    nodes {
      topic
      callbackUrl
    }
  }
}
"""

WEBHOOK_SUBSCRIPTION_CREATE = """
mutation createWebhookSubscription($topic: WebhookSubscriptionTopic!, $input: WebhookSubscriptionInput!) {
  webhookSubscriptionCreate(topic: $topic, webhookSubscription: $input) {
    webhookSubscription { id topic }
    userErrors { field message }
  }
}
"""


def _numeric_product_id(gid: str) -> str:
    """gid://shopify/Product/1234567890 → 1234567890"""
    match = re.search(r"/Product/(\d+)", gid or "")
    return match.group(1) if match else ""


def _numeric_gid(gid: str) -> str:
    match = re.search(r"/(\d+)(?:\?.*)?$", gid or "")
    return match.group(1) if match else ""


def _graphql_data(url: str, headers: dict, query: str, variables: dict, store_name: str) -> dict:
    failures = 0
    while True:
        try:
            response = requests.post(
                url, json={"query": query, "variables": variables}, headers=headers, timeout=45,
            )
        except (requests.ConnectionError, requests.Timeout) as exc:
            failures += 1
            if failures >= 5:
                raise
            wait = min(2 ** (failures - 1), 8)
            print(f"  [{store_name}] Shopify connection failed ({type(exc).__name__}), retrying in {wait}s...")
            time.sleep(wait)
            continue
        if response.status_code == 429:
            failures += 1
            if failures >= 5:
                response.raise_for_status()
            try:
                wait = min(30, max(1, float(response.headers.get("Retry-After", 2))))
            except (ValueError, TypeError):
                wait = 2
            print(f"  [{store_name}] throttled, waiting {wait}s...")
            time.sleep(wait)
            continue
        if response.status_code >= 500:
            failures += 1
            if failures < 5:
                wait = min(2 ** (failures - 1), 8)
                print(f"  [{store_name}] Shopify returned {response.status_code}, retrying in {wait}s...")
                time.sleep(wait)
                continue
        response.raise_for_status()
        body = response.json()
        if body.get("errors"):
            if all(e.get('extensions', {}).get('code') == 'THROTTLED' for e in body['errors']):
                failures += 1
                if failures < 5:
                    time.sleep(min(2 ** failures, 15))
                    continue
            raise RuntimeError(f"[{store_name}] GraphQL errors: {body['errors']}")
        return body.get("data") or {}


def ensure_store_catalog_webhooks(store_name: str, callback_url: str) -> dict:
    """Ensure Shopify sends product and inventory changes to this app."""
    callback = callback_url.strip().rstrip("/")
    if not callback.startswith("https://"):
        return {"store": store_name.upper(), "created": [], "skipped": "HTTPS callback required"}

    store = store_name.strip().upper()
    creds = get_creds_with_valid_token(store)
    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    url = f"https://{creds['shop_domain']}/admin/api/{api_version}/graphql.json"
    headers = {
        "X-Shopify-Access-Token": creds["access_token"],
        "Content-Type": "application/json",
    }
    data = _graphql_data(url, headers, WEBHOOK_SUBSCRIPTIONS_QUERY, {}, store)
    nodes = ((data.get("webhookSubscriptions") or {}).get("nodes")) or []
    existing = {
        node.get("topic")
        for node in nodes
        if str(node.get("callbackUrl") or "").rstrip("/") == callback
    }
    created = []
    for topic in CATALOG_WEBHOOK_TOPICS:
        if topic in existing:
            continue
        result = _graphql_data(url, headers, WEBHOOK_SUBSCRIPTION_CREATE, {
            "topic": topic,
            "input": {"callbackUrl": callback, "format": "JSON"},
        }, store).get("webhookSubscriptionCreate") or {}
        if result.get("userErrors"):
            raise RuntimeError(f"[{store}] webhook {topic}: {result['userErrors']}")
        created.append(topic)
    return {"store": store, "callback": callback, "created": created}


def _inventory_level_rows(item: dict, levels: list[dict], store_name: str) -> list[dict]:
    inventory_item_id = _numeric_gid(item.get("id") or "")
    variant = item.get("variant") or {}
    product = variant.get("product") or {}
    product_id = _numeric_product_id(product.get("id") or "")
    variant_id = _numeric_gid(variant.get("id") or "")
    if not inventory_item_id or not product_id:
        return []

    rows = []
    for level in levels:
        location_id = _numeric_gid(((level.get("location") or {}).get("id")) or "")
        available = next(
            (quantity for quantity in level.get("quantities") or [] if quantity.get("name") == "available"),
            None,
        )
        updated_at = (available or {}).get("updatedAt") or level.get("updatedAt")
        if not location_id or available is None or available.get("quantity") is None or not updated_at:
            raise RuntimeError("Shopify returned incomplete inventory evidence; full sync was not completed")
        quantities = {q['name']: q.get('quantity') for q in level.get('quantities') or []}
        held = [quantities.get(k) for k in ('reserved', 'damaged', 'safety_stock', 'quality_control')]
        checked = datetime.now(timezone.utc).isoformat()
        rows.append({
            "store_name": store_name.upper(),
            "inventory_item_id": inventory_item_id,
            "location_id": location_id,
            "product_id": product_id,
            "variant_id": variant_id,
            "vendor": str(product.get("vendor") or "").strip(),
            "available": int(available.get("quantity") or 0),
            "shopify_updated_at": str(updated_at),
            "checked_at": checked,
            "stock_states_json": json.dumps({"checked_at": checked,
                **{key: quantities.get(key) for key in ('on_hand', 'committed', 'incoming')},
                "unavailable": sum(held) if all(v is not None for v in held) else None}),
        })
    return rows


def fetch_store_inventory_levels(store_name: str, on_page=None) -> list[dict]:
    """Fetch Shopify's current available quantity and update time for every inventory level."""
    store = store_name.strip().upper()
    creds = get_creds_with_valid_token(store)
    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    url = f"https://{creds['shop_domain']}/admin/api/{api_version}/graphql.json"
    headers = {
        "X-Shopify-Access-Token": creds["access_token"],
        "Content-Type": "application/json",
    }
    rows: list[dict] = []
    cursor = None
    page = 0
    total = 0
    while True:
        data = _graphql_data(url, headers, INVENTORY_ITEMS_QUERY, {
            "cursor": cursor,
            "pageSize": INVENTORY_ITEM_PAGE_SIZE,
            "levelPageSize": INVENTORY_LEVEL_PAGE_SIZE,
        }, store)
        items = data.get("inventoryItems")
        if not isinstance(items, dict) or 'nodes' not in items or 'pageInfo' not in items:
            raise RuntimeError("Shopify returned an incomplete inventory page")
        page_rows: list[dict] = []
        for item in items.get("nodes") or []:
            levels = item.get("inventoryLevels") or {}
            if 'nodes' not in levels or 'pageInfo' not in levels:
                raise RuntimeError("Shopify returned incomplete inventory locations")
            page_rows.extend(_inventory_level_rows(item, levels.get("nodes") or [], store))
            level_page = levels.get("pageInfo") or {}
            while level_page.get("hasNextPage"):
                previous_cursor = level_page.get("endCursor")
                if not previous_cursor:
                    raise RuntimeError("Shopify location pagination cursor is missing")
                level_data = _graphql_data(url, headers, INVENTORY_LEVELS_QUERY, {
                    "id": item.get("id"), "cursor": level_page.get("endCursor"),
                }, store)
                levels = ((level_data.get("inventoryItem") or {}).get("inventoryLevels") or {})
                if 'nodes' not in levels or 'pageInfo' not in levels:
                    raise RuntimeError("Shopify returned incomplete inventory locations")
                page_rows.extend(_inventory_level_rows(item, levels.get("nodes") or [], store))
                level_page = levels.get("pageInfo") or {}
                if level_page.get('hasNextPage') and level_page.get('endCursor') == previous_cursor:
                    raise RuntimeError("Shopify location pagination did not advance")

        page += 1
        total += len(page_rows)
        if on_page is None:
            rows.extend(page_rows)
        else:
            on_page(page_rows)
        print(f"  [{store}] inventory page {page}: {total} levels fetched so far")
        page_info = items.get("pageInfo") or {}
        if not page_info.get("hasNextPage"):
            break
        next_cursor = page_info.get("endCursor")
        if not next_cursor or next_cursor == cursor:
            raise RuntimeError("Shopify inventory pagination cursor is missing")
        cursor = next_cursor
        time.sleep(PAGE_SLEEP_SECONDS)
    return rows


def _upsert_inventory_level_rows(conn: sqlite3.Connection, rows: list[dict]) -> None:
    rows = [{"checked_at": datetime.now(timezone.utc).isoformat(), "stock_states_json": None, **row} for row in rows]
    conn.executemany(
        "INSERT OR IGNORE INTO synced_inventory_levels VALUES (?, ?)",
        [(row["inventory_item_id"], row["location_id"]) for row in rows],
    )
    conn.executemany(
        """
        INSERT INTO shopify_inventory_levels
            (store_name, inventory_item_id, location_id, product_id, variant_id,
             vendor, available, shopify_updated_at, updated_at, stock_states_json)
        VALUES
            (:store_name, :inventory_item_id, :location_id, :product_id, :variant_id,
             :vendor, :available, :shopify_updated_at, :checked_at, :stock_states_json)
        ON CONFLICT(store_name, inventory_item_id, location_id) DO UPDATE SET
            product_id=excluded.product_id,
            variant_id=excluded.variant_id,
            vendor=excluded.vendor,
            available=excluded.available,
            shopify_updated_at=excluded.shopify_updated_at,
            updated_at=excluded.updated_at,
            stock_states_json=excluded.stock_states_json
        WHERE julianday(excluded.shopify_updated_at) >= julianday(shopify_inventory_levels.shopify_updated_at)
        """,
        rows,
    )


def _delete_missing_inventory_levels(
    conn: sqlite3.Connection, store: str, sync_started_at: str,
) -> int:
    return conn.execute(
        """
        DELETE FROM shopify_inventory_levels
         WHERE store_name=?
           AND julianday(updated_at) <= julianday(?)
           AND NOT EXISTS (
               SELECT 1 FROM synced_inventory_levels AS synced
                WHERE synced.inventory_item_id=shopify_inventory_levels.inventory_item_id
                  AND synced.location_id=shopify_inventory_levels.location_id
           )
        """,
        (store, sync_started_at),
    ).rowcount


def upsert_inventory_level_rows(rows: list[dict], store_name: str, sync_started_at: str) -> dict:
    """Replace one store's local inventory-level projection after a successful full read."""
    store = store_name.strip().upper()
    conn = sqlite3.connect(settings.DB_PATH, timeout=60.0)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=60000")
    try:
        from services.inventory_sync import ensure_schema
        ensure_schema(conn)
        conn.commit()
        conn.execute("CREATE TEMP TABLE synced_inventory_levels (inventory_item_id TEXT, location_id TEXT, PRIMARY KEY (inventory_item_id, location_id))")
        _upsert_inventory_level_rows(conn, rows)
        deleted = _delete_missing_inventory_levels(conn, store, sync_started_at)
        conn.commit()
        return {"store": store, "levels": len(rows), "deleted": deleted}
    finally:
        conn.close()


def sync_store_inventory_levels(store_name: str, *, force=True) -> dict:
    from services import inventory_sync
    store = store_name.strip().upper()
    sync_started_at = datetime.now(timezone.utc).isoformat()
    conn = sqlite3.connect(settings.DB_PATH, timeout=60.0)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=60000")
    total = 0
    run_id = None
    try:
        inventory_sync.ensure_schema(conn)
        conn.commit()
        run_id = inventory_sync.claim(conn, store, force=force)
        if not run_id:
            return {"store": store, "skipped": True}
        conn.execute("CREATE TEMP TABLE synced_inventory_levels (inventory_item_id TEXT, location_id TEXT, PRIMARY KEY (inventory_item_id, location_id))")

        def save_page(rows: list[dict]) -> None:
            nonlocal total
            inventory_sync.heartbeat(conn, store, run_id, total + len(rows))
            _upsert_inventory_level_rows(conn, rows)
            conn.commit()
            total += len(rows)

        fetch_store_inventory_levels(store, on_page=save_page)
        inventory_sync.heartbeat(conn, store, run_id, total)
        deleted = _delete_missing_inventory_levels(conn, store, sync_started_at)
        inventory_sync.finish(conn, store, run_id)
        conn.commit()
        return {"store": store, "levels": total, "deleted": deleted}
    except Exception as exc:
        conn.rollback()
        if run_id:
            status_code = getattr(getattr(exc, 'response', None), 'status_code', None)
            error = "Shopify inventory access failed. Check the store connection and inventory permissions." if status_code in (401, 403) else "Full stock sync did not finish. Previous saved quantities are retained; retry in 15 minutes."
            inventory_sync.finish(conn, store, run_id, error)
            conn.commit()
        raise
    finally:
        conn.close()


def fetch_store_products(store_name: str, since: str | None = None) -> list[dict]:
    """Fetch every product for a store via Admin GraphQL (paginated, throttle-aware)."""
    creds = get_creds_with_valid_token(store_name)
    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    url = f"https://{creds['shop_domain']}/admin/api/{api_version}/graphql.json"
    headers = {
        "X-Shopify-Access-Token": creds["access_token"],
        "Content-Type": "application/json",
    }

    if since:
        query = PRODUCTS_QUERY % {
            "query_decl": ", $q: String!",
            "query_arg": ", query: $q",
        }
        base_variables = {"pageSize": PAGE_SIZE, "q": f"updated_at:>={since}"}
    else:
        query = PRODUCTS_QUERY % {"query_decl": "", "query_arg": ""}
        base_variables = {"pageSize": PAGE_SIZE}

    products: list[dict] = []
    cursor = None
    page = 0
    while True:
        variables = dict(base_variables, cursor=cursor)
        resp = requests.post(url, json={"query": query, "variables": variables}, headers=headers, timeout=45)
        if resp.status_code == 429:
            wait = float(resp.headers.get("Retry-After", 2))
            print(f"  [{store_name}] throttled, waiting {wait}s...")
            time.sleep(wait)
            continue
        resp.raise_for_status()
        body = resp.json()
        if body.get("errors"):
            raise RuntimeError(f"[{store_name}] GraphQL errors: {body['errors']}")

        data = (body.get("data") or {}).get("products") or {}
        for edge in data.get("edges") or []:
            node = edge.get("node") or {}
            products.append(node)

        page += 1
        print(f"  [{store_name}] page {page}: {len(products)} products fetched so far")

        page_info = data.get("pageInfo") or {}
        if page_info.get("hasNextPage"):
            cursor = page_info.get("endCursor")
            time.sleep(PAGE_SLEEP_SECONDS)
        else:
            break

    return products


def node_to_row(node: dict, store_name: str) -> dict | None:
    product_id = _numeric_product_id(node.get("id") or "")
    if not product_id:
        return None

    variant = {}
    variant_edges = ((node.get("variants") or {}).get("edges")) or []
    if variant_edges:
        variant = variant_edges[0].get("node") or {}

    featured = node.get("featuredImage") or {}
    tags = node.get("tags") or []

    def _float(value):
        try:
            return float(value)
        except (TypeError, ValueError):
            return None

    return {
        "product_id": int(product_id),
        "store_name": store_name.upper(),
        "sku": str(variant.get("sku") or "").strip(),
        "handle": str(node.get("handle") or "").strip(),
        "title": str(node.get("title") or "").strip(),
        "vendor": str(node.get("vendor") or "").strip(),
        "product_type": str(node.get("productType") or "").strip(),
        "tags": ", ".join(tags) if isinstance(tags, list) else str(tags),
        "price": _float(variant.get("price")),
        "compare_at_price": _float(variant.get("compareAtPrice")),
        "status": str(node.get("status") or "").strip().lower(),
        "total_inventory": node.get("totalInventory") or 0,
        "image_url": str(featured.get("url") or "").strip(),
        "shopify_created_at": str(node.get("createdAt") or "").strip(),
        "shopify_published_at": str(node.get("publishedAt") or "").strip(),
        "shopify_updated_at": str(node.get("updatedAt") or "").strip(),
    }


def upsert_rows(rows: list[dict]) -> tuple[int, int]:
    """UPSERT into data.db products. Returns (inserted, updated). Never deletes;
    never overwrites existing non-empty values with empty ones."""
    if not rows:
        return 0, 0

    ensure_dashboard_created_at_index()
    conn = sqlite3.connect(settings.DATA_DB_PATH, timeout=60.0)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=60000")
    now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")

    inserted = updated = 0
    try:
        for row in rows:
            before = conn.total_changes
            existing = conn.execute(
                "SELECT 1 FROM products WHERE product_id = ? AND store_name = ?",
                (row["product_id"], row["store_name"]),
            ).fetchone()
            conn.execute(
                """
                INSERT INTO products (
                    product_id, store_name, sku, handle, title, vendor,
                    product_type, tags, price, compare_at_price, status,
                    total_inventory, image_url, shopify_created_at,
                    shopify_published_at, shopify_updated_at,
                    created_at, updated_at
                ) VALUES (
                    :product_id, :store_name, :sku, :handle, :title, :vendor,
                    :product_type, :tags, :price, :compare_at_price, :status,
                    :total_inventory, :image_url, :shopify_created_at,
                    :shopify_published_at, :shopify_updated_at,
                    :now, :now
                )
                ON CONFLICT(product_id, store_name) DO UPDATE SET
                    sku              = CASE WHEN excluded.sku != '' THEN excluded.sku ELSE products.sku END,
                    handle           = CASE WHEN excluded.handle != '' THEN excluded.handle ELSE products.handle END,
                    title            = CASE WHEN excluded.title != '' THEN excluded.title ELSE products.title END,
                    vendor           = CASE WHEN excluded.vendor != '' THEN excluded.vendor ELSE products.vendor END,
                    product_type     = CASE WHEN excluded.product_type != '' THEN excluded.product_type ELSE products.product_type END,
                    tags             = CASE WHEN excluded.tags != '' THEN excluded.tags ELSE products.tags END,
                    price            = COALESCE(excluded.price, products.price),
                    compare_at_price = COALESCE(excluded.compare_at_price, products.compare_at_price),
                    status           = CASE WHEN excluded.status != '' THEN excluded.status ELSE products.status END,
                    total_inventory  = excluded.total_inventory,
                    image_url        = CASE WHEN excluded.image_url != '' THEN excluded.image_url ELSE products.image_url END,
                    shopify_created_at = CASE WHEN excluded.shopify_created_at != '' THEN excluded.shopify_created_at ELSE products.shopify_created_at END,
                    shopify_published_at = excluded.shopify_published_at,
                    shopify_updated_at = CASE WHEN excluded.shopify_updated_at != '' THEN excluded.shopify_updated_at ELSE products.shopify_updated_at END,
                    updated_at       = excluded.updated_at
                """,
                dict(row, now=now),
            )
            if existing:
                updated += 1
            elif conn.total_changes > before:
                inserted += 1
        conn.commit()
    finally:
        conn.close()
    return inserted, updated


def mark_missing_products_inactive(store_name: str, rows: list[dict]) -> int:
    """Mark products absent from a successful full Shopify read as deleted."""
    ensure_dashboard_created_at_index()
    conn = sqlite3.connect(settings.DATA_DB_PATH, timeout=60.0)
    try:
        conn.execute("CREATE TEMP TABLE synced_shopify_product_ids (product_id TEXT PRIMARY KEY)")
        conn.executemany(
            "INSERT OR IGNORE INTO synced_shopify_product_ids(product_id) VALUES (?)",
            [(str(row["product_id"]),) for row in rows],
        )
        cursor = conn.execute(
            """
            UPDATE products
               SET status='deleted', updated_at=datetime('now')
             WHERE store_name=?
               AND status<>'deleted'
               AND NOT EXISTS (
                    SELECT 1 FROM synced_shopify_product_ids synced
                     WHERE synced.product_id=CAST(products.product_id AS TEXT)
               )
            """,
            (store_name.upper(),),
        )
        conn.commit()
        return cursor.rowcount
    finally:
        conn.close()


def sync_store_catalog(store_name: str, reconcile: bool = True) -> dict:
    """Refresh one store's Shopify product projection."""
    store = store_name.strip().upper()
    nodes = fetch_store_products(store)
    rows = [row for row in (node_to_row(node, store) for node in nodes) if row]
    inserted, updated = upsert_rows(rows)
    deleted = mark_missing_products_inactive(store, rows) if reconcile else 0
    return {"store": store, "fetched": len(rows), "inserted": inserted, "updated": updated, "deleted": deleted}


def main():
    parser = argparse.ArgumentParser(description="Sync store products from Shopify into data.db")
    parser.add_argument("--stores", default=",".join(DEFAULT_STORES),
                        help="Comma-separated stores (default: TDO,WDO,KOS,IM).")
    parser.add_argument("--since", default=None,
                        help="Only fetch products updated since this date (YYYY-MM-DD). Faster for scheduled runs.")
    parser.add_argument("--dry-run", action="store_true",
                        help="Fetch and report only — write NOTHING to data.db.")
    args = parser.parse_args()

    stores = [s.strip().upper() for s in args.stores.split(",") if s.strip()]
    print(f"Data DB : {settings.DATA_DB_PATH}")
    print(f"Stores  : {', '.join(stores)}")
    print(f"Mode    : {'DRY RUN (no writes)' if args.dry_run else 'UPSERT'}")
    if args.since:
        print(f"Since   : {args.since}")
    print("=" * 50)

    grand_total = 0
    for store in stores:
        started = time.perf_counter()
        print(f"\n[{store}] fetching products from Shopify...")
        try:
            nodes = fetch_store_products(store, since=args.since)
        except Exception as e:
            print(f"[{store}] FAILED: {e}")
            continue

        rows = [r for r in (node_to_row(n, store) for n in nodes) if r]
        with_image = sum(1 for r in rows if r["image_url"])
        with_vendor = sum(1 for r in rows if r["vendor"])
        print(f"[{store}] fetched {len(rows)} products "
              f"({with_image} with image, {with_vendor} with vendor) "
              f"in {time.perf_counter() - started:.1f}s")

        if args.dry_run:
            continue

        inserted, updated = upsert_rows(rows)
        deleted = mark_missing_products_inactive(store, rows) if not args.since else 0
        grand_total += inserted + updated
        print(f"[{store}] data.db → inserted {inserted}, updated {updated}, marked deleted {deleted}")

    print("\n" + "=" * 50)
    if args.dry_run:
        print("DRY RUN complete — nothing was written.")
    else:
        print(f"Done. {grand_total} rows written to data.db products table.")
        print("Now hit Refresh on the Product Errors dashboard (force reload) —")
        print("vendor names and dress images will resolve locally for all stores.")


if __name__ == "__main__":
    main()
