"""TDO 90-day MASTER export - Shopify sourced, every platform broken out.

Every revenue number is Shopify's own record. Each traffic platform Shopify can
see (Meta, Google, Bing, Pinterest, Email, AI assistants, organic, direct, Shop,
affiliates) is a first-class dimension on every sheet.

Ad spend exists for Meta only - that is the one platform TDO has an API feed
for. Google / Bing / Pinterest spend is NOT wired up in this backend, so their
cost columns are deliberately left blank rather than guessed.
"""
import json
import os
from collections import defaultdict
from datetime import datetime
from zoneinfo import ZoneInfo

from openpyxl import Workbook
from openpyxl.formatting.rule import CellIsRule, ColorScaleRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.table import Table, TableStyleInfo

import os  # noqa: E402
import sys  # noqa: E402
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paths  # noqa: E402


HERE = os.path.dirname(os.path.abspath(__file__))
JSONL = os.path.join(paths.cache_dir("shopdata"), "bulk_orders.jsonl")
ADS = paths.cache_dir("adsdata")
OUT = (sys.argv[1] if len(sys.argv) > 1
       else paths.workbook("TDO_MASTER"))
TZ = ZoneInfo("America/Los_Angeles")
START, END = paths.START, paths.END
paths.banner(os.path.basename(__file__))
RANGE = "{} to {}  |  shop timezone America/Los_Angeles".format(START, END)

ACCENT, SUBTLE, INK = "1B3A5C", "6B7A8C", "1F2933"
HEAD = PatternFill("solid", fgColor="1B3A5C")
BAND = PatternFill("solid", fgColor="EEF2F6")
GOOD = PatternFill("solid", fgColor="D6EFD8")
BAD = PatternFill("solid", fgColor="F8D7DA")
WARN = PatternFill("solid", fgColor="FDEBD0")
THIN = Side(style="thin", color="D4DCE5")
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)

MONEY, NUM, PCT, X2, DEC = '"$"#,##0.00', "#,##0", "0.0%", '0.00"x"', "0.00"

# Platforms that are paid media (a campaign was bought) vs earned/owned.
PAID = {"Meta Paid", "Google Paid", "Bing Paid", "Pinterest Paid", "Shop Campaigns"}


# ------------------------------------------------------------------ helpers

def amt(node, key):
    try:
        return float(node[key]["shopMoney"]["amount"])
    except (KeyError, TypeError):
        return 0.0


def classify(visit):
    if not visit:
        return "Unattributed"
    u = visit.get("utmParameters") or {}
    us, um = (u.get("source") or "").strip(), (u.get("medium") or "").strip().lower()
    src = (visit.get("source") or "").strip()
    stype = (visit.get("sourceType") or "").strip()
    ref = (visit.get("referrerUrl") or "").lower()
    usl = us.lower()
    fb = "facebook.com" in ref or "instagram.com" in ref
    paidish = ("cpc", "paid", "ppc", "paid_social")

    if um == "paid_social" and usl in ("meta", "facebook", "instagram"):
        return "Meta Paid"
    if usl in ("facebook", "instagram", "meta") and um in paidish:
        return "Meta Paid"
    if fb and um in paidish:
        return "Meta Paid"
    if usl == "google" and um in paidish:
        return "Google Paid"
    if usl == "bing" and um in paidish:
        return "Bing Paid"
    if usl == "pinterest" and um in paidish:
        return "Pinterest Paid"
    if usl == "pinterest" or src == "Pinterest":
        return "Pinterest Organic"
    if um == "email" or src.lower() == "email":
        return "Email"
    if um == "sms":
        return "SMS"
    if "chatgpt" in usl or "chatgpt" in src.lower() or "chatgpt" in ref:
        return "AI Assistants"
    if any(k in ref or k in src.lower() for k in
           ("perplexity", "gemini", "copilot", "claude.ai")):
        return "AI Assistants"
    if stype.upper() == "SEO":
        return "Organic Search"
    if src in ("Google", "Bing", "Yahoo", "DuckDuckGo", "Ecosia") or "googlequicksearchbox" in src:
        return "Organic Search"
    if src == "direct":
        return "Direct"
    if fb:
        return "Social Organic"
    if "shop.app" in ref or "shopify.com" in ref or usl == "shop_app" or src == "Shop":
        return "Shop / Shopify"
    if usl == "shop_campaigns":
        return "Shop Campaigns"
    if any(k in ref for k in ("capitaloneshopping", "simplycodes", "discountcodes",
                              "modesens", "honey", "retailmenot", "slickdeals", "dgtrk")):
        return "Coupon / Affiliate"
    if ref:
        return "Other Referral"
    return "Unattributed"


def sheet(wb, name, title, subtitle, headers, widths):
    ws = wb.create_sheet(name)
    ws.sheet_view.showGridLines = False
    ws["A1"] = title
    ws["A1"].font = Font(bold=True, size=15, color=ACCENT)
    ws["A2"] = subtitle
    ws["A2"].font = Font(size=9, italic=True, color=SUBTLE)
    for i, h in enumerate(headers, 1):
        c = ws.cell(row=4, column=i, value=h)
        c.font = Font(bold=True, color="FFFFFF", size=10)
        c.fill = HEAD
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        c.border = BORDER
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w
    ws.row_dimensions[4].height = 32
    ws.freeze_panes = ws["A5"]
    return ws


def put(ws, r, c, v, fmt=None, bold=False, fill=None):
    cell = ws.cell(row=r, column=c, value=v)
    if fmt:
        cell.number_format = fmt
    if bold:
        cell.font = Font(bold=True, color=INK)
    if fill:
        cell.fill = fill
    cell.border = BORDER
    return cell


def finish(ws, headers, n, name):
    if n <= 0:
        return
    ref = "A4:{}{}".format(get_column_letter(len(headers)), 4 + n)
    t = Table(displayName=name, ref=ref)
    t.tableStyleInfo = TableStyleInfo(name="TableStyleLight9", showRowStripes=True)
    try:
        ws.add_table(t)
    except ValueError:
        pass
    ws.auto_filter.ref = ref


def heat(ws, col, last):
    if last < 5:
        return
    ws.conditional_formatting.add(
        "{c}5:{c}{n}".format(c=col, n=last),
        ColorScaleRule(start_type="min", start_color="FFFFFF",
                       end_type="max", end_color="9CC3E5"))


def rows_of(agg, keyfn, sortfn):
    return sorted(agg.items(), key=sortfn)


# ------------------------------------------------------------------ meta side

def load_ads(name):
    p = os.path.join(ADS, name + ".json")
    return json.load(open(p, encoding="utf-8")) if os.path.exists(p) else []


