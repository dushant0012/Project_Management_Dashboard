"""Chargeback Risk — the customer-service prevention queue.

The Chargeback Risk Auditor workbook lists cases where a customer sounds likely
to dispute a charge, one row per case, produced by an audit run rather than typed
by hand. This route serves that queue and the order actions taken against it.

Two halves, deliberately kept apart:

* **The queue** (`GET /api/chargeback-risk`) is read-only and cached, and reads
  the sheet exactly the way `missed_calls.py` does — published CSV over plain
  HTTP, stale-while-revalidate, a boot warm-up. The sheet is the source of truth
  and nothing here writes back to it.
* **The case actions** (everything under `/order/...` and `/ticket/...`) are live
  calls against Shopify and Freshdesk. These are never cached: a refund total or
  a ticket state read from a cache is worse than one read slowly.

Sheet layout (single tab, one header row, one row per case):

    Date | Order # | Order | Ticket | Issue | Priority | Next step

`Order` and `Ticket` hold `HYPERLINK` formulas. A CSV export keeps only their
label text, so the URLs are recovered separately through the Sheets API when
credentials are available, and synthesised from the order number when they are
not — see `_hyperlinks`. Losing a link degrades a row; it never drops one.

`Order #` is not always a number: the auditor writes "Unknown — needs manual
lookup" when it could not match the ticket to an order. Those rows are kept and
counted, because an unmatched case is precisely the one somebody has to chase.
"""

from __future__ import annotations

import csv
import io
import math
import re
import threading
import time
import urllib.request
from datetime import datetime, timezone
from typing import Any

import requests
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator

from auth import require_section
from services.dashboard_features import enforce_dashboard_feature


def _require_case(need_edit: bool = False):
    """Chargeback access plus the per-person Customer Service grant for the case drawer.

    Reading a case needs "Case details drawer"; any change also needs
    "Case actions". Chargeback Edit is still required for changes.
    """
    base = require_section("chargeback_risk", need_edit=need_edit)
    key = "can_feature_cs_chargeback_actions" if need_edit else "can_feature_cs_chargeback_case"

    async def checker(user: dict = Depends(base)):
        enforce_dashboard_feature(user, "customer_service", key)
        return user
    return checker
from config import settings
from database import get_db, get_user_db
from services import shopify_service
from services.freshdesk_service import _auth as _fd_auth, _base_url as _fd_base

router = APIRouter(prefix="/api/chargeback-risk", tags=["chargeback-risk"])

SPREADSHEET_ID = settings.CHARGEBACK_RISK_SHEET_ID
SHEET_GID = settings.CHARGEBACK_RISK_SHEET_GID
STORE = settings.CHARGEBACK_RISK_STORE
SHEET_URL = (
    f"https://docs.google.com/spreadsheets/d/{SPREADSHEET_ID}/edit"
    f"?gid={SHEET_GID}#gid={SHEET_GID}"
)
EXPORT_URL = (
    f"https://docs.google.com/spreadsheets/d/{SPREADSHEET_ID}/export"
    f"?format=csv&gid={SHEET_GID}"
)

_CACHE_TTL_SECONDS = settings.CHARGEBACK_RISK_CACHE_TTL
_cache: dict[str, Any] = {"at": 0.0, "payload": None}
# One background revalidation at a time, so a burst of requests costs one fetch.
_refresh_lock = threading.Lock()
_refreshing = False


# ── parsing helpers ───────────────────────────────────────────

def _clean(value: str) -> str:
    return (value or "").replace(" ", " ").strip()


def _slug(header: str) -> str:
    """`Next step` -> `next_step`. Stable enough to be a JSON key."""
    return re.sub(r"[^a-z0-9]+", "_", _clean(header).lower()).strip("_") or "column"


# Headers the rest of the app knows by a shorter name. Anything not listed keeps
# its own slug and still reaches the UI — that is how a column added to the sheet
# shows up without a code change.
_HEADER_ALIASES = {
    "date": "date",
    "issue": "issue",
    "priority": "priority",
    "next_step": "next_step",
}

# `Order #` (the number) and `Order` (a link to it) are different columns that
# slug to the same word, so they are told apart by their label before slugging.
# Getting this wrong is silent and total: the number column loses to the link
# column and every case reads as "no order matched".
_ORDER_NUMBER_LABEL = re.compile(r"order\s*(#|no\b|num|number)", re.I)


def _column_key(label: str) -> str:
    """The JSON key a sheet header becomes."""
    text = _clean(label).lower()
    if _ORDER_NUMBER_LABEL.search(text):
        return "order_number"
    if text == "order":
        return "order_link"
    if text == "ticket":
        return "ticket_link"
    slug = _slug(label)
    return _HEADER_ALIASES.get(slug, slug)


# The sheet writes priority with a colour emoji ("🔴 Critical"). The emoji is
# the sheet's own presentation, so it is stripped here and the level is what
# reaches the UI — which picks its own colours from the dashboard's tokens.
_PRIORITY_RANK = {"critical": 0, "high": 1, "medium": 2, "low": 3}

