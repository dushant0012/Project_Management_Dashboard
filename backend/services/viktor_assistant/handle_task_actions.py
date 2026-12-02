# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations

import json
import re
import sqlite3
import time
import uuid
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import requests

from config import settings
from services.ai_assistant_provenance import (
    SourceTracker,
    sections_from_provenance,
    tool_label_from_viktor_meta,
    with_tool_label,
)
from services import task_directory
from services.task_tracker_schema import ensure_task_tracker_schema

MAX_CONTEXT_CHARS = 30000
MAX_HISTORY_MESSAGES = 8


MONTHS = {
    "jan": 1, "january": 1,
    "feb": 2, "february": 2,
    "mar": 3, "march": 3,
    "apr": 4, "april": 4,
    "may": 5,
    "jun": 6, "june": 6,
    "jul": 7, "july": 7,
    "aug": 8, "august": 8,
    "sep": 9, "sept": 9, "september": 9,
    "oct": 10, "october": 10,
    "nov": 11, "november": 11,
    "dec": 12, "december": 12,
}


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def _next_task_display_id(conn: sqlite3.Connection) -> str:
    row = conn.execute("SELECT COALESCE(MAX(id), 0) AS n FROM tasks").fetchone()
    return f"TSK-{int(row['n'] or 0) + 1:06d}"




def _has_task_action_intent(text: str) -> bool:
    lowered = (text or "").lower()
    patterns = (
        r"\bassign(?:\s+a)?\s+task\b",
        r"\bcreate(?:\s+a)?\s+task\b",
        r"\bmake(?:\s+a)?\s+task\b",
        r"\btask\s+for\b",
        r"\bassignee\s*[:=-]",
    )
    return any(re.search(pattern, lowered) for pattern in patterns)

def _combined_task_request(question: str, history: list[dict[str, Any]] | None) -> str:
    q = (question or "").strip()
    lowered = q.lower()
    if _has_task_action_intent(q):
        return q
    if not any(word in lowered for word in ("due", "priority", "urgent", "medium", "high", "low")):
        return q
    for item in reversed(history or []):
        if not isinstance(item, dict) or item.get("role") != "user":
            continue
        previous = str(item.get("content") or "").strip()
        if _has_task_action_intent(previous):
            return f"{previous}. {q}"
    return q


def _parse_due_date(text: str) -> str | None:
    lowered = text.lower()
    iso = re.search(r"\b(20\d{2}-\d{1,2}-\d{1,2})\b", lowered)
    if iso:
        try:
            return date.fromisoformat(iso.group(1)).isoformat()
        except ValueError:
            return None
    md = re.search(r"\b(" + "|".join(MONTHS.keys()) + r")\.?\s+(\d{1,2})(?:,\s*(20\d{2}))?\b", lowered)
    if md:
        month = MONTHS[md.group(1)]
        day = int(md.group(2))
        year = int(md.group(3) or datetime.now().year)
        try:
            parsed = date(year, month, day)
            return parsed.isoformat()
        except ValueError:
            return None
    tomorrow = re.search(r"\btomorrow\b", lowered)
    if tomorrow:
        from datetime import timedelta
        return (date.today() + timedelta(days=1)).isoformat()
    today = re.search(r"\btoday\b", lowered)
    if today:
        return date.today().isoformat()
    return None


def _parse_priority(text: str) -> str:
    lowered = text.lower()
    for priority in ("Urgent", "High", "Medium", "Low"):
        if re.search(rf"\b{priority.lower()}\b", lowered):
            return priority
    return "Medium"


def _resolve_assignee(text: str) -> dict[str, Any] | None:
    candidate = None
    patterns = [
        r"\bassign(?:\s+a)?\s+task\s+to\s+([A-Za-z][A-Za-z ._-]{1,60}?)(?:\s+(?:for|a\s+product|product\s+task|style|vendor|retail\s+price|price|due|priority)\b|[.,;:]|$)",
        r"\bto\s+([A-Za-z][A-Za-z ._-]{1,60}?)(?:\s+(?:for|a\s+product|product\s+task|style|vendor|retail\s+price|price|due|priority)\b|[.,;:]|$)",
        r"\bassignee\s*[:=-]\s*([A-Za-z][A-Za-z ._-]{1,60}?)(?:[.,;:]|$)",
    ]
    for pattern in patterns:
        match = re.search(pattern, text, flags=re.IGNORECASE)
        if match:
            candidate = re.sub(r"\s+", " ", match.group(1)).strip()
            break
    if not candidate:
        return None
    users = task_directory.list_users(active_only=True)
    lowered = candidate.lower()
    exact = [u for u in users if lowered in {str(u.get("name") or "").lower(), str(u.get("email") or "").split("@")[0].lower()}]
    if exact:
        return exact[0]
    partial = [u for u in users if lowered in str(u.get("name") or "").lower() or lowered in str(u.get("email") or "").lower()]
    return partial[0] if partial else None


def _parse_ai_task_request(question: str, history: list[dict[str, Any]] | None) -> dict[str, Any] | None:
    text = _combined_task_request(question, history)
    lowered = text.lower()
    if not _has_task_action_intent(text):
        return None
    if "task" not in lowered:
        return None

    assignee = _resolve_assignee(text)
    if not assignee:
        return {"error": "missing_assignee", "message": "I could not match the assignee to a dashboard user."}

    style = None
    style_match = re.search(r"\bstyle\s*#?\s*([A-Za-z0-9_-]+)\b", text, flags=re.IGNORECASE)
    if style_match:
        style = style_match.group(1)

    vendor = None
    vendor_match = re.search(r"\bvendor\s*[:=-]\s*(.+?)(?=\s+retail\s+price\b|\s+price\b|[.;,]|$)", text, flags=re.IGNORECASE)
    if vendor_match:
        vendor = vendor_match.group(1).strip()

    retail_price = None
    price_match = re.search(r"\b(?:retail\s+price|price)\s*[:=-]?\s*\$?\s*(\d+(?:\.\d{1,2})?)\b", text, flags=re.IGNORECASE)
    if price_match:
        retail_price = price_match.group(1)

    due_date = _parse_due_date(text)
    priority = _parse_priority(text)
    if not due_date:
        return {"error": "missing_due_date", "message": "Task details are ready, but due date is missing."}

    title = f"Product task for style {style}" if style else "Product task from AI Assistant"
    description_lines = ["Created by AI Assistant from dashboard chat."]
    if style:
        description_lines.append(f"Style: {style}")
    if vendor:
        description_lines.append(f"Vendor: {vendor}")
    if retail_price:
        description_lines.append(f"Retail price: ${retail_price}")
    description_lines.append(f"Original request: {text}")

    return {
        "assignee": assignee,
        "title": title,
        "description": "\n".join(description_lines),
        "due_date": due_date,
        "priority": priority,
        "style": style,
        "vendor": vendor,
        "retail_price": retail_price,
        "source_text": text,
    }



