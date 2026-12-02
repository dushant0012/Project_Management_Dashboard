"""One-time load from the old Orders sheet (spec section 10, steps 1 to 3).

Reads three tabs, read-only. Nothing is ever written back to the sheet.
  Closeouts  -> closeout_styles   (one row per style; the tab repeats a style once per colour)
  Pick List  -> rack_memory       (every rack, latest per style wins; Sale racks never count)
  Pick List  -> open lines        (three side-by-side blocks -> Warehouse, Sale, Wholesale by the
                                   block they sit in, section_source = person)
  Pickups    -> open lines        (vendor pickups; DONE rows are finished and skipped; the
                                   "Conf. ####" in the Status column becomes Confirmed + vendor_conf)
Blank rows and the NEXT DAY divider are skipped and reported. plan() changes nothing; load()
writes everything in the caller's single transaction and checks parity before it returns.
The parity report lists every sheet row and the line it became.
"""
from __future__ import annotations

import csv
import io
import json
import re
import sqlite3
import uuid
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Any, Callable, Mapping, Sequence
from urllib.parse import urlparse

from . import closeouts, importer, rack_memory, repo, rules, settings
from .days import iso, utc_now, working_day

TAB_PICK_LIST, TAB_PICKUPS, TAB_CLOSEOUTS = "Pick List", "Pickups", "Closeouts"
TABS = (TAB_PICK_LIST, TAB_PICKUPS, TAB_CLOSEOUTS)
RANGES = {TAB_PICK_LIST: "'Pick List'!A1:ZZ", TAB_PICKUPS: "'Pickups'!A1:L", TAB_CLOSEOUTS: "'Closeouts'!A1:M"}
MAX_XLSX_BYTES = 20 * 1024 * 1024
FORMAT_NAME = "sheet_migration"
BLOCK_ORDER = ("warehouse", "sale", "wholesale")
SECTION_LABEL = {"warehouse": "Warehouse", "sale": "Sale / Numeros", "wholesale": "Wholesale", "pickup": "Vendor pickups"}
Rows = list[list[str]]
SheetData = dict[str, Rows]


# ── Getting the three tabs ───────────────────────────────────────────────────

def parse_sheet_id(text: str) -> str:
    """A Google Sheets link or a bare workbook id -> the id. Only docs.google.com links are accepted."""
    text = (text or "").strip()
    if re.fullmatch(r"[A-Za-z0-9_-]{25,128}", text):
        return text
    parts = urlparse(text)
    m = re.fullmatch(r"/spreadsheets/d/([A-Za-z0-9_-]{10,128})(?:/.*)?", parts.path)
    if parts.scheme != "https" or parts.netloc.lower() != "docs.google.com" or not m:
        raise rules.RuleError("bad_sheet_link", "Paste the Google Sheets link of the Orders workbook (https://docs.google.com/spreadsheets/d/...).", "sheet_url")
    return m.group(1)


def _clean(v: Any) -> str:
    if v is None:
        return ""
    if isinstance(v, datetime):
        return v.date().isoformat()
    if isinstance(v, date):
        return v.isoformat()
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v).strip()


def read_xlsx(raw: bytes) -> SheetData:
    """The three tabs from an .xlsx export of the sheet (values, not formulas)."""
    if not raw or len(raw) > MAX_XLSX_BYTES:
        raise rules.RuleError("bad_file", "The workbook is empty or over 20 MB.", "file")
    import openpyxl
    try:
        wb = openpyxl.load_workbook(io.BytesIO(raw), data_only=True)
    except Exception:
        raise rules.RuleError("bad_file", "That file could not be read as an Excel workbook (.xlsx).", "file")
    data: SheetData = {}
    for tab in TABS:
        if tab not in wb.sheetnames:
            raise rules.RuleError("missing_tab", f"The workbook has no '{tab}' tab.", "file")
        data[tab] = [[_clean(v) for v in row] for row in wb[tab].iter_rows(values_only=True)]
    return data


