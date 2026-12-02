"""
product_enrichment_service.py

Two enrichment syncs that add data to vendor_audit_data:

1. sync_metafields()
   Fetches per-product metafields from Shopify (TDO) and writes:
     reviews_count        INTEGER  -- yotpo.reviews_count
     reviews_avg          REAL     -- yotpo.reviews_average
     google_product_type  TEXT     -- google.google_product_type (e.g. "apparel > dresses")

   Uses GraphQL bulk query approach: fetches metafields for 250 products per
   page, keyed on product_id. Runs incrementally (only products not yet
   enriched, or stale > 7 days).

2. sync_order_revenue()
   Fetches Shopify orders (last N days) and computes actual per-product revenue:
     revenue_actual_30d   REAL   -- sum(price * qty - total_discount) last 30d
     revenue_actual_90d   REAL   -- same for 90d
     orders_count_30d     INTEGER -- distinct orders containing this product

   This replaces the units_sold * price approximation for the top sellers.
   Runs daily, syncs last 90 days incrementally.
"""
from __future__ import annotations

import json
import logging
import time
from datetime import datetime, timedelta, timezone
from typing import Any

import requests

from config import settings
from database import get_db
from services.shopify_service import get_valid_token

log = logging.getLogger(__name__)

_API_VERSION = settings.SHOPIFY_API_VERSION

# ─────────────────────────────────────────────────────────────────────────────
# Helpers
# ─────────────────────────────────────────────────────────────────────────────

def _get_tdo_creds() -> tuple[str, str, str]:
    """Returns (shop_domain, api_version, access_token)."""
    with get_db() as conn:
        row = conn.execute(
            "SELECT shop_domain, api_version FROM store_credentials WHERE store_name='tdo'"
        ).fetchone()
    domain  = row["shop_domain"] if row else "thedressoutlet.myshopify.com"
    version = row["api_version"] if row else _API_VERSION
    token   = get_valid_token("tdo")
    return domain, version, token


def _add_col(col: str, typedef: str) -> None:
    with get_db() as conn:
        try:
            conn.execute(f"ALTER TABLE vendor_audit_data ADD COLUMN {col} {typedef}")
            conn.commit()
            log.info("[Enrichment] Added column: %s", col)
        except Exception:
            pass  # already exists


def _ensure_columns() -> None:
    _add_col("reviews_count",       "INTEGER DEFAULT 0")
    _add_col("reviews_avg",         "REAL")
    _add_col("google_product_type", "TEXT")
    _add_col("revenue_actual_30d",  "REAL")
    _add_col("revenue_actual_90d",  "REAL")
    _add_col("orders_count_30d",    "INTEGER DEFAULT 0")


# ─────────────────────────────────────────────────────────────────────────────
# 1. Metafields sync
# ─────────────────────────────────────────────────────────────────────────────

