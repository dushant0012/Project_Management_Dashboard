# Loaded with the other parts of this package. Names defined above are shared.
"""
TDO SOP â€” Responsibility Tracker dashboard.

Reads the "TDO Responsibility Tracker" Google Sheet and serves it with
role-based department filtering.  Admins can also write cell updates
back to the sheet (day-column checkboxes, notes, etc.).
"""
import json
import threading
import logging
import sqlite3
from datetime import date as date_type, datetime, timedelta
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Path, Query
from pydantic import BaseModel
from typing import Literal, Optional

from auth import get_current_user, require_admin, require_section
from database import app_tables_exist, get_db, get_user_db, remember_app_tables
from routes.sop_sheet import _enforce_sop_feature
import authz
from services.sop_call_report import SopCallReport, build_call_report
from services.sop_oos_tracking import OosReport, OosSaved, OosUpdate

router = APIRouter(
    prefix="/api/tdo-sop",
    tags=["TDO SOP"],
    dependencies=[Depends(authz.require_permission(authz.SOP_VIEW))],
)

# Google Sheet coordinates
SPREADSHEET_ID = "13KWMKyjnCAIbeZ72bWp2R8mJl5xcTdLrl9pm1mdv8Po"
SHEET_TAB = "Tracker"
COL_LIMIT = "O"  # 15 columns (A-O)
MAX_ROWS = 500

# Column indices (0-based) in the raw sheet; row 5 is the header row.
COL_TASK = 1
COL_OWNER = 2  # Now "Final Approval"
COL_DEPARTMENT = 6
COL_FREQUENCY = 7


def _col_letter(index: int) -> str:
    """Convert a 0-based column index to an A1-notation column letter."""
    result = ""
    i = index
    while True:
        result = chr(65 + i % 26) + result
        i = i // 26 - 1
        if i < 0:
            break
    return result


def _get_user_department(user: dict) -> Optional[str]:
    """Resolve the user's department name from their department_id."""
    dept_id = user.get("department_id")
    if not dept_id:
        return None
    try:
        with get_db() as conn:
            row = conn.execute(
                "SELECT name FROM departments WHERE id = ?", (dept_id,)
            ).fetchone()
            return row["name"] if row else None
    except Exception as e:
        print(f"Error fetching department: {e}")
        return None


def _ensure_tracker_checkbox_table() -> None:
    """Create the local manual tick table used by the main Tracker view.

    The existence check is a read. CREATE TABLE takes the write lock even when
    the table is already there, so a page load must not run it every time.
    """
    if app_tables_exist(None, "tdo_sop_checkbox"):
        return
    with get_db(write=True) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS tdo_sop_checkbox (
                sheet_row  INTEGER NOT NULL,
                col_index  INTEGER NOT NULL,
                checked    INTEGER NOT NULL DEFAULT 0,
                updated_by TEXT,
                updated_at TEXT DEFAULT (datetime('now')),
                PRIMARY KEY (sheet_row, col_index)
            )
            """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_tdo_sop_checkbox_row ON tdo_sop_checkbox(sheet_row)"
        )
    remember_app_tables(None, "tdo_sop_checkbox")


def _tracker_checkbox_map() -> dict[tuple[int, int], bool]:
    _ensure_tracker_checkbox_table()
    with get_db() as conn:
        rows = conn.execute(
            "SELECT sheet_row, col_index, checked FROM tdo_sop_checkbox"
        ).fetchall()
    return {
        (int(row["sheet_row"]), int(row["col_index"])): bool(row["checked"])
        for row in rows
    }


def _ensure_tracker_snapshot_tables() -> None:
    """Create the Tracker sheet copy. A page load must not take the write lock once it exists."""
    if app_tables_exist(None, "tdo_sop_tracker_sync", "tdo_sop_tracker_row"):
        return
    with get_db(write=True) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS tdo_sop_tracker_sync (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                spreadsheet_id TEXT NOT NULL,
                headers_json TEXT NOT NULL,
                synced_at TEXT NOT NULL,
                synced_by TEXT
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS tdo_sop_tracker_row (
                sheet_row INTEGER PRIMARY KEY,
                values_json TEXT NOT NULL
            )
            """
        )
    remember_app_tables(None, "tdo_sop_tracker_sync", "tdo_sop_tracker_row")


def _snapshot_rows_from_raw(raw: list) -> tuple[list, list[dict]]:
    """Turn a Tracker grid into headers plus one stored row per filled sheet row."""
    if len(raw) < 5:
        return [], []
    headers = list(raw[4])
    num_cols = max(len(headers), 15)
    stored = []
    for idx, values in enumerate(raw[5:], start=6):
        padded = list(values) + [""] * max(0, num_cols - len(values))
        padded = padded[:num_cols]
        if not any(str(cell).strip() for cell in padded):
            continue
        stored.append({"sheet_row": idx, "values": padded})
    return headers, stored


def _load_tracker_snapshot() -> Optional[tuple[list, list[dict], str]]:
    """Return the saved Tracker, or None when nobody has synced it yet."""
    _ensure_tracker_snapshot_tables()
    with get_db() as conn:
        meta = conn.execute(
            "SELECT headers_json, synced_at FROM tdo_sop_tracker_sync WHERE id = 1"
        ).fetchone()
        if not meta:
            return None
        rows = conn.execute(
            "SELECT sheet_row, values_json FROM tdo_sop_tracker_row ORDER BY sheet_row"
        ).fetchall()
    return (
        json.loads(meta["headers_json"]),
        [
            {"sheet_row": int(row["sheet_row"]), "values": json.loads(row["values_json"])}
            for row in rows
        ],
        meta["synced_at"],
    )


