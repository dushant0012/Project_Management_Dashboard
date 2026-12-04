"""Products: one row per style, every store side by side, audited.

Reads the Products dashboard table in data.db (`dashboard`: one row per style
and vendor copy, with each store's status, price, compare-at and links, plus
inventory, page views and units sold). A style that exists in several stores
has a merged "Master Products" row; that one wins over the per-store copies.

The catalogue is large (~34,000 styles), so this source filters, sorts and
pages on the server. The audit checks run here too, so "Problem" filters and
counts cover the whole catalogue, not just the page on screen.
"""

from __future__ import annotations

import sqlite3
import zlib
import threading
import time
from typing import Any

from config import settings
from v2 import live, store
from v2.sources import product_speed
from v2.contract import Field, Source, row

PAGE = "products"
STORES = [("tdo", "TDO"), ("wdo", "WDO"), ("kos", "KOS"), ("im", "IA"), ("faire", "Faire")]
WHOLESALE = ("wdo", "kos", "im")
MASTER_VENDOR = "Master Products"

FIELDS = [
    Field("image", "Photo", "image"),
    Field("name", "Style"),
    Field("vendor", "Vendor", "status"),
    *[Field(f"{k}_status", label, "status", description=f"Status on {label}") for k, label in STORES],
    Field("tdo_price", "TDO price", "currency"),
    Field("tdo_compare_at", "Compare at", "currency"),
    Field("discount", "Discount", "percent", description="How far the TDO price is below compare-at."),
    Field("wdo_price", "WDO price", "currency"),
    Field("kos_price", "KOS price", "currency"),
    Field("im_price", "IA price", "currency"),
    Field("faire_price", "Faire price", "currency"),
    Field("wholesale_price", "Wholesale", "currency", description="Wholesale price (WDO, else KOS or IA)."),
    Field("cost", "Cost", "currency", description="What we pay per unit."),
    Field("retail_x", "Retail ×", "number", description="TDO price ÷ cost."),
    Field("wholesale_x", "Wholesale ×", "number", description="Wholesale price ÷ cost."),
    Field("inventory", "Stock", "number", "sum"),
    Field("days_left", "Days of stock", "number", description="Stock ÷ units sold per day in the last 30 days."),
    Field("revenue", "Est. sales", "currency", "sum", description="Units sold × TDO price in the chosen window."),
    Field("sold", "Sold", "number", "sum", description="Units sold on all channels in the chosen window."),
    Field("views", "Views", "number", "sum", description="Product page views in the chosen window."),
    Field("conversion", "Conversion", "percent", description="Units sold ÷ page views in the chosen window."),
    Field("return_rate", "Returns", "percent", description="Return rate in the chosen window."),
    Field("top_color", "Top colour"),
    Field("top_size", "Top size"),
    Field("label", "Google label", "status"),
    Field("created", "Listed", "date"),
    Field("live_stores", "Live on", "number", description="How many stores have it active."),
    Field("age", "Days listed", "number", description="Days since it was first listed."),
    Field("per_week", "Per week", "number", description="Units sold a week, all channels. Since it was listed if it's under 30 days old, else the last 30 days."),
    Field("speed_x", "Speed for its age", "number", description="Option A. Its weekly pace ÷ the normal pace of a selling style of the same age. 2 = twice as fast as normal for its age."),
    Field("pull", "Sales per 100 views", "number", description="Option B. Of every 100 people who saw it in 30 days, how many bought."),
    Field("pull_x", "Pull", "number", description="Option B. Sales per 100 views ÷ the store's usual. High with few views = it sells without promotion."),
    Field("fast", "Fast", "status", description="New and fast · Sells without promotion · Speeding up."),
    Field("slow", "Slow", "status", description="In stock 60+ days and not moving, or more than 26 weeks of stock at this pace."),
    Field("cover", "Weeks of stock", "number", description="Stock ÷ units sold a week."),
    Field("returns_flag", "Return problem", "status", description="30% or more of what sold in 90 days came back."),
    Field("todo", "What to do", description="Reorder, promote, lower the price, get it seen, or stop promoting."),
]

# ── Load + cache the catalogue ──────────────────────────────────────────

_cache: dict[str, Any] = {"at": 0.0, "rows": []}
_lock = threading.Lock()
_TTL = 120  # seconds


