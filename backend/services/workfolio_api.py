"""Server-side client for the GetWorkfolio API.

Documented operations (OpenAPI 1.0.0, base https://devbackend.getworkfolio.com):
employees, team, timesheets, screenshot, and appsAndWebsitesHistory.
The bearer token is read from the server environment and is never returned.
"""
from __future__ import annotations

import hashlib
import base64
import json
import logging
import random
import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor, TimeoutError as FutureTimeout
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlparse
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import requests
from urllib3.util import Timeout
from config import settings
from redis_cache import get_redis
from services.workfolio_service import format_min_to_hm, format_sec_to_hms, parse_time_to_min

PRODUCTIVITY_TTL = 300
TIMESHEET_TTL = 60
SUMMARY_STALE_SECONDS = 6 * 60 * 60
SCREENSHOT_TTL = 60
_CACHE_DIR = Path(__file__).resolve().parents[1] / ".cache" / "workfolio"
MAX_RANGE_DAYS = 31
MAX_APP_PAGES = 15
APP_PAGE_SIZE = 100
_RETRY_STATUS = {429, 500, 502, 503, 504}
_TRUSTED_IMAGE_HOSTS = (
    ".amazonaws.com",
    ".getworkfolio.com",
    ".workfolio.com",
    ".cloudfront.net",
)
_FULL_TEAM_ROLES = {"admin", "manager"}
_cache: dict[str, tuple[float, object]] = {}
_inflight: dict[str, Future] = {}
_refreshing: set[str] = set()
_refresh_generation = 0
_lock = threading.Lock()
_logger = logging.getLogger(__name__)
_MAX_CACHE_ENTRIES = 256
_MAX_CACHE_BYTES = 32 * 1024 * 1024
_cache_sizes: dict[str, int] = {}
_CACHE_WAIT_SECONDS = 65
_HTTP_CONCURRENCY = 4
_http_slots = threading.BoundedSemaphore(_HTTP_CONCURRENCY)
_sessions: list[requests.Session] = []
_session_lock = threading.Lock()
_cooldown_until = 0.0
_cooldown_lock = threading.Lock()
_redis_retry_at = 0.0


def _redis_client():
    return get_redis() if time.monotonic() >= _redis_retry_at else None


def _redis_failed() -> None:
    global _redis_retry_at
    _redis_retry_at = time.monotonic() + 60


def _shared_key(key: str) -> str:
    # Credentials identify the upstream account; never share data across token
    # or connection changes, and never put credentials or employee emails in keys.
    scope = f"{settings.WORKFOLIO_API_BASE_URL}:{settings.WORKFOLIO_API_TOKEN}:{key}"
    return "workfolio:v2:" + hashlib.sha256(scope.encode()).hexdigest()


def _payload_fresh(value, ttl: int) -> bool:
    if not isinstance(value, dict) or not value.get("source_fetched_at") or value.get("continuation"):
        return True
    try:
        fetched = datetime.fromisoformat(value["source_fetched_at"])
        return 0 <= (datetime.now(timezone.utc) - fetched).total_seconds() < ttl
    except (TypeError, ValueError):
        return False


def _remember(key: str, value, stamp: float | None = None, generation: int | None = None) -> None:
    try:
        size = len(json.dumps(value, default=str, ensure_ascii=False).encode("utf-8"))
    except (TypeError, ValueError, OverflowError):
        return
    with _lock:
        if generation is not None and generation != _refresh_generation:
            return
        for name in list(_cache_sizes):
            if name not in _cache:
                _cache_sizes.pop(name, None)
        _cache.pop(key, None)
        _cache_sizes.pop(key, None)
        if size > _MAX_CACHE_BYTES:
            return  # Return large complete results without retaining them.
        total = sum(_cache_sizes.values())
        while _cache and (len(_cache) >= _MAX_CACHE_ENTRIES or total + size > _MAX_CACHE_BYTES):
            oldest = min(_cache, key=lambda item: _cache[item][0])
            _cache.pop(oldest, None)
            total -= _cache_sizes.pop(oldest, 0)
        _cache[key] = (time.monotonic() if stamp is None else stamp, value)
        _cache_sizes[key] = size


def _shared_load(key: str, ttl: int, force: bool, loader):
    client = _redis_client()
    if client is None or not key.startswith(("custom_", "screenshots:")):
        return loader()
    cache_key = _shared_key(key) + ":data"
    requested_at = time.time()
    try:
        lease = client.lock(cache_key + ":lock", timeout=190, blocking_timeout=2)
        acquired = lease.acquire()
    except Exception:
        _redis_failed()
        return loader()
    if not acquired:
        raise WorkfolioApiError("Workfolio is loading in another worker; retry shortly", code="busy")
    try:
        try:
            raw = client.get(cache_key)
            saved = json.loads(raw) if raw else None
        except Exception:
            _redis_failed()
            saved = None
        if isinstance(saved, dict) and isinstance(saved.get("cached_at"), (int, float)) and "value" in saved and 0 <= time.time() - saved["cached_at"] < ttl and _payload_fresh(saved["value"], ttl) and (not force or saved["cached_at"] >= requested_at):
            return saved["value"]
        generation = _refresh_generation
        value = loader()
        try:
            if generation == _refresh_generation:
                client.set(cache_key, json.dumps({"cached_at": time.time(), "value": value}), ex=ttl)
        except Exception:
            _redis_failed()
        return value
    finally:
        try:
            lease.release()
        except Exception:
            _redis_failed()


