"""Pick Desk business rules.

Pure module: no database, no network, no clock. The same code runs for manual
entry, imports (the preview is a server call to this module, so the browser
never has its own copy of a rule), Shopify ingest and tests.
Spec: "Pick Desk Build Spec", sections 4 and 5.
"""
from __future__ import annotations

import csv
import io
import re
from dataclasses import dataclass
from typing import Iterable, Mapping, Sequence

# ── Constants ────────────────────────────────────────────────────────────────

SECTIONS = ("warehouse", "sale", "wholesale", "pickup")
RACK_SECTIONS = ("warehouse", "wholesale")  # sections that use rack memory
STORES = ("tdo", "wdo", "kos", "ia", "manual")
WHOLESALE_STORES = ("wdo", "kos", "ia")
WHOLESALE_CHANNELS = ("WHOLESALE", "FGO", "FAIRE", "FASHIONGO")
KNOWN_CHANNELS = ("SHOPIFY",) + WHOLESALE_CHANNELS

DEFAULT_STYLE_OVERRIDES = ("D-RM4431P",)
DEFAULT_SALE_STYLE_PREFIXES = ("AP1E",)

STATUSES = ("open", "picked", "oos", "hold", "conf", "done")
STATUSES_BY_SECTION = {
    "warehouse": ("open", "picked", "oos", "hold"),
    "sale": ("open", "picked", "oos", "hold"),
    "wholesale": ("open", "picked", "oos", "hold"),
    "pickup": ("open", "conf", "done", "oos", "hold"),
}
STATUS_LABELS = {
    "warehouse": {"open": "To pick", "picked": "Picked", "oos": "OOS", "hold": "Hold"},
    "sale": {"open": "To pick", "picked": "Picked", "oos": "OOS", "hold": "Hold"},
    "wholesale": {"open": "To pick", "picked": "Picked", "oos": "OOS", "hold": "Hold"},
    "pickup": {"open": "Call vendor", "conf": "Confirmed", "done": "Picked up",
               "oos": "Vendor OOS", "hold": "Hold"},
}
FINISHED_STATUS = {"warehouse": "picked", "sale": "picked", "wholesale": "picked", "pickup": "done"}

RACK_SOURCES = ("typed", "sku", "memory", "import")
MAX_NOTES = 500
MIN_QTY, MAX_QTY = 1, 99


