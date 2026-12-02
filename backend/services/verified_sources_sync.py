"""Competitor tracker sheet -> verified_sources_missing_items.

Only the actionable gaps are kept. A row we already sell at any price is not a
problem to work on, so it never reaches the table; what lands here is a style we
do not carry, a style whose colours we are short of, or one the competitor has
in stock while we do not.

The tabs do not share a schema. Four of them exist today, written by different
scrapers at different times, and they disagree on column names, on how a status
is spelled, and on which competitor they compare against. Rather than one parser
guessing per row, each shape is declared once in SCHEMAS and matched by its
header — an unknown shape is reported rather than half-read, because a silent
mis-parse here reads as "no gaps found", the same answer as everything is fine.

Validated against the live sheet on 2026-08-19; see SCHEMAS for what each tab
actually carries.
"""
from __future__ import annotations

import hashlib
import json
import re
import sqlite3
from datetime import datetime, timezone
from typing import Any, Callable, Iterable

from config import settings
from services.sheets import get_sheet_titles, read_sheet

# Both workbooks are declared in config.py next to every other dashboard's
# sheet, so there is one place to look and a reviewer sees them in the diff.
# The tracker holding one tab per vendor.
COMPETITOR_TRACKER_ID = settings.MISSING_ITEMS_TRACKER_SHEET_ID
COMPETITOR_TRACKER_URL = settings.MISSING_ITEMS_TRACKER_SHEET_URL
# The index of vendors and the two sources each was checked against.
VERIFIED_SOURCES_ID = settings.MISSING_ITEMS_SOURCES_SHEET_ID
VERIFIED_SOURCES_URL = settings.MISSING_ITEMS_SOURCES_SHEET_URL
VERIFIED_SOURCES_TAB = settings.MISSING_ITEMS_SOURCES_SHEET_TAB

# Tabs that hold no comparison rows. "Manual review" is a human worklist by the
# boss's explicit instruction ("ignore the manual review, those don't matter").
#
# `Sheet1` is NOT scratch and must never be skipped: the workbook is titled
# "LaDivine vs Couture Candy Competitor Tracker" and Sheet1 is the LaDivine tab —
# 947 rows, 81 of them NOT CARRIED. It is the only vendor without a named tab,
# so skipping it silently dropped a whole vendor.
SKIP_TAB_PATTERNS = ("manual review", "instructions", "sheet2")

# Values that appear in a vendor column but are not vendors. Sheet1 carries an
# "About this tracker" legend and the scraper's own reject rows below the data.
NON_VENDOR_VALUES = {
    "vendor", "about this tracker", "field", "scope", "match rule", "price",
    "colors", "color guide", "coverage", "source snapshot", "issue",
    "multiple live tdo matches", "no usable style",
}

# Our three problem kinds.
NOT_CARRIED = "not_carried"
MISSING_COLORS = "missing_colors"
OUT_OF_STOCK = "out_of_stock"


def _norm_status(raw: str) -> str:
    """Fold a sheet status onto one key.

    The two vocabularies differ only in punctuation — `CARRY — HIGHER` against
    `CARRY_HIGHER` — so the em dash, underscores and spacing are flattened
    rather than every spelling being listed twice.
    """
    s = (raw or "").strip().upper()
    s = s.replace("—", " ").replace("-", " ").replace("_", " ")
    return re.sub(r"\s+", " ", s).strip()


def _split_colors(raw: str) -> list[str]:
    if not raw:
        return []
    # Vendors have used commas, slashes, pipes, semicolons and hard line breaks
    # for the same list. All of them mean "next colour".
    parts = re.split(r"[,/|;\r\n]", raw)
    return [p.strip() for p in parts if p.strip()]


def _to_float(text: str) -> float | None:
    text = re.sub(r"[^0-9.\-]", "", text or "")
    if not text or text in {"-", ".", "-."}:
        return None
    try:
        return float(text)
    except ValueError:
        return None