# What the auditor writes into `Order #` when it could not match the ticket.
_UNKNOWN_ORDER = re.compile(r"unknown|manual\s+lookup|^[—–-]+$", re.I)


def _priority_parts(raw: str) -> tuple[str, str]:
    """('🔴 Critical') -> ('Critical', 'critical'). Unknown wording survives as
    its own label rather than being forced into a bucket it does not belong in."""
    text = _clean(raw)
    label = re.sub(r"[^\w\s/&-]", "", text).strip()
    return label or "Unspecified", label.lower() or "unspecified"


def _order_number(raw: str) -> str | None:
    """The bare order number, or None when the auditor could not resolve one."""
    text = _clean(raw)
    if not text or _UNKNOWN_ORDER.search(text):
        return None
    digits = re.sub(r"[^0-9]", "", text)
    return digits or None


def _hyperlinks() -> dict[int, dict[str, str]]:
    """Recover the `Order` and `Ticket` URLs, keyed by zero-based sheet row.

    The CSV export drops them, so this reads the tab through the Sheets API,
    which returns the `hyperlink` of each cell. Credentials are optional across
    this project, so every failure here is swallowed: the queue still renders,
    the affected rows simply fall back to a synthesised Shopify admin link and no
    Freshdesk link. A missing ticket URL must never cost us the case row.
    """
    try:
        from services.sheets import _get_service           # optional dependency
        service = _get_service()
        meta = service.spreadsheets().get(
            spreadsheetId=SPREADSHEET_ID,
            includeGridData=True,
            fields="sheets(properties(sheetId),data(rowData(values(hyperlink,formattedValue))))",
        ).execute()
    except Exception:
        return {}

    target = None
    for sheet in meta.get("sheets", []):
        if str(sheet.get("properties", {}).get("sheetId")) == str(SHEET_GID):
            target = sheet
            break
    if target is None:
        return {}

    out: dict[int, dict[str, str]] = {}
    for block in target.get("data", []):
        for index, row in enumerate(block.get("rowData", [])):
            values = row.get("values", [])
            links: dict[str, str] = {}
            # Columns C and D are Order and Ticket in this workbook; read by
            # position because the formula cells carry no header of their own.
            if len(values) > 2 and values[2].get("hyperlink"):
                links["order_url"] = values[2]["hyperlink"]
            if len(values) > 3 and values[3].get("hyperlink"):
                links["ticket_url"] = values[3]["hyperlink"]
            if links:
                out[index] = links
    return out


def _ticket_id_from_url(url: str) -> int | None:
    match = re.search(r"/tickets?/(\d+)", url or "")
    return int(match.group(1)) if match else None


def _ticket_id_from_text(label: str) -> int | None:
    """The id written in the Ticket cell itself, for the day the sheet has one.

    Today that cell reads "Ticket" on every row and the id lives only in the
    cell's hyperlink, which `_hyperlinks()` can fail to fetch — a missing
    credential then costs every row its Freshdesk link. Reading the cell text
    first costs nothing and means the sheet can rescue itself by simply writing
    the number down.
    """
    match = re.search(r"\b(\d{3,})\b", _clean(label))
    return int(match.group(1)) if match else None


def _parse(csv_text: str, links: dict[int, dict[str, str]]) -> dict[str, Any]:
    rows = [list(r) for r in csv.reader(io.StringIO(csv_text))]
    if not rows:
        return _empty_payload()

    header = rows[0]
    columns: list[dict[str, Any]] = []
    seen: set[str] = set()
    for position, raw in enumerate(header):
        label = _clean(raw)
        if not label:
            continue
        key = _column_key(label)
        if key in seen:              # a duplicated header would clobber the first
            key = f"{key}_{position}"
        seen.add(key)
        columns.append({"key": key, "label": label, "position": position})

    by_key = {c["key"]: c["position"] for c in columns}
    cases: list[dict[str, Any]] = []

    for index, row in enumerate(rows[1:], start=1):
        if not any(_clean(cell) for cell in row):
            continue

        def cell(key: str) -> str:
            pos = by_key.get(key)
            return _clean(row[pos]) if pos is not None and pos < len(row) else ""

        raw_number = cell("order_number")
        number = _order_number(raw_number)
        label, level = _priority_parts(cell("priority"))
        row_links = links.get(index, {})

        order_url = row_links.get("order_url") or ""
        if not order_url and number:
            # Synthesised fallback: the admin order search lands on the order even
            # without the internal id the sheet's own link carries.
            order_url = (
                f"https://admin.shopify.com/store/{STORE.lower()}"
                f"/orders?query={number}"
            )
        ticket_url = row_links.get("ticket_url") or ""
        ticket_id = _ticket_id_from_url(ticket_url) or _ticket_id_from_text(cell("ticket_link"))
        if ticket_id and not ticket_url and settings.FRESHDESK_DOMAIN:
            # Hyperlink metadata was unavailable, but the id is enough to
            # rebuild the link the sheet would have carried.
            ticket_url = f"https://{settings.FRESHDESK_DOMAIN}/a/tickets/{ticket_id}"

        case: dict[str, Any] = {
            "id": f"row-{index}",
            "row": index,
            "date": cell("date"),
            "order_number": number,
            "order_number_raw": raw_number,
            "order_resolved": number is not None,
            "order_url": order_url,
            "ticket_url": ticket_url,
            "ticket_id": ticket_id,
            "issue": cell("issue"),
            "priority": label,
            "priority_level": level,
            "priority_rank": _PRIORITY_RANK.get(level, 9),
            "next_step": cell("next_step"),
        }
        # Any column the sheet grew that this route does not know about still
        # reaches the UI under its own slug.
        for col in columns:
            if col["key"] not in case:
                case[col["key"]] = cell(col["key"])
        cases.append(case)

    for col in columns:
        col.pop("position", None)

    return _summarise(columns, cases)


