# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations
"""Canonical Vendor Coverage intake, work, and Shopify verification service."""


import csv
import base64
import hashlib
import io
import json
import os
import re
import sqlite3
import threading
import time
import zlib
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from email.utils import getaddresses
from pathlib import Path, PurePosixPath
from typing import Any, Callable, Iterable
from urllib.parse import urlparse

import requests
from openpyxl import load_workbook

from config import settings
from database import background_sync_context, get_db


UNKNOWN_VENDOR = "Unassigned vendor"
MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024
BATCH_CHANGE_PREVIEW_LIMIT = 250
TABULAR_EXTENSIONS = {".csv", ".xls", ".xlsx"}
PARSABLE_EXTENSIONS = TABULAR_EXTENSIONS | {".pdf", ".json"}
STORED_EXTENSIONS = TABULAR_EXTENSIONS | {
    ".xls", ".pdf", ".json", ".txt", ".doc", ".docx", ".zip",
    ".png", ".jpg", ".jpeg", ".webp", ".gif",
}
INVENTORY_MODES = {"unknown", "snapshot", "delta"}
STAGED_JSON_SCHEMA_VERSION = 1
SHOPIFY_VERIFY_CHUNK_SIZE = 500
TERMINAL_ACTIVITY_STATUSES = {"completed", "failed", "partial", "cancelled", "timed_out", "needs_review"}
_SCHEMA_READY_PATHS: set[str] = set()
_SCHEMA_LOCK = threading.Lock()
_VENDOR_EMAIL_DIRECTORY_STATUS: dict[str, Any] = {"status": "not_loaded"}
_VENDOR_EMAIL_IDENTITIES: dict[str, set[str]] = {}
_VENDOR_REFERENCE_CACHE: dict[str, Any] = {}
_VENDOR_REFERENCE_EXPIRES_AT = 0.0
_VENDOR_REFERENCE_STATUS: dict[str, Any] = {"status": "not_loaded"}


class _PipelineCancelled(RuntimeError):
    """Internal cooperative-cancellation signal for the background pipeline."""

HEADER_ALIASES = {
    "sku": {"sku", "variant sku", "variation sku", "variationsku", "item sku", "product sku", "product code", "item code"},
    "style": {"style", "style number", "style no", "style #", "product style", "item number", "item no"},
    "color": {"color", "colour", "color name", "colour name"},
    "size": {"size", "variant size"},
    "quantity": {
        "quantity", "qty", "current qty", "currentqty", "inventory", "stock", "available", "on hand", "on hand qty",
        "units", "pieces", "dress pcs in box", "ge quantity",
    },
    "price": {"price", "retail price", "msrp", "sale price"},
    "cost": {"cost", "wholesale cost", "unit cost"},
    "description": {"description", "product description", "body", "body html"},
    "image": {"image", "image url", "image link", "photo", "photo url"},
    "action": {"action", "change", "change type", "update type", "request", "type"},
}


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def _json_list(value: Any) -> list[str]:
    if isinstance(value, list):
        return [str(item).strip() for item in value if str(item).strip()]
    try:
        parsed = json.loads(value or "[]")
    except (TypeError, json.JSONDecodeError):
        return []
    return [str(item).strip() for item in parsed if str(item).strip()] if isinstance(parsed, list) else []


def _normal(value: Any) -> str:
    return re.sub(r"[^a-z0-9]+", "", str(value or "").casefold())


def _safe_filename(value: str) -> str:
    name = Path(str(value or "attachment")).name
    stem = re.sub(r"[^A-Za-z0-9._-]+", "_", name).strip("._")
    return (stem or "attachment")[:180]


def _freshdesk_ticket_url(ticket_id: Any) -> str | None:
    domain = str(settings.FRESHDESK_DOMAIN or "").strip().rstrip("/")
    if not domain or not ticket_id:
        return None
    parsed = urlparse(domain if "://" in domain else f"https://{domain}")
    if parsed.scheme != "https" or not parsed.hostname:
        return None
    return f"https://{parsed.hostname}/a/tickets/{int(ticket_id)}"


