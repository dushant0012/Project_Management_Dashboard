"""
Task Tracker — management exception and workload engine (doc §14, §15, §16).

§14 sets the design brief for this whole file:

    "Show management where attention is required rather than showing every
     normal activity."

So nothing here returns "all tasks".  Every query returns a queue that somebody
has to do something about, ordered by how long it has been waiting.

§15 is equally specific: workload must be *calculated from actual task data*
rather than read from a number somebody typed in.  All the counts below are
derived, and ``employee_workload_cache`` is only ever a read accelerator that
carries its own ``computed_at`` so a stale row can be spotted rather than
trusted.

Users live in hitl.db and tasks live in app.db, so aggregation happens per
``assignee_id`` in SQL and names are stitched on afterwards through
``services.task_directory``.  Joining app.db's stale ``users`` table would
attribute work to the wrong people.
"""
from __future__ import annotations

import sqlite3
from datetime import date, datetime, timedelta

from database import get_db
from services import task_directory

# §14 — an employee is flagged as overloaded past either of these lines.
# Kept as named constants because management will want to tune them once they
# see real numbers, and they must mean the same thing in the API and the UI.
OVERLOAD_ACTIVE_THRESHOLD = 5
OVERLOAD_OVERDUE_THRESHOLD = 2

# A "Work in Progress" task nobody has touched for this long is a bottleneck
# even though no one ever marked it Blocked.  §14 calls these stalled workflows.
STALLED_AFTER_DAYS = 2

# §16 — a blocker older than this is no longer an incident, it is a process
# failure, and management is meant to see it without being asked.
ESCALATION_AGEING_DAYS = 3

ACTIVE_STATUSES = ("Work in Progress", "Needs Approval")
CLOSED_STATUSES = ("Complete", "Approved")

# Weighted load score.  An overdue task costs more attention than a fresh one,
# and a blocked task costs someone else's attention too.
_WEIGHT_ACTIVE = 1.0
_WEIGHT_OVERDUE = 3.0
_WEIGHT_BLOCKED = 2.0
_WEIGHT_PENDING = 0.5


def _today() -> str:
    return date.today().isoformat()


def _week_end() -> str:
    return (date.today() + timedelta(days=7)).isoformat()


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def _dept_clause(
    department_id: int | list[int] | tuple[int, ...] | set[int] | None,
    alias: str = "t",
) -> tuple[str, list]:
    if department_id is None:
        return "", []
    if isinstance(department_id, (list, tuple, set)):
        ids = [d for d in department_id if d is not None]
        if not ids:
            return " AND 1 = 0", []
        placeholders = ",".join("?" * len(ids))
        return f" AND {alias}.department_id IN ({placeholders})", ids
    return f" AND {alias}.department_id = ?", [department_id]


# ── §15 — workload ───────────────────────────────────────────────────────────

