"""
SOP — Listings SOP dashboard.

Reads the "Listings" tab of The Dress Outlet SOP sheet and serves it as a
task / subtask tree.  Rows whose "Often" column is Daily are auto-seeded as
dated task instances so the manager never has to create them by hand.
"""
import json
from datetime import date as date_type, datetime
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

from auth import check_section_access, require_section
from config import settings
from database import get_db
import re
import time
import threading
import authz
from services.dashboard_features import enforce_dashboard_feature

router = APIRouter(
    prefix="/api/sop",
    tags=["SOP"],
    dependencies=[Depends(authz.require_permission(authz.SOP_VIEW))],
)


def _enforce_sop_feature(user: dict, *features: str, independent_sections=(), need_edit=False) -> None:
    """Constrain the SOP contribution, retaining independently usable pages."""
    if any(check_section_access(user, section, need_edit=need_edit) for section in independent_sections):
        return
    for feature in features:
        try:
            enforce_dashboard_feature(user, "sop", f"can_feature_sop_{feature}")
            return
        except HTTPException as exc:
            if exc.status_code != 403:
                raise
    raise HTTPException(status_code=403, detail="Access denied for this SOP feature")

# Google Sheet coordinates — loaded directly from environment / config.py
SPREADSHEET_ID = settings.SOP_SPREADSHEET_ID
SHEET_TAB = settings.SOP_SHEET_TAB
REVIEW_TAB = settings.SOP_REVIEW_TAB
MAX_ROWS = 500


@router.get("/main-library")
def get_sop_main_library(user: dict = Depends(require_section(["sop", "tdo_sop"]))):
    """Complete reference library, restricted to the Main feature."""
    _enforce_sop_feature(user, "main")
    from services.sop_main_store import library_html
    return {"version": "1.5.0", "storage": "app.db", "html": library_html()}


class MainWorkspaceUpdate(BaseModel):
    value: dict


@router.get("/main-workspace")
def get_sop_main_workspace(user: dict = Depends(require_section(["sop", "tdo_sop"]))):
    _enforce_sop_feature(user, "main")
    from services.sop_main_store import get_workspace
    return {"value": get_workspace(user["id"])}


@router.put("/main-workspace")
def set_sop_main_workspace(data: MainWorkspaceUpdate, user: dict = Depends(require_section(["sop", "tdo_sop"]))):
    _enforce_sop_feature(user, "main")
    _enforce_sop_feature(user, "main_edit")
    from services.sop_main_store import save_workspace
    return {"value": save_workspace(user["id"], data.value)}

@router.get("/new-overview-library")
def get_sop_new_overview_library(user: dict = Depends(require_section(["sop", "tdo_sop"]))):
    _enforce_sop_feature(user, "new_overview")
    from services.sop_new_overview_store import library_html
    return {"version": "1.5.0", "storage": "app.db", "html": library_html()}


@router.get("/new-overview-workspace")
def get_sop_new_overview_workspace(user: dict = Depends(require_section(["sop", "tdo_sop"]))):
    _enforce_sop_feature(user, "new_overview")
    from services.sop_new_overview_store import get_workspace
    return {"value": get_workspace(user["id"])}


@router.get("/new-overview-abandoned-report")
def get_sop_abandoned_report(refresh: bool = False, user: dict = Depends(require_section(["sop", "tdo_sop"]))):
    _enforce_sop_feature(user, "new_overview")
    from services.sop_abandoned_report import get_report
    return get_report(force=refresh)


@router.get("/outreach-report")
def get_sop_outreach_report(refresh: bool = False, user: dict = Depends(require_section(["sop", "tdo_sop"]))):
    _enforce_sop_feature(user, "new_overview", "main")
    from services.sop_outreach_report import get_report
    return get_report(force=refresh)


