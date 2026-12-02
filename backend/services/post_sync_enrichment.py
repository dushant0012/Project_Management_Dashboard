"""
post_sync_enrichment.py

Runs automatically after vendor_audit_sync completes.
Handles all derived column computation and enrichment fetches
that were previously done manually via migration scripts.

Called from: routes/listing.py after vendor sync finishes.
"""
from __future__ import annotations
import json
import logging
import re
import sqlite3
import os
from database import get_db

log = logging.getLogger(__name__)

APP_DB  = os.path.join(os.path.dirname(os.path.dirname(__file__)), "app.db")
DATA_DB = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data.db")

BATCH = 500


def _add_col(col: str, typedef: str) -> None:
    with get_db() as conn:
        try:
            conn.execute(f"ALTER TABLE vendor_audit_data ADD COLUMN {col} {typedef}")
            conn.commit()
        except Exception:
            pass


def _ensure_columns() -> None:
    cols = {
        "product_type":              "TEXT",
        "category_normalized":       "TEXT",
        "has_size_chart":            "INTEGER DEFAULT 0",
        "has_size_chart_image":      "INTEGER DEFAULT 0",
        "conversion_rate_30d":       "REAL",
        "add_to_cart_rate":          "REAL",
        "purchase_rate":             "REAL",
        "bounce_rate":               "REAL",
        "oos_sizes":                 "TEXT",
        "oos_colors":                "TEXT",
        "store_count":               "INTEGER DEFAULT 0",
        "is_tdo_only":               "INTEGER DEFAULT 0",
        "units_returned_30d":        "INTEGER DEFAULT 0",
        "most_sold_color_90d":       "TEXT",
        "most_sold_size_90d":        "TEXT",
        "pageviews_30d":             "INTEGER DEFAULT 0",
        "pageviews_90d":             "INTEGER DEFAULT 0",
        "image_url":                 "TEXT",
        "return_rate_30d":           "REAL",
        "reviews_count":             "INTEGER DEFAULT 0",
        "reviews_avg":               "REAL",
        "google_product_type":       "TEXT",
        "revenue_actual_30d":        "REAL",
        "revenue_actual_90d":        "REAL",
        "orders_count_30d":          "INTEGER DEFAULT 0",
        "inventory_turnover_annual": "REAL",
        "description_source":        "TEXT",
        "competitor_price":          "REAL",
        "competitor_price_diff_pct": "REAL",
        "images_json":               "TEXT",
        "has_video":                 "INTEGER DEFAULT 0",
        "has_structured_description":"INTEGER DEFAULT 0",
        "has_material_care":         "INTEGER DEFAULT 0",
    }
    for col, typedef in cols.items():
        _add_col(col, typedef)


def normalize_category(raw: str) -> str:
    if not raw:
        return "other"
    r = raw.lower()
    if "prom" in r:                      return "prom"
    if "wedding" in r or "bridal" in r:  return "wedding"
    if "cocktail" in r or "homecoming" in r or "short" in r: return "cocktail"
    if "mother" in r or "mob" in r:      return "mother_of_bride"
    if "formal" in r:                    return "formal"
    if "plus" in r:                      return "plus_size"
    if "quincen" in r:                   return "quinceanera"
    if "bridesmaid" in r:                return "bridesmaid"
    if "jumpsuit" in r or "pant" in r:   return "jumpsuit"
    return "other"


SIZE_CHART_RE = re.compile(r'size\s*chart|size\s*guide|sizing\s*chart|measurement\s*chart', re.I)
FABRIC_RE = re.compile(r'polyester|cotton|linen|silk|chiffon|lace|satin|spandex|nylon|rayon|velvet|crepe|tulle|jersey|sequin|bead|fabric', re.I)
CARE_RE = re.compile(r'dry\s*clean|wash|clean|care|iron|steam|lining|lined', re.I)


