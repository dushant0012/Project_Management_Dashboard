"""Office task register shared by Custom and SOP department views."""
from datetime import datetime
from pathlib import Path
import shutil
import time
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

import authz
from auth import check_section_access
from database import get_db, get_user_db
from services import custom_tasks as service, task_directory
from services.task_tracker_schema import ensure_task_tracker_schema
from routes.work_orders import _enforce_work_order, _work_order_access, _work_order_permissions, _wo_ctx, _validate_work_order_assignees, _sop_work_order_features
from routes.sop_sheet import _enforce_sop_feature

router = APIRouter(prefix="/api/custom-tasks", tags=["Custom tasks"])


def _can_manage_custom_tasks(authorizer, ctx=None, need_edit: bool = False, permission=None) -> bool:
    user = authorizer.user
    if user.get("role") == authz.ADMIN:
        return True
    permission = permission or (authz.WORK_ORDER_UPDATE if need_edit else authz.WORK_ORDER_VIEW)
    sections = ("tdo_sop", "sop", "task_tracker", "work_orders")
    try:
        with get_user_db() as conn:
            placeholders = ",".join("?" for _ in sections)
            rows = conn.execute(
                f"SELECT section, can_view, can_edit FROM visibility_rules WHERE user_id = ? AND section IN ({placeholders})",
                (user["id"], *sections)
            ).fetchall()
            for r in rows:
                if bool(r["can_view"]):
                    if r["section"] == "sop":
                        try:
                            _enforce_sop_feature(user, *_sop_work_order_features(permission))
                        except HTTPException as exc:
                            if exc.status_code != 403:
                                raise
                            continue
                    return True
    except Exception:
        pass
    # Preserve the original policy-only CREATE fallback for mutations. SOP's
    # direct contribution was evaluated above against the requested action;
    # it cannot regain a denied Delete/Edit through its Create permission.
    fallback_permission = authz.WORK_ORDER_CREATE if need_edit else authz.WORK_ORDER_VIEW
    try:
        decision = _work_order_access(authorizer, fallback_permission, ctx, excluded_sections=("sop",))
        if decision.allowed:
            return True
    except Exception:
        pass
    return False


def _enforce_custom_task_list_source(authorizer, department: str, workflow: str) -> None:
    user = authorizer.user
    if user.get("role") == authz.ADMIN or any(
        check_section_access(user, section) for section in ("tdo_sop", "task_tracker", "work_orders")
    ):
        return
    # Other module/object-policy consumers keep their original route. Only the
    # canonical SOP contribution is constrained to its actual selected source.
    if _work_order_access(authorizer, authz.WORK_ORDER_VIEW, excluded_sections=("sop",)).allowed:
        return
    features = ["custom_all", "all_departments"]
    if workflow in {"hourly", "custom", "repeated", "multi"}:
        features.append(f"custom_{workflow}")
    if department:
        slug = "_".join(department.strip().lower().split())
        features.append("wholesale_cs" if slug == "wholesale_customer_service" else f"dept_{slug}")
    _enforce_sop_feature(user, *features)


class ChecklistInput(BaseModel):
    label: str = Field(min_length=1, max_length=1000)
    is_mandatory: bool = False
    requires_proof: bool = False


class CreateInput(BaseModel):
    request_key: str = Field(min_length=8, max_length=100)
    title: str = Field(min_length=3, max_length=500)
    description: str = Field(default="", max_length=50000)
    department_id: int
    workflow: Literal["hourly", "custom", "repeated", "multi"]
    assignee_id: Optional[int] = None
    assignee_name: Optional[str] = None
    priority: Literal["Low", "Medium", "High", "Urgent"] = "Medium"
    status: Literal["open", "in_progress", "pending_approval", "completed"] = "open"
    deadline: Optional[str] = None
    expected_hours: float = Field(default=0, ge=0, le=100000)
    recurrence: Optional[Literal["Daily", "Weekly", "Biweekly", "Monthly"]] = None
    output_target: int = Field(default=0, ge=0, le=100000)
    style: str = Field(default="", max_length=200)
    tag_store: Optional[str] = None
    tag_process: Optional[str] = None
    tag_system: Optional[str] = None
    checklist: list[ChecklistInput] = Field(default_factory=list, max_length=200)
    image_links: list[str] = Field(default_factory=list, max_length=50)
    video_links: list[str] = Field(default_factory=list, max_length=50)
    reference_links: list[str] = Field(default_factory=list, max_length=50)


