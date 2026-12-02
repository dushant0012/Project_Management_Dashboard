"""
Centralized audit service (Phase 3).

One audit mechanism for every module/resource type. Servers derive identity,
role and timestamp - clients can never submit user_id/role/timestamp as
authoritative audit data. The audit_logs table lives in app.db and is write-only
for normal users (no endpoint exposes audit mutation to non-admins).

Failure policy (documented, fail-closed by default):
- required=True (default): a failed audit write raises AuditLogError so the
  protected operation aborts/rolls back. Callers that run inside a get_db()
  context and pass `conn=` get atomic rollback of both the operation and the
  audit row. Callers that open their own connection (e.g. hitl.db permission
  writes) use the audit-before-mutate barrier in authz.set_permission().
- required=False: best-effort telemetry; failures print a traceback and the
  operation continues. Never silently swallowed either way.
"""
import json
from datetime import datetime

from database import get_db

# Action constants for the catalog of auditable events. These are plain strings
# so a future module can emit "future_module_resource" events without redesign.
ACTION_LOGIN = "auth.login"
ACTION_LOGOUT = "auth.logout"
ACTION_MANAGER_ASSIGN = "manager.assign"
ACTION_MANAGER_CLEAR = "manager.clear"
ACTION_PERMISSION_SET = "permission.set"
ACTION_PERMISSION_DELETE = "permission.delete"
ACTION_PERMISSION_OVERRIDE = "permission.override"
ACTION_AUDIT_QUERY = "audit.query"

# §8 user/department/visibility administration (Phase 5): every restricted
# configuration change must leave an audit trail.
ACTION_USER_CREATE = "user.create"
ACTION_USER_UPDATE = "user.update"
ACTION_USER_DELETE = "user.delete"
ACTION_USER_ROLE_UPDATE = "user.role_update"
ACTION_USER_PASSWORD_RESET = "user.password_reset"
ACTION_DEPARTMENT_CREATE = "department.create"
ACTION_DEPARTMENT_UPDATE = "department.update"
ACTION_DEPARTMENT_DELETE = "department.delete"
ACTION_VISIBILITY_UPDATE = "visibility.update"


class AuditLogError(Exception):
    """Raised when a required audit write fails (fail-closed policy)."""


def _serialize(value):
    if value is None or isinstance(value, str):
        return value
    try:
        return json.dumps(value, default=str)
    except Exception:
        return str(value)


def record_audit(*, user, action, resource_type, resource_id=None,
                 old_value=None, new_value=None, reason=None, request=None,
                 conn=None, required=True, ip_address=None) -> str:
    """Write one audit record.

    user: principal dict from get_current_user (id/role server-derived).
    request: optional Starlette Request; only request.client.host is read.
    ip_address: optional server-derived client IP string. When provided it takes
    precedence over request.client.host (callers that already resolved the IP,
    e.g. from x-forwarded-for, pass it here).
    conn: optional app.db connection (caller's transaction). If provided the
    write participates in the caller's transaction and a required failure rolls
    both back. Otherwise a dedicated app.db connection is used.
    Returns the generated timestamp string.
    """
    user_id = user.get("id") if user else None
    user_role = user.get("role") if user else None
    if ip_address is None and request is not None:
        try:
            ip_address = getattr(request, "client", None) and request.client.host
        except Exception:
            ip_address = None
    created_at = datetime.utcnow().isoformat()

    def _write(connection):
        connection.execute(
            "INSERT INTO audit_logs (user_id, user_role, action, resource_type, "
            "resource_id, old_value, new_value, reason, ip_address, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                user_id,
                user_role,
                action,
                resource_type,
                str(resource_id) if resource_id is not None else None,
                _serialize(old_value),
                _serialize(new_value),
                reason,
                ip_address,
                created_at,
            ),
        )

    try:
        if conn is not None:
            _write(conn)
        else:
            with get_db() as connection:
                _write(connection)
    except Exception as exc:
        if required:
            raise AuditLogError(
                f"Audit write failed for action={action} resource={resource_type}: {exc}"
            ) from exc
        import traceback
        traceback.print_exc()
    return created_at


def query_audit(*, user, limit=200, action=None, resource_type=None,
                resource_id=None, target_user_id=None) -> list:
    """Read audit history (admin-only; callers enforce require_admin)."""
    sql = ("SELECT id, user_id, user_role, action, resource_type, resource_id, "
           "old_value, new_value, reason, ip_address, created_at "
           "FROM audit_logs WHERE 1=1")
    params = []
    if action:
        sql += " AND action = ?"
        params.append(action)
    if resource_type:
        sql += " AND resource_type = ?"
        params.append(resource_type)
    if resource_id is not None:
        sql += " AND resource_id = ?"
        params.append(str(resource_id))
    if target_user_id is not None:
        sql += " AND user_id = ?"
        params.append(target_user_id)
    sql += " ORDER BY id DESC LIMIT ?"
    params.append(int(limit))
    with get_db() as conn:
        rows = conn.execute(sql, params).fetchall()
    return [dict(row) for row in rows]