"""Bookkeeping · everything the company pays for, and whether it should.

One row per vendor (what it is, who uses it, what it costs a month and a
year, when it renews). A bundled charge like "Apple $100" opens into the
things inside it (each app: what it does, price, last used). Every vendor and
item is checked: nobody knows what it is, not used, two tools for one job,
price went up, paying for empty seats, yearly renewal coming, charged twice.
Each gets a decision: Keep / Cancel / Downgrade.

Data: kept in `v2_workspace` under "bookkeeping:data". It starts as a marked
sample; importing a card or bank statement (CSV) replaces the sample with
real charges, grouped by vendor.
"""

from __future__ import annotations

import base64
import csv
import io
import re
from datetime import date, datetime, timedelta
from typing import Any

from v2 import store
from v2.contract import Field, Source, row

PAGE = "bookkeeping"
KEY = f"{PAGE}:data"
DECISIONS = ["Undecided", "Keep", "Downgrade", "Cancel", "Cancelled"]
CATEGORIES = ["Store & sales", "Marketing", "AI tools", "Design & video", "Team & office", "Shipping", "Customer service", "Money & payroll", "Bundled charge", "Unknown"]

FIELDS = [
    Field("category", "Category", "status"),
    Field("what", "What it is"),
    Field("monthly", "Per month", "currency", "sum", "What it costs a month (yearly plans divided by 12)"),
    Field("yearly", "Per year", "currency", "sum"),
    Field("decision", "Decision", "status"),
    Field("saving", "Could save / mo", "currency", "sum", "What a month would cost less if the open finding is fixed"),
    Field("owner", "Who uses it"),
    Field("last_used", "Last used", "date"),
    Field("seats", "Seats"),
    Field("change", "Price change", "percent", description="Latest charge against its usual charge"),
    Field("last_charge", "Last charge", "date"),
    Field("renews", "Renews", "date"),
    Field("card", "Paid with"),
    Field("charges", "Charges 12 mo", "number"),
    Field("notes", "Notes"),
]

