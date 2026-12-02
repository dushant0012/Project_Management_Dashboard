"""Order-specific, four-tab Sheets adapter.

This module never writes dashboard workflow fields. Sheet writes use fresh source
versions, preserve formulas, and run under a workbook lock. Google Sheets has no
compare-and-swap API: edits made directly in Sheets between the final read and
write cannot be made transactional with an application database. Ambiguous rows
are deliberately read-only instead of guessing which teammate's work to attach.
"""
from __future__ import annotations

import hashlib
import json
import re
import threading
from collections import Counter
from datetime import datetime
from typing import Any
from urllib.parse import urlparse

from services import sheets


QUEUES = ("Pickups", "Pick List", "RF Hold Orders", "RISKEY")
PICK_GROUPS = ("Warehouse", "Sale Items / Numeros", "Wholesale")
_WORK_FIELDS = {"work status", "assignee", "work notes", "conflict", "last updated"}
# A fixed lock pool is bounded even when many users connect different workbooks.
_LOCKS = tuple(threading.RLock() for _ in range(64))


class SheetValidationError(ValueError):
    """The connection or requested source field is invalid."""


class SheetConflictError(ValueError):
    """The source changed or its item identity is ambiguous."""


class SheetWriteError(ValueError):
    """The requested write would overwrite a formula or reserved field."""


def validate_sheet_url(url: str) -> str:
    parsed = urlparse(str(url or "").strip())
    if parsed.scheme != "https" or parsed.netloc.lower() != "docs.google.com":
        raise SheetValidationError("Enter an HTTPS Google Sheets workbook URL.")
    match = re.fullmatch(r"/spreadsheets/d/([A-Za-z0-9_-]{10,128})(?:/(?:edit|view|preview))?/?", parsed.path)
    if not match:
        raise SheetValidationError("Enter the workbook URL containing /spreadsheets/d/ and its spreadsheet ID.")
    return match.group(1)


def _lock(spreadsheet_id: str) -> threading.RLock:
    return _LOCKS[int(hashlib.sha256(spreadsheet_id.encode()).hexdigest()[:8], 16) % len(_LOCKS)]


def _text(value: Any) -> str:
    return "" if value is None else str(value).strip()


def _cell(raw: list, index: int) -> str:
    return _text(raw[index]) if index < len(raw) else ""


def _column(index: int) -> str:
    result = ""
    index += 1
    while index:
        index, remainder = divmod(index - 1, 26)
        result = chr(65 + remainder) + result
    return result


def _quoted(queue: str) -> str:
    return "'" + queue.replace("'", "''") + "'"


def _header(value: Any) -> str:
    value = _text(value)
    folded = re.sub(r"\s+", " ", value.casefold())
    aliases = {"order#": "Order #", "order #": "Order #", "order number": "Order #", "sku": "SKU", "rack": "Rack"}
    return aliases.get(folded, value)


def _digest(value: Any) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def _metadata(spreadsheet_id: str) -> dict[str, dict]:
    # The shared metadata convenience helper serves stale data on errors. Here
    # connection validation must fail closed, so use its existing API transport.
    response = sheets._get_service().spreadsheets().get(
        spreadsheetId=spreadsheet_id,
        fields="sheets(properties(sheetId,title,gridProperties),merges)",
    ).execute(num_retries=sheets.NUM_RETRIES)
    tabs = {item["properties"]["title"]: item for item in response.get("sheets", [])}
    missing = [name for name in QUEUES if name not in tabs]
    if missing:
        raise SheetValidationError("The workbook is missing required tabs: " + ", ".join(missing) + ".")
    return {name: tabs[name] for name in QUEUES}


def _find_header(values: list[list], required: set[str], queue: str) -> int:
    for index, raw in enumerate(values[:100]):
        if required.issubset({_header(value).casefold() for value in raw}):
            return index
    raise SheetValidationError(f"{queue}: could not find the required column headers ({', '.join(sorted(required))}).")


