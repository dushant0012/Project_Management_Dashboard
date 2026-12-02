"""
Listing routes – overview, vendor-sync (with time filter), competitor analysis.
Place in: routes/listing.py
"""

from fastapi import APIRouter, Query, HTTPException, BackgroundTasks, Depends
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from typing import Optional
import sqlite3, os, json, re, httpx, asyncio
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timezone, timedelta
from pathlib import Path

from auth import check_section_access, require_section
from services.dashboard_features import enforce_dashboard_feature
from services.dashboard_menu import menu_snapshot
from config import settings
from services.content_images import attach_content_row_images, _read_image_cache, _write_image_cache
from services.operations.vendor_tracker_service import days_since, vendor_freshness
from services.sheets import read_sheet, read_sheet_cached
from services.shopify_service import extract_product_id, get_product_images

_listing_view = require_section(
    ["products", "product_errors"],
    need_sub_view={"product_errors": "can_sub_view_product_errors_listing"},
)
_listing_edit = require_section(
    ["products", "product_errors"], need_edit=True,
    need_sub_view={"product_errors": "can_sub_view_product_errors_listing"},
)


def _has_standalone_listing_access(user: dict, *, need_edit: bool = False) -> bool:
    return check_section_access(user, "products", need_edit=need_edit) and any(
        item["id"] == "listing" and item["enabled"] for item in menu_snapshot()["dashboards"]
    )


def _require_listing_feature(key: str, *, need_edit: bool = False):
    def checker(user: dict = Depends(_listing_edit if need_edit else _listing_view)):
        if not _has_standalone_listing_access(user, need_edit=need_edit):
            if not check_section_access(user, "product_errors", need_sub_view="can_sub_view_product_errors_listing"):
                raise HTTPException(status_code=403, detail="Product Errors Listing access required")
            enforce_dashboard_feature(user, "product_errors", key)
        return user
    return checker


router = APIRouter(prefix="/api/listing", tags=["listing"], dependencies=[Depends(_listing_view)])

DB = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data.db")
APP_DB = os.path.join(os.path.dirname(os.path.dirname(__file__)), "app.db")

from services.vendor_audit_sync import sync_vendor_audit_data
import threading

STORES = ["tdo", "wdo", "kos", "im"]
STORE_LABELS = {"tdo": "TDO", "wdo": "WDO", "kos": "KOS", "im": "IM"}


def get_db():
    conn = sqlite3.connect(DB)
    conn.row_factory = sqlite3.Row
    return conn


def _attach_app_db(conn: sqlite3.Connection) -> bool:
    if not os.path.exists(APP_DB):
        return False
    try:
        conn.execute("ATTACH DATABASE ? AS appdb", (APP_DB,))
        return True
    except Exception:
        return False


# ─── Overview ────────────────────────────────────────────────

def _normalize_image_url(value: str) -> str:
    value = str(value or "").strip()
    if value.startswith("//"):
        return f"https:{value}"
    return value


def _fetch_shopify_product_image(product_id: str) -> str:
    try:
        images = get_product_images("tdo", product_id)
    except Exception as exc:
        print(f"[Listing] Shopify image lookup failed for product {product_id}: {exc}")
        return ""
    if not images:
        return ""
    return _normalize_image_url(images[0].get("src") or images[0].get("url") or "")


