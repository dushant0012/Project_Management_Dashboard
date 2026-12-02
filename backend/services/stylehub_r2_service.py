"""Cloudflare R2 operations for StyleHub.

Credentials stay on the backend. Callers persist only the opaque object key and
receive short-lived signed URLs for browser display/download.
"""
from __future__ import annotations

from io import BytesIO
import re
import hashlib
from functools import lru_cache
from pathlib import PurePosixPath
from threading import Lock
from time import monotonic, time
from uuid import uuid4

import boto3
import jwt
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError
from fastapi import HTTPException
from PIL import Image, ImageOps, UnidentifiedImageError

from config import settings

_storage_lock = Lock()
_storage_scan_lock = Lock()
_storage_cache: tuple[tuple[str, str], float, dict] | None = None
_storage_revision = 0
STORAGE_CACHE_SECONDS = 300


def invalidate_storage_usage() -> None:
    global _storage_cache, _storage_revision
    with _storage_lock:
        _storage_cache = None
        _storage_revision += 1


def create_thumbnail_url(asset_id: str, media_version: str = "") -> str:
    # Stable within a five-minute window so browser caches survive catalog reloads.
    token = jwt.encode({"purpose": "stylehub-thumbnail", "asset_id": asset_id,
                        "exp": (int(time()) // 300) * 300 + 900},
                       settings.SECRET_KEY, algorithm="HS256")
    version = hashlib.sha1(media_version.encode("utf-8")).hexdigest()[:10] if media_version else ""
    return f"/api/v1/stylehub/thumbnails/{token}" + (f"?v={version}" if version else "")


def create_share_url(asset_id: str) -> str:
    """Permanent "anyone with the link" URL for one asset. It has no expiry; each
    open is redirected to a fresh short-lived R2 URL, and deleting the asset ends it."""
    token = jwt.encode({"purpose": "stylehub-share", "asset_id": asset_id}, settings.SECRET_KEY, algorithm="HS256")
    return f"/api/v1/stylehub/media/{token}"


def create_style_share_url(style_id: int | str) -> str:
    """Permanent "anyone with the link" page showing every asset of one style."""
    token = jwt.encode({"purpose": "stylehub-style-share", "style_id": str(style_id)}, settings.SECRET_KEY, algorithm="HS256")
    return f"/api/v1/stylehub/media/style/{token}"


def share_style_id(token: str) -> int:
    try:
        payload = jwt.decode(token, settings.SECRET_KEY, algorithms=["HS256"])
        if payload.get("purpose") != "stylehub-style-share" or not str(payload.get("style_id", "")).isdigit():
            raise ValueError("Invalid share link")
        return int(payload["style_id"])
    except (jwt.PyJWTError, ValueError) as exc:
        raise HTTPException(status_code=404, detail="Media link is invalid") from exc


def share_asset_id(token: str) -> str:
    try:
        payload = jwt.decode(token, settings.SECRET_KEY, algorithms=["HS256"])
        if payload.get("purpose") != "stylehub-share" or not isinstance(payload.get("asset_id"), str):
            raise ValueError("Invalid share link")
        return payload["asset_id"]
    except (jwt.PyJWTError, ValueError) as exc:
        raise HTTPException(status_code=404, detail="Media link is invalid") from exc


def thumbnail_asset_id(token: str) -> str:
    try:
        payload = jwt.decode(token, settings.SECRET_KEY, algorithms=["HS256"])
        if payload.get("purpose") != "stylehub-thumbnail" or not isinstance(payload.get("asset_id"), str):
            raise ValueError("Invalid thumbnail capability")
        return payload["asset_id"]
    except (jwt.PyJWTError, ValueError) as exc:
        raise HTTPException(status_code=404, detail="Thumbnail is unavailable or expired") from exc


def _require_configuration() -> None:
    missing = [
        name
        for name in (
            "CLOUDFLARE_URL",
            "CLOUDFLARE_ACCESS_KEY_ID",
            "CLOUDFLARE_SECRET_ACCESS_KEY",
            "CLOUDFLARE_BUCKET_NAME",
        )
        if not getattr(settings, name, "")
    ]
    if missing:
        raise HTTPException(status_code=503, detail=f"StyleHub R2 is not configured: {', '.join(missing)}")


@lru_cache(maxsize=1)
def get_r2_client():
    _require_configuration()
    return boto3.client(
        "s3",
        endpoint_url=settings.CLOUDFLARE_URL,
        aws_access_key_id=settings.CLOUDFLARE_ACCESS_KEY_ID,
        aws_secret_access_key=settings.CLOUDFLARE_SECRET_ACCESS_KEY,
        region_name="auto",
        config=Config(signature_version="s3v4", retries={"max_attempts": 3, "mode": "standard"}),
    )


def _safe_segment(value: str, fallback: str) -> str:
    clean = re.sub(r"[^A-Za-z0-9._-]+", "-", (value or "").strip()).strip(".-")
    return clean[:100] or fallback


def build_object_key(style_number: str, filename: str) -> str:
    safe_style = _safe_segment(style_number, "unassigned")
    safe_name = _safe_segment(PurePosixPath(filename).name, "asset")
    return f"{settings.STYLEHUB_R2_PREFIX}/{safe_style}/{uuid4().hex}/{safe_name}"


def upload_file(object_key: str, file_object, content_type: str) -> None:
    try:
        get_r2_client().upload_fileobj(
            file_object,
            Bucket=settings.CLOUDFLARE_BUCKET_NAME,
            Key=object_key,
            ExtraArgs={"ContentType": content_type or "application/octet-stream"},
        )
        invalidate_storage_usage()
    except (ClientError, BotoCoreError) as exc:
        raise HTTPException(status_code=502, detail="Cloudflare R2 upload failed") from exc


def delete_object(object_key: str) -> None:
    delete_objects([object_key])


def delete_objects(object_keys: list[str]) -> None:
    """Delete a bounded collection of R2 objects in S3 batches."""
    keys = [key for key in dict.fromkeys(object_keys) if key]
    # Previews live next to their source; deleting a source must not orphan them.
    keys = list(dict.fromkeys([*keys, *(f"{key}.canva-thumbnail.jpg" for key in keys if not key.endswith(".canva-thumbnail.jpg"))]))
    try:
        for start in range(0, len(keys), 1000):
            batch = keys[start : start + 1000]
            response = get_r2_client().delete_objects(
                Bucket=settings.CLOUDFLARE_BUCKET_NAME,
                Delete={"Objects": [{"Key": key} for key in batch], "Quiet": True},
            )
            invalidate_storage_usage()
            if response.get("Errors"):
                raise HTTPException(status_code=502, detail="Some Cloudflare R2 assets could not be deleted")
    except HTTPException:
        raise
    except (ClientError, BotoCoreError) as exc:
        raise HTTPException(status_code=502, detail="Cloudflare R2 batch deletion failed") from exc


def create_read_url(object_key: str, filename: str, *, download: bool = False, expires: int = 900) -> str:
    params = {"Bucket": settings.CLOUDFLARE_BUCKET_NAME, "Key": object_key}
    if download:
        safe_name = PurePosixPath(filename).name.replace('"', "")
        params["ResponseContentDisposition"] = f'attachment; filename="{safe_name}"'
    try:
        return get_r2_client().generate_presigned_url("get_object", Params=params, ExpiresIn=expires)
    except (ClientError, BotoCoreError) as exc:
        raise HTTPException(status_code=502, detail="Unable to create R2 access URL") from exc


def ensure_canva_thumbnail(object_key: str) -> str:
    """Return the key of a cached, Canva-compatible JPEG thumbnail."""
    source = PurePosixPath(object_key)
    thumbnail_key = str(source.with_name(f"{source.name}.canva-thumbnail.jpg"))
    client = get_r2_client()
    bucket = settings.CLOUDFLARE_BUCKET_NAME

    try:
        client.head_object(Bucket=bucket, Key=thumbnail_key)
        return thumbnail_key
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") not in {"404", "NoSuchKey", "NotFound"}:
            raise HTTPException(status_code=502, detail="Unable to check Canva thumbnail") from exc
    except BotoCoreError as exc:
        raise HTTPException(status_code=502, detail="Unable to check Canva thumbnail") from exc

    try:
        response = client.get_object(Bucket=bucket, Key=object_key)
        body = response["Body"]
        try:
            source_bytes = body.read(50 * 1024**2 + 1)
        finally:
            body.close()

        if len(source_bytes) > 50 * 1024**2:
            raise HTTPException(status_code=422, detail="StyleHub asset is too large to thumbnail")

        with Image.open(BytesIO(source_bytes)) as image:
            image = ImageOps.exif_transpose(image)
            image.thumbnail((512, 512), Image.Resampling.LANCZOS)

            if image.mode in {"RGBA", "LA"} or "transparency" in image.info:
                rgba = image.convert("RGBA")
                flattened = Image.new("RGB", rgba.size, "white")
                flattened.paste(rgba, mask=rgba.getchannel("A"))
                image = flattened
            elif image.mode != "RGB":
                image = image.convert("RGB")

            output = BytesIO()
            image.save(output, format="JPEG", quality=85, optimize=True)

        output.seek(0)

        client.upload_fileobj(
            output,
            Bucket=bucket,
            Key=thumbnail_key,
            ExtraArgs={
                "ContentType": "image/jpeg",
                "CacheControl": "private, max-age=86400",
            },
        )
        invalidate_storage_usage()

        return thumbnail_key

    except HTTPException:
        raise
    except (
        ClientError,
        BotoCoreError,
        OSError,
        UnidentifiedImageError,
        Image.DecompressionBombError,
    ) as exc:
        raise HTTPException(status_code=502, detail="Unable to create Canva thumbnail") from exc

def open_object(object_key: str) -> dict:
    try:
        return get_r2_client().get_object(
            Bucket=settings.CLOUDFLARE_BUCKET_NAME,
            Key=object_key,
        )
    except (ClientError, BotoCoreError) as exc:
        raise HTTPException(status_code=404, detail="Canva thumbnail is unavailable") from exc


def object_sha256(object_key: str) -> str:
    """Stream the stored object and hash it; never loads the whole file."""
    import hashlib
    digest = hashlib.sha256()
    body = open_object(object_key)["Body"]
    try:
        for chunk in body.iter_chunks(1024 * 1024):
            digest.update(chunk)
    finally:
        body.close()
    return digest.hexdigest()


def bucket_storage_usage() -> dict:
    """Coalesce bucket scans and reuse the result until a write or TTL expiry."""
    global _storage_cache
    key = (settings.CLOUDFLARE_URL, settings.CLOUDFLARE_BUCKET_NAME)
    with _storage_scan_lock:
        with _storage_lock:
            if _storage_cache and _storage_cache[0] == key and monotonic() - _storage_cache[1] < STORAGE_CACHE_SECONDS:
                return dict(_storage_cache[2])
            revision = _storage_revision
        usage = _scan_bucket_storage_usage()
        with _storage_lock:
            if revision == _storage_revision:
                _storage_cache = (key, monotonic(), usage)
        return dict(usage)


def _scan_bucket_storage_usage() -> dict:
    """Return actual usage for the configured bucket, including non-StyleHub objects."""
    used = 0
    count = 0
    try:
        paginator = get_r2_client().get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=settings.CLOUDFLARE_BUCKET_NAME):
            objects = page.get("Contents", [])
            used += sum(int(item.get("Size") or 0) for item in objects)
            count += len(objects)
    except (ClientError, BotoCoreError) as exc:
        raise HTTPException(status_code=502, detail="Unable to read Cloudflare R2 storage usage") from exc
    limit = settings.STYLEHUB_STORAGE_LIMIT_BYTES
    return {
        "usedBytes": used,
        "limitBytes": limit,
        "remainingBytes": max(0, limit - used),
        "percentUsed": round((used / limit) * 100, 2) if limit else 0,
        "assetCount": count,
    }
