"""
blog_scraper.py — Scrapes recent blog posts from fashion/formalwear sites.

Sites supported:
  • https://www.vogue.com/feed/rss
  • https://www.whowhatwear.com/rss
  • https://fashionista.com/feed
  • https://www.promgirl.com/blog

Returns 10 total posts (newest first) across all sources.
Each result: { title, url, source, source_url, published_date }
"""

import json
import re
import traceback
from datetime import datetime, timedelta, timezone
from typing import Optional

import requests
from bs4 import BeautifulSoup

# ── Shared request settings ───────────────────────────────────────────────────

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/124.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "en-US,en;q=0.9",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
}

REQUEST_TIMEOUT = 15  # seconds


def _fetch_html(url: str) -> Optional[str]:
    try:
        resp = requests.get(url, headers=HEADERS, timeout=REQUEST_TIMEOUT)
        resp.raise_for_status()
        return resp.text
    except Exception as exc:
        print(f"[blog_scraper] Failed to fetch {url}: {exc}")
        return None


def _cutoff(days: int) -> datetime:
    return datetime.now(tz=timezone.utc) - timedelta(days=days)


def _parse_date(raw: str) -> Optional[datetime]:
    """Try a variety of common date string formats."""
    raw = (raw or "").strip()
    if not raw:
        return None

    # ISO 8601 variants e.g. 2025-06-04T12:00:00Z or 2025-06-04
    for fmt in (
        "%Y-%m-%dT%H:%M:%S%z",
        "%Y-%m-%dT%H:%M:%SZ",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%d",
        "%B %d, %Y",
        "%b %d, %Y",
        "%b. %d, %Y",
        "%d %B %Y",
        "%d %b %Y",
    ):
        try:
            dt = datetime.strptime(raw, fmt)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt
        except ValueError:
            pass
    return None


def _parse_rss(resp_text: str, source_name: str, source_url: str, cutoff_dt: datetime) -> list[dict]:
    """Generic RSS/Atom parser — works for any standard RSS 2.0 feed."""
    import xml.etree.ElementTree as ET
    import email.utils

    results: list[dict] = []
    try:
        root = ET.fromstring(resp_text.encode("utf-8"))
        channel = root.find("channel")
        items = channel.findall("item") if channel is not None else root.findall(".//item")

        for item in items:
            title_el = item.find("title")
            link_el = item.find("link")
            pub_date_el = item.find("pubDate")

            title = (title_el.text or "").strip() if title_el is not None else ""
            link = (link_el.text or "").strip() if link_el is not None else ""
            pub_date_str = (pub_date_el.text or "").strip() if pub_date_el is not None else ""

            if not title or not link:
                continue

            pub_dt = None
            if pub_date_str:
                try:
                    pub_dt = email.utils.parsedate_to_datetime(pub_date_str)
                except Exception:
                    pub_dt = _parse_date(pub_date_str)

            if pub_dt and pub_dt < cutoff_dt:
                continue

            results.append({
                "title": title,
                "url": link,
                "source": source_name,
                "source_url": source_url,
                "published_date": pub_dt.date().isoformat() if pub_dt else None,
            })
    except Exception as exc:
        print(f"[blog_scraper] Error parsing RSS for {source_name}: {exc}")
        traceback.print_exc()

    return results


# ── Vogue ─────────────────────────────────────────────────────────────────────

def _scrape_vogue(days: int) -> list[dict]:
    """Vogue RSS feed."""
    cutoff_dt = _cutoff(days)
    for feed_url in ("https://www.vogue.com/feed/rss", "https://www.vogue.com/rss/feeds/allcontent.xml"):
        text = _fetch_html(feed_url)
        if text and "<item>" in text:
            results = _parse_rss(text, "Vogue", "https://www.vogue.com/", cutoff_dt)
            if results:
                return results
    return []


# ── Who What Wear ─────────────────────────────────────────────────────────────

def _scrape_whowhatwear(days: int) -> list[dict]:
    """WhoWhatWear RSS feed."""
    cutoff_dt = _cutoff(days)
    text = _fetch_html("https://www.whowhatwear.com/rss")
    if not text:
        return []
    return _parse_rss(text, "Who What Wear", "https://www.whowhatwear.com/", cutoff_dt)


# ── Fashionista ───────────────────────────────────────────────────────────────

def _scrape_fashionista(days: int) -> list[dict]:
    """Fashionista RSS feed."""
    cutoff_dt = _cutoff(days)
    text = _fetch_html("https://fashionista.com/feed")
    if not text:
        return []
    return _parse_rss(text, "Fashionista", "https://fashionista.com/", cutoff_dt)


# ── PromGirl ──────────────────────────────────────────────────────────────────

