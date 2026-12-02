import asyncio
import contextlib
import io
import os
import re
import threading
import time
from datetime import date, timedelta
from functools import lru_cache

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

from auth import require_section
from database import get_db
from services.dashboard_features import enforce_dashboard_feature
from hotyon_sync import MAP_SETTING_KEYS, REQUIRED_SETTING_KEYS, validate_setting_values
from services.collection_sync import _path_from_collection_url, ensure_collection_table, fetch_collection_ga4_period, fetch_collection_semrush_daily_chart, list_collections, sync_collection_ga4_all_metrics, sync_collection_ga4_metrics, sync_collection_semrush_metrics, sync_shopify_collections

router = APIRouter(prefix="/api/collections", tags=["collections"])


def _enforce_collection_feature(user: dict, *features: str) -> None:
    for feature in features:
        try:
            enforce_dashboard_feature(user, "collection", f"can_feature_collection_{feature}")
            return
        except HTTPException as exc:
            if exc.status_code != 403:
                raise
    raise HTTPException(status_code=403, detail="Access denied for this Collection feature")


def _frontend_run_for_user(run: dict | None, user: dict) -> dict | None:
    if not run:
        return run
    try:
        _enforce_collection_feature(user, "frontend_logs")
    except HTTPException as exc:
        if exc.status_code != 403:
            raise
        # The global sync button needs status, not the separately gated log output.
        return {key: run.get(key) for key in (
            "id", "mode", "status", "started_at", "finished_at",
            "duration_ms", "message", "triggered_by",
        )}
    return run


class CollectionNoteUpsert(BaseModel):
    collection_key: str
    manager_note: str | None = None
    agent_note: str | None = None


class HotyonFrontendSyncRunRequest(BaseModel):
    mode: str | None = None


class HotyonFrontendSyncSettingRow(BaseModel):
    key: str
    value: str = ""
    is_secret: bool = False


class HotyonFrontendSyncSettingsRequest(BaseModel):
    settings: list[HotyonFrontendSyncSettingRow]


