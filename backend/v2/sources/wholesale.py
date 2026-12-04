"""Wholesale · every wholesale buyer across WDO, KOS, IA and Faire.

Reads the synced `customer_master` (one row per customer per store) and the
work log `customer_reach_outs` (date, who, channel, worked, what happened).
Each buyer is checked: gone quiet against their own reorder rhythm, first
order with no reorder, top accounts nobody has contacted, new sign-ups with no
order. The pop-up has Customer info, Analytics (spend by month, top orders)
and Work (the log, with a form to add to it).
"""

from __future__ import annotations

import json
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any

from database import get_db
from v2 import store
from v2 import live
from v2.contract import Field, Source, row

PAGE = "wholesale"
STORES = [("WDO", "WDO"), ("KOS", "KOS"), ("IA", "IA"), ("FAIRE", "Faire")]
STORE_LABEL = dict(STORES)
SEGMENTS = [("active", "Buying"), ("slipping", "Gone quiet"), ("lost", "Lost (1 yr+)"), ("lead", "Signed up, no order")]

FIELDS = [
    Field("store", "Store"),
    Field("company", "Company"),
    Field("contact", "Contact"),
    Field("spend_365", "Spend 12 mo", "currency", "sum", "What they spent in the last 12 months"),
    Field("orders", "Orders", "number", "sum", "All orders, ever"),
    Field("aov", "Avg order", "currency"),
    Field("last_order", "Last order", "date"),
    Field("days_since", "Days since", "number", description="Days since the last order"),
    Field("rhythm", "Usual gap", "number", description="Their usual days between orders"),
    Field("lifetime", "Lifetime", "currency", "sum"),
    Field("country", "Country"),
    Field("channel", "Talk on"),
    Field("worked", "Reach-outs", "number", "sum", "Reach-outs logged in Work"),
    Field("last_contact", "Last contact", "date"),
]

WORK_LISTS = [
    ("quiet", "Gone quiet", "Ordered before, now past their usual gap", "red", lambda r: r["segment"] == "slipping"),
    ("first", "One order, no reorder", "First order 30–120 days ago", "amber", lambda r: r["orders"] == 1 and 30 <= (r["days_since"] or 0) <= 120),
    ("top", "Top accounts not contacted", "$3k+ a year, no reach-out in 60 days", "amber", lambda r: r["spend_365"] >= 3000 and not _recent(r["last_contact"], 60)),
    ("lead", "Signed up, no order", "New in the last 60 days", "blue", lambda r: r["segment"] == "lead"),
]


def _d(s: Any) -> date | None:
    if not s:
        return None
    try:
        return date.fromisoformat(str(s)[:10])
    except ValueError:
        return None


def _recent(d: str | None, days: int) -> bool:
    x = _d(d)
    return bool(x and (date.today() - x).days <= days)


LIVE_STORES = {"WDO": "WDO", "KOS": "KOS", "IA": "IA"}


def _fresh_orders(rows: list[Any]) -> dict[str, dict[str, Any]]:
    """Per Shopify customer id: orders placed since that store's stored numbers, live."""
    since: dict[str, str] = {}
    for r in rows:
        if r["store"] in LIVE_STORES and r["metrics_as_of"]:
            since[r["store"]] = max(since.get(r["store"], ""), str(r["metrics_as_of"]))
    out: dict[str, dict[str, Any]] = {}
    for st, at in since.items():
        orders, _info = live.shopify_orders_since(LIVE_STORES[st], at.replace("+00:00", "Z"))
        for o in orders:
            if not o["customer_gid"]:
                continue
            c = out.setdefault(o["customer_gid"], {"n": 0, "sum": 0.0, "last": ""})
            c["n"] += 1
            c["sum"] += o["total"]
            c["last"] = max(c["last"], o["created_at"])
    # Faire buyers: orders placed after the newest stored Faire order (the buyer id is "faire:" + Faire's retailer id).
    last_faire = max((str(r["last_order_date"] or "") for r in rows if r["store"] == "FAIRE"), default="")
    if last_faire:
        from datetime import date as _d, timedelta as _td

        since_f = (_d.fromisoformat(last_faire[:10]) + _td(days=1)).isoformat()
        for o in live.faire_orders(since_f)[0]:
            if o["retailer_id"]:
                c = out.setdefault("faire:" + o["retailer_id"], {"n": 0, "sum": 0.0, "last": ""})
                c["n"] += 1
                c["sum"] += o["gross"]
                c["last"] = max(c["last"], o["created_at"])
    return out


