"""Canonical OOS cases and independent vendor investigations in the shared app DB.

Source claims are retained separately from verified outcomes. Existing retail and
wholesale sheet editors continue to own their fields; this workspace writes only
internal work, evidence, selections and audit records.
"""
from __future__ import annotations

import hashlib
import json
import uuid
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from fastapi import HTTPException

from database import get_user_db
from services.sop_oos_rules import ORDER_EVIDENCE_MAX_AGE_SECONDS, classify, money, now_iso, resolution_verified, resolved_quantities, safe_url, summary, timestamp, vendor_rate

CHECKLIST = (
    "Vendor source received, fresh and complete", "All relevant inventory batches processed",
    "Vendor, style, color, size and store mapping verified", "Snapshot or delta and stock location verified",
    "Shared stock, reservations and update timing checked", "Scoped quantities read back from the source",
    "Cause, correction and verification documented",
)
SOURCE_META = {
    "retail_sheet": ("Retail · Weekly Numbers / OOS 2026", ["Customer work", "History"]),
    "wholesale_sheet": ("Wholesale · OOS", ["Customer work", "History"]),
    "shopify_tdo": ("Shopify · TDO", ["Order evidence", "Affected value"]),
    "shopify_wdo": ("Shopify · WDO", ["Order evidence", "Affected value"]),
    "shopify_kos": ("Shopify · KOS", ["Order evidence", "Affected value"]),
    "shopify_im": ("Shopify · IA / IM", ["Order evidence", "Affected value"]),
    "freshdesk": ("Freshdesk", ["Contact and choices"]),
    "victor": ("Victor message results", ["Contact and choices"]),
    "selection": ("Customer selection page", ["Contact and choices"]),
    "faire": ("Faire", ["Order evidence"]),
    "shipstation": ("ShipStation", ["Resolution checks"]),
}


def encode(value) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def stable_id(*parts) -> str:
    return hashlib.sha256(encode(parts).encode()).hexdigest()[:32]


def ensure_schema(conn) -> None:
    statements = (
        """CREATE TABLE IF NOT EXISTS sop_oos_cases (
            id TEXT PRIMARY KEY, canonical_key TEXT NOT NULL UNIQUE, channel TEXT NOT NULL,
            business TEXT NOT NULL, store TEXT, order_number TEXT NOT NULL,
            record_json TEXT NOT NULL, source_hash TEXT NOT NULL, source_updated_at TEXT,
            owner_id INTEGER, owner_name TEXT, next_action TEXT, due_at TEXT,
            assignment_override INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL)""",
        "CREATE INDEX IF NOT EXISTS idx_sop_oos_case_scope ON sop_oos_cases(business,channel,order_number)",
        "CREATE INDEX IF NOT EXISTS idx_sop_oos_case_owner ON sop_oos_cases(owner_id,due_at)",
        """CREATE TABLE IF NOT EXISTS sop_oos_source_rows (
            source TEXT NOT NULL, source_key TEXT NOT NULL, case_id TEXT NOT NULL REFERENCES sop_oos_cases(id),
            row_number INTEGER NOT NULL, payload_json TEXT NOT NULL, fingerprint TEXT NOT NULL,
            last_seen_at TEXT NOT NULL, PRIMARY KEY(source,source_key))""",
        "CREATE INDEX IF NOT EXISTS idx_sop_oos_source_case ON sop_oos_source_rows(case_id)",
        """CREATE TABLE IF NOT EXISTS sop_oos_evidence (
            case_id TEXT NOT NULL REFERENCES sop_oos_cases(id), kind TEXT NOT NULL,
            source_id TEXT NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL,
            PRIMARY KEY(case_id,kind,source_id))""",
        """CREATE TABLE IF NOT EXISTS sop_oos_investigations (
            id TEXT PRIMARY KEY, vendor_key TEXT NOT NULL, vendor_name TEXT NOT NULL,
            issue_scope TEXT NOT NULL, reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
            owner_id INTEGER, owner_name TEXT, due_at TEXT, next_action TEXT,
            cause TEXT, correction TEXT, evidence_url TEXT, verified_at TEXT,
            checklist_json TEXT NOT NULL DEFAULT '{}', version INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL)""",
        """CREATE UNIQUE INDEX IF NOT EXISTS idx_sop_oos_active_investigation
            ON sop_oos_investigations(vendor_key,issue_scope) WHERE status != 'closed'""",
        """CREATE TABLE IF NOT EXISTS sop_oos_case_investigations (
            case_id TEXT NOT NULL REFERENCES sop_oos_cases(id),
            investigation_id TEXT NOT NULL REFERENCES sop_oos_investigations(id),
            PRIMARY KEY(case_id,investigation_id))""",
        """CREATE TABLE IF NOT EXISTS sop_oos_notes (
            id TEXT PRIMARY KEY, record_kind TEXT NOT NULL, record_id TEXT NOT NULL,
            body TEXT NOT NULL, author_id INTEGER NOT NULL, author_name TEXT NOT NULL,
            created_at TEXT NOT NULL, request_id TEXT NOT NULL, UNIQUE(record_kind,record_id,request_id))""",
        """CREATE TABLE IF NOT EXISTS sop_oos_tasks (
            id TEXT PRIMARY KEY, record_kind TEXT NOT NULL, record_id TEXT NOT NULL,
            title TEXT NOT NULL, owner_id INTEGER, owner_name TEXT, due_at TEXT,
            status TEXT NOT NULL DEFAULT 'open', completed_at TEXT, completed_by INTEGER,
            created_at TEXT NOT NULL, created_by INTEGER NOT NULL, request_id TEXT NOT NULL,
            UNIQUE(record_kind,record_id,request_id))""",
        "CREATE INDEX IF NOT EXISTS idx_sop_oos_tasks_record ON sop_oos_tasks(record_kind,record_id,status,due_at)",
        """CREATE TABLE IF NOT EXISTS sop_oos_activity (
            id TEXT PRIMARY KEY, record_kind TEXT NOT NULL, record_id TEXT NOT NULL,
            kind TEXT NOT NULL, body TEXT NOT NULL, actor_id INTEGER, actor_name TEXT NOT NULL,
            created_at TEXT NOT NULL, event_key TEXT, UNIQUE(record_kind,record_id,event_key))""",
        "CREATE INDEX IF NOT EXISTS idx_sop_oos_activity_record ON sop_oos_activity(record_kind,record_id,created_at)",
        """CREATE TABLE IF NOT EXISTS sop_oos_request_receipts (
            scope TEXT NOT NULL,request_id TEXT NOT NULL,payload_hash TEXT NOT NULL,
            record_id TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(scope,request_id))""",
        """CREATE TABLE IF NOT EXISTS sop_oos_sync_health (
            source TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'not_connected', message TEXT NOT NULL,
            last_attempt_at TEXT, last_success_at TEXT, failure_count INTEGER NOT NULL DEFAULT 0,
            stale_after_seconds INTEGER NOT NULL DEFAULT 21600, record_count INTEGER,
            cursor TEXT, metadata_json TEXT NOT NULL DEFAULT '{}')""",
        """CREATE TABLE IF NOT EXISTS sop_oos_order_cache (
            store TEXT NOT NULL, order_number TEXT NOT NULL, record_json TEXT NOT NULL,
            checked_at TEXT NOT NULL, source_hash TEXT NOT NULL, PRIMARY KEY(store,order_number))""",
        """CREATE TABLE IF NOT EXISTS sop_oos_vendor_cohorts (
            vendor_key TEXT NOT NULL, start_date TEXT NOT NULL, end_date TEXT NOT NULL,
            channel_scope TEXT NOT NULL, ordered_units INTEGER, affected_units INTEGER,
            complete INTEGER NOT NULL DEFAULT 0, observed_at TEXT NOT NULL,
            PRIMARY KEY(vendor_key,start_date,end_date,channel_scope))""",
    )
    for statement in statements:
        conn.execute(statement)
    for source in SOURCE_META:
        message = "Not connected: awaiting first verified source read"
        if source == "victor":
            message = "Not connected: message-result adapter and provider message IDs are not configured"
        elif source == "selection":
            message = "Not connected: existing selection application and single-writer acknowledgement are not configured"
        elif source == "faire":
            message = "Not connected: authorized Faire order connector is not configured"
        conn.execute("INSERT OR IGNORE INTO sop_oos_sync_health(source,message) VALUES (?,?)", (source, message))


