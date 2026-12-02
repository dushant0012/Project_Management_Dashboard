"""
Task Tracker — REST API (doc §2, §3, §4, §6, §13, §14, §15, §16, §18).

Every endpoint here answers the doc's five questions before it writes anything:

    WHO      → get_current_user (JWT, hitl.db)
    WHAT     → the Pydantic body; roles get an explicit field whitelist
    WHERE    → _require_roles / _section_guard
    WHEN     → services.task_state_machine.validate_transition
    PROOF    → services.task_proof_validator

§21 is the reason all five run server-side even when the UI would never offer
the action: a hand-built request must fail exactly like a clicked button would.

Route order matters — the literal paths (/templates, /management/..., /workload/...)
are declared before /{task_id} so they are never parsed as an id.
"""
from __future__ import annotations

import os
import re
import sqlite3
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from auth import get_current_user
import authz
from database import get_db
from services import management_metrics_service as metrics
from services import task_directory
from services import task_proof_validator as proof
from services import task_state_machine as machine
from services.task_tracker_schema import (
    EVIDENCE_KINDS,
    PRIORITIES,
    STATUSES,
    SYNC_STATUSES,
    ensure_task_tracker_schema,
)

router = APIRouter(prefix="/api/v1/tasks", tags=["Task Tracker"])

UPLOAD_ROOT = Path(__file__).resolve().parent.parent / "uploads" / "tasks"

# Sections the task popup can render.  Until the central permission system
# lands, employees see everything about their own task except the manager's
# private notes — which is exactly the split the existing sheet already had.
ALL_SECTIONS = ("overview", "checklist", "evidence", "escalation", "history", "manager_notes")
EMPLOYEE_SECTIONS = ("overview", "checklist", "evidence", "escalation", "history")
TASK_SECTION_PERMISSIONS = {
    "overview": authz.TASK_OVERVIEW_VIEW,
    "checklist": authz.TASK_CHECKLIST_VIEW,
    "evidence": authz.TASK_EVIDENCE_VIEW,
    "escalation": authz.TASK_ESCALATION_VIEW,
    "history": authz.TASK_HISTORY_VIEW,
    "manager_notes": authz.TASK_MANAGER_NOTES_VIEW,
}


# ── Integration seam for the RBAC module (Keshav) ────────────────────────────
#
# The permission system is another engineer's scope.  Rather than stub it out,
# this module enforces its own role rules now and hands over automatically once
# `services.rbac` exists: nothing here needs editing on that day.

def _section_permissions_for_task(authorizer: authz.Authorizer, task: dict) -> list[str]:
    ctx = {
        "created_by": task.get("created_by"),
        "assignee_ids": [task["assignee_id"]] if task.get("assignee_id") is not None else [],
        "department_id": task.get("department_id"),
    }
    return [
        section
        for section, permission in TASK_SECTION_PERMISSIONS.items()
        if authorizer.is_allowed(permission=permission, resource_ctx=ctx)
    ]


def _enforce_task_view(authorizer: authz.Authorizer, task: dict) -> None:
    ctx = {
        "created_by": task.get("created_by"),
        "assignee_ids": [task["assignee_id"]] if task.get("assignee_id") is not None else [],
        "department_id": task.get("department_id"),
    }
    authorizer.enforce(permission=authz.TASK_VIEW, resource_ctx=ctx)


def _manager_departments(user: dict, requested_department_id: Optional[int] = None):
    role = task_directory.normalize_role(user.get("role"))
    if role != "manager":
        return requested_department_id
    departments = authz.resolve_departments(user)
    if not departments:
        return []
    if requested_department_id is None:
        return departments
    if requested_department_id not in departments:
        raise HTTPException(status_code=403, detail={
            "error": "forbidden",
            "message": "You can only access your managed departments",
        })
    return [requested_department_id]


def _role_of(user: dict) -> str:
    return task_directory.normalize_role(user.get("role"))


def _task_resource_ctx(task: dict) -> dict:
    assignee_id = task.get("assignee_id")
    return {
        "created_by": task.get("created_by"),
        "assignee_ids": [assignee_id] if assignee_id is not None else [],
        "department_id": task.get("department_id"),
    }




# ── Helpers ──────────────────────────────────────────────────────────────────

def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def _client_ip(request: Request) -> Optional[str]:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else None


def _log_activity(
    conn: sqlite3.Connection,
    *,
    task_id: int,
    user: dict,
    action: str,
    old_value: Any = None,
    new_value: Any = None,
    reason: str | None = None,
    ip: str | None = None,
) -> None:
    """Write the module's own trail, and the central audit log when it exists.

    Both writes use the caller's connection so they commit or roll back with
    the change they describe — an audit row that outlives a rolled-back update
    would be worse than no audit row at all.
    """
    conn.execute(
        "INSERT INTO task_activity"
        " (task_id, user_id, user_name, user_role, action, old_value, new_value,"
        "  reason, ip_address, created_at)"
        " VALUES (?,?,?,?,?,?,?,?,?,?)",
        (
            task_id, user.get("id"), user.get("name") or user.get("email"),
            _role_of(user), action,
            None if old_value is None else str(old_value),
            None if new_value is None else str(new_value),
            reason, ip, _now(),
        ),
    )
    try:
        from services.audit_log import write_audit  # type: ignore
    except ImportError:
        return
    write_audit(
        conn, user=user, action=f"task.{action}", object_type="task", object_id=task_id,
        old_value=old_value, new_value=new_value, reason=reason, ip=ip,
    )


def _next_display_id(conn: sqlite3.Connection) -> str:
    row = conn.execute("SELECT COALESCE(MAX(id), 0) AS n FROM tasks").fetchone()
    return f"TSK-{row['n'] + 1:06d}"


def _fetch_task(conn: sqlite3.Connection, task_id: int) -> dict:
    row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail={"error": "not_found", "message": "Task not found"})
    return dict(row)


def _assert_can_see(task: dict, user: dict, role: str) -> None:
    """Legacy call-site compatibility shim."""
    del role
    authz.Authorizer(user).enforce(
        permission=authz.TASK_VIEW, resource_ctx=_task_resource_ctx(task)
    )


def _assert_version(task: dict, expected: int) -> None:
    """Reject a stale write before any other validation runs.

    Order matters: a caller working from an old copy of the task would
    otherwise be told its checklist is incomplete when someone has just
    completed it.  "Refresh and look again" is the only honest answer to a
    stale request, so it is the first one given.
    """
    if task["version"] != expected:
        raise HTTPException(
            status_code=409,
            detail={
                "error": "version_conflict",
                "message": "Someone else updated this task while you were working on it. Refresh and try again.",
                "your_version": expected,
                "current_version": task["version"],
            },
        )


def _bump(conn: sqlite3.Connection, task_id: int, expected_version: int, sets: list[str], args: list) -> None:
    """Apply an update guarded by the optimistic lock.

    Two managers approving the same task at the same moment is not theoretical —
    it is what happens when a notification goes to a group chat.
    """
    sql = f"UPDATE tasks SET {', '.join(sets + ['version = version + 1', 'updated_at = ?'])}" \
          " WHERE id = ? AND version = ?"
    changed = conn.execute(sql, [*args, _now(), task_id, expected_version]).rowcount
    if changed == 0:
        raise HTTPException(
            status_code=409,
            detail={
                "error": "version_conflict",
                "message": "Someone else updated this task while you were working on it. Refresh and try again.",
            },
        )


def _serialise(rows: list[dict], user: Optional[dict] = None) -> list[dict]:
    """Attach resolved names, and the caller's next legal moves when known.

    Every mutation returns the task through here, so a client that has just
    changed a status immediately knows which buttons are now valid without a
    second round-trip — and without ever computing the matrix itself.
    """
    task_directory.attach_names(rows, "assignee_id", "escalation_owner_id", "created_by")
    if user is not None:
        role = _role_of(user)
        for row in rows:
            row["allowed_transitions"] = machine.allowed_transitions_for(row, role, user["id"])
    return rows


# ── Request models ───────────────────────────────────────────────────────────

class EvidenceLink(BaseModel):
    kind: Literal["screenshot", "video", "document", "sheet", "shopify", "other"] = "other"
    url: str
    caption: Optional[str] = None


