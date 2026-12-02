"""Canva Connect API service for StyleHub.

Handles secure token retrieval, R2/External asset binary retrieval,
asset upload to Canva Connect API, bounded polling, and mapping persistence.
Credentials stay strictly on the backend and are never logged or exposed.
"""
from __future__ import annotations

import base64
import json
import logging
import os
from datetime import datetime, timezone
from pathlib import Path
import time
import urllib.request
import urllib.error
import urllib.parse

from fastapi import HTTPException
from config import settings
from database import get_db
from services.stylehub_assets_service import get_asset_row
from services.stylehub_r2_service import get_r2_client

logger = logging.getLogger(__name__)

CANVA_API_BASE_URL = "https://api.canva.com/rest/v1"
CANVA_TOKEN_URL = f"{CANVA_API_BASE_URL}/oauth/token"


def init_canva_schema() -> None:
    """Initialize SQLite table for tracking StyleHub â†” Canva asset mappings."""
    with get_db() as conn:
        # Check if table exists and has stylehub_asset_id column
        cursor = conn.execute("PRAGMA table_info(canva_asset_mappings)")
        columns = [row["name"] for row in cursor.fetchall()]
        
        if columns and "stylehub_asset_id" not in columns:
            # Drop obsolete table schema from prior draft iteration
            conn.execute("DROP TABLE IF EXISTS canva_asset_mappings")

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS canva_asset_mappings (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                stylehub_asset_id TEXT NOT NULL UNIQUE,
                canva_asset_id TEXT,
                canva_job_id TEXT,
                status TEXT NOT NULL,
                error TEXT,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            """
        )
        conn.execute(
            """
            CREATE INDEX IF NOT EXISTS idx_canva_asset_mappings_asset_id
            ON canva_asset_mappings(stylehub_asset_id);
            """
        )


def _canva_token_paths() -> list[Path]:
    """Known local token file locations, ordered from most to least specific."""
    backend_dir = Path(__file__).resolve().parent.parent
    return [
        backend_dir / "canva_token.json",
        backend_dir.parent / "canva_token.json",
        Path.cwd() / "backend" / "canva_token.json",
        Path.cwd() / "canva_token.json",
    ]


def _load_canva_token_file() -> tuple[dict, Path | None]:
    for p in _canva_token_paths():
        if p.exists():
            try:
                with open(p, "r", encoding="utf-8") as f:
                    data = json.load(f)
                if isinstance(data, dict):
                    return data, p
            except Exception as e:
                logger.error("Failed to read Canva token file at %s: %s", p, type(e).__name__)
    return {}, None


def _save_canva_token_file(path: Path, data: dict) -> None:
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=4)
        f.write("\n")


def _get_canva_access_token() -> str:
    """Retrieve Canva access token securely from configuration or backend token file."""
    if getattr(settings, "CANVA_ACCESS_TOKEN", "").strip():
        return settings.CANVA_ACCESS_TOKEN.strip()

    data, _path = _load_canva_token_file()
    token = data.get("access_token")
    if token and isinstance(token, str):
        return token.strip()

    raise HTTPException(
        status_code=500,
        detail="Canva access token is not configured on the backend.",
    )


def _refresh_canva_access_token() -> str:
    """Refresh Canva access token using the backend token file, then persist it."""
    if getattr(settings, "CANVA_ACCESS_TOKEN", "").strip():
        raise HTTPException(
            status_code=401,
            detail="Canva access token from environment is invalid. Update CANVA_ACCESS_TOKEN.",
        )

    token_data, token_path = _load_canva_token_file()
    refresh_token = str(token_data.get("refresh_token") or "").strip()
    client_id = str(token_data.get("client_id") or "").strip()
    client_secret = str(token_data.get("client_secret") or "").strip()
    if not token_path or not refresh_token or not client_id or not client_secret:
        raise HTTPException(
            status_code=401,
            detail="Canva token is invalid and refresh credentials are missing.",
        )

    credentials = base64.b64encode(f"{client_id}:{client_secret}".encode("utf-8")).decode("ascii")
    body = urllib.parse.urlencode({
        "grant_type": "refresh_token",
        "refresh_token": refresh_token,
    }).encode("utf-8")
    req = urllib.request.Request(
        CANVA_TOKEN_URL,
        data=body,
        headers={
            "Authorization": f"Basic {credentials}",
            "Content-Type": "application/x-www-form-urlencoded",
            "Accept": "application/json",
        },
        method="POST",
    )

    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            refreshed = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        err_msg = f"HTTP {e.code}"
        try:
            err_data = json.loads(e.read().decode("utf-8"))
            err_msg = err_data.get("message") or err_data.get("error_description") or err_data.get("error") or err_msg
        except Exception:
            pass
        logger.error("Canva token refresh failed: %s", err_msg)
        raise HTTPException(status_code=401, detail=f"Canva token refresh failed: {err_msg}") from e
    except urllib.error.URLError as e:
        logger.error("Network error refreshing Canva token: %s", e.reason)
        raise HTTPException(status_code=502, detail=f"Network error refreshing Canva token: {e.reason}") from e

    new_access_token = str(refreshed.get("access_token") or "").strip()
    if not new_access_token:
        raise HTTPException(status_code=502, detail="Canva token refresh returned no access token.")

    token_data.update(refreshed)
    _save_canva_token_file(token_path, token_data)
    return new_access_token


def get_canva_asset_mapping(stylehub_asset_id: str) -> dict | None:
    """Fetch existing Canva mapping for a StyleHub asset ID."""
    init_canva_schema()
    with get_db() as conn:
        row = conn.execute(
            "SELECT * FROM canva_asset_mappings WHERE stylehub_asset_id = ?",
            (stylehub_asset_id,),
        ).fetchone()
        if row:
            return dict(row)
    return None


def save_canva_asset_mapping(
    stylehub_asset_id: str,
    canva_asset_id: str | None,
    canva_job_id: str | None,
    status: str,
    error: str | None = None,
) -> dict:
    """Upsert Canva asset mapping record."""
    init_canva_schema()
    now = datetime.now(timezone.utc).isoformat()
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO canva_asset_mappings (stylehub_asset_id, canva_asset_id, canva_job_id, status, error, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(stylehub_asset_id) DO UPDATE SET
                canva_asset_id = excluded.canva_asset_id,
                canva_job_id = excluded.canva_job_id,
                status = excluded.status,
                error = excluded.error,
                updated_at = excluded.updated_at
            """,
            (stylehub_asset_id, canva_asset_id, canva_job_id, status, error, now, now),
        )
    return get_canva_asset_mapping(stylehub_asset_id) or {}


