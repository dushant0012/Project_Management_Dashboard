"""CSV and paste import (spec section 5).

One pipeline for both: read the text, find the header (or match columns by
content), turn each row into a line with rules.prepare_line, mark duplicates,
then either preview (nothing saved) or commit (one import_batches row, one
transaction). The preview is a server call to this same code, so the browser
never has its own copy of a rule. Commit runs it again and refuses if its
counts differ from the preview the person saw.
"""
from __future__ import annotations

import base64
import binascii
import json
import sqlite3
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, Mapping, Sequence

from . import repo, rules, settings
from .days import iso, utc_now

MAX_BYTES = 5 * 1024 * 1024
MAX_ROWS = 10_000
PREVIEW_ROWS = 14
UNDO_WINDOW = timedelta(hours=24)
FILE_RETENTION = timedelta(days=90)
ALLOWED_EXTENSIONS = (".csv", ".tsv", ".txt")
COLUMN_FIELDS = rules.FIELD_ORDER + ("fulfillment_status", "sheet_status")

FORMAT_LABELS = {
    "shopify": "Shopify orders export",
    "shipstation": "ShipStation export",
    "pick_list": "Old Pick List",
    "pickups": "Old Pickups tab",
    "generic": "CSV with a header row",
    "headerless": "No header row (columns found by content)",
}


class PreviewMismatch(rules.RuleError):
    """The server's counts differ from the preview the person confirmed."""

    def __init__(self, preview: Mapping, server: Mapping):
        super().__init__("preview_mismatch",
                         "The file now reads differently than the preview (for example, another import "
                         "changed the board). Nothing was added. Preview it again.")
        self.extra = {"preview": dict(preview), "server": dict(server)}


@dataclass
class Parsed:
    fmt: str
    has_header: bool
    headers: list[str]
    rows: list[list[str]]          # data rows only
    blocks: list[dict[str, int]]   # detected column map, one dict per side-by-side block
    width: int
    row_offset: int                # 1-based file row number of the first data row


@dataclass
class Candidate:
    row: int
    result: str                    # add | duplicate | no_sku | invalid | fulfilled | finished
    sku: str = ""
    order: str = ""
    line: dict | None = None
    error: str = ""
    duplicate_of: str | None = None


@dataclass
class Analysis:
    parsed: Parsed
    blocks: list[dict[str, int]]
    candidates: list[Candidate] = field(default_factory=list)

    def counts(self) -> dict:
        c = {"read": len(self.candidates), "added": 0, "duplicates": 0, "no_sku": 0, "invalid": 0,
             "fulfilled": 0, "finished": 0, "rack_memory": 0, "sections": {s: 0 for s in rules.SECTIONS}}
        for cand in self.candidates:
            if cand.result == "add":
                c["added"] += 1
                c["sections"][cand.line["section"]] += 1
                if cand.line["rack_source"] == "memory":
                    c["rack_memory"] += 1
            elif cand.result == "duplicate":
                c["duplicates"] += 1
            else:
                c[cand.result] += 1
        return c


# ── Reading ──────────────────────────────────────────────────────────────────

def read_text(raw: bytes, file_name: str = "", kind: str = "csv") -> str:
    if not raw:
        raise rules.RuleError("empty_file", "The file is empty.", "file")
    if len(raw) > MAX_BYTES:
        raise rules.RuleError("file_too_big", "The file is over 5 MB. Split it and import the parts.", "file")
    if kind == "csv" and file_name and not file_name.lower().endswith(ALLOWED_EXTENSIONS):
        raise rules.RuleError("bad_file_type", "Use a .csv, .tsv or .txt file.", "file")
    return rules.decode_bytes(raw)


def decode_payload(text: str | None, content_b64: str | None) -> bytes:
    if text is not None:
        return text.encode("utf-8")
    if not content_b64:
        raise rules.RuleError("empty_file", "There is nothing to import.", "file")
    try:
        return base64.b64decode(content_b64, validate=True)
    except (binascii.Error, ValueError):
        raise rules.RuleError("bad_file", "The file could not be read.", "file")


def parse(text: str) -> Parsed:
    rows = rules.parse_table(text)
    if not rows:
        raise rules.RuleError("empty_file", "The file has no rows.", "file")
    width = max(len(r) for r in rows)
    header_at = rules.find_header_index(rows)
    if header_at is not None:
        headers = rows[header_at]
        data = rows[header_at + 1:]
        fmt = rules.detect_format(headers)
        blocks = rules.map_blocks_by_header(headers, fmt)
        offset = header_at + 2
    else:
        headers, data, fmt, offset = [], rows, "headerless", 1
        blocks = [rules.map_columns_by_content(data)]
    if len(data) > MAX_ROWS:
        raise rules.RuleError("too_many_rows", f"The file has {len(data):,} rows. The limit is {MAX_ROWS:,}.", "file")
    return Parsed(fmt, header_at is not None, headers, data, blocks, width, offset)