def run_post_sync_enrichment(progress_cb=None) -> dict:
    """
    Full post-sync enrichment pipeline. Runs server-side after vendor audit sync.
    progress_cb: optional callable(step: str, pct: int) for streaming progress.
    """
    def emit(step: str, pct: int):
        log.info("[PostSync] %s (%d%%)", step, pct)
        if progress_cb:
            progress_cb(step, pct)

    results = {}

    emit("Ensuring columns exist", 2)
    _ensure_columns()

    # ── Step 1: variant_count + active_variant_count ──────────────────────
    emit("Computing variant counts from variants_json", 5)
    with get_db() as conn:
        rows = conn.execute(
            "SELECT style, variants_json FROM vendor_audit_data "
            "WHERE variants_json IS NOT NULL AND variants_json != '[]'"
        ).fetchall()
    vc_updates = []
    for r in rows:
        try:
            variants = json.loads(r["variants_json"])
            total  = len(variants)
            active = sum(1 for v in variants if (v.get("inventory") or 0) > 0)
            vc_updates.append((total, active, r["style"]))
        except Exception:
            pass
    with get_db() as conn:
        for i in range(0, len(vc_updates), BATCH):
            conn.executemany(
                "UPDATE vendor_audit_data SET variant_count=?, active_variant_count=? WHERE style=?",
                vc_updates[i:i+BATCH]
            )
        conn.commit()
    results["variant_count_updated"] = len(vc_updates)
    emit(f"Variant counts done ({len(vc_updates)} products)", 12)

    # ── Step 2: OOS sizes/colors + has_size_chart from variants_json ─────
    emit("Computing OOS gaps and size chart flags", 15)
    with get_db() as conn:
        all_rows = conn.execute(
            "SELECT style, tdo_description, tdo_options, variants_json FROM vendor_audit_data"
        ).fetchall()
    oos_updates = []
    for r in all_rows:
        oos_sizes_set  = set()
        oos_colors_set = set()
        has_sc = 0
        word_count = 0
        has_size_opt = 0
        has_color_opt = 0
        has_bullets = 0
        has_mat_care = 0
        try:
            desc = r["tdo_description"] or ""
            has_sc = 1 if SIZE_CHART_RE.search(desc) else 0
            
            # Strip HTML tags and compute word count
            clean_desc = re.sub(r'<[^>]+>', ' ', desc)
            word_count = len(clean_desc.split())
            
            # Check size & color options from tdo_options
            opts_raw = r["tdo_options"] or "[]"
            try:
                opts = json.loads(opts_raw)
                for opt in opts:
                    opt_name = (opt.get("name") or "").lower()
                    if "size" in opt_name:
                        has_size_opt = 1
                    if "color" in opt_name or "colour" in opt_name:
                        has_color_opt = 1
            except Exception:
                pass

            variants = json.loads(r["variants_json"] or "[]")
            for v in variants:
                sku = (v.get("sku") or "").strip()
                inv = v.get("inventory") or 0
                if inv == 0 and sku:
                    parts = sku.split("-")
                    if len(parts) >= 3:
                        oos_colors_set.add(parts[-2].strip())
                        oos_sizes_set.add(parts[-1].strip())
                    elif len(parts) == 2:
                        val = parts[-1].strip()
                        if re.match(r'^\d+[WXP]?$|^[XS|S|M|L|XL]{1,3}$', val, re.I):
                            oos_sizes_set.add(val)
                        else:
                            oos_colors_set.add(val)

            # Heuristic copy structured bullets
            li_count = len(re.findall(r'<li[^>]*>', desc, re.I))
            colon_count = len(re.findall(r'\b\w{3,20}\s*:\s*\w+', desc))
            if li_count >= 3 or colon_count >= 3:
                has_bullets = 1
            else:
                bullet_lines = 0
                for line in desc.split('\n'):
                    line_clean = re.sub(r'<[^>]+>', '', line).strip()
                    if line_clean.startswith(('•', '-', '*', 'o ', '1.', '2.', '3.')):
                        bullet_lines += 1
                if bullet_lines >= 3:
                    has_bullets = 1

            # Heuristic material & care
            if FABRIC_RE.search(desc) and CARE_RE.search(desc):
                has_mat_care = 1

        except Exception:
            pass
        oos_updates.append((
            has_sc,
            json.dumps(sorted(oos_sizes_set)) if oos_sizes_set else '[]',
            json.dumps(sorted(oos_colors_set)) if oos_colors_set else '[]',
            word_count,
            has_size_opt,
            has_color_opt,
            has_bullets,
            has_mat_care,
            r["style"],
        ))
    with get_db() as conn:
        for i in range(0, len(oos_updates), BATCH):
            conn.executemany(
                "UPDATE vendor_audit_data SET has_size_chart=?, oos_sizes=?, oos_colors=?, description_word_count=?, has_size_option=?, has_color_option=?, has_structured_description=?, has_material_care=? WHERE style=?",
                oos_updates[i:i+BATCH]
            )
        conn.commit()
    emit(f"OOS gaps done ({len(oos_updates)} products)", 25)

    # ── Step 3: Pull from data.db dashboard ──────────────────────────────
    emit("Pulling pageviews, returns, colors from data.db dashboard", 30)
    if os.path.exists(DATA_DB):
        dconn = sqlite3.connect(DATA_DB)
        dconn.row_factory = sqlite3.Row
        try:
            dash_rows = dconn.execute("""
                SELECT style, units_returned_30d, most_sold_color_90d, most_sold_size_90d,
                       pageviews_30d, pageviews_90d, units_sold_90d, image_url
                FROM dashboard WHERE style IS NOT NULL
            """).fetchall()

            # Build product_type map from data.db products
            prod_rows = dconn.execute(
                "SELECT DISTINCT sku, product_type FROM products "
                "WHERE sku IS NOT NULL AND sku != '' AND product_type IS NOT NULL AND product_type != ''"
            ).fetchall()
            style_to_type = {}
            for pr in prod_rows:
                sku = pr["sku"] or ""
                idx = sku.find("-")
                s = (sku[:idx].upper() if idx > 0 else sku.upper())
                if s and s not in style_to_type:
                    style_to_type[s] = pr["product_type"]
        finally:
            dconn.close()

        # Get exact styles from vendor_audit_data
        with get_db() as conn:
            vad_styles = {r["style"]: r["style"] for r in conn.execute("SELECT style FROM vendor_audit_data").fetchall()}
        upper_to_exact = {s.upper(): s for s in vad_styles}

        # Dashboard updates
        dash_updates = []
        for r in dash_rows:
            s_upper = (r["style"] or "").strip().upper()
            exact = upper_to_exact.get(s_upper)
            if exact:
                ptype = style_to_type.get(s_upper, "")
                cat   = normalize_category(ptype)
                dash_updates.append((
                    r["units_returned_30d"] or 0,
                    r["most_sold_color_90d"] or None,
                    r["most_sold_size_90d"]  or None,
                    r["pageviews_30d"]       or 0,
                    r["pageviews_90d"]       or 0,
                    r["image_url"]           or None,
                    r["units_sold_90d"]      or 0,
                    ptype, cat,
                    exact,
                ))

        with get_db() as conn:
            for i in range(0, len(dash_updates), BATCH):
                conn.executemany("""
                    UPDATE vendor_audit_data SET
                        units_returned_30d=?, most_sold_color_90d=?, most_sold_size_90d=?,
                        pageviews_30d=?, pageviews_90d=?,
                        image_url=COALESCE(image_url, ?),
                        units_sold_90d=CASE WHEN units_sold_90d=0 OR units_sold_90d IS NULL THEN ? ELSE units_sold_90d END,
                        product_type=?, category_normalized=?
                    WHERE style=?
                """, dash_updates[i:i+BATCH])
            conn.commit()
        results["dashboard_rows_applied"] = len(dash_updates)
        emit(f"Dashboard pull done ({len(dash_updates)} matched)", 45)

        # product_cache fill for pageviews_90d gaps
        with get_db() as conn:
            pc_rows = conn.execute(
                "SELECT style_number, page_views_90d FROM product_cache WHERE page_views_90d > 0"
            ).fetchall()
            pc_updates = [(r["page_views_90d"], upper_to_exact.get((r["style_number"] or "").upper()))
                          for r in pc_rows if upper_to_exact.get((r["style_number"] or "").upper())]
            pc_updates = [(pv, s) for pv, s in pc_updates if s]
            for i in range(0, len(pc_updates), BATCH):
                conn.executemany(
                    "UPDATE vendor_audit_data SET pageviews_90d=CASE WHEN pageviews_90d=0 OR pageviews_90d IS NULL THEN ? ELSE pageviews_90d END WHERE style=?",
                    pc_updates[i:i+BATCH]
                )
            conn.commit()
        emit(f"product_cache pageview fill done ({len(pc_updates)} products)", 50)
    else:
        emit("data.db not found — skipping dashboard pull", 50)

    # ── Step 4: store_count from dashboard ───────────────────────────────
    emit("Computing store_count", 52)
    if os.path.exists(DATA_DB):
        dconn = sqlite3.connect(DATA_DB)
        dconn.row_factory = sqlite3.Row
        try:
            store_rows = dconn.execute(
                "SELECT style, tdo_status, wdo_status, kos_status, im_status FROM dashboard"
            ).fetchall()
        finally:
            dconn.close()
        sc_updates = []
        for r in store_rows:
            s_upper = (r["style"] or "").upper()
            exact = upper_to_exact.get(s_upper)
            if exact:
                cnt = sum(1 for st in [r["tdo_status"], r["wdo_status"], r["kos_status"], r["im_status"]]
                          if (st or "").lower() == "active")
                sc_updates.append((cnt, exact))
        with get_db() as conn:
            for i in range(0, len(sc_updates), BATCH):
                conn.executemany("UPDATE vendor_audit_data SET store_count=? WHERE style=?", sc_updates[i:i+BATCH])
            conn.commit()
        emit(f"store_count done ({len(sc_updates)} products)", 55)

    # ── Step 5: conversion_rate_30d ───────────────────────────────────────
    emit("Recomputing conversion rates", 57)
    with get_db() as conn:
        conn.execute("""
            UPDATE vendor_audit_data SET conversion_rate_30d =
                CASE WHEN pageviews_30d > 0 THEN CAST(units_sold_30d AS REAL) / pageviews_30d ELSE NULL END
        """)
        conn.commit()
    emit("Conversion rates done", 60)

    # ── Step 6: return_rate_30d ───────────────────────────────────────────
    emit("Computing return rates", 62)
    with get_db() as conn:
        conn.execute("""
            UPDATE vendor_audit_data SET return_rate_30d =
                CASE WHEN units_sold_30d > 0 AND units_returned_30d > 0
                THEN CAST(units_returned_30d AS REAL) / units_sold_30d ELSE NULL END
        """)
        conn.commit()

    # ── Step 7: return_count_30d from shopify_refunds ────────────────────
    emit("Recomputing return counts from shopify_refunds", 65)
    from services.shopify_refund_service import _recompute_return_counts
    n = _recompute_return_counts(lookback_days=30)
    results["return_counts_updated"] = n
    emit(f"Return counts done ({n} products updated)", 68)

    # ── Step 7b: Inventory turnover (annualised proxy from 90d sales) ─────
    emit("Computing inventory turnover (annual proxy)", 69)
    with get_db() as conn:
        conn.execute("""
            UPDATE vendor_audit_data SET inventory_turnover_annual =
                CASE
                    WHEN total_inventory > 0 AND units_sold_90d > 0
                    THEN ROUND(CAST(units_sold_90d AS REAL) * 4.0 / total_inventory, 2)
                    ELSE NULL
                END
        """)
        conn.commit()
        turnover_done = conn.execute("SELECT COUNT(*) c FROM vendor_audit_data WHERE inventory_turnover_annual IS NOT NULL").fetchone()["c"]
    emit(f"Inventory turnover done ({turnover_done} products)", 70)

    # ── Step 7c: is_tdo_only flag (retail vs wholesale split) ─────────────
    emit("Computing retail vs wholesale split (is_tdo_only)", 70)
    with get_db() as conn:
        conn.execute("""
            UPDATE vendor_audit_data SET is_tdo_only =
                CASE WHEN store_count <= 1 THEN 1 ELSE 0 END
        """)
        conn.commit()

    # ── Step 7d: Size chart image detection (scan description HTML) ────────
    emit("Detecting size charts in description images", 71)
    with get_db() as conn:
        rows = conn.execute(
            "SELECT style, tdo_description FROM vendor_audit_data "
            "WHERE tdo_description IS NOT NULL AND tdo_description != '' "
            "AND has_size_chart = 0"  # only recheck if text scan found nothing
        ).fetchall()
    import re as _re
    # Pattern: <img> tag with 'size' in src, alt, or data-src
    IMG_SIZE_RE = _re.compile(
        r'<img[^>]+(?:src|alt|data-src)[^>]*=\s*["\'][^"\']*size[^"\']*["\']',
        _re.I
    )
    # Also check for size chart as linked anchor text
    ANCHOR_SIZE_RE = _re.compile(r'<a[^>]*>[^<]*size\s*chart[^<]*</a>', _re.I)
    sc_img_updates = []
    for r in rows:
        desc = r["tdo_description"] or ""
        if IMG_SIZE_RE.search(desc) or ANCHOR_SIZE_RE.search(desc):
            sc_img_updates.append((1, r["style"]))
    if sc_img_updates:
        with get_db() as conn:
            conn.executemany(
                "UPDATE vendor_audit_data SET has_size_chart=1, has_size_chart_image=1 WHERE style=?",
                [(s,) for _, s in sc_img_updates]
            )
            conn.commit()
    # Also mark has_size_chart_image=1 where has_size_chart already=1 (from text) 
    with get_db() as conn:
        conn.execute("UPDATE vendor_audit_data SET has_size_chart_image=1 WHERE has_size_chart=1")
        conn.commit()
    emit(f"Size chart image detection done — {len(sc_img_updates)} new found", 72)
    results["size_chart_images_found"] = len(sc_img_updates)

    # ── Steps 8+9: Order revenue + Bulk metafields IN PARALLEL ──────────
    # Both are independent Shopify API calls — run concurrently to save ~10 min
    emit("Running order revenue sync + bulk metafields in parallel...", 73)
    from concurrent.futures import ThreadPoolExecutor as _TPE

    def _run_order_revenue():
        try:
            from services.product_enrichment_service import sync_order_revenue
            return sync_order_revenue(lookback_days=180)
        except Exception as e:
            log.error("[PostSync] Order revenue failed: %s", e)
            return {"error": str(e)}

    def _run_bulk_metafields():
        try:
            from services.product_enrichment_service import sync_metafields_bulk
            return sync_metafields_bulk(force=False)
        except Exception as e:
            log.error("[PostSync] Bulk metafields failed: %s", e)
            return {"error": str(e)}

    with _TPE(max_workers=2) as pool:
        fut_rev = pool.submit(_run_order_revenue)
        fut_mf  = pool.submit(_run_bulk_metafields)
        # Both run simultaneously — wait for both
        rev_result = fut_rev.result()
        mf_result  = fut_mf.result()

    results["order_revenue"] = rev_result
    results["metafields"]    = mf_result
    emit(
        f"Revenue: {rev_result.get('products_with_revenue', 0)} prods | "
        f"Reviews: {mf_result.get('reviews_populated', 0)} prods",
        92
    )

    # ── Steps 9b+10: Description detection + GA4 events IN PARALLEL ─────
    emit("Running description classification + GA4 events in parallel...", 93)

    def _run_desc_source():
        try:
            _detect_description_source()
        except Exception as e:
            log.error("[PostSync] Description source failed: %s", e)

    def _run_ga4():
        try:
            from datetime import date, timedelta
            end_d = date.today().strftime("%Y-%m-%d")
            start_d = (date.today() - timedelta(days=90)).strftime("%Y-%m-%d")
            _sync_ga4_product_events(start_d, end_d)
        except Exception as e:
            log.error("[PostSync] GA4 events failed: %s", e)

    def _run_competitor():
        try:
            # Run competitor price sync in background (no blocking wait)
            import threading
            import httpx
            from database import get_db as _gdb
            import re as _re
            with _gdb() as conn:
                vendors = conn.execute("""
                    SELECT vendor FROM vendor_audit_data
                    WHERE vendor IS NOT NULL GROUP BY vendor
                    ORDER BY SUM(units_sold_30d) DESC LIMIT 50
                """).fetchall()
            for v_row in vendors:
                vendor = v_row["vendor"]
                slug = vendor.lower().replace(" ", "-").replace("&", "and")
                page = 1
                while page <= 10:  # Paginate up to 10 pages (2500 products per vendor)
                    try:
                        url = f"https://www.newyorkdress.com/collections/{slug}/products.json?limit=250&page={page}"
                        r = httpx.get(url, timeout=10, follow_redirects=True)
                        if r.status_code != 200:
                            break
                        prods = r.json().get("products", [])
                        if not prods:
                            break
                        with _gdb() as conn:
                            our = {row["style"]: float(row["price"] or 0)
                                   for row in conn.execute(
                                       "SELECT style, price FROM vendor_audit_data WHERE vendor=? AND price>0",
                                       (vendor,)).fetchall()}
                        for p in prods:
                            variants = p.get("variants", [])
                            if not variants:
                                continue
                            comp_price = float(variants[0].get("price", 0) or 0)
                            if comp_price == 0:
                                continue
                            title = p.get("title", "")
                            parts = _re.findall(r'[A-Z]*\d{2,}[A-Z]*', title, _re.I)
                            for sp in parts:
                                if sp.upper() in our:
                                    diff = round((comp_price - our[sp.upper()]) / our[sp.upper()] * 100, 1)
                                    with _gdb() as conn:
                                        conn.execute(
                                            "UPDATE vendor_audit_data SET competitor_price=?, competitor_price_diff_pct=? WHERE style=?",
                                            (comp_price, diff, sp.upper()))
                                        conn.commit()
                                    break
                        page += 1
                    except Exception:
                        break
        except Exception as e:
            log.error("[PostSync] Competitor sync failed: %s", e)

    with _TPE(max_workers=3) as pool:
        pool.submit(_run_desc_source)
        pool.submit(_run_ga4)
        pool.submit(_run_competitor)
        # All 3 run simultaneously

    emit("All enrichment complete", 100)
    log.info("[PostSync] Complete: %s", results)
    return results


