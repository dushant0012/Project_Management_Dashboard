"""Sales · where sales come from, whether they're up or down, and why.

Per store: sold, returns, kept, orders, order size, visitors and buy rate for
the last 30 days against the period before and the same days last year.
For the retail store the sales are split every way Shopify can: by source
(Google, Meta, ChatGPT, email…), by sales channel, by visitors, through the
checkout steps, by category, product, state and discount code. Each line is
compared with the period before, and the big moves become findings with a
fix. `meta.story` explains the change: visitors × buy rate × order size,
then returns, then the lines that moved most.

Data: ShopifyQL through `services.live_api_mcp_tools` (read-only). When the
store token can't read reports (as on a local copy) it falls back to the
snapshot in v2/data/sales_snapshot.json, read from Shopify on its `read_at` date.
"""

from __future__ import annotations

import json
import re
import time
from pathlib import Path
from typing import Any

from v2 import live, store
from v2.contract import Field, Source, row

PAGE = "sales"
_DATA = Path(__file__).resolve().parent.parent / "data"
RETAIL = {"TDO"}
STORES = ["TDO", "WDO", "KOS", "IA", "Faire", "FashionGo"]

# alias → (FROM, SHOW, GROUP BY, limit). "_c" = last 30 days, "_p" = the period before.
_TOTAL = "gross_sales, returns, net_sales, discounts, orders, average_order_value"
DIMS: dict[str, tuple[str, str, str, int]] = {
    "ch": ("sales", "gross_sales, orders", "sales_channel", 10),
    "ref": ("sales", "gross_sales, orders", "order_referrer_source", 8),
    "utm": ("sales", "gross_sales, orders", "order_utm_source", 14),
    "pt": ("sales", "gross_sales, net_items_sold", "product_type", 10),
    "rg": ("sales", "gross_sales, orders", "billing_region", 10),
    "dc": ("sales", "gross_sales, discounts, orders", "discount_code", 6),
    "pr": ("sales", "gross_sales, net_items_sold", "product_title", 12),
    "ss": ("sessions", "sessions, conversion_rate", "referrer_source", 8),
    "dv": ("sessions", "sessions, conversion_rate", "session_device_type", 6),
}
_FUNNEL = "sessions, sessions_with_cart_additions, sessions_that_reached_checkout, sessions_that_completed_checkout"

FIELDS = [
    Field("store", "Store"),
    Field("kind", "What", "status"),
    Field("sold", "Sold", "currency", "none", "Sold before returns, in the chosen dates"),
    Field("prev", "Period before", "currency"),
    Field("diff", "Change $", "currency", description="Sold now minus the period before"),
    Field("change", "Change", "percent", description="Against the period before"),
    Field("vs_ly", "vs last year", "percent", description="Against the same days a year ago"),
    Field("share", "Share", "percent", description="Share of the store's sales"),
    Field("orders", "Orders", "number"),
    Field("aov", "Order size", "currency"),
    Field("units", "Units", "number"),
    Field("visitors", "Visits", "number"),
    Field("buy_rate", "Buy rate", "percent", description="Visits that end in an order"),
    Field("returns", "Returns", "currency"),
    Field("return_rate", "Return rate", "percent"),
    Field("kept", "Kept", "currency", description="Sold minus returns and discounts"),
]

GROUPS = [("stores", "Stores"), ("sources", "Where sales come from"), ("channels", "Sales channels"), ("visitors", "Visitors"), ("checkout", "Checkout steps"),
          ("categories", "Categories"), ("products", "Products"), ("regions", "States"), ("discounts", "Discount codes")]

_cache: dict[str, Any] = {}


def _ql(q: str) -> str:
    return "shopifyqlQuery(query: %s) { tableData { rows } parseErrors }" % json.dumps(q)


def _ranges(start: str | None, end: str | None) -> dict[str, tuple[str, str]]:
    """The chosen dates, the same number of days just before, and the same days a year ago."""
    from datetime import date, timedelta

    try:
        e = date.fromisoformat(end) if end else date.today() - timedelta(days=1)
        s0 = date.fromisoformat(start) if start else e - timedelta(days=29)
    except ValueError:
        e = date.today() - timedelta(days=1)
        s0 = e - timedelta(days=29)
    if s0 > e:
        s0, e = e, s0
    e = min(e, date.today())
    n = (e - s0).days + 1
    iso = lambda d: d.isoformat()  # noqa: E731
    return {"cur": (iso(s0), iso(e)), "prev": (iso(s0 - timedelta(days=n)), iso(s0 - timedelta(days=1))),
            "ly": (iso(s0 - timedelta(days=365)), iso(e - timedelta(days=365))), "wk": (iso(e - timedelta(weeks=26)), iso(e))}


def _query_for(full: bool, rg: dict[str, tuple[str, str]]) -> tuple[str, dict[str, list[str]]]:
    parts, cols = _query_parts(full, rg)
    return "query { " + " ".join(parts) + " }", cols