def calculate_workload(
    conn: sqlite3.Connection, department_id: int | list[int] | None = None
) -> list[dict]:
    """Every workload indicator §15 lists, computed from live task rows.

    Approved work is excluded — it is finished, and counting it would make a
    productive employee look permanently overloaded.
    """
    today, week_end = _today(), _week_end()
    dept_sql, dept_args = _dept_clause(department_id)

    # Grouped by person only.  Grouping by (assignee, department) as well would
    # split anyone whose tasks span two departments into two rows — which then
    # collides on the cache's per-user primary key, and shows management two
    # half-loads for one person instead of one real one.  The department shown
    # is the person's own, read from the directory below.
    sql = f"""
        SELECT t.assignee_id,
               COUNT(*)                                                   AS assigned_tasks,
               SUM(CASE WHEN t.status IN ('Work in Progress','Needs Approval')
                        THEN 1 ELSE 0 END)                                AS active_tasks,
               SUM(CASE WHEN t.due_date IS NOT NULL AND t.due_date <> ''
                         AND t.due_date < ?
                         AND t.status NOT IN ('Complete','Approved')
                        THEN 1 ELSE 0 END)                                AS overdue_tasks,
               SUM(CASE WHEN t.status = 'Blocked' THEN 1 ELSE 0 END)      AS blocked_tasks,
               SUM(CASE WHEN t.status = 'Needs Approval' THEN 1 ELSE 0 END) AS pending_approval,
               SUM(CASE WHEN t.due_date = ? THEN 1 ELSE 0 END)            AS due_today,
               SUM(CASE WHEN t.due_date >= ? AND t.due_date <= ?
                        THEN 1 ELSE 0 END)                                AS due_this_week
          FROM tasks t
         WHERE t.is_archived = 0
           AND t.assignee_id IS NOT NULL
           AND t.status <> 'Approved'
           {dept_sql}
         GROUP BY t.assignee_id
    """
    rows = [
        dict(r)
        for r in conn.execute(sql, [today, today, today, week_end, *dept_args])
    ]

    users = task_directory.user_map()
    departments = task_directory.department_map()

    for row in rows:
        user = users.get(row["assignee_id"])
        row["user_id"] = row.pop("assignee_id")
        row["user_name"] = user["name"] if user else f"Unknown user #{row['user_id']}"
        row["user_role"] = user["role"] if user else "employee"
        row["department_id"] = user.get("department_id") if user else None
        # A task assigned to a deactivated account is its own kind of exception:
        # nobody is actually going to do it.
        row["assignee_inactive"] = bool(user and not user.get("is_active", 1)) or user is None
        row["department_name"] = departments.get(row["department_id"])
        row["load_score"] = round(
            row["active_tasks"] * _WEIGHT_ACTIVE
            + row["overdue_tasks"] * _WEIGHT_OVERDUE
            + row["blocked_tasks"] * _WEIGHT_BLOCKED
            + row["pending_approval"] * _WEIGHT_PENDING,
            2,
        )
        row["is_overloaded"] = (
            row["active_tasks"] > OVERLOAD_ACTIVE_THRESHOLD
            or row["overdue_tasks"] > OVERLOAD_OVERDUE_THRESHOLD
        )

    rows.sort(key=lambda r: (-r["load_score"], r["user_name"]))
    return rows


def refresh_workload_cache(conn: sqlite3.Connection, department_id: int | None = None) -> list[dict]:
    """Recompute and persist workload rows.

    The cache is rebuilt wholesale rather than patched, so a user whose last
    task was reassigned drops out instead of lingering with stale counts.
    """
    rows = calculate_workload(conn, department_id=None)  # always cache the full picture
    now = _now()
    conn.execute("DELETE FROM employee_workload_cache")
    conn.executemany(
        "INSERT INTO employee_workload_cache"
        " (user_id, user_name, department_id, department_name, assigned_tasks, active_tasks,"
        "  overdue_tasks, blocked_tasks, pending_approval, due_today, due_this_week,"
        "  load_score, is_overloaded, computed_at)"
        " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        [
            (
                r["user_id"], r["user_name"], r["department_id"], r["department_name"],
                r["assigned_tasks"], r["active_tasks"], r["overdue_tasks"], r["blocked_tasks"],
                r["pending_approval"], r["due_today"], r["due_this_week"],
                r["load_score"], int(r["is_overloaded"]), now,
            )
            for r in rows
        ],
    )
    # The cache always holds the whole company; a department-scoped caller gets
    # figures recomputed for its own slice rather than the full rows filtered,
    # because "overdue in this department" is not the same number as "overdue,
    # by someone who belongs to this department".
    if department_id is not None:
        return calculate_workload(conn, department_id=department_id)
    return rows


def workload_metrics(
    department_id: int | list[int] | None = None,
    use_cache: bool = False,
) -> dict:
    """Public entry point for ``GET /workload/metrics``.

    ``use_cache`` is opt-in and still reports ``computed_at``: management is
    never shown a number without being told how old it is.
    """
    with get_db() as conn:
        if use_cache:
            cached = [dict(r) for r in conn.execute(
                "SELECT * FROM employee_workload_cache"
                + (" WHERE department_id = ?" if department_id is not None else "")
                + " ORDER BY load_score DESC, user_name",
                [department_id] if department_id is not None else [],
            )]
            if cached:
                for row in cached:
                    row["is_overloaded"] = bool(row["is_overloaded"])
                return {
                    "source": "cache",
                    "computed_at": cached[0]["computed_at"],
                    "thresholds": _thresholds(),
                    "employees": cached,
                }
        rows = refresh_workload_cache(conn, department_id)

    return {
        "source": "live",
        "computed_at": _now(),
        "thresholds": _thresholds(),
        "employees": rows,
    }


