"""
shopify_refund_service.py

Syncs Shopify TDO refunded orders and customer LTV data into the local SQLite DB.
Runs every 4 hours via the cs_audit lifespan scheduler.

Data flow:
  Shopify REST API (TDO store)
    /orders.json?financial_status=refunded,partially_refunded  → shopify_refunds table
    /customers.json                                             → shopify_customers table
"""
from __future__ import annotations

import json
import logging
import math
from datetime import datetime, timedelta, timezone
from typing import Any, Generator

import httpx

from config import settings
from database import get_db
from redis_cache import cache_delete_pattern
from services.shopify_service import get_creds_with_valid_token

log = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------
_API_VERSION = settings.SHOPIFY_API_VERSION  # e.g. "2024-04"
_PAGE_SIZE   = 250  # Shopify max per page
_LOOKBACK_DAYS = 90  # Default window for the ROUTINE sync — kept short on purpose.

# A backfill may reach much further. The routine sync stays at 90 days because
# it runs often and must be quick; historical returns are a one-off catch-up,
# so the ceiling is raised rather than the default. Orders older than the
# window are not "not synced yet" — they were never fetched at all, and no
# repeat of the routine sync will ever reach them.
_MAX_LOOKBACK_DAYS = 3650  # ~10 years

# Shopify returns 250 orders per page. The old fixed 40-page ceiling capped a
# store at 10,000 orders and would SILENTLY TRUNCATE a multi-year backfill —
# the sync would report success having quietly skipped the oldest orders,
# which is the worst possible failure for a catch-up job. Pages are therefore
# scaled to the window, with a hard ceiling that still allows 100k orders.
_PAGES_PER_90_DAYS = 40
_MAX_PAGES_CEILING = 400


# Every store the refund sync covers. It was TDO alone, which is why a KOS,
# WDO or IM order could be flagged returned by Shopify and still show no refund
# amount, date or reason anywhere in the app. All four have valid tokens in
# `store_credentials`, so the single-store limit was incidental, not a
# constraint.
_REFUND_STORES = ("tdo", "wdo", "kos", "im")


def _get_store_creds(store: str) -> dict:
    """Fetch valid credentials for one store from the database."""
    try:
        return get_creds_with_valid_token(store)
    except Exception as exc:
        log.warning("[ShopifyRefund] Could not get %s credentials from DB: %s", store.upper(), exc)
        return {}


def _get_tdo_creds() -> dict:
    """TDO credentials. Kept because `sync_customers` below is genuinely
    TDO-only — it writes `shopify_customers`, a TDO LTV table — and widening
    that is a separate concern from refunds."""
    return _get_store_creds("tdo")


def _base_url(creds: dict) -> str:
    """Build the base Shopify Admin API URL for the store."""
    shop_domain = creds.get("shop_domain", "thedressoutlet.myshopify.com")
    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    return f"https://{shop_domain}/admin/api/{api_version}"


def _headers(creds: dict) -> dict[str, str]:
    """Return the Shopify API request headers."""
    return {
        "X-Shopify-Access-Token": creds.get("access_token", ""),
        "Content-Type": "application/json",
    }


def _paginate_orders(
    creds: dict,
    params: dict[str, Any],
    max_pages: int = 40,
) -> Generator[dict, None, None]:
    """Paginate Shopify orders using cursor-based pagination (page_info).

    Yields one order dict per iteration. Params are sent only on the first
    request; subsequent requests use the cursor URL from the Link header.
    """
    url = f"{_base_url(creds)}/orders.json"
    page = 0
    with httpx.Client(timeout=30) as client:
        while url and page < max_pages:
            resp = client.get(url, headers=_headers(creds), params=params if page == 0 else None)
            resp.raise_for_status()
            orders = resp.json().get("orders", [])
            yield from orders
            # Cursor pagination via Link header
            link = resp.headers.get("Link", "")
            next_url = None
            for part in link.split(","):
                part = part.strip()
                if 'rel="next"' in part:
                    next_url = part.split(";")[0].strip().strip("<>")
                    break
            url = next_url
            params = {}  # params only on first request; subsequent use cursor
            page += 1


