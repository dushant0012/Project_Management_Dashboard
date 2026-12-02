"""Order-only orchestration: replaceable sheet facts and durable team work.

This module deliberately does not import the generic custom-page renderer or
provider. Workbook identity is part of every persistence key, so reconnecting
cannot attach a previous workbook's notes to an unrelated order.
"""
from __future__ import annotations

import copy
import hashlib
import json
import logging
import threading
import time
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any

from database import get_db, get_user_db
from services import order_management_sheets as sheets
from services.order_management_order_lookup import order_facets
from services.custom_page_metadata import (
    LAST_UPDATED_COLUMN,
    attach_row_freshness,
    column_metadata,
    save_column_metadata,
)

QUEUES = ("Pickups", "Pick List", "RF Hold Orders", "RISKEY")
WORK_STATUSES = ("Open", "Pending", "In progress", "Complete")
MAX_WORK_STATUS_LENGTH = 60
FORCED_REFRESH_COALESCE_SECONDS = 10
SYNC_HISTORY_LIMIT = 15
PREVIEW_CACHE_SECONDS = 60
PREVIEW_CACHE_MAX = 32
MAX_ROWS = 20000
WORKBOOK_SNAPSHOT_VERSION = 2
_TERMINAL = {"done", "resolved", "complete", "completed", "shipped"}
_NO_STATUS = {"", "-", "—", "n/a", "na", "none"}
_NEGATIVE_STATUS_MARKERS = (
    "cancel", "oos", "out of stock", "not shipped", "unshipped",
    "not complete", "incomplete", "not done", "not ready", "not approved",
    "not received", "not clear", "unresolved", "no confirmation", "declin",
    "reject", "denied", "fraud", "block", "failed", "failure", "error",
    "missing", "pending", "waiting", "hold",
)
_POSITIVE_STATUS_MARKERS = (
    "done", "complete", "completed", "shipped", "resolved", "approved",
    "cleared", "clear", "received", "ready", "success",
)
_LOCK_POOL = tuple(threading.RLock() for _ in range(64))
_PREVIEW_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_PREVIEW_CACHE_LOCK = threading.Lock()
_SCHEMA_LOCK = threading.Lock()
_SCHEMA_READY = False
_LOG = logging.getLogger(__name__)


class OrderConflictError(ValueError):
    """The displayed work/source is no longer the version being edited."""


def _source_status_rank(value: Any) -> int:
    """Missing, negative, other and positive statuses in display order."""
    status = " ".join(str(value or "").strip().casefold().split())
    if status in _NO_STATUS:
        return 0
    # Check negatives first so "not shipped" never becomes positive because
    # it contains the positive word "shipped".
    if any(marker in status for marker in _NEGATIVE_STATUS_MARKERS):
        return 1
    if status in _TERMINAL or any(marker in status for marker in _POSITIVE_STATUS_MARKERS):
        return 3
    return 2


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _work_status(value: Any) -> str:
    status = " ".join(str(value or "").split())
    if not status or len(status) > MAX_WORK_STATUS_LENGTH or any(ord(character) < 32 for character in status):
        raise ValueError(f"Work status must be between 1 and {MAX_WORK_STATUS_LENGTH} characters")
    for default in WORK_STATUSES:
        if status.casefold() == default.casefold():
            return default
    return status


def _work_status_options(custom: list[str], used: list[str]) -> list[str]:
    options: list[str] = []
    seen: set[str] = set()
    for value in [*WORK_STATUSES, *custom, *used]:
        label = " ".join(str(value or "").split())
        key = label.casefold()
        if label and key not in seen:
            options.append(label)
            seen.add(key)
    return options


def _lock(page_id: str) -> threading.RLock:
    return _LOCK_POOL[int(hashlib.sha256(page_id.encode()).hexdigest()[:8], 16) % len(_LOCK_POOL)]


def ensure_schema() -> None:
    global _SCHEMA_READY
    if _SCHEMA_READY:
        return
    with _SCHEMA_LOCK:
        if _SCHEMA_READY:
            return
        with get_db(write=True) as conn:
            conn.executescript("""
                CREATE TABLE IF NOT EXISTS order_management_work (
                    page_id TEXT NOT NULL,
                    spreadsheet_id TEXT NOT NULL,
                    record_key TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'Pending',
                    assignee_id INTEGER,
                    notes TEXT NOT NULL DEFAULT '',
                    version INTEGER NOT NULL DEFAULT 1,
                    source_status_snapshot TEXT NOT NULL DEFAULT '',
                    updated_by INTEGER,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY(page_id, spreadsheet_id, record_key),
                    FOREIGN KEY(page_id) REFERENCES custom_pages(id) ON DELETE CASCADE
                );
                CREATE TABLE IF NOT EXISTS order_management_snapshots (
                    page_id TEXT NOT NULL,
                    spreadsheet_id TEXT NOT NULL,
                    data_json TEXT,
                    last_successful_refresh TEXT,
                    last_attempt TEXT,
                    warning TEXT,
                    PRIMARY KEY(page_id, spreadsheet_id),
                    FOREIGN KEY(page_id) REFERENCES custom_pages(id) ON DELETE CASCADE
                );
                CREATE TABLE IF NOT EXISTS order_management_identity_review (
                    page_id TEXT NOT NULL,
                    spreadsheet_id TEXT NOT NULL,
                    record_key TEXT NOT NULL,
                    PRIMARY KEY(page_id, spreadsheet_id, record_key),
                    FOREIGN KEY(page_id) REFERENCES custom_pages(id) ON DELETE CASCADE
                );
                CREATE TABLE IF NOT EXISTS order_management_page_leases (
                    page_id TEXT PRIMARY KEY,
                    token TEXT NOT NULL,
                    expires_at REAL NOT NULL,
                    FOREIGN KEY(page_id) REFERENCES custom_pages(id) ON DELETE CASCADE
                );
                CREATE TABLE IF NOT EXISTS order_management_status_options (
                    page_id TEXT NOT NULL,
                    status_key TEXT NOT NULL,
                    label TEXT NOT NULL,
                    created_by INTEGER,
                    created_at TEXT NOT NULL,
                    PRIMARY KEY(page_id, status_key),
                    FOREIGN KEY(page_id) REFERENCES custom_pages(id) ON DELETE CASCADE
                );
                CREATE TABLE IF NOT EXISTS order_management_sync_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    page_id TEXT NOT NULL,
                    spreadsheet_id TEXT NOT NULL,
                    started_at TEXT NOT NULL,
                    completed_at TEXT NOT NULL,
                    duration_ms INTEGER,
                    status TEXT NOT NULL,
                    row_count INTEGER,
                    error_message TEXT,
                    FOREIGN KEY(page_id) REFERENCES custom_pages(id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_order_sync_history_page_completed
                    ON order_management_sync_history(page_id, completed_at DESC, id DESC);
                CREATE TABLE IF NOT EXISTS order_management_creation_jobs (
                    id TEXT PRIMARY KEY,
                    created_by INTEGER NOT NULL,
                    title TEXT NOT NULL,
                    sheet_url TEXT NOT NULL,
                    template_type TEXT NOT NULL,
                    tools_config TEXT NOT NULL,
                    workspace_config TEXT NOT NULL,
                    status TEXT NOT NULL CHECK(status IN ('creating','ready','failed')),
                    page_id TEXT,
                    error TEXT,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                CREATE INDEX IF NOT EXISTS idx_order_creation_jobs_owner
                    ON order_management_creation_jobs(created_by, updated_at DESC);
                UPDATE order_management_work SET status='Open'
                WHERE TRIM(COALESCE(status,''))='';
                INSERT INTO order_management_sync_history
                    (page_id,spreadsheet_id,started_at,completed_at,duration_ms,status,row_count,error_message)
                SELECT snapshot.page_id,snapshot.spreadsheet_id,snapshot.last_successful_refresh,
                       snapshot.last_successful_refresh,NULL,'success',NULL,NULL
                FROM order_management_snapshots AS snapshot
                WHERE snapshot.last_successful_refresh IS NOT NULL
                  AND snapshot.rowid = (
                      SELECT latest.rowid FROM order_management_snapshots AS latest
                      WHERE latest.page_id=snapshot.page_id
                        AND latest.last_successful_refresh IS NOT NULL
                      ORDER BY latest.last_successful_refresh DESC LIMIT 1
                  )
                  AND NOT EXISTS (
                      SELECT 1 FROM order_management_sync_history AS history
                      WHERE history.page_id=snapshot.page_id
                  );
            """)
        _SCHEMA_READY = True


