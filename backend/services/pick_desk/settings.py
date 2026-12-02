"""Pick Desk settings and the RuleContext built from the database.

Settings live in pick_desk_settings as JSON text. Keys used so far:
  sale_style_prefixes  list[str]   Owner edits; default ["AP1E"]
  style_overrides      list[str]   Owner edits; default ["D-RM4431P"]
Later phases add per-store ingest switches (P8).
"""
from __future__ import annotations

import json
import sqlite3
from datetime import datetime

from . import rules
from .days import iso, utc_now

DEFAULTS = {
    "sale_style_prefixes": list(rules.DEFAULT_SALE_STYLE_PREFIXES),
    "style_overrides": list(rules.DEFAULT_STYLE_OVERRIDES),
}


def get_setting(conn: sqlite3.Connection, key: str, default=None):
    row = conn.execute("SELECT value FROM pick_desk_settings WHERE key = ?", (key,)).fetchone()
    if row is None:
        return DEFAULTS.get(key, default) if default is None else default
    try:
        return json.loads(row[0])
    except (TypeError, ValueError):
        return DEFAULTS.get(key, default) if default is None else default


def set_setting(conn: sqlite3.Connection, key: str, value, *, actor: str,
                now: datetime | None = None) -> None:
    if not (actor or "").strip():
        raise rules.RuleError("no_actor", "Every change needs a person or system actor.")
    conn.execute(
        "INSERT INTO pick_desk_settings (key, value, updated_by, updated_at) VALUES (?,?,?,?) "
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_by=excluded.updated_by, "
        "updated_at=excluded.updated_at",
        (key, json.dumps(value), actor, iso(now or utc_now())))


def set_prefix_list(conn, key: str, values, *, actor: str, now: datetime | None = None) -> list[str]:
    """Save sale_style_prefixes or style_overrides (trimmed, no blanks, no repeats)."""
    if key not in DEFAULTS:
        raise rules.RuleError("bad_setting", f"Unknown list: {key}.")
    clean: list[str] = []
    for v in values or []:
        v = str(v).strip()
        if v and v.upper() not in {c.upper() for c in clean}:
            clean.append(v)
    set_setting(conn, key, clean, actor=actor, now=now)
    return clean


def load_rule_context(conn: sqlite3.Connection) -> rules.RuleContext:
    """The rules module is pure, so everything it needs is read here, once per
    request or import: active closeouts, rack memory and the editable lists."""
    closeouts = frozenset(r[0] for r in conn.execute(
        "SELECT style FROM closeout_styles WHERE active = 1"))
    memory = {r[0]: r[1] for r in conn.execute("SELECT style, rack FROM rack_memory WHERE rack <> ''")}
    return rules.RuleContext(
        sale_style_prefixes=tuple(get_setting(conn, "sale_style_prefixes")),
        style_overrides=tuple(get_setting(conn, "style_overrides")),
        closeout_styles=closeouts,
        rack_memory=memory,
    )
