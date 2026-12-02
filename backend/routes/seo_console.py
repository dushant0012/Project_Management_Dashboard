"""
SEO Console — Google Search Console mirror.

Overview, Performance (search / Discover / News), Pages, Sitemaps, URL inspection,
Experience (Core Web Vitals via CrUX, HTTPS), Enhancements and Shopping.

Self-contained: no imports from routes/seo or services/seo, and its own SQLite
file (seo_console.db), so the legacy SEO code can be deleted without touching it.

Credentials
  backend/seo_console_token.json   OAuth user token (Search Console, read-only)
  backend/seo_console_api_key.txt  Google API key with the Chrome UX Report API
                                   enabled (or env SEO_CONSOLE_API_KEY) — Core Web Vitals only

Search Console has no API for the Pages / Enhancements / HTTPS reports, so they
are rebuilt from URL Inspection: a background sweep inspects up to the daily
quota (2,000 URLs per property) — search-visible pages first, then sitemap URLs,
then the oldest results — and the reports aggregate the stored results.
"""
from __future__ import annotations

import csv
import io
import json
import re
import os
import sqlite3
import threading
import time
import urllib.request
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from google.auth.exceptions import RefreshError
from google.auth.transport.requests import Request as AuthRequest
from google.oauth2.credentials import Credentials
from googleapiclient.discovery import build
from googleapiclient.errors import HttpError

from auth import require_section

router = APIRouter(prefix="/api/seo-console", tags=["seo-console"])

BACKEND = Path(__file__).parents[1]
TOKEN_PATH = BACKEND / "seo_console_token.json"
API_KEY_PATH = BACKEND / "seo_console_api_key.txt"
DB_PATH = BACKEND / "seo_console.db"
SCOPES = ["https://www.googleapis.com/auth/webmasters.readonly"]
DEFAULT_SITE = "sc-domain:thedressoutlet.com"
CACHE_TTL = 3600
TOP_ROWS = 10000  # query/page rows per report (GSC API max per request is 25,000)
CACHE_MAX = 400  # in-process entries; oldest dropped first
DAILY_INSPECTIONS = 1950  # Google allows 2,000/day per property; headroom for manual inspections
SWEEP_WORKERS = 10        # inspections take ~1-5 s each; stays under Google's 600/min limit
SearchType = Literal["web", "image", "video", "news", "discover", "googleNews"]
Range = Literal["24h", "7d", "28d", "3m", "6m", "12m", "16m"]
BRAND_REGEX = "dress outlet|thedressoutlet|tdo"

_creds: Credentials | None = None
_creds_lock = threading.Lock()
_local_cache: dict[str, tuple[float, Any]] = {}  # key -> (stored_at, value); hot copy of `snapshots`
_pool = ThreadPoolExecutor(max_workers=8, thread_name_prefix="seo-console")


# ── Auth / plumbing ─────────────────────────────────────────────────────────

def _credentials() -> Credentials:
    global _creds
    with _creds_lock:
        if _creds is None:
            if not TOKEN_PATH.exists():
                raise HTTPException(503, "Search Console is not connected (token file missing).")
            _creds = Credentials.from_authorized_user_info(json.loads(TOKEN_PATH.read_text("utf-8")), SCOPES)
        if not _creds.valid:
            try:
                _creds.refresh(AuthRequest())
            except RefreshError as exc:
                _creds = None
                raise HTTPException(503, f"Search Console login expired — reconnect required. ({exc})") from exc
            TOKEN_PATH.write_text(_creds.to_json(), "utf-8")
        return _creds


def _service():
    # googleapiclient services are not thread-safe; build one per call (static discovery, no network).
    return build("searchconsole", "v1", credentials=_credentials(), cache_discovery=False)


def _google_call(fn):
    try:
        return fn()
    except HttpError as exc:
        raise HTTPException(exc.resp.status if exc.resp.status < 500 else 502, exc.reason) from exc


