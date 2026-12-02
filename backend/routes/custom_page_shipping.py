"""API surface for the dedicated Shipping custom-page template."""
from __future__ import annotations

from typing import Any, Literal, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from auth import require_section, check_section_access
from database import get_db
from services.custom_page_shipping import dashboard_data, refresh_visible_tracking, save_work, shipstation_configured, sync_page
from services import shipping_sync_control as sync_control


router = APIRouter(prefix="/api/custom-page-shipping", tags=["custom_page_shipping"])


class ShippingWorkRequest(BaseModel):
    assignee_id: Optional[int] = Field(default=None, ge=1)
    work_status: Literal["Pending", "In progress", "Waiting", "Blocked", "Complete"] = "Pending"
    note: str = Field(default="", max_length=20000)
    next_action: str = Field(default="", max_length=2000)
    expected_version: str = Field(default="", max_length=100)


class ShippingTrackingRequest(BaseModel):
    shipment_ids: list[str] = Field(min_length=1, max_length=100)


def _shipping_page(page_id: str) -> None:
    with get_db() as conn:
        columns = {str(row[1]) for row in conn.execute("PRAGMA table_info(custom_pages)").fetchall()}
        source_select = "data_source_id" if "data_source_id" in columns else "template_type AS data_source_id"
        page = conn.execute(f"SELECT template_type, {source_select} FROM custom_pages WHERE id=?", (page_id,)).fetchone()
    if not page:
        raise HTTPException(status_code=404, detail="Custom page not found")
    if str(page["data_source_id"] or page["template_type"] or "") != "shipping":
        raise HTTPException(status_code=400, detail="This endpoint is available only for Shipping custom pages")


@router.get("/dependencies")
def get_shipping_dependencies(
    current_user: dict = Depends(require_section("custom_pages", need_edit=True)),
):
    """Report the direct Shipping connection without returning credentials."""
    return {"shipstation_configured": shipstation_configured()}


@router.post("/{page_id}/prepare", response_model=dict[str, Any])
def prepare_shipping_page(
    page_id: str,
    background_tasks: BackgroundTasks,
    current_user: dict = Depends(require_section("custom_pages", need_edit=True)),
):
    """Commit one usable batch, then finish the complete sync after response."""
    _shipping_page(page_id)
    try:
        result = sync_page(page_id, max_pages=1, include_tracking=False, seed_only=True)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"ShipStation could not prepare Shipping data: {exc}") from exc
    current = dashboard_data(page_id)
    if result.get("status") == "running" and not current["records"]:
        raise HTTPException(status_code=409, detail="Shipping synchronization is already running. Wait a moment and try again.")
    if not current["records"]:
        raise HTTPException(status_code=424, detail=current.get("warning") or "ShipStation returned no shipments for the configured lookback period.")
    sync_control.start(page_id, resume=True)
    current["syncing"] = True
    return current


@router.get("/{page_id}", response_model=dict[str, Any])
def get_shipping_page(
    page_id: str,
    background_tasks: BackgroundTasks,
    refresh: bool = Query(False),
    force_tracking: bool = Query(False),
    search: str = Query("", max_length=80),
    current_user: dict = Depends(require_section("custom_pages")),
):
    _shipping_page(page_id)
    search = search if isinstance(search, str) else ""
    current = dashboard_data(page_id)
    should_seed = not current["records"] and not current.get("last_attempt_at")
    if not current["records"] and (refresh or should_seed):
        # Stream imported batches through the existing managed worker. Opening
        # an empty workspace must not wait for external API calls on this GET.
        current["syncing"] = sync_control.start(page_id, search=search, force_tracking=force_tracking is True, scheduled=not (force_tracking is True or bool(search))) or sync_control.active(page_id)
    elif refresh or search:
        # Refresh the complete incremental window; searches can retrieve older
        # matching records independently of the initial history window.
        current["syncing"] = sync_control.start(page_id, search=search, force_tracking=force_tracking is True, scheduled=not (force_tracking is True or bool(search))) or sync_control.active(page_id)
    elif any(item.get("shopify_status") == "partial" for item in current.get("coverage", [])) or not current.get("last_success_at"):
        current["syncing"] = sync_control.start(page_id, scheduled=True) or sync_control.active(page_id)
    current["can_edit"] = check_section_access(current_user, "custom_pages", need_edit=True)
    return current


@router.post("/{page_id}/sync/{action}", response_model=dict[str, Any])
def control_shipping_sync(page_id: str, action: Literal["start", "stop"], current_user: dict = Depends(require_section("custom_pages", need_edit=True))):
    _shipping_page(page_id)
    if action == "stop":
        sync_control.stop(page_id)
    else:
        sync_control.start(page_id, resume=True, force_tracking=True)
    current = dashboard_data(page_id)
    current["can_edit"] = True
    return current


@router.post("/{page_id}/tracking", response_model=dict[str, Any])
def get_visible_shipping_tracking(page_id: str, payload: ShippingTrackingRequest,
                                  current_user: dict = Depends(require_section("custom_pages"))):
    _shipping_page(page_id)
    try:
        status = refresh_visible_tracking(page_id, payload.shipment_ids)
    except sync_control.SyncStopped:
        raise HTTPException(status_code=404, detail="Shipping page was removed during refresh") from None
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Tracking refresh failed; saved data kept: {exc}") from exc
    _shipping_page(page_id)
    current = dashboard_data(page_id)
    current["tracking_refresh_status"] = status
    current["can_edit"] = check_section_access(current_user, "custom_pages", need_edit=True)
    return current


@router.put("/{page_id}/orders/{shipment_id}/work")
def update_shipping_work(
    page_id: str,
    shipment_id: str,
    payload: ShippingWorkRequest,
    current_user: dict = Depends(require_section("custom_pages", need_edit=True)),
):
    _shipping_page(page_id)
    try:
        return save_work(page_id, shipment_id, payload.model_dump(), int(current_user.get("id")) if current_user.get("id") else None)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
