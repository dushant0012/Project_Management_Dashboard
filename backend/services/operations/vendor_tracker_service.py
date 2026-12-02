from __future__ import annotations

import csv
import io
import sqlite3
from datetime import datetime, timezone
from typing import Any

import requests

from config import settings
from services.sheets import (
    add_sheet_tab,
    batch_update,
    get_sheet_id_by_title,
    get_sheet_title_by_gid,
    read_sheet,
    write_sheet,
)

try:
    from redis_cache import cache_get, cache_set
except Exception:  # pragma: no cover - Redis is optional in local tools
    cache_get = cache_set = None


SPREADSHEET_ID = settings.VENDOR_TRACKER_SHEET_ID
GID = settings.VENDOR_TRACKER_SHEET_GID
TAB_NAME = settings.VENDOR_TRACKER_SHEET_TAB
CACHE_KEY = "vendor_tracker_v1"
COVERAGE_CACHE_KEY = "vendor_coverage_tracker_v1"
CACHE_TTL = 900
MEANINGFUL_INVENTORY_UNITS = 10
MEANINGFUL_INVENTORY_SKUS = 3

EXPECTED_HEADERS = (
    "Vendor",
    "Active Products",
    "Total Available Inventory",
    "Last New Listing Added",
    "Days Since New Listing",
    "Last Listing Updated",
    "Days Since Listing Update",
    "Last Large Inventory Movement",
    "Days Since Movement",
    "Inventory Change",
    "Notes",
)


def _clean(value: Any) -> str:
    return str(value or "").strip()


def _parse_int(value: Any) -> int | None:
    text = _clean(value).replace(",", "")
    if not text:
        return None
    try:
        return int(float(text))
    except (TypeError, ValueError):
        return None


import time

_in_memory_cache: dict[str, Any] = {}
_in_memory_cache_expires_at: float = 0.0


def _health(days: int | None) -> str:
    if days is None:
        return "unknown"
    if days <= 3:
        return "current"
    if days <= 6:
        return "attention"
    return "critical"


def days_since(value: str | None) -> int | None:
    if not value:
        return None
    try:
        parsed = datetime.strptime(value[:10], "%Y-%m-%d").date()
        return max(0, (datetime.now(timezone.utc).date() - parsed).days)
    except (TypeError, ValueError):
        return None


def vendor_freshness(conn: sqlite3.Connection) -> dict[str, dict[str, str | None]]:
    """Return Shopify listing and inventory-level dates by normalized vendor."""
    freshness: dict[str, dict[str, str | None]] = {}

    has_products = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='products'"
    ).fetchone()
    if has_products:
        columns = {row[1] for row in conn.execute("PRAGMA table_info(products)")}
        listed_at = (
            "COALESCE(NULLIF(shopify_published_at, ''), shopify_created_at)"
            if "shopify_published_at" in columns else "shopify_created_at"
        )
        for vendor_key, last_listing_date in conn.execute(f"""
            SELECT LOWER(TRIM(vendor)), MAX(DATE({listed_at}))
              FROM products
             WHERE UPPER(TRIM(COALESCE(store_name, ''))) = 'TDO'
               AND LOWER(TRIM(COALESCE(status, ''))) = 'active'
               AND TRIM(COALESCE(vendor, '')) != ''
               AND DATE({listed_at}) IS NOT NULL
             GROUP BY LOWER(TRIM(vendor))
        """):
            freshness.setdefault(vendor_key, {
                "last_listing_date": None,
                "last_inventory_updated": None,
            })["last_listing_date"] = last_listing_date

    try:
        has_inventory_levels = conn.execute(
            "SELECT 1 FROM appdb.sqlite_master "
            "WHERE type='table' AND name='shopify_inventory_levels'"
        ).fetchone()
    except sqlite3.OperationalError:
        has_inventory_levels = None

    if has_products and has_inventory_levels:
        for vendor_key, last_inventory_updated in conn.execute("""
            SELECT LOWER(TRIM(products.vendor)),
                   MAX(strftime('%Y-%m-%dT%H:%M:%SZ', levels.shopify_updated_at))
              FROM products
              JOIN appdb.shopify_inventory_levels AS levels
                ON levels.store_name = products.store_name
               AND levels.product_id = CAST(products.product_id AS TEXT)
             WHERE products.store_name = 'TDO'
               AND LOWER(TRIM(COALESCE(products.status, ''))) = 'active'
               AND TRIM(COALESCE(products.vendor, '')) != ''
               AND levels.shopify_updated_at IS NOT NULL
             GROUP BY LOWER(TRIM(products.vendor))
        """):
            freshness.setdefault(vendor_key, {
                "last_listing_date": None,
                "last_inventory_updated": None,
            })["last_inventory_updated"] = last_inventory_updated

    return freshness


