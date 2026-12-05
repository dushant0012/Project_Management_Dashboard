# Loaded with the other parts of this package. Names defined above are shared.
"""
Content dashboard routes — work logs, blog pipeline, content data.
"""
import hashlib
import json
import re
import sqlite3
import threading
import time
from urllib.parse import urlparse, unquote
import requests
from pathlib import Path
from fastapi import APIRouter, BackgroundTasks, Body, Depends, HTTPException, Query
from fastapi.responses import JSONResponse

from auth import require_dashboard_feature, require_section
from database import get_db
from services.sheets import read_sheet_as_dicts, parse_num
from services.ai_review import run_ai_review, queue_review, _mark_pending, type_to_team_label, type_to_dept, TEAM_LABEL
from config import settings

router = APIRouter(prefix="/api/content", tags=["content"])


def _content_url_path(url: str | None) -> str:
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



_semrush_table_ready = False


def _ensure_content_semrush_table(conn: sqlite3.Connection | None = None) -> None:
    """Create the Semrush table once. Running CREATE TABLE on every list
    request takes the write lock, so on the server it waits behind the
    catalog sync and the same endpoint that is instant locally stalls."""
    global _semrush_table_ready
    if _semrush_table_ready:
        return
    from database import app_tables_exist, remember_app_tables

    if app_tables_exist(None, "content_semrush_metrics"):
        _semrush_table_ready = True
        return
    sql = """
        CREATE TABLE IF NOT EXISTS content_semrush_metrics (
            path TEXT PRIMARY KEY,
            url TEXT,
            volume INTEGER DEFAULT 0,
            position INTEGER DEFAULT 0,
            previous_position REAL DEFAULT 0,
            rank_change REAL DEFAULT 0,
            keyword_count INTEGER DEFAULT 0,
            synced_at TEXT
        )
    """
    if conn is not None:
        conn.execute(sql)
    else:
        from database import get_db

        with get_db(write=True) as write_conn:
            write_conn.execute(sql)
    remember_app_tables(None, "content_semrush_metrics")
    _semrush_table_ready = True

_BLOG_ADMIN_LINK_CACHE: dict[str, str] = {}
_SHOPIFY_BLOGS_CACHE: dict[str, list[dict]] = {}
_SHOPIFY_ARTICLES_CACHE: dict[str, list[dict]] = {}


def _shopify_admin_store_slug(shop_domain: str | None) -> str:
    domain = (shop_domain or "thedressoutlet.myshopify.com").split(".", 1)[0]
    return domain or "thedressoutlet"


def _blog_handles_from_url(live_url: str | None) -> tuple[str, str] | None:
    raw = (live_url or "").strip()
    if not raw:
        return None
    try:
        parsed = urlparse(raw if raw.startswith(("http://", "https://")) else f"https://www.thedressoutlet.com{raw}")
        parts = [unquote(part) for part in parsed.path.strip("/").split("/") if part]
    except Exception:
        return None
    if len(parts) < 3 or parts[0].lower() != "blogs":
        return None
    return parts[1], parts[2]


def _fetch_shopify_paginated(url: str, headers: dict, params: dict | None = None) -> list[dict]:
    items: list[dict] = []
    next_url = url
    next_params = dict(params or {})
    while next_url:
        resp = requests.get(next_url, headers=headers, params=next_params, timeout=20)
        resp.raise_for_status()
        payload = resp.json()
        for value in payload.values():
            if isinstance(value, list):
                items.extend(value)
                break
        link = resp.headers.get("Link", "")
        next_url = ""
        next_params = None
        if 'rel="next"' in link:
            for part in link.split(","):
                if 'rel="next"' in part and "<" in part and ">" in part:
                    next_url = part.split("<", 1)[1].split(">", 1)[0]
                    break
    return items


def _resolve_blog_admin_href(live_url: str | None) -> str:
    handles = _blog_handles_from_url(live_url)
    if not handles:
        return ""
    cache_key = "/".join(handles).lower()
    cached = _BLOG_ADMIN_LINK_CACHE.get(cache_key)
    if cached:
        return cached

    try:
        from services.shopify_service import get_creds_with_valid_token

        creds = get_creds_with_valid_token("tdo")
        shop_domain = creds.get("shop_domain") or "thedressoutlet.myshopify.com"
        api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
        headers = {"X-Shopify-Access-Token": creds["access_token"], "Content-Type": "application/json"}
        blog_handle, article_handle = handles

        blogs_cache_key = f"{shop_domain}:{api_version}:blogs"
        blogs = _SHOPIFY_BLOGS_CACHE.get(blogs_cache_key)
        if blogs is None:
            blogs_url = f"https://{shop_domain}/admin/api/{api_version}/blogs.json"
            blogs = _fetch_shopify_paginated(blogs_url, headers, {"limit": 250})
            _SHOPIFY_BLOGS_CACHE[blogs_cache_key] = blogs
        blog = next((item for item in blogs if str(item.get("handle") or "").lower() == blog_handle.lower()), None)
        if not blog:
            return ""

        blog_id = str(blog.get("id") or "").strip()
        if not blog_id:
            return ""
        articles_cache_key = f"{shop_domain}:{api_version}:blog:{blog_id}:articles"
        articles = _SHOPIFY_ARTICLES_CACHE.get(articles_cache_key)
        if articles is None:
            articles_url = f"https://{shop_domain}/admin/api/{api_version}/blogs/{blog_id}/articles.json"
            articles = _fetch_shopify_paginated(articles_url, headers, {"limit": 250})
            _SHOPIFY_ARTICLES_CACHE[articles_cache_key] = articles
        article = next((item for item in articles if str(item.get("handle") or "").lower() == article_handle.lower()), None)
        if not article:
            return ""

        article_id = str(article.get("id") or "").strip()
        if not article_id:
            return ""
        admin_href = f"https://{shop_domain}/admin/articles/{article_id}"
        _BLOG_ADMIN_LINK_CACHE[cache_key] = admin_href
        return admin_href
    except Exception as exc:
        print(f"[Content] Blog admin link lookup failed for {live_url}: {exc}")
        return ""


_admin_warm_lock = threading.Lock()
_admin_warm_inflight: set[str] = set()
_admin_miss_until: dict[str, float] = {}


