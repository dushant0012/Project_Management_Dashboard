"""Sheet-backed queue with store-aware local workflow and honest source health.

The original nine columns remain required. Optional source headers:
Shipping Deadline (ISO timestamp with timezone), Last Event, Last Event At,
Customer Event Date, Expected Delivery Date, Actual Delivery Date, Customer
Promise, Tracking Number, SKU, Inventory, Carrier, Service, Resolution Reason.
Optional operational timestamps feed the explicitly configurable business policy.
Missing readiness, label, carrier and hold facts remain unknown.

Freshness is 15 minutes; last-good fallback is bounded at 24 hours. These are
technical cache tolerances, not business SLAs. Omitted records are retained for
review, never automatically closed. Workflow is order-level, across issue rows.
"""
from __future__ import annotations

import hashlib
import json
import logging
import math
import re
import threading
from collections import defaultdict
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import nullcontext
from datetime import date, datetime, time, timedelta, timezone
from typing import Any
from urllib.parse import quote
from zoneinfo import ZoneInfo

from config import settings
from database import background_sync_context, get_db
from redis_cache import cache_get, cache_set
from services.warehouse.shipstation_policy_service import ShipStationPolicy, get_policy
from services.warehouse.shipstation_business_calendar import derive_deadline, effective_priority
from services.warehouse.shipstation_queue_metrics import (
    daily_movement, ensure_observation_schema, live_health, queue_health, record_observation,
)

log = logging.getLogger(__name__)
SPREADSHEET_ID = settings.SHIPSTATION_EXCEPTION_QUEUE_SHEET_ID
SHEET_GID = settings.SHIPSTATION_EXCEPTION_QUEUE_SHEET_GID
SHEET_URL = f"https://docs.google.com/spreadsheets/d/{SPREADSHEET_ID}/edit#gid={SHEET_GID}"
CACHE_KEY = "shipstation_exceptions_source_v2"
CACHE_TTL = 900
MAX_STALE_SECONDS = 86400
FAILURE_RETRY_SECONDS = 60
UNASSIGNED = "Unassigned"
ASSIGNEES = [UNASSIGNED, "Carol", "Aiza", "Minerva", "Warehouse", "CX Team", "Shipping"]
STAGES = ["New", "In Progress", "Waiting", "Resolved"]
COL_PRIORITY = "Priority"
COL_STORE = "Store"
COL_ORDER_NUM = "Shopify Order #"
COL_STATUS = "ShipStation Status"
COL_ISSUE_TYPE = "Issue Type"
COL_TIME_PEND = "Time Pending"
COL_ROOT_CAUSE = "Root Cause"
COL_ACTION = "Suggested Action"
COL_TIMESTAMP = "Timestamp"
_TABLE = "shipstation_workflow_v2"
_SOURCE_TABLE = "shipstation_source_records_v2"
_HISTORY_TABLE = "shipstation_workflow_events_v2"
_OBSERVATION_TABLE = "shipstation_queue_observations_v2"
_schema_lock = threading.Lock()
_schema_ready: set[str] = set()
_fetch_lock = threading.Lock()
_schedule_lock = threading.Lock()
_refresh_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="ss-source-refresh")
_refresh_future: Future | None = None
_last_envelope: dict | None = None
_invalidated = False
_AGE_RE = re.compile(r"(\d+)\s*([dhm])", re.IGNORECASE)
_TERMINAL = {"delivered", "cancelled", "canceled", "closed", "voided"}
_PRIORITY_RANK = {"Critical": 0, "High": 1, "Medium": 2, "Low": 3, "Unrated": 4}
_SOURCE_HEADERS = {COL_PRIORITY, COL_STORE, COL_ORDER_NUM, COL_STATUS, COL_ISSUE_TYPE,
                   COL_TIME_PEND, COL_ROOT_CAUSE, COL_ACTION, COL_TIMESTAMP,
                   "Shipping Deadline", "Last Event", "Last Event At", "Customer Event Date",
                   "Expected Delivery Date", "Actual Delivery Date", "Customer Promise",
                   "Tracking Number", "SKU", "Inventory", "Carrier", "Service", "Resolution Reason",
                   "Ready To Ship At", "Label Created At", "Carrier Accepted At", "First Carrier Acceptance At",
                   "Last Carrier Event At", "Inventory Hold At", "ShipStation Order ID", "Style Number", "Label Status"}


class WorkflowError(ValueError):
    """Expected, safe validation error for the route layer."""

    def __init__(self, message: str, status_code: int = 422):
        super().__init__(message)
        self.status_code = status_code


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _stamp(value: datetime) -> str:
    return value.isoformat(timespec="microseconds")


def _text(row: dict, key: str) -> str:
    return str(row.get(key) or "").strip()[:4000]


def _store(value: str) -> str:
    return value.strip().upper()


def _order(value: str) -> str:
    return value.strip().lstrip("#").strip()


def _identity(store: str, number: str) -> str:
    raw = json.dumps([_store(store), _order(number)], ensure_ascii=False)
    return "ss_" + hashlib.sha256(raw.encode()).hexdigest()[:24]


def _exception_identity(order_id: str, issue: str, tracking: str = "") -> str:
    discriminator = json.dumps([issue.casefold(), tracking]) if tracking else issue.casefold()
    return order_id + "_" + hashlib.sha256(discriminator.encode()).hexdigest()[:16]


def _source_issue_key(row: dict) -> tuple[str, str]:
    return _text(row, COL_ISSUE_TYPE).casefold(), _text(row, "Tracking Number")


def _ensure_table() -> None:
    """Initialize once per app database path/process, never DDL on warm reads."""
    path = str(settings.DB_PATH)
    if path in _schema_ready:
        return
    with _schema_lock:
        if path in _schema_ready:
            return
        with get_db(write=True) as db:
            db.execute(f"""CREATE TABLE IF NOT EXISTS {_TABLE} (
                store TEXT NOT NULL, order_number TEXT NOT NULL,
                assignee TEXT NOT NULL DEFAULT 'Unassigned', stage TEXT NOT NULL DEFAULT 'New',
                due_date TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL, updated_by TEXT NOT NULL DEFAULT '',
                legacy_migrated INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY(store, order_number))""")
            columns = {r["name"] for r in db.execute(f"PRAGMA table_info({_TABLE})")}
            if "legacy_migrated" not in columns:
                db.execute(f"ALTER TABLE {_TABLE} ADD COLUMN legacy_migrated INTEGER NOT NULL DEFAULT 0")
            if "resolution_reason" not in columns:
                db.execute(f"ALTER TABLE {_TABLE} ADD COLUMN resolution_reason TEXT NOT NULL DEFAULT ''")
            db.execute(f"""CREATE TABLE IF NOT EXISTS {_SOURCE_TABLE} (
                store TEXT NOT NULL, order_number TEXT NOT NULL, rows_json TEXT NOT NULL,
                first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
                PRIMARY KEY(store, order_number))""")
            db.execute(f"""CREATE TABLE IF NOT EXISTS {_HISTORY_TABLE} (
                id INTEGER PRIMARY KEY AUTOINCREMENT, store TEXT NOT NULL,
                order_number TEXT NOT NULL, action TEXT NOT NULL,
                created_at TEXT NOT NULL, actor TEXT NOT NULL, changes_json TEXT NOT NULL)""")
            db.execute(f"CREATE INDEX IF NOT EXISTS idx_ss_workflow_history ON {_HISTORY_TABLE}(store, order_number, id)")
            db.execute(f"""CREATE TABLE IF NOT EXISTS {_OBSERVATION_TABLE} (
                observed_at TEXT PRIMARY KEY, open_ids_json TEXT NOT NULL,
                stores_json TEXT NOT NULL, incomplete INTEGER NOT NULL DEFAULT 1)""")
            ensure_observation_schema(db, _OBSERVATION_TABLE)
        _schema_ready.add(path)


