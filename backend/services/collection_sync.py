import csv
import io
import json
import re
import sqlite3
import threading
import time
import uuid
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import requests

from config import settings
from database import get_db
from services.shopify_service import get_all_stores, get_creds_with_valid_token


GA4_WINDOWS = (7, 14, 30, 60, 90)
_ALL_STORES_COLLECTION_SYNC_LOCK = threading.Lock()
# Semrush rows prefer the normalized storefront domain plus collection path.
# Path-only matching is allowed only when the path is unique across all stores.


COLLECTION_TABLE_SQL = """
CREATE TABLE IF NOT EXISTS collection (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_name TEXT NOT NULL DEFAULT 'tdo',
    collection_gid TEXT NOT NULL,
    collection_id TEXT,
    name TEXT,
    handle TEXT,
    url TEXT,
    product_count INTEGER DEFAULT 0,
    ga4_views INTEGER DEFAULT 0,
    ga4_rank INTEGER DEFAULT 0,
    ga4_rank_change REAL DEFAULT 0,
    ga4_views_7 INTEGER DEFAULT 0,
    ga4_rank_7 INTEGER DEFAULT 0,
    ga4_rank_change_7 REAL DEFAULT 0,
    ga4_views_14 INTEGER DEFAULT 0,
    ga4_rank_14 INTEGER DEFAULT 0,
    ga4_rank_change_14 REAL DEFAULT 0,
    ga4_views_30 INTEGER DEFAULT 0,
    ga4_rank_30 INTEGER DEFAULT 0,
    ga4_rank_change_30 REAL DEFAULT 0,
    ga4_views_60 INTEGER DEFAULT 0,
    ga4_rank_60 INTEGER DEFAULT 0,
    ga4_rank_change_60 REAL DEFAULT 0,
    ga4_views_90 INTEGER DEFAULT 0,
    ga4_rank_90 INTEGER DEFAULT 0,
    ga4_rank_change_90 REAL DEFAULT 0,
    ga4_synced_at TEXT,
    semrush_views INTEGER DEFAULT 0,
    semrush_views_7 INTEGER DEFAULT 0,
    semrush_views_14 INTEGER DEFAULT 0,
    semrush_views_30 INTEGER DEFAULT 0,
    semrush_views_60 INTEGER DEFAULT 0,
    semrush_rank INTEGER DEFAULT 0,
    semrush_rank_change REAL DEFAULT 0,
    semrush_rank_change_7 REAL DEFAULT 0,
    semrush_rank_change_14 REAL DEFAULT 0,
    semrush_rank_change_30 REAL DEFAULT 0,
    semrush_rank_change_60 REAL DEFAULT 0,
    semrush_synced_at TEXT,
    product_condition TEXT,
    condition_json TEXT,
    collection_type TEXT,
    image_url TEXT,
    image_alt TEXT,
    image_alt_available INTEGER DEFAULT 0,
    sales_channels TEXT,
    updated_at_shopify TEXT,
    synced_at TEXT NOT NULL,
    shopify_sync_run_id TEXT,
    UNIQUE(store_name, collection_gid)
)
"""

COLLECTION_SYNC_STATE_SQL = """
CREATE TABLE IF NOT EXISTS collection_sync_state (
    store_name TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'idle',
    cursor TEXT,
    rows_synced INTEGER NOT NULL DEFAULT 0,
    started_at TEXT,
    completed_at TEXT,
    last_error TEXT
)
"""


def ensure_collection_table() -> None:
    with get_db() as conn:
        conn.execute(COLLECTION_TABLE_SQL)
        conn.execute(COLLECTION_SYNC_STATE_SQL)
        conn.execute("CREATE INDEX IF NOT EXISTS idx_collection_store ON collection(store_name)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_collection_name ON collection(name)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_collection_handle ON collection(handle)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_collection_url ON collection(url)")
        existing_cols = {row[1] for row in conn.execute("PRAGMA table_info(collection)").fetchall()}
        if "ga4_views" not in existing_cols:
            conn.execute("ALTER TABLE collection ADD COLUMN ga4_views INTEGER DEFAULT 0")
        if "ga4_rank" not in existing_cols:
            conn.execute("ALTER TABLE collection ADD COLUMN ga4_rank INTEGER DEFAULT 0")
        if "ga4_rank_change" not in existing_cols:
            conn.execute("ALTER TABLE collection ADD COLUMN ga4_rank_change REAL DEFAULT 0")
        for window in GA4_WINDOWS:
            for name, col_type in (
                (f"ga4_views_{window}", "INTEGER DEFAULT 0"),
                (f"ga4_rank_{window}", "INTEGER DEFAULT 0"),
                (f"ga4_rank_change_{window}", "REAL DEFAULT 0"),
            ):
                if name not in existing_cols:
                    conn.execute(f"ALTER TABLE collection ADD COLUMN {name} {col_type}")
        for name, col_type in (
            ("ga4_synced_at", "TEXT"),
            ("semrush_views", "INTEGER DEFAULT 0"),
            ("semrush_views_7", "INTEGER DEFAULT 0"),
            ("semrush_views_14", "INTEGER DEFAULT 0"),
            ("semrush_views_30", "INTEGER DEFAULT 0"),
            ("semrush_views_60", "INTEGER DEFAULT 0"),
            ("semrush_rank", "INTEGER DEFAULT 0"),
            ("semrush_rank_change", "REAL DEFAULT 0"),
            ("semrush_rank_change_7", "REAL DEFAULT 0"),
            ("semrush_rank_change_14", "REAL DEFAULT 0"),
            ("semrush_rank_change_30", "REAL DEFAULT 0"),
            ("semrush_rank_change_60", "REAL DEFAULT 0"),
            ("semrush_synced_at", "TEXT"),
            ("sales_channels", "TEXT"),
            ("shopify_sync_run_id", "TEXT"),
        ):
            if name not in existing_cols:
                conn.execute(f"ALTER TABLE collection ADD COLUMN {name} {col_type}")
        conn.commit()


