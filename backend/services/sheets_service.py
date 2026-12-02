"""
Google Sheets Service — Live sync for Task Sheet module.

Reads and writes directly to the Google Sheet:
  Spreadsheet: 1eK2MzS4OIKFabK1x-5R1eFpLya_mrVbubauOf6OUyN4
  Tab:         Master (gid=390992296)
  Data rows:   Row 4 onwards (row 1=title, row 2=instructions, row 3=headers)

Auth: service_account.json (tdo-ops@email-agent-491107.iam.gserviceaccount.com)

Row layout (columns A–H):
  A: Task ID   B: Assigned To   C: Task Description   D: Deadline
  E: Priority  F: Status        G: Manager Notes       H: Employee Notes
"""
from __future__ import annotations

import threading
from datetime import datetime
from typing import Optional

from config import settings

_sheets_lock = threading.Lock()
_service     = None   # Cached Google Sheets service


SPREADSHEET_ID  = "1eK2MzS4OIKFabK1x-5R1eFpLya_mrVbubauOf6OUyN4"
SHEET_NAME      = "Master"                        # Tab name
DATA_START_ROW  = 4                               # First data row (1-indexed)
RANGE_READ      = f"{SHEET_NAME}!A4:H"           # All data rows, all 8 columns
RANGE_FULL      = f"{SHEET_NAME}!A:H"


# ── Auth ─────────────────────────────────────────────────────────────────────

def _get_service():
    """Return a cached (or freshly built) Google Sheets v4 service."""
    global _service
    if _service is not None:
        return _service
    with _sheets_lock:
        if _service is not None:
            return _service
        try:
            from google.oauth2 import service_account
            from googleapiclient.discovery import build
            creds = service_account.Credentials.from_service_account_file(
                settings.GOOGLE_SERVICE_ACCOUNT_JSON,
                scopes=["https://www.googleapis.com/auth/spreadsheets"],
            )
            _service = build("sheets", "v4", credentials=creds, cache_discovery=False)
            print("[Sheets] Google Sheets API connected")
        except Exception as e:
            print(f"[Sheets] ERROR building service: {e}")
            raise
    return _service


# ── Helpers ───────────────────────────────────────────────────────────────────

def _row_to_task(row: list, sheet_row: int) -> dict:
    """Convert a raw sheet row (list of cell values) to a task dict."""
    def _get(r, i): return r[i].strip() if i < len(r) and r[i] else None

    return {
        "sheet_row":        sheet_row,
        "display_id":       _get(row, 0) or "",
        "assigned_to_name": _get(row, 1),
        "task_description": _get(row, 2) or "",
        "deadline":         _get(row, 3),
        "priority":         _get(row, 4) or "Medium",
        "status":           _get(row, 5) or "Not Started",
        "manager_notes":    _get(row, 6),
        "employee_notes":   _get(row, 7),
    }


def _next_task_id(tasks: list[dict]) -> str:
    """Generate the next T-NNN display ID."""
    existing_nums = []
    for t in tasks:
        did = t.get("display_id", "")
        if did.startswith("T-"):
            try:
                existing_nums.append(int(did[2:]))
            except ValueError:
                pass
    next_num = max(existing_nums, default=0) + 1
    return f"T-{next_num:03d}"


# ── Read ──────────────────────────────────────────────────────────────────────

def read_tasks(
    status:      Optional[str] = None,
    priority:    Optional[str] = None,
    search:      Optional[str] = None,
) -> list[dict]:
    """
    Read all data rows from the Master sheet.
    Returns list of task dicts. Empty rows (no Task ID) are skipped.
    Optional filters applied in memory.
    """
    service = _get_service()
    result = service.spreadsheets().values().get(
        spreadsheetId=SPREADSHEET_ID,
        range=RANGE_READ,
    ).execute()

    raw_rows = result.get("values", [])
    tasks = []
    for i, row in enumerate(raw_rows):
        if not row or not row[0]:          # skip empty rows
            continue
        sheet_row = DATA_START_ROW + i     # actual 1-indexed row in sheet
        task = _row_to_task(row, sheet_row)
        tasks.append(task)

    # Apply filters
    if status:
        tasks = [t for t in tasks if t["status"] == status]
    if priority:
        tasks = [t for t in tasks if t["priority"] == priority]
    if search:
        q = search.lower()
        tasks = [t for t in tasks
                 if q in (t["task_description"] or "").lower()
                 or q in (t["manager_notes"]    or "").lower()
                 or q in (t["employee_notes"]   or "").lower()
                 or q in (t["assigned_to_name"] or "").lower()]

    return tasks


