"""Internal Viktor tools for the signed-in TDO OS chat.

This catalog is intentionally separate from the external MCP registry.  It
reuses the dashboard's existing collectors, but it has no section-permission
filter: every authenticated chat user receives the same catalog.
"""
from __future__ import annotations

import json
import re
import sqlite3
from datetime import datetime, timezone
from time import perf_counter
from typing import Any, Callable

from config import settings
from database import get_db
from services import dashboard_mcp_tools, task_directory
from services.sheets import read_sheet_cached
from services.task_tracker_schema import ensure_task_tracker_schema
from services.viktor_assistant import (
    _ads_department_snapshot,
    _chargeback_risk_snapshot,
    _clone_detection_snapshot,
    _collection_snapshot,
    _content_dashboard_snapshot,
    _create_ai_task,
    _customer_master_snapshot,
    _customer_service_snapshot,
    _dropship_checker_snapshot,
    _klaviyo_snapshot,
    _listing_maintenance_snapshot,
    _master_product_snapshot,
    _missed_calls_snapshot,
    _preorder_dashboard_snapshot,
    _reviews_dashboard_snapshot,
    _returns_snapshot,
    _risky_orders_snapshot,
    _security_audit_snapshot,
    _seo_dashboard_snapshot,
    _shipping_cost_snapshot,
    _shipstation_exceptions_snapshot,
    _social_media_snapshot,
    _sop_snapshot,
    _stylehub_snapshot,
    _viktor_logs_snapshot,
)
from services.workfolio_service import fetch_workfolio_productivity


ToolHandler = Callable[[dict[str, Any], dict[str, Any]], Any]


def _question(args: dict[str, Any]) -> str:
    return str(args.get("question") or args.get("query") or "").strip()


def _question_snapshot(fn: Callable[..., dict[str, Any]]) -> ToolHandler:
    def run(args: dict[str, Any], _user: dict[str, Any]) -> dict[str, Any]:
        return fn(_question(args))

    return run


def _plain_snapshot(fn: Callable[..., dict[str, Any]]) -> ToolHandler:
    def run(_args: dict[str, Any], _user: dict[str, Any]) -> dict[str, Any]:
        return fn()

    return run


def _master_products(args: dict[str, Any], _user: dict[str, Any]) -> dict[str, Any]:
    history = args.get("history") if isinstance(args.get("history"), list) else []
    snapshot = _master_product_snapshot(_question(args), history=history)
    rows = snapshot.get("rows")
    if isinstance(rows, list):
        dashboard_mcp_tools._attach_product_costs(rows)
    return snapshot


def _task_search(args: dict[str, Any], _user: dict[str, Any]) -> dict[str, Any]:
    query = str(args.get("query") or "").strip()
    status = str(args.get("status") or "").strip()
    assignee = str(args.get("assignee") or "").strip()
    limit = max(1, min(50, int(args.get("limit") or 20)))
    clauses = ["COALESCE(is_archived, 0) = 0"]
    values: list[Any] = []
    if query:
        clauses.append("(title LIKE ? OR description LIKE ? OR display_id LIKE ?)")
        needle = f"%{query}%"
        values.extend([needle, needle, needle])
    if status:
        clauses.append("status = ?")
        values.append(status)
    if assignee:
        match = next(
            (
                item
                for item in task_directory.list_users(active_only=False)
                if assignee.lower() in {
                    str(item.get("name") or "").lower(),
                    str(item.get("email") or "").lower(),
                }
            ),
            None,
        )
        if match:
            clauses.append("assignee_id = ?")
            values.append(int(match["id"]))
        else:
            return {"count": 0, "tasks": [], "note": f"No dashboard user matched '{assignee}'."}
    values.append(limit)
    with get_db() as conn:
        ensure_task_tracker_schema(conn)
        rows = [
            dict(row)
            for row in conn.execute(
                f"SELECT * FROM tasks WHERE {' AND '.join(clauses)} "
                "ORDER BY COALESCE(updated_at, created_at) DESC LIMIT ?",
                values,
            ).fetchall()
        ]
    task_directory.attach_names(rows, "assignee_id", "created_by")
    return {"count": len(rows), "tasks": rows}