def _thresholds() -> dict:
    return {
        "overload_active": OVERLOAD_ACTIVE_THRESHOLD,
        "overload_overdue": OVERLOAD_OVERDUE_THRESHOLD,
        "stalled_after_days": STALLED_AFTER_DAYS,
        "escalation_ageing_days": ESCALATION_AGEING_DAYS,
    }


# ── §14 / §16 — exception queues ─────────────────────────────────────────────

_TASK_COLS = (
    "t.id, t.display_id, t.title, t.status, t.priority, t.due_date, t.assignee_id,"
    " t.department_id, t.tag_process, t.tag_store, t.tag_system, t.updated_at,"
    " t.sync_status, t.validation_status"
)


def _overdue(conn, department_id):
    dept_sql, dept_args = _dept_clause(department_id)
    today = _today()
    rows = [dict(r) for r in conn.execute(f"""
        SELECT {_TASK_COLS},
               CAST(julianday(?) - julianday(t.due_date) AS INTEGER) AS days_overdue
          FROM tasks t
         WHERE t.is_archived = 0
           AND t.due_date IS NOT NULL AND t.due_date <> ''
           AND t.due_date < ?
           AND t.status NOT IN ('Complete','Approved')
           {dept_sql}
         ORDER BY t.due_date ASC
         LIMIT 200
    """, [today, today, *dept_args])]
    return task_directory.attach_names(rows, "assignee_id")


def _blocked(conn, department_id):
    dept_sql, dept_args = _dept_clause(department_id)
    rows = [dict(r) for r in conn.execute(f"""
        SELECT {_TASK_COLS},
               e.id AS escalation_id, e.blocked_reason, e.detailed_description,
               e.blocked_at, e.blocked_by, e.escalation_owner_id,
               CAST(julianday('now') - julianday(e.blocked_at) AS INTEGER) AS days_blocked
          FROM task_escalations e
          JOIN tasks t ON t.id = e.task_id
         WHERE e.resolution_status = 'Open'
           AND t.is_archived = 0
           {dept_sql}
         ORDER BY e.blocked_at ASC
         LIMIT 200
    """, dept_args)]
    rows = task_directory.attach_names(rows, "assignee_id", "blocked_by", "escalation_owner_id")
    for row in rows:
        row["is_ageing"] = (row["days_blocked"] or 0) >= ESCALATION_AGEING_DAYS
    return rows


def _awaiting_approval(conn, department_id):
    dept_sql, dept_args = _dept_clause(department_id)
    rows = [dict(r) for r in conn.execute(f"""
        SELECT {_TASK_COLS}, t.submitted_at,
               CAST(julianday('now') - julianday(COALESCE(t.submitted_at, t.updated_at))
                    AS INTEGER) AS days_waiting
          FROM tasks t
         WHERE t.status = 'Needs Approval'
           AND t.is_archived = 0
           {dept_sql}
         ORDER BY COALESCE(t.submitted_at, t.updated_at) ASC
         LIMIT 200
    """, dept_args)]
    return task_directory.attach_names(rows, "assignee_id")


def _stalled(conn, department_id):
    """In progress, but untouched long enough to count as a silent bottleneck."""
    dept_sql, dept_args = _dept_clause(department_id)
    cutoff = (datetime.now() - timedelta(days=STALLED_AFTER_DAYS)).isoformat(timespec="seconds")
    rows = [dict(r) for r in conn.execute(f"""
        SELECT {_TASK_COLS},
               CAST(julianday('now') - julianday(t.updated_at) AS INTEGER) AS days_idle
          FROM tasks t
         WHERE t.status = 'Work in Progress'
           AND t.is_archived = 0
           AND t.updated_at IS NOT NULL
           AND t.updated_at < ?
           {dept_sql}
         ORDER BY t.updated_at ASC
         LIMIT 200
    """, [cutoff, *dept_args])]
    return task_directory.attach_names(rows, "assignee_id")