def _price(raw: Any) -> float | None:
    """One price from a cell, where a comma means two different things.

    R&M Richards writes one price per variant — `169.0,169.0,169.0` — so the
    comma separates repeats. Everywhere else a comma is a thousands separator,
    and `$1,299.00` is one number. Taking the text before the first comma got
    R&M right and turned every four-figure dress into $1.00.

    The two are told apart by what the parts actually are: a repeat list is two
    or more parts that all carry the same value. Anything else is one number
    whose commas are punctuation.
    """
    if raw is None:
        return None

    text = str(raw).strip()
    if not text:
        return None

    parts = [p.strip() for p in text.split(",") if p.strip()]
    if len(parts) > 1:
        values = [_to_float(p) for p in parts]
        if all(v is not None for v in values) and len(set(values)) == 1:
            return values[0]  # repeated per-variant list

    return _to_float(text)  # commas, if any, were thousands separators


# The competitor a domain belongs to. The schema's default is only a fallback:
# three tabs share the Couture Candy layout but Eva Fashion is actually compared
# against Sheer Dreamz, so labelling by tab layout mislabels a whole vendor.
COMPETITOR_DOMAINS = {
    "couturecandy.com": "Couture Candy",
    "sheerdreamz.com": "Sheer Dreamz",
    "newyorkdress.com": "NewYorkDress",
    "frenchnovelty.com": "French Novelty",
    "rmrichards.nyc": "R&M Richards",
    "macys.com": "Macy's",
}


def _competitor_from_url(url: str) -> str | None:
    if not url:
        return None
    host = re.sub(r"^https?://(www\.)?", "", url.strip().lower()).split("/")[0]
    for domain, name in COMPETITOR_DOMAINS.items():
        if host.endswith(domain):
            return name
    return None


class Schema:
    """One tab layout, keyed by the columns it must have."""

    def __init__(
        self,
        name: str,
        required: Iterable[str],
        competitor: str,
        field_map: dict[str, str],
        action_log: dict[str, int] | None = None,
    ):
        self.name = name
        self.required = {c.lower() for c in required}
        self.competitor = competitor
        self.field_map = field_map
        # Columns the merchandiser keeps to the right of the data, past the
        # header row, so they can only be addressed by position. Declared per
        # schema and read defensively — a short row simply has none.
        self.action_log = action_log or {}

    def matches(self, headers: list[str]) -> bool:
        lower = {h.strip().lower() for h in headers}
        return self.required.issubset(lower)


# Header sets are what identify a tab; the vendor name never is, because a new
# vendor scraped by an existing scraper must not need a code change.
SCHEMAS: list[Schema] = [
    # Current common export used by the vendor and retailer comparison tabs.
    Schema(
        name="competitor_export",
        required=["style", "competitor title", "tdo carry status", "competitor url"],
        competitor="Competitor",
        field_map={
            "style": "style",
            "status": "tdo carry status",
            "title": "competitor title",
            "competitor_price": "competitor price",
            "tdo_price": "tdo price",
            "missing_colors": "colors at competitor not on tdo",
            "competitor_url": "competitor url",
            "source_url": "tdo url",
        },
    ),
    # Terani Couture, Adora Design, Eva Fashion — compared against Couture Candy.
    Schema(
        name="couture_candy",
        required=["vendor", "style", "status", "competitor url"],
        competitor="Couture Candy",
        field_map={
            "vendor": "vendor",
            "style": "style",
            "status": "status",
            "title": "tdo title",
            "competitor_price": "competitor price",
            "tdo_price": "tdo price",
            "missing_colors": "missing tdo colors",
            "all_colors": "competitor colors",
            "competitor_url": "competitor url",
            "source_url": "tdo product url",
        },
        # A..K are headered; L, M and O are the working columns the team fills
        # in by hand — the note of what to do, when it was worked, and the
        # green "Added colors" marker that says it is done. They are the only
        # record in the sheet of whether a gap has already been actioned, which
        # is exactly what "see if we did add any missing items" asks for.
        action_log={"sheet_note": 11, "sheet_action_at": 12, "sheet_done": 14},
    ),
    # Mac Duggal, Jovani, Nox Anabel, Marsoni — compared against NewYorkDress.
    Schema(
        name="newyorkdress",
        required=["style", "nyd_title", "status", "tdo_colors_missing"],
        competitor="NewYorkDress",
        field_map={
            "style": "style",
            "status": "status",
            "title": "tdo_title",
            "competitor_price": "nyd_price",
            "tdo_price": "tdo_price",
            "missing_colors": "tdo_colors_missing",
            "all_colors": "nyd_colors",
        },
    ),
    # R&M Richards — carries stock rather than colours.
    Schema(
        name="rm_richards",
        required=["style", "handle", "status", "tdo_stock"],
        competitor="R&M Richards source",
        field_map={
            "style": "style",
            "status": "status",
            "title": "tdo_title",
            "competitor_price": "comp_prices",
            "tdo_price": "tdo_price",
        },
    ),
    # Amoris — the thinnest tab: no colours, no titles beyond ours.
    Schema(
        name="amoris",
        required=["style", "url", "comp_price", "status"],
        competitor="Amoris source",
        field_map={
            "style": "style",
            "status": "status",
            "title": "tdo_title",
            "competitor_price": "comp_price",
            "tdo_price": "tdo_price",
            "competitor_url": "url",
        },
    ),
]


