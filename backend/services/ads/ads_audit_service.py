"""
Ads & Marketing Audit Service — analyzes campaigns from GA4 for ROAS,
conversions, tracking status, international targeting, and cross-references
them with the latest SEO sitemap crawl results from the SQLite database.
"""
from __future__ import annotations

import json
import sqlite3
import urllib.request
import re
import ssl
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, timedelta
from urllib.parse import urlparse

from redis_cache import cache_get, cache_set

# Redis key + TTL for the sitemap URL set.
# Shared across ALL worker processes — one fetch serves every worker.
_SITEMAP_REDIS_KEY = "ads:sitemap_urls"
_SITEMAP_TTL       = 3600  # 1 hour


def _fetch_sub_sitemap(loc: str, context) -> list[str]:
    """Fetch one sub-sitemap and return its <loc> URLs. Runs inside a thread pool."""
    try:
        req = urllib.request.Request(
            loc, headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"}
        )
        with urllib.request.urlopen(req, timeout=10.0, context=context) as resp:
            sub_xml = resp.read().decode("utf-8", errors="ignore")
        return re.findall(r"<loc>\s*(.*?)\s*</loc>", sub_xml, re.IGNORECASE)
    except Exception as e:
        print(f"[Ads/Audit] Failed to fetch sub-sitemap {loc}: {e}")
        return []


def get_all_sitemap_urls() -> set[str]:
    """
    Return the full set of sitemap URLs for thedressoutlet.com.

    Cache strategy (layered):
      1. Redis  — shared across all worker processes, TTL 1h.
                  One fetch serves every worker on every server.
      2. Fetch  — on cache miss: main sitemap + all sub-sitemaps
                  downloaded in parallel via ThreadPoolExecutor.

    Why Redis instead of module-level memory:
      - Module-level cache is per-process. With 4 uvicorn workers each
        process builds its own copy = 4 HTTP fetches instead of 1.
      - Redis is shared: one fetch, all workers read the same data.
      - Redis survives worker restarts; module memory does not.
      - Cache can be force-invalidated by deleting the key without
        restarting the server.
    """
    # ── 1. Redis cache check ─────────────────────────────────────────────
    cached = cache_get(_SITEMAP_REDIS_KEY)
    if cached is not None:
        # cache_get returns a list (JSON), convert back to set for O(1) lookups
        print(f"[Ads/Audit] Sitemap served from Redis ({len(cached)} URLs)")
        return set(cached)

    # ── 2. Cache miss — fetch from internet ─────────────────────────────
    urls: set[str] = set()
    try:
        context = ssl._create_unverified_context()
        req = urllib.request.Request(
            "https://www.thedressoutlet.com/sitemap.xml",
            headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"},
        )
        with urllib.request.urlopen(req, timeout=10.0, context=context) as response:
            xml_data = response.read().decode("utf-8", errors="ignore")

        locs             = re.findall(r"<loc>\s*(.*?)\s*</loc>", xml_data, re.IGNORECASE)
        sub_sitemap_urls = [loc.strip() for loc in locs if ".xml"     in loc]
        direct_urls      = [loc.strip() for loc in locs if ".xml" not in loc]

        # Direct page URLs listed in the root sitemap
        for u in direct_urls:
            urls.add(normalize_url(u))

        # All sub-sitemaps downloaded simultaneously
        if sub_sitemap_urls:
            with ThreadPoolExecutor(max_workers=min(len(sub_sitemap_urls), 8)) as pool:
                futures = {
                    pool.submit(_fetch_sub_sitemap, loc, context): loc
                    for loc in sub_sitemap_urls
                }
                for future in as_completed(futures):
                    for sub_loc in future.result():
                        urls.add(normalize_url(sub_loc.strip()))

        # ── 3. Store in Redis (set → list for JSON serialisation) ────────
        # If Redis is unavailable cache_set silently does nothing —
        # the next request will just re-fetch, which is safe.
        cache_set(_SITEMAP_REDIS_KEY, list(urls), ttl=_SITEMAP_TTL)
        print(
            f"[Ads/Audit] Fetched {len(urls)} sitemap URLs "
            f"({len(sub_sitemap_urls)} sub-sitemaps in parallel) → cached in Redis"
        )

    except Exception as e:
        print(f"[Ads/Audit] Error loading live sitemaps: {e}")
        return set()

    return urls

from config import settings
from services.ads_service import (
    fetch_paid_campaigns,
    fetch_campaign_landing_pages,
    fetch_ad_attributed_orders_by_campaign,
    GA4_AVAILABLE,
)
from services.ga4_service import _get_ga4_client, GA4_PROPERTY_ID

try:
    from google.analytics.data_v1beta.types import (
        RunReportRequest,
        DateRange,
        Dimension,
        Metric,
        FilterExpression,
        Filter,
    )
except ImportError:
    pass


def _date_range(start_d: date, end_d: date) -> DateRange:
    return DateRange(start_date=start_d.isoformat(), end_date=end_d.isoformat())


def _campaign_filter(campaign_name: str) -> FilterExpression:
    return FilterExpression(
        filter=Filter(
            field_name="sessionCampaignName",
            string_filter=Filter.StringFilter(
                value=campaign_name,
                match_type=Filter.StringFilter.MatchType.EXACT,
            ),
        )
    )


def normalize_url(url: str | None) -> str:
    """Normalize landing page and sitemap URLs for path matching."""
    if not url:
        return ""
    # Strip query parameters if any
    url_clean = url.split("?")[0]
    try:
        parsed = urlparse(url_clean)
        # If it is an absolute URL, get the path; otherwise use the string as-is
        path = parsed.path if parsed.netloc or url_clean.startswith(("http://", "https://")) else url_clean
    except Exception:
        path = url_clean

    if not path:
        path = "/"
    # Clean leading/trailing slashes and make lowercase
    path = "/" + path.strip("/")
    return path.lower()


