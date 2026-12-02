"""
Customer Service Dashboard service.

Powers the "Customer Service" daily/weekly metrics view on the TDO SOP page
(built from the CEO's walkthrough of the "Weekly Numbers" spreadsheet).

Each row is one of:
  - "data"      → an automatic number pulled from a real source (Freshdesk DB,
                  Redo returns DB, or a Google-Sheet tab). Shows a count per day
                  + a weekly total, and (for sheets with a person column) a
                  per-person breakdown for the week.
  - "checkbox"  → a manual tick per day (persisted in cs_dashboard_checkbox).
                  Weekly total = number of days ticked (a "score" out of 7).
  - "blank"     → intentionally left empty (Order Cancellations).

Why a database at all?  Not to copy the sheets — live sheet data is always read
live.  The DB only stores (1) the manual checkbox ticks (13/14 tasks have no
sheet) and (2) optional daily snapshots for history.  Every source is wrapped in
try/except so a missing credential or un-shared sheet can never break the page.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Optional
import re
import time as _time

from database import app_tables_exist, get_db, remember_app_tables

# ── Metric registry (26 line-items, order = senior team's SOP list) ───────────
# type:   "data" | "checkbox" | "blank"
# source: key into _SOURCES (DB) or _SHEET_CONFIG (Google Sheet)
# status: "live" | "pending" | "manual" | "blank"  (pending auto-flips to live
#         when its sheet actually returns data)
METRICS: list[dict] = [
    {"key": "freshdesk_emails",     "label": "FreshDesk Emails",              "type": "data",     "source": "freshdesk",         "status": "live",    "note": "Tickets Closed or Resolved that day (combined)."},
    {"key": "customer_sms",         "label": "Customer SMS / Texts",          "type": "checkbox", "source": None,                "status": "manual",  "note": "Manual tick — comes from UMA texting."},
    {"key": "retail_phone_calls",   "label": "Retail Phone Calls",            "type": "checkbox", "source": None,                "status": "manual",  "note": "Manual tick."},
    {"key": "retail_refunds",       "label": "Retail Refunds",                "type": "data",     "source": "sheet_refunds",     "status": "pending", "note": "Weekly Numbers → Refunds tab, by Date; per-person via CSR Rep."},
    {"key": "returns_exchanges",    "label": "Returns + Exchanges",           "type": "data",     "source": "returns_completions", "status": "pending", "note": "Completed Redo and Manual Returns work, by business day. Redo dates use source update estimates."},
    {"key": "out_of_stock",         "label": "Out of Stock Notifications",    "type": "data",     "source": "sheet_oos",         "status": "pending", "note": "Weekly Numbers → Out of Stock - 2026 tab, by date added."},
    {"key": "abandoned_checkout",   "label": "Abandoned Checkout Follow Ups", "type": "data",     "source": "sheet_abandoned",   "status": "pending", "note": "Weekly Numbers → Abandoned tab, by date + person."},
    {"key": "retail_voicemails",    "label": "Retail Voicemails / Return Calls", "type": "checkbox", "source": None,             "status": "manual",  "note": "Manual tick."},
    {"key": "lost_damaged_delayed", "label": "Lost, Damaged, Delayed Orders", "type": "checkbox", "source": None,                "status": "manual",  "note": "Manual tick."},
    {"key": "etsy_messages",        "label": "Etsy Messages",                 "type": "checkbox", "source": None,                "status": "manual",  "note": "Manual tick — no report available."},
    {"key": "happy_customers",      "label": "Happy Customers",               "type": "data",     "source": "sheet_happy",       "status": "pending", "note": "Happy Customers sheet, by created date."},
    {"key": "amazon_messages",      "label": "Amazon Messages",               "type": "checkbox", "source": None,                "status": "manual",  "note": "Manual tick."},
    {"key": "chargebacks",          "label": "Chargebacks",                   "type": "data",     "source": "sheet_chargebacks", "status": "pending", "note": "Weekly Numbers → Chargebacks tab, by date."},
    {"key": "complaints",           "label": "Complaints",                    "type": "data",     "source": "sheet_complaints",  "status": "pending", "note": "Unhappy-customers section by date."},
    {"key": "sales_upsells",        "label": "Sales + Upsells",               "type": "checkbox", "source": None,                "status": "manual",  "note": "Manual tick."},
    {"key": "shipping_validations", "label": "Shipping Address Validations",  "type": "checkbox", "source": None,                "status": "manual",  "note": "Manual tick."},
    {"key": "approve_returns",      "label": "Approve Returns",               "type": "data",     "source": "returns_approved",  "status": "live",    "note": "Redo returns approved that day."},
    {"key": "chatbot_escalations",  "label": "Chat-Bot Human Escalations",    "type": "checkbox", "source": None,                "status": "manual",  "note": "Manual tick."},
    {"key": "order_cancellations",  "label": "Order Cancellations",           "type": "blank",    "source": None,                "status": "blank",   "note": "Intentionally blank (per CEO)."},
    {"key": "fraud_orders",         "label": "Fraud Orders",                  "type": "checkbox", "source": None,                "status": "manual",  "note": "Manual tick (CEO: checkbox for now)."},
    {"key": "price_matching",       "label": "Price Matching Requests",       "type": "checkbox", "source": None,                "status": "manual",  "note": "Manual tick."},
    {"key": "delayed_orders",       "label": "Delayed Orders",                "type": "data",     "source": "sheet_delayed",     "status": "pending", "note": "Open Orders Delays sheet, by order date."},
    {"key": "redo_monitoring",      "label": "Redo Monitoring",               "type": "checkbox", "source": None,                "status": "manual",  "note": "Manual tick."},
    {"key": "return_exceptions",    "label": "Return Exceptions",             "type": "checkbox", "source": None,                "status": "manual",  "note": "Wrong item / missing items in returns (CEO: checkbox)."},
    {"key": "post_purchase",        "label": "Post Purchase Follow-Up",       "type": "data",     "source": "sheet_post_purchase","status": "pending", "note": "Weekly Numbers → Post-Purchase tab, by date + person."},
    {"key": "appointment_followup", "label": "Appointment Customer Follow-Up","type": "checkbox", "source": None,                "status": "manual",  "note": "Showroom walk-ins ticked by date (CEO: matter of honour)."},
]

METRIC_BY_KEY = {m["key"]: m for m in METRICS}
DEFAULT_DEPARTMENT = "Customer Service"


# ── Table bootstrap (module-local, non-destructive) ──────────────────────────
def ensure_tables() -> None:
    """Create this module's own tables if missing. Never touches existing tables.

    Once the tables exist, later page loads only remember that fact. They do
    not run CREATE TABLE, which would take the write lock for no change.
    """
    names = ("cs_dashboard_checkbox", "cs_dashboard_snapshot")
    if app_tables_exist(None, *names):
        return
    with get_db(write=True) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS cs_dashboard_checkbox (
                metric_key  TEXT NOT NULL,
                day         TEXT NOT NULL,
                checked     INTEGER NOT NULL DEFAULT 0,
                updated_by  TEXT,
                updated_at  TEXT DEFAULT (datetime('now')),
                PRIMARY KEY (metric_key, day)
            )
            """
        )
        conn.execute("CREATE INDEX IF NOT EXISTS idx_csdb_chk_day ON cs_dashboard_checkbox(day)")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS cs_dashboard_snapshot (
                metric_key  TEXT NOT NULL,
                day         TEXT NOT NULL,
                value       INTEGER NOT NULL DEFAULT 0,
                saved_at    TEXT DEFAULT (datetime('now')),
                PRIMARY KEY (metric_key, day)
            )
            """
        )
        conn.execute("CREATE INDEX IF NOT EXISTS idx_csdb_snap_day ON cs_dashboard_snapshot(day)")
    remember_app_tables(None, *names)


# ── Date helpers ──────────────────────────────────────────────────────────────
def monday_of(d: date) -> date:
    return d - timedelta(days=d.weekday())


def week_days(week_start: date) -> list[date]:
    return [week_start + timedelta(days=i) for i in range(7)]  # Mon-Sun


def _count_by_day(sql: str, start: str, end: str) -> dict[str, int]:
    """Run a `SELECT day, count` query -> {day: n}. Returns {} on any error."""
    try:
        with get_db() as conn:
            rows = conn.execute(sql, (start, end)).fetchall()
        out: dict[str, int] = {}
        for r in rows:
            if r[0]:
                out[str(r[0])[:10]] = int(r[1] or 0)
        return out
    except Exception as e:  # pragma: no cover - defensive
        print(f"[cs_dashboard] source query failed: {e}")
        return {}


# ── DB-backed data sources (each returns {YYYY-MM-DD: count}) ─────────────────
def _src_freshdesk(start: str, end: str) -> dict[str, int]:
    return _count_by_day(
        """
        SELECT date(COALESCE(closed_at, resolved_at, updated_at)) AS day, COUNT(*)
          FROM freshdesk_tickets
         WHERE status IN (4, 5)
           AND date(COALESCE(closed_at, resolved_at, updated_at)) BETWEEN ? AND ?
         GROUP BY day
        """,
        start, end,
    )


def _freshdesk_week_data(start: str, end: str) -> dict:
    """FreshDesk daily totals + a Closed/Resolved split per day, so each cell can
    show the combined number with a 'Closed 30 / Resolved 3' breakdown (mam's
    request), reusing the same chip UI as the per-person breakdown."""
    daily: dict[str, int] = {}
    daily_people: dict[str, dict[str, int]] = {}
    week = {"Closed": 0, "Resolved": 0}
    try:
        with get_db() as conn:
            rows = conn.execute(
                """
                SELECT date(COALESCE(closed_at, resolved_at, updated_at)) AS day,
                       SUM(CASE WHEN status = 5 THEN 1 ELSE 0 END) AS closed,
                       SUM(CASE WHEN status = 4 THEN 1 ELSE 0 END) AS resolved
                  FROM freshdesk_tickets
                 WHERE status IN (4, 5)
                   AND date(COALESCE(closed_at, resolved_at, updated_at)) BETWEEN ? AND ?
                 GROUP BY day
                """,
                (start, end),
            ).fetchall()
        for r in rows:
            day = str(r["day"])[:10]
            closed = int(r["closed"] or 0)
            resolved = int(r["resolved"] or 0)
            daily[day] = closed + resolved
            bd: dict[str, int] = {}
            if closed:
                bd["Closed"] = closed
            if resolved:
                bd["Resolved"] = resolved
            if bd:
                daily_people[day] = bd
            week["Closed"] += closed
            week["Resolved"] += resolved
    except Exception as e:  # pragma: no cover
        print(f"[cs_dashboard] freshdesk week data failed: {e}")
    return {"daily": daily, "people": {k: v for k, v in week.items() if v},
            "daily_people": daily_people, "ok": True}


def _src_returns(start: str, end: str) -> dict[str, int]:
    return _count_by_day(
        "SELECT date(return_date) AS day, COUNT(*) FROM redo_return_items "
        "WHERE date(return_date) BETWEEN ? AND ? GROUP BY day",
        start, end,
    )


def _src_returns_approved(start: str, end: str) -> dict[str, int]:
    return _count_by_day(
        "SELECT date(updated_at) AS day, COUNT(*) FROM redo_return_orders "
        "WHERE LOWER(COALESCE(status,'')) LIKE '%approve%' "
        "AND date(updated_at) BETWEEN ? AND ? GROUP BY day",
        start, end,
    )


def _src_pending(start: str, end: str) -> dict[str, int]:
    return {}


_SOURCES = {
    "freshdesk": _src_freshdesk,
    "returns": _src_returns,
    "returns_approved": _src_returns_approved,
}


# ── Google-Sheet backed sources ──────────────────────────────────────────────
# The "Weekly Numbers" master sheet holds most CS tabs (confirmed from the
# team's screenshot: Refunds, Out of Stock - 2026, Post-Purchase, Chargebacks,
# Abandoned). Two more sheets hold Happy/Complaints and Delayed Orders.
# All must be shared (Viewer) with:
#   tdo-ops@email-agent-491107.iam.gserviceaccount.com
WEEKLY_NUMBERS_ID = "1z4HRe1U58Vfyq6D42c_8tBgqXuqzEmw5J9pv7DNHK9Y"
HAPPY_ID = "13fMIMxl1E8ZyNEtZhaoNegF6-vSTQasdGB34ix3hgY0"
DELAYED_ID = "1_SGKdUj5RazjgNpKL98rANq44xn5A2pFKZSlQtrFYR8"

_PERSON_HEADERS = ["csr rep", "rep", "agent", "person", "owner", "name", "employee"]

# tab = exact tab title (preferred, from screenshot); gid = fallback if no title.
# db_fallback = a DB source used only if the sheet read yields nothing (so we
# never regress a row that used to show real numbers).
# Refunds intentionally stays sheet-only: unrelated DB counts are not this report.
_SHEET_CONFIG: dict[str, dict] = {
    "sheet_refunds":       {"spreadsheet_id": WEEKLY_NUMBERS_ID, "tab": "Refunds",
                            "date_headers": ["date"], "person_headers": _PERSON_HEADERS,
                            "gid": 1547128422, "processed_refunds": True},
    "sheet_returns":       {"spreadsheet_id": WEEKLY_NUMBERS_ID, "tab": "RETURNS 2026",
                            "date_headers": ["date requested", "date"], "db_fallback": _src_returns},
    "sheet_oos":           {"spreadsheet_id": WEEKLY_NUMBERS_ID, "tab": "Out of Stock - 2026",
                            "date_headers": ["date added", "date", "added"],
                            "gid": 1876871844, "oos_tracking": True},
    "sheet_post_purchase": {"spreadsheet_id": WEEKLY_NUMBERS_ID, "tab": "Post-Purchase",
                            "date_headers": ["date added", "date"], "person_headers": _PERSON_HEADERS},
    "sheet_chargebacks":   {"spreadsheet_id": WEEKLY_NUMBERS_ID, "tab": "Chargebacks",
                            "date_headers": ["chargeback date", "chargeback", "date"]},
    "sheet_abandoned":     {"spreadsheet_id": WEEKLY_NUMBERS_ID, "tab": "Abandoned",
                            "date_headers": ["date"], "person_headers": _PERSON_HEADERS},
    "sheet_happy":         {"spreadsheet_id": HAPPY_ID, "gid": 2038566371,
                            "date_headers": ["created", "date created", "created at", "created date", "date"]},
    "sheet_complaints":    {"spreadsheet_id": HAPPY_ID, "gid": 1882430975,
                            "date_headers": ["created", "date", "date created"]},
    "sheet_delayed":       {"spreadsheet_id": DELAYED_ID, "gid": 26768389,
                            "date_headers": ["order date", "ordered date", "create date", "created", "date"]},
}

# Every sheet tab may carry a person/rep column — detect it wherever present so
# each date can show "name: qty" (mam's requirement). Harmless if no such column.
for _cfg in _SHEET_CONFIG.values():
    _cfg.setdefault("person_headers", _PERSON_HEADERS)

_sheet_cache: dict = {}          # (spreadsheet_id, tab) -> (rows, expires_at)
_SHEET_TTL = 300                 # 5 min so reloads don't hammer the API


def _norm(x) -> str:
    return re.sub(r"[^a-z0-9]", "", str(x).lower())


def _find_col(headers: list, hints: list[str]) -> Optional[int]:
    norm = [_norm(h) for h in headers]
    for hint in hints:                       # exact (normalized) first
        h = _norm(hint)
        for i, nh in enumerate(norm):
            if nh == h:
                return i
    for hint in hints:                       # then loose contains
        h = _norm(hint)
        for i, nh in enumerate(norm):
            if h and h in nh:
                return i
    return None


def _parse_any_date(val) -> Optional[str]:
    """Best-effort parse of many date formats -> 'YYYY-MM-DD' (or None)."""
    if val is None:
        return None
    s = str(val).strip()
    if not s:
        return None
    s2 = s.split("T")[0].strip()
    for f in ("%Y-%m-%d", "%m/%d/%Y", "%m/%d/%y", "%b %d, %Y", "%B %d, %Y",
              "%a %b %d %Y", "%a %b %d, %Y", "%m-%d-%Y", "%d-%m-%Y",
              "%Y/%m/%d", "%d-%b-%Y", "%d %b %Y"):
        try:
            return datetime.strptime(s2, f).date().isoformat()
        except Exception:
            pass
    m = re.search(r"(\d{4})-(\d{1,2})-(\d{1,2})", s)
    if m:
        try:
            return date(int(m.group(1)), int(m.group(2)), int(m.group(3))).isoformat()
        except Exception:
            pass
    m = re.search(r"(\d{1,2})/(\d{1,2})/(\d{2,4})", s)
    if m:
        mm, dd, yy = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if yy < 100:
            yy += 2000
        try:
            return date(yy, mm, dd).isoformat()
        except Exception:
            pass
    return None


def _read_sheet_rows_cfg(cfg: dict) -> list:
    sid = cfg["spreadsheet_id"]
    tab = cfg.get("tab")
    if not tab and cfg.get("gid") is not None:
        from services.sheets import get_sheet_title_by_gid
        tab = get_sheet_title_by_gid(sid, cfg["gid"])
    if not tab:
        return []
    key = (sid, tab)
    now = _time.monotonic()
    cached = _sheet_cache.get(key)
    if cached and now < cached[1]:
        return cached[0]
    from services.sheets import read_sheet
    raw = read_sheet(sid, f"'{tab}'!A1:ZZ")
    _sheet_cache[key] = (raw, now + _SHEET_TTL)
    return raw


def _refund_week_data(raw: list, start: str, end: str) -> dict:
    """Count processed refund records by the Refunds tab's Date, never by amount."""
    for header_idx, headers in enumerate(raw[:6]):
        names = [_norm(value) for value in headers]
        order_name = "order" if "order" in names else "ordernumber"
        required = ("date", order_name, "refundstatus")
        if all(names.count(name) == 1 for name in required):
            date_col, order_col, status_col = (names.index(name) for name in required)
            person_col = names.index("csrrep") if "csrrep" in names else None
            break
    else:
        raise ValueError("The Refunds tab requires Date, Order # and Refund Status columns")

    daily: dict[str, int] = {}
    people: dict[str, int] = {}
    daily_people: dict[str, dict[str, int]] = {}
    for row in raw[header_idx + 1:]:
        if max(date_col, order_col, status_col) >= len(row):
            continue
        if str(row[status_col]).strip().casefold() != "refunded":
            continue
        order = re.sub(r"\s+", "", str(row[order_col])).lstrip("#")
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]*", order) or not any(c.isdigit() for c in order):
            continue
        day = _parse_any_date(row[date_col])
        if not day or not start <= day <= end:
            continue
        daily[day] = daily.get(day, 0) + 1
        person = str(row[person_col]).strip() if person_col is not None and person_col < len(row) else ""
        if person:
            people[person] = people.get(person, 0) + 1
            breakdown = daily_people.setdefault(day, {})
            breakdown[person] = breakdown.get(person, 0) + 1
    return {"daily": daily, "people": people, "daily_people": daily_people, "ok": True}


