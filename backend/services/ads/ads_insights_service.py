"""
Ads AI Insights Service — generates 9 data-driven insights + health score.

Data pipeline:
  1. GA4 (9 parallel calls): KPIs, trend, channels, funnel, users, products, campaigns, countries
  2. SerpAPI (parallel with GA4): Google Trends fashion keywords
  3. OpenAI (gpt-4o-mini, 1 call): interprets all data → returns health score + 9 insights
  4. Redis cache: 10-minute TTL (same date range = instant response)

Credentials used:
  - GA4:     service_account.json (already connected)
  - OpenAI:  OPENAI_API_KEY in .env
  - SerpAPI: SERPAPI_KEY in .env
"""
from __future__ import annotations

import json
import requests
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta

from config import settings
from redis_cache import cache_get, cache_set
from services.ads_service import (
    fetch_paid_kpis,
    fetch_paid_daily_trend,
    fetch_paid_channels,
    fetch_paid_user_breakdown,
    fetch_paid_top_products,
    fetch_paid_campaigns,
    fetch_paid_funnel,
)


# ── OpenAI lazy init ─────────────────────────────────────────
_openai_client = None

def _get_openai():
    global _openai_client
    if _openai_client is None:
        try:
            from openai import OpenAI
            _openai_client = OpenAI(api_key=settings.OPENAI_API_KEY)
        except Exception as e:
            print(f"[Ads/Insights] OpenAI init failed: {e}")
    return _openai_client


# ── SerpAPI: Google Trends for fashion keywords ───────────────
_FASHION_KEYWORDS = ["formal dresses", "prom dresses", "women's fashion trends"]


def _fetch_fashion_trends() -> dict:
    """
    Fetch trending fashion search queries from SerpAPI Google Trends.
    Runs in parallel with GA4 fetches inside generate_ads_insights().
    Returns {"top": [...], "rising": [...]} or {} on failure.
    """
    if not settings.SERPAPI_KEY:
        return {}

    def _one_keyword(kw: str) -> dict:
        try:
            resp = requests.get(
                "https://serpapi.com/search.json",
                params={
                    "engine":    "google_trends",
                    "q":         kw,
                    "geo":       "US",
                    "hl":        "en",
                    "date":      "today 1-m",
                    "data_type": "RELATED_QUERIES",
                    "api_key":   settings.SERPAPI_KEY,
                },
                timeout=3,   # 3s cap — never blocks the OpenAI call
            )
            return resp.json()
        except Exception as e:
            print(f"[Ads/Insights] SerpAPI failed for '{kw}': {e}")
            return {}

    top: list[str]    = []
    rising: list[str] = []

    with ThreadPoolExecutor(max_workers=len(_FASHION_KEYWORDS)) as pool:
        futures = [pool.submit(_one_keyword, kw) for kw in _FASHION_KEYWORDS]
        for future in as_completed(futures):
            data    = future.result()
            related = data.get("related_queries") or {}
            for item in (related.get("top")    or [])[:5]:
                q = (item or {}).get("query", "")
                if q and q not in top:
                    top.append(q)
            for item in (related.get("rising") or [])[:5]:
                q = (item or {}).get("query", "")
                if q and q not in rising:
                    rising.append(q)

    print(f"[Ads/Insights] SerpAPI trends: {len(top)} top, {len(rising)} rising")
    return {"top": top[:10], "rising": rising[:10]}


# ── GA4 parallel data gathering ───────────────────────────────

def _gather_all_data(start_d: date, end_d: date) -> dict:
    """
    Fetch GA4 + SerpAPI data in parallel (11 workers simultaneously).
    Funnel is now included in the pool with sessions_top=0 — drop_off_pct
    values are accurate regardless of sessions_top. This removes the
    sequential funnel call that previously added ~400ms after the pool.
    """
    days = (end_d - start_d).days + 1
    prev_end_d   = start_d - timedelta(days=1)
    prev_start_d = prev_end_d - timedelta(days=days - 1)

    # Country data from audit service — lazy import avoids circular risk
    def _fetch_countries():
        try:
            from services.ads.ads_audit_service import fetch_all_campaigns_country_data
            _, breakdown = fetch_all_campaigns_country_data(start_d, end_d)
            return breakdown
        except Exception as e:
            print(f"[Ads/Insights] Country fetch failed: {e}")
            return {}

    # All 11 calls fire simultaneously — wall time = slowest single call
    with ThreadPoolExecutor(max_workers=11) as pool:
        f_curr     = pool.submit(fetch_paid_kpis,            start_d,      end_d)
        f_prev     = pool.submit(fetch_paid_kpis,            prev_start_d, prev_end_d)
        f_trend    = pool.submit(fetch_paid_daily_trend,     start_d,      end_d)
        f_channels = pool.submit(fetch_paid_channels,        start_d,      end_d)
        f_users    = pool.submit(fetch_paid_user_breakdown,  start_d,      end_d)
        f_products = pool.submit(fetch_paid_top_products,    start_d,      end_d, 10)
        f_campaigns= pool.submit(fetch_paid_campaigns,       start_d,      end_d, 20)
        f_funnel   = pool.submit(fetch_paid_funnel,          start_d,      end_d)
        f_trends   = pool.submit(_fetch_fashion_trends)
        f_countries= pool.submit(_fetch_countries)

    return {
        "kpi_curr":    f_curr.result(),
        "kpi_prev":    f_prev.result(),
        "trend":       f_trend.result(),
        "channels":    f_channels.result(),
        "users":       f_users.result(),
        "products":    f_products.result(),
        "campaigns":   f_campaigns.result(),
        "funnel":      f_funnel.result(),
        "countries":   f_countries.result(),
        "trends":      f_trends.result(),
        "days":        days,
        "prev_start":  prev_start_d.isoformat(),
        "prev_end":    prev_end_d.isoformat(),
    }