@router.put("/new-overview-workspace")
def set_sop_new_overview_workspace(data: MainWorkspaceUpdate, user: dict = Depends(require_section(["sop", "tdo_sop"]))):
    _enforce_sop_feature(user, "new_overview")
    _enforce_sop_feature(user, "new_overview_edit")
    from services.sop_new_overview_store import save_workspace
    return {"value": save_workspace(user["id"], data.value)}


# Column indices (0-based) in the Listings tab. Column D ("Content") is
# deliberately not exposed — the owner asked for it to stay out of the UI.
COL_TASK = 0
COL_SUBTASK = 1
COL_DESCRIPTION = 2
COL_OWNER = 4
COL_SPOT_CHECKER = 5
COL_OFTEN = 6
COL_LENGTH = 7


def _cell(row: list, index: int) -> str:
    """Sheet rows are ragged — short rows simply stop, so index safely."""
    return str(row[index]).strip() if index < len(row) else ""


def _is_daily(often: str) -> bool:
    return often.strip().lower() == "daily"


def _parse_rows(raw: list[list]) -> list[dict]:
    """Parse raw Listings rows into a task -> subtasks tree.

    A row with column A filled starts a new parent task; the rows that follow
    with A blank and B filled are its subtasks. Pure function — no Google — so
    the self-check at the bottom of this file can exercise it directly.
    """
    if len(raw) < 2:
        return []

    tasks: list[dict] = []
    for offset, row in enumerate(raw[1:]):  # row 1 is the header
        sheet_row = offset + 2
        task_name = _cell(row, COL_TASK)
        subtask_name = _cell(row, COL_SUBTASK)
        if not task_name and not subtask_name:
            continue

        entry = {
            "sheet_row": sheet_row,
            "description": _cell(row, COL_DESCRIPTION),
            "owner": _cell(row, COL_OWNER),
            "spot_checker": _cell(row, COL_SPOT_CHECKER),
            "often": _cell(row, COL_OFTEN),
            "length": _cell(row, COL_LENGTH),
        }

        if task_name:
            tasks.append({**entry, "task": task_name, "subtasks": []})
        elif tasks:
            tasks[-1]["subtasks"].append({**entry, "subtask": subtask_name})

    return tasks


# ── "Listings Review" tab ──────────────────────────────────────────
# A derived review of the Listings tab, flat rather than nested, carrying one
# column Listings does not have: "Recommended next step".
#
# WHY IT IS MERGED RATHER THAN READ INSTEAD OF Listings: Listings is the source
# of truth and the only tab the dashboard writes Owner/Often back to. Reading
# the review tab in its place would drop the Length column and silently break
# those writes, so its extra column is joined onto the Listings tree instead.
#
# WHY THE HEADER ROW IS FOUND, NOT HARDCODED: the tab opens with a title and a
# stat strip, so the header currently sits on row 8 — but a single inserted row
# above it would shift a fixed range onto the wrong data with nothing on screen
# saying so. The header is located by its own column names instead.
REVIEW_HEADER_KEYS = ("type", "main process", "task / subtask")


_gid_cache: list = []
_gid_refresh_lock = threading.Lock()
_gid_refreshing = False
_GID_DISK = Path(__file__).resolve().parent.parent / ".cache" / "sop_tab_gids.json"


def _remember_gids(gids: dict[str, int]) -> dict[str, int]:
    _gid_cache[:] = [gids, time.monotonic() + 3600]
    return gids


def _load_gid_disk() -> dict[str, int] | None:
    try:
        payload = json.loads(_GID_DISK.read_text(encoding="utf-8"))
    except Exception:
        return None
    if not isinstance(payload, dict):
        return None
    try:
        return {str(name): int(gid) for name, gid in payload.items() if name}
    except (TypeError, ValueError):
        return None


def _save_gid_disk(gids: dict[str, int]) -> None:
    try:
        _GID_DISK.parent.mkdir(parents=True, exist_ok=True)
        temporary = _GID_DISK.with_suffix(".tmp")
        temporary.write_text(json.dumps(gids), encoding="utf-8")
        temporary.replace(_GID_DISK)
    except Exception as exc:
        print(f"[sop] could not save tab gids: {exc}")