def _records() -> list[dict[str, Any]]:
    today = date.today()
    since_lead = (today - timedelta(days=60)).isoformat()
    with get_db() as conn:
        rows = conn.execute(
            """SELECT id, store, customer_name,
                 COALESCE(NULLIF(TRIM(customer_company_override),''), customer_company) AS company,
                 COALESCE(NULLIF(TRIM(customer_email_override),''), customer_email) AS email,
                 COALESCE(NULLIF(TRIM(customer_phone_override),''), customer_phone) AS phone,
                 COALESCE(NULLIF(TRIM(customer_address_override),''), customer_address) AS address,
                 customer_city, customer_province, customer_zip,
                 COALESCE(NULLIF(TRIM(customer_country_override),''), customer_country) AS country,
                 communication_preference, communication_notes, customer_links, manager_notes, agent_notes,
                 total_spend_365d, aov, lifetime_spend, lifetime_orders_count, frequency,
                 last_order_date, first_order_date, registered_at, shopify_revenue_daily, shopify_top_orders,
                 source_customer_id, metrics_as_of
               FROM customer_master
               WHERE store IN ('WDO','KOS','IA','FAIRE')
                 AND (COALESCE(lifetime_spend,0) > 0 OR COALESCE(total_spend_365d,0) > 0 OR COALESCE(lifetime_orders_count,0) > 0
                      OR substr(COALESCE(registered_at,''),1,10) >= ?)""",
            (since_lead,),
        ).fetchall()
        work = {
            r["customer_id"]: (r["n"], r["last"])
            for r in conn.execute("SELECT customer_id, COUNT(*) n, MAX(substr(occurred_at,1,10)) last FROM customer_reach_outs WHERE customer_id IS NOT NULL GROUP BY customer_id")
        }
    # Fresh from Shopify: orders placed after each store's stored numbers were taken add to those buyers.
    fresh = _fresh_orders(rows)
    out = []
    for r in rows:
        r = dict(r)
        add = fresh.get(r["source_customer_id"])
        if add:
            r["lifetime_orders_count"] = int(r["lifetime_orders_count"] or r["frequency"] or 0) + add["n"]
            r["lifetime_spend"] = (r["lifetime_spend"] or 0) + add["sum"]
            r["total_spend_365d"] = (r["total_spend_365d"] or 0) + add["sum"]
            r["last_order_date"] = max(str(r["last_order_date"] or ""), add["last"][:10])
            r["first_order_date"] = r["first_order_date"] or add["last"][:10]
            r["aov"] = r["lifetime_spend"] / r["lifetime_orders_count"] if r["lifetime_orders_count"] else r["aov"]
        last = _d(r["last_order_date"])
        first = _d(r["first_order_date"])
        orders = int(r["lifetime_orders_count"] or r["frequency"] or 0)
        days = (today - last).days if last else None
        rhythm = None
        if orders >= 2 and first and last and last > first:
            rhythm = max(14, round((last - first).days / (orders - 1)))
        if not orders and not (r["lifetime_spend"] or 0):
            seg = "lead"
        elif days is not None and days > 365:
            seg = "lost"
        elif days is not None and days > max(60, 2 * (rhythm or 45)):
            seg = "slipping"
        else:
            seg = "active"
        n, last_contact = work.get(r["id"], (0, None))
        out.append({
            "id": str(r["id"]), "cid": r["id"], "store": r["store"], "store_label": STORE_LABEL.get(r["store"], r["store"]),
            "name": (r["customer_name"] or "").strip(), "company": (r["company"] or "").strip(),
            "email": r["email"] or "", "phone": r["phone"] or "", "address": r["address"] or "",
            "city": r["customer_city"] or "", "province": r["customer_province"] or "", "zip": r["customer_zip"] or "",
            "country": r["country"] or "", "channel": r["communication_preference"] or "",
            "comm_notes": r["communication_notes"] or "", "links": r["customer_links"] or "",
            "manager_notes": r["manager_notes"] or "", "agent_notes": r["agent_notes"] or "",
            "spend_365": round(r["total_spend_365d"] or 0, 2), "aov": round(r["aov"] or 0, 2),
            "lifetime": round(r["lifetime_spend"] or 0, 2), "orders": orders,
            "last_order": r["last_order_date"] or "", "first_order": r["first_order_date"] or "",
            "registered": (r["registered_at"] or "")[:10], "days_since": days, "rhythm": rhythm,
            "segment": seg, "worked": n, "last_contact": last_contact,
            "daily": r["shopify_revenue_daily"], "top": r["shopify_top_orders"],
        })
    return out