def _query_parts(full: bool, rg: dict[str, tuple[str, str]]) -> tuple[list[str], dict[str, list[str]]]:
    since = {k: f"SINCE {a} UNTIL {b}" for k, (a, b) in rg.items()}
    parts, cols = [], {}
    for alias in ("cur", "prev", "ly"):
        parts.append(f"{alias}: " + _ql(f"FROM sales SHOW {_TOTAL} {since[alias]}"))
        cols[alias] = [c.strip() for c in _TOTAL.split(",")]
    for sfx, when in (("c", since["cur"]), ("p", since["prev"])):
        parts.append(f"fn_{sfx}: " + _ql(f"FROM sessions SHOW {_FUNNEL} {when}"))
        cols[f"fn_{sfx}"] = [c.strip() for c in _FUNNEL.split(",")]
        for key, (frm, show, grp, limit) in DIMS.items():
            if not full and key != "ch":
                continue
            first = show.split(",")[0].strip()
            parts.append(f"{key}_{sfx}: " + _ql(f"FROM {frm} SHOW {show} GROUP BY {grp} {when} ORDER BY {first} DESC LIMIT {limit + (4 if sfx == 'p' else 0)}"))
            cols[f"{key}_{sfx}"] = [grp] + [c.strip() for c in show.split(",")]
    if full:
        parts.append("wk: " + _ql(f"FROM sales SHOW gross_sales, returns, orders GROUP BY week {since['wk']} ORDER BY week ASC"))
        cols["wk"] = ["week", "gross_sales", "returns", "orders"]
    return parts, cols


def _num(v: Any) -> Any:
    if v is None:
        return None
    try:
        return float(v)
    except (TypeError, ValueError):
        return v


def _live(rg: dict[str, tuple[str, str]]) -> dict[str, Any] | None:
    """Read every store from Shopify; None when no store answers (then the snapshot is used)."""
    from datetime import date

    try:
        from services.live_api_mcp_tools import call_tool
    except Exception:
        return None
    out: dict[str, Any] = {"read_at": date.today().isoformat(), "stores": {}, "not_connected": [], "live": True}
    def read(name: str) -> tuple[str, Any, str]:
        parts, cols = _query_parts(name in RETAIL, rg)
        try:
            # Shopify rejects the whole request when it's too costly or rate-limited, so ask in small batches
            # (long date ranges are the costly ones) and wait and retry a batch that's turned away.
            data: dict[str, Any] = {}
            from datetime import date as _d

            long_range = (_d.fromisoformat(rg["cur"][1]) - _d.fromisoformat(rg["cur"][0])).days > 120
            size = 6 if long_range else len(parts)  # normal ranges go in one request
            for i in range(0, len(parts), size):
                q = "query { " + " ".join(parts[i:i + size]) + " }"
                for attempt in range(5):
                    try:
                        data.update(call_tool("shopify_live_query", {"store": name, "query": q})["data"])
                        break
                    except Exception as e:
                        if "rate limit" not in str(e).lower() or attempt == 4:
                            raise
                        time.sleep(3 * (attempt + 1))
            st = {}
            for alias, names in cols.items():
                rows = ((data.get(alias) or {}).get("tableData") or {}).get("rows") or []
                dim = alias == "wk" or alias.split("_")[0] in DIMS
                st[alias] = [[r.get(n) if dim and i == 0 else _num(r.get(n)) for i, n in enumerate(names)] for r in rows]
            return name, st, ""
        except Exception as e:  # no report access, bad token…
            return name, None, str(e)[:160]

    # All stores at once: the page waits for the slowest one, not the sum of them.
    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(max_workers=4) as pool:
        for name, st, err in pool.map(read, ("TDO", "WDO", "KOS", "IA")):
            if st is not None:
                out["stores"][name] = st
            else:
                out["not_connected"].append({"store": name, "why": err})
    return out if out["stores"] else None


SNAP_FRESH_SECONDS = 150 * 60  # a stored read this young is served as is: the 2-hour sync keeps it that fresh
_NOT_CONNECTED = [{"store": "FashionGo", "why": "FashionGo sales aren't in the dashboard yet."}]


def _age_seconds(iso: str | None) -> float:
    from datetime import datetime, timezone

    try:
        t = datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
        return (datetime.now(timezone.utc) - (t if t.tzinfo else t.replace(tzinfo=timezone.utc))).total_seconds()
    except (TypeError, ValueError):
        return float("inf")


def refresh(start: str | None = None, end: str | None = None) -> dict[str, Any] | None:
    """Read Shopify now and keep the full read in the database. Used by the 2-hour sync and Sync now.
    Returns the data, or None when fewer than 3 stores answered (then nothing is saved over the last good read)."""
    from v2 import history

    rg = _ranges(start, end)
    data = _live(rg)
    if data is not None and len(data["stores"]) >= 3:
        history.save_sales_snapshot("|".join(rg["cur"]), data)
        return data
    return None


