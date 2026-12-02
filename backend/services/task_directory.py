"""
Task Tracker — user directory bridge.

Tasks live in app.db; users live in hitl.db.  The two are never ATTACHed, so
every place that needs an assignee's name, role or department has to read
hitl.db separately and stitch the result together in Python.  Doing that in
one place keeps the rest of the module honest about where identity comes from.

Note deliberately *not* joining app.db's legacy ``users`` table: it has
drifted from hitl.db (different rows, different roles), so a join there would
hand out authority based on stale data.
"""
from __future__ import annotations

from database import get_db, get_user_db

# The doc speaks in Employee / Manager / Admin.  The live database carries
# 'admin', 'employee' and a legacy 'user'.  Anything unrecognised collapses to
# the least-privileged role — an unknown role must never gain approval rights.
_ROLE_MAP = {
    "admin": "admin",
    "superadmin": "admin",
    "manager": "manager",
    "lead": "manager",
    "employee": "employee",
    "user": "employee",
}


def normalize_role(raw_role: str | None) -> str:
    """Map a stored role onto the three roles the transition matrix knows."""
    return _ROLE_MAP.get((raw_role or "").strip().lower(), "employee")


def list_users(active_only: bool = True) -> list[dict]:
    """Every account that can own a task, newest role data from hitl.db."""
    sql = (
        "SELECT id, name, email, role, department_id, is_active"
        "  FROM users_data"
    )
    if active_only:
        sql += " WHERE COALESCE(is_active, 1) = 1"
    sql += " ORDER BY LOWER(COALESCE(name, email))"

    with get_user_db() as conn:
        rows = [dict(r) for r in conn.execute(sql)]

    for row in rows:
        row["role"] = normalize_role(row.get("role"))
        row["name"] = row.get("name") or row.get("email") or f"User #{row['id']}"
    return rows


def user_map(active_only: bool = False) -> dict[int, dict]:
    """``{user_id: user}`` lookup.

    Defaults to including deactivated accounts: a task assigned to someone who
    has since left still has to render their name, otherwise the management
    dashboard shows a blank owner exactly where accountability matters most.
    """
    return {u["id"]: u for u in list_users(active_only=active_only)}


def get_user(user_id: int | None) -> dict | None:
    if user_id is None:
        return None
    with get_user_db() as conn:
        row = conn.execute(
            "SELECT id, name, email, role, department_id, is_active"
            "  FROM users_data WHERE id = ?",
            (user_id,),
        ).fetchone()
    if not row:
        return None
    user = dict(row)
    user["role"] = normalize_role(user.get("role"))
    user["name"] = user.get("name") or user.get("email") or f"User #{user['id']}"
    return user


def user_exists(user_id: int) -> bool:
    return get_user(user_id) is not None


def department_map() -> dict[int, str]:
    """Departments live in app.db alongside tasks, so this one is a plain read."""
    with get_db() as conn:
        return {row["id"]: row["name"] for row in conn.execute("SELECT id, name FROM departments")}


def attach_names(rows: list[dict], *fields: str) -> list[dict]:
    """Resolve ``*_id`` fields into ``*_name`` fields on a list of task dicts.

    One directory read for the whole page rather than one per row — a 200-row
    tracker would otherwise open 600 connections to hitl.db.
    """
    if not rows:
        return rows

    users = user_map()
    departments = department_map()

    for row in rows:
        for field in fields:
            user_id = row.get(field)
            base = field[:-3] if field.endswith("_id") else field
            user = users.get(user_id) if user_id is not None else None
            row[f"{base}_name"] = user["name"] if user else None
        if "department_id" in row:
            row["department_name"] = departments.get(row.get("department_id"))
    return rows


if __name__ == "__main__":
    _users = list_users(active_only=False)
    assert _users, "hitl.db returned no users"
    assert all(u["role"] in ("admin", "manager", "employee") for u in _users), _users
    assert all(u["name"] for u in _users), "every user must render with a name"

    assert normalize_role("Admin") == "admin"
    assert normalize_role("user") == "employee"       # legacy role, least privilege
    assert normalize_role(None) == "employee"
    assert normalize_role("wizard") == "employee"     # unknown never gains rights

    _sample = _users[0]
    assert get_user(_sample["id"])["name"] == _sample["name"]
    assert get_user(9_999_999) is None

    _rows = [{"assignee_id": _sample["id"], "department_id": None}]
    attach_names(_rows, "assignee_id")
    assert _rows[0]["assignee_name"] == _sample["name"], _rows
    assert _rows[0]["department_name"] is None

    _orphan = [{"assignee_id": 9_999_999, "department_id": None}]
    attach_names(_orphan, "assignee_id")
    assert _orphan[0]["assignee_name"] is None  # missing user must not raise

    print(f"task_directory OK — {len(_users)} users, {len(department_map())} departments")
