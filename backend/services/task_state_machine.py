"""
Task Tracker — status state machine (manager's doc §2 and §6).

This module is the only place that decides whether a status change may happen.
Routes never compare statuses themselves; they call in here.

§6 asks for an "allowed transition matrix" that is configurable per workflow.
``_MATRIX`` is that matrix.  It is deliberately expressed as
``(from_status, to_status) -> {roles}`` rather than as scattered ``if`` branches
so the whole policy can be read, tested and later overridden from a table
without touching any endpoint.

The matrix is transcribed straight from the doc's §6 table:

    Current stage       Employee          Manager            Admin
    Not Started    →    Work in Progress  Allowed            Allowed
    Work in Progress →  Stuck             Allowed            Allowed
    Stuck          →    Add evidence      Resolve/Delegate   Allowed
    Complete            No                Review             Allowed
    Approved            No                No / by permission Allowed

Two readings of that table that shaped the code:

* On ``Blocked`` an employee may *add evidence* but not resolve — resolving is
  the manager's column.  So Blocked → Work in Progress is not an employee
  transition.  That is a real constraint, not an oversight: the escalation
  owner is supposed to close the loop, otherwise a blocker can be raised and
  quietly withdrawn with no one ever seeing it.
* Employee → ``Needs Approval`` *is* allowed.  §4 says a task may "enter the
  completion/approval workflow" once its proofs are satisfied, and this is the
  only door an employee has into it; they still cannot reach Complete.
"""
from __future__ import annotations

from fastapi import HTTPException

from services.task_tracker_schema import STATUSES

ROLES = ("employee", "manager", "admin")

# Statuses an employee may ever move a task into, at all.  Belt and braces
# alongside the matrix: if someone adds a row to the matrix later without
# thinking it through, this still holds the line the doc draws in §1/§2.
EMPLOYEE_REACHABLE = frozenset({"Work in Progress", "Blocked", "Needs Approval"})

# Reaching these requires the proof engine to pass first (§4).
PROOF_GATED = frozenset({"Needs Approval", "Complete"})

# Approved is the end of the line.  Only an admin may reopen, and only with a
# reason, so an audit reader can always see why a signed-off task moved again.
TERMINAL = frozenset({"Approved"})

# Walking a finished task *backwards* requires an explicit reason, so an audit
# reader can always see why signed-off work was reopened.  Listed as explicit
# pairs rather than "any move out of Complete/Approved" because Complete →
# Approved is the forward sign-off and must not prompt for a reason.
REASON_REQUIRED = frozenset({
    ("Complete", "Work in Progress"),
    ("Complete", "Error"),
    ("Approved", "Work in Progress"),
})

_ALL = {"employee", "manager", "admin"}
_MGMT = {"manager", "admin"}
_ADMIN = {"admin"}

_MATRIX: dict[tuple[str, str], set[str]] = {
    # ── Starting work ────────────────────────────────────────────────
    ("Not Started", "Work in Progress"): _ALL,
    ("Not Started", "Blocked"): _ALL,
    ("Not Started", "Error"): _MGMT,

    # ── In flight ────────────────────────────────────────────────────
    ("Work in Progress", "Blocked"): _ALL,
    ("Work in Progress", "Needs Approval"): _ALL,
    ("Work in Progress", "Complete"): _MGMT,
    ("Work in Progress", "Not Started"): _MGMT,
    ("Work in Progress", "Error"): _MGMT,

    # ── Blocked: employee adds evidence, management resolves ─────────
    ("Blocked", "Work in Progress"): _MGMT,
    ("Blocked", "Needs Approval"): _MGMT,
    ("Blocked", "Error"): _MGMT,

    # ── Review ───────────────────────────────────────────────────────
    ("Needs Approval", "Complete"): _MGMT,
    ("Needs Approval", "Work in Progress"): _MGMT,   # rejected, back to work
    ("Needs Approval", "Blocked"): _MGMT,
    ("Needs Approval", "Error"): _MGMT,

    # ── Sign-off ─────────────────────────────────────────────────────
    ("Complete", "Approved"): _MGMT,
    ("Complete", "Work in Progress"): _MGMT,         # reopen, reason required
    ("Complete", "Error"): _MGMT,

    # ── Terminal ─────────────────────────────────────────────────────
    ("Approved", "Work in Progress"): _ADMIN,        # reason required

    # ── Recovery from a failure state (§22: never leave a workflow stuck) ──
    ("Error", "Work in Progress"): _MGMT,
    ("Error", "Not Started"): _MGMT,
    ("Error", "Blocked"): _MGMT,
}