def _resolve_assignee(value: str) -> dict[str, Any] | None:
    needle = value.strip().lower()
    users = task_directory.list_users(active_only=True)
    exact = [
        user
        for user in users
        if needle in {
            str(user.get("name") or "").lower(),
            str(user.get("email") or "").lower(),
            str(user.get("email") or "").split("@", 1)[0].lower(),
        }
    ]
    if exact:
        return exact[0]
    partial = [
        user
        for user in users
        if needle in str(user.get("name") or "").lower()
        or needle in str(user.get("email") or "").lower()
    ]
    return partial[0] if len(partial) == 1 else None


def _explicit_confirmation(value: str) -> bool:
    normalized = re.sub(r"[^a-z0-9]+", " ", value.lower()).strip()
    return normalized in {
        "yes",
        "confirmed",
        "confirm",
        "proceed",
        "go ahead",
        "create it",
        "yes create it",
        "yes proceed",
    }


def _create_task(args: dict[str, Any], user: dict[str, Any]) -> dict[str, Any]:
    if args.get("confirmed") is not True or not _explicit_confirmation(str(user.get("_latest_user_message") or "")):
        return {
            "requires_confirmation": True,
            "message": "Ask the user to confirm the task details before creating it.",
            "proposed_task": {
                key: args.get(key)
                for key in ("assignee", "title", "description", "due_date", "priority", "style", "vendor")
                if args.get(key) not in (None, "")
            },
        }
    assignee = _resolve_assignee(str(args.get("assignee") or ""))
    if not assignee:
        raise ValueError("assignee must uniquely match an active dashboard user")
    due_date = str(args.get("due_date") or "").strip()
    try:
        datetime.strptime(due_date, "%Y-%m-%d")
    except ValueError as exc:
        raise ValueError("due_date must use YYYY-MM-DD") from exc
    parsed = {
        "assignee": assignee,
        "title": str(args.get("title") or "").strip(),
        "description": str(args.get("description") or "").strip(),
        "due_date": due_date,
        "priority": str(args.get("priority") or "Medium"),
        "style": str(args.get("style") or "").strip() or None,
        "vendor": str(args.get("vendor") or "").strip() or None,
        "retail_price": str(args.get("retail_price") or "").strip() or None,
    }
    if not parsed["title"]:
        raise ValueError("title is required")
    return {"created": True, "task": _create_ai_task(parsed, user)}


def _update_product_cost(args: dict[str, Any], user: dict[str, Any]) -> dict[str, Any]:
    latest_reply = re.sub(r"[^a-z]+", "", str(user.get("_latest_user_message") or "").lower())
    if latest_reply == "no":
        return {
            "cancelled": True,
            "message": "Cost change cancelled. Nothing was changed.",
            "proposed_update": {
                "operation": args.get("operation"),
                "style_number": args.get("style_number"),
                "cost": args.get("cost"),
            },
        }
    confirmed = args.get("confirmed") is True and latest_reply == "yes"
    result = dashboard_mcp_tools._update_product_cost({**args, "confirmed": confirmed})
    return json.loads(result["content"][0]["text"])


def _productivity(_args: dict[str, Any], _user: dict[str, Any]) -> dict[str, Any]:
    payload = fetch_workfolio_productivity(force_refresh=False, viewer=_user)
    employees = []
    for employee in (payload.get("employees") or {}).values():
        employees.append(
            {
                "name": employee.get("name"),
                "stats": employee.get("stats") or {},
                "days": (employee.get("days") or [])[-14:],
                "weeklyApps": (employee.get("weeklyApps") or [])[:10],
            }
        )
    return {
        "title": payload.get("title"),
        "period": payload.get("period"),
        "dates": payload.get("dates") or [],
        "employees": employees,
    }