def _visible_task_connection_key(conn: sqlite3.Connection) -> str:
    row = conn.execute(
        """
        SELECT connection_key, COUNT(*) AS n
        FROM designer_pipeline_items
        WHERE COALESCE(connection_key, '') <> ''
        GROUP BY connection_key
        ORDER BY MAX(id) DESC
        LIMIT 1
        """
    ).fetchone()
    return str(row["connection_key"] or "default_connection") if row else "default_connection"


def _ensure_pipeline_stages(conn: sqlite3.Connection, connection_key: str) -> None:
    exists = conn.execute(
        "SELECT COUNT(*) AS n FROM designer_pipeline_stages WHERE connection_key = ?",
        (connection_key,),
    ).fetchone()["n"]
    if exists:
        return
    defaults = [
        ("Setup", 1, "task"),
        ("Working", 2, "task"),
        ("Review", 3, "approval"),
    ]
    conn.executemany(
        "INSERT INTO designer_pipeline_stages (connection_key, name, stage_order, stage_type) VALUES (?,?,?,?)",
        [(connection_key, name, order, kind) for name, order, kind in defaults],
    )


def _create_visible_task_sheet_item(conn: sqlite3.Connection, parsed: dict[str, Any], user: dict[str, Any], task: dict[str, Any]) -> dict[str, Any] | None:
    try:
        connection_key = _visible_task_connection_key(conn)
        _ensure_pipeline_stages(conn, connection_key)
        sheet_row_id = None
        sheet_task_id = None
        sheet_sync_error = None
        try:
            from routes.designer_pipeline import _append_task_to_sheet, _next_task_id
            sheet_task_id = _next_task_id(conn)
            sheet_row_id = _append_task_to_sheet(sheet_task_id, parsed["assignee"].get("name") or "", style=parsed.get("style") or "", note=parsed.get("description") or "")
        except Exception as exc:
            sheet_sync_error = str(exc)[:200]

        img_url = ""
        if parsed.get("style"):
            try:
                from routes.work_orders import _product_image_url_for_style
                img_url = _product_image_url_for_style(conn, parsed.get("style")) or ""
            except Exception:
                img_url = ""

        cur = conn.execute(
            """
            INSERT INTO designer_pipeline_items
            (connection_key, image_id, image_url, image_label, current_stage_order, status, created_by,
             manual_status, sheet_row_id, sheet_task_id, style, assigned_user, priority, progress, due_date, note,
             content_type, source_module, source_work_order_id, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """,
            (
                connection_key,
                None,
                img_url,
                parsed["title"],
                1,
                "in_progress",
                int(user.get("id") or 0),
                "Open",
                sheet_row_id,
                sheet_task_id,
                parsed.get("style") or "",
                parsed["assignee"].get("name") or "",
                parsed.get("priority") or "Medium",
                0,
                parsed.get("due_date"),
                parsed.get("description"),
                "custom",
                "ai_assistant",
                task.get("id"),
                _now(),
            ),
        )
        item_id = int(cur.lastrowid)
        first_stage = conn.execute(
            "SELECT name FROM designer_pipeline_stages WHERE connection_key = ? ORDER BY stage_order ASC LIMIT 1",
            (connection_key,),
        ).fetchone()
        if first_stage:
            conn.execute(
                "INSERT INTO designer_pipeline_stage_log (pipeline_item_id, stage_order, stage_name, action, acted_by) VALUES (?,?,?,?,?)",
                (item_id, 1, first_stage["name"], "started", int(user.get("id") or 0)),
            )
        out = dict(conn.execute("SELECT * FROM designer_pipeline_items WHERE id = ?", (item_id,)).fetchone())
        out["sheet_synced"] = sheet_row_id is not None
        if sheet_sync_error:
            out["sheet_error"] = sheet_sync_error
        return out
    except Exception as exc:
        return {"error": str(exc)[:300]}


def _create_ai_task(parsed: dict[str, Any], user: dict[str, Any]) -> dict[str, Any]:
    assignee = parsed["assignee"]
    created_by = int(user.get("id") or 1)
    now = _now()
    with _connect(settings.DB_PATH) as conn:
        ensure_task_tracker_schema(conn)
        cur = conn.execute(
            "INSERT INTO tasks"
            " (display_id, title, description, assignee_id, created_by, department_id, status, priority, due_date,"
            "  tag_process, tag_store, tag_system, source_system, source_record_id, last_sync_time, sync_status, created_at, updated_at)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                _next_task_display_id(conn),
                parsed["title"],
                parsed["description"],
                assignee.get("id"),
                created_by,
                assignee.get("department_id"),
                "Not Started",
                parsed["priority"],
                parsed["due_date"],
                "Product Task",
                parsed.get("vendor"),
                "AI Assistant",
                "ai_assistant",
                parsed.get("style"),
                now,
                "Synced",
                now,
                now,
            ),
        )
        task_id = int(cur.lastrowid)
        try:
            conn.execute(
                "INSERT INTO task_activity (task_id, user_id, user_name, user_role, action, new_value, created_at) VALUES (?,?,?,?,?,?,?)",
                (task_id, user.get("id"), user.get("name") or user.get("email"), user.get("role"), "created", parsed["title"], now),
            )
        except Exception:
            pass
        row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
        task = _row_dict(row)
        visible_item = _create_visible_task_sheet_item(conn, parsed, user, task)
        conn.commit()
    task_directory.attach_names([task], "assignee_id", "created_by")
    task["visible_task_sheet_item"] = visible_item
    return task


