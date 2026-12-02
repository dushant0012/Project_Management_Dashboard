from __future__ import annotations

import base64
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
import io

from auth import check_section_access, require_section
from services.dashboard_features import enforce_dashboard_feature
import authz
from database import get_db
from services.drive_access import check_connection_access
from services.google_drive_service import (
    get_connection_status,
    list_folder_items,
    get_file_metadata,
    get_file_bytes,
    overwrite_file,
    create_file_in_folder,
    create_folder_in_folder,
    delete_file,
    get_user_drive_service,
)
from services.drive_tags_service import (
    cleanup_image_tags,
    copy_image_tags,
    get_image_tags,
    replace_tags_for_images,
    search_tagged_file_ids,
    search_tags,
    validate_tag_names,
)

class FileUploadRequest(BaseModel):
    fileName: str
    folderId: str = "root"
    mimeType: str
    contentBase64: str
    connectionKey: str | None = None
    sourceFileId: str | None = None

class FolderCreateRequest(BaseModel):
    folderName: str
    parentFolderId: str = "root"
    connectionKey: str | None = None

class FileUpdateRequest(BaseModel):
    mimeType: str
    contentBase64: str
    connectionKey: str | None = None

class ImageTagsUpdateRequest(BaseModel):
    tags: list[str]
    connectionKey: str | None = None

class BulkImageTagsUpdateRequest(BaseModel):
    fileIds: list[str]
    tags: list[str]
    connectionKey: str | None = None

router = APIRouter(
    prefix="/api/v1/drive",
    tags=["drive"],
    dependencies=[Depends(authz.require_permission(authz.TOOLS_USE))],
)

DRIVE_PREVIEW_SECTIONS = ["drive", "designer", "sop", "task_tracker", "production"]


def _require_drive_preview(user: dict = Depends(require_section(DRIVE_PREVIEW_SECTIONS))):
    if any(check_section_access(user, section) for section in DRIVE_PREVIEW_SECTIONS if section != "designer"):
        return user
    # Existing media is rendered on Option 1 itself, not only in the picker.
    if check_section_access(user, "designer", need_sub_view="can_sub_view_designer_option1"):
        return user
    if check_section_access(user, "designer", need_sub_view="can_sub_view_designer_images"):
        for key in ("can_feature_des_images_sheet", "can_feature_des_images_drive", "can_feature_des_images_root"):
            try:
                enforce_dashboard_feature(user, "designer", key)
                return user
            except HTTPException as exc:
                if exc.status_code != 403:
                    raise
    raise HTTPException(status_code=403, detail="Designer image workspace access required")


def _metadata_to_drive_item(meta: dict, fallback_parent_id: str | None = None):
    return {
        "id": meta.get("fileId"),
        "name": meta.get("fileName"),
        "mimeType": meta.get("mimeType"),
        "thumbnailUrl": meta.get("thumbnailUrl"),
        "size": meta.get("size"),
        "modifiedTime": meta.get("lastModified"),
        "parentId": meta.get("folderId") or fallback_parent_id,
    }


def _friendly_drive_error(exc: Exception) -> str:
    """Translate common Google Drive API errors into actionable messages."""
    import re as _re
    msg = str(exc)
    low = msg.lower()
    if "storagequotaexceeded" in low or "do not have storage quota" in low:
        return (
            "The service account cannot upload into a normal 'My Drive' folder "
            "(it has no storage quota). Create a Shared Drive, add the service "
            "account email as a member (Content Manager), and add the Drive link "
            "pointing to a folder inside that Shared Drive."
        )
    if "httperror 403" in low or "access denied" in low or "not authorized" in low:
        return (
            "Google Drive denied access. Make sure the folder is shared with the "
            "service account email with Editor/Content Manager access."
        )
    if "not found" in low:
        return "The folder or file was not found on Google Drive."
    m = _re.search(r"reason[^,]*?: '([^']+)'", msg)
    if m:
        return f"Google Drive rejected the request ({m.group(1)}). {msg[:200]}"
    return f"Google Drive error: {msg[:300]}"