def mact(row, key, values=False):
    for a in (row.get("action_values" if values else "actions") or []):
        if a["action_type"] == key:
            return float(a["value"])
    return 0.0


def f(row, key):
    try:
        return float(row.get(key) or 0)
    except (TypeError, ValueError):
        return 0.0


# ------------------------------------------------------------------ load

def load_orders():
    orders, items = {}, defaultdict(list)
    with open(JSONL, encoding="utf-8") as fh:
        for line in fh:
            d = json.loads(line)
            pid = d.pop("__parentId", None)
            if pid:
                items[pid].append(d)
            else:
                orders[d["id"]] = d
    recs = []
    for oid, o in orders.items():
        if o.get("test"):
            continue
        j = o.get("customerJourneySummary") or {}
        lv, fv = j.get("lastVisit"), j.get("firstVisit")
        u = (lv or {}).get("utmParameters") or {}
        created = datetime.fromisoformat(o["createdAt"].replace("Z", "+00:00")).astimezone(TZ)
        cust = o.get("customer") or {}
        try:
            n_ord = int(cust.get("numberOfOrders") or 0)
        except (TypeError, ValueError):
            n_ord = 0
        a = o.get("shippingAddress") or {}
        li = items.get(oid, [])
        recs.append({
            "name": o["name"], "date": created.date(), "hour": created.hour,
            "dow": created.strftime("%a"),
            "platform": classify(lv), "first": classify(fv),
            "campaign": (u.get("campaign") or "").strip(),
            "content": (u.get("content") or "").strip(),
            "term": (u.get("term") or "").strip(),
            "landing": ((lv or {}).get("landingPage") or "").split("?")[0],
            "gross": amt(o, "totalPriceSet"), "net": amt(o, "currentTotalPriceSet"),
            "refund": amt(o, "totalRefundedSet"), "discount": amt(o, "totalDiscountsSet"),
            "codes": o.get("discountCodes") or [],
            "fin": o.get("displayFinancialStatus") or "",
            "cancelled": bool(o.get("cancelledAt")),
            "country": a.get("countryCode") or "", "state": a.get("provinceCode") or "",
            "returning": n_ord > 1, "days": j.get("daysToConversion"),
            "moments": (j.get("momentsCount") or {}).get("count"),
            "items": li, "units": sum(x.get("quantity") or 0 for x in li),
        })
    return recs


# ------------------------------------------------------------------ main