@contextmanager
def _db():
    """Short-lived connection: commits on success, always closes (sqlite3's own `with` never closes)."""
    conn = sqlite3.connect(DB_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    try:
        with conn:
            yield conn
    finally:
        conn.close()


# ── Snapshot cache: stale-while-revalidate, persisted in SQLite ─────────────
# Every Google response is stored. Requests are always answered from the store
# (memory → SQLite); a stale entry is returned immediately and refreshed in the
# background, so the UI never waits on Google or shows an empty state after the
# first sync. Only a key that has never been fetched blocks.

_refreshing: set[str] = set()
_refresh_lock = threading.Lock()
_refresher = ThreadPoolExecutor(max_workers=3, thread_name_prefix="seo-console-refresh")


def _store_snapshot(key: str, value: Any) -> Any:
    if isinstance(value, dict):
        value = {**value, "synced_at": datetime.now(UTC).isoformat(timespec="seconds")}
    with _db() as conn:
        conn.execute("INSERT OR REPLACE INTO snapshots VALUES (?,?,?)", (key, json.dumps(value), time.time()))
    _remember(key, value)
    return value


def _remember(key: str, value: Any) -> None:
    if len(_local_cache) >= CACHE_MAX:  # filter combinations make keys unbounded — drop the oldest quarter
        for old in sorted(_local_cache, key=lambda k: _local_cache[k][0])[: CACHE_MAX // 4]:
            _local_cache.pop(old, None)
    _local_cache[key] = (time.time(), value)


def _refresh(key: str, fn) -> None:
    with _refresh_lock:
        if key in _refreshing:
            return
        _refreshing.add(key)

    def run():
        try:
            _store_snapshot(key, fn())
        except Exception:
            pass  # keep serving the last good snapshot; next access retries
        finally:
            with _refresh_lock:
                _refreshing.discard(key)
    _refresher.submit(run)


def _cached(key: str, fn, ttl: int = CACHE_TTL):
    hit = _local_cache.get(key)
    if hit is None:
        with _db() as conn:
            row = conn.execute("SELECT payload, stored_at FROM snapshots WHERE key=?", (key,)).fetchone()
        if row is None:
            return _store_snapshot(key, fn())  # first ever fetch — the only blocking path
        hit = (row["stored_at"], json.loads(row["payload"]))
        _local_cache[key] = hit
    if time.time() - hit[0] > ttl:
        _refresh(key, fn)
    return hit[1]


with _db() as _c:
    _c.execute("PRAGMA journal_mode=WAL")
    _c.execute("CREATE TABLE IF NOT EXISTS snapshots (key TEXT PRIMARY KEY, payload TEXT NOT NULL, stored_at REAL NOT NULL)")
    _c.execute("""
        CREATE TABLE IF NOT EXISTS daily_stats (
            site TEXT NOT NULL, day TEXT NOT NULL, metric TEXT NOT NULL, value INTEGER NOT NULL,
            PRIMARY KEY (site, day, metric)
        )""")
    _c.execute("""
        CREATE TABLE IF NOT EXISTS inspections (
            site TEXT NOT NULL, url TEXT NOT NULL,
            verdict TEXT, coverage TEXT, indexing_state TEXT, robots TEXT, fetch_state TEXT,
            crawled_as TEXT, last_crawl TEXT, google_canonical TEXT, user_canonical TEXT,
            rich_json TEXT, checked_at TEXT NOT NULL,
            PRIMARY KEY (site, url)
        )""")
    _c.execute("CREATE INDEX IF NOT EXISTS inspections_checked ON inspections (site, checked_at)")


# ── Search analytics ────────────────────────────────────────────────────────

FILTER_DIMS = {"query", "page", "country", "device", "searchAppearance"}
FILTER_OPS = {"contains", "notContains", "equals", "notEquals", "includingRegex", "excludingRegex"}


def _parse_filters(raw: str | None) -> list[dict]:
    """`[{"dimension":"query","operator":"contains","expression":"dress"}, ...]` → GSC filter list (AND-ed)."""
    if not raw:
        return []
    try:
        items = json.loads(raw)
    except ValueError as exc:
        raise HTTPException(400, "filters must be JSON") from exc
    if not isinstance(items, list) or len(items) > 10:
        raise HTTPException(400, "filters must be a list of at most 10 items")
    out = []
    for f in items:
        dim, op, expr = f.get("dimension"), f.get("operator"), str(f.get("expression", "")).strip()
        if dim not in FILTER_DIMS or op not in FILTER_OPS or not expr or len(expr) > 4096:
            raise HTTPException(400, f"invalid filter: {f}")
        out.append({"dimension": dim, "operator": op, "expression": expr})
    return out


def _query(site: str, start: str, end: str, dims: list[str], search_type: str, limit: int,
           filters: list[dict] | None = None, data_state: str = "final") -> list[dict]:
    # "final" = the numbers Search Console shows by default (fresh, partial days excluded);
    # "all" / "hourly_all" add the fresh, still-changing data the 24-hour view needs.
    body = {
        "startDate": start, "endDate": end, "dimensions": dims,
        "type": search_type, "rowLimit": limit, "dataState": data_state,
    }
    if filters:
        body["dimensionFilterGroups"] = [{"groupType": "and", "filters": filters}]
    rows = _service().searchanalytics().query(siteUrl=site, body=body).execute().get("rows", [])
    return [
        {
            **dict(zip(dims, r.get("keys", []))),
            "clicks": int(r["clicks"]),
            "impressions": int(r["impressions"]),
            "ctr": r["ctr"],
            "position": round(r.get("position", 0), 1),  # Discover/News report no position
        }
        for r in rows
    ]


_ZERO = {"clicks": 0, "impressions": 0, "ctr": 0, "position": 0}


def _sum(rows: list[dict]) -> dict:
    """Aggregate metric rows the way Search Console does (CTR from sums, impression-weighted position)."""
    clicks = sum(r["clicks"] for r in rows)
    impressions = sum(r["impressions"] for r in rows)
    weighted = sum(r["position"] * r["impressions"] for r in rows)
    return {"clicks": clicks, "impressions": impressions, "ctr": clicks / impressions if impressions else 0,
            "position": round(weighted / impressions, 1) if impressions else 0}


def _last_day(site: str) -> date:
    """Latest day with final data — Search Console's reports end here, not 'yesterday'."""
    def load():
        end = date.today()
        rows = _query(site, (end - timedelta(days=10)).isoformat(), end.isoformat(), ["date"], "web", 20)
        return max((r["date"] for r in rows), default=(end - timedelta(days=3)).isoformat())
    return date.fromisoformat(_cached(f"seo-console:last-day:{site}", load, ttl=1800))


def _months_back(d: date, months: int) -> date:
    y, m = divmod(d.year * 12 + d.month - 1 - months, 12)
    m += 1
    for day in (d.day, 30, 29, 28):
        try:
            return date(y, m, day)
        except ValueError:
            continue
    raise AssertionError("unreachable")


def _custom_range(start: date | None, end: date | None) -> str | None:
    if start is None and end is None:
        return None
    if start is None or end is None or start > end or end > date.today():
        raise HTTPException(422, "Provide a valid start and end date, ending no later than today.")
    if (end - start).days > 486:
        raise HTTPException(422, "Search Console date ranges cannot exceed 16 months.")
    return f"{start.isoformat()}:{end.isoformat()}"


def _report_range(rng: Range = Query("3m", alias="range"), start: date | None = Query(None), end: date | None = Query(None)) -> str:
    return _custom_range(start, end) or rng


def _window(site: str, rng: str) -> tuple[str, str]:
    """Console presets: 7/28 days, or calendar months ending on the last final day."""
    if ":" in rng:
        start, end = rng.split(":", 1)
        return start, end
    if rng == "24h":  # fresh data: today and yesterday, refined to the last 24 hours in performance()
        today = date.today()
        return (today - timedelta(days=2)).isoformat(), today.isoformat()
    end = _last_day(site)
    n = int(rng[:-1])
    start = end - timedelta(days=n - 1) if rng.endswith("d") else _months_back(end, n) + timedelta(days=1)
    return start.isoformat(), end.isoformat()


def _previous(start: str, end: str) -> tuple[str, str]:
    s, e = date.fromisoformat(start), date.fromisoformat(end)
    span = (e - s).days + 1
    return (s - timedelta(days=span)).isoformat(), (s - timedelta(days=1)).isoformat()


# ── Properties / Performance / Overview ─────────────────────────────────────

@router.get("/sites")
def sites(user: dict = Depends(require_section("seo"))):
    def load():
        entries = _google_call(lambda: _service().sites().list().execute()).get("siteEntry", [])
        return sorted(
            (e for e in entries if e.get("permissionLevel") != "siteUnverifiedUser"),
            key=lambda e: (e["siteUrl"] != DEFAULT_SITE, e["siteUrl"]),
        )
    return {"default": DEFAULT_SITE, "sites": _cached("seo-console:sites", load)}


def _perf_full(site: str, search_type: str, rng: str, filters: str | None) -> dict:
    """Full report snapshot (totals, series and every breakdown table) — cached; never sent to the browser whole."""
    flt = _parse_filters(filters)
    start, end = _window(site, rng)
    prev_start, prev_end = _previous(start, end)

    def load_hourly():
        tables = ["query", "page", "country", "device"] if search_type not in ("discover", "googleNews") else ["page", "country"]
        hourly = _pool.submit(_query, site, start, end, ["hour"], search_type, 500, flt, "hourly_all")
        futs = {t: _pool.submit(_query, site, start, end, [t], search_type, 5000 if t in ("query", "page") else 300, flt, "all")
                for t in tables}
        hours = sorted(_google_call(hourly.result), key=lambda r: r["hour"])
        cur, prev = hours[-24:], hours[-48:-24]
        return {
            "site": site, "type": search_type, "range": rng, "hourly": True,
            "start": cur[0]["hour"][:10] if cur else start, "end": end,
            "previous_start": prev[0]["hour"][:10] if prev else start, "previous_end": prev[-1]["hour"][:10] if prev else start,
            "totals": _sum(cur), "previous_totals": _sum(prev),
            "daily": [{**r, "date": r.pop("hour")} for r in cur],
            "tables": {t: _google_call(f.result) for t, f in futs.items()},
        }

    def load():
        if rng == "24h":
            return load_hourly()
        # Discover / Google News reject the query dimension; Discover also rejects device.
        tables = {
            "discover": ["page", "country"],
            "googleNews": ["page", "country", "device"],
        }.get(search_type, ["query", "page", "country", "device", "searchAppearance"])
        # Long ranges are slow on Google's side per row; 5k rows still cover ~90% of clicks.
        top = TOP_ROWS if rng not in ("12m", "16m") else 5000
        limits = {"country": 300, "device": 10, "searchAppearance": 100}
        jobs = {
            # Undimensioned queries return the console's exact totals (incl. anonymised queries).
            "totals": (start, end, [], 1),
            "previous_totals": (prev_start, prev_end, [], 1),
            "daily": (start, end, ["date"], 5000),
            **{t: (start, end, [t], limits.get(t, top)) for t in tables},
        }
        futures = {k: _pool.submit(_query, site, s, e, d, search_type, n, flt) for k, (s, e, d, n) in jobs.items()}
        out = {k: _google_call(f.result) for k, f in futures.items()}
        totals, previous, daily = out.pop("totals"), out.pop("previous_totals"), out.pop("daily")
        comparable = date.fromisoformat(prev_start) >= date.today() - timedelta(days=486)
        out["date"] = sorted(daily, key=lambda r: r["date"], reverse=True)  # console "Days" tab
        return {
            "site": site, "type": search_type, "range": rng, "start": start, "end": end,
            "totals": totals[0] if totals else _ZERO,
            # GSC keeps 16 months: a previous period that starts before that has no data — don't fake a comparison.
            "previous_totals": (previous[0] if previous else _ZERO) if comparable else None,
            "previous_start": prev_start if comparable else None, "previous_end": prev_end if comparable else None,
            "daily": daily, "tables": out,
        }
    return _cached(f"seo-console:perf:{site}:{search_type}:{rng}:{json.dumps(flt, sort_keys=True)}", load)


@router.get("/performance")
def performance(
    site: str = Query(DEFAULT_SITE),
    search_type: SearchType = Query("web", alias="type"),
    rng: str = Depends(_report_range),
    filters: str | None = Query(None, description='JSON list of {dimension, operator, expression}'),
    user: dict = Depends(require_section("seo")),
):
    """Summary only (totals, comparison, series, row counts) — tables are paged via /performance/rows."""
    full = _perf_full(site, search_type, rng, filters)
    return {**{k: v for k, v in full.items() if k != "tables"},
            "table_counts": {k: len(v) for k, v in full["tables"].items()}}


SortKey = Literal["dim", "clicks", "impressions", "ctr", "position"]


def _table_rows(site, search_type, rng, filters, dim, q, min_clicks, min_impr, pos_min, pos_max, max_ctr, sort, desc):
    rows = _perf_full(site, search_type, rng, filters)["tables"].get(dim)
    if rows is None:
        raise HTTPException(404, f"no '{dim}' table for this report")
    needle = (q or "").strip().lower()
    out = [r for r in rows
           if (not needle or needle in str(r[dim]).lower())
           and (min_clicks is None or r["clicks"] >= min_clicks)
           and (min_impr is None or r["impressions"] >= min_impr)
           and (pos_min is None or r["position"] >= pos_min)
           and (pos_max is None or r["position"] <= pos_max)
           and (max_ctr is None or r["ctr"] * 100 <= max_ctr)]
    key = dim if sort == "dim" else sort
    out.sort(key=lambda r: r[key], reverse=desc)
    return out


def _row_params(
    site: str = Query(DEFAULT_SITE),
    search_type: SearchType = Query("web", alias="type"),
    rng: str = Depends(_report_range),
    filters: str | None = Query(None),
    dim: Literal["query", "page", "country", "device", "searchAppearance", "date"] = Query("query"),
    q: str | None = Query(None, max_length=200),
    min_clicks: float | None = Query(None, ge=0), min_impr: float | None = Query(None, ge=0),
    pos_min: float | None = Query(None, ge=0), pos_max: float | None = Query(None, ge=0),
    max_ctr: float | None = Query(None, ge=0),
    sort: SortKey = Query("clicks"), desc: bool = Query(True),
):
    return dict(site=site, search_type=search_type, rng=rng, filters=filters, dim=dim, q=q, min_clicks=min_clicks,
                min_impr=min_impr, pos_min=pos_min, pos_max=pos_max, max_ctr=max_ctr, sort=sort, desc=desc)


@router.get("/performance/rows")
def performance_rows(p: dict = Depends(_row_params), offset: int = Query(0, ge=0), limit: int = Query(25, ge=1, le=500),
                     user: dict = Depends(require_section("seo"))):
    """One page of a breakdown table — search, metric thresholds and sorting applied server-side."""
    rows = _table_rows(**p)
    return {"total": len(rows), "rows": rows[offset:offset + limit]}


@router.get("/performance/export")
def performance_export(p: dict = Depends(_row_params), user: dict = Depends(require_section("seo"))):
    """The filtered table as CSV (all rows, not just the visible page)."""
    rows = _table_rows(**p)
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow([p["dim"], "clicks", "impressions", "ctr", "position"])
    w.writerows([r[p["dim"]], r["clicks"], r["impressions"], f'{r["ctr"] * 100:.2f}%', r["position"]] for r in rows)
    return Response(buf.getvalue(), media_type="text/csv",
                    headers={"Content-Disposition": f'attachment; filename="{p["dim"]}_{p["rng"]}.csv"'})


@router.get("/overview")
def overview(site: str = Query(DEFAULT_SITE), start: date | None = None, end: date | None = None, user: dict = Depends(require_section("seo"))):
    """Overview cards: 3-month web + Discover clicks, page indexing, sitemaps, experience, enhancements."""
    custom = _custom_range(start, end)
    start, end = _window(site, custom or "3m")

    def load():
        web = _pool.submit(_query, site, start, end, ["date"], "web", 5000)
        discover = _pool.submit(_query, site, start, end, ["date"], "discover", 5000)
        maps = _pool.submit(lambda: _service().sitemaps().list(siteUrl=site).execute().get("sitemap", []))
        web_rows = _google_call(web.result)
        try:
            discover_rows = discover.result()
        except HttpError:
            discover_rows = []  # property not eligible for Discover
        return {
            "site": site, "start": start, "end": end,
            "web": {"clicks": sum(r["clicks"] for r in web_rows), "daily": web_rows},
            "discover": {"clicks": sum(r["clicks"] for r in discover_rows), "daily": discover_rows},
            "sitemaps": _sitemap_summary(_google_call(maps.result)),
        }
    data = _cached(f"seo-console:overview:{site}" + (f":{custom}" if custom else ""), load)
    # Inspection-backed cards read the local DB (cheap) so they stay live while the sweep runs.
    return {**data, "pages": _pages_summary(site), "enhancements": _enhancement_summary(site)["types"]}


# ── Sitemaps ────────────────────────────────────────────────────────────────

def _discovered(row: dict, kind: str) -> int:
    """Console's "Discovered pages / images / videos" = contents[type].submitted."""
    return sum(int(c.get("submitted", 0)) for c in row.get("contents", []) if c.get("type") == kind)


def _sitemap_summary(rows: list[dict]) -> dict:
    return {
        "count": len(rows),
        "pages": sum(_discovered(r, "web") for r in rows),
        "images": sum(_discovered(r, "image") for r in rows),
        "videos": sum(_discovered(r, "video") for r in rows),
        "errors": sum(int(r.get("errors", 0)) for r in rows),
        "warnings": sum(int(r.get("warnings", 0)) for r in rows),
    }


@router.get("/sitemaps")
def sitemaps(site: str = Query(DEFAULT_SITE), user: dict = Depends(require_section("seo"))):
    def load():
        rows = _google_call(lambda: _service().sitemaps().list(siteUrl=site).execute()).get("sitemap", [])
        return {
            "site": site,
            "summary": _sitemap_summary(rows),
            "sitemaps": sorted(
                (
                    {
                        "path": r["path"],
                        "is_index": r.get("isSitemapsIndex", False),
                        "is_pending": r.get("isPending", False),
                        "last_submitted": r.get("lastSubmitted"),
                        "last_downloaded": r.get("lastDownloaded"),
                        "errors": int(r.get("errors", 0)),
                        "warnings": int(r.get("warnings", 0)),
                        "pages": _discovered(r, "web"),
                        "images": _discovered(r, "image"),
                        "videos": _discovered(r, "video"),
                    }
                    for r in rows
                ),
                key=lambda r: r["last_submitted"] or "", reverse=True,
            ),
        }
    return _cached(f"seo-console:sitemaps:{site}", load)


# ── URL inspection ──────────────────────────────────────────────────────────

def _inspect(site: str, url: str) -> dict:
    body = {"inspectionUrl": url, "siteUrl": site, "languageCode": "en-US"}
    return _service().urlInspection().index().inspect(body=body).execute().get("inspectionResult", {})


def _store(site: str, url: str, result: dict, conn: sqlite3.Connection) -> None:
    idx = result.get("indexStatusResult", {})
    conn.execute(
        "INSERT OR REPLACE INTO inspections VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (
            site, url, idx.get("verdict"), idx.get("coverageState"), idx.get("indexingState"),
            idx.get("robotsTxtState"), idx.get("pageFetchState"), idx.get("crawledAs"),
            idx.get("lastCrawlTime"), idx.get("googleCanonical"), idx.get("userCanonical"),
            json.dumps(result.get("richResultsResult")) if result.get("richResultsResult") else None,
            datetime.now(UTC).isoformat(timespec="seconds"),
        ),
    )


@router.get("/inspect")
def inspect_url(
    url: str = Query(..., min_length=8, max_length=2048),
    site: str = Query(DEFAULT_SITE),
    user: dict = Depends(require_section("seo")),
):
    """Live URL inspection (Google quota: 2,000/day, 600/min per property)."""
    if not url.startswith(("http://", "https://")):
        raise HTTPException(400, "URL must start with http:// or https://")

    def load():
        result = _google_call(lambda: _inspect(site, url))
        with _db() as conn:
            _store(site, url, result, conn)
        return result
    return _cached(f"seo-console:inspect:{site}:{url}", load)


# ── Page indexing sweep ─────────────────────────────────────────────────────

_sweeps: dict[str, dict] = {}
_sweep_lock = threading.Lock()
_SM_NS = "http://www.sitemaps.org/schemas/sitemap/0.9"
_UA = {"User-Agent": "Mozilla/5.0 (compatible; TDO-SEO-Console/1.0)"}


def _sitemap_urls(site: str) -> list[str]:
    """Page URLs from every submitted sitemap (recursing into sitemap indexes)."""
    def load():
        def fetch(sitemap: str) -> tuple[bool, list[str]]:
            """(is_index, locs). Only direct <url>/<sitemap> <loc>s — image:loc lives in another namespace."""
            try:
                with urllib.request.urlopen(urllib.request.Request(sitemap, headers=_UA), timeout=30) as resp:
                    root = ET.fromstring(resp.read())
            except Exception:
                return False, []
            locs = [c.text.strip() for el in root for c in el if c.tag == f"{{{_SM_NS}}}loc" and c.text]
            return root.tag == f"{{{_SM_NS}}}sitemapindex", locs

        level = [r["path"] for r in _service().sitemaps().list(siteUrl=site).execute().get("sitemap", [])]
        seen: set[str] = set()
        urls: dict[str, None] = {}
        with ThreadPoolExecutor(12) as ex:  # one level of the sitemap tree at a time, fetched in parallel
            while level and len(seen) < 500:
                level = [m for m in dict.fromkeys(level) if m not in seen]
                seen.update(level)
                children: list[str] = []
                for is_index, locs in ex.map(fetch, level):
                    if is_index:
                        children.extend(locs)
                    else:
                        urls.update(dict.fromkeys(locs))
                level = children
        return list(urls)
    return _cached(f"seo-console:sitemap-urls:{site}", load, ttl=24 * 3600)


def _priority_urls(site: str) -> list[str]:
    """Pages Google actually shows (by impressions, last 28 days) — inspected first."""
    end = _last_day(site)
    rows = _query(site, (end - timedelta(days=27)).isoformat(), end.isoformat(), ["page"], "web", 5000)
    return [r["page"] for r in sorted(rows, key=lambda r: -r["impressions"])]


def _used_today(site: str, conn: sqlite3.Connection) -> int:
    today = datetime.now(UTC).date().isoformat()
    return conn.execute(
        "SELECT COUNT(*) FROM inspections WHERE site=? AND checked_at >= ?", (site, today)
    ).fetchone()[0]


def _run_sweep(site: str) -> None:
    state = _sweeps[site]
    try:
        with _db() as conn:
            budget = DAILY_INSPECTIONS - _used_today(site, conn)
            known = {r["url"]: r["checked_at"] for r in conn.execute(
                "SELECT url, checked_at FROM inspections WHERE site=?", (site,))}
            # Rich-result errors stay on the dashboard until the URL is re-inspected, so re-check them
            # first — including URLs no longer in the sitemap (e.g. deleted products).
            errored = [r[0] for r in conn.execute(
                "SELECT url FROM inspections WHERE site=? AND rich_json LIKE '%\"ERROR\"%' AND checked_at < ? ORDER BY checked_at",
                (site, datetime.now(UTC).date().isoformat()))]
        if budget <= 0:
            return
        state["phase"] = "collecting URLs"
        candidates = list(dict.fromkeys([*_priority_urls(site), *_sitemap_urls(site)]))
        state["candidates"] = len(candidates)
        fresh = [u for u in candidates if u not in known]
        stale = sorted((u for u in candidates if u in known), key=known.__getitem__)
        queue = list(dict.fromkeys(errored + fresh + stale))[:budget]
        state.update(phase="inspecting", total=len(queue), done=0)

        def one(url: str) -> tuple[str, dict | None]:
            try:
                return url, _inspect(site, url)
            except HttpError as exc:
                if exc.resp.status == 429:
                    raise
                return url, None
            except Exception:  # timeouts / transient network errors: skip, retried on a later run
                return url, None

        for i in range(0, len(queue), 60):
            batch = queue[i:i + 60]
            with ThreadPoolExecutor(SWEEP_WORKERS) as ex:
                results = list(ex.map(one, batch))
            with _db() as conn:
                for url, result in results:
                    if result:
                        _store(site, url, result, conn)
            state["done"] += len(batch)
    except HttpError as exc:
        state["error"] = "Daily inspection quota reached" if exc.resp.status == 429 else str(exc.reason)
    except Exception as exc:  # surfaced in the UI; the sweep simply resumes next run
        state["error"] = str(exc)
    finally:
        state["running"] = False
        state["finished_at"] = datetime.now(UTC).isoformat(timespec="seconds")
        try:
            _record_daily(site)
        except Exception:
            pass


def _start_sweep(site: str) -> dict:
    with _sweep_lock:
        state = _sweeps.get(site)
        if state and state["running"]:
            return state
        with _db() as conn:
            if _used_today(site, conn) >= DAILY_INSPECTIONS:
                return state or {"running": False}
        state = {"running": True, "phase": "starting", "done": 0, "total": 0, "error": None}
        _sweeps[site] = state
        threading.Thread(target=_run_sweep, args=(site,), daemon=True, name=f"seo-sweep-{site}").start()
        return state


def _pages_summary(site: str) -> dict:
    with _db() as conn:
        rows = conn.execute(
            "SELECT verdict, coverage, url LIKE 'https://%' AS secure, COUNT(*) n FROM inspections "
            "WHERE site=? GROUP BY verdict, coverage, secure",
            (site,),
        ).fetchall()
        used = _used_today(site, conn)
        last = conn.execute("SELECT MAX(checked_at) FROM inspections WHERE site=?", (site,)).fetchone()[0]
    indexed = sum(r["n"] for r in rows if r["verdict"] == "PASS")
    reasons = Counter()
    https = Counter()
    for r in rows:
        if r["verdict"] != "PASS":
            reasons[r["coverage"] or "Unknown"] += r["n"]
        else:
            https["https" if r["secure"] else "http"] += r["n"]
    return {
        "inspected": sum(r["n"] for r in rows),
        "indexed": indexed,
        "not_indexed": sum(reasons.values()),
        "reasons": [{"reason": k, "pages": v} for k, v in reasons.most_common()],
        "https": {"https": https["https"], "non_https": https["http"]},
        "quota": {"used_today": used, "limit": DAILY_INSPECTIONS},
        "last_checked": last,
        "sweep": _sweeps.get(site) or {"running": False},
    }


@router.get("/pages")
def pages(
    site: str = Query(DEFAULT_SITE),
    reason: str | None = Query(None, description="coverage state; omit for all"),
    indexed: bool | None = Query(None),
    q: str | None = Query(None, max_length=200),
    section: Literal["products", "collections", "blogs", "pages"] | None = Query(None),
    offset: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=500),
    user: dict = Depends(require_section("seo")),
):
    """Page indexing report built from stored URL inspections; tops up today's sweep automatically."""
    _start_sweep(site)
    return page_report(site, reason, indexed, q, section, offset, limit)