def _attach_today_listing_images(rows: list[dict]) -> None:
    product_ids: dict[str, str] = {}
    for row in rows:
        if row.get("image_url"):
            continue
        product_id = extract_product_id(row.get("Shopify Admin Link") or row.get("Listing Link") or "")
        if not product_id:
            continue
        cache_key = f"listing-product-image:{product_id}"
        product_ids[cache_key] = product_id
        row["_image_cache_key"] = cache_key

    cached = _read_image_cache(list(product_ids.keys()))
    for row in rows:
        cache_key = row.get("_image_cache_key")
        if cache_key and cached.get(cache_key):
            row["image_url"] = cached[cache_key]

    missing = {
        cache_key: product_id
        for cache_key, product_id in product_ids.items()
        if cache_key not in cached
    }
    fetched: dict[str, str] = {}
    if missing:
        with ThreadPoolExecutor(max_workers=6) as executor:
            futures = {
                executor.submit(_fetch_shopify_product_image, product_id): cache_key
                for cache_key, product_id in missing.items()
            }
            for future in as_completed(futures):
                cache_key = futures[future]
                image_url = future.result()
                if image_url:
                    fetched[cache_key] = image_url
        _write_image_cache(fetched)

    for row in rows:
        cache_key = row.pop("_image_cache_key", "")
        if cache_key and fetched.get(cache_key):
            row["image_url"] = fetched[cache_key]


@router.get("/overview")
def listing_overview(
    refresh: bool = Query(False),
    user: dict = Depends(_require_listing_feature("can_feature_pe_listing_overview")),
):
    if refresh and not _has_standalone_listing_access(user):
        enforce_dashboard_feature(user, "product_errors", "can_feature_pe_listing_refresh")
    def clean_cell(value) -> str:
        return str(value or "").strip()

    def table_from_rows(raw_rows: list[list[str]]) -> dict:
        rows = [[clean_cell(cell) for cell in row] for row in raw_rows]
        rows = [row for row in rows if any(row)]
        if not rows:
            return {"headers": [], "rows": []}
        headers = rows[0]
        out_rows = []
        for row in rows[1:]:
            out_rows.append({header: row[idx] if idx < len(row) else "" for idx, header in enumerate(headers)})
        return {"headers": headers, "rows": out_rows}

    spreadsheet_id = settings.LISTING_OVERVIEW_SHEET_ID
    today_tab = settings.LISTING_OVERVIEW_TODAY_TAB
    mtd_tab = settings.LISTING_OVERVIEW_MTD_TAB
    today_table = table_from_rows(read_sheet_cached(
        spreadsheet_id, f"'{today_tab}'!A1:Z1000", force_refresh=refresh,
    ))
    mtd_table = table_from_rows(read_sheet_cached(
        spreadsheet_id, f"'{mtd_tab}'!A1:Z400", force_refresh=refresh,
    ))

    today_rows = today_table["rows"]
    mtd_rows = mtd_table["rows"]
    mtd_total = 0
    business_days = 0
    vendor_counts: dict[str, int] = {}
    for row in mtd_rows:
        try:
            mtd_total += int(str(row.get("New Styles") or "0").replace(",", ""))
        except ValueError:
            pass
        if str(row.get("Weekday?") or "").lower() == "business day":
            business_days += 1
        vendors = row.get("Vendors Added") or ""
        for part in vendors.split("|"):
            if ":" not in part:
                continue
            vendor, count = part.rsplit(":", 1)
            vendor = vendor.strip()
            try:
                vendor_counts[vendor] = vendor_counts.get(vendor, 0) + int(count.strip())
            except ValueError:
                continue

    active_today = sum(1 for row in today_rows if str(row.get("Status") or "").lower() == "active")
    top_vendors = [
        {"vendor": vendor, "count": count}
        for vendor, count in sorted(vendor_counts.items(), key=lambda item: item[1], reverse=True)[:10]
    ]

    # ── Enrich today's rows with product images ────────────────
    style_key = next((h for h in today_table.get("headers", []) if h.lower().replace(" ", "").replace("#", "").replace(".", "") in ("style", "styleno", "stylenumber", "style#")), None)
    if style_key:
        style_set = set()
        for row in today_rows:
            val = (row.get(style_key) or "").strip()
            if val:
                style_set.add(val)
        if style_set:
            img_map: dict[str, str] = {}
            # Try data.db dashboard
            if os.path.exists(DB):
                try:
                    conn = sqlite3.connect(DB)
                    ph = ",".join("?" for _ in style_set)
                    for style, url in conn.execute(f"SELECT style, image_url FROM dashboard WHERE style IN ({ph})", list(style_set)).fetchall():
                        if url and style not in img_map:
                            img_map[style] = url
                    conn.close()
                except Exception:
                    pass
            # Fallback to app.db product_images
            missing = style_set - set(img_map.keys())
            if missing and os.path.exists(APP_DB):
                try:
                    conn = sqlite3.connect(APP_DB)
                    ph = ",".join("?" for _ in missing)
                    for style, src in conn.execute(
                        "SELECT DISTINCT pv.style_number, pi.src FROM product_variants pv JOIN product_images pi ON pi.product_id = pv.product_id AND pi.store_name = pv.store_name WHERE pv.style_number IN ({0}) AND pi.src IS NOT NULL AND pi.src != '' ORDER BY pi.position".format(ph),
                        list(missing)
                    ).fetchall():
                        if src and style not in img_map:
                            img_map[style] = src
                    conn.close()
                except Exception:
                    pass
            # Attach to rows
            if "image_url" not in today_table["headers"]:
                today_table["headers"].append("image_url")
            for row in today_rows:
                val = (row.get(style_key) or "").strip()
                if val in img_map:
                    row["image_url"] = img_map[val]

    for row in today_rows:
        row["live_url"] = row.get("Website Link") or ""
    attach_content_row_images(today_rows, lambda value: value or "")
    _attach_today_listing_images(today_rows)
    if "image_url" not in today_table["headers"]:
        today_table["headers"].append("image_url")

    return {
        "source": "google_sheet",
        "spreadsheet_id": spreadsheet_id,
        "source_url": f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit?gid=0#gid=0",
        "fetched_at": datetime.now(timezone.utc).isoformat(),
        "today": {
            "title": today_tab,
            **today_table,
        },
        "mtd": {
            "title": mtd_tab,
            **mtd_table,
        },
        "metrics": {
            "today_listings": len(today_rows),
            "today_active": active_today,
            "mtd_new_styles": mtd_total,
            "business_days": business_days,
            "vendor_count": len(vendor_counts),
        },
        "top_vendors": top_vendors,
    }


