"""
SEO AI Insights Service.
Aggregates GA4 metrics (current + previous period), collection data, funnel events,
and SQLite crawl audit results, then calls OpenAI to generate structured insights.

Data sources:
  - GA4: organic sessions, revenue, orders, conv rate, landing pages, collections, funnel
  - SQLite: latest crawl issues, readability scores, issue breakdown by page type
  - OpenAI (gpt-4o-mini): interprets all data → structured JSON with 9 output sections

Cache: Redis 6-hour TTL keyed by lookback_days + today's date.
"""
from __future__ import annotations

import json
import logging
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, date, timedelta

from config import settings
from database import get_db
from redis_cache import cache_get, cache_set

try:
    import openai
    OPENAI_AVAILABLE = True
except ImportError:
    OPENAI_AVAILABLE = False


_SEO_AI_TTL_SECONDS = 6 * 60 * 60   # 6 hours


def is_openai_configured() -> bool:
    return OPENAI_AVAILABLE and bool(settings.OPENAI_API_KEY)


def build_seo_aggregates(lookback_days: int = 30) -> dict:
    """
    Gather all data needed for the AI prompt:
      - GA4: current + previous period KPIs, landing pages (with revenue),
             top collections, funnel events (add_to_cart, view_item)
      - SQLite: crawl run metadata, top issues, readability,
                issue count breakdown by page type
    """
    end_date   = date.today().isoformat()
    start_date = (date.today() - timedelta(days=lookback_days - 1)).isoformat()
    prev_end   = (date.today() - timedelta(days=lookback_days)).isoformat()
    prev_start = (date.today() - timedelta(days=lookback_days * 2 - 1)).isoformat()

    agg = {
        "days":              lookback_days,
        "start_date":        start_date,
        "end_date":          end_date,
        "prev_start":        prev_start,
        "prev_end":          prev_end,
        "kpis":              {},
        "prev_kpis":         {},
        "funnel":            {},
        "top_landing_pages": [],
        "top_collections":   [],
        "audit_run":         {},
        "top_issues":        [],
        "readability_stats": {},
        "issues_by_page_type": {},
    }

    # ── 1. GA4 parallel fetches ───────────────────────────────────────────
    # fetch_seo_overview already returns current + previous period in one call.
    # Separate prev call removed — we use overview["previous"] directly.
    # blog_snapshot_metrics needs landing page URLs → runs after Round 1.
    try:
        from services.ga4_service import (
            fetch_seo_overview,
            fetch_top_organic_landing_pages,
            fetch_top_organic_collections,
            fetch_seo_events,
            fetch_blog_snapshot_metrics,
        )

        def _safe(fn, *args, **kwargs):
            try:
                return fn(*args, **kwargs)
            except Exception as e:
                logging.warning(f"[SEO AI] {fn.__name__} failed: {e}")
                return None

        # Round 1 — 4 independent calls simultaneously
        with ThreadPoolExecutor(max_workers=4) as pool:
            f_overview  = pool.submit(_safe, fetch_seo_overview,              start_date, end_date)
            f_events    = pool.submit(_safe, fetch_seo_events,                start_date, end_date)
            f_landings  = pool.submit(_safe, fetch_top_organic_landing_pages, start_date, end_date, 10)
            f_colls     = pool.submit(_safe, fetch_top_organic_collections,   start_date, end_date, 8)

        overview    = f_overview.result() or {"current": {}, "previous": {}, "ga4_revenue_available": False}
        events_data = f_events.result()   or {"view_item": 0, "add_to_cart": 0}
        raw_pages   = f_landings.result() or []
        top_cols    = f_colls.result()    or []

        current   = overview.get("current",  {})
        previous  = overview.get("previous", {})

        def _kpis(d: dict) -> dict:
            rev  = d.get("revenue", 0.0)
            txns = d.get("transactions", 0)
            sess = d.get("sessions", 0)
            return {
                "organic_sessions":  sess,
                "organic_users":     d.get("users", 0),
                "organic_pageviews": d.get("pageviews", 0),
                "seo_revenue":       rev,
                "organic_orders":    txns,
                "conversion_rate":   round((txns / sess) * 100, 2) if sess else 0.0,
                "avg_order_value":   round(rev / txns, 2)           if txns else 0.0,
            }

        curr_kpis = _kpis(current)
        prev_kpis = _kpis(previous)   # use overview["previous"] — no extra GA4 call

        # Shopify fallback if GA4 purchase tracking is inactive
        if not overview.get("ga4_revenue_available"):
            try:
                from services.shopify_service import fetch_organic_revenue_attribution
                sa = fetch_organic_revenue_attribution(days=lookback_days)
                if sa.get("orders", 0) > 0:
                    curr_kpis["seo_revenue"]     = sa.get("revenue", 0.0)
                    curr_kpis["organic_orders"]  = sa.get("orders", 0)
                    rev  = curr_kpis["seo_revenue"]
                    txns = curr_kpis["organic_orders"]
                    sess = curr_kpis["organic_sessions"]
                    curr_kpis["conversion_rate"] = round((txns / sess) * 100, 2) if sess else 0.0
                    curr_kpis["avg_order_value"] = round(rev / txns, 2)           if txns else 0.0
            except Exception as se:
                logging.error(f"[SEO AI] Shopify fallback failed: {se}")

        agg["kpis"]      = curr_kpis
        agg["prev_kpis"] = prev_kpis

        # Funnel from Round 1 results
        vi  = events_data.get("view_item", 0)
        atc = events_data.get("add_to_cart", 0)
        agg["funnel"] = {
            "view_item":    vi,
            "add_to_cart":  atc,
            "atc_rate_pct": round((atc / vi) * 100, 1) if vi else 0.0,
        }

        # Round 2 — blog_snapshot_metrics needs landing page URLs from Round 1
        page_urls    = [p.get("url") for p in raw_pages if p.get("url")]
        page_metrics: dict = {}
        if page_urls:
            try:
                page_metrics = fetch_blog_snapshot_metrics(
                    page_urls, start_date=start_date, end_date=end_date
                )
            except Exception:
                pass

        agg["top_landing_pages"] = [
            {
                "url":          p.get("url"),
                "sessions":     p.get("sessions", 0),
                "users":        p.get("users", 0),
                "revenue":      round(page_metrics.get(p.get("url"), {}).get("purchase_revenue", 0.0), 2),
                "transactions": page_metrics.get(p.get("url"), {}).get("transactions", 0),
            }
            for p in raw_pages
        ]

        agg["top_collections"] = [
            {
                "url":             c.get("url"),
                "sessions":        c.get("sessions", 0),
                "revenue":         c.get("revenue", 0.0),
                "conversion_rate": c.get("conversion_rate", 0.0),
            }
            for c in top_cols
        ]
    except Exception as e:
        logging.error(f"[SEO AI] GA4 fetch failed: {e}")

    # ── 2. SQLite: crawl audit data ───────────────────────────
    try:
        with get_db() as conn:
            run = conn.execute("""
                SELECT id, store, total_urls, crawled_urls, issue_count, started_at, completed_at
                FROM seo_audit_runs
                WHERE status='completed'
                ORDER BY id DESC LIMIT 1
            """).fetchone()

            if run:
                run_id = run["id"]
                agg["audit_run"] = dict(run)

                # Severity counts
                sev = conn.execute("""
                    SELECT severity, COUNT(*) as cnt
                    FROM seo_audit_issues WHERE run_id=?
                    GROUP BY severity
                """, (run_id,)).fetchall()
                agg["audit_run"]["severities"] = {r["severity"]: r["cnt"] for r in sev}

                # Top issue types with sample URLs
                # Fix N+1: one batched query instead of 1 query per issue type
                top_issues = conn.execute("""
                    SELECT issue_type, COUNT(*) as cnt, description, recommendation
                    FROM seo_audit_issues WHERE run_id=?
                    GROUP BY issue_type ORDER BY cnt DESC LIMIT 8
                """, (run_id,)).fetchall()
                agg["top_issues"] = [dict(r) for r in top_issues]

                if agg["top_issues"]:
                    issue_types   = [i["issue_type"] for i in agg["top_issues"]]
                    placeholders  = ",".join("?" * len(issue_types))
                    all_samples   = conn.execute(
                        f"SELECT issue_type, url FROM seo_audit_issues "
                        f"WHERE run_id=? AND issue_type IN ({placeholders}) "
                        f"ORDER BY issue_type",
                        [run_id] + issue_types,
                    ).fetchall()
                    # Group in Python — O(n), single pass
                    from collections import defaultdict
                    samples_by_type: dict = defaultdict(list)
                    for row in all_samples:
                        if len(samples_by_type[row["issue_type"]]) < 3:
                            samples_by_type[row["issue_type"]].append(row["url"])
                    for issue in agg["top_issues"]:
                        issue["sample_urls"] = samples_by_type.get(issue["issue_type"], [])

                # Readability
                read = conn.execute("""
                    SELECT AVG(readability_score) as avg_score, COUNT(readability_score) as cnt
                    FROM seo_audit_page_results
                    WHERE run_id=? AND readability_score IS NOT NULL
                """, (run_id,)).fetchone()
                if read and read["cnt"] > 0:
                    agg["readability_stats"] = {
                        "avg_readability_score": round(read["avg_score"], 1),
                        "rated_pages_count":     read["cnt"],
                    }

                # Issue breakdown by page type (collection vs product vs blog vs other)
                page_type_rows = conn.execute("""
                    SELECT
                        CASE
                            WHEN url LIKE '%/collections/%' THEN 'collections'
                            WHEN url LIKE '%/products/%'   THEN 'products'
                            WHEN url LIKE '%/blogs/%'       THEN 'blogs'
                            ELSE 'other'
                        END AS page_type,
                        COUNT(*) as cnt
                    FROM seo_audit_issues WHERE run_id=?
                    GROUP BY page_type ORDER BY cnt DESC
                """, (run_id,)).fetchall()
                agg["issues_by_page_type"] = {r["page_type"]: r["cnt"] for r in page_type_rows}

    except Exception as e:
        logging.error(f"[SEO AI] SQLite audit failed: {e}")

    return agg


