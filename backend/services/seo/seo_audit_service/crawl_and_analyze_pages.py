# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations
"""
SEO Audit Service — crawls store pages, analyzes on-page SEO, detects issues,
scores AI-readability via OpenAI, and detects duplicate content.

Data flow:
  1. Fetch sitemap.xml → get all site URLs (products, collections, pages, blogs)
  2. Compare against seo_audit_known_urls table → identify NEW URLs only
  3. Crawl new URLs → check status code, parse HTML
  4. Analyze meta tags, headers, alt text, canonical, hreflang
  5. Score body content via OpenAI for AI-readability
  6. Detect duplicate content clusters across crawled pages
  7. Store results in seo_audit_* tables + update known_urls
"""

import json
import logging
import random
import re
import time
import traceback as tb
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from typing import Any
from urllib.parse import urlparse

import hashlib
import psutil
import random
import requests
import threading

from bs4 import BeautifulSoup

from database import get_db
from openai import OpenAI, RateLimitError

# ── Config ──────────────────────────────────────────────────────

_ai_issues_cancel_tokens: dict[int, threading.Event] = {}
_ai_issues_cancel_lock = threading.Lock()
_ai_progress_lock = threading.Lock()
_run_cancel_tokens: dict[int, threading.Event] = {}
_run_cancel_lock = threading.Lock()

CRAWL_TIMEOUT = 15          # seconds per page request
CRAWL_DELAY = 0.5           # seconds between requests (+ random jitter)
MAX_WORKERS = 5             # concurrent crawlers
READABILITY_MODEL = "gpt-4o-mini"

_USER_AGENTS = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:109.0) Gecko/20100101 Firefox/121.0",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1",
]

# ── OpenAI client (lazy init) ─────────────────────────────────

_client: OpenAI | None = None


def _openai() -> OpenAI:
    global _client
    if _client is None:
        from config import settings
        _client = OpenAI(api_key=settings.OPENAI_API_KEY, timeout=60)
    return _client


# ── Crawl ────────────────────────────────────────────────────────

def crawl_page(url: str, session: requests.Session | None = None) -> dict[str, Any]:
    """Fetch a single page, parse HTML, return structured crawl data."""
    result: dict[str, Any] = {
        "url": url,
        "status_code": None,
        "redirect_url": None,
        "error": None,
        "title": None,
        "meta_description": None,
        "canonical": None,
        "h1": None,
        "h2": [],
        "h3": [],
        "img_count": 0,
        "img_with_alt": 0,
        "word_count": 0,
        "body_text": "",
        "hreflangs": [],
        "response_time_ms": None,
        "page_size_bytes": 0,
        "has_viewport": 0,
        "structured_data_types": [],
        "structured_data_errors": [],
    }
    try:
        headers = {
            "User-Agent": random.choice(_USER_AGENTS),
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.5",
        }
        
        # Retry with exponential backoff + jitter on HTTP 429 or network errors
        retries = 5
        base_backoff = 2.0
        max_backoff = 60.0
        jitter_max = 1.0
        resp = None
        client = session if session is not None else requests
        for attempt in range(retries + 1):
            try:
                t0 = time.time()
                resp = client.get(url, timeout=CRAWL_TIMEOUT, allow_redirects=True, headers=headers)
                t_taken = time.time() - t0
                result["response_time_ms"] = int(t_taken * 1000)
                if resp.status_code == 429:
                    if attempt < retries:
                        retry_after = resp.headers.get("Retry-After")
                        if retry_after:
                            try:
                                delay = int(retry_after) + random.random() * jitter_max
                            except ValueError:
                                pass
                        sleep_time = min(max(sleep_time, 1), 60)
                        time.sleep(sleep_time)
                        continue
                break
            except requests.RequestException as e:
                if attempt < retries:
                    delay = min(base_backoff * (2 ** attempt) + random.random() * jitter_max, max_backoff)
                    time.sleep(delay)
                    continue
                raise e

        if resp is None:
            raise requests.RequestException("No response received after retries")

        result["page_size_bytes"] = len(resp.content)

        if resp.history:
            # If the final page is an error, use the final error code
            if resp.status_code >= 400:
                result["status_code"] = resp.status_code
            else:
                result["status_code"] = resp.history[0].status_code
                result["redirect_url"] = str(resp.url)
        else:
            result["status_code"] = resp.status_code

        if resp.status_code >= 400:
            return result

        html = resp.text
        soup = BeautifulSoup(html, "html.parser")

        # Viewport Meta (Mobile Responsiveness check)
        vp = soup.find("meta", attrs={"name": "viewport"})
        if vp and vp.get("content"):
            vp_content = vp.get("content", "")
            if "width=device-width" in vp_content:
                result["has_viewport"] = 1

        # Structured Data (LD+JSON)
        for ld_tag in soup.find_all("script", type="application/ld+json"):
            ld_content = ld_tag.get_text(strip=True)
            if ld_content:
                try:
                    ld_data = json.loads(ld_content)
                    if isinstance(ld_data, dict):
                        t = ld_data.get("@type")
                        if t:
                            if isinstance(t, list):
                                result["structured_data_types"].extend([str(item) for item in t])
                            else:
                                result["structured_data_types"].append(str(t))
                    elif isinstance(ld_data, list):
                        for item in ld_data:
                            if isinstance(item, dict):
                                t = item.get("@type")
                                if t:
                                    result["structured_data_types"].append(str(t))
                except Exception as parse_err:
                    result["structured_data_errors"].append(str(parse_err))

        # Title
        tag = soup.find("title")
        result["title"] = tag.get_text(strip=True) if tag else None

        # Meta description
        tag = soup.find("meta", attrs={"name": "description"})
        if tag and tag.get("content"):
            result["meta_description"] = tag.get("content", "").strip()

        # Canonical
        tag = soup.find("link", rel="canonical")
        if tag and tag.get("href"):
            result["canonical"] = tag.get("href", "").strip()

        # Hreflangs
        for tag in soup.find_all("link", rel="alternate"):
            hreflang = tag.get("hreflang")
            href = tag.get("href")
            if hreflang and href:
                result["hreflangs"].append({"hreflang": hreflang, "href": href})

        # Body text (remove script/style/nav/footer/header first)
        for tag in soup(["script", "style", "nav", "footer", "header"]):
            tag.decompose()

        # Headers (extracted after stripping non-content areas)
        h1_tag = soup.find("h1")
        result["h1"] = h1_tag.get_text(strip=True) if h1_tag else None
        for tag in soup.find_all("h2"):
            t = tag.get_text(strip=True)
            if t:
                result["h2"].append(t)
        for tag in soup.find_all("h3"):
            t = tag.get_text(strip=True)
            if t:
                result["h3"].append(t)

        # Images (counted after stripping non-content areas)
        result["images_without_alt"] = []
        for tag in soup.find_all("img"):
            src = tag.get("src") or ""
            if src and not src.startswith("data:"):
                result["img_count"] += 1
                if tag.get("alt"):
                    result["img_with_alt"] += 1
                else:
                    from urllib.parse import urljoin
                    abs_src = urljoin(url, src)
                    if abs_src not in result["images_without_alt"]:
                        if len(result["images_without_alt"]) < 5:
                            result["images_without_alt"].append(abs_src)

        body_text = soup.get_text(separator=" ", strip=True)
        body_text = re.sub(r"\s+", " ", body_text)
        result["body_text"] = body_text[:50_000]
        result["word_count"] = len(body_text.split())

    except requests.RequestException as e:
        result["error"] = str(e)
    except Exception as e:
        result["error"] = f"Parse error: {e}"

    return result