def retrieve_asset_bytes(asset_id: str) -> tuple[bytes, str]:
    """Retrieve raw binary bytes and filename for a StyleHub asset.
    
    Reuses existing R2 service for R2 assets and HTTP download for external/Shopify assets.
    """
    asset = get_asset_row(asset_id)
    filename = asset.get("original_filename") or f"{asset_id}.png"
    
    # 1. R2-backed asset
    object_key = asset.get("object_key")
    if object_key:
        try:
            r2_client = get_r2_client()
            response = r2_client.get_object(
                Bucket=settings.CLOUDFLARE_BUCKET_NAME,
                Key=object_key,
            )
            file_bytes = response["Body"].read()
            if not file_bytes:
                raise HTTPException(status_code=400, detail="Retrieved asset file is empty")
            return file_bytes, filename
        except HTTPException:
            raise
        except Exception as e:
            logger.error("Error reading asset %s from R2: %s", asset_id, type(e).__name__)
            raise HTTPException(status_code=502, detail="Failed to retrieve asset media from R2 storage")

    # 2. External URL or Shopify asset
    external_url = asset.get("external_url")
    if external_url:
        try:
            req = urllib.request.Request(
                external_url,
                headers={"User-Agent": "Mozilla/5.0 (StyleHub/1.0)"},
            )
            with urllib.request.urlopen(req, timeout=30) as resp:
                file_bytes = resp.read()
                if not file_bytes:
                    raise HTTPException(status_code=400, detail="Downloaded external asset is empty")
                return file_bytes, filename
        except Exception as e:
            logger.error("Error downloading external asset %s: %s", asset_id, type(e).__name__)
            raise HTTPException(status_code=502, detail="Failed to download external asset media from remote URL")

    raise HTTPException(status_code=404, detail="No media storage key or URL found for this asset")


