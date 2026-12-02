"""Out-of-Stock custom-page projection.

Listing Maintenance already shows two tabs of the same Google Sheet
("All OOS Items"): one row per style, and one row per SKU/order. This module
merges them for the Custom Section template: style-grouped rows for the shared
table, plus SKU-level details for the row popup.

Vendor is resolved from the product catalog in batches. The previous
per-style OR-tree lookup overflowed SQLite's expression depth, which left
every sheet row with a blank vendor.
"""
from __future__ import annotations

import os
import re
import sqlite3
import time
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any, Iterable, Sequence

from config import settings
from database import get_db


# Merged OOS Overview (image, style, vendor, status, reported date) + All OOS Items
# (sku, order #, order date, qty, inventory). One row per reported style; the
# popup lists every reported SKU of that style with its real source status.
OOS_HEADERS = [
    "Image", "Style", "SKU", "Order #", "Order Date", "Status", "Inventory",
    "Qty", "Vendor", "SKUs", "Orders", "Date Reported", "Last synced",
]
OOS_DETAIL_HEADERS = [
    "SKU", "Color", "Size", "Order #", "Order Date", "Date Reported", "Qty", "Status", "Inventory",
]
_COLUMN_TYPES = {
    "Image": "url", "Order Date": "date", "Date Reported": "date",
    "Qty": "number", "Inventory": "number", "SKUs": "number", "Orders": "number",
}
OOS_COLUMNS: list[dict[str, Any]] = [
    {"name": name, "type": _COLUMN_TYPES.get(name, "text"), "required": name == "Style", "filterable": name in {"Vendor", "Status"}}
    for name in OOS_HEADERS
]

_SIZE_TOKENS = {"XS", "S", "SM", "M", "L", "XL", "XXL", "XXXL", "1X", "2X", "3X"}
_PREFIX_TOKENS = {"S", "M", "L", "C", "D", "W"}
_IN_CHUNK = 400

# Last-resort prefix map used only after the catalog miss. Longer prefixes first.
_PREFIX_MAP: list[tuple[str, str]] = [
    ("TSHAWI", "Tadashi Shoji"), ("TSHBOS", "Tadashi Shoji"), ("TSHCHU", "Tadashi Shoji"),
    ("TSHCIM", "Tadashi Shoji"), ("TSHCHR", "Tadashi Shoji"), ("TSHYV", "Tadashi Shoji"),
    ("CDCC", "Cinderella Divine / LaDivine"), ("CDCM", "Cinderella Divine / LaDivine"),
    ("CDBD", "Cinderella Divine / LaDivine"), ("CDKV", "Cinderella Divine / LaDivine"),
    ("CDCJ", "Cinderella Divine / LaDivine"), ("CDAB", "Cinderella Divine / LaDivine"),
    ("CDJ", "Cinderella Divine / LaDivine"), ("CDS", "Cinderella Divine / LaDivine"),
    ("CDT", "Cinderella Divine / LaDivine"), ("CDA", "Cinderella Divine / LaDivine"),
    ("CD", "Cinderella Divine / LaDivine"),
    ("FTID", "Flying Tomato"), ("FTFD", "Flying Tomato"),
    ("IM-AP", "Adrianna Papell"), ("IM-AD", "Adrianna Papell"),
    ("IM-J", "Impression Bridal"), ("IM", "Impression / Marina"),
    ("NXJQ", "Nox Anabel"), ("NXC", "Nox Anabel"), ("NXE", "Nox Anabel"),
    ("NXQ", "Nox Anabel"), ("NXR", "Nox Anabel"), ("NXK", "Nox Anabel"),
    ("NXH", "Nox Anabel"), ("NXD", "Nox Anabel"), ("NXF", "Nox Anabel"), ("NXT", "Nox Anabel"),
    ("JUJT", "Juliet"), ("JU", "Juliet"), ("JVN", "JVN by Jovani"),
    ("MQRQ", "May Queen"), ("MQLK", "May Queen"), ("MQ", "May Queen"),
    ("MV", "Marsoni"), ("D-AE", "Alex Evenings"), ("D-RM", "R&M Richards"),
    ("D-SL", "SL Fashions"), ("SLSBR", "SL Fashions"), ("SL", "SL Fashions"),
    ("RM", "R&M Richards"), ("SCA", "Scala"), ("SC", "Scala"),
    ("S-AP", "Adrianna Papell"), ("NY-AP", "Adrianna Papell"), ("AP", "Adrianna Papell"),
    ("DD", "Dylan & Davids"), ("EV", "Eva Fashion"), ("EW", "Ellie Wilde"),
    ("AD", "Adora"), ("LD", "Lara Dresses"), ("LSZ", "Lara"), ("LS", "Lara"),
    ("LN", "Lenovia"), ("MDA", "Mori Lee Destination"), ("MD", "Mori Lee Destination"),
    ("PL", "Portia and Scarlett"), ("PS", "Portia and Scarlett"),
    ("CC", "Colors by Camille La Vie"), ("CB", "Colors by Camille"), ("CL", "Colors"),
    ("ALT", "Allure"), ("AR", "Alyce Paris"), ("AM", "Amarra"),
    ("MTM", "Montage by Mon Cheri"), ("BW", "BeWicked"), ("HT", "Laundry by Shelli Segal"),
    ("DGDDK", "Accessories"), ("GL", "Glitter"), ("KY", "Kyle & Deena"),
    ("EG", "Eleni and Chris"), ("MA", "Mary's Bridal"), ("AX", "Alexia Designs"),
]


