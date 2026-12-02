"""Team-shared custom columns for dashboard tables (the Pic Bank "Add column" pattern).

A panel key is `<section>` or `<section>.<table>`; the section gates access, so a
column is readable by whoever can view that dashboard and editable by whoever can
edit it. Values are written one cell at a time, so two people editing different
cells never overwrite each other. Column order/visibility stay per user
(`/api/preferences`); only definitions and values are shared.
"""
from __future__ import annotations

import json
import re

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from auth import check_section_access, get_current_user
from dashboard_catalog import DASHBOARD_SECTIONS
from database import get_db
import routes.audit_dashboard as audit_dashboard_module
from routes.audit_dashboard import AUDITS, HUB_AUDIT_KEYS, audit_panel_key, live_item, panel_item_links

router = APIRouter(prefix="/api/panel-columns", tags=["panel-columns"])

_PANEL_RE = re.compile(r"^[a-z0-9_]{1,60}(\.[a-z0-9_]{1,60})?$")
_OFF_LIMITS = {"shipping_cost_control", "stylehub"}  # stylehub keeps its own custom-column store
_TYPES = {"text", "date", "dropdown", "number", "select", "radio", "checkbox", "toggle"}
# Same reason as the Number marker below: the table only allows text/date/dropdown, so the extra
# kinds are stored as one of those plus a marker. Text-like kinds keep the marker as their only
# "option"; choice kinds (select, radio) keep it as the first option, before the real choices.
_TEXT_MARKERS = {"number": "#number", "checkbox": "#checkbox", "toggle": "#toggle"}
_CHOICE_MARKERS = {"select": "#select", "radio": "#radio"}
_CHOICE_TYPES = {"dropdown", "select", "radio"}
# The table's CHECK constraint only allows text/date/dropdown, and rebuilding it would risk the
# values that reference it. A Number column is therefore stored as text with this marker in options_json.
_NUMBER_MARKER = ["#number"]
def _panel(panel_key: str, user: dict, *, edit: bool) -> str:
    section = panel_key.split(".", 1)[0]
    # Bot Management is not a dashboard section: the page is for admins only, and so are its tables' columns.
    if section == "bot_management" and _PANEL_RE.match(panel_key):
        if user.get("role") != "admin":
            raise HTTPException(403, "You do not have access to this panel")
        return panel_key
    if not _PANEL_RE.match(panel_key) or section in _OFF_LIMITS or section not in DASHBOARD_SECTIONS:
        raise HTTPException(404, "Unknown panel")
    if section == "audit" and any(audit_panel_key(key) == panel_key for key in HUB_AUDIT_KEYS.values()):
        raise HTTPException(404, "Unknown panel")
    # These two workspaces use the same SOP permission path as their records.
    # All other panels keep their existing section-only behavior.
    if panel_key.startswith(("tdo_sop.oos_", "tdo_sop.marketplaces_")):
        if not any(check_section_access(user, candidate, need_edit=edit) for candidate in ("sop", "tdo_sop")):
            raise HTTPException(403, "You do not have access to this SOP workspace")
        if panel_key.startswith("tdo_sop.oos_"):
            from routes.sop_oos_workspace_routes import _access
        else:
            from routes.sop_marketplaces import _access
        _access(user, edit=edit)
        return panel_key
    if section == "audit":
        # A template's columns follow that template's access (the Master Template's board: Products).
        section = next((audit.get("section", "audit") for key, audit in AUDITS.items() if audit_panel_key(key) == panel_key), section)
    if not check_section_access(user, section, need_edit=edit):
        raise HTTPException(403, "You do not have access to this panel")
    return panel_key


def _can_edit_panel(panel_key: str, user: dict) -> bool:
    try:
        _panel(panel_key, user, edit=True)
        return True
    except HTTPException as exc:
        if exc.status_code == 403:
            return False
        raise


def _who(user: dict) -> str:
    return user.get("email") or user.get("name") or str(user.get("id"))


def _clean_options(options: list[str]) -> list[str]:
    return list(dict.fromkeys(o.strip()[:120] for o in options if o.strip()))[:200]


def _column(conn, panel_key: str, column_id: int, *, parent_panel: str | None = None) -> dict:
    row = conn.execute("SELECT * FROM panel_custom_columns WHERE id=? AND panel_key IN (?, ?) AND archived_at IS NULL",
                       (column_id, panel_key, parent_panel or panel_key)).fetchone()
    if row is None:
        raise HTTPException(404, "Column not found")
    return _out(row)


