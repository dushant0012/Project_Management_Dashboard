"""Read-only vendor evidence for the existing Returns workspace.

Reuses the application's Redo, Sheets, Shopify, ShipStation and Freshdesk
credentials/transports. No refunds, labels, messages or sheet edits are issued.

Additional deployment options (none contain fallback credentials):
  RETURNS_REDO_SHOPIFY_STORE: canonical store_credentials.store_name for Redo.
  RETURNS_STORE_ALIASES_JSON: optional JSON {sheet alias: canonical store name}.
  RETURNS_REDO_RECORD_URL_TEMPLATE: verified merchant UI URL containing {return_id}.
  RETURNS_REDO_WEBHOOK_SECRET: independent inbound Bearer secret.
  RETURNS_SHOPIFY_API_VERSION: supported pinned GraphQL version, default 2026-01.
  RETURNS_POLL_SECONDS / RETURNS_EVIDENCE_SECONDS / RETURNS_STALE_SECONDS:
      operational refresh targets, defaults 300 / 600 / 900, not business SLAs.
  RETURNS_CREDIT_GATEWAYS_JSON: explicitly confirmed {store: [gateway names]}.
  RETURNS_RECORD_LINKS_JSON: exact source-keyed link/evidence mappings. Keys are
      "redo:<return ID>" or "manual:<workspace source_return_id>". Each entry
      requires reference (source URL/reference), then optional store, order_id,
      manual_return_id, authorization_verified, items[{id,line_item_id,quantity}],
      shopify_return_ids, shopify_refund_ids, freshdesk_ticket_ids,
      replacement_order_id, shipstation_shipment_ids. Explicit manual-to-Redo
      mappings additionally need redo_return_id and same_authorization_verified.
      Optional warehouse_evidence
      and money_evidence require their own reference. warehouse_evidence accepts
      authorized_at/warehouse_received_at/inspected_at/approved_at timestamps,
      original_obligation (waived/resolved) and a required reason for that decision.
      money_evidence accepts currency, deductions_known, net_basis_verified,
      already_net_minor/refundable_tax_minor/refundable_shipping_minor/adjustment_minor
      and fees[{id,label,amount_minor,payer,approved}]. Amounts are integer minor
      units; unknown values must be omitted. outcomes[{type,expected_minor,currency}]
      supplies expected allocations only, never settlement verification.
      decision_evidence requires reference and reason; cancellation_verified or
      no_action_verified is independent of resolving/waiving the original return.
      Optional occurred_at is a confirmed timestamp. deadlines accepts explicit
      timezone-aware timestamps keyed customer/transit/inspection/resolution/reply.
  RETURNS_DEADLINE_POLICIES_JSON: optional {canonical_store: {clock: policy}}.
      Each policy requires milestone, unit (elapsed_hours/calendar_days/business_days),
      amount and timezone. Business days also require weekdays (Monday=0..Sunday=6);
      holidays is an optional list of YYYY-MM-DD values. No clock duration defaults.
Credit methods, fee approvals and business deadlines must be evidenced; no
default fee or X-day business policy is inferred here.
"""
from __future__ import annotations

import copy
import hashlib
import hmac
import json
import logging
import os
import re
import sqlite3
import threading
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from urllib.parse import parse_qs, quote, urlparse

from config import settings
from database import background_sync_context, get_db
from services import manual_returns_tracking as manual
from services.merchandising import redo_returns_service as redo

_lock = threading.Lock()
# Redo refresh calls the vendor API. Keep that off the request thread pool.
_redo_refresh_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="redo-webhook")
_SOURCES = ("redo", "manual", "shopify", "shipstation", "freshdesk")
_STATE = "sop_return_sync_health"
logger = logging.getLogger(__name__)
_EVENTS = "returns_redo_events"


class ConnectorError(RuntimeError):
    """Safe operator-facing error: never include upstream bodies or credentials."""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _iso(value) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            return None
        return parsed.astimezone(timezone.utc).isoformat()
    except ValueError:
        return None


def _seconds(name: str, fallback: int) -> int:
    try:
        return max(60, int(os.getenv(name, str(fallback))))
    except ValueError:
        return fallback


def poll_seconds() -> int:
    return _seconds("RETURNS_POLL_SECONDS", 300)


def _mapping(name: str) -> dict:
    try:
        value = json.loads(os.getenv(name, "{}"))
        return value if isinstance(value, dict) else {}
    except ValueError:
        return {}


