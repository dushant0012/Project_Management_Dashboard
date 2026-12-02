"""
AI content review — fetch live URL → Anthropic Claude → store result.

Adapted from the reference implementation (the_dress_outlet_dashborad/backend/
review.py + main.py:run_ai_review) to this project's data model:

  - Source row:  content_data.id          (with .live_url and .type)
  - Storage:     content_reviews          (one row per content_data row, UPSERT on rerun)
  - Prompt:      services/prompt.py       (4 department prompts; we map type → dept)
  - Provider:    Anthropic (Claude Haiku 4.5 by default)

Public entrypoint:
    run_ai_review(content_id: int) -> None
        Designed to be queued via FastAPI BackgroundTasks. Updates the
        content_reviews row in-place — callers poll the table for status.
"""
from __future__ import annotations

import json
import re
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, UTC
from html import unescape

import requests


# Bound how many reviews run concurrently. FastAPI BackgroundTasks would
# otherwise dump all queued reviews into the AnyIO threadpool (default 40
# workers) and starve user-facing HTTP requests of threads. 5 concurrent is
# enough to keep Anthropic Haiku throughput high (~30 reviews/min) while
# leaving threadpool slots free for the dashboard to stay responsive.
_REVIEW_CONCURRENCY = 5
_REVIEW_SEMAPHORE = threading.BoundedSemaphore(_REVIEW_CONCURRENCY)

# Dedicated executor for reviews. Critical: scheduling N reviews into the
# default threadpool (FastAPI's AnyIO pool, 40 workers) used to spawn 40
# threads that all blocked on _REVIEW_SEMAPHORE, leaving zero workers for
# HTTP request handlers and freezing the dashboard. This pool sized to
# _REVIEW_CONCURRENCY caps thread usage exactly — extra submissions queue
# inside the executor, never holding worker slots.
_REVIEW_EXECUTOR = ThreadPoolExecutor(
    max_workers=_REVIEW_CONCURRENCY,
    thread_name_prefix="ai-review",
)


def queue_review(content_id: int) -> None:
    """Submit a review to the dedicated review executor.
    Use this instead of FastAPI BackgroundTasks or the default executor so
    background reviews never starve the HTTP threadpool."""
    _REVIEW_EXECUTOR.submit(run_ai_review, content_id)

def stop_ai_review_executor() -> None:
    """Shut down the review executor gracefully."""
    _REVIEW_EXECUTOR.shutdown(wait=False)

from config import settings
from database import get_db
from services.llm_fallback import chat_completion_with_fallback, is_llm_configured
from services.prompt import get_review_prompt as _get_dept_prompt


# Map content_data.type → department slug (the key in services/prompt.DEPARTMENT_PROMPTS).
# Each department prompt returns a different set of *_score keys; the frontend +
# routes/content.RUBRIC_BY_TYPE must stay in sync with this map.
#
#   content        → writing_quality, seo, brand_alignment, engagement
#   product-listing→ accuracy, description, media, categorization
#   marketing      → creative, audience, channel, brand
#   seo            → keyword, onpage, technical, content_intent
TYPE_TO_DEPT: dict[str, str] = {
    "Blogs":             "content",
    "Guest Blog":        "content",
    "FAQs":              "content",
    "Product":           "product-listing",
    "Meta Description":  "seo",
    "Collection":        "seo",
    # Pinterest descriptions — match the DB's misspelling and the corrected form.
    "Pinterst poster description":  "marketing",
    "Pinterest poster description": "marketing",
}


def type_to_dept(content_type: str | None) -> str:
    """Resolve a content_data.type to a department slug. Unknowns fall back to 'content'."""
    return TYPE_TO_DEPT.get((content_type or "").strip(), "content")


# Human-readable team labels — used by API responses and UI badges.
# Keyed by the same slugs as services/prompt.DEPARTMENT_PROMPTS.
TEAM_LABEL: dict[str, str] = {
    "content":         "Content Team",
    "product-listing": "Product Listing Team",
    "marketing":       "Marketing Team",
    "seo":             "SEO Team",
}


def type_to_team_label(content_type: str | None) -> str:
    """Return the display team name (e.g. 'SEO Team') for a content_data.type."""
    return TEAM_LABEL.get(type_to_dept(content_type), TEAM_LABEL["content"])


