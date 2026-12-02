# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations
"""
W List customer snapshots stored in app.db.customer_master.

WDO/KOS/IA: Shopify customer directory and verified order histories.
TDO: the existing curated membership, refreshed from matching Shopify customers.
FAIRE: customers represented in the Faire order feed.
Manual profile overrides and notes are owned by the dashboard, never the importer.
"""

import logging
import json
import time
import threading
import re
import sqlite3
from functools import wraps
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from typing import Any

import requests

from config import settings
from database import background_sync_context, get_db
from redis_cache import cache_delete_pattern, cache_get, cache_set
from services import customer_master_snapshot as snapshots
from services import customer_master_shopify as shopify_snapshot
from services import customer_master_sync_state as sync_state

log = logging.getLogger(__name__)
_SHOPIFY_CUSTOMER_CREDS_CACHE: dict[str, dict[str, Any] | None] = {}
_PRODUCT_IMAGES_CACHE: dict[tuple[str, str], str] = {}
CUSTOMER_MASTER_CACHE_TTL_SECONDS = 600

CACHE_TTL_HOURS = 24  # sync data is valid for 24 hours


def _shopify_customer_store_key(store: str) -> str:
    store_key = (store or "").strip().lower()
    return "im" if store_key == "ia" else store_key


def _sync_shopify_token_to_credential_dbs(store_key: str, creds: dict[str, Any] | None) -> None:
    token = str((creds or {}).get("access_token") or "").strip()
    if not store_key or not token:
        return
    now = datetime.now(timezone.utc).isoformat()
    for db_path in (settings.DB_PATH, settings.DATA_DB_PATH):
        try:
            with sqlite3.connect(db_path) as conn:
                conn.execute(
                    """
                    UPDATE store_credentials
                       SET access_token = ?, last_checked_at = ?, last_error = NULL
                     WHERE lower(store_name) = lower(?)
                    """,
                    (token, now, store_key),
                )
                if store_key == "im":
                    conn.execute(
                        """
                        UPDATE store_credentials
                           SET access_token = ?, last_checked_at = ?, last_error = NULL
                         WHERE lower(store_name) = lower('ia')
                        """,
                        (token, now),
                    )
                conn.commit()
        except sqlite3.Error:
            continue