@contextmanager
def _mutation_lease(page_id: str):
    """Serialize source writes/reconnects across workers without a long DB tx."""
    token = uuid.uuid4().hex
    with get_db(write=True) as conn:
        # Check existence before inserting a foreign-key-bound lease.
        if not conn.execute("SELECT 1 FROM custom_pages WHERE id=?", (page_id,)).fetchone():
            raise LookupError("Order Management page not found")
        now = time.time()
        conn.execute("DELETE FROM order_management_page_leases WHERE page_id=? AND expires_at<=?", (page_id, now))
        if conn.execute("SELECT 1 FROM order_management_page_leases WHERE page_id=?", (page_id,)).fetchone():
            raise OrderConflictError("Another teammate is updating this workbook connection or source data. Wait for it to finish, refresh and retry")
        conn.execute("INSERT INTO order_management_page_leases(page_id,token,expires_at) VALUES (?,?,?)", (page_id, token, now + 300))
    try:
        yield
    finally:
        try:
            with get_db(write=True) as conn:
                conn.execute("DELETE FROM order_management_page_leases WHERE page_id=? AND token=?", (page_id, token))
        except Exception:
            # Do not turn a successful remote write into a misleading failure;
            # a crashed worker's lease also expires automatically.
            _LOG.warning("Could not release Order source-write lease for %s", page_id)


def _page(page_id: str) -> dict[str, Any]:
    with get_db() as conn:
        row = conn.execute(
            "SELECT id,title,template_type,data_source_id,source_type,sheet_url FROM custom_pages WHERE id=?",
            (page_id,),
        ).fetchone()
    if row is None:
        raise LookupError("Order Management page not found")
    page = dict(row)
    if (page["data_source_id"] or page["template_type"]) not in {"order", "dispatch"} or page["source_type"] != "sheet":
        raise ValueError("This endpoint is only available for sheet-backed Order Management pages")
    page["spreadsheet_id"] = sheets.validate_sheet_url(page["sheet_url"] or "")
    return page


def presentation_source_definitions(sheet_url: str) -> list[dict[str, str]]:
    """Return stable UI tabs without exposing or reading unrelated worksheets."""
    spreadsheet_id = sheets.validate_sheet_url(sheet_url)
    canonical_url = f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit"
    definitions = [
        ("pickups", "Pickups", "Pickups"),
        ("pick-list-warehouse", "Pick List", "Warehouse"),
        ("pick-list-sale-items", "Pick List", "Sale Items / Numeros"),
        ("pick-list-wholesale", "Pick List", "Wholesale"),
        ("risk-rf-holds", "RISKEY + RF Hold Orders", "Combined"),
        ("risky", "RISKEY", "Riskey"),
        ("rf-hold-orders", "RF Hold Orders", "RF Hold Orders"),
    ]
    return [
        {"id": f"orders-{spreadsheet_id}-{suffix}", "sheet_url": canonical_url, "tab_name": tab_name, "label": label}
        for suffix, tab_name, label in definitions
    ]


def _sources(workbook: dict[str, Any]) -> list[dict[str, str]]:
    return presentation_source_definitions(workbook["sheet_url"])


def _field_key(field: str) -> str:
    """Compare source headers without changing their displayed spelling."""
    return " ".join(str(field).split()).casefold()


_HIDDEN_PRESENTATION_FIELDS = {
    "work status", "assignee", "work notes", "needs review",
    "group", "source status", "source date",
}


def _is_presentable_field(field: str) -> bool:
    return _field_key(field) not in _HIDDEN_PRESENTATION_FIELDS


def _combined_source_fields(risky: dict[str, Any], rf_holds: dict[str, Any]) -> tuple[list[str], list[str]]:
    """Keep RISKEY fields first; RF only enriches matching RISKEY records."""
    risky_fields: list[str] = []
    seen: set[str] = set()
    for field in risky.get("fields", []):
        key = _field_key(field)
        if key and key not in seen and _is_presentable_field(field):
            risky_fields.append(field)
            seen.add(key)
    rf_only_fields: list[str] = []
    for field in rf_holds.get("fields", []):
        key = _field_key(field)
        if key == "rf" and "reviewer notes" in seen:
            continue
        if key and key not in seen and _is_presentable_field(field):
            rf_only_fields.append(field)
            seen.add(key)
    return risky_fields, rf_only_fields


def _queue_presentation_fields(queue: dict[str, Any]) -> list[str]:
    fields = [field for field in queue.get("fields", []) if _is_presentable_field(field)]
    visible_keys = {_field_key(field) for field in fields}
    for field in ("Vendor", "Store", "Assignee", "Work Status", LAST_UPDATED_COLUMN):
        if _field_key(field) not in visible_keys:
            fields.append(field)
            visible_keys.add(_field_key(field))
    return fields


def _combined_risk_hold_fields(risky: dict[str, Any], rf_holds: dict[str, Any]) -> list[str]:
    risky_fields, rf_only_fields = _combined_source_fields(risky, rf_holds)
    fields = [*risky_fields, *rf_only_fields]
    visible_keys = {_field_key(field) for field in fields}
    for field in ("Vendor", "Store", "Assignee", "Work Status", LAST_UPDATED_COLUMN):
        if _field_key(field) not in visible_keys:
            fields.append(field)
            visible_keys.add(_field_key(field))
    return fields


def _presentation_fields(queues: dict[str, dict[str, Any]]) -> list[list[str]]:
    """Columns for the seven logical tables, in their visible left-to-right order."""
    identity = ["Order #", "SKU"]
    lookup = ["Vendor", "Store"]
    workflow = ["Assignee", "Work Status", LAST_UPDATED_COLUMN]
    # Pickups' unnamed "Column A" is the item identifier, already shown as SKU.
    pickup_fields = [field for field in queues["Pickups"]["fields"] if _is_presentable_field(field) and field != "Column A"]
    pickups = list(dict.fromkeys([*identity, *pickup_fields, *lookup, *workflow]))
    pick_list = queues["Pick List"]
    # Pick List uses its real Sheet columns (for example
    # "Status / OOS / Notes") and already exposes its real Date column.
    pick_workflow = workflow
    pick_groups = []
    for group in sheets.PICK_GROUPS:
        group_fields = list(dict.fromkeys([
            *identity,
            *[field for field in pick_list.get("fields_by_group", {}).get(group, []) if _is_presentable_field(field)],
            *lookup,
            *pick_workflow,
        ]))
        # Keep the Sheet's real Date column first for Pick List.
        pick_groups.append([
            *[field for field in group_fields if field.casefold() == "date"],
            *[field for field in group_fields if field.casefold() != "date"],
        ])
    risky = queues["RISKEY"]
    rf_holds = queues["RF Hold Orders"]
    return [
        pickups,
        *pick_groups,
        _combined_risk_hold_fields(risky, rf_holds),
        _queue_presentation_fields(risky),
        _queue_presentation_fields(rf_holds),
    ]