def _schedule_admin_link_warm(urls: list[str]) -> None:
    """Fill the in-memory Shopify article map off the request.

    The first lookup pages through every article in the blog. Doing that
    before the response returns is why a content load that is cached locally
    waits on Shopify from the server.
    """
    pending: list[str] = []
    with _admin_warm_lock:
        for url in urls:
            handles = _blog_handles_from_url(url)
            if not handles:
                continue
            key = "/".join(handles).lower()
            if key in _BLOG_ADMIN_LINK_CACHE or key in _admin_warm_inflight:
                continue
            if _admin_miss_until.get(key, 0) > time.monotonic():
                continue
            _admin_warm_inflight.add(key)
            pending.append(url)
    if not pending:
        return

    def _run() -> None:
        try:
            for url in pending:
                _resolve_blog_admin_href(url)
        finally:
            with _admin_warm_lock:
                for url in pending:
                    handles = _blog_handles_from_url(url)
                    if not handles:
                        continue
                    key = "/".join(handles).lower()
                    _admin_warm_inflight.discard(key)
                    if key not in _BLOG_ADMIN_LINK_CACHE:
                        _admin_miss_until[key] = time.monotonic() + 600

    threading.Thread(target=_run, name="content-admin-link-warm", daemon=True).start()


def _attach_content_admin_links(data_rows: list[dict]) -> None:
    missing: list[str] = []
    for row in data_rows:
        path = _content_url_path(row.get("live_url"))
        if not path.startswith("/blogs/"):
            row["admin_href"] = ""
            continue
        handles = _blog_handles_from_url(row.get("live_url"))
        cached = _BLOG_ADMIN_LINK_CACHE.get("/".join(handles).lower(), "") if handles else ""
        row["admin_href"] = cached
        if handles and not cached:
            missing.append(row.get("live_url") or "")
    if missing:
        _schedule_admin_link_warm(missing)


def _metrics_window(date_from: str | None, date_to: str | None) -> tuple[str, str, int]:
    """Inclusive analytics window (start, end, day_count) aligned with the page date picker."""
    from datetime import date, timedelta

    today = date.today()
    end = date.fromisoformat(date_to) if date_to else today
    start = date.fromisoformat(date_from) if date_from else (end - timedelta(days=29))
    if start > end:
        start, end = end, start
    span = (end - start).days + 1
    return start.isoformat(), end.isoformat(), span


@router.get("/dashboard-data")
def get_dashboard_data(user: dict = Depends(require_section("content"))):
    """Get static content dashboard data with live database overlays."""
    data_file = Path(__file__).parent.parent / "data" / "content-data.json"
    if data_file.exists():
        data = json.loads(data_file.read_text())
    else:
        data = {
            "kpis": {
                "health_score": 0,
                "articles_published_week": 0,
                "articles_in_progress": 0,
                "articles_in_review": 0,
                "missed_deadlines": 0,
                "avg_content_score": 0,
                "total_articles": 0,
            },
            "top_performing": [],
            "pipeline_in_review": [],
            "pipeline_published": [],
            "published_pipeline": [],
            "sections": [],
            "score_distribution": {"perfect": 0, "good": 0, "needs_work": 0, "poor": 0},
            "issue_breakdown": [],
            "alerts": [],
        }

    # Filter SEO alerts: meta title/description should not exceed 160 characters
    def _char_count(s: str) -> int:
        return len(s)
    data["alerts"] = [
        a for a in data.get("alerts", [])
        if not (a.get("type") == "seo" and _char_count(a.get("msg", "")) > 160)
    ]

    # Populate dynamic values from sqlite database
    try:
        with get_db() as conn:
            # Total articles in system
            total_articles = conn.execute("SELECT COUNT(*) FROM content_data").fetchone()[0]
            data["kpis"]["total_articles"] = total_articles

            # Avg content score
            avg_score_row = conn.execute("SELECT AVG(score) FROM content_reviews WHERE status = 'completed'").fetchone()
            avg_score = round(avg_score_row[0], 1) if avg_score_row and avg_score_row[0] is not None else 0.0
            data["kpis"]["avg_content_score"] = avg_score

            # Health score (pass rate = score >= 70 among completed reviews)
            total_completed = conn.execute("SELECT COUNT(*) FROM content_reviews WHERE status = 'completed'").fetchone()[0]
            if total_completed > 0:
                pass_count = conn.execute("SELECT COUNT(*) FROM content_reviews WHERE status = 'completed' AND score >= 70").fetchone()[0]
                health_score = int(round((pass_count * 100.0) / total_completed))
            else:
                health_score = 0
            data["kpis"]["health_score"] = health_score

            # Articles in review (pending or running status)
            in_review = conn.execute("SELECT COUNT(*) FROM content_reviews WHERE status IN ('pending', 'running')").fetchone()[0]
            data["kpis"]["articles_in_review"] = in_review

            # Calculate actual score distribution
            perfect = conn.execute("SELECT COUNT(*) FROM content_reviews WHERE status = 'completed' AND score = 100").fetchone()[0]
            good = conn.execute("SELECT COUNT(*) FROM content_reviews WHERE status = 'completed' AND score >= 80 AND score < 100").fetchone()[0]
            needs_work = conn.execute("SELECT COUNT(*) FROM content_reviews WHERE status = 'completed' AND score >= 60 AND score < 80").fetchone()[0]
            poor = conn.execute("SELECT COUNT(*) FROM content_reviews WHERE status = 'completed' AND score < 60").fetchone()[0]
            data["score_distribution"] = {
                "perfect": perfect,
                "good": good,
                "needs_work": needs_work,
                "poor": poor
            }

            # Recently Published via AI Pipeline
            db_pipeline = []
            rows = conn.execute("""
                SELECT cd.id, cd.date, cd.live_url, cd.employee, cd.status, cd.type, cd.process,
                       cr.score, cr.grade
                FROM content_data cd
                LEFT JOIN content_reviews cr ON cr.content_id = cd.id AND cr.status = 'completed'
                WHERE cd.live_url LIKE '%/blogs/%' AND cd.date IS NOT NULL AND cd.date != ''
                ORDER BY cd.date DESC, cd.id DESC
                LIMIT 20
            """).fetchall()

            for r in rows:
                url = r["live_url"]
                try:
                    from urllib.parse import urlparse
                    path = urlparse(url).path.strip('/')
                    parts = path.split('/')
                    if len(parts) >= 2 and parts[0] == 'blogs':
                        category = parts[1].replace('-', ' ').title()
                    else:
                        category = parts[-2].replace('-', ' ').title() if len(parts) >= 2 else 'Blogs'
                except Exception:
                    category = 'Blogs'

                source = r["employee"] if r["employee"] else (r["process"] if r["process"] else "AI Pipeline")

                db_pipeline.append({
                    "title": _slug_to_title(url),
                    "source": source,
                    "relevance": int(r["score"]) if r["score"] is not None else 75,
                    "published_at": r["date"],
                    "url": url,
                    "tags": [category.lower().replace(' ', '-')],
                    "blog_category": category
                })
            
            if db_pipeline:
                data["published_pipeline"] = db_pipeline

    except Exception as e:
        print(f"Error dynamically populating content dashboard: {e}")

    return JSONResponse(data)


