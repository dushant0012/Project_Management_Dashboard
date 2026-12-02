import re
import csv
import io
import requests
from typing import List, Optional
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from auth import require_section, check_section_access, is_task_mcp
from database import get_db
from config import settings

import authz
from audit import record_audit

router = APIRouter(prefix="/api/v1/designer/pipeline", tags=["designer-pipeline"])

# -- Task Sheet protected mutations (centralized authz catalog) ----------------
# Style is admin + manager. Status is admin only. Edit access to Task Management
# in Settings > Access Control also grants all of these (task_permission_allowed).
# Admin is auto-granted by the
# authz engine; default_roles grants the other roles. These are enforced inside
# update_item_meta via the same engine the rest of the app uses (authz.py).
authz.register_permission(
    "pipeline", "edit", section="task_sheet", subsection="style",
    scope=authz.GLOBAL, default_roles=(authz.MANAGER,),
    description="Change a task's Style in the Task Sheet (admin or manager)",
)
authz.register_permission(
    "pipeline", "create", section="task_sheet",
    scope=authz.GLOBAL, default_roles=(authz.MANAGER,),
    description="Create a task in the Task Sheet",
)
authz.register_permission(
    "pipeline", "edit", section="task_sheet", subsection="status",
    scope=authz.GLOBAL, default_roles=(),
    description="Change a task's Status in the Task Sheet (admin only)",
)
authz.register_permission(
    "pipeline", "edit", section="task_sheet", subsection="priority",
    scope=authz.GLOBAL, default_roles=(authz.MANAGER,),
    description="Change a task's Priority in the Task Sheet (admin or manager)",
)

EMPLOYEE_TASK_SHEET_VISIBLE_FIELDS = {
    "id",
    "connection_key",
    "image_id",
    "image_url",
    "image_label",
    "current_stage_order",
    "status",
    "assigned_user",
    "manual_status",
    "priority",
    "progress",
    "start_date",
    "end_date",
    "due_date",
    "note",
    "employee_note",
    "content_type",
    "style",
    "model_image_url",
    "dress_image_url",
    "background_image_url",
    "raw_image_url",
    "final_image_url",
    "video_url",
    "final_video_url",
    "sheet_row_id",
    "task_assets",
    "task_approvals",
    "source_asset_urls",
    "subtasks",
    "board_list",
}


def _filter_employee_task_item(item: dict) -> dict:
    return {key: item[key] for key in EMPLOYEE_TASK_SHEET_VISIBLE_FIELDS if key in item}


def _can_edit_sections(user: dict, sections: tuple[str, ...]) -> bool:
    """True when the user has real section-edit access (or is admin)."""
    if user.get("role") == authz.ADMIN:
        return True
    return any(check_section_access(user, section, need_edit=True) for section in sections)

def task_permission_allowed(user: dict, permission: str) -> bool:
    """Settings > Access Control is the switch: Task Management edit access means
    the person can create tasks and change status, priority and style."""
    return check_section_access(user, "task_management", need_edit=True) or authz.is_allowed(user, permission)


def _enforce_task_permission(user: dict, permission: str) -> None:
    if not check_section_access(user, "task_management", need_edit=True):
        authz.enforce_access(user, permission)


DEFAULT_STAGES = [
    {"name": "Background Image", "stage_order": 1, "stage_type": "task"},
    {"name": "Photo Editing", "stage_order": 2, "stage_type": "task"},
    {"name": "Manager 1 Approval", "stage_order": 3, "stage_type": "approval"},
    {"name": "Video Generation", "stage_order": 4, "stage_type": "task"},
    {"name": "Manager 2 Approval", "stage_order": 5, "stage_type": "approval"},
]

# --- Init tables ---
with get_db() as conn:
    conn.execute("""
        CREATE TABLE IF NOT EXISTS designer_pipeline_stages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            connection_key TEXT NOT NULL,
            name TEXT NOT NULL,
            stage_order INTEGER NOT NULL,
            stage_type TEXT NOT NULL DEFAULT 'task',
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
    """)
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
    conn.execute("""
        CREATE TABLE IF NOT EXISTS designer_pipeline_stage_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            pipeline_item_id INTEGER NOT NULL,
            stage_order INTEGER NOT NULL,
            stage_name TEXT,
            action TEXT NOT NULL,
            acted_by INTEGER,
            work_order_id INTEGER,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
    """)
    # Migration columns for rich sheet data and independent visual assets
    for col_def in [
        "prompt TEXT",
        "note TEXT",
        "varinder_note TEXT",
        "video_url TEXT",
        "assigned_user TEXT",
        "sheet_row_id INTEGER",
        "sheet_task_id TEXT",
        "priority TEXT",        # Critical | High | Medium | Low
        "progress INTEGER",     # 0-100 manual progress override
        "manual_status TEXT",   # Working on it | Done | Stuck | Not Started
        "start_date TEXT",      # YYYY-MM-DD timeline start
        "end_date TEXT",        # YYYY-MM-DD timeline end
        "due_date TEXT",        # YYYY-MM-DD single due date (drives the calendar)
        "model_image_url TEXT",
        "dress_image_url TEXT",
        "background_image_url TEXT",
        "raw_image_url TEXT",
        "final_image_url TEXT",
        "final_video_url TEXT",
        "content_type TEXT",
        "scene TEXT",
        "time_of_day TEXT",
        "lighting TEXT",
        "camera TEXT",
        "style TEXT",
        "movement TEXT",
        "model_pose TEXT",
        "quality TEXT",
        "project_id TEXT",
        "phase_id TEXT",
        # JSON array of {id, text, done} - the popup's subtask checklist. Stored
        # on the item so the whole team sees the same list, not per-browser.
        "subtasks TEXT",
        # Full per-task work-asset lists and approval state (JSON), so uploads
        # and sign-offs survive across browsers instead of living in localStorage.
        "task_assets TEXT",
        "task_approvals TEXT",
        "source_asset_urls TEXT",
        "board_list TEXT",
    ]:
        try:
            conn.execute(f"ALTER TABLE designer_pipeline_items ADD COLUMN {col_def}")
        except Exception:
            pass  # Column already exists

    conn.execute("""CREATE INDEX IF NOT EXISTS idx_designer_pipeline_style_status
        ON designer_pipeline_items(connection_key, style COLLATE NOCASE, manual_status)""")

# --- Models ---
class StageBase(BaseModel):
    name: str
    stage_order: int
    stage_type: str

class ReplaceStagesRequest(BaseModel):
    connectionKey: str
    stages: List[StageBase]