def page_report(site: str, reason: str | None, indexed: bool | None, q: str | None,
                section: str | None, offset: int, limit: int) -> dict:
    """Read existing inspections without starting a sweep (also used by MCP)."""
    where, args = ["site=?"], [site]
    if reason:
        where.append("coverage=?"); args.append(reason)
    if indexed is not None:
        where.append("verdict='PASS'" if indexed else "COALESCE(verdict,'')<>'PASS'")
    if q:
        where.append("url LIKE ?"); args.append(f"%{q}%")
    if section:
        where.append("url LIKE ?"); args.append(f"%/{section}/%")
    sql_where = " AND ".join(where)
    with _db() as conn:
        total = conn.execute(f"SELECT COUNT(*) FROM inspections WHERE {sql_where}", args).fetchone()[0]
        rows = conn.execute(
            f"SELECT url, verdict, coverage, last_crawl, crawled_as, google_canonical, user_canonical, checked_at "
            f"FROM inspections WHERE {sql_where} ORDER BY last_crawl DESC NULLS LAST LIMIT ? OFFSET ?",
            [*args, limit, offset],
        ).fetchall()
    return {"summary": _pages_summary(site), "total": total, "rows": [dict(r) for r in rows]}


@router.post("/pages/sweep")
def sweep(site: str = Query(DEFAULT_SITE), user: dict = Depends(require_section("seo", need_edit=True))):
    return _start_sweep(site)