def _refresh_shopify_customer_creds_after_auth_failure(
    store: str,
    current_creds: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    store_key = _shopify_customer_store_key(store)
    if not store_key:
        return None
    try:
        from services import shopify_service

        mark_bad = getattr(shopify_service, "_mark_credential_auth_failed", None)
        if callable(mark_bad):
            mark_bad(current_creds)
        _SHOPIFY_CUSTOMER_CREDS_CACHE.pop(store_key, None)
        try:
            shopify_service.refresh_token(store_key)
        except Exception:
            pass
        creds = shopify_service.get_creds_with_valid_token(store_key)
        _sync_shopify_token_to_credential_dbs(store_key, creds)
        _SHOPIFY_CUSTOMER_CREDS_CACHE[store_key] = creds
        log.info("[CustomerMaster] Refreshed Shopify creds after 401 for %s", store.upper())
        return creds
    except Exception as exc:
        log.warning("[CustomerMaster] Shopify credential refresh after 401 failed for %s: %s", store, exc)
        return None


SHEET_PRIMARY_STORE = "TDO"
API_PRIMARY_STORES = ("WDO", "KOS", "IA", "FAIRE")
# Keep Shopify GraphQL query cost under the single-request limit.
CUSTOMER_PAGE_SIZE = 10
# Headroom on the page budget, and the ceiling used only when a store's own
# customer count cannot be read. See `_page_budget`.
_CUSTOMER_PAGE_BUDGET_MARGIN = 20
_CUSTOMER_PAGE_HARD_CAP = 20_000
ORDERS_PER_CUSTOMER = 100
LINE_ITEMS_PER_ORDER = 100
ORDER_PAGE_SIZE = 10
_LIVE_SYNC_LOCK = threading.Lock()
_LIVE_SYNC_STATE: dict[str, Any] = {
    "running": False,
    "done": True,
    "pct": 0,
    "step": "",
    "started_at": None,
    "updated_at": None,
    "completed_at": None,
    "error": None,
}


def _set_live_sync_state(**updates: Any) -> None:
    with _LIVE_SYNC_LOCK:
        _LIVE_SYNC_STATE.update(updates)


def _money_pair(money_set: dict | None) -> dict:
    """Pick the USD figure out of a Shopify MoneyBag, and keep what was charged.

    Shopify returns every amount TWICE — `shopMoney` in the store's currency and
    `presentmentMoney` in the currency the buyer checked out in. Reading only
    one of them and printing a "$" is what turned a Ft93,100 line into $93,100.

    If neither side is USD nothing is invented: `usd` is None and `needs_fx` is
    set, so the UI can say so instead of showing a number that is 300x wrong.
    """
    money_set = money_set or {}
    shop = money_set.get("shopMoney") or {}
    pres = money_set.get("presentmentMoney") or {}

    def amt(m):
        try:
            return float(m.get("amount") or 0.0)
        except Exception:
            return 0.0

    shop_cur = str(shop.get("currencyCode") or "").upper()
    pres_cur = str(pres.get("currencyCode") or "").upper()

    usd = amt(shop) if shop_cur == "USD" else (amt(pres) if pres_cur == "USD" else None)
    paid_amount = amt(pres) if pres_cur else amt(shop)
    paid_currency = pres_cur or shop_cur or "USD"

    return {
        "usd": usd,
        "paid_amount": round(paid_amount, 2),
        "paid_currency": paid_currency,
        "needs_fx": usd is None,
    }


def _usd_from_transactions(order: dict) -> float | None:
    """The USD Shopify actually settled for this order, from its transactions.

    This is the figure the Shopify order page shows as "Paid $430.38 USD
    (1 USD = 307.689638 HUF)". On a Managed Markets order both sides of
    `currentTotalPriceSet` come back in the buyer's currency, so the order total
    alone can never produce dollars — the transaction can.

    Successful sales and captures are added and successful refunds subtracted.
    Authorizations and voids do not move settled money.
    """
    total = 0.0
    seen_usd = False
    for tx in (order.get("transactions") or []):
        if str(tx.get("status") or "").upper() not in ("SUCCESS", ""):
            continue
        amount_set = tx.get("amountSet") or {}
        for side in ("shopMoney", "presentmentMoney"):
            money = amount_set.get(side) or {}
            if str(money.get("currencyCode") or "").upper() != "USD":
                continue
            try:
                value = float(money.get("amount") or 0.0)
            except Exception:
                continue
            kind = str(tx.get("kind") or "").upper()
            if kind == "REFUND":
                total -= value
            elif kind in ("SALE", "CAPTURE"):
                total += value
            else:
                continue
            seen_usd = True
            break  # one USD side per transaction is enough
    return round(total, 2) if seen_usd else None


def _order_money(order: dict) -> dict:
    """Resolve an order's USD total, and what the customer actually paid.

    Shopify returns every amount twice: `shopMoney` in the store's own currency
    and `presentmentMoney` in the currency the customer checked out in. The
    dashboard adds figures up and prints a "$", so it MUST use the USD one —
    a Ft132,425 order was being counted as $132,425.

    Whichever of the two sets is USD wins. If NEITHER is (which is possible on
    some Managed Markets orders), nothing is invented: `usd` stays None and
    `needs_fx` is set, so the UI keeps saying "not converted" rather than
    printing a number that is wrong by a factor of 300.
    """
    money = _money_pair(order.get("currentTotalPriceSet"))
    if money["usd"] is None:
        # Neither side of the total was USD — ask the transactions, which is
        # where Shopify records what it settled in dollars.
        money["usd"] = _usd_from_transactions(order)
        money["needs_fx"] = money["usd"] is None
    # The rate this order actually converted at, so its LINE items can be shown
    # in dollars too. Shopify gives no per-line USD on these orders, and one
    # order settles at one rate, so deriving it here is exact rather than a
    # guess at today's rate.
    if money["usd"] and money["paid_amount"] and money["paid_currency"] != "USD":
        money["fx_rate"] = round(money["paid_amount"] / money["usd"], 6)
    else:
        money["fx_rate"] = None
    return money


# ── Draft orders ───────────────────────────────────────────────────
# A wholesale draft (D735) is built in Shopify admin with dozens of real
# product lines, but once the customer pays, the ORDER that results carries a
# single custom line — "Draft Order D735", quantity 1, at the full total. That
# is why such a row shows no picture, no SKU, and what looks like a $3,213
# dress. The draft still holds the truth (47 items), so it is fetched
# separately and the count is attached to the order.

DRAFT_REF_RE = re.compile(r"\b(D\d{2,})\b", re.I)

# Shopify's draft-order search does NOT support a `name:` filter — it accepts
# the term and silently returns the whole draft list, so a `name:D735` query
# answers with #D1, #D2, #D3 and the real draft is never found. Measured
# against the live WDO store, not assumed. A BARE term does work, but it is a
# search: "D735" also returns "#D745". So a draft is resolved in two steps —
# search for the term, confirm the exact name, then read that draft BY ID.
# Reading by id is also far cheaper: 14 cost points instead of pulling 250 line
# items for each of 50 search hits.
DRAFT_SEARCH_QUERY = """
query($q: String!) {
  draftOrders(first: 50, query: $q) {
    edges { node { id name } }
  }
}
"""

DRAFT_ORDER_QUERY = """
query($id: ID!) {
  node(id: $id) {
    ... on DraftOrder {
      id
      name
      status
      subtotalPriceSet { shopMoney { amount currencyCode } }
      lineItems(first: 250) {
        edges { node { quantity title } }
      }
    }
  }
}
"""

# The same draft, asked for in FULL. The count query above stays deliberately
# minimal because it runs for every draft-paid order of every customer during a
# sync. This one runs only when someone opens a draft row on screen, so it can
# afford the pictures, SKUs, variants and per-line money that turn "1 item,
# $3,213" back into the 47 garments the customer actually ordered.
DRAFT_ORDER_DETAIL_QUERY = """
query($id: ID!) {
  node(id: $id) {
    ... on DraftOrder {
      id
      name
      status
      createdAt
      updatedAt
      invoiceUrl
      subtotalPriceSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
      totalPriceSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
      lineItems(first: 250) {
        pageInfo { hasNextPage }
        edges {
          node {
            title
            sku
            quantity
            variantTitle
            image { url }
            product { id }
            variant { id image { url } }
            originalUnitPriceSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
            discountedUnitPriceSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
          }
        }
      }
    }
  }
}
"""

# One draft is referenced by every order that paid it, and a sync touches the
# same customer repeatedly — so each reference is fetched at most once per run.
_DRAFT_CACHE: dict[tuple[str, str], dict[str, Any] | None] = {}
# A draft's id never changes, so the search step is done once per reference and
# both the count path and the detail path reuse the answer.
_DRAFT_ID_CACHE: dict[tuple[str, str], str | None] = {}


def _draft_ref_from_title(title: str | None) -> str | None:
    """"Draft Order D735" / "Remaining Balance D700" -> "D735" / "D700"."""
    m = DRAFT_REF_RE.search(str(title or ""))
    return m.group(1).upper() if m else None


def _draft_graphql(store: str, query: str, variables: dict) -> dict | None:
    """POST one draft-order query to a store's Shopify GraphQL endpoint.

    Returns the decoded body, or None when the store has no credentials, the
    call failed, or Shopify answered 200 with a GraphQL `errors` block — which
    is how it rejects an unknown FIELD, i.e. exactly what an API-version change
    looks like. Returning None for that case lets the caller fall back instead
    of showing the user nothing.
    """
    store_normalized = "im" if str(store).strip().lower() == "ia" else store
    creds = _get_shopify_creds_for_customer_lookup(store_normalized)
    if not creds:
        return None
    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    url = f"https://{creds['shop_domain']}/admin/api/{api_version}/graphql.json"
    resp = requests.post(
        url,
        headers={
            "X-Shopify-Access-Token": creds["access_token"],
            "Content-Type": "application/json",
        },
        json={"query": query, "variables": variables},
        timeout=15,
    )
    if resp.status_code != 200:
        log.debug("[CustomerMaster] draft query HTTP %s for %s", resp.status_code, store)
        return None
    body = resp.json()
    if body.get("errors"):
        log.warning("[CustomerMaster] draft query errors for %s: %s", store, body["errors"])
        return None
    return body


def _resolve_draft_id(store: str, ref: str) -> str | None:
    """The Shopify gid of the draft actually named `ref`, or None.

    The search is fuzzy — "D735" returns #D735 AND #D745 — so the name is
    confirmed rather than the first hit trusted. Without that check D70 would
    happily answer for D700.
    """
    key = (str(store or "").lower(), ref.upper())
    if key in _DRAFT_ID_CACHE:
        return _DRAFT_ID_CACHE[key]

    found: str | None = None
    try:
        body = _draft_graphql(store, DRAFT_SEARCH_QUERY, {"q": ref})
        edges = ((((body or {}).get("data") or {}).get("draftOrders") or {}).get("edges") or [])
        for edge in edges:
            node = edge.get("node") or {}
            if str(node.get("name") or "").lstrip("#").upper() == ref.upper():
                found = str(node.get("id") or "") or None
                break
    except Exception as exc:
        log.debug("[CustomerMaster] draft id lookup failed for %s/%s: %s", store, ref, exc)

    _DRAFT_ID_CACHE[key] = found
    return found


def _fetch_draft_order(store: str, ref: str) -> dict[str, Any] | None:
    """Item count and total for one draft reference, or None if unavailable.

    Fails SOFT on purpose: a missing draft, a permissions error or a timeout
    must never break a customer sync. The order still syncs, just without the
    item count, and the next run can pick it up.
    """
    key = (str(store or "").lower(), ref.upper())
    if key in _DRAFT_CACHE:
        return _DRAFT_CACHE[key]

    result: dict[str, Any] | None = None
    try:
        draft_id = _resolve_draft_id(store, ref)
        node = None
        if draft_id:
            body = _draft_graphql(store, DRAFT_ORDER_QUERY, {"id": draft_id})
            node = ((body or {}).get("data") or {}).get("node") or None
        if node:
            lines = ((node.get("lineItems") or {}).get("edges") or [])
            units = 0
            for le in lines:
                try:
                    units += int((le.get("node") or {}).get("quantity") or 0)
                except Exception:
                    pass
            money = (node.get("subtotalPriceSet") or {}).get("shopMoney") or {}
            result = {
                "draft_ref": ref.upper(),
                "draft_status": str(node.get("status") or ""),
                "draft_line_count": len(lines),
                "draft_item_count": units,
                "draft_subtotal": float(money.get("amount") or 0.0),
                "draft_currency": str(money.get("currencyCode") or "USD"),
            }
    except Exception as exc:
        log.debug("[CustomerMaster] draft lookup failed for %s/%s: %s", store, ref, exc)

    _DRAFT_CACHE[key] = result
    return result


def fetch_draft_order_detail(store: str, ref: str) -> dict[str, Any] | None:
    """Every line of one draft, shaped exactly like an order's `products`.

    The paid order carries a single custom line, so the dashboard can only ever
    say "1 item" for what was a 47-piece wholesale order. The draft still holds
    the truth, and this is where it is read back out.

    `products` deliberately uses the SAME keys as the per-order line items built
    during a sync (`title`, `variant_title`, `sku`, `quantity`, `price`,
    `paid_price`, `paid_currency`, `needs_fx`, `image_url`, `product_id`,
    `variant_id`) so the UI renders drafted pieces through the renderers it
    already has, and the two can never drift into showing the same garment two
    different ways.

    Returns None when the draft cannot be read at all; the caller turns that
    into a message on the row rather than an error page.
    """
    ref = str(ref or "").strip().upper()
    if not ref:
        return None

    draft_id = _resolve_draft_id(store, ref)
    if not draft_id:
        return None

    body = _draft_graphql(store, DRAFT_ORDER_DETAIL_QUERY, {"id": draft_id})
    node = ((body or {}).get("data") or {}).get("node") or None
    if node is None:
        # The rich query can be refused wholesale by an older API version. The
        # minimal one is known to work, so fall back to it and return the
        # counts — a header with no rows beats an empty dropdown.
        basic = _fetch_draft_order(store, ref)
        if not basic:
            return None
        return {**basic, "products": [], "detail_available": False, "truncated": False}

    subtotal = _money_pair(node.get("subtotalPriceSet"))
    total = _money_pair(node.get("totalPriceSet"))
    # One draft settles at one rate, so a rate derived from its own subtotal is
    # exact for its lines rather than a guess at today's rate. Same reasoning,
    # and same arithmetic, as `_order_money` uses for order lines.
    fx_rate = None
    if subtotal["usd"] and subtotal["paid_amount"] and subtotal["paid_currency"] != "USD":
        fx_rate = round(subtotal["paid_amount"] / subtotal["usd"], 6)

    line_edges = ((node.get("lineItems") or {}).get("edges") or [])
    has_next = bool(((node.get("lineItems") or {}).get("pageInfo") or {}).get("hasNextPage"))
    products: list[dict[str, Any]] = []
    units = 0
    for edge in line_edges:
        li = edge.get("node") or {}
        try:
            quantity = int(li.get("quantity") or 0)
        except Exception:
            quantity = 0
        units += quantity
        # What the customer is actually charged per piece: the discounted price
        # where there is one, the original otherwise. Reading only the original
        # would overstate a discounted wholesale draft.
        line_money = _money_pair(li.get("discountedUnitPriceSet"))
        if not line_money["paid_amount"]:
            line_money = _money_pair(li.get("originalUnitPriceSet"))
        if line_money["usd"] is None and fx_rate:
            line_money["usd"] = round(line_money["paid_amount"] / fx_rate, 2)
            line_money["needs_fx"] = False
        # The pre-discount unit price in USD, for the struck-through figure.
        original_money = _money_pair(li.get("originalUnitPriceSet"))
        original_usd = original_money["usd"]
        if original_usd is None and fx_rate and original_money["paid_amount"]:
            original_usd = round(original_money["paid_amount"] / fx_rate, 2)
        variant_node = li.get("variant") or {}
        product_id = _gid_num((li.get("product") or {}).get("id") or (variant_node.get("product") or {}).get("id"))
        image_url = (li.get("image") or {}).get("url") or (variant_node.get("image") or {}).get("url")
        if not image_url and product_id:
            image_url = _PRODUCT_IMAGES_CACHE.get((str(store).lower(), str(product_id)))
        products.append(
            {
                "title": li.get("title") or "Unknown Product",
                "variant_title": li.get("variantTitle") or "",
                "sku": li.get("sku") or "",
                "quantity": quantity,
                # `price` is the USD unit price the dashboard adds up. With no
                # USD side it stays 0 rather than becoming a foreign number
                # wearing a dollar sign; what was charged is kept beside it.
                "price": line_money["usd"] if line_money["usd"] is not None else 0.0,
                "original_price": (
                    original_usd
                    if original_usd and line_money["usd"] is not None and original_usd > line_money["usd"] + 0.004
                    else None
                ),
                "paid_price": line_money["paid_amount"],
                "paid_currency": line_money["paid_currency"],
                "needs_fx": line_money["needs_fx"],
                "image_url": image_url,
                "product_id": product_id,
                "variant_id": _gid_num(variant_node.get("id")),
            }
        )

    return {
        "draft_ref": ref,
        "draft_id": _gid_num(node.get("id")),
        "draft_status": str(node.get("status") or ""),
        "draft_created_at": str(node.get("createdAt") or "")[:10],
        "draft_updated_at": str(node.get("updatedAt") or "")[:10],
        "invoice_url": node.get("invoiceUrl") or None,
        "draft_line_count": len(line_edges),
        "draft_item_count": units,
        # NULL, not 0.0, when Shopify gives no USD side. A CAD draft was
        # reporting "USD 0.00" beside a real CAD subtotal, because a zero is a
        # figure and the UI had no way to tell it from "we don't know". None
        # lets the UI fall back to printing the charged amount in its own
        # currency, which is the truth.
        "draft_subtotal": subtotal["usd"],
        "draft_paid_subtotal": subtotal["paid_amount"],
        "draft_total": total["usd"],
        "draft_paid_total": total["paid_amount"],
        "draft_currency": subtotal["paid_currency"] or "USD",
        "draft_needs_fx": subtotal["needs_fx"],
        "fx_rate": fx_rate,
        "products": products,
        "detail_available": True,
        # Shopify caps a nested connection at 250. A bigger draft would be
        # silently half-shown, so the flag is carried and the UI says so.
        "truncated": has_next,
    }


# ── Photos for hand-typed draft lines ──────────────────────────────
# A wholesale draft is often typed by hand in Shopify admin: "EG4629 PEACOCK
# 14" as a CUSTOM line with no product, no variant and no SKU behind it. Those
# lines carry no image, and the local product tables only cover what this store
# still stocks, so a Badgley Mischka sample from two seasons ago resolves to
# nothing and the row shows an empty square.
#
# Shopify itself can still find many of them by style code. One request covers
# up to 20 codes using GraphQL aliases, the answer is written into the payload,
# and the payload is stored — so this runs ONCE per draft, ever.
PRODUCT_IMAGE_ALIAS_LIMIT = 20


def fetch_product_images_by_term(store: str, terms: list[str]) -> dict[str, str]:
    """`{term: image_url}` for whatever Shopify can still find, by search term.

    Terms that match nothing are simply absent — a deleted product has no photo
    anywhere, and a blank square is the honest answer for it.
    """
    unique = [t for t in dict.fromkeys(str(t or "").strip() for t in terms) if t]
    found: dict[str, str] = {}
    for start in range(0, len(unique), PRODUCT_IMAGE_ALIAS_LIMIT):
        batch = unique[start : start + PRODUCT_IMAGE_ALIAS_LIMIT]
        # Aliases, so twenty lookups cost one round trip instead of twenty.
        parts = []
        variables: dict[str, Any] = {}
        declarations = []
        for index, term in enumerate(batch):
            key = f"q{index}"
            declarations.append(f"${key}: String!")
            variables[key] = term
            parts.append(
                f'  a{index}: products(first: 1, query: ${key}) '
                "{ edges { node { featuredImage { url } images(first: 1) { edges { node { url } } } } } }"
            )
        query = "query(" + ", ".join(declarations) + ") {\n" + "\n".join(parts) + "\n}"
        try:
            body = _draft_graphql(store, query, variables)
        except Exception as exc:  # noqa: BLE001 - a photo is decoration
            log.debug("[CustomerMaster] product image lookup failed for %s: %s", store, exc)
            body = None
        data = ((body or {}).get("data") or {})
        for index, term in enumerate(batch):
            edges = ((data.get(f"a{index}") or {}).get("edges") or [])
            if not edges:
                continue
            node = edges[0].get("node") or {}
            url = (node.get("featuredImage") or {}).get("url")
            if not url:
                image_edges = ((node.get("images") or {}).get("edges") or [])
                url = ((image_edges[0].get("node") or {}).get("url")) if image_edges else None
            if url:
                found[term] = url
    return found


# ── Facts for hand-typed draft lines ───────────────────────────────
# A wholesale draft is often typed by hand in Shopify admin: "AE 8455298 3XL
# Taupe" as a CUSTOM line with no product, no variant and therefore no SKU, no
# colour, no size, no photo and no real product name — just whatever the person
# building the draft typed. The local catalogue cannot rescue those lines
# because these are brand styles it never stocked.
#
# Shopify still knows them. Asking it for the product behind a style code
# returns the real title, its picture AND its variants — and a variant's colour
# and size can then be matched against the typed text, which is what turns
# "AE 8455298 3XL Taupe" into a named product in Taupe, size 3XL, with a SKU.
#
# Eight styles per request: each alias asks for up to sixty variants, and
# Shopify's cost budget is roughly the node count.
PRODUCT_FACT_ALIAS_LIMIT = 8


def fetch_product_facts_by_term(store: str, terms: list[str]) -> dict[str, dict]:
    """`{term: {title, image_url, variants:[{sku, color, size, image_url}]}}`.

    Terms Shopify cannot place are simply absent — a deleted product has no
    facts anywhere, and an empty cell is the honest answer for it.
    """
    unique = [t for t in dict.fromkeys(str(t or "").strip() for t in terms) if t]
    found: dict[str, dict] = {}
    for start in range(0, len(unique), PRODUCT_FACT_ALIAS_LIMIT):
        batch = unique[start : start + PRODUCT_FACT_ALIAS_LIMIT]
        declarations, parts = [], []
        variables: dict[str, Any] = {}
        # Built from a plain template rather than an f-string: GraphQL is all
        # braces, and escaping every one of them as `{{` is how an earlier
        # version shipped a query the API rejected outright with a parse error.
        alias_template = (
            "  ALIAS: products(first: 1, query: $KEY) { edges { node {\n"
            "    title\n"
            "    featuredImage { url }\n"
            "    images(first: 1) { edges { node { url } } }\n"
            "    variants(first: 60) { edges { node { sku image { url } selectedOptions { name value } } } }\n"
            "  } } }"
        )
        for index, term in enumerate(batch):
            key = f"q{index}"
            declarations.append(f"${key}: String!")
            variables[key] = term
            parts.append(alias_template.replace("ALIAS", f"a{index}").replace("$KEY", f"${key}"))
        query = "query(" + ", ".join(declarations) + ") {\n" + "\n".join(parts) + "\n}"
        try:
            body = _draft_graphql(store, query, variables)
        except Exception as exc:  # noqa: BLE001 - these are decoration
            log.debug("[CustomerMaster] product fact lookup failed for %s: %s", store, exc)
            body = None
        data = ((body or {}).get("data") or {})
        for index, term in enumerate(batch):
            edges = ((data.get(f"a{index}") or {}).get("edges") or [])
            if not edges:
                continue
            node = edges[0].get("node") or {}
            image = (node.get("featuredImage") or {}).get("url")
            if not image:
                image_edges = ((node.get("images") or {}).get("edges") or [])
                image = ((image_edges[0].get("node") or {}).get("url")) if image_edges else None
            variants = []
            for edge in (((node.get("variants") or {}).get("edges")) or []):
                variant = edge.get("node") or {}
                options = {
                    str(o.get("name") or "").strip().lower(): str(o.get("value") or "").strip()
                    for o in (variant.get("selectedOptions") or [])
                }
                variants.append(
                    {
                        "sku": variant.get("sku") or "",
                        "color": options.get("color") or options.get("colour") or "",
                        "size": options.get("size") or "",
                        "image_url": (variant.get("image") or {}).get("url"),
                    }
                )
            found[term] = {
                "title": node.get("title") or "",
                "image_url": image,
                "variants": variants,
            }
    return found


def _token_in_text(value: str, text: str) -> bool:
    """Is `value` present in `text` as whole words, not as a fragment?

    Matters both ways: size "XL" must not match inside "XLP", and colour
    "Rose Gold" must match across the space. Anchored on non-alphanumeric
    boundaries rather than `in`, which would do both wrongly.
    """
    token = str(value or "").strip()
    if not token:
        return False
    return re.search(rf"(?<![A-Za-z0-9]){re.escape(token)}(?![A-Za-z0-9])", text, re.I) is not None


def match_variant_from_text(text: str, variants: list[dict]) -> tuple[dict | None, bool]:
    """`(variant, exact)` for the variant a hand-typed draft line describes.

    "AE 8455298 3XL Taupe" names its colour and size in whatever order the
    person felt like, so position cannot be trusted — the variant whose OWN
    colour and size BOTH appear in the text is the match, and that one is
    `exact`.

    A colour-only match is returned with `exact=False` and the caller must take
    nothing variant-specific from it. That distinction is not pedantry: without
    it, "AE 8455298 3XL Taupe" matched the first Taupe variant and was stamped
    size 00 with that variant's SKU — replacing a size the line stated plainly
    with a different one. A blank cell is worth more than a confident wrong
    answer on a wholesale invoice.
    """
    haystack = str(text or "")
    if not haystack or not variants:
        return None, False
    colour_only: dict | None = None
    for variant in variants:
        colour, size = variant.get("color") or "", variant.get("size") or ""
        colour_hit = _token_in_text(colour, haystack) if colour else False
        size_hit = _token_in_text(size, haystack) if size else False
        if colour and size and colour_hit and size_hit:
            return variant, True
        if colour_hit and colour_only is None:
            colour_only = variant
    return colour_only, False


def size_from_text(text: str, style: str | None, colour: str | None) -> str:
    """The size a typed draft line states, once the parts we already know are removed.

    Used only when no variant matched exactly, so the size cannot be taken from
    Shopify. This reads it from the line the buyer actually wrote rather than
    inventing one: strip the style code, strip the colour, drop a leading brand
    initialism, and if exactly one short token is left, that is the size.
    Anything less clear-cut returns "" — an empty cell beats a guess.
    """
    cleaned = str(text or "")
    for part in (style, colour):
        token = str(part or "").strip()
        if token:
            cleaned = re.sub(rf"(?<![A-Za-z0-9]){re.escape(token)}(?![A-Za-z0-9])", " ", cleaned, flags=re.I)
    tokens = [t for t in re.split(r"[^A-Za-z0-9]+", cleaned) if t]
    # A two-or-three letter all-caps lead-in is the brand ("AE", "SL"), not a size.
    if tokens and len(tokens) > 1 and tokens[0].isalpha() and tokens[0].isupper() and len(tokens[0]) <= 3:
        tokens = tokens[1:]
    if len(tokens) == 1 and len(tokens[0]) <= 4:
        return tokens[0]
    return ""


# ── The order that PAID the draft ──────────────────────────────────
# The draft says what was bought; the order says how it was paid for, when,
# with which card, how many attempts failed first, and what came back as a
# refund. Both halves are needed before a wholesale row can be understood.
#
# Every field below was confirmed by introspecting the live 2024-04 schema
# rather than assumed: `CardPaymentDetails` has NO `last4` (the real fields are
# `company`, `number` — already masked by Shopify — `wallet` and
# `paymentMethodName`), and `transactions`, `refunds` and `fulfillments` are
# plain lists taking `first`, not connections.
ORDER_DETAIL_QUERY = """
query($q: String!) {
  orders(first: 5, query: $q) {
    edges {
      node {
        id
        name
        createdAt
        processedAt
        displayFinancialStatus
        displayFulfillmentStatus
        note
        tags
        currentTotalPriceSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
        subtotalPriceSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
        totalShippingPriceSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
        totalTaxSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
        totalDiscountsSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
        totalRefundedSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
        transactions(first: 25) {
          id
          kind
          status
          gateway
          formattedGateway
          processedAt
          errorCode
          test
          accountNumber
          amountSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
          paymentDetails { ... on CardPaymentDetails { company number wallet paymentMethodName } }
        }
        refunds(first: 25) {
          id
          createdAt
          note
          totalRefundedSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
          refundLineItems(first: 100) {
            edges {
              node {
                quantity
                restockType
                subtotalSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
                lineItem { title sku variantTitle image { url } }
              }
            }
          }
        }
        fulfillments(first: 10) {
          id
          status
          createdAt
          deliveredAt
          trackingInfo { company number url }
        }
      }
    }
  }
}
"""


def _money_view(money_set: dict | None) -> dict:
    """A MoneyBag flattened for the UI: dollars, what was charged, and the code."""
    pair = _money_pair(money_set)
    return {
        "usd": pair["usd"],
        "amount": pair["paid_amount"],
        "currency": pair["paid_currency"],
        "needs_fx": pair["needs_fx"],
    }


def fetch_order_payment_detail(store: str, order_name: str) -> dict[str, Any] | None:
    """Payments, refunds and fulfilments for one order, or None.

    `orders(query: "name:#3602")` DOES support the name filter (unlike
    draftOrders, which silently ignores it), but it is still a search, so the
    name is confirmed before the node is used.
    """
    name = str(order_name or "").strip()
    if not name:
        return None
    lookup = name if name.startswith("#") else f"#{name}"

    body = _draft_graphql(store, ORDER_DETAIL_QUERY, {"q": f"name:{lookup}"})
    edges = ((((body or {}).get("data") or {}).get("orders") or {}).get("edges") or [])
    node = None
    for edge in edges:
        candidate = edge.get("node") or {}
        if str(candidate.get("name") or "").lstrip("#") == lookup.lstrip("#"):
            node = candidate
            break
    if node is None:
        return None

    payments: list[dict[str, Any]] = []
    for tx in (node.get("transactions") or []):
        details = tx.get("paymentDetails") or {}
        money = _money_pair(tx.get("amountSet"))
        payments.append(
            {
                "id": _gid_num(tx.get("id")),
                "kind": str(tx.get("kind") or ""),
                "status": str(tx.get("status") or ""),
                "gateway": str(tx.get("formattedGateway") or tx.get("gateway") or ""),
                "processed_at": str(tx.get("processedAt") or ""),
                "error_code": tx.get("errorCode") or None,
                "test": bool(tx.get("test")),
                "usd": money["usd"],
                "amount": money["paid_amount"],
                "currency": money["paid_currency"],
                # Shopify masks the card itself, so what is stored here is what
                # Shopify already shows in its own admin — no PAN ever lands in
                # our database.
                "card_company": details.get("company") or None,
                "card_number": details.get("number") or tx.get("accountNumber") or None,
                "wallet": details.get("wallet") or None,
                "method": details.get("paymentMethodName") or None,
            }
        )
    payments.sort(key=lambda p: p["processed_at"])

    refunds: list[dict[str, Any]] = []
    for refund in (node.get("refunds") or []):
        money = _money_pair(refund.get("totalRefundedSet"))
        lines: list[dict[str, Any]] = []
        for edge in (((refund.get("refundLineItems") or {}).get("edges")) or []):
            rli = edge.get("node") or {}
            line_item = rli.get("lineItem") or {}
            line_money = _money_pair(rli.get("subtotalSet"))
            lines.append(
                {
                    "title": line_item.get("title") or "Unknown Product",
                    "sku": line_item.get("sku") or "",
                    "variant_title": line_item.get("variantTitle") or "",
                    "image_url": (line_item.get("image") or {}).get("url"),
                    "quantity": int(rli.get("quantity") or 0),
                    "restock_type": str(rli.get("restockType") or ""),
                    "usd": line_money["usd"],
                    "amount": line_money["paid_amount"],
                    "currency": line_money["paid_currency"],
                }
            )
        refunds.append(
            {
                "id": _gid_num(refund.get("id")),
                "created_at": str(refund.get("createdAt") or ""),
                "note": refund.get("note") or None,
                "usd": money["usd"],
                "amount": money["paid_amount"],
                "currency": money["paid_currency"],
                "item_count": sum(line["quantity"] for line in lines),
                "lines": lines,
            }
        )
    refunds.sort(key=lambda r: r["created_at"], reverse=True)

    fulfillments = [
        {
            "id": _gid_num(f.get("id")),
            "status": str(f.get("status") or ""),
            "created_at": str(f.get("createdAt") or ""),
            "delivered_at": str(f.get("deliveredAt") or "") or None,
            "tracking": [
                {
                    "company": t.get("company") or None,
                    "number": t.get("number") or None,
                    "url": t.get("url") or None,
                }
                for t in (f.get("trackingInfo") or [])
            ],
        }
        for f in (node.get("fulfillments") or [])
    ]

    return {
        "order_name": str(node.get("name") or lookup),
        "order_id": _gid_num(node.get("id")),
        "created_at": str(node.get("createdAt") or ""),
        "processed_at": str(node.get("processedAt") or ""),
        "financial_status": str(node.get("displayFinancialStatus") or ""),
        "fulfillment_status": str(node.get("displayFulfillmentStatus") or ""),
        "note": node.get("note") or None,
        "tags": list(node.get("tags") or []),
        "total": _money_view(node.get("currentTotalPriceSet")),
        "subtotal": _money_view(node.get("subtotalPriceSet")),
        "shipping": _money_view(node.get("totalShippingPriceSet")),
        "tax": _money_view(node.get("totalTaxSet")),
        "discounts": _money_view(node.get("totalDiscountsSet")),
        "refunded": _money_view(node.get("totalRefundedSet")),
        "payments": payments,
        "refunds": refunds,
        "fulfillments": fulfillments,
        # Counted here rather than in the browser so every consumer agrees.
        "attempts_failed": sum(1 for p in payments if p["status"].upper() == "FAILURE"),
        "attempts_total": len(payments),
    }


# Style numbers, colour/size and image fallbacks are resolved by the routes
# layer, which owns those lookups. Registering the enricher here instead of
# importing it keeps the dependency one-way (routes -> service) and, more
# importantly, means a BACKGROUND refresh enriches its lines exactly like a
# foreground one — so a cached payload is never half-finished.
_DRAFT_LINE_ENRICHER: Any = None


def register_draft_line_enricher(fn: Any) -> None:
    global _DRAFT_LINE_ENRICHER
    _DRAFT_LINE_ENRICHER = fn


def build_draft_payload(store: str, ref: str, order_name: str = "") -> dict[str, Any] | None:
    """The whole story of one drafted order: its garments AND how it was paid.

    Returns None only when the DRAFT itself cannot be read — a missing or
    unreadable order still leaves the piece list worth showing, so the order
    half degrades to None rather than taking the popup down with it.
    """
    draft = fetch_draft_order_detail(store, ref)
    if not draft:
        return None
    if _DRAFT_LINE_ENRICHER:
        try:
            _DRAFT_LINE_ENRICHER(store, draft.get("products") or [])
        except Exception as exc:  # noqa: BLE001 - a style or photo is decoration
            log.warning("[CustomerMaster] draft line enrichment failed for %s/%s: %s", store, ref, exc)
    order = None
    if order_name:
        try:
            order = fetch_order_payment_detail(store, order_name)
        except Exception as exc:  # noqa: BLE001 - payments are context, not the payload
            log.warning("[CustomerMaster] order detail failed for %s/%s: %s", store, order_name, exc)
    return {
        "found": True,
        "store": str(store or "").upper(),
        "draft_ref": draft.get("draft_ref") or str(ref or "").upper(),
        "order_name": order_name or "",
        "draft": draft,
        "order": order,
        "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }


# ── app.db persistence ─────────────────────────────────────────────
# Shopify is two network round-trips away; app.db is on local disk. A popup
# that has to open instantly reads from disk and refreshes in the background,
# so the SECOND time anyone opens a draft — for that customer or any other —
# it paints with no request at all.
DRAFT_PAYLOAD_TTL_SECONDS = 12 * 60 * 60
# One refresh per key at a time. Without this, five people opening the same
# stale draft would launch five identical Shopify fetches.
_DRAFT_REFRESH_LOCK = threading.Lock()
_DRAFT_REFRESHING: set[tuple[str, str, str]] = set()


def _draft_cache_key(store: str, ref: str, order_name: str) -> tuple[str, str, str]:
    return (str(store or "").upper(), str(ref or "").upper(), str(order_name or ""))


def read_draft_payload(store: str, ref: str, order_name: str = "") -> tuple[dict | None, float | None]:
    """`(payload, age_in_seconds)` from app.db, or `(None, None)` on a miss."""
    from database import get_db

    key = _draft_cache_key(store, ref, order_name)
    try:
        with get_db() as conn:
            row = conn.execute(
                "SELECT payload, fetched_at FROM customer_draft_cache "
                "WHERE store = ? AND draft_ref = ? AND order_name = ?",
                key,
            ).fetchone()
    except Exception as exc:  # noqa: BLE001 - a cold cache is not an error
        log.debug("[CustomerMaster] draft cache read failed: %s", exc)
        return None, None
    if not row:
        return None, None
    try:
        payload = json.loads(row["payload"])
    except Exception:
        return None, None
    age = None
    try:
        stamp = datetime.strptime(str(row["fetched_at"]), "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc)
        age = (datetime.now(timezone.utc) - stamp).total_seconds()
    except Exception:
        age = None
    return payload, age


def write_draft_payload(store: str, ref: str, order_name: str, payload: dict) -> None:
    """Persist one draft payload. Never raises — a cache write is best-effort."""
    from database import get_db

    key = _draft_cache_key(store, ref, order_name)
    try:
        with get_db() as conn:
            conn.execute(
                "INSERT INTO customer_draft_cache (store, draft_ref, order_name, payload, fetched_at) "
                "VALUES (?, ?, ?, ?, datetime('now')) "
                "ON CONFLICT(store, draft_ref, order_name) DO UPDATE SET "
                "payload = excluded.payload, fetched_at = excluded.fetched_at",
                (*key, json.dumps(payload, ensure_ascii=False)),
            )
    except Exception as exc:  # noqa: BLE001
        log.warning("[CustomerMaster] draft cache write failed for %s: %s", key, exc)


def refresh_draft_payload_async(store: str, ref: str, order_name: str = "") -> None:
    """Re-fetch one draft in the background, at most once per key at a time."""
    key = _draft_cache_key(store, ref, order_name)
    with _DRAFT_REFRESH_LOCK:
        if key in _DRAFT_REFRESHING:
            return
        _DRAFT_REFRESHING.add(key)

    def _run() -> None:
        try:
            payload = build_draft_payload(store, ref, order_name)
            if payload:
                write_draft_payload(store, ref, order_name, payload)
        except Exception as exc:  # noqa: BLE001 - a background refresh must stay silent
            log.debug("[CustomerMaster] background draft refresh failed for %s: %s", key, exc)
        finally:
            with _DRAFT_REFRESH_LOCK:
                _DRAFT_REFRESHING.discard(key)

    threading.Thread(target=_run, name=f"draft-refresh-{key[1]}", daemon=True).start()


def get_draft_payload(store: str, ref: str, order_name: str = "", allow_fetch: bool = True) -> dict | None:
    """One drafted order, from disk when possible and from Shopify when not.

    STALE-WHILE-REVALIDATE: a cached payload is returned immediately whatever
    its age, and a refresh is kicked off in the background when it is older
    than the TTL. The reader never waits for Shopify twice for the same draft.
    """
    payload, age = read_draft_payload(store, ref, order_name)
    if payload is not None:
        if age is None or age > DRAFT_PAYLOAD_TTL_SECONDS:
            refresh_draft_payload_async(store, ref, order_name)
        payload["cached"] = True
        payload["age_seconds"] = int(age) if age is not None else None
        return payload
    if not allow_fetch:
        return None
    fresh = build_draft_payload(store, ref, order_name)
    if fresh:
        write_draft_payload(store, ref, order_name, fresh)
        fresh["cached"] = False
        fresh["age_seconds"] = 0
    return fresh


def order_draft_ref(order: dict) -> str | None:
    """The draft reference an order PAID, or None if it is an ordinary order.

    THE SINGLE DEFINITION OF "THIS ORDER IS A DRAFT PAYMENT", shared by the
    sync, the index builder and the API — so the sheet, the filter and the
    popup can never disagree about what a draft is.

    Two conditions, and BOTH are needed:
      1. No line carries a product — a draft is paid as one custom line.
      2. Some line title carries a `D####` reference.

    Condition 1 alone is what the UI used to test, and it is badly wrong:
    measured across the base, 1,761 orders have no sku or product_id on any
    line but only 27 of them are draft payments. Whole customers store real
    dresses with empty SKUs (an older sync shape), so testing for a missing SKU
    labels their entire order history as drafts. The REFERENCE is the fact that
    makes an order a draft payment; the missing product is only a symptom.

    Real titles this must recognise, all taken from live data: "Draft Order
    D735", "Deposit - D1780", "D1828 - Deposit", "Remaining Balance D3042",
    "payment for order #D700", "D1784 - Payment 2 of 2".
    """
    products = order.get("products") or []
    if not products:
        return None
    if any(p.get("product_id") or str(p.get("sku") or "").strip() for p in products):
        return None
    for product in products:
        ref = _draft_ref_from_title(product.get("title"))
        if ref:
            return ref
    return None


# ── Currency backfill ──────────────────────────────────────────
# Orders stored by the two older fetch paths kept ONLY the buyer's currency
# (order `currency` = HUF/CHF/…, line `price` in that currency, no USD side).
# Shopify already recorded the exact dollar value of every one of them —
# `shopMoney` on the order, its lines and its transactions — so nothing is
# converted at today's rate: the backfill reads what Shopify itself settled and
# stores it in the SAME shape the main sync writes (`revenue` USD +
# `paid_amount`/`paid_currency` + per-line `price` USD / `paid_price`).
CURRENCY_BACKFILL_BATCH = 10

_BACKFILL_ORDER_FIELDS = """
  name
  transactions(first: 10) {
    kind status
    amountSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
  }
  currentTotalPriceSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
  lineItems(first: 100) {
    edges { node {
      title sku quantity
      discountedUnitPriceAfterAllDiscountsSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
      originalUnitPriceSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
    } }
  }
"""


def _is_unconverted(order: dict) -> bool:
    return isinstance(order, dict) and (
        bool(order.get("needs_fx")) or str(order.get("currency") or "USD").upper() != "USD"
    )


def _fetch_orders_by_name(store: str, names: list[str]) -> dict[str, dict]:
    """Up to CURRENCY_BACKFILL_BATCH orders in ONE GraphQL request, by name.

    Each name is its own aliased `orders(query: "name:…")` so a batch costs one
    round trip. The match is confirmed on the exact name, never the first hit.
    """
    parts = []
    for i, name in enumerate(names):
        q = json.dumps(f"name:{name}")
        parts.append(f"o{i}: orders(first: 3, query: {q}) {{ edges {{ node {{ {_BACKFILL_ORDER_FIELDS} }} }} }}")
    body = _draft_graphql(store, "query {\n" + "\n".join(parts) + "\n}", {})
    data = (body or {}).get("data") or {}
    found: dict[str, dict] = {}
    for i, name in enumerate(names):
        for edge in ((data.get(f"o{i}") or {}).get("edges") or []):
            node = edge.get("node") or {}
            if str(node.get("name") or "") == name:
                found[name] = node
                break
    return found


def _converted_order(stored: dict, node: dict) -> dict | None:
    """`stored` rewritten with Shopify's own USD figures, or None if Shopify
    has no USD side for this order either (it then stays flagged)."""
    money = _order_money(node)
    if money["usd"] is None:
        return None
    rate = money.get("fx_rate")
    lines = [((e or {}).get("node") or {}) for e in ((node.get("lineItems") or {}).get("edges") or [])]
    used: set[int] = set()

    def match(product: dict) -> dict | None:
        # Same line by SKU, else by title, else by position — each Shopify line
        # is claimed once so two identical titles cannot share one price.
        sku = str(product.get("sku") or "").strip().lower()
        title = str(product.get("title") or "").strip().lower()
        for key, value in (("sku", sku), ("title", title)):
            if not value:
                continue
            for i, li in enumerate(lines):
                if i not in used and str(li.get(key) or "").strip().lower() == value:
                    used.add(i)
                    return li
        return None

    products = []
    for idx, product in enumerate(stored.get("products") or []):
        if not isinstance(product, dict):
            products.append(product)
            continue
        li = match(product)
        if li is None and idx < len(lines) and idx not in used:
            used.add(idx)
            li = lines[idx]
        new = dict(product)
        old_foreign = float(product.get("price") or 0.0)
        if li is not None:
            charged = _money_pair(li.get("discountedUnitPriceAfterAllDiscountsSet"))
            original = _money_pair(li.get("originalUnitPriceSet"))
            usd = charged["usd"]
            if usd is None and rate:
                usd = round(charged["paid_amount"] / rate, 2)
            orig_usd = original["usd"]
            if orig_usd is None and rate and original["paid_amount"]:
                orig_usd = round(original["paid_amount"] / rate, 2)
            new["price"] = round(usd, 2) if usd is not None else 0.0
            new["paid_price"] = charged["paid_amount"] or old_foreign
            if orig_usd and usd is not None and orig_usd > usd + 0.004:
                new["original_price"] = round(orig_usd, 2)
        else:
            # No Shopify line to read (edited order) — the order's own rate is
            # exact for it, since one order settles at one rate.
            new["price"] = round(old_foreign / rate, 2) if rate else 0.0
            new["paid_price"] = old_foreign
        new["paid_currency"] = money["paid_currency"]
        new.pop("needs_fx", None)
        products.append(new)

    out = dict(stored)
    out.update({
        "revenue": round(float(money["usd"]), 2),
        "currency": "USD",
        "paid_amount": money["paid_amount"],
        "paid_currency": money["paid_currency"],
        "needs_fx": False,
        "fx_rate": rate,
        "products": products,
    })
    return out


def backfill_order_currencies(dry_run: bool = True, limit: int | None = None) -> dict[str, Any]:
    """Give every stored non-USD order its USD figures straight from Shopify.

    Touches only customers holding such orders. Per customer it rewrites the
    orders, then REBUILDS `shopify_revenue_generated`, `shopify_revenue_daily`
    and the top order from them — exactly as the main sync derives those fields
    (they were already USD-only, so shifting them by a difference was wrong). Customer
    spend (`total_spend_365d`) is untouched: it already comes from Shopify's
    `amountSpent`, in USD. `dry_run` reads Shopify and reports without writing.
    """
    with get_db() as conn:
        rows = conn.execute(
            "SELECT id, store, customer_name, shopify_top_orders, shopify_revenue_generated, "
            "shopify_revenue_daily, shopify_top_order_name, shopify_top_order_value "
            "FROM customer_master WHERE shopify_top_orders IS NOT NULL AND shopify_top_orders != ''"
        ).fetchall()

    todo: list[tuple[dict, list]] = []
    for row in rows:
        orders = _parse_top_orders(row["shopify_top_orders"])
        if any(_is_unconverted(o) for o in orders):
            todo.append((dict(row), orders))
    if limit:
        todo = todo[:limit]

    report: dict[str, Any] = {
        "dry_run": dry_run, "customers": len(todo), "orders_seen": 0, "converted": 0,
        "not_found": [], "no_usd": [], "samples": [],
    }
    for row, orders in todo:
        store = str(row["store"] or "")
        pending = [o for o in orders if _is_unconverted(o)]
        report["orders_seen"] += len(pending)
        nodes: dict[str, dict] = {}
        names = [str(o.get("order_name") or "") for o in pending if o.get("order_name")]
        for i in range(0, len(names), CURRENCY_BACKFILL_BATCH):
            try:
                nodes.update(_fetch_orders_by_name(store, names[i:i + CURRENCY_BACKFILL_BATCH]))
            except Exception as exc:  # noqa: BLE001 - one store failing must not stop the rest
                log.warning("[CurrencyBackfill] %s fetch failed: %s", store, exc)

        converted_here = 0
        new_orders = []
        for o in orders:
            if not _is_unconverted(o):
                new_orders.append(o)
                continue
            name = str(o.get("order_name") or "")
            node = nodes.get(name)
            if node is None:
                report["not_found"].append(f"{store} {name} ({row['customer_name']})")
                new_orders.append(o)
                continue
            converted = _converted_order(o, node)
            if converted is None:
                report["no_usd"].append(f"{store} {name} ({row['customer_name']})")
                new_orders.append(o)
                continue
            report["converted"] += 1
            converted_here += 1
            if len(report["samples"]) < 12:
                report["samples"].append({
                    "customer": row["customer_name"], "store": store, "order": name,
                    "was": f"{o.get('currency')} {float(o.get('revenue') or 0):,.2f}",
                    "now": f"USD {converted['revenue']:,.2f} (paid {converted['paid_currency']} {converted['paid_amount']:,.2f})",
                })
            new_orders.append(converted)

        if dry_run or not converted_here:
            continue

        _write_order_aggregates(row["id"], new_orders)
    return report


def _order_aggregates(orders: list[dict]) -> tuple[float, list[dict], str | None, float | None]:
    """Revenue, daily series and top order from stored orders — the same
    derivation the sync uses: USD totals only, a still-unconverted order
    contributes 0 so it cannot inflate a dollar figure."""
    revenue = 0.0
    daily: dict[str, dict[str, Any]] = {}
    top_name, top_value = None, 0.0
    for o in orders:
        if not isinstance(o, dict):
            continue
        total = 0.0 if _is_unconverted(o) else float(o.get("revenue") or 0.0)
        revenue += total
        if total > top_value:
            top_name, top_value = o.get("order_name"), total
        day = str(o.get("created_at") or "")[:10]
        if day:
            bucket = daily.setdefault(day, {"date": day, "revenue": 0.0, "orders": 0})
            bucket["revenue"] += total
            bucket["orders"] += 1
    series = [{"date": d, "revenue": round(v["revenue"], 2), "orders": v["orders"]} for d, v in sorted(daily.items())]
    return round(revenue, 2), series, top_name, (round(top_value, 2) if top_name else None)


def _write_order_aggregates(customer_id: int, orders: list[dict]) -> None:
    orders = sorted(orders, key=lambda x: float(x.get("revenue") or 0.0), reverse=True)
    revenue, series, top_name, top_value = _order_aggregates(orders)
    with background_sync_context(), get_db() as conn:
        conn.execute(
            "UPDATE customer_master SET shopify_top_orders = ?, shopify_revenue_generated = ?, "
            "shopify_revenue_daily = ?, shopify_top_order_name = ?, shopify_top_order_value = ? WHERE id = ? AND source_customer_id IS NULL",
            (json.dumps(orders), revenue, json.dumps(series), top_name, top_value, customer_id),
        )
        conn.commit()
