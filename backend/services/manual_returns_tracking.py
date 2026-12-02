"""Manual sheet work queue with durable identities and authenticated completions."""
from __future__ import annotations

import hashlib
import json
import logging
import re
import threading
import uuid
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation
from urllib.parse import quote

from config import settings
from database import get_db
from services import sheets, sop_returns_tracking as tracking
from services.shopify_service import get_store_creds

logger = logging.getLogger(__name__)
_resolve_lock = threading.Lock()
TRACKING_HEADERS = (
    "CASE ID", "RESOLVED AT", "RESOLVED BY", "CASE TYPE", "AMOUNT", "CURRENCY",
    "QUANTITY", "REDO RETURN ID",
)
TERMINAL_STATUSES = {"done", "refunded", "resolved", "completed", "complete", "closed", "kept", "canceled - no response", "cancelled", "canceled", "rejected"}


class ManualReturnsError(ValueError):
    def __init__(self, message: str, status_code: int = 409):
        super().__init__(message)
        self.status_code = status_code


def validate_dates(start: str | None, end: str | None) -> tuple[str | None, str | None]:
    try:
        for value in (start, end):
            if value and (not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value) or date.fromisoformat(value).isoformat() != value):
                raise ValueError()
        if start and end and start > end:
            raise ValueError()
    except ValueError as exc:
        raise ManualReturnsError("Use valid YYYY-MM-DD dates with the start on or before the end.", 422) from exc
    return start, end


def _headers(raw: list[list]) -> dict[str, int]:
    headers: dict[str, int] = {}
    for index, value in enumerate(raw[0] if raw else []):
        name = str(value).strip().upper()
        if name and name in headers:
            raise ManualReturnsError(f"Manual Returns has duplicate {name} headers; correct the sheet before resolving.")
        if name:
            headers[name] = index
    for required in ("ORDER ID", "STATUS", "OWNER", "RETURN REASON"):
        if required not in headers:
            raise ManualReturnsError(f"Manual Returns is missing its {required} column.")
    return headers


def _value(row: list, headers: dict[str, int], name: str) -> str:
    index = headers.get(name)
    return str(row[index]).strip() if index is not None and index < len(row) else ""