# ── Analysis ─────────────────────────────────────────────────────

_SEVERITY_MAP: dict[str, str] = {}  # issue_type → severity
_SEVERITY_MAP_CRITICAL = {"broken_link", "mobile_viewport_missing", "structured_data_invalid", "sitemap_unreachable"}
_SEVERITY_MAP_WARNING = {
    "missing_title", "missing_meta", "missing_h1", "redirect",
    "canonical_mismatch", "duplicate_content", "readability_low", "rate_limit",
    "page_speed_slow", "large_page_size", "sitemap_syntax_error",
}
_SEVERITY_MAP_INFO = {"missing_alt", "hreflang_missing", "short_content", "structured_data_missing"}


def _issue_severity(issue_type: str) -> str:
    if issue_type in _SEVERITY_MAP_CRITICAL:
        return "critical"
    if issue_type in _SEVERITY_MAP_WARNING:
        return "warning"
    return "info"


def analyze_page(crawl_data: dict[str, Any]) -> list[dict[str, Any]]:
    """Analyze crawled page data and return list of issues found."""
    issues: list[dict[str, Any]] = []
    url = crawl_data["url"]

    # Status code issues
    if crawl_data["status_code"] is None:
        issues.append({
            "issue_type": "broken_link",
            "field": "status_code",
            "expected": "200",
            "actual": crawl_data.get("error") or "no response",
            "description": f"Page unreachable: {crawl_data.get('error') or 'no response'}",
            "recommendation": "Check if the URL is valid and the server is responding.",
        })
    elif crawl_data["status_code"] == 429:
        issues.append({
            "issue_type": "rate_limit",
            "field": "status_code",
            "expected": "200",
            "actual": "429",
            "description": f"Rate limited by server (HTTP 429) for {url}",
            "recommendation": "The host server rate-limited the crawler. Try running the audit again later or increase crawl delay.",
        })
    elif crawl_data["status_code"] >= 400:
        issues.append({
            "issue_type": "broken_link",
            "field": "status_code",
            "expected": "200",
            "actual": str(crawl_data["status_code"]),
            "description": f"Page returned HTTP {crawl_data['status_code']} ({url})",
            "recommendation": "Fix the broken link or restore the page.",
        })
    elif crawl_data["status_code"] in (301, 302, 307, 308):
        issues.append({
            "issue_type": "redirect",
            "field": "status_code",
            "expected": "200",
            "actual": f"{crawl_data['status_code']} → {crawl_data.get('redirect_url', '?')}",
            "description": f"Page redirects to {crawl_data.get('redirect_url', '?')}",
            "recommendation": "Update internal links to point directly to the final URL.",
        })

    if crawl_data["status_code"] is None or crawl_data["status_code"] >= 300:
        for issue in issues:
            issue["severity"] = _issue_severity(issue["issue_type"])
        return issues  # skip further analysis for unreachable pages

    if not crawl_data.get("title"):
        issues.append({
            "issue_type": "missing_title",
            "field": "title",
            "expected": "Non-empty <title> tag",
            "actual": "missing",
            "description": "Page has no <title> tag",
            "recommendation": "Add a descriptive <title> tag (50-60 chars) with target keyword.",
        })
    elif len(crawl_data["title"]) < 15:
        issues.append({
            "issue_type": "missing_title",
            "field": "title",
            "expected": "Title 50-60 characters",
            "actual": f"'{crawl_data['title']}' ({len(crawl_data['title'])} chars)",
            "description": f"Title tag too short: '{crawl_data['title']}'",
            "recommendation": "Expand the title to 50-60 characters with target keyword.",
        })

    # Meta description
    if not crawl_data.get("meta_description"):
        issues.append({
            "issue_type": "missing_meta",
            "field": "meta_description",
            "expected": "Non-empty meta description",
            "actual": "missing",
            "description": "Page has no meta description",
            "recommendation": "Add a compelling meta description (120-158 chars) with target keyword.",
        })
    elif len(crawl_data["meta_description"]) < 50:
        issues.append({
            "issue_type": "missing_meta",
            "field": "meta_description",
            "expected": "Meta description 120-158 characters",
            "actual": f"'{crawl_data['meta_description']}' ({len(crawl_data['meta_description'])} chars)",
            "description": f"Meta description too short ({len(crawl_data['meta_description'])} chars)",
            "recommendation": "Expand the meta description to 120-158 characters.",
        })

    # H1
    if not crawl_data.get("h1"):
        issues.append({
            "issue_type": "missing_h1",
            "field": "h1",
            "expected": "Exactly one <h1> tag",
            "actual": "missing",
            "description": "Page has no <h1> tag",
            "recommendation": "Add a single <h1> tag containing the page's primary keyword.",
        })

    # Image alt text
    if crawl_data.get("img_count", 0) > 0:
        total = crawl_data["img_count"]
        with_alt = crawl_data["img_with_alt"]
        missing = total - with_alt
        if missing > 0:
            images_list = crawl_data.get("images_without_alt", [])
            desc = f"{missing} of {total} images are missing alt attributes"
            if images_list:
                desc += ":\n" + "\n".join(images_list)
            issues.append({
                "issue_type": "missing_alt",
                "field": "alt",
                "expected": f"All {total} images have alt text",
                "actual": f"{missing} of {total} images missing alt text ({int(missing/total*100)}%)",
                "description": desc,
                "recommendation": "Add descriptive alt text to all images for accessibility and SEO.",
            })

    # Canonical
    if crawl_data.get("canonical"):
        parsed = urlparse(crawl_data["canonical"])
        if parsed.path and crawl_data["url"] not in crawl_data["canonical"]:
            issues.append({
                "issue_type": "canonical_mismatch",
                "field": "canonical",
                "expected": f"Canonical points to self ({crawl_data['url']})",
                "actual": crawl_data["canonical"],
                "description": f"Canonical URL points to {crawl_data['canonical']} instead of self",
                "recommendation": "Ensure the canonical tag points to the preferred version of the page.",
            })
    else:
        issues.append({
            "issue_type": "canonical_mismatch",
            "field": "canonical",
            "expected": "<link rel='canonical'> present",
            "actual": "missing",
            "description": "Page has no canonical tag",
            "recommendation": "Add a self-referencing canonical tag to prevent duplicate content issues.",
        })

    # Hreflang
    if not crawl_data.get("hreflangs"):
        issues.append({
            "issue_type": "hreflang_missing",
            "field": "hreflang",
            "expected": "hreflang tags present",
            "actual": "missing",
            "description": "No hreflang tags found — international SEO is not configured",
            "recommendation": "If targeting multiple languages/regions, add hreflang tags.",
        })

    # Short content
    wc = crawl_data.get("word_count", 0)
    if 0 < wc < 150:
        issues.append({
            "issue_type": "short_content",
            "field": "body",
            "expected": "At least 300 words",
            "actual": f"{wc} words",
            "description": f"Page has only {wc} words of body content",
            "recommendation": "Expand content to at least 300 words for better SEO and user engagement.",
        })

    # Mobile Viewport
    if not crawl_data.get("has_viewport"):
        issues.append({
            "issue_type": "mobile_viewport_missing",
            "field": "viewport",
            "expected": "<meta name='viewport' content='width=device-width, ...'> present",
            "actual": "missing or incorrect",
            "description": "Page is missing viewport configurations for mobile responsiveness",
            "recommendation": "Add a standard viewport meta tag to head: <meta name='viewport' content='width=device-width, initial-scale=1'>",
        })

    # Page Speed Response
    resp_time = crawl_data.get("response_time_ms")
    if resp_time is not None and resp_time > 3000:
        issues.append({
            "issue_type": "page_speed_slow",
            "field": "response_time",
            "expected": "Response time < 3 seconds",
            "actual": f"{resp_time} ms",
            "description": f"Slow server response time: {resp_time} ms",
            "recommendation": "Optimize server response times, leverage caching, or check database query performance.",
        })

    # Page Size
    size_bytes = crawl_data.get("page_size_bytes", 0)
    if size_bytes > 1024 * 1024:
        issues.append({
            "issue_type": "large_page_size",
            "field": "page_size",
            "expected": "Page HTML size < 1MB",
            "actual": f"{round(size_bytes / (1024 * 1024), 2)} MB",
            "description": f"Page HTML content size is excessive ({round(size_bytes / (1024 * 1024), 2)} MB)",
            "recommendation": "Reduce page markup size, eliminate unnecessary inline scripts/styles, or compress images.",
        })

    # Structured Data JSON-LD
    errors = crawl_data.get("structured_data_errors", [])
    if errors:
        issues.append({
            "issue_type": "structured_data_invalid",
            "field": "structured_data",
            "expected": "Valid JSON-LD schema markup",
            "actual": f"JSON-LD syntax errors: {', '.join(errors[:2])}",
            "description": f"Invalid structured JSON-LD data: {errors[0]}",
            "recommendation": "Fix structural issues or JSON formatting errors in the page's schema markup.",
        })
    elif not crawl_data.get("structured_data_types"):
        issues.append({
            "issue_type": "structured_data_missing",
            "field": "structured_data",
            "expected": "JSON-LD schema structured data present (e.g. Product, Article)",
            "actual": "missing",
            "description": "No structured data schemas (JSON-LD) detected on this page",
            "recommendation": "Implement standard structured data (such as Schema.org Product, Breadcrumb, or Organization) to help search engines understand the page content.",
        })

    # Add severity to each issue
    for issue in issues:
        issue["severity"] = _issue_severity(issue["issue_type"])

    return issues