class WorkfolioApiError(Exception):
    def __init__(self, message: str, code: str = "unavailable"):
        super().__init__(message)
        self.code = code


class WorkfolioDateError(ValueError):
    pass


class WorkfolioAccessError(PermissionError):
    pass


def api_configured() -> bool:
    return bool(str(getattr(settings, "WORKFOLIO_API_TOKEN", "") or "").strip())


def clear_workfolio_api_cache() -> None:
    global _refresh_generation
    with _lock:
        _cache.clear()
        _cache_sizes.clear()
        # Existing callers must finish together. Do not strand or replace their
        # futures while a cache invalidation is in progress.
        _refreshing.clear()
        _refresh_generation += 1
    client = _redis_client()
    if client is not None:
        try:
            # Delete result entries only. Never remove active refresh leases,
            # provider slots, or resumable history checkpoints.
            batch = []
            for key in client.scan_iter(match="workfolio:v2:*:data", count=100):
                batch.append(key)
                if len(batch) >= 100:
                    client.delete(*batch)
                    batch.clear()
            if batch:
                client.delete(*batch)
        except Exception:
            _redis_failed()
    if _CACHE_DIR.exists():
        for path in _CACHE_DIR.glob("*.json"):
            try:
                path.unlink()
            except OSError:
                pass


def forget_workfolio_summary_memory() -> None:
    """Drop the in-process summary so the next read has to use the disk copy."""
    with _lock:
        keys = [key for key in _cache if key.startswith("productivity:")]
        for key in keys:
            _cache.pop(key, None)


def resolve_date_range(start_date: str | None, end_date: str | None) -> tuple[date, date]:
    today = datetime.now(timezone.utc).date()
    if not start_date and not end_date:
        start = today - timedelta(days=today.weekday())
        return start, start + timedelta(days=6)
    if not start_date or not end_date:
        raise WorkfolioDateError("start_date and end_date must be provided together")
    start = _parse_day(start_date, "start_date")
    end = _parse_day(end_date, "end_date")
    if end < start:
        raise WorkfolioDateError("end_date must be on or after start_date")
    if (end - start).days + 1 > MAX_RANGE_DAYS:
        raise WorkfolioDateError(f"Date range cannot exceed {MAX_RANGE_DAYS} days")
    return start, end


def parse_single_date(value: str | None) -> date:
    if not value:
        raise WorkfolioDateError("date must use YYYY-MM-DD")
    return _parse_day(value, "date")


def viewer_scope_email(viewer: dict | None) -> str | None:
    """None means the caller may see the whole team. A string limits them to that email."""
    if not viewer:
        return None
    role = str(viewer.get("role") or "").strip().lower()
    if role in _FULL_TEAM_ROLES:
        return None
    return str(viewer.get("email") or "").strip().lower()


def resolve_screenshot_email(viewer: dict, requested: str | None) -> str:
    limited = viewer_scope_email(viewer)
    chosen = _one_email(requested) if requested else ""
    if limited is None:
        if not chosen:
            raise WorkfolioDateError("Select an employee to view screenshots")
        return chosen
    if not limited:
        raise WorkfolioAccessError("Your account has no email address for Workfolio screenshots")
    if chosen and chosen != limited:
        raise WorkfolioAccessError("You can only view your own Workfolio screenshots")
    return limited


def scope_productivity(payload: dict, viewer: dict | None) -> dict:
    limited = viewer_scope_email(viewer)
    if limited is None:
        return payload
    employees = payload.get("employees") or {}
    viewer_name = str((viewer or {}).get("name") or "").strip().lower()
    kept = {}
    for key, employee in employees.items():
        email = str(employee.get("email") or "").strip().lower()
        name = str(employee.get("name") or key).strip().lower()
        if email and email == limited:
            kept[key] = employee
        elif not email and viewer_name and name == viewer_name:
            kept[key] = employee
    notice = None
    if not kept:
        if payload.get("source") == "api":
            notice = "No Workfolio employee record matches your account email."
        else:
            notice = "No spreadsheet row matches your account. Other employees stay hidden."
    return {
        **payload,
        "employees": kept,
        "scoped_to_self": True,
        "scope_notice": notice,
    }


def build_productivity(start: date, end: date, email: str | None, force_refresh: bool = False) -> dict:
    if email == "":
        return _empty_payload(start, end, "Your account has no email address for Workfolio data.")
    cache_key = f"productivity:v5:{start.isoformat()}:{end.isoformat()}:{email or '*'}"
    if not force_refresh:
        cached = _stored_summary(cache_key)
        if cached is not None:
            payload, age = cached
            if age >= PRODUCTIVITY_TTL:
                _schedule_summary_refresh(cache_key, start, end, email)
            return payload
    payload = _cached(cache_key, PRODUCTIVITY_TTL, force_refresh, lambda: _build_productivity(start, end, email, force_refresh))
    _write_summary_disk(cache_key, payload)
    return payload