# ── Prompt builder ────────────────────────────────────────────

def _safe_div(a, b, default=0.0):
    return round(a / b, 2) if b else default


def _build_prompt(d: dict, start_d: date, end_d: date) -> str:
    curr    = d["kpi_curr"]
    prev    = d["kpi_prev"]
    trend   = d["trend"]
    channels= d["channels"]
    users   = d["users"]
    prods   = d["products"]
    camps   = d["campaigns"]
    funnel  = d["funnel"]
    countries = d["countries"]
    trends  = d["trends"]
    days    = d["days"]

    # ── KPI deltas ────────────────────────────────────────────
    def delta(curr_v, prev_v):
        if prev_v <= 0:
            return "N/A"
        pct = (curr_v - prev_v) / prev_v * 100
        sign = "+" if pct >= 0 else ""
        return f"{sign}{pct:.1f}%"

    rev_curr  = curr.get("revenue", 0)
    rev_prev  = prev.get("revenue", 0)
    ord_curr  = curr.get("transactions", 0)
    ord_prev  = prev.get("transactions", 0)
    ses_curr  = curr.get("sessions", 0)
    ses_prev  = prev.get("sessions", 0)
    cr_curr   = _safe_div(ord_curr, ses_curr / 100)
    cr_prev   = _safe_div(ord_prev, ses_prev / 100)
    aov_curr  = _safe_div(rev_curr, ord_curr)
    aov_prev  = _safe_div(rev_prev, ord_prev)

    ret_curr  = _safe_div(users.get("returning_users", 0), users.get("total_users", 1) / 100)
    eng_curr  = users.get("engagement_rate", 0)
    dur_curr  = users.get("avg_session_duration", 0)

    # ── Daily trend: last 7 vs first 7, day-of-week averages ─
    last7_rev  = round(sum(r["revenue"]  for r in trend[-7:])  / 7, 0) if len(trend) >= 7  else 0
    first7_rev = round(sum(r["revenue"]  for r in trend[:7])   / 7, 0) if len(trend) >= 7  else 0
    last7_ses  = round(sum(r["sessions"] for r in trend[-7:])  / 7, 0) if len(trend) >= 7  else 0
    first7_ses = round(sum(r["sessions"] for r in trend[:7])   / 7, 0) if len(trend) >= 7  else 0

    dow_rev: dict[str, list] = defaultdict(list)
    for row in trend:
        try:
            day_name = datetime.strptime(row["date"], "%Y-%m-%d").strftime("%a")
            dow_rev[day_name].append(row["revenue"])
        except Exception:
            pass
    _dow_order = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
    dow_str = "  ".join(
        f"{day_label}: ${sum(day_vals)/len(day_vals):.0f}"
        for day_label, day_vals in
        sorted(dow_rev.items(), key=lambda x: _dow_order.index(x[0]) if x[0] in _dow_order else 99)
    )

    # ── Channel efficiency (revenue per session) ─────────────
    total_ch_rev = sum(c.get("revenue", 0) for c in channels) or 1
    ch_lines = []
    for c in channels[:6]:
        rps = _safe_div(c.get("revenue", 0), c["sessions"])
        ch_lines.append(
            f'  {c["name"]}: ${c.get("revenue", 0):.0f} revenue, '
            f'{c["sessions"]} sessions, ${rps}/session, '
            f'{round(c.get("revenue",0)/total_ch_rev*100,1)}% of total'
        )

    # ── Funnel drop-offs ──────────────────────────────────────
    funnel_lines = []
    stages = funnel.get("stages", [])
    for i in range(1, len(stages)):
        prev_s = stages[i - 1]
        curr_s = stages[i]
        funnel_lines.append(
            f'  {prev_s["name"]} → {curr_s["name"]}: '
            f'{curr_s["drop_off_pct"]}% drop-off, {curr_s["count"]} reached'
        )

    # ── Products: ATC→purchase gap ────────────────────────────
    prod_lines = []
    for p in prods[:5]:
        atc = p.get("atc", 0)
        units = p.get("units", 0)
        # ATC→purchase rate: what % of people who added to cart actually bought
        purchase_rate = round(units / atc * 100, 1) if atc > 0 else 0.0
        prod_lines.append(
            f'  "{p["name"]}": ${p["revenue"]:.0f} rev, '
            f'{units} units, {p["atc_rate"]}% ATC rate, '
            f'{purchase_rate:.1f}% ATC→purchase rate'
        )

    # ── Campaigns: revenue per session ───────────────────────
    camp_enriched = []
    for c in camps[:15]:
        if c["sessions"] > 0:
            camp_enriched.append({
                "name":           c["name"],
                "revenue":        c["revenue"],
                "sessions":       c["sessions"],
                "rev_per_session": _safe_div(c["revenue"], c["sessions"]),
                "conv_rate":      _safe_div(c["transactions"], c["sessions"] / 100),
            })
    camp_enriched.sort(key=lambda x: x["rev_per_session"], reverse=True)

    camp_lines = []
    for c in camp_enriched[:10]:
        camp_lines.append(
            f'  "{c["name"]}": ${c["revenue"]:.0f} / {c["sessions"]} sessions '
            f'= ${c["rev_per_session"]}/session, {c["conv_rate"]:.2f}% conv'
        )

    zero_rev_count = sum(1 for c in camps if c.get("revenue", 0) < 0.01 and c.get("sessions", 0) > 100)

    # ── International traffic ─────────────────────────────────
    country_totals: dict[str, int] = defaultdict(int)
    for camp_countries in countries.values():
        for item in camp_countries:
            country_totals[item["country"]] += item["sessions"]
    top_countries = sorted(country_totals.items(), key=lambda x: x[1], reverse=True)[:5]
    intl_lines = [f"  {c}: {s} sessions" for c, s in top_countries]

    # ── SerpAPI trends ────────────────────────────────────────
    rising_str = ", ".join(trends.get("rising", [])[:8]) or "unavailable"
    top_str    = ", ".join(trends.get("top",    [])[:8]) or "unavailable"

    prompt = f"""You are a senior paid advertising analyst. Generate AI-powered insights for an ads dashboard.

PERIOD: {start_d} to {end_d} ({days} days)

PERFORMANCE vs prev {days} days:
  Revenue:         ${rev_curr:,.0f}  ({delta(rev_curr, rev_prev)})
  Orders:          {ord_curr}        ({delta(ord_curr, ord_prev)})
  Conversion Rate: {cr_curr:.2f}%   ({delta(cr_curr, cr_prev)})
  AOV:             ${aov_curr:.0f}   ({delta(aov_curr, aov_prev)})
  Sessions:        {ses_curr}        ({delta(ses_curr, ses_prev)})
  Returning Users: {ret_curr:.1f}%
  Engagement Rate: {eng_curr:.1f}%
  Avg Session:     {dur_curr:.0f}s

DAILY TREND:
  Last 7d avg:  ${last7_rev}/day revenue, {last7_ses} sessions/day
  First 7d avg: ${first7_rev}/day revenue, {first7_ses} sessions/day
  Day-of-week:  {dow_str}

CHANNEL EFFICIENCY:
{chr(10).join(ch_lines) or "  No channel data"}

FUNNEL DROP-OFFS:
{chr(10).join(funnel_lines) or "  No funnel data"}

TOP PRODUCTS:
{chr(10).join(prod_lines) or "  No product data"}

CAMPAIGNS (by revenue/session efficiency):
{chr(10).join(camp_lines) or "  No campaign data"}
  Campaigns with 100+ sessions but $0 revenue: {zero_rev_count}

INTERNATIONAL TRAFFIC (non-US):
{chr(10).join(intl_lines) or "  No international data"}

GOOGLE TRENDS (last 30 days):
  Rising searches: {rising_str}
  Top searches:    {top_str}

Return ONLY valid JSON with this schema:
{{
  "health_score": <integer 0-100>,
  "priority_actions": [<str>, <str>, <str>],
  "insights": [
    {{
      "id": <one of: performance_pulse|funnel_intelligence|channel_efficiency|audience_intelligence|product_intelligence|trend_intelligence|campaign_opportunity|international_opportunity|seasonal_intelligence>,
      "title": <str>,
      "icon": <one of: trending_up|filter|bar_chart_3|users|shopping_bag|activity|zap|globe|sparkles>,
      "narrative": <2-3 sentences with specific numbers from the data>,
      "key_stat": <concise stat e.g. "+18% revenue" or "71% drop-off">,
      "key_stat_type": <positive|negative|warning|neutral>,
      "data_points": [<str>, <str>],
      "action": <one specific actionable recommendation>
    }}
  ]
}}

Rules:
- Generate all 9 insights in this exact order: performance_pulse, funnel_intelligence, channel_efficiency, audience_intelligence, product_intelligence, trend_intelligence, campaign_opportunity, international_opportunity, seasonal_intelligence
- Each narrative must reference actual numbers from the data above
- health_score: start 100, subtract 15 if conv_rate < 0.5%, subtract 10 if biggest funnel drop > 70%, subtract 10 if one channel > 60% of revenue, subtract 15 if revenue declined vs prev period, subtract 5 per zero-revenue campaign up to 20 max
- priority_actions: top 3 specific actions with $ opportunity where possible, ordered by impact
- If data is missing for a card, still generate a narrative based on available data"""

    return prompt


