"""Google Sheet feed for the Pre-Order Command Center.

Reads are a plain CSV export of the tab. The one write path is ``/update-cell``,
which puts a single workflow value back through the authenticated Sheets client;
every other structural mutation stays blocked.
"""

from __future__ import annotations

import csv
import io
import re
import urllib.request
from collections import Counter
from datetime import datetime, timezone
from typing import Any, Iterable

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

from auth import require_section
from config import settings


router = APIRouter(prefix="/api/preorder-dashboard", tags=["preorder-dashboard"])

SHEET_ID = settings.PREORDER_DASHBOARD_SHEET_ID
SHEET_GID = settings.PREORDER_DASHBOARD_SHEET_GID
SHEET_TAB = settings.PREORDER_DASHBOARD_SHEET_TAB
SHEET_URL = (
    f"https://docs.google.com/spreadsheets/d/{SHEET_ID}/edit"
    f"?gid={SHEET_GID}#gid={SHEET_GID}"
)
EXPORT_URL = (
    f"https://docs.google.com/spreadsheets/d/{SHEET_ID}/export"
    f"?format=csv&gid={SHEET_GID}"
)

WORKFLOW_STAGES = (
    "ACTION NEEDED",
    "FACTORY",
    "IN TRANSIT",
    "WAREHOUSE",
    "READY TO SHIP",
    "SHIPPED",
    "COMPLETED",
)
TERMINAL_STAGES = {"COMPLETED", "CANCELLED"}

FIELD_BY_HEADER = {
    "record id": "record_id",
    "order #": "order_number",
    "style": "style",
    "color": "color",
    "size": "size",
    "sku / variant": "sku_variant",
    "qty": "qty",
    "customer": "customer",
    "order date": "order_date",
    "payment": "payment",
    "fulfillment": "fulfillment",
    "shipment": "shipment",
    "tracking": "tracking",
    "ship date": "ship_date",
    "delivery": "delivery",
    "stage": "stage",
    "issue": "issue",
    "age": "age",
    "owner": "owner",
    "action": "action",
    "factory eta": "factory_eta",
    "factory / po": "factory_po",
    "factory shipment": "factory_shipment",
    "delay reason": "delay_reason",
    "source": "source",
    "system updated": "system_updated",
    "notes": "notes",
}


def _clean(value: Any) -> str:
    return str(value or "").strip()


def _display_number(value: str) -> str:
    """Remove spreadsheet-only .0 suffixes without changing identifiers."""
    value = _clean(value)
    if value.endswith(".0") and value[:-2].isdigit():
        return value[:-2]
    return value


def _normalize_order_key(order_number: str) -> str:
    """Normalize order number to a base identifier (e.g. '#4478-1' -> '4478')."""
    num = _clean(order_number).lstrip("#").strip()
    m = re.match(r"^([A-Za-z0-9]+)(?:-\d+)+$", num)
    if m and not num.upper().startswith("PO-"):
        return m.group(1).upper()
    return num.upper()


