"""Daily history for the pages that used to keep only their last live read.

Sales (Shopify) and Ads (Meta) were read live on every open and only the last
answer was cached (and the cache is pruned after 14 days). This module keeps one
row per day so comparisons, trends and a Shopify/Meta outage never empty the page:

    v2_sales_daily  one row per store per day (sold, returns, discounts, orders, visits)
    v2_ads_daily    one row per campaign per day (spend, revenue, purchases, clicks...)
    v2_sync_runs    one row per sync attempt: source, who, when, result, rows, error

Rules
- Rows are upserted by their natural key, so re-running a day (manual sync, the
  2-hour job, an overlap) never duplicates anything.
- A source never runs twice at once: ``run_sync`` takes a per-source lock (in
  this process) and refuses to start while the DB shows a recent "running" row
  (so a second worker or process is also kept out). A crashed run frees itself
  after ``STALE_MINUTES``.
- Nothing here writes to Shopify, Meta or any store. Read-only against the sources.
- Every function that touches a source returns a result dict and never raises.
"""

from __future__ import annotations

import json
import threading
import time
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable

from database import get_db

STALE_MINUTES = 30  # a "running" row older than this is treated as a crashed run
SALES_STORES = ("TDO", "WDO", "KOS", "IA")

_ready = False
_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def ensure_schema() -> None:
    global _ready
    if _ready:
        return
    with get_db(write=True) as db:
        db.execute(
            """CREATE TABLE IF NOT EXISTS v2_sync_runs (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                source      TEXT NOT NULL,
                started_at  TEXT NOT NULL,
                finished_at TEXT,
                status      TEXT NOT NULL,          -- running | ok | error
                trigger     TEXT NOT NULL,          -- manual | schedule
                started_by  TEXT,
                rows        INTEGER NOT NULL DEFAULT 0,
                detail      TEXT,
                error       TEXT
            )""")
        db.execute("CREATE INDEX IF NOT EXISTS idx_v2_sync_runs_src ON v2_sync_runs(source, id DESC)")
        db.execute(
            """CREATE TABLE IF NOT EXISTS v2_sales_daily (
                store       TEXT NOT NULL,
                day         TEXT NOT NULL,
                gross_sales REAL, returns REAL, net_sales REAL, discounts REAL,
                orders      INTEGER, sessions INTEGER,
                synced_at   TEXT NOT NULL,
                PRIMARY KEY (store, day)
            )""")
        db.execute(
            """CREATE TABLE IF NOT EXISTS v2_ads_daily (
                campaign_id TEXT NOT NULL,
                day         TEXT NOT NULL,
                name        TEXT,
                status      TEXT,
                spend       REAL, revenue REAL, purchases INTEGER,
                impressions INTEGER, clicks INTEGER, add_to_cart INTEGER,
                synced_at   TEXT NOT NULL,
                PRIMARY KEY (campaign_id, day)
            )""")
        db.execute("CREATE INDEX IF NOT EXISTS idx_v2_ads_daily_day ON v2_ads_daily(day)")
        db.execute("CREATE TABLE IF NOT EXISTS v2_sales_snapshots (range_key TEXT PRIMARY KEY, data TEXT NOT NULL, read_at TEXT NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS v2_sales_backfill (store TEXT PRIMARY KEY, done_from TEXT NOT NULL, at TEXT NOT NULL)")
    _ready = True


# ── Run log + lock ───────────────────────────────────────────────────────


def _lock_for(source: str) -> threading.Lock:
    with _locks_guard:
        return _locks.setdefault(source, threading.Lock())


def _db_running(source: str) -> bool:
    cutoff = (datetime.now(timezone.utc) - timedelta(minutes=STALE_MINUTES)).strftime("%Y-%m-%dT%H:%M:%SZ")
    with get_db() as db:
        r = db.execute("SELECT 1 FROM v2_sync_runs WHERE source=? AND status='running' AND started_at>? LIMIT 1", (source, cutoff)).fetchone()
    return r is not None