def read_stats() -> dict:
    """Return aggregated counts for the stats KPI tiles."""
    tasks = read_tasks()
    return {
        "total":               len(tasks),
        "not_started":         sum(1 for t in tasks if t["status"] == "Not Started"),
        "in_progress":         sum(1 for t in tasks if t["status"] == "In Progress"),
        "completed":           sum(1 for t in tasks if t["status"] == "Completed"),
        "high_priority_open":  sum(1 for t in tasks if t["priority"] == "High" and t["status"] != "Completed"),
    }


# ── Write ─────────────────────────────────────────────────────────────────────

def append_task(
    task_description: str,
    assigned_to_name: str = "",
    deadline:         str = "",
    priority:         str = "Medium",
    status:           str = "Not Started",
    manager_notes:    str = "",
) -> dict:
    """
    Append a new row to the Master sheet and return the created task.
    The row is appended after the last non-empty row.
    """
    service = _get_service()

    # Generate next display ID
    all_tasks = read_tasks()
    display_id = _next_task_id(all_tasks)

    new_row = [
        display_id,
        assigned_to_name,
        task_description,
        deadline or "",
        priority,
        status,
        manager_notes or "",
        "",              # employee_notes — starts empty
    ]

    service.spreadsheets().values().append(
        spreadsheetId=SPREADSHEET_ID,
        range=RANGE_FULL,
        valueInputOption="USER_ENTERED",
        insertDataOption="INSERT_ROWS",
        body={"values": [new_row]},
    ).execute()

    print(f"[Sheets] Appended {display_id} to row (auto)")

    # Re-read to get the actual sheet_row
    updated = read_tasks()
    for t in updated:
        if t["display_id"] == display_id:
            return t
    # Fallback
    return _row_to_task(new_row, len(updated) + DATA_START_ROW - 1)


def update_task_row(sheet_row: int, updates: dict) -> dict:
    """
    Update specific columns in an existing row.
    `sheet_row` is the 1-indexed row number in the spreadsheet.
    `updates` is a dict of field names → new values.

    Mapping:
      task_description  → col C (index 2)
      assigned_to_name  → col B (index 1)
      deadline          → col D (index 3)
      priority          → col E (index 4)
      status            → col F (index 5)
      manager_notes     → col G (index 6)
      employee_notes    → col H (index 7)
    """
    service = _get_service()

    COL_MAP = {
        "assigned_to_name": 1,
        "task_description": 2,
        "deadline":         3,
        "priority":         4,
        "status":           5,
        "manager_notes":    6,
        "employee_notes":   7,
    }
    COL_LETTERS = ["A","B","C","D","E","F","G","H"]

    data = []
    for field, col_idx in COL_MAP.items():
        if field in updates:
            cell = f"{SHEET_NAME}!{COL_LETTERS[col_idx]}{sheet_row}"
            data.append({
                "range":  cell,
                "values": [[updates[field] or ""]],
            })

    if not data:
        return {}

    service.spreadsheets().values().batchUpdate(
        spreadsheetId=SPREADSHEET_ID,
        body={"valueInputOption": "USER_ENTERED", "data": data},
    ).execute()

    print(f"[Sheets] Updated row {sheet_row}: {list(updates.keys())}")

    # Return updated task
    all_tasks = read_tasks()
    for t in all_tasks:
        if t["sheet_row"] == sheet_row:
            return t
    return {}


def delete_task_row(sheet_row: int) -> bool:
    """
    Delete a row from the sheet by row number.
    This physically removes the row (rows below shift up).
    """
    service = _get_service()
    # sheet_row is 1-indexed; batchUpdate uses 0-indexed
    service.spreadsheets().batchUpdate(
        spreadsheetId=SPREADSHEET_ID,
        body={
            "requests": [{
                "deleteDimension": {
                    "range": {
                        "sheetId":    390992296,
                        "dimension":  "ROWS",
                        "startIndex": sheet_row - 1,   # 0-indexed
                        "endIndex":   sheet_row,        # exclusive
                    }
                }
            }]
        },
    ).execute()
    print(f"[Sheets] Deleted row {sheet_row}")
    return True