def list_directory(viewer: dict | None) -> dict:
    limited = viewer_scope_email(viewer)
    if limited is not None and not limited:
        return {"available": api_configured(), "limitation": "Your account has no email address for Workfolio screenshots.", "employees": []}
    if not api_configured():
        return _sheet_directory(viewer, "Workfolio API token is not configured, so screenshots cannot be loaded.")
    try:
        directory = _cached("employees", PRODUCTIVITY_TTL, False, _load_employees)
    except WorkfolioApiError as exc:
        return _sheet_directory(viewer, f"Workfolio employees could not be loaded ({exc}). Screenshots are unavailable.")
    rows = []
    for person in directory:
        email = str(person.get("email") or "").strip().lower()
        if not email:
            continue
        if limited is not None and email != limited:
            continue
        rows.append({
            "name": str(person.get("displayName") or "").strip() or email,
            "email": email,
        })
    rows.sort(key=lambda row: row["name"].lower())
    return {"available": True, "limitation": None, "employees": rows}


def fetch_screenshot_page(email: str, day: date, offset: int = 0, limit: int = 24, force_refresh: bool = False,
                          raise_transient: bool = False) -> dict:
    email = _one_email(email)
    offset = max(0, int(offset))
    limit = min(48, max(1, int(limit)))
    base = {
        "available": False,
        "email": email,
        "date": day.isoformat(),
        "screenshots": [],
        "next_offset": None,
        "has_more": False,
        "limitation": None,
    }
    if not api_configured():
        base["limitation"] = (
            "Workfolio API token is not configured. Screenshots cannot be loaded "
            "until WORKFOLIO_API_TOKEN is set on the server."
        )
        return base
    cache_key = f"screenshots:v2:{email}:{day.isoformat()}:{offset}:{limit}"

    def load():
        return _load_screenshot_page(email, day, offset, limit, base)

    try:
        return _cached(cache_key, SCREENSHOT_TTL, force_refresh, load)
    except WorkfolioApiError as exc:
        if raise_transient and exc.code in {"busy", "rate_limited", "timeout", "unavailable"}:
            raise
        failed = dict(base)
        if exc.code == "not_found":
            failed["limitation"] = "The Workfolio API does not expose screenshots for this token."
        elif exc.code == "unauthorized":
            failed["limitation"] = "The Workfolio API rejected the server token, so screenshots cannot be loaded."
        else:
            failed["limitation"] = f"Workfolio screenshots could not be loaded ({exc})."
        return failed


def reporting_timezone(force_refresh: bool = False) -> str:
    def load():
        try:
            token_part = settings.WORKFOLIO_API_TOKEN.strip().split(".")[1]
            claims = json.loads(base64.urlsafe_b64decode(token_part + "=" * (-len(token_part) % 4)))
            organisation_id = claims["organisationId"]
        except (ValueError, IndexError, KeyError, TypeError) as exc:
            raise WorkfolioApiError("Workfolio token has no organisation identifier", code="config") from exc
        result = _request("/", {}, graphql={
            "query": "query GetOrgSettings($organisationId:String!){getOrganisationSettings(organisationId:$organisationId){featureName value}}",
            "variables": {"organisationId": organisation_id},
        })
        rows = (result.get("data") or {}).get("getOrganisationSettings") if isinstance(result, dict) else None
        value = next((row.get("value") for row in rows if isinstance(row, dict) and row.get("featureName") == "organisationTimezone"), None) if isinstance(rows, list) else None
        try:
            return ZoneInfo(value).key
        except (ValueError, TypeError, ZoneInfoNotFoundError) as exc:
            raise WorkfolioApiError("Workfolio organisation timezone is unavailable", code="bad_response") from exc
    return _cached("custom_reporting_timezone:v1", 3600, force_refresh, load)


def load_timesheets(start: date, end: date, email: str | None = None, force_refresh: bool = False) -> dict:
    time_zone = reporting_timezone(force_refresh)
    start_ms, end_ms = _bounds_ms(start, end, time_zone)
    def load():
        records = _timesheet_records(_get("/timesheets", {
            "email": email or None, "startDate": start_ms, "endDate": end_ms,
        }))
        return {"records": records, "source_fetched_at": datetime.now(timezone.utc).isoformat(), "reporting_timezone": time_zone}
    return _cached(f"custom_timesheets:v2:{time_zone}:{start}:{end}:{email or '*'}", TIMESHEET_TTL, force_refresh, load)