def _refresh_gids() -> None:
    """One Google metadata read, off the page request. A live read measured 27s."""
    global _gid_refreshing
    with _gid_refresh_lock:
        if _gid_refreshing:
            return
        _gid_refreshing = True
    try:
        from services.sheets import get_spreadsheet_sheets_metadata

        gids = {
            (sheet.get("properties", sheet) or {}).get("title", ""):
                (sheet.get("properties", sheet) or {}).get("sheetId", 0)
            for sheet in get_spreadsheet_sheets_metadata(SPREADSHEET_ID)
        }
        gids = {name: int(gid) for name, gid in gids.items() if name}
        _remember_gids(gids)
        _save_gid_disk(gids)
    except Exception as exc:
        print(f"[sop] tab gid lookup failed, links will open the default tab: {exc}")
    finally:
        with _gid_refresh_lock:
            _gid_refreshing = False


def _tab_gids() -> dict[str, int]:
    """Tab name -> gid, so the Connection tab can deep-link to the exact tab.

    A link without a gid still opens the spreadsheet. The Google metadata call
    that fills these ids takes about 27s, so the sheet response never waits for
    it. A saved copy is returned at once and refreshed in the background.
    """
    if _gid_cache and time.monotonic() < _gid_cache[1]:
        return _gid_cache[0]
    disk = _load_gid_disk()
    if disk is not None:
        _remember_gids(disk)
    threading.Thread(target=_refresh_gids, daemon=True).start()
    return disk or {}


def _review_next_steps(refresh: bool = False) -> tuple[dict[tuple[str, str], str], dict]:
    """Map (main process, task or subtask name) -> recommended next step.

    Names are lowercased so a casing difference between the two tabs cannot
    silently drop a row's next step. Returns {} if the tab is missing or its
    header cannot be found — the review column is additive, so the dashboard
    must keep working without it.
    """
    from services.sheets import read_sheet_cached

    try:
        raw = read_sheet_cached(
            SPREADSHEET_ID, f"'{REVIEW_TAB}'!A1:I{MAX_ROWS}", ttl=180, force_refresh=refresh
        )
    except Exception as exc:  # a missing or renamed tab must not break the SOP tab
        print(f"[sop] '{REVIEW_TAB}' tab unavailable, continuing without it: {exc}")
        return {}, {"ok": False, "reason": f"Tab unavailable: {exc}"}

    header_at = next(
        (
            i
            for i, row in enumerate(raw)
            if [_cell(row, c).lower() for c in range(3)] == list(REVIEW_HEADER_KEYS)
        ),
        None,
    )
    if header_at is None:
        print(f"[sop] '{REVIEW_TAB}' header row not found, continuing without it")
        return {}, {"ok": False, "reason": "Header row not found - its column names have changed"}

    header = [_cell(raw[header_at], c).lower() for c in range(len(raw[header_at]))]
    try:
        col_step = header.index("recommended next step")
    except ValueError:
        return {}, {"ok": False, "reason": "No 'Recommended next step' column in the header"}

    steps: dict[tuple[str, str], str] = {}
    for row in raw[header_at + 1:]:
        main = _cell(row, 1)
        name = _cell(row, 2)
        step = _cell(row, col_step)
        if main and name and step:
            steps[(main.lower(), name.lower())] = step
    return steps, {"ok": True, "reason": "", "rows": len(steps)}