def _failed(conn, department_id):
    """§13 + §22 — workflows in a failure state, which must never sit silent."""
    dept_sql, dept_args = _dept_clause(department_id)
    rows = [dict(r) for r in conn.execute(f"""
        SELECT {_TASK_COLS}, t.validation_message
          FROM tasks t
         WHERE t.is_archived = 0
           AND (t.status = 'Error'
                OR t.sync_status IN ('Sync Failed','Data Validation Failed'))
           {dept_sql}
         ORDER BY t.updated_at DESC
         LIMIT 200
    """, dept_args)]
    return task_directory.attach_names(rows, "assignee_id")


def _unassigned(conn, department_id):
    """Nobody's job is nobody's problem until it is overdue.  Surface it early."""
    dept_sql, dept_args = _dept_clause(department_id)
    rows = [dict(r) for r in conn.execute(f"""
        SELECT {_TASK_COLS}
          FROM tasks t
         WHERE t.is_archived = 0
           AND t.assignee_id IS NULL
           AND t.status NOT IN ('Complete','Approved')
           {dept_sql}
         ORDER BY COALESCE(t.due_date, '9999-12-31') ASC
         LIMIT 200
    """, dept_args)]
    return task_directory.attach_names(rows, "assignee_id")


def management_exceptions(department_id: int | list[int] | None = None) -> dict:
    """Everything §14 asks management to be able to identify, in one payload."""
    with get_db() as conn:
        overdue = _overdue(conn, department_id)
        blocked = _blocked(conn, department_id)
        awaiting = _awaiting_approval(conn, department_id)
        stalled = _stalled(conn, department_id)
        failed = _failed(conn, department_id)
        unassigned = _unassigned(conn, department_id)
        workload = calculate_workload(conn, department_id)

    overloaded = [w for w in workload if w["is_overloaded"]]
    orphaned = [w for w in workload if w["assignee_inactive"]]

    return {
        "generated_at": _now(),
        "department_id": department_id,
        "thresholds": _thresholds(),
        "summary": {
            "overdue": len(overdue),
            "blocked": len(blocked),
            "awaiting_approval": len(awaiting),
            "stalled": len(stalled),
            "failed": len(failed),
            "unassigned": len(unassigned),
            "overloaded_employees": len(overloaded),
            "ageing_blockers": sum(1 for b in blocked if b["is_ageing"]),
        },
        "overdue": overdue,
        "blocked": blocked,
        "awaiting_approval": awaiting,
        "stalled": stalled,
        "failed": failed,
        "unassigned": unassigned,
        "overloaded_employees": overloaded,
        "orphaned_assignees": orphaned,
        "workload": workload,
    }