@router.get("/pipeline")
def get_pipeline(user: dict = Depends(require_section("content"))):
    """Get blog pipeline data dynamically from the database."""
    data_file = Path(__file__).parent.parent / "data" / "dashboard-data.json"
    if data_file.exists():
        data = json.loads(data_file.read_text())
    else:
        data = {"pipeline": {"totalDrafts": 0, "statusCounts": {}, "publishedCount": 0, "allPublished": []}}

    try:
        with get_db() as conn:
            rows = conn.execute("""
                SELECT cd.id, cd.date, cd.live_url, cd.employee, cd.status, cd.type, cd.process,
                       cr.score, cr.grade
                FROM content_data cd
                LEFT JOIN content_reviews cr ON cr.content_id = cd.id AND cr.status = 'completed'
                WHERE cd.live_url LIKE '%/blogs/%' AND cd.date IS NOT NULL AND cd.date != ''
                ORDER BY cd.date DESC, cd.id DESC
                LIMIT 100
            """).fetchall()

            all_published = []
            for r in rows:
                url = r["live_url"]
                try:
                    from urllib.parse import urlparse
                    path = urlparse(url).path.strip('/')
                    parts = path.split('/')
                    if len(parts) >= 2 and parts[0] == 'blogs':
                        category = parts[1].replace('-', ' ').title()
                    else:
                        category = parts[-2].replace('-', ' ').title() if len(parts) >= 2 else 'Blogs'
                except Exception:
                    category = 'Blogs'

                source = r["process"] or "AI Pipeline"
                author = r["employee"] or "AI Assistant"

                all_published.append({
                    "title": _slug_to_title(url),
                    "section": category,
                    "date": r["date"],
                    "url": url,
                    "pageviews": 0,
                    "source": source,
                    "author": author,
                    "approvalStatus": "Published" if r["status"] in ("Posted", "Written and Posted") else "In Review"
                })

            if all_published:
                data["pipeline"]["allPublished"] = all_published
                data["pipeline"]["publishedCount"] = len([p for p in all_published if p["approvalStatus"] == "Published"])
                # Compute status counts dynamically
                counts = {}
                for p in all_published:
                    status = p["approvalStatus"]
                    counts[status] = counts.get(status, 0) + 1
                data["pipeline"]["statusCounts"] = counts
                data["pipeline"]["totalDrafts"] = len(all_published)

    except Exception as e:
        print(f"Error dynamically populating pipeline data: {e}")

    return JSONResponse(data)


@router.get("/work-logs")
def get_work_logs(user: dict = Depends(require_section("content"))):
    with get_db() as conn:
        rows = conn.execute(
            "SELECT * FROM work_logs ORDER BY date DESC LIMIT 200"
        ).fetchall()
    return [dict(r) for r in rows]


@router.post("/work-logs")
def add_work_log(data: dict, user: dict = Depends(require_section("content", need_edit=True))):
    with get_db(write=True) as conn:
        conn.execute("""
            INSERT INTO work_logs (date, employee_email, employee_name, category, count, notes)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(date, employee_email, category) DO UPDATE SET
                count = excluded.count, notes = excluded.notes, updated_at = datetime('now')
        """, (
            data["date"], data["employee_email"], data["employee_name"],
            data["category"], data.get("count", 0), data.get("notes", ""),
        ))
    return {"success": True}


@router.get("/blog-ideas")
def get_blog_ideas(user: dict = Depends(require_section("content"))):
    with get_db() as conn:
        rows = conn.execute("SELECT * FROM blog_ideas ORDER BY date DESC LIMIT 30").fetchall()
    return [dict(r) for r in rows]


# ── Daily author quotas (Content tab KPI) ────────────────────

DAILY_QUOTA_ITEMS: list[tuple[str, int, tuple[str, ...]]] = [
    ("Blogs", 10, ("Blogs", "Guest Blog")),
    ("Product", 45, ("Product",)),
    ("Meta Description", 45, ("Meta Description", "Meta", "Meta Desc")),
]

_CONTENT_TABLE_CACHE_TTL = 120
_CONTENT_QUOTA_CACHE_TTL = 120
_BLOG_TOPICS_CACHE_TTL = 300


def _content_cache_key(prefix: str, payload: dict) -> str:
    raw = json.dumps(payload, sort_keys=True, default=str, separators=(",", ":"))
    return f"{prefix}:{hashlib.sha1(raw.encode('utf-8')).hexdigest()}"


def _content_cache_get(key: str):
    try:
        from redis_cache import cache_get

        return cache_get(key)
    except Exception:
        return None


def _content_cache_set(key: str, value, ttl: int) -> None:
    try:
        from redis_cache import cache_set

        cache_set(key, value, ttl=ttl)
    except Exception:
        pass


def _content_cache_delete(pattern: str) -> None:
    try:
        from redis_cache import cache_delete_pattern

        cache_delete_pattern(pattern)
    except Exception:
        pass


def _pick_quota_date(
    conn,
    employee: str,
    preferred: str,
    date_from: str | None,
    date_to: str | None,
    base_table: str = "content_data",
) -> str:
    """Use preferred day; if empty, latest day in range with rows for this author."""
    n = conn.execute(
        f"SELECT COUNT(*) FROM {base_table} WHERE date = ? AND employee = ?",
        (preferred, employee),
    ).fetchone()[0]
    if n:
        return preferred
    sql = f"SELECT date FROM {base_table} WHERE employee = ?"
    params: list = [employee]
    if date_from:
        sql += " AND date >= ?"
        params.append(date_from)
    if date_to:
        sql += " AND date <= ?"
        params.append(date_to)
    sql += " ORDER BY date DESC LIMIT 1"
    row = conn.execute(sql, params).fetchone()
    return row["date"] if row else preferred


