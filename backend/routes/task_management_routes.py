"""
Task Management API (app.db).

Lists (board columns) persist in task_management_lists. The tasks themselves
are the existing designer_pipeline_items rows: this module adds the fast read
path the Task Management page needs and thin write wrappers that call the
pipeline's own update/delete functions, so every permission rule, the
completion-approval flow, the work-order sync and the audit log stay in one
place. Two side tables hold only what those rows have no column for: task tags
and checklist (task_management_item_meta) and comments plus change events
(task_management_activity).
"""
import base64
import binascii
import hashlib
import copy
import json
import logging
import uuid
import re
import threading
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from typing import Any, List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field

import authz
from auth import settings_user_names, require_section, is_task_mcp, TASK_MCP_USER_ID, TASK_MCP_NAME
from database import atomic_db, get_db, get_user_db
from routes import designer_pipeline as pipeline
from services import work_item_ops as ops_lib
from services import task_management_bots as bot_tracking

router = APIRouter(prefix="/api/task-management", tags=["task-management"])

# The same sections the pipeline endpoints accept, so a user sees exactly the
# tasks here that they can already open in Task Sheet.
SECTIONS = ["drive", "task_tracker", "task_management"]
LEGACY_BOARD_KEY = "default_connection"

DEFAULT_BOARD_LISTS = [
    {"id": "list-1", "title": "TODO", "position": 0, "color": "#6366f1"},
    {"id": "list-2", "title": "TODAY", "position": 1, "color": "#3b82f6"},
    {"id": "list-3", "title": "IN PROGRESS", "position": 2, "color": "#8b5cf6"},
    {"id": "list-4", "title": "DONE", "position": 3, "color": "#10b981"},
]

NOTE_EVENT = "edited the notes"
LIGHTS_EVENT = "updated the traffic lights"
NOTE_EVENT_WINDOW = timedelta(minutes=10)