def sync_metafields(max_products: int = 5000, force: bool = False) -> dict[str, Any]:
    """
    Fetch yotpo reviews + google product type metafields for TDO products.

    Uses REST API: GET /products/{id}/metafields.json
    Only processes products not yet enriched (reviews_count IS NULL) unless force=True.
    Rate-limited to stay within Shopify's 2 req/sec bucket.
    """
    _ensure_columns()

    domain, version, token = _get_tdo_creds()
    base    = f"https://{domain}/admin/api/{version}"
    headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}

    # Load products that need metafield enrichment
    with get_db() as conn:
        if force:
            rows = conn.execute(
                "SELECT style, tdo_product_id FROM vendor_audit_data "
                "WHERE tdo_product_id IS NOT NULL LIMIT ?",
                (max_products,)
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT style, tdo_product_id FROM vendor_audit_data "
                "WHERE tdo_product_id IS NOT NULL "
                "AND (reviews_count IS NULL OR reviews_count = 0) "
                "LIMIT ?",
                (max_products,)
            ).fetchall()

    products = [(r["style"], str(r["tdo_product_id"])) for r in rows]
    log.info("[Metafields] Processing %d products", len(products))

    updates: list[tuple] = []
    errors = 0
    DELAY = 0.6  # ~1.6 req/sec — safe under Shopify's 2 req/s REST limit

    for i, (style, pid) in enumerate(products):
        try:
            resp = requests.get(
                f"{base}/products/{pid}/metafields.json",
                headers=headers,
                timeout=15,
            )
            if resp.status_code == 429:
                retry_after = float(resp.headers.get("Retry-After", 2))
                time.sleep(retry_after)
                resp = requests.get(
                    f"{base}/products/{pid}/metafields.json",
                    headers=headers, timeout=15
                )
            if resp.status_code != 200:
                errors += 1
                continue

            mfs = resp.json().get("metafields", [])
            mf_map = {f"{m['namespace']}.{m['key']}": m.get("value") for m in mfs}

            reviews_count = 0
            reviews_avg   = None
            g_type        = None

            # Yotpo reviews
            rc = mf_map.get("yotpo.reviews_count")
            if rc is not None:
                try:
                    reviews_count = int(float(rc))
                except Exception:
                    pass

            ra = mf_map.get("yotpo.reviews_average")
            if ra is not None:
                try:
                    reviews_avg = float(ra)
                except Exception:
                    pass

            # Also check SPR reviews count as fallback
            if reviews_count == 0:
                rc2 = mf_map.get("reviews.rating_count")
                if rc2 is not None:
                    try:
                        reviews_count = int(float(rc2))
                    except Exception:
                        pass

            # Google product type
            g_type = mf_map.get("google.google_product_type")

            updates.append((reviews_count, reviews_avg, g_type, style))

        except Exception as exc:
            log.warning("[Metafields] Error on %s: %s", pid, exc)
            errors += 1

        time.sleep(DELAY)

        if (i + 1) % 100 == 0:
            # Flush batch to DB
            with get_db() as conn:
                conn.executemany(
                    "UPDATE vendor_audit_data SET reviews_count=?, reviews_avg=?, google_product_type=? WHERE style=?",
                    updates
                )
                conn.commit()
            log.info("[Metafields] Flushed %d/%d", i + 1, len(products))
            updates = []

    # Final flush
    if updates:
        with get_db() as conn:
            conn.executemany(
                "UPDATE vendor_audit_data SET reviews_count=?, reviews_avg=?, google_product_type=? WHERE style=?",
                updates
            )
            conn.commit()

    # Verify
    with get_db() as conn:
        enriched   = conn.execute("SELECT COUNT(*) FROM vendor_audit_data WHERE reviews_count > 0").fetchone()[0]
        with_type  = conn.execute("SELECT COUNT(*) FROM vendor_audit_data WHERE google_product_type IS NOT NULL").fetchone()[0]

    log.info("[Metafields] Done. products_processed=%d errors=%d reviews_populated=%d google_type=%d",
             len(products), errors, enriched, with_type)
    return {
        "products_processed": len(products),
        "errors": errors,
        "reviews_populated": enriched,
        "google_product_type_populated": with_type,
    }


# ─────────────────────────────────────────────────────────────────────────────
# 1b. Bulk metafields sync via Shopify GraphQL bulk operations
# ─────────────────────────────────────────────────────────────────────────────

