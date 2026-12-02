"""Read and normalize the UPS invoice reconciliation Google Sheet."""
from __future__ import annotations

import json
import hashlib
import re
from datetime import datetime
from typing import Any

from config import settings
from database import get_db
from redis_cache import cache_delete, cache_get, cache_set
from services.sheets import (
    add_sheet_tab,
    batch_update,
    get_sheet_titles,
    get_spreadsheet_sheets_metadata,
    read_sheet,
    read_sheet_ranges,
    write_sheet,
)

CACHE_KEY = "shipping-cost-control:dataset:v1"
CACHE_TTL = 10 * 60

REQUIRED_FIELDS = {
    "tracking_number", "order_number", "channel", "order_type", "ship_date",
    "ups_billed_amount", "shipstation_rated", "flags",
}

HEADER_ALIASES = {
    "tracking_number": ["Tracking Number"],
    "order_number": ["Order Number"],
    "channel": ["Channel"],
    "order_type": ["Order Type"],
    "ship_date": ["Ship Date"],
    "destination": ["Destination"],
    "destination_service_billed": ["Destination / Service Billed", "Service Type (Billed)"],
    "service_type_rated": ["Service Type (Rated)"],
    "ups_base_billed": ["UPS Base Billed ($)"],
    "ups_adjustment": ["UPS Adjustment ($)"],
    "ups_billed_amount": ["UPS Billed Amount ($)", "UPS Billed ($)", "UPS Base Billed ($)"],
    "shipstation_rated": ["ShipStation Rated ($)", "ShipStation Rate", "SS Rated ($)"],
    "customer_paid_shipping": ["Customer Paid Shipping ($)", "Customer Paid ($)"],
    "billed_vs_rated_delta": ["Delta: Billed vs Rated ($)", "Variance Billed vs Rated ($)", "Delta: Base vs Rated ($)"],
    "billed_vs_paid_delta": ["Delta: Billed vs Paid ($)", "Delta Billed vs Paid ($)", "Delta: Base vs Paid ($)"],
    "flags": ["Flags"],
    "status": ["Status"],
}

MONEY_FIELDS = {
    "ups_base_billed",
    "ups_adjustment",
    "ups_billed_amount",
    "shipstation_rated",
    "customer_paid_shipping",
    "billed_vs_rated_delta",
    "billed_vs_paid_delta",
}

SHEET_URL_RE = re.compile(r"/spreadsheets/d/([a-zA-Z0-9_-]+)")


def parse_spreadsheet_id(value: str) -> str:
    raw = str(value or "").strip()
    match = SHEET_URL_RE.search(raw)
    spreadsheet_id = match.group(1) if match else raw
    if not re.fullmatch(r"[a-zA-Z0-9_-]{15,}", spreadsheet_id):
        raise ValueError("Enter a valid Google Sheet URL or spreadsheet ID")
    return spreadsheet_id


def spreadsheet_url(spreadsheet_id: str) -> str:
    return f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit"


def _connection_key(spreadsheet_id: str) -> str:
    return f"sheet-{hashlib.sha1(spreadsheet_id.encode('utf-8')).hexdigest()[:12]}"


def _tabs_from_json(value: Any) -> list[dict[str, Any]]:
    try:
        tabs = json.loads(value or "[]")
    except (TypeError, ValueError):
        tabs = []
    return tabs if isinstance(tabs, list) else []


