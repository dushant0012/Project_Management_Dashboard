from __future__ import annotations

import asyncio
from datetime import datetime, timezone

from fastapi import APIRouter, Depends

from auth import check_section_access, require_section
from services.dashboard_features import enforce_dashboard_feature
from services.dashboard_menu import menu_snapshot
from services.operations.vendor_tracker_service import get_vendor_tracker, sync_vendor_tracker_sheet
from services.operations import vendor_tracker_service


router = APIRouter(prefix="/api/operations/vendor-tracker", tags=["operations"])


def _has_standalone_vendor_tracker_access(user: dict) -> bool:
    return check_section_access(user, "vendor_tracker") and any(
        item["id"] == "vendor_tracker" and item["enabled"] for item in menu_snapshot()["dashboards"]
    )


def _require_vendor_tracker(key: str):
    base = require_section(["product_errors", "vendor_tracker"])

    def checker(user: dict = Depends(base)):
        if not _has_standalone_vendor_tracker_access(user):
            enforce_dashboard_feature(user, "product_errors", key)
        return user
    return checker


@router.get("")
async def vendor_tracker(
    force: bool = False,
    user: dict = Depends(_require_vendor_tracker("can_feature_pe_vendor_tracker")),
):
    if force and not _has_standalone_vendor_tracker_access(user):
        enforce_dashboard_feature(user, "product_errors", "can_feature_pe_vendor_sync")
    return await asyncio.to_thread(get_vendor_tracker, force)


@router.post("/sync")
async def sync_vendor_tracker(
    user: dict = Depends(_require_vendor_tracker("can_feature_pe_vendor_sync")),
):
    return await asyncio.to_thread(sync_vendor_tracker_sheet)


@router.get("/product-errors-snapshot")
async def product_errors_vendor_tracker(
    refresh: bool = False,
    user: dict = Depends(_require_vendor_tracker("can_feature_pe_vendor_tracker")),
):
    from services.product_errors_snapshots import snapshots

    if refresh and not _has_standalone_vendor_tracker_access(user):
        enforce_dashboard_feature(user, "product_errors", "can_feature_pe_vendor_sync")
    key = f"vendor-tracker:v1:{vendor_tracker_service.SPREADSHEET_ID}:{vendor_tracker_service.TAB_NAME}:{vendor_tracker_service.GID}"

    def load():
        data = get_vendor_tracker()
        # The service's memory/Redis caches can outlive the source timestamp.
        # Refresh an expired source once instead of repeatedly snapshotting it.
        synced_at = data.get("source", {}).get("synced_at")
        try:
            age = datetime.now(timezone.utc).timestamp() - datetime.fromisoformat(synced_at.replace("Z", "+00:00")).timestamp()
        except (AttributeError, TypeError, ValueError):
            age = vendor_tracker_service.CACHE_TTL
        return get_vendor_tracker(True) if age >= vendor_tracker_service.CACHE_TTL else data

    return await snapshots.read(key, load, ttl=vendor_tracker_service.CACHE_TTL, wait=refresh)
