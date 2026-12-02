"""
System-wide authorization core (Phase 2 + Phase 3).

A single reusable authorization model for the backend:

    user -> role -> permission -> scope -> resource access -> allow/deny -> 403

Phase 3 extends the Phase 2 core with:

- A generic PermissionKey model: resource -> section -> subsection -> action.
  The engine operates on these four identifiers and has no module-specific
  branches (no `if module == "task_tracker"` anywhere).
- A persistence layer (hitl.db `permissions` table) for role-level AND
  user-level permission configuration, layered on top of the static default
  role matrix. Precedence is deterministic and fail-closed:
      1. admin role                  -> ALLOW (GLOBAL)
      2. user-specific row           -> its effect (allow/deny), wildcards OK
      3. role-level row              -> its effect (allow/deny), wildcards OK
      4. static default role matrix  -> ALLOW with its default scope
      5. otherwise                   -> DENY
  If no permission exists the decision is DENY; a missing permission is never
  treated as ALLOW.
- The ADMIN -> MANAGER -> DEPARTMENT -> EMPLOYEES hierarchy foundation.
  Manager scope is resolved from `departments.manager_id` (app.db), never from
  `role == "manager"` alone.
- Request-scoped Authorizer for N+1-free list/detail filtering.

DB-agnostic contract
--------------------
Principal (``user``): dict from ``auth.get_current_user`` (hitl.db users_data).
Active-status is validated upstream at ``get_current_user`` and NOT re-checked
here (identity is already trusted by then).

Resource context (``resource_ctx``): optional dict describing the target row.
Recognized keys:
    created_by     int | None  - owner user id
    assignee_ids   list[int]   - ids of assigned users
    department_id  int | None  - owning department id
Missing keys fail closed (scoped checks deny rather than assume).

Scope model
-----------
    global              - any resource (admin)
    department          - resource.department_id is one of the user's departments
                          (manager: departments.manager_id = user.id; otherwise
                          the user's users.department_id membership)
    owned               - resource.created_by == user.id
    assigned            - user.id in resource.assignee_ids
    owned_or_assigned   - owned OR assigned

Default grants in ROLE_GRANTS are initial policy defaults, overridable via the
permissions table (role or user level). Task Tracker and SOP permissions are
catalog scaffolding only - no TT/SOP business logic lives here, and workflow
validation (status transitions, blocked/stuck evidence, completion proofs,
approval workflow) belongs to the module owners.
"""
from typing import NamedTuple, Optional

from fastapi import Depends, HTTPException

from auth import get_current_user
from database import get_db, get_user_db

# ── Roles ─────────────────────────────────────────────────────────────────────
ADMIN = "admin"
MANAGER = "manager"
EMPLOYEE = "employee"
USER = "user"

VALID_ROLES = (ADMIN, MANAGER, EMPLOYEE, USER)

# ── Scopes ────────────────────────────────────────────────────────────────────
GLOBAL = "global"
DEPARTMENT = "department"
OWNED = "owned"
ASSIGNED = "assigned"
OWNED_OR_ASSIGNED = "owned_or_assigned"

VALID_SCOPES = (GLOBAL, DEPARTMENT, OWNED, ASSIGNED, OWNED_OR_ASSIGNED)


# ── Permission model ──────────────────────────────────────────────────────────
class PermissionKey(NamedTuple):
    """A structured permission identifier: resource -> section -> subsection -> action.

    Parsing rule (deterministic): first dotted part is the resource, the last
    part is the action, and any middle parts are section then subsection.
    """

    resource: str
    action: str
    section: Optional[str] = None
    subsection: Optional[str] = None

    def __str__(self) -> str:
        parts = [self.resource]
        if self.section:
            parts.append(self.section)
        if self.subsection:
            parts.append(self.subsection)
        parts.append(self.action)
        return ".".join(parts)

    @classmethod
    def parse(cls, name: str) -> "PermissionKey":
        parts = name.split(".")
        if len(parts) < 2 or not all(parts):
            raise ValueError(f"Invalid permission name: {name!r}")
        middle = parts[1:-1]
        return cls(
            resource=parts[0],
            action=parts[-1],
            section=middle[0] if len(middle) >= 1 else None,
            subsection=middle[1] if len(middle) >= 2 else None,
        )


def build_key(resource, action, section=None, subsection=None) -> PermissionKey:
    return PermissionKey(resource, action, section, subsection)


# ── Permission catalog (static defaults + extensible registration) ────────────
# Phase 2 base permissions
WORK_ORDER_VIEW = "work_order.view"
WORK_ORDER_CREATE = "work_order.create"
WORK_ORDER_UPDATE = "work_order.update"
WORK_ORDER_UPDATE_STATUS = "work_order.update_status"
WORK_ORDER_DELETE = "work_order.delete"
WORK_ORDER_ASSIGN = "work_order.assign"
WORK_ORDER_EXPORT = "work_order.export"
WORK_ORDER_MANAGE = "work_order.manage"
TASK_SHEET_CREATE = "pipeline.task_sheet.create"
TASK_VIEW = "task.view"
TASK_EDIT = "task.edit"
SOP_VIEW = "sop.view"
SOP_EDIT = "sop.edit"
TOOLS_USE = "tools.use"