def read_google(sheet_id: str, reader: Callable[..., Any] | None = None) -> SheetData:
    """The three tabs from the live Google Sheet, using the dashboard's own Google access. Read-only."""
    if reader is None:
        from services.sheets import read_sheet_cached
        reader = lambda sid, rng: read_sheet_cached(sid, rng, ttl=60, force_refresh=True)  # noqa: E731
    data: SheetData = {}
    for tab in TABS:
        try:
            values = reader(sheet_id, RANGES[tab])
        except Exception as e:
            raise rules.RuleError("sheet_unreadable", f"Could not read the '{tab}' tab. Check the link and that the sheet is shared "
                                                      f"with the dashboard's Google account. ({str(e)[:160]})", "sheet_url")
        data[tab] = [[_clean(v) for v in row] for row in values or []]
    return data


# ── Cell cleaning ────────────────────────────────────────────────────────────

def _order(v: str) -> str:
    s = _clean(v).lstrip("#").strip()
    return s[:-2] if re.fullmatch(r"\d+\.0", s) else s


def _rack(v: str) -> str:
    s = _clean(v)
    return s[:-2] if re.fullmatch(r"\d+\.0", s) else s


def _price(v: str) -> float | None:
    s = _clean(v).replace("$", "").replace(",", "")
    try:
        return float(s) if s else None
    except ValueError:
        return None


def _date(v: str) -> str | None:
    s = _clean(v)
    if not s:
        return None
    for fmt, cut in (("%Y-%m-%d", 10), ("%m/%d/%Y", 10), ("%m/%d/%y", 8), ("%d-%b-%Y", 11), ("%b %d, %Y", 12)):
        try:
            return datetime.strptime(s[:cut].strip(), fmt).date().isoformat()
        except ValueError:
            continue
    return None


def _cell(row: Sequence[str], idx: int | None) -> str:
    return _clean(row[idx]) if idx is not None and idx < len(row) else ""


def _is_divider(values: Sequence[str]) -> bool:
    return any(_clean(v).upper() == "NEXT DAY" for v in values)


# ── Source rows ──────────────────────────────────────────────────────────────

@dataclass
class SourceRow:
    tab: str
    block: str            # warehouse | sale | wholesale | pickup
    row: int              # 1-based row number on the sheet tab
    sku: str = ""
    order: str = ""
    channel: str = ""
    rack: str = ""
    notes: str = ""
    status_text: str = ""
    date: str | None = None
    section: str = ""
    result: str = "load"  # load | combined | already_loaded | divider | done | no_sku | invalid
    detail: str = ""
    line_id: str | None = None


def _section_from_label(label: str) -> str | None:
    u = label.upper()
    if "WHOLESALE" in u:
        return "wholesale"
    if "SALE" in u or "NUMER" in u:
        return "sale"
    if "WAREHOUSE" in u:
        return "warehouse"
    return None