def _chunked(values: Iterable[str], size: int = _IN_CHUNK) -> Iterable[list[str]]:
    batch: list[str] = []
    for value in values:
        text = str(value or "").strip()
        if not text:
            continue
        batch.append(text)
        if len(batch) >= size:
            yield batch
            batch = []
    if batch:
        yield batch


def _clean_style_candidate(value: str) -> str:
    cleaned = (value or "").replace("*", "").replace("\t", " ").strip()
    cleaned = cleaned.lstrip("#").split("#")[0].split("_")[0].strip()
    return cleaned


def _is_valid_style(value: str) -> bool:
    cleaned = _clean_style_candidate(value)
    if len(cleaned) < 2:
        return False
    if cleaned.upper() in _SIZE_TOKENS:
        return False
    return bool(re.search(r"\d", cleaned))


def extract_oos_style(sku: str, title: str = "") -> str:
    """One style key per SKU. Mirrors WarehousePage.getOosStyleCandidates[0]."""
    sku = (sku or "").replace("*", "").strip()
    candidates: list[str] = []

    def add(value: str) -> None:
        cleaned = _clean_style_candidate(value)
        if _is_valid_style(cleaned):
            candidates.append(cleaned)

    hash_style = re.search(r"#\s*([A-Za-z]{1,6}\d[A-Za-z0-9]*)\s*#", sku)
    if hash_style:
        add(hash_style.group(1))

    token = sku.split()[0] if sku else ""
    parts = [_clean_style_candidate(part) for part in token.lstrip("#").split("-") if _clean_style_candidate(part)]
    first = parts[0] if parts else ""
    second = parts[1] if len(parts) > 1 else ""
    if first.upper() in _PREFIX_TOKENS and second:
        add(second)
    if re.fullmatch(r"[A-Za-z]{2,4}", first or "") and re.search(r"\d", second or ""):
        add(f"{first}-{second}")
    add(first)
    if first.upper() not in _PREFIX_TOKENS and re.search(r"\d", second or ""):
        add(f"{first}-{second}")

    for match in re.findall(r"\b[A-Z]{0,4}\d{3,6}[A-Z]?\b", title or "", flags=re.I):
        add(match)

    return candidates[0] if candidates else _clean_style_candidate(sku)


def vendor_from_prefix(sku: str) -> str:
    token = (sku or "").lstrip("#").split()[0].upper()
    for prefix, vendor in _PREFIX_MAP:
        if token.startswith(prefix):
            return vendor
    return ""