def event(conn, kind, record_id, action, body, user=None, event_key=None):
    user = user or {}
    conn.execute("""INSERT OR IGNORE INTO sop_oos_activity
        (id,record_kind,record_id,kind,body,actor_id,actor_name,created_at,event_key) VALUES (?,?,?,?,?,?,?,?,?)""",
        (str(uuid.uuid4()), kind, record_id, action, body, user.get("id"),
         user.get("name") or user.get("username") or "Source sync", now_iso(), event_key))


def save_health(conn, source, status, message, *, count=None, cursor=None, metadata=None, failed=False):
    stamp = now_iso()
    successful = status == "connected"
    failed = failed or status in {"error", "failed"}
    conn.execute("""INSERT INTO sop_oos_sync_health
        (source,status,message,last_attempt_at,last_success_at,failure_count,record_count,cursor,metadata_json)
        VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(source) DO UPDATE SET
        status=excluded.status,message=excluded.message,last_attempt_at=excluded.last_attempt_at,
        last_success_at=CASE WHEN ? THEN excluded.last_success_at ELSE sop_oos_sync_health.last_success_at END,
        failure_count=CASE WHEN ? THEN 0 WHEN ? THEN sop_oos_sync_health.failure_count+1 ELSE sop_oos_sync_health.failure_count END,
        record_count=COALESCE(excluded.record_count,sop_oos_sync_health.record_count),cursor=excluded.cursor,
        metadata_json=excluded.metadata_json""",
        (source, status, message, stamp, stamp if successful else None, int(failed),
         count, cursor, encode(metadata or {}), successful, successful, failed))


def health(conn) -> list[dict]:
    now = datetime.now(timezone.utc)
    result = []
    for row in conn.execute("SELECT * FROM sop_oos_sync_health ORDER BY source"):
        item = dict(row)
        title, used_in = SOURCE_META.get(item["source"], (item["source"], ["Order evidence"]))
        item.update(title=title, used_in=used_in)
        stamp = timestamp(item["last_success_at"])
        if item["status"] == "connected" and (not stamp or (now - stamp).total_seconds() > item["stale_after_seconds"]):
            item["status"] = "stale"
            item["message"] = "Last successful check is older than the configured freshness window"
        item.pop("metadata_json", None)
        result.append(item)
    return result


def _merge_source_documents(canonical, incoming, old):
    """Keep explicit mirrors as separate documents under one originating case."""
    documents = dict(old.get("source_documents") or {old["canonical_key"]: old}) if old else {}
    documents[incoming["canonical_key"]] = incoming
    primary = documents.get(canonical) or documents[sorted(documents)[0]]
    merged = dict(primary)
    for field in ("lines", "source_claims", "contacts", "choices", "resolutions", "offers", "blockers", "flags", "source_links", "ticket_ids"):
        values = {}
        for key in [primary["canonical_key"], *sorted(k for k in documents if k != primary["canonical_key"])]:
            for value in documents[key].get(field, []):
                identity = value.get("id") if field == "lines" else stable_id(value)
                values.setdefault(identity, value)
        merged[field] = list(values.values())
    merged["canonical_key"] = canonical
    merged["source_documents"] = documents
    merged["source_status_claim"] = any(doc.get("source_status_claim") for doc in documents.values())
    return merged