# ─────────────────────────────────────────────────────────────────────────────
# Vendor-supplied vs custom description detection (rule-based, no AI)
# ─────────────────────────────────────────────────────────────────────────────

def _detect_description_source() -> None:
    """
    Classify description as 'vendor' (generic supplier copy) vs 'custom' (written for our store).

    Rules (no AI — fast regex heuristics):
    - vendor: contains vendor name, style number pattern, fabric code, or
              generic phrases like "100% polyester", "dry clean only", "item #"
    - custom: contains store-specific content, markdown formatting, or
              size chart language without being vendor boilerplate
    - unknown: very short or no description
    """
    with get_db() as conn:
        rows = conn.execute(
            "SELECT style, vendor, tdo_description FROM vendor_audit_data "
            "WHERE tdo_description IS NOT NULL AND tdo_description != '' "
            "AND (description_source IS NULL OR description_source = '')"
        ).fetchall()

    VENDOR_SIGNALS = [
        r'item\s*#\s*\w+',
        r'style\s*#?\s*\d{3,}',
        r'\b\d{2,3}%\s*polyester\b',
        r'\bDry\s+Clean\s+Only\b',
        r'\bMachine\s+Wash\b',
        r'\bImported\b',
        r'\bCountry\s+of\s+Origin\b',
        r'\bSKU\s*:\s*\w+',
        r'\bModel\s+is\s+\d+',     # "Model is 5'9"
        r'\bitem\s+number\b',
    ]
    CUSTOM_SIGNALS = [
        r'perfect\s+for\s+(your|the|a)',
        r'\byou\'ll\s+love\b',
        r'\bour\s+(best|most|top)\b',
        r'\bshop\s+now\b',
        r'\bfree\s+shipping\b',
        r'\bdress\s+outlet\b',
        r'<[biu]>',                 # HTML formatting = someone wrote it
        r'\*\*',                    # Markdown bold
    ]

    import re as _re
    compiled_vendor  = [_re.compile(p, _re.I) for p in VENDOR_SIGNALS]
    compiled_custom  = [_re.compile(p, _re.I) for p in CUSTOM_SIGNALS]

    updates = []
    for r in rows:
        desc = r["tdo_description"] or ""
        wc = len(desc.split())

        if wc < 10:
            source = "unknown"
        else:
            vendor_hits = sum(1 for p in compiled_vendor if p.search(desc))
            custom_hits = sum(1 for p in compiled_custom if p.search(desc))

            if custom_hits > vendor_hits:
                source = "custom"
            elif vendor_hits > 0:
                source = "vendor"
            else:
                source = "unknown"

        updates.append((source, r["style"]))

    BATCH = 500
    with get_db() as conn:
        for i in range(0, len(updates), BATCH):
            conn.executemany(
                "UPDATE vendor_audit_data SET description_source=? WHERE style=?",
                updates[i:i+BATCH]
            )
        conn.commit()

    log.info("[DescSource] Classified %d descriptions", len(updates))