def _replace_tracker_snapshot(headers: list, stored_rows: list[dict], synced_by: str) -> str:
    """Replace the Tracker copy in one write. A failed call leaves the previous copy."""
    _ensure_tracker_snapshot_tables()
    with get_db(write=True, write_timeout_ms=1000) as conn:
        conn.execute("DELETE FROM tdo_sop_tracker_row")
        conn.executemany(
            "INSERT INTO tdo_sop_tracker_row (sheet_row, values_json) VALUES (?, ?)",
            [(row["sheet_row"], json.dumps(row["values"])) for row in stored_rows],
        )
        conn.execute(
            """
            INSERT INTO tdo_sop_tracker_sync (id, spreadsheet_id, headers_json, synced_at, synced_by)
            VALUES (1, ?, ?, datetime('now'), ?)
            ON CONFLICT(id) DO UPDATE SET
                spreadsheet_id = excluded.spreadsheet_id,
                headers_json = excluded.headers_json,
                synced_at = datetime('now'),
                synced_by = excluded.synced_by
            """,
            (SPREADSHEET_ID, json.dumps(headers), synced_by),
        )
        saved = conn.execute("SELECT synced_at FROM tdo_sop_tracker_sync WHERE id = 1").fetchone()
    return saved["synced_at"]


def _sync_tracker_snapshot(synced_by: str, *, force_refresh: bool = True) -> tuple[list, list[dict], Optional[str]]:
    from services.sheets import read_sheet_cached

    range_name = f"'{SHEET_TAB}'!A1:ZZ{MAX_ROWS}"
    raw = read_sheet_cached(SPREADSHEET_ID, range_name, force_refresh=force_refresh)
    headers, stored = _snapshot_rows_from_raw(raw)
    try:
        synced_at = _replace_tracker_snapshot(headers, stored, synced_by)
    except sqlite3.OperationalError as exc:
        if "locked" not in str(exc).lower():
            raise
        # Saving this read is optional. A background writer must not prevent
        # the user from seeing rows we already fetched successfully.
        logging.getLogger(__name__).warning("SOP snapshot save deferred: database is locked")
        synced_at = None
    return headers, stored, synced_at


def _tracker_source(refresh: bool, synced_by: str) -> tuple[list, list[dict], Optional[str]]:
    """Read the database copy. Pull Google only for Refresh, or the first visit."""
    if not refresh:
        loaded = _load_tracker_snapshot()
        if loaded is not None:
            return loaded
    try:
        return _sync_tracker_snapshot(synced_by, force_refresh=refresh)
    except Exception:
        logging.getLogger(__name__).exception("Could not load the SOP responsibility sheet")
        raise HTTPException(503, "The responsibility sheet is temporarily unavailable. Please retry.")


def _frequency_column(headers: list) -> int:
    try:
        return next(i for i, header in enumerate(headers) if "Frequency" in str(header))
    except StopIteration:
        return COL_FREQUENCY


def _patch_tracker_text_cell(sheet_row: int, col_index: int, value: str) -> None:
    """Keep a Frequency edit in the snapshot so the next page load does not wait for Refresh."""
    _ensure_tracker_snapshot_tables()
    with get_db(write=True) as conn:
        row = conn.execute(
            "SELECT values_json FROM tdo_sop_tracker_row WHERE sheet_row = ?",
            (sheet_row,),
        ).fetchone()
        if not row:
            return
        values = json.loads(row["values_json"])
        if col_index >= len(values):
            values.extend([""] * (col_index - len(values) + 1))
        values[col_index] = value
        conn.execute(
            "UPDATE tdo_sop_tracker_row SET values_json = ? WHERE sheet_row = ?",
            (json.dumps(values), sheet_row),
        )


def _present_tracker_sheet(
    headers: list,
    stored_rows: list[dict],
    synced_at: Optional[str],
    *,
    owner: Optional[str],
    doer: Optional[str],
    department: Optional[str],
    frequency: Optional[str],
    page: Optional[int],
    page_size: int,
    q: Optional[str],
    user: dict,
) -> dict:
    num_cols = max(len(headers), 15)

    try:
        col_dept = next(i for i, h in enumerate(headers) if "Department" in str(h))
    except StopIteration:
        col_dept = COL_DEPARTMENT

    try:
        col_owner = next(i for i, h in enumerate(headers) if "Owner" in str(h) or "Final Approval" in str(h))
    except StopIteration:
        col_owner = COL_OWNER

    try:
        col_doer = next(i for i, h in enumerate(headers) if "Doers" in str(h))
    except StopIteration:
        col_doer = 3

    col_freq = _frequency_column(headers)

    all_owners: set[str] = set()
    all_doers: set[str] = set()
    all_departments: set[str] = set()
    all_frequencies: set[str] = set()
    needle = (q or "").strip().lower()

    data_rows = []
    checkbox_overrides = _tracker_checkbox_map()
    is_admin = user.get("role") == "admin"
    user_dept = None if is_admin else _get_user_department(user)

    for item in stored_rows:
        idx = int(item["sheet_row"])
        values = list(item["values"])
        padded = values + [""] * max(0, num_cols - len(values))
        padded = padded[:num_cols]
        for col_idx in range(8, num_cols):
            saved = checkbox_overrides.get((idx, col_idx))
            if saved is not None:
                padded[col_idx] = "TRUE" if saved else "FALSE"

        if not any(str(c).strip() for c in padded):
            continue

        row_dept = str(padded[col_dept]).strip() if col_dept < len(padded) else ""
        row_owner = str(padded[col_owner]).strip() if col_owner < len(padded) else ""
        row_doer = str(padded[col_doer]).strip() if col_doer < len(padded) else ""
        row_freq = str(padded[col_freq]).strip() if col_freq < len(padded) else ""

        if not is_admin and user_dept:
            if row_dept.lower() != user_dept.lower():
                continue

        if department and row_dept.lower() != department.lower():
            continue

        # Collect filter options from the rows visible in this section
        # (department + user scoping), so each section's dropdowns list its own
        # owners / doers / frequencies.
        if row_owner:
            all_owners.add(row_owner)
        if row_doer:
            all_doers.add(row_doer)
        if row_dept:
            all_departments.add(row_dept)
        if row_freq:
            all_frequencies.add(row_freq)

        if owner and row_owner.lower() != owner.lower():
            continue
        if doer and row_doer.lower() != doer.lower():
            continue
        if frequency and row_freq.lower() != frequency.lower():
            continue
        if needle and needle not in " ".join(str(cell) for cell in padded).lower():
            continue

        data_rows.append({
            "sheet_row": idx,
            "values": padded,
        })

    total = len(data_rows)
    # Callers that pass a page receive only that page. The tracker picker and
    # department views omit it and still receive every matching row.
    if page is not None:
        start = (page - 1) * page_size
        data_rows = data_rows[start:start + page_size]

    # Live Customer Service numbers are a separate read (/cs-dashboard/week).
    # Building them here waits on every CS source before a single tracker row
    # can be returned, which is what made All Departments take minutes.
    return {
        "spreadsheet_id": SPREADSHEET_ID,
        "headers": headers,
        "rows": data_rows,
        "total": total,
        "page": page or 1,
        "page_size": page_size if page is not None else total,
        "synced_at": synced_at,
        "filters": {
            "owners": sorted(all_owners),
            "doers": sorted(all_doers),
            "departments": sorted(all_departments),
            "frequencies": sorted(all_frequencies),
        },
        "cs_metrics": [],
        "cs_week_days": [],
    }


