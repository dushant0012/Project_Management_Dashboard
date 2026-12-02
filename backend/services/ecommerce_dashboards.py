"""Ecommerce Management dashboards, stored in app.db.

Every dashboard in the Ecommerce Management sidebar section is a flexible grid
of columns and rows kept entirely in SQLite. Google Sheets is only ever read
once: when a built-in dashboard is first opened (seeded from its old sheet or
from the legacy `ecommerce_sheet_cache` blob), or when someone creates a
dashboard from a sheet link. Nothing is ever written back to a sheet, so no
service-account Editor access is needed.

Row and column deletes go to the Recycle Bin with a payload that restores
them exactly: same ids, same positions, same values.
"""
from __future__ import annotations

import csv
import io
import json
import re
import threading
import time
import urllib.parse as urlparse
from datetime import datetime, timezone
from typing import Any

import requests
from fastapi import HTTPException

from config import settings
from database import get_db

MAX_COLUMNS = 200
MAX_ROWS = 20000

# Built-in dashboards: seeded once from the sheets they used to live in.
BUILT_IN = {
    "discounts": {"label": "Discount Sheet", "legacy_key": "ecommerce_discount", "url_setting": "ECOMMERCE_DISCOUNT_SHEET_URL"},
    "size_chart": {"label": "Size Chart", "legacy_key": "ecommerce_size_chart", "url_setting": "ECOMMERCE_SIZE_CHART_SHEET_URL"},
}

_schema_lock = threading.Lock()
_schema_paths: set[str] = set()
_seed_lock = threading.Lock()

_SCHEMA_OBJECTS = {
    "ecommerce_dashboards",
    "ecommerce_columns",
    "ecommerce_rows",
    "idx_ecommerce_columns_dashboard",
    "idx_ecommerce_rows_dashboard",
}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def ensure_schema() -> None:
    path = str(settings.DB_PATH)
    if path in _schema_paths:
        return
    with _schema_lock:
        if path in _schema_paths:
            return
        # Most restarts point at a database where this schema already exists.
        # CREATE ... IF NOT EXISTS is still a write transaction, so avoid
        # competing with scheduled syncs merely to confirm that fact.
        with get_db() as db:
            existing = {
                row["name"]
                for row in db.execute(
                    "SELECT name FROM sqlite_master "
                    "WHERE type IN ('table', 'index') AND name IN ({})".format(
                        ",".join("?" for _ in _SCHEMA_OBJECTS)
                    ),
                    tuple(_SCHEMA_OBJECTS),
                )
            }
        if _SCHEMA_OBJECTS.issubset(existing):
            _schema_paths.add(path)
            return
        with get_db(write=True) as db:
            db.executescript(
                """
                CREATE TABLE IF NOT EXISTS ecommerce_dashboards (
                    key         TEXT PRIMARY KEY,
                    label       TEXT NOT NULL,
                    built_in    INTEGER NOT NULL DEFAULT 0,
                    source_url  TEXT,
                    created_at  TEXT NOT NULL,
                    created_by  TEXT
                );
                CREATE TABLE IF NOT EXISTS ecommerce_columns (
                    id            INTEGER PRIMARY KEY AUTOINCREMENT,
                    dashboard_key TEXT NOT NULL REFERENCES ecommerce_dashboards(key) ON DELETE CASCADE,
                    name          TEXT NOT NULL,
                    position      INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_ecommerce_columns_dashboard ON ecommerce_columns(dashboard_key, position);
                CREATE TABLE IF NOT EXISTS ecommerce_rows (
                    id            INTEGER PRIMARY KEY AUTOINCREMENT,
                    dashboard_key TEXT NOT NULL REFERENCES ecommerce_dashboards(key) ON DELETE CASCADE,
                    position      INTEGER NOT NULL,
                    values_json   TEXT NOT NULL DEFAULT '{}',
                    updated_at    TEXT NOT NULL,
                    updated_by    TEXT
                );
                CREATE INDEX IF NOT EXISTS idx_ecommerce_rows_dashboard ON ecommerce_rows(dashboard_key, position);
                """
            )
        _schema_paths.add(path)