def _event(db, store: str, number: str, action: str, actor: str, changes: dict, now: str) -> None:
    db.execute(
        f"INSERT INTO {_HISTORY_TABLE}(store, order_number, action, created_at, actor, changes_json) VALUES(?,?,?,?,?,?)",
        (store, number, action, now, actor, json.dumps(changes)),
    )


def _persist_source(rows: list[dict], now: str) -> None:
    """One short serialized transaction per generation, with no external I/O."""
    _ensure_table()
    grouped: dict[tuple[str, str], list[dict]] = defaultdict(list)
    for row in rows:
        number = _order(_text(row, COL_ORDER_NUM))
        if number:
            grouped[(_store(_text(row, COL_STORE)), number)].append(row)
    with background_sync_context():
        with get_db(write=True) as db:
            existing = {(r["store"], r["order_number"]): dict(r) for r in db.execute(f"SELECT * FROM {_SOURCE_TABLE}")}
            current_workflow = {(r["store"], r["order_number"]): dict(r) for r in db.execute(f"SELECT * FROM {_TABLE}")}
            for (store, number), source_rows in grouped.items():
                old = existing.get((store, number))
                prior = json.loads(old["rows_json"]) if old else []
                old_statuses = {_text(r, COL_STATUS).lower() for r in prior if not r.get("_source_missing")}
                statuses = {_text(r, COL_STATUS).lower() for r in source_rows}
                prior_tracking = {_text(r, "Tracking Number") for r in prior if _text(r, "Tracking Number")}
                current_tracking = {_text(r, "Tracking Number") for r in source_rows if _text(r, "Tracking Number")}
                if statuses and statuses <= _TERMINAL and not (old_statuses and old_statuses <= _TERMINAL):
                    action = "source_reported_terminal" if prior_tracking - current_tracking else "source_reported_closed"
                    _event(db, store, number, action, "Source sheet",
                           {"source_status": {"before": ", ".join(sorted(old_statuses)), "after": ", ".join(sorted(statuses))}}, now)
                current_issues = {_source_issue_key(r) for r in source_rows}
                previous_issues = {_source_issue_key(r) for r in prior if not r.get("_source_missing")}
                workflow = current_workflow.get((store, number))
                if workflow and workflow["stage"] == "Resolved" and not workflow.get("resolution_reason") and not statuses <= _TERMINAL and (
                    current_issues - previous_issues or (old_statuses and old_statuses <= _TERMINAL)
                ):
                    next_stage = "New" if workflow["assignee"] == UNASSIGNED else "In Progress"
                    db.execute(f"UPDATE {_TABLE} SET stage=?,updated_at=?,updated_by=? WHERE store=? AND order_number=?",
                               (next_stage, now, "Source sheet", store, number))
                    _event(db, store, number, "source_issue_reopened", "Source sheet",
                           {"stage": {"before": "Resolved", "after": next_stage}}, now)
                saved_rows = list(source_rows)
                for retained_row in prior:
                    if _source_issue_key(retained_row) in current_issues:
                        continue
                    tracking = _text(retained_row, "Tracking Number")
                    matching = [r for r in source_rows if _text(r, "Tracking Number") == tracking] if tracking else (
                        source_rows if not prior_tracking and not current_tracking else [])
                    matching_statuses = {_text(r, COL_STATUS).lower() for r in matching}
                    previous_terminal = bool(retained_row.get("_source_order_terminal") or
                                             _text(retained_row, COL_STATUS).lower() in _TERMINAL)
                    newer_open_evidence = bool(matching_statuses - _TERMINAL)
                    terminal = sorted(matching_statuses)[0] if matching_statuses and matching_statuses <= _TERMINAL else (
                        "" if newer_open_evidence else retained_row.get("_source_order_terminal") or "")
                    saved_rows.append({**retained_row, "_source_missing": True, "_source_order_terminal": terminal,
                                       "_source_terminal_conflict": (
                                           previous_terminal if newer_open_evidence else
                                           False if matching_statuses <= _TERMINAL and matching_statuses else
                                           retained_row.get("_source_terminal_conflict", False))})
                saved_rows = [
                    {**r, "_source_checked_at": now,
                     **({"_source_observed_at": now} if not r.get("_source_missing") else {})}
                    for r in saved_rows
                ]
                db.execute(f"""INSERT INTO {_SOURCE_TABLE}(store, order_number, rows_json, first_seen_at, last_seen_at)
                    VALUES(?,?,?,?,?) ON CONFLICT(store, order_number) DO UPDATE SET
                    rows_json=excluded.rows_json, last_seen_at=excluded.last_seen_at""",
                    (store, number, json.dumps(saved_rows), now, now))
            for identity in set(existing) - set(grouped):
                previous_rows = json.loads(existing[identity]["rows_json"])
                missing_rows = [{**r, "_source_missing": True, "_source_checked_at": now} for r in previous_rows]
                db.execute(f"UPDATE {_SOURCE_TABLE} SET rows_json=? WHERE store=? AND order_number=?",
                           (json.dumps(missing_rows), *identity))
            # Legacy owners have no store. Copy only identities unique across all
            # known source records. Ambiguous legacy assignments remain untouched.
            if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='shipstation_assignments'").fetchone():
                candidates: dict[str, set[str]] = defaultdict(set)
                for store, number in set(existing) | set(grouped):
                    candidates[number].add(store)
                workflow = {(r["store"], r["order_number"]) for r in db.execute(f"SELECT store, order_number FROM {_TABLE}")}
                legacy_rows = db.execute("SELECT * FROM shipstation_assignments").fetchall()
                legacy_counts: dict[str, int] = defaultdict(int)
                for legacy_row in legacy_rows:
                    legacy_counts[_order(str(legacy_row["order_number"]))] += 1
                for legacy_row in legacy_rows:
                    legacy = dict(legacy_row)
                    number = _order(str(legacy["order_number"]))
                    stores = candidates.get(number, set())
                    if len(stores) != 1 or not next(iter(stores)) or legacy_counts[number] != 1:
                        continue
                    store = next(iter(stores))
                    if (store, number) in workflow:
                        continue
                    assignee, stage = legacy.get("assignee") or UNASSIGNED, legacy.get("stage") or "New"
                    if assignee not in ASSIGNEES or stage not in STAGES:
                        continue
                    db.execute(f"""INSERT INTO {_TABLE}(store,order_number,assignee,stage,due_date,note,updated_at,updated_by,legacy_migrated)
                        VALUES(?,?,?,?,?,?,?,?,1)""", (store, number, assignee, stage, legacy.get("due_date") or "",
                        legacy.get("note") or "", legacy.get("updated_at") or now, legacy.get("updated_by") or ""))
                    _event(db, store, number, "legacy_assignment_migrated", "System",
                           {"assignee": {"before": UNASSIGNED, "after": assignee}, "stage": {"before": "New", "after": stage}}, now)
            last_observation = db.execute(f"SELECT MAX(observed_at) AS latest FROM {_OBSERVATION_TABLE}").fetchone()["latest"]
            latest = _aware_timestamp(last_observation) if last_observation else None
            observed = _aware_timestamp(now)
            if latest is None or observed > latest:
                workflows = {(r["store"], r["order_number"]): dict(r) for r in db.execute(f"SELECT * FROM {_TABLE}")}
                known = [json.loads(r["rows_json"]) for r in db.execute(f"SELECT rows_json FROM {_SOURCE_TABLE}")]
                parsed = [_parse_order(r, workflows, observed) for group in known for r in group]
                ids = sorted({r["exception_id"] for r in parsed if not r["is_closed"]})
                stores = sorted({store for store, _ in grouped if store})
                # Record real observations now. A future trusted source can enable
                # comparison. "incomplete" records detected omissions only;
                # even zero does not establish verified live/store coverage.
                incomplete = int(bool(set(existing) - set(grouped)) or
                                 any(r.get("_source_missing") for group in known for r in group))
                db.execute(f"INSERT INTO {_OBSERVATION_TABLE}(observed_at,open_ids_json,stores_json,incomplete,trusted) VALUES(?,?,?,?,2)",
                           (now, json.dumps(ids), json.dumps(stores), incomplete))