def _positions(values: list[list], header_index: int, start: int, end: int, include_unnamed: bool = False) -> dict[str, int]:
    header = values[header_index]
    result: dict[str, int] = {}
    folded: set[str] = set()
    for column in range(start, end):
        name = _header(_cell(header, column))
        if not name and include_unnamed and any(_cell(raw, column) for raw in values[header_index + 1:]):
            name = f"Column {_column(column)}"
        if not name:
            continue
        if name.casefold() in _WORK_FIELDS:
            # Source work columns can exist, but must stay visibly distinct from
            # the dashboard's independently stored workflow fields.
            name = f"Sheet {name}"
        if name.casefold() in folded:
            # Real order workbooks can contain two source columns with the same
            # visible header (most commonly SKU). Keep the left-most header as
            # the canonical Orders field and expose every later physical column
            # under a stable, column-qualified label. This preserves all values
            # and an exact write target without blocking page creation.
            base_name = name
            name = f"{base_name} (column {_column(column)})"
            suffix = 2
            while name.casefold() in folded:
                name = f"{base_name} (column {_column(column)}, {suffix})"
                suffix += 1
        folded.add(name.casefold())
        result[name] = column
    return result


def _pick_group(value: str) -> str | None:
    name = value.casefold()
    if "wholesale" in name:
        return PICK_GROUPS[2]
    if "warehouse" in name:
        return PICK_GROUPS[0]
    if "sale" in name or "numero" in name:
        return PICK_GROUPS[1]
    return None


def _layouts(queue: str, values: list[list]) -> list[dict]:
    if not values:
        raise SheetValidationError(f"{queue}: the tab is empty; add its source headers before connecting.")
    if queue == "Pick List":
        header_index = next((index for index, row in enumerate(values[:100]) if sum(_header(cell) == "Order #" for cell in row) == 3), None)
        if header_index is None or header_index == 0:
            raise SheetValidationError("Pick List requires the Warehouse, Sale Items / Numeros and Wholesale groups above three Order # columns.")
        headers = values[header_index]
        order_columns = [index for index, value in enumerate(headers) if _header(value) == "Order #"]
        starts: list[int] = []
        for order_column in order_columns:
            previous_end = order_columns[len(starts) - 1] + 1 if starts else 0
            sku_columns = [column for column in range(previous_end, order_column) if _header(_cell(headers, column)) == "SKU"]
            if len(sku_columns) != 1:
                raise SheetValidationError("Each Pick List group must contain one SKU column before its Order # column.")
            start = sku_columns[0]
            # The existing Warehouse block includes a Date before SKU. Preserve
            # it without projecting that date onto the neighboring groups. Do
            # not backtrack later groups: when sections have no blank spacer,
            # the preceding cell is the prior group's trailing notes column.
            if not starts:
                while start > previous_end and _cell(headers, start - 1):
                    start -= 1
            starts.append(start)
        result = []
        for index, start in enumerate(starts):
            end = starts[index + 1] if index < 2 else max(map(len, values))
            names = {_pick_group(_cell(row, col)) for row in values[:header_index] for col in range(start, end)} - {None}
            if len(names) != 1 or next(iter(names)) != PICK_GROUPS[index]:
                raise SheetValidationError("Pick List group headings must identify Warehouse, Sale Items / Numeros and Wholesale, in that order.")
            positions = _positions(values, header_index, start, end)
            result.append({"group": PICK_GROUPS[index], "header_index": header_index, "positions": positions, "start": start, "end": max(positions.values()) + 1})
        return result
    required = {"order #", "status"} if queue == "Pickups" else ({"order #", "rf", "status", "final status"} if queue == "RF Hold Orders" else {"order #"})
    header_index = _find_header(values, required, queue)
    position_values = values
    if queue == "Pickups":
        header = list(values[header_index])
        sku_columns = [column for column, value in enumerate(header) if _header(value) == "SKU"]
        if (
            len(sku_columns) == 2
            and "Style No" not in {_header(value) for value in header}
            and _header(_cell(header, sku_columns[1] + 1)).casefold() in {"yes", "no"}
        ):
            header[sku_columns[1]] = "Style No"
            position_values = [*values]
            position_values[header_index] = header
    positions = _positions(position_values, header_index, 0, max(map(len, values)), include_unnamed=True)
    if queue == "Pickups":
        # The live Pickups layout leaves the style-number header blank directly
        # before its final NO column. Give that one known source column a useful
        # display name without guessing names for any other blank headers.
        header = values[header_index]
        named_columns = [column for column in range(max(map(len, values))) if _cell(header, column)]
        final_named_column = named_columns[-1] if named_columns else -1
        style_column = final_named_column - 1
        generated_name = f"Column {_column(style_column)}" if style_column >= 0 else ""
        if (
            final_named_column >= 1
            and _header(_cell(header, final_named_column)).casefold() == "no"
            and not _cell(header, style_column)
            and generated_name in positions
            and "Style No" not in positions
        ):
            positions = {
                ("Style No" if name == generated_name else name): column
                for name, column in positions.items()
            }
    # Column A in the original Pickups workbook is an unnamed item identifier.
    # Show its literal location, not an invented source header or vendor name.
    if queue == "Pickups" and "SKU" not in positions and not _cell(values[header_index], 0):
        positions.setdefault("Column A", 0)
        positions = dict(sorted(positions.items(), key=lambda item: item[1]))
    return [{"group": "", "header_index": header_index, "positions": positions, "start": 0, "end": max(positions.values()) + 1}]


