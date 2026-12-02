"""Marketplace evidence, exact money and shared work. No external writes.

An observation is separate from a person's work. Downstream presence cannot
establish original-order coverage, and completion always needs fresh evidence.
"""
from __future__ import annotations

import hashlib
import json
import uuid
from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from audit import record_audit
from database import get_user_db

TIMEZONE = "America/Los_Angeles"
CHANNELS = ("Amazon", "Walmart", "eBay", "Etsy")
DOMAINS = ("shipping", "inventory", "health", "finance")
FRESH_SECONDS = 900
COST_KINDS = {"product_cost", "fee", "outbound_shipping", "packaging", "advertising", "other_cost"}
OPEN_STATUSES = ("open", "in_progress", "awaiting_verification")


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def timestamp(value):
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return parsed.astimezone(timezone.utc) if parsed.tzinfo else None
    except (ValueError, OverflowError):
        return None


def json_text(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def stable_id(*parts):
    return hashlib.sha256(json_text(parts).encode()).hexdigest()[:28]


def safe_url(value):
    if not isinstance(value, str):
        return None
    try:
        parsed = urlsplit(value)
        return value if parsed.scheme == "https" and parsed.hostname and not parsed.username and not parsed.password else None
    except ValueError:
        return None


def minor_units(value, exponent=2):
    """Missing/invalid money remains missing, including NaN and infinities."""
    if value is None or isinstance(value, bool):
        return None
    try:
        amount = Decimal(str(value))
        return int((amount * (10 ** exponent)).quantize(Decimal(1), rounding=ROUND_HALF_UP)) if amount.is_finite() else None
    except (ValueError, InvalidOperation, OverflowError):
        return None


def ensure_schema(conn):
    statements = (
        """CREATE TABLE IF NOT EXISTS marketplace_channels (
            id TEXT PRIMARY KEY,name TEXT NOT NULL,account_id TEXT NOT NULL DEFAULT '',
            region TEXT,currency TEXT,active INTEGER NOT NULL DEFAULT 1,route TEXT NOT NULL,
            policy_json TEXT NOT NULL DEFAULT '{}')""",
        """CREATE TABLE IF NOT EXISTS marketplace_orders (
            id TEXT PRIMARY KEY,channel TEXT NOT NULL,account_id TEXT NOT NULL,source_order_id TEXT NOT NULL,
            placed_at TEXT,updated_at TEXT NOT NULL,source_hash TEXT NOT NULL,record_json TEXT NOT NULL,
            UNIQUE(channel,account_id,source_order_id))""",
        "CREATE INDEX IF NOT EXISTS idx_marketplace_orders_scope ON marketplace_orders(channel,placed_at)",
        """CREATE TABLE IF NOT EXISTS marketplace_order_links (
            source TEXT NOT NULL,account_id TEXT NOT NULL,external_id TEXT NOT NULL,
            order_id TEXT NOT NULL REFERENCES marketplace_orders(id),PRIMARY KEY(source,account_id,external_id))""",
        """CREATE TABLE IF NOT EXISTS marketplace_variants (
            id TEXT PRIMARY KEY,channel TEXT NOT NULL,account_id TEXT NOT NULL,listing_id TEXT NOT NULL,
            variant_id TEXT NOT NULL,shopify_variant_id TEXT,location_id TEXT,record_json TEXT NOT NULL,
            UNIQUE(channel,account_id,listing_id,variant_id))""",
        """CREATE TABLE IF NOT EXISTS marketplace_stock_events (
            source TEXT NOT NULL,event_id TEXT NOT NULL,variant_id TEXT NOT NULL,location_id TEXT NOT NULL,
            delta INTEGER NOT NULL,effective_at TEXT NOT NULL,reason TEXT NOT NULL,checkpoint TEXT,
            PRIMARY KEY(source,event_id))""",
        """CREATE TABLE IF NOT EXISTS marketplace_work (
            id TEXT PRIMARY KEY,stable_key TEXT NOT NULL UNIQUE,channel TEXT NOT NULL,account_id TEXT NOT NULL,
            entity_id TEXT NOT NULL,rule TEXT NOT NULL,kind TEXT NOT NULL,title TEXT NOT NULL,
            scope TEXT NOT NULL DEFAULT '',expected TEXT NOT NULL DEFAULT '',observed TEXT NOT NULL DEFAULT '',
            next_action TEXT NOT NULL,owner_id INTEGER,owner_name TEXT,owner_team TEXT,due_at TEXT,due_basis TEXT,
            status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','in_progress','awaiting_verification','verified')),
            severity TEXT NOT NULL DEFAULT 'unknown',amount_minor INTEGER,currency TEXT,
            source_links_json TEXT NOT NULL DEFAULT '[]',record_json TEXT NOT NULL DEFAULT '{}',
            source_hash TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL,updated_at TEXT NOT NULL)""",
        "CREATE INDEX IF NOT EXISTS idx_marketplace_work_scope ON marketplace_work(channel,status,due_at)",
        """CREATE TABLE IF NOT EXISTS marketplace_verifications (
            id TEXT PRIMARY KEY,work_id TEXT REFERENCES marketplace_work(id),channel TEXT NOT NULL,
            account_id TEXT NOT NULL,domain TEXT NOT NULL,rule TEXT NOT NULL,source TEXT NOT NULL,
            source_ref TEXT,observed_at TEXT NOT NULL,checked_at TEXT NOT NULL,expires_at TEXT NOT NULL,
            result TEXT NOT NULL CHECK(result IN ('pass','fail','unknown')),coverage_complete INTEGER NOT NULL,
            expected TEXT NOT NULL,observed TEXT NOT NULL,manual INTEGER NOT NULL DEFAULT 0,
            reviewer_id INTEGER,record_json TEXT NOT NULL DEFAULT '{}',request_id TEXT UNIQUE)""",
        "CREATE INDEX IF NOT EXISTS idx_marketplace_verification_scope ON marketplace_verifications(channel,domain,checked_at)",
        """CREATE TABLE IF NOT EXISTS marketplace_notes (
            id TEXT PRIMARY KEY,work_id TEXT NOT NULL REFERENCES marketplace_work(id),body TEXT NOT NULL,
            author_id INTEGER NOT NULL,author_name TEXT NOT NULL,created_at TEXT NOT NULL,request_id TEXT NOT NULL,
            UNIQUE(work_id,request_id))""",
        """CREATE TABLE IF NOT EXISTS marketplace_tasks (
            id TEXT PRIMARY KEY,work_id TEXT NOT NULL REFERENCES marketplace_work(id),title TEXT NOT NULL,
            owner_id INTEGER,owner_name TEXT,due_at TEXT,status TEXT NOT NULL DEFAULT 'open',
            created_at TEXT NOT NULL,completed_at TEXT,request_id TEXT NOT NULL,UNIQUE(work_id,request_id))""",
        """CREATE TABLE IF NOT EXISTS marketplace_events (
            id TEXT PRIMARY KEY,work_id TEXT NOT NULL REFERENCES marketplace_work(id),kind TEXT NOT NULL,
            body TEXT NOT NULL,actor_id INTEGER,actor_name TEXT NOT NULL,created_at TEXT NOT NULL)""",
        "CREATE INDEX IF NOT EXISTS idx_marketplace_events_work ON marketplace_events(work_id,created_at)",
        """CREATE TABLE IF NOT EXISTS marketplace_financial_entries (
            source TEXT NOT NULL,entry_id TEXT NOT NULL,channel TEXT NOT NULL,account_id TEXT NOT NULL,
            order_id TEXT REFERENCES marketplace_orders(id),settlement_id TEXT,kind TEXT NOT NULL,
            amount_minor INTEGER NOT NULL,currency TEXT NOT NULL,occurred_at TEXT NOT NULL,
            due_at TEXT,status TEXT,record_json TEXT NOT NULL DEFAULT '{}',PRIMARY KEY(source,entry_id))""",
        "CREATE INDEX IF NOT EXISTS idx_marketplace_finance_period ON marketplace_financial_entries(channel,occurred_at,currency)",
        """CREATE TABLE IF NOT EXISTS marketplace_sync_health (
            source TEXT PRIMARY KEY,name TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'not_connected',message TEXT,
            last_attempt_at TEXT,last_success_at TEXT,checked_at TEXT,cursor TEXT,
            coverage_complete INTEGER NOT NULL DEFAULT 0,records_count INTEGER,calls INTEGER NOT NULL DEFAULT 0,
            metadata_json TEXT NOT NULL DEFAULT '{}')""",
    )
    for statement in statements:
        conn.execute(statement)
    for channel in CHANNELS:
        route = ("Expected: Etsy → ShipStation; separate shared-stock reconciliation" if channel == "Etsy" else
                 "Expected: Marketplace Connect → Shopify → ShipStation")
        conn.execute("INSERT OR IGNORE INTO marketplace_channels(id,name,route) VALUES(?,?,?)",
                     (channel.lower(), channel, route))
        conn.execute("INSERT OR IGNORE INTO marketplace_sync_health(source,name,message) VALUES(?,?,?)",
                     (channel.lower(), channel, "Seller account credentials and authoritative source mapping are not configured"))
        upsert_work(conn, {"channel": channel, "account_id": "", "entity_id": channel.lower(), "rule": "health_unknown",
            "kind": "Account health", "title": "Account health needs current evidence", "scope": "1 marketplace",
            "expected": "Current platform performance metrics and policy warnings with complete coverage",
            "observed": "No verified seller-account health source is connected",
            "next_action": "Connect the seller account or record a dated authorized manual check", "severity": "unknown"}, seed=True)


def _event(conn, work_id, kind, body, user=None):
    user = user or {}
    conn.execute("INSERT INTO marketplace_events VALUES(?,?,?,?,?,?,?)",
                 (str(uuid.uuid4()), work_id, kind, body, user.get("id"), user.get("name") or "Source check", now_iso()))
    if user:
        record_audit(user=user, action="marketplace." + kind, resource_type="marketplace_work",
                     resource_id=work_id, new_value=body, conn=conn)


def upsert_work(conn, record, *, seed=False):
    if record.get("due_at") is not None and not timestamp(record["due_at"]):
        raise ValueError("Source deadline must include a timezone")
    key = json_text([record["channel"], record.get("account_id", ""), record["entity_id"], record["rule"]])
    identity = stable_id(key)
    digest = stable_id(record)
    old = conn.execute("SELECT source_hash FROM marketplace_work WHERE stable_key=?", (key,)).fetchone()
    if old and (seed or old["source_hash"] == digest):
        return identity
    columns = ("channel", "account_id", "entity_id", "rule", "kind", "title", "scope", "expected", "observed",
               "next_action", "due_at", "due_basis", "severity", "amount_minor", "currency")
    values = [record.get(column, "" if column in columns[:10] else None) for column in columns]
    links = [{"label": str(link.get("label") or "Source"), "url": safe_url(link.get("url"))}
             for link in record.get("source_links", []) if safe_url(link.get("url"))]
    stamp = now_iso()
    if old:
        # Preserve assignments, notes and in-progress work. New failure invalidates a prior closure.
        conn.execute("""UPDATE marketplace_work SET kind=?,title=?,scope=?,expected=?,observed=?,
            severity=?,amount_minor=?,currency=?,source_links_json=?,record_json=?,source_hash=?,
            due_at=CASE WHEN due_basis='Internal work deadline' THEN due_at ELSE ? END,
            due_basis=CASE WHEN due_basis='Internal work deadline' THEN due_basis ELSE ? END,
            status=CASE WHEN status='verified' THEN 'awaiting_verification' ELSE status END,
            revision=revision+1,updated_at=? WHERE id=?""",
            (record["kind"], record["title"], record.get("scope", ""), record.get("expected", ""), record.get("observed", ""),
             record.get("severity", "unknown"), record.get("amount_minor"), record.get("currency"), json_text(links),
             json_text(record), digest, record.get("due_at"), record.get("due_basis"), stamp, identity))
    else:
        conn.execute(f"""INSERT INTO marketplace_work(id,stable_key,{','.join(columns)},source_links_json,
            record_json,source_hash,created_at,updated_at) VALUES({','.join('?' for _ in range(22))})""",
            (identity, key, *values, json_text(links), json_text(record), digest, stamp, stamp))
    _event(conn, identity, "source", "Source evidence updated" if old else "Work created from source evidence")
    return identity


def evidence_status(evidence, now=None):
    now = now or datetime.now(timezone.utc)
    # Confirmed failures survive outages. Expiration never silently clears a failure.
    if evidence and evidence.get("result") == "fail":
        return "failed"
    if not evidence or not evidence.get("coverage_complete"):
        return "unknown"
    observed = timestamp(evidence.get("observed_at"))
    expires = timestamp(evidence.get("expires_at"))
    if not observed or observed > now or not expires or expires <= now:
        return "unknown"
    return "healthy" if evidence.get("result") == "pass" else "unknown"


def current_complete(evidence, now=None):
    now = now or datetime.now(timezone.utc)
    observed, expires = timestamp(evidence.get("observed_at")), timestamp(evidence.get("expires_at"))
    return bool(evidence.get("coverage_complete") and observed and observed <= now and expires and expires > now)


def _effective_evidence(conn, rows):
    """Use the same invalidation rules in cards, detail, and the verifier."""
    health = {r["source"].casefold(): dict(r) for r in conn.execute("SELECT source,status,last_attempt_at FROM marketplace_sync_health")}
    hashes = {r["id"]: r["source_hash"] for r in conn.execute("SELECT id,source_hash FROM marketplace_work")}
    result = []
    for row in rows:
        value = dict(row)
        source = health.get(value["source"].casefold())
        attempted = timestamp(source.get("last_attempt_at")) if source else None
        checked = timestamp(value.get("checked_at"))
        if not value["manual"] and source and source["status"] in {"failed", "partial", "not_connected"} and attempted and (not checked or attempted >= checked):
            value["coverage_complete"] = False
        metadata = json.loads(value.get("record_json") or "{}")
        if value["work_id"] and metadata.get("work_source_hash") != hashes.get(value["work_id"]):
            value["coverage_complete"] = False
        result.append(value)
    return result


def save_verification(conn, *, channel, account_id, domain, rule, source, source_ref, observed_at,
                      result, coverage_complete, expected, observed, work_id=None, metadata=None):
    moment = timestamp(observed_at)
    if not moment or result not in {"pass", "fail", "unknown"}:
        raise ValueError("Source evidence needs a timestamp and explicit result")
    metadata = dict(metadata or {})
    if work_id:
        work = conn.execute("SELECT source_hash FROM marketplace_work WHERE id=?", (work_id,)).fetchone()
        if not work:
            raise ValueError("Evidence must belong to an existing work item")
        metadata["work_source_hash"] = work[0]
    observed_at = moment.isoformat()
    identity = stable_id(source, channel, account_id, domain, rule, work_id, observed_at, result, bool(coverage_complete), str(expected), str(observed), metadata)
    conn.execute("""INSERT INTO marketplace_verifications(id,work_id,channel,account_id,domain,rule,source,source_ref,
        observed_at,checked_at,expires_at,result,coverage_complete,expected,observed,record_json)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING""",
        (identity, work_id, channel, account_id, domain, rule, source, safe_url(source_ref), observed_at,
         now_iso(), (moment+timedelta(seconds=FRESH_SECONDS)).isoformat(), result, int(coverage_complete),
         str(expected), str(observed), json_text(metadata or {})))
    return identity


def reconcile_inventory_batch(conn, *, channel, account_id, records, complete, observed_at, source, source_ref=None, now=None):
    """Read-only sale-aware checks; no quantity copy or stock ledger mutation."""
    moment = timestamp(observed_at)
    if not moment:
        raise ValueError("Inventory observation time must include a timezone")
    previous = conn.execute("""SELECT observed_at,record_json FROM marketplace_verifications
        WHERE channel=? AND account_id=? AND source=? AND domain='inventory' AND rule='inventory_coverage'
        ORDER BY julianday(observed_at) DESC,checked_at DESC,rowid DESC LIMIT 1""", (channel, account_id, source)).fetchone()
    if previous and timestamp(previous["observed_at"]) > moment:
        return json.loads(previous["record_json"])
    unique = {}
    for record in records:
        key = (record["listing_id"], record["variant_id"])
        if key in unique and unique[key] != record:
            raise ValueError("An inventory snapshot contains conflicting evidence for the same variant")
        unique[key] = record
    records = list(unique.values())
    checked = mismatches = unmapped = unknown = 0
    for record in records:
        identity = stable_id(channel, account_id, record["listing_id"], record["variant_id"])
        conn.execute("""INSERT INTO marketplace_variants VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
            shopify_variant_id=excluded.shopify_variant_id,location_id=excluded.location_id,record_json=excluded.record_json""",
            (identity, channel, account_id, record["listing_id"], record["variant_id"], record.get("shopify_variant_id"),
             record.get("location_id"), json_text(record)))
        comparison = stock_comparison(record, now=now)
        result = comparison["result"]
        checked += result in {"pass", "fail"}
        mismatches += result == "fail"
        unmapped += result == "unmapped"
        unknown += result == "unknown"
        rule = "unmapped_variant" if result == "unmapped" else "stock_check_unknown" if result == "unknown" else "inventory_mismatch"
        key = json_text([channel, account_id, identity, rule])
        existing = conn.execute("SELECT id FROM marketplace_work WHERE stable_key=?", (key,)).fetchone()
        work_id = existing[0] if existing else None
        if result in {"fail", "unmapped", "unknown"}:
            work_id = upsert_work(conn, {"channel": channel, "account_id": account_id, "entity_id": identity, "rule": rule,
                "kind": "Inventory", "title": "Variant mapping needs review" if result == "unmapped" else
                    "Available quantities disagree" if result == "fail" else "Stock check needs current sales evidence",
                "scope": record.get("sku") or record["variant_id"], "expected": str(comparison["expected"]) if comparison["expected"] is not None else "Verified mapping and sale-aware shared available stock",
                "observed": str(comparison["observed"]) if comparison["observed"] is not None else "Quantity evidence unavailable",
                "next_action": "Reconcile mapping and intervening sales before changing quantities", "severity": "warning" if result == "fail" else "unknown",
                "source_links": [{"label": source, "url": source_ref}] if safe_url(source_ref) else []})
        if work_id:
            save_verification(conn, channel=channel, account_id=account_id, domain="inventory", rule=rule, source=source,
                source_ref=source_ref, observed_at=observed_at, result=result if result in {"pass", "fail"} else "unknown",
                coverage_complete=complete and result in {"pass", "fail"}, expected=comparison["expected"], observed=comparison["observed"], work_id=work_id)
            if result == "pass" and complete:
                updated = conn.execute("UPDATE marketplace_work SET status='verified',revision=revision+1,updated_at=? WHERE id=? AND status!='verified'", (now_iso(), work_id))
                if updated.rowcount:
                    _event(conn, work_id, "verify", "Current source stock read-back matched after sales reconciliation")
    summary = {"checked": checked, "eligible": len(records)-unmapped, "matched": checked-mismatches,
               "mismatches": mismatches, "unmapped": unmapped, "domain_scope": True}
    save_verification(conn, channel=channel, account_id=account_id, domain="inventory", rule="inventory_coverage", source=source,
        source_ref=source_ref, observed_at=observed_at, result="fail" if mismatches else "unknown" if unknown or unmapped or not complete else "pass",
        coverage_complete=complete and not unknown and not unmapped, expected="All eligible mapped variants checked", observed=json_text(summary), metadata=summary)
    return summary


def combined_status(states):
    if "failed" in states:
        return "failed"
    if "unknown" in states or not states:
        return "unknown"
    return "warning" if "warning" in states else "healthy"


def shipping_rules(order, *, now=None, import_grace_seconds=None):
    """Normalized original-order evidence only; a label does not prove dispatch."""
    now = now or datetime.now(timezone.utc)
    rules = []
    if order.get("channel") == "Etsy" and order.get("canceled") and order.get("downstream_present") and not order.get("downstream_canceled"):
        return ["cancellation_review"]
    if order.get("fulfillment_method") in {"FBA", "WFS", "marketplace"} or order.get("canceled"):
        return []
    if not order.get("original_verified") or order.get("fulfillment_method") != "merchant":
        return []
    eligible = timestamp(order.get("eligible_at"))
    if order.get("downstream_checked") and order.get("downstream_complete") and not order.get("downstream_present") and eligible and import_grace_seconds is not None:
        if now >= eligible + timedelta(seconds=import_grace_seconds):
            rules.append("missing_import")
    deadline = timestamp(order.get("ship_by"))
    held = order.get("hold_exempts_deadline") is True and order.get("on_hold") is True
    required = order.get("required_shipping_evidence")
    packages = order.get("packages") or []
    proof = bool(packages) and all(isinstance(p, dict) and timestamp(p.get(required)) and timestamp(p[required]) <= now
        for p in packages) if required in {"carrier_accepted_at", "tracking_acknowledged_at", "delivered_at"} else False
    if deadline and now > deadline and not held and not proof:
        rules.append("overdue_shipment")
    if order.get("tracking_submission_failed"):
        rules.append("tracking_failed")
    return rules


def stock_comparison(record, *, now=None):
    if not record.get("mapping_verified"):
        return {"result": "unmapped", "expected": None, "observed": record.get("observed_quantity")}
    required = ("available_quantity", "observed_quantity", "allocation", "safety_buffer", "intervening_delta")
    if not record.get("sale_events_complete") or not record.get("same_available_pool") or any(type(record.get(k)) is not int for k in required):
        return {"result": "unknown", "expected": None, "observed": record.get("observed_quantity")}
    if any(record[k] < 0 for k in ("allocation", "safety_buffer", "observed_quantity")):
        return {"result": "unknown", "expected": None, "observed": record.get("observed_quantity")}
    observed = timestamp(record.get("observed_at"))
    now = now or datetime.now(timezone.utc)
    if not observed or observed > now or (now - observed).total_seconds() > record.get("fresh_seconds", FRESH_SECONDS):
        return {"result": "unknown", "expected": None, "observed": record.get("observed_quantity")}
    expected = max(0, record["available_quantity"] + record["intervening_delta"] - record["allocation"] - record["safety_buffer"])
    return {"result": "pass" if expected == record["observed_quantity"] else "fail", "expected": expected,
            "observed": record["observed_quantity"]}


def catalog_result(record):
    """Child verification of an existing change batch; never edits Listings."""
    if not record.get("identity_verified") or not record.get("readback_complete"):
        return "unknown"
    kind = record.get("change_type")
    expected, observed = record.get("expected") or {}, record.get("observed") or {}
    if kind == "discontinuation":
        return "pass" if observed.get("purchasable") is False else "fail" if observed.get("purchasable") is True else "unknown"
    if kind == "price":
        fields = ("amount_minor", "currency", "seller_offer_id")
        if any(expected.get(k) is None or observed.get(k) is None for k in fields):
            return "unknown"
        if record.get("margin_floor_passed") is not True:
            return "unknown" if record.get("margin_floor_passed") is None else "fail"
        return "pass" if all(expected[k] == observed[k] for k in fields) else "fail"
    if kind == "new_product":
        if observed.get("purchasable") is not True or observed.get("variants_mapped") is not True:
            return "fail" if observed.get("purchasable") is False else "unknown"
    fields = record.get("requested_fields")
    if not fields or any(k not in expected or k not in observed for k in fields):
        return "unknown"
    return "pass" if all(expected[k] == observed[k] for k in fields) else "fail"


def apply_stock_event(conn, record):
    """Exactly-once reconciliation journal. This never writes Shopify or Etsy stock."""
    if type(record.get("delta")) is not int or not timestamp(record.get("effective_at")):
        raise ValueError("Stock events require integer quantities and a dated source observation")
    if record.get("reason") in {"refund", "return"} and record.get("delta", 0) > 0 and not record.get("restock_approved"):
        raise ValueError("A refund alone cannot establish returned stock")
    existing = conn.execute("SELECT delta,variant_id,location_id,effective_at,reason FROM marketplace_stock_events WHERE source=? AND event_id=?",
                            (record["source"], record["event_id"])).fetchone()
    if existing and tuple(existing) != (record["delta"], record["variant_id"], record["location_id"], record["effective_at"], record["reason"]):
        raise ValueError("A stock event identity cannot be reused for different quantities, dates or reasons")
    conn.execute("INSERT OR IGNORE INTO marketplace_stock_events VALUES(?,?,?,?,?,?,?,?)", tuple(record.get(k) for k in
        ("source", "event_id", "variant_id", "location_id", "delta", "effective_at", "reason", "checkpoint")))
    return existing is None


def upsert_order(conn, record):
    if record.get("channel") not in CHANNELS or not record.get("account_id") or not record.get("source_order_id"):
        raise ValueError("Original channel, seller account and order identity are required")
    identity = stable_id(record["channel"], record["account_id"], record["source_order_id"])
    digest = stable_id(record)
    old = conn.execute("SELECT source_hash,record_json FROM marketplace_orders WHERE id=?", (identity,)).fetchone()
    if old and old[0] == digest:
        return identity, False
    if old:
        previous = timestamp(json.loads(old["record_json"]).get("source_updated_at"))
        incoming = timestamp(record.get("source_updated_at"))
        if previous and (not incoming or incoming < previous):
            return identity, False
    # Validate every alias before writing either the order or any link.
    for link in record.get("links", []):
        old_link = conn.execute("SELECT order_id FROM marketplace_order_links WHERE source=? AND account_id=? AND external_id=?",
                               (link["source"], link["account_id"], link["external_id"])).fetchone()
        if old_link and old_link[0] != identity:
            raise ValueError("Downstream order already belongs to a different original order")
    conn.execute("""INSERT INTO marketplace_orders VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        placed_at=excluded.placed_at,updated_at=excluded.updated_at,source_hash=excluded.source_hash,record_json=excluded.record_json""",
        (identity, record["channel"], record["account_id"], record["source_order_id"], record.get("placed_at"), now_iso(), digest, json_text(record)))
    for link in record.get("links", []):
        conn.execute("INSERT OR IGNORE INTO marketplace_order_links VALUES(?,?,?,?)",
                     (link["source"], link["account_id"], link["external_id"], identity))
    return identity, True


def upsert_financial_entry(conn, record):
    record = dict(record)
    currency = record.get("currency")
    if type(record.get("amount_minor")) is not int or not isinstance(currency, str) or len(currency) != 3 or not currency.isascii() or not currency.isalpha() or not currency.isupper():
        raise ValueError("Financial entries require integer minor units and source currency")
    if not timestamp(record.get("occurred_at")):
        raise ValueError("Financial posting time must include a timezone")
    record["occurred_at"] = timestamp(record["occurred_at"]).isoformat()
    if record.get("due_at") is not None:
        if not timestamp(record["due_at"]):
            raise ValueError("Payout deadline must include a timezone")
        record["due_at"] = timestamp(record["due_at"]).isoformat()
    identity_fields = ("channel", "account_id", "order_id", "settlement_id", "kind", "currency")
    old = conn.execute("SELECT " + ",".join(identity_fields) + " FROM marketplace_financial_entries WHERE source=? AND entry_id=?",
                       (record.get("source"), record.get("entry_id"))).fetchone()
    if old and tuple(old) != tuple(record.get(k) for k in identity_fields):
        raise ValueError("A financial entry identity cannot move to a different order, account, kind or currency")
    keys = ("source", "entry_id", "channel", "account_id", "order_id", "settlement_id", "kind", "amount_minor", "currency", "occurred_at", "due_at", "status")
    conn.execute("""INSERT INTO marketplace_financial_entries VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(source,entry_id) DO UPDATE SET amount_minor=excluded.amount_minor,
        status=excluded.status,due_at=excluded.due_at,occurred_at=excluded.occurred_at,record_json=excluded.record_json""",
        (*[record.get(k) for k in keys], json_text(record)))


def payout_status(settlement, deposits, now=None, grace_seconds=0):
    now = now or datetime.now(timezone.utc)
    matched = [d for d in deposits if d.get("settlement_id") == settlement.get("settlement_id") and
               d.get("currency") == settlement.get("currency") and d.get("channel") == settlement.get("channel") and
               d.get("account_id") == settlement.get("account_id") and d.get("kind", "deposit") == "deposit" and d.get("status") == "received"]
    if matched:
        return "matched" if sum(d["amount_minor"] for d in matched) == settlement["amount_minor"] else "mismatch"
    due = timestamp(settlement.get("due_at"))
    return "overdue" if due and now > due + timedelta(seconds=grace_seconds) else "pending"


def change_percent(current, previous):
    if current is None or previous is None or previous == 0:
        return None
    return float((Decimal(current - previous) / abs(Decimal(previous)) * 100).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP))