class UpdateInput(BaseModel):
    priority: Optional[Literal["Low", "Medium", "High", "Urgent", "low", "medium", "high", "urgent"]] = None
    recurrence_rule: Optional[str] = None
    assignee_name: Optional[str] = None
    assignee_id: Optional[int] = None
    status: Optional[str] = None
    description: Optional[str] = None


# Listing walks every task to apply permissions, then the tracker asks for each
# page. Reuse that walk for a few seconds so page 2+ does not scan again.
_VISIBLE_TTL = 8
_visible_cache: dict[int, tuple[float, list]] = {}


def _drop_visible_cache() -> None:
    _visible_cache.clear()


def _visible(conn, authorizer):
    user_id = int(authorizer.user.get("id") or 0)
    now = time.monotonic()
    hit = _visible_cache.get(user_id)
    if hit and now < hit[0]:
        return hit[1]
    rows = conn.execute("""SELECT w.*,c.* FROM custom_tasks c JOIN work_orders w ON w.sqlid=c.work_order_id
        WHERE COALESCE(w.is_archived,0)=0 ORDER BY w.created_at DESC,w.sqlid DESC""").fetchall()
    assignments = {}
    for r in conn.execute("SELECT a.work_order_id,a.user_id FROM work_order_assignees a JOIN custom_tasks c ON c.work_order_id=a.work_order_id"):
        assignments.setdefault(r[0], []).append(r[1])
    visible = [(dict(row), assignments.get(row["sqlid"], [])) for row in rows
            if _work_order_access(authorizer, authz.WORK_ORDER_VIEW, _wo_ctx(row, assignments.get(row["sqlid"], []))).allowed]
    _visible_cache[user_id] = (now + _VISIBLE_TTL, visible)
    return visible


def _page_extras(conn, ids: list[int]) -> dict:
    """Subtasks and extra assignee names for one page, in two or three queries."""
    subs: dict[int, list] = {}
    custom: dict[int, list] = {task_id: [] for task_id in ids}
    if not ids:
        return {"subs": subs, "custom": custom}
    placeholders = ",".join("?" for _ in ids)
    for sub in conn.execute(
        f"SELECT * FROM work_order_subtasks WHERE work_order_id IN ({placeholders}) ORDER BY work_order_id, id",
        ids,
    ):
        item = dict(sub)
        subs.setdefault(item["work_order_id"], []).append(item)
    for row in conn.execute(
        f"SELECT work_order_id, name FROM work_order_custom_assignees WHERE work_order_id IN ({placeholders})",
        ids,
    ):
        custom.setdefault(row["work_order_id"], []).append(row["name"])
    missing = [task_id for task_id in ids if not custom.get(task_id)]
    if missing:
        try:
            clauses = " OR ".join("(work_order_id = ? OR sop_task_key LIKE ?)" for _ in missing)
            params: list = []
            for task_id in missing:
                params.extend([task_id, f"%custom-task:{task_id}|%"])
            sop_rows = conn.execute(
                f"SELECT work_order_id, sop_task_key, assignee FROM sop_task_details WHERE {clauses}",
                params,
            ).fetchall()
            for task_id in missing:
                needle = f"custom-task:{task_id}|"
                for sop in sop_rows:
                    assignee = (sop["assignee"] or "").strip()
                    if assignee and (sop["work_order_id"] == task_id or needle in (sop["sop_task_key"] or "")):
                        custom[task_id] = [assignee]
                        break
        except Exception:
            pass
    return {"subs": subs, "custom": custom}


