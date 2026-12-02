"""Wholesale OOS — the out-of-stock queue for wholesale orders.

A wholesale order arrives, some of what was ordered is not in stock, and
somebody has to decide what happens to it: ship what there is, ship a
replacement, or cancel. This route serves that queue and the actions taken
against it.

Three halves, deliberately kept apart:

* **The queue** (`GET /api/wholesale-oos`) is read-only and cached, and reads the
  published CSV the way `missed_calls.py` and `chargeback_risk.py` do —
  stale-while-revalidate, a boot warm-up, the last good copy served when Google
  is unreachable.
* **Inventory** (`/inventory`) is live Shopify, never cached. A stock figure read
  from a cache is how a replacement gets promised twice.
* **The write paths** (`/decision`, `/shopify/...`) are guarded. Writing back to
  the sheet is what the people working this queue do all day; writing to a live
  Shopify order moves goods, so it carries the same two-step confirmation the
  chargeback refund does.

Sheet layout — and this is the part that makes a bespoke route necessary. The
tab carries a **two-row merged header**:

    row 1   Date Sent | Store | Order # | OOS ...            | Replacement Options | What CX Want | Approved Replacements | CS Updates ...
    row 2                                 SKU|Qty Ordered|Qty Available | Color|Size |              | SKU|Qty               | Last Update|Person|Comments
    row 3                                                                                                                    (Recount|Final)
    row 4   first data row

The generic template-sheet reader takes row 1 as the header and everything under
it as data, which is why the tab reads as a dump today. The groups are also
merged cells: only the first column of a group carries its label.

**Orders are blocks, not rows.** A block starts on a row with an `Order #` and
continues through the rows beneath it that carry only another out-of-stock SKU.
140 data rows are 92 orders, up to six items each. That grouping is the whole
point of the redesign — one row per order, its items inside it.

**Channels name their backing store.** "Faire IA", "FashionGo WDO" and the rest
are sales channels sitting on top of a Shopify store, so inventory for a
marketplace order resolves through the store behind it — see `_STORE_OF_CHANNEL`.
"""

from __future__ import annotations

import csv
import io
import re
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Any

import requests
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from auth import require_section
from config import settings
from database import get_db, get_user_db
from services import shopify_service
from services.wlist_integrations import require_wholesale_oos, sheet_tab_enabled

router = APIRouter(prefix="/api/wholesale-oos", tags=["wholesale-oos"], dependencies=[Depends(require_wholesale_oos)])


def _spreadsheet_id(url: str) -> str:
    match = re.search(r"/spreadsheets/d/([a-zA-Z0-9-_]+)", url or "")
    return match.group(1) if match else ""


def _gid(url: str) -> str:
    match = re.search(r"[?&#]gid=([0-9]+)", url or "")
    return match.group(1) if match else "0"


SHEET_URL = getattr(settings, "WHOLESALE_OOS_SHEET_URL", "")
SPREADSHEET_ID = _spreadsheet_id(SHEET_URL)
SHEET_GID = _gid(SHEET_URL)
EXPORT_URL = (
    f"https://docs.google.com/spreadsheets/d/{SPREADSHEET_ID}/export"
    f"?format=csv&gid={SHEET_GID}"
)

_CACHE_TTL_SECONDS = int(getattr(settings, "WHOLESALE_OOS_CACHE_TTL", 300))
_REFRESH_INTERVAL_SECONDS = int(
    float(getattr(settings, "WHOLESALE_OOS_REFRESH_HOURS", 6)) * 3600
)

_cache: dict[str, Any] = {"at": 0.0, "payload": None}

# Live stock, held for seconds rather than minutes — long enough that switching
# tabs or SKUs inside one drawer session is instant, short enough that it is
# still "what is on the shelf now". See `get_inventory` for why this is safe.
_STOCK_TTL_SECONDS = int(getattr(settings, "WHOLESALE_OOS_STOCK_TTL", 45))
_STOCK_DEGRADED_TTL = 10
_stock_cache: dict[tuple[str, tuple[str, ...]], dict[str, Any]] = {}
_stock_lock = threading.Lock()
_refresh_lock = threading.Lock()
_refreshing = False


# ── the sheet's shape ─────────────────────────────────────────
# Resolved by header text rather than hard-coded positions, so a column inserted
# into the sheet moves the reader with it instead of silently shifting every
# field one to the left. The names are matched against the merged group label
# and the field label together, because "SKU" alone appears twice — once under
# OOS and once under Approved Replacements.

_FIELDS: dict[str, tuple[str, str]] = {
    # key            (group contains, field contains)     "" matches anything
    "date":           ("date sent", ""),
    "store":          ("store", ""),
    "order_number":   ("order", ""),
    "sku":            ("oos", "sku"),
    "qty_ordered":    ("oos", "qty ordered"),
    "qty_available":  ("oos", "qty available"),
    "color":          ("replacement options", "color"),
    "size":           ("replacement options", "size"),
    "decision":       ("what cx want", ""),
    "approved_sku":   ("approved replacements", "sku"),
    "approved_qty":   ("approved replacements", "qty"),
    "last_update":    ("cs updates", "last update"),
    "person":         ("cs updates", "person"),
    "comments":       ("cs updates", "comments"),
    "recount":        ("cs updates", "recount"),
    "final":          ("cs updates", "final"),
    "viktor_status":  ("", "viktor outreach"),
    "ticket_id":      ("", "freshdesk ticket"),
    "responded_at":   ("", "response received"),
    "customer_request": ("", "customer request"),
    "minerva":        ("", "minerva"),
}


def _clean(value: str) -> str:
    return (value or "").replace(" ", " ").strip()


def _norm(value: str) -> str:
    return re.sub(r"\s+", " ", _clean(value)).lower()


