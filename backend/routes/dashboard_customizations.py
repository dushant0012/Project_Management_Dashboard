"""Global, presentation-only customization for opted-in coded dashboards."""
from __future__ import annotations

import json
from typing import Any, Dict

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from auth import get_current_user
from dashboard_section_registry import DASHBOARD_SECTION_REGISTRY, can_customize_dashboard, dashboard_section
from database import get_db


router = APIRouter(prefix="/api/dashboard-customizations", tags=["Dashboard Customizations"])

SUPPORTED_DASHBOARDS = set(DASHBOARD_SECTION_REGISTRY)
class DashboardCustomizationRequest(BaseModel):
    config: Dict[str, Any] = Field(default_factory=dict)


def _can_customize(dashboard_id: str, user: dict) -> bool:
    registration = dashboard_section(dashboard_id)
    return bool(registration and can_customize_dashboard(user, registration))


def _text(value: Any, maximum: int, fallback: str = "") -> str:
    result = str(value or "").strip()
    return result[:maximum] if result else fallback


def _sanitize_shipping(config: Dict[str, Any], default_title: str = "Shipping Cost Control") -> Dict[str, Any]:
    """Allow only the same settings exposed by the Custom Page builder."""
    general = config.get("general") if isinstance(config.get("general"), dict) else {}
    tools = config.get("tools") if isinstance(config.get("tools"), dict) else {}
    raw_tools_by_tab = config.get("tools_by_tab") if isinstance(config.get("tools_by_tab"), dict) else {}
    defaults = config.get("default_filters") if isinstance(config.get("default_filters"), dict) else {}
    allowed_filters = {"period", "channel", "exception"}
    raw_filter_columns = config.get("filter_columns")
    raw_tab_labels = config.get("tab_labels") if isinstance(config.get("tab_labels"), dict) else {}
    raw_hidden_tabs = config.get("hidden_tabs") if isinstance(config.get("hidden_tabs"), list) else []
    raw_tab_order = config.get("tab_order") if isinstance(config.get("tab_order"), list) else []
    raw_row_modal = config.get("row_modal") if isinstance(config.get("row_modal"), dict) else {}
    raw_tabs_by_sheet = raw_row_modal.get("tabs_by_sheet") if isinstance(raw_row_modal.get("tabs_by_sheet"), dict) else {}
    raw_color_rules = raw_row_modal.get("column_color_rules_by_sheet") if isinstance(raw_row_modal.get("column_color_rules_by_sheet"), dict) else {}
    allowed_modal_kinds = {"field", "details", "text", "number", "url", "tags", "notes", "status", "metric", "analytics", "task", "comparison", "attachment"}
    enabled_by_sheet = {}
    raw_enabled_sheets = raw_row_modal.get("enabled_by_sheet") if isinstance(raw_row_modal.get("enabled_by_sheet"), dict) else {}
    for sheet, enabled in list(raw_enabled_sheets.items())[:100]:
        sheet_name = _text(sheet, 100)
        if sheet_name:
            enabled_by_sheet[sheet_name] = bool(enabled)
    tabs_by_sheet: Dict[str, list[dict[str, Any]]] = {}
    column_color_rules_by_sheet: Dict[str, dict[str, list[dict[str, str]]]] = {}
    allowed_colors = {"red", "green", "yellow", "blue", "purple", "gray"}
    for sheet, columns in list(raw_color_rules.items())[:100]:
        sheet_name = _text(sheet, 100)
        if not sheet_name or not isinstance(columns, dict):
            continue
        clean_columns = {}
        for column, rules in list(columns.items())[:200]:
            column_name = _text(column, 200)
            if not column_name or not isinstance(rules, list):
                continue
            clean_rules = []
            for rule in rules[:50]:
                if not isinstance(rule, dict):
                    continue
                value = _text(rule.get("value"), 500)
                color = _text(rule.get("color"), 20)
                if value and color in allowed_colors:
                    clean_rules.append({"value": value, "color": color})
            if clean_rules:
                clean_columns[column_name] = clean_rules
        if clean_columns:
            column_color_rules_by_sheet[sheet_name] = clean_columns
    for sheet, raw_tabs in list(raw_tabs_by_sheet.items())[:100]:
        sheet_name = _text(sheet, 100)
        if not sheet_name or not isinstance(raw_tabs, list):
            continue
        clean_tabs = []
        seen_ids = set()
        for index, item in enumerate(raw_tabs[:50]):
            if not isinstance(item, dict):
                continue
            tab_id = _text(item.get("id"), 80)
            kind = _text(item.get("kind"), 20)
            has_contents = isinstance(item.get("contents"), list)
            if not tab_id or tab_id in seen_ids or (not has_contents and kind not in allowed_modal_kinds):
                continue
            seen_ids.add(tab_id)
            try:
                order = int(item.get("order", index))
            except (TypeError, ValueError):
                order = index
            raw_contents = item.get("contents") if isinstance(item.get("contents"), list) else []
            if not raw_contents and kind in allowed_modal_kinds:
                raw_contents = [{"id": f"{tab_id}-content", "label": item.get("label"), "kind": kind, "source_column": item.get("source_column"), "order": 0}]
            clean_contents = []
            content_ids = set()
            for content_index, content in enumerate(raw_contents[:30]):
                if not isinstance(content, dict):
                    continue
                content_kind = _text(content.get("kind"), 20)
                content_id = _text(content.get("id"), 80)
                if not content_id or content_id in content_ids or content_kind not in allowed_modal_kinds:
                    continue
                content_ids.add(content_id)
                try:
                    content_order = int(content.get("order", content_index))
                except (TypeError, ValueError):
                    content_order = content_index
                try:
                    content_width = int(content.get("width", 0) or 0)
                except (TypeError, ValueError):
                    content_width = 0
                try:
                    content_height = int(content.get("height", 0) or 0)
                except (TypeError, ValueError):
                    content_height = 0
                clean_contents.append({
                    "id": content_id,
                    "label": _text(content.get("label"), 100, "Untitled"),
                    "kind": content_kind,
                    "source_column": _text(content.get("source_column"), 200),
                    "secondary_source_column": _text(content.get("secondary_source_column"), 200),
                    "order": max(0, min(content_order, 1000)),
                    **({"width": max(240, min(content_width, 1600))} if content_width else {}),
                    **({"height": max(140, min(content_height, 1200))} if content_height else {}),
                })
            if not clean_contents and not has_contents:
                continue
            clean_tabs.append({
                "id": tab_id,
                "label": _text(item.get("label"), 100, "Untitled"),
                "visible": bool(item.get("visible", True)),
                "order": max(0, min(order, 1000)),
                "contents": clean_contents,
            })
        tabs_by_sheet[sheet_name] = clean_tabs
    filter_columns = (
        list(dict.fromkeys(str(value) for value in raw_filter_columns if str(value) in allowed_filters))
        if isinstance(raw_filter_columns, list)
        else ["period", "channel", "exception"]
    )
    clean_global_tools = {
        "search": bool(tools.get("search", True)),
        "filter": bool(tools.get("filter", True)),
        "table": bool(tools.get("table", True)),
        "columns": bool(tools.get("columns", True)),
        "sorting": bool(tools.get("sorting", True)),
        "pagination": bool(tools.get("pagination", True)),
        "show_sync": bool(tools.get("show_sync", True)),
        "show_export": bool(tools.get("show_export", True)),
    }
    clean_tools_by_tab = {}
    for tab_key, tab_tools in list(raw_tools_by_tab.items())[:200]:
        key = _text(tab_key, 240)
        if not key or not isinstance(tab_tools, dict):
            continue
        clean_tools_by_tab[key] = {name: bool(tab_tools.get(name, default)) for name, default in clean_global_tools.items()}
    return {
        "version": 1,
        "general": {"display_name": _text(general.get("display_name"), 100, default_title)},
        "tools": clean_global_tools,
        "tools_by_tab": clean_tools_by_tab,
        "filter_columns": filter_columns,
        "tab_labels": {
            str(key)[:240]: _text(value, 100)
            for key, value in list(raw_tab_labels.items())[:100]
            if _text(key, 240) and _text(value, 100)
        },
        "hidden_tabs": list(dict.fromkeys(_text(value, 240) for value in raw_hidden_tabs if _text(value, 240)))[:100],
        "tab_order": list(dict.fromkeys(_text(value, 240) for value in raw_tab_order if _text(value, 240)))[:100],
        "default_filters": {
            "period": _text(defaults.get("period"), 120, "latest"),
            "channel": _text(defaults.get("channel"), 120, "all"),
            "exception": _text(defaults.get("exception"), 160, "all"),
            "search": "",
        },
        "row_modal": {"tabs_by_sheet": tabs_by_sheet, "enabled_by_sheet": enabled_by_sheet, "column_color_rules_by_sheet": column_color_rules_by_sheet},
    }


