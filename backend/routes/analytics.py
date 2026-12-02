"""
Analytics routes — pageview graphs, GA data.
"""
import re
from collections import Counter
from datetime import datetime, timedelta
from fastapi import APIRouter, Depends, HTTPException, Query
from starlette.concurrency import run_in_threadpool
from typing import Optional

from auth import require_section
from database import get_db

router = APIRouter(prefix="/api/analytics", tags=["analytics"])


def _analytics_url_candidates(url: str) -> list[str]:
    """analytics_cache may store either a full URL or just the GA4 page path."""
    if not url:
        return []
    candidates = [url]
    for prefix in (
        "https://www.thedressoutlet.com",
        "https://thedressoutlet.com",
        "http://www.thedressoutlet.com",
        "http://thedressoutlet.com",
    ):
        if url.startswith(prefix):
            candidates.append(url.removeprefix(prefix) or "/")
            break
    if not url.startswith("/") and "/" in url:
        path = "/" + url.split("/", 1)[1]
        candidates.append(path)
    return list(dict.fromkeys(candidates))

# Words to ignore when extracting topical keywords from blog slugs
_STOPWORDS = {
    "the", "a", "an", "and", "or", "but", "for", "with", "to", "of", "in", "on",
    "at", "by", "is", "are", "be", "your", "you", "i", "we", "my", "our", "this",
    "that", "it", "its", "as", "from", "how", "what", "why", "when", "where",
    "do", "does", "did", "can", "will", "should", "have", "has", "had",
    "best", "top", "guide", "tips", "ways", "things", "ideas",
    "vs", "year", "new", "all", "any", "more", "most",
}

# Search-intent signals — slug patterns associated with high-intent queries.
# Year-tags are handled dynamically by _detect_signals (date-aware).
_INTENT_SIGNALS = [
    ("how-to / instructional",  re.compile(r"^how-|/how-")),
    ("listicle (top-N / best-N)", re.compile(r"-(?:top|best)-\d+-|/top-\d+-|/best-\d+-")),
    ("comparison (X vs Y)",     re.compile(r"-vs-")),
    ("style-guide format",      re.compile(r"-(?:guide|styling-guide|style-guide)(?:-|$)")),
    ("search-intent question",  re.compile(r"^(?:what|why|when|where|how)-")),
    ("color/visual-search",     re.compile(r"-color-|-colour-|-shoes-|-jewelry-|-necklace-")),
    ("body-positive / fit",     re.compile(r"-hide-|-body|-curvy|-plus-size|-over-50|-over-40")),
    ("occasion-led",            re.compile(r"-wedding|-prom|-bridesmaid|-mother-of-the-bride|-formal|-cocktail")),
]

# Match any 4-digit year tag in slug (2020-2099) — freshness decided at detection time.
_YEAR_TAG_RX = re.compile(r"(?:^|[-/])(20\d{2})(?:-|$)")


@router.get("/pageviews")
def get_pageviews(
    days: int = Query(30, ge=1, le=365),
    url: Optional[str] = None,
    user: dict = Depends(require_section("analytics")),
):
    """Get pageview data for the chart. Aggregated by day."""
    with get_db() as conn:
        if url:
            candidates = _analytics_url_candidates(url)
            placeholders = ",".join("?" * len(candidates))
            rows = conn.execute(f"""
                SELECT date, SUM(pageviews) as pageviews, SUM(sessions) as sessions, SUM(users) as users
                FROM analytics_cache
                WHERE url IN ({placeholders}) AND date >= date('now', ?)
                GROUP BY date ORDER BY date
            """, (*candidates, f"-{days} days")).fetchall()
        else:
            rows = conn.execute("""
                SELECT date, SUM(pageviews) as pageviews, SUM(sessions) as sessions, SUM(users) as users
                FROM analytics_cache
                WHERE date >= date('now', ?)
                GROUP BY date ORDER BY date
            """, (f"-{days} days",)).fetchall()

    by_date = {r["date"]: dict(r) for r in rows}
    today = datetime.utcnow().date()
    return [
        by_date.get(
            day,
            {"date": day, "pageviews": 0, "sessions": 0, "users": 0},
        )
        for day in (
            (today - timedelta(days=i)).strftime("%Y-%m-%d")
            for i in range(days, -1, -1)
        )
    ]