# ─── Vendor Sync (with time filter) ─────────────────────────

@router.get("/vendor-sync")
async def vendor_sync(days: int = Query(default=1, ge=1, le=365)):
    return _vendor_sync_payload(days)


def _vendor_sync_payload(days: int, date_from: date | None = None, date_to: date | None = None):
    """
    Vendor breakdown. Explicit dates or `days` define the listing and new-inventory reporting period.
    """
    conn = get_db()
    cur = conn.cursor()
    has_app_db = _attach_app_db(conn)

    # ── Fetch tags per vendor from vendor_audit_data (app.db) ──
    vendor_tags_map: dict[str, list[str]] = {}
    has_vad = False
    if has_app_db:
        try:
            vad_check = conn.execute(
                "SELECT 1 FROM appdb.sqlite_master WHERE type='table' AND name='vendor_audit_data'"
            ).fetchone()
            if vad_check:
                has_vad = True
                tag_rows = conn.execute(
                    "SELECT vendor, GROUP_CONCAT(DISTINCT tags) as all_tags FROM appdb.vendor_audit_data WHERE vendor IS NOT NULL AND tags IS NOT NULL AND TRIM(tags) != '' GROUP BY vendor"
                ).fetchall()
                for tr in tag_rows:
                    raw = tr[1] or ""
                    unique_tags = sorted(set(t.strip() for t in raw.replace(', ', ',').split(',') if t.strip()))
                    if unique_tags:
                        vendor_tags_map[tr[0]] = unique_tags
        except Exception:
            pass

    cutoff = date_from.isoformat() if date_from else (datetime.now() - timedelta(days=days - 1)).strftime("%Y-%m-%d")
    freshness = vendor_freshness(conn)
    product_columns = {row[1] for row in conn.execute("PRAGMA table_info(products)")}
    listed_at = (
        "COALESCE(NULLIF(shopify_published_at, ''), shopify_created_at)"
        if "shopify_published_at" in product_columns else "shopify_created_at"
    )
    period_condition = f"DATE({listed_at}) >= ?"
    period_params = [cutoff]
    if date_to:
        period_condition += f" AND DATE({listed_at}) <= ?"
        period_params.append(date_to.isoformat())

    rows = cur.execute(f"""
        WITH shopify AS (
            SELECT
                LOWER(TRIM(vendor)) AS vendor_key,
                MIN(TRIM(vendor)) AS vendor,
                COUNT(*) AS total_styles,
                COALESCE(SUM(total_inventory), 0) AS total_inventory,
                SUM(CASE WHEN {period_condition} THEN 1 ELSE 0 END) AS new_in_period,
                SUM(CASE WHEN {period_condition} THEN COALESCE(total_inventory, 0) ELSE 0 END) AS inventory_added_in_period,
                MAX(DATE({listed_at})) AS last_listing_date
            FROM products
            WHERE UPPER(TRIM(COALESCE(store_name, ''))) = 'TDO'
              AND LOWER(TRIM(COALESCE(status, ''))) = 'active'
              AND TRIM(COALESCE(vendor, '')) != ''
            GROUP BY LOWER(TRIM(vendor))
        ), store_counts AS (
            SELECT
                LOWER(TRIM(vendor)) AS vendor_key,
                SUM(CASE WHEN tdo_product_id IS NOT NULL AND tdo_product_id != '' THEN 1 ELSE 0 END) AS tdo_count,
                SUM(CASE WHEN wdo_product_id IS NOT NULL AND wdo_product_id != '' THEN 1 ELSE 0 END) AS wdo_count,
                SUM(CASE WHEN kos_product_id IS NOT NULL AND kos_product_id != '' THEN 1 ELSE 0 END) AS kos_count,
                SUM(CASE WHEN im_product_id IS NOT NULL AND im_product_id != '' THEN 1 ELSE 0 END) AS im_count
            FROM dashboard
            WHERE TRIM(COALESCE(vendor, '')) != ''
            GROUP BY LOWER(TRIM(vendor))
        )
        SELECT
            shopify.vendor,
            shopify.total_styles,
            shopify.total_inventory,
            shopify.new_in_period,
            shopify.inventory_added_in_period,
            shopify.last_listing_date,
            COALESCE(store_counts.tdo_count, 0),
            COALESCE(store_counts.wdo_count, 0),
            COALESCE(store_counts.kos_count, 0),
            COALESCE(store_counts.im_count, 0)
        FROM shopify
        LEFT JOIN store_counts ON store_counts.vendor_key = shopify.vendor_key
        ORDER BY shopify.total_styles DESC
    """, (*period_params, *period_params)).fetchall()
    conn.close()

    today_str = datetime.now().strftime("%Y-%m-%d")
    vendors = []
    for r in rows:
        dates = freshness.get(str(r[0]).strip().casefold(), {})
        last_listing_date = dates.get("last_listing_date")
        last_inventory_updated = dates.get("last_inventory_updated")

        vendors.append({
            "vendor": r[0],
            "total_styles": r[1],
            "total_inventory": r[2],
            "new_in_period": r[3],
            "inventory_added_in_period": r[4],
            "last_listing_date": last_listing_date,
            "days_since_listing": days_since(last_listing_date),
            "last_inventory_updated": last_inventory_updated,
            "days_since_inventory_update": days_since(last_inventory_updated),
            "store_counts": {
                "tdo": r[6], "wdo": r[7], "kos": r[8], "im": r[9]
            },
        })

    payload = {"vendors": vendors, "today": today_str, "tag_map": vendor_tags_map}
    if date_from and date_to:
        payload["date_range"] = {"start": date_from.isoformat(), "end": date_to.isoformat()}
    return payload