def _get_refunds_for_order(creds: dict, order_id: int, client: httpx.Client | None = None) -> list[dict]:
    """Fetch refunds for a single Shopify order."""
    url = f"{_base_url(creds)}/orders/{order_id}/refunds.json"
    try:
        if client is not None:
            resp = client.get(url, headers=_headers(creds))
        else:
            with httpx.Client(timeout=30) as c:
                resp = c.get(url, headers=_headers(creds))
        resp.raise_for_status()
        return resp.json().get("refunds", [])
    except Exception as exc:
        log.warning("[ShopifyRefund] Failed to fetch refunds for order %s: %s", order_id, exc)
        return []


def _iso_days_ago(days: int) -> str:
    """Return an ISO-8601 UTC timestamp for `days` ago."""
    dt = datetime.now(timezone.utc) - timedelta(days=days)
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


# ---------------------------------------------------------------------------
# Public: sync_refunds
# ---------------------------------------------------------------------------
def _pages_for_window(lookback_days: int) -> int:
    """Page budget proportional to how far back we are reaching."""
    windows = max(1, math.ceil(lookback_days / 90))
    return min(_PAGES_PER_90_DAYS * windows, _MAX_PAGES_CEILING)


def sync_refunds(lookback_days: int = _LOOKBACK_DAYS) -> dict[str, int]:
    """Fetch refunded/partially-refunded orders from Shopify and upsert into
    the shopify_refunds table.

    Returns a summary dict: {orders_scanned, refund_rows_upserted}.
    """
    lookback_days = max(1, min(int(lookback_days), _MAX_LOOKBACK_DAYS))
    max_pages = _pages_for_window(lookback_days)
    since = _iso_days_ago(lookback_days)
    orders_scanned = 0
    rows_to_insert: list[tuple] = []
    stores_synced: list[str] = []
    truncated: list[str] = []
    log.info(
        "[ShopifyRefund] Refund sync starting — window=%d days, page budget=%d per store (%d orders max)",
        lookback_days, max_pages, max_pages * _PAGE_SIZE,
    )

    for store in _REFUND_STORES:
        creds = _get_store_creds(store)
        if not creds.get("access_token"):
            log.warning("[ShopifyRefund] No %s Shopify token configured — skipping that store", store.upper())
            continue
        stores_synced.append(store.upper())

        params: dict[str, Any] = {
            "status": "any",
            "financial_status": "refunded,partially_refunded",
            "updated_at_min": since,
            "fields": "id,name,email,customer,financial_status,updated_at,line_items",
            "limit": _PAGE_SIZE,
        }

        # Step 1: Fetch orders list (no DB connection open here)
        try:
            orders = list(_paginate_orders(creds, params, max_pages=max_pages))
        except Exception as exc:  # noqa: BLE001 - one store must not fail the rest
            log.warning("[ShopifyRefund] %s order fetch failed: %s", store.upper(), exc)
            continue

        # Hitting the page budget exactly means there were probably more orders
        # than we asked for. Say so rather than reporting a clean success over
        # a partial fetch.
        if len(orders) >= max_pages * _PAGE_SIZE:
            truncated.append(store.upper())
            log.warning(
                "[ShopifyRefund] %s returned %d orders and may have been truncated at the %d-page budget",
                store.upper(), len(orders), max_pages,
            )

        # Step 2: Fetch ALL refund details into memory — NO DB connection open.
        # `_get_refunds_for_order` makes HTTP calls, and these previously ran
        # inside an open DB connection, locking it for minutes.
        for order in orders:
            orders_scanned += 1
            order_id   = str(order.get("id", ""))
            order_name = order.get("name", "")
            customer   = order.get("customer") or {}
            cust_email = (customer.get("email") or order.get("email") or "").strip().lower() or None
            cust_id    = str(customer.get("id", "")) if customer.get("id") else None

            item_map: dict[int, tuple[str, str, str, str]] = {}
            for li in order.get("line_items") or []:
                item_map[li["id"]] = (
                    li.get("title", ""),
                    li.get("product_type") or "",
                    str(li.get("product_id", "") or ""),
                    li.get("sku") or "",
                )

            # HTTP call — done HERE outside DB lock
            try:
                refunds = _get_refunds_for_order(creds, int(order_id))
            except (TypeError, ValueError):
                continue
            for refund in refunds:
                refund_date = refund.get("created_at", "")[:10]
                # The REAL reason. Shopify leaves `refund_line_items[].reason`
                # empty for this merchant — every stored row read
                # `not_specified` — while the human explanation is typed into
                # the refund's note. Captured once per refund and carried onto
                # each of its lines, since the note describes the whole refund.
                note = (refund.get("note") or "").strip() or None
                for rli in refund.get("refund_line_items") or []:
                    li_id    = rli.get("line_item_id")
                    reason   = (rli.get("reason") or "").strip() or "not_specified"
                    # Shopify's disposition for the item: `return`, `cancel`,
                    # `legacy_restock` or `no_restock`. It distinguishes a
                    # genuine customer return from a cancellation, which the
                    # amount alone cannot.
                    restock  = (rli.get("restock_type") or "").strip() or None
                    subtotal = float(rli.get("subtotal", 0) or 0)
                    title, category, product_id, sku = item_map.get(li_id, ("", "", "", ""))
                    rows_to_insert.append((
                        order_id, order_name, cust_email, cust_id,
                        subtotal, reason, title, category, refund_date,
                        product_id or None, sku or None,
                        store.upper(), note, restock,
                    ))

    log.info("[ShopifyRefund] Fetched %d orders across %s, %d refund rows into memory — writing in batches",
             orders_scanned, ",".join(stores_synced) or "no stores", len(rows_to_insert))

    # Step 3: Write to DB in batches of 50 — lock held milliseconds per batch.
    # `INSERT OR IGNORE` against the UNIQUE index replaces the old
    # SELECT-then-INSERT check. That check was not atomic and demonstrably did
    # not hold: order #230003 ended up with each of its three refund lines
    # stored three times, which trebled its reported refund total. An
    # invariant a SELECT cannot enforce, the index can.
    BATCH = 50
    refund_rows_upserted = 0
    for i in range(0, len(rows_to_insert), BATCH):
        batch = rows_to_insert[i:i + BATCH]
        with get_db(write=True) as conn:
            for row in batch:
                cursor = conn.execute(
                    """
                    INSERT OR IGNORE INTO shopify_refunds
                        (order_id, order_name, customer_email, customer_id,
                         refund_amount, refund_reason, product_title,
                         product_category, refund_date, synced_at,
                         product_id, variant_sku, store, refund_note, restock_type)
                    VALUES (?,?,?,?, ?,?,?, ?,?, datetime('now'), ?,?, ?,?,?)
                    """,
                    row,
                )
                refund_rows_upserted += cursor.rowcount or 0
                # A row that already existed may predate the note/restock
                # columns, so backfill them rather than leaving the older row
                # permanently reason-less.
                if not cursor.rowcount and (row[12] or row[13]):
                    conn.execute(
                        """
                        UPDATE shopify_refunds
                           SET refund_note  = COALESCE(refund_note, ?),
                               restock_type = COALESCE(restock_type, ?)
                         WHERE store = ? AND order_id = ? AND product_title = ?
                           AND refund_amount = ? AND refund_date = ?
                        """,
                        (row[12], row[13], row[11], row[0], row[6], row[4], row[8]),
                    )

    log.info(
        "[ShopifyRefund] Sync complete — stores=%s orders=%d refund_rows=%d",
        ",".join(stores_synced) or "none", orders_scanned, refund_rows_upserted,
    )
    return {
        "orders_scanned": orders_scanned,
        "refund_rows_upserted": refund_rows_upserted,
        "stores_synced": len(stores_synced),
        "lookback_days": lookback_days,
        # Empty unless a store hit the page budget — surfaced so a truncated
        # backfill is visible instead of looking like a complete one.
        "truncated_stores": truncated,
    }