def _resolve_folder_for_connection(connection_key: str | None, folder_id: str, user: dict, for_write: bool = False):
    """Validate access on the connection (when given) and return (usable_folder_id, owner_service).

    The returned `owner_service` is the connection owner's OAuth Drive client (None if they
    haven't linked their Google account or no connection was given). Writes/uploads use that
    account so files land in the owner's own Drive under their quota.
    """
    if not connection_key:
        return folder_id, None

    with get_db() as conn:
        row = conn.execute(
            "SELECT * FROM drive_connections WHERE connection_key = ? AND is_active = 1",
            (connection_key,),
        ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Drive connection not found")

    conn_row = dict(row)
    check_connection_access(conn_row, user, need_edit=for_write)

    owner_id = int(conn_row.get("owner_user_id") or 0)
    owner_service = get_user_drive_service(owner_id) if owner_id else None

    if folder_id == "google_drive_root":
        return "google_drive_root", owner_service
    if not folder_id or folder_id == "root":
        return conn_row["folder_id"], owner_service
    return folder_id, owner_service


@router.get("/connection")
async def drive_connection(user: dict = Depends(require_section("drive"))):
    """Check credentials connection status."""
    try:
        return get_connection_status()
    except Exception as e:
        raise HTTPException(status_code=502, detail=str(e))


@router.get("/folders/{folder_id}/items")
async def drive_folder_items(
    folder_id: str,
    search: str = "",
    limit: int = Query(100, ge=1, le=500),
    page_token: str = None,
    global_search: bool = False,
    includeTags: bool = False,
    connectionKey: str = None,
    mimeType: str = "",
    user: dict = Depends(require_section("drive"))
):
    """Lazy load subfolders and files inside folder_id."""
    try:
        service = None
        resolved_folder_id = folder_id
        if connectionKey:
            resolved_folder_id, service = _resolve_folder_for_connection(connectionKey, folder_id, user, for_write=False)
        result = list_folder_items(
            folder_id=resolved_folder_id,
            search=search,
            limit=limit,
            page_token=page_token,
            global_search=global_search,
            mime_type=mimeType,
            service=service
        )
        if includeTags and search and not page_token:
            existing_ids = {f.get("id") for f in result.get("files", [])}
            for tagged_id in search_tagged_file_ids(search, connectionKey, limit=limit):
                if tagged_id in existing_ids:
                    continue
                try:
                    meta = get_file_metadata(tagged_id, service=service)
                    if not (meta.get("mimeType") or "").startswith("image/"):
                        continue
                    if mimeType and mimeType not in (meta.get("mimeType") or ""):
                        continue
                    result.setdefault("files", []).append(_metadata_to_drive_item(meta, resolved_folder_id))
                    existing_ids.add(tagged_id)
                except Exception:
                    continue
        return result
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/tags")
async def drive_tags_search(
    query: str = "",
    limit: int = Query(25, ge=1, le=100),
    user: dict = Depends(require_section("drive"))
):
    """Search reusable image tags, ordered by usage count then name."""
    return search_tags(query, limit)


@router.get("/images/{file_id}/tags")
async def drive_image_tags(
    file_id: str,
    connectionKey: str = None,
    user: dict = Depends(require_section("drive"))
):
    """Get app-level tags assigned to a Drive image."""
    if connectionKey:
        _resolve_folder_for_connection(connectionKey, "", user, for_write=False)
    return get_image_tags(file_id, connectionKey)


@router.put("/images/{file_id}/tags")
async def drive_image_tags_update(
    file_id: str,
    req: ImageTagsUpdateRequest,
    user: dict = Depends(require_section("drive", need_edit=True))
):
    """Replace the full app-level tag set for one image.

    Concurrent edits are intentionally last-write-wins because the client sends
    the complete desired tag list, matching Shopify-style tag editing.
    Missing tags are created automatically.
    """
    if req.connectionKey:
        _resolve_folder_for_connection(req.connectionKey, "", user, for_write=True)
    clean_tags = validate_tag_names(req.tags)
    return replace_tags_for_images([file_id], clean_tags, req.connectionKey, int(user.get("id") or 0))


@router.put("/images/tags")
async def drive_images_tags_bulk_update(
    req: BulkImageTagsUpdateRequest,
    user: dict = Depends(require_section("drive", need_edit=True))
):
    """Replace the full app-level tag set for multiple images.

    This is bulk-ready but still uses complete-list replacement semantics:
    concurrent edits are last-write-wins, not merged.
    """
    if req.connectionKey:
        _resolve_folder_for_connection(req.connectionKey, "", user, for_write=True)
    clean_tags = validate_tag_names(req.tags)
    return replace_tags_for_images(req.fileIds, clean_tags, req.connectionKey, int(user.get("id") or 0))


@router.get("/file/{file_id}/metadata")
async def drive_file_metadata(
    file_id: str,
    user: dict = Depends(require_section("drive"))
):
    """Get metadata for a single file."""
    try:
        return get_file_metadata(file_id)
    except Exception as e:
        # Fall back to the current user's linked Google account (private files in their own Drive)
        user_service = get_user_drive_service(int(user["id"])) if user.get("id") else None
        if user_service:
            try:
                return get_file_metadata(file_id, service=user_service)
            except Exception:
                pass
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/file/{file_id}")
@router.get("/file/{file_id}/stream")
async def drive_file_stream(
    file_id: str,
    user: dict = Depends(_require_drive_preview)
):
    """Stream full-resolution file bytes as a CORS-safe proxy."""
    try:
        bytes_content, mime_type = get_file_bytes(file_id)
        return Response(content=bytes_content, media_type=mime_type)
    except ValueError as val_err:
        raise HTTPException(status_code=400, detail=str(val_err))
    except Exception as e:
        user_service = get_user_drive_service(int(user["id"])) if user.get("id") else None
        if user_service:
            try:
                bytes_content, mime_type = get_file_bytes(file_id, service=user_service)
                return Response(content=bytes_content, media_type=mime_type)
            except Exception:
                pass
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/thumbnail/{file_id}")
def drive_thumbnail_stream(
    file_id: str,
    user: dict = Depends(_require_drive_preview)
):
    """Stream file thumbnail. Falls back to full resolution if thumbnailLink is missing.
    Results are cached in Redis for 6 hours.
    """
    cache_key = f"drive:thumb:{file_id}"
    from redis_cache import get_redis
    r = get_redis()
    
    if r:
        try:
            cached_base64 = r.get(cache_key)
            if cached_base64:
                image_bytes = base64.b64decode(cached_base64)
                return Response(content=image_bytes, media_type="image/jpeg")
        except Exception:
            pass

    try:
        metadata = get_file_metadata(file_id)
        thumb_url = metadata.get("thumbnailUrl")
        
        # If thumbnailLink exists, redirect or fetch it (fetching handles CORS and auth safely)
        if thumb_url:
            import requests
            resp = requests.get(thumb_url)
            if resp.status_code == 200:
                if r and len(resp.content) < 200 * 1024:
                    try:
                        base64_str = base64.b64encode(resp.content).decode("utf-8")
                        r.set(cache_key, base64_str, ex=21600)  # 6 hour TTL
                    except Exception:
                        pass
                return Response(content=resp.content, media_type=resp.headers.get("content-type", "image/jpeg"))
        
        # Fall back to full-resolution download if thumbnail isn't available
        bytes_content, mime_type = get_file_bytes(file_id)
        if r and len(bytes_content) < 200 * 1024:
            try:
                base64_str = base64.b64encode(bytes_content).decode("utf-8")
                r.set(cache_key, base64_str, ex=21600)  # 6 hour TTL
            except Exception:
                pass
        return Response(content=bytes_content, media_type=mime_type)
    except Exception as e:
        user_service = get_user_drive_service(int(user["id"])) if user.get("id") else None
        if user_service:
            try:
                metadata = get_file_metadata(file_id, service=user_service)
                thumb_url = metadata.get("thumbnailUrl")
                if thumb_url:
                    import requests
                    resp = requests.get(thumb_url)
                    if resp.status_code == 200:
                        if r and len(resp.content) < 200 * 1024:
                            try:
                                base64_str = base64.b64encode(resp.content).decode("utf-8")
                                r.set(cache_key, base64_str, ex=21600)
                            except Exception:
                                pass
                        return Response(content=resp.content, media_type=resp.headers.get("content-type", "image/jpeg"))
                bytes_content, mime_type = get_file_bytes(file_id, service=user_service)
                if r and len(bytes_content) < 200 * 1024:
                    try:
                        base64_str = base64.b64encode(bytes_content).decode("utf-8")
                        r.set(cache_key, base64_str, ex=21600)
                    except Exception:
                        pass
                return Response(content=bytes_content, media_type=mime_type)
            except Exception:
                pass
        raise HTTPException(status_code=500, detail=str(e))


@router.put("/file/{file_id}")
async def drive_file_overwrite(
    file_id: str,
    req: FileUpdateRequest,
    user: dict = Depends(require_section("drive", need_edit=True))
):
    """Overwrite binary file contents on Google Drive."""
    try:
        # Validate connection edit access (if provided) and get the owner's OAuth client
        _, owner_service = _resolve_folder_for_connection(req.connectionKey, "", user, for_write=True)
        if req.connectionKey and not owner_service:
            raise HTTPException(
                status_code=400,
                detail="The owner of this Drive link hasn't connected their Google account. Ask them to Connect Google Drive.",
            )
        # Decode base64 string
        base64_data = req.contentBase64.split(",")[-1]
        content_bytes = base64.b64decode(base64_data)

        result = overwrite_file(file_id, content_bytes, req.mimeType, service=owner_service)
        return result
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=_friendly_drive_error(e))