def maybe_handle_task_action(question: str, history: list[dict[str, Any]] | None, user: dict[str, Any]) -> dict[str, Any] | None:
    parsed = _parse_ai_task_request(question, history)
    if not parsed:
        return None
    if parsed.get("error"):
        return {
            "answer": parsed["message"],
            "action": {"type": "create_task", "ok": False, "error": parsed.get("error")},
        }
    task = _create_ai_task(parsed, user)
    answer = (
        "Task created and assigned.\n\n"
        f"- **Task:** {task.get('display_id')} - {task.get('title')}\n"
        f"- **Assignee:** {task.get('assignee_name') or parsed['assignee'].get('name')}\n"
        f"- **Due:** {task.get('due_date')}\n"
        f"- **Priority:** {task.get('priority')}\n"
        f"- **Status:** {task.get('status')}"
    )
    visible = task.get("visible_task_sheet_item")
    if isinstance(visible, dict) and visible.get("id"):
        answer += f"\n- **Task Sheet row:** T-{visible.get('id')}"
    elif isinstance(visible, dict) and visible.get("error"):
        answer += f"\n\nTask Tracker DB saved, but visible Task Sheet row failed: {visible.get('error')}"
    return {
        "answer": answer,
        "action": {"type": "create_task", "ok": True, "task": task},
    }


def _connect(path: str) -> sqlite3.Connection:
    conn = sqlite3.connect(path, timeout=8.0)
    conn.row_factory = sqlite3.Row
    return conn


def _row_dict(row: sqlite3.Row) -> dict[str, Any]:
    return {k: row[k] for k in row.keys()}


def _safe_scalar(
    conn: sqlite3.Connection,
    sql: str,
    params: tuple[Any, ...] = (),
    *,
    tracker: SourceTracker | None = None,
    section_key: str = "",
) -> Any:
    try:
        row = conn.execute(sql, params).fetchone()
        if tracker and section_key:
            tracker.add_db_query(section_key, conn, sql)
        return row[0] if row else None
    except Exception:
        return None


def _safe_rows(
    conn: sqlite3.Connection,
    sql: str,
    params: tuple[Any, ...] = (),
    limit: int = 10,
    *,
    tracker: SourceTracker | None = None,
    section_key: str = "",
) -> list[dict[str, Any]]:
    try:
        rows = conn.execute(sql, params).fetchmany(limit)
        if tracker and section_key:
            tracker.add_db_query(section_key, conn, sql)
        return [_row_dict(r) for r in rows]
    except Exception:
        return []


def _safe_group_count(
    conn: sqlite3.Connection,
    table: str,
    column: str,
    where: str = "",
    *,
    tracker: SourceTracker | None = None,
    section_key: str = "",
) -> list[dict[str, Any]]:
    try:
        sql = f"SELECT COALESCE(NULLIF({column}, ''), 'Unknown') AS label, COUNT(*) AS count FROM {table} {where} GROUP BY label ORDER BY count DESC LIMIT 12"
        rows = [_row_dict(r) for r in conn.execute(sql).fetchall()]
        if tracker and section_key:
            tracker.add_db_table(section_key, conn, table)
        return rows
    except Exception:
        return []


def _extract_search_terms(question: str) -> list[str]:
    terms: list[str] = []
    for token in re.findall(r"[^\W_][\w-]{2,}", question or "", flags=re.UNICODE):
        lowered = token.lower()
        if lowered in {"the", "and", "for", "with", "dashboard", "style", "styles", "ordered", "by", "product", "task", "today", "this", "that", "show", "find", "what", "were", "was", "last", "few", "top", "order", "orders", "customer", "customers", "history", "recent"}:
            continue
        if any(ch.isdigit() for ch in token) or len(token) >= 5 or (token[:1].isupper() and token.isalpha()):
            terms.append(token[:80])
    return terms[:5]


def _dashboard_json_snapshot(tracker: SourceTracker | None = None) -> dict[str, Any]:
    path = Path(__file__).resolve().parents[1] / "data" / "dashboard-data.json"
    if not path.exists():
        return {"available": False}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if tracker:
            tracker.add_file("dashboard_json", path)
        pipeline = data.get("pipeline", {}) if isinstance(data, dict) else {}
        published = pipeline.get("allPublished", []) if isinstance(pipeline, dict) else []
        return {
            "available": True,
            "pipeline_total_drafts": pipeline.get("totalDrafts"),
            "pipeline_status_counts": pipeline.get("statusCounts"),
            "published_count": pipeline.get("publishedCount"),
            "recent_pipeline_items": published[:8] if isinstance(published, list) else [],
        }
    except Exception as exc:
        return {"available": False, "error": str(exc)}


def _product_snapshot(question: str, tracker: SourceTracker | None = None) -> dict[str, Any]:
    out: dict[str, Any] = {"available": False}
    try:
        with _connect(settings.DATA_DB_PATH) as conn:
            out = {
                "available": True,
                "total_products": _safe_scalar(conn, "SELECT COUNT(*) FROM products", tracker=tracker, section_key="products"),
                "by_store": _safe_group_count(conn, "products", "store_name", tracker=tracker, section_key="products"),
                "by_status": _safe_group_count(conn, "products", "status", tracker=tracker, section_key="products"),
                "top_vendors": _safe_group_count(conn, "products", "vendor", tracker=tracker, section_key="products"),
                "top_product_types": _safe_group_count(conn, "products", "product_type", tracker=tracker, section_key="products"),
                "highest_inventory_products": _safe_rows(
                    conn,
                    """
                    SELECT store_name, sku, title, vendor, product_type, price, status, total_inventory, handle
                    FROM products
                    ORDER BY total_inventory DESC
                    LIMIT 8
                    """,
                    tracker=tracker,
                    section_key="products",
                ),
            }
            matches: list[dict[str, Any]] = []
            for term in _extract_search_terms(question):
                like = f"%{term}%"
                matches.extend(_safe_rows(
                    conn,
                    """
                    SELECT store_name, sku, title, vendor, product_type, price, status, total_inventory, handle, google_shopping_label_0
                    FROM products
                    WHERE sku LIKE ? OR title LIKE ? OR handle LIKE ? OR vendor LIKE ? OR tags LIKE ?
                    ORDER BY CASE WHEN sku LIKE ? THEN 0 ELSE 1 END, total_inventory DESC
                    LIMIT 6
                    """,
                    (like, like, like, like, like, like),
                    limit=6,
                    tracker=tracker,
                    section_key="products",
                ))
            seen = set()
            deduped = []
            for row in matches:
                key = (row.get("store_name"), row.get("sku"), row.get("handle"))
                if key in seen:
                    continue
                seen.add(key)
                deduped.append(row)
                if len(deduped) >= 10:
                    break
            out["question_product_matches"] = deduped
    except Exception as exc:
        out = {"available": False, "error": str(exc)}
    return out


def _is_product_variant_question(question: str) -> bool:
    lowered = (question or "").lower()
    keywords = ("variant", "variants", "variant tracker", "sku list", "skus", "option group", "option groups", "available sizes", "available colors")
    return any(keyword in lowered for keyword in keywords)