def _out(row) -> dict:
    options = json.loads(row["options_json"] or "[]")
    if row["col_type"] == "text" and len(options) == 1:
        for kind, marker in _TEXT_MARKERS.items():
            if options[0] == marker:
                return {"id": row["id"], "label": row["label"], "type": kind, "options": []}
    if row["col_type"] == "dropdown" and options:
        for kind, marker in _CHOICE_MARKERS.items():
            if options[0] == marker:
                return {"id": row["id"], "label": row["label"], "type": kind, "options": options[1:]}
    return {"id": row["id"], "label": row["label"], "type": row["col_type"], "options": options}


# Columns added on Master Template / Products ("products") also show on every Master-linked
# page's table. Each page keeps its own values: an inheriting page's rows are stored as
# "<panel>::<row>", so a Collection row never shares a cell with a product style.
MASTER_COLUMNS_PANEL = "products"
_MASTER_INHERITORS = {
    "collection", "dropship_checker", "product_errors.vendor_tracker", "products.vendor_list",
    "returns", "returns.analysis", "risky_orders", "viktor_logs", "w_list.wholesale_oos",
    "warehouse", "warehouse.shipping_orders",
    "chargeback_risk", "customer_service.chargeback", "product_errors.listing", "products.listing",
    "preorder_dashboard.orders", "preorder_dashboard.lines",
}


def _inherits_master(panel_key: str) -> bool:
    # "<section>.mt_<table>": a Master-linked table without its own custom columns (shared table wrapper).
    return panel_key != MASTER_COLUMNS_PANEL and (
        panel_key in _MASTER_INHERITORS or panel_key.endswith(".oos_items") or panel_key.partition(".")[2].startswith("mt_"))


def _audit_panel(panel_key: str) -> tuple[str | None, str]:
    for key, audit in AUDITS.items():
        if audit_panel_key(key) == panel_key:
            parent = audit.get("parent_key") if audit_dashboard_module.SHARE_TEMPLATE_WITH_CHILDREN else None
            return key, audit_panel_key(parent) if parent else panel_key
    if _inherits_master(panel_key):
        return None, MASTER_COLUMNS_PANEL
    return None, panel_key


# Master Template columns. A column added on the Master Template's table (this panel) also appears on its children's
# tables, as Audit Template checks do. The flag says whether a child's rows are the Master Template's own rows (the same
# products, so a value typed in either is shared); any other child keeps its own values, stored as "<child>::<row>".
MASTER_TEMPLATE_PANEL = "products.master"
MASTER_CHILD_PANELS: dict[str, bool] = {"products": True, "w_list.overview": False}
_OWN_VALUE_PREFIXES = tuple(f"{child}::" for child, shares in MASTER_CHILD_PANELS.items() if not shares)


def _parent_of(panel_key: str) -> tuple[str | None, str, bool]:
    """(audit key, parent panel, shares rows with the parent). A panel without a parent is its own parent."""
    audit_key, parent_panel = _audit_panel(panel_key)
    if audit_key or parent_panel != panel_key:
        return audit_key, parent_panel, True
    if panel_key in MASTER_CHILD_PANELS:
        return None, MASTER_TEMPLATE_PANEL, MASTER_CHILD_PANELS[panel_key]
    return None, panel_key, True


def _visible_value_key(panel_key: str, column_panel: str, row_key: str, shares_rows: bool) -> str | None:
    """The row a stored value belongs to on this panel, or None when it is another child's own value."""
    if column_panel != panel_key and not shares_rows:
        prefix = f"{panel_key}::"
        return row_key[len(prefix):] if row_key.startswith(prefix) else None
    return None if row_key.startswith(_OWN_VALUE_PREFIXES) else row_key


def _audit_row_key(row_key: str) -> tuple[int, str]:
    item, separator, suffix = row_key.partition(":")
    return int(item) if item.isascii() and item.isdecimal() else 0, separator + suffix


class ColumnIn(BaseModel):
    label: str = Field(min_length=1, max_length=120)
    type: str = "text"
    options: list[str] = Field(default_factory=list)


class ColumnPatch(BaseModel):
    label: str | None = Field(default=None, min_length=1, max_length=120)
    options: list[str] | None = None