def _num(v: Any) -> float | None:
    try:
        f = float(v)
        return f if f == f else None
    except (TypeError, ValueError):
        return None


def _status(v: Any) -> str:
    s = str(v or "").strip().lower()
    return "" if s in ("", "none", "null") else s


_SHOPIFY = {"tdo": "TDO", "wdo": "WDO", "kos": "KOS", "im": "IA"}
live_info: dict[str, Any] = {}


def _apply_live(records: list[dict[str, Any]]) -> None:
    """Status, price and compare-at straight from Shopify for products changed in the last days."""
    by_id: dict[tuple[str, str], dict[str, Any]] = {}
    for rec in records:
        for k, s in rec["stores"].items():
            if k in _SHOPIFY and s["id"]:
                by_id[(k, s["id"])] = s
    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(max_workers=4) as pool:
        results = dict(zip(_SHOPIFY, pool.map(lambda n: live.shopify_products_changed(n), _SHOPIFY.values())))
    for k in _SHOPIFY:
        changed, info = results[k]
        live_info[k] = info
        for pid, new in changed.items():
            s = by_id.get((k, pid))
            if not s:
                continue
            if new["status"]:
                s["status"] = new["status"]
            if new["price"] is not None:
                s["price"] = new["price"]
            s["compare_at"] = new["compare_at"]
    # Stock: the sum of each store's live stock; a style keeps its stored number unless every store it's in answered.
    with ThreadPoolExecutor(max_workers=4) as pool:
        stock = dict(zip(_SHOPIFY, pool.map(lambda n: live.shopify_stock(n), _SHOPIFY.values())))
    for k, (_st, info) in stock.items():
        live_info[f"{k}_stock"] = info
    for rec in records:
        ids = [(k, s["id"]) for k, s in rec["stores"].items() if k in _SHOPIFY and s["id"]]
        if ids and all(stock[k][1].get("live") and i in stock[k][0] for k, i in ids):
            rec["stored_inventory"] = rec["inventory"]
            rec["inventory"] = sum(stock[k][0][i] for k, i in ids)
    # Units sold in the last 30 days: live from Shopify for styles sold only through stores that report it (IA can't yet).
    with ThreadPoolExecutor(max_workers=3) as pool:
        names = [n for n in _SHOPIFY if n != "im"]
        units = dict(zip(names, pool.map(lambda n: live.shopify_units_sold(_SHOPIFY[n]), names)))
    for k, (_u, info) in units.items():
        live_info[f"{k}_units"] = info
    if all(i.get("live") for _u, i in units.values()):
        for rec in records:
            ids = [(k, s["id"]) for k, s in rec["stores"].items() if k in _SHOPIFY and s["id"]]
            if ids and all(k in units for k, _ in ids):
                rec["sold"][30] = max(0, sum(units[k][0].get(i, 0) for k, i in ids))  # net of returns can dip below 0


def _catalogue() -> list[dict[str, Any]]:
    """All styles, one merged record each (cached briefly)."""
    with _lock:
        if time.time() - _cache["at"] < _TTL and _cache["rows"]:
            return _cache["rows"]
        conn = sqlite3.connect(f"file:{settings.DATA_DB_PATH}?mode=ro", uri=True, timeout=10)
        conn.row_factory = sqlite3.Row
        try:
            raw = conn.execute("SELECT * FROM dashboard").fetchall()
        finally:
            conn.close()
        best: dict[str, sqlite3.Row] = {}
        brand: dict[str, str] = {}
        for r in raw:
            style = str(r["style"] or "").strip()
            if not style:
                continue
            # The merged row says "Master Products"; the real brand comes from a store copy.
            v = (r["vendor"] or "").strip()
            if v and v != MASTER_VENDOR and (style not in brand or v == "The Dress Outlet"):
                brand[style] = v  # our own styles read "The Dress Outlet", not the wholesale store's name
            cur = best.get(style)
            # The merged Master Products row wins; otherwise the copy that's live on more stores.
            def score(x: sqlite3.Row) -> tuple[int, int]:
                live = sum(1 for k, _ in STORES if _status(x[f"{k}_status"]) in ("active", "published"))
                return (1 if x["vendor"] == MASTER_VENDOR else 0, live)
            if cur is None or score(r) > score(cur):
                best[style] = r
        records = [_record(r, brand.get(str(r["style"]).strip(), "")) for r in best.values()]
        _apply_live(records)
        # How fast each style sells for its age and its views (see product_speed.py).
        is_live = lambda x: any(_live(st) for st in x["stores"].values())  # noqa: E731
        n = product_speed.norms(records, is_live)
        for rec in records:
            rec["speed"] = product_speed.speed(rec, n, is_live(rec))
        _cache.update(at=time.time(), rows=records, norms=n)
        return records


