"""
ShipStation summary sheet reader.

Reads the Google Sheet summary tab directly and returns a UI-friendly shape
without relying on brittle column names.
"""
from __future__ import annotations

import os
import json
import re
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from config import settings
from services.sheets import get_sheet_title_by_gid, get_sheet_titles, read_sheet

SUMMARY_CACHE_KEY = "warehouse:shipping_summary_sheet:v1"
SUMMARY_CACHE_TTL_SECONDS = 10 * 60


def _clean_cell(value: Any) -> str:
    return str(value or "").strip()


def _trim_row(row: list[Any]) -> list[str]:
    cells = [_clean_cell(cell) for cell in row]
    while cells and not cells[-1]:
        cells.pop()
    return cells


def _nonempty_count(row: list[str]) -> int:
    return sum(1 for cell in row if cell)


def _unique_headers(row: list[str]) -> list[str]:
    seen: dict[str, int] = {}
    headers: list[str] = []
    for idx, cell in enumerate(row):
        base = cell or f"Column {idx + 1}"
        key = base
        seen[key] = seen.get(key, 0) + 1
        if seen[key] > 1:
            key = f"{base} {seen[base]}"
        headers.append(key)
    return headers


def _looks_like_header(row: list[str], next_row: list[str] | None) -> bool:
    if _nonempty_count(row) < 2 or not next_row:
        return False
    if _nonempty_count(next_row) < 2:
        return False
    # Summary sheets often have two-column metric/value rows. Treat rows with
    # three or more populated cells as tables, and keep metric/value as cards.
    return _nonempty_count(row) >= 3


def _row_to_object(headers: list[str], row: list[str]) -> dict[str, str]:
    return {header: row[idx] if idx < len(row) else "" for idx, header in enumerate(headers)}


def _resolve_sheet_title(spreadsheet_id: str, preferred_title: str) -> str | None:
    preferred = preferred_title.strip().lower()
    if not preferred:
        return None
    for title in get_sheet_titles(spreadsheet_id):
        if title.strip().lower() == preferred:
            return title
    return None


def _read_table_tab(spreadsheet_id: str, preferred_title: str) -> dict[str, Any] | None:
    sheet_title = _resolve_sheet_title(spreadsheet_id, preferred_title)
    if not sheet_title:
        return None

    raw_rows = read_sheet(spreadsheet_id, f"'{sheet_title}'!A1:AZ5000")
    rows = [_trim_row(row) for row in raw_rows]
    rows = [row for row in rows if _nonempty_count(row) > 0]
    if not rows:
        return {"title": sheet_title, "headers": [], "rows": []}

    header_idx = 0
    while header_idx < len(rows) and _nonempty_count(rows[header_idx]) < 2:
        header_idx += 1
    if header_idx >= len(rows):
        return {"title": sheet_title, "headers": [], "rows": []}

    headers = _unique_headers(rows[header_idx])
    table_rows = [
        _row_to_object(headers, row)
        for row in rows[header_idx + 1:]
        if _nonempty_count(row) > 0
    ]
    return {"title": sheet_title, "headers": headers, "rows": table_rows}


def _is_section_heading(row: list[str], next_row: list[str] | None = None) -> bool:
    populated = [cell for cell in row if cell]
    if len(populated) != 1:
        return False
    title = populated[0]
    if len(title) < 4:
        return False
    if not any(ch.isalpha() for ch in title):
        return False
    return title.upper() == title


def _is_inline_section_header(row: list[str]) -> bool:
    if _nonempty_count(row) < 3:
        return False
    first = next((cell for cell in row if cell), "")
    return len(first) >= 4 and any(ch.isalpha() for ch in first) and first.upper() == first


def _is_metric_row(row: list[str]) -> bool:
    populated = [cell for cell in row if cell]
    return len(populated) == 2


def _metric_from_row(row: list[str]) -> dict[str, str]:
    populated = [cell for cell in row if cell]
    return {"label": populated[0], "value": populated[1]}


