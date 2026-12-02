"""Authenticated Google Sheet-backed Dispatch Board API."""
from __future__ import annotations

import asyncio
from typing import Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator

from auth import require_section
from services import task_directory
from services.dispatch_board_service import (
    DispatchImportError, add_pickup_sheet_label, add_picklist_sheet_row, add_risk_sheet_row, delete_cs_contact,
    delete_picklist_sheet_rows, delete_risk_sheet_row, dispatch_page_sheet_id, export_dispatch_lines,
    get_board, get_order_tags, list_vendor_rules, get_notification_settings, get_risk_cases, list_cs_contacts,
    preview_notification, save_notification_settings, save_vendor_rule, send_notification,
    save_cs_contact, save_order_tags, sync_operational_sheet, update_cs_contact_status,
    update_order_line, update_order_sheet_field, update_pickup_sheet_row, update_risk_review_status, update_risk_reviewer_notes,
)


router = APIRouter(prefix="/api/dispatch-board", tags=["dispatch-board"])
SECTIONS = ["order_management", "operations"]


class VendorRuleUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    vendor: str = Field(min_length=1, max_length=120)
    route: Literal["pickup", "picklist"]
    aliases: list[str] = Field(default_factory=list, max_length=50)
    order_url: str = Field(default="", max_length=1000)
    active: bool = True

    @field_validator("aliases")
    @classmethod
    def validate_aliases(cls, value):
        if any(not alias.strip() or len(alias) > 120 for alias in value):
            raise ValueError("Aliases must be nonempty and at most 120 characters")
        return value

    @field_validator("order_url")
    @classmethod
    def validate_order_url(cls, value):
        if value:
            parsed = urlsplit(value)
            if parsed.scheme not in {"http", "https"} or not parsed.netloc:
                raise ValueError("Order URL must be an HTTP or HTTPS URL")
        return value


class NotificationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    queue: Literal["pickup", "picklist"]
    vendor: str = Field(default="", max_length=120)
    line_ids: list[str] | None = Field(default=None, min_length=1, max_length=500)
    to_emails: list[str] | None = Field(default=None, min_length=1, max_length=25)
    cc_emails: list[str] = Field(default_factory=list, max_length=25)


class DispatchExportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    queue: Literal["pickup", "picklist"]
    format: Literal["xlsx", "pdf"]
    line_ids: list[str] = Field(min_length=1, max_length=500)


class NotificationSettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    pickup_responsible_email: str = Field(min_length=3, max_length=2000)
    picklist_responsible_email: str = Field(min_length=3, max_length=2000)


class OrderLineUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    work_status: Literal["New", "Ordered", "Confirmed", "Out of stock", "Picked", "Resolved"] | None = None
    confirmation_number: str | None = Field(default=None, max_length=200)
    notes: str | None = Field(default=None, max_length=2000)


class OrderSheetFieldUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    field_key: Literal["column_d", "column_e", "column_g", "notes"]
    value: str = Field(max_length=2000)


class PickupRowUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    label: str = Field(min_length=1, max_length=120)
    label_row: int = Field(ge=2)
    row_number: int = Field(ge=3)
    sku: str = Field(min_length=1, max_length=300)
    channel: str = Field(min_length=1, max_length=120)
    order_number: str = Field(min_length=1, max_length=120)
    status: str = Field(default="", max_length=500)
    notes: str = Field(default="", max_length=2000)
    style: str = Field(default="", max_length=300)


class PickupLabelCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    label: str = Field(min_length=1, max_length=120)


class PicklistRowCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    section: str = Field(min_length=1, max_length=120)
    sku: str = Field(min_length=1, max_length=300)
    rack: str = Field(default="", max_length=120)
    channel: str = Field(min_length=1, max_length=120)
    order_number: str = Field(min_length=1, max_length=120)
    notes: str = Field(default="", max_length=2000)


