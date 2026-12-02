"""Strict API-only Workfolio facts and resumable history for custom pages."""
from __future__ import annotations

import json
import hashlib
import math
import threading
import time
import uuid
from collections import OrderedDict, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone

from fastapi import HTTPException

from services import workfolio_api
from services.workfolio_service import format_min_to_hm, format_sec_to_hms

CUSTOM_TTL = 60
_JOB_TTL = 600
_jobs: OrderedDict[str, tuple[float, dict]] = OrderedDict()
_jobs_lock = threading.Lock()


class _AppPending(Exception):
    def __init__(self, state: dict):
        self.state = state


def _job_store(token: str, state: dict) -> None:
    encoded = json.dumps(state)
    if len(encoded.encode("utf-8")) > 8 * 1024 * 1024:
        raise workfolio_api.WorkfolioApiError("App history checkpoint is too large; select a shorter reporting range", code="too_large")
    with _jobs_lock:
        expired = [key for key, (until, _) in _jobs.items() if until <= time.monotonic()]
        for key in expired:
            _jobs.pop(key, None)
        while len(_jobs) >= 16:
            _jobs.popitem(last=False)
        _jobs[token] = (time.monotonic() + _JOB_TTL, state)
    client = workfolio_api._redis_client()
    if client is not None:
        try:
            client.set(f"workfolio:app-job:{token}", encoded, ex=_JOB_TTL)
        except Exception:
            workfolio_api._redis_failed()  # The bounded local copy still permits a same-worker retry.


def _job_read(token: str) -> dict:
    with _jobs_lock:
        hit = _jobs.get(token)
        state = hit[1] if hit and hit[0] > time.monotonic() else None
    if state is None:
        client = workfolio_api._redis_client()
        if client is not None:
            try:
                raw = client.get(f"workfolio:app-job:{token}")
                state = json.loads(raw) if raw else None
            except Exception:
                workfolio_api._redis_failed()
                state = None
    if not isinstance(state, dict) or not all(key in state for key in ("key", "rows", "offsets", "pages", "issues", "started_at", "offset")):
        raise HTTPException(status_code=409, detail="App-history load expired. Restart the load to verify current data.")
    # Each continuation is immutable so concurrent retries cannot append twice.
    return {**state, "rows": list(state["rows"]), "offsets": list(state["offsets"]),
            "pages": list(state["pages"]), "issues": list(state["issues"])}


def _job_delete(token: str) -> None:
    with _jobs_lock:
        _jobs.pop(token, None)
    client = workfolio_api._redis_client()
    if client is not None:
        try:
            client.delete(f"workfolio:app-job:{token}")
        except Exception:
            workfolio_api._redis_failed()


def require_workfolio_api() -> None:
    if not workfolio_api.api_configured():
        raise HTTPException(status_code=503, detail="Workfolio API is not configured on the server. Configure the Workfolio connection before using this data source.")


def _fetch(start: date, end: date, key: str, force: bool, loader) -> dict:
    require_workfolio_api()
    try:
        workfolio_api.resolve_date_range(start.isoformat(), end.isoformat())
        payload = workfolio_api._cached(key, CUSTOM_TTL, force, loader)
    except workfolio_api.WorkfolioDateError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except workfolio_api.WorkfolioApiError as exc:
        workfolio_api._logger.warning("Custom Workfolio source failed (%s): %s", exc.code, exc)
        if exc.code == "too_large":
            raise HTTPException(status_code=413, detail="App history is too large. Select a shorter reporting range; no records were changed.") from exc
        if exc.code in {"busy", "rate_limited", "timeout"}:
            retry_after = max(3, workfolio_api.retry_after_seconds())
            raise HTTPException(status_code=503, detail="Workfolio is busy or rate limited. Retry shortly; saved records are unchanged.", headers={"Retry-After": str(retry_after)}) from exc
        message = "Workfolio API rejected the server credentials." if exc.code == "unauthorized" else "Workfolio API data is unavailable."
        raise HTTPException(status_code=502, detail=f"{message} Check the server Workfolio connection and retry.") from exc
    fetched_at = datetime.fromisoformat(payload["source_fetched_at"])
    age = max(0, (datetime.now(timezone.utc) - fetched_at).total_seconds())
    return {**payload, "cache_age_seconds": round(age, 3), "source_stale": age >= CUSTOM_TTL,
            "freshness_ttl_seconds": CUSTOM_TTL}


