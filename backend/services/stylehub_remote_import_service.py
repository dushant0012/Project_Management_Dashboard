"""Safely download direct public media URLs for import into StyleHub R2."""
from __future__ import annotations

import ipaddress
import mimetypes
import re
import socket
import tempfile
import zipfile
from collections.abc import Callable
from pathlib import Path, PurePosixPath
from urllib.parse import parse_qsl, unquote, urlencode, urljoin, urlparse, urlunparse

import httpx
from fastapi import HTTPException

from config import settings

MAX_REDIRECTS = 5
CHUNK_SIZE = 1024 * 1024
MAX_FOLDER_FILES = 2000
MAX_FOLDER_DOWNLOAD_BYTES = 2 * 1024**3
MAX_FOLDER_EXPANDED_BYTES = 4 * 1024**3


def _validate_public_https_url(url: str) -> None:
    parsed = urlparse(url)
    if parsed.scheme != "https" or not parsed.hostname:
        raise HTTPException(status_code=400, detail="Only public HTTPS media links are supported")
    try:
        addresses = socket.getaddrinfo(parsed.hostname, parsed.port or 443, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise HTTPException(status_code=400, detail="The media-link host could not be resolved") from exc
    for address in addresses:
        ip = ipaddress.ip_address(address[4][0])
        if not ip.is_global:
            raise HTTPException(status_code=400, detail="Private or internal media-link hosts are not allowed")


def _filename_from_response(url: str, disposition: str | None, content_type: str) -> str:
    filename = ""
    if disposition:
        encoded = re.search(r"filename\*=UTF-8''([^;]+)", disposition, re.I)
        plain = re.search(r'filename="?([^";]+)', disposition, re.I)
        filename = unquote(encoded.group(1)) if encoded else (plain.group(1) if plain else "")
    if not filename:
        filename = PurePosixPath(unquote(urlparse(url).path)).name
    if not filename:
        filename = "remote-media" + (mimetypes.guess_extension(content_type) or "")
    return re.sub(r"[^A-Za-z0-9._ -]+", "-", filename).strip(" .-")[:255] or "remote-media"


def download_remote_media(url: str) -> dict:
    """Download a bounded direct image/video link into a spooled temporary file."""
    current = url
    response = None
    client = httpx.Client(timeout=httpx.Timeout(30.0, connect=10.0), follow_redirects=False)
    try:
        for _ in range(MAX_REDIRECTS + 1):
            _validate_public_https_url(current)
            response = client.send(client.build_request("GET", current), stream=True)
            if response.status_code in (301, 302, 303, 307, 308):
                location = response.headers.get("location")
                response.close()
                if not location:
                    raise HTTPException(status_code=400, detail="The media link returned an invalid redirect")
                current = urljoin(current, location)
                continue
            break
        else:
            raise HTTPException(status_code=400, detail="The media link redirected too many times")
        if response is None or response.status_code >= 400:
            raise HTTPException(status_code=400, detail="The media link could not be downloaded")
        content_type = response.headers.get("content-type", "").split(";", 1)[0].strip().lower()
        if not (content_type.startswith("image/") or content_type.startswith("video/")):
            host = (urlparse(current).hostname or "").lower()
            if host.endswith("dropbox.com"):
                raise HTTPException(status_code=400, detail="Dropbox folder links require a connected Dropbox OAuth account")
            raise HTTPException(status_code=415, detail="The link must point directly to an image or video file")
        announced = int(response.headers.get("content-length") or 0)
        if announced > settings.STYLEHUB_MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail="The remote file exceeds the StyleHub upload limit")
        file_object = tempfile.SpooledTemporaryFile(max_size=8 * 1024**2, mode="w+b")
        total = 0
        for chunk in response.iter_bytes(CHUNK_SIZE):
            total += len(chunk)
            if total > settings.STYLEHUB_MAX_UPLOAD_BYTES:
                file_object.close()
                raise HTTPException(status_code=413, detail="The remote file exceeds the StyleHub upload limit")
            file_object.write(chunk)
        if not total:
            file_object.close()
            raise HTTPException(status_code=400, detail="The remote media file is empty")
        file_object.seek(0)
        return {
            "file": file_object,
            "filename": _filename_from_response(current, response.headers.get("content-disposition"), content_type),
            "content_type": content_type,
            "media_type": "video" if content_type.startswith("video/") else "image",
            "byte_size": total,
        }
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=400, detail="The media link could not be downloaded") from exc
    finally:
        if response is not None:
            response.close()
        client.close()


def dropbox_folder_name(url: str) -> str:
    parsed = urlparse(url)
    if not (parsed.hostname or "").lower().endswith("dropbox.com"):
        return ""
    parts = [unquote(part).strip() for part in parsed.path.split("/") if part]
    marker = next((index for index, part in enumerate(parts) if part.lower() == "fo"), -1)
    candidate = parts[-1] if marker >= 0 and len(parts) > marker + 3 else ""
    return re.sub(r'[^A-Za-z0-9._ -]+', '-', candidate).strip(" .-")[:100]


def _safe_dropbox_name(value: str) -> str:
    """Return a database-safe name supplied by Dropbox metadata or ZIP paths."""
    return re.sub(r'[^A-Za-z0-9._ -]+', '-', unquote(value or "")).strip(" .-")[:100]


