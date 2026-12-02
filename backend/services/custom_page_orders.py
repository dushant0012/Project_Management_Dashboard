"""Order Management worksheet normalization for the custom-page template.

The source workbook is intentionally human-oriented: Pick List contains three
side-by-side tables and RF Hold Orders starts below a policy/summary block.
This adapter turns those layouts into predictable queue rows without changing
the workbook.  Stable record keys use business fields rather than physical row
numbers so centrally stored work state survives sorting and inserted rows.
"""
from __future__ import annotations

import hashlib
import re
from collections import defaultdict
from typing import Any, Iterable, Sequence


ORDER_REQUIRED_TABS = ("Pickups", "Pick List", "RF Hold Orders", "RISKEY")
ORDER_WORK_STATUSES = ("Pending", "In progress", "Waiting", "Blocked", "Complete")
ORDER_WORK_COLUMNS = ("Work Status", "Assignee", "Work Notes", "Conflict", "Last Updated", "Source Row")

_TERMINAL_SOURCE_STATUSES = {"done", "resolved", "cancelled", "confirmed", "complete", "completed"}


def _cell(row: Sequence[Any], index: int) -> str:
    return str(row[index] if index < len(row) and row[index] is not None else "").strip()


def _row_has_values(row: dict[str, str], headers: Iterable[str]) -> bool:
    return any(str(row.get(header, "")).strip() for header in headers)


def _source_status(row: dict[str, str]) -> str:
    for header in ("Source Status", "Status", "Review Status", "Final Status"):
        value = str(row.get(header, "")).strip()
        if value:
            return value
    return ""


def default_work_status(source_status: str) -> str:
    normalized = str(source_status or "").strip().casefold()
    return "Complete" if normalized in _TERMINAL_SOURCE_STATUSES else "Pending"


def _record_identity(tab_name: str, row: dict[str, str], namespace: str = "") -> str:
    order_number = str(row.get("Order #", "")).strip().casefold()
    sku = str(row.get("SKU") or row.get("_source_item_key") or "").strip().casefold()
    group = str(row.get("Group", "")).strip().casefold()
    # RF/Risky records are order-level; Pickups/Pick List are item-level.
    fallback = ""
    if not any((order_number, sku, group)):
        fallback = "\x1e".join(
            f"{key.casefold()}={str(value).strip().casefold()}"
            for key, value in row.items()
            if not key.startswith("_") and str(value).strip()
        )
    raw = "\x1f".join((namespace.casefold(), tab_name.casefold(), order_number, sku, group, fallback))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:24]


def _finish_rows(tab_name: str, rows: list[dict[str, str]], namespace: str = "") -> list[dict[str, str]]:
    occurrences: defaultdict[str, int] = defaultdict(int)
    for row in rows:
        base = _record_identity(tab_name, row, namespace)
        occurrences[base] += 1
        suffix = f"-{occurrences[base]}" if occurrences[base] > 1 else ""
        row["_row_id"] = f"order-{base}{suffix}"
        row["_source_tab"] = tab_name
        row["_source_status"] = _source_status(row)
        row["Work Status"] = default_work_status(row["_source_status"])
        row["Assignee"] = ""
        row["Work Notes"] = ""
        row["Conflict"] = ""
        row["Last Updated"] = ""
        row["Source Row"] = str(row.get("_source_row", ""))
    return rows


def _parse_pickups(values: Sequence[Sequence[Any]]) -> tuple[list[str], list[dict[str, str]]]:
    # Columns A and F have no headers in the source sheet. Keep their values
    # internal for stable row identity, but do not invent dashboard columns for
    # them. The visible schema mirrors the Pickups header row exactly.
    headers = ["Channel", "Order #", "Status", "Notes / OOS / Other", "NO"]
    rows: list[dict[str, str]] = []
    for source_row, raw in enumerate(values[1:], start=2):
        item = {
            "Channel": _cell(raw, 1), "Order #": _cell(raw, 2),
            "Status": _cell(raw, 3), "Notes / OOS / Other": _cell(raw, 4),
            "NO": _cell(raw, 6), "_source_item_key": _cell(raw, 0),
            "_source_row": str(source_row),
        }
        if _row_has_values(item, headers):
            rows.append(item)
    return headers, rows


def _parse_pick_list(values: Sequence[Sequence[Any]]) -> tuple[list[str], list[dict[str, str]]]:
    headers = ["Date", "Group", "SKU", "Rack", "Channel", "Order #", "Source Notes"]
    groups = (
        ("Warehouse", 0, True),
        ("Sale Items / Numeros", 7, False),
        ("Wholesale", 13, False),
    )
    rows: list[dict[str, str]] = []
    for source_row, raw in enumerate(values[2:], start=3):
        for group, start, has_date in groups:
            item = {
                "Date": _cell(raw, 0) if has_date else "",
                "Group": group,
                "SKU": _cell(raw, start + (1 if has_date else 0)),
                "Rack": _cell(raw, start + (2 if has_date else 1)),
                "Channel": _cell(raw, start + (3 if has_date else 2)),
                "Order #": _cell(raw, start + (4 if has_date else 3)),
                "Source Notes": _cell(raw, start + (5 if has_date else 4)),
                "_source_row": str(source_row),
                "_source_group": group,
            }
            if any(item[key] for key in ("SKU", "Rack", "Channel", "Order #", "Source Notes")):
                rows.append(item)
    return headers, rows


