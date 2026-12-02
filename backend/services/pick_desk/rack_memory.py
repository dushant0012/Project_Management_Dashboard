"""Rack memory: the last rack a person set for a style (Warehouse and Wholesale only).

Setting a rack on a Warehouse/Wholesale line writes rack_memory, then fills every
non-archived line of the same style in those two sections whose rack is empty,
all in the caller's transaction. A rack that already has a value is never
overwritten. Sale lines never write memory (their rack comes from the SKU).
Vendor pickups never have a rack.
"""
from __future__ import annotations

import sqlite3
from datetime import datetime

from . import repo, rules
from .days import iso, utc_now


def get_memory(conn, style: str) -> str:
    row = conn.execute("SELECT rack FROM rack_memory WHERE style = ?", (style,)).fetchone()
    return row[0] if row else ""


def list_memory(conn) -> list[dict]:
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    return [dict(r) for r in cur.execute("SELECT * FROM rack_memory ORDER BY style")]


def _write_memory(conn, style: str, rack: str, actor: str, ts: str) -> None:
    conn.execute(
        "INSERT INTO rack_memory (style, rack, set_by, set_at, created_at, updated_at) "
        "VALUES (?,?,?,?,?,?) ON CONFLICT(style) DO UPDATE SET rack=excluded.rack, "
        "set_by=excluded.set_by, set_at=excluded.set_at, updated_at=excluded.updated_at",
        (style, rack, actor, ts, ts, ts))


def fill_style(conn, style: str, rack: str, *, actor: str, now: datetime | None = None,
               skip_id: str | None = None) -> list[dict]:
    """Give ``rack`` to every non-archived Warehouse/Wholesale line of ``style``
    whose rack is empty. Returns the updated lines (version already bumped)."""
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    rows = cur.execute(
        "SELECT id, version FROM pick_lines WHERE style = ? AND archived_at IS NULL "
        "AND section IN ('warehouse','wholesale') AND rack = '' AND id IS NOT ?",
        (style, skip_id)).fetchall()
    return [repo.update_line(conn, r["id"], {"rack": rack}, version=r["version"], actor=actor,
                             now=now, rack_source="memory") for r in rows]


def set_rack(conn, line_id: str, rack: str, *, version: int, actor: str,
             now: datetime | None = None) -> dict:
    """Set (or clear) a line's rack. For Warehouse/Wholesale with a rack this
    also writes memory and fills empty same-style lines.

    Returns {"line": updated line, "filled": [other lines filled], "filled_count": n}.
    """
    now = now or utc_now()
    line = repo.update_line(conn, line_id, {"rack": rack}, version=version, actor=actor, now=now)
    filled: list[dict] = []
    rack = line["rack"]
    if rack and line["section"] in rules.RACK_SECTIONS:
        _write_memory(conn, line["style"], rack, actor, iso(now))
        filled = fill_style(conn, line["style"], rack, actor=actor, now=now, skip_id=line["id"])
    return {"line": line, "filled": filled, "filled_count": len(filled)}


def put_memory(conn, style: str, rack: str, *, actor: str, now: datetime | None = None) -> dict:
    """Lead/Owner edit of one style's remembered rack (PUT /rack-memory/:style).
    Also fills empty same-style lines. Returns {"style", "rack", "filled_count"}."""
    style = (style or "").strip()
    rack = (rack or "").strip()
    if not style:
        raise rules.RuleError("no_style", "Add a style.", "style")
    if not rack.isdigit():
        raise rules.RuleError("bad_rack", "Rack must be a number.", "rack")
    if not (actor or "").strip():
        raise rules.RuleError("no_actor", "Every change needs a person or system actor.")
    now = now or utc_now()
    _write_memory(conn, style, rack, actor, iso(now))
    filled = fill_style(conn, style, rack, actor=actor, now=now)
    return {"style": style, "rack": rack, "filled_count": len(filled)}


def load_memory(conn, rows, *, actor: str = "system", now: datetime | None = None) -> dict:
    """One-time load for the P9 import. ``rows`` is (style, rack) in sheet order;
    the latest per style wins. Does not touch existing lines. Returns counts."""
    ts = iso(now or utc_now())
    latest: dict[str, str] = {}
    skipped = 0
    for style, rack in rows:
        style, rack = str(style or "").strip(), str(rack or "").strip()
        if not style or not rack.isdigit():
            skipped += 1
            continue
        latest[style] = rack
    for style, rack in latest.items():
        _write_memory(conn, style, rack, actor, ts)
    return {"styles": len(latest), "skipped": skipped}