def get_shipping_connections() -> list[dict[str, Any]]:
    with get_db() as conn:
        rows = conn.execute(
            "SELECT id, name, spreadsheet_id, sheet_url, tabs_json, is_default, updated_by, updated_at FROM shipping_cost_control_connections ORDER BY is_default DESC, created_at, name"
        ).fetchall()
        legacy = conn.execute(
            "SELECT spreadsheet_id, sheet_url, tabs_json, updated_by, updated_at FROM shipping_cost_control_connection WHERE id=1"
        ).fetchone()
    result = [{
        "id": row["id"], "name": row["name"], "spreadsheet_id": row["spreadsheet_id"],
        "sheet_url": row["sheet_url"], "tabs": _tabs_from_json(row["tabs_json"]),
        "is_default": bool(row["is_default"]), "configured": True,
        "updated_by": row["updated_by"], "updated_at": row["updated_at"],
    } for row in rows]
    if result:
        return result
    spreadsheet_id = _text(legacy["spreadsheet_id"] if legacy else settings.SHIPPING_COST_CONTROL_SHEET_ID)
    if not spreadsheet_id:
        return []
    migrated = {
        "id": _connection_key(spreadsheet_id), "name": "Primary Sheet", "spreadsheet_id": spreadsheet_id,
        "sheet_url": (legacy["sheet_url"] if legacy else "") or spreadsheet_url(spreadsheet_id),
        "tabs": _tabs_from_json(legacy["tabs_json"] if legacy else "[]"), "is_default": True,
        "configured": bool(legacy), "updated_by": legacy["updated_by"] if legacy else None,
        "updated_at": legacy["updated_at"] if legacy else None,
    }
    with get_db(write=True) as conn:
        conn.execute(
            """INSERT OR IGNORE INTO shipping_cost_control_connections
               (id, name, spreadsheet_id, sheet_url, tabs_json, is_default, updated_by)
               VALUES (?, ?, ?, ?, ?, 1, ?)""",
            (migrated["id"], migrated["name"], spreadsheet_id, migrated["sheet_url"], json.dumps(migrated["tabs"], ensure_ascii=False), migrated["updated_by"]),
        )
    return [migrated]


def get_shipping_connection(connection_id: str = "") -> dict[str, Any]:
    connections = get_shipping_connections()
    if connection_id:
        for connection in connections:
            if connection["id"] == connection_id:
                return connection
        raise ValueError("That Google Sheet connection no longer exists")
    if connections:
        selected = next((item for item in connections if item.get("is_default")), connections[0])
        return {**selected, "connections": connections}
    return {"id": "", "name": "Primary Sheet", "spreadsheet_id": "", "sheet_url": "", "tabs": [], "connections": [], "configured": False, "updated_by": None, "updated_at": None}


def save_shipping_connection(spreadsheet_id: str, tabs: list[dict[str, Any]], user_id: int | None, *, connection_id: str = "", name: str = "") -> dict[str, Any]:
    normalized_tabs = []
    seen: set[str] = set()
    for item in tabs:
        title = _text(item.get("title"))
        if not title or title in seen:
            continue
        seen.add(title)
        show_as_tab = bool(item.get("show_as_tab", item.get("enabled", True)))
        normalized_tabs.append({
            "title": title,
            "label": _text(item.get("label")) or title,
            "enabled": bool(item.get("enabled", True)),
            "show_as_tab": show_as_tab,
        })
    connection_id = _text(connection_id) or _connection_key(spreadsheet_id)
    name = _text(name) or "Google Sheet"
    with get_db(write=True) as conn:
        duplicate = conn.execute("SELECT id FROM shipping_cost_control_connections WHERE spreadsheet_id=? AND id<>?", (spreadsheet_id, connection_id)).fetchone()
        if duplicate:
            raise ValueError("That Google Sheet is already connected")
        # The connection being saved is the active/default Sheet. Other
        # connections remain available in the manager, but their worksheets
        # must not leak into the dashboard until they are activated again.
        conn.execute("UPDATE shipping_cost_control_connections SET is_default=0 WHERE is_default<>0")
        conn.execute(
            """INSERT INTO shipping_cost_control_connections (id, name, spreadsheet_id, sheet_url, tabs_json, is_default, updated_by)
               VALUES (?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET name=excluded.name, spreadsheet_id=excluded.spreadsheet_id,
                 sheet_url=excluded.sheet_url, tabs_json=excluded.tabs_json, is_default=excluded.is_default,
                 updated_by=excluded.updated_by, updated_at=CURRENT_TIMESTAMP""",
            (connection_id, name, spreadsheet_id, spreadsheet_url(spreadsheet_id), json.dumps(normalized_tabs, ensure_ascii=False), 1, user_id),
        )
    cache_delete(CACHE_KEY)
    return get_shipping_connection(connection_id)