def parse_pick_list(rows: Rows) -> tuple[list[SourceRow], dict]:
    hi = rules.find_header_index(rows, max_scan=6)
    if hi is None:
        raise rules.RuleError("bad_layout", "The Pick List tab has no header row (SKU, RACK, Channel, Order #).")
    header = rows[hi]
    blocks = rules.map_blocks_by_header(header, "pick_list")
    sku_cols = [b["sku"] for b in blocks if "sku" in b]
    if not sku_cols:
        raise rules.RuleError("bad_layout", "The Pick List tab has no SKU column.")
    heads = [rules.norm_header(c) for c in header]
    labels = rows[hi - 1] if hi > 0 else []
    warnings: list[str] = []
    sections: list[str] = []
    prev = -1
    for n, col in enumerate(sku_cols):
        found = next((_section_from_label(_clean(labels[j])) for j in range(col, prev, -1) if j < len(labels) and _clean(labels[j])), None)
        if found is None:
            found = BLOCK_ORDER[min(n, len(BLOCK_ORDER) - 1)]
            warnings.append(f"Block {n + 1} has no section name above it; treated as {SECTION_LABEL[found]}.")
        sections.append(found)
        prev = col
    if "date" in heads:
        blocks[0]["date"] = heads.index("date")

    items: list[SourceRow] = []
    dividers: list[dict] = []
    blank_rows: list[int] = []
    last_content = max((i for i, r in enumerate(rows) if any(_clean(v) for v in r)), default=hi)
    for i in range(hi + 1, last_content + 1):
        row = rows[i]
        if not any(_clean(v) for v in row):
            blank_rows.append(i + 1)
            continue
        for b, block in enumerate(blocks):
            cells = {name: _cell(row, idx) for name, idx in block.items()}
            if not any(v for k, v in cells.items() if k != "date"):
                continue
            if _is_divider(cells.values()):
                dividers.append({"row": i + 1, "block": sections[b]})
                items.append(SourceRow(TAB_PICK_LIST, sections[b], i + 1, section=sections[b], result="divider", detail="NEXT DAY divider row"))
                continue
            items.append(SourceRow(
                TAB_PICK_LIST, sections[b], i + 1, sku=cells.get("sku", ""), order=_order(cells.get("order", "")),
                channel=cells.get("channel", "").upper(), rack=_rack(cells.get("rack", "")), notes=cells.get("notes", ""),
                date=_date(cells.get("date", "")), section=sections[b]))
    return items, {"blocks": [SECTION_LABEL[s] for s in sections], "blank_rows": blank_rows, "dividers": dividers, "warnings": warnings}


def parse_pickups(rows: Rows) -> tuple[list[SourceRow], dict]:
    hi = rules.find_header_index(rows, max_scan=6)
    if hi is None:
        raise rules.RuleError("bad_layout", "The Pickups tab has no header row (SKU, Channel, Order #, Status).")
    cols = rules.map_columns_by_header(rows[hi], "pickups")
    if "sku" not in cols:
        raise rules.RuleError("bad_layout", "The Pickups tab has no SKU column.")
    items: list[SourceRow] = []
    dividers: list[dict] = []
    blank_rows: list[int] = []
    last_content = max((i for i, r in enumerate(rows) if any(_clean(v) for v in r)), default=hi)
    below_divider = 0
    seen_divider = False
    for i in range(hi + 1, last_content + 1):
        row = rows[i]
        if not any(_clean(v) for v in row):
            blank_rows.append(i + 1)
            continue
        cells = {name: _cell(row, idx) for name, idx in cols.items()}
        if _is_divider([cells.get("sku", ""), cells.get("order", "")]):
            dividers.append({"row": i + 1})
            seen_divider = True
            items.append(SourceRow(TAB_PICKUPS, "pickup", i + 1, section="pickup", result="divider", detail="NEXT DAY divider row"))
            continue
        below_divider += 1 if seen_divider else 0
        status = cells.get("sheet_status", "")
        src = SourceRow(TAB_PICKUPS, "pickup", i + 1, sku=cells.get("sku", ""), order=_order(cells.get("order", "")),
                        channel=cells.get("channel", "").upper(), notes=cells.get("notes", ""), status_text=status, section="pickup")
        if status.strip().upper() == "DONE":
            src.result, src.detail = "done", "Already DONE on the sheet"
        items.append(src)
    return items, {"blank_rows": blank_rows, "dividers": dividers, "rows_below_divider": below_divider}