def _empty_payload() -> dict[str, Any]:
    return _summarise([], [])


def _summarise(columns: list[dict[str, Any]], cases: list[dict[str, Any]]) -> dict[str, Any]:
    """Totals and facets, computed once here so every consumer counts the same
    way — the tiles, the filters and the table can never disagree."""
    def count(level: str) -> int:
        return sum(1 for c in cases if c["priority_level"] == level)

    dates = sorted({c["date"] for c in cases if c["date"]}, reverse=True)
    latest = dates[0] if dates else None

    priorities: dict[str, int] = {}
    steps: dict[str, int] = {}
    for c in cases:
        priorities[c["priority"]] = priorities.get(c["priority"], 0) + 1
        if c["next_step"]:
            steps[c["next_step"]] = steps.get(c["next_step"], 0) + 1

    unresolved = sum(1 for c in cases if not c["order_resolved"])

    return {
        "title": "Chargeback Risk",
        "columns": columns,
        "cases": cases,
        "totals": {
            "cases": len(cases),
            "critical": count("critical"),
            "high": count("high"),
            "medium": count("medium"),
            "low": count("low"),
            # An unmatched case cannot be worked until somebody finds the order,
            # so it is surfaced as its own figure rather than buried in the total.
            "unresolved_orders": unresolved,
            "latest_run": latest,
            "latest_run_cases": sum(1 for c in cases if c["date"] == latest) if latest else 0,
            "runs": len(dates),
        },
        "facets": {
            "dates": dates,
            "priorities": sorted(priorities.items(), key=lambda kv: _PRIORITY_RANK.get(kv[0].lower(), 9)),
            "next_steps": sorted(steps.items(), key=lambda kv: -kv[1]),
        },
        "sheet_url": SHEET_URL,
        "store": STORE,
        "fetched_at": datetime.now(timezone.utc).isoformat(),
    }


# ── fetching ──────────────────────────────────────────────────

def _read_sheet() -> dict[str, Any]:
    request_ = urllib.request.Request(
        EXPORT_URL,
        headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"},
    )
    with urllib.request.urlopen(request_, timeout=20) as response:
        csv_text = response.read().decode("utf-8", errors="replace")
    return _parse(csv_text, _hyperlinks())


def _revalidate() -> None:
    """Re-read off the request path, so an expired cache costs the person looking
    at the dashboard nothing. Failure is swallowed: the stale copy already went
    out and the next request retries."""
    global _refreshing
    try:
        payload = _read_sheet()
        _cache["payload"] = payload
        _cache["at"] = time.time()
    except Exception:
        pass
    finally:
        with _refresh_lock:
            _refreshing = False


def _fetch(refresh: bool = False) -> dict[str, Any]:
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
        # Serve the last good copy rather than an empty queue: a stale case list
        # is still workable when Google is briefly unreachable.
        if cached:
            return {**cached, "cached": True, "stale": True, "error": str(exc)}
        raise HTTPException(
            status_code=502, detail=f"Could not read the Chargeback Risk sheet: {exc}"
        )

    _cache["at"] = time.time()
    _cache["payload"] = payload
    return {**payload, "cached": False, "age_seconds": 0}


_REFRESH_INTERVAL_SECONDS = max(0.0, settings.CHARGEBACK_RISK_REFRESH_HOURS) * 3600


def prime_cache() -> None:
    """Warm the cache at boot, then keep it current on a schedule.

    A keep-warm cadence, not the freshness guarantee — that is
    `_CACHE_TTL_SECONDS`, which already forces a re-read for anything older than
    five minutes the moment somebody opens the tab. What the loop adds is that a
    quiet stretch does not leave the sheet to be first read at the moment it is
    needed. Daemon thread, everything swallowed: a warm-up that could delay
    startup or hold the process open at shutdown would be worse than a cold read.
    """
    def _loop() -> None:
        try:
            _fetch()
        except Exception:
            pass
        if _REFRESH_INTERVAL_SECONDS <= 0:
            return                      # scheduled refresh disabled by config
        while True:
            time.sleep(_REFRESH_INTERVAL_SECONDS)
            try:
                _fetch(refresh=True)
            except Exception:
                pass

    threading.Thread(target=_loop, daemon=True, name="chargeback-risk-refresh").start()