def _alt_tag(_args: dict[str, Any], _user: dict[str, Any]) -> dict[str, Any]:
    match = re.search(r"/d/([A-Za-z0-9_-]+)", str(settings.ALT_TAG_SHEET_URL or ""))
    if not match:
        return {"available": False, "error": "ALT_TAG_SHEET_URL is not configured"}
    rows = read_sheet_cached(match.group(1), "'Products'!A1:ZZ", ttl=60)
    if not rows:
        return {"available": True, "headers": [], "rows": [], "count": 0}
    headers = [str(value or "").strip() for value in rows[0]]
    data = [
        {header: str(row[index] if index < len(row) else "").strip() for index, header in enumerate(headers) if header}
        for row in rows[1:101]
        if any(str(value or "").strip() for value in row)
    ]
    return {"available": True, "headers": [header for header in headers if header], "rows": data, "count": len(data)}


def _connections(_args: dict[str, Any], _user: dict[str, Any]) -> dict[str, Any]:
    suffixes = ("_API_KEY", "_TOKEN", "_CREDENTIALS", "_SHEET_ID", "_SHEET_URL")
    names = sorted(name for name in vars(type(settings)) if name.isupper() and name.endswith(suffixes))
    configured = [name for name in names if bool(getattr(settings, name, ""))]
    return {
        "configured_count": len(configured),
        "configured": configured,
        "missing": [name for name in names if name not in configured],
        "note": "Only configuration names and presence are returned; secret values are never exposed.",
    }


def _system_health(_args: dict[str, Any], _user: dict[str, Any]) -> dict[str, Any]:
    counts: dict[str, int | None] = {}
    with get_db() as conn:
        for table in ("ai_assistant_conversations", "ai_assistant_messages", "tasks", "ai_usage_log"):
            try:
                counts[table] = int(conn.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0])
            except sqlite3.Error:
                counts[table] = None
    return {
        "ok": True,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "viktor_configured": bool(settings.VIKTOR_API_KEY),
        "groq_transcription_configured": bool(settings.GROQ_API_KEY),
        "database_counts": counts,
    }


READ_SCHEMA = {
    "type": "object",
    "properties": {
        "question": {"type": "string", "description": "The exact user question for this dashboard area."},
        "history": {
            "type": "array",
            "description": "Recent user and assistant turns when a follow-up depends on prior context.",
            "items": {"type": "object"},
        },
    },
    "additionalProperties": False,
}


def _read_tool(section: str, description: str, handler: ToolHandler, source: str) -> dict[str, Any]:
    return {"section": section, "description": description, "schema": READ_SCHEMA, "handler": handler, "source": source}