def _resolve_columns(rows: list[list[str]]) -> dict[str, int]:
    """Map each field name onto its column index.

    Group labels only appear on the first column of a merged group, so the group
    is carried forward across the blanks that follow it. The third header row
    holds the two sub-labels ("Recount", "Final") that sit under CS Updates.
    """
    groups = rows[0] if rows else []
    fields = rows[1] if len(rows) > 1 else []
    subs = rows[2] if len(rows) > 2 else []
    width = max(len(groups), len(fields), len(subs))

    carried: list[str] = []
    current = ""
    for index in range(width):
        label = _norm(groups[index]) if index < len(groups) else ""
        if label:
            current = label
        carried.append(current)

    def label_at(index: int) -> str:
        field = _norm(fields[index]) if index < len(fields) else ""
        sub = _norm(subs[index]) if index < len(subs) else ""
        return field or sub

    resolved: dict[str, int] = {}
    for key, (group_hint, field_hint) in _FIELDS.items():
        for index in range(width):
            if key in resolved:
                break
            group = carried[index]
            field = label_at(index)
            if group_hint and group_hint not in group:
                continue
            if field_hint and field_hint not in field:
                continue
            if not field_hint and field and group_hint != group:
                # A group's own column: it carries the group label and no field
                # of its own ("Date Sent", "Store", "Order #").
                continue
            resolved[key] = index
    return resolved


# ── the vocabulary the sheet already uses ─────────────────────
# Translated once, here, so the UI never has to know that "TRUE" in a column
# called Recount means the count was checked against the warehouse.

_STORE_OF_CHANNEL = {
    "wdo": "wdo",
    "kos": "kos",
    "ia": "im",
    "im": "im",
    "tdo": "tdo",
    "fashiongo wdo": "wdo",
    "faire ia": "im",
    "faire kos": "kos",
    "faire wdo": "wdo",
    "faire tdo": "tdo",
}

_DECISIONS = {
    "ship replacements": ("Ship replacements", "replace"),
    "ship as is": ("Ship as is", "as_is"),
    "cancel order": ("Cancel order", "cancel"),
    "refund": ("Refund", "refund"),
}

# What a case is waiting on, in the order it is decided. The first match wins,
# so a shipped order reads as done even if it also has an open ticket.
_STATUS_DONE = {"shipped", "canceled", "cancelled", "refunded", "completed"}


def _channel_store(raw: str) -> str:
    key = _norm(raw)
    if key in _STORE_OF_CHANNEL:
        return _STORE_OF_CHANNEL[key]
    # "Faire IA" style names: the trailing word is the store.
    tail = key.split()[-1] if key.split() else ""
    return _STORE_OF_CHANNEL.get(tail, "")


def _decision(raw: str) -> tuple[str, str]:
    key = _norm(raw)
    for needle, value in _DECISIONS.items():
        if needle in key:
            return value
    text = _clean(raw)
    return (text, "other") if text else ("", "")


def _int(raw: str) -> int:
    digits = re.sub(r"[^0-9-]", "", _clean(raw))
    try:
        return int(digits)
    except ValueError:
        return 0


def _date(raw: str) -> str:
    """`8/3/2026` -> `2026-08-03`, so the UI can sort and filter on it."""
    text = _clean(raw)
    if not text:
        return ""
    for fmt in ("%m/%d/%Y", "%m/%d/%y", "%Y-%m-%d", "%m/%d/%Y %H:%M:%S"):
        try:
            return datetime.strptime(text.split(" ")[0], fmt).date().isoformat()
        except ValueError:
            continue
    return text


def _split_options(raw: str) -> list[str]:
    """The sheet writes options as `4, 6, 8` or `3XL & 4XL` or across lines."""
    text = _clean(raw)
    if not text or _norm(text) == "n/a":
        return []
    parts = re.split(r"[,\n&]+", text)
    return [p.strip() for p in parts if p.strip()]


def _status(final: str, decision_key: str, viktor: str, ticket: str) -> tuple[str, str]:
    """(label, key). What this order is actually waiting on."""
    if _norm(final) in _STATUS_DONE:
        return _clean(final).capitalize(), "done"
    if _norm(final):
        return _clean(final), "other"
    if decision_key == "cancel":
        return "To cancel", "cancel"
    if decision_key in {"replace", "as_is", "refund"}:
        return "Decided, not shipped", "decided"
    if _clean(viktor) or _clean(ticket):
        return "Waiting on customer", "waiting"
    return "Needs a decision", "open"


# ── reading the sheet ─────────────────────────────────────────

