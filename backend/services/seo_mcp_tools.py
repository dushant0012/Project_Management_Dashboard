"""MCP reads the same Search Console reports and cache as the SEO dashboard."""
from __future__ import annotations

import re
from datetime import date, datetime, timedelta, timezone
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field


class SEOQuery(BaseModel):
    model_config = ConfigDict(extra="forbid")
    question: str = Field(default="", max_length=4000)
    report: Literal["sites", "overview", "performance", "performance_rows", "pages", "sitemaps", "issues", "enhancements", "experience", "insights"] | None = None
    site: str | None = Field(default=None, min_length=1, max_length=500)
    range: Literal["24h", "7d", "28d", "3m", "6m", "12m", "16m"] | None = None
    start: date | None = None
    end: date | None = None
    search_type: Literal["web", "image", "video", "news", "discover", "googleNews"] = "web"
    dimension: Literal["query", "page", "country", "device", "searchAppearance", "date"] = "query"
    q: str | None = Field(default=None, max_length=200)
    indexed: bool | None = None
    reason: str | None = Field(default=None, max_length=500)
    offset: int = Field(default=0, ge=0, strict=True)
    limit: int = Field(default=50, ge=1, le=500, strict=True)
    sort: Literal["dim", "clicks", "impressions", "ctr", "position"] = "clicks"
    descending: bool = True
    # Accepted for existing question-based callers; never used as authentication.
    history: list[dict] = Field(default_factory=list, max_length=100)
    created_by_id: int | None = None
    created_by_name: str | None = None
    created_by_email: str | None = None


def tool_schema() -> dict:
    return {
        "name": "seo_data",
        "description": (
            "Read the current dashboard SEO section (Google Search Console), using the SAME /api/seo-console reports, "
            "OAuth connection and seo_console.db cache. No legacy crawl audit or AI-generated data. "
            "Select report: sites, overview, performance (clicks/impressions/CTR/position and trend), performance_rows "
            "(dimension=query/page/country/device/searchAppearance/date), pages (stored URL indexing inspections), "
            "issues, sitemaps, enhancements, experience (Core Web Vitals), insights. "
            "question-only calls are supported; explicit arguments take precedence. Use site from report=sites; "
            "default is the dashboard property. Performance defaults to range=3m; start/end YYYY-MM-DD override range. "
            "Dates apply to performance, overview and insights; inspection reports describe stored inspections. "
            "pages/performance_rows paginate with limit/offset and next_offset. Performance rows cover the dashboard's "
            "capped Google snapshot, not every Google query. CTR is a fraction. No crawl/sweep is started. "
            "Missing credentials or provider errors are returned as errors, never zero/healthy results."
        ),
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "openWorldHint": True},
        "inputSchema": SEOQuery.model_json_schema(),
    }


def _console():
    from routes import seo_console
    return seo_console


def _report(question: str) -> tuple[str, str]:
    q = question.casefold()
    if any(word in q for word in ("issues", "errors", "audit", "warnings", "problems")):
        return "issues", "query"
    if "sitemap" in q:
        return "sitemaps", "query"
    if any(word in q for word in ("core web", "vitals", "experience")):
        return "experience", "query"
    if any(word in q for word in ("enhancement", "rich result", "schema", "merchant listing")):
        return "enhancements", "query"
    if "insight" in q:
        return "insights", "query"
    if "index" in q or "crawl" in q:
        return "pages", "query"
    for words, dim in ((('quer', 'keyword'), 'query'), (('top pages', 'landing page'), 'page'),
                       (('countr',), 'country'), (('device',), 'device')):
        if any(word in q for word in words):
            return "performance_rows", dim
    if any(word in q for word in ("click", "impression", "ctr", "position", "performance", "traffic")):
        return "performance", "query"
    return "overview", "query"


def read(args: dict) -> dict:
    request = SEOQuery.model_validate(args)
    inferred_report, inferred_dim = _report(request.question)
    report = request.report or inferred_report
    dimension = request.dimension if "dimension" in args else inferred_dim
    console = _console()
    site = request.site or console.DEFAULT_SITE
    start, end = request.start, request.end
    if not any(key in args for key in ("start", "end", "range")):
        match = re.search(r"\b(?:last\s+)?(\d{1,3})\s*d(?:ays?)?\b", request.question, re.I)
        if match:
            days = int(match.group(1))
            if not 1 <= days <= 486:
                raise ValueError("SEO date range must be between 1 and 486 days")
            end = date.today()
            start = end - timedelta(days=days - 1)
    payload = {"tool": "seo_data", "sections": ["SEO Dashboard"], "report": report, "site": site,
               "generated_at": datetime.now(timezone.utc).isoformat(),
               "provenance": [{"section": "SEO Dashboard", "source": f"/api/seo-console/{report.replace('_', '/')}",
                               "cache": "backend/seo_console.db"}]}
    try:
        custom = console._custom_range(start, end)
        rng = custom or request.range or "3m"
        if report in ("overview", "insights"):
            if request.range and not custom:
                if request.range == "24h":
                    raise ValueError("Use report=performance for hourly (24h) data")
                first, last = console._window(site, request.range)
                start, end = date.fromisoformat(first), date.fromisoformat(last)
            data = getattr(console, report)(site=site, start=start, end=end, user={})
        elif report == "sites":
            data = console.sites(user={})
        elif report == "performance":
            data = console.performance(site=site, search_type=request.search_type, rng=rng, filters=None, user={})
        elif report == "performance_rows":
            params = dict(site=site, search_type=request.search_type, rng=rng, filters=None, dim=dimension,
                          q=request.q, min_clicks=None, min_impr=None, pos_min=None, pos_max=None,
                          max_ctr=None, sort=request.sort, desc=request.descending)
            data = console.performance_rows(p=params, offset=request.offset, limit=request.limit, user={})
            payload.update(dimension=dimension, range=rng, search_type=request.search_type)
        elif report == "pages":
            data = console.page_report(site=site, reason=request.reason, indexed=request.indexed, q=request.q,
                                       section=None, offset=request.offset, limit=request.limit)
        else:
            data = getattr(console, report)(site=site, user={})
        if report in ("pages", "performance_rows"):
            next_offset = request.offset + len(data["rows"])
            data = {**data, "offset": request.offset, "limit": request.limit,
                    "has_more": next_offset < data["total"],
                    "next_offset": next_offset if next_offset < data["total"] else None}
        return {**payload, "available": True, "data": data,
                "note": "Same reports as the SEO dashboard. Indexing/enhancement counts cover inspected URLs only; performance breakdowns cover the dashboard snapshot. Retain synced_at/last_checked when reporting freshness."}
    except HTTPException as exc:
        # Do not expose OAuth refresh details or token-bearing Google errors.
        message = ("Search Console is not connected or its login has expired. Connect/reconnect the SEO dashboard on the MCP server."
                   if exc.status_code in (401, 403, 503) else
                   "Search Console request failed. Check the property, dates and Google API availability.")
        return {**payload, "available": False, "error": message, "status": exc.status_code}
    except ValueError:
        raise
    except Exception:
        return {**payload, "available": False, "status": 502,
                "error": "SEO report could not be loaded. Check the Search Console connection and server configuration, then retry."}
