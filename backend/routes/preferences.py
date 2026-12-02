"""Per-user UI preferences stored in hitl.db."""
import json
import re
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from auth import check_section_access, get_current_user
from database import get_user_db
from services.dashboard_features import enforce_dashboard_feature

router = APIRouter(prefix="/api/preferences", tags=["preferences"])

# Keys embed task / subtask names ("sop.pushed.Blogs + Content Writing|"), so any printable text is
# allowed; the key is always bound as an SQL parameter.
_PREF_KEY_RE = re.compile(r"^[^\x00-\x1f\x7f]{1,240}$")

# These are the existing per-user Designer records. Other dashboards' keys
# retain their own authorization; a preference key never grants shared data.
_DESIGNER_PREFERENCES = {
    "designer.details.option-1": ("o1", "edit_form"),
    "designer.details.option-2": ("o2", "edit_form"),
    "designer.headers.option-1": ("o1", "edit_form"),
    "designer.headers.option-2": ("o2", "edit_form"),
    "designer.pushedFields.option-1": ("o1", "arrange"),
    "designer.pushedFields.option-2": ("o2", "arrange"),
    "designer.details.attached": ("o1", "arrange"),
    "designer.option2.attached": ("o2", "arrange"),
    "designer.panel": ("o1", "arrange"),
    "designer.option2.panel": ("o2", "arrange"),
}


def _require_designer_preference_source(user: dict, source: str) -> None:
    if not check_section_access(user, "designer", need_sub_view="can_sub_view_designer_option1"):
        raise HTTPException(status_code=403, detail="Designer Option 1 access required")
    if source == "o2":
        if not check_section_access(user, "designer", need_sub_edit_details=True):
            raise HTTPException(status_code=403, detail="Designer details access required")
        enforce_dashboard_feature(user, "designer", "can_feature_des_option2")


def _enforce_designer_preference(user: dict, key: str, *, write: bool = False, value=None, previous=None) -> None:
    if key == "designer.customStyles":
        for source in ("o1", "o2"):
            try:
                _require_designer_preference_source(user, source)
                if write:
                    enforce_dashboard_feature(user, "designer", f"can_feature_des_{source}_edit_form")
                return
            except HTTPException as exc:
                if exc.status_code != 403:
                    raise
        raise HTTPException(status_code=403, detail="Designer style options access required")
    if key not in _DESIGNER_PREFERENCES:
        return
    source, action = _DESIGNER_PREFERENCES[key]
    _require_designer_preference_source(user, source)
    if not write:
        return
    # Open/width are passive personal view settings. Widget arrangement is
    # editable; initial/default widget records must satisfy the same check.
    if key in {"designer.panel", "designer.option2.panel"} and isinstance(previous, dict) and isinstance(value, dict):
        if previous.get("items") == value.get("items"):
            return
    enforce_dashboard_feature(user, "designer", f"can_feature_des_{source}_{action}")


def _enforce_returns_preference(user: dict, key: str) -> None:
    if key != "returns.redoReturn.columns":
        return
    if not check_section_access(user, "returns", need_sub_view="can_sub_view_returns_returns_redo"):
        raise HTTPException(status_code=403, detail="Returns Redo access required")
    enforce_dashboard_feature(user, "returns", "can_feature_returns_redo_columns")


def _enforce_sop_preference(user: dict, key: str, *, write: bool = False, value=None, previous=None) -> None:
    from routes.sop_sheet import _enforce_sop_feature

    if key == "sop.main.workspace.v1":
        _enforce_sop_feature(user, "main")
        if write:
            _enforce_sop_feature(user, "main_edit")
            from services.sop_main_store import validate_workspace
            validate_workspace(value)
    elif key == "sop.columns":
        _enforce_sop_feature(user, "columns")
    elif key == "sop.panel":
        _enforce_sop_feature(user, "tools")
        if write and not (isinstance(previous, dict) and isinstance(value, dict) and previous.get("items") == value.get("items")):
            _enforce_sop_feature(user, "arrange")
    elif key.startswith(("sop.pushed.", "sop.tools.", "sop.customTabs.", "sop.layoutMode.")):
        _enforce_sop_feature(user, "detail_tools" if write else "details")


