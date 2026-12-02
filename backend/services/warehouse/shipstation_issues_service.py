"""
ShipStation Issues Queue service.
Reads the issues queue Google Sheet and returns all rows + summary stats.
Sheet: 1HBQxqzSBLcFtsR5IHrzRfFlZYj4Rr8EQM-YC9LpprlM  gid: 726653235

Columns (17 total):
  Priority | Source Store | Shopify Order # | ShipStation Status |
  Issue Type | Order Channel | Destination Type | Order Items |
  Order Tags | Requested Shipping Service | Customer Shipping Paid |
  Actual Shipment Cost | Shipping Audit | Time Pending |
  AI Root Cause Diagnosis | Suggested Action Item | Timestamp
"""
from __future__ import annotations

import json
from typing import Any

try:
    from redis_cache import cache_get, cache_set
    _REDIS = True
except Exception:
    _REDIS = False

from config import settings

SPREADSHEET_ID = settings.SHIPSTATION_ISSUES_SHEET_ID
SHEET_GID      = settings.SHIPSTATION_ISSUES_SHEET_GID
CACHE_KEY      = "shipstation_issues_v1"
CACHE_TTL      = 900   # 15 minutes

# ── Column header names exactly as they appear in the sheet ───
COL_PRIORITY    = "Priority"
COL_STORE       = "Source Store (TDO/WDO/KOS/IA)"
COL_ORDER_NUM   = "Shopify Order #"
COL_STATUS      = "ShipStation Status"
COL_ISSUE_TYPE  = "Issue Type"
COL_CHANNEL     = "Order Channel"
COL_DEST        = "Destination Type"
COL_ITEMS       = "Order Items"
COL_TAGS        = "Order Tags"
COL_SHIP_SVC    = "Requested Shipping Service"
COL_CUST_PAID   = "Customer Shipping Paid"
COL_ACTUAL_COST = "Actual Shipment Cost"
COL_AUDIT       = "Shipping Audit"
COL_TIME_PEND   = "Time Pending"
COL_AI_DIAG     = "AI Root Cause Diagnosis"
COL_ACTION      = "Suggested Action Item"
COL_TIMESTAMP   = "Timestamp"


def _get_sheet_name_by_gid(spreadsheet_id: str, gid: int) -> str | None:
    """Resolve a numeric GID to the sheet tab name via the Sheets API."""
    from services.sheets import _get_service
    service = _get_service()
    meta = service.spreadsheets().get(spreadsheetId=spreadsheet_id).execute()
    for sheet in meta.get("sheets", []):
        if sheet["properties"]["sheetId"] == gid:
            return sheet["properties"]["title"]
    return None


def _fetch_raw() -> list[dict]:
    """Fetch all rows from the issues sheet and return as list of dicts."""
    from services.sheets import read_sheet_as_dicts

    sheet_name = _get_sheet_name_by_gid(SPREADSHEET_ID, SHEET_GID)
    if not sheet_name:
        raise RuntimeError(f"Sheet with GID {SHEET_GID} not found in spreadsheet {SPREADSHEET_ID}")

    _headers, rows = read_sheet_as_dicts(SPREADSHEET_ID, sheet_name)
    return rows


def _count_items_from_text(text: str) -> int:
    """Parse the Order Items column text to count how many products are listed.
    Format: '1x SKU — Name | 1x SKU2 — Name2 | ...'
    """
    if not text or not text.strip():
        return 0
    parts = [p.strip() for p in text.split("|") if p.strip()]
    return len(parts)


def _parse_order(row: dict) -> dict:
    """Map raw sheet dict → clean API response dict."""
    items_text = (row.get(COL_ITEMS) or "").strip()
    return {
        "priority":         (row.get(COL_PRIORITY)    or "").strip(),
        "store":            (row.get(COL_STORE)        or "").strip(),
        "order_number":     (row.get(COL_ORDER_NUM)    or "").strip(),
        "status":           (row.get(COL_STATUS)       or "").strip(),
        "issue_type":       (row.get(COL_ISSUE_TYPE)   or "").strip(),
        "channel":          (row.get(COL_CHANNEL)      or "").strip(),
        "destination":      (row.get(COL_DEST)         or "").strip(),
        "order_items":      items_text,
        "order_tags":       (row.get(COL_TAGS)         or "").strip(),
        "shipping_service": (row.get(COL_SHIP_SVC)     or "").strip(),
        "customer_paid":    (row.get(COL_CUST_PAID)    or "").strip(),
        "actual_cost":      (row.get(COL_ACTUAL_COST)  or "").strip(),
        "shipping_audit":   (row.get(COL_AUDIT)        or "").strip(),
        "time_pending":     (row.get(COL_TIME_PEND)    or "").strip(),
        "ai_diagnosis":     (row.get(COL_AI_DIAG)      or "").strip(),
        "suggested_action": (row.get(COL_ACTION)       or "").strip(),
        "timestamp":        (row.get(COL_TIMESTAMP)    or "").strip(),
    }