def _read_sheet() -> dict[str, Any]:
    require_wholesale_oos()
    request = urllib.request.Request(
        EXPORT_URL, headers={"User-Agent": "tdo-dashboard/1.0"}
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        text = response.read().decode("utf-8", errors="replace")
    return _parse(text)


def _parse(csv_text: str) -> dict[str, Any]:
    rows = [list(r) for r in csv.reader(io.StringIO(csv_text))]
    if len(rows) < 4:
        return _summarise([])

    columns = _resolve_columns(rows)
    orders: list[dict[str, Any]] = []

    for index, row in enumerate(rows[3:], start=4):     # sheet row numbers
        def cell(key: str) -> str:
            position = columns.get(key)
            return _clean(row[position]) if position is not None and position < len(row) else ""

        if not any(_clean(value) for value in row):
            continue

        item = {
            "sku": cell("sku"),
            "qty_ordered": _int(cell("qty_ordered")),
            "qty_available": _int(cell("qty_available")),
            "colors": _split_options(cell("color")),
            "sizes": _split_options(cell("size")),
            "approved_sku": cell("approved_sku"),
            "approved_qty": cell("approved_qty"),
            "sheet_row": index,
        }

        number = cell("order_number")

        # A block of rows belongs to ONE order. The sheet expresses that two
        # different ways and both have to be read: usually Date/Store/Order #
        # are merged down the block so only the first row carries them, but in
        # places the number is simply REPEATED on every row of the block. Taking
        # "this row has a number" as "this is a new order" split order 3726 into
        # ten orders and 4506 into nine, which is what put the same person on ten
        # rows at the top of the queue. A new order starts only when the number
        # actually changes.
        same_as_open = (
            bool(number)
            and bool(orders)
            and number == orders[-1]["order_number"]
            and cell("store") in ("", orders[-1]["channel"])
        )

        if number and not same_as_open:
            decision_label, decision_key = _decision(cell("decision"))
            status_label, status_key = _status(
                cell("final"), decision_key, cell("viktor_status"), cell("ticket_id")
            )
            channel = cell("store")
            orders.append({
                "id": f"row-{index}",
                "sheet_row": index,
                "order_number": number,
                "channel": channel,
                "store": _channel_store(channel),
                "date": _date(cell("date")),
                "decision": decision_label,
                "decision_key": decision_key,
                "status": status_label,
                "status_key": status_key,
                "recounted": _norm(cell("recount")) == "true",
                "final": cell("final"),
                "person": cell("person"),
                "last_update": _date(cell("last_update")),
                "comments": cell("comments"),
                "viktor_status": cell("viktor_status"),
                "ticket_id": cell("ticket_id"),
                "responded_at": cell("responded_at"),
                "customer_request": cell("customer_request"),
                "minerva": cell("minerva"),
                "items": [item] if item["sku"] else [],
            })
        elif orders:
            # A continuation row: another out-of-stock line on the order above.
            if item["sku"]:
                orders[-1]["items"].append(item)
            # A repeated block can carry a CS update the first row did not have
            # (somebody fills the comment in against the line it belongs to).
            # Fill blanks only — never overwrite what the first row already said.
            for field in (
                "person", "comments", "last_update", "viktor_status",
                "ticket_id", "responded_at", "customer_request", "minerva",
            ):
                if not orders[-1][field]:
                    value = cell(field)
                    if value:
                        orders[-1][field] = _date(value) if field == "last_update" else value
            if not orders[-1]["recounted"] and _norm(cell("recount")) == "true":
                orders[-1]["recounted"] = True

    return _summarise(orders)


def _summarise(orders: list[dict[str, Any]]) -> dict[str, Any]:
    for order in orders:
        order["items_count"] = len(order["items"])
        order["units_short"] = sum(
            max(0, i["qty_ordered"] - i["qty_available"]) for i in order["items"]
        )
        order["replacements_approved"] = sum(
            1 for i in order["items"] if i["approved_sku"]
        )
        order["open"] = order["status_key"] not in {"done"}

    channels = sorted({o["channel"] for o in orders if o["channel"]})
    dates = sorted({o["date"] for o in orders if o["date"]}, reverse=True)

    return {
        "orders": orders,
        "totals": {
            "orders": len(orders),
            "open": sum(1 for o in orders if o["open"]),
            "needs_decision": sum(1 for o in orders if o["status_key"] == "open"),
            "waiting": sum(1 for o in orders if o["status_key"] == "waiting"),
            "decided": sum(1 for o in orders if o["status_key"] in {"decided", "cancel"}),
            "done": sum(1 for o in orders if o["status_key"] == "done"),
            "items": sum(o["items_count"] for o in orders),
            "replacements": sum(o["replacements_approved"] for o in orders),
        },
        "facets": {"channels": channels, "dates": dates},
        "sheet_url": SHEET_URL,
        "fetched_at": datetime.now(timezone.utc).isoformat(),
    }


def _fetch(refresh: bool = False) -> dict[str, Any]:
    require_wholesale_oos()
    global _refreshing
    now = time.time()
    cached = _cache["payload"]
    age = now - _cache["at"]

    if cached and not refresh:
        if age < _CACHE_TTL_SECONDS:
            return {**cached, "cached": True, "age_seconds": int(age)}
        with _refresh_lock:
            if not _refreshing:
                _refreshing = True
                threading.Thread(target=_revalidate, daemon=True).start()
        return {**cached, "cached": True, "age_seconds": int(age), "revalidating": True}

    try:
        payload = _read_sheet()
    except Exception as exc:
        # The last good copy beats an empty queue: yesterday's list is still
        # workable while Google is briefly unreachable.
        if cached:
            return {**cached, "cached": True, "stale": True, "error": str(exc)}
        raise HTTPException(
            status_code=502, detail=f"Could not read the Wholesale OOS sheet: {exc}"
        )

    _cache["at"] = time.time()
    _cache["payload"] = payload
    return {**payload, "cached": False, "age_seconds": 0}


def _revalidate() -> None:
    global _refreshing
    try:
        payload = _read_sheet()
        _cache["at"] = time.time()
        _cache["payload"] = payload
    except Exception:
        pass                                    # keep serving the last good copy
    finally:
        _refreshing = False


def prime_cache() -> None:
    """Warm the cache at boot and keep it warm, the way the other sheets do."""
    if not sheet_tab_enabled("wholesale_oos"):
        return
    def _loop() -> None:
        try:
            _fetch()
        except Exception:
            pass
        if _REFRESH_INTERVAL_SECONDS <= 0:
            return
        while True:
            time.sleep(_REFRESH_INTERVAL_SECONDS)
            try:
                _fetch(refresh=True)
            except Exception:
                pass

    threading.Thread(target=_loop, daemon=True, name="wholesale-oos-refresh").start()


def _find_order(sheet_row: int) -> dict[str, Any]:
    payload = _fetch()
    for order in payload.get("orders", []):
        if order["sheet_row"] == sheet_row:
            return order
    raise HTTPException(status_code=404, detail="That order is not on the sheet")


# ── case assignment store ─────────────────────────────────────
# The sheet has a Person column, but it records who last touched the case rather
# than who owns it, and it is written by hand. Ownership lives here, keyed by the
# sheet row the order block starts on.

def _ensure_assignments() -> None:
    with get_db() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS wholesale_oos_assignments (
                sheet_row    INTEGER PRIMARY KEY,
                order_number TEXT NOT NULL DEFAULT '',
                assignee     TEXT NOT NULL,
                note         TEXT NOT NULL DEFAULT '',
                assigned_by  TEXT NOT NULL DEFAULT '',
                assigned_at  TEXT NOT NULL DEFAULT ''
            )
            """
        )
        conn.commit()


def _assignments() -> dict[int, dict[str, Any]]:
    _ensure_assignments()
    with get_db() as conn:
        rows = conn.execute("SELECT * FROM wholesale_oos_assignments").fetchall()
    return {r["sheet_row"]: dict(r) for r in rows}


# ── endpoints: the queue ──────────────────────────────────────

@router.get("")
def get_queue(
    refresh: bool = Query(False),
    user: dict = Depends(require_section('w_list', need_sub_view='can_sub_view_w_list_wholesale_oos')),
) -> dict[str, Any]:
    """The queue, one entry per order, with its out-of-stock lines inside it."""
    payload = _fetch(refresh=refresh)
    owned = _assignments()
    orders = [
        {**order, "assignment": owned.get(order["sheet_row"])}
        for order in payload.get("orders", [])
    ]
    return {**payload, "orders": orders}


@router.get("/order/{sheet_row}")
def get_order(
    sheet_row: int,
    user: dict = Depends(require_section('w_list', need_sub_view='can_sub_view_w_list_wholesale_oos')),
) -> dict[str, Any]:
    order = _find_order(sheet_row)
    return {**order, "assignment": _assignments().get(sheet_row)}


# ── Shopify REST, this route's own ────────────────────────────
# `shopify_service._shopify_request` takes no query parameters, and looking an
# order up by name needs them. A read may be repeated safely on a rate limit; a
# write may not, so only GET is retried.

_RETRY_STATUS = {429, 500, 502, 503, 504}


def _rest(
    store: str, method: str, path: str,
    payload: dict | None = None, params: dict | None = None,
) -> dict:
    creds = shopify_service.get_creds_with_valid_token(store)
    version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    url = f"https://{creds['shop_domain']}/admin/api/{version}/{path.lstrip('/')}"
    headers = {
        "X-Shopify-Access-Token": creds["access_token"],
        "Content-Type": "application/json",
    }
    retries = 2 if method.upper() == "GET" else 0

    for attempt in range(retries + 1):
        try:
            response = requests.request(
                method, url, headers=headers, json=payload, params=params, timeout=30
            )
        except requests.RequestException as exc:
            if attempt < retries:
                time.sleep(0.6 * (2 ** attempt))
                continue
            raise HTTPException(status_code=502, detail=f"Shopify unreachable: {exc}")
        if response.status_code in _RETRY_STATUS and attempt < retries:
            time.sleep(min(0.6 * (2 ** attempt), 5.0))
            continue
        break

    if response.status_code >= 400:
        raise HTTPException(
            status_code=response.status_code, detail=f"Shopify: {response.text[:400]}"
        )
    return response.json() if response.content else {}


# ── endpoints: live inventory ─────────────────────────────────

_VARIANT_QUERY = """
query stock($q: String!) {
  productVariants(first: 60, query: $q) {
    edges {
      node {
        id
        sku
        title
        inventoryQuantity
        selectedOptions { name value }
        product { id title featuredImage { url } }
      }
    }
  }
}
"""


def _style_of(sku: str) -> str:
    """The style code a SKU belongs to, which is what somebody actually searches
    when hunting a replacement: the same dress in another colour or size.

        1333-Black-2XL              -> 1333
        T10144M Black/Royal L       -> T10144M
        S-AP1D105207-Dark Brown-18  -> S-AP1D105207

    Parts are taken left to right until one carries three or more digits, so a
    short alphabetic prefix stays attached instead of becoming the whole answer.
    """
    parts = [p for p in re.split(r"[-\s]+", _clean(sku)) if p]
    taken: list[str] = []
    for part in parts:
        taken.append(part)
        if len(re.findall(r"\d", part)) >= 3:
            return "-".join(taken)
    return parts[0] if parts else _clean(sku)


def _stock_in_store(store: str, style: str) -> dict[str, Any]:
    """Every variant of one style in one store. Failure is reported, not raised —
    one store being unreachable must not cost the other three."""
    try:
        creds = shopify_service.get_creds_with_valid_token(store)
    except Exception as exc:
        return {"store": store, "ok": False, "error": str(exc), "variants": []}

    version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    url = f"https://{creds['shop_domain']}/admin/api/{version}/graphql.json"
    headers = {
        "X-Shopify-Access-Token": creds["access_token"],
        "Content-Type": "application/json",
    }
    try:
        response = requests.post(
            url,
            json={"query": _VARIANT_QUERY, "variables": {"q": f"sku:{style}*"}},
            headers=headers,
            timeout=20,
        )
        response.raise_for_status()
        edges = (
            response.json()
            .get("data", {})
            .get("productVariants", {})
            .get("edges", [])
        )
    except Exception as exc:
        return {"store": store, "ok": False, "error": str(exc), "variants": []}

    variants = []
    for edge in edges:
        node = edge.get("node") or {}
        options = {
            _norm(o.get("name", "")): o.get("value", "")
            for o in node.get("selectedOptions") or []
        }
        product = node.get("product") or {}
        variants.append({
            "sku": node.get("sku") or "",
            "title": product.get("title") or node.get("title") or "",
            "color": options.get("color") or options.get("colour") or "",
            "size": options.get("size") or "",
            "quantity": int(node.get("inventoryQuantity") or 0),
            "variant_id": (node.get("id") or "").split("/")[-1],
            "image": (product.get("featuredImage") or {}).get("url") or "",
        })
    variants.sort(key=lambda v: (v["color"], v["size"]))
    return {"store": store, "ok": True, "variants": variants}


@router.get("/inventory")
def get_inventory(
    sku: str = Query(..., min_length=2),
    stores: str = Query("", description="Comma-separated; every configured store by default"),
    refresh: bool = Query(False, description="Skip the short cache and re-read every store"),
    user: dict = Depends(require_section('w_list', need_sub_view='can_sub_view_w_list_wholesale_oos')),
) -> dict[str, Any]:
    """What is on the shelf for this style, in every store, right now.

    Two things make this fast without making it dishonest:

    STORES ARE READ IN PARALLEL. They are four independent HTTPS round trips to
    four different shops; asking them one after another made the panel wait the
    sum of them (~4.5s) instead of the slowest of them (~1.2s). Nothing depends
    on the previous store's answer, so there was never a reason to queue them.

    A SHORT CACHE, not a long one. The freshness that actually matters is
    checked at the moment of the write — `add-item` re-reads the variant from
    Shopify and refuses if the shelf has emptied — so the panel showing a count
    from a few seconds ago cannot cause an over-promise. `Check again` sends
    refresh=true and bypasses this entirely.
    """
    style = _style_of(sku)
    wanted = [s.strip().lower() for s in stores.split(",") if s.strip()] or _known_stores()

    key = (style, tuple(wanted))
    if not refresh:
        with _stock_lock:
            hit = _stock_cache.get(key)
        if hit and (time.time() - hit["at"]) < hit["ttl"]:
            return {**hit["payload"], "cached": True}

    if len(wanted) == 1:
        results = [_stock_in_store(wanted[0], style)]
    else:
        # Threads, not async: `_stock_in_store` is a blocking `requests` call, so
        # the interpreter lets the others run while each one waits on the socket.
        with ThreadPoolExecutor(max_workers=min(8, len(wanted))) as pool:
            results = list(pool.map(lambda store: _stock_in_store(store, style), wanted))

    colors: set[str] = set()
    sizes: set[str] = set()
    for result in results:
        for variant in result["variants"]:
            if variant["quantity"] > 0:
                if variant["color"]:
                    colors.add(variant["color"])
                if variant["size"]:
                    sizes.add(variant["size"])

    payload = {
        "sku": sku,
        "style": style,
        "stores": results,
        "colors_in_stock": sorted(colors),
        "sizes_in_stock": sorted(sizes),
        "checked_at": datetime.now(timezone.utc).isoformat(),
    }
    # A partial read is still worth keeping — one store in this account is
    # permanently unreachable, and refusing to cache because of it meant the
    # cache never populated at all. It is held for a fraction of the time
    # instead, so a store that comes back is picked up almost immediately.
    with _stock_lock:
        _stock_cache[key] = {
            "at": time.time(),
            "payload": payload,
            "ttl": _STOCK_TTL_SECONDS if all(r["ok"] for r in results) else _STOCK_DEGRADED_TTL,
        }
        if len(_stock_cache) > 256:
            oldest = min(_stock_cache, key=lambda k: _stock_cache[k]["at"])
            _stock_cache.pop(oldest, None)
    return {**payload, "cached": False}


def _known_stores() -> list[str]:
    with get_db() as conn:
        rows = conn.execute(
            "SELECT store_name FROM store_credentials ORDER BY store_name"
        ).fetchall()
    return [(r["store_name"] or "").strip().lower() for r in rows if r["store_name"]]


# ── endpoints: who is handling it ─────────────────────────────

def _sheet_people() -> list[str]:
    """The distinct names the sheet's Person column actually holds.

    Read from the data rather than hard-coded: the workbook's dropdown is the
    authority on who works this queue, and a name added there should appear here
    without a code change. Ordered by how often each one appears, so the people
    doing the work sit at the top of the list.
    """
    counts: dict[str, int] = {}
    # The cached payload, never a fresh fetch: this list is a convenience on a
    # dropdown, and it must not turn opening the drawer into a sheet read.
    payload = _fetch() or {}
    for order in payload.get("orders", []):
        name = (order.get("person") or "").strip()
        if name:
            counts[name] = counts.get(name, 0) + 1
    return [n for n, _ in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0].lower()))]


@router.get("/assignees")
def list_assignees(
    user: dict = Depends(require_section('w_list', need_sub_view='can_sub_view_w_list_wholesale_oos')),
) -> dict[str, Any]:
    """Who a case can be handed to.

    Two sources, deliberately, because they answer different questions. The
    sheet's Person column is a fixed dropdown of the CS people who actually work
    this queue (Carol, Minerva, Shy, Soniya, Viktor) — those are the names the
    workbook will accept, so they have to be offerable here or the dashboard and
    the sheet drift apart. The dashboard's own users are what a work order needs,
    because a task cannot be raised against a name with no account behind it.

    They are merged on name, case-insensitively, so somebody who is both gets one
    entry carrying their user id rather than appearing twice.
    """
    people: dict[str, dict[str, Any]] = {}

    # The sheet's own list first, so its ordering leads.
    try:
        for name in _sheet_people():
            people[name.lower()] = {
                "id": None, "name": name, "email": "", "role": "",
                "on_sheet": True,
            }
    except Exception:
        pass

    try:
        with get_user_db() as conn:
            rows = conn.execute(
                "SELECT id, name, email, role FROM users_data "
                "WHERE COALESCE(is_active, 1) = 1 ORDER BY COALESCE(name, email)"
            ).fetchall()
        for r in rows:
            name = (r["name"] or r["email"] or "").strip()
            if not name:
                continue
            key = name.lower()
            existing = people.get(key)
            if existing:
                # Same person, now with an account behind them: keep the sheet's
                # spelling (that is what the workbook stores) but take the id.
                existing["id"] = r["id"]
                existing["email"] = r["email"] or ""
                existing["role"] = r["role"] or ""
            else:
                people[key] = {
                    "id": r["id"], "name": name, "email": r["email"] or "",
                    "role": r["role"] or "", "on_sheet": False,
                }
    except Exception:
        pass

    ordered = sorted(people.values(), key=lambda p: (not p["on_sheet"], p["name"].lower()))
    return {"assignees": ordered}


class AssignBody(BaseModel):
    assignee: str = Field(min_length=1, max_length=120)
    note: str = Field(default="", max_length=500)
    # Who they are, not just what they are called. The queue already knows the
    # id from /assignees, and without it a task cannot land in anybody's list.
    assignee_id: int | None = Field(default=None)
    # Opt-in, because assigning is a lightweight act and creating a tracked
    # task is not. The drawer asks; the queue's inline menu does not.
    create_task: bool = Field(default=False)
    deadline: str = Field(default="", max_length=32)


def _open_task_for(conn, sheet_row: int) -> dict[str, Any] | None:
    """The task this row already has, if one is still open.

    Reassigning a case must not leave a trail of duplicate work orders, so the
    existing one is re-pointed instead of a second being made.
    """
    row = conn.execute(
        """
        SELECT sqlid, display_id, status FROM work_orders
        WHERE imported_from = ? AND status != 'completed'
        ORDER BY sqlid DESC LIMIT 1
        """,
        (f"wholesale_oos:{sheet_row}",),
    ).fetchone()
    return dict(row) if row else None


def _task_for_assignment(conn, order: dict, sheet_row: int, body: AssignBody, who: str, actor_id: int | None) -> dict[str, Any] | None:
    """Create — or hand over — the work order behind this assignment.

    Written against the same tables `routes/work_orders.py` owns and in the same
    connection as the assignment itself, so a row can never end up assigned with
    no task or tasked with no assignment.
    """
    from routes.work_orders import create_notification

    if not body.assignee_id:
        return None

    now = datetime.now(timezone.utc).isoformat()
    short = ", ".join(i["sku"] for i in order["items"][:3] if i.get("sku"))
    if len(order["items"]) > 3:
        short += f" +{len(order['items']) - 3} more"
    title = f"Wholesale OOS · order {order['order_number']}"
    description = (
        f"{order['items_count']} SKU(s) out of stock on {order['channel'] or 'this order'}"
        + (f": {short}" if short else "")
        + f".\nSheet row {sheet_row}."
        + (f"\n\n{body.note.strip()}" if body.note.strip() else "")
    )

    existing = _open_task_for(conn, sheet_row)
    if existing:
        wo_id = existing["sqlid"]
        conn.execute(
            "UPDATE work_orders SET title = ?, description = ?, updated_at = ? WHERE sqlid = ?",
            (title, description, now, wo_id),
        )
        # Hand over rather than accumulate owners: the case has one holder.
        conn.execute("DELETE FROM work_order_assignees WHERE work_order_id = ?", (wo_id,))
        display_id = existing["display_id"]
        created = False
    else:
        cursor = conn.execute(
            """
            INSERT INTO work_orders
                (title, description, created_by, priority, status, deadline,
                 created_at, updated_at, imported_from)
            VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?)
            """,
            (
                title, description, actor_id, "high",
                body.deadline.strip() or None, now, now,
                f"wholesale_oos:{sheet_row}",
            ),
        )
        wo_id = cursor.lastrowid
        display_id = f"WO-{wo_id:03d}"
        conn.execute("UPDATE work_orders SET display_id = ? WHERE sqlid = ?", (display_id, wo_id))
        created = True

    conn.execute(
        "INSERT OR IGNORE INTO work_order_assignees (work_order_id, user_id) VALUES (?, ?)",
        (wo_id, body.assignee_id),
    )
    create_notification(
        conn, body.assignee_id, wo_id, "assigned",
        f"{who} assigned you order {order['order_number']} (Wholesale OOS)",
    )
    return {"id": wo_id, "display_id": display_id, "created": created}


@router.put("/order/{sheet_row}/assignment")
def set_assignment(
    sheet_row: int,
    body: AssignBody,
    user: dict = Depends(require_section('w_list', need_edit=True, need_sub_view='can_sub_view_w_list_wholesale_oos')),
) -> dict[str, Any]:
    order = _find_order(sheet_row)
    _ensure_assignments()
    who = user.get("username") or user.get("email") or "dashboard"
    now = datetime.now(timezone.utc).isoformat()
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO wholesale_oos_assignments
                (sheet_row, order_number, assignee, note, assigned_by, assigned_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(sheet_row) DO UPDATE SET
                order_number = excluded.order_number,
                assignee     = excluded.assignee,
                note         = excluded.note,
                assigned_by  = excluded.assigned_by,
                assigned_at  = excluded.assigned_at
            """,
            (sheet_row, order["order_number"], body.assignee.strip(), body.note.strip(), who, now),
        )
        task = None
        if body.create_task:
            # A failed task must not cost the assignment: the owner is the
            # thing the queue promised to save.
            try:
                task = _task_for_assignment(conn, order, sheet_row, body, who, user.get("id"))
            except Exception as exc:                      # noqa: BLE001
                print(f"[wholesale-oos] task for row {sheet_row} failed: {exc}")
        conn.commit()
    return {"assignment": _assignments().get(sheet_row), "task": task}