# ── Enhancements / Shopping (from inspections) ──────────────────────────────

_enh_memo: dict[str, tuple[tuple, dict]] = {}


def _enhancement_summary(site: str) -> dict:
    """Aggregates every stored rich result; recomputed only when the inspection table changes."""
    with _db() as conn:
        sig = tuple(conn.execute("SELECT COUNT(*), MAX(checked_at) FROM inspections WHERE site=?", (site,)).fetchone())
        memo = _enh_memo.get(site)
        if memo and memo[0] == sig:
            return memo[1]
        rows = conn.execute("SELECT rich_json FROM inspections WHERE site=? AND rich_json IS NOT NULL", (site,)).fetchall()
    types: dict[str, Counter] = defaultdict(Counter)
    issues: dict[str, Counter] = defaultdict(Counter)
    for (raw,) in rows:
        for detected in json.loads(raw).get("detectedItems", []):
            kind = detected.get("richResultType", "Other")
            for item in detected.get("items", []):
                found = item.get("issues", [])
                level = "invalid" if any(i.get("severity") == "ERROR" for i in found) else "warning" if found else "valid"
                types[kind][level] += 1
                for i in found:
                    issues[kind][(i.get("issueMessage", ""), i.get("severity", ""))] += 1
    result = {
        "types": [
            {"type": k, "valid": c["valid"], "warning": c["warning"], "invalid": c["invalid"]}
            for k, c in sorted(types.items())
        ],
        "issues": {
            k: [{"message": m, "severity": s, "items": n} for (m, s), n in c.most_common()]
            for k, c in issues.items()
        },
    }
    _enh_memo[site] = (sig, result)
    return result