def _extract_sections(rows: list[list[str]]) -> tuple[list[dict[str, str]], list[dict[str, Any]], list[list[str]], list[dict[str, Any]]]:
    metrics: list[dict[str, str]] = []
    tables: list[dict[str, Any]] = []
    loose_rows: list[list[str]] = []
    sections: list[dict[str, Any]] = []

    title = rows[0][0] if rows and _nonempty_count(rows[0]) == 1 else ""
    start_idx = 1 if title else 0
    i = start_idx
    while i < len(rows):
        row = rows[i]
        next_row = rows[i + 1] if i + 1 < len(rows) else None

        if _is_inline_section_header(row):
            section_title = next(cell for cell in row if cell)
            headers = _unique_headers(row)
            data_start = i + 1
            data_end = data_start
            while data_end < len(rows):
                probe = rows[data_end]
                probe_next = rows[data_end + 1] if data_end + 1 < len(rows) else None
                if _is_section_heading(probe, probe_next) or _is_inline_section_header(probe):
                    break
                data_end += 1
            table_rows = [_row_to_object(headers, r) for r in rows[data_start:data_end] if _nonempty_count(r) > 0]
            table = {"title": section_title, "headers": headers, "rows": table_rows}
            tables.append(table)
            sections.append({"type": "table", **table})
            i = data_end
            continue

        if not _is_section_heading(row, next_row):
            populated = [cell for cell in row if cell]
            if len(populated) == 2:
                metric = _metric_from_row(row)
                metrics.append(metric)
                sections.append({"type": "kpis", "title": metric["label"], "metrics": [metric]})
            elif populated:
                loose_rows.append(row)
            i += 1
            continue

        section_title = next(cell for cell in row if cell)
        header = rows[i + 1] if i + 1 < len(rows) else []
        data_start = i + 2
        data_end = data_start
        while data_end < len(rows) and not _is_section_heading(rows[data_end], rows[data_end + 1] if data_end + 1 < len(rows) else None):
            data_end += 1
        data_rows = rows[data_start:data_end]

        section_metrics: list[dict[str, str]] = []
        section_table_rows = data_rows
        if all(_is_metric_row(r) for r in data_rows if _nonempty_count(r) > 0):
            section_metrics = [_metric_from_row(r) for r in data_rows if _nonempty_count(r) > 0]
            metrics.extend(section_metrics)
            sections.append({"type": "kpis", "title": section_title, "metrics": section_metrics})
        elif _nonempty_count(header) >= 2:
            headers = _unique_headers(header)
            table_rows = [_row_to_object(headers, r) for r in section_table_rows if _nonempty_count(r) > 0]
            table = {"title": section_title, "headers": headers, "rows": table_rows}
            tables.append(table)
            sections.append({"type": "table", **table})
        else:
            loose_rows.append(row)

        i = data_end

    return metrics, tables, loose_rows, sections
