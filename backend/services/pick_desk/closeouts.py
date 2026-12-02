"""closeout_styles: replaces the sheet's Closeouts tab and the YES/NO column.

A style is a closeout while its row is active. "Removing" a style sets
active = 0 (rows are never hard-deleted); the flag clears on the next load.
Edit access is Lead and Owner only; the route layer checks that.
"""
from __future__ import annotations

import sqlite3
from datetime import datetime
from typing import Iterable

from . import rules
from .days import iso, utc_now


def _price(value, field: str):
    if value is None or str(value).strip() == "":
        return None
    try:
        price = float(str(value).replace("$", "").replace(",", "").strip())
    except ValueError:
        raise rules.RuleError("bad_price", f"{field.replace('_', ' ').capitalize()} must be a number.", field)
    if price < 0:
        raise rules.RuleError("bad_price", f"{field.replace('_', ' ').capitalize()} cannot be negative.", field)
    return price


def _find(conn, style: str) -> sqlite3.Row | None:
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    return cur.execute("SELECT * FROM closeout_styles WHERE upper(style) = upper(?)", (style,)).fetchone()


def list_closeouts(conn, *, active_only: bool = False) -> list[dict]:
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    sql = "SELECT * FROM closeout_styles" + (" WHERE active = 1" if active_only else "") + " ORDER BY style"
    return [dict(r) | {"active": bool(r["active"])} for r in cur.execute(sql)]


def active_styles(conn) -> frozenset[str]:
    return frozenset(r[0] for r in conn.execute("SELECT style FROM closeout_styles WHERE active = 1"))


def upsert_closeout(conn, style: str, *, style_number: str = "", color: str = "",
                    retail_price=None, closeout_price=None, active: bool = True,
                    now: datetime | None = None) -> dict:
    """Add or update one closeout style. Matches an existing row ignoring case."""
    style = (style or "").strip()
    if not style:
        raise rules.RuleError("no_style", "Add a style.", "style")
    retail = _price(retail_price, "retail_price")
    closeout = _price(closeout_price, "closeout_price")
    ts = iso(now or utc_now())
    existing = _find(conn, style)
    if existing:
        conn.execute(
            "UPDATE closeout_styles SET style_number=?, color=?, retail_price=?, closeout_price=?, "
            "active=?, updated_at=? WHERE style=?",
            ((style_number or "").strip(), (color or "").strip(), retail, closeout,
             int(bool(active)), ts, existing["style"]))
        key = existing["style"]
    else:
        conn.execute(
            "INSERT INTO closeout_styles (style, style_number, color, retail_price, closeout_price, "
            "active, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
            (style, (style_number or "").strip(), (color or "").strip(), retail, closeout,
             int(bool(active)), ts, ts))
        key = style
    row = _find(conn, key)
    return dict(row) | {"active": bool(row["active"])}


def set_active(conn, style: str, active: bool, *, now: datetime | None = None) -> dict:
    row = _find(conn, (style or "").strip())
    if row is None:
        raise rules.RuleError("not_found", "That style is not on the closeout list.", "style")
    conn.execute("UPDATE closeout_styles SET active=?, updated_at=? WHERE style=?",
                 (int(bool(active)), iso(now or utc_now()), row["style"]))
    return dict(_find(conn, row["style"])) | {"active": bool(active)}


def load_closeouts(conn, rows: Iterable[dict], *, now: datetime | None = None) -> dict:
    """One-time load from the Closeouts tab (used by the P9 import).
    Returns counts. Blank styles are skipped and counted."""
    added = updated = skipped = 0
    for r in rows:
        style = str(r.get("style") or "").strip()
        if not style:
            skipped += 1
            continue
        existed = _find(conn, style) is not None
        upsert_closeout(conn, style, style_number=r.get("style_number", ""), color=r.get("color", ""),
                        retail_price=r.get("retail_price"), closeout_price=r.get("closeout_price"),
                        active=r.get("active", True), now=now)
        if existed:
            updated += 1
        else:
            added += 1
    return {"added": added, "updated": updated, "skipped_blank": skipped}
