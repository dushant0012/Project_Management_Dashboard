"""Marketplace work lives inside the existing SOP department and permissions."""
from __future__ import annotations

import logging
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

import authz
from auth import check_section_access, require_section
from database import get_db
from routes.sop_sheet import _enforce_sop_feature
from routes.tdo_sop import _get_user_department
from services import marketplace_workspace as workspace

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/sop-marketplaces", tags=["SOP Marketplaces"])


def _access(user, edit=False):
    # A single SOP path must provide both view and edit. A second dashboard's
    # unrelated edit grant cannot elevate a read-only SOP contribution.
    if not any(check_section_access(user, section, need_edit=edit) for section in ("sop", "tdo_sop")):
        raise HTTPException(403, "Marketplace SOP access required")
    authz.enforce_access(user, authz.SOP_VIEW)
    _enforce_sop_feature(user, "dept_marketplaces", "all_departments", "first_overview")
    _enforce_sop_feature(user, "details")
    _enforce_sop_feature(user, "detail_workflow")
    if edit:
        _enforce_sop_feature(user, "detail_edit", need_edit=True)
    department = _get_user_department(user) if user.get("role") != "admin" else None
    if user.get("role") != "admin" and user.get("department_id") and not department:
        raise HTTPException(403, "Marketplace department could not be verified")
    if department and department.strip().casefold() != "marketplaces":
        raise HTTPException(403, "This workspace is available to Marketplaces")
    return user


def read_access(user: dict = Depends(require_section(["sop", "tdo_sop"]))):
    return _access(user)


def edit_access(user: dict = Depends(require_section(["sop", "tdo_sop"], need_edit=True))):
    return _access(user, True)


def _can_verify(user):
    if not workspace.can_verify(user):
        return False
    try:
        _access(user, True)
        return True
    except HTTPException as exc:
        if exc.status_code != 403:
            raise
        return False


class RevisionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(ge=1, strict=True)


class WorkUpdate(RevisionRequest):
    owner_id: int | None = Field(None, gt=0, strict=True)
    owner_team: str | None = Field(None, max_length=120)
    next_action: str | None = Field(None, min_length=1, max_length=2000)
    due_at: str | None = Field(None, max_length=50)
    status: Literal["open", "in_progress", "awaiting_verification"] | None = None


class NoteRequest(RevisionRequest):
    body: str = Field(min_length=1, max_length=10000)
    request_id: UUID


class TaskRequest(RevisionRequest):
    title: str = Field(min_length=1, max_length=500)
    due_at: str | None = Field(None, max_length=50)
    owner_id: int | None = Field(None, gt=0, strict=True)
    request_id: UUID


class TaskUpdate(RevisionRequest):
    status: Literal["open", "completed"]


class EvidenceRequest(RevisionRequest):
    source_url: str = Field(min_length=8, max_length=2000)
    observed_at: str = Field(min_length=10, max_length=50)
    expected: str = Field(min_length=1, max_length=5000)
    observed: str = Field(min_length=1, max_length=5000)
    result: Literal["pass", "fail", "unknown"]
    coverage_complete: bool = Field(strict=True)
    request_id: UUID


class VerifyRequest(RevisionRequest):
    evidence_id: str = Field(min_length=1, max_length=100)