def _enrich_with_images(tab: dict[str, Any]) -> None:
    """Add image_url to each OOS row by looking up product images via SKU."""
    headers = tab.get("headers", [])
    rows = tab.get("rows", [])
    sku_key = next((h for h in headers if h.strip().upper() == "SKU"), None)
    if not sku_key:
        return

    # Collect all candidate style numbers from SKUs
    style_set: set[str] = set()
    sku_list: list[str] = []
    for row in rows:
        sku = (row.get(sku_key) or "").strip()
        if not sku:
            continue
        sku_list.append(sku)
        # Try standard extraction: STYLE-COLOR-SIZE
        style = sku.split("-")[0].strip()
        if style:
            style_set.add(style)
        # Also try rsplit for SKUs where color has no preceding dash
        # e.g. "#PL9602#14958 Bronze-XS" → rsplit → "#PL9602#14958 Bronze"
        parts = sku.rsplit("-", 2)
        if len(parts) >= 2:
            alt = parts[0].strip()
            if alt and alt != style:
                style_set.add(alt)
        # Clean # prefix from candidates
        for s in list(style_set):
            cleaned = s.lstrip("#").split("#")[0].strip()
            if cleaned and cleaned != s:
                style_set.add(cleaned)

    if not style_set:
        return

    image_map: dict[str, str] = {}

    # 1) Try data.db dashboard.image_url first
    try:
        db_path = settings.DATA_DB_PATH
        if db_path and os.path.exists(db_path):
            conn = sqlite3.connect(db_path)
            c = conn.cursor()
            ph = ",".join("?" for _ in style_set)
            c.execute(f"SELECT style, image_url FROM dashboard WHERE style IN ({ph})", list(style_set))
            for style, url in c.fetchall():
                if url and style not in image_map:
                    image_map[style] = url
            conn.close()
    except Exception as exc:
        print(f"[ShippingSummary] data.db image lookup failed: {exc}")

    # 2) Try app.db product_images via product_variants join (by style_number)
    missing = style_set - set(image_map.keys())
    if missing:
        try:
            app_path = settings.DB_PATH
            if app_path and os.path.exists(app_path):
                conn = sqlite3.connect(app_path)
                c = conn.cursor()
                ph = ",".join("?" for _ in missing)
                c.execute(
                    f"""
                    SELECT DISTINCT pv.style_number, pi.src
                    FROM product_variants pv
                    JOIN product_images pi ON pi.product_id = pv.product_id AND pi.store_name = pv.store_name
                    WHERE pv.style_number IN ({ph}) AND pi.src IS NOT NULL AND pi.src != ''
                    ORDER BY pi.position
                    """,
                    list(missing),
                )
                for style, src in c.fetchall():
                    if src and style not in image_map:
                        image_map[style] = src
                conn.close()
        except Exception as exc:
            print(f"[ShippingSummary] app.db image lookup (style) failed: {exc}")

    # 3) Try exact SKU match in product_variants (catches unusual SKU formats)
    unmatched_skus = [s for s in sku_list if not any(s.startswith(k) or k in s for k in image_map)]
    if unmatched_skus:
        try:
            app_path = settings.DB_PATH
            if app_path and os.path.exists(app_path):
                conn = sqlite3.connect(app_path)
                c = conn.cursor()
                ph = ",".join("?" for _ in unmatched_skus)
                c.execute(
                    f"""
                    SELECT DISTINCT pv.sku, pi.src
                    FROM product_variants pv
                    JOIN product_images pi ON pi.product_id = pv.product_id AND pi.store_name = pv.store_name
                    WHERE pv.sku IN ({ph}) AND pi.src IS NOT NULL AND pi.src != ''
                    LIMIT 1
                    """,
                    unmatched_skus,
                )
                for match_sku, src in c.fetchall():
                    image_map[match_sku] = src
                conn.close()
        except Exception as exc:
            print(f"[ShippingSummary] app.db image lookup (sku) failed: {exc}")

    # Attach image_url header & data to rows
    if image_map and "image_url" not in headers:
        headers.append("image_url")
    for row in rows:
        sku = (row.get(sku_key) or "").strip()
        if not sku:
            continue
        # Try exact SKU match first, then style-based matches
        if sku in image_map:
            row["image_url"] = image_map[sku]
            continue
        for candidate in (sku.split("-")[0].strip(), sku.rsplit("-", 2)[0].strip()):
            while candidate:
                if candidate in image_map:
                    row["image_url"] = image_map[candidate]
                    break
                # Try removing # prefix
                cleaned = candidate.lstrip("#").split("#")[0].strip()
                if cleaned and cleaned != candidate and cleaned in image_map:
                    row["image_url"] = image_map[cleaned]
                    break
                break