# ── case assignment store ─────────────────────────────────────
# Shopify has no "who is handling this" field and the sheet is read-only, so the
# assignment lives here. Keyed by order number rather than by sheet row: the
# audit re-runs and rows move, but the case is about the order.

_assign_lock = threading.Lock()


def _ensure_table() -> None:
    with _assign_lock, get_db() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS chargeback_case_assignments (
                order_number TEXT PRIMARY KEY,
                assignee     TEXT NOT NULL,
                note         TEXT DEFAULT '',
                assigned_by  TEXT DEFAULT '',
                assigned_at  TEXT NOT NULL
            )
            """
        )


# ── Shopify helpers ───────────────────────────────────────────
# Written here rather than added to `shopify_service`, which is a read-side
# product service shared by several pages. These are order writes used by one
# drawer, and they carry their own failure contract.

def _shop() -> tuple[str, dict[str, str]]:
    creds = shopify_service.get_creds_with_valid_token(STORE)
    version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    base = f"https://{creds['shop_domain']}/admin/api/{version}"
    headers = {
        "X-Shopify-Access-Token": creds["access_token"],
        "Content-Type": "application/json",
    }
    return base, headers


# A read may be repeated safely; a write may not. Shopify and Freshdesk both
# rate-limit, and a 429 or a 502 on a GET is worth one more try rather than an
# error in somebody's face — but a POST that timed out may already have moved
# money, so it is never sent twice from here.
_RETRY_STATUS = {429, 500, 502, 503, 504}
_RETRY_READS = 2          # attempts after the first, GET only
_RETRY_BACKOFF = 0.6      # seconds, doubled each attempt


def _retry_after(response: "requests.Response", attempt: int) -> float:
    """Honour the server's own Retry-After when it sends one."""
    raw = (response.headers or {}).get("Retry-After", "")
    try:
        wait = float(raw)
    except (TypeError, ValueError):
        wait = 0.0
    return min(max(wait, _RETRY_BACKOFF * (2 ** attempt)), 5.0)


def _shopify(method: str, path: str, payload: dict | None = None, params: dict | None = None) -> dict:
    base, headers = _shop()
    url = f"{base}/{path.lstrip('/')}"
    retries = _RETRY_READS if method.upper() == "GET" else 0

    for attempt in range(retries + 1):
        try:
            response = requests.request(
                method, url, headers=headers, json=payload, params=params, timeout=30
            )
        except requests.RequestException as exc:
            if attempt < retries:
                time.sleep(_RETRY_BACKOFF * (2 ** attempt))
                continue
            raise HTTPException(status_code=502, detail=f"Shopify unreachable: {exc}")
        if response.status_code in _RETRY_STATUS and attempt < retries:
            time.sleep(_retry_after(response, attempt))
            continue
        break

    if response.status_code >= 400:
        # Shopify's own message is the useful one — a refund rejected for
        # "already refunded" must say so, not "request failed".
        detail = response.text[:400]
        raise HTTPException(status_code=response.status_code, detail=f"Shopify: {detail}")
    return response.json() if response.content else {}


def _find_order(order_number: str) -> dict:
    """Look an order up by the number printed on the sheet.

    Tried as `#1234` first because that is how Shopify names orders, then bare —
    stores that dropped the prefix would otherwise never match.
    """
    number = re.sub(r"[^0-9]", "", order_number or "")
    if not number:
        raise HTTPException(status_code=400, detail="No order number to look up")

    for name in (f"#{number}", number):
        data = _shopify(
            "GET", "orders.json",
            params={"name": name, "status": "any", "limit": 5},
        )
        orders = data.get("orders") or []
        if orders:
            return orders[0]
    raise HTTPException(status_code=404, detail=f"Order {number} not found in {STORE}")


def _money(value: Any) -> float:
    try:
        return round(float(value or 0), 2)
    except (TypeError, ValueError):
        return 0.0


def _refunded_by_line(order: dict) -> dict[int, int]:
    """How many of each line item are already refunded, so the drawer can offer
    only what is actually refundable and a double refund is impossible to ask
    for by accident."""
    out: dict[int, int] = {}
    for refund in order.get("refunds") or []:
        for item in refund.get("refund_line_items") or []:
            line_id = item.get("line_item_id")
            if line_id is not None:
                out[line_id] = out.get(line_id, 0) + int(item.get("quantity") or 0)
    return out