def _numeric_id(gid: str | None) -> str:
    if not gid:
        return ""
    return str(gid).rsplit("/", 1)[-1]


def _storefront_domain(shop_domain: str) -> str:
    domain = (shop_domain or "").strip().lower()
    if domain == "thedressoutlet.myshopify.com":
        return "www.thedressoutlet.com"
    if domain == "wholesaledressoutlet.myshopify.com":
        return "www.wholesaledressoutlet.com"
    if domain == "discountdresses.myshopify.com":
        return "www.discountdressshop.com"
    if domain == "immediateapparel.myshopify.com":
        return "www.immediateapparel.com"
    return domain.replace(".myshopify.com", ".com")


def _condition_from_rules(rule_set: dict[str, Any] | None) -> tuple[str, str, str]:
    if not rule_set:
        return "Manual collection", "manual", "[]"
    rules = rule_set.get("rules") or []
    joiner = " OR " if rule_set.get("appliedDisjunctively") else " AND "
    labels: list[str] = []
    normalized_rules: list[dict[str, Any]] = []
    for rule in rules:
        column = str(rule.get("column") or "").replace("_", " ").title()
        relation = str(rule.get("relation") or "").replace("_", " ").lower()
        condition = str(rule.get("condition") or "")
        text = " ".join(part for part in [column, relation, condition] if part).strip()
        if text:
            labels.append(text)
        normalized_rules.append({
            "column": rule.get("column"),
            "relation": rule.get("relation"),
            "condition": rule.get("condition"),
        })
    return joiner.join(labels) if labels else "Smart collection", "smart", json.dumps(normalized_rules)


def _graphql_post(url: str, headers: dict[str, str], payload: dict[str, Any]) -> dict[str, Any]:
    for attempt in range(5):
        resp = requests.post(url, headers=headers, json=payload, timeout=45)
        if resp.status_code == 429 and attempt < 4:
            time.sleep(float(resp.headers.get("Retry-After", "2")))
            continue
        if resp.status_code >= 500 and attempt < 4:
            time.sleep(2 ** attempt)
            continue
        if not resp.ok:
            raise RuntimeError(f"Shopify GraphQL failed HTTP {resp.status_code}: {resp.text[:500]}")
        data = resp.json()
        if data.get("errors"):
            raise RuntimeError(f"Shopify GraphQL errors: {json.dumps(data['errors'])[:800]}")
        return data
    raise RuntimeError("Shopify GraphQL failed after retries")


_COLLECTIONS_QUERY = """
query Collections($cursor: String) {
  collections(first: 100, after: $cursor, sortKey: TITLE) {
    pageInfo { hasNextPage endCursor }
    edges {
      node {
        id
        title
        handle
        updatedAt
        ruleSet {
          appliedDisjunctively
          rules { column relation condition }
        }
        image { url altText }
        productsCount { count }
      }
    }
  }
}
"""


# ``resourcePublications`` is available to collection resources when the
# Shopify connection has the optional ``read_publications`` scope. Keep this
# separate from the base query so a missing optional scope never blocks the
# ordinary collection sync.
_COLLECTIONS_WITH_PUBLICATIONS_QUERY = """
query Collections($cursor: String) {
  collections(first: 100, after: $cursor, sortKey: TITLE) {
    pageInfo { hasNextPage endCursor }
    edges {
      node {
        id
        title
        handle
        updatedAt
        ruleSet {
          appliedDisjunctively
          rules { column relation condition }
        }
        image { url altText }
        productsCount { count }
        resourcePublications(first: 100, onlyPublished: true) {
          nodes {
            publication { name }
            channel { name }
          }
        }
      }
    }
  }
}
"""


def _published_sales_channels(node: dict[str, Any]) -> str:
    """Return the distinct published Shopify channel names for a collection."""
    names: list[str] = []
    for publication in ((node.get("resourcePublications") or {}).get("nodes") or []):
        if not isinstance(publication, dict):
            continue
        name = str(
            ((publication.get("channel") or {}).get("name"))
            or ((publication.get("publication") or {}).get("name"))
            or ""
        ).strip()
        if name and name not in names:
            names.append(name)
    return ", ".join(names)


def _is_missing_publications_scope(error: Exception) -> bool:
    message = str(error).lower()
    return "read_publications" in message or (
        "resourcepublications" in message and ("access denied" in message or "doesn't exist" in message)
    )


def configured_shopify_store_names() -> list[str]:
    """Return every configured Shopify store that has enough data to authenticate."""
    stores: list[str] = []
    for row in get_all_stores():
        store_name = str(row.get("store_name") or "").strip().lower()
        has_domain = bool(str(row.get("shop_domain") or "").strip())
        has_auth = bool(str(row.get("access_token") or "").strip()) or bool(
            str(row.get("client_id") or "").strip() and str(row.get("client_secret") or "").strip()
        )
        if store_name and has_domain and has_auth and store_name not in stores:
            stores.append(store_name)
    return sorted(stores)