def _enrich_with_images_v2(tab: dict[str, Any]) -> None:
    """Add product metadata to OOS rows using SKU, title, product URL, and admin product ID."""
    headers = tab.get("headers", [])
    rows = tab.get("rows", [])
    sku_key = next((h for h in headers if h.strip().upper() == "SKU"), None)
    if not sku_key:
        return

    def handle_from_url(url: str) -> str:
        if not url:
            return ""
        # Remove query parameters and trailing slash
        url_clean = url.split("?")[0].strip().rstrip("/")
        parts = url_clean.split("/products/")
        if len(parts) >= 2:
            return parts[-1].strip()
        return url_clean.split("/")[-1].strip()

    def candidates_for(row: dict[str, str]) -> list[str]:
        sku = (row.get(sku_key) or "").replace("*", "").strip()
        title = row.get("Product Title") or ""
        candidates: list[str] = []
        if sku:
            candidates.extend([sku, sku.split("-")[0].strip()])
            last_dash = sku.rfind("-")
            if last_dash > 0:
                candidates.append(sku[:last_dash].strip())
            if " " in sku:
                candidates.append(sku.split(" ")[0].strip())
        candidates.extend(re.findall(r"\b[A-Z]{0,4}\d{3,6}\b", title, flags=re.I))
        for item in list(candidates):
            cleaned = item.lstrip("#").split("#")[0].strip()
            if cleaned and cleaned != item:
                candidates.append(cleaned)
        seen: set[str] = set()
        return [item for item in candidates if item and not (item.lower() in seen or seen.add(item.lower()))]

    styles: set[str] = set()
    skus: set[str] = set()
    product_ids: set[str] = set()
    product_urls: set[str] = set()
    for row in rows:
        sku = (row.get(sku_key) or "").strip()
        if sku:
            skus.add(sku)
        styles.update(candidates_for(row))
        product_url = (row.get("Product Page") or "").strip().rstrip("/")
        if product_url:
            product_urls.add(product_url)
        admin_match = re.search(r"/products/(\d+)", row.get("Admin Link") or "")
        if admin_match:
            product_ids.add(admin_match.group(1))

    image_map: dict[str, str] = {}
    product_id_images: dict[str, str] = {}
    product_url_images: dict[str, str] = {}
    metadata_map: dict[str, dict[str, str]] = {}
    product_id_metadata: dict[str, dict[str, str]] = {}
    product_url_metadata: dict[str, dict[str, str]] = {}

    try:
        db_path = settings.DATA_DB_PATH
        if db_path and os.path.exists(db_path):
            conn = sqlite3.connect(db_path)
            c = conn.cursor()

            # 1. Query products table first for vendor, tags, and image_url
            clauses = []
            params = []

            # Match by exact SKUs
            if skus:
                ph = ",".join("?" for _ in skus)
                clauses.append(f"sku IN ({ph})")
                params.extend(skus)

            # Match by Product IDs
            if product_ids:
                ph = ",".join("?" for _ in product_ids)
                clauses.append(f"product_id IN ({ph})")
                params.extend(list(product_ids))

            # Match by Handle
            handles = {handle_from_url(url) for url in product_urls if handle_from_url(url)}
            if handles:
                ph = ",".join("?" for _ in handles)
                clauses.append(f"handle IN ({ph})")
                params.extend(list(handles))

            # Style fallback (sku = STYLE, STYLE-..., ...#STYLE#...). This used to be
            # three OR'd LIKE terms per style in one query; ~600 styles exceeded
            # SQLite's expression depth limit (1000), the query failed and every
            # vendor/tag stayed blank. One sku scan matched in Python is O(n).
            product_rows = []
            if clauses:
                c.execute(f"SELECT product_id, handle, sku, vendor, tags, image_url FROM products WHERE {' OR '.join(clauses)}", params)
                product_rows.extend(c.fetchall())
            wanted_styles = {str(style).strip().upper() for style in styles if str(style).strip()}
            if wanted_styles:
                c.execute("SELECT product_id, handle, sku, vendor, tags, image_url FROM products WHERE sku IS NOT NULL AND sku != ''")
                for product_row in c.fetchall():
                    sku_upper = str(product_row[2]).upper()
                    if sku_upper.split("-", 1)[0] in wanted_styles or any(part in wanted_styles for part in sku_upper.split("#")[1:-1]):
                        product_rows.append(product_row)
            if product_rows:
                for pid, handle, matched_sku, vendor_name, product_tags, img_url in product_rows:
                    metadata = {
                        "vendor": str(vendor_name or "").strip(),
                        "tags": str(product_tags or "").strip(),
                    }
                    has_meta = bool(vendor_name or product_tags)

                    # Map by Product ID
                    if pid:
                        pid_str = str(pid)
                        if has_meta:
                            product_id_metadata[pid_str] = metadata
                        if img_url:
                            product_id_images[pid_str] = img_url

                    # Map by Handle
                    if handle:
                        handle_str = str(handle)
                        if has_meta:
                            product_url_metadata[handle_str] = metadata
                        if img_url:
                            product_url_images[handle_str] = img_url

                    # Map by SKU
                    if matched_sku:
                        key = str(matched_sku)
                        if has_meta:
                            metadata_map[key] = metadata
                        if img_url:
                            image_map[key] = img_url

                        # Map by Style Prefix
                        style_cand = key.split("-")[0].strip()
                        if style_cand:
                            if has_meta and style_cand not in metadata_map:
                                metadata_map[style_cand] = metadata
                            if img_url and style_cand not in image_map:
                                image_map[style_cand] = img_url

                        # Handle '#' style formats
                        if '#' in key:
                            parts = [p.strip() for p in key.split('#') if p.strip()]
                            if parts:
                                base_style = parts[0]
                                if has_meta and base_style not in metadata_map:
                                    metadata_map[base_style] = metadata
                                if img_url and base_style not in image_map:
                                    image_map[base_style] = img_url

            # 2. Query dashboard table as fallback for links, product IDs, and unmatched styles
            clauses: list[str] = []
            params: list[str] = []
            if styles:
                ph = ",".join("?" for _ in styles)
                clauses.append(f"style IN ({ph})")
                params.extend(styles)
            if product_ids:
                ph = ",".join("?" for _ in product_ids)
                clauses.append(f"(tdo_product_id IN ({ph}) OR wdo_product_id IN ({ph}) OR kos_product_id IN ({ph}) OR im_product_id IN ({ph}))")
                params.extend(list(product_ids) * 4)
            if product_urls:
                ph = ",".join("?" for _ in product_urls)
                clauses.append(f"(RTRIM(tdo_store_link, '/') IN ({ph}) OR RTRIM(wdo_store_link, '/') IN ({ph}) OR RTRIM(kos_store_link, '/') IN ({ph}) OR RTRIM(im_store_link, '/') IN ({ph}))")
                params.extend(list(product_urls) * 4)
            if clauses:
                c.execute(
                    f"""
                    SELECT style, image_url, tdo_product_id, wdo_product_id, kos_product_id, im_product_id,
                           RTRIM(tdo_store_link, '/'), RTRIM(wdo_store_link, '/'), RTRIM(kos_store_link, '/'), RTRIM(im_store_link, '/'),
                           vendor, tags
                    FROM dashboard
                    WHERE {" OR ".join(clauses)}
                    """,
                    params,
                )
                for result in c.fetchall():
                    style, image_url = result[0], result[1]
                    metadata = {
                        "vendor": str(result[10] or "").strip(),
                        "tags": str(result[11] or "").strip(),
                    }
                    if style:
                        style_str = str(style)
                        if image_url and style_str not in image_map:
                            image_map[style_str] = image_url
                        if (metadata["vendor"] or metadata["tags"]) and style_str not in metadata_map:
                            metadata_map[style_str] = metadata
                    for product_id in result[2:6]:
                        if product_id:
                            pid_str = str(product_id)
                            if image_url and pid_str not in product_id_images:
                                product_id_images[pid_str] = image_url
                            if (metadata["vendor"] or metadata["tags"]) and pid_str not in product_id_metadata:
                                product_id_metadata[pid_str] = metadata
                    for product_url in result[6:10]:
                        if product_url:
                            purl_str = str(product_url).rstrip("/")
                            if image_url and purl_str not in product_url_images:
                                product_url_images[purl_str] = image_url
                            if (metadata["vendor"] or metadata["tags"]) and purl_str not in product_url_metadata:
                                product_url_metadata[purl_str] = metadata
            conn.close()
    except Exception as exc:
        print(f"[ShippingSummary] data.db product metadata lookup v2 failed: {exc}")

    missing_styles = styles - set(image_map.keys())
    if missing_styles:
        try:
            app_path = settings.DB_PATH
            if app_path and os.path.exists(app_path):
                conn = sqlite3.connect(app_path)
                c = conn.cursor()
                ph = ",".join("?" for _ in missing_styles)
                c.execute(
                    f"""
                    SELECT DISTINCT pv.style_number, pi.src
                    FROM product_variants pv
                    JOIN product_images pi ON pi.product_id = pv.product_id AND pi.store_name = pv.store_name
                    WHERE pv.style_number IN ({ph}) AND pi.src IS NOT NULL AND pi.src != ''
                    ORDER BY pi.position
                    """,
                    list(missing_styles),
                )
                for style, src in c.fetchall():
                    if src and style not in image_map:
                        image_map[style] = src
                conn.close()
        except Exception as exc:
            print(f"[ShippingSummary] app.db image lookup v2 style failed: {exc}")

    if skus:
        try:
            app_path = settings.DB_PATH
            if app_path and os.path.exists(app_path):
                conn = sqlite3.connect(app_path)
                c = conn.cursor()
                ph = ",".join("?" for _ in skus)
                c.execute(
                    f"""
                    SELECT DISTINCT pv.sku, pi.src
                    FROM product_variants pv
                    JOIN product_images pi ON pi.product_id = pv.product_id AND pi.store_name = pv.store_name
                    WHERE pv.sku IN ({ph}) AND pi.src IS NOT NULL AND pi.src != ''
                    ORDER BY pi.position
                    """,
                    list(skus),
                )
                for sku, src in c.fetchall():
                    if src:
                        image_map[sku] = src
                conn.close()
        except Exception as exc:
            print(f"[ShippingSummary] app.db image lookup v2 sku failed: {exc}")

    # NOTE: _og_image_from_page HTTP scraping intentionally removed.
    # It made one synchronous HTTP request per OOS product page URL which added
    # 1–3 s per item and was the biggest contributor to slow page loads.
    # DB lookups above (data.db + app.db) cover the vast majority of images.
    page_images: dict[str, str] = {}

    if (image_map or product_id_images or product_url_images or page_images) and "image_url" not in headers:

        headers.append("image_url")
    if (metadata_map or product_id_metadata or product_url_metadata) and "vendor" not in headers:
        headers.append("vendor")
    if (metadata_map or product_id_metadata or product_url_metadata) and "tags" not in headers:
        headers.append("tags")
    for row in rows:
        admin_match = re.search(r"/products/(\d+)", row.get("Admin Link") or "")
        product_id = admin_match.group(1) if admin_match else ""
        product_url = (row.get("Product Page") or "").strip().rstrip("/")
        product_handle = handle_from_url(product_url)
        metadata = (
            product_id_metadata.get(product_id)
            if product_id
            else None
        ) or (
            product_url_metadata.get(product_handle)
            if product_handle
            else None
        ) or (
            product_url_metadata.get(product_url)
            if product_url
            else None
        )
        if not metadata:
            metadata = next((metadata_map[candidate] for candidate in candidates_for(row) if candidate in metadata_map), None)
        if metadata:
            if metadata.get("vendor"):
                row["vendor"] = metadata["vendor"]
            if metadata.get("tags"):
                row["tags"] = metadata["tags"]
        if product_id and product_id in product_id_images:
            row["image_url"] = product_id_images[product_id]
            continue
        if product_url and product_url in product_url_images:
            row["image_url"] = product_url_images[product_url]
            continue
        if product_handle and product_handle in product_url_images:
            row["image_url"] = product_url_images[product_handle]
            continue
        if product_url and product_url in page_images:
            row["image_url"] = page_images[product_url]
            continue
        for candidate in candidates_for(row):
            if candidate in image_map:
                row["image_url"] = image_map[candidate]
                break

