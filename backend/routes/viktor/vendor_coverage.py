"""Operational API for Viktor Vendor Coverage."""

from __future__ import annotations

import json
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from auth import get_current_user
from routes.viktor.listing_queue.router import (
    ALLOWED_STOREFRONTS,
    ListingQueueActionCreate,
    create_listing_queue_activity,
)
from services.viktor import vendor_coverage as service


router = APIRouter(prefix="/api/viktor/vendor-coverage", tags=["viktor-vendor-coverage"])


class BatchPatch(BaseModel):
    version: int = Field(..., ge=0)
    owner_id: int | None = None
    owner_name: str | None = Field(default=None, max_length=200)
    due_date: str | None = Field(default=None, max_length=40)
    blocker: str | None = Field(default=None, max_length=2000)


class BatchDecision(BaseModel):
    version: int = Field(..., ge=0)
    decision: Literal["approved", "excluded", "pending"]


class NoteCreate(BaseModel):
    message: str = Field(..., min_length=1, max_length=4000)


class VendorSettingsPatch(BaseModel):
    version: int = Field(..., ge=0)
    aliases: list[str] = Field(default_factory=list, max_length=100)
    expected_frequency_days: int | None = Field(default=None, ge=1, le=365)
    inventory_mode: Literal["unknown", "snapshot", "delta"] = "unknown"
    shopify_store: str = Field(default="tdo", min_length=1, max_length=20)
    inventory_location_id: str | None = Field(default=None, max_length=100)


class ReturnCreate(BaseModel):
    physical_item_id: str = Field(..., min_length=1, max_length=200)
    vendor_name: str = Field(..., min_length=1, max_length=200)
    sku: str | None = Field(default=None, max_length=200)
    cost: str = Field(..., min_length=1, max_length=30)
    inspection_status: str = Field(default="pending", max_length=100)
    shopify_store: str = Field(default="tdo", max_length=20)


def _call(action):
    try:
        return action()
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc).strip("'")) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.get("/overview")
def overview(_user: dict = Depends(get_current_user)):
    return service.get_overview()


@router.post("/sync", status_code=202)
def sync(background_tasks: BackgroundTasks, user: dict = Depends(get_current_user)):
    run = _call(lambda: service.create_pipeline_run(actor=user, replace_existing=True))
    background_tasks.add_task(service.run_pipeline, run["id"])
    return run


@router.get("/sync/status")
def sync_status(run_id: int | None = None, _user: dict = Depends(get_current_user)):
    return service.get_pipeline_run(run_id)


@router.post("/sync/{run_id}/cancel", status_code=202)
def cancel_pipeline(run_id: int, user: dict = Depends(get_current_user)):
    return _call(lambda: service.cancel_pipeline_run(run_id, actor=user))


@router.post("/sync/{run_id}/stages/{stage_id}/retry", status_code=202)
def retry_pipeline_stage(
    run_id: int,
    stage_id: Literal["freshdesk", "parse", "shopify"],
    background_tasks: BackgroundTasks,
    user: dict = Depends(get_current_user),
):
    run = _call(lambda: service.retry_pipeline_stage(run_id, stage_id, actor=user))
    background_tasks.add_task(service.run_pipeline, run["id"])
    return run


@router.post("/vendors/{vendor}/sync", status_code=202)
def sync_vendor(vendor: str, background_tasks: BackgroundTasks, user: dict = Depends(get_current_user)):
    run = _call(lambda: service.create_pipeline_run(vendor=vendor, actor=user, replace_existing=True))
    background_tasks.add_task(service.run_pipeline, run["id"])
    return run


@router.get("/vendors/{vendor}")
def vendor_detail(vendor: str, _user: dict = Depends(get_current_user)):
    return _call(lambda: service.get_vendor_detail(vendor))


@router.post("/files/{file_id}/retry")
def retry_file(file_id: int, _user: dict = Depends(get_current_user)):
    return _call(lambda: service.retry_source_file(file_id))


@router.get("/files/{file_id}/download")
def download_file(file_id: int, _user: dict = Depends(get_current_user)):
    path, filename = _call(lambda: service.source_file_download(file_id))
    return FileResponse(path, filename=filename)


@router.patch("/batches/{batch_id}")
def patch_batch(batch_id: int, payload: BatchPatch, user: dict = Depends(get_current_user)):
    values = payload.model_dump(exclude={"version"}, exclude_unset=True)
    return _call(lambda: service.update_batch(batch_id, payload.version, values, user))


@router.post("/batches/{batch_id}/decision")
def decide_batch(batch_id: int, payload: BatchDecision, user: dict = Depends(get_current_user)):
    return _call(lambda: service.decide_batch(batch_id, payload.version, payload.decision, user))


@router.post("/batches/{batch_id}/notes")
def add_note(batch_id: int, payload: NoteCreate, user: dict = Depends(get_current_user)):
    return _call(lambda: service.add_note(batch_id, payload.message, user))


@router.post("/batches/{batch_id}/send-to-viktor")
def send_to_viktor(
    batch_id: int,
    background_tasks: BackgroundTasks,
    user: dict = Depends(get_current_user),
):
    data = _call(lambda: service.batch_execution_input(batch_id))
    batch = data["batch"]
    store = str(next(iter(data["groups"].values()))[0].get("shopify_store") or "tdo").casefold()
    if store not in ALLOWED_STOREFRONTS:
        raise HTTPException(status_code=400, detail=f"Unsupported Viktor storefront: {store}")
    activities: dict[int, int] = {}
    for queue_item_id, changes in data["groups"].items():
        instructions = json.dumps(
            {
                "vendor_coverage_batch": batch_id,
                "rule": "Complete only this work. Do not claim Shopify verification; Vendor Coverage verifies live separately.",
                "expected_changes": [
                    {
                        key: change.get(key)
                        for key in ("sku", "style", "color", "size", "field_name", "current_value", "expected_value", "inventory_mode")
                    }
                    for change in changes
                ],
            },
            default=str,
        )
        created = create_listing_queue_activity(
            ListingQueueActionCreate(
                request_id=f"vendor-coverage-{batch_id}-{queue_item_id}-v{batch['version']}",
                catalog_row_id=queue_item_id,
                action_type=data["action_type"],
                storefronts=[store],
                instructions=instructions,
                approval_first=False,
            ),
            background_tasks,
            user,
        )
        activities[queue_item_id] = int(created["activity"]["id"])
    return _call(lambda: service.record_viktor_activities(batch_id, activities, user))


@router.post("/batches/{batch_id}/verify")
def verify_batch(batch_id: int, user: dict = Depends(get_current_user)):
    return _call(lambda: service.verify_batch(batch_id, user))


@router.post("/batches/{batch_id}/baseline")
def check_batch_baseline(batch_id: int, user: dict = Depends(get_current_user)):
    return _call(lambda: service.check_batch_baseline(batch_id, user))


@router.patch("/vendors/{vendor}/settings")
def patch_vendor_settings(vendor: str, payload: VendorSettingsPatch, user: dict = Depends(get_current_user)):
    values = payload.model_dump(exclude={"version"})
    return _call(lambda: service.update_vendor_settings(vendor, payload.version, values, user))


@router.get("/returns")
def returns(_user: dict = Depends(get_current_user)):
    return service.list_return_items()


@router.post("/returns")
def create_return(payload: ReturnCreate, user: dict = Depends(get_current_user)):
    return _call(lambda: service.create_return_item(payload.model_dump(), user))


@router.post("/returns/{item_id}/verify")
def verify_return(item_id: int, user: dict = Depends(get_current_user)):
    return _call(lambda: service.verify_return_item(item_id, user))