@router.delete("/order/{sheet_row}/assignment")
def clear_assignment(
    sheet_row: int,
    user: dict = Depends(require_section('w_list', need_edit=True, need_sub_view='can_sub_view_w_list_wholesale_oos')),
) -> dict[str, Any]:
    _ensure_assignments()
    with get_db(write=True) as conn:
        conn.execute("DELETE FROM wholesale_oos_assignments WHERE sheet_row = ?", (sheet_row,))
        conn.commit()
    return {"assignment": None}


# ── endpoints: writing the decision back to the sheet ─────────

class DecisionBody(BaseModel):
    """What the customer wants, and the note that goes with it.

    The sheet is where this queue is worked, so the decision belongs there and
    not in a table beside it — anybody opening the spreadsheet has to see the
    same answer the dashboard shows.
    """
    decision: str = Field(default="", max_length=120)
    comments: str = Field(default="", max_length=1000)
    final: str = Field(default="", max_length=120)
    # Tri-state on purpose: None means "leave the checkbox alone", which is not
    # the same as False ("untick it"). A plain bool would silently clear a tick
    # every time somebody saved a comment.
    recount: bool | None = Field(default=None)


def _column_letter(index: int) -> str:
    letters = ""
    index += 1
    while index:
        index, remainder = divmod(index - 1, 26)
        letters = chr(65 + remainder) + letters
    return letters


