"""Non-destructive StyleHub media editing followed by an atomic asset swap."""
from __future__ import annotations

from contextlib import contextmanager
from pathlib import Path
import shutil
import subprocess
import tempfile

from fastapi import HTTPException
from PIL import Image, ImageOps, UnidentifiedImageError

from config import settings
from services.stylehub_assets_service import get_asset_row, replace_asset_media
from services.stylehub_r2_service import build_object_key, delete_object, open_object, upload_file


@contextmanager
def _local_source(asset: dict):
    suffix = Path(asset["original_filename"]).suffix or (".mp4" if asset["media_type"] == "video" else ".img")
    temp = tempfile.NamedTemporaryFile(prefix="stylehub-edit-source-", suffix=suffix, delete=False)
    path = Path(temp.name)
    remote = None
    body = None
    try:
        if asset.get("object_key"):
            body = open_object(asset["object_key"])["Body"]
            shutil.copyfileobj(body, temp, length=1024 * 1024)
        else:
            from services.stylehub_remote_import_service import download_remote_media
            remote = download_remote_media(asset["external_url"])
            shutil.copyfileobj(remote["file"], temp, length=1024 * 1024)
        temp.close()
        yield path
    finally:
        try:
            temp.close()
        finally:
            if body is not None:
                body.close()
            if remote is not None:
                remote["file"].close()
            path.unlink(missing_ok=True)


def _store_replacement(asset: dict, output_path: Path, filename: str, mime_type: str) -> dict:
    byte_size = output_path.stat().st_size
    if not byte_size:
        raise HTTPException(status_code=422, detail="The edited media file is empty")
    if byte_size > settings.STYLEHUB_MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="The edited media exceeds the StyleHub upload limit")
    new_key = build_object_key(asset["style_number"], filename)
    with output_path.open("rb") as output:
        upload_file(new_key, output, mime_type)
    try:
        saved = replace_asset_media(
            asset["id"], object_key=new_key, filename=filename,
            mime_type=mime_type, byte_size=byte_size,
        )
    except Exception:
        delete_object(new_key)
        raise
    old_key = asset.get("object_key")
    if old_key and old_key != new_key:
        try:
            delete_object(old_key)
        except HTTPException:
            # The new object is already the durable database target. A later
            # storage cleanup may remove the orphan, but the edit must remain usable.
            pass
    return saved


def crop_asset_image(asset_id: str, *, left: float, top: float,
                     width: float, height: float) -> dict:
    asset = get_asset_row(asset_id)
    if asset["media_type"] != "image":
        raise HTTPException(status_code=400, detail="Only image assets can be cropped")
    if width <= 0 or height <= 0 or left < 0 or top < 0 or left + width > 1 or top + height > 1:
        raise HTTPException(status_code=400, detail="Crop area must stay inside the image")

    suffix = Path(asset["original_filename"]).suffix.lower()
    if suffix in {".jpg", ".jpeg"}:
        output_suffix, mime_type, image_format = ".jpg", "image/jpeg", "JPEG"
    elif suffix == ".webp":
        output_suffix, mime_type, image_format = ".webp", "image/webp", "WEBP"
    else:
        output_suffix, mime_type, image_format = ".png", "image/png", "PNG"
    filename = f"{Path(asset['original_filename']).stem}-cropped{output_suffix}"

    with _local_source(asset) as source_path:
        output = tempfile.NamedTemporaryFile(prefix="stylehub-crop-", suffix=output_suffix, delete=False)
        output_path = Path(output.name)
        output.close()
        try:
            try:
                with Image.open(source_path) as source:
                    image = ImageOps.exif_transpose(source)
                    x1 = max(0, min(image.width - 1, round(image.width * left)))
                    y1 = max(0, min(image.height - 1, round(image.height * top)))
                    x2 = max(x1 + 1, min(image.width, round(image.width * (left + width))))
                    y2 = max(y1 + 1, min(image.height, round(image.height * (top + height))))
                    cropped = image.crop((x1, y1, x2, y2))
                    if image_format == "JPEG" and cropped.mode not in {"RGB", "L"}:
                        cropped = cropped.convert("RGB")
                    options = {"quality": 95, "optimize": True} if image_format in {"JPEG", "WEBP"} else {"optimize": True}
                    cropped.save(output_path, format=image_format, **options)
            except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
                raise HTTPException(status_code=422, detail="The image could not be cropped") from exc
            return _store_replacement(asset, output_path, filename, mime_type)
        finally:
            output_path.unlink(missing_ok=True)


def trim_asset_video(asset_id: str, *, start: float, end: float) -> dict:
    asset = get_asset_row(asset_id)
    if asset["media_type"] != "video":
        raise HTTPException(status_code=400, detail="Only video assets can be trimmed")
    duration = end - start
    if start < 0 or duration < 0.1:
        raise HTTPException(status_code=400, detail="Choose a video segment of at least 0.1 seconds")
    if duration > 3600:
        raise HTTPException(status_code=400, detail="A trimmed video cannot exceed one hour")
    try:
        import imageio_ffmpeg
        ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    except (ImportError, RuntimeError) as exc:
        raise HTTPException(status_code=503, detail="Video trimming is not available on this server") from exc

    filename = f"{Path(asset['original_filename']).stem}-trimmed.mp4"
    with _local_source(asset) as source_path:
        output = tempfile.NamedTemporaryFile(prefix="stylehub-trim-", suffix=".mp4", delete=False)
        output_path = Path(output.name)
        output.close()
        try:
            command = [
                ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
                "-ss", f"{start:.3f}", "-i", str(source_path), "-t", f"{duration:.3f}",
                "-map", "0:v:0", "-map", "0:a?", "-c:v", "libx264",
                "-preset", "veryfast", "-crf", "20", "-c:a", "aac",
                "-movflags", "+faststart", str(output_path),
            ]
            try:
                subprocess.run(
                    command, check=True, capture_output=True, text=True,
                    timeout=min(900, max(120, int(duration * 5))),
                )
            except subprocess.TimeoutExpired as exc:
                raise HTTPException(status_code=504, detail="Video trimming took too long") from exc
            except subprocess.CalledProcessError as exc:
                message = (exc.stderr or "").strip().splitlines()
                detail = message[-1][:300] if message else "The video could not be trimmed"
                raise HTTPException(status_code=422, detail=detail) from exc
            return _store_replacement(asset, output_path, filename, "video/mp4")
        finally:
            output_path.unlink(missing_ok=True)
