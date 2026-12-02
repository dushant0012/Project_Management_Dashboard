from __future__ import annotations

import asyncio
from fastapi import APIRouter, Depends

from auth import require_section
from services.merchandising.vendor_list_service import get_vendor_list

router = APIRouter(prefix="/api/merchandising", tags=["merchandising"])


@router.get("/vendor-list")
async def get_vendor_list_endpoint(
    force: bool = False,
    user: dict = Depends(require_section("products")),
):
    result = await asyncio.to_thread(get_vendor_list, force)
    return result


@router.post("/vendor-list/sync")
async def sync_vendor_list_endpoint(
    user: dict = Depends(require_section("products")),
):
    result = await asyncio.to_thread(get_vendor_list, True)
    return result