# ---------------------------------------------------------------------------
# Public: sync_customers
# ---------------------------------------------------------------------------
def sync_customers(lookback_days: int = _LOOKBACK_DAYS) -> dict[str, int]:
    """Fetch customers from Shopify and upsert LTV + refund totals.

    Computes refund_count and refund_total from the local shopify_refunds table
    (must run after sync_refunds for accurate numbers).

    Returns a summary dict: {customers_upserted}.
    """
    creds = _get_tdo_creds()
    if not creds.get("access_token"):
        return {"customers_upserted": 0}

    since = _iso_days_ago(lookback_days)
    url   = f"{_base_url(creds)}/customers.json"
    params: dict[str, Any] = {
        "updated_at_min": since,
        "fields": "id,email,phone,first_name,last_name,default_address,orders_count,total_spent,last_order_id,tags,updated_at",
        "limit": _PAGE_SIZE,
    }

    customers_upserted = 0
    with get_db() as conn:
        # Build email → (refund_count, refund_total) lookup from local DB
        refund_rows = conn.execute(
            """
            SELECT customer_email,
                   COUNT(*) AS refund_count,
                   SUM(refund_amount) AS refund_total
              FROM shopify_refunds
             WHERE customer_email IS NOT NULL
             GROUP BY customer_email
            """
        ).fetchall()
        refund_map: dict[str, tuple[int, float]] = {
            r["customer_email"]: (r["refund_count"], r["refund_total"] or 0.0)
            for r in refund_rows
        }

    page = 0
    next_url: str | None = url
    all_customers = []
    with httpx.Client(timeout=30) as client:
        while next_url and page < 40:
            resp = client.get(
                next_url,
                headers=_headers(creds),
                params=params if page == 0 else None,
            )
            resp.raise_for_status()
            all_customers.extend(resp.json().get("customers", []))
            
            link = resp.headers.get("Link", "")
            next_url = None
            for part in link.split(","):
                if 'rel="next"' in part.strip():
                    next_url = part.strip().split(";")[0].strip().strip("<>")
                    break
            page += 1

    with get_db() as conn:
        existing_columns = {row["name"] for row in conn.execute("PRAGMA table_info(shopify_customers)")}
    missing_columns = [name for name in ("phone", "company", "address") if name not in existing_columns]
    if missing_columns:
        with get_db(write=True) as conn:
            for name in missing_columns:
                conn.execute(f"ALTER TABLE shopify_customers ADD COLUMN {name} TEXT")

    pending: list[tuple] = []
    for c in all_customers:
        email = (c.get("email") or "").strip().lower() or None
        if not email:
            continue
        default_address = c.get("default_address") or {}
        company = (default_address.get("company") or "").strip() or None
        address_parts = [
            default_address.get("address1"),
            default_address.get("address2"),
            default_address.get("city"),
            default_address.get("province"),
            default_address.get("zip"),
            default_address.get("country"),
        ]
        address = ", ".join(str(part).strip() for part in address_parts if str(part or "").strip()) or None
        cust_id = str(c["id"])
        r_count, r_total = refund_map.get(email, (0, 0.0))
        tags = json.dumps(c.get("tags", "").split(",") if c.get("tags") else [])
        total_spent = float(c.get("total_spent") or 0)
        pending.append((
                cust_id, email,
                (c.get("phone") or "").strip() or None,
                company,
                address,
                c.get("first_name"), c.get("last_name"),
                int(c.get("orders_count") or 0),
                total_spent,
                (c.get("updated_at") or "")[:10] or None,
                r_count, r_total,
                tags,
            ))
    for start in range(0, len(pending), 50):
        with get_db(write=True) as conn:
            conn.executemany(
                """
                INSERT INTO shopify_customers
                    (id, email, phone, company, address, first_name, last_name, orders_count,
                     total_spent, last_order_date, refund_count,
                     refund_total, tags, synced_at)
                VALUES (?,?,?,?,?,?,?, ?,?,?,?, ?,?,datetime('now'))
                ON CONFLICT(id) DO UPDATE SET
                    email=excluded.email,
                    phone=excluded.phone,
                    company=excluded.company,
                    address=excluded.address,
                    first_name=excluded.first_name,
                    last_name=excluded.last_name,
                    orders_count=excluded.orders_count,
                    total_spent=excluded.total_spent,
                    last_order_date=excluded.last_order_date,
                    refund_count=excluded.refund_count,
                    refund_total=excluded.refund_total,
                    tags=excluded.tags,
                    synced_at=datetime('now')
                """,
                pending[start:start + 50],
            )
        customers_upserted += len(pending[start:start + 50])

    log.info("[ShopifyCustomer] Sync complete — customers=%d", customers_upserted)
    return {"customers_upserted": customers_upserted}