@router.get("/vendor-sync/product-errors")
async def product_errors_vendor_sync(
    days: int = Query(default=7, ge=1, le=365), refresh: bool = False,
    date_from: date | None = None, date_to: date | None = None,
):
    from services.product_errors_snapshots import snapshots
    from services.inventory_read_cache import read_cache

    if (date_from is None) != (date_to is None) or (date_from and date_to and date_from > date_to):
        raise HTTPException(status_code=422, detail="Provide a valid start and end date")

    def source_revision():
        # Reuse commit observers and existing inventory-version counters; no source writes.
        conn = None
        try:
            conn = sqlite3.connect(Path(APP_DB).resolve().as_uri() + "?mode=ro", uri=True, timeout=1)
            version = read_cache.revision(conn, dependencies=(DB,), tables=("shopify_inventory_levels",))
            return [datetime.now().strftime("%Y-%m-%d"), version]
        except (OSError, sqlite3.Error):
            return [datetime.now().strftime("%Y-%m-%d"), None]
        finally:
            if conn is not None:
                conn.close()

    revision = await asyncio.to_thread(source_revision)
    # Without version counters, retain a short TTL instead of assuming unchanged data.
    ttl = 600 if revision[1] is not None else 60
    period_key = f"{date_from}:{date_to}" if date_from else str(days)
    key = f"vendor-metrics:v1:{DB}:{APP_DB}:{period_key}"
    return await snapshots.read(key, lambda: _vendor_sync_payload(days, date_from, date_to), ttl=ttl, revision=revision, wait=refresh)