def _load_state() -> tuple[dict, dict, set[str], set[str]]:
    _ensure_table()
    with get_db() as db:
        assignments = {(r["store"], r["order_number"]): dict(r) for r in db.execute(f"SELECT * FROM {_TABLE}")}
        sources = {(r["store"], r["order_number"]): json.loads(r["rows_json"]) for r in db.execute(f"SELECT store,order_number,rows_json FROM {_SOURCE_TABLE}")}
        legacy_numbers = set()
        legacy_collisions = set()
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='shipstation_assignments'").fetchone():
            counts: dict[str, int] = defaultdict(int)
            for row in db.execute("SELECT order_number FROM shipstation_assignments"):
                counts[_order(str(row["order_number"]))] += 1
            legacy_numbers = set(counts)
            legacy_collisions = {number for number, count in counts.items() if count > 1}
    return assignments, sources, legacy_numbers, legacy_collisions


def _fetch_raw() -> list[dict]:
    from services.sheets import get_sheet_title_by_gid, read_sheet_as_dicts
    sheet_name = get_sheet_title_by_gid(SPREADSHEET_ID, SHEET_GID)
    if not sheet_name:
        raise RuntimeError("Exceptions worksheet not found")
    headers, rows = read_sheet_as_dicts(SPREADSHEET_ID, sheet_name)
    required = {COL_PRIORITY, COL_STORE, COL_ORDER_NUM, COL_STATUS, COL_ISSUE_TYPE,
                COL_TIME_PEND, COL_ROOT_CAUSE, COL_ACTION, COL_TIMESTAMP}
    if not required.issubset(set(headers)):
        raise RuntimeError("Exceptions worksheet columns do not match the required contract")
    return rows


def _aware_timestamp(value: str) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return parsed.astimezone(timezone.utc) if parsed.tzinfo is not None else None
    except (ValueError, TypeError, OverflowError):
        return None


def _read_envelope() -> dict | None:
    try:
        cached = cache_get(CACHE_KEY)
    except Exception:
        cached = None
    now = _utcnow()
    valid = [
        e for e in (cached, _last_envelope)
        if isinstance(e, dict) and isinstance(e.get("rows"), list)
        and all(isinstance(r, dict) for r in e["rows"])
        and isinstance(e.get("last_success_at"), str) and isinstance(e.get("last_attempt_at"), str)
        and isinstance(e.get("failed_checks"), list)
        and all(isinstance(check, str) for check in e["failed_checks"])
        and not any(stamp and stamp > now for stamp in (
            _aware_timestamp(e.get("last_success_at")), _aware_timestamp(e.get("last_attempt_at")),
            _aware_timestamp(e.get("_completed_at")), _aware_timestamp(e.get("_source_observed_at"))))
    ]
    earliest = datetime.min.replace(tzinfo=timezone.utc)
    return max(valid, key=lambda e: _aware_timestamp(e.get("_completed_at", e.get("last_success_at", ""))) or earliest) if valid else None


def _schedule_refresh() -> None:
    """Bounded one-worker executor; repeated stale reads cannot queue jobs."""
    global _refresh_future
    with _schedule_lock:
        if _refresh_future is None or _refresh_future.done():
            _refresh_future = _refresh_pool.submit(_source_snapshot, True)


def _source_snapshot(force: bool = False, fresh_seconds: int = CACHE_TTL, max_stale_seconds: int = MAX_STALE_SECONDS) -> dict:
    """Serve warm/stale last-good immediately; cold/forced checks single-flight."""
    global _last_envelope, _invalidated
    started = _utcnow()
    envelope = _read_envelope()
    success = _aware_timestamp(envelope.get("last_success_at", "")) if envelope else None
    attempted = _aware_timestamp(envelope.get("last_attempt_at", "")) if envelope else None
    age = (started - success).total_seconds() if success else None
    if not force and not _invalidated and envelope:
        if age is not None and 0 <= age < fresh_seconds and not envelope.get("failed_checks"):
            return envelope
        retry_delayed = bool(envelope.get("failed_checks") and attempted and
                             (started - attempted).total_seconds() < FAILURE_RETRY_SECONDS)
        if age is not None and 0 <= age <= max_stale_seconds:
            if not retry_delayed:
                _schedule_refresh()
            return envelope
        if retry_delayed:
            return envelope
    with _fetch_lock:
        current = _read_envelope()
        completed = _aware_timestamp(current.get("_completed_at", "")) if current else None
        if completed and started <= completed <= _utcnow() and not _invalidated and (
            not envelope or current.get("_completed_at") != envelope.get("_completed_at")
        ):
            return current
        now = _stamp(_utcnow())
        try:
            raw = _fetch_raw()
            rows = [{key: _text(r, key) for key in _SOURCE_HEADERS if key in r}
                    for r in raw if _order(_text(r, COL_ORDER_NUM))]
            observed_at = _stamp(_utcnow())
            _persist_source(rows, observed_at)
            failed = [] if len(rows) == len(raw) else ["Source rows without an order number were excluded"]
            current = {"rows": rows, "last_success_at": _stamp(_utcnow()), "last_attempt_at": now,
                       "_source_observed_at": observed_at, "failed_checks": failed}
        except Exception:
            log.warning("ShipStation exceptions source check failed", exc_info=False)
            current = {**(current or {"rows": [], "last_success_at": ""}), "last_attempt_at": now,
                       "failed_checks": ["Exceptions sheet read or local snapshot persistence failed"]}
        current["_completed_at"] = _stamp(_utcnow())
        _invalidated = False
        _last_envelope = current
        try:
            cache_set(CACHE_KEY, current, ttl=max_stale_seconds)
        except Exception:
            log.warning("ShipStation source cache write failed", exc_info=False)
        return current


