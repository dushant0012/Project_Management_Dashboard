"""
SEO Google Sheet data service.

Reads the configured SEO spreadsheet tabs and returns a normalized table payload
for the SEO dashboard. Uses the shared Google Sheets helper/auth path.
"""
from __future__ import annotations

from datetime import datetime
import csv
from io import StringIO
from typing import Any
from urllib.parse import quote

from config import settings
from redis_cache import cache_get, cache_set
from services.sheets import read_sheet

_TTL_SECONDS = 30 * 60
_MAX_ROWS_PER_TAB = 5000


def _configured_tabs() -> list[str]:
    raw = getattr(settings, "SEO_SHEET_TABS", "")
    tabs = [t.strip() for t in raw.split(",") if t.strip()]
    return tabs or ["TDO", "pages", "Kos product issue", "Wholesaletdo"]


def _sheet_range(tab_name: str) -> str:
    escaped = tab_name.replace("'", "''")
    return f"'{escaped}'!A:ZZ"


def _read_public_csv(spreadsheet_id: str, tab_name: str) -> list[list[str]]:
    """
    Fallback for share-link spreadsheets when server Google API credentials are
    not configured. This works when the sheet is accessible to anyone with link.
    """
    import requests

    url = (
        f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/gviz/tq"
        f"?tqx=out:csv&sheet={quote(tab_name)}"
    )
    resp = requests.get(url, timeout=20)
    resp.raise_for_status()

    text = resp.text.lstrip("\ufeff")
    # Google returns an HTML login/error page for private sheets.
    if text.lstrip().startswith("<"):
        raise RuntimeError("Sheet is not publicly readable; share it with the backend credentials or enable link access.")

    return list(csv.reader(StringIO(text)))


def _unique_headers(headers: list[str], width: int) -> list[str]:
    result: list[str] = []
    seen: dict[str, int] = {}
    for i in range(width):
        raw = headers[i].strip() if i < len(headers) and headers[i] else ""
        base = raw or f"Column {i + 1}"
        count = seen.get(base, 0) + 1
        seen[base] = count
        result.append(base if count == 1 else f"{base} {count}")
    return result


def _column_letter(index: int) -> str:
    index += 1
    letters = ""
    while index:
        index, remainder = divmod(index - 1, 26)
        letters = chr(65 + remainder) + letters
    return letters


def _tab_columns(headers: list[str]) -> list[dict[str, Any]]:
    return [
        {
            "name": header,
            "col_index": idx,
            "letter": _column_letter(idx),
        }
        for idx, header in enumerate(headers)
    ]


def _normalize_tab(tab_name: str, raw_rows: list[list[Any]]) -> dict[str, Any]:
    if not raw_rows:
        return {
            "name": tab_name,
            "headers": [],
            "columns": [],
            "rows": [],
            "row_count": 0,
        }

    width = max(len(r) for r in raw_rows)
    headers = _unique_headers([str(v) if v is not None else "" for v in raw_rows[0]], width)
    rows: list[dict[str, str]] = []

    for source_idx, raw in enumerate(raw_rows[1:_MAX_ROWS_PER_TAB + 1], start=2):
        if not any(str(v).strip() for v in raw):
            continue
        row: dict[str, str] = {"_sheet_row": str(source_idx)}
        for i, header in enumerate(headers):
            value = raw[i] if i < len(raw) else ""
            row[header] = str(value).strip() if value is not None else ""
        rows.append(row)

    return {
        "name": tab_name,
        "headers": headers,
        "columns": _tab_columns(headers),
        "rows": rows,
        "row_count": len(rows),
    }


def get_seo_sheet_data(tab: str | None = None, force: bool = False) -> dict[str, Any]:
    spreadsheet_id = settings.SEO_SHEET_ID
    if not spreadsheet_id:
        raise RuntimeError("SEO_SHEET_ID is not configured")

    tabs = _configured_tabs()
    selected_tabs = [tab] if tab else tabs
    invalid = [t for t in selected_tabs if t not in tabs]
    if invalid:
        raise ValueError(f"Unknown SEO sheet tab: {invalid[0]}")

    cache_key = f"seo:sheet_data:{spreadsheet_id}:{'|'.join(selected_tabs)}"
    if not force:
        cached = cache_get(cache_key)
        if cached is not None:
            tab_errors = [
                t.get("error")
                for t in cached.get("tabs", [])
                if isinstance(t, dict) and t.get("error")
            ]
            if not cached.get("errors") and not tab_errors:
                cached["_meta"]["cached"] = True
                return cached

    tab_payloads: list[dict[str, Any]] = []
    errors: dict[str, str] = {}
    for tab_name in selected_tabs:
        try:
            try:
                raw_rows = read_sheet(spreadsheet_id, _sheet_range(tab_name))
            except Exception as api_exc:
                print(f"[SEOSheetData] Google Sheets API failed for {tab_name}: {api_exc}; trying public CSV")
                raw_rows = _read_public_csv(spreadsheet_id, tab_name)
            tab_payloads.append(_normalize_tab(tab_name, raw_rows))
        except Exception as exc:
            errors[tab_name] = str(exc)
            tab_payloads.append({
                "name": tab_name,
                "headers": [],
                "columns": [],
                "rows": [],
                "row_count": 0,
                "error": str(exc),
            })

    result = {
        "spreadsheet_id": spreadsheet_id,
        "sheet_url": f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit",
        "tabs": tab_payloads,
        "tab_names": tabs,
        "errors": errors,
        "_meta": {
            "generated_at": datetime.utcnow().isoformat() + "Z",
            "cached": False,
            "max_rows_per_tab": _MAX_ROWS_PER_TAB,
        },
    }

    cache_set(cache_key, result, ttl=_TTL_SECONDS)
    return result