@router.get("/daily-quota")
def get_daily_quota(
    date: str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    employee: str | None = None,
    user: dict = Depends(require_section("content")),
):
    """Per-author daily quota progress (blogs / products / meta descriptions)."""
    from datetime import date as date_cls, timedelta

    preferred_date = date or date_to or date_cls.today().isoformat()
    range_from = date_from or preferred_date
    range_to = date_to or preferred_date
    try:
        period_days = (
            date_cls.fromisoformat(range_to) - date_cls.fromisoformat(range_from)
        ).days + 1
    except ValueError:
        period_days = 1
    period_days = max(period_days, 1)
    is_range = range_from != range_to
    cache_key = _content_cache_key("content:daily_quota:v3", {
        "date": preferred_date,
        "date_from": range_from,
        "date_to": range_to,
        "employee": employee or "",
    })
    cached = _content_cache_get(cache_key)
    if cached is not None:
        return cached

    with get_db() as conn:
        try:
            has_raw_rows = conn.execute("SELECT 1 FROM content_sheet_rows LIMIT 1").fetchone() is not None
        except Exception:
            has_raw_rows = False
        base_table = "content_sheet_rows" if has_raw_rows else "content_data"

        employees = [
            r["employee"]
            for r in conn.execute(
                f"""
                SELECT employee FROM {base_table}
                WHERE employee IS NOT NULL AND TRIM(employee) != ''
                GROUP BY employee
                ORDER BY COUNT(*) DESC
                """
            ).fetchall()
        ]

        if not employee:
            row = conn.execute(
                f"""
                SELECT employee FROM {base_table}
                WHERE date >= ? AND date <= ?
                  AND employee IS NOT NULL AND TRIM(employee) != ''
                GROUP BY employee
                ORDER BY COUNT(*) DESC
                LIMIT 1
                """,
                (range_from, range_to),
            ).fetchone()
            if not row:
                row = conn.execute(
                    f"""
                    SELECT employee FROM {base_table}
                    WHERE employee IS NOT NULL AND TRIM(employee) != ''
                    GROUP BY employee
                    ORDER BY COUNT(*) DESC
                    LIMIT 1
                    """
                ).fetchone()
            employee = row["employee"] if row else (employees[0] if employees else None)

        quota_date = preferred_date
        counts_by_type: dict[str, int] = {}
        blog_history: list[dict] = []
        if employee:
            if is_range:
                rows = conn.execute(
                    f"""
                    SELECT type, COUNT(*) AS n
                    FROM {base_table}
                    WHERE date >= ? AND date <= ? AND employee = ?
                    GROUP BY type
                    """,
                    (range_from, range_to, employee),
                ).fetchall()
                quota_date = range_to
            else:
                quota_date = _pick_quota_date(
                    conn, employee, preferred_date, range_from, range_to, base_table=base_table
                )
                rows = conn.execute(
                    f"""
                    SELECT type, COUNT(*) AS n
                    FROM {base_table}
                    WHERE date = ? AND employee = ?
                    GROUP BY type
                    """,
                    (quota_date, employee),
                ).fetchall()
            for r in rows:
                counts_by_type[(r["type"] or "").strip()] = r["n"]

            try:
                history_end = date_cls.fromisoformat(range_to)
            except ValueError:
                history_end = date_cls.today()
            history_start = history_end - timedelta(days=29)
            history_dates = [
                (history_start + timedelta(days=i)).isoformat()
                for i in range(30)
            ]
            blog_type_keys = DAILY_QUOTA_ITEMS[0][2]
            placeholders = ",".join("?" for _ in blog_type_keys)
            history_rows = conn.execute(
                f"""
                SELECT date, COUNT(*) AS n
                FROM {base_table}
                WHERE date >= ? AND date <= ?
                  AND employee = ?
                  AND type IN ({placeholders})
                GROUP BY date
                """,
                (history_dates[0], history_dates[-1], employee, *blog_type_keys),
            ).fetchall()
            history_counts = {r["date"]: int(r["n"] or 0) for r in history_rows}
            blog_history = [
                {
                    "date": d,
                    "done": history_counts.get(d, 0),
                    "target": DAILY_QUOTA_ITEMS[0][1],
                }
                for d in history_dates
            ]

    items = []
    total_target = 0
    total_done = 0
    total_remaining = 0
    for label, target, type_keys in DAILY_QUOTA_ITEMS:
        period_target = target * period_days
        done = sum(counts_by_type.get(t, 0) for t in type_keys)
        remaining = max(period_target - done, 0)
        total_target += period_target
        total_done += done
        total_remaining += remaining
        items.append({
            "type": label,
            "target": period_target,
            "daily_target": target,
            "done": done,
            "remaining": remaining,
            "pct": round(min(done / period_target, 1.0) * 100, 1) if period_target else 0.0,
        })

    try:
        _attach_content_admin_links(data_rows)
    except Exception as e:
        print(f"[Content] Admin link lookup failed: {e}")

    result = {
        "date": quota_date,
        "date_from": range_from,
        "date_to": range_to,
        "period_days": period_days,
        "preferred_date": preferred_date,
        "using_fallback_date": (not is_range) and quota_date != preferred_date,
        "employee": employee,
        "employees": employees,
        "items": items,
        "blog_history": blog_history,
        "totals": {
            "target": total_target,
            "done": total_done,
            "remaining": total_remaining,
            "pct": round(min(total_done / total_target, 1.0) * 100, 1) if total_target else 0.0,
        },
    }
    _content_cache_set(cache_key, result, ttl=_CONTENT_QUOTA_CACHE_TTL)
    return result


# ── Content data (row-per-task work log) ─────────────────────

_CONTENT_DATA_SELECT = """
    SELECT cd.*,
           COALESCE((
               SELECT SUM(ac.pageviews)
               FROM analytics_cache ac
               WHERE ac.date >= ? AND ac.date <= ?
                 AND (ac.url = cd.live_url OR ac.url = {live_url_path_sql})
           ), 0) AS pageviews_30d,
           COALESCE((
               SELECT SUM(ac.users)
               FROM analytics_cache ac
               WHERE ac.date >= ? AND ac.date <= ?
                 AND (ac.url = cd.live_url OR ac.url = {live_url_path_sql})
           ), 0) AS impressions_30d,
           COALESCE((
               SELECT SUM(ac.sessions)
               FROM analytics_cache ac
               WHERE ac.date >= ? AND ac.date <= ?
                 AND (ac.url = cd.live_url OR ac.url = {live_url_path_sql})
           ), 0) AS clicks_30d,
           COALESCE(cr.score, (
               SELECT cr2.score
               FROM content_reviews cr2
               JOIN content_data cd2 ON cd2.id = cr2.content_id
               WHERE cr2.status = 'completed'
                 AND cd2.live_url = cd.live_url
               ORDER BY cr2.completed_at DESC, cr2.id DESC
               LIMIT 1
           )) AS health_score,
           COALESCE(csm.volume, 0) AS semrush_volume,
           COALESCE(csm.position, 0) AS semrush_position,
           COALESCE(csm.previous_position, 0) AS semrush_previous_position,
           COALESCE(csm.rank_change, 0) AS semrush_rank_change,
           COALESCE(csm.keyword_count, 0) AS semrush_keyword_count,
           NULL AS avg_time_seconds
    FROM content_data cd
    LEFT JOIN content_reviews cr ON cr.content_id = cd.id AND cr.status = 'completed'
    LEFT JOIN content_semrush_metrics csm ON csm.path = lower(rtrim({live_url_path_sql}, '/'))
    WHERE {clause}
"""