def ensure_collection_notes_tables() -> None:
    with get_db() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS collection_private_notes (
                collection_key TEXT NOT NULL,
                user_id INTEGER NOT NULL,
                note TEXT DEFAULT '',
                updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_by TEXT,
                PRIMARY KEY (collection_key, user_id)
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS collection_agent_notes (
                collection_key TEXT PRIMARY KEY,
                note TEXT DEFAULT '',
                updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_by TEXT
            )
            """
        )
        conn.execute("CREATE INDEX IF NOT EXISTS idx_collection_private_notes_user ON collection_private_notes(user_id, collection_key)")
        conn.commit()



_hotyon_sync_lock = threading.Lock()


def ensure_hotyon_frontend_sync_tables() -> None:
    from hotyon_sync import ensure_hotyon_sync_tables

    ensure_hotyon_sync_tables()


def _serialize_hotyon_run(row) -> dict | None:
    if not row:
        return None
    return {
        "id": row["id"],
        "mode": row["mode"],
        "status": row["status"],
        "started_at": row["started_at"],
        "finished_at": row["finished_at"],
        "duration_ms": row["duration_ms"],
        "message": _redact_hotyon_output(row["message"]),
        "stdout": _redact_hotyon_output(row["stdout"]),
        "stderr": _redact_hotyon_output(row["stderr"]),
        "triggered_by": row["triggered_by"],
    }


def _latest_hotyon_run() -> dict | None:
    ensure_hotyon_frontend_sync_tables()
    with get_db() as conn:
        row = conn.execute(
            "SELECT * FROM hotyon_sync_runs ORDER BY id DESC LIMIT 1"
        ).fetchone()
    return _serialize_hotyon_run(row)


def _redact_hotyon_output(value: str) -> str:
    if not value:
        return ""
    # Old runs can contain URL-encoded keys that have since been rotated.
    value = re.sub(r"([?&]apiKey=)[^&#\s]*", r"\1[redacted]", value, flags=re.IGNORECASE)
    try:
        with get_db() as conn:
            secret_rows = conn.execute(
                "SELECT value FROM hotyon_sync_credentials WHERE is_secret = 1"
            ).fetchall()
        for row in secret_rows:
            secret = str(row["value"] or "")
            if secret and len(secret) >= 8:
                value = value.replace(secret, "[redacted]")
    except Exception:
        pass
    for key in ("SHOPIFY_ADMIN_TOKEN", "SHOPIFY_CLIENT_ID", "SHOPIFY_CLIENT_SECRET", "HOTYON_API_KEY"):
        secret = os.getenv(key, "")
        if secret and len(secret) >= 8:
            value = value.replace(secret, "[redacted]")
    return value[-200000:]



HOTYON_SYNC_REQUIRED_KEYS = REQUIRED_SETTING_KEYS

HOTYON_SYNC_ENV_ONLY_KEYS = {
    "SHOPIFY_ADMIN_TOKEN",
    "SHOPIFY_CLIENT_ID",
    "SHOPIFY_CLIENT_SECRET",
    "HOTYON_API_KEY",
}

HOTYON_SYNC_JSON_KEYS = MAP_SETTING_KEYS

HOTYON_SYNC_SECRET_KEYS: set[str] = set()

HOTYON_SYNC_KEY_ORDER = [
    "SHOPIFY_SHOP",
    "SHOPIFY_THEME_ID",
    "SHOPIFY_SECTION_ID",
    "SHOPIFY_DYNAMIC_SECTION_ID",
    "SHOPIFY_API_VERSION",
    "HOTYON_TOP_N",
    "SHOPIFY_PRODUCT_TEMPLATE",
    "SHOPIFY_PRODUCT_SECTION_ID",
    "SHOPIFY_BLOG_TEMPLATE",
    "SHOPIFY_BLOG_SECTION_ID",
    "PRODUCT_BLOG_BLOCK_MAP",
    "PRODUCT_COLLECTION_BLOCK_MAP",
    "COLLECTION_BLOCK_MAP",
    "DYNAMIC_COLLECTION_BLOCK_MAP",
    "SYNC_MODE",
]


def _serialize_hotyon_setting(row) -> dict:
    return {
        "key": row["key"],
        "value": row["value"] or "",
        "is_secret": bool(row["is_secret"]),
        "updated_at": row["updated_at"],
        "updated_by": row["updated_by"],
    }


def _setting_sort_key(row: dict) -> tuple[int, str]:
    key = row["key"]
    try:
        return (HOTYON_SYNC_KEY_ORDER.index(key), key)
    except ValueError:
        return (len(HOTYON_SYNC_KEY_ORDER), key)


def _validate_hotyon_settings(rows: list[HotyonFrontendSyncSettingRow]) -> list[tuple[str, str, int]]:
    normalized: list[tuple[str, str, int]] = []
    seen: set[str] = set()
    for row in rows:
        key = (row.key or "").strip().upper()
        value = str(row.value or "").strip()
        if not key and not value:
            continue
        if not key:
            raise HTTPException(status_code=400, detail="Every setting row needs a header name.")
        if key in seen:
            raise HTTPException(status_code=400, detail=f"Duplicate Hotyon setting key: {key}")
        if key in HOTYON_SYNC_ENV_ONLY_KEYS:
            continue
        seen.add(key)
        normalized.append((key, value, 1 if (row.is_secret or key in HOTYON_SYNC_SECRET_KEYS) else 0))

    try:
        validate_setting_values({key: value for key, value, _ in normalized})
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return normalized


@router.get("/frontend-sync/settings")
def get_hotyon_frontend_sync_settings(user: dict = Depends(require_section("collection", need_edit=True))):
    ensure_hotyon_frontend_sync_tables()
    with get_db() as conn:
        conn.execute(
            "DELETE FROM hotyon_sync_credentials WHERE key IN ({})".format(
                ",".join("?" for _ in HOTYON_SYNC_ENV_ONLY_KEYS)
            ),
            tuple(HOTYON_SYNC_ENV_ONLY_KEYS),
        )
        conn.commit()
        rows = conn.execute(
            """
            SELECT key, value, is_secret, updated_at, updated_by
            FROM hotyon_sync_credentials
            ORDER BY key
            """
        ).fetchall()
    existing = {row["key"]: _serialize_hotyon_setting(row) for row in rows}
    settings = []
    for key in HOTYON_SYNC_KEY_ORDER:
        settings.append(existing.pop(key, {
            "key": key,
            "value": "",
            "is_secret": key in HOTYON_SYNC_SECRET_KEYS,
            "updated_at": None,
            "updated_by": None,
        }))
    settings.extend(existing.values())
    serialized = sorted(settings, key=_setting_sort_key)
    return {
        "settings": serialized,
        "required_keys": sorted(HOTYON_SYNC_REQUIRED_KEYS),
        "json_keys": sorted(HOTYON_SYNC_JSON_KEYS),
        "secret_keys": sorted(HOTYON_SYNC_SECRET_KEYS),
        "key_order": HOTYON_SYNC_KEY_ORDER,
    }


@router.put("/frontend-sync/settings")
def save_hotyon_frontend_sync_settings(
    data: HotyonFrontendSyncSettingsRequest,
    user: dict = Depends(require_section("collection", need_edit=True)),
):
    ensure_hotyon_frontend_sync_tables()
    rows = _validate_hotyon_settings(data.settings)
    updated_by = user.get("email") or user.get("username") or user.get("name") or str(user.get("id"))
    keys = [key for key, _, _ in rows]
    with get_db(write=True) as conn:
        if keys:
            placeholders = ",".join("?" for _ in keys)
            conn.execute(f"DELETE FROM hotyon_sync_credentials WHERE key NOT IN ({placeholders})", keys)
        else:
            conn.execute("DELETE FROM hotyon_sync_credentials")
        conn.executemany(
            """
            INSERT INTO hotyon_sync_credentials (key, value, is_secret, updated_at, updated_by)
            VALUES (?, ?, ?, datetime('now'), ?)
            ON CONFLICT(key) DO UPDATE SET
                value = excluded.value,
                is_secret = excluded.is_secret,
                updated_at = excluded.updated_at,
                updated_by = excluded.updated_by
            """,
            [(key, value, is_secret, updated_by) for key, value, is_secret in rows],
        )
        conn.commit()
        saved = conn.execute(
            """
            SELECT key, value, is_secret, updated_at, updated_by
            FROM hotyon_sync_credentials
            ORDER BY key
            """
        ).fetchall()
    serialized = sorted([_serialize_hotyon_setting(row) for row in saved], key=_setting_sort_key)
    return {"success": True, "settings": serialized}

@router.get("/frontend-sync/status")
def get_hotyon_frontend_sync_status(user: dict = Depends(require_section(["collection", "products"]))):
    _enforce_collection_feature(user, "frontend_sync", "frontend_logs")
    return {
        "running": _hotyon_sync_lock.locked(),
        "latest": _frontend_run_for_user(_latest_hotyon_run(), user),
    }


@router.get("/frontend-sync/logs")
def list_hotyon_frontend_sync_logs(
    limit: int = Query(10, ge=1, le=50),
    refresh: bool = False,
    user: dict = Depends(require_section(["collection", "products"])),
):
    _enforce_collection_feature(user, "frontend_logs")
    if refresh:
        _enforce_collection_feature(user, "frontend_logs_refresh")
    ensure_hotyon_frontend_sync_tables()
    with get_db() as conn:
        rows = conn.execute(
            "SELECT * FROM hotyon_sync_runs ORDER BY id DESC LIMIT ?",
            (limit,),
        ).fetchall()
    return {"runs": [_serialize_hotyon_run(row) for row in rows]}



def _get_hotyon_sync_mode_from_db() -> str:
    ensure_hotyon_frontend_sync_tables()
    with get_db() as conn:
        row = conn.execute(
            "SELECT value FROM hotyon_sync_credentials WHERE key = 'SYNC_MODE'"
        ).fetchone()
    mode = str(row["value"] if row else "dryrun").strip().lower() or "dryrun"
    if mode not in {"dryrun", "update"}:
        raise HTTPException(status_code=400, detail="SYNC_MODE in Hotyon settings must be dryrun or update.")
    return mode
@router.post("/frontend-sync/run")
async def run_hotyon_frontend_sync(
    data: HotyonFrontendSyncRunRequest,
    user: dict = Depends(require_section(["collection", "products"], need_edit=True)),
):
    _enforce_collection_feature(user, "frontend_sync")
    requested_mode = (data.mode or "").strip().lower()
    if requested_mode and requested_mode not in {"dryrun", "update"}:
        raise HTTPException(status_code=400, detail="mode must be dryrun or update")
    mode = requested_mode or _get_hotyon_sync_mode_from_db()
    if not _hotyon_sync_lock.acquire(blocking=False):
        return {"success": False, "running": True, "latest": _frontend_run_for_user(_latest_hotyon_run(), user)}

    triggered_by = user.get("email") or user.get("username") or user.get("name") or str(user.get("id"))
    ensure_hotyon_frontend_sync_tables()
    with get_db(write=True) as conn:
        cur = conn.execute(
            """
            INSERT INTO hotyon_sync_runs (mode, status, started_at, triggered_by)
            VALUES (?, 'running', datetime('now'), ?)
            """,
            (mode, triggered_by),
        )
        run_id = int(cur.lastrowid)
        conn.commit()

    def _worker() -> dict:
        from hotyon_sync import run_hotyon_sync

        started = time.perf_counter()
        stdout_buffer = io.StringIO()
        stderr_buffer = io.StringIO()
        status = "success"
        message = "Frontend sync completed"
        try:
            with contextlib.redirect_stdout(stdout_buffer), contextlib.redirect_stderr(stderr_buffer):
                result = run_hotyon_sync(mode)
            message = "Dry run completed" if mode == "dryrun" else "Frontend sync completed"
            if isinstance(result, dict) and result.get("duration_ms"):
                duration_ms = int(result["duration_ms"])
            else:
                duration_ms = int((time.perf_counter() - started) * 1000)
        except Exception as exc:
            status = "failed"
            message = str(exc)
            duration_ms = int((time.perf_counter() - started) * 1000)
        message = _redact_hotyon_output(message)
        stdout_value = _redact_hotyon_output(stdout_buffer.getvalue())
        stderr_value = _redact_hotyon_output(stderr_buffer.getvalue())
        with get_db(write=True) as conn:
            conn.execute(
                """
                UPDATE hotyon_sync_runs
                SET status = ?, finished_at = datetime('now'), duration_ms = ?, message = ?, stdout = ?, stderr = ?
                WHERE id = ?
                """,
                (status, duration_ms, message, stdout_value, stderr_value, run_id),
            )
            conn.commit()
        with get_db() as conn:
            row = conn.execute("SELECT * FROM hotyon_sync_runs WHERE id = ?", (run_id,)).fetchone()
        return _serialize_hotyon_run(row) or {}

    try:
        latest = await asyncio.to_thread(_worker)
    finally:
        _hotyon_sync_lock.release()

    return {"success": latest.get("status") == "success", "running": False, "latest": _frontend_run_for_user(latest, user)}

@router.get("/notes")
def list_collection_notes(user: dict = Depends(require_section(["collection", "products"]))):
    _enforce_collection_feature(user, "detail_notes")
    ensure_collection_notes_tables()
    user_id = int(user["id"])
    with get_db() as conn:
        private_rows = conn.execute(
            "SELECT collection_key, note, updated_at, updated_by FROM collection_private_notes WHERE user_id = ?",
            (user_id,),
        ).fetchall()
        agent_rows = conn.execute(
            "SELECT collection_key, note, updated_at, updated_by FROM collection_agent_notes",
        ).fetchall()
    notes: dict[str, dict[str, str | None]] = {}
    for row in private_rows:
        key = row["collection_key"]
        notes.setdefault(key, {})
        notes[key].update({
            "manager_note": row["note"],
            "manager_updated_at": row["updated_at"],
            "manager_updated_by": row["updated_by"],
        })
    for row in agent_rows:
        key = row["collection_key"]
        notes.setdefault(key, {})
        notes[key].update({
            "agent_note": row["note"],
            "agent_updated_at": row["updated_at"],
            "agent_updated_by": row["updated_by"],
        })
    return notes


@router.put("/notes")
def upsert_collection_note(
    data: CollectionNoteUpsert,
    user: dict = Depends(require_section(["collection", "products"], need_edit=True)),
):
    _enforce_collection_feature(user, "notes_edit")
    ensure_collection_notes_tables()
    key = data.collection_key.strip()
    if not key:
        raise HTTPException(status_code=400, detail="collection_key is required")
    updated_by = user.get("email") or user.get("username") or user.get("name") or str(user.get("id"))
    user_id = int(user["id"])
    with get_db(write=True) as conn:
        if data.manager_note is not None:
            conn.execute(
                """
                INSERT INTO collection_private_notes (collection_key, user_id, note, updated_at, updated_by)
                VALUES (?, ?, ?, datetime('now'), ?)
                ON CONFLICT(collection_key, user_id) DO UPDATE SET
                    note=excluded.note, updated_at=datetime('now'), updated_by=excluded.updated_by
                """,
                (key, user_id, data.manager_note, updated_by),
            )
        if data.agent_note is not None:
            conn.execute(
                """
                INSERT INTO collection_agent_notes (collection_key, note, updated_at, updated_by)
                VALUES (?, ?, datetime('now'), ?)
                ON CONFLICT(collection_key) DO UPDATE SET
                    note=excluded.note, updated_at=datetime('now'), updated_by=excluded.updated_by
                """,
                (key, data.agent_note, updated_by),
            )
        conn.commit()
    return {"success": True}


def _ga4_period(start: date | None, end: date | None) -> tuple[date, date] | None:
    if start is None and end is None:
        return None
    if start is None or end is None or start > end:
        raise HTTPException(status_code=422, detail="Provide a valid start and end date")
    if end > date.today() or (end - start).days >= 365:
        raise HTTPException(status_code=422, detail="Choose up to 365 days ending today or earlier")
    return start, end


@lru_cache(maxsize=32)
def _read_ga4_period(start: date, end: date, _cache_bucket: int) -> dict[str, dict[str, int]]:
    # Searches over the same dates reuse the two GA4 reports.
    metrics, _ = fetch_collection_ga4_period(start, end)
    return metrics


@router.get("")
def get_collections(
    store: str = Query("tdo"),
    search: str = Query(""),
    metadata: bool = False,
    user: dict = Depends(require_section(["collection", "products"])),
    date_from: date | None = None, date_to: date | None = None,
):
    _enforce_collection_feature(user, *("overview", "connection_sheet", "connections") if metadata else ("overview",))
    period = None if metadata else _ga4_period(date_from, date_to)
    try:
        result = list_collections(store_name=store, search=search)
        if metadata:
            timestamps = {
                source: max((str(row.get(field) or "") for row in result.get("rows", [])), default="")
                for source, field in (
                    ("shopify", "synced_at"), ("ga4", "ga4_synced_at"), ("semrush", "semrush_synced_at"),
                )
            }
            return {"store": result.get("store"), "total": 0, "rows": [],
                    "last_synced_at": timestamps["shopify"], "timestamps": timestamps}
        if period:
            start, end = period
            rows = result.get("rows", [])
            metrics = _read_ga4_period(start, end, int(time.monotonic() // 300)) if rows else {}
            for row in rows:
                path = _path_from_collection_url(row.get("url")) or f"/collections/{row.get('handle', '')}"
                row["ga4_period"] = metrics.get(path, {"views": 0, "rank": 0, "rank_change": 0})
            result["ga4_period"] = {"start": start.isoformat(), "end": end.isoformat()}
        return result
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("/sync")
def sync_collections(
    store: str = Query("tdo"),
    user: dict = Depends(require_section(["collection", "products"])),
):
    _enforce_collection_feature(user, "sync_shopify")
    try:
        ensure_collection_table()
        result = sync_shopify_collections(store_name=store)
        return {"success": True, "store": result["store"], "synced": result["synced"]}
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@router.post("/sync-ga4")
def sync_collections_ga4(
    store: str = Query("tdo"),
    days: int | None = Query(None, ge=1, le=365),
    user: dict = Depends(require_section(["collection", "products"])),
):
    _enforce_collection_feature(user, "sync_ga4")
    try:
        result = sync_collection_ga4_metrics(days=days, store_name=store) if days else sync_collection_ga4_all_metrics(store_name=store)
        return {"success": True, **result}
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))
@router.post("/sync-semrush")
def sync_collections_semrush(
    store: str = Query("tdo"),
    sheet_url: str = Query(...),
    user: dict = Depends(require_section(["collection", "products"])),
):
    _enforce_collection_feature(user, "sync_semrush")
    try:
        result = sync_collection_semrush_metrics(store_name=store, source="google_sheet", sheet_url=sheet_url)
        return {"success": True, **result}
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))



@router.get("/semrush-chart")
def collection_semrush_chart(
    url: str = Query(...),
    sheet_url: str = Query(...),
    days: int = Query(30, ge=1, le=365),
    refresh: bool = False,
    user: dict = Depends(require_section(["collection", "products"])),
):
    _enforce_collection_feature(user, "semrush_chart", "detail_analytics")
    if refresh:
        _enforce_collection_feature(user, "analytics_refresh")
    if days not in (7, 14, 30, 60, 90, 365):
        raise HTTPException(status_code=400, detail="days must be one of 7, 14, 30, 60, 90, 365")

    try:
        payload = fetch_collection_semrush_daily_chart(url, sheet_url=sheet_url, days=days)
        path = _path_from_collection_url(url)
        if not path:
            raw = (url or "").split("?")[0].rstrip("/").lower()
            path = raw if raw.startswith("/collections/") else ""
        return {
            "success": True,
            "url": path,
            "days": days,
            **payload,
        }
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))

@router.get("/ga4-chart")
def collection_ga4_chart(
    url: str = Query(...),
    days: int = Query(30, ge=1, le=365),
    refresh: bool = False,
    user: dict = Depends(require_section(["collection", "products"])),
    date_from: date | None = None, date_to: date | None = None,
):
    _enforce_collection_feature(user, "ga4_chart", "detail_analytics")
    if refresh:
        _enforce_collection_feature(user, "analytics_refresh")
    period = _ga4_period(date_from, date_to)
    if not period and days not in (7, 14, 30, 60, 90, 365):
        raise HTTPException(status_code=400, detail="days must be one of 7, 14, 30, 60, 90, 365")

    path = _path_from_collection_url(url)
    if not path:
        raw = (url or "").split("?")[0].rstrip("/").lower()
        path = raw if raw.startswith("/collections/") else ""
    if not path:
        raise HTTPException(status_code=400, detail="Valid collection URL is required")

    if period:
        start, end = period
        days = (end - start).days + 1
    else:
        end = date.today() - timedelta(days=1)
        start = end - timedelta(days=days - 1)
    try:
        from services.ga4_service import fetch_collection_daily_rank_chart

        points = fetch_collection_daily_rank_chart(start.isoformat(), end.isoformat(), path, window_days=days, refresh=refresh)
        return {
            "success": True,
            "url": path,
            "days": days,
            "start_date": start.isoformat(),
            "end_date": end.isoformat(),
            "points": points,
        }
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))