@router.get("/sheet")
def get_tdo_sop_sheet(
    owner: Optional[str] = Query(None),
    doer: Optional[str] = Query(None),
    department: Optional[str] = Query(None),
    frequency: Optional[str] = Query(None),
    week_start: Optional[str] = Query(None),
    refresh: bool = Query(False),
    page: Optional[int] = Query(None, ge=1),
    page_size: int = Query(25, ge=1, le=100),
    q: Optional[str] = Query(None),
    user: dict = Depends(require_section(["tdo_sop", "sop"])),
):
    source_features = ["all_departments", "first_overview"]
    if department:
        source_features.append("dept_" + "_".join(department.strip().lower().split()))
    _enforce_sop_feature(user, *source_features, independent_sections=("tdo_sop",))
    if refresh:
        _enforce_sop_feature(user, "refresh", independent_sections=("tdo_sop",))
    headers, stored_rows, synced_at = _tracker_source(refresh, user.get("email") or "")
    result = _present_tracker_sheet(
        headers,
        stored_rows,
        synced_at,
        owner=owner,
        doer=doer,
        department=department,
        frequency=frequency,
        page=page,
        page_size=page_size,
        q=q,
        user=user,
    )
    if synced_at is None:
        result["warning"] = "Tasks loaded, but the local snapshot could not be saved because the database is busy. Refresh to retry saving."
    return result


@router.get("/retail-phone-calls", response_model=SopCallReport)
def get_retail_phone_calls_report(
    surface: Literal["overview", "activity"] = Query("overview"),
    user: dict = Depends(require_section(["tdo_sop", "sop"])),
) -> SopCallReport:
    """Reuse the call-report cache for the permitted SOP detail surface."""
    _enforce_sop_feature(user, "dept_customer_service", "all_departments", "first_overview")
    _enforce_sop_feature(user, "details")
    _enforce_sop_feature(user, "detail_overview" if surface == "overview" else "detail_activity")
    if user.get("role") != "admin":
        department = _get_user_department(user)
        if department and department.strip().lower() != "customer service":
            raise HTTPException(403, "This report is available to Customer Service")

    from routes.missed_calls import _fetch

    try:
        report = build_call_report(_fetch())
    except HTTPException as exc:
        if exc.status_code != 502:
            raise
        raise HTTPException(503, "The weekly call report is temporarily unavailable. Please retry.") from exc
    if surface == "overview":
        # An Overview-only permission does not grant the daily Activity data.
        return report.model_copy(update={"daily": []})
    return report


def _enforce_oos_access(user: dict, surface: str, *, edit: bool = False) -> None:
    _enforce_sop_feature(user, "dept_customer_service", "all_departments", "first_overview")
    _enforce_sop_feature(user, "details")
    _enforce_sop_feature(user, "detail_overview" if surface == "overview" else "detail_activity")
    if edit:
        _enforce_sop_feature(user, "detail_edit", need_edit=True)
    if user.get("role") != "admin":
        department = _get_user_department(user)
        if department and department.strip().lower() != "customer service":
            raise HTTPException(403, "This tracker is available to Customer Service")


@router.get("/out-of-stock", response_model=OosReport)
def get_sop_out_of_stock(
    week_start: date_type | None = Query(None),
    surface: Literal["overview", "activity"] = Query("activity"),
    refresh: bool = Query(False),
    user: dict = Depends(require_section(["tdo_sop", "sop"])),
) -> OosReport:
    _enforce_oos_access(user, surface)
    if refresh:
        _enforce_sop_feature(user, "refresh")
    from services.sop_oos_tracking import get_oos_report
    try:
        return get_oos_report(week_start or date_type.today(), refresh, include_records=surface == "activity")
    except ValueError as exc:
        raise HTTPException(503, "The out-of-stock sheet columns changed. Please check the connected source.") from exc
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(503, "The out-of-stock sheet is unavailable. Please retry.") from exc


@router.patch("/out-of-stock/{row_number}", response_model=OosSaved)
def patch_sop_out_of_stock(
    data: OosUpdate,
    row_number: int = Path(ge=2),
    user: dict = Depends(require_section(["tdo_sop", "sop"], need_edit=True)),
) -> OosSaved:
    _enforce_oos_access(user, "activity", edit=True)
    from services.sop_oos_tracking import update_oos_record
    try:
        return update_oos_record(row_number, data)
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(409, "The sheet columns changed. Refresh the tracker.") from exc
    except Exception as exc:
        raise HTTPException(503, "Could not save to the out-of-stock sheet. Refresh before retrying.") from exc