def financial_period(start=None, end=None, now=None):
    now = now or datetime.now(timezone.utc)
    local = now.astimezone(ZoneInfo(TIMEZONE))
    end_at = datetime.combine(date.fromisoformat(end) + timedelta(days=1), time.min, ZoneInfo(TIMEZONE)) if end else local
    start_at = datetime.combine(date.fromisoformat(start), time.min, ZoneInfo(TIMEZONE)) if start else end_at - timedelta(days=7)
    if start_at >= end_at or (end_at - start_at).days > 366:
        raise ValueError("Choose a financial period between one day and one year")
    delta = end_at - start_at
    return {"start": start_at.astimezone(timezone.utc).isoformat(), "end": end_at.astimezone(timezone.utc).isoformat(),
            "previous_start": (start_at - delta).astimezone(timezone.utc).isoformat(),
            "previous_end": start_at.astimezone(timezone.utc).isoformat(), "timezone": TIMEZONE}


def financial_totals(entries, orders, period, *, coverage_complete=False):
    """Refunds use posting period; every fee/label/event is allocated once by source ID."""
    start, end, previous = (timestamp(period[k]) for k in ("start", "end", "previous_start"))
    unique = {(e["source"], e["entry_id"]): e for e in entries}
    groups = defaultdict(lambda: {"net_sales_minor": 0, "previous_net_sales_minor": 0, "contribution_minor": 0,
                                  "orders_count": 0, "cost_complete_orders": 0, "excluded_sales_minor": 0})
    order_map = {o["id"]: o for o in orders}
    per_order = defaultdict(lambda: defaultdict(int))
    observed_sales = set()
    observed_order_sales = set()
    missing_sales = defaultdict(int)
    previous_missing_sales = defaultdict(int)
    cost_scope = defaultdict(set)
    for entry in unique.values():
        moment = timestamp(entry.get("occurred_at"))
        if not moment or moment < previous or moment >= end:
            continue
        currency, kind, amount = entry["currency"], entry["kind"], entry["amount_minor"]
        if kind not in {"item_revenue", "customer_shipping", "discount", "refund"} | COST_KINDS:
            continue
        order = order_map.get(entry.get("order_id"), {})
        if order.get("canceled") and not order.get("paid") and kind != "refund":
            continue
        if kind in {"item_revenue", "customer_shipping", "discount", "refund"}:
            observed_order_sales.add((entry.get("order_id"), currency, moment >= start))
            net = amount if kind in {"item_revenue", "customer_shipping"} else -amount
            groups[currency]["net_sales_minor" if moment >= start else "previous_net_sales_minor"] += net
            if moment >= start:
                observed_sales.add(currency)
                per_order[(entry.get("order_id"), currency)]["net"] += net
        elif moment >= start:
            per_order[(entry.get("order_id"), currency)]["cost"] += amount
    for order in orders:
        placed = timestamp(order.get("placed_at"))
        if placed and previous <= placed < end and not (order.get("canceled") and not order.get("paid")) and order.get("currency"):
            current = placed >= start
            currency = order["currency"]
            if current:
                groups[currency]["orders_count"] += 1
                cost_scope[currency].add(order["id"])
            else:
                groups[currency]  # Retain an unverified prior currency even with no imported entries.
            if order.get("finance_complete") is False or (order["id"], currency, current) not in observed_order_sales:
                (missing_sales if current else previous_missing_sales)[currency] += 1
    for (order_id, currency), values in per_order.items():
        cost_scope[currency].add(order_id)
        order = order_map.get(order_id, {})
        if order.get("cost_complete") and order.get("currency") == currency:
            groups[currency]["contribution_minor"] += values["net"] - values["cost"]
            groups[currency]["cost_complete_orders"] += 1
        else:
            groups[currency]["excluded_sales_minor"] += values["net"]
    result = []
    for currency, value in sorted(groups.items()):
        current_complete = coverage_complete and not missing_sales[currency]
        complete = current_complete and not previous_missing_sales[currency]
        value["change_percent"] = change_percent(value["net_sales_minor"], value["previous_net_sales_minor"]) if complete else None
        if not complete:
            value["previous_net_sales_minor"] = None
            if not current_complete and currency not in observed_sales:
                value["net_sales_minor"] = None
        if not value["cost_complete_orders"]:
            value["contribution_minor"] = None
        result.append({"currency": currency, **value, "coverage_complete": complete, "missing_sales_orders": missing_sales[currency],
                       "previous_missing_sales_orders": previous_missing_sales[currency],
                       "cost_scope_orders": len(cost_scope[currency])})
    return result