# ── Reading a Google Sheet once (import) ────────────────────────────────────

def _parse_sheet_url(url: str) -> tuple[str, int | None]:
    match = re.search(r"/spreadsheets/d/([a-zA-Z0-9-_]+)", url or "")
    if not match:
        raise HTTPException(status_code=400, detail="That is not a Google Sheets link.")
    gid: int | None = None
    parsed = urlparse.urlparse(url)
    for part in (parsed.query, parsed.fragment):
        values = urlparse.parse_qs(part).get("gid")
        if values and values[0].strip().isdigit():
            gid = int(values[0])
            break
    return match.group(1), gid


def _normalise_grid(raw: list[list[Any]]) -> tuple[list[str], list[list[str]]]:
    """First row becomes the headers; blank trailing rows and columns are dropped."""
    grid = [[str(cell if cell is not None else "").strip() for cell in row] for row in raw or []]
    while grid and not any(grid[-1]):
        grid.pop()
    if not grid:
        return [], []
    width = max(len(row) for row in grid)
    while width > 0 and not any(len(row) >= width and row[width - 1] for row in grid):
        width -= 1
    width = min(width, MAX_COLUMNS)
    headers = [(grid[0][i] if i < len(grid[0]) else "") or f"Column {i + 1}" for i in range(width)]
    rows = [[row[i] if i < len(row) else "" for i in range(width)] for row in grid[1:MAX_ROWS + 1]]
    return headers, rows


def fetch_sheet_grid(url: str) -> tuple[list[str], list[list[str]]]:
    """Read a sheet tab once. Tries the service account, then the public CSV export."""
    spreadsheet_id, gid = _parse_sheet_url(url)
    try:
        from services.sheets import get_sheet_title_by_gid, get_sheet_titles, read_sheet
        title = get_sheet_title_by_gid(spreadsheet_id, gid) if gid is not None else None
        if not title:
            titles = get_sheet_titles(spreadsheet_id)
            title = titles[0] if titles else "Sheet1"
        return _normalise_grid(read_sheet(spreadsheet_id, f"'{title}'!A1:ZZ"))
    except Exception:
        pass
    export = f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/export?format=csv" + (f"&gid={gid}" if gid is not None else "")
    try:
        resp = requests.get(export, timeout=30)
    except requests.RequestException as exc:
        raise HTTPException(status_code=502, detail=f"Could not reach Google Sheets: {exc}") from exc
    if resp.status_code != 200 or "text/html" in resp.headers.get("content-type", ""):
        raise HTTPException(
            status_code=400,
            detail="This sheet can't be read. In Google Sheets set Share → General access to “Anyone with the link can view”, then try again.",
        )
    resp.encoding = "utf-8"
    return _normalise_grid(list(csv.reader(io.StringIO(resp.text))))


# ── Dashboards ──────────────────────────────────────────────────────────────

def _insert_grid(db, key: str, headers: list[str], rows: list[list[str]], actor: str | None) -> None:
    col_ids = []
    for position, name in enumerate(headers):
        cur = db.execute("INSERT INTO ecommerce_columns (dashboard_key, name, position) VALUES (?,?,?)", (key, name, position))
        col_ids.append(cur.lastrowid)
    now = _now()
    db.executemany(
        "INSERT INTO ecommerce_rows (dashboard_key, position, values_json, updated_at, updated_by) VALUES (?,?,?,?,?)",
        [
            (key, position, json.dumps({str(col_ids[i]): v for i, v in enumerate(row) if v and i < len(col_ids)}, ensure_ascii=False), now, actor)
            for position, row in enumerate(rows)
        ],
    )


