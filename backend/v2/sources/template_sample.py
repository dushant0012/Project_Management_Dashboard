"""Template · made-up records for the AI master template page.

Every number here is sample data, so the template's layout (Sheet, Board and
Audit views, the top blocks, the pop-up template) can be seen and designed
without touching a real page. Nothing is read from or written to a store.
"""

from __future__ import annotations

import random
from datetime import date, timedelta
from typing import Any

from v2.contract import Field, Source, row

PAGE = "template"
STORES = ["TDO", "WDO", "KOS", "IA"]
GROUPS = [("dresses", "Dresses"), ("gowns", "Gowns"), ("accessories", "Accessories")]
STATUS = ["Active", "Draft", "Archived"]
OWNERS = ["Shweta", "Prabhdeep", "Farzan", ""]

FIELDS = [
    Field("store", "Store", "status"),
    Field("status", "Status", "status"),
    Field("owner", "Owner"),
    Field("sold", "Sold", "currency", "sum", "Sample: sold in the chosen dates"),
    Field("orders", "Orders", "number", "sum"),
    Field("visits", "Visits", "number", "sum"),
    Field("buy_rate", "Buy rate", "percent", description="Sample: visits that end in an order"),
    Field("returns", "Returns", "currency", "sum"),
    Field("stock", "Stock", "number", "sum"),
    Field("updated", "Updated", "date"),
]