# Phase 3 task / delegation / workflow-capability permissions (authorization
# capability only; the workflow transitions themselves belong to Task Tracker)
TASK_ASSIGN = "task.assign"
TASK_DELEGATE = "task.delegate"
TASK_REASSIGN = "task.reassign"
TASK_CHANGE_ESCALATION_OWNER = "task.change_escalation_owner"
TASK_COMPLETE = "task.complete"
TASK_BLOCK = "task.block"
TASK_APPROVE = "task.approve"
TASK_UPLOAD = "task.upload"
TASK_CHANGE_STATUS = "task.change_status"
TASK_CREATE = "task.create"
TASK_SUBMIT_APPROVAL = "task.submit_approval"
TASK_TEMPLATE_VIEW = "task.template.view"
TASK_TEMPLATE_CREATE = "task.template.create"
TASK_CHECKLIST_EDIT = "task.checklist.edit"
TASK_UNBLOCK = "task.unblock"
TASK_HISTORY_VIEW = "task.history.view"
TASK_OVERVIEW_VIEW = "task.overview.view"
TASK_CHECKLIST_VIEW = "task.checklist.view"
TASK_EVIDENCE_VIEW = "task.evidence.view"
TASK_ESCALATION_VIEW = "task.escalation.view"
TASK_MANAGER_NOTES_VIEW = "task.manager_notes.view"

# §1-named workflow capabilities (authorization only). These are the exact
# permission strings the Task Tracker workflow layer will query when it asks
# "does this user have permission to request this transition?" (Phase 6).
# task.change_status is retained for backward compatibility.
TASK_STATUS_CHANGE = "task.status.change"
TASK_METADATA_EDIT = "task.metadata.edit"
TASK_CHANGE_OWNER = "task.change_owner"

# Section / subsection scaffolding (generic engine; proves extensibility)
TASK_IMAGES_PRODUCT_IMAGES_DELETE = "task.images.product_images.delete"
TASK_IMAGES_PRODUCT_IMAGES_UPLOAD = "task.images.product_images.upload"
TASK_IMAGES_REFERENCE_IMAGES_DELETE = "task.images.reference_images.delete"
TASK_NOTES_EDIT = "task.notes.edit"
TASK_OVERVIEW_EDIT = "task.overview.edit"
TASK_VIDEOS_DELETE = "task.videos.delete"

# SOP versioning / approval capabilities (authorization only)
SOP_VERSION_EDIT = "sop.version.edit"
SOP_APPROVE = "sop.approve"

CATALOG = {
    WORK_ORDER_VIEW: "View a work order",
    WORK_ORDER_CREATE: "Create a work order",
    WORK_ORDER_UPDATE: "Fully edit a work order",
    WORK_ORDER_UPDATE_STATUS: "Update a work order's status",
    WORK_ORDER_DELETE: "Delete a work order",
    WORK_ORDER_ASSIGN: "Change work order assignment",
    WORK_ORDER_EXPORT: "Export work order data",
    WORK_ORDER_MANAGE: "Admin-level work order management",
    TASK_SHEET_CREATE: "Create a task in the task sheet",
    TASK_VIEW: "View a task (Task Tracker)",
    TASK_EDIT: "Edit a task (Task Tracker)",
    TASK_ASSIGN: "Assign a task to a user",
    TASK_DELEGATE: "Delegate a task to another user",
    TASK_REASSIGN: "Reassign a task",
    TASK_CHANGE_ESCALATION_OWNER: "Change a task's escalation owner",
    TASK_COMPLETE: "Request/perform task completion",
    TASK_BLOCK: "Block/stuck a task",
    TASK_APPROVE: "Approve a task",
    TASK_UPLOAD: "Upload evidence/assets to a task",
    TASK_SUBMIT_APPROVAL: "Submit a task for approval",
    TASK_CREATE: "Create a task (Task Tracker)",
    TASK_CHANGE_STATUS: "Change a task's status",
    TASK_STATUS_CHANGE: "Request/perform a task status change (alias of task.change_status)",
    TASK_UNBLOCK: "Unblock a task",
    TASK_TEMPLATE_VIEW: "View task templates",
    TASK_TEMPLATE_CREATE: "Create task templates",
    TASK_CHECKLIST_EDIT: "Edit task checklist",
    TASK_HISTORY_VIEW: "View task activity history",
    TASK_OVERVIEW_VIEW: "View a task overview",
    TASK_CHECKLIST_VIEW: "View task checklist",
    TASK_EVIDENCE_VIEW: "View task evidence",
    TASK_ESCALATION_VIEW: "View task escalations",
    TASK_MANAGER_NOTES_VIEW: "View task manager notes",
    TASK_METADATA_EDIT: "Edit controlled task metadata (market, pipeline, department, etc.)",
    TASK_CHANGE_OWNER: "Change a task's owner",
    TASK_IMAGES_PRODUCT_IMAGES_DELETE: "Delete a product image from a task",
    TASK_IMAGES_PRODUCT_IMAGES_UPLOAD: "Upload a product image to a task",
    TASK_IMAGES_REFERENCE_IMAGES_DELETE: "Delete a reference image from a task",
    TASK_NOTES_EDIT: "Edit a task's notes",
    TASK_OVERVIEW_EDIT: "Edit a task's overview",
    TASK_VIDEOS_DELETE: "Delete a video from a task",
    SOP_VIEW: "View a SOP",
    SOP_EDIT: "Edit a SOP",
    SOP_VERSION_EDIT: "Edit a SOP version",
    SOP_APPROVE: "Approve a SOP",
    TOOLS_USE: "Use shared tools",
}

