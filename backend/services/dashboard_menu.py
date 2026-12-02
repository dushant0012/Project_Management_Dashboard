"""Persist dashboard availability without changing any account's grants."""
import copy
import json
import threading
import time

from fastapi import HTTPException

from audit import record_audit
from dashboard_catalog import CATALOG_PATH, available_capabilities, installed_dashboards, permission_sections, resolved_dashboard_routes
from database import get_db
from services.wlist_integrations import sheet_tab_enabled
from services.connection_sheets import connection_sheet_tab_enabled

_menu_cache_lock = threading.Lock()
_menu_cache: dict = {"at": 0.0, "value": None, "generation": 0}
_MENU_CACHE_TTL = 15.0


def invalidate_menu_cache() -> None:
    with _menu_cache_lock:
        _menu_cache["value"] = None
        _menu_cache["at"] = 0.0
        _menu_cache["generation"] += 1


def ensure_dashboard_menu_schema() -> None:
    # Startup-only, idempotent migration using a short serialized write.
    # Keep historical removal markers readable without restoring hidden entries.
    with get_db(write=True) as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS dashboard_menu_overrides (
                dashboard_id TEXT PRIMARY KEY,
                enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
                removed INTEGER NOT NULL DEFAULT 0 CHECK(removed IN (0, 1)),
                revision INTEGER NOT NULL CHECK(revision > 0),
                updated_by INTEGER NOT NULL,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
        """)
        # Tab switches are global, like dashboard switches; absent rows mean "on".
        conn.execute("""
            CREATE TABLE IF NOT EXISTS dashboard_tab_overrides (
                dashboard_id TEXT NOT NULL,
                tab_key TEXT NOT NULL,
                enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
                revision INTEGER NOT NULL CHECK(revision > 0),
                updated_by INTEGER NOT NULL,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (dashboard_id, tab_key)
            )
        """)


def menu_snapshot(conn=None, *, attached: bool = False) -> dict:
    use_cache = conn is None and not attached
    if use_cache:
        now = time.monotonic()
        with _menu_cache_lock:
            cached = _menu_cache["value"]
            if cached is not None and now - float(_menu_cache["at"]) < _MENU_CACHE_TTL:
                return copy.deepcopy(cached)
    if conn is None:
        with _menu_cache_lock:
            generation = _menu_cache["generation"]
        with get_db() as db:
            snapshot = menu_snapshot(db)
        with _menu_cache_lock:
            # A save that landed while this read was open must not be cached over.
            if generation == _menu_cache["generation"]:
                _menu_cache["value"] = snapshot
                _menu_cache["at"] = time.monotonic()
        return copy.deepcopy(snapshot)
    table = "app_data.dashboard_menu_overrides" if attached else "dashboard_menu_overrides"
    overrides = {row["dashboard_id"]: dict(row) for row in conn.execute(f"SELECT * FROM {table}")}
    tab_table = "app_data.dashboard_tab_overrides" if attached else "dashboard_tab_overrides"
    tab_states = {(row["dashboard_id"], row["tab_key"]): dict(row) for row in conn.execute(f"SELECT * FROM {tab_table}")}
    customization_table = "app_data.dashboard_customizations" if attached else "dashboard_customizations"
    try:
        customizations = {
            row["dashboard_id"]: json.loads(row["config_json"] or "{}")
            for row in conn.execute(f"SELECT dashboard_id, config_json FROM {customization_table}")
        }
    except Exception:
        customizations = {}
    dashboards = []
    for definition in installed_dashboards():
        definition = dict(definition)
        general = customizations.get(definition["id"], {}).get("general", {})
        if isinstance(general, dict):
            if str(general.get("display_name") or "").strip():
                definition["label"] = str(general["display_name"]).strip()[:100]
        state = overrides.get(definition["id"], {})
        locked = definition["locked"]
        if state.get("removed") and not locked:
            continue
        dashboards.append({
            **definition,
            "enabled": True if locked else bool(state.get("enabled", definition["default_enabled"])),
            "removed": False,
            "revision": state.get("revision", 0),
            "tabs": [
                {
                    "key": tab["key"], "label": tab["label"], "locked": bool(tab.get("locked")),
                    "enabled": (True if tab.get("locked") else bool(tab_states.get((definition["id"], tab["key"]), {}).get("enabled", 1)))
                    and connection_sheet_tab_enabled(definition["id"], tab["key"])
                    and (definition["id"] != "customer_master" or sheet_tab_enabled(tab["key"])),
                    "integration_detached": not connection_sheet_tab_enabled(definition["id"], tab["key"])
                    or (definition["id"] == "customer_master" and not sheet_tab_enabled(tab["key"])),
                    "revision": tab_states.get((definition["id"], tab["key"]), {}).get("revision", 0),
                }
                for tab in definition.get("tabs", [])
            ],
        })
    # A redirect is only installed while its destination remains in the menu.
    # Apply this after tombstones as well as catalogue/module filtering, so the
    # permission catalogue and frontend agree for historically removed targets.
    dashboards = resolved_dashboard_routes(dashboards)
    # Redirect availability follows its destination, while the persisted alias
    # preference survives temporarily turning the destination off.
    enabled_paths = {row["path"] for row in dashboards if row["enabled"] and not row.get("redirect")}
    pending = [row for row in dashboards if row["enabled"] and row.get("redirect")]
    while pending:
        ready = [row for row in pending if row["redirect"].split("?")[0] in enabled_paths]
        if not ready:
            break
        enabled_paths.update(row["path"] for row in ready)
        pending = [row for row in pending if row["path"] not in enabled_paths]
    for row in dashboards:
        if row.get("redirect"):
            row["enabled"] = row["path"] in enabled_paths
    return {
        "dashboards": dashboards,
        "capabilities": available_capabilities(dashboards),
        "revision": sum(row["revision"] for row in overrides.values()) + int(CATALOG_PATH.stat().st_mtime if CATALOG_PATH.is_file() else 0),
    }


def active_permission_sections(conn=None, *, attached: bool = False) -> tuple[str, ...]:
    # Off dashboards remain assignable and retain saved access for re-enabling.
    return permission_sections(menu_snapshot(conn, attached=attached)["dashboards"])


def change_dashboard(dashboard_id: str, expected_revision: int, admin: dict, *, enabled: bool) -> dict:
    definition = next((row for row in installed_dashboards() if row["id"] == dashboard_id), None)
    if definition is None:
        raise HTTPException(status_code=404, detail="Dashboard is not installed")
    if definition["locked"]:
        raise HTTPException(status_code=409, detail="Settings must remain available")
    with get_db(write=True) as conn:
        row = conn.execute("SELECT * FROM dashboard_menu_overrides WHERE dashboard_id = ?", (dashboard_id,)).fetchone()
        previous = dict(row) if row else {
            "enabled": int(definition["default_enabled"]), "removed": 0, "revision": 0,
        }
        if previous["removed"]:
            raise HTTPException(status_code=404, detail="Dashboard has been removed from the menu")
        if previous["revision"] != expected_revision:
            raise HTTPException(status_code=409, detail="Dashboard menu changed. Reload before saving again.")
        if definition.get("redirect"):
            current = menu_snapshot(conn)["dashboards"]
            destination = next((item for item in current if item["path"] == definition["redirect"].split("?")[0]), None)
            if destination is None or not any(item["id"] == dashboard_id for item in current):
                raise HTTPException(status_code=404, detail="Dashboard destination is no longer available")
            if enabled and not destination["enabled"]:
                raise HTTPException(status_code=409, detail=f"Turn on {destination['label']} before enabling {definition['label']}.")
        following = {"enabled": int(enabled), "revision": previous["revision"] + 1}
        record_audit(
            user=admin, action="dashboard_menu.update",
            resource_type="dashboard_menu", resource_id=dashboard_id,
            old_value={key: previous[key] for key in following}, new_value=following,
            reason="Dashboard menu updated in Settings", conn=conn,
        )
        conn.execute("""
            INSERT INTO dashboard_menu_overrides (dashboard_id, enabled, revision, updated_by)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(dashboard_id) DO UPDATE SET
                enabled = excluded.enabled,
                revision = excluded.revision, updated_by = excluded.updated_by,
                updated_at = CURRENT_TIMESTAMP
        """, (dashboard_id, following["enabled"], following["revision"], admin["id"]))
        snapshot = menu_snapshot(conn)
    invalidate_menu_cache()
    return snapshot


def change_dashboard_tab(dashboard_id: str, tab_key: str, expected_revision: int, admin: dict, *, enabled: bool) -> dict:
    if enabled and not connection_sheet_tab_enabled(dashboard_id, tab_key):
        raise HTTPException(status_code=409, detail="Reconnect Connection Sheet views in code before enabling this tab.")
    if dashboard_id == "customer_master" and enabled and not sheet_tab_enabled(tab_key):
        raise HTTPException(status_code=409, detail="Reconnect this W-List sheet integration in server configuration before enabling the tab.")
    definition = next((row for row in installed_dashboards() if row["id"] == dashboard_id), None)
    if definition is None:
        raise HTTPException(status_code=404, detail="Dashboard is not installed")
    tab = next((item for item in definition.get("tabs", []) if item["key"] == tab_key), None)
    if tab is None:
        raise HTTPException(status_code=404, detail="Tab is not registered for this dashboard")
    if tab.get("locked"):
        raise HTTPException(status_code=409, detail=f"{tab['label']} is the main tab and stays on")
    with get_db(write=True) as conn:
        row = conn.execute(
            "SELECT * FROM dashboard_tab_overrides WHERE dashboard_id = ? AND tab_key = ?", (dashboard_id, tab_key),
        ).fetchone()
        previous = dict(row) if row else {"enabled": 1, "revision": 0}
        if previous["revision"] != expected_revision:
            raise HTTPException(status_code=409, detail="Tab settings changed. Reload before saving again.")
        following = {"enabled": int(enabled), "revision": previous["revision"] + 1}
        record_audit(
            user=admin, action="dashboard_menu.tab_update",
            resource_type="dashboard_tab", resource_id=f"{dashboard_id}.{tab_key}",
            old_value={key: previous[key] for key in following}, new_value=following,
            reason="Dashboard tab updated in Settings", conn=conn,
        )
        conn.execute("""
            INSERT INTO dashboard_tab_overrides (dashboard_id, tab_key, enabled, revision, updated_by)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(dashboard_id, tab_key) DO UPDATE SET
                enabled = excluded.enabled, revision = excluded.revision,
                updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP
        """, (dashboard_id, tab_key, following["enabled"], following["revision"], admin["id"]))
        snapshot = menu_snapshot(conn)
    invalidate_menu_cache()
    return snapshot