def _upsert_collection_batch(rows: list[dict[str, Any]], sync_run_id: str) -> None:
    if not rows:
        return
    with get_db() as db:
        db.executemany(
            """
            INSERT INTO collection (
                store_name, collection_gid, collection_id, name, handle, url, product_count,
                product_condition, condition_json, collection_type, image_url, image_alt,
                image_alt_available, sales_channels, updated_at_shopify, synced_at, shopify_sync_run_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(store_name, collection_gid) DO UPDATE SET
                collection_id=excluded.collection_id,
                name=excluded.name,
                handle=excluded.handle,
                url=excluded.url,
                product_count=excluded.product_count,
                product_condition=excluded.product_condition,
                condition_json=excluded.condition_json,
                collection_type=excluded.collection_type,
                image_url=excluded.image_url,
                image_alt=excluded.image_alt,
                image_alt_available=excluded.image_alt_available,
                sales_channels=excluded.sales_channels,
                updated_at_shopify=excluded.updated_at_shopify,
                synced_at=excluded.synced_at,
                shopify_sync_run_id=excluded.shopify_sync_run_id
            """,
            [(
                row["store_name"], row["collection_gid"], row["collection_id"], row["name"], row["handle"], row["url"],
                row["product_count"], row["product_condition"], row["condition_json"], row["collection_type"],
                row["image_url"], row["image_alt"], row["image_alt_available"], row["sales_channels"],
                row["updated_at_shopify"], row["synced_at"], sync_run_id,
            ) for row in rows],
        )
        db.commit()


def sync_shopify_collections(store_name: str = "tdo") -> dict[str, Any]:
    """Synchronize one store page-by-page, committing each Shopify batch independently."""
    ensure_collection_table()
    store_name = store_name.strip().lower()
    sync_run_id = uuid.uuid4().hex
    started_at = datetime.now(timezone.utc).isoformat()
    with get_db() as db:
        db.execute(
            """INSERT INTO collection_sync_state(store_name,status,cursor,rows_synced,started_at,completed_at,last_error)
               VALUES (?, 'running', NULL, 0, ?, NULL, NULL)
               ON CONFLICT(store_name) DO UPDATE SET status='running', cursor=NULL, rows_synced=0,
                   started_at=excluded.started_at, completed_at=NULL, last_error=NULL""",
            (store_name, started_at),
        )
        db.commit()
    try:
        creds = get_creds_with_valid_token(store_name)
    except Exception as exc:
        with get_db() as db:
            db.execute(
                "UPDATE collection_sync_state SET status='failed', last_error=?, completed_at=? WHERE store_name=?",
                (str(exc)[:1000], datetime.now(timezone.utc).isoformat(), store_name),
            )
            db.commit()
        raise
    shop_domain = creds.get("shop_domain") or "thedressoutlet.myshopify.com"
    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    token = creds.get("access_token") or ""
    url = f"https://{shop_domain}/admin/api/{api_version}/graphql.json"
    headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}
    storefront = _storefront_domain(shop_domain)

    synced = 0
    include_sales_channels = True
    cursor = None
    try:
        while True:
            query = _COLLECTIONS_WITH_PUBLICATIONS_QUERY if include_sales_channels else _COLLECTIONS_QUERY
            try:
                data = _graphql_post(url, headers, {"query": query, "variables": {"cursor": cursor}})
            except RuntimeError as exc:
                if cursor is not None or not include_sales_channels or not _is_missing_publications_scope(exc):
                    raise
                include_sales_channels = False
                continue
            connection = ((data.get("data") or {}).get("collections") or {})
            batch: list[dict[str, Any]] = []
            for edge in connection.get("edges") or []:
                node = edge.get("node") or {}
                image = node.get("image") or {}
                condition, collection_type, condition_json = _condition_from_rules(node.get("ruleSet"))
                handle = node.get("handle") or ""
                image_alt = str(image.get("altText") or "").strip()
                batch.append({
                    "store_name": store_name,
                    "collection_gid": node.get("id") or "",
                    "collection_id": _numeric_id(node.get("id")),
                    "name": node.get("title") or "",
                    "handle": handle,
                    "url": f"https://{storefront}/collections/{handle}" if handle else "",
                    "product_count": int((node.get("productsCount") or {}).get("count") or 0),
                    "product_condition": condition,
                    "condition_json": condition_json,
                    "collection_type": collection_type,
                    "image_url": image.get("url") or "",
                    "image_alt": image_alt,
                    "image_alt_available": 1 if image_alt else 0,
                    "sales_channels": _published_sales_channels(node) if include_sales_channels else "",
                    "updated_at_shopify": node.get("updatedAt") or "",
                    "synced_at": datetime.now(timezone.utc).isoformat(),
                })
            _upsert_collection_batch(batch, sync_run_id)
            synced += len(batch)
            page = connection.get("pageInfo") or {}
            next_cursor = page.get("endCursor") if page.get("hasNextPage") else None
            with get_db() as db:
                db.execute(
                    "UPDATE collection_sync_state SET cursor=?, rows_synced=? WHERE store_name=?",
                    (next_cursor, synced, store_name),
                )
                db.commit()
            if not page.get("hasNextPage"):
                break
            cursor = next_cursor

        completed_at = datetime.now(timezone.utc).isoformat()
        with get_db() as db:
            stale = db.execute(
                "DELETE FROM collection WHERE store_name=? AND COALESCE(shopify_sync_run_id, '')<>?",
                (store_name, sync_run_id),
            ).rowcount
            db.execute(
                """UPDATE collection_sync_state SET status='success', cursor=NULL, rows_synced=?,
                   completed_at=?, last_error=NULL WHERE store_name=?""",
                (synced, completed_at, store_name),
            )
            db.commit()
        return {"store": store_name, "synced": synced, "removed": stale, "completed_at": completed_at}
    except Exception as exc:
        with get_db() as db:
            db.execute(
                "UPDATE collection_sync_state SET status='failed', last_error=?, completed_at=? WHERE store_name=?",
                (str(exc)[:1000], datetime.now(timezone.utc).isoformat(), store_name),
            )
            db.commit()
        raise