_SUMMARY_SHEET_CACHE_KEY = "shipping:summary_sheet"
_SUMMARY_SHEET_CACHE_TTL = 900  # 15 minutes


def _summary_snapshot_key() -> str:
    return f"{settings.SHIPSTATION_SUMMARY_SHEET_ID}:{settings.SHIPSTATION_SUMMARY_SHEET_GID}:{settings.SHIPSTATION_SUMMARY_SHEET_TAB or ''}"


def _read_summary_snapshot() -> dict[str, Any] | None:
    """Read the last saved sheet without creating a DB or contacting Sheets."""
    try:
        uri = Path(settings.DB_PATH).resolve().as_uri() + "?mode=ro"
        with closing(sqlite3.connect(uri, uri=True, timeout=5)) as conn:
            row = conn.execute(
                "SELECT payload_json FROM warehouse_summary_snapshots WHERE source_key = ?",
                (_summary_snapshot_key(),),
            ).fetchone()
        payload = json.loads(row[0]) if row else None
        return payload if isinstance(payload, dict) else None
    except (sqlite3.Error, OSError, ValueError):
        return None


def _save_summary_snapshot(payload: dict[str, Any]) -> None:
    from database import get_db

    with get_db(write=True) as conn:
        conn.execute("""CREATE TABLE IF NOT EXISTS warehouse_summary_snapshots (
            source_key TEXT PRIMARY KEY,
            payload_json TEXT NOT NULL,
            fetched_at TEXT NOT NULL
        )""")
        conn.execute(
            """INSERT INTO warehouse_summary_snapshots(source_key, payload_json, fetched_at)
               VALUES (?, ?, ?)
               ON CONFLICT(source_key) DO UPDATE SET
                 payload_json = excluded.payload_json, fetched_at = excluded.fetched_at""",
            (_summary_snapshot_key(), json.dumps(payload, ensure_ascii=False), payload.get("fetched_at") or ""),
        )


