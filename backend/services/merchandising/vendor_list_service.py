from __future__ import annotations

import csv
import io
from typing import Any

import requests

try:
    from redis_cache import cache_get, cache_set
    _REDIS = True
except Exception:
    _REDIS = False

from config import settings
from services.sheets import get_sheet_title_by_gid, read_sheet

SPREADSHEET_ID = settings.VENDOR_LIST_SHEET_ID
GID = settings.VENDOR_LIST_SHEET_GID
CSV_URL = "https://docs.google.com/spreadsheets/d/{sid}/export?format=csv&gid={gid}"
CACHE_KEY = "vendor_list_v4"
CACHE_TTL = 900
MIN_COLUMNS = 17

COL_DESIGNER = "Designer"
COL_CURRENT_DATE = "Current Date"
COL_LAST_CHECKED_1 = "Last Checked"
COL_DAYS_SINCE_1 = "Days Since Last Update"
COL_LAST_CHECKED_2 = "Last Checked"
COL_DAYS_SINCE_2 = "Days Since Last Update"
COL_TOTAL_INV = "Total Inv Count"
COL_LAST_CHECKED_3 = "Last Checked"
COL_DAYS_SINCE_3 = "Days Since Last Update"


def _parse_int(val: str) -> int:
    try:
        return int(val.replace(",", ""))
    except (ValueError, AttributeError):
        return 0


def _col_letter(index: int) -> str:
    index += 1
    letters = ""
    while index:
        index, remainder = divmod(index - 1, 26)
        letters = chr(65 + remainder) + letters
    return letters


def _normalize_rows(rows: list[list[str]], width: int = MIN_COLUMNS) -> list[list[str]]:
    normalized = []
    for row in rows:
        padded = list(row) + [""] * max(0, width - len(row))
        if any(str(cell).strip() for cell in padded):
            normalized.append(padded)
    return normalized


def _normalize_table(raw_rows: list[list[str]]) -> tuple[list[str], list[list[str]]]:
    if not raw_rows:
        return [], []
    width = max(MIN_COLUMNS, max((len(row) for row in raw_rows), default=0))
    headers = [str(cell).strip() if cell is not None else "" for cell in raw_rows[0]]
    headers += [""] * max(0, width - len(headers))
    return headers, _normalize_rows(raw_rows[1:], width)


def _fetch_sheet_table() -> tuple[list[str], list[list[str]]]:
    title = get_sheet_title_by_gid(SPREADSHEET_ID, GID)
    if not title:
        raise RuntimeError(f"Could not resolve vendor list sheet tab for gid={GID}")

    raw = read_sheet(SPREADSHEET_ID, f"'{title}'!A:ZZ")
    return _normalize_table(raw)


def _fetch_csv_table() -> tuple[list[str], list[list[str]]]:
    url = CSV_URL.format(sid=SPREADSHEET_ID, gid=GID)
    r = requests.get(url, timeout=30)
    r.raise_for_status()
    reader = csv.reader(io.StringIO(r.text))
    return _normalize_table(list(reader))


def _fetch_table() -> tuple[list[str], list[list[str]]]:
    try:
        return _fetch_sheet_table()
    except Exception as e:
        sheets_error = e
        print(f"[VendorList] Google Sheets API failed, falling back to CSV export: {sheets_error}")
        try:
            return _fetch_csv_table()
        except Exception as csv_error:
            raise RuntimeError(
                "Vendor List fetch failed. "
                f"Google Sheets API error: {sheets_error}. "
                f"CSV export error: {csv_error}"
            ) from csv_error


def _sheet_columns(headers: list[str], rows: list[list[str]]) -> list[dict[str, Any]]:
    width = max(len(headers), max((len(row) for row in rows), default=0))
    columns: list[dict[str, Any]] = []
    for idx in range(width):
        header = headers[idx].strip() if idx < len(headers) else ""
        has_data = any(idx < len(row) and str(row[idx]).strip() for row in rows)
        if not header and not has_data:
            continue
        columns.append({
            "name": header,
            "col_index": idx,
            "letter": _col_letter(idx),
        })
    return columns


def _build_summary(rows: list[list[str]]) -> dict:
    total = len(rows)
    stale_30 = 0
    stale_60 = 0
    zero_inv = 0

    for row in rows:
        days1 = _parse_int(row[11] or "0")
        days2 = _parse_int(row[13] or "0")
        days3 = _parse_int(row[16] or "0")
        max_days = max(days1, days2, days3)
        inv = _parse_int(row[14] or "0")

        if max_days >= 30:
            stale_30 += 1
        if max_days >= 60:
            stale_60 += 1
        if inv == 0:
            zero_inv += 1

    return {
        "total": total,
        "stale_over_30": stale_30,
        "stale_over_60": stale_60,
        "zero_inventory": zero_inv,
    }


CACHE_TTL = 86400  # 24 hours auto-cache


def get_vendor_list(force: bool = False) -> dict[str, Any]:
    if _REDIS and not force:
        try:
            cached = cache_get(CACHE_KEY)
            if cached:
                return cached
        except Exception:
            pass

    headers, raw = _fetch_table()
    summary = _build_summary(raw)
    sheet_columns = _sheet_columns(headers, raw)

    sales_30d = {}
    try:
        from services.shopify_service import fetch_vendor_30d_sales
        sales_30d = fetch_vendor_30d_sales()
    except Exception as e:
        print(f"[VendorList] Could not fetch 30d sales from Shopify: {e}")

    rows = []
    for row_index, row in enumerate(raw):
        designer_name = (row[8] or "").strip()
        sold_qty = sales_30d.get(designer_name.lower(), 0)
        item = {
            "sheet_row":        row_index + 2,
            "designer":        designer_name,
            "current_date":    (row[9]  or "").strip(),
            "last_checked_1":  (row[10] or "").strip(),
            "days_since_1":     _parse_int(row[11] or "0"),
            "last_checked_2":  (row[12] or "").strip(),
            "days_since_2":     _parse_int(row[13] or "0"),
            "total_inv":        _parse_int(row[14] or "0"),
            "last_checked_3":  (row[15] or "").strip(),
            "days_since_3":     _parse_int(row[16] or "0"),
            "sold_30d":        sold_qty,
        }
        for col in sheet_columns:
            idx = int(col["col_index"])
            item[f"__sheet_col_{idx}"] = str(row[idx]).strip() if idx < len(row) else ""
        rows.append(item)

    alerts = []
    for r in rows:
        d1, d2, d3 = r["days_since_1"], r["days_since_2"], r["days_since_3"]
        vals = [(d1, "L", r["last_checked_1"]),
                (d2, "N", r["last_checked_2"]),
                (d3, "Q", r["last_checked_3"])]
        latest = max(vals, key=lambda x: x[0])
        alerts.append({
            "designer":     r["designer"],
            "days_since":   latest[0],
            "column":       latest[1],
            "last_checked": latest[2],
        })

    alerts.sort(key=lambda a: -a["days_since"])
    summary["alerts_count"] = sum(1 for a in alerts if a["days_since"] > 7)

    result = {"rows": rows, "summary": summary, "alerts": alerts, "sheet_columns": sheet_columns}

    if _REDIS:
        try:
            cache_set(CACHE_KEY, result, ttl=CACHE_TTL)
        except Exception:
            pass

    return result