# ---------------------------------------------------------------------------
# Internal: recompute return_count_30d in vendor_audit_data
# ---------------------------------------------------------------------------
def _recompute_return_counts(lookback_days: int = 30) -> int:
    """Recompute return_count_30d in vendor_audit_data from shopify_refunds.

    Strategy 1: product_id match (accurate — works after new refund syncs populate product_id).
    Strategy 2: title-match fallback for legacy rows without product_id.
    Returns number of products updated.
    """
    from datetime import timedelta
    cutoff = (datetime.now(timezone.utc) - timedelta(days=lookback_days)).strftime("%Y-%m-%d")

    with get_db(write=True) as conn:
        # Strategy 1: product_id match (fast, accurate)
        pid_rows = conn.execute(
            """SELECT product_id, COUNT(*) cnt
               FROM shopify_refunds
               WHERE product_id IS NOT NULL AND product_id != ''
                 AND refund_date >= ?
               GROUP BY product_id""",
            (cutoff,),
        ).fetchall()

        conn.execute("UPDATE vendor_audit_data SET return_count_30d = 0")

        updated = 0
        if pid_rows:
            for row in pid_rows:
                n = conn.execute(
                    "UPDATE vendor_audit_data SET return_count_30d = ? WHERE tdo_product_id = ?",
                    (row["cnt"], row["product_id"]),
                ).rowcount
                updated += n
            log.info("[ReturnRecompute] product_id match: %d products updated", updated)
        else:
            # Strategy 2: title-match (legacy — no product_id yet)
            import re as _re
            refund_rows = conn.execute(
                """SELECT product_title, COUNT(*) cnt
                   FROM shopify_refunds
                   WHERE refund_date >= ? AND product_title IS NOT NULL AND product_title != ''
                   GROUP BY product_title""",
                (cutoff,),
            ).fetchall()
            products = conn.execute(
                "SELECT style, title FROM vendor_audit_data WHERE style IS NOT NULL"
            ).fetchall()
            style_to_title = {r["style"]: (r["title"] or "").lower() for r in products}
            style_counts: dict[str, int] = {}

            for row in refund_rows:
                rt = (row["product_title"] or "").lower()
                cnt = row["cnt"]
                best, best_len = None, 0
                for style, ptitle in style_to_title.items():
                    if ptitle and len(ptitle) >= 8 and ptitle in rt and len(ptitle) > best_len:
                        best, best_len = style, len(ptitle)
                if not best:
                    for style in style_to_title:
                        if len(style) >= 4 and _re.search(r"\b" + _re.escape(style.lower()) + r"\b", rt):
                            best = style
                            break
                if best:
                    style_counts[best] = style_counts.get(best, 0) + cnt

            for style, cnt in style_counts.items():
                conn.execute(
                    "UPDATE vendor_audit_data SET return_count_30d = ? WHERE style = ?",
                    (cnt, style),
                )
            updated = len(style_counts)
            log.info("[ReturnRecompute] title-match fallback: %d styles updated", updated)

        conn.commit()
    return updated


# ---------------------------------------------------------------------------
# Public: sync_all
# ---------------------------------------------------------------------------
def sync_all(lookback_days: int = _LOOKBACK_DAYS) -> dict[str, Any]:
    """Run full sync: refunds first, then customers (customers use refund data)."""
    result: dict[str, Any] = {}
    try:
        result.update(sync_refunds(lookback_days))
    except Exception as exc:
        log.error("[ShopifyRefund] sync_refunds failed: %s", exc, exc_info=True)
        result["refund_error"] = str(exc)
    try:
        result.update(sync_customers(lookback_days))
    except Exception as exc:
        log.error("[ShopifyCustomer] sync_customers failed: %s", exc, exc_info=True)
        result["customer_error"] = str(exc)

    # Recompute return_count_30d in vendor_audit_data using fresh refund data
    try:
        n = _recompute_return_counts(lookback_days=30)
        result["return_counts_updated"] = n
    except Exception as exc:
        log.warning("[ShopifyRefund] _recompute_return_counts failed: %s", exc)

    # Clear all CS Audit cache after a fresh sync
    cache_delete_pattern("csaudit:*")

    return result