def fetch_workfolio_snapshot(start: date, end: date, force_refresh: bool = False) -> dict:
    return _fetch(start, end, f"custom_productivity:v2:{start}:{end}", force_refresh,
                  lambda: _snapshot(start, end, force_refresh=force_refresh))


def fetch_workfolio_apps(start: date, end: date, email: str, force_refresh: bool = False, include_records: bool = False,
                         resumable: bool = False, continuation: str | None = None) -> dict:
    try:
        target = workfolio_api._one_email(email)
    except workfolio_api.WorkfolioDateError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    key = f"custom_apps:v4:{workfolio_api._shared_key('account')}:{start}:{end}:{target}:records={int(include_records)}"
    if not resumable:
        return _fetch(start, end, key, force_refresh, lambda: _apps(start, end, target, include_records=include_records))
    require_workfolio_api()
    try:
        workfolio_api.resolve_date_range(start.isoformat(), end.isoformat())
    except workfolio_api.WorkfolioDateError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    def load():
        state = _job_read(continuation) if continuation else {
            "key": key, "rows": [], "offset": 0, "offsets": [], "pages": [], "issues": [],
            "started_at": datetime.now(timezone.utc).isoformat()}
        if state["key"] != key:
            raise HTTPException(status_code=400, detail="App-history continuation does not match the requested employee and dates.")
        try:
            result = _apps(start, end, target, include_records=include_records, state=state, page_budget=3)
        except _AppPending as pending:
            token = uuid.uuid4().hex
            _job_store(token, pending.state)
            return {"email": target, "appDays": {}, "weeklyApps": [], "apps_status": "loading",
                    "apps_notice": "App history is loading; totals will appear when all pages are verified.",
                    "continuation": token, "records_loaded": len(pending.state["rows"]),
                    "source_fetched_at": pending.state["started_at"]}
        return result

    if continuation:
        # Concurrent retries of a checkpoint share the same result.
        result = _fetch(start, end, f"custom_app_batch:{key}:{continuation}", False, load)
    else:
        # A progress response must never occupy the complete-result cache.
        def complete_only():
            result = workfolio_api._cached(f"custom_app_start:{key}", 2, force_refresh, load)
            if result.get("continuation"):
                raise _AppPending(result)
            return result
        try:
            return _fetch(start, end, key, force_refresh, complete_only)
        except _AppPending as pending:
            return pending.state
    _job_delete(continuation)
    if not result.get("continuation"):
        # Publishing a complete history must not join a different initial load,
        # which may still be returning its first continuation checkpoint.
        workfolio_api._remember(workfolio_api._shared_key(key), result)
        try:
            workfolio_api._shared_load(key, CUSTOM_TTL, True, lambda: result)
        except workfolio_api.WorkfolioApiError:
            pass  # Cache contention must not discard a verified complete result.
    return result


def _seconds(value) -> float | None:
    if value is None or isinstance(value, bool) or isinstance(value, str) and not value.strip():
        return None
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return number if math.isfinite(number) and 0 <= number <= 86400 else None


def _minutes(value) -> float | None:
    seconds = _seconds(value)
    return None if seconds is None else seconds / 60


def _duration(minutes: float | None) -> str:
    return "—" if minutes is None else format_min_to_hm(round(minutes))


def _clock(value) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        instant = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        return instant.astimezone(timezone.utc) if instant.utcoffset() is not None else None
    except (ValueError, OverflowError):
        return None