def _serialize(conn, row, assignees, users, authorizer, extras=None):
    task_id = row["sqlid"]
    if extras is not None:
        subs = [dict(sub) for sub in extras["subs"].get(task_id, [])]
        custom_rows = list(extras["custom"].get(task_id, []))
    else:
        subs = [dict(s) for s in conn.execute("SELECT * FROM work_order_subtasks WHERE work_order_id=? ORDER BY id", (task_id,))]
        custom_rows = [r[0] for r in conn.execute("SELECT name FROM work_order_custom_assignees WHERE work_order_id=?", (task_id,))]
        if not custom_rows:
            try:
                sop_row = conn.execute("SELECT assignee FROM sop_task_details WHERE work_order_id=? OR sop_task_key LIKE ?",
                                       (task_id, f"%custom-task:{task_id}|%")).fetchone()
                if sop_row and sop_row[0] and sop_row[0].strip():
                    custom_rows.append(sop_row[0].strip())
            except Exception:
                pass
    for sub in subs:
        sub["assignee_name"] = users.get(sub["assigned_to"], {}).get("name")
    assignee_list = [{"id": uid, "name": users.get(uid, {}).get("name", f"User #{uid}")} for uid in assignees]
    for cname in custom_rows:
        if not any(a["name"] == cname for a in assignee_list):
            assignee_list.append({"id": 0, "name": cname})
    return {"id": row["sqlid"], "task_id": row["task_id"], "display_id": row["display_id"],
        "title": row["title"], "description": row["description"], "workflow": row["workflow"],
        "department_id": row["department_id"], "department_name": row["department_name"],
        "status": row["status"], "priority": row["priority"], "deadline": row["deadline"],
        "created_at": row["created_at"], "created_by_name": users.get(row["created_by"], {}).get("name", ""),
        "assignees": assignee_list,
        "style": row["imported_from"], "expected_hours": row["expected_hours"], "recurrence": row["recurrence"],
        "output_target": row["output_target"], "output_done": row["amount_done"] or 0,
        "subtasks": subs, "sync_status": service.sync_state(row),
        "department_synced": row["department_version"] >= row["revision"], "log_synced": row["log_version"] >= row["revision"],
        "permissions": _work_order_permissions(authorizer, row, assignees)}