def _normalize_table(raw_rows: list[list[Any]]) -> tuple[list[str], list[list[Any]]]:
    rows = [list(row) for row in raw_rows if any(_clean(cell) for cell in row)]
    if not rows:
        return [], []
    headers = [_clean(cell) for cell in rows[0]]
    return headers, rows[1:]


def _tracker_tab() -> tuple[str, int]:
    gid = get_sheet_id_by_title(SPREADSHEET_ID, TAB_NAME)
    if gid is not None:
        return TAB_NAME, gid
    title = get_sheet_title_by_gid(SPREADSHEET_ID, GID)
    if title:
        return title, GID
    raise RuntimeError(f"Could not resolve Vendor Tracker tab '{TAB_NAME}' or gid={GID}")


def _fetch_with_sheets_api(title: str) -> tuple[list[str], list[list[Any]]]:
    return _normalize_table(read_sheet(SPREADSHEET_ID, f"'{title}'!A:K"))


def _fetch_with_csv(gid: int) -> tuple[list[str], list[list[Any]]]:
    url = f"https://docs.google.com/spreadsheets/d/{SPREADSHEET_ID}/export?format=csv&gid={gid}"
    response = requests.get(url, timeout=15)
    response.raise_for_status()
    return _normalize_table(list(csv.reader(io.StringIO(response.text))))


def _fetch_table() -> tuple[list[str], list[list[Any]], str, str, int]:
    title, gid = _tracker_tab()
    # Try CSV export first (2-3x faster and avoids Google OAuth round-trips)
    try:
        headers, rows = _fetch_with_csv(gid)
        return headers, rows, "Google Sheets CSV export", title, gid
    except Exception as csv_error:
        print(f"[VendorTracker] CSV export failed, falling back to Sheets API: {csv_error}")
        try:
            headers, rows = _fetch_with_sheets_api(title)
            return headers, rows, "Google Sheets API", title, gid
        except Exception as sheets_error:
            raise RuntimeError(
                "Vendor Tracker fetch failed. "
                f"CSV export error: {csv_error}. Google Sheets API error: {sheets_error}"
            ) from sheets_error


def _fetch_vendor_coverage_table() -> tuple[list[str], list[list[Any]], str, str, int]:
    """Read the coverage reference, using Sheet2 only when Sheet1 has no rows."""
    spreadsheet_id = settings.VENDOR_COVERAGE_TRACKER_SHEET_ID
    tab = settings.VENDOR_COVERAGE_TRACKER_SHEET_TAB
    gid = settings.VENDOR_COVERAGE_TRACKER_SHEET_GID
    url = f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/export?format=csv&gid={gid}"
    try:
        response = requests.get(url, timeout=15)
        response.raise_for_status()
        headers, rows = _normalize_table(list(csv.reader(io.StringIO(response.text))))
        if "vendor" not in {header.casefold() for header in headers}:
            raise ValueError("CSV export did not return the configured tracker tab")
        if tab.casefold() == "sheet1" and not rows:
            raise ValueError("Configured Sheet1 returned no data rows")
        return headers, rows, "Google Sheets CSV export", tab, gid
    except Exception as csv_error:
        try:
            headers, rows = _normalize_table(read_sheet(spreadsheet_id, f"'{tab}'!A:K"))
            if tab.casefold() == "sheet1" and not rows:
                fallback_tab = "Sheet2"
                headers, rows = _normalize_table(read_sheet(spreadsheet_id, f"'{fallback_tab}'!A:K"))
                if rows:
                    fallback_gid = get_sheet_id_by_title(spreadsheet_id, fallback_tab)
                    return headers, rows, "Google Sheets API", fallback_tab, fallback_gid if fallback_gid is not None else gid
            return headers, rows, "Google Sheets API", tab, gid
        except Exception as sheets_error:
            raise RuntimeError(
                f"Vendor Coverage tracker fetch failed for tab '{tab}' (gid={gid}). "
                f"CSV export error: {csv_error}. Google Sheets API error: {sheets_error}"
            ) from sheets_error