def delete_shipping_connection(connection_id: str) -> None:
    with get_db(write=True) as conn:
        row = conn.execute("SELECT is_default FROM shipping_cost_control_connections WHERE id=?", (connection_id,)).fetchone()
        if not row:
            raise ValueError("That Google Sheet connection no longer exists")
        if row["is_default"]:
            raise ValueError("The default Google Sheet connection cannot be removed")
        conn.execute("DELETE FROM shipping_cost_control_connections WHERE id=?", (connection_id,))
    cache_delete(CACHE_KEY)


def _clean_headers(row: list[Any]) -> list[str]:
    result: list[str] = []
    seen: dict[str, int] = {}
    for index, value in enumerate(row):
        base = _text(value) or f"Column {index + 1}"
        seen[base] = seen.get(base, 0) + 1
        result.append(base if seen[base] == 1 else f"{base} ({seen[base]})")
    while result and not _text(row[len(result) - 1] if len(row) >= len(result) else ""):
        result.pop()
    return result


def _tab_range(title: str, cells: str) -> str:
    return f"'{title.replace(chr(39), chr(39) * 2)}'!{cells}"


def _column_letter(index: int) -> str:
    """Convert a zero-based column index to its A1 column label."""
    if index < 0:
        raise ValueError("Invalid worksheet column")
    result = ""
    current = index + 1
    while current:
        current, remainder = divmod(current - 1, 26)
        result = chr(65 + remainder) + result
    return result


def _sheet_properties(spreadsheet_id: str, title: str, *, force_refresh: bool = False) -> dict[str, Any]:
    for sheet in get_spreadsheet_sheets_metadata(spreadsheet_id, force_refresh=force_refresh):
        properties = sheet.get("properties") or {}
        if _text(properties.get("title")) == title:
            return properties
    raise ValueError("That worksheet no longer exists. Refetch the connected worksheets and try again.")


def _bounded_tab_range(properties: dict[str, Any], *, rows: int = 5000, columns: int = 702) -> str:
    grid = properties.get("gridProperties") or {}
    row_count = max(1, min(rows, int(grid.get("rowCount") or 1)))
    column_count = max(1, min(columns, int(grid.get("columnCount") or 1)))
    return f"A1:{_column_letter(column_count - 1)}{row_count}"


def _editable_sheet(connection_id: str = "") -> tuple[str, set[str]]:
    connection = get_shipping_connection(connection_id)
    spreadsheet_id = _text(connection.get("spreadsheet_id"))
    if not spreadsheet_id:
        raise ValueError("Shipping Google Sheet is not configured")
    if connection.get("configured"):
        allowed = {
            _text(item.get("title"))
            for item in connection.get("tabs") or []
            if isinstance(item, dict) and item.get("enabled", True) and _text(item.get("title"))
        }
    else:
        allowed = set(get_sheet_titles(spreadsheet_id, force_refresh=False))
    return spreadsheet_id, allowed


def update_shipping_sheet_cell(tab: str, source_row: int, column: str, value: str, connection_id: str = "") -> dict[str, Any]:
    spreadsheet_id, allowed_tabs = _editable_sheet(connection_id)
    tab = _text(tab)
    if tab not in allowed_tabs:
        raise ValueError("That worksheet is not enabled for Shipping Cost Control")
    if source_row < 2 or source_row > 5000:
        raise ValueError("Invalid worksheet row")
    raw_headers = read_sheet(spreadsheet_id, _tab_range(tab, "1:1"))
    headers = _clean_headers(raw_headers[0] if raw_headers else [])
    try:
        column_index = headers.index(column)
    except ValueError as exc:
        raise ValueError("That column no longer exists. Refresh the worksheet and try again.") from exc
    cell = f"{_column_letter(column_index)}{source_row}"
    write_sheet(spreadsheet_id, _tab_range(tab, cell), [[str(value)]], value_input_option="RAW")
    cache_delete(CACHE_KEY)
    return {"ok": True, "tab": tab, "row": source_row, "column": column, "value": str(value)}