def run_sync(source: str, fn: Callable[[], dict[str, Any]], trigger: str = "schedule", by: str = "") -> dict[str, Any]:
    """Run one sync with the lock and the run log. Never raises; returns the run's result."""
    ensure_schema()
    lock = _lock_for(source)
    if not lock.acquire(blocking=False):
        return {"source": source, "status": "skipped", "reason": "already running"}
    run_id = None
    try:
        if _db_running(source):
            return {"source": source, "status": "skipped", "reason": "already running"}
        with get_db(write=True) as db:
            cur = db.execute("INSERT INTO v2_sync_runs(source, started_at, status, trigger, started_by) VALUES(?,?,?,?,?)",
                             (source, _now(), "running", trigger, by or None))
            run_id = cur.lastrowid
        try:
            out = fn() or {}
            err = out.get("error")
            status, rows = ("error" if err else "ok"), int(out.get("rows") or 0)
            detail = json.dumps({k: v for k, v in out.items() if k not in ("error", "rows")}, default=str)[:2000]
        except Exception as e:  # a failing source must never break the caller
            out, err, status, rows, detail = {}, str(e)[:500], "error", 0, None
        with get_db(write=True) as db:
            db.execute("UPDATE v2_sync_runs SET finished_at=?, status=?, rows=?, detail=?, error=? WHERE id=?",
                       (_now(), status, rows, detail, err, run_id))
        return {"source": source, "status": status, "rows": rows, "error": err}
    finally:
        lock.release()