@router.get("/top-pages")
def get_top_pages(
    days: int = Query(30, ge=1, le=365),
    limit: int = Query(20, ge=1, le=500),
    user: dict = Depends(require_section("analytics")),
):
    """Get top pages by pageviews."""
    with get_db() as conn:
        rows = conn.execute("""
            SELECT url, SUM(pageviews) as total_views, SUM(sessions) as total_sessions
            FROM analytics_cache
            WHERE date >= date('now', ?)
            GROUP BY url
            ORDER BY total_views DESC
            LIMIT ?
        """, (f"-{days} days", limit)).fetchall()
    return [dict(r) for r in rows]


@router.post("/import")
def import_analytics(data: list[dict], user: dict = Depends(require_section("analytics", need_edit=True))):
    """Import analytics data (from GA export or API)."""
    with get_db(write=True) as conn:
        for row in data:
            conn.execute("""
                INSERT INTO analytics_cache (url, date, pageviews, sessions, users)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(url, date) DO UPDATE SET
                    pageviews=excluded.pageviews, sessions=excluded.sessions,
                    users=excluded.users, cached_at=datetime('now')
            """, (
                row["url"], row["date"],
                row.get("pageviews", 0), row.get("sessions", 0), row.get("users", 0),
            ))
    return {"imported": len(data)}


@router.post("/sync")
def sync_analytics_from_ga4(
    days: int = Query(30, ge=1, le=365),
    user: dict = Depends(require_section("analytics", need_edit=True)),
):
    """Fetch daily pageviews from GA4 for all product paths and upsert into analytics_cache.

    The /pageviews chart query SUMs across all url rows per date, so populating per-path
    rows here is exactly what the chart needs — no sentinel rows.
    """
    from services.ga4_service import fetch_all_products_pageviews_daily

    try:
        by_path = fetch_all_products_pageviews_daily(days=days)
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"GA4 fetch failed: {e}")

    rows_written = 0
    with get_db(write=True) as conn:
        for path, daily in by_path.items():
            for d in daily:
                conn.execute("""
                    INSERT INTO analytics_cache (url, date, pageviews, sessions, users)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(url, date) DO UPDATE SET
                        pageviews=excluded.pageviews, sessions=excluded.sessions,
                        users=excluded.users, cached_at=datetime('now')
                """, (
                    path, d["date"],
                    d.get("pageviews", 0), d.get("sessions", 0), d.get("users", 0),
                ))
                rows_written += 1

    return {"paths": len(by_path), "rows_written": rows_written, "days": days}


@router.get("/summary")
def get_analytics_summary(
    days: int = Query(30),
    user: dict = Depends(require_section("analytics")),
):
    """Get summary analytics."""
    with get_db() as conn:
        row = conn.execute("""
            SELECT
                COALESCE(SUM(pageviews), 0) as total_pageviews,
                COALESCE(SUM(sessions), 0) as total_sessions,
                COALESCE(SUM(users), 0) as total_users,
                COUNT(DISTINCT url) as unique_pages,
                COUNT(DISTINCT date) as days_tracked
            FROM analytics_cache
            WHERE date >= date('now', ?)
        """, (f"-{days} days",)).fetchone()
    return dict(row)


@router.get("/top-blogs")
def get_top_blogs(
    days: int = Query(30, ge=1, le=365),
    limit: int = Query(5, ge=1, le=50),
    user: dict = Depends(require_section(["analytics", "content"])),
):
    """Top blog URLs by pageviews (filters analytics_cache to /blogs/* paths)."""
    with get_db() as conn:
        rows = conn.execute("""
            SELECT url,
                   SUM(pageviews) as total_views,
                   SUM(sessions)  as total_sessions,
                   SUM(users)     as total_users
            FROM analytics_cache
            WHERE url LIKE '/blogs/%' AND date >= date('now', ?)
            GROUP BY url
            ORDER BY total_views DESC
            LIMIT ?
        """, (f"-{days} days", limit)).fetchall()
    return [dict(r) for r in rows]