@router.get("/enhancements")
def enhancements(site: str = Query(DEFAULT_SITE), user: dict = Depends(require_section("seo"))):
    """Rich-result status (Product snippets, Merchant listings, Breadcrumbs, Reviews…) + their search traffic."""
    start, end = _window(site, "3m")
    traffic = _cached(f"seo-console:appearance:{site}", lambda: {
        "rows": _google_call(lambda: _query(site, start, end, ["searchAppearance"], "web", 100)), "start": start, "end": end})
    return {**_enhancement_summary(site), "appearance": traffic["rows"], "start": traffic["start"], "end": traffic["end"],
            "inspected": _pages_summary(site)["inspected"], "synced_at": traffic.get("synced_at")}


# ── Experience: Core Web Vitals (CrUX) ──────────────────────────────────────

def _api_key() -> str | None:
    key = os.getenv("SEO_CONSOLE_API_KEY") or (API_KEY_PATH.read_text("utf-8").strip() if API_KEY_PATH.exists() else "")
    return key or None


def _origin(site: str) -> str:
    return "https://www." + site.split(":", 1)[1] if site.startswith("sc-domain:") else site.rstrip("/")


def _crux(endpoint: str, body: dict, key: str) -> dict:
    req = urllib.request.Request(
        f"https://chromeuxreport.googleapis.com/v1/records:{endpoint}?key={key}",
        data=json.dumps(body).encode(), headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read())
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return {}  # not enough Chrome traffic for this origin / form factor
        raise HTTPException(502, f"Chrome UX Report API: {exc.read().decode()[:300]}") from exc


