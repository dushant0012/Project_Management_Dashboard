"""Recorded deletions from features integrated with the Recycle Bin.

WHY THIS EXISTS
---------------
Anyone with edit rights can remove a tool, a component, a column or a logged
row, and until now those went straight out of existence. One person having a
bad day could quietly empty a dashboard other people depend on, and nobody
would be able to say what had been there, who removed it, or when.

Integrated features record deletion details here. Capture is currently
best-effort; this is not a complete audit of every dashboard deletion.

WHO CAN SEE IT
--------------
The configured primary account, while it holds the admin role. Both checks
run on the server; hiding a tab alone does not protect deletion history.

RESTORING
---------
Supported tools, tabs and components are restored into their owner's saved
preferences. Other deletion types and older records without the required
payload remain available as records; they are never falsely marked restored.
"""
import json
import re
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, StrictInt

from audit import record_audit
from auth import get_current_user
from database import get_db, get_identity_admin_db

router = APIRouter(prefix="/api/recycle-bin", tags=["recycle-bin"])

# The primary admin, by address. Changing this is a deliberate act in the
# codebase, which is the intent: nobody can grant themselves the bin.
PRIMARY_ADMIN_EMAIL = "felyasof@thedressoutlet.com"

# Only advertise types with an implemented restore handler. Accounts and
# business records stay in the bin until their owning feature can restore them.
RESTORABLE_TYPES = {"tool", "component", "tab",
                    "ecommerce_rows", "ecommerce_column", "ecommerce_dashboard",
                    "stylehub_column", "audit_row", "pipeline_task", "pipeline_list", "pipeline_rule", "pipeline_subtask", "pipeline_file"}
# Business records restored by their owning feature rather than preferences.
FEATURE_TYPES = {"ecommerce_rows", "ecommerce_column", "ecommerce_dashboard",
                 "stylehub_column", "audit_row", "pipeline_task", "pipeline_list", "pipeline_rule", "pipeline_subtask", "pipeline_file"}


def _is_primary_admin(user: dict) -> bool:
    return user.get("role") == "admin" and str(user.get("email") or "").strip().lower() == PRIMARY_ADMIN_EMAIL


def require_primary_admin(user: dict = Depends(get_current_user)) -> dict:
    if not _is_primary_admin(user):
        # 404, not 403: to anyone else this endpoint should not appear to exist.
        raise HTTPException(status_code=404, detail="Not found")
    return user


# Kinds that live inside a user's stored preferences rather than a table.
# Restore writes them straight back into the preferences of whoever deleted them.
PREFERENCE_TYPES = {"tool", "tab", "component"}

_PREFERENCE_KEY = re.compile(r"[a-zA-Z0-9_.:-]{1,120}")


