from __future__ import annotations

from collections import Counter
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from auth import require_section
from services.dashboard_features import enforce_dashboard_feature
from services.sheets import read_sheet_cached, write_sheet


SPREADSHEET_ID = "1h04g2YrRJwbbLnLfDUfoLDDLUHKKkijD7CWzkCH_o0Q"
SHEET_GID = 887408492
SHEET_TAB = "RISKEY"
SHEET_URL = (
    f"https://docs.google.com/spreadsheets/d/{SPREADSHEET_ID}/edit"
    f"?gid={SHEET_GID}#gid={SHEET_GID}"
)
SHEET_RANGE = f"'{SHEET_TAB}'!A:K"

EXPECTED_HEADERS = [
    "Date Flagged",
    "Order #",
    "Customer",
    "Risk Level",
    "Why it was flagged",
    "Warning signs",
    "What we should review",
    "Order value",
    "Review status",
    "Reviewer notes",
    "Resolution date",
]


router = APIRouter(
    prefix="/api/risky-orders",
    tags=["risky-orders"],
    dependencies=[Depends(require_section("risky_orders"))],
)


class RiskyOrderCellUpdate(BaseModel):
    sheet_row: int
    col_index: int
    value: str


def _col_letter(index: int) -> str:
    result = ""
    n = index
    while n >= 0:
        result = chr(65 + (n % 26)) + result
        n = (n // 26) - 1
    return result


def _clean(value: Any) -> str:
    return str(value or "").strip()


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _normalize_header(value: str) -> str:
    return " ".join(_clean(value).lower().split())


def _summary(rows: list[dict[str, Any]]) -> dict[str, Any]:
    risk_counts = Counter(_clean(row.get("risk_level")) or "Unspecified" for row in rows)
    status_counts = Counter(_clean(row.get("review_status")) or "Unspecified" for row in rows)
    pending = sum(
        1
        for row in rows
        if "pending" in _clean(row.get("review_status")).lower()
        or not _clean(row.get("review_status"))
    )
    high = sum(
        1
        for row in rows
        if _clean(row.get("risk_level")).lower() in {"high", "critical"}
    )
    return {
        "total": len(rows),
        "pending_review": pending,
        "high_risk": high,
        "risk_counts": dict(risk_counts),
        "status_counts": dict(status_counts),
    }


def _read_sheet(force_refresh: bool = False) -> dict[str, Any]:
    try:
        sheet_title = SHEET_TAB
        raw = read_sheet_cached(
            SPREADSHEET_ID,
            SHEET_RANGE,
            ttl=60,
            force_refresh=force_refresh,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Failed to read Risky Orders sheet: {exc}")

    if not raw:
        headers = EXPECTED_HEADERS
        data_rows: list[list[str]] = []
    else:
        headers = [_clean(cell) or f"Column {idx + 1}" for idx, cell in enumerate(raw[0])]
        data_rows = raw[1:]

    # Keep the UI stable if the sheet grows or a header is accidentally blank.
    if len(headers) < len(EXPECTED_HEADERS):
        headers.extend(EXPECTED_HEADERS[len(headers):])

    header_indexes = {_normalize_header(header): idx for idx, header in enumerate(headers)}

    def value(row: list[str], header: str) -> str:
        idx = header_indexes.get(_normalize_header(header))
        return _clean(row[idx]) if idx is not None and idx < len(row) else ""

    rows: list[dict[str, Any]] = []
    for offset, row in enumerate(data_rows, start=2):
        if not any(_clean(cell) for cell in row):
            continue
        values = [_clean(row[idx]) if idx < len(row) else "" for idx in range(len(headers))]
        rows.append({
            "id": value(row, "Order #") or f"row_{offset}",
            "sheet_row": offset,
            "values": values,
            "date_flagged": value(row, "Date Flagged"),
            "order_number": value(row, "Order #"),
            "customer": value(row, "Customer"),
            "risk_level": value(row, "Risk Level"),
            "why_flagged": value(row, "Why it was flagged"),
            "warning_signs": value(row, "Warning signs"),
            "review_items": value(row, "What we should review"),
            "order_value": value(row, "Order value"),
            "review_status": value(row, "Review status"),
            "reviewer_notes": value(row, "Reviewer notes"),
            "resolution_date": value(row, "Resolution date"),
        })

    fetched_at = _now_iso()
    return {
        "spreadsheet_id": SPREADSHEET_ID,
        "sheet_gid": SHEET_GID,
        "sheet_name": sheet_title,
        "sheet_url": SHEET_URL,
        "range": f"'{sheet_title}'!A:K",
        "headers": headers,
        "columns": [
            {"name": header, "col_index": idx, "letter": _col_letter(idx)}
            for idx, header in enumerate(headers)
        ],
        "rows": rows,
        "summary": _summary(rows),
        "fetched_at": fetched_at,
        "last_sync_at": fetched_at,
    }


@router.get("/data")
def get_risky_orders(
    force: bool = False,
    metadata: bool = False,
    user: dict = Depends(require_section("risky_orders")),
):
    features = ("overview", "connection_sheet", "connection") if metadata else ("overview",)
    for feature in features:
        try:
            enforce_dashboard_feature(user, "risky_orders", f"can_feature_risky_{feature}")
            break
        except HTTPException as exc:
            if exc.status_code != 403:
                raise
    else:
        raise HTTPException(status_code=403, detail="Access denied for this Risky Orders tab")
    if force:
        enforce_dashboard_feature(user, "risky_orders", "can_feature_risky_refresh")
    result = _read_sheet(force_refresh=force)
    if metadata:
        # Connection tabs need source/schema metadata, never customer rows or
        # review counts. Keep an allowlist so future payload fields stay private.
        return {key: result.get(key) for key in (
            "spreadsheet_id", "sheet_gid", "sheet_name", "sheet_url", "range",
            "headers", "columns", "fetched_at", "last_sync_at",
        )}
    return result


@router.put("/cell")
def update_risky_order_cell(
    payload: RiskyOrderCellUpdate,
    user: dict = Depends(require_section("risky_orders", need_edit=True)),
):
    enforce_dashboard_feature(user, "risky_orders", "can_feature_risky_edit_rows")
    if payload.sheet_row < 2:
        raise HTTPException(status_code=400, detail="Cannot edit the header row")
    if payload.col_index < 0 or payload.col_index >= len(EXPECTED_HEADERS):
        raise HTTPException(status_code=400, detail="Column index is out of range")

    # Workflow fields editable from the Risky Orders UI.
    editable_headers = {"Risk Level", "Review status", "Reviewer notes", "Resolution date"}
    target_header = EXPECTED_HEADERS[payload.col_index]
    if target_header not in editable_headers:
        raise HTTPException(status_code=403, detail=f"{target_header} is read-only")

    try:
        sheet_title = SHEET_TAB
        cell_range = f"'{sheet_title}'!{_col_letter(payload.col_index)}{payload.sheet_row}"
        write_sheet(SPREADSHEET_ID, cell_range, [[payload.value]], value_input_option="RAW")
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Failed to update Risky Orders sheet: {exc}")

    return {
        "ok": True,
        "sheet_row": payload.sheet_row,
        "col_index": payload.col_index,
        "cell": cell_range,
        "value": payload.value,
        "updated_by": user.get("id"),
        "updated_at": _now_iso(),
    }
