"""Scheduled ShipStation evidence cache. Queue reads never call the remote API.

V2 shipments are UI orders; shipment_number is the displayed order number.
Identity is always an explicitly mapped store_id and shipment_number. A label
purchase is not carrier acceptance, and a missing order never proves closure.
"""
from __future__ import annotations

import json
import logging
import sqlite3
import threading
import time
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import quote

from fastapi import HTTPException

from database import get_db
from services.shipstation_issues_service import ShipStationAPIError, _get

log = logging.getLogger(__name__)
_run_lock = threading.Lock()
_FACTS = "shipstation_live_facts_v1"
_COVERAGE = "shipstation_live_coverage_v1"
_SOURCE = "shipstation_source_records_v2"
PAGE_SIZE = 500
MAX_PAGES = 20  # ShipStation documents a maximum pagination offset of 10,000.
MAX_ORDER_LOOKUPS = 600  # Open sheet orders checked per run; more marks the run partial.
LOOKUP_PAUSE_SECONDS = 0.25  # Bursts of back-to-back lookups are answered with HTTP 403.
MAX_TRACKING_REQUESTS = 400  # The account allows 5,000 requests a minute; 75 left most orders unproven.
MAX_PAGES_PER_ORDER = 10  # shipment_number is a contains-match, so short numbers span pages.


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _iso(value: Any) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            return None
        return parsed.astimezone(timezone.utc).isoformat()
    except ValueError:
        return None


def _policy_envelope() -> dict:
    from services.warehouse.shipstation_policy_service import get_policy
    return get_policy()


def _ensure_schema() -> None:
    with get_db(write=True) as db:
        db.execute(f"""CREATE TABLE IF NOT EXISTS {_FACTS} (
            store TEXT NOT NULL, order_number TEXT NOT NULL, external_store_id TEXT NOT NULL,
            payload_json TEXT NOT NULL, PRIMARY KEY(store, order_number))""")
        db.execute(f"""CREATE TABLE IF NOT EXISTS {_COVERAGE} (
            store TEXT PRIMARY KEY, external_store_id TEXT NOT NULL, payload_json TEXT NOT NULL)""")


def _source_keys(*, open_only: bool = False) -> set[tuple[str, str]]:
    with get_db() as db:
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if _SOURCE not in tables:
            return set()
        rows = db.execute(f"SELECT store, order_number, rows_json FROM {_SOURCE}").fetchall()
        resolved = ({(row[0], row[1]) for row in db.execute("SELECT store,order_number FROM shipstation_workflow_v2 WHERE stage='Resolved'")}
                    if open_only and "shipstation_workflow_v2" in tables else set())
    keys = set()
    for store, number, payload in rows:
        if open_only:
            if (store, number) in resolved:
                continue
            source = json.loads(payload)
            if source and all(not row.get("_source_terminal_conflict") and str(row.get("_source_order_terminal") or
                    row.get("ShipStation Status") or "").strip().casefold() in {"delivered", "cancelled", "canceled", "closed", "voided"}
                    for row in source):
                continue
        keys.add((str(store).upper(), str(number).lstrip("#").strip()))
    return keys


def read_snapshot(policy_envelope: dict | None = None) -> dict:
    """Read the complete local cache in batches, retaining failed stores' last good data."""
    envelope = policy_envelope or _policy_envelope()
    policy = envelope["policy"]
    configured = {str(k).upper(): str(v) for k, v in policy.get("configured_stores", {}).items()}
    try:
        with get_db() as db:
            facts = [json.loads(row["payload_json"]) for row in db.execute(f"SELECT * FROM {_FACTS}")
                     if configured.get(row["store"]) == row["external_store_id"]]
            states = {row["store"]: json.loads(row["payload_json"]) for row in db.execute(f"SELECT * FROM {_COVERAGE}")
                      if configured.get(row["store"]) == row["external_store_id"]}
    except sqlite3.OperationalError as error:
        if "no such table" not in str(error).lower():
            raise
        _ensure_schema()
        return read_snapshot(envelope)
    for store in configured:
        states.setdefault(store, {"state": "failed", "partial": False, "last_attempt_at": None,
                                  "last_good_at": None, "error": "No live synchronization completed", "next_retry_at": None})
    existing = {(fact["store"], fact["order_number"]) for fact in facts}
    for store, number in sorted(_source_keys() - existing):
        facts.append({"store": store, "order_number": number, "source": "shipstation_v2", "missing": True,
                      "terminal_confirmed": False, "resolution_reason": None, "observed_at": None,
                      "field_provenance": {}, "status": "unavailable"})
    good = [s["last_good_at"] for s in states.values() if s.get("last_good_at")]
    attempts = [s["last_attempt_at"] for s in states.values() if s.get("last_attempt_at")]
    return {"orders": facts, "coverage": {"configured_stores": configured, "stores": states,
            "succeeded_stores": [k for k, s in states.items() if s["state"] == "success" and not s.get("partial")],
            "failed_stores": [{"store": k, "reason": s.get("error")} for k, s in states.items()
                              if s["state"] != "success" or s.get("partial")]},
            "fetched_at": max(attempts, default=None), "last_good_at": min(good, default=None),
            "auto_reconcile_enabled": bool(policy.get("auto_reconcile_enabled")), "policy_revision": envelope["revision"]}


