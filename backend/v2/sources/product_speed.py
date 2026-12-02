"""How fast a product sells, fairly: against its age and against how many
people saw it, not against the all-time best sellers.

Two ways to make a fast product stand out (both are shown):

  A. Speed for its age. Units a week since it went live (or the last 30
     days if it's older), divided by the pace to expect. For a new style
     (under 90 days) that is what a typical selling style of the same age
     does; for an older one it is its own usual pace over the past year.
     So an old best seller that sells what it always sells scores about 1×,
     and a new style selling 5 a week scores far above it.

  B. Pull. Sales per 100 views, against the store's usual. A style few
     people saw that still sells has pull: it would sell more if promoted.
     An old best seller with lots of traffic scores normal here.

From those: a Fast label, a Slow label (stock that isn't moving, and whether
people saw it or not), a Returns label, and one line on what to do (reorder,
promote, lower the price, get it seen, stop promoting).

Sold counts every channel, retail and wholesale together.
"""

from __future__ import annotations

from datetime import date
from statistics import median
from typing import Any

# Vendors whose stock is ours (a markdown only makes sense on stock we own).
OWN_STOCK = {"the dress outlet", "kos couture"}
BANDS = ((30, "first month"), (90, "first 3 months"), (365, "first year"), (10**6, "over a year"))


def _band(age: int | None) -> int:
    if age is None:
        return 3
    return next(i for i, (top, _) in enumerate(BANDS) if age <= top)


def _per_week(rec: dict[str, Any], age: int | None) -> float:
    days = 30 if age is None else min(30, max(age, 7))
    return rec["sold"][30] / days * 7