def upsert_source_case(conn, record: dict, *, existing_cases=None, existing_locators=None) -> str:
    # An explicit native-origin cross-reference may unify a Shopify mirror with
    # Faire; matching order numbers alone is never sufficient evidence.
    canonical = record.get("origin_order_key") if record.get("mirror_evidence_reference") else None
    canonical = canonical or record["canonical_key"]
    case_id = stable_id("oos", canonical)
    source_record = dict(record)
    locators = source_record.pop("locators", [])
    existing = (existing_cases.get(case_id) if existing_cases is not None else
                conn.execute("SELECT source_hash,record_json FROM sop_oos_cases WHERE id=?", (case_id,)).fetchone())
    old = json.loads(existing["record_json"]) if existing else {}
    if record["canonical_key"] != canonical or old.get("source_documents"):
        source_record = _merge_source_documents(canonical, source_record, old)
    source_record["canonical_key"] = canonical
    source_hash = stable_id(source_record)
    stamp = now_iso()
    if existing and existing["source_hash"] != source_hash and (old.get("store"), old.get("order_number")) == (source_record.get("store"), source_record.get("order_number")):
        # Source imports never discard verified order enrichment while its source is unchanged.
        for key in ("order_evidence", "customer_name", "customer_key", "order_url", "native_faire_order"):
            if key not in source_record and old.get(key):
                source_record[key] = old[key]
    if not existing or existing["source_hash"] != source_hash:
        conn.execute("""INSERT INTO sop_oos_cases
        (id,canonical_key,channel,business,store,order_number,record_json,source_hash,source_updated_at,owner_name,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(canonical_key) DO UPDATE SET
        record_json=CASE WHEN sop_oos_cases.source_hash!=excluded.source_hash THEN excluded.record_json ELSE sop_oos_cases.record_json END,
        source_updated_at=excluded.source_updated_at,
        channel=excluded.channel,business=excluded.business,store=excluded.store,order_number=excluded.order_number,
        owner_name=CASE WHEN sop_oos_cases.assignment_override=0 THEN excluded.owner_name ELSE sop_oos_cases.owner_name END,
        version=sop_oos_cases.version+CASE WHEN sop_oos_cases.source_hash!=excluded.source_hash THEN 1 ELSE 0 END,
        source_hash=excluded.source_hash,updated_at=CASE WHEN sop_oos_cases.source_hash!=excluded.source_hash THEN excluded.updated_at ELSE sop_oos_cases.updated_at END""",
            (case_id, canonical, source_record["channel"], source_record["business"], source_record.get("store"), source_record["order_number"],
             encode(source_record), source_hash, source_record.get("source_updated_at"), source_record.get("source_owner"), stamp, stamp))
    for locator in locators:
        old_locator = existing_locators.get((locator["source"], locator["source_key"])) if existing_locators is not None else None
        fingerprint = stable_id(locator.get("raw", []))
        if old_locator and old_locator["fingerprint"] == fingerprint and old_locator["row_number"] == locator["row_number"]:
            continue
        conn.execute("""INSERT INTO sop_oos_source_rows(source,source_key,case_id,row_number,payload_json,fingerprint,last_seen_at)
            VALUES (?,?,?,?,?,?,?) ON CONFLICT(source,source_key) DO UPDATE SET
            case_id=excluded.case_id,row_number=excluded.row_number,payload_json=excluded.payload_json,
            fingerprint=excluded.fingerprint,last_seen_at=excluded.last_seen_at""",
            (locator["source"], locator["source_key"], case_id, locator["row_number"],
             encode(locator), fingerprint, stamp))
    if not existing or existing["source_hash"] != source_hash:
        event(conn, "cases", case_id, "source_import", "Source shortage records imported; source claims require verification",
              event_key="import:" + source_hash)
    if existing_cases is not None:
        existing_cases[case_id] = {"source_hash": source_hash, "record_json": encode(source_record)}
    return case_id


def upsert_source_batch(conn, records):
    """Two snapshot reads per batch; unchanged cases/locators issue no writes."""
    keys = [stable_id("oos", (record.get("origin_order_key") if record.get("mirror_evidence_reference") else None) or record["canonical_key"]) for record in records]
    if not keys:
        return []
    placeholders = ",".join("?" for _ in keys)
    existing = {row["id"]: row for row in conn.execute(f"SELECT id,source_hash,record_json FROM sop_oos_cases WHERE id IN ({placeholders})", keys)}
    locators = {(row["source"], row["source_key"]): row for row in conn.execute(
        f"SELECT source,source_key,row_number,fingerprint FROM sop_oos_source_rows WHERE case_id IN ({placeholders})", keys)}
    result = []
    for record in records:
        result.append(upsert_source_case(conn, record, existing_cases=existing, existing_locators=locators))
    return result


INVESTIGATION_FIELDS = "id,vendor_key,vendor_name,issue_scope,reason,status,owner_id,owner_name,next_action,due_at,created_at,updated_at"


def _investigation_summaries(conn):
    fields = ",".join("i." + field for field in INVESTIGATION_FIELDS.split(","))
    return [dict(row) for row in conn.execute(f"""SELECT {fields},COUNT(l.case_id) AS linked_case_count
        FROM sop_oos_investigations i LEFT JOIN sop_oos_case_investigations l ON l.investigation_id=i.id
        GROUP BY i.id ORDER BY i.updated_at DESC,i.id""")]


def list_investigations(conn, *, vendor_key="", history="all", page=1, page_size=25):
    conditions, params = [], []
    if vendor_key:
        conditions.append("i.vendor_key=?")
        params.append(vendor_key)
    if history != "all":
        conditions.append("i.status='closed'" if history == "closed" else "i.status!='closed'")
    where = " WHERE " + " AND ".join(conditions) if conditions else ""
    total = conn.execute("SELECT COUNT(*) FROM sop_oos_investigations i" + where, params).fetchone()[0]
    fields = ",".join("i." + field for field in INVESTIGATION_FIELDS.split(","))
    records = [dict(row) for row in conn.execute(f"""SELECT {fields},COUNT(l.case_id) AS linked_case_count
        FROM sop_oos_investigations i LEFT JOIN sop_oos_case_investigations l ON l.investigation_id=i.id
        {where} GROUP BY i.id ORDER BY i.updated_at DESC,i.id LIMIT ? OFFSET ?""", [*params, page_size, (page - 1) * page_size])]
    return {"investigations": records, "total": total, "page": page, "page_size": page_size}


