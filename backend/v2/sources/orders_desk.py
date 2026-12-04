"""Orders: the daily Orders sheet (Pickups, Pick list, RF holds) as one page.

From Frank's walkthrough (Kommodo, "Orders Sheet For The Fable"):
- Yesterday's orders (Friday–Sunday on a Monday) are split into
  * Pickups: styles we don't stock (other vendors, and D-/S- styles). Someone
    orders each one from the vendor: Call vendor → Ordered → Confirmed (conf #)
    → Picked up, or Vendor out of stock.
  * Pick list: styles we stock (NY styles, KOS Couture), by station:
    Warehouse, Sale items (SKU starts with #), Wholesale (WDO, KOS, IA, Faire).
  * RF holds: risky orders the bot flags; someone checks why and approves
    before the order ships.

Data: the Dispatch Board tables the developer already built
(`dispatch_order_lines`, `dispatch_risk_cases`; the Pick Desk tables are empty
on this computer). Status changes, lines added by hand and CSV imports write
to the same tables. Nothing goes to Google Sheets or Shopify from here.
"""

from __future__ import annotations

import base64
import json
from datetime import date, datetime, timedelta, timezone
from typing import Any
from uuid import uuid4

from database import get_db
from v2 import live, store
from v2.contract import Field, Source, row

PAGE = "orders"

STATIONS = [
    ("pickup", "Pickups"),
    ("warehouse", "Warehouse"),
    ("sale", "Sale items"),
    ("wholesale", "Wholesale"),
    ("review", "Needs a look"),
    ("rf", "RF holds"),
]
STATION_LABEL = dict(STATIONS)
STORES = [("tdo", "TDO"), ("wdo", "WDO"), ("kos", "KOS"), ("ia", "IA"), ("other", "Other")]

# Each station's steps, in order. The last "done" step finishes the line.
STEPS: dict[str, list[str]] = {
    "pickup": ["Call vendor", "Ordered", "Confirmed", "Picked up", "Vendor OOS"],
    "warehouse": ["To pick", "Picked", "Out of stock"],
    "sale": ["To pick", "Picked", "Out of stock"],
    "wholesale": ["To pick", "Picked", "Out of stock"],
    "review": ["To check", "Picked", "Out of stock"],
    "rf": ["Pending review", "Under review", "Cleared to ship", "Resolved", "Cancelled"],
}
DONE = {"Picked up", "Picked", "Cleared to ship", "Resolved"}
OOS = {"Vendor OOS", "Out of stock"}

# Our step names ↔ the Dispatch Board's work_status values.
_TO_DB = {"Call vendor": "New", "To pick": "New", "To check": "New", "Ordered": "Ordered", "Confirmed": "Confirmed",
          "Picked up": "Picked", "Picked": "Picked", "Vendor OOS": "Out of stock", "Out of stock": "Out of stock"}

FIELDS = [
    Field("name", "Item"),
    Field("order", "Order"),
    Field("station", "Station", "status"),
    Field("step", "Step", "status"),
    Field("store", "Store", "status"),
    Field("vendor", "Vendor", "status"),
    Field("qty", "Qty", "number", "sum"),
    Field("value", "Value", "currency", "sum", description="Line price × quantity (RF holds: the order total)."),
    Field("rack", "Rack"),
    Field("conf", "Conf #", description="Vendor confirmation number."),
    Field("customer", "Customer"),
    Field("risk", "Risk", "status"),
    Field("notes", "Notes"),
    Field("ordered", "Order date", "date"),
    Field("age", "Waiting", "number", description="Days since the order came in."),
]


# ── Read ────────────────────────────────────────────────────────────────

def _store_key(store_name: str, station: str) -> str:
    s = (store_name or "").strip().upper()
    if s in ("TDO", "THE DRESS OUTLET"):
        return "tdo"
    if s in ("WDO", "WHOLESALE DRESS OUTLET"):
        return "wdo"
    if s in ("KOS", "KOS COUTURE"):
        return "kos"
    if s in ("IA", "IM", "IMMEDIATE APPAREL"):
        return "ia"
    return "other" if s or station != "wholesale" else "other"


def _station(queue: str, flags: list[str], sku: str) -> str:
    if queue == "pickup":
        return "pickup"
    if queue == "review":
        return "review"
    up = [f.upper() for f in flags]
    if any(f.startswith("SALE") for f in up) or sku.startswith("#"):
        return "sale"
    if "WHOLESALE" in up:
        return "wholesale"
    return "warehouse"


