"""Missed Calls — weekly Ooma call-review analysis.

Read-only. The sheet is a hand-produced weekly export, not a work queue, so
this route exposes no writes: the page it feeds is an analysis view.

The workbook is published for CSV export, so it is read over plain HTTP rather
than through the Sheets API — no credentials to hold, and it matches how
`preorder_dashboard.py` reads its sheet. The workbook id, tab and cache window
live in `config.py` alongside every other sheet in this project, so the
dashboard can be repointed at a new export with an env var.

Sheet layout (single tab, three stacked blocks separated by blank rows):

    Ooma Calls Review
    Source export | <file>        | Coverage | <range text>
    Metric        | Count         | Definition
    ... summary rows ...
    (blank)
    Daily activity
    Date | Inbound | Outbound | Missed | Returned missed
    ... one row per day ...
    (blank)
    Notes
    <free text>

Two properties this parser deliberately holds:

* **Blocks are found by their label, never by row number.** An extra blank line
  or a reordered block does not silently shift the data.
* **The daily table's columns are read from its own header row.** Add a column
  in the sheet and it appears in the dashboard on the next refresh, with no code
  change — which is the whole point of the sheet being the source of truth.
"""

from __future__ import annotations

import csv
import io
import re
import threading
import time
import urllib.request
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query

from auth import require_section
from config import settings

router = APIRouter(prefix="/api/missed-calls", tags=["missed-calls"])

SPREADSHEET_ID = settings.MISSED_CALLS_SHEET_ID
SHEET_GID = settings.MISSED_CALLS_SHEET_GID
SHEET_URL = (
    f"https://docs.google.com/spreadsheets/d/{SPREADSHEET_ID}/edit"
    f"?gid={SHEET_GID}#gid={SHEET_GID}"
)
EXPORT_URL = (
    f"https://docs.google.com/spreadsheets/d/{SPREADSHEET_ID}/export"
    f"?format=csv&gid={SHEET_GID}"
)

_CACHE_TTL_SECONDS = settings.MISSED_CALLS_CACHE_TTL
_cache: dict[str, Any] = {"at": 0.0, "payload": None}
# Guards the background revalidation so a burst of requests triggers one fetch,
# not one per request.
_refresh_lock = threading.Lock()
_refreshing = False


# ── parsing helpers ───────────────────────────────────────────

def _clean(value: str) -> str:
    return (value or "").replace(" ", " ").strip()


def _to_int(value: str) -> int | None:
    """Parse a count cell. Returns None rather than 0 for a blank, so a missing
    figure is never silently reported as a real zero."""
    text = _clean(value).replace(",", "")
    if not text:
        return None
    try:
        return int(float(text))
    except ValueError:
        return None


def _to_float(value: str) -> float | None:
    text = _clean(value).replace(",", "").rstrip("%")
    if not text:
        return None
    try:
        return float(text)
    except ValueError:
        return None


def _row_label(row: list[str]) -> str:
    return _clean(row[0]).lower() if row else ""


def _is_blank(row: list[str]) -> bool:
    return not any(_clean(cell) for cell in row)


def _find_row(rows: list[list[str]], label: str, start: int = 0) -> int:
    target = label.lower()
    for i in range(start, len(rows)):
        if _row_label(rows[i]) == target:
            return i
    return -1


def _slug(header: str) -> str:
    """`Returned missed` -> `returned_missed`. Stable enough to be a JSON key."""
    return re.sub(r"[^a-z0-9]+", "_", _clean(header).lower()).strip("_") or "column"


# Headers the rest of the app knows by a shorter name. Anything not listed keeps
# its own slug and still reaches the UI — that is how a new sheet column shows up
# without a code change.
_HEADER_ALIASES = {
    "date": "date",
    "day": "date",
    "inbound": "inbound",
    "inbound_calls": "inbound",
    "outbound": "outbound",
    "outbound_calls": "outbound",
    "missed": "missed",
    "missed_calls": "missed",
    "missed_inbound_calls": "missed",
    "returned": "returned",
    "returned_missed": "returned",
    "returned_missed_calls": "returned",
}


def _parse_coverage(text: str) -> dict[str, Any]:
    """Split 'Aug 16, 2026 to Aug 22, 2026 (314 records)' into its parts.

    Kept tolerant: if the wording changes, the raw string still reaches the UI
    and only the derived fields go missing.
    """
    out: dict[str, Any] = {"text": text, "start": None, "end": None, "records": None}
    records = re.search(r"\(([\d,]+)\s+records?\)", text, re.I)
    if records:
        out["records"] = _to_int(records.group(1))
    dates = re.findall(r"([A-Z][a-z]{2}\s+\d{1,2},\s*\d{4})", text)
    for key, raw in zip(("start", "end"), dates):
        try:
            out[key] = datetime.strptime(
                raw.replace(",", ", ").replace("  ", " "), "%b %d, %Y"
            ).date().isoformat()
        except ValueError:
            pass
    return out


