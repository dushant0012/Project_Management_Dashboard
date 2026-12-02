"""Small shared state every v2 page gets: its team workspace and per-row notes.

- v2_workspace: the page's Plan / Audits / Skills (goal, numbers, team…), one
  JSON document per page. Seeded from the source's snapshot the first time.
- v2_record_meta: per row — owner, pinned, and findings someone dismissed
  ("not a problem", with a reason and an until-date).
"""

from __future__ import annotations

import json
from datetime import date, timedelta
from typing import Any

from database import get_db

_ready = False


def ensure_schema() -> None:
    global _ready
    if _ready:
        return
    with get_db(write=True) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS v2_workspace (
                page_key   TEXT PRIMARY KEY,
                data       TEXT NOT NULL,
                updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_by TEXT
            );
            CREATE TABLE IF NOT EXISTS v2_record_meta (
                page_key   TEXT NOT NULL,
                row_id     TEXT NOT NULL,
                owner      TEXT,
                pinned     INTEGER NOT NULL DEFAULT 0,
                dismissed  TEXT NOT NULL DEFAULT '{}',
                updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                PRIMARY KEY (page_key, row_id)
            );
            """
        )
        # Work on one record: who, when, how, what happened, how many (the Work tab on every pop-up).
        conn.execute(
            """CREATE TABLE IF NOT EXISTS v2_work_log (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                page_key    TEXT NOT NULL,
                row_id      TEXT NOT NULL,
                row_title   TEXT,
                occurred_on TEXT NOT NULL,
                who         TEXT NOT NULL,
                how         TEXT,
                what        TEXT NOT NULL,
                outcome     TEXT,
                qty         INTEGER,
                created_by  TEXT,
                created_at  TEXT NOT NULL DEFAULT (datetime('now'))
            )"""
        )
        conn.execute("CREATE INDEX IF NOT EXISTS idx_v2_work_row ON v2_work_log(page_key, row_id, occurred_on DESC)")
        cols = {r["name"] for r in conn.execute("PRAGMA table_info(v2_record_meta)")}
        if "custom" not in cols:
            # Values for the columns a team adds itself (Customize → Add a column).
            conn.execute("ALTER TABLE v2_record_meta ADD COLUMN custom TEXT NOT NULL DEFAULT '{}'")
    _ready = True


# ── Workspace ────────────────────────────────────────────────────────────


def get_workspace(page: str, seed: dict[str, Any] | None) -> dict[str, Any]:
    ensure_schema()
    with get_db() as conn:
        row = conn.execute("SELECT data, updated_at, updated_by FROM v2_workspace WHERE page_key = ?", (page,)).fetchone()
    if row:
        data = json.loads(row["data"])
        data["_updated_at"] = row["updated_at"]
        data["_updated_by"] = row["updated_by"]
        return data
    if seed:
        save_workspace(page, seed, by="seed")
        return dict(seed)
    return {}


def save_workspace(page: str, data: dict[str, Any], *, by: str) -> dict[str, Any]:
    ensure_schema()
    clean = {k: v for k, v in data.items() if not k.startswith("_")}
    with get_db(write=True) as conn:
        conn.execute(
            "INSERT INTO v2_workspace (page_key, data, updated_by) VALUES (?, ?, ?)"
            " ON CONFLICT(page_key) DO UPDATE SET data = excluded.data, updated_by = excluded.updated_by, updated_at = datetime('now')",
            (page, json.dumps(clean, ensure_ascii=False), by),
        )
    return get_workspace(page, None)


# ── Row meta ─────────────────────────────────────────────────────────────


def _parse(row) -> dict[str, Any]:
    dismissed = json.loads(row["dismissed"] or "{}")
    today = date.today().isoformat()
    # Expired dismissals come back on their own.
    live = {k: v for k, v in dismissed.items() if not v.get("until") or v["until"] >= today}
    try:
        custom = json.loads(row["custom"] or "{}")
    except (IndexError, KeyError, ValueError):
        custom = {}
    return {"owner": row["owner"] or "", "pinned": bool(row["pinned"]), "dismissed": live, "custom": custom}


def all_meta(page: str) -> dict[str, dict[str, Any]]:
    ensure_schema()
    with get_db() as conn:
        rows = conn.execute("SELECT row_id, owner, pinned, dismissed, custom FROM v2_record_meta WHERE page_key = ?", (page,)).fetchall()
    return {r["row_id"]: _parse(r) for r in rows}


def update_meta(page: str, row_id: str, change: dict[str, Any], user: dict) -> dict[str, Any]:
    """change: {owner?, pinned?, dismiss?: {key, reason, days?}, restore?: key, custom?: {column: value|None}}"""
    ensure_schema()
    with get_db(write=True) as conn:
        row = conn.execute("SELECT owner, pinned, dismissed, custom FROM v2_record_meta WHERE page_key = ? AND row_id = ?", (page, row_id)).fetchone()
        owner = row["owner"] if row else ""
        pinned = int(row["pinned"]) if row else 0
        dismissed = json.loads(row["dismissed"]) if row else {}
        custom = json.loads(row["custom"] or "{}") if row else {}
        for k, v in (change.get("custom") or {}).items():
            if v is None or v == "":
                custom.pop(str(k), None)
            else:
                custom[str(k)[:60]] = v if isinstance(v, (int, float)) else str(v)[:1000]
        if "owner" in change:
            owner = str(change["owner"] or "")
        if "pinned" in change:
            pinned = 1 if change["pinned"] else 0
        if change.get("dismiss"):
            d = change["dismiss"]
            days = d.get("days")
            dismissed[str(d["key"])] = {
                "reason": str(d.get("reason") or "")[:300],
                "by": user.get("name") or user.get("email") or "Someone",
                "at": date.today().isoformat(),
                "until": (date.today() + timedelta(days=int(days))).isoformat() if days else None,
            }
        if change.get("restore"):
            dismissed.pop(str(change["restore"]), None)
        conn.execute(
            "INSERT INTO v2_record_meta (page_key, row_id, owner, pinned, dismissed, custom) VALUES (?, ?, ?, ?, ?, ?)"
            " ON CONFLICT(page_key, row_id) DO UPDATE SET owner = excluded.owner, pinned = excluded.pinned,"
            " dismissed = excluded.dismissed, custom = excluded.custom, updated_at = datetime('now')",
            (page, row_id, owner, pinned, json.dumps(dismissed, ensure_ascii=False), json.dumps(custom, ensure_ascii=False)),
        )
        saved = conn.execute("SELECT owner, pinned, dismissed, custom FROM v2_record_meta WHERE page_key = ? AND row_id = ?", (page, row_id)).fetchone()
    return _parse(saved)


# ── Work log ─────────────────────────────────────────────────────────────


def list_work(page: str, row_id: str) -> list[dict[str, Any]]:
    ensure_schema()
    with get_db() as conn:
        rows = conn.execute(
            "SELECT * FROM v2_work_log WHERE page_key = ? AND row_id = ? ORDER BY occurred_on DESC, id DESC LIMIT 200", (page, row_id)
        ).fetchall()
    return [dict(r) for r in rows]


def add_work(page: str, row_id: str, data: dict[str, Any], user: dict) -> dict[str, Any]:
    ensure_schema()
    what = str(data.get("what") or "").strip()
    if not what:
        raise ValueError("Say what was done")
    on = str(data.get("occurred_on") or date.today().isoformat())[:10]
    date.fromisoformat(on)
    qty = data.get("qty")
    qty = int(qty) if qty not in (None, "") else None
    me = user.get("name") or user.get("email") or "Someone"
    who = str(data.get("who") or me).strip()[:120] or me
    with get_db(write=True) as conn:
        cur = conn.execute(
            "INSERT INTO v2_work_log (page_key, row_id, row_title, occurred_on, who, how, what, outcome, qty, created_by) VALUES (?,?,?,?,?,?,?,?,?,?)",
            (page, row_id, str(data.get("row_title") or "")[:200], on, who, str(data.get("how") or "")[:60], what[:1000],
             str(data.get("outcome") or "")[:120], qty, me),
        )
        row = conn.execute("SELECT * FROM v2_work_log WHERE id = ?", (cur.lastrowid,)).fetchone()
    return dict(row)


def delete_work(page: str, work_id: int, user: dict) -> None:
    ensure_schema()
    me = user.get("name") or user.get("email") or ""
    with get_db(write=True) as conn:
        row = conn.execute("SELECT created_by FROM v2_work_log WHERE id = ? AND page_key = ?", (work_id, page)).fetchone()
        if not row:
            raise ValueError("Not found")
        if row["created_by"] != me and user.get("role") != "admin":
            raise PermissionError("Only the person who logged it (or an admin) can remove it")
        conn.execute("DELETE FROM v2_work_log WHERE id = ?", (work_id,))


def work_between(page: str, since: str) -> list[dict[str, Any]]:
    ensure_schema()
    with get_db() as conn:
        q = "SELECT * FROM v2_work_log WHERE occurred_on >= ?" + ("" if page == "tasks" else " AND page_key = ?")
        rows = conn.execute(q + " ORDER BY occurred_on DESC, id DESC LIMIT 1000", (since,) if page == "tasks" else (since, page)).fetchall()
    return [dict(r) for r in rows]