def _open_data_db() -> sqlite3.Connection | None:
    path = settings.DATA_DB_PATH
    if not path or not os.path.exists(path):
        return None
    conn = sqlite3.connect(path, timeout=10)
    conn.row_factory = sqlite3.Row
    return conn


_CATALOG_TTL_SECONDS = 900  # same window as the shared OOS sheet cache
_catalog_cache: dict[tuple, tuple[float, dict[str, dict[str, str]]]] = {}


def lookup_catalog(styles: Sequence[str], skus: Sequence[str] | None = None) -> dict[str, dict[str, str]]:
    """Cached wrapper: the catalog changes slowly, the prefix scan is the slow part."""
    key = (tuple(styles), tuple(skus or ()))
    hit = _catalog_cache.get(key)
    if hit and time.monotonic() - hit[0] < _CATALOG_TTL_SECONDS:
        return hit[1]
    result = _lookup_catalog(styles, skus)
    if len(_catalog_cache) >= 64:  # table projection + recently opened popups
        _catalog_cache.clear()
    _catalog_cache[key] = (time.monotonic(), result)
    return result


def _lookup_catalog(styles: Sequence[str], skus: Sequence[str] | None = None) -> dict[str, dict[str, str]]:
    """Map style/sku keys (uppercased) to vendor, image, inventory from data.db + product_cache."""
    result: dict[str, dict[str, str]] = {}

    def remember(key: str, vendor: str = "", image: str = "", inventory: str = "", store: str = "") -> None:
        token = str(key or "").strip()
        if not token:
            return
        slot = result.setdefault(token.upper(), {"vendor": "", "image": "", "inventory": "", "stores": ""})
        if store and store.lower() not in slot["stores"].split(","):
            slot["stores"] = ",".join(filter(None, [slot["stores"], store.lower()]))
        if vendor and not slot["vendor"]:
            slot["vendor"] = vendor.strip()
        if image and not slot["image"]:
            slot["image"] = image.strip()
        if inventory and not slot["inventory"]:
            slot["inventory"] = str(inventory).strip()

    conn = _open_data_db()
    if conn is not None:
        try:
            unique_styles = list(dict.fromkeys(_clean_style_candidate(style) for style in styles if _clean_style_candidate(style)))
            unique_skus = list(dict.fromkeys(str(sku or "").strip() for sku in (skus or []) if str(sku or "").strip()))
            for batch in _chunked(unique_styles):
                placeholders = ",".join("?" for _ in batch)
                lowered = [item.lower() for item in batch]
                for row in conn.execute(
                    f"""SELECT style, vendor, image_url, total_inventory
                          FROM dashboard
                         WHERE LOWER(style) IN ({placeholders})""",
                    lowered,
                ):
                    remember(row["style"], row["vendor"] or "", row["image_url"] or "", row["total_inventory"] or "")
            for batch in _chunked(unique_skus):
                placeholders = ",".join("?" for _ in batch)
                for row in conn.execute(
                    f"""SELECT sku, vendor, image_url, total_inventory, store_name
                          FROM products
                         WHERE sku IN ({placeholders})""",
                    batch,
                ):
                    remember(row["sku"], row["vendor"] or "", row["image_url"] or "", row["total_inventory"] or "", row["store_name"] or "")
                    remember(extract_oos_style(row["sku"] or ""), row["vendor"] or "", row["image_url"] or "", row["total_inventory"] or "", row["store_name"] or "")
            # Variant SKUs come as STYLE-..., D-/S-STYLE-... or #STYLE#...; 100 styles
            # (300 LIKE terms) per query stays under SQLite's expression-depth limit.
            unmatched = [style for style in unique_styles
                         if not all(result.get(style.upper(), {}).get(field) for field in ("vendor", "image", "stores"))]
            for batch in _chunked(unmatched, 100):
                patterns = [pattern for style in batch for pattern in (f"{style}-%", f"_-{style}-%", f"#{style}#%")]
                rows = conn.execute(
                    "SELECT sku, vendor, image_url, total_inventory, store_name FROM products WHERE "
                    + " OR ".join("sku LIKE ?" for _ in patterns),
                    patterns,
                ).fetchall()
                by_upper = {style.upper(): style for style in batch}
                for row in rows:
                    sku = str(row["sku"] or "").upper()
                    for upper, style in by_upper.items():
                        if sku.startswith(f"{upper}-") or sku[2:].startswith(f"{upper}-") or sku.startswith(f"#{upper}#"):
                            remember(style, row["vendor"] or "", row["image_url"] or "", store=row["store_name"] or "")
        finally:
            conn.close()

    try:
        missing_styles = [
            _clean_style_candidate(style)
            for style in styles
            if _clean_style_candidate(style) and not result.get(_clean_style_candidate(style).upper(), {}).get("vendor")
        ]
        if missing_styles:
            with get_db() as app_conn:
                for batch in _chunked(missing_styles):
                    placeholders = ",".join("?" for _ in batch)
                    lowered = [item.lower() for item in batch]
                    for row in app_conn.execute(
                        f"""SELECT style_number, vendor
                              FROM product_cache
                             WHERE LOWER(style_number) IN ({placeholders})""",
                        lowered,
                    ):
                        vendor = str(row["vendor"] or "").strip()
                        if vendor and not vendor.startswith("b_"):
                            remember(row["style_number"], vendor)
    except Exception:
        pass
    return result