@router.post("/sync-blogs")
def sync_blogs_from_ga4(
    days: int = Query(30, ge=1, le=365),
    user: dict = Depends(require_section("analytics", need_edit=True)),
):
    """
    Pull /blogs/* pageviews from GA4 and upsert into analytics_cache.
    This is what makes the Analytics tab actually have data to show — the
    table is otherwise only populated by per-product views.
    """
    try:
        from services.ga4_service import fetch_all_blogs_pageviews_daily
        path_data = fetch_all_blogs_pageviews_daily(days)
    except FileNotFoundError as e:
        raise HTTPException(status_code=503, detail=f"GA4 not configured: {e}")
    except Exception as e:
        import traceback; traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"GA4 fetch failed: {e}")

    rows_written = 0
    with get_db(write=True) as conn:
        for url_path, daily in path_data.items():
            for row in daily:
                if row.get("pageviews", 0) == 0 and row.get("sessions", 0) == 0:
                    continue  # skip zero-fill rows
                conn.execute("""
                    INSERT INTO analytics_cache (url, date, pageviews, sessions, users)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(url, date) DO UPDATE SET
                        pageviews=excluded.pageviews, sessions=excluded.sessions,
                        users=excluded.users, cached_at=datetime('now')
                """, (url_path, row["date"], row["pageviews"], row["sessions"], row["users"]))
                rows_written += 1

    return {
        "blogs_synced": len(path_data),
        "rows_written": rows_written,
        "days": days,
        "source": "ga4",
    }


def _slug_keywords(slug: str) -> list[str]:
    """Tokenize a blog slug into topical keywords (stopwords removed)."""
    tokens = [t for t in slug.split("-") if t and not t.isdigit()]
    return [t for t in tokens if t not in _STOPWORDS and len(t) > 2]


def _detect_signals(url: str) -> list[str]:
    """Return list of search-intent signals matching this URL. Year-tag freshness is date-aware."""
    signals = [name for name, rx in _INTENT_SIGNALS if rx.search(url)]
    year_match = _YEAR_TAG_RX.search(url)
    if year_match:
        tag_year = int(year_match.group(1))
        current_year = datetime.now().year
        delta = current_year - tag_year
        if delta <= 0:
            signals.append(f"year-tag {tag_year} (fresh recency signal)")
        elif delta == 1:
            signals.append(f"year-tag {tag_year} (aging — refresh recommended)")
        else:
            signals.append(f"year-tag {tag_year} (stale — refresh now)")
    return signals