def sync_metafields_bulk(force: bool = False) -> dict[str, Any]:
    """
    Fetch Yotpo reviews + google product type for ALL products using
    Shopify GraphQL bulk operations — one API call, ~5-10 min instead of 375 min.

    Process:
    1. POST a bulk query mutation
    2. Poll until complete
    3. Download the JSONL result file
    4. Parse and upsert to DB
    """
    _ensure_columns()

    domain, version, token = _get_tdo_creds()
    gql_url = f"https://{domain}/admin/api/{version}/graphql.json"
    headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}

    # Step 1: Start bulk operation
    bulk_query = """
    mutation {
      bulkOperationRunQuery(
        query: """
    bulk_query += '"""'
    bulk_query += """
        {
          products {
            edges {
              node {
                id
                metafields(namespace: "yotpo") {
                  edges {
                    node {
                      namespace
                      key
                      value
                    }
                  }
                }
                googleMetafields: metafields(namespace: "google") {
                  edges {
                    node {
                      namespace
                      key
                      value
                    }
                  }
                }
              }
            }
          }
        }
    """
    bulk_query += '"""'
    bulk_query += """
      ) {
        bulkOperation {
          id
          status
        }
        userErrors {
          field
          message
        }
      }
    }
    """

    log.info("[MetafieldsBulk] Starting bulk operation...")
    resp = requests.post(gql_url, json={"query": bulk_query}, headers=headers, timeout=30)
    if resp.status_code != 200:
        return {"error": f"Bulk start failed: HTTP {resp.status_code}"}

    data = resp.json()
    errors = data.get("data", {}).get("bulkOperationRunQuery", {}).get("userErrors", [])
    if errors:
        return {"error": f"Bulk errors: {errors}"}

    op_id = data.get("data", {}).get("bulkOperationRunQuery", {}).get("bulkOperation", {}).get("id")
    if not op_id:
        return {"error": "No bulk operation ID returned"}

    log.info("[MetafieldsBulk] Bulk op started: %s", op_id)

    # Step 2: Poll until complete
    poll_query = """
    query {
      currentBulkOperation {
        id
        status
        errorCode
        objectCount
        fileSize
        url
        completedAt
      }
    }
    """
    import time as _time
    max_wait = 900  # 15 minutes max
    waited = 0
    download_url = None

    while waited < max_wait:
        _time.sleep(10)
        waited += 10
        poll_resp = requests.post(gql_url, json={"query": poll_query}, headers=headers, timeout=30)
        if poll_resp.status_code != 200:
            continue
        op = poll_resp.json().get("data", {}).get("currentBulkOperation", {})
        status = op.get("status")
        log.info("[MetafieldsBulk] Status: %s | objects: %s | waited: %ds",
                 status, op.get("objectCount", "?"), waited)
        if status == "COMPLETED":
            download_url = op.get("url")
            break
        elif status in ("FAILED", "CANCELED"):
            return {"error": f"Bulk operation {status}: {op.get('errorCode')}"}

    if not download_url:
        return {"error": "Bulk operation timed out or no download URL"}

    # Step 3: Download JSONL
    log.info("[MetafieldsBulk] Downloading result from %s", download_url[:80])
    dl_resp = requests.get(download_url, timeout=120)
    if dl_resp.status_code != 200:
        return {"error": f"Download failed: HTTP {dl_resp.status_code}"}

    # Step 4: Parse JSONL and build updates
    import json as _json
    product_metafields: dict[str, dict] = {}  # product_id -> {reviews_count, reviews_avg, google_type}

    for line in dl_resp.text.splitlines():
        if not line.strip():
            continue
        try:
            obj = _json.loads(line)
        except Exception:
            continue

        obj_id = obj.get("id", "")
        if not obj_id.startswith("gid://shopify/Product/"):
            # It's a metafield node — find its parent
            parent_id = obj.get("__parentId", "")
            if not parent_id.startswith("gid://shopify/Product/"):
                continue
            pid = parent_id.split("/")[-1]
            if pid not in product_metafields:
                product_metafields[pid] = {"reviews_count": 0, "reviews_avg": None, "google_type": None}

            ns = obj.get("namespace", "")
            key = obj.get("key", "")
            val = obj.get("value", "")

            if ns == "yotpo":
                if key == "reviews_count":
                    try:
                        product_metafields[pid]["reviews_count"] = int(float(val))
                    except Exception:
                        pass
                elif key == "reviews_average":
                    try:
                        product_metafields[pid]["reviews_avg"] = float(val) or None
                    except Exception:
                        pass
            elif ns == "google" and key == "google_product_type":
                product_metafields[pid]["google_type"] = val

    # Step 5: Build DB updates
    with get_db() as conn:
        pid_rows = conn.execute(
            "SELECT style, tdo_product_id FROM vendor_audit_data WHERE tdo_product_id IS NOT NULL"
        ).fetchall()
    pid_to_style = {str(r["tdo_product_id"]): r["style"] for r in pid_rows}

    updates = []
    for pid, mf in product_metafields.items():
        style = pid_to_style.get(pid)
        if style:
            updates.append((mf["reviews_count"], mf["reviews_avg"], mf["google_type"], style))

    BATCH = 500
    written = 0
    for i in range(0, len(updates), BATCH):
        with get_db() as conn:
            conn.executemany(
                "UPDATE vendor_audit_data SET reviews_count=?, reviews_avg=?, google_product_type=? WHERE style=?",
                updates[i:i+BATCH]
            )
            conn.commit()
        written += len(updates[i:i+BATCH])

    with get_db() as conn:
        enriched = conn.execute("SELECT COUNT(*) c FROM vendor_audit_data WHERE reviews_count > 0").fetchone()["c"]

    log.info("[MetafieldsBulk] Done. products_with_mf=%d written=%d reviews>0=%d",
             len(product_metafields), written, enriched)
    return {
        "products_processed": len(product_metafields),
        "products_updated": written,
        "reviews_populated": enriched,
    }


# ─────────────────────────────────────────────────────────────────────────────
# 2. Order revenue sync
# ─────────────────────────────────────────────────────────────────────────────