@router.put("/order/{sheet_row}/decision")
def set_decision(
    sheet_row: int,
    body: DecisionBody,
    user: dict = Depends(require_section('w_list', need_edit=True, need_sub_view='can_sub_view_w_list_wholesale_oos')),
) -> dict[str, Any]:
    """Write the decision, the comment and who made it back to the sheet."""
    _find_order(sheet_row)                              # 404s on an unknown row
    if not SPREADSHEET_ID:
        raise HTTPException(status_code=503, detail="The Wholesale OOS sheet is not configured")

    from services.sheets import get_sheet_title_by_gid, write_sheet

    try:
        tab = get_sheet_title_by_gid(SPREADSHEET_ID, int(SHEET_GID)) or "Sheet1"
    except Exception:
        tab = "Sheet1"

    raw = urllib.request.urlopen(
        urllib.request.Request(EXPORT_URL, headers={"User-Agent": "tdo-dashboard/1.0"}),
        timeout=20,
    ).read().decode("utf-8", errors="replace")
    columns = _resolve_columns([list(r) for r in csv.reader(io.StringIO(raw))][:3])

    who = user.get("username") or user.get("email") or "dashboard"
    today = datetime.now(timezone.utc).date().isoformat()
    writes: list[tuple[str, str]] = []
    if body.decision and "decision" in columns:
        writes.append((_column_letter(columns["decision"]), body.decision.strip()))
    if body.comments and "comments" in columns:
        writes.append((_column_letter(columns["comments"]), body.comments.strip()))
    if body.final and "final" in columns:
        writes.append((_column_letter(columns["final"]), body.final.strip()))
    if body.recount is not None and "recount" in columns:
        # The sheet stores this column as a checkbox, and Sheets reads the bare
        # words TRUE/FALSE back into one. Anything else lands as text and the
        # tick silently stops working.
        writes.append((_column_letter(columns["recount"]), "TRUE" if body.recount else "FALSE"))
    if writes and "person" in columns:
        writes.append((_column_letter(columns["person"]), who))
    if writes and "last_update" in columns:
        writes.append((_column_letter(columns["last_update"]), today))

    if not writes:
        raise HTTPException(status_code=400, detail="Nothing to write")

    for letter, value in writes:
        # RAW, so a comment beginning with "=" is stored as the text somebody
        # typed rather than evaluated as a formula.
        write_sheet(SPREADSHEET_ID, f"'{tab}'!{letter}{sheet_row}", [[value]], "RAW")

    _fetch(refresh=True)
    return {"ok": True, "written": len(writes), "order": _find_order(sheet_row)}