def _build_summary(orders: list[dict]) -> dict:
    """Compute aggregate counts from order list."""
    by_priority:    dict[str, int] = {}
    by_store:       dict[str, int] = {}
    by_status:      dict[str, int] = {}
    by_issue_type:  dict[str, int] = {}
    by_destination: dict[str, int] = {}
    by_channel:     dict[str, int] = {}
    by_audit:       dict[str, int] = {}
    last_updated = ""

    for o in orders:
        # priority
        p = o["priority"] or "Unknown"
        by_priority[p] = by_priority.get(p, 0) + 1

        # store — strip parenthetical descriptions e.g. "TDO/WDO/KOS/IA"
        store = o["store"].split("/")[0].split("(")[0].strip() or "Unknown"
        by_store[store] = by_store.get(store, 0) + 1

        # status
        st = o["status"] or "unknown"
        by_status[st] = by_status.get(st, 0) + 1

        # issue type
        it = o["issue_type"] or "Unknown"
        by_issue_type[it] = by_issue_type.get(it, 0) + 1

        # destination
        d = o["destination"] or "Unknown"
        by_destination[d] = by_destination.get(d, 0) + 1

        # channel
        ch = o["channel"] or "Unknown"
        by_channel[ch] = by_channel.get(ch, 0) + 1

        # shipping audit
        a = o["shipping_audit"] or "Unknown"
        by_audit[a] = by_audit.get(a, 0) + 1

        # last updated (use first non-empty timestamp)
        if not last_updated and o["timestamp"]:
            last_updated = o["timestamp"]

    return {
        "total":          len(orders),
        "p1":             by_priority.get("P1", 0),
        "p2":             by_priority.get("P2", 0),
        "by_priority":    by_priority,
        "by_store":       by_store,
        "by_status":      by_status,
        "by_issue_type":  by_issue_type,
        "by_destination": by_destination,
        "by_channel":     by_channel,
        "by_audit":       by_audit,
        "last_updated":   last_updated,
    }


def get_issues() -> dict[str, Any]:
    """
    Main entry point.
    Returns { orders: [...all 336+ rows...], summary: {...} }
    Cached in Redis for 15 min.
    """
    # Try Redis cache first
    if _REDIS:
        try:
            cached = cache_get(CACHE_KEY)
            if cached:
                return json.loads(cached)
        except Exception:
            pass

    raw_rows = _fetch_raw()
    orders   = [_parse_order(r) for r in raw_rows if r.get(COL_PRIORITY)]
    summary  = _build_summary(orders)

    result = {"orders": orders, "summary": summary}

    # Cache the result
    if _REDIS:
        try:
            cache_set(CACHE_KEY, json.dumps(result), ttl=CACHE_TTL)
        except Exception:
            pass

    return result


# ── Shopify order items enrichment ─────────────────────────────

def get_order_items(order_number: str) -> dict:
    """
    Fetch order items + product images from Shopify for a given order number.
    Uses dynamically resolved store credentials. Returns { items: [...], product_count, total_units }.
    Cached in Redis for 1 hour.
    """
    import requests
    from services.shopify_service import get_creds_with_valid_token

    # Strip "#" prefix if present (sheet may store as "#235350" or "235350")
    clean_number = order_number.lstrip("#")
    cache_key = f"shipstation_order_items:{clean_number}"

    if _REDIS:
        try:
            cached = cache_get(cache_key)
            if cached:
                return json.loads(cached)
        except Exception:
            pass

    # Resolve store dynamically from sheet
    store_code = "tdo"
    try:
        orders_data = get_issues()
        orders = orders_data.get("orders", [])
        for o in orders:
            if o.get("order_number", "").strip().lstrip("#") == clean_number:
                raw_store = o.get("store", "").split("/")[0].split("(")[0].strip().lower()
                if raw_store == "ia":
                    store_code = "im"
                elif raw_store in ["tdo", "wdo", "kos"]:
                    store_code = raw_store
                break
    except Exception:
        # Fallback to tdo in case of sheet/parsing error
        pass

    creds = get_creds_with_valid_token(store_code)
    domain = creds["shop_domain"]
    token = creds["access_token"]
    api_version = creds.get("api_version") or "2024-04"
    headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}

    # 1. Fetch order by number
    url = f"https://{domain}/admin/api/{api_version}/orders.json"
    params = {"status": "any", "name": clean_number, "fields": "id,name,order_number,line_items"}
    r = requests.get(url, headers=headers, params=params, timeout=30)
    r.raise_for_status()
    orders = r.json().get("orders", [])

    if not orders:
        result = {"items": [], "product_count": 0, "total_units": 0}
        if _REDIS:
            try:
                cache_set(cache_key, json.dumps(result), ttl=3600)
            except Exception:
                pass
        return result

    order = orders[0]
    line_items = order.get("line_items", [])

    # 2. For each line item, fetch product image
    items = []
    for item in line_items:
        pid = item.get("product_id")
        image_url = None
        if pid:
            try:
                img_url = f"https://{domain}/admin/api/{api_version}/products/{pid}/images.json"
                ir = requests.get(img_url, headers=headers, timeout=15)
                ir.raise_for_status()
                images = ir.json().get("images", [])
                if images:
                    image_url = images[0].get("src")
            except Exception:
                pass

        items.append({
            "product_id":   pid,
            "title":        item.get("title", ""),
            "sku":          item.get("sku", ""),
            "quantity":     item.get("quantity", 1),
            "image_url":    image_url,
            "variant_id":   item.get("variant_id"),
        })

    result = {
        "items":          items,
        "product_count":  len(items),
        "total_units":    sum(it["quantity"] for it in items),
    }

    if _REDIS:
        try:
            cache_set(cache_key, json.dumps(result), ttl=3600)
        except Exception:
            pass

    return result


def invalidate_cache() -> None:
    """Force next request to re-fetch from the sheet."""
    if _REDIS:
        try:
            from redis_cache import cache_delete
            cache_delete(CACHE_KEY)
        except Exception:
            pass
