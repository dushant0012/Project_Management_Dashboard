"""Authenticated, read-only inventory reference APIs and scoped local checks."""
from contextlib import contextmanager
from datetime import date
import json
import logging
import threading
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, field_validator

import authz
from auth import check_section_access, require_section
from database import get_db, resolve_user_names
from routes.work_orders import _assignable_work_order_users, _enforce_work_order, _validate_work_order_assignees, _work_order_access
from services import inventory_history as history

router = APIRouter(prefix="/api/inventory-history", tags=["Inventory history"])
log = logging.getLogger(__name__)
read_access = require_section("products")
edit_access = require_section("products", need_edit=True)
_queued_refresh = threading.Lock()


class ConnectionHealth(BaseModel):
    status: Literal["connected", "stale", "not_connected"]
    last_attempt_at: str | None = None
    last_success_at: str | None = None
    error: str | None = None


class Source(ConnectionHealth):
    counts: dict[str, int]
    sheet_url: str
    refresh_interval_seconds: int
    can_refresh: bool = False
    refresh_in_progress: bool = False
    queued: bool = False
    message: str | None = None
    shopify: ConnectionHealth | None = None


class Entry(BaseModel):
    id: str
    group_id: str
    source_row: int
    style: str
    sku: str
    recorded_date: str | None
    recorded_date_raw: str
    operation: str
    before: int | float | None
    after: int | float | None
    reported_diff: int | float | None
    calculated_diff: int | float | None
    mismatch: bool
    raw_before: str
    raw_after: str
    raw_reported_diff: str
    requested_by: str
    reason: str
    source: str
    source_url: str | None
    store_location_raw: str
    exact_applied_raw: str
    exact_applied_at: str | None
    result: str
    verified_quantity_raw: str
    batch_id: str
    scope_known: bool
    issues: list[str]
    raw_cells: list[str]


class ProductIdentityVariant(BaseModel):
    sku: str
    variant_id: str


class ProductIdentity(BaseModel):
    store: str
    vendor: str | None
    product_id: str
    variants: list[ProductIdentityVariant]


class Check(BaseModel):
    id: int
    style: str
    group_id: str | None
    event_ids: list[str]
    skus: list[str]
    destination: str
    destination_label: str
    description: str
    note: str
    status: str
    assignee_id: int | None
    assignee_name: str
    created_by_name: str
    updated_by_name: str
    created_at: str
    updated_at: str
    origin_url: str | None
    can_edit: bool
    can_complete: bool
    can_assign: bool
    source_snapshot: list[Entry]
    product_identity: ProductIdentity | None = None


class Group(BaseModel):
    id: str
    style: str
    recorded_date: str | None
    recorded_date_raw: str
    source: str
    source_url: str | None
    requested_by: list[str]
    reasons: list[str]
    operations: list[str]
    store_locations: list[str] = Field(default_factory=list)
    results: list[str] = Field(default_factory=list)
    batch_ids: list[str] = Field(default_factory=list)
    variant_count: int
    log_entry_count: int
    skus: list[str]
    net_diff: int | float | None
    net_unknown_reason: str | None
    mismatch_count: int
    issues: list[str]
    checks: list[Check] = Field(default_factory=list)


class Summary(BaseModel):
    styles: int
    log_entries: int
    latest_recorded_date: str | None


class GroupPage(BaseModel):
    items: list[Group]
    total: int
    page: int
    page_size: int
    summary: Summary
    source: Source
    can_create_checks: bool


class VariantPage(BaseModel):
    items: list[Entry]
    total: int
    page: int
    page_size: int


class ProductOption(BaseModel):
    name: str
    values: list[str]


class VariantOption(BaseModel):
    name: str
    value: str


class ProductVariant(BaseModel):
    sku: str
    variant_id: str
    options: list[VariantOption]
    current_quantity: int | float | None
    location: str
    fetched_at: str | None


class ProductLinks(BaseModel):
    admin: str | None
    storefront: str | None
    dashboard: str | None


class Product(BaseModel):
    store: str
    product_id: str
    title: str
    vendor: str | None
    image_url: str | None
    options: list[ProductOption]
    variants: list[ProductVariant]
    links: ProductLinks
    fetched_at: str | None
    metadata_status: Literal["verified", "cached"]
    message: str | None = None


class ProductResponse(BaseModel):
    style: str
    status: Literal["matched", "unmatched", "ambiguous", "unavailable"]
    message: str
    product: Product | None
    matched_skus: list[str]
    unmatched_skus: list[str]