COLUMN_ALIASES: dict[str, list[str]] = {
    "Vendor": ["vendor", "designer", "vendor name"],
    "Active Products": ["active products", "active_products", "products"],
    "Total Available Inventory": ["total available inventory", "available inventory", "total inv", "inventory"],
    "Last New Listing Added": ["last new listing added", "last new listing created", "last new listing", "new listing date"],
    "Days Since New Listing": ["days since new listing", "days since new listing added", "days since new listing created"],
    "Last Listing Updated": ["last listing updated", "last listing update"],
    "Days Since Listing Update": ["days since listing update", "days since last listing update"],
    "Last Large Inventory Movement": ["last large inventory movement", "last inventory update", "last inventory movement"],
    "Days Since Movement": ["days since movement", "days since last inventory update", "days since inventory movement"],
    "Inventory Change": ["inventory change", "inventory_change"],
    "Notes": ["notes", "note"],
}


def _parse_rows(headers: list[str], raw_rows: list[list[Any]]) -> list[dict[str, Any]]:
    # A newly created or intentionally cleared tracker has no header row yet.
    if not headers and not raw_rows:
        return []

    headers_lower = [h.strip().lower() for h in headers]
    indexes: dict[str, int] = {}
    missing: list[str] = []

    for canonical, aliases in COLUMN_ALIASES.items():
        found_idx = None
        for candidate in [canonical] + aliases:
            cand_lower = candidate.strip().lower()
            if cand_lower in headers_lower:
                found_idx = headers_lower.index(cand_lower)
                break
        if found_idx is not None:
            indexes[canonical] = found_idx
        else:
            missing.append(canonical)

    if missing:
        raise RuntimeError(f"Vendor Tracker is missing required columns: {', '.join(missing)}")

    def cell(row: list[Any], header: str) -> str:
        index = indexes.get(header)
        if index is None or index >= len(row):
            return ""
        return _clean(row[index])

    parsed: list[dict[str, Any]] = []
    for sheet_row, row in enumerate(raw_rows, start=2):
        vendor = cell(row, "Vendor")
        if not vendor:
            continue
        days_since_new_listing = _parse_int(cell(row, "Days Since New Listing"))
        last_new_date_str = cell(row, "Last New Listing Added")
        if days_since_new_listing is None and last_new_date_str:
            try:
                date_part = last_new_date_str.split()[0]
                dt = datetime.strptime(date_part, "%Y-%m-%d").date()
                today = datetime.now(timezone.utc).date()
                days_since_new_listing = max(0, (today - dt).days)
            except Exception:
                pass

        days_since_update = _parse_int(cell(row, "Days Since Listing Update"))
        parsed.append({
            "sheet_row": sheet_row,
            "vendor": vendor,
            "active_products": _parse_int(cell(row, "Active Products")) or 0,
            "available_inventory": _parse_int(cell(row, "Total Available Inventory")) or 0,
            "last_new_listing_added": last_new_date_str,
            "days_since_new_listing": days_since_new_listing,
            "last_listing_updated": cell(row, "Last Listing Updated"),
            "days_since_listing_update": days_since_update,
            "last_large_inventory_movement": cell(row, "Last Large Inventory Movement"),
            "days_since_movement": _parse_int(cell(row, "Days Since Movement")),
            "inventory_change": cell(row, "Inventory Change"),
            "notes": cell(row, "Notes"),
            "health": _health(days_since_new_listing),
        })
    return parsed