def _age_hours(value: str) -> float:
    total = sum(float(n) * {"d": 24, "h": 1, "m": 1 / 60}[u.lower()] for n, u in _AGE_RE.findall(value or ""))
    return total if math.isfinite(total) else 0.0


def _family(issue: str) -> str:
    issue = issue.casefold()
    if any(term in issue for term in ("out of stock", "inventory", "stockout")):
        return "inventory_hold"
    if any(term in issue for term in ("no acceptance", "no carrier acceptance", "label created but no movement",
                                     "no scan", "no carrier scan", "without carrier acceptance")):
        return "no_acceptance"
    if any(term in issue for term in ("missing label", "pending label", "awaiting label", "no label",
                                     "without a label", "without label")):
        return "missing_label"
    if any(term in issue for term in ("stalled", "no movement", "shipment critical")):
        return "no_movement"
    return "other"


def _action_url(row: dict, style: str = "") -> str:
    family = row["issue_family"]
    order_id = row.get("shipstation_order_id", "")
    if family in {"missing_label", "no_acceptance"} and re.fullmatch(r"[0-9]+", order_id):
        return "https://ship.shipstation.com/orders/all?orderId=" + quote(order_id, safe="")
    tracking, carrier = row.get("tracking_number", ""), row.get("carrier", "").casefold()
    if family == "no_movement" and tracking:
        encoded = quote(tracking, safe="")
        if "usps" in carrier:
            return "https://tools.usps.com/go/TrackConfirmAction?tLabels=" + encoded
        if "ups" in carrier:
            return "https://www.ups.com/track?loc=en_US&tracknum=" + encoded
        if "fedex" in carrier or "fed ex" in carrier:
            return "https://www.fedex.com/fedextrack/?trknbr=" + encoded
        if "dhl" in carrier:
            return "https://www.dhl.com/us-en/home/tracking.html?tracking-id=" + encoded
    return "/products?style=" + quote(style, safe="") if family == "inventory_hold" and style else ""


def _enrich_live(rows: list[dict], snapshot: dict, now: datetime, policy: dict) -> None:
    """Merge only matching shipment evidence from a single local batch read."""
    facts_by_order = defaultdict(list)
    for facts in snapshot.get("orders", []):
        facts_by_order[(_store(facts["store"]), _order(facts["order_number"]))].append(facts)
    header_fields = {"label_created_at": "Label Created At", "carrier_accepted_at": "Carrier Accepted At",
                     "last_carrier_event_at": "Last Carrier Event At", "actual_delivery_date": "Actual Delivery Date",
                     "ready_to_ship_at": "Ready To Ship At", "inventory_hold_at": "Inventory Hold At",
                     "tracking_number": "Tracking Number", "carrier": "Carrier", "service": "Service",
                     "shipstation_order_id": "ShipStation Order ID"}
    for row in rows:
        matches = facts_by_order.get((_store(_text(row, COL_STORE)), _order(_text(row, COL_ORDER_NUM))), [])
        tracking = _text(row, "Tracking Number")
        if tracking:
            matches = [fact for fact in matches if fact.get("tracking_number") == tracking or
                       tracking in fact.get("tracking_numbers", []) or fact.get("missing")]
        if not matches:
            continue
        reasons = row.setdefault("_live_review_reasons", [])
        if len(matches) != 1:
            reasons.append("Live order has multiple packages; matching shipment facts are required")
            continue
        facts = matches[0]
        if facts.get("missing"):
            reasons.append("Order is missing from the live response; absence does not establish closure")
            continue
        observed = _aware_timestamp(facts.get("observed_at", ""))
        if not observed or not 0 <= (now - observed).total_seconds() <= policy["max_stale_hours"] * 3600:
            reasons.append("Live order facts are stale or have an invalid observation time")
            continue
        row["_live_status"] = facts.get("status", "")
        provenance = row.setdefault("_facts_source", {})
        details = facts
        multiple = len(facts.get("tracking_numbers", [])) > 1 or len(facts.get("shipment_ids", [])) > 1
        if multiple:
            packages = [package for package in facts.get("package_facts", []) if tracking and package.get("tracking_number") == tracking]
            details = packages[0] if len(packages) == 1 else {}
            reasons.append("Live order has multiple packages; only uniquely matched package timing is shown")
            if len(facts.get("shipment_ids", [])) == 1:
                details = {**details, "shipstation_order_id": facts.get("shipstation_order_id")}
        for field, header in header_fields.items():
            value = details.get(field)
            if value:
                if field.endswith("_at") or field == "actual_delivery_date":
                    at = _aware_timestamp(value)
                    if not at or at > now:
                        reasons.append(f"Live {field.replace('_', ' ')} is invalid or in the future")
                        continue
                row[header] = str(value)
                provenance["carrier_acceptance_at" if field == "carrier_accepted_at" else field] = "live"
        last_at = _aware_timestamp(details.get("last_carrier_event_at", ""))
        label_at = _aware_timestamp(details.get("label_created_at", ""))
        if details.get("last_carrier_event") and last_at and last_at <= now:
            row["Last Event"] = details["last_carrier_event"]
            row["Last Event At"] = details.get("last_carrier_event_at", "")
            provenance.update(last_event="live", last_event_at="live")
        elif label_at and label_at <= now and not row.get("Last Event"):
            row["Last Event"], row["Last Event At"] = "Label created", details["label_created_at"]
            provenance.update(last_event="live", last_event_at="live")
        if facts.get("terminal_confirmed"):
            reasons.append("Live closure confirmed; automatic reconciliation requires the administrator preview confirmation" )
        elif facts.get("status"):
            row[COL_STATUS] = facts["status"]
            row.pop("_source_order_terminal", None)
        reasons.extend(facts.get("review_reasons") or [])


def _inventory_links(orders: list[dict]) -> None:
    needed = {(row["store"].lower(), row["sku"]) for row in orders
              if row["issue_family"] == "inventory_hold" and row["sku"] and not row["next_action_url"]}
    if not needed:
        return
    styles: dict[tuple[str, str], set[str]] = defaultdict(set)
    with get_db() as db:
        columns = {r["name"] for r in db.execute("PRAGMA table_info(product_variants)")}
        if not {"store_name", "sku", "style_number"} <= columns:
            return
        skus = sorted({sku for _, sku in needed})
        for start in range(0, len(skus), 400):
            batch = skus[start:start + 400]
            for variant in db.execute(f"SELECT store_name,sku,style_number FROM product_variants WHERE sku IN ({','.join('?' for _ in batch)})", batch):
                if variant["style_number"]:
                    styles[(variant["store_name"].lower(), variant["sku"])].add(variant["style_number"])
    for row in orders:
        found = styles.get((row["store"].lower(), row["sku"]), set())
        if row["issue_family"] == "inventory_hold" and not row["next_action_url"] and len(found) == 1:
            row["next_action_url"] = _action_url(row, next(iter(found)))