def _sheet_week_data(cfg: dict, start: str, end: str) -> dict:
    """Return {'daily': {day: count}, 'people': {name: count}} for a sheet tab.
    Falls back to a DB source if configured and the sheet yields nothing."""
    try:
        raw = _read_sheet_rows_cfg(cfg)
        if cfg.get("processed_refunds"):
            return _refund_week_data(raw, start, end)
        if cfg.get("oos_tracking"):
            from services.sop_oos_tracking import oos_week_data
            return oos_week_data(raw, start, end)
        daily: dict[str, int] = {}
        people: dict[str, int] = {}
        daily_people: dict[str, dict[str, int]] = {}
        if raw and len(raw) >= 2:
            header_idx = di = pi = None
            for hi in range(min(6, len(raw))):          # header may not be row 0
                cand = _find_col(raw[hi], cfg["date_headers"])
                if cand is not None:
                    header_idx, di = hi, cand
                    if cfg.get("person_headers"):
                        pi = _find_col(raw[hi], cfg["person_headers"])
                    break
            if di is not None:
                for row in raw[header_idx + 1:]:
                    if di < len(row):
                        d = _parse_any_date(row[di])
                        if d and start <= d <= end:
                            daily[d] = daily.get(d, 0) + 1
                            if pi is not None and pi < len(row):
                                name = str(row[pi]).strip()
                                if name:
                                    people[name] = people.get(name, 0) + 1
                                    dp = daily_people.setdefault(d, {})
                                    dp[name] = dp.get(name, 0) + 1
        if not daily and cfg.get("db_fallback"):
            daily = cfg["db_fallback"](start, end)
        return {"daily": daily, "people": people, "daily_people": daily_people, "ok": True}
    except Exception as e:  # pragma: no cover - defensive
        print(f"[cs_dashboard] sheet source failed ({cfg.get('spreadsheet_id')}/{cfg.get('tab') or cfg.get('gid')}): {e}")
        if cfg.get("db_fallback"):
            try:
                return {"daily": cfg["db_fallback"](start, end), "people": {}, "daily_people": {}, "ok": False}
            except Exception:
                pass
        return {"daily": {}, "people": {}, "daily_people": {}, "ok": False}