# Default scope for each catalog permission (used when a DB row has no scope).
DEFAULT_SCOPE = {
    WORK_ORDER_VIEW: OWNED_OR_ASSIGNED,
    WORK_ORDER_CREATE: GLOBAL,
    WORK_ORDER_UPDATE: GLOBAL,
    WORK_ORDER_UPDATE_STATUS: OWNED_OR_ASSIGNED,
    WORK_ORDER_DELETE: OWNED_OR_ASSIGNED,
    WORK_ORDER_ASSIGN: GLOBAL,
    WORK_ORDER_EXPORT: GLOBAL,
    TASK_SHEET_CREATE: GLOBAL,
    WORK_ORDER_MANAGE: GLOBAL,
    TASK_VIEW: OWNED_OR_ASSIGNED,
    TASK_EDIT: OWNED_OR_ASSIGNED,
    TASK_ASSIGN: GLOBAL,
    TASK_DELEGATE: GLOBAL,
    TASK_REASSIGN: GLOBAL,
    TASK_CHANGE_ESCALATION_OWNER: GLOBAL,
    TASK_COMPLETE: GLOBAL,
    TASK_BLOCK: OWNED_OR_ASSIGNED,
    TASK_APPROVE: GLOBAL,
    TASK_UPLOAD: OWNED_OR_ASSIGNED,
    TASK_SUBMIT_APPROVAL: OWNED_OR_ASSIGNED,
    TASK_CREATE: DEPARTMENT,
    TASK_CHANGE_STATUS: OWNED_OR_ASSIGNED,
    TASK_UNBLOCK: OWNED_OR_ASSIGNED,
    TASK_STATUS_CHANGE: OWNED_OR_ASSIGNED,
    TASK_TEMPLATE_VIEW: OWNED_OR_ASSIGNED,
    TASK_TEMPLATE_CREATE: DEPARTMENT,
    TASK_CHECKLIST_EDIT: DEPARTMENT,
    TASK_HISTORY_VIEW: OWNED_OR_ASSIGNED,
    TASK_OVERVIEW_VIEW: OWNED_OR_ASSIGNED,
    TASK_CHECKLIST_VIEW: OWNED_OR_ASSIGNED,
    TASK_EVIDENCE_VIEW: OWNED_OR_ASSIGNED,
    TASK_ESCALATION_VIEW: DEPARTMENT,
    TASK_MANAGER_NOTES_VIEW: DEPARTMENT,
    TASK_METADATA_EDIT: DEPARTMENT,
    TASK_CHANGE_OWNER: DEPARTMENT,
    TASK_IMAGES_PRODUCT_IMAGES_DELETE: GLOBAL,
    TASK_IMAGES_PRODUCT_IMAGES_UPLOAD: OWNED_OR_ASSIGNED,
    TASK_IMAGES_REFERENCE_IMAGES_DELETE: GLOBAL,
    TASK_NOTES_EDIT: OWNED_OR_ASSIGNED,
    TASK_OVERVIEW_EDIT: OWNED_OR_ASSIGNED,
    TASK_VIDEOS_DELETE: GLOBAL,
    SOP_VIEW: OWNED_OR_ASSIGNED,
    SOP_EDIT: OWNED_OR_ASSIGNED,
    SOP_VERSION_EDIT: GLOBAL,
    SOP_APPROVE: GLOBAL,
    TOOLS_USE: GLOBAL,
}