_JUNK_VENDOR_RE = re.compile(r"^b[\s_][0-9a-z]+$", re.IGNORECASE)  # placeholder ids like "b_49efkfkl2d"


def _real_vendor(value: str) -> str:
    text = str(value or "").strip()
    return "" if not text or _JUNK_VENDOR_RE.match(text) else text


def resolve_vendor(sku: str, title: str = "", catalog: dict[str, dict[str, str]] | None = None, sheet_vendor: str = "") -> str:
    """Catalog vendor first, then the sheet's own vendor, then the SKU-prefix map."""
    style = extract_oos_style(sku, title)
    catalog = catalog or {}
    for key in (sku or "", style, _clean_style_candidate(sku)):
        vendor = _real_vendor((catalog.get(str(key).upper()) or {}).get("vendor", ""))
        if vendor:
            return vendor
    return _real_vendor(sheet_vendor) or vendor_from_prefix(sku)


def _stock_status(row: dict[str, Any]) -> str:
    raw = str(row.get("Stock Status") or row.get("stock_status") or "")
    cleaned = re.sub(r"[^\w\s/]+", " ", raw, flags=re.UNICODE)
    return re.sub(r"\s+", " ", cleaned).strip().upper()


_STATUS_LABELS = {
    "OUT OF STOCK": "Out of stock",
    "LOW STOCK": "Low stock",
    "BACK IN STOCK": "Back in stock",
}


def _stock_status_label(row: dict[str, Any]) -> str:
    status = _stock_status(row)
    return _STATUS_LABELS.get(status, status.title())


def _is_out_of_stock(row: dict[str, Any]) -> bool:
    return _stock_status(row) == "OUT OF STOCK"


def _cell(row: dict[str, Any], *names: str) -> str:
    for name in names:
        value = row.get(name)
        if value not in (None, ""):
            return str(value).strip()
    return ""


def _split_variant(value: str) -> tuple[str, str]:
    text = (value or "").strip()
    if " / " in text:
        color, size = text.split(" / ", 1)
        return color.strip(), size.strip()
    if "/" in text:
        color, size = text.split("/", 1)
        return color.strip(), size.strip()
    return text, ""


def _qty(row: dict[str, Any]) -> int:
    try:
        return int(float(_cell(row, "Qty Ordered", "Qty") or "1"))
    except (TypeError, ValueError):
        return 1


def load_oos_item_rows(force_refresh: bool = False, out_of_stock_only: bool = False) -> list[dict[str, str]]:
    from services.warehouse.shipping_summary_sheet import get_shipstation_summary_sheet

    global _source_fetched_at
    payload = get_shipstation_summary_sheet(force_refresh=force_refresh)
    _source_fetched_at = str(payload.get("fetched_at") or "")
    tab = payload.get("all_oos_items_sheet") or {}
    rows = [dict(row) for row in (tab.get("rows") or []) if isinstance(row, dict)]
    return [row for row in rows if _is_out_of_stock(row)] if out_of_stock_only else rows