def add_shipping_sheet_column(tab: str, name: str, column_type: str = "text", options: list[str] | None = None, connection_id: str = "") -> dict[str, Any]:
    spreadsheet_id, allowed_tabs = _editable_sheet(connection_id)
    tab = _text(tab)
    name = _text(name)
    if tab not in allowed_tabs:
        raise ValueError("That worksheet is not enabled for Shipping Cost Control")
    if not name:
        raise ValueError("Enter a column name")
    if column_type not in {"dropdown", "text", "date", "url"}:
        raise ValueError("Column type must be dropdown, text, date, or URL")
    raw_headers = read_sheet(spreadsheet_id, _tab_range(tab, "1:1"))
    headers = _clean_headers(raw_headers[0] if raw_headers else [])
    if name.casefold() in {header.casefold() for header in headers}:
        raise ValueError("A column with that name already exists")
    column_index = len(raw_headers[0]) if raw_headers else 0
    if column_index >= 702:
        raise ValueError("This worksheet has reached the supported column limit")
    properties = _sheet_properties(spreadsheet_id, tab, force_refresh=True)
    grid = properties.get("gridProperties") or {}
    column_count = int(grid.get("columnCount") or 0)
    if column_index >= column_count:
        batch_update(spreadsheet_id, [{"appendDimension": {
            "sheetId": properties.get("sheetId"),
            "dimension": "COLUMNS",
            "length": column_index - column_count + 1,
        }}])
    cell = f"{_column_letter(column_index)}1"
    write_sheet(spreadsheet_id, _tab_range(tab, cell), [[name]], value_input_option="RAW")
    row_count = max(2, int(grid.get("rowCount") or 1000))
    cell_range = {"sheetId": properties.get("sheetId"), "startRowIndex": 1, "endRowIndex": row_count, "startColumnIndex": column_index, "endColumnIndex": column_index + 1}
    clean_options = list(dict.fromkeys(_text(value)[:200] for value in (options or []) if _text(value)))[:100]
    if column_type == "date":
        batch_update(spreadsheet_id, [{"repeatCell": {"range": cell_range, "cell": {"userEnteredFormat": {"numberFormat": {"type": "DATE", "pattern": "yyyy-mm-dd"}}}, "fields": "userEnteredFormat.numberFormat"}}])
    elif column_type == "dropdown" and clean_options:
        batch_update(spreadsheet_id, [{"setDataValidation": {"range": cell_range, "rule": {"condition": {"type": "ONE_OF_LIST", "values": [{"userEnteredValue": value} for value in clean_options]}, "strict": False, "showCustomUi": True}}}])
    cache_delete(CACHE_KEY)
    return {"ok": True, "tab": tab, "column": name, "column_index": column_index, "column_type": column_type, "options": clean_options}