if __name__ == "__main__":
    # Self-check against a throwaway database with a known task population, so
    # the arithmetic is verified rather than eyeballed.
    import tempfile
    from pathlib import Path

    from services import task_tracker_schema

    tmp = Path(tempfile.mkdtemp()) / "metrics_check.db"
    db = sqlite3.connect(tmp)
    db.row_factory = sqlite3.Row
    db.execute("CREATE TABLE departments (id INTEGER PRIMARY KEY, name TEXT)")
    db.execute("INSERT INTO departments VALUES (1, 'Listing')")
    task_tracker_schema.ensure_task_tracker_schema(db)

    today = date.today()
    yesterday = (today - timedelta(days=4)).isoformat()
    tomorrow = (today + timedelta(days=2)).isoformat()
    stale = (datetime.now() - timedelta(days=5)).isoformat(timespec="seconds")
    fresh = datetime.now().isoformat(timespec="seconds")

    def add(**kw):
        cols = {
            "title": "t", "created_by": 1, "created_at": fresh, "updated_at": fresh,
            "department_id": 1, "status": "Not Started", "assignee_id": 7,
        }
        cols.update(kw)
        db.execute(
            f"INSERT INTO tasks ({','.join(cols)}) VALUES ({','.join('?' * len(cols))})",
            list(cols.values()),
        )
        return db.execute("SELECT last_insert_rowid() AS i").fetchone()["i"]

    # User 7: 6 active + 2 overdue → overloaded on both counts.
    for _ in range(5):
        add(status="Work in Progress", due_date=tomorrow)
    add(status="Needs Approval", due_date=tomorrow, submitted_at=stale)
    add(status="Work in Progress", due_date=yesterday)
    add(status="Blocked", due_date=yesterday)
    # User 8: light load, nothing overdue.
    add(assignee_id=8, status="Work in Progress", due_date=tomorrow)
    add(assignee_id=8, status="Approved", due_date=yesterday)      # excluded everywhere
    add(assignee_id=8, status="Complete", due_date=yesterday)      # not overdue: closed
    # Edge cases.
    add(assignee_id=None, status="Not Started", due_date=tomorrow)  # unassigned
    add(assignee_id=8, status="Error")                              # failed
    add(assignee_id=8, status="Work in Progress", due_date=tomorrow,
        sync_status="Sync Failed")                                  # failed via §13
    stalled_id = add(assignee_id=8, status="Work in Progress", due_date=tomorrow)
    db.execute("UPDATE tasks SET updated_at = ? WHERE id = ?", (stale, stalled_id))
    db.execute("UPDATE tasks SET due_date = '' WHERE id = ?", (add(assignee_id=8),))  # blank date

    blocked_task = db.execute("SELECT id FROM tasks WHERE status='Blocked'").fetchone()["id"]
    db.execute(
        "INSERT INTO task_escalations (task_id, blocked_by, blocked_at, blocked_reason,"
        " detailed_description, escalation_owner_id) VALUES (?,?,?,?,?,?)",
        (blocked_task, 7, (datetime.now() - timedelta(days=6)).isoformat(timespec="seconds"),
         "Shopify 429", "Rate limited on every retry", 2),
    )

    load = {r["user_id"]: r for r in calculate_workload(db)}

    seven = load[7]
    assert seven["assigned_tasks"] == 8, seven
    assert seven["active_tasks"] == 7, seven          # 6 WIP + 1 Needs Approval
    assert seven["overdue_tasks"] == 2, seven         # WIP + Blocked, both past due
    assert seven["blocked_tasks"] == 1, seven
    assert seven["pending_approval"] == 1, seven
    assert seven["due_this_week"] == 6, seven
    assert seven["is_overloaded"] is True

    eight = load[8]
    assert eight["assigned_tasks"] == 6, eight        # Approved excluded, Complete counted
    assert eight["overdue_tasks"] == 0, eight         # a Complete task is not overdue
    assert eight["is_overloaded"] is False, eight
    assert seven["load_score"] > eight["load_score"]

    # Blank and NULL due dates must never be read as "overdue".
    assert sum(r["overdue_tasks"] for r in load.values()) == 2

    assert len(_overdue(db, None)) == 2
    assert len(_awaiting_approval(db, None)) == 1
    assert len(_unassigned(db, None)) == 1
    assert len(_failed(db, None)) == 2                # Error + Sync Failed
    stalled_rows = _stalled(db, None)
    assert [r["id"] for r in stalled_rows] == [stalled_id], stalled_rows

    blockers = _blocked(db, None)
    assert len(blockers) == 1 and blockers[0]["is_ageing"] is True, blockers
    assert blockers[0]["days_blocked"] >= ESCALATION_AGEING_DAYS

    # Department filter narrows, and an empty department returns empty.
    assert len(calculate_workload(db, department_id=1)) == 2
    assert calculate_workload(db, department_id=99) == []

    # Cache round-trips the same numbers it computed.
    refresh_workload_cache(db)
    cached = {r["user_id"]: dict(r) for r in db.execute("SELECT * FROM employee_workload_cache")}
    assert cached[7]["active_tasks"] == seven["active_tasks"]
    assert cached[7]["is_overloaded"] == 1
    assert cached[7]["computed_at"]
    # Rebuilding wholesale must not double the rows.
    refresh_workload_cache(db)
    assert db.execute("SELECT COUNT(*) AS n FROM employee_workload_cache").fetchone()["n"] == len(load)

    overdue_count = len(_overdue(db, None))
    db.close()
    print(
        f"management_metrics_service OK — workload for {len(load)} users, "
        f"{overdue_count} overdue, 1 ageing blocker, {len(stalled_rows)} stalled"
    )