def _source_status(fields: dict[str, str]) -> str:
    lower = {name.casefold(): value for name, value in fields.items()}
    # Final outcome has priority for RF holds, while all original fields remain
    # available in source_fields so no policy decision is inferred from notes.
    return next((lower[name] for name in ("final status", "review status", "source status", "status") if lower.get(name)), "")


def _date(fields: dict[str, str]) -> tuple[str | None, str | None]:
    lower = {name.casefold(): (name, value) for name, value in fields.items()}
    candidates = ("ship-by date", "ship by date", "ship-by", "ship by", "shipbydate", "date", "date flagged iso")
    for candidate in candidates:
        if candidate not in lower or not lower[candidate][1]:
            continue
        name, value = lower[candidate]
        for pattern in ("%Y-%m-%d", "%m/%d/%Y", "%m/%d/%y", "%Y/%m/%d"):
            try:
                return datetime.strptime(value, pattern).date().isoformat(), name
            except ValueError:
                pass
        try:
            return datetime.fromisoformat(value.replace("Z", "+00:00")).date().isoformat(), name
        except ValueError:
            # Do not infer a year for values like 10/21, or borrow another
            # group's date. An invalid actual ship-by date also stays unknown.
            return None, name
    return None, None


def _parse_queue(spreadsheet_id: str, queue: str, values: list[list], metadata: dict) -> dict:
    layouts = _layouts(queue, values)
    rows = []
    all_fields = list(dict.fromkeys(name for layout in layouts for name in layout["positions"]))
    for layout in layouts:
        positions = layout["positions"]
        for row_index in range(layout["header_index"] + 1, len(values)):
            raw = values[row_index]
            fields = {name: _cell(raw, col) for name, col in positions.items()}
            if not any(fields.values()):
                continue
            order = fields.get("Order #", "")
            sku = fields.get("SKU", fields.get("Column A", "") if queue == "Pickups" else "")
            warning = None
            if not order or (queue in ("Pickups", "Pick List") and not sku):
                warning = "Missing order number or item identifier. Complete the source identity in Sheets before saving dashboard work."
            identity = [spreadsheet_id, queue, layout["group"], order.casefold(), sku.casefold()]
            base_key = "order-" + _digest(identity)[:32]
            date, date_field = _date(fields)
            identity_fields = {"Order #", "SKU"}
            if queue == "Pickups" and "SKU" not in positions:
                identity_fields.add("Column A")
            rows.append({
                "key": base_key, "queue": queue, "group": layout["group"], "order_number": order, "sku": sku,
                "source_status": _source_status(fields), "source_fields": fields,
                "source_url": f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit#gid={metadata['properties']['sheetId']}&range={_column(layout['start'])}{row_index + 1}",
                "source_version": _digest([layout["group"], fields]), "date": date, "date_field": date_field,
                "identity_warning": warning, "editable": not warning,
                "editable_fields": [name for name in positions if name not in identity_fields],
                "_base_key": base_key, "_row": row_index + 1, "_positions": positions,
            })
    duplicates = Counter(row["key"] for row in rows)
    for row in rows:
        if duplicates[row["key"]] > 1:
            row["identity_warning"] = "Duplicate order/item identity in this group. Resolve the duplicate in Sheets before assigning work or editing this line."
        if row["identity_warning"]:
            row["editable"] = False
            row["key"] += f"-ambiguous-{row['_row']}"
    return {"name": queue, "fields": all_fields, "fields_by_group": {layout["group"]: list(layout["positions"]) for layout in layouts},
            "groups": [layout["group"] for layout in layouts if layout["group"]], "rows": rows,
            "_layouts": layouts, "_metadata": metadata, "_values": values}


