from __future__ import annotations

import hashlib
import json
from typing import Any

from database import get_db
from services.shipping_cost_control import (
    _read_dynamic_tab,
    discover_shipping_tabs,
    parse_spreadsheet_id,
    spreadsheet_url,
)


def _connection_id(dashboard_id: str, spreadsheet_id: str) -> str:
    digest = hashlib.sha1(f"{dashboard_id}:{spreadsheet_id}".encode("utf-8")).hexdigest()[:12]
    return f"sheet-{digest}"


def _tabs(value: Any) -> list[dict[str, Any]]:
    try:
        parsed = json.loads(value or "[]")
    except (TypeError, ValueError):
        parsed = []
    return parsed if isinstance(parsed, list) else []


def list_connections(dashboard_id: str) -> list[dict[str, Any]]:
    with get_db() as conn:
        rows = conn.execute(
            """SELECT id, name, spreadsheet_id, sheet_url, tabs_json, is_default, updated_by, updated_at
               FROM dashboard_sheet_connections WHERE dashboard_id=?
               ORDER BY is_default DESC, created_at, name""",
            (dashboard_id,),
        ).fetchall()
    return [{
        "id": row["id"], "name": row["name"], "spreadsheet_id": row["spreadsheet_id"],
        "sheet_url": row["sheet_url"], "tabs": _tabs(row["tabs_json"]),
        "is_default": bool(row["is_default"]), "configured": True,
        "updated_by": row["updated_by"], "updated_at": row["updated_at"],
    } for row in rows]


def save_connection(dashboard_id: str, spreadsheet_id: str, tabs: list[dict[str, Any]], user_id: int | None, *, connection_id: str = "", name: str = "") -> dict[str, Any]:
    clean_tabs: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in tabs:
        title = str(item.get("title") or "").strip()
        if not title or title in seen:
            continue
        seen.add(title)
        enabled = bool(item.get("enabled", True))
        clean_tabs.append({"title": title, "label": str(item.get("label") or title).strip() or title, "enabled": enabled, "show_as_tab": enabled and bool(item.get("show_as_tab", True))})
    connection_id = str(connection_id or "").strip() or _connection_id(dashboard_id, spreadsheet_id)
    name = str(name or "").strip() or "Google Sheet"
    with get_db(write=True) as conn:
        duplicate = conn.execute(
            "SELECT id FROM dashboard_sheet_connections WHERE dashboard_id=? AND spreadsheet_id=? AND id<>?",
            (dashboard_id, spreadsheet_id, connection_id),
        ).fetchone()
        if duplicate:
            raise ValueError("That Google Sheet is already connected")
        conn.execute("UPDATE dashboard_sheet_connections SET is_default=0 WHERE dashboard_id=?", (dashboard_id,))
        conn.execute(
            """INSERT INTO dashboard_sheet_connections
               (dashboard_id, id, name, spreadsheet_id, sheet_url, tabs_json, is_default, updated_by)
               VALUES (?, ?, ?, ?, ?, ?, 1, ?)
               ON CONFLICT(dashboard_id, id) DO UPDATE SET name=excluded.name,
                 spreadsheet_id=excluded.spreadsheet_id, sheet_url=excluded.sheet_url,
                 tabs_json=excluded.tabs_json, is_default=1, updated_by=excluded.updated_by,
                 updated_at=CURRENT_TIMESTAMP""",
            (dashboard_id, connection_id, name, spreadsheet_id, spreadsheet_url(spreadsheet_id), json.dumps(clean_tabs, ensure_ascii=False), user_id),
        )
    return next(item for item in list_connections(dashboard_id) if item["id"] == connection_id)


def delete_connection(dashboard_id: str, connection_id: str) -> None:
    with get_db(write=True) as conn:
        row = conn.execute("SELECT is_default FROM dashboard_sheet_connections WHERE dashboard_id=? AND id=?", (dashboard_id, connection_id)).fetchone()
        if not row:
            raise ValueError("That Google Sheet connection no longer exists")
        if row["is_default"]:
            raise ValueError("The default Google Sheet connection cannot be removed")
        conn.execute("DELETE FROM dashboard_sheet_connections WHERE dashboard_id=? AND id=?", (dashboard_id, connection_id))


def discover(sheet_url: str) -> dict[str, Any]:
    spreadsheet_id = parse_spreadsheet_id(sheet_url)
    return {"spreadsheet_id": spreadsheet_id, "sheet_url": spreadsheet_url(spreadsheet_id), "tabs": discover_shipping_tabs(spreadsheet_id, force_refresh=True)}


def load_default_connection_tabs(dashboard_id: str) -> dict[str, Any]:
    """Load only the selected worksheets from the active/default connection."""
    connections = list_connections(dashboard_id)
    if not connections:
        return {"active_connection_id": "", "connections": [], "dynamic_tabs": []}
    connection = next((item for item in connections if item.get("is_default")), connections[0])
    dynamic_tabs: list[dict[str, Any]] = []
    for spec in connection.get("tabs") or []:
        if not isinstance(spec, dict) or not spec.get("enabled", True) or not spec.get("show_as_tab", True):
            continue
        title = str(spec.get("title") or "").strip()
        if not title:
            continue
        dataset = _read_dynamic_tab(connection["spreadsheet_id"], title)
        if not dataset:
            continue
        tab_key = f'{connection["id"]}:{title}'
        for row in dataset.get("rows") or []:
            row["_row_id"] = f'{connection["id"]}:{row.get("_row_id", "")}'
        dynamic_tabs.append({
            **dataset,
            "tab_key": tab_key,
            "label": str(spec.get("label") or title).strip() or title,
            "connection_id": connection["id"],
            "connection_name": connection["name"],
            "sheet_url": connection["sheet_url"],
        })
    return {
        "active_connection_id": connection["id"],
        "connections": connections,
        "dynamic_tabs": dynamic_tabs,
    }