def _sanitize(dashboard_id: str, config: Dict[str, Any]) -> Dict[str, Any]:
    if dashboard_id == "shipping_cost_control":
        return _sanitize_shipping(config)
    if dashboard_id == "returns":
        return _sanitize_shipping(config, "Returns Dashboard")
    if dashboard_id == "product_errors":
        return _sanitize_shipping(config, "Listing & Competitor Tracking")
    if dashboard_id == "dispatch_board":
        result = _sanitize_shipping(config, "Order Desk")
        allowed_tabs = {"orders", "risky", "cs", "settings"}
        allowed_columns = {"Picked", "Order", "Style", "SKU", "Price", "Sales tag", "Store", "Flags"}
        raw_visible = config.get("visible_columns_by_tab") if isinstance(config.get("visible_columns_by_tab"), dict) else {}
        raw_filters = config.get("filter_columns_by_tab") if isinstance(config.get("filter_columns_by_tab"), dict) else {}
        result["visible_columns_by_tab"] = {
            tab: list(dict.fromkeys(str(column) for column in columns if str(column) in allowed_columns))
            for tab, columns in raw_visible.items()
            if tab in allowed_tabs and isinstance(columns, list)
        }
        result["filter_columns_by_tab"] = {
            tab: list(dict.fromkeys(str(column) for column in columns if str(column) in allowed_columns))
            for tab, columns in raw_filters.items()
            if tab in allowed_tabs and isinstance(columns, list)
        }
        result["filter_columns"] = list(dict.fromkeys(
            str(column) for column in config.get("filter_columns", []) if str(column) in allowed_columns
        )) if isinstance(config.get("filter_columns"), list) else []
        return result
    raise HTTPException(status_code=404, detail="Dashboard customization is not supported")


