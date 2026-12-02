from fastapi import APIRouter, Depends, HTTPException, Query
from auth import require_section
import authz
from services.dashboard_features import enforce_dashboard_feature
from services.reviews_service import get_reviews_data, get_store_reviews_data, sync_product_review_summary

router = APIRouter(prefix="/api/reviews", tags=["reviews"], dependencies=[Depends(authz.require_permission(authz.TOOLS_USE))])


def _can_review_feature(user: dict, name: str) -> bool:
    try:
        enforce_dashboard_feature(user, "reviews", f"can_feature_reviews_{name}")
        return True
    except HTTPException as exc:
        if exc.status_code != 403:
            raise
        return False


def _require_reviews_data(
    force: bool = False,
    metadata: bool = False,
    user: dict = Depends(require_section(["reviews", "customer_service"])),
):
    # The only mounted consumer is ReviewsPage. A legacy Customer Service
    # section flag must not bypass that page's per-person controls.
    allowed = ("store", "connection_sheet", "connection") if metadata else ("store",)
    if not any(_can_review_feature(user, key) for key in allowed):
        raise HTTPException(status_code=403, detail="Reviews data access required")
    if force:
        enforce_dashboard_feature(user, "reviews", "can_feature_reviews_refresh")
    return user


def _review_metadata(data: dict) -> dict:
    return {key: data[key] for key in ("sheet_url", "spreadsheet_id", "_meta") if key in data}

@router.get("")
def list_reviews(
    force: bool = Query(default=False),
    metadata: bool = Query(default=False),
    user: dict = Depends(_require_reviews_data),
):
    """
    Get customer reviews data from Google Sheets (weekly summary and all reviews tabs).
    """
    data = get_reviews_data(force=force)
    try:
        data["product_summary_sync"] = sync_product_review_summary(force=force, payload=data)
    except Exception as exc:
        data["product_summary_sync_error"] = str(exc)
    return _review_metadata(data) if metadata else data

@router.get("/store")
def list_store_reviews(
    force: bool = Query(default=False),
    metadata: bool = Query(default=False),
    user: dict = Depends(_require_reviews_data),
):
    """
    Get store reviews data from Google Sheets.
    """
    data = get_store_reviews_data(force=force)
    if metadata:
        return _review_metadata(data)
    if _can_review_feature(user, "store_details") or _can_review_feature(user, "store_export"):
        return data
    # Summary-only users need group totals, not individual review records.
    return {
        **data,
        "by_style": [{**group, "details": []} for group in data.get("by_style", [])],
        "all_reviews": [],
    }