def _enrich_avg_time_metrics(
    data_rows: list[dict],
    metrics_days: int,
    metrics_start: str,
    metrics_end: str,
) -> None:
    blog_paths = [
        _content_url_path(r.get("live_url"))
        for r in data_rows
        if "/blogs/" in _content_url_path(r.get("live_url"))
    ]
    if not blog_paths:
        return
    try:
        from services.ga4_service import fetch_blog_snapshot_metrics

        metrics = fetch_blog_snapshot_metrics(
            list(dict.fromkeys(blog_paths)),
            days=metrics_days,
            start_date=metrics_start,
            end_date=metrics_end,
        )
        for row in data_rows:
            path = _content_url_path(row.get("live_url"))
            if path in metrics:
                row["avg_time_seconds"] = metrics[path].get("avg_engagement_per_user", 0)
    except Exception as e:
        print(f"[Content] Average time lookup failed: {e}")


def _enrich_live_pageviews_for_missing(
    data_rows: list[dict],
    metrics_days: int,
    metrics_start: str,
    metrics_end: str,
) -> None:
    missing_rows = [
        r for r in data_rows
        if not int(r.get("pageviews_30d") or 0) and _content_url_path(r.get("live_url"))
    ]
    if not missing_rows:
        return

    try:
        import hashlib
        from concurrent.futures import ThreadPoolExecutor, as_completed
        from redis_cache import cache_get, cache_set
        from services.ga4_service import fetch_pageviews_for_url
    except Exception as e:
        print(f"[Content] Live pageviews lookup dependencies missing: {e}")
        return

    def process_single_row(row):
        url = row.get("live_url") or ""
        path = _content_url_path(url)
        cache_key = f"content_live_pageviews:v1:{metrics_start}:{metrics_end}:{hashlib.sha1(path.encode('utf-8')).hexdigest()}"
        try:
            cached = cache_get(cache_key)
            if cached is None:
                try:
                    series = fetch_pageviews_for_url(url, metrics_end, metrics_days)
                    cached = {
                        "pageviews": sum(int(d.get("pageviews") or 0) for d in series),
                        "sessions": sum(int(d.get("sessions") or 0) for d in series),
                        "users": sum(int(d.get("users") or 0) for d in series),
                    }
                    cache_set(cache_key, cached, ttl=6 * 60 * 60)
                except Exception as api_err:
                    print(f"[Content] GA4 live pageviews fetch failed for {path}: {api_err}. Caching negative fallback.")
                    cached = {
                        "pageviews": 0,
                        "sessions": 0,
                        "users": 0,
                        "fallback": True
                    }
                    cache_set(cache_key, cached, ttl=3600)
            return row, cached
        except Exception as e:
            print(f"[Content] Cache operation failed for {path}: {e}")
            return row, {"pageviews": 0, "sessions": 0, "users": 0}

    max_workers = min(10, len(missing_rows))
    with ThreadPoolExecutor(max_workers=max_workers) as executor:
        futures = {executor.submit(process_single_row, row): row for row in missing_rows}
        for future in as_completed(futures):
            try:
                row, cached = future.result()
                row["pageviews_30d"] = int(cached.get("pageviews") or 0)
                row["impressions_30d"] = int(cached.get("users") or 0)
                row["clicks_30d"] = int(cached.get("sessions") or 0)
            except Exception as exc:
                print(f"[Content] Thread execution failed for row: {exc}")


def _clear_metrics_for_zero_views(data_rows: list[dict]) -> None:
    for row in data_rows:
        if int(row.get("pageviews_30d") or 0) <= 0:
            row["avg_time_seconds"] = None


def _content_group(content_type: str | None, live_url: str | None = None) -> str:
    t = (content_type or "").strip().lower()
    path = _content_url_path(live_url)
    if t in ("blogs", "guest blog", "faqs", "faq") or path.startswith("/blogs/"):
        return "blogs"
    return "collections"


def _ai_human_percentages(label: str | None) -> tuple[int | None, int | None, str]:
    raw = (label or "").strip()
    low = raw.lower()
    ai_pct = None
    human_pct = None
    m_ai = re.search(r"(\d+)\s*%\s*ai", low)
    m_human = re.search(r"(\d+)\s*%\s*human", low)
    if m_ai:
        ai_pct = max(0, min(100, int(m_ai.group(1))))
    if m_human:
        human_pct = max(0, min(100, int(m_human.group(1))))
    if ai_pct is None and "ai" in low and "human" not in low:
        ai_pct, human_pct = 100, 0
    elif human_pct is None and "human" in low and "ai" not in low:
        ai_pct, human_pct = 0, 100
    elif "hybrid" in low and ai_pct is None and human_pct is None:
        ai_pct, human_pct = 50, 50
    if ai_pct is None and human_pct is not None:
        ai_pct = 100 - human_pct
    if human_pct is None and ai_pct is not None:
        human_pct = 100 - ai_pct
    bucket = "unknown"
    if ai_pct is not None and human_pct is not None:
        if ai_pct >= 60:
            bucket = "ai"
        elif human_pct >= 60:
            bucket = "human"
        else:
            bucket = "hybrid"
    return ai_pct, human_pct, bucket


def _summary_title_for_row(row: dict) -> str:
    url = row.get("live_url") or ""
    slug = url.split("?", 1)[0].rstrip("/").split("/")[-1]
    title = slug.replace("-", " ").replace("_", " ").strip().title()
    return title or f"Content #{row.get('id')}"


def _rule_content_summary(stats: dict) -> str:
    winner = stats.get("view_winner") or {}
    winner_label = winner.get("label") or "unknown"
    blogs = stats.get("blogs", {})
    collections = stats.get("collections", {})
    return (
        f"In this range, {blogs.get('posted', 0)} blogs and {collections.get('posted', 0)} collection items were posted. "
        f"Blogs generated {blogs.get('views', 0):,} views and collections generated {collections.get('views', 0):,}. "
        f"{winner_label.title()} content is leading on views."
    )


