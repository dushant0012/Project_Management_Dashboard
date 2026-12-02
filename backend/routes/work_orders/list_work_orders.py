# Loaded with the other parts of this package. Names defined above are shared.
"""

Work Orders routes Ã¢â‚¬â€ task management, file attachments, and activity logs.

Work Orders routes â€” task management, file attachments, and activity logs.


**OPERATIONAL NOTES FOR PRODUCTION:**
- **Attachments Backup**: The `/backend/uploads/` directory is local to the server and not automatically backed up with the SQLite database. If the VPS is wiped, attachments are gone. A weekly `rsync` or remote object storage (like S3) is recommended for production.
- **Activity Polling**: The 30-second polling on the frontend activity log means every open detail panel fires a request every 30 seconds. If multiple admins are using the dashboard simultaneously with panels open, that adds up. Not a problem at current scale, but worth knowing if unexpected backend load occurs.
"""
import os
import json
import csv
import io
import urllib.request
from fastapi.responses import StreamingResponse
import re
import shutil
from datetime import datetime, timezone
from pathlib import Path
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Query, Form
from pydantic import BaseModel
from typing import Optional, List, Any

from auth import check_section_access, get_current_user, is_active_user
from database import get_db, get_user_db, resolve_user_names, resolve_user_identities
from config import settings
from email_utils import send_work_order_assignment_email
from models import ImportResult
from audit import record_audit
import authz

router = APIRouter(prefix="/api/work-orders", tags=["Work Orders"])

TASK_EVIDENCE_MIRROR_CAPTION_PREFIX = "work_order_attachment:"
TRACK_LOGS_SPREADSHEET_ID = "13KWMKyjnCAIbeZ72bWp2R8mJl5xcTdLrl9pm1mdv8Po"
TRACK_LOGS_TAB_NAME = "Track Logs"


def _sop_sheet_range(cells: str) -> str:
    tab = (settings.SOP_SHEET_TAB or "Listings").replace("'", "''")
    return f"'{tab}'!{cells}"


def _track_logs_range(cells: str) -> str:
    tab = TRACK_LOGS_TAB_NAME.replace("'", "''")
    return f"'{tab}'!{cells}"


def _unique_join(values: List[str]) -> str:
    seen: list[str] = []
    for value in values:
        text = str(value or "").strip()
        if text and text not in seen:
            seen.append(text)
    return "\n".join(seen)