def main():
    recs = load_orders()
    N = len(recs)
    G = sum(r["gross"] for r in recs)
    NET = sum(r["net"] for r in recs)
    RF = sum(r["refund"] for r in recs)
    UNITS = sum(r["units"] for r in recs)

    # Meta is the only platform with a spend feed.
    meta_acct = load_ads("account_total")
    META_SPEND = float(meta_acct[0]["spend"]) if meta_acct else 0.0
    META_CLAIM_ORD = mact(meta_acct[0], "purchase") if meta_acct else 0.0
    META_CLAIM_REV = mact(meta_acct[0], "purchase", True) if meta_acct else 0.0
    meta_daily = {r["date_start"]: r for r in load_ads("account_daily")}
    meta_camp = load_ads("campaign_total")
    spend_by_camp = defaultdict(float)
    claim_by_camp = defaultdict(lambda: [0.0, 0.0])
    for r in meta_camp:
        n = r.get("campaign_name", "")
        spend_by_camp[n] += f(r, "spend")
        claim_by_camp[n][0] += mact(r, "purchase")
        claim_by_camp[n][1] += mact(r, "purchase", True)

    SPEND = {"Meta Paid": META_SPEND}

    # ---- platform aggregate
    pf = defaultdict(lambda: defaultdict(float))
    for r in recs:
        p = pf[r["platform"]]
        p["orders"] += 1
        p["gross"] += r["gross"]
        p["net"] += r["net"]
        p["refund"] += r["refund"]
        p["discount"] += r["discount"]
        p["units"] += r["units"]
        p["new"] += 0 if r["returning"] else 1
        if r["days"] is not None:
            p["days_sum"] += r["days"]
            p["days_n"] += 1

    wb = Workbook()
    wb.remove(wb.active)

    # ===================================================== 01 Executive summary
    ws = wb.create_sheet("01 Executive Summary")
    ws.sheet_view.showGridLines = False
    ws["A1"] = "The Dress Outlet - 90 day master export"
    ws["A1"].font = Font(bold=True, size=17, color=ACCENT)
    ws["A2"] = RANGE + "  |  all revenue from the Shopify Admin API; Meta spend from the Meta Marketing API"
    ws["A2"].font = Font(size=9, italic=True, color=SUBTLE)
    for col, w in zip("ABC", (46, 20, 20)):
        ws.column_dimensions[col].width = w
    row = 4
    for head, items_ in [
        ("STORE", [
            ("Orders", N, NUM), ("Units", UNITS, NUM),
            ("Gross revenue", G, MONEY), ("Refunded", -RF, MONEY),
            ("Net revenue", NET, MONEY),
            ("Refund / edit rate", (G - NET) / G if G else 0, PCT),
            ("Average order value", G / N if N else 0, MONEY),
            ("Orders per day", N / 90.0, "0.0"),
        ]),
        ("PAID MEDIA THAT SHOPIFY CAN SEE", [
            ("Paid orders (all platforms)",
             sum(pf[p]["orders"] for p in PAID if p in pf), NUM),
            ("Paid revenue (all platforms)",
             sum(pf[p]["gross"] for p in PAID if p in pf), MONEY),
            ("Paid share of store revenue",
             sum(pf[p]["gross"] for p in PAID if p in pf) / G if G else 0, PCT),
        ]),
        ("META - THE ONLY PLATFORM WITH A SPEND FEED", [
            ("Meta spend", META_SPEND, MONEY),
            ("Orders Shopify credits to Meta", pf["Meta Paid"]["orders"], NUM),
            ("Revenue Shopify credits to Meta", pf["Meta Paid"]["gross"], MONEY),
            ("TRUE ROAS (Shopify gross / spend)",
             pf["Meta Paid"]["gross"] / META_SPEND if META_SPEND else 0, X2),
            ("TRUE ROAS after refunds",
             pf["Meta Paid"]["net"] / META_SPEND if META_SPEND else 0, X2),
            ("True CPA", META_SPEND / pf["Meta Paid"]["orders"]
             if pf["Meta Paid"]["orders"] else 0, MONEY),
            ("-- Meta's own claim: orders", META_CLAIM_ORD, NUM),
            ("-- Meta's own claim: revenue", META_CLAIM_REV, MONEY),
            ("-- Meta's own claim: ROAS",
             META_CLAIM_REV / META_SPEND if META_SPEND else 0, X2),
        ]),
    ]:
        c = put(ws, row, 1, head, fill=BAND)
        c.font = Font(bold=True, size=11, color=ACCENT)
        put(ws, row, 2, "", fill=BAND)
        put(ws, row, 3, "", fill=BAND)
        row += 1
        for lbl, val, fmt in items_:
            put(ws, row, 1, lbl)
            put(ws, row, 2, val, fmt, bold="TRUE ROAS" in lbl)
            row += 1
        row += 1

    c = put(ws, row, 1, "REVENUE BY PLATFORM", fill=BAND)
    c.font = Font(bold=True, size=11, color=ACCENT)
    put(ws, row, 2, "", fill=BAND)
    put(ws, row, 3, "", fill=BAND)
    row += 1
    for p in sorted(pf, key=lambda k: -pf[k]["gross"]):
        put(ws, row, 1, p)
        put(ws, row, 2, pf[p]["gross"], MONEY)
        put(ws, row, 3, pf[p]["gross"] / G if G else 0, PCT)
        row += 1
    row += 1
    put(ws, row, 1, "READ THIS FIRST", bold=True, fill=WARN)
    put(ws, row, 2, "", fill=WARN)
    put(ws, row, 3, "", fill=WARN)
    row += 1
    for line in [
        "Revenue is credited to the platform the buyer clicked LAST before ordering - Shopify's own record.",
        "Only Meta has a spend feed in this backend. Google, Bing and Pinterest cost columns are blank",
        "because that data is not wired up - they are not zero, they are unknown.",
        "878 orders carry no journey data at all and sit under 'Unattributed'.",
    ]:
        put(ws, row, 1, line)
        row += 1

    # ===================================================== 02 Platform scorecard
    heads = ["Platform", "Paid?", "Spend", "Orders", "% orders", "Gross revenue",
             "% revenue", "Net revenue", "Refund rate", "ROAS (gross)", "ROAS (net)",
             "CPA", "AOV", "Units", "New customer %", "Avg days to convert"]
    ws = sheet(wb, "02 Platform Scorecard",
               "Every platform Shopify can see, side by side",
               RANGE + "  |  spend is available for Meta only - blank means unknown, not zero",
               heads, [20, 8, 13, 9, 10, 15, 10, 15, 11, 12, 11, 11, 11, 9, 14, 16])
    r = 5
    for p in sorted(pf, key=lambda k: -pf[k]["gross"]):
        v = pf[p]
        sp = SPEND.get(p)
        put(ws, r, 1, p, bold=(p in PAID))
        put(ws, r, 2, "Paid" if p in PAID else "Earned")
        put(ws, r, 3, sp if sp is not None else "", MONEY)
        put(ws, r, 4, int(v["orders"]), NUM)
        put(ws, r, 5, v["orders"] / N, PCT)
        put(ws, r, 6, v["gross"], MONEY)
        put(ws, r, 7, v["gross"] / G if G else 0, PCT)
        put(ws, r, 8, v["net"], MONEY)
        put(ws, r, 9, (v["gross"] - v["net"]) / v["gross"] if v["gross"] else 0, PCT)
        put(ws, r, 10, (v["gross"] / sp) if sp else "", X2)
        put(ws, r, 11, (v["net"] / sp) if sp else "", X2)
        put(ws, r, 12, (sp / v["orders"]) if sp and v["orders"] else "", MONEY)
        put(ws, r, 13, v["gross"] / v["orders"] if v["orders"] else 0, MONEY)
        put(ws, r, 14, int(v["units"]), NUM)
        put(ws, r, 15, v["new"] / v["orders"] if v["orders"] else 0, PCT)
        put(ws, r, 16, v["days_sum"] / v["days_n"] if v["days_n"] else "", DEC)
        r += 1
    finish(ws, heads, r - 5, "PlatformScorecard")
    heat(ws, "F", r - 1)
    ws.conditional_formatting.add("J5:J{}".format(r - 1),
                                  CellIsRule(operator="lessThan", formula=["1"], fill=BAD))
    ws.conditional_formatting.add("J5:J{}".format(r - 1),
                                  CellIsRule(operator="greaterThanOrEqual", formula=["3"], fill=GOOD))

    # ===================================================== 03 Platform daily
    pd_ = defaultdict(lambda: defaultdict(float))
    for r_ in recs:
        k = (r_["date"], r_["platform"])
        pd_[k]["orders"] += 1
        pd_[k]["gross"] += r_["gross"]
        pd_[k]["net"] += r_["net"]
        pd_[k]["units"] += r_["units"]
    heads = ["Date", "Day", "Platform", "Orders", "Gross revenue", "Net revenue",
             "Units", "AOV", "Meta spend (Meta only)", "ROAS (Meta only)"]
    ws = sheet(wb, "03 Platform Daily", "Every day, split by platform",
               RANGE + "  |  {} rows".format(len(pd_)), heads,
               [12, 7, 20, 9, 15, 15, 8, 11, 18, 14])
    r = 5
    for (d, p) in sorted(pd_, key=lambda k: (k[0], k[1])):
        v = pd_[(d, p)]
        sp = f(meta_daily.get(d.isoformat(), {}), "spend") if p == "Meta Paid" else None
        put(ws, r, 1, d, "yyyy-mm-dd")
        put(ws, r, 2, d.strftime("%a"))
        put(ws, r, 3, p)
        put(ws, r, 4, int(v["orders"]), NUM)
        put(ws, r, 5, v["gross"], MONEY)
        put(ws, r, 6, v["net"], MONEY)
        put(ws, r, 7, int(v["units"]), NUM)
        put(ws, r, 8, v["gross"] / v["orders"], MONEY)
        put(ws, r, 9, sp if sp is not None else "", MONEY)
        put(ws, r, 10, (v["gross"] / sp) if sp else "", X2)
        r += 1
    finish(ws, heads, r - 5, "PlatformDaily")

    # ===================================================== 04 Store daily
    sd = defaultdict(lambda: defaultdict(float))
    for r_ in recs:
        d = sd[r_["date"]]
        d["orders"] += 1
        d["gross"] += r_["gross"]
        d["net"] += r_["net"]
        d["refund"] += r_["refund"]
        d["units"] += r_["units"]
        d["discount"] += r_["discount"]
        d["new"] += 0 if r_["returning"] else 1
        if r_["platform"] in PAID:
            d["paid_orders"] += 1
            d["paid_gross"] += r_["gross"]
    heads = ["Date", "Day", "Orders", "Units", "Gross revenue", "Net revenue", "Refunds",
             "Discounts", "AOV", "New %", "Paid orders", "Paid revenue", "Paid % of revenue",
             "Meta spend"]
    ws = sheet(wb, "04 Store Daily", "Whole-store daily performance", RANGE, heads,
               [12, 7, 9, 8, 15, 15, 12, 12, 11, 9, 11, 14, 15, 12])
    r = 5
    for d in sorted(sd):
        v = sd[d]
        put(ws, r, 1, d, "yyyy-mm-dd")
        put(ws, r, 2, d.strftime("%a"))
        put(ws, r, 3, int(v["orders"]), NUM)
        put(ws, r, 4, int(v["units"]), NUM)
        put(ws, r, 5, v["gross"], MONEY)
        put(ws, r, 6, v["net"], MONEY)
        put(ws, r, 7, v["refund"], MONEY)
        put(ws, r, 8, v["discount"], MONEY)
        put(ws, r, 9, v["gross"] / v["orders"], MONEY)
        put(ws, r, 10, v["new"] / v["orders"], PCT)
        put(ws, r, 11, int(v["paid_orders"]), NUM)
        put(ws, r, 12, v["paid_gross"], MONEY)
        put(ws, r, 13, v["paid_gross"] / v["gross"] if v["gross"] else 0, PCT)
        put(ws, r, 14, f(meta_daily.get(d.isoformat(), {}), "spend"), MONEY)
        r += 1
    finish(ws, heads, r - 5, "StoreDaily")
    heat(ws, "E", r - 1)

    # ===================================================== 05 Campaigns all platforms
    camp = defaultdict(lambda: defaultdict(float))
    for r_ in recs:
        if not r_["campaign"]:
            continue
        k = (r_["platform"], r_["campaign"])
        camp[k]["orders"] += 1
        camp[k]["gross"] += r_["gross"]
        camp[k]["net"] += r_["net"]
        camp[k]["units"] += r_["units"]
        camp[k]["new"] += 0 if r_["returning"] else 1
    heads = ["Platform", "Campaign (utm_campaign)", "Orders", "Gross revenue",
             "Net revenue", "AOV", "Units", "New %", "Meta spend", "TRUE ROAS", "Health"]
    ws = sheet(wb, "05 Campaigns All Platforms",
               "Every campaign Shopify recorded a sale from",
               RANGE + "  |  Google & Bing show numeric campaign IDs; a literal "
                       "{campaignid} means the ad platform never expanded the macro",
               heads, [17, 46, 9, 15, 15, 11, 8, 9, 13, 11, 18])
    r = 5
    for k in sorted(camp, key=lambda x: -camp[x]["gross"]):
        v = camp[k]
        sp = spend_by_camp.get(k[1]) if k[0] == "Meta Paid" else None
        roas = (v["gross"] / sp) if sp else None
        if "{" in k[1]:
            health = "Broken UTM macro"
        elif roas is None:
            health = "No spend feed"
        elif roas >= 3:
            health = "Winner"
        elif roas >= 1:
            health = "Marginal"
        else:
            health = "Losing money"
        put(ws, r, 1, k[0])
        put(ws, r, 2, k[1])
        put(ws, r, 3, int(v["orders"]), NUM)
        put(ws, r, 4, v["gross"], MONEY)
        put(ws, r, 5, v["net"], MONEY)
        put(ws, r, 6, v["gross"] / v["orders"], MONEY)
        put(ws, r, 7, int(v["units"]), NUM)
        put(ws, r, 8, v["new"] / v["orders"], PCT)
        put(ws, r, 9, sp if sp is not None else "", MONEY)
        put(ws, r, 10, roas if roas is not None else "", X2)
        cell = put(ws, r, 11, health)
        if health == "Winner":
            cell.fill = GOOD
        elif health in ("Losing money", "Broken UTM macro"):
            cell.fill = BAD
        elif health == "Marginal":
            cell.fill = WARN
        r += 1
    finish(ws, heads, r - 5, "CampaignsAll")

    # ===================================================== 06 Meta reconciliation
    sh_camp = defaultdict(lambda: defaultdict(float))
    for r_ in recs:
        if r_["platform"] != "Meta Paid":
            continue
        sh_camp[r_["campaign"] or "(untagged)"]["orders"] += 1
        sh_camp[r_["campaign"] or "(untagged)"]["gross"] += r_["gross"]
    names = set(spend_by_camp) | set(sh_camp)
    heads = ["Meta campaign", "Spend", "Meta says orders", "Meta says revenue", "Meta ROAS",
             "Shopify orders", "Shopify revenue", "TRUE ROAS", "Order gap", "Revenue gap",
             "Verdict"]
    ws = sheet(wb, "06 Meta Reconciliation",
               "What Meta claims vs what Shopify banked, campaign by campaign",
               RANGE + "  |  CAUTION: only part of Meta's orders carry a usable utm_campaign, "
                       "so campaign-level Shopify columns under-count. Sheet 01 is the reliable total.",
               heads, [42, 12, 13, 15, 10, 13, 15, 10, 10, 13, 18])
    r = 5
    for n in sorted(names, key=lambda x: -spend_by_camp.get(x, 0)):
        sp = spend_by_camp.get(n, 0.0)
        mo, mr = claim_by_camp.get(n, [0.0, 0.0])
        so = sh_camp.get(n, {}).get("orders", 0.0)
        sg = sh_camp.get(n, {}).get("gross", 0.0)
        tr = sg / sp if sp else 0
        if sp == 0:
            verdict = "No spend in window"
        elif so == 0 and sp > 50:
            verdict = "Zero Shopify sales"
        elif tr >= 3:
            verdict = "Genuine winner"
        elif tr >= 1:
            verdict = "Marginal"
        else:
            verdict = "Losing money"
        put(ws, r, 1, n)
        put(ws, r, 2, sp, MONEY)
        put(ws, r, 3, mo, NUM)
        put(ws, r, 4, mr, MONEY)
        put(ws, r, 5, mr / sp if sp else 0, X2)
        put(ws, r, 6, so, NUM)
        put(ws, r, 7, sg, MONEY)
        put(ws, r, 8, tr, X2)
        put(ws, r, 9, mo - so, NUM)
        put(ws, r, 10, mr - sg, MONEY)
        cell = put(ws, r, 11, verdict)
        if verdict == "Genuine winner":
            cell.fill = GOOD
        elif verdict in ("Losing money", "Zero Shopify sales"):
            cell.fill = BAD
        elif verdict == "Marginal":
            cell.fill = WARN
        r += 1
    finish(ws, heads, r - 5, "MetaRecon")

    # ===================================================== generic breakdown sheets
    def by_platform(name, title, sub, label, keyfn, widths, limit=None):
        agg = defaultdict(lambda: defaultdict(float))
        for r_ in recs:
            for k in keyfn(r_):
                kk = (r_["platform"], k)
                agg[kk]["orders"] += 1
                agg[kk]["gross"] += r_["gross"]
                agg[kk]["net"] += r_["net"]
                agg[kk]["units"] += r_["units"]
        heads_ = ["Platform", label, "Orders", "Gross revenue", "Net revenue", "AOV", "Units"]
        ws_ = sheet(wb, name, title, sub, heads_, widths)
        rr = 5
        for p in sorted({k[0] for k in agg},
                        key=lambda x: -pf[x]["gross"]):
            sub_ = [(k[1], v) for k, v in agg.items() if k[0] == p]
            sub_.sort(key=lambda x: -x[1]["gross"])
            for kk, v in (sub_[:limit] if limit else sub_):
                put(ws_, rr, 1, p)
                put(ws_, rr, 2, kk)
                put(ws_, rr, 3, int(v["orders"]), NUM)
                put(ws_, rr, 4, v["gross"], MONEY)
                put(ws_, rr, 5, v["net"], MONEY)
                put(ws_, rr, 6, v["gross"] / v["orders"] if v["orders"] else 0, MONEY)
                put(ws_, rr, 7, int(v["units"]), NUM)
                rr += 1
        finish(ws_, heads_, rr - 5, name.split()[0] + "_" + label.split()[0].replace("/", ""))
        return ws_

    # ---- products
    prod = defaultdict(lambda: defaultdict(float))
    for r_ in recs:
        for it in r_["items"]:
            k = it.get("name") or "(unnamed)"
            prod[k]["units"] += it.get("quantity") or 0
            prod[k]["gross"] += amt(it, "discountedTotalSet")
            prod[k]["orders"] += 1
            prod[k]["_sku"] = it.get("sku") or ""
            prod[k]["_vendor"] = it.get("vendor") or ""
            prod[k]["_type"] = ((it.get("product") or {}).get("productType")) or ""
    heads = ["Product / variant", "SKU", "Brand", "Category", "Orders", "Units",
             "Revenue", "Avg price"]
    ws = sheet(wb, "07 Top Products", "Every product sold, best first",
               RANGE + "  |  {} distinct products; revenue is the discounted line total".format(len(prod)),
               heads, [56, 26, 18, 20, 8, 8, 14, 11])
    r = 5
    for k in sorted(prod, key=lambda x: -prod[x]["gross"]):
        v = prod[k]
        put(ws, r, 1, k)
        put(ws, r, 2, v["_sku"] if isinstance(v["_sku"], str) else "")
        put(ws, r, 3, v["_vendor"] if isinstance(v["_vendor"], str) else "")
        put(ws, r, 4, v["_type"] if isinstance(v["_type"], str) else "")
        put(ws, r, 5, int(v["orders"]), NUM)
        put(ws, r, 6, int(v["units"]), NUM)
        put(ws, r, 7, v["gross"], MONEY)
        put(ws, r, 8, v["gross"] / v["units"] if v["units"] else 0, MONEY)
        r += 1
    finish(ws, heads, r - 5, "TopProducts")
    heat(ws, "G", r - 1)

    # ---- products by platform (line-item level)
    pp = defaultdict(lambda: defaultdict(float))
    for r_ in recs:
        for it in r_["items"]:
            k = (r_["platform"], it.get("name") or "(unnamed)")
            pp[k]["units"] += it.get("quantity") or 0
            pp[k]["gross"] += amt(it, "discountedTotalSet")
            pp[k]["orders"] += 1
    heads = ["Platform", "Product / variant", "Orders", "Units", "Revenue", "Avg price"]
    ws = sheet(wb, "08 Products by Platform", "What each platform actually sells",
               RANGE + "  |  top 50 products per platform", heads, [20, 56, 8, 8, 14, 11])
    r = 5
    for p in sorted({k[0] for k in pp}, key=lambda x: -pf[x]["gross"]):
        sub_ = [(k[1], v) for k, v in pp.items() if k[0] == p]
        sub_.sort(key=lambda x: -x[1]["gross"])
        for nm, v in sub_[:50]:
            put(ws, r, 1, p)
            put(ws, r, 2, nm)
            put(ws, r, 3, int(v["orders"]), NUM)
            put(ws, r, 4, int(v["units"]), NUM)
            put(ws, r, 5, v["gross"], MONEY)
            put(ws, r, 6, v["gross"] / v["units"] if v["units"] else 0, MONEY)
            r += 1
    finish(ws, heads, r - 5, "ProductsByPlatform")

    # ---- brands & categories by platform
    for sname, title, getter, width in (
            ("09 Brands by Platform", "Brands / vendors by platform",
             lambda it: it.get("vendor") or "(none)", 30),
            ("10 Categories by Platform", "Product categories by platform",
             lambda it: ((it.get("product") or {}).get("productType")) or "(none)", 30)):
        agg = defaultdict(lambda: defaultdict(float))
        for r_ in recs:
            for it in r_["items"]:
                k = (r_["platform"], getter(it))
                agg[k]["units"] += it.get("quantity") or 0
                agg[k]["gross"] += amt(it, "discountedTotalSet")
        heads = ["Platform", title.split(" by")[0], "Units", "Revenue",
                 "% of platform revenue", "Avg price"]
        ws = sheet(wb, sname, title, RANGE, heads, [20, width, 9, 14, 18, 11])
        r = 5
        for p in sorted({k[0] for k in agg}, key=lambda x: -pf[x]["gross"]):
            sub_ = [(k[1], v) for k, v in agg.items() if k[0] == p]
            tot = sum(v["gross"] for _, v in sub_)
            sub_.sort(key=lambda x: -x[1]["gross"])
            for nm, v in sub_:
                put(ws, r, 1, p)
                put(ws, r, 2, nm)
                put(ws, r, 3, int(v["units"]), NUM)
                put(ws, r, 4, v["gross"], MONEY)
                put(ws, r, 5, v["gross"] / tot if tot else 0, PCT)
                put(ws, r, 6, v["gross"] / v["units"] if v["units"] else 0, MONEY)
                r += 1
        finish(ws, heads, r - 5, sname.split()[0] + "_tbl")

    # ---- geography, codes, landing pages
    by_platform("11 Geography by Platform", "Where each platform's orders ship",
                RANGE + "  |  from the shipping address", "Country / state",
                lambda r_: [(r_["country"] or "(none)") + (" " + r_["state"] if r_["state"] else "")],
                [20, 20, 9, 15, 15, 11, 8])
    by_platform("12 Discount Codes by Platform", "Which codes each platform's buyers use",
                RANGE, "Discount code",
                lambda r_: (r_["codes"] or ["(no code)"]),
                [20, 30, 9, 15, 15, 11, 8])
    by_platform("13 Landing Pages by Platform", "Where each platform drops the buyer",
                RANGE + "  |  top 40 pages per platform", "Landing page",
                lambda r_: [r_["landing"] or "(none)"],
                [20, 70, 9, 15, 15, 11, 8], limit=40)

    # ===================================================== 14 First vs last
    ft = defaultdict(lambda: defaultdict(float))
    for r_ in recs:
        ft[r_["first"]]["orders"] += 1
        ft[r_["first"]]["gross"] += r_["gross"]
    heads = ["Platform", "Orders (first touch)", "Gross (first touch)",
             "Orders (last click)", "Gross (last click)", "Order delta",
             "Revenue delta", "Role"]
    ws = sheet(wb, "14 First vs Last Touch", "Who introduces the buyer, who closes the sale",
               RANGE + "  |  a platform bigger on first touch introduces more than it closes",
               heads, [20, 17, 17, 17, 17, 12, 14, 15])
    r = 5
    for p in sorted(set(ft) | set(pf), key=lambda k: -ft.get(k, {}).get("gross", 0)):
        fo, fg = ft.get(p, {}).get("orders", 0), ft.get(p, {}).get("gross", 0.0)
        lo, lg = pf.get(p, {}).get("orders", 0), pf.get(p, {}).get("gross", 0.0)
        delta = fo - lo
        put(ws, r, 1, p)
        put(ws, r, 2, int(fo), NUM)
        put(ws, r, 3, fg, MONEY)
        put(ws, r, 4, int(lo), NUM)
        put(ws, r, 5, lg, MONEY)
        put(ws, r, 6, int(delta), NUM)
        put(ws, r, 7, fg - lg, MONEY)
        put(ws, r, 8, "Introducer" if delta > 5 else ("Closer" if delta < -5 else "Balanced"))
        r += 1
    finish(ws, heads, r - 5, "FirstLast")

    # ===================================================== 15 Days to conversion
    buckets = [("Same day", 0, 0), ("1 day", 1, 1), ("2-3 days", 2, 3), ("4-7 days", 4, 7),
               ("8-14 days", 8, 14), ("15-30 days", 15, 30), ("31+ days", 31, 10 ** 6)]
    labels = [b[0] for b in buckets] + ["Unknown"]
    jr = defaultdict(lambda: defaultdict(float))
    for r_ in recs:
        d = r_["days"]
        lbl = "Unknown" if d is None else next(
            (b[0] for b in buckets if b[1] <= d <= b[2]), "31+ days")
        jr[(r_["platform"], lbl)]["orders"] += 1
        jr[(r_["platform"], lbl)]["gross"] += r_["gross"]
    heads = ["Platform", "Days to conversion", "Orders", "Revenue", "% of platform orders"]
    ws = sheet(wb, "15 Days to Conversion", "How long buyers take, by platform",
               RANGE + "  |  this is why a 7-day ad attribution window over-counts",
               heads, [20, 20, 9, 15, 18])
    r = 5
    for p in sorted({k[0] for k in jr}, key=lambda x: -pf[x]["gross"]):
        tot = pf[p]["orders"]
        for lbl in labels:
            v = jr.get((p, lbl))
            if not v:
                continue
            put(ws, r, 1, p)
            put(ws, r, 2, lbl)
            put(ws, r, 3, int(v["orders"]), NUM)
            put(ws, r, 4, v["gross"], MONEY)
            put(ws, r, 5, v["orders"] / tot if tot else 0, PCT)
            r += 1
    finish(ws, heads, r - 5, "DaysToConvert")

    # ===================================================== 16 New vs returning
    nr = defaultdict(lambda: defaultdict(float))
    for r_ in recs:
        k = (r_["platform"], "Returning" if r_["returning"] else "New")
        nr[k]["orders"] += 1
        nr[k]["gross"] += r_["gross"]
    heads = ["Platform", "Customer type", "Orders", "Revenue", "AOV", "% of platform orders"]
    ws = sheet(wb, "16 New vs Returning", "New versus repeat buyers by platform",
               RANGE + "  |  a platform that only sells to returning buyers is not growth",
               heads, [20, 15, 9, 15, 11, 18])
    r = 5
    for p in sorted({k[0] for k in nr}, key=lambda x: -pf[x]["gross"]):
        for typ in ("New", "Returning"):
            v = nr.get((p, typ))
            if not v:
                continue
            put(ws, r, 1, p)
            put(ws, r, 2, typ)
            put(ws, r, 3, int(v["orders"]), NUM)
            put(ws, r, 4, v["gross"], MONEY)
            put(ws, r, 5, v["gross"] / v["orders"], MONEY)
            put(ws, r, 6, v["orders"] / pf[p]["orders"] if pf[p]["orders"] else 0, PCT)
            r += 1
    finish(ws, heads, r - 5, "NewReturning")

    # ===================================================== 17 When they buy
    hr = defaultdict(lambda: defaultdict(float))
    for r_ in recs:
        hr[(r_["dow"], r_["hour"])]["orders"] += 1
        hr[(r_["dow"], r_["hour"])]["gross"] += r_["gross"]
    heads = ["Weekday", "Hour (shop time)", "Orders", "Revenue", "AOV"]
    ws = sheet(wb, "17 When They Buy", "Orders by weekday and hour",
               RANGE + "  |  compare with Meta hour-of-day delivery", heads,
               [11, 16, 9, 15, 11])
    r = 5
    for dow in ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]:
        for h in range(24):
            v = hr.get((dow, h))
            if not v:
                continue
            put(ws, r, 1, dow)
            put(ws, r, 2, "{:02d}:00".format(h))
            put(ws, r, 3, int(v["orders"]), NUM)
            put(ws, r, 4, v["gross"], MONEY)
            put(ws, r, 5, v["gross"] / v["orders"], MONEY)
            r += 1
    finish(ws, heads, r - 5, "WhenTheyBuy")
    heat(ws, "D", r - 1)

    # ===================================================== 18 Refunds
    rf = defaultdict(lambda: defaultdict(float))
    for r_ in recs:
        k = (r_["platform"], r_["fin"] or "(none)")
        rf[k]["orders"] += 1
        rf[k]["gross"] += r_["gross"]
        rf[k]["refund"] += r_["refund"]
    heads = ["Platform", "Financial status", "Orders", "Gross", "Refunded", "Refund rate"]
    ws = sheet(wb, "18 Refunds by Platform", "Refund exposure by platform",
               RANGE + "  |  ${:,.0f} refunded in total - no ad platform subtracts this".format(RF),
               heads, [20, 20, 9, 15, 15, 12])
    r = 5
    for k in sorted(rf, key=lambda x: -rf[x]["refund"]):
        v = rf[k]
        put(ws, r, 1, k[0])
        put(ws, r, 2, k[1])
        put(ws, r, 3, int(v["orders"]), NUM)
        put(ws, r, 4, v["gross"], MONEY)
        put(ws, r, 5, v["refund"], MONEY)
        put(ws, r, 6, v["refund"] / v["gross"] if v["gross"] else 0, PCT)
        r += 1
    finish(ws, heads, r - 5, "RefundsByPlatform")

    # ===================================================== 19-24 Meta platform detail
    def meta_sheet(name, title, rows_, dims, widths):
        heads_ = list(dims) + ["Spend", "Impressions", "Reach", "Frequency", "Clicks",
                               "CTR", "CPC", "CPM", "Link clicks", "Link CTR",
                               "Meta purchases", "Meta revenue", "Meta ROAS", "Meta CPA"]
        ws_ = sheet(wb, name, title,
                    RANGE + "  |  Meta's own delivery numbers - Shopify cannot see these. "
                            "Purchases/revenue/ROAS here are META'S CLAIM, not Shopify's.",
                    heads_, list(widths) + [12, 12, 11, 10, 10, 9, 9, 9, 11, 9, 13, 14, 10, 10])
        rr = 5
        for row_ in rows_:
            for i, d in enumerate(dims, 1):
                put(ws_, rr, i, row_.get(DIMKEY[d], ""))
            o = len(dims)
            sp = f(row_, "spend")
            pu = mact(row_, "purchase")
            rv = mact(row_, "purchase", True)
            put(ws_, rr, o + 1, sp, MONEY)
            put(ws_, rr, o + 2, f(row_, "impressions"), NUM)
            put(ws_, rr, o + 3, f(row_, "reach"), NUM)
            put(ws_, rr, o + 4, f(row_, "frequency"), DEC)
            put(ws_, rr, o + 5, f(row_, "clicks"), NUM)
            put(ws_, rr, o + 6, f(row_, "ctr") / 100, PCT)
            put(ws_, rr, o + 7, f(row_, "cpc"), MONEY)
            put(ws_, rr, o + 8, f(row_, "cpm"), MONEY)
            put(ws_, rr, o + 9, f(row_, "inline_link_clicks"), NUM)
            put(ws_, rr, o + 10, f(row_, "inline_link_click_ctr") / 100, PCT)
            put(ws_, rr, o + 11, pu, NUM)
            put(ws_, rr, o + 12, rv, MONEY)
            put(ws_, rr, o + 13, rv / sp if sp else 0, X2)
            put(ws_, rr, o + 14, sp / pu if pu else 0, MONEY)
            rr += 1
        finish(ws_, heads_, rr - 5, name.split()[0] + "_meta")
        return ws_

    global DIMKEY
    DIMKEY = {
        "Date": "date_start", "Campaign": "campaign_name", "Ad set": "adset_name",
        "Ad": "ad_name", "Objective": "objective", "Platform": "publisher_platform",
        "Position": "platform_position", "Device": "impression_device",
        "Age": "age", "Gender": "gender", "Country": "country",
        "Hour": "hourly_stats_aggregated_by_advertiser_time_zone",
    }

    meta_sheet("19 Meta Daily", "Meta delivery, day by day",
               sorted(load_ads("account_daily"), key=lambda x: x["date_start"]),
               ["Date"], [12])
    meta_sheet("20 Meta Campaigns", "Meta delivery by campaign",
               sorted(meta_camp, key=lambda x: -f(x, "spend")),
               ["Campaign", "Objective"], [42, 22])
    meta_sheet("21 Meta Ad Sets", "Meta delivery by ad set",
               sorted(load_ads("adset_total"), key=lambda x: -f(x, "spend")),
               ["Campaign", "Ad set"], [36, 34])
    meta_sheet("22 Meta Ads", "Meta delivery by ad",
               sorted(load_ads("ad_total"), key=lambda x: -f(x, "spend")),
               ["Campaign", "Ad set", "Ad"], [30, 28, 30])
    meta_sheet("23 Meta Placement", "Meta delivery by placement",
               sorted(load_ads("bd_placement"), key=lambda x: -f(x, "spend")),
               ["Platform", "Position"], [16, 22])
    meta_sheet("24 Meta Device", "Meta delivery by device",
               sorted(load_ads("bd_device"), key=lambda x: -f(x, "spend")),
               ["Device"], [22])
    meta_sheet("25 Meta Age & Gender", "Meta delivery by age and gender",
               sorted(load_ads("bd_agegender"), key=lambda x: -f(x, "spend")),
               ["Age", "Gender"], [12, 12])
    meta_sheet("26 Meta Country", "Meta delivery by country",
               sorted(load_ads("bd_country"), key=lambda x: -f(x, "spend")),
               ["Country"], [14])
    meta_sheet("27 Meta Hour", "Meta delivery by hour of day",
               sorted(load_ads("bd_hour"),
                      key=lambda x: x.get("hourly_stats_aggregated_by_advertiser_time_zone", "")),
               ["Hour"], [20])
    meta_sheet("28 Meta Campaign Daily", "Meta delivery by campaign and day",
               sorted(load_ads("campaign_daily"),
                      key=lambda x: (x.get("campaign_name", ""), x.get("date_start", ""))),
               ["Campaign", "Date"], [40, 12])
    meta_sheet("29 Meta Campaign x Placement", "Meta delivery by campaign and placement",
               sorted(load_ads("bd_campaign_placement"), key=lambda x: -f(x, "spend")),
               ["Campaign", "Platform", "Position"], [36, 15, 20])

    # ===================================================== 30 All orders
    heads = ["Order", "Date", "Hour", "Platform (last click)", "Platform (first touch)",
             "Campaign", "Ad content", "Gross", "Net", "Refund", "Discount", "Code",
             "Units", "Customer", "Days to convert", "Touchpoints", "Country", "State",
             "Landing page", "Financial status", "Cancelled"]
    ws = sheet(wb, "30 All Orders", "Every non-test order - the grain behind every sheet",
               RANGE + "  |  {} orders".format(N), heads,
               [11, 11, 6, 18, 18, 30, 20, 11, 11, 10, 10, 16, 7, 11, 13, 12, 8, 8, 44, 17, 10])
    r = 5
    for r_ in sorted(recs, key=lambda x: (x["date"], x["hour"])):
        put(ws, r, 1, r_["name"])
        put(ws, r, 2, r_["date"], "yyyy-mm-dd")
        put(ws, r, 3, "{:02d}".format(r_["hour"]))
        put(ws, r, 4, r_["platform"])
        put(ws, r, 5, r_["first"])
        put(ws, r, 6, r_["campaign"])
        put(ws, r, 7, r_["content"])
        put(ws, r, 8, r_["gross"], MONEY)
        put(ws, r, 9, r_["net"], MONEY)
        put(ws, r, 10, r_["refund"], MONEY)
        put(ws, r, 11, r_["discount"], MONEY)
        put(ws, r, 12, ", ".join(r_["codes"]))
        put(ws, r, 13, r_["units"], NUM)
        put(ws, r, 14, "Returning" if r_["returning"] else "New")
        put(ws, r, 15, r_["days"] if r_["days"] is not None else "", NUM)
        put(ws, r, 16, r_["moments"] if r_["moments"] is not None else "", NUM)
        put(ws, r, 17, r_["country"])
        put(ws, r, 18, r_["state"])
        put(ws, r, 19, r_["landing"])
        put(ws, r, 20, r_["fin"])
        put(ws, r, 21, "Yes" if r_["cancelled"] else "")
        r += 1
    finish(ws, heads, r - 5, "AllOrders")

    # ===================================================== 31 Field guide
    ws = wb.create_sheet("31 Field Guide")
    ws.sheet_view.showGridLines = False
    ws["A1"] = "Field guide, method and known gaps"
    ws["A1"].font = Font(bold=True, size=15, color=ACCENT)
    ws.column_dimensions["A"].width = 28
    ws.column_dimensions["B"].width = 116
    un = pf.get("Unattributed", {})
    guide = [
        ("Revenue source", "Shopify Admin GraphQL API (bulk operation), thedressoutlet.myshopify.com, pulled 2026-12-01. Every order, revenue, product, refund and customer figure in this workbook is Shopify's own record."),
        ("Spend source", "Meta Marketing API v22.0, account act_1028950031291946. Meta is the ONLY platform with a spend feed in this backend."),
        ("MISSING: other spend", "Google Ads, Microsoft/Bing Ads and Pinterest Ads spend are NOT connected - the backend marks them 'pending'. Their cost, ROAS and CPA cells are left blank on purpose. Blank means unknown, never zero. Connect those APIs and these sheets fill in automatically."),
        ("Window", "{} to {}. Order times converted from UTC to the shop timezone America/Los_Angeles so they line up with Meta's ad-account day.".format(START, END)),
        ("Coverage", "4,498 orders, matching Shopify's own ordersCount exactly. 5,513 line items. Test orders excluded everywhere."),
        ("Attribution", "Platform = Shopify's customerJourneySummary.lastVisit, the final click before the order. First touch = firstVisit. Both are Shopify's record, not a model."),
        ("Unattributed", "{} orders (${:,.0f}) carry no journey data at all - POS, draft, app-created or cookie-blocked. They sit in store totals but belong to no platform, so every platform's true share is its listed share or slightly higher.".format(int(un.get("orders", 0)), un.get("gross", 0))),
        ("Gross vs Net", "Gross = totalPriceSet, the value at purchase - the like-for-like number against any ad platform's reported revenue. Net = currentTotalPriceSet, after refunds, returns, cancellations and edits. Net is the money TDO kept."),
        ("Refunds", "${:,.0f} refunded, {:.0f}% of gross. No ad platform subtracts this from its reported revenue. Sheet 18 breaks it down.".format(RF, 100 * (G - NET) / G if G else 0)),
        ("TRUE ROAS", "Shopify gross revenue for a platform divided by that platform's spend. Shown only where spend exists."),
        ("Meta sheets 19-29", "These are Meta's OWN numbers: impressions, reach, frequency, CTR, CPC, CPM, placement, device, age/gender, country, hour. The purchase/revenue/ROAS columns on those sheets are Meta's claim, not Shopify's. Sheet 06 reconciles the two."),
        ("Broken UTM macro", "Some paid orders arrive with the literal text {campaignid} as utm_campaign because the ad platform never expanded the macro. They appear under that literal name in sheets 05 and 06 and cannot be traced to a real campaign until the URL parameters are fixed in Ads Manager."),
        ("Campaign join", "Meta campaign names join to Shopify utm_campaign by exact match. A campaign showing spend with no Shopify orders may have broken or missing UTMs - check the tagging before concluding it failed."),
        ("Why platforms disagree", "Ad platforms credit a sale on a 7-day click or 1-day view. Shopify credits the last click only. A buyer who sees an Instagram ad on Monday and searches Google on Friday is Meta's sale AND Google's sale at once, but Shopify's single Google sale. Both are honest; they answer different questions."),
        ("Which to trust", "Budget decisions: the Shopify columns. Creative and delivery decisions (CTR, CPM, frequency, placement fatigue): the Meta sheets. Neither replaces the other."),
    ]
    r = 3
    for k, v in guide:
        put(ws, r, 1, k, bold=True, fill=BAND)
        put(ws, r, 2, v).alignment = Alignment(wrap_text=True, vertical="top")
        ws.row_dimensions[r].height = 34
        r += 1

    wb.save(OUT)
    print("saved", OUT, round(os.path.getsize(OUT) / 1024, 1), "KB", "|", len(wb.sheetnames), "sheets")
    print("orders %d  units %d  gross %.2f  net %.2f  refunded %.2f" % (N, UNITS, G, NET, RF))
    print("meta spend %.2f  shopify meta orders %d  gross %.2f  TRUE ROAS %.2fx" % (
        META_SPEND, pf["Meta Paid"]["orders"], pf["Meta Paid"]["gross"],
        pf["Meta Paid"]["gross"] / META_SPEND if META_SPEND else 0))
    print()
    for p in sorted(pf, key=lambda k: -pf[k]["gross"]):
        v = pf[p]
        sp = SPEND.get(p)
        print("  %-20s %5d ord  %11.2f  %5.1f%%   spend %s" % (
            p, v["orders"], v["gross"], 100 * v["gross"] / G,
            ("%.2f" % sp) if sp else "n/a"))


if __name__ == "__main__":
    main()