def sync_all_shopify_collections() -> dict[str, Any]:
    """Synchronize configured stores sequentially so Shopify and SQLite stay bounded."""
    if not _ALL_STORES_COLLECTION_SYNC_LOCK.acquire(blocking=False):
        return {"stores": [], "store_count": 0, "synced": 0, "failed": 0, "in_progress": True}
    try:
        results: list[dict[str, Any]] = []
        for store_name in configured_shopify_store_names():
            try:
                results.append(sync_shopify_collections(store_name))
            except Exception as exc:
                results.append({"store": store_name, "synced": 0, "error": str(exc)})
        return {
            "stores": results,
            "store_count": len(results),
            "synced": sum(int(result.get("synced") or 0) for result in results),
            "failed": sum(1 for result in results if result.get("error")),
            "in_progress": False,
        }
    finally:
        _ALL_STORES_COLLECTION_SYNC_LOCK.release()


def sync_first_shopify_collection_store() -> dict[str, Any]:
    """Populate an empty cache from the first store that can sync successfully."""
    errors: list[dict[str, str]] = []
    for store_name in configured_shopify_store_names():
        try:
            return sync_shopify_collections(store_name)
        except Exception as exc:
            errors.append({"store": store_name, "error": str(exc)})
    raise RuntimeError(f"No Shopify collection store could be synchronized: {errors}")


def list_collections(store_name: str | None = "tdo", search: str = "") -> dict[str, Any]:
    ensure_collection_table()
    params: list[Any] = []
    where_parts: list[str] = []
    if store_name:
        where_parts.append("store_name = ?")
        params.append(store_name.lower())
    if search.strip():
        like = f"%{search.strip()}%"
        where_parts.append("(name LIKE ? OR handle LIKE ? OR product_condition LIKE ? OR image_alt LIKE ?)")
        params.extend([like, like, like, like])
    where = f"WHERE {' AND '.join(where_parts)}" if where_parts else ""
    with get_db() as conn:
        rows = [dict(r) for r in conn.execute(
            f"""
            SELECT store_name, collection_gid, collection_id, name, handle, url, product_count,
                   ga4_views, ga4_rank, ga4_rank_change,
                   ga4_views_7, ga4_rank_7, ga4_rank_change_7,
                   ga4_views_14, ga4_rank_14, ga4_rank_change_14,
                   ga4_views_30, ga4_rank_30, ga4_rank_change_30,
                   ga4_views_60, ga4_rank_60, ga4_rank_change_60,
                   ga4_views_90, ga4_rank_90, ga4_rank_change_90,
                   ga4_synced_at,
                   semrush_views, semrush_views_7, semrush_views_14, semrush_views_30, semrush_views_60, semrush_rank, semrush_rank_change, semrush_rank_change_7, semrush_rank_change_14, semrush_rank_change_30, semrush_rank_change_60, semrush_synced_at,
                   product_condition, condition_json, collection_type, image_url, image_alt,
                   image_alt_available, sales_channels, updated_at_shopify, synced_at
            FROM collection
            {where}
            ORDER BY CASE WHEN ga4_rank_30 > 0 THEN 0 ELSE 1 END, ga4_rank_30 ASC, product_count DESC, name COLLATE NOCASE ASC
            """,
            params,
        ).fetchall()]
        total = conn.execute(f"SELECT COUNT(*) FROM collection {where}", params).fetchone()[0]
    return {"store": store_name.lower() if store_name else None, "total": total, "rows": rows}






def _collection_path_key(value: str | None) -> str:
    raw = (value or "").strip()
    if not raw:
        return ""
    if raw.startswith("/"):
        path = raw
    else:
        if not raw.startswith(("http://", "https://")):
            raw = "https://" + raw
        parsed = urlparse(raw)
        path = parsed.path or ""
    path = path.split("?", 1)[0].strip().rstrip("/").lower()
    return path if path.startswith("/collections/") else ""


def _collection_url_key(value: str | None) -> str:
    """Normalize a full collection URL while retaining its store domain."""
    raw = (value or "").strip()
    if not raw or raw.startswith("/"):
        return ""
    if not raw.startswith(("http://", "https://")):
        raw = "https://" + raw
    parsed = urlparse(raw)
    path = _collection_path_key(raw)
    host = parsed.netloc.casefold().split(":", 1)[0]
    if host.startswith("www."):
        host = host[4:]
    return f"{host}{path}" if host and path else ""


