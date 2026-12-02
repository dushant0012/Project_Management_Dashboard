"""Evidence-based operational returns, alongside the existing completion ledger.

Connectors own source observations. This module owns classification, exact money,
and dashboard work; importing a source never overwrites a representative's work.
"""
from __future__ import annotations

import hashlib
import json
import re
import uuid
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from database import get_db, get_user_db

TIMEZONE = "America/Los_Angeles"
STAGES = {
    "waiting_customer": "Waiting for customer to ship", "coming_back": "Coming back",
    "ready_inspect": "Ready to inspect", "finish_resolution": "Finish resolution",
    "needs_review": "Needs review", "completed": "Completed", "canceled": "Canceled",
}
OPEN_STAGES = tuple(STAGES)[:5]
CHILDREN = ("items", "fees", "shipments", "outcomes", "links", "source_notes")
MILESTONES = ("authorized_at", "carrier_accepted_at", "carrier_delivered_at",
              "warehouse_received_at", "inspected_at", "approved_at", "replacement_shipped_at", "closed_at")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def timestamp(value) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return parsed.astimezone(timezone.utc) if parsed.tzinfo else None
    except (ValueError, OverflowError):
        return None


def safe_url(value) -> str | None:
    if not isinstance(value, str):
        return None
    try:
        parts = urlsplit(value)
        return value if parts.scheme == "https" and parts.hostname and not parts.username and not parts.password else None
    except ValueError:
        return None


def derive_deadlines(milestones: dict, policies: dict) -> dict[str, str]:
    """Only explicitly configured clocks create deadlines; invalid policy stays unknown."""
    result = {}
    if not isinstance(policies, dict) or not isinstance(milestones, dict):
        return result
    for clock, policy in policies.items():
        if clock not in {"customer", "transit", "inspection", "resolution", "reply"} or not isinstance(policy, dict):
            continue
        moment = timestamp(milestones.get(policy.get("milestone")))
        amount = policy.get("amount")
        if moment is None or not isinstance(amount, (int, float)) or isinstance(amount, bool) or not 0 <= amount <= 100000:
            continue
        unit = policy.get("unit")
        try:
            zone = ZoneInfo(policy["timezone"])
            if unit == "elapsed_hours":
                due = moment + timedelta(hours=amount)
            elif unit in {"calendar_days", "business_days"} and int(amount) == amount:
                due = moment.astimezone(zone)
                if unit == "calendar_days":
                    due += timedelta(days=amount)
                else:
                    weekdays = policy.get("weekdays")
                    if not isinstance(weekdays, list) or not weekdays or any(type(day) is not int or day not in range(7) for day in weekdays):
                        continue
                    holidays = {date.fromisoformat(value) for value in policy.get("holidays", [])}
                    remaining = int(amount)
                    while remaining:
                        due += timedelta(days=1)
                        if due.weekday() in weekdays and due.date() not in holidays:
                            remaining -= 1
            else:
                continue
            result[clock] = due.astimezone(timezone.utc).isoformat()
        except (KeyError, ValueError, TypeError, OverflowError):
            continue
    return result


def ensure_schema(conn) -> None:
    statements = (
        """CREATE TABLE IF NOT EXISTS sop_return_cases (
            id TEXT PRIMARY KEY, source TEXT NOT NULL, source_return_id TEXT NOT NULL,
            store_id TEXT NOT NULL DEFAULT '', order_id TEXT, order_number TEXT NOT NULL DEFAULT '',
            requested_at TEXT, source_status TEXT NOT NULL DEFAULT '', source_updated_at TEXT,
            observed_at TEXT NOT NULL, record_json TEXT NOT NULL, owner_id INTEGER,
            owner_name TEXT, owner_team TEXT, assignment_override INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            UNIQUE(source, store_id, source_return_id)
        )""",
        "CREATE INDEX IF NOT EXISTS idx_sop_returns_scope ON sop_return_cases(source,store_id)",
        "CREATE INDEX IF NOT EXISTS idx_sop_returns_order ON sop_return_cases(store_id,order_id)",
        "CREATE INDEX IF NOT EXISTS idx_sop_returns_source_return ON sop_return_cases(source, source_return_id)",
        """CREATE TABLE IF NOT EXISTS sop_return_children (
            case_id TEXT NOT NULL REFERENCES sop_return_cases(id), kind TEXT NOT NULL,
            source_id TEXT NOT NULL, record_json TEXT NOT NULL,
            PRIMARY KEY(case_id,kind,source_id)
        )""",
        """CREATE TABLE IF NOT EXISTS sop_return_aliases (
            source TEXT NOT NULL, scope TEXT NOT NULL, source_id TEXT NOT NULL,
            case_id TEXT NOT NULL REFERENCES sop_return_cases(id), evidence TEXT NOT NULL,
            PRIMARY KEY(source,scope,source_id)
        )""",
        "CREATE INDEX IF NOT EXISTS idx_sop_return_alias_case_source ON sop_return_aliases(case_id,source)",
        """CREATE TABLE IF NOT EXISTS sop_return_notes (
            id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES sop_return_cases(id),
            body TEXT NOT NULL, author_id INTEGER NOT NULL, author_name TEXT NOT NULL,
            created_at TEXT NOT NULL, request_id TEXT NOT NULL, UNIQUE(case_id,request_id)
        )""",
        """CREATE TABLE IF NOT EXISTS sop_return_tasks (
            id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES sop_return_cases(id),
            title TEXT NOT NULL, owner_id INTEGER, owner_name TEXT, due_at TEXT,
            status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','completed')),
            evidence_url TEXT, created_at TEXT NOT NULL, created_by INTEGER NOT NULL,
            completed_at TEXT, completed_by INTEGER, request_id TEXT NOT NULL,
            UNIQUE(case_id,request_id)
        )""",
        "CREATE INDEX IF NOT EXISTS idx_sop_return_tasks_case ON sop_return_tasks(case_id,status,due_at)",
        """CREATE TABLE IF NOT EXISTS sop_return_activity (
            id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES sop_return_cases(id),
            kind TEXT NOT NULL, body TEXT NOT NULL, actor_id INTEGER, actor_name TEXT NOT NULL,
            created_at TEXT NOT NULL, event_key TEXT, UNIQUE(case_id,event_key)
        )""",
        "CREATE INDEX IF NOT EXISTS idx_sop_return_activity_case ON sop_return_activity(case_id,created_at)",
        """CREATE TABLE IF NOT EXISTS sop_return_sync_health (
            source TEXT PRIMARY KEY, last_successful_fetch TEXT, last_attempt_at TEXT,
            status TEXT NOT NULL DEFAULT 'not_connected', message TEXT, import_run_id TEXT,
            cursor TEXT, metadata_json TEXT NOT NULL DEFAULT '{}'
        )""",
    )
    for statement in statements:
        conn.execute(statement)
    health_columns = {row["name"] for row in conn.execute("PRAGMA table_info(sop_return_sync_health)")}
    for name, declaration in (("cursor", "TEXT"), ("metadata_json", "TEXT NOT NULL DEFAULT '{}'")):
        if name not in health_columns:
            conn.execute(f"ALTER TABLE sop_return_sync_health ADD COLUMN {name} {declaration}")


