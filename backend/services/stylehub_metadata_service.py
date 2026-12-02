"""Editable Pic Bank metadata and custom sheet columns, with atomic audit writes."""
from __future__ import annotations

import json
import re
from datetime import date, datetime
from uuid import uuid4

from fastapi import HTTPException

from audit import record_audit
from database import get_db


def init_metadata_schema(conn) -> None:
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS stylehub_custom_vendors (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE COLLATE NOCASE,
            created_by INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS stylehub_custom_asset_types (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE COLLATE NOCASE,
            created_by INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS stylehub_custom_columns (
            id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE,
            label TEXT NOT NULL, col_type TEXT NOT NULL CHECK(col_type IN ('dropdown','text','date')),
            sort_order INTEGER NOT NULL DEFAULT 0, created_by INTEGER,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, archived_at TEXT
        );
        CREATE TABLE IF NOT EXISTS stylehub_custom_column_options (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            column_id INTEGER NOT NULL REFERENCES stylehub_custom_columns(id) ON DELETE CASCADE,
            value TEXT NOT NULL COLLATE NOCASE, UNIQUE(column_id, value)
        );
        CREATE TABLE IF NOT EXISTS stylehub_custom_column_values (
            asset_id TEXT NOT NULL REFERENCES stylehub_assets(id) ON DELETE CASCADE,
            column_id INTEGER NOT NULL REFERENCES stylehub_custom_columns(id) ON DELETE CASCADE,
            value TEXT NOT NULL DEFAULT '', updated_by INTEGER,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(asset_id, column_id)
        );
        CREATE INDEX IF NOT EXISTS idx_stylehub_custom_columns_active
            ON stylehub_custom_columns(archived_at,sort_order,id);
        CREATE INDEX IF NOT EXISTS idx_stylehub_custom_values_column
            ON stylehub_custom_column_values(column_id);
    """)


def _clean(value: str, *, limit: int = 120, required: bool = True) -> str:
    result = " ".join(value.split())
    if required and not result:
        raise HTTPException(400, "A non-empty value is required")
    if len(result) > limit:
        raise HTTPException(400, f"Value cannot exceed {limit} characters")
    return result


def _audit(conn, user: dict, action: str, resource: str, identifier, old=None, new=None) -> None:
    record_audit(user=user, action=f"stylehub.{action}", resource_type=resource,
                 resource_id=identifier, old_value=old, new_value=new, conn=conn)


def _asset(conn, asset_id: str):
    row = conn.execute("""SELECT a.*,s.style_number,s.store AS style_store,s.vendor AS style_vendor
        FROM stylehub_assets a JOIN stylehub_styles s ON s.id=a.style_id
        WHERE a.id=? AND a.archived_at IS NULL AND s.archived_at IS NULL""", (asset_id,)).fetchone()
    if row is None:
        raise HTTPException(404, "Asset not found")
    return row


def _iso_date(value: str) -> str:
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        raise HTTPException(400, "Use an ISO date (YYYY-MM-DD)")
    try:
        return date.fromisoformat(value).isoformat()
    except ValueError as exc:
        raise HTTPException(400, "Invalid calendar date") from exc


def update_asset_field(asset_id: str, field: str, value: str, user: dict) -> dict:
    from services.stylehub_assets_service import _asset_dict, _is_hidden_stylehub_vendor, _load_tags, list_available_style_colors
    if field not in {"display_name", "vendor", "asset_type", "created_at", "color"}:
        raise HTTPException(400, "Unknown editable field")
    with get_db(write=True) as conn:
        old = _asset(conn, asset_id)
        if field == "created_at":
            day = _iso_date(value.strip())
            original = str(old["created_at"] or "")
            # Change the day only. Preserve fractional seconds, separator and timezone.
            suffix = original[10:] or " 00:00:00"
            value = day + suffix
            try:
                datetime.fromisoformat(value.replace("Z", "+00:00"))
            except ValueError as exc:
                raise HTTPException(400, "Existing timestamp is not a valid ISO timestamp") from exc
        elif field == "color":
            value = _clean(value, limit=120, required=False)
            if value:
                available = list_available_style_colors(conn, old["style_number"], old["style_store"])
                canonical = next((option for option in available if option.casefold() == value.casefold()), None)
                if canonical is None:
                    raise HTTPException(400, "Select a color available for this style")
                value = canonical
        else:
            value = _clean(value, limit=255 if field == "display_name" else 120,
                           required=field == "vendor")
        if field == "vendor" and _is_hidden_stylehub_vendor(value):
            raise HTTPException(400, "This vendor is hidden")
        conn.execute(f"UPDATE stylehub_assets SET {field}=? WHERE id=?", (value, asset_id))
        _audit(conn, user, f"asset.{field}", "stylehub_asset", asset_id,
               {field: old[field]}, {field: value})
        row = _asset(conn, asset_id)
        return _asset_dict(row, _load_tags(conn, [asset_id]).get(asset_id, []),
                           load_custom_values(conn, [asset_id]).get(asset_id, {}))


# These SQL identifiers are server-owned constants, never request values.
_OPTION_TABLES = {"vendor": "stylehub_custom_vendors", "type": "stylehub_custom_asset_types"}


def _usage_count(conn, kind: str, name: str) -> int:
    expression = "COALESCE(NULLIF(a.vendor,''),s.vendor)" if kind == "vendor" else "COALESCE(NULLIF(a.asset_type,''),a.media_type)"
    return conn.execute(f"""SELECT COUNT(*) FROM stylehub_assets a
        JOIN stylehub_styles s ON s.id=a.style_id WHERE a.archived_at IS NULL
        AND s.archived_at IS NULL AND {expression} = ? COLLATE NOCASE""", (name,)).fetchone()[0]


def list_custom_options(kind: str) -> list[dict]:
    from services.stylehub_assets_service import _is_hidden_stylehub_vendor
    table = _OPTION_TABLES[kind]
    expression = "COALESCE(NULLIF(a.vendor,''),s.vendor)" if kind == "vendor" else "COALESCE(NULLIF(a.asset_type,''),a.media_type)"
    with get_db() as conn:
        rows = conn.execute(f"""SELECT o.id,o.name,COALESCE(usage.total,0) AS usage_count
            FROM {table} o LEFT JOIN (
                SELECT {expression} COLLATE NOCASE AS name,COUNT(*) AS total
                FROM stylehub_assets a JOIN stylehub_styles s ON s.id=a.style_id
                WHERE a.archived_at IS NULL AND s.archived_at IS NULL GROUP BY name COLLATE NOCASE
            ) usage ON usage.name=o.name COLLATE NOCASE ORDER BY o.name COLLATE NOCASE""").fetchall()
    return [{**dict(row), "removable": True} for row in rows
            if kind != "vendor" or not _is_hidden_stylehub_vendor(row["name"])]


def create_custom_option(kind: str, name: str, user: dict) -> dict:
    from services.stylehub_assets_service import _is_hidden_stylehub_vendor, list_catalog_vendors
    name = _clean(name)
    if kind == "vendor" and _is_hidden_stylehub_vendor(name):
        raise HTTPException(400, "This vendor is hidden")
    builtins = list_catalog_vendors() if kind == "vendor" else ["Image", "Video"]
    for builtin in builtins:
        if builtin.casefold() == name.casefold():
            return {"id": None, "name": builtin, "removable": False, "usage_count": 0}
    table = _OPTION_TABLES[kind]
    with get_db(write=True) as conn:
        inserted = conn.execute(f"INSERT OR IGNORE INTO {table}(name,created_by) VALUES(?,?)", (name, user["id"]))
        row = dict(conn.execute(f"SELECT id,name FROM {table} WHERE name=? COLLATE NOCASE", (name,)).fetchone())
        if inserted.rowcount:
            _audit(conn, user, f"{kind}.create", table, row["id"], new=row)
        return {**row, "removable": True, "usage_count": _usage_count(conn, kind, row["name"])}


def delete_custom_option(kind: str, option_id: int, user: dict, confirm: bool = False) -> dict:
    table = _OPTION_TABLES[kind]
    with get_db(write=True) as conn:
        row = conn.execute(f"SELECT id,name FROM {table} WHERE id=?", (option_id,)).fetchone()
        if row is None:
            raise HTTPException(404, "Custom option not found")
        usage = _usage_count(conn, kind, row["name"])
        if usage and not confirm:
            raise HTTPException(409, {"message": "Assets using this option keep their saved text. Confirm removal.", "usage_count": usage})
        conn.execute(f"DELETE FROM {table} WHERE id=?", (option_id,))
        _audit(conn, user, f"{kind}.delete", table, option_id, old=dict(row))
        return {"success": True, "usage_count": usage}


def _column(conn, column_id: int) -> dict:
    row = conn.execute("SELECT * FROM stylehub_custom_columns WHERE id=? AND archived_at IS NULL", (column_id,)).fetchone()
    if row is None:
        raise HTTPException(404, "Column not found")
    return dict(row)


def _column_options(conn, column_id: int) -> list[dict]:
    return [dict(row) for row in conn.execute(
        "SELECT id,value FROM stylehub_custom_column_options WHERE column_id=? ORDER BY value COLLATE NOCASE", (column_id,))]


def list_columns() -> list[dict]:
    with get_db() as conn:
        columns = [dict(row) for row in conn.execute(
            "SELECT * FROM stylehub_custom_columns WHERE archived_at IS NULL ORDER BY sort_order,id")]
        options = conn.execute("""SELECT o.id,o.column_id,o.value FROM stylehub_custom_column_options o
            JOIN stylehub_custom_columns c ON c.id=o.column_id WHERE c.archived_at IS NULL ORDER BY o.value COLLATE NOCASE""").fetchall()
    option_map: dict[int, list[dict]] = {}
    for row in options:
        option_map.setdefault(row["column_id"], []).append({"id": row["id"], "value": row["value"]})
    return [{**column, "options": option_map.get(column["id"], [])} for column in columns]


def create_column(label: str, col_type: str, user: dict) -> dict:
    label = _clean(label, limit=80)
    if col_type not in {"dropdown", "text", "date"}:
        raise HTTPException(400, "Column type must be dropdown, text, or date")
    with get_db(write=True) as conn:
        key = "custom_" + uuid4().hex
        cursor = conn.execute("""INSERT INTO stylehub_custom_columns(key,label,col_type,sort_order,created_by)
            VALUES(?,?,?,(SELECT COALESCE(MAX(sort_order),-1)+1 FROM stylehub_custom_columns),?)""",
            (key, label, col_type, user["id"]))
        result = {**_column(conn, cursor.lastrowid), "options": []}
        _audit(conn, user, "column.create", "stylehub_custom_column", cursor.lastrowid, new=result)
        return result


def rename_column(column_id: int, label: str, user: dict) -> dict:
    label = _clean(label, limit=80)
    with get_db(write=True) as conn:
        old = _column(conn, column_id)
        conn.execute("UPDATE stylehub_custom_columns SET label=? WHERE id=?", (label, column_id))
        _audit(conn, user, "column.rename", "stylehub_custom_column", column_id, old=old, new={"label": label})
        return {**_column(conn, column_id), "options": _column_options(conn, column_id)}


def archive_column(column_id: int, user: dict) -> dict:
    # Soft delete: the column and its saved values stay in place, and the
    # Recycle Bin entry is written in the SAME transaction, so a column can
    # never disappear without a way back from Settings -> Recycle Bin.
    with get_db(write=True) as conn:
        old = _column(conn, column_id)
        conn.execute("UPDATE stylehub_custom_columns SET archived_at=CURRENT_TIMESTAMP WHERE id=?", (column_id,))
        conn.execute("""INSERT INTO recycle_bin
            (entity_type, entity_id, label, surface, payload, actor_id, actor_name, actor_email, actor_role, deleted_at)
            VALUES (?,?,?,?,?,?,?,?,?,datetime('now'))""",
            (BIN_COLUMN_TYPE, str(column_id), f'Pic Bank column "{old["label"]}"', "Pic Bank",
             json.dumps({"column": {"id": column_id, "key": old["key"], "label": old["label"]}}),
             user.get("id"), user.get("name") or user.get("username"), user.get("email"), user.get("role")))
        _audit(conn, user, "column.archive", "stylehub_custom_column", column_id, old=old)
    return {"success": True}


BIN_COLUMN_TYPE = "stylehub_column"


def can_restore(entity_type: str, payload: object) -> bool:
    column = payload.get("column") if isinstance(payload, dict) else None
    return entity_type == BIN_COLUMN_TYPE and isinstance(column, dict) and isinstance(column.get("id"), int)


def restore_deleted(entity_type: str, payload: dict, *, bin_id: int, user: dict) -> dict:
    """Un-archive a deleted column; its saved cell values were never removed."""
    if not can_restore(entity_type, payload):
        raise HTTPException(400, "Unsupported Pic Bank deletion")
    column_id = payload["column"]["id"]
    with get_db(write=True) as conn:
        # Claimed first: a second, concurrent restore finds it taken and rolls back.
        claimed = conn.execute("""UPDATE recycle_bin SET restored_at=datetime('now'), restored_by=?
            WHERE id=? AND restored_at IS NULL""", (user.get("email") or user.get("name"), bin_id)).rowcount
        if not claimed:
            raise HTTPException(409, "Already restored. Refresh the bin to see its current status.")
        restored = conn.execute("""UPDATE stylehub_custom_columns SET archived_at=NULL
            WHERE id=? AND archived_at IS NOT NULL""", (column_id,)).rowcount
        if not restored:
            raise HTTPException(409, "This column is no longer deleted; nothing was changed.")
        _audit(conn, user, "column.restore", "stylehub_custom_column", column_id, new={"restored": True})
    return {"columnRestored": column_id}


def list_column_options(column_id: int) -> list[dict]:
    with get_db() as conn:
        _column(conn, column_id)
        return _column_options(conn, column_id)


def create_column_option(column_id: int, value: str, user: dict) -> dict:
    value = _clean(value)
    with get_db(write=True) as conn:
        if _column(conn, column_id)["col_type"] != "dropdown":
            raise HTTPException(400, "Only dropdown columns have options")
        cursor = conn.execute("INSERT OR IGNORE INTO stylehub_custom_column_options(column_id,value) VALUES(?,?)", (column_id, value))
        row = dict(conn.execute("SELECT id,value FROM stylehub_custom_column_options WHERE column_id=? AND value=? COLLATE NOCASE", (column_id, value)).fetchone())
        if cursor.rowcount:
            _audit(conn, user, "column.option.create", "stylehub_custom_column", column_id, new=row)
        return row


def delete_column_option(column_id: int, option_id: int, user: dict) -> dict:
    with get_db(write=True) as conn:
        _column(conn, column_id)
        row = conn.execute("SELECT id,value FROM stylehub_custom_column_options WHERE id=? AND column_id=?", (option_id, column_id)).fetchone()
        if row is None:
            raise HTTPException(404, "Option not found")
        conn.execute("DELETE FROM stylehub_custom_column_options WHERE id=? AND column_id=?", (option_id, column_id))
        # A deleted option must not stay selected anywhere, or rows disagree with the list.
        cleared = conn.execute("DELETE FROM stylehub_custom_column_values WHERE column_id=? AND value=? COLLATE NOCASE",
                               (column_id, row["value"])).rowcount
        _audit(conn, user, "column.option.delete", "stylehub_custom_column", column_id, old={**dict(row), "cleared_rows": cleared})
    return {"success": True, "cleared": cleared}


def load_custom_values(conn, asset_ids: list[str]) -> dict[str, dict[str, str]]:
    values: dict[str, dict[str, str]] = {}
    for start in range(0, len(asset_ids), 500):
        batch = asset_ids[start:start + 500]
        placeholders = ",".join("?" for _ in batch)
        rows = conn.execute(f"""SELECT v.asset_id,c.key,v.value FROM stylehub_custom_column_values v
            JOIN stylehub_custom_columns c ON c.id=v.column_id
            WHERE c.archived_at IS NULL AND v.asset_id IN ({placeholders})""", batch)
        for row in rows:
            values.setdefault(row["asset_id"], {})[row["key"]] = row["value"]
    return values


def update_column_value(asset_id: str, column_id: int, value: str, user: dict) -> dict:
    if len(value) > 5000:
        raise HTTPException(400, "Value cannot exceed 5000 characters")
    with get_db(write=True) as conn:
        _asset(conn, asset_id)
        column = _column(conn, column_id)
        if column["col_type"] == "date" and value:
            value = _iso_date(value)
        if column["col_type"] == "dropdown" and value:
            option = conn.execute("SELECT value FROM stylehub_custom_column_options WHERE column_id=? AND value=? COLLATE NOCASE", (column_id, value)).fetchone()
            if option is None:
                raise HTTPException(400, "Add this dropdown option before selecting it")
            value = option["value"]
        old = conn.execute("SELECT value FROM stylehub_custom_column_values WHERE asset_id=? AND column_id=?", (asset_id, column_id)).fetchone()
        conn.execute("""INSERT INTO stylehub_custom_column_values(asset_id,column_id,value,updated_by)
            VALUES(?,?,?,?) ON CONFLICT(asset_id,column_id) DO UPDATE SET value=excluded.value,
            updated_by=excluded.updated_by,updated_at=CURRENT_TIMESTAMP""", (asset_id, column_id, value, user["id"]))
        _audit(conn, user, "column.value", "stylehub_asset", asset_id,
               old={column["key"]: old["value"] if old else ""}, new={column["key"]: value})
        return {"customColumns": load_custom_values(conn, [asset_id]).get(asset_id, {})}