def _enforce_stylehub_preference(user: dict, key: str, *, write: bool = False, value=None, previous=None) -> None:
    if key == "stylehub.panel":
        enforce_dashboard_feature(user, "stylehub", "can_feature_sh_tools")
        if write and not (isinstance(previous, dict) and isinstance(value, dict) and previous.get("items") == value.get("items")):
            enforce_dashboard_feature(user, "stylehub", "can_feature_sh_arrange")
    elif key == "stylehub.overview.tools":
        enforce_dashboard_feature(user, "stylehub", "can_feature_sh_viewer_tools")
        if write:
            enforce_dashboard_feature(user, "stylehub", "can_feature_sh_viewer_arrange")


class PreferenceUpdate(BaseModel):
    value: Any


def _validate_key(key: str) -> str:
    if not _PREF_KEY_RE.match(key):
        raise HTTPException(status_code=400, detail="Invalid preference key")
    return key


@router.get("/{key:path}")
def get_preference(key: str, user: dict = Depends(get_current_user)):
    key = _validate_key(key)
    _enforce_designer_preference(user, key)
    _enforce_returns_preference(user, key)
    _enforce_sop_preference(user, key)
    _enforce_stylehub_preference(user, key)
    if key == "sop.main.workspace.v1":
        # Compatibility for already-open clients: application data no longer
        # reads/writes hitl.db after its one-time migration.
        from services.sop_main_store import get_workspace
        return {"key": key, "value": get_workspace(user["id"])}
    with get_user_db() as conn:
        row = conn.execute(
            "SELECT pref_value, updated_at FROM user_preferences WHERE user_id = ? AND pref_key = ?",
            (user["id"], key),
        ).fetchone()
    if not row:
        return {"key": key, "value": None}
    try:
        value = json.loads(row["pref_value"])
    except Exception:
        value = None
    return {"key": key, "value": value, "updated_at": row["updated_at"]}


@router.put("/{key:path}")
def set_preference(key: str, data: PreferenceUpdate, user: dict = Depends(get_current_user)):
    key = _validate_key(key)
    _enforce_designer_preference(user, key)
    _enforce_returns_preference(user, key)
    _enforce_sop_preference(user, key)
    _enforce_stylehub_preference(user, key)
    if key == "sop.main.workspace.v1":
        _enforce_sop_preference(user, key, write=True, value=data.value)
        from services.sop_main_store import save_workspace
        return {"key": key, "value": save_workspace(user["id"], data.value)}
    encoded = json.dumps(data.value, separators=(",", ":"))
    with get_user_db() as conn:
        previous = None
        if key in {"designer.panel", "designer.option2.panel", "sop.panel", "stylehub.panel"}:
            row = conn.execute(
                "SELECT pref_value FROM user_preferences WHERE user_id = ? AND pref_key = ?",
                (user["id"], key),
            ).fetchone()
            if row:
                try:
                    previous = json.loads(row["pref_value"])
                except (TypeError, ValueError):
                    pass
        _enforce_designer_preference(user, key, write=True, value=data.value, previous=previous)
        _enforce_sop_preference(user, key, write=True, value=data.value, previous=previous)
        _enforce_stylehub_preference(user, key, write=True, value=data.value, previous=previous)
        conn.execute(
            """
            INSERT INTO user_preferences (user_id, pref_key, pref_value, updated_at)
            VALUES (?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(user_id, pref_key) DO UPDATE SET
                pref_value = excluded.pref_value,
                updated_at = CURRENT_TIMESTAMP
            """,
            (user["id"], key, encoded),
        )
    return {"key": key, "value": data.value}