def _read_tasks(refresh: bool = False) -> tuple[list[dict], dict]:
    """Fetch the Listings tab from Google and parse it into a task tree,
    with each row's recommended next step from the review tab joined on."""
    from services.sheets import read_sheet_cached

    # SOP structure changes rarely, and any owner/often edit invalidates this
    # cache via write_sheet → so a longer TTL is safe and cuts Google round-trips.
    raw = read_sheet_cached(
        SPREADSHEET_ID, f"'{SHEET_TAB}'!A1:H{MAX_ROWS}", ttl=180, force_refresh=refresh
    )
    tasks = _parse_rows(raw)

    steps, review = _review_next_steps(refresh=refresh)
    matched = 0
    for task in tasks:
        name = task["task"]
        task["next_step"] = steps.get((name.lower(), name.lower()), "")
        if task["next_step"]:
            matched += 1
        for subtask in task["subtasks"]:
            subtask["next_step"] = steps.get((name.lower(), subtask["subtask"].lower()), "")
            if subtask["next_step"]:
                matched += 1
    total = len(tasks) + sum(len(t["subtasks"]) for t in tasks)
    # What the Connection tab needs in order to tell the truth: not merely
    # "connected", but how many rows actually came back with a next step. A
    # renamed tab or an edited header then reads as "0 of 54" on screen instead
    # of silently blank cells with a green Connected badge above them.
    review.update({"tab": REVIEW_TAB, "matched": matched, "total": total})
    return tasks, review


# ── Daily auto-created instances ───────────────────────────────────

# Progress states for a daily instance (mirrors the work-order board).
STATUSES = ("open", "in_progress", "on_hold", "done")


# The daily table's shape cannot change while the process is running, so the
# DDL below is run ONCE per process rather than on every request. It used to run
# two to three times per page load, and `CREATE TABLE IF NOT EXISTS` still opens
# a write transaction even when it has nothing to do — so simply opening the SOP
# dashboard was taking the app.db write lock several times for no reason, and
# colliding with whichever background sync happened to hold it.
_daily_table_ready = False
_daily_table_lock = threading.Lock()


def _ensure_daily_table() -> None:
    global _daily_table_ready
    if _daily_table_ready:
        return
    with _daily_table_lock:
        if _daily_table_ready:
            return
        _create_daily_table()
        _daily_table_ready = True


def _create_daily_table() -> None:
    with get_db(write=True) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS sop_daily_task (
                run_date   TEXT NOT NULL,
                task       TEXT NOT NULL,
                subtask    TEXT NOT NULL DEFAULT '',
                owner      TEXT,
                status     TEXT NOT NULL DEFAULT 'open',
                done       INTEGER NOT NULL DEFAULT 0,
                done_at    TEXT,
                done_by    TEXT,
                PRIMARY KEY (run_date, task, subtask)
            );
            CREATE INDEX IF NOT EXISTS idx_sop_daily_date
                ON sop_daily_task(run_date);
            """
        )
        # Migrate older tables that predate the status column.
        cols = {r["name"] for r in conn.execute("PRAGMA table_info(sop_daily_task)")}
        if "status" not in cols:
            conn.execute("ALTER TABLE sop_daily_task ADD COLUMN status TEXT NOT NULL DEFAULT 'open'")
            conn.execute("UPDATE sop_daily_task SET status = 'done' WHERE done = 1")


_seeded: set = set()


def _seed_daily(run_date: str, tasks: list[dict]) -> None:
    """Create today's rows for every Daily task and its subtasks.

    Idempotent: INSERT OR IGNORE means an already-seeded day keeps whatever
    completion state it has.

    ponytail: seeded lazily on read rather than by a scheduler — a day with no
    reader simply gets seeded the next time someone opens the page. Move to a
    cron job only if backfilling untouched days ever matters.
    """
    rows = []
    for task in tasks:
        if not _is_daily(task["often"]):
            continue
        rows.append((run_date, task["task"], "", task["owner"]))
        for sub in task["subtasks"]:
            rows.append(
                (run_date, task["task"], sub["subtask"], sub["owner"] or task["owner"])
            )
    if not rows:
        return
    # Every page load used to take the app.db write lock here (~3-4s under contention)
    # even though the day was already seeded. Skip identical re-seeds in this process.
    signature = (run_date, frozenset(rows))
    if signature in _seeded:
        return

    _ensure_daily_table()
    with get_db(write=True) as conn:
        conn.executemany(
            "INSERT OR IGNORE INTO sop_daily_task (run_date, task, subtask, owner)"
            " VALUES (?, ?, ?, ?)",
            rows,
        )
    _seeded.clear()  # only today's signature is worth keeping
    _seeded.add(signature)


def _schedule_seed(run_date: str, tasks: list[dict]) -> None:
    """Seed today's rows after the response. The insert takes the write lock."""
    threading.Thread(target=_seed_daily, args=(run_date, tasks), daemon=True).start()