def _record(r: sqlite3.Row, brand: str) -> dict[str, Any]:
    style = str(r["style"]).strip()
    vendor = r["vendor"] or ""
    if vendor == MASTER_VENDOR:
        vendor = brand
    rec: dict[str, Any] = {
        "style": style,
        "vendor": vendor,
        "image": r["image_url"] or "",
        "tags": r["tags"] or "",
        "label": r["google_shopping_label_0"] or "",
        "inventory": int(r["total_inventory"] or 0),
        "sold": {30: int(r["units_sold_30d"] or 0), 60: int(r["units_sold_60d"] or 0), 90: int(r["units_sold_90d"] or 0), 365: int(r["sold_12"] or 0)},
        "views": {30: int(r["pageviews_30d"] or 0), 60: int(r["pageviews_60d"] or 0), 90: int(r["pageviews_90d"] or 0), 365: int(r["view_12mnd"] or 0)},
        "returns": {30: _num(r["return_rate_30d"]), 60: _num(r["return_rate_60d"]), 90: _num(r["return_rate_90d"]), 365: None},
        "top_color": r["most_sold_color"] or "",
        "top_size": r["most_sold_size"] or "",
        "created": (r["created_at"] or "")[:10] or None,
        "notes": r["notes"] or "",
        "stores": {},
    }
    for k, label in STORES:
        status = _status(r[f"{k}_status"])
        rec["stores"][k] = {
            "label": label,
            "status": status,
            "price": _num(r[f"{k}_price"]),
            "compare_at": _num(r[f"{k}_compare_at"]),
            "admin": r[f"{k}_admin_link"] or "",
            "url": r[f"{k}_store_link"] or "",
            "id": str(r[f"{k}_product_id"] or ""),
        }
    return rec


# ── Audit checks ────────────────────────────────────────────────────────

def _live(s: dict[str, Any]) -> bool:
    return s["status"] in ("active", "published")


def _findings(rec: dict[str, Any], w: int = 30) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    units, views = rec["sold"][w], rec["views"][w]
    span = "12 months" if w == 365 else f"{w} days"
    st = rec["stores"]

    def add(key: str, label: str, severity: str, message: str, fix: list[str]) -> None:
        out.append({"key": key, "label": label, "severity": severity, "message": message, "source": "", "fix": fix})

    zero = [s["label"] for s in st.values() if _live(s) and s["price"] is not None and s["price"] <= 0]
    if zero:
        add("price-zero", "Price is $0", "problem", f"Live with a $0 price on {', '.join(zero)}.",
            ["Set the right price in each store", "Check the variant prices, not just the first one"])

    tdo = st["tdo"]
    if _live(tdo) and tdo["price"] and (tdo["compare_at"] is None or tdo["compare_at"] <= tdo["price"]):
        add("compare-at", "No sale price shown", "attention",
            f"TDO price ${tdo['price']:,.2f} has {'no compare-at price' if tdo['compare_at'] is None else 'a compare-at that is not higher'}, so no discount shows.",
            ["Set compare-at above the price (our usual is about 2× the price)"])

    wholesale = {k: st[k]["price"] for k in WHOLESALE if _live(st[k]) and st[k]["price"]}
    if len(set(round(p, 2) for p in wholesale.values())) > 1:
        detail = ", ".join(f"{st[k]['label']} ${p:,.2f}" for k, p in wholesale.items())
        add("wholesale-mismatch", "Wholesale prices differ", "attention", f"{detail}. Wholesale stores should match.",
            ["Pick the right wholesale price", "Push the same price to WDO, KOS and IA"])

    if _live(tdo):
        off = [st[k]["label"] for k in WHOLESALE if st[k]["status"] in ("draft", "archived")]
        if off:
            add("not-live-wholesale", f"Not live on {', '.join(off)}", "attention",
                f"Active on TDO but {', '.join(off)} has it as draft or archived.",
                [f"Check stock and photos, then activate it on {', '.join(off)}"])

    if views >= 300 and units == 0 and _live(tdo):
        add("views-no-sales", "Views but no sales", "attention",
            f"{views:,} views in {span} and no orders.",
            ["Compare price with competitors", "Check photos, sizes in stock and the description", "Try a stronger discount or a 'Best seller' tag"])

    if rec["inventory"] <= 0 and _live(tdo) and units > 0:
        add("sold-out-selling", "Selling but no stock", "problem",
            f"Sold {units} in {span} and stock is 0.",
            ["Reorder from the vendor or mark it made-to-order", "Update stock in every store"])

    # Against its own normal: the last 30 days vs its usual month (the 60 days before, halved).
    s30, s90 = rec["sold"][30], rec["sold"][90]
    usual = (s90 - s30) / 2
    if _live(tdo) and usual >= 6 and s30 < usual * 0.5:
        add("slower-than-usual", "Selling slower than usual", "problem" if s30 < usual * 0.25 else "attention",
            f"Sold {s30} in the last 30 days; it usually sells about {usual:.0f} a month.",
            ["Check stock: are the best sizes and colours still in stock?",
             "Check the price didn't change and the listing is still live in the right collections",
             "Compare competitors' price for the same style",
             "If nothing is wrong, give it a push: email, ads or a 'Best seller' tag"])

    out.extend(product_speed.findings(rec, rec.get("speed") or {}, tdo["price"]) if rec.get("speed") else [])

    if not rec["image"] and any(_live(s) for s in st.values()):
        add("no-image", "No photo", "attention", "Live without a main photo.", ["Add the main photo in every store"])

    return out