class TaskCreate(BaseModel):
    title: str = Field(..., min_length=3, max_length=300)
    description: Optional[str] = None
    template_id: Optional[int] = None
    assignee_id: Optional[int] = None
    escalation_owner_id: Optional[int] = None
    department_id: Optional[int] = None
    due_date: Optional[str] = None
    priority: str = "Medium"
    # Ad-hoc checklist for a task created without a template, or extra items on
    # top of one.  Sent with the create so the task is never briefly live with
    # no checks on it — a task whose rules arrive a second later is a task
    # somebody can complete in that second.
    checklist: list["TemplateChecklistItem"] = []
    tag_process: Optional[str] = None
    tag_store: Optional[str] = None
    tag_channel: Optional[str] = None
    tag_system: Optional[str] = None
    tag_role: Optional[str] = None
    source_system: Optional[str] = None
    source_record_id: Optional[str] = None
    sop_id: Optional[str] = None
    sop_version: Optional[str] = None
    sop_run_id: Optional[int] = None


class TaskPatch(BaseModel):
    """Metadata edits.  Which of these an employee may actually send is
    whitelisted server-side in the handler — §1 bars them from owner, market,
    pipeline and department.

    ``extra="forbid"`` matters more than it looks.  With Pydantic's default,
    an unknown key is dropped before the handler ever sees it, so an employee
    hand-building ``{"assignee_id": 456}`` against a model that omitted the
    field got back "No fields to update" — a refusal by accident, phrased as
    if nothing had been asked for.  §21 wants the attempt refused on its
    merits and logged, so every field the API accepts is declared here and
    anything else is named and rejected.
    """
    model_config = ConfigDict(extra="forbid")

    assignee_id: Optional[int] = None
    escalation_owner_id: Optional[int] = None
    title: Optional[str] = None
    description: Optional[str] = None
    priority: Optional[str] = None
    due_date: Optional[str] = None
    department_id: Optional[int] = None
    tag_process: Optional[str] = None
    tag_store: Optional[str] = None
    tag_channel: Optional[str] = None
    tag_system: Optional[str] = None
    tag_role: Optional[str] = None
    employee_notes: Optional[str] = None
    manager_notes: Optional[str] = None
    sync_status: Optional[str] = None
    validation_status: Optional[str] = None
    validation_message: Optional[str] = None
    version: int


EMPLOYEE_EDITABLE = {"description", "employee_notes", "version"}

# Changing either of these is delegation (§5), not an ordinary field edit.
DELEGATION_FIELDS = {"assignee_id", "escalation_owner_id"}


class StatusChange(BaseModel):
    status: str
    version: int
    reason: Optional[str] = None


class BlockRequest(BaseModel):
    blocked_reason: str
    detailed_description: str
    escalation_owner_id: Optional[int] = None
    evidence: list[EvidenceLink] = []
    version: int


class UnblockRequest(BaseModel):
    resolution_notes: str = Field(..., min_length=3)
    version: int


class ApprovalRequest(BaseModel):
    version: int
    reason: Optional[str] = None


class ChecklistToggle(BaseModel):
    is_completed: bool
    evidence_id: Optional[int] = None


class ChecklistItemAdd(BaseModel):
    label: str = Field(..., min_length=2, max_length=300)
    is_mandatory: bool = True
    requires_proof: bool = False


class AssignRequest(BaseModel):
    assignee_id: Optional[int] = None
    escalation_owner_id: Optional[int] = None
    reason: Optional[str] = None
    version: int


class TemplateChecklistItem(BaseModel):
    label: str
    is_mandatory: bool = True
    requires_proof: bool = False


class TemplateCreate(BaseModel):
    name: str = Field(..., min_length=3)
    description: Optional[str] = None
    department_id: Optional[int] = None
    default_priority: str = "Medium"
    due_days_offset: int = 1
    requires_approval: bool = True
    requires_evidence: bool = False
    min_evidence_count: int = 0
    escalation_user_id: Optional[int] = None
    tag_process: Optional[str] = None
    tag_store: Optional[str] = None
    tag_channel: Optional[str] = None
    tag_system: Optional[str] = None
    tag_role: Optional[str] = None
    checklist: list[TemplateChecklistItem] = []


# TaskCreate references TemplateChecklistItem as a forward reference because it
# is declared above this point; resolve it now that the class exists.
TaskCreate.model_rebuild()


# ── Task creation from a template (integration point for the SOP engine) ─────

def create_task_from_template(
    conn: sqlite3.Connection,
    *,
    template_id: Optional[int],
    title: str,
    created_by: int,
    assignee_id: Optional[int] = None,
    due_date: Optional[str] = None,
    description: Optional[str] = None,
    department_id: Optional[int] = None,
    priority: Optional[str] = None,
    tags: Optional[dict] = None,
    sop_id: Optional[str] = None,
    sop_version: Optional[str] = None,
    sop_run_id: Optional[int] = None,
    source_system: Optional[str] = None,
    source_record_id: Optional[str] = None,
    ensure_schema: bool = True,
) -> int:
    """Create a task and copy the template's checklist onto it.

    Public on purpose: the SOP engine calls this for one-click "Run SOP" and
    passes the version it resolved, which is then frozen on the task.  The
    checklist is *copied* rather than referenced so a later template edit can
    never rewrite the rules a finished run was judged against.
    """
    if ensure_schema:
        ensure_task_tracker_schema(conn)
    template = None
    if template_id is not None:
        template = conn.execute(
            "SELECT * FROM task_templates WHERE id = ? AND is_active = 1", (template_id,)
        ).fetchone()
        if not template:
            raise HTTPException(
                status_code=404,
                detail={"error": "not_found", "message": f"Template {template_id} not found or inactive"},
            )

    tags = tags or {}
    now = _now()

    def pick(key: str, fallback=None):
        value = tags.get(key)
        if value:
            return value
        if template is not None and key in template.keys():
            return template[key]
        return fallback

    if due_date is None and template is not None:
        due_date = (date.today() + timedelta(days=template["due_days_offset"] or 0)).isoformat()

    resolved_priority = priority or (template["default_priority"] if template is not None else "Medium")
    if resolved_priority not in PRIORITIES:
        raise HTTPException(
            status_code=422,
            detail={"error": "invalid_priority", "message": f"Priority must be one of {', '.join(PRIORITIES)}"},
        )

    cur = conn.execute(
        "INSERT INTO tasks"
        " (display_id, title, description, template_id, sop_id, sop_version, sop_run_id,"
        "  assignee_id, created_by, escalation_owner_id, department_id, status, priority,"
        "  due_date, tag_process, tag_store, tag_channel, tag_system, tag_role,"
        "  source_system, source_record_id, last_sync_time, sync_status, created_at, updated_at)"
        " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (
            _next_display_id(conn), title.strip(), description, template_id,
            sop_id, sop_version, sop_run_id,
            assignee_id, created_by,
            template["escalation_user_id"] if template is not None else None,
            department_id if department_id is not None
            else (template["department_id"] if template is not None else None),
            template["default_status"] if template is not None else "Not Started",
            resolved_priority, due_date,
            pick("tag_process"), pick("tag_store"), pick("tag_channel"),
            pick("tag_system"), pick("tag_role"),
            source_system, source_record_id,
            now if source_system else None,
            "Synced", now, now,
        ),
    )
    task_id = cur.lastrowid

    if template is not None:
        items = conn.execute(
            "SELECT label, is_mandatory, requires_proof, sort_order"
            "  FROM task_template_checklists WHERE template_id = ? ORDER BY sort_order, id",
            (template_id,),
        ).fetchall()
        conn.executemany(
            "INSERT INTO task_checklists (task_id, label, is_mandatory, requires_proof, sort_order)"
            " VALUES (?,?,?,?,?)",
            [(task_id, i["label"], i["is_mandatory"], i["requires_proof"], i["sort_order"]) for i in items],
        )
    return task_id


# ── Filter metadata ──────────────────────────────────────────────────────────