def _step(station: str, work_status: str) -> str:
    ws = work_status or "New"
    if ws == "New":
        return STEPS[station][0]
    if ws == "Picked":
        return "Picked up" if station == "pickup" else "Picked"
    if ws == "Out of stock":
        return "Vendor OOS" if station == "pickup" else "Out of stock"
    if ws == "Resolved":
        return "Picked"
    return ws


def _rf_step(review_status: str, rf_status: str) -> str:
    rs = (review_status or "").strip()
    if rs in STEPS["rf"]:
        return rs
    rf = (rf_status or "").upper()
    if "CANCEL" in rf:
        return "Cancelled"
    if "OK" in rf:
        return "Cleared to ship"
    return "Pending review"


def _rack(flags: list[str], source: dict) -> str:
    for f in flags:
        if f.startswith("rack_"):
            return f[5:]
    for fld in source.get("fields", []) if isinstance(source, dict) else []:
        if fld.get("key") == "rack" and fld.get("value"):
            return str(fld["value"])
    return ""


def _parse_sku(sku: str) -> tuple[str, str, str]:
    """Style, colour, size from 'STYLE-Colour-Size' (sale SKUs: '#STYLE#rack Colour-Size')."""
    s = sku.strip()
    if s.startswith("#") and s.count("#") >= 2:
        style = s[1:].split("#")[0]
        rest = s.split("#", 2)[2].split(" ", 1)[-1]
        colour, _, size = rest.rpartition("-")
        return style, colour.strip(), size.strip()
    parts = [p.strip() for p in s.split("-")]
    if s.upper().startswith(("D-", "S-")) and len(parts) >= 4:
        return "-".join(parts[:2]), "-".join(parts[2:-1]), parts[-1]
    if len(parts) >= 3:
        return parts[0], "-".join(parts[1:-1]), parts[-1]
    return s, "", ""


def _as_row(f: dict[str, Any]) -> dict[str, Any]:
    """A live ShipStation line in the shape of a saved dispatch line."""
    now = datetime.now(timezone.utc).isoformat()
    return {"id": f["id"], "source_key": f["source_key"], "order_number": f["order_number"], "order_date": f["order_date"] or "",
            "store": f["store"], "customer_name": f["customer_name"], "customer_email": f["customer_email"], "item_name": f["item_name"],
            "sku": f["sku"], "quantity": f["quantity"], "price_cents": f["price_cents"], "vendor": f["vendor"], "queue": f["queue"],
            "flags_json": json.dumps(f["flags"]), "work_status": "New", "confirmation_number": "", "notes": "",
            "source_row_json": json.dumps(f["source_row"]), "created_at": now, "updated_at": now}


def _sheet_rows(sheet: dict[str, Any], db: Any) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """The Orders sheet as saved-line / saved-case rows. Anything someone has worked on in this dashboard keeps its saved values."""
    now = datetime.now(timezone.utc).isoformat()
    try:
        edited = {r[0] for r in db.execute("SELECT key FROM v2_orders_edits")}
    except Exception:
        edited = set()
    saved = {r["id"]: dict(r) for r in db.execute("SELECT * FROM dispatch_order_lines")} if edited else {}
    saved_cases = {r["order_number"]: dict(r) for r in db.execute("SELECT * FROM dispatch_risk_cases")} if edited else {}
    lines = []
    for f in sheet["order_lines"]:
        row = {"id": f["id"], "source_key": f["source_key"], "order_number": f["order_number"], "order_date": f["order_date"] or "",
               "store": f["store"], "customer_name": f.get("customer_name", ""), "customer_email": f.get("customer_email", ""),
               "item_name": f.get("item_name", ""), "sku": f["sku"], "quantity": f["quantity"], "price_cents": f["price_cents"],
               "vendor": f["vendor"], "queue": f["queue"], "flags_json": json.dumps(f["flags"]), "work_status": f.get("work_status") or "New",
               "confirmation_number": f.get("confirmation_number") or "", "notes": f.get("notes") or "",
               "source_row_json": json.dumps(f["source_row"]), "created_at": now, "updated_at": now}
        if f"line:{f['id']}" in edited and f["id"] in saved:
            for k in ("work_status", "confirmation_number", "notes", "updated_at"):
                row[k] = saved[f["id"]][k]
        lines.append(row)
    cases = []
    for c in sheet["cases"]:
        row = {**c, "updated_at": now}
        if f"rf:{c['order_number']}" in edited and c["order_number"] in saved_cases:
            for k in ("review_status", "reviewer_notes", "resolution_date", "updated_at"):
                row[k] = saved_cases[c["order_number"]][k]
        cases.append(row)
    return lines, cases


