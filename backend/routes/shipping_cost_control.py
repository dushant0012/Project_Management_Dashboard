import json
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from auth import check_section_access, require_section
from database import get_db
from services.connection_sheets import require_connection_sheets
from services.shipping_cost_control import (
    add_shipping_sheet_column,
    create_or_link_shipping_tab,
    discover_shipping_tabs,
    delete_shipping_connection,
    get_shipping_connection,
    get_shipping_connections,
    get_shipping_cost_control_data,
    parse_spreadsheet_id,
    save_shipping_connection,
    spreadsheet_url,
    update_shipping_sheet_cell,
)

router = APIRouter(prefix="/api/shipping-cost-control", tags=["Shipping Cost Control"])


class SheetDiscoveryRequest(BaseModel):
    sheet_url: str = Field(..., min_length=1, max_length=1000)


class SheetTabConfig(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    label: str = Field(default="", max_length=200)
    enabled: bool = True
    show_as_tab: bool = False


class ShippingConnectionRequest(BaseModel):
    connection_id: str = Field(default="", max_length=80)
    name: str = Field(default="Google Sheet", min_length=1, max_length=100)
    sheet_url: str = Field(..., min_length=1, max_length=1000)
    tabs: list[SheetTabConfig] = Field(default_factory=list, max_length=250)


class SheetCellUpdateRequest(BaseModel):
    connection_id: str = Field(default="", max_length=80)
    tab: str = Field(..., min_length=1, max_length=200)
    row: int = Field(..., ge=2, le=5000)
    column: str = Field(..., min_length=1, max_length=200)
    value: str = Field(default="", max_length=50000)


class SheetColumnCreateRequest(BaseModel):
    connection_id: str = Field(default="", max_length=80)
    tab: str = Field(..., min_length=1, max_length=200)
    name: str = Field(..., min_length=1, max_length=200)
    column_type: str = Field(default="text", pattern="^(dropdown|text|date|url)$")
    options: list[str] = Field(default_factory=list, max_length=100)


class SheetTabCreateRequest(BaseModel):
    connection_id: str = Field(default="", max_length=80)
    name: str = Field(..., min_length=1, max_length=100)
    source: str = Field(..., pattern="^(existing|new)$")
    existing_title: str = Field(default="", max_length=100)
    columns: list[str] = Field(default_factory=list, max_length=100)


class RowContentUpdateRequest(BaseModel):
    tab: str = Field(..., min_length=1, max_length=200)
    row: int = Field(..., ge=2, le=5000)
    content_id: str = Field(..., min_length=1, max_length=80)
    content_kind: str = Field(..., pattern="^(details|text|number|url|tags|notes|status|metric|analytics|task|comparison|attachment)$")
    value: dict[str, Any] = Field(default_factory=dict)


def _require_admin(user: dict) -> None:
    if str(user.get("role") or "").lower() != "admin":
        raise HTTPException(status_code=403, detail="Only administrators can change the Shipping Sheet connection")


def _can_edit(user: dict) -> bool:
    return str(user.get("role") or "").lower() == "admin" or any(
        check_section_access(user, section, need_edit=True)
        for section in ("warehouse", "product_errors")
    )


@router.get("/data")
def shipping_cost_control_data(
    refresh: bool = Query(False),
    user: dict = Depends(require_section(["warehouse", "product_errors"])),
):
    try:
        return {**get_shipping_cost_control_data(force_refresh=refresh), "can_edit": _can_edit(user)}
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Unable to load shipping data. Please try again.") from exc


@router.get("/connection")
def shipping_connection(user: dict = Depends(require_section(["warehouse", "product_errors"]))):
    require_connection_sheets()
    connection = get_shipping_connection()
    return {**connection, "connections": get_shipping_connections(), "can_manage": str(user.get("role") or "").lower() == "admin"}


@router.post("/connection/discover")
def discover_shipping_connection(
    payload: SheetDiscoveryRequest,
    user: dict = Depends(require_section(["warehouse", "product_errors"])),
):
    _require_admin(user)
    try:
        spreadsheet_id = parse_spreadsheet_id(payload.sheet_url)
        tabs = discover_shipping_tabs(spreadsheet_id, force_refresh=True)
        return {"spreadsheet_id": spreadsheet_id, "sheet_url": spreadsheet_url(spreadsheet_id), "tabs": tabs}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Unable to read that Google Sheet. Confirm that it is shared with the configured Google account.") from exc


@router.put("/connection")
def update_shipping_connection(
    payload: ShippingConnectionRequest,
    user: dict = Depends(require_section(["warehouse", "product_errors"])),
):
    require_connection_sheets()
    _require_admin(user)
    try:
        spreadsheet_id = parse_spreadsheet_id(payload.sheet_url)
        discovered = discover_shipping_tabs(spreadsheet_id, force_refresh=True)
        discovered_titles = {item["title"] for item in discovered}
        requested = [item.model_dump() for item in payload.tabs if item.title in discovered_titles]
        result = save_shipping_connection(spreadsheet_id, requested, user.get("id"), connection_id=payload.connection_id, name=payload.name)
        return {**result, "connections": get_shipping_connections(), "can_manage": True, "discovered_tabs": discovered}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Unable to save the Shipping Sheet connection.") from exc


@router.delete("/connection/{connection_id}")
def remove_shipping_connection(connection_id: str, user: dict = Depends(require_section(["warehouse", "product_errors"]))):
    require_connection_sheets()
    _require_admin(user)
    try:
        delete_shipping_connection(connection_id)
        return {"ok": True, "connections": get_shipping_connections()}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.put("/sheet/cell")
def update_shipping_cell(
    payload: SheetCellUpdateRequest,
    user: dict = Depends(require_section(["warehouse", "product_errors"], need_edit=True)),
):
    try:
        return update_shipping_sheet_cell(payload.tab, payload.row, payload.column, payload.value, payload.connection_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Unable to update that Google Sheet cell.") from exc


@router.post("/sheet/columns")
def create_shipping_column(
    payload: SheetColumnCreateRequest,
    user: dict = Depends(require_section(["warehouse", "product_errors"], need_edit=True)),
):
    try:
        return add_shipping_sheet_column(payload.tab, payload.name, payload.column_type, payload.options, payload.connection_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        message = str(exc).strip()
        detail = "Unable to add that Google Sheet column."
        if message:
            detail += f" Google Sheets reported: {message[:500]}"
        raise HTTPException(status_code=503, detail=detail) from exc


@router.post("/sheet/tabs")
def create_shipping_tab(
    payload: SheetTabCreateRequest,
    user: dict = Depends(require_section(["warehouse", "product_errors"], need_edit=True)),
):
    _require_admin(user)
    try:
        return create_or_link_shipping_tab(
            name=payload.name,
            source=payload.source,
            existing_title=payload.existing_title,
            columns=payload.columns,
            user_id=user.get("id"),
            connection_id=payload.connection_id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        message = str(exc).strip()
        detail = "Unable to create that Google Sheet tab."
        if message:
            detail += f" Google Sheets reported: {message[:500]}"
        raise HTTPException(status_code=503, detail=detail) from exc


@router.get("/row-content")
def get_shipping_row_content(
    tab: str = Query(..., min_length=1, max_length=200),
    row: int = Query(..., ge=2, le=5000),
    user: dict = Depends(require_section(["warehouse", "product_errors"])),
):
    del user
    with get_db() as conn:
        records = conn.execute(
            "SELECT content_id, content_kind, value_json, updated_at FROM shipping_cost_control_row_content WHERE tab_title=? AND row_number=?",
            (tab, row),
        ).fetchall()
    items: dict[str, Any] = {}
    for record in records:
        try:
            value = json.loads(record["value_json"] or "{}")
        except (TypeError, ValueError):
            value = {}
        items[record["content_id"]] = {"kind": record["content_kind"], "value": value, "updated_at": record["updated_at"]}
    return {"tab": tab, "row": row, "items": items}


@router.put("/row-content")
def save_shipping_row_content(
    payload: RowContentUpdateRequest,
    user: dict = Depends(require_section(["warehouse", "product_errors"], need_edit=True)),
):
    encoded = json.dumps(payload.value, ensure_ascii=False, separators=(",", ":"))
    if len(encoded.encode("utf-8")) > 100_000:
        raise HTTPException(status_code=413, detail="This modal content is too large")
    with get_db(write=True) as conn:
        conn.execute(
            """INSERT INTO shipping_cost_control_row_content
               (tab_title, row_number, content_id, content_kind, value_json, updated_by)
               VALUES (?, ?, ?, ?, ?, ?)
               ON CONFLICT(tab_title, row_number, content_id) DO UPDATE SET
                 content_kind=excluded.content_kind, value_json=excluded.value_json,
                 updated_by=excluded.updated_by, updated_at=CURRENT_TIMESTAMP""",
            (payload.tab, payload.row, payload.content_id, payload.content_kind, encoded, user.get("id")),
        )
    return {"ok": True, "tab": payload.tab, "row": payload.row, "content_id": payload.content_id, "value": payload.value}