class CreateItemRequest(BaseModel):
    """Handles both creation paths:
       - from an image ("+ Pipe" in Drive): imageId / imageUrl / imageLabel
       - from the Main table ("+ Add task"): label / status"""
    connectionKey: str
    imageId: Optional[int] = None
    imageUrl: Optional[str] = None
    imageLabel: Optional[str] = None
    label: Optional[str] = None
    status: Optional[str] = None
    style: Optional[str] = None
    priority: Optional[str] = None
    assignedUser: Optional[str] = None
    dueDate: Optional[str] = None
    note: Optional[str] = None
    board_list: Optional[str] = None

class AdvanceItemRequest(BaseModel):
    action: str

VALID_PRIORITIES = {"Urgent", "Critical", "High", "Medium", "Low"}
VALID_MANUAL_STATUSES = {"Open", "Working on it", "Done", "Stuck", "Not Started"}
COMPLETION_PENDING_STATUS_PREFIX = "Done (Pending Approval)@"
COMPLETION_REJECTED_STATUS_PREFIX = "Redo@"
LEGACY_COMPLETION_REJECTED_STATUS_PREFIX = "In Review Rejected@"


def _is_pending_completion_status(value: str) -> bool:
    return value.startswith(COMPLETION_PENDING_STATUS_PREFIX)


def _is_rejected_completion_status(value: str) -> bool:
    return value.startswith(COMPLETION_REJECTED_STATUS_PREFIX) or value.startswith(LEGACY_COMPLETION_REJECTED_STATUS_PREFIX)

class UpdateItemMetaRequest(BaseModel):
    """monday-style settable fields and independent asset URLs."""
    priority: Optional[str] = None
    progress: Optional[int] = None
    status: Optional[str] = None       # manual status override
    label: Optional[str] = None        # editable task name -> image_label
    start_date: Optional[str] = None   # YYYY-MM-DD or "" to clear
    end_date: Optional[str] = None     # YYYY-MM-DD or "" to clear
    due_date: Optional[str] = None     # YYYY-MM-DD or "" to clear
    note: Optional[str] = None         # updates / notes
    varinder_note: Optional[str] = None
    prompt: Optional[str] = None
    assigned_user: Optional[str] = None # Owner / assigned user name
    model_image_url: Optional[str] = None
    dress_image_url: Optional[str] = None
    background_image_url: Optional[str] = None
    raw_image_url: Optional[str] = None
    final_image_url: Optional[str] = None
    video_url: Optional[str] = None        # sheet col "4 sec video"
    final_video_url: Optional[str] = None  # sheet col "Final 8-10 sec video"
    content_type: Optional[str] = None
    # Subtask checklist as a JSON array string. Sent whole rather than as
    # per-item operations: the list is small, and one write means a tick and a
    # rename can never interleave into a half-applied state.
    subtasks: Optional[str] = None
    # Prompt-system shot setup. All eight travel together in the UI, so all
    # eight have to be settable - three of them being writable and five
    # read-only was the reason the prompt panel could not save.
    scene: Optional[str] = None
    lighting: Optional[str] = None
    quality: Optional[str] = None
    time_of_day: Optional[str] = None
    camera: Optional[str] = None
    style: Optional[str] = None
    movement: Optional[str] = None
    model_pose: Optional[str] = None
    project_id: Optional[str] = None
    phase_id: Optional[str] = None
    task_assets: Optional[str] = None
    task_approvals: Optional[str] = None
    source_asset_urls: Optional[str] = None
    board_list: Optional[str] = None


_DRIVE_FILE_ID = re.compile(r"drive\.google\.com/(?:file/d/|open\?id=|uc\?(?:[^&]*&)*id=)([A-Za-z0-9_-]{10,})")
_DRIVE_FOLDER = re.compile(r"drive\.google\.com/drive/folders/([A-Za-z0-9_-]{10,})")


def _direct_image_url(value: str) -> str:
    """Turn a *share* link into something an <img> tag can actually load.

    Verified against this sheet's real values:
      drive .../file/d/<ID>/view  -> text/html   (a web page, not the picture)
      drive .../thumbnail?id=<ID> -> image/jpeg  OK
      dropbox .../file.jpg?dl=0   -> text/html
      dropbox .../file.jpg?raw=1  -> image/jpeg  OK

    Anything we cannot resolve (asset codes like "M-ED-19", or a Drive FOLDER
    link, which is a set of images rather than one) is returned untouched and
    stays a reference/link in the UI.
    """
    v = (value or "").strip()
    if not v.startswith("http"):
        return v  # asset code / free text - not a link at all

    m = _DRIVE_FILE_ID.search(v)
    if m:
        return f"https://drive.google.com/thumbnail?id={m.group(1)}&sz=w1000"

    if _DRIVE_FOLDER.search(v):
        return v  # a folder of frames; cannot render as a single image

    if "dropbox.com" in v:
        base = re.sub(r"[?&]dl=\d", "", v)
        return f"{base}{'&' if '?' in base else '?'}raw=1"

    return v


def _sheets_write_service():
    """Use the app's configured, cached Sheets writer, including OAuth fallback."""
    from services.sheets import _get_service
    try:
        return _get_service()
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Google Sheets is not connected. Configure the existing Sheets connection before creating a task.") from exc


def _append_task_to_sheet(task_id: str, assignee: str = "", *, style: str = "", note: str = "") -> Optional[int]:
    """Append one row to the Prompt system tab. Returns the new sheet row number.

    Resolve columns by header, as sync_sheet does, so the record's Style link
    survives the next import even when the sheet's columns are reordered.
    """
    svc = _sheets_write_service()

    # Resolve the tab's real title from the gid instead of trusting the string
    # in config (which is "Prompt system" while the tab is "Prompt System").
    # Ranges happen to resolve case-insensitively today, but a rename would
    # break the append silently - the gid is the stable identifier.
    tab = settings.TASK_TRACKER_SHEET_TAB
    try:
        meta = svc.spreadsheets().get(spreadsheetId=settings.TASK_TRACKER_SHEET_ID).execute()
        for sh in meta.get("sheets", []):
            props = sh.get("properties", {})
            if str(props.get("sheetId")) == str(settings.TASK_TRACKER_SHEET_GID):
                tab = props.get("title") or tab
                break
    except Exception:
        pass  # fall back to the configured name

    escaped_tab = tab.replace("'", "''")
    tab_range = f"'{escaped_tab}'"
    header_rows = svc.spreadsheets().values().get(
        spreadsheetId=settings.TASK_TRACKER_SHEET_ID, range=f"{tab_range}!1:1",
    ).execute().get("values", [])
    headers = header_rows[0] if header_rows else []
    normalized = [" ".join(str(header).split()).casefold() for header in headers]
    values = [""] * len(headers)
    for header, value in (("task id", task_id), ("style", style), ("assigned", assignee), ("note", note)):
        if header in normalized:
            values[normalized.index(header)] = value
        elif value:
            raise HTTPException(status_code=502, detail=f"The task sheet is missing its '{header}' column.")
    from services.sheets import append_sheet_rows
    # An uncertain append must not be retried automatically; its saved Task ID lets sync reconcile it.
    result = append_sheet_rows(settings.TASK_TRACKER_SHEET_ID, f"{tab_range}!A:ZZ", [values], value_input_option="RAW", retry_on_error=False)
    updated = (result.get("updates") or {}).get("updatedRange", "")
    m = re.search(r"!A(\d+)", updated)
    return int(m.group(1)) if m else None