# ── Push / Pull — Employee Sheets ─────────────────────────────────────────────
# Employee sheets are separate TABS in the same spreadsheet, one per employee.
# Tab name = employee's name (e.g. "Abhishek Singh", "Keshav")
# Columns: Task ID | Task Description | Deadline | Priority | Status | Manager Notes | Employee Notes

_EMP_HEADERS = ["Task ID", "Task Description", "Deadline", "Priority",
                "Status", "Manager Notes", "Employee Notes"]


def _get_or_create_sheet(service, title: str) -> int:
    """Return the sheetId of a tab named `title`, creating it if it doesn't exist."""
    meta = service.spreadsheets().get(spreadsheetId=SPREADSHEET_ID).execute()
    for s in meta.get("sheets", []):
        if s["properties"]["title"] == title:
            return s["properties"]["sheetId"]

    # Create the tab
    resp = service.spreadsheets().batchUpdate(
        spreadsheetId=SPREADSHEET_ID,
        body={"requests": [{"addSheet": {"properties": {"title": title}}}]},
    ).execute()
    return resp["replies"][0]["addSheet"]["properties"]["sheetId"]


def push_to_employees() -> dict:
    """
    Push tasks from Master sheet to individual employee tabs.

    For each unique employee in the Master sheet:
      1. Create (or clear) a tab named after them
      2. Write a header row + their assigned tasks

    Returns: {employee_name: task_count, ...}
    """
    service = _get_service()
    tasks   = read_tasks()

    # Group tasks by employee
    by_employee: dict[str, list[dict]] = {}
    for t in tasks:
        name = (t.get("assigned_to_name") or "").strip()
        if name:
            by_employee.setdefault(name, []).append(t)

    results: dict[str, int] = {}

    for emp_name, emp_tasks in by_employee.items():
        sheet_id = _get_or_create_sheet(service, emp_name)
        tab_range = f"{emp_name}!A1"

        # Build rows: title + blank + headers + data
        rows = [
            [f"TASKS FOR {emp_name.upper()}"],
            [],
            _EMP_HEADERS,
        ]
        for t in emp_tasks:
            rows.append([
                t["display_id"],
                t["task_description"],
                t["deadline"] or "",
                t["priority"],
                t["status"],
                t["manager_notes"] or "",
                t["employee_notes"] or "",
            ])

        # Clear existing content then write
        service.spreadsheets().values().clear(
            spreadsheetId=SPREADSHEET_ID,
            range=f"{emp_name}!A1:Z",
        ).execute()
        service.spreadsheets().values().update(
            spreadsheetId=SPREADSHEET_ID,
            range=tab_range,
            valueInputOption="USER_ENTERED",
            body={"values": rows},
        ).execute()

        results[emp_name] = len(emp_tasks)
        print(f"[Sheets/Push] {emp_name}: {len(emp_tasks)} tasks written")

    print(f"[Sheets/Push] Done — {len(results)} employee sheets updated")
    return results


def pull_from_employees() -> dict:
    """
    Pull status + employee notes updates from individual employee tabs back to Master.

    For each employee tab:
      1. Read their tasks (Task ID, Status, Employee Notes)
      2. Find the matching row in Master by Task ID
      3. If Status or Employee Notes changed, update Master
    Returns: {task_id: {"status": ..., "employee_notes": ...}, ...} for updated tasks
    """
    service  = _get_service()
    master   = read_tasks()                           # current Master snapshot
    master_by_id = {t["display_id"]: t for t in master}

    meta = service.spreadsheets().get(spreadsheetId=SPREADSHEET_ID).execute()
    emp_tabs = [
        s["properties"]["title"]
        for s in meta.get("sheets", [])
        if s["properties"]["title"] not in ("Master", "Sheet1")
           and s["properties"]["sheetId"] != 390992296
    ]

    updated: dict[str, dict] = {}

    for tab_name in emp_tabs:
        result = service.spreadsheets().values().get(
            spreadsheetId=SPREADSHEET_ID,
            range=f"{tab_name}!A1:G",
        ).execute()
        rows = result.get("values", [])

        header_row_idx = None
        for i, row in enumerate(rows):
            if row and row[0] == "Task ID":
                header_row_idx = i
                break
        if header_row_idx is None:
            continue

        for row in rows[header_row_idx + 1:]:
            if not row or not row[0]:
                continue
            task_id       = str(row[0]).strip()
            new_status    = str(row[4]).strip() if len(row) > 4 else ""
            new_emp_notes = str(row[6]).strip() if len(row) > 6 else ""

            master_task = master_by_id.get(task_id)
            if not master_task:
                continue

            old_status    = (master_task.get("status")         or "").strip()
            old_emp_notes = (master_task.get("employee_notes") or "").strip()

            changes: dict[str, str] = {}
            if new_status    and new_status    != old_status:
                changes["status"]         = new_status
            if new_emp_notes and new_emp_notes != old_emp_notes:
                changes["employee_notes"] = new_emp_notes

            if changes:
                update_task_row(master_task["sheet_row"], changes)
                updated[task_id] = changes
                print(f"[Sheets/Pull] {task_id}: updated {list(changes.keys())}")

    print(f"[Sheets/Pull] Done — {len(updated)} tasks updated in Master")
    return updated