def get_review_prompt(content_type: str | None) -> str:
    """Return the rubric prompt for a content_data.type via services/prompt.py."""
    return _get_dept_prompt(type_to_dept(content_type))


# ─── URL → readable text ────────────────────────────────────────────

_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"


def _strip_html(html: str) -> str:
    text = re.sub(r"<script[^>]*>.*?</script>", "", html, flags=re.DOTALL)
    text = re.sub(r"<style[^>]*>.*?</style>", "", text, flags=re.DOTALL)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"&[a-zA-Z]+;", " ", text)
    text = re.sub(r"&#\d+;", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def _extract_seo_meta(html: str) -> str:
    """For Meta Description rows, return ONLY the <meta name="description"> content.

    Falls back to <og:description> if the primary tag is missing. Returns an
    explicit placeholder when neither is present so the LLM grades honestly
    instead of being fed misleading body text.
    """
    for pattern in (
        r'<meta[^>]+name=["\']description["\'][^>]*content=["\']([^"\']+)["\']',
        r'<meta[^>]+content=["\']([^"\']+)["\'][^>]*name=["\']description["\']',
        r'<meta[^>]+property=["\']og:description["\'][^>]*content=["\']([^"\']+)["\']',
    ):
        m = re.search(pattern, html, re.IGNORECASE)
        if m:
            return unescape(m.group(1).strip())
    return "[No meta description tag found on page]"


def _extract_product_media(html: str, max_alts: int = 30) -> str:
    """Pull image/media signals from a product page so the listing_prompt's
    'Image & Media Compliance' category has real data to grade instead of
    guessing.

    Returns a short bullet block with: image count, alt-text sample, missing-alt
    count, and the first 1-2 image src URLs.
    """
    # Match <img ...> tags (any order of attrs)
    img_tags = re.findall(r"<img\b[^>]*>", html, re.IGNORECASE)
    if not img_tags:
        return "[Image data] No <img> tags found on page."

    total = len(img_tags)
    alts: list[str] = []
    missing_alt = 0
    first_srcs: list[str] = []
    for tag in img_tags:
        alt_m = re.search(r'\balt\s*=\s*["\']([^"\']*)["\']', tag, re.IGNORECASE)
        if not alt_m or not alt_m.group(1).strip():
            missing_alt += 1
        elif len(alts) < max_alts:
            alts.append(unescape(alt_m.group(1).strip()))
        if len(first_srcs) < 2:
            src_m = re.search(r'\bsrc\s*=\s*["\']([^"\']+)["\']', tag, re.IGNORECASE)
            if src_m:
                first_srcs.append(src_m.group(1)[:200])

    lines = [
        "[Image & media data]",
        f"Total <img> tags: {total}",
        f"Images with alt-text: {total - missing_alt}",
        f"Images missing alt-text: {missing_alt}",
    ]
    if alts:
        lines.append("Sample alt-text values:")
        for a in alts[:10]:
            lines.append(f"  - {a[:160]}")
    if first_srcs:
        lines.append("Sample image URLs:")
        for s in first_srcs:
            lines.append(f"  - {s}")
    return "\n".join(lines)


def _content_url_path(url: str | None) -> str:
    """Normalize absolute TDO URLs to path for analytics matching."""
    if not url:
        return ""
    path = url.split("?", 1)[0].rstrip("/")
    for prefix in (
        "https://www.thedressoutlet.com",
        "https://thedressoutlet.com",
        "http://www.thedressoutlet.com",
        "http://thedressoutlet.com",
    ):
        if path.startswith(prefix):
            return path.removeprefix(prefix) or "/"
    return path


def _blog_pageviews_30d(url: str | None) -> int:
    """Return last-30d pageviews for a blog URL from analytics_cache."""
    if not url:
        return 0
    canonical_url = url.split("?", 1)[0].rstrip("/")
    url_path = _content_url_path(url)
    with get_db() as conn:
        row = conn.execute(
            """
            SELECT COALESCE(SUM(pageviews), 0) AS pv
            FROM analytics_cache
            WHERE date >= date('now', '-29 day') AND date <= date('now')
              AND (url = ? OR url = ?)
            """,
            (canonical_url, url_path),
        ).fetchone()
    return int((row["pv"] if row else 0) or 0)


def fetch_page_content(url: str, content_type: str | None = None, max_chars: int = 12000) -> str:
    """Fetch *url* and return content suitable for the review type.

    For Meta Description rows: returns only <title> + <meta description> + URL slug —
    the SEO rubric grades the head tags, not the article body.

    For Product rows: returns body text + an [Image & media data] block listing
    image count, alt-text stats, and sample URLs — so the listing_prompt can
    grade the 'Image & Media Compliance' category against real signals.

    For all other types: returns the readable body text via the 5-step extraction
    (prose div, <article>, post/entry/article-body classes, JSON-LD articleBody,
    whole-page fallback).
    """
    resp = requests.get(
        url, timeout=20, allow_redirects=True,
        headers={"User-Agent": _USER_AGENT},
    )
    ct = resp.headers.get("content-type", "")
    if not ct.startswith("text/") and "html" not in ct:
        return f"[Cannot evaluate — URL returned {ct}]"
    html = resp.text

    if (content_type or "").strip() == "Meta Description":
        return _extract_seo_meta(html)

    # Compute body text via the 5-step extraction (declared as inner helper so
    # the Product branch can reuse the result without duplicating the logic).
    def _extract_body() -> str:
        # 1. Tailwind-style "prose" wrapper
        prose_blocks = re.findall(r'class="prose[^"]*"[^>]*>(.*?)</div>', html, re.DOTALL)
        if prose_blocks:
            text = _strip_html(" ".join(prose_blocks))
            if len(text) > 200:
                return text[:max_chars]
        # 2. <article> tag
        article_match = re.search(r"<article[^>]*>(.*?)</article>", html, re.DOTALL)
        if article_match:
            text = _strip_html(article_match.group(1))
            if len(text) > 200:
                return text[:max_chars]
        # 3. Common content class names
        for cls in ("entry-content", "post-content", "article-body",
                    "blog-content", "rte", "article__body",
                    "post-body", "content-body"):
            m = re.search(rf'class="[^"]*{cls}[^"]*"[^>]*>(.*?)</div>', html, re.DOTALL)
            if m:
                text = _strip_html(m.group(1))
                if len(text) > 200:
                    return text[:max_chars]
        # 4. JSON-LD articleBody
        ld = re.search(r'"articleBody"\s*:\s*"(.+?)"', html)
        if ld and len(ld.group(1)) > 100:
            return ld.group(1)[:max_chars]
        # 5. Whole page stripped
        return _strip_html(html)[:max_chars]

    if (content_type or "").strip() == "Product":
        body = _extract_body()
        media = _extract_product_media(html)
        # Keep body trimmed to leave room for media block within max_chars
        return f"{body[:max_chars - len(media) - 8]}\n\n{media}"

    return _extract_body()

    # 1. Tailwind-style "prose" wrapper
    prose_blocks = re.findall(r'class="prose[^"]*"[^>]*>(.*?)</div>', html, re.DOTALL)
    if prose_blocks:
        text = _strip_html(" ".join(prose_blocks))
        if len(text) > 200:
            return text[:max_chars]

    # 2. <article> tag
    article_match = re.search(r"<article[^>]*>(.*?)</article>", html, re.DOTALL)
    if article_match:
        text = _strip_html(article_match.group(1))
        if len(text) > 200:
            return text[:max_chars]

    # 3. Common content class names
    for cls in ("entry-content", "post-content", "article-body",
                "blog-content", "rte", "article__body",
                "post-body", "content-body"):
        m = re.search(rf'class="[^"]*{cls}[^"]*"[^>]*>(.*?)</div>', html, re.DOTALL)
        if m:
            text = _strip_html(m.group(1))
            if len(text) > 200:
                return text[:max_chars]

    # 4. JSON-LD articleBody
    ld = re.search(r'"articleBody"\s*:\s*"(.+?)"', html)
    if ld and len(ld.group(1)) > 100:
        return ld.group(1)[:max_chars]

    # 5. Whole page stripped
    return _strip_html(html)[:max_chars]


def _recommendation_for_score(score: int | None) -> str:
    """Deterministic mapping from overall_score to recommendation, per the
    GRADE_RULES in services/prompt.py. We enforce this server-side because
    the LLM (even with temperature=0) drifts ~30% of the time — score 82
    sometimes ended up as 'revise' instead of 'approve'.
    """
    s = int(score or 0)
    if s >= 80: return "approve"
    if s >= 50: return "revise"
    return "reject"


# ─── Response parsing ──────────────────────────────────────────────

def _extract_json_object(text: str) -> str:
    """Pull the first JSON object out of a Claude response.

    Claude usually returns clean JSON when the system prompt asks for it, but
    occasionally wraps it in ```json ... ``` fences or adds a one-line preamble.
    This handles both: prefer a fenced block, else fall back to the substring
    between the first '{' and the last '}'. If neither pattern matches, return
    the raw text so json.loads raises a clear JSONDecodeError downstream.
    """
    text = text.strip()
    fence = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, re.DOTALL)
    if fence:
        return fence.group(1)
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end != -1 and end > start:
        return text[start : end + 1]
    return text