@router.get("/meta/filters")
def filter_options(user: dict = Depends(get_current_user)):
    """§18 — everything the filter toolbar needs, in one round trip."""
    with get_db() as conn:
        ensure_task_tracker_schema(conn)

        def distinct(column: str) -> list[str]:
            return [
                r[column] for r in conn.execute(
                    f"SELECT DISTINCT {column} AS {column} FROM tasks"
                    f" WHERE {column} IS NOT NULL AND {column} <> '' ORDER BY {column}"
                )
            ]

        tags = {name: distinct(f"tag_{name}") for name in ("process", "store", "channel", "system", "role")}
        departments = [dict(r) for r in conn.execute("SELECT id, name FROM departments ORDER BY name")]
        departments = [
            department for department in departments
            if str(department.get("name") or "").strip().lower() != "canva"
        ]
        if not departments:
            fallback_departments = [
                "Ads",
                "Content",
                "Customer Service",
                "Hubstaff",
                "Listing",
                "Products",
                "SEO",
                "ShipStation",
            ]
            departments = [
                {"id": index + 1, "name": name}
                for index, name in enumerate(fallback_departments)
            ]
        templates = [
            dict(r) for r in conn.execute(
                "SELECT id, name FROM task_templates WHERE is_active = 1 ORDER BY name"
            )
        ]

    return {
        "statuses": list(STATUSES),
        "priorities": list(PRIORITIES),
        "sync_statuses": list(SYNC_STATUSES),
        "evidence_kinds": list(EVIDENCE_KINDS),
        "tags": tags,
        "departments": departments,
        "templates": templates,
        "assignees": task_directory.list_users(active_only=True),
        "transition_matrix": machine.matrix_rows(),
        "thresholds": metrics._thresholds(),
        "my_role": _role_of(user),
        "my_id": user["id"],
    }


# ── Templates ────────────────────────────────────────────────────────────────