def _records() -> list[dict[str, Any]]:
    rnd = random.Random(7)  # the same sample every time
    out = []
    for i in range(1, 25):
        group = GROUPS[i % len(GROUPS)]
        visits = rnd.randint(300, 9000)
        orders = rnd.randint(0, max(1, visits // 60))
        sold = round(orders * rnd.uniform(60, 240), 2)
        rec = {
            "id": f"sample-{i}",
            "name": f"Sample record {i}",
            "group": group[0],
            "store": STORES[i % len(STORES)],
            "status": STATUS[i % len(STATUS)] if i % 5 else "Active",
            "owner": OWNERS[i % len(OWNERS)],
            "sold": sold,
            "orders": orders,
            "visits": visits,
            "buy_rate": round(orders / visits * 100, 2) if visits else 0,
            "returns": round(sold * rnd.uniform(0, 0.35), 2),
            "stock": rnd.randint(0, 140),
            "updated": f"2026-11-{(i % 28) + 1:02d}",
        }
        rec["prev"] = {"sold": round(sold * rnd.uniform(0.6, 1.4), 2), "orders": max(0, orders + rnd.randint(-8, 8)), "visits": int(visits * rnd.uniform(0.7, 1.3))}
        rec["trend"] = _trend(i, rec)
        out.append(rec)
    return out


WEEKS = 12
_WEEK_END = date(2026, 11, 29)


def _trend(i: int, rec: dict[str, Any]) -> dict[str, Any]:
    """Week-by-week sample numbers for the line charts: this period and the one before."""
    rnd = random.Random(1000 + i)  # its own seed, so the totals above never change
    labels = [(_WEEK_END - timedelta(weeks=WEEKS - 1 - w)).strftime("%b %d") for w in range(WEEKS)]

    def walk(total: float, prev_total: float, whole: bool) -> tuple[list[float], list[float]]:
        def one(t: float) -> list[float]:
            drift = rnd.uniform(-0.4, 0.4)
            raw = [max(0.0, (1 + drift * (w / WEEKS - 0.5)) * rnd.uniform(0.6, 1.4)) for w in range(WEEKS)]
            k = t / (sum(raw) or 1) if whole else t / ((sum(raw) / WEEKS) or 1)
            return [round(x * k, 2) for x in raw]
        return one(total), one(prev_total)

    series: dict[str, list[float]] = {}
    prev: dict[str, list[float]] = {}
    for key in ("sold", "orders", "visits", "returns"):
        series[key], prev[key] = walk(rec[key], rec.get("prev", {}).get(key, rec[key] * rnd.uniform(0.7, 1.3)), True)
    series["buy_rate"], prev["buy_rate"] = walk(rec["buy_rate"], rec["buy_rate"] * rnd.uniform(0.7, 1.3), False)
    start = rec["stock"] + rnd.randint(10, 60)
    series["stock"] = [round(start - (start - rec["stock"]) * w / (WEEKS - 1)) for w in range(WEEKS)]
    return {"labels": labels, "series": series, "prev": prev}


def _findings(rec: dict[str, Any]) -> list[dict[str, Any]]:
    f = []
    if rec["stock"] < 10:
        f.append({"key": "low-stock", "label": "Running out", "severity": "problem", "source": "Sample",
                  "message": f"Only {rec['stock']} left (sample).", "task_title": f"Restock {rec['name']}",
                  "fix": ["Check the vendor's stock", "Reorder", "Update the listing"], "human": ""})
    if rec["returns"] > rec["sold"] * 0.25 and rec["sold"]:
        f.append({"key": "returns", "label": "High returns", "severity": "attention", "source": "Sample",
                  "message": "More than a quarter came back (sample).", "task_title": f"Look at returns on {rec['name']}",
                  "fix": ["Read the return reasons", "Fix the size chart or photos"], "human": ""})
    return f


def _health(f: list[dict[str, Any]]) -> str:
    if any(x["severity"] == "problem" for x in f):
        return "problem"
    return "attention" if f else "good"


def _children(rec: dict[str, Any]) -> list[dict[str, Any]]:
    """Two sub-rows per record, so the Audit view has sub-sections to open."""
    out = []
    for n, size in enumerate(("Size S–M", "Size L–XL")):
        share = 0.55 if n == 0 else 0.45
        out.append(row(f"{rec['id']}-{n}", {
            "store": rec["store"], "status": rec["status"], "owner": rec["owner"],
            "sold": round(rec["sold"] * share, 2), "orders": round(rec["orders"] * share), "visits": round(rec["visits"] * share),
            "buy_rate": rec["buy_rate"], "returns": round(rec["returns"] * share, 2), "stock": round(rec["stock"] * share), "updated": rec["updated"],
        }, parent_id=rec["id"], group=rec["group"], title=size, subtitle=rec["name"]))
    return out


def load(q: str = "", store_key: str = "", status: str = "", group: str = "", sort: str = "sold", desc: bool = True,
         offset: int = 0, limit: int = 100, focus: str = "", **_: Any) -> dict[str, Any]:
    items = [(r, _findings(r)) for r in _records()]
    ql = q.strip().lower()
    items = [it for it in items if (not ql or ql in it[0]["name"].lower()) and (not store_key or it[0]["store"] == store_key) and (not group or it[0]["group"] == group)]
    lists_def = [("low", "Running out", "Under 10 left", "red", lambda r, f: r["stock"] < 10),
                 ("returns", "High returns", "A quarter or more came back", "amber", lambda r, f: any(x["key"] == "returns" for x in f)),
                 ("top", "Best sellers", "Top sold in the sample", "green", lambda r, f: r["sold"] > 1500)]
    lists = []
    for key, label, hint, tone, test in lists_def:
        hits = [it for it in items if test(*it)]
        lists.append({"key": key, "label": label, "hint": hint, "tone": tone, "count": len(hits), "value": round(sum(it[0]["sold"] for it in hits)), "value_label": "sold"})
        if focus == key:
            items = hits
    counts = {h: sum(1 for it in items if _health(it[1]) == h) for h in ("problem", "attention", "good", "idle")}
    if status:
        items = [it for it in items if _health(it[1]) == status]
    key = sort if sort in {f.key for f in FIELDS} else "sold"
    items.sort(key=lambda it: (it[0].get(key) is None, it[0].get(key) or 0) if not isinstance(it[0].get(key), str) else (False, it[0][key]), reverse=desc)

    rows: list[dict[str, Any]] = []
    for rec, f in items[offset: offset + limit]:
        fields = {k: rec[k] for k in ("store", "status", "owner", "sold", "orders", "visits", "buy_rate", "returns", "stock", "updated")}
        r = row(rec["id"], fields, group=rec["group"], title=rec["name"], subtitle=f"{rec['store']} · {rec['owner'] or 'No owner'}", findings=f)
        r["prev"] = rec["prev"]
        r["trend"] = rec["trend"]
        rows.append(r)
        rows.extend(_children(rec))
    shown = [it[0] for it in items]
    return {
        "fields": [f.to_dict() for f in FIELDS],
        "rows": rows,
        "meta": {
            "total": len(items), "offset": offset, "limit": limit, "server": True,
            "health_counts": counts,
            "totals": {
                "records": len(items),
                "sold": round(sum(r["sold"] for r in shown), 2),
                "orders": sum(r["orders"] for r in shown),
                "visits": sum(r["visits"] for r in shown),
                "returns": round(sum(r["returns"] for r in shown), 2),
            },
            "stores": STORES,
            "store_keys": {s: s for s in STORES},
            "groups": [{"key": k, "label": label} for k, label in GROUPS],
            "lists": lists,
            "sample_note": "Sample numbers: everything on this template is made up to show the layout.",
        },
    }


def workspace(**_: Any) -> dict[str, Any]:
    return {
        "goal": "Sample goal: grow sales on every store with no broken listings.",
        "team": {"bot": "Sample bot", "lead": "Sample designer", "owner": "Sample owner", "direction": "Sample direction for the team."},
        "numbers": [{"label": "Sample number", "now": "42", "target": "60", "note": "Made up"}],
        "audits": [
            {"id": "au-sample-1", "name": "Sample audit: stock check", "find": "Styles about to run out", "freq": "weekly", "status": "active",
             "checks": "Stock under 10", "where": "All stores", "lastResult": ["3 styles under 10", "1 style at 0"], "priority": 1},
            {"id": "au-sample-2", "name": "Sample audit: returns", "find": "Styles that come back a lot", "freq": "monthly", "status": "planned", "priority": 2},
        ],
        "skills": [
            {"title": "Sample skill: weekly report", "summary": "Builds a sample weekly report.", "ask": "Run the weekly report", "steps": ["Pull the numbers", "Write the summary"], "stores": ["TDO"], "skillStatus": "ready", "priority": 1},
            {"title": "Sample skill: restock list", "summary": "Lists styles to reorder.", "steps": ["Find low stock", "Group by vendor"], "stores": ["TDO", "WDO"], "skillStatus": "draft", "priority": 2},
        ],
    }


SOURCE = Source(key=PAGE, section="products", load=load, workspace=workspace)
