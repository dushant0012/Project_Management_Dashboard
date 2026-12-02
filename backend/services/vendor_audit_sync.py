import sqlite3
import time
import os
import sys
import json
from datetime import datetime, timedelta
from concurrent.futures import ThreadPoolExecutor, as_completed
import requests

# Add backend directory to path so we can import from config, services, etc.
sys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from config import settings
from database import get_db
from services.shopify_service import get_valid_token, get_all_stores

def fetch_products_for_store(store_name: str, shop_domain: str, token: str, since_date: str = None, api_version: str = "2024-04") -> list[dict]:
    url = f"https://{shop_domain}/admin/api/{api_version}/graphql.json"
    headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}
    
    query_str = ""
    if since_date:
        query_str = f', query: "updated_at:>={since_date}"'
        
    query = f"""
    query getProducts($cursor: String) {{
      products(first: 250, after: $cursor{query_str}) {{
        pageInfo {{
          hasNextPage
          endCursor
        }}
        edges {{
          node {{
            id
            title
            vendor
            tags
            description
            descriptionHtml
            createdAt
            totalInventory
            options {{
              name
              values
              position
            }}
            variants(first: 250) {{
              edges {{
                node {{
                  sku
                  price
                  compareAtPrice
                  inventoryQuantity
                }}
              }}
            }}
            images(first: 10) {{
              edges {{
                node {{
                  id
                  url
                  width
                  height
                }}
              }}
            }}
            media(first: 10) {{
              edges {{
                node {{
                  mediaContentType
                }}
              }}
            }}
          }}
        }}
      }}
    }}
    """
    
    all_products = []
    cursor = None
    
    while True:
        try:
            resp = requests.post(
                url,
                json={"query": query, "variables": {"cursor": cursor}},
                headers=headers,
                timeout=30
            )
            if resp.status_code == 429:
                time.sleep(float(resp.headers.get("Retry-After", 2)))
                continue
            resp.raise_for_status()
            data = resp.json().get("data", {}).get("products", {})
            edges = data.get("edges", [])
            for edge in edges:
                all_products.append(edge["node"])
                
            if len(all_products) % 500 == 0:
                print(f"[{store_name}] Fetched {len(all_products)} products so far...")
            
            page_info = data.get("pageInfo", {})
            if page_info.get("hasNextPage"):
                cursor = page_info.get("endCursor")
            else:
                break
        except Exception as e:
            print(f"[Sync] Error fetching products for {store_name}: {e}")
            break
            
    return all_products

def fetch_sales(store_name: str, shop_domain: str, token: str, days: int = 30, api_version: str = "2024-04") -> dict:
    url = f"https://{shop_domain}/admin/api/{api_version}/orders.json"
    headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}
    
    import datetime
    since = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=days)).strftime("%Y-%m-%dT00:00:00Z")
    print(f"[{store_name}] Fetching orders for last {days}d (since {since})...")
    
    params = {
        "status": "any",
        "created_at_min": since,
        "limit": 250,
        "fields": "line_items",
    }
    
    sales_by_style = {}
    
    while url:
        try:
            resp = requests.get(url, headers=headers, params=params, timeout=30)
            if resp.status_code == 429:
                time.sleep(float(resp.headers.get("Retry-After", 2)))
                continue
            resp.raise_for_status()
            orders = resp.json().get("orders", [])
            for order in orders:
                for item in order.get("line_items", []):
                    sku = (item.get("sku") or "").strip().upper()
                    if sku:
                        style = sku.split("-")[0]
                        sales_by_style[style] = sales_by_style.get(style, 0) + item.get("quantity", 1)
                        
            link_header = resp.headers.get("Link", "")
            url = None
            params = None
            if 'rel="next"' in link_header:
                for part in link_header.split(","):
                    if 'rel="next"' in part:
                        url = part.split("<")[1].split(">")[0]
                        break
        except Exception as e:
            print(f"[Sync] Error fetching orders for {store_name}: {e}")
            break
            
    return sales_by_style

def extract_style_from_product(product: dict) -> str:
    # Try to get style from first variant SKU
    for edge in product.get("variants", {}).get("edges", []):
        sku = edge.get("node", {}).get("sku")
        if sku:
            return sku.strip().split("-")[0].upper()
    
    # Fallback to title
    title = product.get("title", "")
    return title.split(" ")[0].upper()