# (name, statement text, category, what, card, owner, amount, cycle, {extras})
_SAMPLE: list[tuple] = [
    ("Apple", "APPLE.COM/BILL", "Bundled charge", "One Apple charge that hides several app subscriptions.", "Amex ••1009", "Farzan", 99.92, "monthly", {"items": [
        ("iCloud+ 2TB", "Phone and Mac backup and shared photo storage.", 9.99, 1, "Farzan"),
        ("ChatGPT Plus (bought in the app)", "AI chat. Bought through the iPhone app, so Apple bills it.", 19.99, 40, "Farzan"),
        ("Canva Pro (bought in the app)", "Design tool for social posts and banners.", 14.99, 3, "Design"),
        ("CapCut Pro", "Video editor for reels.", 9.99, 6, "Social"),
        ("Adobe Lightroom", "Photo editing on the phone.", 9.99, 95, ""),
        ("Splice Video Editor", "", 12.99, 210, ""),
        ("Calm", "Meditation app.", 14.99, 180, ""),
        ("Photoroom Pro", "Removes photo backgrounds for product shots.", 6.99, 12, "Listing"),
    ]}),
    ("Shopify", "SHOPIFY* 4 STORES", "Store & sales", "The online stores: TDO, WDO, KOS and IA.", "Amex ••1009", "Everyone", 1196.00, "monthly", {"decision": "Keep"}),
    ("Klaviyo", "KLAVIYO INC", "Marketing", "Email and SMS marketing for TDO.", "Amex ••1009", "Email", 720.00, "monthly", {"prev": 600.00}),
    ("Google Workspace", "GOOGLE*GSUITE", "Team & office", "Company email, Drive and Sheets.", "Chase ••4417", "Everyone", 216.00, "monthly", {"seats": 18, "used": 11}),
    ("Microsoft 365", "MSFT * 365 BUSINESS", "Team & office", "Office apps and email. Same job as Google Workspace.", "Chase ••4417", "", 75.00, "monthly", {"seats": 6, "used": 1, "last_used": 120, "dup": "Google Workspace"}),
    ("Claude (Anthropic)", "ANTHROPIC", "AI tools", "Claude for the team and the bots.", "Amex ••1009", "Everyone", 1250.00, "monthly", {"decision": "Keep"}),
    ("ChatGPT Team", "OPENAI *CHATGPT", "AI tools", "AI chat for the team.", "Amex ••1009", "Listing, CS", 150.00, "monthly", {"seats": 5, "used": 2, "dup": "Claude (Anthropic)"}),
    ("Grok (xAI)", "X.AI LLC", "AI tools", "AI used by the Grok bots.", "Amex ••1009", "Bots", 300.00, "monthly", {}),
    ("Cursor", "CURSOR AI", "AI tools", "AI code editor for the developers.", "Amex ••1009", "Developers", 80.00, "monthly", {"seats": 4, "used": 2}),
    ("Higgsfield", "HIGGSFIELD AI", "Design & video", "AI video and model photos.", "Amex ••1009", "Design", 149.00, "monthly", {}),
    ("Canva Teams", "CANVA* TEAMS", "Design & video", "Design tool for the team.", "Chase ••4417", "Design", 100.00, "monthly", {"seats": 10, "used": 4}),
    ("Adobe Creative Cloud", "ADOBE *CREATIVE CLOUD", "Design & video", "Photoshop, Premiere and the rest.", "Chase ••4417", "Design", 179.98, "monthly", {"seats": 2, "used": 1}),
    ("Loom", "LOOM INC", "Team & office", "Screen recordings.", "Chase ••4417", "Farzan", 150.00, "monthly", {"seats": 10, "used": 3}),
    ("Kommodo", "KOMMODO AI", "Team & office", "Screen recordings. Same job as Loom.", "Chase ••4417", "Frank", 39.00, "monthly", {"dup": "Loom"}),
    ("Zoom", "ZOOM.US", "Team & office", "Video calls.", "Chase ••4417", "", 31.98, "monthly", {"last_used": 140, "seats": 2, "used": 0}),
    ("Slack", "SLACK T0XXXX", "Team & office", "Team chat.", "Chase ••4417", "Everyone", 157.50, "monthly", {}),
    ("Semrush", "SEMRUSH", "Marketing", "Keyword and competitor research for SEO.", "Amex ••1009", "SEO", 249.95, "monthly", {"prev": 139.95}),
    ("ShipStation", "SHIPSTATION", "Shipping", "Shipping labels and tracking.", "Amex ••1009", "Warehouse", 229.99, "monthly", {"decision": "Keep"}),
    ("Freshdesk", "FRESHWORKS", "Customer service", "Customer emails and tickets.", "Amex ••1009", "CS", 395.00, "monthly", {"seats": 5, "used": 3}),
    ("Quo (OpenPhone)", "OPENPHONE", "Customer service", "Business phone: calls, texts, voicemail.", "Amex ••1009", "CS", 115.00, "monthly", {}),
    ("Reviews.io", "REVIEWS.IO", "Marketing", "Collects and shows customer reviews.", "Amex ••1009", "CS", 119.00, "monthly", {}),
    ("REDO", "GETREDO.COM", "Customer service", "Returns and exchanges portal.", "Amex ••1009", "CS", 0.0, "monthly", {"amount_note": 85.00}),
    ("Matrixify", "MATRIXIFY APP", "Store & sales", "Bulk import and export for Shopify.", "Amex ••1009", "Listing", 200.00, "monthly", {"last_used": 75}),
    ("QuickBooks", "INTUIT *QBOOKS", "Money & payroll", "The accounting books.", "Chase ••4417", "Bookkeeper", 99.00, "monthly", {"decision": "Keep"}),
    ("Gusto", "GUSTO", "Money & payroll", "Payroll.", "Chase ••4417", "Bookkeeper", 148.00, "monthly", {"decision": "Keep"}),
    ("Workfolio", "WORKFOLIO", "Team & office", "Screenshots and time tracking for remote staff.", "Chase ••4417", "Farzan", 96.00, "monthly", {"seats": 12, "used": 9}),
    ("Dropbox", "DROPBOX*BUSINESS", "Team & office", "File storage. Factory photos are shared here.", "Chase ••4417", "Farzan", 720.00, "yearly", {"renews_in": 19, "seats": 3, "used": 1}),
    ("GoDaddy", "DNH*GODADDY.COM", "Store & sales", "Domain names.", "Chase ••4417", "Developers", 412.00, "yearly", {"renews_in": 64}),
    ("SETAPP", "PADDLE.NET* SETAPP", "Unknown", "", "PayPal", "", 14.99, "monthly", {}),
    ("YouTube Premium", "GOOGLE *YouTubePremium", "Unknown", "", "PayPal", "", 22.99, "monthly", {}),
    ("WIX.COM", "WIX.COM*1182734", "Unknown", "", "PayPal", "", 36.00, "monthly", {"double": True}),
]


def _slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")[:48] or "x"