def parse_closeouts(rows: Rows) -> tuple[list[dict], dict]:
    """One row per style. The tab repeats a style once per colour; colours are joined, and prices
    that disagree between colours are left empty and reported (the flag only needs the style)."""
    hi = next((i for i, r in enumerate(rows[:6]) if any(rules.norm_header(c) == "sku" for c in r)), None)
    if hi is None:
        raise rules.RuleError("bad_layout", "The Closeouts tab has no header row (SKU, Style Number, Color, Retail Price, Closeout Price).")
    heads = [rules.norm_header(c) for c in rows[hi]]
    col = lambda *names: next((j for j, h in enumerate(heads) if any(h.startswith(n) for n in names)), None)  # noqa: E731
    c_style, c_num, c_color = col("sku"), col("style number"), col("color")
    c_retail, c_close, c_del = col("retail"), col("closeout price"), col("delete")
    by_style: dict[str, dict] = {}
    report = {"rows": 0, "styles": 0, "blank_rows": 0, "conflicting_prices": [], "unreadable_prices": [], "deleted": 0, "colors_merged": 0}
    for i in range(hi + 1, len(rows)):
        row = rows[i]
        if not any(_clean(v) for v in row):
            continue
        style = _cell(row, c_style)
        if not style:
            report["blank_rows"] += 1
            continue
        report["rows"] += 1
        retail, close = _cell(row, c_retail), _cell(row, c_close)
        for label, raw, val in (("retail", retail, _price(retail)), ("closeout", close, _price(close))):
            if raw and val is None:
                report["unreadable_prices"].append({"row": i + 1, "style": style, "field": label, "value": raw[:30]})
        marked = _cell(row, c_del).strip().lower() in ("delete", "deleted", "yes", "y", "x", "true", "1")
        entry = by_style.setdefault(style.upper(), {"style": style, "style_number": _cell(row, c_num), "colors": [], "retail": [], "closeout": [], "active": False})
        color = _cell(row, c_color)
        if color and color not in entry["colors"]:
            entry["colors"].append(color)
        if _price(retail) is not None:
            entry["retail"].append(_price(retail))
        if _price(close) is not None:
            entry["closeout"].append(_price(close))
        entry["active"] = entry["active"] or not marked   # inactive only when every row of the style is marked Delete
        report["deleted"] += 1 if marked else 0
    out = []
    for e in by_style.values():
        prices = {}
        for key in ("retail", "closeout"):
            distinct = sorted(set(e[key]))
            if len(distinct) > 1:
                report["conflicting_prices"].append({"style": e["style"], "field": key, "values": distinct[:6]})
            prices[key] = distinct[0] if len(distinct) == 1 else None
        report["colors_merged"] += max(0, len(e["colors"]) - 1)
        out.append({"style": e["style"], "style_number": e["style_number"], "color": ", ".join(e["colors"]),
                    "retail_price": prices["retail"], "closeout_price": prices["closeout"], "active": e["active"]})
    report["styles"] = len(out)
    return out, report


# ── The plan ─────────────────────────────────────────────────────────────────

@dataclass
class Planned:
    prepared: dict
    pick_date: str
    sources: list[SourceRow]
    existing_id: str | None = None


@dataclass
class Plan:
    items: list[SourceRow]
    planned: list[Planned]
    closeout_styles: list[dict]
    memory: list[tuple[str, str]]
    report: dict
    counts: dict

    def unmatched(self) -> list[SourceRow]:
        return [s for s in self.items if s.result in ("no_sku", "invalid")]


MISSING = "-"  # what a missing SKU or order number shows when the person chose to load incomplete rows