class Workspace(BaseModel):
    style: str
    selected_group: Group | None
    latest_groups: list[Group]
    recent_entries: list[Entry]
    variant_skus: list[str]
    log_entry_count: int
    product: ProductResponse
    checks: list[Check]
    source: Source
    can_create_checks: bool


class CheckPage(BaseModel):
    items: list[Check]
    total: int
    page: int
    page_size: int
    can_create_checks: bool


class Assignee(BaseModel):
    id: int
    name: str


class Destination(BaseModel):
    key: str
    label: str


class Assignees(BaseModel):
    items: list[Assignee]
    destinations: list[Destination]
    can_create_checks: bool
    can_assign_checks: bool


class CreateCheck(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    request_id: UUID
    style: str = Field(min_length=1, max_length=200)
    group_id: str | None = Field(default=None, max_length=64)
    event_ids: list[str] = Field(default_factory=list, max_length=1000)
    skus: list[str] = Field(default_factory=list, max_length=1000)
    destination: Literal["inventory_check", "listings", "out_of_stock"]
    assignee_id: int = Field(gt=0)
    description: str = Field(min_length=1, max_length=5000)
    note: str = Field(default="", max_length=10000)
    origin_url: str | None = Field(default=None, max_length=2000)

    @field_validator("origin_url")
    @classmethod
    def valid_origin(cls, value):
        return history.safe_origin_url(value)


class UpdateCheck(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    assignee_id: int | None = Field(default=None, gt=0)
    description: str | None = Field(default=None, min_length=1, max_length=5000)
    note: str | None = Field(default=None, max_length=10000)
    destination: Literal["inventory_check", "listings", "out_of_stock"] | None = None
    status: Literal["open", "in_progress", "completed"] | None = None


@contextmanager
def _connection(*, write=False):
    try:
        with get_db(write=write) as conn:
            yield conn
    except HTTPException:
        raise
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from None
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    except Exception as exc:
        log.warning("Inventory history request failed (%s)", type(exc).__name__)
        raise HTTPException(status_code=503, detail="Inventory history is temporarily unavailable. Please try again.") from None


def _editable(authorizer) -> bool:
    cached = getattr(authorizer,"_inventory_history_products_edit",None)
    if cached is None:
        cached = check_section_access(authorizer.user,"products",need_edit=True)
        authorizer._inventory_history_products_edit = cached
    return cached


def _can_create(authorizer) -> bool:
    return (_editable(authorizer)
            and _work_order_access(authorizer,authz.WORK_ORDER_CREATE).allowed
            and _work_order_access(authorizer,authz.WORK_ORDER_ASSIGN).allowed)


def _source(conn,user) -> dict:
    from services.inventory_history_sources import source_details
    result = source_details(conn)
    result["can_refresh"] = check_section_access(user,"products",need_edit=True)
    result["refresh_in_progress"] = result.get("refresh_in_progress",False) or _queued_refresh.locked()
    return result


def _context(row, assignee_ids=None):
    return {"created_by":row.get("work_created_by",row.get("created_by")),"department_id":row.get("department_id"),
            "assignee_ids":assignee_ids if assignee_ids is not None else [row["assignee_id"]] if row.get("assignee_id") else []}


def _visible_checks(conn,authorizer,*,style="",status="all",group_ids=None,page=1,page_size=25):
    # Central authorization is request-cached. Load only identity/scope columns
    # for filtering, then paginate full records in SQL and resolve names in bulk.
    candidates = history.check_candidates(conn,style=style,status=status,group_ids=group_ids)
    visible = []
    assignees = {}
    for row in candidates:
        ids = [int(v) for v in (row["assignee_ids"] or "").split(",") if v]
        if _work_order_access(authorizer,authz.WORK_ORDER_VIEW,_context(row,ids)).allowed:
            visible.append(row["work_order_id"])
            assignees[row["work_order_id"]] = ids
    rows = history.check_rows(conn,visible,page=page,page_size=page_size,latest_per_group=group_ids is not None)
    names = resolve_user_names({value for row in rows for value in (row["created_by"],row["updated_by"],*assignees.get(row["work_order_id"],[])) if value})
    return [_check_response(row,authorizer,names,assignees.get(row["work_order_id"],[]),include_evidence=group_ids is None) for row in rows],len(visible)


def _check_response(row,authorizer,names,assignee_ids,*,include_evidence=True):
    context = _context(row,assignee_ids)
    editable = _editable(authorizer)
    return {"id":row["work_order_id"],"style":row["style"],"group_id":row["group_id"],
            "event_ids":json.loads(row["event_ids_json"]),"skus":json.loads(row["skus_json"]),
            "destination":row["destination"],"destination_label":history.DESTINATIONS[row["destination"]],
            "description":row["description"] or "","note":row["internal_note"],"status":row["status"],
            "assignee_id":assignee_ids[0] if assignee_ids else None,"assignee_name":", ".join(names.get(i,"Team member") for i in assignee_ids) or "Unassigned",
            "created_by_name":names.get(row["created_by"],"Team member"),"updated_by_name":names.get(row["updated_by"],"Team member"),
            "created_at":row["created_at"],"updated_at":row["updated_at"],"origin_url":row["origin_url"],
            "source_snapshot":json.loads(row["source_snapshot_json"]) if include_evidence else [],
            "product_identity":json.loads(row.get("product_identity_json") or "null"),
            "can_edit":editable and _work_order_access(authorizer,authz.WORK_ORDER_UPDATE,context).allowed,
            "can_assign":editable and _work_order_access(authorizer,authz.WORK_ORDER_UPDATE,context).allowed and _work_order_access(authorizer,authz.WORK_ORDER_ASSIGN,context).allowed,
            "can_complete":editable and _work_order_access(authorizer,authz.WORK_ORDER_UPDATE_STATUS,context).allowed and (row["status"] != "completed" or authorizer.user.get("role") == "admin")}


def _single_check(conn,check_id,authorizer):
    row = history.get_check(conn,check_id)
    ids = [r[0] for r in conn.execute("SELECT user_id FROM work_order_assignees WHERE work_order_id=? ORDER BY user_id",(check_id,))]
    _enforce_work_order(authorizer,authz.WORK_ORDER_VIEW,_context(row,ids))
    names = resolve_user_names([*ids,row["created_by"],row["updated_by"]])
    return _check_response(row,authorizer,names,ids)


@router.get("/groups",response_model=GroupPage)
def groups(search: str = Query("",max_length=200),recorded_from: date | None = None,recorded_to: date | None = None,
           page: int = Query(1,ge=1),page_size: int = Query(25,ge=1,le=100),
           user: dict = Depends(read_access),authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    if recorded_from and recorded_to and recorded_from > recorded_to:
        raise HTTPException(status_code=422,detail="The start date must be on or before the end date.")
    with _connection() as conn:
        result = history.list_groups(conn,search=search,recorded_from=recorded_from.isoformat() if recorded_from else None,
            recorded_to=recorded_to.isoformat() if recorded_to else None,page=page,page_size=page_size)
        checks,_ = _visible_checks(conn,authorizer,group_ids=[g["id"] for g in result["items"]],page_size=100)
        for group in result["items"]:
            group["checks"] = [check for check in checks if check["group_id"] == group["id"]]
        result.update(source=_source(conn,user),can_create_checks=_can_create(authorizer))
        return result


@router.get("/styles/{style}/variants",response_model=VariantPage)
def variants(style: str,sku: str = Query("",max_length=500),page: int = Query(1,ge=1),page_size: int = Query(25,ge=1,le=100),user: dict = Depends(read_access)):
    with _connection() as conn:
        return history.variant_history(conn,style,sku=sku,page=page,page_size=page_size)


@router.get("/styles/{style}/product",response_model=ProductResponse)
def product(style: str,user: dict = Depends(read_access)):
    from services.inventory_history_sources import get_products
    with _connection() as conn:
        return get_products(conn,style)


@router.get("/styles/{style}",response_model=Workspace)
def workspace(style: str,group_id: str | None = Query(None,max_length=64),user: dict = Depends(read_access),authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    from services.inventory_history_sources import get_products
    with _connection() as conn:
        result = history.style_workspace(conn,style,group_id)
        checks,_ = _visible_checks(conn,authorizer,style=style,page_size=100)
        for group in [*result["latest_groups"],result["selected_group"]]:
            if group:
                group["checks"] = [check for check in checks if check["group_id"] == group["id"]]
        result.update(product=get_products(conn,style),checks=checks,source=_source(conn,user),can_create_checks=_can_create(authorizer))
        return result


@router.get("/checks",response_model=CheckPage)
def checks(style: str = Query("",max_length=200),status: Literal["all","open","completed"] = "all",page: int = Query(1,ge=1),page_size: int = Query(25,ge=1,le=100),user: dict = Depends(read_access),authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    with _connection() as conn:
        items,total = _visible_checks(conn,authorizer,style=style,status=status,page=page,page_size=page_size)
        return {"items":items,"total":total,"page":page,"page_size":page_size,"can_create_checks":_can_create(authorizer)}


@router.get("/assignees",response_model=Assignees)
def assignees(user: dict = Depends(read_access),authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    with _connection():
        allowed = _can_create(authorizer)
        can_assign = _editable(authorizer) and _work_order_access(authorizer,authz.WORK_ORDER_ASSIGN).allowed
        items = []
        if can_assign:
            try:
                items = [{"id":row["id"],"name":row["name"]} for row in _assignable_work_order_users(authorizer)]
            except HTTPException as exc:
                if exc.status_code != 403:
                    raise
                allowed = can_assign = False
        return {"items":items,"destinations":[{"key":key,"label":label} for key,label in history.DESTINATIONS.items()],"can_create_checks":allowed,"can_assign_checks":can_assign}


@router.get("/checks/{check_id}",response_model=Check)
def check_detail(check_id: int,user: dict = Depends(read_access),authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    with _connection() as conn:
        return _single_check(conn,check_id,authorizer)


@router.post("/checks",response_model=Check,status_code=201)
def create_check(payload: CreateCheck,user: dict = Depends(edit_access),authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    context = {"created_by":user["id"],"assignee_ids":[payload.assignee_id],"department_id":None}
    _enforce_work_order(authorizer,authz.WORK_ORDER_CREATE,context)
    _enforce_work_order(authorizer,authz.WORK_ORDER_ASSIGN,context)
    _validate_work_order_assignees(authorizer,[payload.assignee_id])
    with _connection(write=True) as conn:
        from services.inventory_history_sources import get_products
        data = payload.model_dump(mode="json")
        enrichment = get_products(conn,payload.style)
        product = enrichment.get("product") if enrichment.get("status") == "matched" else None
        if product:
            data["_product_identity"] = {"store":product["store"],"vendor":product.get("vendor"),"product_id":product["product_id"],
                "variants":[{"sku":variant["sku"],"variant_id":variant["variant_id"]} for variant in product["variants"] if not payload.skus or variant["sku"] in payload.skus]}
        check_id = history.create_check(conn,data,user["id"])
        return _single_check(conn,check_id,authorizer)


@router.patch("/checks/{check_id}",response_model=Check)
def update_check(check_id: int,payload: UpdateCheck,user: dict = Depends(edit_access),authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    data = payload.model_dump(exclude_unset=True)
    if not data or any(value is None for value in data.values()):
        raise HTTPException(status_code=422,detail="Provide the check details to update.")
    with _connection(write=True) as conn:
        current = history.get_check(conn,check_id)
        ids = [r[0] for r in conn.execute("SELECT user_id FROM work_order_assignees WHERE work_order_id=?",(check_id,))]
        context = _context(current,ids)
        permission = authz.WORK_ORDER_UPDATE_STATUS if set(data) == {"status"} else authz.WORK_ORDER_UPDATE
        _enforce_work_order(authorizer,permission,context)
        if "assignee_id" in data:
            _enforce_work_order(authorizer,authz.WORK_ORDER_ASSIGN,context)
            _validate_work_order_assignees(authorizer,[data["assignee_id"]])
        if "status" in data:
            _enforce_work_order(authorizer,authz.WORK_ORDER_UPDATE_STATUS,context)
            if current["status"] == "completed" and user.get("role") != "admin":
                raise HTTPException(status_code=403,detail="Only an admin can reopen a completed check.")
            if data["status"] == "completed" and conn.execute("SELECT COUNT(*) FROM work_order_subtasks WHERE work_order_id=? AND is_required=1 AND is_completed=0",(check_id,)).fetchone()[0]:
                raise HTTPException(status_code=422,detail="Complete the required work checklist before completing this check.")
        history.update_check(conn,check_id,data,user["id"])
        return _single_check(conn,check_id,authorizer)


@router.get("/source",response_model=Source)
def source(user: dict = Depends(read_access)):
    with _connection() as conn:
        return _source(conn,user)


def _run_refresh():
    from services.inventory_history_sources import refresh_history
    try:
        refresh_history()
    except Exception as exc:
        log.warning("Inventory history refresh failed (%s)",type(exc).__name__)
    finally:
        _queued_refresh.release()


@router.post("/refresh",response_model=Source,status_code=202)
def refresh(background_tasks: BackgroundTasks,user: dict = Depends(edit_access)):
    with _connection() as conn:
        result = _source(conn,user)
    if result.get("refresh_in_progress") or not _queued_refresh.acquire(blocking=False):
        result.update(refresh_in_progress=True,queued=False,message="A refresh is already running. Saved history remains available.")
    else:
        background_tasks.add_task(_run_refresh)
        result.update(refresh_in_progress=True,queued=True,message="Refresh started. Saved history remains available.")
    return result