# ── System prompt ────────────────────────────────────────────

_SEO_AI_SYSTEM_PROMPT = """You are a senior technical SEO director and e-commerce search analyst for TheDressOutlet.com (a dress retailer selling prom, evening, bridal, and formal gowns).

Analyze the provided GA4 organic metrics, crawl audit results, and funnel data. Return ONLY valid JSON — no markdown, no preamble, no code fences.

JSON schema:
{
  "headline": "<35-word max analytical summary of organic health>",
  "seo_health_score": <integer 0-100>,
  "period_comparison": {
    "narrative": "<2-3 sentences comparing current vs prior period with specific %s>",
    "trend": "<growing|declining|stable>",
    "sessions_delta_pct": <float>,
    "revenue_delta_pct": <float>
  },
  "technical_audit_summary": {
    "crawled_pages_count": <int>,
    "total_issues": <int>,
    "critical_count": <int>,
    "warning_count": <int>,
    "info_count": <int>,
    "avg_readability_score": <float|null>
  },
  "quick_wins": [
    {
      "title": "<specific, actionable title>",
      "action": "<concise step-by-step fix>",
      "impact": "<high|medium|low>",
      "effort": "<low|medium|high>",
      "estimated_time": "<e.g. 2 hours>"
    }
  ],
  "collection_insights": [
    {
      "url": "<collection path from data>",
      "sessions": <int>,
      "finding": "<specific issue or opportunity>",
      "recommendation": "<concrete fix>"
    }
  ],
  "common_issues": [
    {
      "issue": "<specific name>",
      "count": <int>,
      "severity": "<critical|warning|info>",
      "examples": ["<actual URL from dataset>"],
      "recommendation": "<detailed directive>"
    }
  ],
  "traffic_leaks": [
    {
      "url": "<page path from dataset>",
      "sessions": <int>,
      "reason": "<why this page fails to convert>",
      "suggestion": "<specific copy/layout/CTA fix>"
    }
  ],
  "suggestions": [
    {
      "title": "<directive title>",
      "action": "<step-by-step resolution>",
      "expected_impact": "<high|medium|low>",
      "effort": "<high|medium|low>",
      "reduces": ["<bounce-rate|crawl-errors|conversion-drop|index-issues>"]
    }
  ],
  "watch_outs": ["<specific warning to monitor>"]
}

Rules:
- seo_health_score: start 100, subtract 15 if conv_rate < 1%, subtract 10 if critical issues > 10, subtract 10 if sessions declined > 15%, subtract 5 per uncrawled collection page in top traffic, min 0
- quick_wins: max 4 items, only high-impact AND low-effort, sort by time ascending
- collection_insights: max 4 items from the provided collections data
- suggestions: sort high impact first, then medium, then low
- Avoid generic advice — reference specific URLs, page types, and metrics from the data
- Output ONLY the JSON"""