def sale_item_price(cost: Any) -> Decimal:
    """Returned sale-item rule: cost x 0.90, rounded to cents."""
    return (Decimal(str(cost)) * Decimal("0.90")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _schema_key(db_path: str | None = None) -> str:
    return str(Path(db_path or settings.DB_PATH).resolve())


def _reset_vendor_coverage_schema_guard(db_path: str | None = None) -> None:
    """Test/helper hook for a replaced database at an otherwise identical path."""
    global _VENDOR_EMAIL_IDENTITIES, _VENDOR_REFERENCE_CACHE, _VENDOR_REFERENCE_EXPIRES_AT, _VENDOR_REFERENCE_STATUS
    with _SCHEMA_LOCK:
        if db_path is None:
            _SCHEMA_READY_PATHS.clear()
        else:
            _SCHEMA_READY_PATHS.discard(_schema_key(db_path))
    _VENDOR_REFERENCE_CACHE = {}
    _VENDOR_REFERENCE_EXPIRES_AT = 0.0
    _VENDOR_REFERENCE_STATUS = {"status": "not_loaded"}
    _VENDOR_EMAIL_IDENTITIES = {}


def ensure_vendor_coverage_schema() -> None:
    key = _schema_key()
    if key in _SCHEMA_READY_PATHS:
        return
    with _SCHEMA_LOCK:
        if key in _SCHEMA_READY_PATHS:
            return
        _ensure_vendor_coverage_schema_unlocked()
        _SCHEMA_READY_PATHS.add(key)


def _ensure_vendor_coverage_schema_unlocked() -> None:
    Path(settings.UPLOADS_DIR).joinpath("vendor-coverage").mkdir(parents=True, exist_ok=True)
    with get_db(write=True) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS vendor_settings (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                canonical_name TEXT NOT NULL COLLATE NOCASE UNIQUE,
                aliases_json TEXT NOT NULL DEFAULT '[]',
                sender_emails_json TEXT NOT NULL DEFAULT '[]',
                sender_domains_json TEXT NOT NULL DEFAULT '[]',
                expected_frequency_days INTEGER,
                inventory_mode TEXT NOT NULL DEFAULT 'unknown'
                    CHECK (inventory_mode IN ('unknown','snapshot','delta')),
                shopify_store TEXT NOT NULL DEFAULT 'tdo',
                inventory_location_id TEXT,
                parser_mapping_json TEXT,
                version INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS vendor_coverage_ticket_scans (
                ticket_id INTEGER PRIMARY KEY,
                ticket_updated_at TEXT,
                attachment_count INTEGER NOT NULL DEFAULT 0,
                error TEXT,
                scanned_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS vendor_source_files (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                source_key TEXT NOT NULL UNIQUE,
                source_type TEXT NOT NULL DEFAULT 'freshdesk',
                ticket_id INTEGER,
                attachment_id TEXT,
                vendor_name TEXT NOT NULL DEFAULT 'Unassigned vendor',
                sender_email TEXT,
                subject TEXT,
                original_name TEXT NOT NULL,
                content_type TEXT,
                byte_size INTEGER,
                remote_url TEXT,
                stored_path TEXT,
                sha256 TEXT,
                revision INTEGER NOT NULL DEFAULT 1,
                received_at TEXT,
                freshdesk_status TEXT,
                parse_status TEXT NOT NULL DEFAULT 'pending',
                classification TEXT NOT NULL DEFAULT 'unknown',
                parse_error TEXT,
                parser_method TEXT NOT NULL DEFAULT 'viktor',
                parser_metadata_json TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE(ticket_id, attachment_id, sha256)
            );
            CREATE INDEX IF NOT EXISTS idx_vsf_vendor_received
                ON vendor_source_files(vendor_name, received_at DESC, id DESC);
            CREATE INDEX IF NOT EXISTS idx_vsf_ticket_attachment
                ON vendor_source_files(ticket_id, attachment_id, revision DESC);

            CREATE TABLE IF NOT EXISTS vendor_work_batches (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                batch_key TEXT NOT NULL UNIQUE,
                source_file_id INTEGER REFERENCES vendor_source_files(id),
                sheet_batch_id TEXT,
                queue_id TEXT,
                vendor_name TEXT NOT NULL DEFAULT 'Unassigned vendor',
                work_type TEXT NOT NULL DEFAULT 'unknown',
                status TEXT NOT NULL DEFAULT 'needs_review',
                owner_id INTEGER,
                owner_name TEXT,
                due_date TEXT,
                blocker TEXT,
                approval_status TEXT NOT NULL DEFAULT 'pending',
                viktor_status TEXT NOT NULL DEFAULT 'not_started',
                verification_status TEXT NOT NULL DEFAULT 'not_checked',
                received_complete INTEGER NOT NULL DEFAULT 0,
                excluded INTEGER NOT NULL DEFAULT 0,
                version INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            CREATE INDEX IF NOT EXISTS idx_vwb_vendor_status
                ON vendor_work_batches(vendor_name, status, updated_at DESC);

            CREATE TABLE IF NOT EXISTS vendor_expected_changes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                change_key TEXT NOT NULL UNIQUE,
                batch_id INTEGER NOT NULL REFERENCES vendor_work_batches(id) ON DELETE CASCADE,
                queue_item_id INTEGER,
                source_row TEXT,
                sku TEXT,
                style TEXT,
                color TEXT,
                size TEXT,
                change_type TEXT NOT NULL,
                field_name TEXT NOT NULL,
                current_value TEXT,
                expected_value TEXT,
                inventory_mode TEXT NOT NULL DEFAULT 'unknown',
                shopify_store TEXT NOT NULL DEFAULT 'tdo',
                shopify_product_id TEXT,
                shopify_variant_id TEXT,
                shopify_inventory_item_id TEXT,
                inventory_location_id TEXT,
                issue_code TEXT,
                issue_text TEXT,
                approval_status TEXT NOT NULL DEFAULT 'pending',
                execution_status TEXT NOT NULL DEFAULT 'not_started',
                viktor_activity_id INTEGER,
                baseline_status TEXT NOT NULL DEFAULT 'not_checked',
                baseline_observed_value TEXT,
                baseline_error TEXT,
                baseline_checked_at TEXT,
                verification_status TEXT NOT NULL DEFAULT 'not_checked',
                observed_value TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            CREATE INDEX IF NOT EXISTS idx_vec_batch ON vendor_expected_changes(batch_id, id);
            CREATE INDEX IF NOT EXISTS idx_vec_shopify_product
                ON vendor_expected_changes(shopify_store, shopify_product_id, verification_status);
            CREATE INDEX IF NOT EXISTS idx_vec_shopify_inventory
                ON vendor_expected_changes(shopify_store, shopify_inventory_item_id, verification_status);

            CREATE TABLE IF NOT EXISTS vendor_verifications (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                batch_id INTEGER NOT NULL REFERENCES vendor_work_batches(id) ON DELETE CASCADE,
                expected_change_id INTEGER NOT NULL REFERENCES vendor_expected_changes(id) ON DELETE CASCADE,
                shopify_store TEXT NOT NULL,
                phase TEXT NOT NULL DEFAULT 'final',
                result TEXT NOT NULL,
                expected_json TEXT NOT NULL DEFAULT '{}',
                observed_json TEXT NOT NULL DEFAULT '{}',
                error TEXT,
                checked_by INTEGER,
                checked_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            CREATE INDEX IF NOT EXISTS idx_vv_change_checked
                ON vendor_verifications(expected_change_id, checked_at DESC, id DESC);

            CREATE TABLE IF NOT EXISTS vendor_coverage_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                vendor_name TEXT NOT NULL,
                batch_id INTEGER REFERENCES vendor_work_batches(id) ON DELETE CASCADE,
                event_type TEXT NOT NULL,
                message TEXT NOT NULL,
                actor_id INTEGER,
                actor_name TEXT,
                metadata_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            CREATE INDEX IF NOT EXISTS idx_vce_vendor_created
                ON vendor_coverage_events(vendor_name, created_at DESC, id DESC);

            CREATE TABLE IF NOT EXISTS vendor_coverage_pipeline_runs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                scope TEXT NOT NULL CHECK (scope IN ('all','vendor')),
                vendor_name TEXT,
                replace_existing INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'queued'
                    CHECK (status IN ('queued','running','success','partial','failed')),
                current_stage TEXT,
                stages_json TEXT NOT NULL DEFAULT '[]',
                error TEXT,
                cancel_requested_at TEXT,
                cancelled_at TEXT,
                cancelled_by_id INTEGER,
                cancelled_by_name TEXT,
                triggered_by_id INTEGER,
                triggered_by_name TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                started_at TEXT,
                completed_at TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_vcpr_created
                ON vendor_coverage_pipeline_runs(created_at DESC, id DESC);
            CREATE INDEX IF NOT EXISTS idx_vcpr_vendor_id
                ON vendor_coverage_pipeline_runs(vendor_name COLLATE NOCASE, id DESC);

            CREATE TABLE IF NOT EXISTS vendor_return_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                physical_item_id TEXT NOT NULL UNIQUE,
                vendor_name TEXT NOT NULL DEFAULT 'Unassigned vendor',
                sku TEXT,
                cost TEXT NOT NULL,
                expected_price TEXT NOT NULL,
                inspection_status TEXT NOT NULL DEFAULT 'pending',
                shopify_store TEXT NOT NULL DEFAULT 'tdo',
                verification_status TEXT NOT NULL DEFAULT 'not_checked',
                observed_price TEXT,
                created_by INTEGER,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            """
        )
        # Sheet1 is a live read-only source, never application-owned data.
        conn.execute("DROP TABLE IF EXISTS vendor_coverage_tracker")
        # Listing Queue is downstream only; its old intake/matching table must not
        # reconnect a current attachment to an obsolete sheet request.
        conn.execute("DROP TABLE IF EXISTS vendor_file_requests")
        change_columns = {row["name"] for row in conn.execute("PRAGMA table_info(vendor_expected_changes)")}
        for name, ddl in {
            "baseline_status": "TEXT NOT NULL DEFAULT 'not_checked'",
            "baseline_observed_value": "TEXT",
            "baseline_error": "TEXT",
            "baseline_checked_at": "TEXT",
        }.items():
            if name not in change_columns:
                conn.execute(f"ALTER TABLE vendor_expected_changes ADD COLUMN {name} {ddl}")
        verification_columns = {row["name"] for row in conn.execute("PRAGMA table_info(vendor_verifications)")}
        if "phase" not in verification_columns:
            conn.execute("ALTER TABLE vendor_verifications ADD COLUMN phase TEXT NOT NULL DEFAULT 'final'")
        settings_columns = {row["name"] for row in conn.execute("PRAGMA table_info(vendor_settings)")}
        if "parser_mapping_json" not in settings_columns:
            conn.execute("ALTER TABLE vendor_settings ADD COLUMN parser_mapping_json TEXT")
        source_columns = {row["name"] for row in conn.execute("PRAGMA table_info(vendor_source_files)")}
        if "parser_method" not in source_columns:
            conn.execute("ALTER TABLE vendor_source_files ADD COLUMN parser_method TEXT NOT NULL DEFAULT 'viktor'")
        if "parser_metadata_json" not in source_columns:
            conn.execute("ALTER TABLE vendor_source_files ADD COLUMN parser_metadata_json TEXT")
        pipeline_columns = {row["name"] for row in conn.execute("PRAGMA table_info(vendor_coverage_pipeline_runs)")}
        for name, ddl in {
            "cancel_requested_at": "TEXT",
            "cancelled_at": "TEXT",
            "cancelled_by_id": "INTEGER",
            "cancelled_by_name": "TEXT",
        }.items():
            if name not in pipeline_columns:
                conn.execute(f"ALTER TABLE vendor_coverage_pipeline_runs ADD COLUMN {name} {ddl}")
        # Vendor identities now come exclusively from the approved Google Sheet.
        # Remove legacy discovered identities so they cannot influence a later run.
        conn.execute("DROP TABLE IF EXISTS vendor_sender_candidates")
        conn.execute(
            "UPDATE vendor_settings SET sender_emails_json='[]',sender_domains_json='[]' "
            "WHERE sender_emails_json<>'[]' OR sender_domains_json<>'[]'"
        )
        conn.execute(
            """
            UPDATE vendor_source_files
            SET parse_status='ignored',parse_error=REPLACE(parse_error,'Unsupported attachment type:','Ignored attachment type:')
            WHERE parse_status='error' AND parse_error LIKE 'Unsupported attachment type:%'
            """
        )


def _visible_source_sql(alias: str) -> str:
    """SQL predicate for downloaded files that may be shown before final commit."""
    return f"""
        {alias}.source_type='freshdesk'
        AND NULLIF(TRIM({alias}.stored_path),'') IS NOT NULL
        AND LENGTH(COALESCE({alias}.sha256,''))=64
        AND {alias}.parse_status NOT IN ('ignored','superseded')
    """


def _current_source_sql(alias: str) -> str:
    """SQL predicate for committed files allowed to drive live work and comparisons."""
    return f"{_visible_source_sql(alias)} AND {alias}.parse_status<>'staging'"


def _canonical_headers(headers: list[Any]) -> dict[str, int]:
    def clean(value: Any) -> str:
        return re.sub(r"[\s._/\\-]+", " ", str(value or "").strip().casefold())

    normalized = [(clean(value), index) for index, value in enumerate(headers)]
    result: dict[str, int] = {}
    for field, aliases in HEADER_ALIASES.items():
        clean_aliases = sorted((clean(alias) for alias in aliases), key=len, reverse=True)
        for value, index in normalized:
            if any(value == alias or (len(alias) >= 4 and alias in value) for alias in clean_aliases):
                result[field] = index
                break
    return result


def _tabular_preview(path: Path) -> list[dict[str, Any]]:
    """Return a small, untrusted-data preview for Viktor; never send the whole file."""
    suffix = path.suffix.casefold()
    sheets: list[tuple[str, list[list[Any]]]] = []
    if suffix == ".csv":
        text = path.read_bytes().decode("utf-8-sig", errors="replace")
        try:
            dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t|")
        except csv.Error:
            dialect = csv.excel
        sheets = [("CSV", list(csv.reader(text.splitlines(), dialect=dialect)))]
    elif suffix == ".xlsx":
        workbook = load_workbook(path, read_only=True, data_only=True)
        try:
            for sheet in workbook.worksheets[:4]:
                values = []
                for index, row in enumerate(sheet.iter_rows(values_only=True)):
                    if index >= 30:
                        break
                    values.append(list(row)[:40])
                sheets.append((sheet.title, values))
        finally:
            workbook.close()
    elif suffix == ".xls":
        import xlrd

        workbook = xlrd.open_workbook(path, on_demand=True)
        try:
            for sheet in workbook.sheets()[:4]:
                sheets.append((sheet.name, [
                    [sheet.cell_value(row, column) for column in range(min(sheet.ncols, 40))]
                    for row in range(min(sheet.nrows, 30))
                ]))
        finally:
            workbook.release_resources()
    else:
        raise ValueError(f"Unsupported parser for {suffix or 'file'}; upload CSV, XLS, or XLSX")
    return [
        {
            "name": name,
            "total_rows": len(values),
            "total_columns": max((len(row) for row in values), default=0),
            "rows": [
                {
                    "row": row_number,
                    "cells": [
                        {"column": column, "value": str(value)[:100]}
                        for column, value in enumerate(row[:40], start=1)
                        if value not in (None, "")
                    ],
                }
                for row_number, row in enumerate(values[:30], start=1)
            ],
        }
        for name, values in sheets
    ]


def _mapped_tabular_rows(path: Path, mapping: dict[str, Any]) -> tuple[list[str], list[dict[str, str]]]:
    suffix = path.suffix.casefold()
    sheet_name = str(mapping["sheet_name"])
    if suffix == ".csv":
        text = path.read_bytes().decode("utf-8-sig", errors="replace")
        try:
            dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t|")
        except csv.Error:
            dialect = csv.excel
        values = list(csv.reader(text.splitlines(), dialect=dialect))
    elif suffix == ".xlsx":
        workbook = load_workbook(path, read_only=True, data_only=True)
        try:
            if sheet_name not in workbook.sheetnames:
                raise ValueError("Saved Viktor mapping sheet is not present in this workbook")
            values = [list(row) for row in workbook[sheet_name].iter_rows(values_only=True)]
        finally:
            workbook.close()
    elif suffix == ".xls":
        import xlrd

        workbook = xlrd.open_workbook(path, on_demand=True)
        try:
            try:
                sheet = workbook.sheet_by_name(sheet_name)
            except xlrd.biffh.XLRDError as exc:
                raise ValueError("Saved Viktor mapping sheet is not present in this workbook") from exc
            values = [[sheet.cell_value(row, column) for column in range(sheet.ncols)] for row in range(sheet.nrows)]
        finally:
            workbook.release_resources()
    else:
        raise ValueError(f"Unsupported parser for {suffix or 'file'}; upload CSV, XLS, or XLSX")

    columns = dict(mapping["columns"])
    size_columns = list(mapping.get("size_columns") or [])
    work_type = str(mapping.get("work_type") or "unknown")
    headers = list(columns)
    if size_columns:
        headers.extend(field for field in ("size", "quantity") if field not in headers)
    if "action" not in headers and work_type not in {"unknown", "mixed", "inventory_update"}:
        headers.append("action")
    rows: list[dict[str, str]] = []

    def cell(raw_row: list[Any], one_based_index: int) -> str:
        index = one_based_index - 1
        value = raw_row[index] if 0 <= index < len(raw_row) else None
        return "" if value is None else str(value).strip()

    for source_row, raw_row in enumerate(values[int(mapping["data_start_row"]) - 1:], start=int(mapping["data_start_row"])):
        base = {field: cell(raw_row, int(index)) for field, index in columns.items()}
        if "action" in headers and "action" not in base:
            base["action"] = work_type.replace("_", " ")
        if size_columns:
            for size_column in size_columns:
                quantity = cell(raw_row, int(size_column["column"]))
                if not quantity:
                    continue
                row = {**base, "size": str(size_column["size"]), "quantity": quantity}
                row["__source_row__"] = str(source_row)
                rows.append(row)
        elif any(base.values()):
            base["__source_row__"] = str(source_row)
            rows.append(base)
    if not rows:
        raise ValueError("The Viktor mapping found no data rows")
    return headers, rows


def _field(row: dict[str, str], headers: list[str], field: str) -> str:
    mapping = _canonical_headers(headers)
    index = mapping.get(field)
    return str(row.get(headers[index], "")).strip() if index is not None else ""


def classify_row(row: dict[str, str], headers: list[str]) -> list[str]:
    action = _field(row, headers, "action").casefold()
    types: list[str] = []
    if re.search(r"\bnew\s+(style|product)\b", action):
        types.append("new_style")
    if re.search(r"\bnew\s+colou?r\b", action):
        types.append("new_color")
    if any(token in action for token in ("listing", "description", "image", "price", "edit")):
        types.append("listing_edit")
    if "inventory" in action or "stock" in action or "quantity" in _canonical_headers(headers):
        types.append("inventory_update")
    if not types and any(_field(row, headers, field) for field in ("price", "description", "image")):
        types.append("listing_edit")
    return list(dict.fromkeys(types)) or ["unknown"]


def _document_review_kind(source_file: sqlite3.Row | dict[str, Any]) -> str | None:
    source = dict(source_file)
    label = f"{source.get('subject') or ''} {source.get('original_name') or ''}".casefold()
    return "invoice_review" if re.search(
        r"(?:^|[^a-z0-9])(invoice|packing[\s_-]+list|bill[\s_-]+of[\s_-]+lading)(?:$|[^a-z0-9])", label
    ) else None


def _classify_file_row(
    source_file: sqlite3.Row | dict[str, Any], row: dict[str, str], headers: list[str],
) -> list[str]:
    return ["unknown"] if _document_review_kind(source_file) else classify_row(row, headers)


def _quantity_for_size(value: Any, size: str = "") -> int | None:
    text = str(value or "").strip()
    if not text:
        return None
    if re.fullmatch(r"-?\d+", text):
        return int(text)
    pairs = dict((name.casefold(), int(qty)) for name, qty in re.findall(r"([A-Za-z0-9.+/-]+)\s*[:=]\s*(-?\d+)", text))
    return pairs.get(str(size or "").strip().casefold()) if size else None


def _upsert_batch(
    *,
    conn: sqlite3.Connection | None = None,
    batch_key: str,
    vendor: str,
    work_type: str,
    source_file_id: int | None = None,
    sheet_batch_id: str | None = None,
    queue_id: str | None = None,
) -> int:
    if conn is None:
        with get_db(write=True) as write_conn:
            return _upsert_batch(
                conn=write_conn, batch_key=batch_key, vendor=vendor, work_type=work_type,
                source_file_id=source_file_id, sheet_batch_id=sheet_batch_id, queue_id=queue_id,
            )
    conn.execute(
        """
        INSERT INTO vendor_work_batches(
            batch_key, source_file_id, sheet_batch_id, queue_id, vendor_name, work_type
        ) VALUES (?,?,?,?,?,?)
        ON CONFLICT(batch_key) DO UPDATE SET
            source_file_id=COALESCE(excluded.source_file_id, vendor_work_batches.source_file_id),
            sheet_batch_id=COALESCE(excluded.sheet_batch_id, vendor_work_batches.sheet_batch_id),
            queue_id=COALESCE(excluded.queue_id, vendor_work_batches.queue_id),
            vendor_name=excluded.vendor_name,
            work_type=excluded.work_type,
            updated_at=datetime('now')
        """,
        (batch_key, source_file_id, sheet_batch_id, queue_id, vendor, work_type),
    )
    return int(conn.execute("SELECT id FROM vendor_work_batches WHERE batch_key=?", (batch_key,)).fetchone()[0])


def _upsert_local_queue_item(
    *,
    conn: sqlite3.Connection | None = None,
    file_id: int,
    batch_id: int,
    work_type: str,
    vendor: str,
    filename: str,
    source_row: str,
    sku: str,
    style: str,
    color: str,
    size: str,
    quantity: str,
    reason: str,
    issue: str | None,
) -> int:
    identity = "\x1f".join((source_row, sku, style, color, size)).casefold()
    source_key = f"vendor-coverage:{file_id}:{work_type}:{hashlib.sha256(identity.encode()).hexdigest()[:16]}"
    raw = json.dumps({"source": "vendor_coverage", "file_id": file_id, "work_type": work_type})
    if conn is None:
        with get_db(write=True) as write_conn:
            return _upsert_local_queue_item(
                conn=write_conn, file_id=file_id, batch_id=batch_id, work_type=work_type,
                vendor=vendor, filename=filename, source_row=source_row, sku=sku, style=style,
                color=color, size=size, quantity=quantity, reason=reason, issue=issue,
            )
    conn.execute(
            """
            INSERT INTO viktor_listing_queue_items(
                source_key,batch_id,queue_id,source_file,source_row,vendor,sku,style,color,size,
                source_quantity,validation_status,tdo_match_status,tdo_product_variant_id,
                current_quantity,proposed_quantity,reason_evidence,approval_status,applied_evidence,
                raw_json,active,first_seen_at,updated_at,last_seen_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,datetime('now'),datetime('now'),datetime('now'))
            ON CONFLICT(source_key) DO UPDATE SET
                vendor=excluded.vendor,sku=excluded.sku,style=excluded.style,color=excluded.color,
                size=excluded.size,source_quantity=excluded.source_quantity,
                validation_status=excluded.validation_status,reason_evidence=excluded.reason_evidence,
                raw_json=excluded.raw_json,active=1,updated_at=datetime('now'),last_seen_at=datetime('now')
            """,
            (
                source_key, f"VC-{file_id}-{work_type}", f"VC-{batch_id}", filename, source_row,
                vendor, sku, style, color, size, quantity,
                "Needs review" if issue else "Valid", "Not checked", "", "", quantity,
                reason, "Pending", "", raw,
            ),
    )
    return int(conn.execute("SELECT id FROM viktor_listing_queue_items WHERE source_key=?", (source_key,)).fetchone()[0])


def _upsert_change(*, conn: sqlite3.Connection | None = None, **values: Any) -> int:
    columns = (
        "change_key", "batch_id", "queue_item_id", "source_row", "sku", "style", "color", "size",
        "change_type", "field_name", "current_value", "expected_value", "inventory_mode",
        "shopify_store", "shopify_product_id", "shopify_variant_id", "inventory_location_id",
        "issue_code", "issue_text",
    )
    payload = [values.get(column) for column in columns]
    changed = " OR ".join(
        f"vendor_expected_changes.{column} IS NOT excluded.{column}"
        for column in (
            "sku", "style", "color", "size", "change_type", "field_name",
            "current_value", "expected_value", "inventory_mode", "shopify_store",
            "inventory_location_id",
        )
    )
    if conn is None:
        with get_db(write=True) as write_conn:
            return _upsert_change(conn=write_conn, **values)
    conn.execute(
            f"""
            INSERT INTO vendor_expected_changes({','.join(columns)})
            VALUES ({','.join('?' for _ in columns)})
            ON CONFLICT(change_key) DO UPDATE SET
                batch_id=excluded.batch_id,queue_item_id=excluded.queue_item_id,source_row=excluded.source_row,
                sku=excluded.sku,style=excluded.style,color=excluded.color,size=excluded.size,
                change_type=excluded.change_type,field_name=excluded.field_name,
                current_value=excluded.current_value,expected_value=excluded.expected_value,
                inventory_mode=excluded.inventory_mode,shopify_store=excluded.shopify_store,
                shopify_product_id=COALESCE(excluded.shopify_product_id,vendor_expected_changes.shopify_product_id),
                shopify_variant_id=COALESCE(excluded.shopify_variant_id,vendor_expected_changes.shopify_variant_id),
                inventory_location_id=COALESCE(excluded.inventory_location_id,vendor_expected_changes.inventory_location_id),
                issue_code=excluded.issue_code,issue_text=excluded.issue_text,
                approval_status=CASE WHEN {changed} THEN 'pending' ELSE vendor_expected_changes.approval_status END,
                execution_status=CASE WHEN {changed} THEN 'not_started' ELSE vendor_expected_changes.execution_status END,
                viktor_activity_id=CASE WHEN {changed} THEN NULL ELSE vendor_expected_changes.viktor_activity_id END,
                baseline_status=CASE WHEN {changed} THEN 'not_checked' ELSE vendor_expected_changes.baseline_status END,
                baseline_observed_value=CASE WHEN {changed} THEN NULL ELSE vendor_expected_changes.baseline_observed_value END,
                baseline_error=CASE WHEN {changed} THEN NULL ELSE vendor_expected_changes.baseline_error END,
                baseline_checked_at=CASE WHEN {changed} THEN NULL ELSE vendor_expected_changes.baseline_checked_at END,
                verification_status=CASE WHEN {changed} THEN 'not_checked' ELSE vendor_expected_changes.verification_status END,
                observed_value=CASE WHEN {changed} THEN NULL ELSE vendor_expected_changes.observed_value END,
                updated_at=datetime('now')
            """,
            payload,
    )
    return int(conn.execute("SELECT id FROM vendor_expected_changes WHERE change_key=?", (values["change_key"],)).fetchone()[0])


def _carry_forward_unchanged_verified_changes(file_id: int, previous_file_id: int) -> int:
    """Keep proof for expectations that are identical in a revised attachment."""
    if file_id == previous_file_id:
        return 0
    identity_fields = (
        "sku", "style", "color", "size", "change_type", "field_name", "expected_value",
        "inventory_mode", "shopify_store", "inventory_location_id",
    )
    with get_db(write=True) as conn:
        previous = conn.execute(
            """
            SELECT c.*,
                   v.expected_json AS proof_expected_json,v.observed_json AS proof_observed_json,
                   v.error AS proof_error,v.checked_by AS proof_checked_by,v.checked_at AS proof_checked_at
            FROM vendor_expected_changes c
            JOIN vendor_work_batches b ON b.id=c.batch_id
            JOIN vendor_verifications v ON v.id=(
                SELECT latest.id FROM vendor_verifications latest
                WHERE latest.expected_change_id=c.id AND latest.phase='final'
                ORDER BY latest.id DESC LIMIT 1
            )
            WHERE b.source_file_id=? AND v.result='verified'
            """,
            (previous_file_id,),
        ).fetchall()
        verified = {
            tuple(str(row[field] or "") for field in identity_fields): row
            for row in previous
        }
        current = conn.execute(
            """
            SELECT c.* FROM vendor_expected_changes c
            JOIN vendor_work_batches b ON b.id=c.batch_id
            WHERE b.source_file_id=?
            """,
            (file_id,),
        ).fetchall()
        carried = 0
        for change in current:
            prior = verified.get(tuple(str(change[field] or "") for field in identity_fields))
            if not prior:
                continue
            conn.execute(
                """
                UPDATE vendor_expected_changes SET
                    current_value=?,shopify_product_id=?,shopify_variant_id=?,shopify_inventory_item_id=?,
                    approval_status='approved',execution_status='completed',
                    baseline_status=?,baseline_observed_value=?,baseline_error=?,baseline_checked_at=?,
                    verification_status='verified',observed_value=?,updated_at=datetime('now')
                WHERE id=?
                """,
                (
                    prior["current_value"], prior["shopify_product_id"], prior["shopify_variant_id"],
                    prior["shopify_inventory_item_id"], prior["baseline_status"],
                    prior["baseline_observed_value"], prior["baseline_error"], prior["baseline_checked_at"],
                    prior["observed_value"], change["id"],
                ),
            )
            if not conn.execute(
                "SELECT 1 FROM vendor_verifications WHERE expected_change_id=? AND phase='final'",
                (change["id"],),
            ).fetchone():
                conn.execute(
                    """
                    INSERT INTO vendor_verifications(
                        batch_id,expected_change_id,shopify_store,phase,result,expected_json,
                        observed_json,error,checked_by,checked_at
                    ) VALUES (?,?,?,'final','verified',?,?,?,?,?)
                    """,
                    (
                        change["batch_id"], change["id"], change["shopify_store"],
                        prior["proof_expected_json"] or "{}", prior["proof_observed_json"] or "{}",
                        prior["proof_error"], prior["proof_checked_by"], prior["proof_checked_at"],
                    ),
                )
            carried += 1
        return carried


def _staged_json_path(file_row: dict[str, Any]) -> Path:
    root = Path(settings.UPLOADS_DIR).resolve()
    source = (root / str(file_row.get("stored_path") or "")).resolve()
    coverage_root = (root / "vendor-coverage").resolve()
    if coverage_root not in source.parents:
        raise ValueError("Vendor Coverage source path is outside the uploads directory")
    return source.with_suffix(source.suffix + ".json")


def _write_staged_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    try:
        temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
        for attempt in range(5):
            try:
                os.replace(temporary, path)
                break
            except PermissionError:
                if attempt == 4:
                    raise
                time.sleep(0.1 * (attempt + 1))
    except Exception:
        temporary.unlink(missing_ok=True)
        raise


def _compact_legacy_xls_rows(rows: list[list[Any]]) -> list[list[Any]]:
    """Turn embedded `SIZE:QTY` legacy sheets into a compact tabular feed."""
    nonempty = [row for row in rows if any(str(value or "").strip() for value in row)]
    if not nonempty:
        return []
    width = max(len(row) for row in nonempty)
    used = [
        index for index in range(width)
        if any(index < len(row) and str(row[index] or "").strip() for row in nonempty)
    ]
    compact = [[row[index] if index < len(row) else "" for index in used] for row in nonempty]
    header_location = next(
        (
            (row_index, column_index)
            for row_index, row in enumerate(compact)
            for column_index, value in enumerate(row)
            if _normal(value) in {"productname", "style", "stylenumber", "sku"}
        ),
        None,
    )
    if not header_location:
        return compact
    header_index, style_column = header_location
    size_quantity = re.compile(r"^\s*([A-Za-z0-9.]+)\s*:\s*(-?[0-9.]+)\s*$")
    sizes: list[str] = []
    current_style = ""
    inventory_rows: list[tuple[str, str, dict[str, str]]] = []
    for row in compact[header_index + 1:]:
        style_value = str(row[style_column] if style_column < len(row) else "").strip()
        if style_value:
            current_style = style_value
        quantities: dict[str, str] = {}
        token_columns: list[int] = []
        for column_index, value in enumerate(row):
            match = size_quantity.fullmatch(str(value or ""))
            if not match:
                continue
            size, quantity = match.groups()
            quantities[size] = quantity
            token_columns.append(column_index)
            if size not in sizes:
                sizes.append(size)
        if not current_style or not token_columns:
            continue
        color = next(
            (
                str(row[index]).strip()
                for index in range(min(token_columns) - 1, style_column, -1)
                if index < len(row) and str(row[index] or "").strip()
            ),
            "",
        )
        if color:
            inventory_rows.append((current_style, color, quantities))
    if not inventory_rows:
        return compact
    return [
        ["Style", "Color", *sizes],
        *[
            [style, color, *(quantities.get(size, "") for size in sizes)]
            for style, color, quantities in inventory_rows
        ],
    ]


def _upload_viktor_workspace_file(
    remote_path: str,
    content: bytes,
    *,
    idempotency_key: str,
) -> None:
    """Upload a generated parser input in code-sized compressed chunks."""
    remote = PurePosixPath(remote_path)
    if remote.parts[:3] != ("/", "work", "vendor-coverage") or ".." in remote.parts:
        raise ValueError("Viktor parser workspace path is outside Vendor Coverage")
    from services.viktor.listing_queue.client import run_script

    encoded = base64.b64encode(zlib.compress(content, level=9)).decode("ascii")
    upload_path = str(remote) + ".zlib.b64"
    chunks = [encoded[index:index + 50_000] for index in range(0, len(encoded), 50_000)] or [""]
    for index, chunk in enumerate(chunks):
        mode = "w" if index == 0 else "a"
        code = (
            "from pathlib import Path\n"
            f"path = Path({upload_path!r})\n"
            "path.parent.mkdir(parents=True, exist_ok=True)\n"
            f"with path.open({mode!r}, encoding='ascii') as output:\n"
            f"    output.write({chunk!r})\n"
        )
        run_script(
            code,
            idempotency_key=f"{idempotency_key}-upload-{index}",
            timeout_seconds=120,
        )
    finalize = (
        "import base64, zlib\n"
        "from pathlib import Path\n"
        f"encoded = Path({upload_path!r})\n"
        f"target = Path({str(remote)!r})\n"
        "target.write_bytes(zlib.decompress(base64.b64decode(encoded.read_text(encoding='ascii'))))\n"
        "encoded.unlink(missing_ok=True)\n"
    )
    run_script(
        finalize,
        idempotency_key=f"{idempotency_key}-finalize",
        timeout_seconds=120,
    )


def _load_staged_json(file_id: int) -> tuple[dict[str, Any], Path, dict[str, Any]]:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM vendor_source_files WHERE id=?", (file_id,)).fetchone()
    if not row or not row["stored_path"]:
        raise ValueError("The source file is not stored locally")
    file_row = dict(row)
    path = _staged_json_path(file_row)
    if not path.is_file():
        raise ValueError("The staged Viktor JSON does not exist; retry the parse stage")
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError("The staged Viktor JSON is unreadable") from exc
    source = payload.get("source") if isinstance(payload, dict) else None
    if (
        payload.get("schema_version") != STAGED_JSON_SCHEMA_VERSION
        or not isinstance(source, dict)
        or int(source.get("file_id") or 0) != file_id
        or str(source.get("sha256") or "") != str(file_row.get("sha256") or "")
        or not isinstance(payload.get("records"), list)
    ):
        raise ValueError("The staged Viktor JSON does not match its source attachment")
    return payload, path, file_row


def _parse_file(file_id: int) -> dict[str, Any]:
    """Ask Viktor to read the attachment and return normalized JSON."""
    with get_db() as conn:
        row = conn.execute("SELECT * FROM vendor_source_files WHERE id=?", (file_id,)).fetchone()
        setting_row = conn.execute(
            "SELECT * FROM vendor_settings WHERE LOWER(canonical_name)=LOWER(?)",
            (row["vendor_name"] if row else "",),
        ).fetchone()
    if not row or not row["stored_path"]:
        raise ValueError("The source file is not stored locally")
    file_row = dict(row)
    suffix = Path(str(file_row["original_name"])).suffix.casefold()
    if suffix not in PARSABLE_EXTENSIONS:
        raise ValueError("Accepted formats are CSV, XLS, XLSX, PDF, and verified conversation JSON")
    metadata = json.loads(file_row.get("parser_metadata_json") or "{}")
    workspace_path = str(metadata.get("viktor_workspace_path") or "")
    if not workspace_path:
        raise ValueError("The Viktor Freshdesk stage did not provide a workspace attachment; retry the Freshdesk stage")
    setting = dict(setting_row) if setting_row else {}
    vendor = str(file_row.get("vendor_name") or UNKNOWN_VENDOR)
    from services.viktor.vendor_coverage_stages import normalize_attachment

    source = {
        "file_id": file_id,
        "vendor": vendor,
        "ticket_id": file_row.get("ticket_id"),
        "attachment_id": file_row.get("attachment_id"),
        "filename": file_row.get("original_name"),
        "sha256": file_row.get("sha256"),
        "received_at": file_row.get("received_at"),
    }
    if metadata.get("return_related") and not metadata.get("inventory_related"):
        reason = "Merchandise-return Freshdesk source retained for staff review; it was not sent to Shopify inventory verification."
        payload = {
            "schema_version": STAGED_JSON_SCHEMA_VERSION,
            "status": "review",
            "source": source,
            "mapping": {},
            "summary": {
                "source_kind": metadata.get("source_kind") or "attachment",
                "conversation_message_count": int(metadata.get("conversation_message_count") or 0),
                "return_related": True,
                "review_reason": reason,
            },
            "records": [],
        }
        json_path = _staged_json_path(file_row)
        _write_staged_json(json_path, payload)
        relative_json = json_path.relative_to(Path(settings.UPLOADS_DIR).resolve()).as_posix()
        metadata.update(mapping={}, staged_json=relative_json, review_reason=reason)
        with get_db(write=True) as conn:
            conn.execute(
                """
                UPDATE vendor_source_files
                   SET parse_status='stored_review',classification='return_review',parser_method='viktor',
                       parser_metadata_json=?,parse_error=NULL,updated_at=datetime('now')
                 WHERE id=?
                """,
                (json.dumps(metadata, ensure_ascii=False), file_id),
            )
        return {
            "classification": "return_review", "rows": 0, "changes": 0,
            "work_types": ["return"], "blocked": 0, "json_path": relative_json,
            "parser_method": "viktor", "review_only": True,
        }
    config = {
        "workspace_path": workspace_path,
        "source": source,
        "store": str(setting.get("shopify_store") or "tdo"),
        "inventory_mode": str(setting.get("inventory_mode") or "unknown"),
        "inventory_location_id": str(setting.get("inventory_location_id") or ""),
        "vendor_names": [vendor, *_json_list(setting.get("aliases_json"))],
        "inventory_related": bool(metadata.get("inventory_related")),
    }
    if suffix == ".xls":
        import xlrd

        uploads_root = Path(settings.UPLOADS_DIR).resolve()
        local_path = (uploads_root / str(file_row["stored_path"])).resolve()
        if (uploads_root / "vendor-coverage").resolve() not in local_path.parents:
            raise ValueError("Vendor Coverage source path is outside the uploads directory")
        workbook = xlrd.open_workbook(local_path, on_demand=True)
        try:
            sheets = [
                (
                    sheet.name,
                    _compact_legacy_xls_rows([
                        [sheet.cell_value(row, column) for column in range(sheet.ncols)]
                        for row in range(sheet.nrows)
                    ]),
                )
                for sheet in workbook.sheets()[:8]
            ]
        finally:
            workbook.release_resources()
        sheet_name, rows = max(sheets, key=lambda pair: len(pair[1]), default=("Sheet1", []))
        if not rows:
            raise ValueError("The legacy XLS workbook contains no readable rows")
        buffer = io.StringIO(newline="")
        csv.writer(buffer).writerows(rows)
        workspace_path = workspace_path.rsplit("/", 1)[0] + "/source.csv"
        _upload_viktor_workspace_file(
            workspace_path,
            buffer.getvalue().encode("utf-8"),
            idempotency_key=f"vendor-coverage-xls-{file_id}-{file_row.get('sha256')}-{time.time_ns()}",
        )
        config.update(workspace_path=workspace_path, sheet_name=sheet_name)
    try:
        payload = normalize_attachment(
            config,
            idempotency_key=f"vendor-coverage-parse-{file_id}-{file_row.get('sha256')}-{time.time_ns()}",
        )
        status = payload.get("status")
        if (
            payload.get("schema_version") != STAGED_JSON_SCHEMA_VERSION
            or status not in {"parsed", "review"}
            or payload.get("source") != source
            or not isinstance(payload.get("records"), list)
            or (status == "parsed" and not payload["records"])
            or (status == "review" and payload["records"])
        ):
            raise ValueError("Viktor returned normalized JSON that does not match the source")
        json_path = _staged_json_path(file_row)
        _write_staged_json(json_path, payload)
        relative_json = json_path.relative_to(Path(settings.UPLOADS_DIR).resolve()).as_posix()
        metadata.update({
            "mapping": payload.get("mapping") or {},
            "staged_json": relative_json,
            "viktor_workspace_json": workspace_path.rsplit("/", 1)[0] + f"/normalized-{file_id}.json",
        })
        summary = payload.get("summary") or {}
        metadata.update({
            "source_kind": summary.get("source_kind") or metadata.get("source_kind") or "attachment",
            "conversation_message_count": int(summary.get("conversation_message_count") or metadata.get("conversation_message_count") or 0),
            "review_reason": summary.get("review_reason"),
        })
        with get_db(write=True) as conn:
            conn.execute(
                "UPDATE vendor_source_files SET parser_method='viktor',parser_metadata_json=?,parse_error=NULL,updated_at=datetime('now') WHERE id=?",
                (json.dumps(metadata, ensure_ascii=False), file_id),
            )
        if status == "review":
            reason = str(summary.get("review_reason") or "Conversation needs staff review")
            _ensure_document_review(
                file_id, vendor, str(file_row.get("original_name") or "Freshdesk conversation"),
                issue_code="no_actionable_inventory", issue_text=reason, field_name="conversation",
            )
            refresh_batch_states()
            return {
                "classification": "conversation_review", "rows": 0, "changes": 1,
                "work_types": [], "blocked": 1, "json_path": relative_json,
                "parser_method": "viktor", "review_only": True,
            }
        return {
            "classification": "mixed" if len(summary.get("work_types") or []) > 1 else next(iter(summary.get("work_types") or ["unknown"])),
            "rows": int(summary.get("records") or 0),
            "changes": int(summary.get("changes") or 0),
            "work_types": summary.get("work_types") or [],
            "blocked": int(summary.get("blocked_records") or 0),
            "json_path": relative_json,
            "parser_method": "viktor",
        }
    except Exception as exc:
        with get_db(write=True) as conn:
            conn.execute(
                "UPDATE vendor_source_files SET parse_status='error',parser_method='viktor_error',parse_error=?,updated_at=datetime('now') WHERE id=?",
                (str(exc)[:2000], file_id),
            )
        raise ValueError(f"Viktor parser failed: {exc}") from exc


def _verify_staged_file(
    file_id: int,
    *,
    chunk_size: int = SHOPIFY_VERIFY_CHUNK_SIZE,
    progress: Callable[[dict[str, Any]], None] | None = None,
    cancel_check: Callable[[], None] | None = None,
) -> dict[str, Any]:
    """Verify staged JSON in resumable chunks and persist progress after each chunk."""
    payload, path, file_row = _load_staged_json(file_id)
    metadata = json.loads(file_row.get("parser_metadata_json") or "{}")
    workspace_json = str(metadata.get("viktor_workspace_json") or "")
    if not workspace_json:
        raise ValueError("The Viktor normalized workspace JSON is missing; retry the parse stage")
    store = str((payload.get("shopify_settings") or {}).get("store") or "tdo").casefold()
    if store != "tdo":
        raise ValueError(f"Vendor Coverage is wired to the production TDO Shopify connection, not {store}")
    from services.viktor.vendor_coverage_stages import verify_shopify

    records = payload.get("records") if isinstance(payload.get("records"), list) else []
    if not records:
        raise ValueError("Viktor JSON contains no records to verify")
    chunk_size = max(1, min(int(chunk_size), 2000))
    chunks_total = (len(records) + chunk_size - 1) // chunk_size
    previous = payload.get("verification") if payload.get("status") == "verifying" else {}
    can_resume = (
        isinstance(previous, dict)
        and int(previous.get("records_total") or 0) == len(records)
        and int(previous.get("chunk_size") or 0) == chunk_size
    )
    chunks_completed = min(int(previous.get("chunks_completed") or 0), chunks_total) if can_resume else 0
    count_keys = ("checked", "verified", "mismatch", "missing", "ambiguous", "stale", "blocked")
    totals = {key: int(previous.get(key) or 0) if can_resume else 0 for key in count_keys}
    errors = list(previous.get("errors") or []) if can_resume else []

    for chunk_index in range(chunks_completed, chunks_total):
        if cancel_check:
            cancel_check()
        start = chunk_index * chunk_size
        end = min(len(records), start + chunk_size)
        verified = verify_shopify(
            {"workspace_json": workspace_json, "record_start": start, "record_end": end},
            idempotency_key=(
                f"vendor-coverage-shopify-{file_id}-{file_row.get('sha256')}-"
                f"{start}-{end}-{time.time_ns()}"
            ),
        )
        source = verified.get("source") if isinstance(verified, dict) else None
        verified_records = verified.get("records") if isinstance(verified, dict) else None
        if (
            verified.get("schema_version") != STAGED_JSON_SCHEMA_VERSION
            or verified.get("status") != "verified"
            or not isinstance(source, dict)
            or int(source.get("file_id") or 0) != file_id
            or str(source.get("sha256") or "") != str(file_row.get("sha256") or "")
            or not isinstance(verified_records, list)
            or len(verified_records) != end - start
        ):
            raise ValueError("Viktor returned Shopify verification for a different attachment chunk")
        payload["records"][start:end] = verified_records
        comparison = verified.get("verification") or {}
        for key in count_keys:
            totals[key] += int(comparison.get(key) or 0)
        errors.extend(str(error) for error in comparison.get("errors") or [])
        state = {
            **totals,
            "errors": errors,
            "records_checked": end,
            "records_total": len(records),
            "chunks_completed": chunk_index + 1,
            "chunks_total": chunks_total,
            "chunk_size": chunk_size,
        }
        payload.update(status="verifying", verification=state)
        _write_staged_json(path, payload)
        if progress:
            progress(dict(state))
        if cancel_check:
            cancel_check()

    payload.update(status="verified", verified_at=_now())
    _write_staged_json(path, payload)
    return payload