def _empty_summary_snapshot() -> dict[str, Any]:
    return {
        "spreadsheet_id": settings.SHIPSTATION_SUMMARY_SHEET_ID,
        "sheet_title": settings.SHIPSTATION_SUMMARY_SHEET_TAB or "Summary",
        "sheet_gid": settings.SHIPSTATION_SUMMARY_SHEET_GID,
        "source_url": f"https://docs.google.com/spreadsheets/d/{settings.SHIPSTATION_SUMMARY_SHEET_ID}/edit?gid={settings.SHIPSTATION_SUMMARY_SHEET_GID}",
        "fetched_at": "", "needs_sync": True,
        "metrics": [], "tables": [], "sections": [], "loose_rows": [], "raw_rows": [],
        "all_oos_items_sheet": None,
    }


def _build_summary_sheet_payload() -> dict[str, Any]:
    """Fetch from Google Sheets and build the full response payload (no caching)."""
    spreadsheet_id = settings.SHIPSTATION_SUMMARY_SHEET_ID
    configured_tab = (settings.SHIPSTATION_SUMMARY_SHEET_TAB or "").strip()
    sheet_title = configured_tab or get_sheet_title_by_gid(
        spreadsheet_id,
        settings.SHIPSTATION_SUMMARY_SHEET_GID,
    ) or "Summary"

    raw_rows = read_sheet(spreadsheet_id, f"'{sheet_title}'!A1:Z250")
    rows = [_trim_row(row) for row in raw_rows]
    rows = [row for row in rows if _nonempty_count(row) > 0]
    metrics, tables, loose_rows, sections = _extract_sections(rows)
    oos_items_tab = None
    try:
        oos_items_tab = _read_table_tab(spreadsheet_id, "all oos items")
        if oos_items_tab and oos_items_tab.get("rows"):
            _enrich_with_images_v2(oos_items_tab)
    except Exception as exc:
        print(f"[ShippingSummary] Failed to read all oos items tab: {exc}")

    result = {
        "spreadsheet_id": spreadsheet_id,
        "sheet_title": sheet_title,
        "sheet_gid": settings.SHIPSTATION_SUMMARY_SHEET_GID,
        "source_url": f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit?gid={settings.SHIPSTATION_SUMMARY_SHEET_GID}#gid={settings.SHIPSTATION_SUMMARY_SHEET_GID}",
        "fetched_at": datetime.now(timezone.utc).isoformat(),
        "metrics": metrics,
        "tables": tables,
        "sections": sections,
        "loose_rows": loose_rows,
        "raw_rows": rows,
        "all_oos_items_sheet": oos_items_tab,
    }
    return result


