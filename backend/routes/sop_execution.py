from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from typing import Optional, List, Any
from datetime import datetime, date, timedelta
import json
from hashlib import sha256

from auth import get_current_user, require_admin, require_section
from database import get_db, get_user_db
from routes.task_tracker import create_task_from_template
from routes.sop_sheet import _enforce_sop_feature
from config import settings
from services import item_subtasks

router = APIRouter(prefix="/api/sop", tags=["SOP Execution"])

TASK_EVIDENCE_MIRROR_CAPTION_PREFIX = "work_order_attachment:"


def _sop_work_order_target(conn, sop_key: str, work_order_id=None, *, pending_only=False):
    if work_order_id:
        row = conn.execute("SELECT * FROM work_orders WHERE sqlid = ?", (work_order_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Work order not found")
        return row
    pending = " AND w.status = 'pending_approval'" if pending_only else ""
    return conn.execute(
        "SELECT w.* FROM work_orders w JOIN sops s ON s.id = w.sop_id "
        f"WHERE s.name = ?{pending} ORDER BY w.sqlid LIMIT 1", (sop_key,)
    ).fetchone()


def _authorize_sop_work_order(conn, user, wo, *, assignee_ids=(), reset_status=False, replace_subtasks=False):
    """Apply the same scope and assignment checks before any SOP-side writes."""
    import authz
    from routes.work_orders import _enforce_work_order, _validate_work_order_assignees, _wo_ctx

    authorizer = authz.Authorizer(user)
    existing_ids = {row["user_id"] for row in conn.execute(
        "SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (wo["sqlid"],)
    ).fetchall()} if wo is not None else set()
    ctx = _wo_ctx(wo, existing_ids) if wo is not None else {
        "created_by": user["id"], "assignee_ids": [int(uid) for uid in assignee_ids if uid], "department_id": None,
    }
    _enforce_work_order(authorizer, authz.WORK_ORDER_UPDATE if wo is not None else authz.WORK_ORDER_CREATE, ctx)
    if reset_status and wo is not None:
        _enforce_work_order(authorizer, authz.WORK_ORDER_UPDATE_STATUS, ctx)
        if wo["status"] == "completed" and user.get("role") != "admin":
            raise HTTPException(status_code=403, detail="Only admins can reopen completed work orders")
    if replace_subtasks:
        _enforce_work_order(authorizer, "work_order.subtask", ctx)
        if wo is not None:
            existing_ids.update(row["assigned_to"] for row in conn.execute(
                "SELECT assigned_to FROM work_order_subtasks WHERE work_order_id = ? AND assigned_to IS NOT NULL",
                (wo["sqlid"],),
            ).fetchall())
    targets = {int(uid) for uid in assignee_ids if uid}
    if targets or (replace_subtasks and existing_ids):
        _enforce_work_order(authorizer, authz.WORK_ORDER_ASSIGN, ctx)
        _validate_work_order_assignees(authorizer, targets - existing_ids)

def _sheet_range(cells: str) -> str:
    tab = (settings.SOP_SHEET_TAB or "Listings").replace("'", "''")
    return f"'{tab}'!{cells}"


TRACK_LOGS_SPREADSHEET_ID = "13KWMKyjnCAIbeZ72bWp2R8mJl5xcTdLrl9pm1mdv8Po"
TRACK_LOGS_TAB_NAME = "Track Logs"


def _track_logs_range(cells: str) -> str:
    tab = TRACK_LOGS_TAB_NAME.replace("'", "''")
    return f"'{tab}'!{cells}"


def _sheet_list_value(items: Optional[List[Any]]) -> str:
    values: list[str] = []
    for item in items or []:
        if isinstance(item, dict):
            raw = item.get("url") or item.get("href") or item.get("link") or item.get("file_path") or item.get("title") or ""
        else:
            raw = item
        text = str(raw or "").strip()
        if text and text not in values:
            values.append(text)
    return "\n".join(values)


def _subtasks_sheet_value(items: Optional[List[dict]]) -> str:
    rows: list[str] = []
    for index, item in enumerate(items or [], start=1):
        if not isinstance(item, dict):
            title = str(item or "").strip()
            status = ""
            assignee = ""
        else:
            title = str(item.get("title") or item.get("subtask") or item.get("label") or "").strip()
            status = str(item.get("status") or ("completed" if item.get("is_completed") else "") or "").strip()
            assignee = str(item.get("assigned_to") or item.get("assignee") or item.get("owner") or "").strip()
        if not title:
            continue
        parts = [f"{index}. {title}"]
        if status:
            parts.append(f"status: {status}")
        if assignee:
            parts.append(f"assignee: {assignee}")
        rows.append(" | ".join(parts))
    return "\n".join(rows)


def _split_sop_task_key(key: str) -> tuple[str, str]:
    if "|" not in key:
        return key.strip(), ""
    task, subtask = key.split("|", 1)
    return task.strip(), subtask.strip()


def _track_log_row_for_details(data: "SopTaskDetailsSave") -> Optional[int]:
    from services.sheets import read_sheet_cached

    raw = read_sheet_cached(TRACK_LOGS_SPREADSHEET_ID, _track_logs_range("A1:P500"), ttl=0, force_refresh=True)
    display_id = f"WO-{int(data.work_order_id):03d}" if data.work_order_id else ""
    task_name, _ = _split_sop_task_key(data.sop_task_key)
    exact_display_and_title: Optional[int] = None
    latest_display_match: Optional[int] = None
    for offset, row in enumerate(raw[1:], start=2):
        row_work_order = str(row[1]).strip() if len(row) > 1 else ""
        row_title = str(row[2]).strip() if len(row) > 2 else ""
        if display_id and row_work_order == display_id:
            latest_display_match = offset
            if task_name and row_title == task_name:
                exact_display_and_title = offset
    return exact_display_and_title or latest_display_match


def _sync_sop_details_to_sheet(data: "SopTaskDetailsSave") -> bool:
    from services.sheets import append_sheet_rows, write_sheet

    values = [[
        _subtasks_sheet_value(data.subtasks),
        _sheet_list_value(data.images),
        _sheet_list_value(data.videos),
        _sheet_list_value(data.reference_links),
    ]]
    if not any(values[0]):
        return True

    target_row = _track_log_row_for_details(data)
    if target_row is not None:
        write_sheet(TRACK_LOGS_SPREADSHEET_ID, _track_logs_range(f"M{target_row}:P{target_row}"), values, value_input_option="RAW")
        return True

    task_name, _ = _split_sop_task_key(data.sop_task_key)

    if not task_name:
        return False

    row_data = [""] * 16
    row_data[0] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    row_data[1] = f"WO-{int(data.work_order_id):03d}" if data.work_order_id else ""
    row_data[2] = task_name
    row_data[3] = data.workflow_type or "Hourly task"
    row_data[4] = data.department or ""
    row_data[5] = data.style or ""
    row_data[6] = data.assignee or "Unassigned"
    row_data[8] = str(data.priority or "medium").capitalize()
    row_data[9] = str(data.status or "open").replace("_", " ").capitalize()
    row_data[10] = data.expected_deadline or ""
    row_data[11] = data.description or ""
    row_data[12:16] = values[0]
    append_sheet_rows(TRACK_LOGS_SPREADSHEET_ID, _track_logs_range("A:P"), [row_data], value_input_option="RAW")
    return True


def _task_priority(value: Optional[str]) -> str:
    mapped = {
        "low": "Low",
        "medium": "Medium",
        "high": "High",
        "urgent": "Urgent",
    }
    return mapped.get((value or "").strip().lower(), "Medium")


def _evidence_kind_for_attachment(filename: str, file_path: str) -> str:
    name = (filename or "").lower()
    value = f"{filename or ''} {file_path or ''}".lower()
    if "docs.google.com/spreadsheets" in value:
        return "sheet"
    if any(token in value for token in ("docs.google.com/document", "docs.google.com/presentation")):
        return "document"
    if "reference link" in name:
        return "other"
    if any(token in name for token in ("video", "loom", "youtube", "vimeo")):
        return "video"
    if any(token in name for token in ("image", "photo", "screenshot", "picture", "thumbnail")):
        return "screenshot"
    if any(ext in value for ext in (".pdf", ".doc", ".docx", ".xls", ".xlsx", ".csv")):
        return "document"
    if any(token in value for token in (".mp4", ".mov", ".webm", ".ogg", ".m4v", "youtube.com", "youtu.be", "vimeo.com", "loom.com", "streamable.com", "wistia.com")):
        return "video"
    if any(token in value for token in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", "drive.google.com/file/d/", "drive.google.com/open?id=", "drive.google.com/uc?", "drive.google.com/thumbnail?", "googleusercontent.com", "dropbox.com")):
        return "screenshot"
    return "other"


def _sync_existing_work_order_attachments_to_task_evidence(conn, work_order_id: int, task_id: int) -> None:
    attachments = conn.execute(
        "SELECT sqlid, uploaded_by, filename, file_path, file_size, uploaded_at FROM work_order_attachments WHERE work_order_id = ?",
        (work_order_id,),
    ).fetchall()
    for att in attachments:
        caption = f"{TASK_EVIDENCE_MIRROR_CAPTION_PREFIX}{att['sqlid']}"
        exists = conn.execute(
            "SELECT id FROM task_evidence WHERE task_id = ? AND caption = ? LIMIT 1",
            (task_id, caption),
        ).fetchone()
        if exists:
            continue
        file_path = att["file_path"] or ""
        filename = att["filename"] or "Attachment"
        is_external = file_path.startswith("http://") or file_path.startswith("https://")
        conn.execute(
            "INSERT INTO task_evidence"
            " (task_id, context, kind, file_path, external_url, filename, file_size, caption, uploaded_by, uploaded_at)"
            " VALUES (?,?,?,?,?,?,?,?,?,?)",
            (
                task_id,
                "general",
                _evidence_kind_for_attachment(filename, file_path),
                None if is_external else file_path,
                file_path if is_external else None,
                filename,
                att["file_size"] or 0,
                caption,
                att["uploaded_by"] or 0,
                att["uploaded_at"] or datetime.now().isoformat(timespec="seconds"),
            ),
        )


def _ensure_task_for_work_order(
    conn,
    *,
    work_order_id: int,
    sop_id: int,
    sop_version_id: int,
    sop_version_number: str,
    title: str,
    description: str,
    created_by: int,
    assignee_id: Optional[int] = None,
    due_date: Optional[str] = None,
    priority: Optional[str] = None,
    sop_run_id: Optional[int] = None,
) -> int:
    wo = conn.execute("SELECT task_id FROM work_orders WHERE sqlid = ?", (work_order_id,)).fetchone()
    task_id = wo["task_id"] if wo and "task_id" in wo.keys() else None

    if task_id:
        existing = conn.execute("SELECT id FROM tasks WHERE id = ?", (task_id,)).fetchone()
        if existing:
            conn.execute(
                """
                UPDATE tasks
                SET title = ?, description = ?, assignee_id = ?, due_date = ?, priority = ?,
                    sop_id = ?, sop_version = ?, sop_run_id = ?, source_system = 'work_order',
                    source_record_id = ?, last_sync_time = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    title,
                    description,
                    assignee_id,
                    due_date,
                    _task_priority(priority),
                    str(sop_id),
                    sop_version_number or str(sop_version_id),
                    sop_run_id,
                    str(work_order_id),
                    datetime.now().isoformat(timespec="seconds"),
                    datetime.now().isoformat(timespec="seconds"),
                    task_id,
                ),
            )
            _sync_existing_work_order_attachments_to_task_evidence(conn, work_order_id, int(task_id))
            return int(task_id)

    existing = conn.execute(
        "SELECT id FROM tasks WHERE source_system = 'work_order' AND source_record_id = ? LIMIT 1",
        (str(work_order_id),),
    ).fetchone()
    if existing:
        task_id = int(existing["id"])
        conn.execute("UPDATE work_orders SET task_id = ? WHERE sqlid = ?", (task_id, work_order_id))
        _sync_existing_work_order_attachments_to_task_evidence(conn, work_order_id, task_id)
        return task_id

    task_id = create_task_from_template(
        conn,
        template_id=None,
        title=title,
        created_by=created_by,
        assignee_id=assignee_id,
        due_date=due_date,
        description=description,
        priority=_task_priority(priority),
        sop_id=str(sop_id),
        sop_version=sop_version_number or str(sop_version_id),
        sop_run_id=sop_run_id,
        source_system="work_order",
        source_record_id=str(work_order_id),
    )
    conn.execute("UPDATE work_orders SET task_id = ? WHERE sqlid = ?", (task_id, work_order_id))
    _sync_existing_work_order_attachments_to_task_evidence(conn, work_order_id, task_id)
    return task_id

# Pydantic models for details & stages
class SopTaskDetailsSave(BaseModel):
    sop_task_key: str
    workflow_type: str
    style: Optional[str] = None
    assignee: Optional[str] = None
    priority: Optional[str] = None
    status: Optional[str] = None
    expected_hours: Optional[float] = 0.0
    expected_deadline: Optional[str] = None
    images: Optional[List[str]] = []
    videos: Optional[List[str]] = []
    description: Optional[str] = ""
    reference_links: Optional[List[Any]] = []
    department: Optional[str] = None
    subtasks: Optional[List[dict]] = []
    sheet_row: Optional[int] = None
    work_order_id: Optional[int] = None

class SopStageProgressSave(BaseModel):
    sop_task_key: str
    stage_idx: int
    status: str
    assigned_to: Optional[str] = None
    urgency: str
    due_date: Optional[str] = None
    notes: Optional[str] = None
    images: Optional[List[str]] = []
    videos: Optional[List[str]] = []
    links: Optional[List[str]] = []

class SopCreate(BaseModel):
    name: str
    description: Optional[str] = ""

class SopVersionCreate(BaseModel):
    version_number: str
    review_cadence_days: Optional[int] = 90

class RunSopPayload(BaseModel):
    assignee_id: Optional[int] = None
    due_date: Optional[str] = None

class RunSopByKeyPayload(BaseModel):
    sop_task_key: str
    assignee_id: Optional[int] = None
    due_date: Optional[str] = None
    work_order_id: Optional[int] = None


# ─── Task details save and fetch endpoints (Sections 11 & 12) ───

@router.post("/tasks/details")
def save_sop_task_details(data: SopTaskDetailsSave, user: dict = Depends(require_section("tdo_sop", need_edit=True))):
    _enforce_sop_feature(user, "detail_edit")
    now = datetime.now().isoformat()
    with get_db() as conn:
        if data.sop_task_key.startswith("custom-task:"):
            from services.sop_task_info import linked_task, linked_information, sync_linked_information
            from services import custom_tasks
            import authz
            task = linked_task(conn, data.sop_task_key, user, authz.WORK_ORDER_UPDATE)
            if data.work_order_id and data.work_order_id != task["sqlid"]:
                raise HTTPException(422, "Task identity does not match")
            current = linked_information(conn, data.sop_task_key, user)[f"custom-task:{task['sqlid']}|"]
            description = data.description or ""
            try:
                content = json.loads(description)
                if isinstance(content, dict):
                    description = content.get("purpose", task["description"] or "")
            except (ValueError, TypeError):
                pass
            patch = {"description": description, "priority": data.priority or task["priority"]}
            if data.assignee != current["owner"]:
                patch["owner"] = data.assignee or ""
            sync_linked_information(conn, data.sop_task_key, f"custom-task:{task['sqlid']}|", patch, user)
            # Store SOP instructions without recreating the task or its subtasks.
            columns = ("workflow_type", "style", "assignee", "priority", "status", "expected_hours", "expected_deadline", "images", "videos", "description", "reference_links", "department", "subtasks")
            values = [getattr(data, name) for name in columns]
            for index in (7, 8, 10, 12):
                values[index] = json.dumps(values[index] or [])
            conn.execute("INSERT INTO sop_task_details(sop_task_key," + ",".join(columns) + ") VALUES (" + ",".join("?" for _ in range(14)) + ") ON CONFLICT(sop_task_key) DO UPDATE SET " + ",".join(f"{name}=excluded.{name}" for name in columns), [data.sop_task_key, *values])
            custom_tasks.queue_work_order(conn, task["sqlid"])
            return {"ok": True, "sheet_sync": False, "sync_status": "pending"}
        cursor = conn.cursor()
        wo = _sop_work_order_target(conn, data.sop_task_key, data.work_order_id)
        # Resolve and authorize assignments before shared SOP or task writes.
        subtask_assignees = []
        for st in data.subtasks or []:
            assigned_to = st.get("assigned_to")
            assigned_user_id = None
            if isinstance(assigned_to, int) or (isinstance(assigned_to, str) and assigned_to.isdigit()):
                assigned_user_id = int(assigned_to)
            elif isinstance(assigned_to, str) and assigned_to:
                with get_user_db() as identity_conn:
                    candidates = identity_conn.execute(
                        "SELECT id FROM users_data WHERE LOWER(name) = LOWER(?) OR LOWER(email) = LOWER(?)",
                        (assigned_to, assigned_to),
                    ).fetchall()
                if len(candidates) > 1:
                    raise HTTPException(status_code=400, detail="Ambiguous subtask assignee; supply their user ID")
                if candidates:
                    assigned_user_id = candidates[0]["id"]
            subtask_assignees.append(assigned_user_id)
        _authorize_sop_work_order(conn, user, wo, assignee_ids=subtask_assignees, replace_subtasks=True)
        # Check if already exists
        cursor.execute("SELECT id FROM sop_task_details WHERE sop_task_key = ?", (data.sop_task_key,))
        row = cursor.fetchone()
        
        images_json = json.dumps(data.images)
        videos_json = json.dumps(data.videos)
        links_json = json.dumps(data.reference_links or [])
        subtasks_json = json.dumps(data.subtasks or [])
        description = data.description or ""
        
        if row:
            cursor.execute("""
                UPDATE sop_task_details
                SET workflow_type = ?, style = ?, assignee = ?, priority = ?, status = ?,
                    expected_hours = ?, expected_deadline = ?, images = ?, videos = ?,
                    description = ?, reference_links = ?, department = ?, subtasks = ?
                WHERE sop_task_key = ?
            """, (data.workflow_type, data.style, data.assignee, data.priority, data.status,
                  data.expected_hours, data.expected_deadline, images_json, videos_json,
                  description, links_json, data.department, subtasks_json, data.sop_task_key))
        else:
            cursor.execute("""
                INSERT INTO sop_task_details (sop_task_key, workflow_type, style, assignee, priority, status, expected_hours, expected_deadline, images, videos, description, reference_links, department, subtasks)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (data.sop_task_key, data.workflow_type, data.style, data.assignee, data.priority, data.status,
                  data.expected_hours, data.expected_deadline, images_json, videos_json, description, links_json, data.department, subtasks_json))
        
        # Enforce lifecycle: Get or create sops row
        sop = cursor.execute("SELECT id FROM sops WHERE name = ?", (data.sop_task_key,)).fetchone()
        if not sop:
            cursor.execute("INSERT INTO sops (name, created_at, updated_at) VALUES (?, ?, ?)", (data.sop_task_key, now, now))
            sop_id = cursor.lastrowid
        else:
            sop_id = sop["id"]
            
        # Get latest version for this SOP
        version = cursor.execute("SELECT id, version_number, approval_status FROM sop_versions WHERE sop_id = ? ORDER BY id DESC LIMIT 1", (sop_id,)).fetchone()
        if not version:
            # Create first version as PENDING_APPROVAL and inactive
            version_number = "v1.0.0"
            cursor.execute("""
                INSERT INTO sop_versions (sop_id, version_number, approval_status, is_active, review_cadence_days, next_review_date, created_by, created_at, updated_at)
                VALUES (?, 'v1.0.0', 'PENDING_APPROVAL', 0, 90, ?, ?, ?, ?)
            """, (sop_id, (date.today() + timedelta(days=90)).isoformat(), user["id"], now, now))
            version_id = cursor.lastrowid
        elif version["approval_status"] == "APPROVED":
            # Increment version to next version and set to PENDING_APPROVAL
            version_number = "v1.0.0"
            cursor.execute("""
                INSERT INTO sop_versions (sop_id, version_number, approval_status, is_active, review_cadence_days, next_review_date, created_by, created_at, updated_at)
                VALUES (?, 'v1.0.0', 'PENDING_APPROVAL', 0, 90, ?, ?, ?, ?)
            """, (sop_id, (date.today() + timedelta(days=90)).isoformat(), user["id"], now, now))
            version_id = cursor.lastrowid
        else:
            version_id = version["id"]
            version_number = version["version_number"] or "v1.0.0"

        # The target was resolved and authorized before the first mutation.
        if not wo:
            # Create a work order linked to this SOP in 'pending_approval' status.
            due_date = data.expected_deadline or (date.today() + timedelta(days=2)).isoformat()
            cursor.execute("""
                INSERT INTO work_orders (title, description, created_by, priority, status, deadline, created_at, updated_at,
                                         sop_id, sop_version_id)
                VALUES (?, ?, ?, ?, 'pending_approval', ?, ?, ?, ?, ?)
            """, (data.sop_task_key, f"SOP Task: {data.sop_task_key}",
                  user["id"], data.priority or "medium", due_date, now, now, sop_id, version_id))
            wo_id = cursor.lastrowid

            display_id = f"WO-{wo_id:03d}"
            cursor.execute("UPDATE work_orders SET display_id = ? WHERE sqlid = ?", (display_id, wo_id))
        else:
            wo_id = wo["sqlid"]
            due_date = data.expected_deadline or None
            # Also update the work order assignee, priority, and deadline.
            cursor.execute("""
                UPDATE work_orders
                SET sop_id = ?, sop_version_id = ?, priority = ?, deadline = ?, updated_at = ?
                WHERE sqlid = ?
            """, (sop_id, version_id, data.priority or "medium", data.expected_deadline or None, now, wo_id))

        _ensure_task_for_work_order(
            conn,
            work_order_id=wo_id,
            sop_id=sop_id,
            sop_version_id=version_id,
            sop_version_number=version_number,
            title=data.sop_task_key,
            description=description or f"SOP Task: {data.sop_task_key}",
            created_by=user["id"],
            due_date=due_date,
            priority=data.priority,
        )

        # Now sync subtasks for the work order:
        cursor.execute("DELETE FROM work_order_subtasks WHERE work_order_id = ?", (wo_id,))
        if data.subtasks:
            for st, assigned_user_id in zip(data.subtasks, subtask_assignees):
                st_title = st.get("title", "").strip()
                if st_title:
                    cursor.execute("""
                        INSERT INTO work_order_subtasks (
                            work_order_id, title, assigned_to, deadline, start_date, 
                            priority, status, created_by, created_at, is_completed
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
                    """, (
                        wo_id, st_title, assigned_user_id,
                        st.get("deadline") or None,
                        st.get("start_date") or None,
                        st.get("priority") or "medium",
                        st.get("status") or "open",
                        user["id"], now
                    ))
        conn.commit()
    sheet_synced = False
    try:
        data.work_order_id = wo_id
        sheet_synced = _sync_sop_details_to_sheet(data)
    except Exception as exc:
        print(f"[SOP] Failed to sync task details to sheet: {exc}")
    return {"ok": True, "sheet_sync": sheet_synced}

@router.get("/tasks/details")
def get_sop_task_details(key: str, user: dict = Depends(require_section("tdo_sop"))):
    _enforce_sop_feature(user, "details", independent_sections=("work_orders",))
    with get_db() as conn:
        from services.sop_task_info import linked_task, linked_information
        linked = linked_task(conn, key, user)
        row = conn.execute("""
            SELECT workflow_type, style, assignee, priority, status, expected_hours, expected_deadline, images, videos, description, reference_links, department, subtasks
            FROM sop_task_details WHERE sop_task_key = ?
        """, (key,)).fetchone()
        if linked is not None:
            meta = conn.execute("SELECT * FROM custom_tasks WHERE work_order_id=?", (linked["sqlid"],)).fetchone()
            info = linked_information(conn, key, user)[f"custom-task:{linked['sqlid']}|"]
            details = dict(row) if row else {}
            description = details.get("description") or linked["description"] or ""
            try:
                content = json.loads(description)
                if isinstance(content, dict) and "purpose" in content:
                    content["purpose"] = linked["description"] or ""
                    description = json.dumps(content)
            except (ValueError, TypeError):
                description = linked["description"] or ""
            return {**details, "sop_task_key": key, "workflow_type": meta["workflow"], "style": linked["imported_from"] or "",
                    "assignee": info["owner"], "priority": linked["priority"], "status": linked["status"],
                    "expected_hours": meta["expected_hours"], "expected_deadline": linked["deadline"] or "",
                    "department": meta["department_name"], "description": description,
                    "images": json.loads(details.get("images") or "[]"), "videos": json.loads(details.get("videos") or "[]"),
                    "reference_links": json.loads(details.get("reference_links") or "[]"),
                    "subtasks": [], "is_saved": True, "is_active": False, "approval_status": "DRAFT"}
        
        # Query version metadata
        approval_status = "DRAFT"
        is_active = 0
        sop = conn.execute("SELECT id FROM sops WHERE name = ?", (key,)).fetchone()
        if sop:
            ver = conn.execute("SELECT approval_status, is_active FROM sop_versions WHERE sop_id = ? ORDER BY id DESC LIMIT 1", (sop["id"],)).fetchone()
            if ver:
                approval_status = ver["approval_status"]
                is_active = ver["is_active"]
                
        if not row:
            # Return default initial mockup details
            return {
                "sop_task_key": key,
                "workflow_type": "hourly",
                "style": "Product photography",
                "assignee": "",
                "priority": "Medium",
                "status": "Working on it",
                "expected_hours": 6.0,
                "expected_deadline": "",
                "images": [],
                "videos": [],
                "description": "",
                "reference_links": [],
                "is_saved": False,
                "approval_status": approval_status,
                "is_active": bool(is_active),
                "department": "Operations",
                "subtasks": []
            }
        
        links_list = []
        if "reference_links" in row.keys() and row["reference_links"]:
            try:
                links_list = json.loads(row["reference_links"])
            except Exception:
                links_list = []
                
        return {
            "sop_task_key": key,
            "workflow_type": row["workflow_type"],
            "style": row["style"],
            "assignee": row["assignee"],
            "priority": row["priority"],
            "status": row["status"],
            "expected_hours": row["expected_hours"],
            "expected_deadline": row["expected_deadline"],
            "images": json.loads(row["images"]) if row["images"] else [],
            "videos": json.loads(row["videos"]) if row["videos"] else [],
            "description": row["description"] if ("description" in row.keys() and row["description"]) else "",
            "reference_links": links_list,
            "is_saved": True,
            "approval_status": approval_status,
            "is_active": bool(is_active),
            "department": row["department"] if ("department" in row.keys() and row["department"]) else "Operations",
            "subtasks": json.loads(row["subtasks"]) if ("subtasks" in row.keys() and row["subtasks"]) else []
        }

# ── Activity: daily counts & per-row owner ─────────────────────────
# Shared, server-held state. These used to be localStorage, so one person's
# counts were invisible to everyone else and vanished with a cache clear.

class ActivityDailySave(BaseModel):
    sop_task_key: str
    row_key: str
    day: str            # YYYY-MM-DD
    count: int = 0


class ActivityOwnerSave(BaseModel):
    sop_task_key: str
    row_key: str
    owner: Optional[str] = None
    frequency: Optional[str] = None
    description: Optional[str] = Field(default=None, max_length=50000)
    spot_checker: Optional[str] = Field(default=None, max_length=500)
    escalation_owner: Optional[str] = Field(default=None, max_length=500)
    priority: Optional[str] = None
    notes: Optional[str] = Field(default=None, max_length=50000)
    agent_notes: Optional[str] = Field(default=None, max_length=50000)


@router.get("/activity/state")
def get_activity_state(
    key: str = Query(..., description="sop_task_key"),
    start: str = Query(..., description="week start, YYYY-MM-DD"),
    end: str = Query(..., description="week end, YYYY-MM-DD"),
    user: dict = Depends(require_section("tdo_sop")),
):
    """Counts for one week plus the owner overrides, for one SOP task."""
    _enforce_sop_feature(user, "details")
    with get_db() as conn:
        counts = conn.execute(
            "SELECT row_key, day, count FROM sop_activity_daily "
            "WHERE sop_task_key = ? AND day BETWEEN ? AND ?",
            (key, start, end),
        ).fetchall()
        # Older databases predate the frequency column; add it in place rather
        # than forcing a rebuild, so an existing deployment upgrades silently.
        cols = {c["name"] for c in conn.execute("PRAGMA table_info(sop_activity_owner)")}
        if "frequency" not in cols:
            conn.execute("ALTER TABLE sop_activity_owner ADD COLUMN frequency TEXT NOT NULL DEFAULT ''")
            conn.commit()
        from services.sop_task_info import read_family, linked_information
        information = read_family(conn, key)
        for identity, values in linked_information(conn, key, user).items():
            information.setdefault(identity, {}).update(values)
        frequencies = {row_key: values["frequency"] for row_key, values in information.items() if "frequency" in values}
        if key in frequencies:
            frequencies["__parent__"] = frequencies[key]
    return {
        "counts": [{"row_key": r["row_key"], "day": r["day"], "count": r["count"]} for r in counts],
        "owners": {row_key: values["owner"] for row_key, values in information.items() if "owner" in values},
        "frequencies": frequencies,
        "information": information,
        **{name: {row_key: values[field] for row_key, values in information.items() if field in values}
           for name, field in (("priorities", "priority"), ("notes", "notes"), ("agent_notes", "agent_notes"))},
    }


@router.post("/activity/daily")
def save_activity_daily(
    data: ActivityDailySave,
    user: dict = Depends(require_section("tdo_sop", need_edit=True)),
):
    _enforce_sop_feature(user, "detail_edit")
    count = max(0, min(9999, int(data.count or 0)))
    who = user.get("email") or user.get("name") or str(user.get("id"))
    with get_db(write=True) as conn:
        if count <= 0:
            # Zero means "nothing that day" — delete rather than store a 0 row,
            # so an empty week leaves no rows behind at all.
            conn.execute(
                "DELETE FROM sop_activity_daily WHERE sop_task_key = ? AND row_key = ? AND day = ?",
                (data.sop_task_key, data.row_key, data.day),
            )
        else:
            conn.execute(
                """
                INSERT INTO sop_activity_daily (sop_task_key, row_key, day, count, updated_at, updated_by)
                VALUES (?, ?, ?, ?, datetime('now'), ?)
                ON CONFLICT(sop_task_key, row_key, day) DO UPDATE SET
                    count = excluded.count, updated_at = datetime('now'), updated_by = excluded.updated_by
                """,
                (data.sop_task_key, data.row_key, data.day, count, who),
            )
        conn.commit()
    return {"success": True, "count": count}


@router.post("/activity/owner")
def save_activity_owner(
    data: ActivityOwnerSave,
    user: dict = Depends(require_section("tdo_sop", need_edit=True)),
):
    _enforce_sop_feature(user, "detail_edit")
    who = user.get("email") or user.get("name") or str(user.get("id"))
    with get_db() as conn:
        cols = {c["name"] for c in conn.execute("PRAGMA table_info(sop_activity_owner)")}
        if "frequency" not in cols:
            conn.execute("ALTER TABLE sop_activity_owner ADD COLUMN frequency TEXT NOT NULL DEFAULT ''")
        # Only the fields actually sent are written, so saving a frequency
        # cannot silently blank an owner that was set separately, and vice versa.
        conn.execute(
            "INSERT OR IGNORE INTO sop_activity_owner (sop_task_key, row_key) VALUES (?, ?)",
            (data.sop_task_key, data.row_key),
        )
        if data.owner is not None:
            conn.execute(
                "UPDATE sop_activity_owner SET owner = ?, updated_at = datetime('now'), updated_by = ?"
                " WHERE sop_task_key = ? AND row_key = ?",
                (data.owner.strip(), who, data.sop_task_key, data.row_key),
            )
        if data.frequency is not None:
            conn.execute(
                "UPDATE sop_activity_owner SET frequency = ?, updated_at = datetime('now'), updated_by = ?"
                " WHERE sop_task_key = ? AND row_key = ?",
                (data.frequency.strip(), who, data.sop_task_key, data.row_key),
            )
        from services.sop_task_info import save, sync_linked_information
        sync_linked_information(conn, data.sop_task_key, data.row_key,
                                data.model_dump(exclude={"sop_task_key", "row_key"}, exclude_unset=True), user)
        identity, patch = save(conn, key=data.sop_task_key, row_key=data.row_key,
                               values=data.model_dump(exclude={"sop_task_key", "row_key"}, exclude_unset=True), who=who)
        conn.commit()
    return {"success": True, "row_key": identity, **patch}


SOP_DETAIL_SCOPE = "sop:details"
SopDetailKey = Query(min_length=1, max_length=2000)


class SopSubtasksUpdate(BaseModel):
    subtasks: list[dict] = Field(max_length=item_subtasks.MAX_SUBTASKS)
    previous: list[dict] = Field(max_length=item_subtasks.MAX_SUBTASKS)


class SopTagCategory(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    tags: list[str] = Field(max_length=200)


class SopTagsUpdate(BaseModel):
    categories: list[SopTagCategory] = Field(max_length=60)
    selected_tags: list[str] = Field(max_length=250)
    revision: str = Field(min_length=64, max_length=64)


def _detail_item_key(key: str) -> str:
    return sha256(key.encode()).hexdigest()


@router.get("/tasks/detail-subtasks")
def get_detail_subtasks(key: str = SopDetailKey, user: dict = Depends(require_section(["sop", "tdo_sop"]))):
    _enforce_sop_feature(user, "detail_workflow")
    return item_subtasks.read_one(SOP_DETAIL_SCOPE, _detail_item_key(key))


@router.put("/tasks/detail-subtasks")
def update_detail_subtasks(data: SopSubtasksUpdate, key: str = SopDetailKey,
                           user: dict = Depends(require_section("tdo_sop", need_edit=True))):
    _enforce_sop_feature(user, "detail_workflow")
    _enforce_sop_feature(user, "detail_edit")
    return item_subtasks.write(SOP_DETAIL_SCOPE, _detail_item_key(key), data.subtasks, user,
                               previous=item_subtasks.clean(data.previous))


def _detail_tag_catalog(key: str, details: dict) -> dict:
    return {
        "exists": True, "record_exists": True, "tab_name": "Tags", "source_id": _detail_item_key(key),
        "categories": details["tag_categories"], "selected_tags": details["tags"], "revision": details["tag_revision"],
    }


def _enforce_detail_work_order(key: str, user: dict, *, edit: bool = False) -> None:
    prefix, separator, identity = key.partition(":")
    if not separator or prefix != "work-order":
        return
    if not identity.isascii() or not identity.isdecimal() or not 1 <= len(identity) <= 18 or identity.startswith("0"):
        raise HTTPException(422, "Invalid work order ID")
    import authz
    from routes.work_orders import _enforce_work_order, _wo_ctx

    with get_db() as conn:
        wo = _sop_work_order_target(conn, key, int(identity))
        assignees = conn.execute("SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (wo["sqlid"],))
        _enforce_work_order(authz.Authorizer(user), authz.WORK_ORDER_UPDATE if edit else authz.WORK_ORDER_VIEW,
                            _wo_ctx(wo, [row["user_id"] for row in assignees]))


@router.get("/tasks/detail-tags")
def get_detail_tags(key: str = SopDetailKey, user: dict = Depends(require_section(["sop", "tdo_sop"]))):
    _enforce_sop_feature(user, "detail_info")
    _enforce_detail_work_order(key, user)
    return _detail_tag_catalog(key, item_subtasks.read_details(SOP_DETAIL_SCOPE, _detail_item_key(key)))


@router.put("/tasks/detail-tags")
def update_detail_tags(data: SopTagsUpdate, key: str = SopDetailKey,
                       user: dict = Depends(require_section("tdo_sop", need_edit=True))):
    _enforce_sop_feature(user, "detail_info")
    _enforce_sop_feature(user, "detail_edit")
    _enforce_detail_work_order(key, user, edit=True)
    details = item_subtasks.save_tag_catalog(SOP_DETAIL_SCOPE, _detail_item_key(key),
                                             [category.model_dump() for category in data.categories],
                                             data.selected_tags, data.revision, user)
    return _detail_tag_catalog(key, details)


@router.post("/tasks/stages")
def save_sop_stage_progress(data: SopStageProgressSave, user: dict = Depends(require_section("tdo_sop", need_edit=True))):
    with get_db(write=True) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT id FROM sop_stage_progress WHERE sop_task_key = ? AND stage_idx = ?", (data.sop_task_key, data.stage_idx))
        row = cursor.fetchone()
        
        images_json = json.dumps(data.images)
        videos_json = json.dumps(data.videos)
        links_json = json.dumps(data.links)
        
        if row:
            cursor.execute("""
                UPDATE sop_stage_progress
                SET status = ?, assigned_to = ?, urgency = ?, due_date = ?, notes = ?,
                    images = ?, videos = ?, links = ?
                WHERE sop_task_key = ? AND stage_idx = ?
            """, (data.status, data.assigned_to, data.urgency, data.due_date, data.notes,
                  images_json, videos_json, links_json, data.sop_task_key, data.stage_idx))
        else:
            cursor.execute("""
                INSERT INTO sop_stage_progress (sop_task_key, stage_idx, status, assigned_to, urgency, due_date, notes, images, videos, links)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (data.sop_task_key, data.stage_idx, data.status, data.assigned_to, data.urgency, data.due_date, data.notes,
                  images_json, videos_json, links_json))
        conn.commit()
    sheet_synced = False
    try:
        sheet_synced = _sync_sop_details_to_sheet(data)
    except Exception as exc:
        print(f"[SOP] Failed to sync task details to sheet: {exc}")
    return {"ok": True, "sheet_sync": sheet_synced}

@router.get("/tasks/stages")
def get_sop_stage_progress(key: str, user: dict = Depends(require_section("tdo_sop"))):
    with get_db() as conn:
        rows = conn.execute("""
            SELECT stage_idx, status, assigned_to, urgency, due_date, notes, images, videos, links
            FROM sop_stage_progress WHERE sop_task_key = ?
        """, (key,)).fetchall()
        
        result = []
        for r in rows:
            result.append({
                "stage_idx": r["stage_idx"],
                "status": r["status"],
                "assigned_to": r["assigned_to"],
                "urgency": r["urgency"],
                "due_date": r["due_date"],
                "notes": r["notes"],
                "images": json.loads(r["images"]) if r["images"] else [],
                "videos": json.loads(r["videos"]) if r["videos"] else [],
                "links": json.loads(r["links"]) if r["links"] else []
            })
        return result


# ─── SOPs and Versions Management (Section 9) ───

@router.post("/sops")
def create_sop(data: SopCreate, user: dict = Depends(require_admin)):
    now = datetime.now().isoformat()
    with get_db(write=True) as conn:
        cursor = conn.cursor()
        cursor.execute("""
            INSERT INTO sops (name, description, owner_id, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?)
        """, (data.name, data.description, user["id"], now, now))
        sop_id = cursor.lastrowid
        conn.commit()
    return {"id": sop_id, "name": data.name, "description": data.description}

@router.get("/sops")
def list_sops(user: dict = Depends(require_section("tdo_sop"))):
    with get_db() as conn:
        rows = conn.execute("""
            SELECT s.id, s.name, s.description, s.created_at, u.name as owner_name,
                   (SELECT version_number FROM sop_versions WHERE sop_id = s.id AND is_active = 1 LIMIT 1) as active_version
            FROM sops s
            LEFT JOIN users u ON s.owner_id = u.id
        """).fetchall()
        return [dict(r) for r in rows]

@router.post("/sops/{sop_id}/versions")
def create_sop_version(sop_id: int, data: SopVersionCreate, user: dict = Depends(require_admin)):
    now = datetime.now().isoformat()
    # Calculate review date
    review_date = (date.today() + timedelta(days=data.review_cadence_days)).isoformat()
    with get_db(write=True) as conn:
        cursor = conn.cursor()
        # Verify SOP exists
        sop = cursor.execute("SELECT id FROM sops WHERE id = ?", (sop_id,)).fetchone()
        if not sop:
            raise HTTPException(status_code=404, detail="SOP not found")
            
        cursor.execute("""
            INSERT INTO sop_versions (sop_id, version_number, approval_status, is_active, review_cadence_days, next_review_date, created_by, created_at, updated_at)
            VALUES (?, ?, 'DRAFT', 0, ?, ?, ?, ?, ?)
        """, (sop_id, data.version_number, data.review_cadence_days, review_date, user["id"], now, now))
        ver_id = cursor.lastrowid
        conn.commit()
    return {"id": ver_id, "sop_id": sop_id, "version_number": data.version_number, "status": "DRAFT"}

@router.get("/sops/{sop_id}/versions")
def list_sop_versions(sop_id: int, user: dict = Depends(require_section("tdo_sop"))):
    with get_db() as conn:
        rows = conn.execute("""
            SELECT v.id, v.version_number, v.approval_status, v.is_active, v.next_review_date, u.name as creator_name
            FROM sop_versions v
            LEFT JOIN users u ON v.created_by = u.id
            WHERE v.sop_id = ?
        """, (sop_id,)).fetchall()
        return [dict(r) for r in rows]

@router.post("/versions/{version_id}/approve")
def approve_sop_version(version_id: int, user: dict = Depends(require_admin)):
    now = datetime.now().isoformat()
    with get_db(write=True) as conn:
        cursor = conn.cursor()
        ver = cursor.execute("SELECT sop_id, version_number FROM sop_versions WHERE id = ?", (version_id,)).fetchone()
        if not ver:
            raise HTTPException(status_code=404, detail="SOP Version not found")
        
        sop_id = ver["sop_id"]
        # Deactivate previous active version
        cursor.execute("UPDATE sop_versions SET is_active = 0 WHERE sop_id = ?", (sop_id,))
        # Approve and activate this version
        cursor.execute("""
            UPDATE sop_versions
            SET approval_status = 'APPROVED', is_active = 1, approved_by = ?, approved_at = ?, updated_at = ?
            WHERE id = ?
        """, (user["id"], now, now, version_id))
        conn.commit()
    return {"ok": True, "status": "APPROVED", "is_active": True}


# ─── SOP Execution (Section 10) ───

@router.post("/sops/{sop_id}/run")
def run_sop(sop_id: int, payload: RunSopPayload, user: dict = Depends(require_section("tdo_sop", need_edit=True))):
    now = datetime.now().isoformat()
    with get_db() as conn:
        cursor = conn.cursor()
        _authorize_sop_work_order(conn, user, None, assignee_ids=[payload.assignee_id])
        # Find active version
        version = cursor.execute("""
            SELECT id, version_number, approval_status, is_active FROM sop_versions 
            WHERE sop_id = ? AND is_active = 1 AND approval_status = 'APPROVED'
        """, (sop_id,)).fetchone()
        
        if not version:
            raise HTTPException(status_code=400, detail="Cannot run SOP: No approved/active version exists.")
        
        sop = cursor.execute("SELECT name FROM sops WHERE id = ?", (sop_id,)).fetchone()
        sop_name = sop["name"]
        
        # 1. Create SOP Run record
        cursor.execute("""
            INSERT INTO sop_runs (sop_id, sop_version_id, started_by, assignee_id, status, started_at, due_date, created_at, updated_at)
            VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?)
        """, (sop_id, version["id"], user["id"], payload.assignee_id, now, payload.due_date, now, now))
        run_id = cursor.lastrowid

        # 2. Create the linked Task (Work Order)
        title = f"{sop_name} - Run #{run_id} ({version['version_number']})"
        deadline = payload.due_date
        
        cursor.execute("""
            INSERT INTO work_orders (title, description, created_by, priority, status, deadline, created_at, updated_at, 
                                     sop_id, sop_version_id, sop_run_id)
            VALUES (?, ?, ?, 'medium', 'open', ?, ?, ?, ?, ?, ?)
        """, (title, f"Automatically spawned from SOP: {sop_name} (version {version['version_number']})", 
              user["id"], deadline, now, now, sop_id, version["id"], run_id))
        wo_id = cursor.lastrowid
        
        display_id = f"WO-{wo_id:03d}"
        cursor.execute("UPDATE work_orders SET display_id = ? WHERE sqlid = ?", (display_id, wo_id))
        
        # Link work_order back to run
        cursor.execute("UPDATE sop_runs SET work_order_id = ? WHERE id = ?", (wo_id, run_id))
        
        # Seed assignee
        if payload.assignee_id:
            cursor.execute("INSERT INTO work_order_assignees (work_order_id, user_id) VALUES (?, ?)", (wo_id, payload.assignee_id))

        _ensure_task_for_work_order(
            conn,
            work_order_id=wo_id,
            sop_id=sop_id,
            sop_version_id=version["id"],
            sop_version_number=version["version_number"] or str(version["id"]),
            title=title,
            description=f"Automatically spawned from SOP: {sop_name} (version {version['version_number']})",
            created_by=user["id"],
            assignee_id=payload.assignee_id,
            due_date=deadline,
            priority="medium",
            sop_run_id=run_id,
        )

        # 3. Copy checklist items from Task Template if a template exists
        # Locate task details template
        template = cursor.execute("SELECT id FROM task_templates WHERE name = ?", (sop_name,)).fetchone()
        if template:
            # Seed checklist items
            checklists = cursor.execute("""
                SELECT title, is_required FROM task_template_checklists WHERE task_template_id = ?
            """, (template["id"],)).fetchall()
            
            for check in checklists:
                cursor.execute("""
                    INSERT INTO work_order_subtasks (work_order_id, title, is_completed, is_required, status)
                    VALUES (?, ?, 0, ?, 'open')
                """, (wo_id, check["title"], check["is_required"]))

        conn.commit()
        
    return {"ok": True, "sop_run_id": run_id, "work_order_id": wo_id}


@router.post("/tasks/run-by-key")
def run_sop_by_key(data: RunSopByKeyPayload, user: dict = Depends(require_section("tdo_sop", need_edit=True))):
    sop_task_key = data.sop_task_key
    parent_name = sop_task_key.split("|")[0]
    subtask_name = sop_task_key.split("|")[1] if "|" in sop_task_key else ""
    sop_name = subtask_name if subtask_name else parent_name
    
    now = datetime.now().isoformat()
    with get_db() as conn:
        cursor = conn.cursor()
        wo = _sop_work_order_target(conn, sop_name, data.work_order_id, pending_only=True)
        assignee_id = data.assignee_id or user["id"]
        _authorize_sop_work_order(conn, user, wo, assignee_ids=[assignee_id], reset_status=True)
        
        # 1. Get or create SOP record
        cursor.execute("SELECT id FROM sops WHERE name = ?", (sop_name,))
        sop = cursor.fetchone()
        if not sop:
            cursor.execute("""
                INSERT INTO sops (name, description, owner_id, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?)
            """, (sop_name, f"SOP imported from Sheet: {sop_name}", user["id"], now, now))
            sop_id = cursor.lastrowid
        else:
            sop_id = sop["id"]
            
        # 2. Get or create an active approved version
        cursor.execute("""
            SELECT id, version_number FROM sop_versions
            WHERE sop_id = ? AND is_active = 1 AND approval_status = 'APPROVED'
        """, (sop_id,))
        version = cursor.fetchone()
        if not version:
            version_number = "v1.0.0"
            cursor.execute("""
                INSERT INTO sop_versions (sop_id, version_number, approval_status, is_active, review_cadence_days, next_review_date, created_by, created_at, updated_at)
                VALUES (?, 'v1.0.0', 'APPROVED', 1, 90, ?, ?, ?, ?)
            """, (sop_id, (date.today() + timedelta(days=90)).isoformat(), user["id"], now, now))
            version_id = cursor.lastrowid
        else:
            version_id = version["id"]
            version_number = version["version_number"] or "v1.0.0"
            
        # 3. Create SOP Run record
        assignee_id = data.assignee_id or user["id"]
        due_date = data.due_date or (date.today() + timedelta(days=2)).isoformat()
        cursor.execute("""
            INSERT INTO sop_runs (sop_id, sop_version_id, started_by, assignee_id, status, started_at, due_date, created_at, updated_at)
            VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?)
        """, (sop_id, version_id, user["id"], assignee_id, now, due_date, now, now))
        run_id = cursor.lastrowid
        
        # 4. Create or update the linked Task (Work Order)
        title = f"{sop_name} - Run #{run_id} (v1.0.0)"
        
        # Find the pending_approval work order to update:
        # prefer the explicitly passed work_order_id, otherwise look it up by sop_id
        if wo:
            display_id = wo["display_id"]
            cursor.execute("""
                UPDATE work_orders
                SET title = ?, status = 'open', sop_run_id = ?, sop_id = ?, sop_version_id = ?, updated_at = ?
                WHERE sqlid = ?
            """, (title, run_id, sop_id, version_id, now, wo["sqlid"]))
            wo_id = wo["sqlid"]
        else:
            cursor.execute("""
                INSERT INTO work_orders (title, description, created_by, priority, status, deadline, created_at, updated_at, 
                                         sop_id, sop_version_id, sop_run_id)
                VALUES (?, ?, ?, 'medium', 'open', ?, ?, ?, ?, ?, ?)
            """, (title, f"Automatically spawned from SOP: {sop_name}", 
                  user["id"], due_date, now, now, sop_id, version_id, run_id))
            wo_id = cursor.lastrowid
            
            display_id = f"WO-{wo_id:03d}"
            cursor.execute("UPDATE work_orders SET display_id = ? WHERE sqlid = ?", (display_id, wo_id))
        
        # Link work_order back to run
        cursor.execute("UPDATE sop_runs SET work_order_id = ? WHERE id = ?", (wo_id, run_id))

        conn.execute("INSERT OR IGNORE INTO work_order_assignees (work_order_id, user_id) VALUES (?, ?)", (wo_id, assignee_id))

        _ensure_task_for_work_order(
            conn,
            work_order_id=wo_id,
            sop_id=sop_id,
            sop_version_id=version_id,
            sop_version_number=version_number,
            title=title,
            description=f"Automatically spawned from SOP: {sop_name}",
            created_by=user["id"],
            assignee_id=assignee_id,
            due_date=due_date,
            priority="medium",
            sop_run_id=run_id,
        )
        
        conn.commit()
        
    return {"ok": True, "sop_run_id": run_id, "work_order_id": wo_id, "display_id": display_id}


# ─── SOP Monitoring Metrics (Section 17) ───

@router.get("/monitoring/summary")
def get_sop_monitoring_summary(user: dict = Depends(require_section("tdo_sop"))):
    _enforce_sop_feature(user, "detail_history", independent_sections=("work_orders",))
    today_str = datetime.now().strftime("%Y-%m-%d")
    with get_db() as conn:
        cursor = conn.cursor()
        
        # All metrics are computed from work orders linked to an SOP (sop_id IS NOT NULL).
        # SOP tasks created from the Work Orders / SOP pages live in work_orders, so the
        # summary reflects "per SOP task" numbers instead of the (usually empty) sop_runs table.
        
        # 1. Total runs, completed runs
        total_runs = cursor.execute(
            "SELECT COUNT(*) FROM work_orders WHERE sop_id IS NOT NULL"
        ).fetchone()[0]
        completed_runs = cursor.execute(
            "SELECT COUNT(*) FROM work_orders WHERE sop_id IS NOT NULL AND status = 'completed'"
        ).fetchone()[0]
        completion_rate = round((completed_runs / total_runs * 100), 1) if total_runs > 0 else 100.0
        
        # 2. Overdue runs (Section 17) — SOP-linked tasks past their deadline
        overdue_runs = cursor.execute("""
            SELECT COUNT(*) FROM work_orders
            WHERE sop_id IS NOT NULL AND status != 'completed' AND deadline IS NOT NULL AND deadline < ?
        """, (today_str,)).fetchone()[0]
        
        # 3. Blocked runs (Section 17) — SOP-linked tasks stuck on hold
        blocked_runs = cursor.execute("""
            SELECT COUNT(*) FROM work_orders WHERE sop_id IS NOT NULL AND status = 'on_hold'
        """).fetchone()[0]
        
        # 4. Failed runs (Section 17) — no 'failed' status in work_orders; kept for API compat
        failed_runs = 0
        
        # 5. SOPs not reviewed (Section 17)
        unreviewed_sops = cursor.execute("""
            SELECT COUNT(DISTINCT sop_id) FROM sop_versions 
            WHERE is_active = 1 AND next_review_date IS NOT NULL AND next_review_date < ?
        """, (today_str,)).fetchone()[0]
        
        # 6. SOPs awaiting approval (Section 17) — work orders stuck in pending_approval
        awaiting_approval = cursor.execute("""
            SELECT COUNT(*) FROM work_orders WHERE sop_id IS NOT NULL AND status = 'pending_approval'
        """).fetchone()[0]
        
        # 7. List of active warning details for display
        exceptions = []
        
        # Query unreviewed
        unreviewed_rows = cursor.execute("""
            SELECT s.name, v.next_review_date FROM sop_versions v
            JOIN sops s ON v.sop_id = s.id
            WHERE v.is_active = 1 AND v.next_review_date < ?
        """, (today_str,)).fetchall()
        for r in unreviewed_rows:
            exceptions.append({
                "type": "unreviewed",
                "message": f"SOP '{r['name']}' has not been reviewed since required review date: {r['next_review_date']}"
            })
            
        # Query overdue SOP-linked work orders
        overdue_rows = cursor.execute("""
            SELECT s.name, w.sqlid, w.display_id, w.deadline FROM work_orders w
            JOIN sops s ON w.sop_id = s.id
            WHERE w.sop_id IS NOT NULL AND w.status != 'completed' AND w.deadline < ?
        """, (today_str,)).fetchall()
        for r in overdue_rows:
            exceptions.append({
                "type": "overdue",
                "message": f"Task '{r['display_id'] or r['sqlid']}' of SOP '{r['name']}' is overdue (due: {r['deadline']})"
            })
            
        # Query blocked SOP-linked work orders
        blocked_rows = cursor.execute("""
            SELECT s.name, w.sqlid, w.display_id FROM work_orders w
            JOIN sops s ON w.sop_id = s.id
            WHERE w.sop_id IS NOT NULL AND w.status = 'on_hold'
        """).fetchall()
        for r in blocked_rows:
            exceptions.append({
                "type": "blocked",
                "message": f"Task '{r['display_id'] or r['sqlid']}' of SOP '{r['name']}' is blocked / stuck"
            })
        
        # Get active runs list — SOP-linked work orders joined to SOP metadata
        active_runs_list = cursor.execute("""
            SELECT w.sqlid as id, s.name as sop_name, v.version_number, w.status, w.created_at as started_at, w.deadline as due_date, 
                   u.name as started_by_name, d.name as department_name
            FROM work_orders w
            JOIN sops s ON w.sop_id = s.id
            LEFT JOIN sop_versions v ON w.sop_version_id = v.id
            LEFT JOIN users u ON w.created_by = u.id
            LEFT JOIN departments d ON u.department_id = d.id
            ORDER BY w.created_at DESC LIMIT 100
        """).fetchall()
        
        return {
            "total_runs": total_runs,
            "completion_rate": completion_rate,
            "overdue_runs": overdue_runs,
            "blocked_runs": blocked_runs,
            "failed_runs": failed_runs,
            "unreviewed_sops": unreviewed_sops,
            "awaiting_approval": awaiting_approval,
            "exceptions": exceptions,
            "active_runs": [dict(r) for r in active_runs_list]
        }

@router.post("/tasks/toggle_active")
def toggle_sop_task_active(payload: dict, user: dict = Depends(require_section("tdo_sop", need_edit=True))):
    sop_task_key = payload.get("sop_task_key")
    active_val = payload.get("is_active")
    if not sop_task_key or active_val is None:
        raise HTTPException(status_code=400, detail="sop_task_key and is_active are required")
        
    with get_db(write=True) as conn:
        cursor = conn.cursor()
        sop = cursor.execute("SELECT id FROM sops WHERE name = ?", (sop_task_key,)).fetchone()
        if not sop:
            raise HTTPException(status_code=404, detail="SOP not found")
        sop_id = sop["id"]
        
        # Get latest version
        version = cursor.execute("SELECT id FROM sop_versions WHERE sop_id = ? ORDER BY id DESC LIMIT 1", (sop_id,)).fetchone()
        if not version:
            raise HTTPException(status_code=404, detail="No version found")
            
        if active_val:
            # Deactivate all other versions
            cursor.execute("UPDATE sop_versions SET is_active = 0 WHERE sop_id = ?", (sop_id,))
        
        cursor.execute("UPDATE sop_versions SET is_active = ? WHERE id = ?", (1 if active_val else 0, version["id"]))
        conn.commit()
    return {"ok": True, "is_active": active_val}

@router.post("/tasks/approve")
def approve_sop_task_by_key(payload: dict, user: dict = Depends(require_admin)):
    _enforce_sop_feature(user, "detail_approve")
    sop_task_key = payload.get("sop_task_key")
    if not sop_task_key:
        raise HTTPException(status_code=400, detail="sop_task_key is required")
        
    with get_db(write=True) as conn:
        cursor = conn.cursor()
        sop = cursor.execute("SELECT id FROM sops WHERE name = ?", (sop_task_key,)).fetchone()
        if not sop:
            raise HTTPException(status_code=404, detail="SOP not found")
            
        sop_id = sop["id"]
        # Find latest pending or draft version
        version = cursor.execute("""
            SELECT id FROM sop_versions WHERE sop_id = ? ORDER BY id DESC LIMIT 1
        """, (sop_id,)).fetchone()
        
        if not version:
            raise HTTPException(status_code=404, detail="No version found to approve")
            
        version_id = version["id"]
        now = datetime.now().isoformat()
        # Deactivate previous active version
        cursor.execute("UPDATE sop_versions SET is_active = 0 WHERE sop_id = ?", (sop_id,))
        # Approve and activate this version
        cursor.execute("""
            UPDATE sop_versions
            SET approval_status = 'APPROVED', is_active = 1, approved_by = ?, approved_at = ?, updated_at = ?
            WHERE id = ?
        """, (user["id"], now, now, version_id))
        
        # Also approve the linked work order (set status to 'open')
        cursor.execute("""
            UPDATE work_orders
            SET status = 'open', updated_at = ?
            WHERE sop_id = ? AND status = 'pending_approval'
        """, (now, sop_id))
        
        conn.commit()
        
    return {"ok": True, "approval_status": "APPROVED", "is_active": True}
