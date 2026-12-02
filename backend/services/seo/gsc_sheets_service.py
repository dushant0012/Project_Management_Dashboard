"""
gsc_sheets_service.py
~~~~~~~~~~~~~~~~~~~~~
Reads all tabs from the Google Search Console issues spreadsheet.

Sheet ID: 1IDNM8ho8SH5i1R6ubT1pNh_yC8Ns_U3KxzR2S7NHkhA

Uses the same service_account.json already wired for GA4.
Each tab is expected to have columns: URL, Last crawled, issue (may vary).

URL Classification Rules:
  pixel_sandbox  — /wpm@ or /web-pixel in path
  pagination     — ?page= with page > 100
  non_https      — starts with http://
  media_asset    — .mp4 / .js / .css / .mp3
  locale         — /en-de/ or /en-gb/ etc
  template_bug   — contains ${ or 'undefined'
  error_404      — issue column contains "404"
  normal         — none of the above
"""

import re
from pathlib import Path
from typing import Optional

from redis_cache import cache_get, cache_set
from config import settings

def _get_sheet_id() -> str:
    val = settings.GSC_ISSUES_SHEET_ID
    if not val:
        return "1IDNM8ho8SH5i1R6ubT1pNh_yC8Ns_U3KxzR2S7NHkhA"
    if "docs.google.com/spreadsheets" in val:
        parts = val.split("/d/")
        if len(parts) > 1:
            sub = parts[1].split("/")
            if sub:
                return sub[0]
    return val

_SHEET_ID = _get_sheet_id()
_SA_PATH  = Path(__file__).parents[2] / "service_account.json"
_SCOPES   = ["https://www.googleapis.com/auth/spreadsheets.readonly"]
_TTL      = 30 * 60   # 30-min Redis cache


# ── Auth ───────────────────────────────────────────────────────────────────

def _get_credentials():
    """Build read-only Google API credentials from service_account.json."""
    from google.oauth2 import service_account
    return service_account.Credentials.from_service_account_file(
        str(_SA_PATH), scopes=_SCOPES
    )


def _get_sheets_service():
    """Return an authenticated Google Sheets API client."""
    from googleapiclient.discovery import build
    creds = _get_credentials()
    return build("sheets", "v4", credentials=creds, cache_discovery=False)


# ── URL Classifier ─────────────────────────────────────────────────────────

_LOCALE_RE   = re.compile(r"/[a-z]{2}-[a-z]{2}/")
_TEMPLATE_RE = re.compile(r"\$\{|\bundefined\b")
_PAGE_RE     = re.compile(r"[?&]page=(\d+)")

def _classify_url(url: str, issue: str) -> str:
    """Return a short category string for a URL."""
    if not url:
        return "normal"
    u = url.lower()

    if issue and "404" in issue:
        return "error_404"
    if "/wpm@" in u or "/web-pixel" in u or "/web-pixels@" in u:
        return "pixel_sandbox"
    if u.startswith("http://"):
        return "non_https"
    if any(ext in u for ext in (".mp4", ".mp3", ".js", ".css", ".mov")):
        return "media_asset"
    m = _PAGE_RE.search(url)
    if m and int(m.group(1)) > 100:
        return "pagination"
    if _LOCALE_RE.search(url):
        return "locale"
    if _TEMPLATE_RE.search(url):
        return "template_bug"
    return "normal"


# ── Summary Stats ──────────────────────────────────────────────────────────

def _make_summary(rows: list[dict]) -> dict:
    """Compute per-category counts from a list of classified rows."""
    total = len(rows)
    counts: dict[str, int] = {}
    for r in rows:
        cat = r.get("url_type", "normal")
        counts[cat] = counts.get(cat, 0) + 1
    return {
        "total":         total,
        "error_404":     counts.get("error_404", 0),
        "pixel_sandbox": counts.get("pixel_sandbox", 0),
        "pagination":    counts.get("pagination", 0),
        "non_https":     counts.get("non_https", 0),
        "media_asset":   counts.get("media_asset", 0),
        "locale":        counts.get("locale", 0),
        "template_bug":  counts.get("template_bug", 0),
        "normal":        counts.get("normal", 0),
    }


# ── Sheet fetchers ─────────────────────────────────────────────────────────