@router.get("/blog-insights")
def get_blog_insights(
    days: int = Query(30, ge=1, le=365),
    top: int = Query(5, ge=1, le=20),
    user: dict = Depends(require_section(["analytics", "content"])),
):
    """
    Heuristic engagement analysis of the top blogs.
    Returns: why they performed (patterns) + actionable recommendations.
    """
    with get_db() as conn:
        top_rows = conn.execute("""
            SELECT url,
                   SUM(pageviews) as views,
                   SUM(sessions)  as sessions,
                   SUM(users)     as users
            FROM analytics_cache
            WHERE url LIKE '/blogs/%' AND date >= date('now', ?)
            GROUP BY url
            ORDER BY views DESC
            LIMIT ?
        """, (f"-{days} days", top)).fetchall()

        section_rows = conn.execute("""
            SELECT
                CASE
                  WHEN instr(substr(url, 8), '/') > 0
                  THEN substr(url, 8, instr(substr(url, 8), '/') - 1)
                  ELSE 'uncategorized'
                END as section,
                COUNT(DISTINCT url) as blog_count,
                SUM(pageviews)      as total_views,
                AVG(pageviews)      as avg_views
            FROM analytics_cache
            WHERE url LIKE '/blogs/%/%' AND date >= date('now', ?)
            GROUP BY section
            ORDER BY total_views DESC
        """, (f"-{days} days",)).fetchall()

        site_avg_row = conn.execute("""
            SELECT
                AVG(blog_views) as avg_views_per_blog,
                COUNT(*)        as blog_count
            FROM (
                SELECT url, SUM(pageviews) as blog_views
                FROM analytics_cache
                WHERE url LIKE '/blogs/%' AND date >= date('now', ?)
                GROUP BY url
            )
        """, (f"-{days} days",)).fetchone()

    top_blogs = [dict(r) for r in top_rows]
    site_avg = site_avg_row["avg_views_per_blog"] or 0
    total_blogs = site_avg_row["blog_count"] or 0

    if not top_blogs:
        return {
            "top_blogs": [],
            "patterns": {},
            "recommendations": [],
            "site": {"days": days, "total_blogs": 0, "avg_views_per_blog": 0},
        }

    # ── Keyword frequency across top slugs ─────────────────────────
    keyword_counter: Counter[str] = Counter()
    keyword_views: dict[str, int] = {}
    enriched: list[dict] = []
    for b in top_blogs:
        parts = b["url"].strip("/").split("/")  # ["blogs", "<section>", "<slug>"]
        section = parts[1] if len(parts) > 1 else "uncategorized"
        slug = parts[-1] if len(parts) > 2 else parts[-1]
        kws = _slug_keywords(slug)
        signals = _detect_signals(b["url"])
        sessions = b["sessions"] or 0
        views = b["views"] or 0
        users = b["users"] or 0
        for kw in set(kws):
            keyword_counter[kw] += 1
            keyword_views[kw] = keyword_views.get(kw, 0) + views
        engagement_idx = round(users / sessions, 2) if sessions else 0.0
        return_rate = round(1 - (users / sessions), 2) if sessions and users <= sessions else 0.0
        enriched.append({
            **b,
            "section": section,
            "slug": slug,
            "keywords": kws,
            "signals": signals,
            "vs_site_avg": round(views / site_avg, 1) if site_avg else None,
            "users_per_session": engagement_idx,
            "return_rate": return_rate,
        })

    # Pick recurring keywords (appears in >=2 top blogs)
    recurring_kw = [
        {"keyword": kw, "appears_in": count, "combined_views": keyword_views[kw]}
        for kw, count in keyword_counter.most_common(15)
        if count >= 2
    ]

    # ── Aggregate signals across top blogs ─────────────────────────
    signal_counter: Counter[str] = Counter()
    for b in enriched:
        for s in b["signals"]:
            signal_counter[s] += 1
    dominant_signals = [
        {"signal": s, "appears_in": c}
        for s, c in signal_counter.most_common()
        if c >= 1
    ]

    # ── Section share in top N ─────────────────────────────────────
    top_sections = Counter(b["section"] for b in enriched)
    top_section_breakdown = [
        {
            "section": s,
            "in_top": c,
            "share": round(c / len(enriched), 2),
            "site_total_views": next((dict(r)["total_views"] for r in section_rows if r["section"] == s), 0),
        }
        for s, c in top_sections.most_common()
    ]

    # ── Engagement quality ─────────────────────────────────────────
    avg_users_per_session = round(
        sum(b["users_per_session"] for b in enriched) / len(enriched), 2
    )

    # ── Build recommendations ──────────────────────────────────────
    recommendations: list[str] = []

    if recurring_kw:
        top3 = ", ".join(f'"{k["keyword"]}"' for k in recurring_kw[:3])
        recommendations.append(
            f"Recurring themes in your winners: {top3}. "
            f"Audit other blogs for these keywords — if a low-traffic blog covers the same topic with a weaker slug, rewrite the slug/title to match search intent."
        )

    if dominant_signals:
        top_signals = [s["signal"] for s in dominant_signals[:3]]
        recommendations.append(
            f"Top blogs lean on these formats: {', '.join(top_signals)}. "
            f"Apply the same patterns to mid-tier blogs (e.g., add a year tag, convert to a list/listicle, frame as a question)."
        )

    if top_section_breakdown and top_section_breakdown[0]["share"] >= 0.4:
        dom = top_section_breakdown[0]
        recommendations.append(
            f"Section '{dom['section']}' owns {int(dom['share']*100)}% of your top blogs. "
            f"Double down — publish more {dom['section']} content and internally link weak blogs into the top {dom['section']} posts."
        )

    if site_avg and any(b["vs_site_avg"] and b["vs_site_avg"] >= 5 for b in enriched):
        recommendations.append(
            f"Your top blogs pull {max(b['vs_site_avg'] for b in enriched if b['vs_site_avg']):.0f}× the site-wide blog average ({int(site_avg)} views). "
            "This is a long-tail distribution — most traffic comes from a handful of posts. Prune or merge stale low-traffic blogs and redirect link equity to the winners."
        )

    if avg_users_per_session and avg_users_per_session < 0.85:
        recommendations.append(
            f"Avg users/sessions across top blogs is {avg_users_per_session} — suggests strong returning-visitor traffic. "
            "Leverage this by adding email-capture / related-post modules at the bottom of these top blogs."
        )

    recommendations.append(
        "Internal-linking play: from every blog in this top-5, link out to 3 underperforming blogs in the same section. "
        "Easiest lever to lift weak content without new writing."
    )

    return {
        "site": {
            "days": days,
            "total_blogs_tracked": total_blogs,
            "avg_views_per_blog": int(site_avg) if site_avg else 0,
        },
        "top_blogs": enriched,
        "patterns": {
            "recurring_keywords": recurring_kw,
            "format_signals": dominant_signals,
            "section_breakdown": top_section_breakdown,
            "avg_users_per_session": avg_users_per_session,
        },
        "recommendations": recommendations,
    }