def create_or_link_shipping_tab(
    *, name: str, source: str, existing_title: str, columns: list[str], user_id: int | None, connection_id: str = "",
) -> dict[str, Any]:
    connection = get_shipping_connection(connection_id)
    spreadsheet_id = _text(connection.get("spreadsheet_id"))
    if not spreadsheet_id:
        raise ValueError("Shipping Google Sheet is not configured")
    name = _text(name)
    existing_title = _text(existing_title)
    if not name:
        raise ValueError("Enter a tab name")
    if source not in {"existing", "new"}:
        raise ValueError("Choose an existing worksheet or create a new worksheet")
    titles = get_sheet_titles(spreadsheet_id, force_refresh=True)
    if source == "existing":
        title = existing_title
        if not title or title not in titles:
            raise ValueError("Select an existing worksheet")
        header_rows = read_sheet(spreadsheet_id, _tab_range(title, "1:1"))
        if not header_rows or not any(_text(cell) for cell in header_rows[0]):
            write_sheet(spreadsheet_id, _tab_range(title, "A1"), [["Name"]], value_input_option="RAW")
    else:
        title = name
        if len(title) > 100 or any(char in title for char in "[]:*?/\\"):
            raise ValueError("Worksheet names must be 100 characters or fewer and cannot contain [ ] : * ? / or \\")
        if title.casefold() in {item.casefold() for item in titles}:
            raise ValueError("A worksheet with that name already exists")
        sheet_id = add_sheet_tab(spreadsheet_id, title)
        if sheet_id is None:
            raise RuntimeError("Google Sheets created the worksheet but did not return its identifier")
        clean_columns = []
        seen: set[str] = set()
        for value in columns:
            header = _text(value)
            if header and header.casefold() not in seen:
                clean_columns.append(header[:200])
                seen.add(header.casefold())
        if not clean_columns:
            clean_columns = ["Name"]
        if len(clean_columns) > 26:
            batch_update(spreadsheet_id, [{"appendDimension": {
                "sheetId": sheet_id, "dimension": "COLUMNS", "length": len(clean_columns) - 26,
            }}])
        write_sheet(
            spreadsheet_id,
            _tab_range(title, f"A1:{_column_letter(len(clean_columns) - 1)}1"),
            [clean_columns],
            value_input_option="RAW",
        )
    prior_tabs = [item for item in connection.get("tabs") or [] if isinstance(item, dict)]
    by_title = {_text(item.get("title")): dict(item) for item in prior_tabs if _text(item.get("title"))}
    by_title[title] = {"title": title, "label": name, "enabled": True, "show_as_tab": True}
    saved = save_shipping_connection(spreadsheet_id, list(by_title.values()), user_id, connection_id=connection["id"], name=connection.get("name") or "Google Sheet")
    cache_delete(CACHE_KEY)
    return {**saved, "tab": by_title[title], "created": source == "new"}


def _preview_rows(title: str, rows: list[list[Any]]) -> dict[str, Any] | None:
    if not rows or not any(_text(cell) for row in rows for cell in row):
        return None
    headers = _clean_headers(rows[0])
    if not headers:
        return None
    normalized = {_norm_header(header) for header in headers}
    missing = sorted(field for field in REQUIRED_FIELDS if not any(_norm_header(alias) in normalized for alias in HEADER_ALIASES.get(field, [])))
    has_records = any(any(_text(cell) for cell in row[:len(headers)]) for row in rows[1:])
    return {"title": title, "label": title, "headers": headers, "analytics_compatible": not missing, "missing_analytics_fields": missing, "empty": not has_records}


def _preview_tab(spreadsheet_id: str, title: str) -> dict[str, Any] | None:
    properties = _sheet_properties(spreadsheet_id, title)
    return _preview_rows(title, read_sheet(spreadsheet_id, _tab_range(title, _bounded_tab_range(properties, rows=20))))


def discover_shipping_tabs(spreadsheet_id: str, force_refresh: bool = True) -> list[dict[str, Any]]:
    sheets = get_spreadsheet_sheets_metadata(spreadsheet_id, force_refresh=force_refresh)
    if not sheets:
        raise ValueError("No worksheets could be read. Confirm that the Sheet is shared with the configured Google account.")
    specs = [(sheet.get("properties") or {}) for sheet in sheets]
    specs = [properties for properties in specs if _text(properties.get("title"))]
    ranges = [_tab_range(_text(properties.get("title")), _bounded_tab_range(properties, rows=20)) for properties in specs]
    previews = read_sheet_ranges(spreadsheet_id, ranges)
    result: list[dict[str, Any]] = []
    for properties, range_a1 in zip(specs, ranges):
        title = _text(properties.get("title"))
        preview = _preview_rows(title, previews.get(range_a1, []))
        result.append(preview or {"title": title, "label": title, "headers": [], "analytics_compatible": False, "missing_analytics_fields": sorted(REQUIRED_FIELDS), "empty": True})
    return result