def _summary(rows: list[dict[str, Any]]) -> dict[str, int]:
    return {
        "total": len(rows),
        "current": sum(row["health"] == "current" for row in rows),
        "attention": sum(row["health"] == "attention" for row in rows),
        "critical": sum(row["health"] == "critical" for row in rows),
        "unknown": sum(row["health"] == "unknown" for row in rows),
        "active_products": sum(row["active_products"] for row in rows),
        "available_inventory": sum(row["available_inventory"] for row in rows),
    }


def _database_rows() -> list[dict[str, Any]]:
    conn = sqlite3.connect(settings.DATA_DB_PATH)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("ATTACH DATABASE ? AS appdb", (settings.DB_PATH,))
        freshness = vendor_freshness(conn)
        rows = conn.execute("""
            WITH listing AS (
                SELECT LOWER(TRIM(vendor)) AS vendor_key,
                       MIN(TRIM(vendor)) AS vendor,
                       COUNT(*) AS active_products,
                       COALESCE(SUM(total_inventory), 0) AS available_inventory
                  FROM products
                 WHERE UPPER(TRIM(COALESCE(store_name, ''))) = 'TDO'
                   AND LOWER(TRIM(COALESCE(status, ''))) = 'active'
                   AND TRIM(COALESCE(vendor, '')) != ''
                 GROUP BY LOWER(TRIM(vendor))
            ),
            sources AS (
                SELECT LOWER(TRIM(vendor)) AS vendor_key,
                       MIN(TRIM(vendor)) AS vendor,
                       MAX(tdo_listings) AS tdo_listings
                  FROM appdb.verified_sources_registry
                 WHERE TRIM(COALESCE(vendor, '')) != ''
                 GROUP BY LOWER(TRIM(vendor))
            ),
            names AS (
                SELECT vendor_key, MIN(vendor) AS vendor FROM (
                    SELECT vendor_key, vendor FROM listing
                    UNION ALL SELECT vendor_key, vendor FROM sources
                    UNION ALL
                    SELECT LOWER(TRIM(vendor)), MIN(TRIM(vendor))
                      FROM appdb.verified_sources_missing_items
                     WHERE TRIM(COALESCE(vendor, '')) != ''
                     GROUP BY LOWER(TRIM(vendor))
                ) GROUP BY vendor_key
            )
            SELECT names.vendor_key,
                   names.vendor,
                   COALESCE(listing.active_products, sources.tdo_listings, 0) AS active_products,
                   COALESCE(listing.available_inventory, 0) AS available_inventory
              FROM names
              LEFT JOIN listing ON listing.vendor_key = names.vendor_key
              LEFT JOIN sources ON sources.vendor_key = names.vendor_key
             ORDER BY names.vendor COLLATE NOCASE
        """).fetchall()
    finally:
        conn.close()

    result = []
    for index, row in enumerate(rows, start=2):
        dates = freshness.get(row["vendor_key"], {})
        last_listing_date = dates.get("last_listing_date")
        last_inventory_updated = dates.get("last_inventory_updated")
        listing_days = days_since(last_listing_date)
        result.append({
            "sheet_row": index,
            "vendor": row["vendor"],
            "active_products": row["active_products"] or 0,
            "available_inventory": row["available_inventory"] or 0,
            "last_new_listing_added": last_listing_date or "",
            "days_since_new_listing": listing_days,
            "last_listing_updated": last_listing_date or "",
            "days_since_listing_update": listing_days,
            "last_large_inventory_movement": last_inventory_updated or "",
            "days_since_movement": days_since(last_inventory_updated),
            "inventory_change": "",
            "notes": "",
            "health": _health(listing_days),
        })
    return result