class ChatRequest(BaseModel):
    message: str
    vendor: Optional[str] = None


@router.post("/competitor/chat", dependencies=[Depends(_listing_edit)])
async def competitor_chat(req: ChatRequest):
    api_key = os.getenv("OPENAI_API_KEY")
    if not api_key:
        raise HTTPException(status_code=500, detail="OPENAI_API_KEY not set")

    # Build vendor context
    vendor_context = ""
    if req.vendor:
        conn = get_db()
        cur = conn.cursor()
        styles = cur.execute(
            "SELECT style, total_inventory FROM dashboard WHERE LOWER(vendor) = LOWER(?) ORDER BY style",
            (req.vendor,)
        ).fetchall()
        conn.close()
        if styles:
            style_list = ", ".join(f"{s[0]} (inv:{s[1]})" for s in styles[:200])
            vendor_context = f"\n\nOur current {req.vendor} inventory ({len(styles)} styles): {style_list}"

    system_msg = (
        "You are a competitor analysis assistant for a multi-store Shopify fashion business "
        "(stores: TDO, WDO, KOS, IM). Help analyze competitor offerings, pricing gaps, "
        "and missing styles. Be concise and actionable."
        f"{vendor_context}"
    )

    async with httpx.AsyncClient(timeout=30) as client:
        resp = await client.post(
            "https://api.openai.com/v1/chat/completions",
            headers={"Authorization": f"Bearer {api_key}"},
            json={
                "model": "gpt-4o-mini",
                "messages": [
                    {"role": "system", "content": system_msg},
                    {"role": "user", "content": req.message},
                ],
                "temperature": 0.7,
                "max_tokens": 1000,
            },
        )
        resp.raise_for_status()
        data = resp.json()

    return {"reply": data["choices"][0]["message"]["content"]}


# ─── Competitor Scrape ───────────────────────────────────────

class ScrapeRequest(BaseModel):
    vendor: str


def _vendor_slugs(vendor: str) -> list[str]:
    """Generate possible Shopify collection slugs for a vendor name."""
    v = vendor.strip()
    slugs = []
    # "La Devine" → "la-devine", "ladivine", "la-divine"
    slugs.append(v.lower().replace(" ", "-"))          # la-devine
    slugs.append(v.lower().replace(" ", ""))            # ladivine
    # Also try without special chars
    clean = re.sub(r'[^a-z0-9\s]', '', v.lower())
    slugs.append(clean.replace(" ", "-"))
    slugs.append(clean.replace(" ", ""))
    # Deduplicate while preserving order
    seen = set()
    return [s for s in slugs if s and s not in seen and not seen.add(s)]


