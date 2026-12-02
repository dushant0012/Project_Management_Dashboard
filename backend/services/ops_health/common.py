"""What the three bot-health dashboards share.

Inventory Health, Customer Service Health and Product Listings Health each read
one Grok tracker sheet that a bot keeps up to date. The rules are the owner's
(Desktop/tdo-work/claude code/Dashboard_Fixes): the same check names, the
thresholds on each sheet's Settings tab and the same four board columns. Each
dashboard module turns the rows into the model the page draws; this module
reads the sheet and holds the helpers they all use.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass
from datetime import datetime, time, timedelta, timezone
from types import SimpleNamespace
from zoneinfo import ZoneInfo

from services import sheets

PT = ZoneInfo("America/Los_Angeles")  # every "(PT)" column, and the sheets' own time zone
SERIAL_DAY_ZERO = datetime(1899, 12, 30)  # day 0 of a Google Sheets date serial
EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)  # sort key for a missing date (JS sorted those as 0)
NEVER = 999  # the sheets' "never logged" count
TYPED_DATE = re.compile(r"^\s*(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?")


@dataclass(frozen=True)
class TabSpec:
    sheet: str
    key: str  # a row counts only when this field is filled
    columns: dict[str, str]  # header text in row 1 -> field name
    dates: tuple[str, ...] = ()
    numbers: tuple[str, ...] = ()
    blank_number: float | None = None  # what an empty number cell becomes


@dataclass(frozen=True)
class TextDate:
    tab: str
    column: str
    row: int
    value: str


# ---------- cells ----------

def js_round(value: float) -> int:
    """Math.round: halves go up (Python's round() goes to even)."""
    return math.floor(value + 0.5)


def number_text(value: float) -> str:
    return str(int(value)) if float(value).is_integer() else str(value)


def count_text(value) -> str:
    """1234 -> '1,234'; a blank cell -> '—'."""
    if value is None or value == "":
        return "—"
    return f"{int(value):,}" if float(value).is_integer() else f"{value:,}"


def safe_url(value: str) -> str | None:
    """Only web links leave the server; anything else in a link cell is dropped."""
    value = to_text(value)
    return value if re.match(r"^https?://", value, re.I) else None


def to_number(value, blank=None, bad=0):
    if value is None or (isinstance(value, str) and not value.strip()):
        return blank
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, (int, float)):
        return value if math.isfinite(value) else bad
    try:
        parsed = float(str(value).replace(",", "").replace("$", "").strip())
    except ValueError:
        return bad
    return parsed if math.isfinite(parsed) else bad


def to_text(value) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


def to_datetime(value) -> tuple[datetime | None, bool]:
    """A cell as (UTC datetime or None, typed_as_text).

    With unformatted reads a real date arrives as a serial number in the sheet's
    time zone. Anything else in a date column is text a bot typed; it is still
    read when it starts YYYY-MM-DD, but it is counted, because the sheet's own
    formulas cannot see it.
    """
    if value is None or value == "":
        return None, False
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        try:
            local = SERIAL_DAY_ZERO + timedelta(days=float(value))
        except (OverflowError, ValueError):
            return None, True
        return local.replace(tzinfo=PT).astimezone(timezone.utc), False
    match = TYPED_DATE.match(str(value))
    if not match:
        return None, True
    year, month, day, hour, minute = (int(part or 0) for part in match.groups())
    try:
        return datetime(year, month, day, hour, minute, tzinfo=PT).astimezone(timezone.utc), True
    except ValueError:
        return None, True


# ---------- reading ----------

def normalize(rows: list[list], spec: TabSpec) -> tuple[list[SimpleNamespace], list[TextDate]]:
    """Rows of one tab, found by header text (column order does not matter)."""
    if not rows:
        return [], []
    header = [str(cell).strip() for cell in rows[0]]
    position: dict[str, int] = {}
    for index, name in enumerate(header):
        position.setdefault(name, index)
    header_of = {field: name for name, field in spec.columns.items()}
    out: list[SimpleNamespace] = []
    text_dates: list[TextDate] = []
    for row_number, raw in enumerate(rows[1:], start=2):
        item: dict = {}
        for name, field in spec.columns.items():
            index = position.get(name)
            item[field] = raw[index] if index is not None and index < len(raw) else ""
        for field in spec.dates:
            value = item[field]
            when, typed = to_datetime(value)
            if typed:
                text_dates.append(TextDate(spec.sheet, header_of[field], row_number, to_text(value)))
            item[field] = when
        for field in spec.numbers:
            item[field] = to_number(item[field], spec.blank_number)
        for field, value in item.items():
            if field not in spec.dates and field not in spec.numbers:
                item[field] = to_text(value)
        if item[spec.key] in ("", None):
            continue
        out.append(SimpleNamespace(row=row_number, **item))
    return out, text_dates