def _validated_workbook(url: str) -> dict[str, Any]:
    sheets.validate_sheet_url(url)
    workbook = sheets.load_workbook(url)
    by_name = {queue["name"]: queue for queue in workbook["queues"]}
    if any(name not in by_name for name in QUEUES):
        raise ValueError("The workbook must contain Pickups, Pick List, RF Hold Orders and RISKEY")
    # A gateway must never accidentally broaden the operational scope.
    workbook["queues"] = [by_name[name] for name in QUEUES]
    if sum(len(queue["rows"]) for queue in workbook["queues"]) > MAX_ROWS:
        raise ValueError(f"This workbook exceeds the {MAX_ROWS:,} item-line limit; archive completed source rows before connecting")
    # Do not persist the gateway's duplicate raw sheet arrays/formula mapping.
    workbook["queues"] = [
        {**{key: value for key, value in queue.items() if not key.startswith("_") and key != "rows"},
         "rows": [{key: value for key, value in row.items() if not key.startswith("_") or key == "_base_key"}
                  for row in queue["rows"]]}
        for queue in workbook["queues"]
    ]
    # Version persisted Sheet metadata as well as rows. Version 2 adds native
    # Google Sheets dropdown rules (for example RISKEY -> Review status).
    workbook["snapshot_version"] = WORKBOOK_SNAPSHOT_VERSION
    return workbook


def _remember_preview(workbook: dict[str, Any]) -> None:
    """Reuse a recent validated preview instead of downloading it at create."""
    now = time.monotonic()
    with _PREVIEW_CACHE_LOCK:
        expired = [key for key, (created, _) in _PREVIEW_CACHE.items() if now - created >= PREVIEW_CACHE_SECONDS]
        for key in expired:
            _PREVIEW_CACHE.pop(key, None)
        if len(_PREVIEW_CACHE) >= PREVIEW_CACHE_MAX:
            oldest = min(_PREVIEW_CACHE, key=lambda key: _PREVIEW_CACHE[key][0])
            _PREVIEW_CACHE.pop(oldest, None)
        _PREVIEW_CACHE[workbook["spreadsheet_id"]] = (now, copy.deepcopy(workbook))


def _recent_preview(spreadsheet_id: str) -> dict[str, Any] | None:
    now = time.monotonic()
    with _PREVIEW_CACHE_LOCK:
        cached = _PREVIEW_CACHE.get(spreadsheet_id)
        if cached is None:
            return None
        if now - cached[0] >= PREVIEW_CACHE_SECONDS:
            _PREVIEW_CACHE.pop(spreadsheet_id, None)
            return None
        return copy.deepcopy(cached[1])


def preview(sheet_url: str) -> dict[str, Any]:
    workbook = _validated_workbook(sheet_url)
    _remember_preview(workbook)
    return {
        "sheet_url": workbook["sheet_url"], "spreadsheet_id": workbook["spreadsheet_id"],
        "queues": [{"name": queue["name"], "count": len(queue["rows"]), "fields": queue["fields"],
                    "groups": queue["groups"], "fields_by_group": queue.get("fields_by_group", {})}
                   for queue in workbook["queues"]],
    }


def _store_snapshot(conn: Any, page_id: str, workbook: dict[str, Any]) -> str:
    timestamp = _now()
    conn.execute("""
        INSERT INTO order_management_snapshots
          (page_id,spreadsheet_id,data_json,last_successful_refresh,last_attempt,warning)
        VALUES (?,?,?,?,?,NULL)
        ON CONFLICT(page_id,spreadsheet_id) DO UPDATE SET
          data_json=excluded.data_json,last_successful_refresh=excluded.last_successful_refresh,
          last_attempt=excluded.last_attempt,warning=NULL
    """, (page_id, workbook["spreadsheet_id"], json.dumps(workbook), timestamp, timestamp))
    # Once ambiguous, a previously bound key must not silently inherit work
    # again if a duplicate later disappears. It remains explicitly for review.
    for queue in workbook["queues"]:
        for row in queue["rows"]:
            if row.get("identity_warning"):
                conn.execute("""INSERT OR IGNORE INTO order_management_identity_review
                    (page_id,spreadsheet_id,record_key) VALUES (?,?,?)""",
                    (page_id, workbook["spreadsheet_id"], row.get("_base_key") or row["key"]))
    return timestamp


def _workbook_row_count(workbook: dict[str, Any]) -> int:
    return sum(len(queue.get("rows", [])) for queue in workbook.get("queues", []))


def _record_sync(
    conn: Any,
    page_id: str,
    spreadsheet_id: str,
    *,
    started_at: str,
    completed_at: str,
    duration_ms: int | None,
    status: str,
    row_count: int | None,
    error_message: str | None = None,
) -> None:
    """Persist one real workbook read and keep the per-page log bounded."""
    conn.execute("""INSERT INTO order_management_sync_history
        (page_id,spreadsheet_id,started_at,completed_at,duration_ms,status,row_count,error_message)
        VALUES (?,?,?,?,?,?,?,?)""", (
        page_id, spreadsheet_id, started_at, completed_at, duration_ms,
        status, row_count, error_message,
    ))
    conn.execute("""DELETE FROM order_management_sync_history
        WHERE page_id=? AND id NOT IN (
            SELECT id FROM order_management_sync_history
            WHERE page_id=? ORDER BY completed_at DESC,id DESC LIMIT ?
        )""", (page_id, page_id, SYNC_HISTORY_LIMIT))


def _sync_history(page_id: str) -> list[dict[str, Any]]:
    with get_db() as conn:
        rows = conn.execute("""SELECT id,started_at,completed_at,duration_ms,status,row_count,error_message
            FROM order_management_sync_history
            WHERE page_id=? ORDER BY completed_at DESC,id DESC LIMIT ?""",
            (page_id, SYNC_HISTORY_LIMIT)).fetchall()
    return [dict(row) for row in rows]


def _require_visible_rows(workbook: dict[str, Any]) -> None:
    if not any(queue.get("rows") for queue in workbook.get("queues", [])):
        raise ValueError("The Order workbook does not contain any non-empty rows to show")


