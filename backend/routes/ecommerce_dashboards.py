"""Ecommerce Management dashboards API — flexible DB-backed grids.

View needs the `ecommerce` section, edits need its edit role, and creating or
deleting a whole dashboard is admin-only. Every delete is recorded in the
Recycle Bin (Settings) with a payload that restores it exactly.
"""
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, StrictInt

from auth import require_admin, require_section
from routes.recycle_bin import record_deletion
from services import ecommerce_dashboards as svc

router = APIRouter(prefix="/api/ecommerce/dashboards", tags=["ecommerce"])

SECTION = "ecommerce"
SURFACE = "Ecommerce Management"
can_view = require_section(SECTION)
can_edit = require_section(SECTION, need_edit=True)

PositiveId = Annotated[StrictInt, Field(gt=0)]


def _actor(user: dict) -> str | None:
    return user.get("email") or user.get("name")


class DashboardCreate(BaseModel):
    label: str = Field(min_length=1, max_length=80)
    fields: list[str] = Field(default_factory=list, max_length=svc.MAX_COLUMNS)
    initial_rows: int = Field(default=0, ge=0, le=1000)
    source_url: str | None = Field(default=None, max_length=2000)


class DashboardRename(BaseModel):
    label: str = Field(min_length=1, max_length=80)


class CellUpdate(BaseModel):
    row_id: PositiveId
    col_id: PositiveId
    value: str = Field(default="", max_length=50000)


class CellsUpdate(BaseModel):
    updates: list[CellUpdate] = Field(min_length=1, max_length=5000)


class RowsAdd(BaseModel):
    count: int = Field(default=1, ge=1, le=500)


class RowsDelete(BaseModel):
    row_ids: list[PositiveId] = Field(min_length=1, max_length=1000)


class ColumnBody(BaseModel):
    name: str = Field(min_length=1, max_length=200)


class PasteBody(BaseModel):
    start_row: int = Field(ge=0, le=svc.MAX_ROWS)
    start_col: int = Field(ge=0, le=svc.MAX_COLUMNS)
    block: list[list[str]] = Field(min_length=1, max_length=svc.MAX_ROWS)
    header_row: bool = False


@router.get("")
def list_dashboards(user: dict = Depends(can_view)):
    return svc.list_dashboards()


@router.post("")
def create_dashboard(data: DashboardCreate, user: dict = Depends(require_admin)):
    if not data.source_url and not any(f.strip() for f in data.fields):
        raise HTTPException(status_code=400, detail="Add at least one field or paste a sheet link")
    return svc.create_dashboard(data.label, data.fields, data.initial_rows, data.source_url, _actor(user))


@router.get("/{key}")
def get_dashboard(key: str, user: dict = Depends(can_view)):
    return svc.get_dashboard(key)


@router.patch("/{key}")
def rename_dashboard(key: str, data: DashboardRename, user: dict = Depends(can_edit)):
    return svc.rename_dashboard(key, data.label)


@router.delete("/{key}")
def delete_dashboard(key: str, user: dict = Depends(require_admin)):
    payload = svc.delete_dashboard(key)
    label = payload["dashboard"]["label"]
    bin_id = record_deletion(user, "ecommerce_dashboard", key, f"Dashboard “{label}”", payload, SURFACE)
    return {"ok": True, "recycle_bin_id": bin_id}


@router.put("/{key}/cells")
def update_cells(key: str, data: CellsUpdate, user: dict = Depends(can_edit)):
    count = svc.update_cells(key, [u.model_dump() for u in data.updates], _actor(user))
    return {"ok": True, "count": count}


@router.post("/{key}/rows")
def add_rows(key: str, data: RowsAdd, user: dict = Depends(can_edit)):
    return {"rows": svc.add_rows(key, data.count, _actor(user))}


@router.post("/{key}/rows/delete")
def delete_rows(key: str, data: RowsDelete, user: dict = Depends(can_edit)):
    payload = svc.delete_rows(key, list(dict.fromkeys(data.row_ids)))
    count = len(payload["rows"])
    label = f"{count} row{'s' if count != 1 else ''} from {payload['dashboard_label']}"
    bin_id = record_deletion(user, "ecommerce_rows", key, label, payload, SURFACE)
    return {"ok": True, "deleted": count, "recycle_bin_id": bin_id}


@router.post("/{key}/columns")
def add_column(key: str, data: ColumnBody, user: dict = Depends(can_edit)):
    return svc.add_column(key, data.name)


@router.patch("/{key}/columns/{col_id}")
def rename_column(key: str, col_id: int, data: ColumnBody, user: dict = Depends(can_edit)):
    return svc.rename_column(key, col_id, data.name)


@router.delete("/{key}/columns/{col_id}")
def delete_column(key: str, col_id: int, user: dict = Depends(can_edit)):
    payload = svc.delete_column(key, col_id)
    label = f"Column “{payload['column']['name']}” from {payload['dashboard_label']}"
    bin_id = record_deletion(user, "ecommerce_column", f"{key}:{col_id}", label, payload, SURFACE)
    return {"ok": True, "recycle_bin_id": bin_id}


@router.post("/{key}/paste")
def paste(key: str, data: PasteBody, user: dict = Depends(can_edit)):
    return svc.paste_block(key, data.start_row, data.start_col, data.block, data.header_row, _actor(user))