def _a1(tab: str) -> str:
    """A quoted A1 range covering the whole tab.

    Two bugs live here if this is done inline. A tab named `Bob's Tab` closes
    the quote early and the request fails; and a fixed row ceiling silently
    truncates — `A1:Z2000` cut the Jovani tab, which has 3,085 rows, losing
    1,085 of them without any error. An open-ended range has no ceiling to
    outgrow.
    """
    return "'" + tab.replace("'", "''") + "'!A:Z"


def _fingerprint(status: str, missing_colors: list[str]) -> str:
    """What makes this row the problem it is.

    Identity (vendor, style, competitor) says WHICH listing; this says WHAT is
    wrong with it. When it changes the issue is materially different, so a
    human's earlier "resolved" no longer applies to it.
    """
    colours = ",".join(sorted(c.strip().lower() for c in missing_colors if c.strip()))
    return hashlib.sha1(f"{status}|{colours}".encode("utf-8")).hexdigest()


def _classify(status_key: str, missing_colors: list[str]) -> str | None:
    """The problem this row represents, or None when it is not one.

    "Missing colours" is not a status in the sheet — every such row is filed
    under one of the CARRY statuses, with the shortfall in a separate column. So
    it is derived: we carry the style, and are short of colours on it.
    """
    if status_key in {"NOT CARRIED", "NOT CARRY"}:
        return NOT_CARRIED
    if "OUT OF STOCK" in status_key:
        return OUT_OF_STOCK
    if (status_key.startswith("CARRY") or status_key == "CARRIED") and missing_colors:
        return MISSING_COLORS
    return None


def _rows_from_tab(
    tab: str,
    values: list[list[str]],
) -> tuple[list[dict], str | None, dict[str, set[str]]]:
    """Parsed problem rows, skip reason, and distinct competitor styles by vendor."""
    if not values:
        return [], "empty tab", {}

    headers = [h.strip() for h in values[0]]
    schema = next((s for s in SCHEMAS if s.matches(headers)), None)
    if schema is None:
        return [], f"unrecognised columns: {headers[:6]}", {}

    index = {h.lower(): i for i, h in enumerate(headers)}

    def cell(row: list[str], key: str) -> str:
        col = schema.field_map.get(key)
        if col is None:
            return ""
        i = index.get(col)
        if i is None or i >= len(row):
            return ""
        return (row[i] or "").strip()

    out: list[dict] = []
    inventory_styles: dict[str, set[str]] = {}
    for offset, row in enumerate(values[1:], start=2):
        if not any((c or "").strip() for c in row):
            continue

        style = cell(row, "style")
        raw_status = cell(row, "status")
        # Some tabs repeat their header row; it parses as a row whose style
        # literally reads "Style", which is not a garment.
        if not style or style.lower() in {"style", "vendor"}:
            continue

        # A tab's own Vendor column beats its title. Sheet1 holds LaDivine, so
        # naming rows after the tab would file a real vendor under "Sheet1".
        vendor = cell(row, "vendor") or tab.strip()
        # Sheet1 also carries a legend block and the scraper's reject rows in
        # that same column; they are not vendors and must not become one.
        if vendor.lower() in NON_VENDOR_VALUES:
            continue

        inventory_styles.setdefault(vendor, set()).add(style.casefold())

        missing = _split_colors(cell(row, "missing_colors"))
        kind = _classify(_norm_status(raw_status), missing)
        if kind is None:
            continue

        competitor_url = cell(row, "competitor_url") or None

        def logged(key: str) -> str | None:
            i = schema.action_log.get(key)
            if i is None or i >= len(row):
                return None
            return (row[i] or "").strip() or None

        out.append(
            {
                "vendor": vendor,
                "style_number": style,
                "title": cell(row, "title") or None,
                "image_url": None,  # no tab carries one today
                "competitor_name": _competitor_from_url(competitor_url) or schema.competitor,
                "source_url": cell(row, "source_url") or None,
                "competitor_url": competitor_url,
                "status": kind,
                "raw_status": raw_status or None,
                "issue_fingerprint": _fingerprint(kind, missing),
                "missing_colors": json.dumps(missing),
                "all_colors": json.dumps(_split_colors(cell(row, "all_colors"))),
                "vendor_price": None,
                "competitor_price": _price(cell(row, "competitor_price")),
                "tdo_price": _price(cell(row, "tdo_price")),
                "sheet_name": tab,
                "sheet_row_id": offset,
                "sheet_note": logged("sheet_note"),
                "sheet_action_at": logged("sheet_action_at"),
                "sheet_done": logged("sheet_done"),
            }
        )

    return out, None, inventory_styles