def create_page(
    title: str,
    sheet_url: str,
    template_type: str = "order",
    *,
    tools_config: dict | None = None,
    workspace_config: dict | None = None,
    _workbook: dict[str, Any] | None = None,
    _creation_job_id: str | None = None,
) -> dict[str, Any]:
    from services.custom_page_templates import validate_template_type
    template_type = validate_template_type(template_type)
    title = title.strip()
    if not title or len(title) > 100:
        raise ValueError("Enter a page title of 1–100 characters")
    spreadsheet_id = sheets.validate_sheet_url(sheet_url)
    workbook = copy.deepcopy(_workbook) if _workbook is not None else _recent_preview(spreadsheet_id)
    workbook = workbook or _validated_workbook(sheet_url)
    if workbook.get("spreadsheet_id") != spreadsheet_id:
        raise ValueError("The checked workbook no longer matches the requested Google Sheet")
    _require_visible_rows(workbook)
    ensure_schema()
    page_id = f"custom-page-{uuid.uuid4().hex[:16]}"
    tools = {name: True for name in ("search", "filter", "table", "columns", "sorting", "pagination")}
    tools.update({key: bool(value) for key, value in (tools_config or {}).items() if key in tools})
    workspace = copy.deepcopy(workspace_config or {})
    # Workbook source and presentation are independent. Master must remain
    # identifiable in the page catalogue without changing Order data access.
    selected_template = "custom" if workspace.pop("use_master_template", False) is True else template_type
    active_ids = {user["id"] for user in _active_users()}
    requested = workspace.get("reach_out_user_ids", [])
    if not isinstance(requested, list) or len(requested) > 1000:
        raise ValueError("Invalid Reach out users selection")
    workspace["reach_out_user_ids"] = list(dict.fromkeys(value for value in requested if isinstance(value, int) and value in active_ids))
    dashboard = workspace.setdefault("dashboard", {})
    if not isinstance(dashboard, dict):
        raise ValueError("Invalid dashboard settings")
    pin_config = dashboard.get("pinned_columns_by_tab", {})
    if not isinstance(pin_config, dict) or not isinstance(pin_config.get("all", []), list):
        raise ValueError("Invalid pinned columns")
    requested_pins = pin_config.get("all", [])[:2]
    work_fields = {"Order #", "SKU", "Assignee", "Work Status"}
    queues_by_name = {queue["name"]: queue for queue in workbook["queues"]}
    dashboard["pinned_columns_by_tab"] = {
        source["id"]: [name for name in requested_pins if isinstance(name, str) and name in set(fields) | work_fields]
        for source, fields in zip(_sources(workbook), _presentation_fields(queues_by_name))
    }
    encoded_workspace = json.dumps(workspace, ensure_ascii=False)
    if len(encoded_workspace.encode("utf-8")) > 100_000:
        raise ValueError("Custom page workspace is too large")
    with get_db(write=True) as conn:
        conn.execute("""INSERT INTO custom_pages
            (id,title,icon,template_type,data_source_id,source_type,sheet_url,tab_name,sources_json,tools_config,workspace_config)
            VALUES (?,?,'ClipboardList',?,?,'sheet',?,'Pickups',?,?,?)""",
            (page_id, title, selected_template, template_type, workbook["sheet_url"], json.dumps(_sources(workbook)), json.dumps(tools), encoded_workspace))
        timestamp = _store_snapshot(conn, page_id, workbook)
        _record_sync(
            conn, page_id, workbook["spreadsheet_id"],
            started_at=timestamp, completed_at=timestamp, duration_ms=None,
            status="success", row_count=_workbook_row_count(workbook),
        )
        if _creation_job_id:
            updated = conn.execute("""UPDATE order_management_creation_jobs
                SET status='ready',page_id=?,error=NULL,updated_at=CURRENT_TIMESTAMP
                WHERE id=? AND status='creating'""", (page_id, _creation_job_id))
            if updated.rowcount != 1:
                raise OrderConflictError("This Order page creation job is no longer active")
    return {"status": "ready", "id": page_id, "title": title, "initial_sync_pending": False}


def create_page_from_recent_preview(
    title: str,
    sheet_url: str,
    template_type: str = "order",
    *,
    tools_config: dict | None = None,
    workspace_config: dict | None = None,
) -> dict[str, Any] | None:
    spreadsheet_id = sheets.validate_sheet_url(sheet_url)
    workbook = _recent_preview(spreadsheet_id)
    if workbook is None:
        return None
    return create_page(title, sheet_url, template_type, tools_config=tools_config, workspace_config=workspace_config, _workbook=workbook)


def start_page_creation(
    title: str,
    sheet_url: str,
    template_type: str,
    *,
    tools_config: dict[str, Any],
    workspace_config: dict[str, Any],
    created_by: int,
) -> dict[str, Any]:
    from services.custom_page_templates import validate_template_type

    clean_title = title.strip()
    if not clean_title or len(clean_title) > 100:
        raise ValueError("Enter a page title of 1–100 characters")
    clean_template = validate_template_type(template_type)
    spreadsheet_id = sheets.validate_sheet_url(sheet_url)
    canonical_url = f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit"
    encoded_tools = json.dumps(tools_config or {})
    encoded_workspace = json.dumps(workspace_config or {}, ensure_ascii=False)
    if len(encoded_workspace.encode("utf-8")) > 100_000:
        raise ValueError("Custom page workspace is too large")
    job_id = f"order-create-{uuid.uuid4().hex}"
    ensure_schema()
    with get_db(write=True) as conn:
        conn.execute("DELETE FROM order_management_creation_jobs WHERE updated_at < datetime('now','-1 day')")
        conn.execute("""INSERT INTO order_management_creation_jobs
            (id,created_by,title,sheet_url,template_type,tools_config,workspace_config,status)
            VALUES (?,?,?,?,?,?,?,'creating')""",
            (job_id, created_by, clean_title, canonical_url, clean_template, encoded_tools, encoded_workspace))
    return {"status": "creating", "job_id": job_id}


def complete_page_creation(job_id: str) -> None:
    ensure_schema()
    with get_db() as conn:
        row = conn.execute("SELECT * FROM order_management_creation_jobs WHERE id=?", (job_id,)).fetchone()
    if not row or row["status"] != "creating":
        return
    job = dict(row)
    try:
        workbook = _validated_workbook(job["sheet_url"])
        _require_visible_rows(workbook)
        _remember_preview(workbook)
        create_page(
            job["title"], job["sheet_url"], job["template_type"],
            tools_config=json.loads(job["tools_config"]),
            workspace_config=json.loads(job["workspace_config"]),
            _workbook=workbook,
            _creation_job_id=job_id,
        )
    except Exception as exc:
        message = str(exc) if isinstance(exc, ValueError) else "The Order workbook could not be loaded. Check its access and required tabs, then retry."
        _LOG.warning("Order page creation failed for job %s (%s)", job_id, type(exc).__name__)
        try:
            with get_db(write=True) as conn:
                conn.execute("""UPDATE order_management_creation_jobs
                    SET status='failed',error=?,updated_at=CURRENT_TIMESTAMP
                    WHERE id=? AND status='creating'""", (message[:500], job_id))
        except Exception:
            _LOG.exception("Could not record Order page creation failure for %s", job_id)


def page_creation_status(job_id: str, created_by: int) -> dict[str, Any]:
    if len(job_id) != 45 or not job_id.startswith("order-create-") or not job_id[13:].isalnum():
        raise LookupError("Order page creation job not found")
    ensure_schema()
    with get_db() as conn:
        row = conn.execute("""SELECT status,page_id,error FROM order_management_creation_jobs
            WHERE id=? AND created_by=?""", (job_id, created_by)).fetchone()
    if not row:
        raise LookupError("Order page creation job not found")
    return {"status": row["status"], "page_id": row["page_id"], "error": row["error"]}