class WorkResponse(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str
    channel: str
    kind: str
    title: str
    expected: str
    observed: str
    next_action: str
    status: str
    revision: int
    source_links: list[dict]
    evidence: list[dict]
    notes: list[dict]
    tasks: list[dict]
    history: list[dict]


class OverviewResponse(BaseModel):
    channels: list[dict]
    summary: dict
    work: dict
    finance: dict
    connections: list[dict]
    assignees: list[dict]
    timezone: str
    can_verify: bool
    channel_sales_period: dict


def _error(exc):
    if isinstance(exc, HTTPException):
        raise exc
    if isinstance(exc, workspace.RevisionConflict):
        raise HTTPException(409, str(exc)) from exc
    if isinstance(exc, LookupError):
        raise HTTPException(404, str(exc)) from exc
    if isinstance(exc, PermissionError):
        raise HTTPException(403, str(exc)) from exc
    if isinstance(exc, ValueError):
        raise HTTPException(422, str(exc)) from exc
    logger.exception("Marketplace workspace operation failed")
    raise HTTPException(503, "Marketplace evidence is temporarily unavailable. Saved work is retained.") from exc


def _ensure():
    with get_db(write=True) as conn:
        workspace.ensure_schema(conn)


@router.get("/overview", response_model=OverviewResponse)
def overview(channel: Literal["", "Amazon", "Walmart", "eBay", "Etsy"] = "", q: str = Query("", max_length=200),
             view: Literal["all", "orders", "inventory", "today", "health_unknown", "finance"] = "all",
             start: str | None = Query(None, max_length=10), end: str | None = Query(None, max_length=10),
             page: int = Query(1, ge=1), page_size: int = Query(25, ge=1, le=100), user: dict = Depends(read_access)):
    try:
        _ensure()
        with get_db() as conn:
            result = workspace.overview(conn, channel=channel, q=q, view=view, start=start, end=end, page=page, page_size=page_size)
        return {**result, "assignees": workspace.assignees(), "can_verify": _can_verify(user)}
    except Exception as exc:
        _error(exc)


@router.get("/connections")
def connections(user: dict = Depends(read_access)):
    try:
        _ensure()
        with get_db() as conn:
            return {"connections": workspace.connection_status(conn), "timezone": workspace.TIMEZONE}
    except Exception as exc:
        _error(exc)


@router.post("/sync", status_code=202)
def sync(background_tasks: BackgroundTasks, user: dict = Depends(edit_access)):
    from services.marketplace_connectors import refresh_sources
    background_tasks.add_task(refresh_sources, force=True)
    return {"status": "pending", "message": "Read-only source checks queued. Existing evidence is retained."}


@router.get("/work/{identity}", response_model=WorkResponse)
def work(identity: str, user: dict = Depends(read_access)):
    try:
        _ensure()
        with get_db() as conn:
            return workspace.get_work(conn, identity)
    except Exception as exc:
        _error(exc)


def _mutate(function, identity, data, user, **extra):
    try:
        _ensure()
        values = data.model_dump()
        if "request_id" in values:
            values["request_id"] = str(values["request_id"])
        with get_db(write=True) as conn:
            return function(conn, identity, **values, user=user, **extra)
    except Exception as exc:
        _error(exc)


@router.patch("/work/{identity}", response_model=WorkResponse)
def update(identity: str, data: WorkUpdate, user: dict = Depends(edit_access)):
    try:
        _ensure()
        changes = data.model_dump(exclude_unset=True)
        revision = changes.pop("revision")
        with get_db(write=True) as conn:
            return workspace.update_work(conn, identity, revision, changes, user)
    except Exception as exc:
        _error(exc)


@router.post("/work/{identity}/notes", response_model=WorkResponse)
def note(identity: str, data: NoteRequest, user: dict = Depends(edit_access)):
    return _mutate(workspace.add_note, identity, data, user)


@router.post("/work/{identity}/tasks", response_model=WorkResponse)
def task(identity: str, data: TaskRequest, user: dict = Depends(edit_access)):
    return _mutate(workspace.create_task, identity, data, user)


@router.patch("/work/{identity}/tasks/{task_id}", response_model=WorkResponse)
def change_task(identity: str, task_id: str, data: TaskUpdate, user: dict = Depends(edit_access)):
    return _mutate(workspace.update_task, identity, data, user, task_id=task_id)


@router.post("/work/{identity}/evidence", response_model=WorkResponse)
def evidence(identity: str, data: EvidenceRequest, user: dict = Depends(edit_access)):
    return _mutate(workspace.add_manual_evidence, identity, data, user)


@router.post("/work/{identity}/verify", response_model=WorkResponse)
def verify(identity: str, data: VerifyRequest, user: dict = Depends(edit_access)):
    return _mutate(workspace.verify_work, identity, data, user)
