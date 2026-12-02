# Part of routes.products. Loaded in order by routes/products/__init__.py.
if __name__ != "routes.products":
    raise RuntimeError("Import routes.products. This file is not a standalone module.")

# ── Product Sync: Grokbot weekly-sweep health board ───────────────────────────
# Read-only feed for Products → Product Sync. Grokbot writes the "Action Queue"
# and "Run Log" tabs of the Grok Dashboard Sync workbook; this endpoint reads
# them (plus Issue Types, Ignore List and Settings), maps columns by header text
# so column order in the sheet can change, and types the values. The health
# rules themselves live in the frontend (productSyncModel.ts), mirroring the
# reference product-issues-dashboard.html.

import threading as _ps_threading
import time as _ps_time
from datetime import datetime as _ps_datetime, timedelta as _ps_timedelta, timezone as _ps_timezone

_PS_SHEET_URL = f"https://docs.google.com/spreadsheets/d/{settings.PRODUCT_SYNC_SHEET_ID}/edit"
_PS_CACHE_TTL_SECONDS = 300
_PS_DONE_STATUSES = {"Fixed - Permanent", "Closed"}
_PS_SHEETS_EPOCH = _ps_datetime(1899, 12, 30)

# tab key → (A1 range, optional?, {header: field}, date fields, number fields, row key field, days kept)
_PS_TABS: dict[str, dict] = {
    "queue": {
        "range": "'Action Queue'!A1:AZ", "key": "id", "days": 120,
        "dates": ("first", "last"), "nums": ("seen", "days", "prio"),
        "map": {
            "Issue ID": "id", "First Seen": "first", "Last Seen": "last", "Style #": "style", "Channel": "channel",
            "Field": "field", "Dashboard Column Header": "header", "Issue Type": "type", "Severity": "sev",
            "Cell Text (as shown)": "cell", "Expected (Master) Value": "expected", "Channel Value Before": "before",
            "Channel Value After": "after", "Fix Action Taken": "action", "Fixed In": "fixedIn", "Fix Type": "fixType",
            "Status": "status", "Verified Clear on Re-check": "verified", "Times Seen": "seen", "Days Open": "days",
            "Priority Score": "prio", "Traffic Light": "light", "Bot Confidence": "conf", "Owner": "owner",
            "Channel Listing Link": "link", "Notes / Escalation Reason": "notes",
        },
    },
    "runs": {
        "range": "'Run Log'!A1:AZ", "key": "id", "days": 400,
        "dates": ("date",),
        "nums": ("styles", "cells", "red", "orange", "yellow", "newI", "recurring", "fixed",
                 "escalated", "failed", "cleared", "health"),
        "map": {
            "Run ID": "id", "Run Date": "date", "Styles Scanned": "styles", "Cells Checked": "cells",
            "Red Found": "red", "Orange Found": "orange", "Yellow Found": "yellow", "New Issues": "newI",
            "Recurring Issues": "recurring", "Auto-Fixed (Temp)": "fixed", "Escalated (Needs Human)": "escalated",
            "Fix Attempts Failed": "failed", "Cleared Since Last Run": "cleared", "Health %": "health",
            "Summary Sent?": "sent", "Notes": "notes",
        },
    },
    "types": {
        "range": "'Issue Types'!A1:AZ", "key": "name", "dates": (), "nums": (),
        "map": {
            "Issue Type": "name", "Field": "field", "Dashboard shows": "shows", "Standard fix (bot)": "fix",
            "Bot may auto-fix?": "auto", "Default owner": "owner", "Confirmed?": "confirmed",
        },
    },
    "ignore": {
        "range": "'Ignore List'!A1:AZ", "key": "type", "optional": True,
        "dates": ("added", "expires"), "nums": (),
        "map": {
            "Type": "type", "Value": "value", "Reason": "reason", "Added by": "by",
            "Added (PT)": "added", "Expires (PT)": "expires", "Active (Y/N)": "active",
        },
    },
}
# Settings!B5:B13, read by position (the sheet's Settings tab documents this order).
_PS_SETTINGS_RANGE = "Settings!B5:B13"
_PS_SETTINGS_ORDER = ("bot_days", "human_days", "temp_days", "repeat_times", "flag_red",
                      "flag_yellow", "fail_count", "expected_styles", "recent_days")

_ps_cache: dict = {"payload": None, "at": 0.0}
_ps_lock = _ps_threading.Lock()


def _ps_date(value) -> tuple[str | None, bool]:
    """Sheet value → (naive ISO datetime in the sheet's time zone, was-typed-as-text)."""
    if value is None or value == "":
        return None, False
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return (_PS_SHEETS_EPOCH + _ps_timedelta(days=float(value))).replace(microsecond=0).isoformat(), False
    text = str(value).strip()
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d", "%m/%d/%Y"):
        try:
            return _ps_datetime.strptime(text, fmt).isoformat(), True
        except ValueError:
            continue
    return None, True