def verify_canva_asset_exists(canva_asset_id: str) -> bool:
    """Verify whether a Canva asset still exists in Canva via GET /rest/v1/assets/{assetId}.
    
    Returns:
        True: Asset exists (HTTP 200).
        False: Asset does not exist (HTTP 404 with asset_not_found).
        
    Raises:
        HTTPException: For HTTP 401, 403, 429, or 5xx, or network errors.
        These are NOT treated as deletion.
    """
    access_token = _get_canva_access_token()
    url = f"{CANVA_API_BASE_URL}/assets/{canva_asset_id}"
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {access_token}",
            "Accept": "application/json",
        },
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            if resp.status == 200:
                return True
            return False
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return False
        # Do NOT treat 401, 403, 429, or 5xx as deletion
        err_msg = f"HTTP {e.code}"
        try:
            err_data = json.loads(e.read().decode("utf-8"))
            err_msg = err_data.get("message") or err_data.get("code") or err_msg
        except Exception:
            pass
        logger.error("Canva asset existence check failed for %s: %s", canva_asset_id, err_msg)
        raise HTTPException(
            status_code=502 if e.code >= 500 else e.code,
            detail=f"Failed to verify Canva asset: {err_msg}",
        )
    except urllib.error.URLError as e:
        logger.error("Network error verifying Canva asset %s: %s", canva_asset_id, e.reason)
        raise HTTPException(status_code=502, detail=f"Network error connecting to Canva: {e.reason}")
    except Exception as e:
        if isinstance(e, HTTPException):
            raise
        logger.error("Unexpected error verifying Canva asset %s: %s", canva_asset_id, type(e).__name__)
        raise HTTPException(status_code=500, detail=f"Unexpected error verifying Canva asset: {str(e)}")