def _safe_float(v) -> float:
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


def _safe_int(v) -> int:
    try:
        return int(float(v))
    except (TypeError, ValueError):
        return 0


def _norm_campaign_key(name: str | None) -> str:
    return re.sub(r"[^a-z0-9]+", "", (name or "").lower())


def _build_meta_campaign_metric_maps(start_d: date, end_d: date) -> tuple[dict[str, dict], dict[str, dict], dict[str, dict]]:
    """Return Meta campaign insight lookups keyed by lower name, normalized name, and campaign id."""
    by_name: dict[str, dict] = {}
    by_norm_name: dict[str, dict] = {}
    by_id: dict[str, dict] = {}
    try:
        from services.ads.meta_ads_service import get_overview, _norm_campaign_name

        overview = get_overview(start_d.isoformat(), end_d.isoformat())
        for campaign in overview.get("campaigns", []) or []:
            name = str(campaign.get("name") or "")
            campaign_id = str(campaign.get("id") or "")
            if name:
                by_name[name.lower()] = campaign
                by_norm_name[_norm_campaign_name(name)] = campaign
            if campaign_id:
                by_id[campaign_id] = campaign
    except Exception as e:
        print(f"[Ads/Audit] Failed to load Meta campaign insights in audit service: {e}")
    return by_name, by_norm_name, by_id


def _build_shopify_campaign_maps(shopify_attr: dict) -> tuple[dict[str, dict], dict[str, dict]]:
    by_name: dict[str, dict] = {}
    by_norm_name: dict[str, dict] = {}
    for name, campaign in (shopify_attr.get("campaigns") or {}).items():
        name_str = str(name or "")
        if not name_str:
            continue
        by_name[name_str.lower()] = campaign
        by_norm_name[_norm_campaign_key(name_str)] = campaign
    return by_name, by_norm_name


# ── OpenAI lazy init ─────────────────────────────────────────
_openai_client = None

def _get_openai():
    global _openai_client
    if _openai_client is None:
        try:
            from openai import OpenAI
            _openai_client = OpenAI(api_key=settings.OPENAI_API_KEY)
        except Exception as e:
            print(f"[Ads/Audit] OpenAI init failed: {e}")
    return _openai_client


def fetch_all_campaigns_countries(start_d: date, end_d: date) -> dict[str, list[str]]:
    """Query GA4 once to retrieve non-US countries driving sessions for all paid campaigns."""
    if not GA4_AVAILABLE:
        return {}
    try:
        from services.ads_service import PAID_CHANNELS
        client = _get_ga4_client()
        resp = client.run_report(
            RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[_date_range(start_d, end_d)],
                dimensions=[Dimension(name="sessionCampaignName"), Dimension(name="country")],
                metrics=[Metric(name="sessions")],
                dimension_filter=FilterExpression(
                    filter=Filter(
                        field_name="sessionDefaultChannelGroup",
                        in_list_filter=Filter.InListFilter(values=PAID_CHANNELS),
                    )
                ),
                limit=10000,
            )
        )
        mapping = {}
        for row in resp.rows or []:
            campaign = row.dimension_values[0].value
            country = row.dimension_values[1].value
            if campaign and country and country != "United States" and country != "(not set)":
                if campaign not in mapping:
                    mapping[campaign] = []
                mapping[campaign].append(country)
        return mapping
    except Exception as e:
        print(f"[Ads/Audit] Failed to batch fetch campaign countries: {e}")
        return {}


def fetch_all_campaigns_country_data(start_d: date, end_d: date) -> tuple[dict[str, list[str]], dict[str, list[dict]]]:
    """
    Single GA4 call that replaces BOTH fetch_all_campaigns_countries() AND
    fetch_all_campaigns_country_breakdown(). They queried identical dimensions/metrics
    so combining them removes one full GA4 round-trip.

    Returns a tuple:
      - countries_by_campaign:   {campaign: [country_name, ...]}          (used by hreflang check)
      - breakdown_by_campaign:   {campaign: [{country, sessions}, ...]}   (used by UI chart, top 5)
    Both exclude United States and (not set).
    """
    empty: tuple[dict, dict] = ({}, {})
    if not GA4_AVAILABLE:
        return empty
    try:
        from services.ads_service import PAID_CHANNELS
        client = _get_ga4_client()
        resp = client.run_report(
            RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[_date_range(start_d, end_d)],
                dimensions=[Dimension(name="sessionCampaignName"), Dimension(name="country")],
                metrics=[Metric(name="sessions")],
                dimension_filter=FilterExpression(
                    filter=Filter(
                        field_name="sessionDefaultChannelGroup",
                        in_list_filter=Filter.InListFilter(values=PAID_CHANNELS),
                    )
                ),
                limit=10000,
            )
        )

        # One pass builds both outputs
        raw: dict[str, dict[str, int]] = {}   # {campaign: {country: sessions}}
        for row in resp.rows or []:
            campaign = row.dimension_values[0].value
            country  = row.dimension_values[1].value
            sessions = _safe_int(row.metric_values[0].value)
            if not campaign or not country or country in ("United States", "(not set)"):
                continue
            if campaign not in raw:
                raw[campaign] = {}
            raw[campaign][country] = raw[campaign].get(country, 0) + sessions

        countries_by_campaign: dict[str, list[str]] = {}
        breakdown_by_campaign: dict[str, list[dict]] = {}
        for camp, country_sessions in raw.items():
            countries_by_campaign[camp] = list(country_sessions.keys())
            sorted_countries = sorted(
                [{"country": c, "sessions": s} for c, s in country_sessions.items()],
                key=lambda x: x["sessions"],
                reverse=True,
            )
            breakdown_by_campaign[camp] = sorted_countries[:5]

        print(f"[Ads/Audit] Country data fetched for {len(raw)} campaigns (single GA4 call)")
        return countries_by_campaign, breakdown_by_campaign
    except Exception as e:
        print(f"[Ads/Audit] Failed to fetch campaign country data: {e}")
        return empty