def _checkbox_map(start: str, end: str) -> dict[tuple[str, str], bool]:
    try:
        with get_db() as conn:
            rows = conn.execute(
                "SELECT metric_key, day, checked FROM cs_dashboard_checkbox WHERE day BETWEEN ? AND ?",
                (start, end),
            ).fetchall()
        return {(r[0], str(r[1])[:10]): bool(r[2]) for r in rows}
    except Exception as e:  # pragma: no cover
        print(f"[cs_dashboard] checkbox read failed: {e}")
        return {}


# ── Public API ───────────────────────────────────────────────────────────────
def _prewarm_sheets() -> None:
    """Read every configured tab up-front, grouped by spreadsheet, in ONE batchGet
    call per spreadsheet. This is fast (few API round-trips) and thread-safe — the
    Google client is NOT safe to call from multiple threads, so we never parallelise
    the reads; batchGet gives us the speed instead. Results fill the shared cache."""
    try:
        from services import sheets as _sheets
    except Exception:
        return
    by_sid: dict[str, list[str]] = {}
    for cfg in _SHEET_CONFIG.values():
        sid = cfg["spreadsheet_id"]
        tab = cfg.get("tab")
        if not tab and cfg.get("gid") is not None:
            try:
                tab = _sheets.get_sheet_title_by_gid(sid, cfg["gid"])
            except Exception:
                tab = None
        if tab:
            by_sid.setdefault(sid, [])
            if tab not in by_sid[sid]:
                by_sid[sid].append(tab)
    now = _time.monotonic()
    for sid, tabs in by_sid.items():
        if all((sid, t) in _sheet_cache and now < _sheet_cache[(sid, t)][1] for t in tabs):
            continue  # already warm
        try:
            svc = _sheets._get_service()
            ranges = [f"'{t}'!A1:ZZ" for t in tabs]
            resp = svc.spreadsheets().values().batchGet(spreadsheetId=sid, ranges=ranges).execute()
            for t, vr in zip(tabs, resp.get("valueRanges", [])):
                _sheet_cache[(sid, t)] = (vr.get("values", []), now + _SHEET_TTL)
        except Exception as e:  # pragma: no cover - defensive
            print(f"[cs_dashboard] prewarm batchGet failed for {sid}: {e}")