@router.get("/summary-kpis")
def get_content_summary_kpis(
    date_from: str | None = None,
    date_to: str | None = None,
    employee: str | None = None,
    user: dict = Depends(require_section("content")),
):
    metrics_start, metrics_end, metrics_days = _metrics_window(date_from, date_to)
    cache_key = _content_cache_key("content:summary_kpis:v3", {
        "date_from": metrics_start,
        "date_to": metrics_end,
        "employee": employee or "",
    })
    cached = _content_cache_get(cache_key)
    if cached is not None:
        return cached

    where = ["date >= ?", "date <= ?"]
    params: list = [metrics_start, metrics_end]
    if employee:
        where.append("employee = ?")
        params.append(employee)
    clause = " AND ".join(where)

    live_url_path_sql = """
        replace(
          replace(
            replace(
              replace(coalesce(cd.live_url, ''), 'https://www.thedressoutlet.com', ''),
            'https://thedressoutlet.com', ''),
          'http://www.thedressoutlet.com', ''),
        'http://thedressoutlet.com', '')
    """
    select_sql = _CONTENT_DATA_SELECT.format(live_url_path_sql=live_url_path_sql, clause=clause)
    query_params = [metrics_start, metrics_end, metrics_start, metrics_end, metrics_start, metrics_end] + params
    with get_db() as conn:
        rows = [dict(r) for r in conn.execute(f"{select_sql} ORDER BY pageviews_30d DESC", query_params).fetchall()]

    totals = {
        "blogs": {"posted": 0, "target": 10 * metrics_days, "views": 0},
        "collections": {"posted": 0, "target": 90 * metrics_days, "views": 0},
    }
    ai_human = {
        "reviewed": 0,
        "avg_ai_pct": None,
        "avg_human_pct": None,
        "views": {"ai": 0, "human": 0, "hybrid": 0, "unknown": 0},
        "counts": {"ai": 0, "human": 0, "hybrid": 0, "unknown": 0},
    }
    ai_sum = 0
    human_sum = 0
    health_sum = 0
    health_count = 0
    top_by_bucket = {k: None for k in ("ai", "human", "hybrid", "unknown")}
    unique_view_rows: dict[str, dict] = {}

    for row in rows:
        views = int(row.get("pageviews_30d") or 0)
        group = _content_group(row.get("type"), row.get("live_url"))
        totals[group]["posted"] += 1
        ai_pct, human_pct, bucket = _ai_human_percentages(row.get("ai_human"))
        ai_human["counts"][bucket] += 1
        if ai_pct is not None and human_pct is not None:
            ai_human["reviewed"] += 1
            ai_sum += ai_pct
            human_sum += human_pct
        if row.get("health_score") is not None:
            try:
                health_sum += float(row.get("health_score") or 0)
                health_count += 1
            except (TypeError, ValueError):
                pass
        item = {
            "id": row.get("id"),
            "title": _summary_title_for_row(row),
            "url": row.get("live_url"),
            "type": row.get("type"),
            "views": views,
            "ai_human": row.get("ai_human"),
        }
        if top_by_bucket[bucket] is None or views > int(top_by_bucket[bucket].get("views") or 0):
            top_by_bucket[bucket] = item
        url_key = _content_url_path(row.get("live_url")) or str(row.get("live_url") or row.get("id") or "")
        if url_key:
            existing = unique_view_rows.get(url_key)
            if existing is None or views > int(existing.get("views") or 0):
                unique_view_rows[url_key] = {**item, "group": group, "bucket": bucket}

    if ai_human["reviewed"]:
        ai_human["avg_ai_pct"] = round(ai_sum / ai_human["reviewed"], 1)
        ai_human["avg_human_pct"] = round(human_sum / ai_human["reviewed"], 1)

    for item in unique_view_rows.values():
        views = int(item.get("views") or 0)
        group = item.get("group") or "collections"
        bucket = item.get("bucket") or "unknown"
        totals[group]["views"] += views
        ai_human["views"][bucket] += views

    view_candidates = [
        {"label": "ai", "views": ai_human["views"]["ai"]},
        {"label": "human", "views": ai_human["views"]["human"]},
        {"label": "hybrid", "views": ai_human["views"]["hybrid"]},
    ]
    view_winner = max(view_candidates, key=lambda x: x["views"]) if any(x["views"] for x in view_candidates) else {"label": "unknown", "views": 0}
    top_overall = max(
        list(unique_view_rows.values()),
        key=lambda x: x["views"],
        default=None,
    )
    if top_overall:
        top_overall = {k: v for k, v in top_overall.items() if k not in ("group", "bucket")}

    try:
        _attach_content_admin_links(data_rows)
    except Exception as e:
        print(f"[Content] Admin link lookup failed: {e}")

    result = {
        "date_from": metrics_start,
        "date_to": metrics_end,
        "days": metrics_days,
        "employee": employee,
        "blogs": totals["blogs"],
        "collections": totals["collections"],
        "total_views": totals["blogs"]["views"] + totals["collections"]["views"],
        "ai_human": ai_human,
        "health_score": {
            "avg": round(health_sum / health_count, 1) if health_count else None,
            "reviewed": health_count,
        },
        "view_winner": view_winner,
        "top_content": top_overall,
        "top_by_bucket": top_by_bucket,
        "summary": "",
    }

    result["summary"] = _rule_content_summary(result)
    try:
        from services.llm_fallback import chat_completion_with_fallback, is_llm_configured

        if is_llm_configured():
            prompt_payload = {
                k: result[k]
                for k in ("date_from", "date_to", "days", "blogs", "collections", "total_views", "ai_human", "health_score", "view_winner", "top_content")
            }
            response = chat_completion_with_fallback(
                model=settings.OPENAI_MODEL,
                operation="content.summary_kpis",
                openai_timeout=20,
                deepseek_timeout=20,
                max_tokens=220,
                temperature=0.2,
                messages=[
                    {"role": "system", "content": "You write concise KPI summaries for a content operations dashboard. Return 1-2 plain sentences only."},
                    {"role": "user", "content": f"Summarize these content KPIs with practical insight:\n{json.dumps(prompt_payload, default=str)}"},
                ],
            )
            text = (response.choices[0].message.content or "").strip()
            if text:
                result["summary"] = text
    except Exception as e:
        print(f"[Content] AI KPI summary failed: {e}")

    _content_cache_set(cache_key, result, ttl=300)
    return result


def _product_handle_from_path(path: str) -> str:
    clean = (path or "").split("?", 1)[0].rstrip("/")
    if "/products/" not in clean:
        return ""
    return clean.split("/products/", 1)[1].split("/", 1)[0]


def _content_style_by_product_paths(paths: list[str]) -> dict[str, str]:
    product_paths = [p for p in paths if _product_handle_from_path(p)]
    if not product_paths:
        return {}

    handles = {_product_handle_from_path(p) for p in product_paths}
    style_by_handle: dict[str, str] = {}

    try:
        conn = sqlite3.connect(settings.DATA_DB_PATH)
        conn.row_factory = sqlite3.Row
        try:
            for handle in handles:
                like = f"%/products/{handle}%"
                row = conn.execute(
                    """
                    SELECT style
                    FROM dashboard
                    WHERE tdo_store_link LIKE ?
                       OR wdo_store_link LIKE ?
                       OR kos_store_link LIKE ?
                       OR im_store_link LIKE ?
                    LIMIT 1
                    """,
                    (like, like, like, like),
                ).fetchone()
                if row and row["style"]:
                    style_by_handle[handle] = str(row["style"]).strip().upper()
        finally:
            conn.close()
    except Exception as e:
        print(f"[Content] Product style dashboard lookup failed: {e}")

    missing_handles = [h for h in handles if h not in style_by_handle]
    if missing_handles:
        try:
            with get_db() as conn:
                for handle in missing_handles:
                    like = f"%/products/{handle}%"
                    row = conn.execute(
                        """
                        SELECT style_number
                        FROM product_cache
                        WHERE product_url LIKE ?
                        LIMIT 1
                        """,
                        (like,),
                    ).fetchone()
                    if row and row["style_number"]:
                        style_by_handle[handle] = str(row["style_number"]).strip().upper()
        except Exception as e:
            print(f"[Content] Product style cache lookup failed: {e}")

    return {
        path: style_by_handle[_product_handle_from_path(path)]
        for path in product_paths
        if _product_handle_from_path(path) in style_by_handle
    }