def _fetch_sheet_tabs_meta(service) -> list[dict]:
    """
    Discover all tabs in the spreadsheet using the spreadsheets.get API.
    Returns a list of dicts: {title, sheet_id, index}
    """
    meta = service.spreadsheets().get(spreadsheetId=_SHEET_ID).execute()
    tabs = []
    for sheet in meta.get("sheets", []):
        props = sheet.get("properties", {})
        tabs.append({
            "title":    props.get("title", ""),
            "sheet_id": props.get("sheetId", 0),
            "index":    props.get("index", 0),
        })
    return tabs


def _fetch_tab_rows(service, tab_title: str) -> list[dict]:
    """
    Fetch all rows from a single tab by title.
    Returns a list of dicts matching the column headers.
    """
    range_name = f"'{tab_title}'!A:Z"
    result = (
        service.spreadsheets()
        .values()
        .get(spreadsheetId=_SHEET_ID, range=range_name)
        .execute()
    )
    values = result.get("values", [])
    if not values:
        return []

    # First row = headers
    raw_headers = [str(h).strip() for h in values[0]]
    rows = []
    for raw_row in values[1:]:
        # Pad short rows to header length
        padded = raw_row + [""] * (len(raw_headers) - len(raw_row))
        row = {raw_headers[i]: padded[i] for i in range(len(raw_headers))}

        # Normalize well-known column names
        url   = row.get("URL", row.get("url", "")).strip()
        crawl = row.get("Last crawled", row.get("last_crawled", "")).strip()
        issue = row.get("issue", row.get("Issue", "")).strip()

        rows.append({
            "url":          url,
            "last_crawled": crawl,
            "issue":        issue,
            "url_type":     _classify_url(url, issue),
            # preserve any extra columns the tab may have
            **{k: v for k, v in row.items()
               if k not in ("URL", "url", "Last crawled", "last_crawled", "issue", "Issue")},
        })
    return rows


# ── Slug helper ────────────────────────────────────────────────────────────

_SLUG_RE = re.compile(r"[^a-z0-9]+")

def _slugify(title: str) -> str:
    return _SLUG_RE.sub("-", title.lower()).strip("-")


# ── Public API ─────────────────────────────────────────────────────────────

def get_all_tabs_meta() -> list[dict]:
    """
    Returns tab metadata (title, slug, sheet_id) for all tabs.
    Cached 30 min.
    """
    cache_key = f"gsc_tabs_meta:{_SHEET_ID}"
    cached = cache_get(cache_key)
    if cached:
        return cached

    service = _get_sheets_service()
    tabs = _fetch_sheet_tabs_meta(service)
    result = [
        {
            "title":    t["title"],
            "slug":     _slugify(t["title"]),
            "sheet_id": t["sheet_id"],
            "index":    t["index"],
        }
        for t in tabs
    ]
    cache_set(cache_key, result, ttl=_TTL)
    return result


def get_tab_data(
    tab_title: str,
    page: int = 1,
    per_page: int = 50,
    search: str = "",
    url_type: str = "",
    issue: str = "",
    force: bool = False,
) -> dict:
    """
    Return paginated + filtered rows for one tab.
    Full data is cached; filtering/pagination happens in-memory.
    """
    cache_key = f"gsc_tab:{_SHEET_ID}:{tab_title}"
    cached = cache_get(cache_key)
    if not cached or force:
        service   = _get_sheets_service()
        all_rows  = _fetch_tab_rows(service, tab_title)
        summary   = _make_summary(all_rows)
        cached    = {"rows": all_rows, "summary": summary}
        cache_set(cache_key, cached, ttl=_TTL)

    rows:    list[dict] = cached["rows"]
    summary: dict       = cached["summary"]

    # ── Apply filters ──
    if search:
        q = search.lower()
        rows = [r for r in rows if q in r.get("url", "").lower() or q in r.get("issue", "").lower()]
    if url_type:
        rows = [r for r in rows if r.get("url_type") == url_type]
    if issue:
        rows = [r for r in rows if issue.lower() in r.get("issue", "").lower()]

    total = len(rows)
    start = (page - 1) * per_page
    end   = start + per_page

    return {
        "tab":      tab_title,
        "summary":  summary,
        "total":    total,
        "page":     page,
        "per_page": per_page,
        "rows":     rows[start:end],
    }


def invalidate_cache():
    """Clear all GSC-related Redis cache keys."""
    from redis_cache import get_redis
    r = get_redis()
    if r:
        for key in r.scan_iter(f"gsc_*"):
            r.delete(key)
