"""
Redo Returns Service
Syncs Redo return orders into app.db and aggregates them for the dashboard.
"""
from __future__ import annotations

import re
import time
import logging
import json
from collections import defaultdict
from datetime import date, datetime, timezone, timedelta
from typing import Any

import requests
from urllib.parse import quote

from config import settings

logger = logging.getLogger(__name__)

# ── Constants ────────────────────────────────────────────────────────────────
REDO_BASE   = settings.REDO_BASE_URL.rstrip("/")
REDO_TOKEN  = settings.REDO_API
REDO_STORE  = settings.REDO_STORE_ID
REDO_CONFIG_MISSING_ERROR = "REDO_API/REDO_API_TOKEN or REDO_STORE_ID not configured."

MAX_PAGES   = 1000         # safety cap only; normal stop is X-Page-Next missing
REQUEST_TIMEOUT = 20       # seconds per HTTP call
RATE_LIMIT_SLEEP = 2.0     # seconds to wait on 429


# ── Style-number extraction ──────────────────────────────────────────────────
# Matches TDO-style numbers like "EW1234", "24180", "BL-2024", etc.
_STYLE_PATTERNS: list[re.Pattern] = [
    re.compile(r"\b([A-Z]{1,4}\d{3,8}[A-Z]?)\b"),    # e.g. RM9009P, AE81171137, DD1349
    re.compile(r"\b(\d{5,6})\b"),                      # 5–6-digit numeric
    re.compile(r"\b([A-Z]+-\d{3,6})\b"),               # e.g. BL-2024
]

def _is_redo_service_item(title: str = "", sku: str = "", variant_title: str = "") -> bool:
    """Return True for Redo-generated service lines that are not products."""
    sku_lower = str(sku or "").strip().lower()
    text = " ".join(
        str(x or "").strip().lower()
        for x in (title, sku, variant_title)
        if x
    )
    if sku_lower in {"x-redo", "redo", "return-shipping-label"}:
        return True
    return "return shipping label" in text or ("shipping label" in text and "return" in text)


def _extract_style(title: str, sku: str) -> str:
    """Best-effort style extraction from Redo product title or SKU."""
    for source in (sku or "", title or ""):
        for pat in _STYLE_PATTERNS:
            m = pat.search(source.upper())
            if m:
                return m.group(1).upper()
    # Fallback: strip color/size suffix. For vendor-prefixed SKUs such as
    # D-RM9009P-Black-10P, the second segment is the real style.
    if sku:
        parts = [part.strip() for part in sku.split("-") if part.strip()]
        if len(parts) > 1 and len(parts[0]) <= 2:
            return parts[1].upper()
        return parts[0].upper() if parts else sku[:10].upper()
    return (title or "Unknown")[:30].strip()


def _extract_size(variant_title: str, sku: str) -> str:
    """Extract size cleanly from variantTitle or sku."""
    if variant_title and "/" in variant_title:
        tail = variant_title.rsplit("/", 1)[-1].strip()
        if tail:
            return tail

    size_pat = re.compile(
        r"\b(XXS|XS|S|M|L|XL|XXL|2XL|3XL|4XL|5XL|6XL|0XL|1XL|0X|1X|2X|3X|4X|5X|6X|P|PS|PM|PL|PXL|\d{1,2}W|\d{1,2})\b",
        re.IGNORECASE,
    )
    for source in (variant_title or "", sku or ""):
        m = size_pat.search(source)
        if m:
            return m.group(1).upper()

    if sku and "-" in sku:
        parts = [p.strip() for p in sku.split("-") if p.strip()]
        if len(parts) >= 3:
            return parts[-1]

    return variant_title or "N/A"



# ── HTTP helper ──────────────────────────────────────────────────────────────
def _headers() -> dict[str, str]:
    return {
        "Authorization": f"Bearer {REDO_TOKEN}",
        "Accept": "application/json",
        "Content-Type": "application/json",
    }


def _get(url: str, params: dict | None = None, extra_headers: dict | None = None) -> requests.Response:
    """Thin wrapper with retry on 429, transient 5xx and connection drops.

    A full history import is ~500 pages; one transient Redo 500 must not discard it."""
    headers = _headers()
    if extra_headers:
        headers.update(extra_headers)
    for attempt in range(3):
        try:
            resp = requests.get(url, headers=headers, params=params, timeout=REQUEST_TIMEOUT)
            if resp.status_code == 429 or resp.status_code >= 500:
                logger.warning("[Redo] HTTP %d on attempt %d — retrying", resp.status_code, attempt + 1)
                if attempt == 2:
                    resp.raise_for_status()
                time.sleep(RATE_LIMIT_SLEEP * (attempt + 1))
                continue
            resp.raise_for_status()
            return resp
        except (requests.exceptions.Timeout, requests.exceptions.ConnectionError):
            logger.error("[Redo] Timeout/connection error on attempt %d for %s", attempt + 1, url)
            if attempt == 2:
                raise
            time.sleep(RATE_LIMIT_SLEEP * (attempt + 1))
    raise RuntimeError(f"[Redo] Failed after 3 attempts: {url}")


def fetch_all_redo_orders(start_date: str | None = None, on_page=None) -> dict:
    """
    Fetch Redo return order data.
    Returns both the "orders" and "returns" arrays from the API.
    """
    if not REDO_TOKEN or not REDO_STORE:
        raise ValueError(
            f"{REDO_CONFIG_MISSING_ERROR} "
            "Please add them to the .env file."
        )

    url = f"{REDO_BASE}/stores/{REDO_STORE}/returns"
    params: dict[str, Any] = {}
    if start_date:
        try:
            parsed = datetime.fromisoformat(start_date.replace("Z", "+00:00"))
            params["updated_at_min"] = parsed.replace(tzinfo=parsed.tzinfo or timezone.utc).astimezone(timezone.utc).isoformat()
        except Exception:
            params["updated_at_min"] = f"{start_date}T00:00:00Z"

    headers: dict[str, str] = {}
    all_orders: list[dict] = []
    all_returns: list[dict] = []
    seen_order_ids: set[str] = set()
    seen_return_ids: set[str] = set()
    seen_cursors: set[str] = set()
    page = 1

    while page <= MAX_PAGES:
        logger.info("[Redo] Fetching order page %d - store=%s", page, REDO_STORE)
        resp = _get(url, params=params, extra_headers=headers)
        data = resp.json()
        orders = data.get("orders") or []
        returns = data.get("returns") or []
        if not isinstance(orders, list) or not isinstance(returns, list):
            raise ValueError("Redo returned an invalid list response")

        for order in orders:
            order_id = str(order.get("id") or order.get("_id") or order.get("externalId") or "")
            if order_id:
                if order_id in seen_order_ids:
                    continue
                seen_order_ids.add(order_id)
            all_orders.append(order)

        for ret in returns:
            ret_id = str(ret.get("id") or ret.get("_id") or "")
            if ret_id:
                if ret_id in seen_return_ids:
                    continue
                seen_return_ids.add(ret_id)
            all_returns.append(ret)

        if on_page:
            # Lets long imports save each page as it arrives instead of all-or-nothing.
            on_page(orders, returns)

        next_page = resp.headers.get("X-Page-Next") or resp.headers.get("x-page-next")
        if not next_page:
            break

        if next_page in seen_cursors:
            raise RuntimeError("Redo repeated a pagination cursor; import is incomplete")
        seen_cursors.add(next_page)
        # Live API check 2026-10-07: Redo ignores the `page-continue` query param
        # (returns the same cursor forever); only the X-Page-Continue header advances.
        headers["X-Page-Continue"] = next_page
        page += 1
    else:
        raise RuntimeError("Redo pagination limit reached; import is incomplete")

    logger.info("[Redo] Fetched %d orders, %d returns total", len(all_orders), len(all_returns))
    return {"orders": all_orders, "returns": all_returns}