def _dropdown_options(
    spreadsheet_id: str,
    source: dict,
    metadata: dict,
    *,
    force_refresh: bool = False,
) -> dict[str, list[str]]:
    """Read each managed tab's dropdown rules once per column, never per row."""
    if source.get("name") not in QUEUES or not source.get("_layouts"):
        return {}
    layouts = source["_layouts"]
    positions_by_field: dict[str, list[int]] = {}
    for layout in layouts:
        for field, column in layout.get("positions", {}).items():
            positions_by_field.setdefault(field, []).append(column)
    if not positions_by_field:
        return {}
    first_data_row = min(int(layout["header_index"]) + 2 for layout in layouts)
    grid_rows = int(metadata.get("properties", {}).get("gridProperties", {}).get("rowCount", first_data_row))
    last_data_row = min(max(first_data_row, grid_rows), first_data_row + 499)
    last_column = max(column for columns in positions_by_field.values() for column in columns)
    validation_range = f"{_quoted(source['name'])}!A{first_data_row}:{_column(last_column)}{last_data_row}"
    rules = sheets.get_data_validations(spreadsheet_id, validation_range, force_refresh=force_refresh)

    rules_by_field = {
        field: [rules[column] for column in columns
                if column in rules and rules[column].get("type") in {"ONE_OF_LIST", "ONE_OF_RANGE"}]
        for field, columns in positions_by_field.items()
    }
    rules_by_field = {field: field_rules for field, field_rules in rules_by_field.items() if field_rules}
    range_names = list(dict.fromkeys(
        str(rule.get("values", [""])[0]).strip().lstrip("=")
        for field_rules in rules_by_field.values()
        for rule in field_rules
        if rule.get("type") == "ONE_OF_RANGE" and rule.get("values")
        and str(rule.get("values", [""])[0]).strip().lstrip("=")
    ))
    range_values = {
        range_name: sheets.read_sheet_cached(
            spreadsheet_id, range_name, ttl=300, force_refresh=force_refresh,
        )
        for range_name in range_names
    }

    result: dict[str, list[str]] = {}
    for field, field_rules in rules_by_field.items():
        candidates = []
        for rule in field_rules:
            if rule.get("type") == "ONE_OF_RANGE":
                range_name = str(rule.get("values", [""])[0]).strip().lstrip("=")
                candidates.extend(value for row in range_values.get(range_name, []) for value in row)
            else:
                candidates.extend(rule.get("values", []))
        observed = [row.get("source_fields", {}).get(field, "") for row in source.get("rows", [])]
        result[field] = list(dict.fromkeys(
            str(value).strip() for value in [*candidates, *observed] if str(value).strip()
        ))[:200]
    return result


def load_workbook(url: str) -> dict:
    spreadsheet_id = validate_sheet_url(url)
    with _lock(spreadsheet_id):
        # Entire named ranges include columns added after initial connection.
        # Only the four agreed tabs are ever read, not every workbook tab.
        ranges = [_quoted(queue) for queue in QUEUES]
        # Validate required tabs before requesting any cell values. The call is
        # off the page-creation response path, so this keeps failures cheap and
        # preserves the gateway's no-partial-read behavior.
        metadata = _metadata(spreadsheet_id)
        values = sheets.read_sheet_ranges(spreadsheet_id, ranges)
        queues = []
        for queue in QUEUES:
            source = _parse_queue(spreadsheet_id, queue, values.get(_quoted(queue), []), metadata[queue])
            source["dropdown_options"] = _dropdown_options(spreadsheet_id, source, metadata[queue])
            queues.append(source)
        return {"spreadsheet_id": spreadsheet_id, "sheet_url": f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit",
                "queues": queues}