@router.get("/blog-snapshot")
async def get_blog_snapshot(
    days: int = Query(30, ge=1, le=90),
    top: int = Query(5, ge=1, le=20),
    user: dict = Depends(require_section(["analytics", "content"])),
):
    """
    Snapshot metrics for the top N blogs:
      - trends: 30-day daily pageviews per blog (from analytics_cache)
      - metrics: per-blog impressions/users, time-on-page, revenue (live from GA4)
      - leaders: top blog by revenue, top blog by avg engagement time
    """
    with get_db() as conn:
        top_rows = conn.execute("""
            SELECT url, SUM(pageviews) as views
            FROM analytics_cache
            WHERE url LIKE '/blogs/%' AND date >= date('now', ?)
            GROUP BY url
            ORDER BY views DESC
            LIMIT ?
        """, (f"-{days} days", top)).fetchall()

        top_urls = [r["url"] for r in top_rows]
        if not top_urls:
            return {"trends": {}, "metrics": {}, "revenue_leader": None, "time_leader": None}

        # Daily trends per blog from analytics_cache
        placeholders = ",".join("?" * len(top_urls))
        trend_rows = conn.execute(f"""
            SELECT url, date, pageviews
            FROM analytics_cache
            WHERE url IN ({placeholders}) AND date >= date('now', ?)
            ORDER BY url, date
        """, (*top_urls, f"-{days} days")).fetchall()

    trends: dict[str, list[dict]] = {u: [] for u in top_urls}
    for r in trend_rows:
        trends[r["url"]].append({"date": r["date"], "pageviews": r["pageviews"]})

    # Live GA4 query for engagement time (per-URL) - cached for 6 hours
    ga4_metrics: dict[str, dict] = {}
    ga4_error = None
    from redis_cache import cache_get, cache_set
    import hashlib
    urls_hash = hashlib.sha1(",".join(top_urls).encode("utf-8")).hexdigest()
    ga4_cache_key = f"blog_snapshot_ga4:days={days}:top={top}:urls={urls_hash}"
    cached_ga4 = cache_get(ga4_cache_key)
    if cached_ga4:
        ga4_metrics = cached_ga4
    else:
        try:
            import asyncio as _asyncio
            from services.ga4_service import fetch_blog_snapshot_metrics
            ga4_metrics = await _asyncio.to_thread(fetch_blog_snapshot_metrics, top_urls, days=days)
            if ga4_metrics:
                cache_set(ga4_cache_key, ga4_metrics, ttl=6 * 60 * 60)
        except Exception as e:
            ga4_error = str(e)
            print(f"[blog-snapshot] GA4 fetch failed: {e}")

    # Revenue attribution: try Shopify orders first (real data via landing_site),
    # fall back to GA4 e-commerce (usually empty).
    revenue_blogs: list[dict] = []
    revenue_source = "none"
    from redis_cache import cache_get, cache_set
    rev_cache_key = f"blog_revenue:days={days}:top={top}"
    cached_rev = cache_get(rev_cache_key)
    if cached_rev:
        revenue_blogs = cached_rev.get("data", [])
        revenue_source = cached_rev.get("source", "cache")
    else:
        import asyncio as _asyncio
        # Try Shopify first (run in thread to avoid blocking event loop)
        try:
            from services.shopify_service import fetch_blog_revenue_attribution
            shopify_rev = await _asyncio.to_thread(fetch_blog_revenue_attribution, days=days, limit=top)
            if shopify_rev:
                # Normalize key from "orders" → "transactions" so frontend stays consistent with GA4 shape
                revenue_blogs = [
                    {
                        "url": r["url"],
                        "revenue": r["revenue"],
                        "transactions": r["orders"],
                        "items": r["items"],
                        "stores": r["stores"],
                    }
                    for r in shopify_rev
                ]
                revenue_source = "shopify"
        except Exception as e:
            print(f"[blog-snapshot] Shopify revenue fetch failed: {e}")

        # Fallback to GA4 e-commerce if Shopify returned nothing
        if not revenue_blogs:
            try:
                from services.ga4_service import fetch_top_revenue_blogs
                ga4_rev = await _asyncio.to_thread(fetch_top_revenue_blogs, days=days, limit=top)
                if ga4_rev:
                    revenue_blogs = ga4_rev
                    revenue_source = "ga4"
            except Exception as e:
                print(f"[blog-snapshot] GA4 revenue fetch failed: {e}")

        # Cache result for 6 hours
        if revenue_blogs:
            cache_set(rev_cache_key, {"data": revenue_blogs, "source": revenue_source}, ttl=6 * 60 * 60)

    # Build per-blog combined metric set
    metrics: dict[str, dict] = {}
    for url in top_urls:
        cached_views = sum(d["pageviews"] for d in trends[url])
        live = ga4_metrics.get(url, {})
        metrics[url] = {
            "url": url,
            "pageviews": cached_views,
            "users": live.get("users", 0),
            "sessions": live.get("sessions", 0),
            "engagement_seconds": live.get("engagement_seconds", 0.0),
            "avg_engagement_per_user": live.get("avg_engagement_per_user", 0.0),
            "purchase_revenue": live.get("purchase_revenue", 0.0),
            "transactions": live.get("transactions", 0),
        }

    # Leaders
    revenue_leader = max(metrics.values(), key=lambda m: m["purchase_revenue"], default=None)
    if revenue_leader and revenue_leader["purchase_revenue"] <= 0:
        revenue_leader = None
    time_leader = max(metrics.values(), key=lambda m: m["avg_engagement_per_user"], default=None)
    if time_leader and time_leader["avg_engagement_per_user"] <= 0:
        time_leader = None

    return {
        "days": days,
        "trends": trends,
        "metrics": metrics,
        "revenue_leader": revenue_leader,
        "revenue_blogs": revenue_blogs,
        "revenue_source": revenue_source,
        "time_leader": time_leader,
        "ga4_error": ga4_error,
    }