def _lines() -> list[dict[str, Any]]:
    sheet, _sheet_info = live.orders_sheet()
    with get_db() as db:
        try:
            if sheet:
                # The team's Orders sheet is the source of truth (as on the old Dispatch Board); nothing here is written back to it.
                lines, risks = _sheet_rows(sheet, db)
                known = set()
            else:
                lines = [dict(r) for r in db.execute("SELECT * FROM dispatch_order_lines")]
                risks = [dict(r) for r in db.execute("SELECT * FROM dispatch_risk_cases")]
                known = {r[0] for r in db.execute("SELECT source_key FROM dispatch_order_lines")}
        except Exception:  # tables not created yet on this computer
            return []
    if not sheet:
        # No sheet: today's lines straight from ShipStation show as new (saved the moment someone works on one).
        fresh, _info = live.shipstation_lines()
        lines += [_as_row(f) for f in fresh if f["source_key"] not in known]
    out = []
    for ln in lines:
        flags = json.loads(ln.get("flags_json") or "[]")
        try:
            source = json.loads(ln.get("source_row_json") or "{}")
        except ValueError:
            source = {}
        station = _station(ln["queue"], flags, ln["sku"])
        style, colour, size = _parse_sku(ln["sku"])
        channel = ""
        for fld in source.get("fields", []) if isinstance(source, dict) else []:
            if fld.get("key") == "channel":
                channel = str(fld.get("value") or "")
        out.append({
            "id": f"line:{ln['id']}", "db_id": ln["id"], "kind": "line", "station": station,
            "step": _step(station, ln["work_status"]), "order": ln["order_number"], "date": ln["order_date"][:10],
            "store": _store_key(ln["store"], station), "channel": channel, "vendor": ln["vendor"],
            "sku": ln["sku"], "style": style, "colour": colour, "size": size,
            "qty": ln["quantity"], "value": round(ln["price_cents"] * ln["quantity"] / 100, 2),
            "rack": _rack(flags, source), "conf": ln["confirmation_number"], "customer": ln["customer_name"],
            "notes": ln["notes"] if ln["notes"] != ln["confirmation_number"] else "",
            "next_day": "NEXT DAY" in [f.upper() for f in flags],
            "exchange": "EXC" in ln["order_number"].upper(),
            "updated": ln["updated_at"], "item": ln["item_name"],
        })
    for rk in risks:
        out.append({
            "id": f"rf:{rk['order_number']}", "db_id": rk["order_number"], "kind": "rf", "station": "rf",
            "step": _rf_step(rk["review_status"], rk["rf_status"]), "order": rk["order_number"],
            "date": (rk["date_flagged"] or "")[:10], "store": "tdo", "channel": "", "vendor": "",
            "sku": "", "style": "", "colour": "", "size": "", "qty": None, "value": rk["order_value"] or None,
            "rack": "", "conf": "", "customer": rk["customer"], "notes": rk["reviewer_notes"],
            "risk": rk["risk_level"], "reason": rk["reason"], "signs": rk["warning_signs"],
            "review_action": rk["review_action"], "call": rk["rf_status"], "follow_up": rk["follow_up"],
            "next_day": False, "exchange": False, "updated": rk["updated_at"], "item": "",
        })
    return out


def _age(d: str, today: date) -> int | None:
    try:
        return max(0, (today - date.fromisoformat(d)).days)
    except ValueError:
        return None


# ── What needs doing ────────────────────────────────────────────────────