def _resolution_checks(record, derived):
    """Case-wide proof projection; unavailable source bindings stay unverified."""
    lines = record.get("lines", [])
    quantities_known = bool(lines) and all(type(line.get("affected_quantity")) is int
        and line["affected_quantity"] > 0 and line.get("identity_verified") for line in lines)
    latest = max(record.get("choices", []), key=lambda item: (item.get("revision") or 0, item.get("submitted_at") or ""), default=None)
    offer = record.get("offer_version")
    submitted = timestamp((latest or {}).get("submitted_at"))
    choice_conflict = bool(latest and (latest.get("conflict") or latest.get("availability") == "unavailable"
        or latest.get("writeback_status") == "failed" or (offer and str(latest.get("offer_version")) != str(offer))))
    # Existing choice evidence carries one quantity, not per-line allocations.
    # It can prove the entire case only when exactly one original line is mapped.
    choice_verified = bool(quantities_known and len(lines) == 1 and latest and latest.get("explicit") is True
        and latest.get("source_reference") and offer and str(latest.get("offer_version")) == str(offer)
        and submitted and submitted <= datetime.now(timezone.utc) and not choice_conflict
        and type(latest.get("quantity")) is int and latest["quantity"] == lines[0]["affected_quantity"])
    line_by_id = {line["id"]: line for line in lines}
    totals, refund_totals = defaultdict(int), defaultdict(int)
    seen = set()
    for action in record.get("resolutions", []):
        identity = (action.get("source_reference"), action.get("line_id"), action.get("kind"))
        line = line_by_id.get(action.get("line_id"))
        if line is None or identity in seen or type(action.get("quantity")) is not int or action["quantity"] <= 0:
            continue
        if resolution_verified(action, line):
            seen.add(identity)
            totals[line["id"]] += action["quantity"]
            if action["kind"] == "refund":
                refund_totals[line["id"]] += action["quantity"]
    complete = quantities_known and all(totals[line["id"]] == line["affected_quantity"] for line in lines)
    fresh = not record.get("verification_stale") and not derived["blockers"]
    outcome_verified = bool(complete and fresh)
    refund_only = outcome_verified and all(refund_totals[line["id"]] == line["affected_quantity"] for line in lines)
    # Existing outcome receipts do not bind replacement approval to a choice
    # revision. Full outcome proof alone must not claim the latest selection fits.
    replacements = [action for action in record.get("resolutions", []) if action.get("kind") == "replacement"]
    replacement_choice_bound = choice_verified and bool(replacements) and all(
        action.get("choice_revision") == latest.get("revision") and str(action.get("offer_version")) == str(offer)
        for action in replacements)
    checks = [
        {"key": "choice_quantity", "title": "Customer choice and quantity", "status": "needs_review" if choice_conflict else "verified" if choice_verified else "not_verified",
         "detail": "Current offer, explicit choice and every affected unit match." if choice_verified else
            "Resolve the conflicting or outdated customer choice." if choice_conflict else
            "Current offer and explicit choice must identify all confirmed unavailable units; multi-line choices need per-line allocation proof."},
        {"key": "stock", "title": "Replacement stock", "status": "not_required" if refund_only else "verified" if outcome_verified and replacement_choice_bound else "not_verified",
         "detail": "All unavailable units have verified refunds; replacement stock is not required." if refund_only else
            "Stock checks cover the current replacement choice and every affected unit." if outcome_verified and replacement_choice_bound else
            "Verify replacement availability against the current choice and all affected units; no inventory readback is implied."},
        {"key": "order_outcome", "title": "Order and financial outcome", "status": "verified" if outcome_verified else "needs_review" if derived["blockers"] else "not_verified",
         "detail": "Every unavailable unit reconciles to verified original-line refund or replacement evidence." if outcome_verified else
            "Reconcile every original line, quantity and applicable refund amount/currency or replacement amendment; source labels alone do not verify outcomes."},
        {"key": "fulfillment", "title": "Replacement fulfillment", "status": "not_required" if refund_only else "verified" if outcome_verified and replacement_choice_bound else "not_verified",
         "detail": "All unavailable units have verified refunds; replacement fulfillment is not required." if refund_only else
            "Fulfillment evidence covers the current replacement choice and every affected unit." if outcome_verified and replacement_choice_bound else
            "Verify fulfillment for the current replacement choice and every affected unit; a single shipment or checked action is insufficient."},
    ]
    status = "needs_review" if any(item["status"] == "needs_review" for item in checks) else "verified" if all(item["status"] in {"verified", "not_required"} for item in checks) else "not_verified"
    return {"resolution_checks": checks, "resolution_summary": {"status": status,
        "detail": "All required resolution checks have supporting evidence." if status == "verified" else "Review the remaining resolution checks; unavailable proof is not treated as complete."}}


def _batch_context(conn, case_ids=None):
    params = list(case_ids) if case_ids is not None else []
    def where(column):
        return " WHERE " + column + " IN (" + ",".join("?" for _ in params) + ")" if case_ids is not None else ""
    evidence: dict[str, dict[str, list]] = defaultdict(lambda: defaultdict(list))
    for row in conn.execute("SELECT case_id,kind,payload_json FROM sop_oos_evidence" + where("case_id") + " ORDER BY created_at,source_id", params):
        evidence[row["case_id"]][row["kind"]].append(json.loads(row["payload_json"]))
    links: dict[str, list] = defaultdict(list)
    for row in conn.execute("SELECT case_id,payload_json FROM sop_oos_source_rows" + where("case_id"), params):
        locator = json.loads(row["payload_json"])
        if safe_url(locator.get("url")):
            links[row["case_id"]].append({"label": locator.get("label", "Source sheet row"), "url": locator["url"]})
    investigations: dict[str, list] = defaultdict(list)
    summaries = {item["id"]: item for item in _investigation_summaries(conn)}
    for row in conn.execute("""SELECT l.case_id,i.id FROM sop_oos_case_investigations l
        JOIN sop_oos_investigations i ON i.id=l.investigation_id""" + where("l.case_id") + " ORDER BY i.updated_at DESC,i.id", params):
        investigations[row["case_id"]].append(summaries[row["id"]])
    tasks: dict[str, list] = defaultdict(list)
    for row in conn.execute("SELECT * FROM sop_oos_tasks" + (where("record_id") + " AND " if case_ids is not None else " WHERE ") + "record_kind='cases' AND status='open'", params):
        tasks[row["record_id"]].append(dict(row))
    return evidence, links, investigations, tasks