def _detail_from_row(row: dict[str, Any], catalog: dict[str, dict[str, str]]) -> dict[str, str]:
    sku = _cell(row, "SKU")
    title = _cell(row, "Product Title")
    style = extract_oos_style(sku, title)
    color, size = _split_variant(_cell(row, "Variant (Color / Size)", "Variant"))
    cat = catalog.get(style.upper()) or catalog.get(sku.upper()) or {}
    inventory = _cell(row, "Inventory Available", "Inventory") or cat.get("inventory") or ""
    return {
        "SKU": sku,
        "Color": color,
        "Size": size,
        "Order #": _cell(row, "Order #"),
        "Order Date": _cell(row, "Order Date")[:10],
        "Date Reported": _cell(row, "Date Reported", "date_reported")[:10],
        "Qty": str(_qty(row)),
        "Status": _stock_status_label(row),
        "Inventory": inventory,
        "_style": style,
        "_vendor": resolve_vendor(sku, title, catalog, _cell(row, "vendor", "Vendor")),
        "_image": _cell(row, "image_url", "Image Url", "Image URL") or cat.get("image") or "",
        "_title": title,
    }


def group_style_rows(
    items: Sequence[dict[str, Any]],
    catalog: dict[str, dict[str, str]] | None = None,
    last_synced: str = "",
) -> list[dict[str, str]]:
    """One table row per style. Confirmed/Recount are intentionally omitted."""
    catalog = catalog if catalog is not None else lookup_catalog(
        [extract_oos_style(_cell(item, "SKU"), _cell(item, "Product Title")) for item in items],
        [_cell(item, "SKU") for item in items],
    )
    groups: dict[str, dict[str, Any]] = defaultdict(lambda: {
        "style": "", "vendor": "", "image": "", "skus": {}, "orders": {}, "status": "",
        "qty": 0, "last_reported": "", "order_date": "", "inventory": "", "stores": "",
    })
    for item in items:
        detail = _detail_from_row(item, catalog)
        style = detail["_style"] or detail["SKU"] or "UNKNOWN"
        key = style.upper()
        group = groups[key]
        group["style"] = group["style"] or style
        group["qty"] += int(detail["Qty"] or 1)
        if detail["_vendor"] and not group["vendor"]:
            group["vendor"] = detail["_vendor"]
        if detail["_image"] and not group["image"]:
            group["image"] = detail["_image"]
        if detail["SKU"]:
            group["skus"][detail["SKU"]] = None
        if detail["Order #"]:
            group["orders"][detail["Order #"]] = None
        reported = detail["Date Reported"]
        if reported >= str(group["last_reported"]):
            group["last_reported"] = reported
            group["status"] = detail["Status"] or group["status"]
            if detail["Inventory"]:
                group["inventory"] = detail["Inventory"]
        order_date = detail["Order Date"]
        if order_date and order_date >= str(group["order_date"]):
            group["order_date"] = order_date
        if not group["inventory"] and detail["Inventory"]:
            group["inventory"] = detail["Inventory"]
        cat = catalog.get(style.upper()) or {}
        if not group["vendor"] and _real_vendor(cat.get("vendor", "")):
            group["vendor"] = cat["vendor"]
        if not group["image"] and cat.get("image"):
            group["image"] = cat["image"]
        if not group["inventory"] and cat.get("inventory"):
            group["inventory"] = cat["inventory"]
        group["stores"] = group["stores"] or cat.get("stores", "")

    rows: list[dict[str, str]] = []
    for key, group in groups.items():
        rows.append({
            "_row_id": f"oos:{key}",
            "Image": str(group["image"] or ""),
            "Style": str(group["style"] or key),
            "SKU": ", ".join(group["skus"]),
            "Order #": ", ".join(group["orders"]),
            "Order Date": str(group["order_date"] or ""),
            "Status": str(group["status"] or ""),
            "Inventory": str(group["inventory"] or ""),
            "Qty": str(group["qty"]),
            "Vendor": str(group["vendor"] or ""),
            "SKUs": str(len(group["skus"])),
            "Orders": str(len(group["orders"])),
            "Date Reported": str(group["last_reported"] or ""),
            "Last synced": last_synced,
            "_stores": str(group["stores"] or ""),  # hidden; drives the store filter
        })
    rows.sort(key=lambda row: (row["Date Reported"], int(row["Qty"])), reverse=True)
    return rows