# ── Original Responsibility-Tracker metadata (Owner/Access/Videos/Frequency/Notes),
# merged into each metric so those columns stay populated in the CS view. ─────────
RESP_TRACKER_ID = "13KWMKyjnCAIbeZ72bWp2R8mJl5xcTdLrl9pm1mdv8Po"
RESP_TRACKER_TAB = "Tracker"
_tracker_cache: dict = {"data": None, "expires": 0.0}


def _tracker_meta() -> dict:
    """Read the Responsibility Tracker -> {norm(task): {owner,access,videos,frequency,notes}}.
    Cached 5 min. Never raises."""
    now = _time.monotonic()
    if _tracker_cache["data"] is not None and now < _tracker_cache["expires"]:
        return _tracker_cache["data"]
    out: dict = {}
    try:
        from services.sheets import read_sheet_cached
        raw = read_sheet_cached(RESP_TRACKER_ID, f"'{RESP_TRACKER_TAB}'!A1:ZZ")
        hi = None
        for i in range(min(8, len(raw))):
            if any("task" in _norm(c) for c in raw[i]):
                hi = i
                break
        if hi is not None:
            headers = raw[hi]

            def _col(kw: str) -> int:
                for i, h in enumerate(headers):
                    if kw in _norm(h):
                        return i
                return -1

            cT, cO, cA, cV, cF, cN = (_col("task"), _col("owner"), _col("access"),
                                      _col("videos"), _col("frequency"), _col("notes"))
            for row in raw[hi + 1:]:
                if cT < 0 or cT >= len(row):
                    continue
                key = _norm(row[cT])
                if not key:
                    continue

                def _v(ci: int) -> str:
                    return row[ci] if 0 <= ci < len(row) else ""

                out[key] = {"owner": _v(cO), "access": _v(cA), "videos": _v(cV),
                            "frequency": _v(cF), "notes": _v(cN)}
    except Exception as e:  # pragma: no cover - defensive
        print(f"[cs_dashboard] tracker meta failed: {e}")
    _tracker_cache["data"] = out
    _tracker_cache["expires"] = now + _SHEET_TTL
    return out