def _enrich_revenue_metrics(
    data_rows: list[dict],
    metrics_days: int,
    metrics_start: str,
    metrics_end: str,
) -> None:
    row_paths = [_content_url_path(r.get("live_url")) for r in data_rows]
    paths = [p for p in row_paths if p.startswith("/")]
    for row in data_rows:
        row["revenue_30d"] = 0.0
        row["orders_30d"] = 0
        row["items_30d"] = 0
    if not paths:
        return

    unique_paths = list(dict.fromkeys(paths))
    revenue_paths = unique_paths
    style_by_path = _content_style_by_product_paths(unique_paths)
    styles = list(dict.fromkeys(style_by_path.values()))
    cache_key_src = "|".join([metrics_start, metrics_end, *sorted(revenue_paths), *sorted(styles)])
    cache_key = f"content_revenue:v7:{hashlib.sha1(cache_key_src.encode('utf-8')).hexdigest()}"
    try:
        from redis_cache import cache_get, cache_set

        cached = cache_get(cache_key)
        if cached is None:
            from services.shopify_service import (
                fetch_blog_revenue_attribution,
                fetch_landing_page_revenue_attribution,
                fetch_style_revenue_attribution,
            )

            blog_revenue_rows = fetch_blog_revenue_attribution(
                days=metrics_days,
                limit=1000,
            )
            revenue_by_blog = {
                (r.get("url") or "").rstrip("/"): {
                    "revenue": r.get("revenue", 0),
                    "orders": r.get("orders", 0),
                    "items": r.get("items", 0),
                }
                for r in blog_revenue_rows
            }
            revenue_by_path = fetch_landing_page_revenue_attribution(
                revenue_paths,
                days=metrics_days,
                start_date=metrics_start,
                end_date=metrics_end,
            )
            revenue_by_style = fetch_style_revenue_attribution(
                styles,
                days=metrics_days,
                start_date=metrics_start,
                end_date=metrics_end,
            )
            cached = {"by_blog": revenue_by_blog, "by_path": revenue_by_path, "by_style": revenue_by_style}
            cache_set(cache_key, cached, ttl=6 * 60 * 60)
    except Exception as e:
        print(f"[Content] Revenue lookup failed: {e}")
        return

    revenue_by_blog = cached.get("by_blog", {}) if isinstance(cached, dict) else {}
    revenue_by_path = cached.get("by_path", {}) if isinstance(cached, dict) else {}
    revenue_by_style = cached.get("by_style", {}) if isinstance(cached, dict) else {}
    for row in data_rows:
        path = _content_url_path(row.get("live_url"))
        style = style_by_path.get(path, "")
        metric = revenue_by_blog.get(path, {}) if path.startswith("/blogs/") and isinstance(revenue_by_blog, dict) else {}
        if not metric:
            metric = revenue_by_style.get(style.upper(), {}) if style and isinstance(revenue_by_style, dict) else {}
        if not metric:
            metric = revenue_by_path.get(path, {}) if isinstance(revenue_by_path, dict) else {}
        revenue = float(metric.get("revenue") or 0)
        orders = int(metric.get("orders") or 0)
        items = int(metric.get("items") or 0)
        row["revenue_30d"] = round(revenue, 2)
        row["orders_30d"] = orders
        row["items_30d"] = items


def _sort_rows_by_avg_time(data_rows: list[dict], avg_time_sort: str) -> None:
    data_rows.sort(
        key=lambda r: (
            r.get("avg_time_seconds") is None,
            -float(r.get("avg_time_seconds") or 0)
            if avg_time_sort == "desc"
            else float(r.get("avg_time_seconds") or 0),
        ),
    )


def _sort_rows_by_revenue(data_rows: list[dict], revenue_sort: str) -> None:
    data_rows.sort(
        key=lambda r: (
            -float(r.get("revenue_30d") or 0)
            if revenue_sort == "desc"
            else float(r.get("revenue_30d") or 0),
        ),
    )


_DONE_SCORE = "(SELECT cr9.score FROM content_reviews cr9 WHERE cr9.content_id = cd.id AND cr9.status = 'completed' ORDER BY cr9.completed_at DESC, cr9.id DESC LIMIT 1)"
# Health buckets used by the Content Master V2 page: latest completed review score.
_HEALTH_WHERE = {
    "problem": f"{_DONE_SCORE} < 40",
    "attention": f"({_DONE_SCORE} >= 40 AND {_DONE_SCORE} < 70)",
    "good": f"{_DONE_SCORE} >= 70",
    "idle": f"{_DONE_SCORE} IS NULL",
}