def _parse_order(row: dict, assignments: dict, now: datetime | None = None, policy: dict | None = None,
                 calendar_policy: ShipStationPolicy | None = None) -> dict:
    now = now or _utcnow()
    store, number = _store(_text(row, COL_STORE)), _order(_text(row, COL_ORDER_NUM))
    stored = assignments.get((store, number), {})
    issue = _text(row, COL_ISSUE_TYPE)
    family = _family(issue)
    priority = _text(row, COL_PRIORITY)
    priority_label = {"P1": "Critical", "P2": "High", "P3": "Medium", "P4": "Low"}.get(priority.upper())
    if not priority_label:
        priority_label = {v.casefold(): v for v in ("Critical", "High", "Medium", "Low")}.get(priority.casefold(), "Unrated")
    stage, assignee = stored.get("stage") or "New", stored.get("assignee") or UNASSIGNED
    due = stored.get("due_date") or ""
    raw_deadline = _text(row, "Shipping Deadline")
    shipping_at = _aware_timestamp(raw_deadline) if raw_deadline else None
    rule = derive_deadline(row, family, calendar_policy or policy, now=now) if policy is not None else None
    if rule:
        shipping_at = _aware_timestamp(rule["deadline_at"])
    zone = ZoneInfo(policy["timezone"]) if policy else timezone.utc
    raw_event_at = _text(row, "Last Event At")
    event_at = _aware_timestamp(raw_event_at) if raw_event_at else None
    accepted_at = _aware_timestamp(_text(row, "Carrier Accepted At") or _text(row, "First Carrier Acceptance At"))
    last_event, status = _text(row, "Last Event"), _text(row, COL_STATUS)
    reported_terminal = row.get("_source_order_terminal") or ""
    source_closed = (status.casefold() in _TERMINAL or bool(reported_terminal)) and not row.get("_source_terminal_conflict")
    closed = stage == "Resolved" or source_closed
    reasons = []
    if priority_label == "Unrated":
        reasons.append("Source priority is missing or unrecognized; customer risk has not been rated")
    if not store:
        reasons.append("Source store is missing; coverage and assignment identity need verification")
    if not issue:
        reasons.append("Issue type is missing")
    if not raw_deadline and not shipping_at:
        reasons.append("Shipping promise/deadline is unavailable; no shipping SLA was inferred")
    elif raw_deadline and shipping_at is None:
        reasons.append("Shipping deadline must be an ISO timestamp with a timezone offset")
    if not last_event:
        reasons.append("Operational last event is unavailable")
    if raw_event_at and event_at is None:
        reasons.append("Last event timestamp is invalid or has no timezone offset")
    if family == "missing_label" and "label created" in last_event.casefold():
        reasons.append("Missing-label issue conflicts with the supplied label-created event")
    if row.get("_conflicting_source_status"):
        reasons.append("Duplicate issue rows have conflicting source status without a shipment identity; verify all packages")
    if row.get("_source_missing"):
        reasons.append("Retained case is absent from the latest sheet; verify current order/shipment facts")
    if row.get("_source_terminal_conflict"):
        reasons.append("Newer source evidence reopens this shipment; retained terminal status requires verification")
    if row.get("_legacy_ambiguous"):
        reasons.append("Legacy owner is ambiguous across source stores or normalized order identities; verify and assign explicitly")
    if row.get("_source_unavailable"):
        reasons.append("Current source data is unavailable; retained facts require verification")
    reasons.extend(row.get("_live_review_reasons", []))
    if rule:
        reasons.extend(rule.get("review_reasons", []))
    try:
        follow_date = date.fromisoformat(due) if due else None
    except ValueError:
        follow_date = None
        reasons.append("Stored follow-up date is invalid")
    overdue = not closed and bool((shipping_at and shipping_at < now) or (follow_date and follow_date < now.date()))
    if policy and shipping_at and shipping_at < now and not closed:
        priority_label = effective_priority(priority_label, _stamp(shipping_at), now, calendar_policy or policy)
    deadline_at = _stamp(shipping_at) if shipping_at else due if follow_date else ""
    deadline_kind = "shipping" if shipping_at else "follow_up" if follow_date else "none"
    if follow_date and shipping_at and follow_date < shipping_at.date():
        deadline_at, deadline_kind = due, "follow_up"
    order_id = _identity(store, number)
    next_action = {"missing_label": "Create label", "no_acceptance": "Verify handoff",
                   "no_movement": "Open carrier trace", "inventory_hold": "Check restock ETA"}.get(family, "Review exception")
    result = {
        "id": order_id, "exception_id": _exception_identity(order_id, issue, _text(row, "Tracking Number")),
        "priority": priority, "priority_label": priority_label, "store": store, "order_number": number,
        "status": status, "issue_type": issue, "issue_family": family,
        "time_pending": _text(row, COL_TIME_PEND), "age_hours": _age_hours(_text(row, COL_TIME_PEND)),
        "root_cause": _text(row, COL_ROOT_CAUSE), "suggested_action": _text(row, COL_ACTION),
        "timestamp": _text(row, COL_TIMESTAMP), "assignee": assignee, "stage": stage,
        "due_date": due, "note": stored.get("note") or "",
        "assigned_at": stored.get("updated_at") or "", "assigned_by": stored.get("updated_by") or "",
        "shipping_deadline": _stamp(shipping_at) if shipping_at else "", "deadline_at": deadline_at, "deadline_kind": deadline_kind,
        "last_event": last_event, "last_event_at": _stamp(event_at) if event_at else "",
        "overdue": overdue,
        "due_today_no_label": not closed and family == "missing_label" and bool(shipping_at and shipping_at.astimezone(zone).date() == now.astimezone(zone).date()),
        "no_carrier_acceptance": not closed and family == "no_acceptance" and not bool(accepted_at and accepted_at <= now),
        "urgent_unassigned": not closed and assignee == UNASSIGNED and (overdue or priority_label in {"Critical", "High"}),
        "is_actionable": not closed and bool(issue), "needs_review": bool(reasons), "review_reasons": reasons,
        "is_closed": closed,
        "resolution_reason": (stored.get("resolution_reason") if stage == "Resolved" and stored.get("resolution_reason") else
                              f"Source sheet reports {reported_terminal or status}; live account not verified" if source_closed else
                              "Marked resolved in dashboard workflow" if stage == "Resolved" else ""),
        "next_action": next_action,
        "deadline_source": rule["deadline_source"] if rule else "sheet" if shipping_at else "unknown",
        "deadline_basis": rule.get("basis_field", "") if rule else "Shipping Deadline" if shipping_at else "",
        "facts_source": row.get("_facts_source", {}), "live_status": row.get("_live_status", ""),
    }
    for field, header in (("customer_event_date", "Customer Event Date"), ("expected_delivery_date", "Expected Delivery Date"),
                          ("actual_delivery_date", "Actual Delivery Date"), ("customer_promise", "Customer Promise"),
                          ("tracking_number", "Tracking Number"), ("sku", "SKU"), ("inventory", "Inventory"),
                          ("carrier", "Carrier"), ("service", "Service"),
                          ("ready_to_ship_at", "Ready To Ship At"), ("label_created_at", "Label Created At"),
                          ("carrier_acceptance_at", "Carrier Accepted At"), ("last_carrier_event_at", "Last Carrier Event At"),
                          ("inventory_hold_at", "Inventory Hold At"), ("shipstation_order_id", "ShipStation Order ID")):
        result[field] = _text(row, header)
        if field == "carrier_acceptance_at":
            result[field] = _stamp(accepted_at) if accepted_at and accepted_at <= now else ""
        if result[field] and field not in result["facts_source"]:
            result["facts_source"][field] = "sheet"
    result["next_action_url"] = _action_url(result, _text(row, "Style Number"))
    if source_closed and _text(row, "Resolution Reason"):
        result["resolution_reason"] += ": " + _text(row, "Resolution Reason")
    return result