def _nonempty_text(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _can_restore_payload(entity_type: str, actor_id: int | None, payload: Any) -> bool:
    if entity_type in FEATURE_TYPES:
        if entity_type.startswith("ecommerce_"):
            from services.ecommerce_dashboards import can_restore
        elif entity_type.startswith("stylehub_"):
            from services.stylehub_metadata_service import can_restore
        elif entity_type.startswith("audit_"):
            from routes.audit_dashboard import can_restore
        elif entity_type.startswith("pipeline_"):
            from routes.task_management_routes import can_restore
        else:
            return False
        return can_restore(entity_type, payload)
    if entity_type not in RESTORABLE_TYPES or not actor_id or not isinstance(payload, dict):
        return False
    if not isinstance(payload.get("prefKey"), str) or not _PREFERENCE_KEY.fullmatch(payload["prefKey"]):
        return False
    if entity_type == "component":
        item = payload.get("item")
        # The browser discards placements without either required identifier.
        return payload.get("surface") in ("overview1", "overview2") and isinstance(item, dict) and all(
            _nonempty_text(item.get(key)) for key in ("uid", "fieldId")
        )
    if not all(_nonempty_text(payload.get(key)) for key in ("slotKey", "widgetId")):
        return False
    if entity_type == "tab":
        tab = payload.get("tab")
        settings = payload.get("tabSettings")
        return isinstance(tab, dict) and all(_nonempty_text(tab.get(key)) for key in ("id", "label", "widgetId")) and (
            tab["widgetId"] == payload["widgetId"]
            and (settings is None or isinstance(settings, dict) and all(isinstance(value, dict) for value in settings.values()))
        )
    return all(payload.get(key) is None or isinstance(payload[key], dict) for key in ("settings", "position"))


def _entry_can_restore(row) -> bool:
    try:
        payload = json.loads(row["payload"])
    except (TypeError, ValueError):
        return False
    return not row["restored_at"] and _can_restore_payload(row["entity_type"], row["actor_id"], payload)


def _restore_into_preferences(conn, actor_id: int, entity_type: str, payload: dict) -> bool:
    """Put a tool, tool-tab or pushed component back where it was.

    Returns False when the payload does not carry enough to do that (older
    records, or surfaces such as the Task Tracker that keep their own state),
    in which case the original deletion record stays in the bin.
    """
    if not _can_restore_payload(entity_type, actor_id, payload):
        return False
    pref_key = payload["prefKey"]
    if not conn.execute("SELECT id FROM users_data WHERE id = ?", (actor_id,)).fetchone():
        raise HTTPException(status_code=409, detail="The original account no longer exists; its record has been kept.")
    row = conn.execute(
        "SELECT pref_value FROM user_preferences WHERE user_id = ? AND pref_key = ?",
        (actor_id, pref_key),
    ).fetchone()
    try:
        store = json.loads(row["pref_value"]) if row else {}
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=409, detail="Existing dashboard settings could not be read; no settings were replaced.") from exc
    if not isinstance(store, dict):
        raise HTTPException(status_code=409, detail="Existing dashboard settings have an unsupported format; no settings were replaced.")

    def require_unchanged(existing, restored):
        if existing != restored:
            raise HTTPException(status_code=409, detail="This item has newer or different saved content. No settings were replaced; its deletion record has been kept.")

    def restore_value(target, key, value):
        if key in target:
            require_unchanged(target[key], value)
        else:
            target[key] = value

    if entity_type == "component":
        surface, item = payload.get("surface"), payload.get("item")
        if surface in store and not isinstance(store[surface], list):
            raise HTTPException(status_code=409, detail="Existing component data has an unsupported format; no data was replaced.")
        items = store.get(surface, [])
        existing = next((i for i in items if isinstance(i, dict) and i.get("uid") == item["uid"]), None)
        if existing is not None:
            require_unchanged(existing, item)
        else:
            items.append(item)
        store[surface] = items
    else:
        for part in ("attached", "settings", "positions", "tabs", "tabOrder"):
            if part not in store:
                store[part] = {}
            elif not isinstance(store[part], dict):
                raise HTTPException(status_code=409, detail="Existing tool data has an unsupported format; no data was replaced.")
        slot, widget_id = payload.get("slotKey"), payload.get("widgetId")
        if entity_type == "tool":
            ids = store["attached"].get(slot, [])
            if not isinstance(ids, list):
                raise HTTPException(status_code=409, detail="Existing tool placement has an unsupported format; no data was replaced.")
            if widget_id not in ids:
                ids.append(widget_id)
            store["attached"][slot] = ids
            key = f"{slot}_{widget_id}"
            if payload.get("settings") is not None:
                restore_value(store["settings"], key, payload["settings"])
            if payload.get("position") is not None:
                restore_value(store["positions"], key, payload["position"])
        else:  # tab
            tab = payload.get("tab")
            tabs = store["tabs"].get(slot, [])
            if not isinstance(tabs, list):
                raise HTTPException(status_code=409, detail="Existing tabs have an unsupported format; no data was replaced.")
            existing = next((t for t in tabs if isinstance(t, dict) and t.get("id") == tab["id"]), None)
            if existing is not None:
                require_unchanged(existing, tab)
            else:
                tabs.append(tab)
            store["tabs"][slot] = tabs
            for key, value in (payload.get("tabSettings") or {}).items():
                restore_value(store["settings"], key, value)

    conn.execute(
        """
        INSERT INTO user_preferences (user_id, pref_key, pref_value, updated_at)
        VALUES (?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(user_id, pref_key) DO UPDATE SET
            pref_value = excluded.pref_value,
            updated_at = CURRENT_TIMESTAMP
        """,
        (actor_id, pref_key, json.dumps(store, separators=(",", ":"))),
    )
    return True