def _json(value) -> str:
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def _event(conn, case_id: str, kind: str, body: str, user=None, event_key=None, occurred_at=None) -> None:
    user = user or {}
    conn.execute("""INSERT OR IGNORE INTO sop_return_activity
        (id,case_id,kind,body,actor_id,actor_name,created_at,event_key) VALUES (?,?,?,?,?,?,?,?)""",
        (str(uuid.uuid4()), case_id, kind, body, user.get("id"), user.get("name") or "Source sync",
         occurred_at or now_iso(), event_key))


def load_source_record(conn, case_id: str) -> dict:
    row = conn.execute("SELECT record_json FROM sop_return_cases WHERE id=?", (case_id,)).fetchone()
    if not row:
        raise LookupError("Return not found")
    result = json.loads(row["record_json"])
    if result.get("merged_into"):
        return load_source_record(conn, result["merged_into"])
    for kind in CHILDREN:
        result[kind] = []
    for child in conn.execute("SELECT kind,record_json FROM sop_return_children WHERE case_id=?", (case_id,)):
        result[child["kind"]].append(json.loads(child["record_json"]))
    return result


def list_source_records(conn, open_only: bool = False) -> list[dict]:
    children = defaultdict(lambda: {kind: [] for kind in CHILDREN})
    for row in conn.execute("SELECT case_id,kind,record_json FROM sop_return_children"):
        children[row["case_id"]][row["kind"]].append(json.loads(row["record_json"]))
    records = []
    for row in conn.execute("SELECT id,record_json FROM sop_return_cases"):
        record = json.loads(row["record_json"])
        if record.get("merged_into"):
            continue
        record.update(children[row["id"]])
        if not open_only or classify_case(record)["stage"] in OPEN_STAGES:
            records.append({**record, "case_id": row["id"]})
    return records


def _link_manual_authorization(conn, data: dict, old_row, target) -> str:
    existing = load_source_record(conn, target["id"])
    def quantities(record):
        values = Counter()
        for item in record.get("items") or []:
            if not item.get("line_item_id") or type(item.get("quantity")) is not int or item["quantity"] <= 0:
                raise ValueError("Cross-source matching requires exact returned line IDs and quantities")
            values[str(item["line_item_id"])] += item["quantity"]
        return values
    if (not data.get("order_id") or str(data["order_id"]) != str(existing.get("order_id"))
            or not quantities(data) or quantities(data) != quantities(existing)):
        raise ValueError("Cross-source authorization evidence does not match the order and returned quantities")
    provenance = existing.setdefault("provenance", {})
    manual_sources = provenance.setdefault("manual_sources", {})
    manual_sources[data["source_return_id"]] = {key: data.get(key) for key in
        ("source_return_id", "source_status", "source_owner", "requested_at", "provenance", "raw_payload")}
    linked = provenance.setdefault("linked_records", {})
    for key, value in (data.get("provenance", {}).get("linked_records") or {}).items():
        if isinstance(value, list):
            linked[key] = list(dict.fromkeys([*(linked.get(key) or []), *value]))
        elif value and key not in linked:
            linked[key] = value
    existing["milestones"] = {key: (existing.get("milestones") or {}).get(key) or (data.get("milestones") or {}).get(key) for key in MILESTONES}
    existing["deadlines"] = {**(data.get("deadlines") or {}), **{key: value for key, value in (existing.get("deadlines") or {}).items() if value}}
    if data.get("original_obligation") in {"waived", "resolved"}:
        existing["original_obligation"] = data["original_obligation"]
    if (existing.get("money") or {}).get("gross_minor") is None and (data.get("money") or {}).get("gross_minor") is not None:
        existing["money"] = data["money"]
        existing["fees"] = data.get("fees") or []
    existing["source_notes"] += [{**note, "id": "manual:" + data["source_return_id"] + ":" + str(note.get("id") or index)}
                                 for index, note in enumerate(data.get("source_notes") or [])]
    existing["links"] += [link for link in data.get("links") or [] if link.get("source") == "manual"]
    scope = str((data.get("provenance") or {}).get("spreadsheet_id") or "")
    if old_row and old_row["id"] != target["id"]:
        previous_id = old_row["id"]
        for table in ("sop_return_notes", "sop_return_tasks"):
            for work in conn.execute(f"SELECT id,request_id FROM {table} WHERE case_id=?", (previous_id,)).fetchall():
                if table == "sop_return_tasks" and work["request_id"] == "system:deadline":
                    conn.execute("DELETE FROM sop_return_tasks WHERE id=?", (work["id"],))
                    continue
                conn.execute(f"UPDATE {table} SET case_id=?,request_id=? WHERE id=?",
                             (target["id"], "merged:" + previous_id + ":" + work["request_id"], work["id"]))
        conn.execute("UPDATE sop_return_activity SET case_id=?,event_key=CASE WHEN event_key IS NULL THEN NULL ELSE ? || event_key END WHERE case_id=?",
                     (target["id"], "merged:" + previous_id + ":", previous_id))
        conn.execute("UPDATE sop_return_aliases SET case_id=? WHERE case_id=?", (target["id"], previous_id))
        conn.execute("UPDATE sop_return_cases SET record_json=?,updated_at=? WHERE id=?",
                     (_json({"merged_into": target["id"]}), now_iso(), previous_id))
        if old_row["assignment_override"] and not target["assignment_override"]:
            conn.execute("UPDATE sop_return_cases SET owner_id=?,owner_name=?,owner_team=?,assignment_override=1 WHERE id=?",
                         (old_row["owner_id"], old_row["owner_name"], old_row["owner_team"], target["id"]))
    conn.execute("INSERT OR REPLACE INTO sop_return_aliases(source,scope,source_id,case_id,evidence) VALUES ('manual',?,?,?,?)",
                 (scope, data["source_return_id"], target["id"], data["provenance"]["identity_evidence_reference"]))
    identity = upsert_case(conn, existing)
    _event(conn, identity, "identity", "Explicit evidence linked manual intake to this Redo authorization.",
           event_key="manual-alias:" + data["source_return_id"])
    return identity