class PicklistRowsDelete(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    line_ids: list[str] = Field(min_length=1, max_length=500)


class RiskRowCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    source: Literal["riskey", "rf_hold"]
    order_number: str = Field(min_length=1, max_length=120)
    date_flagged: str = Field(default="", max_length=80)
    customer: str = Field(default="", max_length=300)
    risk_level: str = Field(default="", max_length=120)
    order_value: str = Field(default="", max_length=120)
    reason: str = Field(default="", max_length=2000)
    warning_signs: str = Field(default="", max_length=2000)
    review_action: str = Field(default="", max_length=2000)
    review_status: str = Field(default="", max_length=120)
    reviewer_notes: str = Field(default="", max_length=2000)


class CSContactCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    order_number: str = Field(min_length=1, max_length=120)
    method: str = Field(min_length=1, max_length=80)
    customer_message: str = Field(min_length=1, max_length=4000)
    next_step: str = Field(default="", max_length=2000)
    status: Literal["Not resolved", "Pending", "Resolved"] = "Not resolved"
    assignee_id: int | None = Field(default=None, ge=1)
    occurred_at: str = Field(default="", max_length=80)
    worked: bool | None = None
    outcome: str = Field(default="", max_length=120)
    notes: str = Field(default="", max_length=500)


class CSContactStatusUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    status: Literal["Not resolved", "Pending", "Resolved"]


class OrderTagsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    value: dict = Field(default_factory=dict)


class RiskReviewStatusUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    status: str = Field(min_length=1, max_length=120)


class RiskReviewerNotesUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    value: str = Field(max_length=2000)


def _actor(user: dict) -> str:
    return str(user.get("email") or user.get("username") or user.get("id") or "")


def _cs_person(user: dict, assignee_id: int | None) -> str:
    selected = task_directory.get_user(assignee_id if assignee_id is not None else user.get("id"))
    if not selected or not selected.get("is_active", 1):
        raise HTTPException(status_code=422, detail="Select an active CS person")
    return str(selected["name"])


async def _run(function, *args):
    try:
        return await asyncio.to_thread(function, *args)
    except DispatchImportError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None


@router.get("")
async def board(user: dict = Depends(require_section(SECTIONS))):
    return await _run(get_board)


@router.patch("/lines/{line_id}")
async def update_line(line_id: str, payload: OrderLineUpdate,
                      user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    return await _run(update_order_line, line_id, payload.model_dump(exclude_none=True), _actor(user))


@router.patch("/pages/{page_id}/lines/{line_id}/sheet-field")
async def update_sheet_field(
    page_id: str,
    line_id: str,
    payload: OrderSheetFieldUpdate,
    user: dict = Depends(require_section(SECTIONS, need_edit=True)),
):
    sheet_id = await _run(dispatch_page_sheet_id, page_id)
    return await _run(update_order_sheet_field, line_id, payload.field_key, payload.value, sheet_id, _actor(user))


@router.put("/pages/{page_id}/pickup-rows/{row_number}")
async def update_pickup_row(
    page_id: str,
    row_number: int,
    payload: PickupRowUpdate,
    user: dict = Depends(require_section(SECTIONS, need_edit=True)),
):
    if row_number != payload.row_number:
        raise HTTPException(status_code=422, detail="Pick ups row does not match the request")
    sheet_id = await _run(dispatch_page_sheet_id, page_id)
    return await _run(update_pickup_sheet_row, payload.model_dump(), sheet_id, _actor(user))


@router.post("/pages/{page_id}/picklist-rows")
async def create_picklist_row(
    page_id: str,
    payload: PicklistRowCreate,
    user: dict = Depends(require_section(SECTIONS, need_edit=True)),
):
    sheet_id = await _run(dispatch_page_sheet_id, page_id)
    return await _run(add_picklist_sheet_row, payload.model_dump(), sheet_id, _actor(user))


@router.post("/pages/{page_id}/risk-rows")
async def create_risk_row(
    page_id: str,
    payload: RiskRowCreate,
    user: dict = Depends(require_section(SECTIONS, need_edit=True)),
):
    sheet_id = await _run(dispatch_page_sheet_id, page_id)
    return await _run(add_risk_sheet_row, payload.model_dump(), sheet_id, _actor(user))


@router.post("/pages/{page_id}/picklist-rows/delete")
async def remove_picklist_rows(
    page_id: str,
    payload: PicklistRowsDelete,
    user: dict = Depends(require_section(SECTIONS, need_edit=True)),
):
    sheet_id = await _run(dispatch_page_sheet_id, page_id)
    return await _run(delete_picklist_sheet_rows, payload.line_ids, sheet_id, _actor(user))


@router.delete("/pages/{page_id}/risk-rows/{order_number}")
async def remove_risk_row(
    page_id: str,
    order_number: str,
    user: dict = Depends(require_section(SECTIONS, need_edit=True)),
):
    sheet_id = await _run(dispatch_page_sheet_id, page_id)
    return await _run(delete_risk_sheet_row, order_number, sheet_id, _actor(user))


@router.post("/pages/{page_id}/pickup-labels")
async def create_pickup_label(
    page_id: str,
    payload: PickupLabelCreate,
    user: dict = Depends(require_section(SECTIONS, need_edit=True)),
):
    sheet_id = await _run(dispatch_page_sheet_id, page_id)
    return await _run(add_pickup_sheet_label, payload.label, sheet_id, _actor(user))


@router.get("/risks")
async def risks(user: dict = Depends(require_section(SECTIONS))):
    return await _run(get_risk_cases)


@router.get("/contacts")
async def contacts(user: dict = Depends(require_section(SECTIONS))):
    return await _run(list_cs_contacts)


@router.get("/users")
async def users(user: dict = Depends(require_section(SECTIONS))):
    current_id = user.get("id")
    return [{"id": row["id"], "name": row["name"], "current": row["id"] == current_id}
            for row in task_directory.list_users(active_only=True)]


@router.post("/contacts")
async def create_contact(payload: CSContactCreate,
                         user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    return await _run(save_cs_contact, payload.order_number, payload.method, payload.customer_message,
                      payload.next_step, payload.status, _actor(user), _cs_person(user, payload.assignee_id),
                      payload.occurred_at, payload.worked, payload.outcome, payload.notes)


@router.patch("/contacts/{contact_id}")
async def update_contact(contact_id: str, payload: CSContactStatusUpdate,
                         user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    return await _run(update_cs_contact_status, contact_id, payload.status, _actor(user))


@router.delete("/contacts/{contact_id}", status_code=204)
async def delete_contact(contact_id: str,
                         user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    await _run(delete_cs_contact, contact_id)


@router.get("/orders/{order_number}/tags")
async def order_tags(order_number: str, user: dict = Depends(require_section(SECTIONS))):
    return {"value": await _run(get_order_tags, order_number)}


@router.put("/orders/{order_number}/tags")
async def update_order_tags(order_number: str, payload: OrderTagsUpdate,
                            user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    return {"value": await _run(save_order_tags, order_number, payload.value, _actor(user))}


@router.post("/sheet-sync")
async def sheet_sync(user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    result = await _run(sync_operational_sheet, _actor(user))
    return {**result, **(await _run(get_risk_cases))}


@router.post("/pages/{page_id}/import")
async def import_page_sheet(page_id: str, user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    sheet_id = await _run(dispatch_page_sheet_id, page_id)
    result = await _run(sync_operational_sheet, _actor(user), sheet_id)
    return {**result, **(await _run(get_risk_cases))}


@router.patch("/pages/{page_id}/risks/{order_number}/review-status")
async def update_page_risk_review_status(
    page_id: str,
    order_number: str,
    payload: RiskReviewStatusUpdate,
    user: dict = Depends(require_section(SECTIONS, need_edit=True)),
):
    sheet_id = await _run(dispatch_page_sheet_id, page_id)
    return await _run(update_risk_review_status, order_number, payload.status, sheet_id, _actor(user))


@router.patch("/pages/{page_id}/risks/{order_number}/reviewer-notes")
async def update_page_risk_reviewer_notes(
    page_id: str,
    order_number: str,
    payload: RiskReviewerNotesUpdate,
    user: dict = Depends(require_section(SECTIONS, need_edit=True)),
):
    sheet_id = await _run(dispatch_page_sheet_id, page_id)
    return await _run(update_risk_reviewer_notes, order_number, payload.value, sheet_id, _actor(user))


@router.get("/settings/vendors")
async def vendor_rules(user: dict = Depends(require_section(SECTIONS))):
    return await _run(list_vendor_rules)


@router.put("/settings/vendors")
async def update_vendor_rule(payload: VendorRuleUpdate,
                             user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    return await _run(save_vendor_rule, payload.vendor, payload.route, payload.aliases,
                      payload.order_url, payload.active, _actor(user))


@router.get("/settings/notifications")
async def notification_settings(user: dict = Depends(require_section(SECTIONS))):
    return await _run(get_notification_settings)


@router.put("/settings/notifications")
async def update_notification_settings(payload: NotificationSettingsUpdate,
                                       user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    return await _run(save_notification_settings, payload.pickup_responsible_email,
                      payload.picklist_responsible_email, _actor(user))


@router.post("/notifications/preview")
async def notification_preview(payload: NotificationRequest,
                               user: dict = Depends(require_section(SECTIONS))):
    return await _run(preview_notification, payload.queue, payload.vendor, payload.line_ids)


@router.post("/export")
async def export_selected_rows(payload: DispatchExportRequest,
                               user: dict = Depends(require_section(SECTIONS))):
    content, media_type, filename = await _run(
        export_dispatch_lines, payload.queue, payload.line_ids, payload.format
    )
    return Response(content=content, media_type=media_type,
                    headers={"Content-Disposition": f'attachment; filename="{filename}"'})


@router.post("/notifications/send")
async def notification_send(payload: NotificationRequest,
                            user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    return await _run(send_notification, payload.queue, payload.vendor, _actor(user), payload.line_ids,
                      payload.to_emails, payload.cc_emails)