def _is_products_question(question: str) -> bool:
    lowered = (question or "").lower()
    if "stylehub" in lowered or "style hub" in lowered:
        return False
    if _is_product_variant_question(question):
        return not any(word in lowered for word in ("return", "returns", "refund"))
    if re.search(r"\bfind\s+style\s*#?\s*[a-z0-9_-]+\b", lowered, flags=re.IGNORECASE):
        return True
    keywords = (
        "master product", "master products", "products dashboard", "product dashboard",
        "product detail", "product details", "find product", "product lookup",
        "style detail", "style details", "style lookup", "product inventory",
        "product sales", "product views", "price sync", "google label",
    )
    if any(keyword in lowered for keyword in keywords):
        return True
    if re.search(r"\bstyle\s*#?\s*[a-z0-9_-]+\b", lowered, flags=re.IGNORECASE):
        return not any(word in lowered for word in ("return", "returns", "collection", "dropship", "drop ship", "order"))
    return False


def _history_mentions_products(history: list[dict[str, Any]] | None) -> bool:
    for item in reversed(history or []):
        if not isinstance(item, dict):
            continue
        content = str(item.get("content") or "")
        if _is_products_question(content) or "Products summary" in content or "Master Product" in content:
            return True
    return False


def _is_product_ranking_question(question: str) -> bool:
    lowered = (question or "").lower()
    rank_words = ("top", "best", "highest", "most", "rank", "ranking")
    metric_words = ("sold", "sales", "views", "view", "inventory", "returns", "returned", "products", "styles")
    return any(word in lowered for word in rank_words) and any(word in lowered for word in metric_words)


def _product_top_limit(question: str, default: int = 30) -> int:
    lowered = (question or "").lower()
    match = re.search(r"\btop\s+(\d{1,2})\b", lowered)
    if match:
        try:
            return max(1, min(int(match.group(1)), 60))
        except Exception:
            return default
    return default


def _product_days_from_question(question: str) -> int:
    lowered = (question or "").lower()
    for days in (30, 60, 90):
        if f"{days}d" in lowered or f"{days} days" in lowered:
            return days
    if "12m" in lowered or "12 months" in lowered or "year" in lowered:
        return 365
    return 60


def _last_product_style_from_history(history: list[dict[str, Any]] | None) -> str | None:
    for item in reversed(history or []):
        if not isinstance(item, dict):
            continue
        content = str(item.get("content") or "")
        patterns = (
            r"\bfind\s+style\s*#?\s*([A-Za-z0-9_-]+)\b",
            r"\bstyle\s+([A-Za-z0-9_-]+)\s+is\s+found\s+in\s+Master\s+Product\b",
            r"(?:^|\n)-\s*([A-Za-z0-9_-]+)\s*\|\s*[^\n]+",
        )
        for pattern in patterns:
            match = re.search(pattern, content, flags=re.IGNORECASE)
            if match:
                style = match.group(1).strip().strip("#.,:;()[]{}")
                if style:
                    return style
    return None


def _product_style_terms(question: str, history: list[dict[str, Any]] | None = None) -> list[str]:
    terms: list[str] = []
    lowered = (question or "").lower()
    if _is_product_ranking_question(question):
        if "this style" in lowered or _is_product_variant_question(question):
            previous_style = _last_product_style_from_history(history)
            if previous_style:
                terms.append(previous_style)
    else:
        ignored_values = {"past", "last", "next", "this", "that", "top", "sold", "products", "product", "days", "day"}
        for match in re.finditer(r"\bstyle\s*#?\s*([A-Za-z0-9_-]+)\b", question or "", flags=re.IGNORECASE):
            value = match.group(1).strip().lower()
            if value not in ignored_values:
                terms.append(match.group(1))
        for token in _extract_search_terms(question):
            if any(ch.isdigit() for ch in token) and token not in {"10", "30", "60", "90", "365"}:
                terms.append(token)
        if not terms and ("this style" in lowered or _is_product_variant_question(question)):
            previous_style = _last_product_style_from_history(history)
            if previous_style:
                terms.append(previous_style)
    seen: set[str] = set()
    out: list[str] = []
    for term in terms:
        cleaned = str(term or "").strip().strip("#.,:;()[]{}")[:80]
        key = cleaned.upper()
        if cleaned and key not in seen:
            seen.add(key)
            out.append(cleaned)
    return out[:6]


def _product_num(value: Any) -> float:
    try:
        return float(value or 0)
    except Exception:
        return 0.0


def _product_money(value: Any) -> str:
    if value in (None, ""):
        return "-"
    try:
        return f"${float(value):,.2f}"
    except Exception:
        return str(value)


def _product_window_value(row: dict[str, Any], metric: str, days: int) -> int:
    if days == 365:
        key = "sold_12" if metric == "sold" else "view_12mnd" if metric == "views" else "merch_sold_12m" if metric == "retail_sold" else "units_returned_90d"
    elif metric == "sold":
        key = f"units_sold_{days}d"
    elif metric == "views":
        key = f"pageviews_{days}d"
    elif metric == "returns":
        key = f"units_returned_{days}d"
    elif metric == "return_rate":
        key = f"return_rate_{days}d"
    elif metric == "retail_sold":
        key = f"merch_sold_{days}"
    else:
        key = metric
    return _to_int(row.get(key))


def _is_tdo_sales_question(question: str) -> bool:
    lowered = (question or "").lower()
    return "tdo" in lowered or "the dress outlet" in lowered