CWV_METRICS = ["largest_contentful_paint", "interaction_to_next_paint", "cumulative_layout_shift",
               "first_contentful_paint", "experimental_time_to_first_byte"]


@router.get("/experience")
def experience(site: str = Query(DEFAULT_SITE), user: dict = Depends(require_section("seo"))):
    """Core Web Vitals for the origin (mobile + desktop): p75, good/NI/poor split and 25-week trend."""
    key = _api_key()
    if not key:
        return {"configured": False}
    origin = _origin(site)

    def load():
        out = {}
        for ff in ("PHONE", "DESKTOP"):
            body = {"origin": origin, "formFactor": ff, "metrics": CWV_METRICS}
            cur = _pool.submit(_crux, "queryRecord", body, key)
            hist = _pool.submit(_crux, "queryHistoryRecord", body, key)
            record, history = cur.result().get("record", {}), hist.result().get("record", {})
            metrics = {}
            for m, v in record.get("metrics", {}).items():
                dens = [b.get("density", 0) for b in v.get("histogram", [])]
                metrics[m] = {"p75": v.get("percentiles", {}).get("p75"), "good": dens[0] if dens else 0,
                              "ni": dens[1] if len(dens) > 1 else 0, "poor": dens[2] if len(dens) > 2 else 0}
            periods = [p["lastDate"] for p in history.get("collectionPeriods", [])]
            trend = {
                m: [
                    {"date": "{year}-{month:02d}-{day:02d}".format(**periods[i]), "p75": p75,
                     "good": v["histogramTimeseries"][0]["densities"][i] if v.get("histogramTimeseries") else None}
                    for i, p75 in enumerate(v.get("percentilesTimeseries", {}).get("p75s", []))
                    if p75 is not None
                ]
                for m, v in history.get("metrics", {}).items()
            }
            out["mobile" if ff == "PHONE" else "desktop"] = {"metrics": metrics, "trend": trend,
                                                            "period": record.get("collectionPeriod")}
        return {"configured": True, "origin": origin, **out}
    return _cached(f"seo-console:cwv:{origin}", load, ttl=12 * 3600)


