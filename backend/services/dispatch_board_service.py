"""Persistent Dispatch Board imports and vendor routing rules."""
from __future__ import annotations

import csv
import hashlib
import html
import io
import json
import logging
import math
import re
import sqlite3
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import Any
from uuid import uuid4
from email.utils import parseaddr
from urllib.parse import urlparse
from zoneinfo import ZoneInfo

from config import settings
from database import get_db
from email_utils import send_html_email


_LOG = logging.getLogger(__name__)

MAX_CSV_BYTES = 5 * 1024 * 1024
MAX_CSV_ROWS = 50_000
PREVIEW_ROWS = 500
QUEUES = {"pickup", "picklist", "review"}
ROUTES = {"pickup", "picklist"}
WORK_STATUSES = {"New", "Ordered", "Confirmed", "Out of stock", "Picked", "Resolved"}
WHOLESALE_CHANNELS = {
    "cost couture", "kos couture", "immediate apparel",
    "wholesale dress outlet", "faire", "fair",
}
HEADER_ALIASES = {
    "order_number": {"order number", "order #", "order no", "ordernumber"},
    "item_id": {"order item id", "line item id", "item id", "orderitemid"},
    "order_date": {"order date", "create date", "created date", "orderdate"},
    "store": {"store", "store name", "selling channel", "marketplace", "channel"},
    "customer_name": {"customer name", "recipient name", "buyer name", "ship to name", "customer"},
    "customer_email": {"customer email", "recipient email", "buyer email", "email"},
    "item_name": {"item name", "product name", "item title", "title", "product"},
    "sku": {"item sku", "sku", "itemsku"},
    "quantity": {"item quantity", "quantity", "qty", "itemquantity"},
    "price": {"item price", "unit price", "price", "itemprice"},
    "vendor": {"vendor", "vendor name", "designer", "brand"},
}

_schema_ready: set[str] = set()


class DispatchImportError(ValueError):
    pass


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _clean(value: Any) -> str:
    return str(value or "").strip()