def resolve_blocks(parsed: Parsed, column_map: Mapping | None) -> list[dict[str, int]]:
    """Use the person's final column map when given, ignoring anything out of range."""
    blocks = column_map.get("blocks") if isinstance(column_map, Mapping) else None
    if not isinstance(blocks, list) or not blocks:
        return parsed.blocks
    clean: list[dict[str, int]] = []
    for block in blocks[:6]:
        m: dict[str, int] = {}
        for name, idx in (block or {}).items():
            if name in COLUMN_FIELDS and isinstance(idx, int) and not isinstance(idx, bool) and 0 <= idx < parsed.width:
                m[name] = idx
        clean.append(m)
    return clean


def _cell(row: Sequence[str], idx: int | None) -> str:
    return row[idx].strip() if idx is not None and idx < len(row) else ""


# ── Analysis (shared by preview and commit) ──────────────────────────────────

def analyse(conn, parsed: Parsed, column_map: Mapping | None = None, *, default_channel: str = "SHOPIFY",
            force_section: str | None = None, ctx: rules.RuleContext | None = None) -> Analysis:
    if force_section and force_section not in rules.SECTIONS:
        raise rules.RuleError("bad_section", f"Unknown section: {force_section}.", "section")
    ctx = ctx or settings.load_rule_context(conn)
    blocks = resolve_blocks(parsed, column_map)
    out = Analysis(parsed, blocks)
    seen: set[tuple[str, str]] = set()
    last_order = [""] * len(blocks)
    for i, row in enumerate(parsed.rows):
        row_no = parsed.row_offset + i
        for b, block in enumerate(blocks):
            cells = {name: _cell(row, idx) for name, idx in block.items()}
            if not any(cells.values()):
                continue  # this block has no row here (blocks differ in height)
            if parsed.fmt == "shopify":
                # Shopify repeats the order on every line but leaves other columns blank.
                if cells.get("order"):
                    last_order[b] = cells["order"]
                elif last_order[b]:
                    cells["order"] = last_order[b]
                if rules.is_fulfilled_row(cells.get("fulfillment_status", "")):
                    out.candidates.append(Candidate(row_no, "fulfilled", cells.get("sku", ""), cells.get("order", "")))
                    continue
            if cells.get("sheet_status", "").strip().upper() == "DONE":
                out.candidates.append(Candidate(row_no, "finished", cells.get("sku", ""), cells.get("order", "")))
                continue
            if parsed.fmt == "pickups":  # the confirmation lives in the Status column of the old tab
                cells["notes"] = rules.merge_pickup_status(cells.get("sheet_status", ""), cells.get("notes", ""))
            if not cells.get("sku"):
                out.candidates.append(Candidate(row_no, "no_sku", "", cells.get("order", "")))
                continue
            try:
                line = rules.prepare_line(
                    {"sku": cells["sku"], "order": cells.get("order", ""), "channel": cells.get("channel", ""),
                     "qty": cells.get("qty", ""), "rack": cells.get("rack", ""), "notes": cells.get("notes", "")},
                    ctx, store="manual", default_channel=default_channel, force_section=force_section)
            except rules.RuleError as e:
                out.candidates.append(Candidate(row_no, "no_sku" if e.code == "no_sku" else "invalid",
                                                cells["sku"], cells.get("order", ""), error=e.message))
                continue
            if parsed.fmt in ("pick_list", "pickups") and line["status"] == "open":  # "OOS" / "Hold" typed in the old sheet
                typed = rules.status_from_text(cells.get("sheet_status", "")) or rules.status_from_text(cells.get("notes", ""))
                if typed in rules.STATUSES_BY_SECTION[line["section"]]:
                    line["status"] = typed
            key = rules.duplicate_key(line["sku"], line["order_ref"])
            existing = repo.find_duplicate(conn, line["sku"], line["order_ref"], "manual")
            if key in seen or existing:
                out.candidates.append(Candidate(row_no, "duplicate", line["sku"], line["order_ref"],
                                                line=line, duplicate_of=existing))
                continue
            seen.add(key)
            out.candidates.append(Candidate(row_no, "add", line["sku"], line["order_ref"], line=line))
    return out


def _row_view(c: Candidate) -> dict:
    line = c.line or {}
    return {"row": c.row, "result": c.result, "sku": c.sku, "order": c.order, "error": c.error,
            "channel": line.get("channel", ""), "qty": line.get("qty"), "rack": line.get("rack", ""),
            "rack_source": line.get("rack_source"), "section": line.get("section"),
            "is_closeout": line.get("is_closeout", False), "is_exchange": line.get("is_exchange", False)}


def preview(conn, raw: bytes, *, kind: str = "csv", file_name: str = "", column_map: Mapping | None = None,
            default_channel: str = "SHOPIFY", force_section: str | None = None) -> dict:
    parsed = parse(read_text(raw, file_name, kind))
    a = analyse(conn, parsed, column_map, default_channel=default_channel, force_section=force_section)
    mapped_sku = any("sku" in b for b in a.blocks)
    return {
        "format": parsed.fmt, "format_label": FORMAT_LABELS[parsed.fmt], "has_header": parsed.has_header,
        "headers": parsed.headers, "width": parsed.width, "column_map": {"blocks": a.blocks},
        "blocks_found": len(a.blocks), "counts": a.counts(),
        "rows": [_row_view(c) for c in a.candidates[:PREVIEW_ROWS]],
        "problems": [{"row": c.row, "sku": c.sku, "message": c.error} for c in a.candidates if c.result == "invalid"][:5],
        "message": None if mapped_sku else "Pick which column holds the SKU.",
    }


