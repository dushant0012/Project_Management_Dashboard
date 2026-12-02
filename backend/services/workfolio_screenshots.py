"""Discover new Workfolio screenshots, classify them, and retain only alerts."""

from __future__ import annotations

import hashlib
import math
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit

import requests

from config import settings
from database import get_db
from services.workfolio_api import api_configured, fetch_screenshot_page, list_directory
from services.workfolio_productivity_rules import (
    active_rule_snapshot,
    effective_rules,
    ensure_schema as ensure_rules_schema,
)
from services.workfolio_screenshot_vision import ViktorRateLimitError, classify_screenshots

_IMAGE_TYPES = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
}
_MAX_IMAGE_BYTES = 15 * 1024 * 1024
_POLL_WORKERS = 5
_POLL_OVERLAP = timedelta(minutes=15)
_schema_ready: set[str] = set()
_schema_lock = threading.Lock()


class _MonitoringStopped(RuntimeError):
    pass


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def private_root() -> Path:
    return Path(settings.DB_PATH).resolve().parent / "private" / "workfolio-screenshots"


def ensure_dirs() -> None:
    private_root().mkdir(parents=True, exist_ok=True)


def ensure_schema() -> None:
    path = str(Path(settings.DB_PATH).resolve())
    if path in _schema_ready:
        return
    with _schema_lock:
        if path in _schema_ready:
            return
        ensure_rules_schema()
        with get_db() as conn:
            columns = {row["name"] for row in conn.execute("PRAGMA table_info(workfolio_screenshot_verdicts)")}
            tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='workfolio_screenshot_scan_state'")}
            indexes = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='index' AND name IN ('idx_workfolio_alert_lookup','idx_workfolio_pending')")}
            state = conn.execute("SELECT 1 FROM workfolio_screenshot_scan_state WHERE key='monitoring_enabled'").fetchone() if tables else None
            missing_days = conn.execute("SELECT 1 FROM workfolio_screenshot_verdicts WHERE capture_day='' AND COALESCE(captured_at,analyzed_at)!='' LIMIT 1").fetchone() if {"capture_day", "captured_at", "analyzed_at"}.issubset(columns) else None
        required = {"employee_email", "captured_at", "capture_day", "source_image_url", "status", "attempts",
                    "last_error", "created_at", "matched_rule_id", "matched_rule_scope", "matched_rule_value"}
        if not required.issubset(columns) or len(indexes) != 2 or state is None or missing_days:
            _migrate_schema()
        _schema_ready.add(path)


def _migrate_schema() -> None:
    """Create the queue/verdict schema and upgrade the earlier inbox schema."""
    with get_db(write=True) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS workfolio_screenshot_verdicts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                file_hash TEXT NOT NULL UNIQUE,
                filename TEXT NOT NULL DEFAULT '',
                analyzed_at TEXT NOT NULL DEFAULT '',
                hour_start TEXT NOT NULL,
                classification TEXT NOT NULL DEFAULT 'pending',
                app TEXT NOT NULL DEFAULT '',
                reason TEXT NOT NULL DEFAULT '',
                image_url TEXT NOT NULL DEFAULT '',
                employee_email TEXT NOT NULL DEFAULT '',
                captured_at TEXT,
                capture_day TEXT NOT NULL DEFAULT '',
                source_image_url TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'pending',
                attempts INTEGER NOT NULL DEFAULT 0,
                last_error TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT '',
                matched_rule_id INTEGER,
                matched_rule_scope TEXT NOT NULL DEFAULT '',
                matched_rule_value TEXT NOT NULL DEFAULT ''
            )
            """
        )
        existing = {
            row["name"] for row in conn.execute("PRAGMA table_info(workfolio_screenshot_verdicts)").fetchall()
        }
        additions = {
            "employee_email": "TEXT NOT NULL DEFAULT ''",
            "captured_at": "TEXT",
            "capture_day": "TEXT NOT NULL DEFAULT ''",
            "source_image_url": "TEXT NOT NULL DEFAULT ''",
            "status": "TEXT NOT NULL DEFAULT 'done'",
            "attempts": "INTEGER NOT NULL DEFAULT 0",
            "last_error": "TEXT NOT NULL DEFAULT ''",
            "created_at": "TEXT NOT NULL DEFAULT ''",
            "matched_rule_id": "INTEGER",
            "matched_rule_scope": "TEXT NOT NULL DEFAULT ''",
            "matched_rule_value": "TEXT NOT NULL DEFAULT ''",
        }
        for column, definition in additions.items():
            if column not in existing:
                conn.execute(f"ALTER TABLE workfolio_screenshot_verdicts ADD COLUMN {column} {definition}")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS workfolio_screenshot_scan_state (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            )
            """
        )
        default_state = conn.execute(
            "INSERT OR IGNORE INTO workfolio_screenshot_scan_state(key, value) "
            "VALUES ('monitoring_enabled', '0')"
        )
        if default_state.rowcount:
            conn.execute(
                "UPDATE workfolio_screenshot_verdicts "
                "SET status = 'discarded', source_image_url = '', last_error = '' "
                "WHERE status IN ('pending', 'failed')"
            )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_workfolio_alert_lookup "
            "ON workfolio_screenshot_verdicts(employee_email, capture_day, classification, status)"
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_workfolio_pending "
            "ON workfolio_screenshot_verdicts(status, attempts, captured_at)"
        )
        conn.execute(
            "UPDATE workfolio_screenshot_verdicts "
            "SET capture_day = substr(COALESCE(captured_at, analyzed_at), 1, 10) "
            "WHERE capture_day = ''"
        )


