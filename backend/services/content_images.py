"""Resolve thumbnail URLs for content_data rows (products + blogs)."""
from __future__ import annotations

import re
import sqlite3
from concurrent.futures import ThreadPoolExecutor, as_completed
from html import unescape
from urllib.parse import urljoin, urlparse

import requests

from config import settings
from database import get_db

_OG_IMAGE_RE = re.compile(
    r'<meta[^>]+(?:property|name)=["\'](?:og:image|twitter:image)["\'][^>]+content=["\']([^"\']+)'
    r'|<meta[^>]+content=["\']([^"\']+)["\'][^>]+(?:property|name)=["\'](?:og:image|twitter:image)["\']',
    re.IGNORECASE,
)
_MAX_BLOG_FETCHES = 12
_FETCH_HEADERS = {"User-Agent": "TDO-Content-Dashboard/1.0"}


def product_handle_from_path(path: str) -> str:
    clean = (path or "").split("?", 1)[0].rstrip("/")
    if "/products/" in clean:
        return clean.split("/products/", 1)[1].split("/")[0]
    return ""


def _normalize_page_url(url: str) -> str:
    u = (url or "").strip()
    if not u:
        return ""
    if u.startswith("/"):
        return f"https://www.thedressoutlet.com{u}"
    if not u.startswith("http"):
        return f"https://www.thedressoutlet.com/{u.lstrip('/')}"
    return u


def _og_image_from_page(url: str) -> str:
    page_url = _normalize_page_url(url)
    if not page_url:
        return ""
    try:
        resp = requests.get(page_url, headers=_FETCH_HEADERS, timeout=8)
        resp.raise_for_status()
    except Exception:
        return ""
    match = _OG_IMAGE_RE.search(resp.text[:120_000])
    if not match:
        return ""
    raw = unescape((match.group(1) or match.group(2) or "").strip())
    if not raw:
        return ""
    return urljoin(page_url, raw)


def _dashboard_images_by_handles(handles: set[str]) -> dict[str, str]:
    if not handles:
        return {}
    clauses: list[str] = []
    params: list[str] = []
    for handle in handles:
        pat = f"%/products/{handle}%"
        clauses.append(
            "(tdo_store_link LIKE ? OR wdo_store_link LIKE ? OR kos_store_link LIKE ? OR im_store_link LIKE ?)"
        )
        params.extend([pat, pat, pat, pat])
    sql = f"""
        SELECT image_url, tdo_store_link, wdo_store_link, kos_store_link, im_store_link
        FROM dashboard
        WHERE image_url IS NOT NULL AND TRIM(image_url) != ''
          AND ({' OR '.join(clauses)})
    """
    out: dict[str, str] = {}
    try:
        conn = sqlite3.connect(settings.DATA_DB_PATH)
        conn.row_factory = sqlite3.Row
        try:
            for row in conn.execute(sql, params).fetchall():
                img = (row["image_url"] or "").strip()
                if not img:
                    continue
                for col in ("tdo_store_link", "wdo_store_link", "kos_store_link", "im_store_link"):
                    link = (row[col] or "").strip()
                    if not link:
                        continue
                    handle = product_handle_from_path(link if link.startswith("/") else urlparse(link).path)
                    if handle in handles and handle not in out:
                        out[handle] = img
        finally:
            conn.close()
    except Exception as e:
        print(f"[Content] dashboard image lookup failed: {e}")
    return out


def _read_image_cache(urls: list[str]) -> dict[str, str]:
    if not urls:
        return {}
    placeholders = ",".join("?" * len(urls))
    with get_db() as conn:
        rows = conn.execute(
            f"SELECT url, image_url FROM content_url_images WHERE url IN ({placeholders})",
            urls,
        ).fetchall()
    return {r["url"]: r["image_url"] for r in rows if r["image_url"]}


def _write_image_cache(entries: dict[str, str]) -> None:
    if not entries:
        return
    with get_db(write=True) as conn:
        for url, image_url in entries.items():
            if not image_url:
                continue
            conn.execute(
                """
                INSERT INTO content_url_images (url, image_url, fetched_at)
                VALUES (?, ?, datetime('now'))
                ON CONFLICT(url) DO UPDATE SET
                    image_url = excluded.image_url,
                    fetched_at = excluded.fetched_at
                """,
                (url, image_url),
            )


def attach_content_row_images(rows: list[dict], path_fn) -> None:
    """Mutates rows in place, adding image_url when resolvable."""
    if not rows:
        return

    product_handles: set[str] = set()
    row_meta: list[tuple[dict, str, str, str]] = []  # row, path, handle, normalized url

    for row in rows:
        path = path_fn(row.get("live_url"))
        live = _normalize_page_url(row.get("live_url") or "")
        handle = product_handle_from_path(path)
        row_meta.append((row, path, handle, live))
        if handle:
            product_handles.add(handle)

    images_by_handle = _dashboard_images_by_handles(product_handles)

    urls_needing_fetch: list[str] = []
    for row, path, handle, live in row_meta:
        if not live:
            continue
        if handle and images_by_handle.get(handle):
            row["image_url"] = images_by_handle[handle]
            continue
        urls_needing_fetch.append(live)

    unique_urls = list(dict.fromkeys(urls_needing_fetch))
    cache_hits = _read_image_cache(unique_urls)
    to_fetch = [u for u in unique_urls if u not in cache_hits][: _MAX_BLOG_FETCHES]

    fetched: dict[str, str] = {}
    if to_fetch:
        with ThreadPoolExecutor(max_workers=4) as pool:
            futures = {pool.submit(_og_image_from_page, u): u for u in to_fetch}
            for fut in as_completed(futures):
                url = futures[fut]
                try:
                    fetched[url] = fut.result() or ""
                except Exception:
                    fetched[url] = ""
        try:
            _write_image_cache({u: img for u, img in fetched.items() if img})
        except Exception as e:
            print(f"[Content] Image cache write failed: {e}")

    page_images = {**cache_hits, **fetched}

    for row, path, handle, live in row_meta:
        if row.get("image_url"):
            continue
        img = ""
        if handle:
            img = images_by_handle.get(handle, "")
        if not img and live:
            img = page_images.get(live, "")
        row["image_url"] = img or None