def assignees():
    with get_user_db() as conn:
        return [dict(row) for row in conn.execute("SELECT id,name FROM users_data WHERE is_active=1 ORDER BY name,id")]


def _owner(owner_id):
    if owner_id is None:
        return None
    with get_user_db() as conn:
        row = conn.execute("SELECT name FROM users_data WHERE id=? AND is_active=1", (owner_id,)).fetchone()
    if not row:
        raise ValueError("Choose an active team member")
    return row[0]


def _work_row(row, evidence=None, now=None):
    item = dict(row)
    now = now or datetime.now(timezone.utc)
    item["verification"] = evidence_status(evidence, now)
    if item["status"] == "verified" and item["verification"] != "healthy":
        item["status"] = "awaiting_verification"
    due = timestamp(item.get("due_at"))
    item["overdue"] = bool(due and due < now and item["status"] != "verified")
    item["due_today"] = bool(due and due >= now and due.astimezone(ZoneInfo(TIMEZONE)).date() == now.astimezone(ZoneInfo(TIMEZONE)).date()
                             and item["status"] != "verified")
    item["source_links"] = json.loads(item.pop("source_links_json"))
    record = json.loads(item.pop("record_json"))
    item["checked_at"] = evidence.get("checked_at") if evidence else record.get("checked_at")
    item["verification"] = evidence_status(evidence, now)
    item.pop("source_hash", None)
    item.pop("stable_key", None)
    return item