def _daily_state(run_date: str) -> dict[tuple[str, str], dict]:
    from database import app_tables_exist
    if not app_tables_exist(None, "sop_daily_task"):
        return {}
    with get_db() as conn:
        rows = conn.execute(
            "SELECT task, subtask, owner, status, done_at, done_by"
            " FROM sop_daily_task WHERE run_date = ?",
            (run_date,),
        ).fetchall()
    return {
        (row["task"], row["subtask"]): {
            "owner": row["owner"],
            "status": row["status"] or "open",
            "done": (row["status"] or "open") == "done",
            "done_at": row["done_at"],
            "done_by": row["done_by"],
        }
        for row in rows
    }


@router.get("/sheet")
def get_sop_sheet(
    date: Optional[str] = Query(None, description="YYYY-MM-DD, defaults to today"),
    refresh: bool = Query(False),
    user: dict = Depends(require_section(["tdo_sop", "sop"])),
):
    """Listings SOP tree, with today's auto-created Daily instances merged in."""
    _enforce_sop_feature(user, "listings", "first_overview")
    if refresh:
        _enforce_sop_feature(user, "refresh")
    run_date = date or date_type.today().isoformat()
    tasks, review = _read_tasks(refresh=refresh)
    # Seeding is a best-effort side effect of reading, never the point of the
    # request: the task tree above came from Google and is already complete and
    # correct. If the app.db write lock is held long enough that even the retries
    # give up, the right answer is to serve the dashboard and seed on the next
    # load — not to replace a working page with "database is locked", which is
    # what used to happen.
    state = _daily_state(run_date)
    _schedule_seed(run_date, tasks)

    for task in tasks:
        task["daily"] = _is_daily(task["often"])
        task["status"] = state.get((task["task"], ""))
        for sub in task["subtasks"]:
            sub["daily"] = task["daily"]
            sub["status"] = state.get((task["task"], sub["subtask"]))

    return {
        "spreadsheet_id": SPREADSHEET_ID,
        "sheet_tab": SHEET_TAB,
        "review_tab": REVIEW_TAB,
        "review_status": review,
        "tab_gids": _tab_gids(),
        "date": run_date,
        "tasks": tasks,
        "owners": sorted({t["owner"] for t in tasks if t["owner"]}),
        "frequencies": sorted({t["often"] for t in tasks if t["often"]}),
    }


# ── Wholesale Customer Service ─────────────────────────────────────
# A second department tab fed by the "Wholesale" sheet tab, but NOT by its
# structured block. The owner selected the trailing rows (in her sheet, 80-86):
# column A blank, column B the task name, column C the description, with Owner /
# Spot Checker / Often left empty for the team to fill in from the dashboard.
#
# WHY THIS IS NOT `_parse_rows`: that parser treats a blank column A as "this is
# a SUBTASK of the task above", which would bury all seven of these rows under
# "Wholesale Leads List". Here the same shape means the opposite — each row is a
# task in its own right — so it needs its own reader.
#
# WHY THE ROW NUMBERS ARE NOT HARDCODED: a single inserted row above would
# silently shift a fixed A79:H86 range onto the wrong data, and nothing on
# screen would say so. Instead the block is FOUND: it is the last run of
# consecutive "blank A, filled B" rows, and it must be separated from the
# structured block above by at least one completely empty row — which is exactly
# how it is laid out, and it survives edits above it.