def _findings(rec: dict[str, Any]) -> list[dict[str, Any]]:
    who = rec["company"] or rec["name"] or "this buyer"
    f: list[dict[str, Any]] = []
    if rec["segment"] == "slipping":
        big = rec["spend_365"] >= 2000
        f.append({
            "key": "gone-quiet", "label": "Gone quiet", "severity": "problem" if big else "attention",
            "message": f"No order in {rec['days_since']} days; they usually reorder every {rec['rhythm'] or '~45'} days.",
            "source": "Orders", "task_title": f"Win back {who}",
            "fix": [
                f"Look at what {who} bought before and pick 6 new arrivals in the same styles and price range",
                f"Write a short personal message on {rec['channel'] or 'their usual channel'} with the picks and a reorder link",
                "Send it after you approve it, then log it in Work",
                "Follow up in 5 days if there's no answer",
            ],
            "human": "A sales rep calls if it's a top account." if big else "",
        })
    if rec["orders"] == 1 and rec["days_since"] is not None and 30 <= rec["days_since"] <= 120:
        f.append({
            "key": "no-reorder", "label": "One order, no reorder", "severity": "attention",
            "message": f"First order {rec['days_since']} days ago and nothing since.",
            "source": "Orders", "task_title": f"Get {who}'s second order",
            "fix": [
                "Ask how the first order sold in their shop",
                "Send the best sellers in the styles they bought, with sizes in stock",
                "Offer to hold a reorder for 48 hours",
                "Log the answer in Work",
            ],
            "human": "",
        })
    if rec["spend_365"] >= 3000 and not _recent(rec["last_contact"], 60):
        f.append({
            "key": "not-contacted", "label": "Top account, no contact", "severity": "attention",
            "message": f"${rec['spend_365']:,.0f} in 12 months and no reach-out logged in 60 days.",
            "source": "Work log", "task_title": f"Check in with {who}",
            "fix": [
                "Draft a check-in with this season's new styles and their best sellers back in stock",
                "Send it on their usual channel after you approve it",
                "Log it in Work",
            ],
            "human": "Someone owns this account and makes the call.",
        })
    if rec["segment"] == "lead":
        f.append({
            "key": "lead", "label": "Signed up, no order", "severity": "attention",
            "message": f"Signed up {rec['registered'] or 'recently'} and hasn't ordered.",
            "source": "Store", "task_title": f"Turn {who} into a first order",
            "fix": [
                "Check the sign-up is a real shop (website or Instagram)",
                "Send the welcome line sheet with minimums and shipping times",
                "Follow up in 3 days and log it in Work",
            ],
            "human": "",
        })
    return f


def _health(rec: dict[str, Any], live: list[dict[str, Any]]) -> str:
    if rec["segment"] == "lost":
        return "idle"
    if any(x["severity"] == "problem" for x in live):
        return "problem"
    if live:
        return "attention"
    return "good"


def _review(rec: dict[str, Any], live: list[dict[str, Any]]) -> dict[str, Any]:
    good = []
    if rec["segment"] == "active" and rec["orders"]:
        good.append(f"Ordering on rhythm: last order {rec['days_since']} days ago.")
    if rec["spend_365"]:
        good.append(f"${rec['spend_365']:,.0f} in the last 12 months over {rec['orders']} orders.")
    if not live:
        return {"verdict": "Lost" if rec["segment"] == "lost" else "On track", "tone": "idle" if rec["segment"] == "lost" else "good", "good": good, "wrong": [], "next": ""}
    return {"verdict": live[0]["label"], "tone": live[0]["severity"], "good": good,
            "wrong": [x["message"] for x in live], "next": live[0]["fix"][0]}


def _fields(rec: dict[str, Any]) -> dict[str, Any]:
    return {
        "store": rec["store_label"], "company": rec["company"], "contact": rec["name"],
        "spend_365": rec["spend_365"], "orders": rec["orders"], "aov": rec["aov"] or None,
        "last_order": rec["last_order"] or None, "days_since": rec["days_since"], "rhythm": rec["rhythm"],
        "lifetime": rec["lifetime"], "country": rec["country"], "channel": rec["channel"],
        "worked": rec["worked"], "last_contact": rec["last_contact"],
    }


