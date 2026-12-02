"""Pick Desk data access: versioned writes, audit log, duplicates, listing.

Rules for every function here:
  * The caller owns the transaction. In a request use ``get_db(write=True)``;
    in tests/scripts use ``transaction(conn)``. Nothing here commits.
  * Every change writes line_events in the same transaction.
  * Lines are never hard-deleted; archive_line sets archived_at.
  * Every write takes the line's ``version``; a stale version raises StaleError
    and nothing changes (never last-write-wins).
"""
from __future__ import annotations

import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from typing import Iterable, Sequence

from . import rules
from .days import age_days, iso, utc_now, working_day

MAX_BULK = 500
PAGE_SIZE = 500
ARCHIVE_AFTER_DAYS = 30
SECTION_ORDER = {s: i for i, s in enumerate(rules.SECTIONS)}
# Only these fields may be changed through update_line.
EDITABLE = ("status", "notes", "rack", "qty", "section", "vendor_conf", "removed_after_pick")
# Fields that get a line_events row when they change.
TRACKED = EDITABLE

FINISHED_SQL = ("((l.section = 'pickup' AND l.status = 'done') "
                "OR (l.section <> 'pickup' AND l.status = 'picked'))")
_CLOSEOUT_SQL = ("EXISTS (SELECT 1 FROM closeout_styles c "
                 "WHERE upper(c.style) = upper(l.style) AND c.active = 1)")
_SELECT = f"SELECT l.*, {_CLOSEOUT_SQL} AS is_closeout FROM pick_lines l"


# ── Errors ───────────────────────────────────────────────────────────────────

class StaleError(rules.RuleError):
    """The stored version is newer than the one the caller started from."""

    def __init__(self, current: dict):
        super().__init__("stale", "Someone else changed this line. Their version is shown; "
                                  "your change is still here.")
        self.current = current


class BulkStaleError(rules.RuleError):
    """At least one line in a bulk action is stale; none were changed."""

    def __init__(self, stale_ids: Sequence[str]):
        super().__init__("stale", f"{len(stale_ids)} line(s) were changed by someone else. "
                                  "Nothing was changed.")
        self.stale_ids = list(stale_ids)


class DuplicateError(rules.RuleError):
    def __init__(self, existing_id: str):
        super().__init__("duplicate", "This line is already on the board.", "sku")
        self.existing_id = existing_id


# ── Helpers ──────────────────────────────────────────────────────────────────

@contextmanager
def transaction(conn: sqlite3.Connection):
    """BEGIN IMMEDIATE ... COMMIT/ROLLBACK. Needs isolation_level=None."""
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield conn
    except BaseException:
        conn.execute("ROLLBACK")
        raise
    else:
        conn.execute("COMMIT")


def _cursor(conn: sqlite3.Connection) -> sqlite3.Cursor:
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    return cur


def row_to_line(row: sqlite3.Row, today: str | None = None) -> dict:
    d = dict(row)
    d["is_exchange"] = bool(d["is_exchange"])
    d["removed_after_pick"] = bool(d["removed_after_pick"])
    d["is_closeout"] = bool(d.get("is_closeout"))
    d["vendor_code"] = rules.vendor_code(d["style"]) if d["section"] == "pickup" else ""
    d["status_label"] = rules.status_label(d["section"], d["status"])
    d["finished"] = rules.is_finished(d["section"], d["status"])
    if today:
        d["age_days"] = age_days(d["pick_date"], today)
    return d


def _event(conn, line_id: str, actor: str, action: str, ts: str,
           field: str | None = None, old=None, new=None) -> None:
    conn.execute(
        "INSERT INTO line_events (line_id, actor, action, field, old_value, new_value, at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        (line_id, actor, action, field,
         None if old is None else str(old), None if new is None else str(new), ts),
    )


def get_line(conn, line_id: str, today: str | None = None) -> dict | None:
    row = _cursor(conn).execute(f"{_SELECT} WHERE l.id = ?", (line_id,)).fetchone()
    return row_to_line(row, today) if row else None


def _require_actor(actor: str) -> str:
    if not (actor or "").strip():
        raise rules.RuleError("no_actor", "Every change needs a person or system actor.")
    return actor