def _snapshot(page: dict[str, Any], *, refresh: bool = False, strict: bool = False) -> dict[str, Any]:
    """Shared short-lived last-good cache; a failed read never replaces its data."""
    with get_db() as conn:
        existing = conn.execute("""SELECT * FROM order_management_snapshots
            WHERE page_id=? AND spreadsheet_id=?""", (page["id"], page["spreadsheet_id"])).fetchone()
    existing = dict(existing) if existing else {}
    existing_workbook = json.loads(existing["data_json"]) if existing.get("data_json") else None
    last_attempt = existing.get("last_attempt")
    age = (datetime.now(timezone.utc) - datetime.fromisoformat(last_attempt)).total_seconds() if last_attempt else float("inf")
    # Only an explicit manual/automatic refresh reads Google Sheets once a
    # last-good snapshot exists. Ordinary tab, search and filter requests must
    # remain cache-only so UI interactions cannot accidentally synchronize it.
    stale_schema = bool(existing_workbook) and existing_workbook.get("snapshot_version") != WORKBOOK_SNAPSHOT_VERSION
    should_refresh = not existing_workbook or ((refresh or stale_schema) and age >= FORCED_REFRESH_COALESCE_SECONDS) or strict
    if should_refresh:
        started_at = _now()
        started_clock = time.perf_counter()
        try:
            workbook = _validated_workbook(page["sheet_url"])
            with get_db(write=True) as conn:
                timestamp = _store_snapshot(conn, page["id"], workbook)
                _record_sync(
                    conn, page["id"], page["spreadsheet_id"],
                    started_at=started_at, completed_at=timestamp,
                    duration_ms=max(0, round((time.perf_counter() - started_clock) * 1000)),
                    status="success", row_count=_workbook_row_count(workbook),
                )
            return {"workbook": workbook, "last_successful_refresh": timestamp, "warning": None}
        except Exception as exc:
            _LOG.warning("Order workbook refresh failed for page %s (%s)", page["id"], type(exc).__name__)
            warning = "Refresh failed. Showing the last successful data."
            completed_at = _now()
            with get_db(write=True) as conn:
                conn.execute("""INSERT INTO order_management_snapshots
                    (page_id,spreadsheet_id,last_attempt,warning) VALUES (?,?,?,?)
                    ON CONFLICT(page_id,spreadsheet_id) DO UPDATE SET last_attempt=excluded.last_attempt,warning=excluded.warning""",
                    (page["id"], page["spreadsheet_id"], completed_at, warning))
                _record_sync(
                    conn, page["id"], page["spreadsheet_id"],
                    started_at=started_at, completed_at=completed_at,
                    duration_ms=max(0, round((time.perf_counter() - started_clock) * 1000)),
                    status="failed", row_count=None,
                    error_message="Google Sheets could not be reached; the previous data was kept.",
                )
            if strict or not existing.get("data_json"):
                raise
            existing["warning"] = warning
    return {"workbook": existing_workbook,
            "last_successful_refresh": existing.get("last_successful_refresh"), "warning": existing.get("warning")}


def _active_users() -> list[dict[str, Any]]:
    with get_user_db() as conn:
        return [dict(row) for row in conn.execute("""SELECT id,name FROM users_data
            WHERE COALESCE(is_active,1)=1 AND name IS NOT NULL AND TRIM(name)!='' ORDER BY name,id""").fetchall()]


def _facet_labels(values: list[Any]) -> list[str]:
    distinct: dict[str, str] = {}
    for raw in values:
        label = " ".join(str(raw or "").strip().split())
        if label:
            distinct.setdefault(label.casefold(), label)
    return sorted(distinct.values(), key=str.casefold)


def _enrich_order_rows(
    queues: list[dict[str, Any]],
    facets: dict[str, dict[str, list[str]]],
) -> tuple[list[str], list[str]]:
    vendor_options: dict[str, str] = {}
    store_options: dict[str, str] = {}
    # Order lookups list the vendor of EVERY line item in the order, so an
    # item row (Pickups / Pick List) would show all of them. Resolve the row's
    # own SKU against the product catalog first; fall back to the order list.
    from services.custom_page_oos import extract_oos_style, lookup_catalog
    skus = sorted({str(row.get("sku") or "").strip() for queue in queues for row in queue["rows"] if str(row.get("sku") or "").strip()})
    catalog = lookup_catalog([extract_oos_style(sku) for sku in skus], skus) if skus else {}
    for queue in queues:
        for row in queue["rows"]:
            lookup = _lookup_values(row, facets)
            source_fields = row.get("source_fields") or {}
            sku = str(row.get("sku") or "").strip()
            item_vendor = sku and ((catalog.get(sku.upper()) or {}).get("vendor") or (catalog.get(extract_oos_style(sku).upper()) or {}).get("vendor"))
            row["vendors"] = _facet_labels([
                *([item_vendor] if item_vendor else lookup["vendors"]),
                source_fields.get("Vendor") or source_fields.get("Supplier"),
            ])
            row["stores"] = _facet_labels([
                *lookup["stores"],
                source_fields.get("Store"),
            ])
            for value in row["vendors"]:
                vendor_options.setdefault(value.casefold(), value)
            for value in row["stores"]:
                store_options.setdefault(value.casefold(), value)
    return (
        sorted(vendor_options.values(), key=str.casefold),
        sorted(store_options.values(), key=str.casefold),
    )


