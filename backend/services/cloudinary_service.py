from __future__ import annotations

import hashlib
import os
import time
from typing import BinaryIO

import requests


class CloudinaryServiceError(RuntimeError):
    pass


def _settings() -> tuple[str, str, str, str]:
    cloud_name = os.getenv("CLOUDINARY_CLOUD_NAME", "").strip()
    api_key = os.getenv("CLOUDINARY_API_KEY", "").strip()
    api_secret = os.getenv("CLOUDINARY_API_SECRET", "").strip()
    folder = os.getenv("CLOUDINARY_FOLDER", "tdo-os/meta-media").strip()
    if not cloud_name or not api_key or not api_secret:
        raise CloudinaryServiceError(
            "Cloudinary is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET in backend/.env."
        )
    return cloud_name, api_key, api_secret, folder


def _signature(params: dict[str, str | int], api_secret: str) -> str:
    payload = "&".join(
        f"{key}={value}"
        for key, value in sorted(params.items())
        if value is not None and value != ""
    )
    return hashlib.sha1(f"{payload}{api_secret}".encode("utf-8")).hexdigest()


def upload_media(file_obj: BinaryIO, filename: str, media_type: str) -> dict:
    cloud_name, api_key, api_secret, folder = _settings()
    timestamp = int(time.time())
    sign_params: dict[str, str | int] = {
        "folder": folder,
        "timestamp": timestamp,
        "use_filename": "true",
        "unique_filename": "true",
    }
    signature = _signature(sign_params, api_secret)
    resource_type = "video" if str(media_type).lower() == "video" else "image"
    upload_url = f"https://api.cloudinary.com/v1_1/{cloud_name}/{resource_type}/upload"

    file_obj.seek(0)
    try:
        response = requests.post(
            upload_url,
            data={
                "api_key": api_key,
                "timestamp": str(timestamp),
                "folder": folder,
                "use_filename": "true",
                "unique_filename": "true",
                "signature": signature,
            },
            files={"file": (filename, file_obj)},
            timeout=120,
        )
    except requests.RequestException as exc:
        raise CloudinaryServiceError(f"Cloudinary upload failed: {exc}") from exc

    try:
        body = response.json()
    except Exception:
        body = {"raw": response.text}

    if response.status_code >= 400 or not body.get("secure_url") or not body.get("public_id"):
        raise CloudinaryServiceError(f"Cloudinary upload failed: {body}")

    return {
        "public_id": body.get("public_id"),
        "secure_url": body.get("secure_url"),
        "resource_type": body.get("resource_type") or resource_type,
        "format": body.get("format"),
        "width": body.get("width"),
        "height": body.get("height"),
        "bytes": body.get("bytes"),
        "version": body.get("version"),
        "original_filename": body.get("original_filename") or filename,
    }


def delete_media(public_id: str, resource_type: str = "image") -> dict:
    if not public_id:
        return {"result": "skipped"}
    cloud_name, api_key, api_secret, _folder = _settings()
    timestamp = int(time.time())
    sign_params: dict[str, str | int] = {
        "public_id": public_id,
        "timestamp": timestamp,
    }
    signature = _signature(sign_params, api_secret)
    destroy_url = f"https://api.cloudinary.com/v1_1/{cloud_name}/{resource_type}/destroy"

    try:
        response = requests.post(
            destroy_url,
            data={
                "api_key": api_key,
                "public_id": public_id,
                "timestamp": str(timestamp),
                "signature": signature,
            },
            timeout=60,
        )
    except requests.RequestException as exc:
        raise CloudinaryServiceError(f"Cloudinary delete failed: {exc}") from exc

    try:
        body = response.json()
    except Exception:
        body = {"raw": response.text}

    if response.status_code >= 400:
        raise CloudinaryServiceError(f"Cloudinary delete failed: {body}")
    return body
