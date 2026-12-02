"""
 
Admin routes — visibility controls, store management, sync log, departments, users.
"""
import json
import os
import asyncio

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from models import (
    VisibilityRule, VisibilityUpdate, DepartmentCreate, DepartmentOut, 
    AdminUserCreate, AdminUserUpdate, AdminUserOut, UserPerformanceOut, AIPerformanceReview,
    DASHBOARD_SECTIONS, ADMIN_ONLY_DASHBOARD_SECTIONS, SECTION_VIEW_FIELDS,
    VISIBILITY_FIELDS, normalize_section_permissions,
)
from auth import require_admin, get_current_user, hash_password, is_active_user
from database import get_db, get_user_db, get_identity_admin_db
from services.shopify_service import get_all_stores, refresh_store_credentials, get_valid_token
from datetime import datetime
from email_utils import send_performance_report_email, send_owner_daily_report_email
from routes.dashboard_menu import router as dashboard_menu_router
from services.dashboard_menu import active_permission_sections
from services.dashboard_features import permission_catalog_snapshot, read_feature_grants, write_feature_grants
import authz
from audit import (
    record_audit,
    ACTION_USER_CREATE,
    ACTION_USER_UPDATE,
    ACTION_USER_DELETE,
    ACTION_USER_PASSWORD_RESET,
    ACTION_DEPARTMENT_CREATE,
    ACTION_DEPARTMENT_UPDATE,
    ACTION_DEPARTMENT_DELETE,
    ACTION_VISIBILITY_UPDATE,
    ACTION_MANAGER_CLEAR,
)


router = APIRouter(prefix="/api/admin", tags=["admin"])
router.include_router(dashboard_menu_router)

RESTRICTED_SECTIONS = {"settings", "productivity", "ai_assistant", "viktor_logs"}
# Every section a visibility rule may be stored against. Both GET /visibility
# and GET /my-sections iterate this list, so a section missing from here can be
# written to the DB but never read back — and `canView` fails closed, which
# makes the corresponding page permanently unreachable for non-admins.
#
# Retired 2026-08-31: "blog", "canva" and "performance" had no page, no route
# guard and no require_section() dependency anywhere in the codebase.
SECTIONS = DASHBOARD_SECTIONS


TAB_COLUMNS_BY_SECTION = SECTION_VIEW_FIELDS


@router.get("/permission-catalog")
def permission_catalog(user: dict = Depends(get_current_user)):
    return permission_catalog_snapshot()


def _effective_section(section, row, role, features=None, *, feature_view_allowed=None):
    if role == "admin":
        return dict.fromkeys((*VISIBILITY_FIELDS, *(feature["key"] for feature in features or [])), True)
    if row is None:
        row = {}
    return normalize_section_permissions(section, row, features, feature_view_allowed=feature_view_allowed)


def _feature_view_allowed(catalog, section, user_id, rules):
    return any(bool(rules.get((user_id, source), {}).get("can_view"))
               for source in catalog.get("feature_view_sections", {}).get(section, [section]))


def _write_visibility(conn, rules, admin, roles_after=None):
    catalog = permission_catalog_snapshot(conn, attached=True)
    sections, features = catalog["sections"], catalog["features"]
    feature_grants = read_feature_grants(conn, [rule.user_id for rule in rules]) if features else {}
    user_ids = sorted({rule.user_id for rule in rules})
    stored_rules = {(row["user_id"], row["section"]): dict(row) for row in conn.execute(
        f"SELECT * FROM visibility_rules WHERE user_id IN ({','.join('?' for _ in user_ids)})", user_ids,
    )} if user_ids else {}
    # Resolve alias access against the complete proposed batch, irrespective of
    # whether the alias or its feature-owning section is listed first.
    following_rules = {**stored_rules, **{(rule.user_id, rule.section): rule.model_dump() for rule in rules}}
    seen = set()
    prepared = []
    for rule in rules:
        key = (rule.user_id, rule.section)
        if key in seen or rule.section not in sections:
            raise HTTPException(status_code=400, detail="Unknown or duplicate dashboard permission")
        seen.add(key)
        definitions = features.get(rule.section, [])
        declared = {feature["key"] for feature in definitions}
        if set(rule.model_extra or {}) - declared:
            raise HTTPException(status_code=400, detail="Unknown dashboard feature permission")
        if any(name.startswith("can_feature_") and name not in declared for name in rule.expected_previous or {}):
            raise HTTPException(status_code=409, detail="Dashboard features changed. Reload access before saving again.")
        user = conn.execute("SELECT role FROM users_data WHERE id = ?", (rule.user_id,)).fetchone()
        if not user:
            raise HTTPException(status_code=404, detail="User not found")
        stored = {**stored_rules.get(key, {}), **feature_grants.get(key, {})}
        previous = _effective_section(rule.section, stored, user["role"], definitions,
                                      feature_view_allowed=_feature_view_allowed(catalog, rule.section, rule.user_id, stored_rules))
        # expected_previous is an effective snapshot, not a proposed grant. Do
        # not normalize away stale true features after an alias was revoked.
        if rule.expected_previous is None or {name: bool(rule.expected_previous.get(name, False)) for name in previous} != previous:
            raise HTTPException(status_code=409, detail="Page access changed. Reload access before saving again.")
        following_role = (roles_after or {}).get(rule.user_id, user["role"])
        # Administrative access is implicit. Saving an administrator's metadata
        # must not turn that access into stored grants that survive demotion.
        if following_role == "admin":
            continue
        following = _effective_section(rule.section, rule.model_dump(), following_role, definitions,
                                       feature_view_allowed=_feature_view_allowed(catalog, rule.section, rule.user_id, following_rules))
        prepared.append((rule, previous, following))
    if not prepared:
        return
    record_audit(
        user=admin, action=ACTION_VISIBILITY_UPDATE, resource_type="visibility",
        old_value=[{"user_id": rule.user_id, "section": rule.section, **previous} for rule, previous, _ in prepared],
        new_value=[{"user_id": rule.user_id, "section": rule.section, **following} for rule, _, following in prepared],
        reason="Visibility rules updated by admin", conn=conn,
    )
    columns = ", ".join(VISIBILITY_FIELDS)
    placeholders = ", ".join("?" for _ in VISIBILITY_FIELDS)
    updates = ", ".join(f"{name} = excluded.{name}" for name in VISIBILITY_FIELDS)
    for rule, _, following in prepared:
        conn.execute(
            f"INSERT INTO visibility_rules (user_id, section, {columns}) VALUES (?, ?, {placeholders}) "
            f"ON CONFLICT(user_id, section) DO UPDATE SET {updates}",
            (rule.user_id, rule.section, *(int(following[name]) for name in VISIBILITY_FIELDS)),
        )
        write_feature_grants(conn, rule.user_id, rule.section, following, features.get(rule.section, []))


