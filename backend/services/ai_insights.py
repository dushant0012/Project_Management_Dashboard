"""
AI-powered blog engagement analysis via OpenAI API.

Takes the top-blogs data from analytics_cache + the heuristic patterns,
asks GPT-4o to produce a narrative analysis with actionable
recommendations.
"""
import json
from datetime import date
from typing import Any
from config import settings
from services.llm_fallback import chat_completion_with_fallback, is_llm_configured

try:
    import openai
    OPENAI_AVAILABLE = True
except ImportError:
    OPENAI_AVAILABLE = False


_SYSTEM_PROMPT = """You are a senior content strategist and SEO analyst for an e-commerce fashion brand (TheDressOutlet.com).

Your job: explain WHY the top-performing blogs are winning and give concrete, actionable advice for lifting the rest.

You will receive JSON containing:
- `top_blogs`: ranked list of best-performing blog URLs (last 30 days), each with pageviews, sessions, users, and engagement metrics
- `patterns`: heuristic signals already extracted — recurring keywords across slugs, format signals (listicle, year-tag, style-guide, etc.), section breakdown
- `site_baseline`: site-wide average pageviews/blog and total blog count

Analyze and respond with STRICT valid JSON matching this schema (no markdown, no preamble, no code fences):
{
  "headline": "<one-sentence executive summary, max 25 words>",
  "winning_factors": [
    {
      "factor": "<short title>",
      "explanation": "<2-3 sentences explaining the pattern with specific evidence from the data>",
      "evidence": ["<specific URL or metric supporting this>", "..."]
    }
  ],
  "per_blog": [
    {
      "rank": <int>,
      "url": "<url>",
      "why_winning": "<1-2 sentences specific to this blog, citing its slug/topic/format signals>"
    }
  ],
  "recommendations": [
    {
      "title": "<short imperative title, max 8 words>",
      "action": "<concrete action to take, 2-3 sentences>",
      "expected_impact": "<low|medium|high>",
      "effort": "<low|medium|high>"
    }
  ],
  "watch_outs": [
    "<1-2 short cautions about misinterpreting the data or risks of certain actions>"
  ]
}

Rules:
- Be specific. Cite real blog titles, sections, and numbers from the input — never generic SEO advice.
- 3-5 winning_factors, 5-7 recommendations.
- Recommendations must be doable by a content team this week — no abstract theory.
- If data is thin or patterns are weak, say so honestly in watch_outs.
- Use Indian English / Hinglish-friendly phrasing if helpful (the team is Indian) but keep JSON valid.
- Output JSON only. No markdown fences.

Year-tag freshness:
- A `year_today` value is provided in `site_baseline`. Treat year tags as fresh ONLY when they equal `year_today` or `year_today - 1`.
- A year tag from `year_today - 2` or older is STALE and acts as a NEGATIVE recency signal on SERP CTR — not a positive one.
- If a top blog uses a stale year tag, surface this explicitly in winning_factors (acknowledging it won DESPITE the stale tag, on topical authority) AND add a recommendation to refresh the slug/title to `year_today`."""


def generate_blog_insights(insights_data: dict[str, Any]) -> dict[str, Any]:
    """
    Call OpenAI to generate narrative blog engagement analysis.

    Args:
        insights_data: output of /api/analytics/blog-insights endpoint
            (must contain `top_blogs`, `patterns`, `site`)

    Returns:
        Parsed JSON from OpenAI conforming to the schema in _SYSTEM_PROMPT.

    Raises:
        RuntimeError if SDK not installed, API key missing, or response not JSON.
    """
    if not OPENAI_AVAILABLE:
        raise RuntimeError(
            "openai package not installed. Run: pip install openai"
        )

    if not is_llm_configured():
        raise RuntimeError(
            "OPENAI_API_KEY and DEEPSEEK_API_KEY are not set in .env."
        )

    from services.ai_monitor import track_ai_call

    today = date.today()
    user_payload = {
        "top_blogs": [
            {
                "rank": i + 1,
                "url": b["url"],
                "section": b.get("section"),
                "slug": b.get("slug"),
                "pageviews": b["views"],
                "sessions": b["sessions"],
                "users": b["users"],
                "vs_site_avg": b.get("vs_site_avg"),
                "users_per_session": b.get("users_per_session"),
                "detected_signals": b.get("signals", []),
                "slug_keywords": b.get("keywords", []),
            }
            for i, b in enumerate(insights_data.get("top_blogs", []))
        ],
        "patterns": insights_data.get("patterns", {}),
        "site_baseline": {
            **insights_data.get("site", {}),
            "today": today.isoformat(),
            "year_today": today.year,
        },
    }

    response = chat_completion_with_fallback(
        model=settings.OPENAI_MODEL_INSIGHTS,
        operation="ai_insights.generate_blog_insights",
        openai_timeout=30.0,
        deepseek_timeout=30.0,
        max_tokens=4000,
        messages=[
            {
                "role": "system",
                "content": _SYSTEM_PROMPT,
            },
            {
                "role": "user",
                "content": (
                    "Analyze this content performance data and return the JSON "
                    "report as specified.\n\n"
                    f"```json\n{json.dumps(user_payload, indent=2)}\n```"
                ),
            }
        ],
        response_format={"type": "json_object"}
    )

    # Track usage
    prompt_tokens = response.usage.prompt_tokens
    completion_tokens = response.usage.completion_tokens
    cache_read = 0
    if hasattr(response.usage, "prompt_tokens_details") and response.usage.prompt_tokens_details:
        cache_read = getattr(response.usage.prompt_tokens_details, "cached_tokens", 0) or 0

    track_ai_call(
        service="ai_insights",
        operation="generate_blog_insights",
        model=response.model,
        input_tokens=prompt_tokens - cache_read,
        output_tokens=completion_tokens,
        cache_read_tokens=cache_read,
        cache_creation_tokens=0,
        context={"blog_count": len(insights_data.get("top_blogs", []))},
    )

    raw = response.choices[0].message.content.strip()

    # Defensive: strip ``` fences if OpenAI added them despite instructions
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

    parsed["_meta"] = {
        "model": response.model,
        "input_tokens": prompt_tokens,
        "output_tokens": completion_tokens,
        "cache_read_input_tokens": cache_read,
        "cache_creation_input_tokens": 0,
    }
    return parsed