def _build_productivity(start: date, end: date, email: str | None, force_refresh: bool = False) -> dict:

    def load_directory():
        try:
            return _cached("custom_employees:v1", PRODUCTIVITY_TTL, force_refresh, _load_employees)
        except WorkfolioApiError:
            return []

    # Names and hours come from two independent calls. Running them together
    # keeps the table wait to the slower one instead of the sum of both.
    with ThreadPoolExecutor(max_workers=2) as pool:
        directory_future = pool.submit(load_directory)
        timesheets_future = pool.submit(load_timesheets, start, end, email, force_refresh)
        timesheets = timesheets_future.result()["records"]
        directory = directory_future.result()
    header_dates = _header_dates(start, end)
    by_email = {}
    for record in timesheets:
        record_email = str(record.get("email") or "").strip().lower()
        if record_email:
            by_email[record_email] = record
    people: dict[str, dict] = {}
    for person in directory:
        person_email = str(person.get("email") or "").strip().lower()
        if not person_email or (email and person_email != email):
            continue
        people[person_email] = {
            "name": str(person.get("displayName") or "").strip() or person_email,
            "email": person_email,
        }
    for record_email in by_email:
        if email and record_email != email:
            continue
        people.setdefault(record_email, {"name": record_email, "email": record_email})

    used_names: set[str] = set()
    employees = {}
    for person_email, person in sorted(people.items(), key=lambda item: item[1]["name"].lower()):
        record = by_email.get(person_email) or {}
        day_index = {}
        for day_row in record.get("dayWiseSummary") or []:
            if not isinstance(day_row, dict):
                continue
            day = _instant_date(day_row.get("date"))
            if day and start <= day <= end:
                day_index[day.isoformat()] = day_row
        days = []
        app_days = {}
        total_work = total_idle = days_worked = 0
        for header in header_dates:
            day_row = day_index.get(header["date"]) or {}
            # Live timesheets label the day total `workSec`. `workedSec` is only
            # the older fixture name; reading that key left every day cell blank.
            work_sec = _as_int(day_row.get("workSec") if "workSec" in day_row else day_row.get("workedSec"))
            idle_sec = _as_int(day_row.get("idleSec"))
            work_min = _sec_to_min(work_sec)
            idle_min = _sec_to_min(idle_sec)
            status = _day_status(
                work_min,
                _as_int(day_row.get("productiveSec")),
                _as_int(day_row.get("unproductiveSec")),
                day_row.get("dayType"),
            )
            days.append({
                **header,
                "work": format_sec_to_hms(work_sec),
                "workMin": work_min,
                "status": status,
                "idle": format_sec_to_hms(idle_sec),
                "idleMin": idle_min,
                "issue": "—",
            })
            if day_row:
                app_days[header["date"]] = {
                    "p": _sec_to_min(day_row.get("productiveSec")),
                    "n": _sec_to_min(day_row.get("neutralSec")),
                    "u": _sec_to_min(day_row.get("unproductiveSec")),
                    "apps": [],
                }
            total_work += work_min
            total_idle += idle_min
            if work_min > 0 or status == "Productive":
                days_worked += 1
        weekly = []
        summary = record.get("totalSummary") if isinstance(record.get("totalSummary"), dict) else {}
        # Workfolio can include the previous day in a single-day response.
        if any(not isinstance(row, dict) or (day := _instant_date(row.get("date"))) is None or not start <= day <= end
               for row in record.get("dayWiseSummary") or []):
            summary = {}
        p_min = _summary_or_sum(summary, "totalProductiveSec", app_days, "p")
        n_min = _summary_or_sum(summary, "totalNeutralSec", app_days, "n")
        u_min = _summary_or_sum(summary, "totalUnproductiveSec", app_days, "u")
        tracked = p_min + u_min
        if tracked > 0:
            score = round((p_min / tracked) * 100)
        elif total_work > 0:
            score = 95
        else:
            score = 0
        key = _unique_name(person["name"], person_email, used_names)
        employees[key] = {
            "name": person["name"],
            "email": person_email,
            "days": days,
            "appDays": app_days,
            "weeklyApps": weekly,
            "stats": {
                "totalWorkMin": total_work,
                "totalWorkHoursStr": format_min_to_hm(total_work),
                "totalIdleMin": total_idle,
                "totalIdleHoursStr": format_min_to_hm(total_idle),
                "daysWorked": days_worked,
                "score": score,
                "pMin": p_min,
                "nMin": n_min,
                "uMin": u_min,
                "pHoursStr": format_min_to_hm(p_min),
                "nHoursStr": format_min_to_hm(n_min),
                "uHoursStr": format_min_to_hm(u_min),
            },
        }
    period = _period_label(start, end)
    return {
        "title": f"WORKFOLIO DAILY PRODUCTIVITY | {period}",
        "period": period,
        "dates": header_dates,
        "employees": employees,
        "source": "api",
        "fallback_reason": None,
        "requested_start": start.isoformat(),
        "requested_end": end.isoformat(),
        "date_filter_applied": True,
        "apps_status": "deferred",
        "apps_notice": None,
        "scoped_to_self": bool(email),
        "scope_notice": None,
    }


def build_employee_apps(start: date, end: date, email: str, force_refresh: bool = False) -> dict:
    """App history for one person. Kept off the timesheet response so the table can render first."""
    target = _one_email(email)
    cache_key = f"apps:v2:{start.isoformat()}:{end.isoformat()}:{target}"
    return _cached(
        cache_key, PRODUCTIVITY_TTL, force_refresh,
        lambda: _build_employee_apps(start, end, target),
    )


def _build_employee_apps(start: date, end: date, email: str) -> dict:
    time_zone = reporting_timezone()
    start_ms, end_ms = _bounds_ms(start, end, time_zone)
    grouped, status, notice = _collect_apps(email, start_ms, end_ms, max_pages=4, time_zone=time_zone)
    app_days = {}
    for (record_email, day), entries in grouped.items():
        if record_email != email or not (start.isoformat() <= day <= end.isoformat()):
            continue
        app_days[day] = _group_apps(entries)
    return {
        "email": email,
        "appDays": app_days,
        "weeklyApps": _weekly_apps(app_days),
        "apps_status": status,
        "apps_notice": notice,
    }