def update_task_row(sheet_row: int, updates: dict) -> dict:
    """
    Update specific columns in an existing row.
    `sheet_row` is the 1-indexed row number in the spreadsheet.
    `updates` is a dict of field names → new values.

    Mapping:
      task_description  → col C (index 2)
      assigned_to_name  → col B (index 1)
      deadline          → col D (index 3)
      priority          → col E (index 4)
      status            → col F (index 5)
      manager_notes     → col G (index 6)
      employee_notes    → col H (index 7)
    """
    service = _get_service()

    COL_MAP = {
        "assigned_to_name": 1,
        "task_description": 2,
        "deadline":         3,
        "priority":         4,
        "status":           5,
        "manager_notes":    6,
        "employee_notes":   7,
    }
    COL_LETTERS = ["A","B","C","D","E","F","G","H"]

    data = []
    for field, col_idx in COL_MAP.items():
        if field in updates:
            cell = f"{SHEET_NAME}!{COL_LETTERS[col_idx]}{sheet_row}"
            data.append({
                "range":  cell,
                "values": [[updates[field] or ""]],
            })

    if not data:
        return {}

    service.spreadsheets().values().batchUpdate(
        spreadsheetId=SPREADSHEET_ID,
        body={"valueInputOption": "USER_ENTERED", "data": data},
    ).execute()

    print(f"[Sheets] Updated row {sheet_row}: {list(updates.keys())}")

    # Return updated task
    all_tasks = read_tasks()
    for t in all_tasks:
        if t["sheet_row"] == sheet_row:
            return t
    return {}


def delete_task_row(sheet_row: int) -> bool:
    """
    Delete a row from the sheet by row number.
    This physically removes the row (rows below shift up).
    """
    service = _get_service()
    # sheet_row is 1-indexed; batchUpdate uses 0-indexed
    service.spreadsheets().batchUpdate(
        spreadsheetId=SPREADSHEET_ID,
        body={
            "requests": [{
                "deleteDimension": {
                    "range": {
                        "sheetId":    390992296,
                        "dimension":  "ROWS",
                        "startIndex": sheet_row - 1,   # 0-indexed
                        "endIndex":   sheet_row,        # exclusive
                    }
                }
            }]
        },
    ).execute()
    print(f"[Sheets] Deleted row {sheet_row}")
    return True


# ── Push / Pull — Employee Sheets ─────────────────────────────────────────────
# Employee sheets are separate TABS in the same spreadsheet, one per employee.
# Tab name = employee's name (e.g. "Abhishek Singh", "Keshav")
# Columns: Task ID | Task Description | Deadline | Priority | Status | Manager Notes | Employee Notes

_EMP_HEADERS = ["Task ID", "Task Description", "Deadline", "Priority",
                "Status", "Manager Notes", "Employee Notes"]


def _get_or_create_sheet(service, title: str) -> int:
    """Return the sheetId of a tab named `title`, creating it if it doesn't exist."""
    meta = service.spreadsheets().get(spreadsheetId=SPREADSHEET_ID).execute()
    for s in meta.get("sheets", []):
        if s["properties"]["title"] == title:
            return s["properties"]["sheetId"]

    # Create the tab
    resp = service.spreadsheets().batchUpdate(
        spreadsheetId=SPREADSHEET_ID,
        body={"requests": [{"addSheet": {"properties": {"title": title}}}]},
    ).execute()
    return resp["replies"][0]["addSheet"]["properties"]["sheetId"]