def _findings(rec: dict[str, Any], age: int | None) -> list[dict[str, Any]]:
    st, step, out = rec["station"], rec["step"], []
    old = age is not None and age >= 1

    def add(key: str, sev: str, label: str, explain: str, fix: list[str]) -> None:
        out.append({"key": key, "severity": sev, "label": label, "explain": explain, "fix": fix})

    if st == "pickup":
        if step == "Call vendor":
            add("not-ordered", "problem" if old else "attention", "Not ordered from the vendor yet",
                f"Order {rec['order']} came in {age} day{'s' if age != 1 else ''} ago and nobody has ordered it from {rec['vendor'] or 'the vendor'}." if old else "New today: order it from the vendor.",
                [f"Order {rec['sku']} × {rec['qty']} from {rec['vendor'] or 'the vendor'} (website, email or phone).",
                 "Set the step to Ordered, then Confirmed with the confirmation number.",
                 "If the vendor is out of stock, set Vendor OOS so Customer Service can offer an alternative."])
        elif step == "Ordered" and not rec["conf"]:
            add("no-conf", "attention", "Waiting for the vendor's confirmation",
                "Ordered but no confirmation number yet.",
                ["Check the vendor's email or portal for the confirmation.", "Type the conf # and set the step to Confirmed."])
        elif step == "Confirmed" and age is not None and age >= 5:
            add("slow-vendor", "attention", "Confirmed but not picked up",
                f"Confirmed and still not picked up after {age} days.",
                ["Call the vendor for the ship or pickup date.", "Tell Customer Service if the customer should hear about a delay."])
    elif st in ("warehouse", "sale", "wholesale", "review"):
        if st == "review" and step == "To check":
            add("missing-info", "problem", "Missing SKU or vendor",
                "The import couldn't tell where this item comes from.",
                ["Look up the order in Shopify and fill in the SKU and vendor.", "Move it to the right station."])
        elif step in ("To pick",) and old and not rec["next_day"]:
            add("not-picked", "problem" if age and age >= 2 else "attention", "Not picked yet",
                f"Still waiting to be picked after {age} day{'s' if age != 1 else ''}.",
                [f"Pick it from rack {rec['rack']}." if rec["rack"] else "Find the rack and pick it.",
                 "Set the step to Picked, or Out of stock if it isn't there."])
    if step in OOS:
        add("oos", "problem", "Out of stock: customer needs to hear",
            "The item can't be supplied. The customer is waiting.",
            ["Find an alternative (same style other colour/size, or a similar style).",
             "Customer Service contacts the customer: alternative, wait, or refund.",
             "Note what was agreed here."])
    if st == "rf" and step in ("Pending review", "Under review"):
        add("rf-review", "problem" if old else "attention", "RF hold waiting for a decision",
            (rec.get("reason") or "Flagged as risky.") + (f" Waiting {age} days." if old else ""),
            [rec.get("review_action") or "Review the customer's history and the warning signs.",
             "Call the customer if needed and note the outcome.",
             "Set Cleared to ship, or Cancelled."])
    if rec["exchange"] and step not in DONE:
        add("exchange", "attention", "Exchange order", "This line is an exchange; check the original order before shipping.",
            ["Open the original order and confirm the return was received."])
    return out


def _health(rec: dict[str, Any], findings: list[dict[str, Any]]) -> str:
    if any(f["severity"] == "problem" for f in findings):
        return "problem"
    if findings:
        return "attention"
    if rec["step"] == "Cancelled":
        return "idle"
    return "good"


def _review(rec: dict[str, Any], findings: list[dict[str, Any]], age: int | None) -> dict[str, Any]:
    if rec["step"] in DONE:
        return {"verdict": "Done", "tone": "good", "good": [f"{rec['step']}."], "wrong": [], "next": ""}
    if rec["step"] == "Cancelled":
        return {"verdict": "Cancelled", "tone": "idle", "good": [], "wrong": [], "next": ""}
    top = findings[0] if findings else None
    return {
        "verdict": top["label"] if top else rec["step"],
        "tone": "problem" if top and top["severity"] == "problem" else "attention" if top else "good",
        "good": [x for x in [f"Conf # {rec['conf']}" if rec["conf"] else ""] if x],
        "wrong": [f["explain"] for f in findings[:2]],
        "next": top["fix"][0] if top else "",
    }


WORK_LISTS = [
    ("call_vendor", "Call vendors", "Pickups nobody has ordered yet", "red", lambda r: r["station"] == "pickup" and r["step"] == "Call vendor"),
    ("waiting_vendor", "Waiting on vendors", "Ordered or confirmed, not picked up", "amber", lambda r: r["station"] == "pickup" and r["step"] in ("Ordered", "Confirmed")),
    ("to_pick", "To pick", "In our warehouse, not picked yet", "indigo", lambda r: r["station"] in ("warehouse", "sale", "wholesale", "review") and r["step"] in ("To pick", "To check")),
    ("out_of_stock", "Out of stock", "Customer needs an alternative or refund", "slate", lambda r: r["step"] in OOS),
    ("rf_review", "RF holds to review", "Risky orders waiting for a decision", "emerald", lambda r: r["station"] == "rf" and r["step"] in ("Pending review", "Under review")),
]


