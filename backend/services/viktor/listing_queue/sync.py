"""Google Sheet -> app.db snapshot for Viktor's Listing Queue."""

from __future__ import annotations

import hashlib
import json
import re
import threading
from datetime import datetime, time, timedelta, timezone
from urllib.parse import parse_qs, urlparse
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from config import settings
from database import background_sync_context, get_db
from services.sheets import get_sheet_title_by_gid, read_sheet


HEADERS = (
    "Batch ID",
    "Queue ID",
    "Source File",
    "Source Row",
    "Vendor",
    "SKU",
    "Style",
    "Color",
    "Size",
    "Source Quantity",
    "Validation Status",
    "TDO Match Status",
    "TDO Product / Variant ID",
    "Current Quantity",
    "Proposed Quantity",
    "Reason / Evidence",
    "Approval Status",
    "Applied Evidence",
)

_lock = threading.Lock()


class ListingQueueSyncInProgress(RuntimeError):
    pass


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S.%f")


def _schedule_parts() -> tuple[int, int, ZoneInfo]:
    try:
        hour_text, minute_text = settings.VICTOR_LISTING_QUEUE_SYNC_TIME.split(":", 1)
        hour, minute = int(hour_text), int(minute_text)
        if not 0 <= hour <= 23 or not 0 <= minute <= 59:
            raise ValueError
        zone = ZoneInfo(settings.VICTOR_LISTING_QUEUE_SYNC_TIMEZONE)
    except (ValueError, ZoneInfoNotFoundError) as exc:
        raise ValueError(
            "VICTOR_LISTING_QUEUE_SYNC_TIME must be HH:MM and its timezone must be valid"
        ) from exc
    return hour, minute, zone


def next_sync_at() -> str:
    hour, minute, zone = _schedule_parts()
    now = datetime.now(zone)
    next_run = datetime.combine(now.date(), time(hour, minute), tzinfo=zone)
    if next_run <= now:
        next_run += timedelta(days=1)
    return next_run.astimezone(timezone.utc).isoformat()


def _sheet_source() -> tuple[str, str]:
    url = settings.VICTOR_LISTING_QUEUE
    match = re.search(r"/spreadsheets/d/([^/]+)", url)
    if not match:
        raise ValueError("VICTOR_LISTING_QUEUE must be a valid Google Sheets URL")

    spreadsheet_id = match.group(1)
    parsed = urlparse(url)
    gid_values = parse_qs(parsed.query).get("gid")
    if not gid_values and parsed.fragment.startswith("gid="):
        gid_values = [parsed.fragment.removeprefix("gid=")]

    tab = settings.VICTOR_LISTING_QUEUE_TAB
    if gid_values:
        try:
            tab = get_sheet_title_by_gid(spreadsheet_id, int(gid_values[0])) or tab
        except ValueError:
            pass
    if not tab:
        raise ValueError("VICTOR_LISTING_QUEUE_TAB is required when the URL has no gid")
    return spreadsheet_id, tab


def _source_key(row: dict[str, str], sheet_row: int) -> str:
    parts = [row[name].strip() for name in HEADERS[:4]]
    if any(not part for part in parts):
        raise ValueError(
            f"Sheet row {sheet_row} is missing Batch ID, Queue ID, Source File, or Source Row"
        )
    normalized = "\x1f".join(part.casefold() for part in parts)
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