def build_plan(conn, data: Mapping[str, Rows], *, now: datetime | None = None, allow_incomplete: bool = False) -> Plan:
    """Read the three tabs into a plan. Changes nothing. With allow_incomplete, rows missing a SKU or an
    order number become lines that show "-" there instead of being refused."""
    now = now or utc_now()
    today = working_day(now)
    pick_items, pick_report = parse_pick_list(data[TAB_PICK_LIST])
    pickup_items, pickup_report = parse_pickups(data[TAB_PICKUPS])
    closeout_rows, closeout_report = parse_closeouts(data[TAB_CLOSEOUTS])
    base = settings.load_rule_context(conn)
    # Only the Warehouse block has a Date column. Lines without their own date belong to the day
    # the sheet was prepared for (its latest Date), so one sheet does not split across two days.
    sheet_date = max((s.date for s in pick_items if s.date), default=None)

    # Rack memory: every rack in Warehouse and Wholesale rows, top to bottom, the last one for a style wins.
    memory: list[tuple[str, str]] = []
    skipped_racks = 0
    for s in pick_items:
        if s.result != "load" or s.block == "sale" or not s.rack:
            continue
        if s.sku and s.rack.isdigit():
            memory.append((rules.parse_sku(s.sku, base.style_overrides)["style"], s.rack))
        elif s.sku:
            skipped_racks += 1
    ctx = rules.RuleContext(
        sale_style_prefixes=base.sale_style_prefixes, style_overrides=base.style_overrides,
        closeout_styles=base.closeout_styles | frozenset(c["style"] for c in closeout_rows if c["active"]),
        rack_memory={**dict(base.rack_memory or {}), **dict(memory)})

    items = pick_items + pickup_items
    by_key: dict[tuple[str, str], Planned] = {}
    planned: list[Planned] = []
    unknown_status: list[dict] = []
    for s in items:
        if s.result != "load":
            continue
        sku_value, order_value, incomplete = s.sku, s.order, []
        if not sku_value:
            if not allow_incomplete:
                s.result, s.detail = "no_sku", "The row has no SKU"
                continue
            sku_value = MISSING
            incomplete.append("SKU")
        if not order_value and allow_incomplete:
            order_value = MISSING
            incomplete.append("order number")
        notes = s.notes
        forced = None
        if s.tab == TAB_PICKUPS:
            notes = rules.merge_pickup_status(s.status_text, s.notes)
            forced = rules.status_from_text(s.status_text)
            st = s.status_text.strip()
            if st and not st.lower().startswith("conf") and not forced:
                unknown_status.append({"row": s.row, "sku": s.sku, "status": st[:40]})
                notes = f"{st} {notes}".strip()    # never lose what the sheet said
        forced = forced or rules.status_from_text(notes)
        try:
            line = rules.prepare_line(
                {"sku": sku_value, "order": order_value, "channel": s.channel, "rack": s.rack, "notes": notes}, ctx, store="manual",
                default_channel="WHOLESALE" if s.block == "wholesale" else "SHOPIFY", force_section=s.section)
        except rules.RuleError as e:
            s.result, s.detail = "invalid", e.message
            continue
        if forced and line["status"] == "open" and forced in rules.STATUSES_BY_SECTION[line["section"]]:
            line["status"] = forced
        if incomplete:  # never combined or matched to another line: each incomplete row stays its own line
            s.detail = f"Loaded with no {' or '.join(incomplete)} (shown as {MISSING})"
            planned.append(Planned(line, s.date or sheet_date or today, [s], None))
            continue
        key = rules.duplicate_key(line["sku"], line["order_ref"])
        if key in by_key:  # identical rows on the sheet: one line with a bigger quantity (never lose a unit)
            target = by_key[key]
            target.prepared["qty"] = min(99, target.prepared["qty"] + 1)
            target.sources.append(s)
            s.result, s.detail = "combined", f"Same SKU and order as row {target.sources[0].row}: quantity {target.prepared['qty']}"
            continue
        existing = repo.find_duplicate(conn, line["sku"], line["order_ref"], "manual")
        p = Planned(line, s.date or sheet_date or today, [s], existing)
        by_key[key] = p
        planned.append(p)
        if existing:
            s.result, s.detail, s.line_id = "already_loaded", "Already on the board", existing

    to_create = [p for p in planned if not p.existing_id]
    by_section = {sec: sum(1 for p in to_create if p.prepared["section"] == sec) for sec in rules.SECTIONS}
    report = {
        "pick_list": pick_report, "pickups": pickup_report, "closeouts": closeout_report, "unknown_pickup_statuses": unknown_status,
        "racks_skipped_not_a_number": skipped_racks, "sheet_date": sheet_date,
        "warnings": pick_report["warnings"] + (["Rows were found below the NEXT DAY divider on Pickups; they are loaded as normal lines."] if pickup_report["rows_below_divider"] else []),
    }
    counts = {
        "closeout_styles": len(closeout_rows), "closeout_rows": closeout_report["rows"],
        "rack_memory_styles": len({st for st, _ in memory}), "rack_rows": len(memory),
        "lines_to_create": len(to_create), "by_section": by_section,
        "pick_list_rows": sum(1 for s in pick_items if s.result not in ("divider",)),
        "pickups_rows": sum(1 for s in pickup_items if s.result not in ("divider",)),
        "combined": sum(1 for s in items if s.result == "combined"), "already_loaded": sum(1 for s in items if s.result == "already_loaded"),
        "done_skipped": sum(1 for s in items if s.result == "done"),
        "dividers": len(pick_report["dividers"]) + len(pickup_report["dividers"]),
        "blank_rows": len(pick_report["blank_rows"]) + len(pickup_report["blank_rows"]),
        "no_sku": sum(1 for s in items if s.result == "no_sku"), "invalid": sum(1 for s in items if s.result == "invalid"),
    }
    counts["unmatched"] = counts["no_sku"] + counts["invalid"]
    # Rows only missing a SKU or an order number can still load (shown as "-") if the person allows it.
    counts["incomplete_loadable"] = counts["no_sku"] + sum(1 for s in items if s.result == "invalid" and s.detail == "Add an order number.")
    counts["incomplete_loaded"] = sum(1 for s in items if s.result == "load" and s.detail.startswith("Loaded with no "))
    return Plan(items, planned, closeout_rows, memory, report, counts)