def _snapshot(start: str | None = None, end: str | None = None) -> dict[str, Any]:
    """The page's numbers. Order: the database (kept fresh by the 2-hour sync) → a live Shopify read, saved to the
    database → the last saved read of these dates → totals rebuilt from stored days → the JSON file (backup only)."""
    from v2 import history

    rg = _ranges(start, end)
    key = "|".join(rg["cur"])
    now = time.time()
    hit = _cache.get(key)
    if hit and now - hit[0] < 300:
        return hit[1]

    data: dict[str, Any] | None = None
    notice = ""
    stored = history.load_sales_snapshot(key)
    if stored and _age_seconds(stored[1]) < SNAP_FRESH_SECONDS:
        data, origin = dict(stored[0]), "database"
    else:
        data = refresh(start, end)
        origin = "live"
        if data is None:
            if stored:
                data, origin = dict(stored[0]), "stale"
                notice = f"Shopify didn't answer just now; showing the read saved on {stored[1][:16].replace('T', ' ')} UTC."
            else:
                data = history.sales_from_days(rg)
                origin = "days"
                if data:
                    notice = "Shopify didn't answer just now; showing totals from the daily history. Sources, products and checkout lines need a live read."
    if data is None:
        saved: dict[str, Any] = {}
        try:  # last-resort backup only: a read of one fixed past date range
            saved = json.loads((_DATA / "sales_snapshot.json").read_text())
        except (OSError, ValueError):
            pass
        origin = "file"
        data = dict(saved) if saved and not start and not end else {"stores": {}, "not_connected": [{"store": "Shopify", "why": "Shopify didn't answer for these dates. Try again in a minute."}], "read_at": ""}
        data["live"] = False
    else:
        data["live"] = origin in ("database", "live")
        data["read_at"] = (stored[1][:10] if origin in ("database", "stale") and stored else __import__("datetime").date.today().isoformat() if origin == "live" else data.get("read_at"))
        data["not_connected"] = [x for x in (data.get("not_connected") or []) if x["store"] not in ("FashionGo", "Faire")] + _NOT_CONNECTED
        data["notice"] = notice
        if len(_cache) > 12:
            _cache.clear()
        if origin in ("database", "live"):
            _cache[key] = (now, data)
    data["origin"] = origin
    data["range"] = {"start": rg["cur"][0], "end": rg["cur"][1], "prev_start": rg["prev"][0], "prev_end": rg["prev"][1], "ly_start": rg["ly"][0], "ly_end": rg["ly"][1],
                     "days": (__import__("datetime").date.fromisoformat(rg["cur"][1]) - __import__("datetime").date.fromisoformat(rg["cur"][0])).days + 1}
    return data


def _pct(now: float | None, before: float | None) -> float | None:
    if not before or now is None:
        return None
    return round((now - before) / abs(before) * 100, 1)


def _slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", str(s).lower()).strip("-")[:60] or "none"


def _source_name(raw: str | None) -> str:
    if raw is None:
        return "No source tag"
    r = raw.strip().lower()
    if r in ("meta", "facebook", "instagram", "fb", "ig"):
        return "Meta ads (Facebook & Instagram)"
    if r in ("google", "bing", "pinterest", "tiktok"):
        return r.capitalize()
    if r == "chatgpt.com":
        return "ChatGPT"
    if r == "shop_app":
        return "Shop app"
    return "Email (Klaviyo flows and campaigns)"


def _merge(rows: list[list], namer=lambda x: x) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for r in rows or []:
        name = namer(r[0])
        if name is None:
            name = "Not known"
        o = out.setdefault(name, {"v": [0.0] * (len(r) - 1), "raw": []})
        for i, x in enumerate(r[1:]):
            o["v"][i] += float(x or 0)
        o["raw"].append(r[0])
    return out


def _f(key: str, label: str, severity: str, message: str, fix: list[str], human: str = "", title: str = "") -> dict[str, Any]:
    return {"key": key, "label": label, "severity": severity, "message": message, "source": "Shopify", "fix": fix, "human": human, "task_title": title}


_FIX_DOWN = {
    "Google": ["Check Google Ads spend and clicks for these dates against the period before", "Check Search Console for pages that lost clicks or rank", "Check Merchant Center for disapproved products", "Report which of the three explains the drop, with the fix"],
    "Meta ads (Facebook & Instagram)": ["Compare Meta ad spend, clicks and cost per order for both periods", "Find the ad sets that stopped or got expensive", "Propose which to restart, change or stop"],
    "ChatGPT": ["Check the product feed ChatGPT reads is still live and complete (titles, prices, stock)", "Search ChatGPT for our top 10 styles and see if we still show", "Compare which products it sent buyers to before and now"],
    "Email (Klaviyo flows and campaigns)": ["Open Email Marketing and find the flows and campaigns that earned less", "Check they're live and still sending", "Fix the weakest one first"],
    "No source tag": ["Most of these are direct visits, organic search and apps that don't pass a tag", "Check direct and search visits on the Visitors lines to see which fell", "Add UTM tags to every email, ad and social link so less lands here"],
}