def _review(rec: dict[str, Any], findings: list[dict[str, Any]], top_units: int, w: int = 30, cost: float | None = None) -> dict[str, Any]:
    units, views = rec["sold"][w], rec["views"][w]
    conv = units / views * 100 if views else None
    good = []
    if units:
        good.append(f"Sold {units} in the last {'12 months' if w == 365 else f'{w} days'}.")
    tdo_price = rec["stores"]["tdo"]["price"]
    if cost and tdo_price and tdo_price / cost >= 2.5:
        good.append(f"Healthy markup: {tdo_price / cost:.1f}× cost on TDO.")
    if conv and conv >= 2:
        good.append(f"{conv:.1f}% of viewers buy — strong.")
    usual = (rec["sold"][90] - rec["sold"][30]) / 2
    if usual >= 4 and rec["sold"][30] >= usual * 1.5:
        good.append(f"Picking up: {rec['sold'][30]} in 30 days vs its usual {usual:.0f} a month.")
    live = [s["label"] for s in rec["stores"].values() if _live(s)]
    if len(live) >= 3:
        good.append(f"Live on {', '.join(live)}.")
    findings = sorted(findings, key=lambda f: -_SEV[f["severity"]])  # worst first, so "next" fixes it
    wrong = [f["label"] + "." for f in findings]
    problems = any(f["severity"] == "problem" for f in findings)
    if not live:
        verdict, tone, nxt = "Not live anywhere", "neutral", "Decide: relist it or leave it off."
    elif problems:
        verdict, tone, nxt = "Fix first — it's costing sales", "bad", findings[0]["fix"][0] if findings[0]["fix"] else "Fix the problem below."
    elif units and top_units and units >= top_units:
        verdict, tone, nxt = "Best seller — protect it", "good", "Keep stock and sizes full; don't change price without checking."
    elif units and not findings:
        verdict, tone, nxt = "Selling well", "good", "Fine as is."
    elif views >= 300 and not units:
        verdict, tone, nxt = "Seen but not bought", "warn", "Check price, photos and sizes against competitors."
    elif findings:
        verdict, tone, nxt = "Needs a tidy-up", "warn", findings[0]["fix"][0] if findings[0]["fix"] else ""
    else:
        verdict, tone, nxt = "Quiet", "neutral", "Low views — check it's in the right collections."
    return {"verdict": verdict, "tone": tone, "good": good, "wrong": wrong, "next": nxt}