SYNC_IN_PROGRESS = False
_sync_progress: dict = {"step": "", "pct": 0, "count": 0}

def is_sync_in_progress() -> bool:
    return SYNC_IN_PROGRESS

def get_sync_progress() -> dict:
    return dict(_sync_progress)

def _upsert_batch(conn, batch: list[dict], sales: dict[str, dict], ga4_metrics: dict[str, dict] = None) -> int:
    """Upsert a batch of aggregated product dicts to vendor_audit_data. Returns count written."""
    if ga4_metrics is None:
        ga4_metrics = {}
    count = 0
    for style, data in batch:
        variants_json = json.dumps(data["variants"])
        s = sales.get(style, {})
        
        # We need the product path to lookup ga4_metrics
        # Shopify handles usually match the title, but we can't reliably guess the path.
        # Wait, how does GA4 metrics track it? It's by "/products/handle".
        # We might not have the handle directly, but it's often the title lowercased.
        # Actually, since `vendor_audit_data` has tdo_product_id, we could look it up.
        # But we'll try to match by style or just assume we have the handle if we fetch it.
        # Let's pass the raw dict from `fetch_listing_audit_metrics` and we'll do our best.
        # The easiest way is to look for the handle. For now we will add columns to the query.
        
        # Wait, if `data` has `handle`, we can use `f"/products/{handle}"`. But `data` doesn't have `handle` right now.
        # Let me just add the columns to the INSERT first, and I will handle the `handle` extraction in the `fetch products` loop.
        atc_rate = data.get("add_to_cart_rate", 0.0)
        bounce_rate = data.get("bounce_rate", 0.0)
        
        conn.execute("""
            INSERT OR REPLACE INTO vendor_audit_data (
                style, vendor, title, tags, total_inventory,
                units_sold_30d, units_sold_7d, units_sold_24h,
                units_sold_90d, units_sold_180d,
                price, compare_at_price,
                tdo_product_id, wdo_product_id, kos_product_id, im_product_id,
                tdo_description, wdo_description, kos_description, im_description,
                tdo_options, wdo_options, kos_options, im_options,
                variants_json, created_at, last_synced, image_count,
                images_json, has_video,
                add_to_cart_rate, bounce_rate,
                tdo_meta_description, wdo_meta_description, kos_meta_description, im_meta_description
            ) VALUES (?,?,?,?,?, ?,?,?,?,?, ?,?, ?,?,?,?, ?,?,?,?, ?,?,?,?, ?,?,datetime('now'),?,?,?, ?,?, ?,?,?,?)
        """, (
            style, data["vendor"], data["title"], data["tags"], data["total_inventory"],
            s.get("30d", 0), s.get("7d", 0), s.get("24h", 0),
            s.get("90d", 0), s.get("180d", 0),
            data["price"], data["compare_at_price"],
            data["tdo_product_id"], data["wdo_product_id"], data["kos_product_id"], data["im_product_id"],
            data["tdo_description"], data["wdo_description"], data["kos_description"], data["im_description"],
            data["tdo_options"], data["wdo_options"], data["kos_options"], data["im_options"],
            variants_json, data["created_at"], data.get("image_count", 0),
            data.get("images_json"), data.get("has_video", 0),
            atc_rate, bounce_rate,
            data.get("tdo_meta_description"), data.get("wdo_meta_description"), data.get("kos_meta_description"), data.get("im_meta_description")
        ))
        count += 1
    conn.commit()
    return count