# ── Readability via OpenAI ──────────────────────────────────────

_READABILITY_SYSTEM = (
    "You are an SEO content analyzer. Score the given product/page content "
    "for AI-readability and SEO optimization on a scale of 1-100. "
    "Return ONLY valid JSON with no markdown fences."
)

_READABILITY_USER = """Analyze this page content and return JSON:

{{
  "score": int (1-100),
  "reason": "one-sentence summary",
  "issues": ["issue1", "issue2", ...]
}}

Scoring criteria:
- Content uniqueness (40 pts) — is it original or generic/manufacturer copy?
- AI parsability (20 pts) — natural language, clear structure, semantic HTML
- Keyword integration (20 pts) — are target keywords in headers + body naturally?
- Content depth (20 pts) — sufficient length, proper heading hierarchy, useful info

Page title: {title}
Meta description: {meta_desc}
H1: {h1}
H2s: {h2s}
Content ({wc} words):
{content_snippet}
"""


def calculate_readability(
    title: str | None,
    meta_desc: str | None,
    h1: str | None,
    h2s: list[str],
    body_text: str,
    word_count: int,
) -> dict[str, Any]:
    """Score page readability via OpenAI. Returns {'score': N, 'reason': str, 'issues': [str]}."""
    default = {"score": 50, "reason": "Could not analyze (content too short)", "issues": []}
    if word_count < 10:
        return default

    snippet = body_text[:2000]
    h2_str = " | ".join(h2s[:10]) if h2s else "(none)"

    prompt = _READABILITY_USER.format(
        title=title or "(missing)",
        meta_desc=meta_desc or "(missing)",
        h1=h1 or "(missing)",
        h2s=h2_str,
        wc=word_count,
        content_snippet=snippet,
    )

    for attempt in range(6):
        try:
            from services.ai_utils import call_llm_with_fallback
            resp = call_llm_with_fallback(
                model=READABILITY_MODEL,
                messages=[
                    {"role": "system", "content": _READABILITY_SYSTEM},
                    {"role": "user", "content": prompt},
                ],
                temperature=0,
                max_tokens=300,
            )
            raw = resp.choices[0].message.content or "{}"
            raw = raw.strip().removeprefix("```json").removesuffix("```").strip()
            data = json.loads(raw)
            return {
                "score": max(1, min(100, int(data.get("score", 50)))),
                "reason": data.get("reason", ""),
                "issues": data.get("issues", []),
            }
        except RateLimitError as e:
            if attempt < 5:
                delay = min(2.0 * (2 ** attempt) + random.random() * 1.0, 60.0)
                time.sleep(delay)
                continue
            logging.error(f"OpenAI rate limit exceeded after 5 retries: {e}")
            return {"score": 50, "reason": f"OpenAI rate limit error: {e}", "issues": []}
        except Exception as e:
            return {"score": 50, "reason": f"OpenAI error: {e}", "issues": []}