def _shape_order(order: dict) -> dict[str, Any]:
    refunded = _refunded_by_line(order)
    customer = order.get("customer") or {}
    shipping = order.get("shipping_address") or {}

    line_items = []
    for item in order.get("line_items") or []:
        quantity = int(item.get("quantity") or 0)
        already = refunded.get(item.get("id"), 0)
        line_items.append({
            "id": item.get("id"),
            "title": item.get("title") or "",
            "variant_title": item.get("variant_title") or "",
            "sku": item.get("sku") or "",
            "quantity": quantity,
            "refunded_quantity": already,
            "refundable_quantity": max(quantity - already, 0),
            "price": _money(item.get("price")),
            "line_total": _money(_money(item.get("price")) * quantity),
            "image": None,          # filled in below, in one batched call
            "product_id": item.get("product_id"),
        })

    fulfillments = []
    for f in order.get("fulfillments") or []:
        numbers = f.get("tracking_numbers") or ([f.get("tracking_number")] if f.get("tracking_number") else [])
        urls = f.get("tracking_urls") or ([f.get("tracking_url")] if f.get("tracking_url") else [])
        for i, tracking in enumerate(numbers):
            if not tracking:
                continue
            fulfillments.append({
                "id": f.get("id"),
                "tracking_number": tracking,
                "tracking_company": f.get("tracking_company") or "",
                "tracking_url": urls[i] if i < len(urls) else (urls[0] if urls else ""),
                # Shopify's own shipment status, which is what the carrier last
                # told it. Null on a fulfillment it is not tracking.
                "shipment_status": f.get("shipment_status") or "",
                "status": f.get("status") or "",
                "updated_at": f.get("updated_at") or "",
            })

    return {
        "id": order.get("id"),
        "name": order.get("name") or "",
        "order_number": order.get("order_number"),
        "created_at": order.get("created_at") or "",
        "financial_status": order.get("financial_status") or "",
        "fulfillment_status": order.get("fulfillment_status") or "unfulfilled",
        "cancelled_at": order.get("cancelled_at"),
        "currency": order.get("currency") or "USD",
        "total_price": _money(order.get("total_price")),
        "subtotal_price": _money(order.get("subtotal_price")),
        "total_tax": _money(order.get("total_tax")),
        "total_shipping": _money(
            ((order.get("total_shipping_price_set") or {}).get("shop_money") or {}).get("amount")
        ),
        "total_refunded": sum(
            _money(t.get("amount"))
            for refund in (order.get("refunds") or [])
            for t in (refund.get("transactions") or [])
        ),
        "note": order.get("note") or "",
        "tags": order.get("tags") or "",
        "customer": {
            "name": f"{customer.get('first_name') or ''} {customer.get('last_name') or ''}".strip()
                    or shipping.get("name") or "",
            "email": order.get("email") or customer.get("email") or "",
            "phone": order.get("phone") or customer.get("phone") or shipping.get("phone") or "",
            "orders_count": customer.get("orders_count"),
            "total_spent": _money(customer.get("total_spent")),
            "city": shipping.get("city") or "",
            "province": shipping.get("province") or "",
            "country": shipping.get("country") or "",
        },
        "line_items": line_items,
        "fulfillments": fulfillments,
        "admin_url": f"https://admin.shopify.com/store/{STORE.lower()}/orders/{order.get('id')}",
    }


def _attach_images(shaped: dict[str, Any]) -> None:
    """Add a thumbnail per line item. One products call for the whole order, and
    a failure leaves the items without pictures rather than without an order."""
    ids = {i["product_id"] for i in shaped["line_items"] if i.get("product_id")}
    if not ids:
        return
    try:
        data = _shopify(
            "GET", "products.json",
            params={"ids": ",".join(str(i) for i in ids), "fields": "id,image"},
        )
        images = {
            p["id"]: (p.get("image") or {}).get("src")
            for p in data.get("products") or []
        }
        for item in shaped["line_items"]:
            item["image"] = images.get(item.get("product_id"))
    except Exception:
        pass


# ── Freshdesk helpers ─────────────────────────────────────────
# `freshdesk_service` is read-only by design (its `_get` is a sync helper). The
# writes the drawer needs live here so that service stays a pure reader.

def _freshdesk(method: str, path: str, payload: dict | None = None) -> Any:
    if not settings.FRESHDESK_DOMAIN or not settings.FRESHDESK_API_KEY:
        raise HTTPException(status_code=503, detail="Freshdesk is not configured")
    retries = _RETRY_READS if method.upper() == "GET" else 0

    for attempt in range(retries + 1):
        try:
            response = requests.request(
                method, f"{_fd_base()}{path}", auth=_fd_auth(), json=payload, timeout=30
            )
        except requests.RequestException as exc:
            if attempt < retries:
                time.sleep(_RETRY_BACKOFF * (2 ** attempt))
                continue
            raise HTTPException(status_code=502, detail=f"Freshdesk unreachable: {exc}")
        if response.status_code in _RETRY_STATUS and attempt < retries:
            time.sleep(_retry_after(response, attempt))
            continue
        break

    if response.status_code >= 400:
        raise HTTPException(
            status_code=response.status_code, detail=f"Freshdesk: {response.text[:400]}"
        )
    return response.json() if response.content else {}


_FD_STATUS = {2: "Open", 3: "Pending", 4: "Resolved", 5: "Closed"}
_FD_PRIORITY = {1: "Low", 2: "Medium", 3: "High", 4: "Urgent"}


# ── request bodies ────────────────────────────────────────────