@router.get("/templates")
def list_templates(authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    authorizer.enforce(permission=authz.TASK_TEMPLATE_VIEW)
    with get_db() as conn:
        ensure_task_tracker_schema(conn)
        clause = "WHERE is_active = 1"
        args: list = []
        role = _role_of(authorizer.user)
        department_scope = _manager_departments(authorizer.user, None)
        if role == "manager":
            if not department_scope:
                return []
            if isinstance(department_scope, list):
                placeholders = ",".join("?" * len(department_scope))
                clause += f" AND department_id IN ({placeholders})"
                args.extend(department_scope)
        templates = [dict(r) for r in conn.execute(
            f"SELECT * FROM task_templates {clause} ORDER BY name", args
        )]
        for template in templates:
            template["checklist"] = [dict(r) for r in conn.execute(
                "SELECT id, label, is_mandatory, requires_proof, sort_order"
                "  FROM task_template_checklists WHERE template_id = ? ORDER BY sort_order, id",
                (template["id"],),
            )]
    departments = task_directory.department_map()
    for template in templates:
        template["department_name"] = departments.get(template["department_id"])
    return templates


@router.post("/templates", status_code=201)
def create_template(body: TemplateCreate, request: Request, authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    user = authorizer.user
    authorizer.enforce(permission=authz.TASK_TEMPLATE_CREATE)
    role = _role_of(user)
    if role == "manager":
        allowed = _manager_departments(user, body.department_id)
        if not allowed:
            raise HTTPException(status_code=403, detail={
                "error": "forbidden",
                "message": "You can only create templates for managed departments",
            })
    if body.default_priority not in PRIORITIES:
        raise HTTPException(422, {"error": "invalid_priority", "message": f"Priority must be one of {PRIORITIES}"})
    now = _now()
    with get_db() as conn:
        ensure_task_tracker_schema(conn)
        if conn.execute("SELECT 1 FROM task_templates WHERE name = ?", (body.name,)).fetchone():
            raise HTTPException(409, {"error": "duplicate", "message": f"A template named '{body.name}' already exists"})
        cur = conn.execute(
            "INSERT INTO task_templates"
            " (name, description, department_id, default_status, default_priority, due_days_offset,"
            "  requires_approval, requires_evidence, min_evidence_count, escalation_user_id,"
            "  tag_process, tag_store, tag_channel, tag_system, tag_role, is_active, created_by, created_at)"
            " VALUES (?,?,?,'Not Started',?,?,?,?,?,?,?,?,?,?,?,1,?,?)",
            (
                body.name.strip(), body.description, body.department_id, body.default_priority,
                body.due_days_offset, int(body.requires_approval), int(body.requires_evidence),
                body.min_evidence_count, body.escalation_user_id,
                body.tag_process, body.tag_store, body.tag_channel, body.tag_system, body.tag_role,
                user["id"], now,
            ),
        )
        template_id = cur.lastrowid
        conn.executemany(
            "INSERT INTO task_template_checklists (template_id, label, is_mandatory, requires_proof, sort_order)"
            " VALUES (?,?,?,?,?)",
            [
                (template_id, item.label, int(item.is_mandatory), int(item.requires_proof), order)
                for order, item in enumerate(body.checklist)
            ],
        )
        # Central audit (Phase 7B) — atomic with the template insert. Templates
        # have no task_activity row of their own, so this is audit-only.
        try:
            from services.audit_log import write_audit  # type: ignore
        except ImportError:
            return {"id": template_id, "name": body.name, "checklist_items": len(body.checklist)}
        write_audit(
            conn, user=user, action="task.template.created", object_type="task_template",
            object_id=template_id, new_value=body.name, ip=_client_ip(request),
        )
    return {"id": template_id, "name": body.name, "checklist_items": len(body.checklist)}


# ── Management views ─────────────────────────────────────────────────────────

@router.get("/management/exceptions")
def management_exceptions(
    department_id: Optional[int] = Query(None),
    authorizer: authz.Authorizer = Depends(authz.get_authorizer),
):
    """§14 — the exception-focused management API."""
    user = authorizer.user
    scoped_departments = _manager_departments(user, department_id)
    if user.get("role") == "admin":
        scoped_departments = department_id
    return metrics.management_exceptions(department_id=scoped_departments)


@router.get("/workload/metrics")
def workload_metrics(
    department_id: Optional[int] = Query(None),
    use_cache: bool = Query(False, description="Serve the materialised cache; response still reports computed_at"),
    authorizer: authz.Authorizer = Depends(authz.get_authorizer),
):
    """§15 — workload derived from real task rows, never from typed-in numbers."""
    user = authorizer.user
    scoped_departments = _manager_departments(user, department_id)
    if user.get("role") == "admin":
        scoped_departments = department_id
    return metrics.workload_metrics(department_id=scoped_departments, use_cache=use_cache)


@router.get("/workload/me")
def my_workload(user: dict = Depends(get_current_user)):
    """An employee's own numbers.  Same calculation, scoped to themselves —
    management's view stays management's."""
    with get_db() as conn:
        ensure_task_tracker_schema(conn)
        rows = metrics.calculate_workload(conn)
    mine = next((r for r in rows if r["user_id"] == user["id"]), None)
    return mine or {
        "user_id": user["id"],
        "user_name": user.get("name"),
        "assigned_tasks": 0, "active_tasks": 0, "overdue_tasks": 0, "blocked_tasks": 0,
        "pending_approval": 0, "due_today": 0, "due_this_week": 0,
        "load_score": 0.0, "is_overloaded": False,
    }


# ── List (§18) ───────────────────────────────────────────────────────────────

@router.get("")
def list_tasks(
    status: Optional[str] = Query(None, description="Comma-separated list"),
    priority: Optional[str] = Query(None),
    assignee_id: Optional[int] = Query(None),
    department_id: Optional[int] = Query(None),
    template_id: Optional[int] = Query(None),
    tag_process: Optional[str] = Query(None),
    tag_store: Optional[str] = Query(None),
    tag_channel: Optional[str] = Query(None),
    tag_system: Optional[str] = Query(None),
    tag_role: Optional[str] = Query(None),
    sync_status: Optional[str] = Query(None),
    overdue: Optional[bool] = Query(None),
    due_before: Optional[str] = Query(None),
    due_after: Optional[str] = Query(None),
    sop_run_id: Optional[int] = Query(None),
    include_archived: bool = Query(False),
    q: Optional[str] = Query(None, description="Free text over title, description and display id"),
    sort: str = Query("due_date", pattern="^(due_date|priority|status|updated_at|created_at|title)$"),
    direction: str = Query("asc", pattern="^(asc|desc)$"),
    limit: int = Query(200, ge=1, le=1000),
    offset: int = Query(0, ge=0),
    authorizer: authz.Authorizer = Depends(authz.get_authorizer),
):
    """Multi-dimensional filtering over every §18 tag plus lifecycle state.

    Employees are scoped to their own tasks in SQL rather than filtered in the
    response, so a task they may not see never leaves the database.
    """
    user = authorizer.user
    role = _role_of(user)
    where: list[str] = []
    args: list = []

    if not include_archived:
        where.append("t.is_archived = 0")

    if role == "employee":
        where.append("t.assignee_id = ?")
        args.append(user["id"])
    elif role == "manager":
        managed_departments = _manager_departments(user, department_id)
        if not managed_departments:
            where.append("1=0")
        else:
            department_ids = managed_departments
            if not isinstance(department_ids, list):
                department_ids = [department_ids]
            if department_ids:
                placeholders = ",".join("?" * len(department_ids))
                where.append(f"t.department_id IN ({placeholders})")
                args.extend(department_ids)
    elif assignee_id is not None:
        where.append("t.assignee_id = ?")
        args.append(assignee_id)

    if status:
        wanted = [s.strip() for s in status.split(",") if s.strip()]
        unknown = [s for s in wanted if s not in STATUSES]
        if unknown:
            raise HTTPException(400, {"error": "invalid_status", "message": f"Unknown status: {', '.join(unknown)}"})
        where.append(f"t.status IN ({','.join('?' * len(wanted))})")
        args.extend(wanted)

    if priority:
        wanted = [p.strip() for p in priority.split(",") if p.strip()]
        where.append(f"t.priority IN ({','.join('?' * len(wanted))})")
        args.extend(wanted)

    for column, value in (
        ("template_id", template_id),
        ("tag_process", tag_process), ("tag_store", tag_store), ("tag_channel", tag_channel),
        ("tag_system", tag_system), ("tag_role", tag_role), ("sync_status", sync_status),
        ("sop_run_id", sop_run_id),
    ):
        if value is not None:
            where.append(f"t.{column} = ?")
            args.append(value)

    if overdue is True:
        # The empty-string guard matters: SQLite compares '' as less than any
        # date, so without it every task with no due date reads as overdue.
        where.append(
            "t.due_date IS NOT NULL AND t.due_date <> '' AND t.due_date < ?"
            " AND t.status NOT IN ('Complete','Approved')"
        )
        args.append(date.today().isoformat())
    elif overdue is False:
        where.append(
            "(t.due_date IS NULL OR t.due_date = '' OR t.due_date >= ?"
            " OR t.status IN ('Complete','Approved'))"
        )
        args.append(date.today().isoformat())

    if due_before:
        where.append("t.due_date IS NOT NULL AND t.due_date <> '' AND t.due_date <= ?")
        args.append(due_before)
    if due_after:
        where.append("t.due_date IS NOT NULL AND t.due_date <> '' AND t.due_date >= ?")
        args.append(due_after)

    if q:
        where.append("(t.title LIKE ? OR t.description LIKE ? OR t.display_id LIKE ?)")
        needle = f"%{q.strip()}%"
        args.extend([needle, needle, needle])

    clause = f" WHERE {' AND '.join(where)}" if where else ""

    # Priority and status sort by workflow order, not alphabetically: "Urgent"
    # belongs at the top, and "Approved" after "Complete" rather than first.
    status_case = " ".join(f"WHEN '{s}' THEN {i}" for i, s in enumerate(STATUSES))
    order_expr = {
        "priority": "CASE t.priority WHEN 'Urgent' THEN 0 WHEN 'High' THEN 1"
                    " WHEN 'Medium' THEN 2 ELSE 3 END",
        "status": f"CASE t.status {status_case} END",
        # Tasks with no due date sort last rather than leading the queue.
        "due_date": "CASE WHEN t.due_date IS NULL OR t.due_date = '' THEN 1 ELSE 0 END, t.due_date",
    }.get(sort, f"t.{sort}")
    order_dir = "DESC" if direction == "desc" else "ASC"

    with get_db() as conn:
        ensure_task_tracker_schema(conn)
        total = conn.execute(f"SELECT COUNT(*) AS n FROM tasks t{clause}", args).fetchone()["n"]
        rows = [dict(r) for r in conn.execute(
            f"SELECT t.* FROM tasks t{clause} ORDER BY {order_expr} {order_dir}, t.id DESC"
            " LIMIT ? OFFSET ?",
            [*args, limit, offset],
        )]
        rows = authorizer.filter_rows(authz.TASK_VIEW, rows, _task_resource_ctx)
        open_blocks = {
            r["task_id"]: dict(r) for r in conn.execute(
                "SELECT task_id, blocked_reason, blocked_at, escalation_owner_id"
                "  FROM task_escalations WHERE resolution_status = 'Open'"
            )
        }

        # Counts the board cards show: "3/5 checks" and a paperclip with a
        # number.  Two grouped queries scoped to this page's ids rather than one
        # query per card — a 100-row board would otherwise issue 200 of them.
        page_ids = [row["id"] for row in rows]
        checklist_stats: dict[int, dict] = {}
        evidence_counts: dict[int, int] = {}
        if page_ids:
            placeholders = ",".join("?" * len(page_ids))
            checklist_stats = {
                r["task_id"]: dict(r) for r in conn.execute(
                    "SELECT task_id, COUNT(*) AS total,"
                    "       SUM(is_completed) AS done,"
                    "       SUM(is_mandatory) AS mandatory,"
                    "       SUM(is_mandatory AND NOT is_completed) AS mandatory_open"
                    f" FROM task_checklists WHERE task_id IN ({placeholders})"
                    " GROUP BY task_id",
                    page_ids,
                )
            }
            evidence_counts = {
                r["task_id"]: r["n"] for r in conn.execute(
                    "SELECT task_id, COUNT(*) AS n FROM task_evidence"
                    f" WHERE task_id IN ({placeholders}) GROUP BY task_id",
                    page_ids,
                )
            }

    today = date.today().isoformat()
    for row in rows:
        due = row.get("due_date") or ""
        row["is_overdue"] = bool(due and due < today and row["status"] not in ("Complete", "Approved"))
        row["days_overdue"] = (
            (date.today() - date.fromisoformat(due)).days if row["is_overdue"] else 0
        )
        row["allowed_transitions"] = machine.allowed_transitions_for(row, _role_of(user), user["id"])
        block = open_blocks.get(row["id"])
        row["open_blocker"] = block["blocked_reason"] if block else None

        stats = checklist_stats.get(row["id"]) or {}
        row["checklist_total"] = stats.get("total") or 0
        row["checklist_done"] = stats.get("done") or 0
        row["checklist_mandatory_open"] = stats.get("mandatory_open") or 0
        row["evidence_count"] = evidence_counts.get(row["id"]) or 0

    return {
        "total": total,
        "limit": limit,
        "offset": offset,
        "role": role,
        "tasks": _serialise(rows),
    }


@router.get("/export/csv")
def export_csv(
    status: Optional[str] = Query(None),
    department_id: Optional[int] = Query(None),
    authorizer: authz.Authorizer = Depends(authz.get_authorizer),
):
    user = authorizer.user
    import csv
    import io

    listing = list_tasks(  # reuse the same filtering and scoping
        status=status, priority=None, assignee_id=None, department_id=department_id,
        template_id=None, tag_process=None, tag_store=None, tag_channel=None,
        tag_system=None, tag_role=None, sync_status=None, overdue=None,
        due_before=None, due_after=None, sop_run_id=None, include_archived=False,
        q=None, sort="due_date", direction="asc", limit=1000, offset=0, authorizer=authorizer,
    )

    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow([
        "Task ID", "Title", "Status", "Priority", "Assignee", "Department",
        "Due Date", "Overdue Days", "Process", "Store", "System",
        "SOP Version", "Sync Status", "Updated",
    ])
    for task in listing["tasks"]:
        writer.writerow([
            task["display_id"], task["title"], task["status"], task["priority"],
            task.get("assignee_name") or "", task.get("department_name") or "",
            task.get("due_date") or "", task["days_overdue"],
            task.get("tag_process") or "", task.get("tag_store") or "", task.get("tag_system") or "",
            task.get("sop_version") or "", task.get("sync_status") or "", task.get("updated_at") or "",
        ])
    buffer.seek(0)
    return StreamingResponse(
        iter([buffer.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=task-tracker.csv"},
    )


# ── Create ───────────────────────────────────────────────────────────────────

@router.post("", status_code=201)
def create_task(
    body: TaskCreate,
    request: Request,
    authorizer: authz.Authorizer = Depends(authz.get_authorizer),
):
    user = authorizer.user
    create_department_id = body.department_id
    if user.get("role") == "manager":
        managed_departments = _manager_departments(user, body.department_id)
        if body.department_id is None:
            if not managed_departments:
                raise HTTPException(status_code=403, detail="Manager must belong to a managed department to create tasks")
            if len(managed_departments) == 1:
                create_department_id = managed_departments[0]
            else:
                raise HTTPException(
                    status_code=400,
                    detail="Manager must specify a department when managing multiple departments",
                )
        else:
            create_department_id = body.department_id

    authorizer.enforce(permission=authz.TASK_CREATE, resource_ctx=_task_resource_ctx({
        "created_by": user["id"], "assignee_id": body.assignee_id, "department_id": create_department_id,
    }))
    for label, user_id in (("assignee", body.assignee_id), ("escalation owner", body.escalation_owner_id)):
        if user_id is not None and not task_directory.user_exists(user_id):
            raise HTTPException(
                422, {"error": "unknown_user", "message": f"No user with id {user_id} for {label}"}
            )
    if body.due_date:
        try:
            date.fromisoformat(body.due_date)
        except ValueError:
            raise HTTPException(422, {"error": "invalid_date", "message": "due_date must be YYYY-MM-DD"})

    with get_db() as conn:
        task_id = create_task_from_template(
            conn,
            template_id=body.template_id,
            title=body.title,
            created_by=user["id"],
            assignee_id=body.assignee_id,
            due_date=body.due_date,
            description=body.description,
            department_id=create_department_id,
            priority=body.priority,
            tags={
                "tag_process": body.tag_process, "tag_store": body.tag_store,
                "tag_channel": body.tag_channel, "tag_system": body.tag_system,
                "tag_role": body.tag_role,
            },
            sop_id=body.sop_id, sop_version=body.sop_version, sop_run_id=body.sop_run_id,
            source_system=body.source_system, source_record_id=body.source_record_id,
        )

        # An explicit escalation owner wins over the template's default: the
        # person creating the task knows who is actually covering this week.
        if body.escalation_owner_id is not None:
            conn.execute(
                "UPDATE tasks SET escalation_owner_id = ? WHERE id = ?",
                (body.escalation_owner_id, task_id),
            )

        if body.checklist:
            # Appended after the template's own items, so a template-backed task
            # keeps its standard checks in order and the extras follow.
            start = conn.execute(
                "SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM task_checklists WHERE task_id = ?",
                (task_id,),
            ).fetchone()["n"]
            conn.executemany(
                "INSERT INTO task_checklists (task_id, label, is_mandatory, requires_proof, sort_order)"
                " VALUES (?,?,?,?,?)",
                [
                    (task_id, item.label.strip(), int(item.is_mandatory), int(item.requires_proof), start + offset)
                    for offset, item in enumerate(body.checklist)
                    if item.label.strip()
                ],
            )

        _log_activity(conn, task_id=task_id, user=user, action="created",
                      new_value=body.title, ip=_client_ip(request))
        task = _fetch_task(conn, task_id)
    return _serialise([task])[0]


# ── Detail ───────────────────────────────────────────────────────────────────

@router.get("/{task_id}")
def get_task(task_id: int, authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    """§7 — restricted sections are never queried, let alone returned.

    Filtering the response after loading everything would still put the data on
    the wire; this only reads what the caller is allowed to see.
    """
    user = authorizer.user
    role = _role_of(user)
    with get_db() as conn:
        ensure_task_tracker_schema(conn)
        task = _fetch_task(conn, task_id)
        _enforce_task_view(authorizer, task)
        sections = _section_permissions_for_task(authorizer, task)

        payload: dict[str, Any] = {
            "task": _serialise([task])[0],
            "sections": sections,
            "version": task["version"],
            "allowed_transitions": machine.allowed_transitions_for(task, role, user["id"]),
            "can_delegate": authorizer.is_allowed(permission=authz.TASK_DELEGATE, resource_ctx=_task_resource_ctx(task)),
        }

        if "checklist" in sections:
            payload["checklist"] = [dict(r) for r in conn.execute(
                "SELECT * FROM task_checklists WHERE task_id = ? ORDER BY sort_order, id", (task_id,)
            )]
        if "evidence" in sections:
            payload["evidence"] = task_directory.attach_names(
                [dict(r) for r in conn.execute(
                    "SELECT * FROM task_evidence WHERE task_id = ? ORDER BY uploaded_at DESC", (task_id,)
                )],
                "uploaded_by",
            )
        if "escalation" in sections:
            payload["escalations"] = task_directory.attach_names(
                [dict(r) for r in conn.execute(
                    "SELECT * FROM task_escalations WHERE task_id = ? ORDER BY blocked_at DESC", (task_id,)
                )],
                "blocked_by", "escalation_owner_id", "resolved_by",
            )
        if "history" in sections:
            payload["history"] = [dict(r) for r in conn.execute(
                "SELECT * FROM task_activity WHERE task_id = ? ORDER BY created_at DESC, id DESC LIMIT 200",
                (task_id,),
            )]
        payload["readiness"] = proof.completion_readiness(conn, task)

    if "manager_notes" not in sections:
        payload["task"].pop("manager_notes", None)
    return payload


@router.get("/{task_id}/history")
def task_history(task_id: int, authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    role = _role_of(authorizer.user)
    with get_db() as conn:
        ensure_task_tracker_schema(conn)
        task = _fetch_task(conn, task_id)
        authorizer.enforce(permission=authz.TASK_HISTORY_VIEW, resource_ctx=_task_resource_ctx(task))
        return [dict(r) for r in conn.execute(
            "SELECT * FROM task_activity WHERE task_id = ? ORDER BY created_at DESC, id DESC", (task_id,)
        )]


# ── Metadata edit ────────────────────────────────────────────────────────────

@router.patch("/{task_id}")
def patch_task(task_id: int, body: TaskPatch, request: Request,
               authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    """§1 — employees cannot touch owner, department, pipeline or controlled tags.

    The whitelist is applied to the parsed body, so sending an extra field is
    refused outright rather than silently ignored: an employee who tries it
    deserves a clear answer, and the attempt lands in the activity log.
    """
    user = authorizer.user
    role = _role_of(user)
    supplied = body.model_dump(exclude_unset=True)
    supplied.pop("version", None)
    if not supplied:
        raise HTTPException(400, {"error": "empty_update", "message": "No fields to update"})

    if role == "employee":
        forbidden = sorted(set(supplied) - EMPLOYEE_EDITABLE)
        if forbidden:
            raise HTTPException(403, {
                "error": "forbidden_fields",
                "message": f"Employees cannot change: {', '.join(forbidden)}",
                "allowed": sorted(EMPLOYEE_EDITABLE - {"version"}),
            })

    for field in DELEGATION_FIELDS & set(supplied):
        value = supplied[field]
        if value is not None and not task_directory.user_exists(value):
            raise HTTPException(422, {
                "error": "unknown_user",
                "message": f"No such user for {field}: {value}",
            })

    with get_db() as conn:
        ensure_task_tracker_schema(conn)
        task = _fetch_task(conn, task_id)
        _assert_can_see(task, user, role)
        if task["status"] == "Approved" and role != "admin":
            raise HTTPException(403, {
                "error": "task_locked",
                "message": "An approved task can only be edited by an admin",
            })
        authorizer.enforce(permission=authz.TASK_EDIT, resource_ctx=_task_resource_ctx(task))
        if "assignee_id" in supplied and supplied["assignee_id"] != task["assignee_id"]:
            authorizer.enforce(permission=authz.TASK_ASSIGN, resource_ctx=_task_resource_ctx(task))
        if (
            "escalation_owner_id" in supplied
            and supplied["escalation_owner_id"] != task["escalation_owner_id"]
        ):
            authorizer.enforce(
                permission=authz.TASK_CHANGE_ESCALATION_OWNER,
                resource_ctx=_task_resource_ctx(task),
            )

        if "priority" in supplied and supplied["priority"] not in PRIORITIES:
            raise HTTPException(422, {"error": "invalid_priority", "message": f"Priority must be one of {PRIORITIES}"})
        if "sync_status" in supplied and supplied["sync_status"] not in SYNC_STATUSES:
            raise HTTPException(422, {"error": "invalid_sync_status", "message": f"Must be one of {SYNC_STATUSES}"})
        if supplied.get("due_date"):
            try:
                date.fromisoformat(supplied["due_date"])
            except ValueError:
                raise HTTPException(422, {"error": "invalid_date", "message": "due_date must be YYYY-MM-DD"})

        sets = [f"{k} = ?" for k in supplied]
        args = list(supplied.values())
        if "sync_status" in supplied:
            sets.append("last_sync_time = ?")
            args.append(_now())
        _bump(conn, task_id, body.version, sets, args)

        for field, value in supplied.items():
            _log_activity(conn, task_id=task_id, user=user, action=f"edit.{field}",
                          old_value=task.get(field), new_value=value, ip=_client_ip(request))
        fresh = _fetch_task(conn, task_id)
    return _serialise([fresh], user)[0]


# ── Status change (§2, §6) ───────────────────────────────────────────────────

@router.patch("/{task_id}/status")
def change_status(task_id: int, body: StatusChange, request: Request,
                  authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    user = authorizer.user
    role = _role_of(user)
    """The endpoint §20 is written about.

    A hand-built request reaches exactly the same guards a button press does.
    """
    if body.status == "Blocked":
        raise HTTPException(400, {
            "error": "use_block_endpoint",
            "message": "Blocking a task requires evidence — POST /api/v1/tasks/{id}/block",
        })

    with get_db() as conn:
        ensure_task_tracker_schema(conn)
        task = _fetch_task(conn, task_id)
        _enforce_task_view(authorizer, task)
        authorizer.enforce(permission=authz.TASK_CHANGE_STATUS, resource_ctx=_task_resource_ctx(task))
        _assert_version(task, body.version)

        machine.validate_transition(task, body.status, role, user["id"], reason=body.reason)

        if machine.requires_proof(body.status):
            proof.verify_completion_proofs(conn, task)

        sets = ["status = ?"]
        args: list = [body.status]
        now = _now()
        if body.status == "Work in Progress" and not task["started_at"]:
            sets.append("started_at = ?"); args.append(now)
        if body.status == "Needs Approval":
            sets.append("submitted_at = ?"); args.append(now)
        if body.status == "Complete":
            sets.append("completed_at = ?"); args.append(now)
        if body.status == "Approved":
            sets += ["approved_at = ?", "approved_by = ?"]; args += [now, user["id"]]
        if body.status in ("Work in Progress", "Not Started"):
            # Reopening clears the sign-off so a reopened task never shows a
            # stale approval stamp next to live work.
            sets += ["completed_at = NULL", "approved_at = NULL", "approved_by = NULL"]

        _bump(conn, task_id, body.version, sets, args)

        if task["status"] == "Blocked" and body.status != "Blocked":
            conn.execute(
                "UPDATE task_escalations SET resolution_status = 'Resolved', resolved_at = ?,"
                " resolved_by = ?, resolution_notes = COALESCE(?, 'Resolved via status change')"
                " WHERE task_id = ? AND resolution_status = 'Open'",
                (now, user["id"], body.reason, task_id),
            )

        _log_activity(conn, task_id=task_id, user=user, action="status_change",
                      old_value=task["status"], new_value=body.status,
                      reason=body.reason, ip=_client_ip(request))
        fresh = _fetch_task(conn, task_id)

    return _serialise([fresh], user)[0]


@router.post("/{task_id}/submit-approval")
def submit_for_approval(task_id: int, body: ApprovalRequest, request: Request,
                        authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    user = authorizer.user
    """§4 — the employee's only door into the approval workflow, proof-gated."""
    with get_db() as conn:
        ensure_task_tracker_schema(conn)
        task = _fetch_task(conn, task_id)
    _enforce_task_view(authorizer, task)
    authorizer.enforce(permission=authz.TASK_SUBMIT_APPROVAL, resource_ctx=_task_resource_ctx(task))
    return change_status(
        task_id,
        StatusChange(status="Needs Approval", version=body.version, reason=body.reason),
        request,
        authorizer=authorizer,
    )


@router.post("/{task_id}/approve")
def approve_task(task_id: int, body: ApprovalRequest, request: Request,
                 authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    """Manager sign-off.

    A task still sitting in Needs Approval is completed and approved in one
    transaction, because a manager pressing "Approve" means both — and leaving
    it half-done would strand the task in Complete with nobody expecting it.
    """
    user = authorizer.user
    role = _role_of(user)
    with get_db() as conn:
        ensure_task_tracker_schema(conn)
        task = _fetch_task(conn, task_id)
        authorizer.enforce(permission=authz.TASK_APPROVE, resource_ctx=_task_resource_ctx(task))

        if task["status"] == "Needs Approval":
            machine.validate_transition(task, "Complete", role, user["id"])
            proof.verify_completion_proofs(conn, task)
            now = _now()
            _bump(conn, task_id, body.version,
                  ["status = ?", "completed_at = ?"], ["Complete", now])
            _log_activity(conn, task_id=task_id, user=user, action="status_change",
                          old_value=task["status"], new_value="Complete", ip=_client_ip(request))
            task = _fetch_task(conn, task_id)

        machine.validate_transition(task, "Approved", role, user["id"], reason=body.reason)
        now = _now()
        _bump(conn, task_id, task["version"],
              ["status = ?", "approved_at = ?", "approved_by = ?"], ["Approved", now, user["id"]])
        _log_activity(conn, task_id=task_id, user=user, action="approved",
                      old_value=task["status"], new_value="Approved",
                      reason=body.reason, ip=_client_ip(request))
        fresh = _fetch_task(conn, task_id)
    return _serialise([fresh], user)[0]


# ── Blocked / stuck (§3, §16) ────────────────────────────────────────────────

@router.post("/{task_id}/block")
def block_task(task_id: int, body: BlockRequest, request: Request,
               authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    user = authorizer.user
    """§3 — refused outright unless reason, description, proof and an
    escalation owner are all present."""
    role = _role_of(user)
    with get_db() as conn:
        ensure_task_tracker_schema(conn)
        task = _fetch_task(conn, task_id)
        _enforce_task_view(authorizer, task)
        authorizer.enforce(permission=authz.TASK_BLOCK, resource_ctx=_task_resource_ctx(task))
        _assert_version(task, body.version)

        machine.validate_transition(task, "Blocked", role, user["id"])

        template = None
        if task["template_id"]:
            template = conn.execute(
                "SELECT escalation_user_id FROM task_templates WHERE id = ?", (task["template_id"],)
            ).fetchone()

        report = proof.validate_block_report(
            {
                "blocked_reason": body.blocked_reason,
                "detailed_description": body.detailed_description,
                "escalation_owner_id": body.escalation_owner_id,
                "evidence": [item.model_dump() for item in body.evidence],
            },
            template,
        )

        if not task_directory.user_exists(report["escalation_owner_id"]):
            raise HTTPException(422, {
                "error": "unknown_user",
                "message": f"Escalation owner {report['escalation_owner_id']} does not exist",
            })

        now = _now()
        for item in report["evidence"]:
            conn.execute(
                "INSERT INTO task_evidence (task_id, context, kind, external_url, caption, uploaded_by, uploaded_at)"
                " VALUES (?,'blocked',?,?,?,?,?)",
                (task_id, item["kind"], item["url"], item["caption"], user["id"], now),
            )

        conn.execute(
            "INSERT INTO task_escalations"
            " (task_id, blocked_by, blocked_at, blocked_reason, detailed_description,"
            "  escalation_owner_id, escalated_at, resolution_status)"
            " VALUES (?,?,?,?,?,?,?,'Open')",
            (task_id, user["id"], now, report["blocked_reason"], report["detailed_description"],
             report["escalation_owner_id"], now),
        )
        _bump(conn, task_id, body.version,
              ["status = 'Blocked'", "escalation_owner_id = ?"], [report["escalation_owner_id"]])
        _log_activity(conn, task_id=task_id, user=user, action="blocked",
                      old_value=task["status"], new_value="Blocked",
                      reason=report["blocked_reason"], ip=_client_ip(request))
        fresh = _fetch_task(conn, task_id)
    return _serialise([fresh], user)[0]


@router.post("/{task_id}/unblock")
def unblock_task(task_id: int, body: UnblockRequest, request: Request,
                 authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    """§6 — resolving a blocker is the manager's column in the matrix.

    The escalation row is closed, never deleted: how long the blocker lived is
    the number that tells management whether the process is working.
    """
    user = authorizer.user
    role = _role_of(user)
    with get_db() as conn:
        ensure_task_tracker_schema(conn)
        task = _fetch_task(conn, task_id)
        if task["status"] != "Blocked":
            raise HTTPException(409, {
                "error": "not_blocked",
                "message": f"Task is '{task['status']}', not Blocked",
            })
        _enforce_task_view(authorizer, task)
        authorizer.enforce(permission=authz.TASK_UNBLOCK, resource_ctx=_task_resource_ctx(task))
        machine.validate_transition(task, "Work in Progress", role, user["id"])
        now = _now()
        conn.execute(
            "UPDATE task_escalations SET resolution_status = 'Resolved', resolved_at = ?,"
            " resolved_by = ?, resolution_notes = ? WHERE task_id = ? AND resolution_status = 'Open'",
            (now, user["id"], body.resolution_notes.strip(), task_id),
        )
        _bump(conn, task_id, body.version, ["status = 'Work in Progress'"], [])
        _log_activity(conn, task_id=task_id, user=user, action="unblocked",
                      old_value="Blocked", new_value="Work in Progress",
                      reason=body.resolution_notes, ip=_client_ip(request))
        fresh = _fetch_task(conn, task_id)
    return _serialise([fresh], user)[0]


# ── Evidence (§3, §4) ────────────────────────────────────────────────────────

def _guard_evidence_write(conn, task_id: int, authorizer: authz.Authorizer) -> dict:
    user = authorizer.user
    task = _fetch_task(conn, task_id)
    _enforce_task_view(authorizer, task)
    authorizer.enforce(permission=authz.TASK_UPLOAD, resource_ctx=_task_resource_ctx(task))
    if task["status"] == "Approved" and _role_of(user) != "admin":
        raise HTTPException(403, {
            "error": "task_locked",
            "message": "Evidence cannot be changed on an approved task",
        })
    return task


@router.post("/{task_id}/evidence", status_code=201)
def attach_evidence_link(task_id: int, body: EvidenceLink, request: Request,
                         context: str = Query("completion", pattern="^(blocked|completion|general)$"),
                         authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    user = authorizer.user
    """Attach a link as proof.  The URL is verified against the host and path
    shape that its declared kind requires — §3 lists the accepted sources and a
    link to somewhere else is not one of them."""
    url = proof.validate_evidence_url(body.kind, body.url)
    with get_db() as conn:
        ensure_task_tracker_schema(conn)
        _guard_evidence_write(conn, task_id, authorizer)
        cur = conn.execute(
            "INSERT INTO task_evidence (task_id, context, kind, external_url, caption, uploaded_by, uploaded_at)"
            " VALUES (?,?,?,?,?,?,?)",
            (task_id, context, body.kind, url, (body.caption or "").strip() or None, user["id"], _now()),
        )
        evidence_id = cur.lastrowid
        _log_activity(conn, task_id=task_id, user=user, action="evidence_added",
                      new_value=f"{body.kind}: {url}", ip=_client_ip(request))
        row = dict(conn.execute("SELECT * FROM task_evidence WHERE id = ?", (evidence_id,)).fetchone())
    return task_directory.attach_names([row], "uploaded_by")[0]


@router.post("/{task_id}/evidence/upload", status_code=201)
async def upload_evidence(task_id: int, request: Request,
                          file: UploadFile = File(...),
                          kind: str = Query("screenshot", pattern="^(screenshot|video|document)$"),
                          context: str = Query("completion", pattern="^(blocked|completion|general)$"),
                          caption: Optional[str] = Query(None),
                          authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    user = authorizer.user
    """Upload a file as proof.

    The declared content type is cross-checked against the file's own leading
    bytes before anything touches disk — a browser-supplied MIME is an assertion
    by the client, and §21 says client assertions are not authorisation.
    """
    content = await file.read()
    mime = proof.validate_evidence_upload(kind, file.content_type, content, file.filename or "upload")

    with get_db() as conn:
        ensure_task_tracker_schema(conn)
        _guard_evidence_write(conn, task_id, authorizer)

    base = os.path.basename(file.filename or "evidence")
    safe = re.sub(r"[^a-zA-Z0-9_\-.]", "_", base)[:120]
    if not safe or safe.startswith("."):
        safe = f"evidence_{int(datetime.now().timestamp())}"
    target_dir = UPLOAD_ROOT / str(task_id)
    target_dir.mkdir(parents=True, exist_ok=True)

    # Never silently overwrite a previous proof: two screenshots named
    # "screenshot.png" are two different pieces of evidence.
    destination = target_dir / safe
    if destination.exists():
        stem, ext = os.path.splitext(safe)
        safe = f"{stem}_{int(datetime.now().timestamp())}{ext}"
        destination = target_dir / safe
    destination.write_bytes(content)

    relative = f"/uploads/tasks/{task_id}/{safe}"
    with get_db() as conn:
        cur = conn.execute(
            "INSERT INTO task_evidence"
            " (task_id, context, kind, file_path, filename, mime_type, file_size, caption,"
            "  uploaded_by, uploaded_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
            (task_id, context, kind, relative, safe, mime, len(content),
             (caption or "").strip() or None, user["id"], _now()),
        )
        evidence_id = cur.lastrowid
        _log_activity(conn, task_id=task_id, user=user, action="evidence_uploaded",
                      new_value=safe, ip=_client_ip(request))
        row = dict(conn.execute("SELECT * FROM task_evidence WHERE id = ?", (evidence_id,)).fetchone())
    return task_directory.attach_names([row], "uploaded_by")[0]


@router.delete("/{task_id}/evidence/{evidence_id}", status_code=204)
def delete_evidence(task_id: int, evidence_id: int, request: Request,
                    authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    user = authorizer.user
    role = _role_of(user)
    with get_db() as conn:
        ensure_task_tracker_schema(conn)
        _guard_evidence_write(conn, task_id, authorizer)
        row = conn.execute(
            "SELECT * FROM task_evidence WHERE id = ? AND task_id = ?", (evidence_id, task_id)
        ).fetchone()
        if not row:
            raise HTTPException(404, {"error": "not_found", "message": "Evidence not found"})
        if role == "employee" and row["uploaded_by"] != user["id"]:
            raise HTTPException(403, {"error": "forbidden", "message": "You can only remove proof you uploaded"})

        # Unhook it from any checklist item first, otherwise the item would keep
        # claiming a proof that no longer exists.
        conn.execute("UPDATE task_checklists SET evidence_id = NULL WHERE evidence_id = ?", (evidence_id,))
        conn.execute("DELETE FROM task_evidence WHERE id = ?", (evidence_id,))
        _log_activity(conn, task_id=task_id, user=user, action="evidence_removed",
                      old_value=row["filename"] or row["external_url"], ip=_client_ip(request))

    # The row is gone before the file, so a failed unlink leaves an orphaned
    # file rather than a database row pointing at nothing.
    if row["file_path"]:
        candidate = UPLOAD_ROOT / str(task_id) / os.path.basename(row["file_path"])
        if candidate.is_file():
            candidate.unlink(missing_ok=True)
    return None


# ── Checklist (§4, §12) ──────────────────────────────────────────────────────

@router.post("/{task_id}/checklist", status_code=201)
def add_checklist_item(task_id: int, body: ChecklistItemAdd, request: Request,
                       authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    user = authorizer.user
    """Append a check to a live task.

    Management-only on purpose.  The checklist *is* the proof requirement §4
    enforces, so letting the assignee edit it would hand them the bypass the
    rule exists to close.
    """
    with get_db() as conn:
        ensure_task_tracker_schema(conn)
        task = _fetch_task(conn, task_id)
        authorizer.enforce(permission=authz.TASK_CHECKLIST_EDIT, resource_ctx=_task_resource_ctx(task))
        if task["status"] == "Approved":
            raise HTTPException(409, {
                "error": "task_locked",
                "message": "An approved task's checklist cannot be changed",
            })
        next_order = conn.execute(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM task_checklists WHERE task_id = ?",
            (task_id,),
        ).fetchone()["n"]
        cur = conn.execute(
            "INSERT INTO task_checklists (task_id, label, is_mandatory, requires_proof, sort_order)"
            " VALUES (?,?,?,?,?)",
            (task_id, body.label.strip(), int(body.is_mandatory), int(body.requires_proof), next_order),
        )
        _log_activity(conn, task_id=task_id, user=user, action="checklist_added",
                      new_value=body.label.strip(), ip=_client_ip(request))
        item = dict(conn.execute(
            "SELECT * FROM task_checklists WHERE id = ?", (cur.lastrowid,)
        ).fetchone())
        readiness = proof.completion_readiness(conn, task)
    return {"item": item, "readiness": readiness}


@router.delete("/{task_id}/checklist/{item_id}", status_code=200)
def delete_checklist_item(task_id: int, item_id: int, request: Request,
                          authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    user = authorizer.user
    """Remove a check.  Management-only, same reasoning as adding one."""
    with get_db() as conn:
        ensure_task_tracker_schema(conn)
        task = _fetch_task(conn, task_id)
        authorizer.enforce(permission=authz.TASK_CHECKLIST_EDIT, resource_ctx=_task_resource_ctx(task))
        if task["status"] == "Approved":
            raise HTTPException(409, {
                "error": "task_locked",
                "message": "An approved task's checklist cannot be changed",
            })
        item = conn.execute(
            "SELECT * FROM task_checklists WHERE id = ? AND task_id = ?", (item_id, task_id)
        ).fetchone()
        if not item:
            raise HTTPException(404, {"error": "not_found", "message": "Checklist item not found"})
        conn.execute("DELETE FROM task_checklists WHERE id = ?", (item_id,))
        _log_activity(conn, task_id=task_id, user=user, action="checklist_removed",
                      old_value=item["label"], ip=_client_ip(request))
        items = [dict(r) for r in conn.execute(
            "SELECT * FROM task_checklists WHERE task_id = ? ORDER BY sort_order, id", (task_id,)
        )]
        readiness = proof.completion_readiness(conn, task)
    return {"checklist": items, "readiness": readiness}


@router.patch("/{task_id}/checklist/{item_id}")
def toggle_checklist_item(task_id: int, item_id: int, body: ChecklistToggle, request: Request,
                          authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    user = authorizer.user
    """§12 — an item that requires proof cannot be ticked without one."""
    role = _role_of(user)
    with get_db() as conn:
        ensure_task_tracker_schema(conn)
        task = _fetch_task(conn, task_id)
        _enforce_task_view(authorizer, task)
        authorizer.enforce(permission=authz.TASK_CHECKLIST_EDIT, resource_ctx=_task_resource_ctx(task))
        if task["status"] in ("Complete", "Approved") and role == "employee":
            raise HTTPException(403, {
                "error": "task_locked",
                "message": f"The checklist is locked once a task is '{task['status']}'",
            })

        item = conn.execute(
            "SELECT * FROM task_checklists WHERE id = ? AND task_id = ?", (item_id, task_id)
        ).fetchone()
        if not item:
            raise HTTPException(404, {"error": "not_found", "message": "Checklist item not found"})

        evidence_id = body.evidence_id
        if body.is_completed and item["requires_proof"]:
            if evidence_id is None:
                raise HTTPException(422, {
                    "error": "proof_required",
                    "missing": [f"Attach proof before ticking: {item['label']}"],
                    "message": f"'{item['label']}' cannot be ticked without proof",
                })
            owner = conn.execute(
                "SELECT task_id FROM task_evidence WHERE id = ?", (evidence_id,)
            ).fetchone()
            # Evidence from a different task would otherwise satisfy this item.
            if not owner or owner["task_id"] != task_id:
                raise HTTPException(422, {
                    "error": "invalid_evidence",
                    "message": "That proof does not belong to this task",
                })

        now = _now()
        conn.execute(
            "UPDATE task_checklists SET is_completed = ?, completed_by = ?, completed_at = ?,"
            " evidence_id = ? WHERE id = ?",
            (
                int(body.is_completed),
                user["id"] if body.is_completed else None,
                now if body.is_completed else None,
                evidence_id if body.is_completed else None,
                item_id,
            ),
        )
        _log_activity(conn, task_id=task_id, user=user,
                      action="checklist_checked" if body.is_completed else "checklist_unchecked",
                      old_value=item["label"], new_value=str(body.is_completed), ip=_client_ip(request))

        items = [dict(r) for r in conn.execute(
            "SELECT * FROM task_checklists WHERE task_id = ? ORDER BY sort_order, id", (task_id,)
        )]
        readiness = proof.completion_readiness(conn, task)
    return {"checklist": items, "readiness": readiness}


# ── Assignment / delegation (§5) ─────────────────────────────────────────────

@router.post("/{task_id}/assign")
def assign_task(task_id: int, body: AssignRequest, request: Request,
                authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    user = authorizer.user
    """§5 — reassignment and escalation-owner changes need delegation rights.

    Deliberately not folded into PATCH: assignment is the action §1 singles out
    as one an employee must never perform, so it gets its own guarded door.
    """
    if body.assignee_id is None and body.escalation_owner_id is None:
        raise HTTPException(400, {"error": "empty_update", "message": "Nothing to assign"})
    for user_id in (body.assignee_id, body.escalation_owner_id):
        if user_id is not None and not task_directory.user_exists(user_id):
            raise HTTPException(422, {"error": "unknown_user", "message": f"No user with id {user_id}"})

    with get_db() as conn:
        ensure_task_tracker_schema(conn)
        task = _fetch_task(conn, task_id)
        _enforce_task_view(authorizer, task)
        sets, args = [], []
        if body.assignee_id is not None:
            authorizer.enforce(permission=authz.TASK_ASSIGN, resource_ctx=_task_resource_ctx(task))
            sets.append("assignee_id = ?"); args.append(body.assignee_id)
        if body.escalation_owner_id is not None:
            authorizer.enforce(
                permission=authz.TASK_CHANGE_ESCALATION_OWNER, resource_ctx=_task_resource_ctx(task)
            )
            sets.append("escalation_owner_id = ?"); args.append(body.escalation_owner_id)
        _bump(conn, task_id, body.version, sets, args)

        if body.assignee_id is not None:
            _log_activity(conn, task_id=task_id, user=user, action="reassigned",
                          old_value=task["assignee_id"], new_value=body.assignee_id,
                          reason=body.reason, ip=_client_ip(request))
        if body.escalation_owner_id is not None:
            conn.execute(
                "UPDATE task_escalations SET escalation_owner_id = ?"
                " WHERE task_id = ? AND resolution_status = 'Open'",
                (body.escalation_owner_id, task_id),
            )
            _log_activity(conn, task_id=task_id, user=user, action="escalation_owner_changed",
                          old_value=task["escalation_owner_id"], new_value=body.escalation_owner_id,
                          reason=body.reason, ip=_client_ip(request))
        fresh = _fetch_task(conn, task_id)
    return _serialise([fresh], user)[0]


@router.get("/debug/transition-matrix")
def transition_matrix(user: dict = Depends(get_current_user)):
    """The live matrix, so the rules can be read without reading the source."""
    return {"statuses": list(STATUSES), "transitions": machine.matrix_rows()}