def _find_header_row(values: Sequence[Sequence[Any]], required: set[str]) -> int | None:
    for index, raw in enumerate(values):
        headers = {str(value or "").strip().casefold() for value in raw}
        if required.issubset(headers):
            return index
    return None


def _parse_rf_holds(values: Sequence[Sequence[Any]]) -> tuple[list[str], list[dict[str, str]]]:
    header_index = _find_header_row(values, {"order #", "rf", "status", "final status"})
    headers = ["Date", "Order #", "RF", "Source Status", "Initial Email", "Initial Call", "2nd Follow up", "3rd Follow up", "Date Confirmed", "Final Status", "Source Notes", "For Shy"]
    if header_index is None:
        return headers, []
    rows: list[dict[str, str]] = []
    for source_row, raw in enumerate(values[header_index + 1 :], start=header_index + 2):
        item = {
            "Date": _cell(raw, 0), "Order #": _cell(raw, 1), "RF": _cell(raw, 2),
            "Source Status": _cell(raw, 3), "Initial Email": _cell(raw, 4),
            "Initial Call": _cell(raw, 5), "2nd Follow up": _cell(raw, 6),
            "3rd Follow up": _cell(raw, 7), "Date Confirmed": _cell(raw, 8),
            "Final Status": _cell(raw, 9), "Source Notes": _cell(raw, 10),
            "For Shy": _cell(raw, 11), "_source_row": str(source_row),
        }
        if item["Order #"]:
            rows.append(item)
    return headers, rows


def _parse_risky(values: Sequence[Sequence[Any]]) -> tuple[list[str], list[dict[str, str]]]:
    source_headers = [str(value or "").strip() for value in (values[0] if values else [])]
    rename = {"Review status": "Review Status", "Reviewer notes": "Reviewer Notes", "Resolution date": "Resolution Date"}
    headers = [rename.get(header, header) for header in source_headers if header]
    positions = [(index, rename.get(header, header)) for index, header in enumerate(source_headers) if header]
    rows: list[dict[str, str]] = []
    for source_row, raw in enumerate(values[1:], start=2):
        item = {header: _cell(raw, index) for index, header in positions}
        item["_source_row"] = str(source_row)
        if item.get("Order #"):
            rows.append(item)
    return headers, rows


def _parse_generic(values: Sequence[Sequence[Any]]) -> tuple[list[str], list[dict[str, str]]]:
    if not values:
        return [], []
    used: defaultdict[str, int] = defaultdict(int)
    positions: list[tuple[int, str]] = []
    for index, raw_header in enumerate(values[0]):
        header = str(raw_header or "").strip()
        if not header:
            continue
        used[header] += 1
        positions.append((index, header if used[header] == 1 else f"{header} ({used[header]})"))
    headers = [header for _, header in positions]
    rows: list[dict[str, str]] = []
    for source_row, raw in enumerate(values[1:], start=2):
        item = {header: _cell(raw, index) for index, header in positions}
        item["_source_row"] = str(source_row)
        if _row_has_values(item, headers):
            rows.append(item)
    return headers, rows


def normalize_order_values(tab_name: str, values: Sequence[Sequence[Any]], namespace: str = "") -> tuple[list[str], list[dict[str, str]]]:
    parsers = {
        "Pickups": _parse_pickups,
        "Pick List": _parse_pick_list,
        "RF Hold Orders": _parse_rf_holds,
        "RISKEY": _parse_risky,
    }
    parser = parsers.get(str(tab_name or "").strip(), _parse_generic)
    headers, rows = parser(values)
    return [*headers, *ORDER_WORK_COLUMNS], _finish_rows(tab_name, rows, namespace)


def overlay_work_state(rows: list[dict[str, str]], states: dict[str, dict[str, Any]], users: dict[int, str]) -> None:
    for row in rows:
        state = states.get(str(row.get("_row_id") or ""))
        if not state:
            continue
        snapshot = str(state.get("source_status_snapshot") or "").strip()
        current_source = str(row.get("_source_status") or "").strip()
        assignee_id = state.get("assignee_id")
        row["Work Status"] = str(state.get("work_status") or "Pending")
        row["Assignee"] = users.get(int(assignee_id), "Unknown user") if assignee_id else ""
        row["_assignee_id"] = str(assignee_id or "")
        row["Work Notes"] = str(state.get("notes") or "")
        row["Last Updated"] = str(state.get("updated_at") or "")
        row["Conflict"] = "Source changed" if snapshot != current_source else ""


def source_row_url(sheet_url: str, sheet_gid: int | str | None, source_row: str) -> str:
    base = re.sub(r"[?#].*$", "", str(sheet_url or "").strip())
    if not base or not source_row:
        return ""
    fragment = f"gid={sheet_gid}&range=A{source_row}" if sheet_gid is not None else f"range=A{source_row}"
    return f"{base}#{fragment}"