def _build_summary(orders: list[dict]) -> dict:
    buckets = {key: {} for key in ("priority", "store", "status", "issue_type", "assignee", "stage")}
    for row in orders:
        for key, bucket in buckets.items():
            value = row[key]
            if value:
                bucket[value] = bucket.get(value, 0) + 1
    def count(predicate):
        return len({o["id"] for o in orders if predicate(o)})
    return {
        "total": len(orders), "p1": buckets["priority"].get("P1", 0), "p2": buckets["priority"].get("P2", 0),
        "on_hold": buckets["status"].get("on_hold", 0), "pending_labels": buckets["status"].get("awaiting_shipment", 0),
        "unassigned": count(lambda o: not o["is_closed"] and o["assignee"] == UNASSIGNED),
        **{f"by_{key}": value for key, value in buckets.items()},
        "last_updated": max((o["timestamp"] for o in orders), default=""),
        "overdue_orders": count(lambda o: o["overdue"]), "due_today_no_label": count(lambda o: o["due_today_no_label"]),
        "no_carrier_acceptance": count(lambda o: o["no_carrier_acceptance"]), "urgent_unassigned": count(lambda o: o["urgent_unassigned"]),
        "affected_orders": count(lambda o: not o["is_closed"]),
        "open_exceptions": sum(not o["is_closed"] for o in orders),
        "resolved": sum(o["is_closed"] for o in orders), "data_review": sum(o["needs_review"] for o in orders),
        "waiting": sum(o["stage"] == "Waiting" and not o["is_closed"] for o in orders),
        "open_data_review": sum(o["needs_review"] and not o["is_closed"] for o in orders),
    }


def _deadline_sort_value(row: dict) -> datetime:
    """Date-only follow-up expires at the end of its explicitly UTC day."""
    candidates = []
    shipping = _aware_timestamp(row["shipping_deadline"])
    if shipping:
        candidates.append(shipping)
    if row["due_date"]:
        try:
            candidates.append(datetime.combine(date.fromisoformat(row["due_date"]), time.max, timezone.utc))
        except ValueError:
            pass
    return min(candidates) if candidates else datetime.max.replace(tzinfo=timezone.utc)


def _merge_duplicate(previous: dict, current: dict, now: datetime, policy: dict | None = None) -> dict:
    """Combine uncertain duplicate evidence without losing open/late/high risk."""
    chosen = dict(previous if not previous["is_closed"] or current["is_closed"] else current)
    reasons = previous["review_reasons"] + current["review_reasons"]
    conflicting = any(previous[key] != current[key] for key in (
        "status", "priority", "shipping_deadline", "last_event", "last_event_at", "sku", "customer_promise"))
    if conflicting:
        reasons.append("Duplicate issue rows contain conflicting source evidence; verify all packages and promises")
    chosen["review_reasons"] = list(dict.fromkeys(reasons))
    chosen["needs_review"] = bool(chosen["review_reasons"])
    chosen["is_closed"] = previous["is_closed"] and current["is_closed"]
    for flag in ("overdue", "due_today_no_label", "no_carrier_acceptance", "urgent_unassigned", "is_actionable"):
        chosen[flag] = previous[flag] or current[flag]
    risk = min((previous, current), key=lambda r: _PRIORITY_RANK[r["priority_label"]])
    chosen["priority"], chosen["priority_label"] = risk["priority"], risk["priority_label"]
    shipping = [r for r in (previous, current) if r["shipping_deadline"]]
    explicit = [r for r in shipping if r.get("deadline_source") == "sheet"]
    winner = min(explicit or shipping, key=lambda r: _aware_timestamp(r["shipping_deadline"])) if shipping else None
    chosen["shipping_deadline"] = winner["shipping_deadline"] if winner else ""
    chosen["deadline_source"] = winner["deadline_source"] if winner else "unknown"
    chosen["deadline_basis"] = winner.get("deadline_basis", "") if winner else ""
    shipping_at = _aware_timestamp(chosen["shipping_deadline"])
    try:
        follow_date = date.fromisoformat(chosen["due_date"]) if chosen["due_date"] else None
    except ValueError:
        follow_date = None
    chosen["deadline_at"] = chosen["shipping_deadline"] if shipping_at else chosen["due_date"] if follow_date else ""
    chosen["deadline_kind"] = "shipping" if shipping_at else "follow_up" if follow_date else "none"
    if follow_date and shipping_at and follow_date < shipping_at.date():
        chosen["deadline_at"], chosen["deadline_kind"] = chosen["due_date"], "follow_up"
    chosen["overdue"] = not chosen["is_closed"] and bool(
        (shipping_at and shipping_at < now) or (follow_date and follow_date < now.date()))
    if policy:
        labels = [(r, effective_priority(r["priority"], "", now, policy)) for r in (previous, current)]
        source, label = min(labels, key=lambda item: _PRIORITY_RANK[item[1]])
        chosen["priority"] = source["priority"]
        chosen["priority_label"] = effective_priority(label, chosen["shipping_deadline"], now, policy) if not chosen["is_closed"] else label
    zone = ZoneInfo(policy["timezone"]) if policy else timezone.utc
    chosen["due_today_no_label"] = not chosen["is_closed"] and chosen["issue_family"] == "missing_label" and bool(
        shipping_at and shipping_at.astimezone(zone).date() == now.astimezone(zone).date())
    chosen["urgent_unassigned"] = not chosen["is_closed"] and chosen["assignee"] == UNASSIGNED and (
        chosen["overdue"] or chosen["priority_label"] in {"Critical", "High"})
    events = [r for r in (previous, current) if r["last_event_at"]]
    if events:
        last = max(events, key=lambda r: _aware_timestamp(r["last_event_at"]))
        chosen["last_event"], chosen["last_event_at"] = last["last_event"], last["last_event_at"]
    if not chosen["is_closed"]:
        chosen["resolution_reason"] = ""
    return chosen


def _read_live_snapshot(policy_envelope: dict | None = None) -> dict:
    from services.warehouse.shipstation_reconciliation_service import read_snapshot
    return read_snapshot(policy_envelope=policy_envelope)