def load(q: str = "", store_key: str = "", status: str = "", group: str = "", vendor: str = "", sort: str = "age",
         desc: bool = True, offset: int = 0, limit: int = 100, focus: str = "", sample: bool = False, **_: Any) -> dict[str, Any]:
    recs = _lines()
    # With sample numbers on, move the dates so the newest order is today (the data here stops on the day it was copied).
    today = date.today()
    shift = 0
    if sample:
        newest = max((r["date"] for r in recs if r["date"]), default="")
        if newest:
            shift = (today - date.fromisoformat(newest)).days
    meta_all = store.all_meta(PAGE)
    items = []
    for rec in recs:
        if shift and rec["date"]:
            rec["date"] = (date.fromisoformat(rec["date"]) + timedelta(days=shift)).isoformat()
        age = _age(rec["date"], today)
        findings = _findings(rec, age)
        dismissed = (meta_all.get(rec["id"]) or {}).get("dismissed", {})
        live = [f for f in findings if f["key"] not in dismissed]
        items.append((rec, age, findings, _health(rec, live)))

    ql = q.strip().lower()

    def keep(it: tuple) -> bool:
        rec = it[0]
        if ql and not any(ql in str(rec.get(k) or "").lower() for k in ("order", "sku", "vendor", "customer", "conf", "notes")):
            return False
        if store_key and rec["store"] != store_key:
            return False
        if vendor and rec["vendor"] != vendor:
            return False
        if group and rec["station"] != group:
            return False
        return True

    scoped = [it for it in items if keep(it)]
    lists, chosen = [], None
    for key, label, hint, tone, test in WORK_LISTS:
        hits = [it for it in scoped if test(it[0])]
        lists.append({"key": key, "label": label, "hint": hint, "tone": tone, "count": len(hits),
                      "value": round(sum((it[0]["value"] or 0) for it in hits)), "value_label": "in orders"})
        if focus == key:
            chosen = hits
    if chosen is not None:
        scoped = chosen
    counts = {h: sum(1 for it in scoped if it[3] == h) for h in ("problem", "attention", "good", "idle")}
    if status:
        scoped = [it for it in scoped if it[3] == status]

    rank = {"problem": 3, "attention": 2, "good": 1, "idle": 0}

    def sort_key(it: tuple) -> Any:
        rec, age, _f, health = it
        if sort == "_health":
            return rank[health]
        if sort == "age":
            return (rank[health], age or 0)
        if sort == "name":
            return rec["sku"] or rec["order"]
        v = _fields(rec, age).get(sort)
        return v

    with_val = [it for it in scoped if sort_key(it) not in (None, "")]
    without = [it for it in scoped if sort_key(it) in (None, "")]
    try:
        with_val.sort(key=sort_key, reverse=desc)
    except TypeError:
        with_val.sort(key=lambda it: str(sort_key(it)), reverse=desc)
    ordered = with_val + without
    total = len(ordered)

    by_order: dict[str, list[dict[str, Any]]] = {}
    for rec, *_ in items:
        by_order.setdefault(rec["order"], []).append(rec)

    rows = []
    for rec, age, findings, _h in ordered[offset: offset + limit]:
        dismissed = (meta_all.get(rec["id"]) or {}).get("dismissed", {})
        r = row(rec["id"], _fields(rec, age), group=rec["station"],
                title=rec["sku"] or f"Order {rec['order']}",
                subtitle=" · ".join(x for x in [rec["vendor"] or rec.get("customer") or "", f"#{rec['order']}"] if x),
                findings=findings, review=_review(rec, [f for f in findings if f["key"] not in dismissed], age))
        r["detail"] = {
            "order": {
                "kind": rec["kind"], "station": rec["station"], "steps": STEPS[rec["station"]], "step": rec["step"],
                "style": rec["style"], "colour": rec["colour"], "size": rec["size"], "channel": rec["channel"],
                "item": rec["item"], "reason": rec.get("reason", ""), "signs": rec.get("signs", ""),
                "review_action": rec.get("review_action", ""), "call": rec.get("call", ""), "follow_up": rec.get("follow_up", ""),
                "updated": rec["updated"],
                "lines": [{"id": o["id"], "sku": o["sku"] or "RF hold", "station": STATION_LABEL[o["station"]], "step": o["step"],
                           "vendor": o["vendor"], "qty": o["qty"], "value": o["value"]}
                          for o in by_order.get(rec["order"], [])],
            },
        }
        rows.append(r)

    vendor_counts: dict[str, int] = {}
    for rec, *_ in items:
        if rec["vendor"]:
            vendor_counts[rec["vendor"]] = vendor_counts.get(rec["vendor"], 0) + 1
    station_counts = {k: sum(1 for it in items if it[0]["station"] == k) for k, _ in STATIONS}
    open_items = [it for it in scoped if it[0]["step"] not in DONE and it[0]["step"] != "Cancelled"]

    # Today's pick sheet: every line still to pick, by station and rack (for printing).
    pick_sheet = []
    for key in ("warehouse", "sale", "wholesale", "review"):
        lines = sorted((it[0] for it in items if it[0]["station"] == key and it[0]["step"] in ("To pick", "To check")),
                       key=lambda r: (int(r["rack"]) if r["rack"].isdigit() else 10**9, r["sku"]))
        if lines:
            pick_sheet.append({"station": STATION_LABEL[key], "lines": [
                {"sku": r["sku"], "rack": r["rack"], "qty": r["qty"], "order": r["order"], "store": r["store"].upper(), "notes": r["notes"]} for r in lines]})
    pickup_sheet = sorted(({"vendor": it[0]["vendor"], "sku": it[0]["sku"], "qty": it[0]["qty"], "order": it[0]["order"], "step": it[0]["step"], "conf": it[0]["conf"]}
                           for it in items if it[0]["station"] == "pickup" and it[0]["step"] in ("Call vendor", "Ordered", "Confirmed")),
                          key=lambda x: (x["vendor"], x["sku"]))

    return {
        "fields": [f.to_dict() for f in FIELDS],
        "rows": rows,
        "meta": {
            "total": total, "offset": offset, "limit": limit, "server": True,
            "health_counts": counts,
            "totals": {
                "open": len(open_items),
                "orders": len({it[0]["order"] for it in open_items}),
                "pickups": sum(1 for it in open_items if it[0]["station"] == "pickup"),
                "to_pick": sum(1 for it in open_items if it[0]["station"] in ("warehouse", "sale", "wholesale", "review")),
                "rf": sum(1 for it in open_items if it[0]["station"] == "rf"),
                "value": round(sum((it[0]["value"] or 0) for it in open_items if it[0]["kind"] == "line")),
            },
            "stores": [label for _, label in STORES],
            "store_keys": {label: k for k, label in STORES},
            "groups": [{"key": k, "label": f"{label} ({station_counts[k]})"} for k, label in STATIONS if station_counts.get(k)],
            "vendors": sorted(vendor_counts.items(), key=lambda kv: -kv[1])[:200],
            "lists": lists,
            "steps": STEPS,
            "pick_sheet": pick_sheet,
            "pickup_sheet": pickup_sheet,
            "data_through": max((it[0]["date"] for it in items if it[0]["date"]), default=None),
            "supports_sample": True,
            "sample": sample,
        },
    }