def send_asset_to_canva(
    asset_id: str,
    max_poll_seconds: int = 30,
    poll_interval: float = 1.5,
) -> dict:
    """Upload a StyleHub asset to Canva Connect API using the verified token flow.
    
    Checks existing mapping for idempotency and verifies Canva asset existence.
    Sends binary data to POST /rest/v1/asset-uploads with Asset-Upload-Metadata header.
    Polls GET /rest/v1/asset-uploads/{job_id} until completion or timeout.
    Updates database mapping and returns result dict.
    """
    init_canva_schema()

    # Idempotency check: if mapping already exists and was successful, verify with Canva
    existing = get_canva_asset_mapping(asset_id)
    if existing and existing.get("status") == "success" and existing.get("canva_asset_id"):
        canva_asset_id = existing["canva_asset_id"]
        try:
            asset_exists = verify_canva_asset_exists(canva_asset_id)
        except HTTPException as e:
            # Do NOT treat 401, 403, 429, or 5xx as deletion. Do NOT re-upload.
            asset_info = get_asset_row(asset_id)
            return {
                "asset_id": asset_id,
                "canva_asset_id": canva_asset_id,
                "status": "failed",
                "filename": asset_info.get("original_filename") or f"{asset_id}.png",
                "error": f"Failed to verify Canva asset: {e.detail}",
            }
        except Exception as e:
            asset_info = get_asset_row(asset_id)
            return {
                "asset_id": asset_id,
                "canva_asset_id": canva_asset_id,
                "status": "failed",
                "filename": asset_info.get("original_filename") or f"{asset_id}.png",
                "error": f"Failed to verify Canva asset: {str(e)}",
            }

        if asset_exists:
            asset_info = get_asset_row(asset_id)
            return {
                "asset_id": asset_id,
                "canva_asset_id": canva_asset_id,
                "status": "already_exists",
                "filename": asset_info.get("original_filename") or f"{asset_id}.png",
                "error": None,
            }
        else:
            logger.info(
                "Canva asset %s was deleted or not found (stale mapping for %s). Re-uploading to Canva...",
                canva_asset_id,
                asset_id,
            )

    # Retrieve raw binary data
    file_bytes, filename = retrieve_asset_bytes(asset_id)
    access_token = _get_canva_access_token()

    # Prepare Asset-Upload-Metadata header (JSON string: {"name_base64": "<b64_filename>"})
    filename_b64 = base64.b64encode(filename.encode("utf-8")).decode("utf-8")
    metadata_json = json.dumps({"name_base64": filename_b64})
    upload_url = f"{CANVA_API_BASE_URL}/asset-uploads"

    def make_upload_request(token: str) -> urllib.request.Request:
        return urllib.request.Request(
            upload_url,
            data=file_bytes,
            headers={
                "Authorization": f"Bearer {token}",
                "Content-Type": "application/octet-stream",
                "Asset-Upload-Metadata": metadata_json,
            },
            method="POST",
        )

    job_id = None
    try:
        for attempt in range(2):
            try:
                with urllib.request.urlopen(make_upload_request(access_token), timeout=30) as resp:
                    body = json.loads(resp.read().decode("utf-8"))
                    job_data = body.get("job", {})
                    job_id = job_data.get("id")
                    if not job_id:
                        raise ValueError("No job ID returned in Canva upload response")
                    save_canva_asset_mapping(asset_id, None, job_id, "in_progress")
                    break
            except urllib.error.HTTPError as e:
                if e.code == 401 and attempt == 0:
                    access_token = _refresh_canva_access_token()
                    continue
                raise
    except urllib.error.HTTPError as e:
        err_msg = "Canva API error"
        try:
            err_data = json.loads(e.read().decode("utf-8"))
            err_msg = err_data.get("message") or err_data.get("code") or err_msg
        except Exception:
            err_msg = f"HTTP {e.code}"
        save_canva_asset_mapping(asset_id, None, None, "failed", error=err_msg)
        return {
            "asset_id": asset_id,
            "canva_asset_id": None,
            "status": "failed",
            "filename": filename,
            "error": f"Canva upload request failed: {err_msg}",
        }
    except Exception as e:
        save_canva_asset_mapping(asset_id, None, None, "failed", error=str(e))
        return {
            "asset_id": asset_id,
            "canva_asset_id": None,
            "status": "failed",
            "filename": filename,
            "error": f"Canva upload request failed: {str(e)}",
        }

    # Bounded polling
    poll_url = f"{CANVA_API_BASE_URL}/asset-uploads/{job_id}"
    start_time = time.time()

    while (time.time() - start_time) < max_poll_seconds:
        poll_req = urllib.request.Request(
            poll_url,
            headers={
                "Authorization": f"Bearer {access_token}",
            },
        )
        try:
            with urllib.request.urlopen(poll_req, timeout=15) as resp:
                poll_body = json.loads(resp.read().decode("utf-8"))
                job_info = poll_body.get("job", {})
                status = job_info.get("status")

                if status == "success":
                    asset_data = job_info.get("asset", {})
                    canva_asset_id = asset_data.get("id")
                    if not canva_asset_id:
                        raise ValueError("Canva reported success but returned no asset ID")

                    save_canva_asset_mapping(asset_id, canva_asset_id, job_id, "success")
                    return {
                        "asset_id": asset_id,
                        "canva_asset_id": canva_asset_id,
                        "status": "success",
                        "filename": filename,
                        "error": None,
                    }

                elif status == "failed":
                    err_info = job_info.get("error", {})
                    err_text = err_info.get("message") or err_info.get("code") or "Canva asset processing failed"
                    save_canva_asset_mapping(asset_id, None, job_id, "failed", error=err_text)
                    return {
                        "asset_id": asset_id,
                        "canva_asset_id": None,
                        "status": "failed",
                        "filename": filename,
                        "error": err_text,
                    }
        except urllib.error.HTTPError as e:
            logger.warning("HTTP error polling Canva job %s: %s", job_id, e.code)
        except Exception as e:
            logger.warning("Error polling Canva job %s: %s", job_id, type(e).__name__)

        time.sleep(poll_interval)

    # Polling timed out
    timeout_msg = f"Canva asset upload job timed out after {max_poll_seconds} seconds"
    save_canva_asset_mapping(asset_id, None, job_id, "failed", error=timeout_msg)
    return {
        "asset_id": asset_id,
        "canva_asset_id": None,
        "status": "failed",
        "filename": filename,
        "error": timeout_msg,
    }


