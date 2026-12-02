"""HTTP API for StyleHub placement staging and Canva Apps SDK claims."""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Path, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

import authz
from auth import get_current_user
from stylehub_access import require_stylehub_access
from config import settings
from services.canva_placement_service import (
    claim_placement_request,
    create_placement_request,
    discover_pending_placement,
    finish_placement,
    get_placement_status,
    open_canva_thumbnail,
    record_item_result,
    start_item,
)
from services.canva_sdk_auth import (
    CanvaIdentity,
    get_canva_sdk_identity,
    verify_canva_design_token,
)


class PlacementCreateRequest(BaseModel):
    asset_ids: list[str] = Field(min_length=1)
    destination_design_id: str = Field(min_length=1, max_length=200)


class DesignTokenRequest(BaseModel):
    design_token: str = Field(min_length=1, max_length=16_384)


class PlacementClaimRequest(DesignTokenRequest):
    claim_token: str = Field(min_length=1, max_length=2048)


class PlacementItemStartRequest(DesignTokenRequest):
    attempt_id: str = Field(min_length=1, max_length=200)


class PlacementItemResultRequest(PlacementItemStartRequest):
    status: Literal["placed", "failed"]
    error_code: str | None = Field(default=None, max_length=200)
    error_message: str | None = Field(default=None, max_length=2000)


router = APIRouter(
    prefix="/api/v1/canva/placement-requests",
    tags=["canva-placement"],
    dependencies=[Depends(require_stylehub_access), Depends(authz.require_permission(authz.TOOLS_USE))],
)

sdk_router = APIRouter(
    prefix="/api/v1/canva/sdk/placement-requests",
    tags=["canva-sdk-placement"],
)


@router.post("", status_code=201)
def create_stylehub_placement_request(
    body: PlacementCreateRequest,
    user: dict = Depends(get_current_user),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key", max_length=200),
):
    return create_placement_request(
        user_id=int(user["id"]),
        asset_ids=body.asset_ids,
        destination_design_id=body.destination_design_id,
        idempotency_key=idempotency_key,
    )


@router.get("/{request_id}")
def read_stylehub_placement_request(
    request_id: str = Path(min_length=1, max_length=100),
    user: dict = Depends(get_current_user),
):
    return get_placement_status(request_id, user=user)


def _verified_design_id(design_token: str) -> str:
    return verify_canva_design_token(design_token)


def _session_token(value: str | None) -> str:
    if not value:
        raise HTTPException(status_code=401, detail="Placement session required")
    return value


@sdk_router.post("/{request_id}/claim")
def claim_stylehub_placement_request(
    request_id: str,
    body: PlacementClaimRequest,
    request: Request,
    identity: CanvaIdentity = Depends(get_canva_sdk_identity),
):
    return claim_placement_request(
        request_id=request_id,
        claim_token=body.claim_token,
        design_id=_verified_design_id(body.design_token),
        canva_user_id=identity.user_id,
        canva_brand_id=identity.brand_id,
        public_base_url=str(request.base_url),
    )


@sdk_router.get("/thumbnails/{token}")
def read_stylehub_canva_thumbnail(token: str):
    response = open_canva_thumbnail(token)
    body = response["Body"]

    def stream():
        try:
            yield from body.iter_chunks(chunk_size=64 * 1024)
        finally:
            body.close()

    headers = {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "private, max-age=900",
        "Content-Length": str(response.get("ContentLength") or ""),
        "Vary": "Origin",
    }

    return StreamingResponse(
        stream(),
        media_type="image/jpeg",
        headers=headers,
    )


@sdk_router.post("/pending/discover")
def discover_stylehub_placement_request(
    body: DesignTokenRequest,
    identity: CanvaIdentity = Depends(get_canva_sdk_identity),
):
    return discover_pending_placement(
        design_id=_verified_design_id(body.design_token),
        canva_user_id=identity.user_id,
        canva_brand_id=identity.brand_id,
    )


@sdk_router.post("/{request_id}/items/{item_id}/start")
def start_stylehub_placement_item(
    request_id: str,
    item_id: str,
    body: PlacementItemStartRequest,
    placement_session: str | None = Header(default=None, alias="X-Placement-Session"),
    identity: CanvaIdentity = Depends(get_canva_sdk_identity),
):
    return start_item(
        request_id=request_id, item_id=item_id, attempt_id=body.attempt_id,
        session_token=_session_token(placement_session),
        design_id=_verified_design_id(body.design_token),
        canva_user_id=identity.user_id, canva_brand_id=identity.brand_id,
    )


@sdk_router.post("/{request_id}/items/{item_id}/result")
def report_stylehub_placement_item(
    request_id: str,
    item_id: str,
    body: PlacementItemResultRequest,
    placement_session: str | None = Header(default=None, alias="X-Placement-Session"),
    identity: CanvaIdentity = Depends(get_canva_sdk_identity),
):
    return record_item_result(
        request_id=request_id, item_id=item_id, attempt_id=body.attempt_id,
        status=body.status, error_code=body.error_code, error_message=body.error_message,
        session_token=_session_token(placement_session),
        design_id=_verified_design_id(body.design_token),
        canva_user_id=identity.user_id, canva_brand_id=identity.brand_id,
    )


@sdk_router.post("/{request_id}/finish")
def finish_stylehub_placement_request(
    request_id: str,
    body: DesignTokenRequest,
    placement_session: str | None = Header(default=None, alias="X-Placement-Session"),
    identity: CanvaIdentity = Depends(get_canva_sdk_identity),
):
    return finish_placement(
        request_id=request_id, session_token=_session_token(placement_session),
        design_id=_verified_design_id(body.design_token),
        canva_user_id=identity.user_id, canva_brand_id=identity.brand_id,
    )