# Role -> permission -> default scope matrix (static default policy).
# Admin is not listed: authorize() grants admins every catalog permission with
# GLOBAL scope. Employees intentionally do NOT receive assign/delegate/reassign/
# escalation-owner/complete/approve by default (delegation is an explicit,
# admin-configured capability).
ROLE_GRANTS = {
    MANAGER: {
        WORK_ORDER_VIEW: DEPARTMENT,
        WORK_ORDER_UPDATE_STATUS: DEPARTMENT,
        WORK_ORDER_DELETE: DEPARTMENT,
        TASK_VIEW: DEPARTMENT,
        TASK_SHEET_CREATE: DEPARTMENT,
        TASK_EDIT: DEPARTMENT,
        TASK_ASSIGN: DEPARTMENT,
        TASK_DELEGATE: DEPARTMENT,
        TASK_REASSIGN: DEPARTMENT,
        TASK_CHANGE_ESCALATION_OWNER: DEPARTMENT,
        TASK_COMPLETE: DEPARTMENT,
        TASK_BLOCK: DEPARTMENT,
        TASK_UNBLOCK: DEPARTMENT,
        TASK_APPROVE: DEPARTMENT,
        TASK_SUBMIT_APPROVAL: DEPARTMENT,
        TASK_UPLOAD: DEPARTMENT,
        TASK_CREATE: DEPARTMENT,
        TASK_TEMPLATE_VIEW: DEPARTMENT,
        TASK_TEMPLATE_CREATE: DEPARTMENT,
        TASK_CHECKLIST_EDIT: DEPARTMENT,
        TASK_HISTORY_VIEW: DEPARTMENT,
        TASK_OVERVIEW_VIEW: DEPARTMENT,
        TASK_CHECKLIST_VIEW: DEPARTMENT,
        TASK_EVIDENCE_VIEW: DEPARTMENT,
        TASK_ESCALATION_VIEW: DEPARTMENT,
        TASK_MANAGER_NOTES_VIEW: DEPARTMENT,
        TASK_CHANGE_STATUS: DEPARTMENT,
        TASK_STATUS_CHANGE: DEPARTMENT,
        TASK_METADATA_EDIT: DEPARTMENT,
        TASK_CHANGE_OWNER: DEPARTMENT,
        TASK_IMAGES_PRODUCT_IMAGES_DELETE: DEPARTMENT,
        TASK_IMAGES_PRODUCT_IMAGES_UPLOAD: DEPARTMENT,
        TASK_IMAGES_REFERENCE_IMAGES_DELETE: DEPARTMENT,
        TASK_NOTES_EDIT: DEPARTMENT,
        TASK_OVERVIEW_EDIT: DEPARTMENT,
        TASK_VIDEOS_DELETE: DEPARTMENT,
        SOP_VIEW: DEPARTMENT,
        SOP_EDIT: DEPARTMENT,
        SOP_VERSION_EDIT: DEPARTMENT,
        SOP_APPROVE: DEPARTMENT,
        TOOLS_USE: GLOBAL,
    },
    EMPLOYEE: {
        WORK_ORDER_VIEW: OWNED_OR_ASSIGNED,
        WORK_ORDER_UPDATE_STATUS: OWNED_OR_ASSIGNED,
        WORK_ORDER_DELETE: OWNED_OR_ASSIGNED,
        TASK_VIEW: OWNED_OR_ASSIGNED,
        TASK_EDIT: OWNED_OR_ASSIGNED,
        TASK_SUBMIT_APPROVAL: OWNED_OR_ASSIGNED,
        TASK_CHECKLIST_EDIT: OWNED_OR_ASSIGNED,
        TASK_OVERVIEW_VIEW: OWNED_OR_ASSIGNED,
        TASK_CHECKLIST_VIEW: OWNED_OR_ASSIGNED,
        TASK_EVIDENCE_VIEW: OWNED_OR_ASSIGNED,
        TASK_ESCALATION_VIEW: OWNED_OR_ASSIGNED,
        TASK_HISTORY_VIEW: OWNED_OR_ASSIGNED,
        TASK_BLOCK: OWNED_OR_ASSIGNED,
        TASK_UPLOAD: OWNED_OR_ASSIGNED,
        TASK_CHANGE_STATUS: OWNED_OR_ASSIGNED,
        TASK_STATUS_CHANGE: OWNED_OR_ASSIGNED,
        TASK_TEMPLATE_VIEW: OWNED_OR_ASSIGNED,
        TASK_IMAGES_PRODUCT_IMAGES_UPLOAD: OWNED_OR_ASSIGNED,
        TASK_NOTES_EDIT: OWNED_OR_ASSIGNED,
        TASK_OVERVIEW_EDIT: OWNED_OR_ASSIGNED,
        SOP_VIEW: OWNED_OR_ASSIGNED,
        SOP_EDIT: OWNED_OR_ASSIGNED,
        TOOLS_USE: GLOBAL,
    },
    USER: {
        WORK_ORDER_VIEW: OWNED_OR_ASSIGNED,
        TASK_VIEW: OWNED_OR_ASSIGNED,
        SOP_VIEW: OWNED_OR_ASSIGNED,
        TOOLS_USE: GLOBAL,
    },
}


def register_permission(resource, action, *, section=None, subsection=None,
                        scope=GLOBAL, default_roles=(), description=None):
    """Register a permission for a resource/action (optionally section-scoped).

    Future modules call this at import time to register modules, sections,
    subsections and actions WITHOUT modifying the engine. Grants become part
    of the static default matrix only for the roles in ``default_roles``.
    """
    if scope not in VALID_SCOPES:
        raise ValueError(f"Unknown scope: {scope!r}")
    for role in default_roles:
        if role not in VALID_ROLES:
            raise ValueError(f"Unknown role: {role!r}")
    key = PermissionKey(resource, action, section, subsection)
    name = str(key)
    CATALOG.setdefault(name, description or f"{resource}.{action} permission")
    DEFAULT_SCOPE.setdefault(name, scope)
    for role in default_roles:
        ROLE_GRANTS.setdefault(role, {}).setdefault(name, scope)
    return name


def register_module(resource, *, actions=(), sections=(), subsections=(),
                    default_scope=GLOBAL, default_roles=(), description=None):
    """Convenience registration for a whole module.

    Registers the given actions at resource level and view/edit at each
    section/subsection level. Future modules may call this once at import.
    """
    for action in actions:
        register_permission(resource, action, scope=default_scope,
                            default_roles=default_roles, description=description)
    for section in sections:
        for action in ("view", "edit"):
            register_permission(resource, action, section=section,
                                scope=default_scope, default_roles=default_roles,
                                description=description)
    for section, subsection in subsections:
        for action in ("view", "edit"):
            register_permission(resource, action, section=section,
                                subsection=subsection, scope=default_scope,
                                default_roles=default_roles, description=description)


def permissions_for_role(role: str) -> dict:
    """Granted {permission: scope} map for a role (admin not enumerated)."""
    if role == ADMIN:
        return {permission: GLOBAL for permission in CATALOG}
    return dict(ROLE_GRANTS.get(role, {}))


def validate_config() -> None:
    """Assert the catalog, roles and grants are internally consistent."""
    for role, grants in ROLE_GRANTS.items():
        assert role in VALID_ROLES, f"unknown role {role!r} in ROLE_GRANTS"
        for permission, scope in grants.items():
            assert permission in CATALOG, (
                f"unknown permission {permission!r} granted to {role!r}"
            )
            assert scope in VALID_SCOPES, (
                f"unknown scope {scope!r} for {role!r}/{permission!r}"
            )
    for permission in DEFAULT_SCOPE:
        assert permission in CATALOG, (
            f"unknown permission {permission!r} in DEFAULT_SCOPE"
        )


# ── Decision ──────────────────────────────────────────────────────────────────
class Decision(NamedTuple):
    allowed: bool
    reason: str


# ── Scope predicates (pure) ───────────────────────────────────────────────────
def _scope_owned(user: dict, resource: dict) -> bool:
    return resource.get("created_by") == user.get("id")


