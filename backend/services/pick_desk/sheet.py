"""The printable pick sheet (spec section 8): what goes on paper, and the print log.

build_sheet returns the lines in the same order as the board (the pick walk) so
the paper matches the screen. record_printed writes one line_events row per
line (action 'printed'), so it is always possible to tell which lines were on
paper. Printing never changes a line, so it does not move its version.
"""
from __future__ import annotations

import sqlite3
from datetime import datetime
from typing import Sequence

from . import repo, rules
from .days import iso, utc_now, working_day

GROUPS = ("section", "order")
SECTION_TITLES = {"warehouse": "Warehouse", "sale": "Sale / Numeros", "wholesale": "Wholesale", "pickup": "Vendor pickups"}
MAX_PRINTED_IDS = 5000


def sheet_title(section: str | None, order_ref: str | None) -> str:
    if order_ref:
        return f"Order slip {order_ref}"
    if section:
        return f"{SECTION_TITLES[section]} pick list"
    return "Pick list"


def _line_view(line: dict) -> dict:
    """Only what the paper needs. Vendor pickups print the vendor code instead
    of a rack and the confirmation number instead of the channel."""
    pickup = line["section"] == "pickup"
    return {
        "id": line["id"], "section": line["section"], "sku": line["sku"], "style": line["style"], "qty": line["qty"],
        "order_ref": line["order_ref"], "is_exchange": line["is_exchange"], "is_closeout": line["is_closeout"],
        "rack": "" if pickup else line["rack"], "vendor_code": line["vendor_code"] if pickup else "",
        "channel": "" if pickup else line["channel"],
        "vendor_conf": line["vendor_conf"] if pickup else "",
        "finished": line["finished"], "status_label": line["status_label"],
        "removed_after_pick": line["removed_after_pick"],
    }


def build_sheet(conn: sqlite3.Connection, *, section: str | None = None, group: str = "section",
                order_ref: str | None = None, include_finished: bool = False,
                today: str | None = None) -> dict:
    """Lines for one printout. ``order_ref`` makes an order slip (every line of
    that order); ``section`` limits to one section; ``group`` is 'section'
    (rack order) or 'order'."""
    if group not in GROUPS:
        raise rules.RuleError("bad_group", "Group the sheet by section or by order.", "group")
    if section is not None and section not in rules.SECTIONS:
        raise rules.RuleError("bad_section", f"Unknown section: {section}.", "section")
    today = today or working_day()
    ref = rules.normalize_order_ref(order_ref) if order_ref else None
    if ref:
        lines = sorted(repo.lines_for_order(conn, ref), key=_walk_key)
        if section:
            lines = [l for l in lines if l["section"] == section]
        if not include_finished:
            lines = [l for l in lines if not l["finished"]]
    else:
        lines = _all_board_lines(conn, section, "all" if include_finished else "unfinished", today)
    views = [_line_view(l) for l in lines]
    if group == "order":
        by_order: dict[str, list[dict]] = {}
        for v in views:
            by_order.setdefault(v["order_ref"], []).append(v)
        groups = [{"key": ref_, "label": f"Order {ref_}", "section": None, "lines": ls}
                  for ref_, ls in sorted(by_order.items(), key=lambda kv: kv[0])]
    else:
        groups = []
        for s in rules.SECTIONS:
            ls = [v for v in views if v["section"] == s]
            if ls:
                groups.append({"key": s, "label": SECTION_TITLES[s], "section": s, "lines": ls})
    return {
        "title": sheet_title(section, ref), "date": today, "group": group, "section": section, "order_ref": ref,
        "include_finished": include_finished, "line_count": len(views),
        "order_count": len({v["order_ref"] for v in views}), "groups": groups,
    }


def _all_board_lines(conn, section: str | None, status: str, today: str) -> list[dict]:
    """Every page of the board query. A pick sheet must never silently stop at a page."""
    out: list[dict] = []
    cursor = None
    while True:
        page = repo.list_lines(conn, section=section, status=status, cursor=cursor, limit=repo.PAGE_SIZE, today=today)
        out += page["lines"]
        cursor = page["next_cursor"]
        if not cursor:
            return out


def _walk_key(line: dict) -> tuple:
    return (list(rules.SECTIONS).index(line["section"]),
            rules.rack_sort_key(line["section"], line["rack"], line["sku"], line["style"]), line["order_ref"])


def record_printed(conn: sqlite3.Connection, line_ids: Sequence[str], *, actor: str, title: str,
                   now: datetime | None = None) -> int:
    """One 'printed' audit row per line that is still on the board. Returns how many."""
    if not (actor or "").strip():
        raise rules.RuleError("no_actor", "Every change needs a person or system actor.")
    ids = list(dict.fromkeys(line_ids))
    if len(ids) > MAX_PRINTED_IDS:
        raise rules.RuleError("too_many", f"A sheet can have at most {MAX_PRINTED_IDS:,} lines.")
    ts = iso(now or utc_now())
    count = 0
    for line_id in ids:
        row = conn.execute("SELECT 1 FROM pick_lines WHERE id = ? AND archived_at IS NULL", (line_id,)).fetchone()
        if row:
            conn.execute("INSERT INTO line_events (line_id, actor, action, field, old_value, new_value, at) "
                         "VALUES (?, ?, 'printed', 'sheet', NULL, ?, ?)", (line_id, actor, title[:200], ts))
            count += 1
    return count
