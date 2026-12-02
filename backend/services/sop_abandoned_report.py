"""Authenticated, read-only R07 reporting. Never expose checkout URLs or coupons."""
import json
import logging
import threading
from collections import Counter
from datetime import datetime, timedelta, timezone

from database import get_db
from services.sop_new_overview_store import ensure_store

SHEET_ID = "1z4HRe1U58Vfyq6D42c_8tBgqXuqzEmw5J9pv7DNHK9Y"
TAB_ID = 682003710
HEADERS = ["Date", "Checkout #", "Action 1", "Action 2", "Code", "Recovered", "Order #", "Recovered Date"]
_lock = threading.Lock()
logger = logging.getLogger(__name__)


def _date(value):
    value = str(value or "").strip()
    if not value:
        return ""
    for fmt in ("%Y-%m-%d", "%m-%d-%Y", "%m/%d/%Y", "%m/%d/%y", "%Y/%m/%d"):
        try:
            return datetime.strptime(value, fmt).date().isoformat()
        except ValueError:
            pass
    # Sheets may return an unformatted date serial.
    try:
        number = float(value)
        if 1 <= number <= 100000:
            return (datetime(1899, 12, 30) + timedelta(days=number)).date().isoformat()
    except (ValueError, OverflowError):
        pass
    return ""


def _opaque(value):
    # Match the source kit's identifiers so distinct-code counts stay compatible.
    hashed = 2166136261
    encoded = str(value).strip().upper().encode("utf-16-le")
    for offset in range(0, len(encoded), 2):
        hashed = ((hashed ^ int.from_bytes(encoded[offset:offset + 2], "little")) * 16777619) & 0xffffffff
    return format(hashed, "x")


def normalize(rows):
    headers = [str(v).strip().lower() for v in (rows[0] if rows else [])]
    if any(name.lower() not in headers for name in HEADERS):
        raise ValueError("Abandoned sheet headers have changed")
    indices = {name: headers.index(name.lower()) for name in HEADERS}
    records = {}
    source_rows = missing_checkout = conflicts = 0
    for row in rows[1:]:
        if not any(str(v or "").strip() for v in row):
            continue
        source_rows += 1
        def cell(name):
            index = indices[name]
            return str(row[index]).strip() if index < len(row) and row[index] is not None else ""
        checkout = cell("Checkout #")
        if not checkout:
            missing_checkout += 1
            continue
        first, followup = cell("Action 1"), cell("Action 2")
        code, order = cell("Code"), cell("Order #")
        rec = dict(id=checkout, date=_date(cell("Date")), codes=[_opaque(code)] if code else [],
                   orders=[_opaque(order)] if order else [], firstActions=[first] if first else [],
                   followupActions=[followup] if followup else [],
                   emailed=any(a.lower() == "email sent" for a in (first, followup)),
                   emailMarkers=sum(a.lower() == "email sent" for a in (first, followup)),
                   reported=cell("Recovered").lower() in {"yes", "recovered", "true"},
                   recoveredDate=_date(cell("Recovered Date")))
        old = records.get(checkout)
        if old:
            conflicts += bool(old["date"] and rec["date"] and old["date"] != rec["date"])
            old["date"] = min(filter(None, [old["date"], rec["date"]]), default="")
            old["recoveredDate"] = max(old["recoveredDate"], rec["recoveredDate"])
            for key in ("codes", "orders", "firstActions", "followupActions"):
                old[key] = list(dict.fromkeys(old[key] + rec[key]))
            old["emailed"] |= rec["emailed"]
            old["reported"] |= rec["reported"]
            old["emailMarkers"] = max(old["emailMarkers"], rec["emailMarkers"])
        else:
            records[checkout] = rec
    values = list(records.values())
    for rec in values:
        rec["recovered"] = bool(rec["reported"] and rec["orders"])
    uses = Counter(code for rec in values for code in rec["codes"])
    return {"records": values, "quality": {
        "sourceRows": source_rows, "duplicateRows": source_rows - missing_checkout - len(values),
        "missingCheckout": missing_checkout, "missingDates": sum(not r["date"] for r in values),
        "conflictingDates": conflicts,
        "reportedWithoutEvidence": sum(r["reported"] and not r["orders"] for r in values),
        "undatedRecoveries": sum(r["recovered"] and not r["recoveredDate"] for r in values),
        "reusedCodes": sum(n > 1 for n in uses.values()),
    }}


def read_complete_sheet():
    from services.sheets import _get_service
    service = _get_service()
    book = service.spreadsheets().get(spreadsheetId=SHEET_ID, fields="sheets.properties").execute(num_retries=1)
    tab = next(s["properties"] for s in book["sheets"] if s["properties"]["sheetId"] == TAB_ID)
    title = "'" + tab["title"].replace("'", "''") + "'"
    total = tab["gridProperties"]["rowCount"]
    rows = []
    # Explicit complete grid ranges; ignore C/D/G (including recovery URLs).
    for start in range(1, total + 1, 1000):
        end = min(start + 999, total)
        ranges = [f"{title}!A{start}:B{end}", f"{title}!E{start}:F{end}", f"{title}!H{start}:K{end}"]
        result = service.spreadsheets().values().batchGet(
            spreadsheetId=SHEET_ID, ranges=ranges, valueRenderOption="FORMATTED_VALUE"
        ).execute(num_retries=1)
        blocks = result.get("valueRanges", [])
        if len(blocks) != 3:
            raise ValueError("Incomplete Abandoned sheet response")
        for index in range(end - start + 1):
            row = []
            for block, width in zip(blocks, (2, 2, 4)):
                values = block.get("values", [])
                cells = values[index] if index < len(values) else []
                row.extend((cells + [""] * width)[:width])
            rows.append(row)
    return rows


def get_report(force=False):
    ensure_store()
    with _lock:
        with get_db() as conn:
            row = conn.execute("SELECT data_json FROM sop_new_overview_documents WHERE key='abandoned'").fetchone()
            previous = json.loads(row["data_json"]) if row else None
        now = datetime.now(timezone.utc)
        if not force and previous and previous.get("mode") == "Authenticated sheet sync":
            try:
                # Share near-simultaneous requests across viewers, while allowing
                # the dashboard's 15-second polling to see new Sheet contents.
                if (now - datetime.fromisoformat(previous["loadedAt"])).total_seconds() < 5:
                    return {"data": previous, "stale": False, "error": ""}
            except (ValueError, KeyError):
                pass
        try:
            data = normalize(read_complete_sheet())
            if not data["records"]:
                raise ValueError("Abandoned sheet returned no checkout records")
            data.update(loadedAt=datetime.now(timezone.utc).isoformat(), mode="Authenticated sheet sync")
            # Commit only after every batch succeeds. Do not merge deleted rows
            # from the old snapshot back into the authoritative sheet contents.
            with get_db(write=True) as conn:
                conn.execute("INSERT INTO sop_new_overview_documents(key,data_json) VALUES('abandoned',?) "
                             "ON CONFLICT(key) DO UPDATE SET data_json=excluded.data_json", (json.dumps(data),))
            return {"data": data, "stale": False, "error": ""}
        except Exception as exc:
            logger.warning("R07 sheet sync failed (%s)", type(exc).__name__)
            return {"data": previous, "stale": True,
                    "error": "Sheet sync failed. Showing the last saved data; these figures are not current. Retry Refresh from sheet."}