def _legacy_cache_grid(legacy_key: str) -> list[list[Any]] | None:
    with get_db() as db:
        exists = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ecommerce_sheet_cache'").fetchone()
        row = db.execute("SELECT raw_data_json FROM ecommerce_sheet_cache WHERE sheet_key=?", (legacy_key,)).fetchone() if exists else None
    if not row:
        return None
    try:
        value = json.loads(row["raw_data_json"])
    except (TypeError, ValueError):
        return None
    return value if isinstance(value, list) else None


def _seed_built_in(key: str) -> None:
    """Create a built-in dashboard the first time it is opened."""
    spec = BUILT_IN[key]
    with _seed_lock:
        with get_db() as db:
            if db.execute("SELECT 1 FROM ecommerce_dashboards WHERE key=?", (key,)).fetchone():
                return
        # Prefer the DB copy that already holds people's edits over the sheet.
        cached = _legacy_cache_grid(spec["legacy_key"])
        url = getattr(settings, spec["url_setting"], "")
        # A failed first read is raised, not saved: an empty seed would be permanent.
        headers, rows = _normalise_grid(cached) if cached is not None else fetch_sheet_grid(url)
        with get_db(write=True) as db:
            if db.execute("SELECT 1 FROM ecommerce_dashboards WHERE key=?", (key,)).fetchone():
                return
            db.execute(
                "INSERT INTO ecommerce_dashboards (key, label, built_in, source_url, created_at, created_by) VALUES (?,?,?,?,?,?)",
                (key, spec["label"], 1, url, _now(), "system"),
            )
            _insert_grid(db, key, headers or ["Column 1"], rows, "system")