# ─────────────────────────────────────────────────────────────────────────────
# GA4 per-product events sync (add_to_cart, purchase, bounce)
# ─────────────────────────────────────────────────────────────────────────────

def _sync_ga4_product_events(start_date: str, end_date: str) -> None:
    """
    Fetch per-product-page add_to_cart count, purchase count, and bounce_rate
    from GA4 and write to vendor_audit_data.

    Maps GA4 pagePath (/products/handle) → style via data.db dashboard tdo_store_link.
    """
    try:
        from google.analytics.data_v1beta import BetaAnalyticsDataClient
        from google.analytics.data_v1beta.types import (
            RunReportRequest, DateRange, Dimension, Metric, FilterExpression, Filter
        )
    except ImportError:
        log.warning("[GA4Events] google-analytics-data not installed — skipping")
        return

    import os as _os
    # Load GA4 property ID from config
    property_id = None
    try:
        from config import settings
        property_id = getattr(settings, "GA4_PROPERTY_ID", None)
        if not property_id:
            # Try service_connections table
            with get_db() as conn:
                row = conn.execute(
                    "SELECT config FROM service_connections WHERE service_type='ga4'"
                ).fetchone()
                if row:
                    import json as _j
                    cfg = _j.loads(row["config"] or "{}")
                    property_id = cfg.get("property_id")
    except Exception:
        pass

    if not property_id:
        log.warning("[GA4Events] No GA4 property_id found — skipping")
        return

    # Get GA4 client
    try:
        from services.ga4_service import _get_ga4_client
        client = _get_ga4_client()
    except Exception as e:
        log.warning("[GA4Events] GA4 client init failed: %s", e)
        return

    # ── Query 1: add_to_cart + purchase events per product page ──────────
    events_by_path: dict[str, dict] = {}
    try:
        resp = client.run_report(RunReportRequest(
            property=f"properties/{property_id}",
            date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
            dimensions=[Dimension(name="pagePath"), Dimension(name="eventName")],
            metrics=[Metric(name="eventCount")],
            dimension_filter=FilterExpression(
                filter=Filter(
                    field_name="pagePath",
                    string_filter=Filter.StringFilter(
                        value="/products/",
                        match_type=Filter.StringFilter.MatchType.BEGINS_WITH,
                    )
                )
            ),
            limit=25000,
        ), timeout=60)

        for row in resp.rows or []:
            path  = row.dimension_values[0].value
            event = row.dimension_values[1].value
            count = int(row.metric_values[0].value)
            if path not in events_by_path:
                events_by_path[path] = {"add_to_cart": 0, "purchase": 0}
            if event in events_by_path[path]:
                events_by_path[path][event] += count
    except Exception as e:
        log.error("[GA4Events] Events query failed: %s", e)
        events_by_path = {}

    # ── Query 2: bounce rate + sessions per product page ─────────────────
    try:
        resp2 = client.run_report(RunReportRequest(
            property=f"properties/{property_id}",
            date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
            dimensions=[Dimension(name="pagePath")],
            metrics=[Metric(name="sessions"), Metric(name="bounceRate")],
            dimension_filter=FilterExpression(
                filter=Filter(
                    field_name="pagePath",
                    string_filter=Filter.StringFilter(
                        value="/products/",
                        match_type=Filter.StringFilter.MatchType.BEGINS_WITH,
                    )
                )
            ),
            limit=25000,
        ), timeout=60)

        bounce_by_path: dict[str, dict] = {}
        for row in resp2.rows or []:
            path     = row.dimension_values[0].value
            sessions = int(row.metric_values[0].value)
            bounce   = float(row.metric_values[1].value)
            bounce_by_path[path] = {"sessions": sessions, "bounce_rate": round(bounce * 100, 1)}
    except Exception as e:
        log.error("[GA4Events] Bounce query failed: %s", e)
        bounce_by_path = {}

    if not events_by_path and not bounce_by_path:
        log.info("[GA4Events] No data returned from GA4")
        return

    # ── Map pagePath → style via data.db dashboard tdo_store_link ─────────
    import sqlite3 as _sq
    DATA_DB_PATH = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data.db")
    if not os.path.exists(DATA_DB_PATH):
        log.warning("[GA4Events] data.db not found — cannot map paths to styles")
        return

    dconn = _sq.connect(DATA_DB_PATH)
    dconn.row_factory = _sq.Row
    try:
        link_rows = dconn.execute(
            "SELECT style, tdo_store_link FROM dashboard WHERE tdo_store_link IS NOT NULL"
        ).fetchall()
    finally:
        dconn.close()

    # Build: /products/handle -> style
    import re as _re
    path_to_style: dict[str, str] = {}
    for r in link_rows:
        link = r["tdo_store_link"] or ""
        m = _re.search(r'/products/([^/?#]+)', link)
        if m:
            path_to_style[f"/products/{m.group(1)}"] = r["style"]

    # ── Build DB updates ───────────────────────────────────────────────────
    all_paths = set(events_by_path) | set(bounce_by_path)
    updates = []
    for path in all_paths:
        style = path_to_style.get(path)
        if not style:
            continue
        ev = events_by_path.get(path, {})
        bv = bounce_by_path.get(path, {})
        sessions = bv.get("sessions", 0)
        atc  = ev.get("add_to_cart", 0)
        purch = ev.get("purchase", 0)
        bnc  = bv.get("bounce_rate")

        atc_rate   = round(atc / sessions * 100, 2) if sessions > 0 else 0.0
        purch_rate = round(purch / sessions * 100, 2) if sessions > 0 else 0.0

        updates.append((atc_rate, purch_rate, bnc, style))

    if not updates:
        log.info("[GA4Events] No path→style matches found (%d paths, %d mappings)",
                 len(all_paths), len(path_to_style))
        return

    BATCH = 500
    with get_db() as conn:
        for i in range(0, len(updates), BATCH):
            conn.executemany(
                "UPDATE vendor_audit_data SET add_to_cart_rate=?, purchase_rate=?, bounce_rate=? WHERE style=?",
                updates[i:i+BATCH]
            )
        conn.commit()

    log.info("[GA4Events] Done. Updated %d products with GA4 event data", len(updates))