def _dashboard(page: dict[str, Any], snapshot: dict[str, Any], *, can_edit: bool) -> dict[str, Any]:
    workbook = snapshot["workbook"]
    with get_db() as conn:
        work = {row["record_key"]: dict(row) for row in conn.execute("""SELECT * FROM order_management_work
            WHERE page_id=? AND spreadsheet_id=?""", (page["id"], page["spreadsheet_id"])).fetchall()}
        custom_statuses = [row[0] for row in conn.execute("""SELECT label FROM order_management_status_options
            WHERE page_id=? ORDER BY created_at,status_key""", (page["id"],)).fetchall()]
        quarantined = {row[0] for row in conn.execute("""SELECT record_key FROM order_management_identity_review
            WHERE page_id=? AND spreadsheet_id=?""", (page["id"], page["spreadsheet_id"])).fetchall()}
    queues = []
    # Only documented public fields leave this service. Sheet row mappings and
    # formula metadata, if supplied by the gateway, stay server-side.
    fields = ("key", "queue", "group", "order_number", "sku", "source_status", "source_url",
              "source_version", "source_fields", "date", "date_field", "identity_warning", "editable_fields")
    for queue in workbook["queues"]:
        rows = []
        for original in queue["rows"]:
            row = {key: copy.deepcopy(original.get(key)) for key in fields}
            previous = work.get(row["key"])
            needs_identity_review = row["key"] in quarantined and not row.get("identity_warning")
            saved = previous if not row.get("identity_warning") and not needs_identity_review else None
            row["identity_review_required"] = bool(needs_identity_review)
            row["held_work"] = ({field: previous[field] for field in ("status", "assignee_id", "notes", "updated_at")}
                                if previous and needs_identity_review else None)
            status = "Open"
            row["work"] = {"status": saved["status"] if saved else status,
                           "assignee_id": saved["assignee_id"] if saved else None,
                           "notes": saved["notes"] if saved else "",
                           "version": previous["version"] if previous and needs_identity_review else saved["version"] if saved else 0,
                           "updated_at": saved["updated_at"] if saved else None,
                           "source_status_snapshot": previous["source_status_snapshot"] if previous and needs_identity_review else saved["source_status_snapshot"] if saved else row["source_status"]}
            row["conflict"] = bool(needs_identity_review or (saved and saved["source_status_snapshot"] != row["source_status"]))
            rows.append(row)
        # Rows without an Order # remain visible but always come after real
        # orders. Within both groups preserve the requested status ordering.
        rows.sort(key=lambda item: (
            0 if str(item.get("order_number") or "").strip() else 1,
            _source_status_rank(item["source_status"]),
        ))
        queues.append({"name": queue["name"], "fields": queue["fields"], "groups": queue["groups"],
                       "fields_by_group": queue.get("fields_by_group", {}),
                       "dropdown_options": queue.get("dropdown_options", {}), "rows": rows,
                       "pending_count": sum(row["work"]["status"] != "Complete" for row in rows),
                       "total_count": len(rows), "count_unit": "item lines"})
    facets, lookup_pending = order_facets(
        row["order_number"]
        for queue in queues
        for row in queue["rows"]
    )
    vendor_options, store_options = _enrich_order_rows(queues, facets)
    all_rows = [row for queue in queues for row in queue["rows"]]
    attach_row_freshness(
        page["id"],
        f"order:{page['spreadsheet_id']}",
        all_rows,
        id_field="key",
        observed_at=snapshot.get("last_successful_refresh"),
        explicit_updated_at={
            str(row["key"]): str(row.get("work", {}).get("updated_at") or "")
            for row in all_rows
            if row.get("work", {}).get("updated_at")
        },
        output_field="last_synced_updated",
    )
    return {"page": {"id": page["id"], "title": page["title"], "sheet_url": workbook["sheet_url"]},
            "queues": queues, "users": _active_users(), "can_edit": can_edit,
            "vendor_options": vendor_options,
            "store_options": store_options,
            "order_lookup_pending": lookup_pending,
            "work_status_options": _work_status_options(custom_statuses, [item["status"] for item in work.values()]),
            "custom_work_status_options": custom_statuses,
            "column_metadata": column_metadata(page["id"]),
            "last_successful_refresh": snapshot["last_successful_refresh"], "warning": snapshot["warning"],
            "sync_history": _sync_history(page["id"]),
            "initial_sync_pending": snapshot["last_successful_refresh"] is None and not snapshot["warning"]}


def dashboard_data(page_id: str, *, refresh: bool = False, can_edit: bool = False) -> dict[str, Any]:
    ensure_schema()
    page = _page(page_id)
    if refresh:
        # Serialize remote refreshes, but never make cache-only page reads wait
        # behind a slow Google request. SQLite swaps the completed snapshot
        # atomically when it is ready.
        with _lock(page_id):
            snapshot = _snapshot(page, refresh=True)
    else:
        snapshot = _snapshot(page)
    return _dashboard(page, snapshot, can_edit=can_edit)


def change_connection(page_id: str, sheet_url: str, expected_sheet_url: str) -> dict[str, Any]:
    ensure_schema()
    with _lock(page_id), _mutation_lease(page_id):
        with get_db() as conn:
            row = conn.execute(
                "SELECT id,title,template_type,data_source_id,source_type,sheet_url FROM custom_pages WHERE id=?",
                (page_id,),
            ).fetchone()
        if row is None or (row["data_source_id"] or row["template_type"]) not in {"order", "dispatch"}:
            raise LookupError("Order Management page not found")
        current_url = str(row["sheet_url"] or "")
        if current_url != expected_sheet_url:
            raise OrderConflictError("Another teammate changed the workbook. Refresh before changing it again")
        # Validate all four tabs BEFORE changing any configuration or snapshots.
        started_at = _now()
        started_clock = time.perf_counter()
        workbook = _validated_workbook(sheet_url)
        with get_db(write=True) as conn:
            result = conn.execute("""UPDATE custom_pages SET source_type='sheet',sheet_url=?,tab_name='Pickups',sources_json=?,updated_at=?
                WHERE id=? AND COALESCE(sheet_url,'')=?""", (workbook["sheet_url"], json.dumps(_sources(workbook)), _now(), page_id, current_url))
            if result.rowcount != 1:
                raise OrderConflictError("Another teammate changed the workbook. Refresh and retry")
            timestamp = _store_snapshot(conn, page_id, workbook)
            _record_sync(
                conn, page_id, workbook["spreadsheet_id"],
                started_at=started_at, completed_at=timestamp,
                duration_ms=max(0, round((time.perf_counter() - started_clock) * 1000)),
                status="success", row_count=_workbook_row_count(workbook),
            )
        return dashboard_data(page_id, can_edit=True)


def _record(snapshot: dict[str, Any], key: str) -> dict[str, Any]:
    if not key or len(key) > 250:
        raise ValueError("Invalid order item key")
    matches = [row for queue in snapshot["workbook"]["queues"] for row in queue["rows"] if row["key"] == key]
    if not matches:
        raise LookupError("This item is no longer in the connected workbook. Refresh the list")
    if len(matches) != 1 or matches[0].get("identity_warning"):
        raise OrderConflictError("This item has an ambiguous identity. Resolve duplicate order/SKU entries in the source before editing")
    return matches[0]


def save_work(page_id: str, key: str, payload: dict[str, Any], user_id: int | None) -> dict[str, Any]:
    ensure_schema()
    status = _work_status(payload.get("status"))
    if len(payload.get("notes", "")) > 20000:
        raise ValueError("Work notes cannot exceed 20,000 characters")
    assignee = payload.get("assignee_id")
    if assignee is not None and assignee not in {row["id"] for row in _active_users()}:
        raise ValueError("Assignee must be an active team member")
    with _lock(page_id):
        page = _page(page_id)
        snapshot = _snapshot(page)
        record = _record(snapshot, key)
        if record["source_version"] != payload.get("expected_source_version"):
            raise OrderConflictError("Source values changed. Refresh and review the item before saving")
        with get_db(write=True) as conn:
            current_page = conn.execute("SELECT sheet_url FROM custom_pages WHERE id=?", (page_id,)).fetchone()
            if not current_page or current_page[0] != page["sheet_url"]:
                raise OrderConflictError("The connected workbook changed. Refresh before saving")
            quarantine = conn.execute("""SELECT 1 FROM order_management_identity_review
                WHERE page_id=? AND spreadsheet_id=? AND record_key=?""", (page_id, page["spreadsheet_id"], key)).fetchone()
            if quarantine and not payload.get("acknowledge_source_change"):
                raise OrderConflictError("This item previously had an ambiguous identity. Review its held work and acknowledge the source identity before saving")
            previous = conn.execute("""SELECT * FROM order_management_work
                WHERE page_id=? AND spreadsheet_id=? AND record_key=?""", (page_id, page["spreadsheet_id"], key)).fetchone()
            revision = previous["version"] if previous else 0
            if revision != payload.get("expected_version"):
                raise OrderConflictError("A teammate updated this item. Refresh and review their changes before saving")
            if previous and previous["source_status_snapshot"] != record["source_status"] and not payload.get("acknowledge_source_change"):
                raise OrderConflictError("The original sheet status changed. Review and acknowledge the new status before saving")
            conn.execute("""INSERT INTO order_management_work
                (page_id,spreadsheet_id,record_key,status,assignee_id,notes,version,source_status_snapshot,updated_by,updated_at)
                VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(page_id,spreadsheet_id,record_key) DO UPDATE SET
                  status=excluded.status,assignee_id=excluded.assignee_id,notes=excluded.notes,version=excluded.version,
                  source_status_snapshot=excluded.source_status_snapshot,updated_by=excluded.updated_by,updated_at=excluded.updated_at""",
                (page_id, page["spreadsheet_id"], key, status, assignee, payload.get("notes", ""), revision + 1,
                 record["source_status"], user_id, _now()))
            if status not in WORK_STATUSES:
                conn.execute("""INSERT INTO order_management_status_options
                    (page_id,status_key,label,created_by,created_at) VALUES (?,?,?,?,?)
                    ON CONFLICT(page_id,status_key) DO UPDATE SET label=excluded.label""",
                    (page_id, status.casefold(), status, user_id, _now()))
            if quarantine:
                conn.execute("""DELETE FROM order_management_identity_review
                    WHERE page_id=? AND spreadsheet_id=? AND record_key=?""", (page_id, page["spreadsheet_id"], key))
        return _dashboard(page, snapshot, can_edit=True)