# ── endpoints: Shopify, the guarded half ──────────────────────

class NoteBody(BaseModel):
    note: str = Field(min_length=1, max_length=2000)


class AddItemBody(BaseModel):
    """A replacement line to put on the live order.

    `variant_id` is the numeric Shopify variant behind a SKU the Replacements
    panel found in stock, so the caller can only add something that actually
    exists. `expected_order_id` is the stale-guard: the browser sends back the
    order it was looking at, and if the sheet row has since been repointed at a
    different order the write is refused rather than applied to the wrong one.
    """
    variant_id: str = Field(min_length=1, max_length=64)
    quantity: int = Field(default=1, ge=1, le=999)
    expected_order_id: str = Field(min_length=1, max_length=64)
    notify_customer: bool = Field(default=False)
    staff_note: str = Field(default="", max_length=500)


def _graphql(store: str, query: str, variables: dict) -> dict:
    """The Admin GraphQL endpoint, on the same credentials `_rest` uses.

    Order editing has no REST equivalent — a line item cannot be appended to an
    existing order any other way — so this is the only path for it. Writes are
    never retried here: an ambiguous timeout on an order edit must not become
    two extra pairs of trousers on the customer's invoice.
    """
    creds = shopify_service.get_creds_with_valid_token(store)
    version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    url = f"https://{creds['shop_domain']}/admin/api/{version}/graphql.json"
    try:
        response = requests.post(
            url,
            headers={
                "X-Shopify-Access-Token": creds["access_token"],
                "Content-Type": "application/json",
            },
            json={"query": query, "variables": variables},
            timeout=30,
        )
    except requests.RequestException as exc:
        raise HTTPException(status_code=502, detail=f"Shopify unreachable: {exc}")

    if response.status_code >= 400:
        raise HTTPException(
            status_code=response.status_code, detail=f"Shopify: {response.text[:400]}"
        )
    body = response.json() or {}
    if body.get("errors"):
        raise HTTPException(status_code=502, detail=f"Shopify: {body['errors']}")
    return body.get("data") or {}


