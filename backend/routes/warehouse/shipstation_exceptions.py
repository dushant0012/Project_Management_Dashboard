"""Guarded Sheet queue reads and explicitly local workflow mutations."""
from __future__ import annotations

import asyncio
import logging
from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Path, Query
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from auth import require_admin, require_section
from services.warehouse.shipstation_policy_service import ShipStationPolicy, get_policy, save_policy
from services.warehouse.shipstation_exceptions_service import (
    ASSIGNEES, STAGES, WorkflowError, get_exceptions, get_history,
    set_assignment, set_assignments_bulk,
)

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/shipstation-exceptions", tags=["shipstation-exceptions"])
SECTIONS = ["shipstation_exceptions", "warehouse", "operations"]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class AssignmentUpdate(StrictModel):
    store: str | None = Field(default=None, max_length=64)
    assignee: str | None = None
    stage: str | None = None
    due_date: str | None = Field(default=None, max_length=10)
    note: str | None = Field(default=None, max_length=2000)

    @field_validator("store")
    @classmethod
    def valid_store(cls, value):
        if value is not None:
            value = value.strip().upper()
            if not value or any(ord(c) < 32 for c in value):
                raise ValueError("store must be a nonempty source store")
        return value

    @field_validator("assignee")
    @classmethod
    def valid_assignee(cls, value):
        if value is not None and value not in ASSIGNEES:
            raise ValueError("Unknown owner")
        return value

    @field_validator("stage")
    @classmethod
    def valid_stage(cls, value):
        if value is not None and value not in STAGES:
            raise ValueError("Unknown working status")
        return value

    @field_validator("due_date")
    @classmethod
    def valid_due_date(cls, value):
        if value:
            try:
                if date.fromisoformat(value).isoformat() != value:
                    raise ValueError()
            except ValueError:
                raise ValueError("due_date must be YYYY-MM-DD, or empty to clear") from None
        return value

    @model_validator(mode="after")
    def require_change(self):
        if all(value is None for value in (self.assignee, self.stage, self.due_date, self.note)):
            raise ValueError("Provide an owner, status, follow-up date or note")
        return self


class OrderIdentity(StrictModel):
    order_number: str = Field(min_length=1, max_length=128)
    store: str = Field(min_length=1, max_length=64)

    @field_validator("order_number", "store")
    @classmethod
    def valid_identity(cls, value):
        value = value.strip()
        if not value or any(ord(c) < 32 for c in value):
            raise ValueError("Identity must be nonempty and contain no control characters")
        return value


class BulkAssignmentUpdate(AssignmentUpdate):
    orders: list[OrderIdentity] | None = Field(default=None, min_length=1, max_length=500)
    order_numbers: list[str] | None = Field(default=None, min_length=1, max_length=500)

    @model_validator(mode="after")
    def require_selection(self):
        if (self.orders is None) == (self.order_numbers is None):
            raise ValueError("Provide exactly one of orders or order_numbers")
        if self.order_numbers is not None and any(
            not n.strip() or len(n) > 128 or any(ord(c) < 32 for c in n) for n in self.order_numbers
        ):
            raise ValueError("Invalid legacy order number")
        return self


class AssignmentResult(BaseModel):
    id: str
    store: str
    order_number: str
    assignee: str
    stage: str
    due_date: str = ""
    note: str = ""
    updated_at: str
    updated_by: str


class WorkflowChange(BaseModel):
    before: str
    after: str


class WorkflowEvent(BaseModel):
    id: int
    action: str
    created_at: str
    actor: str
    changes: dict[str, WorkflowChange]


class HistoryResult(BaseModel):
    events: list[WorkflowEvent]


class QueueRow(BaseModel):
    id: str
    exception_id: str
    priority: str
    priority_label: Literal["Critical", "High", "Medium", "Low", "Unrated"]
    store: str
    order_number: str
    status: str
    issue_type: str
    issue_family: Literal["missing_label", "no_acceptance", "no_movement", "inventory_hold", "other"]
    time_pending: str
    age_hours: float
    root_cause: str
    suggested_action: str
    timestamp: str
    assignee: str
    stage: str
    due_date: str
    note: str
    assigned_at: str
    assigned_by: str
    shipping_deadline: str
    deadline_at: str
    deadline_kind: Literal["shipping", "follow_up", "none"]
    last_event: str
    last_event_at: str
    customer_event_date: str
    expected_delivery_date: str
    actual_delivery_date: str
    customer_promise: str
    tracking_number: str
    sku: str
    inventory: str
    carrier: str
    service: str
    overdue: bool
    due_today_no_label: bool
    no_carrier_acceptance: bool
    urgent_unassigned: bool
    is_actionable: bool
    needs_review: bool
    is_closed: bool
    review_reasons: list[str]
    resolution_reason: str
    next_action: str
    next_action_url: str = ""
    deadline_source: Literal["sheet", "policy", "unknown"] = "unknown"
    deadline_basis: str = ""
    facts_source: dict[str, str] = Field(default_factory=dict)
    live_status: str = ""
    ready_to_ship_at: str = ""
    label_created_at: str = ""
    carrier_acceptance_at: str = ""
    last_carrier_event_at: str = ""
    inventory_hold_at: str = ""
    shipstation_order_id: str = ""