def vendor_sources() -> list[dict]:
    """The verified-sources index: which two sources each vendor is checked against.

    This is the first half of what was asked for — "it lists the vendor on the
    left, and then the source where it's gonna search, and then the other
    source". 106 vendors are listed here while only nine have a tracker tab, so
    the gap between the two is itself the answer to "what is not being checked
    yet".
    """
    try:
        values = read_sheet(VERIFIED_SOURCES_ID, f"'{VERIFIED_SOURCES_TAB}'!A1:D200")
    except Exception:
        return []

    out: list[dict] = []
    for row in values[1:]:
        name = (row[0] or "").strip() if row else ""
        if not name:
            continue

        def col(i: int) -> str:
            return (row[i] or "").strip() if len(row) > i else ""

        listings = re.sub(r"[^0-9]", "", col(1))
        out.append(
            {
                "vendor": name,
                "tdo_listings": int(listings) if listings else None,
                "source_1": col(2) or None,
                "source_2": col(3) or None,
            }
        )
    return out


def _merge_duplicates(rows: list[dict]) -> list[dict]:
    """Collapse rows that share an identity, without losing what differed.

    A vendor tab can list the same style against the same competitor more than
    once — a second listing, a re-scrape, a split colourway. The table stores
    one row per identity, so these must be combined before the upsert rather
    than overwriting each other inside the same run, where whichever row landed
    last silently won.

    The merge is deterministic and additive: colour lists become the union in
    first-seen order, the first non-empty value wins for every scalar, and the
    worst status wins because that is the one worth working.
    """
    severity = {NOT_CARRIED: 2, OUT_OF_STOCK: 1, MISSING_COLORS: 0}
    merged: dict[tuple, dict] = {}

    for r in rows:
        key = (r["vendor"], r["style_number"], r["competitor_name"])
        prior = merged.get(key)
        if prior is None:
            merged[key] = dict(r)
            continue

        for field in ("missing_colors", "all_colors"):
            seen_c: list[str] = []
            for source in (prior[field], r[field]):
                for colour in json.loads(source or "[]"):
                    if colour not in seen_c:
                        seen_c.append(colour)
            prior[field] = json.dumps(seen_c)

        for field in ("title", "source_url", "competitor_url", "raw_status",
                      "competitor_price", "tdo_price", "vendor_price",
                      "sheet_note", "sheet_action_at", "sheet_done"):
            if prior.get(field) in (None, "") and r.get(field) not in (None, ""):
                prior[field] = r[field]

        if severity.get(r["status"], -1) > severity.get(prior["status"], -1):
            prior["status"] = r["status"]

        # Recomputed from the merged colour set, not inherited.
        prior["issue_fingerprint"] = _fingerprint(
            prior["status"], json.loads(prior["missing_colors"] or "[]"))

    return list(merged.values())


