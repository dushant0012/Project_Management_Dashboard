from __future__ import annotations

import re
import time

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from typing import Optional

from auth import get_current_user
import authz
from database import get_db
from services.drive_access import check_connection_access
from services.google_drive_service import extract_folder_id, get_file_metadata, get_connection_status, get_user_drive_service

router = APIRouter(
    prefix="/api/v1/drive/connections",
    tags=["drive-connections"],
    dependencies=[Depends(authz.require_permission(authz.TOOLS_USE))],
)


class DriveConnectionCreate(BaseModel):
    label: str
    folder_url: str
    viewer_emails: Optional[str] = "*"
    editor_emails: Optional[str] = "*"


class DriveConnectionUpdate(BaseModel):
    label: str
    folder_url: str
    viewer_emails: Optional[str] = "*"
    editor_emails: Optional[str] = "*"


def _slugify(label: str) -> str:
    clean = re.sub(r"[^a-zA-Z0-9]+", "-", label.strip().lower()).strip("-")
    return clean or "drive-connection"


def _fetch_connection(connection_key: str) -> dict:
    with get_db() as conn:
        row = conn.execute(
            "SELECT * FROM drive_connections WHERE connection_key = ?",
            (connection_key,),
        ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Drive connection not found")
    return dict(row)


def _ensure_folder_accessible(folder_url: str, service=None) -> dict:
    """Resolve + validate a folder URL via the Drive API. Raises on failure."""
    folder_id = extract_folder_id(folder_url)
    try:
        meta = get_file_metadata(folder_id, service=service)
    except Exception as e:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Could not read the folder from Google Drive. Make sure you have shared "
                f"this folder with the service account email (share dialog > add the email "
                f"shown in the UI). {e}"
            ),
        )
    if not meta.get("fileName"):
        raise HTTPException(status_code=400, detail="Could not read folder metadata from Google Drive")
    return {"folderId": folder_id, "name": meta["fileName"]}


@router.get("")
def list_drive_connections(user: dict = Depends(get_current_user)):
    """Return every connection the current user may view."""
    with get_db() as conn:
        rows = conn.execute("SELECT * FROM drive_connections WHERE is_active = 1 ORDER BY label ASC").fetchall()
    result = []
    for row in rows:
        row_dict = dict(row)
        try:
            check_connection_access(row_dict, user, need_edit=False)
            result.append(row_dict)
        except HTTPException:
            continue
    return result


@router.get("/resolve")
async def resolve_drive_folder(
    url: str = Query(..., description="Google Drive folder URL or ID"),
    user: dict = Depends(get_current_user),
):
    """Resolve a Drive folder URL/ID to a normalized folder id + name."""
    try:
        user_service = get_user_drive_service(int(user["id"])) if user.get("id") else None
        resolved = _ensure_folder_accessible(url, service=user_service)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Failed to resolve Drive folder: {e}")
    return resolved


@router.get("/service-account-email")
async def drive_service_account_email(user: dict = Depends(get_current_user)):
    """Expose the credential email users must share their folders with."""
    status = get_connection_status()
    return {
        "connected": status.get("connected", False),
        "serviceAccountEmail": status.get("serviceAccountEmail"),
        "details": status.get("details"),
    }


@router.get("/{connection_key}")
async def get_drive_connection(connection_key: str, user: dict = Depends(get_current_user)):
    row_dict = _fetch_connection(connection_key)
    check_connection_access(row_dict, user, need_edit=False)
    return row_dict


@router.post("")
def create_drive_connection(
    data: DriveConnectionCreate,
    user: dict = Depends(get_current_user),
):
    if not data.label.strip():
        raise HTTPException(status_code=400, detail="Label is required")
    if not data.folder_url.strip():
        raise HTTPException(status_code=400, detail="Drive folder link is required")

    user_service = get_user_drive_service(int(user["id"])) if user.get("id") else None
    resolved = _ensure_folder_accessible(data.folder_url, service=user_service)

    connection_key = f"{_slugify(data.label)}-{int(time.time())}"
    with get_db(write=True) as conn:
        conn.execute(
            """
            INSERT INTO drive_connections
                (connection_key, label, folder_url, folder_id, owner_user_id, viewer_emails, editor_emails)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                connection_key,
                data.label.strip(),
                data.folder_url.strip(),
                resolved["folderId"],
                int(user.get("id") or 0),
                data.viewer_emails.strip() if data.viewer_emails else "*",
                data.editor_emails.strip() if data.editor_emails else "*",
            ),
        )
    return _fetch_connection(connection_key)


@router.put("/{connection_key}")
def update_drive_connection(
    connection_key: str,
    data: DriveConnectionUpdate,
    user: dict = Depends(get_current_user),
):
    row_dict = _fetch_connection(connection_key)
    if user.get("role") != "admin" and int(user.get("id") or 0) != int(row_dict.get("owner_user_id") or 0):
        raise HTTPException(status_code=403, detail="Only the owner or an admin can edit this connection")

    if not data.label.strip() or not data.folder_url.strip():
        raise HTTPException(status_code=400, detail="Label and Drive folder link are required")

    user_service = get_user_drive_service(int(user["id"])) if user.get("id") else None
    resolved = _ensure_folder_accessible(data.folder_url, service=user_service)

    with get_db(write=True) as conn:
        conn.execute(
            """
            UPDATE drive_connections
            SET label = ?, folder_url = ?, folder_id = ?, viewer_emails = ?, editor_emails = ?
            WHERE connection_key = ?
            """,
            (
                data.label.strip(),
                data.folder_url.strip(),
                resolved["folderId"],
                data.viewer_emails.strip() if data.viewer_emails else "*",
                data.editor_emails.strip() if data.editor_emails else "*",
                connection_key,
            ),
        )
    return _fetch_connection(connection_key)


@router.delete("/{connection_key}")
def delete_drive_connection(connection_key: str, user: dict = Depends(get_current_user)):
    row_dict = _fetch_connection(connection_key)
    if user.get("role") != "admin" and int(user.get("id") or 0) != int(row_dict.get("owner_user_id") or 0):
        raise HTTPException(status_code=403, detail="Only the owner or an admin can delete this connection")

    with get_db(write=True) as conn:
        conn.execute("DELETE FROM drive_connections WHERE connection_key = ?", (connection_key,))
    return {"ok": True}