def _parse_daily(rows: list[list[str]]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Read the daily table using its own header row.

    Returns (columns, rows). `columns` describes what the sheet actually holds,
    so the dashboard can render a table it was not compiled against.
    """
    idx = _find_row(rows, "daily activity")
    if idx < 0 or idx + 1 >= len(rows):
        return [], []

    header = rows[idx + 1]
    columns: list[dict[str, Any]] = []
    seen: set[str] = set()
    for position, raw in enumerate(header):
        label = _clean(raw)
        if not label:
            continue
        slug = _slug(label)
        key = _HEADER_ALIASES.get(slug, slug)
        if key in seen:            # a duplicated header would clobber the first
            key = f"{key}_{position}"
        seen.add(key)
        columns.append({"key": key, "label": label, "position": position})

    daily: list[dict[str, Any]] = []
    for row in rows[idx + 2:]:
        if _is_blank(row):
            break
        if not _clean(row[0]):
            break
        record: dict[str, Any] = {}
        for col in columns:
            cell = row[col["position"]] if col["position"] < len(row) else ""
            if col["key"] == "date":
                record["date"] = _clean(cell)
            else:
                number = _to_int(cell)
                # Keep the text when a cell is not a number, so a note typed into
                # the sheet is shown rather than silently dropped.
                record[col["key"]] = number if number is not None else _clean(cell)
        daily.append(record)

    # Mark which columns are numeric, judged from the data rather than the header,
    # so the UI knows what it can sum, chart and right-align.
    for col in columns:
        if col["key"] == "date":
            col["type"] = "date"
            continue
        values = [r.get(col["key"]) for r in daily]
        col["type"] = "number" if any(isinstance(v, int) for v in values) else "text"

    # ── derived columns ──
    # Computed here, once, so every consumer answers "how many were picked up"
    # the same way. Flagged `derived` so the UI can say where they came from.
    has_inbound = any(isinstance(r.get("inbound"), int) for r in daily)
    has_missed = any(isinstance(r.get("missed"), int) for r in daily)
    if has_inbound and has_missed:
        for r in daily:
            inbound = r.get("inbound") if isinstance(r.get("inbound"), int) else 0
            missed = r.get("missed") if isinstance(r.get("missed"), int) else 0
            r["answered"] = max(inbound - missed, 0)
            r["missed_rate"] = round(missed / inbound * 100, 1) if inbound else 0.0
        insert_at = next(
            (i for i, c in enumerate(columns) if c["key"] == "missed"), len(columns) - 1
        )
        columns.insert(insert_at, {
            "key": "answered", "label": "Answered", "type": "number",
            "position": -1, "derived": True,
        })
        columns.append({
            "key": "missed_rate", "label": "Missed %", "type": "percent",
            "position": -1, "derived": True,
        })

    for col in columns:
        col.pop("position", None)
        col.setdefault("derived", False)

    return columns, daily


def _parse(csv_text: str) -> dict[str, Any]:
    rows = [list(r) for r in csv.reader(io.StringIO(csv_text))]
    rows = [r + [""] * (5 - len(r)) if len(r) < 5 else r for r in rows]

    title = _clean(rows[0][0]) if rows else "Missed Calls"

    # ── header block ──
    source_export = ""
    coverage_text = ""
    idx = _find_row(rows, "source export")
    if idx >= 0:
        source_export = _clean(rows[idx][1])
        # "Coverage" sits in column C with its value in column D.
        for col in range(2, len(rows[idx]) - 1):
            if _clean(rows[idx][col]).lower() == "coverage":
                coverage_text = _clean(rows[idx][col + 1])
                break

    # ── summary block ──
    summary: list[dict[str, Any]] = []
    idx = _find_row(rows, "metric")
    if idx >= 0:
        for row in rows[idx + 1:]:
            if _is_blank(row):
                break
            label = _clean(row[0])
            if not label:
                break
            summary.append({
                "metric": label,
                "value": _clean(row[1]),
                "count": _to_int(row[1]),
                "definition": _clean(row[2]),
            })

    def _metric(name: str) -> dict[str, Any] | None:
        want = name.lower()
        return next((m for m in summary if m["metric"].lower() == want), None)

    def _count_of(name: str) -> int | None:
        m = _metric(name)
        return m["count"] if m else None

    columns, daily = _parse_daily(rows)

    # ── notes ──
    notes = ""
    idx = _find_row(rows, "notes")
    if idx >= 0 and idx + 1 < len(rows):
        notes = _clean(rows[idx + 1][0])

    inbound_total = _count_of("Inbound calls")
    missed_total = _count_of("Missed inbound calls")
    returned_total = _count_of("Returned missed calls")
    rate_metric = _metric("Missed-call return rate")
    time_metric = _metric("Average return time")

    def _num(row: dict[str, Any], key: str) -> int:
        value = row.get(key)
        return value if isinstance(value, int) else 0

    busiest = max(daily, key=lambda d: _num(d, "inbound"), default=None)
    worst = max(daily, key=lambda d: _num(d, "missed"), default=None)

    return {
        "title": title or "Missed Calls",
        "source_export": source_export,
        "coverage": _parse_coverage(coverage_text),
        "summary": summary,
        "totals": {
            "inbound": inbound_total,
            "outbound": _count_of("Outbound calls"),
            "missed": missed_total,
            "returned": returned_total,
            "answered": (inbound_total - missed_total)
            if inbound_total is not None and missed_total is not None else None,
            "answer_rate": round((inbound_total - missed_total) / inbound_total * 100, 1)
            if inbound_total else None,
            "missed_rate": round(missed_total / inbound_total * 100, 1)
            if inbound_total and missed_total is not None else None,
            "return_rate": _to_float(rate_metric["value"]) if rate_metric else None,
            "return_rate_text": rate_metric["value"] if rate_metric else "",
            "avg_return_time": time_metric["value"] if time_metric else "",
        },
        "columns": columns,
        "daily": daily,
        "highlights": {
            "busiest_day": busiest["date"] if busiest else None,
            "busiest_day_inbound": _num(busiest, "inbound") if busiest else None,
            "worst_day": worst["date"] if worst else None,
            "worst_day_missed": _num(worst, "missed") if worst else None,
        },
        "notes": notes,
        "sheet_url": SHEET_URL,
        "fetched_at": datetime.now(timezone.utc).isoformat(),
    }


# ── fetching ──────────────────────────────────────────────────

def _read_sheet() -> dict[str, Any]:
    request = urllib.request.Request(
        EXPORT_URL,
        headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"},
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        csv_text = response.read().decode("utf-8", errors="replace")
    return _parse(csv_text)


def _revalidate() -> None:
    """Re-read the sheet off the request path, so an expired cache costs the
    person looking at the dashboard nothing. A failure here is deliberately
    swallowed: the stale copy already went out, and the next request retries."""
    global _refreshing
    try:
        payload = _read_sheet()
        _cache["payload"] = payload
        _cache["at"] = time.time()
    except Exception:
        pass
    finally:
        with _refresh_lock:
            _refreshing = False


def _fetch(refresh: bool = False) -> dict[str, Any]:
    global _refreshing
    now = time.time()
    cached = _cache["payload"]
    age = now - _cache["at"]

    if cached and not refresh:
        if age < _CACHE_TTL_SECONDS:
            return {**cached, "cached": True, "age_seconds": int(age)}
        # Stale-while-revalidate: answer immediately from the copy we have and
        # refresh in the background. The dashboard stays fast even when the
        # cache window has just lapsed.
        with _refresh_lock:
            if not _refreshing:
                _refreshing = True
                threading.Thread(target=_revalidate, daemon=True).start()
        return {**cached, "cached": True, "age_seconds": int(age), "revalidating": True}

    try:
        payload = _read_sheet()
    except Exception as exc:
        # Serve the last good copy rather than an empty dashboard: a weekly
        # report is still useful when Google is briefly unreachable.
        if cached:
            return {**cached, "cached": True, "stale": True, "error": str(exc)}
        raise HTTPException(
            status_code=502, detail=f"Could not read the Missed Calls sheet: {exc}"
        )

    _cache["at"] = time.time()
    _cache["payload"] = payload
    return {**payload, "cached": False, "age_seconds": 0}


_REFRESH_INTERVAL_SECONDS = max(0.0, settings.MISSED_CALLS_REFRESH_HOURS) * 3600


def prime_cache() -> None:
    """Warm the cache at boot, then keep it current on a schedule.

    Two things happen on one daemon thread:

    * **One read straight away**, so the first person to open the dashboard is
      not the one who pays for the round trip to Google.
    * **A re-read every `MISSED_CALLS_REFRESH_HOURS`** thereafter, so the sheet
      is picked up without anyone having to visit the page.

    Worth being precise about what the schedule does and does not do. It is a
    *keep-warm* cadence, not the freshness guarantee — that is already handled by
    `_CACHE_TTL_SECONDS`: any request for a copy older than five minutes triggers
    a re-read, so a newly pasted export shows up within five minutes of somebody
    opening the tab regardless of this loop. What the loop adds is that the data
    is refreshed even during a quiet stretch when nobody opens it, so the sheet is
    never first read at the moment it is needed.

    A slower cadence than the cache TTL therefore cannot make the dashboard more
    stale; it only makes the warm-keeping less frequent.

    Everything is swallowed and the thread is a daemon: a warm-up or a refresh
    that could delay startup, or keep the process alive at shutdown, would be
    worse than a cold read.
    """
    def _loop() -> None:
        try:
            _fetch()
        except Exception:
            pass
        if _REFRESH_INTERVAL_SECONDS <= 0:
            return                      # scheduled refresh disabled by config
        while True:
            time.sleep(_REFRESH_INTERVAL_SECONDS)
            try:
                # refresh=True so the read happens even though the cached copy is
                # technically still being served; that is the point of the job.
                _fetch(refresh=True)
            except Exception:
                pass

    threading.Thread(target=_loop, daemon=True, name="missed-calls-refresh").start()


@router.get("")
@router.get("/")
def get_missed_calls(
    refresh: bool = Query(False, description="Bypass the cache and re-read the sheet"),
    user: dict = Depends(require_section("missed_calls")),
) -> dict[str, Any]:
    """Weekly call-review figures, parsed from the published sheet."""
    return _fetch(refresh=refresh)