def _parse_rows(values: list[list[str]]) -> list[dict]:
    if not values:
        raise ValueError("The Listing Queue sheet is empty")
    headers = [str(value).strip().lstrip("\ufeff") for value in values[0]]
    if len(headers) != len(set(headers)):
        raise ValueError("The Listing Queue sheet has duplicate column names")
    missing = [header for header in HEADERS if header not in headers]
    if missing:
        raise ValueError(f"The Listing Queue sheet is missing columns: {', '.join(missing)}")

    items: list[dict] = []
    seen: set[str] = set()
    for sheet_row, values_row in enumerate(values[1:], start=2):
        if not any(str(value).strip() for value in values_row):
            continue
        padded = [*values_row, *([""] * max(0, len(headers) - len(values_row)))]
        row = {header: str(padded[index]).strip() for index, header in enumerate(headers)}
        source_key = _source_key(row, sheet_row)
        if source_key in seen:
            raise ValueError(f"The Listing Queue sheet has a duplicate source key at row {sheet_row}")
        seen.add(source_key)
        raw_json = json.dumps(row, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        items.append(
            {
                "source_key": source_key,
                "batch_id": row["Batch ID"],
                "queue_id": row["Queue ID"],
                "source_file": row["Source File"],
                "source_row": row["Source Row"],
                "vendor": row["Vendor"],
                "sku": row["SKU"],
                "style": row["Style"],
                "color": row["Color"],
                "size": row["Size"],
                "source_quantity": row["Source Quantity"] or None,
                "validation_status": row["Validation Status"],
                "tdo_match_status": row["TDO Match Status"],
                "tdo_product_variant_id": row["TDO Product / Variant ID"],
                "current_quantity": row["Current Quantity"] or None,
                "proposed_quantity": row["Proposed Quantity"] or None,
                "reason_evidence": row["Reason / Evidence"],
                "approval_status": row["Approval Status"],
                "applied_evidence": row["Applied Evidence"],
                "raw_json": raw_json,
            }
        )
    if not items:
        raise ValueError("The Listing Queue sheet has headers but no data rows")
    return items


def _write_state(**values: object) -> None:
    assignments = ", ".join(f"{name} = ?" for name in values)
    with background_sync_context():
        with get_db() as conn:
            conn.execute(
                f"UPDATE viktor_listing_queue_sync_state SET {assignments}, updated_at = datetime('now') WHERE id = 1",
                list(values.values()),
            )


def _sync_snapshot(items: list[dict]) -> dict:
    now = _utc_now()
    with background_sync_context():
        with get_db() as conn:
            existing = {
                row["source_key"]: (row["raw_json"], bool(row["active"]))
                for row in conn.execute(
                    "SELECT source_key, raw_json, active FROM viktor_listing_queue_items"
                ).fetchall()
            }
            incoming_keys = {item["source_key"] for item in items}
            inserted = sum(item["source_key"] not in existing for item in items)
            updated = sum(
                item["source_key"] in existing
                and (existing[item["source_key"]][0] != item["raw_json"] or not existing[item["source_key"]][1])
                for item in items
            )
            unchanged = len(items) - inserted - updated
            inactive = sum(active and key not in incoming_keys for key, (_, active) in existing.items())

            conn.executemany(
                """
                INSERT INTO viktor_listing_queue_items (
                    source_key, batch_id, queue_id, source_file, source_row, vendor,
                    sku, style, color, size, source_quantity, validation_status,
                    tdo_match_status, tdo_product_variant_id, current_quantity,
                    proposed_quantity, reason_evidence, approval_status,
                    applied_evidence, raw_json, active, first_seen_at, updated_at,
                    last_seen_at
                ) VALUES (
                    :source_key, :batch_id, :queue_id, :source_file, :source_row,
                    :vendor, :sku, :style, :color, :size, :source_quantity,
                    :validation_status, :tdo_match_status, :tdo_product_variant_id,
                    :current_quantity, :proposed_quantity, :reason_evidence,
                    :approval_status, :applied_evidence, :raw_json, 1, :now, :now, :now
                )
                ON CONFLICT(source_key) DO UPDATE SET
                    batch_id = excluded.batch_id,
                    queue_id = excluded.queue_id,
                    source_file = excluded.source_file,
                    source_row = excluded.source_row,
                    vendor = excluded.vendor,
                    sku = excluded.sku,
                    style = excluded.style,
                    color = excluded.color,
                    size = excluded.size,
                    source_quantity = excluded.source_quantity,
                    validation_status = excluded.validation_status,
                    tdo_match_status = excluded.tdo_match_status,
                    tdo_product_variant_id = excluded.tdo_product_variant_id,
                    current_quantity = excluded.current_quantity,
                    proposed_quantity = excluded.proposed_quantity,
                    reason_evidence = excluded.reason_evidence,
                    approval_status = excluded.approval_status,
                    applied_evidence = excluded.applied_evidence,
                    raw_json = excluded.raw_json,
                    active = 1,
                    updated_at = CASE
                        WHEN viktor_listing_queue_items.raw_json <> excluded.raw_json
                          OR viktor_listing_queue_items.active = 0 THEN excluded.updated_at
                        ELSE viktor_listing_queue_items.updated_at
                    END,
                    last_seen_at = excluded.last_seen_at
                """,
                [{**item, "now": now} for item in items],
            )
            conn.execute(
                """
                UPDATE viktor_listing_queue_items
                SET active = 0, updated_at = ?
                WHERE active = 1 AND last_seen_at <> ?
                  AND source_key NOT LIKE 'vendor-coverage:%'
                """,
                (now, now),
            )
    return {
        "total_rows": len(items),
        "inserted": inserted,
        "updated": updated,
        "unchanged": unchanged,
        "inactive": inactive,
    }


def run_listing_queue_sync(trigger: str) -> dict:
    """Run one manual or scheduled sync. One process-wide run may execute at a time."""
    # ponytail: process-local lock is enough for the current single backend process;
    # replace with a DB lease only if this app is deployed with multiple workers.
    if not _lock.acquire(blocking=False):
        raise ListingQueueSyncInProgress("A Listing Queue sync is already running")
    started_at = _utc_now()
    try:
        _write_state(
            status="running",
            last_trigger=trigger,
            last_started_at=started_at,
            last_error=None,
        )
        spreadsheet_id, tab = _sheet_source()
        escaped_tab = tab.replace("'", "''")
        values = read_sheet(spreadsheet_id, f"'{escaped_tab}'!A:R")
        result = _sync_snapshot(_parse_rows(values))
        completed_at = _utc_now()
        _write_state(
            status="success",
            last_completed_at=completed_at,
            last_error=None,
            last_total_rows=result["total_rows"],
            last_inserted=result["inserted"],
            last_updated=result["updated"],
            last_unchanged=result["unchanged"],
            last_inactive=result["inactive"],
        )
        return {**result, "trigger": trigger, "completed_at": completed_at, "tab": tab}
    except Exception as exc:
        _write_state(status="error", last_error=str(exc)[:2000])
        raise
    finally:
        _lock.release()


def get_sync_status() -> dict:
    with get_db() as conn:
        row = conn.execute(
            "SELECT * FROM viktor_listing_queue_sync_state WHERE id = 1"
        ).fetchone()
    item = dict(row) if row else {"auto_enabled": 1, "status": "idle"}
    item["auto_enabled"] = bool(item.get("auto_enabled"))
    item["running"] = _lock.locked()
    item["configured"] = bool(settings.VICTOR_LISTING_QUEUE)
    item["schedule_time"] = settings.VICTOR_LISTING_QUEUE_SYNC_TIME
    item["timezone"] = settings.VICTOR_LISTING_QUEUE_SYNC_TIMEZONE
    item["sheet_url"] = settings.VICTOR_LISTING_QUEUE
    item["next_sync_at"] = next_sync_at() if item["auto_enabled"] else None
    return item


def set_auto_sync(enabled: bool) -> dict:
    with get_db(write=True) as conn:
        conn.execute(
            "UPDATE viktor_listing_queue_sync_state SET auto_enabled = ?, updated_at = datetime('now') WHERE id = 1",
            (int(enabled),),
        )
    return get_sync_status()


def auto_sync_enabled() -> bool:
    with get_db() as conn:
        row = conn.execute(
            "SELECT auto_enabled FROM viktor_listing_queue_sync_state WHERE id = 1"
        ).fetchone()
    return bool(row and row["auto_enabled"])
