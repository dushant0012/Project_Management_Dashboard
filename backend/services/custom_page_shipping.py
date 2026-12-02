"""Dedicated ShipStation-backed data service for the Shipping custom template.

This module intentionally does not depend on the legacy ShipStation Exceptions
feature.  ShipStation facts are replaceable API data; team assignments and
notes live in a separate table and survive every refresh.
"""
from __future__ import annotations

import json
import contextvars
import hashlib
import os
import re
import threading
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable
from urllib.parse import quote_plus

import requests

from database import get_db
from services.custom_page_metadata import attach_row_freshness
from services.shipping_window import DAYS, cutoff, includes
from services.shipping_stores import STORES, included as store_included
from services import shipping_shopify
from services import shipping_sync_control as sync_control
from services.shipping_evidence import classify, delivered, moving, timing_policy, tracking_details


API_ROOT = "https://api.shipstation.com/v2"
DEFAULT_LOOKBACK_DAYS = DAYS
PAGE_SIZE = 100
MAX_PAGINATION_OFFSET = 10_000
MISSING_LABEL_BATCH = 60  # label backfill calls per sync; the minute refresh drains the rest
TRACKING_WORKERS = 4  # parallel /track calls; _request waits out 429s
NOT_SCANNED_CODES = {"NY", "UN", ""}  # label exists but the carrier has not touched the parcel
_SYNC_LOCKS: defaultdict[str, threading.Lock] = defaultdict(threading.Lock)
_TRACKING_LOCKS: defaultdict[str, threading.Lock] = defaultdict(threading.Lock)
_SCHEMA_LOCK = threading.Lock()
_SCHEMA_READY = False
_SCHEMA_TABLES = (
    "custom_page_shipping_orders",
    "custom_page_shipping_packages",
    "custom_page_shipping_work",
    "custom_page_shipping_sync_state",
)


def _ensure_shipstation_schema() -> None:
    global _SCHEMA_READY
    if _SCHEMA_READY:
        return
    with _SCHEMA_LOCK:
        if _SCHEMA_READY:
            return
        with get_db() as conn:
            placeholders = ",".join("?" for _ in _SCHEMA_TABLES)
            existing = conn.execute(
                f"SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ({placeholders})",
                _SCHEMA_TABLES,
            ).fetchone()[0]
        if existing == len(_SCHEMA_TABLES):
            with get_db(write=True) as conn:
                conn.execute("CREATE INDEX IF NOT EXISTS idx_shipping_shared_packages ON custom_page_shipping_packages(shipment_id,label_id,page_id,synced_at)")
            _SCHEMA_READY = True
            return
        with get_db(write=True) as conn:
            conn.executescript(
                """
            CREATE TABLE IF NOT EXISTS custom_page_shipping_orders (
                page_id TEXT NOT NULL,
                shipment_id TEXT NOT NULL,
                order_number TEXT NOT NULL DEFAULT '',
                store_id TEXT NOT NULL DEFAULT '',
                store_name TEXT NOT NULL DEFAULT '',
                shipment_status TEXT NOT NULL DEFAULT '',
                ship_by_date TEXT,
                hold_until_date TEXT,
                created_at TEXT,
                modified_at TEXT,
                items_json TEXT NOT NULL DEFAULT '[]',
                raw_json TEXT NOT NULL DEFAULT '{}',
                synced_at TEXT NOT NULL,
                PRIMARY KEY (page_id, shipment_id),
                FOREIGN KEY (page_id) REFERENCES custom_pages(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_custom_shipping_order_number
                ON custom_page_shipping_orders(page_id, order_number);
            CREATE INDEX IF NOT EXISTS idx_custom_shipping_ship_by
                ON custom_page_shipping_orders(page_id, ship_by_date);

            CREATE TABLE IF NOT EXISTS custom_page_shipping_packages (
                page_id TEXT NOT NULL,
                package_id TEXT NOT NULL,
                label_id TEXT NOT NULL,
                shipment_id TEXT NOT NULL,
                tracking_number TEXT NOT NULL DEFAULT '',
                label_status TEXT NOT NULL DEFAULT '',
                tracking_status TEXT NOT NULL DEFAULT '',
                carrier_code TEXT NOT NULL DEFAULT '',
                service_code TEXT NOT NULL DEFAULT '',
                label_created_at TEXT,
                accepted_at TEXT,
                last_scan_at TEXT,
                estimated_delivery_at TEXT,
                delivered_at TEXT,
                tracking_url TEXT NOT NULL DEFAULT '',
                events_json TEXT NOT NULL DEFAULT '[]',
                tracking_checked_at TEXT,
                raw_json TEXT NOT NULL DEFAULT '{}',
                synced_at TEXT NOT NULL,
                PRIMARY KEY (page_id, package_id),
                FOREIGN KEY (page_id, shipment_id)
                    REFERENCES custom_page_shipping_orders(page_id, shipment_id)
                    ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_custom_shipping_package_shipment
                ON custom_page_shipping_packages(page_id, shipment_id);
            CREATE INDEX IF NOT EXISTS idx_custom_shipping_package_label
                ON custom_page_shipping_packages(page_id, label_id);
            CREATE INDEX IF NOT EXISTS idx_shipping_shared_packages
                ON custom_page_shipping_packages(shipment_id,label_id,page_id,synced_at);
            CREATE INDEX IF NOT EXISTS idx_custom_shipping_tracking
                ON custom_page_shipping_packages(page_id, tracking_number);

            CREATE TABLE IF NOT EXISTS custom_page_shipping_work (
                page_id TEXT NOT NULL,
                shipment_id TEXT NOT NULL,
                assignee_id INTEGER,
                work_status TEXT NOT NULL DEFAULT 'Pending',
                note TEXT NOT NULL DEFAULT '',
                next_action TEXT NOT NULL DEFAULT '',
                updated_by INTEGER,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (page_id, shipment_id),
                FOREIGN KEY (page_id, shipment_id)
                    REFERENCES custom_page_shipping_orders(page_id, shipment_id)
                    ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS custom_page_shipping_sync_state (
                page_id TEXT PRIMARY KEY,
                last_attempt_at TEXT,
                last_success_at TEXT,
                last_error TEXT,
                shipments_seen INTEGER NOT NULL DEFAULT 0,
                labels_seen INTEGER NOT NULL DEFAULT 0,
                FOREIGN KEY (page_id) REFERENCES custom_pages(id) ON DELETE CASCADE
            );
                """
            )
        _SCHEMA_READY = True


def ensure_schema() -> None:
    _ensure_shipstation_schema()
    shipping_shopify.ensure_schema()


def _iso_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _parse_datetime(value: Any) -> datetime | None:
    text = str(value or "").strip()
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc)
    except ValueError:
        return None


def _first(payload: dict[str, Any], *keys: str) -> Any:
    for key in keys:
        value = payload.get(key)
        if value not in (None, "", [], {}):
            return value
    return None


def _api_key() -> str:
    # SHIPSTATION_KEY is the new template's preferred name.  Accept the
    # conventional alias for deployments that already use it, but never use a
    # code fallback or persist the secret.
    return str(os.getenv("SHIPSTATION_KEY") or os.getenv("SHIPSTATION_API_KEY") or "").strip()


def shipstation_configured() -> bool:
    """Return connection readiness without revealing the backend-only key."""
    return bool(_api_key())