def _ensure_lists_schema(conn):
    conn.execute("""
        CREATE TABLE IF NOT EXISTS task_management_lists (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            position INTEGER NOT NULL DEFAULT 0,
            color TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    # Seed default columns if table is empty
    count = conn.execute("SELECT COUNT(*) FROM task_management_lists").fetchone()[0]
    if count == 0:
        for item in DEFAULT_BOARD_LISTS:
            conn.execute(
                "INSERT INTO task_management_lists (id, title, position, color) VALUES (?, ?, ?, ?)",
                (item["id"], item["title"], item["position"], item.get("color")),
            )


# Spaces are teams (SEO, AI Team…) holding their own lists, like ClickUp's Spaces. They live
# only in app.db: the Google Sheet keeps its board_list column exactly as before. A list with
# no space (the original TODO / TODAY / IN PROGRESS / DONE buckets) shows under All tasks only.
AUTO_SPACE_ID = "space-team"  # an early build created this on its own; it is removed again
# The status columns a team may rename (labels only; the real statuses never change).
STATUS_COLUMN_KEYS = ("Open", "Working on it", "review", "Stuck", "Done")


def _ensure_spaces_schema(conn):
    conn.execute("""
        CREATE TABLE IF NOT EXISTS task_management_spaces (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            color TEXT,
            position INTEGER NOT NULL DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    if not any(r[1] == "space_id" for r in conn.execute("PRAGMA table_info(task_management_lists)")):
        conn.execute("ALTER TABLE task_management_lists ADD COLUMN space_id TEXT")
    # Spaces are only ever made by people: drop the one an early build created by itself.
    conn.execute("DELETE FROM task_management_spaces WHERE id = ? AND title = 'Team space'", (AUTO_SPACE_ID,))
    # Folders group lists inside a space (ClickUp: Space › Folder › List).
    conn.execute("""
        CREATE TABLE IF NOT EXISTS task_management_folders (
            id TEXT PRIMARY KEY,
            space_id TEXT NOT NULL,
            title TEXT NOT NULL,
            position INTEGER NOT NULL DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    # A group is a section of a view (Add group); a board also has its place in the left panel.
    if not any(r[1] == "icon" for r in conn.execute("PRAGMA table_info(task_management_lists)")):
        conn.execute("ALTER TABLE task_management_lists ADD COLUMN icon TEXT")
    # Apart from "color", which older code filled with defaults and no screen reads.
    if not any(r[1] == "icon_color" for r in conn.execute("PRAGMA table_info(task_management_lists)")):
        conn.execute("ALTER TABLE task_management_lists ADD COLUMN icon_color TEXT")
    if not any(r[1] == "is_group" for r in conn.execute("PRAGMA table_info(task_management_lists)")):
        conn.execute("ALTER TABLE task_management_lists ADD COLUMN is_group INTEGER NOT NULL DEFAULT 0")
    if not any(r[1] == "folder_id" for r in conn.execute("PRAGMA table_info(task_management_lists)")):
        conn.execute("ALTER TABLE task_management_lists ADD COLUMN folder_id TEXT")
    conn.execute("DELETE FROM task_management_folders WHERE space_id NOT IN (SELECT id FROM task_management_spaces)")
    # A list keeps its folder only while that folder exists and sits in the list's own space.
    conn.execute("""UPDATE task_management_lists SET folder_id = NULL WHERE folder_id IS NOT NULL AND folder_id NOT IN (
                        SELECT f.id FROM task_management_folders f WHERE f.space_id = task_management_lists.space_id)""")
    # A list whose space is gone goes back to "no space" (All tasks), never into another team.
    conn.execute("UPDATE task_management_lists SET space_id = NULL WHERE space_id IS NOT NULL AND space_id NOT IN (SELECT id FROM task_management_spaces)")
    # Column names belong to one board: scope is a list id, a space id or "all".
    # "all" is what a board shows until it gets its own name.
    columns = [r[1] for r in conn.execute("PRAGMA table_info(task_management_status_labels)")]
    if columns and "scope" not in columns:
        conn.execute("ALTER TABLE task_management_status_labels RENAME TO task_management_status_labels_old")
    conn.execute("""
        CREATE TABLE IF NOT EXISTS task_management_status_labels (
            scope      TEXT NOT NULL DEFAULT 'all',
            status     TEXT NOT NULL,
            label      TEXT NOT NULL,
            updated_by TEXT,
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (scope, status)
        )
    """)
    if columns and "scope" not in columns:
        conn.execute("""INSERT INTO task_management_status_labels (scope, status, label, updated_by, updated_at)
                        SELECT 'all', status, label, updated_by, updated_at FROM task_management_status_labels_old""")
        conn.execute("DROP TABLE task_management_status_labels_old")


def _board_key(conn) -> str:
    """The one board everybody shares. It must not depend on which Drive
    connections a person may open: people without Drive access would otherwise
    work on a separate copy nobody else sees."""
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'drive_connections'").fetchone():
        return LEGACY_BOARD_KEY
    row = conn.execute("SELECT connection_key FROM drive_connections WHERE is_active = 1 ORDER BY label ASC LIMIT 1").fetchone()
    return row["connection_key"] if row else LEGACY_BOARD_KEY


def _rescue_stranded_tasks(conn) -> None:
    """Tasks made on the fallback board move to the shared one. Its oldest rows
    are one sheet import, whose tasks the shared board already has, so they stay."""
    key = _board_key(conn)
    if key != LEGACY_BOARD_KEY:
        conn.execute(
            """UPDATE designer_pipeline_items SET connection_key = ?
               WHERE connection_key = ? AND created_at > (
                   SELECT MIN(created_at) FROM designer_pipeline_items WHERE connection_key = ?)""",
            (key, LEGACY_BOARD_KEY, LEGACY_BOARD_KEY),
        )


def _folders_out(conn) -> list[dict]:
    return [{"id": r["id"], "space_id": r["space_id"], "title": r["title"], "position": r["position"]}
            for r in conn.execute("SELECT id, space_id, title, position FROM task_management_folders ORDER BY position, created_at")]


def _spaces_out(conn) -> list[dict]:
    return [{"id": r["id"], "title": r["title"], "color": r["color"] or "#7B68EE", "position": r["position"]}
            for r in conn.execute("SELECT id, title, color, position FROM task_management_spaces ORDER BY position, created_at")]


_schema_lock = threading.Lock()
_schema_ready = False


def _ensure_schema() -> None:
    """Create the lists and side tables once per process, not on every request."""
    global _schema_ready
    if _schema_ready:
        return
    with _schema_lock:
        if _schema_ready:
            return
        with get_db(write=True) as conn:
            _ensure_lists_schema(conn)
            _ensure_spaces_schema(conn)
            _rescue_stranded_tasks(conn)
            conn.execute("""
                CREATE TABLE IF NOT EXISTS task_management_item_meta (
                    item_id    INTEGER PRIMARY KEY,
                    tags       TEXT NOT NULL DEFAULT '[]',
                    checklist  TEXT NOT NULL DEFAULT '[]',
                    updated_by TEXT,
                    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
                )
            """)
            if not any(r[1] == "position" for r in conn.execute("PRAGMA table_info(task_management_item_meta)")):
                conn.execute("ALTER TABLE task_management_item_meta ADD COLUMN position REAL")
            meta_cols = {r[1] for r in conn.execute("PRAGMA table_info(task_management_item_meta)")}
            # traffic_lights / notes: JSON lists from the pop-up's Overview; note_title names the main note.
            for col in ("status_id", "priority_id", "next_action", "traffic_lights", "note_title", "notes"):
                if col not in meta_cols:
                    conn.execute(f"ALTER TABLE task_management_item_meta ADD COLUMN {col} TEXT")
            # A board's own priorities, like its own statuses: names, colours and icons over the four real levels.
            conn.execute("""
                CREATE TABLE IF NOT EXISTS task_management_board_priorities (
                    list_id    TEXT PRIMARY KEY,
                    priorities TEXT NOT NULL,
                    updated_by TEXT,
                    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
                )
            """)
            # What a person did on a task, on a given day (Report tab).
            conn.execute("""
                CREATE TABLE IF NOT EXISTS task_management_work_reports (
                    id          INTEGER PRIMARY KEY AUTOINCREMENT,
                    item_id     INTEGER NOT NULL,
                    report_date TEXT NOT NULL,
                    work_done   TEXT NOT NULL,
                    quantity    INTEGER,
                    proof_url   TEXT,
                    blockers    TEXT,
                    actor_id    INTEGER,
                    actor_name  TEXT NOT NULL,
                    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
                )
            """)
            conn.execute("CREATE INDEX IF NOT EXISTS idx_tm_work_reports_item ON task_management_work_reports(item_id, report_date DESC, id DESC)")
            conn.execute("""
                CREATE TABLE IF NOT EXISTS task_management_board_statuses (
                    list_id    TEXT PRIMARY KEY,
                    statuses   TEXT NOT NULL,
                    updated_by TEXT,
                    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
                )
            """)
            conn.execute("""
                CREATE TABLE IF NOT EXISTS task_management_activity (
                    id         INTEGER PRIMARY KEY AUTOINCREMENT,
                    item_id    INTEGER NOT NULL,
                    step_id    TEXT NOT NULL DEFAULT '',
                    kind       TEXT NOT NULL CHECK (kind IN ('comment', 'event')),
                    body       TEXT NOT NULL,
                    actor_id   INTEGER,
                    actor_name TEXT NOT NULL,
                    created_at TEXT NOT NULL DEFAULT (datetime('now')),
                    edited_at  TEXT,
                    deleted_at TEXT
                )
            """)
            conn.execute("CREATE INDEX IF NOT EXISTS idx_tm_activity_item ON task_management_activity(item_id, id)")
            from services.task_management_bots import ensure_schema
            ensure_schema(conn)
        _schema_ready = True


# ponytail: process-local locks; production runs a single uvicorn process. With
# several workers, move step/file edits into one IMMEDIATE transaction instead.
_item_locks: dict[int, threading.Lock] = {}
_item_locks_guard = threading.Lock()


@contextmanager
def _item_lock(item_id: int):
    """Serialise read-modify-write of one task's JSON lists, so two people
    editing different steps of the same task both keep their change."""
    with _item_locks_guard:
        lock = _item_locks.setdefault(item_id, threading.Lock())
    with lock:
        yield


# ---------------------------------------------------------------- helpers
def _json(raw: Any, default: Any) -> Any:
    if raw in (None, ""):
        return default
    try:
        value = json.loads(raw)
    except (TypeError, ValueError):
        return default
    return value if isinstance(value, type(default)) else default


def _iso(value: Any) -> Optional[str]:
    """SQLite keeps three timestamp shapes here (datetime('now'),
    CURRENT_TIMESTAMP, Python isoformat); the API always answers in UTC ISO."""
    if not value:
        return None
    text = str(value).strip().replace(" ", "T")
    return text[:19] + "Z"


def _sort_key(value: Any) -> str:
    text = str(value or "").strip().replace(" ", "T").rstrip("Z")
    return text if "." in text else f"{text}.000000"


def _who(user: dict) -> str:
    return (user.get("name") or user.get("username") or (user.get("email") or "").split("@")[0] or f"User {user.get('id')}").strip()


def _is_employee(user: dict) -> bool:
    return user.get("role") == authz.EMPLOYEE


def _can_edit(user: dict) -> bool:
    return pipeline._can_edit_sections(user, tuple(SECTIONS))


def _me(user: dict) -> dict:
    can_edit = _can_edit(user)
    return {
        "id": user.get("id"),
        "name": _who(user),
        "role": user.get("role"),
        "can_edit": can_edit,
        "can_create": can_edit and pipeline.task_permission_allowed(user, "pipeline.task_sheet.create"),
        "can_status": pipeline.task_permission_allowed(user, "pipeline.task_sheet.status.edit"),
        "can_priority": pipeline.task_permission_allowed(user, "pipeline.task_sheet.priority.edit"),
        "can_style": pipeline.task_permission_allowed(user, "pipeline.task_sheet.style.edit"),
        "can_review": is_task_mcp(user) or user.get("role") in (authz.ADMIN, authz.MANAGER),
    }


def _user_names(ids) -> dict[int, str]:
    wanted = sorted({int(i) for i in ids if isinstance(i, int) or (isinstance(i, str) and i.isdigit())})
    names = {TASK_MCP_USER_ID: TASK_MCP_NAME} if TASK_MCP_USER_ID in wanted else {}
    wanted = [user_id for user_id in wanted if user_id != TASK_MCP_USER_ID]
    if not wanted:
        return names
    marks = ",".join("?" for _ in wanted)
    with get_user_db() as conn:
        rows = conn.execute(f"SELECT id, name, username, email FROM users_data WHERE id IN ({marks})", wanted).fetchall()
    return {**names, **{
        int(r["id"]): (r["name"] or r["username"] or (r["email"] or "").split("@")[0] or f"User {r['id']}").strip()
        for r in rows
    }}


def _etag_response(request: Request, payload: dict) -> Response:
    """The page refreshes this every 20 s; an unchanged board answers 304 with
    no body, and the browser hands the cached copy back to the page."""
    body = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    etag = f'"{hashlib.sha1(body).hexdigest()}"'
    headers = {"ETag": etag, "Cache-Control": "private, no-cache"}
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers)
    return Response(content=body, media_type="application/json", headers=headers)


# ---------------------------------------------------------------- task rows
_LIGHT_COLUMNS = (
    "id", "image_label", "board_list", "manual_status", "status", "priority", "assigned_user",
    "start_date", "end_date", "due_date", "style", "content_type", "note", "progress",
    "subtasks", "created_at", "updated_at",
)

# One query for the whole board. The stage-log lookup only runs for rows with
# no manual status (the pipeline derives "Stuck" from a rejected current stage,
# exactly as the Task Sheet status pill does); task_assets, prompts and the
# other heavy columns are never read here.
_ROW_SQL = f"""
    SELECT {", ".join("p." + c for c in _LIGHT_COLUMNS)},
           CASE WHEN COALESCE(p.manual_status, '') = '' THEN (
               SELECT l.action FROM designer_pipeline_stage_log l
               WHERE l.pipeline_item_id = p.id AND l.stage_order = p.current_stage_order
               ORDER BY l.id DESC LIMIT 1) END AS stage_action,
           m.tags AS meta_tags, m.checklist AS meta_checklist,
           -- Board order: a card someone dragged keeps its place; the rest stay newest first.
           COALESCE(m.position, -p.id) AS sort_key, m.status_id AS status_id, m.priority_id AS priority_id, m.next_action AS next_action,
           m.traffic_lights AS traffic_lights, m.note_title AS note_title, m.notes AS notes,
           p.created_by AS created_by,
           m.bot_id AS bot_id, b.name AS bot_name,
           r.id AS run_id, r.state AS run_state, r.progress AS run_progress,
           r.started_at AS run_started_at, r.finished_at AS run_finished_at,
           r.updated_at AS run_updated_at, r.message AS run_message,
           {{source}} AS source
    FROM designer_pipeline_items p
    LEFT JOIN task_management_item_meta m ON m.item_id = p.id
    LEFT JOIN task_management_bots b ON b.id = m.bot_id
    LEFT JOIN task_management_runs r ON r.rowid = (
        SELECT rowid FROM task_management_runs WHERE task_id = p.id ORDER BY started_at DESC, rowid DESC LIMIT 1)
"""
# Where the work came from, for the "Show work from" filter. source_module is
# added by the work-orders module, so older databases may not have it yet.
_SOURCE_SQL = """CASE WHEN LOWER(COALESCE(p.source_module, '')) LIKE 'sop%' THEN 'sop'
                WHEN LOWER(COALESCE(p.source_module, '')) LIKE 'agent%' THEN 'agenthub'
                ELSE 'team' END"""


def _row_sql(conn) -> str:
    has_source = any(r[1] == "source_module" for r in conn.execute("PRAGMA table_info(designer_pipeline_items)"))
    return _ROW_SQL.replace("{source}", _SOURCE_SQL if has_source else "'team'")


def _step_summary(step: dict) -> dict:
    total, done = ops_lib.count_steps(step.get("subtasks") or [])
    return {
        "id": str(step.get("id")),
        "text": step.get("text"),
        "done": bool(step.get("done")),
        "status": ops_lib.step_status(step),
        "assignee": step.get("assignee"),
        "priority": step.get("priority"),
        "due_date": step.get("due_date"),
        "steps_total": total,
        "steps_done": done,
        "subtasks": [_step_summary(child) for child in step.get("subtasks") or []],
    }


def _row_out(row, employee: bool) -> dict:
    item = {column: row[column] for column in _LIGHT_COLUMNS}
    if employee:
        item = pipeline._filter_employee_task_item(item)
    steps = ops_lib.parse_steps(_json(item.pop("subtasks", None), []))
    total, done = ops_lib.count_steps(steps)
    item.update(
        steps=[_step_summary(step) for step in steps],
        steps_total=total,
        steps_done=done,
        work_counts=ops_lib.count_work(steps, ops_lib.parse_checklist(_json(row['meta_checklist'], []))),
        # Employees never received stage data from the pipeline endpoint.
        stage_rejected=(not employee) and row["stage_action"] == "rejected",
        tags=ops_lib.parse_tags(_json(row["meta_tags"], [])),
        source=row["source"],
        created_by=row["created_by"],  # user id, for My Tasks › Delegated
        sort_key=row["sort_key"],
        status_id=row["status_id"],
        priority_id=row["priority_id"],  # which of its board's own priorities; the level itself stays in priority
        next_action=row["next_action"],  # which of its board's own statuses; the status itself stays in manual_status
        traffic_lights=_json(row["traffic_lights"], []),  # Overview: up to 8 coloured labels of the task's own
        note_title=row["note_title"],  # the main note's name ("Notes" when unset); its text stays in note
        notes=_json(row["notes"], []),  # the Overview's other notes: [{id, title, body}]
        bot_id=row["bot_id"], bot_name=row["bot_name"],
        run=({"id": row["run_id"], "state": row["run_state"], "progress": row["run_progress"],
              "started_at": _iso(row["run_started_at"]), "finished_at": _iso(row["run_finished_at"]),
              "updated_at": _iso(row["run_updated_at"]), "message": row["run_message"]} if row["run_id"] else None),
        created_at=_iso(item.get("created_at")),
        updated_at=_iso(item.get("updated_at")),
    )
    return item


def _fetch_row(conn, item_id: int):
    row = conn.execute(_row_sql(conn) + " WHERE p.id = ?", (item_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Task not found")
    return row


def _assets_out(item_id: int, assets: dict) -> dict:
    """Legacy uploads were stored as base64 data: URLs inside the row; send a
    link to the content endpoint instead so the pop-up stays light."""
    out: dict[str, list] = {}
    for kind in ops_lib.ASSET_KINDS:
        out[kind] = []
        for index, asset in enumerate(assets.get(kind, [])):
            asset_id = ops_lib.asset_ref(asset, kind, index)
            url = str(asset.get("url") or "")
            entry = {
                "id": asset_id,
                "name": asset.get("name") or ("Video" if kind == "videos" else "Image" if kind == "images" else "File"),
                "kind": kind,
                "isVideo": ops_lib.is_video_asset({**asset, "kind": asset.get("kind") or kind}),
                "addedAt": asset.get("addedAt"),
                "url": url,
            }
            if url.startswith("data:"):
                entry["url"] = f"/api/task-management/tasks/{item_id}/files/{asset_id}/content"
                entry["inline"] = True
            out[kind].append(entry)
    return out


def _approvals(raw: Any) -> dict:
    value = _json(raw, {})
    return {k: v for k, v in value.items() if isinstance(v, dict)}


# ---------------------------------------------------------------- activity
def _activity_out(row, user: dict) -> dict:
    mine = row["actor_id"] is not None and row["actor_id"] == user.get("id")
    return {
        "id": f"a{row['id']}",
        "kind": row["kind"],
        "body": row["body"],
        "actor": row["actor_name"],
        "step_id": row["step_id"],
        "created_at": _iso(row["created_at"]),
        "edited_at": _iso(row["edited_at"]),
        "can_edit": row["kind"] == "comment" and (mine or user.get("role") == authz.ADMIN),
        "bot_id": row["bot_id"], "run_id": row["run_id"],
        "report": _json(row["report_json"], {}) if row["report_json"] else None,
    }


def _write_events(conn, item_id: int, scope: str, lines: list[str], user: dict) -> list[dict]:
    """Insert change events. Repeated note edits by the same person within ten
    minutes refresh one event instead of filling the feed with copies."""
    written = []
    for line in lines:
        if line in (NOTE_EVENT, LIGHTS_EVENT) or line.startswith("edited notes on subtask "):
            last = conn.execute(
                """SELECT * FROM task_management_activity WHERE item_id = ? AND step_id = ? AND deleted_at IS NULL
                   ORDER BY id DESC LIMIT 1""",
                (item_id, scope),
            ).fetchone()
            if last and last["kind"] == "event" and last["body"] == line and last["actor_id"] == user.get("id"):
                now = datetime.now(timezone.utc).replace(tzinfo=None)
                age = now - datetime.fromisoformat(str(last["created_at"]).replace("T", " ").rstrip("Z"))
                if age <= NOTE_EVENT_WINDOW:
                    conn.execute("UPDATE task_management_activity SET created_at = datetime('now') WHERE id = ?", (last["id"],))
                    written.append(_activity_out(conn.execute("SELECT * FROM task_management_activity WHERE id = ?", (last["id"],)).fetchone(), user))
                    continue
        cursor = conn.execute(
            "INSERT INTO task_management_activity (item_id, step_id, kind, body, actor_id, actor_name) VALUES (?, ?, 'event', ?, ?, ?)",
            (item_id, scope, line, user.get("id"), _who(user)),
        )
        written.append(_activity_out(conn.execute("SELECT * FROM task_management_activity WHERE id = ?", (cursor.lastrowid,)).fetchone(), user))
    return written


def _status_label(value: Optional[str]) -> str:
    if not value:
        return "—"
    if value.startswith("Done (Pending Approval)"):
        return "In review"
    if value.startswith("Redo") or value.startswith("In Review Rejected"):
        return "Redo"
    return value


def _log_line(row) -> str:
    action = row["action"] or ""
    old, new = row["old_value"], row["new_value"]
    if action.endswith(".status.edit"):
        return f"changed status from {_status_label(old)} to {_status_label(new)}"
    if action.endswith(".priority.edit"):
        return f"changed priority from {old or '—'} to {new or '—'}"
    if action.endswith(".style.edit"):
        return f"changed style from {old or '—'} to {new or '—'}"
    if action.endswith(".create"):
        return "created this task"
    return action.replace("pipeline.task_sheet.", "").replace(".", " ").replace("_", " ")


def _field_events(before: dict, changes: dict) -> list[str]:
    """Readable lines for the edits audit_logs does not already record
    (status, priority and style changes are written there by the pipeline)."""
    lines: list[str] = []

    def clean(value: Any) -> Optional[str]:
        return (value or "").strip() or None

    if "label" in changes and clean(changes["label"]) and clean(changes["label"]) != clean(before.get("image_label")):
        lines.append(f"renamed the task from {ops_lib.quoted(before.get('image_label') or '')} to {ops_lib.quoted(changes['label'])}")
    if "assigned_user" in changes and clean(changes["assigned_user"]) != clean(before.get("assigned_user")):
        who = clean(changes["assigned_user"])
        lines.append(f"assigned the task to {who}" if who else "removed the assignee")
    for key, word in (("start_date", "start date"), ("end_date", "end date"), ("due_date", "due date")):
        if key in changes and clean(changes[key]) != clean(before.get(key)):
            lines.append(f"set the {word} to {changes[key]}" if clean(changes[key]) else f"cleared the {word}")
    if "board_list" in changes and clean(changes["board_list"]) != clean(before.get("board_list")):
        target = clean(changes["board_list"])
        lines.append(f"moved the task to {ops_lib.quoted(target.split(' ~~')[0])}" if target else "moved the task back to its default list")
    if "content_type" in changes and clean(changes["content_type"]) != clean(before.get("content_type")):
        lines.append(f"set content type to {clean(changes['content_type']) or '—'}")
    if "note" in changes and (changes["note"] or "") != (before.get("note") or ""):
        lines.append(NOTE_EVENT)
    return lines


# ---------------------------------------------------------------- models
class BoardListModel(BaseModel):
    id: str
    title: str
    position: Optional[int] = 0
    color: Optional[str] = None
    space_id: Optional[str] = None
    folder_id: Optional[str] = None
    is_group: Optional[bool] = None


class SpaceIn(BaseModel):
    title: str = Field(min_length=1, max_length=80)
    color: Optional[str] = Field(None, max_length=20)


class SpacePatch(BaseModel):
    title: Optional[str] = Field(None, min_length=1, max_length=80)
    color: Optional[str] = Field(None, max_length=20)


class ListLookIn(BaseModel):
    icon: Optional[str] = Field(None, max_length=40)
    color: Optional[str] = Field(None, pattern=r"^#[0-9A-Fa-f]{6}$")


class ListSpaceIn(BaseModel):
    space_id: Optional[str] = Field(None, max_length=80)  # None takes the list out of its space
    folder_id: Optional[str] = Field(None, max_length=80)  # a folder of that space, or None


class FolderIn(BaseModel):
    space_id: str = Field(min_length=1, max_length=80)
    title: str = Field(min_length=1, max_length=80)


class FolderPatch(BaseModel):
    title: str = Field(min_length=1, max_length=80)


class PositionIn(BaseModel):
    position: float = Field(ge=-1e12, le=1e12)


class BoardStatusIn(BaseModel):
    id: str = Field(min_length=1, max_length=60)
    name: str = Field(min_length=1, max_length=40)
    group: Literal["not_started", "active", "done"]
    color: str = Field(default="#87909E", max_length=20)
    base: Optional[Literal["Stuck", "review"]] = None  # what the default Blocked / In review columns meant
    icon: Optional[str] = Field(None, max_length=40)


class BoardStatusesIn(BaseModel):
    statuses: List[BoardStatusIn] = Field(max_length=30)  # empty = a board with no columns yet
    defaults: bool = False  # true = back to the default columns (statuses is ignored)


PRIORITY_BASES = ("Urgent", "High", "Medium", "Low")


class BoardPriorityIn(BaseModel):
    id: str = Field(min_length=1, max_length=60)
    name: str = Field(min_length=1, max_length=40)
    # The real level Task Sheet, sorting and work orders read; None = a priority of its own with no level.
    base: Optional[Literal["Urgent", "High", "Medium", "Low"]] = None
    color: str = Field(default="#87909E", max_length=20)
    icon: Optional[str] = Field(None, max_length=40)


class BoardPrioritiesIn(BaseModel):
    priorities: List[BoardPriorityIn] = Field(max_length=20)  # empty = back to the default four


class TaskBoardPriorityIn(BaseModel):
    priority_id: str = Field(min_length=1, max_length=60)
    priority: Literal["Urgent", "High", "Medium", "Low", ""]  # "" = a board priority with no level


class WorkReportIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    report_date: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    work_done: str = Field(min_length=1, max_length=2000)
    quantity: Optional[int] = Field(None, ge=0, le=1_000_000)
    proof_url: Optional[str] = Field(None, max_length=1000)
    blockers: Optional[str] = Field(None, max_length=1000)


class TaskBoardStatusIn(BaseModel):
    status_id: str = Field(min_length=1, max_length=60)
    status: str = Field(min_length=1, max_length=60)


class StatusLabelIn(BaseModel):
    status: str = Field(min_length=1, max_length=40)
    label: str = Field(default="", max_length=40)  # "" puts the original name back
    scope: str = Field(default="all", min_length=1, max_length=80)


class RenameListRequest(BaseModel):
    oldTitle: str
    newTitle: str


class TrafficLightIn(BaseModel):
    """One of a task's own coloured labels in the pop-up's Overview."""
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1, max_length=40)
    text: str = Field(default="", max_length=60)
    color: str = Field(pattern=r"^#[0-9A-Fa-f]{6}$")


class TaskNoteIn(BaseModel):
    """A note beside the main one (whose text stays in the task's note)."""
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1, max_length=40)
    title: str = Field(default="", max_length=60)
    body: str = Field(default="", max_length=20000)


class TaskPatchIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    label: Optional[str] = Field(None, min_length=1, max_length=300)
    status: Optional[str] = Field(None, max_length=60)
    priority: Optional[str] = Field(None, max_length=20)
    assigned_user: Optional[str] = Field(None, max_length=120)
    start_date: Optional[str] = Field(None, max_length=10)
    end_date: Optional[str] = Field(None, max_length=10)
    due_date: Optional[str] = Field(None, max_length=10)
    note: Optional[str] = Field(None, max_length=20000)
    style: Optional[str] = Field(None, max_length=200)
    content_type: Optional[str] = Field(None, max_length=120)
    board_list: Optional[str] = Field(None, max_length=80)
    project_id: Optional[str] = Field(None, max_length=120)
    progress: Optional[int] = Field(None, ge=0, le=100)
    bot_id: Optional[str] = Field(None, max_length=128)
    next_action: Optional[str] = Field(None, max_length=500)  # "" clears it
    # The Overview's own pieces, each sent whole: up to 8 traffic lights, the main note's name, up to 9 more notes.
    traffic_lights: Optional[List[TrafficLightIn]] = Field(None, max_length=8)
    note_title: Optional[str] = Field(None, max_length=60)  # "" = back to "Notes"
    notes: Optional[List[TaskNoteIn]] = Field(None, max_length=9)


class OpIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    target: Literal["steps", "checklist", "tags", "files", "approvals"]
    op: Literal["add", "update", "delete", "move", "set", "set_all"]
    path: List[str] = Field(default_factory=list, max_length=ops_lib.MAX_DEPTH)
    step_path: List[str] = Field(default_factory=list, max_length=ops_lib.MAX_DEPTH)
    id: Optional[str] = Field(None, max_length=64)
    key: Optional[str] = Field(None, max_length=40)
    index: Optional[int] = Field(None, ge=0, le=10_000)
    kind: Optional[Literal["source", "images", "videos"]] = None
    status: Optional[str] = Field(None, max_length=40)
    value: Any = None


class OpsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # A bulk action on subtasks is one op per subtask, up to a task's limit.
    ops: List[OpIn] = Field(min_length=1, max_length=ops_lib.MAX_STEPS)


class CommentIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    body: str = Field(min_length=1, max_length=5000)
    step_id: str = Field("", max_length=300)


class CommentEditIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    body: str = Field(min_length=1, max_length=5000)


# ---------------------------------------------------------------- lists
@router.get("/lists")
def get_board_lists(user: dict = Depends(require_section(SECTIONS))):
    _ensure_schema()
    with get_db() as conn:
        rows = conn.execute(
            "SELECT id, title, position, color, space_id, folder_id, is_group, icon, icon_color FROM task_management_lists ORDER BY position ASC"
        ).fetchall()
        return [
            {
                "id": r["id"],
                "title": r["title"],
                "position": r["position"],
                "color": r["color"] or "#6366f1",
                "space_id": r["space_id"],
                "folder_id": r["folder_id"],
                "is_group": bool(r["is_group"]),
                "icon": r["icon"],
                "icon_color": r["icon_color"],
            }
            for r in rows
        ]


@router.post("/lists")
def save_board_lists(lists: List[BoardListModel], user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    if not lists:
        raise HTTPException(status_code=400, detail="Lists array cannot be empty")
    _ensure_schema()
    with get_db(write=True) as conn:
        # This replaces every list at once, so remember each list's space first.
        spaces = {r["id"] for r in conn.execute("SELECT id FROM task_management_spaces")}
        kept = {r["id"]: (r["space_id"], r["folder_id"]) for r in conn.execute("SELECT id, space_id, folder_id FROM task_management_lists")}
        groups = {r["id"] for r in conn.execute("SELECT id FROM task_management_lists WHERE is_group = 1")}
        looks = {r["id"]: (r["icon"], r["icon_color"]) for r in conn.execute("SELECT id, icon, icon_color FROM task_management_lists")}
        folders = {r["id"]: r["space_id"] for r in conn.execute("SELECT id, space_id FROM task_management_folders")}
        # A page up to 20 s out of date must not wipe lists made since: lists it
        # did not send stay, after the ones it did. Deleting is DELETE /lists/{id}.
        sent = {item.id for item in lists}
        missed = conn.execute("SELECT * FROM task_management_lists ORDER BY position ASC").fetchall()
        missed = [r for r in missed if r["id"] not in sent]
        conn.execute("DELETE FROM task_management_lists")
        for idx, r in enumerate(missed, start=len(lists)):
            conn.execute(
                "INSERT INTO task_management_lists (id, title, position, color, space_id, folder_id, is_group, icon, icon_color) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (r["id"], r["title"], idx, r["color"], r["space_id"], r["folder_id"], r["is_group"], r["icon"], r["icon_color"]),
            )
        for idx, item in enumerate(lists):
            old_space, old_folder = kept.get(item.id, (None, None))
            space = item.space_id if item.space_id in spaces else old_space if old_space in spaces else None
            # Left out = keep it; an explicit null takes the list out of its folder.
            folder = item.folder_id if "folder_id" in item.model_fields_set else old_folder
            if folders.get(folder) != space:  # a folder only counts inside its own space
                folder = None
            is_group = item.id in groups if item.is_group is None else item.is_group
            conn.execute(
                "INSERT INTO task_management_lists (id, title, position, color, space_id, folder_id, is_group, icon, icon_color) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (item.id, item.title.strip(), idx, item.color or "#6366f1", space, folder, int(is_group), *looks.get(item.id, (None, None))),
            )
            # Owner's Loom (23 Nov): a new board starts with no columns; people add their own, with name and colour.
            if item.id not in kept and not is_group:
                conn.execute("INSERT OR IGNORE INTO task_management_board_statuses (list_id, statuses, updated_by) VALUES (?, '[]', ?)",
                             (item.id, _who(user)))
        rows = conn.execute(
            "SELECT id, title, position, color, space_id, folder_id, is_group, icon, icon_color FROM task_management_lists ORDER BY position ASC"
        ).fetchall()
        return [{**dict(r), "is_group": bool(r["is_group"])} for r in rows]


# ---------------------------------------------------------------- spaces
@router.post("/spaces")
def create_space(req: SpaceIn, user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    _ensure_schema()
    title = req.title.strip()
    with get_db(write=True) as conn:
        if conn.execute("SELECT 1 FROM task_management_spaces WHERE title = ? COLLATE NOCASE", (title,)).fetchone():
            raise HTTPException(status_code=400, detail="A space with that name already exists")
        position = conn.execute("SELECT COALESCE(MAX(position), -1) + 1 FROM task_management_spaces").fetchone()[0]
        space_id = f"space-{uuid.uuid4().hex[:10]}"
        conn.execute("INSERT INTO task_management_spaces (id, title, color, position) VALUES (?, ?, ?, ?)",
                     (space_id, title, (req.color or "#7B68EE").strip(), position))
        return {"spaces": _spaces_out(conn), "id": space_id}


@router.patch("/spaces/{space_id}")
def update_space(space_id: str, req: SpacePatch, user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    _ensure_schema()
    with get_db(write=True) as conn:
        if not conn.execute("SELECT 1 FROM task_management_spaces WHERE id = ?", (space_id,)).fetchone():
            raise HTTPException(status_code=404, detail="Space not found")
        if req.title is not None:
            title = req.title.strip()
            if conn.execute("SELECT 1 FROM task_management_spaces WHERE title = ? COLLATE NOCASE AND id <> ?", (title, space_id)).fetchone():
                raise HTTPException(status_code=400, detail="A space with that name already exists")
            conn.execute("UPDATE task_management_spaces SET title = ? WHERE id = ?", (title, space_id))
        if req.color is not None:
            conn.execute("UPDATE task_management_spaces SET color = ? WHERE id = ?", (req.color.strip(), space_id))
        return {"spaces": _spaces_out(conn)}


@router.delete("/spaces/{space_id}")
def delete_space(space_id: str, user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    """Deletes only the team grouping: its lists and every task stay, under All tasks."""
    _ensure_schema()
    with get_db(write=True) as conn:
        if not conn.execute("SELECT 1 FROM task_management_spaces WHERE id = ?", (space_id,)).fetchone():
            raise HTTPException(status_code=404, detail="Space not found")
        conn.execute("DELETE FROM task_management_spaces WHERE id = ?", (space_id,))
        conn.execute("DELETE FROM task_management_folders WHERE space_id = ?", (space_id,))
        conn.execute("UPDATE task_management_lists SET space_id = NULL, folder_id = NULL WHERE space_id = ?", (space_id,))
        return {"spaces": _spaces_out(conn)}


@router.post("/folders")
def create_folder(req: FolderIn, user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    _ensure_schema()
    title = req.title.strip()
    with get_db(write=True) as conn:
        if not conn.execute("SELECT 1 FROM task_management_spaces WHERE id = ?", (req.space_id,)).fetchone():
            raise HTTPException(status_code=404, detail="Space not found")
        if conn.execute("SELECT 1 FROM task_management_folders WHERE space_id = ? AND title = ? COLLATE NOCASE", (req.space_id, title)).fetchone():
            raise HTTPException(status_code=400, detail="That space already has a folder with this name")
        position = conn.execute("SELECT COALESCE(MAX(position), -1) + 1 FROM task_management_folders WHERE space_id = ?", (req.space_id,)).fetchone()[0]
        folder_id = f"folder-{uuid.uuid4().hex[:10]}"
        conn.execute("INSERT INTO task_management_folders (id, space_id, title, position) VALUES (?, ?, ?, ?)", (folder_id, req.space_id, title, position))
        return {"id": folder_id, "folders": _folders_out(conn)}


@router.patch("/folders/{folder_id}")
def rename_folder(folder_id: str, req: FolderPatch, user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    _ensure_schema()
    with get_db(write=True) as conn:
        if not conn.execute("UPDATE task_management_folders SET title = ? WHERE id = ?", (req.title.strip(), folder_id)).rowcount:
            raise HTTPException(status_code=404, detail="Folder not found")
        return {"folders": _folders_out(conn)}


@router.delete("/folders/{folder_id}")
def delete_folder(folder_id: str, user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    """Deletes only the folder: its lists stay in the same space."""
    _ensure_schema()
    with get_db(write=True) as conn:
        if not conn.execute("DELETE FROM task_management_folders WHERE id = ?", (folder_id,)).rowcount:
            raise HTTPException(status_code=404, detail="Folder not found")
        conn.execute("UPDATE task_management_lists SET folder_id = NULL WHERE folder_id = ?", (folder_id,))
        return {"folders": _folders_out(conn)}


@router.put("/lists/{list_id}/look")
def set_list_look(list_id: str, req: ListLookIn, user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    _ensure_schema()
    with get_db(write=True) as conn:
        if not conn.execute("UPDATE task_management_lists SET icon = ?, icon_color = ? WHERE id = ?", (req.icon or None, req.color, list_id)).rowcount:
            raise HTTPException(status_code=404, detail="List not found")
    return {"ok": True}


@router.put("/lists/{list_id}/space")
def move_list_to_space(list_id: str, req: ListSpaceIn, user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    _ensure_schema()
    with get_db(write=True) as conn:
        if req.space_id and not conn.execute("SELECT 1 FROM task_management_spaces WHERE id = ?", (req.space_id,)).fetchone():
            raise HTTPException(status_code=404, detail="Space not found")
        if req.folder_id and not conn.execute("SELECT 1 FROM task_management_folders WHERE id = ? AND space_id = ?", (req.folder_id, req.space_id)).fetchone():
            raise HTTPException(status_code=400, detail="That folder isn't in this space")
        if not conn.execute("UPDATE task_management_lists SET space_id = ?, folder_id = ? WHERE id = ?",
                            (req.space_id or None, (req.folder_id or None) if req.space_id else None, list_id)).rowcount:
            raise HTTPException(status_code=404, detail="List not found")
        return {"ok": True}


# ---------------------------------------------------------------- new card in a board's own status
class NewTaskIn(pipeline.CreateItemRequest):
    status_id: str = Field(min_length=1, max_length=60)


@router.post("/tasks")
def create_task_in_status(req: NewTaskIn, user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    """One request, so the card never shows in another column first."""
    _ensure_schema()
    # Not one transaction: create_item calls Google Sheets, and holding the write
    # lock through that would stall every other save.
    item = pipeline.create_item(req, user)
    try:
        with get_db(write=True) as conn:
            conn.execute(
                """INSERT INTO task_management_item_meta (item_id, status_id, updated_by, updated_at) VALUES (?, ?, ?, datetime('now'))
                   ON CONFLICT(item_id) DO UPDATE SET status_id = excluded.status_id, updated_by = excluded.updated_by, updated_at = excluded.updated_at""",
                (item["id"], req.status_id, _who(user)),
            )
    except Exception:
        # The task exists. Reporting failure would make people retry and create a
        # duplicate; it shows in its status group's first column and can be dragged.
        logging.getLogger(__name__).exception("task %s created but its board status %s was not saved", item["id"], req.status_id)
        item["status_saved"] = False
    return item


# ---------------------------------------------------------------- card order
class DuplicateOptions(BaseModel):
    model_config = ConfigDict(extra="forbid")
    attachments: bool = True
    assignees: bool = True
    checklists: bool = True
    keep_checked: bool = False
    comments: bool = True
    subtasks: bool = True
    description: bool = True
    tags: bool = True
    due_date: bool = True
    dates: bool = True
    priority: bool = True
    status: bool = True
    details: bool = True
    activity: bool = False


class DuplicateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    label: str = Field(min_length=1, max_length=300)
    board_list: str = Field(min_length=1, max_length=80)
    options: DuplicateOptions = Field(default_factory=DuplicateOptions)


@router.post("/tasks/{item_id}/duplicate")
def duplicate_task(item_id: int, req: DuplicateIn, user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    """A new task through the normal create path (permission, Task ID, sheet row), then
    the chosen parts copied inside the database, so large inline files are never re-sent.
    Approvals are never copied: the new task has to earn its own."""
    _ensure_schema()
    opts = req.options
    label = req.label.strip()
    if not label:
        raise HTTPException(status_code=400, detail="Give the task a name")
    with get_db() as conn:
        source = conn.execute("SELECT * FROM designer_pipeline_items WHERE id = ?", (item_id,)).fetchone()
        if not source:
            raise HTTPException(status_code=404, detail="Task not found")
        target = conn.execute("SELECT title FROM task_management_lists WHERE title = ? COLLATE NOCASE", (req.board_list.strip(),)).fetchone()
        if not target:
            raise HTTPException(status_code=400, detail="That board no longer exists")
        meta = conn.execute("SELECT tags, checklist, status_id FROM task_management_item_meta WHERE item_id = ?", (item_id,)).fetchone()
    # Someone who may not change statuses gets a new, not-started task.
    keep_status = opts.status and bool(source["manual_status"]) and pipeline.task_permission_allowed(user, "pipeline.task_sheet.status.edit")
    created = pipeline.create_item(pipeline.CreateItemRequest(
        connectionKey=source["connection_key"], label=label, board_list=target["title"],
        status=source["manual_status"] if keep_status else "Not Started",
        priority=source["priority"] if opts.priority else "",
        assignedUser=source["assigned_user"] if opts.assignees else None,
    ), user)
    new_id = created["id"]

    columns = [
        ("task_assets", opts.attachments), ("source_asset_urls", opts.attachments), ("note", opts.description), ("subtasks", opts.subtasks),
        ("due_date", opts.due_date), ("start_date", opts.dates), ("end_date", opts.dates), ("style", opts.details),
        ("content_type", opts.details), ("image_url", opts.details), ("image_id", opts.details), ("progress", keep_status),
    ]
    chosen = [name for name, wanted in columns if wanted]
    with get_db(write=True) as conn:
        if chosen:
            copies = ", ".join(f"{name} = (SELECT {name} FROM designer_pipeline_items WHERE id = ?)" for name in chosen)
            conn.execute(f"UPDATE designer_pipeline_items SET {copies} WHERE id = ?", (*[item_id] * len(chosen), new_id))
        checklist = ops_lib.parse_checklist(_json(meta["checklist"], [])) if opts.checklists and meta else []
        if not opts.keep_checked:
            checklist = [{**item, "done": False} for item in checklist]
        tags = ops_lib.parse_tags(_json(meta["tags"], [])) if opts.tags and meta else []
        # A board's own status only means something on the same board.
        same_board = (source["board_list"] or "").lower() == target["title"].lower()
        status_id = meta["status_id"] if meta and keep_status and same_board else None
        if checklist or tags or status_id:
            conn.execute(
                "INSERT INTO task_management_item_meta (item_id, tags, checklist, status_id, updated_by) VALUES (?, ?, ?, ?, ?)",
                (new_id, json.dumps(tags), json.dumps(checklist), status_id, _who(user)),
            )
        scope = "" if opts.subtasks else "AND step_id = ''"
        where = []
        if opts.comments:
            where.append("kind = 'comment'")
        if opts.activity:
            where.append("kind <> 'comment'")
        if where:
            conn.execute(
                f"""INSERT INTO task_management_activity (item_id, step_id, kind, body, actor_id, actor_name, created_at, edited_at)
                    SELECT ?, step_id, kind, body, actor_id, actor_name, created_at, edited_at FROM task_management_activity
                    WHERE item_id = ? AND deleted_at IS NULL AND bot_id IS NULL AND ({' OR '.join(where)}) {scope} ORDER BY id""",
                (new_id, item_id),
            )
        _write_events(conn, new_id, "", [f"duplicated this task from #{item_id}"], user)
    return {"id": new_id}


@router.put("/tasks/{item_id}/position")
def set_task_position(item_id: int, req: PositionIn, user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    """Where a card sits on the board (the page sends a value between its new neighbours)."""
    _ensure_schema()
    with get_db(write=True) as conn:
        if not conn.execute("SELECT 1 FROM designer_pipeline_items WHERE id = ?", (item_id,)).fetchone():
            raise HTTPException(status_code=404, detail="Task not found")
        conn.execute(
            """INSERT INTO task_management_item_meta (item_id, position, updated_by, updated_at) VALUES (?, ?, ?, datetime('now'))
               ON CONFLICT(item_id) DO UPDATE SET position = excluded.position, updated_by = excluded.updated_by, updated_at = excluded.updated_at""",
            (item_id, req.position, _who(user)),
        )
        return {"ok": True, "position": req.position}


# ---------------------------------------------------------------- a board's own statuses
@router.put("/lists/{list_id}/statuses")
def set_board_statuses(list_id: str, req: BoardStatusesIn, user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    """A board's own columns, any number (none at all = an empty board). A task in a status the
    board no longer has shows in the first one that fits (see statusHome on the page)."""
    _ensure_schema()
    statuses = [] if req.defaults else req.statuses
    names = [s.name.strip().lower() for s in statuses]
    if not all(names) or len(set(names)) != len(names) or len({s.id for s in statuses}) != len(names):
        raise HTTPException(status_code=400, detail="Each status needs its own name")
    with get_db(write=True) as conn:
        if not conn.execute("SELECT 1 FROM task_management_lists WHERE id = ?", (list_id,)).fetchone():
            raise HTTPException(status_code=404, detail="List not found")
        conn.execute("DELETE FROM task_management_board_statuses WHERE list_id = ?", (list_id,))
        if not req.defaults:
            conn.execute("INSERT INTO task_management_board_statuses (list_id, statuses, updated_by) VALUES (?, ?, ?)",
                         (list_id, json.dumps([s.model_dump() for s in statuses]), _who(user)))
    return {"ok": True}


@router.put("/lists/{list_id}/priorities")
def set_board_priorities(list_id: str, req: BoardPrioritiesIn, user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    """One board's own priorities. Each sits on one of the four real levels, so
    Task Sheet, sorting and work orders keep reading Urgent/High/Medium/Low."""
    _ensure_schema()
    names = [p.name.strip().lower() for p in req.priorities]
    if not all(names) or len(set(names)) != len(names) or len({p.id for p in req.priorities}) != len(names):
        raise HTTPException(status_code=400, detail="Each priority needs its own name")
    with get_db(write=True) as conn:
        if not conn.execute("SELECT 1 FROM task_management_lists WHERE id = ?", (list_id,)).fetchone():
            raise HTTPException(status_code=404, detail="List not found")
        conn.execute("DELETE FROM task_management_board_priorities WHERE list_id = ?", (list_id,))
        if req.priorities:
            conn.execute("INSERT INTO task_management_board_priorities (list_id, priorities, updated_by) VALUES (?, ?, ?)",
                         (list_id, json.dumps([{**p.model_dump(), "name": p.name.strip()} for p in req.priorities]), _who(user)))
    return {"ok": True}


@router.put("/tasks/{item_id}/board-priority")
def set_task_board_priority(item_id: int, req: TaskBoardPriorityIn, user: dict = Depends(require_section(SECTIONS))):
    """Puts a task on one of its board's priorities. The real level goes through the
    pipeline's own update (permission rule, audit log); both save together."""
    _ensure_schema()
    with atomic_db() as conn:
        if not conn.execute("SELECT 1 FROM designer_pipeline_items WHERE id = ?", (item_id,)).fetchone():
            raise HTTPException(status_code=404, detail="Task not found")
        pipeline.update_item_meta(item_id, pipeline.UpdateItemMetaRequest(priority=req.priority), user)
        conn.execute(
            """INSERT INTO task_management_item_meta (item_id, priority_id, updated_by, updated_at) VALUES (?, ?, ?, datetime('now'))
               ON CONFLICT(item_id) DO UPDATE SET priority_id = excluded.priority_id, updated_by = excluded.updated_by, updated_at = excluded.updated_at""",
            (item_id, req.priority_id, _who(user)),
        )
        return {"task": _row_out(_fetch_row(conn, item_id), _is_employee(user))}


# ---------------------------------------------------------------- work reports (Report tab)
def _report_out(row, user: dict) -> dict:
    return {**dict(row), "mine": row["actor_id"] == user.get("id"), "created_at": _iso(row["created_at"])}


@router.get("/tasks/{item_id}/work-reports")
def list_work_reports(item_id: int, user: dict = Depends(require_section(SECTIONS))):
    _ensure_schema()
    with get_db() as conn:
        rows = conn.execute("SELECT * FROM task_management_work_reports WHERE item_id = ? ORDER BY report_date DESC, id DESC LIMIT 500", (item_id,)).fetchall()
    return {"reports": [_report_out(r, user) for r in rows], "can_manage": _can_edit(user)}


@router.post("/tasks/{item_id}/work-reports")
def add_work_report(item_id: int, payload: WorkReportIn, user: dict = Depends(require_section(SECTIONS))):
    """Anyone who can see the task reports their own work on it, like a comment."""
    _ensure_schema()
    work = payload.work_done.strip()
    if not work:
        raise HTTPException(status_code=400, detail="Say what was done")
    try:
        datetime.strptime(payload.report_date, "%Y-%m-%d")
    except ValueError:
        raise HTTPException(status_code=400, detail="Pick a real date")
    proof = (payload.proof_url or "").strip() or None
    if proof and not re.match(r"^https?://", proof, re.I):
        raise HTTPException(status_code=400, detail="The proof link must start with http:// or https://")
    with get_db(write=True) as conn:
        if not conn.execute("SELECT 1 FROM designer_pipeline_items WHERE id = ?", (item_id,)).fetchone():
            raise HTTPException(status_code=404, detail="Task not found")
        cur = conn.execute(
            "INSERT INTO task_management_work_reports (item_id, report_date, work_done, quantity, proof_url, blockers, actor_id, actor_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (item_id, payload.report_date, work, payload.quantity, proof, (payload.blockers or "").strip() or None, user.get("id"), _who(user)),
        )
        qty = f" ({payload.quantity})" if payload.quantity is not None else ""
        _write_events(conn, item_id, "", [f"reported work for {payload.report_date}{qty}"], user)
        row = conn.execute("SELECT * FROM task_management_work_reports WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _report_out(row, user)


@router.delete("/work-reports/{report_id}")
def delete_work_report(report_id: int, user: dict = Depends(require_section(SECTIONS))):
    _ensure_schema()
    with get_db(write=True) as conn:
        row = conn.execute("SELECT * FROM task_management_work_reports WHERE id = ?", (report_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Report not found")
        if row["actor_id"] != user.get("id") and not _can_edit(user):
            raise HTTPException(status_code=403, detail="You can only delete your own reports")
        conn.execute("DELETE FROM task_management_work_reports WHERE id = ?", (report_id,))
    return {"ok": True, "deleted_id": report_id}


@router.put("/tasks/{item_id}/board-status")
def set_task_board_status(item_id: int, req: TaskBoardStatusIn, user: dict = Depends(require_section(SECTIONS))):
    """Puts a task in one of its board's statuses. The real status goes through
    the pipeline's own update, so its permission rules and audit log still apply."""
    _ensure_schema()
    # One transaction: the status and its board column are saved together or not at all.
    with atomic_db() as conn:
        if not conn.execute("SELECT 1 FROM designer_pipeline_items WHERE id = ?", (item_id,)).fetchone():
            raise HTTPException(status_code=404, detail="Task not found")
        pipeline.update_item_meta(item_id, pipeline.UpdateItemMetaRequest(status=req.status), user)
        conn.execute(
            """INSERT INTO task_management_item_meta (item_id, status_id, updated_by, updated_at) VALUES (?, ?, ?, datetime('now'))
               ON CONFLICT(item_id) DO UPDATE SET status_id = excluded.status_id, updated_by = excluded.updated_by, updated_at = excluded.updated_at""",
            (item_id, req.status_id, _who(user)),
        )
        return {"task": _row_out(_fetch_row(conn, item_id), _is_employee(user))}


# ---------------------------------------------------------------- status column names
@router.put("/status-labels")
def set_status_label(req: StatusLabelIn, user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    """Renames a status column for the whole team. Only the label changes; tasks keep their status."""
    if req.status not in STATUS_COLUMN_KEYS:
        raise HTTPException(status_code=400, detail="Unknown status column")
    _ensure_schema()
    label = " ".join(req.label.split())
    with get_db(write=True) as conn:
        if label:
            conn.execute(
                """INSERT INTO task_management_status_labels (scope, status, label, updated_by) VALUES (?, ?, ?, ?)
                   ON CONFLICT(scope, status) DO UPDATE SET label = excluded.label, updated_by = excluded.updated_by, updated_at = datetime('now')""",
                (req.scope, req.status, label, user.get("name") or user.get("email") or str(user.get("id"))),
            )
        else:
            conn.execute("DELETE FROM task_management_status_labels WHERE scope = ? AND status = ?", (req.scope, req.status))
        return {"status_labels": {r["status"]: r["label"] for r in conn.execute("SELECT status, label FROM task_management_status_labels WHERE scope = ?", (req.scope,))}}


@router.put("/lists/rename")
def rename_board_list(req: RenameListRequest, user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    old_title = req.oldTitle.strip()
    new_title = req.newTitle.strip()
    if not old_title or not new_title:
        raise HTTPException(status_code=400, detail="Old and new titles are required")
    if old_title.lower() == "todo":
        raise HTTPException(status_code=400, detail="TODO column cannot be renamed")

    _ensure_schema()
    with get_db(write=True) as conn:
        # Tasks find their list by title, ignoring case: renaming must never touch a second list.
        if conn.execute("SELECT COUNT(*) FROM task_management_lists WHERE title = ? COLLATE NOCASE", (old_title,)).fetchone()[0] != 1:
            raise HTTPException(status_code=409, detail="More than one list has that name; rename it from its own space")
        if new_title.lower() != old_title.lower() and conn.execute(
                "SELECT 1 FROM task_management_lists WHERE title = ? COLLATE NOCASE", (new_title,)).fetchone():
            raise HTTPException(status_code=409, detail="A list with that name already exists")
        conn.execute(
            "UPDATE task_management_lists SET title = ? WHERE title = ? COLLATE NOCASE",
            (new_title, old_title),
        )
        # Also update all cards currently assigned to this column
        conn.execute(
            "UPDATE designer_pipeline_items SET board_list = ? WHERE board_list = ? COLLATE NOCASE",
            (new_title, old_title),
        )
        return {"ok": True, "oldTitle": old_title, "newTitle": new_title}


@router.delete("/lists/{list_id}")
def delete_board_list(list_id: str, user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    _ensure_schema()
    from routes.recycle_bin import record_deletion
    with atomic_db() as conn:
        row = conn.execute("SELECT * FROM task_management_lists WHERE id = ?", (list_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="List not found")
        if row["title"].strip().lower() == "todo":
            raise HTTPException(status_code=400, detail="Cannot delete TODO column")
        if conn.execute("SELECT COUNT(*) FROM task_management_lists WHERE title = ? COLLATE NOCASE", (row["title"],)).fetchone()[0] != 1:
            raise HTTPException(status_code=409, detail="Another list has the same name, so its tasks can't be told apart")
        moved = [r["id"] for r in conn.execute(
            "SELECT id FROM designer_pipeline_items WHERE board_list = ? COLLATE NOCASE", (row["title"],))]
        # Move any cards in this deleted list to TODO
        conn.execute(
            "UPDATE designer_pipeline_items SET board_list = 'TODO' WHERE board_list = ? COLLATE NOCASE",
            (row["title"],),
        )
        conn.execute("DELETE FROM task_management_lists WHERE id = ?", (list_id,))
        # Kept in Settings › Recycle Bin, in the same transaction: no backup, no delete.
        if record_deletion(user, "pipeline_list", list_id, f"List “{row['title']}”", {"list": dict(row), "task_ids": moved}, "Task Management") is None:
            raise HTTPException(status_code=500, detail="Couldn't save the list to the Recycle Bin, so it was not deleted")
    return {"ok": True, "deleted_id": list_id}


# ---------------------------------------------------------------- board
@router.get("/connection")
def get_board_connection(user: dict = Depends(require_section(SECTIONS))):
    _ensure_schema()
    with get_db() as conn:
        return {"connection_key": _board_key(conn)}


@router.get("/board")
def get_board(
    request: Request,
    connectionKey: str = Query(..., min_length=1, max_length=200),
    user: dict = Depends(require_section(SECTIONS)),
):
    """Everything the page's three views, group tabs and Team section need,
    in one query: about 20 KB for ~220 tasks instead of the full rows."""
    _ensure_schema()
    employee = _is_employee(user)
    with get_db() as conn:
        rows = conn.execute(_row_sql(conn) + " WHERE p.connection_key = ? ORDER BY sort_key ASC, p.id DESC", (connectionKey.strip(),)).fetchall()
        lists = conn.execute("SELECT id, title, position, color, space_id, folder_id, is_group, icon, icon_color FROM task_management_lists ORDER BY position ASC").fetchall()
        spaces = _spaces_out(conn)
        folders = _folders_out(conn)
        board_statuses = {r["list_id"]: _json(r["statuses"], []) for r in conn.execute("SELECT list_id, statuses FROM task_management_board_statuses")}
        board_priorities = {r["list_id"]: _json(r["priorities"], []) for r in conn.execute("SELECT list_id, priorities FROM task_management_board_priorities")}
        used_tools = bot_tracking.used_tool_counts(conn)
        bots = [{**dict(r), 'enabled': bool(r['enabled']), 'used_tools_count': used_tools.get(r['id'], 0)} for r in conn.execute(
            "SELECT id,name,availability,last_seen,enabled,json_array_length(tools) AS tools_count FROM task_management_bots ORDER BY name,id")]
        status_labels: dict[str, dict[str, str]] = {}
        for r in conn.execute("SELECT scope, status, label FROM task_management_status_labels"):
            status_labels.setdefault(r["scope"], {})[r["status"]] = r["label"]
    space_titles = {s["id"]: s["title"] for s in spaces}
    names = [r["title"].split(" ~~")[0] for r in lists]

    def list_label(row, name: str) -> str:
        """Pickers list every board, so same-named ones also say which space they are in."""
        space = space_titles.get(row["space_id"])
        return f"{name} · {space}" if space and names.count(name) > 1 else name

    payload = {
        "lists": [{"id": r["id"], "title": r["title"], "label": list_label(r, name), "position": r["position"], "color": r["color"] or "#6366f1",
                   "space_id": r["space_id"], "folder_id": r["folder_id"], "is_group": bool(r["is_group"]), "icon": r["icon"], "icon_color": r["icon_color"]} for r, name in zip(lists, names)],
        "spaces": spaces,
        "folders": folders,
        "status_labels": status_labels,
        "board_statuses": board_statuses,
        "board_priorities": board_priorities,
        "tasks": [_row_out(row, employee) for row in rows],
        "me": _me(user),
        # Every active user in Settings › User management, for the Assignee picker (read only).
        "users": settings_user_names(),
        "bots": bots,
    }
    return _etag_response(request, payload)


@router.get('/bots/{bot_id}')
def get_bot_details(bot_id: str, user: dict = Depends(require_section(SECTIONS))):
    _ensure_schema()
    with get_db() as conn:
        row = conn.execute('SELECT * FROM task_management_bots WHERE id=?', (bot_id,)).fetchone()
        if not row:
            raise HTTPException(404, 'Bot not found')
        return {'bot': {**bot_tracking.bot_out(row), 'used_tools_count': bot_tracking.used_tool_counts(conn, bot_id).get(bot_id, 0)},
                'summary': bot_tracking.bot_work_summary(conn, bot_id, _board_key(conn))}


@router.get('/tools-used')
def get_used_tools(bot_id: Optional[str] = Query(None, min_length=1, max_length=128),
                   task_id: Optional[int] = Query(None, gt=0),
                   user: dict = Depends(require_section(SECTIONS))):
    if (bot_id is None) == (task_id is None):
        raise HTTPException(400, 'Choose one bot_id or task_id')
    _ensure_schema()
    with get_db() as conn:
        if bot_id is not None and not conn.execute('SELECT 1 FROM task_management_bots WHERE id=?', (bot_id,)).fetchone():
            raise HTTPException(404, 'Bot not found')
        if task_id is not None:
            _fetch_row(conn, task_id)
        return {'tools': bot_tracking.list_used_tools(conn, bot_id=bot_id, task_id=task_id)}


@router.get('/reports')
def get_bot_reports(bot_id: Optional[str] = None, task_id: Optional[int] = Query(None, gt=0),
                    cursor: Optional[str] = None, limit: int = Query(20, ge=1, le=100),
                    user: dict = Depends(require_section(SECTIONS))):
    _ensure_schema()
    with get_db() as conn:
        if bot_id is not None and not conn.execute('SELECT 1 FROM task_management_bots WHERE id=?', (bot_id,)).fetchone():
            raise HTTPException(404, 'Bot not found')
        if task_id is not None:
            _fetch_row(conn, task_id)
        payload = bot_tracking.list_reports(conn, bot_id=bot_id, task_id=task_id, cursor=cursor, limit=limit)
        for report in payload['reports']:
            if pipeline._is_pending_completion_status(report['task_status'] or ''):
                report['task_status'] = 'In review'
        return payload


# ---------------------------------------------------------------- one task
class TaskTagCategory(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    tags: List[str] = Field(default_factory=list, max_length=1000)


class TaskTagCatalogIn(BaseModel):
    categories: List[TaskTagCategory] = Field(default_factory=list, max_length=100)
    selected_tags: List[str] = Field(default_factory=list, max_length=5000)
    previous_category_names: List[str] = Field(default_factory=list, max_length=100)


@router.get("/tasks/{item_id}/tag-catalog")
def get_task_tag_catalog(item_id: int, user: dict = Depends(require_section(SECTIONS))):
    from services import task_tag_catalog
    _ensure_schema()
    with get_db() as conn:
        row = _fetch_row(conn, item_id)
    tab_name = "Bot Management" if str(row["style"] or "").startswith("Bot report: ") else "Task Management"
    return task_tag_catalog.read(item_id, _row_out(row, _is_employee(user))["tags"], tab_name=tab_name)


@router.put("/tasks/{item_id}/tag-catalog")
def save_task_tag_catalog(item_id: int, payload: TaskTagCatalogIn, user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    from services import task_tag_catalog
    from routes.custom_pages import _normalise_tag_catalog
    _ensure_schema()
    with get_db() as conn:
        row = _fetch_row(conn, item_id)
    if str(row["style"] or "").startswith("Bot report: "):
        raise HTTPException(403, "Edit Bot Management tags in Google Sheets")
    categories = _normalise_tag_catalog(payload.categories)
    result = task_tag_catalog.save(item_id, row["image_label"], categories, payload.selected_tags, payload.previous_category_names)
    with get_db(write=True) as conn:
        conn.execute("""INSERT INTO task_management_item_meta (item_id, tags, updated_by) VALUES (?, ?, ?)
                        ON CONFLICT(item_id) DO UPDATE SET tags=excluded.tags,
                        updated_by=excluded.updated_by, updated_at=datetime('now')""",
                     (item_id, json.dumps(result["selected_tags"]), _who(user)))
        _write_events(conn, item_id, "", ["updated tags in the Task Management sheet"], user)
    return result


@router.get("/tasks/{item_id}")
def get_task(item_id: int, user: dict = Depends(require_section(SECTIONS))):
    _ensure_schema()
    employee = _is_employee(user)
    with get_db() as conn:
        row = _fetch_row(conn, item_id)
        full = dict(conn.execute(
            "SELECT subtasks, task_assets, task_approvals, created_by FROM designer_pipeline_items WHERE id = ?", (item_id,)
        ).fetchone())
        meta = conn.execute("SELECT tags, checklist FROM task_management_item_meta WHERE item_id = ?", (item_id,)).fetchone()
        ours = conn.execute(
            "SELECT * FROM task_management_activity WHERE item_id = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 300",
            (item_id,),
        ).fetchall()
        logs = conn.execute(
            """SELECT id, user_id, action, old_value, new_value, created_at FROM audit_logs
               WHERE resource_type = 'designer_pipeline_item' AND resource_id = ? ORDER BY id DESC LIMIT 100""",
            (str(item_id),),
        ).fetchall()
    if employee:
        full = pipeline._filter_employee_task_item(full)
    names = _user_names([log["user_id"] for log in logs] + [full.get("created_by")])

    activity = [_activity_out(a, user) for a in ours]
    activity += [
        {"id": f"l{log['id']}", "kind": "history", "body": _log_line(log), "step_id": "",
         "actor": names.get(log["user_id"], "Someone"), "created_at": _iso(log["created_at"]), "edited_at": None, "can_edit": False}
        for log in logs
    ]
    if not any(log["action"] and log["action"].endswith(".create") for log in logs) and row["created_at"]:
        activity.append({"id": "created", "kind": "history", "body": "created this task", "step_id": "",
                         "actor": names.get(full.get("created_by"), "Someone"), "created_at": _iso(row["created_at"]),
                         "edited_at": None, "can_edit": False})
    activity.sort(key=lambda entry: _sort_key(entry["created_at"]), reverse=True)

    task = _row_out(row, employee)
    return {
        "task": task,
        "steps": ops_lib.parse_steps(_json(full.get("subtasks"), [])),
        "checklist": ops_lib.parse_checklist(_json(meta["checklist"], []) if meta else []),
        "files": _assets_out(item_id, ops_lib.parse_assets(_json(full.get("task_assets"), {}))),
        "approvals": _approvals(full.get("task_approvals")),
        "activity": activity,
        "me": _me(user),
    }


_DATA_URL = re.compile(r"^data:([\w.+-]+/[\w.+-]+)?((?:;[\w.+-]+=[\w.+-]+)*)(;base64)?,(.*)$", re.DOTALL)


@router.get("/tasks/{item_id}/files/{asset_id}/content")
def get_file_content(item_id: int, asset_id: str, user: dict = Depends(require_section(SECTIONS))):
    """Serve a legacy inline (base64) file only when it is actually viewed."""
    with get_db() as conn:
        row = conn.execute("SELECT task_assets FROM designer_pipeline_items WHERE id = ?", (item_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Task not found")
    assets = ops_lib.parse_assets(_json(row["task_assets"], {}))
    asset = next(
        (a for kind in ops_lib.ASSET_KINDS for i, a in enumerate(assets[kind]) if str(a.get("id") or f"{kind}-{i}") == asset_id),
        None,
    )
    match = _DATA_URL.match(str((asset or {}).get("url") or ""))
    if not asset or not match:
        raise HTTPException(status_code=404, detail="File not found")
    mime = (match.group(1) or "application/octet-stream").lower()
    try:
        content = base64.b64decode(match.group(4)) if match.group(3) else match.group(4).encode("utf-8")
    except (binascii.Error, ValueError):
        raise HTTPException(status_code=422, detail="This file is damaged and cannot be shown")
    # SVG and anything that is not plainly an image, video or PDF is handed
    # over as a download so it can never run as a page on our origin.
    safe = (mime.startswith(("image/", "video/")) and mime != "image/svg+xml") or mime == "application/pdf"
    name = re.sub(r"[^A-Za-z0-9._ -]", "_", str(asset.get("name") or "file"))[:80] or "file"
    return Response(
        content=content,
        media_type=mime if safe else "application/octet-stream",
        headers={
            "Cache-Control": "private, max-age=86400",
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": f'{"inline" if safe else "attachment"}; filename="{name}"',
        },
    )


@router.patch("/tasks/{item_id}")
def patch_task(item_id: int, payload: TaskPatchIn, user: dict = Depends(require_section(SECTIONS))):
    """Field edits go through the pipeline's own update so every permission
    rule, the completion-approval flow, the work-order sync and the audit log
    apply exactly as they do in Task Sheet. The base gate is view-only on
    purpose, like the pipeline's: the finer checks happen inside."""
    _ensure_schema()
    changes = payload.model_dump(exclude_none=True)
    if not changes:
        raise HTTPException(status_code=400, detail="Nothing to change")
    with atomic_db() as conn:
        before = conn.execute("SELECT * FROM designer_pipeline_items WHERE id = ?", (item_id,)).fetchone()
        if not before:
            raise HTTPException(status_code=404, detail="Task not found")
        bot_changed = "bot_id" in changes
        overview = {key: changes.pop(key) for key in ("traffic_lights", "note_title", "notes") if key in changes}
        next_action = changes.pop("next_action", None)
        if next_action is not None:
            if not _can_edit(user):
                raise HTTPException(403, "You do not have permission to edit this task")
            next_action = " ".join(next_action.split())
            old = conn.execute("SELECT next_action FROM task_management_item_meta WHERE item_id = ?", (item_id,)).fetchone()
            if ((old["next_action"] if old else None) or "") != next_action:
                conn.execute("""INSERT INTO task_management_item_meta (item_id, next_action, updated_by) VALUES (?, ?, ?)
                    ON CONFLICT(item_id) DO UPDATE SET next_action = excluded.next_action, updated_by = excluded.updated_by, updated_at = datetime('now')""",
                             (item_id, next_action or None, _who(user)))
            else:
                next_action = None  # unchanged: no activity line
        bot_id = changes.pop("bot_id", None) or None
        bot_line = None
        if bot_changed:
            if not _can_edit(user):
                raise HTTPException(403, "You do not have permission to assign bots")
            bot = conn.execute("SELECT * FROM task_management_bots WHERE id=? AND enabled=1", (bot_id,)).fetchone() if bot_id else None
            if bot_id and not bot:
                raise HTTPException(400, "Choose an enabled registered bot")
            old_bot = conn.execute("SELECT bot_id FROM task_management_item_meta WHERE item_id=?", (item_id,)).fetchone()
            if (old_bot["bot_id"] if old_bot else None) != bot_id:
                if conn.execute("SELECT 1 FROM task_management_runs WHERE task_id=? AND state IN ('running','blocked')", (item_id,)).fetchone():
                    raise HTTPException(409, "Finish the active bot run before reassigning its executor")
                conn.execute("INSERT INTO task_management_item_meta (item_id,bot_id,updated_by) VALUES (?,?,?) ON CONFLICT(item_id) DO UPDATE SET bot_id=excluded.bot_id,updated_by=excluded.updated_by,updated_at=datetime('now')", (item_id,bot_id,_who(user)))
                bot_line = f"assigned bot {bot['name']}" if bot else "removed the bot executor"
        if changes:
            pipeline.update_item_meta(item_id, pipeline.UpdateItemMetaRequest(**changes), user)
        lines = _field_events(dict(before), changes)
        if "progress" in changes and changes["progress"] != before["progress"]:
            lines.append(f"set progress to {changes['progress']}%")
        if "project_id" in changes and changes["project_id"] != before["project_id"]:
            lines.append("changed the project")
        if bot_line:
            lines.append(bot_line)
        if next_action is not None:
            lines.append(f"set the next action to {ops_lib.quoted(next_action)}" if next_action else "cleared the next action")
        lines += _save_overview(conn, item_id, overview, user)
        events = _write_events(conn, item_id, "", lines, user)
        row = _fetch_row(conn, item_id)
    return {"task": _row_out(row, _is_employee(user)), "events": events}


def _save_overview(conn, item_id: int, overview: dict, user: dict) -> list[str]:
    """Traffic lights, the main note's name and the other notes, each stored whole in the
    task's meta row. Returns the activity lines for what really changed."""
    if not overview:
        return []
    if not _can_edit(user):
        raise HTTPException(403, "You do not have permission to edit this task")
    old = conn.execute("SELECT traffic_lights, note_title, notes FROM task_management_item_meta WHERE item_id = ?", (item_id,)).fetchone()
    lines: list[str] = []
    for key, value in overview.items():  # keys come from TaskPatchIn only
        stored = (" ".join(value.split()) or None) if key == "note_title" else json.dumps(value)
        if (old[key] if old else None) == stored:
            continue
        conn.execute(f"""INSERT INTO task_management_item_meta (item_id, {key}, updated_by) VALUES (?, ?, ?)
            ON CONFLICT(item_id) DO UPDATE SET {key} = excluded.{key}, updated_by = excluded.updated_by, updated_at = datetime('now')""",
                     (item_id, stored, _who(user)))
        line = LIGHTS_EVENT if key == "traffic_lights" else NOTE_EVENT
        if line not in lines:
            lines.append(line)
    return lines


@router.post("/tasks/{item_id}/ops")
def apply_task_ops(item_id: int, payload: OpsIn, user: dict = Depends(require_section(SECTIONS))):
    """Small edits to a task's steps, checklist, tags, files and approvals,
    applied to the latest stored value under a per-task lock."""
    _ensure_schema()
    ops = [op.model_dump() for op in payload.ops]
    touches_steps = any(op["target"] == "steps" or op["step_path"] for op in ops)
    touches_meta = any(op["target"] in ("checklist", "tags") and not op["step_path"] for op in ops)
    # Steps are a restricted field in the pipeline (section edit only); the
    # task's own checklist and tags follow the same rule. Files and approvals
    # keep the pipeline's own-task rules, checked inside update_item_meta.
    if (touches_steps or touches_meta) and not _can_edit(user):
        raise HTTPException(status_code=403, detail="You do not have permission to edit this task")
    employee = _is_employee(user)
    with atomic_db(), _item_lock(item_id):
        with get_db() as conn:
            row = conn.execute(
                "SELECT subtasks, task_assets, task_approvals FROM designer_pipeline_items WHERE id = ?", (item_id,)
            ).fetchone()
            meta = conn.execute("SELECT tags, checklist FROM task_management_item_meta WHERE item_id = ?", (item_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Task not found")
        state = {
            "steps": ops_lib.parse_steps(_json(row["subtasks"], [])),
            "checklist": ops_lib.parse_checklist(_json(meta["checklist"], []) if meta else []),
            "tags": ops_lib.parse_tags(_json(meta["tags"], []) if meta else []),
            "files": ops_lib.parse_assets(_json(row["task_assets"], {})),
            "approvals": _approvals(row["task_approvals"]),
        }
        deleted = _pieces_being_deleted(state, ops)
        try:
            changed, events = ops_lib.apply_ops(state, ops)
        except ops_lib.OpError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        if deleted:
            # Deleted rules, subtasks and files go to Settings › Recycle Bin in this same transaction: no copy, no delete.
            from routes.recycle_bin import record_deletion
            for piece in deleted:
                kind, entry = piece["kind"], piece["entry"]
                label = entry.get("text") if kind != "file" else entry.get("name") or "file"
                if record_deletion(user, f"pipeline_{kind}", f"{item_id}:{entry.get('id')}", f"{_PIECE_NOUN[kind].capitalize()} “{label}”",
                                   {"item_id": item_id, **piece}, "Task Management") is None:
                    raise HTTPException(status_code=500, detail=f"Couldn't save the {_PIECE_NOUN[kind]} to the Recycle Bin, so it was not deleted")

        pipeline_fields = {}
        if "steps" in changed:
            pipeline_fields["subtasks"] = json.dumps(state["steps"], ensure_ascii=False)
        if "files" in changed:
            pipeline_fields["task_assets"] = json.dumps(state["files"], ensure_ascii=False)
        if "approvals" in changed:
            pipeline_fields["task_approvals"] = json.dumps(state["approvals"], ensure_ascii=False)
        if pipeline_fields:
            pipeline.update_item_meta(item_id, pipeline.UpdateItemMetaRequest(**pipeline_fields), user)

        with get_db(write=True) as conn:
            if changed & {"tags", "checklist"}:
                conn.execute(
                    """INSERT INTO task_management_item_meta (item_id, tags, checklist, updated_by, updated_at)
                       VALUES (?, ?, ?, ?, datetime('now'))
                       ON CONFLICT(item_id) DO UPDATE SET tags = excluded.tags, checklist = excluded.checklist,
                           updated_by = excluded.updated_by, updated_at = excluded.updated_at""",
                    (item_id, json.dumps(state["tags"], ensure_ascii=False),
                     json.dumps(state["checklist"], ensure_ascii=False), _who(user)),
                )
            written: list[dict] = []
            for scope, line in events:
                written += _write_events(conn, item_id, scope, [line], user)
            task_row = _fetch_row(conn, item_id)

    return {
        "task": _row_out(task_row, employee),
        "steps": state["steps"] if "steps" in changed else None,
        "checklist": state["checklist"] if "checklist" in changed else None,
        "tags": state["tags"] if "tags" in changed else None,
        "files": _assets_out(item_id, state["files"]) if "files" in changed else None,
        "approvals": state["approvals"] if changed & {"files", "approvals"} else None,
        "events": written,
    }


@router.delete("/tasks/{item_id}")
def delete_task(item_id: int, user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    """The pipeline's own delete (same as Task Sheet), then this module's side
    rows. Everything is kept in Settings › Recycle Bin first, so an admin can
    put the task back exactly as it was."""
    _ensure_schema()
    with get_db() as conn:
        row = conn.execute("SELECT * FROM designer_pipeline_items WHERE id = ?", (item_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Task not found")
        snapshot = {
            "item": dict(row),
            "stage_log": [dict(r) for r in conn.execute(
                "SELECT * FROM designer_pipeline_stage_log WHERE pipeline_item_id = ?", (item_id,))],
            "meta": [dict(r) for r in conn.execute("SELECT * FROM task_management_item_meta WHERE item_id = ?", (item_id,))],
            "activity": [dict(r) for r in conn.execute("SELECT * FROM task_management_activity WHERE item_id = ?", (item_id,))],
            "runs": [dict(r) for r in conn.execute("SELECT * FROM task_management_runs WHERE task_id = ?", (item_id,))],
        }
    from routes.recycle_bin import record_deletion
    # One transaction, Recycle Bin first: no backup, no delete.
    with atomic_db() as conn:
        if record_deletion(user, "pipeline_task", str(item_id), f"Task “{row['image_label'] or item_id}”", snapshot, "Task Management") is None:
            raise HTTPException(status_code=500, detail="Couldn't save the task to the Recycle Bin, so it was not deleted")
        pipeline.delete_item(item_id, user)
        conn.execute("DELETE FROM task_management_item_meta WHERE item_id = ?", (item_id,))
        conn.execute("DELETE FROM task_management_activity WHERE item_id = ?", (item_id,))
    return {"ok": True, "deleted_id": item_id}


_PIECE_NOUN = {"rule": "rule", "subtask": "subtask", "file": "file"}


def _pieces_being_deleted(state: dict, ops: list[dict]) -> list[dict]:
    """Copies of the rules, subtasks and files these ops delete, with where each sat.
    kind / step_path (the owner step; for a subtask, its parent) / index / bucket (task files) / entry."""
    found = []
    for op in ops:
        if op["op"] != "delete" or op["target"] not in ("checklist", "steps", "files"):
            continue
        step_path = [str(p) for p in (op.get("step_path") or [])]
        try:
            if op["target"] == "steps":
                path = [str(p) for p in (op.get("path") or [])]
                siblings, index, step = ops_lib.find_step(state["steps"], path)
                found.append({"kind": "subtask", "step_path": path[:-1], "index": index, "entry": copy.deepcopy(step)})
                continue
            owner = ops_lib.find_step(state["steps"], step_path)[2] if step_path else None
        except ops_lib.OpError:
            continue  # the op itself reports what is missing
        target_id = str(op.get("id"))
        if op["target"] == "checklist":
            items = ops_lib.parse_checklist(owner.get("checklist")) if owner is not None else state["checklist"]
            index = next((i for i, it in enumerate(items) if str(it.get("id")) == target_id), -1)
            if index >= 0:
                found.append({"kind": "rule", "step_path": step_path, "index": index, "entry": dict(items[index])})
        elif owner is not None:
            files = [f for f in owner.get("files") or [] if isinstance(f, dict)]
            index = next((i for i, f in enumerate(files) if str(f.get("id")) == target_id), -1)
            if index >= 0:
                found.append({"kind": "file", "step_path": step_path, "index": index, "entry": dict(files[index])})
        else:
            for bucket in ops_lib.ASSET_KINDS:
                index = next((i for i, a in enumerate(state["files"][bucket]) if ops_lib.asset_ref(a, bucket, i) == target_id), -1)
                if index >= 0:
                    found.append({"kind": "file", "step_path": [], "bucket": bucket, "index": index, "entry": dict(state["files"][bucket][index])})
                    break
    return found


def _restore_piece(payload: dict, *, bin_id: int, restored_by: str | None) -> dict:
    """Put a deleted rule, subtask or file back on its task (or subtask), at its old place."""
    kind = payload.get("kind", "rule")
    entry = payload.get("entry") or payload.get("rule")  # rules binned before "entry" existed
    item_id, step_path = payload["item_id"], payload.get("step_path") or []
    with atomic_db() as conn, _item_lock(item_id):
        if not conn.execute("UPDATE recycle_bin SET restored_at = datetime('now'), restored_by = ? WHERE id = ? AND restored_at IS NULL",
                            (restored_by, bin_id)).rowcount:
            raise HTTPException(409, "Already restored. Refresh the bin to see its current status.")
        row = conn.execute("SELECT subtasks, task_assets FROM designer_pipeline_items WHERE id = ?", (item_id,)).fetchone()
        if not row:
            raise HTTPException(409, "Its task no longer exists; restore the task first.")
        steps = ops_lib.parse_steps(_json(row["subtasks"], []))
        try:
            owner = ops_lib.find_step(steps, step_path)[2] if step_path else None
        except ops_lib.OpError:
            raise HTTPException(409, "The subtask it belonged to no longer exists; nothing was changed.")
        save_steps = save_assets = save_meta = False
        if kind == "subtask":
            items = owner.setdefault("subtasks", []) if owner is not None else steps
            if str(entry.get("id")) in {str(x) for x in _all_step_ids(steps)}:
                raise HTTPException(409, "This subtask is already on the task; nothing was changed.")
            save_steps = True
        elif kind == "rule":
            if owner is not None:
                items = owner["checklist"] = ops_lib.parse_checklist(owner.get("checklist"))
                save_steps = True
            else:
                meta = conn.execute("SELECT checklist FROM task_management_item_meta WHERE item_id = ?", (item_id,)).fetchone()
                items = ops_lib.parse_checklist(_json(meta["checklist"], []) if meta else [])
                save_meta = True
        elif owner is not None:  # a subtask's file
            items = owner["files"] = [f for f in owner.get("files") or [] if isinstance(f, dict)]
            save_steps = True
        else:  # a task file
            assets = ops_lib.parse_assets(_json(row["task_assets"], {}))
            items = assets[payload.get("bucket") if payload.get("bucket") in ops_lib.ASSET_KINDS else "source"]
            save_assets = True
        if kind != "subtask" and entry.get("id") and any(str(i.get("id")) == str(entry.get("id")) for i in items):
            raise HTTPException(409, f"This {_PIECE_NOUN[kind]} is already on the task; nothing was changed.")
        items.insert(min(max(int(payload.get("index") or 0), 0), len(items)), entry)
        if save_steps:
            conn.execute("UPDATE designer_pipeline_items SET subtasks = ? WHERE id = ?", (json.dumps(steps, ensure_ascii=False), item_id))
        if save_assets:
            conn.execute("UPDATE designer_pipeline_items SET task_assets = ? WHERE id = ?", (json.dumps(assets, ensure_ascii=False), item_id))
        if save_meta:
            conn.execute("""INSERT INTO task_management_item_meta (item_id, checklist, updated_by) VALUES (?, ?, ?)
                ON CONFLICT(item_id) DO UPDATE SET checklist = excluded.checklist, updated_by = excluded.updated_by, updated_at = datetime('now')""",
                         (item_id, json.dumps(items, ensure_ascii=False), restored_by))
        _write_events(conn, item_id, "/".join(step_path), [f"restored {_PIECE_NOUN[kind]} {ops_lib.quoted(entry.get('text') or entry.get('name') or '')} from the Recycle Bin"],
                      {"id": None, "name": restored_by or "Recycle Bin"})
    return {"task_id": item_id, kind: entry.get("text") or entry.get("name")}


def _all_step_ids(steps: list) -> list:
    out = []
    for st in steps:
        out.append(st.get("id"))
        out += _all_step_ids(st.get("subtasks") or [])
    return out


def can_restore(entity_type: str, payload) -> bool:
    if entity_type in ("pipeline_rule", "pipeline_subtask", "pipeline_file"):
        entry = (payload or {}).get("entry") or (payload or {}).get("rule") if isinstance(payload, dict) else None
        # Old task files have no id of their own (they are known by position), so only rules and subtasks need one.
        return (isinstance(payload.get("item_id"), int) and isinstance(entry, dict)
                and (bool(entry.get("id")) or entity_type == "pipeline_file") and isinstance(payload.get("step_path", []), list))
    if entity_type == "pipeline_list":
        return isinstance(payload, dict) and isinstance(payload.get("list"), dict) and isinstance(payload.get("task_ids"), list)
    return (entity_type == "pipeline_task" and isinstance(payload, dict)
            and isinstance(payload.get("item"), dict) and isinstance(payload["item"].get("id"), int))


def _insert(conn, table: str, row: dict) -> None:
    """Put a saved row back, keeping only columns the table still has."""
    columns = [c for c in (r[1] for r in conn.execute(f"PRAGMA table_info({table})")) if c in row]
    conn.execute(f"INSERT INTO {table} ({', '.join(columns)}) VALUES ({', '.join('?' for _ in columns)})",
                 [row[c] for c in columns])


def _restore_list(payload: dict, *, bin_id: int, restored_by: str | None) -> dict:
    """Put the list back and return its tasks to it, if they are still in TODO
    (a task someone has since moved elsewhere stays where they put it)."""
    saved = payload["list"]
    with get_db(write=True) as conn:
        if not conn.execute("UPDATE recycle_bin SET restored_at = datetime('now'), restored_by = ? WHERE id = ? AND restored_at IS NULL",
                            (restored_by, bin_id)).rowcount:
            raise HTTPException(409, "Already restored. Refresh the bin to see its current status.")
        if conn.execute("SELECT 1 FROM task_management_lists WHERE id = ? OR title = ? COLLATE NOCASE", (saved["id"], saved["title"])).fetchone():
            raise HTTPException(409, "A list with this name already exists; nothing was changed.")
        _insert(conn, "task_management_lists", saved)
        back = 0
        for task_id in payload["task_ids"]:
            back += conn.execute("UPDATE designer_pipeline_items SET board_list = ? WHERE id = ? AND board_list = 'TODO'",
                                 (saved["title"], task_id)).rowcount
    return {"list": saved["title"], "tasks_returned": back}


def restore_deleted(entity_type: str, payload: dict, *, bin_id: int, restored_by: str | None) -> dict:
    """Put the task, its stage history, tags/checklist and comments back under
    the same id, and mark the bin entry restored, in ONE transaction."""
    _ensure_schema()
    if entity_type == "pipeline_list":
        return _restore_list(payload, bin_id=bin_id, restored_by=restored_by)
    if entity_type in ("pipeline_rule", "pipeline_subtask", "pipeline_file"):
        return _restore_piece(payload, bin_id=bin_id, restored_by=restored_by)
    item = payload["item"]
    with get_db(write=True) as conn:
        if not conn.execute("UPDATE recycle_bin SET restored_at = datetime('now'), restored_by = ? WHERE id = ? AND restored_at IS NULL",
                            (restored_by, bin_id)).rowcount:
            raise HTTPException(409, "Already restored. Refresh the bin to see its current status.")
        if conn.execute("SELECT 1 FROM designer_pipeline_items WHERE id = ?", (item["id"],)).fetchone():
            raise HTTPException(409, "A task with this id already exists; nothing was changed.")
        _insert(conn, "designer_pipeline_items", item)
        for table, rows in (("designer_pipeline_stage_log", payload.get("stage_log")),
                            ("task_management_item_meta", payload.get("meta")),
                            ("task_management_runs", payload.get("runs")),
                            ("task_management_activity", payload.get("activity"))):
            for row in rows or []:
                _insert(conn, table, row)
    return {"task_id": item["id"]}


# ---------------------------------------------------------------- comments
@router.post("/tasks/{item_id}/comments")
def add_comment(item_id: int, payload: CommentIn, user: dict = Depends(require_section(SECTIONS))):
    _ensure_schema()
    body = payload.body.strip()
    if not body:
        raise HTTPException(status_code=400, detail="Write something first")
    with get_db(write=True) as conn:
        if not conn.execute("SELECT 1 FROM designer_pipeline_items WHERE id = ?", (item_id,)).fetchone():
            raise HTTPException(status_code=404, detail="Task not found")
        cursor = conn.execute(
            "INSERT INTO task_management_activity (item_id, step_id, kind, body, actor_id, actor_name) VALUES (?, ?, 'comment', ?, ?, ?)",
            (item_id, payload.step_id.strip("/"), body, user.get("id"), _who(user)),
        )
        row = conn.execute("SELECT * FROM task_management_activity WHERE id = ?", (cursor.lastrowid,)).fetchone()
    return _activity_out(row, user)


def _own_comment(conn, comment_id: int, user: dict):
    row = conn.execute(
        "SELECT * FROM task_management_activity WHERE id = ? AND kind = 'comment' AND deleted_at IS NULL", (comment_id,)
    ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Comment not found")
    if row["actor_id"] != user.get("id") and user.get("role") != authz.ADMIN:
        raise HTTPException(status_code=403, detail="You can change only your own comments")
    return row


@router.patch("/comments/{comment_id}")
def edit_comment(comment_id: int, payload: CommentEditIn, user: dict = Depends(require_section(SECTIONS))):
    _ensure_schema()
    body = payload.body.strip()
    if not body:
        raise HTTPException(status_code=400, detail="Write something first")
    with get_db(write=True) as conn:
        _own_comment(conn, comment_id, user)
        conn.execute("UPDATE task_management_activity SET body = ?, edited_at = datetime('now') WHERE id = ?", (body, comment_id))
        row = conn.execute("SELECT * FROM task_management_activity WHERE id = ?", (comment_id,)).fetchone()
    return _activity_out(row, user)


@router.delete("/comments/{comment_id}")
def delete_comment(comment_id: int, user: dict = Depends(require_section(SECTIONS))):
    _ensure_schema()
    with get_db(write=True) as conn:
        _own_comment(conn, comment_id, user)
        conn.execute("UPDATE task_management_activity SET deleted_at = datetime('now') WHERE id = ?", (comment_id,))
    return {"ok": True}


# ---------------------------------------------------------------- page activity
def _activity_scope(conn, list_id: Optional[str], space_id: Optional[str]) -> tuple[str, list]:
    """SQL that keeps one board's or one space's tasks (alias p), so LIMIT and the
    cursor count only those. A task with no list follows the board's rule: DONE
    when it is Done, otherwise TODO."""
    if not list_id and not space_id:
        return "", []
    column, value = ("id", list_id) if list_id else ("space_id", space_id)
    titles = [r["title"].strip().lower() for r in conn.execute(f"SELECT title FROM task_management_lists WHERE {column} = ?", (value,))]
    if not titles:
        return " AND 0", []
    marks = ", ".join("?" for _ in titles)
    home = """CASE WHEN TRIM(COALESCE(p.board_list, '')) <> '' THEN LOWER(TRIM(p.board_list))
                   WHEN LOWER(COALESCE(p.manual_status, '')) = 'done' THEN 'done' ELSE 'todo' END"""
    return f" AND {home} IN ({marks})", titles


@router.get("/activity")
def get_activity(
    connectionKey: str = Query(..., min_length=1, max_length=200),
    listId: Optional[str] = Query(None, max_length=80),
    spaceId: Optional[str] = Query(None, max_length=80),
    before: Optional[str] = Query(None, max_length=80),
    limit: int = Query(50, ge=1, le=100),
    user: dict = Depends(require_section(SECTIONS)),
):
    """Newest-first feed of one board (listId), one space (spaceId) or everything:
    comments and changes made here,
    status/priority/style changes from every tab (audit_logs), and creations.
    The cursor is "<timestamp>|<entry id>", so entries sharing a second are
    never skipped between pages."""
    _ensure_schema()
    key = connectionKey.strip()
    cursor_time, _, cursor_id = (before or "").partition("|")
    cursor = (_sort_key(cursor_time), cursor_id) if before else ("9999-12-31T23:59:59.999999", "")
    cursor_key = cursor[0]
    # Each source stores timestamps in its own shape; filter loosely in SQL
    # (inclusive, second precision) and exactly in Python below.
    loose_space = cursor_key[:19].replace("T", " ")
    loose_iso = cursor_key[:19] + ".999999"
    fetch = limit + 20
    with get_db() as conn:
        scope, scope_args = _activity_scope(conn, listId, spaceId)
        ours = conn.execute(
            f"""SELECT a.*, p.image_label FROM task_management_activity a
               JOIN designer_pipeline_items p ON p.id = a.item_id
               WHERE p.connection_key = ? AND a.deleted_at IS NULL AND a.created_at <= ?{scope}
               ORDER BY a.created_at DESC, a.id DESC LIMIT ?""",
            (key, loose_space, *scope_args, fetch),
        ).fetchall()
        logs = conn.execute(
            f"""SELECT l.id, l.user_id, l.action, l.old_value, l.new_value, l.created_at, p.id AS item_id, p.image_label
               FROM audit_logs l JOIN designer_pipeline_items p ON l.resource_id = CAST(p.id AS TEXT)
               WHERE l.resource_type = 'designer_pipeline_item' AND p.connection_key = ? AND l.created_at <= ?{scope}
               ORDER BY l.created_at DESC LIMIT ?""",
            (key, loose_iso, *scope_args, fetch),
        ).fetchall()
        created = conn.execute(
            f"""SELECT p.id, p.image_label, p.created_at, p.created_by FROM designer_pipeline_items p
               WHERE p.connection_key = ? AND p.created_at <= ?{scope}
                 AND NOT EXISTS (SELECT 1 FROM audit_logs l WHERE l.resource_type = 'designer_pipeline_item'
                                 AND l.resource_id = CAST(p.id AS TEXT) AND l.action LIKE '%.create')
               ORDER BY p.created_at DESC LIMIT ?""",
            (key, loose_space, *scope_args, fetch),
        ).fetchall()
    names = _user_names([log["user_id"] for log in logs] + [c["created_by"] for c in created])

    entries = [
        {**_activity_out(a, user), "item_id": a["item_id"], "item_title": a["image_label"], "sort": _sort_key(a["created_at"])}
        for a in ours
    ]
    entries += [
        {"id": f"l{log['id']}", "kind": "history", "body": _log_line(log), "step_id": "", "actor": names.get(log["user_id"], "Someone"),
         "created_at": _iso(log["created_at"]), "edited_at": None, "can_edit": False,
         "item_id": log["item_id"], "item_title": log["image_label"], "sort": _sort_key(log["created_at"])}
        for log in logs
    ]
    entries += [
        {"id": f"c{c['id']}", "kind": "history", "body": "created this task", "step_id": "", "actor": names.get(c["created_by"], "Someone"),
         "created_at": _iso(c["created_at"]), "edited_at": None, "can_edit": False,
         "item_id": c["id"], "item_title": c["image_label"], "sort": _sort_key(c["created_at"])}
        for c in created
    ]
    entries = sorted(
        (e for e in entries if not before or (e["sort"], e["id"]) < cursor),
        key=lambda e: (e["sort"], e["id"]), reverse=True,
    )[:limit]
    next_cursor = f"{entries[-1]['sort']}|{entries[-1]['id']}" if len(entries) == limit else None
    for entry in entries:
        entry.pop("sort")
    return {"entries": entries, "next_before": next_cursor}