@router.get("/{dashboard_id}")
def get_dashboard_customization(dashboard_id: str, user: dict = Depends(get_current_user)):
    if dashboard_id not in SUPPORTED_DASHBOARDS:
        raise HTTPException(status_code=404, detail="Dashboard customization is not supported")
    with get_db() as conn:
        row = conn.execute(
            "SELECT config_json, updated_by, updated_at FROM dashboard_customizations WHERE dashboard_id=?",
            (dashboard_id,),
        ).fetchone()
    stored = {}
    if row:
        try:
            stored = json.loads(row["config_json"] or "{}")
        except (TypeError, ValueError):
            stored = {}
    return {
        "dashboard_id": dashboard_id,
        "config": _sanitize(dashboard_id, stored),
        "customized": bool(row),
        "can_customize": _can_customize(dashboard_id, user),
        "updated_by": row["updated_by"] if row else None,
        "updated_at": row["updated_at"] if row else None,
    }


@router.put("/{dashboard_id}")
def save_dashboard_customization(
    dashboard_id: str,
    payload: DashboardCustomizationRequest,
    user: dict = Depends(get_current_user),
):
    if not _can_customize(dashboard_id, user):
        raise HTTPException(status_code=403, detail="Dashboard customization access is required")
    if dashboard_id not in SUPPORTED_DASHBOARDS:
        raise HTTPException(status_code=404, detail="Dashboard customization is not supported")
    config = _sanitize(dashboard_id, payload.config)
    encoded = json.dumps(config, ensure_ascii=False, separators=(",", ":"))
    if len(encoded.encode("utf-8")) > 100_000:
        raise HTTPException(status_code=413, detail="Dashboard customization is too large")
    with get_db(write=True) as conn:
        conn.execute(
            """INSERT INTO dashboard_customizations (dashboard_id, config_json, updated_by)
               VALUES (?, ?, ?)
               ON CONFLICT(dashboard_id) DO UPDATE SET
                 config_json=excluded.config_json, updated_by=excluded.updated_by, updated_at=CURRENT_TIMESTAMP""",
            (dashboard_id, encoded, user.get("id")),
        )
    from services.dashboard_menu import invalidate_menu_cache
    invalidate_menu_cache()
    return {"dashboard_id": dashboard_id, "config": config, "customized": True, "can_customize": True}


@router.delete("/{dashboard_id}")
def reset_dashboard_customization(dashboard_id: str, user: dict = Depends(get_current_user)):
    if not _can_customize(dashboard_id, user):
        raise HTTPException(status_code=403, detail="Dashboard customization access is required")
    if dashboard_id not in SUPPORTED_DASHBOARDS:
        raise HTTPException(status_code=404, detail="Dashboard customization is not supported")
    with get_db(write=True) as conn:
        conn.execute("DELETE FROM dashboard_customizations WHERE dashboard_id=?", (dashboard_id,))
    from services.dashboard_menu import invalidate_menu_cache
    invalidate_menu_cache()
    return {"dashboard_id": dashboard_id, "customized": False, "status": "reset"}