class RecycleEntry(BaseModel):
    model_config = ConfigDict(extra="forbid")
    entity_type: str
    entity_id: str
    label: str
    surface: str | None = None
    payload: Any = None


class EmptyBinRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    item_ids: list[Annotated[StrictInt, Field(gt=0)]] = Field(min_length=1, max_length=1000)
    expected_count: StrictInt = Field(ge=1, le=1000)


def record_deletion(
    user: dict,
    entity_type: str,
    entity_id: str,
    label: str,
    payload: Any,
    surface: str | None = None,
) -> int | None:
    """Called by any route that deletes something.

    Deliberately FAIL-SOFT: if the bin cannot be written, the caller's delete
    still succeeds. A broken audit trail must not block the work — it is a
    safety net, and a safety net that jams the machine is worse than the risk.
    The failure is visible in the logs rather than to the user mid-task.
    """
    try:
        with get_db(write=True) as conn:
            cur = conn.execute(
                """
                INSERT INTO recycle_bin
                    (entity_type, entity_id, label, surface, payload,
                     actor_id, actor_name, actor_email, actor_role, deleted_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
                """,
                (
                    entity_type,
                    str(entity_id),
                    label,
                    surface,
                    json.dumps(payload, separators=(",", ":"), default=str),
                    user.get("id"),
                    user.get("name") or user.get("username"),
                    user.get("email"),
                    user.get("role"),
                ),
            )
            return cur.lastrowid
    except Exception as exc:  # pragma: no cover - defensive
        import logging
        logging.getLogger(__name__).warning("recycle_bin: could not record %s %s: %s", entity_type, entity_id, exc)
        return None