def list_canva_designs(continuation: str | None = None) -> dict:
    """Retrieve user's Canva designs via GET /rest/v1/designs.

    Requires design:meta:read scope. If the saved access token has expired,
    refresh it once on the backend and retry the request.
    """
    url = f"{CANVA_API_BASE_URL}/designs"
    if continuation:
        url += f"?continuation={urllib.parse.quote(continuation)}"

    def make_request(token: str) -> urllib.request.Request:
        return urllib.request.Request(
            url,
            headers={
                "Authorization": f"Bearer {token}",
                "Accept": "application/json",
            },
            method="GET",
        )

    access_token = _get_canva_access_token()
    for attempt in range(2):
        try:
            with urllib.request.urlopen(make_request(access_token), timeout=15) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                raw_items = data.get("items", [])
                parsed_items = []
                for item in raw_items:
                    urls = item.get("urls") or {}
                    parsed_items.append({
                        "design_id": item.get("id") or "",
                        "title": item.get("title") or "Untitled Design",
                        "design_types": item.get("design_types") or [],
                        "thumbnail": item.get("thumbnail"),
                        "edit_url": urls.get("edit_url"),
                        "view_url": urls.get("view_url"),
                        "created_at": item.get("created_at"),
                        "updated_at": item.get("updated_at"),
                        "page_count": item.get("page_count"),
                    })
                return {
                    "items": parsed_items,
                    "continuation": data.get("continuation"),
                }
        except urllib.error.HTTPError as e:
            if e.code == 401 and attempt == 0:
                access_token = _refresh_canva_access_token()
                continue
            err_msg = f"Canva designs request failed: HTTP {e.code}"
            try:
                err_data = json.loads(e.read().decode("utf-8"))
                err_msg = err_data.get("message") or err_data.get("code") or err_msg
            except Exception:
                pass
            logger.error("Error fetching Canva designs: HTTP %s (%s)", e.code, err_msg)
            raise HTTPException(
                status_code=502 if e.code >= 500 else e.code,
                detail=f"Canva API error: {err_msg}",
            )
        except urllib.error.URLError as e:
            logger.error("Network error fetching Canva designs: %s", e.reason)
            raise HTTPException(status_code=502, detail=f"Network error connecting to Canva: {e.reason}")
        except Exception as e:
            if isinstance(e, HTTPException):
                raise
            logger.error("Unexpected error fetching Canva designs: %s", type(e).__name__)
            raise HTTPException(status_code=500, detail=f"Unexpected error fetching Canva designs: {str(e)}")

    raise HTTPException(status_code=401, detail="Canva access token is invalid.")


def get_canva_design(design_id: str) -> dict:
    """Retrieve one Canva design for server-side destination validation."""
    clean_id = str(design_id or "").strip()
    if not clean_id or len(clean_id) > 200:
        raise HTTPException(status_code=400, detail="Invalid Canva design ID")
    url = f"{CANVA_API_BASE_URL}/designs/{urllib.parse.quote(clean_id, safe='')}"

    def make_request(token: str) -> urllib.request.Request:
        return urllib.request.Request(
            url,
            headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
            method="GET",
        )

    access_token = _get_canva_access_token()
    for attempt in range(2):
        try:
            with urllib.request.urlopen(make_request(access_token), timeout=15) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
                design = payload.get("design") if isinstance(payload, dict) else None
                if not isinstance(design, dict):
                    design = payload
                if not isinstance(design, dict) or str(design.get("id") or "") != clean_id:
                    raise HTTPException(status_code=502, detail="Canva returned an invalid design response")
                urls = design.get("urls") or {}
                return {
                    "design_id": clean_id,
                    "title": design.get("title") or "Untitled Design",
                    "design_types": design.get("design_types") or [],
                    "edit_url": urls.get("edit_url"),
                    "view_url": urls.get("view_url"),
                }
        except urllib.error.HTTPError as exc:
            if exc.code == 401 and attempt == 0:
                access_token = _refresh_canva_access_token()
                continue
            if exc.code == 404:
                raise HTTPException(status_code=404, detail="Canva destination design not found") from exc
            raise HTTPException(
                status_code=502 if exc.code >= 500 else exc.code,
                detail="Unable to validate Canva destination design",
            ) from exc
        except urllib.error.URLError as exc:
            raise HTTPException(status_code=502, detail="Unable to reach Canva to validate the destination") from exc
        except (ValueError, TypeError) as exc:
            raise HTTPException(status_code=502, detail="Canva returned an invalid design response") from exc
    raise HTTPException(status_code=401, detail="Canva access token is invalid.")


def send_multiple_assets_to_canva(asset_ids: list[str]) -> dict:
    """Send multiple StyleHub assets to Canva sequentially with idempotency.
    
    Safe per-asset processing: partial failure of one asset does not abort the remaining assets.
    """
    results: list[dict] = []
    succeeded = 0
    failed = 0

    for aid in asset_ids:
        try:
            res = send_asset_to_canva(aid)
            results.append(res)
            if res.get("status") in ("success", "already_exists"):
                succeeded += 1
            else:
                failed += 1
        except Exception as e:
            logger.error("Unhandled error processing asset %s for Canva: %s", aid, e)
            results.append({
                "asset_id": aid,
                "canva_asset_id": None,
                "status": "failed",
                "filename": f"{aid}.png",
                "error": str(e),
            })
            failed += 1

    return {
        "total": len(asset_ids),
        "succeeded": succeeded,
        "failed": failed,
        "results": results,
    }