def _line_findings(group: str, name: str, cur: float, prev: float, units_c: float | None = None, units_p: float | None = None, raw: list | None = None, share: float = 0) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    diff, ch = cur - prev, _pct(cur, prev)
    if group == "sources" and name == "No source tag" and share >= 50:
        out.append(_f("untracked", "Most sales have no source", "attention", f"{share:.0f}% of sales (${cur:,.0f}) carry no source tag, so we can't say what brought them.",
                      ["Add UTM tags to every Klaviyo email, ad and social link", "Connect Google Analytics so organic search and direct are split out", "Re-check this share next month; aim for under 40%"], "", "Tag where sales come from"))
    if group == "sources" and raw and len({str(x).lower() for x in raw if x}) > 1 and name.startswith("Meta"):
        out.append(_f("names", "One source under several names", "attention", f"Counted under {', '.join(sorted({str(x) for x in raw if x}))}. Reports split it unless the tag is always the same.",
                      ["Pick one tag (utm_source=meta)", "Update the ad templates and link builders to use it"], "", "Use one tag for Meta ads"))
    if prev >= 1500 and ch is not None and ch <= -25 and diff <= -1500:
        fix = _FIX_DOWN.get(name) or {
            "products": ["Check stock: are the top sizes and colours sold out?", "Check the price or the listing didn't change", "Check it's still in its main collections and ads", "Report the cause; restock or relist if that's it"],
            "categories": ["List the products in this category that fell most", "Check their stock, prices and collection order", "Check ads and emails for this category in both periods"],
            "channels": ["Check the channel's app or feed is connected and syncing", "Compare its listings and orders for both periods", "Report what changed"],
            "regions": ["Check ads targeting and shipping options for this state", "Compare which products sold there before and now"],
        }.get(group, ["Compare the two periods line by line", "Report what changed and the fix"])
        if units_p is not None and units_c is not None:
            msg = f"Sold {units_c:.0f} units (${cur:,.0f}); the period before it was {units_p:.0f} units (${prev:,.0f})."
        else:
            msg = f"${cur:,.0f} now against ${prev:,.0f} the period before: ${-diff:,.0f} less ({ch:.0f}%)."
        out.append(_f("down", "Down from last period", "problem" if diff <= -5000 else "attention", msg, fix, "", f"Find out why {name[:60]} is down"))
    elif cur >= 1500 and (ch is None and prev == 0 or ch is not None and ch >= 25 and diff >= 1500):
        if group in ("sources", "channels", "categories"):
            out.append(_f("up", "Growing: do more of it", "attention", f"${cur:,.0f} now against ${prev:,.0f} before: ${diff:,.0f} more{f' (+{ch:.0f}%)' if ch is not None else ''}.",
                          ["Find what changed (a campaign, a feed, a new product)", "Propose how to put more behind it, with the cost", "Start it after approval and watch the next 14 days"],
                          "You approve any extra ad spend.", f"Do more of what's working: {name[:60]}"))
    return out