class NoteBody(BaseModel):
    note: str = Field(min_length=1, max_length=5000)


class RefundLine(BaseModel):
    line_item_id: int
    quantity: int = Field(ge=1)


class RefundBody(BaseModel):
    line_items: list[RefundLine] = Field(default_factory=list)
    # Refund the shipping too. Off by default: it is the part people forget they
    # ticked, and an over-refund is not undoable.
    refund_shipping: bool = False
    reason: str = Field(default="Chargeback risk mitigation", max_length=500)
    notify: bool = True
    # Guard against a stale drawer: the client sends back the total it showed
    # the user, and a refund whose real total has moved since is refused rather
    # than quietly charged at the new figure. Required — an optional guard is
    # not a guard, because the caller that skips it is exactly the one to worry
    # about.
    expected_total: float = Field(ge=0)

    @field_validator("expected_total")
    @classmethod
    def _finite(cls, value: float) -> float:
        if not math.isfinite(value):
            raise ValueError("expected_total must be a real number")
        return value


class AssignBody(BaseModel):
    assignee: str = Field(min_length=1, max_length=120)
    note: str = Field(default="", max_length=1000)


class TicketNoteBody(BaseModel):
    body: str = Field(min_length=1, max_length=10000)
    # A private note by default. A reply emails the customer, which is not
    # something to do by accident from a risk queue.
    reply: bool = False


class TicketStatusBody(BaseModel):
    status: int = Field(ge=2, le=5)


# ── queue ─────────────────────────────────────────────────────

@router.get("")
@router.get("/")
def get_chargeback_risk(
    refresh: bool = Query(False, description="Bypass the cache and re-read the sheet"),
    user: dict = Depends(require_section("chargeback_risk")),
) -> dict[str, Any]:
    """The prevention queue, parsed from the audit sheet."""
    payload = _fetch(refresh=refresh)

    # Assignments are ours, not the sheet's, so they are merged on read — the
    # cached sheet copy never goes stale just because somebody took a case.
    try:
        _ensure_table()
        with get_db() as conn:
            rows = {
                r["order_number"]: dict(r)
                for r in conn.execute("SELECT * FROM chargeback_case_assignments")
            }
    except Exception:
        rows = {}

    if rows:
        cases = []
        for case in payload.get("cases", []):
            record = rows.get(case.get("order_number") or "")
            cases.append({**case, "assignment": record} if record else case)
        payload = {**payload, "cases": cases}

    return payload


# ── one case: the order ───────────────────────────────────────

@router.get("/order/{order_number}")
def get_order(
    order_number: str,
    user: dict = Depends(_require_case()),
) -> dict[str, Any]:
    """Full order context for the case drawer: status, line items, tracking."""
    shaped = _shape_order(_find_order(order_number))
    _attach_images(shaped)

    try:
        _ensure_table()
        with get_db() as conn:
            row = conn.execute(
                "SELECT * FROM chargeback_case_assignments WHERE order_number = ?",
                (re.sub(r"[^0-9]", "", order_number),),
            ).fetchone()
        shaped["assignment"] = dict(row) if row else None
    except Exception:
        shaped["assignment"] = None

    return shaped


@router.get("/order/{order_number}/timeline")
def get_timeline(
    order_number: str,
    user: dict = Depends(_require_case()),
) -> dict[str, Any]:
    """The order's Shopify timeline, newest first."""
    order = _find_order(order_number)
    events = _shopify("GET", f"orders/{order['id']}/events.json", params={"limit": 50})
    return {
        "order_id": order["id"],
        "events": [
            {
                "id": e.get("id"),
                "message": _clean(re.sub(r"<[^>]+>", "", e.get("message") or e.get("body") or "")),
                "author": e.get("author") or "",
                "verb": e.get("verb") or "",
                "created_at": e.get("created_at") or "",
            }
            for e in (events.get("events") or [])
        ],
    }


@router.post("/order/{order_number}/note")
def post_note(
    order_number: str,
    body: NoteBody,
    user: dict = Depends(_require_case(need_edit=True)),
) -> dict[str, Any]:
    """Post an internal comment to the order's Shopify timeline.

    Shopify's Admin API has no endpoint for writing a timeline comment, so the
    note is appended to the order's Note field, which *is* shown on the order and
    records an edit on the timeline. Appended rather than replaced — overwriting
    somebody else's note to leave your own would lose information every time.
    """
    order = _find_order(order_number)
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    who = user.get("username") or user.get("email") or "dashboard"
    entry = f"[{stamp}] {who} (chargeback risk): {body.note.strip()}"
    existing = (order.get("note") or "").strip()
    combined = f"{existing}\n{entry}" if existing else entry

    _shopify("PUT", f"orders/{order['id']}.json", {"order": {"id": order["id"], "note": combined[:65000]}})
    return {"ok": True, "note": combined, "entry": entry}