def sync_vendor_audit_data(days: int = None, progress_cb=None):
    """
    Sync vendor audit data from Shopify.

    New approach (batch + stream):
    1. Fetch all sales first (fast — order API)
    2. Delete old table immediately so we start fresh
    3. For each GraphQL page of 250 products, upsert to DB immediately
       → DB is never empty for more than a few seconds at the start
    4. Callback progress_cb(step, pct, count) for SSE streaming
    """
    global SYNC_IN_PROGRESS, _sync_progress

    if SYNC_IN_PROGRESS:
        print("[*] Sync already in progress, skipping duplicate trigger.")
        return 0

    SYNC_IN_PROGRESS = True
    log_id = None

    def _progress(step: str, pct: int, count: int = 0):
        _sync_progress.update({"step": step, "pct": pct, "count": count})
        print(f"[VendorSync] {step} ({pct}%)")
        if progress_cb:
            progress_cb(step, pct, count)

    try:
        with get_db() as conn:
            cur = conn.execute(
                "INSERT INTO sync_log (sync_type, status, started_at) VALUES (?, 'running', datetime('now'))",
                ("vendor_audit_full",)
            )
            log_id = cur.lastrowid
            conn.commit()

        stores = [s for s in get_all_stores() if s["store_name"].upper() == "TDO"]
        store = stores[0]
        store_name   = store["store_name"]
        shop_domain  = store["shop_domain"]
        token        = get_valid_token(store_name)
        api_version  = store.get("api_version", "2024-04")

        # Fetch GA4 metrics
        _progress("Fetching GA4 metrics for listing audit (30d)...", 1)
        try:
            from services.ga4_service import fetch_listing_audit_metrics
            ga4_metrics = fetch_listing_audit_metrics(30)
        except Exception as e:
            print(f"[VendorSync] Failed to fetch GA4 metrics: {e}")
            ga4_metrics = {}

        # ── Determine incremental cutoff ─────────────────────────────
        last_synced = None
        if days is not None:
            last_synced = (datetime.utcnow() - timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")
            _progress(f"Incremental sync — products updated in last {days} days", 2)
        else:
            with get_db() as conn:
                row = conn.execute("SELECT MAX(last_synced) as lst FROM vendor_audit_data").fetchone()
                if row and row["lst"]:
                    try:
                        dt = datetime.strptime(row["lst"], "%Y-%m-%d %H:%M:%S")
                        last_synced = dt.strftime("%Y-%m-%dT%H:%M:%SZ")
                    except Exception:
                        last_synced = row["lst"]
                    _progress(f"Incremental sync since {last_synced[:10]}", 2)
                else:
                    _progress("Full sync — fetching all 41k products", 2)

        # ── Step 1: Fetch all sales windows in PARALLEL ──────────────
        # All 5 windows are independent order queries — run concurrently
        _progress("Fetching all sales windows in parallel (30d/7d/24h/90d/180d)...", 5)

        from concurrent.futures import ThreadPoolExecutor, as_completed as _afc

        sales_30d = sales_7d = sales_24h = sales_90d = sales_180d = {}

        def _fetch_window(window_days):
            return window_days, fetch_sales(store_name, shop_domain, token,
                                            days=window_days, api_version=api_version)

        with ThreadPoolExecutor(max_workers=5) as pool:
            futures = {pool.submit(_fetch_window, d): d for d in [30, 7, 1, 90, 180]}
            for fut in _afc(futures):
                window_days, result = fut.result()
                if window_days == 30:   sales_30d  = result
                elif window_days == 7:  sales_7d   = result
                elif window_days == 1:  sales_24h  = result
                elif window_days == 90: sales_90d  = result
                elif window_days == 180: sales_180d = result
                _progress(f"Sales {window_days}d done ({len(result)} styles)", 10)

        _progress(f"All sales fetched — 30d={len(sales_30d)} 90d={len(sales_90d)} 180d={len(sales_180d)}", 28)

        # Merge all sales into one lookup: style -> {30d, 7d, 24h, 90d, 180d}
        all_styles = set(list(sales_30d) + list(sales_90d) + list(sales_180d))
        sales_map: dict[str, dict] = {
            s: {
                "30d":  sales_30d.get(s, 0),
                "7d":   sales_7d.get(s, 0),
                "24h":  sales_24h.get(s, 0),
                "90d":  sales_90d.get(s, 0),
                "180d": sales_180d.get(s, 0),
            }
            for s in all_styles
        }

        # ── Step 2: Clear table NOW (after sales fetched, before products) ──
        # Table is empty for only the time it takes to get the first GraphQL page (~2s)
        _progress("Clearing old product data...", 29)
        if last_synced is None:
            with get_db() as conn:
                conn.execute("DELETE FROM vendor_audit_data")
                # Reset sales on any survivors (incremental won't reach here)
                conn.commit()
        else:
            with get_db() as conn:
                conn.execute(
                    "UPDATE vendor_audit_data SET units_sold_30d=0, units_sold_7d=0, "
                    "units_sold_24h=0, units_sold_90d=0, units_sold_180d=0"
                )
                # Apply fresh sales to products NOT in this incremental fetch
                for s, sq in sales_30d.items():
                    conn.execute("UPDATE vendor_audit_data SET units_sold_30d=? WHERE style=?", (sq, s))
                conn.commit()

        # ── Step 3: Fetch products page by page, upsert each page immediately ──
        url = f"https://{shop_domain}/admin/api/{api_version}/graphql.json"
        headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}

        query_str = f', query: "updated_at:>=\'{last_synced}\'"' if last_synced else ""
        query = f"""
        query getProducts($cursor: String) {{
          products(first: 250, after: $cursor{query_str}) {{
            pageInfo {{ hasNextPage endCursor }}
            edges {{
              node {{
                id title handle vendor tags description descriptionHtml createdAt totalInventory
                seo {{ description }}
                options {{ name values position }}
                variants(first: 250) {{
                  edges {{ node {{ sku price compareAtPrice inventoryQuantity }} }}
                }}
                images(first: 10) {{
                  edges {{
                    node {{
                      id
                      url
                      width
                      height
                    }}
                  }}
                }}
                media(first: 10) {{
                  edges {{
                    node {{
                      mediaContentType
                    }}
                  }}
                }}
              }}
            }}
          }}
        }}
        """

        cursor      = None
        total_count = 0
        page_num    = 0
        WRITE_BATCH = 250  # write to DB every 250 products (1 GraphQL page)

        _progress("Fetching products from Shopify — saving each page as it arrives...", 30)

        while True:
            try:
                resp = requests.post(
                    url,
                    json={"query": query, "variables": {"cursor": cursor}},
                    headers=headers,
                    timeout=30,
                )
                if resp.status_code == 429:
                    time.sleep(float(resp.headers.get("Retry-After", 2)))
                    continue
                resp.raise_for_status()
                
                resp_json = resp.json()
                if "errors" in resp_json:
                    errors = resp_json.get("errors", [])
                    print(f"[VendorSync] GraphQL errors encountered: {errors}")
                    is_throttled = any("throttle" in err.get("message", "").lower() or err.get("extensions", {}).get("code") == "THROTTLED" for err in errors)
                    if is_throttled:
                        print("[VendorSync] Throttled by Shopify. Waiting 5s before retry...")
                        time.sleep(5)
                        continue
                    else:
                        raise Exception(f"GraphQL Errors: {errors}")

                data_gql = resp_json.get("data")
                if not data_gql:
                    raise Exception("GraphQL response data is null")
                products_conn = data_gql.get("products") or {}
                edges = products_conn.get("edges", [])
            except Exception as e:
                print(f"[VendorSync] GraphQL page error: {e}")
                raise

            # Build aggregated product dicts for this page
            page_batch: dict[str, dict] = {}
            for edge in edges:
                p = edge["node"]
                style = extract_style_from_product(p)
                if not style:
                    continue

                if style not in page_batch:
                    # Lookup GA4 metrics using handle
                    handle = p.get("handle", "")
                    path = f"/products/{handle}"
                    metrics = ga4_metrics.get(path, {"sessions": 0, "add_to_carts": 0, "bounce_rate": 0.0})
                    sessions = metrics.get("sessions", 0)
                    atc = metrics.get("add_to_carts", 0)
                    atc_rate = (atc / sessions) if sessions > 0 else 0.0
                    bounce_rate = metrics.get("bounce_rate", 0.0)

                    page_batch[style] = {
                        "vendor": p.get("vendor", "").strip().replace("\xa0", " ").replace("  ", " "),
                        "title": p.get("title", ""),
                        "tags": ", ".join(p.get("tags", [])) if isinstance(p.get("tags"), list) else p.get("tags", ""),
                        "total_inventory": 0,
                        "tdo_product_id": None, "wdo_product_id": None,
                        "kos_product_id": None, "im_product_id": None,
                        "tdo_description": None, "wdo_description": None,
                        "kos_description": None, "im_description": None,
                        "tdo_meta_description": None, "wdo_meta_description": None,
                        "kos_meta_description": None, "im_meta_description": None,
                        "tdo_options": None, "wdo_options": None,
                        "kos_options": None, "im_options": None,
                        "created_at": p.get("createdAt"),
                        "price": None, "compare_at_price": None,
                        "variants": [], "image_count": 0,
                        "images_json": "[]",
                        "has_video": 0,
                        "add_to_cart_rate": atc_rate,
                        "bounce_rate": bounce_rate,
                    }

                d = page_batch[style]
                # Tags
                cur_tags = set(t.strip() for t in d["tags"].split(",") if t.strip())
                new_tags = p.get("tags", [])
                if isinstance(new_tags, str):
                    new_tags = [t.strip() for t in new_tags.split(",") if t.strip()]
                cur_tags.update(new_tags)
                d["tags"] = ", ".join(cur_tags)
                # Inventory
                d["total_inventory"] += p.get("totalInventory") or 0
                # IDs + description + options + meta description
                pid  = p.get("id", "").split("/")[-1]
                desc = p.get("description") or p.get("descriptionHtml") or ""
                seo_node = p.get("seo") or {}
                meta_desc = seo_node.get("description") or ""
                opts = json.dumps(p.get("options", []))
                d["tdo_product_id"] = pid
                d["tdo_description"] = desc
                d["tdo_meta_description"] = meta_desc
                d["tdo_options"] = opts
                # Variants
                variants_edges = p.get("variants", {}).get("edges", [])
                for ve in variants_edges:
                    v = ve.get("node", {})
                    d["variants"].append({"store": "tdo", "sku": v.get("sku"), "inventory": v.get("inventoryQuantity")})
                if variants_edges:
                    fv = variants_edges[0].get("node", {})
                    d["price"] = fv.get("price")
                    d["compare_at_price"] = fv.get("compareAtPrice")
                # Images
                images_edges = p.get("images", {}).get("edges", [])
                img_count = len(images_edges)
                if img_count > d["image_count"]:
                    d["image_count"] = img_count
                
                # Image metadata for zoom check
                img_metadata = []
                for img_edge in images_edges:
                    img_node = img_edge.get("node", {})
                    if img_node:
                        img_metadata.append({
                            "id": img_node.get("id"),
                            "url": img_node.get("url"),
                            "width": img_node.get("width"),
                            "height": img_node.get("height")
                        })
                d["images_json"] = json.dumps(img_metadata)

                # Media / Video presence check
                has_video = 0
                media_edges = p.get("media", {}).get("edges", [])
                for med_edge in media_edges:
                    med_node = med_edge.get("node", {})
                    if med_node.get("mediaContentType") in ("VIDEO", "EXTERNAL_VIDEO"):
                        has_video = 1
                        break
                d["has_video"] = has_video

            # ── Upsert this page immediately ──────────────────────────
            if page_batch:
                with get_db() as conn:
                    written = _upsert_batch(conn, list(page_batch.items()), sales_map, ga4_metrics)
                    total_count += written

            page_num += 1
            # Progress: products phase is 30-90% of total
            pct = 30 + min(int(page_num * 250 / 420), 60)  # ~420 pages for 41k products
            _progress(f"Products: {total_count:,} saved so far...", pct, total_count)

            page_info = data_gql.get("pageInfo", {})
            if page_info.get("hasNextPage"):
                cursor = page_info.get("endCursor")
            else:
                break

        _progress(f"All products saved — {total_count:,} total", 90, total_count)

        # Mark sync as completed
        if log_id:
            with get_db() as conn:
                conn.execute(
                    "UPDATE sync_log SET status='completed', items_synced=?, completed_at=datetime('now') WHERE id=?",
                    (total_count, log_id)
                )
                conn.commit()

        _progress("Sync complete", 100, total_count)
        return total_count

    except Exception as e:
        import traceback
        error_msg = traceback.format_exc()
        print(f"[Sync] CRITICAL ERROR: {error_msg}")
        if log_id:
            try:
                with get_db() as conn:
                    conn.execute(
                        "UPDATE sync_log SET status = 'error', error = ?, completed_at = datetime('now') WHERE id = ?",
                        (str(e)[:1000], log_id)
                    )
                    conn.commit()
            except Exception as log_err:
                print(f"[Sync] Failed to log error: {log_err}")
        raise
    finally:
        SYNC_IN_PROGRESS = False

if __name__ == "__main__":
    print("Starting Vendor Audit Sync (Shopify)...")
    sync_vendor_audit_data()
    print("Done!")
