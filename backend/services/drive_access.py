"""
Drive connection access control.

Mirrors the named-sheet permission model (custom_google_sheets): a drive
connection row stores `viewer_emails` and `editor_emails` (comma separated,
with "*" meaning "anyone with standard section access"). Owners and admins
always pass. These helpers are shared by the connection CRUD routes and the
file/folder mutation routes so uploads are gated per connection.
"""
from typing import List, Optional

from fastapi import HTTPException

from auth import check_section_access


def _emails(value: Optional[str]) -> List[str]:
    if not value:
        return []
    return [e.strip().lower() for e in value.split(",") if e.strip()]


def check_connection_access(conn: dict, user: dict, need_edit: bool = False) -> None:
    """Raise 403 unless the user may view (or edit, if need_edit) the connection."""
    if int(conn.get("is_active") or 1) != 1:
        raise HTTPException(
            status_code=403,
            detail="Access denied: this Drive connection has been disconnected",
        )

    if user.get("role") == "admin":
        return

    owner_id = int(conn.get("owner_user_id") or 0)
    user_id = int(user.get("id") or 0)
    if owner_id and user_id and owner_id == user_id:
        return

    user_email = (user.get("email") or "").strip().lower()
    editors = _emails(conn.get("editor_emails"))
    viewers = _emails(conn.get("viewer_emails"))

    if need_edit:
        if user_email and user_email in editors:
            return
        if "*" in editors:
            if check_section_access(user, "drive", need_edit=True):
                return
        raise HTTPException(
            status_code=403,
            detail="Access denied: you do not have edit permission for this Drive folder",
        )

    if user_email and (user_email in editors or user_email in viewers):
        return
    if "*" in editors or "*" in viewers:
        if check_section_access(user, "drive", need_edit=False):
            return
    raise HTTPException(
        status_code=403,
        detail="Access denied: you do not have permission to view this Drive folder",
    )