def generate_seo_rewrite(url: str, issue_type: str | None = None) -> dict[str, Any]:
    """Crawl a page on-the-fly and generate optimized SEO copy via OpenAI tailored to the issue.
    Suggestions are cached in the database (seo_audit_ai_rewrites) to prevent repeated OpenAI calls.
    """
    issue_type_key = issue_type or "default"
    
    # 1. Check cache first
    try:
        with get_db() as conn:
            cached = conn.execute(
                "SELECT suggestion_json FROM seo_audit_ai_rewrites WHERE url=? AND issue_type=?",
                (url, issue_type_key)
            ).fetchone()
            if cached:
                return json.loads(cached["suggestion_json"])
    except Exception as cache_err:
        logging.error(f"[SEO Rewrite Cache] Check failed: {cache_err}")

    # 2. Crawl and generate if not cached
    crawl_data = crawl_page(url)
    if crawl_data.get("error") or (crawl_data.get("status_code") and crawl_data["status_code"] >= 400):
        err = crawl_data.get("error") or f"HTTP status {crawl_data.get('status_code')}"
        raise ValueError(f"Failed to crawl URL: {err}")

    # Customize Prompt based on the specific issue type
    if issue_type == "missing_alt":
        system_prompt = (
            "You are an expert e-commerce SEO optimizer.\n"
            "Review the product page context and list of image URLs, then generate descriptive, "
            "search-optimized alt text for each image. Keep alt text under 80 characters.\n"
            "Return ONLY a raw valid JSON object with NO markdown code blocks or backticks. JSON format:\n"
            "{\n"
            "  \"optimized_alt_texts\": [\n"
            "    {\"image_url\": \"URL of the image\", \"alt_text\": \"Descriptive alt tag text\"}\n"
            "  ]\n"
            "}"
        )
        user_prompt = (
            f"URL: {url}\n"
            f"Product Title: {crawl_data.get('title') or '(missing)'}\n"
            f"Product H1: {crawl_data.get('h1') or '(missing)'}\n"
            f"Product Description: {crawl_data.get('body_text') or '(no content found)'}\n\n"
            f"Images missing alt text:\n" + "\n".join(crawl_data.get("images_without_alt", []))
        )
    elif issue_type == "hreflang_missing":
        system_prompt = (
            "You are an expert international SEO technician.\n"
            "Generate localized hreflang tags for this page. Recommend appropriate tags targeting "
            "relevant language markets (e.g. English 'en', English US 'en-us', French 'fr', Spanish 'es', and 'x-default' fallback).\n"
            "Return ONLY a raw valid JSON object with NO markdown code blocks or backticks. JSON format:\n"
            "{\n"
            "  \"optimized_hreflangs\": [\n"
            "    \"<link rel=\\\"alternate\\\" hreflang=\\\"en\\\" href=\\\"https://www.thedressoutlet.com/...\\\" />\"\n"
            "  ]\n"
            "}"
        )
        user_prompt = f"URL to internationalize: {url}"
    else:
        # Default full rewrite
        system_prompt = (
            "You are an expert e-commerce SEO copywriter.\n"
            "Generate a highly optimized, compelling title tag, meta description, H1 header, "
            "and rich HTML product description based on the current content. "
            "Return ONLY a raw valid JSON object with NO markdown code blocks or backticks. JSON format:\n"
            "{\n"
            "  \"optimized_title\": \"SEO title (50-60 chars) incorporating key search terms\",\n"
            "  \"optimized_meta_description\": \"Compelling meta description (120-155 chars) with a clear CTA\",\n"
            "  \"optimized_h1\": \"Optimized H1 header (e.g. Product Title)\",\n"
            "  \"optimized_body\": \"Detailed description in clean HTML (e.g., using <p> and <ul> tags), naturally integrating keywords, highlighting key product benefits, and formatted for maximum readability.\"\n"
            "}"
        )
        user_prompt = (
            f"URL: {url}\n"
            f"Current Title: {crawl_data.get('title') or '(missing)'}\n"
            f"Current Meta Description: {crawl_data.get('meta_description') or '(missing)'}\n"
            f"Current H1: {crawl_data.get('h1') or '(missing)'}\n"
            f"Current Word Count: {crawl_data.get('word_count', 0)}\n\n"
            f"Current Content to Rewrite:\n{crawl_data.get('body_text') or '(no content found)'}"
        )

    try:
        from services.ai_utils import call_llm_with_fallback
        resp = call_llm_with_fallback(
            model=READABILITY_MODEL,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            temperature=0.2,
            max_tokens=1000,
        )
        raw = resp.choices[0].message.content or "{}"
        raw = raw.strip().removeprefix("```json").removesuffix("```").strip()
        data = json.loads(raw)
        
        result = {
            "success": True,
            "url": url,
            "issue_type": issue_type,
            "current": {
                "title": crawl_data.get("title") or "",
                "meta_description": crawl_data.get("meta_description") or "",
                "h1": crawl_data.get("h1") or "",
                "body": crawl_data.get("body_text") or "",
                "images_without_alt": crawl_data.get("images_without_alt") or []
            },
            "optimized": {
                "title": data.get("optimized_title", ""),
                "meta_description": data.get("optimized_meta_description", ""),
                "h1": data.get("optimized_h1", ""),
                "body": data.get("optimized_body", ""),
                "alt_texts": data.get("optimized_alt_texts", []),
                "hreflangs": data.get("optimized_hreflangs", []),
            }
        }
        
        # Save to database cache
        try:
            with get_db() as conn:
                conn.execute(
                    "INSERT OR REPLACE INTO seo_audit_ai_rewrites (url, issue_type, suggestion_json) VALUES (?, ?, ?)",
                    (url, issue_type_key, json.dumps(result))
                )
        except Exception as save_err:
            logging.error(f"[SEO Rewrite Cache] Save failed: {save_err}")
            
        return result
        
    except Exception as e:
        return {
            "success": False,
            "error": f"OpenAI generation failed: {e}",
            "current": {
                "title": crawl_data.get("title") or "",
                "meta_description": crawl_data.get("meta_description") or "",
                "h1": crawl_data.get("h1") or "",
                "body": crawl_data.get("body_text") or "",
                "images_without_alt": crawl_data.get("images_without_alt") or []
            }
        }