def _fresh(state: dict, policy: dict, now: datetime) -> bool:
    stamp = _iso(state.get("last_good_at"))
    return bool(state.get("state") == "success" and not state.get("partial") and stamp
                and 0 <= (now - datetime.fromisoformat(stamp)).total_seconds()
                <= int(policy.get("fresh_minutes", 15)) * 60)


def get_preview() -> dict:
    snapshot = read_snapshot()
    envelope, now = _policy_envelope(), _utcnow()
    policy = envelope["policy"]
    same_policy = snapshot["policy_revision"] == envelope["revision"]
    keys = _source_keys(open_only=True)
    candidates, review = [], []
    for fact in snapshot["orders"]:
        if (fact["store"], fact["order_number"]) not in keys:
            continue
        state = snapshot["coverage"]["stores"].get(fact["store"], {})
        if same_policy and fact.get("terminal_confirmed") and _fresh(state, policy, now):
            candidates.append(fact)
        elif fact.get("missing") or not _fresh(state, policy, now):
            review.append({**fact, "review_reason": state.get("error") or "Order missing from current ShipStation evidence"})
    states = snapshot["coverage"]["stores"]
    confirmable = same_policy and bool(states) and all(_fresh(s, policy, now) for s in states.values())
    return {**snapshot, "candidates": candidates, "candidate_count": len(candidates), "data_review": review,
            "confirmable": confirmable, "confirmation_required": not snapshot["auto_reconcile_enabled"],
            "would_close": len(candidates), "last_checked_at": snapshot["fetched_at"],
            "cases": [{"store": f["store"], "order_number": f["order_number"], "reason": f["resolution_reason"]}
                      for f in candidates]}


def _apply(facts: list[dict]) -> Any:
    from services.warehouse.shipstation_exceptions_service import apply_reconciliation_outcomes
    return apply_reconciliation_outcomes(facts, actor="ShipStation reconciliation")


def confirm_auto_reconciliation(user: dict) -> dict:
    if user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Administrator access required")
    if not _run_lock.acquire(blocking=False):
        raise HTTPException(status_code=409, detail="Synchronization in progress; review its completed preview")
    try:
        preview = get_preview()
        if not preview["confirmable"]:
            raise HTTPException(status_code=409, detail="Fresh complete coverage is required before enabling automatic reconciliation")
        from services.warehouse.shipstation_policy_service import set_auto_reconcile_enabled
        set_auto_reconcile_enabled(True, user, expected_revision=preview["policy_revision"])
        _apply(preview["candidates"])
        return get_preview()
    finally:
        _run_lock.release()


def _paged(path: str, key: str) -> tuple[list[dict], bool]:
    records, seen_ids = [], set()
    for page in range(1, MAX_PAGES + 1):
        response = _get(path, {"page": page, "page_size": PAGE_SIZE, "sort_dir": "asc"}, strict=True)
        rows = response.get(key)
        if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
            raise ValueError(f"Unexpected {key} response")
        for row in rows:
            identifier = str(row.get("shipment_id" if key == "shipments" else "label_id") or "")
            if not identifier or identifier in seen_ids:
                return records, True  # Ambiguous/inconsistent pagination must never close orders.
            seen_ids.add(identifier)
            records.append(row)
        pages, total = response.get("pages"), response.get("total")
        if pages is not None:
            if not isinstance(pages, int) or pages < 0:
                raise ValueError(f"Invalid {key} page count")
            if page >= pages:
                return records, isinstance(total, int) and len(records) != total
        elif len(rows) < PAGE_SIZE:
            return records, isinstance(total, int) and len(records) != total
        if not rows:
            return records, True
    return records, True