def _collect_apps(email: str | None, start_ms: int, end_ms: int, max_pages: int = MAX_APP_PAGES, time_zone: str = "UTC") -> tuple[dict, str, str | None]:
    grouped: dict[tuple[str, str], list] = {}
    offset = 0
    seen = set()
    truncated = False
    try:
        for _ in range(max_pages):
            payload = _get("/appsAndWebsitesHistory", {
                "email": email or None,
                "startDate": start_ms,
                "endDate": end_ms,
                "limit": APP_PAGE_SIZE,
                "offset": offset,
            })
            records, next_offset, raw_page = _unwrap_apps(payload)
            for record in records:
                if not isinstance(record, dict):
                    continue
                record_email = str(record.get("email") or email or "").strip().lower()
                day = _instant_date(record.get("date"), time_zone)
                title = str(record.get("title") or record.get("windowTitle") or "").strip()
                if not record_email or not day or not title:
                    continue
                grouped.setdefault((record_email, day.isoformat()), []).append({
                    "app": title,
                    "durMin": _sec_to_min(record.get("totalSec")),
                    "cls": _classify(record.get("productivityStatus")),
                })
            if not records or next_offset is None:
                if raw_page and len(records) >= APP_PAGE_SIZE and next_offset is None:
                    truncated = True
                break
            if next_offset in seen or next_offset <= offset:
                break
            seen.add(offset)
            offset = next_offset
        else:
            truncated = True
    except WorkfolioApiError as exc:
        return {}, "unavailable", f"App and website history is unavailable ({exc}). Timesheet hours are still shown."
    notice = None
    status = "ok"
    if truncated:
        status = "partial"
        notice = "App and website history was paginated to the first pages returned by Workfolio. Timesheet totals are complete."
    elif not grouped:
        status = "empty"
        notice = None
    return grouped, status, notice


def _load_screenshot_page(email: str, day: date, offset: int, limit: int, base: dict) -> dict:
    start_ms, end_ms = _bounds_ms(day, day, reporting_timezone())
    payload = _get("/screenshot", {
        "email": email,
        "startDate": start_ms,
        "endDate": end_ms,
        "limit": limit,
        "offset": offset,
        "sortBy": "DESC",
    })
    rows, next_offset = _unwrap_screenshots(payload)
    shots = []
    skipped = 0
    for row in rows:
        if not isinstance(row, dict):
            continue
        image = _trusted_image_url(row.get("imageUrl"))
        if not image:
            skipped += 1
            continue
        captured = _instant_datetime(row.get("date"))
        shots.append({
            "email": str(row.get("email") or email).strip().lower(),
            "image_url": image,
            "app_title": str(row.get("appTitle") or "").strip(),
            "captured_at": captured.isoformat() if captured else None,
        })
    has_more = isinstance(next_offset, int) and next_offset > offset and len(rows) >= limit
    result = dict(base)
    result.update({
        "available": True,
        "screenshots": shots,
        "next_offset": next_offset if has_more else None,
        "has_more": has_more,
        "limitation": None,
        "skipped_untrusted": skipped,
    })
    return result


def _sheet_directory(viewer: dict | None, limitation: str) -> dict:
    from services.workfolio_service import fetch_workfolio_sheet

    try:
        sheet = scope_productivity(fetch_workfolio_sheet(force_refresh=False), viewer)
        employees = [
            {"name": employee.get("name") or key, "email": str(employee.get("email") or "").strip().lower()}
            for key, employee in (sheet.get("employees") or {}).items()
        ]
    except Exception:
        employees = []
    return {"available": False, "limitation": limitation, "employees": employees}


def _load_employees() -> list[dict]:
    payload = _get("/employees", {})
    if isinstance(payload, dict):
        # The live directory is `{userDetails, totalUserCount}`. Older fixtures
        # use `employees` or `data`.
        payload = (
            payload.get("userDetails")
            or payload.get("employees")
            or payload.get("data")
            or []
        )
    if not isinstance(payload, list):
        raise WorkfolioApiError("Workfolio employees response was not a list")
    return [row for row in payload if isinstance(row, dict)]


def _timesheet_records(payload) -> list[dict]:
    if isinstance(payload, list):
        return [row for row in payload if isinstance(row, dict)]
    if isinstance(payload, dict):
        if "email" in payload or "dayWiseSummary" in payload:
            return [payload]
        for key in ("timesheets", "data", "results"):
            if isinstance(payload.get(key), list):
                return [row for row in payload[key] if isinstance(row, dict)]
    raise WorkfolioApiError("Workfolio timesheets response could not be read")


def _unwrap_apps(payload) -> tuple[list, int | None, bool]:
    if isinstance(payload, dict):
        history = payload.get("appUsageHistory")
        if isinstance(history, list):
            return history, _offset(payload.get("nextOffset")), True
        if not payload or "appUsageHistory" in payload and history is None:
            return [], _offset(payload.get("nextOffset")), True
    if isinstance(payload, list):
        if payload and all(isinstance(item, dict) and "appUsageHistory" in item for item in payload):
            records = []
            next_offset = None
            for item in payload:
                records.extend(item.get("appUsageHistory") or [])
                parsed = _offset(item.get("nextOffset"))
                if parsed is not None:
                    next_offset = parsed
            return records, next_offset, True
        if payload and all(isinstance(item, dict) and ("title" in item or "windowTitle" in item) for item in payload):
            return payload, None, True
        return [], None, False
    return [], None, False