def _seed() -> dict[str, Any]:
    today = date.today()
    vendors = []
    for name, raw, cat, what, card, owner, amount, cycle, x in _SAMPLE:
        amount = x.get("amount_note", amount)
        charges = []
        if cycle == "monthly":
            for i in range(11, -1, -1):
                d = today - timedelta(days=30 * i + 3)
                a = x["prev"] if x.get("prev") and i >= 2 else amount
                charges.append({"date": d.isoformat(), "amount": a})
            if x.get("double"):
                charges.append({"date": charges[-1]["date"], "amount": amount})
        else:
            renews = today + timedelta(days=x.get("renews_in", 200))
            charges.append({"date": (renews - timedelta(days=365)).isoformat(), "amount": amount})
        v = {
            "id": _slug(name), "name": name, "raw": raw, "category": cat, "what": what, "card": card, "owner": owner, "cycle": cycle,
            "charges": charges, "seats": x.get("seats"), "seats_used": x.get("used"), "dup": x.get("dup", ""),
            "last_used": (today - timedelta(days=x["last_used"])).isoformat() if x.get("last_used") else "",
            "renews": (today + timedelta(days=x["renews_in"])).isoformat() if x.get("renews_in") else "",
            "decision": x.get("decision", "Undecided"), "notes": "",
            "items": [{"id": _slug(n), "name": n, "what": w, "price": p, "last_used": (today - timedelta(days=lu)).isoformat(), "owner": o, "decision": "Undecided", "notes": ""}
                      for n, w, p, lu, o in x.get("items", [])],
        }
        vendors.append(v)
    return {"sample": True, "vendors": vendors}


def _data() -> dict[str, Any]:
    return store.get_workspace(KEY, _seed())


def _save(data: dict[str, Any], user: dict | None) -> None:
    store.save_workspace(KEY, data, by=(user or {}).get("name") or (user or {}).get("email") or "")


def _d(s: str | None) -> date | None:
    try:
        return date.fromisoformat(str(s)[:10]) if s else None
    except ValueError:
        return None


def _days(s: str | None) -> int | None:
    d = _d(s)
    return (date.today() - d).days if d else None