def fetch_redo_return(return_id: str) -> dict:
    """Read one authoritative return after a webhook or during reconciliation."""
    if not REDO_TOKEN or not REDO_STORE:
        raise ValueError(REDO_CONFIG_MISSING_ERROR)
    if not return_id or len(return_id) > 200:
        raise ValueError("Invalid Redo return ID")
    response = _get(f"{REDO_BASE}/returns/{quote(return_id, safe='')}").json()
    result = response.get("return", response) if isinstance(response, dict) else None
    if not isinstance(result, dict) or str(result.get("id") or "") != return_id:
        raise ValueError("Redo return detail did not match the requested ID")
    result = dict(result)
    if response.get("return") and isinstance(response.get("order"), dict):
        result["_source_order"] = response["order"]
    return result


def _iter_line_items(order_obj: dict):
    """Generator to extract line items from a Redo order object."""
    created_raw = (
        order_obj.get("updatedAt")
        or order_obj.get("updated_at")
        or order_obj.get("placedAt")
        or order_obj.get("createdAt")
        or order_obj.get("created_at")
        or ""
    )
    try:
        # Some datetimes end in 'Z' instead of +00:00
        created_dt = datetime.fromisoformat(created_raw.replace("Z", "+00:00"))
        created_str = created_dt.strftime("%Y-%m-%d")
    except Exception:
        created_str = created_raw[:10] if created_raw else "Unknown"

    return_id = order_obj.get("id") or order_obj.get("_id") or order_obj.get("externalId") or ""
    return_status = order_obj.get("status") or "returned"
    customer = order_obj.get("customer") or {}
    customer_email = (
        customer.get("emailAddress")
        or customer.get("email")
        or order_obj.get("customerEmail")
        or order_obj.get("customer_email")
        or ""
    )

    order_number = (
        order_obj.get("name")
        or order_obj.get("orderNumber")
        or order_obj.get("number")
        or order_obj.get("externalId")
        or return_id
        or ""
    )

    line_items = order_obj.get("items") or []

    for item_index, item in enumerate(line_items):
        product = item.get("product") or {}
        variant = item.get("variant") or {}
        price = item.get("price") or {}

        title = product.get("name") or item.get("productTitle") or item.get("title") or ""
        sku = variant.get("sku") or item.get("sku") or item.get("variantSku") or ""
        variant_title = variant.get("name") or item.get("variantTitle") or item.get("variant_title") or ""
        if _is_redo_service_item(title, sku, variant_title):
            continue
        reason = (
            item.get("reason")
            or item.get("returnReason")
            or item.get("return_reason")
            or order_obj.get("reason")
            or "Not specified"
        )

        style = _extract_style(title, sku)
        size  = _extract_size(variant_title, sku)

        yield {
            "return_id":    str(return_id),
            "order_id":     str(return_id),
            "item_index":   item_index,
            "order_number": str(order_number),
            "product_name": title,
            "product_id":   str(product.get("externalId") or product.get("id") or item.get("productId") or ""),
            "variant_name": variant_title,
            "style":        style,
            "title":        title,
            "sku":          sku,
            "size":         size,
            "quantity":     item.get("quantity") or 0,
            "price":        price.get("amount") if isinstance(price, dict) else "",
            "currency":     price.get("currency") if isinstance(price, dict) else "",
            "customer_email": customer_email,
            "reason":       str(reason).strip().capitalize(),
            "status":       str(return_status).lower(),
            "date":         created_str,
        }


def ensure_redo_tables() -> None:
    """Ensure Redo DB tables exist even before the next app restart."""
    from database import get_db

    with get_db() as conn:
        conn.executescript("""
        CREATE TABLE IF NOT EXISTS redo_return_orders (
            order_id       TEXT PRIMARY KEY,
            order_number   TEXT,
            customer_email TEXT,
            status         TEXT,
            order_date     TEXT,
            updated_at     TEXT,
            raw_json       TEXT,
            synced_at      TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_rro_updated_at ON redo_return_orders(updated_at);
        CREATE INDEX IF NOT EXISTS idx_rro_order_date ON redo_return_orders(order_date);

        CREATE TABLE IF NOT EXISTS redo_return_items (
            item_key       TEXT PRIMARY KEY,
            order_id       TEXT NOT NULL,
            order_number   TEXT,
            return_date    TEXT,
            product_name   TEXT,
            product_id     TEXT,
            variant_name   TEXT,
            sku            TEXT,
            style          TEXT,
            size           TEXT,
            quantity       INTEGER DEFAULT 0,
            price          REAL,
            currency       TEXT,
            customer_email TEXT,
            reason         TEXT,
            status         TEXT,
            raw_json       TEXT,
            synced_at      TEXT DEFAULT (datetime('now')),
            FOREIGN KEY(order_id) REFERENCES redo_return_orders(order_id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_rri_return_date ON redo_return_items(return_date);
        CREATE INDEX IF NOT EXISTS idx_rri_style ON redo_return_items(style);
        CREATE INDEX IF NOT EXISTS idx_rri_order_id ON redo_return_items(order_id);
        CREATE INDEX IF NOT EXISTS idx_rri_reason ON redo_return_items(reason);

        CREATE TABLE IF NOT EXISTS redo_sync_state (
            key        TEXT PRIMARY KEY,
            value      TEXT,
            updated_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS redo_return_ranges (
            range_key     TEXT PRIMARY KEY,
            start_date    TEXT NOT NULL,
            end_date      TEXT NOT NULL,
            days          INTEGER,
            synced_at     TEXT NOT NULL,
            orders_seen   INTEGER DEFAULT 0,
            items_written INTEGER DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_rrr_dates ON redo_return_ranges(start_date, end_date);

        CREATE TABLE IF NOT EXISTS redo_return_range_items (
            range_key TEXT NOT NULL,
            item_key  TEXT NOT NULL,
            PRIMARY KEY(range_key, item_key),
            FOREIGN KEY(range_key) REFERENCES redo_return_ranges(range_key) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_rrri_item_key ON redo_return_range_items(item_key);

        -- ── Reason Sync: stores enriched return-reason records from the
        --    'returns' list (separate from 'orders') in the Redo API response.
        CREATE TABLE IF NOT EXISTS redo_return_reasons (
            reason_item_id    TEXT PRIMARY KEY,   -- Redo item id (returns[].items[].id)
            return_id         TEXT NOT NULL,       -- Redo return id (returns[].id)
            order_id          TEXT,               -- Redo order id (returns[].order.id)
            external_order_id TEXT,               -- Shopify order id
            order_number      TEXT,               -- e.g. #236170
            sku               TEXT,
            reason            TEXT,               -- e.g. 'Item Was Too Small'
            reasons_json      TEXT,               -- JSON list of all reasons
            customer_comment  TEXT,
            status            TEXT,               -- return item status
            return_status     TEXT,               -- top-level return status
            return_type       TEXT,               -- 'return' / 'exchange' etc.
            created_at        TEXT,
            updated_at        TEXT,
            synced_at         TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_rdr_sku ON redo_return_reasons(sku);
        CREATE INDEX IF NOT EXISTS idx_rdr_return_id ON redo_return_reasons(return_id);
        CREATE INDEX IF NOT EXISTS idx_rdr_ext_order ON redo_return_reasons(external_order_id);
        CREATE INDEX IF NOT EXISTS idx_rdr_updated ON redo_return_reasons(updated_at);

        CREATE TABLE IF NOT EXISTS shopify_sold_order_ranges (
            range_key   TEXT PRIMARY KEY,
            store_name  TEXT NOT NULL,
            start_date  TEXT NOT NULL,
            end_date    TEXT NOT NULL,
            sold_orders INTEGER NOT NULL DEFAULT 0,
            fetched_at  TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ssor_dates ON shopify_sold_order_ranges(start_date, end_date);
        """)

        try:
            conn.execute("ALTER TABLE redo_return_reasons ADD COLUMN order_id TEXT")
        except Exception:
            pass

        try:
            conn.execute("CREATE INDEX IF NOT EXISTS idx_rdr_order_id ON redo_return_reasons(order_id)")
        except Exception:
            pass