def _months(daily: str | None) -> list[dict[str, Any]]:
    try:
        days = json.loads(daily or "[]")
    except ValueError:
        return []
    by: dict[str, dict[str, float]] = {}
    for d in days:
        m = str(d.get("date", ""))[:7]
        if not m:
            continue
        x = by.setdefault(m, {"revenue": 0.0, "orders": 0})
        x["revenue"] += float(d.get("revenue") or 0)
        x["orders"] += int(d.get("orders") or 0)
    # The last 12 months, empty ones included, so gaps show.
    today = date.today().replace(day=1)
    out = []
    for i in range(11, -1, -1):
        y, mo = today.year, today.month - i
        while mo <= 0:
            mo += 12
            y -= 1
        key = f"{y}-{mo:02d}"
        v = by.get(key, {"revenue": 0.0, "orders": 0})
        out.append({"month": key, "revenue": round(v["revenue"], 2), "orders": v["orders"]})
    return out


def _top(top: str | None) -> list[dict[str, Any]]:
    try:
        items = json.loads(top or "[]")
    except ValueError:
        return []
    return [{"name": t.get("order_name"), "date": str(t.get("created_at") or "")[:10], "revenue": round(float(t.get("revenue") or 0), 2)} for t in items[:8]]


def _work(cid: int) -> list[dict[str, Any]]:
    with get_db() as conn:
        rows = conn.execute(
            "SELECT id, occurred_at, author_name, channel, worked, outcome, notes FROM customer_reach_outs WHERE customer_id=? ORDER BY julianday(occurred_at) DESC, id DESC LIMIT 100",
            (cid,),
        ).fetchall()
        outcomes = {r["key"]: r["label"] for r in conn.execute("SELECT key, label FROM customer_reach_out_outcomes")}
        channels = {r["key"]: r["label"] for r in conn.execute("SELECT key, label FROM customer_reach_out_channels")}
    from services.customer_reach_outs import CHANNELS

    labels = {**CHANNELS, **channels}
    return [{"id": r["id"], "date": str(r["occurred_at"])[:16].replace("T", " "), "who": r["author_name"],
             "channel": labels.get(r["channel"], r["channel"]), "worked": bool(r["worked"]),
             "outcome": outcomes.get(r["outcome"], (r["outcome"] or "").replace("_", " ").capitalize()), "notes": r["notes"] or ""} for r in rows]


def _options() -> dict[str, Any]:
    from services.customer_reach_outs import CHANNELS

    with get_db() as conn:
        ch = {**CHANNELS, **{r["key"]: r["label"] for r in conn.execute("SELECT key, label FROM customer_reach_out_channels")}}
        oc = {r["key"]: r["label"] for r in conn.execute("SELECT key, label FROM customer_reach_out_outcomes")}
    return {"channels": [{"key": k, "label": v} for k, v in ch.items()], "outcomes": [{"key": k, "label": v} for k, v in oc.items()]}


