"""
Per-user Products UI preferences — column and Bulk Push tab visibility.
Admin-only write; any authenticated user can read their own prefs.
"""
import json
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from auth import get_current_user, require_admin
from database import get_db, get_user_db

router = APIRouter(prefix="/api/user-ui-prefs", tags=["user-ui-prefs"])


MODULE = "products"

# ── Default prefs (View & Edit granular controls) ──────────────────────────────
DEFAULT_PREFS: Dict[str, Any] = {
    "columns": {
        "bulk_edit":        {"can_view": True, "can_edit": True},
        "image":            {"can_view": True, "can_edit": False},
        "style":            {"can_view": True, "can_edit": False},
        "approval":         {"can_view": True, "can_edit": True},
        "vendor":           {"can_view": True, "can_edit": True},
        "retail":           {"can_view": True, "can_edit": True},
        "wholesale":        {"can_view": True, "can_edit": True},
        "google_label":     {"can_view": True, "can_edit": True},
        "volume":           {"can_view": True, "can_edit": False},
        "position":         {"can_view": True, "can_edit": False},
        "views":            {"can_view": True, "can_edit": False},
        "sold":             {"can_view": True, "can_edit": False},
        "retail_sold":      {"can_view": True, "can_edit": False},
        "return_no":        {"can_view": True, "can_edit": False},
        "returns":          {"can_view": True, "can_edit": False},
        "conversion_rate":  {"can_view": True, "can_edit": False},
        "stock":            {"can_view": True, "can_edit": True},
        "total_reviews":    {"can_view": True, "can_edit": False},
        "avg_rating":       {"can_view": True, "can_edit": False},
        "tdo_status":       {"can_view": True, "can_edit": True},
        "inventory_issues": {"can_view": True, "can_edit": False},
        "status":           {"can_view": True, "can_edit": True},
        "tags":             {"can_view": True, "can_edit": True},
        "notes":            {"can_view": True, "can_edit": True},
        "created_at":       {"can_view": True, "can_edit": False},
    },
    "bulk_tabs": {
        "tags":            {"can_view": True, "can_edit": True},
        "googleLabel":     {"can_view": True, "can_edit": True},
        "status":          {"can_view": True, "can_edit": True},
        "price":           {"can_view": True, "can_edit": True},
        "publishChannels": {"can_view": True, "can_edit": True},
        "work":            {"can_view": True, "can_edit": True},
        "notes":           {"can_view": True, "can_edit": True},
    },
}


def _normalize_item(val: Any, default_item: Dict[str, bool]) -> Dict[str, bool]:
    if isinstance(val, bool):
        return {"can_view": val, "can_edit": val}
    if isinstance(val, dict):
        return {
            "can_view": bool(val.get("can_view", default_item["can_view"])),
            "can_edit": bool(val.get("can_edit", default_item["can_edit"])),
        }
    return dict(default_item)


def _merge_with_defaults(prefs: Dict[str, Any]) -> Dict[str, Any]:
    """Fill any missing keys with defaults so new columns/tabs auto-show.

    Top-level sections not owned by this module (e.g. ``taskpopup_*`` popup tab
    access rules) are carried over untouched so per-tab access set in the task
    popup survives a reload instead of being dropped on read.
    """
    result: Dict[str, Any] = {}
    if isinstance(prefs, dict):
        for section, saved in prefs.items():
            if section not in DEFAULT_PREFS:
                result[section] = saved
    for section, defaults in DEFAULT_PREFS.items():
        saved_section = prefs.get(section, {}) if isinstance(prefs, dict) else {}
        result[section] = {}
        for k, default_item in defaults.items():
            val = saved_section.get(k)
            result[section][k] = _normalize_item(val, default_item)
    return result



def _get_prefs(user_id: int) -> Dict[str, Any]:
    with get_db() as conn:
        row = conn.execute(
            "SELECT prefs FROM user_ui_prefs WHERE user_id = ? AND module = ?",
            (user_id, MODULE),
        ).fetchone()
    if not row:
        return _merge_with_defaults({})
    try:
        return _merge_with_defaults(json.loads(row["prefs"]))
    except Exception:
        return _merge_with_defaults({})


# ── Endpoints ──────────────────────────────────────────────────────────────────

@router.get("/me")
async def get_my_prefs(user: dict = Depends(get_current_user)):
    """Current user fetches their own Products UI prefs (for ProductsPage to apply)."""
    return {"user_id": user["id"], "prefs": _get_prefs(user["id"])}


@router.get("/all")
def get_all_prefs(user: dict = Depends(require_admin)):
    """Admin fetches all users from hitl.db with their prefs for the Access tab UI."""
    with get_user_db() as uconn:
        users = uconn.execute(
            "SELECT id, email, name, role, COALESCE(is_active, 1) as is_active FROM users_data ORDER BY id ASC"
        ).fetchall()


    with get_db() as conn:
        prefs_rows = conn.execute(
            "SELECT user_id, prefs FROM user_ui_prefs WHERE module = ?",
            (MODULE,),
        ).fetchall()
        prefs_map = {row["user_id"]: row["prefs"] for row in prefs_rows}

    result = []
    for u in users:
        raw_json = prefs_map.get(u["id"])
        try:
            prefs = _merge_with_defaults(json.loads(raw_json or "{}"))
        except Exception:
            prefs = _merge_with_defaults({})

        result.append({
            "user_id":   u["id"],
            "name":      u["name"] or u["email"].split("@")[0],
            "email":     u["email"],
            "role":      u["role"] or "user",
            "is_active": bool(u["is_active"]),
            "prefs":     prefs,
        })
    return result



class PrefsPayload(BaseModel):
    prefs: Dict[str, Any]


@router.put("/batch")
def save_batch_prefs(
    payloads: list[Dict[str, Any]],
    user: dict = Depends(require_admin),
):
    """Admin saves multiple users' prefs in one call."""
    with get_db(write=True) as conn:
        for item in payloads:
            uid = item.get("user_id")
            prefs = item.get("prefs", {})
            if not uid:
                continue
            encoded = json.dumps(prefs, separators=(",", ":"))
            conn.execute(
                """
                INSERT INTO user_ui_prefs (user_id, module, prefs, updated_at)
                VALUES (?, ?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(user_id, module) DO UPDATE SET
                    prefs      = excluded.prefs,
                    updated_at = CURRENT_TIMESTAMP
                """,
                (uid, MODULE, encoded),
            )
    return {"saved": len(payloads)}


@router.put("/{user_id}")
def save_user_prefs(
    user_id: int,
    payload: PrefsPayload,
    user: dict = Depends(require_admin),
):
    """Admin saves a specific user's Products UI prefs."""
    encoded = json.dumps(payload.prefs, separators=(",", ":"))
    with get_db(write=True) as conn:
        conn.execute(
            """
            INSERT INTO user_ui_prefs (user_id, module, prefs, updated_at)
            VALUES (?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(user_id, module) DO UPDATE SET
                prefs      = excluded.prefs,
                updated_at = CURRENT_TIMESTAMP
            """,
            (user_id, MODULE, encoded),
        )
    return {"user_id": user_id, "prefs": _merge_with_defaults(payload.prefs)}