def last_runs(source: str | None = None, limit: int = 10) -> list[dict[str, Any]]:
    ensure_schema()
    with get_db() as db:
        if source:
            rs = db.execute("SELECT * FROM v2_sync_runs WHERE source=? ORDER BY id DESC LIMIT ?", (source, limit)).fetchall()
        else:
            rs = db.execute("SELECT * FROM v2_sync_runs ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
    return [dict(r) for r in rs]


def last_ok(source: str) -> str | None:
    ensure_schema()
    with get_db() as db:
        r = db.execute("SELECT finished_at FROM v2_sync_runs WHERE source=? AND status='ok' ORDER BY id DESC LIMIT 1", (source,)).fetchone()
    return r[0] if r else None


# ── Sales ────────────────────────────────────────────────────────────────


def _num(v: Any) -> float | None:
    try:
        return None if v is None or v == "" else float(v)
    except (TypeError, ValueError):
        return None


def _ql(q: str) -> str:
    return "shopifyqlQuery(query: %s) { tableData { rows } parseErrors }" % json.dumps(q)


def _sales_read(store: str, start: str, end: str) -> dict[str, dict[str, Any]]:
    """{day: {...}} for one store, straight from ShopifyQL. Raises when the store can't answer."""
    from services.live_api_mcp_tools import call_tool

    q = ("query { "
         "s: " + _ql(f"FROM sales SHOW gross_sales, returns, net_sales, discounts, orders GROUP BY day SINCE {start} UNTIL {end} ORDER BY day ASC") + " "
         "v: " + _ql(f"FROM sessions SHOW sessions GROUP BY day SINCE {start} UNTIL {end} ORDER BY day ASC") + " }")
    data = None
    for attempt in range(4):
        try:
            data = call_tool("shopify_live_query", {"store": store, "query": q})["data"]
            break
        except Exception as e:
            if "rate limit" not in str(e).lower() or attempt == 3:
                raise
            time.sleep(3 * (attempt + 1))
    out: dict[str, dict[str, Any]] = {}
    for r in ((data.get("s") or {}).get("tableData") or {}).get("rows") or []:
        d = str(r.get("day") or "")[:10]
        if d:
            out[d] = {"gross_sales": _num(r.get("gross_sales")), "returns": _num(r.get("returns")), "net_sales": _num(r.get("net_sales")),
                      "discounts": _num(r.get("discounts")), "orders": int(_num(r.get("orders")) or 0), "sessions": None}
    for r in ((data.get("v") or {}).get("tableData") or {}).get("rows") or []:
        d = str(r.get("day") or "")[:10]
        if not d:
            continue
        if d not in out:  # visits on a day with no sales still count
            out[d] = {"gross_sales": 0.0, "returns": 0.0, "net_sales": 0.0, "discounts": 0.0, "orders": 0, "sessions": None}
        out[d]["sessions"] = int(_num(r.get("sessions")) or 0)
    return out


def sync_sales(days: int = 3, end: str | None = None) -> dict[str, Any]:
    """Re-read the last ``days`` days (default 3: Shopify revises recent days) for every store and upsert them."""
    ensure_schema()
    e = date.fromisoformat(end) if end else date.today()
    s = e - timedelta(days=max(1, days) - 1)
    rows, failed = 0, []
    for st in SALES_STORES:
        try:
            got = _sales_read(st, s.isoformat(), e.isoformat())
        except Exception as ex:
            failed.append({"store": st, "why": str(ex)[:160]})
            continue
        with get_db(write=True) as db:
            for day, v in got.items():
                db.execute(
                    """INSERT INTO v2_sales_daily(store, day, gross_sales, returns, net_sales, discounts, orders, sessions, synced_at)
                       VALUES(?,?,?,?,?,?,?,?,?)
                       ON CONFLICT(store, day) DO UPDATE SET gross_sales=excluded.gross_sales, returns=excluded.returns,
                         net_sales=excluded.net_sales, discounts=excluded.discounts, orders=excluded.orders,
                         sessions=excluded.sessions, synced_at=excluded.synced_at""",
                    (st, day, v["gross_sales"], v["returns"], v["net_sales"], v["discounts"], v["orders"], v["sessions"], _now()))
                rows += 1
    out: dict[str, Any] = {"rows": rows, "from": s.isoformat(), "to": e.isoformat(), "failed_stores": failed}
    if failed and len(failed) == len(SALES_STORES):
        out["error"] = "No store answered: " + "; ".join(f"{f['store']}: {f['why']}" for f in failed)[:300]
    return out


def sales_range(store: str, start: str, end: str) -> dict[str, Any]:
    """Totals for one store over stored days, and how many days exist (so callers can tell if it's complete)."""
    ensure_schema()
    with get_db() as db:
        r = db.execute("SELECT COUNT(*), SUM(gross_sales), SUM(returns), SUM(net_sales), SUM(discounts), SUM(orders), SUM(sessions) "
                       "FROM v2_sales_daily WHERE store=? AND day BETWEEN ? AND ?", (store, start, end)).fetchone()
    return {"days": r[0], "gross_sales": r[1], "returns": r[2], "net_sales": r[3], "discounts": r[4], "orders": r[5], "sessions": r[6]}


BACKFILL_DAYS = 500  # a year + 135 days: "vs last year" works for any chosen range up to about four months
_CHUNK = 120         # Shopify rejects long ShopifyQL ranges as too costly, so older days are read in pieces


def backfill_sales() -> dict[str, Any]:
    """Fill in older days once per store (and extend it as time passes). A store with no sales or no report
    access is marked done too, so it isn't asked again every run."""
    ensure_schema()
    target = date.today() - timedelta(days=BACKFILL_DAYS)
    rows, failed = 0, []
    for st in SALES_STORES:
        with get_db() as db:
            r = db.execute("SELECT done_from FROM v2_sales_backfill WHERE store=?", (st,)).fetchone()
        have_from = date.fromisoformat(r[0]) if r else date.today() - timedelta(days=3)
        end = have_from - timedelta(days=1)
        while end >= target:
            start = max(target, end - timedelta(days=_CHUNK - 1))
            try:
                got = _sales_read(st, start.isoformat(), end.isoformat())
            except Exception as ex:
                failed.append({"store": st, "why": str(ex)[:160]})
                break  # try this store again next run
            with get_db(write=True) as db:
                for day, v in got.items():
                    db.execute(
                        """INSERT OR IGNORE INTO v2_sales_daily(store, day, gross_sales, returns, net_sales, discounts, orders, sessions, synced_at)
                           VALUES(?,?,?,?,?,?,?,?,?)""",
                        (st, day, v["gross_sales"], v["returns"], v["net_sales"], v["discounts"], v["orders"], v["sessions"], _now()))
                    rows += 1
                db.execute("INSERT INTO v2_sales_backfill(store, done_from, at) VALUES(?,?,?) ON CONFLICT(store) DO UPDATE SET done_from=excluded.done_from, at=excluded.at",
                           (st, start.isoformat(), _now()))
            end = start - timedelta(days=1)
    return {"rows": rows, "failed": failed}


def _sales_totals(store: str, rng: tuple[str, str]) -> tuple[list[float], int, int]:
    """([gross, returns, net, discounts, orders, aov], sessions, days stored) for one store and range."""
    r = sales_range(store, rng[0], rng[1])
    gross, orders = r["gross_sales"] or 0.0, r["orders"] or 0
    return [gross, r["returns"] or 0.0, r["net_sales"] or 0.0, r["discounts"] or 0.0, orders, (gross / orders if orders else None)], r["sessions"] or 0, r["days"]


def sales_from_days(rg: dict[str, tuple[str, str]]) -> dict[str, Any] | None:
    """The Sales page's data rebuilt from stored days: totals for the dates, the period before and last year,
    visits and the 26 weeks. No sources/products/checkout lines (those need a live read). None when the stored
    days don't cover the chosen dates."""
    ensure_schema()
    ce = date.fromisoformat(rg["cur"][1])
    last = last_ok("sales-history")
    if not last or date.fromisoformat(last[:10]) < ce:
        return None  # the daily sync hasn't run since the last day asked for, so recent days may be missing
    stores: dict[str, Any] = {}
    for st in SALES_STORES:
        # Days with no sales have no row, so completeness comes from the backfill marker, not from counting rows.
        with get_db() as db:
            m = db.execute("SELECT done_from FROM v2_sales_backfill WHERE store=?", (st,)).fetchone()
        if not m or m[0] > rg["prev"][0]:
            continue  # this store's history doesn't reach back far enough for the comparison
        cur, cur_v, _days = _sales_totals(st, rg["cur"])
        prev, prev_v, _ = _sales_totals(st, rg["prev"])
        ly, _, _ = _sales_totals(st, rg["ly"])
        with get_db() as db:
            wk = db.execute(
                "SELECT date(day, '-' || ((CAST(strftime('%w', day) AS INTEGER) + 6) % 7) || ' days') w, SUM(gross_sales), SUM(returns), SUM(orders) "
                "FROM v2_sales_daily WHERE store=? AND day BETWEEN ? AND ? GROUP BY w ORDER BY w", (st, rg["wk"][0], rg["wk"][1])).fetchall()
        stores[st] = {"cur": [cur], "prev": [prev], "ly": [ly], "fn_c": [[cur_v, None, None, None]], "fn_p": [[prev_v, None, None, None]],
                      "wk": [[w[0], w[1] or 0, w[2] or 0, w[3] or 0] for w in wk]}
    if not stores:
        return None
    return {"stores": stores, "not_connected": [], "read_at": (last_ok("sales-history") or "")[:10], "live": False, "from_days": True}


def save_sales_snapshot(key: str, data: dict[str, Any]) -> None:
    """Keep a full Sales read (every line, not just totals) for these dates. Newest 40 are kept."""
    try:
        ensure_schema()
        with get_db(write=True) as db:
            db.execute("INSERT INTO v2_sales_snapshots(range_key, data, read_at) VALUES(?,?,?) ON CONFLICT(range_key) DO UPDATE SET data=excluded.data, read_at=excluded.read_at",
                       (key, json.dumps(data, default=str), _now()))
            db.execute("DELETE FROM v2_sales_snapshots WHERE range_key NOT IN (SELECT range_key FROM v2_sales_snapshots ORDER BY read_at DESC LIMIT 40)")
    except Exception:
        pass


def load_sales_snapshot(key: str) -> tuple[dict[str, Any], str] | None:
    """(the saved read, when it was read as an ISO UTC time) or None."""
    try:
        ensure_schema()
        with get_db() as db:
            r = db.execute("SELECT data, read_at FROM v2_sales_snapshots WHERE range_key=?", (key,)).fetchone()
        return (json.loads(r[0]), r[1]) if r else None
    except Exception:
        return None


# ── Ads ──────────────────────────────────────────────────────────────────


def sync_ads(days: int = 2, end: str | None = None) -> dict[str, Any]:
    """Read each of the last ``days`` days from Meta (one day at a time) and upsert one row per campaign per day."""
    ensure_schema()
    from services.ads.meta_ads_service import get_campaign_issues

    e = date.fromisoformat(end) if end else date.today()
    rows, failed = 0, []
    for i in range(max(1, days)):
        day = (e - timedelta(days=i)).isoformat()
        try:
            data = get_campaign_issues(day, day)
        except Exception as ex:
            failed.append({"day": day, "why": str(ex)[:160]})
            continue
        with get_db(write=True) as db:
            for c in data.get("campaigns") or []:
                cid = str(c.get("id") or c.get("name") or "")
                if not cid or not (c.get("spend") or c.get("impressions") or c.get("clicks")):
                    continue  # nothing ran that day
                db.execute(
                    """INSERT INTO v2_ads_daily(campaign_id, day, name, status, spend, revenue, purchases, impressions, clicks, add_to_cart, synced_at)
                       VALUES(?,?,?,?,?,?,?,?,?,?,?)
                       ON CONFLICT(campaign_id, day) DO UPDATE SET name=excluded.name, status=excluded.status, spend=excluded.spend,
                         revenue=excluded.revenue, purchases=excluded.purchases, impressions=excluded.impressions,
                         clicks=excluded.clicks, add_to_cart=excluded.add_to_cart, synced_at=excluded.synced_at""",
                    (cid, day, c.get("name"), str(c.get("status") or ""), _num(c.get("spend")), _num(c.get("revenue")),
                     int(_num(c.get("purchases")) or 0), int(_num(c.get("impressions")) or 0), int(_num(c.get("clicks")) or 0),
                     int(_num(c.get("add_to_cart")) or 0), _now()))
                rows += 1
    out: dict[str, Any] = {"rows": rows, "failed_days": failed}
    if failed and len(failed) >= max(1, days):
        out["error"] = "Meta did not answer: " + failed[0]["why"]
    return out


def ads_from_history(start: str, end: str) -> dict[str, Any] | None:
    """Campaigns rebuilt from stored days, in the shape the Ads page reads. None when nothing is stored for the range.
    Only totals and rates: Meta's issue flags and per-ad detail need a live read."""
    ensure_schema()
    with get_db() as db:
        rs = db.execute(
            "SELECT campaign_id, MAX(name) n, MAX(status) st, SUM(spend) sp, SUM(revenue) rv, SUM(purchases) pu, SUM(impressions) im, "
            "SUM(clicks) cl, SUM(add_to_cart) ac, COUNT(*) d FROM v2_ads_daily WHERE day BETWEEN ? AND ? GROUP BY campaign_id", (start, end)).fetchall()
    if not rs:
        return None
    camps = []
    for r in rs:
        sp, rv, pu, im, cl = (r["sp"] or 0), (r["rv"] or 0), (r["pu"] or 0), (r["im"] or 0), (r["cl"] or 0)
        camps.append({
            "id": r["campaign_id"], "name": r["n"], "status": r["st"], "spend": round(sp, 2), "revenue": round(rv, 2),
            "roas": round(rv / sp, 2) if sp else None, "purchases": pu, "cpa": round(sp / pu, 2) if pu else None,
            "ctr": round(cl / im * 100, 2) if im else None, "cpc": round(sp / cl, 2) if cl else None, "frequency": None,
            "impressions": im, "clicks": cl, "add_to_cart": r["ac"] or 0, "issues": [], "positives": [], "ads": [],
        })
    return {"campaigns": camps, "from_history": True}


# ── Board documents (SEO and Customer Service boards used to be read from JSON files) ──


def board_doc(key: str, filename: str, default: Any) -> Any:
    """The board's data from the database. The first time, the JSON file next to the sources is imported
    (once); after that the database copy is the truth and the file is never read again. Falls back to the
    file, then to ``default``, if the database can't be used. Never raises."""
    from pathlib import Path

    path = Path(__file__).resolve().parent / "data" / filename
    try:
        ensure_schema()
        with get_db(write=True) as db:
            db.execute("""CREATE TABLE IF NOT EXISTS v2_board_docs (
                key TEXT PRIMARY KEY, data TEXT NOT NULL, source_file TEXT, imported_at TEXT NOT NULL, updated_at TEXT NOT NULL)""")
        with get_db() as db:
            r = db.execute("SELECT data FROM v2_board_docs WHERE key=?", (key,)).fetchone()
        if r:
            return json.loads(r[0])
        data = json.loads(path.read_text())
        with get_db(write=True) as db:
            db.execute("INSERT OR IGNORE INTO v2_board_docs(key, data, source_file, imported_at, updated_at) VALUES(?,?,?,?,?)",
                       (key, json.dumps(data), filename, _now(), _now()))
        return data
    except Exception:
        try:
            return json.loads(path.read_text())
        except (OSError, ValueError):
            return default


# ── Scheduling ───────────────────────────────────────────────────────────

def sync_sales_all() -> dict[str, Any]:
    """Daily rows (recent days re-read, older days filled once) and the Sales page's full read for the default dates."""
    out = sync_sales(days=3)
    bf = backfill_sales()
    out["rows"] = int(out.get("rows") or 0) + int(bf.get("rows") or 0)
    out["backfill_failed"] = bf.get("failed")
    try:
        from v2.sources import sales

        snap = sales.refresh()
        out["snapshot"] = "saved" if snap else "not saved (fewer than 3 stores answered)"
    except Exception as e:
        out["snapshot"] = f"failed: {str(e)[:120]}"
    return out


SOURCES: dict[str, Callable[[], dict[str, Any]]] = {
    "sales-history": sync_sales_all,
    "ads-history": lambda: sync_ads(days=2),
}


def sync_klaviyo_recent() -> dict[str, Any]:
    """The existing incremental, upserting Klaviyo sync, run on the short schedule too."""
    from database import background_sync_context
    from services.klaviyo.klaviyo_sync import sync_klaviyo

    def last_log() -> tuple[int, str] | None:
        try:
            with get_db() as db:
                r = db.execute("SELECT rowid, status FROM klaviyo_sync_log ORDER BY rowid DESC LIMIT 1").fetchone()
            return (r[0], r[1]) if r else None
        except Exception:
            return None

    before = last_log()
    with background_sync_context():
        counts = sync_klaviyo(lookback_days=7)
    rows = int(sum(v for k, v in (counts or {}).items() if isinstance(v, (int, float)) and "deleted" not in k))
    after = last_log()
    out: dict[str, Any] = {"rows": rows, "counts": counts}
    # sync_klaviyo logs its own errors and returns normally, so read its own log to tell if it really worked.
    if after is None or (before is not None and after[0] == before[0]):
        out["error"] = "Klaviyo did not answer (no sync was recorded). Check the network and the Klaviyo key."
    elif after[1] != "ok":
        out["error"] = f"Klaviyo sync finished with status '{after[1]}'. See klaviyo_sync_log and the server log."
    return out


SOURCES["klaviyo"] = sync_klaviyo_recent


def run_all(trigger: str = "schedule") -> list[dict[str, Any]]:
    return [run_sync(name, fn, trigger) for name, fn in SOURCES.items()]


def register_scheduler(scheduler: Any, hours: int = 2) -> None:
    """Add the every-``hours`` job (plus one shortly after start) to the app's APScheduler."""
    from datetime import datetime as _dt

    scheduler.add_job(run_all, "interval", hours=hours, id="v2_history_sync", replace_existing=True,
                      max_instances=1, coalesce=True, misfire_grace_time=3600)
    scheduler.add_job(run_all, "date", run_date=_dt.now() + timedelta(seconds=150), id="v2_history_sync_startup",
                      replace_existing=True, max_instances=1, misfire_grace_time=3600)