def _load_queue(url: str, queue: str) -> dict:
    """Load one guarded queue when a source write needs fresh row coordinates."""
    spreadsheet_id = validate_sheet_url(url)
    if queue not in QUEUES:
        raise SheetValidationError("Choose one of the four Order Management queues.")
    metadata = _metadata(spreadsheet_id)
    range_name = _quoted(queue)
    values = sheets.read_sheet_ranges(spreadsheet_id, [range_name])
    source = _parse_queue(spreadsheet_id, queue, values.get(range_name, []), metadata[queue])
    source["dropdown_options"] = _dropdown_options(spreadsheet_id, source, metadata[queue])
    return source


def _queue(workbook: dict, name: str) -> dict:
    if name not in QUEUES:
        raise SheetValidationError("Choose one of the four Order Management queues.")
    return next(queue for queue in workbook["queues"] if queue["name"] == name)


def _clean_values(values: dict, positions: dict) -> dict[str, str]:
    if not isinstance(values, dict) or not values:
        raise SheetValidationError("Provide at least one source field.")
    if set(values) - set(positions):
        raise SheetValidationError("Unknown source column. Refresh the sheet before editing.")
    cleaned = {}
    for name, value in values.items():
        if value is not None and not isinstance(value, (str, int, float, bool)):
            raise SheetValidationError("Source fields must contain plain text values.")
        text = "" if value is None else str(value)
        if len(text) > 20000:
            raise SheetValidationError("Source values must be at most 20,000 characters.")
        cleaned[name] = text
    return cleaned


def _formula_values(spreadsheet_id: str, queue: str) -> list[list]:
    return sheets.read_sheet(spreadsheet_id, _quoted(queue), value_render_option="FORMULA")


def _read_row_snapshot(spreadsheet_id: str, row: dict) -> tuple[list[str], set[int]]:
    """Read formatted values and formulas together immediately before a write."""
    range_name = f"{_quoted(row['queue'])}!A{row['_row']}:{_column(max(row['_positions'].values()))}{row['_row']}"
    response = sheets._get_service().spreadsheets().get(
        spreadsheetId=spreadsheet_id, ranges=[range_name], includeGridData=True,
        fields="sheets/data/rowData/values(formattedValue,userEnteredValue)",
    ).execute(num_retries=sheets.NUM_RETRIES)
    grids = [grid for sheet in response.get("sheets", []) for grid in sheet.get("data", [])]
    raw = grids[0].get("rowData", [{}])[0].get("values", []) if grids and grids[0].get("rowData") else []
    values = [_text(cell.get("formattedValue", cell.get("userEnteredValue", {}).get("stringValue", ""))) for cell in raw]
    formulas = {index for index, cell in enumerate(raw) if "formulaValue" in cell.get("userEnteredValue", {})}
    return values, formulas


def write_row(url: str, record_key: str, expected_source_version: str, changes: dict, source_record: dict | None = None) -> dict:
    spreadsheet_id = validate_sheet_url(url)
    with _lock(spreadsheet_id):
        # Persisted snapshots deliberately omit physical row/column mappings.
        # Resolve only the record's guarded queue instead of downloading all
        # four worksheets before every cell edit.
        source = None
        if source_record is not None and source_record.get("key") == record_key and source_record.get("queue") in QUEUES:
            source = _load_queue(url, source_record["queue"])
            row = next((item for item in source["rows"] if item["key"] == record_key), None)
        elif source_record is None:
            workbook = load_workbook(url)
            source = next((queue for queue in workbook["queues"] if any(item["key"] == record_key for item in queue["rows"])), None)
            row = next((item for item in source["rows"] if item["key"] == record_key), None) if source else None
        else:
            row = None
        if row is None or row["identity_warning"]:
            raise SheetConflictError("This item was removed or its identity is ambiguous. Refresh before editing.")
        if not expected_source_version or row["source_version"] != expected_source_version:
            raise SheetConflictError("Source information changed. Refresh and review it before saving.")
        cleaned = _clean_values(changes, row["_positions"])
        if set(cleaned) - set(row["editable_fields"]):
            raise SheetWriteError("Order number and SKU/item identity must be changed in Sheets; they link saved dashboard work to the item.")
        for name, value in cleaned.items():
            allowed = (source or {}).get("dropdown_options", {}).get(name)
            if allowed is not None and value and value not in allowed:
                raise SheetWriteError(f"'{value}' is not a current dropdown choice for '{name}'. Refresh and choose a Sheet option.")
        current, formulas = _read_row_snapshot(spreadsheet_id, row)
        fields = {name: _cell(current, column) for name, column in row["_positions"].items()}
        if _digest([row["group"], fields]) != expected_source_version:
            raise SheetConflictError("This source row moved or changed while preparing the edit. Refresh before saving.")
        for name in cleaned:
            if row["_positions"][name] in formulas:
                raise SheetWriteError(f"'{name}' is calculated by a sheet formula and cannot be overwritten from the dashboard.")
        updates = [{"range": f"{_quoted(row['queue'])}!{_column(row['_positions'][name])}{row['_row']}", "values": [[value]]} for name, value in cleaned.items()]
        # RAW prevents user notes beginning with '=' becoming spreadsheet code.
        # No retry after an uncertain write: users refresh to inspect its result.
        sheets.batch_write_cells(spreadsheet_id, updates, value_input_option="RAW", retry_on_error=False)
        # RAW writes preserve these exact strings. Update the request snapshot so
        # the UI can respond immediately; the invalidated shared cache is fully
        # reconciled on the next normal read.
        row["source_fields"] = {**row["source_fields"], **cleaned}
        row["source_status"] = _source_status(row["source_fields"])
        row["date"], row["date_field"] = _date(row["source_fields"])
        row["source_version"] = _digest([row["group"], row["source_fields"]])
        return row