class TransitionError(HTTPException):
    """403 when the role is not permitted, 409 when the workflow forbids it."""

    def __init__(self, detail: str, status_code: int = 409, **extra):
        payload = {"error": "transition_denied", "message": detail}
        payload.update(extra)
        super().__init__(status_code=status_code, detail=payload)


def is_known_status(status: str) -> bool:
    return status in STATUSES


def matrix_rows() -> list[dict]:
    """The full matrix, serialisable — used by the admin/debug endpoint and the
    UI legend so nobody has to read Python to know the rules."""
    return [
        {"from": src, "to": dst, "roles": sorted(roles)}
        for (src, dst), roles in sorted(_MATRIX.items())
    ]


def allowed_transitions_for(task: dict, role: str, user_id: int) -> list[str]:
    """Statuses this actor may move this task to, right now.

    The UI renders buttons from this list.  It is computed server-side on
    purpose: duplicating the matrix in React would mean maintaining the policy
    in two places, and the two would drift.
    """
    current = task.get("status")
    if current not in STATUSES:
        return []

    # An employee who is not the assignee has no moves at all, so don't bother
    # walking the matrix.
    if role == "employee" and task.get("assignee_id") != user_id:
        return []

    out: list[str] = []
    for target in STATUSES:
        if target == current:
            continue
        roles = _MATRIX.get((current, target))
        if not roles or role not in roles:
            continue
        if role == "employee" and target not in EMPLOYEE_REACHABLE:
            continue
        out.append(target)
    return out


def validate_transition(
    task: dict,
    new_status: str,
    role: str,
    user_id: int,
    reason: str | None = None,
) -> None:
    """Answer the doc's question 4 — *WHEN is that transition allowed?*

    Raises on refusal; returns None when the move is permitted.  Nothing here
    touches the database, so the whole policy is testable without an app.
    """
    current = task.get("status")

    if not is_known_status(new_status):
        raise TransitionError(
            f"Unknown status '{new_status}'. Allowed: {', '.join(STATUSES)}",
            status_code=400,
        )

    if current == new_status:
        raise TransitionError(f"Task is already '{current}'", status_code=400)

    if role not in ROLES:
        # normalize_role() should have prevented this; refuse rather than guess.
        raise TransitionError(f"Unknown role '{role}'", status_code=403)

    # Ownership first: a clearer message than "transition not allowed" when the
    # real problem is that the task belongs to someone else.
    if role == "employee" and task.get("assignee_id") != user_id:
        raise TransitionError(
            "This task is not assigned to you", status_code=403,
        )

    if current in TERMINAL and role != "admin":
        raise TransitionError(
            f"'{current}' is a final state — only an admin can reopen it",
            status_code=403,
        )

    roles = _MATRIX.get((current, new_status))
    if roles is None:
        raise TransitionError(
            f"'{current}' → '{new_status}' is not a valid step in this workflow",
            status_code=409,
            allowed=allowed_transitions_for(task, role, user_id),
        )

    if role not in roles:
        raise TransitionError(
            f"Your role ({role}) cannot move a task from '{current}' to '{new_status}'",
            status_code=403,
            allowed=allowed_transitions_for(task, role, user_id),
        )

    if role == "employee" and new_status not in EMPLOYEE_REACHABLE:
        raise TransitionError(
            f"Employees cannot set '{new_status}' directly", status_code=403,
        )

    if (current, new_status) in REASON_REQUIRED and not (reason or "").strip():
        raise TransitionError(
            f"Reopening a '{current}' task requires a reason", status_code=422,
        )


def requires_proof(new_status: str) -> bool:
    """Whether the proof validator must run before this status is written."""
    return new_status in PROOF_GATED


