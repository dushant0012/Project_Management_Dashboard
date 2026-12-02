"""
dead_stock_audit.py

Analyzes products across TDO, WDO, KOS, and IM to identify "Dead Stock Brands".
A product is considered dead stock in a store if:
- It has inventory > 0 in that store.
- It was added to the store between Jan 2023 and Feb 2026.
- It has 0 sales in that store since Jan 2023.

Batch-safe: results are committed to app.db after each store×window pass,
so partial data is preserved if the process is interrupted.
"""

import sqlite3
import logging
from datetime import datetime, timedelta, timezone
import requests
import os
import sys
from collections import defaultdict

# Setup paths for imports
sys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from config import settings
from database import get_db
from services.shopify_service import get_all_stores, get_valid_token

log = logging.getLogger(__name__)

STORES  = ["TDO", "WDO", "KOS", "IM"]

# Dead stock date window — only products added within this range are audited.
# Products before Jan 2023 are legacy/pre-system; products after Feb 2026 are too new.
DEAD_STOCK_CREATED_FROM = datetime(2023, 1,  1, tzinfo=timezone.utc)
DEAD_STOCK_CREATED_TO   = datetime(2026, 2, 28, 23, 59, 59, tzinfo=timezone.utc)

# Batch size — flush this many product rows to DB at once during each store pass
BATCH_SIZE = 200


def _get_credentials() -> dict:
    creds = {}
    stores = get_all_stores()
    for s in stores:
        name = s["store_name"].upper()
        if name in STORES:
            tok = get_valid_token(name)
            if tok:
                creds[name] = {
                    "shop_domain": s.get("shop_domain", ""),
                    "access_token": tok,
                    "api_version": s.get("api_version", "2024-04"),
                }
    return creds


def _extract_style(sku: str) -> str:
    if not sku:
        return ""
    return sku.split("-")[0].strip().upper()


def fetch_store_sales(store_name: str, creds_entry: dict) -> set:
    """Fetch orders since Jan 1, 2023 and return a set of sold styles."""
    import time
    domain  = creds_entry["shop_domain"]
    token   = creds_entry["access_token"]
    version = creds_entry.get("api_version", "2024-04")
    since   = "2023-01-01T00:00:00Z"

    url = f"https://{domain}/admin/api/{version}/orders.json"
    headers = {"X-Shopify-Access-Token": token}
    params  = {
        "status": "any",
        "created_at_min": since,
        "limit": 250,
        "fields": "line_items",
    }

    sold_styles: set = set()
    page_count = 0
    while url:
        try:
            page_count += 1
            if page_count % 10 == 1 or page_count <= 5:
                log.info(f"[DeadStock]   → {store_name}: fetching order page {page_count} ...")
            resp = requests.get(url, headers=headers, params=params, timeout=30)
            if resp.status_code == 429:
                retry_after = float(resp.headers.get("Retry-After", 2))
                log.warning(f"[DeadStock]   → {store_name}: rate limited, sleeping {retry_after}s...")
                time.sleep(retry_after)
                continue
            resp.raise_for_status()

            orders = resp.json().get("orders", [])
            for order in orders:
                for item in order.get("line_items", []):
                    if item.get("quantity", 0) > 0:
                        style = _extract_style(item.get("sku", ""))
                        if style:
                            sold_styles.add(style)

            link_header = resp.headers.get("Link", "")
            url = None
            params = None
            if 'rel="next"' in link_header:
                for part in link_header.split(","):
                    if 'rel="next"' in part:
                        url = part.split("<")[1].split(">")[0]
                        break

        except Exception as e:
            log.error(f"[DeadStock] Error fetching orders for {store_name}: {e}")
            break

    log.info(f"[DeadStock]   → {store_name}: finished fetching orders ({page_count} pages, {len(sold_styles)} unique sold styles)")
    return sold_styles


def _flush_batch(product_batch: list, brand_batch: list) -> None:
    """Commit a batch of product and brand rows to app.db immediately."""
    if not product_batch and not brand_batch:
        return
    with get_db() as conn:
        if product_batch:
            conn.executemany(
                """INSERT INTO dead_stock_products
                   (store_name, brand_vendor, style, title, inventory, age_days, window_days, created_at, generated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))""",
                product_batch,
            )
        if brand_batch:
            conn.executemany(
                """INSERT INTO dead_stock_brands
                   (store_name, brand_vendor, window_days, total_products_in_store, dead_products, dead_stock_pct, generated_at)
                   VALUES (?, ?, ?, ?, ?, ?, datetime('now'))""",
                brand_batch,
            )
        conn.commit()
    log.info(
        f"[DeadStock] Flushed batch → {len(product_batch)} products, {len(brand_batch)} brand rows"
    )