class ValueIn(BaseModel):
    row_key: str = Field(min_length=1, max_length=300)
    value: str = Field(max_length=5000)


@router.get("/{panel_key}")
def list_columns(panel_key: str, user: dict = Depends(get_current_user)):
    panel_key = _panel(panel_key, user, edit=False)
    audit_key, parent_panel, shares_rows = _parent_of(panel_key)
    with get_db() as conn:
        columns = []
        for row in conn.execute("""SELECT * FROM panel_custom_columns WHERE panel_key IN (?, ?)
                AND archived_at IS NULL ORDER BY panel_key = ?, sort_order, id""", (panel_key, parent_panel, panel_key)):
            column = _out(row)
            if row["panel_key"] != panel_key:
                column["inherited"] = True
            columns.append(column)
        links = panel_item_links(conn, audit_key) if audit_key else None
        children = {template: child for child, template in (links or {}).items() if template is not None}
        values: dict[str, dict[str, str]] = {}
        local_values: dict[str, dict[str, str]] = {}
        master_child = audit_key is None and parent_panel == MASTER_COLUMNS_PANEL and panel_key != MASTER_COLUMNS_PANEL
        prefix = f"{panel_key}::"
        for r in conn.execute("""SELECT v.row_key, v.column_id, v.value, c.panel_key AS column_panel FROM panel_custom_values v
                JOIN panel_custom_columns c ON c.id=v.column_id WHERE c.panel_key IN (?, ?) AND c.archived_at IS NULL""", (panel_key, parent_panel)):
            if master_child and r["column_panel"] == MASTER_COLUMNS_PANEL:
                # Master column on this page: only this page's own rows.
                if not r["row_key"].startswith(prefix):
                    continue
                values.setdefault(r["row_key"][len(prefix):], {})[str(r["column_id"])] = r["value"]
                continue
            if panel_key == MASTER_COLUMNS_PANEL and "::" in r["row_key"]:
                continue  # Another page's values in a Master column.
            row_id, suffix = _audit_row_key(r["row_key"]) if links is not None else (0, "")
            column_id = str(r["column_id"])
            if row_id in children:
                values.setdefault(f"{children[row_id]}{suffix}", {})[column_id] = r["value"]
            elif links is not None:
                if row_id in links:
                    local_values.setdefault(r["row_key"], {})[column_id] = r["value"]
            elif (row_key := _visible_value_key(panel_key, r["column_panel"], r["row_key"], shares_rows)) is not None:
                local_values.setdefault(row_key, {})[column_id] = r["value"]
        for row_key, row_values in local_values.items():
            values.setdefault(row_key, {}).update(row_values)
    return {"columns": columns, "values": values, "can_edit": _can_edit_panel(panel_key, user)}


@router.post("/{panel_key}", status_code=201)
def create_column(panel_key: str, payload: ColumnIn, user: dict = Depends(get_current_user)):
    panel_key = _panel(panel_key, user, edit=True)
    if payload.type not in _TYPES:
        raise HTTPException(400, "Unknown column type")
    if payload.type in _TEXT_MARKERS:
        options, stored_type = [_TEXT_MARKERS[payload.type]], "text"
    elif payload.type in _CHOICE_MARKERS:
        options, stored_type = [_CHOICE_MARKERS[payload.type], *_clean_options(payload.options)], "dropdown"
    else:
        options, stored_type = (_clean_options(payload.options) if payload.type == "dropdown" else []), payload.type
    with get_db(write=True) as conn:
        cursor = conn.execute("""INSERT INTO panel_custom_columns(panel_key,label,col_type,options_json,sort_order,created_by)
            VALUES(?,?,?,?,(SELECT COALESCE(MAX(sort_order),-1)+1 FROM panel_custom_columns WHERE panel_key=?),?)""",
            (panel_key, payload.label.strip(), stored_type, json.dumps(options), panel_key, _who(user)))
        return _column(conn, panel_key, cursor.lastrowid)


