"""
Authorization administration router (Phase 3).

Exposes the centralized authorization system to admins: catalog inspection,
manager -> department assignment, role/user-level permission configuration, and
audit history. Modules (Work Orders, Task Tracker, SOP, Tools) consume the core
via backend/authz.py; they do NOT implement their own authorization.
"""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query

from auth import get_current_user, require_admin
import authz
from audit import query_audit, ACTION_AUDIT_QUERY

router = APIRouter(prefix="/api/authorization", tags=["authorization"])


@router.get("/catalog")
async def get_catalog(admin: dict = Depends(require_admin)):
    """Registered modules/resources, actions, scopes and the default matrix."""
    return {
        "roles": list(authz.VALID_ROLES),
        "scopes": list(authz.VALID_SCOPES),
        "permissions": authz.CATALOG,
        "default_grants": authz.ROLE_GRANTS,
    }


@router.get("/me")
async def get_my_permissions(user: dict = Depends(get_current_user)):
    """Effective permissions for the caller.

    Frontend convenience only - backend enforcement is authoritative.
    """
    authorizer = authz.Authorizer(user)
    return {
        "id": user["id"],
        "role": user["role"],
        "department_id": user.get("department_id"),
        "permissions": authorizer.effective(),
    }


@router.get("/departments/{department_id}/manager")
def get_department_manager(department_id: int, admin: dict = Depends(require_admin)):
    manager_id = authz.manager_of_department(department_id)
    manager = None
    if manager_id is not None:
        from database import get_user_db
        with get_user_db() as conn:
            row = conn.execute(
                "SELECT id, name, email, role FROM users_data WHERE id = ?",
                (manager_id,),
            ).fetchone()
        manager = dict(row) if row else None
    return {"department_id": department_id, "manager": manager}


@router.put("/departments/{department_id}/manager")
async def set_department_manager_route(department_id: int, body: dict,
                                       admin: dict = Depends(require_admin)):
    manager_id = body.get("manager_id")
    if manager_id is not None:
        try:
            manager_id = int(manager_id)
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="manager_id must be an integer or null")
    result = authz.set_department_manager(department_id, manager_id, actor=admin)
    return result


@router.get("/permissions")
async def list_permissions_route(principal_type: Optional[str] = Query(None),
                                 principal_id: Optional[str] = Query(None),
                                 admin: dict = Depends(require_admin)):
    return authz.list_permissions(principal_type=principal_type, principal_id=principal_id)


@router.put("/permissions")
async def set_permission_route(body: dict, admin: dict = Depends(require_admin)):
    result = authz.set_permission(
        principal_type=body.get("principal_type"),
        principal_id=body.get("principal_id"),
        resource=body.get("resource"),
        action=body.get("action"),
        effect=body.get("effect", "allow"),
        section=body.get("section"),
        subsection=body.get("subsection"),
        scope=body.get("scope"),
        created_by=admin,
    )
    return result


@router.delete("/permissions/{permission_id}")
async def delete_permission_route(permission_id: int, admin: dict = Depends(require_admin)):
    authz.delete_permission(permission_id, actor=admin)
    return {"status": "deleted"}


@router.get("/audit")
async def get_audit(limit: int = Query(200, ge=1, le=1000),
                    action: Optional[str] = Query(None),
                    resource_type: Optional[str] = Query(None),
                    resource_id: Optional[str] = Query(None),
                    target_user_id: Optional[int] = Query(None),
                    admin: dict = Depends(require_admin)):
    rows = query_audit(user=admin, limit=limit, action=action,
                       resource_type=resource_type, resource_id=resource_id,
                       target_user_id=target_user_id)
    from audit import record_audit
    record_audit(user=admin, action=ACTION_AUDIT_QUERY, resource_type="audit",
                 reason="Admin queried audit history")
    return rows