def _request(path: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    sync_control.checkpoint()
    key = _api_key()
    if not key:
        raise RuntimeError("SHIPSTATION_KEY is not configured in the backend environment")
    # A full 90-day sync is ~200 calls, above ShipStation's per-minute limit.
    # Wait out short 429s instead of discarding the whole pass.
    for attempt in range(4):
        sync_control.checkpoint()
        try:
            response = requests.get(
                f"{API_ROOT}{path}",
                params=params,
                headers={"API-Key": key, "Accept": "application/json"},
                timeout=(10, 30),
            )
        except (requests.ConnectionError, requests.Timeout) as exc:
            if attempt < 3:
                sync_control.progress(f"ShipStation connection interrupted; retrying ({attempt + 2}/4)")
                sync_control.wait(2 ** attempt)
                continue
            raise RuntimeError(_public_shipstation_error(exc)) from None
        if response.status_code in {502, 503, 504} and attempt < 3:
            sync_control.wait(2 ** attempt)
            continue
        if response.status_code != 429 or attempt == 3:
            break
        sync_control.wait(min(60, max(1, int(response.headers.get("Retry-After") or 10))))
    if response.status_code == 429:
        raise RuntimeError("ShipStation rate limit reached; the previous Shipping list was kept")
    if response.status_code >= 400:
        detail = ""
        try:
            body = response.json()
            detail = str(body.get("message") or body.get("detail") or "")
        except Exception:
            detail = ""
        raise RuntimeError(f"ShipStation returned HTTP {response.status_code}{f': {detail}' if detail else ''}")
    body = response.json()
    return body if isinstance(body, dict) else {}


def _public_shipstation_error(value):
    message = str(value or "")
    if any(word in message.lower() for word in ("nameresolutionerror", "getaddrinfo", "failed to resolve")):
        return "Cannot resolve ShipStation's address. Check the server's internet/DNS connection. Fetched data is kept; sync will retry."
    if isinstance(value, requests.Timeout) or "read timed out" in message.lower():
        return "ShipStation did not respond in time. Fetched data is kept; sync will retry."
    if isinstance(value, requests.ConnectionError) or "httpsconnectionpool" in message.lower():
        return "Cannot connect to ShipStation. Fetched data is kept; sync will retry."
    return message[:1000]


_BATCH_SINK = contextvars.ContextVar("shipping_batch_sink", default=None)
_PAGING_CONTEXT = contextvars.ContextVar("shipping_pagination", default=None)


def _parallel_reads(items, read):
    """At most three outstanding reads; keep writes and checkpoints on the caller."""
    with ThreadPoolExecutor(max_workers=3, thread_name_prefix="shipping-read") as pool:
        for offset in range(0, len(items), 3):
            sync_control.checkpoint()
            batch = items[offset:offset + 3]
            futures = [pool.submit(contextvars.copy_context().run, read, item) for item in batch]
            for item, future in zip(batch, futures):
                result = future.result()
                sync_control.checkpoint()
                yield item, result


def _read_shipment_labels(shipment):
    # Worker threads only read the API. The coordinator commits each complete
    # shipment before marking its version checked, including empty responses.
    sink = _BATCH_SINK.set(None)
    paging = _PAGING_CONTEXT.set(None)
    try:
        return _all_pages("/labels", "labels", {"shipment_id": shipment["shipment_id"]})
    finally:
        _BATCH_SINK.reset(sink)
        _PAGING_CONTEXT.reset(paging)


def _refresh_shipment_labels(page_id, shipments, *, force=False):
    with get_db() as conn:
        states = {row["source"]: _json(row["payload_json"], {}) for row in conn.execute(
            "SELECT source,payload_json FROM shipping_source_state WHERE source LIKE ?",
            ("shipping-labels:" + page_id + ":%",))}
    due = []
    for shipment in shipments:
        shipment = dict(shipment)
        key = "shipping-labels:" + page_id + ":" + shipment["shipment_id"]
        prior = states.get(key, {})
        version = [shipment.get("modified_at") or "", shipment.get("shipment_status") or ""]
        if not force and "label_count" in prior and prior.get("version") == version and time.time() - float(prior.get("checked_epoch") or 0) < 600:
            continue
        due.append({**shipment, "state_key": key, "version": version})
    for shipment, labels in _parallel_reads(due, _read_shipment_labels):
        _persist_batch(page_id, [], labels)
        shipping_shopify.save_state(shipment["state_key"], {"version": shipment["version"], "checked_epoch": time.time(), "label_count": len(labels), "last_success_at": _iso_now()})
        sync_control.progress("Fetching ShipStation labels")
        yield from labels

def _all_pages(
    path: str,
    result_key: str,
    params: dict[str, Any] | None = None,
    *,
    max_pages: int | None = None,
) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    context = _PAGING_CONTEXT.get() if max_pages is None and result_key in {"shipments", "labels"} else None
    request_id = hashlib.sha256(json.dumps([path, result_key, params or {}], sort_keys=True).encode()).hexdigest()
    cursor = context["plan"].get("requests", {}).get(request_id, {}) if context else {}
    if cursor.get("done"):
        return []  # Earlier batches were committed before this cursor advanced.
    page = int(cursor.get("next_page") or 1)
    def save_cursor(next_page, done):
        if context:
            context["plan"].setdefault("requests", {})[request_id] = {"next_page": next_page, "done": done}
            shipping_shopify.save_state("shipstation-pagination:" + context["page_id"], context["plan"])
    # ShipStation returns HTTP 400 when page * page_size exceeds 10,000.
    # Stop at the documented boundary instead of turning an otherwise
    # successful background refresh into a stale-data warning.
    page_limit = max(1, MAX_PAGINATION_OFFSET // PAGE_SIZE)
    while page <= page_limit:
        sync_control.checkpoint()
        body = _request(path, {**(params or {}), "page": page, "page_size": PAGE_SIZE})
        if page == 1 and max_pages is None and int(body.get("pages") or 0) > page_limit:
            options = params or {}
            prefix = "modified_at" if options.get("modified_at_start") else "created_at"
            start, end = _parse_datetime(options.get(prefix + "_start")), _parse_datetime(options.get(prefix + "_end"))
            if not start or not end or end - start <= timedelta(seconds=1):
                raise RuntimeError("ShipStation result exceeds pagination coverage; narrow the date range")
            midpoint = start + (end - start) / 2
            left = _all_pages(path, result_key, {**options, prefix + "_end": midpoint.isoformat()})
            right = _all_pages(path, result_key, {**options, prefix + "_start": midpoint.isoformat()})
            key = "shipment_id" if result_key == "shipments" else "label_id"
            save_cursor(1, True)
            return list({str(item.get(key)): item for item in left + right}.values())
        batch = body.get(result_key)
        if not isinstance(batch, list):
            if not isinstance(body.get("data"), list):
                raise RuntimeError(f"ShipStation returned an invalid {result_key} response; cached data retained")
            batch = body["data"]
        batch = [item for item in batch if isinstance(item, dict)]
        sink = _BATCH_SINK.get()
        if sink and result_key in {"shipments", "labels"}:
            sink(result_key, batch)
        rows.extend(batch)
        total_pages = int(body.get("pages") or body.get("total_pages") or 0)
        complete = bool((total_pages and page >= total_pages) or (not total_pages and len(batch) < PAGE_SIZE))
        save_cursor(page + 1, complete)
        if complete:
            break
        if max_pages is not None and page >= max_pages:
            break
        page += 1
    if page > page_limit:
        raise RuntimeError("ShipStation pagination coverage is incomplete; previous data retained")
    return rows


def _normalise_items(shipment: dict[str, Any]) -> list[dict[str, Any]]:
    raw_items = shipment.get("items") or shipment.get("shipment_items") or []
    result: list[dict[str, Any]] = []
    if not isinstance(raw_items, list):
        return result
    for item in raw_items:
        if not isinstance(item, dict):
            continue
        result.append({
            "sku": str(_first(item, "sku", "item_sku") or ""),
            "name": str(_first(item, "name", "description", "title") or ""),
            "quantity": _first(item, "quantity", "qty") or 0,
            "image_url": str(_first(item, "image_url", "image") or ""),
        })
    return result


def _event_time(event: dict[str, Any]) -> str:
    return str(_first(event, "occurred_at", "event_datetime", "event_date", "date_time", "timestamp") or "")


def _tracking_details(label_id: str) -> dict[str, Any]:
    body = _request(f"/labels/{quote_plus(label_id)}/track")
    return {**tracking_details(body), "tracking_number": str(body.get("tracking_number") or "")}


def _refresh_label_tracking(page_id, labels):
    """Commit each successful tracking read before setting its retry cooldown."""
    by_id = {str(label["label_id"]): label for label in labels}
    def read_tracking(lid):
        try:
            return _tracking_details(lid), ""
        except Exception as exc:
            return None, "Tracking check failed: " + str(exc)[:250]
    results = {}
    for lid, (result, error) in _parallel_reads(list(by_id), read_tracking):
        if error:
            prior = shipping_shopify.state("tracking:" + lid)
            shipping_shopify.save_state("tracking:" + lid, {**prior, "attempt_epoch": time.time(), "error": error})
        else:
            results[lid] = result
            _persist_batch(page_id, [], [by_id[lid]], {lid: result})
            shipping_shopify.save_state("tracking:" + lid, {"attempt_epoch": time.time(), "last_success_at": _iso_now(), "error": "", "details": result})
        sync_control.progress("Fetching ShipStation tracking")
    return results


def _backfill_delivery_times(page_id, *, force=False):
    # Label metadata confirms delivery without giving a timestamp. Fetch these
    # details before history pagination, which can take many minutes to finish.
    labels = {}
    attempts = {}
    with get_db() as conn:
        states = {row["source"].removeprefix("tracking:"): _json(row["payload_json"], {}) for row in conn.execute("SELECT source,payload_json FROM shipping_source_state WHERE source LIKE 'tracking:%'")}
    for package in _shared_package_rows(page_id):
        if not delivered(package) or _is_void(package):
            continue
        raw = _json(package.get("raw_json"), {})
        if (raw.get("tracking") or {}).get("delivered_at") or not raw.get("label") or raw.get("is_return") or raw["label"].get("is_return_label"):
            continue
        lid = package["label_id"]
        prior = states.get(lid, {})
        attempted = float(prior.get("attempt_epoch") or 0)
        if not force and time.time() - attempted < 600:
            continue
        labels[lid] = raw["label"]
        attempts[lid] = attempted
    due = sorted(labels, key=lambda lid: attempts[lid])[:30]
    _refresh_label_tracking(page_id, [labels[lid] for lid in due])


def refresh_visible_tracking(page_id, shipment_ids, *, force=False):
    """Hydrate a bounded set of visible orders independently of history imports."""
    ensure_schema()
    lock = _TRACKING_LOCKS[page_id]
    if not lock.acquire(blocking=False):
        return "busy"
    try:
        interval = max(600, sync_control.sync_interval(page_id))
        ids = list(dict.fromkeys(shipment_ids))[:100]
        if not ids or sync_control.state(page_id).get("paused"):
            return "paused"
        with get_db() as conn:
            shipments = [dict(row) for row in conn.execute(
                "SELECT shipment_id,shipment_status,modified_at,store_id FROM custom_page_shipping_orders WHERE page_id=? AND shipment_id IN (" + ",".join("?" for _ in ids) + ")",
                [page_id, *ids]) if row["store_id"] in STORES]
            states = {row["source"].removeprefix("tracking:"): _json(row["payload_json"], {}) for row in conn.execute("SELECT source,payload_json FROM shipping_source_state WHERE source LIKE 'tracking:%'")}
            label_checks = {row["source"].removeprefix("shipping-labels:" + page_id + ":"): _json(row["payload_json"], {}) for row in conn.execute(
                "SELECT source,payload_json FROM shipping_source_state WHERE source LIKE ?", ("shipping-labels:" + page_id + ":%",))}
        packages = _shared_package_rows(page_id, [row["shipment_id"] for row in shipments])
        labelled = {p["shipment_id"] for p in packages if p.get("label_id")}
        missing = [row for row in shipments if row["shipment_status"] in {"label_purchased", "shipped"} and row["shipment_id"] not in labelled]
        # Cover a full visible table page. Rotate larger requests by last check
        # so shipments with genuinely empty label responses cannot starve others.
        if not force:
            missing = [row for row in missing if time.time() - float(label_checks.get(row["shipment_id"], {}).get("checked_epoch") or 0) >= interval]
        missing.sort(key=lambda row: float(label_checks.get(row["shipment_id"], {}).get("checked_epoch") or 0))
        labels = {str(label["label_id"]): label for label in _refresh_shipment_labels(page_id, missing[:50], force=force)}
        for package in packages:
            if _is_void(package):
                continue
            raw = _json(package.get("raw_json"), {})
            label = raw.get("label")
            if label and not raw.get("is_return") and not label.get("is_return_label"):
                labels[package["label_id"]] = label
        due = []
        for lid, label in labels.items():
            if label.get("voided") or label.get("is_return_label") or str(label.get("status") or "").lower() in {"voided", "cancelled", "canceled"}:
                continue
            prior = states.get(lid, {})
            details = prior.get("details") or {}
            if not force and delivered(details) and details.get("delivered_at") and details.get("events"):
                # Materialize shared successful tracking facts on this page too.
                _persist_batch(page_id, [], [label], {lid: details})
                continue
            if force or time.time() - float(prior.get("attempt_epoch") or 0) >= interval:
                due.append(label)
        due.sort(key=lambda label: float(states.get(str(label["label_id"]), {}).get("attempt_epoch") or 0))
        _refresh_label_tracking(page_id, due[:60])
        pending_labels = any(time.time() - float(label_checks.get(row["shipment_id"], {}).get("checked_epoch") or 0) >= interval for row in missing[50:])
        pending_tracking = any(time.time() - float(states.get(str(label["label_id"]), {}).get("attempt_epoch") or 0) >= interval for label in due[60:])
        return "partial" if pending_labels or pending_tracking else "complete"
    finally:
        lock.release()


def clear_shipping_source_cache():
    """Discard replaceable source facts while retaining all staff-authored work."""
    global _STORE_NAMES, _CARRIER_NAMES
    ensure_schema()
    with get_db(write=True) as conn:
        counts = {}
        for table in ("custom_page_shipping_packages", "custom_page_shipping_sync_state", "shipping_shopify_orders", "shipping_order_dates"):
            counts[table] = conn.execute(f"DELETE FROM {table}").rowcount
        # Work references shipment identities. Keep those identities, but hide
        # their old source facts until the shipment is fetched again.
        counts["custom_page_shipping_orders"] = conn.execute("""DELETE FROM custom_page_shipping_orders
            WHERE NOT EXISTS (SELECT 1 FROM custom_page_shipping_work w
                              WHERE w.page_id=custom_page_shipping_orders.page_id AND w.shipment_id=custom_page_shipping_orders.shipment_id)""").rowcount
        conn.execute("UPDATE custom_page_shipping_orders SET synced_at=''")
        counts["shipping_source_state"] = conn.execute("DELETE FROM shipping_source_state WHERE source NOT LIKE 'shipping-job:%'").rowcount
    _STORE_NAMES = (0.0, {})
    _CARRIER_NAMES = (0.0, {})
    return counts


def _tracking_url(carrier: str, tracking_number: str) -> str:
    if not tracking_number:
        return ""
    lowered = carrier.casefold()
    encoded = quote_plus(tracking_number)
    if "ups" in lowered:
        return f"https://www.ups.com/track?tracknum={encoded}"
    if "fedex" in lowered:
        return f"https://www.fedex.com/fedextrack/?trknbr={encoded}"
    if "usps" in lowered:
        return f"https://tools.usps.com/go/TrackConfirmAction?tLabels={encoded}"
    if "dhl" in lowered:
        return f"https://www.dhl.com/global-en/home/tracking.html?tracking-id={encoded}"
    return ""



def _shared_package_rows(page_id, shipment_ids=None):
    """Use the newest complete label snapshot, matched by shipment AND store.

    A label's packages must come from the same snapshot so an obsolete package
    removed by a label refresh cannot reappear from another page's old cache.
    Staff work remains scoped to its page.
    """
    params = [page_id, *STORES]
    scope = ""
    if shipment_ids is not None:
        shipment_ids = list(set(shipment_ids))
        if not shipment_ids:
            return []
        scope = " AND p.shipment_id IN (" + ",".join("?" for _ in shipment_ids) + ")"
        params.extend(shipment_ids)
    with get_db() as conn:
        rows = [dict(row) for row in conn.execute(f"""
            WITH snapshots AS (
                SELECT p.shipment_id,p.label_id,p.page_id,MAX(p.synced_at) AS checked
                FROM custom_page_shipping_packages p
                JOIN custom_page_shipping_orders target ON target.shipment_id=p.shipment_id AND target.page_id=?
                JOIN custom_page_shipping_orders source ON source.page_id=p.page_id AND source.shipment_id=p.shipment_id AND source.store_id=target.store_id
                WHERE target.store_id IN ({','.join('?' for _ in STORES)}) {scope}
                GROUP BY p.shipment_id,p.label_id,p.page_id
            ), ranked AS (
                SELECT *,ROW_NUMBER() OVER (PARTITION BY shipment_id,label_id ORDER BY checked DESC,page_id) AS position FROM snapshots
            )
            SELECT p.* FROM custom_page_shipping_packages p JOIN ranked r
              ON r.position=1 AND r.shipment_id=p.shipment_id AND r.label_id=p.label_id AND r.page_id=p.page_id
            """, params).fetchall()]
        local = {row["package_id"]: row["synced_at"] for row in conn.execute("SELECT package_id,synced_at FROM custom_page_shipping_packages WHERE page_id=?", (page_id,))}
    # Materialize reused facts without changing their source timestamps. A page
    # must retain them even if the page that originally imported them is deleted.
    copies = defaultdict(list)
    for row in rows:
        if row["page_id"] != page_id:
            copies[row["label_id"]].append(row)
    changed = {label: snapshot for label, snapshot in copies.items() if any(local.get(row["package_id"], "") < row["synced_at"] for row in snapshot)}
    if changed:
        with get_db(write=True) as conn:
            if not conn.execute("SELECT 1 FROM custom_pages WHERE id=?", (page_id,)).fetchone():
                return []
            for label, snapshot in changed.items():
                newest = snapshot[0]["synced_at"]
                latest = conn.execute("SELECT MAX(synced_at) FROM custom_page_shipping_packages WHERE page_id=? AND label_id=?", (page_id, label)).fetchone()[0]
                if latest and latest > newest:
                    continue  # A sync committed fresher facts after our read.
                conn.execute("DELETE FROM custom_page_shipping_packages WHERE page_id=? AND label_id=?", (page_id, label))
                columns = list(snapshot[0])
                for row in snapshot:
                    conn.execute(f"INSERT INTO custom_page_shipping_packages ({','.join(columns)}) VALUES ({','.join('?' for _ in columns)})", [page_id if name == "page_id" else row[name] for name in columns])
    return rows


def _persist_batch(page_id, shipments, labels, tracking_results=None):
    tracking_results = tracking_results or {}
    if shipments and labels:
        # Make new shipment identities visible to the shared-fact lookup before
        # applying labels; a sparse label response must not hide verified facts
        # already imported by a different page.
        _persist_batch(page_id, shipments, [])
        shipments = []
    now = _iso_now()
    known_tracking = {row["package_id"]: row for row in _shared_package_rows(page_id, [str(label.get("shipment_id") or "") for label in labels])} if labels else {}
    with get_db(write=True) as conn:
        if not conn.execute("SELECT 1 FROM custom_pages WHERE id=?", (page_id,)).fetchone():
            raise sync_control.SyncStopped()
        for shipment in shipments:
            if not store_included(shipment):
                continue
            if not includes(_first(shipment, "created_at", "create_date")):
                continue
            shipment_id = str(_first(shipment, "shipment_id", "id") or "").strip()
            if not shipment_id:
                continue
            advanced = shipment.get("advanced_options") if isinstance(shipment.get("advanced_options"), dict) else {}
            conn.execute(
                """INSERT INTO custom_page_shipping_orders
                   (page_id, shipment_id, order_number, store_id, store_name, shipment_status,
                    ship_by_date, hold_until_date, created_at, modified_at, items_json, raw_json, synced_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(page_id, shipment_id) DO UPDATE SET
                     order_number=excluded.order_number, store_id=excluded.store_id,
                     store_name=excluded.store_name, shipment_status=excluded.shipment_status,
                     ship_by_date=excluded.ship_by_date, hold_until_date=excluded.hold_until_date,
                     created_at=excluded.created_at, modified_at=excluded.modified_at,
                     items_json=excluded.items_json, raw_json=excluded.raw_json, synced_at=excluded.synced_at""",
                (
                    page_id, shipment_id,
                    str(_first(shipment, "shipment_number", "order_number", "external_order_id", "external_shipment_id") or ""),
                    str(_first(shipment, "store_id", "order_source_code") or advanced.get("store_id") or ""),
                    str(_first(shipment, "store_name", "order_source_name", "order_source_code") or ""),
                    str(_first(shipment, "shipment_status", "status") or ""),
                    str(_first(shipment, "ship_by_date", "requested_shipping_date") or ""),  # ship_date is when it shipped, not a deadline
                    str(_first(shipment, "hold_until_date", "hold_until") or ""),
                    str(_first(shipment, "created_at", "create_date") or ""),
                    str(_first(shipment, "modified_at", "update_date") or ""),
                    json.dumps(_normalise_items(shipment), ensure_ascii=False),
                    json.dumps(shipment, ensure_ascii=False, default=str), now,
                ),
            )

        if not labels:
            return
        valid_shipments = {str(row["shipment_id"]) for row in conn.execute("SELECT shipment_id,store_id FROM custom_page_shipping_orders WHERE page_id=?", (page_id,)).fetchall() if row["store_id"] in STORES}
        for label in labels:
            label_id = str(_first(label, "label_id", "id") or "").strip()
            shipment_id = str(_first(label, "shipment_id", "external_shipment_id") or "").strip()
            if not label_id or shipment_id not in valid_shipments:
                continue
            label_status = "voided" if bool(label.get("voided")) else str(_first(label, "label_status", "status") or "")
            is_void = any(token in label_status.casefold() for token in ("void", "cancel")) or bool(label.get("is_return_label"))
            raw_packages = label.get("packages") if isinstance(label.get("packages"), list) else []
            package_sources = [p if isinstance(p, dict) else {} for p in raw_packages] or [{}]
            # ShipStation's tracking endpoint is label-scoped. Request it
            # once, then use any package-specific facts returned inline.
            shared_tracking: dict[str, Any] | None = tracking_results.get(label_id)
            label_tracking_number = str(_first(label, "tracking_number", "tracking") or "")
            shared_tracking = shared_tracking or shipping_shopify.state("tracking:" + label_id).get("details")
            for package_index, package_source in enumerate(package_sources):
                package_source = package_source if isinstance(package_source, dict) else {}
                package_id = f"{label_id}:{package_source.get('shipment_package_id') or package_source.get('tracking_number') or package_index + 1}"
                previous = known_tracking.get(package_id, {})
                tracking_number = str(_first(package_source, "tracking_number", "tracking") or label_tracking_number)
                multiple_tracking = len({str(p.get("tracking_number") or label_tracking_number) for p in package_sources if isinstance(p, dict)}) > 1
                matched_tracking = shared_tracking if shared_tracking and (not multiple_tracking or shared_tracking.get("tracking_number") == tracking_number) else None
                previous_tracking = _json(previous.get("raw_json"), {}).get("tracking") or {}
                if previous.get("tracking_number") == tracking_number and previous_tracking:
                    prior_time = _parse_datetime(previous_tracking.get("last_scan_at"))
                    next_time = _parse_datetime((matched_tracking or {}).get("last_scan_at"))
                    if not matched_tracking or (prior_time and (not next_time or next_time < prior_time)) or (moving(previous_tracking) and str(matched_tracking.get("tracking_status") or "").upper() in {"", "UN", "UNKNOWN"}):
                        matched_tracking = previous_tracking
                # Label metadata can say in_transit even for NY (not yet in
                # system). Only the matching tracking response proves custody.
                tracking = matched_tracking or {
                    "tracking_status": "DE" if not multiple_tracking and label.get("tracking_status") == "delivered" else "UN", "accepted_at": "", "last_scan_at": "",
                    "estimated_delivery_at": "", "delivered_at": "",
                    "tracking_url": str(package_source.get("tracking_url") or label.get("tracking_url") or ""),
                    "events": [],
                }
                tracking_checked_at = shipping_shopify.state("tracking:" + label_id).get("last_success_at") or previous.get("tracking_checked_at") or ""
                carrier = str(_first(package_source, "carrier_code", "carrier_id", "carrier") or _first(label, "carrier_code", "carrier_id", "carrier") or previous.get("carrier_code") or "")
                tracking_url = tracking["tracking_url"] or _tracking_url(carrier, tracking_number)
                conn.execute(
                    """INSERT INTO custom_page_shipping_packages
                       (page_id, package_id, label_id, shipment_id, tracking_number, label_status, tracking_status,
                        carrier_code, service_code, label_created_at, accepted_at, last_scan_at,
                        estimated_delivery_at, delivered_at, tracking_url, events_json,
                        tracking_checked_at, raw_json, synced_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                       ON CONFLICT(page_id, package_id) DO UPDATE SET
                         label_id=excluded.label_id, shipment_id=excluded.shipment_id,
                         tracking_number=excluded.tracking_number, label_status=excluded.label_status,
                         tracking_status=excluded.tracking_status, carrier_code=excluded.carrier_code,
                         service_code=excluded.service_code, label_created_at=excluded.label_created_at,
                         accepted_at=excluded.accepted_at, last_scan_at=excluded.last_scan_at,
                         estimated_delivery_at=excluded.estimated_delivery_at,
                         delivered_at=excluded.delivered_at, tracking_url=excluded.tracking_url,
                         events_json=excluded.events_json, tracking_checked_at=excluded.tracking_checked_at,
                         raw_json=excluded.raw_json, synced_at=excluded.synced_at""",
                    (
                        page_id, package_id, label_id, shipment_id, tracking_number, label_status,
                        tracking["tracking_status"], carrier,
                        str(_first(package_source, "service_code", "service_type", "service") or _first(label, "service_code", "service_type", "service") or previous.get("service_code") or ""),
                        str(_first(label, "created_at", "label_created_at") or ""),
                        tracking["accepted_at"], tracking["last_scan_at"], tracking["estimated_delivery_at"],
                        tracking["delivered_at"], tracking_url,
                        json.dumps(tracking["events"], ensure_ascii=False), tracking_checked_at,
                        json.dumps({"label": label, "package": package_source, "tracking": tracking, "is_return": bool(label.get("is_return_label"))}, ensure_ascii=False, default=str), now,
                    ),
                )
            valid_ids = [f"{label_id}:{p.get('shipment_package_id') or p.get('tracking_number') or i + 1}" for i, p in enumerate(package_sources)]
            conn.execute(f"DELETE FROM custom_page_shipping_packages WHERE page_id=? AND label_id=? AND package_id NOT IN ({','.join('?' for _ in valid_ids)})", (page_id, label_id, *valid_ids))


def _sync_shipstation_page(
    page_id: str,
    *,
    force_tracking: bool = False,
    max_pages: int | None = None,
    include_tracking: bool = True,
    search: str = "",
    seed_only: bool = False,
) -> dict[str, Any]:
    ensure_schema()
    lock = _SYNC_LOCKS[page_id]
    if not lock.acquire(blocking=False):
        return {"status": "running"}
    attempted_at = _iso_now()
    def persist(kind, batch):
        _persist_batch(page_id, batch if kind == "shipments" else [], batch if kind == "labels" else [])
        sync_control.progress("Fetching ShipStation " + ("orders" if kind == "shipments" else "labels"))
    sink_token = _BATCH_SINK.set(persist if not max_pages else None)
    paging_token = _PAGING_CONTEXT.set(None)
    try:
        prune_expired(page_id)
        with get_db() as conn:
            allowed_ids = {str(row["shipment_id"]) for row in conn.execute("SELECT shipment_id,store_id FROM custom_page_shipping_orders WHERE page_id=?", (page_id,)) if row["store_id"] in STORES}
        if seed_only:
            batch = []
            for store_id in STORES:
                if len(batch) >= 40:
                    break
                body = _request("/shipments", {"store_id": store_id, "page": 1, "page_size": min(6, 40 - len(batch)), "sort_by": "modified_at", "sort_dir": "desc", "created_at_start": cutoff().isoformat()})
                rows = body.get("shipments")
                if not isinstance(rows, list):
                    raise RuntimeError("ShipStation returned an invalid shipments response")
                batch.extend(row for row in rows if store_included(row))
                _persist_batch(page_id, rows, [])
            batch = sorted(batch, key=lambda row: row.get("modified_at") or "", reverse=True)[:40]
            _persist_batch(page_id, batch, [])
            prior = shipping_shopify.state("shipstation:" + page_id)
            shipping_shopify.save_state("shipstation:" + page_id, {**prior, "status": "partial"})
            with get_db(write=True) as conn:
                conn.execute("INSERT INTO custom_page_shipping_sync_state(page_id,last_attempt_at,shipments_seen) VALUES (?,?,?) ON CONFLICT(page_id) DO UPDATE SET last_attempt_at=excluded.last_attempt_at,shipments_seen=excluded.shipments_seen,last_error=''", (page_id,attempted_at,len(batch)))
            return {"status": "success", "shipments": len(batch), "labels": 0}
        if include_tracking:
            _backfill_delivery_times(page_id, force=force_tracking)
        # Metadata belongs to background synchronization, never the dashboard read.
        _carrier_names()
        lookback_days = DAYS
        # ShipStation stops paging at 10,000 rows, and a large 90-day window can hold more than
        # that. Fetch in 30-day slices so every slice stays well under the cap.
        windows: list[tuple[str, str]] = []
        end = datetime.now(timezone.utc)
        source_state = shipping_shopify.state("shipstation:" + page_id)
        last_complete = _parse_datetime(source_state.get("last_complete_at")) if source_state.get("window_days") == DAYS else None
        floor = max(cutoff(end), last_complete - timedelta(minutes=5)) if last_complete and not max_pages else cutoff(end)
        created_floor = cutoff(end).isoformat()
        if not max_pages and not search:
            plan = shipping_shopify.state("shipstation-pagination:" + page_id)
            saved_end = _parse_datetime(plan.get("window_end"))
            saved_floor = _parse_datetime(plan.get("window_floor"))
            if plan.get("store_scope") == list(STORES) and saved_end and saved_floor and cutoff(end) < saved_end <= end and saved_floor < saved_end:
                end, floor = saved_end, saved_floor
                created_floor = plan["created_floor"]
            else:
                plan = {"window_end": end.isoformat(), "window_floor": floor.isoformat(), "created_floor": created_floor, "store_scope": list(STORES), "requests": {}}
            shipping_shopify.save_state("shipstation-pagination:" + page_id, plan)
            _PAGING_CONTEXT.set({"page_id": page_id, "plan": plan})
        import_watermark = end.isoformat()
        while end > floor:
            start = max(floor, end - timedelta(days=30))
            windows.append((start.isoformat(), end.isoformat()))
            end = start
        shipments: list[dict[str, Any]] = []
        labels: list[dict[str, Any]] = []
        if not search and not max_pages:
            shared_ids = {row["shipment_id"] for row in _shared_package_rows(page_id)}
            with get_db() as conn:
                priority = [dict(row) for row in conn.execute("SELECT shipment_id,modified_at,shipment_status,store_id FROM custom_page_shipping_orders WHERE page_id=? AND shipment_status IN ('label_purchased','shipped') ORDER BY created_at DESC", (page_id,)) if row["store_id"] in STORES and row["shipment_id"] not in shared_ids]
            labels.extend(_refresh_shipment_labels(page_id, priority[:MISSING_LABEL_BATCH]))
        for start, end_at in ([] if search else windows):
            for store_id in STORES:
                batch = _all_pages("/shipments", "shipments", {"store_id": store_id, "modified_at_start": start, "modified_at_end": end_at, "created_at_start": created_floor, "sort_by": "modified_at", "sort_dir": "desc"}, max_pages=max_pages)
                shipments.extend(row for row in batch if store_included(row))
                # Labels have no store filter: scope by the verified shipment instead.
                # Re-read the changed shipments' labels, including voided labels.
                with get_db() as conn:
                    changed = conn.execute("SELECT shipment_id,modified_at,shipment_status FROM custom_page_shipping_orders WHERE page_id=? AND store_id=? AND shipment_status IN ('label_purchased','shipped') AND julianday(modified_at)>=julianday(?) AND julianday(modified_at)<=julianday(?)", (page_id, store_id, start, end_at)).fetchall()
                labels.extend(_refresh_shipment_labels(page_id, changed, force=force_tracking))
            if max_pages is not None:
                break  # quick first sync: newest slice only
        if search:
            for store_id in STORES:
                shipments += _all_pages("/shipments", "shipments", {"store_id": store_id, "shipment_number": search.lstrip("#"), "created_at_start": cutoff().isoformat()})
            shipments = [s for s in shipments if store_included(s) and str(s.get("shipment_number") or "").lstrip("#").casefold() == search.lstrip("#").casefold()]
            # Tracking searches use already scoped shipments; never download account-wide labels.
            with get_db() as conn:
                matching = conn.execute("SELECT DISTINCT o.raw_json FROM custom_page_shipping_orders o JOIN custom_page_shipping_packages p ON p.page_id=o.page_id AND p.shipment_id=o.shipment_id WHERE o.page_id=? AND p.tracking_number=?", (page_id, search)).fetchall()
            known_ids = {s["shipment_id"] for s in shipments}
            shipments.extend(raw for row in matching if store_included(raw := _json(row["raw_json"], {})) and raw.get("shipment_id") not in known_ids)
            for s in shipments:
                labels += _all_pages("/labels", "labels", {"shipment_id": s["shipment_id"]})
        # Shipments ShipStation marks as labelled but whose label never reached
        # us (missed by an interrupted or page-limited pass) show 0 packages.
        # Fetch those labels directly by shipment, a bounded batch per sync.
        seen = {str(_first(label, "shipment_id") or "") for label in labels}
        if max_pages:
            _persist_batch(page_id, shipments, [])
        shared_packages = _shared_package_rows(page_id)
        stored = {str(row["shipment_id"]) for row in shared_packages if row.get("label_id")}
        with get_db() as conn:
            missing = [str(row["shipment_id"]) for row in conn.execute(
                "SELECT shipment_id FROM custom_page_shipping_orders WHERE page_id=? AND shipment_status IN ('label_purchased','shipped') ORDER BY created_at DESC",
                (page_id,),
            )]
        missing += [str(_first(item, "shipment_id") or "") for item in shipments if str(_first(item, "shipment_status") or "") in {"label_purchased", "shipped"}]
        allowed_ids.update(str(s.get("shipment_id")) for s in shipments)
        candidates = list(dict.fromkeys(item for item in missing if item and item in allowed_ids and item not in stored and item not in seen))
        candidates.sort(key=lambda sid: float(shipping_shopify.state("label-lookup:" + sid).get("attempt_epoch") or 0))
        lookup_ids = candidates[:5 if max_pages else MISSING_LABEL_BATCH]
        if max_pages:
            # Page-limited callers do not use the streaming sink. Commit their
            # shipment identities before recording any completed label lookup.
            _persist_batch(page_id, shipments, [])
        lookup_set = set(lookup_ids)
        with get_db() as conn:
            lookup_rows = [dict(row) for row in conn.execute("SELECT shipment_id,modified_at,shipment_status FROM custom_page_shipping_orders WHERE page_id=?", (page_id,)) if row["shipment_id"] in lookup_set]
        lookup_rows = list({row["shipment_id"]: row for row in lookup_rows + [row for row in shipments if row.get("shipment_id") in lookup_set]}.values())
        try:
            labels.extend(_refresh_shipment_labels(page_id, lookup_rows, force=force_tracking))
        finally:
            for shipment_id in lookup_ids:
                shipping_shopify.save_state("label-lookup:" + shipment_id, {"attempt_epoch": time.time()})
        # Sweep cached open labels independently of the newest API page.
        stored_packages = _shared_package_rows(page_id)
        seen_labels = {str(l.get("label_id")) for l in labels}
        pending_labels = {}
        incomplete_deliveries = set()
        for p in stored_packages:
            if p["shipment_id"] not in allowed_ids:
                continue
            raw = _json(p.get("raw_json"), {})
            details = raw.get("tracking") or {}
            missing_delivery_details = delivered(p) and (not details.get("delivered_at") or not details.get("last_scan_at") or not details.get("events"))
            if missing_delivery_details and not _is_void(p):
                incomplete_deliveries.add(p["label_id"])
            if not _is_void(p) and (force_tracking or not delivered(p) or missing_delivery_details):
                if raw.get("label"):
                    pending_labels[p["label_id"]] = raw["label"]
        # Rotate by last attempted check, including failures, to avoid one
        # unsupported carrier starving all other packages.
        with get_db() as conn:
            tracking_states = {row["source"].removeprefix("tracking:"): _json(row["payload_json"], {}) for row in conn.execute("SELECT source,payload_json FROM shipping_source_state WHERE source LIKE 'tracking:%'")}
        pending = sorted((lid for lid in pending_labels if force_tracking or time.time() - float(tracking_states.get(lid, {}).get("attempt_epoch") or 0) >= 600), key=lambda lid: (lid not in incomplete_deliveries, float(tracking_states.get(lid, {}).get("attempt_epoch") or 0)))
        def read_label(lid):
            try:
                return _request("/labels/" + quote_plus(lid))
            except Exception:
                return pending_labels[lid]
        label_reads = [lid for lid in pending[:100] if lid not in seen_labels] if include_tracking else []
        for lid, label in _parallel_reads(label_reads, read_label):
            labels.append(label)
            seen_labels.add(lid)
        tracking_results = {}
        if include_tracking:
            candidates = list({str(l.get("label_id")): l for l in labels}.values())
            candidates.sort(key=lambda l: (str(l.get("label_id")) not in incomplete_deliveries, l.get("tracking_status") == "delivered", float(tracking_states.get(str(l.get("label_id")), {}).get("attempt_epoch") or 0)))
            due = []
            for label in candidates:
                lid = str(label.get("label_id") or "")
                if not lid or label.get("voided") or str(label.get("status") or "").lower() == "voided" or label.get("is_return_label"):
                    continue
                prior = tracking_states.get(lid, {})
                if not force_tracking and time.time() - float(prior.get("attempt_epoch") or 0) < 600:
                    continue
                due.append(lid)
            due_ids = set(due[:100])
            tracking_results = _refresh_label_tracking(page_id, [label for label in candidates if str(label.get("label_id")) in due_ids])
        _persist_batch(page_id, shipments, labels, tracking_results)
        now = _iso_now()
        with get_db(write=True) as conn:
            conn.execute(
                """INSERT INTO custom_page_shipping_sync_state
                   (page_id, last_attempt_at, last_success_at, last_error, shipments_seen, labels_seen)
                   VALUES (?, ?, ?, '', ?, ?)
                   ON CONFLICT(page_id) DO UPDATE SET last_attempt_at=excluded.last_attempt_at,
                     last_success_at=excluded.last_success_at, last_error='',
                     shipments_seen=excluded.shipments_seen, labels_seen=excluded.labels_seen""",
                (page_id, attempted_at, now, len(shipments), len(labels)),
            )
        if not max_pages and not search:
            shipping_shopify.save_state("shipstation:" + page_id, {"last_complete_at": import_watermark, "status": "connected", "window_days": DAYS})
            shipping_shopify.save_state("shipstation-pagination:" + page_id, {})
        elif max_pages:
            shipping_shopify.save_state("shipstation:" + page_id, {**source_state, "status": "partial"})
        return {"status": "success", "shipments": len(shipments), "labels": len(labels), "last_success_at": now}
    except Exception as exc:
        with get_db(write=True) as conn:
            conn.execute(
                """INSERT INTO custom_page_shipping_sync_state(page_id, last_attempt_at, last_error)
                   VALUES (?, ?, ?) ON CONFLICT(page_id) DO UPDATE SET
                   last_attempt_at=excluded.last_attempt_at, last_error=excluded.last_error""",
                (page_id, attempted_at, str(exc)[:1000]),
            )
        raise
    finally:
        _BATCH_SINK.reset(sink_token)
        _PAGING_CONTEXT.reset(paging_token)
        lock.release()


def _json(value: Any, fallback: Any) -> Any:
    try:
        parsed = json.loads(str(value or ""))
        return parsed
    except (TypeError, ValueError):
        return fallback


def _status_words(value: str) -> str:
    return re.sub(r"[_-]+", " ", str(value or "")).strip()


def _is_void(package: dict[str, Any]) -> bool:
    return any(token in str(package.get("label_status") or "").casefold() for token in ("void", "cancel"))


def _is_delivered(package: dict[str, Any]) -> bool:
    return delivered(package)


def _latest_package(packages: Iterable[dict[str, Any]]) -> dict[str, Any] | None:
    values = list(packages)
    return max(values, key=lambda item: str(item.get("last_scan_at") or item.get("label_created_at") or ""), default=None)


_STORE_NAMES: tuple[float, dict[str, str]] = (0.0, {})
_CARRIER_NAMES: tuple[float, dict[str, str]] = (0.0, {})


def _carrier_names():
    global _CARRIER_NAMES
    fetched, names = _CARRIER_NAMES
    if not names:
        names = shipping_shopify.state("shipstation:carriers").get("names") or {}
    if names and time.monotonic() - fetched < 3600:
        return names
    try:
        carriers = _all_pages("/carriers", "carriers")
        names = {str(key): str(c.get("friendly_name") or c.get("carrier_code") or c.get("carrier_id")) for c in carriers for key in (c.get("carrier_id"), c.get("carrier_code")) if key}
        for carrier in carriers:
            for service in carrier.get("services") or []:
                if service.get("service_code") and service.get("name"):
                    for key in (carrier.get("carrier_id"), carrier.get("carrier_code")):
                        if key:
                            names[f"service:{key}:{service['service_code']}"] = service["name"]
        _CARRIER_NAMES = (time.monotonic(), names)
        shipping_shopify.save_state("shipstation:carriers", {"names": names})
    except Exception:
        _CARRIER_NAMES = (time.monotonic() - 3540, names)
    return names


def _store_names() -> dict[str, str]:
    """ShipStation store id (se-84889) -> nickname (The Dress Outlet), cached for an hour."""
    global _STORE_NAMES
    fetched_at, names = _STORE_NAMES
    if not names:
        names = shipping_shopify.state("shipstation:stores").get("names") or {}
    if names and time.monotonic() - fetched_at < 3600:
        return names
    try:
        sources = _all_pages("/order_sources", "order_sources")
        names = {str(item.get("order_source_id")): str(item.get("order_source_nickname") or item.get("order_source_friendly_name") or "")
                 for item in sources if isinstance(item, dict) and item.get("order_source_id")}
        _STORE_NAMES = (time.monotonic(), names)
        shipping_shopify.save_state("shipstation:stores", {"names": names, "error": ""})
    except Exception as exc:
        _STORE_NAMES = (time.monotonic() - 3540, names)
        shipping_shopify.save_state("shipstation:stores", {"names": names, "error": "Store coverage lookup failed: " + str(exc)[:250]})
    return names


def _derive_queue(order: dict[str, Any], packages: list[dict[str, Any]], now: datetime) -> tuple[str, list[str]]:
    stages, reasons, _due = classify(order, packages, now)
    return ("needs_attention" if reasons else stages[0] if stages else "needs_attention"), reasons


def prune_expired(page_id):
    """Remove expired source rows; retain staff-authored work in a hidden archive."""
    now = datetime.now(timezone.utc)
    names = _STORE_NAMES[1] or shipping_shopify.state("shipstation:stores").get("names") or {}
    with get_db() as conn:
        dates = {(r["store"], r["legacy_id"]): r["created_at"] for r in conn.execute("SELECT * FROM shipping_order_dates")}
        rows = conn.execute("SELECT shipment_id,store_id,store_name,created_at,raw_json FROM custom_page_shipping_orders WHERE page_id=?", (page_id,)).fetchall()
    expired = []
    for row in rows:
        raw = _json(row["raw_json"], {})
        store = shipping_shopify.store_key(names.get(row["store_id"]) or row["store_name"])
        oid = str(raw.get("_shopify_anchor") or raw.get("external_order_id") or "")
        match = re.fullmatch(r"(\d+)-(\d+)", str(raw.get("external_shipment_id") or ""))
        if not oid and match:
            oid = match[1]
        created = dates.get((store, oid), row["created_at"])
        if not includes(created, now):
            expired.append(row["shipment_id"])
    with get_db(write=True) as conn:
        for sid in expired:
            work = conn.execute("SELECT * FROM custom_page_shipping_work WHERE page_id=? AND shipment_id=?", (page_id, sid)).fetchone()
            if work:
                conn.execute("INSERT OR REPLACE INTO shipping_work_archive VALUES (?,?,?,?)", (page_id, sid, json.dumps(dict(work)), now.isoformat()))
            conn.execute("DELETE FROM custom_page_shipping_packages WHERE page_id=? AND shipment_id=?", (page_id, sid))
            conn.execute("DELETE FROM custom_page_shipping_work WHERE page_id=? AND shipment_id=?", (page_id, sid))
            conn.execute("DELETE FROM custom_page_shipping_orders WHERE page_id=? AND shipment_id=?", (page_id, sid))
        conn.execute("DELETE FROM shipping_shopify_orders WHERE (store,legacy_id) IN (SELECT store,legacy_id FROM shipping_order_dates WHERE julianday(created_at) IS NULL OR julianday(created_at) < julianday(?) OR julianday(created_at) > julianday(?))", (cutoff(now).isoformat(), now.isoformat()))
    return len(expired)


def dashboard_data(page_id: str) -> dict[str, Any]:
    ensure_schema()
    # Retention is applied while building records. Physical cleanup/archive
    # stays in synchronization so opening a page never waits on its write lock.
    with get_db() as conn:
        orders = [dict(row) for row in conn.execute("SELECT * FROM custom_page_shipping_orders WHERE page_id=? AND synced_at<>''", (page_id,)).fetchall()]
        packages = _shared_package_rows(page_id)
        work = {str(row["shipment_id"]): dict(row) for row in conn.execute("SELECT * FROM custom_page_shipping_work WHERE page_id=?", (page_id,)).fetchall()}
        custom_values: defaultdict[str, dict[str, str]] = defaultdict(dict)
        custom_updated_at: dict[str, str] = {}
        for row in conn.execute(
            """SELECT row_id, content_id, value_json, updated_at FROM custom_page_row_content
               WHERE page_id=? AND source_key='shipping' AND content_kind='shipping_column'""",
            (page_id,),
        ).fetchall():
            value = _json(row["value_json"], {})
            custom_values[str(row["row_id"])][str(row["content_id"])] = str(value.get("value") or "")
            row_id = str(row["row_id"])
            prior = custom_updated_at.get(row_id, "")
            if not prior or (_parse_datetime(row["updated_at"]) or datetime.min.replace(tzinfo=timezone.utc)) > (_parse_datetime(prior) or datetime.min.replace(tzinfo=timezone.utc)):
                custom_updated_at[row_id] = str(row["updated_at"] or "")
        state_row = conn.execute("SELECT * FROM custom_page_shipping_sync_state WHERE page_id=?", (page_id,)).fetchone()
        order_dates = {(item["store"], item["legacy_id"]): item["created_at"] for item in conn.execute("SELECT store,legacy_id,created_at FROM shipping_order_dates")}
    from services.shipping_view import build_records
    shopify_rows, source_states = shipping_shopify.cached()
    # cached() already includes the persisted carrier catalogue. A dashboard
    # read must remain local even when ShipStation is slow or rate limited.
    if _CARRIER_NAMES[1] and not source_states.get("shipstation:carriers", {}).get("names"):
        source_states["shipstation:carriers"] = {"names": _CARRIER_NAMES[1]}
    names = dict(STORES)
    orders = [order for order in orders if order["store_id"] in STORES]
    allowed_ids = {order["shipment_id"] for order in orders}
    packages = [package for package in packages if package["shipment_id"] in allowed_ids]
    records = build_records(orders, packages, work, shopify_rows, source_states, names, order_dates=order_dates)
    for record in records:
        values = {}
        for member in record["member_ids"]:
            values.update(custom_values.get(member, {}))
        record["custom_values"] = values
    now = datetime.now(timezone.utc)
    freshness_rows: list[dict[str, Any]] = []
    explicit_updates: dict[str, str] = {}
    for record in records:
        shipment_id = str(record["shipment_id"])
        # Poll/check timestamps change even when the business row does not.
        # Exclude those transport fields from the persisted content fingerprint.
        stable_record = {
            key: value for key, value in record.items()
            if key not in {"synced_at", "work_updated_at", "last_synced_updated"}
        }
        stable_record["packages"] = [
            {key: value for key, value in package.items() if key not in {"synced_at", "tracking_checked_at"}}
            for package in record.get("packages", [])
        ]
        freshness_rows.append(stable_record)
        candidates = [str(record.get("work_updated_at") or ""), custom_updated_at.get(shipment_id, "")]
        valid = [value for value in candidates if value]
        if valid:
            explicit_updates[shipment_id] = max(
                valid,
                key=lambda value: _parse_datetime(value) or datetime.min.replace(tzinfo=timezone.utc),
            )
    attach_row_freshness(
        page_id,
        "shipping",
        freshness_rows,
        id_field="shipment_id",
        observed_at=str((dict(state_row) if state_row else {}).get("last_success_at") or ""),
        explicit_updated_at=explicit_updates,
        output_field="last_synced_updated",
    )
    freshness_by_id = {str(item["shipment_id"]): str(item.get("last_synced_updated") or "") for item in freshness_rows}
    for record in records:
        record["last_synced_updated"] = freshness_by_id.get(str(record["shipment_id"]), "")

    records.sort(key=lambda row: (row["queue"] == "delivered", str(row.get("ship_by_date") or row.get("ship_date") or "9999"), str(row.get("order_number") or "")))
    counts = {queue: {"orders": 0, "packages": 0, "labels": 0} for queue in ("needs_shipping", "label_created", "in_transit", "needs_attention", "delivered")}
    for record in records:
        for queue in record["queues"]:
            bucket = counts[queue]
            bucket["orders"] += 1
            bucket["packages"] += int(record["package_count"])
            bucket["labels"] += int(record["label_count"])
    state = dict(state_row) if state_row else {}
    coverage = []
    for store_id, name in names.items():
        key = shipping_shopify.store_key(name)
        source = source_states.get("shopify:" + key, {}) if key else {}
        source_warning = source.get("error") or ""
        if source_warning == "Initial import is incomplete; background synchronization is pending":
            source_warning = ""
        coverage.append({"store_id": store_id, "store_name": name or store_id,
                         "shopify_status": source.get("status") or ("not_checked" if key else "not_connected"),
                         "last_success_at": source.get("last_success_at"), "warning": source_warning})
    warnings = [_public_shipstation_error(state.get("last_error"))]
    warnings.append(source_states.get("shipstation:stores", {}).get("error") or "")
    warnings.append(source_states.get("shopify-import:" + page_id, {}).get("error") or "")
    warnings.extend(f"{item['store_name']}: {item['warning']}" for item in coverage if item["warning"])
    ss_state = source_states.get("shipstation:" + page_id, {})
    job = sync_control.state(page_id)
    if job.get("error"):
        job = {**job, "error": _public_shipstation_error(job["error"])}
    running = sync_control.active(page_id) or _SYNC_LOCKS[page_id].locked()
    return {
        "records": records, "counts": counts, "total_orders": len(records), "coverage": coverage,
        "last_success_at": ss_state.get("last_complete_at"),
        "last_attempt_at": state.get("last_attempt_at"),
        "warning": " | ".join(w for w in warnings if w),
        "syncing": running,
        "sync_job": {**job, "status": job.get("status") if running or job.get("paused") else "interrupted" if job.get("status") in {"running", "stopping"} else job.get("status") or "idle"},
        "rules": {"lookback_days": DAYS,
                  **timing_policy()},
    }


def _materialize_shopify_orders(page_id, names, entries=None):
    cached = entries if entries is not None else shipping_shopify.cached()[0]
    by_key = {shipping_shopify.store_key(name): sid for sid, name in names.items() if sid in STORES and shipping_shopify.store_key(name)}
    with get_db(write=True) as c:
        if not c.execute("SELECT 1 FROM custom_pages WHERE id=?", (page_id,)).fetchone():
            raise sync_control.SyncStopped()
        for entry in cached:
            if not includes(entry["order"].get("createdAt")):
                continue
            store = entry["store"]
            if store not in by_key:
                continue
            order = entry["order"]
            sid = "shopify:" + store + ":" + entry["legacy_id"]
            items = [{"sku": l.get("sku") or "", "name": l.get("title") or "", "quantity": l.get("currentQuantity", l.get("quantity", 0))} for l in order.get("lineItems", {}).get("nodes", [])]
            raw = {"_shopify_anchor": entry["legacy_id"], "_shopify_store": store}
            c.execute("""INSERT INTO custom_page_shipping_orders
              (page_id,shipment_id,order_number,store_id,store_name,shipment_status,created_at,modified_at,items_json,raw_json,synced_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(page_id,shipment_id) DO UPDATE SET
              order_number=excluded.order_number,shipment_status=excluded.shipment_status,modified_at=excluded.modified_at,
              items_json=excluded.items_json,synced_at=excluded.synced_at""",
              (page_id,sid,entry["order_number"],by_key[store],names[by_key[store]],"shopify_only",order.get("createdAt"),order.get("updatedAt"),json.dumps(items),json.dumps(raw),entry["synced_at"]))


def save_work(page_id: str, shipment_id: str, payload: dict[str, Any], user_id: int | None) -> dict[str, Any]:
    ensure_schema()
    status = str(payload.get("work_status") or "Pending")
    if status not in {"Pending", "In progress", "Waiting", "Blocked", "Complete"}:
        raise ValueError("Unknown work status")
    assignee_id = payload.get("assignee_id")
    if assignee_id:
        from services.task_directory import get_user
        assignee = get_user(int(assignee_id))
        if not assignee or not assignee.get("is_active", 1):
            raise ValueError("Select an active team member")
    note = str(payload.get("note") or "")[:20000]
    next_action = str(payload.get("next_action") or "")[:2000]
    now = _iso_now()
    with get_db(write=True) as conn:
        exists = conn.execute("SELECT 1 FROM custom_page_shipping_orders WHERE page_id=? AND shipment_id=?", (page_id, shipment_id)).fetchone()
        if not exists:
            raise LookupError("Shipping order not found")
        previous = conn.execute("SELECT updated_at FROM custom_page_shipping_work WHERE page_id=? AND shipment_id=?", (page_id, shipment_id)).fetchone()
        if str(payload.get("expected_version") or "") != str(previous[0] if previous else ""):
            raise ValueError("A teammate updated this order. Refresh and review their changes before saving.")
        conn.execute(
            """INSERT INTO custom_page_shipping_work
               (page_id, shipment_id, assignee_id, work_status, note, next_action, updated_by, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(page_id, shipment_id) DO UPDATE SET
                 assignee_id=excluded.assignee_id, work_status=excluded.work_status,
                 note=excluded.note, next_action=excluded.next_action,
                 updated_by=excluded.updated_by, updated_at=excluded.updated_at""",
            (page_id, shipment_id, assignee_id, status, note, next_action, user_id, now),
        )
    return {"assignee_id": assignee_id, "work_status": status, "note": note, "next_action": next_action, "updated_at": now}


def _sync_shopify_page(page_id, search="", max_pages=None):
    sync_control.progress("Fetching Shopify orders, items and holds")
    shipping_shopify.sync(search, max_pages=max_pages, on_batch=lambda entries: _materialize_shopify_orders(page_id, _store_names(), entries))
    names = _store_names()
    lookup_ids = defaultdict(set)
    with get_db() as conn:
        cached_shipments = [(_json(r["raw_json"], {}) | {"store_id": r["store_id"]}) for r in conn.execute("SELECT store_id,raw_json FROM custom_page_shipping_orders WHERE page_id=?", (page_id,))]
    for s in cached_shipments:
        store = shipping_shopify.store_key(names.get(str(s.get("store_id"))) or "")
        match = re.fullmatch(r"(\d+)-(\d+)", str(s.get("external_shipment_id") or ""))
        if store and match:
            lookup_ids[store].add(match[1])
    for store, ids in lookup_ids.items():
        shipping_shopify.fetch_ids(store, ids)
    _materialize_shopify_orders(page_id, names)
    prune_expired(page_id)


def sync_page(page_id, *, force_tracking=False, max_pages=None, include_tracking=True, search="", seed_only=False):
    shipstation_error = None
    try:
        result = _sync_shipstation_page(page_id, force_tracking=force_tracking, max_pages=max_pages, include_tracking=include_tracking, search=search, seed_only=seed_only)
    except Exception as exc:
        shipstation_error = exc
        result = {"status": "failed"}
    if result.get("status") == "running":
        return result
    if not seed_only:
        try:
            _sync_shopify_page(page_id, search, max_pages)
            shipping_shopify.save_state("shopify-import:" + page_id, {"error": ""})
        except Exception as exc:
            shipping_shopify.save_state("shopify-import:" + page_id, {"error": "Shopify import failed; fetched data kept: " + str(exc)[:400]})
            if not shipstation_error:
                raise
    if shipstation_error:
        raise shipstation_error
    return result