def get_shipstation_summary_sheet(force_refresh: bool = False) -> dict[str, Any]:
    """Page reads return saved data. Only an explicit sync fetches Google Sheets."""
    if not force_refresh:
        saved = _read_summary_snapshot()
        if saved is not None:
            return saved
        # Preserve an existing cached copy during migration without fetching the source.
        try:
            from redis_cache import cache_get
            cached = cache_get(_SUMMARY_SHEET_CACHE_KEY)
            if (isinstance(cached, dict)
                    and cached.get("spreadsheet_id") == settings.SHIPSTATION_SUMMARY_SHEET_ID
                    and str(cached.get("sheet_gid")) == str(settings.SHIPSTATION_SUMMARY_SHEET_GID)):
                try:
                    _save_summary_snapshot(cached)
                except Exception as exc:
                    print(f"[ShippingSummary] Could not persist the existing cached copy: {exc}")
                return cached
        except Exception:
            pass
        return _empty_summary_snapshot()

    payload = _build_summary_sheet_payload()
    _save_summary_snapshot(payload)

    try:
        from redis_cache import cache_set
        cache_set(_SUMMARY_SHEET_CACHE_KEY, payload, ttl=_SUMMARY_SHEET_CACHE_TTL)
        print(f"[ShippingSummary] Cached for {_SUMMARY_SHEET_CACHE_TTL}s")
    except Exception:
        pass  # Store failed — still return fresh data

    return payload


def invalidate_summary_sheet_cache() -> None:
    """Clear the short-lived cache; retain saved data until the next explicit sheet sync."""
    try:
        from redis_cache import cache_delete
        cache_delete(_SUMMARY_SHEET_CACHE_KEY)
        print("[ShippingSummary] Cache invalidated")
    except Exception:
        pass