def _next_task_id(conn) -> str:
    """Next free T-<n>, continuing the sheet's own numbering."""
    rows = conn.execute(
        "SELECT image_label, sheet_task_id FROM designer_pipeline_items WHERE image_label LIKE 'T-%' OR sheet_task_id LIKE 'T-%'"
    ).fetchall()
    highest = 0
    for r in rows:
        for value in (r["image_label"], r["sheet_task_id"]):
            m = re.match(r"^T-(\d+)$", (value or "").strip())
            if m:
                highest = max(highest, int(m.group(1)))
    return f"T-{highest + 1:03d}"


def _norm_date(value: str) -> Optional[str]:
    """Return a valid YYYY-MM-DD string, None to clear (empty), else raise 400."""
    v = (value or "").strip()
    if not v:
        return None
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", v):
        raise HTTPException(status_code=400, detail=f"Invalid date (expected YYYY-MM-DD): {value}")
    return v

# --- Endpoints ---
@router.get("/stages")
def get_stages(connectionKey: str, user: dict = Depends(require_section(["drive", "task_tracker", "task_management"]))):
    if not connectionKey:
        raise HTTPException(status_code=400, detail="connectionKey is required")
        
    with get_db() as conn:
        rows = conn.execute(
            "SELECT * FROM designer_pipeline_stages WHERE connection_key = ? ORDER BY stage_order ASC", 
            (connectionKey,)
        ).fetchall()
        
        if not rows:
            # Seed default stages
            for s in DEFAULT_STAGES:
                conn.execute(
                    "INSERT INTO designer_pipeline_stages (connection_key, name, stage_order, stage_type) VALUES (?, ?, ?, ?)",
                    (connectionKey, s["name"], s["stage_order"], s["stage_type"])
                )
            
            # Fetch again
            rows = conn.execute(
                "SELECT * FROM designer_pipeline_stages WHERE connection_key = ? ORDER BY stage_order ASC", 
                (connectionKey,)
            ).fetchall()
            
        return [dict(r) for r in rows]

@router.post("/stages")
def replace_stages(req: ReplaceStagesRequest, user: dict = Depends(require_section(["drive", "task_tracker", "task_management"], need_edit=True))):
    with get_db(write=True) as conn:
        conn.execute("DELETE FROM designer_pipeline_stages WHERE connection_key = ?", (req.connectionKey,))
        
        for s in req.stages:
            conn.execute(
                "INSERT INTO designer_pipeline_stages (connection_key, name, stage_order, stage_type) VALUES (?, ?, ?, ?)",
                (req.connectionKey, s.name, s.stage_order, s.stage_type)
            )
            
        rows = conn.execute(
            "SELECT * FROM designer_pipeline_stages WHERE connection_key = ? ORDER BY stage_order ASC", 
            (req.connectionKey,)
        ).fetchall()
        return [dict(r) for r in rows]

@router.get("/items")
def get_items(connectionKey: str, user: dict = Depends(require_section(["drive", "task_tracker", "task_management"])),
              summary: bool = False, stylehub_only: bool = False):
    if not connectionKey:
        raise HTTPException(status_code=400, detail="connectionKey is required")
        
    with get_db() as conn:
        if summary:
            style_filter = """ AND EXISTS (SELECT 1 FROM stylehub_styles s
                WHERE s.archived_at IS NULL AND s.style_number=p.style COLLATE NOCASE)""" if stylehub_only else ""
            rows = conn.execute(
                f"SELECT p.* FROM designer_pipeline_items p WHERE p.connection_key=?{style_filter} ORDER BY p.id DESC",
                (connectionKey,),
            ).fetchall()
            fields = {"id", "style", "image_label", "image_url", "assigned_user", "priority",
                      "manual_status", "due_date", "note", "output", "approval_status"}
            result = []
            for row in rows:
                item = dict(row)
                if user.get("role") == authz.EMPLOYEE:
                    item = _filter_employee_task_item(item)
                result.append({key: value for key, value in item.items() if key in fields})
            return result
        items = conn.execute(
            "SELECT * FROM designer_pipeline_items WHERE connection_key = ? ORDER BY id DESC",
            (connectionKey,)
        ).fetchall()
        
        stages = conn.execute(
            "SELECT * FROM designer_pipeline_stages WHERE connection_key = ? ORDER BY stage_order ASC",
            (connectionKey,)
        ).fetchall()
        
        result = []
        for item in items:
            item_id = item["id"]
            current_stage_order = item["current_stage_order"]
            item_dict = dict(item)

            if not (item_dict.get("image_url") or "").strip():
                st = (item_dict.get("style") or "").strip()
                if not st and item_dict.get("image_label"):
                    parts = str(item_dict["image_label"]).split(":")
                    if len(parts) > 1:
                        st = parts[-1].strip()
                if st:
                    try:
                        from routes.work_orders import _product_image_url_for_style
                        found_url = _product_image_url_for_style(conn, st)
                        if found_url:
                            item_dict["image_url"] = found_url
                            conn.execute("UPDATE designer_pipeline_items SET image_url = ? WHERE id = ?", (found_url, item_id))
                    except Exception:
                        pass
            
            # fetch logs
            logs = conn.execute(
                "SELECT * FROM designer_pipeline_stage_log WHERE pipeline_item_id = ? ORDER BY id ASC",
                (item_id,)
            ).fetchall()
            
            stages_status = []
            for stage in stages:
                s_order = stage["stage_order"]
                s_type = stage["stage_type"]

                # Check log for this stage
                stage_logs = [l for l in logs if l["stage_order"] == s_order]

                if s_order > current_stage_order:
                    st = "waiting"
                elif s_order < current_stage_order:
                    st = "completed"
                elif item["status"] == "completed":
                    st = "completed"
                elif stage_logs and stage_logs[-1]["action"] == "rejected":
                    st = "rejected"
                else:
                    st = "in_progress"

                # Return objects (not bare strings) so the frontend can key by stage_order.
                stages_status.append({
                    "stage_order": s_order,
                    "stage_name": stage["name"],
                    "stage_type": s_type,
                    "status": st,
                })

            # Query version metadata
            is_active = 0
            approval_status = "PENDING_APPROVAL"
            if item["image_label"]:
                sop = conn.execute("SELECT id FROM sops WHERE name = ?", (item["image_label"],)).fetchone()
                if sop:
                    ver = conn.execute("SELECT approval_status, is_active FROM sop_versions WHERE sop_id = ? ORDER BY id DESC LIMIT 1", (sop["id"],)).fetchone()
                    if ver:
                        is_active = ver["is_active"]
                        approval_status = ver["approval_status"]

            if user.get("role") == authz.EMPLOYEE:
                item_dict = _filter_employee_task_item(item_dict)
            item_dict["stages_status"] = stages_status
            if user.get("role") == authz.EMPLOYEE:
                item_dict.pop("stages_status", None)
            result.append(item_dict)
            
        return result