def norms(catalogue: list[dict[str, Any]], live) -> dict[str, Any]:
    """What's normal, worked out from the catalogue itself (once per cache)."""
    created = [r["created"] for r in catalogue if r["created"]]
    today = date.today()
    newest = date.fromisoformat(max(created)) if created else today
    # If the product data is older than two weeks (a local copy), ages count from the data's own last day.
    ref = newest if (today - newest).days > 14 else today
    by_band: dict[int, list[float]] = {0: [], 1: [], 2: [], 3: []}
    sold = views = 0
    seller_views = []
    for r in catalogue:
        if not live(r):
            continue
        age = (ref - date.fromisoformat(r["created"])).days if r["created"] else None
        if r["sold"][30] > 0:
            by_band[_band(age)].append(_per_week(r, age))
            seller_views.append(r["views"][30])
        if r["views"][30] >= 30:
            sold += r["sold"][30]
            views += r["views"][30]
    seller_views.sort()
    return {
        "ref": ref,
        "speed": {b: (median(v) if v else 0.25) for b, v in by_band.items()},
        "pull": (sold / views * 100) if views else 0.5,
        "low_views": seller_views[len(seller_views) // 2] if seller_views else 100,
    }


def speed(rec: dict[str, Any], n: dict[str, Any], is_live: bool) -> dict[str, Any]:
    age = (n["ref"] - date.fromisoformat(rec["created"])).days if rec["created"] else None
    s30, s90, v30, stock = rec["sold"][30], rec["sold"][90], rec["views"][30], rec["inventory"]
    per_week = _per_week(rec, age)
    band = _band(age)
    # What pace to expect. A style with history is measured against its own usual
    # (so an old best seller scores about 1); a new one against other new styles.
    expected, basis = n["speed"][band], f"a normal style in its {BANDS[band][1]}"
    if age is not None and age > 90:
        weeks_before = (min(age, 365) - 30) / 7
        own = (rec["sold"][365] - s30) / weeks_before if weeks_before > 0 else 0
        if own >= 0.25:
            expected, basis = own, "its own usual pace"
    speed_x = per_week / expected if expected else None
    pull = s30 / v30 * 100 if v30 >= 30 else None
    pull_x = pull / n["pull"] if pull is not None and n["pull"] else None
    usual = (s90 - s30) / 2
    own_stock = (rec["vendor"] or "").casefold() in OWN_STOCK
    cover = stock / per_week if per_week > 0 else None
    rr = rec["returns"].get(90)
    rr = rr if rr is not None else rec["returns"].get(30)

    fast = ""
    if is_live and s30 >= 3:
        if age is not None and age <= 90 and (speed_x or 0) >= 2:
            fast = "New and fast"
        elif (pull_x or 0) >= 2 and v30 <= max(n["low_views"], 150):
            fast = "Sells without promotion"
        elif s30 >= 5 and (age is None or age > 90) and (speed_x or 0) >= 1.5 and s30 >= 1.3 * max(usual, 1):
            fast = "Speeding up"

    slow, seen = "", v30 >= 100
    # Vendor stock nobody looks at isn't ours to worry about; our own stock always is.
    if is_live and stock >= 5 and (age is None or age >= 60) and (own_stock or seen):
        if s90 == 0:
            slow = "Not moving"
        elif cover is not None and cover > 26:
            slow = "Overstocked" if s30 >= 10 else "Too slow"

    returns = "High returns" if rr is not None and rr >= 30 and s90 >= 5 else ""

    if returns:
        todo = "Fix returns before promoting" if fast else "Stop promoting; fix fit or photos"
    elif fast:
        if stock <= 0:
            todo = "Reorder now: sold out"
        elif cover is not None and cover < 6:
            wk = max(1, round(cover))
            todo = f"Reorder: {wk} week{'s' if wk != 1 else ''} of stock"
        elif fast == "Sells without promotion" or v30 < 200:
            todo = "Promote it"
        else:
            todo = "Keep it in stock"
    elif slow == "Overstocked":
        todo = "Don't reorder yet"
    elif slow:
        todo = ("Lower the price" if seen else "Get it seen first") if own_stock else "Move it down"
    else:
        todo = ""

    return {"age": age, "per_week": round(per_week, 1) if s30 else 0.0, "speed_x": round(speed_x, 1) if speed_x and s30 else None,
            "pull": round(pull, 1) if pull is not None else None, "pull_x": round(pull_x, 1) if pull_x and s30 else None,
            "fast": fast, "slow": slow, "seen": seen, "own": own_stock, "basis": basis, "cover": round(cover) if cover is not None else None,
            "returns": returns, "rr": rr, "todo": todo, "band": BANDS[band][1], "usual": usual}


def findings(rec: dict[str, Any], sp: dict[str, Any], price: float | None) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    style, s30, v30, stock = rec["style"], rec["sold"][30], rec["views"][30], rec["inventory"]

    def add(key: str, label: str, severity: str, message: str, fix: list[str], human: str = "", title: str = "") -> None:
        out.append({"key": key, "label": label, "severity": severity, "message": message, "source": "Sales speed", "fix": fix, "human": human, "task_title": title})

    pace = f"{sp['per_week']:g} a week" + (f", {sp['speed_x']:g}× {sp['basis']}" if sp["speed_x"] and sp["speed_x"] >= 1.5 else "")
    if sp["fast"] and not sp["returns"]:
        if stock <= 0 or (sp["cover"] is not None and sp["cover"] < 6):
            wk = max(1, sp["cover"] or 1)
            left = "It's sold out." if stock <= 0 else f"{stock} left, about {wk} week{'s' if wk != 1 else ''} of stock."
            add("reorder-fast", "Fast seller running out", "problem", f"{sp['fast']}: {pace}. {left}",
                [f"Split a reorder by size and colour from what sold (top: {rec['top_color'] or 'n/a'}, size {rec['top_size'] or 'n/a'})",
                 "Check the vendor or factory lead time; if it's longer than the stock lasts, list it as pre-order",
                 "Draft the purchase order for 8 weeks of sales at this pace", "Send it after approval"],
                "You approve the quantity and the spend.", f"Reorder {style}: selling fast and running out")
        elif sp["fast"] == "Sells without promotion" or v30 < 200:
            add("promote-fast", "Selling without promotion", "attention",
                f"{s30} sold in 30 days from only {v30:,} views" + (f" ({sp['pull']:g} sales per 100 views, {sp['pull_x']:g}× the store's usual)." if sp["pull"] and sp["pull_x"] else f" ({pace})."),
                ["Move it to the top rows of its main collections", "Add it to the next email and to the best-sellers ads",
                 "Give it a 'New' or 'Trending' tag so it shows in those collections", "Check there is enough stock to promote; if not, reorder first"],
                "You approve any ad spend.", f"Promote {style}: it sells without being promoted")
    if sp["slow"] in ("Not moving", "Too slow") and sp["own"] and not sp["fast"]:
        if sp["seen"]:
            cut = 25 if sp["slow"] == "Not moving" else 15
            new = f" (${price:,.2f} → ${price * (1 - cut / 100):,.2f})" if price else ""
            why = "nothing sold in 90 days" if sp["slow"] == "Not moving" else f"at this pace the stock lasts {sp['cover']} weeks"
            add("markdown", "Too slow: lower the price", "attention", f"{stock} in stock, {v30:,} views in 30 days, and {why}. People see it and don't buy.",
                [f"Lower the price {cut}%{new} and keep compare-at where it is, so the discount shows", "Add it to the sale collection",
                 "Check again in 14 days: if it still doesn't move, go to the next step down or bundle it for wholesale"],
                "You approve the new price.", f"Lower the price on {style}")
        else:
            add("unseen", "Slow because nobody sees it", "attention", f"{stock} in stock and only {v30:,} views in 30 days. Price isn't the problem yet.",
                ["Check it's in the right collections and not buried on the last page", "Check the title and photos match what people search",
                 "Put it in one email or ad for two weeks, then judge the price"], "", f"Get {style} seen before cutting its price")
    if sp["returns"]:
        add("high-returns", "Sells, but comes back", "problem" if (sp["rr"] or 0) >= 50 else "attention",
            f"{sp['rr']:.0f}% of what sold in 90 days was returned ({rec['sold'][90]} sold).",
            ["Read the return reasons for this style in Customer Service (too small, too big, not as pictured)", "Fix the cause: a fit note, the size chart, or new photos",
             "Take it out of ads and emails until the rate is under 20%", "Re-check in 30 days"],
            "", f"Fix returns on {style}")
    return out
