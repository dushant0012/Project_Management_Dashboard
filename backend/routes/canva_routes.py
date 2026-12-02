"""FastAPI routes for Canva Connect integration."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field

import authz
from auth import get_current_user
from stylehub_access import require_stylehub_access
from services.canva_service import (
    send_asset_to_canva,
    get_canva_asset_mapping,
    list_canva_designs,
    send_multiple_assets_to_canva,
)
from services.stylehub_assets_service import asset_metadata, get_asset_row, get_assets_metadata


class CanvaSendAssetRequest(BaseModel):
    asset_id: str = Field(..., min_length=1, max_length=100, description="StyleHub Asset ID")


class CanvaSendAssetResponse(BaseModel):
    asset_id: str
    canva_asset_id: str | None = None
    status: str
    filename: str
    assetName: str = ""
    assetType: str = ""
    vendor: str = ""
    date: str = ""
    error: str | None = None


class CanvaDesignItem(BaseModel):
    design_id: str
    title: str
    design_types: list[str] = []
    thumbnail: dict | None = None
    edit_url: str | None = None
    view_url: str | None = None
    created_at: int | None = None
    updated_at: int | None = None
    page_count: int | None = None


class CanvaDesignsResponse(BaseModel):
    items: list[CanvaDesignItem]
    continuation: str | None = None


class CanvaBatchSendAssetsRequest(BaseModel):
    asset_ids: list[str] = Field(..., min_length=1, max_length=100, description="List of StyleHub Asset IDs")
    destination_design_id: str | None = Field(None, description="Selected Canva Whiteboard/Design ID")


class CanvaBatchSendAssetsResponse(BaseModel):
    total: int
    succeeded: int
    failed: int
    results: list[CanvaSendAssetResponse]
    destination_design_id: str | None = None
    placement_note: str | None = None


router = APIRouter(
    prefix="/api/v1/canva",
    tags=["canva-integration"],
    dependencies=[Depends(require_stylehub_access), Depends(authz.require_permission(authz.TOOLS_USE))],
)


@router.post("/send-asset", response_model=CanvaSendAssetResponse)
async def send_stylehub_asset_to_canva(
    req: CanvaSendAssetRequest,
    user: dict = Depends(get_current_user),
):
    """Send a single StyleHub asset to Canva Connect API.
    
    Verifies asset existence via StyleHub assets service, streams binary data,
    uploads to Canva, polls job status, and returns the result.
    """
    # 1. Verify asset exists in StyleHub catalog
    try:
        asset = get_asset_row(req.asset_id)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=404,
            detail=f"StyleHub asset '{req.asset_id}' not found",
        ) from e

    if not asset:
        raise HTTPException(
            status_code=404,
            detail=f"StyleHub asset '{req.asset_id}' not found",
        )

    # 2. Call Canva service
    result = send_asset_to_canva(req.asset_id)
    return CanvaSendAssetResponse(**result, **asset_metadata(asset))


@router.get("/mappings/assets/{asset_id}")
async def get_stylehub_canva_asset_mapping(
    asset_id: str,
    _user: dict = Depends(get_current_user),
):
    """Fetch Canva mapping for a specific StyleHub asset ID if present."""
    asset = get_asset_row(asset_id)
    mapping = get_canva_asset_mapping(asset_id)
    if not mapping:
        raise HTTPException(status_code=404, detail="No Canva mapping found for this asset")
    return {**mapping, **asset_metadata(asset)}


@router.get("/designs", response_model=CanvaDesignsResponse)
async def get_canva_designs(
    continuation: str | None = None,
    _user: dict = Depends(get_current_user),
):
    """Retrieve user's Canva designs/Whiteboards for destination selection."""
    return list_canva_designs(continuation=continuation)


@router.post("/send-assets", response_model=CanvaBatchSendAssetsResponse)
async def send_multiple_stylehub_assets_to_canva(
    req: CanvaBatchSendAssetsRequest,
    _user: dict = Depends(get_current_user),
):
    """Send multiple StyleHub assets to Canva with idempotency.
    
    Validates assets, reuses existing mappings if Canva asset exists,
    re-uploads if stale (404), handles partial failures safely.
    """
    res = send_multiple_assets_to_canva(req.asset_ids)
    placement_note = None
    if req.destination_design_id:
        placement_note = (
            "Assets have been synchronized to your Canva library. "
            "Note: The Canva Connect REST API does not support programmatic element insertion into existing Whiteboards; "
            "open your Whiteboard in Canva to place the uploaded assets onto the canvas."
        )
    metadata_by_id = get_assets_metadata([result["asset_id"] for result in res["results"]])
    results = [CanvaSendAssetResponse(**result, **metadata_by_id.get(result["asset_id"], {}))
               for result in res["results"]]
    return CanvaBatchSendAssetsResponse(
        total=res["total"],
        succeeded=res["succeeded"],
        failed=res["failed"],
        results=results,
        destination_design_id=req.destination_design_id,
        placement_note=placement_note,
    )
