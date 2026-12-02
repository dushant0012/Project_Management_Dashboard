# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations

import asyncio
import csv
import os
import re
import sqlite3
import httpx
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from fastapi import APIRouter, Body, Depends, HTTPException, Query

from auth import require_section
from config import settings
from database import get_db
from redis_cache import cache_get, cache_set

router = APIRouter(prefix="/api/seo", tags=["seo"])

CSV_PATH = os.path.join(os.path.dirname(__file__), "..", "..", "errorsheet", "gmc_errors_7415956.csv")
_MERCHANT_ISSUES_CSV_CACHE: dict[str, object] = {"signature": None, "rows": []}
_MERCHANT_PRODUCT_LOOKUP_CACHE: dict[str, object] = {"store": None, "expires_at": 0.0, "lookup": None}


def _load_merchant_issue_csv_rows() -> list[dict]:
    """Read the large GMC CSV once per process and invalidate when the file changes."""
    try:
        stat = os.stat(CSV_PATH)
    except OSError:
        return []

    signature = (stat.st_mtime_ns, stat.st_size)
    if _MERCHANT_ISSUES_CSV_CACHE.get("signature") == signature:
        return _MERCHANT_ISSUES_CSV_CACHE.get("rows", [])  # type: ignore[return-value]

    with open(CSV_PATH, encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    _MERCHANT_ISSUES_CSV_CACHE["signature"] = signature
    _MERCHANT_ISSUES_CSV_CACHE["rows"] = rows
    return rows


def _cached_product_lookup_from_data_db(store: str) -> dict[str, dict[str, dict]]:
    """Cache local product metadata lookup briefly; it is expensive and read-only."""
    import time

    store_key = (store or "").strip().upper()
    now = time.monotonic()
    if (
        _MERCHANT_PRODUCT_LOOKUP_CACHE.get("store") == store_key
        and float(_MERCHANT_PRODUCT_LOOKUP_CACHE.get("expires_at") or 0) > now
        and _MERCHANT_PRODUCT_LOOKUP_CACHE.get("lookup") is not None
    ):
        return _MERCHANT_PRODUCT_LOOKUP_CACHE["lookup"]  # type: ignore[return-value]

    lookup = _load_product_lookup_from_data_db(store_key)
    _MERCHANT_PRODUCT_LOOKUP_CACHE["store"] = store_key
    _MERCHANT_PRODUCT_LOOKUP_CACHE["expires_at"] = now + 300
    _MERCHANT_PRODUCT_LOOKUP_CACHE["lookup"] = lookup
    return lookup


def _country_from_product_id(product_id: str) -> str:
    parts = (product_id or "").split(":")
    return parts[2].upper() if len(parts) >= 3 and parts[2] else ""


def _base_product_id(product_id: str) -> str:
    value = str(product_id or "").strip()
    parts = value.split("_")
    if len(parts) >= 3:
        return parts[-2]
    if len(parts) >= 2:
        left = parts[0]
        maybe_id = left.split(":")[-1]
        if maybe_id.isdigit():
            return maybe_id
    match = re.search(r"(?:^|:)(\d{8,})(?:_|$)", value)
    return match.group(1) if match else value


def _style_from_merchant_product_id(product_id: str) -> str:
    value = str(product_id or "").strip()
    variant_part = value.split("_")[-1] if "_" in value else ""
    if not variant_part or variant_part == value:
        return ""
    return _extract_style_from_sku(variant_part).upper()


def _is_valid_style_value(value: str) -> bool:
    clean = _normalize_style_key(value)
    if len(clean) < 2 or len(clean) > 18:
        return False
    if clean.isdigit():
        return len(clean) <= 6
    return bool(re.search(r"[A-Z]", clean) and re.search(r"\d", clean))


def _merchant_issue_lookup_value(row: dict, lookup: dict[str, dict[str, dict]], field: str) -> str:
    existing = str(row.get(field) or row.get(field.title()) or row.get(field.upper()) or "").strip()
    if existing and (field != "style" or _is_valid_style_value(existing)):
        return existing

    product_id = str(row.get("Product ID") or "").strip()
    candidates: list[dict | None] = []

    base_id = _base_product_id(product_id)
    if base_id:
        candidates.append(lookup.get("pid", {}).get(base_id))

    style = _style_from_merchant_product_id(product_id)
    if style:
        candidates.append(lookup.get("style", {}).get(_normalize_style_key(style)))

    handle = _handle_from_url_text(str(row.get("Link") or ""))
    if handle:
        candidates.append(lookup.get("handle", {}).get(handle))

    title_text = str(row.get("Title") or "")
    title = title_text.upper()
    for token in re.findall(r"\b[A-Z]{2,}\d{3,}[A-Z0-9]*\b", title):
        candidates.append(lookup.get("style", {}).get(_normalize_style_key(token)))

    if field == "vendor" and title_text:
        compact_title = _normalize_style_key(title_text)
        vendor_matches = [
            entry.get("vendor", "")
            for key, entry in lookup.get("vendor", {}).items()
            if key and key in compact_title and entry.get("vendor")
        ]
        if vendor_matches:
            return max(vendor_matches, key=len)

    for candidate in candidates:
        if candidate and candidate.get(field):
            value = str(candidate.get(field) or "").strip()
            if field != "style" or _is_valid_style_value(value):
                return value
    return ""


def _merchant_issue_vendor(row: dict, lookup: dict[str, dict[str, dict]]) -> str:
    return _merchant_issue_lookup_value(row, lookup, "vendor")




def _clean_product_image_urls(urls: list[str]) -> list[str]:
    cleaned: list[str] = []
    for value in urls or []:
        url = str(value or "").strip()
        if not url:
            continue
        if url.startswith("//"):
            url = f"https:{url}"
        if not url.startswith(("http://", "https://")):
            continue
        # Merchant Center sometimes returns broken storefront file paths before the real CDN URL.
        if "/products/files/" in url:
            continue
        if url not in cleaned:
            cleaned.append(url)
    cleaned.sort(key=lambda url: 0 if ("cdn.shopify.com" in url or "/cdn/shop/" in url) else 1)
    return cleaned


def _fetch_gmc_product_images(product_ids: list[str]) -> dict[str, list[str]]:
    clean_ids = list(dict.fromkeys(str(pid).strip() for pid in product_ids if str(pid or "").strip()))
    result: dict[str, list[str]] = {}
    if not clean_ids:
        return result

    cached_misses: list[str] = []
    for product_id in clean_ids:
        cached = cache_get(f"prod_img_gmc:{product_id}")
        if cached is not None:
            result[product_id] = _clean_product_image_urls(cached)
        else:
            cached_misses.append(product_id)

    if not cached_misses:
        return result

    try:
        extractor = _gmc_extractor()
        service = extractor.service
        request_size = 100
        for start in range(0, len(cached_misses), request_size):
            chunk = cached_misses[start:start + request_size]
            entries = [
                {
                    "batchId": start + offset,
                    "merchantId": extractor.merchant_id,
                    "method": "get",
                    "productId": product_id,
                }
                for offset, product_id in enumerate(chunk, start=1)
            ]
            response = service.products().custombatch(body={"entries": entries}).execute()
            found: set[str] = set()
            for entry in response.get("entries", []) or []:
                product = entry.get("product") or {}
                product_id = str(product.get("id") or product.get("productId") or "").strip()
                if not product_id:
                    batch_id = int(entry.get("batchId", 0) or 0)
                    product_id = chunk[batch_id - start - 1] if start < batch_id <= start + len(chunk) else ""
                urls: list[str] = []
                for value in [product.get("imageLink"), *(product.get("additionalImageLinks") or [])]:
                    url = str(value or "").strip()
                    if url and url not in urls:
                        urls.append(url)
                if product_id:
                    urls = _clean_product_image_urls(urls)
                    found.add(product_id)
                    result[product_id] = urls
                    cache_set(f"prod_img_gmc:{product_id}", urls, ttl=1800)
            for product_id in chunk:
                if product_id not in found:
                    result[product_id] = []
                    cache_set(f"prod_img_gmc:{product_id}", [], ttl=600)
    except Exception as exc:
        print(f"[MerchantImages] GMC product image fallback failed: {exc}")

    return result

def _gmc_extractor():
    from errorsheet.gmc_backend_updated import GMCErrorExtractor

    merchant_id = os.getenv("GMC_MERCHANT_ID", "7415956").strip()
    token_path = str(Path(__file__).resolve().parents[2] / "errorsheet" / "token.json")
    return GMCErrorExtractor(merchant_id).authenticate_with_token(token_path)


def _destination_status_for_issue(destination_statuses: list[dict], destination: str) -> str:
    destination_key = (destination or "").strip().lower()
    if not destination_key:
        return ""
    for item in destination_statuses:
        if str(item.get("destination") or "").strip().lower() == destination_key:
            return str(item.get("status") or "").strip()
    return ""


def _stronger_servability(issue_servability: str, destination_status: str) -> str:
    dest = (destination_status or "").strip().lower()
    issue = (issue_servability or "").strip()
    if dest == "disapproved":
        return "disapproved"
    return issue


def _live_issue_rows_for_product_ids(product_ids: list[str]) -> list[dict]:
    clean_ids = list(dict.fromkeys(str(pid).strip() for pid in product_ids if str(pid or "").strip()))
    if not clean_ids:
        return []

    with get_db() as conn:
        placeholders = ",".join(["?"] * len(clean_ids))
        variant_rows = conn.execute(
            f"""
            SELECT product_id, variant_id
              FROM product_variants
             WHERE UPPER(TRIM(store_name)) = 'TDO'
               AND CAST(product_id AS TEXT) IN ({placeholders})
               AND product_id IS NOT NULL
               AND variant_id IS NOT NULL
               AND TRIM(CAST(variant_id AS TEXT)) != ''
            """,
            clean_ids,
        ).fetchall()

    target_ids: list[str] = []
    seen: set[str] = set()
    countries = ("US", "CA", "GB", "AU", "AE", "KW", "MX", "SA")
    for variant in variant_rows:
        product_id = str(variant["product_id"]).strip()
        variant_id = str(variant["variant_id"]).strip()
        for country in countries:
            gmc_id = f"online:en:{country}:shopify_{country}_{product_id}_{variant_id}"
            if gmc_id in seen:
                continue
            seen.add(gmc_id)
            target_ids.append(gmc_id)

    if not target_ids:
        return []

    statuses = _gmc_extractor().fetch_product_statuses_by_ids(target_ids, batch_size=400)
    rows: list[dict] = []
    for status in statuses:
        product_id = status.get("productId", "")
        country = _country_from_product_id(product_id)
        destination_statuses = status.get("destinationStatuses", []) or []
        for issue in status.get("itemLevelIssues", []) or []:
            applicable_countries = issue.get("applicableCountries") or []
            destination = issue.get("destination", "")
            destination_status = _destination_status_for_issue(destination_statuses, destination)
            rows.append({
                "Product ID": product_id,
                "Title": status.get("title", ""),
                "Link": status.get("link", ""),
                "Issue Code": issue.get("code", ""),
                "Description": issue.get("description", ""),
                "Detail": issue.get("detail", ""),
                "Servability": _stronger_servability(issue.get("servability", ""), destination_status),
                "Destination": destination,
                "Resolution": issue.get("resolution", ""),
                "Documentation": issue.get("documentation", ""),
                "Country": (applicable_countries[0] if applicable_countries else country),
                "Destination Status": destination_status,
                "_source": "live",
            })
    return rows


@router.get("/merchant-issues")
async def get_merchant_issues(
    page: int = Query(1, ge=1),
    per_page: int = Query(20, ge=5, le=100),
    servability: str = Query(None),
    issue_code: str = Query(None),
    destination: str = Query(None),
    resolution: str = Query(None),
    search: str = Query(None),
    country: str = Query(None),
    vendor: str = Query(None),
    user: dict = Depends(require_section('product_errors', need_sub_view='can_sub_view_product_errors_error_overview')),
):
    if not os.path.exists(CSV_PATH):
        return {"total": 0, "page": 1, "per_page": per_page, "rows": [], "error": "CSV not found"}

    product_groups = {}
    product_order = []
    option_groups = {}
    countries = set()
    issue_code_products: dict[str, set[str]] = {}
    all_issue_codes = set()
    product_lookup = _cached_product_lookup_from_data_db("TDO")
    def consume_issue_row(r: dict) -> None:
        row_country = r.get("Country") or _country_from_product_id(r.get("Product ID", ""))
        if row_country:
            row_country = str(row_country).upper()
            countries.add(row_country)
            
        row_issue_code = str(r.get("Issue Code") or "").strip()
        if row_issue_code:
            all_issue_codes.add(row_issue_code)

        if destination and r.get("Destination", "").lower() != destination.lower():
            return
        if resolution and r.get("Resolution", "").lower() != resolution.lower():
            return
        if country and row_country != country.upper():
            return
        r["Country"] = row_country
        def resolve_metadata() -> None:
            resolved_vendor = _merchant_issue_vendor(r, product_lookup)
            if resolved_vendor:
                r["Vendor"] = resolved_vendor
            resolved_style = _merchant_issue_lookup_value(r, product_lookup, "style")
            if resolved_style:
                r["Style"] = resolved_style

        if search:
            s = search.lower()
            raw_search_blob = " ".join([
                r.get("Product ID", ""),
                r.get("Title", ""),
                r.get("Issue Code", ""),
                r.get("Description", ""),
                r.get("Detail", ""),
                r.get("Destination", ""),
                r.get("Resolution", ""),
                row_country,
                r.get("Store", ""),
            ]).lower()
            if s not in raw_search_blob:
                return
            resolve_metadata()
        else:
            resolve_metadata()
        pid = r.get("Product ID") or r.get("Link") or "unknown"
        base_pid = _base_product_id(pid)
        option_groups.setdefault(base_pid, []).append(r)
        if vendor and r.get("Vendor", "") != vendor:
            return
        if servability and r.get("Servability", "").lower() != servability.lower():
            return
        if row_issue_code:
            issue_code_products.setdefault(row_issue_code, set()).add(base_pid)
        if issue_code and row_issue_code.lower() != issue_code.lower():
            return
        if base_pid not in product_groups:
            product_groups[base_pid] = []
            product_order.append(base_pid)
        product_groups[base_pid].append(r)

    for r in _load_merchant_issue_csv_rows():
        consume_issue_row(r.copy())

    total = len(product_order)
    start = (page - 1) * per_page
    end = start + per_page
    page_pids = product_order[start:end]

    page_rows = []
    for pid in page_pids:
        page_rows.extend(product_groups[pid])

    vendor_counts: dict[str, int] = {}
    approval_counts: dict[str, int] = {}
    for group in option_groups.values():
        vendors = sorted({str(row.get("Vendor") or "").strip() for row in group if str(row.get("Vendor") or "").strip()})
        for group_vendor in vendors:
            vendor_counts[group_vendor] = vendor_counts.get(group_vendor, 0) + 1
        statuses = sorted({str(row.get("Servability") or "").strip() for row in group if str(row.get("Servability") or "").strip()})
        actionable = [status for status in statuses if status.lower() in {"disapproved", "demoted"}]
        visible_statuses = actionable or statuses
        for status in visible_statuses:
            approval_counts[status] = approval_counts.get(status, 0) + 1

    return {
        "total": total,
        "page": page,
        "per_page": per_page,
        "countries": sorted(countries),
        "vendors": [{"name": name, "count": count} for name, count in sorted(vendor_counts.items())],
        "approvals": [{"name": name, "count": count} for name, count in sorted(approval_counts.items())],
        "issue_codes": [{"name": name, "count": len(issue_code_products.get(name, set()))} for name in sorted(all_issue_codes)],
        "rows": page_rows,
    }



PRODUCT_PERFORMANCE_SHEET_ID = settings.PRODUCT_PERFORMANCE_SHEET_ID
PRODUCT_PERFORMANCE_STORES = {"TDO", "WDO", "KOS", "IM"}


def _sheet_col_letter(index: int) -> str:
    index += 1
    letters = ""
    while index:
        index, remainder = divmod(index - 1, 26)
        letters = chr(65 + remainder) + letters
    return letters
PRODUCT_ERROR_DB_PATH = Path(__file__).resolve().parents[2] / "product_error.db"
TDO_ZERO_RATING_PRODUCTS_PATH = Path(__file__).resolve().parents[2] / "tdo_zero_rating_products.csv"
PRODUCT_ERROR_FLAG_FIELDS = {
    "product_description": "product_description_missing",
    "meta_description": "meta_description_missing",
    "image": "image_missing",
    "meta_title": "meta_title_missing",
    "tags": "tags_missing",
}


def _load_product_error_issue_lookup(store: str) -> dict[str, dict[str, set[str]]]:
    """Issue-code lookup from product_error.db keyed by admin link and style."""
    lookup: dict[str, dict[str, set[str]]] = {"admin": {}, "style": {}}
    db_path = PRODUCT_ERROR_DB_PATH
    if not db_path.exists():
        return lookup

    store_key = (store or "").strip().upper()
    try:
        conn = sqlite3.connect(str(db_path), timeout=8.0)
        conn.row_factory = sqlite3.Row
        try:
            rows = conn.execute(
                """
                SELECT admin_link, style, sku, product_description, meta_description, image, meta_title, tags
                  FROM product_errors
                 WHERE UPPER(COALESCE(store_name, '')) = ?
                """,
                (store_key,),
            ).fetchall()
        finally:
            conn.close()
    except Exception as exc:
        print(f"[ProductPerformance] product_error.db lookup failed: {exc}")
        return lookup

    for row in rows:
        issue_codes = {
            issue_code
            for field, issue_code in PRODUCT_ERROR_FLAG_FIELDS.items()
            if str(row[field] or "").strip().lower() == "no"
        }
        if not issue_codes:
            continue

        admin_link = str(row["admin_link"] or "").strip().lower()
        if admin_link:
            lookup["admin"].setdefault(admin_link, set()).update(issue_codes)

        style = str(row["style"] or "").strip()
        sku = str(row["sku"] or "").strip()
        if not style or not _is_valid_style_value(style):
            style = _extract_style_from_sku(sku)
        style_key = _normalize_style_key(style)
        if style_key:
            lookup["style"].setdefault(style_key, set()).update(issue_codes)

    return lookup


def _ensure_product_review_issue_tables(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS product_review_issues (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            store_name TEXT NOT NULL,
            style TEXT,
            style_key TEXT,
            vendor TEXT,
            handle TEXT,
            product_link TEXT,
            rating REAL DEFAULT 0,
            rating_count INTEGER DEFAULT 0,
            issue_code TEXT NOT NULL,
            source TEXT NOT NULL,
            source_signature TEXT,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS product_review_issue_sources (
            source TEXT PRIMARY KEY,
            file_path TEXT,
            file_mtime_ns INTEGER,
            file_size INTEGER,
            synced_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_pri_store_style ON product_review_issues(store_name, style_key)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_pri_store_handle ON product_review_issues(store_name, handle)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_pri_issue ON product_review_issues(issue_code)")


def _sync_tdo_zero_rating_products_to_db() -> None:
    """Import zero-rating CSV into product_error.db when the CSV changes."""
    source = "tdo_zero_rating_products"
    path = TDO_ZERO_RATING_PRODUCTS_PATH
    if not path.exists():
        return

    stat = path.stat()
    try:
        conn = sqlite3.connect(str(PRODUCT_ERROR_DB_PATH), timeout=30.0)
        conn.row_factory = sqlite3.Row
        try:
            _ensure_product_review_issue_tables(conn)
            current = conn.execute(
                "SELECT file_mtime_ns, file_size FROM product_review_issue_sources WHERE source = ?",
                (source,),
            ).fetchone()
            if current and int(current["file_mtime_ns"] or 0) == stat.st_mtime_ns and int(current["file_size"] or 0) == stat.st_size:
                return

            source_signature = f"{stat.st_mtime_ns}:{stat.st_size}"
            rows_to_insert: list[tuple] = []
            with path.open(encoding="utf-8-sig", newline="") as f:
                for row in csv.DictReader(f):
                    try:
                        rating_count = int(float(str(row.get("Rating Count") or "0").strip() or "0"))
                    except ValueError:
                        rating_count = 0
                    try:
                        rating = float(str(row.get("Rating") or "0").strip() or "0")
                    except ValueError:
                        rating = 0.0
                    if rating_count > 0 or rating > 0:
                        continue

                    style = str(row.get("Style") or "").strip()
                    handle = str(row.get("Handle") or "").strip().lower()
                    product_link = str(row.get("Product Link") or "").strip()
                    if not handle:
                        handle = _handle_from_url_text(product_link)
                    rows_to_insert.append((
                        "TDO",
                        style,
                        _normalize_style_key(style),
                        str(row.get("Vendor") or "").strip(),
                        handle,
                        product_link,
                        rating,
                        rating_count,
                        "reviews_missing",
                        source,
                        source_signature,
                    ))

            conn.execute("BEGIN")
            conn.execute("DELETE FROM product_review_issues WHERE store_name = 'TDO' AND source = ?", (source,))
            conn.executemany(
                """
                INSERT INTO product_review_issues (
                    store_name, style, style_key, vendor, handle, product_link,
                    rating, rating_count, issue_code, source, source_signature
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                rows_to_insert,
            )
            conn.execute(
                """
                INSERT INTO product_review_issue_sources (source, file_path, file_mtime_ns, file_size, synced_at)
                VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(source) DO UPDATE SET
                    file_path = excluded.file_path,
                    file_mtime_ns = excluded.file_mtime_ns,
                    file_size = excluded.file_size,
                    synced_at = CURRENT_TIMESTAMP
                """,
                (source, str(path), stat.st_mtime_ns, stat.st_size),
            )
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
    except Exception as exc:
        print(f"[ProductPerformance] zero-rating reviews DB sync failed: {exc}")


def _load_tdo_zero_rating_issue_lookup() -> dict[str, dict[str, set[str]]]:
    """Lookup TDO review issue codes from product_error.db, syncing the CSV first if needed."""
    lookup: dict[str, dict[str, set[str]]] = {"style": {}, "handle": {}}
    _sync_tdo_zero_rating_products_to_db()

    if not PRODUCT_ERROR_DB_PATH.exists():
        return lookup
    try:
        conn = sqlite3.connect(str(PRODUCT_ERROR_DB_PATH), timeout=8.0)
        conn.row_factory = sqlite3.Row
        try:
            _ensure_product_review_issue_tables(conn)
            rows = conn.execute(
                """
                SELECT style_key, handle, issue_code
                  FROM product_review_issues
                 WHERE UPPER(COALESCE(store_name, '')) = 'TDO'
                   AND issue_code = 'reviews_missing'
                """
            ).fetchall()
        finally:
            conn.close()
    except Exception as exc:
        print(f"[ProductPerformance] zero-rating reviews DB lookup failed: {exc}")
        return lookup

    for row in rows:
        issue_code = str(row["issue_code"] or "").strip()
        if not issue_code:
            continue
        style_key = str(row["style_key"] or "").strip()
        if style_key:
            lookup["style"].setdefault(style_key, set()).add(issue_code)
        handle = str(row["handle"] or "").strip().lower()
        if handle:
            lookup["handle"].setdefault(handle, set()).add(issue_code)
    return lookup

def _attach_product_error_issues(
    headers: list[str],
    rows: list[dict],
    store: str,
    source_indices: list[int] | None = None,
) -> tuple[list[str], list[dict], list[int]]:
    if source_indices is None:
        source_indices = list(range(len(headers)))
    normalized = [header.strip().lower() for header in headers]
    date_idx = normalized.index("date created") if "date created" in normalized else -1
    issue_idx = normalized.index("issue code") if "issue code" in normalized else -1

    if issue_idx == -1:
        insert_idx = date_idx + 1 if date_idx != -1 else len(headers)
        headers = [*headers[:insert_idx], "Issue Code", *headers[insert_idx:]]
        source_indices = [*source_indices[:insert_idx], -1, *source_indices[insert_idx:]]
        issue_idx = insert_idx
    elif date_idx != -1 and issue_idx != date_idx + 1:
        header = headers.pop(issue_idx)
        source_index = source_indices.pop(issue_idx)
        if issue_idx < date_idx:
            date_idx -= 1
        issue_idx = date_idx + 1
        headers.insert(issue_idx, header)
        source_indices.insert(issue_idx, source_index)

    normalized = [header.strip().lower() for header in headers]
    admin_idx = normalized.index("admin link") if "admin link" in normalized else -1
    style_idx = normalized.index("style number") if "style number" in normalized else -1
    url_idx = normalized.index("product url") if "product url" in normalized else -1
    lookup = _load_product_error_issue_lookup(store)
    reviews_lookup = _load_tdo_zero_rating_issue_lookup() if (store or "").strip().upper() == "TDO" else {"style": {}, "handle": {}}

    for row in rows:
        values = list(row.get("values") or [])
        if len(values) < len(headers) - 1:
            values.extend([""] * (len(headers) - 1 - len(values)))
        if len(values) == len(headers) - 1:
            values.insert(issue_idx, "")
        elif len(values) > len(headers):
            values = values[:len(headers)]

        issue_codes: set[str] = set()
        if admin_idx != -1 and admin_idx < len(values):
            issue_codes.update(lookup["admin"].get(str(values[admin_idx] or "").strip().lower(), set()))
        if style_idx != -1 and style_idx < len(values):
            issue_codes.update(lookup["style"].get(_normalize_style_key(values[style_idx]), set()))
            issue_codes.update(reviews_lookup["style"].get(_normalize_style_key(values[style_idx]), set()))
        if url_idx != -1 and url_idx < len(values):
            issue_codes.update(reviews_lookup["handle"].get(_handle_from_url_text(str(values[url_idx] or "")), set()))
        values[issue_idx] = ", ".join(sorted(issue_codes))
        row["values"] = values

    return headers, rows, source_indices
def _append_product_error_db_rows(headers: list[str], rows: list[dict], store: str) -> list[dict]:
    """Append product_error.db rows for the selected store that are not already in the sheet."""
    db_path = PRODUCT_ERROR_DB_PATH
    if not db_path.exists():
        return rows

    normalized = [header.strip().lower() for header in headers]

    def header_idx(*names: str) -> int:
        for name in names:
            if name in normalized:
                return normalized.index(name)
        return -1

    style_idx = header_idx("style number", "style")
    vendor_idx = header_idx("vendor name", "vendor")
    image_idx = header_idx("dress image", "image")
    product_url_idx = header_idx("product url", "store link", "link")
    admin_idx = header_idx("admin link")
    date_idx = header_idx("date created", "synced at")
    issue_idx = header_idx("issue code")

    existing_keys: set[str] = set()
    for row in rows:
        values = row.get("values") or []
        admin = str(values[admin_idx] if 0 <= admin_idx < len(values) else "").strip().lower()
        style = _normalize_style_key(values[style_idx] if 0 <= style_idx < len(values) else "")
        if admin:
            existing_keys.add(f"admin:{admin}")
        elif style:
            existing_keys.add(f"style:{style}")

    store_key = (store or "").strip().upper()
    reviews_lookup = _load_tdo_zero_rating_issue_lookup() if store_key == "TDO" else {"style": {}, "handle": {}}
    try:
        conn = sqlite3.connect(str(db_path), timeout=8.0)
        conn.row_factory = sqlite3.Row
        try:
            db_rows = conn.execute(
                """
                SELECT product_name, sku, style, vendor, product_id, store_name, admin_link, store_link,
                       product_description, meta_description, image, meta_title, tags, synced_at
                  FROM product_errors
                 WHERE UPPER(COALESCE(store_name, '')) = ?
                 ORDER BY id DESC
                """,
                (store_key,),
            ).fetchall()
        finally:
            conn.close()
    except Exception as exc:
        print(f"[ProductPerformance] append product_error.db rows failed: {exc}")
        return rows

    next_sheet_row = max([int(row.get("sheet_row") or 0) for row in rows] or [0]) + 1
    appended: list[dict] = []
    for db_row in db_rows:
        issue_codes = sorted({
            issue_code
            for field, issue_code in PRODUCT_ERROR_FLAG_FIELDS.items()
            if str(db_row[field] or "").strip().lower() == "no"
        })
        admin = str(db_row["admin_link"] or "").strip()
        sku = str(db_row["sku"] or "").strip()
        product_id = str(db_row["product_id"] or "").strip()
        style = str(db_row["style"] or "").strip()
        if not style or not _is_valid_style_value(style):
            style = _extract_style_from_sku(sku)
        issue_codes_set = set(issue_codes)
        issue_codes_set.update(reviews_lookup["style"].get(_normalize_style_key(style), set()))
        issue_codes_set.update(reviews_lookup["handle"].get(_handle_from_url_text(str(db_row["store_link"] or "")), set()))
        issue_codes = sorted(issue_codes_set)
        dedupe_key = "db:" + "|".join([store_key, admin.lower(), product_id.lower(), sku.lower(), _normalize_style_key(style)])
        if dedupe_key in existing_keys:
            continue
        existing_keys.add(dedupe_key)

        values = [""] * len(headers)
        if style_idx != -1:
            values[style_idx] = style
        if vendor_idx != -1:
            values[vendor_idx] = str(db_row["vendor"] or "").strip()
        if product_url_idx != -1:
            values[product_url_idx] = str(db_row["store_link"] or "").strip()
        if admin_idx != -1:
            values[admin_idx] = admin
        if date_idx != -1:
            values[date_idx] = str(db_row["synced_at"] or "").strip()
        if issue_idx != -1:
            values[issue_idx] = ", ".join(issue_codes)
        # Dress image is a yes/no flag in product_error.db, so leave the image cell empty.
        if image_idx != -1:
            values[image_idx] = ""

        appended.append({"sheet_row": next_sheet_row, "values": values, "source": "product_error_db"})
        next_sheet_row += 1

    if appended:
        rows.extend(appended)
    return rows


def _normalize_style_key(value: str) -> str:
    """Uppercase, alphanumeric-only key so Style Numbers and SKUs match cleanly."""
    return re.sub(r"[^A-Z0-9]", "", str(value or "").upper())


def _extract_style_from_sku(sku: str) -> str:
    if not sku:
        return ""
    sku = sku.lstrip("#")
    parts = [p.strip() for p in sku.split("-") if p.strip()]
    if not parts:
        return ""
    first = parts[0]
    if len(first) <= 2 and first.isalpha() and first.isupper() and len(parts) > 1:
        return parts[1]
    return first


def _handle_from_url_text(url: str) -> str:
    """Extract the product handle from a storefront URL string (pure text, no network)."""
    match = re.search(r"/products/([^/?#]+)", url or "")
    return match.group(1).strip().lower() if match else ""


def _product_id_from_admin_link(link: str) -> str:
    """Extract the numeric Shopify product id from an admin link (pure text, no network)."""
    match = re.search(r"/products/(\d+)", link or "")
    return match.group(1) if match else ""


def _load_product_lookup_from_data_db(store: str) -> dict[str, dict[str, dict]]:
    """Build lookup maps from local data.db (products + dashboard tables). Read-only,
    zero network calls.

    Returns three maps: 'style' (normalized style/sku keys), 'handle' (storefront URL
    handles), 'pid' (Shopify product ids). Each entry holds vendor, image, and style,
    merged field-by-field with rows from the selected store taking priority.
    """
    maps: dict[str, dict[str, dict]] = {"style": {}, "handle": {}, "pid": {}, "vendor": {}}
    store_key = (store or "").strip().upper()

    def merge(kind: str, key: str, vendor: str, image: str, style: str, store_match: bool) -> None:
        if not key:
            return
        entry = maps[kind].setdefault(key, {
            "vendor": "", "image": "", "style": "",
            "vendor_sm": False, "image_sm": False, "style_sm": False,
        })
        for field, value in (("vendor", vendor), ("image", image), ("style", style)):
            if not value:
                continue
            sm_field = f"{field}_sm"
            if not entry[field] or (store_match and not entry[sm_field]):
                entry[field] = value
                entry[sm_field] = store_match

        vendor_key = _normalize_style_key(vendor)
        if vendor_key:
            vendor_entry = maps["vendor"].setdefault(vendor_key, {"vendor": vendor, "vendor_sm": store_match})
            if store_match and not vendor_entry.get("vendor_sm"):
                vendor_entry["vendor"] = vendor
                vendor_entry["vendor_sm"] = True

    try:
        conn = sqlite3.connect(settings.DATA_DB_PATH, timeout=8.0)
        conn.row_factory = sqlite3.Row
        try:
            product_rows = conn.execute(
                """
                SELECT sku, handle, product_id, store_name, vendor, image_url
                  FROM products
                """
            ).fetchall()
            dashboard_rows = conn.execute(
                """
                SELECT style, vendor, image_url,
                       tdo_product_id, wdo_product_id, kos_product_id, im_product_id,
                       tdo_store_link, wdo_store_link, kos_store_link, im_store_link
                  FROM dashboard
                """
            ).fetchall()
        finally:
            conn.close()
    except Exception:
        return maps

    # ── Source 1: products table (sku / handle / product_id keys) ──
    for row in product_rows:
        vendor = str(row["vendor"] or "").strip()
        image = str(row["image_url"] or "").strip()
        if not vendor and not image:
            continue
        store_match = str(row["store_name"] or "").strip().upper() == store_key

        sku = str(row["sku"] or "").strip()
        if sku:
            base_style = _extract_style_from_sku(sku)
            parts = [p.strip() for p in sku.split("-") if p.strip()]
            
            # Generate appropriate lookup keys
            keys = {_normalize_style_key(sku)}
            if base_style:
                keys.add(_normalize_style_key(base_style))
                
            first = parts[0] if parts else ""
            is_prefix = len(first) <= 2 and first.isalpha() and first.isupper()
            if is_prefix and len(parts) > 1:
                # Add key for: prefix + style_number (e.g. DRM9355P)
                keys.add(_normalize_style_key(first + "-" + parts[1]))
            elif len(parts) >= 2:
                # Add key for: first_part + second_part (e.g. 1249-Black)
                keys.add(_normalize_style_key(parts[0] + "-" + parts[1]))
                
            for key in keys:
                merge("style", key, vendor, image, base_style, store_match)
        else:
            base_style = ""

        handle = str(row["handle"] or "").strip().lower()
        if handle:
            merge("handle", handle, vendor, image, base_style, store_match)

        product_id = str(row["product_id"] or "").strip()
        if product_id:
            merge("pid", product_id, vendor, image, base_style, store_match)

    # ── Source 2: dashboard table (style / store-link handle / per-store pid keys) ──
    store_prefixes = ("tdo", "wdo", "kos", "im")
    for row in dashboard_rows:
        vendor = str(row["vendor"] or "").strip()
        image = str(row["image_url"] or "").strip()
        style = str(row["style"] or "").strip()
        if not vendor and not image:
            continue

        if style and not style.startswith("#"):
            merge("style", _normalize_style_key(style), vendor, image, style, True)

        for prefix in store_prefixes:
            store_match = prefix.upper() == store_key
            handle = _handle_from_url_text(str(row[f"{prefix}_store_link"] or ""))
            if handle:
                merge("handle", handle, vendor, image, style, store_match)
            pid = str(row[f"{prefix}_product_id"] or "").strip()
            if pid and pid.isdigit():
                merge("pid", pid, vendor, image, style, store_match)

    return maps


async def _hydrate_product_performance_data(headers: list[str], rows: list[dict], store: str = "TDO") -> None:
    """Fill missing Style Number / Vendor Name / Dress Image from local data.db.

    3-layer local matching, in order: Style Number → sku/dashboard.style,
    Product URL handle → products.handle / dashboard store links,
    Admin Link product id → products.product_id / dashboard per-store ids.
    Purely local DB reads — no network calls, no row cap.
    """
    normalized = [header.strip().lower() for header in headers]
    image_idx = normalized.index("dress image") if "dress image" in normalized else -1
    style_idx = normalized.index("style number") if "style number" in normalized else -1
    vendor_idx = normalized.index("vendor") if "vendor" in normalized else (normalized.index("vendor name") if "vendor name" in normalized else -1)
    url_idx = normalized.index("product url") if "product url" in normalized else -1
    admin_idx = normalized.index("admin link") if "admin link" in normalized else -1

    if image_idx == -1 and vendor_idx == -1 and style_idx == -1:
        return

    def _is_blank(value: str) -> bool:
        stripped = value.strip()
        return not stripped or stripped in {"-", "N/A", "n/a"}

    def _cell(values: list[str], idx: int) -> str:
        return values[idx] if 0 <= idx < len(values) else ""

    # ── Pass 1: collect ALL rows missing style/vendor/image (no row cap) ──
    needy: list[list[str]] = []
    for row in rows:
        values = row.get("values") or []
        needs_image = image_idx != -1 and _is_blank(_cell(values, image_idx))
        needs_vendor = vendor_idx != -1 and _is_blank(_cell(values, vendor_idx))
        needs_style = style_idx != -1 and len(_cell(values, style_idx).strip()) <= 1
        if needs_image or needs_vendor or needs_style:
            needy.append(values)

    if not needy:
        return

    # ── Pass 2: one local read of data.db, then fill everything in memory ──
    maps = _load_product_lookup_from_data_db(store)
    if not any(maps.values()):
        return

    for values in needy:
        # Resolve candidates in priority order: style → URL handle → admin-link pid
        candidates = []
        style_key = _normalize_style_key(_cell(values, style_idx)) if style_idx != -1 else ""
        if style_key:
            candidates.append(maps["style"].get(style_key))
        if url_idx != -1:
            handle = _handle_from_url_text(_cell(values, url_idx))
            if handle:
                candidates.append(maps["handle"].get(handle))
        if admin_idx != -1:
            pid = _product_id_from_admin_link(_cell(values, admin_idx))
            if pid:
                candidates.append(maps["pid"].get(pid))

        vendor = image_url = style_val = ""
        for candidate in candidates:
            if not candidate:
                continue
            vendor = vendor or candidate.get("vendor", "")
            image_url = image_url or candidate.get("image", "")
            style_val = style_val or candidate.get("style", "")

        if image_idx != -1 and image_url:
            while len(values) <= image_idx:
                values.append("")
            if _is_blank(values[image_idx]):
                values[image_idx] = image_url
        if vendor_idx != -1 and vendor:
            while len(values) <= vendor_idx:
                values.append("")
            if _is_blank(values[vendor_idx]):
                values[vendor_idx] = vendor
        if style_idx != -1 and style_val:
            while len(values) <= style_idx:
                values.append("")
            if len(values[style_idx].strip()) <= 1:
                values[style_idx] = style_val



KOS_SKU_CHECK_SHEET_ID = "1q6Kd_WZ-oHpXEhKnNOkMrelUWBIqMISHpwe3NmNZgWs"
KOS_SKU_SUMMARY_GID = 1312464743
KOS_SKU_DETAIL_TABS = ["Missing SKUs", "Status & Channel Errors", "Reverse Discrepancies"]


def _parse_gviz_json(text: str, callback_name: str) -> dict:
    import json

    text = (text or "").strip()
    prefix = f"/*O_o*/\n{callback_name}("
    if text.startswith(prefix) and text.endswith(");"):
        text = text[len(prefix):-2]
    else:
        start = text.find("(")
        end = text.rfind(");")
        if start < 0 or end < 0:
            raise ValueError("Sheet response parse failed")
        text = text[start + 1:end]
    return json.loads(text)


def _table_rows_from_gviz_payload(payload: dict) -> list[list[str]]:
    table = payload.get("table") or {}
    col_count = len(table.get("cols") or [])
    rows: list[list[str]] = []
    for row in table.get("rows") or []:
        cells = row.get("c") or []
        values: list[str] = []
        for col_index in range(col_count):
            cell = cells[col_index] if col_index < len(cells) else None
            values.append(str((cell or {}).get("f") or (cell or {}).get("v") or "").strip())
        while values and not values[-1]:
            values.pop()
        if any(values):
            rows.append(values)
    return rows


def _normalize_sheet_header(value: str, fallback: str) -> str:
    text = str(value or "").strip()
    return text if text else fallback


def _extract_kos_summary(raw_rows: list[list[str]]) -> dict:
    title = raw_rows[0][0] if raw_rows and raw_rows[0] else "KOS SKU Check"
    last_run = raw_rows[0][1] if raw_rows and len(raw_rows[0]) > 1 else ""

    catalog_stats: list[dict] = []
    finding_summary: list[dict] = []

    def find_row(label: str) -> int:
        needle = label.lower()
        for idx, row in enumerate(raw_rows):
            if row and str(row[0]).strip().lower() == needle:
                return idx
        return -1
    def build_section_headers(row: list[str], expected: list[str]) -> list[str]:
        headers: list[str] = []
        width = max(len(row), len(expected))
        for idx in range(width):
            cell = row[idx] if idx < len(row) else ""
            fallback = expected[idx] if idx < len(expected) else f"Column {idx + 1}"
            headers.append(_normalize_sheet_header(cell, fallback))
        return headers

    catalog_headers = ["Store", "Total SKUs", "Active SKUs", "Inactive/Draft", "Allowed Vendors"]
    finding_headers = ["Error Category", "WDO", "KOS Couture", "Immediate Apparel", "Total"]

    catalog_idx = find_row("CATALOG STATS")
    if catalog_idx != -1 and catalog_idx + 1 < len(raw_rows):
        headers = build_section_headers(raw_rows[catalog_idx + 1], catalog_headers)
        for row in raw_rows[catalog_idx + 2:]:
            first_cell = str(row[0] if row else "").strip().upper()
            if not row or not row[0].strip() or first_cell == "AUDIT FINDINGS SUMMARY":
                break
            catalog_stats.append({headers[i]: (row[i] if i < len(row) else "") for i in range(len(headers))})

    findings_idx = find_row("AUDIT FINDINGS SUMMARY")
    if findings_idx != -1 and findings_idx + 1 < len(raw_rows):
        headers = build_section_headers(raw_rows[findings_idx + 1], finding_headers)
        for row in raw_rows[findings_idx + 2:]:
            if not row or not row[0].strip():
                break
            finding_summary.append({headers[i]: (row[i] if i < len(row) else "") for i in range(len(headers))})

    total_findings = 0
    for row in finding_summary:
        try:
            total_findings += int(float(str(row.get("Total") or "0").replace(",", "")))
        except ValueError:
            pass

    return {
        "title": title,
        "last_run": last_run,
        "catalog_stats": catalog_stats,
        "finding_summary": finding_summary,
        "kpis": [
            {"label": "Catalog Stores", "value": len(catalog_stats)},
            {"label": "Total Findings", "value": total_findings},
            {"label": "Audit Categories", "value": len(finding_summary)},
        ],
    }


def _extract_kos_detail_rows(sheet_name: str, raw_rows: list[list[str]]) -> tuple[list[str], list[dict]]:
    header_idx = -1
    for idx, row in enumerate(raw_rows):
        non_empty = [cell for cell in row if str(cell).strip()]
        first = str(row[0] if row else "").strip().lower()
        if len(non_empty) >= 2 and first not in {"multi-store sku audit", "last run"}:
            header_idx = idx
            break
    if header_idx == -1:
        return [], []

    headers = [_normalize_sheet_header(cell, f"Column {i + 1}") for i, cell in enumerate(raw_rows[header_idx])]
    rows: list[dict] = []
    for row_number, row in enumerate(raw_rows[header_idx + 1:], start=header_idx + 2):
        if not any(str(cell).strip() for cell in row):
            continue
        values = {headers[i]: (row[i] if i < len(row) else "") for i in range(len(headers))}
        rows.append({"source_sheet": sheet_name, "sheet_row": row_number, "values": values})
    return headers, rows


@router.get("/kos-sku-check")
async def get_kos_sku_check(force: bool = Query(False), user: dict = Depends(require_section("seo"))):
    import httpx
    from urllib.parse import quote

    cache_key = "kos_sku_check:v4"
    if not force:
        cached = cache_get(cache_key)
        if isinstance(cached, dict):
            return cached

    async def fetch_tab(sheet_name: str | None = None, gid: int | None = None) -> list[list[str]]:
        callback_name = "kosSkuSheet"
        if gid is not None:
            selector = f"gid={gid}"
        else:
            selector = f"sheet={quote(str(sheet_name or ''))}"
        url = (
            f"https://docs.google.com/spreadsheets/d/{KOS_SKU_CHECK_SHEET_ID}/gviz/tq"
            f"?{selector}&headers=0&tqx=responseHandler:{callback_name};out:json"
        )
        async with httpx.AsyncClient(timeout=45.0, follow_redirects=True) as client:
            response = await client.get(url)
            response.raise_for_status()
        return _table_rows_from_gviz_payload(_parse_gviz_json(response.text, callback_name))

    summary_rows = await fetch_tab(gid=KOS_SKU_SUMMARY_GID)
    summary = _extract_kos_summary(summary_rows)

    combined_headers: list[str] = ["Source Sheet", "Sheet Row"]
    combined_rows: list[dict] = []
    errors: list[str] = []
    for tab_name in KOS_SKU_DETAIL_TABS:
        try:
            result = await fetch_tab(sheet_name=tab_name)
        except Exception as exc:
            message = str(exc) or exc.__class__.__name__
            errors.append(f"{tab_name}: {message}")
            continue
        headers, rows = _extract_kos_detail_rows(tab_name, result)
        for header in headers:
            if header not in combined_headers:
                combined_headers.append(header)
        combined_rows.extend(rows)

    payload = {
        "spreadsheet_id": KOS_SKU_CHECK_SHEET_ID,
        "source_url": f"https://docs.google.com/spreadsheets/d/{KOS_SKU_CHECK_SHEET_ID}/edit?gid={KOS_SKU_SUMMARY_GID}#gid={KOS_SKU_SUMMARY_GID}",
        "summary": summary,
        "combined_headers": combined_headers,
        "combined_rows": combined_rows,
        "detail_tabs": KOS_SKU_DETAIL_TABS,
        "errors": errors,
    }
    cache_set(cache_key, payload, ttl=10 * 60)
    return payload
