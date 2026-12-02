"""Master Template shared settings.

What a Master editor changes on the Master Template screen (column setup,
widths, pins, page size, table look) is saved here once for everyone.
Products and Collection read it: a person's own later change still wins for
them until the Master changes again, or until they press "Use Master layout".

Stored in ``user_preferences`` under user_id 0 with a ``master:`` key prefix.
"""
import json
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from auth import check_section_access, get_current_user
from database import get_user_db

router = APIRouter(prefix="/api/master-template", tags=["master-template"])

MASTER_USER_ID = 0
SHARED_KEYS = {
    "products.columns",
    "products.columnWidths",
    "products.additionalPinnedColumns",
    "products.allPageSize",
    "master.look",
    "audit.look",  # the Audit Template look: every page linked to the Audit Template shows it
    "master.filters",
    "master.productColumns",
}
_MAX_BYTES = 200_000


class SharedUpdate(BaseModel):
    value: Any = None


def can_edit_master(user: dict) -> bool:
    return user.get("role") == "admin" or check_section_access(user, "products", need_edit=True)


def can_edit_audit(user: dict) -> bool:
    return user.get("role") == "admin" or check_section_access(user, "audit", need_edit=True)


@router.get("/shared")
def get_shared(user: dict = Depends(get_current_user)):
    with get_user_db() as conn:
        rows = conn.execute(
            "SELECT pref_key, pref_value, updated_at FROM user_preferences WHERE user_id = ? AND pref_key LIKE 'master:%'",
            (MASTER_USER_ID,),
        ).fetchall()
    values: dict[str, dict] = {}
    for row in rows:
        key = row["pref_key"][len("master:"):]
        if key not in SHARED_KEYS:
            continue
        try:
            values[key] = {"value": json.loads(row["pref_value"]), "updated_at": row["updated_at"]}
        except (TypeError, ValueError):
            continue
    return {"values": values, "can_edit": can_edit_master(user), "can_edit_audit": can_edit_audit(user)}


@router.put("/shared/{key}")
def set_shared(key: str, data: SharedUpdate, user: dict = Depends(get_current_user)):
    if key not in SHARED_KEYS:
        raise HTTPException(status_code=404, detail="Unknown Master setting")
    if key.startswith("audit."):
        if not can_edit_audit(user):
            raise HTTPException(status_code=403, detail="Only Audit Template editors can change the shared look")
    elif not can_edit_master(user):
        raise HTTPException(status_code=403, detail="Only Master Template editors can change the shared layout")
    encoded = json.dumps(data.value, separators=(",", ":"))
    if len(encoded) > _MAX_BYTES:
        raise HTTPException(status_code=413, detail="Setting is too large")
    with get_user_db(write=True) as conn:
        conn.execute(
            """
            INSERT INTO user_preferences (user_id, pref_key, pref_value, updated_at)
            VALUES (?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(user_id, pref_key) DO UPDATE SET
                pref_value = excluded.pref_value,
                updated_at = CURRENT_TIMESTAMP
            """,
            (MASTER_USER_ID, f"master:{key}", encoded),
        )
        row = conn.execute(
            "SELECT updated_at FROM user_preferences WHERE user_id = ? AND pref_key = ?",
            (MASTER_USER_ID, f"master:{key}"),
        ).fetchone()
    return {"key": key, "value": data.value, "updated_at": row["updated_at"] if row else None}