def push_to_employees() -> dict:
    """
    Push tasks from Master sheet to individual employee tabs.

    For each unique employee in the Master sheet:
      1. Create (or clear) a tab named after them
      2. Write a header row + their assigned tasks

    Returns: {employee_name: task_count, ...}
    """
    service = _get_service()
    tasks   = read_tasks()

    # Group tasks by employee
    by_employee: dict[str, list[dict]] = {}
    for t in tasks:
        name = (t.get("assigned_to_name") or "").strip()
        if name:
            by_employee.setdefault(name, []).append(t)

    results: dict[str, int] = {}

    for emp_name, emp_tasks in by_employee.items():
        sheet_id = _get_or_create_sheet(service, emp_name)
        tab_range = f"{emp_name}!A1"

        # Build rows: title + blank + headers + data
        rows = [
            [f"TASKS FOR {emp_name.upper()}"],
            [],
            _EMP_HEADERS,
        ]
        for t in emp_tasks:
            rows.append([
                t["display_id"],
                t["task_description"],
                t["deadline"] or "",
                t["priority"],
                t["status"],
                t["manager_notes"] or "",
                t["employee_notes"] or "",
            ])

        # Clear existing content then write
        service.spreadsheets().values().clear(
            spreadsheetId=SPREADSHEET_ID,
            range=f"{emp_name}!A1:Z",
        ).execute()
        service.spreadsheets().values().update(
            spreadsheetId=SPREADSHEET_ID,
            range=tab_range,
            valueInputOption="USER_ENTERED",
            body={"values": rows},
        ).execute()

        results[emp_name] = len(emp_tasks)
        print(f"[Sheets/Push] {emp_name}: {len(emp_tasks)} tasks written")

    print(f"[Sheets/Push] Done — {len(results)} employee sheets updated")
    return results


def pull_from_employees() -> dict:
    """
    Pull status + employee notes updates from individual employee tabs back to Master.

    For each employee tab:
      1. Read their tasks (Task ID, Status, Employee Notes)
      2. Find the matching row in Master by Task ID
      3. If Status or Employee Notes changed, update Master

    Returns: {task_id: {"status": ..., "employee_notes": ...}, ...} for updated tasks
    """
    service  = _get_service()
    master   = read_tasks()                           # current Master snapshot
    master_by_id = {t["display_id"]: t for t in master}

    # Get all employee tab names (all tabs except Master and Sheet1)
    meta = service.spreadsheets().get(spreadsheetId=SPREADSHEET_ID).execute()
    emp_tabs = [
        s["properties"]["title"]
        for s in meta.get("sheets", [])
        if s["properties"]["title"] not in ("Master", "Sheet1")
           and s["properties"]["sheetId"] != 390992296
    ]

    updated: dict[str, dict] = {}

    for tab_name in emp_tabs:
        result = service.spreadsheets().values().get(
            spreadsheetId=SPREADSHEET_ID,
            range=f"{tab_name}!A1:G",
        ).execute()
        rows = result.get("values", [])

        # Find the header row (row containing "Task ID")
        header_row_idx = None
        for i, row in enumerate(rows):
            if row and row[0] == "Task ID":
                header_row_idx = i
                break
        if header_row_idx is None:
            continue

        # Data rows start after header
        for row in rows[header_row_idx + 1:]:
            if not row or not row[0]:
                continue
            task_id       = str(row[0]).strip()
            new_status    = str(row[4]).strip() if len(row) > 4 else ""
            new_emp_notes = str(row[6]).strip() if len(row) > 6 else ""

            master_task = master_by_id.get(task_id)
            if not master_task:
                continue

            # Check if anything changed
            old_status    = (master_task.get("status")         or "").strip()
            old_emp_notes = (master_task.get("employee_notes") or "").strip()

            changes: dict[str, str] = {}
            if new_status    and new_status    != old_status:
                changes["status"]         = new_status
            if new_emp_notes and new_emp_notes != old_emp_notes:
                changes["employee_notes"] = new_emp_notes

            if changes:
                update_task_row(master_task["sheet_row"], changes)
                updated[task_id] = changes
                print(f"[Sheets/Pull] {task_id}: updated {list(changes.keys())}")

    print(f"[Sheets/Pull] Done — {len(updated)} tasks updated in Master")
    return updated


def full_sync() -> dict:
    """Push to all employee sheets, then pull updates back to Master."""
    push_result = push_to_employees()
    pull_result = pull_from_employees()
    return {"pushed": push_result, "pulled": pull_result}