def fetch_all_landing_pages(start_d: date, end_d: date) -> dict[str, list[dict]]:
    """Fetch landing pages for all paid campaigns in a single query to avoid loop timeouts."""
    if not GA4_AVAILABLE:
        return {}
    try:
        from services.ads_service import PAID_CHANNELS
        client = _get_ga4_client()
        
        # Try with landingPagePlusQueryString first
        try:
            resp = client.run_report(
                RunReportRequest(
                    property=f"properties/{GA4_PROPERTY_ID}",
                    date_ranges=[_date_range(start_d, end_d)],
                    dimensions=[Dimension(name="sessionCampaignName"), Dimension(name="landingPagePlusQueryString")],
                    metrics=[
                        Metric(name="sessions"),
                        Metric(name="purchaseRevenue"),
                        Metric(name="transactions"),
                        Metric(name="bounceRate"),
                    ],
                    dimension_filter=FilterExpression(
                        filter=Filter(
                            field_name="sessionDefaultChannelGroup",
                            in_list_filter=Filter.InListFilter(values=PAID_CHANNELS),
                        )
                    ),
                    limit=10000,
                )
            )
        except Exception as e:
            print(f"[Ads/Audit] ⚠ batch landingPagePlusQueryString failed ({e}); retrying with landingPage")
            resp = client.run_report(
                RunReportRequest(
                    property=f"properties/{GA4_PROPERTY_ID}",
                    date_ranges=[_date_range(start_d, end_d)],
                    dimensions=[Dimension(name="sessionCampaignName"), Dimension(name="landingPage")],
                    metrics=[
                        Metric(name="sessions"),
                        Metric(name="purchaseRevenue"),
                        Metric(name="transactions"),
                        Metric(name="bounceRate"),
                    ],
                    dimension_filter=FilterExpression(
                        filter=Filter(
                            field_name="sessionDefaultChannelGroup",
                            in_list_filter=Filter.InListFilter(values=PAID_CHANNELS),
                        )
                    ),
                    limit=10000,
                )
            )
            
        mapping = {}
        for row in resp.rows or []:
            campaign = row.dimension_values[0].value or ""
            page = row.dimension_values[1].value or ""
            if not campaign or not page or page.lower() in ("(not set)", "(direct)"):
                continue
            
            mv = row.metric_values
            rec = {
                "landing_page": page,
                "sessions": _safe_int(mv[0].value),
                "revenue": _safe_float(mv[1].value) if len(mv) > 1 else 0.0,
                "transactions": _safe_int(mv[2].value) if len(mv) > 2 else 0,
                "bounce_rate": round(_safe_float(mv[3].value) * 100, 1) if len(mv) > 3 else 0.0,
            }
            if campaign not in mapping:
                mapping[campaign] = []
            mapping[campaign].append(rec)
            
        # Sort landing pages by revenue descending and limit to top 10 per campaign
        for campaign in mapping:
            mapping[campaign].sort(key=lambda x: x["revenue"], reverse=True)
            mapping[campaign] = mapping[campaign][:10]
            
        return mapping
    except Exception as e:
        print(f"[Ads/Audit] Failed to batch fetch landing pages: {e}")
        return {}


def check_campaign_landing_pages(landing_pages: list[str], domain: str = "thedressoutlet.com") -> dict[str, dict]:
    """
    Checks landing pages for 404 status and returns their status.
    Returns: {landing_page: {"is_404": bool, "status_code": int}}
    """
    import requests
    results = {}
    for page in landing_pages:
        url = page
        if url.startswith("/"):
            url = f"https://{domain}{url}"
        
        is_404 = False
        status_code = 200
        
        # Immediate path check
        if any(x in page.lower() for x in ["/404", "page-not-found", "pagenotfound"]):
            is_404 = True
            status_code = 404
        else:
            try:
                headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"}
                r = requests.head(url, headers=headers, timeout=2.0, allow_redirects=True)
                status_code = r.status_code
                if status_code == 404:
                    is_404 = True
                elif "/404" in r.url or "not-found" in r.url:
                    is_404 = True
                    status_code = 404
            except Exception:
                pass
        
        results[page] = {"is_404": is_404, "status_code": status_code}
    return results


