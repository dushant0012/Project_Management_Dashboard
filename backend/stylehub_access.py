"""Explicit dashboard access for StyleHub and its dashboard Canva actions."""
from fastapi import Depends, HTTPException, Request

from auth import get_current_user
from database import get_user_db
from services.dashboard_features import enforce_dashboard_feature


# APIRoute's server-selected template identifies the real operation; neither a
# caller-supplied context header nor an arbitrary URL prefix grants access.
# Shared listing data includes the media used by local previews and filters.
STYLEHUB_ROUTE_FEATURES = {
    ("GET", "/api/v1/stylehub/styles"): ("styles",),
    ("GET", "/api/v1/stylehub/catalog"): ("styles",),
    ("GET", "/api/v1/stylehub/styles/suggest"): ("create_asset", "edit_style"),
    ("GET", "/api/v1/stylehub/styles/{style_id}/vendors"): ("styles",),
    ("GET", "/api/v1/stylehub/styles/{style_id}"): ("styles",),
    ("GET", "/api/v1/stylehub/assignees"): ("assign_task",),
    ("POST", "/api/v1/stylehub/styles"): ("save_style",),
    ("PUT", "/api/v1/stylehub/styles/{style_id}"): ("save_style",),
    ("DELETE", "/api/v1/stylehub/styles/{style_id}"): ("delete_assets",),
    ("POST", "/api/v1/stylehub/styles/{style_id}/assets"): ("upload_media",),
    ("POST", "/api/v1/stylehub/styles/{style_id}/external-assets"): ("upload_media",),
    ("POST", "/api/v1/stylehub/styles/{style_id}/import-url"): ("upload_media",),
    ("POST", "/api/v1/stylehub/import-dropbox-folder"): ("upload_media",),
    ("GET", "/api/v1/stylehub/import-dropbox-folder/{job_id}"): ("create_asset",),
    ("POST", "/api/v1/stylehub/import-dropbox-folder/{job_id}/pause"): ("upload_media",),
    ("POST", "/api/v1/stylehub/import-dropbox-folder/{job_id}/resume"): ("upload_media",),
    ("POST", "/api/v1/stylehub/import-dropbox-folder/{job_id}/stop"): ("upload_media",),
    ("GET", "/api/v1/stylehub/upload-history"): ("history",),
    ("GET", "/api/v1/stylehub/assets/{asset_id}/preview"): ("viewer",),
    ("GET", "/api/v1/stylehub/assets/{asset_id}/download"): ("download",),
    ("PUT", "/api/v1/stylehub/assets/{asset_id}/crop"): ("upload_media",),
    ("PUT", "/api/v1/stylehub/assets/{asset_id}/trim"): ("upload_media",),
    ("PUT", "/api/v1/stylehub/assets/{asset_id}/vendor"): ("edit_vendor",),
    ("PUT", "/api/v1/stylehub/assets/{asset_id}/name"): ("edit_asset_fields",),
    ("PUT", "/api/v1/stylehub/assets/{asset_id}/type"): ("edit_asset_fields",),
    ("PUT", "/api/v1/stylehub/assets/{asset_id}/created-at"): ("edit_asset_fields",),
    ("PUT", "/api/v1/stylehub/assets/{asset_id}/color"): ("edit_asset_fields",),
    ("GET", "/api/v1/stylehub/custom-vendors"): ("styles",),
    ("POST", "/api/v1/stylehub/custom-vendors"): ("edit_vendor",),
    ("DELETE", "/api/v1/stylehub/custom-vendors/{option_id}"): ("edit_vendor",),
    ("GET", "/api/v1/stylehub/custom-asset-types"): ("styles",),
    ("POST", "/api/v1/stylehub/custom-asset-types"): ("edit_asset_fields",),
    ("DELETE", "/api/v1/stylehub/custom-asset-types/{option_id}"): ("edit_asset_fields",),
    ("GET", "/api/v1/stylehub/custom-columns"): ("styles",),
    ("POST", "/api/v1/stylehub/custom-columns"): ("edit_asset_fields",),
    ("PUT", "/api/v1/stylehub/custom-columns/{column_id}"): ("edit_asset_fields",),
    ("DELETE", "/api/v1/stylehub/custom-columns/{column_id}"): ("edit_asset_fields",),
    ("GET", "/api/v1/stylehub/custom-columns/{column_id}/options"): ("styles",),
    ("POST", "/api/v1/stylehub/custom-columns/{column_id}/options"): ("edit_asset_fields",),
    ("DELETE", "/api/v1/stylehub/custom-columns/{column_id}/options/{option_id}"): ("edit_asset_fields",),
    ("PUT", "/api/v1/stylehub/assets/{asset_id}/custom-columns/{column_id}"): ("edit_asset_fields",),
    ("POST", "/api/v1/stylehub/assets/{asset_id}/same-content"): ("upload_media",),
    ("DELETE", "/api/v1/stylehub/assets/{asset_id}"): ("delete_assets",),
    ("GET", "/api/v1/stylehub/storage"): ("styles",),
    ("GET", "/api/v1/stylehub/shopify/stores"): ("sync_shopify",),
    ("POST", "/api/v1/stylehub/shopify/vendors"): ("sync_shopify",),
    ("POST", "/api/v1/stylehub/shopify/vendors/refresh"): ("sync_vendors",),
    ("POST", "/api/v1/stylehub/shopify/sync"): ("sync_shopify_run",),
    ("GET", "/api/v1/stylehub/tags"): ("styles",),
    ("POST", "/api/v1/stylehub/tags"): ("manage_tags",),
    ("DELETE", "/api/v1/stylehub/tags/{tag_id}"): ("manage_tags",),
    ("GET", "/api/v1/stylehub/assets/{asset_id}/tags"): ("styles",),
    ("PUT", "/api/v1/stylehub/assets/{asset_id}/tags"): ("asset_tags",),
    ("PUT", "/api/v1/stylehub/assets/tags/bulk"): ("asset_tags",),
    ("GET", "/api/v1/stylehub/tag-topics"): ("viewer_tags",),
    ("POST", "/api/v1/stylehub/tag-topics"): ("edit_tag_topics",),
    ("PUT", "/api/v1/stylehub/tag-topics"): ("edit_tag_topics",),
    ("GET", "/api/v1/canva/designs"): ("canva", "viewer_canva"),
    ("GET", "/api/v1/canva/mappings/assets/{asset_id}"): ("canva", "viewer_canva"),
    ("POST", "/api/v1/canva/send-asset"): ("canva_send",),
    ("POST", "/api/v1/canva/send-assets"): ("canva_send",),
    ("POST", "/api/v1/canva/placement-requests"): ("canva_send",),
    ("GET", "/api/v1/canva/placement-requests/{request_id}"): ("canva", "viewer_canva"),
}