@router.get("/data")
def list_content_data(
    date_from: str | None = None,
    date_to: str | None = None,
    employee: str | None = None,
    type: str | None = None,
    status: str | None = None,
    search: str | None = None,
    date_sort: str | None = None,
    pageviews_sort: str | None = None,
    impr_clicks_sort: str | None = None,
    avg_time_sort: str | None = None,
    health_score_sort: str | None = None,
    revenue_sort: str | None = None,
    semrush_volume_sort: str | None = None,
    semrush_position_sort: str | None = None,
    page: int = 1,
    per_page: int = 100,
    include_metrics: bool = True,
    metrics_from: str | None = None,
    metrics_to: str | None = None,
    health: str | None = None,
    live_ga: bool = True,
    user: dict = Depends(require_section("content")),
):
    where = ["1=1"]
    params: list = []
    if date_from: where.append("cd.date >= ?"); params.append(date_from)
    if date_to:   where.append("cd.date <= ?"); params.append(date_to)
    if employee:  where.append("cd.employee = ?"); params.append(employee)
    if type:
        if type == "Collection":
            collection_types = ["Collection", "Collections", "Product", "Products", "Meta Description", "Meta", "Meta Desc", "FAQs", "FAQ"]
            where.append(f"cd.type IN ({','.join('?' for _ in collection_types)})")
            params.extend(collection_types)
        else:
            where.append("cd.type = ?")
            params.append(type)
    if status:    where.append("cd.status = ?");   params.append(status)
    if search:
        generic_terms = {"dress", "dresses", "blog", "blogs", "collection", "collections", "product", "products"}
        terms = [
            t.strip().lower()
            for t in search.replace("-", " ").replace("/", " ").split()
            if t.strip() and t.strip().lower() not in generic_terms
        ]
        if not terms:
            terms = [search.strip().lower()]
        for term in terms:
            where.append("""(
                lower(replace(coalesce(cd.live_url, ''), '-', ' ')) LIKE ?
                OR lower(coalesce(cd.employee, '')) LIKE ?
                OR lower(coalesce(cd.type, '')) LIKE ?
                OR lower(coalesce(cd.process, '')) LIKE ?
                OR lower(coalesce(cd.status, '')) LIKE ?
            )""")
            like = f"%{term}%"
            params.extend([like, like, like, like, like])
    if health in _HEALTH_WHERE:
        where.append(_HEALTH_WHERE[health])
    clause = " AND ".join(where)
    live_url_path_sql = """
        replace(
          replace(
            replace(
              replace(coalesce(cd.live_url, ''), 'https://www.thedressoutlet.com', ''),
            'https://thedressoutlet.com', ''),
          'http://www.thedressoutlet.com', ''),
        'http://thedressoutlet.com', '')
    """
    order_sql = "cd.date DESC, cd.id DESC"
    if date_sort == "asc":
        order_sql = "cd.date ASC, cd.id ASC"
    elif date_sort == "desc":
        order_sql = "cd.date DESC, cd.id DESC"
    elif health_score_sort == "desc":
        order_sql = "health_score IS NULL, health_score DESC, cd.date DESC, cd.id DESC"
    elif health_score_sort == "asc":
        order_sql = "health_score IS NULL, health_score ASC, cd.date DESC, cd.id DESC"
    elif pageviews_sort == "desc":
        order_sql = "pageviews_30d DESC, cd.date DESC, cd.id DESC"
    elif pageviews_sort == "asc":
        order_sql = "pageviews_30d ASC, cd.date DESC, cd.id DESC"
    elif impr_clicks_sort == "desc":
        order_sql = "impressions_30d DESC, clicks_30d DESC, cd.date DESC, cd.id DESC"
    elif impr_clicks_sort == "asc":
        order_sql = "impressions_30d ASC, clicks_30d ASC, cd.date DESC, cd.id DESC"
    elif semrush_volume_sort == "desc":
        order_sql = "semrush_volume DESC, cd.date DESC, cd.id DESC"
    elif semrush_volume_sort == "asc":
        order_sql = "semrush_volume ASC, cd.date DESC, cd.id DESC"
    elif semrush_position_sort == "desc":
        order_sql = "CASE WHEN semrush_position > 0 THEN 0 ELSE 1 END, semrush_position DESC, cd.date DESC, cd.id DESC"
    elif semrush_position_sort == "asc":
        order_sql = "CASE WHEN semrush_position > 0 THEN 0 ELSE 1 END, semrush_position ASC, cd.date DESC, cd.id DESC"

    metrics_start, metrics_end, metrics_days = _metrics_window(metrics_from or date_from, metrics_to or date_to)
    select_sql = _CONTENT_DATA_SELECT.format(live_url_path_sql=live_url_path_sql, clause=clause)
    query_params = [metrics_start, metrics_end, metrics_start, metrics_end, metrics_start, metrics_end] + params
    cache_key = _content_cache_key("content:data:v6", {
        "date_from": date_from,
        "date_to": date_to,
        "employee": employee,
        "type": type,
        "status": status,
        "search": search,
        "date_sort": date_sort,
        "pageviews_sort": pageviews_sort,
        "impr_clicks_sort": impr_clicks_sort,
        "avg_time_sort": avg_time_sort,
        "health_score_sort": health_score_sort,
        "revenue_sort": revenue_sort,
        "semrush_volume_sort": semrush_volume_sort,
        "semrush_position_sort": semrush_position_sort,
        "page": page,
        "per_page": per_page,
        "include_metrics": include_metrics,
        "metrics_from": metrics_from,
        "metrics_to": metrics_to,
        "health": health,
        "live_ga": live_ga,
    })
    cached = _content_cache_get(cache_key)
    if cached is not None:
        rows = cached.get("data") if isinstance(cached, dict) else None
        if isinstance(rows, list):
            _attach_content_admin_links(rows)
        return cached

    _ensure_content_semrush_table()
    with get_db() as conn:
        total = conn.execute(f"SELECT COUNT(*) FROM content_data cd WHERE {clause}", params).fetchone()[0]

        needs_metric_sort = avg_time_sort in ("asc", "desc") or revenue_sort in ("asc", "desc")
        should_enrich_metrics = include_metrics or needs_metric_sort

        if needs_metric_sort:
            # Avg time comes from GA4 after fetch — sort the full filtered set, then paginate.
            rows = conn.execute(
                f"{select_sql} ORDER BY cd.date DESC, cd.id DESC",
                query_params,
            ).fetchall()
            data_rows = [dict(r) for r in rows]
            _enrich_avg_time_metrics(data_rows, metrics_days, metrics_start, metrics_end)
            _enrich_live_pageviews_for_missing(data_rows, metrics_days, metrics_start, metrics_end)
            _clear_metrics_for_zero_views(data_rows)
            _enrich_revenue_metrics(data_rows, metrics_days, metrics_start, metrics_end)
            if revenue_sort in ("asc", "desc"):
                _sort_rows_by_revenue(data_rows, revenue_sort)
            else:
                _sort_rows_by_avg_time(data_rows, avg_time_sort)
            offset = (page - 1) * per_page
            data_rows = data_rows[offset : offset + per_page]
        else:
            rows = conn.execute(
                f"{select_sql} ORDER BY {order_sql} LIMIT ? OFFSET ?",
                query_params + [per_page, (page - 1) * per_page],
            ).fetchall()
            data_rows = [dict(r) for r in rows]
            if should_enrich_metrics:
                if live_ga:  # live Google Analytics lookups are slow; the V2 page uses the stored numbers only
                    _enrich_avg_time_metrics(data_rows, metrics_days, metrics_start, metrics_end)
                    _enrich_live_pageviews_for_missing(data_rows, metrics_days, metrics_start, metrics_end)
                    _clear_metrics_for_zero_views(data_rows)
                _enrich_revenue_metrics(data_rows, metrics_days, metrics_start, metrics_end)
            else:
                for row in data_rows:
                    row["avg_time_seconds"] = None
                    row["revenue_30d"] = 0.0
                    row["orders_30d"] = 0
                    row["items_30d"] = 0

    try:
        from services.content_images import attach_content_row_images

        attach_content_row_images(data_rows, _content_url_path)
    except Exception as e:
        print(f"[Content] Image lookup failed: {e}")

    try:
        _attach_content_admin_links(data_rows)
    except Exception as e:
        print(f"[Content] Admin link lookup failed: {e}")

    result = {
        "data": data_rows,
        "total": total,
        "page": page,
        "per_page": per_page,
        "metrics_from": metrics_start,
        "metrics_to": metrics_end,
        "metrics_days": metrics_days,
    }
    _content_cache_set(cache_key, result, ttl=_CONTENT_TABLE_CACHE_TTL)
    return result