def get_exceptions(force_refresh: bool = False) -> dict[str, Any]:
    policy_envelope = get_policy()
    policy = policy_envelope["policy"]
    setup = policy_envelope["setup"]
    calendar_policy = ShipStationPolicy.model_validate(policy)
    envelope = _source_snapshot(force_refresh, policy["fresh_minutes"] * 60, policy["max_stale_hours"] * 3600)
    now = _utcnow()
    success = _aware_timestamp(envelope.get("last_success_at", ""))
    age = (now - success).total_seconds() if success else None
    available = age is not None and 0 <= age <= policy["max_stale_hours"] * 3600
    stale = not available or age >= policy["fresh_minutes"] * 60 or bool(envelope.get("failed_checks"))
    snapshot = _read_live_snapshot(policy_envelope)
    coverage = live_health(snapshot, policy, now)
    assignments, retained, legacy_numbers, legacy_collisions = _load_state()
    raw = envelope["rows"] if available else []
    generation = _aware_timestamp(envelope.get("_source_observed_at", envelope.get("last_attempt_at", "")))
    replacements = {}
    if available and generation:
        for identity, persisted_rows in retained.items():
            if any((_aware_timestamp(r.get("_source_checked_at", r.get("_source_observed_at"))) or generation) > generation
                   for r in persisted_rows):
                replacements[identity] = persisted_rows
    if replacements:
        # A concurrent worker may commit after this request takes its cached
        # envelope. Never let older cached delivery hide newer open evidence.
        raw = [r for r in raw if (_store(_text(r, COL_STORE)), _order(_text(r, COL_ORDER_NUM))) not in replacements]
        raw += [r for source_rows in replacements.values() for r in source_rows]
        stale = True
        _schedule_refresh()
    present = {(_store(_text(r, COL_STORE)), _order(_text(r, COL_ORDER_NUM))) for r in raw}
    present_issues = {(_store(_text(r, COL_STORE)), _order(_text(r, COL_ORDER_NUM)),
                      *_source_issue_key(r)) for r in raw}
    by_number: dict[str, set[str]] = defaultdict(set)
    for store, number in set(retained) | present:
        by_number[number].add(store)
    rows = [dict(r) for r in raw]
    for identity, source_rows in retained.items():
        for retained_row in source_rows:
            if (*identity, *_source_issue_key(retained_row)) not in present_issues:
                rows.append({**retained_row, "_source_missing": available, "_source_unavailable": not available})
    for row in rows:
        number = _order(_text(row, COL_ORDER_NUM))
        stored = assignments.get((_store(_text(row, COL_STORE)), number))
        if number in legacy_numbers and (len(by_number[number]) > 1 or number in legacy_collisions) and (
            not stored or stored.get("legacy_migrated")
        ):
            row["_legacy_ambiguous"] = True
    _enrich_live(rows, snapshot, now, policy)
    orders_by_id = {}
    for row in rows:
        parsed = _parse_order(row, assignments, now, policy, calendar_policy)
        if parsed["is_closed"] and parsed["resolution_reason"].startswith("ShipStation"):
            parsed["review_reasons"] = [reason for reason in parsed["review_reasons"] if "administrator preview" not in reason]
            parsed["needs_review"] = bool(parsed["review_reasons"])
        previous = orders_by_id.get(parsed["exception_id"])
        orders_by_id[parsed["exception_id"]] = _merge_duplicate(previous, parsed, now, policy) if previous else parsed
    orders = list(orders_by_id.values())
    _inventory_links(orders)
    orders.sort(key=lambda o: (o["is_closed"], not o["overdue"], _deadline_sort_value(o), _PRIORITY_RANK[o["priority_label"]], -o["age_hours"]))
    summary = _build_summary(orders)
    health = queue_health(summary, source_available=available, source_stale=stale, coverage=coverage)
    if health["status"] == "all_clear" and (not setup["stores_configured"] or setup["unconfirmed_defaults"]):
        health = {"status": "at_risk", "label": "At risk", "reason": "Shipping rules await owner confirmation"}
    with get_db() as db:
        # 48h includes a pre-window baseline, without loading all historical snapshots.
        observations = [dict(r) for r in db.execute(f"SELECT * FROM {_OBSERVATION_TABLE} WHERE observed_at>=? ORDER BY observed_at", (_stamp(now - timedelta(hours=48)),))]
        events = [dict(r) for r in db.execute(f"SELECT store,order_number,action,created_at,changes_json FROM {_HISTORY_TABLE} WHERE created_at>?", (_stamp(now - timedelta(hours=48)),))]
    for event in events:
        event["order_id"] = _identity(event["store"], event["order_number"])
    movement = daily_movement(observations, events, {r["exception_id"] for r in orders if not r["is_closed"]}, now,
                              current_trusted=coverage["coverage_verified"] and not stale and not summary["open_data_review"])
    return {
        "orders": orders, "summary": summary, "assignees": ASSIGNEES, "stages": STAGES, "sheet_url": SHEET_URL,
        "health": health, "setup": setup,
        "freshness": {"source": "Exceptions Google Sheet", "last_success_at": envelope.get("last_success_at", ""),
                      "last_attempt_at": envelope.get("last_attempt_at", ""), "stale": stale,
                      "failed_checks": envelope.get("failed_checks", []) + coverage["failed_checks"] + (
                          ["Source changed during the read; newer stored evidence is shown pending a freshness check"] if replacements else []),
                      "stores_present": sorted({_store(_text(r, COL_STORE)) for r in raw if _text(r, COL_STORE) and not r.get("_source_missing")}),
                      **{key: value for key, value in coverage.items() if key not in {"failed_checks", "live_available"}},
                      "timezone": policy["timezone"]},
        "movement": movement,
    }


def _validate_change(assignee, stage, due_date, note) -> None:
    if all(value is None for value in (assignee, stage, due_date, note)):
        raise WorkflowError("Provide an owner, working status, follow-up date or note")
    if assignee is not None and assignee not in ASSIGNEES:
        raise WorkflowError("Unknown owner")
    if stage is not None and stage not in STAGES:
        raise WorkflowError("Unknown working status")
    if due_date:
        try:
            if date.fromisoformat(due_date).isoformat() != due_date:
                raise ValueError()
        except (ValueError, TypeError):
            raise WorkflowError("Follow-up date must be YYYY-MM-DD")
    if note is not None and len(note) > 2000:
        raise WorkflowError("Note must be 2000 characters or fewer")