def _minor(value) -> int | None:
    try:
        amount = Decimal(str(value))
        if not amount.is_finite() or amount < 0:
            return None
        return int((amount * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    except (InvalidOperation, TypeError, ValueError):
        return None


def _signed_minor(value) -> int | None:
    if value in (None, ""):
        return 0
    try:
        amount = Decimal(str(value))
        return int((amount * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP)) if amount.is_finite() else None
    except (InvalidOperation, TypeError, ValueError):
        return None


def _money(value) -> tuple[int | None, str | None]:
    while isinstance(value, dict) and isinstance(value.get("amount"), dict):
        value = value["amount"]
    if not isinstance(value, dict):
        return None, None
    currency = value.get("currency") or value.get("currencyCode")
    return _minor(value.get("amount")), currency if isinstance(currency, str) and re.fullmatch(r"[A-Z]{3}", currency) else None


def _numeric_id(value) -> str | None:
    text = str(value or "").rsplit("/", 1)[-1]
    return text if re.fullmatch(r"[0-9]+", text) else None


def _url(value) -> str | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = urlparse(value)
    except ValueError:
        return None
    return value if parsed.scheme == "https" and parsed.hostname and not parsed.username and not parsed.password else None


def _safe_payload(value):
    if isinstance(value, dict):
        return {key: _safe_payload(item) for key, item in value.items()
                if str(key).casefold() not in {"code", "access_token", "authorization", "api_key", "secret"}}
    if isinstance(value, list):
        return [_safe_payload(item) for item in value]
    return value


def _workspace():
    from services import sop_returns_workspace
    return sop_returns_workspace


def _ensure(conn) -> None:
    _workspace().ensure_schema(conn)
    conn.execute(f"""CREATE TABLE IF NOT EXISTS {_EVENTS} (
        event_key TEXT PRIMARY KEY, return_id TEXT NOT NULL, event_at TEXT NOT NULL,
        received_at TEXT NOT NULL, processed_at TEXT)""")


def _state(source: str) -> dict:
    with get_db() as conn:
        if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (_STATE,)).fetchone():
            return {}
        row = conn.execute(f"SELECT * FROM {_STATE} WHERE source=?", (source,)).fetchone()
    return dict(row) if row else {}


def _redo_store() -> str | None:
    # The Redo account belongs to the TDO Shopify store (verified 2026-10-07: a Redo
    # shopifyOrderId resolved only in "tdo"). The env var can still override it.
    return _canonical_store(os.getenv("RETURNS_REDO_SHOPIFY_STORE") or "tdo")


def _record_health(source: str, state: str, *, error: str = "", cursor: str | None = None, metadata: dict | None = None) -> None:
    now = _now()
    with background_sync_context(), get_db(write=True) as conn:
        _ensure(conn)
        conn.execute(f"""INSERT INTO {_STATE}(source,status,last_attempt_at,last_successful_fetch,message,cursor,metadata_json)
            VALUES(?,?,?,?,?,?,?) ON CONFLICT(source) DO UPDATE SET status=excluded.status,
            last_attempt_at=excluded.last_attempt_at,
            last_successful_fetch=COALESCE(excluded.last_successful_fetch,{_STATE}.last_successful_fetch),
            message=excluded.message,cursor=COALESCE(excluded.cursor,{_STATE}.cursor),
            metadata_json=excluded.metadata_json""",
            (source, state, now, now if state == "healthy" else None, error, cursor, json.dumps(metadata or {})))


def _canonical_store(value: str | None) -> str | None:
    if not value or not value.strip():
        return None
    alias = value.strip().casefold()
    aliases = {str(k).casefold(): v for k, v in _mapping("RETURNS_STORE_ALIASES_JSON").items()}
    canonical = aliases.get(alias, alias)
    if not isinstance(canonical, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", canonical):
        return None
    from services.shopify_service import get_store_creds
    try:
        creds = get_store_creds(canonical)
        return str(creds.get("store_name") or canonical).lower()
    except ValueError:
        return None


def credential_inventory() -> dict:
    """Presence only; this never validates tokens or calls any vendor."""
    stores = set()
    for location in {settings.DB_PATH, settings.DATA_DB_PATH}:
        try:
            path = Path(location).resolve()
            if not path.is_file():
                continue
            with sqlite3.connect(path.as_uri() + "?mode=ro", uri=True) as conn:
                stores.update(str(row[0]).lower() for row in conn.execute(
                    "SELECT store_name FROM store_credentials WHERE TRIM(COALESCE(access_token,''))<>'' AND TRIM(COALESCE(shop_domain,''))<>''"))
        except (sqlite3.Error, OSError, ValueError):
            continue
    google = bool(settings.GOOGLE_SERVICE_ACCOUNT_JSON) or Path(settings.GOOGLE_SHEETS_TOKEN_JSON).is_file()
    return {"redo": bool(settings.REDO_API and settings.REDO_STORE_ID),
            "manual": bool(settings.MANUAL_RETURNS_SHEET_URL and google),
            "google_credentials_present": google, "shopify": bool(stores), "shopify_store_count": len(stores),
            "shipstation": bool(settings.SHIPSTATION_API_KEY),
            "freshdesk": bool(settings.FRESHDESK_API_KEY and _freshdesk_domain()),
            "redo_webhook_secret_present": bool(os.getenv("RETURNS_REDO_WEBHOOK_SECRET")),
            "redo_store_mapping_present": bool(_redo_store())}


def _link(source: str, label: str, url: str | None, message: str = "") -> dict:
    safe = _url(url)
    return {"source": source, "label": label, "url": safe,
            "status": "linked" if safe else "missing", "message": message if not safe else ""}


def _replace_link(record: dict, link: dict) -> None:
    record["links"] = [item for item in record.get("links", []) if (item.get("source"), item.get("label")) != (link["source"], link["label"])] + [link]


def apply_record_links(record: dict) -> dict:
    """Apply explicit operator-maintained links; never guess identity from email/SKU."""
    result = copy.deepcopy(record)
    source_key = f"{record['source']}:{record['source_return_id']}"
    mappings = _mapping("RETURNS_RECORD_LINKS_JSON")
    mapping = mappings.get(source_key) or mappings.get(f"{record['source']}:{record.get('provenance', {}).get('provisional_source_id', '')}") or {}
    if mapping and (not isinstance(mapping, dict) or not str(mapping.get("reference") or "").strip()):
        raise ConnectorError("An explicit case mapping must include its source reference")
    provenance = result.setdefault("provenance", {})
    linked = provenance.setdefault("linked_records", {})
    if mapping:
        provenance["link_reference"] = str(mapping["reference"])
        if mapping.get("store"):
            canonical = _canonical_store(str(mapping["store"]))
            if not canonical:
                raise ConnectorError("A mapped return store is not configured")
            result["store_id"] = canonical
        if mapping.get("order_id"):
            identity = _numeric_id(mapping["order_id"])
            if not identity:
                raise ConnectorError("Mapped Shopify order ID must be an exact numeric ID")
            result["order_id"] = identity
        for field in ("shopify_return_ids", "shopify_refund_ids", "freshdesk_ticket_ids", "shipstation_shipment_ids"):
            if field not in mapping:
                continue
            values = mapping[field]
            pattern = r"[A-Za-z0-9_-]{1,120}" if field == "shipstation_shipment_ids" else r"[0-9]+"
            if not isinstance(values, list) or any(not re.fullmatch(pattern, str(value)) for value in values):
                raise ConnectorError("A mapped source record ID is invalid")
            linked[field] = list(dict.fromkeys(str(value) for value in values))
        if mapping.get("replacement_order_id"):
            replacement = _numeric_id(mapping["replacement_order_id"])
            if not replacement:
                raise ConnectorError("Mapped replacement order ID is invalid")
            linked["replacement_order_id"] = replacement
        if mapping.get("redo_return_id"):
            redo_id = str(mapping["redo_return_id"])
            if not re.fullmatch(r"[A-Za-z0-9_-]{1,200}", redo_id):
                raise ConnectorError("Mapped Redo return ID is invalid")
            linked["redo_return_id"] = redo_id
        if "items" in mapping:
            if not isinstance(mapping["items"], list) or not mapping["items"]:
                raise ConnectorError("A mapped return needs its exact returned items")
            existing = {str(item.get("id")): item for item in result.get("items", [])}
            items, seen = [], set()
            for item in mapping["items"]:
                if not isinstance(item, dict):
                    raise ConnectorError("Mapped returned items must be objects")
                line_id, quantity, identity = _numeric_id(item.get("line_item_id")), item.get("quantity"), str(item.get("id") or "")
                if not identity or identity in seen or not line_id or not isinstance(quantity, int) or isinstance(quantity, bool) or quantity < 1:
                    raise ConnectorError("Mapped returned items need unique IDs, exact Shopify lines and positive quantities")
                seen.add(identity)
                items.append({**existing.get(identity, {}), "id": identity, "line_item_id": line_id, "quantity": quantity})
            result["items"] = items
        if result["source"] == "manual" and mapping.get("manual_return_id"):
            immutable = str(mapping["manual_return_id"])
            if not re.fullmatch(r"[A-Za-z0-9_.-]{1,120}", immutable):
                raise ConnectorError("Manual return ID is invalid")
            linked["manual_return_id"] = immutable
            provenance["provisional_source_id"] = record["source_return_id"]
            result["source_return_id"] = f"{provenance['spreadsheet_id']}:{immutable}"
        exact = bool(result.get("store_id") and result.get("order_id") and result.get("items")
                     and all(item.get("line_item_id") and item.get("quantity") for item in result["items"]))
        if mapping.get("authorization_verified") is True and exact and (result["source"] == "redo" or linked.get("manual_return_id")):
            result["identity_verified"] = True
            provenance["identity_evidence_reference"] = str(mapping["reference"])
            provenance["same_authorization_verified"] = mapping.get("same_authorization_verified") is True
            identity_reasons = {"Confirm the Redo store mapping", "Link the exact Shopify order and returned line items",
                                "Confirm an immutable manual return ID, authorization and exact order lines", "Confirm the manual return store"}
            result["review_reasons"] = [reason for reason in result.get("review_reasons", []) if reason not in identity_reasons]
            # Authorization alone has no usable timestamp; the source status
            # stays unknown unless a confirmed milestone is supplied below.
            if result["source"] == "manual":
                result["original_obligation"] = "required"
                if str(result.get("source_status") or "").upper() == "PENDING":
                    result["physical_status"] = "waiting"
        warehouse = mapping.get("warehouse_evidence") or {}
        if warehouse:
            if not isinstance(warehouse, dict) or not warehouse.get("reference"):
                raise ConnectorError("Warehouse evidence needs its source reference")
            for field in ("authorized_at", "warehouse_received_at", "inspected_at", "approved_at"):
                if warehouse.get(field):
                    timestamp = _iso(warehouse[field])
                    if not timestamp or timestamp > _now():
                        raise ConnectorError("Warehouse milestones must be confirmed timestamps with a timezone")
                    result.setdefault("milestones", {})[field] = timestamp
            if warehouse.get("original_obligation") in {"waived", "resolved"}:
                if not warehouse.get("reason"):
                    raise ConnectorError("A waived or resolved return obligation needs its evidence reason")
                result["original_obligation"] = warehouse["original_obligation"]
            provenance["warehouse"] = {**warehouse, "observed_at": _now()}
        money = mapping.get("money_evidence") or {}
        if money:
            if not isinstance(money, dict) or not money.get("reference") or not re.fullmatch(r"[A-Z]{3}", str(money.get("currency") or "")):
                raise ConnectorError("Money evidence needs a source reference and currency")
            result.setdefault("money", {}).update(currency=money["currency"], deductions_known=money.get("deductions_known") is True)
            for field in ("already_net_minor", "refundable_tax_minor", "refundable_shipping_minor", "adjustment_minor"):
                if field in money:
                    value = money[field]
                    if not isinstance(value, int) or isinstance(value, bool) or (value < 0 and field != "adjustment_minor"):
                        raise ConnectorError("Mapped amounts must use integer minor units")
                    result["money"][field] = value
            result["money"]["net_basis_verified"] = money.get("net_basis_verified") is True
            fees = []
            if not isinstance(money.get("fees", []), list):
                raise ConnectorError("Fee evidence must be a list")
            for fee in money.get("fees", []):
                if not isinstance(fee, dict) or not fee.get("id") or not isinstance(fee.get("amount_minor"), int) or isinstance(fee.get("amount_minor"), bool) or fee["amount_minor"] < 0:
                    raise ConnectorError("Fee evidence needs a source ID and nonnegative minor amount")
                if fee.get("payer") not in {"customer", "merchant", "unknown"} or type(fee.get("approved")) is not bool:
                    raise ConnectorError("Fee evidence must identify its payer and explicit approval")
                fees.append({**fee, "id": f"approved:{fee['id']}", "source": "approved_evidence", "currency": money["currency"]})
            result["fees"] = fees
            provenance["money_evidence"] = {"reference": str(money["reference"]), "observed_at": _now()}
        if "outcomes" in mapping:
            if not isinstance(mapping["outcomes"], list):
                raise ConnectorError("Expected resolution allocations must be a list")
            expected, seen = [], set()
            for outcome in mapping["outcomes"]:
                if not isinstance(outcome, dict):
                    raise ConnectorError("Expected resolution allocations must be objects")
                kind, amount, currency = outcome.get("type"), outcome.get("expected_minor"), outcome.get("currency")
                if kind not in {"refund", "store_credit", "exchange", "no_action"} or kind in seen or not isinstance(amount, int) or isinstance(amount, bool) or amount < 0 or not re.fullmatch(r"[A-Z]{3}", str(currency or "")):
                    raise ConnectorError("Expected allocations need resolution type, nonnegative minor amount and currency")
                seen.add(kind)
                expected.append({"id": f"requested:{kind}", "type": kind, "expected_minor": amount, "currency": currency,
                                 "verified": False, "status": "pending_verification", "source": "approved_evidence"})
            result["outcomes"] = expected
            result["resolution_types"] = list(dict.fromkeys(outcome["type"] for outcome in expected))
            provenance["resolution_evidence"] = {"reference": str(mapping["reference"])}
            result["review_reasons"] = [reason for reason in result.get("review_reasons", []) if reason != "Confirm the required resolution"]
        decision = mapping.get("decision_evidence") or {}
        if decision:
            if not isinstance(decision, dict) or not decision.get("reference") or not str(decision.get("reason") or "").strip():
                raise ConnectorError("A no-action/cancellation decision requires a source reference and reason")
            if decision.get("cancellation_verified") is True:
                result.update(cancellation_verified=True, cancellation_reason=str(decision["reason"]))
            if decision.get("no_action_verified") is True:
                result["outcomes"] = [item for item in result.get("outcomes", []) if item.get("type") != "no_action"] + [
                    {"id": "requested:no_action", "type": "no_action", "verified": True, "status": "verified",
                     "source": "approved_evidence", "source_id": str(decision["reference"]), "reason": str(decision["reason"]), "occurred_at": _iso(decision.get("occurred_at"))}]
                if not result.get("resolution_types"):
                    result["resolution_types"] = ["no_action"]
            provenance["decision"] = copy.deepcopy(decision)
        if mapping.get("deadlines"):
            if not isinstance(mapping["deadlines"], dict):
                raise ConnectorError("Configured return deadlines must be an object")
            for clock, value in mapping["deadlines"].items():
                timestamp = _iso(value)
                if clock not in {"customer", "transit", "inspection", "resolution", "reply"} or not timestamp:
                    raise ConnectorError("Configured return deadlines need a supported clock and timezone")
                result.setdefault("deadlines", {})[clock] = timestamp
    policy = _mapping("RETURNS_DEADLINE_POLICIES_JSON").get(str(result.get("store_id") or ""), {})
    if policy:
        result["deadlines"] = {**_workspace().derive_deadlines(result.get("milestones", {}), policy), **result.get("deadlines", {})}
    # Only exact URLs for this already-configured Freshdesk account count as
    # explicit links. A customer email or a ticket-like number never does.
    domain = _freshdesk_domain()
    if domain:
        ticket_ids = set(linked.get("freshdesk_ticket_ids", []))
        for note in result.get("source_notes", []):
            for candidate in re.findall(r"https://[^\s<>\"']+", str(note.get("body") or "")):
                try:
                    parsed = urlparse(candidate.rstrip(".,);"))
                except ValueError:
                    continue
                match = re.fullmatch(r"/a/tickets/([0-9]+)/?", parsed.path)
                if parsed.hostname == domain and match and not parsed.username and not parsed.password:
                    ticket_ids.add(match[1])
        if ticket_ids:
            linked["freshdesk_ticket_ids"] = sorted(ticket_ids)
    return result


def apply_source_owners(records: list[dict]) -> list[dict]:
    """Map only one exact active directory name; source imports never override app work."""
    named = [record for record in records if str(record.get("source_owner") or "").strip()]
    if not named:
        return records
    try:
        directory = _workspace().assignees()
    except Exception:
        directory = {"users": [], "teams": []}
    users = directory.get("users", [])
    for record in named:
        owner = str(record["source_owner"]).strip().casefold()
        matches = [user for user in users if str(user.get("name") or "").strip().casefold() == owner]
        if len(matches) == 1:
            user = matches[0]
            record.update(source_owner_id=user["id"], source_owner_name=user["name"], source_owner_team=user.get("department_name") or user.get("team"))
        else:
            record.update(source_owner_id=None, source_owner_name=None, source_owner_team=None)
            record.setdefault("review_reasons", []).append("Match the imported owner to one active dashboard user")
    return records


def _redo_money(ret: dict, items: list[dict]) -> tuple[dict, list[dict]]:
    """Expected value from Redo's own totals (Shopify evidence later upgrades it to Verified).

    Merchandise = sum of item value paid excluding tax (product value + adjustment).
    Customer deduction = Redo's return shipping fee. Label cost is a merchant cost, shown separately.
    """
    unknown = {"gross_minor": None, "currency": None, "deductions_known": False, "state": "Unknown"}
    currencies = {item["currency"] for item in items}
    if not items or None in currencies or len(currencies) != 1 or any(item["paid_minor"] is None for item in items):
        return unknown, []
    currency = currencies.pop()
    totals = ret.get("totals") or {}
    fees = []
    for key, label, payer in (("shippingFee", "Return shipping fee", "customer"), ("labelCost", "Return label cost", "merchant")):
        amount, fee_currency = _money(totals.get(key))
        if amount and amount > 0 and fee_currency == currency:
            fees.append({"id": f"redo:{key}", "label": label, "payer": payer, "approved": payer == "customer",
                         "amount_minor": amount, "currency": currency, "source": "redo"})
    return {"gross_minor": sum(item["paid_minor"] for item in items), "currency": currency,
            "deductions_known": True, "state": "Expected"}, fees


def normalize_redo(ret: dict, orders: list[dict], store: str | None, observed_at: str) -> dict:
    """Retain portal evidence without assuming a source completion means settlement."""
    return_id = str(ret.get("id") or "")
    if not return_id:
        raise ConnectorError("Redo return is missing its immutable ID")
    related = ret.get("order") or {}
    order = ret.get("_source_order") or next((item for item in orders if str(item.get("id")) == str(related.get("id"))), {})
    if not isinstance(order, dict) or (order.get("id") and related.get("id") and str(order["id"]) != str(related["id"])):
        raise ConnectorError("Redo order detail does not match the return's order")
    external_id = _numeric_id(order.get("externalId"))
    if not external_id:
        candidates = {_numeric_id(value) for value in ret.get("shopifyOrderIds", [])} - {None}
        if len(candidates) == 1:
            external_id = next(iter(candidates))
    line_map = {str(item.get("id")): item for item in order.get("items", []) if item.get("id")}
    items = []
    for index, item in enumerate(ret.get("items") or []):
        original = line_map.get(str((item.get("orderItem") or {}).get("id")), {})
        quantity = item.get("quantity")
        value_minor, value_currency = _money(item.get("productValueNoTaxNoAdjustment"))
        adjustment_minor = _signed_minor(item.get("productAdjustment"))  # discounts arrive negative, e.g. "-40.00"
        paid_minor = value_minor + adjustment_minor if value_minor is not None and adjustment_minor is not None else None
        items.append({"id": str(item.get("id") or f"unidentified:{index}"), "source_item_id": item.get("id"),
                      "line_item_id": _numeric_id((item.get("orderItem") or {}).get("line_item_id") or original.get("externalId")),
                      "sku": item.get("sku") or (original.get("variant") or {}).get("sku") or "",
                      "description": (original.get("product") or {}).get("name") or item.get("sku") or "Returned item",
                      "quantity": quantity if isinstance(quantity, int) and not isinstance(quantity, bool) and quantity > 0 else None,
                      "reason": item.get("reason"), "paid_minor": paid_minor, "currency": value_currency if paid_minor is not None else None})
    methods = [value for value in ret.get("compensationMethods", []) if value in {"refund", "store_credit", "exchange"}]
    outcomes = []
    for method in dict.fromkeys(methods):
        amount, currency = _money((ret.get("totals") or {}).get({"store_credit": "storeCredit"}.get(method, method)))
        outcomes.append({"id": f"requested:{method}", "type": method, "expected_minor": amount,
                         "verified_minor": None, "currency": currency, "verified": False, "status": "pending_verification", "source": "redo"})
    shipments, delivered = [], []
    raw_shipments = ret.get("shipments") or ([ret["shipment"]] if ret.get("shipment") else [])
    for index, shipment in enumerate(raw_shipments):
        delivery = _iso(shipment.get("deliveredAt"))
        if delivery:
            delivered.append(delivery)
        shipments.append({"id": str(shipment.get("shipmentGroupId") or f"redo:{return_id}:{index}"), "kind": "original",
                          "carrier": shipment.get("carrier"), "tracking_number": shipment.get("tracker"),
                          "tracking_url": _url(shipment.get("trackingUrl")), "status": shipment.get("status"),
                          "delivered_at": delivery, "source": "redo"})
    status = str(ret.get("status") or "unknown").lower()
    physical = {"open": "waiting", "in_transit": "in_transit", "delivered": "delivered"}.get(status, "unknown")
    if raw_shipments and len(delivered) == len(raw_shipments):
        physical = "delivered"
    review = []
    if not store:
        review.append("Confirm the Redo store mapping")
    if not external_id or not items or any(not item["line_item_id"] or not item["quantity"] for item in items):
        review.append("Link the exact Shopify order and returned line items")
    if status in {"pre_shipment", "needs_review", "in_review", "flagged", "rejected", "deleted"}:
        review.append("Review portal authorization or conflicting source status")
    if not methods:
        review.append("Confirm the required resolution")
    shopify_return_ids = [_numeric_id(link.get("value")) for link in ret.get("externalReturnIds", []) if link.get("provider") == "shopify"]
    provenance = {"redo": {"observed_at": observed_at, "source_updated_at": ret.get("updatedAt")},
                  "linked_records": {"shopify_return_ids": [value for value in shopify_return_ids if value],
                                     "replacement_order_id": _numeric_id(((ret.get("exchange") or {}).get("order") or {}).get("externalId"))}}
    record_url = os.getenv("RETURNS_REDO_RECORD_URL_TEMPLATE", "")
    record_url = record_url.replace("{return_id}", quote(return_id, safe="")) if "{return_id}" in record_url else None
    money, fees = _redo_money(ret, items)
    return {"source": "redo", "source_return_id": return_id, "store_id": store, "order_id": external_id,
            "order_number": str(related.get("name") or order.get("name") or ""),
            "requested_at": _iso(ret.get("createdAt")), "source_updated_at": _iso(ret.get("updatedAt")),
            "observed_at": observed_at, "source_status": status, "identity_verified": bool(store and external_id and items and all(item["line_item_id"] and item["quantity"] for item in items)),
            "review_reasons": review, "resolution_types": list(dict.fromkeys(methods)), "original_obligation": "required",
            "physical_status": physical, "milestones": {"carrier_delivered_at": max(delivered) if raw_shipments and len(delivered) == len(raw_shipments) else None},
            "deadlines": {}, "money": money, "items": items, "fees": fees, "shipments": shipments, "outcomes": outcomes,
            "links": [_link("redo", "Open in Redo", record_url, "Link the verified Redo record")],
            "source_notes": [{"id": f"redo:{index}", "body": note.get("message", ""), "source": "redo", "author_name": None, "created_at": None}
                             for index, note in enumerate(ret.get("notes") or []) if note.get("message")],
            "provenance": provenance, "raw_payload": _safe_payload(ret)}


def normalize_manual(snapshot: dict, stores: dict[str, str | None], observed_at: str) -> list[dict]:
    """A:I has no immutable return ID: retain separate provisional, reviewable rows."""
    records, counts = [], Counter()
    for entry in snapshot["rows"]:
        cells = [str(value).strip() for value in entry["values"]] + [""] * 9
        # Owner, resolution choice, status, tracking and notes change during work.
        # They must not produce another case. This remains a provisional intake
        # candidate, not proof that same-order rows share an authorization.
        fingerprint = hashlib.sha256(json.dumps([cells[index] for index in (0, 3, 4, 5)], ensure_ascii=False).encode()).hexdigest()
        counts[fingerprint] += 1
        source_id = f"{snapshot['spreadsheet_id']}:provisional:{fingerprint}:{counts[fingerprint]}"
        store = stores.get(cells[4])
        method = {"refund": "refund", "exchange": "exchange", "store credit": "store_credit", "no action needed": "no_action"}.get(cells[2].lower())
        sheet_url = f"https://docs.google.com/spreadsheets/d/{snapshot['spreadsheet_id']}/edit#gid={snapshot['gid']}&range=A{entry['sheet_row']}:I{entry['sheet_row']}"
        records.append({"source": "manual", "source_return_id": source_id, "store_id": store, "order_id": None,
                        "order_number": cells[3], "source_status": cells[6], "source_owner": cells[1],
                        "requested_at": None, "source_updated_at": None, "observed_at": observed_at,
                        "identity_verified": False, "review_reasons": ["Confirm an immutable manual return ID, authorization and exact order lines"] + ([] if store else ["Confirm the manual return store"]),
                        "resolution_types": [method] if method else [], "original_obligation": "unknown", "physical_status": "unknown",
                        "money": {"gross_minor": None, "currency": None, "deductions_known": False, "state": "Unknown"},
                        "items": [{"id": "intake", "description": cells[5], "quantity": None, "paid_minor": None}],
                        "outcomes": [{"id": f"requested:{method}", "type": method, "verified": False, "expected_minor": None,
                                      "status": "pending_verification", "source": "manual"}] if method else [],
                        "links": [_link("manual", "Open manual sheet row", sheet_url)],
                        # Sheet column H holds the return's tracking or label URL; the Shipment tab shows it.
                        "shipments": [{"id": f"manual:{entry['sheet_row']}:label", "kind": "original", "carrier": None, "tracking_number": None,
                                       "tracking_url": _url(cells[7]), "status": "unknown", "source": "manual"}] if _url(cells[7]) else [],
                        "source_notes": [{"id": "intake-note", "body": cells[8], "source": "manual", "author_name": None, "created_at": None}] if cells[8] else [],
                        "provenance": {"spreadsheet_id": snapshot["spreadsheet_id"], "manual": {"spreadsheet_id": snapshot["spreadsheet_id"], "gid": snapshot["gid"], "sheet_row": entry["sheet_row"],
                                                   "request_date_raw": cells[0], "tracking_or_label_url": _url(cells[7]), "fingerprint": fingerprint, "observed_at": observed_at}},
                        "raw_payload": {"headers": snapshot["headers"], "values": cells[:9]}})
    for record in records:
        if counts[record["provenance"]["manual"]["fingerprint"]] > 1:
            record["review_reasons"].append("Multiple identical intake candidates require separate immutable IDs before assigning their evidence")
    return records


_ORDER_QUERY = """query ReturnsOrder($id: ID!, $after: String) {
  shop { name }
  order(id: $id) { id name currencyCode
    lineItems(first: 250, after: $after) { nodes { id sku quantity originalTotalSet { shopMoney { amount currencyCode } }
      discountAllocations { allocatedAmountSet { shopMoney { amount currencyCode } } } }
      pageInfo { hasNextPage endCursor } }
    refunds { id createdAt return { id }
      refundLineItems(first: 250) { nodes { quantity lineItem { id } } pageInfo { hasNextPage } }
      transactions(first: 250) { nodes { id kind status gateway processedAt amountSet { shopMoney { amount currencyCode } } }
        pageInfo { hasNextPage } } }
  }
}"""


def _graphql(store: str, query: str, variables: dict) -> dict:
    from services.shopify_service import get_creds_with_valid_token, _post_graphql_with_retry
    creds = get_creds_with_valid_token(store)
    domain = str(creds.get("shop_domain") or "")
    version = os.getenv("RETURNS_SHOPIFY_API_VERSION", "2026-01")
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]*\.myshopify\.com", domain) or not re.fullmatch(r"20\d{2}-(01|04|07|10)", version):
        raise ConnectorError("Shopify store domain or pinned API version needs configuration")
    if not creds.get("access_token"):
        raise ConnectorError("Shopify credentials are not connected")
    response = _post_graphql_with_retry(f"https://{domain}/admin/api/{version}/graphql.json",
        {"X-Shopify-Access-Token": creds["access_token"], "Content-Type": "application/json"},
        {"query": query, "variables": variables}, context="returns read")
    if response is None:
        raise ConnectorError("Shopify evidence refresh failed")
    payload = response.json()
    if payload.get("errors") or not isinstance(payload.get("data"), dict):
        raise ConnectorError("Shopify evidence is unavailable; check order access and API scopes")
    return payload["data"]


def fetch_shopify_order(store: str, order_id: str) -> dict:
    identifier = _numeric_id(order_id)
    if not identifier:
        raise ConnectorError("Link an exact Shopify order ID")
    after, seen, lines, result = None, set(), [], None
    for _ in range(100):
        response = _graphql(store, _ORDER_QUERY, {"id": f"gid://shopify/Order/{identifier}", "after": after})
        data = response.get("order")
        if not isinstance(data, dict) or _numeric_id(data.get("id")) != identifier:
            raise ConnectorError("Shopify order was not found in the linked store")
        result = data
        shop_name = (response.get("shop") or {}).get("name")
        if isinstance(shop_name, str) and shop_name.strip():
            result["_store_name"] = shop_name.strip()
        connection = data.get("lineItems") or {}
        lines.extend(connection.get("nodes") or [])
        page = connection.get("pageInfo") or {}
        if not page.get("hasNextPage"):
            result["lineItems"] = {"nodes": lines}
            return result
        after = page.get("endCursor")
        if not after or after in seen:
            raise ConnectorError("Shopify returned incomplete order line pagination")
        seen.add(after)
    raise ConnectorError("Shopify order line pagination limit reached")


def apply_shopify_evidence(record: dict, order: dict, observed_at: str) -> dict:
    result = copy.deepcopy(record)
    if _numeric_id(order.get("id")) != _numeric_id(record.get("order_id")):
        raise ConnectorError("Shopify order identity does not match the return")
    currency = order.get("currencyCode")
    if isinstance(order.get("_store_name"), str) and order["_store_name"].strip():
        result["store_name"] = order["_store_name"].strip()
    lines = {_numeric_id(line.get("id")): line for line in (order.get("lineItems") or {}).get("nodes", [])}
    paid, quantities, paid_lines = [], Counter(), {}
    line_review_reason = "Verify the returned quantities and paid line items in Shopify"
    for item in result.get("items", []):
        identity = _numeric_id(item.get("line_item_id"))
        quantity = item.get("quantity")
        line = lines.get(identity)
        if not line or not isinstance(quantity, int) or quantity <= 0 or quantity > line.get("quantity", 0):
            continue
        original, unit = _money((line.get("originalTotalSet") or {}).get("shopMoney"))
        discounts = [_money((allocation.get("allocatedAmountSet") or {}).get("shopMoney")) for allocation in line.get("discountAllocations", [])]
        if original is None or unit != currency or any(amount is None or code != currency for amount, code in discounts):
            continue
        net = original - sum(amount for amount, _ in discounts)
        if net < 0:
            continue
        amount = int((Decimal(net) * quantity / line["quantity"]).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
        item.update(paid_minor=amount, currency=currency)
        paid.append(amount)
        quantities[identity] += quantity
        paid_lines.setdefault(identity, {"net": net, "items": []})["items"].append(item)
    if len(paid) == len(result.get("items", [])) and paid and all(quantities[key] <= lines[key]["quantity"] for key in quantities):
        # Round once per returned order line so split return items do not lose
        # or manufacture cents compared with their combined returned quantity.
        total = 0
        for identity, allocation in paid_lines.items():
            allocated = int((Decimal(allocation["net"]) * quantities[identity] / lines[identity]["quantity"]).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
            allocation["items"][-1]["paid_minor"] += allocated - sum(item["paid_minor"] for item in allocation["items"])
            total += allocated
        result.setdefault("money", {}).update(gross_minor=total, currency=currency, state="Expected")
        # A later complete source snapshot resolves this connector's missing-line
        # warning. Unrelated authorization, warehouse and settlement reviews stay.
        result["review_reasons"] = [reason for reason in result.get("review_reasons", []) if reason != line_review_reason]
    else:
        result.setdefault("money", {}).update(gross_minor=None, state="Unknown")
        result["review_reasons"] = list(dict.fromkeys([*result.get("review_reasons", []), line_review_reason]))
    linked = result.setdefault("provenance", {}).get("linked_records") or {}
    return_ids = {_numeric_id(value) for value in linked.get("shopify_return_ids", [])} - {None}
    refund_ids = {_numeric_id(value) for value in linked.get("shopify_refund_ids", [])} - {None}
    credit_gateways = {str(value).casefold() for value in _mapping("RETURNS_CREDIT_GATEWAYS_JSON").get(str(record.get("store_id")), [])}
    verified = {"refund": 0, "store_credit": 0}
    transactions = {"refund": [], "store_credit": []}
    seen_transactions = set()
    seen_refunds, covered_quantities = set(), Counter()
    for refund in order.get("refunds") or []:
        refund_id = refund.get("id")
        if not refund_id or refund_id in seen_refunds:
            continue
        seen_refunds.add(refund_id)
        if _numeric_id((refund.get("return") or {}).get("id")) not in return_ids and _numeric_id(refund.get("id")) not in refund_ids:
            continue
        returned = refund.get("refundLineItems") or {}
        payment = refund.get("transactions") or {}
        if (returned.get("pageInfo") or {}).get("hasNextPage") or (payment.get("pageInfo") or {}).get("hasNextPage"):
            raise ConnectorError("Shopify refund evidence is paginated; review the full source record")
        refund_quantities = Counter()
        for item in returned.get("nodes", []):
            refund_quantities[_numeric_id((item.get("lineItem") or {}).get("id"))] += item.get("quantity", 0)
        # A transaction may cover unrelated lines: do not allocate an order-level
        # amount to one case without exact authorized item quantities.
        if not quantities or not refund_quantities or any(key not in quantities or not isinstance(value, int) or value <= 0 or value > quantities[key] for key, value in refund_quantities.items()):
            continue
        if any(covered_quantities[key] + value > quantities[key] for key, value in refund_quantities.items()):
            result.setdefault("review_reasons", []).append("Refunded quantities exceed this return's selected items")
            continue
        has_payment = False
        for transaction in payment.get("nodes", []):
            tid = transaction.get("id")
            if not tid or tid in seen_transactions or transaction.get("kind") != "REFUND" or transaction.get("status") != "SUCCESS":
                continue
            seen_transactions.add(tid)
            amount, code = _money((transaction.get("amountSet") or {}).get("shopMoney"))
            gateway = str(transaction.get("gateway") or "").casefold()
            if amount is None or code != currency or not gateway:
                continue
            if gateway in credit_gateways:
                kind = "store_credit"
            elif "credit" in gateway or "gift" in gateway or gateway == "manual":
                continue  # Never classify an unknown credit/manual gateway as cash.
            else:
                kind = "refund"
            verified[kind] += amount
            has_payment = True
            transactions[kind].append({"id": tid, "refund_id": refund.get("id"), "amount_minor": amount, "currency": code,
                                       "status": "SUCCESS", "occurred_at": _iso(transaction.get("processedAt"))})
        if has_payment:
            covered_quantities.update(refund_quantities)
    for outcome in result.get("outcomes", []):
        kind = outcome.get("type")
        if kind not in verified or not transactions[kind]:
            continue
        expected = outcome.get("expected_minor")
        outcome.update(verified_minor=verified[kind], verified=True, source="shopify", status="success",
                       occurred_at=max((item["occurred_at"] for item in transactions[kind] if item["occurred_at"]), default=None),
                       source_id=",".join(item["id"] for item in transactions[kind]))
        if isinstance(expected, int) and verified[kind] > expected:
            result.setdefault("review_reasons", []).append("Verified settlement exceeds this case's expected amount")
    result["provenance"]["shopify"] = {"observed_at": observed_at, "order_id": order["id"], "transactions": transactions}
    return result


def _freshdesk_domain() -> str | None:
    domain = str(settings.FRESHDESK_DOMAIN or "").removeprefix("https://").rstrip("/")
    return domain if re.fullmatch(r"[A-Za-z0-9-]+\.freshdesk\.com", domain) else None


def fetch_linked_ticket(ticket_id: str) -> dict:
    from services.freshdesk_service import _get
    if not re.fullmatch(r"[0-9]+", str(ticket_id)) or not _freshdesk_domain():
        raise ConnectorError("Freshdesk record identity or domain is invalid")
    ticket = _get(f"/api/v2/tickets/{ticket_id}")
    if not isinstance(ticket, dict) or str(ticket.get("id")) != str(ticket_id):
        raise ConnectorError("Freshdesk ticket does not match its explicit link")
    messages, seen = [], set()
    for page in range(1, 101):
        batch = _get(f"/api/v2/tickets/{ticket_id}/conversations", {"per_page": 100, "page": page})
        if not isinstance(batch, list):
            raise ConnectorError("Freshdesk returned invalid conversation evidence")
        for item in batch:
            if not isinstance(item, dict) or item.get("id") is None or str(item["id"]) in seen:
                raise ConnectorError("Freshdesk conversation pagination repeated or omitted an ID")
            seen.add(str(item["id"]))
            messages.append({key: item.get(key) for key in ("id", "body_text", "created_at", "incoming", "private", "user_id", "source")})
        if len(batch) < 100:
            return {"id": ticket["id"], "status": ticket.get("status"), "responder_id": ticket.get("responder_id"),
                    "requester_id": ticket.get("requester_id"), "group_id": ticket.get("group_id"),
                    "updated_at": ticket.get("updated_at"), "conversations": messages}
    raise ConnectorError("Freshdesk conversation pagination limit reached")


def _persist(records: list[dict]) -> int:
    # One write transaction per batch (an import page), not per record.
    if not records:
        return 0
    workspace = _workspace()
    with background_sync_context(), get_db(write=True) as conn:
        for record in records:
            workspace.upsert_case(conn, record)
    return len(records)


def _preserve_enrichment(record: dict, previous: dict | None) -> dict:
    if not previous:
        return record
    result = copy.deepcopy(record)
    if not result.get("store_name") and previous.get("store_name"):
        result["store_name"] = previous["store_name"]
    previous_provenance = previous.get("provenance", {})
    incoming_provenance = result.get("provenance", {})
    result["deadlines"] = {**previous.get("deadlines", {}), **result.get("deadlines", {})}
    # Ordinary intake refreshes cannot retract separately approved decisions or
    # fee snapshots. Those change only through their own referenced evidence.
    if previous_provenance.get("money_evidence") and not incoming_provenance.get("money_evidence"):
        result["fees"] = copy.deepcopy(previous.get("fees", []))
        for key in ("deductions_known", "already_net_minor", "net_basis_verified", "refundable_tax_minor", "refundable_shipping_minor", "adjustment_minor"):
            if key in previous.get("money", {}):
                result.setdefault("money", {})[key] = previous["money"][key]
    if previous_provenance.get("warehouse") and not incoming_provenance.get("warehouse"):
        if previous.get("original_obligation") in {"waived", "resolved"}:
            result["original_obligation"] = previous["original_obligation"]
    if previous_provenance.get("decision") and not incoming_provenance.get("decision"):
        for key in ("cancellation_verified", "cancellation_reason"):
            if key in previous:
                result[key] = previous[key]
    # Vendor intake is authoritative for its own fields, not for Shopify prices
    # or facts collected by the other connectors.
    if previous.get("provenance", {}).get("shopify"):
        old_items = {str(item.get("id")): item for item in previous.get("items", [])}
        unchanged = len(old_items) == len(result.get("items", [])) and all(
            item.get("quantity") == old_items.get(str(item.get("id")), {}).get("quantity") for item in result.get("items", []))
        if unchanged:
            incoming, old_money = result.get("money", {}), previous.get("money", {})
            combined = {**old_money, **incoming}
            for key in ("gross_minor", "currency", "state"):
                if incoming.get(key) in {None, "Unknown"}:
                    combined[key] = old_money.get(key)
            if previous.get("provenance", {}).get("money_evidence") and not result.get("provenance", {}).get("money_evidence"):
                for key in ("deductions_known", "already_net_minor", "net_basis_verified", "refundable_tax_minor", "refundable_shipping_minor", "adjustment_minor"):
                    if key in old_money:
                        combined[key] = old_money[key]
            result["money"] = combined
        else:
            result.setdefault("review_reasons", []).append("Returned items changed; reverify their value and settlement")
        for item in result.get("items", []):
            old = old_items.get(str(item.get("id")), {})
            if item.get("quantity") == old.get("quantity") and item.get("line_item_id") in {None, old.get("line_item_id")}:
                for key in ("paid_minor", "currency", "line_item_id"):
                    if old.get(key) is not None:
                        item[key] = old[key]
    for key in ("shopify", "shipstation", "freshdesk"):
        if key in previous.get("provenance", {}):
            result.setdefault("provenance", {})[key] = copy.deepcopy(previous["provenance"][key])
    result.setdefault("provenance", {})["linked_records"] = {
        **(previous.get("provenance", {}).get("linked_records") or {}),
        **{key: value for key, value in (result.get("provenance", {}).get("linked_records") or {}).items() if value},
    }
    if not result.get("order_id"):
        result["order_id"] = previous.get("order_id")
    return result


def _records(open_only: bool = False) -> list[dict]:
    with get_db() as conn:
        if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sop_return_cases'").fetchone():
            return []
        return _workspace().list_source_records(conn, open_only=open_only)


def _manual_location() -> tuple[str, int]:
    parsed = urlparse(str(settings.MANUAL_RETURNS_SHEET_URL or ""))
    match = re.fullmatch(r"/spreadsheets/d/([A-Za-z0-9_-]+)/.*", parsed.path)
    gid = parse_qs(parsed.query).get("gid", parse_qs(parsed.fragment).get("gid", [""]))[0]
    if parsed.hostname != "docs.google.com" or not match or gid != "96362075":
        raise ConnectorError("Configure the MANUAL RETURNS sheet at gid 96362075")
    return match.group(1), int(gid)


def _bootstrap_redo_cache() -> int:
    """Expose previously imported return detail before depending on live Redo.

    Cache observations retain their original timestamp and never advance source
    health/cursors. Existing normalized cases own all subsequent evidence/work.
    """
    with get_db() as conn:
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(redo_return_orders)")}
        if not {"order_id", "raw_json", "synced_at"} <= columns:
            return 0
        rows = conn.execute("""SELECT order_id,raw_json,synced_at FROM redo_return_orders
            WHERE raw_json IS NOT NULL AND order_id NOT IN (
                SELECT source_return_id FROM sop_return_cases WHERE source='redo')""").fetchall()
    if not rows:
        return 0
    store = _redo_store()
    records = []
    for row in rows:
        try:
            payload = json.loads(row["raw_json"])
            observed = _iso(row["synced_at"])
            # Legacy order summaries are not immutable return authorizations.
            if (not isinstance(payload, dict) or not isinstance(payload.get("id"), str)
                    or payload["id"] != row["order_id"] or not isinstance(payload.get("order"), dict)
                    or not payload["order"].get("id") or not isinstance(payload.get("items"), list)
                    or not observed or not _iso(payload.get("createdAt")) or not _iso(payload.get("updatedAt"))):
                continue
            record = normalize_redo(payload, [], store, observed)
        except (ValueError, TypeError, AttributeError, OverflowError):
            continue
        records.append((payload["id"], apply_record_links(record)))
    count = 0
    workspace = _workspace()
    # One write transaction for the whole bootstrap (was one per row).
    with background_sync_context(), get_db(write=True) as conn:
        for return_id, record in records:
            # Recheck inside the transaction in case a webhook/import
            # populated the case while its cached detail was being normalized.
            if conn.execute("SELECT 1 FROM sop_return_cases WHERE source='redo' AND source_return_id=?", (return_id,)).fetchone():
                continue
            workspace.upsert_case(conn, record)
            count += 1
    return count


def _redo_import(force: bool) -> int:
    previous = _state("redo")
    cursor = _iso(previous.get("cursor"))
    # Cases saved before the store was known are stuck in "Confirm the Redo store mapping";
    # the first run after the store becomes known re-reads everything once to fix them.
    # Same for cases saved before Redo money was mapped (they show "No known value").
    meta = json.loads(previous.get("metadata_json") or "{}")
    if not (meta.get("store_mapped") and meta.get("money_mapped")) and _redo_store():
        force = True
    since = (datetime.fromisoformat(cursor) - timedelta(minutes=5)).isoformat() if cursor and not force else None
    observed = _now()
    store = _redo_store()
    previous_records = {record["source_return_id"]: record for record in _records() if record.get("source") == "redo"}
    count = 0

    def save_page(orders: list[dict], returns: list[dict]) -> None:
        # The list response already carries every return field plus its orders;
        # per-return detail calls (~1.2s each) stay for webhooks/reconciliation.
        nonlocal count
        redo._upsert_redo_orders({"orders": orders, "returns": returns}, replace_all=False)
        count += _persist([_preserve_enrichment(apply_record_links(normalize_redo(item, orders, store, observed)),
                                                previous_records.get(str(item["id"]))) for item in returns])

    # Pages are saved as they arrive; the cursor only advances after a complete
    # pass, so an interrupted import is retried without losing saved pages.
    try:
        redo.fetch_all_redo_orders(since, on_page=save_page)
    except Exception as exc:
        status = getattr(getattr(exc, "response", None), "status_code", None) or 0
        if status < 500 or not count:
            raise
        # Live 2026-10-07: Redo deterministically returns HTTP 500 on one page of the full
        # history ("Could not find returnable item totals") for a corrupt old record, and
        # the next-page cursor is only in that failed response. Keep the pages saved so far
        # and continue incrementally instead of restarting the full history every 5 minutes.
        logger.warning("[Returns] Redo history stopped at an upstream HTTP %s after %d returns", status, count)
        _record_health("redo", "partial", cursor=observed, metadata={"records": count, "store_mapped": bool(store), "money_mapped": True},
                       error=f"Redo could not load part of its oldest history (HTTP {status}); {count} returns imported, new changes sync normally.")
        return count
    _record_health("redo", "healthy", cursor=observed, metadata={"records": count, "store_mapped": bool(store), "money_mapped": True})
    return count


def _manual_import() -> int:
    spreadsheet, gid = _manual_location()
    snapshot = manual.read_intake_snapshot(spreadsheet, gid)
    stores = {str(item["values"][4]).strip() for item in snapshot["rows"] if len(item["values"]) > 4}
    previous = {record["source_return_id"]: record for record in _records() if record.get("source") == "manual"}
    mapped = [apply_record_links(record) for record in normalize_manual(snapshot, {store: _canonical_store(store) for store in stores}, _now())]
    normalized = [_preserve_enrichment(record, previous.get(record["source_return_id"])) for record in mapped]
    count = _persist(apply_source_owners(normalized))
    _record_health("manual", "healthy", metadata={"records": count, "provisional_identity_count": count})
    return count


def _existing_redo_record(return_id: str) -> dict | None:
    """One saved Redo case. The webhook used to load every return to find it."""
    with get_db() as conn:
        _ensure(conn)
        rows = conn.execute(
            "SELECT id, record_json FROM sop_return_cases WHERE source='redo' AND source_return_id=?",
            (return_id,),
        ).fetchall()
        for row in rows:
            try:
                record = json.loads(row["record_json"])
            except (TypeError, ValueError):
                continue
            if record.get("merged_into"):
                continue
            return _workspace().load_source_record(conn, row["id"])
    return None


def enqueue_redo_refresh(return_id: str) -> None:
    _redo_refresh_executor.submit(refresh_redo_return, return_id)


def refresh_redo_return(return_id: str) -> dict:
    observed = _now()
    ret = redo.fetch_redo_return(return_id)
    # Detail responses can omit order metadata. Merge with saved explicit order
    # linkage rather than misinterpreting Redo order.id as a Shopify order ID.
    existing = _existing_redo_record(return_id)
    record = normalize_redo(ret, [], _redo_store(), observed)
    if existing:
        if not record.get("order_id"):
            record["order_id"] = existing.get("order_id")
        known = {item.get("source_item_id"): item for item in existing.get("items", []) if item.get("source_item_id")}
        for item in record["items"]:
            if not item.get("line_item_id"):
                item["line_item_id"] = known.get(item.get("source_item_id"), {}).get("line_item_id")
    record = _preserve_enrichment(apply_record_links(record), existing)
    record["identity_verified"] = bool(record.get("store_id") and record.get("order_id") and record["items"]
                                       and all(item.get("line_item_id") and item.get("quantity") for item in record["items"]))
    if record["identity_verified"]:
        record["review_reasons"] = [reason for reason in record["review_reasons"] if reason != "Link the exact Shopify order and returned line items"]
    _persist([record])
    with background_sync_context(), get_db(write=True) as conn:
        _ensure(conn)
        conn.execute(f"UPDATE {_EVENTS} SET processed_at=? WHERE return_id=? AND processed_at IS NULL AND received_at<=?",
                     (_now(), return_id, observed))
    return {"ok": True, "return_id": return_id}


def accept_redo_webhook(authorization: str | None, payload: dict) -> dict:
    secret = os.getenv("RETURNS_REDO_WEBHOOK_SECRET", "")
    if not secret or not hmac.compare_digest(authorization or "", f"Bearer {secret}"):
        from fastapi import HTTPException
        raise HTTPException(401, "Invalid Redo webhook authentication")
    ret = payload.get("return") or {}
    identity = str(ret.get("id") or "")
    event_at = _iso(payload.get("at"))
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,200}", identity) or not event_at or payload.get("type") not in {"created", "updated", "backfill"}:
        from fastapi import HTTPException
        raise HTTPException(422, "Invalid Redo return event")
    event_key = hashlib.sha256(f"{identity}:{event_at}".encode()).hexdigest()
    with background_sync_context(), get_db(write=True) as conn:
        _ensure(conn)
        created = conn.execute(f"INSERT OR IGNORE INTO {_EVENTS}(event_key,return_id,event_at,received_at) VALUES(?,?,?,?)",
                               (event_key, identity, event_at, _now())).rowcount
    return {"ok": True, "duplicate": not bool(created), "return_id": identity}


def _refresh_shopify(records: list[dict]) -> int:
    cache, count = {}, 0
    from services.shopify_service import get_store_creds
    for record in records:
        store, order_id = record.get("store_id"), record.get("order_id")
        if not store or not _numeric_id(order_id):
            continue
        # Re-read Shopify only for unverified cases or ones the source changed since the last
        # check; otherwise every open case (thousands) is re-fetched on each 10-minute pass.
        checked = ((record.get("provenance") or {}).get("shopify") or {}).get("observed_at")
        if checked and str(record.get("source_updated_at") or "") <= str(checked):
            continue
        key = (store, order_id)
        if key not in cache:
            cache[key] = fetch_shopify_order(store, order_id)
        enriched = apply_shopify_evidence(record, cache[key], _now())
        domain = str(get_store_creds(store).get("shop_domain") or "")
        if re.fullmatch(r"[a-z0-9][a-z0-9-]*\.myshopify\.com", domain):
            _replace_link(enriched, _link("shopify", "Open in Shopify", f"https://admin.shopify.com/store/{domain.split('.')[0]}/orders/{_numeric_id(order_id)}"))
        _persist([enriched])
        count += 1
    return count


def _refresh_freshdesk(records: list[dict]) -> int:
    count, cache = 0, {}
    for record in records:
        ids = (record.get("provenance", {}).get("linked_records") or {}).get("freshdesk_ticket_ids", [])
        if not ids:
            continue
        result = copy.deepcopy(record)
        tickets = []
        for identity in ids:
            key = str(identity)
            if key not in cache:
                cache[key] = fetch_linked_ticket(key)
            tickets.append(cache[key])
        result.setdefault("provenance", {})["freshdesk"] = {"observed_at": _now(), "tickets": tickets}
        pending = []
        for ticket in tickets:
            _replace_link(result, _link("freshdesk", f"Freshdesk ticket {ticket['id']}", f"https://{_freshdesk_domain()}/a/tickets/{ticket['id']}"))
            # Freshdesk documents source=0 as a reply. Public notes alone do
            # not prove a customer reply, nor does the configurable incoming flag.
            public = [item for item in ticket["conversations"] if item.get("private") is False
                      and item.get("source") == 0 and _iso(item.get("created_at"))]
            latest = max(public, key=lambda item: _iso(item["created_at"]), default=None)
            if ticket.get("status") in {2, 3} and latest and latest.get("incoming") is True and ticket.get("requester_id") is not None and str(latest.get("user_id")) == str(ticket["requester_id"]):
                pending.append(_iso(latest["created_at"]))
        result["customer_response_required"] = bool(pending)
        result["customer_response_received_at"] = min(pending, default=None)
        if pending:
            result.setdefault("milestones", {})["customer_response_received_at"] = min(pending)
            policy = _mapping("RETURNS_DEADLINE_POLICIES_JSON").get(str(result.get("store_id") or ""), {})
            reply = _workspace().derive_deadlines(result["milestones"], {"reply": policy.get("reply")}) if isinstance(policy, dict) else {}
            # Only reply-clock evidence is updated by this connector; do not
            # reapply unrelated case money/identity configuration during it.
            mappings = _mapping("RETURNS_RECORD_LINKS_JSON")
            mapping = mappings.get(f"{result['source']}:{result['source_return_id']}") or mappings.get(
                f"{result['source']}:{result.get('provenance', {}).get('provisional_source_id', '')}") or {}
            explicit = (mapping.get("deadlines") or {}).get("reply") if isinstance(mapping, dict) and mapping.get("reference") else None
            if _iso(explicit):
                result.setdefault("deadlines", {})["reply"] = _iso(explicit)
            elif reply:
                result.setdefault("deadlines", {}).update(reply)
        _persist([result])
        count += 1
    return count


def _refresh_shipstation(records: list[dict]) -> int:
    from services.shipstation_issues_service import _get
    from services.warehouse.shipstation_policy_service import get_policy
    from services.warehouse.shipstation_reconciliation_service import _label_facts, _invalid_timing
    stores = get_policy()["policy"].get("configured_stores", {})
    count = 0
    for record in records:
        linked = record.get("provenance", {}).get("linked_records") or {}
        replacement = _numeric_id(linked.get("replacement_order_id"))
        store_id = stores.get(str(record.get("store_id") or "").upper())
        shipment_ids = linked.get("shipstation_shipment_ids", [])
        if not replacement or not store_id:
            continue
        if not shipment_ids:
            # Resolve the display number inside the exact Shopify store, then
            # use it only as a search hint. Stable external_order_id below is
            # still mandatory; contains-matches or another store never qualify.
            detail = _graphql(str(record["store_id"]), "query Replacement($id: ID!) { order(id: $id) { id name } }",
                              {"id": f"gid://shopify/Order/{replacement}"}).get("order")
            if not isinstance(detail, dict) or _numeric_id(detail.get("id")) != replacement or not detail.get("name"):
                raise ConnectorError("Replacement order is not available in the linked store")
            found, seen = [], set()
            for page in range(1, 101):
                response = _get("/shipments", {"store_id": store_id, "shipment_number": str(detail["name"]).lstrip("#"), "page": page, "page_size": 100}, strict=True)
                batch = response.get("shipments")
                if not isinstance(batch, list):
                    raise ConnectorError("Replacement shipment lookup returned an invalid response")
                for shipment in batch:
                    identity = str(shipment.get("shipment_id") or "")
                    if not identity or identity in seen:
                        raise ConnectorError("Replacement shipment lookup returned duplicate or missing IDs")
                    seen.add(identity)
                    if str(shipment.get("store_id")) == str(store_id) and _numeric_id(shipment.get("external_order_id")) == replacement:
                        found.append(identity)
                if isinstance(response.get("pages"), int) and page >= response["pages"] or len(batch) < 100:
                    break
            else:
                raise ConnectorError("Replacement shipment lookup is incomplete")
            shipment_ids = found
            if not shipment_ids:
                continue
        result, accepted = copy.deepcopy(record), []
        for shipment_id in shipment_ids:
            if not re.fullmatch(r"[A-Za-z0-9_-]{1,120}", str(shipment_id)):
                raise ConnectorError("Invalid linked replacement shipment ID")
            shipment = _get(f"/shipments/{quote(str(shipment_id), safe='')}", strict=True)
            if str(shipment.get("store_id")) != str(store_id) or _numeric_id(shipment.get("external_order_id")) != replacement:
                raise ConnectorError("Replacement shipment does not match its configured store and external order")
            response = _get("/labels", {"shipment_id": shipment_id, "page_size": 500}, strict=True)
            labels = response.get("labels")
            if not isinstance(labels, list) or response.get("pages", 1) > 1:
                raise ConnectorError("Replacement labels are incomplete")
            active = [label for label in labels if not label.get("voided") and not label.get("is_return_label") and label.get("label_status") != "voided"]
            if len(shipment.get("packages") or []) != 1 or len(active) != 1:
                result.setdefault("review_reasons", []).append("Confirm carrier acceptance for every replacement package")
                continue  # Need explicit package coverage before proving a replacement shipped.
            label = active[0]
            track = _get(f"/labels/{quote(str(label['label_id']), safe='')}/track", strict=True)
            if _invalid_timing(label, track, _now()):
                raise ConnectorError("Replacement shipment timing is conflicting")
            facts = _label_facts(label, track)
            moment = facts.get("carrier_accepted_at")
            if moment:
                accepted.append(moment)
            entry = {"id": str(shipment_id), "kind": "replacement", "source": "shipstation", "order_id": replacement,
                     "accepted_at": moment, "shipped_at": moment, "delivered_at": facts.get("actual_delivery_date"),
                     "tracking_number": facts.get("tracking_number"), "carrier": facts.get("carrier"), "status": track.get("status_code")}
            result["shipments"] = [item for item in result.get("shipments", []) if item.get("id") != entry["id"]] + [entry]
        if shipment_ids and len(accepted) == len(shipment_ids):
            result.setdefault("milestones", {})["replacement_shipped_at"] = max(accepted)
            for outcome in result.get("outcomes", []):
                if outcome.get("type") == "exchange":
                    outcome.update(verified=True, status="shipped", source="shipstation", source_id=",".join(map(str, shipment_ids)), occurred_at=max(accepted))
        result.setdefault("provenance", {})["shipstation"] = {"observed_at": _now(), "replacement_order_id": replacement}
        _persist([result])
        count += 1
    return count


def get_connection_status() -> dict:
    now, warnings, connections = datetime.now(timezone.utc), [], []
    configured = credential_inventory()
    for source in _SOURCES:
        state = _state(source)
        last = _iso(state.get("last_successful_fetch"))
        stale = bool(last and (now - datetime.fromisoformat(last)).total_seconds() > _seconds("RETURNS_STALE_SECONDS", 900))
        status = "not_connected" if not configured[source] else "failed" if state.get("status") == "failed" else "stale" if stale else state.get("status") or "not_synced"
        entry = {"source": source, "name": {"redo": "Redo", "manual": "Manual returns sheet", "shopify": "Shopify", "shipstation": "ShipStation", "freshdesk": "Freshdesk"}[source],
                 "status": status, "last_success_at": last, "last_successful_fetch": last,
                 "last_attempt_at": state.get("last_attempt_at"), "message": state.get("message") or ""}
        connections.append(entry)
        if status != "healthy":
            description = {"not_connected": "Not connected", "not_synced": "Waiting for first refresh",
                           "needs_link": "Case links needed", "failed": "Refresh failed", "stale": "Last refresh is out of date"}.get(status, "Connection needs attention")
            warnings.append(f"{entry['name']}: {description}")
    return {"connections": connections, "warnings": warnings}


def _reconciliation_records(now: str, include_recent: bool) -> list[dict]:
    open_records = _records(open_only=True)
    if not include_recent:
        return open_records
    cutoff = (datetime.fromisoformat(now) - timedelta(days=7)).isoformat()
    open_ids = {record["case_id"] for record in open_records}
    return [record for record in _records() if record["case_id"] in open_ids or max(
        str(record.get("source_updated_at") or ""), str(record.get("milestones", {}).get("closed_at") or "")) >= cutoff]


def refresh_sources(force: bool = False) -> dict:
    """Recovery polling and nightly reconciliation; vendor I/O never holds a DB transaction."""
    if not _lock.acquire(blocking=False):
        return {"ok": True, "skipped": "already_running"}
    results = {}
    try:
        now = _now()
        configured = credential_inventory()
        with background_sync_context(), get_db(write=True) as conn:
            _ensure(conn)
        try:
            _bootstrap_redo_cache()
        except Exception:
            _record_health("redo", "failed", error="Saved Redo records could not be loaded; source refresh will retry.")
        nightly = _state("nightly").get("last_successful_fetch")
        reconcile_recent = force or not nightly or str(nightly)[:10] != now[:10]
        for source, connected, callback in (
            ("redo", configured["redo"], lambda: _redo_import(force)),
            ("manual", configured["manual"], _manual_import),
        ):
            if not connected:
                _record_health(source, "not_connected", error="Credentials or source location are not configured")
                continue
            try:
                results[source] = callback()
            except Exception as exc:
                logger.exception("[Returns] %s import failed", source)
                status = getattr(getattr(exc, "response", None), "status_code", None)
                reason = f"HTTP {status}" if status else type(exc).__name__  # e.g. 401 token, 404 store, 5xx Redo outage
                _record_health(source, "failed", error=f"Refresh failed ({reason}); saved pages and last-known records are retained.")
        with get_db() as conn:
            pending = [row[0] for row in conn.execute(f"SELECT DISTINCT return_id FROM {_EVENTS} WHERE processed_at IS NULL")]
        for return_id in pending:
            if not configured["redo"]:
                continue
            try:
                refresh_redo_return(return_id)
            except Exception:
                _record_health("redo", "failed", error="A Redo webhook refresh is pending retry")
        for source, connected, callback in (
            ("shopify", configured["shopify"], _refresh_shopify),
            ("shipstation", configured["shipstation"], _refresh_shipstation),
            ("freshdesk", configured["freshdesk"], _refresh_freshdesk),
        ):
            previous = _state(source)
            last = _iso(previous.get("last_attempt_at"))
            if not force and last and (datetime.fromisoformat(now) - datetime.fromisoformat(last)).total_seconds() < _seconds("RETURNS_EVIDENCE_SECONDS", 600):
                continue
            if not connected:
                _record_health(source, "not_connected", error="Credentials are not configured")
                continue
            try:
                count = callback(_reconciliation_records(now, reconcile_recent))
                results[source] = count
                _record_health(source, "healthy" if count else "needs_link", error="" if count else "No explicitly linked records were available to verify", metadata={"records": count})
            except Exception:
                _record_health(source, "failed", error="Evidence refresh failed; last-known facts are retained. Check IDs, scopes and source access.")
        if configured["redo"] and reconcile_recent:
            failures = 0
            # Recent closures are also reconciled so a later source reversal is
            # visible; old closures do not consume the daily upstream budget.
            for record in _reconciliation_records(now, True):
                if record.get("source") == "redo":
                    try:
                        refresh_redo_return(record["source_return_id"])
                    except Exception:
                        failures += 1
            _record_health("nightly", "failed" if failures else "healthy", error=f"{failures} returns need reconciliation retry" if failures else "")
        return {"ok": True, "results": results, **get_connection_status()}
    finally:
        _lock.release()