@router.get("/departments")
def departments(authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    if not _can_manage_custom_tasks(authorizer, need_edit=False):
        _enforce_work_order(authorizer, authz.WORK_ORDER_VIEW)
    with get_db() as conn:
        return service.department_catalog(conn)


@router.get("/department-assignees")
def department_assignees(department: str = "", authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    if not _can_manage_custom_tasks(authorizer, need_edit=False):
        _enforce_work_order(authorizer, authz.WORK_ORDER_VIEW)
    return {"department": department, "assignees": service.get_department_assignees(department)}


@router.get("")
def list_tasks(department: str = "", workflow: str = "", search: str = "", status: str = "", priority: str = "",
               assignee_id: Optional[int] = None, page: int = Query(1, ge=1), per_page: int = Query(25, ge=1, le=100),
               authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    if not _can_manage_custom_tasks(authorizer, need_edit=False):
        _enforce_work_order(authorizer, authz.WORK_ORDER_VIEW)
    _enforce_custom_task_list_source(authorizer, department, workflow)
    users = task_directory.user_map()
    with get_db() as conn:
        visible = _visible(conn, authorizer)
        scoped = [(r, a) for r, a in visible if (not department or r["department_name"] == department)
            and (not search or search.casefold() in f"{r['display_id']} {r['title']} {r['description'] or ''}".casefold())
            and (not status or r["status"] == status) and (not priority or r["priority"] == priority)
            and (assignee_id is None or assignee_id in a)]
        counts = {key: sum(r["workflow"] == key for r, _ in scoped) for key in service.WORKFLOWS}
        filtered = [(r, a) for r, a in scoped if not workflow or r["workflow"] == workflow]
        def overdue(row):
            if row["status"] == "completed" or not row["deadline"]:
                return False
            try:
                due = datetime.fromisoformat(row["deadline"].replace("Z", "+00:00"))
                return due < datetime.now(due.tzinfo)
            except ValueError:
                return False
        summary = {"total": len(filtered), "in_progress": sum(r["status"] == "in_progress" for r, _ in filtered),
            "overdue": sum(overdue(r) for r, _ in filtered), "completed": sum(r["status"] == "completed" for r, _ in filtered)}
        sliced = filtered[(page-1)*per_page:page*per_page]
        extras = _page_extras(conn, [r["sqlid"] for r, _ in sliced])
        return {"items": [_serialize(conn, r, a, users, authorizer, extras) for r, a in sliced], "total": len(filtered),
            "summary": summary, "workflow_counts": counts,
            "assignees": [{"id": uid, "name": users.get(uid, {}).get("name", f"User #{uid}")} for uid in sorted({u for r, a in visible if not department or r["department_name"] == department for u in a})]}


@router.post("", status_code=201)
def create_task(body: CreateInput, authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    _drop_visible_cache()
    user = authorizer.user
    ctx = {"created_by": user["id"], "department_id": body.department_id, "assignee_ids": [body.assignee_id] if body.assignee_id else []}
    if not _can_manage_custom_tasks(authorizer, ctx=ctx, need_edit=True, permission=authz.WORK_ORDER_CREATE):
        _enforce_work_order(authorizer, authz.WORK_ORDER_CREATE, ctx)
    _validate_work_order_assignees(authorizer, [body.assignee_id] if body.assignee_id else [])
    if body.assignee_id and not task_directory.user_exists(body.assignee_id):
        raise HTTPException(422, f"Assignee #{body.assignee_id} is not an active user")
    if len(body.title.strip()) < 3 or (body.workflow == "hourly" and body.expected_hours <= 0) or (body.workflow == "repeated" and not body.recurrence) or (body.workflow == "multi" and body.output_target < 2):
        raise HTTPException(422, "Complete the required fields for the selected workflow")
    if body.status == "completed" and any(item.is_mandatory and item.label.strip() for item in body.checklist):
        raise HTTPException(422, "Create this task as Not Started or Working on it, then complete its required subtasks before marking it Done")
    if body.deadline:
        try:
            datetime.fromisoformat(body.deadline.replace("Z", "+00:00"))
        except ValueError:
            raise HTTPException(422, "Enter a valid deadline")
    for link in [*body.image_links, *body.video_links, *body.reference_links]:
        if not link.startswith(("https://", "http://")) or len(link) > 5000:
            raise HTTPException(422, "Attachment links must use https:// or http://")
    from routes.task_tracker import create_task_from_template
    with get_db() as conn:
        ensure_task_tracker_schema(conn)
        conn.execute("BEGIN IMMEDIATE")
        catalog = {d["id"]: d["name"] for d in service.department_catalog(conn)}
        if body.department_id not in catalog:
            raise HTTPException(422, "Select a department from the SOP sections")
        existing = conn.execute("SELECT w.sqlid,w.task_id,w.created_by FROM custom_tasks c JOIN work_orders w ON w.sqlid=c.work_order_id WHERE c.request_key=?", (body.request_key,)).fetchone()
        if existing:
            if existing["created_by"] != user["id"]:
                raise HTTPException(409, "This submission key has already been used")
            return {"id": existing["sqlid"], "work_order_id": existing["sqlid"], "task_id": existing["task_id"]}
        now = service.now_iso()
        task_id = create_task_from_template(conn, template_id=None, title=body.title.strip(), created_by=user["id"],
            assignee_id=body.assignee_id, department_id=body.department_id, priority=body.priority,
            description=body.description, due_date=(body.deadline or "")[:10] or None,
            source_system="custom_task", tags={"tag_store": body.tag_store, "tag_process": body.tag_process, "tag_system": body.tag_system}, ensure_schema=False)
        conn.execute("UPDATE tasks SET status=?,sync_status='Syncing' WHERE id=?", (service.STATUS_TO_TASK[body.status], task_id))
        wo_id = conn.execute("""INSERT INTO work_orders(title,description,created_by,priority,status,deadline,created_at,updated_at,
            department_id,imported_from,recurrence_rule,amount_target,amount_unit,task_id,completed_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", (body.title.strip(), body.description, user["id"], body.priority.lower(), body.status,
            body.deadline, now, now, body.department_id, body.style, body.recurrence if body.workflow == "repeated" else None,
            body.output_target if body.workflow == "multi" else 0, "outputs" if body.workflow == "multi" else None, task_id, now if body.status == "completed" else None)).lastrowid
        conn.execute("UPDATE work_orders SET display_id=? WHERE sqlid=?", (f"WO-{wo_id:03d}", wo_id))
        conn.execute("UPDATE tasks SET source_record_id=? WHERE id=?", (str(wo_id), task_id))
        conn.execute("""INSERT INTO custom_tasks(work_order_id,request_key,department_name,workflow,expected_hours,recurrence,output_target)
            VALUES (?,?,?,?,?,?,?)""", (wo_id, body.request_key, catalog[body.department_id], body.workflow,
            body.expected_hours if body.workflow == "hourly" else 0, body.recurrence if body.workflow == "repeated" else None, body.output_target if body.workflow == "multi" else 0))
        if body.assignee_id:
            conn.execute("INSERT INTO work_order_assignees VALUES (?,?)", (wo_id, body.assignee_id))
        if body.assignee_name and body.assignee_name.strip():
            conn.execute("INSERT OR IGNORE INTO work_order_custom_assignees (work_order_id, name) VALUES (?, ?)", (wo_id, body.assignee_name.strip()))
        for i, item in enumerate(body.checklist):
            if not item.label.strip():
                continue
            sub_id = conn.execute("INSERT INTO work_order_subtasks(work_order_id,title,assigned_to,deadline,priority,created_by,created_at,is_required) VALUES (?,?,?,?,?,?,?,?)",
                (wo_id, item.label.strip(), body.assignee_id, body.deadline, body.priority.lower(), user["id"], now, int(item.is_mandatory))).lastrowid
            check_id = conn.execute("INSERT INTO task_checklists(task_id,label,is_mandatory,requires_proof,sort_order) VALUES (?,?,?,?,?)",
                (task_id, item.label.strip(), int(item.is_mandatory), int(item.requires_proof), i)).lastrowid
            conn.execute("INSERT INTO custom_task_checklists VALUES (?,?)", (sub_id, check_id))
        for kind, links in (("Image", body.image_links), ("Video", body.video_links), ("Reference", body.reference_links)):
            for link in dict.fromkeys(links):
                conn.execute("INSERT INTO work_order_attachments(work_order_id,uploaded_by,filename,file_path,file_size,uploaded_at,category) VALUES (?,?,?,?,0,?,'assigned')",
                    (wo_id, user["id"], f"{kind} link", link, now))
        conn.execute("INSERT INTO work_order_activity(work_order_id,user_id,action,timestamp) VALUES (?,?,'created',?)", (wo_id, user["id"], now))
        try:
            conn.execute("""INSERT OR REPLACE INTO sop_task_details (sop_task_key, work_order_id, description, department, assignee, priority, status, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))""",
                (f"custom-task:{wo_id}|", wo_id, body.description, catalog[body.department_id], body.assignee_name or "", body.priority, body.status))
        except Exception:
            pass
    return {"id": wo_id, "work_order_id": wo_id, "task_id": task_id}


@router.patch("/{work_order_id}")
def update_task(work_order_id: int, body: UpdateInput, authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    _drop_visible_cache()
    with get_db() as conn:
        row = conn.execute("SELECT w.*, c.workflow FROM work_orders w LEFT JOIN custom_tasks c ON c.work_order_id=w.sqlid WHERE w.sqlid=? OR w.task_id=? ORDER BY w.sqlid=? DESC LIMIT 1", (work_order_id, work_order_id, work_order_id)).fetchone()
        if not row:
            raise HTTPException(404, "Task not found")
        real_wo_id = row["sqlid"]
        assignees = [r[0] for r in conn.execute("SELECT user_id FROM work_order_assignees WHERE work_order_id=?", (real_wo_id,))]
        ctx = _wo_ctx(row, assignees)
        if not _can_manage_custom_tasks(authorizer, ctx=ctx, need_edit=True):
            _enforce_work_order(authorizer, authz.WORK_ORDER_UPDATE, ctx)
        now = service.now_iso()

        if body.priority is not None:
            p_val = body.priority.capitalize()
            conn.execute("UPDATE work_orders SET priority=?, updated_at=? WHERE sqlid=?", (p_val.lower(), now, real_wo_id))
            if row["task_id"]:
                conn.execute("UPDATE tasks SET priority=?, updated_at=? WHERE id=?", (p_val, now, row["task_id"]))

        if body.status is not None:
            conn.execute("UPDATE work_orders SET status=?, updated_at=? WHERE sqlid=?", (body.status, now, real_wo_id))
            if row["task_id"] and body.status in service.STATUS_TO_TASK:
                conn.execute("UPDATE tasks SET status=?, updated_at=? WHERE id=?", (service.STATUS_TO_TASK[body.status], now, row["task_id"]))

        if body.recurrence_rule is not None:
            conn.execute("UPDATE work_orders SET recurrence_rule=?, updated_at=? WHERE sqlid=?", (body.recurrence_rule, now, real_wo_id))
            conn.execute("UPDATE custom_tasks SET recurrence=? WHERE work_order_id=?", (body.recurrence_rule, real_wo_id))

        if body.description is not None:
            conn.execute("UPDATE work_orders SET description=?, updated_at=? WHERE sqlid=?", (body.description, now, real_wo_id))
            if row["task_id"]:
                conn.execute("UPDATE tasks SET description=?, updated_at=? WHERE id=?", (body.description, now, row["task_id"]))
            try:
                conn.execute("UPDATE sop_task_details SET description=?, updated_at=datetime('now') WHERE work_order_id=? OR sop_task_key LIKE ?",
                             (body.description, real_wo_id, f"%custom-task:{real_wo_id}|%"))
            except Exception:
                pass

        if body.assignee_name is not None:
            conn.execute("DELETE FROM work_order_custom_assignees WHERE work_order_id=?", (real_wo_id,))
            clean_name = body.assignee_name.strip()
            if clean_name and clean_name.lower() not in ("unassigned", "-", "—"):
                conn.execute("INSERT OR IGNORE INTO work_order_custom_assignees (work_order_id, name) VALUES (?, ?)", (real_wo_id, clean_name))
                try:
                    conn.execute("UPDATE sop_task_details SET assignee=?, updated_at=datetime('now') WHERE work_order_id=? OR sop_task_key LIKE ?",
                                 (clean_name, real_wo_id, f"%custom-task:{real_wo_id}|%"))
                except Exception:
                    pass

        if body.assignee_id is not None:
            if body.assignee_id > 0 and not task_directory.user_exists(body.assignee_id):
                raise HTTPException(422, f"Assignee #{body.assignee_id} is not an active user")
            conn.execute("DELETE FROM work_order_assignees WHERE work_order_id=?", (real_wo_id,))
            if body.assignee_id > 0:
                conn.execute("INSERT INTO work_order_assignees (work_order_id, user_id) VALUES (?, ?)", (real_wo_id, body.assignee_id))
            if row["task_id"]:
                conn.execute("UPDATE tasks SET assignee_id=?, updated_at=? WHERE id=?", (body.assignee_id if body.assignee_id > 0 else None, now, row["task_id"]))

        service.mark_pending(conn, real_wo_id)
    return {"ok": True, "id": real_wo_id}


@router.post("/{work_order_id}/retry-sync")
def retry_sync(work_order_id: int, authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    with get_db() as conn:
        row = conn.execute("SELECT w.* FROM work_orders w LEFT JOIN custom_tasks c ON c.work_order_id=w.sqlid WHERE w.sqlid=? OR w.task_id=? ORDER BY w.sqlid=? DESC LIMIT 1", (work_order_id, work_order_id, work_order_id)).fetchone()
        if not row:
            raise HTTPException(404, "Task not found")
        real_wo_id = row["sqlid"]
        assignees = [r[0] for r in conn.execute("SELECT user_id FROM work_order_assignees WHERE work_order_id=?", (real_wo_id,))]
        ctx = _wo_ctx(row, assignees)
        if not _can_manage_custom_tasks(authorizer, ctx=ctx, need_edit=True):
            _enforce_work_order(authorizer, authz.WORK_ORDER_UPDATE, ctx)
        conn.execute("UPDATE custom_tasks SET next_attempt='',department_error=NULL,log_error=NULL WHERE work_order_id=?", (real_wo_id,))
    return {"ok": True}


@router.get("/{work_order_id}")
def get_task(work_order_id: int, authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    with get_db() as conn:
        row = conn.execute("SELECT w.*, c.* FROM work_orders w LEFT JOIN custom_tasks c ON c.work_order_id=w.sqlid WHERE w.sqlid=? OR w.task_id=? ORDER BY w.sqlid=? DESC LIMIT 1", (work_order_id, work_order_id, work_order_id)).fetchone()
        if not row:
            raise HTTPException(404, "Task not found")
        real_wo_id = row["sqlid"]
        assignees = [r[0] for r in conn.execute("SELECT user_id FROM work_order_assignees WHERE work_order_id=?", (real_wo_id,))]
        ctx = _wo_ctx(row, assignees)
        if not _can_manage_custom_tasks(authorizer, ctx=ctx, need_edit=False):
            _enforce_work_order(authorizer, authz.WORK_ORDER_VIEW, ctx)
        return _serialize(conn, row, assignees, task_directory.user_map(), authorizer)


@router.delete("/{work_order_id}")
def delete_task(work_order_id: int, authorizer: authz.Authorizer = Depends(authz.get_authorizer)):
    _drop_visible_cache()
    with get_db() as conn:
        row = conn.execute("SELECT w.*, c.workflow FROM work_orders w LEFT JOIN custom_tasks c ON c.work_order_id=w.sqlid WHERE w.sqlid=? OR w.task_id=? ORDER BY w.sqlid=? DESC LIMIT 1", (work_order_id, work_order_id, work_order_id)).fetchone()
        if not row:
            raise HTTPException(404, "Task not found")
        real_wo_id = row["sqlid"]
        assignees = [r[0] for r in conn.execute("SELECT user_id FROM work_order_assignees WHERE work_order_id=?", (real_wo_id,))]
        ctx = _wo_ctx(row, assignees)
        if not _can_manage_custom_tasks(authorizer, ctx=ctx, need_edit=True, permission=authz.WORK_ORDER_DELETE):
            _enforce_work_order(authorizer, authz.WORK_ORDER_DELETE, ctx)

        conn.execute("DELETE FROM custom_tasks WHERE work_order_id=?", (real_wo_id,))
        # Subtasks go before their checklist links: the custom_task_delete_checklist
        # trigger reads each link to remove that subtask's checklist row.
        subtask_ids = [r[0] for r in conn.execute("SELECT id FROM work_order_subtasks WHERE work_order_id=?", (real_wo_id,))]
        conn.execute("DELETE FROM work_order_subtasks WHERE work_order_id=?", (real_wo_id,))
        conn.executemany("DELETE FROM custom_task_checklists WHERE subtask_id=?", [(i,) for i in subtask_ids])
        conn.execute("DELETE FROM work_order_assignees WHERE work_order_id=?", (real_wo_id,))
        conn.execute("DELETE FROM work_order_custom_assignees WHERE work_order_id=?", (real_wo_id,))
        conn.execute("DELETE FROM work_order_attachments WHERE work_order_id=?", (real_wo_id,))
        conn.execute("DELETE FROM work_order_comments WHERE work_order_id=?", (real_wo_id,))
        conn.execute("DELETE FROM work_order_activity WHERE work_order_id=?", (real_wo_id,))
        try:
            conn.execute("DELETE FROM sop_task_details WHERE work_order_id=? OR sop_task_key LIKE ?", (real_wo_id, f"%custom-task:{real_wo_id}|%"))
            conn.execute("DELETE FROM sop_activity_daily WHERE sop_task_key LIKE ?", (f"%custom-task:{real_wo_id}|%",))
            conn.execute("DELETE FROM sop_activity_owner WHERE sop_task_key LIKE ?", (f"%custom-task:{real_wo_id}|%",))
        except Exception:
            pass
        if row["task_id"]:
            conn.execute("DELETE FROM task_checklists WHERE task_id=?", (row["task_id"],))
            conn.execute("DELETE FROM tasks WHERE id=?", (row["task_id"],))
        conn.execute("DELETE FROM work_orders WHERE sqlid=?", (real_wo_id,))

    upload_dir = Path(__file__).parent.parent / "uploads" / "work_orders" / str(real_wo_id)
    if upload_dir.exists() and upload_dir.is_dir():
        try:
            shutil.rmtree(upload_dir)
        except Exception:
            pass

    return {"ok": True, "message": "deleted", "id": real_wo_id}