def _lookup(path: str, params: dict) -> dict:
    """One paced read, retried once: a single throttled reply must not fail the whole run."""
    time.sleep(LOOKUP_PAUSE_SECONDS)
    try:
        return _get(path, params, strict=True)
    except ShipStationAPIError:
        time.sleep(LOOKUP_PAUSE_SECONDS * 20)
        return _get(path, params, strict=True)


def _shipments_for_orders(orders: list[tuple[str, str]]) -> tuple[list[dict], list[dict], bool]:
    """Look up only the open sheet orders, newest data included.

    A full account listing is capped at ShipStation's 10,000-record offset and
    sorted oldest-first, so on a busy account it never reaches current orders.
    Each (order number, ShipStation store id) is searched inside its own store,
    because shipment_number is a contains-match ("4478" also finds "14478").
    Exact shipment-number matches only; anything doubtful marks the run partial.
    """
    shipments, labels, partial, seen = [], [], False, set()
    for number, store_id in orders[:MAX_ORDER_LOOKUPS]:
        if "--" in number:
            # ShipStation's firewall answers 403 to "--" (e.g. "239452--EXC"). Skip it; the order
            # simply gets no live evidence, which never closes anything.
            continue
        rows = []
        for page in range(1, MAX_PAGES_PER_ORDER + 1):
            response = _lookup("/shipments", {"shipment_number": number, "store_id": store_id, "page_size": 50, "page": page})
            page_rows = response.get("shipments")
            if not isinstance(page_rows, list) or any(not isinstance(row, dict) for row in page_rows):
                raise ValueError("Unexpected shipments response")
            rows.extend(page_rows)
            pages = response.get("pages")
            if not isinstance(pages, int) or page >= pages or not page_rows:
                break
        else:
            partial = True  # Still more pages after the cap: the exact match may be missing.
        for row in rows:
            identifier = str(row.get("shipment_id") or "")
            found_number = str(row.get("shipment_number") or "").lstrip("#").strip()
            if not found_number or not identifier:
                partial = True  # A result without identity cannot be trusted to prove anything.
                continue
            if found_number != number or identifier in seen:
                continue
            seen.add(identifier)
            shipments.append(row)
            found = _lookup("/labels", {"shipment_id": identifier, "page_size": 50}).get("labels")
            if not isinstance(found, list):
                raise ValueError("Unexpected labels response")
            labels.extend(label for label in found if isinstance(label, dict))
    return shipments, labels, partial or len(orders) > MAX_ORDER_LOOKUPS


def _label_facts(label: dict, tracking: dict | None) -> dict:
    tracking = tracking or {}
    events = [event for event in tracking.get("events", []) if isinstance(event, dict)
              and _iso(event.get("occurred_at")) and event.get("status_code") not in {"NY", "UN"}]
    accepted = [_iso(event["occurred_at"]) for event in events if event.get("status_code") == "AC"]
    deliveries = [_iso(event["occurred_at"]) for event in events if event.get("status_code") == "DE"]
    actual_delivery = _iso(tracking.get("actual_delivery_date"))
    if actual_delivery:
        deliveries.append(actual_delivery)
    latest = max(events, key=lambda event: _iso(event["occurred_at"]), default={})
    return {"label_created_at": _iso(label.get("created_at")),
            "carrier_accepted_at": min(accepted, default=None),
            "last_carrier_event_at": _iso(latest.get("occurred_at")),
            "last_carrier_event": latest.get("description") or latest.get("status_description"),
            "actual_delivery_date": max(deliveries, default=None),
            "tracking_number": label.get("tracking_number"), "carrier": label.get("carrier_code") or label.get("carrier_id"),
            "service": label.get("service_code"), "label_id": label["label_id"],
            "delivered": (tracking.get("status_code") == "DE" if tracking.get("status_code")
                          else label.get("tracking_status") == "delivered")}


def _invalid_timing(label: dict, tracking: dict, observed_at: str) -> bool:
    """Naive, future and contradictory upstream milestones do not establish fresh proof."""
    dates = [label.get("created_at"), tracking.get("actual_delivery_date")]
    dates.extend(event.get("occurred_at") for event in tracking.get("events", []) if isinstance(event, dict))
    if any(value and (not _iso(value) or _iso(value) > observed_at) for value in dates):
        return True
    facts = _label_facts(label, tracking)
    label_at, accepted, delivered = (facts[key] for key in ("label_created_at", "carrier_accepted_at", "actual_delivery_date"))
    return bool((label_at and accepted and accepted < label_at)
                or (delivered and label_at and delivered < label_at)
                or (delivered and accepted and delivered < accepted)
                or (label.get("tracking_status") == "delivered" and tracking.get("status_code") not in {None, "DE"}))