def _scope_assigned(user: dict, resource: dict) -> bool:
    return user.get("id") in (resource.get("assignee_ids") or [])


def _scope_department(user: dict, resource: dict, departments=None) -> bool:
    resource_dept = resource.get("department_id")
    if resource_dept is None:
        return False
    if departments is None:
        departments = [user.get("department_id")]
    return resource_dept in [d for d in departments if d is not None]


def scope_allowed(scope: str, user: dict, resource: dict,
                  departments=None) -> bool:
    """Evaluate a scope predicate for a resource. Unknown scopes deny."""
    if scope == GLOBAL:
        return True
    if scope == DEPARTMENT:
        return _scope_department(user, resource, departments)
    if scope == OWNED:
        return _scope_owned(user, resource)
    if scope == ASSIGNED:
        return _scope_assigned(user, resource)
    if scope == OWNED_OR_ASSIGNED:
        return _scope_owned(user, resource) or _scope_assigned(user, resource)
    return False


# ── Hierarchy: manager -> department resolution ───────────────────────────────
def resolve_departments(user: dict) -> list:
    """Department ids the user has DEPARTMENT scope over.

    Managers -> departments they explicitly manage (departments.manager_id) in
    app.db. Everyone else -> their membership department (users.department_id).
    A manager without an explicit department manages nothing.
    """
    if user.get("role") == MANAGER:
        with get_db() as conn:
            rows = conn.execute(
                "SELECT id FROM departments WHERE manager_id = ?", (user["id"],)
            ).fetchall()
        return [row["id"] for row in rows]
    department_id = user.get("department_id")
    return [department_id] if department_id is not None else []


def managed_department_ids(manager_id) -> list:
    """Departments led by a given manager id (app.db)."""
    with get_db() as conn:
        rows = conn.execute(
            "SELECT id FROM departments WHERE manager_id = ?", (manager_id,)
        ).fetchall()
    return [row["id"] for row in rows]