def _dropbox_archive_name(disposition: str | None) -> str:
    """Read the shared folder name from Dropbox's ZIP response metadata."""
    if not disposition:
        return ""
    encoded = re.search(r"filename\*=UTF-8''([^;]+)", disposition, re.I)
    plain = re.search(r'filename="?([^";]+)', disposition, re.I)
    filename = unquote(encoded.group(1)) if encoded else (plain.group(1) if plain else "")
    filename = re.sub(r"\.zip$", "", filename.strip(), flags=re.I)
    return _safe_dropbox_name(filename)


def _dropbox_download_url(url: str) -> str:
    parsed = urlparse(url)
    query = dict(parse_qsl(parsed.query, keep_blank_values=True))
    query["dl"] = "1"
    return urlunparse(parsed._replace(query=urlencode(query)))


def download_dropbox_folder(url: str, progress: Callable[[dict], None] | None = None) -> dict:
    """Download a public Dropbox shared folder as ZIP and enumerate safe media entries."""
    parsed = urlparse(url)
    if not (parsed.hostname or "").lower().endswith("dropbox.com") or "/fo/" not in parsed.path:
        raise HTTPException(status_code=400, detail="Use a public Dropbox shared-folder link")
    current = _dropbox_download_url(url)
    response = None
    temp = tempfile.NamedTemporaryFile(prefix="stylehub-dropbox-", suffix=".zip", delete=False)
    temp_path = Path(temp.name)
    client = httpx.Client(timeout=httpx.Timeout(120.0, connect=15.0), follow_redirects=False)
    try:
        for _ in range(MAX_REDIRECTS + 1):
            _validate_public_https_url(current)
            response = client.send(client.build_request("GET", current), stream=True)
            if response.status_code in (301, 302, 303, 307, 308):
                location = response.headers.get("location")
                response.close()
                if not location:
                    raise HTTPException(status_code=400, detail="Dropbox returned an invalid redirect")
                current = urljoin(current, location)
                continue
            break
        if response is None or response.status_code >= 400:
            raise HTTPException(status_code=400, detail="The Dropbox folder could not be downloaded")
        announced = int(response.headers.get("content-length") or 0)
        if progress:
            progress({"phase": "downloading", "downloadedBytes": 0, "downloadTotalBytes": announced})
        total = 0
        for chunk in response.iter_bytes(CHUNK_SIZE):
            total += len(chunk)
            if total > MAX_FOLDER_DOWNLOAD_BYTES:
                raise HTTPException(status_code=413, detail="The Dropbox folder ZIP exceeds the 2 GB import limit")
            temp.write(chunk)
            if progress:
                progress({"phase": "downloading", "downloadedBytes": total, "downloadTotalBytes": announced})
        temp.close()
        if not zipfile.is_zipfile(temp_path):
            raise HTTPException(status_code=400, detail="Dropbox did not return a downloadable folder ZIP. Check that the link is public")
        archive_name = _dropbox_archive_name(response.headers.get("content-disposition"))
        with zipfile.ZipFile(temp_path) as archive:
            media = []
            expanded = 0
            for info in archive.infolist():
                if info.is_dir():
                    continue
                path = PurePosixPath(info.filename.replace("\\", "/"))
                if path.is_absolute() or ".." in path.parts:
                    continue
                mime_type = mimetypes.guess_type(path.name)[0] or ""
                if not (mime_type.startswith("image/") or mime_type.startswith("video/")):
                    continue
                expanded += info.file_size
                if expanded > MAX_FOLDER_EXPANDED_BYTES:
                    raise HTTPException(status_code=413, detail="The extracted Dropbox media exceeds the 4 GB import limit")
                media.append({"zip_name": info.filename, "parts": list(path.parts), "filename": path.name,
                              "byte_size": info.file_size, "content_type": mime_type,
                              "media_type": "video" if mime_type.startswith("video/") else "image"})
                if len(media) > MAX_FOLDER_FILES:
                    raise HTTPException(status_code=413, detail=f"Dropbox folder contains more than {MAX_FOLDER_FILES} media files")
        if not media:
            raise HTTPException(status_code=400, detail="No supported images or videos were found in the Dropbox folder")
        if progress:
            progress({"phase": "uploading", "completed": 0, "total": len(media), "folderName": archive_name})
        common_root = media[0]["parts"][0] if all(len(item["parts"]) > 1 and item["parts"][0] == media[0]["parts"][0] for item in media) else ""
        # Newer /scl/fo links contain an opaque identifier rather than the
        # visible folder name. Dropbox supplies that name on the ZIP response.
        selected_name = dropbox_folder_name(url) or archive_name
        for item in media:
            relative = item["parts"][1:] if common_root else item["parts"]
            if len(relative) > 1:
                item["style_name"] = _safe_dropbox_name(relative[0])
            else:
                # Root-level media belongs to the selected collection. If
                # Dropbox omitted all collection metadata, use the media's
                # own filename stem so a valid asset never cancels the import.
                item["style_name"] = selected_name or _safe_dropbox_name(common_root) or _safe_dropbox_name(PurePosixPath(item["filename"]).stem)
        return {"zip_path": str(temp_path), "folder_name": selected_name or common_root, "entries": media}
    except Exception:
        temp.close()
        temp_path.unlink(missing_ok=True)
        raise
    finally:
        if response is not None:
            response.close()
        client.close()