def _scrape_promgirl(days: int) -> list[dict]:
    """
    PromGirl blog at https://www.promgirl.com/blog
    Scrape article cards from the blog listing page.
    """
    url = "https://www.promgirl.com/blog"
    html = _fetch_html(url)
    if not html:
        return []

    soup = BeautifulSoup(html, "html.parser")
    cutoff_dt = _cutoff(days)
    results: list[dict] = []

    # Try common blog card patterns
    articles = (
        soup.find_all("article")
        or soup.find_all(class_=re.compile(r"post|blog.card|article|entry", re.I))
    )
    if not articles:
        articles = soup.find_all("div", class_=re.compile(r"post|blog|entry|card", re.I))

    for art in articles[:30]:
        heading = art.find(["h1", "h2", "h3", "h4"])
        if not heading:
            continue
        a_tag = art.find("a", href=True)
        if not a_tag:
            continue
        title = heading.get_text(strip=True)
        href = a_tag["href"]
        if not href.startswith("http"):
            href = "https://www.promgirl.com" + href

        time_tag = art.find("time")
        date_str = ""
        if time_tag:
            date_str = time_tag.get("datetime") or time_tag.get_text(strip=True)
        if not date_str:
            date_el = art.find(class_=re.compile(r"date|time|published|meta", re.I))
            date_str = date_el.get_text(strip=True) if date_el else ""

        pub_dt = _parse_date(date_str)
        if pub_dt and pub_dt < cutoff_dt:
            continue

        results.append({
            "title": title,
            "url": href,
            "source": "PromGirl",
            "source_url": url,
            "published_date": pub_dt.date().isoformat() if pub_dt else None,
        })

    return results


# ── Jovani ────────────────────────────────────────────────────────────────────

def _scrape_jovani(days: int) -> list[dict]:
    """Jovani blog — try RSS first, fall back to HTML scraping."""
    cutoff_dt = _cutoff(days)

    # Try RSS
    text = _fetch_html("https://www.jovani.com/blog/feed/rss")
    if text and "<item>" in text:
        return _parse_rss(text, "Jovani", "https://www.jovani.com/", cutoff_dt)

    # Fallback: scrape blog listing
    html = _fetch_html("https://www.jovani.com/blog")
    if not html:
        return []
    soup = BeautifulSoup(html, "html.parser")
    results: list[dict] = []
    articles = (
        soup.find_all("article")
        or soup.find_all(class_=re.compile(r"post|blog.card|article|entry", re.I))
    )
    if not articles:
        articles = soup.find_all("div", class_=re.compile(r"post|blog|entry|card", re.I))
    for art in articles[:30]:
        heading = art.find(["h1", "h2", "h3", "h4"])
        if not heading:
            continue
        a_tag = art.find("a", href=True)
        if not a_tag:
            continue
        title = heading.get_text(strip=True)
        href = a_tag["href"]
        if not href.startswith("http"):
            href = "https://www.jovani.com" + href
        time_tag = art.find("time")
        date_str = ""
        if time_tag:
            date_str = time_tag.get("datetime") or time_tag.get_text(strip=True)
        if not date_str:
            date_el = art.find(class_=re.compile(r"date|time|published|meta", re.I))
            date_str = date_el.get_text(strip=True) if date_el else ""
        pub_dt = _parse_date(date_str)
        if pub_dt and pub_dt < cutoff_dt:
            continue
        results.append({
            "title": title,
            "url": href,
            "source": "Jovani",
            "source_url": "https://www.jovani.com/",
            "published_date": pub_dt.date().isoformat() if pub_dt else None,
        })
    return results


# ── InStyle ───────────────────────────────────────────────────────────────────

def _scrape_instyle(days: int) -> list[dict]:
    """InStyle clothing RSS feed."""
    cutoff_dt = _cutoff(days)
    for feed_url in (
        "https://feeds-api.people.inc/v1/rss/google/8e4da836-f458-4776-856b-0a481d6dc617",
        "https://www.instyle.com/feed/rss",
        "https://www.instyle.com/feed",
    ):
        text = _fetch_html(feed_url)
        if text and "<item>" in text:
            results = _parse_rss(text, "InStyle", "https://www.instyle.com/", cutoff_dt)
            if results:
                return results
    return []


# ── The Zoe Report ────────────────────────────────────────────────────────────

def _scrape_zoereport(days: int) -> list[dict]:
    """The Zoe Report RSS feed."""
    cutoff_dt = _cutoff(days)
    for feed_url in (
        "https://www.thezoereport.com/rss",
        "https://www.thezoereport.com/feed/rss",
        "https://www.thezoereport.com/feed",
    ):
        text = _fetch_html(feed_url)
        if text and "<item>" in text:
            results = _parse_rss(text, "The Zoe Report", "https://www.thezoereport.com/", cutoff_dt)
            if results:
                return results
    return []


# ── Public API ────────────────────────────────────────────────────────────────

SCRAPERS = {
    "vogue":       _scrape_vogue,
    "whowhatwear": _scrape_whowhatwear,
    "fashionista": _scrape_fashionista,
    "promgirl":    _scrape_promgirl,
    "jovani":      _scrape_jovani,
    "instyle":     _scrape_instyle,
    "zoereport":   _scrape_zoereport,
}