def sync(conn: sqlite3.Connection, on_progress: Callable[[str], None] | None = None) -> dict:
    """Re-read every vendor tab and reconcile the local mirror.

    Reconciliation is scoped to the tabs that were actually read. A tab that
    failed keeps its stored rows untouched, because "I could not read Jovani"
    and "Jovani has no problems left" are opposite facts and the old global
    prune treated them the same — one timed-out request deleted 1,314 rows
    along with the human's resolved flags and notes.

    That scoping is also what lets a genuinely empty tab clear its backlog: the
    old `if parsed:` guard skipped pruning whenever nothing was found anywhere,
    so a month in which everything got fixed left every stale row on screen.

    `notes` always survives. `is_resolved` survives only while the problem
    stays the same — see `_fingerprint`.
    """
    started = datetime.now(timezone.utc)
    now = started.isoformat()

    try:
        titles = get_sheet_titles(COMPETITOR_TRACKER_ID)
    except Exception as exc:
        _record_run(conn, now, None, "failed", 0, [], [], 0, 0, str(exc)[:300])
        raise

    tabs = [t for t in titles
            if not any(p in t.lower() for p in SKIP_TAB_PATTERNS)]

    parsed: list[dict] = []
    competitor_styles: dict[str, set[str]] = {}
    completed: list[str] = []
    skipped: list[dict] = []

    for tab in tabs:
        if on_progress:
            on_progress(tab)
        try:
            values = read_sheet(COMPETITOR_TRACKER_ID, _a1(tab))
        except Exception as exc:
            skipped.append({"tab": tab, "reason": f"read failed: {exc}"[:200]})
            continue

        rows, reason, tab_styles = _rows_from_tab(tab, values)
        if reason:
            skipped.append({"tab": tab, "reason": reason})
            continue

        # Completed with zero problem rows is a real, useful answer.
        completed.append(tab)
        parsed.extend(rows)
        for vendor, styles in tab_styles.items():
            competitor_styles.setdefault(vendor, set()).update(styles)

    parsed = _merge_duplicates(parsed)
    cur = conn.cursor()

    cur.executemany(
        """INSERT INTO verified_sources_registry
               (vendor, competitor_inventory, synced_at)
           VALUES (?,?,?)
           ON CONFLICT(vendor) DO UPDATE SET
               competitor_inventory = excluded.competitor_inventory,
               synced_at = excluded.synced_at""",
        [(vendor, len(styles), now) for vendor, styles in competitor_styles.items()],
    )

    reopened = 0
    for r in parsed:
        prior = cur.execute(
            "SELECT id, is_resolved, issue_fingerprint FROM verified_sources_missing_items "
            "WHERE vendor = ? AND style_number = ? AND competitor_name IS ?",
            (r["vendor"], r["style_number"], r["competitor_name"]),
        ).fetchone()

        changed = bool(prior) and prior[2] != r["issue_fingerprint"]
        if changed and prior[1]:
            reopened += 1

        cur.execute(
            """
            INSERT INTO verified_sources_missing_items
                (vendor, style_number, title, image_url, competitor_name, source_url,
                 competitor_url, status, raw_status, missing_colors, all_colors,
                 vendor_price, competitor_price, tdo_price, sheet_name, sheet_row_id,
                 last_synced_at, first_seen_at, issue_fingerprint,
                 sheet_note, sheet_action_at, sheet_done)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(vendor, style_number, competitor_name) DO UPDATE SET
                title             = excluded.title,
                source_url        = excluded.source_url,
                competitor_url    = excluded.competitor_url,
                status            = excluded.status,
                raw_status        = excluded.raw_status,
                missing_colors    = excluded.missing_colors,
                all_colors        = excluded.all_colors,
                competitor_price  = excluded.competitor_price,
                tdo_price         = excluded.tdo_price,
                sheet_name        = excluded.sheet_name,
                sheet_row_id      = excluded.sheet_row_id,
                last_synced_at    = excluded.last_synced_at,
                issue_fingerprint = excluded.issue_fingerprint,
                sheet_note        = excluded.sheet_note,
                sheet_action_at   = excluded.sheet_action_at,
                sheet_done        = excluded.sheet_done,
                -- A changed problem is a new problem: it reopens, and dates
                -- from now, so it surfaces under "New" instead of staying
                -- hidden behind a tick someone gave the previous version of it.
                -- notes are never touched here; they are the human's record.
                is_resolved   = CASE WHEN issue_fingerprint IS excluded.issue_fingerprint
                                     THEN is_resolved ELSE 0 END,
                first_seen_at = CASE WHEN issue_fingerprint IS excluded.issue_fingerprint
                                     THEN first_seen_at ELSE excluded.first_seen_at END
            """,
            (
                r["vendor"], r["style_number"], r["title"], r["image_url"],
                r["competitor_name"], r["source_url"], r["competitor_url"],
                r["status"], r["raw_status"], r["missing_colors"], r["all_colors"],
                r["vendor_price"], r["competitor_price"], r["tdo_price"],
                r["sheet_name"], r["sheet_row_id"], now, now, r["issue_fingerprint"],
                r["sheet_note"], r["sheet_action_at"], r["sheet_done"],
            ),
        )

    # Prune strictly inside the tabs that completed.
    removed = 0
    if completed:
        live = {(r["vendor"], r["style_number"], r["competitor_name"]) for r in parsed}
        placeholders = ",".join("?" * len(completed))
        stale = [
            row[0]
            for row in cur.execute(
                f"SELECT id, vendor, style_number, competitor_name "
                f"FROM verified_sources_missing_items WHERE sheet_name IN ({placeholders})",
                completed,
            ).fetchall()
            if (row[1], row[2], row[3]) not in live
        ]
        if stale:
            cur.executemany("DELETE FROM verified_sources_missing_items WHERE id = ?",
                            [(i,) for i in stale])
            removed = len(stale)

    if not tabs:
        outcome = "failed"
    elif skipped and completed:
        outcome = "partial"
    elif skipped:
        outcome = "failed"
    else:
        outcome = "complete"

    finished = datetime.now(timezone.utc)
    _record_run(conn, now, finished.isoformat(), outcome, len(tabs),
                completed, skipped, len(parsed), removed, None)
    conn.commit()

    return {
        "ok": outcome != "failed",
        "outcome": outcome,
        "tabs_discovered": len(tabs),
        "tabs_completed": completed,
        "tabs_read": len(completed),
        "rows_upserted": len(parsed),
        "rows_removed": removed,
        "rows_reopened": reopened,
        "competitor_inventories": len(competitor_styles),
        "skipped": skipped,
        "synced_at": now,
        "duration_seconds": round((finished - started).total_seconds(), 1),
    }