def _semrush_sheet_csv_url(sheet_url: str | None) -> str:
    """Convert a public Google Sheet share URL to its selected-tab CSV export."""
    raw = str(sheet_url or "").strip()
    if not raw:
        raise ValueError("A Semrush Google Sheet URL is required")
    match = re.search(r"/spreadsheets/d/([a-zA-Z0-9_-]+)", raw)
    if not match:
        raise ValueError("Invalid Semrush Google Sheet URL")
    gid_match = re.search(r"(?:[?&#]gid=)(\d+)", raw)
    gid = f"&gid={gid_match.group(1)}" if gid_match else ""
    return f"https://docs.google.com/spreadsheets/d/{match.group(1)}/gviz/tq?tqx=out:csv&headers=1{gid}"


def collection_urls_from_semrush_sheet(sheet_url: str) -> dict[str, str]:
    """Return normalized collection paths mapped to their exact Sheet URLs."""
    response = requests.get(_semrush_sheet_csv_url(sheet_url), timeout=60)
    if not response.ok:
        raise RuntimeError(f"Semrush sheet fetch failed HTTP {response.status_code}")
    urls: dict[str, str] = {}
    for row in csv.DictReader(io.StringIO(response.text)):
        raw_url = str(row.get("URL") or row.get("Url") or row.get("url") or "").strip()
        path = _collection_path_key(raw_url)
        if path and path not in urls:
            urls[path] = raw_url
    return urls


def collection_paths_from_semrush_sheet(sheet_url: str) -> set[str]:
    """Return the collection URL keys that a custom Semrush sheet contains."""
    return set(collection_urls_from_semrush_sheet(sheet_url))


def _number_from_sheet(value: Any) -> float:
    text = str(value or "").strip().replace(",", "").replace("%", "")
    if not text or text == "-":
        return 0.0
    try:
        return float(text)
    except ValueError:
        return 0.0


def _date_from_sheet(value: Any) -> date | None:
    text = str(value or "").strip()
    if not text:
        return None
    for fmt in ("%m/%d/%Y", "%Y-%m-%d", "%m/%d/%y"):
        try:
            return datetime.strptime(text, fmt).date()
        except ValueError:
            continue
    return None


def _best_position(rows: list[dict[str, float]]) -> float:
    positions = [float(row["position"]) for row in rows if float(row.get("position") or 0) > 0]
    return min(positions) if positions else 0.0


def _position_on_or_before(day_map: dict[date, list[dict[str, float]]], target: date) -> float:
    candidates = [day for day in day_map if day <= target]
    if not candidates:
        return 0.0
    return _best_position(day_map[max(candidates)])


def _sync_collection_semrush_from_product_csv(store_name: str = "tdo") -> dict[str, Any] | None:
    """Import collection Semrush metrics from the local product Semrush CSV.

    The product Semrush export is a point-in-time snapshot, so it has URL, volume,
    and position but no daily timestamp history. For collection rows in that CSV,
    volume is used as Semrush Views and the best current position is used as rank.
    """
    csv_setting = settings.SEMRUSH_PRODUCT_CSV_PATH
    if not csv_setting:
        return None
    csv_path = Path(csv_setting)
    if not csv_path.exists():
        return None

    metrics_by_path: dict[str, dict[str, Any]] = {}
    csv_rows = 0
    collection_csv_rows = 0
    with csv_path.open(newline="", encoding="utf-8-sig") as file:
        reader = csv.DictReader(file)
        for row in reader:
            csv_rows += 1
            item_path = _collection_path_key(row.get("url") or row.get("URL"))
            if not item_path:
                continue
            collection_csv_rows += 1
            metrics = metrics_by_path.setdefault(
                item_path,
                {
                    "volume": 0.0,
                    "positions": [],
                    "previous_positions": [],
                    "keywords": set(),
                },
            )
            metrics["volume"] += _number_from_sheet(row.get("volume") or row.get("Volume"))
            position = _number_from_sheet(row.get("position") or row.get("Position"))
            previous = _number_from_sheet(row.get("previous position") or row.get("Previous position") or row.get("Previous Position"))
            if position > 0:
                metrics["positions"].append(position)
            if previous > 0:
                metrics["previous_positions"].append(previous)
            keyword = str(row.get("keyword") or row.get("Keyword") or "").strip()
            if keyword:
                metrics["keywords"].add(keyword)

    if not metrics_by_path:
        return None

    now = datetime.now(timezone.utc).isoformat()
    matched = 0
    updated = 0
    with get_db() as conn:
        collection_rows_db = conn.execute(
            "SELECT collection_gid, url, handle FROM collection WHERE store_name = ?",
            (store_name.lower(),),
        ).fetchall()
        conn.execute(
            """
            UPDATE collection
            SET semrush_views = 0,
                semrush_views_7 = 0,
                semrush_views_14 = 0,
                semrush_views_30 = 0,
                semrush_views_60 = 0,
                semrush_rank = 0,
                semrush_rank_change = 0,
                semrush_rank_change_7 = 0,
                semrush_rank_change_14 = 0,
                semrush_rank_change_30 = 0,
                semrush_rank_change_60 = 0,
                semrush_synced_at = ?
            WHERE store_name = ?
            """,
            (now, store_name.lower()),
        )
        for collection in collection_rows_db:
            item_path = _collection_path_key(collection["url"]) or f"/collections/{collection['handle']}".lower().rstrip("/")
            metrics = metrics_by_path.get(item_path)
            if not metrics:
                continue
            rank = int(round(min(metrics["positions"]))) if metrics["positions"] else 0
            previous_rank = min(metrics["previous_positions"]) if metrics["previous_positions"] else 0
            rank_change = round(previous_rank - rank, 2) if previous_rank > 0 and rank > 0 else 0
            views = int(round(metrics["volume"]))
            conn.execute(
                """
                UPDATE collection
                SET semrush_views = ?,
                    semrush_views_7 = ?,
                    semrush_views_14 = ?,
                    semrush_views_30 = ?,
                    semrush_views_60 = ?,
                    semrush_rank = ?,
                    semrush_rank_change = ?,
                    semrush_rank_change_7 = ?,
                    semrush_rank_change_14 = ?,
                    semrush_rank_change_30 = ?,
                    semrush_rank_change_60 = ?,
                    semrush_synced_at = ?
                WHERE store_name = ? AND collection_gid = ?
                """,
                (
                    views,
                    views,
                    views,
                    views,
                    views,
                    rank,
                    rank_change,
                    rank_change,
                    rank_change,
                    rank_change,
                    rank_change,
                    now,
                    store_name.lower(),
                    collection["collection_gid"],
                ),
            )
            matched += 1
            updated += 1
        conn.commit()

    return {
        "store": store_name.lower(),
        "source": "product_semrush_csv",
        "path": str(csv_path),
        "csv_rows": csv_rows,
        "collection_rows": collection_csv_rows,
        "collection_urls": len(metrics_by_path),
        "matched": matched,
        "updated": updated,
        "synced_at": now,
    }