def _fields(rec: dict[str, Any], w: int = 30, cost: float | None = None) -> dict[str, Any]:
    st = rec["stores"]
    tdo = st["tdo"]
    units, views = rec["sold"][w], rec["views"][w]
    sp = rec.get("speed") or {}
    wholesale = next((st[k]["price"] for k in WHOLESALE if st[k]["status"] and st[k]["price"]), None)
    f: dict[str, Any] = {
        "image": rec["image"],
        "name": rec["style"],
        "vendor": rec["vendor"],
        "inventory": rec["inventory"],
        "sold": units,
        "views": views,
        "conversion": round(units / views * 100, 2) if views else None,
        "return_rate": rec["returns"][w],
        "wholesale_price": wholesale,
        "cost": cost,
        "retail_x": round(tdo["price"] / cost, 1) if cost and tdo["price"] else None,
        "days_left": round(rec["inventory"] / (rec["sold"][30] / 30)) if rec["sold"][30] > 0 else None,
        "revenue": round(units * tdo["price"], 2) if tdo["price"] else None,
        "wholesale_x": round(wholesale / cost, 1) if cost and wholesale else None,
        "top_color": rec["top_color"],
        "top_size": rec["top_size"],
        "label": rec["label"],
        "created": rec["created"],
        "live_stores": sum(1 for s in st.values() if _live(s)),
        "age": sp.get("age"), "per_week": sp.get("per_week") or None, "speed_x": sp.get("speed_x"), "pull": sp.get("pull") if units else None, "pull_x": sp.get("pull_x"),
        "fast": sp.get("fast", ""), "slow": sp.get("slow", ""), "cover": sp.get("cover"), "returns_flag": sp.get("returns", ""), "todo": sp.get("todo", ""),
        "discount": round((1 - tdo["price"] / tdo["compare_at"]) * 100, 1) if tdo["price"] and tdo["compare_at"] and tdo["compare_at"] > tdo["price"] else None,
    }
    for k, label in STORES:
        s = st[k]
        f[f"{k}_status"] = s["status"].capitalize() if s["status"] else ""
        f[f"{k}_price"] = s["price"] if s["status"] else None
    f["tdo_compare_at"] = tdo["compare_at"]
    return f


# ── Page ────────────────────────────────────────────────────────────────

_SEV = {"problem": 3, "attention": 2}


