"""Durable completion evidence shared by returns queues and SOP reporting."""
from __future__ import annotations

import json
from collections import defaultdict
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from zoneinfo import ZoneInfo

from config import settings
from database import get_db

TASK_KEY = "returns_exchanges"


def business_today() -> date:
    return datetime.now(ZoneInfo(settings.SOP_COMPLETION_TIMEZONE)).date()


def completion_day(value: str) -> str:
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("Completion timestamps must include a timezone")
    return parsed.astimezone(ZoneInfo(settings.SOP_COMPLETION_TIMEZONE)).date().isoformat()


def ensure_schema(conn) -> None:
    from services.sop_returns_workspace import ensure_schema as ensure_workspace_schema
    ensure_workspace_schema(conn)
    # Separate execute calls preserve the caller's transaction (executescript commits).
    conn.execute("""CREATE TABLE IF NOT EXISTS sop_work_completions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_key TEXT NOT NULL,
        source TEXT NOT NULL,
        source_id TEXT NOT NULL,
        work_type TEXT NOT NULL CHECK(work_type IN ('return', 'exchange')),
        completed_at TEXT NOT NULL,
        completed_day TEXT NOT NULL,
        timestamp_basis TEXT NOT NULL,
        processed_by_id INTEGER,
        processed_by_name TEXT,
        amount_minor INTEGER,
        currency TEXT,
        quantity INTEGER NOT NULL DEFAULT 1,
        order_number TEXT NOT NULL DEFAULT '',
        redo_return_id TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        active INTEGER NOT NULL DEFAULT 1,
        recorded_at TEXT NOT NULL,
        UNIQUE(task_key, source, source_id, work_type)
    )""")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_sop_completion_day ON sop_work_completions(task_key, completed_day)")
    conn.execute("""CREATE TABLE IF NOT EXISTS sop_completion_monitoring (
        task_key TEXT PRIMARY KEY, started_day TEXT NOT NULL
    )""")
    conn.execute("INSERT OR IGNORE INTO sop_completion_monitoring(task_key, started_day) VALUES (?, ?)",
                 (TASK_KEY, business_today().isoformat()))


def ensure_tables() -> None:
    with get_db(write=True) as conn:
        ensure_schema(conn)