def score_campaigns_content_quality(campaigns: list) -> dict:
    """
    Use OpenAI (gpt-4o-mini) to score ad-content quality & relevance for AI discovery.
    Makes ONE batch call covering all eligible campaigns (sessions >= 10).

    Returns: {campaign_name: {score: 0-10, label: str, issues: [str], recommendation: str}}
    Returns {} if OPENAI_API_KEY is missing or the call fails — never raises.
    """
    if not settings.OPENAI_API_KEY:
        return {}

    eligible = [c for c in campaigns if c.get("sessions", 0) >= 10]
    if not eligible:
        return {}

    eligible_sorted = sorted(eligible, key=lambda x: x.get("revenue", 0), reverse=True)[:20]

    campaign_lines = []
    for c in eligible_sorted:
        pages = c.get("landing_pages", [])[:3]
        pages_str = ", ".join(pages) if pages else "unknown"
        campaign_lines.append(
            f'- Campaign: "{c["name"]}" | Sessions: {c["sessions"]} | '
            f'Revenue: ${c.get("revenue", 0):.0f} | Conv Rate: {c.get("conversion_rate", 0):.2f}% | '
            f'Landing pages: {pages_str}'
        )

    prompt = (
        "You are an expert digital advertising analyst. Analyze these Google Ads campaigns "
        "and score each one for ad-content quality and landing page relevance.\n\n"
        "Campaigns:\n" + "\n".join(campaign_lines) + "\n\n"
        "For each campaign evaluate:\n"
        "1. Whether the campaign name suggests clear targeting intent\n"
        "2. Whether landing page URLs align with the campaign intent\n"
        "3. Content relevance for AI-powered ad discovery (Google AI optimisation)\n\n"
        "Respond ONLY with valid JSON:\n"
        "{\n"
        '  "campaign_name": {\n'
        '    "score": <integer 0-10>,\n'
        '    "label": <"Excellent"|"Good"|"Fair"|"Poor">,\n'
        '    "issues": [<string>, ...],\n'
        '    "recommendation": <string>\n'
        "  }, ...\n"
        "}\n\n"
        "Scoring: 8-10 Excellent, 6-7 Good, 4-5 Fair, 0-3 Poor. "
        "Max 2 issues per campaign. Use the exact campaign name as the JSON key."
    )

    try:
        from services.ai_utils import call_llm_with_fallback
        resp = call_llm_with_fallback(
            model=settings.OPENAI_MODEL,
            messages=[{"role": "user", "content": prompt}],
            temperature=0.2,
            max_tokens=1000,      # reduced from 1500 — sufficient for 20 campaigns
            timeout=25,           # prevent indefinite hang
            response_format={"type": "json_object"},
        )

        raw = (resp.choices[0].message.content or "{}").strip()
        if raw.startswith("```"):
            raw = raw.split("```")[1]
            if raw.startswith("json"):
                raw = raw[4:]

        data = json.loads(raw.strip())
        result = {}
        for name, val in data.items():
            if not isinstance(val, dict):
                continue
            result[name] = {
                "score":          max(0, min(10, int(val.get("score", 5)))),
                "label":          str(val.get("label", "Fair")),
                "issues":         [str(i) for i in (val.get("issues") or [])[:2]],
                "recommendation": str(val.get("recommendation", "")),
            }
        print(f"[Ads/Audit] AI content scores generated for {len(result)} campaigns")
        return result
    except Exception as e:
        print(f"[Ads/Audit] score_campaigns_content_quality failed: {e}")
        return {}


def generate_audit_ai_summary(summary: dict, campaigns: list) -> dict | None:
    """
    Use OpenAI (gpt-4o-mini) to produce an executive audit summary + health score.
    Makes ONE call with aggregate stats — never per-campaign.

    Returns: {health_score: 0-100, executive_summary: str, priority_actions: [str, str, str]}
    Returns None if OPENAI_API_KEY is missing or the call fails — never raises.
    """
    if not settings.OPENAI_API_KEY:
        return None

    total = summary.get("total_campaigns", 0)
    if total == 0:
        return None

    critical_count = sum(
        sum(1 for i in c.get("issues", []) if i.get("severity") == "critical")
        for c in campaigns
    )
    warning_count = sum(
        sum(1 for i in c.get("issues", []) if i.get("severity") == "warning")
        for c in campaigns
    )

    # Top 3 worst campaigns for context
    worst = sorted(campaigns, key=lambda x: (
        -sum(1 for i in x.get("issues", []) if i.get("severity") == "critical"),
        -sum(1 for i in x.get("issues", []) if i.get("severity") == "warning"),
    ))[:3]

    worst_lines = "\n".join(
        f'  - "{c["name"]}": Conv Rate {c.get("conversion_rate", 0):.2f}%, '
        f'Revenue ${c.get("revenue", 0):.0f}, '
        f'issues: {"; ".join(i["type"].replace("_", " ") for i in c.get("issues", [])[:2]) or "none"}'
        for c in worst
    ) or "  None"

    prompt = (
        "You are a senior paid advertising analyst. Generate a brief audit summary.\n\n"
        f"Audit Stats:\n"
        f"- Total campaigns audited: {total}\n"
        f"- Underperforming campaigns: {summary.get('underperforming_count', 0)}\n"
        f"- Missing conversion tracking: {summary.get('missing_tracking_count', 0)}\n"
        f"- International traffic gaps: {summary.get('international_issues_count', 0)}\n"
        f"- Total critical issues: {critical_count}\n"
        f"- Total warning issues: {warning_count}\n\n"
        f"Most problematic campaigns:\n{worst_lines}\n\n"
        "Respond ONLY with valid JSON:\n"
        '{"health_score": <integer 0-100>, '
        '"executive_summary": <2-3 sentence data-driven paragraph>, '
        '"priority_actions": [<action1>, <action2>, <action3>]}\n\n'
        "Health score: start 100, deduct 15 per critical issue, 5 per warning, min 0."
    )

    try:
        from services.ai_utils import call_llm_with_fallback
        resp = call_llm_with_fallback(
            model=settings.OPENAI_MODEL,
            messages=[{"role": "user", "content": prompt}],
            temperature=0.3,
            max_tokens=500,   # reduced from 600 — 3 priority actions + summary
            timeout=25,       # prevent indefinite hang
            response_format={"type": "json_object"},
            is_insights=True,
        )

        raw = (resp.choices[0].message.content or "{}").strip()
        if raw.startswith("```"):
            raw = raw.split("```")[1]
            if raw.startswith("json"):
                raw = raw[4:]

        data = json.loads(raw.strip())
        return {
            "health_score":       max(0, min(100, int(data.get("health_score", 50)))),
            "executive_summary":  str(data.get("executive_summary", "")),
            "priority_actions":   [str(a) for a in (data.get("priority_actions") or [])[:3]],
        }
    except Exception as e:
        print(f"[Ads/Audit] generate_audit_ai_summary failed: {e}")
        return None