def _unwrap_screenshots(payload) -> tuple[list, int | None]:
    if isinstance(payload, dict):
        if isinstance(payload.get("screenshots"), list):
            return payload["screenshots"], _offset(payload.get("nextOffset"))
        if payload.get("imageUrl"):
            return [payload], _offset(payload.get("nextOffset"))
    if isinstance(payload, list):
        shots = []
        next_offset = None
        for item in payload:
            if not isinstance(item, dict):
                continue
            if isinstance(item.get("screenshots"), list):
                shots.extend(item["screenshots"])
                parsed = _offset(item.get("nextOffset"))
                if parsed is not None:
                    next_offset = parsed
            elif item.get("imageUrl"):
                shots.append(item)
        return shots, next_offset
    return [], None


@contextmanager
def _http_session():
    # Sessions are leased exclusively: requests.Session is not shared between
    # threads, while its keep-alive connections survive short-lived executors.
    if not _http_slots.acquire(timeout=2):
        raise WorkfolioApiError("Workfolio is busy; retry shortly", code="busy")
    lease = None
    session = None
    try:
        client = _redis_client()
        if client is not None:
            try:
                for slot in range(_HTTP_CONCURRENCY):
                    candidate = client.lock(_shared_key(f"http-slot:{slot}"), timeout=60, blocking=False)
                    if candidate.acquire(blocking=False):
                        lease = candidate
                        break
                if lease is None:
                    raise WorkfolioApiError("Workfolio is busy; retry shortly", code="busy")
            except WorkfolioApiError:
                raise
            except Exception:
                _redis_failed()
        with _session_lock:
            session = _sessions.pop() if _sessions else requests.Session()
        yield session
    finally:
        if session is not None:
            session.cookies.clear()
            with _session_lock:
                _sessions.append(session)
        if lease is not None:
            try:
                lease.release()
            except Exception:
                _redis_failed()
        _http_slots.release()


def _retry_delay(response, attempt: int) -> float:
    value = (getattr(response, "headers", None) or {}).get("Retry-After") if response is not None else None
    if value:
        try:
            return max(0, float(value))
        except (TypeError, ValueError):
            from email.utils import parsedate_to_datetime
            try:
                return max(0, parsedate_to_datetime(value).timestamp() - time.time())
            except (TypeError, ValueError, OverflowError):
                pass
    return 0.5 * 2 ** attempt + random.uniform(0, 0.25)


def retry_after_seconds() -> int:
    with _cooldown_lock:
        remaining = max(0, _cooldown_until - time.monotonic())
    client = _redis_client()
    if client is not None:
        try:
            until = client.get(_shared_key("cooldown"))
            if until:
                remaining = max(remaining, float(until) - time.time())
        except Exception:
            _redis_failed()
    return int(remaining + 0.999) if remaining > 0 else 0


def _get(path: str, params: dict):
    return _request(path, params)


def _request(path: str, params: dict, *, graphql: dict | None = None):
    global _cooldown_until
    token = str(getattr(settings, "WORKFOLIO_API_TOKEN", "") or "").strip()
    if not token:
        raise WorkfolioApiError("Workfolio API token is not configured", code="not_configured")
    base = str(getattr(settings, "WORKFOLIO_API_BASE_URL", "") or "").strip().rstrip("/")
    if not base.startswith("https://"):
        raise WorkfolioApiError("Workfolio API base URL must use HTTPS", code="config")
    query = {key: value for key, value in params.items() if value is not None and value != ""}
    headers = {
        "Authorization": token if graphql is not None else f"Bearer {token}",
        "Accept": "application/json",
        "User-Agent": "ProductManagementDashboard/1.0",
    }
    started = time.monotonic()
    deadline = started + 55
    response = None
    for attempt in range(2):
        cooldown = retry_after_seconds()
        if cooldown > 0:
            # Do not tie up workers waiting out a provider-wide rate limit.
            raise WorkfolioApiError("Workfolio rate limit is active; retry shortly", code="rate_limited")
        try:
            with _http_session() as session:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise WorkfolioApiError("Workfolio request deadline exceeded", code="timeout")
                request = session.post if graphql is not None else session.get
                body = {"json": graphql} if graphql is not None else {"params": query}
                response = request(f"{base}{path}", headers=headers, **body,
                                   timeout=Timeout(total=remaining, connect=min(5, remaining), read=min(25, remaining)))
        except requests.RequestException as exc:
            if attempt == 0 and time.monotonic() + 1 < deadline:
                time.sleep(_retry_delay(None, attempt))
                continue
            _logger.warning("Workfolio %s transport failure after %.3fs", path, time.monotonic() - started)
            raise WorkfolioApiError("Workfolio API request failed") from exc
        if response.status_code in _RETRY_STATUS:
            delay = _retry_delay(response, attempt)
            status = response.status_code
            if status == 429:
                with _cooldown_lock:
                    _cooldown_until = max(_cooldown_until, time.monotonic() + delay)
                client = _redis_client()
                if client is not None:
                    try:
                        client.set(_shared_key("cooldown"), str(time.time() + delay), ex=max(1, int(delay + 0.999)))
                    except Exception:
                        _redis_failed()
            if attempt == 0 and delay <= 2 and time.monotonic() + delay + 1 < deadline:
                response.close()
                time.sleep(delay)
                continue
        break
    if response is None:
        raise WorkfolioApiError("Workfolio API request failed")
    if response.status_code in (401, 403):
        detail = _safe_detail(response).lower()
        code = "unauthorized" if "unauthorized" in detail or response.status_code == 401 else "forbidden"
        response.close()
        raise WorkfolioApiError("Workfolio API rejected the token", code=code)
    if response.status_code == 404:
        response.close()
        raise WorkfolioApiError(f"Workfolio has no {path} endpoint", code="not_found")
    if response.status_code >= 400:
        detail = _safe_detail(response)
        message = f"Workfolio API returned {response.status_code}"
        if detail:
            message += f": {detail}"
        _logger.warning("Workfolio %s status=%s duration=%.3fs", path, response.status_code, time.monotonic() - started)
        response.close()
        raise WorkfolioApiError(message, code="rate_limited" if response.status_code == 429 else "bad_response")
    try:
        return response.json()
    except ValueError as exc:
        raise WorkfolioApiError("Workfolio API returned a non-JSON response") from exc
    finally:
        response.close()
        _logger.debug("Workfolio %s duration=%.3fs attempts=%s", path, time.monotonic() - started, attempt + 1)


