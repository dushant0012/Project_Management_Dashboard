"""Page-owned review decisions, separate from imported Workfolio facts."""
from __future__ import annotations

import hashlib
import json
import math
from datetime import date, datetime, timedelta, timezone

from database import app_tables_exist, get_db, remember_app_tables

_TABLES = ("custom_page_workfolio_rules", "custom_page_workfolio_reviews", "custom_page_workfolio_history")
from services.custom_page_workfolio_source import fetch_workfolio_snapshot


DEFAULT_RULES = {
    "enabled": False,
    "daily_idle_minutes": None,
    "unproductive_minutes": None,
    "unproductive_percent": None,
    "recurrence_days": 3,
}
TRANSITIONS = {
    "flagged": {"flagged", "reviewed"},
    "reviewed": {"reviewed", "explained", "confirmed_issue"},
    "explained": {"explained", "follow_up_completed"},
    "confirmed_issue": {"confirmed_issue", "follow_up_completed"},
    "follow_up_completed": {"follow_up_completed"},
}


class ReviewConflict(ValueError):
    pass


def ensure_schema() -> None:
    if app_tables_exist(None, *_TABLES):
        return
    with get_db(write=True) as conn:
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS custom_page_workfolio_rules (
                page_id TEXT PRIMARY KEY REFERENCES custom_pages(id) ON DELETE CASCADE,
                rules_json TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                updated_by TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS custom_page_workfolio_reviews (
                page_id TEXT NOT NULL REFERENCES custom_pages(id) ON DELETE CASCADE,
                flag_key TEXT NOT NULL,
                flag_date TEXT NOT NULL,
                snapshot_json TEXT NOT NULL,
                review_json TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                PRIMARY KEY (page_id, flag_key)
            );
            CREATE INDEX IF NOT EXISTS idx_custom_workfolio_review_date
                ON custom_page_workfolio_reviews(page_id, flag_date);
            CREATE TABLE IF NOT EXISTS custom_page_workfolio_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                page_id TEXT NOT NULL REFERENCES custom_pages(id) ON DELETE CASCADE,
                flag_key TEXT,
                event_json TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_custom_workfolio_history_flag
                ON custom_page_workfolio_history(page_id, flag_key, id);
        """)
    remember_app_tables(None, *_TABLES)


def parse_range(start_date: str, end_date: str) -> tuple[date, date]:
    try:
        start, end = date.fromisoformat(start_date), date.fromisoformat(end_date)
    except (ValueError, TypeError):
        raise ValueError("Dates must use YYYY-MM-DD") from None
    if start.isoformat() != start_date or end.isoformat() != end_date:
        raise ValueError("Dates must use YYYY-MM-DD")
    if end < start or (end - start).days >= 92:
        raise ValueError("Select an ordered date range of at most 92 days")
    return start, end


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def get_rules(page_id: str) -> dict:
    ensure_schema()
    with get_db() as conn:
        row = conn.execute("SELECT * FROM custom_page_workfolio_rules WHERE page_id=?", (page_id,)).fetchone()
    if not row:
        return {**DEFAULT_RULES, "updated_at": None, "updated_by": None}
    return {**DEFAULT_RULES, **json.loads(row["rules_json"]), "updated_at": row["updated_at"], "updated_by": row["updated_by"]}


def save_rules(page_id: str, rules: dict, user: dict) -> dict:
    ensure_schema()
    stamp, actor = _now(), str(user.get("name") or user.get("email") or user["id"])
    with get_db(write=True) as conn:
        previous = conn.execute("SELECT rules_json FROM custom_page_workfolio_rules WHERE page_id=?", (page_id,)).fetchone()
        conn.execute("""INSERT INTO custom_page_workfolio_rules(page_id,rules_json,updated_at,updated_by)
            VALUES(?,?,?,?) ON CONFLICT(page_id) DO UPDATE SET
            rules_json=excluded.rules_json,updated_at=excluded.updated_at,updated_by=excluded.updated_by""",
            (page_id, json.dumps(rules), stamp, actor))
        conn.execute("INSERT INTO custom_page_workfolio_history(page_id,flag_key,event_json) VALUES(?,NULL,?)",
            (page_id, json.dumps({"kind": "rules", "before": json.loads(previous[0]) if previous else DEFAULT_RULES,
                                 "after": rules, "actor_id": user["id"], "actor_name": actor, "created_at": stamp})))
    return {**rules, "updated_at": stamp, "updated_by": actor}


def _minutes(value) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value) if math.isfinite(value) and 0 <= value <= 1440 else None


def _flag(email: str, name: str, day: str, kind: str, trigger: str, evidence: dict, rules: dict) -> dict:
    key = hashlib.sha256(f"{email}:{day}:{kind}".encode()).hexdigest()[:32]
    return {
        "flag_key": key, "employee_name": name, "employee_email": email, "date": day,
        "kind": kind, "trigger": trigger, "evidence": evidence,
        "rule_snapshot": {key: rules[key] for key in DEFAULT_RULES}, "active": True,
        "status": "flagged", "explanation": "", "assignee_id": None, "next_action": "",
        "updated_at": None, "updated_by": None, "history": [],
    }


def derive_flags(payloads: list[dict], rules: dict, start: date, end: date) -> tuple[list[dict], list[str]]:
    """Use valid dated daily totals only; incomplete data is a separate queue."""
    issues, flags, daily, seen = [], [], {}, set()
    for payload in payloads:
        source = str(payload.get("source") or "unknown")
        issues.extend(str(issue) for issue in payload.get("data_issues") or [])
        for employee in (payload.get("employees") or {}).values():
            name = str(employee.get("name") or "Unknown employee")
            email = str(employee.get("email") or "").strip().lower()
            if not email:
                issues.append(f"{name}: employee email is missing; review flags cannot be linked reliably.")
                continue
            app_days = employee.get("appDays") or {}
            for day in employee.get("days") or []:
                raw_day = str(day.get("date") or "")
                try:
                    actual_day = date.fromisoformat(raw_day)
                except ValueError:
                    issues.append(f"{name}: a source day has no valid calendar date.")
                    continue
                if actual_day.isoformat() != raw_day:
                    issues.append(f"{name}: a source date is not in YYYY-MM-DD format.")
                    continue
                if not start <= actual_day <= end:
                    continue
                identity = (email, raw_day)
                if identity in seen:
                    daily.pop(identity, None)
                    issues.append(f"{name}, {raw_day}: duplicate daily records need source review; no performance flag generated.")
                    continue
                seen.add(identity)
                issue = str(day.get("issue") or "").strip()
                if issue and issue.lower() not in {"—", "-", "none", "n/a"}:
                    issues.append(f"{name}, {raw_day}: {issue}")
                if day.get("data_status") in {"duplicate", "missing"}:
                    if not issue:
                        issues.append(f"{name}, {raw_day}: daily tracking is {day['data_status']}; no performance flag generated.")
                    continue
                app_day = app_days.get(raw_day)
                # Synthetic empty calendar cells are not imported attendance records.
                if not app_day and not day.get("workMin") and not day.get("idleMin"):
                    issues.append(f"{name}, {raw_day}: no daily tracking record returned; schedule or tracking status is unknown.")
                    continue
                worked, idle = _minutes(day.get("workMin")), _minutes(day.get("idleMin"))
                if worked is None or idle is None:
                    issues.append(f"{name}, {raw_day}: work or idle totals are missing, negative or invalid; no performance flag generated.")
                    continue
                if idle > worked:
                    issues.append(f"{name}, {raw_day}: idle time conflicts with recorded work time; no performance flag generated.")
                    continue
                categories = [_minutes((app_day or {}).get(key)) for key in ("p", "n", "u")]
                unproductive = pct = None
                if any(value is None for value in categories):
                    issues.append(f"{name}, {raw_day}: daily classifications are missing, negative or invalid; no unproductive flag generated.")
                else:
                    classified = sum(categories)
                    if classified > worked + 1 or classified > 1440:
                        issues.append(f"{name}, {raw_day}: classifications conflict with recorded work time; no unproductive flag generated.")
                    else:
                        unproductive = categories[2]
                        pct = unproductive / classified * 100 if classified else None
                daily[identity] = (name, {
                    "worked_minutes": worked, "idle_minutes": idle,
                    "unproductive_minutes": unproductive, "unproductive_percent": pct,
                    "occurrence_days": 1, "dates": [raw_day], "source": source,
                })
    if not rules["enabled"]:
        return flags, list(dict.fromkeys(issues))
    qualifying = {}
    for (email, day), (name, evidence) in sorted(daily.items()):
        idle_threshold = rules.get("daily_idle_minutes")
        if idle_threshold is not None and evidence["idle_minutes"] >= idle_threshold:
            flags.append(_flag(email, name, day, "daily_idle", f"Daily idle total ≥ {idle_threshold:g} minutes", evidence, rules))
        minutes, percent = rules.get("unproductive_minutes"), rules.get("unproductive_percent")
        unproductive_match = (minutes is not None or percent is not None) and evidence["unproductive_minutes"] is not None and evidence["unproductive_minutes"] > 0
        unproductive_match = unproductive_match and (minutes is None or evidence["unproductive_minutes"] >= minutes)
        unproductive_match = unproductive_match and (percent is None or evidence["unproductive_percent"] >= percent)
        if not unproductive_match:
            continue
        thresholds = []
        if minutes is not None:
            thresholds.append(f"≥ {minutes:g} minutes")
        if percent is not None:
            thresholds.append(f"≥ {percent:g}% of classified time")
        flags.append(_flag(email, name, day, "unproductive", "Daily unproductive total " + " and ".join(thresholds), evidence, rules))
        days = qualifying.setdefault(email, [])
        days.append(day)
        if len(days) >= rules["recurrence_days"]:
            repeated = {**evidence, "occurrence_days": len(days), "dates": list(days)}
            flags.append(_flag(email, name, day, "recurring", f"Unproductive daily rule met on {len(days)} days in selected range", repeated, rules))
    return flags, list(dict.fromkeys(issues))


def load_source(start: date, end: date, user: dict) -> list[dict]:
    payloads, cursor = [], start
    while cursor <= end:
        chunk_end = min(end, cursor + timedelta(days=30))
        payload = fetch_workfolio_snapshot(cursor, chunk_end)
        payloads.append(payload)
        cursor = chunk_end + timedelta(days=1)
    return payloads


def _saved_reviews(page_id: str, start: date, end: date, flag_key: str | None = None, include_history: bool = True) -> dict:
    params = (page_id, start.isoformat(), end.isoformat()) + ((flag_key,) if flag_key else ())
    with get_db() as conn:
        rows = conn.execute("SELECT * FROM custom_page_workfolio_reviews WHERE page_id=? AND flag_date BETWEEN ? AND ?"
                            + (" AND flag_key=?" if flag_key else ""), params).fetchall()
        history_rows = conn.execute("""SELECT h.id,h.flag_key,h.event_json FROM custom_page_workfolio_history h
            JOIN custom_page_workfolio_reviews r ON r.page_id=h.page_id AND r.flag_key=h.flag_key
            WHERE r.page_id=? AND r.flag_date BETWEEN ? AND ?"""
            + (" AND r.flag_key=?" if flag_key else "") + " ORDER BY h.id", params).fetchall() if include_history else []
    histories = {}
    for item in history_rows:
        histories.setdefault(item["flag_key"], []).append({**json.loads(item["event_json"]), "id": item["id"]})
    return {row["flag_key"]: {**json.loads(row["snapshot_json"]), **json.loads(row["review_json"]),
                             "updated_at": row["updated_at"], "history": histories.get(row["flag_key"], [])} for row in rows}


def reviews_for_range(page_id: str, start: date, end: date, user: dict, include_history: bool = True) -> dict:
    rules = get_rules(page_id)
    unavailable = False
    try:
        payloads = load_source(start, end, user)
    except Exception:
        unavailable = True
        payloads = []
    flags, issues = derive_flags(payloads, rules, start, end)
    if unavailable:
        issues.append("Workfolio daily data could not be loaded. New flags cannot be checked; saved review history is still available.")
    current = {flag["flag_key"]: flag for flag in flags}
    for key, saved in _saved_reviews(page_id, start, end, include_history=include_history).items():
        current[key] = {**saved, "active": None if unavailable else key in current}
    fetched = [payload.get("source_fetched_at") for payload in payloads]
    ages = [payload.get("cache_age_seconds") for payload in payloads]
    ttls = [payload.get("freshness_ttl_seconds") for payload in payloads]
    source_fetched_at = min(fetched) if fetched and all(isinstance(value, str) and value for value in fetched) else None
    return {
        "rules": rules, "flags": sorted(current.values(), key=lambda flag: (flag["date"], flag["employee_name"], flag["kind"]), reverse=True),
        "data_issues": issues, "start_date": start.isoformat(), "end_date": end.isoformat(),
        "source": "unavailable" if unavailable else ", ".join(dict.fromkeys(str(payload.get("source") or "unknown") for payload in payloads)),
        "source_fetched_at": source_fetched_at,
        "cache_age_seconds": max(ages) if ages and all(isinstance(value, (int, float)) and math.isfinite(value) and value >= 0 for value in ages) else None,
        "freshness_ttl_seconds": min(ttls) if ttls and all(isinstance(value, (int, float)) and math.isfinite(value) and value > 0 for value in ttls) else None,
        "source_stale": unavailable or not source_fetched_at or any(payload.get("source_stale") for payload in payloads),
        "limitation": ("Current daily data is unavailable; saved reviews are shown without checking current rules. " if unavailable else "")
                      + "Rules use daily totals, not continuous idle sessions. Flags require human review.",
    }


def review_summary_for_range(page_id: str, start: date, end: date, user: dict) -> dict:
    result = reviews_for_range(page_id, start, end, user, include_history=False)
    enabled = bool(result["rules"]["enabled"])
    known = enabled and result["source"] != "unavailable" or bool(result["flags"])
    by_employee = {}
    for flag in result["flags"]:
        email = str(flag.get("employee_email") or "").strip().lower()
        if flag["status"] not in {"explained", "follow_up_completed"} and email:
            by_employee[email] = by_employee.get(email, 0) + 1
    return {"enabled": enabled, "open_by_employee": by_employee if known else None,
            "open_flags": sum(by_employee.values()) if known else None,
            "employees_with_open_flags": len(by_employee) if known else None,
            "stale": bool(result["source_stale"]),
            **{key: result[key] for key in ("source_fetched_at", "cache_age_seconds", "freshness_ttl_seconds", "source_stale")}}


def save_review(page_id: str, flag_key: str, payload: dict, user: dict, allowed_owner_ids: set[int]) -> dict:
    start, end = parse_range(payload["start_date"], payload["end_date"])
    ensure_schema()
    with get_db() as conn:
        existing = conn.execute("SELECT * FROM custom_page_workfolio_reviews WHERE page_id=? AND flag_key=?", (page_id, flag_key)).fetchone()
    if existing:
        snapshot = json.loads(existing["snapshot_json"])
        if not start <= date.fromisoformat(snapshot["date"]) <= end:
            raise ValueError("Review date is outside the selected range")
    else:
        rules = get_rules(page_id)
        flags, _issues = derive_flags(load_source(start, end, user), rules, start, end)
        snapshot = next((flag for flag in flags if flag["flag_key"] == flag_key), None)
        if snapshot is None:
            raise LookupError("This flag is no longer present; refresh the review queue")
    status = payload["status"]
    explanation, next_action = payload["explanation"].strip(), payload["next_action"].strip()
    owner = payload.get("assignee_id")
    if owner is not None and owner not in allowed_owner_ids:
        raise ValueError("Select an active review owner available on this page")
    if status in {"explained", "confirmed_issue", "follow_up_completed"} and not explanation:
        raise ValueError("An explanation is required for this review outcome")
    if status == "confirmed_issue" and (owner is None or not next_action):
        raise ValueError("A confirmed issue needs an assigned owner and next action")
    stamp, actor = _now(), str(user.get("name") or user.get("email") or user["id"])
    with get_db(write=True) as conn:
        current = conn.execute("SELECT review_json,updated_at FROM custom_page_workfolio_reviews WHERE page_id=? AND flag_key=?", (page_id, flag_key)).fetchone()
        expected = payload.get("expected_updated_at")
        if (current["updated_at"] if current else None) != expected:
            raise ReviewConflict("Another reviewer updated this item. Refresh before saving.")
        previous = json.loads(current["review_json"])["status"] if current else "flagged"
        if status not in TRANSITIONS[previous]:
            raise ValueError(f"Cannot change {previous.replace('_', ' ')} directly to {status.replace('_', ' ')}")
        review = {"status": status, "explanation": explanation, "assignee_id": owner,
                  "next_action": next_action, "updated_by": actor}
        conn.execute("""INSERT INTO custom_page_workfolio_reviews(page_id,flag_key,flag_date,snapshot_json,review_json,updated_at)
            VALUES(?,?,?,?,?,?) ON CONFLICT(page_id,flag_key) DO UPDATE SET
            review_json=excluded.review_json,updated_at=excluded.updated_at""",
            (page_id, flag_key, snapshot["date"], json.dumps(snapshot), json.dumps(review), stamp))
        event = {"from_status": previous, "to_status": status, "explanation": explanation,
                 "assignee_id": owner, "next_action": next_action, "actor_id": int(user["id"]),
                 "actor_name": actor, "created_at": stamp}
        conn.execute("INSERT INTO custom_page_workfolio_history(page_id,flag_key,event_json) VALUES(?,?,?)",
                     (page_id, flag_key, json.dumps(event)))
    return {**_saved_reviews(page_id, start, end, flag_key=flag_key)[flag_key], "active": None if existing else True}