# ── Main entry point ──────────────────────────────────────────

def generate_ads_insights(start_d: date, end_d: date) -> dict:
    """
    Generate 9 AI-powered insights + health score for the given date range.

    Flow:
      1. Redis cache check (10 min TTL)
      2. Parallel GA4 + SerpAPI data fetch
      3. Single OpenAI call
      4. Cache and return

    Returns structured dict with health_score, priority_actions, insights[].
    Graceful fallback: returns error dict if OpenAI fails.
    """
    cache_key = f"ads:insights:{start_d}:{end_d}"
    cached = cache_get(cache_key)
    if cached is not None:
        print(f"[Ads/Insights] Cache hit for {start_d}:{end_d}")
        return cached

    # Step 1: Gather all data in parallel
    data = _gather_all_data(start_d, end_d)

    # Step 2: Check credentials
    if not settings.OPENAI_API_KEY:
        return {
            "error": "OPENAI_API_KEY not configured",
            "date_range": {"start": start_d.isoformat(), "end": end_d.isoformat()},
        }

    # Step 3: Build prompt + call OpenAI
    prompt = _build_prompt(data, start_d, end_d)

    try:
        from services.ai_utils import call_llm_with_fallback
        resp = call_llm_with_fallback(
            model=settings.OPENAI_MODEL,
            messages=[{"role": "user", "content": prompt}],
            temperature=0.3,
            max_tokens=2000,   # reduced from 3000 — 9 insights fit in ~1800 tokens
            timeout=25,        # prevent indefinite hang
            response_format={"type": "json_object"},
            is_insights=True,
        )

        raw = (resp.choices[0].message.content or "{}").strip()
        if raw.startswith("```"):
            raw = raw.split("```")[1]
            if raw.startswith("json"):
                raw = raw[4:]

        result_data = json.loads(raw.strip())

        result = {
            "date_range":       {"start": start_d.isoformat(), "end": end_d.isoformat()},
            "generated_at":     datetime.utcnow().isoformat(),
            "health_score":     max(0, min(100, int(result_data.get("health_score", 50)))),
            "priority_actions": [str(a) for a in (result_data.get("priority_actions") or [])[:3]],
            "insights":         result_data.get("insights") or [],
            "data_sources":     (
                ["GA4", "OpenAI"]
                + (["SerpAPI"] if data.get("trends", {}).get("top") or data.get("trends", {}).get("rising") else [])
            ),
        }

        # Validate and sanitise each insight
        valid_ids = {
            "performance_pulse", "funnel_intelligence", "channel_efficiency",
            "audience_intelligence", "product_intelligence", "trend_intelligence",
            "campaign_opportunity", "international_opportunity", "seasonal_intelligence",
        }
        clean_insights = []
        for ins in result["insights"]:
            if not isinstance(ins, dict):
                continue
            clean_insights.append({
                "id":            str(ins.get("id", "unknown")),
                "title":         str(ins.get("title", "")),
                "icon":          str(ins.get("icon", "activity")),
                "narrative":     str(ins.get("narrative", "")),
                "key_stat":      str(ins.get("key_stat", "")),
                "key_stat_type": str(ins.get("key_stat_type", "neutral")),
                "data_points":   [str(p) for p in (ins.get("data_points") or [])[:2]],
                "action":        str(ins.get("action", "")),
            })
        result["insights"] = clean_insights

        cache_set(cache_key, result, ttl=600)
        print(f"[Ads/Insights] Generated {len(clean_insights)} insights → cached")
        return result

    except Exception as e:
        print(f"[Ads/Insights] generate_ads_insights failed: {e}")
        return {
            "error":      str(e),
            "date_range": {"start": start_d.isoformat(), "end": end_d.isoformat()},
        }