# ─── Background runner ──────────────────────────────────────────────

def _upsert_review(content_id: int, **fields) -> None:
    """Insert-or-update the content_reviews row for *content_id*."""
    cols = ", ".join(fields.keys())
    placeholders = ", ".join(["?"] * len(fields))
    updates = ", ".join(f"{k}=excluded.{k}" for k in fields.keys())
    sql = (
        f"INSERT INTO content_reviews (content_id, {cols}) VALUES (?, {placeholders}) "
        f"ON CONFLICT(content_id) DO UPDATE SET {updates}"
    )
    with get_db() as conn:
        conn.execute(sql, (content_id, *fields.values()))


def _mark_pending(content_id: int) -> None:
    """Reset the review row to a pending state (called by the trigger endpoint)."""
    _upsert_review(
        content_id,
        status="pending",
        score=None,
        grade=None,
        recommendation=None,
        review_json=None,
        error=None,
        started_at=datetime.now(UTC).isoformat(),
        completed_at=None,
    )


def run_ai_review(content_id: int) -> None:
    """Background task: fetch the content's live URL, send to Anthropic, store the result.

    Mutates the content_reviews row for *content_id* through its lifecycle:
        pending → running → (completed | failed)

    Bounded to _REVIEW_CONCURRENCY concurrent runs so a queued backfill
    doesn't saturate FastAPI's threadpool and freeze the dashboard.
    """
    with _REVIEW_SEMAPHORE:
        _run_ai_review_inner(content_id)