WHOLESALE_TAB = settings.SOP_WHOLESALE_TAB


def _strip_leading_number(text: str) -> str:
    """Drop a hand-typed list number off the front of a description.

    The Wholesale block was written as a numbered list in the sheet ("2.Check
    the spreedsheets...", "5. Retail so check..."), and those numbers are an
    artefact of how it was typed — they do not line up with the rows once they
    are sorted or filtered, so on screen they only mislead. The sheet is left
    untouched; this is display-side only.
    """
    return re.sub(r"^\s*\d{1,2}\s*[.)]\s*", "", str(text or "")).strip()


def _row_is_blank(row: list) -> bool:
    return not any(str(c).strip() for c in row)


def _parse_wholesale_cs_rows(raw: list[list]) -> list[dict]:
    """The trailing "blank A, filled B" block of the Wholesale tab."""
    if len(raw) < 2:
        return []

    # Walk from the bottom up: collect the trailing block, then require that a
    # blank row sits immediately above it.
    idx = len(raw) - 1
    while idx >= 1 and _row_is_blank(raw[idx]):
        idx -= 1  # ignore trailing empties

    block: list[tuple[int, list]] = []
    while idx >= 1:
        row = raw[idx]
        if _row_is_blank(row):
            break
        if _cell(row, COL_TASK) or not _cell(row, COL_SUBTASK):
            # Hit the structured block (column A filled) with no blank row
            # between: the separator is missing, so claim nothing rather than
            # guess and show the wrong rows.
            return []
        block.append((idx + 1, row))  # +1 => 1-based sheet row
        idx -= 1

    block.reverse()
    return [
        {
            "sheet_row": sheet_row,
            "task": _cell(row, COL_SUBTASK),        # column B is the task here
            "description": _strip_leading_number(_cell(row, COL_DESCRIPTION)),
            "owner": _cell(row, COL_OWNER),
            "spot_checker": _cell(row, COL_SPOT_CHECKER),
            "often": _cell(row, COL_OFTEN),
            "length": _cell(row, COL_LENGTH),
            "subtasks": [],
        }
        for sheet_row, row in block
    ]


@router.get("/wholesale-cs/sheet")
def get_wholesale_cs_sheet(
    date: Optional[str] = Query(None, description="YYYY-MM-DD, defaults to today"),
    refresh: bool = Query(False),
    user: dict = Depends(require_section(["tdo_sop", "sop"])),
):
    """Wholesale Customer Service tasks, in the SAME shape as `/sop/sheet`.

    Identical response contract on purpose: the department tab reuses the SOP
    table component unchanged, so the two stay visually and behaviourally in
    step with no second implementation to keep in sync.
    """
    _enforce_sop_feature(user, "wholesale_cs")
    if refresh:
        _enforce_sop_feature(user, "refresh")
    from services.sheets import read_sheet_cached

    run_date = date or date_type.today().isoformat()
    raw = read_sheet_cached(
        SPREADSHEET_ID, f"'{WHOLESALE_TAB}'!A1:H{MAX_ROWS}", ttl=180, force_refresh=refresh
    )
    tasks = _parse_wholesale_cs_rows(raw)
    state = _daily_state(run_date)
    _schedule_seed(run_date, tasks)

    for task in tasks:
        task["daily"] = _is_daily(task["often"])
        task["status"] = state.get((task["task"], ""))

    return {
        "spreadsheet_id": SPREADSHEET_ID,
        "sheet_tab": WHOLESALE_TAB,
        "date": run_date,
        "tasks": tasks,
        "owners": sorted({t["owner"] for t in tasks if t["owner"]}),
        "frequencies": sorted({t["often"] for t in tasks if t["often"]}),
    }