def _summary_path(key: str) -> Path:
    digest = hashlib.sha256(key.encode()).hexdigest()
    return _CACHE_DIR / f"{digest}.json"


def _read_summary_disk(key: str):
    path = _summary_path(key)
    try:
        stored = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(stored, dict) or not isinstance(stored.get("payload"), dict):
        return None
    try:
        saved_at = float(stored.get("saved_at") or 0)
    except (TypeError, ValueError):
        return None
    age = time.time() - saved_at
    if age < 0 or age > SUMMARY_STALE_SECONDS:
        return None
    return stored["payload"], age


def _write_summary_disk(key: str, payload: dict) -> None:
    try:
        _CACHE_DIR.mkdir(parents=True, exist_ok=True)
        path = _summary_path(key)
        temporary = path.with_suffix(".tmp")
        temporary.write_text(
            json.dumps({"saved_at": time.time(), "payload": payload}),
            encoding="utf-8",
        )
        temporary.replace(path)
    except OSError:
        return


def _stored_summary(key: str):
    now = time.monotonic()
    with _lock:
        hit = _cache.get(key)
    if hit and 0 <= now - hit[0] < SUMMARY_STALE_SECONDS:
        return hit[1], now - hit[0]
    disk = _read_summary_disk(key)
    if disk is None:
        return None
    payload, age = disk
    _remember(key, payload, stamp=time.monotonic() - age)
    return payload, age


def _schedule_summary_refresh(key: str, start: date, end: date, email: str | None) -> None:
    with _lock:
        if key in _refreshing:
            return
        _refreshing.add(key)
        generation = _refresh_generation

    def run():
        try:
            payload = _build_productivity(start, end, email)
        except Exception:
            payload = None
        with _lock:
            current = generation == _refresh_generation
            _refreshing.discard(key)
        if current and payload is not None:
            _remember(key, payload, generation=generation)
            _write_summary_disk(key, payload)

    threading.Thread(target=run, name="workfolio-summary-refresh", daemon=True).start()


def _cached(key: str, ttl: int, force: bool, loader):
    original_key = key
    # Also separate the in-process cache when the connection changes at runtime.
    key = _shared_key(key) if key.startswith(("custom_", "screenshots:")) else key
    with _lock:
        hit = _cache.get(key)
        if not force and hit and 0 <= time.monotonic() - hit[0] < ttl and _payload_fresh(hit[1], ttl):
            return hit[1]
        future = _inflight.get(key)
        leader = future is None
        if leader:
            future = Future()
            _inflight[key] = future
        generation = _refresh_generation
    if not leader:
        try:
            return future.result(timeout=_CACHE_WAIT_SECONDS)
        except FutureTimeout as exc:
            raise WorkfolioApiError("Workfolio is still loading; retry shortly", code="busy") from exc
    try:
        value = _shared_load(original_key, ttl, force, loader)
        _remember(key, value, generation=generation)
    except BaseException as exc:
        future.set_exception(exc)
        raise
    else:
        future.set_result(value)
        return value
    finally:
        with _lock:
            if _inflight.get(key) is future:
                _inflight.pop(key, None)


def _parse_day(value: str, label: str) -> date:
    try:
        return datetime.strptime(str(value).strip(), "%Y-%m-%d").date()
    except ValueError as exc:
        raise WorkfolioDateError(f"{label} must use YYYY-MM-DD") from exc


def _one_email(value: str | None) -> str:
    email = str(value or "").strip().lower()
    if not email or "@" not in email or "," in email or any(ch.isspace() for ch in email) or len(email) > 200:
        raise WorkfolioDateError("email must be a single email address")
    return email


def _bounds_ms(start: date, end: date, time_zone: str = "UTC") -> tuple[int, int]:
    zone = ZoneInfo(time_zone)
    start_dt = datetime(start.year, start.month, start.day, tzinfo=zone)
    end_dt = datetime(end.year, end.month, end.day, 23, 59, 59, 999000, tzinfo=zone)
    return int(start_dt.timestamp() * 1000), int(end_dt.timestamp() * 1000)


def _header_dates(start: date, end: date) -> list[dict]:
    rows = []
    cursor = start
    while cursor <= end:
        rows.append({
            "date": cursor.isoformat(),
            "displayDate": f"{cursor.strftime('%b')} {cursor.day}",
            "dayName": cursor.strftime("%a"),
            "fullDayName": cursor.strftime("%A"),
        })
        cursor += timedelta(days=1)
    return rows


