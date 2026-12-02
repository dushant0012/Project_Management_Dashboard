"""Live updates for the board (server-sent events).

The stream follows the audit log (line_events) instead of an in-process
broadcaster. Every change, from any user, webhook, backstop or other server
process, writes a line_events row in its own transaction, so polling the highest
event id sees all of them. Latency is the tick (2 s), well inside the 60 s goal.
"""
from __future__ import annotations

import json
import sqlite3

from . import repo

TICK_SECONDS = 2.0
HEARTBEAT_SECONDS = 15.0
MAX_LINES_PER_TICK = 200
# Actions that do not change what the board shows.
QUIET_ACTIONS = frozenset({"printed"})


def current_event_id(conn: sqlite3.Connection) -> int:
    return conn.execute("SELECT COALESCE(MAX(id), 0) FROM line_events").fetchone()[0]


def poll_changes(conn: sqlite3.Connection, since_id: int, today: str | None = None) -> tuple[int, list[dict]]:
    """Return (new high-water mark, events) for audit rows after ``since_id``.

    Events are {"type": "line.created"|"line.updated"|"line.archived", "line": {...}},
    then one {"type": "summary", "summary": {...}}. When more than
    MAX_LINES_PER_TICK lines changed (a big import) it returns one
    {"type": "resync"} so the client reloads instead.
    """
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    rows = cur.execute(
        "SELECT id, line_id, action FROM line_events WHERE id > ? ORDER BY id LIMIT 5000",
        (since_id,)).fetchall()
    if not rows:
        return since_id, []
    new_since = rows[-1]["id"]
    created: set[str] = set()
    order: list[str] = []
    for r in rows:
        if r["action"] in QUIET_ACTIONS:
            continue
        if r["line_id"] not in order:
            order.append(r["line_id"])
        if r["action"] == "created":
            created.add(r["line_id"])
    if not order:
        return new_since, []
    if len(order) > MAX_LINES_PER_TICK:
        return new_since, [{"type": "resync"}]
    events: list[dict] = []
    for line_id in order:
        line = repo.get_line(conn, line_id, today)
        if line is None:
            continue
        if line_id in created and not line["archived_at"]:
            kind = "line.created"
        elif line["archived_at"]:
            kind = "line.archived"
        else:
            kind = "line.updated"
        events.append({"type": kind, "line": line})
    events.append({"type": "summary", "summary": repo.summary(conn)})
    return new_since, events


def sse_frame(event_type: str, payload: dict, event_id: int | None = None) -> str:
    head = f"id: {event_id}\n" if event_id is not None else ""
    return f"{head}event: {event_type}\ndata: {json.dumps(payload, default=str)}\n\n"