def get_work(conn, identity, now=None):
    row = conn.execute("SELECT * FROM marketplace_work WHERE id=?", (identity,)).fetchone()
    if not row:
        raise LookupError("Marketplace work item not found")
    evidence = _effective_evidence(conn, conn.execute("SELECT * FROM marketplace_verifications WHERE work_id=? ORDER BY julianday(observed_at) DESC,checked_at DESC,rowid DESC", (identity,)))
    for value in evidence:
        value.pop("record_json", None)
        value["source_url"] = value["source_ref"]
        value["reviewed_by"] = value["reviewer_id"]
        value["manual"] = bool(value["manual"])
        value["coverage_complete"] = bool(value["coverage_complete"])
    result = _work_row(row, evidence[0] if evidence else None, now)
    result["evidence"] = evidence
    result["notes"] = [dict(r) for r in conn.execute("SELECT id,body,author_name,created_at FROM marketplace_notes WHERE work_id=? ORDER BY created_at,id", (identity,))]
    result["tasks"] = [dict(r) for r in conn.execute("SELECT id,title,owner_id,owner_name,due_at,status,created_at,completed_at FROM marketplace_tasks WHERE work_id=? ORDER BY created_at,id", (identity,))]
    result["history"] = [dict(r) for r in conn.execute("SELECT id,kind,body,actor_name,created_at FROM marketplace_events WHERE work_id=? ORDER BY created_at DESC,id DESC LIMIT 250", (identity,))]
    result["route"] = conn.execute("SELECT route FROM marketplace_channels WHERE name=?", (result["channel"],)).fetchone()[0]
    return result