@router.post("/file")
async def drive_file_create(
    req: FileUploadRequest,
    user: dict = Depends(require_section("drive", need_edit=True))
):
    """Create a new file in a parent folder."""
    try:
        # Validate connection edit access (if provided) and resolve target folder + owner client
        target_folder, owner_service = _resolve_folder_for_connection(req.connectionKey, req.folderId, user, for_write=True)
        if req.connectionKey and not owner_service:
            raise HTTPException(
                status_code=400,
                detail="The owner of this Drive link hasn't connected their Google account. Ask them to Connect Google Drive.",
            )
        # Decode base64 string
        base64_data = req.contentBase64.split(",")[-1]
        content_bytes = base64.b64decode(base64_data)

        result = create_file_in_folder(target_folder, req.fileName, content_bytes, req.mimeType, service=owner_service)
        if req.sourceFileId and result.get("fileId"):
            result["tags"] = copy_image_tags(
                req.sourceFileId,
                result["fileId"],
                req.connectionKey,
                int(user.get("id") or 0),
            )
        return result
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=_friendly_drive_error(e))


@router.post("/folder")
async def drive_folder_create(
    req: FolderCreateRequest,
    user: dict = Depends(require_section("drive", need_edit=True))
):
    """Create a new folder in a parent folder."""
    try:
        target_folder, owner_service = _resolve_folder_for_connection(req.connectionKey, req.parentFolderId, user, for_write=True)
        if req.connectionKey and not owner_service:
            raise HTTPException(
                status_code=400,
                detail="The owner of this Drive link hasn't connected their Google account. Ask them to Connect Google Drive.",
            )
        return create_folder_in_folder(target_folder, req.folderName, service=owner_service)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=_friendly_drive_error(e))


@router.delete("/file/{file_id}")
async def drive_file_delete(
    file_id: str,
    connectionKey: str = None,
    user: dict = Depends(require_section("drive", need_edit=True))
):
    """Delete a file/folder from Google Drive. Requires editor access on the connection."""
    if not connectionKey:
        raise HTTPException(status_code=400, detail="connectionKey is required to delete a file.")
    try:
        _, owner_service = _resolve_folder_for_connection(connectionKey, "", user, for_write=True)
        if not owner_service:
            raise HTTPException(
                status_code=400,
                detail="The owner of this Drive link hasn't connected their Google account. Ask them to Connect Google Drive.",
        )
        delete_file(file_id, service=owner_service)
        cleanup_image_tags(file_id, connectionKey)
        return {"ok": True}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=_friendly_drive_error(e))