def sync_collection_semrush_metrics(store_name: str | None = "tdo", source: str = "auto", sheet_url: str | None = None) -> dict[str, Any]:
    """Import Semrush collection traffic from the local product CSV, falling back to the shared Google Sheet."""
    ensure_collection_table()
    if source not in {"auto", "google_sheet"}:
        raise ValueError("Semrush source must be auto or google_sheet")
    if source == "auto" and store_name:
        csv_result = _sync_collection_semrush_from_product_csv(store_name=store_name)
        if csv_result:
            return csv_result
    if not str(sheet_url or "").strip():
        raise ValueError("A Semrush Google Sheet URL is required")
    response = requests.get(_semrush_sheet_csv_url(sheet_url), timeout=60)
    if not response.ok:
        raise RuntimeError(f"Semrush sheet fetch failed HTTP {response.status_code}")

    reader = csv.DictReader(io.StringIO(response.text))
    by_path_date: dict[str, dict[date, list[dict[str, float]]]] = {}
    by_url_date: dict[str, dict[date, list[dict[str, float]]]] = {}
    sheet_rows = 0
    for row in reader:
        sheet_rows += 1
        raw_url = row.get("URL") or row.get("Url") or row.get("url")
        path = _collection_path_key(raw_url)
        url_key = _collection_url_key(raw_url)
        row_date = _date_from_sheet(row.get("Timestamp") or row.get("timestamp"))
        if not path or not row_date:
            continue
        metric_row = {
            "traffic": _number_from_sheet(row.get("Traffic") or row.get("traffic")),
            "position": _number_from_sheet(row.get("Position") or row.get("position")),
            "previous_position": _number_from_sheet(row.get("Previous position") or row.get("Previous Position") or row.get("previous position") or row.get("previous_position")),
        }
        by_path_date.setdefault(path, {}).setdefault(row_date, []).append(metric_row)
        if url_key:
            by_url_date.setdefault(url_key, {}).setdefault(row_date, []).append(metric_row)

    def calculate_metrics(day_maps: dict[str, dict[date, list[dict[str, float]]]]) -> dict[str, dict[str, float]]:
        calculated: dict[str, dict[str, float]] = {}
        for key, day_map in day_maps.items():
            latest_date = max(day_map)
            latest_rows = day_map[latest_date]
            latest_position = _best_position(latest_rows)
            latest_previous_position = _best_position([{"position": row.get("previous_position") or 0} for row in latest_rows])
            views_by_window = {
                window: sum(
                    float(row.get("traffic") or 0)
                    for day, rows in day_map.items()
                    if latest_date - timedelta(days=window - 1) <= day <= latest_date
                    for row in rows
                )
                for window in GA4_WINDOWS
            }
            metrics: dict[str, float] = {
                "traffic": views_by_window[30],
                "views_7": views_by_window[7],
                "views_14": views_by_window[14],
                "views_30": views_by_window[30],
                "views_60": views_by_window[60],
                "rank": latest_position,
                "rank_change": 0.0,
                "rank_change_7": 0.0,
                "rank_change_14": 0.0,
                "rank_change_30": 0.0,
                "rank_change_60": 0.0,
            }
            if latest_position > 0:
                if latest_previous_position > 0:
                    direct_change = round(latest_previous_position - latest_position, 2)
                    metrics["rank_change"] = direct_change
                    for window in GA4_WINDOWS:
                        metrics[f"rank_change_{window}"] = direct_change
                else:
                    for window in GA4_WINDOWS:
                        past_position = _position_on_or_before(day_map, latest_date - timedelta(days=window))
                        metrics[f"rank_change_{window}"] = round(past_position - latest_position, 2) if past_position > 0 else 0.0
                    metrics["rank_change"] = metrics["rank_change_30"]
            calculated[key] = metrics
        return calculated

    metrics_by_path = calculate_metrics(by_path_date)
    metrics_by_url = calculate_metrics(by_url_date)

    now = datetime.now(timezone.utc).isoformat()
    matched = 0
    updated = 0
    with get_db() as conn:
        where = "WHERE store_name = ?" if store_name else ""
        params = (store_name.lower(),) if store_name else ()
        collection_rows = conn.execute(
            f"SELECT store_name, collection_gid, url, handle FROM collection {where}", params,
        ).fetchall()
        all_collection_rows = conn.execute("SELECT url, handle FROM collection").fetchall()
        path_counts: dict[str, int] = {}
        for item in all_collection_rows:
            item_path = _collection_path_key(item["url"]) or f"/collections/{item['handle']}".lower().rstrip("/")
            path_counts[item_path] = path_counts.get(item_path, 0) + 1
        reset_sql = """
            UPDATE collection
            SET semrush_views = 0,
                semrush_views_7 = 0,
                semrush_views_14 = 0,
                semrush_views_30 = 0,
                semrush_views_60 = 0,
                semrush_rank = 0,
                semrush_rank_change = 0,
                semrush_rank_change_7 = 0,
                semrush_rank_change_14 = 0,
                semrush_rank_change_30 = 0,
                semrush_rank_change_60 = 0,
                semrush_synced_at = ?
            """ + (" WHERE store_name = ?" if store_name else "")
        conn.execute(
            reset_sql,
            (now, store_name.lower()) if store_name else (now,),
        )
        for collection in collection_rows:
            path = _collection_path_key(collection["url"]) or f"/collections/{collection['handle']}".lower().rstrip("/")
            metrics = metrics_by_url.get(_collection_url_key(collection["url"]))
            if not metrics and path_counts.get(path) == 1:
                metrics = metrics_by_path.get(path)
            if not metrics:
                continue
            conn.execute(
                """
                UPDATE collection
                SET semrush_views = ?,
                    semrush_views_7 = ?,
                    semrush_views_14 = ?,
                    semrush_views_30 = ?,
                    semrush_views_60 = ?,
                    semrush_rank = ?,
                    semrush_rank_change = ?,
                    semrush_rank_change_7 = ?,
                    semrush_rank_change_14 = ?,
                    semrush_rank_change_30 = ?,
                    semrush_rank_change_60 = ?,
                    semrush_synced_at = ?
                WHERE store_name = ? AND collection_gid = ?
                """,
                (
                    int(round(metrics["traffic"])),
                    int(round(metrics["views_7"])),
                    int(round(metrics["views_14"])),
                    int(round(metrics["views_30"])),
                    int(round(metrics["views_60"])),
                    int(round(metrics["rank"])),
                    metrics["rank_change"],
                    metrics["rank_change_7"],
                    metrics["rank_change_14"],
                    metrics["rank_change_30"],
                    metrics["rank_change_60"],
                    now,
                    collection["store_name"],
                    collection["collection_gid"],
                ),
            )
            matched += 1
            updated += 1
        conn.commit()

    return {
        "store": store_name.lower() if store_name else "all",
        "source": "google_sheet",
        "sheet_url": str(sheet_url),
        "sheet_rows": sheet_rows,
        "collection_paths": sorted(metrics_by_path),
        "collection_urls": len(by_path_date),
        "matched": matched,
        "updated": updated,
        "synced_at": now,
    }