def _order_date(order: dict) -> str:
    raw = (
        order.get("updatedAt")
        or order.get("updated_at")
        or order.get("placedAt")
        or order.get("createdAt")
        or order.get("created_at")
        or ""
    )
    return raw[:10] if raw else ""


def _order_updated_at(order: dict) -> str:
    return (
        order.get("updatedAt")
        or order.get("updated_at")
        or order.get("placedAt")
        or order.get("createdAt")
        or order.get("created_at")
        or ""
    )


def _sync_state(conn, key: str) -> str | None:
    row = conn.execute("SELECT value FROM redo_sync_state WHERE key = ?", (key,)).fetchone()
    return row["value"] if row else None


def _set_sync_state(conn, key: str, value: str) -> None:
    conn.execute(
        """
        INSERT INTO redo_sync_state (key, value, updated_at)
        VALUES (?, ?, datetime('now'))
        ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')
        """,
        (key, value),
    )


def _set_sync_states(conn, values: dict[str, str]) -> None:
    for key, value in values.items():
        _set_sync_state(conn, key, value)


def _upsert_redo_orders(orders_data: dict, replace_all: bool = False) -> dict:
    from database import get_db, background_sync_context

    ensure_redo_tables()
    now = datetime.now(timezone.utc).isoformat()

    orders = orders_data.get("orders") or []
    returns = orders_data.get("returns") or []

    orders_seen = len(returns)
    orders_inserted = 0
    orders_updated = 0
    items_written = 0
    item_keys: list[str] = []

    # Map (order_id, SKU) to order line item
    order_items_map = {}
    for o in orders:
        o_ids = [o.get("id"), o.get("_id"), o.get("externalId")]
        for oid in o_ids:
            if not oid:
                continue
            oid_str = str(oid).strip()
            items = o.get("items") or []
            for item in items:
                v = item.get("variant") or {}
                sku = str(v.get("sku") or item.get("sku") or "").strip().upper()
                if sku:
                    order_items_map[(oid_str, sku)] = item

    with background_sync_context():
        with get_db() as conn:
            from services.sop_returns_tracking import ingest_redo_returns
            ingest_redo_returns(conn, returns)
            if replace_all:
                conn.execute("DELETE FROM redo_return_items")
                conn.execute("DELETE FROM redo_return_orders")
                conn.execute("DELETE FROM redo_return_ranges")
                conn.execute("DELETE FROM redo_return_range_items")

            for ret in returns:
                return_id = str(ret.get("id") or ret.get("_id") or "")
                if not return_id:
                    continue

                existing = conn.execute(
                    "SELECT updated_at FROM redo_return_orders WHERE order_id = ?",
                    (return_id,),
                ).fetchone()
                if existing:
                    orders_updated += 1
                else:
                    orders_inserted += 1

                # Extract order-level details from the return object
                ret_order = ret.get("order") or {}
                order_id_shopify = str(ret_order.get("id") or ret_order.get("externalId") or "")
                order_number = str(ret_order.get("name") or ret_order.get("orderNumber") or "")

                source = ret.get("source") or {}
                customer_email = (
                    source.get("emailAddress")
                    or source.get("email")
                    or ret.get("customerEmail")
                    or ""
                )

                status = str(ret.get("status") or "returned").lower()

                # Get the actual return date (prioritize createdAt/created_at over updatedAt)
                raw_date = (
                    ret.get("createdAt")
                    or ret.get("created_at")
                    or ret.get("updatedAt")
                    or ret.get("updated_at")
                    or ""
                )
                try:
                    dt = datetime.fromisoformat(raw_date.replace("Z", "+00:00"))
                    return_date_str = dt.strftime("%Y-%m-%d")
                except Exception:
                    return_date_str = raw_date[:10] if raw_date else ""

                # Write to redo_return_orders (using return_id as the primary order_id)
                conn.execute(
                    """
                    INSERT INTO redo_return_orders
                        (order_id, order_number, customer_email, status, order_date, updated_at, raw_json, synced_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(order_id) DO UPDATE SET
                        order_number=excluded.order_number,
                        customer_email=excluded.customer_email,
                        status=excluded.status,
                        order_date=excluded.order_date,
                        updated_at=excluded.updated_at,
                        raw_json=excluded.raw_json,
                        synced_at=excluded.synced_at
                    """,
                    (return_id, order_number, customer_email, status, return_date_str,
                     ret.get("updatedAt") or ret.get("updated_at") or raw_date, json.dumps(ret), now),
                )

                # Clear and insert returned items
                conn.execute("DELETE FROM redo_return_items WHERE order_id = ?", (return_id,))

                ret_items = ret.get("items") or []
                for item_index, item in enumerate(ret_items):
                    sku = str(item.get("sku") or "").strip()
                    sku_upper = sku.upper()
                    quantity = item.get("quantity") or 0
                    reason = str(item.get("reason") or "Not specified").strip().capitalize()
                    item_status = str(item.get("status") or status).lower()

                    # Look up full details from the order items map
                    product_name = ""
                    variant_name = ""
                    product_id = str(item.get("productId") or "")
                    price = None
                    currency = ""

                    matched_order_item = None
                    o_ids_to_try = [order_id_shopify, return_id]
                    for oid in o_ids_to_try:
                        if oid and (oid, sku_upper) in order_items_map:
                            matched_order_item = order_items_map[(oid, sku_upper)]
                            break

                    if matched_order_item:
                        p_info = matched_order_item.get("product") or {}
                        v_info = matched_order_item.get("variant") or {}
                        p_price = matched_order_item.get("price") or {}

                        product_name = p_info.get("name") or matched_order_item.get("productTitle") or ""
                        variant_name = v_info.get("name") or matched_order_item.get("variantTitle") or ""
                        if not product_id:
                            product_id = str(p_info.get("externalId") or p_info.get("id") or "")
                        if isinstance(p_price, dict):
                            price = p_price.get("amount")
                            currency = p_price.get("currency")

                    if _is_redo_service_item(product_name, sku, variant_name):
                        continue

                    style = _extract_style(product_name, sku)
                    size = _extract_size(variant_name, sku)

                    item_key = f"{return_id}:{item_index}:{sku}"

                    conn.execute(
                        """
                        INSERT OR REPLACE INTO redo_return_items
                            (item_key, order_id, order_number, return_date, product_name, product_id,
                             variant_name, sku, style, size, quantity, price, currency, customer_email,
                             reason, status, raw_json, synced_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            item_key,
                            return_id,
                            order_number,
                            return_date_str,
                            product_name,
                            product_id,
                            variant_name,
                            sku,
                            style,
                            size,
                            quantity,
                            price,
                            currency,
                            customer_email,
                            reason,
                            item_status,
                            "",
                            now,
                        ),
                    )
                    items_written += 1
                    item_keys.append(item_key)

    return {
        "orders_seen": orders_seen,
        "orders_inserted": orders_inserted,
        "orders_updated": orders_updated,
        "items_written": items_written,
        "_item_keys": item_keys,
    }


def _range_key(start_date: str, end_date: str) -> str:
    return f"{start_date}:{end_date}"


def _record_redo_range(
    conn,
    *,
    start_date: str,
    end_date: str,
    days: int,
    synced_at: str,
    orders_seen: int,
    items_written: int,
    item_keys: list[str],
    replace: bool = True,
) -> None:
    key = _range_key(start_date, end_date)
    conn.execute(
        """
        INSERT INTO redo_return_ranges
            (range_key, start_date, end_date, days, synced_at, orders_seen, items_written)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(range_key) DO UPDATE SET
            days=excluded.days,
            synced_at=excluded.synced_at,
            orders_seen=excluded.orders_seen,
            items_written=excluded.items_written
        """,
        (key, start_date, end_date, days, synced_at, orders_seen, items_written),
    )
    if replace:
        conn.execute("DELETE FROM redo_return_range_items WHERE range_key = ?", (key,))
    conn.executemany(
        "INSERT OR IGNORE INTO redo_return_range_items (range_key, item_key) VALUES (?, ?)",
        [(key, item_key) for item_key in item_keys],
    )


def _append_items_to_active_ranges(conn, item_keys: list[str], synced_at: str) -> None:
    if not item_keys:
        return
    ranges = conn.execute(
        "SELECT range_key FROM redo_return_ranges WHERE date('now') BETWEEN start_date AND end_date"
    ).fetchall()
    for row in ranges:
        key = row["range_key"]
        conn.executemany(
            "INSERT OR IGNORE INTO redo_return_range_items (range_key, item_key) VALUES (?, ?)",
            [(key, item_key) for item_key in item_keys],
        )
        conn.execute(
            """
            UPDATE redo_return_ranges
            SET synced_at = ?, items_written = (
                SELECT COUNT(*) FROM redo_return_range_items WHERE range_key = ?
            )
            WHERE range_key = ?
            """,
            (synced_at, key, key),
        )


def sync_redo_returns(
    days: int = 90,
    force_full: bool = False,
    start_date: str | None = None,
    end_date: str | None = None,
) -> dict:
    """Sync Redo data into app.db.

    Full sync replaces DB with the requested lookback window. Incremental sync
    fetches from the last sync timestamp and upserts into the existing DB.
    """
    from database import get_db

    ensure_redo_tables()
    with get_db() as conn:
        last_sync = _sync_state(conn, "last_redo_sync_at")
        data_start = _sync_state(conn, "last_redo_sync_start_date")
        data_end = _sync_state(conn, "last_redo_sync_end_date")

    if start_date and not force_full:
        start_dt = datetime.fromisoformat(start_date)
        sync_mode = "range"
    elif force_full or not last_sync:
        if start_date:
            start_dt = datetime.fromisoformat(start_date)
        else:
            start_dt = datetime.now(timezone.utc) - timedelta(days=days)
        sync_mode = "full"
    else:
        try:
            start_dt = datetime.fromisoformat(last_sync.replace("Z", "+00:00"))
        except Exception:
            start_dt = datetime.now(timezone.utc) - timedelta(days=days)
        sync_mode = "incremental"

    start_date = start_dt.strftime("%Y-%m-%d")
    end_date = end_date or datetime.now(timezone.utc).strftime("%Y-%m-%d")
    fetched_at = datetime.now(timezone.utc).isoformat()
    orders = fetch_all_redo_orders(start_date)
    result = _upsert_redo_orders(orders, replace_all=(sync_mode == "full"))
    item_keys = result.pop("_item_keys", [])

    with get_db() as conn:
        _set_sync_state(conn, "last_redo_sync_at", fetched_at)
        _set_sync_state(conn, "last_redo_sync_mode", sync_mode)
        if sync_mode == "full":
            _set_sync_state(conn, "last_redo_sync_start_date", start_date)
            _set_sync_state(conn, "last_redo_sync_end_date", end_date)
            _set_sync_state(conn, "last_redo_sync_days", str(days))
        elif data_start:
            _set_sync_state(conn, "last_redo_sync_start_date", data_start)
            _set_sync_state(conn, "last_redo_sync_end_date", data_end or end_date)
        if sync_mode in {"full", "range"}:
            _record_redo_range(
                conn,
                start_date=start_date,
                end_date=end_date,
                days=days,
                synced_at=fetched_at,
                orders_seen=result["orders_seen"],
                items_written=result["items_written"],
                item_keys=item_keys,
                replace=True,
            )
        else:
            _append_items_to_active_ranges(conn, item_keys, fetched_at)

    try:
        sync_redo_reason_data(days=days, start_date=start_date)
    except Exception as exc:
        logger.warning("[Redo] Automatic reason sync during return sync failed: %s", exc)

    return {
        "sync_mode": sync_mode,
        "start_date": start_date,
        "end_date": end_date,
        "synced_at": fetched_at,
        **result,
    }



def run_redo_sync_job(
    days: int = 90,
    force_full: bool = False,
    start_date: str | None = None,
    end_date: str | None = None,
) -> dict:
    """Run sync with DB-visible progress state for the UI."""
    from database import get_db

    ensure_redo_tables()
    started_at = datetime.now(timezone.utc).isoformat()
    with get_db() as conn:
        _set_sync_states(conn, {
            "redo_sync_is_running": "1",
            "redo_sync_started_at": started_at,
            "redo_sync_error": "",
        })

    try:
        result = sync_redo_returns(
            days=days,
            force_full=force_full,
            start_date=start_date,
            end_date=end_date,
        )
        warmup = {"errors": []}
        warmup_end_date = result.get("end_date") or end_date
        warmup_start_date = result.get("start_date") or start_date

        if result.get("sync_mode") == "full":
            try:
                warmup["redo_ranges"] = prebuild_redo_dashboard_ranges(warmup_end_date)
            except Exception as exc:
                logger.exception("[Redo] Failed to prebuild dashboard ranges: %s", exc)
                warmup["errors"].append(f"redo_ranges: {exc}")

            try:
                warmup["shopify_sold_counts"] = prewarm_shopify_sold_order_counts(
                    warmup_end_date,
                    store_name="tdo",
                )
            except Exception as exc:
                logger.exception("[Redo] Failed to prewarm Shopify sold counts: %s", exc)
                warmup["errors"].append(f"shopify_sold_counts: {exc}")

        # Always run reason sync for both full and incremental mode to keep reasons up to date
        try:
            warmup["reason_sync"] = sync_redo_reason_data(
                days=days,
                start_date=warmup_start_date,
            )
        except Exception as exc:
            logger.exception("[Redo] Failed to sync return reasons: %s", exc)
            warmup["errors"].append(f"reason_sync: {exc}")

        result["full_sync_warmup"] = warmup
        with get_db() as conn:
            state_updates = {
                "redo_sync_is_running": "0",
                "redo_sync_finished_at": datetime.now(timezone.utc).isoformat(),
                "redo_sync_error": "",
                "redo_sync_last_result": json.dumps(result),
            }
            if result.get("full_sync_warmup", {}).get("errors"):
                state_updates["redo_sync_error"] = "; ".join(result["full_sync_warmup"]["errors"])
            _set_sync_states(conn, {
                **state_updates,
            })
        return result
    except Exception as exc:
        with get_db() as conn:
            _set_sync_states(conn, {
                "redo_sync_is_running": "0",
                "redo_sync_finished_at": datetime.now(timezone.utc).isoformat(),
                "redo_sync_error": str(exc),
            })
        raise


def load_redo_return_items(start_date: str, end_date: str, *, include_undated: bool = False,
                          _workspace_dates: bool = False) -> list[dict]:
    """Load dashboard-ready Redo line items from app.db."""
    from database import get_db

    ensure_redo_tables()
    with get_db() as conn:
        select_sql = """
            SELECT
                i.item_key AS return_id,
                i.order_id,
                i.order_number,
                CASE WHEN json_extract(o.raw_json, '$.order.id') IS NOT NULL
                     THEN json_extract(o.raw_json, '$.createdAt') END AS requested_at,
                COALESCE(i.return_date, substr(rr.updated_at, 1, 10), substr(rr.created_at, 1, 10)) AS return_date,
                COALESCE(i.return_date, substr(rr.updated_at, 1, 10), substr(rr.created_at, 1, 10)) AS date,
                i.product_name,
                i.product_id,
                i.variant_name,
                i.sku,
                i.style,
                i.size,
                i.quantity,
                i.price,
                i.currency,
                i.customer_email,
                COALESCE(
                    NULLIF(NULLIF(i.reason, ''), 'Not specified'),
                    rr.reason,
                    legacy_rr.reason,
                    i.reason,
                    'Not specified'
                ) AS reason,
                COALESCE(rr.return_status, legacy_rr.return_status, i.status) AS status,
                COALESCE(rr.customer_comment, legacy_rr.customer_comment) AS customer_comment,
                CASE WHEN json_valid(o.raw_json) AND EXISTS (
                    SELECT 1 FROM json_each(o.raw_json, '$.compensationMethods') WHERE value = 'exchange'
                ) THEN 'exchange' ELSE COALESCE(rr.return_type, legacy_rr.return_type) END AS return_type,
                json_extract(o.raw_json, '$.customer.name.given') || ' ' || json_extract(o.raw_json, '$.customer.name.surname') AS customer_name,
                json_extract(o.raw_json, '$.total.amount') AS order_total,
                json_extract(o.raw_json, '$.discounts.amount') AS order_discounts,
                json_extract(o.raw_json, '$.shippingCost.amount') AS shipping_cost,
                json_extract(o.raw_json, '$.taxes.amount') AS taxes
            FROM redo_return_items i
            LEFT JOIN (
                SELECT return_id, order_number, sku,
                       MAX(reason) AS reason,
                       MAX(created_at) AS created_at,
                       MAX(updated_at) AS updated_at,
                       MAX(return_status) AS return_status,
                       MAX(customer_comment) AS customer_comment,
                       MAX(return_type) AS return_type
                FROM redo_return_reasons
                GROUP BY return_id, sku
            ) rr
              ON rr.return_id = i.order_id AND rr.sku = i.sku
            LEFT JOIN (
                SELECT order_id, sku, MAX(return_type) AS return_type,
                       MAX(return_status) AS return_status, MAX(reason) AS reason,
                       MAX(customer_comment) AS customer_comment
                FROM redo_return_reasons GROUP BY order_id, sku
            ) legacy_rr ON legacy_rr.order_id = i.order_id AND legacy_rr.sku = i.sku
            LEFT JOIN redo_return_orders o ON o.order_id = i.order_id
        """
        key = _range_key(start_date, end_date)
        range_row = conn.execute(
            "SELECT 1 FROM redo_return_ranges WHERE range_key = ?",
            (key,),
        ).fetchone()
        if range_row and not _workspace_dates:
            rows = conn.execute(
                f"""
                {select_sql}
                JOIN redo_return_range_items ri ON ri.item_key = i.item_key
                WHERE ri.range_key = ?
                  AND (i.return_date IS NULL OR i.return_date = '' OR (i.return_date >= ? AND i.return_date <= ?))
                  AND NOT (json_extract(o.raw_json, '$.status') IS NULL AND EXISTS (
                      SELECT 1 FROM redo_return_orders current_order JOIN redo_return_items current_item
                        ON current_item.order_id = current_order.order_id
                       WHERE json_extract(current_order.raw_json, '$.order.id') = i.order_id
                         AND current_item.sku = i.sku
                  ))
                ORDER BY i.return_date DESC, i.synced_at DESC
                """,
                (key, start_date, end_date),
            ).fetchall()
        else:
            rows = conn.execute(
                f"""
                {select_sql}
                WHERE ((i.return_date >= ? AND i.return_date <= ?)
                       OR (? AND (i.return_date IS NULL OR i.return_date = '')))
                  AND NOT (json_extract(o.raw_json, '$.status') IS NULL AND EXISTS (
                      SELECT 1 FROM redo_return_orders current_order JOIN redo_return_items current_item
                        ON current_item.order_id = current_order.order_id
                       WHERE json_extract(current_order.raw_json, '$.order.id') = i.order_id
                         AND current_item.sku = i.sku
                  ))
                ORDER BY i.return_date DESC, i.synced_at DESC
                """,
                (start_date, end_date, int(include_undated)),
            ).fetchall()

    items: list[dict] = []
    for row in rows:
        item = dict(row)
        if not _workspace_dates:
            item.pop("requested_at", None)
        if _is_redo_service_item(
            item.get("product_name", ""),
            item.get("sku", ""),
            item.get("variant_name", ""),
        ):
            continue
        item["style"] = _extract_style(item.get("product_name", ""), item.get("sku", "")) or item.get("style")
        items.append(item)
    return items


def load_redo_workspace_items(start_date: str | None = None, end_date: str | None = None) -> list[dict]:
    """Use business dates for the work queue without changing legacy analytics dates."""
    from services.sop_returns_tracking import completion_day

    start = date.fromisoformat(start_date) if start_date else date.min
    end = date.fromisoformat(end_date) if end_date else date.max
    if start > end:
        raise ValueError("Start date must be on or before end date.")
    # The original cache stores the UTC creation day. Widen before converting
    # exact timestamps, including dates around midnight and DST transitions.
    lower = max(date.min.toordinal(), start.toordinal() - 1)
    upper = min(date.max.toordinal(), end.toordinal() + 1)
    rows = load_redo_return_items(date.fromordinal(lower).isoformat(), date.fromordinal(upper).isoformat(),
                                  include_undated=True, _workspace_dates=True)
    selected = []
    for item in rows:
        day = item.get("date") or ""
        item["date_basis"] = "legacy_source_date"
        if item.get("requested_at"):
            try:
                day = completion_day(item["requested_at"])
                item["date_basis"] = "request_created_at"
            except (ValueError, TypeError, OverflowError):
                item["date_basis"] = "unverified_source_date"
        if (start_date or end_date) and not day:
            continue
        if day and (day < start.isoformat() or day > end.isoformat()):
            continue
        item["date"] = item["return_date"] = day
        selected.append(item)
    return sorted(selected, key=lambda item: item["date"], reverse=True)


def count_redo_returned_orders_by_return_date(start_date: str, end_date: str) -> int:
    """Count unique returned orders by Shopify order placement date to calculate correct cohort return rate."""
    from database import get_db

    ensure_redo_tables()
    with get_db() as conn:
        row = conn.execute(
            """
            SELECT COUNT(DISTINCT order_id) AS returned_orders
            FROM redo_return_items
            WHERE return_date >= ?
              AND return_date <= ?
              AND LOWER(COALESCE(sku, '')) NOT IN ('x-redo', 'redo', 'return-shipping-label')
              AND LOWER(COALESCE(product_name, '')) NOT LIKE '%return shipping label%'
            """,
            (start_date, end_date),
        ).fetchone()
    return int(row["returned_orders"] or 0) if row else 0


def _shopify_sold_order_range_key(store_name: str, start_date: str, end_date: str) -> str:
    return f"{store_name.lower()}:{start_date}:{end_date}"


def _dashboard_preset_ranges(end_date: str | None = None) -> list[dict]:
    if end_date:
        try:
            end_day = datetime.fromisoformat(end_date).date()
        except Exception:
            end_day = datetime.now(timezone.utc).date()
    else:
        end_day = datetime.now(timezone.utc).date()

    ranges = []
    for days in (1, 7, 14, 30, 60, 90):
        start_day = end_day - timedelta(days=days - 1)
        ranges.append({
            "label": "24h" if days == 1 else f"{days}d",
            "days": days,
            "start_date": start_day.isoformat(),
            "end_date": end_day.isoformat(),
        })
    return ranges


def sync_redo_range_membership(
    start_date: str,
    end_date: str,
    days: int,
) -> dict:
    """
    Store exact Redo memberships for a dashboard range by querying the local DB.
    Does not hit the live API, making it extremely fast.
    """
    import sqlite3
    from database import get_db

    ensure_redo_tables()
    fetched_at = datetime.now(timezone.utc).isoformat()

    with get_db() as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            """
            SELECT item_key, order_id 
            FROM redo_return_items 
            WHERE return_date >= ? AND return_date <= ?
            """,
            (start_date, end_date),
        ).fetchall()
        item_keys = [r["item_key"] for r in rows]
        orders_seen = len(set(r["order_id"] for r in rows))
        items_written = len(item_keys)

        _record_redo_range(
            conn,
            start_date=start_date,
            end_date=end_date,
            days=days,
            synced_at=fetched_at,
            orders_seen=orders_seen,
            items_written=items_written,
            item_keys=item_keys,
            replace=True,
        )

    return {
        "start_date": start_date,
        "end_date": end_date,
        "synced_at": fetched_at,
        "orders_seen": orders_seen,
        "orders_inserted": 0,
        "orders_updated": 0,
        "items_written": items_written,
    }


def prebuild_redo_dashboard_ranges(end_date: str | None = None) -> dict:
    """Fetch and store exact Redo memberships for all dashboard presets."""
    from database import get_db

    result: dict[str, dict] = {}
    for preset in _dashboard_preset_ranges(end_date):
        if preset["days"] == 90:
            key = _range_key(preset["start_date"], preset["end_date"])
            with get_db() as conn:
                row = conn.execute(
                    """
                    SELECT r.items_written AS items,
                           r.orders_seen AS orders
                    FROM redo_return_ranges r
                    WHERE r.range_key = ?
                    """,
                    (key,),
                ).fetchone()
            if row:
                result[preset["label"]] = {
                    "start_date": preset["start_date"],
                    "end_date": preset["end_date"],
                    "items": int(row["items"] or 0),
                    "orders": int(row["orders"] or 0),
                    "source": "full_sync",
                }
                continue

        range_result = sync_redo_range_membership(
            preset["start_date"],
            preset["end_date"],
            preset["days"],
        )
        result[preset["label"]] = {
            "start_date": preset["start_date"],
            "end_date": preset["end_date"],
            "items": range_result.get("items_written", 0),
            "orders": range_result.get("orders_seen", 0),
        }
    return result


def get_shopify_sold_order_count(
    start_date: str,
    end_date: str,
    store_name: str = "tdo",
    force_refresh: bool = False,
) -> int:
    """
    Return Shopify sold-order count for a date range.

    Counts are persisted in app.db by date range. For ranges ending today, the
    stored value is refreshed once per hour so 24h/current presets do not stay
    stale all day.
    """
    from database import get_db
    from services.shopify_service import get_creds_with_valid_token

    ensure_redo_tables()
    key = _shopify_sold_order_range_key(store_name, start_date, end_date)
    today = datetime.now(timezone.utc).date().isoformat()

    with get_db() as conn:
        row = conn.execute(
            """
            SELECT sold_orders, fetched_at
            FROM shopify_sold_order_ranges
            WHERE range_key = ?
            """,
            (key,),
        ).fetchone()
        if row and not force_refresh:
            fetched_at = str(row["fetched_at"] or "")
            fetched_hour = fetched_at[:13]
            current_hour = datetime.now(timezone.utc).isoformat()[:13]
            range_includes_today = end_date >= today
            if not range_includes_today or fetched_hour == current_hour:
                return int(row["sold_orders"] or 0)

    creds = get_creds_with_valid_token(store_name)
    shop_domain = creds.get("shop_domain", "thedressoutlet.myshopify.com")
    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    token = creds.get("access_token")
    if not token:
        raise RuntimeError(f"Shopify token missing for {store_name}")

    url = f"https://{shop_domain}/admin/api/{api_version}/orders/count.json"
    headers = {
        "X-Shopify-Access-Token": token,
        "Content-Type": "application/json",
    }
    params = {
        "status": "any",
        "created_at_min": f"{start_date}T00:00:00Z",
        "created_at_max": f"{end_date}T23:59:59Z",
    }
    resp = requests.get(url, headers=headers, params=params, timeout=20)
    resp.raise_for_status()
    sold_orders = int((resp.json() or {}).get("count") or 0)
    fetched_at = datetime.now(timezone.utc).isoformat()

    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO shopify_sold_order_ranges
                (range_key, store_name, start_date, end_date, sold_orders, fetched_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(range_key) DO UPDATE SET
                sold_orders=excluded.sold_orders,
                fetched_at=excluded.fetched_at
            """,
            (key, store_name.lower(), start_date, end_date, sold_orders, fetched_at),
        )

    return sold_orders


