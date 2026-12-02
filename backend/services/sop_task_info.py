"""Shared task information for SOP Info and Activity, including subtask drawers."""

FIELDS = ("owner", "frequency", "description", "spot_checker", "escalation_owner", "priority", "notes", "agent_notes")


def linked_task(conn, key, user, permission=None):
    """Resolve custom task identity without falling back to a task title."""
    if not key.startswith("custom-task:"):
        return None
    from fastapi import HTTPException
    import authz
    from routes.work_orders import _enforce_work_order, _wo_ctx
    try:
        task_id = int(key.split("|", 1)[0].split(":", 1)[1])
    except ValueError:
        raise HTTPException(422, "Invalid task identity")
    row = conn.execute("SELECT w.*,c.workflow,c.recurrence FROM work_orders w JOIN custom_tasks c ON c.work_order_id=w.sqlid WHERE w.sqlid=?", (task_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Task not found")
    assignees = [r[0] for r in conn.execute("SELECT user_id FROM work_order_assignees WHERE work_order_id=?", (task_id,))]
    authorizer = authz.Authorizer(user)
    ctx = _wo_ctx(row, assignees)
    from routes.custom_tasks import _can_manage_custom_tasks
    need_edit = bool(permission and permission != authz.WORK_ORDER_VIEW)
    if not _can_manage_custom_tasks(authorizer, ctx=ctx, need_edit=need_edit):
        _enforce_work_order(authorizer, permission or authz.WORK_ORDER_VIEW, ctx)
    return row


def linked_information(conn, key, user):
    task = linked_task(conn, key, user)
    if task is None:
        return {}
    from services.task_directory import user_map
    users = user_map()
    prefix = f"custom-task:{task['sqlid']}|"
    names = [users.get(r[0], {}).get("name", "") for r in conn.execute("SELECT user_id FROM work_order_assignees WHERE work_order_id=?", (task["sqlid"],))]
    values = {prefix: {"owner": ", ".join(filter(None, names)), "description": task["description"] or "", "priority": task["priority"]}}
    if task["workflow"] == "repeated":
        values[prefix]["frequency"] = task["recurrence"] or "Daily"
    for sub in conn.execute("SELECT * FROM work_order_subtasks WHERE work_order_id=?", (task["sqlid"],)):
        values[prefix + str(sub["id"])] = {"owner": users.get(sub["assigned_to"], {}).get("name", ""), "priority": sub["priority"]}
    return values


def sync_linked_information(conn, key, row_key, patch, user):
    """Info and Activity update the same work order, within the caller's transaction."""
    import authz
    from fastapi import HTTPException
    from routes.work_orders import _enforce_work_order, _wo_ctx, _validate_work_order_assignees
    from services import custom_tasks, task_directory
    task = linked_task(conn, key, user, authz.WORK_ORDER_UPDATE)
    if task is None:
        return
    task_id = task["sqlid"]
    prefix = f"custom-task:{task_id}|"
    identity = key if row_key == "__parent__" else row_key
    if not identity.startswith(prefix):
        raise HTTPException(422, "Information belongs to a different task")
    suffix = identity[len(prefix):]
    sub = None
    if suffix:
        if not suffix.isdigit():
            raise HTTPException(422, "Invalid subtask identity")
        sub = conn.execute("SELECT * FROM work_order_subtasks WHERE work_order_id=? AND id=?", (task_id, int(suffix))).fetchone()
        if not sub:
            raise HTTPException(404, "Subtask not found")
    assigned = [r[0] for r in conn.execute("SELECT user_id FROM work_order_assignees WHERE work_order_id=?", (task_id,))]
    authorizer = authz.Authorizer(user)
    ctx = _wo_ctx(task, assigned)
    if sub is not None:
        _enforce_work_order(authorizer, "work_order.subtask", ctx)
    if "owner" in patch and patch["owner"] is not None:
        _enforce_work_order(authorizer, authz.WORK_ORDER_ASSIGN, ctx)
        name = patch["owner"].strip()
        candidates = [uid for uid, person in task_directory.user_map().items() if person.get("name", "").strip().casefold() == name.casefold()]
        if name and name != "Unassigned" and len(candidates) != 1:
            raise HTTPException(422, "Select one existing team member with a unique name")
        assignee_id = candidates[0] if candidates and name != "Unassigned" else None
        if assignee_id:
            _validate_work_order_assignees(authorizer, [assignee_id])
        if sub is None:
            conn.execute("DELETE FROM work_order_assignees WHERE work_order_id=?", (task_id,))
            if assignee_id:
                conn.execute("INSERT INTO work_order_assignees(work_order_id,user_id) VALUES (?,?)", (task_id, assignee_id))
        else:
            conn.execute("UPDATE work_order_subtasks SET assigned_to=? WHERE id=?", (assignee_id, sub["id"]))
    for field in ("description", "priority"):
        if field not in patch or patch[field] is None:
            continue
        value = patch[field].strip()
        if field == "priority":
            value = value.lower()
            if value not in ("low", "medium", "high", "urgent"):
                raise HTTPException(422, "Invalid priority")
        if sub is None:
            conn.execute(f"UPDATE work_orders SET {field}=? WHERE sqlid=?", (value, task_id))
        elif field == "priority":
            conn.execute("UPDATE work_order_subtasks SET priority=? WHERE id=?", (value, sub["id"]))
    if sub is None and patch.get("frequency") is not None and task["workflow"] == "repeated":
        frequency = patch["frequency"].strip()
        if frequency not in ("Daily", "Weekly", "Biweekly", "Monthly"):
            raise HTTPException(422, "Select Daily, Weekly, Biweekly, or Monthly")
        conn.execute("UPDATE custom_tasks SET recurrence=? WHERE work_order_id=?", (frequency, task_id))
        conn.execute("UPDATE work_orders SET recurrence_rule=? WHERE sqlid=?", (frequency, task_id))
    conn.execute("UPDATE work_orders SET updated_at=? WHERE sqlid=?", (custom_tasks.now_iso(), task_id))
    custom_tasks.queue_work_order(conn, task_id)


def ensure_schema(conn):
    # Nullable fields distinguish an explicit clear from an untouched sheet value.
    conn.execute("""CREATE TABLE IF NOT EXISTS sop_task_info (
        row_key TEXT PRIMARY KEY, owner TEXT, frequency TEXT, description TEXT,
        spot_checker TEXT, escalation_owner TEXT, priority TEXT, notes TEXT, agent_notes TEXT,
        updated_at TEXT, updated_by TEXT
    )""")


def read_family(conn, key):
    ensure_schema(conn)
    prefix = key.split("|", 1)[0] + "|"
    result = {}
    # Recover existing assignments, including assignments saved from the parent
    # Activity table. A subtask has the same identity wherever it is opened.
    columns = {r["name"] for r in conn.execute("PRAGMA table_info(sop_activity_owner)")}
    legacy_fields = [name for name in FIELDS if name in columns]
    if legacy_fields:
        rows = conn.execute(
            "SELECT * FROM sop_activity_owner WHERE substr(sop_task_key,1,?)=? OR substr(row_key,1,?)=? "
            "ORDER BY updated_at,rowid", (len(prefix), prefix, len(prefix), prefix),
        )
        for row in rows:
            identity = row["sop_task_key"] if row["row_key"] == "__parent__" else row["row_key"]
            values = result.setdefault(identity, {})
            values.update({name: row[name] for name in legacy_fields if row[name]})
    for row in conn.execute("SELECT * FROM sop_task_info WHERE substr(row_key,1,?)=?", (len(prefix), prefix)):
        result.setdefault(row["row_key"], {}).update({name: row[name] for name in FIELDS if row[name] is not None})
    return result


def save(conn, *, key, row_key, values, who):
    ensure_schema(conn)
    identity = key if row_key == "__parent__" else row_key
    conn.execute("INSERT OR IGNORE INTO sop_task_info(row_key) VALUES (?)", (identity,))
    patch = {name: value.strip() for name, value in values.items() if name in FIELDS and value is not None}
    if patch:
        assignments = ",".join(f"{name}=?" for name in patch)
        conn.execute(f"UPDATE sop_task_info SET {assignments},updated_at=datetime('now'),updated_by=? WHERE row_key=?",
                     (*patch.values(), who, identity))
    return identity, patch