def fetch_collection_semrush_daily_chart(url: str, sheet_url: str, days: int = 30) -> dict[str, Any]:
    """Fetch daily Semrush traffic and ranking points from a supplied sheet."""
    days = int(days or 30)
    if days not in GA4_WINDOWS:
        raise ValueError(f"Unsupported Semrush window: {days}. Use one of {GA4_WINDOWS}.")

    target_path = _collection_path_key(url)
    if not target_path:
        raw = (url or "").split("?", 1)[0].rstrip("/").lower()
        target_path = raw if raw.startswith("/collections/") else ""
    if not target_path:
        raise ValueError("Valid collection URL is required")

    response = requests.get(_semrush_sheet_csv_url(sheet_url), timeout=60)
    if not response.ok:
        raise RuntimeError(f"Semrush sheet fetch failed HTTP {response.status_code}")

    reader = csv.DictReader(io.StringIO(response.text))
    day_map: dict[date, list[dict[str, float]]] = {}
    sheet_rows = 0
    for row in reader:
        sheet_rows += 1
        path = _collection_path_key(row.get("URL"))
        if path != target_path:
            continue
        row_date = _date_from_sheet(row.get("Timestamp"))
        if not row_date:
            continue
        day_map.setdefault(row_date, []).append({
            "traffic": _number_from_sheet(row.get("Traffic")),
            "position": _number_from_sheet(row.get("Position")),
        })

    if not day_map:
        end = date.today() - timedelta(days=1)
        start = end - timedelta(days=days - 1)
        return {
            "sheet_rows": sheet_rows,
            "start_date": start.isoformat(),
            "end_date": end.isoformat(),
            "points": [],
        }

    end = max(day_map)
    start = end - timedelta(days=days - 1)
    points = []
    for offset in range(days):
        day = start + timedelta(days=offset)
        rows = day_map.get(day, [])
        traffic = sum(float(row.get("traffic") or 0) for row in rows)
        position = _best_position(rows)
        points.append({
            "date": day.isoformat(),
            "views": int(round(traffic)),
            "rank": int(round(position)) if position > 0 else 0,
        })

    return {
        "sheet_rows": sheet_rows,
        "start_date": start.isoformat(),
        "end_date": end.isoformat(),
        "points": points,
    }