def _sum_complete(values) -> float | None:
    values = list(values)
    return sum(values) if values and all(value is not None for value in values) else None


def _deduplicate(rows: list[dict]) -> tuple[list[dict], list[str], bool]:
    """Only identical stable IDs can be safely collapsed without interval semantics."""
    by_identity = defaultdict(list)
    for row in rows:
        stable_id = row.get("id") or row.get("_id")
        identity = ("id", str(stable_id)) if stable_id else ("record", json.dumps(row, sort_keys=True, default=str))
        by_identity[identity].append(row)
    kept, issues, ambiguous = [], [], False
    for identity, group in by_identity.items():
        if len(group) == 1:
            kept.extend(group)
        elif identity[0] == "id" and all(row == group[0] for row in group):
            kept.append(group[0])
            issues.append("Duplicate source record with the same ID was omitted.")
        else:
            ambiguous = True
            issues.append("Repeated or conflicting source records lack a verified identity; affected totals are unavailable.")
    return kept, issues, ambiguous


def _teams(directory: list[dict]) -> tuple[dict, list[dict], str, str | None]:
    memberships, catalog, recognized, incomplete = {}, {}, False, False
    for person in directory:
        email = str(person.get("email") or "").strip().lower()
        raw = person.get("team")
        if not isinstance(raw, list):
            incomplete = True
            continue
        recognized = True
        employee_teams = {}
        for team in raw:
            if not isinstance(team, dict) or not all(isinstance(team.get(key), str) and team[key].strip() for key in ("teamId", "teamName")):
                incomplete = True
                continue
            identity, name = team["teamId"].strip(), team["teamName"].strip()
            if identity in catalog and catalog[identity]["name"] != name:
                incomplete = True
                continue
            catalog[identity] = employee_teams[identity] = {"id": identity, "name": name}
        if email:
            memberships[email] = sorted(employee_teams.values(), key=lambda team: (team["name"].casefold(), team["id"]))
    notice = "Some employee team memberships are missing or invalid; team filters only include verified source memberships." if incomplete else None
    if not recognized:
        notice = "Workfolio did not return verified employee team memberships."
    return memberships, sorted(catalog.values(), key=lambda team: (team["name"].casefold(), team["id"])), "available" if recognized else "unavailable", notice


