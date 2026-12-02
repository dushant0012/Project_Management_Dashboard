"""
Returns API routes — /api/merchandising/returns/*
Reads Redo return data from app.db and surfaces aggregated views.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import urllib.parse as urlparse
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Literal, Optional
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, Query, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from auth import check_section_access, require_section
from services.dashboard_features import enforce_dashboard_feature
from config import settings
from services import manual_returns_tracking, sop_returns_tracking
from services import sop_returns_workspace
from database import get_db
from services.sheets import read_sheet, read_sheet_cached, write_sheet, append_sheet_rows, get_sheet_title_by_gid, batch_update, _get_service
from services.merchandising.redo_returns_service import (
    get_top_styles,
    get_top_reasons,
    get_returns_by_style,
    load_redo_return_items,
    load_redo_workspace_items,
    count_redo_returned_orders_by_return_date,
    get_shopify_sold_order_count,
    redo_sync_status,
    run_redo_sync_job,
    sync_redo_reason_data,
    get_reason_sync_status,
    sync_redo_returns,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/merchandising/returns", tags=["returns"])
MANUAL_RETURNS_GID = 96362075
MANUAL_RETURNS_TAB = "MANUAL RETURNS"
MANUAL_RETURNS_ANCHOR_HEADERS = {"owner", "return reason", "order id", "status"}
RETURN_ANALYSIS_SHEET_ID = "1OuRT1i5MgsxXNiJ9WTbAmkWwmhL1hTq8yvya8VPRrvs"
RETURN_ANALYSIS_GID = 0


def _enforce_returns_feature(
    user: dict, *keys: str, need_edit: bool = False, legacy: str | None = None,
    allow_products: bool = True, products_feature: str | None = None,
) -> None:
    products_allowed = allow_products and check_section_access(user, "products", need_edit=need_edit)
    # Only by-style has a real independent Products consumer. Other Returns
    # features keep the original section/edit union without bypassing a toggle.
    if products_allowed and products_feature:
        try:
            enforce_dashboard_feature(user, "products", products_feature)
            return
        except HTTPException as exc:
            if exc.status_code != 403:
                raise
    returns_allowed = check_section_access(user, "returns", need_edit=need_edit, need_sub_view=legacy)
    if ((products_allowed or returns_allowed)
            and check_section_access(user, "returns", need_sub_view=legacy)):
        if not keys:
            return
        for key in keys:
            try:
                if key == "can_feature_returns_sync" and not check_section_access(
                    user, "returns", need_sub_view="can_sub_view_returns_returns_redo",
                ):
                    # Sync is shared by the main and legacy Redo tabs; it has
                    # no single catalog parent, so enforce that union here.
                    enforce_dashboard_feature(user, "returns", "can_feature_returns_returns")
                enforce_dashboard_feature(user, "returns", key)
                return
            except HTTPException as exc:
                if exc.status_code != 403:
                    raise
    raise HTTPException(status_code=403, detail="Returns feature access required")


def _require_returns_feature(*keys: str, need_edit: bool = False, legacy: str | None = None,
                             allow_products: bool = True, products_feature: str | None = None):
    base = require_section(["returns", "products"] if allow_products else "returns", need_edit=need_edit,
                           need_sub_view={"returns": legacy} if legacy else None)

    def checker(user: dict = Depends(base)):
        _enforce_returns_feature(user, *keys, need_edit=need_edit, legacy=legacy,
                                 allow_products=allow_products, products_feature=products_feature)
        return user
    return checker


def _require_returns_metadata(user: dict = Depends(require_section(["returns", "products"]))):
    if any(check_section_access(user, "returns", need_sub_view=flag) for flag in (
        "can_sub_view_returns_returns_redo", "can_sub_view_returns_manual_returns",
    )):
        return user
    _enforce_returns_feature(user, "can_feature_returns_returns", "can_feature_returns_return_analysis",
                             "can_feature_returns_connection_sheet", "can_feature_returns_connections")
    return user


def _can_read_return_details(user: dict) -> bool:
    if check_section_access(user, "products"):
        try:
            enforce_dashboard_feature(user, "products", "can_feature_products_return_details")
            return True
        except HTTPException as exc:
            if exc.status_code != 403:
                raise
    if check_section_access(user, "returns"):
        try:
            enforce_dashboard_feature(user, "returns", "can_feature_returns_returns")
            if check_section_access(user, "returns", need_sub_edit_details=True):
                return True
            # The existing CSV export intentionally contains individual rows.
            enforce_dashboard_feature(user, "returns", "can_feature_returns_export")
            return True
        except HTTPException as exc:
            if exc.status_code != 403:
                raise
    return False


class ManualSheetCellUpdate(BaseModel):
    sheet_row: int
    col_index: int
    value: Any


class ManualSheetRowAdd(BaseModel):
    values: list[str]


class ManualSheetColumnAdd(BaseModel):
    name: str


class ManualSheetColumnUpdate(BaseModel):
    col_index: int
    name: str


class ManualReturnResolve(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: str = Field(pattern=r"^[a-f0-9]{64}$")
    work_type: Literal["return", "exchange"]
    amount: Decimal = Field(ge=0, max_digits=12, decimal_places=2)
    currency: str = Field(pattern=r"^[A-Z]{3}$")
    quantity: int = Field(ge=1, le=100000, strict=True)
    redo_return_id: str | None = Field(None, max_length=150)
    separate_manual_case: bool = False


def _enforce_sop_returns_access(user: dict) -> dict:
    import authz
    from routes.sop_sheet import _enforce_sop_feature
    from routes.tdo_sop import _get_user_department
    authz.enforce_access(user, authz.SOP_VIEW)
    _enforce_sop_feature(user, "dept_customer_service", "all_departments", "first_overview")
    _enforce_sop_feature(user, "details")
    _enforce_sop_feature(user, "detail_overview", "detail_activity", "detail_workflow")
    department = _get_user_department(user) if user.get("role") != "admin" else None
    if department and department.strip().lower() != "customer service":
        raise HTTPException(status_code=403, detail="This report is available to Customer Service")
    return user


def _require_completion_summary(user: dict = Depends(require_section(["sop", "returns"]))):
    if all(check_section_access(user, "returns", need_sub_view=flag) for flag in (
        "can_sub_view_returns_returns_redo", "can_sub_view_returns_manual_returns",
    )):
        return user
    if check_section_access(user, "sop"):
        return _enforce_sop_returns_access(user)
    raise HTTPException(status_code=403, detail="Both returns source permissions are required for the combined summary")


class ReturnMoneyResponse(BaseModel):
    gross_minor: int | None
    deductions_minor: int | None
    net_minor: int | None
    currency: str | None
    state: Literal["Expected", "Verified", "Unknown"]
    expected_settlement_minor: int | None
    verified_refund_minor: int | None
    pending_refund_minor: int | None
    components: list[dict[str, Any]]
    discrepancies: list[str]


class ReturnAggregateResponse(BaseModel):
    count: int
    gross_minor: int | None
    deductions_minor: int | None
    net_minor: int | None
    currency: str | None
    by_currency: dict[str, dict[str, int]]
    unknown_count: int
    overdue_count: int
    due_today_count: int


class ReturnStageResponse(ReturnAggregateResponse):
    key: str
    label: str


class ReturnCaseResponse(BaseModel):
    id: str
    source: str
    sources: list[str]
    source_return_id: str
    store_id: str | None
    store_name: str | None
    order_id: str | None
    order_number: str
    requested_at: str | None
    source_status: str
    updated_at: str
    observed_at: str
    resolution_types: list[str]
    source_owner: str | None
    owner_id: int | None
    owner_name: str | None
    owner_team: str | None
    identity_verified: bool
    money: ReturnMoneyResponse
    open_task_count: int
    stage: str
    stage_label: str
    next_action: str
    physical_next_action: str
    due_at: str | None
    deadline_basis: str
    physical_due_at: str | None
    overdue: bool
    due_today: bool
    overdue_days: int
    overdue_reason: str | None
    review_reasons: list[str]


class ReturnsDashboardResponse(BaseModel):
    items: list[ReturnCaseResponse]
    total: int
    page: int
    page_size: int
    summary: ReturnAggregateResponse
    stages: list[ReturnStageResponse]
    needs_review: ReturnAggregateResponse
    subtotal: ReturnAggregateResponse
    timezone: str
    warnings: list[str]
    stores: list[str]
    store_labels: dict[str, str]


class ReturnDetailResponse(ReturnCaseResponse):
    items: list[dict[str, Any]]
    shipments: list[dict[str, Any]]
    outcomes: list[dict[str, Any]]
    notes: list[dict[str, Any]]
    tasks: list[dict[str, Any]]
    activity: list[dict[str, Any]]
    links: list[dict[str, Any]]
    milestones: dict[str, str | None]
    original_obligation: str
    deadlines: dict[str, str | None]
    closure_basis: str | None
    tickets: list[dict[str, Any]]
    customer_response_required: bool


class ReturnAssignmentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    owner_id: int | None = Field(None, gt=0, strict=True)
    owner_team: str | None = Field(None, max_length=150)


class ReturnNoteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    body: str = Field(min_length=1, max_length=10000)
    request_id: UUID


class ReturnTaskRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=500)
    owner_id: int | None = Field(None, gt=0, strict=True)
    due_at: str | None = Field(None, max_length=40)
    request_id: UUID
    evidence_url: str | None = Field(None, max_length=2000)


def _require_returns_workspace_edit(user: dict = Depends(require_section(["sop", "returns"], need_edit=True))):
    # View and edit must belong to the same authorization path. Otherwise an
    # unrelated SOP edit grant could elevate a read-only Returns viewer (or vice versa).
    if all(check_section_access(user, "returns", need_edit=True, need_sub_view=flag) for flag in (
        "can_sub_view_returns_returns_redo", "can_sub_view_returns_manual_returns",
    )):
        return user
    if check_section_access(user, "sop", need_edit=True):
        return _enforce_sop_returns_access(user)
    raise HTTPException(status_code=403, detail="Returns workspace edit access required")


def _ensure_returns_workspace() -> None:
    with get_db(write=True) as conn:
        sop_returns_workspace.ensure_schema(conn)


def _workspace_error(exc: Exception):
    if isinstance(exc, LookupError):
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    if isinstance(exc, ValueError):
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    logger.error("Operational returns request failed (%s)", type(exc).__name__)
    raise HTTPException(status_code=503, detail="Returns data is temporarily unavailable. Your saved work is retained.") from exc


@router.get("/workspace/cases", response_model=ReturnsDashboardResponse)
def unified_returns_dashboard(
    q: str = Query("", max_length=200), store: str = Query("", max_length=100),
    source: Literal["", "redo", "manual"] = Query(""),
    stage: Literal["", "waiting_customer", "coming_back", "ready_inspect", "finish_resolution", "needs_review", "completed", "canceled"] = Query(""),
    view: Literal["all", "attention", "mine"] = Query("all"),
    history: Literal["open", "completed", "canceled", "all"] = Query("open"),
    page: int = Query(1, ge=1), page_size: int = Query(25, ge=1, le=100),
    user: dict = Depends(_require_completion_summary),
):
    try:
        _ensure_returns_workspace()
        with get_db() as conn:
            result = sop_returns_workspace.list_cases(conn, q=q, store=store, source=source, stage=stage,
                view=view, history=history, page=page, page_size=page_size, user_id=user["id"])
        from services.merchandising.returns_connectors import get_connection_status
        result["warnings"] = get_connection_status().get("warnings", [])
        return result
    except Exception as exc:
        _workspace_error(exc)


@router.get("/workspace/assignees")
def returns_workspace_assignees(user: dict = Depends(_require_completion_summary)):
    try:
        return {**sop_returns_workspace.assignees(), "current_user_id": user["id"]}
    except Exception as exc:
        _workspace_error(exc)


@router.get("/workspace/connections")
def returns_workspace_connections(user: dict = Depends(_require_completion_summary)):
    try:
        _ensure_returns_workspace()
        from services.merchandising.returns_connectors import get_connection_status
        return get_connection_status()
    except Exception as exc:
        _workspace_error(exc)


@router.post("/workspace/sync", status_code=202)
def refresh_returns_workspace(background_tasks: BackgroundTasks, user: dict = Depends(_require_returns_workspace_edit)):
    from services.merchandising.returns_connectors import refresh_sources
    background_tasks.add_task(refresh_sources, force=True)
    return {"status": "pending", "message": "Source refresh queued. Existing records remain available."}


@router.get("/workspace/cases/{case_id}", response_model=ReturnDetailResponse)
def unified_return_record(case_id: str, user: dict = Depends(_require_completion_summary)):
    try:
        _ensure_returns_workspace()
        with get_db() as conn:
            return sop_returns_workspace.get_case(conn, case_id)
    except Exception as exc:
        _workspace_error(exc)


@router.post("/workspace/cases/{case_id}/assignment", response_model=ReturnDetailResponse)
def assign_unified_return(case_id: str, data: ReturnAssignmentRequest, user: dict = Depends(_require_returns_workspace_edit)):
    try:
        _ensure_returns_workspace()
        with get_db(write=True) as conn:
            return sop_returns_workspace.assign_case(conn, case_id, **data.model_dump(), user=user)
    except Exception as exc:
        _workspace_error(exc)


@router.post("/workspace/cases/{case_id}/notes", response_model=ReturnDetailResponse)
def note_unified_return(case_id: str, data: ReturnNoteRequest, user: dict = Depends(_require_returns_workspace_edit)):
    try:
        _ensure_returns_workspace()
        with get_db(write=True) as conn:
            return sop_returns_workspace.add_note(conn, case_id, body=data.body, request_id=str(data.request_id), user=user)
    except Exception as exc:
        _workspace_error(exc)


@router.post("/workspace/cases/{case_id}/tasks", response_model=ReturnDetailResponse)
def task_unified_return(case_id: str, data: ReturnTaskRequest, user: dict = Depends(_require_returns_workspace_edit)):
    try:
        _ensure_returns_workspace()
        with get_db(write=True) as conn:
            values = data.model_dump()
            values["request_id"] = str(data.request_id)
            return sop_returns_workspace.create_task(conn, case_id, **values, user=user)
    except Exception as exc:
        _workspace_error(exc)


@router.post("/workspace/cases/{case_id}/tasks/{task_id}/complete", response_model=ReturnDetailResponse)
def complete_unified_return_task(case_id: str, task_id: str, user: dict = Depends(_require_returns_workspace_edit)):
    try:
        _ensure_returns_workspace()
        with get_db(write=True) as conn:
            return sop_returns_workspace.complete_task(conn, case_id, task_id, user)
    except Exception as exc:
        _workspace_error(exc)


@router.post("/workspace/webhooks/redo", status_code=202)
async def operational_returns_redo_webhook(request: Request):
    """Vendor callbacks use the configured webhook Authorization secret."""
    from services.merchandising.returns_connectors import accept_redo_webhook, enqueue_redo_refresh
    try:
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > 1_000_000:
                raise HTTPException(status_code=413, detail="Webhook payload too large")
            body.extend(chunk)
        payload = json.loads(body)
        if not isinstance(payload, dict):
            raise ValueError("Webhook payload must be an object")
        result = await asyncio.to_thread(accept_redo_webhook, request.headers.get("authorization"), payload)
        if result.get("return_id") and not result.get("duplicate"):
            enqueue_redo_refresh(result["return_id"])
        return result
    except PermissionError as exc:
        raise HTTPException(status_code=401, detail="Invalid webhook authorization") from exc
    except (ValueError, UnicodeDecodeError) as exc:
        raise HTTPException(status_code=422, detail="Invalid webhook payload") from exc


@router.get("/workspace/manual")
def manual_returns_workspace(
    start_date: str | None = Query(None), end_date: str | None = Query(None),
    state: Literal["active", "resolved", "all"] = Query("active"),
    user: dict = Depends(require_section("returns", need_sub_view="can_sub_view_returns_manual_returns")),
):
    try:
        spreadsheet_id, gid = _parse_manual_returns_sheet_url()
        tab = _manual_returns_sheet_name(spreadsheet_id, gid)
        result = manual_returns_tracking.get_queue(spreadsheet_id, gid, tab, start_date=start_date, end_date=end_date, state=state)
        can_review_redo = check_section_access(user, "returns", need_sub_view="can_sub_view_returns_returns_redo")
        for item in result["items"]:
            item["overlap_review_required"] = bool(item["redo_candidates"]) and not can_review_redo
            if not can_review_redo:
                item["redo_candidates"] = []
        try:
            _enforce_returns_feature(user, "can_feature_returns_manual_edit", need_edit=True,
                                     legacy="can_sub_view_returns_manual_returns", allow_products=False)
            result["can_resolve"] = True
        except HTTPException as exc:
            if exc.status_code != 403:
                raise
            result["can_resolve"] = False
        return result
    except manual_returns_tracking.ManualReturnsError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Unable to load manual returns workspace")
        raise HTTPException(status_code=502, detail="Unable to load the Manual Returns source. Retry shortly.") from exc


@router.post("/workspace/manual/{source_id}/resolve")
def resolve_manual_return(
    source_id: str, data: ManualReturnResolve,
    user: dict = Depends(_require_returns_feature("can_feature_returns_manual_edit", need_edit=True,
                        legacy="can_sub_view_returns_manual_returns", allow_products=False)),
):
    try:
        spreadsheet_id, gid = _parse_manual_returns_sheet_url()
        tab = _manual_returns_sheet_name(spreadsheet_id, gid)
        return manual_returns_tracking.resolve_case(spreadsheet_id, gid, tab, source_id, data.model_dump(), user,
            can_review_redo=check_section_access(user, "returns", need_sub_view="can_sub_view_returns_returns_redo"))
    except manual_returns_tracking.ManualReturnsError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Unable to resolve manual return")
        raise HTTPException(status_code=502, detail="Unable to finish resolving this case. Refresh before retrying; saved completions are retained.") from exc


@router.get("/workspace/summary")
def returns_completion_summary(
    start_date: str | None = Query(None), end_date: str | None = Query(None),
    user: dict = Depends(_require_completion_summary),
):
    try:
        manual_returns_tracking.validate_dates(start_date, end_date)
        return sop_returns_tracking.get_completion_summary(start_date or "0001-01-01", end_date or sop_returns_tracking.business_today().isoformat())
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post("/workspace/manual/{source_id}/sync")
def sync_manual_return_resolution(
    source_id: str,
    user: dict = Depends(_require_returns_feature("can_feature_returns_manual_edit", need_edit=True,
                        legacy="can_sub_view_returns_manual_returns", allow_products=False)),
):
    try:
        spreadsheet_id, gid = _parse_manual_returns_sheet_url()
        tab = _manual_returns_sheet_name(spreadsheet_id, gid)
        return manual_returns_tracking.retry_sheet_sync(spreadsheet_id, gid, tab, source_id)
    except manual_returns_tracking.ManualReturnsError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc


@router.get("/workspace/redo")
async def redo_returns_workspace(
    start_date: str | None = Query(None), end_date: str | None = Query(None),
    user: dict = Depends(require_section("returns", need_sub_view="can_sub_view_returns_returns_redo")),
):
    try:
        manual_returns_tracking.validate_dates(start_date, end_date)
    except manual_returns_tracking.ManualReturnsError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
    items = await asyncio.to_thread(load_redo_workspace_items, start_date, end_date)
    today = sop_returns_tracking.business_today().isoformat()
    start = start_date or min((item["date"] for item in items if item.get("date")), default=today)
    end = end_date or today
    await asyncio.to_thread(_attach_style_images, items)
    reasons: dict[str, int] = {}
    for item in items:
        reason = item.get("reason") or "Not specified"
        reasons[reason] = reasons.get(reason, 0) + 1
    return {"start_date": start, "end_date": end, "days": (datetime.fromisoformat(end) - datetime.fromisoformat(start)).days + 1,
            "items": items, "total_items": len(items), "total_orders": len({item["order_number"] for item in items if item.get("order_number")}),
            "total_amount": round(sum(float(item.get("price") or 0) * float(item.get("quantity") or 0) for item in items), 2),
            "top_reason": max(reasons, key=reasons.get) if reasons else "—",
            "timezone": settings.SOP_COMPLETION_TIMEZONE, "today": today}


@router.get("/analysis")
def get_return_analysis(
    force: bool = Query(False),
    user: dict = Depends(_require_returns_feature("can_feature_returns_return_analysis")),
):
    """Return the live vendor/style performance sheet as typed dashboard rows."""
    if force:
        _enforce_returns_feature(user, "can_feature_returns_analysis_refresh")
    try:
        # gid=0 is the first worksheet, so an unqualified range avoids a second
        # Google metadata request. Cache normal page loads; Refresh bypasses it.
        sheet_name = "Vendor & Style Performance"
        values = read_sheet_cached(
            RETURN_ANALYSIS_SHEET_ID,
            "A1:T",
            ttl=300,
            force_refresh=force,
        )
    except Exception as exc:
        logger.exception("[ReturnAnalysis] Google Sheet read failed: %s", exc)
        raise HTTPException(status_code=502, detail="Unable to load vendor and style data.")

    expected = ["Vendor", "Style Number", "Product", "Shopify Listing", "Sold", "Returned", "Return Rate %", "Sales", "Refunded", "Refunded %", "GA4 Page Views", "GA4 Purchases", "Product Conversion %", "Refunded Orders", "Refunded Order #s", "Partial Refund / Fee Kept Orders", "Fee Kept $", "Fee Kept Order #s", "Gift Card/Store Credit Refund Orders", "GC/SC Refund Order #s"]
    headers = [str(value).strip() for value in (values[0] if values else [])][:20]
    # Column K was renamed in the sheet ("GA4 Page Views" -> "GA4 Item Views (itemsViewed)"), which failed the whole tab
    # (tester BUG-181). Rows are read by position, so any "GA4 … view…" heading there is the same column.
    def same_column(index: int, actual: str) -> bool:
        if index == 10:
            return actual.lower().startswith("ga4") and "view" in actual.lower()
        return actual == expected[index]
    if len(headers) != len(expected) or not all(same_column(i, h) for i, h in enumerate(headers)):
        raise HTTPException(status_code=502, detail="The return analysis sheet columns do not match the expected workbook structure.")

    def number(value: Any) -> float:
        raw = str(value or "").strip().replace(",", "").replace("$", "").replace("%", "")
        try:
            return float(raw)
        except (TypeError, ValueError):
            return 0.0

    rows = []
    for index, source in enumerate(values[1:], start=2):
        row = list(source) + [""] * (20 - len(source))
        if not any(str(value).strip() for value in row[:20]):
            continue
        rows.append({
            "sheet_row": index, "vendor": str(row[0]).strip(), "style_number": str(row[1]).strip(),
            "product": str(row[2]).strip(), "shopify_listing": str(row[3]).strip(),
            "sold": number(row[4]), "returned": number(row[5]), "return_rate": number(row[6]),
            "sales": number(row[7]), "refunded": number(row[8]), "refunded_percent": number(row[9]),
            "ga4_page_views": number(row[10]), "ga4_purchases": number(row[11]),
            "product_conversion": number(row[12]), "refunded_orders": number(row[13]),
            "refunded_order_numbers": str(row[14]).strip(), "fee_kept_orders": number(row[15]),
            "fee_kept_amount": number(row[16]), "fee_kept_order_numbers": str(row[17]).strip(),
            "gift_card_refund_orders": number(row[18]), "gift_card_order_numbers": str(row[19]).strip(),
        })
    return {"headers": headers, "rows": rows, "sheet_name": sheet_name, "updated_at": datetime.now(timezone.utc).isoformat()}


@router.get("/style-image")
async def get_style_image(
    style_number: str = Query(""),
    shopify_listing: str = Query(""),
    user: dict = Depends(_require_returns_feature("can_feature_returns_return_analysis")),
):
    """Fetch product image URL by style number or shopify listing URL."""
    listing_url = (shopify_listing or "").strip()
    product_match = re.search(r"/products/(\d+)", listing_url)
    product_id = product_match.group(1) if product_match else ""

    # Admin URLs contain the strongest lookup key. Include that product ID so
    # styles whose SKU differs from the return-sheet style can still resolve.
    items = [{"style": style_number, "product_id": product_id}]
    _attach_style_images(items)
    img_url = items[0].get("image_src")
    if img_url:
        return {"image_url": img_url, "source": "database"}

    # An admin.shopify.com URL is authenticated and cannot be fetched by adding
    # `.json`. Use the existing TDO Shopify credentials and exact product ID.
    if product_id and "admin.shopify.com" in listing_url.lower():
        try:
            from services.shopify_service import get_product

            product = await asyncio.to_thread(get_product, "TDO", product_id)
            images = product.get("images") or []
            src = (images[0].get("src") if images else None) or (product.get("image") or {}).get("src")
            if src:
                return {"image_url": _normalize_image_url(src), "source": "shopify_admin"}
        except Exception as err:
            logger.warning("[StyleImage] Shopify Admin lookup failed for TDO/%s: %s", product_id, err)

    if listing_url and listing_url.startswith("http"):
        try:
            import httpx
            clean_url = listing_url.split("?")[0].rstrip("/")
            json_url = f"{clean_url}.json"
            async with httpx.AsyncClient(timeout=4.0, follow_redirects=True) as client:
                res = await client.get(json_url, headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"})
                if res.status_code == 200:
                    data = res.json()
                    product = data.get("product") or {}
                    images = product.get("images") or []
                    if images and isinstance(images, list) and len(images) > 0:
                        src = images[0].get("src")
                        if src:
                            return {"image_url": _normalize_image_url(src), "source": "shopify_json"}
                    image = product.get("image") or {}
                    if image and isinstance(image, dict) and image.get("src"):
                        return {"image_url": _normalize_image_url(image["src"]), "source": "shopify_json"}
        except Exception as err:
            logger.debug("[StyleImage] Shopify .json fetch failed for %s: %s", listing_url, err)

    return {"image_url": None, "source": "none"}


# ── Date helpers ──────────────────────────────────────────────────────────────
def _default_dates(days: int = 30) -> tuple[str, str]:
    now = datetime.now(timezone.utc)
    start = (now - timedelta(days=days)).strftime("%Y-%m-%d")
    end = now.strftime("%Y-%m-%d")
    return start, end


def _parse_manual_returns_sheet_url() -> tuple[str, int]:
    """Parse spreadsheet ID and gid from MANUAL_RETURNS_SHEET_URL."""
    url = settings.MANUAL_RETURNS_SHEET_URL
    match = re.search(r"/d/([a-zA-Z0-9-_]+)", url)
    if not match:
        raise HTTPException(status_code=500, detail="Invalid MANUAL_RETURNS_SHEET_URL in backend configuration")

    try:
        parsed = urlparse.urlparse(url)
        gid = int(urlparse.parse_qs(parsed.query).get("gid", [0])[0])
    except Exception:
        gid = 0

    if gid != MANUAL_RETURNS_GID:
        raise HTTPException(
            status_code=500,
            detail=f"MANUAL_RETURNS_SHEET_URL must point to the {MANUAL_RETURNS_TAB} tab (gid {MANUAL_RETURNS_GID})",
        )

    return match.group(1), gid


def _manual_returns_sheet_name(spreadsheet_id: str, gid: int) -> str:
    try:
        sheet_name = get_sheet_title_by_gid(spreadsheet_id, gid)
    except Exception as e:
        logger.warning("[ManualReturns] Failed to resolve sheet name by GID: %s", e)
        sheet_name = None

    if sheet_name != MANUAL_RETURNS_TAB:
        raise HTTPException(
            status_code=500,
            detail=f"Manual Returns tab not accessible or not found. Expected {MANUAL_RETURNS_TAB} at gid {MANUAL_RETURNS_GID}.",
        )
    return sheet_name


def _col_letter(index: int) -> str:
    if index < 0:
        return ""
    result = ""
    while index >= 0:
        result = chr(65 + (index % 26)) + result
        index = (index // 26) - 1
    return result


def _manual_returns_table_end(raw_data: list[list[str]]) -> int:
    if not raw_data:
        return -1

    header_row = raw_data[0]
    anchor_indexes = [
        idx
        for idx, value in enumerate(header_row)
        if str(value).strip().lower() in MANUAL_RETURNS_ANCHOR_HEADERS
    ]
    if anchor_indexes:
        return max(anchor_indexes)

    max_row_width = max((len(row) for row in raw_data), default=0)
    last_populated = -1
    for idx in range(max_row_width):
        header = str(header_row[idx]).strip() if idx < len(header_row) else ""
        has_data = any(idx < len(row) and str(row[idx]).strip() for row in raw_data[1:])
        if header or has_data:
            last_populated = idx
    return last_populated


def _manual_returns_columns(raw_headers: list[str], raw_data: list[list[str]] | None = None) -> list[dict]:
    max_row_width = max((len(row) for row in (raw_data or [raw_headers])), default=len(raw_headers))
    columns = []
    table_end = _manual_returns_table_end(raw_data or [raw_headers])
    for idx in range(max_row_width):
        if idx > table_end + 1:
            continue
        header = str(raw_headers[idx]).strip() if idx < len(raw_headers) else ""
        has_data = any(idx < len(row) and str(row[idx]).strip() for row in (raw_data or [])[1:])
        if not header and not has_data:
            continue
        if idx > table_end:
            table_end = idx
        columns.append({
            "name": header,
            "col_index": idx,
            "letter": _col_letter(idx),
            "source_header": header,
        })
    return columns


def _manual_returns_visible_columns(spreadsheet_id: str, gid: int, raw_data: list[list[str]]) -> list[dict]:
    """Return visible sheet columns only, preserving their real 0-based indexes.

    Google values reads include hidden/collapsed columns. For Manual Returns the
    dashboard should match the visible MANUAL RETURNS tab, so we use sheet
    metadata to filter hidden columns and include visible populated columns even
    when the header cell is blank.
    """
    if not raw_data:
        return []

    header_row = raw_data[0]
    max_row_width = max((len(row) for row in raw_data), default=0)
    table_end = _manual_returns_table_end(raw_data)
    service = _get_service()
    meta = service.spreadsheets().get(
        spreadsheetId=spreadsheet_id,
        fields="sheets(properties(sheetId),data(columnMetadata(hiddenByUser,hiddenByFilter,pixelSize)))",
        ranges=[f"'{MANUAL_RETURNS_TAB}'!A:ZZ"],
        includeGridData=True,
    ).execute(num_retries=1)

    column_metadata = []
    for sheet in meta.get("sheets", []):
        if sheet.get("properties", {}).get("sheetId") == gid:
            data_blocks = sheet.get("data", [])
            if data_blocks:
                column_metadata = data_blocks[0].get("columnMetadata", [])
            break

    columns = []
    for idx in range(max_row_width):
        if idx > table_end + 1:
            logger.debug(
                "[ManualReturns] Skip column %s: outside table range end=%s",
                _col_letter(idx),
                _col_letter(table_end),
            )
            continue

        metadata = column_metadata[idx] if idx < len(column_metadata) else {}
        if metadata.get("hiddenByUser") or metadata.get("hiddenByFilter") or metadata.get("pixelSize") == 0:
            logger.debug("[ManualReturns] Skip column %s: hidden metadata=%s", _col_letter(idx), metadata)
            continue

        header = str(header_row[idx]).strip() if idx < len(header_row) else ""
        has_data = any(idx < len(row) and str(row[idx]).strip() for row in raw_data[1:])
        if not header and not has_data:
            logger.debug("[ManualReturns] Skip column %s: empty header and data", _col_letter(idx))
            continue
        if idx > table_end:
            table_end = idx

        columns.append({
            "name": header,
            "col_index": idx,
            "letter": _col_letter(idx),
            "source_header": header,
        })

    return columns


def _resolve_dates(
    start_date: Optional[str],
    end_date: Optional[str],
    days: int = 30,
) -> tuple[str, str]:
    now = datetime.now(timezone.utc)
    today_str = now.strftime("%Y-%m-%d")
    if not start_date and not end_date:
        s, e = _default_dates(days)
        return s, e
    if not start_date:
        s, _ = _default_dates(days)
        return s, end_date or today_str
    if not end_date:
        return start_date, today_str
    return start_date, end_date


def _normalize_image_url(value: str) -> str:
    value = str(value or "").strip()
    if value.startswith("//"):
        return f"https:{value}"
    return value


def _style_image_keys(style: str) -> set[str]:
    key = str(style or "").strip().upper()
    if not key:
        return set()
    keys = {key}
    if key.startswith("DD") and len(key) > 2:
        keys.add(key[2:])
    elif key.isdigit():
        keys.add(f"DD{key}")
    return keys


def _attach_style_images(items: list[dict], style_key: str = "style", product_id_key: str = "product_id") -> None:
    import os
    import sqlite3
    from config import settings

    if not items:
        return

    item_keys = {
        str(x.get(style_key) or "").strip().upper(): _style_image_keys(str(x.get(style_key) or ""))
        for x in items
        if x.get(style_key)
    }
    styles = {key for keys in item_keys.values() for key in keys}
    product_ids = {
        str(x.get(product_id_key) or "").strip()
        for x in items
        if x.get(product_id_key)
    }
    if not styles and not product_ids:
        return

    img_map: dict[str, str] = {}
    product_img_map: dict[str, str] = {}

    data_db_path = getattr(settings, "DATA_DB_PATH", "")
    if data_db_path and os.path.exists(data_db_path):
        try:
            with sqlite3.connect(data_db_path, timeout=5.0) as conn:
                conn.row_factory = sqlite3.Row
                conn.execute("PRAGMA busy_timeout=5000")

                # 1. Fast targeted lookup from dashboard table by style
                if styles:
                    s_list = list(styles)
                    placeholders = ",".join("?" for _ in s_list)
                    dash_rows = conn.execute(
                        f"SELECT style, image_url FROM dashboard WHERE style IN ({placeholders}) AND image_url IS NOT NULL AND image_url != ''",
                        s_list,
                    ).fetchall()
                    for r in dash_rows:
                        st = str(r["style"] or "").strip().upper()
                        if st and r["image_url"]:
                            img_map[st] = _normalize_image_url(r["image_url"])

                # 2. Targeted lookup from products table for product_ids or unmapped styles
                conds = []
                params = []
                if product_ids:
                    p_list = list(product_ids)
                    placeholders = ",".join("?" for _ in p_list)
                    conds.append(f"product_id IN ({placeholders})")
                    params.extend(p_list)

                unmapped_styles = [s for s in styles if s not in img_map]
                if unmapped_styles:
                    placeholders = ",".join("?" for _ in unmapped_styles)
                    conds.append(f"UPPER(sku) IN ({placeholders})")
                    params.extend(unmapped_styles)

                if conds:
                    where_sql = " OR ".join(conds)
                    prod_rows = conn.execute(
                        f"SELECT product_id, sku, image_url FROM products WHERE image_url IS NOT NULL AND image_url != '' AND ({where_sql})",
                        params,
                    ).fetchall()
                    for r in prod_rows:
                        normalized_url = _normalize_image_url(r["image_url"])
                        pid_str = str(r["product_id"] or "").strip()
                        if pid_str and pid_str in product_ids:
                            product_img_map[pid_str] = normalized_url
                        sku_str = str(r["sku"] or "").strip().upper()
                        if sku_str:
                            img_map[sku_str] = normalized_url

        except Exception as e:
            logger.warning("[Returns] Fast image attach lookup failed: %s", e)

    for item in items:
        product_id = str(item.get(product_id_key) or "").strip()
        if product_id and product_id in product_img_map:
            item["image_src"] = product_img_map[product_id]
            continue

        s = str(item.get(style_key) or "").strip().upper()
        item["image_src"] = next(
            (img_map[key] for key in item_keys.get(s, set()) if key in img_map),
            "",
        )



# DB-backed Redo return loader.
async def _fetch_items(start_date: str, end_date: str) -> list[dict]:
    """Load Redo return items from app.db. Manual sync keeps this table fresh."""
    try:
        return await asyncio.to_thread(load_redo_return_items, start_date, end_date)
    except Exception as exc:
        logger.exception("[Returns] Failed to load Redo returns from DB: %s", exc)
        raise HTTPException(status_code=500, detail=f"Redo DB error: {exc}")

# ── Endpoint 1 — Top Styles ───────────────────────────────────────────────────
@router.get("/manual-sheet")
def get_manual_returns_sheet(
    refresh: bool = Query(False),
    user: dict = Depends(require_section('returns', need_sub_view='can_sub_view_returns_manual_returns')),
):
    """Fetch headers and rows from the configured Manual Returns Google Sheet tab."""
    if refresh:
        _enforce_returns_feature(user, "can_feature_returns_manual_refresh", legacy="can_sub_view_returns_manual_returns", allow_products=False)
    spreadsheet_id, gid = _parse_manual_returns_sheet_url()
    sheet_name = _manual_returns_sheet_name(spreadsheet_id, gid)

    try:
        raw_data = read_sheet(spreadsheet_id, f"'{sheet_name}'!A1:ZZ")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to read Manual Returns Google Sheet: {e}")

    if not raw_data:
        return {
            "spreadsheet_id": spreadsheet_id,
            "sheet_name": sheet_name,
            "headers": [],
            "columns": [],
            "rows": [],
        }

    try:
        columns = _manual_returns_visible_columns(spreadsheet_id, gid, raw_data)
    except Exception as e:
        logger.warning("[ManualReturns] Failed to read visible column metadata: %s", e)
        columns = _manual_returns_columns(raw_data[0], raw_data)
    headers = [col["name"] for col in columns]
    rows = []
    for i, row in enumerate(raw_data[1:]):
        sheet_row = i + 2
        row_dict = {"sheet_row": sheet_row}
        for col in columns:
            h = col["name"]
            col_idx = col["col_index"]
            value = str(row[col_idx]).strip() if col_idx < len(row) else ""
            row_dict[h] = value
            row_dict[f"__col_{col_idx}"] = value
        rows.append(row_dict)

    return {
        "spreadsheet_id": spreadsheet_id,
        "sheet_name": sheet_name,
        "headers": headers,
        "columns": columns,
        "rows": rows,
    }


@router.put("/manual-sheet/cell")
def update_manual_returns_sheet_cell(
    data: ManualSheetCellUpdate,
    user: dict = Depends(_require_returns_feature("can_feature_returns_manual_edit", need_edit=True, legacy="can_sub_view_returns_manual_returns", allow_products=False)),
):
    if data.sheet_row < 2:
        raise HTTPException(status_code=400, detail="Cannot edit header row")

    spreadsheet_id, gid = _parse_manual_returns_sheet_url()
    sheet_name = _manual_returns_sheet_name(spreadsheet_id, gid)
    cell_range = f"'{sheet_name}'!{_col_letter(data.col_index)}{data.sheet_row}"

    try:
        write_sheet(spreadsheet_id, cell_range, [[str(data.value)]])
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to write Manual Returns cell: {e}")

    return {"ok": True, "cell": cell_range, "value": data.value}


@router.post("/manual-sheet/row")
def add_manual_returns_sheet_row(
    data: ManualSheetRowAdd,
    user: dict = Depends(_require_returns_feature("can_feature_returns_manual_edit", need_edit=True, legacy="can_sub_view_returns_manual_returns", allow_products=False)),
):
    spreadsheet_id, gid = _parse_manual_returns_sheet_url()
    sheet_name = _manual_returns_sheet_name(spreadsheet_id, gid)

    try:
        raw_data = read_sheet(spreadsheet_id, f"'{sheet_name}'!A1:ZZ")
        try:
            columns = _manual_returns_visible_columns(spreadsheet_id, gid, raw_data)
        except Exception as e:
            logger.warning("[ManualReturns] Failed to read visible column metadata for append: %s", e)
            columns = _manual_returns_columns(raw_data[0] if raw_data else [], raw_data)
        if columns and len(data.values) == len(columns):
            expanded = [""] * (max(col["col_index"] for col in columns) + 1)
            for idx, value in enumerate(data.values):
                expanded[columns[idx]["col_index"]] = value
            values = expanded
        else:
            values = data.values
        append_sheet_rows(spreadsheet_id, f"'{sheet_name}'!A:ZZ", [values])
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to append Manual Returns row: {e}")

    return {"ok": True}


@router.post("/manual-sheet/column")
def add_manual_returns_sheet_column(
    data: ManualSheetColumnAdd,
    user: dict = Depends(_require_returns_feature("can_feature_returns_manual_edit", need_edit=True, legacy="can_sub_view_returns_manual_returns", allow_products=False)),
):
    name = data.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Column name cannot be empty")

    spreadsheet_id, gid = _parse_manual_returns_sheet_url()
    sheet_name = _manual_returns_sheet_name(spreadsheet_id, gid)

    try:
        raw_data = read_sheet(spreadsheet_id, f"'{sheet_name}'!A1:ZZ")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to read Manual Returns headers: {e}")

    # Hidden fields and unnamed trailing data still belong to the source sheet.
    col_index = max((len(row) for row in raw_data), default=0)
    cell_range = f"'{sheet_name}'!{_col_letter(col_index)}1"

    try:
        write_sheet(spreadsheet_id, cell_range, [[name]])
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to add Manual Returns column: {e}")

    return {"ok": True, "column": name, "cell": cell_range}


@router.delete("/manual-sheet/row/{sheet_row}")
def delete_manual_returns_sheet_row(
    sheet_row: int,
    user: dict = Depends(_require_returns_feature("can_feature_returns_manual_edit", need_edit=True, legacy="can_sub_view_returns_manual_returns", allow_products=False)),
):
    if sheet_row < 2:
        raise HTTPException(status_code=400, detail="Cannot delete header row")

    spreadsheet_id, gid = _parse_manual_returns_sheet_url()
    try:
        batch_update(spreadsheet_id, [{
            "deleteDimension": {
                "range": {
                    "sheetId": gid,
                    "dimension": "ROWS",
                    "startIndex": sheet_row - 1,
                    "endIndex": sheet_row,
                }
            }
        }])
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to delete Manual Returns row: {e}")

    return {"ok": True}


@router.delete("/manual-sheet/column/{col_index}")
def delete_manual_returns_sheet_column(
    col_index: int,
    user: dict = Depends(_require_returns_feature("can_feature_returns_manual_edit", need_edit=True, legacy="can_sub_view_returns_manual_returns", allow_products=False)),
):
    if col_index < 0:
        raise HTTPException(status_code=400, detail="Invalid column index")

    spreadsheet_id, gid = _parse_manual_returns_sheet_url()
    try:
        batch_update(spreadsheet_id, [{
            "deleteDimension": {
                "range": {
                    "sheetId": gid,
                    "dimension": "COLUMNS",
                    "startIndex": col_index,
                    "endIndex": col_index + 1,
                }
            }
        }])
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to delete Manual Returns column: {e}")

    return {"ok": True}


@router.put("/manual-sheet/column")
def update_manual_returns_sheet_column(
    data: ManualSheetColumnUpdate,
    user: dict = Depends(_require_returns_feature("can_feature_returns_manual_edit", need_edit=True, legacy="can_sub_view_returns_manual_returns", allow_products=False)),
):
    name = data.name.strip()

    spreadsheet_id, gid = _parse_manual_returns_sheet_url()
    sheet_name = _manual_returns_sheet_name(spreadsheet_id, gid)
    cell_range = f"'{sheet_name}'!{_col_letter(data.col_index)}1"

    try:
        write_sheet(spreadsheet_id, cell_range, [[name]])
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to update Manual Returns column: {e}")

    return {"ok": True}


def _align_returns_by_style_with_data_db(by_style: list[dict], days: int = 30) -> list[dict]:
    """Align style return counts with data.db dashboard table metrics so Products & Returns match 100%."""
    import os
    import sqlite3
    from config import settings

    data_db_path = getattr(settings, "DATA_DB_PATH", "")
    if not data_db_path or not os.path.exists(data_db_path):
        return by_style

    col = "units_returned_30d" if days <= 30 else ("units_returned_60d" if days <= 60 else "units_returned_90d")
    dash_map: dict[str, int] = {}
    try:
        with sqlite3.connect(data_db_path, timeout=5.0) as conn:
            conn.row_factory = sqlite3.Row
            rows = conn.execute(
                f"SELECT style, MAX({col}) as cnt FROM dashboard WHERE {col} > 0 GROUP BY LOWER(TRIM(style))"
            ).fetchall()
            dash_map = {str(r["style"]).strip().upper(): int(r["cnt"]) for r in rows if r["style"]}
    except Exception as exc:
        logger.warning("[Returns] Failed to query data.db dashboard returns: %s", exc)
        return by_style

    existing_styles = {str(x.get("style") or "").strip().upper() for x in by_style}

    for item in by_style:
        st = str(item.get("style") or "").strip().upper()
        if st in dash_map:
            item["count"] = max(item.get("count", 0), dash_map[st])

    # Add missing styles from data.db
    for st, cnt in dash_map.items():
        if st not in existing_styles:
            by_style.append({
                "style": st,
                "count": cnt,
                "last_return_date": "",
                "details": [],
                "pct": None,
                "units_sold": 0,
            })

    by_style.sort(key=lambda x: x.get("count", 0), reverse=True)
    return by_style


@router.get("/top-styles")
async def returns_top_styles(
    start_date: Optional[str] = Query(None, description="YYYY-MM-DD"),
    end_date:   Optional[str] = Query(None, description="YYYY-MM-DD"),
    limit:      int            = Query(20, ge=1, le=5000),
    days:       Optional[int]  = Query(None, ge=1, le=365),
    user: dict = Depends(_require_returns_feature("can_feature_returns_returns")),
):
    """
    Returns the top *limit* styles ordered by return count with style return rate (Style Returns / Style Units Sold * 100).
    """
    calc_days = days
    s, e = _resolve_dates(start_date, end_date, days=calc_days or 30)
    items = await _fetch_items(s, e)
    if not calc_days and s and e:
        try:
            d1 = datetime.strptime(s, "%Y-%m-%d")
            d2 = datetime.strptime(e, "%Y-%m-%d")
            calc_days = max(1, (d2 - d1).days + 1)
        except Exception:
            calc_days = 30
    elif not calc_days:
        calc_days = 30

    # Use a higher internal limit so styles that rank just outside the user limit
    # are still computed with pct by get_top_styles before alignment runs.
    # Alignment can then reorder but won't add pct-less entries for these styles.
    top = get_top_styles(items, limit=max(limit * 3, 60), days=calc_days)
    top = _align_returns_by_style_with_data_db(top, days=calc_days)

    # Fill in pct for any style still missing it (e.g. added purely from data.db)
    total_returns = sum(t.get("count", 0) for t in top) or 1
    for t in top:
        if t.get("pct") is None:
            cnt = t.get("count", 0)
            units_sold = t.get("units_sold", 0)
            if units_sold and units_sold > 0:
                t["pct"] = round(min(100.0, (cnt / units_sold) * 100), 1)
            elif cnt > 0:
                t["pct"] = round((cnt / total_returns) * 100, 1)
            else:
                t["pct"] = 0.0

    top = top[:limit]
    await asyncio.to_thread(_attach_style_images, top)
    return {
        "start_date":  s,
        "end_date":    e,
        "days":        calc_days,
        "total_items": len(items),
        "styles":      top,
    }


# ── Endpoint 2 — Top Reasons ──────────────────────────────────────────────────
@router.get("/top-reasons")
async def returns_top_reasons(
    start_date: Optional[str] = Query(None, description="YYYY-MM-DD"),
    end_date:   Optional[str] = Query(None, description="YYYY-MM-DD"),
    limit:      int            = Query(20, ge=1, le=50),
    user: dict = Depends(_require_returns_feature("can_feature_returns_returns")),
):
    """
    Returns the top *limit* return reasons sorted by frequency.
    """
    s, e = _resolve_dates(start_date, end_date)
    items = await _fetch_items(s, e)

    reasons = get_top_reasons(items, limit=limit)
    return {
        "start_date":  s,
        "end_date":    e,
        "total_items": len(items),
        "reasons":     reasons,
    }


# ── Endpoint 3 — Returns by Style ─────────────────────────────────────────────
@router.get("/by-style")
async def returns_by_style(
    start_date: Optional[str] = Query(None, description="YYYY-MM-DD"),
    end_date:   Optional[str] = Query(None, description="YYYY-MM-DD"),
    user: dict = Depends(_require_returns_feature("can_feature_returns_returns", products_feature="can_feature_products_return_details")),
):
    """
    Returns all returns grouped by style with full drill-down detail
    (date, SKU, size, reason, status per individual return).
    """
    s, e = _resolve_dates(start_date, end_date)
    items = await _fetch_items(s, e)

    by_style = get_returns_by_style(items)
    calc_days = 30
    if s and e:
        try:
            d1 = datetime.strptime(s, "%Y-%m-%d")
            d2 = datetime.strptime(e, "%Y-%m-%d")
            calc_days = max(1, (d2 - d1).days + 1)
        except Exception:
            calc_days = 30
    by_style = _align_returns_by_style_with_data_db(by_style, days=calc_days)
    await asyncio.to_thread(_attach_style_images, by_style)
    if not _can_read_return_details(user):
        for group in by_style:
            group["details"] = []


    total_orders = len(set(x["order_number"] for x in items if x.get("order_number")))
    return_rate_returned_orders = await asyncio.to_thread(
        count_redo_returned_orders_by_return_date,
        s,
        e,
    )
    sold_orders = 0
    return_rate = None
    try:
        sold_orders = await asyncio.to_thread(get_shopify_sold_order_count, s, e, "tdo")
        if sold_orders > 0:
            return_rate = round((return_rate_returned_orders / sold_orders) * 100, 2)
    except Exception as exc:
        logger.warning("[Returns] Failed to calculate Shopify-backed return rate: %s", exc)

    return {
        "start_date":                  s,
        "end_date":                    e,
        "total_items":                 len(items),
        "total_orders":                total_orders,
        "sold_orders":                 sold_orders,
        "return_rate_returned_orders": return_rate_returned_orders,
        "return_rate":                 return_rate,
        "by_style":                    by_style,
    }


# ── Endpoint 4 — Connection Diagnostics ───────────────────────────────────────
@router.post("/sync")
async def returns_sync(
    background_tasks: BackgroundTasks,
    force_full: bool = Query(False, description="Fetch full 90-day window instead of only new/updated data"),
    days: int = Query(90, ge=1, le=365, description="Selected dashboard range length"),
    start_date: Optional[str] = Query(None, description="Selected dashboard start date"),
    end_date: Optional[str] = Query(None, description="Selected dashboard end date"),
    user: dict = Depends(_require_returns_feature("can_feature_returns_sync", need_edit=True)),
):
    """
    Sync Redo data into app.db.

    First sync fetches 90 days. Later syncs fetch from the last sync timestamp.
    """
    try:
        status = await asyncio.to_thread(redo_sync_status)
        reason_status = await asyncio.to_thread(get_reason_sync_status)
        combined_status = {**status, "reason_sync": reason_status}
        combined_status["is_syncing"] = bool(status.get("is_syncing") or reason_status.get("is_syncing"))
        if combined_status["is_syncing"]:
            return {"queued": False, "message": "Redo sync is already running", "status": combined_status}
        background_tasks.add_task(
            run_redo_sync_job,
            days,
            force_full,
            start_date,
            end_date,
        )
        return {
            "queued": True,
            "message": "Redo orders and return-reason sync started",
            "force_full": force_full,
            "days": days,
            "start_date": start_date,
            "end_date": end_date,
            "status": combined_status,
        }
    except ValueError as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    except Exception as exc:
        logger.exception("[Returns] Redo sync failed: %s", exc)
        raise HTTPException(status_code=502, detail=f"Redo sync error: {exc}")


@router.get("/sync-status")
async def returns_sync_status(
    user: dict = Depends(_require_returns_metadata),
):
    """Return Redo DB sync status."""
    try:
        status = await asyncio.to_thread(redo_sync_status)
        reason_status = await asyncio.to_thread(get_reason_sync_status)
        status["reason_sync"] = reason_status
        status["is_syncing"] = bool(status.get("is_syncing") or reason_status.get("is_syncing"))
        if reason_status.get("error") and not status.get("sync_error"):
            status["sync_error"] = reason_status.get("error")
        return status
    except Exception as exc:
        logger.exception("[Returns] Failed to read Redo sync status: %s", exc)
        raise HTTPException(status_code=500, detail=f"Redo sync status error: {exc}")


@router.get("/connection")
async def returns_connection_info(
    user: dict = Depends(_require_returns_feature("can_feature_returns_connection_sheet", "can_feature_returns_connections")),
):
    """
    Returns diagnostic details about the Redo Returns API connection.
    """
    from config import settings
    is_configured = bool(settings.REDO_API and settings.REDO_STORE_ID)
    return {
        "status": "connected" if is_configured else "not_configured",
        "api_name": "Redo Returns API",
        "base_url": settings.REDO_BASE_URL,
        "store_id": settings.REDO_STORE_ID,
        "token_configured": bool(settings.REDO_API),
    }


# ── Endpoint 6 — Sync Return Reasons (separate pipeline) ────────────────────
@router.post("/sync-reasons")
async def returns_sync_reasons(
    background_tasks: BackgroundTasks,
    days: int = Query(90, ge=1, le=365, description="Lookback window in days"),
    start_date: Optional[str] = Query(None, description="Override start date (YYYY-MM-DD)"),
    user: dict = Depends(_require_returns_feature("can_feature_returns_sync", need_edit=True)),
):
    """
    Trigger a background sync of return-reason data from the Redo API.

    This reads the 'returns' key from the same /stores/{storeId}/returns
    endpoint (separate from the 'orders' key used by the main sync).  Each
    return record carries per-item 'reason' fields (e.g. 'Item Was Too Small')
    that the 'orders' key does not include.

    The sync:
    1. Fetches all paginated return records for the given window.
    2. Upserts them into the new redo_return_reasons table.
    3. Backfills the reason column in redo_return_items (matched by SKU)
       wherever the current value is NULL / empty / 'Not specified'.

    It does NOT alter redo_return_orders, redo_return_ranges, or any sync
    state used by the main /sync endpoint.
    """
    try:
        status = await asyncio.to_thread(get_reason_sync_status)
        if status.get("is_syncing"):
            return {
                "queued": False,
                "message": "Reason sync is already running",
                "status": status,
            }
        background_tasks.add_task(sync_redo_reason_data, days, start_date)
        return {
            "queued": True,
            "message": "Return-reason sync started in background",
            "days": days,
            "start_date": start_date,
            "status": status,
        }
    except ValueError as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    except Exception as exc:
        logger.exception("[Returns] Reason sync trigger failed: %s", exc)
        raise HTTPException(status_code=502, detail=f"Reason sync error: {exc}")


# ── Endpoint 7 — Reason Sync Status ─────────────────────────────────────
@router.get("/reason-sync-status")
async def returns_reason_sync_status(
    user: dict = Depends(_require_returns_metadata),
):
    """
    Return the current status of the return-reason sync pipeline.

    Includes:
    - is_syncing: whether a sync is currently in progress
    - started_at / finished_at: timestamps of last sync run
    - error: last error message (empty string if none)
    - total_reason_rows: rows in redo_return_reasons
    - unique_skus: distinct SKUs with reason data
    - with_reason: rows where reason != 'Not specified'
    - items_backfilled: count of redo_return_items rows with real reason text
    - last_result: full summary dict from the last completed sync
    """
    try:
        return await asyncio.to_thread(get_reason_sync_status)
    except Exception as exc:
        logger.exception("[Returns] Reason sync status failed: %s", exc)
        raise HTTPException(status_code=500, detail=f"Reason sync status error: {exc}")


@router.get("/raw-data")
async def returns_raw_data(
    start_date: Optional[str] = Query(None, description="YYYY-MM-DD"),
    end_date:   Optional[str] = Query(None, description="YYYY-MM-DD"),
    days:       int            = Query(30, ge=1, le=365),
    live:       bool           = Query(False),
    user: dict = Depends(require_section('returns', need_sub_view='can_sub_view_returns_returns_redo')),
):
    """
    Get raw returns data for a specific date range, optionally trigger a live sync first.
    """
    s, e = _resolve_dates(start_date, end_date)
    if live:
        _enforce_returns_feature(user, "can_feature_returns_sync", need_edit=True)
        try:
            await asyncio.to_thread(sync_redo_returns, days, False, s, e)
            await asyncio.to_thread(sync_redo_reason_data, days, s)
        except Exception as exc:
            logger.warning("[Returns] Live sync during raw-data failed: %s", exc)


    items = await _fetch_items(s, e)
    await asyncio.to_thread(_attach_style_images, items)
    
    # Calculate simple summary KPIs for the response
    total_items = len(items)
    total_orders = len(set(x["order_number"] for x in items if x.get("order_number")))
    
    total_amount = 0.0
    for item in items:
        try:
            qty = float(item.get("quantity") or 1)
            price = float(item.get("price") or 0.0)
            total_amount += qty * price
        except (ValueError, TypeError):
            pass
            
    reason_counts: dict[str, int] = {}
    for item in items:
        reason = item.get("reason") or "Not specified"
        reason_counts[reason] = reason_counts.get(reason, 0) + 1
        
    top_reason = "—"
    if reason_counts:
        top_reason = max(reason_counts, key=reason_counts.get)

    return {
        "start_date": s,
        "end_date": e,
        "days": days,
        "total_items": total_items,
        "total_orders": total_orders,
        "total_amount": round(total_amount, 2),
        "top_reason": top_reason,
        "items": items,
    }
