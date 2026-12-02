"""Created task metadata and durable, idempotent department/Track Logs exports."""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

from database import get_db
from services import task_directory

log = logging.getLogger(__name__)
SPREADSHEET_ID = "13KWMKyjnCAIbeZ72bWp2R8mJl5xcTdLrl9pm1mdv8Po"
DEPARTMENTS = (
    ("Customer Service", ()), ("Wholesale Customer Service", ()), ("AI Team", ()),
    ("Content", ()), ("Finance", ()), ("Klaviyo", ("Email / Klaviyo",)),
    ("Listings", ("Listing",)), ("Marketing", ()), ("Marketplaces", ()),
    ("Operations", ()), ("Remote", ()), ("Returns", ()), ("Reviews", ()),
    ("Shipping", ("ShipStation",)), ("Social Media", ()), ("W List", ()),
)
WORKFLOWS = {"hourly": "Hourly task", "custom": "Custom task", "repeated": "Repeated task", "multi": "Multi-output"}
STATUS_TO_TASK = {"open": "Not Started", "in_progress": "Work in Progress", "on_hold": "Blocked", "pending_approval": "Needs Approval", "completed": "Complete"}
HEADERS = ["Created At", "Work Order ID", "Task Title", "Workflow Type", "Department", "Style", "Assignees", "Created By", "Priority", "Status", "Deadline", "Description", "Subtasks", "Image Links", "Video Links", "Reference Links"]


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def ensure_schema(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS custom_tasks (
        work_order_id INTEGER PRIMARY KEY REFERENCES work_orders(sqlid) ON DELETE CASCADE,
        request_key TEXT NOT NULL UNIQUE, department_name TEXT NOT NULL,
        workflow TEXT NOT NULL CHECK(workflow IN ('hourly','custom','repeated','multi')),
        expected_hours REAL NOT NULL DEFAULT 0, recurrence TEXT, output_target INTEGER NOT NULL DEFAULT 0,
        revision INTEGER NOT NULL DEFAULT 1, department_version INTEGER NOT NULL DEFAULT 0,
        log_version INTEGER NOT NULL DEFAULT 0, department_error TEXT, log_error TEXT,
        lease_until TEXT NOT NULL DEFAULT '', next_attempt TEXT NOT NULL DEFAULT '',
        department_tab TEXT, previous_department_tab TEXT, synced_at TEXT
    )""")
    conn.execute("""CREATE TABLE IF NOT EXISTS custom_task_checklists (
        subtask_id INTEGER PRIMARY KEY REFERENCES work_order_subtasks(id) ON DELETE CASCADE,
        checklist_id INTEGER NOT NULL REFERENCES task_checklists(id) ON DELETE CASCADE
    )""")
    conn.execute("""CREATE TABLE IF NOT EXISTS work_order_custom_assignees (
        work_order_id INTEGER NOT NULL REFERENCES work_orders(sqlid) ON DELETE CASCADE,
        name TEXT NOT NULL,
        PRIMARY KEY (work_order_id, name)
    )""")
    conn.execute("""CREATE TRIGGER IF NOT EXISTS custom_task_delete_checklist
        BEFORE DELETE ON work_order_subtasks BEGIN
            DELETE FROM task_checklists WHERE id IN (
                SELECT checklist_id FROM custom_task_checklists WHERE subtask_id=OLD.id
            );
        END""")


def department_catalog(conn, *, seed=False):
    rows = {str(r["name"]).casefold(): r["id"] for r in conn.execute("SELECT id,name FROM departments")}
    result = []
    for label, aliases in DEPARTMENTS:
        dept_id = next((rows[n.casefold()] for n in (label, *aliases) if n.casefold() in rows), None)
        if dept_id is None and seed:
            conn.execute("INSERT OR IGNORE INTO departments(name,created_at) VALUES (?,?)", (label, now_iso()))
            dept_id = conn.execute("SELECT id FROM departments WHERE name=?", (label,)).fetchone()[0]
        if dept_id is not None:
            result.append({"id": dept_id, "name": label})
    return result


def initialize():
    with get_db() as conn:
        ensure_schema(conn)
        department_catalog(conn, seed=True)


def queue_work_order(conn, work_order_id):
    """Called inside the existing work-order transaction after edits and uploads."""
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='custom_tasks'").fetchone():
        return False
    meta = conn.execute("SELECT * FROM custom_tasks WHERE work_order_id=?", (work_order_id,)).fetchone()
    if not meta:
        return False
    wo = conn.execute("SELECT * FROM work_orders WHERE sqlid=?", (work_order_id,)).fetchone()
    if not wo:
        return False
    conn.execute("UPDATE custom_tasks SET revision=revision+1,next_attempt='',department_error=NULL,log_error=NULL WHERE work_order_id=?", (work_order_id,))
    if wo["task_id"]:
        assignee = conn.execute("SELECT user_id FROM work_order_assignees WHERE work_order_id=? ORDER BY user_id LIMIT 1", (work_order_id,)).fetchone()
        conn.execute("""UPDATE tasks SET title=?,description=?,status=?,priority=?,department_id=?,
            assignee_id=?,due_date=?,updated_at=?,sync_status='Syncing',version=version+1 WHERE id=?""",
            (wo["title"], wo["description"], STATUS_TO_TASK.get(wo["status"], "Not Started"),
             (wo["priority"] or "medium").capitalize(), wo["department_id"], assignee[0] if assignee else None,
             (wo["deadline"] or "")[:10] or None, now_iso(), wo["task_id"]))
        for sub in conn.execute("SELECT * FROM work_order_subtasks WHERE work_order_id=?", (work_order_id,)).fetchall():
            link = conn.execute("SELECT checklist_id FROM custom_task_checklists WHERE subtask_id=?", (sub["id"],)).fetchone()
            if link:
                conn.execute("UPDATE task_checklists SET label=?,is_completed=? WHERE id=?", (sub["title"], int(bool(sub["is_completed"])), link[0]))
            else:
                check_id = conn.execute("INSERT INTO task_checklists(task_id,label,is_completed,sort_order) VALUES (?,?,?,?)",
                    (wo["task_id"], sub["title"], int(bool(sub["is_completed"])), sub["id"])).lastrowid
                conn.execute("INSERT INTO custom_task_checklists VALUES (?,?)", (sub["id"], check_id))
    return True


def sync_state(row):
    if row["department_error"] or row["log_error"]:
        return "failed"
    return "synced" if min(row["department_version"], row["log_version"]) >= row["revision"] else "pending"


def mark_pending(conn, work_order_id: int):
    """Mark a custom task pending synchronization to Google Sheets by bumping its revision."""
    conn.execute("UPDATE custom_tasks SET revision = revision + 1, next_attempt = '' WHERE work_order_id = ?", (work_order_id,))


def _sheet_range(tab, cells):
    return "'" + tab.replace("'", "''") + "'!" + cells


def _column(index):
    result = ""
    while index:
        index, remainder = divmod(index - 1, 26)
        result = chr(65 + remainder) + result
    return result


def get_department_source_tab(department_name: str) -> str:
    """Map department name to its existing source tab in the Responsibility Tracker sheet."""
    name = (department_name or "").strip().lower()
    if name in ("ai team", "ai"):
        return "AI Team"
    # All standard TDO SOP department tasks live in "Tracker"
    return "Tracker"


def upsert_sheet(tab, values):
    """Discover header positions; add export columns without replacing existing data."""
    from services import sheets
    titles = sheets.get_sheet_titles(SPREADSHEET_ID, force_refresh=True)
    if tab not in titles:
        # Do NOT create new department tabs in the spreadsheet!
        log.warning("Sheet tab %s does not exist in spreadsheet %s; skipping without creating new tab", tab, SPREADSHEET_ID)
        return tab
    raw = sheets.read_sheet(SPREADSHEET_ID, _sheet_range(tab, "A:ZZ"))
    header_idx = next((i for i, row in enumerate(raw[:10]) if "Work Order ID" in row), None)
    if header_idx is None:
        # AI Team, Tracker, and other existing tabs have their own headers. Extend that
        # header with export columns, keeping every existing column intact.
        header_idx = next((i for i, row in enumerate(raw[:10]) if any(str(c).strip().lower() in ("task", "task / responsibility", "task name") for c in row)), 0)
    headers = list(raw[header_idx]) if len(raw) > header_idx else []
    for header in HEADERS:
        if header not in headers:
            headers.append(header)
    if not raw or headers != raw[header_idx]:
        sheets.write_sheet(SPREADSHEET_ID, _sheet_range(tab, f"A{header_idx+1}:{_column(len(headers))}{header_idx+1}"), [headers], value_input_option="RAW")
    id_col = headers.index("Work Order ID")
    matches = [(i + 1, row) for i, row in enumerate(raw) if i > header_idx and len(row) > id_col and str(row[id_col]) == str(values[1])]
    row_number, existing = matches[0] if matches else (0, [])
    output = list(existing) + [""] * max(0, len(headers) - len(existing))
    for header, value in zip(HEADERS, values):
        output[headers.index(header)] = value
    # Fill compatible legacy columns on new rows so existing readers can see
    # the task; never overwrite formulas or legacy values on existing rows.
    aliases = {
        "task": 2, "task / responsibility": 2, "task name": 2,
        "department": 4, "doers": 6, "owner": 6, "final approval": 7,
        "notes": 11, "frequency": 3, "priority": 8
    }
    for i, header in enumerate(headers):
        source = aliases.get(str(header).strip().lower())
        if source is not None and not output[i]:
            output[i] = values[source]
    if row_number:
        # Read values are formatted results, so rewriting the whole row would
        # replace unrelated formulas with their current values.
        sheets.batch_write_cells(SPREADSHEET_ID, [
            {"range": _sheet_range(tab, f"{_column(headers.index(header)+1)}{row_number}"), "values": [[value]]}
            for header, value in zip(HEADERS, values)
        ], value_input_option="RAW")
    else:
        # An append retry can duplicate a row after an ambiguous timeout. Let
        # the durable worker re-read by ID before trying again instead.
        sheets.append_sheet_rows(SPREADSHEET_ID, _sheet_range(tab, f"A{header_idx+1}:{_column(len(headers))}"), [output], value_input_option="RAW", retry_on_error=False)
    return tab


def get_department_assignees(department_name: str = "") -> list[str]:
    """Extract existing owners/doers for the department from Google Sheet and custom assignees."""
    import re
    from services.sheets import read_sheet_cached
    names = set()
    normalize = lambda value: re.sub(r"\s+", " ", str(value or "").replace("\u00a0", " ").strip()).casefold()
    dept_target = normalize(department_name)
    # W List is the UI name for the dedicated Listings SOP tab.
    if dept_target in ("w list", "listings"):
        try:
            from routes.sop_sheet import _read_tasks
            for task in _read_tasks(refresh=True):
                for item in (task, *(task.get("subtasks") or [])):
                    owner = str(item.get("owner") or "").strip()
                    if owner and normalize(owner) not in ("—", "-", "n/a", "none"):
                        names.add(owner)
        except Exception as e:
            log.warning("Could not read Listings SOP assignees: %s", e)
    # 1. Read from Tracker tab
    try:
        raw = read_sheet_cached(SPREADSHEET_ID, "Tracker!A1:ZZ500", ttl=300)
        if len(raw) >= 5:
            headers = [normalize(h) for h in raw[4]]
            col_dept = next((i for i, h in enumerate(headers) if "department" in h or h in ("dept", "team")), 6)
            col_owner = next((i for i, h in enumerate(headers) if "owner" in h or "final approval" in h or "approver" in h), 2)
            col_doer = next((i for i, h in enumerate(headers) if "doer" in h or "assignee" in h or "assigned to" in h), 3)

            for row in raw[5:]:
                row_dept = normalize(row[col_dept]) if col_dept < len(row) else ""
                if dept_target and dept_target != "all" and row_dept != dept_target:
                    continue
                for col in (col_owner, col_doer):
                    if col < len(row):
                        val = str(row[col] or "").strip()
                        if val and normalize(val) not in ("—", "-", "n/a", "none"):
                            for part in re.split(r"[/,&]|\band\b", val):
                                clean_name = part.strip()
                                if clean_name and len(clean_name) > 1 and not clean_name.startswith("http"):
                                    names.add(clean_name)
    except Exception as e:
        log.warning("Could not read department assignees from Tracker: %s", e)

    # 2. If department is AI Team, also read AI Team tab
    if dept_target in ("ai team", "ai", "", "all"):
        try:
            raw_ai = read_sheet_cached(SPREADSHEET_ID, "AI Team!A1:ZZ500", ttl=300)
            if len(raw_ai) >= 2:
                for row in raw_ai[1:]:
                    for cell in row[:5]:
                        val = str(cell or "").strip()
                        if val and ("@" in val or (len(val) > 2 and " " in val and not val.startswith("http"))):
                            names.add(val)
        except Exception:
            pass

    # 3. Read saved custom assignees for this department from SQLite
    try:
        with get_db() as conn:
            query = """
                SELECT DISTINCT ca.name FROM work_order_custom_assignees ca
                JOIN work_orders w ON w.sqlid = ca.work_order_id
                JOIN departments d ON d.id = w.department_id
            """
            params = ()
            if dept_target and dept_target != "all":
                query += " WHERE lower(d.name) = ?"
                params = (dept_target,)
            for row in conn.execute(query, params).fetchall():
                cname = str(row[0] or "").strip()
                if cname:
                    names.add(cname)
    except Exception as e:
        log.warning("Could not read custom assignees from DB: %s", e)

    # 4. Include users mapped to this department in DB if any
    try:
        with get_db() as conn:
            u_query = """
                SELECT DISTINCT u.name FROM users u
                JOIN departments d ON d.id = u.department_id
            """
            u_params = ()
            if dept_target and dept_target != "all":
                u_query += " WHERE lower(d.name) = ?"
                u_params = (dept_target,)
            for row in conn.execute(u_query, u_params).fetchall():
                uname = str(row[0] or "").strip()
                if uname:
                    names.add(uname)
    except Exception:
        pass

    return sorted(names, key=lambda s: s.casefold())


def _export_values(wo, meta, assignees, subtasks, attachments, users, custom_assignees=None):
    links = {"images": [], "videos": [], "references": []}
    for item in attachments:
        name = str(item.get("filename") or "").lower()
        path = str(item.get("file_path") or "")
        kind = "images" if "image" in name or name.endswith((".png", ".jpg", ".jpeg", ".webp", ".gif")) else "videos" if "video" in name or name.endswith((".mp4", ".mov", ".webm")) else "references"
        if path:
            links[kind].append(path)
    details = wo.get("description") or ""
    if meta["workflow"] == "hourly":
        details += f"\nExpected hours: {meta['expected_hours']:g}"
    elif meta["workflow"] == "repeated":
        details += f"\nOccurrence: {meta['recurrence']}"
    elif meta["workflow"] == "multi":
        details += f"\nOutputs: {wo.get('amount_done') or 0:g} / {meta['output_target']}"
    assignee_names = [users.get(uid, {}).get("name", f"User #{uid}") for uid in assignees]
    if custom_assignees:
        for cname in custom_assignees:
            if cname and cname not in assignee_names:
                assignee_names.append(cname)
    return [wo["created_at"], wo["display_id"], wo["title"], WORKFLOWS[meta["workflow"]], meta["department_name"], wo.get("imported_from") or "",
        ", ".join(assignee_names), users.get(wo["created_by"], {}).get("name", ""),
        (wo["priority"] or "medium").capitalize(), STATUS_TO_TASK.get(wo["status"], wo["status"]), wo.get("deadline") or "", details,
        "\n".join(f"{'[x]' if sub['is_completed'] else '[ ]'} {sub['title']}" for sub in subtasks),
        "\n".join(links["images"]), "\n".join(links["videos"]), "\n".join(links["references"])]


def process_pending(limit=8):
    """Recoverable jobs; no database transaction is held during network calls."""
    with get_db() as conn:
        pending = [r[0] for r in conn.execute("""SELECT c.work_order_id FROM custom_tasks c JOIN work_orders w ON w.sqlid=c.work_order_id
            WHERE (c.department_version<c.revision OR c.log_version<c.revision) AND c.next_attempt<=? AND c.lease_until<=?
            ORDER BY c.work_order_id LIMIT ?""", (now_iso(), now_iso(), limit))]
    if not pending:
        return
    users = task_directory.user_map()
    for wo_id in pending:
        with get_db() as conn:
            lease = (datetime.now(timezone.utc) + timedelta(minutes=10)).isoformat()
            if conn.execute("UPDATE custom_tasks SET lease_until=? WHERE work_order_id=? AND lease_until<=?", (lease, wo_id, now_iso())).rowcount != 1:
                continue
            meta = dict(conn.execute("SELECT * FROM custom_tasks WHERE work_order_id=?", (wo_id,)).fetchone())
            wo = dict(conn.execute("SELECT * FROM work_orders WHERE sqlid=?", (wo_id,)).fetchone())
            assignees = [r[0] for r in conn.execute("SELECT user_id FROM work_order_assignees WHERE work_order_id=?", (wo_id,))]
            custom_assignees = [r[0] for r in conn.execute("SELECT name FROM work_order_custom_assignees WHERE work_order_id=?", (wo_id,))]
            subtasks = [dict(r) for r in conn.execute("SELECT * FROM work_order_subtasks WHERE work_order_id=? ORDER BY id", (wo_id,))]
            attachments = [dict(r) for r in conn.execute("SELECT * FROM work_order_attachments WHERE work_order_id=?", (wo_id,))]
        values = _export_values(wo, meta, assignees, subtasks, attachments, users, custom_assignees)
        dept_tab = get_department_source_tab(meta["department_name"])
        for destination, tab in (("department", dept_tab), ("log", "Track Logs")):
            if meta[f"{destination}_version"] >= meta["revision"]:
                continue
            try:
                upsert_sheet(tab, values)
                with get_db() as conn:
                    conn.execute(f"UPDATE custom_tasks SET {destination}_version=?,{destination}_error=NULL,department_tab=?,synced_at=? WHERE work_order_id=?", (meta["revision"], dept_tab, now_iso(), wo_id))
            except Exception:
                log.exception("Created task %s: %s worksheet sync failed", wo_id, destination)
                with get_db() as conn:
                    conn.execute(f"UPDATE custom_tasks SET {destination}_error=? WHERE work_order_id=?", ("Could not sync this worksheet. Retry when the sheet connection is available.", wo_id))
        with get_db() as conn:
            state = dict(conn.execute("SELECT * FROM custom_tasks WHERE work_order_id=?", (wo_id,)).fetchone())
            failed = sync_state(state) == "failed"
            retry_at = (datetime.now(timezone.utc) + timedelta(minutes=1)).isoformat() if failed else ""
            conn.execute("UPDATE custom_tasks SET lease_until='',next_attempt=? WHERE work_order_id=?", (retry_at, wo_id))
            conn.execute("UPDATE tasks SET sync_status=?,last_sync_time=? WHERE id=?", ("Sync Failed" if failed else "Synced" if sync_state(state) == "synced" else "Syncing", now_iso(), wo.get("task_id")))