# ── Duplicate detection ─────────────────────────────────────────

def _content_fingerprint(text: str) -> str:
    """Normalize text to a fingerprint for duplicate comparison."""
    text = text.lower()
    text = re.sub(r"[^a-z0-9\s]", "", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text[:5000]


def detect_duplicates(pages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Compare page body texts and return duplicate clusters.
    
    Returns list of clusters: {cluster_id: int, pages: [url, ...], similarity: float}
    """
    fingerprints: list[tuple[int, str, str]] = []
    for i, p in enumerate(pages):
        url = p.get("url", "")
        fp = _content_fingerprint(p.get("body_text", ""))
        if fp:
            fingerprints.append((i, url, fp))

    clusters: list[dict[str, Any]] = []
    cluster_id = 0
    compared = set()

    for i in range(len(fingerprints)):
        if i in compared:
            continue
        idx_i, url_i, fp_i = fingerprints[i]
        group = [url_i]
        compared.add(i)

        for j in range(i + 1, len(fingerprints)):
            if j in compared:
                continue
            idx_j, url_j, fp_j = fingerprints[j]
            # Simple prefix overlap check (fast, O(n²) but fingerprint is 5000 chars)
            min_len = min(len(fp_i), len(fp_j))
            if min_len < 50:
                continue
            overlap = sum(1 for a, b in zip(fp_i[:min_len], fp_j[:min_len]) if a == b)
            similarity = overlap / min_len
            if similarity > 0.85:
                group.append(url_j)
                compared.add(j)

        if len(group) > 1:
            clusters.append({
                "cluster_id": cluster_id,
                "pages": group,
                "similarity": round(similarity, 3),
                "count": len(group),
            })
            cluster_id += 1

    return clusters


# ── Sitemap ──────────────────────────────────────────────────────

_STORE_DOMAINS = {
    "tdo": "thedressoutlet",
    "wdo": "wdress",
    "kos": "kosshops",
    "im": "itsme",
}


def _get_store_domain(store: str) -> str:
    if store not in _STORE_DOMAINS:
        raise ValueError(f"Invalid store code: '{store}'")
    return _STORE_DOMAINS[store]


def _sitemap_url(store: str) -> str:
    domain = _get_store_domain(store)
    return f"https://www.{domain}.com/sitemap.xml"


def _url_hash(url: str) -> str:
    return hashlib.sha256(url.encode("utf-8")).hexdigest()[:16]


def _page_type(url: str) -> str:
    path = urlparse(url).path
    if "/products/" in path:
        return "product"
    if "/collections/" in path:
        return "collection"
    if "/blogs/" in path:
        return "blog"
    if "/pages/" in path:
        return "page"
    return "other"


# ── Sitemap & Parsing ──────────────────────────────────────────

def _parse_lastmod_naive(lastmod_str: str | None) -> datetime | None:
    if not lastmod_str:
        return None
    try:
        s = lastmod_str.strip()
        if s.endswith('Z'):
            s = s[:-1] + '+00:00'
        dt = datetime.fromisoformat(s)
        return dt.replace(tzinfo=None)
    except Exception:
        try:
            dt_part = lastmod_str.split('T')[0]
            return datetime.strptime(dt_part, "%Y-%m-%d")
        except Exception:
            return None


def _sitemap_retry_get(url: str, headers: dict, timeout: int = 15) -> requests.Response | None:
    """GET a sitemap URL with exponential backoff + jitter on 429/5xx/connection errors."""
    retries = 5
    base_backoff = 1.0
    max_backoff = 60.0
    jitter_max = 1.0
    for attempt in range(retries + 1):
        try:
            resp = requests.get(url, headers=headers, timeout=timeout)
        except requests.RequestException as e:
            if attempt < retries:
                delay = min(base_backoff * (2 ** attempt) + random.random() * jitter_max, max_backoff)
                logging.warning(f"Sitemap connection error on {url} (attempt {attempt + 1}/{retries + 1}): {e} — retrying in {delay:.1f}s")
                time.sleep(delay)
                continue
            logging.error(f"Sitemap connection error on {url} — exhausted retries: {e}")
            return None
        if resp.status_code == 429:
            retry_after = float(resp.headers.get("Retry-After", 5))
            if attempt < retries:
                delay = min(retry_after + random.random() * jitter_max, max_backoff)
                logging.warning(f"Sitemap rate limited (429) on {url} (attempt {attempt + 1}/{retries + 1}) — retrying in {delay:.1f}s")
                time.sleep(delay)
                continue
            logging.error(f"Sitemap rate limited (429) on {url} — exhausted retries")
            return None
        if resp.status_code >= 500:
            if attempt < retries:
                delay = min(base_backoff * (2 ** attempt) + random.random() * jitter_max, max_backoff)
                logging.warning(f"Sitemap server error {resp.status_code} on {url} (attempt {attempt + 1}/{retries + 1}) — retrying in {delay:.1f}s")
                time.sleep(delay)
                continue
            logging.error(f"Sitemap server error {resp.status_code} on {url} — exhausted retries")
            return None
        return resp
    return None


def _parse_sitemap_index_xml(url: str) -> list[str]:
    """Fetch the sitemap index and return all child sitemap locs."""
    try:
        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        }
        resp = _sitemap_retry_get(url, headers)
        if resp is None:
            return []
        resp.raise_for_status()
        soup = BeautifulSoup(resp.text, "xml")
        locs = [l.get_text(strip=True) for l in soup.find_all("loc")]
        return locs
    except Exception as e:
        logging.error(f"Error parsing sitemap index {url}: {e}")
        return []


def _parse_child_sitemap_xml(url: str) -> list[dict[str, Any]]:
    """Fetch a child sitemap and return list of dicts with {'url': loc, 'lastmod': lastmod, 'image_url': image_url}."""
    try:
        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        }
        resp = _sitemap_retry_get(url, headers)
        if resp is None:
            return []
        resp.raise_for_status()
        soup = BeautifulSoup(resp.text, "xml")
        entries = []
        for url_node in soup.find_all("url"):
            loc_node = url_node.find("loc")
            if not loc_node:
                continue
            loc = loc_node.get_text(strip=True)
            lastmod_node = url_node.find("lastmod")
            lastmod = lastmod_node.get_text(strip=True) if lastmod_node else None

            # Robust namespace-aware image tag extraction
            image_url = None
            img_nodes = url_node.find_all(lambda tag: tag.name == 'image' or 'image' in tag.name)
            if img_nodes:
                for img_node in img_nodes:
                    loc_nodes = img_node.find_all(lambda tag: tag.name == 'loc' or 'loc' in tag.name)
                    if loc_nodes:
                        image_url = loc_nodes[0].get_text(strip=True)
                        break

            entries.append({"url": loc, "lastmod": lastmod, "image_url": image_url})
        return entries
    except Exception as e:
        logging.error(f"Error parsing child sitemap {url}: {e}")
        return []


_HTML_EXTENSIONS = {"", ".html", ".htm", ".php", ".asp", ".aspx", ".jsp", ".shtml"}


def _has_html_ext(url: str) -> bool:
    """Check if the URL path has a non-HTML extension (e.g. .md, .pdf, .jpg)."""
    path = urlparse(url).path
    name = path.rstrip("/").rsplit("/", 1)[-1] if "/" in path else path
    ext = name.rsplit(".", 1)[-1] if "." in name else ""
    return ext.lower() in _HTML_EXTENSIONS


def fetch_all_sitemap_details(store: str) -> list[dict[str, Any]]:
    """Fetch the sitemap index, follow every child sitemap, return all store page info:
    [{'url': str, 'lastmod': str | None}]
    """
    domain = _get_store_domain(store)
    expected_prefix = f"https://www.{domain}.com/"

    index_url = _sitemap_url(store)
    child_sitemaps = _parse_sitemap_index_xml(index_url)
    if not child_sitemaps:
        # Fallback: maybe it's a flat sitemap
        flat = _parse_child_sitemap_xml(index_url)
        return [entry for entry in flat if entry["url"].startswith(expected_prefix) and _has_html_ext(entry["url"])]

    # Fetch child sitemaps concurrently
    with ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(_parse_child_sitemap_xml, child_sitemaps))

    all_entries: list[dict[str, Any]] = []
    for entries in results:
        for entry in entries:
            u = entry["url"]
            if u.startswith(expected_prefix) and _has_html_ext(u):
                all_entries.append(entry)

    return all_entries


def _get_known_url_hashes(store: str) -> set[str]:
    """Return set of SHA256 hashes for all active known URLs."""
    with get_db() as conn:
        rows = conn.execute(
            "SELECT url_hash FROM seo_audit_known_urls WHERE store=? AND active=1",
            (store,),
        ).fetchall()
    return {r["url_hash"] for r in rows}


def _store_new_urls(urls: list[dict[str, Any]]):
    """Insert newly discovered URLs into seo_audit_known_urls (batched)."""
    if not urls:
        return
    with get_db() as conn:
        for i in range(0, len(urls), 500):
            chunk = urls[i:i + 500]
            rows = [
                (u["url"], u["hash"], u["store"], u["page_type"], u["last_modified"], u["image_url"])
                for u in chunk
            ]
            conn.executemany(
                """INSERT OR IGNORE INTO seo_audit_known_urls
                   (url, url_hash, store, page_type, first_seen, last_seen, active, last_modified, image_url)
                   VALUES (?,?,?,?, datetime('now'), datetime('now'), 1, ?, ?)""",
                rows,
            )


def _update_known_urls_lastmod(store: str, updates: list[dict[str, Any]]):
    """Update last_modified, image_url, and last_seen for existing URLs (batched)."""
    if not updates:
        return
    with get_db() as conn:
        for i in range(0, len(updates), 500):
            chunk = updates[i:i + 500]
            rows = [(u["last_modified"], u["image_url"], store, u["hash"]) for u in chunk]
            conn.executemany(
                """UPDATE seo_audit_known_urls
                   SET last_modified=?, image_url=?, last_seen=datetime('now'), active=1
                   WHERE store=? AND url_hash=?""",
                rows,
            )


def _mark_removed_urls(store: str, active_hashes: set[str]):
    """Mark URLs that existed before but are no longer in the sitemap as inactive."""
    if not active_hashes:
        return
    with get_db() as conn:
        known = conn.execute(
            "SELECT url_hash FROM seo_audit_known_urls WHERE store=? AND active=1",
            (store,),
        ).fetchall()
    known_hashes = {r["url_hash"] for r in known}
    to_remove = known_hashes - active_hashes
    if not to_remove:
        return
    batch = list(to_remove)
    with get_db() as conn:
        for i in range(0, len(batch), 500):
            chunk = batch[i:i + 500]
            conn.execute(
                """UPDATE seo_audit_known_urls SET active=0
                   WHERE store=? AND url_hash IN ({})""".format(
                    ",".join("?" for _ in chunk)
                ),
                [store, *chunk],
            )


def _mark_urls_seen(store: str, hashes: set[str]):
    """Update last_seen timestamp for URLs that are still in the sitemap."""
    if not hashes:
        return
    with get_db() as conn:
        conn.execute(
            """UPDATE seo_audit_known_urls SET last_seen=datetime('now'), active=1
               WHERE store=? AND active=1""",
            (store,),
        )


def _get_urls_to_audit(store: str, days: int, limit: int | None = None, run_id: int | None = None) -> list[str]:
    """Fetch sitemap details, compare against known URLs, return only new/modified ones."""
    from datetime import timedelta
    all_entries = fetch_all_sitemap_details(store)
    if not all_entries:
        if run_id is not None:
            sitemap_url = _sitemap_url(store)
            try:
                with get_db() as conn:
                    conn.execute(
                        """INSERT INTO seo_audit_issues 
                           (run_id, url, issue_type, severity, field, expected, actual, description, recommendation)
                           VALUES (?, ?, 'sitemap_unreachable', 'critical', 'sitemap', 'Valid XML Sitemap index reachable', 'unreachable or empty', ?, ?)""",
                        (
                            run_id,
                            sitemap_url,
                            f"Failed to download or parse sitemap index: {sitemap_url}",
                            "Check storefront DNS, SSL certificate, and sitemap.xml permissions."
                        )
                    )
            except Exception as e:
                logging.error(f"Error saving sitemap issue to database: {e}")
        return []

    # Get known URLs from DB
    with get_db() as conn:
        rows = conn.execute(
            "SELECT url_hash, last_modified, image_url, active FROM seo_audit_known_urls WHERE store=?",
            (store,),
        ).fetchall()
    
    known_db = {
        r["url_hash"]: {
            "last_modified": r["last_modified"],
            "image_url": r["image_url"],
            "active": r["active"]
        } for r in rows
    }
    is_first_run = len(known_db) == 0

    threshold_date = datetime.now() - timedelta(days=days)

    urls_to_crawl: list[str] = []
    new_urls_to_store: list[dict[str, Any]] = []
    updated_urls_to_store: list[dict[str, Any]] = []
    current_hashes: set[str] = set()

    for entry in all_entries:
        url = entry["url"]
        h = _url_hash(url)
        current_hashes.add(h)

        sitemap_lastmod = entry["lastmod"]
        page_type = _page_type(url)

        if h not in known_db:
            # 1. New URL
            new_urls_to_store.append({
                "url": url,
                "hash": h,
                "store": store,
                "page_type": page_type,
                "last_modified": sitemap_lastmod,
                "image_url": entry.get("image_url"),
            })
            if is_first_run:
                # First run: crawl all URLs found in the sitemap
                urls_to_crawl.append(url)
            else:
                # Subsequent runs: crawl all newly added URLs
                urls_to_crawl.append(url)
        else:
            # 2. Existing URL
            db_lastmod = known_db[h]["last_modified"]
            db_image = known_db[h]["image_url"]
            db_active = known_db[h]["active"]
            sitemap_image = entry.get("image_url")

            should_crawl = False
            if not db_active:
                should_crawl = True

            if sitemap_lastmod != db_lastmod:
                sitemap_dt = _parse_lastmod_naive(sitemap_lastmod)
                db_dt = _parse_lastmod_naive(db_lastmod)
                if sitemap_dt and db_dt:
                    if sitemap_dt > db_dt:
                        should_crawl = True
                else:
                    should_crawl = True

            if should_crawl:
                urls_to_crawl.append(url)

            # Record latest sitemap lastmod ONLY if something actually changed
            if sitemap_lastmod != db_lastmod or sitemap_image != db_image or not db_active:
                updated_urls_to_store.append({
                    "hash": h,
                    "url": url,
                    "last_modified": sitemap_lastmod,
                    "image_url": sitemap_image,
                })

    # Save to database
    _store_new_urls(new_urls_to_store)

    # Slice the crawl list by limit first so we only process what is requested
    if limit is not None:
        urls_to_crawl = urls_to_crawl[:limit]

    # Filter updates to only the pages we are actually about to crawl!
    crawl_set = set(urls_to_crawl)
    batch_updates = [u for u in updated_urls_to_store if u["url"] in crawl_set]
    _update_known_urls_lastmod(store, batch_updates)

    # For URLs that are NOT in current sitemap but are active in DB, mark active=0
    _mark_removed_urls(store, current_hashes)

    # For existing unchanged URLs in sitemap, update their last_seen
    unchanged_hashes = current_hashes - {u["hash"] for u in new_urls_to_store} - {u["hash"] for u in batch_updates}
    _mark_urls_seen(store, unchanged_hashes)

    return urls_to_crawl