@router.get("/priorities")
def get_sop_priorities(user: dict = Depends(require_section("tdo_sop"))):
    """Return a mapping of sop_task_key (lower-cased) → priority string.

    This is used by the SOP overview tables (all departments, CS, AI Team)
    to render a Priority column without enriching every sheet endpoint.
    """
    priorities: dict[str, str] = {}
    try:
        with get_db() as conn:
            rows = conn.execute(
                "SELECT sop_task_key, priority FROM sop_task_details "
                "WHERE priority IS NOT NULL AND priority != ''"
            ).fetchall()
            for row in rows:
                key = (row["sop_task_key"] or "").strip().lower()
                if key:
                    priorities[key] = row["priority"]
    except Exception as e:
        print(f"[tdo_sop] Failed to fetch task priorities: {e}")
    return {"priorities": priorities}


class TaskPriorityUpdate(BaseModel):
    task_key: str
    priority: str


@router.put("/priority")
def update_sop_task_priority(
    data: TaskPriorityUpdate,
    user: dict = Depends(require_section("tdo_sop", need_edit=True)),
):
    key = (data.task_key or "").strip().lower()
    if not key:
        raise HTTPException(status_code=400, detail="Task key required")

    priority_val = (data.priority or "").strip()
    with get_db(write=True) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT id FROM sop_task_details WHERE sop_task_key = ?", (key,))
        row = cursor.fetchone()
        if row:
            conn.execute(
                "UPDATE sop_task_details SET priority = ?, updated_at = datetime('now') WHERE sop_task_key = ?",
                (priority_val, key),
            )
        else:
            conn.execute(
                "INSERT INTO sop_task_details (sop_task_key, priority, created_at, updated_at) VALUES (?, ?, datetime('now'), datetime('now'))",
                (key, priority_val),
            )
    return {"ok": True, "task_key": key, "priority": priority_val}


class CellUpdate(BaseModel):
    sheet_row: int
    col_index: int
    value: str


@router.put("/cell")
def update_tdo_sop_cell(
    data: CellUpdate,
    user: dict = Depends(require_section(["tdo_sop", "sop"], need_edit=True)),
    edit: dict = Depends(authz.require_permission(authz.SOP_EDIT)),
):
    if data.sheet_row < 6:
        raise HTTPException(status_code=400, detail="Invalid tracker row")
    if data.col_index < 8:
        raise HTTPException(status_code=403, detail="Only the day checkboxes can be edited")

    value = str(data.value).strip().upper()
    if value not in ("TRUE", "FALSE"):
        raise HTTPException(status_code=400, detail="Checkbox value must be TRUE or FALSE")

    _ensure_tracker_checkbox_table()
    checked = 1 if value == "TRUE" else 0
    with get_db(write=True) as conn:
        conn.execute(
            """
            INSERT INTO tdo_sop_checkbox (sheet_row, col_index, checked, updated_by, updated_at)
            VALUES (?, ?, ?, ?, datetime('now'))
            ON CONFLICT(sheet_row, col_index)
            DO UPDATE SET checked=excluded.checked,
                          updated_by=excluded.updated_by,
                          updated_at=datetime('now')
            """,
            (data.sheet_row, data.col_index, checked, user.get("email") or ""),
        )

    col = _col_letter(data.col_index)
    cell_ref = f"'{SHEET_TAB}'!{col}{data.sheet_row}"
    return {"ok": True, "cell": cell_ref, "value": value}


@router.put("/text-cell")
def update_tdo_sop_text_cell(
    data: CellUpdate,
    user: dict = Depends(require_section("tdo_sop", need_edit=True)),
):
    """Write an editable Tracker text cell (Frequency) back to the sheet.

    Only the Frequency column is editable from the dashboard right now.
    The sheet stays the source a later Refresh will copy, and the snapshot
    is patched in the same request so the page does not wait for that Refresh."""
    if data.sheet_row < 6:
        raise HTTPException(status_code=400, detail="Invalid tracker row")

    from services.sheets import write_sheet

    loaded = _load_tracker_snapshot()
    headers = loaded[0] if loaded else []
    if data.col_index != _frequency_column(headers):
        raise HTTPException(status_code=403, detail="Only the Frequency column can be edited")

    value = str(data.value).strip()[:100]

    col = _col_letter(data.col_index)
    cell_ref = f"'{SHEET_TAB}'!{col}{data.sheet_row}"

    try:
        write_sheet(SPREADSHEET_ID, cell_ref, [[value]])
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Sheet write failed: {e}")

    _patch_tracker_text_cell(data.sheet_row, data.col_index, value)
    return {"ok": True, "cell": cell_ref, "value": value}


#  AI TEAM — dedicated sheet tab, two-way synced with the dashboard
# ══════════════════════════════════════════════════════════════════
AI_SHEET_TAB = "AI Team"

# Column layout (0-based): row 1 is the header row
AI_HEADERS = ["Task / Responsibility", "Owner", "Changes Required", "Links", "Frequency", "Notes"]
AI_COL_TASK = 0
AI_COL_OWNER = 1
AI_COL_CHANGES = 2
AI_COL_LINKS = 3
AI_COL_FREQ = 4
AI_COL_NOTES = 5
# Columns admins may edit from the dashboard (synced back to the sheet).
# Task names are fixed once created â€” new tasks are added via the + row.
AI_EDITABLE_COLS = {AI_COL_OWNER, AI_COL_CHANGES, AI_COL_LINKS, AI_COL_FREQ, AI_COL_NOTES}

_DEFAULT_DASHBOARD_OWNER = "Prerna / Yash / Shailesh"