@router.get("")
def list_bin(
    user: dict = Depends(require_primary_admin),
    actor: str | None = Query(default=None, description="Filter to one person's deletions, by email"),
    entity_type: str | None = Query(default=None),
    include_restored: bool = Query(default=False),
    restored_only: bool = Query(default=False, description="Only items that were restored"),
    limit: int = Query(default=200, ge=1, le=1000),
    offset: int = Query(default=0, ge=0),
    search: str | None = Query(default=None, max_length=200),
    actor_missing: bool = Query(default=False),
):
    """Page through recorded deletions, with search across all matching rows."""
    where, params = [], []
    if actor_missing:
        where.append("trim(coalesce(actor_email,'')) = ''")
    elif actor:
        where.append("lower(trim(coalesce(actor_email,''))) = ?")
        params.append(actor.strip().lower())
    if entity_type:
        where.append("entity_type = ?")
        params.append(entity_type)
    if restored_only:
        where.append("restored_at IS NOT NULL")
    elif not include_restored:
        where.append("restored_at IS NULL")
    if search and search.strip():
        # User input is a literal substring, including SQL wildcard characters.
        query = search.strip().lower().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        fields = ("label", "entity_type", "entity_id", "surface", "actor_name", "actor_email")
        where.append("(" + " OR ".join(f"lower(coalesce({field},'')) LIKE ? ESCAPE '\\'" for field in fields) + ")")
        params.extend([f"%{query}%"] * len(fields))
    clause = f"WHERE {' AND '.join(where)}" if where else ""
    history_clause = (
        "WHERE restored_at IS NOT NULL" if restored_only
        else "" if include_restored
        else "WHERE restored_at IS NULL"
    )

    with get_db() as conn:
        # Count, page and navigation describe one read snapshot even when another
        # request records/restores/purges an item between these queries.
        conn.execute("BEGIN")
        total = conn.execute(f"SELECT COUNT(*) FROM recycle_bin {clause}", params).fetchone()[0]
        rows = conn.execute(
            f"""SELECT id, entity_type, entity_id, label, surface,
                       actor_id, actor_name, actor_email, actor_role,
                       deleted_at, restored_at, restored_by, payload
                FROM recycle_bin {clause}
                ORDER BY deleted_at DESC, id DESC LIMIT ? OFFSET ?""",
            [*params, limit, offset],
        ).fetchall()
        # Navigation stays global for the selected history mode. Normalize email
        # groups and take names/roles from the newest record for each person.
        people = conn.execute(
            f"""SELECT grouped.actor_email, entry.actor_name, entry.actor_role,
                       grouped.n, grouped.last_at
                FROM (
                    SELECT lower(trim(coalesce(actor_email,''))) AS actor_email,
                           COUNT(*) AS n, MAX(deleted_at) AS last_at, MAX(id) AS last_id
                    FROM recycle_bin {history_clause}
                    GROUP BY lower(trim(coalesce(actor_email,'')))
                ) grouped JOIN recycle_bin entry ON entry.id = grouped.last_id
                ORDER BY grouped.n DESC, grouped.actor_email"""
        ).fetchall()
        kinds = conn.execute(
            f"""SELECT entity_type, COUNT(*) AS n FROM recycle_bin
                {history_clause} GROUP BY entity_type ORDER BY n DESC, entity_type"""
        ).fetchall()

    return {
        "items": [
            {**{key: value for key, value in dict(r).items() if key != "payload"}, "restorable": _entry_can_restore(r)}
            for r in rows
        ],
        "people": [dict(r) for r in people],
        "kinds": [dict(r) for r in kinds],
        "total": total,
        "offset": offset,
        "limit": limit,
    }


@router.post("")
def record_from_client(entry: RecycleEntry, user: dict = Depends(get_current_user)):
    """Record a deletion that happened in the BROWSER.

    Tools and pushed components do not live in a table of their own — they are
    entries inside each user's stored preferences, so removing one is a client
    action that rewrites a blob, with no server route to hook. Without this
    endpoint the two things people delete most often would be the two things the
    bin never saw.

    Shared callers remain authenticated; Designer records additionally follow
    their workspace arrangement grant. Reading the bin stays locked to the
    primary admin.
    """
    from routes.preferences import _DESIGNER_PREFERENCES, _require_designer_preference_source, _enforce_sop_preference, _enforce_stylehub_preference
    from services.dashboard_features import enforce_dashboard_feature
    preference_key = entry.payload.get("prefKey") if isinstance(entry.payload, dict) else None
    for key in (entry.surface, preference_key):
        if isinstance(key, str):
            _enforce_sop_preference(user, key, write=True)
            _enforce_stylehub_preference(user, key, write=True)
        if isinstance(key, str) and key in _DESIGNER_PREFERENCES:
            source, _ = _DESIGNER_PREFERENCES[key]
            _require_designer_preference_source(user, source)
            enforce_dashboard_feature(user, "designer", f"can_feature_des_{source}_arrange")
    new_id = record_deletion(
        user,
        entity_type=entry.entity_type,
        entity_id=entry.entity_id,
        label=entry.label,
        payload=entry.payload,
        surface=entry.surface,
    )
    if new_id is None:
        raise HTTPException(status_code=503, detail="The deletion record could not be saved.")
    return {"success": True, "id": new_id}