def manager_of_department(department_id) -> Optional[int]:
    """Manager user id leading a department, or None."""
    with get_db() as conn:
        row = conn.execute(
            "SELECT manager_id FROM departments WHERE id = ?", (department_id,)
        ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Department not found")
    return row["manager_id"]


def set_department_manager(department_id, manager_id, *, actor=None) -> dict:
    """Assign a manager to a department.

    Enforces: the target user must exist and have role 'manager'; one manager
    leads at most one department (existing assignments are moved); the manager's
    membership department_id is kept consistent. Clearing the assignment
    (manager_id=None) only clears the department link.
    """
    if manager_id is not None:
        with get_user_db() as conn:
            manager = conn.execute(
                "SELECT id, name, email, role FROM users_data WHERE id = ?",
                (manager_id,),
            ).fetchone()
        if not manager:
            raise HTTPException(status_code=404, detail="Manager user not found")
        if manager["role"] != MANAGER:
            raise HTTPException(status_code=400, detail="User is not a manager")

    with get_db() as conn:
        exists = conn.execute(
            "SELECT id FROM departments WHERE id = ?", (department_id,)
        ).fetchone()
        if not exists:
            raise HTTPException(status_code=404, detail="Department not found")
        old = conn.execute(
            "SELECT manager_id FROM departments WHERE id = ?", (department_id,)
        ).fetchone()["manager_id"]
        if manager_id is not None:
            conn.execute(
                "UPDATE departments SET manager_id = NULL WHERE manager_id = ?",
                (manager_id,),
            )
        conn.execute(
            "UPDATE departments SET manager_id = ? WHERE id = ?",
            (manager_id, department_id),
        )

    if manager_id is not None:
        with get_user_db() as conn:
            conn.execute(
                "UPDATE users_data SET department_id = ? WHERE id = ?",
                (department_id, manager_id),
            )

    from audit import record_audit
    record_audit(
        user=actor, action="manager.assign", resource_type="department",
        resource_id=str(department_id), old_value=old, new_value=manager_id,
        reason="Department manager assignment changed",
    )
    return {"department_id": department_id, "manager_id": manager_id}


def clear_manager_references(manager_id, *, actor=None) -> int:
    """Clear every `departments.manager_id` link pointing at a user.

    Called when a manager is demoted, deactivated or deleted so no stale
    reference remains (a stale link would make `manager_of_department` /
    `get_department_manager` return a non-manager or inactive user, and a later
    re-promotion would silently restore department scope). Returns the number of
    departments cleared.
    """
    with get_db() as conn:
        rows = conn.execute(
            "SELECT id FROM departments WHERE manager_id = ?", (manager_id,)
        ).fetchall()
        dept_ids = [row["id"] for row in rows]
    if dept_ids and actor is not None:
        from audit import record_audit, ACTION_MANAGER_CLEAR
        record_audit(
            user=actor, action=ACTION_MANAGER_CLEAR, resource_type="department",
            new_value={"manager_id": manager_id, "departments": dept_ids},
            reason="Manager reference cleared (role change/deactivation)",
        )
    with get_db() as conn:
        conn.execute(
            "UPDATE departments SET manager_id = NULL WHERE manager_id = ?",
            (manager_id,),
        )
    return len(dept_ids)


# ── DB-backed permission rows ─────────────────────────────────────────────────
def load_permission_rows(user: dict) -> list:
    """One indexed query for all permission rows relevant to a principal."""
    role = user.get("role")
    user_id = user.get("id")
    with get_user_db() as conn:
        rows = conn.execute(
            "SELECT principal_type, principal_id, resource, section, subsection, "
            "action, effect, scope FROM permissions "
            "WHERE (principal_type = 'role' AND principal_id = ?) "
            "   OR (principal_type = 'user' AND principal_id = ?)",
            (role, str(user_id) if user_id is not None else None),
        ).fetchall()
    return [dict(row) for row in rows]


def _matches(rule: dict, key: PermissionKey) -> bool:
    """Match a stored row against a request key.

    A stored NULL matches only a NULL request component; '*' matches anything;
    an exact value matches itself.
    """

    def cmp(stored, requested):
        if stored is None:
            return requested is None
        if stored == "*":
            return True
        return stored == requested

    return (
        cmp(rule.get("resource"), key.resource)
        and cmp(rule.get("action"), key.action)
        and cmp(rule.get("section"), key.section)
        and cmp(rule.get("subsection"), key.subsection)
    )


def _specificity(rule: dict) -> int:
    """Number of concrete (non-wildcard, non-NULL) components."""
    score = 0
    for column in ("resource", "section", "subsection", "action"):
        value = rule.get(column)
        if value and value != "*":
            score += 1
    return score


def _best_rule(candidates) -> Optional[dict]:
    """Most specific matching rule; ties resolve to DENY (fail closed)."""
    if not candidates:
        return None
    candidates = list(candidates)
    candidates.sort(
        key=lambda r: (_specificity(r), 0 if r["effect"] == "allow" else 1)
    )
    return candidates[-1]


def resolve_rule(user: dict, key: PermissionKey, rows: list) -> Optional[dict]:
    """Deterministic precedence: admin > user row > role row > static grant.

    Returns a rule dict {effect, scope, source} or None (which means DENY).
    """
    role = user.get("role")
    if role == ADMIN and str(key) in CATALOG:
        return {"effect": "allow", "scope": GLOBAL, "source": "admin"}

    user_candidates = [
        r for r in rows
        if r["principal_type"] == "user"
        and str(r["principal_id"]) == str(user.get("id"))
    ]
    best_user = _best_rule([r for r in user_candidates if _matches(r, key)])
    if best_user is not None:
        best_user = dict(best_user)
        best_user.setdefault("source", "user")
        return best_user

    role_candidates = [
        r for r in rows
        if r["principal_type"] == "role" and r["principal_id"] == role
    ]
    best_role = _best_rule([r for r in role_candidates if _matches(r, key)])
    if best_role is not None:
        best_role = dict(best_role)
        best_role.setdefault("source", "role")
        return best_role

    static_scope = ROLE_GRANTS.get(role, {}).get(str(key))
    if static_scope is not None:
        return {"effect": "allow", "scope": static_scope, "source": "default"}
    return None


def authorize_key(user: dict, key: PermissionKey,
                  resource_ctx: Optional[dict] = None, *,
                  rows: Optional[list] = None,
                  departments: Optional[list] = None) -> Decision:
    """Pure decision engine: resolve the permission rule and apply its scope.

    When ``rows`` is None the rows are loaded from hitl.db (one query); pass
    pre-fetched rows for filtering loops to avoid N+1 permission queries.
    """
    if rows is None:
        rows = load_permission_rows(user)
    rule = resolve_rule(user, key, rows)
    if rule is None:
        return Decision(False, f"No permission granted for '{key}'")
    if rule.get("effect") == "deny":
        return Decision(False, f"Permission '{key}' explicitly denied")
    if resource_ctx is None:
        return Decision(True, f"Granted '{key}' ({rule.get('source')})")
    scope = rule.get("scope") or DEFAULT_SCOPE.get(str(key)) or GLOBAL
    if scope == GLOBAL:
        return Decision(True, f"Granted '{key}' globally ({rule.get('source')})")
    if departments is None and scope == DEPARTMENT and user.get("role") == MANAGER:
        departments = resolve_departments(user)
    if scope_allowed(scope, user, resource_ctx, departments=departments):
        return Decision(
            True, f"Granted '{key}' within scope '{scope}' ({rule.get('source')})"
        )
    return Decision(
        False, f"Denied '{key}' by scope '{scope}' ({rule.get('source')})"
    )


def _resolve_key(permission, resource, action, section, subsection):
    """Build a PermissionKey from the flat-string form or structured kwargs."""
    if permission is not None:
        key = PermissionKey.parse(permission)
        if resource is not None or action is not None or section is not None or subsection is not None:
            key = PermissionKey(
                resource=resource or key.resource,
                action=action or key.action,
                section=section if section is not None else key.section,
                subsection=subsection if subsection is not None else key.subsection,
            )
        return key
    if resource is None or action is None:
        raise ValueError("authorize() requires permission or resource+action")
    return PermissionKey(resource, action, section, subsection)


def authorize(user: dict, permission: Optional[str] = None, resource=None, *,
              action: Optional[str] = None, section: Optional[str] = None,
              subsection: Optional[str] = None, resource_ctx: Optional[dict] = None,
              rows: Optional[list] = None,
              departments: Optional[list] = None) -> Decision:
    """Allow/deny decision for a permission.

    Backward compatible with Phase 2: ``authorize(user, "work_order.delete",
    {"created_by": ...})`` (a dict passed positionally is treated as the
    resource context). Structured form:
    ``authorize(user, action="edit", resource="task", section="images",
    subsection="product_images", resource_ctx={...})``.
    """
    if isinstance(resource, dict):
        resource_ctx = resource
        resource = None
    try:
        key = _resolve_key(permission, resource, action, section, subsection)
    except ValueError:
        # Malformed/unknown permission strings fail closed (DENY, 403) instead
        # of raising a 500. A missing resource/action in the structured form is
        # a programming error but still denies rather than crashes (Phase 5).
        return Decision(False, "Invalid permission specification")
    return authorize_key(user, key, resource_ctx, rows=rows, departments=departments)


def is_allowed(user: dict, permission: Optional[str] = None, resource=None, *,
               action: Optional[str] = None, section: Optional[str] = None,
               subsection: Optional[str] = None, resource_ctx: Optional[dict] = None,
               rows: Optional[list] = None,
               departments: Optional[list] = None) -> bool:
    """Convenience boolean wrapper around authorize()."""
    return authorize(
        user, permission, resource, action=action, section=section,
        subsection=subsection, resource_ctx=resource_ctx, rows=rows,
        departments=departments,
    ).allowed


def enforce_access(user: dict, permission: Optional[str] = None, resource=None, *,
                   action: Optional[str] = None, section: Optional[str] = None,
                   subsection: Optional[str] = None,
                   resource_ctx: Optional[dict] = None, rows: Optional[list] = None,
                   departments: Optional[list] = None) -> None:
    """Raise 403 when access is denied; return None when allowed."""
    decision = authorize(
        user, permission, resource, action=action, section=section,
        subsection=subsection, resource_ctx=resource_ctx, rows=rows,
        departments=departments,
    )
    if not decision.allowed:
        raise HTTPException(status_code=403, detail=decision.reason)


def require_permission(permission: str):
    """FastAPI dependency enforcing a permission (no resource check).

    Use for non-resource actions. For resource-scoped actions pair with
    enforce_access() after the row is fetched, or use get_authorizer().
    """

    def dependency(user: dict = Depends(get_current_user)) -> dict:
        decision = authorize(user, permission)
        if not decision.allowed:
            raise HTTPException(status_code=403, detail=decision.reason)
        return user

    return dependency


def get_authorizer(user: dict = Depends(get_current_user)) -> "Authorizer":
    """FastAPI dependency providing a request-scoped Authorizer."""
    return Authorizer(user)


# ── Permission configuration (admin) ──────────────────────────────────────────
def set_permission(*, principal_type, principal_id, resource, action, effect="allow",
                   section=None, subsection=None, scope=None, created_by=None,
                   description=None) -> dict:
    """Create or update a role/user-level permission row (admin API).

    ``principal_type`` is 'role' or 'user'. Wildcard values ('*') are allowed
    for resource/section/subsection/action to configure broad rules.
    """
    if principal_type not in ("role", "user"):
        raise HTTPException(status_code=400, detail="principal_type must be 'role' or 'user'")
    if effect not in ("allow", "deny"):
        raise HTTPException(status_code=400, detail="effect must be 'allow' or 'deny'")
    if scope is not None and scope not in VALID_SCOPES:
        raise HTTPException(status_code=400, detail=f"Unknown scope: {scope}")
    if not resource or not action:
        raise HTTPException(status_code=400, detail="resource and action are required")

    # Fail-closed audit barrier: record the change BEFORE mutating so a failed
    # audit write aborts the operation (no silent swallow, no un-audited change).
    from audit import record_audit
    record_audit(
        user=created_by, action="permission.set", resource_type="permission",
        resource_id=None,
        new_value={
            "principal_type": principal_type, "principal_id": str(principal_id),
            "resource": resource, "section": section, "subsection": subsection,
            "action": action, "effect": effect, "scope": scope,
        },
        reason="Permission configured by admin",
    )
    with get_user_db() as conn:
        conn.execute(
            "INSERT INTO permissions "
            "(principal_type, principal_id, resource, section, subsection, action, "
            "effect, scope, created_by, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now')) "
            "ON CONFLICT(principal_type, principal_id, resource, section, "
            "subsection, action) DO UPDATE SET effect=excluded.effect, "
            "scope=excluded.scope",
            (principal_type, str(principal_id), resource, section, subsection,
             action, effect, scope, created_by.get("id") if created_by else None),
        )
        row = conn.execute(
            "SELECT id, principal_type, principal_id, resource, section, "
            "subsection, action, effect, scope FROM permissions WHERE "
            "principal_type = ? AND principal_id = ? AND resource = ? AND "
            "COALESCE(section, '') = COALESCE(?, '') AND "
            "COALESCE(subsection, '') = COALESCE(?, '') AND action = ?",
            (principal_type, str(principal_id), resource, section, subsection, action),
        ).fetchone()
        permission_id = row["id"]

    return dict(row)


def delete_permission(permission_id: int, *, actor=None) -> None:
    """Remove a permission row (admin API)."""
    from audit import record_audit
    with get_user_db() as conn:
        row = conn.execute(
            "SELECT * FROM permissions WHERE id = ?", (permission_id,)
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Permission not found")
    record_audit(
        user=actor, action="permission.delete", resource_type="permission",
        resource_id=str(permission_id),
        new_value={
            "principal_type": row["principal_type"],
            "principal_id": row["principal_id"], "resource": row["resource"],
            "section": row["section"], "subsection": row["subsection"],
            "action": row["action"], "effect": row["effect"], "scope": row["scope"],
        },
        reason="Permission removed by admin",
    )
    with get_user_db() as conn:
        conn.execute("DELETE FROM permissions WHERE id = ?", (permission_id,))


def list_permissions(principal_type=None, principal_id=None) -> list:
    """All permission rows, optionally filtered (admin API)."""
    sql = ("SELECT id, principal_type, principal_id, resource, section, subsection, "
           "action, effect, scope, created_by, created_at FROM permissions WHERE 1=1")
    params = []
    if principal_type:
        sql += " AND principal_type = ?"
        params.append(principal_type)
    if principal_id is not None:
        sql += " AND principal_id = ?"
        params.append(str(principal_id))
    sql += " ORDER BY principal_type, principal_id, resource, section, subsection, action"
    with get_user_db() as conn:
        rows = conn.execute(sql, params).fetchall()
    return [dict(row) for row in rows]


def effective_permissions(user: dict, rows: Optional[list] = None) -> list:
    """Flattened effective permissions for a user (frontend convenience).

    The backend remains authoritative: this is derived from the same decision
    engine used for enforcement and is never trusted for security decisions.
    """
    if rows is None:
        rows = load_permission_rows(user)
    out = []
    for name in sorted(CATALOG):
        key = PermissionKey.parse(name)
        rule = resolve_rule(user, key, rows)
        if rule is None or rule.get("effect") != "allow":
            continue
        scope = rule.get("scope") or DEFAULT_SCOPE.get(name) or GLOBAL
        out.append({
            "permission": name,
            "resource": key.resource,
            "section": key.section,
            "subsection": key.subsection,
            "action": key.action,
            "scope": scope,
            "source": rule.get("source", "default"),
        })
    return out


# ── Request-scoped authorizer for filtering (no N+1) ──────────────────────────
class Authorizer:
    """Caches permission rows + department resolution once per request.

    Used by list/detail endpoints to filter data server-side without repeating
    permission queries per row.
    """

    def __init__(self, user: dict):
        self.user = user
        self._rows = load_permission_rows(user)
        self._departments = None

    def _managed(self) -> list:
        if self._departments is None:
            self._departments = resolve_departments(self.user)
        return self._departments

    def decision(self, key: PermissionKey, resource_ctx=None) -> Decision:
        departments = None
        if (
            resource_ctx is not None
            and self.user.get("role") == MANAGER
            and self._rule_scope(key) == DEPARTMENT
        ):
            departments = self._managed()
        return authorize_key(self.user, key, resource_ctx, rows=self._rows,
                             departments=departments)

    def _rule_scope(self, key: PermissionKey) -> Optional[str]:
        rule = resolve_rule(self.user, key, self._rows)
        if rule is None or rule.get("effect") != "allow":
            return None
        return rule.get("scope") or DEFAULT_SCOPE.get(str(key)) or GLOBAL

    def check(self, permission=None, *, resource=None, action=None, section=None,
              subsection=None, resource_ctx=None) -> Decision:
        try:
            key = _resolve_key(permission, resource, action, section, subsection)
        except ValueError:
            # Malformed permission strings fail closed (Phase 5).
            return Decision(False, "Invalid permission specification")
        return self.decision(key, resource_ctx)

    def is_allowed(self, permission=None, *, resource=None, action=None,
                   section=None, subsection=None, resource_ctx=None) -> bool:
        return self.check(permission, resource=resource, action=action,
                          section=section, subsection=subsection,
                          resource_ctx=resource_ctx).allowed

    def check_section_grant(self, permission: str, *, granted: bool,
                            resource_ctx=None, default_scope=OWNED_OR_ASSIGNED,
                            include_managed_departments: bool = False) -> Decision:
        """Apply an explicit Settings grant without overriding configured policy.

        Module adapters supply the section grant and its conservative default
        scope. Persisted user/role rules remain authoritative, including DENY
        and scopes narrower than the module's default. Static role defaults do
        not silently prevent an administrator's explicit Settings grant.
        """
        try:
            key = PermissionKey.parse(permission)
        except ValueError:
            return Decision(False, "Invalid permission specification")
        if str(key) not in CATALOG:
            return Decision(False, "Unknown permission")
        if self.user.get("role") == ADMIN:
            return self.check(permission, resource_ctx=resource_ctx)
        if not granted:
            return Decision(False, "Section access is not granted")
        rule = resolve_rule(self.user, key, self._rows)
        if rule is not None and rule.get("source") != "default":
            return self.check(permission, resource_ctx=resource_ctx)
        if resource_ctx is None:
            return Decision(True, "Granted by section access")
        if scope_allowed(default_scope, self.user, resource_ctx):
            return Decision(True, "Granted by section access within personal scope")
        if (include_managed_departments and self.user.get("role") == MANAGER
                and scope_allowed(DEPARTMENT, self.user, resource_ctx, departments=self._managed())):
            return Decision(True, "Granted by section access within managed department")
        return Decision(False, "Denied by section resource scope")

    def enforce(self, permission=None, *, resource=None, action=None, section=None,
                subsection=None, resource_ctx=None) -> None:
        decision = self.check(permission, resource=resource, action=action,
                              section=section, subsection=subsection,
                              resource_ctx=resource_ctx)
        if not decision.allowed:
            raise HTTPException(status_code=403, detail=decision.reason)

    def visible_sections(self, resource: str, sections, *,
                         action: str = "view", resource_ctx=None) -> list:
        """Sections of a resource the user may perform ``action`` on."""
        return [
            s for s in sections
            if self.is_allowed(resource=resource, section=s, action=action,
                               resource_ctx=resource_ctx)
        ]

    def filter_rows(self, permission, rows, row_to_ctx) -> list:
        """Server-side row filtering.

        ``row_to_ctx(row)`` maps a DB row to a resource_ctx dict. Rows whose
        scope denies the user are removed before the response is built.
        """
        key = _resolve_key(permission, None, None, None, None)
        return [row for row in rows if self.decision(key, row_to_ctx(row)).allowed]

    def effective(self) -> list:
        return effective_permissions(self.user, self._rows)