def _seed_visibility(conn, user_id, role):
    if role != "admin":
        conn.executemany(
            "INSERT INTO visibility_rules (user_id, section, can_view, can_edit) VALUES (?, ?, 0, 0)",
            [(user_id, section) for section in (*SECTIONS, *ADMIN_ONLY_DASHBOARD_SECTIONS)],
        )


def _ensure_unique_email(conn, email, user_id=None):
    if conn.execute("SELECT id FROM users_data WHERE (lower(email) = ? OR lower(username) = ?) AND id != ?",
                    (email, email, user_id or -1)).fetchone():
        raise HTTPException(status_code=409, detail="Email already registered")


def _ensure_admin_remains(conn, old, role, active):
    if old["role"] != "admin" or not is_active_user(old) or (role == "admin" and active):
        return
    others = conn.execute("SELECT is_active FROM users_data WHERE role = 'admin' AND id != ?", (old["id"],)).fetchall()
    if not any(is_active_user(dict(row)) for row in others):
        raise HTTPException(status_code=409, detail="Keep at least one active administrator")


def _clear_manager_links(conn, user_id, admin):
    rows = conn.execute("SELECT id FROM app_data.departments WHERE manager_id = ?", (user_id,)).fetchall()
    if rows:
        record_audit(user=admin, action=ACTION_MANAGER_CLEAR, resource_type="department",
                     old_value={"manager_id": user_id, "departments": [row["id"] for row in rows]},
                     new_value={"manager_id": None}, reason="Manager reference cleared", conn=conn)
        conn.execute("UPDATE app_data.departments SET manager_id = NULL WHERE manager_id = ?", (user_id,))


def _admin_user_result(conn, user):
    dept = conn.execute("SELECT name FROM app_data.departments WHERE id = ?", (user["department_id"],)).fetchone() if user["department_id"] else None
    return {"id": user["id"], "username": user["name"], "email": user["email"], "role": user["role"],
            "department_id": user["department_id"], "department_name": dept["name"] if dept else None,
            "is_active": is_active_user(user), "created_at": user["created_at"] or datetime.utcnow().isoformat()}


@router.get("/visibility")
def get_all_visibility(admin: dict = Depends(require_admin)):
    """Return the same effective flags used by the current-user reader."""
    catalog = permission_catalog_snapshot()
    sections, features = catalog["sections"], catalog["features"]
    with get_user_db() as conn:
        users = conn.execute("SELECT id, email, name, role, is_active FROM users_data ORDER BY id").fetchall()
        rows = conn.execute("SELECT * FROM visibility_rules").fetchall()
        feature_grants = read_feature_grants(conn) if features else {}
    rules = {(row["user_id"], row["section"]): dict(row) for row in rows}
    return [{
        "user_id": user["id"], "email": user["email"], "name": user["name"],
        "role": user["role"], "is_active": is_active_user(dict(user)),
        "sections": {section: _effective_section(section, {
                         **rules.get((user["id"], section), {}), **feature_grants.get((user["id"], section), {})
                     }, user["role"], features.get(section, []),
                        feature_view_allowed=_feature_view_allowed(catalog, section, user["id"], rules))
                     for section in sections},
    } for user in users]


@router.put("/visibility")
def update_visibility(data: VisibilityUpdate, admin: dict = Depends(require_admin)):
    """Compare snapshots and save the complete batch in one audited transaction."""
    with get_identity_admin_db() as conn:
        _write_visibility(conn, data.rules, admin)
    from auth import invalidate_auth_cache
    invalidate_auth_cache()
    return {"success": True}


@router.get("/my-sections")
def get_my_sections(user: dict = Depends(get_current_user)):
    catalog = permission_catalog_snapshot()
    sections, features = catalog["sections"], catalog["features"]
    with get_user_db() as conn:
        rows = conn.execute("SELECT * FROM visibility_rules WHERE user_id = ?", (user["id"],)).fetchall()
        feature_grants = read_feature_grants(conn, [user["id"]]) if features else {}
    rules = {(user["id"], row["section"]): dict(row) for row in rows}
    return {section: _effective_section(section, {
        **rules.get((user["id"], section), {}), **feature_grants.get((user["id"], section), {})
    }, user["role"], features.get(section, []),
        feature_view_allowed=_feature_view_allowed(catalog, section, user["id"], rules)) for section in sections}


@router.get("/stores")
def list_stores(admin: dict = Depends(require_admin)):
    """List all Shopify store connections (masks secrets)."""
    stores = get_all_stores()
    for s in stores:
        if s.get("client_secret"):
            s["client_secret"] = s["client_secret"][:8] + "..."
        if s.get("access_token"):
            s["access_token"] = s["access_token"][:12] + "..."
    return stores


@router.post("/stores/refresh-tokens")
async def refresh_tokens(store_name: str | None = None, admin: dict = Depends(require_admin)):
    try:
        return await asyncio.to_thread(refresh_store_credentials, store_name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/sync-log")
def get_sync_log(limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0),
                       admin: dict = Depends(require_admin)):
    with get_db() as conn:
        rows = conn.execute(
            "SELECT * FROM sync_log ORDER BY id DESC LIMIT ? OFFSET ?", (limit, offset)
        ).fetchall()
    return [dict(row) for row in rows]


# ── Departments ────────────────────────────────────────────────────

def _enrich_department_activity(dept_row, members, conn) -> dict:
    total_users = len(members)
    return {
        "id": dept_row["id"],
        "name": dept_row["name"],
        "description": dept_row["description"],
        "created_at": dept_row["created_at"],
        "member_count": total_users
    }