# ── Parity report ────────────────────────────────────────────────────────────

PARITY_COLUMNS = ("tab", "block", "sheet_row", "sku", "order", "channel", "rack", "notes_or_status", "result", "detail", "pick_desk_line_id", "pick_desk_section")


def parity_rows(plan: Plan, conn=None) -> list[dict]:
    """Every sheet row and what became of it. 'unmatched' is a row that should have become a line and did not."""
    out = []
    cache: dict[str, dict | None] = {}
    for s in plan.items:
        section = ""
        if s.line_id and conn is not None:
            line = cache.setdefault(s.line_id, repo.get_line(conn, s.line_id))
            section = SECTION_LABEL.get(line["section"], "") if line else ""
        elif s.section:
            section = SECTION_LABEL.get(s.section, "")
        out.append({
            "tab": s.tab, "block": SECTION_LABEL.get(s.block, s.block), "sheet_row": s.row, "sku": s.sku, "order": s.order,
            "channel": s.channel, "rack": s.rack, "notes_or_status": (s.status_text + " " + s.notes).strip(),
            "result": {"load": "to be loaded", "combined": "combined into one line", "already_loaded": "already on the board",
                       "divider": "skipped: NEXT DAY divider", "done": "skipped: DONE", "no_sku": "UNMATCHED: no SKU",
                       "invalid": "UNMATCHED: cannot be read"}[s.result],
            "detail": s.detail, "pick_desk_line_id": s.line_id or "", "pick_desk_section": section})
    return out


def parity_csv(rows: Sequence[Mapping]) -> str:
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=PARITY_COLUMNS, extrasaction="ignore")
    w.writeheader()
    w.writerows(rows)
    return buf.getvalue()


def plan_view(plan: Plan, conn=None) -> dict:
    """What the Owner sees before anything is written."""
    return {"counts": plan.counts, "report": plan.report, "rows": parity_rows(plan, conn)}


# ── Load ─────────────────────────────────────────────────────────────────────

_EXPECTED = ("closeout_styles", "rack_memory_styles", "lines_to_create", "by_section", "unmatched")