# ── Duplicates ───────────────────────────────────────────────────────────────

def find_duplicate(conn, sku: str, order_ref: str, store: str = "manual",
                   shopify_line_item_id: int | None = None) -> str | None:
    """Id of the non-archived line this would duplicate, else None.

    With a Shopify line item id the id alone decides. Without one, the
    (sku, order_ref) pair does, after trimming and dropping a leading '#'.
    """
    cur = _cursor(conn)
    if shopify_line_item_id is not None:
        row = cur.execute(
            "SELECT id FROM pick_lines WHERE store = ? AND shopify_line_item_id = ? "
            "AND archived_at IS NULL", (store, shopify_line_item_id)).fetchone()
        return row["id"] if row else None
    key_sku, key_order = rules.duplicate_key(sku, order_ref)
    row = cur.execute(
        "SELECT id FROM pick_lines WHERE sku = ? AND order_ref = ? AND archived_at IS NULL",
        (key_sku, key_order)).fetchone()
    return row["id"] if row else None


# ── Create ───────────────────────────────────────────────────────────────────

def add_line(conn, prepared: dict, *, actor: str, now: datetime | None = None,
             pick_date: str | None = None, shopify_order_id: int | None = None,
             shopify_line_item_id: int | None = None, import_batch_id: str | None = None,
             force_duplicate_reason: str | None = None) -> dict:
    """Insert one line built by rules.prepare_line. Raises DuplicateError."""
    _require_actor(actor)
    now = now or utc_now()
    ts = iso(now)
    dup = find_duplicate(conn, prepared["sku"], prepared["order_ref"], prepared["store"],
                         shopify_line_item_id)
    forced = False
    if dup:
        if shopify_line_item_id is not None or not force_duplicate_reason:
            raise DuplicateError(dup)
        forced = True
    if force_duplicate_reason is not None and not force_duplicate_reason.strip():
        raise rules.RuleError("reason_required", "Say why you are adding a duplicate.", "reason")

    line_id = str(uuid.uuid4())
    conn.execute(
        """INSERT INTO pick_lines (
            id, store, section, section_source, sku, style, color, size, order_ref,
            is_exchange, channel, qty, rack, rack_source, status, notes, vendor_conf,
            pick_date, shopify_order_id, shopify_line_item_id, import_batch_id,
            removed_after_pick, version, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,1,?,?)""",
        (line_id, prepared["store"], prepared["section"], prepared["section_source"],
         prepared["sku"], prepared["style"], prepared["color"], prepared["size"],
         prepared["order_ref"], int(prepared["is_exchange"]), prepared["channel"],
         prepared["qty"], prepared["rack"], prepared["rack_source"], prepared["status"],
         prepared["notes"], prepared["vendor_conf"], pick_date or working_day(now),
         shopify_order_id, shopify_line_item_id, import_batch_id, ts, ts),
    )
    _event(conn, line_id, actor, "created", ts, "section", None, prepared["section"])
    if forced:
        _event(conn, line_id, actor, "forced_duplicate", ts, "reason", dup,
               force_duplicate_reason.strip())
    return get_line(conn, line_id)


# ── Update ───────────────────────────────────────────────────────────────────

