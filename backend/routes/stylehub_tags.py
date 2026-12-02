"""StyleHub catalog, R2 media, and tagging API."""
from __future__ import annotations

import asyncio
from datetime import date, datetime, timezone
import mimetypes
from pathlib import Path
from threading import Lock
import zipfile
from uuid import uuid4

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Query, Response, UploadFile, status
from fastapi.responses import HTMLResponse, RedirectResponse
from pydantic import BaseModel, Field, HttpUrl, field_validator, model_validator

import authz
from auth import get_current_user
from stylehub_access import _enforce_stylehub_feature, require_stylehub_access
from services.stylehub_topics_service import TagTopics, get_topics, save_topics
from services import stylehub_metadata_service as metadata
from services.stylehub_tags_service import (
    archive_tag,
    create_tag,
    get_asset_tags,
    replace_tags_for_assets,
    search_tags,
)
from config import settings
from services.stylehub_assets_service import (
    create_style,
    create_upload_history,
    delete_style_record,
    get_asset_row,
    find_style_by_number,
    get_style_row,
    get_style,
    get_style_asset_object_keys,
    insert_asset,
    list_styles,
    list_style_vendors,
    list_style_vendor_options,
    list_upload_history,
    remove_asset_record,
    suggest_styles,
    update_style,
    update_asset_vendor,
    update_upload_history,
)
from services.stylehub_r2_service import bucket_storage_usage, build_object_key, create_read_url, delete_object, delete_objects, upload_file, ensure_canva_thumbnail, thumbnail_asset_id, share_asset_id, share_style_id


class TagCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    category: str | None = Field(default=None, max_length=50)
    color: str | None = Field(default=None, max_length=50)


class AssetTagsReplaceRequest(BaseModel):
    tags: list[str] = Field(default_factory=list, max_length=100)
    styleNumber: str | None = Field(default=None, max_length=100)


class BulkAssetTagsReplaceRequest(AssetTagsReplaceRequest):
    assetIds: list[str] = Field(min_length=1, max_length=250)


class StyleCreateRequest(BaseModel):
    styleNo: str = Field(min_length=1, max_length=100)
    productName: str = Field(default="", max_length=255)
    shopifyId: str | None = Field(default=None, max_length=100)
    store: str = Field(default="TDO", max_length=20)
    vendor: str = Field(default="", max_length=120)
    notes: str = Field(default="", max_length=5000)

    @field_validator("vendor")
    @classmethod
    def normalize_vendor(cls, value: str) -> str:
        return value.strip()