@router.post("/order/{order_number}/refund/calculate")
def calculate_refund(
    order_number: str,
    body: RefundBody,
    user: dict = Depends(_require_case(need_edit=True)),
) -> dict[str, Any]:
    """Ask Shopify what the selected refund would cost, without refunding.

    This is what the drawer shows in its confirmation step, so the figure the
    person approves is Shopify's own arithmetic — tax and shipping included —
    rather than one this dashboard worked out and might get wrong.
    """
    order = _find_order(order_number)
    suggestion = _refund_suggestion(order, body)
    total = sum(_money(t.get("amount")) for t in suggestion.get("transactions") or [])
    return {
        "order_id": order["id"],
        "currency": order.get("currency") or "USD",
        "total": total,
        "shipping": _money(((suggestion.get("shipping") or {}).get("amount"))),
        "transactions": suggestion.get("transactions") or [],
        "refund_line_items": suggestion.get("refund_line_items") or [],
    }


def _refund_suggestion(order: dict, body: RefundBody) -> dict:
    line_items = [
        {"line_item_id": l.line_item_id, "quantity": l.quantity, "restock_type": "no_restock"}
        for l in body.line_items
    ]
    payload: dict[str, Any] = {
        "refund": {
            "currency": order.get("currency") or "USD",
            "shipping": {"full_refund": bool(body.refund_shipping)},
            "refund_line_items": line_items,
        }
    }
    if not line_items and not body.refund_shipping:
        raise HTTPException(status_code=400, detail="Select at least one item, or shipping, to refund")

    calculated = _shopify("POST", f"orders/{order['id']}/refunds/calculate.json", payload)
    return calculated.get("refund") or {}


@router.post("/order/{order_number}/refund")
def create_refund(
    order_number: str,
    body: RefundBody,
    user: dict = Depends(_require_case(need_edit=True)),
) -> dict[str, Any]:
    """Issue the refund. Real money — the drawer confirms before calling this."""
    order = _find_order(order_number)
    suggestion = _refund_suggestion(order, body)
    transactions = [
        {
            "parent_id": t.get("parent_id"),
            "amount": t.get("amount"),
            "kind": "refund",
            "gateway": t.get("gateway"),
        }
        for t in suggestion.get("transactions") or []
        if _money(t.get("amount")) > 0
    ]
    total = sum(_money(t["amount"]) for t in transactions)
    if total <= 0:
        raise HTTPException(status_code=400, detail="Nothing refundable in that selection")

    # The drawer's figure versus Shopify's, checked at the moment of the write.
    # A cent of drift is rounding; more than that means the order moved under the
    # person approving it, and they should look again rather than have us guess.
    if abs(total - body.expected_total) > 0.01:
        raise HTTPException(
            status_code=409,
            detail=f"Refund total changed from {body.expected_total:.2f} to {total:.2f}. Re-check the order.",
        )

    who = user.get("username") or user.get("email") or "dashboard"
    payload = {
        "refund": {
            "currency": order.get("currency") or "USD",
            "notify": bool(body.notify),
            "note": f"{body.reason} — issued by {who} from the Chargeback Risk queue",
            "shipping": suggestion.get("shipping") or {"full_refund": False},
            "refund_line_items": suggestion.get("refund_line_items") or [],
            "transactions": transactions,
        }
    }
    result = _shopify("POST", f"orders/{order['id']}/refunds.json", payload)
    refund = result.get("refund") or {}
    return {
        "ok": True,
        "refund_id": refund.get("id"),
        "total": total,
        "currency": order.get("currency") or "USD",
        "created_at": refund.get("created_at"),
    }


@router.get("/order/{order_number}/tracking")
def get_tracking(
    order_number: str,
    user: dict = Depends(_require_case()),
) -> dict[str, Any]:
    """Current carrier status for every tracking number on the order.

    Read fresh from Shopify rather than from the cached order, so the Refresh
    button in the drawer means what it says.
    """
    order = _find_order(order_number)
    shaped = _shape_order(order)
    return {
        "order_id": order["id"],
        "fulfillments": shaped["fulfillments"],
        "fulfillment_status": shaped["fulfillment_status"],
        "checked_at": datetime.now(timezone.utc).isoformat(),
    }


# ── one case: assignment ──────────────────────────────────────

@router.get("/order/{order_number}/assignment")
def get_assignment(
    order_number: str,
    user: dict = Depends(require_section("chargeback_risk")),
) -> dict[str, Any]:
    _ensure_table()
    with get_db() as conn:
        row = conn.execute(
            "SELECT * FROM chargeback_case_assignments WHERE order_number = ?",
            (re.sub(r"[^0-9]", "", order_number),),
        ).fetchone()
    return {"assignment": dict(row) if row else None}