def get_monitoring_state() -> dict:
    ensure_dirs()
    ensure_schema()
    with get_db() as conn:
        rows = conn.execute(
            "SELECT key, value FROM workfolio_screenshot_scan_state "
            "WHERE key IN ('monitoring_enabled', 'activated_at', 'last_poll_at')"
        ).fetchall()
    state = {row["key"]: row["value"] for row in rows}
    return {
        "enabled": state.get("monitoring_enabled") == "1",
        "activated_at": state.get("activated_at"),
        "last_poll_at": state.get("last_poll_at"),
    }


def set_monitoring_enabled(enabled: bool) -> dict:
    """Globally start from now, or stop and retire every queued screenshot."""
    ensure_dirs()
    ensure_schema()
    now = _utc_now().isoformat()
    with get_db(write=True) as conn:
        rows = conn.execute(
            "SELECT key, value FROM workfolio_screenshot_scan_state "
            "WHERE key IN ('monitoring_enabled', 'activated_at', 'last_poll_at')"
        ).fetchall()
        state = {row["key"]: row["value"] for row in rows}
        was_enabled = state.get("monitoring_enabled") == "1"
        if enabled and not was_enabled:
            conn.executemany(
                """
                INSERT INTO workfolio_screenshot_scan_state(key, value) VALUES (?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value
                """,
                (("monitoring_enabled", "1"), ("activated_at", now), ("last_poll_at", now)),
            )
            state.update(monitoring_enabled="1", activated_at=now, last_poll_at=now)
        elif not enabled:
            conn.execute(
                """
                INSERT INTO workfolio_screenshot_scan_state(key, value) VALUES ('monitoring_enabled', '0')
                ON CONFLICT(key) DO UPDATE SET value = '0'
                """
            )
            conn.execute(
                """
                UPDATE workfolio_screenshot_verdicts
                SET status = 'discarded', source_image_url = '', last_error = ''
                WHERE status IN ('pending', 'failed')
                """
            )
            state["monitoring_enabled"] = "0"
    return {
        "enabled": state.get("monitoring_enabled") == "1",
        "activated_at": state.get("activated_at"),
        "last_poll_at": state.get("last_poll_at"),
    }


def activate_scanner() -> str:
    """Backward-compatible helper used by focused service tests."""
    return str(set_monitoring_enabled(True)["activated_at"])


def _state(key: str) -> str | None:
    with get_db() as conn:
        row = conn.execute(
            "SELECT value FROM workfolio_screenshot_scan_state WHERE key = ?",
            (key,),
        ).fetchone()
    return row["value"] if row else None


def _set_state(key: str, value: str) -> None:
    with get_db(write=True) as conn:
        conn.execute(
            """
            INSERT INTO workfolio_screenshot_scan_state(key, value) VALUES (?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            """,
            (key, value),
        )


def _monitoring_eligible(captured_at: str | None = None) -> bool:
    if _state("monitoring_enabled") != "1":
        return False
    if captured_at is None:
        return True
    activated_at = _timestamp(_state("activated_at"))
    captured = _timestamp(captured_at)
    return bool(activated_at and captured and captured > activated_at)


