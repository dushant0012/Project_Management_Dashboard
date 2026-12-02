"""
AI-generated blog topic ideas, driven by live Google Trends data via SerpAPI
and OpenAI GPT-4o for the actual generation.
"""
import json
import re
from datetime import date
from typing import Any
import requests
from config import settings
from services.llm_fallback import chat_completion_with_fallback, is_llm_configured

try:
    import openai
    OPENAI_AVAILABLE = True
except ImportError:
    OPENAI_AVAILABLE = False


# Seed keywords for Google Trends queries — drives "what's hot" discovery
_TREND_KEYWORDS = [
    "prom dresses",
    "evening gowns",
    "bridal fashion",
    "wedding guest dresses",
    "formal gowns",
    "celebrity red carpet dresses",
    "met gala dresses",
    "celebrity gowns",
    "oscars fashion",
    "cannes red carpet fashion",
    "viral tiktok dresses",
]

# Only keep trend queries that contain at least one of these fashion-relevant tokens.
# This prevents Google Trends from injecting unrelated topics (cars, resorts, etc.)
_FASHION_FILTER_TOKENS = {
    "dress", "dresses", "gown", "gowns", "fashion", "style", "outfit",
    "bridal", "bride", "wedding", "prom", "formal", "evening",
    "red carpet", "celebrity", "runway", "couture", "chic", "elegant",
    "lace", "satin", "silk", "tulle", "sequin", "floral", "midi",
    "maxi", "mini", "cocktail", "ball", "a-line", "bodycon", "wrap",
    "bridesmaid", "quinceanera", "quinceañera", "homecoming", "gala",
    "tuxedo", "suit", "blazer", "skirt", "blouse", "jumpsuit", "romper",
    "apparel", "clothing", "wear", "trend", "look",
}

# Terms that immediately disqualify a query as off-topic
_OFFOPIC_TOKENS = {
    "car", "cars", "truck", "suv", "vehicle", "resort", "resorts",
    "hotel", "hotels", "travel", "vacation", "cruise", "flight",
    "real estate", "mortgage", "loan", "crypto", "bitcoin",
    "phone", "laptop", "gaming", "software", "app",
    "restaurant", "food", "recipe", "diet", "fitness", "gym",
    "makeup", "skincare", "beauty", "haircut", "nail",
}


def _is_fashion_relevant(query: str) -> bool:
    """Return True only if the query is clearly fashion/dress-related."""
    ql = query.lower()
    # Immediately reject if it contains an off-topic term
    if any(t in ql for t in _OFFOPIC_TOKENS):
        return False
    # Accept if it contains at least one fashion token
    return any(t in ql for t in _FASHION_FILTER_TOKENS)


def _fetch_google_trends(keywords: list[str] | None = None) -> tuple[list[str], list[str], list[dict]]:
    """
    Query SerpAPI for related-queries data for each seed keyword.
    Optional keywords param overrides the default _TREND_KEYWORDS.
    Returns (top_queries, rising_queries, sources).
    """
    api_key = settings.SERPAPI_KEY
    if not api_key:
        raise RuntimeError(
            "SERPAPI_KEY not set in .env. Sign up at https://serpapi.com/"
        )

    top: set[str] = set()
    rising: set[str] = set()
    sources: list[dict] = []
    seed_list = keywords or _TREND_KEYWORDS

    for keyword in seed_list:
        try:
            resp = requests.get(
                "https://serpapi.com/search.json",
                params={
                    "engine": "google_trends",
                    "q": keyword,
                    "geo": "US",
                    "hl": "en",
                    "date": "today 1-m",
                    "data_type": "RELATED_QUERIES",
                    "api_key": api_key,
                },
                timeout=15,
            )
            data = resp.json()
        except Exception as e:
            print(f"[blog_topics] SerpAPI fetch failed for '{keyword}': {e}")
            continue

        related = data.get("related_queries", {}) or {}
        for item in related.get("top", []) or []:
            q = (item or {}).get("query")
            if q:
                top.add(q)
        for item in related.get("rising", []) or []:
            q = (item or {}).get("query")
            if q:
                rising.add(q)

        sources.append({
            "keyword": keyword,
            "google_trends_url": (data.get("search_metadata") or {}).get("google_trends_url"),
        })

    # Filter 1: Remove outdated year tags from previous years
    current_year = date.today().year
    blocked_years = {str(y) for y in range(2020, current_year)}
    blocked_terms = blocked_years | {"old", "retro", "vintage"}

    def _ok(q: str) -> bool:
        ql = q.lower()
        return not any(t in ql for t in blocked_terms)

    # Filter 2: Keep only fashion-relevant queries (removes cars, resorts, etc.)
    top_list = [q for q in top if _ok(q) and _is_fashion_relevant(q)][:25]
    rising_list = [q for q in rising if _ok(q) and _is_fashion_relevant(q)][:25]
    return top_list, rising_list, sources


