import re

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from typing import Any
from auth import require_section
from config import settings
from services.sheets import batch_update, get_sheet_id_by_title, read_sheet, read_sheet_cached, write_sheet

router = APIRouter(prefix="/api/productivity", tags=["productivity"])

DASHBOARD_TAB = "Dashboard"
APP_USAGE_TAB = "App Usage"
PRODUCTIVITY_READ_RANGE = "A6:ZZ"
DASHBOARD_HEADER_ROW = 6


class CellUpdate(BaseModel):
    sheet_row: int
    col_index: int
    value: Any


class ColumnAdd(BaseModel):
    name: str


PROTECTED_DASHBOARD_HEADERS = {
    "rank",
    "employee",
    "days worked",
    "avg hrs /day",
    "total hours",
    "active hours",
    "idle hours",
    "productive hours",
    "unproductive hours",
    "neutral hours",
    "break hours",
}


def normalize_header(value: Any) -> str:
    return re.sub(r"\s+", " ", str(value or "").replace("\n", " ")).strip()


def normalized_header_key(value: Any) -> str:
    return normalize_header(value).lower()


def col_letter(index: int) -> str:
    if index < 0:
        return ""
    result = ""
    while index >= 0:
        result = chr(65 + (index % 26)) + result
        index = (index // 26) - 1
    return result


def dashboard_start_index(row: list[Any]) -> int:
    return 1 if len(row) > 0 and str(row[0] or "").strip() == "" else 0


def dashboard_columns(raw_header_row: list[Any]) -> list[dict[str, Any]]:
    start_idx = dashboard_start_index(raw_header_row)
    columns = []
    for col_index in range(start_idx, len(raw_header_row)):
        header = normalize_header(raw_header_row[col_index])
        columns.append({
            "name": header,
            "col_index": col_index,
            "letter": col_letter(col_index),
        })
    return columns


def read_dashboard_header_row(spreadsheet_id: str) -> list[str]:
    raw_headers = read_sheet(spreadsheet_id, f"'{DASHBOARD_TAB}'!{DASHBOARD_HEADER_ROW}:{DASHBOARD_HEADER_ROW}")
    return raw_headers[0] if raw_headers and raw_headers[0] else []


def dashboard_header_at(spreadsheet_id: str, col_index: int) -> str:
    headers = read_dashboard_header_row(spreadsheet_id)
    return normalize_header(headers[col_index]) if col_index < len(headers) else ""


def ensure_editable_dashboard_column(spreadsheet_id: str, col_index: int) -> str:
    if col_index < 0:
        raise HTTPException(status_code=400, detail="Invalid column index")
    header = dashboard_header_at(spreadsheet_id, col_index)
    if normalized_header_key(header) in PROTECTED_DASHBOARD_HEADERS:
        raise HTTPException(status_code=400, detail=f"Built-in column '{header}' cannot be modified")
    return header

def clean_row(row: list[Any]) -> list[str]:
    # Filter out empty first element and strip whitespace from elements
    cleaned = []
    start_idx = 1 if len(row) > 0 and row[0] == '' else 0
    for val in row[start_idx:]:
        cleaned.append(str(val or "").strip())
    return cleaned

@router.get("/data", dependencies=[Depends(require_section("productivity"))])
def get_productivity_data(force: bool = False):
    spreadsheet_id = settings.PRODUCTIVITY_SHEET_ID
    try:
        # Read from row 6 (Dashboard tab)
        dash_raw = read_sheet_cached(
            spreadsheet_id,
            f"'{DASHBOARD_TAB}'!{PRODUCTIVITY_READ_RANGE}",
            ttl=60,
            force_refresh=force,
        )
        
        # Read from row 6 (App Usage tab)
        detail_raw = read_sheet_cached(
            spreadsheet_id,
            f"'{APP_USAGE_TAB}'!{PRODUCTIVITY_READ_RANGE}",
            ttl=60,
            force_refresh=force,
        )
        
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to read Google Sheet: {e}")

    # Parse Dashboard
    dashboard_data = {"headers": [], "columns": [], "rows": []}
    if dash_raw:
        columns = dashboard_columns(dash_raw[0])
        headers = [col["name"] for col in columns]
        dashboard_data["headers"] = headers
        dashboard_data["columns"] = columns
        
        for sheet_row, r in enumerate(dash_raw[1:], start=DASHBOARD_HEADER_ROW + 1):
            if not any(str(v or "").strip() for v in r): # skip blank rows
                continue
            row_dict = {"sheet_row": sheet_row}
            for col in columns:
                col_index = int(col["col_index"])
                h = str(col["name"])
                row_dict[h] = str(r[col_index]).strip() if col_index < len(r) else ""
            dashboard_data["rows"].append(row_dict)

    # Parse App Usage
    unproductive_details = {"headers": [], "rows": []}
    if detail_raw:
        headers = clean_row(detail_raw[0])
        unproductive_details["headers"] = headers
        
        for r in detail_raw[1:]:
            cleaned_r = clean_row(r)
            if not any(cleaned_r):
                continue
            row_dict = {}
            for i, h in enumerate(headers):
                row_dict[h] = cleaned_r[i] if i < len(cleaned_r) else ""
            unproductive_details["rows"].append(row_dict)

    return {
        "spreadsheet_id": spreadsheet_id,
        "dashboard": dashboard_data,
        "unproductive_details": unproductive_details
    }


@router.post("/dashboard/column", dependencies=[Depends(require_section("productivity", need_edit=True))])
def add_dashboard_column(data: ColumnAdd):
    name = normalize_header(data.name)
    if not name:
        raise HTTPException(status_code=400, detail="Column name cannot be empty")

    spreadsheet_id = settings.PRODUCTIVITY_SHEET_ID
    headers = read_dashboard_header_row(spreadsheet_id)
    col_index = len(headers)
    cell = f"'{DASHBOARD_TAB}'!{col_letter(col_index)}{DASHBOARD_HEADER_ROW}"

    try:
        write_sheet(spreadsheet_id, cell, [[name]], value_input_option="RAW")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to add dashboard column: {e}")

    return {"ok": True, "column": name, "cell": cell, "col_index": col_index, "letter": col_letter(col_index)}


@router.delete("/dashboard/column/{col_index}", dependencies=[Depends(require_section("productivity", need_edit=True))])
def delete_dashboard_column(col_index: int):
    spreadsheet_id = settings.PRODUCTIVITY_SHEET_ID
    ensure_editable_dashboard_column(spreadsheet_id, col_index)

    sheet_id = get_sheet_id_by_title(spreadsheet_id, DASHBOARD_TAB)
    if sheet_id is None:
        raise HTTPException(status_code=500, detail="Dashboard sheet tab was not found")

    try:
        batch_update(spreadsheet_id, [{
            "deleteDimension": {
                "range": {
                    "sheetId": sheet_id,
                    "dimension": "COLUMNS",
                    "startIndex": col_index,
                    "endIndex": col_index + 1,
                }
            }
        }])
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to delete dashboard column: {e}")

    return {"ok": True}


@router.put("/dashboard/cell", dependencies=[Depends(require_section("productivity", need_edit=True))])
def update_dashboard_cell(data: CellUpdate):
    if data.sheet_row <= DASHBOARD_HEADER_ROW:
        raise HTTPException(status_code=400, detail="Cannot edit dashboard header row")

    spreadsheet_id = settings.PRODUCTIVITY_SHEET_ID
    ensure_editable_dashboard_column(spreadsheet_id, data.col_index)

    cell = f"'{DASHBOARD_TAB}'!{col_letter(data.col_index)}{data.sheet_row}"
    try:
        write_sheet(spreadsheet_id, cell, [[str(data.value)]], value_input_option="RAW")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to update dashboard cell: {e}")

    return {"ok": True, "cell": cell, "value": data.value}