class QueueSummary(BaseModel):
    total: int
    p1: int
    p2: int
    on_hold: int
    pending_labels: int
    unassigned: int
    by_priority: dict[str, int]
    by_store: dict[str, int]
    by_status: dict[str, int]
    by_issue_type: dict[str, int]
    by_assignee: dict[str, int]
    by_stage: dict[str, int]
    last_updated: str
    overdue_orders: int
    due_today_no_label: int
    no_carrier_acceptance: int
    urgent_unassigned: int
    affected_orders: int
    open_exceptions: int
    resolved: int
    data_review: int
    waiting: int


class QueueHealth(BaseModel):
    status: Literal["needs_attention", "at_risk", "all_clear", "data_unavailable"]
    label: str
    reason: str


class QueueFreshness(BaseModel):
    source: str
    last_success_at: str
    last_attempt_at: str
    stale: bool
    failed_checks: list[str]
    stores_present: list[str]
    coverage_verified: bool
    coverage_note: str
    timezone: str
    live_last_success_at: str = ""
    live_last_attempt_at: str = ""
    configured_stores: list[str] = Field(default_factory=list)
    checked_stores: list[str] = Field(default_factory=list)


class QueueMovement(BaseModel):
    available: bool
    new_count: int | None
    resolved_count: int | None
    backlog_change: int | None
    since: str
    reason: str
    available_at: str = ""
    baseline_observed_at: str = ""


class QueueSetup(BaseModel):
    stores_configured: bool
    unconfirmed_defaults: int = Field(ge=0)


class QueueResult(BaseModel):
    orders: list[QueueRow]
    summary: QueueSummary
    assignees: list[str]
    stages: list[str]
    sheet_url: str
    health: QueueHealth
    setup: QueueSetup
    freshness: QueueFreshness
    movement: QueueMovement


class RefreshResult(QueueResult):
    success: bool
    total: int
    message: str


class PolicyResult(BaseModel):
    policy: ShipStationPolicy
    revision: int
    defaults: ShipStationPolicy
    confirmable_fields: list[str]
    unconfirmed_defaults: list[str]
    updated_at: str
    updated_by: int | None = None
    default_metadata: dict[str, dict] = Field(default_factory=dict)


class ClosureCandidate(BaseModel):
    store: str
    order_number: str
    reason: str


class ReconciliationPreview(BaseModel):
    would_close: int
    cases: list[ClosureCandidate]
    auto_reconcile_enabled: bool
    last_checked_at: str | None
    confirmable: bool
    confirmation_required: bool
    policy_revision: int


def _actor(user: dict) -> str:
    return str(user.get("email") or user.get("username") or user.get("id") or "")


async def _run(function, *args, **kwargs):
    try:
        return await asyncio.to_thread(function, *args, **kwargs)
    except WorkflowError as error:
        raise HTTPException(status_code=error.status_code, detail=str(error)) from None
    except HTTPException:
        raise
    except Exception:
        log.warning("ShipStation queue operation failed", exc_info=False)
        raise HTTPException(status_code=503, detail="ShipStation queue is temporarily unavailable. Try again.") from None


@router.get("/exceptions", response_model=QueueResult)
async def list_exceptions(user: dict = Depends(require_section(SECTIONS))):
    return await _run(get_exceptions)


@router.get("/policy", response_model=PolicyResult)
async def read_policy(user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    return await _run(get_policy)


@router.put("/policy", response_model=PolicyResult)
async def update_policy(payload: ShipStationPolicy,
                        expected_revision: int | None = Query(default=None, ge=1),
                        user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    return await _run(save_policy, payload.model_dump(exclude_unset=True), user, expected_revision=expected_revision)


@router.get("/reconciliation/preview", response_model=ReconciliationPreview)
async def reconciliation_preview(user: dict = Depends(require_section(SECTIONS))):
    from services.warehouse.shipstation_reconciliation_service import get_preview
    return await _run(get_preview)


@router.post("/reconciliation/confirm", response_model=ReconciliationPreview)
async def confirm_reconciliation(user: dict = Depends(require_admin)):
    from services.warehouse.shipstation_reconciliation_service import confirm_auto_reconciliation
    return await _run(confirm_auto_reconciliation, user)


@router.post("/refresh", response_model=RefreshResult)
async def refresh_exceptions(user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    result = await _run(get_exceptions, force_refresh=True)
    success = not result["freshness"]["stale"]
    return {**result, "success": success, "total": result["summary"]["total"],
            "message": "Exceptions sheet refreshed" if success else "Source check failed or incomplete; retained data shown where available"}


@router.patch("/exceptions/{order_number}/assignee", response_model=AssignmentResult)
async def update_assignment(payload: AssignmentUpdate, order_number: str = Path(min_length=1, max_length=128),
                            user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    return await _run(set_assignment, order_number, payload.assignee, payload.stage,
                      payload.due_date, payload.note, _actor(user), payload.store)


@router.post("/exceptions/bulk-assign", response_model=list[AssignmentResult])
async def bulk_update_assignments(payload: BulkAssignmentUpdate,
                                  user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    orders = [order.model_dump() for order in payload.orders] if payload.orders is not None else None
    if payload.order_numbers is not None and payload.store is not None:
        orders = [{"order_number": n, "store": payload.store} for n in payload.order_numbers]
    return await _run(set_assignments_bulk, payload.order_numbers, payload.assignee, payload.stage,
                      _actor(user), orders=orders, due_date=payload.due_date, note=payload.note)


@router.get("/exceptions/{order_number}/history", response_model=HistoryResult)
async def exception_history(order_number: str = Path(min_length=1, max_length=128),
                            store: str | None = Query(default=None, max_length=64),
                            user: dict = Depends(require_section(SECTIONS))):
    return await _run(get_history, order_number, store)