class RevisionConflict(ValueError):
    pass


def _revision(conn, identity, revision):
    row = conn.execute("SELECT revision FROM marketplace_work WHERE id=?", (identity,)).fetchone()
    if not row:
        raise LookupError("Marketplace work item not found")
    if row[0] != revision:
        raise RevisionConflict("This record changed. Refresh it before saving your work.")


def _bump(conn, identity):
    conn.execute("UPDATE marketplace_work SET revision=revision+1,updated_at=? WHERE id=?", (now_iso(), identity))


def update_work(conn, identity, revision, changes, user):
    _revision(conn, identity, revision)
    allowed = {"owner_id", "owner_team", "next_action", "due_at", "status"}
    if not changes or set(changes) - allowed:
        raise ValueError("Choose a supported work change")
    changes = dict(changes)
    if "status" in changes and changes["status"] not in OPEN_STATUSES:
        raise ValueError("Verified requires current passing source evidence")
    if "owner_id" in changes:
        changes["owner_name"] = _owner(changes["owner_id"])
    if "next_action" in changes:
        if not changes["next_action"] or not changes["next_action"].strip():
            raise ValueError("Enter a specific next action")
        changes["next_action"] = changes["next_action"].strip()
    if "due_at" in changes:
        if changes["due_at"] is not None and not timestamp(changes["due_at"]):
            raise ValueError("Deadline must include a timezone")
        changes["due_at"] = timestamp(changes["due_at"]).isoformat() if changes["due_at"] is not None else None
        changes["due_basis"] = "Internal work deadline" if changes["due_at"] else None
    if changes.get("owner_team"):
        if not conn.execute("SELECT 1 FROM departments WHERE name=?", (changes["owner_team"],)).fetchone():
            raise ValueError("Choose an existing team")
    conn.execute("UPDATE marketplace_work SET " + ",".join(k + "=?" for k in changes) + " WHERE id=?", (*changes.values(), identity))
    _bump(conn, identity)
    _event(conn, identity, "update", "Saved " + ", ".join(k.replace("_", " ") for k in changes if k != "owner_name"), user)
    return get_work(conn, identity)