def load(
    start: str | None = None,
    end: str | None = None,
    q: str = "",
    store_key: str = "",
    status: str = "",
    group: str = "",
    vendor: str = "",
    sort: str = "sold",
    desc: bool = True,
    offset: int = 0,
    limit: int = 100,
    window: str = "30",
    focus: str = "",
    vendors: str = "",
    sample: bool = False,
    user: dict | None = None,
    **_: Any,
) -> dict[str, Any]:
    w = int(window) if window in ("30", "60", "90", "365") else 30
    catalogue = _catalogue()
    meta_all = store.all_meta(PAGE)
    top_units = sorted((r["sold"][w] for r in catalogue), reverse=True)[min(49, len(catalogue) - 1)] if catalogue else 0
    focus_vendors = {v for v in vendors.split("|") if v}
    medians = _vendor_medians(catalogue, w)
    show_cost = _can_see_cost(user)
    costs = _costs() if show_cost else {}

    def cost_of(rec: dict[str, Any]) -> float | None:
        if not show_cost:
            return None
        c = costs.get(rec["style"])
        if c is None and sample and rec["stores"]["tdo"]["price"]:
            # Made-up cost for design work: 30-45% of the TDO price, steady per style.
            c = round(rec["stores"]["tdo"]["price"] * (0.30 + (zlib.crc32(rec["style"].encode()) % 15) / 100), 2)
        return c

    items = []
    for rec in catalogue:
        rid = f"style:{rec['style']}"
        meta = meta_all.get(rid)
        dismissed = meta["dismissed"] if meta else {}
        findings = _findings(rec, w)
        live_findings = [f for f in findings if f["key"] not in dismissed]
        sev = max((_SEV[f["severity"]] for f in live_findings), default=0)
        live = any(_live(s) for s in rec["stores"].values())
        health = "problem" if sev == 3 else "attention" if sev == 2 else ("good" if live else "idle")
        items.append((rec, rid, findings, health, meta))

    # Filters
    ql = q.strip().lower()
    def keep(it: tuple) -> bool:
        rec, _rid, _f, health, _m = it
        if ql and ql not in rec["style"].lower() and ql not in rec["vendor"].lower() and ql not in rec["tags"].lower():
            return False
        if store_key and not _live(rec["stores"].get(store_key, {"status": ""})):
            return False
        if vendor and rec["vendor"] != vendor:
            return False
        if focus_vendors and not vendor and rec["vendor"] not in focus_vendors:
            return False
        if group == "selling" and rec["sold"][w] <= 0:
            return False
        if group == "new" and not (rec["created"] and rec["created"] >= _days_ago(30)):
            return False
        if group == "offline" and any(_live(s) for s in rec["stores"].values()):
            return False
        return True

    scoped = [it for it in items if keep(it)]
    # Work lists: counted on everything in scope, then one can be opened.
    lists = []
    for key, label, hint, tone, test, worth, worth_label in WORK_LISTS:
        hits = [it for it in scoped if (key == "launch" and (it[4] or {}).get("pinned")) or test(it[0], w)]
        lists.append({"key": key, "label": label, "hint": hint, "tone": tone, "count": len(hits),
                      "value": round(sum(worth(it[0], w) for it in hits)), "value_label": worth_label})
        if focus == key:
            chosen = hits
    if focus and focus in {x["key"] for x in lists}:
        scoped = chosen
    counts = {h: sum(1 for it in scoped if it[3] == h) for h in ("problem", "attention", "good", "idle")}
    if status:
        scoped = [it for it in scoped if it[3] == status]

    # Sort (empty values last)
    def sort_key(it: tuple) -> Any:
        f = _fields(it[0], w, cost_of(it[0]))
        v = f.get(sort) if sort != "name" else it[0]["style"]
        if sort == "_health":
            v = {"problem": 3, "attention": 2, "good": 1, "idle": 0}[it[3]]
        return v
    with_val = [it for it in scoped if sort_key(it) not in (None, "")]
    without = [it for it in scoped if sort_key(it) in (None, "")]
    try:
        with_val.sort(key=sort_key, reverse=desc)
    except TypeError:
        with_val.sort(key=lambda it: str(sort_key(it)), reverse=desc)
    ordered = with_val + without

    total = len(ordered)
    page_items = ordered[offset: offset + limit]
    rows = []
    for rec, rid, findings, _health, meta in page_items:
        c = cost_of(rec)
        rows.append(row(rid, _fields(rec, w, c), title=rec["style"], subtitle=rec["vendor"],
                        findings=findings, review=_review(rec, [f for f in findings if f["key"] not in (meta or {}).get("dismissed", {})], top_units, w, c)))
        tdo_admin = rec["stores"]["tdo"]["admin"] or next((s["admin"] for s in rec["stores"].values() if s["admin"]), "")
        rows[-1]["detail"] = {"stores": rec["stores"], "tags": rec["tags"], "notes": rec["notes"], "admin_url": tdo_admin, "label": rec["label"],
                              "launch": _launch(rec, w, medians)}
    _add_sync([r for r in rows], [it[0] for it in page_items])

    sums = {"units_30d": sum(it[0]["sold"][w] for it in scoped), "pageviews_30d": sum(it[0]["views"][w] for it in scoped), "inventory": sum(it[0]["inventory"] for it in scoped)}
    vendor_counts: dict[str, int] = {}
    for it in items:
        if it[0]["vendor"]:
            vendor_counts[it[0]["vendor"]] = vendor_counts.get(it[0]["vendor"], 0) + 1

    return {
        "fields": [x.to_dict() for x in FIELDS],
        "rows": rows,
        "meta": {
            "total": total,
            "offset": offset,
            "limit": limit,
            "server": True,
            "health_counts": counts,
            "totals": {
                "styles": len(scoped) if not status else total,
                "sold": sums["units_30d"],
                "views": sums["pageviews_30d"],
                "conversion": round(sums["units_30d"] / sums["pageviews_30d"] * 100, 2) if sums["pageviews_30d"] else None,
                "inventory": sums["inventory"],
                "problems": counts["problem"],
            },
            "stores": [label for _, label in STORES],
            "store_keys": {label: k for k, label in STORES},
            "groups": [
                {"key": "selling", "label": "Selling"},
                {"key": "new", "label": "New (30 days)"},
                {"key": "offline", "label": "Not live"},
            ],
            "vendors": sorted(vendor_counts.items(), key=lambda kv: -kv[1])[:200],
            "last_synced_at": None,
            "lists": lists,
            "suggested_focus": _suggested_focus(catalogue),
            "window": w,
            "windows": [{"key": "30", "label": "30 days"}, {"key": "60", "label": "60 days"}, {"key": "90", "label": "90 days"}, {"key": "365", "label": "12 months"}],
            "supports_sample": True,
            "sample": sample,
            "cost_visible": show_cost,
        },
    }