def add_row(url: str, queue: str, group: str, values: dict) -> None:
    if queue not in QUEUES:
        raise SheetValidationError("New source items can be added to Pickups, Pick List, RF Hold Orders, or RISKEY.")
    spreadsheet_id = validate_sheet_url(url)
    with _lock(spreadsheet_id):
        workbook = load_workbook(url)
        source = _queue(workbook, queue)
        layout = next((item for item in source["_layouts"] if item["group"] == (group or "")), None)
        if layout is None:
            raise SheetValidationError("Choose the group this source item belongs to.")
        cleaned = _clean_values(values, layout["positions"])
        sku_field = "SKU" if "SKU" in layout["positions"] else "Column A"
        order, sku = _text(cleaned.get("Order #")), _text(cleaned.get(sku_field))
        item_queue = queue in ("Pickups", "Pick List")
        if not order or (item_queue and not sku):
            raise SheetValidationError(f"Order # and {sku_field} are required for a new item." if item_queue else "Order # is required for a new item.")
        duplicate = any(
            row["order_number"].casefold() == order.casefold()
            and row["group"] == layout["group"]
            and (not item_queue or row["sku"].casefold() == sku.casefold())
            for row in source["rows"]
        )
        if duplicate:
            raise SheetConflictError("That order/item already exists in this group. Edit the existing line instead.")
        dropdowns = source.get("dropdown_options") or {}
        for name, value in cleaned.items():
            allowed = dropdowns.get(name)
            if allowed is not None and _text(value) and _text(value) not in allowed:
                raise SheetWriteError(f"'{value}' is not a current dropdown choice for '{name}'. Refresh and choose a Sheet option.")
        # Append after ALL physical content, including formulas returning blank.
        # Writing only this group's cells leaves neighboring groups untouched.
        formula_values = _formula_values(spreadsheet_id, queue)
        row_index = max(len(formula_values), layout["header_index"] + 1)
        props = source["_metadata"]["properties"]
        requests = []
        grid_rows = props.get("gridProperties", {}).get("rowCount", 1000)
        if row_index >= grid_rows:
            requests.append({"appendDimension": {"sheetId": props["sheetId"], "dimension": "ROWS", "length": row_index - grid_rows + 1}})
        for name, value in cleaned.items():
            requests.append({"updateCells": {"range": {"sheetId": props["sheetId"], "startRowIndex": row_index, "endRowIndex": row_index + 1, "startColumnIndex": layout["positions"][name], "endColumnIndex": layout["positions"][name] + 1}, "rows": [{"values": [{"userEnteredValue": {"stringValue": value}}]}], "fields": "userEnteredValue"}})
        sheets.batch_update(spreadsheet_id, requests, retry_on_error=False)