def deduplicate_preorder_records(records: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    """
    Deduplicate records so identical orders across sources or repeated rows do not appear.
    
    When an order exists in both the active ShipStation feed and legacy tracker,
    the live ShipStation records are kept and the duplicate legacy records are omitted.
    All other distinct orders and legitimate multiple line items are preserved.
    """
    raw_list = list(records)
    if not raw_list:
        return []

    shipstation_orders: dict[str, list[dict[str, Any]]] = {}
    for r in raw_list:
        src = _clean(r.get("source")).lower()
        rec_id = _clean(r.get("record_id"))
        if "shipstation" in src or rec_id.startswith("SS-"):
            key = _normalize_order_key(r.get("order_number", ""))
            if key:
                shipstation_orders.setdefault(key, []).append(r)

    deduped: list[dict[str, Any]] = []
    seen_record_ids: set[str] = set()
    seen_line_signatures: set[tuple[str, ...]] = set()

    for r in raw_list:
        rec_id = _clean(r.get("record_id"))
        if rec_id and rec_id in seen_record_ids:
            continue

        src = _clean(r.get("source")).lower()
        is_legacy = "legacy" in src or rec_id.startswith("LEG-")
        order_key = _normalize_order_key(r.get("order_number", ""))

        if is_legacy and order_key in shipstation_orders:
            ss_matches = shipstation_orders[order_key]
            leg_cust = _clean(r.get("customer")).lower()
            cust_matches = any(
                leg_cust in _clean(s.get("customer")).lower()
                or _clean(s.get("customer")).lower() in leg_cust
                or order_key in _clean(r.get("notes")).upper()
                for s in ss_matches
            )
            if cust_matches or not leg_cust:
                continue

        # Safeguard: prevent exact duplicate line items within the same order
        line_sig = (
            order_key,
            _clean(r.get("style")).upper(),
            _clean(r.get("color")).upper(),
            _clean(r.get("size")).upper(),
            _clean(r.get("sku_variant")).upper(),
            _clean(r.get("qty")),
            _clean(r.get("customer")).lower(),
        )
        if any(line_sig[1:5]) and line_sig in seen_line_signatures:
            continue
        if any(line_sig[1:5]):
            seen_line_signatures.add(line_sig)

        if rec_id:
            seen_record_ids.add(rec_id)
        deduped.append(r)

    return deduped


def _resolve_column_indexes(rows: list[list[str]]) -> tuple[int, dict[str, int]]:
    """Locate the header row and map each known field to its column index.

    The write path needs the same mapping the read path builds, so it lives
    here rather than inside ``parse_preorder_csv``: a cell update that guessed
    at the column order would silently write into the wrong column.
    """
    header_index = next(
        (
            index
            for index, row in enumerate(rows)
            if "record id" in {_clean(cell).lower() for cell in row}
            and "order #" in {_clean(cell).lower() for cell in row}
        ),
        -1,
    )
    if header_index < 0:
        raise ValueError(
            f"The '{SHEET_TAB}' tab is missing the expected Record ID and Order # columns."
        )

    headers = [_clean(cell).lower() for cell in rows[header_index]]
    column_indexes = {
        field: index
        for index, header in enumerate(headers)
        if (field := FIELD_BY_HEADER.get(header))
    }
    return header_index, column_indexes


def _column_letter(index: int) -> str:
    """0-based column index to its A1 letter (0 -> A, 25 -> Z, 26 -> AA)."""
    letters = ""
    index += 1
    while index:
        index, remainder = divmod(index - 1, 26)
        letters = chr(65 + remainder) + letters
    return letters


def parse_preorder_csv(csv_text: str) -> list[dict[str, Any]]:
    """Normalize the exact ``Pre-Order Data`` export into dashboard records."""
    rows = list(csv.reader(io.StringIO(csv_text)))
    if not rows:
        return []

    header_index, column_indexes = _resolve_column_indexes(rows)

    records: list[dict[str, Any]] = []
    for sheet_row, row in enumerate(rows[header_index + 1 :], start=header_index + 2):
        raw = {
            field: _clean(row[index]) if index < len(row) else ""
            for field, index in column_indexes.items()
        }
        if not raw.get("record_id"):
            continue

        record = {field: raw.get(field, "") for field in FIELD_BY_HEADER.values()}
        for field in ("order_number", "style", "size", "qty", "age"):
            record[field] = _display_number(record[field])
        record["stage"] = record["stage"].upper()
        record["sheet_row"] = sheet_row
        records.append(record)

    return deduplicate_preorder_records(records)


def build_dashboard_payload(records: Iterable[dict[str, Any]]) -> dict[str, Any]:
    items = list(records)
    stage_counts = Counter(_clean(item.get("stage")).upper() for item in items)
    active = [item for item in items if item.get("stage") not in TERMINAL_STAGES]
    missing_or_passed = {"missing eta", "eta passed"}
    synced_values = [
        _clean(item.get("system_updated"))
        for item in items
        if _clean(item.get("system_updated"))
    ]

    return {
        "sheet_id": SHEET_ID,
        "gid": SHEET_GID,
        "sheet_tab": SHEET_TAB,
        "sheet_url": SHEET_URL,
        "source_synced_at": max(synced_values, default=""),
        "fetched_at": datetime.now(timezone.utc).isoformat(),
        "summary": {
            "total_line_items": len(items),
            "open_line_items": len(active),
            "needs_attention": stage_counts["ACTION NEEDED"],
            "missing_passed_eta": sum(
                1
                for item in items
                if _clean(item.get("issue")).lower() in missing_or_passed
            ),
            "at_factory": stage_counts["FACTORY"],
            "shipped": stage_counts["SHIPPED"],
            "completed": stage_counts["COMPLETED"],
        },
        "workflow": {stage: stage_counts[stage] for stage in WORKFLOW_STAGES},
        "items": items,
    }


def _fetch_csv() -> str:
    request = urllib.request.Request(
        f"{EXPORT_URL}&_ts={int(datetime.now(timezone.utc).timestamp() * 1000)}",
        headers={"User-Agent": "TDO-Preorder-Dashboard/1.0"},
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        return response.read().decode("utf-8-sig", errors="replace")


@router.get("/config")
def get_sheet_config() -> dict[str, str]:
    return {
        "sheet_id": SHEET_ID,
        "gid": SHEET_GID,
        "sheet_tab": SHEET_TAB,
        "sheet_url": SHEET_URL,
        "mode": "read_write_cells",
    }


@router.get("/data")
def get_preorder_data(response: Response) -> dict[str, Any]:
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
    response.headers["Pragma"] = "no-cache"
    try:
        csv_text = _fetch_csv()
        _, column_indexes = _resolve_column_indexes(list(csv.reader(io.StringIO(csv_text))))
        payload = build_dashboard_payload(parse_preorder_csv(csv_text))
        payload["column_options"] = _column_options(column_indexes)
        return payload
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Failed to read the '{SHEET_TAB}' Google Sheet tab: {exc}",
        ) from exc


def _read_only_error() -> None:
    raise HTTPException(
        status_code=405,
        detail=(
            f"The '{SHEET_TAB}' tab is a read-only source. "
            "Workflow and note changes are stored in the browser."
        ),
    )


@router.post("/config")
@router.post("/add-column")
@router.post("/rename-column")
@router.post("/delete-column")
@router.post("/add-row")
@router.post("/delete-row")
def block_preorder_source_mutations() -> None:
    _read_only_error()


# ── write-back: the one mutation this source accepts ──────────────────

#: Which columns accept a write is decided by the SHEET, not by this file: a
#: column is editable exactly when the tab puts a ONE_OF_LIST validation rule on
#: it. The tab enforces those lists, so a hard-coded option set here would drift
#: and start writing values Sheets flags as invalid.
#:
#: A few columns are refused whatever the sheet says — they identify the record
#: or are written by the sync, and a value typed over them is either lost on the
#: next run or breaks the join.
NEVER_EDITABLE = frozenset({"record_id", "order_number", "source", "system_updated"})

#: Sampled rows for the validation read. A rule can sit on some rows and not
#: others, so a few are checked rather than only the first.
VALIDATION_RANGE = f"'{SHEET_TAB}'!A2:BZ6"

#: Used only when the validation read fails (no API access, transient error).
#: Losing the rules should degrade the board to the columns we know about, not
#: strip every dropdown off it.
FALLBACK_OPTIONS: dict[str, list[str]] = {
    "payment": ["Paid", "Pending", "Authorized", "Refunded", "Unknown"],
    "fulfillment": ["Not Shipped", "awaiting_shipment", "Fulfilled", "Partial", "Unfulfilled"],
    "shipment": ["Preparing", "In Transit", "Delivered", "Delayed", "On Hold"],
    "stage": [
        "ACTION NEEDED", "FACTORY", "IN TRANSIT", "WAREHOUSE",
        "READY TO SHIP", "SHIPPED", "COMPLETED", "CANCELLED",
    ],
}


def _column_options(column_indexes: dict[str, int]) -> dict[str, list[str]]:
    """The dropdown lists the tab itself defines, keyed by dashboard field.

    Only ``ONE_OF_LIST`` rules become dropdowns. A date or number rule also
    shows a control in Sheets, and rendering it as a list of nothing — or worse,
    a list built from a date — would be a worse answer than plain text.
    """
    try:
        from services.sheets import get_data_validations

        rules = get_data_validations(SHEET_ID, VALIDATION_RANGE)
    except Exception as exc:  # never let a validation read break the board
        print(f"[Preorder] validation read failed, using fallback options: {exc}")
        rules = {}

    options: dict[str, list[str]] = {}
    for field, index in column_indexes.items():
        if field in NEVER_EDITABLE:
            continue
        rule = rules.get(index) or {}
        if rule.get("type") != "ONE_OF_LIST":
            continue
        values = [value for value in rule.get("values", []) if value]
        if values:
            options[field] = values

    if not options:
        return {
            field: list(values)
            for field, values in FALLBACK_OPTIONS.items()
            if field in column_indexes
        }
    return options


class UpdateCellRequest(BaseModel):
    sheet_row: int = Field(ge=2, description="1-based sheet row; row 1+ is header")
    col_name: str
    value: str = Field(default="", max_length=500)
    col_index: int | None = None
    sheet_url: str | None = None


@router.post("/update-cell")
def update_preorder_cell(
    payload: UpdateCellRequest,
    user: dict = Depends(require_section("preorder_dashboard", need_edit=True)),
) -> dict[str, Any]:
    """Write one workflow value back to the connected tab."""
    from services.sheets import write_sheet

    col_name = _clean(payload.col_name).lower()
    if col_name in NEVER_EDITABLE:
        raise HTTPException(
            status_code=400,
            detail=f"'{col_name}' identifies the record or is written by the sync and cannot be edited here.",
        )
    if not SHEET_ID:
        raise HTTPException(status_code=503, detail="The Pre-Order sheet is not configured")

    # Resolve the column from the live header rather than trusting col_index:
    # the browser's idea of column order can be a page-load out of date, and a
    # stale index writes the right value into the wrong column.
    try:
        rows = list(csv.reader(io.StringIO(_fetch_csv())))
        _, column_indexes = _resolve_column_indexes(rows)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Failed to read the '{SHEET_TAB}' Google Sheet tab: {exc}",
        ) from exc

    col_index = column_indexes.get(col_name)
    if col_index is None:
        raise HTTPException(
            status_code=422,
            detail=f"The '{SHEET_TAB}' tab has no '{col_name}' column.",
        )

    allowed = _column_options(column_indexes)
    if col_name not in allowed:
        raise HTTPException(
            status_code=400,
            detail=(
                f"'{col_name}' is not an editable column. The tab defines a dropdown for: "
                f"{', '.join(sorted(allowed)) or 'no columns'}."
            ),
        )

    value = _clean(payload.value)
    # The tab enforces its own lists. Refusing here returns a clean error
    # instead of writing a cell Sheets immediately flags as invalid.
    if value and value not in allowed[col_name]:
        raise HTTPException(
            status_code=400,
            detail=(
                f"'{value}' is not one of the values the '{SHEET_TAB}' tab allows for "
                f"{col_name}: {', '.join(allowed[col_name])}."
            ),
        )
    range_name = f"'{SHEET_TAB}'!{_column_letter(col_index)}{payload.sheet_row}"
    try:
        # RAW, so a value somebody types beginning with "=" is stored as that
        # text instead of being evaluated as a formula.
        write_sheet(SHEET_ID, range_name, [[value]], value_input_option="RAW")
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Google Sheets rejected the update to {range_name}: {exc}",
        ) from exc

    return {
        "ok": True,
        "sheet_row": payload.sheet_row,
        "col_name": col_name,
        "value": value,
        "range": range_name,
    }