def prewarm_shopify_sold_order_counts(
    end_date: str | None = None,
    store_name: str = "tdo",
) -> dict:
    """Fetch/store Shopify sold-order counts for every dashboard preset."""
    result: dict[str, dict] = {}
    for preset in _dashboard_preset_ranges(end_date):
        sold_orders = get_shopify_sold_order_count(
            preset["start_date"],
            preset["end_date"],
            store_name=store_name,
            force_refresh=True,
        )
        result[preset["label"]] = {
            "start_date": preset["start_date"],
            "end_date": preset["end_date"],
            "sold_orders": sold_orders,
        }
    return result


def redo_sync_status() -> dict:
    from database import get_db

    ensure_redo_tables()
    with get_db() as conn:
        last_sync = _sync_state(conn, "last_redo_sync_at")
        sync_start = _sync_state(conn, "last_redo_sync_start_date")
        sync_end = _sync_state(conn, "last_redo_sync_end_date")
        is_running = _sync_state(conn, "redo_sync_is_running") == "1"
        started_at = _sync_state(conn, "redo_sync_started_at")
        finished_at = _sync_state(conn, "redo_sync_finished_at")
        error = _sync_state(conn, "redo_sync_error") or ""
        if error.startswith("REDO_API or REDO_STORE_ID not configured") and REDO_TOKEN and REDO_STORE:
            error = ""
            _set_sync_state(conn, "redo_sync_error", "")
        if is_running and finished_at and started_at and finished_at >= started_at:
            is_running = False
            _set_sync_state(conn, "redo_sync_is_running", "0")
        last_result_raw = _sync_state(conn, "redo_sync_last_result")
        counts = conn.execute(
            """
            SELECT
                COUNT(*) AS total_items,
                COUNT(DISTINCT i.order_id) AS total_orders,
                MIN(COALESCE(substr(r.updated_at, 1, 10), i.return_date)) AS min_date,
                MAX(COALESCE(substr(r.updated_at, 1, 10), i.return_date)) AS max_date
            FROM redo_return_items i
            LEFT JOIN (
                SELECT sku, order_number, MAX(updated_at) AS updated_at
                FROM redo_return_reasons
                GROUP BY sku, order_number
            ) r ON r.sku = i.sku AND r.order_number = i.order_number
            """
        ).fetchone()
    try:
        last_result = json.loads(last_result_raw) if last_result_raw else None
    except Exception:
        last_result = None
    return {
        "last_sync_at": last_sync,
        "sync_start_date": sync_start,
        "sync_end_date": sync_end,
        "is_syncing": is_running,
        "sync_started_at": started_at,
        "sync_finished_at": finished_at,
        "sync_error": error,
        "last_result": last_result,
        "total_items": counts["total_items"] if counts else 0,
        "total_orders": counts["total_orders"] if counts else 0,
        "min_date": counts["min_date"] if counts else None,
        "max_date": counts["max_date"] if counts else None,
        "has_data": bool(counts and counts["total_items"]),
    }