def _compact_master_product_row(row: dict[str, Any], days: int = 60, sold_metric: str = "sold") -> dict[str, Any]:
    tdo_price = row.get("tdo_price")
    wholesale_candidates = [_product_num(row.get("wdo_price")), _product_num(row.get("kos_price"))]
    wholesale_price = min((price for price in wholesale_candidates if price > 0), default=None)
    if wholesale_price is None:
        im_price = _product_num(row.get("im_price"))
        wholesale_price = im_price if im_price > 0 else None
    status_values = [str(row.get(f"{store}_status") or "none").strip().lower() for store in ("tdo", "wdo", "kos", "im", "faire", "faire_im")]
    active_channels = sum(1 for status in status_values if status in {"active", "published", "draft"})
    price_status = "Synced" if not wholesale_price or round(_product_num(tdo_price), 2) != round(_product_num(wholesale_price), 2) else "Check"
    return {
        "style": str(row.get("style") or "-"),
        "vendor": str(row.get("vendor") or "-"),
        "retail_value": _product_num(tdo_price),
        "retail": _product_money(tdo_price),
        "wholesale_value": wholesale_price,
        "wholesale": _product_money(wholesale_price),
        "price_status": price_status,
        "google_label": str(row.get("google_shopping_label_0") or "-"),
        "sold": _product_window_value(row, sold_metric, days),
        "retail_sold": _product_window_value(row, "retail_sold", days),
        "returns": _product_window_value(row, "returns", days),
        "return_rate": _product_num(row.get(f"return_rate_{days}d" if days in {30, 60, 90} else "return_rate_90d")),
        "views": _product_window_value(row, "views", days),
        "inventory": _to_int(row.get("total_inventory")),
        "created_at": str(row.get("created_at") or "")[:10],
        "image_url": row.get("image_url") or "",
        "tdo_status": row.get("tdo_status") or "none",
        "wdo_status": row.get("wdo_status") or "none",
        "kos_status": row.get("kos_status") or "none",
        "im_status": row.get("im_status") or "none",
        "faire_status": row.get("faire_status") or "none",
        "active_channels": active_channels,
        "product_url": row.get("tdo_store_link") or row.get("wdo_store_link") or row.get("kos_store_link") or row.get("im_store_link") or "",
        "admin_link": row.get("tdo_admin_link") or row.get("wdo_admin_link") or row.get("kos_admin_link") or row.get("im_admin_link") or "",
        "tags": row.get("tags") or "",
    }


def _product_inventory_store_from_question(question: str) -> str | None:
    lowered = (question or "").lower()
    if any(term in lowered for term in ("all stores", "each store", "every store", "by store", "per store")):
        return None
    return _product_variant_store_from_question(question)


def _attach_style_stock(rows: list[dict[str, Any]], question: str) -> str | None:
    """Replace dashboard roll-ups with the freshest store-scoped stock available.

    Product sales/returns/views still come from the Master Product dashboard, but
    inventory is independently resolved by ``style_stock`` so a weeks-old roll-up
    is never presented as a current count.
    """
    requested_store = _product_inventory_store_from_question(question)
    styles = [str(row.get("style") or "").strip() for row in rows if str(row.get("style") or "").strip()]
    if not styles:
        return requested_store

    try:
        from services import style_stock

        stock_by_style = style_stock.for_styles(styles, store=requested_store)
    except Exception:
        stock_by_style = {}

    for row in rows:
        style = str(row.get("style") or "").strip().upper()
        stock = stock_by_style.get(style)
        if not isinstance(stock, dict):
            # Preserve the legacy roll-up only as explicitly unverified data.
            row.update({
                "inventory_source": "dashboard",
                "inventory_as_of": None,
                "inventory_as_of_kind": "record_written",
                "inventory_status": "unverified",
                "inventory_scope": requested_store or "TDO",
                "inventory_by_store": {},
            })
            continue

        row.update({
            "inventory": stock.get("qty"),
            "inventory_source": stock.get("source"),
            "inventory_as_of": stock.get("as_of"),
            "inventory_as_of_kind": stock.get("as_of_kind"),
            "inventory_status": stock.get("status") or "unknown",
            "inventory_scope": stock.get("scope"),
            "inventory_by_store": stock.get("by_store") or {},
        })
    return requested_store