def _snapshot(start: date, end: date, force_refresh: bool = False) -> dict:
    with ThreadPoolExecutor(max_workers=2) as pool:
        directory_future = pool.submit(workfolio_api._cached, "custom_employees:v1", CUSTOM_TTL, force_refresh, workfolio_api._load_employees)
        sheets_future = pool.submit(workfolio_api.load_timesheets, start, end, None, force_refresh)
        timesheets = sheets_future.result()
        records, fetched_at = timesheets["records"], timesheets["source_fetched_at"]
        directory = directory_future.result()
    memberships, teams, team_status, team_notice = _teams(directory)
    people, records_by_day, source_issues = {}, defaultdict(list), []
    for person in directory:
        email = str(person.get("email") or "").strip().lower()
        if email:
            people[email] = str(person.get("displayName") or "").strip() or email
        else:
            source_issues.append("A directory employee has no email; their tracking records cannot be linked.")
    for record in records:
        email = str(record.get("email") or "").strip().lower()
        if not email:
            source_issues.append("A timesheet has no employee email; its daily records cannot be linked.")
            continue
        people.setdefault(email, email)
        raw_days = record.get("dayWiseSummary")
        if not isinstance(raw_days, list):
            source_issues.append(f"{people[email]}: daily timesheet records are missing or invalid.")
            continue
        for row in raw_days:
            day = workfolio_api._instant_date(row.get("date")) if isinstance(row, dict) else None
            if day is None:
                source_issues.append(f"{people[email]}: a daily timesheet record has an invalid date.")
            elif start <= day <= end:
                records_by_day[(email, day.isoformat())].append(row)
    if team_status == "available" and any(email not in memberships for email in people):
        team_notice = "Some employee team memberships are missing or invalid; team filters only include verified source memberships."
    headers, employees, used_names = workfolio_api._header_dates(start, end), {}, set()
    for email, name in sorted(people.items(), key=lambda item: item[1].lower()):
        days, app_days = [], {}
        for header in headers:
            rows, issues, ambiguous = _deduplicate(records_by_day[(email, header["date"])])
            duplicate = ambiguous or len(rows) > 1
            if duplicate:
                issues.append("Multiple employee/day records require source reconciliation; daily totals are unavailable.")
            row = rows[0] if len(rows) == 1 and not duplicate else None
            if row is None:
                issue = " ".join(dict.fromkeys(issues)) if duplicate else "No daily tracking record returned; schedule or tracking status is unknown."
                days.append({**header, "work": "—", "workMin": None, "idle": "—", "idleMin": None,
                             "clock_in_at": None, "clock_out_at": None,
                             "status": "Unsure", "issue": issue, "data_status": "duplicate" if duplicate else "missing"})
                continue
            clock_in, clock_out = _clock(row.get("in")), _clock(row.get("out"))
            if clock_in is not None and clock_out is not None and clock_out < clock_in:
                clock_out = None
                issues.append("Clock-out precedes clock-in; the clock-out boundary is unavailable pending source reconciliation.")
            raw_work = row.get("workSec") if "workSec" in row else row.get("workedSec")
            work, idle = _minutes(raw_work), _minutes(row.get("idleSec"))
            classified = {key: _minutes(row.get(raw)) for key, raw in (("p", "productiveSec"), ("n", "neutralSec"), ("u", "unproductiveSec"))}
            for label, value in (("Tracked time", work), ("Idle time", idle), ("Productive time", classified["p"]),
                                 ("Neutral time", classified["n"]), ("Unproductive time", classified["u"])):
                if value is None:
                    issues.append(f"{label} is missing, invalid or outside 0–24 hours.")
            if work is not None and idle is not None and idle > work:
                issues.append("Idle time exceeds tracked time; check source coverage or overlap.")
            total = _sum_complete(classified.values())
            if total is not None and (total > 1440 or work is not None and total > work + 1):
                issues.append("Classified app time conflicts with tracked time; check source coverage or overlap.")
            if work is None or any(value is None for value in classified.values()):
                status = "Unsure"
            else:
                status = workfolio_api._day_status(work, _seconds(row.get("productiveSec")) or 0,
                                                   _seconds(row.get("unproductiveSec")) or 0, row.get("dayType"))
            days.append({**header, "work": "—" if work is None else format_sec_to_hms(work * 60), "workMin": work,
                         "idle": "—" if idle is None else format_sec_to_hms(idle * 60), "idleMin": idle,
                         "clock_in_at": clock_in.isoformat() if clock_in is not None else None,
                         "clock_out_at": clock_out.isoformat() if clock_out is not None else None,
                         "status": status, "issue": " ".join(dict.fromkeys(issues)) or "—", "data_status": "recorded"})
            app_days[header["date"]] = {**classified, "apps": []}
        totals = {"totalWorkMin": _sum_complete(day["workMin"] for day in days),
                  "totalIdleMin": _sum_complete(day["idleMin"] for day in days),
                  **{f"{kind}Min": _sum_complete(app_days.get(day["date"], {}).get(kind) for day in days) for kind in ("p", "n", "u")}}
        stats = {**totals, "totalWorkHoursStr": _duration(totals["totalWorkMin"]), "totalIdleHoursStr": _duration(totals["totalIdleMin"]),
                 **{f"{kind}HoursStr": _duration(totals[f"{kind}Min"]) for kind in ("p", "n", "u")}}
        employees[workfolio_api._unique_name(name, email, used_names)] = {"name": name, "email": email, "teams": memberships.get(email, []), "days": days, "appDays": app_days,
                                                                         "weeklyApps": [], "stats": stats}
    period = workfolio_api._period_label(start, end)
    return {"title": f"WORKFOLIO DAILY PRODUCTIVITY | {period}", "period": period, "dates": headers, "employees": employees,
            "source": "api", "fallback_reason": None, "requested_start": start.isoformat(), "requested_end": end.isoformat(),
            "date_filter_applied": True, "apps_status": "deferred", "apps_notice": None, "scoped_to_self": False,
            "scope_notice": None, "teams": teams, "team_status": team_status, "team_notice": team_notice,
            "data_issues": list(dict.fromkeys(source_issues)), "source_fetched_at": fetched_at,
            "reporting_timezone": timesheets["reporting_timezone"]}