def _numbers(v: dict[str, Any]) -> dict[str, Any]:
    ch = sorted(v.get("charges") or [], key=lambda c: c["date"])
    year_ago = (date.today() - timedelta(days=365)).isoformat()
    recent = [c for c in ch if c["date"] >= year_ago]
    last = ch[-1] if ch else None
    amounts = [c["amount"] for c in ch]
    usual = sorted(amounts[:-2])[len(amounts[:-2]) // 2] if len(amounts) >= 4 else None
    latest = last["amount"] if last else 0.0
    monthly = latest / 12 if v.get("cycle") == "yearly" else latest
    change = round((latest - usual) / usual * 100, 1) if usual and abs(latest - usual) / usual >= 0.01 else None
    dates = [c["date"] for c in recent]
    double = len(dates) != len(set(dates))
    return {"monthly": round(monthly, 2), "yearly": round(monthly * 12, 2), "last_charge": last["date"] if last else None,
            "usual": usual, "latest": latest, "change": change, "charges": len(recent), "double": double}


def _f(key: str, label: str, severity: str, message: str, fix: list[str], human: str = "", title: str = "") -> dict[str, Any]:
    return {"key": key, "label": label, "severity": severity, "message": message, "source": "Statement", "fix": fix, "human": human, "task_title": title}


def _vendor_findings(v: dict[str, Any], n: dict[str, Any]) -> tuple[list[dict[str, Any]], float]:
    """Findings and what fixing them would save a month."""
    out: list[dict[str, Any]] = []
    saving = 0.0
    dec = v.get("decision") or "Undecided"
    if dec == "Cancelled":
        return out, 0.0
    m = n["monthly"]
    name = v["name"]
    if dec == "Cancel":
        out.append(_f("cancel-it", "Cancel it", "problem", f"Marked Cancel but still charged ${n['latest']:,.2f} on {n['last_charge']}.",
                      [f"Log in to {name} and cancel the plan (export anything we need first)", "Save the cancellation email in Files", "Check next month's statement has no charge, then mark it Cancelled"],
                      "Someone with the login cancels it if the bot has no access.", f"Cancel {name}"))
        return out, m
    if not (v.get("what") or "").strip():
        out.append(_f("unknown", "Nobody knows what this is", "problem", f"${m:,.2f} a month to “{v.get('raw') or name}” with no note on what it is or who uses it.",
                      ["Search the company inbox for receipts from this vendor to see who signed up and what it is", "Write what it is and who uses it on this page", "If nobody claims it in 7 days, cancel it and dispute any charge after that"],
                      "The owner says whether anyone needs it.", f"Find out what {name} is"))
        saving = max(saving, m)
    if n["double"]:
        out.append(_f("charged-twice", "Charged twice", "problem", f"Two charges on the same day ({n['last_charge']}).",
                      ["Check the vendor's billing page for two accounts or two plans", "Ask the vendor to refund the second charge", "Close the extra account"], "", f"Get the double charge from {name} back"))
        saving = max(saving, n["latest"])
    lu = _days(v.get("last_used"))
    if dec != "Keep" and lu is not None and lu >= 60:
        out.append(_f("not-used", "Not used", "problem" if m >= 50 else "attention", f"Nobody has used it in {lu} days and it costs ${m:,.2f} a month.",
                      ["Ask the listed users if they still need it", "Export any files or data we want to keep", "Cancel it, or pause it if the vendor allows"],
                      "The owner says yes before anything is cancelled.", f"Cancel unused {name}"))
        saving = max(saving, m)
    if v.get("dup") and dec != "Keep":
        out.append(_f("duplicate", "Two tools for one job", "attention", f"Does the same job as {v['dup']}.",
                      [f"List who uses {name} and for what", f"Move them to {v['dup']}", f"Cancel {name}"],
                      "The owner picks which one stays.", f"Pick one: {name} or {v['dup']}"))
        saving = max(saving, m)
    seats, used = v.get("seats"), v.get("seats_used")
    if seats and used is not None and seats - used >= 1 and used > 0:
        empty = seats - used
        save = round(m * empty / seats, 2)
        out.append(_f("empty-seats", "Paying for empty seats", "problem" if save >= 50 else "attention", f"{seats} seats paid, {used} in use. {empty} empty seats cost about ${save:,.2f} a month.",
                      ["List the people with a seat and when each last signed in", f"Remove the {empty} unused seats", "Set a reminder to check seats when someone leaves"], "", f"Remove {empty} unused {name} seats"))
        saving = max(saving, save)
    if n["change"] and n["change"] >= 15:
        out.append(_f("price-up", "Price went up", "attention", f"Now ${n['latest']:,.2f}; it was usually ${n['usual']:,.2f} ({n['change']:.0f}% more).",
                      ["Find out why: a plan change, more usage, or a price rise", "If it's usage, check we need that tier", "Ask the vendor for the old price or a yearly discount"], "", f"Check why {name} costs more"))
        saving = max(saving, round(n["latest"] - (n["usual"] or 0), 2))
    rn = _d(v.get("renews"))
    if rn and 0 <= (rn - date.today()).days <= 30 and dec == "Undecided":
        out.append(_f("renews-soon", "Yearly renewal coming", "problem", f"Renews on {v['renews']} for ${n['latest']:,.2f}. Decide before it charges.",
                      ["Check who used it this year and how much", "Decide: keep, downgrade or cancel", "If cancelling, do it at least 3 days before the renewal date"],
                      "The owner decides before the renewal date.", f"Decide on {name} before it renews"))
    return out, round(saving, 2)


def _item_findings(v: dict[str, Any], it: dict[str, Any]) -> tuple[list[dict[str, Any]], float]:
    dec = it.get("decision") or "Undecided"
    if dec in ("Keep", "Cancelled"):
        return [], 0.0
    p = float(it.get("price") or 0)
    out: list[dict[str, Any]] = []
    if dec == "Cancel":
        out.append(_f("cancel-it", "Cancel it", "problem", f"Marked Cancel; still ${p:,.2f} a month inside the {v['name']} charge.",
                      [f"Open {v['name']} subscriptions on the account that pays", f"Cancel {it['name']}", "Mark it Cancelled here"], "Whoever holds that Apple ID cancels it.", f"Cancel {it['name']}"))
        return out, p
    if not (it.get("what") or "").strip():
        out.append(_f("unknown", "Nobody knows what this is", "problem", f"${p:,.2f} a month inside the {v['name']} charge, and nobody has said what it's for.",
                      ["Look up what the app does", "Ask who installed it", "If nobody needs it, cancel it in the account's subscriptions"], "The owner says whether anyone needs it.", f"Find out what {it['name']} is"))
        return out, p
    lu = _days(it.get("last_used"))
    if lu is not None and lu >= 60:
        out.append(_f("not-used", "Not used", "attention", f"Last used {lu} days ago; ${p:,.2f} a month.",
                      [f"Cancel {it['name']} in the {v['name']} subscriptions", "Mark it Cancelled here"], "The owner says yes before it's cancelled.", f"Cancel unused {it['name']}"))
        return out, p
    if "bought in the app" in it["name"].lower():
        out.append(_f("in-app", "Bought through the app", "attention", "Bought inside the iPhone app, so it's billed by Apple at a higher price and is easy to pay for twice.",
                      ["Check the company doesn't also pay the vendor directly", "If it does, cancel this one in Apple subscriptions"], "", f"Check {it['name']} isn't paid twice"))
        return out, p
    return out, 0.0


def _health(findings: list[dict[str, Any]], decision: str) -> str:
    if decision == "Cancelled":
        return "idle"
    if any(f["severity"] == "problem" for f in findings):
        return "problem"
    return "attention" if findings else "good"


def _review(findings: list[dict[str, Any]], decision: str, saving: float, monthly: float) -> dict[str, Any]:
    if decision == "Cancelled":
        return {"verdict": "Cancelled", "tone": "neutral", "good": [f"Saves ${monthly:,.2f} a month."], "wrong": [], "next": ""}
    if not findings:
        return {"verdict": "Keep" if decision == "Keep" else "Looks fine", "tone": "good", "good": ["Known, used, and the price is steady."], "wrong": [], "next": "" if decision == "Keep" else "Mark it Keep so it stops being reviewed."}
    top = sorted(findings, key=lambda f: 0 if f["severity"] == "problem" else 1)[0]
    return {"verdict": top["label"], "tone": "bad" if top["severity"] == "problem" else "warn", "good": [], "wrong": [f["message"] for f in findings],
            "next": top["fix"][0] + "." + (f" Could save ${saving:,.2f} a month." if saving else "")}


WORK_LISTS = [
    ("unknown", "Nobody knows what it is", "Charges with no explanation", "red"),
    ("not-used", "Not used", "No one has used it in 60 days", "red"),
    ("empty-seats", "Empty seats", "Paying for more people than use it", "amber"),
    ("duplicate", "Two tools, one job", "Pick one and cancel the other", "amber"),
    ("price-up", "Price went up", "Costs more than it usually does", "amber"),
    ("renews-soon", "Renewing in 30 days", "Decide before the yearly charge", "blue"),
]


def load(q: str = "", store_key: str = "", status: str = "", group: str = "", sort: str = "monthly", desc: bool = True,
         offset: int = 0, limit: int = 200, focus: str = "", **_: Any) -> dict[str, Any]:
    data = _data()
    meta_all = store.all_meta(PAGE)
    ql = q.strip().lower()
    recs = []
    for v in data.get("vendors", []):
        n = _numbers(v)
        vid = f"v:{v['id']}"
        dismissed = (meta_all.get(vid) or {}).get("dismissed", {})
        findings, saving = _vendor_findings(v, n)
        live = [f for f in findings if f["key"] not in dismissed]
        items = []
        for it in v.get("items") or []:
            iid = f"i:{v['id']}:{it['id']}"
            idis = (meta_all.get(iid) or {}).get("dismissed", {})
            fi, si = _item_findings(v, it)
            li = [f for f in fi if f["key"] not in idis]
            items.append((it, iid, fi, li, si if li else 0.0))
        if not live:
            saving = 0.0
        saving += sum(x[4] for x in items)
        recs.append({"v": v, "n": n, "id": vid, "findings": findings, "live": live, "saving": round(saving, 2), "items": items,
                     "health": _health(live + [f for x in items for f in x[3]], v.get("decision") or "Undecided")})

    cards = sorted({r["v"].get("card") or "Other" for r in recs})
    cats = [c for c in CATEGORIES if any(r["v"]["category"] == c for r in recs)]

    def keys(r: dict) -> set[str]:
        return {f["key"] for f in r["live"]} | {f["key"] for x in r["items"] for f in x[3]}

    def keep(r: dict) -> bool:
        v = r["v"]
        if ql and not any(ql in str(x or "").lower() for x in (v["name"], v.get("raw"), v.get("what"), v.get("owner"), v["category"], *[i["name"] for i in v.get("items") or []])):
            return False
        if store_key and (v.get("card") or "Other") != store_key:
            return False
        if group and v["category"] != group:
            return False
        return True

    scoped = [r for r in recs if keep(r)]
    lists = []
    chosen = None
    for key, label, hint, tone in WORK_LISTS:
        hits = [r for r in scoped if key in keys(r)]
        lists.append({"key": key, "label": label, "hint": hint, "tone": tone, "count": len(hits), "value": round(sum(r["saving"] for r in hits)), "value_label": "a month to save"})
        if focus == key:
            chosen = hits
    if chosen is not None:
        scoped = chosen
    counts = {h: sum(1 for r in scoped if r["health"] == h) for h in ("problem", "attention", "good", "idle")}
    if status:
        scoped = [r for r in scoped if r["health"] == status]

    def fields(r: dict) -> dict[str, Any]:
        v, n = r["v"], r["n"]
        seats = f"{v['seats_used']} of {v['seats']} used" if v.get("seats") and v.get("seats_used") is not None else ""
        return {"category": v["category"], "what": v.get("what") or "", "monthly": n["monthly"], "yearly": n["yearly"], "decision": v.get("decision") or "Undecided",
                "saving": r["saving"] or None, "owner": v.get("owner") or "", "last_used": v.get("last_used") or None, "seats": seats, "change": n["change"],
                "last_charge": n["last_charge"], "renews": v.get("renews") or None, "card": v.get("card") or "", "charges": n["charges"], "notes": v.get("notes") or ""}

    rank = {"problem": 3, "attention": 2, "good": 1, "idle": 0}

    def sk(r: dict) -> Any:
        if sort == "_health":
            return (rank[r["health"]], r["saving"])
        if sort == "name":
            return r["v"]["name"].lower()
        return fields(r).get(sort)

    with_val = [r for r in scoped if sk(r) not in (None, "")]
    without = [r for r in scoped if sk(r) in (None, "")]
    try:
        with_val.sort(key=sk, reverse=desc)
    except TypeError:
        with_val.sort(key=lambda r: str(sk(r)), reverse=desc)
    ordered = with_val + without

    rows = []
    for r in ordered[offset: offset + limit]:
        v, n = r["v"], r["n"]
        f = fields(r)
        sub = " · ".join(x for x in [v["category"], f"{len(v['items'])} things inside" if v.get("items") else "", v.get("raw") or ""] if x)
        vr = row(r["id"], f, group=v["category"], title=v["name"], subtitle=sub, findings=r["findings"],
                 review=_review(r["live"] or [f2 for x in r["items"] for f2 in x[3]], v.get("decision") or "Undecided", r["saving"], n["monthly"]))
        vr["detail"] = {"book": {"kind": "vendor", "raw": v.get("raw") or "", "cycle": v.get("cycle") or "monthly", "seats": v.get("seats"), "seats_used": v.get("seats_used"),
                                 "charges": sorted(v.get("charges") or [], key=lambda c: c["date"], reverse=True)[:14], "usual": n["usual"],
                                 "inside": sum(float(i.get("price") or 0) for i in v.get("items") or []), "items": len(v.get("items") or [])}}
        rows.append(vr)
        for it, iid, fi, li, si in r["items"]:
            p = float(it.get("price") or 0)
            ir = row(iid, {"category": v["category"], "what": it.get("what") or "", "monthly": p, "yearly": round(p * 12, 2), "decision": it.get("decision") or "Undecided",
                           "saving": si or None, "owner": it.get("owner") or "", "last_used": it.get("last_used") or None, "card": v.get("card") or "", "notes": it.get("notes") or ""},
                     parent_id=r["id"], group=v["category"], title=it["name"], subtitle=f"Inside the {v['name']} charge", findings=fi,
                     review=_review(li, it.get("decision") or "Undecided", si, p))
            ir["detail"] = {"book": {"kind": "item", "vendor": v["name"]}}
            rows.append(ir)

    live_recs = [r for r in scoped if (r["v"].get("decision") or "") != "Cancelled"]
    decided = [r for r in live_recs if (r["v"].get("decision") or "Undecided") != "Undecided"]
    return {
        "fields": [x.to_dict() for x in FIELDS],
        "rows": rows,
        "meta": {
            "total": len(ordered), "offset": offset, "limit": limit, "server": True, "health_counts": counts,
            "totals": {
                "monthly": round(sum(r["n"]["monthly"] for r in live_recs)),
                "yearly": round(sum(r["n"]["yearly"] for r in live_recs)),
                "saving": round(sum(r["saving"] for r in live_recs)),
                "saving_year": round(sum(r["saving"] for r in live_recs) * 12),
                "unknown": sum(1 for r in live_recs if "unknown" in keys(r)),
                "decided": round(len(decided) / len(live_recs) * 100) if live_recs else 0,
            },
            "stores": cards, "store_keys": {c: c for c in cards},
            "groups": [{"key": c, "label": f"{c} ({sum(1 for r in recs if r['v']['category'] == c)})"} for c in cats],
            "lists": lists,
            "decisions": DECISIONS, "categories": CATEGORIES,
            "sample_note": "Sample charges with made-up amounts. Import a card or bank statement (CSV) to replace them with the real ones." if data.get("sample") else "",
            "is_sample": bool(data.get("sample")),
            "by_category": [{"category": c, "monthly": round(sum(r["n"]["monthly"] for r in live_recs if r["v"]["category"] == c))} for c in cats],
        },
    }


_EDITABLE = {"decision", "what", "owner", "notes", "category", "last_used", "renews", "seats", "seats_used", "price", "name", "dup"}


def _find(data: dict[str, Any], row_id: str) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    parts = row_id.split(":")
    v = next((x for x in data.get("vendors", []) if x["id"] == parts[1]), None) if len(parts) >= 2 else None
    if v is None:
        return None, None
    if parts[0] == "i" and len(parts) >= 3:
        return v, next((i for i in v.get("items") or [] if i["id"] == parts[2]), None)
    return v, None


def update(row_id: str, changes: dict[str, Any], user: dict | None = None) -> dict[str, Any]:
    data = _data()
    v, it = _find(data, row_id)
    target = it if row_id.startswith("i:") else v
    if target is None:
        raise ValueError("Unknown charge")
    for k, val in changes.items():
        if k not in _EDITABLE:
            continue
        if k == "decision" and val not in DECISIONS:
            raise ValueError("Unknown decision")
        if k in ("seats", "seats_used"):
            val = int(val) if str(val).strip() != "" else None
        if k == "price":
            val = float(val or 0)
        target[k] = val
    _save(data, user)
    return {"ok": True}


def _clean_vendor(text: str) -> str:
    t = re.sub(r"\s+", " ", text.upper()).strip()
    t = re.sub(r"^(SQ \*|TST\*|PAYPAL \*|PP\*|DNH\*|IN \*)", "", t)
    t = re.split(r"\s{2,}|\s#|\s\d{3,}|\*", t)[0] if not t.startswith(("GOOGLE", "APPLE", "AMZN", "AMAZON")) else t
    t = re.sub(r"[^A-Z0-9 .&/]+", " ", t).strip()
    return t[:40] or "UNKNOWN"


def _import_csv(text: str, card: str) -> list[dict[str, Any]]:
    """Statement rows → vendors. Money going out only; needs a date, a description and an amount column."""
    reader = csv.reader(io.StringIO(text))
    rows = [r for r in reader if any(c.strip() for c in r)]
    if len(rows) < 2:
        raise ValueError("The file has no rows")
    head = [h.strip().lower() for h in rows[0]]

    def col(*names: str) -> int | None:
        for i, h in enumerate(head):
            if any(nm in h for nm in names):
                return i
        return None

    ci_date, ci_desc = col("date"), col("description", "merchant", "payee", "name", "memo")
    ci_amt, ci_debit = col("amount"), col("debit", "withdrawal")
    if ci_date is None or ci_desc is None or (ci_amt is None and ci_debit is None):
        raise ValueError("The file needs Date, Description and Amount columns")
    by: dict[str, dict[str, Any]] = {}
    raw_amounts = []
    parsed = []
    for r in rows[1:]:
        try:
            cell = r[ci_debit] if ci_debit is not None and r[ci_debit].strip() else r[ci_amt if ci_amt is not None else ci_debit]
            amt = float(re.sub(r"[^0-9.\-]", "", cell.replace("(", "-")) or 0)
            ds = r[ci_date].strip()
            d = None
            for fmt in ("%Y-%m-%d", "%m/%d/%Y", "%m/%d/%y", "%d/%m/%Y", "%b %d, %Y"):
                try:
                    d = datetime.strptime(ds, fmt).date()
                    break
                except ValueError:
                    continue
            if d is None or not amt:
                continue
            parsed.append((d, r[ci_desc].strip(), amt))
            raw_amounts.append(amt)
        except (IndexError, ValueError):
            continue
    if not parsed:
        raise ValueError("No charges could be read from the file")
    # Card exports show spending as positive, bank exports as negative: spending is whichever sign is more common.
    spend_negative = ci_debit is None and sum(1 for a in raw_amounts if a < 0) > len(raw_amounts) / 2
    for d, desc, amt in parsed:
        if ci_debit is None and ((amt > 0) == spend_negative):
            continue  # a payment or refund, not spending
        name = _clean_vendor(desc)
        v = by.setdefault(name, {"id": _slug(name), "name": name.title(), "raw": desc, "category": "Unknown", "what": "", "card": card, "owner": "", "cycle": "monthly",
                                 "charges": [], "seats": None, "seats_used": None, "dup": "", "last_used": "", "renews": "", "decision": "Undecided", "notes": "", "items": []})
        v["charges"].append({"date": d.isoformat(), "amount": round(abs(amt), 2)})
    out = []
    for v in by.values():
        ch = sorted(v["charges"], key=lambda c: c["date"])
        months = {c["date"][:7] for c in ch}
        # Recurring = charged in 2+ different months; a single charge of $200+ is kept as a possible yearly plan.
        if len(months) >= 2:
            out.append(v)
        elif ch[-1]["amount"] >= 200:
            v["cycle"] = "yearly"
            v["renews"] = (date.fromisoformat(ch[-1]["date"]) + timedelta(days=365)).isoformat()
            out.append(v)
    return out


def create(data_in: dict[str, Any], user: dict | None = None) -> dict[str, Any]:
    data = _data()
    if data_in.get("csv_b64"):
        text = base64.b64decode(data_in["csv_b64"]).decode("utf-8-sig", errors="replace")
        found = _import_csv(text, str(data_in.get("card") or "Card")[:40])
        if not data_in.get("commit"):
            return {"ok": True, "preview": {"vendors": len(found), "monthly": round(sum(_numbers(v)["monthly"] for v in found), 2), "names": [v["name"] for v in found[:12]]}}
        if data.get("sample"):
            data = {"sample": False, "vendors": []}
        have = {v["id"]: v for v in data["vendors"]}
        added = 0
        for v in found:
            if v["id"] in have:
                seen = {(c["date"], c["amount"]) for c in have[v["id"]]["charges"]}
                have[v["id"]]["charges"] += [c for c in v["charges"] if (c["date"], c["amount"]) not in seen]
            else:
                data["vendors"].append(v)
                added += 1
        _save(data, user)
        return {"ok": True, "added": added}
    if data_in.get("reset_sample"):
        _save(_seed(), user)
        return {"ok": True}
    name = str(data_in.get("name") or "").strip()
    if not name:
        raise ValueError("Give it a name")
    price = float(data_in.get("price") or 0)
    parent = str(data_in.get("parent") or "")
    if parent:
        v, _ = _find(data, parent)
        if v is None:
            raise ValueError("Unknown charge")
        v.setdefault("items", []).append({"id": _slug(name) + f"-{len(v['items'])}", "name": name, "what": str(data_in.get("what") or ""), "price": price,
                                          "last_used": "", "owner": str(data_in.get("owner") or ""), "decision": "Undecided", "notes": ""})
    else:
        if data.get("sample"):
            data["sample"] = False
        data["vendors"].append({"id": _slug(name) + f"-{len(data['vendors'])}", "name": name, "raw": "", "category": str(data_in.get("category") or "Unknown"), "what": str(data_in.get("what") or ""),
                                "card": str(data_in.get("card") or ""), "owner": str(data_in.get("owner") or ""), "cycle": str(data_in.get("cycle") or "monthly"),
                                "charges": [{"date": date.today().isoformat(), "amount": price}], "seats": None, "seats_used": None, "dup": "", "last_used": "", "renews": "",
                                "decision": "Undecided", "notes": "", "items": []})
    _save(data, user)
    return {"ok": True}


def workspace(**_: Any) -> dict[str, Any]:
    return {
        "team": {"bot": "Bookkeeping bot", "lead": "Bookkeeper", "owner": "Farzan", "direction": "Every dollar that leaves is known, needed and at the best price. Nothing is cancelled or paid without the owner's yes."},
        "goal": "Know what every charge is, and cut what isn't needed.",
        "skills": [
            {"title": "Read the statement", "summary": "Takes the month's card and bank statements and sorts every charge by vendor.", "ask": "Read this month's statements", "steps": ["Import each statement", "Match charges to known vendors", "List new vendors and charges that changed"], "rules": ["Never guess what a charge is; mark it unknown"], "stores": [], "skillStatus": "draft", "priority": 1, "lastRun": ""},
            {"title": "Explain a charge", "summary": "Finds what a charge is: searches receipts in the inbox, the vendor's site, and who signed up.", "ask": "What is <charge>?", "steps": ["Search the inbox for receipts from the vendor", "Write what it is, the plan and who owns it", "Open a bundled charge (Apple, Google, Amazon) into its items from the receipt"], "rules": [], "stores": [], "skillStatus": "draft", "priority": 2, "lastRun": ""},
            {"title": "Seat check", "summary": "Compares paid seats with people who signed in, for every tool with seats.", "ask": "Check seats", "steps": ["List seats and last sign-in per tool", "Propose removing unused seats", "Remove them after approval"], "rules": ["Never remove a seat without approval"], "stores": [], "skillStatus": "draft", "priority": 3, "lastRun": ""},
            {"title": "Renewal watch", "summary": "Warns 30 days before any yearly plan renews, with usage and a recommendation.", "ask": "What renews soon?", "steps": ["List yearly plans renewing in 30 days", "Add usage and the cheaper options", "Ask for a decision"], "rules": [], "stores": [], "skillStatus": "draft", "priority": 4, "lastRun": ""},
            {"title": "Cancel and confirm", "summary": "Cancels an approved subscription, saves the proof, and checks next month that the charge stopped.", "ask": "Cancel <vendor>", "steps": ["Export data we need", "Cancel and save the confirmation", "Check the next statement; reopen if it charged again"], "rules": ["Only after the owner approves", "Never enter card details"], "stores": [], "skillStatus": "draft", "priority": 5, "lastRun": ""},
        ],
    }


SOURCE = Source(key=PAGE, section="bookkeeping", load=load, workspace=workspace, extra={"update": update, "create": create})