@router.post("/items")
def create_item(req: CreateItemRequest, user: dict = Depends(require_section(["drive", "task_tracker", "task_management"], need_edit=True))):
    return create_task_item(req, user, sync_sheet=not settings.TASKS_LOCAL_ONLY)


def create_task_item(req: CreateItemRequest, user: dict, *, sync_sheet: bool = True):
    _enforce_task_permission(user, "pipeline.task_sheet.create")
    with get_db() as conn:
        stages = conn.execute(
            "SELECT * FROM designer_pipeline_stages WHERE connection_key = ? ORDER BY stage_order ASC",
            (req.connectionKey,)
        ).fetchall()

        # Seed default stages if this connection has none yet, so "+ Pipe" works even before
        # the Pipeline tab (which also seeds) has ever been opened.
        if not stages:
            for s in DEFAULT_STAGES:
                conn.execute(
                    "INSERT INTO designer_pipeline_stages (connection_key, name, stage_order, stage_type) VALUES (?, ?, ?, ?)",
                    (req.connectionKey, s["name"], s["stage_order"], s["stage_type"])
                )
            stages = conn.execute(
                "SELECT * FROM designer_pipeline_stages WHERE connection_key = ? ORDER BY stage_order ASC",
                (req.connectionKey,)
            ).fetchall()

        first_stage = stages[0]
        
        user_id = int(user.get("id", 0))
        
        # "+ Add task" sends `label`/`status`; "+ Pipe" sends the image fields.
        manual_status = (
            req.status
            if req.status in VALID_MANUAL_STATUSES or _is_pending_completion_status(req.status or "")
            else None
        )
        # A new task may start in review, but any other status is a status change.
        if manual_status and manual_status != "Not Started" and not _is_pending_completion_status(manual_status):
            _enforce_task_permission(user, "pipeline.task_sheet.status.edit")

        # A board task must exist in the sheet too, otherwise the next sync
        # would not know about it. Give it a real Task ID (continuing the
        # sheet's own T-<n> numbering) rather than "New Graphic Task".
        from_add_task = not req.imageId and not req.imageUrl
        requested_label = (req.label or "").strip()
        item_label = requested_label or req.imageLabel or "New task"
        sheet_task_id = req.imageLabel or req.label or "New task"
        sheet_row_id = None
        sheet_error = None

        if from_add_task and sync_sheet:
            sheet_task_id = _next_task_id(conn)
            try:
                sheet_row_id = _append_task_to_sheet(sheet_task_id, assignee=req.assignedUser or "", style=req.style or "", note=req.note or "")
            except HTTPException:
                raise
            except Exception as exc:
                # Keep the local row so the user's click is not lost, but tell
                # them the sheet did not get it.
                sheet_error = str(exc)[:200]

        img_url = (req.imageUrl or "").strip()
        if not img_url and (req.style or item_label):
            try:
                from routes.work_orders import _product_image_url_for_style
                img_url = _product_image_url_for_style(conn, req.style or item_label) or ""
            except Exception:
                pass

        cur = conn.execute("""
            INSERT INTO designer_pipeline_items
            (connection_key, image_id, image_url, image_label, current_stage_order, status, created_by, manual_status, sheet_row_id, sheet_task_id, style, priority, assigned_user, due_date, note, board_list)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (req.connectionKey, req.imageId, img_url, item_label, 1, 'in_progress', user_id, manual_status, sheet_row_id, sheet_task_id if from_add_task and sync_sheet else None, req.style, req.priority, req.assignedUser, req.dueDate, req.note, req.board_list))

        item_id = cur.lastrowid
        
        conn.execute("""
            INSERT INTO designer_pipeline_stage_log
            (pipeline_item_id, stage_order, stage_name, action, acted_by)
            VALUES (?, ?, ?, ?, ?)
        """, (item_id, 1, first_stage["name"], 'started', user_id))
        
        item = conn.execute("SELECT * FROM designer_pipeline_items WHERE id = ?", (item_id,)).fetchone()
        payload = dict(item)
        payload["sheet_synced"] = sheet_row_id is not None
        if sheet_error:
            payload["sheet_error"] = sheet_error
        record_audit(
            user=user, action="pipeline.task_sheet.create",
            resource_type="designer_pipeline_item", resource_id=item_id,
            reason="Task created in Task Sheet", conn=conn,
        )
    return payload

@router.post("/items/{item_id}/advance")
def advance_item(item_id: int, req: AdvanceItemRequest, user: dict = Depends(require_section(["drive", "task_tracker", "task_management"], need_edit=True))):
    if req.action not in ['complete', 'approve']:
        raise HTTPException(status_code=400, detail="Invalid action")
        
    user_id = int(user.get("id", 0))
    
    with get_db(write=True) as conn:
        item = conn.execute("SELECT * FROM designer_pipeline_items WHERE id = ?", (item_id,)).fetchone()
        if not item:
            raise HTTPException(status_code=404, detail="Item not found")
            
        if item["status"] == "completed":
            raise HTTPException(status_code=400, detail="Item is already completed")
            
        connection_key = item["connection_key"]
        current_stage_order = item["current_stage_order"]
        
        stages = conn.execute(
            "SELECT * FROM designer_pipeline_stages WHERE connection_key = ? ORDER BY stage_order ASC",
            (connection_key,)
        ).fetchall()
        
        current_stage = next((s for s in stages if s["stage_order"] == current_stage_order), None)
        if not current_stage:
            raise HTTPException(status_code=400, detail="Current stage not found")
            
        # Log completion
        action_log = "approved" if req.action == "approve" else "completed"
        conn.execute("""
            INSERT INTO designer_pipeline_stage_log
            (pipeline_item_id, stage_order, stage_name, action, acted_by)
            VALUES (?, ?, ?, ?, ?)
        """, (item_id, current_stage_order, current_stage["name"], action_log, user_id))
        
        # Determine next stage
        next_stage_order = current_stage_order + 1
        next_stage = next((s for s in stages if s["stage_order"] == next_stage_order), None)
        
        if next_stage:
            # Advance
            conn.execute(
                "UPDATE designer_pipeline_items SET current_stage_order = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (next_stage_order, item_id)
            )
            # Log started for next
            conn.execute("""
                INSERT INTO designer_pipeline_stage_log
                (pipeline_item_id, stage_order, stage_name, action, acted_by)
                VALUES (?, ?, ?, ?, ?)
            """, (item_id, next_stage_order, next_stage["name"], 'started', user_id))
        else:
            # Complete pipeline
            conn.execute(
                "UPDATE designer_pipeline_items SET status = 'completed', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (item_id,)
            )
            
        updated_item = conn.execute("SELECT * FROM designer_pipeline_items WHERE id = ?", (item_id,)).fetchone()
        return dict(updated_item)

@router.post("/items/{item_id}/reject")
def reject_item(item_id: int, user: dict = Depends(require_section(["drive", "task_tracker", "task_management"], need_edit=True))):
    user_id = int(user.get("id", 0))
    
    with get_db(write=True) as conn:
        item = conn.execute("SELECT * FROM designer_pipeline_items WHERE id = ?", (item_id,)).fetchone()
        if not item:
            raise HTTPException(status_code=404, detail="Item not found")
            
        if item["status"] == "completed":
            raise HTTPException(status_code=400, detail="Cannot reject a completed item")
            
        connection_key = item["connection_key"]
        current_stage_order = item["current_stage_order"]
        
        stages = conn.execute(
            "SELECT * FROM designer_pipeline_stages WHERE connection_key = ? ORDER BY stage_order ASC",
            (connection_key,)
        ).fetchall()
        
        current_stage = next((s for s in stages if s["stage_order"] == current_stage_order), None)
        
        # Log rejection
        stage_name = current_stage["name"] if current_stage else f"Stage {current_stage_order}"
        conn.execute("""
            INSERT INTO designer_pipeline_stage_log
            (pipeline_item_id, stage_order, stage_name, action, acted_by)
            VALUES (?, ?, ?, ?, ?)
        """, (item_id, current_stage_order, stage_name, 'rejected', user_id))
        
        # Move back
        prev_stage_order = max(1, current_stage_order - 1)
        prev_stage = next((s for s in stages if s["stage_order"] == prev_stage_order), None)
        prev_stage_name = prev_stage["name"] if prev_stage else f"Stage {prev_stage_order}"
        
        conn.execute(
            "UPDATE designer_pipeline_items SET current_stage_order = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (prev_stage_order, item_id)
        )
        
        # Log started for previous
        conn.execute("""
            INSERT INTO designer_pipeline_stage_log
            (pipeline_item_id, stage_order, stage_name, action, acted_by)
            VALUES (?, ?, ?, ?, ?)
        """, (item_id, prev_stage_order, prev_stage_name, 'started', user_id))
        
        updated_item = conn.execute("SELECT * FROM designer_pipeline_items WHERE id = ?", (item_id,)).fetchone()
        return dict(updated_item)


@router.patch("/items/{item_id}")
def update_item_meta(item_id: int, req: UpdateItemMetaRequest, user: dict = Depends(require_section(["drive", "task_tracker", "task_management"]))):
    """Persist monday-style settable fields (priority / progress / status) so the whole team sees them.

    The drive-section gate above is the *base* access check; Style and Status
    are additionally protected by role-level permissions from the centralized
    authz system (style: admin only; status: admin or manager). The checks run
    before any write so a denied request never mutates data.

    The base gate is deliberately view-only: employees who lack section edit
    permission can still move their own progress slider and submit / withdraw a
    completion request (the status role checks below keep them from rejecting or
    approving anyone else's). Every other field needs real section edit access.
    """
    if not _can_edit_sections(user, ("drive", "task_tracker", "task_management")):
        restricted_fields = (
            "style", "priority", "label", "start_date", "end_date", "due_date",
            "note", "varinder_note", "prompt", "assigned_user",
            "model_image_url", "dress_image_url", "background_image_url",
            "raw_image_url", "final_image_url", "video_url", "final_video_url",
            "content_type", "scene", "lighting", "quality", "time_of_day",
            "camera", "movement", "model_pose", "project_id", "phase_id",
            "subtasks",
        )
        if any(getattr(req, field) is not None for field in restricted_fields):
            raise HTTPException(status_code=403, detail="You do not have permission to edit this task")
        employee_output_fields = {
            "model_image_url", "raw_image_url", "final_image_url",
            "video_url", "final_video_url", "task_assets", "employee_note",
        }
        # Not in restricted_fields above, but still editor-only.
        editor_only_fields = ("task_approvals", "source_asset_urls", "board_list")
        present_fields = {
            # employee_note is listed as an output but has no request field.
            f for f in editor_only_fields + tuple(employee_output_fields)
            if getattr(req, f, None) is not None
        }
        if present_fields:
            with get_db() as conn:
                _item = conn.execute(
                    "SELECT assigned_user, created_by FROM designer_pipeline_items WHERE id = ?",
                    (item_id,),
                ).fetchone()
            if not _item:
                raise HTTPException(status_code=404, detail="Item not found")
            # A task can have several assignees ("Anand, Raja"); each of them owns it.
            is_own_task = (
                str(user.get("name") or "").strip().lower()
                in {n.strip().lower() for n in re.split(r"[/,&]", _item["assigned_user"] or "") if n.strip()}
            ) or (_item["created_by"] is not None and _item["created_by"] == user.get("id"))
            if not is_own_task:
                raise HTTPException(status_code=403, detail="You do not have permission to edit this task")
            if not present_fields <= employee_output_fields:
                raise HTTPException(status_code=403, detail="You do not have permission to edit this task")

    if req.style is not None:
        _enforce_task_permission(user, "pipeline.task_sheet.style.edit")
    if req.priority is not None:
        _enforce_task_permission(user, "pipeline.task_sheet.priority.edit")

    fields: list[str] = []
    values: list = []

    if req.priority is not None:
        # "" is a priority someone cleared on purpose; NULL stays "never set".
        if req.priority != "" and req.priority not in VALID_PRIORITIES:
            raise HTTPException(status_code=400, detail=f"Invalid priority: {req.priority}")
        fields.append("priority = ?")
        values.append(req.priority)

    if req.progress is not None:
        fields.append("progress = ?")
        values.append(max(0, min(100, int(req.progress))))  # clamp 0-100

    if req.status is not None:
        if req.status not in VALID_MANUAL_STATUSES and not (
            _is_pending_completion_status(req.status) or _is_rejected_completion_status(req.status)
        ):
            raise HTTPException(status_code=400, detail=f"Invalid status: {req.status}")
        fields.append("manual_status = ?")
        values.append(req.status)

    if req.label is not None:
        name = req.label.strip()
        if name:  # never blank out the name
            fields.append("image_label = ?")
            values.append(name)

    if req.subtasks is not None:
        # Validated as JSON before it is stored: a malformed blob would break
        # every later read of this item, and the reader has no way to recover it.
        import json as _json

        try:
            parsed = _json.loads(req.subtasks)
        except ValueError:
            raise HTTPException(status_code=400, detail="subtasks must be valid JSON")
        if not isinstance(parsed, list):
            raise HTTPException(status_code=400, detail="subtasks must be a JSON array")
        fields.append("subtasks = ?")
        values.append(_json.dumps(parsed))

    if req.start_date is not None:
        fields.append("start_date = ?")
        values.append(_norm_date(req.start_date))

    if req.end_date is not None:
        fields.append("end_date = ?")
        values.append(_norm_date(req.end_date))

    if req.due_date is not None:
        fields.append("due_date = ?")
        values.append(_norm_date(req.due_date))

    if req.note is not None:
        fields.append("note = ?")
        values.append(req.note)

    if req.assigned_user is not None:
        owner = req.assigned_user.strip()
        fields.append("assigned_user = ?")
        values.append(owner or None)  # empty string clears the owner

    if req.varinder_note is not None:
        fields.append("varinder_note = ?")
        values.append(req.varinder_note)

    if req.prompt is not None:
        fields.append("prompt = ?")
        values.append(req.prompt)

    if req.model_image_url is not None:
        fields.append("model_image_url = ?")
        values.append(req.model_image_url)

    if req.dress_image_url is not None:
        fields.append("dress_image_url = ?")
        values.append(req.dress_image_url)

    if req.background_image_url is not None:
        fields.append("background_image_url = ?")
        values.append(req.background_image_url)

    if req.raw_image_url is not None:
        fields.append("raw_image_url = ?")
        values.append(req.raw_image_url)

    if req.final_image_url is not None:
        fields.append("final_image_url = ?")
        values.append(req.final_image_url)

    # Both video columns are editable: the team needs to drop the 4-sec cut in
    # as soon as it exists, not only the final one.
    # Stored exactly as pasted - a video must keep its real link. Running it
    # through the image converter would turn a Drive file into a still
    # thumbnail. Display-time normalisation lives in normalizeImageUrl().
    if req.video_url is not None:
        fields.append("video_url = ?")
        values.append(req.video_url)

    if req.final_video_url is not None:
        fields.append("final_video_url = ?")
        values.append(req.final_video_url)

    if req.content_type is not None:
        fields.append("content_type = ?")
        values.append(req.content_type)

    # Plain text columns with no validation between them - one loop instead of
    # eight identical blocks.
    for col_name in ("scene", "lighting", "quality", "time_of_day", "camera", "style", "movement", "model_pose"):
        val = getattr(req, col_name)
        if val is not None:
            fields.append(f"{col_name} = ?")
            values.append(val)

    if req.project_id is not None:
        fields.append("project_id = ?")
        values.append(req.project_id)

    if req.phase_id is not None:
        fields.append("phase_id = ?")
        values.append(req.phase_id)

    if req.task_assets is not None:
        fields.append("task_assets = ?")
        values.append(req.task_assets)

    if req.task_approvals is not None:
        fields.append("task_approvals = ?")
        values.append(req.task_approvals)

    if req.source_asset_urls is not None:
        fields.append("source_asset_urls = ?")
        values.append(req.source_asset_urls)

    if req.board_list is not None:
        fields.append("board_list = ?")
        values.append(req.board_list.strip() if req.board_list else None)

    if not fields:
        raise HTTPException(status_code=400, detail="No fields to update")

    with get_db() as conn:
        item = conn.execute("SELECT * FROM designer_pipeline_items WHERE id = ?", (item_id,)).fetchone()
        if not item:
            raise HTTPException(status_code=404, detail="Item not found")

        old_status = item["manual_status"]
        if req.status is not None:
            if _is_pending_completion_status(req.status):
                if user.get("role") not in {authz.ADMIN, authz.MANAGER, authz.EMPLOYEE} and not is_task_mcp(user):
                    raise HTTPException(status_code=403, detail="Insufficient permission to request completion approval")
            elif _is_rejected_completion_status(req.status):
                if not _is_pending_completion_status(old_status or ""):
                    raise HTTPException(status_code=400, detail="Cannot reject completion unless item is in review")
                if user.get("role") not in {authz.ADMIN, authz.MANAGER} and not is_task_mcp(user):
                    raise HTTPException(status_code=403, detail="Only managers can reject completion requests")
            elif req.status == "Done" and _is_pending_completion_status(old_status or ""):
                if user.get("role") not in {authz.ADMIN, authz.MANAGER} and not is_task_mcp(user):
                    raise HTTPException(status_code=403, detail="Only managers can approve completion requests")
            elif _is_pending_completion_status(old_status or "") and req.status != "Done":
                # Resolving a pending completion request. Managers/admins may
                # reject it back to a working status; the requesting employee
                # may withdraw it back to "Working on it" (which also lets the
                # progress slider keep saving while a request is in review).
                if req.status == "Working on it":
                    if user.get("role") not in {authz.ADMIN, authz.MANAGER, authz.EMPLOYEE} and not is_task_mcp(user):
                        raise HTTPException(status_code=403, detail="Insufficient permission to resolve completion request")
                elif user.get("role") not in {authz.ADMIN, authz.MANAGER} and not is_task_mcp(user):
                    raise HTTPException(status_code=403, detail="Only managers can resolve completion requests")
            else:
                _enforce_task_permission(user, "pipeline.task_sheet.status.edit")

        old_style = item["style"]
        old_priority = item["priority"]

        fields.append("updated_at = CURRENT_TIMESTAMP")
        conn.execute(
            f"UPDATE designer_pipeline_items SET {', '.join(fields)} WHERE id = ?",
            (*values, item_id),
        )
        updated_item = conn.execute("SELECT * FROM designer_pipeline_items WHERE id = ?", (item_id,)).fetchone()
        
        # Sync with work_orders table if linked
        label = updated_item["image_label"]
        current_owner = updated_item["assigned_user"]
        current_status = updated_item["manual_status"] or "Not Started"

        STATUS_TO_WO = {
            "Not Started": "open",
            "Working on it": "in_progress",
            "Stuck": "on_hold",
            "Done": "completed"
        }

        if req.assigned_user is not None and not current_owner:
            conn.execute(
                "DELETE FROM work_orders WHERE title = ? OR description LIKE ?",
                (f"Designer Task: {label}", f"%File: {label}%")
            )
        elif label:
            wo_updates = []
            wo_params = []

            if req.status is not None:
                wo_stat = STATUS_TO_WO.get(req.status, "open")
                wo_updates.append("status = ?")
                wo_params.append(wo_stat)

            if req.priority:
                p_lower = req.priority.lower()
                wo_prio = "urgent" if p_lower in ("urgent", "critical") else ("normal" if p_lower in ("medium", "normal") else p_lower)
                wo_updates.append("priority = ?")
                wo_params.append(wo_prio)

            if wo_updates:
                wo_updates.append("updated_at = CURRENT_TIMESTAMP")
                conn.execute(
                    f"UPDATE work_orders SET {', '.join(wo_updates)} WHERE title = ? OR description LIKE ?",
                    (*wo_params, f"Designer Task: {label}", f"%File: {label}%")
                )

        # Audit the protected status/style mutations in the same transaction so
        # a failed audit write rolls the mutation back (fail-closed, per the
        # project's centralized audit architecture).
        if req.status is not None and req.status != old_status:
            record_audit(
                user=user, action="pipeline.task_sheet.status.edit",
                resource_type="designer_pipeline_item", resource_id=item_id,
                old_value=old_status, new_value=req.status, conn=conn,
                reason="Task Sheet status changed",
            )
        if req.priority is not None and req.priority != old_priority:
            record_audit(
                user=user, action="pipeline.task_sheet.priority.edit",
                resource_type="designer_pipeline_item", resource_id=item_id,
                old_value=old_priority, new_value=req.priority, conn=conn,
                reason="Task Sheet priority changed",
            )
        if req.style is not None and req.style != old_style:
            record_audit(
                user=user, action="pipeline.task_sheet.style.edit",
                resource_type="designer_pipeline_item", resource_id=item_id,
                old_value=old_style, new_value=req.style, conn=conn,
                reason="Task Sheet style changed",
            )

        return dict(updated_item)


@router.post("/sync-sheet")
def sync_sheet(connectionKey: str, user: dict = Depends(require_section(["drive", "task_tracker", "task_management"], need_edit=True))):
    if not connectionKey:
        raise HTTPException(status_code=400, detail="connectionKey is required")
        
    user_id = int(user.get("id", 0))
    
    with get_db() as conn:
        # Ensure default stages exist
        stages = conn.execute(
            "SELECT * FROM designer_pipeline_stages WHERE connection_key = ? ORDER BY stage_order ASC",
            (connectionKey,)
        ).fetchall()
        
        if not stages:
            for s in DEFAULT_STAGES:
                conn.execute(
                    "INSERT INTO designer_pipeline_stages (connection_key, name, stage_order, stage_type) VALUES (?, ?, ?, ?)",
                    (connectionKey, s["name"], s["stage_order"], s["stage_type"])
                )
            stages = conn.execute(
                "SELECT * FROM designer_pipeline_stages WHERE connection_key = ? ORDER BY stage_order ASC",
                (connectionKey,)
            ).fetchall()
            
        first_stage = stages[0]
        synced_count = 0

        # ------------------------------------------------------------------
        # Source of truth: the "Prompt system" tab ONLY. Nothing else feeds
        # this board - no designer_images fallback - so every row here maps
        # 1:1 to a sheet row and carries a real Task ID.
        # ------------------------------------------------------------------
        sheet_id = settings.TASK_TRACKER_SHEET_ID
        gid = settings.TASK_TRACKER_SHEET_GID
        csv_url = f"https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=csv&gid={gid}"

        try:
            res = requests.get(csv_url, timeout=20)
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"Could not reach the Prompt system sheet: {exc}")

        # A private sheet answers 200 with an HTML sign-in page. Without this
        # check that HTML gets parsed as CSV and becomes junk rows.
        ctype = (res.headers.get("content-type") or "").lower()
        if res.status_code != 200 or "text/csv" not in ctype:
            raise HTTPException(
                status_code=502,
                detail=(
                    f"Prompt system sheet did not return CSV (status {res.status_code}, "
                    f"type '{ctype or 'unknown'}'). Check the sheet is shared as "
                    f"'Anyone with the link can view'."
                ),
            )

        rows = list(csv.reader(io.StringIO(res.text)))
        if len(rows) < 2:
            raise HTTPException(status_code=502, detail="Prompt system sheet returned no data rows.")

        # --- Map columns by HEADER NAME, not position ---------------------
        # The tab has 30 columns and repeats "Re-Work Status" / "Assigned" /
        # "Date" once per stage, so we keep every position for a name and pick
        # the Nth occurrence. Index-based parsing silently corrupts the whole
        # board the moment somebody inserts a column.
        positions: dict[str, list[int]] = {}
        for i, raw_name in enumerate(rows[0]):
            positions.setdefault(" ".join(raw_name.split()).lower(), []).append(i)

        def col(name: str, occurrence: int = 0) -> Optional[int]:
            got = positions.get(name.lower(), [])
            return got[occurrence] if len(got) > occurrence else None

        IDX = {
            "task_id": col("Task ID"),
            "content_type": col("Content Type"),
            "model": col("Model"),
            "dress": col("Dress"),
            "background": col("Background"),
            "scene": col("Scene"),
            "lighting": col("Lighting"),
            "quality": col("Quality"),
            "time_of_day": col("Time of day"),
            "camera": col("Camera Angle"),
            "style": col("Style"),
            "movement": col("Movement"),
            "model_pose": col("Model Pose & interaction"),
            "raw": col("High res pic"),
            "pic_status": col("Re-Work Status", 0),
            "pic_assignee": col("Assigned", 0),
            "video": col("4 sec video"),
            "video_status": col("Re-Work Status", 1),
            "video_assignee": col("Assigned", 1),
            "final_video": col("Final 8-10 sec video"),
            "prompt": col("Prompt"),
            "note": col("Note"),
            "varinder_note": col("Varinder Note"),
        }
        if IDX["task_id"] is None:
            raise HTTPException(
                status_code=502,
                detail="Prompt system sheet is missing a 'Task ID' column - is the gid still correct?",
            )

        def cell(row: list, key: str) -> str:
            i = IDX.get(key)
            if i is None or i >= len(row):
                return ""
            return row[i].strip()

        def approved(value: str) -> bool:
            return "approve" in value.lower()

        def is_url(value: str) -> bool:
            return value.startswith("http://") or value.startswith("https://")

        # One query for every existing row instead of a SELECT per sheet row.
        # 170 rows x round-trip was making a "sync" take over half a minute.
        existing_rows = conn.execute(
            "SELECT id, sheet_row_id, sheet_task_id, style FROM designer_pipeline_items WHERE connection_key = ?",
            (connectionKey,),
        ).fetchall()
        existing_by_row = {row["sheet_row_id"]: row["id"] for row in existing_rows if row["sheet_row_id"] is not None}
        existing_styles = {row["id"]: row["style"] or "" for row in existing_rows}
        pending_by_task_id: dict[str, list[int]] = {}
        for row in existing_rows:
            if row["sheet_row_id"] is None and row["sheet_task_id"]:
                pending_by_task_id.setdefault(row["sheet_task_id"], []).append(row["id"])

        updated_count = 0
        for idx, r in enumerate(rows[1:], start=2):
            if not r:
                continue
            task_id = cell(r, "task_id")
            if not task_id:
                continue  # skip spacer / blank rows rather than inventing "Row N"

            # Share links are rewritten to direct-image URLs so the thumbnails
            # actually render; codes and folder links pass through unchanged.
            model_ref = _direct_image_url(cell(r, "model"))
            dress_ref = _direct_image_url(cell(r, "dress"))
            bg_ref = _direct_image_url(cell(r, "background"))
            raw_ref = _direct_image_url(cell(r, "raw"))
            video_ref = _direct_image_url(cell(r, "video"))
            final_video_ref = _direct_image_url(cell(r, "final_video"))
            pic_status = cell(r, "pic_status")
            pic_assignee = cell(r, "pic_assignee")
            video_status = cell(r, "video_status")
            video_assignee = cell(r, "video_assignee")

            # Thumbnail: first value that is actually a link. Most rows use
            # asset codes ("M-ED-19", "BG-ST-30") which are not fetchable, so
            # they stay as reference text in their own columns.
            img_url = next((v for v in (raw_ref, dress_ref, model_ref, bg_ref) if is_url(v)), "")

            # Progress derived from the five real stages, never invented.
            done_flags = [
                bool(bg_ref or model_ref or dress_ref),  # 1 inputs / background ready
                bool(raw_ref),                           # 2 photo editing output exists
                approved(pic_status),                    # 3 manager 1 approved
                bool(video_ref),                         # 4 video generated
                approved(video_status) or bool(final_video_ref),  # 5 manager 2 approved
            ]
            done_count = sum(1 for f in done_flags if f)
            derived_progress = round(done_count / len(done_flags) * 100)
            current_stage = next((i + 1 for i, f in enumerate(done_flags) if not f), len(done_flags))

            blocked = "reject" in f"{pic_status} {video_status}".lower() or "re-work" in f"{pic_status} {video_status}".lower()
            if done_count == len(done_flags):
                derived_status = "Done"
            elif blocked:
                derived_status = "Stuck"
            elif done_count == 0:
                derived_status = "Not Started"
            else:
                derived_status = "Working on it"

            owner = pic_assignee or video_assignee or None

            # Identity is the SHEET ROW, not the Task ID. 26 Task IDs repeat in
            # this tab (170 rows / 137 unique ids) - they are separate shots of
            # the same task with their own model/dress/background and their own
            # approval state. Keying on task_id collapsed 33 of them into one
            # card, last-write-wins, silently losing the others.
            existing_id = existing_by_row.get(idx)
            pending = pending_by_task_id.get(task_id, [])
            if not existing_id and len(pending) == 1:
                existing_id = pending.pop()
            style = cell(r, "style")
            previous_style = existing_styles.get(existing_id, "")
            if not style and previous_style.startswith(("Ads: ", "Custom Page: ")):
                style = previous_style

            # Columns the SHEET owns - always refreshed so a status change in
            # the sheet reaches the board. progress / manual_status stay under
            # the user's control once they have touched the slider.
            sheet_owned = (
                img_url, model_ref, dress_ref, bg_ref, raw_ref, video_ref, final_video_ref,
                cell(r, "content_type"), cell(r, "scene"), cell(r, "lighting"), cell(r, "quality"),
                cell(r, "time_of_day"), cell(r, "camera"), style,
                cell(r, "movement"), cell(r, "model_pose"),
                cell(r, "prompt"), cell(r, "note"), cell(r, "varinder_note"),
                owner, idx,
            )

            if not existing_id:
                cur = conn.execute(
                    """
                    INSERT INTO designer_pipeline_items
                    (connection_key, image_label, status, created_by, current_stage_order,
                     manual_status, progress,
                     image_url, model_image_url, dress_image_url, background_image_url,
                     raw_image_url, video_url, final_video_url,
                     content_type, scene, lighting, quality,
                     time_of_day, camera, style, movement, model_pose,
                     prompt, note, varinder_note,
                     assigned_user, sheet_row_id)
                    VALUES (?, ?, 'in_progress', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (connectionKey, task_id, user_id, current_stage, derived_status, derived_progress, *sheet_owned),
                )
                conn.execute(
                    """
                    INSERT INTO designer_pipeline_stage_log
                    (pipeline_item_id, stage_order, stage_name, action, acted_by)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (cur.lastrowid, 1, first_stage["name"], "started", user_id),
                )
                synced_count += 1
            else:
                conn.execute(
                    """
                    UPDATE designer_pipeline_items SET
                        image_url = ?, model_image_url = ?, dress_image_url = ?, background_image_url = ?,
                        raw_image_url = ?, video_url = ?, final_video_url = ?,
                        content_type = ?, scene = ?, lighting = ?, quality = ?,
                        time_of_day = ?, camera = ?, style = ?, movement = ?, model_pose = ?,
                        prompt = ?, note = ?, varinder_note = ?,
                        assigned_user = ?, sheet_row_id = ?,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE id = ?
                    """,
                    (*sheet_owned, existing_id),
                )
                updated_count += 1

        total_items = conn.execute(
            "SELECT COUNT(*) FROM designer_pipeline_items WHERE connection_key = ?",
            (connectionKey,)
        ).fetchone()[0]

        return {
            "ok": True,
            "synced_new_count": synced_count,
            "updated_count": updated_count,
            "total_pipeline_items": total_items,
            "source": f"Prompt system (gid {gid})",
        }


@router.delete("/items/{item_id}")
def delete_item(item_id: int, user: dict = Depends(require_section(["drive", "task_tracker", "task_management"], need_edit=True))):
    with get_db() as conn:
        item = conn.execute("SELECT * FROM designer_pipeline_items WHERE id = ?", (item_id,)).fetchone()
        if not item:
            raise HTTPException(status_code=404, detail="Pipeline item not found")
            
        conn.execute("DELETE FROM designer_pipeline_stage_log WHERE pipeline_item_id = ?", (item_id,))
        conn.execute("DELETE FROM designer_pipeline_items WHERE id = ?", (item_id,))
        return {"ok": True, "deleted_id": item_id}