def _group_apps(entries: list[dict]) -> dict:
    grouped = defaultdict(list)
    for row in entries:
        grouped[(row["app"], row["cls"])].append(row["durMin"])
    apps = [{"app": title, "cls": cls, "durMin": _sum_complete(values)} for (title, cls), values in grouped.items()]
    apps.sort(key=lambda row: (row["durMin"] is None, -(row["durMin"] or 0), row["app"].lower()))
    for row in apps:
        row["dur"] = _duration(row["durMin"])
    return {**{key: _sum_complete(row["durMin"] for row in apps if row["cls"] == cls) if any(row["cls"] == cls for row in apps) else 0
               for key, cls in (("p", "Productive"), ("n", "Neutral"), ("u", "Unproductive"), ("unclassified", "Unclassified"))}, "apps": apps}


def _apps(start: date, end: date, email: str, include_records: bool = False, state: dict | None = None,
          page_budget: int = 500) -> dict:
    time_zone = workfolio_api.reporting_timezone()
    start_ms, end_ms = workfolio_api._bounds_ms(start, end, time_zone)
    resumable = state is not None
    deadline = time.monotonic() + (20 if resumable else 60)
    state = state or {"rows": [], "offset": 0, "offsets": [], "pages": [], "issues": [],
                      "started_at": datetime.now(timezone.utc).isoformat()}
    raw, offset, seen_offsets, seen_pages, issues = state["rows"], state["offset"], set(state["offsets"]), set(state["pages"]), state["issues"]
    page_count = 0
    while True:
        if len(seen_pages) >= 500 or len(raw) >= 50_000:
            raise workfolio_api.WorkfolioApiError("App history is too large; select a shorter reporting range", code="too_large")
        if page_count >= page_budget or time.monotonic() >= deadline:
            if not resumable:
                raise workfolio_api.WorkfolioApiError("App history exceeded its request budget; use resumable loading", code="timeout")
            raise _AppPending({**state, "rows": raw, "offset": offset, "offsets": list(seen_offsets),
                               "pages": list(seen_pages), "issues": issues})
        payload = workfolio_api._get("/appsAndWebsitesHistory", {"email": email, "startDate": start_ms, "endDate": end_ms,
                                                               "limit": workfolio_api.APP_PAGE_SIZE, "offset": offset})
        page_count += 1
        rows, next_offset, recognized = workfolio_api._unwrap_apps(payload)
        if not recognized and payload != []:
            if raw:
                issues.append("Workfolio rejected a later app-history page; available records are shown but coverage is incomplete.")
                break
            raise workfolio_api.WorkfolioApiError("Workfolio app history response could not be read")
        if rows:
            page_key = hashlib.sha256("\n".join(sorted(json.dumps(row, sort_keys=True, default=str) for row in rows)).encode()).hexdigest()
            if page_key in seen_pages:
                issues.append("App history repeated a page without new records; coverage is incomplete.")
                break
            seen_pages.add(page_key)
        raw.extend(rows)
        if not rows or next_offset is None:
            if len(rows) >= workfolio_api.APP_PAGE_SIZE:
                issues.append("App history may be incomplete because Workfolio returned a full page without a next offset.")
            elif not rows and next_offset is not None and next_offset > offset:
                issues.append("App history returned an empty page with a continuation offset; coverage is incomplete.")
            break
        if next_offset in seen_offsets or next_offset <= offset:
            issues.append("App history pagination repeated an offset; coverage is incomplete.")
            break
        seen_offsets.add(offset)
        offset = next_offset
    by_day, day_issues = defaultdict(list), defaultdict(list)
    for record in raw:
        if not isinstance(record, dict):
            issues.append("An app history record could not be read.")
            continue
        record_email = str(record.get("email") or email).strip().lower()
        day = workfolio_api._instant_date(record.get("date"), time_zone)
        if record_email != email:
            issues.append("An app history record belonged to a different employee and was omitted.")
            continue
        if day is None:
            issues.append("An app history record has an invalid date and cannot be placed in the selected period.")
            continue
        if start <= day <= end:
            by_day[day.isoformat()].append(record)
    app_days = {}
    for day, records in by_day.items():
        records, duplicates, ambiguous = _deduplicate(records)
        day_issues[day].extend(duplicates)
        entries, app_records = [], []
        for record in records:
            title = str(record.get("title") or record.get("windowTitle") or "").strip()
            if not title:
                day_issues[day].append("An app history record has no app or window title and was omitted.")
                continue
            duration = _minutes(record.get("totalSec"))
            if duration is None:
                day_issues[day].append(f"{title}: app duration is missing, invalid or outside 0–24 hours.")
            raw_class = str(record.get("productivityStatus") or "").strip().lower()
            cls = {"productive": "Productive", "unproductive": "Unproductive", "neutral": "Neutral"}.get(raw_class, "Unclassified")
            entry = {"app": title, "durMin": duration, "cls": cls}
            entries.append(entry)
            if include_records:
                value = record.get("date")
                numeric = not isinstance(value, bool) and (isinstance(value, (int, float)) or isinstance(value, str) and value.strip().isdigit())
                recorded_at = workfolio_api._instant_datetime(value) if numeric else _clock(value)
                if recorded_at is None:
                    day_issues[day].append("An app record's exact timestamp is missing or lacks a timezone; its recorded time is unavailable.")
                point = {**entry, "recorded_at": recorded_at.isoformat() if recorded_at is not None else None}
                identity = record.get("id") or record.get("_id")
                if isinstance(identity, (str, int)) and not isinstance(identity, bool) and str(identity).strip():
                    point["record_id"] = str(identity)
                app_records.append(point)
        group = _group_apps(entries)
        known_total = sum(row["durMin"] or 0 for row in group["apps"])
        if known_total > 1440:
            day_issues[day].append("Recorded app durations exceed 24 hours; overlap or conflicting records require source reconciliation.")
            group["apps"] = [{**row, "durMin": None, "dur": "—"} for row in group["apps"]]
        if ambiguous or known_total > 1440:
            group.update({kind: None for kind in ("p", "n", "u", "unclassified")})
        app_days[day] = {**group, "issues": list(dict.fromkeys(day_issues[day]))}
        if include_records:
            app_days[day]["records"] = sorted(app_records, key=lambda row: (row["recorded_at"] is None, row["recorded_at"] or "", row["app"]))
    all_issues = list(dict.fromkeys([*issues, *(f"{day}: {issue}" for day, messages in day_issues.items() for issue in messages)]))
    weekly = _group_apps([row for group in app_days.values() for row in group["apps"]])["apps"]
    return {"email": email, "appDays": app_days, "weeklyApps": weekly, "apps_status": "partial" if all_issues else "ok" if app_days else "empty",
            "apps_notice": " ".join(all_issues) or None, "data_issues": all_issues,
            "source_fetched_at": state["started_at"]}