def update_line(conn, line_id: str, changes: dict, *, version: int, actor: str,
                now: datetime | None = None, rack_source: str | None = None) -> dict:
    """Apply changes if ``version`` is current. Returns the updated line.

    A change that alters nothing returns the line untouched (no version bump).
    """
    _require_actor(actor)
    now = now or utc_now()
    ts = iso(now)
    cur = get_line(conn, line_id)
    if cur is None:
        raise rules.RuleError("not_found", "That line no longer exists.")
    if cur["archived_at"]:
        raise rules.RuleError("archived", "That line has been removed.")
    if cur["version"] != version:
        raise StaleError(cur)
    unknown = set(changes) - set(EDITABLE)
    if unknown:
        raise rules.RuleError("bad_field", f"Cannot change: {', '.join(sorted(unknown))}.")

    new = dict(cur)
    if "section" in changes and changes["section"] != cur["section"]:
        target = changes["section"]
        if target not in rules.SECTIONS:
            raise rules.RuleError("bad_section", f"Unknown section: {target}.", "section")
        new["status"] = rules.map_status_on_move(cur["status"], cur["section"], target)
        new["section"], new["section_source"] = target, "person"
        if target == "pickup" or (new["rack"] and rules.clean_rack(new["rack"], target) == ""):
            new["rack"], new["rack_source"] = "", None  # rack does not carry across
    if "status" in changes:
        rules.validate_status(new["section"], changes["status"])
        new["status"] = changes["status"]
    elif new["status"] not in rules.STATUSES_BY_SECTION[new["section"]]:
        new["status"] = "open"
    if "qty" in changes:
        new["qty"] = rules.parse_qty(changes["qty"])
    if "notes" in changes:
        notes = str(changes["notes"] or "").strip()
        if len(notes) > rules.MAX_NOTES:
            raise rules.RuleError("notes_too_long",
                                  f"Notes can be at most {rules.MAX_NOTES} characters.", "notes")
        new["notes"] = notes
    if "rack" in changes:
        value = str(changes["rack"] or "").strip()
        if value and new["section"] == "pickup":
            raise rules.RuleError("no_rack", "Vendor pickups do not use a rack.", "rack")
        if value and rules.clean_rack(value, new["section"]) == "":
            raise rules.RuleError("bad_rack", "Rack must be a number.", "rack")
        new["rack"] = value
        new["rack_source"] = (rack_source or "typed") if value else None
    if "vendor_conf" in changes:
        new["vendor_conf"] = str(changes["vendor_conf"] or "").strip()
    if "removed_after_pick" in changes:
        new["removed_after_pick"] = bool(changes["removed_after_pick"])
    if "notes" in changes and "status" not in changes:
        conf = rules.detect_confirmation(new["notes"], new["section"], new["status"])
        if conf:
            new["status"], new["vendor_conf"] = "conf", conf

    diffs = [f for f in TRACKED if new[f] != cur[f]]
    if not diffs and new["rack_source"] == cur["rack_source"] \
            and new["section_source"] == cur["section_source"]:
        return cur
    cursor = conn.execute(
        """UPDATE pick_lines SET section=?, section_source=?, status=?, notes=?, rack=?,
              rack_source=?, qty=?, vendor_conf=?, removed_after_pick=?,
              version = version + 1, updated_at=?
           WHERE id=? AND version=?""",
        (new["section"], new["section_source"], new["status"], new["notes"], new["rack"],
         new["rack_source"], new["qty"], new["vendor_conf"], int(new["removed_after_pick"]),
         ts, line_id, version))
    if cursor.rowcount != 1:  # lost a race inside the same moment
        raise StaleError(get_line(conn, line_id))
    for f in diffs:
        _event(conn, line_id, actor, "updated", ts, f, cur[f], new[f])
    return get_line(conn, line_id)


def archive_line(conn, line_id: str, *, version: int, actor: str,
                 now: datetime | None = None, action: str = "archived",
                 reason: str | None = None) -> dict:
    """Soft remove: sets archived_at. ``action`` lets Shopify ingest log
    'removed-in-shopify' instead of 'archived'."""
    _require_actor(actor)
    now = now or utc_now()
    ts = iso(now)
    cur = get_line(conn, line_id)
    if cur is None:
        raise rules.RuleError("not_found", "That line no longer exists.")
    if cur["archived_at"]:
        return cur
    if cur["version"] != version:
        raise StaleError(cur)
    conn.execute("UPDATE pick_lines SET archived_at=?, version=version+1, updated_at=? "
                 "WHERE id=? AND version=?", (ts, ts, line_id, version))
    _event(conn, line_id, actor, action, ts, "reason" if reason else None, None, reason)
    return get_line(conn, line_id)