def oos_summary(rows: Sequence[dict[str, Any]]) -> dict[str, int]:
    """Summarize before pagination; the OOS-style KPI excludes resolved styles."""
    styles: set[str] = set()
    skus: set[str] = set()
    orders: set[str] = set()
    quantity = 0
    for row in rows:
        style = str(row.get("Style") or "").strip()
        if style and str(row.get("Status") or "").strip().casefold() != "back in stock":
            styles.add(style.upper())
        skus.update(value.strip() for value in str(row.get("SKU") or "").split(",") if value.strip())
        orders.update(value.strip() for value in str(row.get("Order #") or "").split(",") if value.strip())
        try:
            quantity += int(str(row.get("Qty") or "0").strip())
        except (ValueError, TypeError):
            pass
    return {"styles": len(styles), "skus": len(skus), "orders": len(orders), "quantity": quantity}


def oos_status_counts(rows: Sequence[dict[str, Any]]) -> dict[str, int]:
    """Count projected styles by the three statuses supported by OOS V1 tabs."""
    counts = {"all": len(rows), "out_of_stock": 0, "low_stock": 0, "back_in_stock": 0}
    status_keys = {
        "out of stock": "out_of_stock",
        "low stock": "low_stock",
        "back in stock": "back_in_stock",
    }
    for row in rows:
        key = status_keys.get(str(row.get("Status") or "").strip().casefold())
        if key:
            counts[key] += 1
    return counts


_PROJECTION_TTL_SECONDS = 600
_projection: tuple[float, list[dict[str, str]]] | None = None
_source_fetched_at = ""


def projected_style_rows(force_refresh: bool = False, *, rebuild: bool = False) -> tuple[list[str], list[dict[str, str]]]:
    """Grouped table rows, kept warm in memory so the first open is instant."""
    global _projection
    if not (force_refresh or rebuild) and _projection and time.monotonic() - _projection[0] < _PROJECTION_TTL_SECONDS:
        return list(OOS_HEADERS), _projection[1]
    items = load_oos_item_rows(force_refresh=force_refresh)
    rows = group_style_rows(items, last_synced=_source_fetched_at)
    _projection = (time.monotonic(), rows)
    if force_refresh:
        _details_cache.clear()  # popups rebuild from the refreshed sheet
    return list(OOS_HEADERS), rows


def warm_oos_cache_forever(interval_seconds: int = 540) -> None:
    """Background loop: rebuild the table before its cache expires, so users
    never pay the Google Sheet read (~5s) or the catalog lookup themselves."""
    while True:
        try:
            _headers, rows = projected_style_rows(rebuild=True)
            # Pre-build every style's popup ("Reported SKUs") so opening one is a
            # memory read. Runs in this background thread, never on a request.
            fresh = {key: (time.monotonic(), value) for key, value in _build_details_index().items()}
            _details_cache.clear()
            _details_cache.update(fresh)
        except Exception as exc:  # the next pass retries; users fall back to a live build
            print(f"[OOS] cache warm failed: {exc}")
        time.sleep(interval_seconds)


_details_cache: dict[str, tuple[float, dict[str, Any]]] = {}


def style_details(style: str, force_refresh: bool = False) -> dict[str, Any]:
    """Popup data; served from the warm per-style cache when it is fresh."""
    wanted = _clean_style_candidate(style).upper()
    hit = _details_cache.get(wanted)
    if hit and not force_refresh and time.monotonic() - hit[0] < _PROJECTION_TTL_SECONDS:
        return hit[1]
    result = _style_details_live(style, force_refresh)
    _details_cache[wanted] = (time.monotonic(), result)
    return result