# ── Commit and undo ──────────────────────────────────────────────────────────

_EXPECTED_KEYS = ("added", "duplicates", "no_sku", "invalid", "sections")


def commit(conn, raw: bytes, *, actor: str, kind: str = "csv", file_name: str = "",
           column_map: Mapping | None = None, default_channel: str = "SHOPIFY",
           force_section: str | None = None, expected: Mapping | None = None,
           now: datetime | None = None) -> dict:
    """Run the import for real inside the caller's transaction."""
    if not (actor or "").strip():
        raise rules.RuleError("no_actor", "Every change needs a person or system actor.")
    now = now or utc_now()
    ts = iso(now)
    parsed = parse(read_text(raw, file_name, kind))
    a = analyse(conn, parsed, column_map, default_channel=default_channel, force_section=force_section)
    counts = a.counts()
    if expected is not None:
        server = {k: counts[k] for k in _EXPECTED_KEYS}
        sent = {k: expected.get(k) for k in _EXPECTED_KEYS}
        if sent != server:
            raise PreviewMismatch(sent, server)
    if counts["added"] == 0:
        raise rules.RuleError("nothing_to_add", "There are no new lines to add.")

    batch_id = str(uuid.uuid4())
    conn.execute(
        """INSERT INTO import_batches (id, kind, file_name, detected_format, column_map, rows_read, rows_added,
               rows_skipped_duplicate, rows_skipped_no_sku, rows_skipped_invalid, rows_skipped_finished,
               created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (batch_id, kind, file_name or None, parsed.fmt, json.dumps({"blocks": a.blocks}), counts["read"],
         counts["added"], counts["duplicates"], counts["no_sku"], counts["invalid"],
         counts["fulfilled"] + counts["finished"], actor, ts, ts))
    conn.execute("INSERT INTO pick_desk_import_files (batch_id, file_name, content, created_at, expires_at) "
                 "VALUES (?,?,?,?,?)", (batch_id, file_name or None, raw, ts, iso(now + FILE_RETENTION)))
    for c in a.candidates:
        if c.result == "add":
            repo.add_line(conn, c.line, actor=actor, now=now, import_batch_id=batch_id)
    return {"batch": get_batch(conn, batch_id), "counts": counts, "format_label": FORMAT_LABELS[parsed.fmt]}


def get_batch(conn, batch_id: str) -> dict | None:
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    row = cur.execute("SELECT * FROM import_batches WHERE id = ?", (batch_id,)).fetchone()
    return dict(row) if row else None


def list_batches(conn, limit: int = 20) -> list[dict]:
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    return [dict(r) for r in cur.execute("SELECT * FROM import_batches ORDER BY created_at DESC LIMIT ?", (limit,))]


def undo_batch(conn, batch_id: str, *, actor: str, is_owner: bool = False, now: datetime | None = None) -> dict:
    """Remove every line of a batch, if none of them has been touched since.

    A Lead can undo within 24 hours; an Owner at any time. 'Touched' means a
    line's version moved past 1 (any edit, rack fill, move or archive)."""
    now = now or utc_now()
    batch = get_batch(conn, batch_id)
    if batch is None:
        raise rules.RuleError("not_found", "That import no longer exists.")
    if batch["undone_at"]:
        raise rules.RuleError("already_undone", "That import was already undone.")
    created = datetime.fromisoformat(batch["created_at"].replace("Z", "+00:00"))
    if now - created > UNDO_WINDOW and not is_owner:
        raise rules.RuleError("too_old", "Only an owner can undo an import older than 24 hours.")
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    lines = cur.execute("SELECT id, version, archived_at FROM pick_lines WHERE import_batch_id = ?",
                        (batch_id,)).fetchall()
    touched = [r["id"] for r in lines if r["version"] != 1 or r["archived_at"]]
    if touched:
        raise rules.RuleError("touched", f"{len(touched)} of the {len(lines)} lines were changed after the "
                                         "import, so it cannot be undone as a whole.")
    for r in lines:
        repo.archive_line(conn, r["id"], version=1, actor=actor, now=now, action="import-undone")
    conn.execute("UPDATE import_batches SET undone_at = ?, updated_at = ? WHERE id = ?",
                 (iso(now), iso(now), batch_id))
    return get_batch(conn, batch_id) | {"lines_removed": len(lines)}


def purge_expired_import_files(conn, now: datetime | None = None) -> int:
    """Retention job: raw files older than 90 days. Returns how many were removed."""
    return conn.execute("DELETE FROM pick_desk_import_files WHERE expires_at < ?",
                        (iso(now or utc_now()),)).rowcount