# ── Insights ────────────────────────────────────────────────────────────────

@router.get("/insights")
def insights(site: str = Query(DEFAULT_SITE), start: date | None = None, end: date | None = None, user: dict = Depends(require_section("seo"))):
    """Console "Insights": 28-day clicks/impressions vs previous, top countries, branded split, content movers."""
    custom = _custom_range(start, end)
    start, end = _window(site, custom or "28d")
    prev_start, prev_end = _previous(start, end)

    def load():
        brand = [{"dimension": "query", "operator": "includingRegex", "expression": BRAND_REGEX}]
        jobs = {
            "cur": (start, end, [], 1, None), "prev": (prev_start, prev_end, [], 1, None),
            "brand": (start, end, [], 1, brand),
            "country": (start, end, ["country"], 10, None),
            "pages": (start, end, ["page"], 5000, None), "prev_pages": (prev_start, prev_end, ["page"], 5000, None),
            "appearance": (start, end, ["searchAppearance"], 50, None),
        }
        f = {k: _pool.submit(_query, site, s_, e_, d, "web", n, flt) for k, (s_, e_, d, n, flt) in jobs.items()}
        out = {k: _google_call(v.result) for k, v in f.items()}
        cur, prev = (out["cur"] or [_ZERO])[0], (out["prev"] or [_ZERO])[0]
        branded = (out["brand"] or [_ZERO])[0]["clicks"]
        before = {r["page"]: r["clicks"] for r in out["prev_pages"]}
        movers = [{**r, "previous_clicks": before.get(r["page"], 0), "change": r["clicks"] - before.get(r["page"], 0)}
                  for r in out["pages"]]
        return {
            "start": start, "end": end, "previous_start": prev_start, "previous_end": prev_end,
            "totals": cur, "previous_totals": prev,
            "countries": out["country"],
            "branded": {"branded": branded, "non_branded": cur["clicks"] - branded},
            "top": sorted(movers, key=lambda r: -r["clicks"])[:50],
            "trending_up": sorted((m for m in movers if m["change"] > 0), key=lambda r: -r["change"])[:50],
            "trending_down": sorted((m for m in movers if m["change"] < 0), key=lambda r: r["change"])[:50],
            "appearance": out["appearance"],
        }
    return _cached(f"seo-console:insights:{site}" + (f":{custom}" if custom else ""), load)