TRACK_LOGS_SPREADSHEET_ID = "13KWMKyjnCAIbeZ72bWp2R8mJl5xcTdLrl9pm1mdv8Po"
TRACK_LOGS_TAB_NAME = "Track Logs"

def log_work_order_to_google_sheet(wo_data: dict):
    """
    Appends a created work order row with all 16 complete columns to the 'Track Logs' tab of Google Sheet.
    Creates or updates the header row in 'Track Logs'.
    """
    try:
        service = _get_service()
        if not service:
            print("[TrackLogs] Google Sheets service unavailable")
            return

        # 1. Fetch metadata to check if 'Track Logs' tab exists
        meta = service.spreadsheets().get(spreadsheetId=TRACK_LOGS_SPREADSHEET_ID).execute()
        sheets = meta.get("sheets", [])
        sheet_titles = [s["properties"]["title"] for s in sheets]

        if TRACK_LOGS_TAB_NAME not in sheet_titles:
            # Create 'Track Logs' tab
            req = {
                "addSheet": {
                    "properties": {
                        "title": TRACK_LOGS_TAB_NAME
                    }
                }
            }
            service.spreadsheets().batchUpdate(
                spreadsheetId=TRACK_LOGS_SPREADSHEET_ID,
                body={"requests": [req]}
            ).execute()

        # Always update header row to 16 complete columns
        headers = [
            "Created At", "Work Order ID", "Task Title", "Workflow Type",
            "Department", "Style", "Assignees", "Created By", "Priority",
            "Status", "Deadline", "Description", "Subtasks",
            "Image Links", "Video Links", "Reference Links"
        ]
        service.spreadsheets().values().update(
            spreadsheetId=TRACK_LOGS_SPREADSHEET_ID,
            range=f"'{TRACK_LOGS_TAB_NAME}'!A1:P1",
            valueInputOption="USER_ENTERED",
            body={"values": [headers]}
        ).execute()

        # Format values to append
        now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        display_id = str(wo_data.get("display_id") or f"WO-{wo_data.get('id', 0):03d}")
        title = str(wo_data.get("title") or "")
        workflow_type = str(wo_data.get("workflow_type") or "Hourly task").capitalize()

        # Resolve department name if missing
        dept_name = str(wo_data.get("department_name") or wo_data.get("department") or "")
        if not dept_name and wo_data.get("department_id"):
            try:
                from database import get_db
                with get_db() as conn:
                    row = conn.execute("SELECT name FROM departments WHERE id = ?", (wo_data["department_id"],)).fetchone()
                    if row:
                        dept_name = row["name"]
            except Exception:
                pass

        style = str(wo_data.get("imported_from") or wo_data.get("style") or "")

        assignees_list = wo_data.get("assignees") or []
        assignee_names = ", ".join([a.get("name", "") if isinstance(a, dict) else str(a) for a in assignees_list])
        created_by_name = str(wo_data.get("created_by_name") or "Admin")

        priority = str(wo_data.get("priority") or "medium").capitalize()
        status = str(wo_data.get("status") or "open").replace("_", " ").capitalize()
        deadline = str(wo_data.get("deadline") or "")
        description = str(wo_data.get("description") or "")

        # Format subtasks list
        subtasks_raw = wo_data.get("subtasks") or []
        subtasks_str = "\n".join([
            f"#{i+1} {st.get('title', '')} ({st.get('status', 'open')})"
            for i, st in enumerate(subtasks_raw)
        ]) if subtasks_raw else ""

        image_links = ", ".join(wo_data.get("images") or [])
        video_links = ", ".join(wo_data.get("videos") or [])
        reference_links = ", ".join(wo_data.get("reference_links") or [])

        row_values = [
            now_str, display_id, title, workflow_type,
            dept_name, style, assignee_names, created_by_name,
            priority, status, deadline, description, subtasks_str,
            image_links, video_links, reference_links
        ]

        service.spreadsheets().values().append(
            spreadsheetId=TRACK_LOGS_SPREADSHEET_ID,
            range=f"'{TRACK_LOGS_TAB_NAME}'!A:P",
            valueInputOption="USER_ENTERED",
            insertDataOption="INSERT_ROWS",
            body={"values": [row_values]}
        ).execute()

        print(f"[TrackLogs] Appended {display_id} ('{title}') with full 16 columns to {TRACK_LOGS_TAB_NAME} tab in Google Sheet")
    except Exception as e:
        print(f"[TrackLogs] Error logging work order to Google Sheet: {e}")