def _invalidate_snapshot(page: dict[str, Any]) -> None:
    with get_db(write=True) as conn:
        conn.execute("""UPDATE order_management_snapshots SET last_attempt=NULL
            WHERE page_id=? AND spreadsheet_id=?""", (page["id"], page["spreadsheet_id"]))


def _apply_written_record(snapshot: dict[str, Any], record_key: str, written: dict[str, Any]) -> None:
    """Apply a confirmed Google write to the safe persisted snapshot."""
    safe = {key: copy.deepcopy(value) for key, value in written.items() if not key.startswith("_") or key == "_base_key"}
    for queue in snapshot["workbook"]["queues"]:
        for index, record in enumerate(queue["rows"]):
            if record.get("key") == record_key:
                queue["rows"][index] = safe
                return
    raise LookupError("This item is no longer in the connected workbook. Refresh the list")


def _persist_confirmed_write(page: dict[str, Any], snapshot: dict[str, Any]) -> None:
    """Keep the shared cache current without re-downloading four worksheets."""
    try:
        with get_db(write=True) as conn:
            timestamp = _store_snapshot(conn, page["id"], snapshot["workbook"])
        snapshot["last_successful_refresh"] = timestamp
        snapshot["warning"] = None
    except Exception:
        # Google already accepted the write. Keep retries safe and make the
        # next read reconcile the workbook instead of reporting a false write
        # failure or leaving a seemingly fresh stale cache.
        _LOG.exception("Could not persist the confirmed Order Sheet write for %s", page["id"])
        _invalidate_snapshot(page)
        snapshot["warning"] = "The Sheet change was saved, but the shared dashboard cache could not be updated. Refresh to reconcile the latest workbook."


def _after_source_write(page: dict[str, Any]) -> dict[str, Any]:
    # Invalidate freshness, not data: a read failure after a successful write
    # keeps the old list and warns instead of falsely reporting a failed write.
    _invalidate_snapshot(page)
    return _dashboard(page, _snapshot(page, refresh=True), can_edit=True)


def update_source_row(page_id: str, key: str, expected_source_version: str, changes: dict[str, str]) -> dict[str, Any]:
    ensure_schema()
    if not changes or len(changes) > 100 or any(len(str(value)) > 20000 for value in changes.values()):
        raise ValueError("Provide 1–100 source fields with at most 20,000 characters each")
    with _lock(page_id), _mutation_lease(page_id):
        page = _page(page_id)
        snapshot = _snapshot(page)
        record = _record(snapshot, key)
        # An upstream timeout can happen AFTER Google applied a write. A
        # subsequent refresh must inspect the source, not return a fresh cache.
        _invalidate_snapshot(page)
        written = sheets.write_row(page["sheet_url"], key, expected_source_version, changes, record)
        _apply_written_record(snapshot, key, written)
        _persist_confirmed_write(page, snapshot)
        return _dashboard(page, snapshot, can_edit=True)


def delete_work_status(page_id: str, value: str) -> dict[str, Any]:
    """Delete a user-created status without rewriting any order work."""
    ensure_schema()
    status = _work_status(value)
    if status in WORK_STATUSES:
        raise ValueError("Built-in work statuses cannot be deleted")
    with _lock(page_id):
        page = _page(page_id)
        snapshot = _snapshot(page)
        with get_db(write=True) as conn:
            in_use = conn.execute("""SELECT 1 FROM order_management_work
                WHERE page_id=? AND spreadsheet_id=? AND LOWER(status)=LOWER(?) LIMIT 1""",
                (page_id, page["spreadsheet_id"], status)).fetchone()
            if in_use:
                raise OrderConflictError("Change orders using this work status before deleting it")
            conn.execute("""DELETE FROM order_management_status_options
                WHERE page_id=? AND status_key=?""", (page_id, status.casefold()))
        return _dashboard(page, snapshot, can_edit=True)


def add_source_row(page_id: str, queue: str, group: str, values: dict[str, str], expected_sheet_url: str) -> dict[str, Any]:
    ensure_schema()
    if queue not in QUEUES:
        raise ValueError("New source items can be added to Pickups, Pick List, RF Hold Orders, or RISKEY")
    if not values or len(values) > 100 or any(len(str(value)) > 20000 for value in values.values()):
        raise ValueError("Provide 1–100 source fields with at most 20,000 characters each")
    expected_id = sheets.validate_sheet_url(expected_sheet_url)
    with _lock(page_id), _mutation_lease(page_id):
        page = _page(page_id)
        if page["spreadsheet_id"] != expected_id:
            raise OrderConflictError("The connected workbook changed while this item was being drafted. Refresh before adding it")
        _invalidate_snapshot(page)
        sheets.add_row(page["sheet_url"], queue, group, values)
        return _after_source_write(page)


def _column_source_keys(queue: str, group: str) -> list[str]:
    if queue == "Pickups":
        return ["pickups"]
    if queue == "Pick List":
        return [{
            "Warehouse": "pick-list-warehouse",
            "Sale Items / Numeros": "pick-list-sale-items",
            "Wholesale": "pick-list-wholesale",
        }.get(group, "pick-list-warehouse")]
    if queue == "RISKEY":
        return ["risky"]
    if queue == "RF Hold Orders":
        return ["rf-hold-orders"]
    return ["risk-rf-holds", "risky", "rf-hold-orders"]


def add_source_column(
    page_id: str,
    queue: str,
    group: str,
    name: str,
    expected_sheet_url: str,
    *,
    column_type: str = "text",
    options: list[str] | None = None,
    initial_value: str = "",
) -> dict[str, Any]:
    ensure_schema()
    if queue not in (*QUEUES, "RISKEY + RF Hold Orders"):
        raise ValueError("Choose one of the four order queues")
    expected_id = sheets.validate_sheet_url(expected_sheet_url)
    with _lock(page_id), _mutation_lease(page_id):
        page = _page(page_id)
        if page["spreadsheet_id"] != expected_id:
            raise OrderConflictError("The connected workbook changed. Refresh before adding a source column")
        _invalidate_snapshot(page)
        target_queues = ("RISKEY", "RF Hold Orders") if queue == "RISKEY + RF Hold Orders" else (queue,)
        for target_queue in target_queues:
            sheets.add_column(
                page["sheet_url"], target_queue, group, name,
                column_type=column_type, options=options or [], initial_value=initial_value,
            )
        for source_key in _column_source_keys(queue, group):
            save_column_metadata(
                page_id, source_key, name,
                data_type="date" if column_type == "date" else "boolean" if column_type == "boolean" else "url" if column_type == "url" else "text",
                ui_type=column_type, options=options or [],
            )
        return _after_source_write(page)