def _ps_number(value, *, percent: bool = False) -> float | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        number = float(value)
    else:
        text = str(value).strip().replace(",", "")
        is_pct = text.endswith("%")
        try:
            number = float(text.rstrip("%"))
        except ValueError:
            return None
        if is_pct:
            return number / 100
    # Health % is a 0-1 fraction; tolerate it typed as 92.9 instead of 0.929.
    return number / 100 if percent and number > 1 else number


def _ps_normalize(spec: dict, values: list[list]) -> tuple[list[dict], int]:
    if not values:
        return [], 0
    headers = [str(h).strip() for h in values[0]]
    index = {spec["map"][h]: i for i, h in enumerate(headers) if h in spec["map"]}
    rows, text_dates = [], 0
    for raw in values[1:]:
        row: dict = {}
        for field, i in index.items():
            cell = raw[i] if i < len(raw) else ""
            row[field] = cell.strip() if isinstance(cell, str) else cell
        for field in spec["map"].values():
            row.setdefault(field, "")
        if row.get(spec["key"]) in ("", None):
            continue                       # formula-only rows have no Issue ID / Run ID
        for field in spec["dates"]:
            iso, as_text = _ps_date(row[field])
            if as_text and row[field] not in ("", None):
                text_dates += 1
            row[field] = iso
        for field in spec["nums"]:
            row[field] = _ps_number(row[field], percent=field == "health")
        for field, cell in row.items():
            if field not in spec["dates"] and field not in spec["nums"] and not isinstance(cell, str) and cell is not None:
                row[field] = str(int(cell)) if isinstance(cell, float) and cell.is_integer() else str(cell)
        rows.append(row)
    return rows, text_dates


def _ps_trim(key: str, rows: list[dict]) -> list[dict]:
    """Drop history the board never shows: closed issues and runs past the keep window."""
    days = _PS_TABS[key].get("days")
    if not days:
        return rows
    cutoff = (_ps_datetime.now() - _ps_timedelta(days=days)).isoformat()
    date_field = "last" if key == "queue" else "date"
    return [
        row for row in rows
        if (key == "queue" and row.get("status") not in _PS_DONE_STATUSES)
        or not row.get(date_field) or row[date_field] >= cutoff
    ]


def _ps_read_sheet() -> dict:
    from services.sheets import read_sheet_ranges

    ranges = [spec["range"] for spec in _PS_TABS.values()] + [_PS_SETTINGS_RANGE]
    try:
        values = read_sheet_ranges(settings.PRODUCT_SYNC_SHEET_ID, ranges, value_render_option="UNFORMATTED_VALUE")
    except Exception as exc:
        # A missing optional tab fails the whole batch; retry without the optional ones.
        if "Unable to parse range" not in str(exc):
            raise
        required = [spec["range"] for spec in _PS_TABS.values() if not spec.get("optional")]
        values = read_sheet_ranges(settings.PRODUCT_SYNC_SHEET_ID, required, value_render_option="UNFORMATTED_VALUE")

    payload: dict = {"text_dates": 0}
    for key, spec in _PS_TABS.items():
        rows, text_dates = _ps_normalize(spec, values.get(spec["range"], []))
        payload[key] = _ps_trim(key, rows)
        payload["text_dates"] += text_dates

    settings_values: dict[str, float] = {}
    for name, row in zip(_PS_SETTINGS_ORDER, values.get(_PS_SETTINGS_RANGE, [])):
        number = _ps_number(row[0] if row else None)
        if number is not None:
            settings_values[name] = number
    payload["settings"] = settings_values
    payload["sheet_url"] = _PS_SHEET_URL
    payload["fetched_at"] = _ps_datetime.now(_ps_timezone.utc).isoformat()
    return payload


def _ps_fetch(refresh: bool) -> dict:
    with _ps_lock:
        cached, age = _ps_cache["payload"], _ps_time.time() - _ps_cache["at"]
        if cached and not refresh and age < _PS_CACHE_TTL_SECONDS:
            return {**cached, "cached": True}
        try:
            payload = _ps_read_sheet()
        except Exception as exc:
            if cached:   # a stale board beats a blank one while Google is unreachable
                return {**cached, "cached": True, "stale": True, "error": str(exc)}
            raise HTTPException(status_code=502, detail=f"Could not read the Product Sync sheet: {exc}") from None
        _ps_cache.update(payload=payload, at=_ps_time.time())
        return {**payload, "cached": False}


def _ps_tab_enabled() -> bool:
    from services.dashboard_menu import menu_snapshot
    for item in menu_snapshot()["dashboards"]:
        if item["id"] == "products":
            tab = next((t for t in item.get("tabs", []) if t["key"] == "product_sync"), None)
            return tab is None or bool(tab["enabled"])
    return True


@router.get("/product-sync")
def get_product_sync(refresh: bool = Query(False), user: dict = Depends(_require_product_table)):
    if not _has_products_issues_access(user) or not _ps_tab_enabled():
        raise HTTPException(status_code=403, detail="Products Sync access required")
    return _ps_fetch(refresh)