def _quoted(tab: str) -> str:
    return "'" + tab.replace("'", "''") + "'"


def read_settings(rows: list[list], order: list[str], defaults: dict) -> SimpleNamespace:
    """Settings column B, read by position; blank or non-numbers keep the default."""
    values = dict(defaults)
    for index, key in enumerate(order):
        cell = rows[index][0] if index < len(rows) and rows[index] else None
        parsed = to_number(cell, blank=None, bad=None)
        if parsed is not None:
            values[key] = parsed
    return SimpleNamespace(**values)


def read_tracker(sheet_id: str, tabs: dict[str, TabSpec], settings_range: str,
                 order: list[str], defaults: dict, now: datetime | None = None) -> SimpleNamespace:
    """Every tab a dashboard needs, in one batch read of the sheet."""
    ranges = {key: _quoted(spec.sheet) for key, spec in tabs.items()}
    settings_key = f"{_quoted('Settings')}!{settings_range}"
    values = sheets.read_sheet_ranges(sheet_id, [*ranges.values(), settings_key], value_render_option="UNFORMATTED_VALUE")
    raw = {key: values.get(range_name, []) for key, range_name in ranges.items()}
    return tracker_data(raw, tabs, values.get(settings_key, []), order, defaults, now)


def tracker_data(raw: dict[str, list[list]], tabs: dict[str, TabSpec], settings_rows: list[list],
                 order: list[str], defaults: dict, now: datetime | None = None) -> SimpleNamespace:
    data = SimpleNamespace(now=now or datetime.now(timezone.utc), text_dates=[])
    for key, spec in tabs.items():
        rows, text_dates = normalize(raw.get(key, []), spec)
        setattr(data, key, rows)
        data.text_dates.extend(text_dates)
    data.settings = read_settings(settings_rows, order, defaults)
    return data


# ---------- time ----------

def hours_since(when: datetime | None, now: datetime) -> float:
    return (now - when).total_seconds() / 3600 if when else math.inf


def ago(when: datetime | None, now: datetime, never: str = "never") -> str:
    if not when:
        return never
    hours = (now - when).total_seconds() / 3600
    if hours < 0:
        ahead = -hours
        return f"in {js_round(ahead * 60)}m" if ahead < 1 else f"in {js_round(ahead)}h" if ahead < 48 else f"in {js_round(ahead / 24)}d"
    if hours < 1:
        return f"{max(0, js_round(hours * 60))}m ago"
    return f"{js_round(hours)}h ago" if hours < 48 else f"{js_round(hours / 24)}d ago"


def short_ago(when: datetime | None, now: datetime, never: str = "never") -> str:
    return ago(when, now, never).replace(" ago", "")


def pt_time(when: datetime | None) -> str:
    """'Nov 16, 4:39 PM' in Pacific time, like the sheet shows it."""
    if not when:
        return "—"
    local = when.astimezone(PT)
    if (local.hour, local.minute, local.second) == (0, 0, 0):  # a date-only cell: no made-up "12:00 AM"
        return f"{local:%b} {local.day}"
    return f"{local:%b} {local.day}, {local.hour % 12 or 12}:{local:%M} {'AM' if local.hour < 12 else 'PM'}"


def when_text(when: datetime | None, now: datetime) -> str:
    return f"{pt_time(when)} PT ({ago(when, now)})" if when else "—"


def pt_date(when: datetime | None) -> str:
    if not when:
        return "—"
    local = when.astimezone(PT)
    return f"{local:%b} {local.day}, {local.year}"


def pt_midnight(now: datetime) -> datetime:
    return datetime.combine(now.astimezone(PT).date(), time(0), tzinfo=PT)


def latest(values) -> datetime | None:
    return max((value for value in values if value), default=None)


def age_level(hours: float, limit: float) -> str:
    return "RED" if hours > limit else "YELLOW" if hours > limit / 2 else "OK"


# ---------- model pieces ----------

def field(label: str, value, note: str | None = None, url: str | None = None) -> dict:
    return {"label": label, "value": to_text(value) if value not in (None, "") else "—", "note": note or None,
            "url": safe_url(url) if url else None}


def tag(text, tone: str = "neutral") -> dict | None:
    text = to_text(text)
    return {"text": text, "tone": tone} if text else None


def detail(title: str, subtitle: str = "", *, status: str | None = None, fields: list[dict] = (),
           more: int = 0, note: str | None = None, table: dict | None = None, link: dict | None = None) -> dict:
    return {"title": title, "subtitle": subtitle, "status": status, "fields": list(fields), "more": more,
            "note": note, "table": table, "link": link}


def table(title: str, columns: list[str], rows: list[list]) -> dict:
    return {"title": title, "columns": columns, "rows": [[to_text(cell) or "—" for cell in row] for row in rows]}