@router.patch("/{panel_key}/{column_id}")
def update_column(panel_key: str, column_id: int, payload: ColumnPatch, user: dict = Depends(get_current_user)):
    panel_key = _panel(panel_key, user, edit=True)
    with get_db(write=True) as conn:
        existing = _column(conn, panel_key, column_id)
        if payload.label is not None:
            conn.execute("UPDATE panel_custom_columns SET label=? WHERE id=?", (payload.label.strip(), column_id))
        # Only dropdown columns have options; this also keeps a Number column's marker intact.
        if payload.options is not None and existing["type"] in _CHOICE_TYPES:
            options = _clean_options(payload.options)
            marker = _CHOICE_MARKERS.get(existing["type"])
            conn.execute("UPDATE panel_custom_columns SET options_json=? WHERE id=?", (json.dumps([marker, *options] if marker else options), column_id))
            # Rows holding a removed option are cleared, so every row matches the option list.
            placeholders = ",".join("?" for _ in options) or "''"
            conn.execute(f"DELETE FROM panel_custom_values WHERE column_id=? AND value NOT IN ({placeholders})", (column_id, *options))
        return _column(conn, panel_key, column_id)


@router.delete("/{panel_key}/{column_id}")
def archive_column(panel_key: str, column_id: int, user: dict = Depends(get_current_user)):
    # Soft delete: values stay, so an accidental delete can be undone in the DB.
    panel_key = _panel(panel_key, user, edit=True)
    with get_db(write=True) as conn:
        _column(conn, panel_key, column_id)
        conn.execute("UPDATE panel_custom_columns SET archived_at=datetime('now') WHERE id=?", (column_id,))
    return {"success": True}


@router.put("/{panel_key}/{column_id}/value")
def save_value(panel_key: str, column_id: int, payload: ValueIn, user: dict = Depends(get_current_user)):
    panel_key = _panel(panel_key, user, edit=True)
    audit_key, parent_panel, shares_rows = _parent_of(panel_key)
    with get_db(write=True) as conn:
        if audit_key:
            item_id, suffix = _audit_row_key(payload.row_key)
            if not 0 < item_id < 2**63 or payload.row_key != f"{item_id}{suffix}":
                raise HTTPException(404, "Check not found")
            item = live_item(conn, audit_key, item_id)
            if suffix:
                data = json.loads(item["data_json"])
                if not any(step["id"] == suffix[1:] for step in json.loads(data.get("subtasks") or "[]")):
                    raise HTTPException(404, "Subtask not found")
        column = _column(conn, panel_key, column_id, parent_panel=parent_panel)
        value = payload.value.strip()
        row_key = payload.row_key
        if audit_key is None and parent_panel == MASTER_COLUMNS_PANEL and panel_key != MASTER_COLUMNS_PANEL:
            owner = conn.execute("SELECT panel_key FROM panel_custom_columns WHERE id=?", (column_id,)).fetchone()
            if owner and owner["panel_key"] == MASTER_COLUMNS_PANEL:
                row_key = f"{panel_key}::{payload.row_key}"
        if column["type"] in _CHOICE_TYPES and value and value not in column["options"]:
            raise HTTPException(400, "Pick one of the column's options")
        if column["type"] in ("checkbox", "toggle"):
            # Ticked / on is stored as "true"; unticked / off as empty.
            value = "true" if value.lower() in ("true", "1", "yes", "on") else ""
        if column["type"] == "number" and value:
            try:
                number = float(value.replace(",", ""))
            except ValueError:
                raise HTTPException(400, "Enter a number") from None
            if number != number or number in (float("inf"), float("-inf")):
                raise HTTPException(400, "Enter a number")
            value = value.replace(",", "")
        stored_key = row_key
        if stored_key == payload.row_key and not audit_key and not shares_rows and conn.execute(
                "SELECT panel_key FROM panel_custom_columns WHERE id=?", (column_id,)).fetchone()["panel_key"] != panel_key:
            stored_key = f"{panel_key}::{payload.row_key}"  # a Master Template column on a child with its own rows
        conn.execute("""INSERT INTO panel_custom_values(column_id,row_key,value,updated_by) VALUES(?,?,?,?)
            ON CONFLICT(column_id,row_key) DO UPDATE SET value=excluded.value, updated_by=excluded.updated_by, updated_at=datetime('now')""",
            (column_id, stored_key, value, _who(user)))
        if audit_key and parent_panel == panel_key:
            conn.execute("""DELETE FROM panel_custom_values WHERE column_id = ? AND row_key IN (
                SELECT CAST(id AS TEXT) || ? FROM audit_items WHERE template_item_id = ?
            )""", (column_id, suffix, item_id))
    return {"row_key": payload.row_key, "column_id": column_id, "value": value}