def _validate_department_id(department_id, conn=None):
    if department_id is None:
        return None
    if isinstance(department_id, bool) or not isinstance(department_id, int) or department_id <= 0:
        raise HTTPException(status_code=400, detail="Invalid department_id")
    if conn is None:
        with get_db() as app_conn:
            row = app_conn.execute("SELECT id FROM departments WHERE id = ?", (department_id,)).fetchone()
    else:
        row = conn.execute("SELECT id FROM app_data.departments WHERE id = ?", (department_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=400, detail="Department does not exist")
    return department_id

@router.post("/departments", response_model=DepartmentOut)
def create_department(data: DepartmentCreate, admin: dict = Depends(require_admin)):
    now = datetime.utcnow().isoformat()
    with get_identity_admin_db() as conn:
        if conn.execute("SELECT id FROM app_data.departments WHERE lower(name) = lower(?)", (data.name,)).fetchone():
            raise HTTPException(status_code=409, detail="A department with that name already exists")
        record_audit(user=admin, action=ACTION_DEPARTMENT_CREATE, resource_type="department",
                     new_value=data.model_dump(), reason="Department created by admin", conn=conn)
        cursor = conn.execute("INSERT INTO app_data.departments (name, description, created_at) VALUES (?, ?, ?)",
                              (data.name, data.description, now))
        dept = conn.execute("SELECT * FROM app_data.departments WHERE id = ?", (cursor.lastrowid,)).fetchone()
        return _enrich_department_activity(dept, [], conn)


@router.get("/departments", response_model=list[DepartmentOut])
def list_departments(admin: dict = Depends(require_admin)):
    """List all departments with member counts and activity analytics."""
    with get_db() as conn:
        depts = conn.execute("SELECT * FROM departments ORDER BY name").fetchall()
        result = []
        for d in depts:
            with get_user_db() as uconn:
                members = uconn.execute(
                    "SELECT id, email, name, role, last_login, COALESCE(login_count, 0) as login_count FROM users_data WHERE department_id = ?", (d["id"],)
                ).fetchall()
            result.append(_enrich_department_activity(d, members, conn))
    return result


@router.patch("/departments/{dept_id}", response_model=DepartmentOut)
def update_department(dept_id: int, data: DepartmentCreate, admin: dict = Depends(require_admin)):
    with get_identity_admin_db() as conn:
        dept = conn.execute("SELECT * FROM app_data.departments WHERE id = ?", (dept_id,)).fetchone()
        if not dept:
            raise HTTPException(status_code=404, detail="Department not found")
        if conn.execute("SELECT id FROM app_data.departments WHERE lower(name) = lower(?) AND id != ?",
                        (data.name, dept_id)).fetchone():
            raise HTTPException(status_code=409, detail="A department with that name already exists")
        record_audit(user=admin, action=ACTION_DEPARTMENT_UPDATE, resource_type="department",
                     resource_id=str(dept_id), old_value={"name": dept["name"], "description": dept["description"]},
                     new_value=data.model_dump(), reason="Department updated by admin", conn=conn)
        conn.execute("UPDATE app_data.departments SET name = ?, description = ? WHERE id = ?",
                     (data.name, data.description, dept_id))
        dept = conn.execute("SELECT * FROM app_data.departments WHERE id = ?", (dept_id,)).fetchone()
        members = conn.execute("SELECT id FROM users_data WHERE department_id = ?", (dept_id,)).fetchall()
        return _enrich_department_activity(dept, members, conn)


@router.delete("/departments/{dept_id}")
def delete_department(dept_id: int, admin: dict = Depends(require_admin)):
    with get_identity_admin_db() as conn:
        dept = conn.execute("SELECT id, name FROM app_data.departments WHERE id = ?", (dept_id,)).fetchone()
        if not dept:
            raise HTTPException(status_code=404, detail="Department not found")
        if conn.execute("SELECT COUNT(*) FROM users_data WHERE department_id = ?", (dept_id,)).fetchone()[0]:
            raise HTTPException(status_code=400, detail="Remove all users from this department before deleting.")
        record_audit(user=admin, action=ACTION_DEPARTMENT_DELETE, resource_type="department",
                     resource_id=str(dept_id), old_value=dict(dept), reason="Department deleted by admin", conn=conn)
        conn.execute("DELETE FROM app_data.departments WHERE id = ?", (dept_id,))
    return {"success": True}



# ── User Management ────────────────────────────────────────────────

@router.post("/users", response_model=AdminUserOut)
def create_user(data: AdminUserCreate, admin: dict = Depends(require_admin)):
    if data.role not in authz.VALID_ROLES:
        raise HTTPException(status_code=400, detail=f"Invalid role: {data.role}")
    now = datetime.utcnow().isoformat()
    hashed = hash_password(data.password)
    with get_identity_admin_db() as conn:
        _validate_department_id(data.department_id, conn)
        _ensure_unique_email(conn, data.email)
        record_audit(user=admin, action=ACTION_USER_CREATE, resource_type="user",
                     new_value={"email": data.email, "name": data.username, "role": data.role, "department_id": data.department_id},
                     reason="User created by admin", conn=conn)
        conn.execute(
            """INSERT INTO users_data (email, name, password, role, department_id, is_active, created_by, created_at)
               VALUES (?, ?, ?, ?, ?, 1, ?, ?)""",
            (data.email, data.username, hashed, data.role, data.department_id, admin["id"], now))
        user = dict(conn.execute("SELECT * FROM users_data WHERE lower(email) = ?", (data.email,)).fetchone())
        _seed_visibility(conn, user["id"], user["role"])
        result = _admin_user_result(conn, user)
    return result


@router.get("/users", response_model=list[AdminUserOut])
def list_users(department_id: int = None, admin: dict = Depends(require_admin)):
    """List all users with optional department filter."""
    query = "SELECT * FROM users_data WHERE 1=1"
    params = []
    if department_id is not None:
        query += " AND department_id = ?"
        params.append(department_id)
    query += " ORDER BY name"
    with get_user_db() as conn:
        users = conn.execute(query, params).fetchall()
    with get_db() as conn:
        departments = {row["id"]: row["name"] for row in conn.execute("SELECT id, name FROM departments").fetchall()}
    result = []
    for u in users:
        dept_name = departments.get(u["department_id"])
        result.append({
            "id": u["id"],
            "username": u["name"],
            "email": u["email"],
            "role": u["role"],
            "department_id": u["department_id"],
            "department_name": dept_name,
            "is_active": is_active_user(dict(u)),
            "created_at": u["created_at"] or datetime.utcnow().isoformat(),
        })
    return result


@router.patch("/users/{user_id}", response_model=AdminUserOut)
def update_user(user_id: int, data: AdminUserUpdate, admin: dict = Depends(require_admin)):
    changes = data.model_dump(exclude_unset=True, exclude={"visibility_rules", "expected_department_id"})
    if not changes and data.visibility_rules is None:
        raise HTTPException(status_code=400, detail="No fields to update")
    if "role" in changes and changes["role"] not in authz.VALID_ROLES:
        raise HTTPException(status_code=400, detail="Invalid role")
    if changes.get("is_active") is False and admin["id"] == user_id:
        raise HTTPException(status_code=400, detail="Cannot deactivate yourself")
    with get_identity_admin_db() as conn:
        row = conn.execute("SELECT * FROM users_data WHERE id = ?", (user_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="User not found")
        old = dict(row)
        if "department_id" in changes:
            if "expected_department_id" not in data.model_fields_set or data.expected_department_id != old["department_id"]:
                raise HTTPException(status_code=409, detail="Department changed. Reload this user before saving again.")
            _validate_department_id(changes["department_id"], conn)
            if data.visibility_rules is None:
                raise HTTPException(status_code=400, detail="Department changes require the complete visibility_rules snapshot")
            if {rule.section for rule in data.visibility_rules} != set(active_permission_sections(conn, attached=True)):
                raise HTTPException(status_code=400, detail="Department changes require every dashboard section")
        if "email" in changes:
            _ensure_unique_email(conn, changes["email"], user_id)
        _ensure_admin_remains(conn, old, changes.get("role", old["role"]), changes.get("is_active", is_active_user(old)))
        if data.visibility_rules is not None:
            if any(rule.user_id != user_id for rule in data.visibility_rules):
                raise HTTPException(status_code=400, detail="Visibility rules must belong to the updated user")
            _write_visibility(conn, data.visibility_rules, admin, {user_id: changes.get("role", old["role"])})
        record_audit(user=admin, action=ACTION_USER_UPDATE, resource_type="user", resource_id=str(user_id),
                     old_value={key: old.get("name" if key == "username" else key) for key in changes},
                     new_value=changes, reason="User updated by admin", conn=conn)
        if changes:
            fields = ["name = ?" if key == "username" else f"{key} = ?" for key in changes]
            values = list(changes.values())
            if "email" in changes and (not old.get("username") or old["username"].lower() == (old.get("email") or "").lower()):
                fields.append("username = ?")
                values.append(changes["email"])
            conn.execute(f"UPDATE users_data SET {', '.join(fields)} WHERE id = ?", [*values, user_id])
        user = dict(conn.execute("SELECT * FROM users_data WHERE id = ?", (user_id,)).fetchone())
        if (old["role"] == "manager" and user["role"] != "manager") or not is_active_user(user):
            _clear_manager_links(conn, user_id, admin)
        result = _admin_user_result(conn, user)
    from auth import invalidate_auth_cache
    invalidate_auth_cache(user_id)
    return result


@router.patch("/users/{user_id}/reset-password")
def reset_password(user_id: int, data: dict, admin: dict = Depends(require_admin)):
    password = data.get("new_password")
    if not isinstance(password, str) or len(password) < 6:
        raise HTTPException(status_code=400, detail="Password must be at least 6 characters")
    hashed = hash_password(password)
    with get_identity_admin_db() as conn:
        if not conn.execute("SELECT id FROM users_data WHERE id = ?", (user_id,)).fetchone():
            raise HTTPException(status_code=404, detail="User not found")
        record_audit(user=admin, action=ACTION_USER_PASSWORD_RESET, resource_type="user",
                     resource_id=str(user_id), reason="Password reset by admin", conn=conn)
        conn.execute("UPDATE users_data SET password_hash = ?, password = ?, updated_at = datetime('now') WHERE id = ?",
                     (hashed, hashed, user_id))
    from auth import invalidate_auth_cache
    invalidate_auth_cache(user_id)
    return {"success": True}


@router.delete("/users/{user_id}")
def delete_user(user_id: int, admin: dict = Depends(require_admin)):
    if admin["id"] == user_id:
        raise HTTPException(status_code=400, detail="Cannot deactivate yourself")
    with get_identity_admin_db() as conn:
        row = conn.execute("SELECT * FROM users_data WHERE id = ?", (user_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="User not found")
        _ensure_admin_remains(conn, dict(row), row["role"], False)
        record_audit(user=admin, action=ACTION_USER_DELETE, resource_type="user",
                     resource_id=str(user_id), reason="User deactivated by admin", conn=conn)
        _clear_manager_links(conn, user_id, admin)
        conn.execute("UPDATE users_data SET is_active = 0 WHERE id = ?", (user_id,))
    from auth import invalidate_auth_cache
    invalidate_auth_cache(user_id)
    return {"success": True}


def _performance_summary_rows(user_id: int | None = None, days: int = 30) -> list[dict]:
    """
    Fetch per-user performance metrics.
    Attaches hitl.db scoped to this function only so background sync connections
    are never affected.
    """
    from pathlib import Path
    from config import settings
    hitl_path = str(Path(settings.DB_PATH).parent / "hitl.db")
    with get_db() as conn:
        conn.execute("ATTACH DATABASE ? AS hitl", (hitl_path,))
        filters = ["u.is_active = 1"]
        # 7 params: assigned, completed, in_progress, overdue, avg_completion, comments, subtasks_created
        params: list = [days, days, days, days, days, days, days]
        if user_id is not None:
            filters.append("u.id = ?")
            params.append(user_id)

        rows = conn.execute(f"""
            SELECT u.id as user_id, u.name as user_name, u.email as employee_email, d.name as department_name,
                   (SELECT COUNT(*) FROM work_orders w
                    JOIN work_order_assignees a ON a.work_order_id = w.sqlid
                    WHERE a.user_id = u.id
                    AND datetime(w.created_at) > datetime('now', '-' || ? || ' days')) as tasks_assigned,
                   (SELECT COUNT(*) FROM work_orders w
                    JOIN work_order_assignees a ON a.work_order_id = w.sqlid
                    WHERE a.user_id = u.id AND w.status = 'completed'
                    AND datetime(w.updated_at) > datetime('now', '-' || ? || ' days')) as tasks_completed,
                   (SELECT COUNT(*) FROM work_orders w
                    JOIN work_order_assignees a ON a.work_order_id = w.sqlid
                    WHERE a.user_id = u.id AND w.status != 'completed' AND w.status != 'archived'
                    AND datetime(w.created_at) > datetime('now', '-' || ? || ' days')) as tasks_in_progress,
                   (SELECT COUNT(*) FROM work_orders w
                    JOIN work_order_assignees a ON a.work_order_id = w.sqlid
                    WHERE a.user_id = u.id AND w.status != 'completed'
                    AND w.deadline IS NOT NULL AND datetime(w.deadline) < datetime('now')
                    AND datetime(w.deadline) > datetime('now', '-' || ? || ' days')) as tasks_overdue,
                   (SELECT COUNT(*) FROM work_orders w
                    JOIN work_order_assignees a ON a.work_order_id = w.sqlid
                    WHERE a.user_id = u.id AND w.status != 'completed'
                    AND w.deadline IS NOT NULL AND datetime(w.deadline) < datetime('now')) as tasks_overdue_total,
                   (SELECT COALESCE(AVG(julianday(w.updated_at) - julianday(w.created_at)), 0)
                    FROM work_orders w
                    JOIN work_order_assignees a ON a.work_order_id = w.sqlid
                    WHERE a.user_id = u.id AND w.status = 'completed'
                    AND datetime(w.updated_at) > datetime('now', '-' || ? || ' days')) as avg_completion_days,
                   (SELECT COUNT(*) FROM work_order_comments
                    WHERE user_id = u.id
                    AND datetime(created_at) > datetime('now', '-' || ? || ' days')) as comments_posted,
                   (SELECT COUNT(*) FROM work_order_subtasks s
                    WHERE s.created_by = u.id
                    AND datetime(s.created_at) > datetime('now', '-' || ? || ' days')) as subtasks_created
            FROM hitl.users_data u
            LEFT JOIN departments d ON u.department_id = d.id
            WHERE {' AND '.join(filters)}
            ORDER BY u.name
        """, params).fetchall()

    result = []
    for r in rows:
        tasks_assigned = r["tasks_assigned"] or 0
        tasks_completed = r["tasks_completed"] or 0
        tasks_in_progress = r["tasks_in_progress"] or 0
        tasks_overdue = r["tasks_overdue"] or 0
        tasks_overdue_total = r["tasks_overdue_total"] or 0
        avg_completion_days = float(r["avg_completion_days"] or 0)
        comments_posted = r["comments_posted"] or 0
        subtasks_created = r["subtasks_created"] or 0

        completion_rate = round((tasks_completed / tasks_assigned * 100) if tasks_assigned > 0 else 0, 1)
        speed_bonus = 10 if avg_completion_days < 1 else (5 if avg_completion_days < 3 else 0)
        activity_score_raw = (
            (tasks_completed * 20) +
            speed_bonus -
            (tasks_overdue * 15)
        )
        activity_score = min(max(round(activity_score_raw, 2), 0), 100)
        result.append({
            "user_id": r["user_id"],
            "user_name": r["user_name"],
            "employee_email": r["employee_email"],
            "department_name": r["department_name"],
            "tasks_assigned": tasks_assigned,
            "tasks_completed": tasks_completed,
            "tasks_in_progress": tasks_in_progress,
            "tasks_overdue": tasks_overdue,
            "tasks_overdue_total": tasks_overdue_total,
            "avg_completion_days": round(avg_completion_days, 2),
            "completion_rate": completion_rate,
            "comments_posted": comments_posted,
            "activity_score": activity_score,
            "subtasks_created": subtasks_created,
        })
    return result


@router.get("/performance/summary", response_model=list[UserPerformanceOut])
async def get_performance_summary(
    user_id: int | None = Query(default=None),
    days: int = Query(default=30),
    admin: dict = Depends(require_admin),
):
    return _performance_summary_rows(user_id=user_id, days=days)


@router.get("/performance/ai-review", response_model=AIPerformanceReview)
async def get_ai_performance_review(
    user_id: int = Query(...),
    days: int = Query(default=30),
    refresh: bool = Query(default=False),
    admin: dict = Depends(require_admin),
):
    rows = _performance_summary_rows(user_id=user_id, days=days)
    if not rows:
        raise HTTPException(status_code=404, detail="User not found")
    data = rows[0]

    # Check cache
    if not refresh:
        with get_db() as conn:
            cached = conn.execute(
                "SELECT review_text, generated_at FROM ai_reviews_cache WHERE user_id = ? AND days = ?",
                (user_id, days)
            ).fetchone()
            if cached:
                gen_at = datetime.fromisoformat(cached["generated_at"])
                if (datetime.utcnow() - gen_at).total_seconds() < 86400:
                    hours_ago = int((datetime.utcnow() - gen_at).total_seconds() // 3600)
                    return {
                        "user_id": data["user_id"],
                        "user_name": data["user_name"],
                        "period_days": days,
                        "performance_data": data,
                        "ai_review": f"{cached['review_text']}\n\n*(Cached — generated {hours_ago} hours ago)*",
                        "generated_at": cached["generated_at"],
                    }

    if not os.getenv("OPENAI_API_KEY"):
        raise HTTPException(status_code=503, detail="OpenAI API key is not configured")

    system_prompt = """You are a fair, constructive HR performance analyst. Evaluate employee work order performance based on tasks assigned, tasks completed, overdue tasks, and subtask updates added by the employee (representing incremental progress updates). Ignore other auxiliary metrics. Always be specific, data-driven, and actionable. End with exactly 3 clear recommendations."""
    user_prompt = f"""
Employee: {data['user_name']}
Department: {data['department_name']}
Period: Last {days} days

Tasks assigned in this period: {data['tasks_assigned']}
Tasks completed: {data['tasks_completed']}
Tasks in progress (not yet done): {data['tasks_in_progress']}
Overdue tasks (deadline passed within period): {data['tasks_overdue']}
Total overdue tasks (all time): {data['tasks_overdue_total']}
Completion rate: {data['completion_rate']}%
Average days to complete a task: {data['avg_completion_days']}
Activity score: {data['activity_score']} / 100
Subtasks created (incremental updates): {data['subtasks_created']}

Based on the above, write a concise performance summary covering:
1. How many tasks were assigned and how many were completed.
2. Whether deadlines are being met or missed.
3. How the completion rate and speed reflect on performance.
4. Whether the employee is actively using subtask progress updates to track and report their work (providing incremental updates under main tasks).
Then give exactly 3 specific, actionable recommendations.
"""

    try:
        import asyncio
        from openai import OpenAI
        def _call():
            client = OpenAI(timeout=30.0)
            return client.chat.completions.create(
                model="gpt-4o",
                messages=[{"role": "system", "content": system_prompt}, {"role": "user", "content": user_prompt}],
            )
        completion = await asyncio.to_thread(_call)
        ai_review = completion.choices[0].message.content or ""
    except Exception as e:
        raise HTTPException(status_code=503, detail=f"AI review unavailable: {str(e)}")

    generated_at_str = datetime.utcnow().isoformat()
    # Save to cache
    with get_db() as conn:
        conn.execute("""
            INSERT OR REPLACE INTO ai_reviews_cache (user_id, days, review_text, generated_at)
            VALUES (?, ?, ?, ?)
        """, (user_id, days, ai_review, generated_at_str))

    return {
        "user_id": data["user_id"],
        "user_name": data["user_name"],
        "period_days": days,
        "performance_data": data,
        "ai_review": ai_review,
        "generated_at": generated_at_str,
    }


@router.post("/performance/team-ai-review")
async def get_team_ai_review(
    body: dict,
    admin: dict = Depends(require_admin),
):
    days = body.get("days", 30)
    refresh = body.get("refresh", False)

    # ── Check team report cache (skip if refresh requested) ──
    if not refresh:
        with get_db() as conn:
            cached = conn.execute(
                "SELECT * FROM team_reports_cache WHERE days = ?", (days,)
            ).fetchone()
            if cached:
                gen_at = datetime.fromisoformat(cached["generated_at"])
                hours_old = (datetime.utcnow() - gen_at).total_seconds() / 3600
                is_stale = hours_old >= 1
                return {
                    "period_days": days,
                    "generated_at": cached["generated_at"],
                    "team_summary": json.loads(cached["team_summary"]),
                    "team_review": cached["team_review"],
                    "employees": json.loads(cached["employees_json"]),
                    "is_stale": is_stale,
                    "cached": True,
                }

    rows = _performance_summary_rows(user_id=None, days=days)

    if not rows:
        raise HTTPException(status_code=404, detail="No employees found")

    total_assigned = sum(r["tasks_assigned"] for r in rows)
    total_completed = sum(r["tasks_completed"] for r in rows)
    total_overdue = sum(r["tasks_overdue"] for r in rows)
    avg_score = round(sum(r["activity_score"] for r in rows) / len(rows), 1)
    avg_rate = round(sum(r["completion_rate"] for r in rows) / len(rows), 1)

    if not os.getenv("OPENAI_API_KEY"):
        raise HTTPException(status_code=503, detail="OpenAI API key is not configured")

    from openai import OpenAI
    import asyncio

    async def _generate_review(data: dict) -> dict:
        user_id = data["user_id"]
        system_prompt = "You are a fair, constructive HR performance analyst. Evaluate employee work order performance based on tasks assigned, tasks completed, overdue tasks, and subtask updates added by the employee (representing incremental progress updates). Ignore other auxiliary metrics. Always be specific, data-driven, and actionable. End with exactly 3 clear recommendations."
        user_prompt = f"""
Employee: {data['user_name']}
Department: {data['department_name']}
Period: Last {days} days

Tasks assigned in this period: {data['tasks_assigned']}
Tasks completed: {data['tasks_completed']}
Tasks in progress (not yet done): {data['tasks_in_progress']}
Overdue tasks (deadline passed within period): {data['tasks_overdue']}
Total overdue tasks (all time): {data['tasks_overdue_total']}
Completion rate: {data['completion_rate']}%
Average days to complete a task: {data['avg_completion_days']}
Activity score: {data['activity_score']} / 100
Subtasks created (incremental updates): {data['subtasks_created']}

Based on the above, write a concise performance summary covering:
1. How many tasks were assigned and how many were completed.
2. Whether deadlines are being met or missed.
3. How the completion rate and speed reflect on performance.
4. Whether the employee is actively using subtask progress updates to track and report their work (providing incremental updates under main tasks).
Then give exactly 3 specific, actionable recommendations.
"""
        try:
            def _call():
                client = OpenAI(timeout=30.0)
                return client.chat.completions.create(
                    model="gpt-4o",
                    messages=[{"role": "system", "content": system_prompt}, {"role": "user", "content": user_prompt}],
                )
            completion = await asyncio.to_thread(_call)
            ai_review = completion.choices[0].message.content or ""
        except Exception as e:
            ai_review = f"AI review unavailable: {str(e)}"
        generated_at_str = datetime.utcnow().isoformat()
        with get_db(write=True) as conn:
            conn.execute("""
                INSERT OR REPLACE INTO ai_reviews_cache (user_id, days, review_text, generated_at)
                VALUES (?, ?, ?, ?)
            """, (user_id, days, ai_review, generated_at_str))
        return {
            "user_id": user_id,
            "user_name": data["user_name"],
            "department_name": data["department_name"],
            "performance_data": data,
            "ai_review": ai_review,
            "generated_at": generated_at_str,
        }

    employees = []
    uncached = []
    for data in rows:
        user_id = data["user_id"]
        if not refresh:
            with get_db() as conn:
                cached = conn.execute(
                    "SELECT review_text, generated_at FROM ai_reviews_cache WHERE user_id = ? AND days = ?",
                    (user_id, days)
                ).fetchone()
                if cached:
                    employees.append({
                        "user_id": user_id,
                        "user_name": data["user_name"],
                        "department_name": data["department_name"],
                        "performance_data": data,
                        "ai_review": cached["review_text"],
                        "generated_at": cached["generated_at"],
                    })
                    continue
        uncached.append(data)

    if uncached:
        results = await asyncio.gather(*[_generate_review(d) for d in uncached])
        employees.extend(results)

    team_data_text = "\n".join(
        f"- {e['user_name']} ({e['department_name']}): "
        f"Assigned {e['performance_data']['tasks_assigned']}, "
        f"Completed {e['performance_data']['tasks_completed']}, "
        f"Overdue {e['performance_data']['tasks_overdue']}, "
        f"Subtasks created {e['performance_data']['subtasks_created']}, "
        f"Score {e['performance_data']['activity_score']}/100"
        for e in employees
    )

    team_system_prompt = "You are a senior HR director analyzing a team's performance. Provide a concise department-wide summary highlighting top performers, areas of concern, and 3 team-level recommendations."
    team_user_prompt = f"""
Team overview for the last {days} days:

Total employees: {len(employees)}
Total tasks assigned: {total_assigned}
Total tasks completed: {total_completed}
Total overdue: {total_overdue}
Average activity score: {avg_score}/100
Average completion rate: {avg_rate}%

Per-employee breakdown:
{team_data_text}

Provide:
1. A brief team-wide performance summary.
2. Who is performing well and who needs improvement.
3. Exactly 3 actionable recommendations for the team/department leads.
"""

    try:
        def _call_team():
            client = OpenAI(timeout=30.0)
            return client.chat.completions.create(
                model="gpt-4o",
                messages=[{"role": "system", "content": team_system_prompt}, {"role": "user", "content": team_user_prompt}],
            )
        completion = await asyncio.to_thread(_call_team)
        team_review = completion.choices[0].message.content or ""
    except Exception as e:
        team_review = f"Team summary unavailable: {str(e)}"

    generated_at_str = datetime.utcnow().isoformat()
    team_summary = {
        "total_assigned": total_assigned,
        "total_completed": total_completed,
        "total_overdue": total_overdue,
        "avg_score": avg_score,
        "avg_completion_rate": avg_rate,
        "employee_count": len(employees),
    }

    # ── Save to team_reports_cache ──
    with get_db(write=True) as conn:
        conn.execute("""
            INSERT OR REPLACE INTO team_reports_cache (days, team_summary, team_review, employees_json, employee_count, generated_at, is_stale)
            VALUES (?, ?, ?, ?, ?, ?, 0)
        """, (
            days,
            json.dumps(team_summary),
            team_review,
            json.dumps(employees, default=str),
            len(employees),
            generated_at_str,
        ))

    return {
        "period_days": days,
        "generated_at": generated_at_str,
        "team_summary": team_summary,
        "team_review": team_review,
        "employees": employees,
        "is_stale": False,
        "cached": False,
    }


@router.post("/performance/send-report")
async def send_performance_report(
    body: dict,
    admin: dict = Depends(require_admin),
):
    user_id = body["user_id"]
    days = body.get("days", 30)
    review_text = body.get("review_text", "")
    employee_email = body.get("employee_email", "")
    employee_name = body.get("employee_name", "")

    rows = _performance_summary_rows(user_id=user_id, days=days)
    if not rows:
        raise HTTPException(status_code=404, detail="User not found")
    data = rows[0]

    success = await send_performance_report_email(
        to_email=employee_email,
        employee_name=employee_name,
        performance_data=data,
        ai_review=review_text,
        period_days=days,
    )

    if not success:
        raise HTTPException(status_code=500, detail="Failed to send email")

    return {"success": True, "message": f"Report sent to {employee_email}"}


@router.post("/performance/send-all-reports")
async def send_all_performance_reports(
    body: dict,
    admin: dict = Depends(require_admin),
):
    days = body.get("days", 30)
    rows = _performance_summary_rows(user_id=None, days=days)

    if not rows:
        raise HTTPException(status_code=404, detail="No employees found")

    results = []
    for data in rows:
        user_id = data["user_id"]
        employee_email = data.get("employee_email", "")
        employee_name = data["user_name"]

        if not employee_email:
            results.append({"user_id": user_id, "user_name": employee_name, "status": "skipped", "reason": "No email"})
            continue

        review_text = ""
        with get_db() as conn:
            cached = conn.execute(
                "SELECT review_text FROM ai_reviews_cache WHERE user_id = ? AND days = ?",
                (user_id, days)
            ).fetchone()
            if cached:
                review_text = cached["review_text"]

        if not review_text:
            system_prompt = "You are a fair, constructive HR performance analyst. Evaluate employee work order performance based on three core metrics. End with exactly 3 clear recommendations."
            user_prompt = f"""
Employee: {data['user_name']}
Department: {data['department_name']}
Period: Last {days} days

Tasks assigned: {data['tasks_assigned']}
Tasks completed: {data['tasks_completed']}
Overdue (period): {data['tasks_overdue']}
Completion rate: {data['completion_rate']}%
Score: {data['activity_score']}/100

Write a concise performance summary with 3 recommendations.
"""
            try:
                import asyncio
                from openai import OpenAI
                def _call():
                    client = OpenAI(timeout=30.0)
                    return client.chat.completions.create(
                        model="gpt-4o",
                        messages=[{"role": "system", "content": system_prompt}, {"role": "user", "content": user_prompt}],
                    )
                _completion = await asyncio.to_thread(_call)
                review_text = _completion.choices[0].message.content or ""
            except Exception:
                results.append({"user_id": user_id, "user_name": employee_name, "status": "failed", "reason": "AI error"})
                continue

        success = await send_performance_report_email(
            to_email=employee_email,
            employee_name=employee_name,
            performance_data=data,
            ai_review=review_text,
            period_days=days,
        )
        results.append({
            "user_id": user_id,
            "user_name": employee_name,
            "email": employee_email,
            "status": "sent" if success else "failed",
        })

    sent = sum(1 for r in results if r["status"] == "sent")
    failed = sum(1 for r in results if r["status"] == "failed")
    skipped = sum(1 for r in results if r["status"] == "skipped")

    return {"success": True, "sent": sent, "failed": failed, "skipped": skipped, "results": results}


@router.post("/performance/send-owner-daily-report")
async def send_owner_daily_report(
    body: dict,
    admin: dict = Depends(require_admin),
):
    days = 1
    owner_email = body.get("owner_email", "engineer.dtlamarketing@gmail.com")
    owner_name = body.get("owner_name", "Owner")

    rows = _performance_summary_rows(user_id=None, days=days)
    if not rows:
        raise HTTPException(status_code=404, detail="No employees found")

    total_assigned = sum(r["tasks_assigned"] for r in rows)
    total_completed = sum(r["tasks_completed"] for r in rows)
    total_overdue = sum(r["tasks_overdue"] for r in rows)
    avg_score = round(sum(r["activity_score"] for r in rows) / len(rows), 1) if rows else 0

    team_summary = {
        "total_assigned": total_assigned,
        "total_completed": total_completed,
        "total_overdue": total_overdue,
        "avg_score": avg_score,
        "employee_count": len(rows),
    }

    success = await send_owner_daily_report_email(
        to_email=owner_email,
        owner_name=owner_name,
        all_employees=rows,
        team_summary=team_summary,
    )

    if not success:
        raise HTTPException(status_code=500, detail="Failed to send owner daily report")

    return {
        "success": True,
        "message": f"Daily report sent to {owner_email}",
        "team_summary": team_summary,
    }


@router.get("/performance/snapshots")
def get_performance_snapshots(user_id: int, admin: dict = Depends(require_admin)):
    """Get the trend of performance snapshots for a user."""
    with get_db() as conn:
        rows = conn.execute(
            "SELECT snapshot_date, activity_score FROM performance_snapshots WHERE user_id = ? ORDER BY id ASC",
            (user_id,)
        ).fetchall()
    return [{"snapshot_date": r["snapshot_date"], "activity_score": r["activity_score"]} for r in rows]

@router.get("/performance/task-history")
def get_performance_task_history(user_id: int, days: int = 30, admin: dict = Depends(require_admin)):
    """Get the full task history for a user for the performance tab."""
    with get_db() as conn:
        rows = conn.execute(f"""
            SELECT w.sqlid as id, w.display_id, w.title, w.status, 
                   w.created_at, w.updated_at, w.deadline,
                   ROUND(julianday(w.updated_at) - julianday(w.created_at), 1) as days_taken
            FROM work_orders w
            JOIN work_order_assignees a ON a.work_order_id = w.sqlid
            WHERE a.user_id = ?
            AND datetime(w.created_at) > datetime('now', '-' || ? || ' days')
            ORDER BY w.created_at DESC
        """, (user_id, days)).fetchall()
    
    result = []
    for r in rows:
        result.append({
            "id": r["id"],
            "display_id": r["display_id"],
            "title": r["title"],
            "status": r["status"],
            "created_at": r["created_at"],
            "updated_at": r["updated_at"],
            "deadline": r["deadline"],
            "days_taken": r["days_taken"]
        })
    return result


# ── AI Cost Dashboard ─────────────────────────────────────────

@router.get("/ai-costs")
def get_ai_costs(
    user: dict = Depends(require_admin),
):
    """AI usage cost breakdown by window (7d/30d/60d/90d) and by service."""
    with get_db() as conn:
        windows = [7, 30, 60, 90]
        result = {}

        for days in windows:
            since = f"datetime('now', '-{days} days')"

            # Total for window
            total_row = conn.execute(f"""
                SELECT
                    COUNT(*) calls,
                    COALESCE(SUM(input_tokens), 0) input_tokens,
                    COALESCE(SUM(output_tokens), 0) output_tokens,
                    COALESCE(SUM(total_cost_usd), 0) total_cost
                FROM ai_usage_log
                WHERE datetime(timestamp) >= {since}
            """).fetchone()

            # By service for window
            by_service = conn.execute(f"""
                SELECT service, model,
                    COUNT(*) calls,
                    COALESCE(SUM(input_tokens), 0) input_tokens,
                    COALESCE(SUM(output_tokens), 0) output_tokens,
                    COALESCE(SUM(total_cost_usd), 0) total_cost
                FROM ai_usage_log
                WHERE datetime(timestamp) >= {since}
                GROUP BY service, model
                ORDER BY total_cost DESC
            """).fetchall()

            # Daily trend for window
            daily = conn.execute(f"""
                SELECT date(timestamp) day,
                    COUNT(*) calls,
                    COALESCE(SUM(total_cost_usd), 0) cost
                FROM ai_usage_log
                WHERE datetime(timestamp) >= {since}
                GROUP BY date(timestamp)
                ORDER BY day ASC
            """).fetchall()

            result[f"{days}d"] = {
                "window_days": days,
                "total_calls": total_row["calls"],
                "total_input_tokens": total_row["input_tokens"],
                "total_output_tokens": total_row["output_tokens"],
                "total_cost_usd": round(total_row["total_cost"], 4),
                "by_service": [
                    {
                        "service": r["service"],
                        "model": r["model"],
                        "calls": r["calls"],
                        "input_tokens": r["input_tokens"],
                        "output_tokens": r["output_tokens"],
                        "cost_usd": round(r["total_cost"], 4),
                    }
                    for r in by_service
                ],
                "daily_trend": [
                    {"date": r["day"], "calls": r["calls"], "cost_usd": round(r["cost"], 4)}
                    for r in daily
                ],
            }

        # All-time totals by service
        all_time = conn.execute("""
            SELECT service, model,
                COUNT(*) calls,
                COALESCE(SUM(total_cost_usd), 0) total_cost
            FROM ai_usage_log
            GROUP BY service, model
            ORDER BY total_cost DESC
        """).fetchall()

        result["all_time"] = {
            "by_service": [
                {"service": r["service"], "model": r["model"],
                 "calls": r["calls"], "cost_usd": round(r["total_cost"], 4)}
                for r in all_time
            ],
            "total_cost_usd": round(sum(r["total_cost"] for r in all_time), 4),
        }

    return result


# ── Run All Audits ───────────────────────────────────────────

@router.get("/run-all-audits/stream")
async def stream_run_all_audits(
    days: int = Query(default=30, ge=7, le=90),
    token: str = Query(default=""),
    user: dict = Depends(require_admin),
):
    """SSE stream: runs every AI audit for the given window. Admin only."""
    import queue as _q, threading, asyncio as _asyncio, json as _json

    q: _q.Queue = _q.Queue()

    def _emit(step: str, pct: int, status: str, detail: str = ""):
        q.put({"step": step, "pct": pct, "status": status, "detail": detail})

    def _run():
        try:
            from services.run_all_audits_service import run_all_audits
            run_all_audits(days=days, progress_cb=_emit)
        except Exception as e:
            import traceback; traceback.print_exc()
            _emit(f"Fatal error: {e}", 0, "error", str(e)[:100])

    threading.Thread(target=_run, daemon=True).start()

    async def _gen():
        yield "retry: 3000\n\n"
        while True:
            try:
                payload = q.get(timeout=0.5)
                yield f"data: {_json.dumps(payload)}\n\n"
                if payload.get("status") == "done" or payload.get("pct", 0) >= 100:
                    break
            except Exception:
                yield ": heartbeat\n\n"
                await _asyncio.sleep(1)

    return StreamingResponse(
        _gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/run-all-audits")
async def trigger_run_all_audits(
    days: int = Query(default=30, ge=7, le=90),
    user: dict = Depends(require_admin),
):
    """Fire-and-forget: queue all audits in background."""
    import asyncio
    loop = asyncio.get_event_loop()
    from services.run_all_audits_service import run_all_audits
    loop.run_in_executor(None, lambda: run_all_audits(days=days))
    return {"queued": True, "message": f"All audits queued for last {days} days. Use /stream endpoint for live progress."}