# ── Issues: every error / warning across reports, one filterable list ───────

@router.get("/issues")
def issues(site: str = Query(DEFAULT_SITE), user: dict = Depends(require_section("seo"))):
    pages = _pages_summary(site)
    enh = _enhancement_summary(site)
    maps = sitemaps(site=site, user=user)
    rows = []
    for r in pages["reasons"]:
        error = bool(re.search(r"404|5xx|error|blocked|soft", r["reason"], re.I))
        rows.append({"report": "Page indexing", "view": "pages", "issue": r["reason"],
                     "severity": "error" if error else "warning", "items": r["pages"], "key": r["reason"]})
    for kind, items in enh["issues"].items():
        for i in items:
            rows.append({"report": kind, "view": "enhancement", "issue": i["message"],
                         "severity": "error" if i["severity"] == "ERROR" else "warning", "items": i["items"], "key": kind})
    for m in maps["sitemaps"]:
        if m["errors"] or m["warnings"]:
            rows.append({"report": "Sitemaps", "view": "sitemaps", "issue": m["path"],
                         "severity": "error" if m["errors"] else "warning",
                         "items": m["errors"] or m["warnings"], "key": m["path"]})
    rows.sort(key=lambda r: (r["severity"] != "error", -r["items"]))
    return {"rows": rows, "inspected": pages["inspected"], "last_checked": pages["last_checked"]}


@router.get("/enhancements/examples")
def enhancement_examples(
    type_: str = Query(..., alias="type", max_length=100),
    message: str | None = Query(None, max_length=500),
    site: str = Query(DEFAULT_SITE),
    limit: int = Query(200, ge=1, le=1000),
    user: dict = Depends(require_section("seo")),
):
    """Example URLs for a rich-result type, optionally only those with a given issue."""
    out = []
    with _db() as conn:
        like = f"%{type_}%"  # message quotes are JSON-escaped in storage; match it after parsing
        for url, raw, crawl in conn.execute(
            "SELECT url, rich_json, last_crawl FROM inspections WHERE site=? AND rich_json LIKE ? ORDER BY last_crawl DESC",
            (site, like),
        ):
            for d in json.loads(raw).get("detectedItems", []):
                if d.get("richResultType") != type_:
                    continue
                found = [i for item in d.get("items", []) for i in item.get("issues", [])]
                if message and not any(i.get("issueMessage") == message for i in found):
                    continue
                sev = "error" if any(i.get("severity") == "ERROR" for i in found) else "warning" if found else "valid"
                out.append({"url": url, "last_crawl": crawl, "status": sev, "issues": len(found)})
                break
            if len(out) >= limit:
                break
    return {"rows": out}


# ── Daily history (status-tile trends) ──────────────────────────────────────

def _record_daily(site: str) -> None:
    """One row per day per metric, so report trends build up like the console's."""
    p, e = _pages_summary(site), _enhancement_summary(site)
    metrics = {"pages.indexed": p["indexed"], "pages.not_indexed": p["not_indexed"],
               "https.https": p["https"]["https"], "https.non_https": p["https"]["non_https"]}
    for t in e["types"]:
        for lvl in ("valid", "warning", "invalid"):
            metrics[f"enh.{t['type']}.{lvl}"] = t[lvl]
    day = date.today().isoformat()
    with _db() as conn:
        conn.executemany("INSERT OR REPLACE INTO daily_stats VALUES (?,?,?,?)",
                         [(site, day, k, v) for k, v in metrics.items()])


@router.get("/history")
def history(site: str = Query(DEFAULT_SITE), prefix: str = Query(..., max_length=120),
            user: dict = Depends(require_section("seo"))):
    with _db() as conn:
        rows = conn.execute("SELECT day, metric, value FROM daily_stats WHERE site=? AND metric LIKE ? ORDER BY day",
                            (site, f"{prefix}%")).fetchall()
    series: dict[str, dict] = defaultdict(dict)
    for r in rows:
        series[r["day"]][r["metric"][len(prefix):].lstrip(".")] = r["value"]
    return {"rows": [{"date": d, **v} for d, v in series.items()]}


# ── Background sync: keeps every default view fresh, so no request waits ────

SYNC_EVERY = 20 * 60


def _sync_loop() -> None:
    time.sleep(5)  # let the app finish starting
    while True:
        views = [
            lambda: sites(user={}),
            lambda: overview(site=DEFAULT_SITE, user={}),
            lambda: insights(site=DEFAULT_SITE, user={}),
            lambda: sitemaps(site=DEFAULT_SITE, user={}),
            lambda: enhancements(site=DEFAULT_SITE, user={}),
            lambda: issues(site=DEFAULT_SITE, user={}),
            *[(lambda r=r: performance(site=DEFAULT_SITE, search_type="web", rng=r, filters=None, user={}))
              for r in ("24h", "7d", "28d", "3m")],
            lambda: _record_daily(DEFAULT_SITE),
            lambda: _start_sweep(DEFAULT_SITE),
        ]
        for fn in views:
            try:
                fn()  # stale snapshots are returned instantly and refreshed in the background
            except Exception:
                pass  # offline / not connected — the request path reports it
        time.sleep(SYNC_EVERY)


if TOKEN_PATH.exists():
    threading.Thread(target=_sync_loop, daemon=True, name="seo-console-sync").start()