def generate_seo_insights(lookback_days: int = 30, force: bool = False) -> dict:
    """
    Cache check → build aggregates → call OpenAI → cache → return.
    Cache key: lookback_days + today so daily data never shares slots.
    """
    today     = date.today().isoformat()
    cache_key = f"seo_ai_insights:{lookback_days}:{today}"
    if not force:
        cached = cache_get(cache_key)
        if cached:
            return cached

    if not is_openai_configured():
        raise RuntimeError("OpenAI API not configured — set OPENAI_API_KEY in backend/.env")

    agg = build_seo_aggregates(lookback_days)

    # ── Build structured prompt ───────────────────────────────
    kpis      = agg.get("kpis", {})
    prev_kpis = agg.get("prev_kpis", {})
    funnel    = agg.get("funnel", {})
    pages     = agg.get("top_landing_pages", [])
    colls     = agg.get("top_collections", [])
    audit     = agg.get("audit_run", {})
    issues    = agg.get("top_issues", [])
    read      = agg.get("readability_stats", {})
    by_type   = agg.get("issues_by_page_type", {})

    def _delta(curr, prev):
        if not prev:
            return "N/A"
        pct = (curr - prev) / prev * 100
        sign = "+" if pct >= 0 else ""
        return f"{sign}{pct:.1f}%"

    coll_lines = "\n".join(
        f'  {c["url"]}: {c["sessions"]:,} sessions, ${c["revenue"]:.0f} revenue, {c["conversion_rate"]:.2f}% conv'
        for c in colls[:8]
    ) or "  No collection data"

    page_lines = "\n".join(
        f'  {p["url"]}: {p["sessions"]:,} sessions, ${p.get("revenue", 0):.0f} revenue, {p["users"]:,} users'
        for p in pages[:8]
    ) or "  No data"

    issue_lines = "\n".join(
        f'  {i["issue_type"]} ({i.get("cnt", i.get("count", 0))} pages): {i.get("description","")}'
        for i in issues[:8]
    ) or "  No crawl issues"

    type_lines = "\n".join(
        f'  /{t}/*: {n} issues'
        for t, n in sorted(by_type.items(), key=lambda x: x[1], reverse=True)
    ) or "  No breakdown available"

    user_content = f"""Analyze this {lookback_days}-day SEO data for TheDressOutlet.com.

PERIOD: {agg["start_date"]} to {agg["end_date"]} ({lookback_days} days)
PREV:   {agg["prev_start"]} to {agg["prev_end"]}

ORGANIC TRAFFIC — CURRENT vs PREVIOUS:
  Sessions:        {kpis.get("organic_sessions", 0):,}   ({_delta(kpis.get("organic_sessions",0), prev_kpis.get("organic_sessions",0))})
  Users:           {kpis.get("organic_users", 0):,}       ({_delta(kpis.get("organic_users",0), prev_kpis.get("organic_users",0))})
  Revenue:         ${kpis.get("seo_revenue", 0):,.2f}     ({_delta(kpis.get("seo_revenue",0), prev_kpis.get("seo_revenue",0))})
  Orders:          {kpis.get("organic_orders", 0)}        ({_delta(kpis.get("organic_orders",0), prev_kpis.get("organic_orders",0))})
  Conversion Rate: {kpis.get("conversion_rate", 0):.2f}%  (prev: {prev_kpis.get("conversion_rate", 0):.2f}%)
  AOV:             ${kpis.get("avg_order_value", 0):.2f}  (prev: ${prev_kpis.get("avg_order_value", 0):.2f})

FUNNEL (organic traffic):
  View Item events:   {funnel.get("view_item", "N/A"):,}
  Add to Cart events: {funnel.get("add_to_cart", "N/A"):,}
  ATC Rate:           {funnel.get("atc_rate_pct", "N/A")}%

TOP COLLECTIONS (organic):
{coll_lines}

TOP LANDING PAGES (organic):
{page_lines}

TECHNICAL AUDIT (latest crawl):
  Crawled pages:   {audit.get("crawled_urls", "N/A")}
  Total issues:    {audit.get("issue_count", "N/A")}
  Severities:      {audit.get("severities", {})}
  Avg readability: {read.get("avg_readability_score", "N/A")} ({read.get("rated_pages_count", 0)} pages)

ISSUES BY PAGE TYPE:
{type_lines}

TOP TECHNICAL ISSUES:
{issue_lines}"""

    from services.ai_utils import call_llm_with_fallback
    response = call_llm_with_fallback(
        model=settings.OPENAI_MODEL,
        max_tokens=2500,      # reduced from 4000 — 9 sections fit in ~2000 tokens
        temperature=0.3,      # was missing (default=1.0 = verbose); 0.3 = focused
        timeout=30,           # prevent indefinite hang
        messages=[
            {"role": "system", "content": _SEO_AI_SYSTEM_PROMPT},
            {"role": "user",   "content": user_content},
        ],
        response_format={"type": "json_object"},
        is_insights=True,
    )

    raw = response.choices[0].message.content.strip()
    if raw.startswith("```"):
        raw = raw.split("\n", 1)[1] if "\n" in raw else raw
        if raw.endswith("```"):
            raw = raw.rsplit("```", 1)[0]
        raw = raw.strip()

    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as e:
        raise RuntimeError(f"AI returned non-JSON: {e}. Body: {raw[:500]}")

    parsed["_meta"] = {
        "generated_at":  datetime.utcnow().isoformat() + "Z",
        "model":         response.model,
        "lookback_days": lookback_days,
        "crawl_date":    agg.get("audit_run", {}).get("completed_at"),
    }

    cache_set(cache_key, parsed, ttl=_SEO_AI_TTL_SECONDS)
    return parsed