def _user_errors(node: dict | None) -> None:
    """Shopify reports a refused mutation in the body, not the status code."""
    for key in ("userErrors", "orderEditAddVariantUserErrors"):
        errors = (node or {}).get(key) or []
        if errors:
            raise HTTPException(
                status_code=400,
                detail="; ".join(e.get("message", "Shopify refused that") for e in errors),
            )


def _shopify_order(store: str, order_number: str) -> dict[str, Any]:
    """The live order behind a sheet row, looked up by the number printed on it."""
    number = re.sub(r"[^0-9]", "", order_number or "")
    if not number:
        raise HTTPException(
            status_code=400,
            detail="This is a marketplace order number, so it cannot be looked up in Shopify by number",
        )
    for name in (f"#{number}", number):
        data = _rest(store, "GET", "orders.json", params={"name": name, "status": "any", "limit": 5})
        orders = (data or {}).get("orders") or []
        if orders:
            return orders[0]
    raise HTTPException(status_code=404, detail=f"Shopify has no order {order_number}")


@router.get("/order/{sheet_row}/shopify")
def get_shopify_order(
    sheet_row: int,
    user: dict = Depends(require_section('w_list', need_sub_view='can_sub_view_w_list_wholesale_oos')),
) -> dict[str, Any]:
    """The live order, so the drawer can show what was actually bought and paid."""
    order = _find_order(sheet_row)
    if not order["store"]:
        raise HTTPException(status_code=400, detail="No Shopify store maps to this channel")
    live = _shopify_order(order["store"], order["order_number"])
    return {
        "id": live.get("id"),
        "name": live.get("name") or "",
        "created_at": live.get("created_at") or "",
        "financial_status": live.get("financial_status") or "",
        "fulfillment_status": live.get("fulfillment_status") or "",
        "currency": live.get("currency") or "USD",
        "total_price": float(live.get("total_price") or 0),
        "note": live.get("note") or "",
        "customer": {
            "name": " ".join(
                filter(None, [
                    (live.get("customer") or {}).get("first_name"),
                    (live.get("customer") or {}).get("last_name"),
                ])
            ),
            "email": (live.get("customer") or {}).get("email") or live.get("email") or "",
        },
        "line_items": [
            {
                "id": item.get("id"),
                "title": item.get("title") or "",
                "sku": item.get("sku") or "",
                "variant_title": item.get("variant_title") or "",
                "quantity": int(item.get("quantity") or 0),
                "price": float(item.get("price") or 0),
            }
            for item in live.get("line_items") or []
        ],
        "admin_url": (
            f"https://admin.shopify.com/store/{order['store']}/orders/{live.get('id')}"
        ),
    }


