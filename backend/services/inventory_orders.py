"""Inventory's order view reuses OOS identity and links exact store/order shipping evidence."""
import json
from collections import defaultdict

from services import inventory_workspace as w
from services.sop_oos_workspace import encode, list_cases
from services.inventory_read_cache import read_cache


def order_key(store, number):
    return str(store or "").strip().upper(), str(number or "").strip().lstrip("#")


def stock_status(case):
    order = case.get("order_evidence") or {}
    fresh = w.age_hours(order.get("checked_at"))
    if fresh is None or fresh > 24 or order.get("incomplete_lines") or "cancelled_at" not in order:
        return "Needs order verification"
    if order.get("cancelled_at"):
        return "Cancelled for stock" if order.get("cancel_reason") == "INVENTORY" else "Cancelled; reason not stock-confirmed"
    source = {str(line.get("id")): line for line in order.get("line_items", [])}
    remaining = []
    for line in case.get("lines", []):
        original = source.get(str(line.get("source_line_id")))
        if not line.get("identity_verified") or not original or type(original.get("unfulfilled_quantity")) is not int:
            continue
        affected = line.get("affected_quantity")
        if type(affected) is int and affected > (line.get("resolved_quantity") or 0) and original["unfulfilled_quantity"] > 0:
            remaining.append(line)
    if remaining:
        return "Confirmed stock-blocked"
    if source and all(type(l.get("unfulfilled_quantity")) is int and l["unfulfilled_quantity"] == 0 for l in source.values()):
        return "No unfulfilled units"
    return "Shortage needs verification"


def enrich(conn, cases, *, shipping=True):
    sheet, live = {}, {}
    if shipping:
        # Match the existing Python identity rules, including non-ASCII names
        # and whitespace that SQLite's built-in UPPER/TRIM do not normalize.
        conn.create_function('iw_order_store', 1, lambda value: order_key(value, '')[0], deterministic=True)
        conn.create_function('iw_order_number', 1, lambda value: order_key('', value)[1], deterministic=True)
    keys = json.dumps(list({order_key(case.get("store"), case.get("order_number")) for case in cases}))
    def matching(table, columns):
        return conn.execute(f"""SELECT {columns} FROM {table}
            WHERE (iw_order_store(store), iw_order_number(order_number)) IN
            (SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?))""", (keys,))
    if shipping and w.exists(conn, "shipstation_source_records_v2"):
        for row in matching("shipstation_source_records_v2", "store,order_number,rows_json,last_seen_at"):
            rows = json.loads(row["rows_json"])
            sheet[order_key(row["store"], row["order_number"])] = {
                "statuses": sorted({str(r.get("ShipStation Status") or "Unknown") for r in rows}),
                "issues": sorted({str(r.get("Issue Type")) for r in rows if r.get("Issue Type")}),
                "checked_at": row["last_seen_at"], "source": "Shipping records"}
    if shipping and w.exists(conn, "shipstation_live_facts_v1"):
        for row in matching("shipstation_live_facts_v1", "store,order_number"):
            live[order_key(row["store"], row["order_number"])] = True
    for case in cases:
        key = order_key(case.get("store"), case.get("order_number"))
        case["inventory_status"] = stock_status(case)
        case["shipping_context"] = sheet.get(key)
        # Keep live observations separate from sheet claims. Neither owns stock.
        case["has_live_shipping_evidence"] = key in live
    return cases


def listing(conn, *, q="", status="all", store="", page=1, page_size=25, start=None, end=None, shipping=True):
    if not w.exists(conn, "sop_oos_cases"):
        return {"cases": [], "total": 0, "stores": [], "page": page, "page_size": page_size, "warning": "OOS source is not connected", "confirmed_blocked": 0}
    history = "all" if status == "cancelled" else "open"
    def load():
        count = conn.execute("SELECT COUNT(*) FROM sop_oos_cases").fetchone()[0]
        return list_cases(conn, history=history, page_size=max(1, count), include_rollups=False)["cases"]
    cases = read_cache.read(conn, ("order-cases", history), load, ttl=15)
    if q:
        cases = [case for case in cases if q.casefold() in encode([case["order_number"], case["customer_name"], case["lines"]]).casefold()]
    def store_name(case):
        return (str(case.get("store") or "").strip() or str(case.get("channel") or "").strip()).upper()
    stores = sorted({store_name(case) for case in cases} - {""})
    if store.strip():
        cases = [case for case in cases if store_name(case) == store.strip().upper()]
    enrich(conn, cases, shipping=False)
    blocked = {order_key(c.get("store"), (c.get("order_evidence") or {}).get("id")) for c in cases if c["inventory_status"] == "Confirmed stock-blocked"}
    values = [c for c in cases if status == "all" or
              status == "blocked" and c["inventory_status"] == "Confirmed stock-blocked" or
              status == "review" and "verification" in c["inventory_status"].lower() or
              status == "cancelled" and c["inventory_status"] == "Cancelled for stock"]
    values = [c for c in values if w.date_matches(c["order_evidence"].get("cancelled_at") if status == "cancelled" else c.get("updated_at"), start, end)]
    verified = sum(c["inventory_status"] not in {"Needs order verification", "Shortage needs verification"} for c in cases)
    page_cases = values[(page-1)*page_size:page*page_size]
    if shipping:
        enrich(conn, page_cases, shipping=True)
    return {"cases": page_cases, "total": len(values), "confirmed_blocked": len(blocked) if verified else None, "verified_order_cases": verified,
            "stores": stores, "page": page, "page_size": page_size,
            "warning": None, "unit": "cases", "blocked_unit": "distinct store/orders"}