def apply_reconciliation_outcomes(facts: list[dict], actor: str = "ShipStation reconciliation") -> int:
    """Apply the reconciler's fully verified order closures in one transaction."""
    _ensure_table()
    grouped: dict[tuple[str, str], list[dict]] = defaultdict(list)
    for fact in facts:
        grouped[(_store(fact.get("store", "")), _order(fact.get("order_number", "")))].append(fact)
    now, applied = _stamp(_utcnow()), 0
    with get_db(write=True) as db:
        known = {(r["store"], r["order_number"]) for r in db.execute(f"SELECT store,order_number FROM {_SOURCE_TABLE}")}
        workflow = {(r["store"], r["order_number"]): dict(r) for r in db.execute(f"SELECT * FROM {_TABLE}")}
        for (store, number), packages in grouped.items():
            if (store, number) not in known or not all(
                f.get("terminal_confirmed") and f.get("resolution_reason") and not f.get("missing") for f in packages
            ):
                continue
            before = workflow.get((store, number), {})
            if before.get("stage") == "Resolved":
                continue
            reason = "ShipStation: " + "; ".join(sorted({str(f["resolution_reason"]) for f in packages}))[:1800]
            db.execute(f"""INSERT INTO {_TABLE}(store,order_number,stage,updated_at,updated_by,resolution_reason)
                VALUES(?,?,'Resolved',?,?,?) ON CONFLICT(store,order_number) DO UPDATE SET
                stage=excluded.stage,updated_at=excluded.updated_at,updated_by=excluded.updated_by,
                resolution_reason=excluded.resolution_reason""", (store, number, now, actor, reason))
            _event(db, store, number, "live_reconciled_closed", actor,
                   {"stage": {"before": before.get("stage", "New"), "after": "Resolved"},
                    "resolution_reason": {"before": before.get("resolution_reason", ""), "after": reason}}, now)
            applied += 1
    return applied


def record_scheduled_observation() -> dict:
    """Scheduled source refresh plus verified snapshot, independent of page views."""
    payload = get_exceptions(force_refresh=True)
    freshness = payload["freshness"]
    trusted = freshness["coverage_verified"] and not freshness["stale"]
    with background_sync_context():
        with get_db(write=True) as db:
            record_observation(db, _OBSERVATION_TABLE, payload["orders"], freshness["configured_stores"], trusted, _utcnow())
    return {"recorded": True, "trusted": trusted, "open_exceptions": payload["summary"]["open_exceptions"]}


def _resolve_identity(number: str, store: str | None, candidates: dict[str, set[str]]) -> tuple[str, str]:
    number = _order(number)
    if not number or len(number) > 128 or any(ord(c) < 32 for c in number):
        raise WorkflowError("Invalid order number")
    stores = candidates.get(number, set())
    if store is None:
        if len(stores) > 1:
            raise WorkflowError("This order number exists in multiple stores; provide its store", 409)
        if len(stores) != 1:
            raise WorkflowError("Order is not in the retained exceptions source", 404)
        store = next(iter(stores))
    store = _store(store)
    if not store:
        raise WorkflowError("Source store must be verified before changing workflow", 409)
    if store not in stores:
        raise WorkflowError("Order/store is not in the retained exceptions source", 404)
    return store, number


def set_assignments_bulk(order_numbers: list[str] | None = None, assignee: str | None = None,
                         stage: str | None = None, updated_by: str = "", *,
                         orders: list[dict] | None = None, due_date: str | None = None,
                         note: str | None = None) -> list[dict]:
    """Validate all identities first, then write workflow and history atomically."""
    _validate_change(assignee, stage, due_date, note)
    selected = orders if orders is not None else [{"order_number": n} for n in (order_numbers or [])]
    if not 1 <= len(selected) <= 500:
        raise WorkflowError("Select between 1 and 500 orders")
    _ensure_table()
    now = _stamp(_utcnow())
    results = []
    with background_sync_context() if len(selected) > 1 else nullcontext():
        with get_db(write=True) as db:
            candidates: dict[str, set[str]] = defaultdict(set)
            for row in db.execute(f"SELECT store,order_number FROM {_SOURCE_TABLE}"):
                candidates[row["order_number"]].add(row["store"])
            identities = list(dict.fromkeys(_resolve_identity(str(o["order_number"]), o.get("store"), candidates) for o in selected))
            current = {(r["store"], r["order_number"]): dict(r) for r in db.execute(f"SELECT * FROM {_TABLE}")}
            for store, number in identities:
                old = current.get((store, number), {"assignee": UNASSIGNED, "stage": "New", "due_date": "", "note": ""})
                next_owner = old["assignee"] if assignee is None else assignee
                next_stage = old["stage"] if stage is None else stage
                if stage is None and assignee is not None:
                    if next_owner == UNASSIGNED and old["stage"] != "Resolved":
                        next_stage = "New"
                    elif next_owner != UNASSIGNED and old["stage"] == "New":
                        next_stage = "In Progress"
                values = {"assignee": next_owner, "stage": next_stage,
                          "due_date": old["due_date"] if due_date is None else due_date,
                          "note": old["note"] if note is None else note}
                changes = {key: {"before": old[key], "after": value} for key, value in values.items() if old[key] != value}
                if old.get("legacy_migrated"):
                    changes["identity"] = {"before": "Legacy assignment", "after": "Store-aware assignment"}
                if changes:
                    db.execute(f"""INSERT INTO {_TABLE}(store,order_number,assignee,stage,due_date,note,updated_at,updated_by)
                        VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(store,order_number) DO UPDATE SET
                        assignee=excluded.assignee,stage=excluded.stage,due_date=excluded.due_date,note=excluded.note,
                        updated_at=excluded.updated_at,updated_by=excluded.updated_by,legacy_migrated=0,
                        resolution_reason=CASE WHEN excluded.stage='Resolved' THEN resolution_reason ELSE '' END""",
                        (store, number, values["assignee"], values["stage"], values["due_date"], values["note"], now, updated_by))
                    action = "workflow_resolved" if next_stage == "Resolved" else "workflow_reopened" if old["stage"] == "Resolved" else "workflow_updated"
                    _event(db, store, number, action, updated_by, changes, now)
                results.append({"id": _identity(store, number), "store": store, "order_number": number, **values,
                                "updated_at": now if changes else old.get("updated_at", ""),
                                "updated_by": updated_by if changes else old.get("updated_by", "")})
    return results


def set_assignment(order_number: str, assignee: str | None = None, stage: str | None = None,
                   due_date: str | None = None, note: str | None = None, updated_by: str = "",
                   store: str | None = None) -> dict:
    return set_assignments_bulk(assignee=assignee, stage=stage, updated_by=updated_by,
                                orders=[{"order_number": order_number, "store": store}], due_date=due_date, note=note)[0]


def get_history(order_number: str, store: str | None = None) -> dict:
    _ensure_table()
    with get_db() as db:
        candidates: dict[str, set[str]] = defaultdict(set)
        for row in db.execute(f"SELECT store,order_number FROM {_SOURCE_TABLE} WHERE order_number=?", (_order(order_number),)):
            candidates[row["order_number"]].add(row["store"])
        store, number = _resolve_identity(order_number, store, candidates)
        events = db.execute(f"""SELECT id,action,created_at,actor,changes_json FROM {_HISTORY_TABLE}
            WHERE store=? AND order_number=? ORDER BY id DESC LIMIT 100""", (store, number)).fetchall()
    return {"events": [{"id": r["id"], "action": r["action"], "created_at": r["created_at"],
                        "actor": r["actor"], "changes": json.loads(r["changes_json"])} for r in events]}


def invalidate_cache() -> None:
    """Mark stale without deleting the last-good snapshot needed on failure."""
    global _invalidated
    _invalidated = True