@router.post("/competitor/scrape", dependencies=[Depends(_listing_edit)])
async def competitor_scrape(req: ScrapeRequest):
    """
    Find styles on newyorkdress.com that we don't carry.
    Uses Shopify's public JSON API (no HTML scraping needed).
    """
    # ── 1. Get our styles for this vendor ────────────────────
    conn = get_db()
    cur = conn.cursor()

    our_styles_raw = cur.execute(
        "SELECT style FROM dashboard WHERE LOWER(vendor) = LOWER(?)",
        (req.vendor,)
    ).fetchall()
    conn.close()

    our_styles = set()
    our_style_numbers = set()
    for row in our_styles_raw:
        if row[0]:
            style = str(row[0]).strip()
            our_styles.add(style.lower())
            # Extract all numeric portions for fuzzy matching
            for num in re.findall(r'\d{2,}', style):
                our_style_numbers.add(num)

    # ── 2. Fetch from newyorkdress.com Shopify JSON API ──────
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                       "AppleWebKit/537.36 (KHTML, like Gecko) "
                       "Chrome/120.0.0.0 Safari/537.36",
        "Accept": "application/json",
    }

    all_products = []
    error = None
    matched_slug = None

    try:
        async with httpx.AsyncClient(timeout=30, follow_redirects=True) as client:
            # Try each possible slug until one works
            for slug in _vendor_slugs(req.vendor):
                page = 1
                slug_products = []
                while True:
                    url = (
                        f"https://www.newyorkdress.com/collections/{slug}"
                        f"/products.json?limit=250&page={page}"
                    )
                    resp = await client.get(url, headers=headers)
                    if resp.status_code != 200:
                        break
                    try:
                        data = resp.json()
                    except Exception:
                        break
                    products = data.get("products", [])
                    if not products:
                        break
                    slug_products.extend(products)
                    page += 1
                    if page > 10:  # Safety cap
                        break

                if slug_products:
                    all_products = slug_products
                    matched_slug = slug
                    break

            # Fallback: try search suggest API
            if not all_products:
                search_q = req.vendor.replace(" ", "+")
                url = (
                    f"https://www.newyorkdress.com/search/suggest.json"
                    f"?q={search_q}&resources[type]=product&resources[limit]=10"
                )
                resp = await client.get(url, headers=headers)
                if resp.status_code == 200:
                    data = resp.json()
                    suggest_products = (
                        data.get("resources", {})
                        .get("results", {})
                        .get("products", [])
                    )
                    if suggest_products:
                        # Search suggest has a simpler schema
                        for sp in suggest_products:
                            all_products.append({
                                "title": sp.get("title", ""),
                                "handle": sp.get("handle", ""),
                                "images": [{"src": sp["image"]}] if sp.get("image") else [],
                                "vendor": sp.get("vendor", req.vendor),
                            })

    except Exception as e:
        error = str(e)

    # ── 3. Compare and find missing ──────────────────────────
    missing = []
    on_site = []

    for p in all_products:
        title = p.get("title", "")
        handle = p.get("handle", "")
        images = p.get("images", [])
        image_url = images[0]["src"] if images else ""
        if image_url and not image_url.startswith("http"):
            image_url = f"https:{image_url}"

        # Extract style number from title (e.g. "Ladivine CD727 Dress" → "CD727")
        style_parts = re.findall(r'[A-Z]*\d{2,}[A-Z]*', title, re.IGNORECASE)
        style_number = style_parts[0] if style_parts else ""

        # Check if we have this style
        found = False
        if style_number:
            # Check full style code
            if style_number.lower() in our_styles:
                found = True
            # Check just the numeric portion
            nums = re.findall(r'\d{2,}', style_number)
            for n in nums:
                if n in our_style_numbers:
                    found = True
                    break
        if not found and handle:
            # Check handle against our styles
            for s in our_styles:
                if s in handle or handle in s:
                    found = True
                    break

        entry = {
            "title": title,
            "link": f"https://www.newyorkdress.com/products/{handle}",
            "image": image_url,
            "style_number": style_number,
            "on_our_site": found,
        }

        if found:
            on_site.append(entry)
        else:
            missing.append(entry)

    return {
        "vendor": req.vendor,
        "our_style_count": len(our_styles_raw),
        "competitor_total": len(all_products),
        "missing_styles": missing[:100],
        "missing_count": len(missing),
        "matched_count": len(on_site),
        "collection_slug": matched_slug,
        "error": error,
    }