def _store_rows(name: str, d: dict[str, Any]) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Rows for one store and its story (why sales moved)."""
    cur, prev, ly = d["cur"][0], d["prev"][0], (d.get("ly") or [[0, 0, 0, 0, 0, None]])[0]
    fc, fp = (d.get("fn_c") or [[None] * 4])[0], (d.get("fn_p") or [[None] * 4])[0]
    sold, sold_p, sold_ly = cur[0], prev[0], ly[0]
    orders, orders_p = cur[4], prev[4]
    visits, visits_p = fc[0], fp[0]
    rate = orders / visits * 100 if visits else None
    rate_p = orders_p / visits_p * 100 if visits_p else None
    aov, aov_p = (sold / orders if orders else 0), (sold_p / orders_p if orders_p else 0)
    ret, ret_p = -cur[1], -prev[1]
    rr, rr_p = (ret / sold * 100 if sold else 0), (ret_p / sold_p * 100 if sold_p else 0)
    drivers = [
        {"key": "visitors", "label": "Visits", "now": visits, "before": visits_p, "change": _pct(visits, visits_p), "type": "number"},
        {"key": "rate", "label": "Buy rate", "now": rate, "before": rate_p, "change": _pct(rate, rate_p), "type": "percent"},
        {"key": "aov", "label": "Order size", "now": aov, "before": aov_p, "change": _pct(aov, aov_p), "type": "currency"},
        {"key": "returns", "label": "Returns", "now": ret, "before": ret_p, "change": _pct(ret, ret_p), "type": "currency", "good_down": True},
        {"key": "kept", "label": "Kept after returns", "now": cur[2], "before": prev[2], "change": _pct(cur[2], prev[2]), "type": "currency"},
    ]
    ch = _pct(sold, sold_p)
    if name not in RETAIL:
        # Wholesale orders are mostly written by hand (draft orders), so visits and buy rate say little.
        drivers = [{"key": "orders", "label": "Orders", "now": orders, "before": orders_p, "change": _pct(orders, orders_p), "type": "number"}] + drivers[2:]
    # The one sentence: the driver that moved most in the same direction as sales.
    same = [x for x in drivers if x["key"] in ("visitors", "rate", "aov", "orders") and x["change"] is not None and ch is not None and (x["change"] < 0) == (ch < 0)]
    main = max(same, key=lambda x: abs(x["change"]), default=None)
    why = ""
    if main:
        word = {"visitors": "visits", "rate": "the share of visits that buy", "aov": "the size of each order", "orders": "the number of orders"}[main["key"]]
        why = f"Mostly because {word} went {'down' if main['change'] < 0 else 'up'} {abs(main['change']):.0f}%."
    findings: list[dict[str, Any]] = []
    if ch is not None and ch <= -10:
        steps = {"visitors": ["Open the Visitors lines: find which source lost the most visits", "Check ads spend, email sends and search rank for that source", "Propose how to win the visits back"],
                 "rate": ["Open the Checkout steps: find the step where more people leave", "Check prices, shipping cost, stock in top sizes and checkout errors", "Fix the cause and re-check in 7 days"],
                 "aov": ["Check which categories sold less of their expensive styles", "Check discounts didn't get deeper", "Propose bundles or free-shipping thresholds"],
                 "orders": ["List the buyers who ordered in the period before and not in this one", "Open Wholesale and work the 'Gone quiet' list for this store", "Check draft orders waiting to be sent or paid"]}[main["key"] if main else "visitors"]
        findings.append(_f("store-down", "Sales are down", "problem", f"${sold:,.0f} against ${sold_p:,.0f} the period before ({ch:.0f}%). {why}", steps, "", f"Find out why {name} sales are down {abs(ch):.0f}%"))
    rows = [row(f"{name}:store", {
        "store": name, "kind": "Store", "sold": sold, "prev": sold_p, "diff": round(sold - sold_p, 2), "change": ch, "vs_ly": _pct(sold, sold_ly) if sold_ly else None,
        "share": None, "orders": orders, "aov": round(aov, 2), "visitors": visits, "buy_rate": round(rate, 2) if rate is not None else None,
        "returns": ret, "return_rate": round(rr, 1), "kept": cur[2]},
        group="stores", title=name, subtitle="Retail store" if name in RETAIL else "Wholesale store", findings=findings,
        review={"verdict": "Down" if (ch or 0) <= -10 else "Up" if (ch or 0) >= 10 else "Steady", "tone": "bad" if (ch or 0) <= -10 else "good" if (ch or 0) >= 10 else "neutral",
                "good": [f"Up {_pct(sold, sold_ly):.0f}% on the same days last year."] if sold_ly and sold > sold_ly else [], "wrong": [f["message"] for f in findings], "next": why})]

    movers: list[dict[str, Any]] = []

    def lines(group: str, kind: str, key: str, namer=lambda x: x, units: bool = False, top: int = 12) -> None:
        c, p = _merge(d.get(f"{key}_c") or [], namer), _merge(d.get(f"{key}_p") or [], namer)
        for nm in sorted(set(c) | set(p), key=lambda n: -(c.get(n, {"v": [0]})["v"][0]))[: top + 4]:
            cv, pv = c.get(nm, {"v": [0, 0, 0], "raw": []}), p.get(nm, {"v": [0, 0, 0], "raw": []})
            a, b = cv["v"][0], pv["v"][0]
            if a < 300 and b < 1500:
                continue
            share = a / sold * 100 if sold else 0
            # The top-N lists are cut off, so a line missing from one side may just be below the cut.
            cut = nm not in p and key in ("pr", "rg", "pt") or nm not in c and key in ("pr", "rg", "pt")
            last = cv["v"][-1] if len(cv["v"]) > 1 else None
            last_p = pv["v"][-1] if len(pv["v"]) > 1 else None
            f = [] if cut or group == "discounts" else _line_findings(group, nm, a, b, last if units else None, last_p if units else None, cv["raw"] + pv["raw"], share)
            chg = None if cut else _pct(a, b)
            rows.append(row(f"{name}:{group}:{_slug(nm)}", {
                "store": name, "kind": kind, "sold": round(a, 2), "prev": None if cut else round(b, 2), "diff": None if cut else round(a - b, 2), "change": chg, "share": round(share, 1),
                "orders": None if units else last, "units": last if units else None, "aov": round(a / last, 2) if last and not units else None},
                group=group, title=nm, subtitle=f"{kind} · {name}", findings=f,
                review={"verdict": "Down" if (chg or 0) <= -25 else "Up" if (chg or 0) >= 25 else "Steady", "tone": "bad" if any(x["key"] == "down" for x in f) else "good" if (chg or 0) >= 25 else "neutral",
                        "good": [], "wrong": [x["message"] for x in f if x["key"] != "up"], "next": f[0]["fix"][0] if f else ""}))
            if not cut and abs(a - b) >= 1000 and group != "discounts" and nm not in ("No source tag", "Online Store"):
                movers.append({"name": nm, "kind": kind, "diff": round(a - b), "now": round(a), "before": round(b), "row": f"{name}:{group}:{_slug(nm)}"})

    lines("sources", "Source", "utm", _source_name)
    lines("channels", "Sales channel", "ch")
    lines("categories", "Category", "pt", units=True)
    lines("products", "Product", "pr", units=True)
    lines("regions", "State", "rg", lambda x: x or "Outside the US / not known")
    lines("discounts", "Discount code", "dc", lambda x: x or "No code")

    # Visitors: where the visits come from and how many of them buy.
    sc, sp = _merge(d.get("ss_c") or [], lambda x: x or "not known"), _merge(d.get("ss_p") or [], lambda x: x or "not known")
    label = {"direct": "Direct (typed the address, apps, untagged links)", "search": "Search (Google, Bing)", "social": "Social (Instagram, Facebook, TikTok, Pinterest)", "email": "Email", "paid": "Paid (tagged ads)", "unknown": "Other sites", "not known": "Not known"}
    for nm in sorted(sc, key=lambda n: -sc[n]["v"][0]):
        a, b = sc[nm]["v"][0], sp.get(nm, {"v": [0, 0]})["v"][0]
        if a < 300 and b < 300:
            continue
        r_now, r_before = sc[nm]["v"][1] * 100, sp.get(nm, {"v": [0, 0]})["v"][1] * 100
        chg = _pct(a, b)
        f = []
        if b >= 5000 and chg is not None and chg <= -20:
            f.append(_f("fewer-visits", "Fewer visits", "problem" if b - a >= 20000 else "attention", f"{a:,.0f} visits against {b:,.0f} before ({chg:.0f}%).",
                        {"social": ["Compare posts, reels and ad spend on each network for both periods", "Find what stopped: a viral post, a paused ad, fewer posts", "Propose the posting and ad plan to get back"],
                         "search": ["Check Search Console clicks by page for both periods", "Check Google Ads clicks and spend", "List the pages or campaigns that lost the most"],
                         "direct": ["Direct includes untagged emails, SMS and app links: check how many emails and texts went out in both periods", "Check returning-customer orders for both periods", "Tag email and SMS links so they stop counting as direct"]}.get(nm, ["Compare the two periods", "Report what changed"]),
                        "", f"Find out why {nm} visits fell"))
        if a >= 5000 and r_now < 0.2:
            f.append(_f("dont-buy", "Visitors don't buy", "attention", f"Only {r_now:.2f}% of these visits end in an order; the store average is {rate:.2f}%.",
                        ["Check which pages these visitors land on", "Check the page matches the post or ad that sent them", "Send them to the product or collection shown, not the home page"], "", f"Make {nm} visitors buy"))
        rows.append(row(f"{name}:visitors:{_slug(nm)}", {"store": name, "kind": "Visitors", "visitors": a, "buy_rate": round(r_now, 2), "change": chg, "share": round(a / visits * 100, 1) if visits else None},
                        group="visitors", title=label.get(nm, nm.capitalize()), subtitle=f"Visits · buy rate was {r_before:.2f}%", findings=f,
                        review={"verdict": "Fewer visits" if (chg or 0) <= -20 else "Steady", "tone": "bad" if f else "neutral", "good": [f"Buy rate went from {r_before:.2f}% to {r_now:.2f}%."] if r_now > r_before else [], "wrong": [x["message"] for x in f], "next": f[0]["fix"][0] if f else ""}))

    # Checkout steps: where people leave.
    funnel = []
    if name in RETAIL and fc[1] is not None and fp[1] is not None:
        steps = [("Visited the store", fc[0], fp[0]), ("Added to cart", fc[1], fp[1]), ("Reached checkout", fc[2], fp[2]), ("Bought", fc[3], fp[3])]
        for i, (lab, a, b) in enumerate(steps):
            ra = a / steps[i - 1][1] * 100 if i and steps[i - 1][1] else None
            rb = b / steps[i - 1][2] * 100 if i and steps[i - 1][2] else None
            f = []
            lost = round((rb - ra) / 100 * steps[i - 1][1]) if i and ra is not None and rb is not None else 0
            if name in RETAIL and i and ra is not None and rb is not None and rb - ra >= 3 and ra < rb * 0.85 and lost >= 100:
                f.append(_f("leak", "More people leave here", "problem", f"{ra:.1f}% of people from the step before get here; it was {rb:.1f}%. About {lost:,} more people left at this step, worth roughly ${lost * aov:,.0f}.",
                            ["Place a test order on phone and desktop and note anything slow, broken or surprising", "Check shipping cost and delivery dates shown at checkout against last month", "Check payment methods (Shop Pay, PayPal, Afterpay) all work", "Check for bots or test traffic inflating 'reached checkout'", "Report the cause with a screenshot"],
                            "", f"Find out why more shoppers leave at checkout on {name}"))
            funnel.append({"label": lab, "now": a, "before": b, "rate": ra, "rate_before": rb})
            rows.append(row(f"{name}:checkout:{_slug(lab)}", {"store": name, "kind": "Checkout step", "visitors": a, "change": _pct(a, b), "buy_rate": round(ra, 1) if ra is not None else None},
                            group="checkout", title=lab, subtitle=(f"{ra:.1f}% of the step before · was {rb:.1f}%" if ra is not None else "Everyone who came"), findings=f,
                            review={"verdict": "Leak" if f else "Fine", "tone": "bad" if f else "neutral", "good": [], "wrong": [x["message"] for x in f], "next": f[0]["fix"][0] if f else ""}))

    movers.sort(key=lambda m: m["diff"])
    story = {"store": name, "sold": sold, "before": sold_p, "change": ch, "last_year": sold_ly, "vs_ly": _pct(sold, sold_ly) if sold_ly else None, "why": why, "drivers": drivers,
             "down": movers[:4], "up": [m for m in reversed(movers[-4:]) if m["diff"] > 0], "funnel": funnel,
             "weeks": [{"week": w[0], "sold": w[1], "returns": -w[2], "orders": w[3]} for w in d.get("wk") or []]}
    story["down"] = [m for m in story["down"] if m["diff"] < 0]
    return rows, story


def load(q: str = "", store_key: str = "", status: str = "", group: str = "", sort: str = "_default", desc: bool = True,
         offset: int = 0, limit: int = 300, focus: str = "", start: str | None = None, end: str | None = None, **_: Any) -> dict[str, Any]:
    snap = _snapshot(start, end)
    # Faire straight from its API (FashionGo has no connection yet and stays listed as not connected).
    faire, faire_info = live.faire_sales_store(_ranges(start, end))
    if faire:
        snap = {**snap, "stores": {**snap.get("stores", {}), "Faire": faire}, "not_connected": [x for x in snap.get("not_connected", []) if x["store"] != "Faire"]}
    meta_all = store.all_meta(PAGE)
    all_rows: list[dict[str, Any]] = []
    stories: dict[str, Any] = {}
    for name, d in snap.get("stores", {}).items():
        try:
            rs, st = _store_rows(name, d)
        except (KeyError, IndexError, TypeError):
            continue
        all_rows += rs
        stories[name] = st
    for nc in snap.get("not_connected", []):
        f = [_f("not-connected", "Not connected", "attention", nc["why"], ["Give the dashboard read access to this store's sales reports", "Reload this page to check the numbers arrive"], "A developer connects it.", f"Connect {nc['store']} sales")]
        all_rows.append(row(f"{nc['store']}:store", {"store": nc["store"], "kind": "Store"}, group="stores", title=nc["store"], subtitle="Not connected yet", findings=f,
                            review={"verdict": "Not connected", "tone": "warn", "good": [], "wrong": [nc["why"]], "next": f[0]["fix"][0]}))

    def health(r: dict) -> str:
        dismissed = (meta_all.get(r["id"]) or {}).get("dismissed", {})
        live = [f for f in r.get("findings", []) if f["key"] not in dismissed]
        return "problem" if any(f["severity"] == "problem" for f in live) else "attention" if live else "good"

    ql = q.strip().lower()
    scoped = [r for r in all_rows if (not ql or ql in r["title"].lower() or ql in r["subtitle"].lower()) and (not store_key or r["fields"]["store"] == store_key) and (not group or r["group"] == group)]
    keyset = lambda r: {f["key"] for f in r.get("findings", [])}  # noqa: E731
    lists = []
    chosen = None
    for key, label, hint, tone, keys in (("down", "Down", "Selling less than the period before", "red", {"down", "store-down", "fewer-visits"}), ("leak", "Shoppers leaving", "Checkout steps and visitors that don't buy", "red", {"leak", "dont-buy"}),
                                         ("up", "Growing", "Worth putting more behind", "green", {"up"}), ("blind", "Can't see", "No source tag or not connected", "amber", {"untracked", "not-connected", "names"})):
        hits = [r for r in scoped if keyset(r) & keys]
        lists.append({"key": key, "label": label, "hint": hint, "tone": tone, "count": len(hits), "value": round(sum(abs(r["fields"].get("diff") or 0) for r in hits)), "value_label": "moved"})
        if focus == key:
            chosen = hits
    if chosen is not None:
        scoped = chosen
    hs = {r["id"]: health(r) for r in scoped}
    counts = {h: sum(1 for v in hs.values() if v == h) for h in ("problem", "attention", "good", "idle")}
    if status:
        scoped = [r for r in scoped if hs[r["id"]] == status]

    order = {g: i for i, (g, _) in enumerate(GROUPS)}
    if sort in ("_default", ""):
        scoped.sort(key=lambda r: (order.get(r["group"], 99), -(r["fields"].get("sold") or r["fields"].get("visitors") or 0) if r["group"] != "checkout" else 0))
    elif sort == "_health":
        rank = {"problem": 3, "attention": 2, "good": 1, "idle": 0}
        scoped.sort(key=lambda r: rank[hs[r["id"]]], reverse=desc)
    elif sort == "name":
        scoped.sort(key=lambda r: r["title"].lower(), reverse=desc)
    else:
        have = [r for r in scoped if r["fields"].get(sort) is not None]
        have.sort(key=lambda r: r["fields"][sort], reverse=desc)
        scoped = have + [r for r in scoped if r["fields"].get(sort) is None]

    shown = [s for s in stories if not store_key or s == store_key]
    tot = lambda k: sum(stories[s][k] or 0 for s in shown)  # noqa: E731
    sold, before = tot("sold"), tot("before")
    # Last year only counts stores that were already selling then (a new store would look like growth).
    old_stores = [s for s in shown if (stories[s]["last_year"] or 0) > 0]
    last_year, sold_same = sum(stories[s]["last_year"] for s in old_stores), sum(stories[s]["sold"] for s in old_stores)
    story = stories.get(store_key) or stories.get("TDO") or (next(iter(stories.values())) if stories else None)
    counts_g = {g: sum(1 for r in all_rows if r["group"] == g and (not store_key or r["fields"]["store"] == store_key)) for g, _ in GROUPS}
    return {
        "fields": [f.to_dict() for f in FIELDS],
        "rows": scoped[offset: offset + limit],
        "meta": {
            "total": len(scoped), "offset": offset, "limit": limit, "server": True, "health_counts": counts,
            "totals": {"sold": round(sold), "change": _pct(sold, before), "vs_ly": _pct(sold_same, last_year) if last_year else None,
                       "orders": sum(next((r["fields"].get("orders") or 0 for r in all_rows if r["id"] == f"{s}:store"), 0) for s in shown),
                       "kept": round(sum(next((r["fields"].get("kept") or 0 for r in all_rows if r["id"] == f"{s}:store"), 0) for s in shown)),
                       "returns": round(sum(next((r["fields"].get("returns") or 0 for r in all_rows if r["id"] == f"{s}:store"), 0) for s in shown))},
            "stores": STORES, "store_keys": {s: s for s in STORES},
            "groups": [{"key": g, "label": f"{label} ({counts_g[g]})"} for g, label in GROUPS if counts_g.get(g)],
            "lists": lists, "story": story, "range": snap.get("range"),
            "notice": snap.get("notice") or "",
            "sample_note": "" if snap.get("origin") != "file" else f"Backup copy: real Shopify numbers read once on {snap.get('read_at')}, for those dates only. Nothing newer could be read or found in the database.",
            "data_through": snap.get("read_at"),
        },
    }


def workspace(**_: Any) -> dict[str, Any]:
    return {
        "team": {"bot": "Sales bot", "lead": "Farzan", "owner": "Farzan", "direction": "Know every week where sales came from, what moved and why, and act on the biggest move first."},
        "goal": "Explain every move in sales within a day, and fix what's fixable.",
        "skills": [
            {"title": "Why did sales move?", "summary": "Splits the change into visits, buy rate and order size, then names the sources, categories and products that moved most.", "ask": "Why are sales down this week?", "steps": ["Compare the period with the one before and with last year", "Split the change into visits × buy rate × order size", "Name the 3 lines that moved most, with the likely cause"], "rules": ["Say 'not known' when the data can't tell"], "stores": ["TDO", "WDO", "KOS", "IA"], "skillStatus": "draft", "priority": 1, "lastRun": ""},
            {"title": "Monday sales report", "summary": "One page every Monday: sold, kept, what's up, what's down, and what to do.", "ask": "Monday sales report", "steps": ["Read last week for every store and channel", "Write the three biggest moves and their causes", "Propose one action for each"], "rules": [], "stores": [], "skillStatus": "draft", "priority": 2, "lastRun": ""},
            {"title": "Checkout watch", "summary": "Checks every day that shoppers who reach checkout still finish; warns the same day if they stop.", "ask": "Check the checkout", "steps": ["Compare today's checkout completion with its usual", "Place a test order if it dropped", "Report what broke"], "rules": ["Test orders are cancelled straight away"], "stores": ["TDO"], "skillStatus": "draft", "priority": 3, "lastRun": ""},
            {"title": "Source tagging", "summary": "Makes sure every email, ad and social link carries a tag so sales stop landing in 'no source'.", "ask": "Check link tags", "steps": ["List links without UTM tags in Klaviyo, ads and social bios", "Add the tags", "Report the share of sales with no source next month"], "rules": [], "stores": [], "skillStatus": "draft", "priority": 4, "lastRun": ""},
        ],
    }


SOURCE = Source(key=PAGE, section="products", load=load, workspace=workspace)