def get_week(week_start_iso: Optional[str] = None, department: Optional[str] = None) -> dict:
    """Build the full weekly grid (Mon→Sun + Total + per-person) for every metric."""
    ensure_tables()

    if week_start_iso:
        try:
            base = datetime.strptime(week_start_iso[:10], "%Y-%m-%d").date()
        except ValueError:
            base = date.today()
    else:
        base = date.today()
    ws = monday_of(base)
    days = week_days(ws)
    day_strs = [d.isoformat() for d in days]
    start, end = day_strs[0], day_strs[-1]

    # Warm all sheet tabs first (one batchGet per spreadsheet — fast + thread-safe),
    # then resolve each source sequentially from the warm cache.
    _prewarm_sheets()

    source_cache: dict[str, dict] = {}
    for m in METRICS:
        src = m["source"]
        if m["type"] != "data" or not src or src in source_cache:
            continue
        try:
            if src in _SHEET_CONFIG:
                source_cache[src] = _sheet_week_data(_SHEET_CONFIG[src], start, end)
            elif src == "freshdesk":
                source_cache[src] = _freshdesk_week_data(start, end)
            elif src == "returns_completions":
                from services.sop_returns_tracking import completion_week_data
                source_cache[src] = completion_week_data(start, end)
            else:
                fn = _SOURCES.get(src, _src_pending)
                source_cache[src] = {"daily": fn(start, end), "people": {}, "ok": True}
        except Exception as e:  # pragma: no cover - defensive
            print(f"[cs_dashboard] source '{src}' failed: {e}")
            source_cache[src] = {"daily": {}, "people": {}, "ok": False}

    checks = _checkbox_map(start, end)
    tmeta = _tracker_meta()

    metrics_out: list[dict] = []
    for m in METRICS:
        row_days = []
        people_out: list[dict] = []
        total: Optional[int] = 0
        if m["type"] == "data":
            res = source_cache.get(m["source"], {"daily": {}, "people": {}})
            smap = res.get("daily", {})
            dpeople = res.get("daily_people", {})
            unavailable = m["source"] in {"sheet_refunds", "sheet_oos", "returns_completions"} and not res.get("ok", False)
            for ds in day_strs:
                v = None if unavailable else int(smap.get(ds, 0))
                dp = dpeople.get(ds, {})
                cell_people = [
                    {"name": k, "count": val}
                    for k, val in sorted(dp.items(), key=lambda x: -x[1])
                ]
                row_days.append({"date": ds, "value": v, "checked": None, "people": cell_people})
                total = None if unavailable else total + v
            people_out = [
                {"name": k, "count": v}
                for k, v in sorted(res.get("people", {}).items(), key=lambda x: -x[1])
            ]
        elif m["type"] == "checkbox":
            total = 0
            for ds in day_strs:
                c = checks.get((m["key"], ds), False)
                row_days.append({"date": ds, "value": None, "checked": c, "people": []})
                if c:
                    total += 1
        else:  # blank
            total = None
            for ds in day_strs:
                row_days.append({"date": ds, "value": None, "checked": None, "people": []})

        row_status = m["status"]
        if row_status == "pending":
            if m["type"] == "data":
                res = source_cache.get(m["source"], {})
                if res.get("ok", False):
                    row_status = "live"
            elif isinstance(total, int) and total > 0:
                row_status = "live"

        info = tmeta.get(_norm(m["label"]), {})
        metrics_out.append({
            "key": m["key"],
            "label": m["label"],
            "type": m["type"],
            "status": row_status,
            "note": m["note"],
            "department": DEFAULT_DEPARTMENT,
            "owner": info.get("owner", ""),
            "access": info.get("access", ""),
            "videos": info.get("videos", ""),
            "frequency": info.get("frequency", ""),
            "notes": info.get("notes", ""),
            "days": row_days,
            "total": total,
            "people": people_out,
            **({"work_status": res.get("work_status", "Unavailable")} if m["key"] == "out_of_stock" else {}),
            **({"work_status": res.get("work_status", "Unavailable"),
                "compliance": res.get("compliance", {"status": "Unavailable", "level": "unavailable", "reason": "Completion data is unavailable."}),
                "completion_summary": res.get("completion_summary")} if m["key"] == "returns_exchanges" else {}),
        })

    return {
        "week_start": day_strs[0],
        "week_end": day_strs[-1],
        "days": [
            {"date": d.isoformat(), "weekday": d.strftime("%A"), "short": f"{d.strftime('%b')} {d.day}"}
            for d in days
        ],
        "department": department or DEFAULT_DEPARTMENT,
        "metrics": metrics_out,
    }