INTERNAL_TOOLS: dict[str, dict[str, Any]] = {
    "system_health": _read_tool("Settings", "Inspect internal chat, database, and configured-provider health without exposing secrets.", _system_health, "app.db and server configuration"),
    "viktor_logs_data": _read_tool("Viktor Logs", "Read workflow runs, prompts, blockers, ready work, completion status, and recent Viktor log history.", _question_snapshot(_viktor_logs_snapshot), "Viktor Logs sheet"),
    "dropship_checker_data": _read_tool("Dropship Checker", "Read dropship order, SKU, style, vendor, WDO/TDO status, and inventory data.", _question_snapshot(_dropship_checker_snapshot), "Dropship Checker sheets"),
    "stylehub_data": _read_tool("StyleHub", "Read StyleHub / Pic Bank styles, asset names, types, vendors, created dates, custom columns, tags, uploads, Shopify status, storage, and Canva-ready media.", _question_snapshot(_stylehub_snapshot), "StyleHub data"),
    "ads_data": _read_tool("Ads", "Read paid advertising KPIs, campaigns, spend, revenue, ROAS, clicks, CTR, CPC, issues, and creative performance.", _question_snapshot(_ads_department_snapshot), "Ads services and caches"),
    "social_media_data": _read_tool("Social Media", "Read Facebook and Instagram posts, reels, gallery items, engagement, views, leads, and recent or top posts.", _question_snapshot(_social_media_snapshot), "Social media data"),
    "task_search": {"section": "Task Management", "description": "Search current dashboard tasks by text, status, or assignee.", "schema": {"type": "object", "properties": {"query": {"type": "string"}, "status": {"type": "string"}, "assignee": {"type": "string"}, "limit": {"type": "integer", "minimum": 1, "maximum": 50}}, "additionalProperties": False}, "handler": _task_search, "source": "app.db tasks"},
    "create_task": {"section": "Task Management", "description": "Create a dashboard task only after the user explicitly confirms the proposed task details.", "schema": {"type": "object", "properties": {"assignee": {"type": "string"}, "title": {"type": "string"}, "description": {"type": "string"}, "due_date": {"type": "string", "description": "YYYY-MM-DD"}, "priority": {"type": "string", "enum": ["Urgent", "High", "Medium", "Low"]}, "style": {"type": "string"}, "vendor": {"type": "string"}, "retail_price": {"type": "string"}, "confirmed": {"type": "boolean", "description": "True only when the user explicitly confirmed these exact details."}}, "required": ["assignee", "title", "due_date", "confirmed"], "additionalProperties": False}, "handler": _create_task, "source": "app.db tasks"},
    "content_data": _read_tool("Content", "Read content production, blogs, drafts, reviews, quotas, assignments, status, and performance.", _question_snapshot(_content_dashboard_snapshot), "Content data"),
    "klaviyo_data": _read_tool("Email / Klaviyo", "Read campaigns, flows, messages, opens, clicks, revenue, subscribers, and store-specific Klaviyo performance.", _question_snapshot(_klaviyo_snapshot), "Klaviyo API and campaign sheets"),
    "productivity_data": _read_tool("Workfolio", "Read Workfolio employee work time, idle time, application usage, and productivity statistics.", _productivity, "Workfolio productivity sheets"),
    "seo_data": _read_tool("SEO", "Read GSC metrics, technical audits, crawl and indexing issues, clicks, impressions, pages, and SEO health.", _question_snapshot(_seo_dashboard_snapshot), "SEO and GSC data"),
    "connections_data": _read_tool("Connections", "Inspect which internal service connections are configured without returning credentials or secret values.", _connections, "server configuration"),
    "collection_data": _read_tool("Collection", "Read Shopify collection counts, rankings, GA4/Semrush views, products, matches, and missing image alt information.", _question_snapshot(_collection_snapshot), "Collection services"),
    "alt_tag_data": _read_tool("Alt Tag", "Read the collection image alt-tag tracker rows and status.", _alt_tag, "Alt Tag sheet"),
    "listing_maintenance_data": _read_tool("Listing Maintenance", "Read vendor list, stale and zero-inventory vendors, listing errors, missing items, inventory updates, and OOS health.", _question_snapshot(_listing_maintenance_snapshot), "Listing maintenance data"),
    "search_products": _read_tool("Products", "Search products and variants by style, SKU, title, vendor, store, cost, or other product detail.", _master_products, "Master Product, variants, and private costs"),
    "products_data": _read_tool("Products", "Read product sales, inventory, returns, views, labels, links, rankings, variants, private costs, and retail or wholesale cost multipliers.", _master_products, "Master Product, variants, and private costs"),
    "update_product_cost": {"section": "Products", "description": "Two-step Product Cost create/update/clear operation. Use operation=set with a numeric cost to create or update. Use operation=clear to remove the value without a cost argument. First call with confirmed=false and return confirmation_prompt verbatim as the entire response. Call again with the same operation, style, and cost and confirmed=true only when the next reply is yes. No cancels. Never append instructions or parenthetical text to the confirmation prompt.", "schema": {"type": "object", "properties": {"style_number": {"type": "string"}, "operation": {"type": "string", "enum": ["set", "clear"], "description": "set creates/updates; clear removes the cost value."}, "cost": {"anyOf": [{"type": "number", "minimum": 0}, {"type": "null"}], "description": "Required for operation=set; omit for operation=clear."}, "confirmed": {"type": "boolean", "description": "False for the initial request; true only after the user's next reply is yes."}}, "required": ["style_number", "operation", "confirmed"], "additionalProperties": False}, "handler": _update_product_cost, "source": "app.db product_costs"},
    "returns_data": _read_tool("Returns", "Read Redo and manual returns, return analysis, reasons, refund costs, styles, rates, and returned order data.", _question_snapshot(_returns_snapshot), "Redo returns and Return Analysis"),
    "security_audit_data": _read_tool("Security", "Read product audit logs, store activity, installed apps, theme changes, and security events.", _question_snapshot(_security_audit_snapshot), "Security audit data"),
    "clone_detection_data": _read_tool("Security", "Read clone detection candidates, suspicious sites, risk scores, CAPTCHA protection, and protected pages.", _question_snapshot(_clone_detection_snapshot), "Clone detection data"),
    "customer_service_data": _read_tool("Customer Service", "Read Freshdesk tickets, KPIs, issues, CSAT, response times, agents, repeated questions, and ticket details.", _question_snapshot(_customer_service_snapshot), "Freshdesk customer service data"),
    "missed_calls_data": _read_tool("Customer Service", "Read call volume, answered and missed calls, callbacks, rates, return time, busiest days, and daily trends.", _plain_snapshot(_missed_calls_snapshot), "Missed Calls sheet"),
    "chargeback_risk_data": _read_tool("Customer Service", "Read chargeback-risk cases, priorities, owners, unmatched orders, recommended next steps, and queue totals.", _plain_snapshot(_chargeback_risk_snapshot), "Chargeback Risk sheet"),
    "shipping_cost_control_data": _read_tool("Shipping Cost Control", "Read shipping invoice metrics, ledger, exceptions, carrier adjustments, variances, drivers, and connected tabs.", _question_snapshot(_shipping_cost_snapshot), "Shipping cost control data"),
    "shipstation_exceptions_data": _read_tool("ShipStation", "Read shipment exceptions, tracking issues, issue types, statuses, assignees, and affected orders.", _plain_snapshot(_shipstation_exceptions_snapshot), "ShipStation exceptions data"),
    "preorder_data": _read_tool("Preorder Dashboard", "Read preorder order status, ETAs, customers, vendors, pipeline stages, delays, and orders needing attention.", _plain_snapshot(_preorder_dashboard_snapshot), "Preorder tracker"),
    "risky_orders_data": _read_tool("Risky Orders", "Read fraud and order-risk counts, severity, status, flagged orders, and cases needing review.", _plain_snapshot(_risky_orders_snapshot), "Risky Orders data"),
    "reviews_data": _read_tool("Reviews", "Read store and product reviews, rating counts, low-rated styles, recent reviews, and review details.", _plain_snapshot(_reviews_dashboard_snapshot), "Reviews data"),
    "customer_data": _read_tool("W List", "Read customer counts, store breakdowns, customer lookup, contact details, order history, and top customers.", _question_snapshot(_customer_master_snapshot), "Customer Master data"),
    "sop_data": _read_tool("SOP", "Read SOP tasks across departments, owners, frequencies, priorities, statuses, subtasks, and responsibility tracker rows.", _question_snapshot(_sop_snapshot), "SOP data"),
    "employee_productivity_data": _read_tool("Employee Productivity", "Read employee responsibility, daily task, ownership, status, and productivity information from the TDO SOP tracker.", _question_snapshot(_sop_snapshot), "TDO SOP responsibility tracker"),
}


def list_internal_tools() -> list[dict[str, Any]]:
    return [
        {
            "type": "function",
            "function": {
                "name": name,
                "description": spec["description"],
                "parameters": spec["schema"],
            },
        }
        for name, spec in INTERNAL_TOOLS.items()
    ]


def call_internal_tool(name: str, arguments: dict[str, Any] | None, user: dict[str, Any]) -> dict[str, Any]:
    spec = INTERNAL_TOOLS.get(name)
    if not spec:
        raise ValueError(f"Unknown internal tool: {name}")
    started = perf_counter()
    try:
        data = spec["handler"](arguments or {}, user)
        return {
            "ok": True,
            "tool": name,
            "section": spec["section"],
            "source": spec["source"],
            "duration_ms": round((perf_counter() - started) * 1000),
            "data": data,
        }
    except Exception as exc:
        return {
            "ok": False,
            "tool": name,
            "section": spec["section"],
            "source": spec["source"],
            "duration_ms": round((perf_counter() - started) * 1000),
            "error": str(exc),
        }


assert len(INTERNAL_TOOLS) == 33
assert len(INTERNAL_TOOLS) == len(set(INTERNAL_TOOLS))