def _dynamic_tab_from_rows(title: str, rows: list[list[Any]], preview: dict[str, Any] | None = None) -> dict[str, Any] | None:
    preview = preview or _preview_rows(title, rows[:20])
    if not preview:
        return None
    headers = _clean_headers(rows[0] if rows else [])
    records = []
    for source_row, row in enumerate(rows[1:], start=2):
        if not any(_text(cell) for cell in row[:len(headers)]):
            continue
        records.append({"_row_id": f"{title}:{source_row}", **{header: _text(row[index]) if index < len(row) else "" for index, header in enumerate(headers)}})
    return {**preview, "headers": headers, "rows": records, "row_count": len(records)}


def _read_dynamic_tab(spreadsheet_id: str, title: str) -> dict[str, Any] | None:
    preview = _preview_tab(spreadsheet_id, title)
    if not preview:
        return None
    properties = _sheet_properties(spreadsheet_id, title)
    rows = read_sheet(spreadsheet_id, _tab_range(title, _bounded_tab_range(properties)))
    return _dynamic_tab_from_rows(title, rows, preview)


def _text(value: Any) -> str:
    return str(value or "").strip()


def _norm_header(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", value.lower())


def _money(value: Any) -> float | None:
    raw = _text(value).replace("$", "").replace(",", "").replace("(", "-").replace(")", "")
    if not raw:
        return None
    try:
        return round(float(raw), 2)
    except ValueError:
        return None


def _date(value: Any) -> str | None:
    raw = _text(value)
    if not raw:
        return None
    for fmt in ("%m/%d/%Y", "%m/%d/%y", "%Y-%m-%d", "%B %d, %Y", "%b %d, %Y"):
        try:
            return datetime.strptime(raw, fmt).date().isoformat()
        except ValueError:
            pass
    return raw


def _exception_tokens(raw_flags: str) -> list[str]:
    lowered = raw_flags.lower()
    if not lowered or lowered == "clean":
        return []
    tokens: list[str] = []
    if "correction" in lowered:
        tokens.append("Dimensional audit" if "dimension" in lowered else "UPS correction")
    if "2x" in lowered or "high charge" in lowered:
        tokens.append("High charge")
    if "wholesale delta" in lowered:
        tokens.append("Wholesale variance")
    if "no shipstation match" in lowered:
        tokens.append("No ShipStation match")
    if "service mismatch" in lowered:
        tokens.append("Service mismatch")
    return tokens or [raw_flags]


def _priority(tokens: list[str], gap: float | None, raw_status: str) -> str:
    if not tokens:
        return "clean"
    if raw_status.upper() == "RED" or "High charge" in tokens or abs(gap or 0) >= 25:
        return "high"
    return "review"


def _explanation(tokens: list[str]) -> str:
    messages = {
        "Dimensional audit": "UPS applied an audited dimensional-weight correction. Verify parcel dimensions and supporting evidence.",
        "UPS correction": "UPS applied a carrier correction. Compare the base charge, adjustment, and final billed amount.",
        "High charge": "The billed amount is materially higher than the ShipStation quote. Review rate, service, weight, and dimensions.",
        "Wholesale variance": "A wholesale shipment has a billed-versus-rated variance that requires accounting review.",
        "No ShipStation match": "No matching ShipStation rate was found. Confirm the tracking and order mapping before reconciliation.",
        "Service mismatch": "UPS billed a different service than the rated service. Confirm the selected and delivered service levels.",
    }
    return " ".join(messages.get(token, token) for token in tokens)


def _metadata(rows: list[list[Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for row in rows:
        first = _text(row[0] if row else "")
        if not first:
            continue
        value = next((_text(cell) for cell in row[1:] if _text(cell)), "")
        upper = first.upper()
        if upper.startswith("SUMMARY:"):
            label = first.split(":", 1)[1].strip().lower()
        elif upper.startswith("SUMMARY"):
            label = "summary"
            date_match = re.search(r"([A-Za-z]+\s+\d{1,2},\s+\d{4})", first)
            if date_match:
                result["invoice_date"] = _date(date_match.group(1))
        else:
            label = first.strip().lower()
        if "invoice date" in label:
            result["invoice_date"] = _date(value)
        elif "invoice number" in label:
            result["invoice_number"] = value
        elif "invoice total" in label or "invoice amount" in label or "amount due" in label:
            result["invoice_total"] = _money(value)
        elif "invoice shipment records" in label or "outbound packages" in label:
            result["invoice_shipment_records"] = int(float(value)) if value else None
    return result

def _period_date(tab: str, metadata: dict[str, Any]) -> str | None:
    if metadata.get("invoice_date"):
        return metadata["invoice_date"]
    match = re.fullmatch(r"([A-Za-z]+)\s+(\d{1,2})", tab.strip())
    if match:
        try:
            return datetime.strptime(f"{match.group(1)} {match.group(2)} {datetime.now().year}", "%B %d %Y").date().isoformat()
        except ValueError:
            pass
    return None


def _period_from_rows(tab: str, rows: list[list[Any]]) -> dict[str, Any] | None:
    if not rows or not any(_text(c) for c in rows[0]):
        return None
    headers = [_text(c) for c in rows[0]]
    normalized_index = {_norm_header(header): i for i, header in enumerate(headers) if header}

    def header_index(field: str) -> int:
        for alias in HEADER_ALIASES.get(field, []):
            idx = normalized_index.get(_norm_header(alias))
            if idx is not None:
                return idx
        return -1

    missing = sorted(field for field in REQUIRED_FIELDS if header_index(field) < 0)
    if missing:
        return {"tab": tab, "format_error": missing, "records": []}
    field_index = {field: header_index(field) for field in HEADER_ALIASES}
    meta = _metadata(rows[1:])
    records: list[dict[str, Any]] = []
    for source_row, row in enumerate(rows[1:], start=2):
        def cell(field: str) -> str:
            idx = field_index.get(field, -1)
            return _text(row[idx]) if 0 <= idx < len(row) else ""
        tracking = cell("tracking_number")
        if not tracking:
            continue
        if tracking.upper().startswith("SUMMARY"):
            break
        flags = cell("flags")
        tokens = _exception_tokens(flags)
        values = {field: _money(cell(field)) for field in MONEY_FIELDS}
        if values["billed_vs_rated_delta"] is None and values["ups_billed_amount"] is not None and values["shipstation_rated"] is not None:
            values["billed_vs_rated_delta"] = round(values["ups_billed_amount"] - values["shipstation_rated"], 2)
        if values["billed_vs_paid_delta"] is None and values["ups_billed_amount"] is not None and values["customer_paid_shipping"] is not None:
            values["billed_vs_paid_delta"] = round(values["ups_billed_amount"] - values["customer_paid_shipping"], 2)
        status = cell("status")
        destination = cell("destination")
        service_billed = cell("destination_service_billed")
        destination_service_billed = " / ".join(part for part in (destination, service_billed) if part)
        record = {
            "id": f"{tab}:{source_row}", "source_row": source_row, "tracking_number": tracking,
            "order_number": cell("order_number"), "channel": cell("channel") or "Unspecified",
            "order_type": cell("order_type") or "Unspecified", "ship_date": _date(cell("ship_date")),
            "destination_service_billed": destination_service_billed,
            "service_type_rated": cell("service_type_rated"), "raw_flags": flags,
            "normalized_exceptions": tokens, "raw_status": status,
            "normalized_status": "open_review" if tokens else "clean",
            "priority": _priority(tokens, values["billed_vs_rated_delta"], status),
            "explanation": _explanation(tokens), **values,
        }
        records.append(record)
    invoice_date = _period_date(tab, meta)
    invoice_number = meta.get("invoice_number") or ""
    return {
        "key": f"{invoice_date or tab}|{invoice_number or tab}", "tab": tab,
        "invoice_date": invoice_date, "invoice_number": invoice_number,
        "invoice_total": meta.get("invoice_total"), "records": records,
    }


def _read_period(spreadsheet_id: str, tab: str) -> dict[str, Any] | None:
    properties = _sheet_properties(spreadsheet_id, tab)
    rows = read_sheet(spreadsheet_id, _tab_range(tab, _bounded_tab_range(properties, columns=26)))
    return _period_from_rows(tab, rows)

def get_shipping_cost_control_data(force_refresh: bool = False) -> dict[str, Any]:
    if not force_refresh:
        cached = cache_get(CACHE_KEY)
        if cached:
            return cached
    connections = get_shipping_connections()
    if not connections:
        raise RuntimeError("SHIPPING_COST_CONTROL_SHEET_ID is not configured")
    default_connection = next((connection for connection in connections if connection.get("is_default")), connections[0])
    active_connections = [default_connection]
    periods = []
    format_errors = []
    dynamic_tabs = []
    for connection in active_connections:
        spreadsheet_id = connection["spreadsheet_id"]
        configured_tabs = connection.get("tabs") or []
        if connection.get("configured"):
            tab_specs = [item for item in configured_tabs if isinstance(item, dict) and item.get("enabled", True)]
        else:
            tab_specs = [{"title": title, "label": title, "enabled": True, "show_as_tab": False} for title in get_sheet_titles(spreadsheet_id, force_refresh=force_refresh)]
        titles = [_text(spec.get("title")) for spec in tab_specs if _text(spec.get("title"))]
        properties_by_title = {
            _text((sheet.get("properties") or {}).get("title")): sheet.get("properties") or {}
            for sheet in get_spreadsheet_sheets_metadata(spreadsheet_id, force_refresh=force_refresh)
        }
        preview_ranges = [_tab_range(title, _bounded_tab_range(properties_by_title[title], rows=20)) for title in titles if title in properties_by_title]
        titles = [title for title in titles if title in properties_by_title]
        preview_values = read_sheet_ranges(spreadsheet_id, preview_ranges)
        previews = {title: preview for title, range_a1 in zip(titles, preview_ranges) if (preview := _preview_rows(title, preview_values.get(range_a1, [])))}
        data_ranges = {title: _tab_range(title, _bounded_tab_range(properties_by_title[title])) for title in titles if title in previews}
        data_values = read_sheet_ranges(spreadsheet_id, list(data_ranges.values()))
        for spec in tab_specs:
            title = _text(spec.get("title"))
            if not title:
                continue
            dataset = _dynamic_tab_from_rows(title, data_values.get(data_ranges.get(title, ""), []), previews.get(title)) if title in previews else None
            if not dataset:
                continue
            for record in dataset["rows"]:
                record["_row_id"] = f"{connection['id']}:{record['_row_id']}"
            tab_key = f"{connection['id']}:{title}"
            if spec.get("show_as_tab", True):
                dynamic_tabs.append({**dataset, "label": _text(spec.get("label")) or title, "tab_key": tab_key, "connection_id": connection["id"], "connection_name": connection["name"], "sheet_url": connection["sheet_url"]})
            raw_rows = [dataset["headers"], *[[row.get(header, "") for header in dataset["headers"]] for row in dataset["rows"]]]
            period = _period_from_rows(title, raw_rows)
            if period and not period.get("format_error"):
                period["key"] = f"{connection['id']}:{period['key']}"
                periods.append(period)
            elif period and period.get("format_error"):
                format_errors.append({"tab": title, "connection_id": connection["id"], "missing": period["format_error"], "available_as_dynamic_tab": bool(spec.get("show_as_tab"))})
    periods.sort(key=lambda p: p.get("invoice_date") or "", reverse=True)
    result = {
        "spreadsheet_id": default_connection["spreadsheet_id"],
        "sheet_url": default_connection["sheet_url"],
        "active_connection_id": default_connection["id"],
        "connections": connections,
        "periods": periods,
        "dynamic_tabs": dynamic_tabs,
        "format_errors": format_errors,
    }
    cache_set(CACHE_KEY, result, ttl=CACHE_TTL)
    return result