# ── Aggregations ─────────────────────────────────────────────────────────────
def get_top_styles(line_items: list[dict], limit: int = 20, days: int = 30) -> list[dict]:
    """Return top-N styles ordered by return count with style return rate (Style Returns / Style Units Sold * 100)."""
    import os
    import sqlite3
    from config import settings

    # Count unique order numbers per style (not individual line items)
    # so that 2 SKUs returned in the same order count as 1 return — matching Products section.
    seen_orders: dict[str, set] = defaultdict(set)
    counts: dict[str, int] = defaultdict(int)
    for li in line_items:
        s = li.get("style")
        order = li.get("order_number") or li.get("order_id") or ""
        if s:
            if order and order not in seen_orders[s]:
                seen_orders[s].add(order)
                counts[s] += 1
            elif not order:
                counts[s] += 1

    total_returns = sum(counts.values()) or 1
    sorted_styles = sorted(counts.items(), key=lambda x: x[1], reverse=True)[:limit]
    style_names = [s for s, _ in sorted_styles]

    sales_map: dict[str, int] = {}
    data_db_path = getattr(settings, "DATA_DB_PATH", "")
    if data_db_path and os.path.exists(data_db_path) and style_names:
        try:
            sold_col = "units_sold_30d"
            if days > 60:
                sold_col = "units_sold_90d"
            elif days > 30:
                sold_col = "units_sold_60d"

            placeholders = ",".join("?" for _ in style_names)
            with sqlite3.connect(data_db_path) as conn:
                conn.row_factory = sqlite3.Row
                rows = conn.execute(
                    f"SELECT style, {sold_col} AS units_sold FROM dashboard WHERE style IN ({placeholders})",
                    style_names,
                ).fetchall()
                for r in rows:
                    sales_map[r["style"]] = int(r["units_sold"] or 0)
        except Exception as exc:
            logger.warning("[Returns] Failed to load units_sold for top styles: %s", exc)

    result: list[dict] = []
    for style, count in sorted_styles:
        units_sold = sales_map.get(style, 0)
        if units_sold > 0:
            pct = min(100.0, round((count / units_sold) * 100, 1))
        else:
            pct = round((count / total_returns) * 100, 1)

        result.append({
            "style":      style,
            "count":      count,
            "units_sold": units_sold,
            "pct":        pct,
        })
    return result