def _order_fact(store: str, number: str, shipments: list[dict], labels_by_shipment: dict,
                tracks: dict, observed_at: str, partial: bool) -> dict:
    terminal, reasons, label_facts, total_packages = [], [], [], 0
    for shipment in shipments:
        labels = labels_by_shipment.get(shipment["shipment_id"], [])
        evidence = [{**_label_facts(label, tracks.get(label["label_id"])), "shipment_id": shipment["shipment_id"],
                     "shipstation_order_id": shipment.get("external_order_id")} for label in labels]
        label_facts.extend(evidence)
        cancelled = shipment.get("shipment_status") == "cancelled"
        packages = shipment.get("packages")
        package_count = max(len(packages), 1) if isinstance(packages, list) else 1
        total_packages += package_count
        # V2 label-list rows do not prove which physical package each replacement
        # label belongs to. Multiple labels cannot stand in for package identities.
        delivered = package_count == 1 and bool(evidence) and all(label["delivered"] for label in evidence)
        terminal.append(cancelled or delivered)
        reasons.append("cancelled" if cancelled else "delivered" if delivered else "open")
    fields = {"label_created_at": min((l["label_created_at"] for l in label_facts if l["label_created_at"]), default=None),
              "carrier_accepted_at": (min(l["carrier_accepted_at"] for l in label_facts)
                                      if len(label_facts) >= total_packages and all(l["carrier_accepted_at"] for l in label_facts) else None),
              "actual_delivery_date": max((l["actual_delivery_date"] for l in label_facts if l["actual_delivery_date"]), default=None)}
    last = max(label_facts, key=lambda label: label.get("last_carrier_event_at") or "", default={})
    first = label_facts[0] if label_facts else {}
    for field in ("last_carrier_event", "last_carrier_event_at"):
        fields[field] = last.get(field)
    for field in ("tracking_number", "carrier", "service"):
        fields[field] = first.get(field)
    confirmed = bool(terminal) and all(terminal) and not partial
    upstream_statuses = {str(shipment.get("shipment_status") or "unknown") for shipment in shipments}
    status = (reasons[0] if len(set(reasons)) == 1 and reasons[0] != "open" else
              next(iter(upstream_statuses)) if len(upstream_statuses) == 1 else "mixed")
    reason = "ShipStation confirmed all shipments " + (reasons[0] if len(set(reasons)) == 1 else "delivered or cancelled") if confirmed else None
    provenance = {key: {"source": "shipstation_v2", "observed_at": observed_at,
                        "endpoint": "/labels" if key in {"label_created_at", "tracking_number", "carrier", "service"} else "/labels/{label_id}/track"}
                  for key, value in fields.items() if value is not None}
    return {"store": store, "order_number": number, "source": "shipstation_v2",
            "source_id": shipments[0]["shipment_id"], "shipment_ids": [s["shipment_id"] for s in shipments],
            "shipstation_order_id": shipments[0].get("external_order_id"),
            "tracking_numbers": sorted({str(l["tracking_number"]) for l in label_facts if l["tracking_number"]}),
            "package_facts": label_facts,
            "review_reasons": (["Multiple shipments/packages require package-level timing review"] if total_packages > 1 else []),
            "status": status,
            "terminal_confirmed": confirmed, "resolution_reason": reason, "missing": False,
            "observed_at": observed_at, "field_provenance": provenance, **fields}


def _write_store(store: str, external_id: str, state: dict, facts: list[dict] | None) -> None:
    with get_db(write=True) as db:
        if facts is not None:
            db.execute(f"DELETE FROM {_FACTS} WHERE store=?", (store,))
            db.executemany(f"INSERT INTO {_FACTS}(store,order_number,external_store_id,payload_json) VALUES(?,?,?,?)",
                           [(store, f["order_number"], external_id, json.dumps(f)) for f in facts])
        db.execute(f"INSERT INTO {_COVERAGE}(store,external_store_id,payload_json) VALUES(?,?,?) "
                   "ON CONFLICT(store) DO UPDATE SET external_store_id=excluded.external_store_id,payload_json=excluded.payload_json",
                   (store, external_id, json.dumps(state)))