def run_ads_audit(start_d: date, end_d: date) -> dict:
    """
    Perform a comprehensive marketing and SEO-alignment audit of all active campaigns.

    Checks (all real GA4 data — no fake spend or ROAS):
      1. Underperforming campaigns (conversion rate < 0.5%)
      2. Missing conversion tracking (sessions > 100, zero transactions)
      3. SEO + Ads Alignment (landing pages in sitemap, page issues)
      4. International Campaigns localization (hreflangs check for non-US traffic)

    Performance optimisations applied:
      - GA4 fetches run in parallel (ThreadPoolExecutor)
      - Country GA4 call merged into one (was two identical calls)
      - Sitemap fetched once before loop (not per-landing-page) with parallel sub-sitemaps
      - OpenAI calls run in parallel
      - Full result cached in Redis for 10 min (same date range = instant response)
    """
    from redis_cache import cache_get, cache_set

    # ── Redis cache check ────────────────────────────────────────────────────
    cache_key = f"ads_audit:v2:{start_d}:{end_d}"
    cached = cache_get(cache_key)
    if cached is not None:
        print(f"[Ads/Audit] Returning cached result for {start_d}:{end_d}")
        return cached

    # ── GA4 + sitemap ALL parallel (max_workers=4) ───────────────────────────
    # Sitemap now runs alongside GA4 calls instead of blocking sequentially
    # after the pool exits — eliminates the 200ms–10,000ms serial gap.
    with ThreadPoolExecutor(max_workers=4) as pool:
        f_campaigns  = pool.submit(fetch_paid_campaigns, start_d, end_d, 50)
        f_landings   = pool.submit(fetch_all_landing_pages, start_d, end_d)
        f_countries  = pool.submit(fetch_all_campaigns_country_data, start_d, end_d)
        f_sitemap    = pool.submit(get_all_sitemap_urls)   # ← now parallel with GA4

    campaigns_list    = f_campaigns.result()
    all_landing_pages = f_landings.result()
    all_campaigns_countries, all_country_breakdown = f_countries.result()
    live_sitemap_urls = f_sitemap.result()   # ready by the time GA4 is done

    # 2. Get latest completed SEO run details
    latest_run_id = None
    seo_pages = {}
    seo_issues = {}

    try:
        conn = sqlite3.connect(settings.DB_PATH)
        conn.row_factory = sqlite3.Row
        
        # Get latest completed run
        run_row = conn.execute(
            "SELECT id FROM seo_audit_runs WHERE status='completed' ORDER BY id DESC LIMIT 1"
        ).fetchone()
        
        if run_row:
            latest_run_id = run_row["id"]
            
            # Fetch page results
            pages = conn.execute(
                """
                SELECT url, title, meta_description, canonical, hreflangs, word_count, readability_score
                FROM seo_audit_page_results WHERE run_id = ?
                """,
                (latest_run_id,),
            ).fetchall()
            
            for p in pages:
                norm_url = normalize_url(p["url"])
                seo_pages[norm_url] = dict(p)
                
            # Fetch technical issues
            issues = conn.execute(
                """
                SELECT url, issue_type, severity, description, recommendation
                FROM seo_audit_issues WHERE run_id = ?
                """,
                (latest_run_id,),
            ).fetchall()
            
            for i in issues:
                norm_url = normalize_url(i["url"])
                if norm_url not in seo_issues:
                    seo_issues[norm_url] = []
                seo_issues[norm_url].append(dict(i))
                
        conn.close()
    except Exception as e:
        print(f"[Ads/Audit] Failed to fetch SEO crawl results from database: {e}")

    meta_status_map = {}
    meta_account_id = ""
    try:
        from services.ads.meta_ads_service import _fetch_campaign_statuses_and_budgets, _account_id
        meta_status_map = _fetch_campaign_statuses_and_budgets()
        meta_account_id = _account_id().replace("act_", "")
    except Exception as e:
        print(f"[Ads/Audit] Failed to load Meta statuses in audit service: {e}")
    meta_by_name, meta_by_norm_name, meta_by_id = _build_meta_campaign_metric_maps(start_d, end_d)

    shopify_attr = {"campaigns": {}, "paid_without_campaign": {}, "daily_stats": {}}
    try:
        shopify_attr = fetch_ad_attributed_orders_by_campaign(start_d, end_d)
    except Exception as e:
        print(f"[Ads/Audit] Failed to load Shopify campaign attribution: {e}")
    shopify_by_name, shopify_by_norm_name = _build_shopify_campaign_maps(shopify_attr)

    audited_campaigns = []
    summary = {
        "total_campaigns": len(campaigns_list),
        "underperforming_count": 0,
        "missing_tracking_count": 0,
        "missing_ga4_tracking_count": 0,
        "seo_misalignment_count": 0,
        "international_issues_count": 0,
        "international_campaigns_count": 0,
        # New summary counters
        "zero_purchases_count": 0,
        "low_roas_count": 0,
        "high_cpc_count": 0,
        "low_ctr_count": 0,
        "single_adset_risk_count": 0,
        "health_score": 100,
    }

    for c in campaigns_list:
        camp_name = c["name"]
        camp_name_lower = camp_name.lower()
        meta_info = meta_by_name.get(camp_name_lower) or meta_by_id.get(camp_name)
        if not meta_info:
            try:
                from services.ads.meta_ads_service import _norm_campaign_name
                norm_c = _norm_campaign_name(camp_name)
                meta_info = meta_by_norm_name.get(norm_c)
            except Exception:
                pass
        meta_status_info = meta_status_map.get(camp_name_lower)
        if not meta_status_info and meta_info:
            meta_id = str(meta_info.get("id") or "")
            meta_name = str(meta_info.get("name") or "")
            meta_status_info = meta_status_map.get(meta_name.lower())
            if not meta_status_info and meta_id:
                meta_status_info = next((v for v in meta_status_map.values() if str(v.get("id") or "") == meta_id), None)
        if not meta_info:
            meta_info = meta_status_info
        camp_id = meta_info.get("id", "") if meta_info else ""
        sessions = c["sessions"]
        revenue = c["revenue"]
        transactions = c["transactions"]

        conv_rate = round(transactions / sessions * 100, 2) if sessions > 0 else 0.0

        camp_issues = []

        # Pull Meta-level campaign metrics from Meta insights, falling back to status metadata.
        meta_spend   = _safe_float(meta_info.get("spend", 0))       if meta_info else 0.0
        meta_roas    = _safe_float(meta_info.get("roas", 0))         if meta_info else 0.0
        meta_purchases = _safe_int(meta_info.get("purchases", 0))   if meta_info else 0
        meta_purchase_value = _safe_float(meta_info.get("purchase_value", 0)) if meta_info else 0.0
        if not meta_roas and meta_spend > 0 and meta_purchase_value > 0:
            meta_roas = round(meta_purchase_value / meta_spend, 2)
        meta_clicks  = _safe_int(meta_info.get("clicks", 0))         if meta_info else 0
        meta_impressions = _safe_int(meta_info.get("impressions", 0)) if meta_info else 0
        meta_cpc     = _safe_float(meta_info.get("cpc", 0))          if meta_info else 0.0
        meta_ctr     = _safe_float(meta_info.get("ctr", 0))          if meta_info else 0.0
        meta_frequency = _safe_float(meta_info.get("frequency", 0)) if meta_info else 0.0
        meta_adset_count = _safe_int(meta_info.get("adset_count", 0)) if meta_info else 0

        shopify_info = shopify_by_name.get(camp_name_lower) or shopify_by_norm_name.get(_norm_campaign_key(camp_name)) or {}
        new_customers = _safe_int(shopify_info.get("new_orders", 0))
        new_customer_revenue = _safe_float(shopify_info.get("new_revenue", 0))
        returning_customers = _safe_int(shopify_info.get("returning_orders", 0))
        returning_customer_revenue = _safe_float(shopify_info.get("returning_revenue", 0))
        total_shopify_customers = new_customers + returning_customers
        cac = round(meta_spend / new_customers, 2) if new_customers > 0 and meta_spend > 0 else 0.0
        nc_roas = round(new_customer_revenue / meta_spend, 2) if meta_spend > 0 else 0.0
        new_customer_rate = round((new_customers / total_shopify_customers) * 100, 2) if total_shopify_customers > 0 else 0.0

        # -- Check 1: Underperforming Campaigns (conv rate only — no spend dependency) --
        # Skip if sessions > 100 and transactions == 0 — that case is more precisely
        # covered by Check 2 (missing_tracking critical). Avoid double-flagging.
        is_zero_conversion = sessions > 100 and transactions == 0
        if sessions > 50 and conv_rate < 0.5 and not is_zero_conversion:
            camp_issues.append({
                "type": "underperforming",
                "severity": "warning",
                "category": "performance",
                "description": f"Low Conversion Rate: Only {conv_rate:.2f}% of paid sessions converted to sales (Target > 0.5%)",
                "recommendation": "Improve landing page load speed, simplify checkout, or verify ad relevance to search intent.",
            })
            summary["underperforming_count"] += 1

        # -- Check 2: Missing Conversion Tracking --
        if is_zero_conversion:
            camp_issues.append({
                "type": "missing_tracking",
                "severity": "critical",
                "category": "tracking",
                "description": "Potential Broken Pixel: Campaign generated 100+ clicks but 0 transactions were recorded",
                "recommendation": "Verify GA4 tracking tags, GTM configurations, and checkout checkout-funnel scripts.",
            })
            summary["missing_tracking_count"] += 1

        # -- Check NEW: Zero GA4 Sessions Gap (Meta spend but zero GA4 sessions tracked) --
        if meta_spend > 50 and sessions == 0:
            camp_issues.append({
                "type": "missing_ga4_tracking",
                "severity": "critical",
                "category": "tracking",
                "description": f"Zero GA4 Sessions: Meta recorded ${meta_spend:.0f} in spend for this campaign, but 0 user sessions were tracked in GA4.",
                "recommendation": "Verify that your Meta Ad URLs contain correct UTM parameters, and make sure the GA4/GTM tracking tags are installed on the landing page.",
            })
            summary["missing_ga4_tracking_count"] += 1

        # -- Check NEW-A: Zero Meta Purchases with Active Spend --
        if meta_spend > 50 and meta_purchases == 0 and sessions > 0:
            camp_issues.append({
                "type": "zero_purchases",
                "severity": "critical",
                "category": "performance",
                "description": f"Zero Purchases Reported: Meta recorded ${meta_spend:.0f} in spend for this campaign but 0 purchase events. Budget is being fully wasted.",
                "recommendation": "Audit your Meta Pixel purchase event setup, check audience targeting, and review landing page relevance. Pause immediately if budget is significant.",
            })
            summary["zero_purchases_count"] += 1

        # -- Check NEW-B: Low ROAS Below Break-even --
        if meta_spend > 100 and 0 < meta_roas < 1.5:
            camp_issues.append({
                "type": "low_roas",
                "severity": "critical" if meta_roas < 1.0 else "warning",
                "category": "performance",
                "description": f"ROAS Below Break-even: Meta ROAS is {meta_roas:.2f}x (spend ${meta_spend:.0f}). Profitable threshold is typically 1.5x minimum.",
                "recommendation": "Review ad creative relevance, audience targeting, and landing page conversion rate. Consider reallocating budget to higher-ROAS campaigns.",
            })
            summary["low_roas_count"] = summary.get("low_roas_count", 0) + 1

        # -- Check NEW-C: High CPC Alert --
        if meta_cpc > 3.0 and meta_clicks > 50:
            camp_issues.append({
                "type": "high_cpc",
                "severity": "warning",
                "category": "budget",
                "description": f"High Cost Per Click: CPC is ${meta_cpc:.2f} (threshold $3.00). You are overpaying per click vs. account benchmarks.",
                "recommendation": "Narrow audience targeting, improve ad relevance score, or adjust bidding strategy to manual CPC or target CPA.",
            })
            summary["high_cpc_count"] = summary.get("high_cpc_count", 0) + 1

        # -- Check NEW-D: Low CTR Alert --
        if meta_impressions > 5000 and meta_ctr < 0.5:
            camp_issues.append({
                "type": "low_ctr",
                "severity": "warning",
                "category": "creative",
                "description": f"Low Click-Through Rate: CTR is {meta_ctr:.2f}% across {meta_impressions:,} impressions. Creative is not compelling enough to drive clicks.",
                "recommendation": "A/B test new ad creative, headlines, and thumbnail images. Consider refreshing copy or using UGC-style video.",
            })
            summary["low_ctr_count"] = summary.get("low_ctr_count", 0) + 1

        # -- Check NEW-E: Single Ad Set Risk --
        if meta_adset_count == 1 and meta_spend > 100:
            camp_issues.append({
                "type": "single_adset_risk",
                "severity": "info",
                "category": "structure",
                "description": f"Single Ad Set Risk: This campaign is running with only 1 active ad set and ${meta_spend:.0f} in spend. There is no fallback if this ad set underperforms.",
                "recommendation": "Create at least 2 ad sets with different audience targeting or placements to enable performance comparison and reduce single-point-of-failure risk.",
            })
            summary["single_adset_risk_count"] = summary.get("single_adset_risk_count", 0) + 1

        # Get landing pages and international breakdown from batch mappings
        landing_pages = all_landing_pages.get(camp_name, [])
        international_breakdown = all_country_breakdown.get(camp_name, [])

        # Keep track if we flagged alignment/intl per campaign to increment summary count only once
        campaign_had_alignment_issue = False
        campaign_had_intl_issue = False

        for lp in landing_pages:
            lp_url = lp["landing_page"]
            norm_lp = normalize_url(lp_url)

            # Skip utility pages (checkout, cart, account, search) — not in sitemaps by design
            lower_lp = lp_url.lower()
            if any(x in lower_lp for x in ["/checkouts/", "/cart", "/account", "/search"]):
                continue

            # -- Check 4: SEO + Ads Alignment --
            # live_sitemap_urls already fetched once before this loop (Fix 3)
            # Match directly against live sitemap to avoid DB crawl limit (100 page ceiling) false positives
            if live_sitemap_urls and norm_lp not in live_sitemap_urls:
                camp_issues.append({
                    "type": "seo_misalignment",
                    "severity": "warning",
                    "category": "tracking",
                    "description": f"Orphan Landing Page: Destination '{lp_url}' is not indexed in your sitemap",
                    "recommendation": "Add this landing page to your sitemap.xml to help Google index it, reinforcing paid search.",
                    "url": lp_url,
                })
                campaign_had_alignment_issue = True
            elif latest_run_id and norm_lp in seo_pages:
                # If page is indexed AND we crawled it in latest run, check for technical errors
                p_issues = seo_issues.get(norm_lp, [])
                for pi in p_issues:
                    camp_issues.append({
                        "type": "seo_misalignment",
                        "severity": pi["severity"],
                        "category": "tracking",
                        "description": f"Landing Page Error: '{pi['description']}' found on landing page '{lp_url}'",
                        "recommendation": f"Resolve the page error immediately: {pi['recommendation']}",
                        "url": lp_url,
                    })
                    campaign_had_alignment_issue = True

            # -- Check 5: International Campaigns & Localization --
            # Get countries from batch mapping
            non_us_countries = all_campaigns_countries.get(camp_name, [])
            if non_us_countries and latest_run_id and norm_lp in seo_pages:
                page_rec = seo_pages[norm_lp]
                has_hreflang = False
                if page_rec.get("hreflangs"):
                    try:
                        h_list = json.loads(page_rec["hreflangs"])
                        if isinstance(h_list, list) and len(h_list) > 0:
                            has_hreflang = True
                    except Exception:
                        pass
                
                if not has_hreflang:
                    countries_str = ", ".join(non_us_countries[:3])
                    if len(non_us_countries) > 3:
                        countries_str += f" (+{len(non_us_countries)-3} more)"
                    camp_issues.append({
                        "type": "localization_missing",
                        "severity": "warning",
                        "category": "tracking",
                        "description": f"Missing Localization: Campaign driving traffic from {countries_str} but landing page has no hreflang tags",
                        "recommendation": "Add hreflang tags to the page header so international visitors are directed to localized content.",
                        "url": lp_url,
                    })
                    campaign_had_intl_issue = True

        if campaign_had_alignment_issue:
            summary["seo_misalignment_count"] += 1
        if campaign_had_intl_issue:
            summary["international_issues_count"] += 1
        if international_breakdown:
            summary["international_campaigns_count"] += 1

        audited_campaigns.append({
            "name":                   camp_name,
            "id":                     camp_id,
            "account_id":             meta_account_id,
            "sessions":               sessions,
            "revenue":                revenue,
            "transactions":           transactions,
            "conversion_rate":        conv_rate,
            "issues":                 camp_issues,
            "landing_pages":          [lp["landing_page"] for lp in landing_pages],
            "international_breakdown": international_breakdown,
            "ai_content_score":       None,  # populated after loop
            # Meta metrics surfaced from status map
            "meta_spend":             meta_spend,
            "meta_roas":              meta_roas,
            "meta_purchases":         meta_purchases,
            "meta_purchase_value":    meta_purchase_value,
            "meta_clicks":            meta_clicks,
            "meta_impressions":       meta_impressions,
            "meta_cpc":               meta_cpc,
            "meta_ctr":               meta_ctr,
            "meta_frequency":         meta_frequency,
            "new_customers":          new_customers,
            "new_customer_revenue":   round(new_customer_revenue, 2),
            "returning_customers":    returning_customers,
            "returning_customer_revenue": round(returning_customer_revenue, 2),
            "cac":                    cac,
            "nc_roas":                nc_roas,
            "new_customer_rate":      new_customer_rate,
            "shopify_attribution":    shopify_info,
        })

    # Sort campaigns by severity of issues: critical count first, then warning count, then revenue desc
    def sort_key(x):
        crits = sum(1 for i in x["issues"] if i["severity"] == "critical")
        warns = sum(1 for i in x["issues"] if i["severity"] == "warning")
        return (-crits, -warns, -x["revenue"])

    audited_campaigns.sort(key=sort_key)

    # ── Deterministic health score (no AI needed) ────────────────────────
    total_critical = sum(
        sum(1 for i in c["issues"] if i.get("severity") == "critical")
        for c in audited_campaigns
    )
    total_warning = sum(
        sum(1 for i in c["issues"] if i.get("severity") == "warning")
        for c in audited_campaigns
    )
    raw_score = 100 - (total_critical * 12) - (total_warning * 4)
    summary["health_score"] = max(0, min(100, raw_score))

    # ── Fix 4: Both OpenAI calls run in parallel ─────────────────────────
    with ThreadPoolExecutor(max_workers=2) as pool:
        f_scores  = pool.submit(score_campaigns_content_quality, audited_campaigns)
        f_summary = pool.submit(generate_audit_ai_summary, summary, audited_campaigns)
        content_scores = f_scores.result()
        ai_summary     = f_summary.result()

    for c in audited_campaigns:
        c["ai_content_score"] = content_scores.get(c["name"])

    meta_daily = {}
    try:
        from services.ads.meta_ads_service import get_daily_trend
        meta_trend = get_daily_trend(start_d.isoformat(), end_d.isoformat())
        meta_daily = {entry.get("date"): entry for entry in meta_trend.get("series", []) if entry.get("date")}
    except Exception as e:
        print(f"[Ads/Audit] Failed to load Meta daily trend for customer acquisition: {e}")

    customer_acquisition_trend = []
    d = start_d
    while d <= end_d:
        ds = d.isoformat()
        shopify_day = (shopify_attr.get("daily_stats") or {}).get(ds, {})
        meta_day = meta_daily.get(ds, {})
        spend = _safe_float(meta_day.get("spend", 0))
        day_new_customers = _safe_int(shopify_day.get("new_orders", 0))
        day_new_revenue = _safe_float(shopify_day.get("new_revenue", 0))
        day_returning_customers = _safe_int(shopify_day.get("returning_orders", 0))
        day_returning_revenue = _safe_float(shopify_day.get("returning_revenue", 0))
        day_total_customers = day_new_customers + day_returning_customers
        customer_acquisition_trend.append({
            "date": ds,
            "meta_spend": round(spend, 2),
            "new_customers": day_new_customers,
            "new_customer_revenue": round(day_new_revenue, 2),
            "returning_customers": day_returning_customers,
            "returning_customer_revenue": round(day_returning_revenue, 2),
            "cac": round(spend / day_new_customers, 2) if day_new_customers > 0 and spend > 0 else 0.0,
            "nc_roas": round(day_new_revenue / spend, 2) if spend > 0 else 0.0,
            "new_customer_rate": round((day_new_customers / day_total_customers) * 100, 2) if day_total_customers > 0 else 0.0,
        })
        d += timedelta(days=1)

    total_ca_spend = sum(entry["meta_spend"] for entry in customer_acquisition_trend)
    total_new_customers = sum(entry["new_customers"] for entry in customer_acquisition_trend)
    total_new_customer_revenue = sum(entry["new_customer_revenue"] for entry in customer_acquisition_trend)
    total_returning_customers = sum(entry["returning_customers"] for entry in customer_acquisition_trend)
    total_returning_customer_revenue = sum(entry["returning_customer_revenue"] for entry in customer_acquisition_trend)
    total_ca_customers = total_new_customers + total_returning_customers
    customer_acquisition = {
        "summary": {
            "total_spend": round(total_ca_spend, 2),
            "total_new_customers": total_new_customers,
            "total_new_customer_revenue": round(total_new_customer_revenue, 2),
            "total_returning_customers": total_returning_customers,
            "total_returning_customer_revenue": round(total_returning_customer_revenue, 2),
            "cac": round(total_ca_spend / total_new_customers, 2) if total_new_customers > 0 and total_ca_spend > 0 else 0.0,
            "nc_roas": round(total_new_customer_revenue / total_ca_spend, 2) if total_ca_spend > 0 else 0.0,
            "new_customer_rate": round((total_new_customers / total_ca_customers) * 100, 2) if total_ca_customers > 0 else 0.0,
        },
        "trend": customer_acquisition_trend,
    }

    result = {
        "seo_audit_run_id": latest_run_id,
        "summary": summary,
        "campaigns": audited_campaigns,
        "customer_acquisition": customer_acquisition,
        "shopify_paid_without_campaign": shopify_attr.get("paid_without_campaign", {}),
        "ai_summary": ai_summary,
    }

    # ── Fix 5: Cache full result in Redis for 10 minutes ─────────────────
    cache_set(cache_key, result, ttl=600)

    return result