def unarchive_line(conn, line_id: str, *, actor: str, now: datetime | None = None) -> dict:
    """Undo a remove (the 6-second Undo toast). Refused if it would duplicate a live line."""
    _require_actor(actor)
    now = now or utc_now()
    ts = iso(now)
    cur = get_line(conn, line_id)
    if cur is None or not cur["archived_at"]:
        raise rules.RuleError("not_archived", "That line is not removed.")
    dup = find_duplicate(conn, cur["sku"], cur["order_ref"], cur["store"], cur["shopify_line_item_id"])
    if dup:
        raise DuplicateError(dup)
    conn.execute("UPDATE pick_lines SET archived_at=NULL, version=version+1, updated_at=? WHERE id=?",
                 (ts, line_id))
    _event(conn, line_id, actor, "restored", ts)
    return get_line(conn, line_id)


# ── Bulk (all or nothing) ────────────────────────────────────────────────────

BULK_ACTIONS = ("picked", "oos", "move", "archive")


def bulk_update(conn, items: Iterable[tuple[str, int]], *, action: str, actor: str,
                section: str | None = None, now: datetime | None = None) -> list[dict]:
    """Same change on many lines. ``items`` is (line_id, version) pairs.

    Stale lines are all checked first; if any is stale nothing changes and
    BulkStaleError lists them.
    """
    if action not in BULK_ACTIONS:
        raise rules.RuleError("bad_action", f"Unknown bulk action: {action}.")
    if action == "move" and section not in rules.SECTIONS:
        raise rules.RuleError("bad_section", "Pick a section to move to.", "section")
    seen: dict[str, int] = {}
    for line_id, ver in items:
        seen.setdefault(line_id, ver)
    if not seen:
        raise rules.RuleError("no_lines", "Select at least one line.")
    if len(seen) > MAX_BULK:
        raise rules.RuleError("too_many", f"Select at most {MAX_BULK} lines at a time.")

    stale, current = [], {}
    for line_id, ver in seen.items():
        cur = get_line(conn, line_id)
        if cur is None:
            raise rules.RuleError("not_found", "One of the lines no longer exists.")
        if cur["archived_at"] or cur["version"] != ver:
            stale.append(line_id)
        current[line_id] = cur
    if stale:
        raise BulkStaleError(stale)

    out = []
    for line_id, ver in seen.items():
        cur = current[line_id]
        if action == "archive":
            out.append(archive_line(conn, line_id, version=ver, actor=actor, now=now))
        elif action == "picked":
            out.append(update_line(conn, line_id, {"status": rules.FINISHED_STATUS[cur["section"]]},
                                   version=ver, actor=actor, now=now))
        elif action == "oos":
            out.append(update_line(conn, line_id, {"status": "oos"}, version=ver, actor=actor, now=now))
        else:
            out.append(update_line(conn, line_id, {"section": section}, version=ver, actor=actor, now=now))
    return out


# ── Reading ──────────────────────────────────────────────────────────────────

STATUS_FILTERS = ("unfinished", "all", "oos", "conf", "hold")


def _like(term: str) -> str:
    return "%" + term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


def list_lines(conn, *, section: str | None = None, status: str = "unfinished",
               channel: str | None = None, q: str | None = None, store: str | None = None,
               pick_date: str | None = None, cursor: str | None = None,
               limit: int = PAGE_SIZE, today: str | None = None) -> dict:
    """Board order: section order, then rack ascending (empty last) then SKU;
    Vendor pickups by vendor code then SKU. Returns {lines, next_cursor, total}."""
    if status not in STATUS_FILTERS:
        raise rules.RuleError("bad_filter", f"Unknown status filter: {status}.", "status")
    today = today or working_day()
    where, params = ["l.archived_at IS NULL"], []
    if section:
        where.append("l.section = ?"); params.append(section)
    if status == "unfinished":
        where.append(f"NOT {FINISHED_SQL}")
    elif status in ("oos", "conf", "hold"):
        where.append("l.status = ?"); params.append(status)
    if channel:
        where.append("l.channel = ?"); params.append(channel.upper())
    if store:
        where.append("l.store = ?"); params.append(store)
    if pick_date:
        where.append("l.pick_date = ?"); params.append(pick_date)
    if q and q.strip():
        like = _like(q.strip())
        where.append("(l.sku LIKE ? ESCAPE '\\' OR l.order_ref LIKE ? ESCAPE '\\' "
                     "OR l.notes LIKE ? ESCAPE '\\' OR l.rack LIKE ? ESCAPE '\\' "
                     "OR l.vendor_conf LIKE ? ESCAPE '\\')")
        params += [like] * 5
    rows = _cursor(conn).execute(f"{_SELECT} WHERE {' AND '.join(where)}", params).fetchall()
    lines = [row_to_line(r, today) for r in rows]
    lines.sort(key=lambda d: (SECTION_ORDER[d["section"]],
                              rules.rack_sort_key(d["section"], d["rack"], d["sku"], d["style"]),
                              d["order_ref"]))
    offset = int(cursor) if cursor and cursor.isdigit() else 0
    limit = max(1, min(limit, PAGE_SIZE))
    page = lines[offset:offset + limit]
    nxt = str(offset + limit) if offset + limit < len(lines) else None
    return {"lines": page, "next_cursor": nxt, "total": len(lines)}