def _enforce_stylehub_feature(user: dict, *features: str) -> None:
    for feature in features:
        try:
            enforce_dashboard_feature(user, "stylehub", f"can_feature_sh_{feature}")
            return
        except HTTPException as exc:
            if exc.status_code != 403:
                raise
    raise HTTPException(status_code=403, detail="Access denied for this StyleHub feature")


def require_stylehub_access(request: Request, user: dict = Depends(get_current_user)):
    # Do not use the legacy missing-rule allowance in check_section_access.
    # StyleHub is assigned through Page Access; an absent rule grants nothing.
    if user["role"] != "admin":
        with get_user_db() as conn:
            rule = conn.execute(
                "SELECT can_view, can_edit FROM visibility_rules WHERE user_id = ? AND section = ?",
                (user["id"], "stylehub"),
            ).fetchone()
        if not rule or not bool(rule["can_view"]):
            raise HTTPException(status_code=403, detail="Access denied for section: stylehub")

    # Vendor lookup accepts a POST body but only reads the available vendors.
    is_read = request.method in {"GET", "HEAD", "OPTIONS"} or (
        request.method == "POST" and request.url.path == "/api/v1/stylehub/shopify/vendors"
    )
    if user["role"] != "admin" and not is_read and not bool(rule["can_edit"]):
        raise HTTPException(status_code=403, detail="Edit access required for section: stylehub")
    route_path = getattr(request.scope.get("route"), "path", request.url.path)
    method = "GET" if request.method == "HEAD" else request.method
    features = STYLEHUB_ROUTE_FEATURES.get((method, route_path))
    if features:
        _enforce_stylehub_feature(user, *features)
    if method == "POST" and route_path in {
        "/api/v1/stylehub/import-dropbox-folder/{job_id}/pause",
        "/api/v1/stylehub/import-dropbox-folder/{job_id}/resume",
        "/api/v1/stylehub/import-dropbox-folder/{job_id}/stop",
    }:
        _enforce_stylehub_feature(user, "upload_progress")
    return user