_AI_INSIGHTS_TTL_SECONDS = 24 * 60 * 60  # 24 hours


def _ai_insights_cache_key(days: int, top: int) -> str:
    return f"ai_blog_insights:days={days}:top={top}"


@router.get("/blog-insights-ai/cached")
def get_blog_insights_ai_cached(
    days: int = Query(30, ge=1, le=365),
    top: int = Query(5, ge=1, le=20),
    user: dict = Depends(require_section(["analytics", "content"])),
):
    """Return cached AI insights if generated within last 24h, else null."""
    from redis_cache import cache_get
    cached = cache_get(_ai_insights_cache_key(days, top))
    return cached  # None on miss → frontend shows empty state


@router.post("/blog-insights-ai")
async def get_blog_insights_ai(
    days: int = Query(30, ge=1, le=365),
    top: int = Query(5, ge=1, le=20),
    force: bool = Query(False, description="Bypass cache and regenerate"),
    user: dict = Depends(require_section(["analytics", "content"])),
):
    """
    LLM-powered narrative analysis of top blogs. Calls OpenAI.
    Cached in Redis for 24h. Use force=true to regenerate.
    """
    from services.ai_insights import generate_blog_insights
    from redis_cache import cache_get, cache_set

    cache_key = _ai_insights_cache_key(days, top)
    if not force:
        cached = cache_get(cache_key)
        if cached:
            cached["_cached"] = True
            return cached

    # Reuse the heuristic endpoint's logic to build the payload OpenAI analyzes
    heuristic = await run_in_threadpool(get_blog_insights, days=days, top=top, user=user)
    if not heuristic.get("top_blogs"):
        raise HTTPException(status_code=400, detail="No blog data available for analysis")

    try:
        import asyncio
        result = await asyncio.to_thread(generate_blog_insights, heuristic)
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))

    cache_set(cache_key, result, ttl=_AI_INSIGHTS_TTL_SECONDS)
    result["_cached"] = False
    return result