def run_dead_stock_audit(windows: list = None) -> int:
    """
    Run the dead stock audit for all stores and specified windows.

    Batch-safe: flushes product rows to DB every BATCH_SIZE records
    and commits brand stats after every store×window pass.
    Returns total brand rows saved.
    """
    if windows is None:
        windows = [30, 60, 90, 180]

    creds = _get_credentials()
    if not creds:
        log.error("[DeadStock] No credentials found.")
        return 0

    now = datetime.now(timezone.utc)

    # ── Step 1: Clear existing data ONCE at the start ─────────────────────────
    log.info("[DeadStock] Clearing old results from app.db …")
    with get_db() as conn:
        conn.execute("DELETE FROM dead_stock_brands")
        conn.execute("DELETE FROM dead_stock_products")
        conn.commit()

    # ── Step 2: Fetch sales per store (one Shopify API pass per store since Jan 1, 2023) ─
    store_sales_all_time: dict = {}
    for store in STORES:
        if store not in creds:
            log.warning(f"[DeadStock] Missing credentials for {store}, skipping.")
            continue
        log.info(f"[DeadStock] Fetching sales since 2023-01-01 for {store} …")
        store_sales_all_time[store] = fetch_store_sales(store, creds[store])
        log.info(
            f"[DeadStock]   → {store}: {len(store_sales_all_time[store])} unique styles sold since 2023-01-01"
        )

    store_sales: dict = {w: {} for w in windows}
    for w in windows:
        for store in STORES:
            if store in store_sales_all_time:
                store_sales[w][store] = store_sales_all_time[store]

    # ── Step 3: Load all products from app.db once ────────────────────────────
    store_products: dict = defaultdict(list)
    with get_db() as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT store_name, sku, title, vendor, shopify_created_at, total_inventory "
            "FROM products WHERE store_name IN ('TDO','WDO','KOS','IM')"
        ).fetchall()
        for r in rows:
            store_products[r["store_name"]].append(dict(r))
    log.info(f"[DeadStock] Loaded {sum(len(v) for v in store_products.values())} product rows from app.db")

    # ── Step 4: Calculate dead stock — flush to DB in batches ─────────────────
    total_brand_rows = 0
    total_product_rows = 0

    for w in windows:
        for store in STORES:
            if store not in store_sales[w]:
                continue

            sold_styles = store_sales[w][store]
            products    = store_products.get(store, [])

            # Aggregate variants into style-level records
            style_data: dict = {}
            for p in products:
                style = _extract_style(p.get("sku", ""))
                if not style:
                    continue
                if style not in style_data:
                    style_data[style] = {
                        "vendor":         p.get("vendor") or "Unknown",
                        "title":          p.get("title", ""),
                        "inventory":      0,
                        "created_at_str": p.get("shopify_created_at"),
                    }
                style_data[style]["inventory"] += p.get("total_inventory") or 0
                # Keep the oldest creation date across variants
                c_new = p.get("shopify_created_at")
                c_old = style_data[style]["created_at_str"]
                if c_new and c_old and c_new < c_old:
                    style_data[style]["created_at_str"] = c_new

            brand_stats: dict = defaultdict(lambda: {"total": 0, "dead": 0})
            product_batch: list = []

            for style, data in style_data.items():
                inv = data["inventory"]
                if inv <= 0:
                    continue  # No inventory — irrelevant

                # Parse creation date
                created_dt = None
                age_days   = 0
                if data["created_at_str"]:
                    try:
                        created_dt = datetime.strptime(
                            data["created_at_str"].replace("Z", "+0000"),
                            "%Y-%m-%dT%H:%M:%S%z",
                        )
                        age_days = (now - created_dt).days
                    except Exception:
                        pass

                # Date-range gate: Jan 2023 – Feb 2026 only
                if created_dt is None:
                    continue
                if created_dt < DEAD_STOCK_CREATED_FROM or created_dt > DEAD_STOCK_CREATED_TO:
                    continue

                brand_stats[data["vendor"]]["total"] += 1

                # Dead stock rule: inventory + created in target range + no sale since Jan 2023
                if style not in sold_styles:
                    brand_stats[data["vendor"]]["dead"] += 1
                    product_batch.append((
                        store, data["vendor"], style, data["title"], inv, age_days, w, data["created_at_str"]
                    ))

                    # Flush product batch every BATCH_SIZE rows
                    if len(product_batch) >= BATCH_SIZE:
                        _flush_batch(product_batch, [])
                        total_product_rows += len(product_batch)
                        product_batch = []

            # Build brand rows for this store×window pass
            brand_batch = [
                (store, vendor, w, stats["total"], stats["dead"],
                 (stats["dead"] / stats["total"]) * 100)
                for vendor, stats in brand_stats.items()
                if stats["total"] > 0
            ]

            # Final flush: remaining products + all brand rows for this pass
            _flush_batch(product_batch, brand_batch)
            total_product_rows += len(product_batch)
            total_brand_rows   += len(brand_batch)

            log.info(
                f"[DeadStock] {store} {w}d done — "
                f"{len(brand_batch)} brands, dead products saved so far: {total_product_rows}"
            )

    log.info(
        f"[DeadStock] Audit complete. "
        f"Total: {total_brand_rows} brand rows, {total_product_rows} product rows saved."
    )
    return total_brand_rows


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    print("Running Dead Stock Audit …")
    run_dead_stock_audit()
    print("Done!")
