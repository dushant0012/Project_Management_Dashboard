"""SOP-authorized read models and internal work for the combined OOS workspace."""
from __future__ import annotations

from datetime import date, datetime, timezone
import json
from typing import Any, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, StrictBool, model_validator

import authz
from auth import check_section_access, require_section
from database import get_db
from routes.sop_sheet import _enforce_sop_feature
from routes.tdo_sop import _get_user_department
from services import sop_oos_workspace as workspace
from services.sop_oos_rules import safe_url

router = APIRouter(prefix="/api/sop-oos-workspace", tags=["SOP Out of Stock"])
Kind = Literal["cases", "investigations"]


def _access(user, edit=False):
    authz.enforce_access(user, authz.SOP_VIEW)
    _enforce_sop_feature(user, "dept_customer_service", "all_departments", "first_overview")
    _enforce_sop_feature(user, "details")
    _enforce_sop_feature(user, "detail_workflow")
    if edit:
        _enforce_sop_feature(user, "detail_edit", need_edit=True)
    department = _get_user_department(user) if user.get("role") != "admin" else None
    if user.get("role") != "admin" and user.get("department_id") and not department:
        raise HTTPException(403, "Department access could not be verified")
    if department and department.strip().casefold() != "customer service":
        raise HTTPException(403, "This workspace is available to Customer Service")
    return user


def _view(user=Depends(require_section(["sop", "tdo_sop"]))):
    return _access(user)


def _edit(user=Depends(require_section(["sop", "tdo_sop"], need_edit=True))):
    return _access(user, edit=True)