@router.put("/order/{order_number}/assignment")
def set_assignment(
    order_number: str,
    body: AssignBody,
    user: dict = Depends(_require_case(need_edit=True)),
) -> dict[str, Any]:
    """Hand the case to somebody. Upsert — reassigning replaces the holder."""
    number = re.sub(r"[^0-9]", "", order_number)
    if not number:
        raise HTTPException(status_code=400, detail="Cannot assign a case with no order number")
    _ensure_table()
    who = user.get("username") or user.get("email") or "dashboard"
    now = datetime.now(timezone.utc).isoformat()
    with _assign_lock, get_db() as conn:
        conn.execute(
            """
            INSERT INTO chargeback_case_assignments
                (order_number, assignee, note, assigned_by, assigned_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(order_number) DO UPDATE SET
                assignee = excluded.assignee,
                note = excluded.note,
                assigned_by = excluded.assigned_by,
                assigned_at = excluded.assigned_at
            """,
            (number, body.assignee.strip(), body.note.strip(), who, now),
        )
    return {
        "ok": True,
        "assignment": {
            "order_number": number, "assignee": body.assignee.strip(),
            "note": body.note.strip(), "assigned_by": who, "assigned_at": now,
        },
    }


@router.delete("/order/{order_number}/assignment")
def clear_assignment(
    order_number: str,
    user: dict = Depends(_require_case(need_edit=True)),
) -> dict[str, Any]:
    _ensure_table()
    with _assign_lock, get_db() as conn:
        conn.execute(
            "DELETE FROM chargeback_case_assignments WHERE order_number = ?",
            (re.sub(r"[^0-9]", "", order_number),),
        )
    return {"ok": True}


@router.get("/assignees")
def list_assignees(
    user: dict = Depends(require_section("chargeback_risk")),
) -> dict[str, Any]:
    """Who a case can be handed to — the dashboard's own active users."""
    try:
        with get_user_db() as conn:
            rows = conn.execute(
                "SELECT id, name, email, role FROM users_data "
                "WHERE COALESCE(is_active, 1) = 1 ORDER BY COALESCE(name, email)"
            ).fetchall()
        return {
            "assignees": [
                {
                    "id": r["id"],
                    "name": (r["name"] or r["email"] or "").strip(),
                    "email": r["email"] or "",
                    "role": r["role"] or "",
                }
                for r in rows
                if (r["name"] or r["email"])
            ]
        }
    except Exception:
        # A missing or differently-shaped users table must not break the drawer;
        # the field falls back to free text on the client.
        return {"assignees": []}


# ── one case: the Freshdesk ticket ────────────────────────────

@router.get("/ticket/{ticket_id}")
def get_ticket(
    ticket_id: int,
    user: dict = Depends(_require_case()),
) -> dict[str, Any]:
    """The linked ticket and its thread, so the case can be worked in one place."""
    ticket = _freshdesk("GET", f"/api/v2/tickets/{ticket_id}")
    try:
        conversations = _freshdesk("GET", f"/api/v2/tickets/{ticket_id}/conversations")
    except HTTPException:
        conversations = []

    domain = settings.FRESHDESK_DOMAIN.replace("https://", "").strip("/")
    return {
        "id": ticket.get("id"),
        "subject": ticket.get("subject") or "",
        "description": _clean(re.sub(r"<[^>]+>", " ", ticket.get("description") or "")),
        "status": ticket.get("status"),
        "status_label": _FD_STATUS.get(ticket.get("status"), str(ticket.get("status") or "")),
        "priority": ticket.get("priority"),
        "priority_label": _FD_PRIORITY.get(ticket.get("priority"), ""),
        "requester_email": (ticket.get("requester") or {}).get("email") or "",
        "created_at": ticket.get("created_at") or "",
        "updated_at": ticket.get("updated_at") or "",
        "url": f"https://{domain}/a/tickets/{ticket.get('id')}",
        "conversations": [
            {
                "id": c.get("id"),
                "body": _clean(re.sub(r"<[^>]+>", " ", c.get("body_text") or c.get("body") or "")),
                "private": bool(c.get("private")),
                "incoming": bool(c.get("incoming")),
                "created_at": c.get("created_at") or "",
            }
            for c in (conversations if isinstance(conversations, list) else [])
        ],
    }


@router.post("/ticket/{ticket_id}/note")
def post_ticket_note(
    ticket_id: int,
    body: TicketNoteBody,
    user: dict = Depends(_require_case(need_edit=True)),
) -> dict[str, Any]:
    """Add a private note, or send a reply to the customer when asked."""
    if body.reply:
        result = _freshdesk("POST", f"/api/v2/tickets/{ticket_id}/reply", {"body": body.body})
    else:
        result = _freshdesk(
            "POST", f"/api/v2/tickets/{ticket_id}/notes",
            {"body": body.body, "private": True},
        )
    return {"ok": True, "id": result.get("id"), "reply": body.reply}


@router.put("/ticket/{ticket_id}/status")
def set_ticket_status(
    ticket_id: int,
    body: TicketStatusBody,
    user: dict = Depends(_require_case(need_edit=True)),
) -> dict[str, Any]:
    """Move the ticket — in practice, close it once the case is handled."""
    result = _freshdesk("PUT", f"/api/v2/tickets/{ticket_id}", {"status": body.status})
    return {
        "ok": True,
        "status": result.get("status"),
        "status_label": _FD_STATUS.get(result.get("status"), ""),
    }