def add_note(conn, identity, revision, body, request_id, user):
    body = body.strip()
    if not body:
        raise ValueError("Enter a note")
    prior = conn.execute("SELECT body FROM marketplace_notes WHERE work_id=? AND request_id=?", (identity, request_id)).fetchone()
    if prior:
        if prior[0] != body:
            raise RevisionConflict("This request was already used for a different note")
        return get_work(conn, identity)
    _revision(conn, identity, revision)
    conn.execute("INSERT INTO marketplace_notes VALUES(?,?,?,?,?,?,?)",
                 (str(uuid.uuid4()), identity, body, user["id"], user.get("name") or "Team member", now_iso(), request_id))
    _bump(conn, identity)
    _event(conn, identity, "note", "Internal note added", user)
    return get_work(conn, identity)


def create_task(conn, identity, revision, title, due_at, owner_id, request_id, user):
    title = title.strip()
    if not title:
        raise ValueError("Enter a task title")
    if due_at is not None and not timestamp(due_at):
        raise ValueError("Deadline must include a timezone")
    due_at = timestamp(due_at).isoformat() if due_at else None
    prior = conn.execute("SELECT title,due_at,owner_id FROM marketplace_tasks WHERE work_id=? AND request_id=?", (identity, request_id)).fetchone()
    if prior:
        if tuple(prior) != (title, due_at, owner_id):
            raise RevisionConflict("This request was already used for a different task")
        return get_work(conn, identity)
    _revision(conn, identity, revision)
    conn.execute("INSERT INTO marketplace_tasks VALUES(?,?,?,?,?,?,?,?,?,?)",
                 (str(uuid.uuid4()), identity, title, owner_id, _owner(owner_id), due_at, "open", now_iso(), None, request_id))
    _bump(conn, identity)
    _event(conn, identity, "task", "Task created: " + title, user)
    return get_work(conn, identity)


def update_task(conn, identity, task_id, revision, status, user):
    _revision(conn, identity, revision)
    if status not in {"open", "completed"}:
        raise ValueError("Choose an open or completed task status")
    row = conn.execute("SELECT status FROM marketplace_tasks WHERE id=? AND work_id=?", (task_id, identity)).fetchone()
    if not row:
        raise LookupError("Task not found")
    if row[0] != status:
        conn.execute("UPDATE marketplace_tasks SET status=?,completed_at=? WHERE id=?", (status, now_iso() if status == "completed" else None, task_id))
        _bump(conn, identity)
        _event(conn, identity, "task", "Task " + status + "; marketplace verification unchanged", user)
    return get_work(conn, identity)