@router.post("/order/{sheet_row}/shopify/note")
def append_shopify_note(
    sheet_row: int,
    body: NoteBody,
    user: dict = Depends(require_section('w_list', need_edit=True, need_sub_view='can_sub_view_w_list_wholesale_oos')),
) -> dict[str, Any]:
    """Append to the order's note. Appends — a note is a record, not a field to
    overwrite, and somebody else's line is not ours to delete."""
    order = _find_order(sheet_row)
    if not order["store"]:
        raise HTTPException(status_code=400, detail="No Shopify store maps to this channel")
    live = _shopify_order(order["store"], order["order_number"])

    who = user.get("username") or user.get("email") or "dashboard"
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    line = f"[{stamp} · {who} · Wholesale OOS] {body.note.strip()}"
    existing = (live.get("note") or "").strip()
    note = f"{existing}\n{line}" if existing else line

    _rest(
        order["store"], "PUT", f"orders/{live['id']}.json",
        payload={"order": {"id": live["id"], "note": note[:60000]}},
    )
    return {"ok": True, "note": note}


@router.post("/order/{sheet_row}/shopify/add-item")
def add_shopify_item(
    sheet_row: int,
    body: AddItemBody,
    user: dict = Depends(require_section('w_list', need_edit=True, need_sub_view='can_sub_view_w_list_wholesale_oos')),
) -> dict[str, Any]:
    """Put a replacement line onto the live order.

    This is the one write in this module that changes what the customer is
    invoiced for, so it is the most guarded:

      * the caller must send back the order id it was looking at, and a sheet
        row now pointing somewhere else refuses rather than edits the wrong
        order;
      * the variant must still be in stock at the moment of the write, checked
        against Shopify rather than against the panel's own reading;
      * nothing is retried, because a timeout that is really a success would
        otherwise add the garment twice;
      * the customer is not emailed unless the caller says so, and the edit is
        stamped into the order note either way so the next person can see who
        added what and when.
    """
    order = _find_order(sheet_row)
    if not order["store"]:
        raise HTTPException(status_code=400, detail="No Shopify store maps to this channel")

    live = _shopify_order(order["store"], order["order_number"])
    if str(live.get("id")) != str(body.expected_order_id):
        raise HTTPException(
            status_code=409,
            detail="This row now points at a different Shopify order. Reopen it and check before adding anything.",
        )
    if live.get("cancelled_at"):
        raise HTTPException(status_code=400, detail="This order is cancelled, so nothing can be added to it")

    variant_gid = (
        body.variant_id if body.variant_id.startswith("gid://")
        else f"gid://shopify/ProductVariant/{re.sub(r'[^0-9]', '', body.variant_id)}"
    )

    # Stock is re-read here rather than trusted from the panel: the drawer may
    # have been open for an hour, and promising a replacement that sold in the
    # meantime is the exact failure this whole queue exists to stop.
    stock = _graphql(
        order["store"],
        """
        query ($id: ID!) {
          productVariant(id: $id) {
            id sku title inventoryQuantity
            product { title }
          }
        }
        """,
        {"id": variant_gid},
    ).get("productVariant")
    if not stock:
        raise HTTPException(status_code=404, detail="That variant no longer exists in Shopify")
    if int(stock.get("inventoryQuantity") or 0) < body.quantity:
        raise HTTPException(
            status_code=409,
            detail=f"Only {stock.get('inventoryQuantity') or 0} of {stock.get('sku') or 'that variant'} left — refresh the stock panel.",
        )

    order_gid = f"gid://shopify/Order/{live['id']}"

    begun = _graphql(
        order["store"],
        """
        mutation ($id: ID!) {
          orderEditBegin(id: $id) {
            calculatedOrder { id }
            userErrors { field message }
          }
        }
        """,
        {"id": order_gid},
    ).get("orderEditBegin")
    _user_errors(begun)
    calculated_id = ((begun or {}).get("calculatedOrder") or {}).get("id")
    if not calculated_id:
        raise HTTPException(status_code=502, detail="Shopify would not open this order for editing")

    added = _graphql(
        order["store"],
        """
        mutation ($id: ID!, $variantId: ID!, $quantity: Int!) {
          orderEditAddVariant(id: $id, variantId: $variantId, quantity: $quantity) {
            calculatedOrder { id }
            userErrors { field message }
          }
        }
        """,
        {"id": calculated_id, "variantId": variant_gid, "quantity": body.quantity},
    ).get("orderEditAddVariant")
    _user_errors(added)

    who = user.get("username") or user.get("email") or "dashboard"
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    label = stock.get("sku") or stock.get("title") or variant_gid
    note = (
        body.staff_note.strip()
        or f"[{stamp} · {who} · Wholesale OOS] Added {body.quantity} × {label} as a replacement."
    )

    committed = _graphql(
        order["store"],
        """
        mutation ($id: ID!, $notifyCustomer: Boolean!, $staffNote: String) {
          orderEditCommit(id: $id, notifyCustomer: $notifyCustomer, staffNote: $staffNote) {
            order { id name }
            userErrors { field message }
          }
        }
        """,
        {"id": calculated_id, "notifyCustomer": body.notify_customer, "staffNote": note[:500]},
    ).get("orderEditCommit")
    _user_errors(committed)

    return {
        "ok": True,
        "added": {
            "sku": stock.get("sku") or "",
            "title": stock.get("title") or "",
            "product": (stock.get("product") or {}).get("title") or "",
            "quantity": body.quantity,
        },
        "order": (committed or {}).get("order") or {},
        "notified_customer": body.notify_customer,
    }