def load(conn, data: Mapping[str, Rows], *, actor: str, expected: Mapping | None = None, now: datetime | None = None,
         allow_incomplete: bool = False) -> dict:
    """Write the plan inside the caller's transaction, then check parity. Any problem raises and the
    caller rolls everything back. Safe to run twice: lines already on the board are skipped."""
    if not (actor or "").strip():
        raise rules.RuleError("no_actor", "Every change needs a person or system actor.")
    now = now or utc_now()
    ts = iso(now)
    plan = build_plan(conn, data, now=now)
    if expected is not None:
        sent = {k: expected.get(k) for k in _EXPECTED}
        server = {k: plan.counts[k] for k in _EXPECTED}
        if sent != server:
            raise importer.PreviewMismatch(sent, server)
    if allow_incomplete:
        plan = build_plan(conn, data, now=now, allow_incomplete=True)
    if plan.counts["unmatched"]:
        raise rules.RuleError("unmatched_rows", f"{plan.counts['unmatched']} sheet rows cannot become lines. Fix them on the sheet "
                                                "(or in the report) and check again. Nothing was loaded.")
    to_create = [p for p in plan.planned if not p.existing_id]
    if not to_create and not plan.closeout_styles and not plan.memory:
        raise rules.RuleError("nothing_to_load", "There is nothing to load from the sheet.")

    closeout_result = closeouts.load_closeouts(conn, plan.closeout_styles, now=now)
    memory_result = rack_memory.load_memory(conn, plan.memory, actor=actor, now=now)

    batch_id = str(uuid.uuid4())
    c = plan.counts
    conn.execute(
        """INSERT INTO import_batches (id, kind, file_name, detected_format, column_map, rows_read, rows_added,
               rows_skipped_duplicate, rows_skipped_no_sku, rows_skipped_invalid, rows_skipped_finished,
               created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (batch_id, "csv", "one-time load from the old Orders sheet", FORMAT_NAME, json.dumps({"tabs": list(TABS)}),
         c["pick_list_rows"] + c["pickups_rows"], len(to_create), c["already_loaded"] + c["combined"], c["no_sku"], c["invalid"],
         c["done_skipped"], actor, ts, ts))
    conn.execute("INSERT INTO pick_desk_import_files (batch_id, file_name, content, created_at, expires_at) VALUES (?,?,?,?,?)",
                 (batch_id, "orders-sheet-snapshot.json", json.dumps(data).encode("utf-8"), ts, iso(now + importer.FILE_RETENTION)))
    for p in to_create:
        line = repo.add_line(conn, p.prepared, actor=actor, now=now, pick_date=p.pick_date, import_batch_id=batch_id)
        for s in p.sources:
            s.line_id = line["id"]
            if s.result == "load":
                s.result, s.detail = "load", "Loaded"
    for p in plan.planned:
        if p.existing_id:
            for s in p.sources:
                s.line_id = p.existing_id

    # Parity: every row that should be a line points at a line that exists with the right section and SKU.
    missing = []
    for s in plan.items:
        if s.result in ("load", "combined", "already_loaded"):
            line = repo.get_line(conn, s.line_id) if s.line_id else None
            if line is None or line["section"] != s.section or line["archived_at"]:
                missing.append(s.row)
    if missing:
        raise rules.RuleError("parity_failed", f"Parity check failed for sheet rows {missing[:10]}. Nothing was loaded.")
    rows = parity_rows(plan, conn)
    for r in rows:
        if r["result"] == "to be loaded":
            r["result"] = "loaded"
    summary = {"counts": plan.counts, "closeouts": closeout_result, "rack_memory": memory_result, "report": plan.report}
    conn.execute("INSERT INTO pick_desk_migration_reports (batch_id, summary, csv, created_by, created_at) VALUES (?,?,?,?,?)",
                 (batch_id, json.dumps(summary), parity_csv(rows), actor, ts))
    return {"batch": importer.get_batch(conn, batch_id), "counts": plan.counts, "closeouts": closeout_result,
            "rack_memory": memory_result, "report": plan.report, "rows": rows}


def get_report_csv(conn, batch_id: str) -> str | None:
    row = conn.execute("SELECT csv FROM pick_desk_migration_reports WHERE batch_id = ?", (batch_id,)).fetchone()
    return row[0] if row else None


def list_loads(conn) -> list[dict]:
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    return [dict(r) for r in cur.execute(
        "SELECT b.id, b.created_at, b.created_by, b.rows_added, b.undone_at FROM import_batches b "
        "WHERE b.detected_format = ? ORDER BY b.created_at DESC LIMIT 20", (FORMAT_NAME,))]
