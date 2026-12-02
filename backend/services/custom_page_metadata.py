"""Durable metadata shared by every custom-page data adapter.

External sources do not expose a dependable per-row modified timestamp.  The
freshness table records a content fingerprint so a no-op refresh preserves the
time at which the row last actually changed.  Column metadata is kept outside
Google Sheets because UI-only types (emoji/color) are not Sheet data types and
must remain available to every user and device.
"""
from __future__ import annotations

import hashlib
import json
import threading
from datetime import datetime, timezone
from typing import Any, Iterable

from database import get_db


LAST_UPDATED_COLUMN = "Last synced / updated"
CUSTOM_COLUMN_TYPES = {"dropdown", "text", "boolean", "emoji", "color", "date", "url"}

_SCHEMA_LOCK = threading.Lock()
_SCHEMA_READY = False


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _latest(*values: Any) -> str:
    candidates = [str(value).strip() for value in values if str(value or "").strip()]
    return max(candidates, key=_timestamp_key, default="")


def _timestamp_key(value: str) -> tuple[int, str]:
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return (1, parsed.astimezone(timezone.utc).isoformat())
    except ValueError:
        return (0, value)


def ensure_schema(db_factory: Any | None = None) -> None:
    global _SCHEMA_READY
    is_default = db_factory is None or db_factory is get_db
    if is_default and _SCHEMA_READY:
        return
    db = db_factory or get_db
    with _SCHEMA_LOCK:
        if is_default and _SCHEMA_READY:
            return
        with db(write=True) as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS custom_page_row_freshness (
                    page_id TEXT NOT NULL,
                    source_key TEXT NOT NULL,
                    row_key TEXT NOT NULL,
                    fingerprint TEXT NOT NULL,
                    changed_at TEXT NOT NULL,
                    PRIMARY KEY (page_id, source_key, row_key)
                );
                CREATE INDEX IF NOT EXISTS idx_custom_page_row_freshness_page
                    ON custom_page_row_freshness(page_id, source_key);

                CREATE TABLE IF NOT EXISTS custom_page_column_metadata (
                    page_id TEXT NOT NULL,
                    source_key TEXT NOT NULL,
                    column_name TEXT NOT NULL,
                    data_type TEXT NOT NULL DEFAULT 'text',
                    ui_type TEXT NOT NULL DEFAULT 'text',
                    options_json TEXT NOT NULL DEFAULT '[]',
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY (page_id, source_key, column_name)
                );
                CREATE INDEX IF NOT EXISTS idx_custom_page_column_metadata_page
                    ON custom_page_column_metadata(page_id, source_key);
                """
            )
        if is_default:
            _SCHEMA_READY = True


def _fingerprint(row: dict[str, Any]) -> str:
    # Transport-only keys can change between reads without changing row data.
    content = {
        str(key): value
        for key, value in row.items()
        if key not in {LAST_UPDATED_COLUMN, "last_synced_updated"}
        and (not str(key).startswith("_") or key in {"_source_status"})
    }
    encoded = json.dumps(content, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def attach_row_freshness(
    page_id: str,
    source_key: str,
    rows: Iterable[dict[str, Any]],
    *,
    id_field: str = "_row_id",
    observed_at: str | None = None,
    explicit_updated_at: dict[str, str] | None = None,
    output_field: str = LAST_UPDATED_COLUMN,
    db_factory: Any | None = None,
) -> None:
    """Attach stable last-change timestamps to rows in place.

    ``observed_at`` should be the successful source-refresh time when one is
    available.  Explicit timestamps (work notes, custom row content, etc.) are
    merged without altering the source fingerprint.
    """
    items = [row for row in rows if str(row.get(id_field) or "").strip()]
    if not items:
        return
    db = db_factory or get_db
    ensure_schema(db_factory)
    observed = str(observed_at or "").strip() or _now()
    explicit = explicit_updated_at or {}
    keys = [str(row[id_field]) for row in items]
    existing: dict[str, dict[str, str]] = {}
    # SQLite defaults to 999 variables; bounded chunks keep large Sheet tabs safe.
    with db() as conn:
        for start in range(0, len(keys), 500):
            chunk = keys[start:start + 500]
            placeholders = ",".join("?" for _ in chunk)
            records = conn.execute(
                f"""SELECT row_key, fingerprint, changed_at
                      FROM custom_page_row_freshness
                     WHERE page_id=? AND source_key=? AND row_key IN ({placeholders})""",
                (page_id, source_key, *chunk),
            ).fetchall()
            existing.update({str(record["row_key"]): dict(record) for record in records})

    writes: list[tuple[str, str, str, str, str]] = []
    for row in items:
        key = str(row[id_field])
        fingerprint = _fingerprint(row)
        prior = existing.get(key)
        changed_at = prior["changed_at"] if prior and prior["fingerprint"] == fingerprint else observed
        changed_at = _latest(changed_at, explicit.get(key))
        row[output_field] = changed_at
        if not prior or prior["fingerprint"] != fingerprint or prior["changed_at"] != changed_at:
            writes.append((page_id, source_key, key, fingerprint, changed_at))
    if writes:
        with db(write=True) as conn:
            has_pages = conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='custom_pages'").fetchone()
            if has_pages and not conn.execute("SELECT 1 FROM custom_pages WHERE id=?", (page_id,)).fetchone():
                return
            conn.executemany(
                """INSERT INTO custom_page_row_freshness
                       (page_id, source_key, row_key, fingerprint, changed_at)
                       VALUES (?, ?, ?, ?, ?)
                       ON CONFLICT(page_id, source_key, row_key) DO UPDATE SET
                         fingerprint=excluded.fingerprint, changed_at=excluded.changed_at""",
                writes,
            )


def save_column_metadata(
    page_id: str,
    source_key: str,
    column_name: str,
    *,
    data_type: str = "text",
    ui_type: str = "text",
    options: Iterable[Any] = (),
    old_name: str | None = None,
    db_factory: Any | None = None,
) -> dict[str, Any]:
    db = db_factory or get_db
    ensure_schema(db_factory)
    if ui_type not in CUSTOM_COLUMN_TYPES:
        raise ValueError("Unknown custom column type")
    clean_options = list(dict.fromkeys(str(value).strip()[:200] for value in options if str(value).strip()))[:100]
    with db(write=True) as conn:
        if old_name and old_name != column_name:
            conn.execute(
                "DELETE FROM custom_page_column_metadata WHERE page_id=? AND source_key=? AND column_name=?",
                (page_id, source_key, old_name),
            )
        conn.execute(
            """INSERT INTO custom_page_column_metadata
                   (page_id, source_key, column_name, data_type, ui_type, options_json)
                   VALUES (?, ?, ?, ?, ?, ?)
                   ON CONFLICT(page_id, source_key, column_name) DO UPDATE SET
                     data_type=excluded.data_type, ui_type=excluded.ui_type,
                     options_json=excluded.options_json, updated_at=CURRENT_TIMESTAMP""",
            (page_id, source_key, column_name, data_type, ui_type, json.dumps(clean_options, ensure_ascii=False)),
        )
    return {"name": column_name, "type": data_type, "ui_type": ui_type, "options": clean_options}


def delete_column_metadata(page_id: str, source_key: str, column_name: str, *, db_factory: Any | None = None) -> None:
    db = db_factory or get_db
    ensure_schema(db_factory)
    with db(write=True) as conn:
        conn.execute(
            "DELETE FROM custom_page_column_metadata WHERE page_id=? AND source_key=? AND column_name=?",
            (page_id, source_key, column_name),
        )


def column_metadata(page_id: str, source_keys: Iterable[str] | None = None, *, db_factory: Any | None = None) -> dict[str, dict[str, Any]]:
    db = db_factory or get_db
    ensure_schema(db_factory)
    keys = list(dict.fromkeys(str(value) for value in (source_keys or []) if str(value)))
    with db() as conn:
        if keys:
            placeholders = ",".join("?" for _ in keys)
            rows = conn.execute(
                f"""SELECT source_key, column_name, data_type, ui_type, options_json
                      FROM custom_page_column_metadata
                     WHERE page_id=? AND source_key IN ({placeholders})
                     ORDER BY updated_at, column_name""",
                (page_id, *keys),
            ).fetchall()
        else:
            rows = conn.execute(
                """SELECT source_key, column_name, data_type, ui_type, options_json
                     FROM custom_page_column_metadata WHERE page_id=? ORDER BY updated_at, column_name""",
                (page_id,),
            ).fetchall()
    result: dict[str, dict[str, Any]] = {}
    for row in rows:
        try:
            options = json.loads(row["options_json"] or "[]")
        except (TypeError, ValueError):
            options = []
        result[str(row["column_name"])] = {
            "name": str(row["column_name"]),
            "type": str(row["data_type"] or "text"),
            "ui_type": str(row["ui_type"] or "text"),
            "options": options if isinstance(options, list) else [],
            "source_key": str(row["source_key"]),
        }
    return result