def sync_vendor_tracker_sheet() -> dict[str, Any]:
    gid = get_sheet_id_by_title(SPREADSHEET_ID, TAB_NAME)
    if gid is None:
        gid = add_sheet_tab(SPREADSHEET_ID, TAB_NAME)
    if gid is None:
        raise RuntimeError(f"Could not create Vendor Tracker tab '{TAB_NAME}'")

    rows = _database_rows()
    values = [list(EXPECTED_HEADERS)] + [
        [
            row["vendor"], row["active_products"], row["available_inventory"],
            row["last_new_listing_added"], row["days_since_new_listing"] if row["days_since_new_listing"] is not None else "",
            row["last_listing_updated"], row["days_since_listing_update"] if row["days_since_listing_update"] is not None else "",
            row["last_large_inventory_movement"], row["days_since_movement"] if row["days_since_movement"] is not None else "",
            row["inventory_change"], row["notes"],
        ]
        for row in rows
    ]
    batch_update(SPREADSHEET_ID, [{
        "updateCells": {"range": {"sheetId": gid}, "fields": "userEnteredValue"}
    }])
    write_sheet(SPREADSHEET_ID, f"'{TAB_NAME}'!A1:K{len(values)}", values, value_input_option="RAW")
    return get_vendor_tracker(True)


def get_vendor_tracker(force: bool = False) -> dict[str, Any]:
    global _in_memory_cache, _in_memory_cache_expires_at

    now = time.time()
    if not force:
        if _in_memory_cache and now < _in_memory_cache_expires_at:
            return _in_memory_cache
        if cache_get is not None:
            cached = cache_get(CACHE_KEY)
            if cached:
                _in_memory_cache = cached
                _in_memory_cache_expires_at = now + CACHE_TTL
                return cached

    headers, raw_rows, connection, title, gid = _fetch_table()
    rows = _parse_rows(headers, raw_rows)
    result = {
        "rows": rows,
        "summary": _summary(rows),
        "source": {
            "url": f"https://docs.google.com/spreadsheets/d/{SPREADSHEET_ID}/edit?gid={gid}#gid={gid}",
            "spreadsheet_id": SPREADSHEET_ID,
            "gid": gid,
            "tab": title,
            "connection": connection,
            "synced_at": datetime.now(timezone.utc).isoformat(),
            "cache_ttl_seconds": CACHE_TTL,
        },
    }
    _in_memory_cache = result
    _in_memory_cache_expires_at = now + CACHE_TTL
    if cache_set is not None:
        cache_set(CACHE_KEY, result, ttl=CACHE_TTL)
    return result


def get_vendor_coverage_tracker(force: bool = False) -> dict[str, Any]:
    """Return the read-only managed-vendor reference used by Vendor Coverage."""
    cache_key = f"{COVERAGE_CACHE_KEY}:{settings.VENDOR_COVERAGE_TRACKER_SHEET_ID}:{settings.VENDOR_COVERAGE_TRACKER_SHEET_GID}"
    if not force and cache_get is not None:
        cached = cache_get(cache_key)
        if cached:
            return cached
    headers, raw_rows, connection, title, gid = _fetch_vendor_coverage_table()
    rows = _parse_rows(headers, raw_rows)
    result = {
        "rows": rows,
        "summary": _summary(rows),
        "source": {
            "url": f"https://docs.google.com/spreadsheets/d/{settings.VENDOR_COVERAGE_TRACKER_SHEET_ID}/edit?gid={gid}#gid={gid}",
            "spreadsheet_id": settings.VENDOR_COVERAGE_TRACKER_SHEET_ID,
            "gid": gid,
            "tab": title,
            "connection": connection,
            "synced_at": datetime.now(timezone.utc).isoformat(),
            "cache_ttl_seconds": CACHE_TTL,
            "read_only": True,
        },
    }
    if cache_set is not None:
        cache_set(cache_key, result, ttl=CACHE_TTL)
    return result