def _revision(headers: list, row: list) -> str:
    # Include hidden cells, the header layout, and blank cells in the edit guard.
    return hashlib.sha256(json.dumps([headers, row], ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def _date(value: str) -> str:
    for fmt in ("%Y-%m-%d", "%m/%d/%Y", "%m-%d-%Y"):
        try:
            return datetime.strptime(value, fmt).date().isoformat()
        except ValueError:
            continue
    return ""


def _number(value: str) -> float | None:
    try:
        number = Decimal(value.replace(",", "").replace("$", ""))
        return float(number) if number.is_finite() and number >= 0 else None
    except (InvalidOperation, ValueError):
        return None


def _column(index: int) -> str:
    result = ""
    while index >= 0:
        result = chr(65 + index % 26) + result
        index = index // 26 - 1
    return result


def _read(spreadsheet_id: str, tab: str) -> list[list]:
    return sheets.read_sheet(spreadsheet_id, f"'{tab}'!A1:ZZ")


def read_intake_snapshot(spreadsheet_id: str, gid: int = 96362075) -> dict:
    """Read only the approved A:I intake columns; never prepare or edit the sheet.

    Use finite row batches up to the actual sheet bounds. Sheet row numbers are
    locators, not return identities. Existing resolution/write helpers stay separate.
    """
    if gid != 96362075:
        raise ManualReturnsError("Manual Returns must use the configured intake tab.", 422)
    # The general metadata helper can fall back to stale cached bounds after an
    # upstream error. An import must report that failure instead of declaring a
    # complete read of possibly outdated bounds.
    metadata = sheets._get_service().spreadsheets().get(
        spreadsheetId=spreadsheet_id,
        fields="sheets(properties(sheetId,title,gridProperties(rowCount)))",
    ).execute(num_retries=sheets.NUM_RETRIES).get("sheets", [])
    props = next((sheet.get("properties", {}) for sheet in metadata
                  if sheet.get("properties", {}).get("sheetId") == gid), None)
    if not props or props.get("title") != "MANUAL RETURNS":
        raise ManualReturnsError("MANUAL RETURNS tab is unavailable.")
    row_count = props.get("gridProperties", {}).get("rowCount")
    if not isinstance(row_count, int) or row_count < 1 or row_count > 100_000:
        raise ManualReturnsError("Manual Returns sheet bounds need review.")
    records, headers = [], []
    for start in range(1, row_count + 1, 1000):
        end = min(start + 999, row_count)
        values = sheets.read_sheet(spreadsheet_id, f"'MANUAL RETURNS'!A{start}:I{end}")
        if len(values) > end - start + 1:
            raise ManualReturnsError("Manual Returns returned an invalid range.")
        for offset, row in enumerate(values):
            number = start + offset
            if number == 1:
                headers = row
                _headers([headers])
            elif any(str(value).strip() for value in row):
                records.append({"sheet_row": number, "values": list(row[:9])})
    if not headers:
        raise ManualReturnsError("Manual Returns has no column headers.")
    return {"spreadsheet_id": spreadsheet_id, "gid": gid, "tab": "MANUAL RETURNS", "headers": headers, "rows": records}


def prepare_schema(spreadsheet_id: str, gid: int, tab: str, *, dry_run: bool = True) -> dict:
    """Document the original structure and append tracking fields after ALL data."""
    raw = _read(spreadsheet_id, tab)
    headers = _headers(raw)
    missing = [name for name in TRACKING_HEADERS if name not in headers]
    start = max((len(row) for row in raw), default=0)
    plan = {"spreadsheet_id": spreadsheet_id, "sheet_gid": gid, "sheet_name": tab,
            "original_headers": raw[0], "populated_rows": len(raw) - 1,
            "append_at": _column(start), "columns_added": missing, "dry_run": dry_run}
    if dry_run or not missing:
        return plan
    # The structure audit is committed before the first external mutation.
    with get_db(write=True) as conn:
        conn.execute("""CREATE TABLE IF NOT EXISTS manual_returns_structure_backups (
            id INTEGER PRIMARY KEY AUTOINCREMENT, spreadsheet_id TEXT NOT NULL,
            sheet_gid INTEGER NOT NULL, created_at TEXT NOT NULL, structure_json TEXT NOT NULL
        )""")
        conn.execute("INSERT INTO manual_returns_structure_backups(spreadsheet_id,sheet_gid,created_at,structure_json) VALUES (?,?,?,?)",
                     (spreadsheet_id, gid, datetime.now(timezone.utc).isoformat(), json.dumps(plan)))
    # Re-read to avoid overwriting a column added since the plan was made.
    if _read(spreadsheet_id, tab) != raw:
        raise ManualReturnsError("The sheet changed during preparation. Refresh and try again.")
    sheets.write_sheet(spreadsheet_id, f"'{tab}'!{_column(start)}1", [missing], value_input_option="RAW")
    return plan


def _store_links(stores: set[str]) -> dict[str, str]:
    links = {}
    for store in stores:
        if not store:
            continue
        try:
            creds = get_store_creds(store)
        except ValueError:
            continue
        domain = str(creds.get("shop_domain") or "").lower().strip()
        if re.fullmatch(r"[a-z0-9][a-z0-9-]*\.myshopify\.com", domain):
            links[store] = f"https://admin.shopify.com/store/{domain.split('.')[0]}/orders?query="
    return links


def _existing_completions(conn, spreadsheet_id: str) -> dict[str, dict]:
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sop_work_completions'").fetchone():
        return {}
    prefix = spreadsheet_id + ":"
    rows = conn.execute("SELECT * FROM sop_work_completions WHERE task_key=? AND source='manual' AND substr(source_id,1,?)=?",
                        (tracking.TASK_KEY, len(prefix), prefix))
    return {str(row["source_id"])[len(spreadsheet_id) + 1:]: dict(row) for row in rows}


def _redo_candidates(conn) -> dict[str, list[dict]]:
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='redo_return_orders'").fetchone():
        return {}
    candidates: dict[str, list[dict]] = {}
    for row in conn.execute("SELECT raw_json FROM redo_return_orders WHERE raw_json IS NOT NULL"):
        try:
            raw = json.loads(row["raw_json"])
        except (ValueError, TypeError):
            continue
        if not isinstance(raw, dict) or not raw.get("id") or not isinstance(raw.get("order"), dict):
            continue
        order = str(raw["order"].get("name") or "").strip().lstrip("#")
        if order:
            methods = set(raw.get("compensationMethods") or [])
            kinds = (["return"] if methods.intersection({"refund", "store_credit"}) else []) + (["exchange"] if "exchange" in methods else [])
            candidates.setdefault(order, []).append({"return_id": str(raw["id"]), "order_number": order,
                                                     "status": str(raw.get("status") or ""), "work_types": kinds})
    return candidates


def _items(raw: list[list], completions: dict[str, dict], candidates: dict[str, list[dict]], links: dict[str, str]) -> list[dict]:
    headers = _headers(raw)
    result = []
    seen_ids: set[str] = set()
    for sheet_row, row in enumerate(raw[1:], 2):
        if not any(str(value).strip() for value in row):
            continue
        case_id = _value(row, headers, "CASE ID")
        if case_id and case_id in seen_ids:
            raise ManualReturnsError("Duplicate CASE ID values found. Restore unique case IDs before resolving.")
        seen_ids.add(case_id)
        completion = completions.get(case_id)
        source_id = case_id or f"pending-{sheet_row}"
        order = _value(row, headers, "ORDER ID")
        store = _value(row, headers, "STORE")
        status = "resolved" if completion else _value(row, headers, "STATUS")
        resolved = bool(completion) or status.lower() in TERMINAL_STATUSES
        source_date = _value(row, headers, "DATE") or (str(row[0]).strip() if row else "")
        created = _date(source_date)
        amount = completion["amount_minor"] / 100 if completion and completion["amount_minor"] is not None else _number(_value(row, headers, "AMOUNT"))
        quantity = completion["quantity"] if completion else _number(_value(row, headers, "QUANTITY"))
        kind = completion["work_type"] if completion else _value(row, headers, "CASE TYPE").lower()
        currency = completion["currency"] if completion else _value(row, headers, "CURRENCY")
        resolved_at = completion["completed_at"] if completion else None
        resolved_by = completion["processed_by_name"] if completion else None
        meta = json.loads(completion["metadata_json"]) if completion else {}
        result.append({"source_id": source_id, "return_id": source_id, "revision": _revision(raw[0], row),
                       "sheet_row": sheet_row, "order_number": order, "order_id": order, "store": store,
                       "order_url": links[store] + quote(order.lstrip("#"), safe="") if order and store in links else None,
                       "order_link_reason": "" if order and store in links else "Order link unavailable: verify the order and its store in the source sheet.",
                       "date": created, "created_at": created, "return_date": created,
                       "owner": _value(row, headers, "OWNER"), "reason": _value(row, headers, "RETURN REASON"),
                       "status": status, "resolved": resolved, "is_resolved": resolved, "resolved_at": resolved_at, "resolved_by": resolved_by,
                       "type": kind if kind in {"return", "exchange"} else None, "return_type": kind,
                       "amount": amount, "currency": currency or None, "quantity": quantity,
                       "price": amount / quantity if amount is not None and quantity else None,
                       "sku": "", "style": "", "size": "", "product_name": "Manual return / exchange",
                       "customer_comment": _value(row, headers, "NOTES"),
                       "redo_candidates": candidates.get(order.lstrip("#"), []) if store.lower() == "tdo" else [],
                       "sheet_sync_pending": bool(meta.get("sheet_sync_pending"))})
    return result


def get_queue(spreadsheet_id: str, gid: int, tab: str, *, start_date: str | None = None,
              end_date: str | None = None, state: str = "active") -> dict:
    validate_dates(start_date, end_date)
    if state not in {"active", "resolved", "all"}:
        raise ManualReturnsError("State must be active, resolved, or all.", 422)
    raw = _read(spreadsheet_id, tab)
    headers = _headers(raw)
    with get_db() as conn:
        completions = _existing_completions(conn, spreadsheet_id)
        candidates = _redo_candidates(conn)
    links = _store_links({_value(row, headers, "STORE") for row in raw[1:]})
    items = _items(raw, completions, candidates, links)
    present = {item["source_id"] for item in items}
    for case_id, completion in completions.items():
        if case_id in present:
            continue
        metadata = json.loads(completion["metadata_json"])
        snapshot_headers = list(metadata.get("original_headers") or [])
        snapshot_row = list(metadata.get("original_row") or [])
        if not snapshot_headers or not snapshot_row:
            continue
        snapshot_indexes = _headers([snapshot_headers])
        if "CASE ID" not in snapshot_indexes:
            snapshot_headers.append("CASE ID")
        id_column = snapshot_indexes.get("CASE ID", len(snapshot_headers) - 1)
        snapshot_row += [""] * max(0, len(snapshot_headers) - len(snapshot_row))
        snapshot_row[id_column] = case_id
        archived = _items([snapshot_headers, snapshot_row], {case_id: completion}, {}, links)[0]
        archived.update(source_missing=True, sheet_row=None)
        items.append(archived)
    history_without_date = sum(item["resolved"] and not item["resolved_at"] for item in items)
    warnings = []
    if history_without_date:
        warnings.append(f"{history_without_date} historical closed cases have no verified completion date or processor and are excluded from daily totals.")
    if any(item["sheet_sync_pending"] for item in items):
        warnings.append("Some resolved cases are saved in the completion log but their sheet updates are pending. Retry sheet sync from history.")
    if any(item.get("source_missing") for item in items):
        warnings.append("Some source rows were removed from the sheet; their saved completion history is retained.")
    if any(not item["order_url"] for item in items):
        warnings.append("Some source rows have a missing or unrecognized store; their order links are unavailable until the source is corrected.")
    selected = []
    undated = 0
    for item in items:
        if state == "active" and item["resolved"] or state == "resolved" and not item["resolved"]:
            continue
        # History filters use processing time when known, otherwise original request date.
        day = tracking.completion_day(item["resolved_at"]) if item["resolved_at"] else item["date"]
        if (start_date or end_date) and not day:
            undated += 1
            continue
        if start_date and day < start_date or end_date and day > end_date:
            continue
        selected.append(item)
    if undated:
        warnings.append(f"{undated} undated rows are excluded by this date filter; use All time to review them.")
    by_currency: dict[str, Decimal] = {}
    unpriced = 0
    for item in selected:
        if item["amount"] is None or not item["currency"]:
            unpriced += 1
        else:
            unit = item["currency"]
            by_currency[unit] = by_currency.get(unit, Decimal(0)) + Decimal(str(item["amount"]))
    currency = next(iter(by_currency)) if len(by_currency) == 1 else None
    return {"items": selected, "total_items": len(selected), "total_orders": len({item["order_number"] for item in selected if item["order_number"]}),
            "total_amount": float(by_currency[currency]) if currency and not unpriced else (0 if not selected else None),
            "currency": currency, "by_currency": {key: float(value) for key, value in by_currency.items()}, "unpriced_count": unpriced,
            "start_date": start_date, "end_date": end_date,
            "sheet_url": f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit?gid={gid}#gid={gid}",
            "sheet_name": tab, "headers": raw[0],
            "timezone": settings.SOP_COMPLETION_TIMEZONE, "today": tracking.business_today().isoformat(), "warnings": warnings}


def _find_row(raw: list[list], source_id: str) -> tuple[int, list]:
    headers = _headers(raw)
    if source_id.startswith("pending-"):
        try:
            number = int(source_id.removeprefix("pending-"))
        except ValueError as exc:
            raise ManualReturnsError("Invalid manual case identity.", 422) from exc
        if 2 <= number <= len(raw):
            return number, raw[number - 1]
    else:
        matches = [(number, row) for number, row in enumerate(raw[1:], 2) if _value(row, headers, "CASE ID") == source_id]
        if len(matches) == 1:
            return matches[0]
    raise ManualReturnsError("This case moved or is no longer available. Refresh the queue.")


def _write_cells(spreadsheet_id: str, gid: int, sheet_row: int, headers: dict[str, int], values: dict[str, str]) -> None:
    requests = [{"updateCells": {"range": {"sheetId": gid, "startRowIndex": sheet_row - 1, "endRowIndex": sheet_row,
                 "startColumnIndex": headers[name], "endColumnIndex": headers[name] + 1},
                 "rows": [{"values": [{"userEnteredValue": {"stringValue": value}}]}], "fields": "userEnteredValue"}}
                for name, value in values.items()]
    sheets.batch_update(spreadsheet_id, requests, retry_on_error=False)


def _same_source(original_headers: list, original_row: list, current_headers: list, current_row: list) -> bool:
    if current_headers[:len(original_headers)] != original_headers:
        return False
    id_index = _headers([current_headers]).get("CASE ID")
    width = max(len(original_headers), len(original_row))
    return all(index == id_index or str(original_row[index] if index < len(original_row) else "") == str(current_row[index] if index < len(current_row) else "")
               for index in range(width))


def _sync_completion_to_sheet(spreadsheet_id: str, gid: int, tab: str, completion: dict) -> list[str]:
    metadata = json.loads(completion["metadata_json"])
    if not metadata.get("sheet_sync_pending"):
        return []
    case_id = completion["source_id"][len(spreadsheet_id) + 1:]
    try:
        current = _read(spreadsheet_id, tab)
        current_row, row = _find_row(current, case_id)
        headers = _headers(current)
        saved_headers = _headers([metadata["original_headers"]])
        for field in ("ORDER ID", "STORE"):
            if _value(row, headers, field) != _value(metadata["original_row"], saved_headers, field):
                raise ManualReturnsError("The source case's order or store changed after resolution. Restore its identity before retrying sheet sync.")
        fields = {
            "STATUS": "RESOLVED", "RESOLVED AT": completion["completed_at"], "RESOLVED BY": completion["processed_by_name"] or "",
            "CASE TYPE": completion["work_type"], "AMOUNT": str(Decimal(completion["amount_minor"]) / 100),
            "CURRENCY": completion["currency"], "QUANTITY": str(completion["quantity"]), "REDO RETURN ID": completion["redo_return_id"] or ""}
        _write_cells(spreadsheet_id, gid, current_row, headers, fields)
        confirmed = _read(spreadsheet_id, tab)
        _, confirmed_row = _find_row(confirmed, case_id)
        if any(_value(confirmed_row, _headers(confirmed), name) != value for name, value in fields.items()):
            raise ManualReturnsError("Sheet resolution changed before confirmation. Review the source and retry sheet sync.")
        metadata["sheet_sync_pending"] = False
        with get_db(write=True) as conn:
            conn.execute("UPDATE sop_work_completions SET metadata_json=? WHERE id=?", (json.dumps(metadata), completion["id"]))
        completion["metadata_json"] = json.dumps(metadata)
        return []
    except Exception:
        logger.exception("Manual completion saved; source sheet synchronization pending for %s", case_id)
        return ["Resolved and saved to the completion log. The source sheet could not be updated; retry sheet sync from history."]


def retry_sheet_sync(spreadsheet_id: str, gid: int, tab: str, source_id: str) -> dict:
    with get_db() as conn:
        completion = _existing_completions(conn, spreadsheet_id).get(source_id)
    if not completion:
        raise ManualReturnsError("No saved completion exists for this case.", 404)
    warnings = _sync_completion_to_sheet(spreadsheet_id, gid, tab, completion)
    return {"ok": True, "already_resolved": True, "warnings": warnings}


def resolve_case(spreadsheet_id: str, gid: int, tab: str, source_id: str, payload: dict, user: dict, *, can_review_redo: bool = True) -> dict:
    """The ledger commits first; a failed sheet status update cannot lose completion evidence."""
    with _resolve_lock:
        raw = _read(spreadsheet_id, tab)
        headers = _headers(raw)
        tracking.ensure_tables()
        with get_db() as conn:
            existing = _existing_completions(conn, spreadsheet_id)
            candidates = _redo_candidates(conn)
        previous = next((item for item in existing.values() if
                         (item["source_id"] == f"{spreadsheet_id}:{source_id}" or
                          (json.loads(item["metadata_json"]).get("request_source_id") == source_id and
                           json.loads(item["metadata_json"]).get("revision") == payload["revision"]))), None)
        if previous:
            warnings = _sync_completion_to_sheet(spreadsheet_id, gid, tab, previous)
            return {"ok": True, "already_resolved": True, "warnings": warnings}
        sheet_row, row = _find_row(raw, source_id)
        if _revision(raw[0], row) != payload["revision"]:
            raise ManualReturnsError("This case changed in the sheet. Refresh and review it before resolving.")
        if _value(row, headers, "STATUS").lower() in TERMINAL_STATUSES:
            raise ManualReturnsError("This historical case is already closed; its original completion date is unknown.")
        order = _value(row, headers, "ORDER ID")
        store = _value(row, headers, "STORE")
        possible = candidates.get(order.lstrip("#"), []) if store.lower() == "tdo" else []
        if not store:
            raise ManualReturnsError("Set the case's store in the source sheet before resolving so duplicate returns can be checked.", 422)
        if possible and not can_review_redo:
            raise ManualReturnsError("A representative with Redo access must review possible duplicate returns before this case can be resolved.", 403)
        linked_id = str(payload.get("redo_return_id") or "").strip() or None
        if linked_id and linked_id not in {item["return_id"] for item in possible}:
            raise ManualReturnsError("Choose a matching Redo return for this verified store and order.", 422)
        if linked_id:
            kinds = next(item for item in possible if item["return_id"] == linked_id).get("work_types", [])
            if kinds and payload["work_type"] not in kinds:
                raise ManualReturnsError("The case type must match the linked Redo return to avoid counting its value twice.", 422)
        if possible and not linked_id and not payload.get("separate_manual_case"):
            raise ManualReturnsError("This order also has Redo returns. Link the matching return or confirm this is a separate manual case.", 422)
        if not order:
            raise ManualReturnsError("Add a valid order ID to the source before resolving.", 422)
        original_headers, original_row = list(raw[0]), list(row)
        if not all(name in headers for name in TRACKING_HEADERS):
            prepare_schema(spreadsheet_id, gid, tab, dry_run=False)
        already_resolved = False
        # SQLite's writer reservation serializes identity assignment across application
        # workers. Keep the reservation until both the UUID and audit record exist.
        with get_db(write=True) as conn:
            current = _read(spreadsheet_id, tab)
            headers = _headers(current)
            sheet_row, row = _find_row(current, source_id)
            case_id = _value(row, headers, "CASE ID")
            prior = conn.execute("SELECT * FROM sop_work_completions WHERE task_key=? AND source='manual' AND source_id=?",
                                 (tracking.TASK_KEY, f"{spreadsheet_id}:{case_id}")).fetchone() if case_id else None
            if prior:
                completion = dict(prior)
                previous_request = json.loads(completion["metadata_json"])
                if source_id.startswith("pending-") and (
                    previous_request.get("request_source_id") != source_id or previous_request.get("revision") != payload["revision"]
                ):
                    raise ManualReturnsError("This row now belongs to another resolved case. Refresh the queue.")
                already_resolved = True
            else:
                if not _same_source(original_headers, original_row, current[0], row):
                    raise ManualReturnsError("The case changed while preparing tracking. Refresh and try again.")
                if not case_id:
                    case_id = str(uuid.uuid4())
                    _write_cells(spreadsheet_id, gid, sheet_row, headers, {"CASE ID": case_id})
                    verified = _read(spreadsheet_id, tab)
                    _, verified_row = _find_row(verified, case_id)
                    if not _same_source(original_headers, original_row, verified[0], verified_row):
                        raise ManualReturnsError("The sheet changed while assigning its case ID. Review the source before resolving.")
                tracking.sync_redo_completions(conn)
                if linked_id and conn.execute("SELECT 1 FROM sop_work_completions WHERE task_key=? AND source='manual' AND redo_return_id=? AND work_type=? AND active=1",
                                              (tracking.TASK_KEY, linked_id, payload["work_type"])).fetchone():
                    raise ManualReturnsError("This Redo return is already linked to a resolved manual case. Review its history.")
                metadata = {"spreadsheet_id": spreadsheet_id, "sheet_gid": gid, "sheet_row": sheet_row,
                            "request_source_id": source_id, "revision": payload["revision"],
                            "original_headers": original_headers, "original_row": original_row,
                            "separate_manual_case": bool(payload.get("separate_manual_case")), "sheet_sync_pending": True}
                completion = tracking.record_completion(conn, source="manual", source_id=f"{spreadsheet_id}:{case_id}",
                    work_type=payload["work_type"], completed_at=datetime.now(timezone.utc).isoformat(), amount=payload["amount"],
                    currency=payload["currency"], quantity=payload["quantity"], order_number=order,
                    processed_by_id=user["id"], processed_by_name=str(user.get("name") or user.get("email") or f"User {user['id']}"),
                    metadata=metadata, redo_return_id=linked_id)
        warnings = _sync_completion_to_sheet(spreadsheet_id, gid, tab, completion)
        return {"ok": True, "already_resolved": already_resolved, "warnings": warnings}