def _project(row, context, now=None):
    evidence, links, investigations, tasks = context
    data = json.loads(row["record_json"])
    merged = dict(data)
    for key in ("contacts", "choices", "resolutions"):
        merged[key] = [*data.get(key, []), *evidence.get(row["id"], {}).get(key, [])]
    lines = [dict(line) for line in data.get("lines", [])]
    order = data.get("order_evidence") or {}
    source_lines = [] if order.get("incomplete_lines") else order.get("line_items", [])
    for line in lines:
        matching = [item for item in source_lines if str(item.get("sku", "")).strip().casefold() == line["sku"].casefold()]
        if "line_items" in order:
            line["identity_verified"] = False
            for key in ("unit_net", "currency", "vendor_key", "vendor_name", "style", "color", "size", "ordered_quantity", "source_line_id"):
                line[key] = None
        if len(matching) == 1:
            found = matching[0]
            for key in ("unit_net", "currency", "vendor_key", "vendor_name", "style", "color", "size", "ordered_quantity"):
                if found.get(key) is not None:
                    line[key] = found[key]
            line["source_line_id"] = found.get("id")
            line["identity_verified"] = bool(found.get("id"))
        line["origin_order_id"] = order.get("id")
    quantity_mapping_changed = {}
    for confirmation in evidence.get(row["id"], {}).get("line_confirmation", []):
        for line in lines:
            if line["id"] != confirmation.get("line_id"):
                continue
            bound = confirmation.get("origin_order_id") == order.get("id") and confirmation.get("origin_line_id") == (line.get("source_line_id") or line["id"])
            legacy = "origin_order_id" not in confirmation and "line_items" not in order
            if bound or legacy:
                line["affected_quantity"] = confirmation["quantity"]
                quantity_mapping_changed[line["id"]] = False
            else:
                line["affected_quantity"] = None
                quantity_mapping_changed[line["id"]] = True
    merged["lines"] = lines
    resolved = resolved_quantities(merged)
    for line in lines:
        line["resolved_quantity"] = resolved.get(line["id"], 0)
    blockers = list(data.get("blockers", []))
    if any(quantity_mapping_changed.values()):
        blockers.append("Original order line changed or quantity proof is unbound; reconfirm unavailable units")
    if not data.get("store") and data["channel"] in {"Unmapped", "TDO UK"}:
        blockers.append("Map the originating channel and order")
    if not order.get("id"):
        blockers.append("Verify the originating order and unavailable line mapping")
    if any(not line.get("identity_verified") for line in lines):
        blockers.append("Verify each original unavailable line against the originating order")
    if order.get("incomplete_lines"):
        blockers.append("Order line pagination is incomplete; finish mapping before verifying quantities")
    checked = timestamp(order.get("checked_at"))
    if checked and not 0 <= (datetime.now(timezone.utc) - checked).total_seconds() <= ORDER_EVIDENCE_MAX_AGE_SECONDS:
        merged["verification_stale"] = True
        blockers.append("Originating order evidence is stale or future-dated; refresh verification")
    if any(line.get("affected_quantity") is None for line in lines):
        blockers.append("Confirm unavailable quantities; sheet quantities are not verified shortage units")
    verified_quantities = resolved_quantities(merged)
    all_units_verified = bool(lines) and all(line.get("affected_quantity") is not None and line["affected_quantity"] > 0
        and verified_quantities.get(line["id"], 0) == line["affected_quantity"] for line in lines)
    if data.get("source_status_claim") and not all_units_verified:
        blockers.append("Verify the recorded completion claim against the originating order")
    merged.update(blockers=blockers, due_at=row["due_at"], next_action=row["next_action"])
    if not row["due_at"] and tasks.get(row["id"]):
        dates = sorted(task["due_at"] for task in tasks[row["id"]] if task.get("due_at"))
        if dates:
            merged["due_at"] = dates[0]
    derived = classify(merged, now)
    open_investigations = [item for item in investigations.get(row["id"], []) if item["status"] != "closed"]
    source_links = list(links.get(row["id"], []))
    for link in data.get("source_links", []):
        if safe_url(link.get("url")):
            source_links.append(link)
    if safe_url(data.get("order_url")):
        source_links.append({"label": "Originating order", "url": data["order_url"]})
    return {"id": row["id"], "version": row["version"], "order_number": row["order_number"],
            "channel": row["channel"], "business": row["business"], "store": row["store"],
            "customer_name": data.get("customer_name"), "customer_key": data.get("customer_key"),
            "owner_id": row["owner_id"], "owner_name": row["owner_name"], "due_at": merged.get("due_at"),
            "lines": lines, "source_updated_at": row["source_updated_at"], "source_links": source_links,
            "investigation_id": open_investigations[0]["id"] if open_investigations else None,
            "investigations": investigations.get(row["id"], []), **_resolution_checks(merged, derived),
            "open_task_count": len(tasks.get(row["id"], [])), "created_at": row["created_at"],
            "order_date": data.get("order_date"), **money(lines), **derived,
            "contacts": merged["contacts"], "choices": merged["choices"], "resolutions": merged["resolutions"],
            "source_claims": data.get("source_claims", []), "offers": data.get("offers", []),
            "order_evidence": order}


def list_cases(conn, *, q="", channel="", view="all", history="open", page=1, page_size=25,
               user_id=None, start=None, end=None, include_rollups=True):
    context = _batch_context(conn)
    cases = [_project(row, context) for row in conn.execute("SELECT * FROM sop_oos_cases")]
    channels = sorted({case["channel"] for case in cases})
    filtered = []
    for case in cases:
        if channel and channel not in {"All channels", "all"}:
            if channel.lower() in {"retail", "wholesale"}:
                if case["business"] != channel.lower():
                    continue
            elif case["channel"] != channel:
                continue
        if q and q.casefold() not in encode([case["order_number"], case["customer_name"], case["lines"]]).casefold():
            continue
        if history == "open" and case["stage"] == "completed":
            continue
        if history == "completed" and case["stage"] != "completed":
            continue
        # Reporting dates never hide open work.
        if case["stage"] == "completed" and ((start and (case["order_date"] or "") < start) or (end and (case["order_date"] or "") > end)):
            continue
        if view == "mine" and case["owner_id"] != user_id:
            continue
        if view == "attention" and case["stage"] != "attention":
            continue
        if view == "overdue" and not case["overdue"]:
            continue
        if view == "choices" and not case["choice_awaiting_action"]:
            continue
        if view == "failures" and "automation_failure" not in case["flags"]:
            continue
        filtered.append(case)
    filtered.sort(key=lambda c: ("failed_first_contact" not in c["flags"], not c["overdue"],
                               bool(c["owner_id"] or c["owner_name"]), c["due_at"] or "9999", c["order_number"]))
    vendors = vendor_patterns(conn, cases=cases, start=start, end=end) if include_rollups else {}
    return {"cases": filtered[(page - 1) * page_size:page * page_size], "total": len(filtered),
            "page": page, "page_size": page_size, "summary": summary(filtered) if include_rollups else {}, "channels": channels,
            "health": health(conn) if include_rollups else [], **vendors}