class DailyStatus(BaseModel):
    task: str
    subtask: str = ""
    status: str  # one of STATUSES
    date: Optional[str] = None


@router.post("/daily/status")
def set_daily_status(
    data: DailyStatus,
    user: dict = Depends(require_section(["tdo_sop", "sop"])),
    edit: dict = Depends(authz.require_permission(authz.SOP_EDIT)),
):
    """Set the open / in_progress / done status of one of today's daily rows."""
    _enforce_sop_feature(user, "update_status")
    if data.status not in STATUSES:
        raise HTTPException(status_code=400, detail=f"status must be one of {STATUSES}")
    run_date = data.date or date_type.today().isoformat()
    is_done = data.status == "done"
    _ensure_daily_table()
    done_at = datetime.now().isoformat(timespec="seconds") if is_done else None
    done_by = (user.get("name") or user.get("email")) if is_done else None
    with get_db(write=True) as conn:
        # UPSERT, not UPDATE. Only DAILY rows get seeded by `_seed_daily`, so a
        # plain UPDATE silently changed nothing for every other row — the Today
        # control looked broken on Weekly, As Needed and Wholesale rows because
        # there was no row to update. Inserting on demand means any task can be
        # marked, and a seeded day keeps whatever it already had.
        conn.execute(
            """
            INSERT INTO sop_daily_task (run_date, task, subtask, status, done, done_at, done_by)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(run_date, task, subtask) DO UPDATE SET
                status = excluded.status,
                done = excluded.done,
                done_at = excluded.done_at,
                done_by = excluded.done_by
            """,
            (run_date, data.task, data.subtask, data.status,
             1 if is_done else 0, done_at, done_by),
        )
        conn.commit()
    return {"ok": True, "date": run_date, "status": data.status}


# Only these sheet columns may be edited from the dashboard.
# `task` is column A on a parent row and column B on a child; the CLIENT knows
# which it is looking at, so it names the field rather than the server guessing.
# Wholesale Customer Service rows are all "subtask" shaped — their name lives in
# column B — which is exactly why that distinction is a field and not a rule.
_EDITABLE_COLS = {
    "task": "A",
    "subtask": "B",
    "description": "C",
    "owner": "E",
    "spot_checker": "F",
    "often": "G",
}

# Only tabs this module actually serves may be written to. Without this the
# `tab` field would be an open door to any sheet in the spreadsheet.
_EDITABLE_TABS = {SHEET_TAB, settings.SOP_WHOLESALE_TAB}


class CellEdit(BaseModel):
    sheet_row: int
    field: str  # "owner", "spot_checker" or "often"
    value: str
    tab: Optional[str] = None  # defaults to the Listings tab


@router.post("/cell")
def edit_sop_cell(
    data: CellEdit,
    user: dict = Depends(require_section(["tdo_sop", "sop"])),
    edit: dict = Depends(authz.require_permission(authz.SOP_EDIT)),
):
    """Write a single Owner/Often cell back to the Listings sheet."""
    _enforce_sop_feature(user, "edit_rows")
    col = _EDITABLE_COLS.get(data.field)
    if not col:
        raise HTTPException(status_code=400, detail=f"field must be one of {list(_EDITABLE_COLS)}")
    if data.sheet_row < 2:
        raise HTTPException(status_code=400, detail="sheet_row must be a data row")

    # Wholesale Customer Service rows live on a different tab, and writing
    # their edits into Listings would silently corrupt unrelated rows at the
    # same row numbers — so the tab travels with the edit and is whitelisted.
    target_tab = (data.tab or SHEET_TAB).strip() or SHEET_TAB
    if target_tab not in _EDITABLE_TABS:
        raise HTTPException(status_code=400, detail=f"tab must be one of {sorted(_EDITABLE_TABS)}")
    _enforce_sop_feature(user, *(('wholesale_cs',) if target_tab == settings.SOP_WHOLESALE_TAB else ('listings', 'first_overview')))

    from services.sheets import write_sheet

    escaped_tab = target_tab.replace("'", "''")
    cell = f"'{escaped_tab}'!{col}{data.sheet_row}"
    write_sheet(SPREADSHEET_ID, cell, [[data.value]])
    return {"ok": True, "cell": cell, "value": data.value}