def _path_from_collection_url(value: str | None) -> str:
    raw = (value or "").strip()
    if not raw:
        return ""
    raw = re.sub(r"^https?://[^/]+", "", raw, flags=re.I)
    return raw.split("?", 1)[0].rstrip("/")


def fetch_collection_ga4_period(start: date, end: date) -> tuple[dict[str, dict[str, int]], int]:
    days = (end - start).days + 1
    prev_end = start - timedelta(days=1)
    prev_start = prev_end - timedelta(days=days - 1)

    from services.ga4_service import fetch_top_organic_collections

    current = fetch_top_organic_collections(start.isoformat(), end.isoformat(), limit=10000)
    previous = fetch_top_organic_collections(prev_start.isoformat(), prev_end.isoformat(), limit=10000)

    current_map = {_path_from_collection_url(r.get("url")): int(r.get("pageviews") or 0) for r in current}
    current_ranked = sorted(current, key=lambda r: (-int(r.get("pageviews") or 0), _path_from_collection_url(r.get("url"))))
    previous_ranked = sorted(previous, key=lambda r: (-int(r.get("pageviews") or 0), _path_from_collection_url(r.get("url"))))
    current_rank = {_path_from_collection_url(r.get("url")): idx + 1 for idx, r in enumerate(current_ranked)}
    previous_rank = {_path_from_collection_url(r.get("url")): idx + 1 for idx, r in enumerate(previous_ranked)}
    return {
        path: {
            "views": views,
            "rank": current_rank[path],
            "rank_change": previous_rank[path] - current_rank[path] if path in previous_rank else 0,
        }
        for path, views in current_map.items()
    }, len(current)


def sync_collection_ga4_metrics(days: int = 30, store_name: str = "tdo") -> dict[str, Any]:
    """Populate collection GA4 metrics for one saved window."""
    ensure_collection_table()
    days = int(days or 30)
    if days not in GA4_WINDOWS:
        raise ValueError(f"Unsupported GA4 window: {days}. Use one of {GA4_WINDOWS}.")

    end = date.today() - timedelta(days=1)
    start = end - timedelta(days=days - 1)
    prev_end = start - timedelta(days=1)
    prev_start = prev_end - timedelta(days=days - 1)
    metrics, ga4_rows = fetch_collection_ga4_period(start, end)

    views_col = f"ga4_views_{days}"
    rank_col = f"ga4_rank_{days}"
    rank_change_col = f"ga4_rank_change_{days}"
    now = datetime.now(timezone.utc).isoformat()
    updated = 0
    matched = 0
    with get_db() as conn:
        rows = conn.execute(
            "SELECT collection_gid, url, handle FROM collection WHERE store_name = ?",
            (store_name.lower(),),
        ).fetchall()
        prepared_updates: list[tuple[int, int, int, str]] = []
        for row in rows:
            path = _path_from_collection_url(row["url"]) or f"/collections/{row['handle']}"
            period = metrics.get(path)
            if period is not None:
                matched += 1
            views, rank, rank_change = (period["views"], period["rank"], period["rank_change"]) if period else (0, 0, 0)
            prepared_updates.append((views, rank, rank_change, row["collection_gid"]))

        if ga4_rows and matched == 0:
            raise RuntimeError("GA4 returned collection rows, but none matched Shopify collection URLs. Metrics were not overwritten.")

        for views, rank, rank_change, collection_gid in prepared_updates:
            if days == 30:
                conn.execute(
                    f"""
                    UPDATE collection
                    SET ga4_views = ?, ga4_rank = ?, ga4_rank_change = ?,
                        {views_col} = ?, {rank_col} = ?, {rank_change_col} = ?,
                        ga4_synced_at = ?
                    WHERE store_name = ? AND collection_gid = ?
                    """,
                    (views, rank, rank_change, views, rank, rank_change, now, store_name.lower(), collection_gid),
                )
            else:
                conn.execute(
                    f"""
                    UPDATE collection
                    SET {views_col} = ?, {rank_col} = ?, {rank_change_col} = ?,
                        ga4_synced_at = ?
                    WHERE store_name = ? AND collection_gid = ?
                    """,
                    (views, rank, rank_change, now, store_name.lower(), collection_gid),
                )
            updated += 1
        conn.commit()

    return {
        "store": store_name.lower(),
        "days": days,
        "current_start": start.isoformat(),
        "current_end": end.isoformat(),
        "previous_start": prev_start.isoformat(),
        "previous_end": prev_end.isoformat(),
        "ga4_rows": ga4_rows,
        "matched": matched,
        "updated": updated,
        "synced_at": now,
    }


def sync_collection_ga4_all_metrics(store_name: str = "tdo") -> dict[str, Any]:
    results = [sync_collection_ga4_metrics(days=days, store_name=store_name) for days in GA4_WINDOWS]
    return {
        "store": store_name.lower(),
        "windows": list(GA4_WINDOWS),
        "results": results,
        "updated": sum(int(r.get("updated") or 0) for r in results),
    }



