def _days_ago(days: int) -> str:
    from datetime import date, timedelta

    return (date.today() - timedelta(days=days)).isoformat()


SOURCE = Source(key=PAGE, section="products", load=load)


# ── Cost (one admin only, as on the old Products page) ──────────────────

COST_ADMIN_EMAIL = "felyasof@thedressoutlet.com"


def _can_see_cost(user: dict | None) -> bool:
    return bool(user) and user.get("role") == "admin" and str(user.get("email", "")).lower() == COST_ADMIN_EMAIL


def _costs() -> dict[str, float]:
    from database import get_db

    with get_db() as conn:
        return {r["style_number"]: r["cost"] for r in conn.execute("SELECT style_number, cost FROM product_costs WHERE cost IS NOT NULL")}


# ── Sync: what each store really has (live variants + listing checks) ──

_STORE_NAME = {"tdo": "TDO", "wdo": "WDO", "kos": "KOS", "im": "IM", "faire": "FAIRE"}


def _add_sync(rows: list[dict[str, Any]], recs: list[dict[str, Any]]) -> None:
    """Per store: live price range and stock from product_variants, plus listing-check issues."""
    import json
    from database import get_db

    styles = [r["style"] for r in recs]
    if not styles:
        return
    marks = ",".join("?" * len(styles))
    with get_db() as conn:
        variants = conn.execute(
            f"SELECT store_name, style_number, MIN(price) lo, MAX(price) hi, SUM(inventory_quantity) stock, COUNT(*) n"
            f" FROM product_variants WHERE style_number IN ({marks}) GROUP BY store_name, style_number",
            styles,
        ).fetchall()
        checks = conn.execute(f"SELECT style, store, checked_at, result_json FROM product_listing_checks WHERE style IN ({marks})", styles).fetchall()
    live = {(v["style_number"], v["store_name"].upper()): v for v in variants}
    issues: dict[tuple[str, str], list[str]] = {}
    for c in checks:
        try:
            res = json.loads(c["result_json"] or "{}")
        except ValueError:
            res = {}
        found = res.get("issues") or res.get("problems") or []
        if isinstance(found, list):
            issues[(c["style"], str(c["store"]).upper())] = [str(x.get("message") or x.get("label") or x) if isinstance(x, dict) else str(x) for x in found][:6]
    for r, rec in zip(rows, recs):
        sync = {}
        for k, s in rec["stores"].items():
            v = live.get((rec["style"], _STORE_NAME[k]))
            price_ok = None
            if v and s["price"] is not None and v["lo"] is not None:
                price_ok = abs(float(v["lo"]) - s["price"]) < 0.01 and abs(float(v["hi"]) - s["price"]) < 0.01
            sync[k] = {
                "listed": bool(s["status"]),
                "variants": v["n"] if v else None,
                "live_price": [v["lo"], v["hi"]] if v else None,
                "price_ok": price_ok,
                "stock": v["stock"] if v else None,
                "issues": issues.get((rec["style"], _STORE_NAME[k]), []),
            }
        r["detail"]["sync"] = sync


# ── Work lists: what to act on, not just what exists ────────────────────

def _price(rec: dict[str, Any]) -> float:
    return rec["stores"]["tdo"]["price"] or 0


def _tdo_live(rec: dict[str, Any]) -> bool:
    return _live(rec["stores"]["tdo"])