def _record_run(conn, started_at, finished_at, outcome, discovered,
                completed, skipped, upserted, removed, error) -> None:
    """Persist what this run managed to do, for the UI and the next prune."""
    conn.execute(
        """INSERT INTO verified_sources_sync_state
               (started_at, finished_at, outcome, tabs_discovered, tabs_completed,
                tabs_skipped, rows_upserted, rows_removed, error)
           VALUES (?,?,?,?,?,?,?,?,?)""",
        (started_at, finished_at, outcome, discovered, json.dumps(completed),
         json.dumps(skipped), upserted, removed, error),
    )


def refresh_registry(conn: sqlite3.Connection) -> int:
    """Mirror the verified-sources registry so page loads do not hit Sheets."""
    rows = vendor_sources()
    if not rows:
        return 0
    now = datetime.now(timezone.utc).isoformat()
    conn.executemany(
        """INSERT INTO verified_sources_registry (vendor, tdo_listings, source_1, source_2, synced_at)
           VALUES (?,?,?,?,?)
           ON CONFLICT(vendor) DO UPDATE SET
               tdo_listings = excluded.tdo_listings,
               source_1     = excluded.source_1,
               source_2     = excluded.source_2,
               synced_at    = excluded.synced_at""",
        [(r["vendor"], r["tdo_listings"], r["source_1"], r["source_2"], now) for r in rows],
    )
    conn.commit()
    return len(rows)