def _run_ai_review_inner(content_id: int) -> None:
    try:
        with get_db() as conn:
            row = conn.execute(
                "SELECT id, live_url, type, employee FROM content_data WHERE id = ?",
                (content_id,),
            ).fetchone()
        if not row:
            return
        row = dict(row)

        _upsert_review(content_id, status="running", error=None)

        if not is_llm_configured():
            _upsert_review(
                content_id,
                status="failed",
                error="OPENAI_API_KEY and DEEPSEEK_API_KEY are not set in .env",
                completed_at=datetime.now(UTC).isoformat(),
            )
            return

        # ── Fetch the live page text ───────────────────────────────
        live_url = (row.get("live_url") or "").strip()
        try:
            fetched = fetch_page_content(live_url, content_type=row.get("type")) if live_url else ""
        except Exception as fetch_err:
            fetched = f"[Could not fetch content from URL: {fetch_err}]"

        # ── Build OpenAI request ───────────────────────────────────
        system_prompt = get_review_prompt(row.get("type"))
        # Employee name intentionally NOT sent to the LLM — avoids any name-based
        # scoring bias. The rubric doesn't grade who wrote it, only the content.
        content_type = (row.get("type") or "").strip()
        is_blog = content_type in ("Blogs", "Guest Blog", "FAQs") or "/blogs/" in live_url
        traffic_context = ""
        traffic_instruction = ""
        if is_blog:
            views_30d = _blog_pageviews_30d(live_url)
            traffic_context = (
                "Traffic context (last 30 days):\n"
                f"- pageviews_30d: {views_30d}\n\n"
            )
            traffic_instruction = (
                "Use traffic context to prioritize improvements: high-traffic blogs should "
                "receive practical, low-risk, high-impact fixes first. Keep scoring strictly "
                "rubric-based; do not change scores only because traffic is high or low.\n\n"
            )

        user_message = (
            f"Review this {row.get('type') or 'content'} item:\n\n"
            f"URL: {live_url or 'No URL provided'}\n"
            f"Type: {row.get('type') or 'Unknown'}\n\n"
            f"{traffic_context}"
            f"── Content fetched from URL ──\n{fetched or '[No content fetched]'}\n──\n\n"
            f"{traffic_instruction}"
            f"Please evaluate the ABOVE CONTENT according to the rubric. "
            f"Respond with ONLY the JSON object — no markdown fences, no preamble."
        )

        response = chat_completion_with_fallback(
            model=settings.OPENAI_MODEL,
            operation="ai_review.run_ai_review",
            max_tokens=2048,
            temperature=0,  # deterministic — matches the former temperature=0, seed=42
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_message}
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
                service="ai_review",
                operation="run_ai_review",
                model=response.model,
                input_tokens=prompt_tokens - cache_read,
                output_tokens=completion_tokens,
                cache_read_tokens=cache_read,
                context={"content_id": content_id, "type": row.get("type")}
            )
        except Exception:
            pass

        # Extract content
        raw_text = response.choices[0].message.content
        try:
            result = json.loads(_extract_json_object(raw_text))
        except json.JSONDecodeError:
            result = {
                "overall_score": 0,
                "summary": "Could not parse AI response",
                "recommendation": "revise",
            }

        # ── AI vs Human content detection ────────────────────────
        ai_human_label = None
        if fetched and not fetched.startswith("[Could not fetch"):
            try:
                detect_response = chat_completion_with_fallback(
                    model=settings.OPENAI_MODEL,
                    operation="ai_review.detect_ai_human",
                    max_tokens=100,
                    temperature=0,
                    messages=[
                        {"role": "system", "content": (
                            "You are a content authenticity analyzer. Given a piece of web content, "
                            "determine what percentage is AI-generated vs human-written. "
                            "Consider: repetitive patterns, unnatural phrasing, over-optimized keywords, "
                            "lack of personal voice, generic transitions as AI signals. "
                            "Return ONLY valid JSON: "
                            '{"ai_percentage": <0-100>, "human_percentage": <0-100>, '
                            '"label": "AI" | "Human" | "Hybrid", "reason": "<one-line summary>"}'
                        )},
                        {"role": "user", "content": (
                            f"Analyze this content and estimate AI vs human writing percentages:\n\n"
                            f"URL: {live_url or 'No URL'}\n"
                            f"Type: {content_type or 'Unknown'}\n\n"
                            f"── Content ──\n{fetched[:6000]}\n──\n\n"
                            f"What percentage is AI-generated vs human-written?"
                        )}
                    ],
                    response_format={"type": "json_object"},
                    timeout=15,
                )
                detect_raw = detect_response.choices[0].message.content
                detect_result = json.loads(_extract_json_object(detect_raw))
                ai_pct = int(detect_result.get("ai_percentage", 0))
                human_pct = int(detect_result.get("human_percentage", 100 - ai_pct))
                ai_human_label = f"{ai_pct}% AI, {human_pct}% Human"
            except Exception as detect_err:
                ai_human_label = "Unknown"
                print(f"[ai_review] AI/Human detection failed for content {content_id}: {detect_err}")
        else:
            ai_human_label = "Unknown"

        # Persist detection result
        if ai_human_label:
            with get_db() as conn:
                conn.execute(
                    "UPDATE content_data SET ai_human = ? WHERE id = ?",
                    (ai_human_label, content_id),
                )

        _upsert_review(
            content_id,
            status="completed",
            score=int(result.get("overall_score") or 0),
            grade=result.get("grade"),
            # Override the LLM's recommendation with the deterministic score-
            # based mapping. Keeps the LLM's original value inside review_json
            # for debugging, but the surfaced field follows the rule.
            recommendation=_recommendation_for_score(result.get("overall_score")),
            review_json=json.dumps(result),
            error=None,
            completed_at=datetime.now(UTC).isoformat(),
        )

    except Exception as e:
        _upsert_review(
            content_id,
            status="failed",
            error=str(e),
            completed_at=datetime.now(UTC).isoformat(),
        )