def subtask_key(kind: str, value) -> str:
    """An item's name for its subtasks: what the sheet itself calls it (Case ID, Return ID, style …), never
    its row number or board column, so its subtasks follow it through re-sorted sheets and column moves."""
    return f"{kind}:{' '.join(str(value).split()).lower()}"


def card(card_id: str, level: str, title: str, age: str, what: str = "", *, key: tuple[str, object], tag_text: str = "",
         tags=(), detail_: dict) -> dict:
    """key = (kind of item, the sheet's own ID for it); see subtask_key."""
    return {"id": card_id, "key": subtask_key(*key), "level": level, "title": title, "tag": tag_text or None, "age": age,
            "what": what, "tags": [item for item in tags if item], "detail": detail_}


def column(key: str, title: str, hint: str, ok: str, tone: str, cards: list[dict]) -> dict:
    return {"key": key, "title": title, "hint": hint, "ok": ok, "tone": tone, "cards": cards}


def link(label: str, url) -> dict | None:
    url = safe_url(url)
    return {"label": label, "url": url} if url else None


def active_ignores(data: SimpleNamespace) -> list[SimpleNamespace]:
    return [row for row in getattr(data, "ignore", []) if row.active == "Y" and (not row.expires or row.expires >= data.now)]


def check(data: SimpleNamespace, check_id: str, name: str, level: str, count: float, flag_at: float, op: str,
          todo: str, *, rows: list[dict] = (), unit: str = "", kind: str = "", label: str | None = None) -> dict:
    """One health check. An Ignore List row (Type 'Health check', Value = the name) snoozes it."""
    hit = count > flag_at if op == ">" else count >= flag_at
    snoozed = any(row.type == "Health check" and row.value == name for row in active_ignores(data))
    status = "SNOOZED" if snoozed else level if hit else "OK"
    shown = js_round(count * 10) / 10
    rows = list(rows)
    fallback = [field("Status", "Nothing logged yet" if shown >= NEVER
                      else f"{number_text(shown)}{unit} (flags at {number_text(flag_at)}{unit})")]
    return {
        "id": check_id, "name": name, "level": level, "status": status,
        "count": shown, "flag_at": flag_at, "unit": unit, "kind": kind, "todo": todo,
        "label": label or ("never" if shown >= NEVER else f"{number_text(shown)}{unit}"),
        "detail": detail(name, todo, status=status, fields=rows[:25] or fallback, more=max(0, len(rows) - 25)),
    }


def text_date_check(data: SimpleNamespace) -> dict:
    found = data.text_dates
    return check(data, "textdates", "Dates saved as text (bot formatting mistake)", "YELLOW", len(found), 1, ">=",
                 "Bot must write dates as YYYY-MM-DD HH:MM with USER_ENTERED.", kind="system",
                 rows=[field(f"{item.tab} · row {item.row}", f"{item.column}: “{item.value}”") for item in found])


def system_age(item: dict) -> str:
    return item["label"] if item["count"] >= NEVER or item["unit"] else f"{item['label']} found"


def system_cards(checks: list[dict], wanted=lambda check_: check_["kind"] == "system", age_of=system_age) -> list[dict]:
    """'Fix the system' cards: every flagged check that is not about one vendor, case or request."""
    return [card(f"check:{item['id']}", item["status"], item["name"], age_of(item), item["todo"], key=("check", item["id"]), detail_=item["detail"])
            for item in checks if wanted(item) and item["status"] not in ("OK", "SNOOZED")]


def build_model(kind: str, title: str, data: SimpleNamespace, checks: list[dict], *, ok_title: str, ok_text: str,
                nums: list[tuple], bots: list[tuple], columns: list[dict], footer_summary: str,
                footer: list[dict]) -> dict:
    reds = [item for item in checks if item["status"] == "RED"]
    yellows = [item for item in checks if item["status"] == "YELLOW"]
    if reds:
        overall, headline = "RED", "Something needs fixing"
        summary = f"{len(reds)} urgent, {len(yellows)} to keep an eye on. Click one to see what's behind it."
    elif yellows:
        overall, headline = "YELLOW", "Keep an eye on it"
        summary = f"{len(yellows)} thing{'s' if len(yellows) > 1 else ''} to watch, nothing urgent."
    else:
        overall, headline, summary = "OK", ok_title, ok_text
    return {
        "kind": kind, "title": title, "fetched_at": data.now.isoformat(), "overall": overall,
        "headline": headline, "summary": summary, "checks": checks,
        "nums": [{"value": to_text(value), "label": label} for value, label in nums],
        "bots": [{"ok": bool(ok), "text": text} for ok, text in bots],
        "columns": columns, "footer_summary": footer_summary, "footer": footer, "warning": None,
    }