def set_checkbox(metric_key: str, day_iso: str, checked: bool, user_email: Optional[str] = None) -> dict:
    """Persist a single manual checkbox tick. Only checkbox-type metrics allowed."""
    ensure_tables()
    m = METRIC_BY_KEY.get(metric_key)
    if not m:
        raise ValueError(f"Unknown metric: {metric_key}")
    if m["type"] != "checkbox":
        raise ValueError(f"Metric '{metric_key}' is not a checkbox metric")
    try:
        day = datetime.strptime(day_iso[:10], "%Y-%m-%d").date().isoformat()
    except ValueError:
        raise ValueError("day must be YYYY-MM-DD")

    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO cs_dashboard_checkbox (metric_key, day, checked, updated_by, updated_at)
            VALUES (?, ?, ?, ?, datetime('now'))
            ON CONFLICT(metric_key, day)
            DO UPDATE SET checked=excluded.checked,
                          updated_by=excluded.updated_by,
                          updated_at=datetime('now')
            """,
            (metric_key, day, 1 if checked else 0, user_email or ""),
        )
    return {"ok": True, "metric_key": metric_key, "day": day, "checked": checked}


def list_departments() -> list[str]:
    """Departments for the filter pills. Customer Service is always first."""
    names: list[str] = [DEFAULT_DEPARTMENT]
    try:
        with get_db() as conn:
            rows = conn.execute("SELECT name FROM departments ORDER BY name").fetchall()
        for r in rows:
            n = (r[0] or "").strip()
            if n and n not in names:
                names.append(n)
    except Exception as e:  # pragma: no cover
        print(f"[cs_dashboard] departments read failed: {e}")
    return names


def diagnose(week_start_iso: Optional[str] = None) -> dict:
    """Self-check for sheet wiring: lists the real tab names in each sheet,
    whether each configured tab exists, whether the read succeeded, and which
    person names were detected. Use it to spot tab-name mismatches."""
    ensure_tables()
    if week_start_iso:
        try:
            base = datetime.strptime(week_start_iso[:10], "%Y-%m-%d").date()
        except ValueError:
            base = date.today()
    else:
        base = date.today()
    ws = monday_of(base)
    days = week_days(ws)
    start, end = days[0].isoformat(), days[-1].isoformat()

    actual_tabs: dict = {}
    for cfg in _SHEET_CONFIG.values():
        sid = cfg["spreadsheet_id"]
        if sid not in actual_tabs:
            try:
                from services import sheets as _sheets
                svc = _sheets._get_service()
                meta = svc.spreadsheets().get(spreadsheetId=sid).execute()
                actual_tabs[sid] = [
                    {"title": s["properties"]["title"], "gid": s["properties"]["sheetId"]}
                    for s in meta.get("sheets", [])
                ]
            except Exception as e:
                actual_tabs[sid] = f"ERROR: {e}"

    def _titles(tabs):
        return [t["title"] for t in tabs] if isinstance(tabs, list) else []

    sources = []
    for src, cfg in _SHEET_CONFIG.items():
        sid = cfg["spreadsheet_id"]
        titles = _titles(actual_tabs.get(sid))
        expected = cfg.get("tab")
        tab_exists = (expected in titles) if expected else None
        res = _sheet_week_data(cfg, start, end)
        sources.append({
            "metric_source": src,
            "spreadsheet_id": sid,
            "expected_tab": expected or f"gid:{cfg.get('gid')}",
            "tab_exists_in_sheet": tab_exists,
            "read_ok": res.get("ok"),
            "rows_this_week": sum(res.get("daily", {}).values()),
            "days_with_data": len(res.get("daily", {})),
            "people_detected": list(res.get("people", {}).keys())[:10],
        })
    return {"week_start": start, "week_end": end, "actual_tabs": actual_tabs, "sources": sources}


def freshdesk_day_tickets(day_iso: str) -> dict:
    """The Freshdesk tickets counted as Closed/Resolved on a given day, so the
    FreshDesk row number can be verified ticket-by-ticket (click-to-verify)."""
    try:
        day = datetime.strptime(day_iso[:10], "%Y-%m-%d").date().isoformat()
    except Exception:
        raise ValueError("day must be YYYY-MM-DD")
    out = []
    try:
        with get_db() as conn:
            rows = conn.execute(
                """
                SELECT id, subject, status_label, agent_name,
                       substr(created_at, 1, 10)  AS created,
                       substr(resolved_at, 1, 10) AS resolved,
                       substr(closed_at, 1, 10)   AS closed
                  FROM freshdesk_tickets
                 WHERE status IN (4, 5)
                   AND date(COALESCE(closed_at, resolved_at, updated_at)) = ?
                 ORDER BY COALESCE(closed_at, resolved_at, updated_at) DESC
                """,
                (day,),
            ).fetchall()
        for r in rows:
            out.append({
                "id": r["id"],
                "subject": r["subject"] or "",
                "status_label": r["status_label"] or "",
                "agent_name": r["agent_name"] or "",
                "created": r["created"],
                "resolved": r["resolved"],
                "closed": r["closed"],
            })
    except Exception as e:  # pragma: no cover
        print(f"[cs_dashboard] freshdesk_day_tickets failed: {e}")
    return {"day": day, "count": len(out), "tickets": out}