def _require_dashboard(db, key: str):
    row = db.execute("SELECT * FROM ecommerce_dashboards WHERE key=?", (key,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Dashboard not found")
    return row


def list_dashboards() -> list[dict]:
    ensure_schema()
    for key in BUILT_IN:
        try:
            _seed_built_in(key)
        except HTTPException:
            pass  # Retried when that dashboard is opened, where the error is shown.
    with get_db() as db:
        rows = db.execute("SELECT key, label, built_in, created_at FROM ecommerce_dashboards ORDER BY built_in DESC, label COLLATE NOCASE").fetchall()
    return [{"key": r["key"], "label": r["label"], "built_in": bool(r["built_in"]), "created_at": r["created_at"]} for r in rows]


def get_dashboard(key: str) -> dict:
    ensure_schema()
    if key in BUILT_IN:
        _seed_built_in(key)
    with get_db() as db:
        dash = _require_dashboard(db, key)
        columns = db.execute("SELECT id, name FROM ecommerce_columns WHERE dashboard_key=? ORDER BY position, id", (key,)).fetchall()
        rows = db.execute("SELECT id, values_json FROM ecommerce_rows WHERE dashboard_key=? ORDER BY position, id", (key,)).fetchall()
    return {
        "key": dash["key"],
        "label": dash["label"],
        "built_in": bool(dash["built_in"]),
        "created_at": dash["created_at"],
        "columns": [{"id": c["id"], "name": c["name"]} for c in columns],
        "rows": [{"id": r["id"], "values": json.loads(r["values_json"] or "{}")} for r in rows],
    }


def create_dashboard(label: str, fields: list[str], initial_rows: int, source_url: str | None, actor: str | None) -> dict:
    ensure_schema()
    label = label.strip()
    if not label:
        raise HTTPException(status_code=400, detail="Dashboard name is required")
    if source_url:
        headers, rows = fetch_sheet_grid(source_url.strip())
        if not headers:
            raise HTTPException(status_code=400, detail="That sheet tab is empty.")
    else:
        seen: set[str] = set()
        headers = []
        for field in fields:
            name = str(field).strip()
            if name and name.casefold() not in seen:
                headers.append(name)
                seen.add(name.casefold())
        if not headers:
            raise HTTPException(status_code=400, detail="Add at least one field")
        rows = [[""] * len(headers) for _ in range(initial_rows)]
    slug = re.sub(r"[^a-z0-9]+", "-", label.lower()).strip("-")[:48] or "dashboard"
    key = f"{slug}-{int(time.time() * 1000) % 10_000_000}"
    with get_db(write=True) as db:
        db.execute(
            "INSERT INTO ecommerce_dashboards (key, label, built_in, source_url, created_at, created_by) VALUES (?,?,0,?,?,?)",
            (key, label, source_url or None, _now(), actor),
        )
        _insert_grid(db, key, headers, rows, actor)
    return get_dashboard(key)


def rename_dashboard(key: str, label: str) -> dict:
    ensure_schema()
    label = label.strip()
    if not label:
        raise HTTPException(status_code=400, detail="Dashboard name is required")
    with get_db(write=True) as db:
        _require_dashboard(db, key)
        db.execute("UPDATE ecommerce_dashboards SET label=? WHERE key=?", (label, key))
    return {"key": key, "label": label}


# ── Grid edits ──────────────────────────────────────────────────────────────

def update_cells(key: str, updates: list[dict], actor: str | None) -> int:
    ensure_schema()
    by_row: dict[int, dict[str, str]] = {}
    for update in updates:
        by_row.setdefault(int(update["row_id"]), {})[str(int(update["col_id"]))] = str(update.get("value") or "")
    with get_db(write=True) as db:
        _require_dashboard(db, key)
        valid_cols = {str(r["id"]) for r in db.execute("SELECT id FROM ecommerce_columns WHERE dashboard_key=?", (key,))}
        now, count = _now(), 0
        for row_id, cells in by_row.items():
            row = db.execute("SELECT values_json FROM ecommerce_rows WHERE id=? AND dashboard_key=?", (row_id, key)).fetchone()
            if not row:
                continue
            values = json.loads(row["values_json"] or "{}")
            for col_id, value in cells.items():
                if col_id not in valid_cols:
                    continue
                if value:
                    values[col_id] = value
                else:
                    values.pop(col_id, None)
                count += 1
            db.execute("UPDATE ecommerce_rows SET values_json=?, updated_at=?, updated_by=? WHERE id=?",
                       (json.dumps(values, ensure_ascii=False), now, actor, row_id))
    return count


def add_rows(key: str, count: int, actor: str | None) -> list[dict]:
    ensure_schema()
    with get_db(write=True) as db:
        _require_dashboard(db, key)
        total = db.execute("SELECT COUNT(*) FROM ecommerce_rows WHERE dashboard_key=?", (key,)).fetchone()[0]
        if total + count > MAX_ROWS:
            raise HTTPException(status_code=400, detail=f"A dashboard can hold at most {MAX_ROWS} rows")
        start = db.execute("SELECT COALESCE(MAX(position), -1) + 1 FROM ecommerce_rows WHERE dashboard_key=?", (key,)).fetchone()[0]
        now, created = _now(), []
        for offset in range(count):
            cur = db.execute("INSERT INTO ecommerce_rows (dashboard_key, position, values_json, updated_at, updated_by) VALUES (?,?,'{}',?,?)",
                             (key, start + offset, now, actor))
            created.append({"id": cur.lastrowid, "values": {}})
    return created


def add_column(key: str, name: str) -> dict:
    ensure_schema()
    name = name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Column name cannot be empty")
    with get_db(write=True) as db:
        _require_dashboard(db, key)
        total = db.execute("SELECT COUNT(*) FROM ecommerce_columns WHERE dashboard_key=?", (key,)).fetchone()[0]
        if total >= MAX_COLUMNS:
            raise HTTPException(status_code=400, detail=f"A dashboard can hold at most {MAX_COLUMNS} columns")
        position = db.execute("SELECT COALESCE(MAX(position), -1) + 1 FROM ecommerce_columns WHERE dashboard_key=?", (key,)).fetchone()[0]
        cur = db.execute("INSERT INTO ecommerce_columns (dashboard_key, name, position) VALUES (?,?,?)", (key, name, position))
    return {"id": cur.lastrowid, "name": name}


def rename_column(key: str, col_id: int, name: str) -> dict:
    ensure_schema()
    name = name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Column name cannot be empty")
    with get_db(write=True) as db:
        _require_dashboard(db, key)
        if not db.execute("UPDATE ecommerce_columns SET name=? WHERE id=? AND dashboard_key=?", (name, col_id, key)).rowcount:
            raise HTTPException(status_code=404, detail="Column not found")
    return {"id": col_id, "name": name}


def paste_block(key: str, start_row: int, start_col: int, block: list[list[str]], header_row: bool, actor: str | None) -> dict:
    """Paste a block from Sheets/Excel at (start_row, start_col); the grid grows to fit.

    With header_row, the block's first line renames the columns it lands on.
    """
    ensure_schema()
    if not block:
        return get_dashboard(key)
    heads = block[0] if header_row else None
    body = block[1:] if header_row else block
    width = max(len(line) for line in block)
    with get_db(write=True) as db:
        _require_dashboard(db, key)
        columns = [dict(r) for r in db.execute("SELECT id, name, position FROM ecommerce_columns WHERE dashboard_key=? ORDER BY position, id", (key,))]
        needed_cols = start_col + width
        if needed_cols > MAX_COLUMNS:
            raise HTTPException(status_code=400, detail=f"A dashboard can hold at most {MAX_COLUMNS} columns")
        next_col_pos = (columns[-1]["position"] + 1) if columns else 0
        while len(columns) < needed_cols:
            name = f"Column {len(columns) + 1}"
            cur = db.execute("INSERT INTO ecommerce_columns (dashboard_key, name, position) VALUES (?,?,?)", (key, name, next_col_pos))
            columns.append({"id": cur.lastrowid, "name": name, "position": next_col_pos})
            next_col_pos += 1
        if heads:
            for offset, name in enumerate(heads):
                if name.strip():
                    db.execute("UPDATE ecommerce_columns SET name=? WHERE id=?", (name.strip(), columns[start_col + offset]["id"]))
        rows = [dict(r) for r in db.execute("SELECT id, position, values_json FROM ecommerce_rows WHERE dashboard_key=? ORDER BY position, id", (key,))]
        needed_rows = start_row + len(body)
        if needed_rows > MAX_ROWS:
            raise HTTPException(status_code=400, detail=f"A dashboard can hold at most {MAX_ROWS} rows")
        now = _now()
        next_row_pos = (rows[-1]["position"] + 1) if rows else 0
        while len(rows) < needed_rows:
            cur = db.execute("INSERT INTO ecommerce_rows (dashboard_key, position, values_json, updated_at, updated_by) VALUES (?,?,'{}',?,?)",
                             (key, next_row_pos, now, actor))
            rows.append({"id": cur.lastrowid, "position": next_row_pos, "values_json": "{}"})
            next_row_pos += 1
        for r_offset, line in enumerate(body):
            row = rows[start_row + r_offset]
            values = json.loads(row["values_json"] or "{}")
            for c_offset, value in enumerate(line):
                col_id = str(columns[start_col + c_offset]["id"])
                if value.strip():
                    values[col_id] = value
                else:
                    values.pop(col_id, None)
            db.execute("UPDATE ecommerce_rows SET values_json=?, updated_at=?, updated_by=? WHERE id=?",
                       (json.dumps(values, ensure_ascii=False), now, actor, row["id"]))
    return get_dashboard(key)


# ── Deletes (payloads for the Recycle Bin) ──────────────────────────────────

def delete_rows(key: str, row_ids: list[int]) -> dict:
    ensure_schema()
    with get_db(write=True) as db:
        dash = _require_dashboard(db, key)
        placeholders = ",".join("?" for _ in row_ids)
        rows = [dict(r) for r in db.execute(
            f"SELECT id, position, values_json, updated_at, updated_by FROM ecommerce_rows WHERE dashboard_key=? AND id IN ({placeholders})",
            (key, *row_ids),
        )]
        if not rows:
            raise HTTPException(status_code=404, detail="Rows not found")
        columns = {str(r["id"]): r["name"] for r in db.execute("SELECT id, name FROM ecommerce_columns WHERE dashboard_key=?", (key,))}
        db.execute(f"DELETE FROM ecommerce_rows WHERE dashboard_key=? AND id IN ({placeholders})", (key, *[r["id"] for r in rows]))
    return {"dashboard_key": key, "dashboard_label": dash["label"], "rows": rows, "column_names": columns}


def delete_column(key: str, col_id: int) -> dict:
    ensure_schema()
    with get_db(write=True) as db:
        dash = _require_dashboard(db, key)
        column = db.execute("SELECT id, name, position FROM ecommerce_columns WHERE id=? AND dashboard_key=?", (col_id, key)).fetchone()
        if not column:
            raise HTTPException(status_code=404, detail="Column not found")
        if db.execute("SELECT COUNT(*) FROM ecommerce_columns WHERE dashboard_key=?", (key,)).fetchone()[0] <= 1:
            raise HTTPException(status_code=400, detail="A dashboard needs at least one column")
        values: dict[str, str] = {}
        cid = str(col_id)
        for row in db.execute("SELECT id, values_json FROM ecommerce_rows WHERE dashboard_key=?", (key,)).fetchall():
            data = json.loads(row["values_json"] or "{}")
            if cid in data:
                values[str(row["id"])] = data.pop(cid)
                db.execute("UPDATE ecommerce_rows SET values_json=? WHERE id=?", (json.dumps(data, ensure_ascii=False), row["id"]))
        db.execute("DELETE FROM ecommerce_columns WHERE id=?", (col_id,))
    return {"dashboard_key": key, "dashboard_label": dash["label"], "column": dict(column), "values": values}


def delete_dashboard(key: str) -> dict:
    ensure_schema()
    with get_db(write=True) as db:
        dash = dict(_require_dashboard(db, key))
        if dash["built_in"]:
            raise HTTPException(status_code=400, detail="Built-in dashboards can't be deleted")
        columns = [dict(r) for r in db.execute("SELECT id, name, position FROM ecommerce_columns WHERE dashboard_key=?", (key,))]
        rows = [dict(r) for r in db.execute("SELECT id, position, values_json, updated_at, updated_by FROM ecommerce_rows WHERE dashboard_key=?", (key,))]
        db.execute("DELETE FROM ecommerce_rows WHERE dashboard_key=?", (key,))
        db.execute("DELETE FROM ecommerce_columns WHERE dashboard_key=?", (key,))
        db.execute("DELETE FROM ecommerce_dashboards WHERE key=?", (key,))
    return {"dashboard": dash, "columns": columns, "rows": rows}


# ── Restore (called by the Recycle Bin) ─────────────────────────────────────

ENTITY_TYPES = {"ecommerce_rows", "ecommerce_column", "ecommerce_dashboard"}


def can_restore(entity_type: str, payload: object) -> bool:
    if not isinstance(payload, dict):
        return False
    if entity_type == "ecommerce_rows":
        return bool(payload.get("dashboard_key")) and isinstance(payload.get("rows"), list) and bool(payload["rows"])
    if entity_type == "ecommerce_column":
        return bool(payload.get("dashboard_key")) and isinstance(payload.get("column"), dict) and isinstance(payload.get("values"), dict)
    if entity_type == "ecommerce_dashboard":
        return isinstance(payload.get("dashboard"), dict) and isinstance(payload.get("columns"), list) and isinstance(payload.get("rows"), list)
    return False


def restore_deleted(entity_type: str, payload: dict, *, bin_id: int, restored_by: str | None) -> dict:
    """Put a deleted item back and mark the bin entry restored in ONE transaction."""
    ensure_schema()
    with get_db(write=True) as db:
        claimed = db.execute("UPDATE recycle_bin SET restored_at=datetime('now'), restored_by=? WHERE id=? AND restored_at IS NULL",
                             (restored_by, bin_id)).rowcount
        if not claimed:
            raise HTTPException(status_code=409, detail="Already restored. Refresh the bin to see its current status.")

        if entity_type == "ecommerce_dashboard":
            dash = payload["dashboard"]
            if db.execute("SELECT 1 FROM ecommerce_dashboards WHERE key=?", (dash["key"],)).fetchone():
                raise HTTPException(status_code=409, detail="That dashboard already exists; nothing was changed.")
            db.execute("INSERT INTO ecommerce_dashboards (key, label, built_in, source_url, created_at, created_by) VALUES (?,?,?,?,?,?)",
                       (dash["key"], dash["label"], 0, dash.get("source_url"), dash["created_at"], dash.get("created_by")))
            for col in payload["columns"]:
                db.execute("INSERT INTO ecommerce_columns (id, dashboard_key, name, position) VALUES (?,?,?,?)",
                           (col["id"], dash["key"], col["name"], col["position"]))
            for row in payload["rows"]:
                db.execute("INSERT INTO ecommerce_rows (id, dashboard_key, position, values_json, updated_at, updated_by) VALUES (?,?,?,?,?,?)",
                           (row["id"], dash["key"], row["position"], row["values_json"], row["updated_at"], row.get("updated_by")))
            return {"dashboard": dash["key"], "rowsRestored": len(payload["rows"])}

        key = payload["dashboard_key"]
        if not db.execute("SELECT 1 FROM ecommerce_dashboards WHERE key=?", (key,)).fetchone():
            raise HTTPException(status_code=409, detail="Its dashboard no longer exists. Restore the dashboard first.")

        if entity_type == "ecommerce_rows":
            ids = [int(r["id"]) for r in payload["rows"]]
            placeholders = ",".join("?" for _ in ids)
            if db.execute(f"SELECT 1 FROM ecommerce_rows WHERE id IN ({placeholders})", ids).fetchone():
                raise HTTPException(status_code=409, detail="One of these rows already exists again; nothing was changed.")
            live_cols = {str(r["id"]) for r in db.execute("SELECT id FROM ecommerce_columns WHERE dashboard_key=?", (key,))}
            for row in payload["rows"]:
                values = {k: v for k, v in json.loads(row["values_json"] or "{}").items() if k in live_cols}
                db.execute("INSERT INTO ecommerce_rows (id, dashboard_key, position, values_json, updated_at, updated_by) VALUES (?,?,?,?,?,?)",
                           (row["id"], key, row["position"], json.dumps(values, ensure_ascii=False), _now(), restored_by))
            return {"rowsRestored": len(ids)}

        if entity_type == "ecommerce_column":
            column = payload["column"]
            if db.execute("SELECT 1 FROM ecommerce_columns WHERE id=?", (column["id"],)).fetchone():
                raise HTTPException(status_code=409, detail="That column already exists again; nothing was changed.")
            db.execute("INSERT INTO ecommerce_columns (id, dashboard_key, name, position) VALUES (?,?,?,?)",
                       (column["id"], key, column["name"], column["position"]))
            cid, refilled = str(column["id"]), 0
            for row_id, value in payload["values"].items():
                row = db.execute("SELECT values_json FROM ecommerce_rows WHERE id=? AND dashboard_key=?", (int(row_id), key)).fetchone()
                if not row:
                    continue
                data = json.loads(row["values_json"] or "{}")
                data.setdefault(cid, value)
                db.execute("UPDATE ecommerce_rows SET values_json=? WHERE id=?", (json.dumps(data, ensure_ascii=False), int(row_id)))
                refilled += 1
            return {"column": column["name"], "rowsRestored": refilled}
    raise HTTPException(status_code=400, detail="Unsupported Ecommerce deletion")