def sync_order_revenue(lookback_days: int = 180) -> dict[str, Any]:
    """
    Fetch Shopify orders and compute actual per-product revenue with discounts.

    Writes to vendor_audit_data:
      revenue_actual_30d  -- sum of (price*qty - item_discount) for last 30d
      revenue_actual_90d  -- same for 90d
      orders_count_30d    -- distinct orders containing product in last 30d

    Uses REST pagination. Fetches orders in last `lookback_days` days.
    product_id is used to join to vendor_audit_data.tdo_product_id.
    """
    _ensure_columns()

    domain, version, token = _get_tdo_creds()
    base    = f"https://{domain}/admin/api/{version}"
    headers = {"X-Shopify-Access-Token": token}

    cutoff_window = (datetime.now(timezone.utc) - timedelta(days=lookback_days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    cutoff_90     = (datetime.now(timezone.utc) - timedelta(days=90)).strftime("%Y-%m-%dT%H:%M:%SZ")
    cutoff_30     = (datetime.now(timezone.utc) - timedelta(days=30)).strftime("%Y-%m-%dT%H:%M:%SZ")

    # Paginate orders — fetch full lookback_days window
    url    = f"{base}/orders.json"
    params = {
        "status": "any",
        "financial_status": "paid,partially_refunded",
        "created_at_min": cutoff_window,
        "limit": 250,
        "fields": "id,created_at,line_items",
    }

    # Accumulate per product_id
    from collections import defaultdict
    revenue_90:  dict[str, float] = defaultdict(float)
    revenue_30:  dict[str, float] = defaultdict(float)
    orders_30:   dict[str, set]   = defaultdict(set)
    total_orders = 0

    page = 0
    while url and page < 200:
        resp = requests.get(url, headers=headers, params=params if page == 0 else None, timeout=30)
        if resp.status_code == 429:
            time.sleep(float(resp.headers.get("Retry-After", 2)))
            continue
        if resp.status_code != 200:
            log.error("[OrderRevenue] HTTP %s: %s", resp.status_code, resp.text[:200])
            break

        orders = resp.json().get("orders", [])
        for order in orders:
            total_orders += 1
            oid          = str(order.get("id", ""))
            created_at   = order.get("created_at", "")
            is_30d       = created_at >= cutoff_30

            for li in order.get("line_items") or []:
                pid  = str(li.get("product_id") or "")
                if not pid or pid == "None":
                    continue
                qty  = int(li.get("quantity") or 0)
                price = float(li.get("price") or 0)
                disc  = float(li.get("total_discount") or 0)
                item_rev = price * qty - disc

                revenue_90[pid] += item_rev
                if is_30d:
                    revenue_30[pid] += item_rev
                    orders_30[pid].add(oid)

        # Next page
        link = resp.headers.get("Link", "")
        url  = None
        params = {}
        for part in link.split(","):
            if 'rel="next"' in part:
                url = part.split("<")[1].split(">")[0]
                break
        page += 1

    log.info("[OrderRevenue] Scanned %d orders, found revenue for %d products", total_orders, len(revenue_90))

    # Write to DB in batches
    # Build mapping: tdo_product_id -> style
    with get_db() as conn:
        pid_rows = conn.execute(
            "SELECT style, tdo_product_id FROM vendor_audit_data WHERE tdo_product_id IS NOT NULL"
        ).fetchall()
    pid_to_style = {str(r["tdo_product_id"]): r["style"] for r in pid_rows}

    updates: list[tuple] = []
    for pid, rev90 in revenue_90.items():
        style = pid_to_style.get(pid)
        if not style:
            continue
        rev30  = revenue_30.get(pid, 0)
        ord30  = len(orders_30.get(pid, set()))
        updates.append((round(rev30, 2), round(rev90, 2), ord30, style))

    BATCH = 500
    written = 0
    for i in range(0, len(updates), BATCH):
        with get_db() as conn:
            conn.executemany(
                "UPDATE vendor_audit_data SET revenue_actual_30d=?, revenue_actual_90d=?, orders_count_30d=? WHERE style=?",
                updates[i:i+BATCH]
            )
            conn.commit()
        written += len(updates[i:i+BATCH])

    # Set default 0.0 for products with no sales
    with get_db() as conn:
        conn.execute("""
            UPDATE vendor_audit_data 
            SET revenue_actual_30d = 0.0, revenue_actual_90d = 0.0, orders_count_30d = 0
            WHERE revenue_actual_30d IS NULL OR revenue_actual_90d IS NULL OR orders_count_30d IS NULL
        """)
        conn.commit()

    # Verification
    with get_db() as conn:
        rev_done = conn.execute("SELECT COUNT(*) FROM vendor_audit_data WHERE revenue_actual_30d > 0").fetchone()[0]
        total_rev = conn.execute("SELECT SUM(revenue_actual_30d) FROM vendor_audit_data").fetchone()[0] or 0

    log.info("[OrderRevenue] Done. products_updated=%d revenue_30d_total=$%.0f", rev_done, total_rev)
    return {
        "orders_scanned": total_orders,
        "products_updated": written,
        "products_with_revenue": rev_done,
        "revenue_30d_total": round(total_rev, 2),
    }