def summary(conn, *, pick_date: str | None = None) -> dict:
    """Counts per section for the four tiles. Chips count unfinished lines."""
    where, params = "l.archived_at IS NULL", []
    if pick_date:
        where += " AND l.pick_date = ?"; params.append(pick_date)
    out = {s: {"open": 0, "total": 0, "finished": 0, "oos": 0, "confirmed": 0,
               "exchange": 0, "closeout": 0} for s in rules.SECTIONS}
    sql = f"""
        SELECT l.section AS section,
               COUNT(*) AS total,
               SUM(CASE WHEN {FINISHED_SQL} THEN 1 ELSE 0 END) AS finished,
               SUM(CASE WHEN NOT {FINISHED_SQL} AND l.status = 'oos' THEN 1 ELSE 0 END) AS oos,
               SUM(CASE WHEN NOT {FINISHED_SQL} AND l.status = 'conf' THEN 1 ELSE 0 END) AS confirmed,
               SUM(CASE WHEN NOT {FINISHED_SQL} AND l.is_exchange = 1 THEN 1 ELSE 0 END) AS exchange,
               SUM(CASE WHEN NOT {FINISHED_SQL} AND {_CLOSEOUT_SQL} THEN 1 ELSE 0 END) AS closeout
        FROM pick_lines l WHERE {where} GROUP BY l.section"""
    for r in _cursor(conn).execute(sql, params):
        s = out[r["section"]]
        s.update(total=r["total"], finished=r["finished"], oos=r["oos"], confirmed=r["confirmed"],
                 exchange=r["exchange"], closeout=r["closeout"])
        s["open"] = r["total"] - r["finished"]
    return out


def list_events(conn, line_id: str) -> list[dict]:
    """Audit history, newest first."""
    rows = _cursor(conn).execute(
        "SELECT * FROM line_events WHERE line_id = ? ORDER BY id DESC", (line_id,)).fetchall()
    return [dict(r) for r in rows]


def lines_for_order(conn, order_ref: str) -> list[dict]:
    """Every non-archived line of an order (the order side panel)."""
    ref = rules.normalize_order_ref(order_ref)
    rows = _cursor(conn).execute(
        f"{_SELECT} WHERE l.order_ref = ? AND l.archived_at IS NULL", (ref,)).fetchall()
    return [row_to_line(r) for r in rows]


# ── Housekeeping ─────────────────────────────────────────────────────────────

def archive_old_finished(conn, *, now: datetime | None = None,
                         days: int = ARCHIVE_AFTER_DAYS) -> int:
    """Archive finished lines last touched more than ``days`` ago. Returns count."""
    now = now or utc_now()
    ts = iso(now)
    cutoff = iso(now - timedelta(days=days))
    ids = [r["id"] for r in _cursor(conn).execute(
        f"SELECT l.id FROM pick_lines l WHERE l.archived_at IS NULL AND {FINISHED_SQL} "
        "AND l.updated_at < ?", (cutoff,))]
    for line_id in ids:
        conn.execute("UPDATE pick_lines SET archived_at=?, version=version+1, updated_at=? WHERE id=?",
                     (ts, ts, line_id))
        _event(conn, line_id, "system", "archived", ts, "reason", None, f"finished over {days} days ago")
    return len(ids)