def get_top_reasons(line_items: list[dict], limit: int = 20) -> list[dict]:
    """Return top-N return-reasons sorted by frequency."""
    counts: dict[str, int] = defaultdict(int)
    for li in line_items:
        counts[li["reason"]] += 1

    total = sum(counts.values()) or 1
    sorted_reasons = sorted(counts.items(), key=lambda x: x[1], reverse=True)[:limit]

    return [
        {
            "reason": reason,
            "count":  count,
            "pct":    round(count / total * 100, 1),
        }
        for reason, count in sorted_reasons
    ]


def get_returns_by_style(line_items: list[dict]) -> list[dict]:
    """
    Group line-items by style.
    Returns a list of { style, count, last_return_date, details: [...] }
    sorted by count desc.
    """
    grouped: dict[str, dict] = {}
    for li in line_items:
        s = li["style"]
        if s not in grouped:
            grouped[s] = {
                "style":            s,
                "count":            0,
                "last_return_date": "",
                "details":          [],
            }
        # Count by unique order number per style to match Products section counting
        order_num = li.get("order_number") or li.get("order_id") or ""
        counted_orders = grouped[s].setdefault("_counted_orders", set())
        if order_num and order_num not in counted_orders:
            counted_orders.add(order_num)
            grouped[s]["count"] += 1
        elif not order_num:
            grouped[s]["count"] += 1

        # Track newest date
        d = li["date"]
        if d > grouped[s]["last_return_date"]:
            grouped[s]["last_return_date"] = d

        grouped[s]["details"].append({
            "return_id":    li["return_id"],
            "order_id":     li.get("order_id", ""),
            "order_number": li["order_number"],
            "date":         li["date"],
            "product_name": li.get("product_name", ""),
            "sku":          li["sku"],
            "size":         li["size"],
            "quantity":     li.get("quantity", 0),
            "price":        li.get("price", ""),
            "currency":     li.get("currency", ""),
            "customer_email": li.get("customer_email", ""),
            "reason":       li["reason"],
            "status":       li["status"],
        })

    result = sorted(grouped.values(), key=lambda x: x["count"], reverse=True)
    return result


# ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
# REASON SYNC — separate pipeline that reads the 'returns' key (not 'orders')
# from the same /stores/{storeId}/returns endpoint and backfills reason data
# into redo_return_items without touching any existing sync logic.
# ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━


def fetch_all_redo_returns(start_date: str | None = None) -> list[dict]:
    """Use the same validated cursor pagination for reason and case imports."""
    return fetch_all_redo_orders(start_date)["returns"]


def _upsert_reason_records(returns: list[dict], now: str) -> dict:
    """
    Insert/update rows in redo_return_reasons and backfill reason in
    redo_return_items (matched by sku).  Returns counts.
    """
    from database import get_db, background_sync_context

    ensure_redo_tables()

    reasons_written = 0
    items_backfilled = 0

    with background_sync_context():
        with get_db() as conn:
            from services.sop_returns_tracking import ingest_redo_returns
            ingest_redo_returns(conn, returns)
            for ret in returns:
                return_id    = str(ret.get("id") or "")
                return_status = str(ret.get("status") or "").lower()
                return_type   = str(ret.get("type") or "")
                created_at    = ret.get("createdAt") or ret.get("created_at") or ""
                updated_at    = ret.get("updatedAt") or ret.get("updated_at") or ""

                # Resolve Redo order id + Shopify order id + number from the 'order' sub-object
                order_obj         = ret.get("order") or {}
                redo_order_id     = str(order_obj.get("id") or ret.get("orderId") or "")
                external_order_id = str(
                    order_obj.get("externalId")
                    or (ret.get("externalOrderIds") or [None])[0]
                    or ""
                )
                order_number = str(order_obj.get("name") or "")

                for item in ret.get("items") or []:
                    reason_item_id = str(item.get("id") or "")
                    if not reason_item_id:
                        continue

                    sku              = str(item.get("sku") or "")
                    reason           = str(item.get("reason") or "").strip()
                    reasons_list     = item.get("reasons") or []
                    customer_comment = str(item.get("customerComment") or "").strip()
                    item_status      = str(item.get("status") or "").lower()

                    # Normalise reason text
                    if not reason and reasons_list:
                        reason = str(reasons_list[0]).strip()
                    # Try multipleChoiceQuestions as last resort
                    if not reason:
                        for q in item.get("multipleChoiceQuestions") or []:
                            ans = str(q.get("answer") or "").strip()
                            if ans:
                                reason = ans
                                break
                    if not reason:
                        reason = "Not specified"

                    # Upsert into redo_return_reasons
                    conn.execute(
                        """
                        INSERT INTO redo_return_reasons
                            (reason_item_id, return_id, order_id, external_order_id, order_number,
                             sku, reason, reasons_json, customer_comment, status,
                             return_status, return_type, created_at, updated_at, synced_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(reason_item_id) DO UPDATE SET
                            order_id=excluded.order_id,
                            external_order_id=excluded.external_order_id,
                            order_number=excluded.order_number,
                            sku=excluded.sku,
                            reason=excluded.reason,
                            reasons_json=excluded.reasons_json,
                            customer_comment=excluded.customer_comment,
                            status=excluded.status,
                            return_status=excluded.return_status,
                            return_type=excluded.return_type,
                            updated_at=excluded.updated_at,
                            synced_at=excluded.synced_at
                        """,
                        (
                            reason_item_id, return_id, redo_order_id, external_order_id, order_number,
                            sku, reason, json.dumps(reasons_list), customer_comment,
                            item_status, return_status, return_type,
                            created_at, updated_at, now,
                        ),
                    )

                    reasons_written += 1

                    # Backfill only the matching returned item. Matching by SKU
                    # alone can copy one customer's reason to older returns for
                    # the same product variant.
                    # Disabled to keep table data completely separate.
                    pass

    return {"reasons_written": reasons_written, "items_backfilled": items_backfilled}