def _fields(rec: dict[str, Any], age: int | None) -> dict[str, Any]:
    return {
        "name": rec["sku"] or f"Order {rec['order']}",
        "order": rec["order"],
        "station": STATION_LABEL[rec["station"]],
        "step": rec["step"],
        "store": rec["store"].upper() if rec["store"] != "other" else "Other",
        "vendor": rec["vendor"],
        "qty": rec["qty"],
        "value": rec["value"],
        "rack": rec["rack"],
        "conf": rec["conf"],
        "customer": rec["customer"],
        "risk": rec.get("risk", ""),
        "notes": rec["notes"],
        "ordered": rec["date"] or None,
        "age": age,
    }


# ── Write (local database only) ─────────────────────────────────────────

def _mark_edited(db: Any, key: str, now: str) -> None:
    """Remember that someone changed this line or case here, so the sheet's own values don't overwrite it."""
    db.execute("CREATE TABLE IF NOT EXISTS v2_orders_edits (key TEXT PRIMARY KEY, at TEXT NOT NULL)")
    db.execute("INSERT INTO v2_orders_edits(key, at) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET at=excluded.at", (key, now))


def _save_live_case(db: Any, order: str) -> None:
    """A risk case that so far only exists in the sheet is saved when someone first works on it."""
    if db.execute("SELECT 1 FROM dispatch_risk_cases WHERE order_number=?", (order,)).fetchone():
        return
    sheet = live.orders_sheet()[0]
    c = next((x for x in (sheet["cases"] if sheet else []) if x["order_number"] == order), None)
    if not c:
        return
    db.execute(
        """INSERT INTO dispatch_risk_cases
           (order_number,date_flagged,customer,risk_level,reason,warning_signs,review_action,order_value,review_status,reviewer_notes,
            resolution_date,rf_status,follow_up,sheet_row_number,sources_json,riskey_fields_json,rf_hold_fields_json,updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (c["order_number"], c["date_flagged"], c["customer"], c["risk_level"], c["reason"], c["warning_signs"], c["review_action"],
         c["order_value"], c["review_status"], c["reviewer_notes"], c["resolution_date"], c["rf_status"], c["follow_up"],
         c.get("sheet_row_number", 0), json.dumps(sorted(set(c["sources"]))), json.dumps(c["riskey_fields"]), json.dumps(c["rf_hold_fields"]),
         datetime.now(timezone.utc).isoformat()))


def _save_live_line(db: Any, key: str) -> Any:
    """A line that so far only exists live in ShipStation gets saved when someone first works on it."""
    sheet = live.orders_sheet()[0]
    f = next((x for x in (sheet["order_lines"] if sheet else live.shipstation_lines()[0]) if x["id"] == key), None)
    if not f:
        return None
    r = _as_row(f)
    if sheet:
        r["work_status"], r["confirmation_number"], r["notes"] = f.get("work_status") or "New", f.get("confirmation_number") or "", f.get("notes") or ""
    if not db.execute("SELECT 1 FROM dispatch_import_batches WHERE id='v2_live'").fetchone():
        db.execute("INSERT INTO dispatch_import_batches VALUES(?,?,?,?,?,?,?,?,?)",
                   ("v2_live", "v2_live", "ShipStation live", "committed", 0, 0, 0, "v2", r["created_at"]))
    db.execute(
        """INSERT INTO dispatch_order_lines
           (id,source_key,import_id,order_number,item_id,order_date,store,customer_name,customer_email,item_name,sku,quantity,
            price_cents,vendor,queue,flags_json,source_row_json,created_at,updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(source_key) DO NOTHING""",
        (r["id"], r["source_key"], "v2_live", r["order_number"], f.get("item_id") or "", r["order_date"], r["store"], r["customer_name"],
         r["customer_email"], r["item_name"], r["sku"], r["quantity"], r["price_cents"], r["vendor"], r["queue"], r["flags_json"],
         r["source_row_json"], r["created_at"], r["updated_at"]))
    db.execute("UPDATE dispatch_order_lines SET work_status=?, confirmation_number=?, notes=? WHERE id=? AND import_id='v2_live'",
               (r["work_status"], r["confirmation_number"], r["notes"], key))
    return db.execute("SELECT * FROM dispatch_order_lines WHERE id=?", (key,)).fetchone()


def update(row_id: str, changes: dict[str, Any], user: dict | None = None) -> dict[str, Any]:
    """Move a line to another step, or change its conf # or notes."""
    actor = f"user:{(user or {}).get('id', '')}"
    now = datetime.now(timezone.utc).isoformat()
    kind, _, key = row_id.partition(":")
    step = changes.get("step")
    with get_db(write=True) as db:
        if kind == "line":
            cur = db.execute("SELECT * FROM dispatch_order_lines WHERE id=?", (key,)).fetchone()
            if not cur:
                cur = _save_live_line(db, key)
            if not cur:
                raise ValueError("Line not found")
            sets: dict[str, Any] = {}
            if step is not None:
                if step not in _TO_DB:
                    raise ValueError("Unknown step")
                sets["work_status"] = _TO_DB[step]
            if "conf" in changes:
                sets["confirmation_number"] = str(changes["conf"] or "")[:200]
                if sets["confirmation_number"] and step is None and cur["work_status"] in ("New", "Ordered"):
                    sets["work_status"] = "Confirmed"
            if "notes" in changes:
                sets["notes"] = str(changes["notes"] or "")[:2000]
            if sets:
                _mark_edited(db, f"line:{key}", now)
                db.execute(f"UPDATE dispatch_order_lines SET {','.join(k + '=?' for k in sets)},updated_at=? WHERE id=?", (*sets.values(), now, key))
                db.execute("INSERT INTO dispatch_order_events(line_id,action,actor,changes_json,created_at) VALUES(?,?,?,?,?)",
                           (key, "work_updated", actor, json.dumps(sets), now))
        elif kind == "rf":
            sets = {}
            if step is not None:
                if step not in STEPS["rf"]:
                    raise ValueError("Unknown step")
                sets["review_status"] = step
                if step in ("Resolved", "Cleared to ship", "Cancelled"):
                    sets["resolution_date"] = date.today().isoformat()
            if "notes" in changes:
                sets["reviewer_notes"] = str(changes["notes"] or "")[:2000]
            if sets:
                _save_live_case(db, key)
                _mark_edited(db, f"rf:{key}", now)
                db.execute(f"UPDATE dispatch_risk_cases SET {','.join(k + '=?' for k in sets)},updated_at=? WHERE order_number=?", (*sets.values(), now, key))
        else:
            raise ValueError("Unknown row")
    return {"ok": True}


# Frank's rule: NY styles are in our warehouse. Until the NY styles list is in the
# dashboard, our own brands count as stocked; the page's look can list more
# ("stockedVendors"). D- and S- styles are never stocked.
DEFAULT_STOCKED = ["The Dress Outlet", "KOS Couture"]


def _stocked() -> set[str]:
    look = store.get_workspace(f"{PAGE}:look", None) or {}
    return {v.casefold() for v in (look.get("stockedVendors") or DEFAULT_STOCKED)}


def _is_stocked(sku: str, vendor: str, stocked: set[str]) -> bool:
    return bool(vendor) and vendor.casefold() in stocked and not sku.upper().startswith(("D-", "D/", "S-"))


def create(data: dict[str, Any], user: dict | None = None) -> dict[str, Any]:
    """Add one line by hand, or import a CSV (Shopify / ShipStation export)."""
    from services import dispatch_board_service as dispatch

    actor = f"user:{(user or {}).get('id', '')}"
    if data.get("csv_b64"):
        payload = base64.b64decode(data["csv_b64"])
        name = str(data.get("filename") or "orders.csv")[:200]
        try:
            stocked = _stocked()
            if data.get("commit"):
                res = dispatch.commit_import(payload, name, actor)
                if not res.get("duplicate"):
                    with get_db(write=True) as db:
                        for ln in db.execute("SELECT id, sku, vendor FROM dispatch_order_lines WHERE import_id=? AND queue='pickup'", (res["id"],)).fetchall():
                            if _is_stocked(ln["sku"], ln["vendor"], stocked):
                                db.execute("UPDATE dispatch_order_lines SET queue='picklist', flags_json=? WHERE id=?",
                                           (json.dumps(["SALE ITEMS / NUMEROS" if ln["sku"].startswith("#") else "WAREHOUSE"]), ln["id"]))
                return {"ok": True, "duplicate": res.get("duplicate", False), "added": res.get("inserted_rows", 0), "skipped": res.get("skipped_rows", 0)}
            prev = dispatch.preview_import(payload, name)
        except dispatch.DispatchImportError as e:
            raise ValueError(str(e)) from e
        summary = dict(prev["summary"])
        moved = sum(1 for ln in prev["lines"] if ln["queue"] == "pickup" and _is_stocked(ln["sku"], ln["vendor"], stocked))
        summary["pickup"] -= moved
        summary["picklist"] += moved
        return {"ok": True, "preview": summary, "lines": prev["lines"][:50]}

    sku = str(data.get("sku") or "").strip()
    order = str(data.get("order") or "").strip()
    if not sku or not order:
        raise ValueError("SKU and order number are needed")
    station = data.get("station") or "pickup"
    if station not in ("pickup", "warehouse", "sale", "wholesale"):
        raise ValueError("Unknown station")
    qty = max(1, min(int(data.get("qty") or 1), 99))
    price = float(data.get("price") or 0)
    store_name = str(data.get("store") or "TDO").upper()[:20]
    now = datetime.now(timezone.utc).isoformat()
    line_id = "v2_" + uuid4().hex
    flags = [] if station == "pickup" else [{"warehouse": "WAREHOUSE", "sale": "SALE ITEMS / NUMEROS", "wholesale": "WHOLESALE"}[station]]
    rack = str(data.get("rack") or "").strip()
    if rack:
        flags.append(f"rack_{rack}")
    with get_db(write=True) as db:
        batch = db.execute("SELECT id FROM dispatch_import_batches WHERE id='v2_manual'").fetchone()
        if not batch:
            db.execute("INSERT INTO dispatch_import_batches VALUES(?,?,?,?,?,?,?,?,?)",
                       ("v2_manual", "v2_manual", "Added by hand (new dashboard)", "committed", 0, 0, 0, actor, now))
        db.execute(
            """INSERT INTO dispatch_order_lines
               (id,source_key,import_id,order_number,item_id,order_date,store,customer_name,customer_email,item_name,sku,
                quantity,price_cents,vendor,queue,flags_json,notes,source_row_json,created_at,updated_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (line_id, line_id, "v2_manual", order, "", date.today().isoformat(), store_name, str(data.get("customer") or "")[:120], "",
             sku, sku, qty, int(round(price * 100)), str(data.get("vendor") or "")[:120],
             "pickup" if station == "pickup" else "picklist", json.dumps(flags), str(data.get("notes") or "")[:2000],
             json.dumps({"manual": True}), now, now))
        db.execute("INSERT INTO dispatch_order_events(line_id,action,actor,changes_json,created_at) VALUES(?,?,?,?,?)",
                   (line_id, "created", actor, "{}", now))
    return {"ok": True, "id": f"line:{line_id}"}


SOURCE = Source(key=PAGE, section="order_management", load=load, extra={"update": update, "create": create})