def _build_details_index() -> dict[str, dict[str, Any]]:
    """Every style's popup in ONE pass: one sheet read, one catalog lookup."""
    items = load_oos_item_rows()
    catalog = lookup_catalog(
        [extract_oos_style(_cell(item, "SKU"), _cell(item, "Product Title")) for item in items],
        [_cell(item, "SKU") for item in items],
    )
    by_style: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for item in items:
        detail = _detail_from_row(item, catalog)
        by_style[(detail["_style"] or detail["SKU"]).upper()].append(item)
    index: dict[str, dict[str, Any]] = {}
    for key, style_items in by_style.items():
        grouped = group_style_rows(style_items, catalog, _source_fetched_at)
        details = [_detail_from_row(item, catalog) for item in style_items]
        index[key] = {
            "style": grouped[0] if grouped else {"_row_id": f"oos:{key}", **{header: "" for header in OOS_HEADERS}, "Style": key},
            "items": [{header: item.get(header, "") for header in OOS_DETAIL_HEADERS} for item in details],
        }
    return index


def _style_details_live(style: str, force_refresh: bool = False) -> dict[str, Any]:
    wanted = _clean_style_candidate(style).upper()
    items = load_oos_item_rows(force_refresh=force_refresh)
    # Look up the catalog for this style's rows only (plus loose matches), not
    # the whole sheet: the first popup open went from ~2.5s to well under 0.1s.
    styles = [extract_oos_style(_cell(item, "SKU"), _cell(item, "Product Title")).upper() for item in items]
    items = [item for item, item_style in zip(items, styles)
             if wanted and (wanted in item_style or wanted in _cell(item, "SKU").upper())]
    catalog = lookup_catalog(
        [extract_oos_style(_cell(item, "SKU"), _cell(item, "Product Title")) for item in items],
        [_cell(item, "SKU") for item in items],
    )
    details = [_detail_from_row(item, catalog) for item in items]
    matched = [item for item in details if (item["_style"] or item["SKU"]).upper() == wanted]
    if not matched and wanted:
        matched = [item for item in details if wanted in (item["_style"] or item["SKU"]).upper()]
    grouped = group_style_rows(
        [item for item in items if extract_oos_style(_cell(item, "SKU"), _cell(item, "Product Title")).upper() == wanted
         or _cell(item, "SKU").upper() == wanted],
        catalog,
        _source_fetched_at,
    )
    summary = grouped[0] if grouped else {"_row_id": f"oos:{wanted}", **{header: "" for header in OOS_HEADERS}, "Style": style}
    public_details = [{header: item.get(header, "") for header in OOS_DETAIL_HEADERS} for item in matched]
    return {"style": summary, "items": public_details}


def ensure_oos_notes_schema() -> None:
    with get_db(write=True) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS custom_page_oos_notes (
                page_id TEXT NOT NULL,
                style TEXT NOT NULL,
                note TEXT NOT NULL DEFAULT '',
                updated_by INTEGER,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (page_id, style)
            )
            """
        )


def get_oos_note(page_id: str, style: str) -> str:
    ensure_oos_notes_schema()
    key = _clean_style_candidate(style)
    with get_db() as conn:
        row = conn.execute(
            "SELECT note FROM custom_page_oos_notes WHERE page_id=? AND LOWER(style)=LOWER(?)",
            (page_id, key),
        ).fetchone()
    return str(row["note"] or "") if row else ""


def save_oos_note(page_id: str, style: str, note: str, updated_by: int | None) -> dict[str, str]:
    ensure_oos_notes_schema()
    key = _clean_style_candidate(style)
    stamp = datetime.now(timezone.utc).isoformat()
    with get_db(write=True) as conn:
        conn.execute(
            """
            INSERT INTO custom_page_oos_notes (page_id, style, note, updated_by, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(page_id, style) DO UPDATE SET
                note=excluded.note, updated_by=excluded.updated_by, updated_at=excluded.updated_at
            """,
            (page_id, key, note[:20000], updated_by, stamp),
        )
    return {"style": key, "note": note[:20000], "updated_at": stamp}