class RuleError(ValueError):
    """A rule was broken. Message is written for a warehouse person."""

    def __init__(self, code: str, message: str, field: str | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.field = field

    def as_dict(self) -> dict:
        out = {"code": self.code, "message": self.message}
        if self.field:
            out["field"] = self.field
        return out


# ── SKU parsing (spec 4: SKU parsing) ────────────────────────────────────────

_SALE_RE = re.compile(r"^#([^#\s]+)#(\d*)\s*(.*)$")


def _split_color_size(rest: str) -> tuple[str, str]:
    rest = rest.strip()
    if not rest:
        return "", ""
    if "-" in rest:
        color, size = rest.rsplit("-", 1)
        return color.strip(), size.strip()
    return "", rest


def parse_sku(sku: str, style_overrides: Iterable[str] = DEFAULT_STYLE_OVERRIDES) -> dict:
    """Return style, color, size and (Sale SKUs only) the rack digits.

    The SKU itself is never changed; callers store it exactly as received.
    """
    raw = (sku or "").strip()
    parsed = {"style": raw, "color": "", "size": "", "sku_rack": ""}
    if not raw:
        return parsed
    # Collapse a space after a dash for parsing only: "CDB2313- Red-6".
    text = re.sub(r"-\s+", "-", raw)

    if text.startswith("#"):
        m = _SALE_RE.match(text)
        if m:
            parsed["style"] = m.group(1)
            parsed["sku_rack"] = m.group(2)
            parsed["color"], parsed["size"] = _split_color_size(m.group(3))
        return parsed

    for override in sorted((o.strip() for o in style_overrides if o and o.strip()),
                           key=len, reverse=True):
        n = len(override)
        if text[:n].upper() == override.upper() and (len(text) == n or text[n] == "-"):
            parsed["style"] = text[:n]
            parsed["color"], parsed["size"] = _split_color_size(text[n + 1:])
            return parsed

    if "-" not in text:
        return parsed  # style is the whole SKU
    style, rest = text.split("-", 1)
    parsed["style"] = style
    parsed["color"], parsed["size"] = _split_color_size(rest)
    return parsed


def vendor_code(style: str) -> str:
    """Letters at the start of the style: MQ1772 -> MQ, D-RM4431P -> D."""
    m = re.match(r"[A-Za-z]+", style or "")
    return m.group(0).upper() if m else ""


# ── Order references and flags ───────────────────────────────────────────────

def normalize_order_ref(order: str) -> str:
    """Trim and drop leading '#'. Suffixes such as --EXC are kept."""
    return (order or "").strip().lstrip("#").strip()


_EXC_RE = re.compile(r"-{1,2}EXC$", re.IGNORECASE)


def is_exchange(order_ref: str) -> bool:
    return bool(_EXC_RE.search(normalize_order_ref(order_ref)))


def is_closeout(style: str, closeout_styles: Iterable[str]) -> bool:
    """`closeout_styles` must hold only ACTIVE styles."""
    s = (style or "").strip().upper()
    return bool(s) and s in {c.strip().upper() for c in closeout_styles if c}


def marketplace_channel(source: str) -> str | None:
    words = re.sub(r"[^A-Z0-9]+", " ", source.upper())
    if re.search(r"\b(?:FASHION *GO|FGO)\b", words):
        return "FGO"
    if re.search(r"\bFAIRE\b", words):
        return "FAIRE"
    return None


def normalize_channel(channel: str, default: str = "SHOPIFY") -> str:
    source = (channel or "").strip() or default.strip()
    return marketplace_channel(source) or source.upper()


def duplicate_key(sku: str, order_ref: str) -> tuple[str, str]:
    """Key for lines without a Shopify line item id."""
    return ((sku or "").strip(), normalize_order_ref(order_ref))


# ── Section routing (spec 4: first match wins) ───────────────────────────────

def route_section(
    sku: str,
    channel: str = "",
    store: str = "manual",
    *,
    person_section: str | None = None,
    sale_style_prefixes: Iterable[str] = DEFAULT_SALE_STYLE_PREFIXES,
    style_overrides: Iterable[str] = DEFAULT_STYLE_OVERRIDES,
) -> tuple[str, str]:
    """Return (section, section_source). Source is 'person' or 'rule'."""
    if person_section:
        if person_section not in SECTIONS:
            raise RuleError("bad_section", f"Unknown section: {person_section}.", "section")
        return person_section, "person"                                   # rule 1
    if (channel or "").strip().upper() in WHOLESALE_CHANNELS or (store or "").lower() in WHOLESALE_STORES:
        return "wholesale", "rule"                                        # rule 2
    if (sku or "").strip().startswith("#"):
        return "sale", "rule"                                             # rule 3
    style = parse_sku(sku, style_overrides)["style"]
    upper = style.upper()
    if any(p.strip() and upper.startswith(p.strip().upper()) for p in sale_style_prefixes):
        return "sale", "rule"                                             # rule 4
    if style[:1].isdigit():
        return "warehouse", "rule"                                        # rule 5
    return "pickup", "rule"                                               # rule 6


# ── Rack fill order (spec 4) ─────────────────────────────────────────────────

def clean_rack(value: str | None, section: str) -> str:
    """Return the rack if valid for the section, else ''. Warehouse and
    Wholesale racks are digits only; Sale accepts any text."""
    v = (value or "").strip()
    if not v or section == "pickup":
        return ""
    if section in RACK_SECTIONS and not v.isdigit():
        return ""
    return v


def resolve_rack(
    section: str,
    *,
    typed: str | None = None,
    import_rack: str | None = None,
    sku_rack: str | None = None,
    memory_rack: str | None = None,
) -> tuple[str, str | None]:
    """typed > import column > Sale SKU > rack memory (Warehouse/Wholesale) > empty.

    Vendor pickups never get a rack.
    """
    if section == "pickup":
        return "", None
    for value, source in ((typed, "typed"), (import_rack, "import"), (sku_rack, "sku")):
        rack = clean_rack(value, section)
        if rack:
            return rack, source
    if section in RACK_SECTIONS:
        rack = clean_rack(memory_rack, section)
        if rack:
            return rack, "memory"
    return "", None


def rack_sort_key(section: str, rack: str, sku: str, style: str = "") -> tuple:
    """Board and pick-sheet order. Warehouse/Sale/Wholesale: rack ascending
    (empty last), then SKU. Vendor pickups: vendor code, then SKU."""
    if section == "pickup":
        return (vendor_code(style or parse_sku(sku)["style"]), sku)
    r = (rack or "").strip()
    if not r:
        return (1, 0, "", sku)
    if r.isdigit():
        return (0, int(r), "", sku)
    return (0, 10 ** 12, r, sku)


# ── Statuses ─────────────────────────────────────────────────────────────────

def status_label(section: str, status: str) -> str:
    return STATUS_LABELS[section].get(status, status)


def is_finished(section: str, status: str) -> bool:
    return status == FINISHED_STATUS.get(section)


def validate_status(section: str, status: str) -> None:
    if status not in STATUSES_BY_SECTION.get(section, ()):
        raise RuleError("bad_status", f"'{status}' is not a valid status for this section.", "status")


def map_status_on_move(status: str, from_section: str, to_section: str) -> str:
    """picked/done swap, conf becomes open outside Vendor pickups."""
    if (from_section == "pickup") == (to_section == "pickup"):
        return status
    if to_section == "pickup":
        return "done" if status == "picked" else status
    if status == "done":
        return "picked"
    if status == "conf":
        return "open"
    return status


_CONF_RE = re.compile(r"^\s*conf[a-z]*\.?\s*[#:]?\s*([A-Za-z0-9-]+)", re.IGNORECASE)


def status_from_text(text: str) -> str | None:
    """The old sheet marks a line out of stock or on hold by typing it in the Status/Notes
    column ("OOS", "OOS size 4", "Hold"). Returns 'oos', 'hold' or None."""
    t = (text or "").strip().upper()
    if t.startswith("OOS") or t.startswith("VENDOR OOS"):
        return "oos"
    if t.startswith("HOLD"):
        return "hold"
    return None


def merge_pickup_status(status: str, notes: str) -> str:
    """The old Pickups tab keeps the vendor confirmation in its Status column ("Conf. 6902").
    A pick line reads it from the notes, so put it there, in front of anything already in Notes."""
    s, n = (status or "").strip(), (notes or "").strip()
    if s.lower().startswith("conf") and not n.lower().startswith("conf"):
        return f"{s} {n}".strip()
    return n


def detect_confirmation(notes: str, section: str, status: str) -> str | None:
    """Return the confirmation number when a Vendor pickup note starting with
    'Conf' should set status to conf, else None.

    Decision: a note with no number ("Conf." / "Conf. #") does not confirm,
    so the placeholder text cannot confirm a pickup by accident.
    """
    if section != "pickup" or status != "open":
        return None
    m = _CONF_RE.match(notes or "")
    return m.group(1) if m else None


# ── Single line normalising (manual entry, imports and Shopify all use this) ─

@dataclass(frozen=True)
class RuleContext:
    sale_style_prefixes: Sequence[str] = DEFAULT_SALE_STYLE_PREFIXES
    style_overrides: Sequence[str] = DEFAULT_STYLE_OVERRIDES
    closeout_styles: frozenset[str] = frozenset()
    rack_memory: Mapping[str, str] | None = None  # style -> rack


def parse_qty(value) -> int:
    if value is None or str(value).strip() == "":
        return 1
    try:
        qty = int(float(str(value).strip()))
    except ValueError:
        raise RuleError("bad_qty", f"Qty '{value}' is not a number.", "qty")
    if not (MIN_QTY <= qty <= MAX_QTY):
        raise RuleError("bad_qty", f"Qty must be between {MIN_QTY} and {MAX_QTY}.", "qty")
    return qty


def prepare_line(
    raw: Mapping[str, object],
    ctx: RuleContext = RuleContext(),
    *,
    store: str = "manual",
    default_channel: str = "SHOPIFY",
    force_section: str | None = None,
) -> dict:
    """Turn raw fields (sku, order, channel, qty, rack, section, notes) into the
    derived fields stored on a pick line. Raises RuleError on bad input."""
    sku = str(raw.get("sku") or "").strip()
    if not sku:
        raise RuleError("no_sku", "Add a SKU.", "sku")
    order_ref = normalize_order_ref(str(raw.get("order") or raw.get("order_ref") or ""))
    if not order_ref:
        raise RuleError("no_order", "Add an order number.", "order")
    notes = str(raw.get("notes") or "").strip()
    if len(notes) > MAX_NOTES:
        raise RuleError("notes_too_long", f"Notes can be at most {MAX_NOTES} characters.", "notes")

    channel = normalize_channel(str(raw.get("channel") or ""), default_channel)
    parsed = parse_sku(sku, ctx.style_overrides)
    style = parsed["style"]
    section, source = route_section(
        sku, channel, store,
        person_section=force_section or (str(raw.get("section") or "") or None),
        sale_style_prefixes=ctx.sale_style_prefixes,
        style_overrides=ctx.style_overrides,
    )
    memory = (ctx.rack_memory or {}).get(style)
    rack, rack_source = resolve_rack(
        section,
        typed=str(raw.get("typed_rack") or ""),
        import_rack=str(raw.get("rack") or ""),
        sku_rack=parsed["sku_rack"],
        memory_rack=memory,
    )
    status = "open"
    vendor_conf = ""
    conf = detect_confirmation(notes, section, status)
    if conf:
        status, vendor_conf = "conf", conf
    return {
        "store": store if store in STORES else "manual",
        "sku": sku,
        "style": style,
        "color": parsed["color"],
        "size": parsed["size"],
        "order_ref": order_ref,
        "is_exchange": is_exchange(order_ref),
        "channel": channel,
        "qty": parse_qty(raw.get("qty")),
        "section": section,
        "section_source": source,
        "rack": rack,
        "rack_source": rack_source,
        "status": status,
        "notes": notes,
        "vendor_conf": vendor_conf,
        "vendor_code": vendor_code(style) if section == "pickup" else "",
        "is_closeout": is_closeout(style, ctx.closeout_styles),
    }


# ── File reading and column detection (spec 5: CSV and paste) ────────────────

def decode_bytes(raw: bytes) -> str:
    """UTF-8 (BOM dropped); if not valid UTF-8, Windows-1252."""
    if raw.startswith(b"\xef\xbb\xbf"):
        raw = raw[3:]
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw.decode("cp1252", errors="replace")


def detect_delimiter(text: str) -> str:
    first = text.lstrip("\r\n").split("\n", 1)[0]
    return "\t" if first.count("\t") > first.count(",") else ","


def parse_table(text: str) -> list[list[str]]:
    """Quoted fields, doubled quotes and line breaks inside quotes are handled
    by the csv module. Fully blank rows are dropped."""
    text = text.lstrip("﻿")
    delim = detect_delimiter(text)
    rows = list(csv.reader(io.StringIO(text, newline=""), delimiter=delim))
    return [[c.strip() for c in r] for r in rows if any(c.strip() for c in r)]


def norm_header(cell: str) -> str:
    return re.sub(r"\s+", " ", (cell or "").strip().lower())


HEADER_NAMES: dict[str, tuple[str, ...]] = {
    "sku": ("sku", "lineitem sku", "item sku", "variant sku", "product sku", "item"),
    "order": ("order #", "order", "order number", "order no", "name", "order id", "po", "po #"),
    "channel": ("channel", "source", "store", "store name", "order source", "marketplace", "sales channel"),
    "rack": ("rack", "location", "bin", "bin location", "warehouse location"),
    "qty": ("qty", "quantity", "lineitem quantity", "item quantity", "units"),
    "notes": ("notes", "note", "status/oos/notes", "notes / oos / other",
              "status / oos / notes", "comments"),
}
_ALL_HEADERS = {h for names in HEADER_NAMES.values() for h in names} | {"lineitem fulfillment status", "status"}
FIELD_ORDER = ("sku", "order", "channel", "rack", "qty", "notes")


def is_header_row(cells: Sequence[str]) -> bool:
    return any(norm_header(c) in _ALL_HEADERS for c in cells)


def detect_format(header_cells: Sequence[str]) -> str:
    h = {norm_header(c) for c in header_cells}
    if "name" in h and "lineitem sku" in h:
        return "shopify"
    if "order number" in h and "sku" in h:
        return "shipstation"
    if "sku" in h and "rack" in h:
        return "pick_list"
    if "sku" in h and "status" in h:
        return "pickups"
    return "generic"


def map_columns_by_header(header_cells: Sequence[str], fmt: str | None = None) -> dict[str, int]:
    """field -> column index. A column is used once. Shopify exports use only
    Name, Lineitem sku, Lineitem quantity and Lineitem fulfillment status."""
    fmt = fmt or detect_format(header_cells)
    heads = [norm_header(c) for c in header_cells]
    if fmt == "shopify":
        wanted = {"order": "name", "sku": "lineitem sku", "qty": "lineitem quantity",
                  "fulfillment_status": "lineitem fulfillment status"}
        return {f: heads.index(h) for f, h in wanted.items() if h in heads}
    out: dict[str, int] = {}
    used: set[int] = set()
    for field in FIELD_ORDER:
        for name in HEADER_NAMES[field]:
            if name in heads:
                idx = heads.index(name)
                if idx not in used:
                    out[field] = idx
                    used.add(idx)
                    break
    if fmt == "pickups" and "status" in heads and heads.index("status") not in used:
        out["sheet_status"] = heads.index("status")  # DONE rows are finished; the importer skips them
    return out


def map_blocks_by_header(header_cells: Sequence[str], fmt: str | None = None) -> list[dict[str, int]]:
    """Like map_columns_by_header, but the old Pick List tab repeats its columns
    in side-by-side blocks (Warehouse, Sale, Wholesale). When the SKU header
    appears more than once, the nth occurrence of each field belongs to block n."""
    fmt = fmt or detect_format(header_cells)
    base = map_columns_by_header(header_cells, fmt)
    if fmt == "shopify":
        return [base]
    heads = [norm_header(c) for c in header_cells]
    sku_cols = [j for j, h in enumerate(heads) if h in HEADER_NAMES["sku"]]
    if len(sku_cols) < 2:
        return [base]
    blocks: list[dict[str, int]] = []
    for n in range(len(sku_cols)):
        block: dict[str, int] = {}
        for field in FIELD_ORDER:
            cols = [j for j, h in enumerate(heads) if h in HEADER_NAMES[field]]
            if n < len(cols):
                block[field] = cols[n]
        blocks.append(block)
    return blocks


def find_header_index(rows: Sequence[Sequence[str]], max_scan: int = 3) -> int | None:
    """Index of the header row among the first few rows, else None.

    The old Pick List tab has a row of section names (Warehouse, Sale Items /
    Numeros, Wholesale) above its column headers. Rows above the header are
    only skipped when they hold no SKU-, order- or rack-like cells, so a data
    row is never mistaken for a preamble."""
    for i, row in enumerate(rows[:max_scan]):
        if is_header_row(row):
            if i == 0 or not any(_row_has_data(r) for r in rows[:i]):
                return i
            return None
    return None


def _row_has_data(row: Sequence[str]) -> bool:
    return any(c.strip() and (_looks_like_sku(c.strip()) or _looks_like_order(c.strip())
                              or _RACK_RE.match(c.strip())) for c in row)


_ORDER_NUM_RE = re.compile(r"^#?\d{5,7}(?:-{1,2}EXC)?$", re.IGNORECASE)
_ORDER_MIXED_RE = re.compile(r"^(?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9]{8,14}$")
_RACK_RE = re.compile(r"^\d{1,5}$")


def _looks_like_order(c: str) -> bool:
    return bool(_ORDER_NUM_RE.match(c) or _ORDER_MIXED_RE.match(c))


def _looks_like_sku(c: str) -> bool:
    if _looks_like_order(c):
        return False
    return c.startswith("#") or (bool(re.search(r"[A-Za-z]", c)) and "-" in c)


def map_columns_by_content(
    rows: Sequence[Sequence[str]], extra_channels: Iterable[str] = ()
) -> dict[str, int]:
    """Headerless paste: match columns by content, best match first, each column
    used once; a column must match at least half of its non-empty cells."""
    channels = {normalize_channel(c) for c in (*KNOWN_CHANNELS, *extra_channels) if c}
    tests = {
        "channel": lambda c: normalize_channel(c) in channels,
        "sku": _looks_like_sku,
        "order": _looks_like_order,
        "rack": lambda c: bool(_RACK_RE.match(c)),
    }
    priority = {"channel": 0, "sku": 1, "order": 2, "rack": 3}
    width = max((len(r) for r in rows), default=0)
    scored = []
    for col in range(width):
        cells = [r[col].strip() for r in rows if col < len(r) and r[col].strip()]
        if not cells:
            continue
        for field, test in tests.items():
            frac = sum(1 for c in cells if test(c)) / len(cells)
            if frac >= 0.5:
                scored.append((-frac, priority[field], col, field))
    scored.sort()
    out: dict[str, int] = {}
    used: set[int] = set()
    for _neg, _p, col, field in scored:
        if field not in out and col not in used:
            out[field] = col
            used.add(col)
    for col in range(width):  # notes: whatever is left
        if col not in used and any(col < len(r) and r[col].strip() for r in rows):
            out["notes"] = col
            break
    return out


def is_fulfilled_row(fulfillment_status: str) -> bool:
    return (fulfillment_status or "").strip().lower() == "fulfilled"