def monitoring_enabled() -> bool:
    return _state("monitoring_enabled") == "1"


def _timestamp(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _days(start: date, end: date):
    current = start
    while current <= end:
        yield current
        current += timedelta(days=1)


def _capture_key(email: str, captured_at: str, image_url: str) -> str:
    parsed = urlsplit(image_url)
    stable_url = f"{parsed.scheme}://{parsed.netloc}{parsed.path}"
    payload = f"{email.lower()}\0{captured_at}\0{stable_url}"
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _discover_employee(email: str, start: date, end: date, cutoff: datetime) -> list[dict]:
    found: list[dict] = []
    for day in _days(start, end):
        offset = 0
        seen_offsets: set[int] = set()
        while offset not in seen_offsets:
            if not _monitoring_eligible():
                raise _MonitoringStopped()
            seen_offsets.add(offset)
            page = fetch_screenshot_page(email, day, offset=offset, limit=48)
            if not page.get("available"):
                raise RuntimeError(page.get("limitation") or "Workfolio screenshots are unavailable")
            rows = page.get("screenshots") or []
            recent_on_page = False
            for shot in rows:
                captured = _timestamp(shot.get("captured_at"))
                if captured is None or captured < cutoff:
                    continue
                recent_on_page = True
                found.append({
                    "email": email.lower(),
                    "image_url": str(shot.get("image_url") or "").strip(),
                    "app": str(shot.get("app_title") or "").strip()[:80],
                    "captured_at": captured.isoformat(),
                    "capture_day": day.isoformat(),
                })
            if rows and not recent_on_page:
                break
            next_offset = page.get("next_offset")
            if not page.get("has_more") or not isinstance(next_offset, int) or next_offset <= offset:
                break
            offset = next_offset
    return found


def _insert_discovered(rows: list[dict], activated_at: datetime) -> int:
    now = _utc_now().isoformat()
    values = []
    for row in rows:
        captured = _timestamp(row.get("captured_at"))
        image_url = row.get("image_url") or ""
        if captured is None or captured <= activated_at or not image_url:
            continue
        key = _capture_key(row["email"], captured.isoformat(), image_url)
        hour = captured.replace(minute=0, second=0, microsecond=0).isoformat()
        values.append((
            key,
            key,
            hour,
            row["app"],
            row["email"],
            captured.isoformat(),
            row["capture_day"],
            image_url,
            now,
        ))
    if not values:
        return 0
    with get_db(write=True) as conn:
        state = {
            row["key"]: row["value"]
            for row in conn.execute(
                "SELECT key, value FROM workfolio_screenshot_scan_state "
                "WHERE key IN ('monitoring_enabled', 'activated_at')"
            ).fetchall()
        }
        if state.get("monitoring_enabled") != "1" or _timestamp(state.get("activated_at")) != activated_at:
            return 0
        before = conn.execute("SELECT COUNT(*) AS n FROM workfolio_screenshot_verdicts").fetchone()["n"]
        conn.executemany(
            """
            INSERT INTO workfolio_screenshot_verdicts
                (file_hash, filename, analyzed_at, hour_start, classification, app,
                 reason, image_url, employee_email, captured_at, capture_day,
                 source_image_url, status, created_at)
            VALUES (?, ?, '', ?, 'pending', ?, '', '', ?, ?, ?, ?, 'pending', ?)
            ON CONFLICT(file_hash) DO UPDATE SET source_image_url = excluded.source_image_url
            WHERE workfolio_screenshot_verdicts.status IN ('pending', 'failed')
            """,
            values,
        )
        after = conn.execute("SELECT COUNT(*) AS n FROM workfolio_screenshot_verdicts").fetchone()["n"]
        return after - before


def discover_new_screenshots() -> dict:
    state = get_monitoring_state()
    if not state["enabled"]:
        return {"discovered": 0, "errors": 0, "skipped_disabled": True}
    activated_at = _timestamp(state["activated_at"])
    if activated_at is None:
        raise RuntimeError("Workfolio screenshot activation timestamp is invalid")
    if not api_configured():
        return {"discovered": 0, "errors": 0, "skipped_unconfigured": True}

    directory = list_directory(None)
    if not directory.get("available"):
        raise RuntimeError(directory.get("limitation") or "Workfolio employee directory is unavailable")
    emails = sorted({
        str(row.get("email") or "").strip().lower()
        for row in directory.get("employees") or []
        if str(row.get("email") or "").strip()
    })
    now = _utc_now()
    last_poll = _timestamp(_state("last_poll_at")) or activated_at
    cutoff = max(activated_at, last_poll - _POLL_OVERLAP)
    discovered = 0
    errors = 0

    if emails:
        with ThreadPoolExecutor(max_workers=min(_POLL_WORKERS, len(emails))) as pool:
            futures = {
                pool.submit(_discover_employee, email, cutoff.date(), now.date(), cutoff): email
                for email in emails
            }
            for future in as_completed(futures):
                try:
                    discovered += _insert_discovered(future.result(), activated_at)
                except _MonitoringStopped:
                    pass
                except Exception as exc:
                    errors += 1
                    print(f"[WorkfolioScreenshots] discovery failed for {futures[future]}: {exc}")

    if errors == 0 and _monitoring_eligible():
        _set_state("last_poll_at", now.isoformat())
    return {"discovered": discovered, "errors": errors, "skipped_unconfigured": False, "skipped_disabled": False}


def _download_screenshot(url: str) -> tuple[bytes, str, str]:
    response = requests.get(url, timeout=25, stream=True, allow_redirects=False)
    try:
        response.raise_for_status()
        content_type = str(response.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
        if content_type not in _IMAGE_TYPES:
            suffix = Path(urlsplit(url).path).suffix.lower()
            content_type = {
                ".png": "image/png",
                ".jpg": "image/jpeg",
                ".jpeg": "image/jpeg",
                ".webp": "image/webp",
            }.get(suffix, "")
        if content_type not in _IMAGE_TYPES:
            raise ValueError("Workfolio returned an unsupported image type")
        declared = response.headers.get("Content-Length")
        if declared and int(declared) > _MAX_IMAGE_BYTES:
            raise ValueError("Workfolio screenshot exceeds the 15 MB limit")
        payload = bytearray()
        for chunk in response.iter_content(1024 * 1024):
            payload.extend(chunk)
            if len(payload) > _MAX_IMAGE_BYTES:
                raise ValueError("Workfolio screenshot exceeds the 15 MB limit")
        if not payload:
            raise ValueError("Workfolio screenshot is empty")
        return bytes(payload), content_type, _IMAGE_TYPES[content_type]
    finally:
        response.close()


def _private_image_path(capture_day: str, file_hash: str, suffix: str) -> Path:
    folder = private_root() / capture_day
    folder.mkdir(parents=True, exist_ok=True)
    return folder / f"{file_hash}{suffix}"


def _prepare_job(row: dict, rules: list[dict]) -> dict:
    if not _monitoring_eligible(row["captured_at"]):
        raise _MonitoringStopped()
    image, media_type, suffix = _download_screenshot(row["source_image_url"])
    if not _monitoring_eligible(row["captured_at"]):
        raise _MonitoringStopped()
    return {
        "id": row["id"],
        "image_bytes": image,
        "media_type": media_type,
        "suffix": suffix,
        "app_hint": row["app"],
        "rules": rules,
    }


def _analyzed_result(row: dict, prepared: dict, verdict: dict) -> dict:
    if not _monitoring_eligible(row["captured_at"]):
        raise _MonitoringStopped()
    relative_path = ""
    if verdict["classification"] == "unproductive":
        destination = _private_image_path(row["capture_day"], row["file_hash"], prepared["suffix"])
        temporary = destination.with_suffix(destination.suffix + ".tmp")
        temporary.write_bytes(prepared["image_bytes"])
        temporary.replace(destination)
        relative_path = destination.relative_to(private_root()).as_posix()
    matched = next(
        (rule for rule in prepared["rules"] if rule["id"] == verdict.get("matched_rule_id")),
        None,
    )
    return {"verdict": verdict, "relative_path": relative_path, "matched_rule": matched}


def _pending(limit: int) -> list[dict]:
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT id, file_hash, source_image_url, capture_day, employee_email, captured_at, app
            FROM workfolio_screenshot_verdicts
            WHERE status = 'pending' AND attempts < ?
            ORDER BY captured_at, id
            LIMIT ?
            """,
            (max(1, settings.WORKFOLIO_VIKTOR_RETRY_LIMIT), limit),
        ).fetchall()
    return [dict(row) for row in rows]


def _reserve_viktor_request() -> dict:
    """Apply one global fixed-window minute limit and one UTC daily limit."""
    now = _utc_now()
    minute_limit = max(1, settings.WORKFOLIO_VIKTOR_REQUESTS_PER_MINUTE)
    daily_limit = max(1, settings.WORKFOLIO_VIKTOR_DAILY_REQUEST_LIMIT)
    keys = (
        "viktor_rate_window_started_at",
        "viktor_rate_window_count",
        "viktor_rate_day",
        "viktor_rate_day_count",
    )
    with get_db(write=True) as conn:
        rows = conn.execute(
            f"SELECT key, value FROM workfolio_screenshot_scan_state WHERE key IN ({','.join('?' for _ in keys)})",
            keys,
        ).fetchall()
        state = {row["key"]: row["value"] for row in rows}
        window_started = _timestamp(state.get(keys[0]))
        try:
            window_count = int(state.get(keys[1]) or 0)
        except ValueError:
            window_count = 0
        if window_started is None or (now - window_started).total_seconds() >= 60:
            window_started = now
            window_count = 0

        today = now.date().isoformat()
        try:
            day_count = int(state.get(keys[3]) or 0) if state.get(keys[2]) == today else 0
        except ValueError:
            day_count = 0
        if day_count >= daily_limit:
            return {"allowed": False, "daily_limited": True, "retry_after": 0}
        if window_count >= minute_limit:
            retry_after = math.ceil(60 - (now - window_started).total_seconds())
            return {"allowed": False, "daily_limited": False, "retry_after": max(1, retry_after)}

        conn.executemany(
            """
            INSERT INTO workfolio_screenshot_scan_state(key, value) VALUES (?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            """,
            (
                (keys[0], window_started.isoformat()),
                (keys[1], str(window_count + 1)),
                (keys[2], today),
                (keys[3], str(day_count + 1)),
            ),
        )
    return {"allowed": True, "daily_limited": False, "retry_after": 0}


def _has_retryable_pending() -> bool:
    retry_limit = max(1, settings.WORKFOLIO_VIKTOR_RETRY_LIMIT)
    with get_db() as conn:
        row = conn.execute(
            """
            SELECT 1 FROM workfolio_screenshot_verdicts
            WHERE status = 'pending' OR (status = 'failed' AND attempts < ?)
            LIMIT 1
            """,
            (retry_limit,),
        ).fetchone()
    return row is not None


def _remove_result_image(relative_path: str) -> None:
    if not relative_path:
        return
    root = private_root().resolve()
    path = (root / relative_path).resolve()
    try:
        path.relative_to(root)
    except ValueError:
        return
    path.unlink(missing_ok=True)


def _record_success(row: dict, result: dict) -> bool:
    verdict = result["verdict"]
    relative_path = result["relative_path"]
    matched = result.get("matched_rule") or {}
    image_url = f"/api/workfolio/unproductive/{row['id']}/image" if relative_path else ""
    with get_db(write=True) as conn:
        state = {
            item["key"]: item["value"]
            for item in conn.execute(
                "SELECT key, value FROM workfolio_screenshot_scan_state "
                "WHERE key IN ('monitoring_enabled', 'activated_at')"
            ).fetchall()
        }
        activated_at = _timestamp(state.get("activated_at"))
        captured_at = _timestamp(row.get("captured_at"))
        eligible = bool(
            state.get("monitoring_enabled") == "1"
            and activated_at
            and captured_at
            and captured_at > activated_at
        )
        if not eligible:
            conn.execute(
                "UPDATE workfolio_screenshot_verdicts "
                "SET status = 'discarded', source_image_url = '', last_error = '' "
                "WHERE id = ? AND status IN ('pending', 'failed')",
                (row["id"],),
            )
            stored = False
        else:
            cursor = conn.execute(
                """
                UPDATE workfolio_screenshot_verdicts
                SET filename = ?, analyzed_at = ?, classification = ?, app = ?, reason = ?,
                    image_url = ?, source_image_url = '', status = 'done', attempts = attempts + 1,
                    last_error = '', matched_rule_id = ?, matched_rule_scope = ?, matched_rule_value = ?
                WHERE id = ? AND status = 'pending'
                """,
                (
                    relative_path,
                    _utc_now().isoformat(),
                    verdict["classification"],
                    verdict["app"],
                    verdict["reason"],
                    image_url,
                    matched.get("id"),
                    matched.get("scope", ""),
                    matched.get("value", ""),
                    row["id"],
                ),
            )
            stored = cursor.rowcount == 1
    if not stored:
        _remove_result_image(relative_path)
    return stored


def _record_failure(row: dict, exc: Exception) -> None:
    with get_db(write=True) as conn:
        conn.execute(
            """
            UPDATE workfolio_screenshot_verdicts
            SET status = 'failed', attempts = attempts + 1, last_error = ?
            WHERE id = ? AND status = 'pending'
            """,
            (str(exc)[:300], row["id"]),
        )


def process_pending(batch_size: int | None = None) -> dict:
    if not get_monitoring_state()["enabled"]:
        return {
            "analyzed": 0,
            "failed": 0,
            "discarded": 0,
            "pending": False,
            "retry_after": 0,
            "daily_limited": False,
            "skipped_disabled": True,
        }
    configured_batch = settings.WORKFOLIO_SCREENSHOT_BATCH if batch_size is None else batch_size
    limit = max(1, min(int(configured_batch), settings.WORKFOLIO_VIKTOR_IMAGES_PER_REQUEST))
    retry_limit = max(1, settings.WORKFOLIO_VIKTOR_RETRY_LIMIT)
    with get_db(write=True) as conn:
        conn.execute(
            "UPDATE workfolio_screenshot_verdicts SET status = 'pending' "
            "WHERE status = 'failed' AND attempts < ?",
            (retry_limit,),
        )

    analyzed = 0
    failed = 0
    discarded = 0
    batch = _pending(limit)
    if not batch:
        return {
            "analyzed": 0,
            "failed": 0,
            "discarded": 0,
            "pending": False,
            "retry_after": 0,
            "daily_limited": False,
            "skipped_disabled": False,
        }

    rule_snapshot = active_rule_snapshot()
    prepared: dict[int, dict] = {}
    with ThreadPoolExecutor(max_workers=min(_POLL_WORKERS, len(batch))) as pool:
        futures = {
            pool.submit(
                _prepare_job,
                row,
                effective_rules(rule_snapshot, row["employee_email"], row["captured_at"]),
            ): row
            for row in batch
        }
        for future in as_completed(futures):
            row = futures[future]
            try:
                prepared[row["id"]] = future.result()
            except _MonitoringStopped:
                discarded += 1
            except Exception as exc:
                _record_failure(row, exc)
                failed += 1
                print(f"[WorkfolioScreenshots] download failed for {row['file_hash'][:12]}: {exc}")

    if not prepared or not _monitoring_eligible():
        return {
            "analyzed": analyzed,
            "failed": failed,
            "discarded": discarded,
            "pending": _has_retryable_pending(),
            "retry_after": 0,
            "daily_limited": False,
            "skipped_disabled": not _monitoring_eligible(),
        }

    reservation = _reserve_viktor_request()
    if not reservation["allowed"]:
        return {
            "analyzed": analyzed,
            "failed": failed,
            "discarded": discarded,
            "pending": True,
            "retry_after": reservation["retry_after"],
            "daily_limited": reservation["daily_limited"],
            "skipped_disabled": False,
        }

    try:
        verdicts = classify_screenshots(list(prepared.values()))
    except ViktorRateLimitError as exc:
        return {
            "analyzed": analyzed,
            "failed": failed,
            "discarded": discarded,
            "pending": True,
            "retry_after": exc.retry_after,
            "daily_limited": False,
            "skipped_disabled": False,
        }
    except Exception as exc:
        for row in batch:
            if row["id"] in prepared:
                _record_failure(row, exc)
                failed += 1
                print(f"[WorkfolioScreenshots] analysis failed for {row['file_hash'][:12]}: {exc}")
        return {
            "analyzed": analyzed,
            "failed": failed,
            "discarded": discarded,
            "pending": _has_retryable_pending(),
            "retry_after": 0,
            "daily_limited": False,
            "skipped_disabled": False,
        }

    for row in batch:
        item = prepared.get(row["id"])
        if item is None:
            continue
        verdict = verdicts.get(row["id"])
        if verdict is None:
            _record_failure(row, RuntimeError("Viktor response omitted this screenshot"))
            failed += 1
            continue
        try:
            if _record_success(row, _analyzed_result(row, item, verdict)):
                analyzed += 1
            else:
                discarded += 1
        except _MonitoringStopped:
            discarded += 1
        except Exception as exc:
            _record_failure(row, exc)
            failed += 1
            print(f"[WorkfolioScreenshots] result failed for {row['file_hash'][:12]}: {exc}")
    return {
        "analyzed": analyzed,
        "failed": failed,
        "discarded": discarded,
        "pending": _has_retryable_pending(),
        "retry_after": 0,
        "daily_limited": False,
        "skipped_disabled": False,
    }


def list_unproductive_screenshots(email: str, capture_day: str) -> dict:
    ensure_schema()
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT id, captured_at, app, reason
            FROM workfolio_screenshot_verdicts
            WHERE employee_email = ? AND capture_day = ?
              AND classification = 'unproductive' AND status = 'done'
            ORDER BY captured_at DESC, id DESC
            """,
            (email.strip().lower(), capture_day),
        ).fetchall()
    results = [{
        "id": row["id"],
        "captured_at": row["captured_at"],
        "app": row["app"] or "",
        "reason": row["reason"] or "",
        "image_url": f"/api/workfolio/unproductive/{row['id']}/image",
    } for row in rows]
    return {
        "email": email.strip().lower(),
        "date": capture_day,
        "count": len(results),
        "results": results,
        "scan_started_at": _state("activated_at"),
        "last_scan_at": _state("last_poll_at"),
        "monitoring_enabled": _state("monitoring_enabled") == "1",
    }


def get_unproductive_image(verdict_id: int) -> tuple[Path, str]:
    ensure_schema()
    with get_db() as conn:
        row = conn.execute(
            """
            SELECT filename FROM workfolio_screenshot_verdicts
            WHERE id = ? AND classification = 'unproductive' AND status = 'done'
            """,
            (verdict_id,),
        ).fetchone()
    if not row or not row["filename"]:
        raise FileNotFoundError("Unproductive screenshot not found")
    root = private_root().resolve()
    path = (root / row["filename"]).resolve()
    try:
        path.relative_to(root)
    except ValueError as exc:
        raise FileNotFoundError("Unproductive screenshot not found") from exc
    if not path.is_file():
        raise FileNotFoundError("Unproductive screenshot not found")
    media_type = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
    }.get(path.suffix.lower(), "application/octet-stream")
    return path, media_type


def list_screenshot_verdicts(hour: str | None = None) -> dict:
    """Keep the existing hourly endpoint usable while the UI moves to alerts."""
    selected = _normalize_hour(hour) if hour else _utc_now().replace(minute=0, second=0, microsecond=0).isoformat()
    ensure_schema()
    with get_db() as conn:
        hour_rows = conn.execute(
            "SELECT DISTINCT hour_start FROM workfolio_screenshot_verdicts WHERE status = 'done' ORDER BY hour_start DESC"
        ).fetchall()
        shots = conn.execute(
            """
            SELECT id, filename, analyzed_at, classification, app, reason, image_url,
                   employee_email, captured_at
            FROM workfolio_screenshot_verdicts
            WHERE hour_start = ? AND status = 'done'
            ORDER BY analyzed_at DESC, id DESC
            """,
            (selected,),
        ).fetchall()
    hours = sorted({row["hour_start"] for row in hour_rows} | {selected}, reverse=True)
    counts = {"productive": 0, "unproductive": 0, "idle": 0, "unclear": 0}
    screenshots = []
    for row in shots:
        classification = row["classification"] if row["classification"] in counts else "unclear"
        counts[classification] += 1
        screenshots.append({
            "id": row["id"],
            "filename": row["filename"],
            "analyzed_at": row["analyzed_at"],
            "captured_at": row["captured_at"],
            "employee_email": row["employee_email"],
            "classification": classification,
            "app": row["app"] or "",
            "reason": row["reason"] or "",
            "image_url": row["image_url"] if classification == "unproductive" else "",
        })
    return {
        "hour": selected,
        "hours": hours,
        "counts": counts,
        "screenshots": screenshots,
        "empty": len(screenshots) == 0,
    }


def _normalize_hour(value: str) -> str:
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0).isoformat()
