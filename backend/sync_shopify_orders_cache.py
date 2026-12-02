"""
sync_shopify_orders_cache.py
────────────────────────────
Run this ONCE on any environment (local or server) after a fresh deploy to
populate `shopify_orders_cache` in app.db.

Usage (from the backend directory):
    python sync_shopify_orders_cache.py

What it does:
  1. Creates `shopify_orders_cache` table in app.db (safe if already exists)
  2. Reads TDO store credentials from app.db
  3. Reads order IDs from the TDO store-reviews Google Sheet
  4. Fetches any missing orders from Shopify via GraphQL (in batches of 30)
  5. Saves order → (sku, product_name, vendor) mappings into app.db

Re-running this script is safe — it skips orders already in the cache and only
fetches new/missing ones.
"""
import os
import sys
import sqlite3
import time
import requests

# ── Resolve backend root regardless of where you run this script from ──────
BACKEND_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, BACKEND_DIR)

APP_DB = os.path.join(BACKEND_DIR, "app.db")
STORE_REVIEWS_SHEET_ID = "17O98gyn5xBtAHRRn3b8EAFPGO4cPa7fNI-T6zYp2t60"

# ── GraphQL query to bulk-lookup orders by name ────────────────────────────
ORDER_QUERY = """
query getOrders($q: String!) {
  orders(first: 100, query: $q) {
    edges {
      node {
        name
        lineItems(first: 1) {
          edges {
            node {
              sku
              title
              vendor
            }
          }
        }
      }
    }
  }
}
"""


def ensure_table(conn: sqlite3.Connection) -> None:
    conn.execute("""
    CREATE TABLE IF NOT EXISTS shopify_orders_cache (
        order_number TEXT PRIMARY KEY,
        sku          TEXT,
        product_name TEXT,
        vendor       TEXT
    )
    """)
    conn.commit()
    print("[Cache] shopify_orders_cache table ready.")


def get_shopify_creds(conn: sqlite3.Connection) -> dict:
    conn.row_factory = sqlite3.Row
    row = conn.execute(
        "SELECT access_token, shop_domain, api_version "
        "FROM store_credentials WHERE LOWER(store_name) = 'tdo'"
    ).fetchone()
    if not row:
        print("[ERROR] TDO Shopify credentials not found in app.db.")
        sys.exit(1)
    return {
        "access_token": row["access_token"],
        "shop_domain":  row["shop_domain"],
        "api_version":  row["api_version"] or "2024-04",
    }


def get_sheet_order_ids() -> set[str]:
    from services.sheets import read_sheet
    from services.reviews_service import _get_first_tab_title

    tab = _get_first_tab_title(STORE_REVIEWS_SHEET_ID)
    raw = read_sheet(STORE_REVIEWS_SHEET_ID, tab)

    # Sheet has no header row — Column A (index 0) is order_id
    order_ids: set[str] = set()
    for row_vals in raw:
        if row_vals:
            oid = str(row_vals[0]).strip().lstrip("#")
            if oid and oid.isdigit():
                order_ids.add(oid)
    return order_ids


def get_cached_order_ids(conn: sqlite3.Connection) -> set[str]:
    rows = conn.execute("SELECT order_number FROM shopify_orders_cache").fetchall()
    return {r[0] for r in rows}


def fetch_and_save(conn: sqlite3.Connection, missing: list[str], creds: dict) -> int:
    graphql_url = (
        f"https://{creds['shop_domain']}/admin/api/"
        f"{creds['api_version']}/graphql.json"
    )
    req_headers = {
        "X-Shopify-Access-Token": creds["access_token"],
        "Content-Type": "application/json",
    }
    cursor = conn.cursor()
    saved = 0
    chunk_size = 30
    chunks = [missing[i:i+chunk_size] for i in range(0, len(missing), chunk_size)]

    for idx, chunk in enumerate(chunks, 1):
        query_str = " OR ".join([f"name:{c} OR name:#{c}" for c in chunk])
        print(f"  Fetching chunk {idx}/{len(chunks)} ({len(chunk)} orders)...")

        retries = 3
        edges = []
        while retries > 0:
            try:
                resp = requests.post(
                    graphql_url,
                    json={"query": ORDER_QUERY, "variables": {"q": query_str}},
                    headers=req_headers,
                    timeout=30,
                )
                if resp.status_code == 429:
                    wait = int(resp.headers.get("Retry-After", 2))
                    print(f"  Rate limited — waiting {wait}s...")
                    time.sleep(wait)
                    continue
                resp.raise_for_status()
                data = resp.json()
                if "errors" in data:
                    print(f"  GraphQL errors: {data['errors']}")
                    break
                edges = data.get("data", {}).get("orders", {}).get("edges", [])
                break
            except Exception as exc:
                retries -= 1
                print(f"  Request failed: {exc}. Retries left: {retries}")
                time.sleep(2)

        for edge in edges:
            node = edge.get("node", {})
            ord_name = str(node.get("name", "")).strip().lstrip("#")
            if not ord_name:
                continue
            items = node.get("lineItems", {}).get("edges", [])
            if items:
                # Find the first item that is not a return shipping label / redo utility
                selected_item = None
                for item_edge in items:
                    item = item_edge.get("node", {})
                    sku = str(item.get("sku") or "").upper()
                    vendor = str(item.get("vendor") or "").upper()
                    if "REDO" not in sku and "REDO" not in vendor and "RE:DO" not in vendor:
                        selected_item = item
                        break
                if not selected_item:
                    selected_item = items[0]["node"]
                
                cursor.execute(
                    "INSERT OR REPLACE INTO shopify_orders_cache "
                    "(order_number, sku, product_name, vendor) VALUES (?, ?, ?, ?)",
                    (ord_name, selected_item.get("sku") or "", selected_item.get("title") or "", selected_item.get("vendor") or ""),
                )
                saved += 1

        conn.commit()
        time.sleep(0.3)  # be polite to Shopify rate limits

    return saved


def main() -> None:
    print("=" * 55)
    print("  Shopify Orders Cache Sync")
    print("=" * 55)

    conn = sqlite3.connect(APP_DB)
    ensure_table(conn)
    creds = get_shopify_creds(conn)

    print(f"[Sheet] Reading order IDs from Google Sheet ({STORE_REVIEWS_SHEET_ID})...")
    sheet_ids = get_sheet_order_ids()
    print(f"[Sheet] Found {len(sheet_ids)} order IDs in the review sheet.")

    cached_ids = get_cached_order_ids(conn)
    missing = sorted(sheet_ids - cached_ids)

    print(f"[Cache] Already cached: {len(cached_ids)}  |  Missing: {len(missing)}")

    if not missing:
        print("[Cache] Nothing to sync — all orders already cached!")
    else:
        print(f"[Shopify] Fetching {len(missing)} missing orders from Shopify...")
        saved = fetch_and_save(conn, missing, creds)
        print(f"[Cache] Newly saved: {saved}")

    total = conn.execute("SELECT COUNT(*) FROM shopify_orders_cache").fetchone()[0]
    print(f"\n✅  Done. shopify_orders_cache now has {total} entries in app.db.")
    conn.close()


if __name__ == "__main__":
    main()
