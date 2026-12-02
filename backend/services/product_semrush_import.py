import csv
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from config import settings
from database import get_db
from redis_cache import cache_delete_pattern


def _normalized_path(value: str | None) -> str:
    raw = str(value or "").strip()
    if not raw:
        return ""
    if raw.startswith("/"):
        path = raw
    else:
        if not raw.startswith(("http://", "https://")):
            raw = "https://" + raw
        path = urlparse(raw).path or ""
    return path.split("?", 1)[0].strip().rstrip("/").lower()


def _product_path(value: str | None) -> str:
    path = _normalized_path(value)
    return path if path.startswith("/products/") else ""


def _content_path(value: str | None) -> str:
    path = _normalized_path(value)
    if not path or path.startswith("/products/"):
        return ""
    return path


def _number(value: Any) -> float:
    text = str(value or "").strip().replace(",", "").replace("%", "")
    if not text or text == "-":
        return 0.0
    multiplier = 1.0
    suffix = text[-1:].lower()
    if suffix in {"k", "m", "b"}:
        text = text[:-1].strip()
        multiplier = {"k": 1_000.0, "m": 1_000_000.0, "b": 1_000_000_000.0}[suffix]
    try:
        return float(text) * multiplier
    except ValueError:
        return 0.0


def _new_metric_item(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "url": row.get("url") or row.get("URL") or "",
        "volume": 0.0,
        "positions": [],
        "previous_positions": [],
        "keywords": set(),
        "keyword_volumes": {},
    }


def _add_metric_row(metrics: dict[str, dict[str, Any]], path: str, row: dict[str, Any]) -> None:
    item = metrics.setdefault(path, _new_metric_item(row))
    item["volume"] += _number(row.get("volume") or row.get("Volume"))
    position = _number(row.get("position") or row.get("Position"))
    previous = _number(row.get("previous position") or row.get("Previous position") or row.get("Previous Position"))
    if position > 0:
        item["positions"].append(position)
    if previous > 0:
        item["previous_positions"].append(previous)
    keyword = str(row.get("keyword") or row.get("Keyword") or "").strip()
    if keyword:
        item["keywords"].add(keyword)


def ensure_product_semrush_table(conn: sqlite3.Connection) -> None:
    conn.execute("""
        CREATE TABLE IF NOT EXISTS product_semrush_metrics (
            path TEXT PRIMARY KEY,
            url TEXT,
            volume INTEGER DEFAULT 0,
            position INTEGER DEFAULT 0,
            previous_position REAL DEFAULT 0,
            rank_change REAL DEFAULT 0,
            keyword_count INTEGER DEFAULT 0,
            synced_at TEXT
        )
    """)


def ensure_content_semrush_table(conn: sqlite3.Connection) -> None:
    conn.execute("""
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
    """)


def _write_metrics(conn: sqlite3.Connection, table: str, metrics: dict[str, dict[str, Any]], synced_at: str) -> None:
    conn.execute(f"DELETE FROM {table}")
    for item_path, item in metrics.items():
        rank = int(round(min(item["positions"]))) if item["positions"] else 0
        previous_rank = min(item["previous_positions"]) if item["previous_positions"] else 0
        rank_change = round(previous_rank - rank, 2) if previous_rank > 0 and rank > 0 else 0
        conn.execute(
            f"""
            INSERT INTO {table}
                (path, url, volume, position, previous_position, rank_change, keyword_count, synced_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                item_path,
                item["url"],
                int(round(item["volume"])),
                rank,
                previous_rank,
                rank_change,
                len(item["keywords"]),
                synced_at,
            ),
        )


def sync_product_semrush_csv(csv_path: str | None = None) -> dict[str, Any]:
    path = Path(csv_path or settings.SEMRUSH_PRODUCT_CSV_PATH)
    if not path.exists():
        return {"skipped": True, "reason": "csv_not_found", "path": str(path)}

    product_metrics: dict[str, dict[str, Any]] = {}
    content_metrics: dict[str, dict[str, Any]] = {}
    total_rows = 0
    product_rows = 0
    content_rows = 0
    with path.open(newline="", encoding="utf-8-sig") as file:
        reader = csv.DictReader(file)
        for row in reader:
            total_rows += 1
            url = row.get("url") or row.get("URL")
            product_path = _product_path(url)
            if product_path:
                product_rows += 1
                _add_metric_row(product_metrics, product_path, row)
                continue
            content_path = _content_path(url)
            if content_path:
                content_rows += 1
                _add_metric_row(content_metrics, content_path, row)

    now = datetime.now(timezone.utc).isoformat()
    with get_db() as conn:
        ensure_product_semrush_table(conn)
        ensure_content_semrush_table(conn)
        _write_metrics(conn, "product_semrush_metrics", product_metrics, now)
        _write_metrics(conn, "content_semrush_metrics", content_metrics, now)
        conn.commit()

    cache_delete_pattern("products:*")
    cache_delete_pattern("content:data:*")
    return {
        "skipped": False,
        "path": str(path),
        "csv_rows": total_rows,
        "product_rows": product_rows,
        "content_rows": content_rows,
        "unique_product_urls": len(product_metrics),
        "unique_content_urls": len(content_metrics),
        "synced_at": now,
    }