# Seed rows: every dashboard from the side panel + tasks assigned by ma'am.
# (task, owner, changes_required, links, frequency, notes)
AI_SEED_ROWS = [
    # â”€â”€ Dashboards (side panel) â”€â”€
    ("Content", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    ("Canva", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    ("SEO", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    ("Ads", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    ("Email / Klaviyo", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    ("Work Orders", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    ("Customer Service", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    ("W List", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    ("Out of Stock", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    ("Reviews", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    ("Products", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    ("Collection", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    ("KOS SKU", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    ("Vendor List", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    ("Listing", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    ("Product Errors", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    ("Security", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    ("Returns", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    ("TDO SOP", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    ("Product Listing", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    ("HR", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    ("Shopify Generator", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    # â”€â”€ Admin Control Panel â”€â”€
    ("UI Template", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    ("Settings", _DEFAULT_DASHBOARD_OWNER, "", "", "Daily", ""),
    # â”€â”€ Tasks assigned by ma'am â”€â”€
    ("Product Scraper", "Prerna / Keshav", "", "", "", ""),
    ("Factory Communication", "Prerna / Keshav", "", "", "", ""),
    ("Listing Agent", "Prerna", "", "", "", ""),
    ("Listing Transformer", "Prerna", "", "", "", ""),
    ("Chat-Data Retrain Automation", "Prerna", "", "", "", ""),
    ("Social Media Trend", "Prerna / Abhishek", "", "", "", ""),
    # â”€â”€ Daily tasks (frequency-aligned) â”€â”€
    ("data.db Update", "Prerna", "", "", "Daily", ""),
    ("GMC Update", "Prerna / Keshav", "", "", "Weekly", ""),
    ("Email Marketing Update", "Prerna / Abhishek", "", "", "Tuesday & Friday", ""),
]


def _ensure_ai_team_tab():
    """Create + seed + format the 'AI Team' tab on first use (idempotent)."""
    from services.sheets import get_sheet_titles, add_sheet_tab, write_sheet

    titles = get_sheet_titles(SPREADSHEET_ID)
    if AI_SHEET_TAB in titles:
        return

    sheet_id = add_sheet_tab(SPREADSHEET_ID, AI_SHEET_TAB)
    values = [AI_HEADERS] + [list(r) for r in AI_SEED_ROWS]
    end_col = _col_letter(len(AI_HEADERS) - 1)
    write_sheet(
        SPREADSHEET_ID,
        f"'{AI_SHEET_TAB}'!A1:{end_col}{len(values)}",
        values,
    )
    if sheet_id is not None:
        try:
            _format_ai_team_tab(sheet_id, len(values))
        except Exception as e:
            print(f"[TDO SOP] AI Team tab formatting skipped: {e}")
    print(f"[TDO SOP] Created and seeded '{AI_SHEET_TAB}' tab with {len(AI_SEED_ROWS)} rows")


def _format_ai_team_tab(sheet_id: int, num_rows: int):
    """Style the AI Team tab like the main Tracker: dark header band with
    white bold text, frozen header row, per-column filter dropdowns and
    sensible column widths."""
    from services.sheets import batch_update

    num_cols = len(AI_HEADERS)
    header_bg = {"red": 0.07, "green": 0.31, "blue": 0.36}  # dark teal, Tracker-style
    col_widths = [300, 180, 300, 160, 140, 300]

    requests = [
        # Header row: dark background, bold white text, centered
        {
            "repeatCell": {
                "range": {"sheetId": sheet_id, "startRowIndex": 0, "endRowIndex": 1,
                          "startColumnIndex": 0, "endColumnIndex": num_cols},
                "cell": {"userEnteredFormat": {
                    "backgroundColor": header_bg,
                    "horizontalAlignment": "CENTER",
                    "textFormat": {"bold": True, "fontSize": 10,
                                   "foregroundColor": {"red": 1, "green": 1, "blue": 1}},
                }},
                "fields": "userEnteredFormat(backgroundColor,horizontalAlignment,textFormat)",
            }
        },
        # Freeze the header row
        {
            "updateSheetProperties": {
                "properties": {"sheetId": sheet_id, "gridProperties": {"frozenRowCount": 1}},
                "fields": "gridProperties.frozenRowCount",
            }
        },
        # Filter dropdowns on every column (like Frequency/Department on Tracker)
        {
            "setBasicFilter": {
                "filter": {"range": {"sheetId": sheet_id, "startRowIndex": 0, "endRowIndex": num_rows,
                                     "startColumnIndex": 0, "endColumnIndex": num_cols}}
            }
        },
        # Wrap text in data rows
        {
            "repeatCell": {
                "range": {"sheetId": sheet_id, "startRowIndex": 1, "endRowIndex": num_rows,
                          "startColumnIndex": 0, "endColumnIndex": num_cols},
                "cell": {"userEnteredFormat": {"wrapStrategy": "WRAP", "verticalAlignment": "MIDDLE"}},
                "fields": "userEnteredFormat(wrapStrategy,verticalAlignment)",
            }
        },
    ]
    # Column widths
    for i, w in enumerate(col_widths):
        requests.append({
            "updateDimensionProperties": {
                "range": {"sheetId": sheet_id, "dimension": "COLUMNS",
                          "startIndex": i, "endIndex": i + 1},
                "properties": {"pixelSize": w},
                "fields": "pixelSize",
            }
        })

    batch_update(SPREADSHEET_ID, requests)


# Serializes row add/delete operations so concurrent writes can't clash
_seed_sync_lock = threading.Lock()


@router.get("/ai-team")
def get_ai_team_sheet(
    owner: Optional[str] = Query(None),
    frequency: Optional[str] = Query(None),
    refresh: bool = Query(False),
    user: dict = Depends(require_section(["tdo_sop", "sop"])),
):
    """AI Team responsibility sheet â€” auto-creates the tab on first call."""
    _enforce_sop_feature(user, "dept_ai_team", independent_sections=("tdo_sop",))
    if refresh:
        _enforce_sop_feature(user, "refresh", independent_sections=("tdo_sop",))
    from services.sheets import read_sheet_cached

    # Include export identity columns so DB-backed tasks aren't rendered twice
    # or exposed through the legacy sheet endpoint without task permissions.
    range_name = f"'{AI_SHEET_TAB}'!A1:ZZ{MAX_ROWS}"
    try:
        raw = read_sheet_cached(SPREADSHEET_ID, range_name, force_refresh=refresh)
    except Exception:
        # Tab probably doesn't exist yet â€” create, seed, then read again
        try:
            _ensure_ai_team_tab()
            raw = read_sheet_cached(SPREADSHEET_ID, range_name, force_refresh=True)
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"AI Team sheet unavailable: {e}")

    if not raw:
        _ensure_ai_team_tab()
        raw = read_sheet_cached(SPREADSHEET_ID, range_name, force_refresh=True)

    headers = raw[0] if raw else AI_HEADERS
    work_order_col = next((i for i, header in enumerate(headers) if str(header).strip().casefold() == "work order id"), None)
    with get_db() as conn:
        custom_ids = {row[0] for row in conn.execute("SELECT w.display_id FROM custom_tasks c JOIN work_orders w ON w.sqlid=c.work_order_id")}

    all_owners: set[str] = set()
    all_frequencies: set[str] = set()
    data_rows = []

    for idx, values in enumerate(raw[1:], start=2):  # sheet row 2+
        if work_order_col is not None and work_order_col < len(values) and str(values[work_order_col]).strip() in custom_ids:
            continue
        padded = (values + [""] * len(AI_HEADERS))[:len(AI_HEADERS)]
        if not any(str(c).strip() for c in padded):
            continue

        row_owner = str(padded[AI_COL_OWNER]).strip()
        row_freq = str(padded[AI_COL_FREQ]).strip()

        if row_owner:
            all_owners.add(row_owner)
        if row_freq:
            all_frequencies.add(row_freq)

        if owner and row_owner.lower() != owner.lower():
            continue
        if frequency and row_freq.lower() != frequency.lower():
            continue

        data_rows.append({"sheet_row": idx, "values": padded})

    return {
        "spreadsheet_id": SPREADSHEET_ID,
        "sheet_tab": AI_SHEET_TAB,
        "headers": headers,
        "rows": data_rows,
        "filters": {
            "owners": sorted(all_owners),
            "frequencies": sorted(all_frequencies),
        },
    }


class NewAiTeamRow(BaseModel):
    task: str = ""
    owner: str = ""
    changes_required: str = ""
    links: str = ""
    frequency: str = ""
    notes: str = ""


@router.post("/ai-team/row")
def add_ai_team_row(
    data: NewAiTeamRow,
    user: dict = Depends(require_section(["tdo_sop", "sop"], need_edit=True)),
    edit: dict = Depends(authz.require_permission(authz.SOP_EDIT)),
):
    """Append a new row to the AI Team sheet (admin only)."""
    if user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Only admins can add AI Team rows")

    from services.sheets import read_sheet, write_sheet

    range_name = f"'{AI_SHEET_TAB}'!A1:F{MAX_ROWS}"
    try:
        with _seed_sync_lock:
            raw = read_sheet(SPREADSHEET_ID, range_name)
            next_row = len(raw) + 1
            end_col = _col_letter(len(AI_HEADERS) - 1)
            write_sheet(
                SPREADSHEET_ID,
                f"'{AI_SHEET_TAB}'!A{next_row}:{end_col}{next_row}",
                [[data.task, data.owner, data.changes_required, data.links, data.frequency, data.notes]],
            )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to add row: {e}")

    return {"ok": True, "sheet_row": next_row}


class AiTeamRowRef(BaseModel):
    sheet_row: int


@router.post("/ai-team/row/delete")
def delete_ai_team_row(
    data: AiTeamRowRef,
    user: dict = Depends(require_section(["tdo_sop", "sop"], need_edit=True)),
    edit: dict = Depends(authz.require_permission(authz.SOP_EDIT)),
):
    """Delete a row from the AI Team sheet (admin only)."""
    if user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Only admins can delete AI Team rows")
    if data.sheet_row < 2:
        raise HTTPException(status_code=400, detail="Header row cannot be deleted")

    from services.sheets import get_sheet_id_by_title, batch_update

    sheet_id = get_sheet_id_by_title(SPREADSHEET_ID, AI_SHEET_TAB)
    if sheet_id is None:
        raise HTTPException(status_code=500, detail="AI Team tab not found")

    try:
        with _seed_sync_lock:
            batch_update(SPREADSHEET_ID, [{
                "deleteDimension": {
                    "range": {
                        "sheetId": sheet_id,
                        "dimension": "ROWS",
                        "startIndex": data.sheet_row - 1,  # 0-based, inclusive
                        "endIndex": data.sheet_row,        # exclusive
                    }
                }
            }])
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to delete row: {e}")

    return {"ok": True, "deleted_row": data.sheet_row}


@router.put("/ai-team/cell")
def update_ai_team_cell(
    data: CellUpdate,
    user: dict = Depends(require_section(["tdo_sop", "sop"], need_edit=True)),
    edit: dict = Depends(authz.require_permission(authz.SOP_EDIT)),
):
    """Write an editable AI Team cell (Changes Required / Links / Notes) back
    to the sheet. Admin only â€” edits auto-save from the dashboard."""
    if user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Only admins can edit AI Team cells")
    if data.col_index not in AI_EDITABLE_COLS:
        raise HTTPException(status_code=403, detail="This column is not editable")
    if data.sheet_row < 2:
        raise HTTPException(status_code=400, detail="Header row is not editable")

    from services.sheets import write_sheet

    col = _col_letter(data.col_index)
    cell_ref = f"'{AI_SHEET_TAB}'!{col}{data.sheet_row}"

    try:
        write_sheet(SPREADSHEET_ID, cell_ref, [[data.value]])
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Sheet write failed: {e}")

    return {"ok": True, "cell": cell_ref, "value": data.value}


# â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
#  HOURLY â€” daily employee work log, backed by a dedicated sheet tab
# â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
HOURLY_SHEET_TAB = "Hourly"
HOURLY_TIME_ZONE = ZoneInfo("Asia/Kolkata")
HOURLY_HEADERS = [
    "Employee",
    "9:30 AM - 10:30 AM",
    "10:30 AM - 11:30 AM",
    "11:30 AM - 12:30 PM",
    "12:30 PM - 1:30 PM",
    "1:30 PM - 2:30 PM",
    "2:30 PM - 3:30 PM",
    "3:30 PM - 4:30 PM",
    "4:30 PM - 5:30 PM",
    "5:30 PM - 6:30 PM",
    "6:30 PM - 7:30 PM",
    "7:30 PM - 8:30 PM",
    "Work Date",
    "Employee ID",
]
HOURLY_PUBLIC_COLUMN_COUNT = 12  # Employee + the eleven hourly task slots
HOURLY_COL_WORK_DATE = 12
HOURLY_COL_EMPLOYEE_ID = 13
HOURLY_EDITABLE_COLS = set(range(1, HOURLY_PUBLIC_COLUMN_COUNT))
HOURLY_RANGE = f"'{HOURLY_SHEET_TAB}'!A1:N"
HOURLY_HEADER_RANGE = f"'{HOURLY_SHEET_TAB}'!A1:N1"

# Creation, header initialization and today's roster reconciliation all mutate
# shared sheet structure, so keep those operations serialized in this process.
_hourly_sync_lock = threading.Lock()
_hourly_formatted_sheet_ids: set[int] = set()


def _hourly_today() -> date_type:
    """Return today's calendar date in the business timezone."""
    return datetime.now(HOURLY_TIME_ZONE).date()


def _resolve_hourly_date(raw_date: Optional[str]) -> tuple[str, str]:
    """Normalize an optional ISO work date and reject dates in the future."""
    today = _hourly_today()
    if raw_date is None:
        selected = today
    else:
        candidate = raw_date.strip()
        try:
            selected = date_type.fromisoformat(candidate)
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="Date must use YYYY-MM-DD format")
        if selected.isoformat() != candidate:
            raise HTTPException(status_code=400, detail="Date must use YYYY-MM-DD format")

    if selected > today:
        raise HTTPException(status_code=400, detail="Future hourly logs are not allowed")
    return selected.isoformat(), today.isoformat()


def _hourly_user_is_active(user: dict) -> bool:
    """Normalize the current account's active flag for edit authorization."""
    value = user.get("is_active")
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes"}
    return bool(value)


def _parse_hourly_employee_id(value) -> Optional[int]:
    """Return a canonical numeric employee ID, or None for malformed cells."""
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return None


# Only the AI Team appears in the Hourly log (ma'am's requested roster).
# Matched case-insensitively against the account's first name, so accounts
# like "Prerna Sharma" still match. Order here = display order.
HOURLY_ALLOWED_EMPLOYEES = ["prerna", "yash", "abhishek", "keshav", "shailesh", "shehbaz"]


def _hourly_employee_allowed(name: str) -> bool:
    """True when this account/row belongs to the AI Team hourly roster."""
    first = str(name).strip().split(" ")[0].lower()
    return first in HOURLY_ALLOWED_EMPLOYEES


def _hourly_roster_order(name: str) -> int:
    first = str(name).strip().split(" ")[0].lower()
    try:
        return HOURLY_ALLOWED_EMPLOYEES.index(first)
    except ValueError:
        return len(HOURLY_ALLOWED_EMPLOYEES)


def _get_active_hourly_staff() -> list[tuple[Optional[int], str]]:
    """Return EXACTLY the six fixed AI Team roster rows, in roster order.

    The roster itself is the single source of truth for WHICH names appear
    (never user management, so extra/duplicate accounts can never add rows).
    User management (users_data) is consulted only to LINK an account id to
    each roster name â€” the oldest active matching account (lowest id) wins â€”
    so the owner can still edit their own row. A roster member without any
    account still gets a daily row (employee id left blank, read-only).
    """
    accounts_by_first: dict[str, tuple[int, str]] = {}
    try:
        with get_user_db() as conn:
            rows = conn.execute(
                """
                SELECT id, name
                FROM users_data
                WHERE COALESCE(is_active, 1) = 1
                  AND TRIM(COALESCE(name, '')) != ''
                  AND (
                        LOWER(COALESCE(role, '')) != 'admin'
                        OR department_id IS NOT NULL
                      )
                ORDER BY id
                """
            ).fetchall()
        for row in rows:
            name = str(row["name"]).strip()
            first = name.split(" ")[0].lower()
            if first in HOURLY_ALLOWED_EMPLOYEES and first not in accounts_by_first:
                accounts_by_first[first] = (int(row["id"]), name)
    except Exception as e:  # roster rows must appear even if user DB fails
        print(f"[hourly] roster account lookup failed: {e}")

    roster: list[tuple[Optional[int], str]] = []
    for first in HOURLY_ALLOWED_EMPLOYEES:
        account = accounts_by_first.get(first)
        if account:
            roster.append((account[0], account[1]))
        else:
            roster.append((None, first.capitalize()))
    return roster


def _validate_hourly_headers(raw: list[list[str]]) -> None:
    """Reject an existing Hourly tab whose A:N header schema is not exact."""
    if raw and list(raw[0]) != HOURLY_HEADERS:
        raise HTTPException(
            status_code=409,
            detail=(
                "Hourly sheet headers do not match the required A:N schema; "
                "existing sheet content was not changed"
            ),
        )


def _format_hourly_tab(sheet_id: int) -> None:
    """Apply Tracker-style formatting and hide the two identity columns."""
    from services.sheets import batch_update

    num_cols = len(HOURLY_HEADERS)
    header_bg = {"red": 0.07, "green": 0.31, "blue": 0.36}
    requests = [
        {
            "repeatCell": {
                "range": {
                    "sheetId": sheet_id,
                    "startRowIndex": 0,
                    "endRowIndex": 1,
                    "startColumnIndex": 0,
                    "endColumnIndex": num_cols,
                },
                "cell": {
                    "userEnteredFormat": {
                        "backgroundColor": header_bg,
                        "horizontalAlignment": "CENTER",
                        "verticalAlignment": "MIDDLE",
                        "wrapStrategy": "WRAP",
                        "textFormat": {
                            "bold": True,
                            "fontSize": 10,
                            "foregroundColor": {"red": 1, "green": 1, "blue": 1},
                        },
                    }
                },
                "fields": (
                    "userEnteredFormat(backgroundColor,horizontalAlignment,"
                    "verticalAlignment,wrapStrategy,textFormat)"
                ),
            }
        },
        {
            "updateSheetProperties": {
                "properties": {
                    "sheetId": sheet_id,
                    "gridProperties": {
                        "frozenRowCount": 1,
                        "frozenColumnCount": 1,
                    },
                },
                "fields": (
                    "gridProperties.frozenRowCount,"
                    "gridProperties.frozenColumnCount"
                ),
            }
        },
        {
            "setBasicFilter": {
                "filter": {
                    "range": {
                        "sheetId": sheet_id,
                        "startRowIndex": 0,
                        "startColumnIndex": 0,
                        "endColumnIndex": num_cols,
                    }
                }
            }
        },
        {
            "repeatCell": {
                "range": {
                    "sheetId": sheet_id,
                    "startRowIndex": 1,
                    "startColumnIndex": 0,
                    "endColumnIndex": HOURLY_PUBLIC_COLUMN_COUNT,
                },
                "cell": {
                    "userEnteredFormat": {
                        "wrapStrategy": "WRAP",
                        "verticalAlignment": "TOP",
                    }
                },
                "fields": "userEnteredFormat(wrapStrategy,verticalAlignment)",
            }
        },
        {
            "updateDimensionProperties": {
                "range": {
                    "sheetId": sheet_id,
                    "dimension": "COLUMNS",
                    "startIndex": HOURLY_COL_WORK_DATE,
                    "endIndex": num_cols,
                },
                "properties": {"hiddenByUser": True},
                "fields": "hiddenByUser",
            }
        },
    ]

    column_widths = [180] + [260] * 11 + [110, 100]
    for index, width in enumerate(column_widths):
        requests.append(
            {
                "updateDimensionProperties": {
                    "range": {
                        "sheetId": sheet_id,
                        "dimension": "COLUMNS",
                        "startIndex": index,
                        "endIndex": index + 1,
                    },
                    "properties": {"pixelSize": width},
                    "fields": "pixelSize",
                }
            }
        )

    batch_update(SPREADSHEET_ID, requests)


def _ensure_hourly_tab_locked(
    force_refresh: bool = False,
    load_full_history: bool = True,
    live_read: bool = False,
) -> tuple[int, list[list[str]]]:
    """Create/validate the Hourly tab without replacing existing content.

    The caller must hold the hourly sync lock. An entirely empty existing tab
    may receive the required header. Any non-empty mismatched header is rejected
    before a write occurs. PUT callers can request only A1:N1 so validating a
    single target cell never downloads the complete Hourly history.
    """
    from services.sheets import (
        add_sheet_tab,
        get_sheet_id_by_title,
        get_sheet_titles,
        read_sheet,
        read_sheet_cached,
        write_sheet,
    )

    titles = get_sheet_titles(SPREADSHEET_ID)
    sheet_id: Optional[int] = None
    if HOURLY_SHEET_TAB not in titles:
        try:
            sheet_id = add_sheet_tab(SPREADSHEET_ID, HOURLY_SHEET_TAB)
        except Exception:
            # Another worker or a user may have created it after the metadata
            # snapshot. Resolve it directly before treating creation as failed.
            sheet_id = get_sheet_id_by_title(SPREADSHEET_ID, HOURLY_SHEET_TAB)
            if sheet_id is None:
                raise

    if sheet_id is None:
        sheet_id = get_sheet_id_by_title(SPREADSHEET_ID, HOURLY_SHEET_TAB)
    if sheet_id is None:
        raise RuntimeError("Hourly sheet tab could not be resolved")

    read_range = HOURLY_RANGE if load_full_history else HOURLY_HEADER_RANGE
    raw = read_sheet(SPREADSHEET_ID, read_range) if live_read else read_sheet_cached(
        SPREADSHEET_ID,
        read_range,
        force_refresh=force_refresh,
    )
    if not raw:
        # Confirm emptiness with an uncached request. This prevents a stale
        # empty cache entry from causing us to overwrite a real header.
        raw = read_sheet(SPREADSHEET_ID, read_range)
        if not raw:
            write_sheet(
                SPREADSHEET_ID,
                HOURLY_HEADER_RANGE,
                [HOURLY_HEADERS],
                value_input_option="RAW",
            )
            raw = [HOURLY_HEADERS.copy()]

    _validate_hourly_headers(raw)

    if sheet_id not in _hourly_formatted_sheet_ids:
        _format_hourly_tab(sheet_id)
        _hourly_formatted_sheet_ids.add(sheet_id)

    return sheet_id, raw
