"""Authenticated Inventory custom-page APIs. Source-specific permissions remain in force."""
from datetime import date, datetime, timezone
import json
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, model_validator

from auth import check_section_access, require_section
from database import get_db
from services import inventory_workspace as workspace
from services import inventory_receiving

router = APIRouter(prefix="/api/inventory-workspace", tags=["Inventory workspace"])


class Payload(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Location(Payload):
    store: str = Field(min_length=1, max_length=40)
    location_id: str = Field(min_length=1, max_length=100)
    kind: Literal["warehouse", "vendor", "unconfirmed"]


class Options(Payload):
    store: str = Field(min_length=1, max_length=40)
    product_id: str = Field(default="", max_length=100)
    size: int | None = Field(None, ge=1, le=3)
    color: int | None = Field(None, ge=1, le=3)

    @model_validator(mode="after")
    def distinct(self):
        if self.size is not None and self.size == self.color:
            raise ValueError("Size and color must use different options")
        return self


class Rules(Payload):
    primary_store: str = Field(default="", max_length=40)
    warehouse_brands: list[str] = Field(max_length=200)
    vendor_prefix: str = Field(min_length=1, max_length=20)
    locations: list[Location] = Field(max_length=100)
    option_positions: list[Options] = Field(max_length=50)
    freshness_hours: int = Field(ge=1, le=8760)


class SettingsUpdate(Payload):
    version: int = Field(ge=1)
    rules: Rules


class Mapping(Payload):
    canonical_id: str = Field(min_length=1, max_length=50)
    evidence: str = Field(min_length=1, max_length=2000)


class IssueCreate(Payload):
    item_id: str = Field(min_length=1, max_length=50)
    kind: Literal["physical_check", "mismatch", "vendor_check", "missing", "other"]
    title: str = Field(min_length=1, max_length=500)


class IssueUpdate(Payload):
    version: int = Field(ge=1)
    status: Literal["Flagged", "Assigned", "Checked", "Corrected", "Verified"]
    owner_id: int | None = Field(None, ge=1)
    next_action: str = Field(default="", max_length=2000)
    evidence: str = Field(default="", max_length=5000)
    checked_quantity: int | None = Field(None, ge=0)
    due_at: datetime | None = None


class Note(Payload):
    body: str = Field(min_length=1, max_length=5000)


class TableContent(Payload):
    table: Literal["availability", "issues", "orders", "receiving", "vendors", "report"]
    row_ids: list[str] = Field(max_length=100)


class Receipt(Payload):
    id: str | None = None
    version: int = Field(default=1, ge=1)
    item_id: str = Field(min_length=1, max_length=50)
    kind: Literal["incoming", "return"]
    reference: str = Field(min_length=1, max_length=500)
    expected: int = Field(ge=0)
    received: int = Field(ge=0)
    inspected: int = Field(ge=0)
    ready: int = Field(ge=0)
    damaged: int = Field(ge=0)
    source_key: str | None = Field(None, max_length=500)
    source_revision: str | None = Field(None, pattern=r"^[a-f0-9]{64}$")


class VendorReport(Payload):
    quantity: int = Field(ge=0)
    reference: str = Field(min_length=1, max_length=2000)
    confirmed_at: datetime
    expected_at: date | None = None

    @model_validator(mode="after")
    def confirmed_time(self):
        if self.confirmed_at.tzinfo is None or self.confirmed_at > datetime.now(timezone.utc):
            raise ValueError("Confirmation time must include timezone and cannot be in the future")
        return self


class Frequency(Payload):
    days: int | None = Field(None, ge=1, le=365)
    version: int = Field(ge=0)


class Correction(Payload):
    location_id: str = Field(min_length=1, max_length=100)
    quantity: int = Field(ge=0, le=1000000)
    evidence: str = Field(min_length=5, max_length=5000)


class ReceivingMapping(Payload):
    source_key: str = Field(min_length=1, max_length=500)
    source_revision: str = Field(pattern=r"^[a-f0-9]{64}$")
    item_id: str = Field(min_length=1, max_length=50)
    evidence: str = Field(min_length=5, max_length=2000)


class Reorder(Payload):
    minimum: int = Field(ge=0, le=1000000)
    target: int = Field(ge=0, le=1000000)
    version: int = Field(ge=0)


def _page(page_id, user, edit=False):
    if not check_section_access(user, "products", need_edit=edit):
        raise HTTPException(403, "Products access is required for Inventory")
    with get_db() as conn:
        page = conn.execute("SELECT data_source_id FROM custom_pages WHERE id=?", (page_id,)).fetchone()
        if not page:
            raise HTTPException(404, "Custom page not found")
        if page[0] != "inventory":
            raise HTTPException(400, "Choose the Inventory data source for this workspace")
        initialized = all(workspace.exists(conn, table) for table in ("inventory_workspace_settings", "inventory_workspace_stock_snapshots", "inventory_workspace_receipt_sources", "inventory_workspace_transfer_cache", "inventory_workspace_check_state", "inventory_workspace_reorder_rules"))
        if initialized:
            initialized = workspace.exists(conn, "inventory_workspace_corrections") and workspace.exists(conn, "inventory_workspace_receiving_mappings") and "due_at" in {r[1] for r in conn.execute("PRAGMA table_info(inventory_workspace_issues)")}
        if initialized:
            from services.inventory_read_cache import schema_ready
            initialized = schema_ready(conn)
    if not initialized:
        with get_db(write=True) as conn:
            workspace.ensure_schema(conn)


def view(page_id: str, user=Depends(require_section("custom_pages"))):
    _page(page_id, user)
    return user


def edit(page_id: str, user=Depends(require_section("custom_pages", need_edit=True))):
    _page(page_id, user, True)
    return user


def _validate_dates(start, end):
    if start and end and start > end:
        raise HTTPException(422, "Start date must be on or before end date")


@router.post("/{page_id}/table-content")
def table_content(page_id: str, payload: TableContent, user=Depends(view)):
    ids = list(dict.fromkeys(payload.row_ids))
    if any(not value or len(value) > 250 for value in ids):
        raise HTTPException(422, "Invalid row reference")
    if not ids:
        return {"items": {}}
    with get_db() as conn:
        placeholders = ",".join("?" for _ in ids)
        rows = conn.execute(f"SELECT row_id,content_id,value_json FROM custom_page_row_content WHERE page_id=? AND source_key=? AND row_id IN ({placeholders})",
                            (page_id, f"inventory-table:{payload.table}", *ids)).fetchall()
    values = {}
    for row in rows:
        values.setdefault(row["row_id"], {})[row["content_id"]] = json.loads(row["value_json"]).get("value", "")
    return {"items": values}


def _can_read_returns(user, edit=False):
    from routes.merchandising.returns import _require_completion_summary, _require_returns_workspace_edit
    try:
        (_require_returns_workspace_edit if edit else _require_completion_summary)(user)
        return True
    except HTTPException as exc:
        if exc.status_code != 403:
            raise
        return False


def _can_read_shipping(user):
    from routes.warehouse.shipstation_exceptions import SECTIONS
    return any(check_section_access(user, section) for section in SECTIONS)


@router.get("/{page_id}/availability")
def availability(page_id: str, q: str = Query("", max_length=200), brand: str = "", store: str = "", size: str = "", color: str = "",
                 state: Literal["", "Needs confirmation", "Warehouse reported", "Warehouse confirmed", "Warehouse unavailable", "Physical check required", "Vendor reported", "Vendor unavailable"] = "",
                 route: Literal["", "warehouse", "vendor"] = "", page: int = Query(1, ge=1), page_size: int = Query(50, ge=1, le=100),
                 refresh: bool = False, start: date | None = None, end: date | None = None,
                 sort_by: Literal['', 'available', 'on_hand', 'committed'] = '', sort_order: Literal['asc', 'desc'] = 'asc', user=Depends(view)):
    _validate_dates(start, end)
    with get_db() as conn:
        result = workspace.availability(conn, q=q, brand=brand, store=store, size=size, color=color, route=route, state=state, page=page, page_size=page_size, refresh=refresh, start=start.isoformat() if start else None, end=end.isoformat() if end else None, sort_by=sort_by, sort_order=sort_order)
        from services.inventory_sync import status as stock_sync_status
        result['stock_sync'] = stock_sync_status(conn)
    result["can_edit"] = check_section_access(user, "products", need_edit=True) and check_section_access(user, "custom_pages", need_edit=True)
    return result


@router.get("/{page_id}/summary")
def summary(page_id: str, user=Depends(view)):
    include_returns = _can_read_returns(user)
    with get_db() as conn:
        result = workspace.summary(conn)
        pending = [r for r in inventory_receiving.rows(conn, include_returns=include_returns) if r["pending"]]
        result["pending_receipts"] = len(pending)
        result["incoming_receipts"] = sum(r["kind"] == "incoming" for r in pending)
        result["return_receipts"] = sum(r["kind"] == "return" for r in pending)
        result["receiving_mapping_review"] = sum(not r["can_receive"] for r in pending)
        return result


@router.get("/{page_id}/settings")
def settings(page_id: str, user=Depends(view)):
    with get_db() as conn:
        return workspace.settings(conn)


@router.post("/{page_id}/checks/scan")
def scan_checks(page_id: str, background_tasks: BackgroundTasks, user=Depends(edit)):
    from services.inventory_operations import scan
    background_tasks.add_task(scan, user["id"])
    return {"status": "queued"}


@router.get("/{page_id}/report")
def report(page_id: str, start: date | None = None, end: date | None = None, user=Depends(view)):
    from services.inventory_operations import issue_report
    if start and end and start > end:
        raise HTTPException(422, "Start date must be before end date")
    with get_db() as conn:
        return issue_report(conn, start.isoformat() if start else None, end.isoformat() if end else None)


@router.get("/{page_id}/shared-candidates")
def shared_candidates(page_id: str, user=Depends(view)):
    from services.inventory_operations import shared_candidates as candidates
    with get_db() as conn:
        return {"items": candidates(conn)}


@router.put("/{page_id}/settings")
def settings_update(page_id: str, payload: SettingsUpdate, user=Depends(edit)):
    with get_db(write=True) as conn:
        return workspace.save_settings(conn, payload.model_dump(), user["id"])


@router.get("/{page_id}/items/{item_id}")
def detail(page_id: str, item_id: str, user=Depends(view)):
    with get_db() as conn:
        result = workspace.detail(conn, item_id)
    result["can_approve_corrections"] = user.get("role") == "admin"
    result["related_orders"] = []
    result["orders_warning"] = None
    from routes.sop_oos_workspace_routes import _access
    try:
        _access(user)
    except HTTPException as exc:
        if exc.status_code != 403:
            raise
        result["orders_warning"] = "OOS access is required to view affected orders."
        return result
    if result["sku"]:
        from services.sop_oos_workspace import list_cases
        with get_db() as conn:
            if workspace.exists(conn, "sop_oos_cases"):
                catalog, _ = workspace.catalog(conn)
                ids = {result["id"],result["canonical_id"],*(m["item_id"] for m in result["aliases"])}
                identities = {(i["store_name"].upper(),(i["sku"] or "").casefold()) for i in catalog if i["id"] in ids and i["sku"]}
                count = conn.execute("SELECT COUNT(*) FROM sop_oos_cases").fetchone()[0]
                candidates = list_cases(conn, history="open", page_size=max(1,count))
                matches = [case for case in candidates["cases"] if any(((case.get("store") or "").upper(),(line.get("sku") or "").casefold()) in identities for line in case["lines"])]
                result["related_orders"] = matches[:100]
                if len(matches) > 100:
                    result["orders_warning"] = "Showing 100 matching cases across the shared listings. Use the Orders view for the full list."
                from services.inventory_orders import enrich
                enrich(conn, result["related_orders"], shipping=_can_read_shipping(user))
    return result


@router.put("/{page_id}/items/{item_id}/mapping")
def mapping(page_id: str, item_id: str, payload: Mapping, user=Depends(edit)):
    with get_db(write=True) as conn:
        workspace.find_item(conn, item_id)
        workspace.save_mapping(conn, item_id, payload.canonical_id, payload.evidence, user["id"])
    return {"ok": True}


@router.post("/{page_id}/items/{item_id}/refresh-stock")
def refresh_stock(page_id: str, item_id: str, user=Depends(view)):
    from services.inventory_workspace_stock import refresh_stock as refresh
    return refresh(item_id)


@router.post("/{page_id}/items/{item_id}/notes")
def note(page_id: str, item_id: str, payload: Note, user=Depends(edit)):
    with get_db(write=True) as conn:
        workspace.find_item(conn, item_id)
        workspace.activity(conn, item_id, user["id"], "Note", payload.body)
    return {"ok": True}


@router.put("/{page_id}/items/{item_id}/vendor-report")
def vendor_report(page_id: str, item_id: str, payload: VendorReport, user=Depends(edit)):
    with get_db(write=True) as conn:
        workspace.find_item(conn, item_id)
        conn.execute("""INSERT INTO inventory_workspace_vendor_reports VALUES(?,?,?,?,?,?) ON CONFLICT(item_id) DO UPDATE SET
            quantity=excluded.quantity,reference=excluded.reference,confirmed_at=excluded.confirmed_at,expected_at=excluded.expected_at,actor_id=excluded.actor_id""",
                     (item_id, payload.quantity, payload.reference, payload.confirmed_at.isoformat(), payload.expected_at.isoformat() if payload.expected_at else None, user["id"]))
        workspace.activity(conn, item_id, user["id"], "Vendor confirmation", payload.model_dump_json())
    return {"ok": True}


@router.get("/{page_id}/issues")
def issues(page_id: str, q: str = "", status: str = "open", store: str = Query("", max_length=80), start: date | None = None, end: date | None = None,
           page: int = Query(1, ge=1), page_size: int = Query(50, ge=1, le=100), user=Depends(view)):
    _validate_dates(start, end)
    with get_db() as conn:
        return workspace.issues(conn, q=q, status=status, store=store, start=start.isoformat() if start else None, end=end.isoformat() if end else None, page=page, page_size=page_size)


@router.post("/{page_id}/issues")
def create_issue(page_id: str, payload: IssueCreate, user=Depends(edit)):
    with get_db(write=True) as conn:
        issue_id = workspace.create_issue(conn, payload.item_id, payload.kind, payload.title, user["id"])
    return {"id": issue_id}


@router.put("/{page_id}/issues/{issue_id}")
def update_issue(page_id: str, issue_id: str, payload: IssueUpdate, user=Depends(edit)):
    with get_db(write=True) as conn:
        workspace.update_issue(conn, issue_id, payload.model_dump(mode="json"), user["id"])
    return {"ok": True}


@router.get("/{page_id}/assignees")
def assignees(page_id: str, user=Depends(view)):
    from services.sop_oos_workspace import assignees as list_assignees
    return list_assignees()


@router.get("/{page_id}/receiving")
def receiving(page_id: str, q: str = Query("", max_length=200), status: Literal["pending", "all", "completed"] = "pending",
              kind: Literal["", "incoming", "return"] = "", store: str = "", item_id: str = "",
              mapping: Literal["all", "matched", "unmatched"] = "all", start: date | None = None, end: date | None = None,
              page: int = Query(1, ge=1), page_size: int = Query(50, ge=1, le=100), user=Depends(view)):
    _validate_dates(start, end)
    include_returns = _can_read_returns(user)
    with get_db() as conn:
        result = inventory_receiving.listing(conn, include_returns=include_returns, q=q, status=status, kind=kind, store=store,
                                             item_id=item_id, mapping=mapping, page=page, page_size=page_size, start=start.isoformat() if start else None, end=end.isoformat() if end else None)
    result["can_edit"] = check_section_access(user, "products", need_edit=True) and check_section_access(user, "custom_pages", need_edit=True)
    result["can_edit_returns"] = include_returns and _can_read_returns(user, edit=True)
    return result


@router.post("/{page_id}/receiving/sync")
def sync_receiving(page_id: str, user=Depends(view)):
    return inventory_receiving.sync_transfers()


@router.put("/{page_id}/receiving/mapping")
def receiving_mapping(page_id: str, payload: ReceivingMapping, user=Depends(edit)):
    with get_db(write=True) as conn:
        inventory_receiving.map_source(conn,payload.model_dump(),user["id"],include_returns=_can_read_returns(user))
    return {"status": "saved"}


@router.get("/{page_id}/identity-search")
def identity_search(page_id: str, store: str, q: str = Query(min_length=2, max_length=200), user=Depends(view)):
    with get_db() as conn:
        items, _ = workspace.catalog(conn)
        result = [i for i in items if i["store_name"].upper() == store.upper() and q.casefold() in f"{i['sku']} {i['style']} {i['variant_id']}".casefold()]
        rules = workspace.settings(conn)["rules"]
        return {"items": [{"id": i["id"], "sku": i["sku"], "style": i["style"], "variant_id": i["variant_id"], **workspace.dimensions(i,rules)} for i in result[:50]], "total": len(result)}


@router.post("/{page_id}/receiving")
def receive(page_id: str, payload: Receipt, user=Depends(edit)):
    include_returns = _can_read_returns(user)
    with get_db(write=True) as conn:
        return {"id": inventory_receiving.save(conn, payload.model_dump(), user["id"], include_returns=include_returns)}


def _vendor_import_warning(error: str) -> str:
    message = str(error)
    if "shopify connection needs to be reconnected" in message.casefold():
        return "Viktor Shopify connection expired. Reconnect Shopify in Viktor Integrations, then retry Import vendor sources."
    return message


@router.get("/{page_id}/vendors")
def vendors(page_id: str, user=Depends(view)):
    from config import settings as config
    with get_db() as conn:
        latest = conn.execute("SELECT id,status,error,completed_at,stages_json FROM vendor_coverage_pipeline_runs ORDER BY id DESC LIMIT 1").fetchone() if workspace.exists(conn, "vendor_coverage_pipeline_runs") else None
        warnings = []
        if not config.VENDOR_COVERAGE_INBOXES:
            warnings.append("Vendor source inbox is not configured. Connect the vendor inbox before importing files.")
        if latest and latest["error"]:
            message = _vendor_import_warning(latest["error"])
            warnings.append(message if message != latest["error"] else "Latest vendor import: " + message)
        if latest:
            for stage in json.loads(latest["stages_json"]):
                errors = (stage.get("details") or {}).get("errors") or []
                if errors:
                    message = _vendor_import_warning(errors[0])
                    if message not in warnings:
                        warnings.append(message)
        return {"items": workspace.vendor_health(conn), "warnings": warnings, "pipeline": {k: latest[k] for k in ("id","status","error","completed_at")} if latest else None}


@router.post("/{page_id}/vendors/sync", status_code=202)
def sync_vendors(page_id: str, background_tasks: BackgroundTasks, user=Depends(edit)):
    from services.viktor import vendor_coverage
    try:
        run = vendor_coverage.create_pipeline_run(actor=user, replace_existing=False)
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(409, str(exc)) from exc
    background_tasks.add_task(vendor_coverage.run_pipeline, run["id"])
    return {"id": run["id"], "status": run["status"]}


@router.get("/{page_id}/orders")
def orders(page_id: str, q: str = "", status: Literal["all","blocked","review","cancelled"] = "all", start: date | None = None, end: date | None = None,
           page: int = Query(1, ge=1), page_size: int = Query(25, ge=1, le=100), store: str = Query("", max_length=80), user=Depends(view)):
    _validate_dates(start, end)
    from routes.sop_oos_workspace_routes import _access
    from services.inventory_orders import listing
    _access(user)  # Preserve OOS feature and department restrictions.
    with get_db() as conn:
        return listing(conn, q=q, status=status, store=store, page=page, page_size=page_size,
                       start=start.isoformat() if start else None, end=end.isoformat() if end else None,
                       shipping=_can_read_shipping(user))


@router.put("/{page_id}/vendors/{vendor}/frequency")
def vendor_frequency(page_id: str, vendor: str, payload: Frequency, user=Depends(edit)):
    from services.viktor import vendor_coverage
    with get_db() as conn:
        row = conn.execute("SELECT * FROM vendor_settings WHERE LOWER(canonical_name)=LOWER(?)", (vendor,)).fetchone() if workspace.exists(conn, "vendor_settings") else None
        current = dict(row) if row else {}
    values = {"aliases": json.loads(current.get("aliases_json") or "[]"), "expected_frequency_days": payload.days,
              "inventory_mode": current.get("inventory_mode") or "unknown", "shopify_store": current.get("shopify_store") or "tdo",
              "inventory_location_id": current.get("inventory_location_id")}
    try:
        return vendor_coverage.update_vendor_settings(vendor, payload.version, values, user)
    except RuntimeError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/{page_id}/items/{item_id}/corrections")
def propose_correction(page_id: str, item_id: str, payload: Correction, user=Depends(edit)):
    from services.inventory_corrections import propose
    return {"id": propose(item_id, payload.location_id, payload.quantity, payload.evidence, user["id"])}


@router.post("/{page_id}/corrections/{proposal_id}/approve")
def approve_correction(page_id: str, proposal_id: str, user=Depends(edit)):
    if user.get("role") != "admin":
        raise HTTPException(403, "An inventory administrator must review and approve stock corrections")
    from services.inventory_corrections import approve
    return approve(proposal_id, user["id"])


@router.post("/{page_id}/corrections/{proposal_id}/verify")
def verify_correction(page_id: str, proposal_id: str, user=Depends(edit)):
    from services.inventory_corrections import verify
    return verify(proposal_id, user["id"])


@router.post("/{page_id}/corrections/{proposal_id}/reject")
def reject_correction(page_id: str, proposal_id: str, payload: Note, user=Depends(edit)):
    if user.get("role") != "admin":
        raise HTTPException(403,"An inventory administrator must review stock corrections")
    from services.inventory_corrections import reject
    return reject(proposal_id,payload.body,user["id"])


@router.put("/{page_id}/items/{item_id}/reorder")
def reorder_rule(page_id: str, item_id: str, payload: Reorder, user=Depends(edit)):
    if payload.target < payload.minimum:
        raise HTTPException(422, "Target stock must be at least the minimum")
    with get_db(write=True) as conn:
        item = workspace.detail(conn,item_id)
        item_id = item["canonical_id"]
        old = conn.execute("SELECT version FROM inventory_workspace_reorder_rules WHERE item_id=?", (item_id,)).fetchone()
        if (old[0] if old else 0) != payload.version:
            raise HTTPException(409, "Reorder rule changed; refresh before saving")
        conn.execute("INSERT INTO inventory_workspace_reorder_rules VALUES(?,?,?,?,?,?) ON CONFLICT(item_id) DO UPDATE SET minimum=excluded.minimum,target=excluded.target,version=excluded.version,updated_at=excluded.updated_at,actor_id=excluded.actor_id", (item_id,payload.minimum,payload.target,payload.version+1,workspace.stamp(),user["id"]))
        workspace.activity(conn,item_id,user["id"],"Reorder rule updated",payload.model_dump_json())
    return {"status": "saved"}