def run_reconciliation() -> dict:
    """Background-only batched refresh; partial/failed fetches preserve last-good evidence."""
    if not _run_lock.acquire(blocking=False):
        return {"skipped": "already_running"}
    try:
        snapshot, now = read_snapshot(), _utcnow()
        configured, states = snapshot["coverage"]["configured_stores"], snapshot["coverage"]["stores"]
        due = {store: external for store, external in configured.items()
               if not _iso(states[store].get("next_retry_at"))
               or datetime.fromisoformat(_iso(states[store]["next_retry_at"])) <= now}
        if not due:
            return {"skipped": "backoff" if configured else "stores_not_configured"}
        observed_at = now.isoformat()
        try:
            orders = sorted({(number, due[store]) for store, number in _source_keys(open_only=True) if store in due})
            shipments, labels, shipments_partial = _shipments_for_orders(orders)
            labels_partial = False
            by_shipment = defaultdict(list)
            for label in labels:
                if not label.get("voided") and label.get("status") != "voided" and label.get("label_status") != "voided" and not label.get("is_return_label"):
                    by_shipment[label.get("shipment_id")].append(label)
            mapping = {external: store for store, external in configured.items()}
            if len(mapping) != len(configured):
                raise ValueError("Multiple stores map to the same external store ID")
            grouped = defaultdict(list)
            malformed = set(configured) if any(not shipment.get("store_id") for shipment in shipments) else set()
            for shipment in shipments:
                store = mapping.get(str(shipment.get("store_id") or ""))
                if store not in due:
                    continue
                number = str(shipment.get("shipment_number") or "").lstrip("#").strip()
                if not number:
                    malformed.add(store)
                    continue
                grouped[(store, number)].append(shipment)
            tracks, partial_stores, tracking_count = {}, set(malformed), 0
            for (store, _), rows in grouped.items():
                if any(_invalid_timing(label, {}, observed_at) for shipment in rows
                       for label in by_shipment.get(shipment["shipment_id"], [])):
                    partial_stores.add(store)
            for key in sorted(_source_keys(open_only=True) & grouped.keys()):
                for shipment in grouped[key]:
                    for label in by_shipment.get(shipment["shipment_id"], []):
                        if tracking_count >= MAX_TRACKING_REQUESTS:
                            partial_stores.add(key[0])
                            continue
                        tracking_count += 1
                        try:
                            track = _get(f"/labels/{quote(str(label['label_id']), safe='')}/track", strict=True)
                            if not isinstance(track.get("events", []), list) or not track.get("status_code"):
                                raise ValueError("Invalid tracking response")
                            tracks[label["label_id"]] = track
                            if _invalid_timing(label, track, observed_at):
                                partial_stores.add(key[0])
                        except Exception:
                            partial_stores.add(key[0])
            for store, external in due.items():
                partial = shipments_partial or labels_partial or store in partial_stores
                facts = [_order_fact(store, number, rows, by_shipment, tracks, observed_at, partial)
                         for (code, number), rows in grouped.items() if code == store]
                state = {"state": "success", "partial": partial, "last_attempt_at": observed_at,
                         "last_good_at": states[store].get("last_good_at") if partial else observed_at,
                         "error": "Incomplete pagination, identity, or tracking evidence" if partial else None,
                         "next_retry_at": None, "failures": 0, "fetched_orders": len(facts)}
                # A partial page must not erase older trustworthy facts or mark them freshly observed.
                _write_store(store, external, state, None if partial else facts)
        except Exception as error:
            reason = str(error) if isinstance(error, (ValueError, ShipStationAPIError)) else type(error).__name__
            for store, external in due.items():
                failures = int(states[store].get("failures", 0)) + 1
                state = {**states[store], "state": "failed", "partial": False, "last_attempt_at": observed_at,
                         "error": reason, "failures": failures,
                         "next_retry_at": (now + timedelta(minutes=min(15 * 2 ** min(failures - 1, 6), 240))).isoformat()}
                _write_store(store, external, state, None)
        preview = get_preview()
        if preview.get("auto_reconcile_enabled"):
            _apply(preview["candidates"])
        return preview
    finally:
        _run_lock.release()


def _scheduled_run() -> None:
    try:
        run_reconciliation()
    except Exception:
        log.exception("ShipStation reconciliation failed")
    finally:
        try:
            from services.warehouse.shipstation_exceptions_service import record_scheduled_observation
            record_scheduled_observation()
        except Exception:
            log.exception("ShipStation scheduled observation failed")


def register_scheduler(scheduler: Any) -> None:
    scheduler.add_job(_scheduled_run, "interval", minutes=15, id="shipstation_reconciliation_v1",
                      replace_existing=True, max_instances=1, coalesce=True)