def scrape_trending_blog_posts(days: int = 4) -> dict:
    """
    Scrape all configured sites in parallel.
    - Takes up to 3 posts per source.
    - Returns the 10 most recent posts overall, ensuring every source
      that has posts is represented (at least 1 post each).
    """
    from concurrent.futures import ThreadPoolExecutor

    all_posts: list[dict] = []
    errors: dict[str, str] = {}

    def _scrape_site(site_name, scraper_fn):
        try:
            posts = scraper_fn(days)
            if not posts:
                posts = scraper_fn(365)
            return site_name, posts, None
        except Exception as exc:
            import sys
            traceback.print_exc(file=sys.stderr)
            return site_name, [], str(exc)

    with ThreadPoolExecutor(max_workers=len(SCRAPERS)) as executor:
        futures = [executor.submit(_scrape_site, name, fn) for name, fn in SCRAPERS.items()]
        for f in futures:
            site_name, posts, err = f.result()
            if err:
                errors[site_name] = err
            else:
                all_posts.extend(posts[:3])
                print(f"[blog_scraper] {site_name}: contributing {min(len(posts), 3)} posts")

    # Deduplicate by URL
    seen: set[str] = set()
    unique_posts: list[dict] = []
    for p in all_posts:
        if p["url"] not in seen:
            seen.add(p["url"])
            unique_posts.append(p)
    # Group posts by source
    by_source: dict[str, list[dict]] = {}
    for p in unique_posts:
        by_source.setdefault(p["source"], []).append(p)

    # Sort each source's posts by date (newest first)
    for src in by_source:
        by_source[src].sort(
            key=lambda p: p.get("published_date") or "",
            reverse=True,
        )

    # Round 1: take the newest post from each source (ensures all sites represented)
    final: list[dict] = []
    for src in list(by_source.keys()):
        if by_source[src]:
            final.append(by_source[src].pop(0))

    # Round 2: collect all remaining posts, sort by date, fill up to 10
    remainder: list[dict] = []
    for src in by_source:
        remainder.extend(by_source[src])
    remainder.sort(
        key=lambda p: p.get("published_date") or "",
        reverse=True,
    )
    final.extend(remainder[:10 - len(final)])

    return {
        "posts": final,
        "errors": errors,
        "scraped_at": datetime.now(tz=timezone.utc).isoformat(),
        "days": days,
    }


def enhance_posts_with_ai(posts: list[dict]) -> list[dict]:
    """
    Send scraped blog post titles to OpenAI for rewriting into fresh,
    unique fashion/dress topic ideas to avoid plagiarism/copyright issues.
    Each post gets an `ai_title` field added.
    """
    from services.blog_topics import OPENAI_AVAILABLE, settings
    from services.llm_fallback import chat_completion_with_fallback, is_llm_configured

    if not OPENAI_AVAILABLE or not is_llm_configured() or not posts:
        # Fallback: use original titles
        for p in posts:
            p["ai_title"] = p["title"]
        return posts

    titles_text = "\n".join(f"{i+1}. {p['title']}" for i, p in enumerate(posts))

    system_prompt = """You are a fashion content strategist for thedressoutlet.com.
Your job is to rewrite scraped blog post titles into FRESH, UNIQUE topic ideas about women's dresses, prom, evening, bridal, and formal wear.
Rules:
- Rewrite each title completely — different wording, same general theme
- Never copy the original title verbatim
- Keep every topic strictly about women's dresses / fashion
- The word "dress" MUST appear in EVERY title
- Output ONLY valid JSON, no markdown"""

    user_prompt = f"""Rewrite each of these scraped blog post titles into a unique, original fashion/dress topic idea.
Use different wording so there is NO plagiarism or copyright issue.
Keep the same general theme but make it fresh and specific to prom dresses, evening gowns, bridal wear, or formal fashion.

Titles to rewrite:
{titles_text}

Return JSON in this shape:
{{"topics": [{{"index": 1, "ai_title": "<rewritten title>"}}, ...]}}"""

    try:
        response = chat_completion_with_fallback(
            model=settings.OPENAI_MODEL_INSIGHTS,
            operation="blog_scraper.enhance_posts_with_ai",
            openai_timeout=30,
            deepseek_timeout=30,
            max_tokens=2000,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            response_format={"type": "json_object"},
        )
        raw = response.choices[0].message.content.strip()
        data = json.loads(raw)
        topic_map = {}
        for t in data.get("topics", []):
            topic_map[t["index"]] = t.get("ai_title", "")
        for i, p in enumerate(posts):
            p["ai_title"] = topic_map.get(i + 1, p["title"])
    except Exception as exc:
        print(f"[blog_scraper] AI enhancement failed: {exc}")
        traceback.print_exc()
        for p in posts:
            p["ai_title"] = p["title"]

    return posts