class CreateSopTask(BaseModel):
    task: str
    description: Optional[str] = ""
    owner: Optional[str] = "Unassigned"
    often: Optional[str] = "Daily"
    length: Optional[str] = "15 mins"
    spot_checker: Optional[str] = ""


@router.post("/task")
def create_sop_task(
    data: CreateSopTask,
    user: dict = Depends(require_section(["tdo_sop", "sop"])),
    edit: dict = Depends(authz.require_permission(authz.SOP_EDIT)),
):
    """Append a new Task row to the Listings Google Sheet."""
    if not data.task.strip():
        raise HTTPException(status_code=400, detail="Task title cannot be empty")

    from services.sheets import append_sheet_rows, invalidate_read_cache

    row_data = [
        data.task.strip(),            # Col A (Task)
        "",                           # Col B (Subtask)
        (data.description or "").strip(),  # Col C (Description)
        "",                           # Col D (Content - skip)
        (data.owner or "Unassigned").strip(), # Col E (Owner)
        (data.spot_checker or "").strip(),    # Col F (Spot Checker)
        (data.often or "Daily").strip(),      # Col G (Often)
        (data.length or "").strip(),          # Col H (Length)
    ]
    append_sheet_rows(SPREADSHEET_ID, f"'{SHEET_TAB}'!A:H", [row_data])
    invalidate_read_cache(SPREADSHEET_ID)
    return {"ok": True, "task": data.dict()}


@router.get("/connection")
def get_sop_connection_info(user: dict = Depends(require_section(["tdo_sop", "sop"]))):
    """Return live SOP Google Sheet connection diagnostics directly from config."""
    return {
        "spreadsheet_id": settings.SOP_SPREADSHEET_ID,
        "sheet_tab": settings.SOP_SHEET_TAB,
        "google_sheet_url": settings.SOP_SHEET_URL,
        "connected": True,
        "source": f"Listings tab ({settings.SOP_SHEET_TAB}) - live SOP source",
    }


if __name__ == "__main__":
    # Self-check for the sheet parser — no Google, no DB. Run: python routes/sop_sheet.py
    sample = [
        ["Tasks", "Subtask", "Description", "Content", "Owner", "Spot Checker", "Often", "Length"],
        ["Prepare Listings", "", "Prepares listings", "x", "Bisma", "Adelina", "Daily", ""],
        ["", "Product Preparation", "Gather assets", "x", "Bisma", "Adelina", "", ""],
        ["", "Content Creation", "Write content", "x", "Bisma", "Adelina", "", ""],
        ["Wholesale Listings", "", "List wholesale", "x", "Charisse", "", "As Needed", ""],
        ["", "", "", "", "", "", "", ""],  # blank spacer row is skipped
    ]
    parsed = _parse_rows(sample)
    assert len(parsed) == 2, parsed
    assert parsed[0]["task"] == "Prepare Listings"
    assert len(parsed[0]["subtasks"]) == 2, parsed[0]
    assert parsed[0]["subtasks"][0]["subtask"] == "Product Preparation"
    assert parsed[0]["subtasks"][0]["sheet_row"] == 3  # header is row 1
    assert _is_daily(parsed[0]["often"]) is True
    assert parsed[1]["task"] == "Wholesale Listings"
    assert parsed[1]["subtasks"] == []
    assert _is_daily(parsed[1]["often"]) is False
    # Ragged short row must not raise.
    assert _parse_rows([["Tasks"], ["Only Task"]])[0]["owner"] == ""
    print("sop_sheet self-check OK:", len(parsed), "tasks parsed")