def _attachment_kind(filename: str, file_path: str) -> str:
    name = (filename or "").lower()
    value = f"{filename or ''} {file_path or ''}".lower()
    if "reference link" in name or "docs.google.com/spreadsheets" in value or "docs.google.com/document" in value or "docs.google.com/presentation" in value:
        return "reference"
    if any(token in name for token in ("video", "loom", "youtube", "vimeo")):
        return "video"
    if any(token in name for token in ("image", "photo", "screenshot", "picture", "thumbnail")):
        return "image"
    if any(token in value for token in (".mp4", ".mov", ".webm", ".ogg", ".m4v", "youtube.com", "youtu.be", "vimeo.com", "loom.com", "streamable.com", "wistia.com")):
        return "video"
    if any(token in value for token in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", "drive.google.com/file/d/", "drive.google.com/open?id=", "drive.google.com/uc?", "drive.google.com/thumbnail?", "googleusercontent.com", "dropbox.com")):
        return "image"
    return "reference"


def _sop_key_sheet_row(sop_key: str) -> Optional[int]:
    if not sop_key:
        return None
    from services.sheets import read_sheet_cached

    task_name, subtask_name = (sop_key.split("|", 1) + [""])[:2] if "|" in sop_key else (sop_key, "")
    task_name = task_name.strip()
    subtask_name = subtask_name.strip()
    raw = read_sheet_cached(settings.SOP_SPREADSHEET_ID, _sop_sheet_range("A1:P500"), ttl=0, force_refresh=True)
    current_task = ""
    for offset, row in enumerate(raw[1:], start=2):
        row_task = str(row[0]).strip() if len(row) > 0 else ""
        row_subtask = str(row[1]).strip() if len(row) > 1 else ""
        if row_task:
            current_task = row_task
        if subtask_name:
            if current_task == task_name and row_subtask == subtask_name:
                return offset
        elif row_task == task_name and not row_subtask:
            return offset
    return None


def _track_log_sheet_row(display_id: str, title: str = "") -> Optional[int]:
    from services.sheets import read_sheet_cached

    raw = read_sheet_cached(TRACK_LOGS_SPREADSHEET_ID, _track_logs_range("A1:P500"), ttl=0, force_refresh=True)
    display_id = str(display_id or "").strip()
    title = str(title or "").strip()
    exact_display_and_title: Optional[int] = None
    latest_display_match: Optional[int] = None
    for offset, row in enumerate(raw[1:], start=2):
        row_display_id = str(row[1]).strip() if len(row) > 1 else ""
        row_title = str(row[2]).strip() if len(row) > 2 else ""
        if display_id and row_display_id == display_id:
            latest_display_match = offset
            if title and row_title == title:
                exact_display_and_title = offset
    return exact_display_and_title or latest_display_match


def _description_for_sop_sync(existing_description: str | None, work_order_description: str | None) -> str:
    """Preserve structured SOP content when work-order assets/subtasks sync.

    SOP Procedure Steps stores scoped attachment cards in description JSON
    (`procedure_links`). Work-order attachment sync should refresh asset columns,
    not flatten that JSON back to the plain work-order description.
    """
    existing = (existing_description or "").strip()
    if existing:
        try:
            parsed = json.loads(existing)
            if isinstance(parsed, dict) and ("purpose" in parsed or "procedure" in parsed or "procedure_links" in parsed):
                return existing
        except Exception:
            pass
    return (work_order_description or existing or "")

def _sync_sop_bundle_from_work_order(conn, work_order_id: int, user: dict) -> None:
    """Mirror Work Order subtasks/assets into SOP DB and Listings M:P."""
    from services.custom_tasks import queue_work_order
    if queue_work_order(conn, work_order_id):
        return
    try:
        wo = conn.execute(
            """
            SELECT w.sqlid, w.display_id, w.title, w.description, w.priority, w.status, w.deadline,
                   w.time_spent_minutes, w.sop_id, s.name AS sop_name
            FROM work_orders w
            LEFT JOIN sops s ON s.id = w.sop_id
            WHERE w.sqlid = ?
            """,
            (work_order_id,),
        ).fetchone()
        if not wo:
            return

        # Only SOP endpoints establish this relationship. A work-order title
        # is user-editable and must never select another module's record.
        sop_key = (wo["sop_name"] or "").strip() if wo["sop_id"] else ""
        can_sync_sop = bool(sop_key) and check_section_access(user, "tdo_sop", need_edit=True)

        sub_rows = conn.execute(
            """
            SELECT title, assigned_to, priority, status, is_completed, deadline, start_date
            FROM work_order_subtasks
            WHERE work_order_id = ?
            ORDER BY created_at ASC, id ASC
            """,
            (work_order_id,),
        ).fetchall()
        names = _hitl_name_map({r["assigned_to"] for r in sub_rows if r["assigned_to"]})
        subtasks: list[dict[str, Any]] = []
        for row in sub_rows:
            status = row["status"] or ("completed" if row["is_completed"] else "open")
            subtasks.append({
                "title": row["title"] or "",
                "assigned_to": names.get(row["assigned_to"], "") if row["assigned_to"] else "",
                "priority": row["priority"] or "medium",
                "status": "completed" if row["is_completed"] else status,
                "deadline": row["deadline"] or None,
                "start_date": row["start_date"] or None,
            })

        images: list[str] = []
        videos: list[str] = []
        references: list[dict[str, str]] = []
        attachment_rows = conn.execute(
            """
            SELECT filename, file_path
            FROM work_order_attachments
            WHERE work_order_id = ?
            ORDER BY uploaded_at ASC, sqlid ASC
            """,
            (work_order_id,),
        ).fetchall()
        for att in attachment_rows:
            url = str(att["file_path"] or "").strip()
            if not url:
                continue
            kind = _attachment_kind(att["filename"] or "", url)
            if kind == "image":
                images.append(url)
            elif kind == "video":
                videos.append(url)
            else:
                references.append({"title": att["filename"] or "Reference link", "url": url})

        now = current_iso_time()
        images_json = json.dumps(images)
        videos_json = json.dumps(videos)
        references_json = json.dumps(references)
        subtasks_json = json.dumps(subtasks)
        if can_sync_sop:
            existing = conn.execute("SELECT id, description FROM sop_task_details WHERE sop_task_key = ?", (sop_key,)).fetchone()
            if existing:
                next_description = _description_for_sop_sync(existing["description"], wo["description"] or "")
                conn.execute(
                    """
                    UPDATE sop_task_details
                    SET priority = ?, status = ?, expected_hours = ?, expected_deadline = ?,
                        images = ?, videos = ?, description = ?, reference_links = ?, subtasks = ?
                    WHERE sop_task_key = ?
                    """,
                    (wo["priority"] or "medium", wo["status"] or "open", wo["time_spent_minutes"] or 0, wo["deadline"], images_json, videos_json, next_description, references_json, subtasks_json, sop_key),
                )
            else:
                conn.execute(
                    """
                    INSERT INTO sop_task_details
                    (sop_task_key, workflow_type, priority, status, expected_hours, expected_deadline, images, videos, description, reference_links, subtasks)
                    VALUES (?, 'hourly', ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (sop_key, wo["priority"] or "medium", wo["status"] or "open", wo["time_spent_minutes"] or 0, wo["deadline"], images_json, videos_json, wo["description"] or "", references_json, subtasks_json),
                )

        sheet_row = _track_log_sheet_row(wo["display_id"] or f"WO-{work_order_id:03d}", wo["title"] or sop_key)
        asset_values = [
            _unique_join([f"{i + 1}. {item['title']} | status: {item.get('status') or 'open'}" for i, item in enumerate(subtasks) if item.get("title")]),
            _unique_join(images),
            _unique_join(videos),
            _unique_join([item["url"] for item in references if item.get("url")]),
        ]
        sheet_values = [[*asset_values]]
        existing_row_values = [[
            str(wo["priority"] or "medium").capitalize(),
            str(wo["status"] or "open").replace("_", " ").capitalize(),
            wo["deadline"] or "",
            wo["description"] or "",
            *asset_values,
        ]]
        from services.sheets import append_sheet_rows, write_sheet
        if sheet_row:
            write_sheet(TRACK_LOGS_SPREADSHEET_ID, _track_logs_range(f"I{sheet_row}:P{sheet_row}"), existing_row_values, value_input_option="RAW")
        else:
            row_data = [""] * 16
            row_data[0] = current_iso_time()
            row_data[1] = wo["display_id"] or f"WO-{work_order_id:03d}"
            row_data[2] = wo["title"] or sop_key
            row_data[3] = "Hourly task"
            row_data[8] = str(wo["priority"] or "medium").capitalize()
            row_data[9] = str(wo["status"] or "open").replace("_", " ").capitalize()
            row_data[10] = wo["deadline"] or ""
            row_data[11] = wo["description"] or ""
            row_data[12:16] = asset_values
            append_sheet_rows(TRACK_LOGS_SPREADSHEET_ID, _track_logs_range("A:P"), [row_data], value_input_option="RAW")
    except Exception as exc:
        print(f"[SOP Sync] Work order {work_order_id} sync skipped: {exc}")


# Ã¢â€â‚¬Ã¢â€â‚¬ Centralized authorization (Phase 4) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
# Granular work-order capabilities registered with the central engine. The core
# work_order.* permissions (view/create/update/update_status/delete/export/
# manage) are declared in backend/authz.py; these extend them for module
# sub-actions so every endpoint flows through the one authorization engine.
authz.register_permission("work_order", "upload", scope=authz.OWNED_OR_ASSIGNED,
                          default_roles=(authz.EMPLOYEE, authz.MANAGER))
authz.register_permission("work_order", "delete_attachment", scope=authz.OWNED_OR_ASSIGNED,
                          default_roles=(authz.EMPLOYEE, authz.MANAGER))
authz.register_permission("work_order", "comment", scope=authz.OWNED_OR_ASSIGNED,
                          default_roles=(authz.EMPLOYEE, authz.MANAGER))
authz.register_permission("work_order", "delete_comment", scope=authz.OWNED,
                          default_roles=(authz.EMPLOYEE, authz.MANAGER))
authz.register_permission("work_order", "subtask", scope=authz.OWNED_OR_ASSIGNED,
                          default_roles=(authz.EMPLOYEE, authz.MANAGER))


def _wo_ctx(wo, assignee_ids):
    """Resource context for the central engine (fail-closed on missing keys)."""
    def _get(key):
        try:
            return wo[key]
        except (KeyError, IndexError):
            return None
    return {
        "created_by": _get("created_by"),
        "assignee_ids": list(assignee_ids or []),
        "department_id": _get("department_id"),
    }


def _hitl_name_map(user_ids):
    """Batched authoritative name lookup for user ids (hitl.db users_data)."""
    ids = [int(i) for i in (user_ids or []) if i]
    if not ids:
        return {}
    placeholders = ",".join("?" for _ in ids)
    names = {}
    with get_user_db() as conn:
        for row in conn.execute(
            f"SELECT id, name FROM users_data WHERE id IN ({placeholders})", ids
        ).fetchall():
            names[row["id"]] = row["name"] or ""
    return names


def _attach_wo_identity(row, created_by, assignee_ids):
    """Attach created_by_name + assignee names from authoritative hitl.db.

    Display/notification identity only — never used for authorization (which
    is ID-based). Missing users render as empty strings (project-consistent).
    """
    ids = {i for i in ([created_by] + list(assignee_ids or [])) if i}
    names = _hitl_name_map(ids)
    result = dict(row)
    result["created_by_name"] = names.get(created_by, "") if created_by else None
    result["assignees"] = [
        {"id": uid, "name": names.get(uid, "")} for uid in (assignee_ids or [])
    ]
    return result



def _ensure_designer_pipeline_mirror_schema(conn):
    conn.execute("""
        CREATE TABLE IF NOT EXISTS designer_pipeline_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            connection_key TEXT NOT NULL,
            image_id INTEGER,
            image_url TEXT,
            image_label TEXT,
            current_stage_order INTEGER DEFAULT 1,
            status TEXT DEFAULT 'in_progress',
            created_by INTEGER,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
    """)
    for col_def in [
        "assigned_user TEXT",
        "priority TEXT",
        "progress INTEGER",
        "manual_status TEXT",
        "due_date TEXT",
        "style TEXT",
        "note TEXT",
        "source_work_order_id INTEGER",
        "source_module TEXT",
        "model_image_url TEXT",
        "dress_image_url TEXT",
        "source_asset_urls TEXT",
        "task_assets TEXT",
    ]:
        try:
            conn.execute(f"ALTER TABLE designer_pipeline_items ADD COLUMN {col_def}")
        except Exception:
            pass


def _default_designer_connection_key(conn):
    try:
        row = conn.execute(
            "SELECT connection_key FROM drive_connections WHERE is_active = 1 ORDER BY label ASC LIMIT 1"
        ).fetchone()
    except Exception:
        return None
    return row["connection_key"] if row else None


def _work_order_status_to_pipeline_status(status):
    value = (status or "open").strip().lower()
    if value in {"completed", "done", "closed"}:
        return "Done"
    if value in {"blocked", "stuck", "on_hold", "hold"}:
        return "Stuck"
    if value in {"pending", "not_started", "not started"}:
        return "Not Started"
    return "Working on it"


def _priority_label(priority):
    value = (priority or "Medium").strip().lower()
    return {
        "urgent": "Critical",
        "critical": "Critical",
        "high": "High",
        "medium": "Medium",
        "low": "Low",
    }.get(value, "Medium")


def _date_only(value):
    text = (value or "").strip()
    return text[:10] if text else None

def _product_image_url_for_style(conn, style):
    style_text = (style or "").strip()
    if not style_text:
        return None

    # Query 1: product_images via product_variants
    try:
        row = conn.execute("""
            SELECT pi.src
            FROM product_variants pv
            JOIN product_images pi
              ON pi.product_id = pv.product_id
             AND pi.store_name = pv.store_name
            WHERE (pv.style_number = ? OR pv.sku LIKE ?)
              AND COALESCE(pi.src, '') != ''
            ORDER BY CASE WHEN pv.store_name = 'TDO' THEN 0 ELSE 1 END, pi.position ASC
            LIMIT 1
        """, (style_text, f"%{style_text}%")).fetchone()
        if row and row["src"]:
            return row["src"]
    except Exception:
        pass

    # Query 2: products table via product_variants product_id
    try:
        row = conn.execute("""
            SELECT p.image_url
            FROM product_variants pv
            JOIN products p ON p.product_id = pv.product_id
            WHERE (pv.style_number = ? OR pv.sku LIKE ?)
              AND COALESCE(p.image_url, '') != ''
            LIMIT 1
        """, (style_text, f"%{style_text}%")).fetchone()
        if row and row["image_url"]:
            return row["image_url"]
    except Exception:
        pass

    # Query 3: products table directly via sku / handle / title
    try:
        row = conn.execute("""
            SELECT image_url
            FROM products
            WHERE (sku LIKE ? OR handle LIKE ? OR title LIKE ?)
              AND COALESCE(image_url, '') != ''
            LIMIT 1
        """, (f"%{style_text}%", f"%{style_text}%", f"%{style_text}%")).fetchone()
        if row and row["image_url"]:
            return row["image_url"]
    except Exception:
        pass

    return None


def _mirror_product_work_order_to_task_tracker(conn, data, wo_id, display_id, user_id):
    try:
        title = (data.title or "").strip()
        style = (data.imported_from or "").strip()
        if not style:
            return

        connection_key = _default_designer_connection_key(conn)
        if not connection_key:
            return

        _ensure_designer_pipeline_mirror_schema(conn)
        assigned_user = None
        if data.assignees:
            assigned_user = _hitl_name_map([data.assignees[0]]).get(data.assignees[0]) or None

        note_parts = []
        if display_id:
            note_parts.append(display_id)
        if data.description:
            note_parts.append(data.description)
        note = " | ".join(note_parts) if note_parts else None

        existing = conn.execute(
            "SELECT id FROM designer_pipeline_items WHERE source_work_order_id = ? LIMIT 1",
            (wo_id,),
        ).fetchone()
        params = {
            "connection_key": connection_key,
            "image_label": title,
            "image_url": _product_image_url_for_style(conn, style),
            "current_stage_order": 1,
            "status": "in_progress",
            "created_by": user_id,
            "manual_status": _work_order_status_to_pipeline_status(data.status),
            "priority": _priority_label(data.priority),
            "progress": calculate_progress_percent(data.amount_done, data.amount_target, data.progress_percent),
            "assigned_user": assigned_user,
            "style": style,
            "due_date": _date_only(data.deadline),
            "note": note,
            "source_work_order_id": wo_id,
            "source_module": "products",
        }
        if existing:
            conn.execute("""
                UPDATE designer_pipeline_items
                SET connection_key = :connection_key,
                    image_label = :image_label,
                    current_stage_order = :current_stage_order,
                    status = :status,
                    manual_status = :manual_status,
                    priority = :priority,
                    progress = :progress,
                    assigned_user = :assigned_user,
                    style = :style,
                    due_date = :due_date,
                    note = :note,
                    source_module = :source_module,
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = :id
            """, {**params, "id": existing["id"]})
        else:
            conn.execute("""
                INSERT INTO designer_pipeline_items (
                    connection_key, image_label, current_stage_order, status, created_by,
                    manual_status, priority, progress, assigned_user, style, due_date,
                    note, source_work_order_id, source_module
                ) VALUES (
                    :connection_key, :image_label, :current_stage_order, :status, :created_by,
                    :manual_status, :priority, :progress, :assigned_user, :style, :due_date,
                    :note, :source_work_order_id, :source_module
                )
            """, params)
        _sync_work_order_attachments_to_designer_pipeline(conn, wo_id)
    except Exception as exc:
        print(f"[TaskTrackerMirror] Product work order mirror skipped: {exc}")

def _sync_work_order_attachments_to_designer_pipeline(conn, wo_id: int):
    try:
        _ensure_designer_pipeline_mirror_schema(conn)
        pipeline_item = conn.execute(
            "SELECT id, task_assets FROM designer_pipeline_items WHERE source_work_order_id = ? LIMIT 1",
            (wo_id,),
        ).fetchone()
        if not pipeline_item:
            return

        attachments = conn.execute(
            """
            SELECT sqlid, file_path, filename, COALESCE(category, 'assigned') as category, uploaded_at
            FROM work_order_attachments
            WHERE work_order_id = ?
            ORDER BY sqlid ASC
            """,
            (wo_id,),
        ).fetchall()

        def attachment_url(att):
            fp = att["file_path"] or ""
            if not fp:
                return ""
            if fp.startswith("http://") or fp.startswith("https://"):
                return fp
            return "/" + fp.lstrip("/")

        source_urls = []
        source_assets = []
        image_assets = []
        video_assets = []

        for att in attachments:
            url = attachment_url(att)
            if not url:
                continue
            name = att["filename"] or "Attachment"
            asset_kind = _evidence_kind_for_attachment(name, url)
            asset = {
                "id": f"wo-att-{att['sqlid']}",
                "name": name,
                "url": url,
                "addedAt": att["uploaded_at"] or current_iso_time(),
            }
            category = att["category"] or "assigned"
            if category == "employee":
                if asset_kind == "video":
                    video_assets.append({**asset, "isVideo": True, "kind": "videos"})
                else:
                    image_assets.append({**asset, "isVideo": False, "kind": "images"})
            else:
                source_urls.append({"url": url, "label": name})
                source_assets.append({**asset, "isVideo": asset_kind == "video", "kind": "source"})
        existing_assets = {"source": [], "images": [], "videos": []}
        raw_assets = pipeline_item["task_assets"] if "task_assets" in pipeline_item.keys() else None
        if raw_assets:
            try:
                parsed = json.loads(raw_assets)
                if isinstance(parsed, dict):
                    for key in ("source", "images", "videos"):
                        value = parsed.get(key)
                        if isinstance(value, list):
                            existing_assets[key] = [
                                item for item in value
                                if isinstance(item, dict) and not str(item.get("id", "")).startswith("wo-att-")
                            ]
            except Exception:
                existing_assets = {"source": [], "images": [], "videos": []}

        task_assets = {
            "source": existing_assets["source"] + source_assets,
            "images": existing_assets["images"] + image_assets,
            "videos": existing_assets["videos"] + video_assets,
        }
        source_json = json.dumps(source_urls) if source_urls else None
        task_assets_json = json.dumps(task_assets) if any(task_assets.values()) else None
        item_cols = {row["name"] for row in conn.execute("PRAGMA table_info(designer_pipeline_items)").fetchall()}
        updates = ["task_assets = ?", "updated_at = CURRENT_TIMESTAMP"]
        values = [task_assets_json]
        if "source_asset_urls" in item_cols:
            updates.insert(0, "source_asset_urls = ?")
            values.insert(0, source_json)
        values.append(pipeline_item["id"])
        conn.execute(
            f"UPDATE designer_pipeline_items SET {', '.join(updates)} WHERE id = ?",
            values,
        )
    except Exception as exc:
        print(f"[TaskTrackerMirror] Attachment sync skipped: {exc}")

def _sop_work_order_features(permission):
    if permission in (authz.WORK_ORDER_VIEW, authz.WORK_ORDER_EXPORT):
        return ("details", "custom_tasks", "all_departments", "wholesale_cs", "first_overview", "create_task", *(
            f"dept_{department}" for department in (
                "customer_service", "ai_team", "content", "finance", "klaviyo", "marketing",
                "marketplaces", "operations", "remote", "returns", "reviews", "shipping", "social_media", "w_list",
            )
        ))
    if permission == authz.WORK_ORDER_CREATE:
        return ("create_task",)
    if permission == authz.WORK_ORDER_DELETE:
        return ("custom_delete",)
    if permission == authz.WORK_ORDER_ASSIGN:
        return ("workflow_reassign", "detail_edit")
    if permission == authz.WORK_ORDER_UPDATE_STATUS:
        return ("update_status", "detail_edit", "custom_actions", "workflow_actions")
    if permission == authz.WORK_ORDER_UPDATE:
        # Reassign submits the ordinary update route, then its separate Assign
        # check. Create only needs the upload route after saving the new task.
        return ("edit_rows", "detail_edit", "custom_actions", "workflow_actions", "workflow_reassign")
    if permission == "work_order.upload":
        return ("detail_edit", "create_task")
    if permission == "work_order.subtask":
        return ("detail_edit", "custom_actions", "workflow_actions")
    return ("detail_edit",)


def _work_order_access(authorizer, permission, ctx=None, *, excluded_sections=()):
    """Combine Settings grants with the central policy and resource scope.

    Work orders are also the task/asset backend for the module panels below.
    Those explicit section grants retain personal task access; only the
    Work Orders grant supplies the default managed-department scope.
    """
    need_edit = permission not in (authz.WORK_ORDER_VIEW, authz.WORK_ORDER_EXPORT)
    permission_cache = getattr(authorizer, "_work_order_sections", {})
    cache_key = (permission, tuple(excluded_sections))
    cache = permission_cache.get(cache_key)
    if cache is None:
        sections = ("work_orders", "products", "task_tracker", "sop", "tdo_sop",
                    "w_list", "ads", "seo", "content", "collection", "drive",
                    "stylehub", "dropship_checker", "risky_orders")
        rules = {}
        if authorizer.user.get("role") != authz.ADMIN:
            with get_user_db() as conn:
                rows = conn.execute(
                    f"SELECT section, can_view, can_edit FROM visibility_rules WHERE user_id = ? AND section IN ({','.join('?' for _ in sections)})",
                    (authorizer.user["id"], *sections),
                ).fetchall()
            rules = {row["section"]: dict(row) for row in rows}
        cache = {}
        for editing in (False, True):
            allowed = {section for section, rule in rules.items()
                       if section not in excluded_sections and bool(rule["can_view"]) and (not editing or bool(rule["can_edit"]))}
            if "products" in allowed:
                from services.dashboard_features import enforce_dashboard_feature
                keys = ("can_feature_products_work_actions",) if editing else (
                    "can_feature_products_work", "can_feature_products_task_tracker",
                )
                for key in keys:
                    try:
                        enforce_dashboard_feature(authorizer.user, "products", key)
                        break
                    except HTTPException as exc:
                        if exc.status_code != 403:
                            raise
                else:
                    allowed.remove("products")
            if "sop" in allowed:
                from routes.sop_sheet import _enforce_sop_feature
                try:
                    _enforce_sop_feature(authorizer.user, *_sop_work_order_features(permission))
                except HTTPException as exc:
                    if exc.status_code != 403:
                        raise
                    allowed.remove("sop")
            if "risky_orders" in allowed:
                from services.dashboard_features import enforce_dashboard_feature
                key = "can_feature_risky_work_actions" if editing else "can_feature_risky_work"
                try:
                    enforce_dashboard_feature(authorizer.user, "risky_orders", key)
                except HTTPException as exc:
                    if exc.status_code != 403:
                        raise
                    allowed.remove("risky_orders")
            if "collection" in allowed:
                from routes.merchandising.collections import _enforce_collection_feature
                try:
                    if editing:
                        _enforce_collection_feature(authorizer.user, "work_actions")
                    source = "assign_task" if permission == authz.WORK_ORDER_CREATE else "detail_work"
                    _enforce_collection_feature(authorizer.user, "work_panel", source)
                except HTTPException as exc:
                    if exc.status_code != 403:
                        raise
                    allowed.remove("collection")
            cache[editing] = ("work_orders" in allowed, bool(allowed - {"work_orders"}))
        permission_cache[cache_key] = cache
        authorizer._work_order_sections = permission_cache
    work_orders, integrations = cache[need_edit]
    if (authorizer.user.get("role") != authz.ADMIN and not work_orders
            and ctx is not None
            and not authz.scope_allowed(authz.OWNED_OR_ASSIGNED, authorizer.user, ctx)):
        return authz.Decision(False, "Integration access is limited to personal work orders")
    return authorizer.check_section_grant(
        permission, granted=work_orders or integrations, resource_ctx=ctx,
        default_scope=authz.OWNED if permission == "work_order.delete_comment" else authz.OWNED_OR_ASSIGNED,
        include_managed_departments=work_orders and permission != "work_order.delete_comment",
    )


def _enforce_work_order(authorizer, permission, ctx=None):
    decision = _work_order_access(authorizer, permission, ctx)
    if not decision.allowed:
        raise HTTPException(status_code=403, detail=decision.reason)


def _work_order_permissions(authorizer, wo=None, assignee_ids=None):
    ctx = _wo_ctx(wo, assignee_ids) if wo is not None else None
    result = {action: _work_order_access(authorizer, f"work_order.{action}", ctx).allowed
              for action in ("view", "create", "update", "update_status", "delete", "assign",
                             "export", "manage", "upload", "delete_attachment", "comment", "subtask")}
    if wo is not None:
        result["assign"] = result["assign"] and result["update"]
    if wo is not None and dict(wo).get("status") == "completed" and authorizer.user.get("role") != authz.ADMIN:
        result["update_status"] = False
    return result


def _work_order_response(authorizer, row, assignee_ids):
    result = _attach_wo_identity(row, row["created_by"], assignee_ids)
    result["permissions"] = _work_order_permissions(authorizer, row, assignee_ids)
    return result

# Ã¢â€â‚¬Ã¢â€â‚¬ Pydantic Models Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

# â”€â”€ Pydantic Models â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€


class CommentCreate(BaseModel):
    message: str

class CommentOut(BaseModel):
    id: int
    work_order_id: int
    user_id: int
    user_name: str
    message: str
    created_at: str

class NotificationOut(BaseModel):
    id: int
    work_order_id: Optional[int]
    work_order_title: Optional[str]
    work_order_display_id: Optional[str]
    type: str
    message: str
    is_read: bool
    created_at: str

class WorkOrderCreate(BaseModel):
    title: str
    description: Optional[str] = None
    assignees: List[int]
    custom_assignees: Optional[List[str]] = None
    priority: str = "medium"
    deadline: Optional[str] = None
    status: Optional[str] = "open"
    department_id: Optional[int] = None
    recurrence_rule: Optional[str] = None
    imported_from: Optional[str] = None
    time_spent_minutes: Optional[int] = 0
    pending_reason: Optional[str] = None
    started_at: Optional[str] = None
    amount_target: Optional[float] = 0
    amount_done: Optional[float] = 0
    amount_unit: Optional[str] = None
    progress_percent: Optional[float] = None

class WorkOrderUpdate(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    assignees: Optional[List[int]] = None
    priority: Optional[str] = None
    deadline: Optional[str] = None
    time_spent_minutes: Optional[int] = None
    pending_reason: Optional[str] = None
    started_at: Optional[str] = None
    actual_time_minutes: Optional[int] = None
    amount_target: Optional[float] = None
    amount_done: Optional[float] = None
    amount_unit: Optional[str] = None
    progress_percent: Optional[float] = None

class WorkOrderStatusUpdate(BaseModel):
    status: str
    note: Optional[str] = None
    time_spent_minutes: Optional[int] = None
    pending_reason: Optional[str] = None
    amount_target: Optional[float] = None
    amount_done: Optional[float] = None
    amount_unit: Optional[str] = None
    progress_percent: Optional[float] = None

class AssigneeOut(BaseModel):
    id: int
    name: str

class WorkOrderOut(BaseModel):
    id: int
    permissions: Optional[dict[str, bool]] = None
    title: str
    description: Optional[str]
    assignees: List[AssigneeOut]
    custom_assignees: List[str] = []
    created_by: int
    created_by_name: Optional[str]
    priority: str
    status: str
    deadline: Optional[str]
    created_at: str
    updated_at: str
    attachment_count: int
    assigned_asset_count: int = 0
    employee_asset_count: int = 0
    display_id: str
    is_archived: bool
    subtask_total: int = 0
    subtask_completed: int = 0
    recurrence_rule: Optional[str] = None
    department_id: Optional[int] = None
    imported_from: Optional[str] = None
    time_spent_minutes: Optional[int] = 0
    pending_reason: Optional[str] = None
    started_at: Optional[str] = None
    completed_at: Optional[str] = None
    actual_time_minutes: Optional[int] = 0
    amount_target: Optional[float] = 0
    amount_done: Optional[float] = 0
    amount_unit: Optional[str] = None
    progress_percent: Optional[float] = 0
    sop_id: Optional[int] = None
    sop_version_id: Optional[int] = None
    sop_run_id: Optional[int] = None
class SubtaskCreate(BaseModel):
    title: str
    assigned_to: Optional[int] = None
    deadline: Optional[str] = None
    start_date: Optional[str] = None
    priority: Optional[str] = "medium"
    status: Optional[str] = "open"
    department_id: Optional[int] = None
    recurrence_rule: Optional[str] = None
    time_spent_minutes: Optional[int] = 0
    pending_reason: Optional[str] = None
    started_at: Optional[str] = None
    amount_target: Optional[float] = 0
    amount_done: Optional[float] = 0
    amount_unit: Optional[str] = None
    progress_percent: Optional[float] = None

class SubtaskOut(BaseModel):
    id: int
    work_order_id: int
    title: str
    is_completed: bool
    assigned_to: Optional[int]
    assignee_name: Optional[str]
    deadline: Optional[str]
    start_date: Optional[str] = None
    priority: Optional[str] = "medium"
    status: Optional[str] = "open"
    department_id: Optional[int] = None
    recurrence_rule: Optional[str] = None
    created_at: str
    completed_at: Optional[str]
    time_spent_minutes: Optional[int] = 0
    pending_reason: Optional[str] = None
    started_at: Optional[str] = None
    actual_time_minutes: Optional[int] = 0
    amount_target: Optional[float] = 0
    amount_done: Optional[float] = 0
    amount_unit: Optional[str] = None
    progress_percent: Optional[float] = 0

class SubtaskUpdate(BaseModel):
    title: Optional[str] = None
    is_completed: Optional[bool] = None
    assigned_to: Optional[int] = None
    deadline: Optional[str] = None
    start_date: Optional[str] = None
    priority: Optional[str] = None
    status: Optional[str] = None
    time_spent_minutes: Optional[int] = None
    pending_reason: Optional[str] = None
    started_at: Optional[str] = None
    actual_time_minutes: Optional[int] = None
    amount_target: Optional[float] = None
    amount_done: Optional[float] = None
    amount_unit: Optional[str] = None
    progress_percent: Optional[float] = None

class AttachmentOut(BaseModel):
    id: int
    work_order_id: int
    filename: str
    file_path: str
    file_size: Optional[int]
    uploaded_at: str
    uploaded_by: Optional[int] = None
    uploaded_by_name: str
    category: str = "assigned"

class ActivityOut(BaseModel):
    id: int
    work_order_id: int
    action: str
    old_value: Optional[str]
    new_value: Optional[str]
    note: Optional[str]
    timestamp: str
    user_name: str


# Ã¢â€â‚¬Ã¢â€â‚¬ Helper to format current time Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

# â”€â”€ Helper to format current time â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

def current_iso_time():
    return datetime.now(timezone.utc).isoformat()

def parse_task_datetime(value: Optional[str]):
    if not value:
        return None
    raw = str(value).strip()
    if not raw:
        return None
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw):
        raw = f"{raw}T00:00:00+00:00"
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except Exception:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)

def calculate_progress_percent(amount_done: Optional[float], amount_target: Optional[float], manual_percent: Optional[float] = None) -> float:
    try:
        target = float(amount_target or 0)
        done = float(amount_done or 0)
        if target > 0:
            return max(0, min(100, round((done / target) * 100, 2)))
        if manual_percent is not None:
            return max(0, min(100, round(float(manual_percent), 2)))
    except Exception:
        pass
    return 0

def calculate_actual_minutes(started_at: Optional[str], completed_at: Optional[str]) -> int:
    start_dt = parse_task_datetime(started_at)
    completed_dt = parse_task_datetime(completed_at)
    if not start_dt or not completed_dt:
        return 0
    seconds = (completed_dt - start_dt).total_seconds()
    if seconds <= 0:
        return 0
    return max(1, int(round(seconds / 60)))

def create_notification(db, user_id: int, work_order_id: int, type: str, message: str):
    if not user_id:
        return
    db.execute(
        "INSERT INTO notifications (user_id, work_order_id, type, message, created_at) VALUES (?,?,?,?,?)",
        (user_id, work_order_id, type, message, datetime.utcnow().isoformat())
    )


# Ã¢â€â‚¬Ã¢â€â‚¬ Endpoints Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

def _ensure_custom_assignees_table(conn):
    try:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS work_order_custom_assignees (
                work_order_id INTEGER NOT NULL,
                name TEXT NOT NULL,
                PRIMARY KEY (work_order_id, name)
            )
        """)
    except Exception:
        pass


# ── Endpoints ──────────────────────────────────────────────────────────

@router.get("", response_model=List[WorkOrderOut])
@router.get("/", response_model=List[WorkOrderOut])
async def list_work_orders(
    status: Optional[str] = Query(None),
    assigned_to: Optional[int] = Query(None),
    priority: Optional[str] = Query(None),
    imported_from: Optional[str] = Query(None, max_length=500),
    include_archived: bool = Query(False),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
    authorizer: "authz.Authorizer" = Depends(authz.get_authorizer)
):
    _enforce_work_order(authorizer, authz.WORK_ORDER_VIEW)
    user = authorizer.user
    with get_db() as conn:
        _ensure_custom_assignees_table(conn)
        sql = """
            SELECT w.sqlid as id, COALESCE(w.display_id, printf('WO-%03d', w.sqlid)) as display_id, w.is_archived, w.title, w.description, w.created_by, w.priority, w.status, w.deadline, w.created_at, w.updated_at,
                   u2.name as created_by_name,
                   (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = w.sqlid) as attachment_count,
                   (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = w.sqlid AND COALESCE(category, 'assigned') = 'assigned') as assigned_asset_count,
                   (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = w.sqlid AND category = 'employee') as employee_asset_count,
                   (SELECT COUNT(*) FROM work_order_subtasks WHERE work_order_id = w.sqlid) as subtask_total,
                   (SELECT COUNT(*) FROM work_order_subtasks WHERE work_order_id = w.sqlid AND is_completed = 1) as subtask_completed,
                   w.recurrence_rule, w.department_id, w.imported_from, w.time_spent_minutes, w.pending_reason,
                   w.started_at, w.completed_at, w.actual_time_minutes, w.amount_target, w.amount_done, w.amount_unit, w.progress_percent
            FROM work_orders w
            LEFT JOIN users u2 ON w.created_by = u2.id
            WHERE 1=1
        """
        params = []
        if not include_archived:
            sql += " AND w.is_archived = 0"

        if assigned_to is not None:
            sql += " AND w.sqlid IN (SELECT work_order_id FROM work_order_assignees WHERE user_id = ?)"
            params.append(assigned_to)

        if status:
            sql += " AND w.status = ?"
            params.append(status)
        if priority:
            sql += " AND w.priority = ?"
            params.append(priority)
        if imported_from:
            sql += " AND w.imported_from = ?"
            params.append(imported_from)
        if date_from:
            sql += " AND datetime(w.created_at) >= datetime(?)"
            params.append(date_from)
        if date_to:
            sql += " AND datetime(w.created_at) <= datetime(?)"
            params.append(date_to)
        sql += " ORDER BY w.created_at DESC"
        rows = conn.execute(sql, params).fetchall()

        assignees_rows = conn.execute("SELECT work_order_id, user_id AS id FROM work_order_assignees").fetchall()
        custom_rows = conn.execute("SELECT work_order_id, name FROM work_order_custom_assignees").fetchall()

    names = _hitl_name_map({r["id"] for r in assignees_rows} | {r["created_by"] for r in rows if r["created_by"]})
    assignees_map = {}
    for r in assignees_rows:
        wid = r["work_order_id"]
        if wid not in assignees_map:
            assignees_map[wid] = []
        assignees_map[wid].append({"id": r["id"], "name": names.get(r["id"], "")})

    custom_map = {}
    for r in custom_rows:
        wid = r["work_order_id"]
        if wid not in custom_map:
            custom_map[wid] = []
        custom_map[wid].append(r["name"])

    result = []
    for r in rows:
        d = dict(r)
        d["created_by_name"] = names.get(d["created_by"], "")
        d["assignees"] = assignees_map.get(d["id"], [])
        d["custom_assignees"] = custom_map.get(d["id"], [])
        if _work_order_access(authorizer, authz.WORK_ORDER_VIEW, _wo_ctx(d, [a["id"] for a in d["assignees"]])).allowed:
            d["permissions"] = _work_order_permissions(authorizer, d, [a["id"] for a in d["assignees"]])
            result.append(d)
    return result


@router.post("", response_model=WorkOrderOut)
@router.post("/", response_model=WorkOrderOut)
def create_work_order(data: WorkOrderCreate, authorizer: "authz.Authorizer" = Depends(authz.get_authorizer)):
    user = authorizer.user
    ctx = {"created_by": user["id"], "assignee_ids": data.assignees,
           "department_id": data.department_id}
    _enforce_work_order(authorizer, authz.WORK_ORDER_CREATE, ctx)
    if data.assignees or data.custom_assignees:
        _enforce_work_order(authorizer, authz.WORK_ORDER_ASSIGN, ctx)
    _validate_work_order_assignees(authorizer, data.assignees)
    now = current_iso_time()
    with get_db() as conn:
        _ensure_custom_assignees_table(conn)
        cursor = conn.cursor()
        dept_id = getattr(data, "department_id", None)
        rec_rule = getattr(data, "recurrence_rule", None)
        
        cursor.execute("""
            INSERT INTO work_orders (
                title, description, created_by, priority, status, deadline,
                created_at, updated_at, imported_from, department_id, recurrence_rule,
                time_spent_minutes, pending_reason, started_at, amount_target, amount_done, amount_unit, progress_percent
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            data.title, data.description, user["id"], data.priority, data.status or "open",
            data.deadline, now, now, data.imported_from, dept_id, rec_rule,
            data.time_spent_minutes or 0, data.pending_reason, data.started_at,
            data.amount_target or 0, data.amount_done or 0, data.amount_unit,
            calculate_progress_percent(data.amount_done, data.amount_target, data.progress_percent)
        ))
        wo_id = cursor.lastrowid
        display_id = f"WO-{wo_id:03d}"
        cursor.execute("UPDATE work_orders SET display_id = ? WHERE sqlid = ?", (display_id, wo_id))
        _mirror_product_work_order_to_task_tracker(conn, data, wo_id, display_id, user["id"])

        for uid in data.assignees:
            cursor.execute("INSERT OR IGNORE INTO work_order_assignees (work_order_id, user_id) VALUES (?, ?)", (wo_id, uid))
            if uid != user["id"]:
                create_notification(cursor, uid, wo_id, "assigned", f"{user['name']} assigned {display_id} to you")

        if data.custom_assignees:
            for cname in data.custom_assignees:
                cursor.execute("INSERT INTO work_order_custom_assignees (work_order_id, name) VALUES (?, ?)", (wo_id, cname))

        cursor.execute("""
            INSERT INTO work_order_activity (work_order_id, user_id, action, timestamp)
            VALUES (?, ?, 'created', ?)
        """, (wo_id, user["id"], now))

        row = cursor.execute("""
            SELECT w.sqlid as id, COALESCE(w.display_id, printf('WO-%03d', w.sqlid)) as display_id, w.is_archived, w.title, w.description, w.created_by, w.priority, w.status, w.deadline, w.created_at, w.updated_at,
                   u2.name as created_by_name,
                   (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = w.sqlid) as attachment_count,
                   (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = w.sqlid AND category = 'assigned') as assigned_asset_count,
                   (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = w.sqlid AND category = 'employee') as employee_asset_count,
                   (SELECT COUNT(*) FROM work_order_subtasks WHERE work_order_id = w.sqlid) as subtask_total,
                   (SELECT COUNT(*) FROM work_order_subtasks WHERE work_order_id = w.sqlid AND is_completed = 1) as subtask_completed,
                   w.recurrence_rule, w.department_id, w.imported_from, w.time_spent_minutes, w.pending_reason,
                   w.started_at, w.completed_at, w.actual_time_minutes, w.amount_target, w.amount_done, w.amount_unit, w.progress_percent
            FROM work_orders w
            LEFT JOIN users u2 ON w.created_by = u2.id
            WHERE w.sqlid = ?
        """, (wo_id,)).fetchone()

        assignee_ids = [r["user_id"] for r in cursor.execute(
            "SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (wo_id,)
        ).fetchall()]
        custom_assignees_rows = cursor.execute("SELECT name FROM work_order_custom_assignees WHERE work_order_id = ?", (wo_id,)).fetchall()
        dept_row = cursor.execute("SELECT name FROM departments WHERE id = ?", (dept_id,)).fetchone() if dept_id else None

    result = _work_order_response(authorizer, row, assignee_ids)
    result["custom_assignees"] = [r["name"] for r in custom_assignees_rows]
    result["workflow_type"] = getattr(data, "workflow_type", "Hourly task")

    if dept_row:
        result["department_name"] = dept_row["name"]

    # Automatically append to 'Track Logs' tab on Google Sheet
    try:
        from services.sheets_service import log_work_order_to_google_sheet
        log_work_order_to_google_sheet(result)
    except Exception as gse:
        print(f"[TrackLogs] Google sheet log error: {gse}")

    return result



@router.get("/stats/summary")
async def get_work_orders_summary(authorizer: "authz.Authorizer" = Depends(authz.get_authorizer)):
    _enforce_work_order(authorizer, authz.WORK_ORDER_EXPORT)
    visible = await list_work_orders(None, None, None, True, None, None, authorizer)
    rows = [{"status": row["status"], "cnt": 1} for row in visible
            if _work_order_access(authorizer, authz.WORK_ORDER_EXPORT,
                                  _wo_ctx(row, [a["id"] for a in row["assignees"]])).allowed]
    
    stats = {"open": 0, "in_progress": 0, "on_hold": 0, "completed": 0, "total": 0}
    for row in rows:
        st = row["status"]
        cnt = row["cnt"]
        if st in stats:
            stats[st] += cnt
        stats["total"] += cnt
    return stats


@router.get("/my-open-count")
def get_my_open_count(user: dict = Depends(get_current_user)):
    authorizer = authz.Authorizer(user)
    if not _work_order_access(authorizer, authz.WORK_ORDER_VIEW).allowed:
        return {"count": 0}
    with get_db() as conn:
        rows = conn.execute("""
            SELECT w.created_by, w.department_id
            FROM work_orders w
            JOIN work_order_assignees a ON w.sqlid = a.work_order_id
            WHERE a.user_id = ? AND w.status IN ('open', 'in_progress') AND w.is_archived = 0
        """, (user["id"],)).fetchall()
    return {"count": sum(_work_order_access(authorizer, authz.WORK_ORDER_VIEW,
                        _wo_ctx(row, [user["id"]])).allowed for row in rows)}


@router.get("/export/csv")
async def export_work_orders_csv(authorizer: "authz.Authorizer" = Depends(authz.get_authorizer)):
    _enforce_work_order(authorizer, authz.WORK_ORDER_EXPORT)
    visible = await list_work_orders(None, None, None, False, None, None, authorizer)
    rows = [row for row in visible if _work_order_access(
        authorizer, authz.WORK_ORDER_EXPORT,
        _wo_ctx(row, [a["id"] for a in row["assignees"]])).allowed]
    assignees_rows = [{"work_order_id": row["id"], "user_id": a["id"]}
                      for row in rows for a in row["assignees"]]

    assignees_map = {}
    user_ids = set()
    for r in assignees_rows:
        wid = r["work_order_id"]
        if wid not in assignees_map:
            assignees_map[wid] = []
        assignees_map[wid].append(r["user_id"])
        user_ids.add(r["user_id"])
    names = _hitl_name_map(user_ids)
        
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(["display_id", "title", "assignees", "priority", "status", "deadline", "created_at"])
    
    for r in rows:
        wid = r["id"]
        assignee_names = ", ".join(names.get(uid, "") for uid in assignees_map.get(wid, []))
        
        # Format dates
        deadline_str = ""
        if r["deadline"]:
            try:
                deadline_str = datetime.fromisoformat(r["deadline"].replace("Z", "+00:00")).strftime("%b %d, %Y")
            except:
                deadline_str = r["deadline"]
                
        created_str = ""
        if r["created_at"]:
            try:
                created_str = datetime.fromisoformat(r["created_at"].replace("Z", "+00:00")).strftime("%b %d, %Y")
            except:
                created_str = r["created_at"]

        writer.writerow([r["display_id"], r["title"], assignee_names, r["priority"], r["status"], deadline_str, created_str])
        
    return StreamingResponse(
        iter([output.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=work_orders_export.csv"}
    )








@router.get("/capabilities")
async def get_work_order_capabilities(authorizer: "authz.Authorizer" = Depends(authz.get_authorizer)):
    return _work_order_permissions(authorizer)


@router.get("/assignees")
async def get_work_order_assignees(authorizer: "authz.Authorizer" = Depends(authz.get_authorizer)):
    return _assignable_work_order_users(authorizer)


def _assignable_work_order_users(authorizer):
    assignment_permission = authorizer.check(authz.WORK_ORDER_ASSIGN)
    task_assignment_permission = authorizer.check(authz.TASK_ASSIGN)
    if not assignment_permission.allowed and not task_assignment_permission.allowed:
        raise HTTPException(status_code=403, detail="You do not have permission to assign tasks")
    cached = getattr(authorizer, "_work_order_assignee_rows", None)
    if cached is not None:
        return cached
    user = authorizer.user
    params = []
    scope = ""
    if user.get("role") != authz.ADMIN:
        ids = {user["id"]}
        with get_db() as conn:
            collaborators = conn.execute(
                """SELECT w.created_by, a.user_id FROM work_orders w
                   LEFT JOIN work_order_assignees a ON a.work_order_id = w.sqlid
                   WHERE w.created_by = ? OR EXISTS (
                       SELECT 1 FROM work_order_assignees own WHERE own.work_order_id = w.sqlid AND own.user_id = ?
                   )""", (user["id"], user["id"]),
            ).fetchall()
        ids.update(r[key] for r in collaborators for key in ("created_by", "user_id") if r[key] is not None)
        departments = authorizer._managed()
        scope = f" AND (id IN ({','.join('?' for _ in ids)})"
        params.extend(sorted(ids))
        if departments:
            scope += f" OR department_id IN ({','.join('?' for _ in departments)})"
            params.extend(departments)
        scope += ")"
    with get_user_db() as conn:
        rows = conn.execute(
            f"SELECT id, name, name AS username, email, role, department_id, is_active, created_at FROM users_data WHERE 1=1{scope} ORDER BY name, id",
            params,
        ).fetchall()
    rows = [dict(row) for row in rows if is_active_user(dict(row))]
    department_ids = sorted({row["department_id"] for row in rows if row["department_id"] is not None})
    names = {}
    if department_ids:
        with get_db() as conn:
            names = {row["id"]: row["name"] for row in conn.execute(
                f"SELECT id, name FROM departments WHERE id IN ({','.join('?' for _ in department_ids)})",
                department_ids,
            ).fetchall()}
    result = [{**row, "is_active": True, "department_name": names.get(row["department_id"])} for row in rows]
    authorizer._work_order_assignee_rows = result
    return result


def _validate_work_order_assignees(authorizer, assignee_ids):
    if not assignee_ids:
        return
    allowed = {row["id"] for row in _assignable_work_order_users(authorizer)}
    if any(user_id not in allowed for user_id in assignee_ids):
        raise HTTPException(status_code=403, detail="Assignee is outside your permitted team")