class Payload(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    @model_validator(mode="after")
    def normalize_timestamps(self):
        for key in type(self).model_fields:
            value = getattr(self, key)
            if isinstance(value, datetime):
                if value.tzinfo is None or value.utcoffset() is None:
                    raise ValueError(f"{key} must include a timezone")
                setattr(self, key, value.astimezone(timezone.utc))
        return self


class WorkUpdate(Payload):
    version: int = Field(ge=1, strict=True)
    owner_id: int | None = Field(None, ge=1, strict=True)
    next_action: str | None = Field(None, max_length=1000)
    due_at: datetime | None = None


class InvestigationUpdate(WorkUpdate):
    status: Literal["open", "checking", "waiting_for_vendor", "correction_applied", "verify", "closed"] | None = None
    cause: str | None = Field(None, max_length=5000)
    correction: str | None = Field(None, max_length=5000)
    evidence_url: str | None = Field(None, max_length=2000)
    verified_at: datetime | None = None
    checklist: dict[str, StrictBool] | None = None

    @model_validator(mode="after")
    def non_nullable_state(self):
        for key in ("status", "checklist"):
            if key in self.model_fields_set and getattr(self, key) is None:
                raise ValueError(f"{key} cannot be null")
        return self


class NoteCreate(Payload):
    body: str = Field(min_length=1, max_length=10000)
    request_id: str = Field(min_length=8, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")


class TaskCreate(Payload):
    title: str = Field(min_length=1, max_length=500)
    owner_id: int | None = Field(None, ge=1, strict=True)
    due_at: datetime | None = None
    request_id: str = Field(min_length=8, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")


class TaskUpdate(Payload):
    completed: StrictBool


class InvestigationCreate(Payload):
    vendor_key: str = Field(min_length=1, max_length=200)
    vendor_name: str | None = Field(None, max_length=200)
    issue_scope: str = Field(min_length=1, max_length=500)
    case_ids: list[str] = Field(min_length=1, max_length=100)
    reason: str = Field(min_length=1, max_length=3000)
    request_id: str = Field(min_length=8, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")


class SourceDiagnostic(BaseModel):
    source: str
    title: str
    status: str
    message: str
    last_attempt_at: str | None
    last_success_at: str | None
    failure_count: int
    stale_after_seconds: int
    record_count: int | None
    cursor: str | None
    used_in: list[str]


class CaseResponse(BaseModel):
    id: str
    version: int
    order_number: str
    channel: str
    business: str
    store: str | None
    customer_name: str | None
    customer_key: str | None
    stage: str
    stage_label: str
    next_action: str
    owner_id: int | None
    owner_name: str | None
    due_at: str | None
    overdue: bool
    overdue_hours: float
    flags: list[str]
    blockers: list[str]
    affected_value_by_currency: dict[str, float]
    unpriced_lines: int
    first_contact_at: str | None
    first_contact_age_hours: float | None
    lines: list[dict[str, Any]]
    source_updated_at: str | None
    source_links: list[dict[str, Any]]
    investigation_id: str | None
    investigations: list[dict[str, Any]] = Field(default_factory=list)
    resolution_checks: list[dict[str, Any]] = Field(default_factory=list)
    resolution_summary: dict[str, Any] = Field(default_factory=dict)
    open_task_count: int
    contacts: list[dict[str, Any]] = Field(default_factory=list)
    choices: list[dict[str, Any]] = Field(default_factory=list)
    resolutions: list[dict[str, Any]] = Field(default_factory=list)
    source_claims: list[dict[str, Any]] = Field(default_factory=list)
    offers: list[dict[str, Any]] = Field(default_factory=list)
    notes: list[dict[str, Any]] = Field(default_factory=list)
    tasks: list[dict[str, Any]] = Field(default_factory=list)
    activity: list[dict[str, Any]] = Field(default_factory=list)
    investigation: dict[str, Any] | None = None


class DashboardResponse(BaseModel):
    cases: list[CaseResponse]
    total: int
    page: int
    page_size: int
    summary: dict[str, Any]
    channels: list[str]
    health: list[SourceDiagnostic]
    vendors: list[dict[str, Any]]
    cohort: dict[str, Any]


class ConnectionsResponse(BaseModel):
    sources: list[SourceDiagnostic]


@router.get("/cases", response_model=DashboardResponse)
def cases(q: str = Query("", max_length=200), channel: str = Query("", max_length=100),
          view: Literal["all", "mine", "attention", "overdue", "choices", "failures"] = "all",
          history: Literal["open", "completed", "all"] = "open", page: int = Query(1, ge=1),
          page_size: int = Query(25, ge=1, le=100), start: date | None = None, end: date | None = None,
          user=Depends(_view)):
    with get_db() as conn:
        return workspace.list_cases(conn, q=q, channel=channel, view=view, history=history, page=page,
                                    page_size=page_size, user_id=user["id"], start=start.isoformat() if start else None,
                                    end=end.isoformat() if end else None)


@router.get("/cases/{case_id}", response_model=CaseResponse)
def case_detail(case_id: str, user=Depends(_view)):
    with get_db() as conn:
        return workspace.get_case(conn, case_id)


@router.get("/vendors")
def vendors(start: date | None = None, end: date | None = None, user=Depends(_view)):
    with get_db() as conn:
        return workspace.vendor_patterns(conn, start=start.isoformat() if start else None, end=end.isoformat() if end else None)


@router.get("/connections", response_model=ConnectionsResponse)
def connections(user=Depends(_view)):
    with get_db() as conn:
        return {"sources": workspace.health(conn)}


@router.get("/assignees")
def assignees(user=Depends(_view)):
    can_edit = any(check_section_access(user, section, need_edit=True) for section in ("sop", "tdo_sop"))
    if can_edit:
        try:
            _access(user, edit=True)
        except HTTPException as exc:
            if exc.status_code != 403:
                raise
            can_edit = False
    return {**workspace.assignees(), "can_edit": can_edit}


@router.post("/sync", status_code=202)
def sync(tasks: BackgroundTasks, user=Depends(_edit)):
    _enforce_sop_feature(user, "refresh")
    from services.sop_oos_connectors import sync_workspace
    tasks.add_task(sync_workspace)
    return {"status": "queued", "message": "Read-only source check queued"}


@router.patch("/cases/{case_id}/work", response_model=CaseResponse)
def case_work(case_id: str, payload: WorkUpdate, user=Depends(_edit)):
    with get_db(write=True) as conn:
        return workspace.update_work(conn, "cases", case_id, payload.model_dump(mode="json", exclude_unset=True), user)


@router.post("/investigations", status_code=201)
def create_investigation(payload: InvestigationCreate, user=Depends(_edit)):
    with get_db(write=True) as conn:
        return workspace.create_investigation(conn, payload.model_dump(mode="json"), user)


@router.get("/investigations")
def investigations(vendor_key: str = Query("", max_length=200), history: Literal["all", "open", "closed"] = "all",
                   page: int = Query(1, ge=1), page_size: int = Query(25, ge=1, le=100), user=Depends(_view)):
    with get_db() as conn:
        return workspace.list_investigations(conn, vendor_key=vendor_key, history=history, page=page, page_size=page_size)


@router.get("/investigations/{investigation_id}")
def investigation(investigation_id: str, start: date | None = None, end: date | None = None, user=Depends(_view)):
    with get_db() as conn:
        return workspace.get_investigation(conn, investigation_id, start=start.isoformat() if start else None, end=end.isoformat() if end else None)


@router.patch("/investigations/{investigation_id}/work")
def investigation_work(investigation_id: str, payload: InvestigationUpdate, user=Depends(_edit)):
    with get_db(write=True) as conn:
        return workspace.update_work(conn, "investigations", investigation_id, payload.model_dump(mode="json", exclude_unset=True), user)


@router.post("/{kind}/{record_id}/notes", status_code=201)
def note(kind: Kind, record_id: str, payload: NoteCreate, user=Depends(_edit)):
    with get_db(write=True) as conn:
        return workspace.add_note(conn, kind, record_id, payload.body, payload.request_id, user)


@router.post("/{kind}/{record_id}/tasks", status_code=201)
def task(kind: Kind, record_id: str, payload: TaskCreate, user=Depends(_edit)):
    with get_db(write=True) as conn:
        return workspace.add_task(conn, kind, record_id, payload.model_dump(mode="json"), user)


@router.patch("/{kind}/{record_id}/tasks/{task_id}")
def task_update(kind: Kind, record_id: str, task_id: str, payload: TaskUpdate, user=Depends(_edit)):
    with get_db(write=True) as conn:
        return workspace.complete_task(conn, kind, record_id, task_id, payload.completed, user)


class QuantityConfirmation(Payload):
    version: int = Field(ge=1, strict=True)
    line_id: str = Field(min_length=1, max_length=100)
    quantity: int = Field(ge=1, le=100000, strict=True)
    source_reference: str = Field(min_length=1, max_length=2000)
    request_id: str = Field(min_length=8, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")


@router.post("/cases/{case_id}/quantity-confirmations", response_model=CaseResponse)
def confirm_quantity(case_id: str, payload: QuantityConfirmation, user=Depends(_edit)):
    with get_db(write=True) as conn:
        case = workspace.get_case(conn, case_id)
        data = payload.model_dump(mode="json", exclude={"version", "request_id"})
        data["request_hash"] = workspace.stable_id(data)
        old = conn.execute("SELECT payload_json FROM sop_oos_evidence WHERE case_id=? AND kind='line_confirmation' AND source_id=?", (case_id, payload.request_id)).fetchone()
        if old:
            if json.loads(old["payload_json"]).get("request_hash") == data["request_hash"]:
                return case
            return workspace.save_evidence(conn, case_id, "line_confirmation", payload.request_id, data, user)
        if payload.version != case["version"]:
            raise HTTPException(409, "This case changed. Refresh before confirming quantities.")
        line = next((line for line in case["lines"] if line["id"] == payload.line_id), None)
        if not line or not line["identity_verified"] or line["ordered_quantity"] is None or payload.quantity > line["ordered_quantity"]:
            raise HTTPException(409, "Map the original line and confirm a quantity within the ordered units")
        if payload.quantity < line.get("resolved_quantity", 0):
            raise HTTPException(409, "Unavailable units cannot be fewer than the units already resolved")
        data["origin_order_id"] = case["order_evidence"].get("id")
        data["origin_line_id"] = line.get("source_line_id") or line["id"]
        return workspace.save_evidence(conn, case_id, "line_confirmation", payload.request_id, data, user)


class ChoiceEvidence(Payload):
    source_reference: str = Field(min_length=1, max_length=2000)
    offer_version: str = Field(min_length=1, max_length=100)
    revision: int = Field(ge=1, strict=True)
    choice: str = Field(min_length=1, max_length=2000)
    quantity: int = Field(ge=1, le=100000, strict=True)
    submitted_at: datetime
    writeback_status: Literal["pending", "saved", "failed", "not_required"]
    availability: Literal["unknown", "available", "unavailable"] = "unknown"
    conflict: StrictBool = False
    request_id: str = Field(min_length=8, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")


@router.post("/cases/{case_id}/choice-evidence", response_model=CaseResponse)
def choice_evidence(case_id: str, payload: ChoiceEvidence, user=Depends(_edit)):
    with get_db(write=True) as conn:
        case = workspace.get_case(conn, case_id)
        data = payload.model_dump(mode="json", exclude={"request_id"})
        data["explicit"] = True
        data["request_hash"] = workspace.stable_id(data)
        # Changed selections remain separate immutable revisions.
        latest = max((choice.get("revision", 0) for choice in case["choices"]), default=0)
        old = conn.execute("SELECT payload_json FROM sop_oos_evidence WHERE case_id=? AND kind='choices' AND source_id=?", (case_id, payload.request_id)).fetchone()
        if old and json.loads(old["payload_json"]).get("request_hash") == data["request_hash"]:
            return case
        if not old and payload.revision <= latest:
            raise HTTPException(409, "Record the changed choice as a new revision")
        if case["resolutions"]:
            data["conflict"] = True
        return workspace.save_evidence(conn, case_id, "choices", payload.request_id, data, user)


class OutcomeEvidence(Payload):
    kind: Literal["refund", "replacement"]
    line_id: str = Field(min_length=1, max_length=100)
    quantity: int = Field(ge=1, le=100000, strict=True)
    source_reference: str = Field(min_length=1, max_length=2000)
    verified_at: datetime | None = None
    submitted_at: datetime | None = None
    applied_at: datetime | None = None
    expected_amount: str | None = Field(None, max_length=30, pattern=r"^\d+(\.\d{1,4})?$")
    actual_amount: str | None = Field(None, max_length=30, pattern=r"^\d+(\.\d{1,4})?$")
    currency: str | None = Field(None, pattern=r"^[A-Z]{3}$")
    actual_currency: str | None = Field(None, pattern=r"^[A-Z]{3}$")
    financial_status: Literal["unknown", "requested", "pending", "success", "failed"] = "unknown"
    cancelled_quantity_verified: StrictBool = False
    customer_approved: StrictBool = False
    stock_checked: StrictBool = False
    amendment_verified: StrictBool = False
    price_difference_handled: StrictBool = False
    fulfillment_verified: StrictBool = False
    request_id: str = Field(min_length=8, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")


@router.post("/cases/{case_id}/outcome-evidence", response_model=CaseResponse)
def outcome_evidence(case_id: str, payload: OutcomeEvidence, user=Depends(_edit)):
    with get_db(write=True) as conn:
        case = workspace.get_case(conn, case_id)
        data = payload.model_dump(mode="json", exclude={"request_id"})
        data["request_hash"] = workspace.stable_id(data)
        old = conn.execute("SELECT payload_json FROM sop_oos_evidence WHERE case_id=? AND kind='resolutions' AND source_id=?", (case_id, payload.request_id)).fetchone()
        if old and json.loads(old["payload_json"]).get("request_hash") == data["request_hash"]:
            return case
        line = next((line for line in case["lines"] if line["id"] == payload.line_id), None)
        if not line or line["affected_quantity"] is None or payload.quantity > line["affected_quantity"]:
            raise HTTPException(409, "Confirm unavailable units before recording their outcome")
        data["origin_order_id"] = case["order_evidence"].get("id")
        data["origin_line_id"] = line.get("source_line_id") or line["id"]
        if not old:
            from services.sop_oos_rules import resolved_quantities
            total = resolved_quantities({"lines": case["lines"], "resolutions": [*case["resolutions"], data]}).get(payload.line_id, 0)
            if total > line["affected_quantity"]:
                raise HTTPException(409, "This evidence would resolve more units than the confirmed shortage")
        # Recording evidence only; no order, refund, stock or shipment is changed here.
        return workspace.save_evidence(conn, case_id, "resolutions", payload.request_id, data, user)
