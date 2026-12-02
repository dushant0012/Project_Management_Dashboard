"""
Central audit adapter for the Task Tracker (Phase 7B).

Task Tracker keeps its own detailed task-history trail (``task_activity``) and,
through this seam, also writes to the project-wide centralized audit trail
(app.db -> ``audit_logs``). Both trails are written on the caller's transaction
so they commit or roll back together with the mutation they describe.

This module exists because Task Tracker already calls ``services.audit_log.
write_audit`` from ``_log_activity``; it simply did not exist yet. Everything
here reuses the semantics of ``audit.record_audit``:

- identity (user_id / user_role) is taken from the server-side principal dict
  produced by ``get_current_user`` -- never from a request body;
- the timestamp is generated server-side;
- old/new values are serialised exactly like the rest of the audit log;
- failures are fail-closed: a required audit write raises ``AuditLogError`` so
  the protected mutation aborts and rolls back instead of succeeding silently
  without an audit record.
"""
from audit import record_audit


def write_audit(conn, *, user, action, object_type, object_id=None,
                old_value=None, new_value=None, reason=None, ip=None) -> str:
    """Write one centralized audit_logs row for a Task Tracker mutation.

    conn: the caller's app.db connection (same transaction as the mutation).
    user: principal dict from get_current_user (server-derived id/role).
    action: central audit action, e.g. "task.status_change".
    object_type: resource type, e.g. "task".
    object_id: task (or template) id.
    old_value / new_value / reason: the before/after state and optional reason.
    ip: server-derived client IP (x-forwarded-for or request.client.host),
    propagated from Task Tracker's ``_client_ip``.

    Uses the caller's connection so the audit row commits or rolls back with the
    mutation it describes (atomicity). Raises AuditLogError on failure
    (fail-closed); the caller's ``get_db()`` context rolls the mutation back.
    Returns the generated server-side timestamp.
    """
    return record_audit(
        user=user,
        action=action,
        resource_type=object_type,
        resource_id=object_id,
        old_value=old_value,
        new_value=new_value,
        reason=reason,
        conn=conn,
        ip_address=ip,
    )