def _empty_payload(start: date, end: date, notice: str) -> dict:
    period = _period_label(start, end)
    return {
        "title": f"WORKFOLIO DAILY PRODUCTIVITY | {period}",
        "period": period,
        "dates": _header_dates(start, end),
        "employees": {},
        "source": "api",
        "fallback_reason": None,
        "requested_start": start.isoformat(),
        "requested_end": end.isoformat(),
        "date_filter_applied": True,
        "apps_status": "empty",
        "apps_notice": None,
        "scoped_to_self": True,
        "scope_notice": notice,
    }


def _period_label(start: date, end: date) -> str:
    if start == end:
        return f"{start.strftime('%b')} {start.day}, {start.year}"
    if start.year == end.year and start.month == end.month:
        return f"{start.strftime('%b')} {start.day}–{end.day}, {start.year}"
    if start.year == end.year:
        return f"{start.strftime('%b')} {start.day} – {end.strftime('%b')} {end.day}, {start.year}"
    return f"{start.strftime('%b')} {start.day}, {start.year} – {end.strftime('%b')} {end.day}, {end.year}"


def _instant_date(value, time_zone: str = "UTC") -> date | None:
    parsed = _instant_datetime(value)
    return parsed.astimezone(ZoneInfo(time_zone)).date() if parsed else None


def _instant_datetime(value) -> datetime | None:
    if value is None or value == "":
        return None
    if isinstance(value, (int, float)) or (isinstance(value, str) and value.strip().isdigit()):
        number = float(value)
        seconds = number / 1000 if number > 10_000_000_000 else number
        try:
            return datetime.fromtimestamp(seconds, tz=timezone.utc)
        except (OverflowError, OSError, ValueError):
            return None
    text = str(value).strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _as_int(value) -> int:
    try:
        return int(float(value or 0))
    except (TypeError, ValueError):
        return 0


def _sec_to_min(value) -> int:
    if value is None or value == "":
        return 0
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return 0
        if any(mark in text for mark in ("h", "m", "s")):
            return max(0, parse_time_to_min(text))
        try:
            value = float(text)
        except ValueError:
            return max(0, parse_time_to_min(text))
    try:
        return max(0, round(float(value) / 60))
    except (TypeError, ValueError):
        return 0


def _classify(status) -> str:
    text = str(status or "").strip().lower()
    if "unproductive" in text:
        return "Unproductive"
    if "productive" in text:
        return "Productive"
    return "Neutral"


def _day_status(worked_min: int, productive_sec: int, unproductive_sec: int, day_type) -> str:
    if worked_min > 0:
        if unproductive_sec > productive_sec and unproductive_sec > 0:
            return "Unproductive"
        if productive_sec > 0 and productive_sec >= unproductive_sec:
            return "Productive"
        return "Neutral"
    label = str(day_type or "").strip().lower()
    if label in ("", "working", "present", "work"):
        return "Unsure"
    return label[:1].upper() + label[1:]


def _group_apps(entries: list[dict]) -> dict:
    merged: dict[str, dict] = {}
    for entry in entries:
        current = merged.get(entry["app"])
        if not current:
            merged[entry["app"]] = {**entry, "_clsMin": entry["durMin"]}
            continue
        if entry["durMin"] >= current["_clsMin"] and entry["cls"] != current["cls"]:
            current["cls"] = entry["cls"]
            current["_clsMin"] = entry["durMin"]
        current["durMin"] += entry["durMin"]
    apps = []
    for item in sorted(merged.values(), key=lambda row: row["durMin"], reverse=True):
        item.pop("_clsMin", None)
        item["dur"] = format_min_to_hm(item["durMin"])
        apps.append(item)
    return {
        "p": sum(item["durMin"] for item in apps if item["cls"] == "Productive"),
        "n": sum(item["durMin"] for item in apps if item["cls"] == "Neutral"),
        "u": sum(item["durMin"] for item in apps if item["cls"] == "Unproductive"),
        "apps": apps,
    }


def _weekly_apps(app_days: dict) -> list[dict]:
    flat = []
    for group in app_days.values():
        flat.extend(group.get("apps") or [])
    return _group_apps(flat)["apps"]


def _summary_or_sum(summary: dict, key: str, app_days: dict, field: str) -> int:
    if key in summary and summary.get(key) is not None:
        return _sec_to_min(summary.get(key))
    return sum(int(group.get(field) or 0) for group in app_days.values())


def _unique_name(name: str, email: str, used: set[str]) -> str:
    base = name or email or "Unknown"
    if base not in used:
        used.add(base)
        return base
    labeled = f"{base} ({email})" if email else base
    candidate = labeled
    index = 2
    while candidate in used:
        candidate = f"{labeled} {index}"
        index += 1
    used.add(candidate)
    return candidate


def _offset(value) -> int | None:
    if value is None or value == "":
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _trusted_image_url(value) -> str | None:
    text = str(value or "").strip()
    parsed = urlparse(text)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or not host:
        return None
    if host.endswith(_TRUSTED_IMAGE_HOSTS) or host in ("amazonaws.com", "getworkfolio.com", "workfolio.com"):
        return text
    return None


def _safe_detail(response) -> str:
    try:
        payload = response.json()
    except ValueError:
        return ""
    if not isinstance(payload, dict):
        return ""
    detail = payload.get("error") or payload.get("detail") or payload.get("message") or ""
    if not isinstance(detail, str):
        return ""
    if len(detail) > 180 or "bearer" in detail.lower() or "token" in detail.lower():
        return ""
    return detail.strip()
