"""Team-shared label overrides (renamed titles) for dashboard surfaces.

Deliberately NOT `/api/preferences`, which is per user: a preference is mine,
a title is the team's. Two people seeing different names for the same box is
how a shared screen stops being trustworthy — someone says "the Country box"
in a call and nobody else has one. So a rename made here is a rename everyone
sees, and the row records who made it.

Same request/response shape as `routes/preferences.py` on purpose, so the
client hook is the per-user one with a different base path rather than a
second, subtly different implementation.

Stored in `app.db` (operational state) rather than `hitl.db` (identity), per
the backend standards: this is dashboard content, not a user credential.
"""
import json
import re
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from auth import get_current_user, require_section
from database import get_db

router = APIRouter(prefix="/api/shared-labels", tags=["shared-labels"])

# Same grammar as the per-user preference key, so the two stores can never
# disagree about what a valid key looks like.
_KEY_RE = re.compile(r"^[a-zA-Z0-9_.:-]{1,120}$")


class SharedLabelUpdate(BaseModel):
    value: Any


def _validate_key(key: str) -> str:
    if not _KEY_RE.match(key):
        raise HTTPException(status_code=400, detail="Invalid label key")
    return key


@router.get("/{key}")
def get_shared_labels(key: str, user: dict = Depends(get_current_user)):
    """Readable by anyone who can open the dashboard — a title is not a secret,
    and gating the READ would leave a viewer looking at different words from
    the person who renamed it, which is the exact failure this store exists to
    prevent."""
    key = _validate_key(key)
    with get_db() as conn:
        row = conn.execute(
            "SELECT label_value FROM shared_labels WHERE label_key = ?", (key,)
        ).fetchone()
    if not row:
        return {"key": key, "value": None}
    try:
        value = json.loads(row["label_value"])
    except Exception:
        # A corrupt row must not take the dashboard down with it: the caller
        # falls back to its own default labels, which is a working screen.
        value = None
    return {"key": key, "value": value}


@router.put("/{key}")
def set_shared_labels(
    key: str,
    data: SharedLabelUpdate,
    user: dict = Depends(require_section(["w_list", "products"], need_edit=True)),
):
    """Writing is gated on edit rights. Renaming a box everyone reads is an edit
    to the dashboard, not a personal setting."""
    key = _validate_key(key)
    encoded = json.dumps(data.value, separators=(",", ":"))
    updated_by = (
        user.get("email") or user.get("username") or user.get("name") or str(user.get("id"))
    )
    with get_db(write=True) as conn:
        conn.execute(
            """
            INSERT INTO shared_labels (label_key, label_value, updated_at, updated_by)
            VALUES (?, ?, datetime('now'), ?)
            ON CONFLICT(label_key) DO UPDATE SET
                label_value = excluded.label_value,
                updated_at  = datetime('now'),
                updated_by  = excluded.updated_by
            """,
            (key, encoded, updated_by),
        )
        conn.commit()
    return {"key": key, "value": data.value}