def upsert_case(conn, record: dict) -> str:
    """Idempotent source observation; stable aliases are the only cross-source merge.

    The connector supplies provisional manual identities when the sheet has no ID.
    Those must have identity_verified=False and remain outside verified totals.
    """
    ensure_schema(conn)
    data = dict(record)
    data.pop("case_id", None)
    source = data.get("source")
    identity = str(data.get("source_return_id") or "").strip()
    if source not in {"redo", "manual"} or not identity:
        raise ValueError("A known return source and source identity are required")
    scope = str(data.get("store_id") or "") if source == "redo" else str((data.get("provenance") or {}).get("spreadsheet_id") or "")
    alias = conn.execute("SELECT case_id FROM sop_return_aliases WHERE source=? AND scope=? AND source_id=?",
                         (source, scope, identity)).fetchone()
    row = conn.execute("SELECT * FROM sop_return_cases WHERE id=?", (alias[0],)).fetchone() if alias else conn.execute(
        "SELECT * FROM sop_return_cases WHERE source=? AND store_id=? AND source_return_id=?",
        (source, str(data.get("store_id") or ""), identity)).fetchone()
    if row is None and source == "redo" and data.get("store_id"):
        row = conn.execute("SELECT * FROM sop_return_cases WHERE source='redo' AND store_id='' AND source_return_id=?", (identity,)).fetchone()
    provenance = data.get("provenance") or {}
    linked_redo = (provenance.get("linked_records") or {}).get("redo_return_id")
    if source == "manual" and linked_redo and data.get("identity_verified") and provenance.get("same_authorization_verified") and provenance.get("identity_evidence_reference"):
        target = conn.execute("SELECT * FROM sop_return_cases WHERE source='redo' AND store_id=? AND source_return_id=?",
                              (str(data.get("store_id") or ""), str(linked_redo))).fetchone()
        if target:
            if row is None and provenance.get("provisional_source_id"):
                prior = conn.execute("SELECT case_id FROM sop_return_aliases WHERE source='manual' AND scope=? AND source_id=?",
                                     (scope, provenance["provisional_source_id"])).fetchone()
                if prior:
                    row = conn.execute("SELECT * FROM sop_return_cases WHERE id=?", (prior[0],)).fetchone()
            return _link_manual_authorization(conn, data, row, target)
        data["review_reasons"] = list(dict.fromkeys([*(data.get("review_reasons") or []), "Linked Redo authorization is not yet available for verification"]))
    promotion = source == "manual" and data.get("identity_verified") and provenance.get("identity_evidence_reference") and provenance.get("provisional_source_id")
    if row is None and promotion:
        previous_alias = conn.execute("SELECT case_id FROM sop_return_aliases WHERE source='manual' AND scope=? AND source_id=?",
                                      (scope, provenance["provisional_source_id"])).fetchone()
        if previous_alias:
            candidate = conn.execute("SELECT * FROM sop_return_cases WHERE id=?", (previous_alias[0],)).fetchone()
            if candidate and candidate["store_id"] not in {"", str(data.get("store_id") or "")}:
                raise ValueError("Manual identity evidence conflicts with its existing store")
            if candidate and candidate["order_number"] and candidate["order_number"].lstrip("#") != str(data.get("order_number") or "").lstrip("#"):
                raise ValueError("Manual identity evidence conflicts with its existing order")
            row = candidate
    if row and row["source_return_id"] != identity and not promotion:
        data["source_return_id"] = row["source_return_id"]
    case_id = row["id"] if row else "ret_" + uuid.uuid4().hex
    old = json.loads(row["record_json"]) if row else {}
    previous_stage = classify_case(load_source_record(conn, case_id))["stage"] if row else None
    if old.get("store_id") and not data.get("store_id"):
        data["store_id"] = old["store_id"]
    old_time, new_time = timestamp(old.get("source_updated_at")), timestamp(data.get("source_updated_at"))
    if old_time and new_time and new_time < old_time:
        return case_id
    # Source refreshes cannot erase verified physical evidence or turn a linked
    # record into an unlinked one just because a list response omits details.
    milestones = dict(old.get("milestones") or {})
    for key, value in (data.get("milestones") or {}).items():
        if key in MILESTONES and timestamp(value):
            milestones[key] = value
    provenance = {**(old.get("provenance") or {}), **(data.get("provenance") or {})}
    provenance["linked_records"] = {**(old.get("provenance", {}).get("linked_records") or {}),
                                    **(data.get("provenance", {}).get("linked_records") or {})}
    old_money, new_money = old.get("money") or {}, data.get("money") or {}
    supplied_items = "items" in record
    old_items = [json.loads(item[0]) for item in conn.execute("SELECT record_json FROM sop_return_children WHERE case_id=? AND kind='items'", (case_id,))] if row and supplied_items else []
    def item_identities(items):
        return sorted((str(item.get("id") or item.get("source_id") or ""), str(item.get("line_item_id") or ""), str(item.get("quantity"))) for item in items)
    items_changed = bool(row and supplied_items and item_identities(old_items) != item_identities(data.get("items") or []))
    if old_money.get("state") == "Verified" and new_money.get("state") != "Verified" and not items_changed:
        data["money"] = old_money
    if items_changed and old_money.get("gross_minor") is not None and new_money.get("state") != "Verified":
        data["money"] = {**new_money, "gross_minor": None, "already_net_minor": None, "state": "Unknown"}
        data["review_reasons"] = list(dict.fromkeys([*(data.get("review_reasons") or []), "Returned items changed; reverify their value and settlement"]))
    if old.get("original_obligation") in {"waived", "resolved"} and data.get("original_obligation") in {None, "unknown"}:
        data["original_obligation"] = old["original_obligation"]
    data = {**old, **data, "milestones": milestones, "provenance": provenance}
    children = {key: data.pop(key, []) for key in CHILDREN}
    moment = now_iso()
    data["observed_at"] = data.get("observed_at") or moment
    serialized = _json(data)
    if row:
        conn.execute("""UPDATE sop_return_cases SET source_return_id=?,store_id=?,order_id=?,order_number=?,requested_at=?,source_status=?,
            source_updated_at=?,observed_at=?,record_json=?,updated_at=? WHERE id=?""",
            (identity if promotion else row["source_return_id"], str(data.get("store_id") or row["store_id"]), data.get("order_id"), str(data.get("order_number") or ""), data.get("requested_at"),
             str(data.get("source_status") or ""), data.get("source_updated_at"), data["observed_at"], serialized, moment, case_id))
    else:
        conn.execute("""INSERT INTO sop_return_cases
            (id,source,source_return_id,store_id,order_id,order_number,requested_at,source_status,
             source_updated_at,observed_at,record_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (case_id, source, identity, str(data.get("store_id") or ""), data.get("order_id"), str(data.get("order_number") or ""),
             data.get("requested_at"), str(data.get("source_status") or ""), data.get("source_updated_at"),
             data["observed_at"], serialized, moment, moment))
    conn.execute("INSERT OR IGNORE INTO sop_return_aliases(source,scope,source_id,case_id,evidence) VALUES (?,?,?,?,?)",
                 (source, scope, identity, case_id, "Source identity"))
    if promotion and row and row["source_return_id"] != identity:
        _event(conn, case_id, "identity", "Manual intake linked to its verified immutable return ID.",
               event_key="identity:" + identity)
    if supplied_items:
        # Items are a complete source snapshot. Financial evidence and work stay
        # durable, but removed merchandise must not survive as an active item.
        conn.execute("DELETE FROM sop_return_children WHERE case_id=? AND kind='items'", (case_id,))
    if "fees" in record and provenance.get("money_evidence"):
        conn.execute("DELETE FROM sop_return_children WHERE case_id=? AND kind='fees'", (case_id,))
    if "outcomes" in record and provenance.get("resolution_evidence"):
        incoming_ids = {str(outcome.get("id") or outcome.get("source_id")) for outcome in record["outcomes"]}
        for saved in conn.execute("SELECT source_id,record_json FROM sop_return_children WHERE case_id=? AND kind='outcomes'", (case_id,)).fetchall():
            outcome = json.loads(saved["record_json"])
            partial_credit = (outcome.get("type") == "store_credit" and outcome.get("verified")
                              and outcome.get("status") in {"issued", "success", "successful", "succeeded"}
                              and _minor(outcome.get("verified_minor")) is not None)
            if saved["source_id"] not in incoming_ids and not (_outcome_complete(outcome) or _successful_refund(outcome) or partial_credit):
                conn.execute("DELETE FROM sop_return_children WHERE case_id=? AND kind='outcomes' AND source_id=?", (case_id, saved["source_id"]))
    for kind, values in children.items():
        for child in values:
            child = dict(child)
            key = str(child.get("id") or child.get("source_id") or hashlib.sha256(_json(child).encode()).hexdigest())
            child["id"] = key
            previous = conn.execute("SELECT record_json FROM sop_return_children WHERE case_id=? AND kind=? AND source_id=?",
                                    (case_id, kind, key)).fetchone()
            if previous:
                prior = json.loads(previous[0])
                # An incomplete refresh must not undo a verified outcome.
                if kind == "outcomes" and prior.get("verified") and not child.get("verified"):
                    child = {**child, **prior}
            conn.execute("""INSERT INTO sop_return_children(case_id,kind,source_id,record_json) VALUES (?,?,?,?)
                ON CONFLICT(case_id,kind,source_id) DO UPDATE SET record_json=excluded.record_json""", (case_id, kind, key, _json(child)))
    fingerprint_data = {key: value for key, value in data.items() if key not in {"observed_at", "raw_payload", "closure_basis"}}
    fingerprint_data["milestones"] = {key: value for key, value in milestones.items() if key != "closed_at"}
    fingerprint_data.update(children)
    fingerprint = hashlib.sha256(_json(fingerprint_data).encode()).hexdigest()
    _event(conn, case_id, "source", "Source record imported" if not row else "Source evidence refreshed",
           event_key="source:" + source + ":" + fingerprint, occurred_at=data["observed_at"])
    current_stage = classify_case(load_source_record(conn, case_id))
    if previous_stage and previous_stage != current_stage["stage"]:
        _event(conn, case_id, "stage", "Moved to " + current_stage["stage_label"] + ": " + current_stage["next_action"],
               event_key="stage:" + fingerprint, occurred_at=data["observed_at"])
    if current_stage["stage"] in {"completed", "canceled"} and not timestamp(data["milestones"].get("closed_at")):
        data["milestones"]["closed_at"] = moment
        data["closure_basis"] = "verified_at"
        conn.execute("UPDATE sop_return_cases SET record_json=? WHERE id=?", (_json(data), case_id))
    _sync_deadline_review_task(conn, case_id, fingerprint)
    _sync_customer_response_task(conn, case_id, fingerprint)
    return case_id


def _sync_deadline_review_task(conn, case_id: str, fingerprint: str) -> None:
    current = classify_case(load_source_record(conn, case_id))
    missing = current["stage"] in OPEN_STAGES and current["due_at"] is None
    task = conn.execute("SELECT id,status FROM sop_return_tasks WHERE case_id=? AND request_id='system:deadline'", (case_id,)).fetchone()
    moment = now_iso()
    if missing and not task:
        conn.execute("""INSERT INTO sop_return_tasks
            (id,case_id,title,created_at,created_by,request_id) VALUES (?,?,?,?,0,'system:deadline')""",
            (str(uuid.uuid4()), case_id, "Confirm the missing milestone and approved deadline policy", moment))
        _event(conn, case_id, "task", "Deadline review required; no deadline has been invented.", event_key="system:deadline:created")
    elif task and missing and task["status"] == "completed":
        conn.execute("UPDATE sop_return_tasks SET status='open',completed_at=NULL,completed_by=NULL WHERE id=?", (task["id"],))
        _event(conn, case_id, "task", "Deadline review reopened because required evidence remains missing.", event_key="system:deadline:reopened:" + fingerprint)
    elif task and not missing and task["status"] == "open":
        conn.execute("UPDATE sop_return_tasks SET status='completed',completed_at=?,completed_by=0 WHERE id=?", (moment, task["id"]))
        _event(conn, case_id, "task", "Deadline review resolved by source evidence.", event_key="system:deadline:resolved:" + fingerprint)


def _sync_customer_response_task(conn, case_id: str, fingerprint: str) -> None:
    record = load_source_record(conn, case_id)
    if "customer_response_required" not in record:
        return
    required = record["customer_response_required"] is True
    task = conn.execute("SELECT id,status FROM sop_return_tasks WHERE case_id=? AND request_id='system:reply'", (case_id,)).fetchone()
    due = timestamp((record.get("deadlines") or {}).get("reply"))
    link = next((safe_url(link.get("url")) for link in record.get("links", []) if link.get("source") == "freshdesk" and safe_url(link.get("url"))), None)
    title = "Respond to the linked Freshdesk conversation" if due else "Confirm the response deadline and reply in Freshdesk"
    if required and not task:
        conn.execute("""INSERT INTO sop_return_tasks
            (id,case_id,title,due_at,evidence_url,created_at,created_by,request_id)
            VALUES (?,?,?,?,?,?,0,'system:reply')""", (str(uuid.uuid4()), case_id, title, due.isoformat() if due else None, link, now_iso()))
        _event(conn, case_id, "task", "A linked customer conversation requires a response in Freshdesk.", event_key="system:reply:created:" + fingerprint)
    elif task and required:
        conn.execute("UPDATE sop_return_tasks SET title=?,due_at=?,evidence_url=?,status='open',completed_at=NULL,completed_by=NULL WHERE id=?",
                     (title, due.isoformat() if due else None, link, task["id"]))
        if task["status"] == "completed":
            _event(conn, case_id, "task", "Freshdesk response remains pending verification.", event_key="system:reply:reopened:" + fingerprint)
    elif task and not required and task["status"] == "open":
        conn.execute("UPDATE sop_return_tasks SET status='completed',completed_at=?,completed_by=0 WHERE id=?", (now_iso(), task["id"]))
        _event(conn, case_id, "task", "Linked Freshdesk evidence resolved the response task.", event_key="system:reply:resolved:" + fingerprint)


def _minor(value) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def _unique_outcomes(record: dict) -> list[dict]:
    outcomes = {}
    for outcome in record.get("outcomes") or []:
        key = (outcome.get("source"), outcome.get("id") or outcome.get("source_id") or _json(outcome))
        outcomes[key] = outcome
    return list(outcomes.values())


def _successful_refund(outcome: dict) -> bool:
    return bool(outcome.get("verified") and outcome.get("status") in {"success", "successful", "succeeded"}
                and _minor(outcome.get("verified_minor")) is not None and outcome.get("currency"))


def _outcome_complete(outcome: dict) -> bool:
    if not outcome.get("verified"):
        return False
    kind = outcome.get("type")
    if kind == "refund":
        expected = _minor(outcome.get("expected_minor"))
        return bool(_successful_refund(outcome) and expected is not None and outcome["verified_minor"] >= expected)
    if kind == "store_credit":
        expected, verified = _minor(outcome.get("expected_minor")), _minor(outcome.get("verified_minor"))
        return bool(timestamp(outcome.get("occurred_at")) and outcome.get("status") in {"issued", "success", "successful", "succeeded"}
                    and outcome.get("currency") and expected is not None and verified is not None and verified >= expected)
    if kind == "exchange":
        return bool(outcome.get("status") == "shipped" and timestamp(outcome.get("occurred_at")))
    return kind == "no_action" and bool(outcome.get("reason"))


def calculate_money(record: dict) -> dict:
    data = record.get("money") or {}
    unit = data.get("currency")
    unit = unit if isinstance(unit, str) and re.fullmatch(r"[A-Z]{3}", unit) else None
    gross = _minor(data.get("gross_minor")) if unit else None
    fees, seen = [], set()
    deduction = 0
    deductions_known = data.get("deductions_known") is True
    discrepancies = []
    for fee in record.get("fees") or []:
        key = (fee.get("source"), fee.get("id"))
        if key in seen:
            continue
        seen.add(key)
        fees.append(fee)
        if fee.get("approved") is True and fee.get("payer") == "customer":
            amount = _minor(fee.get("amount_minor"))
            if amount is None or fee.get("currency") != unit:
                deductions_known = False
            else:
                deduction += amount
    deduction = deduction if deductions_known and unit else None
    net = gross - deduction if gross is not None and deduction is not None else None
    if net is not None and net < 0:
        discrepancies.append("Approved customer deductions exceed returned merchandise value.")
    already_net = _minor(data.get("already_net_minor")) if unit else None
    if net is None and already_net is not None and data.get("net_basis_verified") is True:
        net = already_net
    elif net is not None and already_net is not None and net != already_net:
        discrepancies.append("Source net value does not match merchandise less approved deductions.")
    settlement = None
    additions = [data.get(key) for key in ("refundable_tax_minor", "refundable_shipping_minor", "adjustment_minor")]
    if net is not None and all(isinstance(value, int) and not isinstance(value, bool) for value in additions):
        settlement = net + sum(additions)
    refunds = [outcome for outcome in _unique_outcomes(record) if outcome.get("type") == "refund"]
    expected = sum(outcome["expected_minor"] for outcome in refunds) if refunds and all(
        _minor(outcome.get("expected_minor")) is not None and outcome.get("currency") == unit for outcome in refunds) else None
    verified = sum(outcome["verified_minor"] for outcome in refunds if _successful_refund(outcome) and outcome.get("currency") == unit)
    pending = expected - verified if expected is not None else None
    if pending is not None and pending < 0:
        discrepancies.append("Verified cash refunds exceed the expected case allocation.")
    state = data.get("state") if net is not None else "Unknown"
    state = state if state in {"Expected", "Verified", "Unknown"} else "Expected"
    if not record.get("identity_verified", False):
        state = "Unknown"
    return {"gross_minor": gross, "deductions_minor": deduction, "net_minor": net, "currency": unit,
            "state": state, "expected_settlement_minor": settlement, "verified_refund_minor": verified if refunds else None,
            "pending_refund_minor": pending, "components": fees, "discrepancies": discrepancies}


def _resolution_action(types) -> str:
    return {frozenset({"refund"}): "Verify successful refund", frozenset({"store_credit"}): "Verify store credit was issued",
            frozenset({"exchange"}): "Verify replacement shipment"}.get(frozenset(types), "Verify refund, credit or replacement shipment")


def classify_case(record: dict, now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    milestones = record.get("milestones") or {}
    physical = record.get("physical_status", "unknown")
    reasons = list(record.get("review_reasons") or [])
    if not record.get("identity_verified"):
        reasons.append("Verify this return's source identity and authorization.")
    if not record.get("store_id"):
        reasons.append("Confirm the store for this return.")
    original = record.get("original_obligation", "unknown")
    physical_done = original in {"waived", "resolved"} or bool(timestamp(milestones.get("inspected_at")))
    outcomes = _unique_outcomes(record)
    required_types = set(record.get("resolution_types") or [])
    verified_types = set()
    for outcome in outcomes:
        if _outcome_complete(outcome):
            verified_types.add(outcome.get("type"))
    outcomes_done = bool(required_types) and required_types <= verified_types and all(
        _outcome_complete(outcome) for outcome in outcomes if outcome.get("type") in required_types)
    source_status = str(record.get("source_status") or "").lower()
    cancellation = record.get("cancellation_verified") and record.get("cancellation_reason")
    cancellation_safe = physical_done and (not required_types or outcomes_done)
    if cancellation and cancellation_safe and not reasons:
        stage, action, clock = "canceled", "No further action", None
    elif physical_done and outcomes_done and not reasons:
        stage, action, clock = "completed", "No further action", None
    elif reasons or (source_status in {"rejected", "deleted", "flagged", "needs_review", "in_review", "pre_shipment"}
                     and physical == "unknown" and not any(milestones.values())):
        stage, action, clock = "needs_review", "Assign and verify the missing return evidence", None
    elif not physical_done:
        if timestamp(milestones.get("warehouse_received_at")) or physical == "received":
            stage, action, clock = "ready_inspect", "Inspect item and record the decision", "inspection"
        elif timestamp(milestones.get("carrier_delivered_at")) or physical == "delivered":
            stage, action, clock = "ready_inspect", "Confirm warehouse receipt", "inspection"
        elif timestamp(milestones.get("carrier_accepted_at")) or physical == "in_transit":
            stage, action, clock = "coming_back", "Monitor tracking and investigate stalled movement", "transit"
        elif timestamp(milestones.get("authorized_at")) or physical == "waiting":
            stage, action, clock = "waiting_customer", "Check return tracking and follow up by the shipment deadline", "customer"
        else:
            stage, action, clock = "needs_review", "Verify authorization and the original return obligation", None
            reasons.append("Required physical return evidence is missing.")
    else:
        stage, action, clock = "finish_resolution", _resolution_action(required_types), "resolution"
    due = (record.get("deadlines") or {}).get(clock) if clock else None
    parsed_due = timestamp(due)
    due = parsed_due.isoformat() if parsed_due else None
    closed = stage in {"completed", "canceled"}
    if not closed and not due:
        reasons.append("Deadline unknown: a verified milestone or approved policy target is missing.")
    overdue = bool(parsed_due and now > parsed_due and not closed)
    due_today = bool(parsed_due and parsed_due.astimezone(ZoneInfo(TIMEZONE)).date() == now.astimezone(ZoneInfo(TIMEZONE)).date() and not closed)
    return {"stage": stage, "stage_label": STAGES[stage], "next_action": action, "due_at": due,
            "deadline_basis": clock or "Unknown", "overdue": overdue, "due_today": due_today,
            "overdue_days": max(0, (now.astimezone(ZoneInfo(TIMEZONE)).date() - parsed_due.astimezone(ZoneInfo(TIMEZONE)).date()).days) if overdue else 0,
            "overdue_reason": (f"{action}. The {clock} deadline has passed while this obligation remains open." if overdue else None),
            "review_reasons": list(dict.fromkeys(reasons))}


def _case(row, record, tasks=(), now=None) -> dict:
    now = now or datetime.now(timezone.utc)
    classified = classify_case(record, now)
    money = calculate_money(record)
    classified["review_reasons"] += money["discrepancies"]
    outstanding = [task for task in tasks if task["status"] == "open"]
    classified["physical_due_at"] = classified["due_at"]
    classified["physical_next_action"] = classified["next_action"]
    obligations = [(timestamp(task["due_at"]), task) for task in outstanding if timestamp(task["due_at"])]
    if classified["due_at"]:
        obligations.append((timestamp(classified["due_at"]), None))
    resolution_due = timestamp((record.get("deadlines") or {}).get("resolution"))
    if resolution_due and any(not _outcome_complete(outcome) for outcome in _unique_outcomes(record)):
        obligations.append((resolution_due, {"_clock": "resolution", "title": _resolution_action(record.get("resolution_types") or [])}))
    reply_due = timestamp((record.get("deadlines") or {}).get("reply"))
    if reply_due and record.get("customer_response_required"):
        obligations.append((reply_due, {"_clock": "reply", "title": "Respond to the linked Freshdesk conversation"}))
    if obligations and classified["stage"] in OPEN_STAGES:
        deadline, task = min(obligations, key=lambda obligation: obligation[0])
        overdue = now > deadline
        classified.update(due_at=deadline.isoformat(), overdue=overdue,
                          due_today=any(moment.astimezone(ZoneInfo(TIMEZONE)).date() == now.astimezone(ZoneInfo(TIMEZONE)).date() for moment, _ in obligations),
                          overdue_days=max(0, (now.astimezone(ZoneInfo(TIMEZONE)).date() - deadline.astimezone(ZoneInfo(TIMEZONE)).date()).days) if overdue else 0)
        if task:
            classified.update(next_action=task["title"], deadline_basis=task.get("_clock", "task"),
                              overdue_reason=f"Outstanding action overdue: {task['title']}" if overdue else None)
    return {"id": row["id"], "source": row["source"], "source_return_id": row["source_return_id"],
            "sources": sorted(set(record.get("_sources") or [row["source"]])),
            "store_id": row["store_id"] or None, "store_name": record.get("store_name"), "order_id": row["order_id"], "order_number": row["order_number"],
            "requested_at": row["requested_at"], "source_status": row["source_status"], "updated_at": row["updated_at"],
            "observed_at": row["observed_at"],
            "resolution_types": record.get("resolution_types") or [], "source_owner": record.get("source_owner"),
            "owner_id": row["owner_id"] if row["assignment_override"] else record.get("source_owner_id"),
            "owner_name": row["owner_name"] if row["assignment_override"] else record.get("source_owner_name"),
            "owner_team": row["owner_team"] if row["assignment_override"] else record.get("source_owner_team"),
            "money": money, "identity_verified": bool(record.get("identity_verified")),
            "open_task_count": len(outstanding), **classified}


def aggregate(cases: list[dict]) -> dict:
    currencies = defaultdict(lambda: {"count": 0, "gross_minor": 0, "deductions_minor": 0, "net_minor": 0,
                                       "gross_unknown_count": 0, "deductions_unknown_count": 0})
    unknown = 0
    for case in cases:
        money = case["money"]
        if money["net_minor"] is None or not money["currency"] or not case["identity_verified"]:
            unknown += 1
            continue
        value = currencies[money["currency"]]
        value["count"] += 1
        for field in ("gross_minor", "deductions_minor", "net_minor"):
            if money[field] is not None:
                value[field] += money[field]
            elif field != "net_minor":
                value[field.replace("_minor", "_unknown_count")] += 1
    unit = next(iter(currencies)) if len(currencies) == 1 else None
    result = {"count": len(cases), "currency": unit, "by_currency": dict(sorted(currencies.items())),
              "unknown_count": unknown, "overdue_count": sum(case["overdue"] for case in cases),
              "due_today_count": sum(case["due_today"] for case in cases)}
    for field in ("gross_minor", "deductions_minor", "net_minor"):
        result[field] = currencies[unit][field] if unit else (0 if not cases else None)
        if unit and field != "net_minor" and currencies[unit][field.replace("_minor", "_unknown_count")]:
            result[field] = None
    return result


def list_cases(conn, *, q="", store="", source="", stage="", view="all", history="open", page=1, page_size=25, user_id=None) -> dict:
    clauses, parameters = [], []
    if store:
        clauses.append("store_id=?")
        parameters.append(store)
    if source:
        clauses.append("(source=? OR EXISTS(SELECT 1 FROM sop_return_aliases a WHERE a.case_id=sop_return_cases.id AND a.source=?))")
        parameters.extend((source, source))
    rows = conn.execute("SELECT * FROM sop_return_cases" + (" WHERE " + " AND ".join(clauses) if clauses else ""), parameters).fetchall()
    # Bulk evidence/work/alias reads avoid one query per case when deriving cards.
    children, tasks, aliases = defaultdict(lambda: defaultdict(list)), defaultdict(list), defaultdict(list)
    ids = {row["id"] for row in rows}
    for child in conn.execute("SELECT case_id,kind,record_json FROM sop_return_children"):
        if child["case_id"] in ids:
            children[child["case_id"]][child["kind"]].append(json.loads(child["record_json"]))
    for task in conn.execute("SELECT * FROM sop_return_tasks WHERE status='open'"):
        if task["case_id"] in ids:
            tasks[task["case_id"]].append(dict(task))
    for alias in conn.execute("SELECT case_id,source,source_id FROM sop_return_aliases WHERE source IN ('redo','manual')"):
        if alias["case_id"] in ids:
            aliases[alias["case_id"]].append(dict(alias))
    cases = []
    for row in rows:
        record = json.loads(row["record_json"])
        if record.get("merged_into"):
            continue
        record.update(children[row["id"]])
        record["_sources"] = [row["source"], *[alias["source"] for alias in aliases[row["id"]]]]
        if q and q.casefold() not in " ".join([row["source_return_id"], row["order_number"], row["store_id"],
                                               *[alias["source_id"] for alias in aliases[row["id"]]],
                                               *[str(item.get("sku", "")) + " " + str(item.get("description", "")) for item in record.get("items", [])]]).casefold():
            continue
        cases.append(_case(row, record, tasks[row["id"]]))
    open_cases = [case for case in cases if case["stage"] in OPEN_STAGES]
    summary = aggregate(open_cases)
    stages = [{"key": key, "label": STAGES[key], **aggregate([case for case in open_cases if case["stage"] == key])} for key in OPEN_STAGES[:4]]
    filtered = [case for case in cases if (history == "all" or (history == "open" and case["stage"] in OPEN_STAGES) or case["stage"] == history)]
    if stage:
        filtered = [case for case in filtered if case["stage"] == stage]
    if view == "attention":
        filtered = [case for case in filtered if case["overdue"] or case["due_today"] or case["review_reasons"] or not case["owner_id"]]
    elif view == "mine":
        filtered = [case for case in filtered if case["owner_id"] == user_id or any(task["owner_id"] == user_id for task in tasks[case["id"]])]
    filtered.sort(key=lambda case: (not case["overdue"], case["due_at"] or "9999", case["requested_at"] or "9999", case["id"]))
    visible = filtered[(page - 1) * page_size:page * page_size]
    store_labels, stores = {}, set()
    for row in conn.execute("SELECT store_id,record_json FROM sop_return_cases WHERE store_id<>''"):
        record = json.loads(row["record_json"])
        if record.get("merged_into"):
            continue
        stores.add(row["store_id"])
        if record.get("store_name"):
            store_labels[row["store_id"]] = record["store_name"]
    return {"items": visible, "total": len(filtered), "page": page, "page_size": page_size, "summary": summary,
            "stages": stages, "needs_review": aggregate([case for case in open_cases if case["stage"] == "needs_review"]),
            "subtotal": aggregate(visible), "timezone": TIMEZONE, "warnings": [],
            "stores": sorted(stores), "store_labels": store_labels}


def get_case(conn, case_id: str) -> dict:
    row = conn.execute("SELECT * FROM sop_return_cases WHERE id=?", (case_id,)).fetchone()
    if not row:
        raise LookupError("Return not found")
    if json.loads(row["record_json"]).get("merged_into"):
        return get_case(conn, json.loads(row["record_json"])["merged_into"])
    record = load_source_record(conn, case_id)
    record["_sources"] = [row["source"], *[alias[0] for alias in conn.execute("SELECT DISTINCT source FROM sop_return_aliases WHERE case_id=? AND source IN ('redo','manual')", (case_id,))]]
    tasks = [dict(task) for task in conn.execute("SELECT * FROM sop_return_tasks WHERE case_id=? ORDER BY status,created_at DESC", (case_id,))]
    result = _case(row, record, tasks)
    for task in tasks:
        task["overdue"] = bool(task["status"] == "open" and timestamp(task["due_at"]) and datetime.now(timezone.utc) > timestamp(task["due_at"]))
        task["kind"] = {"system:deadline": "system_review", "system:reply": "source_followup"}.get(task["request_id"], "user")
        task.pop("request_id", None)
    notes = [{**dict(note), "source": "dashboard"} for note in conn.execute("SELECT id,body,author_name,created_at FROM sop_return_notes WHERE case_id=? ORDER BY created_at DESC", (case_id,))]
    notes.extend(record["source_notes"])
    links = [{**link, "url": safe_url(link.get("url"))} for link in record["links"]]
    present = {link.get("source") for link in links}
    for source, label in (("redo", "Redo"), ("manual", "Manual return sheet"), ("shopify", "Shopify"), ("shipstation", "ShipStation"), ("freshdesk", "Freshdesk")):
        if source not in present:
            links.append({"source": source, "label": label, "url": None, "status": "missing", "message": "Link record"})
    shipments = [{**shipment, "tracking_url": safe_url(shipment.get("tracking_url"))} for shipment in record["shipments"]]
    outcomes = [{**outcome, "url": safe_url(outcome.get("url"))} for outcome in record["outcomes"]]
    result.update(items=record["items"], shipments=shipments, outcomes=outcomes, notes=notes, tasks=tasks,
                  activity=[dict(event) for event in conn.execute("SELECT id,kind,body,actor_name,created_at FROM sop_return_activity WHERE case_id=? ORDER BY created_at DESC", (case_id,))],
                  links=links, milestones={key: (record.get("milestones") or {}).get(key) for key in MILESTONES},
                  original_obligation=record.get("original_obligation", "unknown"), deadlines=record.get("deadlines") or {},
                  closure_basis=record.get("closure_basis"),
                  tickets=(record.get("provenance", {}).get("freshdesk") or {}).get("tickets", []),
                  customer_response_required=bool(record.get("customer_response_required")))
    return result


def assignees() -> dict:
    with get_user_db() as conn:
        users = [dict(row) for row in conn.execute("SELECT id,name,department_id FROM users_data WHERE is_active=1 ORDER BY name,id")]
    with get_db() as conn:
        departments = {row["id"]: row["name"] for row in conn.execute("SELECT id,name FROM departments")}
    return {"users": [{"id": user["id"], "name": user["name"], "team": departments.get(user["department_id"])} for user in users],
            "teams": sorted(set(departments.values()))}


def _owner(owner_id) -> str | None:
    if owner_id is None:
        return None
    with get_user_db() as conn:
        row = conn.execute("SELECT name FROM users_data WHERE id=? AND is_active=1", (owner_id,)).fetchone()
    if not row:
        raise ValueError("Choose an active team member")
    return row["name"]


def assign_case(conn, case_id, *, owner_id, owner_team, user) -> dict:
    case_id = get_case(conn, case_id)["id"]
    owner_name = _owner(owner_id)
    if owner_team:
        if not conn.execute("SELECT 1 FROM departments WHERE name=?", (owner_team,)).fetchone():
            raise ValueError("Choose an existing team")
    conn.execute("UPDATE sop_return_cases SET owner_id=?,owner_name=?,owner_team=?,assignment_override=1,updated_at=? WHERE id=?",
                 (owner_id, owner_name, owner_team, now_iso(), case_id))
    _event(conn, case_id, "assignment", "Assigned to " + (owner_name or "Unassigned") + (f" · {owner_team}" if owner_team else ""), user)
    return get_case(conn, case_id)


def add_note(conn, case_id, *, body, request_id, user) -> dict:
    case_id = get_case(conn, case_id)["id"]
    body = body.strip()
    if not body:
        raise ValueError("Enter a note")
    previous = conn.execute("SELECT body FROM sop_return_notes WHERE case_id=? AND request_id=?", (case_id, request_id)).fetchone()
    if previous and previous[0] != body:
        raise ValueError("This saved request has different content; refresh and retry")
    conn.execute("INSERT OR IGNORE INTO sop_return_notes(id,case_id,body,author_id,author_name,created_at,request_id) VALUES (?,?,?,?,?,?,?)",
                 (str(uuid.uuid4()), case_id, body, user["id"], user.get("name") or "Team member", now_iso(), request_id))
    _event(conn, case_id, "note", "Internal note added", user, "note:" + request_id)
    return get_case(conn, case_id)


def create_task(conn, case_id, *, title, owner_id, due_at, request_id, user, evidence_url=None) -> dict:
    case_id = get_case(conn, case_id)["id"]
    title = title.strip()
    if not title:
        raise ValueError("Enter a specific next action")
    if due_at and not timestamp(due_at):
        raise ValueError("Task deadlines must include a timezone")
    due_at = timestamp(due_at).isoformat() if due_at else None
    if evidence_url and not safe_url(evidence_url):
        raise ValueError("Evidence links must use HTTPS")
    owner_name = _owner(owner_id)
    existing = conn.execute("SELECT title,owner_id,due_at FROM sop_return_tasks WHERE case_id=? AND request_id=?", (case_id, request_id)).fetchone()
    if existing and (existing["title"], existing["owner_id"], existing["due_at"]) != (title, owner_id, due_at):
        raise ValueError("This saved request has different content; refresh and retry")
    conn.execute("""INSERT OR IGNORE INTO sop_return_tasks
        (id,case_id,title,owner_id,owner_name,due_at,evidence_url,created_at,created_by,request_id) VALUES (?,?,?,?,?,?,?,?,?,?)""",
        (str(uuid.uuid4()), case_id, title, owner_id, owner_name, due_at, evidence_url, now_iso(), user["id"], request_id))
    _event(conn, case_id, "task", "Task created: " + title, user, "task:" + request_id)
    return get_case(conn, case_id)


def complete_task(conn, case_id, task_id, user) -> dict:
    case_id = get_case(conn, case_id)["id"]
    task = conn.execute("SELECT * FROM sop_return_tasks WHERE id=? AND case_id=?", (task_id, case_id)).fetchone()
    if not task:
        raise LookupError("Task not found")
    if task["status"] != "completed":
        conn.execute("UPDATE sop_return_tasks SET status='completed',completed_at=?,completed_by=? WHERE id=?", (now_iso(), user["id"], task_id))
        _event(conn, case_id, "task", "Task completed: " + task["title"] + ". Return closure still requires verified source evidence.", user,
               "complete:" + task_id)
    return get_case(conn, case_id)
