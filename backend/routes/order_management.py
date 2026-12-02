"""Dedicated Order Management endpoints; every read/write checks section access."""
from __future__ import annotations

import logging
from typing import Any, Callable, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from auth import check_section_access, require_section
from services import order_management as orders
from services import order_management_sheets as sheets

router = APIRouter(prefix="/api/order-management", tags=["order_management"])
_LOG = logging.getLogger(__name__)


class SheetRequest(BaseModel):
    sheet_url: str = Field(min_length=1, max_length=2048)


class CreatePageRequest(SheetRequest):
    title: str = Field(min_length=1, max_length=100)
    template_type: str = "order"
    tools_config: dict[str, bool] = Field(default_factory=dict)
    workspace_config: dict[str, Any] = Field(default_factory=dict)


class ConnectionRequest(SheetRequest):
    expected_sheet_url: str = Field(default="", max_length=2048)


class WorkRequest(BaseModel):
    status: str = Field(min_length=1, max_length=60)
    assignee_id: int | None = Field(default=None, ge=1)
    notes: str = Field(default="", max_length=20000)
    expected_version: int = Field(ge=0)
    expected_source_version: str = Field(min_length=1, max_length=150)
    acknowledge_source_change: bool = False


class WorkStatusRequest(BaseModel):
    status: str = Field(min_length=1, max_length=60)


class SourceRowRequest(BaseModel):
    expected_source_version: str = Field(min_length=1, max_length=150)
    changes: dict[str, str]


class AddRowRequest(BaseModel):
    queue: Literal["Pickups", "Pick List", "RF Hold Orders", "RISKEY"]
    group: str = Field(default="", max_length=100)
    values: dict[str, str]
    expected_sheet_url: str = Field(min_length=1, max_length=2048)


class AddColumnRequest(BaseModel):
    queue: Literal["Pickups", "Pick List", "RF Hold Orders", "RISKEY", "RISKEY + RF Hold Orders"]
    group: str = Field(default="", max_length=100)
    name: str = Field(min_length=1, max_length=100)
    column_type: Literal["dropdown", "text", "boolean", "emoji", "color", "date", "url"] = "text"
    options: list[str] = Field(default_factory=list, max_length=100)
    initial_value: str = Field(default="", max_length=200)
    expected_sheet_url: str = Field(min_length=1, max_length=2048)


def _call(function: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
    try:
        return function(*args, **kwargs)
    except (orders.OrderConflictError, sheets.SheetConflictError) as exc:
        raise HTTPException(409, detail=str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, detail=str(exc)) from exc
    except Exception as exc:
        _LOG.warning("Order Management request failed (%s)", type(exc).__name__)
        raise HTTPException(502, detail="The order service could not complete this request. Check the sheet connection and retry; refresh before retrying a source write to avoid duplicates.") from exc


@router.post("/preview")
def preview(payload: SheetRequest, user: dict = Depends(require_section("custom_pages", need_edit=True))):
    return _call(orders.preview, payload.sheet_url)


@router.post("/pages")
def create_page(payload: CreatePageRequest, background_tasks: BackgroundTasks, user: dict = Depends(require_section("custom_pages", need_edit=True))):
    ready = _call(
        orders.create_page_from_recent_preview,
        payload.title,
        payload.sheet_url,
        payload.template_type,
        tools_config=payload.tools_config,
        workspace_config=payload.workspace_config,
    )
    if ready is not None:
        return ready
    job = _call(
        orders.start_page_creation,
        payload.title,
        payload.sheet_url,
        payload.template_type,
        tools_config=payload.tools_config,
        workspace_config=payload.workspace_config,
        created_by=int(user.get("id") or 0),
    )
    background_tasks.add_task(orders.complete_page_creation, job["job_id"])
    return job


@router.get("/creation-jobs/{job_id}")
def creation_status(job_id: str, user: dict = Depends(require_section("custom_pages", need_edit=True))):
    return _call(orders.page_creation_status, job_id, int(user.get("id") or 0))


@router.get("/pages/{page_id}")
def get_page(page_id: str, refresh: bool = Query(False), user: dict = Depends(require_section("custom_pages"))):
    return _call(orders.dashboard_data, page_id, refresh=refresh, can_edit=check_section_access(user, "custom_pages", need_edit=True))


@router.put("/pages/{page_id}/connection")
def change_connection(page_id: str, payload: ConnectionRequest, user: dict = Depends(require_section("custom_pages", need_edit=True))):
    return _call(orders.change_connection, page_id, payload.sheet_url, payload.expected_sheet_url)


@router.put("/pages/{page_id}/work/{key}")
def save_work(page_id: str, key: str, payload: WorkRequest, user: dict = Depends(require_section("custom_pages", need_edit=True))):
    return _call(orders.save_work, page_id, key, payload.model_dump(), user.get("id"))


@router.delete("/pages/{page_id}/work-statuses")
def delete_work_status(page_id: str, payload: WorkStatusRequest, user: dict = Depends(require_section("custom_pages", need_edit=True))):
    return _call(orders.delete_work_status, page_id, payload.status)


@router.patch("/pages/{page_id}/rows/{key}")
def update_row(page_id: str, key: str, payload: SourceRowRequest, user: dict = Depends(require_section("custom_pages", need_edit=True))):
    return _call(orders.update_source_row, page_id, key, payload.expected_source_version, payload.changes)


@router.post("/pages/{page_id}/rows")
def add_row(page_id: str, payload: AddRowRequest, user: dict = Depends(require_section("custom_pages", need_edit=True))):
    return _call(orders.add_source_row, page_id, payload.queue, payload.group, payload.values, payload.expected_sheet_url)


@router.post("/pages/{page_id}/columns")
def add_column(page_id: str, payload: AddColumnRequest, user: dict = Depends(require_section("custom_pages", need_edit=True))):
    return _call(
        orders.add_source_column,
        page_id,
        payload.queue,
        payload.group,
        payload.name,
        payload.expected_sheet_url,
        column_type=payload.column_type,
        options=payload.options,
        initial_value=payload.initial_value,
    )