def can_verify(user):
    # This application has no verifier role/feature today. Admin is the existing
    # privileged path; staff edit permission alone cannot attest source outcomes.
    return user.get("role") == "admin"


def add_manual_evidence(conn, identity, revision, source_url, observed_at, expected, observed, result,
                        coverage_complete, request_id, user, now=None):
    if not can_verify(user):
        raise PermissionError("An administrator must review manual source evidence")
    if not safe_url(source_url):
        raise ValueError("Evidence must link to an HTTPS source record")
    moment = timestamp(observed_at)
    now = now or datetime.now(timezone.utc)
    if not moment or moment > now or result not in {"pass", "fail", "unknown"} or not expected.strip() or not observed.strip():
        raise ValueError("Record a valid observation time, expected state and observed state")
    prior = conn.execute("SELECT work_id,source_ref,observed_at,expected,observed,result,coverage_complete FROM marketplace_verifications WHERE request_id=?", (request_id,)).fetchone()
    values = (identity, source_url, moment.isoformat(), expected.strip(), observed.strip(), result, int(coverage_complete))
    if prior:
        if tuple(prior) != values:
            raise RevisionConflict("This request was already used for different evidence")
        return get_work(conn, identity)
    _revision(conn, identity, revision)
    item = get_work(conn, identity)
    domain = {"Orders": "shipping", "Inventory": "inventory", "Account health": "health", "Payouts": "finance"}.get(item["kind"], "work")
    conn.execute("""INSERT INTO marketplace_verifications(id,work_id,channel,account_id,domain,rule,source,source_ref,
        observed_at,checked_at,expires_at,result,coverage_complete,expected,observed,manual,reviewer_id,request_id)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (str(uuid.uuid4()), identity, item["channel"], item["account_id"], domain, item["rule"], "Manual", source_url,
         moment.isoformat(), now.isoformat(), (moment + timedelta(seconds=FRESH_SECONDS)).isoformat(), result,
         int(coverage_complete), expected.strip(), observed.strip(), 1, user["id"], request_id))
    conn.execute("UPDATE marketplace_verifications SET record_json=? WHERE request_id=?", (json_text({
        "domain_scope": item["kind"] == "Account health" and item["rule"] == "health_unknown",
        "work_source_hash": conn.execute("SELECT source_hash FROM marketplace_work WHERE id=?", (identity,)).fetchone()[0]}), request_id))
    _bump(conn, identity)
    _event(conn, identity, "evidence", "Manual source evidence reviewed; freshness expires after 15 minutes", user)
    return get_work(conn, identity, now)


def verify_work(conn, identity, revision, evidence_id, user, now=None):
    if not can_verify(user):
        raise PermissionError("An administrator must verify this work")
    _revision(conn, identity, revision)
    rows = conn.execute("SELECT * FROM marketplace_verifications WHERE work_id=? ORDER BY julianday(observed_at) DESC,checked_at DESC,rowid DESC", (identity,)).fetchall()
    evidence = _effective_evidence(conn, rows[:1])[0] if rows else None
    if not evidence or evidence["id"] != evidence_id or evidence_status(evidence, now) != "healthy":
        raise ValueError("Verification requires fresh, complete, passing evidence for this record")
    conn.execute("UPDATE marketplace_work SET status='verified' WHERE id=?", (identity,))
    _bump(conn, identity)
    _event(conn, identity, "verify", "Verified against " + evidence["source"] + " evidence observed " + evidence["observed_at"], user)
    return get_work(conn, identity, now)


def connection_status(conn, now=None):
    now = now or datetime.now(timezone.utc)
    rows = []
    for row in conn.execute("SELECT * FROM marketplace_sync_health ORDER BY name"):
        item = dict(row)
        metadata = json.loads(item.pop("metadata_json"))
        item["id"] = item.pop("source")
        item["coverage_complete"] = bool(item["coverage_complete"])
        item["used_in"] = metadata.get("used_in", ["Account health", "Orders", "Inventory", "Sales & payouts"])
        stamp = timestamp(item["last_success_at"])
        ttl = metadata.get("fresh_seconds", FRESH_SECONDS)
        expires = stamp + timedelta(seconds=ttl) if stamp and type(ttl) in {int, float} and 0 < ttl <= 86400 else None
        item["expires_at"] = expires.isoformat() if expires else None
        if item["status"] == "success" and (not stamp or stamp > now or not expires or expires <= now):
            item["status"] = "stale"
        rows.append(item)
    return rows


def overview(conn, *, channel="", q="", view="all", start=None, end=None, page=1, page_size=25, now=None):
    now = now or datetime.now(timezone.utc)
    period = financial_period(start, end, now)
    channel_period = financial_period(now=now)
    channels = [dict(r) for r in conn.execute("SELECT * FROM marketplace_channels WHERE active=1 ORDER BY CASE name WHEN 'Amazon' THEN 0 WHEN 'Walmart' THEN 1 WHEN 'eBay' THEN 2 ELSE 3 END")
                if not channel or r["name"] == channel]
    scoped_names = {c["name"] for c in channels}
    evidence_rows = _effective_evidence(conn, [r for r in conn.execute("SELECT * FROM marketplace_verifications ORDER BY julianday(observed_at) DESC,checked_at DESC,rowid DESC") if r["channel"] in scoped_names])
    latest_work, latest_domain = {}, {}
    for evidence in evidence_rows:
        if evidence["work_id"]:
            latest_work.setdefault(evidence["work_id"], evidence)
        if json.loads(evidence["record_json"]).get("domain_scope"):
            latest_domain.setdefault((evidence["channel"], evidence["account_id"], evidence["domain"], evidence["rule"]), evidence)
    all_work = [_work_row(r, latest_work.get(r["id"]), now) for r in conn.execute("SELECT * FROM marketplace_work") if r["channel"] in scoped_names]
    needle = q.strip().casefold()
    open_work = [r for r in all_work if r["status"] != "verified" and (not needle or needle in " ".join(str(r.get(k) or "") for k in
                 ("channel", "title", "scope", "expected", "observed", "next_action", "owner_name")).casefold())]
    comparable_amounts = len({r["currency"] for r in open_work if r["amount_minor"] is not None and r["currency"]}) <= 1
    open_work.sort(key=lambda r: (not r["overdue"], -({"failed": 3, "warning": 2, "unknown": 1}.get(r["severity"], 0)),
                                 -(r["amount_minor"] or 0) if comparable_amounts and r["currency"] else 0,
                                 timestamp(r["due_at"]) or datetime.max.replace(tzinfo=timezone.utc), r["id"]))
    orders = [{"id": r["id"], **json.loads(r["record_json"])} for r in conn.execute("SELECT id,channel,record_json FROM marketplace_orders") if r["channel"] in scoped_names]
    finance_entries = [dict(r) for r in conn.execute("SELECT * FROM marketplace_financial_entries WHERE occurred_at>=? OR kind IN ('settlement','deposit')", (min(period["previous_start"], channel_period["previous_start"]),)) if r["channel"] in scoped_names]
    if needle:
        work_order_ids = {r["entity_id"] for r in open_work if r["kind"] == "Orders"}
        orders = [o for o in orders if o["id"] in work_order_ids or needle in " ".join(str(o.get(k) or "") for k in
                  ("channel", "source_order_id", "order_number", "sku", "title")).casefold()]
        order_ids = {o["id"] for o in orders}
        finance_entries = [e for e in finance_entries if e.get("order_id") in order_ids or needle in " ".join(str(e.get(k) or "") for k in
                           ("channel", "settlement_id", "entry_id")).casefold()]
        matched_channels = {r["channel"] for r in open_work} | {o["channel"] for o in orders} | {e["channel"] for e in finance_entries}
        channels = [c for c in channels if c["name"] in matched_channels or needle in c["name"].casefold()]
    by_channel = []
    for item in channels:
        work = [r for r in open_work if r["channel"] == item["name"]]
        for domain in DOMAINS:
            domain_evidence = [e for (name, account, d, _), e in latest_domain.items() if name == item["name"] and d == domain and account == item["account_id"]]
            state = combined_status([evidence_status(e, now) for e in domain_evidence])
            complete = bool(domain_evidence) and all(current_complete(e, now) for e in domain_evidence)
            failures = [r for r in work if (domain == "shipping" and r["rule"] == "overdue_shipment") or
                        (domain == "inventory" and r["rule"] == "inventory_mismatch")]
            if failures:
                state = "failed" if any(r["severity"] == "failed" or r["overdue"] for r in failures) else "warning"
            count = len({r["entity_id"] for r in failures}) if complete or failures else None
            metrics = json.loads(domain_evidence[0]["record_json"]) if domain_evidence else {}
            label = ("Within limits" if domain == "health" else "Snapshot matches" if domain == "inventory" else "No overdue shipments") if state == "healthy" else (
                f"{count} " + ("mismatches" if domain == "inventory" else "exceptions") if failures else "Needs attention" if state == "failed" else "Not checked")
            item[domain] = {"status": state, "label": label, "count": count, "complete": complete,
                            "checked_at": max((e["observed_at"] for e in domain_evidence), default=None),
                            "expires_at": min((e["expires_at"] for e in domain_evidence), default=None),
                            "checked": metrics.get("checked"), "eligible": metrics.get("eligible"), "matched": metrics.get("matched"),
                            "unmapped": metrics.get("unmapped")}
        item["next_action"] = work[0]["next_action"] if work else "Review source coverage"
        totals = financial_totals([e for e in finance_entries if e["channel"] == item["name"]],
                                  [o for o in orders if o["channel"] == item["name"]], period,
                                  coverage_complete=item["finance"]["complete"])
        item["sales"] = financial_totals([e for e in finance_entries if e["channel"] == item["name"]],
                                        [o for o in orders if o["channel"] == item["name"]], channel_period,
                                        coverage_complete=item["finance"]["complete"])
        item["finance"]["complete"] = item["finance"]["complete"] and all(t["coverage_complete"] for t in totals)
        if item["finance"]["status"] == "healthy" and not item["finance"]["complete"]:
            item["finance"]["status"] = "unknown"
            item["finance"]["label"] = "Financial components incomplete"
        item["orders_count"] = sum(t["orders_count"] for t in item["sales"]) if item["sales"] else None
        by_channel.extend({"channel": item["name"], **t} for t in totals)
        item.pop("policy_json", None)
    ship_work = [r for r in open_work if r["rule"] == "overdue_shipment"]
    stock_work = [r for r in open_work if r["rule"] == "inventory_mismatch"]
    ship_count = len({(r["channel"], r["account_id"], r["entity_id"]) for r in ship_work})
    stock_count = len({(r["channel"], r["account_id"], r["entity_id"]) for r in stock_work})
    unknown_channels = {c["name"] for c in channels if not c["health"]["complete"]}
    summary = {"overdue_shipments": ship_count if channels and all(c["shipping"]["complete"] for c in channels) else None,
               "known_overdue_shipments": ship_count,
               "inventory_mismatches": stock_count if channels and all(c["inventory"]["complete"] for c in channels) else None,
               "known_inventory_mismatches": stock_count,
               "actions_due_today": sum(r["due_today"] for r in open_work), "account_health_unknown": len(unknown_channels),
               "overdue_actions": sum(r["overdue"] for r in open_work), "unknown_deadlines": sum(not r["due_at"] for r in open_work),
               "upcoming_actions": sum(bool(timestamp(r["due_at"])) and not r["overdue"] and not r["due_today"] for r in open_work)}
    filtered = [r for r in open_work if view == "all" or (view == "orders" and r["rule"] == "overdue_shipment") or
                (view == "inventory" and r["rule"] == "inventory_mismatch") or (view == "today" and r["due_today"]) or
                (view == "health_unknown" and r["kind"] == "Account health" and r["channel"] in unknown_channels) or
                (view == "finance" and r["kind"].casefold() in {"payout", "payouts", "customers", "customer_case", "customer", "dispute"})]
    payouts = [{**e, "status": payout_status(e, finance_entries, now)} for e in finance_entries if e["kind"] == "settlement"]
    next_payout = min((e for e in payouts if e["status"] != "matched" and timestamp(e.get("due_at"))), key=lambda e: timestamp(e["due_at"]), default=None)
    if next_payout:
        next_payout = {k: next_payout[k] for k in ("channel", "currency", "amount_minor", "due_at", "status", "settlement_id")}
    finance = {"period": period, "by_currency": financial_totals(finance_entries, orders, period,
                coverage_complete=bool(channels) and all(c["finance"]["complete"] for c in channels)),
               "channels": by_channel, "next_payout": next_payout, "payouts": [{k: e.get(k) for k in
                    ("channel", "currency", "amount_minor", "due_at", "status", "settlement_id")} for e in payouts],
               # No catalog coverage adapter exists yet; absence of imported work is not a verified zero.
               "catalog_open": len([r for r in open_work if r["kind"] in {"Listings", "Prices"}]) or None,
               "verified_products": None, "requested_products": None,
               "coverage_complete": bool(channels) and all(c["finance"]["complete"] for c in channels),
               "coverage_note": "Imported Shopify/Sellbrite sales only. Native orders, settlements and costs are not connected; orders with refunds are excluded until refund components are verified.",
               "definition": "Item revenue + customer shipping − discounts − refunds posted in the period; marketplace-remitted tax excluded. Contribution excludes overhead and orders with incomplete costs."}
    return {"channels": channels, "summary": summary, "work": {"rows": filtered[(page-1)*page_size:page*page_size],
            "total": len(filtered), "page": page, "page_size": page_size}, "finance": finance,
            "connections": connection_status(conn, now), "timezone": TIMEZONE, "channel_sales_period": channel_period}