def _header(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", value.strip().lower()).strip()


def ensure_schema() -> None:
    path = str(settings.DB_PATH)
    if path in _schema_ready:
        return
    with get_db(write=True) as db:
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS dispatch_import_batches (
                id TEXT PRIMARY KEY,
                content_hash TEXT NOT NULL UNIQUE,
                filename TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('committed','failed')),
                total_rows INTEGER NOT NULL,
                inserted_rows INTEGER NOT NULL,
                skipped_rows INTEGER NOT NULL,
                imported_by TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS dispatch_vendor_rules (
                vendor TEXT PRIMARY KEY COLLATE NOCASE,
                route TEXT NOT NULL CHECK(route IN ('pickup','picklist')),
                aliases_json TEXT NOT NULL DEFAULT '[]',
                order_url TEXT NOT NULL DEFAULT '',
                email TEXT NOT NULL DEFAULT '',
                active INTEGER NOT NULL DEFAULT 1,
                updated_at TEXT NOT NULL,
                updated_by TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS dispatch_order_lines (
                id TEXT PRIMARY KEY,
                source_key TEXT NOT NULL UNIQUE,
                import_id TEXT NOT NULL,
                order_number TEXT NOT NULL,
                item_id TEXT NOT NULL DEFAULT '',
                order_date TEXT NOT NULL DEFAULT '',
                store TEXT NOT NULL DEFAULT '',
                customer_name TEXT NOT NULL DEFAULT '',
                customer_email TEXT NOT NULL DEFAULT '',
                item_name TEXT NOT NULL DEFAULT '',
                sku TEXT NOT NULL DEFAULT '',
                quantity INTEGER NOT NULL CHECK(quantity > 0),
                price_cents INTEGER NOT NULL DEFAULT 0 CHECK(price_cents >= 0),
                vendor TEXT NOT NULL DEFAULT '',
                queue TEXT NOT NULL CHECK(queue IN ('pickup','picklist','review')),
                flags_json TEXT NOT NULL DEFAULT '[]',
                work_status TEXT NOT NULL DEFAULT 'New',
                assignee_id INTEGER,
                confirmation_number TEXT NOT NULL DEFAULT '',
                notes TEXT NOT NULL DEFAULT '',
                carry_forward_date TEXT NOT NULL DEFAULT '',
                source_row_json TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY(import_id) REFERENCES dispatch_import_batches(id)
            );
            CREATE INDEX IF NOT EXISTS idx_dispatch_lines_queue ON dispatch_order_lines(queue, work_status);
            CREATE INDEX IF NOT EXISTS idx_dispatch_lines_order ON dispatch_order_lines(store, order_number);
            CREATE INDEX IF NOT EXISTS idx_dispatch_lines_vendor ON dispatch_order_lines(vendor, queue);
            CREATE TABLE IF NOT EXISTS dispatch_order_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                line_id TEXT NOT NULL,
                action TEXT NOT NULL,
                actor TEXT NOT NULL,
                changes_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                FOREIGN KEY(line_id) REFERENCES dispatch_order_lines(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_dispatch_events_line ON dispatch_order_events(line_id, id);
            CREATE TABLE IF NOT EXISTS dispatch_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL,
                updated_by TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS dispatch_notifications (
                id TEXT PRIMARY KEY,
                idempotency_key TEXT NOT NULL UNIQUE,
                queue TEXT NOT NULL CHECK(queue IN ('pickup','picklist')),
                vendor TEXT NOT NULL DEFAULT '',
                recipient TEXT NOT NULL,
                cc TEXT NOT NULL DEFAULT '',
                subject TEXT NOT NULL,
                line_ids_json TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('sending','sent','failed')),
                error TEXT NOT NULL DEFAULT '',
                sent_by TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                sent_at TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS dispatch_risk_cases (
                order_number TEXT PRIMARY KEY,
                date_flagged TEXT NOT NULL DEFAULT '',
                customer TEXT NOT NULL DEFAULT '',
                risk_level TEXT NOT NULL DEFAULT '',
                reason TEXT NOT NULL DEFAULT '',
                warning_signs TEXT NOT NULL DEFAULT '',
                review_action TEXT NOT NULL DEFAULT '',
                order_value REAL NOT NULL DEFAULT 0,
                review_status TEXT NOT NULL DEFAULT '',
                reviewer_notes TEXT NOT NULL DEFAULT '',
                resolution_date TEXT NOT NULL DEFAULT '',
                rf_status TEXT NOT NULL DEFAULT '',
                follow_up TEXT NOT NULL DEFAULT '',
                sheet_row_number INTEGER NOT NULL DEFAULT 0,
                sources_json TEXT NOT NULL DEFAULT '[]',
                riskey_fields_json TEXT NOT NULL DEFAULT '[]',
                rf_hold_fields_json TEXT NOT NULL DEFAULT '[]',
                updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS dispatch_cs_contacts (
                id TEXT PRIMARY KEY,
                order_number TEXT NOT NULL,
                cs_person TEXT NOT NULL,
                method TEXT NOT NULL,
                customer_message TEXT NOT NULL,
                next_step TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL CHECK(status IN ('Not resolved','Pending','Resolved')),
                created_at TEXT NOT NULL,
                created_by TEXT NOT NULL,
                resolved_at TEXT NOT NULL DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_dispatch_cs_order ON dispatch_cs_contacts(order_number, created_at DESC);
            CREATE TABLE IF NOT EXISTS dispatch_order_tags (
                order_number TEXT PRIMARY KEY,
                value_json TEXT NOT NULL DEFAULT '{}',
                updated_at TEXT NOT NULL,
                updated_by TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS dispatch_closeouts (
                sku TEXT NOT NULL,
                style_number TEXT NOT NULL DEFAULT '',
                color TEXT NOT NULL DEFAULT '',
                retail_price REAL NOT NULL DEFAULT 0,
                closeout_price REAL NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL,
                PRIMARY KEY(sku, color)
            );
            """
        )
        columns = {row[1] for row in db.execute("PRAGMA table_info(dispatch_vendor_rules)")}
        if "email" not in columns:
            db.execute("ALTER TABLE dispatch_vendor_rules ADD COLUMN email TEXT NOT NULL DEFAULT ''")
        notification_columns = {row[1] for row in db.execute("PRAGMA table_info(dispatch_notifications)")}
        if "cc" not in notification_columns:
            db.execute("ALTER TABLE dispatch_notifications ADD COLUMN cc TEXT NOT NULL DEFAULT ''")
        contact_columns = {row[1] for row in db.execute("PRAGMA table_info(dispatch_cs_contacts)")}
        for name, definition in {
            "occurred_at": "TEXT NOT NULL DEFAULT ''",
            "worked": "INTEGER NOT NULL DEFAULT -1",
            "outcome": "TEXT NOT NULL DEFAULT ''",
            "notes": "TEXT NOT NULL DEFAULT ''",
        }.items():
            if name not in contact_columns:
                db.execute(f"ALTER TABLE dispatch_cs_contacts ADD COLUMN {name} {definition}")
        risk_columns = {row[1] for row in db.execute("PRAGMA table_info(dispatch_risk_cases)")}
        for name, definition in {
            "riskey_fields_json": "TEXT NOT NULL DEFAULT '[]'",
            "rf_hold_fields_json": "TEXT NOT NULL DEFAULT '[]'",
            "sheet_row_number": "INTEGER NOT NULL DEFAULT 0",
        }.items():
            if name not in risk_columns:
                db.execute(
                    f"ALTER TABLE dispatch_risk_cases ADD COLUMN {name} {definition}"
                )
        # Remove old system-created vendor seeds once. Vendors are now derived
        # from the connected Google Sheet and explicitly configured by users.
        migration_key = "dispatch_remove_system_vendor_seeds_v2"
        if not db.execute("SELECT 1 FROM dispatch_settings WHERE key=?", (migration_key,)).fetchone():
            db.execute("DELETE FROM dispatch_vendor_rules WHERE updated_by='system'")
            db.execute(
                "INSERT INTO dispatch_settings(key,value,updated_at,updated_by) VALUES(?,?,?,?)",
                (migration_key, "1", _now(), "migration"),
            )
        legacy_key = "dispatch_remove_legacy_imports_v1"
        if not db.execute("SELECT 1 FROM dispatch_settings WHERE key=?", (legacy_key,)).fetchone():
            db.execute("DELETE FROM dispatch_order_lines WHERE import_id NOT LIKE 'ds_%'")
            db.execute("DELETE FROM dispatch_import_batches WHERE id NOT LIKE 'ds_%'")
            db.execute(
                "INSERT INTO dispatch_settings(key,value,updated_at,updated_by) VALUES(?,?,?,?)",
                (legacy_key, "1", _now(), "migration"),
            )
    _schema_ready.add(path)


def _column_map(headers: list[str]) -> dict[str, int]:
    normalized = [_header(value) for value in headers]
    mapped: dict[str, int] = {}
    for field, aliases in HEADER_ALIASES.items():
        match = next((index for index, value in enumerate(normalized) if value in aliases), None)
        if match is not None:
            mapped[field] = match
    if "order_number" not in mapped:
        raise DispatchImportError("Missing required Order Number column")
    return mapped


def _positive_int(value: str, row_number: int) -> int:
    text = _clean(value) or "1"
    try:
        number = int(Decimal(text))
    except (InvalidOperation, ValueError):
        raise DispatchImportError(f"Row {row_number}: quantity must be a positive whole number") from None
    if number <= 0 or Decimal(text) != number:
        raise DispatchImportError(f"Row {row_number}: quantity must be a positive whole number")
    return number


def _price_cents(value: str, row_number: int) -> int:
    text = re.sub(r"[$,\s]", "", _clean(value)) or "0"
    try:
        cents = int((Decimal(text) * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    except (InvalidOperation, ValueError, OverflowError):
        raise DispatchImportError(f"Row {row_number}: price is invalid") from None
    if cents < 0:
        raise DispatchImportError(f"Row {row_number}: price cannot be negative")
    return cents


def _rules() -> tuple[dict[str, dict], dict[str, str]]:
    ensure_schema()
    with get_db() as db:
        rows = [dict(row) for row in db.execute("SELECT * FROM dispatch_vendor_rules WHERE active=1")]
    by_vendor, aliases = {}, {}
    for row in rows:
        key = row["vendor"].casefold()
        by_vendor[key] = row
        aliases[key] = row["vendor"]
        for alias in json.loads(row["aliases_json"] or "[]"):
            if _clean(alias):
                aliases[_clean(alias).casefold()] = row["vendor"]
    return by_vendor, aliases


def _classify(sku: str, vendor: str, store: str, route: str | None,
              closeout: bool = False) -> tuple[str, list[str]]:
    flags = []
    if sku.upper().startswith(("D/", "D-")):
        flags.append("dropship")
    if sku.startswith("#"):
        flags.append("sale_rack")
    if store.casefold() in WHOLESALE_CHANNELS:
        flags.append("wholesale")
    if not sku:
        flags.append("missing_sku")
    if not vendor:
        flags.append("missing_vendor")
    if closeout:
        flags.append("closeout")
    queue = "picklist" if "wholesale" in flags else (route or "pickup")
    if "dropship" in flags:
        queue = "pickup"
    if "missing_sku" in flags or "missing_vendor" in flags:
        queue = "review"
    return queue, flags


def parse_csv(payload: bytes) -> tuple[list[dict[str, Any]], str]:
    if not payload:
        raise DispatchImportError("The CSV is empty")
    if len(payload) > MAX_CSV_BYTES:
        raise DispatchImportError("The CSV exceeds the 5 MB limit")
    try:
        text = payload.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise DispatchImportError("The CSV must be UTF-8 encoded") from None
    try:
        reader = csv.reader(io.StringIO(text), strict=True)
        headers = next(reader, None)
        if not headers:
            raise DispatchImportError("The CSV has no header row")
        columns = _column_map(headers)
        vendor_rules, aliases = _rules()
        ensure_schema()
        with get_db() as db:
            closeouts = [(row["sku"].casefold(), row["color"].casefold()) for row in db.execute(
                "SELECT sku,color FROM dispatch_closeouts"
            )]
        occurrences: defaultdict[tuple, int] = defaultdict(int)
        lines: list[dict[str, Any]] = []
        for row_number, source in enumerate(reader, start=2):
            if row_number - 1 > MAX_CSV_ROWS:
                raise DispatchImportError(f"The CSV exceeds the {MAX_CSV_ROWS:,}-row limit")
            if len(source) != len(headers):
                raise DispatchImportError(f"Row {row_number}: incorrect column count")
            values = {field: _clean(source[index]) for field, index in columns.items()}
            if not any(values.values()):
                continue
            order_number = values.get("order_number", "")
            if not order_number:
                raise DispatchImportError(f"Row {row_number}: order number is required")
            sku = values.get("sku", "")
            vendor_input = values.get("vendor", "")
            vendor = aliases.get(vendor_input.casefold(), vendor_input)
            store = values.get("store", "")
            quantity = _positive_int(values.get("quantity", ""), row_number)
            price_cents = _price_cents(values.get("price", ""), row_number)
            rule = vendor_rules.get(vendor.casefold())
            folded_sku = sku.casefold()
            is_closeout = any(style and folded_sku.startswith(style) and (not color or color in folded_sku)
                              for style, color in closeouts)
            queue, flags = _classify(sku, vendor, store, rule["route"] if rule else None, is_closeout)
            signature = (store.casefold(), order_number.casefold(), sku.casefold(),
                         values.get("item_name", "").casefold(), quantity, price_cents)
            occurrences[signature] += 1
            item_id = values.get("item_id", "")
            source_identity = (f"{store}|{order_number}|item:{item_id}" if item_id else
                               "|".join(map(str, (*signature, occurrences[signature]))))
            source_key = hashlib.sha256(source_identity.encode("utf-8")).hexdigest()
            lines.append({
                "id": "dl_" + source_key[:24], "source_key": source_key,
                "order_number": order_number, "item_id": item_id,
                "order_date": values.get("order_date", ""), "store": store,
                "customer_name": values.get("customer_name", ""),
                "customer_email": values.get("customer_email", ""),
                "item_name": values.get("item_name", ""), "sku": sku,
                "quantity": quantity, "price_cents": price_cents,
                "vendor": vendor, "queue": queue, "flags": flags,
                "order_url": rule["order_url"] if rule else "",
                # Keep only mapped operational fields, not every exported address/coupon column.
                "source_row": values,
            })
    except csv.Error as exc:
        raise DispatchImportError(f"Invalid CSV: {exc}") from exc
    if not lines:
        raise DispatchImportError("The CSV contains no order lines")
    return lines, hashlib.sha256(payload).hexdigest()


def _summary(lines: list[dict[str, Any]]) -> dict[str, Any]:
    queues = Counter(line["queue"] for line in lines)
    flags = Counter(flag for line in lines for flag in line["flags"])
    return {
        "total": len(lines), "pickup": queues["pickup"], "picklist": queues["picklist"],
        "review": queues["review"], "vendors": len({line["vendor"] for line in lines if line["vendor"]}),
        "orders": len({(line["store"], line["order_number"]) for line in lines}),
        "flags": dict(flags),
    }


def preview_import(payload: bytes, filename: str) -> dict[str, Any]:
    lines, content_hash = parse_csv(payload)
    return {
        "filename": filename, "content_hash": content_hash, "summary": _summary(lines),
        "lines": [{key: value for key, value in line.items() if key != "source_row"}
                  for line in lines[:PREVIEW_ROWS]],
        "preview_truncated": len(lines) > PREVIEW_ROWS,
    }


def commit_import(payload: bytes, filename: str, actor: str) -> dict[str, Any]:
    lines, content_hash = parse_csv(payload)
    ensure_schema()
    now, batch_id = _now(), "di_" + uuid4().hex
    with get_db(write=True) as db:
        existing = db.execute(
            "SELECT * FROM dispatch_import_batches WHERE content_hash=?", (content_hash,)
        ).fetchone()
        if existing:
            return {**dict(existing), "duplicate": True, "summary": board_summary(db)}
        db.execute(
            "INSERT INTO dispatch_import_batches VALUES(?,?,?,?,?,?,?,?,?)",
            (batch_id, content_hash, filename, "committed", len(lines), 0, 0, actor, now),
        )
        values = [(
            line["id"], line["source_key"], batch_id, line["order_number"], line["item_id"],
            line["order_date"], line["store"], line["customer_name"], line["customer_email"],
            line["item_name"], line["sku"], line["quantity"], line["price_cents"], line["vendor"],
            line["queue"], json.dumps(line["flags"]), json.dumps(line["source_row"]), now, now,
        ) for line in lines]
        db.executemany(
            """INSERT OR IGNORE INTO dispatch_order_lines
               (id,source_key,import_id,order_number,item_id,order_date,store,customer_name,
                customer_email,item_name,sku,quantity,price_cents,vendor,queue,flags_json,
                source_row_json,created_at,updated_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", values,
        )
        inserted = db.execute(
            "SELECT COUNT(*) FROM dispatch_order_lines WHERE import_id=?", (batch_id,)
        ).fetchone()[0]
        db.execute(
            """INSERT INTO dispatch_order_events(line_id,action,actor,changes_json,created_at)
               SELECT id,'imported',?,'{}',? FROM dispatch_order_lines WHERE import_id=?""",
            (actor, now, batch_id),
        )
        db.execute(
            "UPDATE dispatch_import_batches SET inserted_rows=?, skipped_rows=? WHERE id=?",
            (inserted, len(lines) - inserted, batch_id),
        )
        batch = dict(db.execute("SELECT * FROM dispatch_import_batches WHERE id=?", (batch_id,)).fetchone())
        return {**batch, "duplicate": False, "summary": board_summary(db)}


def _shipstation_shipments(params: dict[str, Any]) -> tuple[list[dict[str, Any]], dict[str, str]]:
    from services.shipstation_issues_service import ShipStationAPIError, _get

    shipments: list[dict[str, Any]] = []
    try:
        for page in range(1, 101):
            body = _get("/shipments", {**params, "page": page, "page_size": 100}, strict=True)
            batch = body.get("shipments") or []
            shipments.extend(row for row in batch if isinstance(row, dict))
            if page >= int(body.get("pages") or page) or len(batch) < 100:
                break
        sources = _get("/order_sources", strict=True).get("order_sources") or []
    except ShipStationAPIError as exc:
        raise DispatchImportError(f"ShipStation sync failed: {exc}") from None
    stores = {
        _clean(row.get("order_source_id")): _clean(row.get("order_source_nickname") or row.get("order_source_friendly_name"))
        for row in sources if isinstance(row, dict) and row.get("order_source_id")
    }
    return shipments, stores


def _shipstation_stores_for_orders(order_numbers: set[str]) -> dict[str, str]:
    """Resolve sheet order numbers to ShipStation order-source nicknames."""
    if not order_numbers or not _clean(settings.SHIPSTATION_API_KEY):
        return {}
    from services.shipstation_issues_service import _get

    sources = _get("/order_sources", strict=True).get("order_sources") or []
    stores = {
        _clean(row.get("order_source_id")): _clean(row.get("order_source_nickname") or row.get("order_source_friendly_name"))
        for row in sources if isinstance(row, dict) and row.get("order_source_id")
    }

    def fetch(order_number: str) -> list[dict[str, Any]]:
        return _get("/shipments", {
            "shipment_number": order_number, "page": 1, "page_size": 100,
        }, strict=True).get("shipments") or []

    def resolve(order_number: str, shipments: list[dict[str, Any]] | None = None) -> tuple[str, str]:
        try:
            shipments = fetch(order_number) if shipments is None else shipments
        except Exception:
            return order_number.casefold(), ""
        shipment = next((row for row in shipments if isinstance(row, dict)
                         and _clean(row.get("shipment_number") or row.get("external_order_id")).casefold()
                         == order_number.casefold()), None)
        if not shipment:
            return order_number.casefold(), ""
        store_id = _clean(shipment.get("store_id") or shipment.get("order_source_code"))
        return order_number.casefold(), stores.get(store_id) or _clean(shipment.get("order_source_code")) or store_id

    pending = sorted(order_numbers)
    first = pending.pop(0)
    try:
        first_result = resolve(first, fetch(first))
    except Exception:
        # A rejected ShipStation credential would otherwise trigger one slow
        # failed request for every sheet order during each page load.
        return {}
    with ThreadPoolExecutor(max_workers=min(8, max(1, len(pending)))) as pool:
        results = [first_result, *pool.map(resolve, pending)]
    return {order: store for order, store in results if store}


def _vendors_for_skus(skus: set[str]) -> dict[str, str]:
    wanted = {sku.casefold() for sku in skus if sku}
    result: dict[str, str] = {}
    if not wanted:
        return result
    def chunks(values: set[str]):
        rows = list(values)
        for offset in range(0, len(rows), 800):
            yield rows[offset:offset + 800]
    def mapped(db, sql: str, values: set[str]):
        found: dict[str, str] = {}
        for batch in chunks(values):
            placeholders = ",".join("?" for _ in batch)
            found.update({_clean(row[0]).casefold(): _clean(row[1])
                          for row in db.execute(sql.format(placeholders=placeholders), batch) if row[0] and row[1]})
        return found
    with get_db() as db:
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if "products" in tables:
            result.update(mapped(db,
                "SELECT lower(sku),vendor FROM products WHERE coalesce(vendor,'')<>'' AND lower(sku) IN ({placeholders})",
                wanted))
        if "product_cache" in tables:
            missing = wanted - result.keys()
            candidates = {sku[:index] for sku in missing for index, char in enumerate(sku) if char in "-/"} | missing
            styles = mapped(db,
                "SELECT lower(style_number),vendor FROM product_cache WHERE coalesce(vendor,'')<>'' AND lower(style_number) IN ({placeholders})",
                candidates)
            for sku in missing:
                matches = [style for style in styles if sku == style or sku.startswith(style + "-") or sku.startswith(style + "/")]
                if matches:
                    result[sku] = styles[max(matches, key=len)]
    return result


def fetch_shipstation_lines() -> tuple[list[dict[str, Any]], date]:
    """Today's ShipStation lines, classified, read-only (nothing is saved). Monday includes Friday to Sunday."""
    if not _clean(settings.SHIPSTATION_API_KEY):
        raise DispatchImportError("SHIPSTATION_API_KEY is not configured")
    local_now = datetime.now(ZoneInfo("America/Los_Angeles"))
    start_date = local_now.date() - timedelta(days=3 if local_now.weekday() == 0 else 0)
    start = datetime.combine(start_date, datetime.min.time(), local_now.tzinfo)
    shipments, stores = _shipstation_shipments({
        "created_at_start": start.astimezone(timezone.utc).isoformat(),
        "created_at_end": local_now.astimezone(timezone.utc).isoformat(),
        "sort_by": "created_at", "sort_dir": "asc",
    })
    shipments = [row for row in shipments if "cancel" not in _clean(row.get("shipment_status")).casefold()]
    skus = {_clean(item.get("sku")) for shipment in shipments for item in (shipment.get("items") or []) if isinstance(item, dict)}
    vendors = _vendors_for_skus(skus)
    vendor_rules, aliases = _rules()
    with get_db() as db:
        closeouts = [(row["sku"].casefold(), row["color"].casefold()) for row in db.execute("SELECT sku,color FROM dispatch_closeouts")]
    lines: list[dict[str, Any]] = []
    for shipment in shipments:
        order_number = _clean(shipment.get("shipment_number") or shipment.get("external_order_id"))
        if not order_number:
            continue
        shipment_id = _clean(shipment.get("shipment_id") or shipment.get("external_shipment_id") or order_number)
        store_id = _clean(shipment.get("store_id") or shipment.get("order_source_code"))
        store = stores.get(store_id) or _clean(shipment.get("order_source_code")) or store_id
        ship_to = shipment.get("ship_to") if isinstance(shipment.get("ship_to"), dict) else {}
        order_date = _clean(shipment.get("created_at"))[:10]
        for index, item in enumerate(shipment.get("items") or [], start=1):
            if not isinstance(item, dict):
                continue
            sku = _clean(item.get("sku"))
            vendor = vendors.get(sku.casefold(), "")
            vendor = aliases.get(vendor.casefold(), vendor)
            rule = vendor_rules.get(vendor.casefold())
            folded_sku = sku.casefold()
            closeout = any(style and folded_sku.startswith(style) and (not color or color in folded_sku)
                           for style, color in closeouts)
            queue, flags = _classify(sku, vendor, store, rule["route"] if rule else None, closeout)
            unit_price = _clean(item.get("unit_price"))
            if _sheet_number(unit_price) < 0:
                flags.append("negative_price")
                queue, unit_price = "review", "0"
            item_id = _clean(item.get("sales_order_item_id") or item.get("external_order_item_id") or item.get("item_id"))
            identity = f"shipstation|{shipment_id}|{item_id or index}"
            source_key = hashlib.sha256(identity.encode()).hexdigest()
            lines.append({
                "id": "dl_" + source_key[:24], "source_key": source_key,
                "order_number": order_number, "item_id": item_id, "order_date": order_date,
                "store": store, "customer_name": _clean(ship_to.get("name")),
                "customer_email": _clean(ship_to.get("email")), "item_name": _clean(item.get("name")),
                "sku": sku, "quantity": _positive_int(_clean(item.get("quantity")), index),
                "price_cents": _price_cents(unit_price, index),
                "vendor": vendor, "queue": queue, "flags": flags,
                "source_row": {"shipment_id": shipment_id, "shipment_status": _clean(shipment.get("shipment_status"))},
            })
    return lines, start_date


def sync_shipstation_orders(actor: str) -> dict[str, Any]:
    """Import today's ShipStation lines; Monday also includes Friday through Sunday."""
    lines, start_date = fetch_shipstation_lines()
    if not lines:
        raise DispatchImportError("ShipStation returned no order lines for the current business window")
    content_hash = hashlib.sha256(json.dumps(lines, sort_keys=True, default=str).encode()).hexdigest()
    now, batch_id = _now(), "ss_" + uuid4().hex
    with get_db(write=True) as db:
        existing = db.execute("SELECT * FROM dispatch_import_batches WHERE content_hash=?", (content_hash,)).fetchone()
        if existing:
            return {**dict(existing), "duplicate": True, "shipments": len(shipments), "summary": board_summary(db)}
        db.execute("DELETE FROM dispatch_order_lines WHERE import_id LIKE 'ds_%'")
        db.execute("DELETE FROM dispatch_import_batches WHERE id LIKE 'ds_%'")
        db.execute(
            "INSERT INTO dispatch_import_batches VALUES(?,?,?,?,?,?,?,?,?)",
            (batch_id, content_hash, "ShipStation API", "committed", len(lines), len(lines), 0, actor, now),
        )
        db.executemany(
            """INSERT INTO dispatch_order_lines
               (id,source_key,import_id,order_number,item_id,order_date,store,customer_name,
                customer_email,item_name,sku,quantity,price_cents,vendor,queue,flags_json,
                source_row_json,created_at,updated_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(source_key) DO UPDATE SET import_id=excluded.import_id,
                order_number=excluded.order_number,item_id=excluded.item_id,order_date=excluded.order_date,
                store=excluded.store,customer_name=excluded.customer_name,customer_email=excluded.customer_email,
                item_name=excluded.item_name,sku=excluded.sku,quantity=excluded.quantity,
                price_cents=excluded.price_cents,vendor=excluded.vendor,queue=excluded.queue,
                flags_json=excluded.flags_json,source_row_json=excluded.source_row_json,updated_at=excluded.updated_at""",
            [(line["id"], line["source_key"], batch_id, line["order_number"], line["item_id"], line["order_date"],
              line["store"], line["customer_name"], line["customer_email"], line["item_name"], line["sku"],
              line["quantity"], line["price_cents"], line["vendor"], line["queue"], json.dumps(line["flags"]),
              json.dumps(line["source_row"]), now, now) for line in lines],
        )
        db.execute(
            """INSERT INTO dispatch_settings(key,value,updated_at,updated_by) VALUES('shipstation_last_synced',?,?,?)
               ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at,updated_by=excluded.updated_by""",
            (now, now, actor),
        )
    return {"duplicate": False, "shipments": len(shipments), "lines": len(lines),
            "window_start": start_date.isoformat(), "summary": _summary(lines)}


def board_summary(db=None) -> dict[str, Any]:
    if db is None:
        with get_db() as connection:
            return board_summary(connection)
    queues = {row["queue"]: row["count"] for row in db.execute(
        "SELECT queue, COUNT(*) count FROM dispatch_order_lines GROUP BY queue"
    )}
    return {
        "total": sum(queues.values()), "pickup": queues.get("pickup", 0),
        "picklist": queues.get("picklist", 0), "review": queues.get("review", 0),
    }


def _dispatch_store_code(value: Any) -> str:
    store = _clean(value).upper()
    return {"IA": "IM", "IMMEDIATE APPAREL": "IM", "THE DRESS OUTLET": "TDO",
            "WHITE DRESS OUTLET": "WDO", "WHOLESALE DRESS OUTLET": "WDO"}.get(store, store)


def _product_image_urls(lines: list[dict[str, Any]]) -> dict[tuple[str, str], str]:
    wanted_skus = {_clean(line.get("sku")).upper() for line in lines if _clean(line.get("sku"))}
    if not wanted_skus:
        return {}
    exact: dict[tuple[str, str], str] = {}
    by_variant: dict[tuple[str, str], set[str]] = defaultdict(set)
    by_sku: dict[str, set[str]] = defaultdict(set)
    products_db = None
    try:
        products_db = sqlite3.connect(f"file:{settings.DATA_DB_PATH}?mode=ro", uri=True)
        skus = list(wanted_skus)
        for offset in range(0, len(skus), 200):
            batch = skus[offset:offset + 200]
            variants = [f"{sku.rsplit('-', 1)[0]}-%" for sku in batch if "-" in sku]
            marks = ",".join("?" for _ in batch)
            variant_sql = " OR ".join("upper(sku) LIKE ?" for _ in variants)
            for store, sku, image_url in products_db.execute(
                f"SELECT store_name, sku, image_url FROM products "
                f"WHERE (upper(sku) IN ({marks}){f' OR {variant_sql}' if variant_sql else ''}) "
                f"AND image_url IS NOT NULL AND trim(image_url) != ''",
                [*batch, *variants],
            ):
                sku_key, image = _clean(sku).upper(), _clean(image_url)
                store_key = _dispatch_store_code(store)
                exact.setdefault((store_key, sku_key), image)
                if "-" in sku_key:
                    by_variant[(store_key, sku_key.rsplit("-", 1)[0])].add(image)
                by_sku[sku_key].add(image)
    except (OSError, sqlite3.Error) as exc:
        _LOG.warning("Dispatch product image lookup failed (%s)", type(exc).__name__)
        return {}
    finally:
        if products_db is not None:
            products_db.close()
    for line in lines:
        key = (_dispatch_store_code(line.get("store")), _clean(line.get("sku")).upper())
        variant_images = by_variant.get((key[0], key[1].rsplit("-", 1)[0]), set()) if "-" in key[1] else set()
        if key not in exact and len(variant_images) == 1:
            exact[key] = next(iter(variant_images))
        elif key not in exact and len(by_sku.get(key[1], ())) == 1:
            exact[key] = next(iter(by_sku[key[1]]))
    return exact


def get_board() -> dict[str, Any]:
    ensure_schema()
    with get_db() as db:
        rows = [dict(row) for row in db.execute(
            """SELECT lines.*, COALESCE(rules.order_url, '') order_url
               FROM dispatch_order_lines lines
               LEFT JOIN dispatch_vendor_rules rules ON rules.vendor = lines.vendor COLLATE NOCASE
               ORDER BY lines.order_date DESC, lines.order_number, lines.id"""
        )]
        images = _product_image_urls(rows)
        for row in rows:
            row["flags"] = json.loads(row.pop("flags_json") or "[]")
            source_row = json.loads(row.pop("source_row_json") or "{}")
            row["sheet_section"] = source_row.get("section", "")
            row["sheet_section_order"] = source_row.get("section_order")
            row["sheet_fields"] = source_row.get("fields", [])
            row["sheet_row_number"] = source_row.get("row")
            row["price"] = row["price_cents"] / 100
            row["image_url"] = (_clean(source_row.get("shopify_image_url"))
                                or images.get((_dispatch_store_code(row["store"]), _clean(row["sku"]).upper()), ""))
        labels = db.execute(
            "SELECT value FROM dispatch_settings WHERE key='pickup_labels'"
        ).fetchone()
        return {
            "summary": board_summary(db), "lines": rows,
            "pickup_labels": json.loads(labels[0]) if labels else [],
        }


def _dispatch_export_data(queue: str, line_ids: list[str]) -> tuple[str, list[str], list[list[Any]]]:
    """Return selected sheet rows in display order for XLSX and PDF exports."""
    if queue not in {"pickup", "picklist"}:
        raise DispatchImportError("Export queue must be pickup or picklist")
    selected_ids = list(dict.fromkeys(_clean(line_id) for line_id in line_ids if _clean(line_id)))
    if not selected_ids:
        raise DispatchImportError("Select at least one row to export")

    ensure_schema()
    with get_db() as db:
        records = [dict(row) for row in db.execute(
            f"""SELECT id,queue,order_number,order_date,store,vendor,item_name,sku,
                       quantity,price_cents,source_row_json
                FROM dispatch_order_lines WHERE id IN ({','.join('?' for _ in selected_ids)})""",
            selected_ids,
        )]
    by_id = {row["id"]: row for row in records}
    missing = [line_id for line_id in selected_ids if line_id not in by_id]
    if missing:
        raise DispatchImportError("Some selected rows are missing. Refresh the board and retry")
    selected = [by_id[line_id] for line_id in selected_ids]
    if any(row["queue"] != queue for row in selected):
        raise DispatchImportError("Selected rows do not belong to this table")

    # A Pick List checkbox represents an order in the UI. Export every line in that
    # order, matching the same order-number + store grouping used by "View all".
    if queue == "picklist":
        order_numbers = list(dict.fromkeys(_clean(row["order_number"]) for row in selected))
        order_keys = {(_clean(row["order_number"]).casefold(), _clean(row["store"]).casefold())
                      for row in selected}
        with get_db() as db:
            candidates = [dict(row) for row in db.execute(
                f"""SELECT id,queue,order_number,order_date,store,vendor,item_name,sku,
                           quantity,price_cents,source_row_json
                    FROM dispatch_order_lines
                    WHERE queue='picklist' AND order_number IN ({','.join('?' for _ in order_numbers)})""",
                order_numbers,
            )]
        selected = [row for row in candidates
                    if (_clean(row["order_number"]).casefold(), _clean(row["store"]).casefold()) in order_keys]

    for row in selected:
        try:
            source = json.loads(row.pop("source_row_json") or "{}")
        except (TypeError, json.JSONDecodeError):
            source = {}
        row["sheet_section"] = source.get("section", "")
        row["sheet_fields"] = source.get("fields", [])
        row["sheet_row_number"] = source.get("row")
    selected.sort(key=lambda row: (row.get("sheet_row_number") or 10**9, row["id"]))

    labels: dict[str, str] = {}
    duplicate_labels = {
        "sku", "item", "item name", "quantity", "unit price", "price", "total",
        "date", "order date", "store", "vendor",
    }
    for row in selected:
        for field in row.get("sheet_fields", []):
            key, label = _clean(field.get("key")), _clean(field.get("label"))
            if (key and label
                    and key not in {"column_h", "column_j", "column_l", "shopify_store", "shopify_vendor"}
                    and _header(label) not in duplicate_labels):
                labels.setdefault(key, label)
    keys = list(labels)
    style_key = next((key for key in keys if _header(labels[key]) == "style"), "")
    channel_key = next((key for key in keys if _header(labels[key]) == "channel"), "")
    order_key = next((key for key in keys
                      if re.fullmatch(r"order\s*(?:#|number|no)?", labels[key], re.IGNORECASE)), "")
    preferred = [key for key in (style_key, channel_key, order_key) if key]
    remaining = [key for key in keys if key not in preferred]
    columns = [
        *(["__section"] if queue == "picklist" else []), "__order_number", "__sku",
        *([style_key] if style_key else []), "__quantity", "__unit_price", "__line_total",
        "__order_total", "__order_date", "__store", "__vendor",
        *([channel_key] if channel_key else []), *remaining,
    ]
    headers = [
        "Section" if key == "__section"
        else "Order #" if key == "__order_number"
        else "SKU list" if key == "__sku"
        else "Qty" if key == "__quantity"
        else "Unit price" if key == "__unit_price"
        else "Line total" if key == "__line_total"
        else "Order total" if key == "__order_total"
        else "Order date" if key == "__order_date"
        else "Store" if key == "__store"
        else "Vendor" if key == "__vendor"
        else labels[key]
        for key in columns
    ]

    grouped_rows: dict[tuple[str, str], list[dict[str, Any]]] = {}
    for row in selected:
        order_number = _clean(row.get("order_number"))
        group_key = ("", order_number or _clean(row.get("id")))
        grouped_rows.setdefault(group_key, []).append(row)

    def item_list(items: list[dict[str, Any]], value: Any, *, numbered: bool = False) -> str:
        rendered = [_clean(value(item)) or "-" for item in items]
        return "\n".join(f"{index}. {text}" if numbered else text
                         for index, text in enumerate(rendered, start=1))

    def common_value(items: list[dict[str, Any]], value: Any) -> str:
        values = list(dict.fromkeys(_clean(value(item)) for item in items if _clean(value(item))))
        return "\n".join(values)

    values: list[list[Any]] = []
    for items in grouped_rows.values():
        field_values = [
            {_clean(field.get("key")): _clean(field.get("value"))
             for field in item.get("sheet_fields", [])}
            for item in items
        ]
        def common_field(key: str) -> str:
            return "\n".join(dict.fromkeys(fields.get(key, "") for fields in field_values
                                            if fields.get(key, "")))

        quantities = [max(0, int(item.get("quantity") or 0)) for item in items]
        unit_prices = [int(item.get("price_cents") or 0) / 100 for item in items]
        order_date: date | str = common_value(items, lambda item: item.get("order_date"))
        try:
            order_date = date.fromisoformat(order_date)
        except ValueError:
            pass
        values.append([
            common_value(items, lambda item: item.get("sheet_section")) if key == "__section"
            else common_value(items, lambda item: item.get("order_number")) if key == "__order_number"
            else item_list(items, lambda item: item.get("sku"), numbered=True) if key == "__sku"
            else "\n".join(str(quantity) for quantity in quantities) if key == "__quantity"
            else "\n".join(f"${price:,.2f}" for price in unit_prices) if key == "__unit_price"
            else "\n".join(f"${price * quantity:,.2f}" for price, quantity in zip(unit_prices, quantities)) if key == "__line_total"
            else sum(price * quantity for price, quantity in zip(unit_prices, quantities)) if key == "__order_total"
            else order_date if key == "__order_date"
            else common_value(items, lambda item: item.get("store")) if key == "__store"
            else common_value(items, lambda item: item.get("vendor")) if key == "__vendor"
            else common_field(key) if key == channel_key
            else "\n".join(fields.get(key, "") or "-" for fields in field_values)
            for key in columns
        ])
    return ("Pick ups" if queue == "pickup" else "Pick List"), headers, values


def _dispatch_export_xlsx(title: str, headers: list[str], rows: list[list[Any]]) -> bytes:
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    from openpyxl.worksheet.table import Table, TableStyleInfo
    from openpyxl.utils import get_column_letter

    workbook = Workbook()
    sheet = workbook.active
    sheet.title = title[:31]
    last_column = get_column_letter(len(headers))
    sheet.merge_cells(f"A1:{last_column}1")
    sheet["A1"] = f"{title} - selected rows"
    sheet["A1"].font = Font(size=16, bold=True, color="000000")
    sheet.merge_cells(f"A2:{last_column}2")
    sheet["A2"] = f"Generated {datetime.now().strftime('%Y-%m-%d %H:%M')} | {len(rows)} row{'s' if len(rows) != 1 else ''}"
    sheet["A2"].font = Font(size=10, color="404040")

    header_row = 4
    sheet.append([])
    sheet.append(headers)
    header_fill = PatternFill("solid", fgColor="F2F2F2")
    zebra_fill = PatternFill("solid", fgColor="FAFAFA")
    border = Border(bottom=Side(style="thin", color="BFBFBF"))
    for cell in sheet[header_row]:
        cell.fill = header_fill
        cell.font = Font(bold=True, color="000000")
        cell.alignment = Alignment(horizontal="center", vertical="center")
    for row_number, values in enumerate(rows, start=header_row + 1):
        sheet.append(values)
        line_count = max((str(value or "").count("\n") + 1 for value in values), default=1)
        sheet.row_dimensions[row_number].height = max(18, line_count * 15)
        for cell in sheet[row_number]:
            cell.border = border
            cell.alignment = Alignment(horizontal="center", vertical="top",
                                       wrap_text="\n" in str(cell.value or "") or headers[cell.column - 1] in {
                                           "SKU list", "Style", "Status", "Notes", "Notes / OOS / Other", "STATUS/OOS/Notes",
                                       })
            if row_number % 2 == 0:
                cell.fill = zebra_fill

    for index, header in enumerate(headers, start=1):
        longest = max([len(header), *(max((len(line) for line in str(row[index - 1]).splitlines()), default=0)
                                         for row in rows)], default=len(header))
        minimum = 9 if header in {"Qty", "Unit price", "Line total", "Order total", "Order date", "Store"} else 12
        sheet.column_dimensions[get_column_letter(index)].width = min(max(longest + 2, minimum), 34)
        if header.casefold() in {"sku list", "style", "order #", "order number", "rack"}:
            for cell in sheet.iter_cols(min_col=index, max_col=index, min_row=header_row + 1):
                for value_cell in cell:
                    value_cell.number_format = "@"
                    value_cell.alignment = Alignment(horizontal="center", vertical="top",
                                                     wrap_text="\n" in str(value_cell.value or ""))
        elif header == "Order total":
            for value_cell in sheet[get_column_letter(index)][header_row:]:
                value_cell.number_format = '"$"#,##0.00'
        elif header == "Order date":
            for value_cell in sheet[get_column_letter(index)][header_row:]:
                value_cell.number_format = "yyyy-mm-dd"
    table = Table(displayName=("PickUpsSelectedRows" if title == "Pick ups" else "PickListSelectedRows"),
                  ref=f"A{header_row}:{last_column}{header_row + len(rows)}")
    table.tableStyleInfo = TableStyleInfo(name="TableStyleLight1", showFirstColumn=False,
                                          showLastColumn=False, showRowStripes=True,
                                          showColumnStripes=False)
    sheet.add_table(table)
    sheet.freeze_panes = f"A{header_row + 1}"
    sheet.sheet_view.showGridLines = False
    sheet.page_setup.orientation = "landscape"
    sheet.page_setup.fitToWidth = 1
    sheet.sheet_properties.pageSetUpPr.fitToPage = True
    sheet.print_area = f"A1:{last_column}{header_row + len(rows)}"
    sheet.print_title_rows = f"1:{header_row}"
    output = io.BytesIO()
    workbook.save(output)
    return output.getvalue()


def _dispatch_export_pdf(title: str, headers: list[str], rows: list[list[Any]]) -> bytes:
    from fpdf import FPDF
    from fpdf.fonts import FontFace

    def safe(value: Any) -> str:
        lines = str(value or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")
        text = "\n".join(re.sub(r"[ \t]+", " ", line).strip() for line in lines)
        return text.encode("latin-1", "replace").decode("latin-1")

    class DispatchPDF(FPDF):
        def footer(self) -> None:
            self.set_y(-9)
            self.set_font("Helvetica", "", 8)
            self.set_text_color(100, 116, 139)
            self.cell(0, 5, f"Page {self.page_no()} of {{nb}}", align="R")

    pdf = DispatchPDF(orientation="L", unit="mm", format="A4")
    pdf.alias_nb_pages()
    pdf.set_auto_page_break(auto=True, margin=12)
    pdf.set_margins(12, 12, 12)
    pdf.add_page()
    pdf.set_font("Helvetica", "B", 17)
    pdf.set_text_color(0, 0, 0)
    pdf.cell(0, 9, safe(f"{title} - selected rows"), new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "", 9)
    pdf.set_text_color(0, 0, 0)
    pdf.cell(0, 6, safe(f"Generated {datetime.now().strftime('%Y-%m-%d %H:%M')} | {len(rows)} row{'s' if len(rows) != 1 else ''}"), new_x="LMARGIN", new_y="NEXT")
    pdf.ln(2)
    pdf.set_text_color(0, 0, 0)

    width_by_header = {
        "Section": 1.15, "Order #": .85, "SKU list": 2.0, "Style": 1.3,
        "Qty": .65, "Unit price": .85, "Line total": .85, "Order total": .95, "Order date": .95,
        "Store": .7, "Vendor": 1.25, "Channel": .9, "Order #": .8, "RACK": .6,
        "Status": 1.35, "Notes / OOS / Other": 1.6, "STATUS/OOS/Notes": 1.6,
        "Closeout Price (Match)": 1.35,
    }
    col_widths = [width_by_header.get(header, 1.1) for header in headers]
    pdf.set_font("Helvetica", "", 6.5)

    def formatted(values: list[Any]) -> list[str]:
        output: list[str] = []
        for index, value in enumerate(values):
            header = headers[index]
            if header == "Order total":
                output.append(f"${float(value):,.2f}")
            else:
                output.append(safe(value) or "-")
        return output

    rendered_rows = [formatted(values) for values in rows]
    widths = [pdf.epw * weight / sum(col_widths) for weight in col_widths]

    def estimated_height(values: list[str], heading: bool = False) -> float:
        scale = 1.12 if heading else 1
        lines = max(sum(max(1, math.ceil(pdf.get_string_width(line) * scale /
                                         max(1, widths[index] - 1.6)))
                        for line in value.split("\n"))
                    for index, value in enumerate(values))
        return lines * 3.8 + 2.8

    heading_height = estimated_height([safe(header) for header in headers], heading=True)

    def render_table(table_rows: list[list[str]]) -> None:
        with pdf.table(
            align="LEFT", borders_layout="HORIZONTAL_LINES", cell_fill_color=(250, 250, 250),
            cell_fill_mode="ROWS", col_widths=col_widths, gutter_height=.4, line_height=3.8,
            headings_style=FontFace(emphasis="B", size_pt=6.5, color=(0, 0, 0),
                                    fill_color=(242, 242, 242)),
            padding=(1.2, .8), repeat_headings=1, wrapmode="WORD",
        ) as table:
            heading = table.row()
            for header in headers:
                heading.cell(safe(header), align="CENTER")
            for values in table_rows:
                output_row = table.row()
                for index, value in enumerate(values):
                    output_row.cell(value, align="CENTER")

    chunk: list[list[str]] = []
    used_height = heading_height
    available_height = pdf.h - pdf.b_margin - pdf.get_y() - 3
    for values in rendered_rows:
        row_height = estimated_height(values)
        if chunk and used_height + row_height > available_height:
            render_table(chunk)
            pdf.add_page()
            chunk = []
            used_height = heading_height
            available_height = pdf.h - pdf.b_margin - pdf.get_y() - 3
        chunk.append(values)
        used_height += row_height
    if chunk:
        render_table(chunk)

    return bytes(pdf.output())


def export_dispatch_lines(queue: str, line_ids: list[str], file_format: str) -> tuple[bytes, str, str]:
    title, headers, rows = _dispatch_export_data(queue, line_ids)
    date = datetime.now().strftime("%Y-%m-%d")
    slug = "pick-ups" if queue == "pickup" else "pick-list"
    if file_format == "xlsx":
        return (_dispatch_export_xlsx(title, headers, rows),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                f"selected-{slug}-{date}.xlsx")
    if file_format == "pdf":
        return (_dispatch_export_pdf(title, headers, rows), "application/pdf",
                f"selected-{slug}-{date}.pdf")
    raise DispatchImportError("Export format must be xlsx or pdf")


def update_order_line(line_id: str, changes: dict[str, Any], actor: str) -> dict[str, Any]:
    ensure_schema()
    allowed = {"work_status", "confirmation_number", "notes"}
    clean = {key: _clean(value) for key, value in changes.items() if key in allowed and value is not None}
    if not clean:
        raise DispatchImportError("No order changes were provided")
    if "work_status" in clean and clean["work_status"] not in WORK_STATUSES:
        raise DispatchImportError("Invalid work status")
    if any(len(value) > (2000 if key == "notes" else 200) for key, value in clean.items()):
        raise DispatchImportError("Order update is too long")
    now = _now()
    with get_db(write=True) as db:
        current = db.execute("SELECT * FROM dispatch_order_lines WHERE id=?", (line_id,)).fetchone()
        if not current:
            raise DispatchImportError("Order line not found")
        changed = {key: value for key, value in clean.items() if current[key] != value}
        if changed:
            assignments = ",".join(f"{key}=?" for key in changed)
            db.execute(f"UPDATE dispatch_order_lines SET {assignments},updated_at=? WHERE id=?",
                       (*changed.values(), now, line_id))
            db.execute(
                "INSERT INTO dispatch_order_events(line_id,action,actor,changes_json,created_at) VALUES(?,?,?,?,?)",
                (line_id, "work_updated", actor, json.dumps(changed), now),
            )
    return next(line for line in get_board()["lines"] if line["id"] == line_id)


def list_cs_contacts() -> list[dict[str, Any]]:
    ensure_schema()
    with get_db() as db:
        return [dict(row) for row in db.execute(
            "SELECT rowid AS reachout_id,* FROM dispatch_cs_contacts ORDER BY created_at DESC, id DESC"
        )]


def save_cs_contact(order_number: str, method: str, customer_message: str,
                    next_step: str, status: str, actor: str, cs_person: str = "",
                    occurred_at: str = "", worked: bool | None = None,
                    outcome: str = "", notes: str = "") -> dict[str, Any]:
    order_number, method = _clean(order_number), _clean(method)
    customer_message, next_step = _clean(customer_message), _clean(next_step)
    if not order_number or not method or not customer_message:
        raise DispatchImportError("Order, contact method, and customer summary are required")
    if status not in {"Not resolved", "Pending", "Resolved"}:
        raise DispatchImportError("Invalid contact status")
    occurred_at, outcome, notes = _clean(occurred_at), _clean(outcome), _clean(notes)
    if (len(order_number) > 120 or len(method) > 80 or len(customer_message) > 4000 or
            len(next_step) > 2000 or len(occurred_at) > 80 or len(outcome) > 120 or len(notes) > 500):
        raise DispatchImportError("Contact entry is too long")
    now, contact_id = _now(), "dc_" + uuid4().hex
    with get_db(write=True) as db:
        db.execute(
            """INSERT INTO dispatch_cs_contacts
               (id,order_number,cs_person,method,customer_message,next_step,status,created_at,created_by,resolved_at,
                occurred_at,worked,outcome,notes)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (contact_id, order_number, _clean(cs_person) or actor or "Unknown user", method, customer_message, next_step,
             status, now, actor, now if status == "Resolved" else "", occurred_at or now,
             -1 if worked is None else int(worked), outcome, notes),
        )
        return dict(db.execute("SELECT rowid AS reachout_id,* FROM dispatch_cs_contacts WHERE id=?", (contact_id,)).fetchone())


def update_cs_contact_status(contact_id: str, status: str, actor: str) -> dict[str, Any]:
    if status not in {"Not resolved", "Pending", "Resolved"}:
        raise DispatchImportError("Invalid contact status")
    ensure_schema()
    with get_db(write=True) as db:
        current = db.execute("SELECT * FROM dispatch_cs_contacts WHERE id=?", (contact_id,)).fetchone()
        if not current:
            raise DispatchImportError("CS contact not found")
        db.execute(
            "UPDATE dispatch_cs_contacts SET status=?,resolved_at=? WHERE id=?",
            (status, _now() if status == "Resolved" else "", contact_id),
        )
        return dict(db.execute("SELECT rowid AS reachout_id,* FROM dispatch_cs_contacts WHERE id=?", (contact_id,)).fetchone())


def delete_cs_contact(contact_id: str) -> None:
    ensure_schema()
    with get_db(write=True) as db:
        if not db.execute("DELETE FROM dispatch_cs_contacts WHERE id=?", (_clean(contact_id),)).rowcount:
            raise DispatchImportError("CS contact not found")


def get_order_tags(order_number: str) -> dict[str, Any]:
    ensure_schema()
    with get_db() as db:
        row = db.execute("SELECT value_json FROM dispatch_order_tags WHERE order_number=?", (_clean(order_number),)).fetchone()
    return json.loads(row["value_json"]) if row else {}


def save_order_tags(order_number: str, value: dict[str, Any], actor: str) -> dict[str, Any]:
    order_number = _clean(order_number)
    if not order_number or len(order_number) > 120:
        raise DispatchImportError("Invalid order number")
    payload = json.dumps(value, separators=(",", ":"))
    if len(payload) > 100_000:
        raise DispatchImportError("Order tags are too large")
    ensure_schema()
    with get_db(write=True) as db:
        db.execute(
            """INSERT INTO dispatch_order_tags(order_number,value_json,updated_at,updated_by) VALUES(?,?,?,?)
               ON CONFLICT(order_number) DO UPDATE SET value_json=excluded.value_json,
               updated_at=excluded.updated_at,updated_by=excluded.updated_by""",
            (order_number, payload, _now(), actor),
        )
    return value


def _sheet_rows(values: list[list[Any]], header_index: int = 0) -> list[dict[str, str]]:
    if len(values) <= header_index:
        return []
    headers = [_header(str(value)) for value in values[header_index]]
    return [
        {header: _clean(row[index] if index < len(row) else "") for index, header in enumerate(headers) if header}
        for row in values[header_index + 1:]
        if any(_clean(value) for value in row)
    ]


def _sheet_rows_with_fields(
    values: list[list[Any]], header_index: int = 0, field_limit: int = 10
) -> list[tuple[dict[str, str], list[dict[str, str]]]]:
    """Return normalized lookup values and the original A-J sheet fields."""
    if len(values) <= header_index:
        return []
    labels = [_clean(value) for value in values[header_index]]
    headers = [_header(value) for value in labels]
    result: list[tuple[dict[str, str], list[dict[str, str]]]] = []
    for sheet_row_number, raw_row in enumerate(values[header_index + 1:], start=header_index + 2):
        if not any(_clean(value) for value in raw_row):
            continue
        row = {
            header: _clean(raw_row[index] if index < len(raw_row) else "")
            for index, header in enumerate(headers)
            if header
        }
        row["_sheet_row_number"] = str(sheet_row_number)
        fields = [
            {
                "key": f"column_{chr(97 + index)}",
                "label": labels[index] or f"Column {chr(65 + index)}",
                "value": _clean(raw_row[index] if index < len(raw_row) else ""),
            }
            for index in range(min(field_limit, len(labels)))
        ]
        result.append((row, fields))
    return result


def _sheet_number(value: Any) -> float:
    try:
        return float(re.sub(r"[$,]", "", _clean(value)) or 0)
    except ValueError:
        return 0


def _read_operational_sheet(spreadsheet_id: str, range_name: str) -> list[list[str]]:
    from services.sheets import read_sheet_cached
    return read_sheet_cached(spreadsheet_id, range_name, ttl=60, force_refresh=True)


def _risk_review_status_options(
    spreadsheet_id: str, range_name: str = "'RISKEY'!I2:I501",
) -> list[str]:
    """Read status choices directly from a Google Sheet validation rule."""
    from services.sheets import get_data_validations, read_sheet_cached

    rule = get_data_validations(spreadsheet_id, range_name, force_refresh=True).get(0, {})
    choices: list[str] = []
    if rule.get("type") == "ONE_OF_RANGE" and rule.get("values"):
        range_name = _clean(rule["values"][0]).lstrip("=")
        if range_name:
            choices.extend(
                _clean(value)
                for row in read_sheet_cached(spreadsheet_id, range_name, ttl=300, force_refresh=True)
                for value in row
                if _clean(value)
            )
    elif rule.get("type") == "ONE_OF_LIST":
        choices.extend(_clean(value) for value in rule.get("values", []) if _clean(value))
    return list(dict.fromkeys(choices))


def _sheet_work_status(status: str) -> str:
    value = status.casefold()
    if "oos" in value or "out of stock" in value:
        return "Out of stock"
    if "conf" in value:
        return "Confirmed"
    if "order" in value:
        return "Ordered"
    if "pick" in value or "done" in value:
        return "Picked"
    return "New"


def _sheet_order_line(tab: str, block: str, row_number: int, sku: Any, channel: Any,
                      order_number: Any, status: Any = "", notes: Any = "",
                      flags: list[str] | None = None, price: Any = 0,
                      section: str = "", section_order: int | None = None,
                      fields: list[dict[str, str]] | None = None) -> dict[str, Any] | None:
    sku, channel, order_number = _clean(sku), _clean(channel), _clean(order_number)
    if not sku or not order_number or sku.casefold() == "next day" or order_number.casefold() == "next day":
        return None
    identity = f"sheet|{tab}|{block}|{row_number}|{order_number}|{sku}"
    source_key = hashlib.sha256(identity.encode()).hexdigest()
    status, notes = _clean(status), _clean(notes)
    return {
        "id": "dl_" + source_key[:24], "source_key": source_key,
        "order_number": order_number or f"{tab}-{row_number}", "item_id": "",
        "order_date": "", "store": "", "customer_name": "", "customer_email": "",
        "item_name": sku, "sku": sku, "quantity": 1, "price_cents": int(_sheet_number(price) * 100),
        "vendor": "", "queue": "pickup" if tab == "Pickups" else "picklist",
        "flags": [section or f"sheet_{block}", *(flags or [])], "work_status": _sheet_work_status(status),
        "confirmation_number": status if "conf" in status.casefold() else "", "notes": notes or status,
        "source_row": {
            "tab": tab, "row": row_number, "block": block,
            "section": section, "section_order": section_order, "fields": fields or [],
        },
    }


_SHOPIFY_LOOKUP_TTL = timedelta(hours=12)
_SHOPIFY_DETAIL_VERSION = 1


def _shopify_lookup_fresh(value: Any) -> bool:
    try:
        checked = datetime.fromisoformat(_clean(value).replace("Z", "+00:00"))
        if checked.tzinfo is None:
            checked = checked.replace(tzinfo=timezone.utc)
        return datetime.now(timezone.utc) - checked.astimezone(timezone.utc) < _SHOPIFY_LOOKUP_TTL
    except ValueError:
        return False


def _enrich_shopify_order_lines(lines: list[dict[str, Any]]) -> None:
    """Attach exact Shopify order-line details and cache them on source rows."""
    cached: dict[str, dict[str, str]] = {}
    with get_db() as db:
        for row in db.execute(
            "SELECT source_key,store,vendor,source_row_json FROM dispatch_order_lines"
        ):
            try:
                source = json.loads(row["source_row_json"] or "{}")
            except (TypeError, ValueError):
                continue
            checked_at = _clean(source.get("shopify_checked_at"))
            if (_shopify_lookup_fresh(checked_at)
                    and source.get("shopify_detail_version") == _SHOPIFY_DETAIL_VERSION):
                cached[_clean(row["source_key"])] = {
                    "store": _clean(row["store"]),
                    "vendor": _clean(row["vendor"]),
                    "order_date": _clean(source.get("shopify_order_date")),
                    "price": _clean(source.get("shopify_price")),
                    "image_url": _clean(source.get("shopify_image_url")),
                    "checked_at": checked_at,
                }

    pending = [
        (line["order_number"], line["sku"])
        for line in lines if line["source_key"] not in cached
    ]
    matches: dict[tuple[str, str], dict[str, str]] = {}
    complete = False
    if pending:
        try:
            from services.order_management_order_lookup import exact_order_line_facets
            matches, complete = exact_order_line_facets(pending)
        except Exception as exc:
            _LOG.warning("Dispatch Shopify enrichment failed (%s)", type(exc).__name__)

    checked_at = _now()
    for line in lines:
        source = line["source_row"]
        cached_value = cached.get(line["source_key"])
        order_key = _clean(line["order_number"]).lstrip("#").casefold()
        sku_key = _clean(line["sku"]).casefold()
        match = matches.get((order_key, sku_key))
        if cached_value:
            match = cached_value
            source["shopify_checked_at"] = cached_value["checked_at"]
        elif match:
            source["shopify_checked_at"] = checked_at
        elif complete:
            source["shopify_checked_at"] = checked_at
            source["shopify_detail_version"] = _SHOPIFY_DETAIL_VERSION

        if match:
            line["store"] = _clean(match.get("store")) or line["store"]
            line["vendor"] = _clean(match.get("vendor")) or line["vendor"]
            if not _clean(line.get("order_date")):
                line["order_date"] = _clean(match.get("order_date"))
            if not line.get("price_cents") and _clean(match.get("price")):
                line["price_cents"] = _price_cents(_clean(match.get("price")), source.get("row") or 0)
            source["shopify_order_date"] = _clean(match.get("order_date"))
            source["shopify_price"] = _clean(match.get("price"))
            source["shopify_image_url"] = _clean(match.get("image_url"))
            source["shopify_detail_version"] = _SHOPIFY_DETAIL_VERSION
        source["fields"] = [
            *[field for field in source.get("fields", [])
              if field.get("key") not in {"shopify_store", "shopify_vendor", "shopify_order_date", "shopify_price"}],
            {"key": "shopify_store", "label": "Store", "value": line["store"]},
            {"key": "shopify_vendor", "label": "Vendor", "value": line["vendor"]},
        ]


def _pickup_columns(pickups: list[list[Any]]) -> dict[str, Any]:
    if not pickups:
        raise DispatchImportError("Pickups must contain a header row")
    labels = [_clean(value) for value in pickups[0]]
    expected = (
        (0, "SKU", {_header(alias) for alias in HEADER_ALIASES["sku"]}),
        (1, "Channel", {_header(alias) for alias in HEADER_ALIASES["store"]}),
        (2, "Order #", {_header(alias) for alias in HEADER_ALIASES["order_number"]}),
    )
    missing = [name for index, name, aliases in expected
               if index >= len(labels) or _header(labels[index]) not in aliases]
    if missing:
        raise DispatchImportError(f"Pickups is missing required column(s): {', '.join(missing)}")
    return {"sku": 0, "channel": 1, "order_number": 2, "status": 3, "notes": 4, "labels": labels}


def _pickup_labels(pickups: list[list[Any]]) -> list[dict[str, Any]]:
    labels: list[dict[str, Any]] = []
    for row_number, row in enumerate(pickups[1:], start=2):
        values = [_clean(row[index] if index < len(row) else "") for index in range(6)]
        if values[0] and values[0].casefold() == values[2].casefold() == values[5].casefold() \
                and not any(values[index] for index in (1, 3, 4)):
            labels.append({"name": values[0], "row": row_number, "order": len(labels)})
    for index, label in enumerate(labels):
        end_row = labels[index + 1]["row"] if index + 1 < len(labels) else len(pickups) + 1
        label["rows"] = []
        for row_number in range(label["row"] + 1, end_row):
            row = pickups[row_number - 1] if row_number <= len(pickups) else []
            values = [_clean(row[column] if column < len(row) else "") for column in range(6)]
            if any(values):
                label["rows"].append({
                    "row": row_number, "sku": values[0], "channel": values[1],
                    "order_number": values[2], "status": values[3], "notes": values[4],
                    "style": values[5], "complete": bool(values[0] and values[1] and values[2]),
                })
    # Google Sheets omits unused trailing rows from values.get(). Keep ten entry
    # slots available beneath the existing final NEXT DAY label; saving a slot
    # writes to that exact physical row and does not create another label.
    if labels and labels[-1]["name"].casefold() == "next day":
        label = labels[-1]
        empty_slots = sum(not row["complete"] for row in label["rows"])
        next_row = len(pickups) + 1
        for row_number in range(next_row, next_row + max(0, 10 - empty_slots)):
            label["rows"].append({
                "row": row_number, "sku": "", "channel": "SHOPIFY",
                "order_number": "", "status": "", "notes": "",
                "style": "", "complete": False,
            })
    return labels


PICKUP_SHEET_FIELDS = (
    (0, "column_a", "SKU"),
    (1, "column_b", "Channel"),
    (2, "column_c", "Order #"),
    (3, "column_d", "Status"),
    (4, "column_e", "Notes / OOS / Other"),
    (5, "column_f", "Style"),
    (6, "column_g", "Closeout Price (Match)"),
    (7, "column_h", "Closeout Price (Do Not Touch)"),
    (9, "column_j", ""),
    (11, "column_l", ""),
)


def _closeout_price(value: Any) -> tuple[Decimal, str] | None:
    """Return a comparable decimal and the sheet value for one valid price."""
    raw = _clean(value)
    if not raw:
        return None
    try:
        price = Decimal(raw.replace("$", "").replace(",", ""))
    except InvalidOperation:
        return None
    return (price, raw) if price.is_finite() and price >= 0 else None


def _apply_closeout_matches(
    pickups: list[list[Any]], closeouts: list[list[Any]],
) -> tuple[list[list[Any]], list[dict[str, Any]]]:
    """Derive Pickups G/H from an exact Closeouts SKU + Style match."""
    if not pickups or not closeouts:
        return pickups, []
    closeout_headers = [_header(value) for value in closeouts[0]]
    required = ((0, "SKU", "sku"), (1, "Style Number", "style number"),
                (4, "Closeout Price (Do Not Touch)", "closeout price do not touch"))
    missing = [label for index, label, expected in required
               if index >= len(closeout_headers) or closeout_headers[index] != expected]
    if missing:
        raise DispatchImportError(
            f"Closeouts is missing required column(s): {', '.join(missing)}"
        )

    prices: dict[tuple[str, str], tuple[Decimal, str]] = {}
    conflicts: set[tuple[str, str]] = set()
    for row in closeouts[1:]:
        sku = _clean(row[0] if len(row) > 0 else "")
        style = _clean(row[1] if len(row) > 1 else "")
        price = _closeout_price(row[4] if len(row) > 4 else "")
        if not sku or not style or price is None:
            continue
        key = (sku.casefold(), style.casefold())
        if key in prices and prices[key][0] != price[0]:
            conflicts.add(key)
        else:
            prices[key] = price
    if conflicts:
        examples = ", ".join(f"{sku} / {style}" for sku, style in sorted(conflicts)[:3])
        _LOG.warning("Skipping ambiguous Closeouts prices for: %s", examples)

    updated = [list(row) for row in pickups]
    writes: list[dict[str, Any]] = []
    label_rows = {label["row"] for label in _pickup_labels(updated)}
    for row_number, row in enumerate(updated[1:], start=2):
        if row_number in label_rows:
            continue
        if len(row) < 8:
            row.extend([""] * (8 - len(row)))
        sku, order_number, style = _clean(row[0]), _clean(row[2]), _clean(row[5])
        if not sku or not style or not order_number:
            continue
        key = (sku.casefold(), style.casefold())
        if key in conflicts:
            continue
        match = prices.get(key)
        result, price = ("Yes", match[1]) if match else ("No", "")
        if _clean(row[6]) == result and _clean(row[7]) == price:
            continue
        row[6], row[7] = result, price
        writes.append({
            "range": f"'Pickups'!G{row_number}:H{row_number}",
            "majorDimension": "ROWS",
            "values": [[result, price]],
        })
    return updated, writes


def _picklist_sections(picklist: list[list[Any]]) -> list[dict[str, Any]]:
    """Discover Pick List column groups from its section and field header rows."""
    if len(picklist) < 2:
        raise DispatchImportError("Pick List must contain section and column header rows")
    section_headers = [_clean(value) for value in picklist[0]]
    field_labels = [_clean(value) for value in picklist[1]]
    field_headers = [_header(value) for value in field_labels]
    starts = [(index, label) for index, label in enumerate(section_headers) if label]
    if not starts:
        raise DispatchImportError("Pick List does not contain any section headers")
    width = max(len(row) for row in picklist)
    sections: list[dict[str, Any]] = []
    for order, (start, label) in enumerate(starts):
        end = starts[order + 1][0] if order + 1 < len(starts) else width
        headers = {field_headers[index]: index for index in range(start, min(end, len(field_headers)))
                   if field_headers[index]}

        def find(aliases: set[str]) -> int | None:
            return next((index for name, index in headers.items() if name in aliases), None)

        sku_col = find({_header(alias) for alias in HEADER_ALIASES["sku"]})
        channel_col = find({_header(alias) for alias in HEADER_ALIASES["store"]})
        order_col = find({_header(alias) for alias in HEADER_ALIASES["order_number"]})
        # A section without its own Channel column (e.g. MAX RETAIL) is read with the section name as its channel.
        missing = [name for name, column in (("SKU", sku_col), ("Order #", order_col)) if column is None]
        if missing:
            raise DispatchImportError(
                f"Pick List section '{label}' is missing required column(s): {', '.join(missing)}"
            )
        notes_col = next((index for name, index in headers.items()
                          if any(word in name.split() for word in ("status", "notes", "oos", "other"))), None)
        sections.append({
            "label": label, "order": order, "key": _header(label).replace(" ", "_"),
            "sku": sku_col, "rack": find({"rack"}), "channel": channel_col,
            "order_number": order_col, "notes": notes_col, "field_labels": field_labels,
        })
    return sections


def _column_letter(index: int) -> str:
    result = ""
    index += 1
    while index:
        index, remainder = divmod(index - 1, 26)
        result = chr(65 + remainder) + result
    return result


def update_order_sheet_field(line_id: str, field_key: str, value: str,
                             spreadsheet_id: str, actor: str) -> dict[str, Any]:
    """Write one allowlisted Dispatch cell and refresh its local sheet snapshot."""
    from services.sheets import write_sheet

    ensure_schema()
    value = _clean(value)
    if len(value) > 2000:
        raise DispatchImportError("Sheet value is too long")
    with get_db() as db:
        current_row = db.execute(
            "SELECT * FROM dispatch_order_lines WHERE id=?", (line_id,),
        ).fetchone()
    if not current_row:
        raise DispatchImportError("Order line not found")
    current = dict(current_row)
    try:
        source = json.loads(current.get("source_row_json") or "{}")
    except (TypeError, json.JSONDecodeError):
        source = {}
    if not any(field.get("key") == field_key for field in source.get("fields", [])):
        raise DispatchImportError("This sheet field is missing or stale. Sync the Google Sheet and retry.")

    tab = _clean(source.get("tab"))
    row_number = int(source.get("row") or 0)
    if row_number < 2:
        raise DispatchImportError("This sheet row is missing or stale. Sync the Google Sheet and retry.")
    try:
        if current["queue"] == "pickup" and tab == "Pickups":
            columns = {"column_d": 3, "column_e": 4}
            if field_key not in columns:
                raise DispatchImportError("This Pick ups field cannot be edited")
            values = _read_operational_sheet(spreadsheet_id, "'Pickups'!A1:L")
            layout = _pickup_columns(values)
            column_index = columns[field_key]
            sku_index, order_index = layout["sku"], layout["order_number"]
        elif current["queue"] == "picklist" and tab == "Pick List":
            if field_key != "notes":
                raise DispatchImportError("Only STATUS/OOS/Notes can be edited in Pick List")
            values = _read_operational_sheet(spreadsheet_id, "'Pick List'!A1:ZZ")
            section = next((item for item in _picklist_sections(values)
                            if item["key"] == source.get("block")), None)
            if not section or section["notes"] is None:
                raise DispatchImportError("This Pick List notes column is missing. Sync the Google Sheet and retry.")
            column_index = section["notes"]
            sku_index, order_index = section["sku"], section["order_number"]
        else:
            raise DispatchImportError("This sheet field cannot be edited")
    except DispatchImportError:
        raise
    except Exception as exc:
        raise DispatchImportError(f"Could not validate the Google Sheet row: {exc}") from exc

    if row_number > len(values):
        raise DispatchImportError("This sheet row moved or was removed. Sync the Google Sheet and retry.")
    sheet_row = values[row_number - 1]
    cell = lambda index: _clean(sheet_row[index] if index < len(sheet_row) else "")
    same_order = cell(order_index).lstrip("#").casefold() == _clean(current["order_number"]).lstrip("#").casefold()
    same_sku = cell(sku_index).casefold() == _clean(current["sku"]).casefold()
    if not same_order or not same_sku:
        raise DispatchImportError("This sheet row changed. Sync the Google Sheet and retry.")

    target_range = f"'{tab}'!{_column_letter(column_index)}{row_number}"
    try:
        write_sheet(spreadsheet_id, target_range, [[value]], value_input_option="RAW")
    except Exception as exc:
        raise DispatchImportError(f"Google Sheet update failed: {exc}") from exc

    now = _now()
    with get_db(write=True) as db:
        latest = db.execute(
            "SELECT source_row_json FROM dispatch_order_lines WHERE id=?", (line_id,),
        ).fetchone()
        latest_source = json.loads(latest["source_row_json"] or "{}") if latest else source
        for field in latest_source.get("fields", []):
            if field.get("key") == field_key:
                field["value"] = value
                break
        changes: dict[str, Any] = {"source_row_json": json.dumps(latest_source), "updated_at": now}
        if field_key in {"column_d", "notes"}:
            changes["work_status"] = _sheet_work_status(value)
            changes["confirmation_number"] = value if "conf" in value.casefold() else ""
        if field_key in {"column_e", "notes"}:
            changes["notes"] = value
        assignments = ",".join(f"{key}=?" for key in changes)
        db.execute(f"UPDATE dispatch_order_lines SET {assignments} WHERE id=?",
                   (*changes.values(), line_id))
        db.execute(
            "INSERT INTO dispatch_order_events(line_id,action,actor,changes_json,created_at) VALUES(?,?,?,?,?)",
            (line_id, "sheet_field_updated", actor,
             json.dumps({"field_key": field_key, "value": value, "range": target_range}), now),
        )
    return next(line for line in get_board()["lines"] if line["id"] == line_id)


def _operational_order_lines(pickups: list[list[Any]], picklist: list[list[Any]]) -> list[dict[str, Any]]:
    lines: list[dict[str, Any]] = []
    if len(pickups) > 1:
        pickup_columns = _pickup_columns(pickups)
        pickup_labels = {label["row"]: label for label in _pickup_labels(pickups)}
        current_label: dict[str, Any] | None = None
        width = max(len(pickup_columns["labels"]), PICKUP_SHEET_FIELDS[-1][0] + 1)
        for row_number, row in enumerate(pickups[1:], start=2):
            if row_number in pickup_labels:
                current_label = pickup_labels[row_number]
                continue
            values = [*row, *([""] * (width - len(row)))]
            status = _clean(values[pickup_columns["status"]]) if pickup_columns["status"] is not None else ""
            notes = _clean(values[pickup_columns["notes"]]) if pickup_columns["notes"] is not None else ""
            fields = [
                {
                    "key": key,
                    "label": fixed_label or (
                        _clean(pickup_columns["labels"][index])
                        if index < len(pickup_columns["labels"]) else ""
                    ),
                    "value": _clean(values[index]),
                }
                for index, key, fixed_label in PICKUP_SHEET_FIELDS
            ]
            line = _sheet_order_line(
                "Pickups", "pickup", row_number, values[pickup_columns["sku"]],
                values[pickup_columns["channel"]], values[pickup_columns["order_number"]],
                status, notes, section=current_label["name"] if current_label else "",
                section_order=current_label["order"] if current_label else None, fields=fields,
            )
            if line:
                lines.append(line)
    sections = _picklist_sections(picklist)
    width = max(len(row) for row in picklist)
    for row_number, row in enumerate(picklist[2:], start=3):
        values = [*row, *([""] * (width - len(row)))]
        for section in sections:
            extra: list[str] = []
            rack = _clean(values[section["rack"]]) if section["rack"] is not None else ""
            if rack:
                extra.append(f"rack_{rack}")
            notes = _clean(values[section["notes"]]) if section["notes"] is not None else ""
            field_keys = sorted(
                (key for key in ("sku", "rack", "channel", "order_number", "notes")
                 if section[key] is not None),
                key=lambda key: section[key],
            )
            fields = [{"key": key, "label": section["field_labels"][section[key]],
                       "value": _clean(values[section[key]])}
                      for key in field_keys]
            line = _sheet_order_line(
                "Pick List", section["key"], row_number, values[section["sku"]],
                values[section["channel"]] if section["channel"] is not None else section["label"],
                values[section["order_number"]], notes, notes, extra,
                section=section["label"], section_order=section["order"], fields=fields,
            )
            if line:
                lines.append(line)
    return lines


def update_pickup_sheet_row(values: dict[str, Any], spreadsheet_id: str, actor: str) -> dict[str, Any]:
    """Fill one existing row belonging to the selected Pickups label."""
    from services.sheets import write_sheet

    pickups = _read_operational_sheet(spreadsheet_id, "'Pickups'!A1:L")
    layout, labels = _pickup_columns(pickups), _pickup_labels(pickups)
    label_name, label_row, row_number = (
        _clean(values.get("label", "")), values.get("label_row"), values.get("row_number")
    )
    label = next((item for item in labels if item["row"] == label_row
                  and item["name"].casefold() == label_name.casefold()), None)
    slot = next((item for item in (label or {}).get("rows", []) if item["row"] == row_number), None)
    if not label or not slot:
        raise DispatchImportError("This Pick ups row moved. Refresh the board and retry")
    clean = {key: _clean(values.get(key, "")) for key in ("sku", "channel", "order_number", "status", "notes", "style")}
    if not all(clean[key] for key in ("sku", "channel", "order_number")):
        raise DispatchImportError("SKU, Channel, and Order # are required")
    if any(len(value) > 2000 for value in clean.values()):
        raise DispatchImportError("Pickup line value is too long")
    identity = (clean["order_number"].lstrip("#").casefold(), clean["sku"].casefold())
    for current_row_number, row in enumerate(pickups[1:], start=2):
        if current_row_number == row_number:
            continue
        order = _clean(row[layout["order_number"]] if layout["order_number"] < len(row) else "")
        sku = _clean(row[layout["sku"]] if layout["sku"] < len(row) else "")
        if (order.lstrip("#").casefold(), sku.casefold()) == identity:
            raise DispatchImportError("This Order # and SKU already exist in Pickups")

    row_values = [[clean[key] for key in ("sku", "channel", "order_number", "status", "notes", "style")]]
    try:
        write_sheet(spreadsheet_id, f"'Pickups'!A{row_number}:F{row_number}", row_values,
                    value_input_option="RAW")
    except DispatchImportError:
        raise
    except Exception as exc:
        raise DispatchImportError(f"Google Sheet pickup line update failed: {exc}") from exc

    sync_operational_sheet(actor, spreadsheet_id)
    return get_board()


def add_pickup_sheet_label(label: str, spreadsheet_id: str, actor: str) -> dict[str, Any]:
    """Add a Pickups tab label and ten persistent editable rows below it."""
    from services.sheets import batch_update, get_sheet_id_by_title, write_sheet

    pickups = _read_operational_sheet(spreadsheet_id, "'Pickups'!A1:L")
    name = _clean(label)
    if not name or len(name) > 120:
        raise DispatchImportError("Label must be between 1 and 120 characters")
    labels = _pickup_labels(pickups)
    target_row = len(pickups) + 1
    try:
        rows = [[name, "", name, "", "", name], *([["", "SHOPIFY", "", "", "", ""]] * 10)]
        write_sheet(spreadsheet_id, f"'Pickups'!A{target_row}:F{target_row + 10}",
                    rows, value_input_option="RAW")
        sheet_id = get_sheet_id_by_title(spreadsheet_id, "Pickups")
        if sheet_id is not None:
            requests: list[dict[str, Any]] = []
            if labels:
                source_index, target_index = labels[-1]["row"] - 1, target_row - 1
                requests.append({"copyPaste": {
                    "source": {"sheetId": sheet_id, "startRowIndex": source_index,
                               "endRowIndex": source_index + 1, "startColumnIndex": 0, "endColumnIndex": 12},
                    "destination": {"sheetId": sheet_id, "startRowIndex": target_index,
                                    "endRowIndex": target_index + 1, "startColumnIndex": 0, "endColumnIndex": 12},
                    "pasteType": "PASTE_FORMAT",
                }})
            data_rows = [row_number for row_number, row in enumerate(pickups[1:], start=2)
                         if row_number not in {item["row"] for item in labels}
                         and any(_clean(value) for value in row[:6])]
            if data_rows:
                source_index, start_index = data_rows[-1] - 1, target_row
                for paste_type in ("PASTE_FORMAT", "PASTE_DATA_VALIDATION"):
                    requests.append({"copyPaste": {
                        "source": {"sheetId": sheet_id, "startRowIndex": source_index,
                                   "endRowIndex": source_index + 1, "startColumnIndex": 0, "endColumnIndex": 12},
                        "destination": {"sheetId": sheet_id, "startRowIndex": start_index,
                                        "endRowIndex": start_index + 10, "startColumnIndex": 0, "endColumnIndex": 12},
                        "pasteType": paste_type,
                    }})
            if requests:
                batch_update(spreadsheet_id, requests)
    except DispatchImportError:
        raise
    except Exception as exc:
        raise DispatchImportError(f"Google Sheet pickup label update failed: {exc}") from exc
    sync_operational_sheet(actor, spreadsheet_id)
    return get_board()


def _copy_sheet_row_style(spreadsheet_id: str, tab: str, source_row: int,
                          target_row: int, column_count: int) -> None:
    """Copy formatting and dropdowns onto a newly appended sheet row."""
    if source_row < 1 or target_row < 1 or source_row == target_row or column_count < 1:
        return
    from services.sheets import batch_update, get_sheet_id_by_title

    sheet_id = get_sheet_id_by_title(spreadsheet_id, tab)
    if sheet_id is None:
        return
    source = {
        "sheetId": sheet_id, "startRowIndex": source_row - 1, "endRowIndex": source_row,
        "startColumnIndex": 0, "endColumnIndex": column_count,
    }
    destination = {
        "sheetId": sheet_id, "startRowIndex": target_row - 1, "endRowIndex": target_row,
        "startColumnIndex": 0, "endColumnIndex": column_count,
    }
    batch_update(spreadsheet_id, [
        {"copyPaste": {"source": source, "destination": destination, "pasteType": paste_type}}
        for paste_type in ("PASTE_FORMAT", "PASTE_DATA_VALIDATION")
    ])


def _bounded(value: Any, limit: int, label: str) -> str:
    cleaned = _clean(value)
    if len(cleaned) > limit:
        raise DispatchImportError(f"{label} is too long")
    return cleaned


def _header_index(labels: list[str], aliases: set[str]) -> int | None:
    return next((index for index, label in enumerate(labels) if _header(label) in aliases), None)


def _mapped_sheet_row(existing: list[Any], labels: list[str],
                      fields: tuple[tuple[str, set[str]], ...],
                      values: dict[str, str], required: set[str]) -> tuple[int, list[str]]:
    positions: dict[str, int] = {}
    for key, aliases in fields:
        index = _header_index(labels, aliases)
        if index is None:
            if key in required:
                raise DispatchImportError(f"The Google Sheet is missing a {key.replace('_', ' ')} column")
            continue
        positions[key] = index
    width = max(positions.values()) + 1
    row = [_clean(existing[index]) if index < len(existing) else "" for index in range(width)]
    for key, index in positions.items():
        row[index] = values.get(key, "")
    return width, row


def add_picklist_sheet_row(values: dict[str, Any], spreadsheet_id: str, actor: str) -> dict[str, Any]:
    """Write one Pick List line into the next open cell of its section, then sync."""
    from services.sheets import write_sheet

    section_name = _bounded(values.get("section", ""), 120, "Category")
    clean = {
        "sku": _bounded(values.get("sku", ""), 300, "SKU"),
        "rack": _bounded(values.get("rack", ""), 120, "Rack"),
        "channel": _bounded(values.get("channel", ""), 120, "Channel"),
        "order_number": _bounded(values.get("order_number", ""), 120, "Order #"),
        "notes": _bounded(values.get("notes", ""), 2000, "Notes"),
    }
    if not section_name:
        raise DispatchImportError("Choose a Pick List category")
    if not all(clean[key] for key in ("sku", "channel", "order_number")):
        raise DispatchImportError("SKU, Channel, and Order # are required")

    picklist = _read_operational_sheet(spreadsheet_id, "'Pick List'!A1:ZZ")
    section = next((item for item in _picklist_sections(picklist)
                    if item["label"].casefold() == section_name.casefold()), None)
    if not section:
        raise DispatchImportError("That Pick List category is not on the Google Sheet. Sync and retry.")

    identity = (clean["order_number"].lstrip("#").casefold(), clean["sku"].casefold())
    template_row = None
    target_row = None
    for row_number, row in enumerate(picklist[2:], start=3):
        slot = {
            key: _clean(row[section[key]] if section[key] is not None and section[key] < len(row) else "")
            for key in ("sku", "rack", "channel", "order_number", "notes")
        }
        if (slot["order_number"].lstrip("#").casefold(), slot["sku"].casefold()) == identity and slot["sku"]:
            raise DispatchImportError("This Order # and SKU already exist in that Pick List category")
        if slot["sku"] or slot["order_number"]:
            template_row = row_number
        elif target_row is None and not any(slot.values()):
            target_row = row_number
    appended = target_row is None
    if appended:
        target_row = len(picklist) + 1

    indexes = [section[key] for key in ("sku", "rack", "channel", "order_number", "notes")
               if section[key] is not None]
    start, end = min(indexes), max(indexes)
    existing = picklist[target_row - 1] if target_row <= len(picklist) else []
    current = existing[start:end + 1]
    row_values = [_clean(current[offset]) if offset < len(current) else "" for offset in range(end - start + 1)]
    written = {"sku": clean["sku"], "channel": clean["channel"], "order_number": clean["order_number"]}
    if section["rack"] is not None:
        written["rack"] = clean["rack"]
    if section["notes"] is not None:
        written["notes"] = clean["notes"]
    for key, value in written.items():
        row_values[section[key] - start] = value
    target_range = f"'Pick List'!{_column_letter(start)}{target_row}:{_column_letter(end)}{target_row}"
    try:
        write_sheet(spreadsheet_id, target_range, [row_values], value_input_option="RAW")
    except DispatchImportError:
        raise
    except Exception as exc:
        raise DispatchImportError(f"Google Sheet Pick List update failed: {exc}") from exc
    if appended and template_row:
        try:
            _copy_sheet_row_style(
                spreadsheet_id, "Pick List", template_row, target_row, max(len(row) for row in picklist),
            )
        except Exception as exc:
            _LOG.warning("Could not copy Pick List row style: %s", exc)

    sync_operational_sheet(actor, spreadsheet_id)
    return get_board()


_ORDER_HEADERS = {_header(alias) for alias in HEADER_ALIASES["order_number"]}
_RISKEY_FIELDS = (
    ("date_flagged", {"date flagged"}),
    ("order_number", _ORDER_HEADERS),
    ("customer", {"customer"}),
    ("risk_level", {"risk level"}),
    ("reason", {"why it was flagged"}),
    ("warning_signs", {"warning signs"}),
    ("review_action", {"what we should review"}),
    ("order_value", {"order value"}),
    ("review_status", {"review status"}),
    ("reviewer_notes", {"reviewer notes"}),
)
_RF_HOLD_FIELDS = (
    ("date_flagged", {"date"}),
    ("order_number", _ORDER_HEADERS),
    ("reviewer_notes", {"rf"}),
    ("review_status", {"final status"}),
)
_RF_HOLD_HEADER_ROW = 17


def add_risk_sheet_row(values: dict[str, Any], spreadsheet_id: str, actor: str) -> dict[str, Any]:
    """Append one RISKEY or RF Hold Orders row and sync it back onto the board."""
    from services.sheets import write_sheet

    source = _clean(values.get("source", ""))
    if source not in {"riskey", "rf_hold"}:
        raise DispatchImportError("Choose RISKEY or RF Hold Orders")
    order_number = _bounded(values.get("order_number", ""), 120, "Order #")
    if not order_number or order_number.lstrip("#") == "":
        raise DispatchImportError("Order # is required")
    clean = {
        "order_number": order_number,
        "date_flagged": _bounded(values.get("date_flagged", ""), 80, "Date")
        or datetime.now(timezone.utc).date().isoformat(),
        "customer": _bounded(values.get("customer", ""), 300, "Customer"),
        "risk_level": _bounded(values.get("risk_level", ""), 120, "Risk level"),
        "reason": _bounded(values.get("reason", ""), 2000, "Why it was flagged"),
        "warning_signs": _bounded(values.get("warning_signs", ""), 2000, "Warning signs"),
        "review_action": _bounded(values.get("review_action", ""), 2000, "What we should review"),
        "order_value": _bounded(values.get("order_value", ""), 120, "Order value"),
        "review_status": _bounded(values.get("review_status", ""), 120, "Review status"),
        "reviewer_notes": _bounded(values.get("reviewer_notes", ""), 2000, "Reviewer notes"),
    }
    option_key = "risk_review_status_options" if source == "riskey" else "rf_review_status_options"
    with get_db() as db:
        saved_options = db.execute(
            "SELECT value FROM dispatch_settings WHERE key=?", (option_key,),
        ).fetchone()
    options = json.loads(saved_options[0]) if saved_options else []
    if clean["review_status"] and options and clean["review_status"] not in options:
        raise DispatchImportError("Choose a current Review status option from the Google Sheet.")

    if source == "riskey":
        tab, read_range, header_row, fields = "RISKEY", "'RISKEY'!A1:K", 1, _RISKEY_FIELDS
    else:
        tab, read_range, header_row = "RF Hold Orders", "'RF Hold Orders'!A17:L", _RF_HOLD_HEADER_ROW
        fields = _RF_HOLD_FIELDS
    try:
        sheet_rows = _read_operational_sheet(spreadsheet_id, read_range)
    except Exception as exc:
        raise DispatchImportError(f"Could not read {tab}: {exc}") from exc
    if not sheet_rows:
        raise DispatchImportError(f"{tab} must contain a header row")
    labels = [_clean(value) for value in sheet_rows[0]]
    order_index = _header_index(labels, _ORDER_HEADERS)
    if order_index is None:
        raise DispatchImportError(f"{tab} is missing an Order # column")
    expected = clean["order_number"].lstrip("#").casefold()
    template_row = None
    target_row = None
    for offset, row in enumerate(sheet_rows[1:], start=1):
        current = _clean(row[order_index] if order_index < len(row) else "")
        if current.lstrip("#").casefold() == expected:
            raise DispatchImportError(f"This Order # already exists in {tab}")
        if current:
            template_row = header_row + offset
        elif target_row is None and not any(_clean(cell) for cell in row):
            target_row = header_row + offset
    appended = target_row is None
    if appended:
        target_row = header_row + len(sheet_rows)
    existing = sheet_rows[target_row - header_row] if target_row - header_row < len(sheet_rows) else []
    width, row_values = _mapped_sheet_row(existing, labels, fields, clean, {"order_number"})
    target_range = f"'{tab}'!A{target_row}:{_column_letter(width - 1)}{target_row}"
    try:
        write_sheet(spreadsheet_id, target_range, [row_values], value_input_option="RAW")
    except DispatchImportError:
        raise
    except Exception as exc:
        raise DispatchImportError(f"Google Sheet {tab} update failed: {exc}") from exc
    if appended and template_row:
        try:
            _copy_sheet_row_style(spreadsheet_id, tab, template_row, target_row, max(len(row) for row in sheet_rows))
        except Exception as exc:
            _LOG.warning("Could not copy %s row style: %s", tab, exc)

    sync_operational_sheet(actor, spreadsheet_id)
    return get_risk_cases()


def _blank_row(width: int) -> list[str]:
    return [""] * max(int(width), 1)


def delete_picklist_sheet_rows(line_ids: list[str], spreadsheet_id: str, actor: str) -> dict[str, Any]:
    """Clear selected Pick List section slots, then sync them off the board."""
    from services.sheets import batch_write_cells, write_sheet

    selected_ids = list(dict.fromkeys(_clean(line_id) for line_id in line_ids if _clean(line_id)))
    if not selected_ids:
        raise DispatchImportError("Select at least one Pick List row to remove")

    ensure_schema()
    with get_db() as db:
        records = [dict(row) for row in db.execute(
            f"SELECT id,queue,order_number,sku,source_row_json FROM dispatch_order_lines "
            f"WHERE id IN ({','.join('?' for _ in selected_ids)})",
            selected_ids,
        )]
    by_id = {row["id"]: row for row in records}
    if any(line_id not in by_id for line_id in selected_ids):
        raise DispatchImportError("A selected row is missing or stale. Sync the Google Sheet and retry.")

    try:
        picklist = _read_operational_sheet(spreadsheet_id, "'Pick List'!A1:ZZ")
        sections = _picklist_sections(picklist)
    except DispatchImportError:
        raise
    except Exception as exc:
        raise DispatchImportError(f"Could not read Pick List: {exc}") from exc

    updates: list[dict[str, Any]] = []
    for line_id in selected_ids:
        current = by_id[line_id]
        if current["queue"] != "picklist":
            raise DispatchImportError("Only Pick List rows can be removed from Daily orders")
        try:
            source = json.loads(current.get("source_row_json") or "{}")
        except (TypeError, json.JSONDecodeError):
            source = {}
        if _clean(source.get("tab")) != "Pick List":
            raise DispatchImportError("This Pick List row is missing or stale. Sync the Google Sheet and retry.")
        row_number = int(source.get("row") or 0)
        if row_number < 3:
            raise DispatchImportError("This Pick List row is missing or stale. Sync the Google Sheet and retry.")
        section = next((item for item in sections if item["key"] == source.get("block")), None)
        if not section:
            raise DispatchImportError("That Pick List category is not on the Google Sheet. Sync and retry.")
        if row_number > len(picklist):
            raise DispatchImportError("This sheet row moved or was removed. Sync the Google Sheet and retry.")
        sheet_row = picklist[row_number - 1]
        cell = lambda index: _clean(sheet_row[index] if index < len(sheet_row) else "")
        same_order = cell(section["order_number"]).lstrip("#").casefold() == _clean(current["order_number"]).lstrip("#").casefold()
        same_sku = cell(section["sku"]).casefold() == _clean(current["sku"]).casefold()
        if not same_order or not same_sku:
            raise DispatchImportError("This sheet row changed. Sync the Google Sheet and retry.")
        indexes = [section[key] for key in ("sku", "rack", "channel", "order_number", "notes")
                   if section[key] is not None]
        start, end = min(indexes), max(indexes)
        updates.append({
            "range": f"'Pick List'!{_column_letter(start)}{row_number}:{_column_letter(end)}{row_number}",
            "majorDimension": "ROWS",
            "values": [_blank_row(end - start + 1)],
        })

    try:
        if len(updates) == 1:
            write_sheet(spreadsheet_id, updates[0]["range"], updates[0]["values"], value_input_option="RAW")
        else:
            batch_write_cells(spreadsheet_id, updates, value_input_option="RAW")
    except DispatchImportError:
        raise
    except Exception as exc:
        raise DispatchImportError(f"Google Sheet Pick List update failed: {exc}") from exc

    sync_operational_sheet(actor, spreadsheet_id)
    return get_board()


def delete_risk_sheet_row(order_number: str, spreadsheet_id: str, actor: str) -> dict[str, Any]:
    """Clear this order from RISKEY and RF Hold Orders, then sync it off the board."""
    from services.sheets import write_sheet

    ensure_schema()
    order_number = _clean(order_number)
    if not order_number:
        raise DispatchImportError("Order # is required")
    with get_db() as db:
        row = db.execute(
            "SELECT sheet_row_number,sources_json FROM dispatch_risk_cases WHERE order_number=?",
            (order_number,),
        ).fetchone()
    if not row:
        raise DispatchImportError("This risk row is missing or stale. Sync the Google Sheet and retry.")
    try:
        sources = json.loads(row["sources_json"] or "[]")
    except (TypeError, json.JSONDecodeError):
        sources = []
    writes: list[tuple[str, list[str]]] = []
    expected = order_number.lstrip("#").casefold()

    if "RISKEY" in sources:
        sheet_row = int(row["sheet_row_number"] or 0)
        if sheet_row < 2:
            raise DispatchImportError("This RISKEY row is missing or stale. Sync the Google Sheet and retry.")
        try:
            values = _read_operational_sheet(spreadsheet_id, "'RISKEY'!A1:K")
        except Exception as exc:
            raise DispatchImportError(f"Could not validate the RISKEY row: {exc}") from exc
        if not values:
            raise DispatchImportError("RISKEY must contain a header row")
        labels = [_clean(value) for value in values[0]]
        order_index = _header_index(labels, _ORDER_HEADERS)
        if order_index is None:
            raise DispatchImportError("RISKEY is missing an Order # column")
        if sheet_row > len(values):
            raise DispatchImportError("This RISKEY row moved or was removed. Sync the Google Sheet and retry.")
        current = values[sheet_row - 1]
        current_order = _clean(current[order_index] if order_index < len(current) else "").lstrip("#").casefold()
        if current_order != expected:
            raise DispatchImportError("This RISKEY row changed. Sync the Google Sheet and retry.")
        width = max(len(labels), len(current), 1)
        writes.append((f"'RISKEY'!A{sheet_row}:{_column_letter(width - 1)}{sheet_row}", _blank_row(width)))

    if "RF Hold Orders" in sources:
        sheet_row = _rf_hold_sheet_row(spreadsheet_id, order_number)
        try:
            values = _read_operational_sheet(spreadsheet_id, "'RF Hold Orders'!A17:L")
        except Exception as exc:
            raise DispatchImportError(f"Could not validate the RF Hold Orders row: {exc}") from exc
        offset = sheet_row - _RF_HOLD_HEADER_ROW
        current = values[offset] if 0 <= offset < len(values) else []
        width = max(len(values[0]) if values else 0, len(current), 1)
        writes.append((
            f"'RF Hold Orders'!A{sheet_row}:{_column_letter(width - 1)}{sheet_row}",
            _blank_row(width),
        ))

    if not writes:
        raise DispatchImportError("This risk row has no Google Sheet source.")

    try:
        for target_range, blanks in writes:
            write_sheet(spreadsheet_id, target_range, [blanks], value_input_option="RAW")
    except DispatchImportError:
        raise
    except Exception as exc:
        raise DispatchImportError(f"Google Sheet risk row update failed: {exc}") from exc

    sync_operational_sheet(actor, spreadsheet_id)
    return get_risk_cases()


def dispatch_page_sheet_id(page_id: str) -> str:
    """Return the validated workbook id connected to a Dispatch custom page."""
    with get_db() as db:
        page = db.execute(
            "SELECT template_type,data_source_id,source_type,sheet_url FROM custom_pages WHERE id=?",
            (_clean(page_id),),
        ).fetchone()
    if not page or (page["data_source_id"] or page["template_type"]) != "dispatch":
        raise DispatchImportError("Dispatch Board page not found")
    if page["source_type"] != "sheet" or not _clean(page["sheet_url"]):
        raise DispatchImportError("Add a Google Sheet to this Dispatch Board first")
    parsed = urlparse(_clean(page["sheet_url"]))
    match = re.fullmatch(r"/spreadsheets/d/([A-Za-z0-9_-]{10,128})(?:/(?:edit|view|preview))?/?", parsed.path)
    if parsed.scheme != "https" or parsed.netloc.lower() != "docs.google.com" or not match:
        raise DispatchImportError("Enter a valid HTTPS Google Sheets workbook URL")
    return match.group(1)


def fetch_operational_sheet(spreadsheet_id: str = "") -> dict[str, Any]:
    """Read the Orders workbook (Pickups, Pick List, RISKEY, RF Hold Orders, Closeouts) and return it parsed.
    Read-only: nothing is written to the sheet or to the database. The Vendors credential columns are never read."""
    sheet_id = _clean(spreadsheet_id or settings.DISPATCH_BOARD_SHEET_ID)
    if not sheet_id:
        raise DispatchImportError("DISPATCH_BOARD_SHEET_ID is not configured")
    try:
        pickup_values = _read_operational_sheet(sheet_id, "'Pickups'!A1:L")
        picklist_values = _read_operational_sheet(sheet_id, "'Pick List'!A1:ZZ")
        risky_values = _read_operational_sheet(sheet_id, "'RISKEY'!A1:K")
        rf_values = _read_operational_sheet(sheet_id, "'RF Hold Orders'!A17:L")
    except Exception as exc:
        raise DispatchImportError(f"Google Sheet sync failed: {exc}") from exc
    try:
        closeout_values = _read_operational_sheet(sheet_id, "'Closeouts'!A1:E")
    except Exception:
        closeout_values = []

    pickup_values, _closeout_writes = _apply_closeout_matches(pickup_values, closeout_values)  # in memory only
    pickup_labels = _pickup_labels(pickup_values)
    order_lines = _operational_order_lines(pickup_values, picklist_values)
    _enrich_shopify_order_lines(order_lines)
    review_status_options = _risk_review_status_options(sheet_id)
    rf_review_status_options = _risk_review_status_options(sheet_id, "'RF Hold Orders'!J18:J501")

    cases: dict[str, dict[str, Any]] = {}
    for row, riskey_fields in _sheet_rows_with_fields(risky_values):
        order = row.get("order", "")
        if not order:
            continue
        cases[order.casefold()] = {
            "order_number": order, "date_flagged": row.get("date flagged", ""),
            "customer": row.get("customer", ""), "risk_level": row.get("risk level", ""),
            "reason": row.get("why it was flagged", ""), "warning_signs": row.get("warning signs", ""),
            "review_action": row.get("what we should review", ""),
            "order_value": _sheet_number(row.get("order value", "")),
            "review_status": row.get("review status", ""), "reviewer_notes": row.get("reviewer notes", ""),
            "resolution_date": row.get("resolution date", ""), "rf_status": "", "follow_up": "",
            "sheet_row_number": int(row.get("_sheet_row_number", "0") or 0),
            "sources": ["RISKEY"], "riskey_fields": riskey_fields, "rf_hold_fields": [],
        }
    for row, rf_hold_fields in _sheet_rows_with_fields(rf_values):
        order = row.get("order", "")
        if not order:
            continue
        key = order.casefold()
        case = cases.get(key)
        if not case:
            case = {
                "order_number": order, "date_flagged": row.get("date", ""),
                "customer": "", "risk_level": "", "reason": "", "warning_signs": "",
                "review_action": "", "order_value": 0, "review_status": "", "reviewer_notes": "",
                "resolution_date": "", "rf_status": "", "follow_up": "", "sheet_row_number": 0,
                "sources": [], "riskey_fields": [], "rf_hold_fields": [],
            }
            cases[key] = case
        case["sources"].append("RF Hold Orders")
        case["rf_status"] = row.get("final status", "") or row.get("status", "")
        reviewer = row.get("rf", "")
        if not case["reviewer_notes"] and reviewer:
            case["reviewer_notes"] = reviewer
            for field in case["riskey_fields"]:
                if field["key"] == "column_j" and not field["value"]:
                    field["value"] = reviewer
        case["follow_up"] = " | ".join(filter(None, [row.get("initial email", ""), row.get("initial call", ""),
                                                       row.get("2nd follow up", ""), row.get("3rd follow up", "")]))
        case["rf_hold_fields"] = rf_hold_fields

    closeouts: dict[tuple[str, str], tuple[str, str, str, float, float]] = {}
    for row in _sheet_rows(closeout_values):
        sku = row.get("sku", "")
        if sku:
            color = row.get("color", "")
            closeouts[(sku.casefold(), color.casefold())] = (
                sku, row.get("style number", ""), color, _sheet_number(row.get("retail price", "")),
                _sheet_number(row.get("closeout price do not touch", "")),
            )
    return {"order_lines": order_lines, "cases": list(cases.values()), "closeouts": list(closeouts.values()),
            "pickup_labels": pickup_labels, "sheet_id": sheet_id}


def sync_operational_sheet(actor: str, spreadsheet_id: str = "") -> dict[str, int]:
    """Import safe operational fields; the Vendors credential columns are never read."""
    sheet_id = _clean(spreadsheet_id or settings.DISPATCH_BOARD_SHEET_ID)
    if not sheet_id:
        raise DispatchImportError("DISPATCH_BOARD_SHEET_ID is not configured")
    try:
        pickup_values = _read_operational_sheet(sheet_id, "'Pickups'!A1:L")
        picklist_values = _read_operational_sheet(sheet_id, "'Pick List'!A1:ZZ")
        risky_values = _read_operational_sheet(sheet_id, "'RISKEY'!A1:K")
        rf_values = _read_operational_sheet(sheet_id, "'RF Hold Orders'!A17:L")
    except Exception as exc:
        raise DispatchImportError(f"Google Sheet sync failed: {exc}") from exc
    try:
        closeout_values = _read_operational_sheet(sheet_id, "'Closeouts'!A1:E")
    except Exception:
        closeout_values = []

    pickup_values, closeout_writes = _apply_closeout_matches(pickup_values, closeout_values)
    if closeout_writes:
        try:
            from services.sheets import batch_write_cells
            batch_write_cells(sheet_id, closeout_writes, value_input_option="RAW")
        except Exception as exc:
            raise DispatchImportError(f"Google Sheet closeout update failed: {exc}") from exc

    ensure_schema()
    pickup_labels = _pickup_labels(pickup_values)
    order_lines = _operational_order_lines(pickup_values, picklist_values)
    _enrich_shopify_order_lines(order_lines)
    review_status_options = _risk_review_status_options(sheet_id)
    rf_review_status_options = _risk_review_status_options(sheet_id, "'RF Hold Orders'!J18:J501")

    cases: dict[str, dict[str, Any]] = {}
    for row, riskey_fields in _sheet_rows_with_fields(risky_values):
        order = row.get("order", "")
        if not order:
            continue
        cases[order.casefold()] = {
            "order_number": order, "date_flagged": row.get("date flagged", ""),
            "customer": row.get("customer", ""), "risk_level": row.get("risk level", ""),
            "reason": row.get("why it was flagged", ""), "warning_signs": row.get("warning signs", ""),
            "review_action": row.get("what we should review", ""),
            "order_value": _sheet_number(row.get("order value", "")),
            "review_status": row.get("review status", ""), "reviewer_notes": row.get("reviewer notes", ""),
            "resolution_date": row.get("resolution date", ""), "rf_status": "", "follow_up": "",
            "sheet_row_number": int(row.get("_sheet_row_number", "0") or 0),
            "sources": ["RISKEY"], "riskey_fields": riskey_fields, "rf_hold_fields": [],
        }
    for row, rf_hold_fields in _sheet_rows_with_fields(rf_values):
        order = row.get("order", "")
        if not order:
            continue
        key = order.casefold()
        case = cases.get(key)
        if not case:
            case = {
                "order_number": order, "date_flagged": row.get("date", ""),
                "customer": "", "risk_level": "", "reason": "", "warning_signs": "",
                "review_action": "", "order_value": 0, "review_status": "", "reviewer_notes": "",
                "resolution_date": "", "rf_status": "", "follow_up": "", "sheet_row_number": 0,
                "sources": [], "riskey_fields": [], "rf_hold_fields": [],
            }
            cases[key] = case
        case["sources"].append("RF Hold Orders")
        case["rf_status"] = row.get("final status", "") or row.get("status", "")
        reviewer = row.get("rf", "")
        if not case["reviewer_notes"] and reviewer:
            case["reviewer_notes"] = reviewer
            for field in case["riskey_fields"]:
                if field["key"] == "column_j" and not field["value"]:
                    field["value"] = reviewer
        case["follow_up"] = " | ".join(filter(None, [row.get("initial email", ""), row.get("initial call", ""),
                                                       row.get("2nd follow up", ""), row.get("3rd follow up", "")]))
        case["rf_hold_fields"] = rf_hold_fields

    closeouts: dict[tuple[str, str], tuple[str, str, str, float, float]] = {}
    for row in _sheet_rows(closeout_values):
        sku = row.get("sku", "")
        if sku:
            color = row.get("color", "")
            closeouts[(sku.casefold(), color.casefold())] = (
                sku, row.get("style number", ""), color, _sheet_number(row.get("retail price", "")),
                _sheet_number(row.get("closeout price do not touch", "")),
            )
    now = _now()
    with get_db(write=True) as db:
        # The connected Google Sheet is the Dispatch Board's single source of truth.
        # Replace every older CSV/ShipStation/sheet import so stale rows cannot mask it.
        db.execute("DELETE FROM dispatch_order_lines")
        db.execute("DELETE FROM dispatch_import_batches")
        batch_id = "ds_" + uuid4().hex
        content_hash = hashlib.sha256(json.dumps([pickup_values, picklist_values], default=str).encode()).hexdigest()
        db.execute(
            "INSERT INTO dispatch_import_batches VALUES(?,?,?,?,?,?,?,?,?)",
            (batch_id, "sheet_" + content_hash, "Google Sheet: Pickups + Pick List", "committed",
             len(order_lines), len(order_lines), 0, actor, now),
        )
        db.executemany(
            """INSERT INTO dispatch_order_lines
               (id,source_key,import_id,order_number,item_id,order_date,store,customer_name,
                customer_email,item_name,sku,quantity,price_cents,vendor,queue,flags_json,
                work_status,confirmation_number,notes,source_row_json,created_at,updated_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            [(line["id"], line["source_key"], batch_id, line["order_number"], line["item_id"],
              line["order_date"], line["store"], line["customer_name"], line["customer_email"],
              line["item_name"], line["sku"], line["quantity"], line["price_cents"], line["vendor"],
              line["queue"], json.dumps(line["flags"]), line["work_status"], line["confirmation_number"],
              line["notes"], json.dumps(line["source_row"]), now, now) for line in order_lines],
        )
        db.execute("DELETE FROM dispatch_risk_cases")
        db.executemany(
            """INSERT INTO dispatch_risk_cases
               (order_number,date_flagged,customer,risk_level,reason,warning_signs,review_action,
                order_value,review_status,reviewer_notes,resolution_date,rf_status,follow_up,
                sheet_row_number,sources_json,riskey_fields_json,rf_hold_fields_json,updated_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            [(case["order_number"], case["date_flagged"], case["customer"], case["risk_level"],
              case["reason"], case["warning_signs"], case["review_action"], case["order_value"],
              case["review_status"], case["reviewer_notes"], case["resolution_date"], case["rf_status"],
              case["follow_up"], case["sheet_row_number"], json.dumps(sorted(set(case["sources"]))),
              json.dumps(case["riskey_fields"]), json.dumps(case["rf_hold_fields"]), now)
             for case in cases.values()],
        )
        db.execute("DELETE FROM dispatch_closeouts")
        db.executemany("INSERT OR REPLACE INTO dispatch_closeouts VALUES(?,?,?,?,?,?)",
                       [(*row, now) for row in closeouts.values()])
        db.execute(
            """INSERT INTO dispatch_settings(key,value,updated_at,updated_by) VALUES('sheet_last_synced',?,?,?)
               ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at,
               updated_by=excluded.updated_by""", (now, now, actor),
        )
        db.execute(
            """INSERT INTO dispatch_settings(key,value,updated_at,updated_by)
               VALUES('pickup_labels',?,?,?)
               ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at,
               updated_by=excluded.updated_by""",
            (json.dumps(pickup_labels), now, actor),
        )
        db.execute(
            """INSERT INTO dispatch_settings(key,value,updated_at,updated_by)
               VALUES('risk_review_status_options',?,?,?)
               ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at,
               updated_by=excluded.updated_by""",
            (json.dumps(review_status_options), now, actor),
        )
        db.execute(
            """INSERT INTO dispatch_settings(key,value,updated_at,updated_by)
               VALUES('rf_review_status_options',?,?,?)
               ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at,
               updated_by=excluded.updated_by""",
            (json.dumps(rf_review_status_options), now, actor),
        )
    return {
        "pickup_lines": sum(line["queue"] == "pickup" for line in order_lines),
        "picklist_lines": sum(line["queue"] == "picklist" for line in order_lines),
        "risk_cases": len(cases), "closeouts": len(closeouts),
    }


def get_risk_cases() -> dict[str, Any]:
    ensure_schema()
    with get_db() as db:
        rows = [dict(row) for row in db.execute(
            "SELECT * FROM dispatch_risk_cases ORDER BY date_flagged DESC, order_number DESC"
        )]
        for row in rows:
            row["sources"] = json.loads(row.pop("sources_json") or "[]")
            row["riskey_fields"] = json.loads(row.pop("riskey_fields_json") or "[]")
            row["rf_hold_fields"] = json.loads(row.pop("rf_hold_fields_json") or "[]")
        synced = db.execute("SELECT value FROM dispatch_settings WHERE key='sheet_last_synced'").fetchone()
        options = db.execute("SELECT value FROM dispatch_settings WHERE key='risk_review_status_options'").fetchone()
        rf_options = db.execute("SELECT value FROM dispatch_settings WHERE key='rf_review_status_options'").fetchone()
    return {
        "cases": rows,
        "last_synced": synced[0] if synced else "",
        "review_status_options": json.loads(options[0]) if options else [],
        "rf_review_status_options": json.loads(rf_options[0]) if rf_options else [],
    }


def _rf_hold_sheet_row(spreadsheet_id: str, order_number: str) -> int:
    """Return one verified absolute RF Hold Orders row for an order."""
    try:
        values = _read_operational_sheet(spreadsheet_id, "'RF Hold Orders'!A17:L")
    except Exception as exc:
        raise DispatchImportError(f"Could not validate the RF Hold Orders row: {exc}") from exc
    expected = order_number.lstrip("#").casefold()
    matches = [
        sheet_row for sheet_row, row in enumerate(values[1:], start=18)
        if _clean(row[1] if len(row) > 1 else "").lstrip("#").casefold() == expected
    ]
    if len(matches) != 1:
        detail = "missing" if not matches else "duplicated"
        raise DispatchImportError(
            f"This RF Hold Orders row is {detail} or stale. Sync the Google Sheet and retry."
        )
    return matches[0]


def update_risk_review_status(order_number: str, status: str, spreadsheet_id: str, actor: str) -> dict[str, Any]:
    """Write Review status to its exact RISKEY or RF Hold Orders row."""
    from services.sheets import write_sheet

    ensure_schema()
    order_number, status = _clean(order_number), _clean(status)
    with get_db() as db:
        row = db.execute(
            """SELECT sheet_row_number,sources_json,riskey_fields_json,rf_hold_fields_json
               FROM dispatch_risk_cases WHERE order_number=?""",
            (order_number,),
        ).fetchone()
    if not row:
        raise DispatchImportError("This risk row is missing or stale. Sync the Google Sheet and retry.")
    sources = json.loads(row["sources_json"] or "[]")
    riskey = "RISKEY" in sources
    if riskey and int(row["sheet_row_number"] or 0) < 2:
        raise DispatchImportError("This RISKEY row is missing or stale. Sync the Google Sheet and retry.")
    if not riskey and "RF Hold Orders" not in sources:
        raise DispatchImportError("This risk row has no editable Google Sheet source.")
    option_key = "risk_review_status_options" if riskey else "rf_review_status_options"
    with get_db() as db:
        saved_options = db.execute(
            "SELECT value FROM dispatch_settings WHERE key=?", (option_key,),
        ).fetchone()
    options = json.loads(saved_options[0]) if saved_options else []
    if options and status not in options:
        raise DispatchImportError("Choose a current Review status option from the Google Sheet.")
    sheet_row = int(row["sheet_row_number"]) if riskey else _rf_hold_sheet_row(spreadsheet_id, order_number)
    tab, column = ("RISKEY", "I") if riskey else ("RF Hold Orders", "J")
    fields_key, field_key = ("riskey_fields_json", "column_i") if riskey else ("rf_hold_fields_json", "column_j")
    write_sheet(spreadsheet_id, f"'{tab}'!{column}{sheet_row}", [[status]], value_input_option="RAW")
    fields = json.loads(row[fields_key] or "[]")
    for field in fields:
        if field.get("key") == field_key:
            field["value"] = status
            break
    now = _now()
    with get_db(write=True) as db:
        if riskey:
            db.execute(
                """UPDATE dispatch_risk_cases
                   SET review_status=?,riskey_fields_json=?,updated_at=? WHERE order_number=?""",
                (status, json.dumps(fields), now, order_number),
            )
        else:
            db.execute(
                """UPDATE dispatch_risk_cases
                   SET rf_status=?,rf_hold_fields_json=?,updated_at=? WHERE order_number=?""",
                (status, json.dumps(fields), now, order_number),
            )
    return {"order_number": order_number, "source": tab,
            "review_status": status if riskey else "", "rf_status": status if not riskey else "",
            "updated_at": now, "updated_by": actor}


def update_risk_reviewer_notes(order_number: str, value: str, spreadsheet_id: str, actor: str) -> dict[str, Any]:
    """Write Reviewer Notes to its exact RISKEY or RF Hold Orders row."""
    from services.sheets import write_sheet

    ensure_schema()
    order_number, value = _clean(order_number), _clean(value)
    if len(value) > 2000:
        raise DispatchImportError("Reviewer Notes is too long")
    with get_db() as db:
        row = db.execute(
            """SELECT sheet_row_number,sources_json,riskey_fields_json,rf_hold_fields_json
               FROM dispatch_risk_cases WHERE order_number=?""",
            (order_number,),
        ).fetchone()
    if not row:
        raise DispatchImportError("This risk row is missing or stale. Sync the Google Sheet and retry.")
    sources = json.loads(row["sources_json"] or "[]")
    riskey = "RISKEY" in sources
    if riskey and int(row["sheet_row_number"] or 0) < 2:
        raise DispatchImportError("This RISKEY row is missing or stale. Sync the Google Sheet and retry.")
    if not riskey and "RF Hold Orders" not in sources:
        raise DispatchImportError("This risk row has no editable Google Sheet source.")

    sheet_row = int(row["sheet_row_number"]) if riskey else _rf_hold_sheet_row(spreadsheet_id, order_number)
    fields_key, field_key = ("riskey_fields_json", "column_j") if riskey else ("rf_hold_fields_json", "column_c")
    fields = json.loads(row[fields_key] or "[]")
    note_field = next((field for field in fields if field.get("key") == field_key), None)
    if not note_field:
        raise DispatchImportError("Reviewer Notes is missing from this row. Sync the Google Sheet and retry.")
    if riskey:
        try:
            values = _read_operational_sheet(spreadsheet_id, "'RISKEY'!A1:K")
        except Exception as exc:
            raise DispatchImportError(f"Could not validate the RISKEY row: {exc}") from exc
        if sheet_row > len(values):
            raise DispatchImportError("This RISKEY row moved or was removed. Sync the Google Sheet and retry.")
        current = values[sheet_row - 1]
        current_order = _clean(current[1] if len(current) > 1 else "").lstrip("#").casefold()
        if current_order != order_number.lstrip("#").casefold():
            raise DispatchImportError("This RISKEY row changed. Sync the Google Sheet and retry.")

    try:
        tab, column = ("RISKEY", "J") if riskey else ("RF Hold Orders", "C")
        write_sheet(spreadsheet_id, f"'{tab}'!{column}{sheet_row}", [[value]], value_input_option="RAW")
    except Exception as exc:
        raise DispatchImportError(f"Google Sheet update failed: {exc}") from exc

    note_field["value"] = value
    now = _now()
    with get_db(write=True) as db:
        db.execute(
            f"""UPDATE dispatch_risk_cases
                SET reviewer_notes=?,{fields_key}=?,updated_at=? WHERE order_number=?""",
            (value, json.dumps(fields), now, order_number),
        )
    return {"order_number": order_number, "source": tab, "reviewer_notes": value,
            "updated_at": now, "updated_by": actor}


def _valid_email(value: str) -> str:
    value = _clean(value)
    parsed = parseaddr(value)[1]
    if parsed != value or "\n" in value or "\r" in value or not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", value):
        raise DispatchImportError("A valid notification email is required")
    return value


def _valid_email_list(values: list[str], *, required: bool = False) -> list[str]:
    emails: list[str] = []
    seen: set[str] = set()
    for value in values:
        email = _valid_email(value)
        key = email.casefold()
        if key not in seen:
            seen.add(key)
            emails.append(email)
    if required and not emails:
        raise DispatchImportError("At least one To email is required")
    return emails


def get_notification_settings() -> dict[str, str]:
    ensure_schema()
    keys = ("pickup_responsible_email", "picklist_responsible_email")
    with get_db() as db:
        saved = {row["key"]: _clean(row["value"]) for row in db.execute(
            "SELECT key,value FROM dispatch_settings WHERE key IN (?,?)", keys
        )}
    return {
        "pickup_responsible_email": saved.get(keys[0], ""),
        "picklist_responsible_email": saved.get(keys[1], ""),
    }


def _recipient_setting(value: str) -> str:
    return ", ".join(_valid_email_list(re.split(r"[;,]", value), required=True))


def save_notification_settings(pickup_email: str, picklist_email: str, actor: str) -> dict[str, str]:
    ensure_schema()
    values = {
        "pickup_responsible_email": _recipient_setting(pickup_email),
        "picklist_responsible_email": _recipient_setting(picklist_email),
    }
    now = _now()
    with get_db(write=True) as db:
        db.executemany(
            """INSERT INTO dispatch_settings(key,value,updated_at,updated_by) VALUES(?,?,?,?)
               ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at,
               updated_by=excluded.updated_by""",
            [(key, value, now, actor) for key, value in values.items()],
        )
    return values


def _notification_columns(rows: list[dict[str, Any]], queue: str) -> list[dict[str, str]]:
    """Return the columns in the same order as the corresponding board table."""
    hidden_labels = {
        "notes / oos / other",
        "closeout price (match)",
        "closeout price (do not touch)",
    }
    labels: dict[str, str] = {}
    for row in rows:
        for field in row.get("sheet_fields", []):
            key, label = _clean(field.get("key")), _clean(field.get("label"))
            if key and key not in labels:
                labels[key] = label or key
            elif key and label and labels.get(key) == key:
                labels[key] = label
    columns = [
        {"key": key, "label": label}
        for key, label in labels.items()
        if label.strip().casefold() not in hidden_labels
    ]
    if queue == "pickup":
        hidden = {"column_j", "column_l"}
        columns = [column for column in columns if column["key"] not in hidden]
        leading = ("column_a", "column_f")
        columns = ([column for key in leading for column in columns if column["key"] == key]
                   + [column for column in columns if column["key"] not in leading])

    store_and_vendor = [
        column for key in ("shopify_store", "shopify_vendor")
        for column in columns if column["key"] == key
    ]
    columns = [
        column for column in columns
        if column["key"] not in {"shopify_store", "shopify_vendor"}
    ]
    order_index = next((
        index for index, column in enumerate(columns)
        if column["key"] in {"column_c", "order_number"}
        or re.fullmatch(r"order\s*(?:#|number|no)?", column["label"].strip(), re.IGNORECASE)
    ), len(columns) - 1)
    columns[order_index + 1:order_index + 1] = store_and_vendor
    return columns


def _notification_values(row: dict[str, Any], columns: list[dict[str, str]]) -> dict[str, str]:
    source_values = {
        _clean(field.get("key")): _clean(field.get("value"))
        for field in row.get("sheet_fields", []) if _clean(field.get("key"))
    }
    return {column["key"]: source_values.get(column["key"], "") for column in columns}


def _notification_email_html(label: str, date: str, vendor: str, rows: list[dict[str, Any]],
                             columns: list[dict[str, str]]) -> str:
    """Build a branded, email-client-safe order notification."""
    safe_label, safe_date, safe_vendor = map(html.escape, (label, date, vendor))
    safe_sender_name = html.escape(settings.SMTP_FROM_NAME or "Order Desk")
    item_count = len(rows)
    item_label = f"{item_count} item{'s' if item_count != 1 else ''}"
    vendor_card = (
        f"<td class='summary-cell' style='padding-left:8px'><div style='border:1px solid #e2e8f0;border-radius:8px;padding:10px 14px'>"
        f"<div style='color:#94a3b8;font-size:10px;font-weight:700;letter-spacing:.7px;text-transform:uppercase'>Vendor</div>"
        f"<div style='color:#0f172a;font-size:13px;font-weight:700;margin-top:3px'>{safe_vendor}</div></div></td>"
        if vendor else ""
    )
    header_cells = "".join(
        f"<th align='left' style='color:#64748b;font-size:9px;letter-spacing:.6px;padding:11px 12px;text-transform:uppercase'>{html.escape(column['label'])}</th>"
        for column in columns
    )
    order_rows = []
    for index, row in enumerate(rows):
        background = "#f8fafc" if index % 2 else "#ffffff"
        cells = "".join(
            f"<td data-label='{html.escape(column['label'], quote=True)}' style='border-bottom:1px solid #e2e8f0;color:#1e293b;font-size:12px;line-height:1.5;padding:13px 12px;vertical-align:top'>{html.escape(row['notification_values'].get(column['key']) or '—')}</td>"
            for column in columns
        )
        order_rows.append(f"<tr style='background:{background}'>{cells}</tr>")
    vendor_phrase = f" for <strong>{safe_vendor}</strong>" if vendor else ""
    preheader = html.escape(f"{label} for {date}: {item_label}")
    return f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{safe_label} - {safe_date}</title>
<style>
@media only screen and (max-width:600px) {{
  .email-shell {{ width:100%!important }} .email-padding {{ padding-left:18px!important;padding-right:18px!important }}
  .summary-cell {{ display:block!important;padding:0 0 8px!important }}
  .orders thead {{ display:none!important }} .orders tr {{ display:block!important;border:1px solid #e2e8f0!important;border-radius:10px!important;margin-bottom:12px!important;padding:6px 10px!important }}
  .orders td {{ align-items:center!important;border:0!important;display:flex!important;justify-content:space-between!important;padding:7px 2px!important;text-align:right!important }}
  .orders td:before {{ color:#94a3b8;content:attr(data-label);font-family:Arial,sans-serif;font-size:10px;font-weight:700;margin-right:12px;text-transform:uppercase }}
}}
</style></head>
<body style="background:#f1f5f9;margin:0;padding:0;-webkit-font-smoothing:antialiased;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;color:transparent;mso-hide:all">{preheader}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" class="email-shell" width="640" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:14px;box-shadow:0 4px 20px rgba(15,23,42,.08);max-width:640px;overflow:hidden;width:640px">
  <tr><td style="background:#312e81;border-top:4px solid #6366f1;padding:26px 30px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
    <td><div style="color:#c7d2fe;font-size:10px;font-weight:700;letter-spacing:1.6px;text-transform:uppercase">{safe_sender_name}</div><div style="color:#ffffff;font-size:24px;font-weight:700;line-height:1.25;margin-top:4px">{safe_label}</div></td>
    <td align="right"><span style="background:#ffffff1f;border:1px solid #ffffff33;border-radius:999px;color:#ffffff;display:inline-block;font-size:11px;font-weight:700;padding:7px 11px">{html.escape(item_label)}</span></td>
  </tr></table></td></tr>
  <tr><td class="email-padding" style="padding:26px 30px 12px"><p style="color:#0f172a;font-size:15px;line-height:1.6;margin:0 0 6px">Hello,</p><p style="color:#475569;font-size:14px;line-height:1.65;margin:0">The following {safe_label.lower()} items are ready for review{vendor_phrase}. Please use the order details below.</p></td></tr>
  <tr><td class="email-padding" style="padding:16px 30px 22px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
    <td class="summary-cell"><div style="border:1px solid #e2e8f0;border-radius:8px;padding:10px 14px"><div style="color:#94a3b8;font-size:10px;font-weight:700;letter-spacing:.7px;text-transform:uppercase">Order date</div><div style="color:#0f172a;font-size:13px;font-weight:700;margin-top:3px">{safe_date}</div></div></td>
    <td class="summary-cell" style="padding-left:8px"><div style="border:1px solid #e2e8f0;border-radius:8px;padding:10px 14px"><div style="color:#94a3b8;font-size:10px;font-weight:700;letter-spacing:.7px;text-transform:uppercase">Selected lines</div><div style="color:#0f172a;font-size:13px;font-weight:700;margin-top:3px">{item_count}</div></div></td>{vendor_card}
  </tr></table></td></tr>
  <tr><td class="email-padding" style="padding:0 30px 28px"><table role="presentation" class="orders" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e2e8f0;border-collapse:separate;border-radius:10px;border-spacing:0;overflow:hidden">
    <thead><tr style="background:#f8fafc">{header_cells}</tr></thead>
    <tbody>{''.join(order_rows)}</tbody></table></td></tr>
  <tr><td class="email-padding" style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:18px 30px"><div style="color:#475569;font-size:12px;font-weight:700">Order Desk</div><div style="color:#94a3b8;font-size:11px;line-height:1.5;margin-top:3px">Sent automatically by {safe_sender_name}. If any order information is incorrect, update the source record before processing.</div></td></tr>
</table></td></tr></table></body></html>"""


def _notification(queue: str, vendor: str = "", line_ids: list[str] | None = None,
                  to_emails: list[str] | None = None, cc_emails: list[str] | None = None) -> dict[str, Any]:
    ensure_schema()
    if queue not in ROUTES:
        raise DispatchImportError("Queue must be pickup or picklist")
    vendor = _clean(vendor)
    if "\n" in vendor or "\r" in vendor:
        raise DispatchImportError("Vendor name must be one line")
    selected_ids = list(dict.fromkeys(_clean(line_id) for line_id in line_ids or [] if _clean(line_id)))
    if line_ids is not None and not selected_ids:
        raise DispatchImportError("Select at least one order line to notify")
    with get_db() as db:
        query = """SELECT lines.id,lines.order_number,lines.order_date,lines.store,lines.item_name,
                          lines.sku,lines.quantity,lines.price_cents,lines.vendor,lines.source_row_json
                   FROM dispatch_order_lines lines
                   WHERE lines.queue IN ({})""".format("?,?" if queue == "pickup" else "?")
        params: list[Any] = ["pickup", "review"] if queue == "pickup" else ["picklist"]
        if vendor:
            query += " AND lines.vendor=? COLLATE NOCASE"
            params.append(vendor)
        if line_ids is not None:
            query += f" AND lines.id IN ({','.join('?' for _ in selected_ids)})"
            params.extend(selected_ids)
        query += " ORDER BY lines.order_date,lines.order_number,lines.id"
        rows = [dict(row) for row in db.execute(query, params)]
    if line_ids is not None and len(rows) != len(selected_ids):
        raise DispatchImportError("Some selected order lines are missing or belong to another queue")
    if not rows:
        raise DispatchImportError("No matching order lines are ready to notify")
    for row in rows:
        try:
            source_row = json.loads(row.pop("source_row_json") or "{}")
        except (TypeError, json.JSONDecodeError):
            source_row = {}
        row["sheet_fields"] = source_row.get("fields", [])
    columns = _notification_columns(rows, queue)
    for row in rows:
        row["notification_values"] = _notification_values(row, columns)
    settings_values = get_notification_settings()
    recipient_setting = (settings_values["pickup_responsible_email"] if queue == "pickup"
                         else settings_values["picklist_responsible_email"])
    if not recipient_setting:
        raise DispatchImportError(
            "Set the Dispatch Board recipient email in Settings"
        )
    default_recipients = re.split(r"[;,]", recipient_setting)
    recipients = _valid_email_list(to_emails if to_emails is not None else default_recipients, required=True)
    recipient_keys = {email.casefold() for email in recipients}
    cc = [email for email in _valid_email_list(cc_emails or []) if email.casefold() not in recipient_keys]
    label = "Pick ups" if queue == "pickup" else "Pick list"
    date = re.sub(r"[\r\n]+", " ", max((row["order_date"] for row in rows), default="")) or datetime.now().date().isoformat()
    subject = f"{label}{f' - {vendor}' if vendor else ''} - {date} - {len(rows)} item{'s' if len(rows) != 1 else ''}"
    html_body = _notification_email_html(label, date, vendor, rows, columns)
    text_header = " | ".join(column["label"] for column in columns)
    text = "\n".join([
        f"{label}{f' - {vendor}' if vendor else ''}",
        f"Order date: {date}",
        f"Selected lines: {len(rows)}",
        "",
        text_header,
        *[" | ".join(row["notification_values"].get(column["key"]) or "—" for column in columns)
          for row in rows],
        "",
        f"Sent automatically by {settings.SMTP_FROM_NAME or 'Order Desk'}.",
    ])
    line_ids = [row["id"] for row in rows]
    idempotency_key = hashlib.sha256(json.dumps([
        queue, vendor.casefold(), [email.casefold() for email in recipients],
        [email.casefold() for email in cc], line_ids,
    ]).encode()).hexdigest()
    return {"queue": queue, "vendor": vendor, "recipient": recipients[0],
            "recipients": recipients, "cc": cc, "subject": subject,
            "html": html_body, "text": text, "line_ids": line_ids,
            "idempotency_key": idempotency_key, "columns": columns, "rows": rows}


def preview_notification(queue: str, vendor: str = "", line_ids: list[str] | None = None) -> dict[str, Any]:
    notification = _notification(queue, vendor, line_ids)
    return {key: notification[key] for key in (
        "queue", "vendor", "recipient", "recipients", "cc", "subject", "html", "text", "line_ids",
        "columns", "rows",
    )}


def send_notification(queue: str, vendor: str, actor: str, line_ids: list[str] | None = None,
                      to_emails: list[str] | None = None, cc_emails: list[str] | None = None) -> dict[str, Any]:
    notification = _notification(queue, vendor, line_ids, to_emails, cc_emails)
    now, notification_id = _now(), "dn_" + uuid4().hex
    with get_db(write=True) as db:
        existing = db.execute(
            "SELECT * FROM dispatch_notifications WHERE idempotency_key=?", (notification["idempotency_key"],)
        ).fetchone()
        if existing and existing["status"] == "sent":
            return {**dict(existing), "duplicate": True}
        if existing:
            notification_id = existing["id"]
            db.execute("UPDATE dispatch_notifications SET status='sending',error='',sent_by=? WHERE id=?",
                       (actor, notification_id))
        else:
            db.execute(
                """INSERT INTO dispatch_notifications
                   (id,idempotency_key,queue,vendor,recipient,cc,subject,line_ids_json,status,sent_by,created_at)
                   VALUES(?,?,?,?,?,?,?,?,'sending',?,?)""",
                (notification_id, notification["idempotency_key"], queue, vendor,
                 ", ".join(notification["recipients"]), ", ".join(notification["cc"]), notification["subject"],
                 json.dumps(notification["line_ids"]), actor, now),
            )
    try:
        send_html_email(notification["recipients"], notification["subject"], notification["html"],
                        notification["text"], notification["cc"])
    except Exception as exc:
        with get_db(write=True) as db:
            db.execute("UPDATE dispatch_notifications SET status='failed',error=? WHERE id=?",
                       (str(exc)[:500], notification_id))
        raise DispatchImportError("Email could not be sent; check the SMTP configuration") from exc
    sent_at = _now()
    with get_db(write=True) as db:
        db.execute("UPDATE dispatch_notifications SET status='sent',sent_at=? WHERE id=?", (sent_at, notification_id))
        db.executemany(
            """INSERT INTO dispatch_order_events(line_id,action,actor,changes_json,created_at)
               VALUES(?,'notification_sent',?,?,?)""",
            [(line_id, actor, json.dumps({"notification_id": notification_id,
                                          "recipients": notification["recipients"], "cc": notification["cc"]}), sent_at)
             for line_id in notification["line_ids"]],
        )
    return {"id": notification_id, "status": "sent", "recipient": notification["recipient"],
            "recipients": notification["recipients"], "cc": notification["cc"],
            "subject": notification["subject"], "sent_at": sent_at, "duplicate": False}


def list_vendor_rules() -> list[dict[str, Any]]:
    ensure_schema()
    with get_db() as db:
        rows = [dict(row) for row in db.execute("SELECT * FROM dispatch_vendor_rules ORDER BY vendor COLLATE NOCASE")]
    for row in rows:
        row["aliases"] = json.loads(row.pop("aliases_json") or "[]")
        row.pop("email", None)
        row["active"] = bool(row["active"])
    return rows


def save_vendor_rule(vendor: str, route: str, aliases: list[str], order_url: str,
                     active: bool, actor: str) -> dict[str, Any]:
    ensure_schema()
    vendor = _clean(vendor)
    if not vendor:
        raise DispatchImportError("Vendor name is required")
    if "\n" in vendor or "\r" in vendor:
        raise DispatchImportError("Vendor name must be one line")
    if route not in ROUTES:
        raise DispatchImportError("Route must be pickup or picklist")
    aliases = list(dict.fromkeys(_clean(alias) for alias in aliases if _clean(alias)))
    now = _now()
    with get_db(write=True) as db:
        db.execute(
            """INSERT INTO dispatch_vendor_rules(vendor,route,aliases_json,order_url,email,active,updated_at,updated_by)
               VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(vendor) DO UPDATE SET route=excluded.route,
               aliases_json=excluded.aliases_json,order_url=excluded.order_url,email=excluded.email,active=excluded.active,
               updated_at=excluded.updated_at,updated_by=excluded.updated_by""",
            (vendor, route, json.dumps(aliases), _clean(order_url), "", int(active), now, actor),
        )
        changed = []
        for row in db.execute(
            "SELECT id,sku,store,queue FROM dispatch_order_lines WHERE vendor=? COLLATE NOCASE", (vendor,)
        ):
            next_queue, flags = _classify(row["sku"], vendor, row["store"], route if active else None)
            if next_queue != row["queue"]:
                changed.append((next_queue, json.dumps(flags), now, row["id"]))
        db.executemany(
            "UPDATE dispatch_order_lines SET queue=?,flags_json=?,updated_at=? WHERE id=?", changed
        )
        db.executemany(
            """INSERT INTO dispatch_order_events(line_id,action,actor,changes_json,created_at)
               VALUES(?,'vendor_rule_reclassified',?,?,?)""",
            [(line_id, actor, json.dumps({"queue": {"after": queue}}), now)
             for queue, _flags, _updated, line_id in changed],
        )
    return next(rule for rule in list_vendor_rules() if rule["vendor"].casefold() == vendor.casefold())