class StyleRequest(StyleCreateRequest):
    vendor: str = Field(min_length=1, max_length=120)

    @field_validator("vendor")
    @classmethod
    def vendor_is_required(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Vendor Name is required")
        return value


class ExternalAssetRequest(BaseModel):
    url: HttpUrl
    fileName: str | None = Field(default=None, max_length=255)
    mediaType: str = Field(default="image", pattern="^(image|video)$")


class RemoteAssetImportRequest(BaseModel):
    url: HttpUrl


class DropboxFolderImportRequest(RemoteAssetImportRequest):
    productName: str = Field(default="", max_length=255)
    store: str = Field(default="TDO", max_length=20)
    vendor: str = Field(default="", max_length=120)
    notes: str = Field(default="", max_length=5000)

    @field_validator("vendor")
    @classmethod
    def normalize_vendor(cls, value: str) -> str:
        return value.strip()


class ShopifyStoresRequest(BaseModel):
    stores: list[str] = Field(min_length=1, max_length=20)


class ShopifySyncRequest(ShopifyStoresRequest):
    vendors: list[str] = Field(min_length=1, max_length=500)


class AssetCropRequest(BaseModel):
    left: float = Field(ge=0, le=1)
    top: float = Field(ge=0, le=1)
    width: float = Field(gt=0, le=1)
    height: float = Field(gt=0, le=1)

    @model_validator(mode="after")
    def crop_stays_inside_image(self):
        if self.left + self.width > 1 or self.top + self.height > 1:
            raise ValueError("Crop area must stay inside the image")
        return self


class AssetTrimRequest(BaseModel):
    start: float = Field(ge=0, le=86400)
    end: float = Field(gt=0, le=86400)

    @model_validator(mode="after")
    def end_follows_start(self):
        if self.end - self.start < 0.1:
            raise ValueError("Trim end must be at least 0.1 seconds after the start")
        return self


router = APIRouter(
    prefix="/api/v1/stylehub",
    tags=["stylehub-tags"],
    dependencies=[Depends(require_stylehub_access), Depends(authz.require_permission(authz.TOOLS_USE))],
)


@router.get("/tag-topics")
def get_tag_topics(user: dict = Depends(get_current_user)):
    return get_topics(user["id"])


@router.post("/tag-topics")
def initialize_tag_topics(payload: TagTopics, user: dict = Depends(get_current_user)):
    return save_topics(user["id"], payload, initialize=True)


@router.put("/tag-topics")
def update_tag_topics(payload: TagTopics, user: dict = Depends(get_current_user)):
    return save_topics(user["id"], payload)

# Thumbnail URLs carry a short-lived, asset-specific capability, like R2 read URLs.
thumbnail_router = APIRouter(prefix="/api/v1/stylehub/thumbnails", tags=["stylehub-tags"])


@thumbnail_router.get("/{token}")
def get_stylehub_thumbnail(token: str):
    asset = get_asset_row(thumbnail_asset_id(token))
    if not asset.get("object_key") or asset["media_type"] != "image":
        raise HTTPException(status_code=404, detail="Thumbnail is unavailable")
    key = ensure_canva_thumbnail(asset["object_key"])
    return RedirectResponse(create_read_url(key, asset["original_filename"]),
                            headers={"Cache-Control": "private, max-age=300"})

# Permanent "anyone with the link" media URLs: no login, no expiry. The signed
# token names one asset; each open redirects to a fresh short-lived R2 URL.
media_share_router = APIRouter(prefix="/api/v1/stylehub/media", tags=["stylehub-tags"])


@media_share_router.get("/style/{token}", response_class=HTMLResponse)
def open_shared_stylehub_style(token: str):
    """One permanent page with every image and video of a style (browsers block
    opening several tabs from one click, so the style link opens them together)."""
    from html import escape
    style = get_style(share_style_id(token))
    assets = [asset for asset in style.get("assets", []) if asset.get("shareUrl")]
    title = escape(f"Style {style.get('styleNo') or ''}".strip())
    cards = []
    for asset in assets:
        link = escape(asset["shareUrl"], quote=True)
        name = escape(asset.get("assetName") or asset.get("fileName") or "")
        media = (f'<video src="{link}" controls preload="metadata" playsinline></video>' if asset.get("type") == "video"
                 else f'<img src="{link}" alt="{name}" loading="lazy">')
        kind = "Video" if asset.get("type") == "video" else "Image"
        cards.append(f'<figure>{media}<figcaption><span>{name} · {kind}</span>'
                     f'<a href="{link}" target="_blank" rel="noopener">Open ↗</a></figcaption></figure>')
    body = "".join(cards) or "<p>No images or videos in this style.</p>"
    page = f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>{title}</title><style>
:root{{color-scheme:light dark;--bg:#f6f7fb;--card:#fff;--text:#17243e;--muted:#5b6478;--line:#dfe3ee;--accent:#4f46e5}}
@media (prefers-color-scheme:dark){{:root{{--bg:#0f1320;--card:#181d2c;--text:#e6e9f2;--muted:#9aa3b8;--line:#2a3144;--accent:#a5b4fc}}}}
body{{margin:0;background:var(--bg);color:var(--text);font:14px/1.4 system-ui,sans-serif}}
header{{padding:16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap}}h1{{font-size:18px;margin:0}}
main{{display:grid;gap:16px;padding:0 16px 24px;grid-template-columns:repeat(auto-fill,minmax(260px,1fr))}}
figure{{margin:0;background:var(--card);border:1px solid var(--line);border-radius:12px;overflow:hidden}}
img,video{{display:block;width:100%;height:360px;object-fit:contain;background:#0001}}
figcaption{{display:flex;justify-content:space-between;gap:8px;padding:10px 12px;color:var(--muted)}}
a{{color:var(--accent);font-weight:600;text-decoration:none;white-space:nowrap}}
button{{border:1px solid var(--line);background:var(--card);color:var(--text);border-radius:8px;padding:6px 10px;cursor:pointer}}
</style></head><body><header><h1>{title}</h1><span>{len(assets)} file{'' if len(assets) == 1 else 's'}</span>
<button type="button" id="copy">Copy all links</button></header><main>{body}</main>
<script>document.getElementById("copy").onclick=function(){{var l=[].map.call(document.querySelectorAll("figcaption a"),function(a){{return a.href}});
navigator.clipboard.writeText(l.join("\\n")).then(function(){{document.getElementById("copy").textContent="Copied "+l.length}})}};</script>
</body></html>"""
    return HTMLResponse(page)


@media_share_router.get("/{token}")
def open_shared_stylehub_media(token: str):
    asset = get_asset_row(share_asset_id(token))
    if asset.get("object_key"):
        url = create_read_url(asset["object_key"], asset["original_filename"])
    elif asset.get("external_url"):
        url = asset["external_url"]
    else:
        raise HTTPException(status_code=404, detail="Media is unavailable")
    # The fresh R2 URL lasts 15 minutes; let browsers reuse the redirect for 5.
    return RedirectResponse(url, headers={"Cache-Control": "private, max-age=300"})

_dropbox_import_jobs: dict[str, dict] = {}
_dropbox_import_jobs_lock = Lock()


def _update_dropbox_job(job_id: str, **values) -> None:
    with _dropbox_import_jobs_lock:
        if job_id in _dropbox_import_jobs:
            _dropbox_import_jobs[job_id].update(values)


def _dropbox_job_is_paused(job_id: str) -> bool:
    with _dropbox_import_jobs_lock:
        return bool((_dropbox_import_jobs.get(job_id) or {}).get("pauseRequested"))


def _dropbox_job_should_stop(job_id: str) -> bool:
    with _dropbox_import_jobs_lock:
        return bool((_dropbox_import_jobs.get(job_id) or {}).get("stopRequested"))


@router.get("/styles")
def list_stylehub_styles(
    query: str = "", store: str = "", source: str = "", tag: str = "",
):
    return list_styles(query=query, store=store, source=source, tag=tag)


@router.get("/catalog")
def list_stylehub_catalog(
    query: str = "", store: str = "", source: str = "", tag: str = "",
    exact_style: bool = False,
    shopify_status: str = "", task_status: str = "",
    local_task_style_ids: str = Query("", max_length=8000),
    sort_order: str = Query("desc", pattern="^(asc|desc)$"),
    limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0),
    date_from: date | None = None, date_to: date | None = None,
):
    try:
        task_ids = [int(value) for value in local_task_style_ids.split(",") if value]
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="Invalid style ids") from exc
    return list_styles(query, store, source, tag, limit=limit, offset=offset,
                       shopify_status=shopify_status, task_status=task_status,
                       local_task_style_ids=task_ids, sort_order=sort_order, exact_style=exact_style,
                       date_from=date_from, date_to=date_to)


# MUST stay above /styles/{style_id}. FastAPI matches routes in declaration
# order, so with that route first the literal path "suggest" would be parsed as
# an int style_id and rejected with a 422 before ever reaching this handler.
@router.get("/styles/suggest")
def suggest_stylehub_styles(
    q: str = Query("", max_length=64),
    limit: int = Query(8, ge=1, le=20),
):
    """Style-code typeahead. Returns [] below the minimum length rather than
    erroring — an empty box is a normal state, not a bad request."""
    return suggest_styles(q, limit)


@router.get("/styles/{style_id}/vendors")
def get_stylehub_style_vendors(style_id: int):
    style = get_style_row(style_id)
    vendors = list_style_vendors(style["style_number"], style.get("vendor") or "")
    return {"vendors": vendors, "count": len(vendors), "options": list_style_vendor_options()}


@router.get("/styles/{style_id}")
def get_stylehub_style(style_id: int):
    return get_style(style_id)


@router.get("/assignees")
def get_stylehub_assignees():
    # Only names and ids are needed by the assignment picker; no admin directory.
    from services.task_directory import list_users
    return [{"id": user["id"], "name": user["name"]} for user in list_users(active_only=True)]


@router.post("/styles", status_code=status.HTTP_201_CREATED)
async def create_stylehub_style(req: StyleCreateRequest, user: dict = Depends(get_current_user)):
    return create_style(req.model_dump(), int(user.get("id") or 0))


@router.put("/styles/{style_id}")
async def update_stylehub_style(style_id: int, req: StyleRequest, _user: dict = Depends(get_current_user)):
    data = req.model_dump()
    current = get_style_row(style_id)
    # The inline vendor picker shares this full-record endpoint with Edit Style.
    # Only its vendor-only payload may use the independent vendor edit grant.
    changes_style_fields = any((
        str(data.get("styleNo") or "").strip() != str(current.get("style_number") or "").strip(),
        str(data.get("productName") or "").strip() != str(current.get("product_name") or "").strip(),
        (data.get("shopifyId") or None) != (current.get("shopify_id") or None),
        (data.get("store") or "TDO") != (current.get("store") or "TDO"),
        (data.get("notes") or "") != (current.get("notes") or ""),
    ))
    if changes_style_fields:
        _enforce_stylehub_feature(_user, "edit_style")
    else:
        _enforce_stylehub_feature(_user, "edit_style", "edit_vendor")
    return update_style(style_id, data)


@router.delete("/styles/{style_id}", status_code=status.HTTP_204_NO_CONTENT)
async def archive_stylehub_style(style_id: int, _user: dict = Depends(get_current_user)):
    object_keys = get_style_asset_object_keys(style_id)
    if object_keys:
        await asyncio.to_thread(delete_objects, object_keys)
    delete_style_record(style_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/styles/{style_id}/assets", status_code=status.HTTP_201_CREATED)
async def upload_stylehub_asset(
    style_id: int,
    file: UploadFile = File(...),
    user: dict = Depends(get_current_user),
):
    style = get_style_row(style_id)
    supplied_type = (file.content_type or "").lower()
    content_type = (mimetypes.guess_type(file.filename or "")[0] if supplied_type in ("", "application/octet-stream") else supplied_type) or "application/octet-stream"
    if not (content_type.startswith("image/") or content_type.startswith("video/")):
        raise HTTPException(status_code=415, detail="Only image and video files are supported")
    await asyncio.to_thread(file.file.seek, 0, 2)
    file_size = await asyncio.to_thread(file.file.tell)
    await asyncio.to_thread(file.file.seek, 0)
    if not file_size:
        raise HTTPException(status_code=400, detail="The uploaded file is empty")
    if file_size > settings.STYLEHUB_MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail=f"File exceeds the {settings.STYLEHUB_MAX_UPLOAD_BYTES // (1024**2)} MB upload limit")
    filename = (file.filename or "asset").replace("\\", "/").split("/")[-1]
    object_key = build_object_key(style["style_number"], filename)
    await asyncio.to_thread(upload_file, object_key, file.file, content_type)
    asset_id = ("VID" if content_type.startswith("video/") else "IMG") + uuid4().hex
    try:
        return insert_asset({
            "id": asset_id, "style_id": style_id, "object_key": object_key,
            "original_filename": filename, "media_type": "video" if content_type.startswith("video/") else "image",
            "mime_type": content_type, "byte_size": file_size, "source": "Internal Upload",
            "uploaded_by": int(user.get("id") or 0),
        })
    except Exception:
        await asyncio.to_thread(delete_object, object_key)
        raise


@router.post("/styles/{style_id}/external-assets", status_code=status.HTTP_201_CREATED)
async def add_external_stylehub_asset(style_id: int, req: ExternalAssetRequest, user: dict = Depends(get_current_user)):
    get_style_row(style_id)
    raw_url = str(req.url)
    filename = (req.fileName or raw_url.rstrip("/").split("/")[-1].split("?")[0] or "external-media")
    return insert_asset({
        "id": ("VID" if req.mediaType == "video" else "IMG") + uuid4().hex,
        "style_id": style_id, "external_url": raw_url, "original_filename": filename,
        "media_type": req.mediaType, "mime_type": "video/*" if req.mediaType == "video" else "image/*",
        "byte_size": 0, "source": "External Link", "uploaded_by": int(user.get("id") or 0),
    })


@router.post("/styles/{style_id}/import-url", status_code=status.HTTP_201_CREATED)
async def import_stylehub_asset_url(style_id: int, req: RemoteAssetImportRequest, user: dict = Depends(get_current_user)):
    from services.stylehub_remote_import_service import download_remote_media

    style = get_style_row(style_id)
    remote = await asyncio.to_thread(download_remote_media, str(req.url))
    object_key = build_object_key(style["style_number"], remote["filename"])
    try:
        await asyncio.to_thread(upload_file, object_key, remote["file"], remote["content_type"])
        return insert_asset({
            "id": ("VID" if remote["media_type"] == "video" else "IMG") + uuid4().hex,
            "style_id": style_id, "object_key": object_key,
            "original_filename": remote["filename"], "media_type": remote["media_type"],
            "mime_type": remote["content_type"], "byte_size": remote["byte_size"],
            "source": "External Link", "uploaded_by": int(user.get("id") or 0),
        })
    except Exception:
        await asyncio.to_thread(delete_object, object_key)
        raise
    finally:
        remote["file"].close()


async def _run_dropbox_folder_import(job_id: str, req: DropboxFolderImportRequest, user_id: int) -> None:
    from services.stylehub_remote_import_service import download_dropbox_folder

    def report(values: dict) -> None:
        _update_dropbox_job(job_id, status="running", **values)

    try:
        bundle = await asyncio.to_thread(download_dropbox_folder, str(req.url), report)
    except Exception as exc:
        detail = exc.detail if isinstance(exc, HTTPException) else str(exc)
        error = f"Dropbox download failed: {detail or 'the folder could not be downloaded'}"
        _update_dropbox_job(job_id, status="failed", phase="failed", error=error)
        update_upload_history(job_id, status="failed", error=error, finished_at=datetime.now(timezone.utc).isoformat())
        return
    zip_path = Path(bundle["zip_path"])
    created_styles: dict[str, dict] = {}
    newly_created_style_ids: list[int] = []
    inserted_asset_ids: list[str] = []
    uploaded_keys: list[str] = []
    asset_count = 0
    update_upload_history(job_id, status="running", source_name=bundle["folder_name"],
                          total_files=len(bundle["entries"]))
    try:
        with zipfile.ZipFile(zip_path) as archive:
            for entry in bundle["entries"]:
                while _dropbox_job_is_paused(job_id):
                    if _dropbox_job_should_stop(job_id):
                        break
                    _update_dropbox_job(job_id, status="paused", phase="uploading", currentFile="")
                    await asyncio.sleep(0.5)
                if _dropbox_job_should_stop(job_id):
                    break
                _update_dropbox_job(job_id, status="running", phase="uploading", currentFile=entry["filename"])
                style_number = str(entry.get("style_name") or "").strip()
                if not style_number:
                    # The downloader normally derives this from Dropbox's ZIP
                    # metadata, a folder path, or the media filename. Skipping
                    # an unusable archive entry keeps other valid assets moving.
                    continue
                style = created_styles.get(style_number.casefold())
                if not style:
                    existing = find_style_by_number(style_number)
                    if existing:
                        style = existing
                    else:
                        style = create_style({
                            "styleNo": style_number, "productName": req.productName,
                            "store": req.store, "vendor": req.vendor, "notes": req.notes,
                        }, user_id)
                        newly_created_style_ids.append(int(style["id"]))
                    created_styles[style_number.casefold()] = style
                object_key = build_object_key(style_number, entry["filename"])
                with archive.open(entry["zip_name"], "r") as source:
                    await asyncio.to_thread(upload_file, object_key, source, entry["content_type"])
                uploaded_keys.append(object_key)
                asset_id = ("VID" if entry["media_type"] == "video" else "IMG") + uuid4().hex
                insert_asset({
                    "id": asset_id,
                    "style_id": int(style["id"]), "object_key": object_key,
                    "original_filename": entry["filename"], "media_type": entry["media_type"],
                    "mime_type": entry["content_type"], "byte_size": entry["byte_size"],
                    "source": "External Link", "uploaded_by": user_id,
                })
                inserted_asset_ids.append(asset_id)
                asset_count += 1
                update_upload_history(job_id, status="running", completed_files=asset_count)
                _update_dropbox_job(job_id, status="running", phase="uploading", completed=asset_count,
                                    total=len(bundle["entries"]), currentFile=entry["filename"])
        stopped = _dropbox_job_should_stop(job_id)
        result = {"folderName": bundle["folder_name"], "styleCount": len(created_styles),
                  "assetCount": asset_count, "stopped": stopped}
        _update_dropbox_job(job_id, status="complete", phase="complete", completed=asset_count,
                            total=len(bundle["entries"]), result=result)
        update_upload_history(job_id, status="stopped" if stopped else "complete", completed_files=asset_count,
                              finished_at=datetime.now(timezone.utc).isoformat())
    except Exception as exc:
        rollback_error = ""
        if uploaded_keys:
            try:
                await asyncio.to_thread(delete_objects, uploaded_keys)
            except Exception:
                rollback_error = " Some uploaded objects could not be cleaned up automatically."
        for asset_id in inserted_asset_ids:
            try:
                remove_asset_record(asset_id)
            except Exception:
                pass
        for style_id in newly_created_style_ids:
            try:
                delete_style_record(style_id)
            except Exception:
                pass
        detail = exc.detail if isinstance(exc, HTTPException) else str(exc)
        with _dropbox_import_jobs_lock:
            current_file = str((_dropbox_import_jobs.get(job_id) or {}).get("currentFile") or "an asset")
        remaining = max(0, len(bundle["entries"]) - asset_count)
        _update_dropbox_job(
            job_id, status="failed", phase="failed", completed=asset_count,
            total=len(bundle["entries"]), currentFile=current_file,
            error=(f"Failed while importing {current_file} after {asset_count} completed file"
                   f"{'s' if asset_count != 1 else ''} ({remaining} remaining): {detail or 'unknown import error'}."
                   f" The incomplete import was rolled back.{rollback_error}"),
        )
        update_upload_history(job_id, status="failed", completed_files=asset_count,
                              error=(detail or "unknown import error"), finished_at=datetime.now(timezone.utc).isoformat())
    finally:
        zip_path.unlink(missing_ok=True)


@router.post("/import-dropbox-folder", status_code=status.HTTP_202_ACCEPTED)
async def import_stylehub_dropbox_folder(
    req: DropboxFolderImportRequest,
    background_tasks: BackgroundTasks,
    user: dict = Depends(get_current_user),
):
    job_id = uuid4().hex
    user_id = int(user.get("id") or 0)
    with _dropbox_import_jobs_lock:
        _dropbox_import_jobs[job_id] = {
            "jobId": job_id, "userId": user_id, "status": "queued", "phase": "queued",
            "downloadedBytes": 0, "downloadTotalBytes": 0, "completed": 0, "total": 0,
            "pauseRequested": False, "stopRequested": False,
        }
    create_upload_history(job_id, user_id, "Dropbox", str(req.url))
    background_tasks.add_task(_run_dropbox_folder_import, job_id, req, user_id)
    return {"jobId": job_id}


@router.get("/import-dropbox-folder/{job_id}")
async def get_stylehub_dropbox_import(job_id: str, user: dict = Depends(get_current_user)):
    with _dropbox_import_jobs_lock:
        job = dict(_dropbox_import_jobs.get(job_id) or {})
    if not job or int(job.get("userId") or 0) != int(user.get("id") or 0):
        raise HTTPException(status_code=404, detail="Dropbox import job not found")
    job.pop("userId", None)
    job.pop("stopRequested", None)
    return job


@router.post("/import-dropbox-folder/{job_id}/pause")
async def pause_stylehub_dropbox_import(job_id: str, user: dict = Depends(get_current_user)):
    with _dropbox_import_jobs_lock:
        job = _dropbox_import_jobs.get(job_id)
        if not job or int(job.get("userId") or 0) != int(user.get("id") or 0):
            raise HTTPException(status_code=404, detail="Dropbox import job not found")
        if job.get("status") in ("complete", "failed"):
            raise HTTPException(status_code=409, detail="Dropbox import is already finished")
        job["pauseRequested"] = True
        job["status"] = "pausing"
    update_upload_history(job_id, status="paused")
    return {"status": "pausing"}


@router.post("/import-dropbox-folder/{job_id}/resume")
async def resume_stylehub_dropbox_import(job_id: str, user: dict = Depends(get_current_user)):
    with _dropbox_import_jobs_lock:
        job = _dropbox_import_jobs.get(job_id)
        if not job or int(job.get("userId") or 0) != int(user.get("id") or 0):
            raise HTTPException(status_code=404, detail="Dropbox import job not found")
        if job.get("status") in ("complete", "failed"):
            raise HTTPException(status_code=409, detail="Dropbox import is already finished")
        job["pauseRequested"] = False
        job["status"] = "running"
    update_upload_history(job_id, status="running")
    return {"status": "running"}


@router.post("/import-dropbox-folder/{job_id}/stop")
async def stop_stylehub_dropbox_import(job_id: str, user: dict = Depends(get_current_user)):
    with _dropbox_import_jobs_lock:
        job = _dropbox_import_jobs.get(job_id)
        if not job or int(job.get("userId") or 0) != int(user.get("id") or 0):
            raise HTTPException(status_code=404, detail="Dropbox import job not found")
        if job.get("status") in ("complete", "failed"):
            raise HTTPException(status_code=409, detail="Dropbox import is already finished")
        job["stopRequested"] = True
        job["pauseRequested"] = False
        job["status"] = "stopping"
    update_upload_history(job_id, status="stopping")
    return {"status": "stopping"}


@router.get("/upload-history")
def get_stylehub_upload_history(
    limit: int = Query(100, ge=1, le=500), date_from: date | None = None, date_to: date | None = None,
):
    return list_upload_history(limit, date_from=date_from, date_to=date_to)


@router.get("/assets/{asset_id}/download")
async def download_stylehub_asset(asset_id: str):
    asset = get_asset_row(asset_id)
    if asset.get("object_key"):
        return {"url": create_read_url(asset["object_key"], asset["original_filename"], download=True)}
    return {"url": asset["external_url"]}


@router.get("/assets/{asset_id}/preview")
async def preview_stylehub_asset(asset_id: str):
    """Issue a fresh browser-display URL each time a lightbox opens."""
    asset = get_asset_row(asset_id)
    if asset.get("object_key"):
        return {"url": create_read_url(asset["object_key"], asset["original_filename"])}
    return {"url": asset["external_url"]}


@router.put("/assets/{asset_id}/crop")
async def crop_stylehub_asset(asset_id: str, req: AssetCropRequest):
    from services.stylehub_media_edit_service import crop_asset_image
    return await asyncio.to_thread(
        crop_asset_image, asset_id, left=req.left, top=req.top,
        width=req.width, height=req.height,
    )


@router.put("/assets/{asset_id}/trim")
async def trim_stylehub_asset(asset_id: str, req: AssetTrimRequest):
    from services.stylehub_media_edit_service import trim_asset_video
    return await asyncio.to_thread(trim_asset_video, asset_id, start=req.start, end=req.end)


class SameContentRequest(BaseModel):
    sha256: str = Field(pattern=r"^[0-9a-fA-F]{64}$")
    byteSize: int = Field(ge=0)


class AssetVendorRequest(BaseModel):
    vendor: str = Field(min_length=1, max_length=120)

    @field_validator("vendor")
    @classmethod
    def vendor_is_required(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Vendor Name is required")
        return value


@router.put("/assets/{asset_id}/vendor")
async def update_stylehub_asset_vendor(asset_id: str, req: AssetVendorRequest, _user: dict = Depends(get_current_user)):
    return update_asset_vendor(asset_id, req.vendor, _user)


class AssetNameRequest(BaseModel):
    name: str = Field(max_length=255)


class AssetTypeRequest(BaseModel):
    asset_type: str = Field(max_length=120)


class AssetDateRequest(BaseModel):
    date: str = Field(max_length=10)


class AssetColorRequest(BaseModel):
    color: str = Field(default="", max_length=120)


class CustomOptionRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)


class CustomColumnRequest(BaseModel):
    label: str = Field(min_length=1, max_length=80)
    col_type: str = Field(max_length=20)


class ColumnLabelRequest(BaseModel):
    label: str = Field(min_length=1, max_length=80)


class ColumnOptionRequest(BaseModel):
    value: str = Field(min_length=1, max_length=120)


class ColumnValueRequest(BaseModel):
    value: str = Field(max_length=5000)


@router.put("/assets/{asset_id}/name")
def update_stylehub_asset_name(asset_id: str, req: AssetNameRequest, user: dict = Depends(get_current_user)):
    return metadata.update_asset_field(asset_id, "display_name", req.name, user)


@router.put("/assets/{asset_id}/type")
def update_stylehub_asset_type(asset_id: str, req: AssetTypeRequest, user: dict = Depends(get_current_user)):
    return metadata.update_asset_field(asset_id, "asset_type", req.asset_type, user)


@router.put("/assets/{asset_id}/created-at")
def update_stylehub_asset_date(asset_id: str, req: AssetDateRequest, user: dict = Depends(get_current_user)):
    return metadata.update_asset_field(asset_id, "created_at", req.date, user)


@router.put("/assets/{asset_id}/color")
def update_stylehub_asset_color(asset_id: str, req: AssetColorRequest, user: dict = Depends(get_current_user)):
    return metadata.update_asset_field(asset_id, "color", req.color, user)


@router.get("/custom-vendors")
def list_stylehub_custom_vendors():
    return {"vendors": metadata.list_custom_options("vendor")}


@router.post("/custom-vendors", status_code=status.HTTP_201_CREATED)
def create_stylehub_custom_vendor(req: CustomOptionRequest, user: dict = Depends(get_current_user)):
    return metadata.create_custom_option("vendor", req.name, user)


@router.delete("/custom-vendors/{option_id}")
def delete_stylehub_custom_vendor(option_id: int, confirm: bool = False, user: dict = Depends(get_current_user)):
    return metadata.delete_custom_option("vendor", option_id, user, confirm)


@router.get("/custom-asset-types")
def list_stylehub_custom_types():
    return {"types": metadata.list_custom_options("type")}


@router.post("/custom-asset-types", status_code=status.HTTP_201_CREATED)
def create_stylehub_custom_type(req: CustomOptionRequest, user: dict = Depends(get_current_user)):
    return metadata.create_custom_option("type", req.name, user)


@router.delete("/custom-asset-types/{option_id}")
def delete_stylehub_custom_type(option_id: int, confirm: bool = False, user: dict = Depends(get_current_user)):
    return metadata.delete_custom_option("type", option_id, user, confirm)


@router.get("/custom-columns")
def list_stylehub_columns():
    return {"columns": metadata.list_columns()}


@router.post("/custom-columns", status_code=status.HTTP_201_CREATED)
def create_stylehub_column(req: CustomColumnRequest, user: dict = Depends(get_current_user)):
    return metadata.create_column(req.label, req.col_type, user)


@router.put("/custom-columns/{column_id}")
def rename_stylehub_column(column_id: int, req: ColumnLabelRequest, user: dict = Depends(get_current_user)):
    return metadata.rename_column(column_id, req.label, user)


@router.delete("/custom-columns/{column_id}")
def archive_stylehub_column(column_id: int, user: dict = Depends(get_current_user)):
    return metadata.archive_column(column_id, user)


@router.get("/custom-columns/{column_id}/options")
def list_stylehub_column_options(column_id: int):
    return {"options": metadata.list_column_options(column_id)}


@router.post("/custom-columns/{column_id}/options", status_code=status.HTTP_201_CREATED)
def create_stylehub_column_option(column_id: int, req: ColumnOptionRequest, user: dict = Depends(get_current_user)):
    return metadata.create_column_option(column_id, req.value, user)


@router.delete("/custom-columns/{column_id}/options/{option_id}")
def delete_stylehub_column_option(column_id: int, option_id: int, user: dict = Depends(get_current_user)):
    return metadata.delete_column_option(column_id, option_id, user)


@router.put("/assets/{asset_id}/custom-columns/{column_id}")
def update_stylehub_column_value(asset_id: str, column_id: int, req: ColumnValueRequest, user: dict = Depends(get_current_user)):
    return metadata.update_column_value(asset_id, column_id, req.value, user)


@router.post("/assets/{asset_id}/same-content")
async def stylehub_asset_same_content(asset_id: str, req: SameContentRequest, _user: dict = Depends(get_current_user)):
    """Whether a file about to be uploaded is byte-for-byte the stored asset.
    Sizes are compared first, so R2 is only read when a match is possible."""
    asset = get_asset_row(asset_id)
    if not asset.get("object_key") or int(asset.get("byte_size") or 0) != req.byteSize:
        return {"same": False}
    from services.stylehub_r2_service import object_sha256
    stored = await asyncio.to_thread(object_sha256, asset["object_key"])
    return {"same": stored == req.sha256.lower()}


@router.delete("/assets/{asset_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_stylehub_asset(asset_id: str, _user: dict = Depends(get_current_user)):
    asset = get_asset_row(asset_id)
    if asset.get("object_key"):
        await asyncio.to_thread(delete_object, asset["object_key"])
    remove_asset_record(asset_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/storage")
async def get_stylehub_storage_usage():
    return await asyncio.to_thread(bucket_storage_usage)


@router.get("/shopify/stores")
async def get_stylehub_shopify_stores():
    from services.stylehub_shopify_sync_service import connected_stores

    return {"stores": await asyncio.to_thread(connected_stores)}


@router.post("/shopify/vendors")
async def get_stylehub_shopify_vendors(req: ShopifyStoresRequest):
    from services.stylehub_shopify_sync_service import cached_vendors_for_stores

    try:
        return {"vendorsByStore": await asyncio.to_thread(cached_vendors_for_stores, req.stores)}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/shopify/vendors/refresh")
async def refresh_stylehub_shopify_vendors(req: ShopifyStoresRequest):
    from services.stylehub_shopify_sync_service import vendors_for_stores

    try:
        return {"vendorsByStore": await asyncio.to_thread(vendors_for_stores, req.stores)}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/shopify/sync")
async def sync_stylehub_shopify_urls(req: ShopifySyncRequest):
    from services.stylehub_shopify_sync_service import sync_shopify_urls

    try:
        return await asyncio.to_thread(sync_shopify_urls, req.stores, req.vendors)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/tags")
def list_stylehub_tags(
    query: str = "",
    limit: int = Query(25, ge=1, le=100),
):
    """Search the reusable StyleHub tag directory."""
    return search_tags(query, limit)


@router.post("/tags", status_code=status.HTTP_201_CREATED)
async def create_stylehub_tag(
    req: TagCreateRequest,
    user: dict = Depends(get_current_user),
):
    """Create a saved tag, or return/reactivate the normalized existing tag."""
    return create_tag(req.name, int(user.get("id") or 0), req.category, req.color)


@router.delete("/tags/{tag_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_stylehub_tag(
    tag_id: int,
    _user: dict = Depends(get_current_user),
):
    """Archive a saved tag and remove its current asset assignments."""
    archive_tag(tag_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/assets/{asset_id}/tags")
async def list_asset_tags(asset_id: str):
    """Return tags assigned to one StyleHub asset."""
    return get_asset_tags(asset_id)


@router.put("/assets/{asset_id}/tags")
async def replace_asset_tags(
    asset_id: str,
    req: AssetTagsReplaceRequest,
    user: dict = Depends(get_current_user),
):
    """Replace one asset's complete tag set; unknown names are saved automatically."""
    return replace_tags_for_assets(
        [asset_id], req.tags, int(user.get("id") or 0), req.styleNumber
    )


@router.put("/assets/tags/bulk")
async def replace_bulk_asset_tags(
    req: BulkAssetTagsReplaceRequest,
    user: dict = Depends(get_current_user),
):
    """Replace the complete tag set on as many as 250 StyleHub assets."""
    return replace_tags_for_assets(
        req.assetIds, req.tags, int(user.get("id") or 0), req.styleNumber
    )