def add_column(
    url: str,
    queue: str,
    group: str,
    name: str,
    *,
    column_type: str = "text",
    options: list[str] | None = None,
    initial_value: str = "",
) -> None:
    name = _text(name)
    if not name or len(name) > 80 or any(ord(char) < 32 for char in name) or name.startswith("="):
        raise SheetValidationError("Use a plain source column name of 1–80 characters.")
    if name.casefold() in _WORK_FIELDS or name.casefold().startswith("sheet "):
        raise SheetValidationError("Dashboard workflow columns are saved separately. Choose a source-information column name.")
    if name.casefold() == "last synced / updated":
        raise SheetValidationError("Last synced / updated is a read-only system column.")
    if column_type not in {"dropdown", "text", "boolean", "emoji", "color", "date", "url"}:
        raise SheetValidationError("Unknown source column type.")
    clean_options = list(dict.fromkeys(_text(value)[:200] for value in (options or []) if _text(value)))[:100]
    initial_value = str(initial_value or "").strip()[:200]
    if column_type == "dropdown" and initial_value and initial_value not in clean_options:
        raise SheetValidationError("The initial value must be one of the dropdown choices.")
    spreadsheet_id = validate_sheet_url(url)
    with _lock(spreadsheet_id):
        workbook = load_workbook(url)
        source = _queue(workbook, queue)
        layout = next((item for item in source["_layouts"] if item["group"] == (group or "")), None)
        if layout is None:
            raise SheetValidationError("Choose the Pick List group for the new source column.")
        if _header(name).casefold() in {field.casefold() for field in layout["positions"]}:
            raise SheetValidationError("That source column already exists in this group.")
        column = layout["end"]
        props = source["_metadata"]["properties"]
        # A physical insertion lets Sheets relocate neighboring groups/formula
        # references itself. Never rebuild or rewrite the entire worksheet.
        grid_columns = props.get("gridProperties", {}).get("columnCount", 26)
        structural_request = ({"appendDimension": {"sheetId": props["sheetId"], "dimension": "COLUMNS", "length": column - grid_columns + 1}}
                              if column >= grid_columns else
                              {"insertDimension": {"range": {"sheetId": props["sheetId"], "dimension": "COLUMNS", "startIndex": column, "endIndex": column + 1}, "inheritFromBefore": column > 0}})
        data_range = {
            "sheetId": props["sheetId"],
            "startRowIndex": layout["header_index"] + 1,
            "endRowIndex": max(layout["header_index"] + 2, int(props.get("gridProperties", {}).get("rowCount", 1000))),
            "startColumnIndex": column,
            "endColumnIndex": column + 1,
        }
        requests = [structural_request,
                    {"updateCells": {"range": {"sheetId": props["sheetId"], "startRowIndex": layout["header_index"], "endRowIndex": layout["header_index"] + 1, "startColumnIndex": column, "endColumnIndex": column + 1}, "rows": [{"values": [{"userEnteredValue": {"stringValue": name}}]}], "fields": "userEnteredValue"}}]
        if column_type == "date":
            requests.append({"repeatCell": {"range": data_range, "cell": {"userEnteredFormat": {"numberFormat": {"type": "DATE", "pattern": "yyyy-mm-dd"}}}, "fields": "userEnteredFormat.numberFormat"}})
        elif column_type == "boolean":
            requests.append({"setDataValidation": {"range": data_range, "rule": {"condition": {"type": "BOOLEAN"}, "strict": False, "showCustomUi": True}}})
        elif column_type == "dropdown" and clean_options:
            requests.append({"setDataValidation": {"range": data_range, "rule": {"condition": {"type": "ONE_OF_LIST", "values": [{"userEnteredValue": value} for value in clean_options]}, "strict": False, "showCustomUi": True}}})
        sheets.batch_update(spreadsheet_id, requests, retry_on_error=False)
        if initial_value:
            row_numbers = [int(row["_row"]) for row in source["rows"] if row.get("group") == layout["group"]]
            for start in range(0, len(row_numbers), 500):
                updates = [
                    {"range": f"{_quoted(queue)}!{_column(column)}{row_number}", "values": [[initial_value]]}
                    for row_number in row_numbers[start:start + 500]
                ]
                if updates:
                    sheets.batch_write_cells(spreadsheet_id, updates, value_input_option="RAW", retry_on_error=False)