# ─── Competitor Price Sync ───────────────────────────────────

@router.post("/competitor-prices/sync")
async def sync_competitor_prices(
    user: dict = Depends(_listing_edit),
):
    """
    Scrape newyorkdress.com for all vendors in our catalog and populate
    competitor_prices table with price comparisons.
    Returns immediately — runs in background.
    """
    import asyncio, threading

    def _run():
        try:
            from database import get_db as _get_db
            # Get top vendors from vendor_audit_data
            with _get_db() as conn:
                vendors = conn.execute("""
                    SELECT vendor, SUM(units_sold_30d) sold
                    FROM vendor_audit_data
                    WHERE vendor IS NOT NULL AND vendor != ''
                    GROUP BY vendor
                    ORDER BY sold DESC
                    LIMIT 30
                """).fetchall()

            print(f"[CompetitorSync] Syncing prices for {len(vendors)} vendors")
            synced = 0

            for v_row in vendors:
                vendor = v_row["vendor"]
                slugs = _vendor_slugs(vendor)
                competitor_url = None
                all_products = []

                # Try each slug to find the vendor on newyorkdress.com
                for slug in slugs[:3]:
                    try:
                        url = f"https://www.newyorkdress.com/collections/{slug}/products.json?limit=250"
                        r = __import__("httpx").get(url, timeout=15, follow_redirects=True)
                        if r.status_code == 200:
                            data = r.json()
                            if data.get("products"):
                                all_products = data["products"]
                                competitor_url = f"https://www.newyorkdress.com/collections/{slug}"
                                break
                    except Exception:
                        continue

                if not all_products:
                    continue

                # For each competitor product, check if we carry it and compare price
                import re as _re
                with _get_db() as conn:
                    our_products = {
                        r["style"]: float(r["price"] or 0)
                        for r in conn.execute(
                            "SELECT style, price FROM vendor_audit_data WHERE vendor = ? AND price > 0",
                            (vendor,)
                        ).fetchall()
                    }

                rows_to_insert = []
                for p in all_products:
                    title = p.get("title", "")
                    handle = p.get("handle", "")
                    variants = p.get("variants", [])
                    if not variants:
                        continue
                    comp_price = float(variants[0].get("price", 0) or 0)
                    if comp_price == 0:
                        continue

                    # Try to match our style
                    style_parts = _re.findall(r'[A-Z]*\d{2,}[A-Z]*', title, _re.I)
                    our_price = None
                    matched_style = None
                    for sp in style_parts:
                        if sp.upper() in our_products:
                            our_price = our_products[sp.upper()]
                            matched_style = sp.upper()
                            break

                    if matched_style and our_price:
                        diff_pct = round((comp_price - our_price) / our_price * 100, 1)
                        rows_to_insert.append((
                            matched_style,
                            comp_price,
                            f"{competitor_url}/products/{handle}",
                            title[:200],
                            "found",
                            diff_pct,
                        ))

                if rows_to_insert:
                    with _get_db() as conn:
                        conn.executemany("""
                            INSERT OR REPLACE INTO competitor_prices
                                (style_number, competitor_price, competitor_url,
                                 competitor_title, status, last_scraped_at)
                            VALUES (?, ?, ?, ?, ?, datetime('now'))
                        """, [(r[0], r[1], r[2], r[3], r[4]) for r in rows_to_insert])
                        # Also update vendor_audit_data with competitor price and diff
                        for row in rows_to_insert:
                            conn.execute("""
                                UPDATE vendor_audit_data
                                SET competitor_price = ?,
                                    competitor_price_diff_pct = ?
                                WHERE style = ?
                            """, (row[1], row[5], row[0]))
                        conn.commit()
                    synced += len(rows_to_insert)
                    print(f"[CompetitorSync] {vendor}: {len(rows_to_insert)} prices matched")

            print(f"[CompetitorSync] Done — {synced} total price matches")
        except Exception as e:
            import traceback; traceback.print_exc()
            print(f"[CompetitorSync] Failed: {e}")

    threading.Thread(target=_run, daemon=True).start()
    return {"queued": True, "message": "Competitor price sync started in background"}