if __name__ == "__main__":
    # Self-check: every cell of the doc's §6 table, allowed and denied.
    def task(status: str, assignee: int = 7) -> dict:
        return {"id": 1, "status": status, "assignee_id": assignee}

    def denied(fn, *args, expect: int | None = None, **kw) -> HTTPException:
        try:
            fn(*args, **kw)
        except HTTPException as exc:
            if expect is not None:
                assert exc.status_code == expect, (exc.status_code, exc.detail)
            return exc
        raise AssertionError(f"expected refusal, got success: {args} {kw}")

    # ── Allowed employee moves ───────────────────────────────────────
    validate_transition(task("Not Started"), "Work in Progress", "employee", 7)
    validate_transition(task("Work in Progress"), "Blocked", "employee", 7)
    validate_transition(task("Work in Progress"), "Needs Approval", "employee", 7)

    # ── The whole point of the module: employee cannot finish a task ──
    denied(validate_transition, task("Work in Progress"), "Complete", "employee", 7, expect=403)
    denied(validate_transition, task("Needs Approval"), "Complete", "employee", 7, expect=403)
    denied(validate_transition, task("Complete"), "Approved", "employee", 7, expect=403)
    denied(validate_transition, task("Not Started"), "Approved", "employee", 7, expect=409)

    # ── Employee cannot self-resolve a blocker (§6: manager's column) ─
    denied(validate_transition, task("Blocked"), "Work in Progress", "employee", 7, expect=403)
    validate_transition(task("Blocked"), "Work in Progress", "manager", 2)

    # ── Ownership ────────────────────────────────────────────────────
    denied(validate_transition, task("Not Started", assignee=99), "Work in Progress",
           "employee", 7, expect=403)
    # A manager acts on tasks that are not theirs — that is the job.
    validate_transition(task("Not Started", assignee=99), "Work in Progress", "manager", 2)

    # ── Management moves ─────────────────────────────────────────────
    validate_transition(task("Needs Approval"), "Complete", "manager", 2)
    validate_transition(task("Needs Approval"), "Work in Progress", "manager", 2)
    validate_transition(task("Complete"), "Approved", "manager", 2)
    denied(validate_transition, task("Not Started"), "Approved", "manager", 2, expect=409)

    # ── Terminal state ───────────────────────────────────────────────
    denied(validate_transition, task("Approved"), "Work in Progress", "manager", 2, expect=403)
    denied(validate_transition, task("Approved"), "Work in Progress", "admin", 1, expect=422)
    validate_transition(task("Approved"), "Work in Progress", "admin", 1, reason="audit correction")

    # ── Reopen needs a reason, forward sign-off does not ─────────────
    denied(validate_transition, task("Complete"), "Work in Progress", "manager", 2, expect=422)
    validate_transition(task("Complete"), "Work in Progress", "manager", 2, reason="price wrong")
    validate_transition(task("Complete"), "Approved", "manager", 2)  # forward: no reason needed

    # ── Bad input ────────────────────────────────────────────────────
    denied(validate_transition, task("Not Started"), "Done", "employee", 7, expect=400)
    denied(validate_transition, task("Not Started"), "complete", "employee", 7, expect=400)
    denied(validate_transition, task("Not Started"), "Not Started", "employee", 7, expect=400)
    denied(validate_transition, task("Not Started"), "Work in Progress", "wizard", 7, expect=403)

    # ── The UI's button list agrees with the validator, for every state ──
    for _role, _uid in (("employee", 7), ("manager", 2), ("admin", 1)):
        for _status in STATUSES:
            _t = task(_status)
            for _target in allowed_transitions_for(_t, _role, _uid):
                validate_transition(_t, _target, _role, _uid, reason="check")
    assert allowed_transitions_for(task("Not Started"), "employee", 7) == ["Work in Progress", "Blocked"]
    assert allowed_transitions_for(task("Not Started", assignee=99), "employee", 7) == []
    assert "Complete" not in allowed_transitions_for(task("Needs Approval"), "employee", 7)
    assert "Complete" in allowed_transitions_for(task("Needs Approval"), "manager", 2)

    assert requires_proof("Needs Approval") and requires_proof("Complete")
    assert not requires_proof("Blocked")
    assert len(matrix_rows()) == len(_MATRIX)

    print(f"task_state_machine OK — {len(_MATRIX)} transitions verified across 3 roles")