# DECLARED BEFORE `/{item_id}` DELIBERATELY. FastAPI matches routes in the order
# they are registered, so with the parameterised route first a request for
# `/meta/whoami` would be read as item id "meta" and fail on int parsing — a 422
# on the one call the client makes before it knows whether to draw the tab.
@router.get("/meta/whoami")
def whoami(user: dict = Depends(get_current_user)):
    """Whether the signed-in account is the primary admin.

    Open to everyone on purpose: the CLIENT needs to know whether to draw the
    tab, and answering "no" to everyone else leaks nothing. The data itself
    stays behind `require_primary_admin`.
    """
    return {"is_primary_admin": _is_primary_admin(user), "primary_admin_email": PRIMARY_ADMIN_EMAIL}


@router.get("/{item_id}")
def get_item(item_id: int, user: dict = Depends(require_primary_admin)):
    """One entry WITH its payload — what would come back on restore."""
    with get_db() as conn:
        row = conn.execute("SELECT * FROM recycle_bin WHERE id = ?", (item_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Not in the bin")
    out = dict(row)
    try:
        out["payload"] = json.loads(out["payload"])
    except Exception:
        out["payload"] = None
    out["restorable"] = _entry_can_restore(row)
    return out


@router.post("/{item_id}/restore")
def restore_item(item_id: int, user: dict = Depends(require_primary_admin)):
    """Restore supported preferences before marking the deletion as restored.

    The row is MARKED restored rather than deleted: the bin is a history, and
    losing the record the moment something is put back would throw away the
    answer to "was this ever removed, and by whom".
    """
    with get_db() as conn:
        entity_type = (conn.execute("SELECT entity_type FROM recycle_bin WHERE id = ?", (item_id,)).fetchone() or [None])[0]
    if entity_type in FEATURE_TYPES:
        return _restore_feature_item(item_id, user)
    with get_identity_admin_db() as conn:
        row = conn.execute("SELECT * FROM app_data.recycle_bin WHERE id = ?", (item_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Not in the bin")
        if row["restored_at"]:
            raise HTTPException(status_code=409, detail="Already restored. Refresh the bin to see its current status.")
        if not _entry_can_restore(row):
            raise HTTPException(
                status_code=400,
                detail="This deletion has no supported restore payload. Its record has been kept.",
            )
        payload = json.loads(row["payload"])
        # Tools, tool-tabs and components are put back into the deleter's own
        # preferences and the bin status share one transaction, so a failed
        # write rolls both back and a concurrent purge cannot remove the record.
        put_back = False
        if row["entity_type"] in PREFERENCE_TYPES and isinstance(payload, dict):
            try:
                put_back = _restore_into_preferences(conn, row["actor_id"], row["entity_type"], payload)
            except HTTPException:
                raise
            except Exception as exc:
                raise HTTPException(status_code=500, detail="Could not restore the dashboard settings; the record has been kept.") from exc
        if not put_back:
            raise HTTPException(status_code=409, detail="The item could not be restored. Its record has been kept.")
        record_audit(
            user=user, action="recycle_bin.restore", resource_type="recycle_bin", resource_id=item_id,
            old_value={"restored": False},
            new_value={"restored": True, "owner_id": row["actor_id"], "entity_type": row["entity_type"]},
            reason="Saved dashboard item restored from Settings", conn=conn,
        )
        conn.execute(
            "UPDATE app_data.recycle_bin SET restored_at = datetime('now'), restored_by = ? WHERE id = ?",
            (user.get("email") or user.get("name"), item_id),
        )
    return {
        "success": True,
        "put_back": put_back,
        "entity_type": row["entity_type"],
        "entity_id": row["entity_id"],
        "label": row["label"],
        "surface": row["surface"],
        "payload": payload,
    }


def _restore_feature_item(item_id: int, user: dict) -> dict:
    """Restore a business record (PDP Process column/rows) through its feature.

    The data and the bin's "restored" mark are written in ONE app.db
    transaction, so a restore is never half-applied or applied twice.
    """
    with get_db() as conn:
        row = conn.execute("SELECT * FROM recycle_bin WHERE id = ?", (item_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Not in the bin")
    if row["restored_at"]:
        raise HTTPException(status_code=409, detail="Already restored. Refresh the bin to see its current status.")
    if not _entry_can_restore(row):
        raise HTTPException(status_code=400, detail="This deletion has no supported restore payload. Its record has been kept.")
    if row["entity_type"].startswith("ecommerce_"):
        from services.ecommerce_dashboards import restore_deleted as restore_ecommerce
        result = restore_ecommerce(row["entity_type"], json.loads(row["payload"]),
                                   bin_id=item_id, restored_by=user.get("email") or user.get("name"))
    elif row["entity_type"].startswith("stylehub_"):
        from services.stylehub_metadata_service import restore_deleted as restore_stylehub
        result = restore_stylehub(row["entity_type"], json.loads(row["payload"]), bin_id=item_id, user=user)
    elif row["entity_type"].startswith("audit_"):
        from routes.audit_dashboard import restore_deleted as restore_audit
        result = restore_audit(row["entity_type"], json.loads(row["payload"]),
                               bin_id=item_id, restored_by=user.get("email") or user.get("name"))
    elif row["entity_type"].startswith("pipeline_"):
        from routes.task_management_routes import restore_deleted as restore_task
        result = restore_task(row["entity_type"], json.loads(row["payload"]),
                              bin_id=item_id, restored_by=user.get("email") or user.get("name"))
    else:
        raise HTTPException(status_code=400, detail="This deletion has no supported restore payload. Its record has been kept.")
    record_audit(
        user=user, action="recycle_bin.restore", resource_type="recycle_bin", resource_id=item_id,
        old_value={"restored": False},
        new_value={"restored": True, "owner_id": row["actor_id"], "entity_type": row["entity_type"], "result": result},
        reason=f"{row['surface'] or 'Feature'} item restored from Settings", required=False,
    )
    return {"success": True, "put_back": True, "entity_type": row["entity_type"], "entity_id": row["entity_id"],
            "label": row["label"], "surface": row["surface"], "result": result}


@router.delete("/{item_id}")
def purge_item(item_id: int, user: dict = Depends(require_primary_admin)):
    """Permanently remove one history record and its saved restore payload."""
    with get_db(write=True) as conn:
        row = conn.execute("SELECT id, entity_type, entity_id FROM recycle_bin WHERE id = ?", (item_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Not in the bin")
        record_audit(
            user=user, action="recycle_bin.purge", resource_type="recycle_bin", resource_id=item_id,
            old_value=dict(row), new_value=None, reason="Deletion history record permanently removed from Settings", conn=conn,
        )
        conn.execute("DELETE FROM recycle_bin WHERE id = ?", (item_id,))
    return {"success": True}


@router.delete("")
def empty_bin(
    data: EmptyBinRequest,
    user: dict = Depends(require_primary_admin),
    confirm: bool = Query(default=False),
):
    """Delete only the exact item IDs that were shown in the confirmation."""
    if not confirm:
        raise HTTPException(status_code=400, detail="Pass confirm=true to empty the bin")
    item_ids = list(dict.fromkeys(data.item_ids))
    if len(item_ids) != data.expected_count or len(item_ids) != len(data.item_ids):
        raise HTTPException(status_code=400, detail="The confirmed item count does not match the selected IDs.")
    placeholders = ",".join("?" for _ in item_ids)
    with get_db(write=True) as conn:
        count = conn.execute(f"SELECT COUNT(*) FROM recycle_bin WHERE id IN ({placeholders})", item_ids).fetchone()[0]
        if count != data.expected_count:
            raise HTTPException(status_code=409, detail="The selected items changed. Refresh the bin and confirm again.")
        record_audit(
            user=user, action="recycle_bin.purge_batch", resource_type="recycle_bin",
            old_value={"item_ids": item_ids, "count": count}, new_value=None,
            reason="Confirmed deletion history records permanently removed from Settings", conn=conn,
        )
        cur = conn.execute(f"DELETE FROM recycle_bin WHERE id IN ({placeholders})", item_ids)
    return {"success": True, "removed": cur.rowcount}