# ─── Vendor Audit Sync ───────────────────────────────────────

@router.post("/vendor-audit-sync", dependencies=[Depends(_require_listing_feature("can_feature_pe_listing_sync", need_edit=True))])
def run_vendor_audit_sync(
    force: bool = Query(default=False),
    days: int = Query(default=None),
    background_tasks: BackgroundTasks = BackgroundTasks(),
):
    """Trigger Shopify vendor audit sync in background. force=true clears table first."""
    try:
        from database import get_db as _get_db
        if force:
            with _get_db() as conn:
                conn.execute("DELETE FROM vendor_audit_data")
                conn.commit()
        background_tasks.add_task(sync_vendor_audit_data, None if force else days)
        msg = "Full re-sync started (15-30 min)." if force else "Incremental sync started."
        return {"message": msg}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/vendor-audit-sync/stream")
async def stream_vendor_audit_sync(
    force: bool = Query(default=False),
    token: str = Query(default=""),
    user: dict = Depends(_require_listing_feature("can_feature_pe_listing_sync", need_edit=True)),
):
    """SSE stream: live progress of vendor sync + post-sync enrichment."""
    import queue as _queue, threading

    q: _queue.Queue = _queue.Queue()

    def _emit(step: str, pct: int, done: bool = False, result: dict = None, count: int = 0):
        payload = {"step": step, "pct": pct, "done": done, "count": count}
        if result:
            payload["result"] = result
        q.put(payload)

    def _run():
        try:
            from database import get_db as _get_db
            if force:
                with _get_db() as conn:
                    conn.execute("DELETE FROM vendor_audit_data")
                    conn.commit()

            def _sync_cb(step: str, pct: int, count: int = 0):
                _emit(step, int(pct * 0.65), count=count)

            count = sync_vendor_audit_data(days=None, progress_cb=_sync_cb)
            _emit(f"Shopify sync complete — {count:,} products", 65)

            from services.post_sync_enrichment import run_post_sync_enrichment

            def _enrich_cb(step: str, pct: int):
                _emit(step, 65 + int(pct * 0.35))

            result = run_post_sync_enrichment(progress_cb=_enrich_cb)
            _emit("All done!", 100, done=True, result=result)
        except Exception as e:
            import traceback; traceback.print_exc()
            _emit(f"Error: {e}", 0, done=True, result={"error": str(e)})

    threading.Thread(target=_run, daemon=True).start()

    async def _generator():
        yield "retry: 3000\n\n"
        while True:
            try:
                payload = q.get(timeout=0.5)
                yield f"data: {json.dumps(payload)}\n\n"
                if payload.get("done"):
                    break
            except Exception:
                yield ": heartbeat\n\n"
                await asyncio.sleep(1)

    return StreamingResponse(
        _generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/sync-status")
def get_sync_status():
    """Current sync state + progress."""
    from services.vendor_audit_sync import is_sync_in_progress, get_sync_progress
    return {"is_syncing": is_sync_in_progress(), "progress": get_sync_progress()}