def load(q: str = "", store_key: str = "", status: str = "", group: str = "", sort: str = "spend_365",
         desc: bool = True, offset: int = 0, limit: int = 100, focus: str = "", **_: Any) -> dict[str, Any]:
    recs = _records()
    meta_all = store.all_meta(PAGE)
    items = []
    for rec in recs:
        f = _findings(rec)
        dismissed = (meta_all.get(rec["id"]) or {}).get("dismissed", {})
        live = [x for x in f if x["key"] not in dismissed]
        items.append((rec, f, live, _health(rec, live)))

    ql = q.strip().lower()

    def keep(it: tuple) -> bool:
        rec = it[0]
        if ql and not any(ql in str(rec.get(k) or "").lower() for k in ("name", "company", "email", "phone", "city", "country")):
            return False
        if store_key and rec["store"] != store_key:
            return False
        if group and rec["segment"] != group:
            return False
        return True

    scoped = [it for it in items if keep(it)]
    lists, chosen = [], None
    for key, label, hint, tone, test in WORK_LISTS:
        hits = [it for it in scoped if test(it[0])]
        lists.append({"key": key, "label": label, "hint": hint, "tone": tone, "count": len(hits),
                      "value": round(sum(it[0]["spend_365"] for it in hits)), "value_label": "a year"})
        if focus == key:
            chosen = hits
    if chosen is not None:
        scoped = chosen
    counts = {h: sum(1 for it in scoped if it[3] == h) for h in ("problem", "attention", "good", "idle")}
    if status:
        scoped = [it for it in scoped if it[3] == status]

    rank = {"problem": 3, "attention": 2, "good": 1, "idle": 0}

    def sort_key(it: tuple) -> Any:
        rec, _f, _l, health = it
        if sort == "_health":
            return (rank[health], rec["spend_365"])
        if sort == "name":
            return (rec["company"] or rec["name"]).lower()
        return _fields(rec).get(sort)

    with_val = [it for it in scoped if sort_key(it) not in (None, "")]
    without = [it for it in scoped if sort_key(it) in (None, "")]
    try:
        with_val.sort(key=sort_key, reverse=desc)
    except TypeError:
        with_val.sort(key=lambda it: str(sort_key(it)), reverse=desc)
    ordered = with_val + without

    rows = []
    for rec, f, live, _h in ordered[offset: offset + limit]:
        r = row(rec["id"], _fields(rec), group=rec["segment"], title=rec["company"] or rec["name"] or rec["email"],
                subtitle=" · ".join(x for x in [rec["name"] if rec["company"] else "", rec["store_label"], ", ".join(x for x in [rec["city"], rec["province"]] if x)] if x),
                findings=f, review=_review(rec, live))
        r["detail"] = {"wholesale": {k: rec[k] for k in ("cid", "store", "store_label", "name", "company", "email", "phone", "address", "city", "province", "zip", "country", "channel", "comm_notes", "links", "manager_notes", "agent_notes", "first_order", "registered", "segment")}}
        rows.append(r)

    seg_counts = {k: sum(1 for it in items if it[0]["segment"] == k) for k, _ in SEGMENTS}
    buyers = [it[0] for it in scoped if it[0]["orders"]]
    week = (date.today() - timedelta(days=7)).isoformat()
    with get_db() as conn:
        worked_week = conn.execute("SELECT COUNT(*) FROM customer_reach_outs WHERE substr(occurred_at,1,10) >= ?", (week,)).fetchone()[0]
    return {
        "fields": [x.to_dict() for x in FIELDS],
        "rows": rows,
        "meta": {
            "total": len(ordered), "offset": offset, "limit": limit, "server": True,
            "health_counts": counts,
            "totals": {
                "buyers": len(buyers),
                "active": sum(1 for r in buyers if r["segment"] == "active"),
                "quiet": sum(1 for r in buyers if r["segment"] == "slipping"),
                "spend": round(sum(r["spend_365"] for r in buyers)),
                "aov": round(sum(r["aov"] for r in buyers if r["aov"]) / max(1, sum(1 for r in buyers if r["aov"]))),
                "worked_week": worked_week,
            },
            "stores": [label for _, label in STORES],
            "store_keys": {label: k for k, label in STORES},
            "groups": [{"key": k, "label": f"{label} ({seg_counts[k]:,})"} for k, label in SEGMENTS if seg_counts.get(k)],
            "lists": lists,
            "work_options": _options(),
            "data_through": max((it[0]["last_order"] for it in items if it[0]["last_order"]), default=None),
        },
    }


def detail(row_id: str, **_: Any) -> dict[str, Any]:
    """Analytics + Work for one buyer (loaded when the pop-up opens)."""
    with get_db() as conn:
        r = conn.execute("SELECT shopify_revenue_daily, shopify_top_orders FROM customer_master WHERE id=?", (int(row_id),)).fetchone()
    if not r:
        raise ValueError("Unknown customer")
    return {"months": _months(r["shopify_revenue_daily"]), "top": _top(r["shopify_top_orders"]), "work": _work(int(row_id))}


def create(data: dict[str, Any], user: dict | None = None) -> dict[str, Any]:
    """Log one reach-out in Work (same table and rules as the old Wholesale page)."""
    from services.customer_reach_outs import ReachOutCreate, create_entry

    user = user or {}
    entry = ReachOutCreate(
        customer_id=int(data.get("customer_id") or 0),
        request_id=uuid.uuid4(),
        occurred_at=str(data.get("occurred_at") or datetime.now(timezone.utc).isoformat()),
        author_name=str(data.get("author") or user.get("name") or user.get("email") or "").strip() or "Someone",
        channel=str(data.get("channel") or ""),
        worked=bool(data.get("worked", True)),
        outcome=str(data.get("outcome") or ""),
        notes=str(data.get("notes") or "")[:500],
    )
    return create_entry(entry, user)


def workspace(**_: Any) -> dict[str, Any]:
    from pathlib import Path

    try:
        return json.loads((Path(__file__).resolve().parent.parent / "data" / "wholesale_workspace.json").read_text())
    except (OSError, ValueError):
        return {}


SOURCE = Source(key=PAGE, section="customer_master", load=load, workspace=workspace, extra={"create": create, "detail": detail})