_SYSTEM_PROMPT = """You are an elite celebrity-fashion trend strategist for thedressoutlet.com — an e-commerce store that ONLY sells women's dresses: prom dresses, evening gowns, bridal, formal, and wedding-guest dresses.

You specialize in: celebrity fashion, red-carpet gowns, prom-dress trends, bridal fashion, luxury eveningwear, and viral TikTok dress aesthetics.

You MUST:
- Use the supplied Google Trends data as your primary signal
- Prioritize rising celebrity-inspired dress and gown searches
- Generate highly clickable, SEO-optimized blog topics STRICTLY about dresses, gowns, or women's formalwear
- Generate commercially valuable content that drives shoppers to buy dresses
- Avoid outdated year tags or vintage/retro framings unless they map to a current revival trend
- Return ONLY valid JSON — no markdown fences, no preamble

ABSOLUTELY FORBIDDEN — never generate topics about:
- Cars, resorts, hotels, travel, vacation
- Makeup, skincare, haircare, nail art
- Food, fitness, diet, lifestyle
- Technology, phones, apps
- Men's fashion, casual streetwear, sneakers
- Anything not directly related to women's dresses or formal/bridal wear"""


def generate_blog_topics(
    custom_prompt: str | None = None,
    count: int = 5,
    custom_keywords: list[str] | None = None,
    trend_queries: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """
    Pipeline:
      1. Use imported trend_queries when provided, otherwise hit SerpAPI for
         Google Trends related queries (top + rising)
      2. Filter outdated year tags
      3. Pass trend context to OpenAI for high-quality blog topic ideas
      4. Persist topics to blog_topics table
      5. Return topics + trend metadata
    """
    if not OPENAI_AVAILABLE:
        raise RuntimeError(
            "openai package not installed. Run: pip install openai"
        )
    if not is_llm_configured():
        raise RuntimeError(
            "OPENAI_API_KEY and DEEPSEEK_API_KEY are not set in .env."
        )
    imported_trends = []
    if trend_queries:
        seen_queries = set()
        for item in trend_queries:
            query = str((item or {}).get("query") or "").strip()
            if not query:
                continue
            key = query.lower()
            if key in seen_queries:
                continue
            try:
                increase = float((item or {}).get("increase") or 0)
            except (TypeError, ValueError):
                increase = 0
            seen_queries.add(key)
            imported_trends.append({"query": query, "increase": increase})
        imported_trends.sort(key=lambda x: x["increase"], reverse=True)
        imported_trends = imported_trends[:25]

    max_topics = 10 if (custom_keywords or imported_trends) else 5
    count = max(1, min(int(count or max_topics), max_topics))

    if imported_trends:
        top_queries = [item["query"] for item in imported_trends[:count]]
        rising_queries = [
            f"{item['query']} (+{item['increase']:g}%)"
            for item in imported_trends[:25]
        ]
        trend_sources = [{"keyword": item["query"], "increase_pct": item["increase"]} for item in imported_trends]
    else:
        top_queries, rising_queries, trend_sources = _fetch_google_trends(keywords=custom_keywords)
    current_year = date.today().year

    if imported_trends:
        trend_context = (
            "IMPORTED GOOGLE TRENDS CSV QUERIES, SORTED BY HIGHEST INCREASE PERCENTAGE:\n"
            + "\n".join(f"- {item['query']} | increase: {item['increase']:g}%" for item in imported_trends[:25])
        )
    else:
        trend_context = (
            f"TOP GOOGLE TREND QUERIES (last 30 days):\n"
            + "\n".join(f"- {q}" for q in top_queries)
            + "\n\nRISING GOOGLE TREND QUERIES (last 30 days):\n"
            + "\n".join(f"- {q}" for q in rising_queries)
        )

    user_prompt = custom_prompt or f"""Current date: {date.today().isoformat()}. Current year: {current_year}.

Live trend data from Google Trends:
{trend_context}

Generate EXACTLY {count} high-quality blog topic idea{"s" if count != 1 else ""} for thedressoutlet.com.

FOCUS ONLY ON:
- Prom dresses
- Evening gowns
- Bridal fashion
- Wedding guest dresses
- Formal gowns
- Celebrity-inspired gowns

TOPICS MUST:
- The word "dress" MUST appear in EVERY title
- Feel highly trending (lean into rising queries)
- When increase percentages are supplied, prioritize the highest increase percentage queries first
- Be SEO-friendly with clear search intent
- Target commercial / mid-funnel intent
- Reflect real Google search demand from the trend data above
- Feel modern, clickable, and worth opening

AVOID:
- Shoes, bags, menswear, casual wear
- Outdated year tags (only use {current_year} if a year is needed)
- Generic SEO listicles disconnected from the trend data

Return ONLY valid JSON in this exact shape:

{{
  "topics": [
    {{
      "title": "<clickable SEO title>",
      "reason": "<1-2 sentences explaining why this topic is trending NOW, citing specific trend queries from the data above>",
      "category": "prom | evening | bridal | wedding-guest | formal | celebrity | cocktail | party | homecoming | occasion",
      "trending_keyword": "<the specific trending query this topic targets>"
    }}
  ]
}}"""

    response = chat_completion_with_fallback(
        model=settings.OPENAI_MODEL_INSIGHTS,
        operation="blog_topics.generate_blog_topics",
        max_tokens=4000,
        messages=[
            {"role": "system", "content": _SYSTEM_PROMPT},
            {"role": "user", "content": user_prompt}
        ],
        response_format={"type": "json_object"}
    )

    # Track usage in AI Monitor
    try:
        from services.ai_monitor import track_ai_call
        prompt_tokens = response.usage.prompt_tokens
        completion_tokens = response.usage.completion_tokens
        cache_read = 0
        if hasattr(response.usage, "prompt_tokens_details") and response.usage.prompt_tokens_details:
            cache_read = getattr(response.usage.prompt_tokens_details, "cached_tokens", 0) or 0
        track_ai_call(
            service="blog_topics",
            operation="generate_blog_topics",
            model=response.model,
            input_tokens=prompt_tokens - cache_read,
            output_tokens=completion_tokens,
            cache_read_tokens=cache_read,
            context={"keyword_count": len(custom_keywords or _TREND_KEYWORDS), "custom": bool(custom_keywords)}
        )
    except Exception:
        pass

    raw = response.choices[0].message.content.strip()
    if raw.startswith("```"):
        raw = raw.split("\n", 1)[1] if "\n" in raw else raw
        if raw.endswith("```"):
            raw = raw.rsplit("```", 1)[0]
        raw = raw.strip()

    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as e:
        raise RuntimeError(
            f"OpenAI returned non-JSON response: {e}. First 500 chars: {raw[:500]}"
        )

    topics = parsed.get("topics", [])
    if not isinstance(topics, list):
        raise RuntimeError("'topics' is not a list in OpenAI response")

    # Filter 1: Remove stale year tags
    blocked_years = {str(y) for y in range(2020, current_year)}
    year_rx = re.compile(r"\b(20\d{2})\b")

    # Filter 2: Post-generation off-topic safety net
    _VALID_CATEGORIES = {"prom", "evening", "bridal", "wedding-guest", "formal", "celebrity", "cocktail", "party", "homecoming", "occasion"}
    _TITLE_OFFOPIC = {
        "car", "cars", "resort", "resorts", "hotel", "travel", "makeup",
        "skincare", "food", "fitness", "crypto", "phone", "laptop",
        "restaurant", "vacation", "cruise",
    }

    filtered: list[dict] = []
    for t in topics:
        title = (t.get("title") or "").strip()
        category = (t.get("category") or "").strip().lower()
        if not title:
            continue
        # Reject stale year tags
        years = year_rx.findall(title)
        if any(y in blocked_years for y in years):
            continue
        # Reject off-topic titles
        title_lower = title.lower()
        if any(ot in title_lower for ot in _TITLE_OFFOPIC):
            print(f"[blog_topics] Rejected off-topic title: {title!r}")
            continue
        # Normalize unknown categories → "evening"
        if category and category not in _VALID_CATEGORIES:
            print(f"[blog_topics] Normalized category '{category}' → 'evening' for: {title!r}")
            category = "evening"
        filtered.append({
            "title": title,
            "reason": (t.get("reason") or "").strip(),
            "category": category,
            "trending_keyword": (t.get("trending_keyword") or "").strip(),
        })

    topics = filtered[:count]

    # Persist
    from database import get_db
    saved_ids: list[int] = []
    with get_db() as conn:
        for t in topics:
            cur = conn.execute(
                """
                INSERT INTO blog_topics (title, reason, category, trending_keyword)
                VALUES (?, ?, ?, ?)
                """,
                (t["title"], t["reason"], t["category"], t["trending_keyword"]),
            )
            saved_ids.append(cur.lastrowid)
        conn.commit()

    for i, t in enumerate(topics):
        t["id"] = saved_ids[i] if i < len(saved_ids) else None

    return {
        "topics": topics,
        "top_queries": top_queries,
        "rising_queries": rising_queries,
        "trend_sources": trend_sources,
        "count": len(topics),
        "_meta": {
            "model": response.model,
            "input_tokens": response.usage.prompt_tokens,
            "output_tokens": response.usage.completion_tokens,
        },
    }