def sync_redo_reason_data(
    days: int = 90,
    start_date: str | None = None,
) -> dict:
    """
    Pull the 'returns' list from Redo (reason-enriched) and write to DB.

    This is a completely separate sync from sync_redo_returns().  It does NOT
    touch redo_return_orders, redo_return_ranges, or any sync-state key used
    by the main sync.  The only shared table it writes to is redo_return_items
    (backfill only — reason column) and the new redo_return_reasons table.
    """
    ensure_redo_tables()

    if not start_date:
        start_date = (
            datetime.now(timezone.utc) - timedelta(days=days)
        ).strftime("%Y-%m-%d")

    fetched_at = datetime.now(timezone.utc).isoformat()
    logger.info("[Redo/Reasons] Starting reason sync from %s", start_date)

    from database import get_db

    with get_db() as conn:
        _set_sync_state(conn, "redo_reason_sync_is_running", "1")
        _set_sync_state(conn, "redo_reason_sync_started_at", fetched_at)
        _set_sync_state(conn, "redo_reason_sync_error", "")

    try:
        returns = fetch_all_redo_returns(start_date)
        result  = _upsert_reason_records(returns, fetched_at)

        summary = {
            "start_date":        start_date,
            "synced_at":         fetched_at,
            "returns_fetched":   len(returns),
            "reasons_written":   result["reasons_written"],
            "items_backfilled":  result["items_backfilled"],
        }
        logger.info(
            "[Redo/Reasons] Done — %d returns, %d reason rows, %d items backfilled",
            len(returns), result["reasons_written"], result["items_backfilled"],
        )

        with get_db() as conn:
            _set_sync_state(conn, "redo_reason_sync_is_running", "0")
            _set_sync_state(conn, "redo_reason_sync_finished_at", datetime.now(timezone.utc).isoformat())
            _set_sync_state(conn, "redo_reason_sync_last_result", json.dumps(summary))
            _set_sync_state(conn, "redo_reason_sync_error", "")

        return summary

    except Exception as exc:
        logger.exception("[Redo/Reasons] Sync failed: %s", exc)
        with get_db() as conn:
            _set_sync_state(conn, "redo_reason_sync_is_running", "0")
            _set_sync_state(conn, "redo_reason_sync_finished_at", datetime.now(timezone.utc).isoformat())
            _set_sync_state(conn, "redo_reason_sync_error", str(exc))
        raise


def get_reason_sync_status() -> dict:
    """Return current state of the reason-sync pipeline."""
    from database import get_db

    ensure_redo_tables()
    with get_db() as conn:
        is_running  = _sync_state(conn, "redo_reason_sync_is_running") == "1"
        started_at  = _sync_state(conn, "redo_reason_sync_started_at") or ""
        finished_at = _sync_state(conn, "redo_reason_sync_finished_at") or ""
        error       = _sync_state(conn, "redo_reason_sync_error") or ""
        last_raw    = _sync_state(conn, "redo_reason_sync_last_result") or ""

        # Guard against stale running flag
        if is_running and finished_at and finished_at >= started_at:
            is_running = False
            _set_sync_state(conn, "redo_reason_sync_is_running", "0")

        counts = conn.execute(
            """
            SELECT
                COUNT(*)                                       AS total_reason_rows,
                COUNT(DISTINCT sku)                            AS unique_skus,
                SUM(CASE WHEN reason != 'Not specified' THEN 1 ELSE 0 END) AS with_reason
            FROM redo_return_reasons
            """
        ).fetchone()

        backfilled = conn.execute(
            """
            SELECT COUNT(*) AS cnt
            FROM redo_return_items
            WHERE reason IS NOT NULL
              AND reason != ''
              AND reason != 'Not specified'
            """
        ).fetchone()

    try:
        last_result = json.loads(last_raw) if last_raw else None
    except Exception:
        last_result = None

    return {
        "is_syncing":           is_running,
        "started_at":           started_at,
        "finished_at":          finished_at,
        "error":                error,
        "last_result":          last_result,
        "total_reason_rows":    counts["total_reason_rows"] if counts else 0,
        "unique_skus":          counts["unique_skus"] if counts else 0,
        "with_reason":          counts["with_reason"] if counts else 0,
        "items_backfilled":     backfilled["cnt"] if backfilled else 0,
    }