def _minor(amount) -> int | None:
    if amount is None or amount == "":
        return None
    try:
        number = Decimal(str(amount))
    except InvalidOperation as exc:
        raise ValueError("Amount must be a finite number") from exc
    if not number.is_finite() or number < 0:
        raise ValueError("Amount must be finite and nonnegative")
    return int((number * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def record_completion(conn, *, source: str, source_id: str, work_type: str,
                      completed_at: str, amount=None, currency: str = "USD", quantity: int = 1,
                      order_number: str = "", processed_by_id: int | None = None,
                      processed_by_name: str | None = None, timestamp_basis: str = "resolved_at",
                      metadata: dict | None = None, redo_return_id: str | None = None,
                      task_key: str = TASK_KEY) -> dict:
    """Insert once inside the queue transaction; retries retain the original resolver."""
    if work_type not in {"return", "exchange"} or not source_id or not source:
        raise ValueError("A source identity and return/exchange type are required")
    if source == "manual":
        previous = conn.execute("SELECT work_type FROM sop_work_completions WHERE task_key=? AND source=? AND source_id=?",
                                (task_key, source, source_id)).fetchone()
        if previous and previous["work_type"] != work_type:
            raise ValueError("This manual case already has a completion with a different type")
    if int(quantity) != quantity or quantity < 0:
        raise ValueError("Quantity must be a nonnegative integer")
    money = _minor(amount)
    unit = str(currency or "").strip().upper()
    if money is not None and (len(unit) != 3 or not unit.isalpha()):
        raise ValueError("A three-letter currency is required for known amounts")
    day = completion_day(completed_at)
    conn.execute("""INSERT INTO sop_work_completions
        (task_key,source,source_id,work_type,completed_at,completed_day,timestamp_basis,
         processed_by_id,processed_by_name,amount_minor,currency,quantity,order_number,
         redo_return_id,metadata_json,recorded_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(task_key,source,source_id,work_type) DO NOTHING""",
        (task_key, source, source_id, work_type, completed_at, day, timestamp_basis,
         processed_by_id, processed_by_name, money, unit or None, quantity, order_number,
         redo_return_id, json.dumps(metadata or {}, ensure_ascii=False), datetime.now(timezone.utc).isoformat()))
    return dict(conn.execute("SELECT * FROM sop_work_completions WHERE task_key=? AND source=? AND source_id=? AND work_type=?",
                            (task_key, source, source_id, work_type)).fetchone())


def _redo_money(raw: dict, key: str) -> tuple[int | None, str | None]:
    value = (raw.get("totals") or {}).get(key) or {}
    value = value.get("amount") or {}
    if not isinstance(value, dict):
        return None, None
    unit = value.get("currency")
    try:
        money = _minor(value.get("amount"))
    except ValueError:
        return None, unit
    return (money, unit) if unit else (None, None)


def _redo_quantity(items: list[dict]) -> tuple[int, bool]:
    known = 0
    unknown = not items
    for item in items:
        try:
            quantity = Decimal(str(item.get("quantity")))
            if not quantity.is_finite() or quantity < 0 or quantity != quantity.to_integral_value():
                raise ValueError("Invalid quantity")
            known += int(quantity)
        except (InvalidOperation, ValueError, TypeError, AttributeError):
            unknown = True
    return known, unknown


def redo_completion_records(raw: dict) -> list[dict]:
    """Project verified Redo return payloads; legacy order snapshots are not events."""
    if raw.get("status") != "complete" or not raw.get("id") or not isinstance(raw.get("order"), dict):
        return []
    timestamp = raw.get("updatedAt") or raw.get("updated_at")
    try:
        completion_day(timestamp or "")
    except (ValueError, TypeError, AttributeError):
        return []
    methods = set(raw.get("compensationMethods") or [])
    types = []
    if "exchange" in methods:
        types.append("exchange")
    if methods.intersection({"refund", "store_credit"}) or not types:
        types.append("return")
    records = []
    for kind in types:
        keys = ["exchange"] if kind == "exchange" else [
            key for method, key in (("refund", "refund"), ("store_credit", "storeCredit")) if method in methods
        ]
        if not keys:
            keys = ["refund", "storeCredit"]
        parts = [_redo_money(raw, key) for key in keys]
        units = {unit for money, unit in parts if money is not None}
        money = sum(part[0] for part in parts) if parts and all(part[0] is not None for part in parts) and len(units) == 1 else None
        unit = next(iter(units)) if len(units) == 1 else None
        items = (raw.get("exchange") or {}).get("items", []) if kind == "exchange" else raw.get("items", [])
        if len(types) > 1 and kind == "return":
            items = [item for item in items if (item.get("refund") or {}).get("type") in {"refund", "store_credit"}]
        quantity, quantity_unknown = _redo_quantity(items)
        records.append(dict(source="redo", source_id=str(raw["id"]), work_type=kind,
            completed_at=timestamp, amount=Decimal(money) / 100 if money is not None else None,
            currency=unit or "", quantity=quantity, order_number=str(raw["order"].get("name") or ""),
            timestamp_basis="source_updated_at", redo_return_id=str(raw["id"]),
            metadata={"compensation_methods": sorted(methods), "date_estimated": True,
                      "quantity_unknown": quantity_unknown,
                      "items": [{"sku": item.get("sku"), "quantity": item.get("quantity")} for item in items]}))
    return records


def ingest_redo_returns(conn, returns: list[dict]) -> int:
    """Called in the sync transaction, before source caches can be replaced."""
    ensure_schema(conn)
    inserted = 0
    for raw in returns:
        if not isinstance(raw, dict) or not raw.get("id") or "status" not in raw:
            continue
        source_id = str(raw["id"])
        records = redo_completion_records(raw)
        if raw.get("status") != "complete":
            # A reopened queue case does not undo the work already recorded.
            # Its current status belongs to the queue, not the completion audit.
            continue
        first = conn.execute("SELECT completed_at,timestamp_basis FROM sop_work_completions WHERE task_key=? AND source='redo' AND source_id=? ORDER BY recorded_at,id LIMIT 1",
                             (TASK_KEY, source_id)).fetchone()
        if records:
            types = [record["work_type"] for record in records]
            placeholders = ",".join("?" for _ in types)
            conn.execute(f"UPDATE sop_work_completions SET active=0 WHERE task_key=? AND source='redo' AND source_id=? AND work_type NOT IN ({placeholders}) AND active<>0",
                         (TASK_KEY, source_id, *types))
        for record in records:
            if first:
                # A later type correction must not move the original work day.
                record["completed_at"] = first["completed_at"]
                record["timestamp_basis"] = first["timestamp_basis"]
            before = conn.total_changes
            record_completion(conn, **record)
            inserted += conn.total_changes - before
            conn.execute("UPDATE sop_work_completions SET active=1 WHERE task_key=? AND source='redo' AND source_id=? AND work_type=? AND active<>1",
                         (TASK_KEY, source_id, record["work_type"]))
    return inserted


def sync_redo_completions(conn=None) -> int:
    """Idempotent catch-up from the local cache, without any external requests."""
    if conn is None:
        with get_db(write=True) as session:
            return sync_redo_completions(session)
    ensure_schema(conn)
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='redo_return_orders'").fetchone():
        return 0
    payloads = []
    for row in conn.execute("SELECT raw_json FROM redo_return_orders WHERE raw_json IS NOT NULL"):
        try:
            payloads.append(json.loads(row["raw_json"]))
        except (ValueError, TypeError):
            continue
    return ingest_redo_returns(conn, payloads)


def _effective_records(conn, task_key: str = TASK_KEY) -> list[dict]:
    rows = [dict(row) for row in conn.execute("SELECT * FROM sop_work_completions WHERE task_key=?", (task_key,))]
    canonical = {}
    first_case = {}
    for row in sorted(rows, key=lambda value: (value["recorded_at"], value["id"])):
        identity = "redo:" + row["redo_return_id"] if row["redo_return_id"] else row["source"] + ":" + row["source_id"]
        first = first_case.setdefault(identity, (row["completed_at"], row["completed_day"], row["timestamp_basis"]))
        if not row["active"]:
            continue
        row["completion_key"] = identity
        # A linked case has one reporting day, even if its financial components
        # arrive later. Preserve each source timestamp in the untouched audit.
        row["source_completed_at"], row["source_completed_day"] = row["completed_at"], row["completed_day"]
        row["completed_at"], row["completed_day"], row["case_timestamp_basis"] = first
        canonical.setdefault((identity, row["work_type"]), row)
    return list(canonical.values())


def _source_health(conn) -> dict:
    exists = conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='redo_return_orders'").fetchone()
    latest = None
    if exists:
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(redo_return_orders)")}
        if "synced_at" in columns:
            latest = conn.execute("SELECT MAX(synced_at) FROM redo_return_orders").fetchone()[0]
        if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='redo_sync_state'").fetchone():
            state = conn.execute("SELECT value FROM redo_sync_state WHERE key='last_redo_sync_at'").fetchone()
            if state and state[0]:
                latest = state[0]
    stale = True
    if latest:
        try:
            moment = datetime.fromisoformat(latest.replace("Z", "+00:00"))
            if moment.tzinfo is None:
                moment = moment.replace(tzinfo=timezone.utc)
            age = (datetime.now(timezone.utc) - moment).total_seconds()
            stale = age < 0 or age > max(1, settings.SOP_COMPLETION_MAX_SOURCE_AGE_HOURS) * 3600
        except ValueError:
            pass
    return {"redo": {"available": bool(exists and latest), "last_synced_at": latest, "stale": stale}}


def _totals(records: list[dict]) -> dict:
    money: dict[str, int] = defaultdict(int)
    unpriced = 0
    for row in records:
        if row["amount_minor"] is None or not row["currency"]:
            unpriced += 1
        else:
            money[row["currency"]] += row["amount_minor"]
    unit = next(iter(money)) if len(money) == 1 else None
    return {"count": len({row.get("completion_key", row["source"] + ":" + row["source_id"]) for row in records}),
            "item_count": sum(row["quantity"] for row in records),
            "unknown_item_count": sum(bool(json.loads(row["metadata_json"]).get("quantity_unknown")) for row in records),
            "amount": money[unit] / 100 if unit and not unpriced else (0 if not records else None),
            "currency": unit, "by_currency": {unit: value / 100 for unit, value in sorted(money.items())},
            "unpriced_count": unpriced}


def _breakdown(records: list[dict]) -> dict:
    return {"returns": _totals([row for row in records if row["work_type"] == "return"]),
            "exchanges": _totals([row for row in records if row["work_type"] == "exchange"]),
            "total": _totals(records)}


def _people(records: list[dict]) -> list[dict]:
    grouped: dict[str, list[dict]] = defaultdict(list)
    for row in records:
        name = row["processed_by_name"] or ("Unattributed (Redo)" if row["source"] == "redo" else "Unattributed")
        grouped[name].append(row)
    return [{"name": name, **_breakdown(rows)} for name, rows in sorted(grouped.items())]


def _completion_breakdown(records: list[dict]) -> dict:
    groups = {"returns": [row for row in records if row["work_type"] == "return"],
              "exchanges": [row for row in records if row["work_type"] == "exchange"],
              "total": records}
    # Canonical case/type actions add across sources without changing case counts.
    return {key: {**_totals(rows), "completion_count": len(rows)} for key, rows in groups.items()}


def _source_breakdown(records: list[dict]) -> dict:
    return {source: _completion_breakdown([row for row in records if row["source"] == source])
            for source in ("redo", "manual")}


def build_completion_summary(records: list[dict], start: str, end: str) -> dict:
    if date.fromisoformat(start) > date.fromisoformat(end):
        raise ValueError("Start date must be on or before end date")
    rows = [row for row in records if start <= row["completed_day"] <= end]
    days: dict[str, list[dict]] = defaultdict(list)
    for row in rows:
        days[row["completed_day"]].append(row)
    warnings = []
    if any(row["timestamp_basis"] == "source_updated_at" or row.get("case_timestamp_basis") == "source_updated_at" for row in rows):
        warnings.append("Redo completion dates are estimates from its last update time; Redo does not provide the processing timestamp.")
    if any(not row["processed_by_name"] for row in rows):
        warnings.append("Unattributed records have no verified processing rep; the viewer and sync user are never credited.")
    if any(row["amount_minor"] is None for row in rows):
        warnings.append("Some completed records have no known value. Currency subtotals include only known values.")
    if any(json.loads(row["metadata_json"]).get("quantity_unknown") for row in rows):
        warnings.append("Some item quantities are unavailable; item counts include only known quantities.")
    if len({row.get("completion_key", (row["source"], row["source_id"])) for row in rows}) < len(rows):
        warnings.append("A mixed return and exchange counts once in Total and once in each applicable type.")
    if any(row.get("source_completed_day", row["completed_day"]) != row["completed_day"] for row in rows):
        warnings.append("Linked financial components use the first recorded case completion day; original source timestamps remain in the audit.")
    return {"start_date": start, "end_date": end, "timezone": settings.SOP_COMPLETION_TIMEZONE,
            "today": business_today().isoformat(), **_completion_breakdown(rows), "people": _people(rows),
            "by_source": _source_breakdown(rows),
            "days": [{"date": day, **_completion_breakdown(items), "people": _people(items),
                      "by_source": _source_breakdown(items)} for day, items in sorted(days.items(), reverse=True)],
            "warnings": warnings}


def get_completion_summary(start: str, end: str) -> dict:
    with get_db(write=True) as conn:
        sync_redo_completions(conn)
        report = build_completion_summary(_effective_records(conn), start, end)
        report["sources"] = _source_health(conn)
        _source_warnings(report)
        return report


def _source_warnings(report: dict) -> None:
    source = report["sources"]["redo"]
    if not source["available"]:
        report["warnings"].append("The Redo source has not been synced; completion totals may be incomplete.")
    elif source["stale"]:
        report["warnings"].append("The Redo source is stale; completion totals may be incomplete until the next sync.")
    report["warnings"].append("Manual history includes dashboard resolutions; older closed sheet rows without completion dates cannot be assigned to a day.")


def compliance_status(latest_day: str | None, today: date, *, frequency: str = "Daily",
                      started_day: str | None = None, critical_missed_days: int | None = None,
                      labels: dict | None = None) -> dict:
    """Generic calendar policy; today's unfinished interval is not a missed day."""
    labels = labels or {"good": settings.SOP_COMPLIANCE_GOOD_LABEL, "missing": settings.SOP_COMPLIANCE_MISSING_LABEL,
                        "critical": settings.SOP_COMPLIANCE_CRITICAL_LABEL, "unavailable": "Unavailable"}
    threshold = critical_missed_days if critical_missed_days is not None else settings.SOP_COMPLIANCE_CRITICAL_MISSED_DAYS
    interval = {"daily": 1, "weekly": 7, "monthly": 30}.get(frequency.strip().lower())
    base = {"last_completed_day": latest_day, "days_since_completion": None, "missed_days": 0}
    if interval is None:
        return {**base, "status": labels.get("unavailable", "Unavailable"), "level": "unavailable", "reason": "No scheduled completion policy for this frequency."}
    elapsed = (today - date.fromisoformat(latest_day)).days if latest_day else None
    if elapsed is not None and elapsed < 0:
        return {**base, "status": labels.get("unavailable", "Unavailable"), "level": "unavailable", "reason": "Latest completion is in the future."}
    missed = max(0, (elapsed - 1) // interval) if elapsed is not None else max(0, (today - date.fromisoformat(started_day or today.isoformat())).days // interval)
    level = "good" if elapsed is not None and elapsed < interval else "critical" if missed >= max(1, threshold) else "missing"
    reason = "Completed on schedule." if level == "good" else f"Completion is due; {missed} full scheduled interval(s) missed."
    return {**base, "status": labels[level], "level": level, "days_since_completion": elapsed, "missed_days": missed, "reason": reason}


def completion_week_data(start: str, end: str) -> dict:
    """Read completions already stored by the Redo sync.

    Opening SOP used to rescan every Redo payload and rewrite the completion
    rows inside a write transaction. That waits on whatever sync currently
    holds the database, and the sync already records these rows as it runs.
    """
    with get_db() as conn:
        if not conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='sop_work_completions'"
        ).fetchone():
            rows = []
            report = build_completion_summary(rows, start, end)
            report["sources"] = {"redo": {"available": False, "last_synced_at": None, "stale": True}}
            started = None
        else:
            rows = _effective_records(conn)
            report = build_completion_summary(rows, start, end)
            monitoring = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='sop_completion_monitoring'"
            ).fetchone()
            started_row = conn.execute(
                "SELECT started_day FROM sop_completion_monitoring WHERE task_key=?", (TASK_KEY,)
            ).fetchone() if monitoring else None
            started = started_row[0] if started_row else None
            report["sources"] = _source_health(conn)
        _source_warnings(report)
        today = business_today()
        past_days = [row["completed_day"] for row in rows if row["completed_day"] <= today.isoformat()]
        status = compliance_status(max(past_days) if past_days else None, today, started_day=started)
        if status["level"] != "good" and report["sources"]["redo"]["stale"]:
            status.update(status="Unavailable", level="unavailable", reason="Redo data is unavailable or stale; missed work cannot be determined reliably.")
    return {"daily": {day["date"]: day["total"]["count"] for day in report["days"]},
            "people": {person["name"]: person["total"]["count"] for person in report["people"]},
            "daily_people": {day["date"]: {person["name"]: person["total"]["count"] for person in day["people"]} for day in report["days"]},
            "ok": report["sources"]["redo"]["available"] or bool(rows),
            "partial": not report["sources"]["redo"]["available"] or report["sources"]["redo"]["stale"],
            "work_status": status["status"], "compliance": status,
            "completion_summary": report}