def _record(conn, kind, record_id):
    if kind not in {"cases", "investigations"}:
        raise HTTPException(404, "Work record not found")
    table = "sop_oos_cases" if kind == "cases" else "sop_oos_investigations"
    row = conn.execute(f"SELECT * FROM {table} WHERE id=?", (record_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Work record not found")
    return row


def _work(conn, kind, record_id):
    return {key: [dict(row) for row in conn.execute(
        f"SELECT * FROM sop_oos_{key} WHERE record_kind=? AND record_id=? ORDER BY created_at DESC", (kind, record_id))]
        for key in ("notes", "tasks", "activity")}


def get_case(conn, case_id):
    row = _record(conn, "cases", case_id)
    case = _project(row, _batch_context(conn, [case_id]))
    case.update(_work(conn, "cases", case_id))
    case["investigation"] = get_investigation(conn, case["investigation_id"], projected_cases={case_id: dict(case)}) if case["investigation_id"] else None
    return case


def assignees():
    with get_user_db() as conn:
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(users)")}
        name = "name" if "name" in columns else "username"
        rows = conn.execute(f"SELECT id,{name} AS name FROM users ORDER BY {name}").fetchall()
    return {"users": [dict(row) for row in rows]}


def owner_name(owner_id):
    if owner_id is None:
        return None
    users = assignees()["users"]
    for user in users:
        if user["id"] == owner_id:
            return user["name"]
    raise HTTPException(422, "Choose an existing staff member")


def update_work(conn, kind, record_id, payload: dict, user):
    row = _record(conn, kind, record_id)
    if payload["version"] != row["version"]:
        raise HTTPException(409, "This record changed. Refresh before saving.")
    changes = {key: value for key, value in payload.items() if key != "version"}
    if "owner_id" in changes:
        changes["owner_name"] = owner_name(changes["owner_id"])
        if kind == "cases":
            changes["assignment_override"] = 1
    if kind == "investigations":
        if "evidence_url" in changes and changes["evidence_url"] and not safe_url(changes["evidence_url"]):
            raise HTTPException(422, "Evidence links must use HTTPS")
        if "checklist" in changes:
            checks = changes.pop("checklist")
            if any(key not in CHECKLIST for key in checks):
                raise HTTPException(422, "Choose an existing inventory checklist item")
            changes["checklist_json"] = encode(checks)
        if changes.get("status", row["status"]) == "closed":
            complete = {**dict(row), **changes}
            checks = json.loads(complete["checklist_json"])
            if not all((complete.get("cause"), complete.get("correction"), complete.get("evidence_url"), complete.get("verified_at"))) or not all(checks.get(key) for key in CHECKLIST):
                raise HTTPException(409, "Record the cause, correction, completed checklist and fresh read-back evidence before closing")
            stamp = timestamp(complete["verified_at"])
            if not stamp or (datetime.now(timezone.utc) - stamp).total_seconds() > 86400 or stamp > datetime.now(timezone.utc):
                raise HTTPException(409, "Read-back evidence must be from the last 24 hours")
        elif row["status"] == "closed" and conn.execute("SELECT 1 FROM sop_oos_investigations WHERE vendor_key=? AND issue_scope=? AND status!='closed' AND id!=?",
                (row["vendor_key"], row["issue_scope"], record_id)).fetchone():
            raise HTTPException(409, "This scope already has an active investigation")
    if not changes:
        raise HTTPException(422, "Supply a work change")
    table = "sop_oos_cases" if kind == "cases" else "sop_oos_investigations"
    changes["updated_at"] = now_iso()
    saved = conn.execute(f"UPDATE {table} SET " + ",".join(f"{key}=?" for key in changes) + ",version=version+1 WHERE id=? AND version=?",
                 (*changes.values(), record_id, payload["version"]))
    if saved.rowcount != 1:
        raise HTTPException(409, "This record changed. Refresh before saving.")
    event(conn, kind, record_id, "work_updated", "Updated " + ", ".join(key for key in changes if key not in {"updated_at", "assignment_override"}), user)
    return get_case(conn, record_id) if kind == "cases" else get_investigation(conn, record_id)


def add_note(conn, kind, record_id, body, request_id, user):
    _record(conn, kind, record_id)
    existing = conn.execute("SELECT * FROM sop_oos_notes WHERE record_kind=? AND record_id=? AND request_id=?", (kind, record_id, request_id)).fetchone()
    if existing:
        if existing["body"] != body.strip():
            raise HTTPException(409, "This request identifier was already used for different content")
        return dict(existing)
    note = {"id": str(uuid.uuid4()), "record_kind": kind, "record_id": record_id, "body": body.strip(),
            "author_id": user["id"], "author_name": user.get("name") or user.get("username") or "Staff", "created_at": now_iso(), "request_id": request_id}
    conn.execute("INSERT INTO sop_oos_notes(" + ",".join(note) + ") VALUES (" + ",".join("?" for _ in note) + ")", tuple(note.values()))
    event(conn, kind, record_id, "note_added", "Internal note added", user, "note:" + request_id)
    return note


def add_task(conn, kind, record_id, payload, user):
    _record(conn, kind, record_id)
    existing = conn.execute("SELECT * FROM sop_oos_tasks WHERE record_kind=? AND record_id=? AND request_id=?", (kind, record_id, payload["request_id"])).fetchone()
    if existing:
        if any(existing[key] != payload.get(key) for key in ("title", "owner_id", "due_at")):
            raise HTTPException(409, "This request identifier was already used for a different task")
        return dict(existing)
    task = {"id": str(uuid.uuid4()), "record_kind": kind, "record_id": record_id,
            "title": payload["title"].strip(), "owner_id": payload.get("owner_id"), "owner_name": owner_name(payload.get("owner_id")),
            "due_at": payload.get("due_at"), "status": "open", "created_at": now_iso(), "created_by": user["id"], "request_id": payload["request_id"]}
    conn.execute("INSERT INTO sop_oos_tasks(" + ",".join(task) + ") VALUES (" + ",".join("?" for _ in task) + ")", tuple(task.values()))
    event(conn, kind, record_id, "task_added", "Task created: " + task["title"], user, "task:" + payload["request_id"])
    return task


def complete_task(conn, kind, record_id, task_id, completed, user):
    _record(conn, kind, record_id)
    task = conn.execute("SELECT * FROM sop_oos_tasks WHERE id=? AND record_kind=? AND record_id=?", (task_id, kind, record_id)).fetchone()
    if not task:
        raise HTTPException(404, "Task not found")
    status = "completed" if completed else "open"
    if task["status"] != status:
        conn.execute("UPDATE sop_oos_tasks SET status=?,completed_at=?,completed_by=? WHERE id=?",
                     (status, now_iso() if completed else None, user["id"] if completed else None, task_id))
        event(conn, kind, record_id, "task_updated", "Task " + status + ": " + task["title"], user)
    return dict(conn.execute("SELECT * FROM sop_oos_tasks WHERE id=?", (task_id,)).fetchone())


def create_investigation(conn, payload, user):
    scope = f"investigation:{user['id']}"
    request_hash = stable_id({**payload, "case_ids": sorted(set(payload["case_ids"]))})
    receipt = conn.execute("SELECT * FROM sop_oos_request_receipts WHERE scope=? AND request_id=?", (scope, payload["request_id"])).fetchone()
    if receipt:
        if receipt["payload_hash"] != request_hash:
            raise HTTPException(409, "This request identifier was already used for different investigation content")
        return get_investigation(conn, receipt["record_id"])
    cases = [_record(conn, "cases", case_id) for case_id in payload["case_ids"]]
    row = conn.execute("SELECT id FROM sop_oos_investigations WHERE vendor_key=? AND issue_scope=? AND status!='closed'",
                       (payload["vendor_key"], payload["issue_scope"])).fetchone()
    investigation_id = row["id"] if row else str(uuid.uuid4())
    if not row:
        stamp = now_iso()
        conn.execute("""INSERT INTO sop_oos_investigations(id,vendor_key,vendor_name,issue_scope,reason,created_at,updated_at)
            VALUES (?,?,?,?,?,?,?)""", (investigation_id, payload["vendor_key"], payload.get("vendor_name") or payload["vendor_key"],
            payload["issue_scope"], payload["reason"], stamp, stamp))
        event(conn, "investigations", investigation_id, "created", "Scoped vendor investigation created", user, "created")
    for case in cases:
        conn.execute("INSERT OR IGNORE INTO sop_oos_case_investigations(case_id,investigation_id) VALUES (?,?)", (case["id"], investigation_id))
        event(conn, "cases", case["id"], "investigation_linked", "Linked vendor inventory investigation", user, "investigation:" + investigation_id)
    conn.execute("INSERT INTO sop_oos_request_receipts VALUES (?,?,?,?,?)", (scope, payload["request_id"], request_hash, investigation_id, now_iso()))
    return get_investigation(conn, investigation_id)


def get_investigation(conn, investigation_id, *, start=None, end=None, projected_cases=None):
    result = dict(_record(conn, "investigations", investigation_id))
    checks = json.loads(result.pop("checklist_json"))
    result["checklist"] = [{"title": key, "status": "Verified" if checks.get(key) else "Pending"} for key in CHECKLIST]
    result["checklist_items"] = list(CHECKLIST)
    # Match both source lines and enriched order lines before Python projection.
    # Explicit links stay visible even when vendor mapping is unavailable.
    rows = list(conn.execute("""SELECT c.* FROM sop_oos_cases c WHERE
        EXISTS (SELECT 1 FROM json_each(c.record_json,'$.lines') line WHERE json_extract(line.value,'$.vendor_key')=?) OR
        EXISTS (SELECT 1 FROM json_each(c.record_json,'$.order_evidence.line_items') line WHERE json_extract(line.value,'$.vendor_key')=?) OR
        EXISTS (SELECT 1 FROM sop_oos_case_investigations l WHERE l.case_id=c.id AND l.investigation_id=?)""",
        (result["vendor_key"], result["vendor_key"], investigation_id)))
    projected_cases = projected_cases or {}
    pending_ids = [row["id"] for row in rows if row["id"] not in projected_cases]
    context = _batch_context(conn, pending_ids) if pending_ids else None
    cases = [projected_cases[row["id"]] if row["id"] in projected_cases else _project(row, context) for row in rows]
    result["related_cases"] = [case for case in cases if any(item["id"] == investigation_id for item in case["investigations"])]
    result["cases"] = result["related_cases"]
    patterns = vendor_patterns(conn, cases=cases, start=start, end=end)
    result["vendor_pattern"] = next((vendor for vendor in patterns["vendors"] if vendor["vendor_key"] == result["vendor_key"]), None)
    result["cohort"] = patterns["cohort"]
    result["inventory_readback"] = {"status": "not_connected", "last_verified_at": None,
        "detail": "Vendor inventory file receipt, application and scoped readback are not connected to this workspace. Investigation checklist entries are staff-recorded evidence, not automated inventory verification."}
    result.update(_work(conn, "investigations", investigation_id))
    return result


def vendor_patterns(conn, *, cases=None, start=None, end=None):
    business_today = datetime.now(timezone.utc).astimezone(ZoneInfo("America/Los_Angeles")).date()
    end_date = date.fromisoformat(end) if end else business_today - timedelta(days=1)
    start_date = date.fromisoformat(start) if start else end_date - timedelta(days=6)
    if start_date > end_date:
        raise HTTPException(422, "Start date must not follow end date")
    previous_end = start_date - timedelta(days=1)
    previous_start = previous_end - (end_date - start_date)
    if cases is None:
        context = _batch_context(conn)
        cases = [_project(row, context) for row in conn.execute("SELECT * FROM sop_oos_cases")]
    groups = defaultdict(list)
    for case in cases:
        for line in case["lines"]:
            if line.get("vendor_key"):
                groups[line["vendor_key"]].append((case, line))
    investigation_map = defaultdict(list)
    for item in _investigation_summaries(conn):
        investigation_map[item["vendor_key"]].append(item)
    def investigation_context(key):
        records = investigation_map.get(key, [])
        opened = [item for item in records if item["status"] != "closed"]
        selected = opened[0] if opened else {}
        return {"investigations": records, "open_investigation_count": len(opened),
                "closed_investigation_count": len(records) - len(opened),
                "investigation_id": selected.get("id"), "investigation_status": selected.get("status"),
                "owner_name": selected.get("owner_name")}
    cohorts = {row["vendor_key"]: dict(row) for row in conn.execute("SELECT * FROM sop_oos_vendor_cohorts WHERE start_date=? AND end_date=? AND channel_scope='all'",
                                                                (start_date.isoformat(), end_date.isoformat()))}
    previous_cohorts = {row["vendor_key"]: dict(row) for row in conn.execute("SELECT * FROM sop_oos_vendor_cohorts WHERE start_date=? AND end_date=? AND channel_scope='all'",
                                                                (previous_start.isoformat(), previous_end.isoformat()))}
    def denominator_for(cohort):
        fresh = timestamp(cohort.get("observed_at"))
        units = cohort.get("ordered_units")
        return units if cohort.get("complete") and type(units) is int and units >= 0 and fresh and timedelta(0) <= datetime.now(timezone.utc) - fresh < timedelta(hours=6) else None
    vendors = []
    for key, records in sorted(groups.items()):
        scoped = [(case, line) for case, line in records if case.get("order_date") and start_date.isoformat() <= case["order_date"] <= end_date.isoformat()]
        lines = list({(case["id"], line["id"]): line for case, line in scoped}.values())
        affected = sum(line["affected_quantity"] for line in lines) if lines and all(line.get("affected_quantity") is not None for line in lines) else None
        cohort = cohorts.get(key, {})
        denominator = denominator_for(cohort)
        previous_lines = list({(case["id"], line["id"]): line for case, line in records if case.get("order_date") and previous_start.isoformat() <= case["order_date"] <= previous_end.isoformat()}.values())
        previous_affected = sum(line["affected_quantity"] for line in previous_lines) if previous_lines and all(line.get("affected_quantity") is not None for line in previous_lines) else None
        previous_ordered = denominator_for(previous_cohorts.get(key, {}))
        known_orders = {case["id"] for case, line in scoped if line.get("affected_quantity") is not None and line["affected_quantity"] > 0}
        unknown_orders = {case["id"] for case, line in scoped if line.get("affected_quantity") is None}
        repeated = defaultdict(list)
        for case, line in scoped:
            repeated[line["sku"]].append((case["id"], line))
        sku_counts = [{"sku": sku, "orders": len({case_id for case_id, _ in values}),
                       "affected_units": sum(line["affected_quantity"] for _, line in values) if all(line.get("affected_quantity") is not None for _, line in values) else None}
                      for sku, values in sorted(repeated.items())]
        rates = vendor_rate(affected, denominator, previous_affected, previous_ordered)
        coverage = "Complete all-channel denominator not connected"
        if denominator is not None:
            coverage = "Ordered-unit coverage verified; unavailable-unit numerator requires verification" if affected is None else "Cohort quantity mismatch requires verification" if affected > denominator else "Verified all-channel cohort"
        vendors.append({"vendor_key": key, "vendor_name": records[0][1].get("vendor_name") or key,
                        "affected_units": affected, "ordered_units": denominator, **rates,
                        "previous_affected_units": previous_affected, "previous_ordered_units": previous_ordered,
                        "affected_orders": None if unknown_orders else len(known_orders),
                        "known_affected_orders": len(known_orders), "unconfirmed_orders": len(unknown_orders), **money(lines, cohort=True),
                        "repeat_skus": [item["sku"] for item in sku_counts if item["orders"] > 1], "sku_counts": sku_counts,
                        "last_inventory_run": None, "file_received_at": None, "applied_at": None, "verified_at": None,
                        **investigation_context(key), "coverage": coverage,
                        "low_volume": None})
    # Explicitly created investigations remain accessible even before vendor mapping is complete.
    for key, investigations in investigation_map.items():
        if key not in groups:
            vendors.append({"vendor_key": key, "vendor_name": investigations[0]["vendor_name"], "affected_units": None, "ordered_units": None,
                            **vendor_rate(None, None), "affected_orders": None, "known_affected_orders": 0, "unconfirmed_orders": None,
                            "previous_affected_units": None, "previous_ordered_units": None, **money([]), "repeat_skus": [], "sku_counts": [],
                            "last_inventory_run": None, "file_received_at": None, "applied_at": None, "verified_at": None,
                            **investigation_context(key),
                            "coverage": "Vendor and cohort mapping requires verification", "low_volume": None})
    return {"vendors": vendors, "cohort": {"start": start_date.isoformat(), "end": end_date.isoformat(),
            "previous_start": previous_start.isoformat(), "previous_end": previous_end.isoformat(),
            "label": f"{start_date.isoformat()} – {end_date.isoformat()} · all channels · includes resolved cases",
            "coverage": "Vendor rates require complete ordered-unit coverage; recent cohorts may mature"}}


def save_evidence(conn, case_id, kind, source_id, payload, user):
    _record(conn, "cases", case_id)
    old = conn.execute("SELECT payload_json FROM sop_oos_evidence WHERE case_id=? AND kind=? AND source_id=?", (case_id, kind, source_id)).fetchone()
    if old and old["payload_json"] != encode(payload):
        raise HTTPException(409, "Evidence is immutable; record a new revision")
    conn.execute("INSERT OR IGNORE INTO sop_oos_evidence(case_id,kind,source_id,payload_json,created_at) VALUES (?,?,?,?,?)",
                 (case_id, kind, source_id, encode(payload), now_iso()))
    if not old:
        conn.execute("UPDATE sop_oos_cases SET version=version+1,updated_at=? WHERE id=?", (now_iso(), case_id))
        event(conn, "cases", case_id, "evidence_added", "Recorded " + kind + " evidence", user, kind + ":" + source_id)
    return get_case(conn, case_id)