def _master_product_snapshot(question: str = "", tracker: SourceTracker | None = None, history: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    try:
        days = _product_days_from_question(question)
        top_limit = _product_top_limit(question)
        style_terms = _product_style_terms(question, history)
        sold_metric = "retail_sold" if _is_tdo_sales_question(question) else "sold"
        sold_scope = "TDO" if sold_metric == "retail_sold" else "all stores"
        with _connect(settings.DATA_DB_PATH) as conn:
            if tracker:
                tracker.add_db_table("products", conn, "dashboard")
            total = _to_int(conn.execute("SELECT COUNT(*) FROM dashboard WHERE TRIM(style) NOT LIKE '#%'").fetchone()[0])
            rows_raw: list[dict[str, Any]] = []
            exact_match = False
            if style_terms:
                for term in style_terms:
                    exact_found = conn.execute(
                        """
                        SELECT * FROM dashboard
                        WHERE TRIM(style) NOT LIKE '#%'
                          AND UPPER(TRIM(style)) = UPPER(TRIM(?))
                        LIMIT 10
                        """,
                        (term,),
                    ).fetchall()
                    if exact_found:
                        exact_match = True
                        rows_raw.extend(_row_dict(row) for row in exact_found)
                        continue
                    like = f"%{term}%"
                    found = conn.execute(
                        """
                        SELECT * FROM dashboard
                        WHERE TRIM(style) NOT LIKE '#%'
                          AND (style LIKE ? OR tags LIKE ?)
                        ORDER BY units_sold_60d DESC
                        LIMIT 10
                        """,
                        (like, like),
                    ).fetchall()
                    rows_raw.extend(_row_dict(row) for row in found)
            lowered = (question or "").lower()
            if not rows_raw:
                if "return" in lowered:
                    order_by = f"units_returned_{days}d" if days in {30, 60, 90} else "units_returned_90d"
                elif "view" in lowered:
                    order_by = "view_12mnd" if days == 365 else f"pageviews_{days}d"
                elif "inventory" in lowered:
                    order_by = "total_inventory"
                else:
                    order_by = "merch_sold_12m" if sold_metric == "retail_sold" and days == 365 else f"merch_sold_{days}" if sold_metric == "retail_sold" else "sold_12" if days == 365 else f"units_sold_{days}d"
                fetch_limit = max(top_limit * 8, 80)
                rows_raw = _safe_rows(conn, f"SELECT * FROM dashboard WHERE TRIM(style) NOT LIKE '#%' ORDER BY COALESCE({order_by}, 0) DESC LIMIT ?", (fetch_limit,), limit=fetch_limit, tracker=tracker, section_key="products")
            seen: set[str] = set()
            rows: list[dict[str, Any]] = []
            for row in rows_raw:
                key = str(row.get("style") or "").upper()
                if not key or key in seen:
                    continue
                seen.add(key)
                rows.append(_compact_master_product_row(row, days=days, sold_metric=sold_metric))
            inventory_store = _attach_style_stock(rows, question)
            display_rows = rows if style_terms else rows[:top_limit]
            variant_snapshot = {"available": False, "rows": [], "counts": {}}
            if _is_product_variant_question(question) and style_terms:
                variant_snapshot = _product_variants_for_style(style_terms[0], 30 if days == 60 else days, _product_variant_store_from_question(question))
            return {
                "available": True,
                "days": days,
                "sold_scope": sold_scope,
                "inventory_store": inventory_store or "all stores",
                "style_terms": style_terms,
                "exact_match": exact_match,
                "variants": variant_snapshot,
                "counts": {
                    "catalog_rows": total,
                    "matched_products": len(display_rows),
                    "rows_shown": len(display_rows),
                    "total_inventory": sum(
                        int(row["inventory"])
                        for row in display_rows
                        if row.get("inventory") is not None
                    ),
                    "inventory_known": sum(1 for row in display_rows if row.get("inventory") is not None),
                    "total_sold": sum(row.get("sold") or 0 for row in display_rows),
                    "total_returns": sum(row.get("returns") or 0 for row in display_rows),
                    "with_google_label": sum(1 for row in display_rows if row.get("google_label") not in ("", "-")),
                },
                "rows": display_rows,
                "note": "Use this for Products / Master Product questions: style lookup, vendor, prices, price sync, Google label, sales, returns, views, inventory, channel status, product/admin links, and top product rankings.",
            }
    except Exception as exc:
        return {"available": False, "error": str(exc)}



def _variant_size_key(value: str) -> tuple[int, str]:
    order = ["XXS", "XS", "S", "M", "L", "XL", "2XL", "3XL", "4XL", "5XL", "6XL", "0", "2", "4", "6", "8", "10", "12", "14", "16", "18", "20", "22", "24", "26"]
    upper = str(value or "").upper()
    return (order.index(upper) if upper in order else 999, upper)


def _product_sku_sold_map(style: str, days: int, store: str = "tdo") -> dict[str, int]:
    try:
        from services.shopify_service import fetch_style_orders
        payload = fetch_style_orders(style, days, store)
        raw = payload.get("by_sku") if isinstance(payload, dict) else {}
        return {str(k or "").upper(): _to_int(v) for k, v in (raw or {}).items()}
    except Exception:
        return {}



def _product_variant_store_from_question(question: str) -> str:
    lowered = (question or "").lower()
    if "wholesale" in lowered or "wdo" in lowered:
        return "WDO"
    if "kos" in lowered or "discount" in lowered:
        return "KOS"
    if "immediate" in lowered or re.search(r"\bim\b", lowered):
        return "IM"
    if "faire" in lowered:
        return "FAIRE"
    return "TDO"


def _product_variants_for_style(style: str, days: int, store: str = "TDO") -> dict[str, Any]:
    try:
        with _connect(settings.DB_PATH) as conn:
            rows = [_row_dict(row) for row in conn.execute(
                """
                SELECT store_name, product_id, variant_id, sku, title, option1, option2, option3,
                       price, compare_at_price, inventory_quantity, updated_at, style_number, color, size, image_id
                FROM product_variants
                WHERE UPPER(TRIM(style_number)) = UPPER(TRIM(?))
                  AND UPPER(TRIM(store_name)) = UPPER(TRIM(?))
                ORDER BY store_name, color, size
                """,
                (style, store),
            ).fetchall()]
        sold_by_sku = _product_sku_sold_map(style, days if days != 365 else 365, store.lower())
        compact: list[dict[str, Any]] = []
        for row in rows:
            sku = str(row.get("sku") or "").strip()
            compact.append({
                "store": str(row.get("store_name") or "-").upper(),
                "color": row.get("color") or row.get("option1") or "-",
                "size": row.get("size") or row.get("option2") or "-",
                "sku": sku or "-",
                "title": row.get("title") or "-",
                "price": _product_money(row.get("price")),
                "compare_at": _product_money(row.get("compare_at_price")),
                "sold": sold_by_sku.get(sku.upper(), 0),
                "available": _to_int(row.get("inventory_quantity")),
                "updated_at": str(row.get("updated_at") or "")[:19].replace("T", " "),
            })
        compact.sort(key=lambda row: (row.get("store") or "", row.get("color") or "", _variant_size_key(str(row.get("size") or ""))))
        colors = {str(row.get("color") or "-") for row in compact if str(row.get("color") or "-") != "-"}
        sizes = {str(row.get("size") or "-") for row in compact if str(row.get("size") or "-") != "-"}
        return {
            "available": True,
            "style": style,
            "rows": compact[:60],
            "counts": {
                "variants": len(compact),
                "colors": len(colors),
                "sizes": len(sizes),
                "available": sum(row.get("available") or 0 for row in compact),
                "sold": sum(row.get("sold") or 0 for row in compact),
            },
            "store": store.upper(),
            "sold_source": "Shopify order lookup" if sold_by_sku else "Not available",
        }
    except Exception as exc:
        return {"available": False, "error": str(exc), "rows": [], "counts": {}}


def _format_master_product_variant(row: dict[str, Any]) -> str:
    return " | ".join([
        str(row.get("store") or "-"),
        str(row.get("color") or "-"),
        str(row.get("size") or "-"),
        str(row.get("sku") or "-"),
        str(row.get("price") or "-"),
        str(row.get("compare_at") or "-"),
        f"Sold {row.get('sold') or 0}",
        f"Available {row.get('available') or 0}",
        str(row.get("updated_at") or "-"),
    ])


def _format_inventory_as_of(value: Any) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if parsed.tzinfo:
            parsed = parsed.astimezone(timezone.utc)
            return parsed.strftime("%Y-%m-%d %H:%M:%S UTC")
        return parsed.strftime("%Y-%m-%d %H:%M:%S")
    except ValueError:
        pass
    normalized = text.replace("T", " ").replace("Z", " UTC")
    if "." in normalized:
        head, tail = normalized.split(".", 1)
        normalized = head + (" UTC" if tail.endswith(" UTC") else "")
    return normalized


def _format_product_inventory_answer(row: dict[str, Any], question: str = "") -> str:
    style = str(row.get("style") or "-")
    vendor = str(row.get("vendor") or "").strip()
    qty = row.get("inventory")
    status = str(row.get("inventory_status") or "unknown").lower()
    scope = str(row.get("inventory_scope") or "TDO")
    source = str(row.get("inventory_source") or "unknown")
    source_label = {
        "variants": "variant inventory sync",
        "catalogue": "product catalogue sync",
        "dashboard": "Master Product cache",
    }.get(source, "inventory data")
    as_of = _format_inventory_as_of(row.get("inventory_as_of"))
    by_store = row.get("inventory_by_store") if isinstance(row.get("inventory_by_store"), dict) else {}
    subject = f"Style **{style}**" + (f" ({vendor})" if vendor and vendor != "-" else "")

    lowered = (question or "").lower()
    wants_all_stores = any(term in lowered for term in ("all stores", "each store", "every store", "by store", "per store"))
    if wants_all_stores and by_store:
        store_order = ("TDO", "WDO", "KOS", "IM", "FAIRE")
        ordered = [name for name in store_order if name in by_store]
        ordered.extend(sorted(name for name in by_store if name not in ordered))
        counts = ", ".join(f"**{name}: {int(by_store[name]):,}**" for name in ordered)
        return f"{subject} inventory by store: {counts}. These are the latest available synchronized counts for each store."

    if qty is None:
        return f"I do not have a verified inventory count for {subject}. Please sync the product inventory and try again."

    quantity = f"**{int(qty):,} units**"
    timestamp = f" as of **{as_of}**" if as_of else ""
    if status == "ok":
        return f"{subject} has {quantity} in **{scope} inventory**{timestamp}, based on the {source_label}."
    if status == "stale":
        return f"{subject}'s last known **{scope} inventory** is {quantity}{timestamp}. This count is stale and should be synced before treating it as current."
    if status == "unverified":
        return f"{subject} has an unverified cached **{scope} inventory** count of {quantity}. Sync inventory before treating this as current."
    return f"{subject} has a last known **{scope} inventory** count of {quantity}{timestamp}; freshness could not be verified."


def _format_master_product_inventory(row: dict[str, Any]) -> str:
    qty = row.get("inventory")
    if qty is None:
        return "Inventory unknown"
    scope = str(row.get("inventory_scope") or "-")
    status = str(row.get("inventory_status") or "unknown")
    as_of = _format_inventory_as_of(row.get("inventory_as_of"))
    details = ", ".join(part for part in (scope, status, as_of) if part and part != "-")
    return f"Inventory {int(qty):,}" + (f" ({details})" if details else "")


def _format_master_product_row(row: dict[str, Any]) -> str:
    rate = row.get("return_rate")
    try:
        rate_label = f"{float(rate):.2f}%"
    except Exception:
        rate_label = "-"
    pricing = [
        str(row.get("style") or "-"),
        str(row.get("vendor") or "-"),
        str(row.get("retail") or "-"),
    ]
    if "retail_x" in row:
        pricing.append(f"Retail X {row.get('retail_x') or '-'}")
    pricing.append(str(row.get("wholesale") or "-"))
    if "wholesale_x" in row:
        pricing.append(f"Wholesale X {row.get('wholesale_x') or '-'}")
    if "cost" in row:
        pricing.append(f"Cost {_product_money(row.get('cost'))}")
    return " | ".join(pricing + [
        str(row.get("price_status") or "-"),
        str(row.get("google_label") or "-"),
        f"Sold {row.get('sold') or 0}",
        f"Retail sold {row.get('retail_sold') or 0}",
        f"Returns {row.get('returns') or 0}",
        f"Return rate {rate_label}",
        f"Views {row.get('views') or 0}",
        _format_master_product_inventory(row),
        f"TDO {row.get('tdo_status') or '-'}",
        str(row.get("product_url") or "-"),
    ])

def _parse_json_field(value: Any, max_items: int = 8) -> Any:
    if value is None or value == "":
        return None
    try:
        parsed = json.loads(value) if isinstance(value, str) else value
        if isinstance(parsed, list):
            return parsed[:max_items]
        return parsed
    except Exception:
        return value




def _style_from_order_product(product: dict[str, Any]) -> str | None:
    explicit = str(product.get("style_number") or "").strip()
    if explicit:
        return explicit
    sku = str(product.get("sku") or "").strip()
    if sku:
        base = sku.split("-", 1)[0].strip()
        if base:
            return base
    title = str(product.get("title") or "").strip()
    return title or None


def _aggregate_top_styles(value: Any, max_styles: int = 15) -> list[dict[str, Any]]:
    orders = _parse_json_field(value, max_items=40)
    if not isinstance(orders, list):
        return []
    styles: dict[str, dict[str, Any]] = {}
    for order in orders:
        if not isinstance(order, dict):
            continue
        order_name = order.get("order_name")
        created_at = order.get("created_at")
        products = order.get("products") or []
        if not isinstance(products, list):
            continue
        for product in products:
            if not isinstance(product, dict):
                continue
            style = _style_from_order_product(product)
            if not style:
                continue
            qty = product.get("quantity") or 0
            price = product.get("price") or 0
            try:
                qty_num = int(float(qty or 0))
            except Exception:
                qty_num = 0
            try:
                price_num = float(price or 0)
            except Exception:
                price_num = 0.0
            row = styles.setdefault(style, {
                "style": style,
                "title": product.get("title"),
                "quantity": 0,
                "estimated_revenue": 0.0,
                "orders": [],
                "sample_skus": [],
            })
            row["quantity"] += qty_num
            row["estimated_revenue"] += round(qty_num * price_num, 2)
            if order_name and order_name not in row["orders"]:
                row["orders"].append(order_name)
            sku = product.get("sku")
            if sku and sku not in row["sample_skus"] and len(row["sample_skus"]) < 4:
                row["sample_skus"].append(sku)
            if created_at and not row.get("latest_order_date"):
                row["latest_order_date"] = created_at
    ranked = sorted(styles.values(), key=lambda r: (r.get("quantity") or 0, r.get("estimated_revenue") or 0), reverse=True)
    for row in ranked:
        row["estimated_revenue"] = round(float(row.get("estimated_revenue") or 0), 2)
        row["order_count"] = len(row.get("orders") or [])
        row["orders"] = (row.get("orders") or [])[:8]
    return ranked[:max_styles]

def _compact_top_orders(value: Any, max_orders: int = 12, max_products: int = 3) -> Any:
    orders = _parse_json_field(value, max_items=max_orders)
    if not isinstance(orders, list):
        return orders
    compact: list[dict[str, Any]] = []
    for order in orders[:max_orders]:
        if not isinstance(order, dict):
            continue
        products = order.get("products") or []
        compact_products = []
        if isinstance(products, list):
            for product in products[:max_products]:
                if not isinstance(product, dict):
                    continue
                compact_products.append({
                    "title": product.get("title"),
                    "variant_title": product.get("variant_title"),
                    "sku": product.get("sku"),
                    "style_number": product.get("style_number"),
                    "quantity": product.get("quantity"),
                    "price": product.get("price"),
                })
        compact.append({
            "order_name": order.get("order_name"),
            "created_at": order.get("created_at"),
            "revenue": order.get("revenue"),
            "currency": order.get("currency"),
            "financial_status": order.get("financial_status"),
            "products_shown": compact_products,
            "product_count": len(products) if isinstance(products, list) else None,
        })
    return compact

def _customer_master_snapshot(question: str, tracker: SourceTracker | None = None) -> dict[str, Any]:
    lowered = (question or "").lower()
    wants_count = any(w in lowered for w in ("customer count", "count of customer", "how many customer", "total customer", "number of customer")) or (
        "customer" in lowered and any(w in lowered for w in ("count", "how many", "total"))
    )
    if wants_count:
        try:
            with _connect(settings.DB_PATH) as conn:
                total_row = conn.execute("SELECT COUNT(*) as total FROM customer_master").fetchone()
                total_count = int(total_row["total"] if total_row else 0)
                store_rows = conn.execute("SELECT store, COUNT(*) as count FROM customer_master GROUP BY store ORDER BY count DESC").fetchall()
                store_counts = {str(r["store"]): int(r["count"]) for r in store_rows}
                metrics_row = conn.execute(
                    "SELECT SUM(COALESCE(shopify_revenue_generated, total_spend_365d, 0)) as total_revenue, AVG(COALESCE(aov, 0)) as avg_aov FROM customer_master"
                ).fetchone()
                total_rev = round(float(metrics_row["total_revenue"] or 0), 2) if metrics_row else 0.0
                avg_aov = round(float(metrics_row["avg_aov"] or 0), 2) if metrics_row else 0.0
                return {
                    "available": True,
                    "is_count_query": True,
                    "total_customers": total_count,
                    "customers_by_store": store_counts,
                    "total_revenue": total_rev,
                    "average_aov": avg_aov,
                    "matched_customers": [],
                    "basis": "customer_master database",
                }
        except Exception as exc:
            return {"available": False, "error": str(exc), "matched_customers": []}

    terms = _extract_search_terms(question)
    out: dict[str, Any] = {"available": False, "matched_customers": []}
    if not terms:
        return out
    try:
        with _connect(settings.DB_PATH) as conn:
            matched: list[dict[str, Any]] = []
            seen: set[int] = set()
            if len(terms) >= 2:
                both_rows = _safe_rows(
                    conn,
                    """
                    SELECT id, store, customer_name, customer_email, customer_phone, customer_country,
                           total_spend_365d, aov, frequency, first_order_date, last_order_date,
                           shopify_revenue_generated, shopify_orders_count,
                           shopify_top_order_name, shopify_top_order_value,
                           shopify_revenue_daily, shopify_top_orders
                    FROM customer_master
                    WHERE customer_name LIKE ? AND customer_name LIKE ?
                    ORDER BY COALESCE(shopify_revenue_generated, total_spend_365d, 0) DESC
                    LIMIT 4
                    """,
                    (f"%{terms[0]}%", f"%{terms[1]}%"),
                    limit=4,
                    tracker=tracker,
                    section_key="customers",
                )
                for row in both_rows:
                    row_id = int(row.get("id") or 0)
                    if row_id in seen:
                        continue
                    seen.add(row_id)
                    raw_top_orders = row.get("shopify_top_orders")
                    row["top_styles_ordered"] = _aggregate_top_styles(raw_top_orders, max_styles=15)
                    row["shopify_revenue_daily"] = _parse_json_field(row.get("shopify_revenue_daily"), max_items=20)
                    row["shopify_top_orders"] = _compact_top_orders(raw_top_orders, max_orders=12, max_products=3)
                    matched.append(row)
            for term in terms:
                like = f"%{term}%"
                rows = _safe_rows(
                    conn,
                    """
                    SELECT id, store, customer_name, customer_email, customer_phone, customer_country,
                           total_spend_365d, aov, frequency, first_order_date, last_order_date,
                           shopify_revenue_generated, shopify_orders_count,
                           shopify_top_order_name, shopify_top_order_value,
                           shopify_revenue_daily, shopify_top_orders
                    FROM customer_master
                    WHERE customer_name LIKE ? OR customer_email LIKE ? OR customer_phone LIKE ?
                    ORDER BY COALESCE(shopify_revenue_generated, total_spend_365d, 0) DESC
                    LIMIT 6
                    """,
                    (like, like, like),
                    limit=6,
                    tracker=tracker,
                    section_key="customers",
                )
                for row in rows:
                    row_id = int(row.get("id") or 0)
                    if row_id in seen:
                        continue
                    seen.add(row_id)
                    raw_top_orders = row.get("shopify_top_orders")
                    row["top_styles_ordered"] = _aggregate_top_styles(raw_top_orders, max_styles=15)
                    row["shopify_revenue_daily"] = _parse_json_field(row.get("shopify_revenue_daily"), max_items=20)
                    row["shopify_top_orders"] = _compact_top_orders(raw_top_orders, max_orders=12, max_products=3)
                    matched.append(row)
            out = {
                "available": True,
                "search_terms": terms,
                "matched_customers": matched[:4],
            }
    except Exception as exc:
        out = {"available": False, "error": str(exc), "matched_customers": []}
    return out


def _top_customers_snapshot(question: str, limit: int = 10, tracker: SourceTracker | None = None) -> dict[str, Any]:
    lowered = (question or "").lower()
    wants_top_customers = "customer" in lowered and any(word in lowered for word in ("top", "most", "highest", "revenue", "spend"))
    if not wants_top_customers:
        return {"available": False, "reason": "not a top customer question"}
    try:
        with _connect(settings.DB_PATH) as conn:
            rows = _safe_rows(
                conn,
                """
                SELECT id, store, customer_name, customer_email, customer_phone, customer_country,
                       total_spend_365d, aov, frequency, first_order_date, last_order_date,
                       shopify_revenue_generated, shopify_orders_count,
                       shopify_top_order_name, shopify_top_order_value
                FROM customer_master
                WHERE COALESCE(shopify_revenue_generated, total_spend_365d, 0) > 0
                ORDER BY COALESCE(shopify_revenue_generated, total_spend_365d, 0) DESC
                LIMIT ?
                """,
                (limit,),
                limit=limit,
                tracker=tracker,
                section_key="top_customers",
            )
            return {
                "available": True,
                "basis": "customer_master.shopify_revenue_generated fallback total_spend_365d; stored customer summary, not raw full Shopify order table",
                "requested_window": "last 5 years" if "5" in lowered or "five" in lowered else "stored dashboard customer summary window",
                "top_customers_by_revenue": rows,
            }
    except Exception as exc:
        return {"available": False, "error": str(exc), "top_customers_by_revenue": []}