# key, label, hint, tone, test(rec, w), money at stake(rec, w), what the money means
WORK_LISTS = [
    ("launch", "Launches", "Starred as important, or listed in the last 30 days", "indigo",
     lambda r, w: bool(r["created"]) and r["created"] >= _days_ago(30),
     lambda r, w: r["sold"][30] * _price(r), "sold in 30 days"),
    ("running_out", "Running out", "Selling, with under 30 days of stock left", "red",
     lambda r, w: _tdo_live(r) and r["sold"][30] > 0 and r["inventory"] <= r["sold"][30],
     lambda r, w: r["sold"][30] * _price(r), "sold last month, now at risk"),
    ("fast_reorder", "Fast: reorder", "Selling fast for its age and under 6 weeks of stock", "red",
     lambda r, w: r["speed"]["fast"] and not r["speed"]["returns"] and (r["inventory"] <= 0 or (r["speed"]["cover"] is not None and r["speed"]["cover"] < 6)),
     lambda r, w: r["sold"][30] * _price(r), "sold in 30 days"),
    ("fast_promote", "Fast: promote", "Sells with few views; more people should see it", "emerald",
     lambda r, w: r["speed"]["todo"] == "Promote it",
     lambda r, w: r["sold"][30] * _price(r), "sold in 30 days"),
    ("slow_markdown", "Too slow: lower the price", "Our stock, seen by shoppers, not selling", "amber",
     lambda r, w: r["speed"]["todo"] == "Lower the price",
     lambda r, w: r["inventory"] * _price(r), "sitting in stock"),
    ("high_returns", "High returns", "30%+ of what sold came back", "red",
     lambda r, w: bool(r["speed"]["returns"]),
     lambda r, w: r["sold"][90] * _price(r), "sold in 90 days"),
    ("seen_not_bought", "Seen, not bought", "300+ views and no orders: price, photos or sizes", "amber",
     lambda r, w: _tdo_live(r) and r["views"][30] >= 300 and r["sold"][30] == 0,
     lambda r, w: 0, ""),
]


def _suggested_focus(catalogue: list[dict[str, Any]]) -> list[str]:
    """Vendors that make about 80% of sales, biggest first (at most 8)."""
    sold: dict[str, int] = {}
    for r in catalogue:
        if r["vendor"]:
            sold[r["vendor"]] = sold.get(r["vendor"], 0) + r["sold"][30]
    total = sum(sold.values()) or 1
    out, acc = [], 0
    for v, n in sorted(sold.items(), key=lambda kv: -kv[1]):
        if acc / total >= 0.8 or len(out) >= 8 or n == 0:
            break
        out.append(v)
        acc += n
    return out


def _vendor_medians(catalogue: list[dict[str, Any]], w: int) -> dict[str, dict[str, float]]:
    import statistics

    by: dict[str, list[dict[str, Any]]] = {}
    for r in catalogue:
        if _tdo_live(r) and r["views"][w] > 0:
            by.setdefault(r["vendor"], []).append(r)
    return {v: {"views": statistics.median(x["views"][w] for x in rs), "sold": statistics.median(x["sold"][w] for x in rs)} for v, rs in by.items()}


def _launch(rec: dict[str, Any], w: int, medians: dict[str, dict[str, float]]) -> dict[str, Any]:
    """Is this style set up to sell? The checklist a new product should pass."""
    st = rec["stores"]
    tags = [t.strip().lower() for t in rec["tags"].split(",")]
    tdo = st["tdo"]
    checks = [
        {"label": "Live on TDO", "done": _live(tdo)},
        {"label": "Live on the wholesale stores (WDO, KOS, IA)", "done": all(_live(st[k]) for k in WHOLESALE)},
        {"label": "Has a main photo", "done": bool(rec["image"])},
        {"label": "Compare-at price set (shows a discount)", "done": bool(tdo["price"] and tdo["compare_at"] and tdo["compare_at"] > tdo["price"])},
        {"label": "Has a Top, Best or Pin tag (shows high in collections)", "done": any(t.startswith(("top", "best", "pin")) for t in tags)},
        {"label": "Has an occasion tag (Prom, Formal, Wedding…)", "done": any(t in ("prom", "formal", "wedding", "cocktail", "homecoming", "mother of the bride", "evening dress") for t in tags)},
        {"label": "Google label set (for ads)", "done": bool(rec["label"])},
        {"label": "In stock", "done": rec["inventory"] > 0},
    ]
    med = medians.get(rec["vendor"], {"views": 0, "sold": 0})
    return {
        "checks": checks,
        "done": sum(1 for c in checks if c["done"]),
        "listed": rec["created"],
        "views": rec["views"][w], "vendor_views": round(med["views"]),
        "sold": rec["sold"][w], "vendor_sold": round(med["sold"]),
    }