def _lookup_values(record: dict[str, Any], facets: dict[str, dict[str, list[str]]]) -> dict[str, list[str]]:
    values = facets.get(str(record.get("order_number") or "").strip().lstrip("#").casefold(), {})
    return {
        "vendors": list(values.get("vendors", [])),
        "stores": list(values.get("stores", [])),
    }


def _project_record(
    record: dict[str, Any],
    user_names: dict[int, str],
    facets: dict[str, dict[str, list[str]]],
) -> dict[str, str]:
    lookup = _lookup_values(record, facets)
    assignee_id = record["work"].get("assignee_id")
    return {
        **{field: value for field, value in record["source_fields"].items()
           if _is_presentable_field(field) and not (record["queue"] == "Pickups" and field == "Column A")},
        "Order #": record["order_number"],
        "SKU": record["sku"],
        **({"Vendor": "\n".join(record.get("vendors") or lookup["vendors"])} if record.get("vendors") or lookup["vendors"] else {}),
        **({"Store": "\n".join(lookup["stores"])} if lookup["stores"] else {}),
        "Assignee": user_names.get(assignee_id, "Former team member") if assignee_id is not None else "Unassigned",
        "Work Status": record["work"]["status"],
        LAST_UPDATED_COLUMN: str(record.get("last_synced_updated") or ""),
        "_row_id": record["key"],
        "_source_url": record["source_url"],
        "_source_status": record["source_status"],
    }


def _joined(records: list[dict[str, Any]], field: str) -> str:
    values = []
    for record in records:
        value = str(record.get("source_fields", {}).get(field) or "").strip()
        if value and value not in values:
            values.append(value)
    return "\n".join(values)


def _combined_risk_holds(
    risky: dict[str, Any],
    rf_holds: dict[str, Any],
    user_names: dict[int, str],
    facets: dict[str, dict[str, list[str]]] | None = None,
) -> tuple[list[str], list[dict[str, str]]]:
    """Show RISKEY orders and enrich only exact matches from RF Hold Orders.

    Duplicate lines are collapsed only for presentation: distinct cell values
    are newline-separated and all original records remain in the dashboard for
    detail/history actions. RF-only rows never create dashboard records.
    """
    facets = facets or {}
    grouped: dict[str, list[dict[str, Any]]] = {}
    order_keys: list[str] = []
    for record in risky["rows"]:
        key = str(record["order_number"] or "").strip().casefold()
        if not key:
            continue
        if key not in grouped:
            grouped[key] = []
            order_keys.append(key)
        grouped[key].append(record)
    rf_by_order: dict[str, list[dict[str, Any]]] = {}
    for record in rf_holds["rows"]:
        key = str(record["order_number"] or "").strip().casefold()
        if key in grouped:
            rf_by_order.setdefault(key, []).append(record)

    risky_fields, rf_only_fields = _combined_source_fields(risky, rf_holds)
    headers = _combined_risk_hold_fields(risky, rf_holds)
    source_field_keys = {_field_key(field) for field in (*risky_fields, *rf_only_fields)}
    rf_fields_by_key = {_field_key(field): field for field in rf_holds.get("fields", [])}
    ranked_rows: list[tuple[int, dict[str, str]]] = []
    for key in order_keys:
        risk_records = grouped[key]
        rf_records = rf_by_order.get(key, [])
        records = [*risk_records, *rf_records]
        primary = risk_records[0]
        row: dict[str, str] = {}
        for field in risky_fields:
            if _field_key(field) == "order #":
                row[field] = primary["order_number"]
            else:
                value = _joined(risk_records, field)
                if not value and _field_key(field) == "reviewer notes":
                    rf_reviewer_field = rf_fields_by_key.get("rf")
                    value = _joined(rf_records, rf_reviewer_field) if rf_reviewer_field else ""
                row[field] = value
        for field in rf_only_fields:
            row[field] = _joined(rf_records, field)

        source_statuses = []
        for record in records:
            value = str(record["source_status"] or "").strip()
            if value:
                labelled = f"{record['queue']}: {value}"
                if labelled not in source_statuses:
                    source_statuses.append(labelled)
        lookup = _lookup_values(primary, facets)
        vendors = primary.get("vendors") or lookup["vendors"]
        stores = primary.get("stores") or lookup["stores"]
        workflow_values = {
            **({"Vendor": "\n".join(vendors)} if vendors else {}),
            **({"Store": "\n".join(stores)} if stores else {}),
            "Assignee": user_names.get(primary["work"].get("assignee_id"), "Former team member") if primary["work"].get("assignee_id") is not None else "Unassigned",
            "Work Status": primary["work"]["status"],
            LAST_UPDATED_COLUMN: max(
                (str(record.get("last_synced_updated") or "") for record in records),
                default="",
            ),
            "_row_id": primary["key"],
            "_source_url": primary["source_url"],
            "_source_status": "\n".join(source_statuses),
            "_merged_record_keys": json.dumps([record["key"] for record in records]),
        }
        row.update({
            field: value for field, value in workflow_values.items()
            if field.startswith("_") or _field_key(field) not in source_field_keys
        })
        ranked_rows.append((min(_source_status_rank(record["source_status"]) for record in records), row))
    ranked_rows.sort(key=lambda item: item[0])
    return headers, [row for _, row in ranked_rows]


def presentation_sources(page_id: str, *, refresh: bool = False) -> tuple[dict, list[dict[str, str]], list[tuple[list[str], list[dict[str, str]]]]]:
    """Project the guarded snapshot into the shared template table contract.

    Source reads, saved work and identity handling stay in the dedicated service.
    The shared renderer must never reload these sheets with its row-one parser.
    """
    dashboard = dashboard_data(page_id, refresh=refresh)
    queues = {queue["name"]: queue for queue in dashboard["queues"]}
    user_names = {user["id"]: user["name"] for user in dashboard["users"]}
    facets = {
        str(record.get("order_number") or "").strip().lstrip("#").casefold(): {
            "vendors": record.get("vendors", []),
            "stores": record.get("stores", []),
        }
        for queue in dashboard["queues"]
        for record in queue["rows"]
        if str(record.get("order_number") or "").strip()
    }
    fields = _presentation_fields(queues)
    pickups = [_project_record(record, user_names, facets) for record in queues["Pickups"]["rows"]]
    pick_groups = [
        [_project_record(record, user_names, facets) for record in queues["Pick List"]["rows"] if record["group"] == group]
        for group in sheets.PICK_GROUPS
    ]
    combined_headers, combined_rows = _combined_risk_holds(queues["RISKEY"], queues["RF Hold Orders"], user_names, facets)
    risky_rows = [_project_record(record, user_names, facets) for record in queues["RISKEY"]["rows"]]
    rf_hold_rows = [_project_record(record, user_names, facets) for record in queues["RF Hold Orders"]["rows"]]
    projected = [
        (fields[0], pickups),
        *((fields[index + 1], rows) for index, rows in enumerate(pick_groups)),
        (combined_headers, combined_rows),
        (fields[5], risky_rows),
        (fields[6], rf_hold_rows),
    ]
    return dashboard, presentation_source_definitions(dashboard["page"]["sheet_url"]), projected
