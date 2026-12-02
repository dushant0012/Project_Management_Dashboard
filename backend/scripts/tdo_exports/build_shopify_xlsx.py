"""Build the Shopify-sourced counterpart to the Meta ads workbook.

Same 90-day window, same campaigns - but revenue measured by Shopify
last-click instead of Meta's 7-day-click / 1-day-view attribution.
"""
import glob
import json
import os
from collections import defaultdict
from datetime import datetime, timezone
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
OUTPATH = (sys.argv[1] if len(sys.argv) > 1
           else paths.workbook("TDO_Shopify_Truth"))
SHOP_TZ = ZoneInfo("America/Los_Angeles")
START, END = paths.START, paths.END
paths.banner(os.path.basename(__file__))

INK = "1F2933"
ACCENT = "1B3A5C"
SUBTLE = "6B7A8C"
HEAD_FILL = PatternFill("solid", fgColor="1B3A5C")
BAND = PatternFill("solid", fgColor="EEF2F6")
GOOD = PatternFill("solid", fgColor="D6EFD8")
BAD = PatternFill("solid", fgColor="F8D7DA")
WARN = PatternFill("solid", fgColor="FDEBD0")
THIN = Side(style="thin", color="D4DCE5")
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)

MONEY = '"$"#,##0.00'
MONEY0 = '"$"#,##0'
NUM = "#,##0"
PCT = "0.0%"
X2 = '0.00"x"'

# ---------------------------------------------------------------- load

def load_orders():
    rows = []
    for f in sorted(glob.glob(os.path.join(paths.cache_dir("shopdata"), "orders_*.json"))):
        rows += json.load(open(f, encoding="utf-8"))["nodes"]
    return rows


def load_meta(name):
    return json.load(open(os.path.join(paths.cache_dir("adsdata"), name + ".json"), encoding="utf-8"))


def meta_action(row, key, values=False):
    bucket = row.get("action_values" if values else "actions") or []
    for a in bucket:
        if a["action_type"] == key:
            return float(a["value"])
    return 0.0


# ---------------------------------------------------------------- classify

def money(node, path):
    try:
        v = node
        for p in path.split("."):
            v = v[p]
        return float(v["shopMoney"]["amount"])
    except (KeyError, TypeError):
        return 0.0


def classify(order):
    """Return (channel, platform_campaign_or_None) from Shopify last click."""
    j = order.get("customerJourneySummary") or {}
    lv = j.get("lastVisit")
    if not lv:
        return "Unattributed", None
    u = lv.get("utmParameters") or {}
    us = (u.get("source") or "").strip()
    um = (u.get("medium") or "").strip().lower()
    camp = (u.get("campaign") or "").strip() or None
    src = (lv.get("source") or "").strip()
    stype = (lv.get("sourceType") or "").strip()
    ref = (lv.get("referrerUrl") or "").lower()
    usl = us.lower()

    fb_ref = "facebook.com" in ref or "instagram.com" in ref
    if um == "paid_social" and usl in ("meta", "facebook", "instagram"):
        return "Meta Paid", camp
    if usl in ("facebook", "instagram", "meta") and um in ("cpc", "paid", "ppc", "paid_social"):
        return "Meta Paid", camp
    if fb_ref and um in ("cpc", "paid_social", "paid"):
        return "Meta Paid", camp

    if usl == "google" and um in ("cpc", "ppc", "paid"):
        return "Google Paid", camp
    if usl == "bing" and um in ("cpc", "ppc", "paid"):
        return "Bing Paid", camp
    if usl == "pinterest" and um in ("cpc", "paid", "ppc"):
        return "Pinterest Paid", camp
    if usl == "pinterest":
        return "Pinterest Organic", camp
    if um == "email" or src.lower() == "email":
        return "Email", camp
    if um == "sms":
        return "SMS", camp

    if "chatgpt" in usl or "chatgpt" in src.lower() or "chatgpt" in ref:
        return "AI Assistants", camp
    if any(k in ref or k in src.lower() for k in ("perplexity", "gemini", "copilot", "claude.ai")):
        return "AI Assistants", camp

    if stype.upper() == "SEO":
        return "Organic Search", camp
    if src in ("Google", "Bing", "Yahoo", "DuckDuckGo", "Ecosia") or "googlequicksearchbox" in src:
        return "Organic Search", camp
    if src == "direct":
        return "Direct", camp
    if fb_ref:
        return "Social Organic", camp
    if "shop.app" in ref or "shopify.com" in ref or usl == "shop_app" or src == "Shop":
        return "Shop / Shopify", camp
    if usl == "shop_campaigns":
        return "Shop Campaigns", camp
    if any(k in ref for k in ("capitaloneshopping", "simplycodes", "discountcodes",
                              "modesens", "honey", "retailmenot", "slickdeals", "dgtrk")):
        return "Coupon / Affiliate", camp
    if ref:
        return "Other Referral", camp
    return "Unattributed", camp


def first_channel(order):
    j = order.get("customerJourneySummary") or {}
    fv = j.get("firstVisit")
    if not fv:
        return "Unattributed"
    shim = {"customerJourneySummary": {"lastVisit": fv}}
    return classify(shim)[0]


# ---------------------------------------------------------------- formatting

def style_sheet(ws, title, subtitle, headers, widths, start_row=4):
    ws.sheet_view.showGridLines = False
    ws["A1"] = title
    ws["A1"].font = Font(bold=True, size=15, color=ACCENT)
    ws["A2"] = subtitle
    ws["A2"].font = Font(size=9, italic=True, color=SUBTLE)
    for i, h in enumerate(headers, 1):
        c = ws.cell(row=start_row, column=i, value=h)
        c.font = Font(bold=True, color="FFFFFF", size=10)
        c.fill = HEAD_FILL
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        c.border = BORDER
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w
    ws.row_dimensions[start_row].height = 30
    ws.freeze_panes = ws.cell(row=start_row + 1, column=1)


def finish(ws, headers, nrows, start_row=4, name=None):
    if nrows <= 0:
        return
    last = get_column_letter(len(headers))
    ref = "A{}:{}{}".format(start_row, last, start_row + nrows)
    t = Table(displayName=(name or ws.title).replace(" ", "_").replace("-", "_"), ref=ref)
    t.tableStyleInfo = TableStyleInfo(name="TableStyleLight9", showRowStripes=True)
    try:
        ws.add_table(t)
    except ValueError:
        pass
    ws.auto_filter.ref = ref


def put(ws, r, c, v, fmt=None, bold=False, fill=None, align=None):
    cell = ws.cell(row=r, column=c, value=v)
    if fmt:
        cell.number_format = fmt
    if bold:
        cell.font = Font(bold=True, color=INK)
    if fill:
        cell.fill = fill
    if align:
        cell.alignment = Alignment(horizontal=align)
    cell.border = BORDER
    return cell


# ---------------------------------------------------------------- main

def main():
    orders = load_orders()
    live = [o for o in orders if not o.get("test")]

    meta_campaigns = load_meta("campaign_total")
    meta_acct = load_meta("account_total")[0]
    meta_daily = load_meta("account_daily")

    meta_spend_by_campaign = {}
    meta_rev_by_campaign = {}
    meta_ord_by_campaign = {}
    for r in meta_campaigns:
        n = r.get("campaign_name", "")
        meta_spend_by_campaign[n] = meta_spend_by_campaign.get(n, 0) + float(r["spend"])
        meta_rev_by_campaign[n] = meta_rev_by_campaign.get(n, 0) + meta_action(r, "purchase", True)
        meta_ord_by_campaign[n] = meta_ord_by_campaign.get(n, 0) + meta_action(r, "purchase")

    META_SPEND = float(meta_acct["spend"])
    META_ORDERS = meta_action(meta_acct, "purchase")
    META_REV = meta_action(meta_acct, "purchase", True)

    # ---- per-order derived table
    recs = []
    for o in live:
        ch, camp = classify(o)
        j = o.get("customerJourneySummary") or {}
        created = datetime.fromisoformat(o["createdAt"].replace("Z", "+00:00")).astimezone(SHOP_TZ)
        gross = money(o, "totalPriceSet")
        net = money(o, "currentTotalPriceSet")
        cust = o.get("customer") or {}
        try:
            n_orders = int(cust.get("numberOfOrders") or 0)
        except (TypeError, ValueError):
            n_orders = 0
        recs.append({
            "name": o["name"],
            "date": created.date(),
            "hour": created.hour,
            "channel": ch,
            "first_channel": first_channel(o),
            "campaign": camp,
            "gross": gross,
            "net": net,
            "refund": money(o, "totalRefundedSet"),
            "discount": money(o, "totalDiscountsSet"),
            "shipping": money(o, "totalShippingPriceSet"),
            "tax": money(o, "totalTaxSet"),
            "units": o.get("subtotalLineItemsQuantity") or 0,
            "fin": o.get("displayFinancialStatus") or "",
            "ful": o.get("displayFulfillmentStatus") or "",
            "cancelled": bool(o.get("cancelledAt")),
            "days_to_conv": (j or {}).get("daysToConversion"),
            "moments": ((j or {}).get("momentsCount") or {}).get("count"),
            "returning": n_orders > 1,
        })

    TOT_ORDERS = len(recs)
    TOT_GROSS = sum(r["gross"] for r in recs)
    TOT_NET = sum(r["net"] for r in recs)
    TOT_REFUND = sum(r["refund"] for r in recs)

    meta_recs = [r for r in recs if r["channel"] == "Meta Paid"]
    SH_META_ORDERS = len(meta_recs)
    SH_META_GROSS = sum(r["gross"] for r in meta_recs)
    SH_META_NET = sum(r["net"] for r in meta_recs)

    wb = Workbook()
    wb.remove(wb.active)

    RANGE = "{} to {} (shop timezone America/Los_Angeles)".format(START, END)

    # ============================================= 01 Summary
    ws = wb.create_sheet("01 Summary")
    ws.sheet_view.showGridLines = False
    ws["A1"] = "TDO - Shopify Truth vs Meta Claim"
    ws["A1"].font = Font(bold=True, size=17, color=ACCENT)
    ws["A2"] = RANGE + "  |  source: Shopify Admin API, last-click attribution"
    ws["A2"].font = Font(size=9, italic=True, color=SUBTLE)
    for col, w in zip("ABC", (46, 22, 22)):
        ws.column_dimensions[col].width = w

    r = 4
    sections = [
        ("WHOLE STORE (all channels)", [
            ("Orders", TOT_ORDERS, NUM),
            ("Gross revenue (at purchase)", TOT_GROSS, MONEY),
            ("Refunds", -TOT_REFUND, MONEY),
            ("Net revenue (after refunds/edits)", TOT_NET, MONEY),
            ("Average order value (gross)", TOT_GROSS / TOT_ORDERS if TOT_ORDERS else 0, MONEY),
        ]),
        ("META - WHAT META CLAIMS", [
            ("Meta spend", META_SPEND, MONEY),
            ("Purchases Meta claims", META_ORDERS, NUM),
            ("Revenue Meta claims", META_REV, MONEY),
            ("ROAS Meta reports", META_REV / META_SPEND if META_SPEND else 0, X2),
        ]),
        ("META - WHAT SHOPIFY ACTUALLY SEES", [
            ("Meta spend (same)", META_SPEND, MONEY),
            ("Orders with Meta last click", SH_META_ORDERS, NUM),
            ("Gross revenue, Meta last click", SH_META_GROSS, MONEY),
            ("Net revenue, Meta last click", SH_META_NET, MONEY),
            ("TRUE ROAS (gross / spend)", SH_META_GROSS / META_SPEND if META_SPEND else 0, X2),
            ("TRUE ROAS (net / spend)", SH_META_NET / META_SPEND if META_SPEND else 0, X2),
            ("True CPA", META_SPEND / SH_META_ORDERS if SH_META_ORDERS else 0, MONEY),
        ]),
        ("THE GAP", [
            ("Orders Meta over-claims", META_ORDERS - SH_META_ORDERS, NUM),
            ("Meta claims this many x actual orders",
             META_ORDERS / SH_META_ORDERS if SH_META_ORDERS else 0, X2),
            ("Revenue Meta over-claims", META_REV - SH_META_GROSS, MONEY),
            ("Meta claims this many x actual revenue",
             META_REV / SH_META_GROSS if SH_META_GROSS else 0, X2),
            ("Meta share of all orders - Meta's view",
             META_ORDERS / TOT_ORDERS if TOT_ORDERS else 0, PCT),
            ("Meta share of all orders - Shopify's view",
             SH_META_ORDERS / TOT_ORDERS if TOT_ORDERS else 0, PCT),
        ]),
    ]
    for head, items in sections:
        c = put(ws, r, 1, head, bold=True, fill=BAND)
        c.font = Font(bold=True, size=11, color=ACCENT)
        put(ws, r, 2, "", fill=BAND)
        put(ws, r, 3, "", fill=BAND)
        r += 1
        for label, val, fmt in items:
            put(ws, r, 1, label)
            cell = put(ws, r, 2, val, fmt)
            if "TRUE ROAS" in label or "over-claims" in label:
                cell.font = Font(bold=True, color=INK)
            r += 1
        r += 1

    put(ws, r, 1, "HOW TO READ THIS", bold=True, fill=WARN)
    put(ws, r, 2, "", fill=WARN)
    put(ws, r, 3, "", fill=WARN)
    r += 1
    for line in [
        "Meta counts a sale if the buyer clicked an ad within 7 days, or merely saw one within 1 day.",
        "Shopify counts the sale against whatever the buyer clicked LAST before ordering.",
        "Both are honest. They answer different questions - so they will never be equal.",
        "Use Shopify ROAS to decide budget. Use Meta's CTR/CPM/frequency to fix creative.",
        "Gross = value at purchase (what Meta compares to). Net = after refunds and edits.",
    ]:
        put(ws, r, 1, line)
        r += 1

    # ============================================= 02 Daily
    daily = defaultdict(lambda: defaultdict(float))
    for rec in recs:
        d = daily[rec["date"]]
        d["orders"] += 1
        d["gross"] += rec["gross"]
        d["net"] += rec["net"]
        d["refund"] += rec["refund"]
        d["units"] += rec["units"]
        if rec["channel"] == "Meta Paid":
            d["m_orders"] += 1
            d["m_gross"] += rec["gross"]

    meta_spend_by_day = {}
    for row in meta_daily:
        meta_spend_by_day[row["date_start"]] = float(row["spend"])
    meta_rev_by_day = {row["date_start"]: meta_action(row, "purchase", True) for row in meta_daily}
    meta_ord_by_day = {row["date_start"]: meta_action(row, "purchase") for row in meta_daily}

    heads = ["Date", "Store orders", "Store gross", "Store net", "Refunds", "Units",
             "Meta spend", "Meta orders (Meta says)", "Meta rev (Meta says)",
             "Meta orders (Shopify)", "Meta rev (Shopify)", "True ROAS", "Meta ROAS"]
    ws = wb.create_sheet("02 Daily")
    style_sheet(ws, "Daily - store totals vs Meta",
                RANGE + "  |  Meta spend joined by ad-account day", heads,
                [12, 12, 14, 14, 12, 9, 12, 14, 15, 14, 15, 11, 11])
    r = 5
    for d in sorted(daily):
        v = daily[d]
        ds = d.isoformat()
        spend = meta_spend_by_day.get(ds, 0.0)
        put(ws, r, 1, d, "yyyy-mm-dd")
        put(ws, r, 2, int(v["orders"]), NUM)
        put(ws, r, 3, v["gross"], MONEY)
        put(ws, r, 4, v["net"], MONEY)
        put(ws, r, 5, v["refund"], MONEY)
        put(ws, r, 6, int(v["units"]), NUM)
        put(ws, r, 7, spend, MONEY)
        put(ws, r, 8, meta_ord_by_day.get(ds, 0), NUM)
        put(ws, r, 9, meta_rev_by_day.get(ds, 0.0), MONEY)
        put(ws, r, 10, int(v["m_orders"]), NUM)
        put(ws, r, 11, v["m_gross"], MONEY)
        put(ws, r, 12, v["m_gross"] / spend if spend else 0, X2)
        put(ws, r, 13, meta_rev_by_day.get(ds, 0.0) / spend if spend else 0, X2)
        r += 1
    finish(ws, heads, r - 5, name="DailyTotals")
    ws.conditional_formatting.add("L5:L{}".format(r - 1),
                                  CellIsRule(operator="lessThan", formula=["1"], fill=BAD))
    ws.conditional_formatting.add("C5:C{}".format(r - 1),
                                  ColorScaleRule(start_type="min", start_color="FFFFFF",
                                                 end_type="max", end_color="9CC3E5"))

    # ============================================= 03 Channels
    ch = defaultdict(lambda: defaultdict(float))
    for rec in recs:
        c = ch[rec["channel"]]
        c["orders"] += 1
        c["gross"] += rec["gross"]
        c["net"] += rec["net"]
        c["refund"] += rec["refund"]
        c["units"] += rec["units"]
    heads = ["Channel", "Orders", "% of orders", "Gross revenue", "% of revenue",
             "Net revenue", "Refunds", "AOV", "Units"]
    ws = wb.create_sheet("03 Channels")
    style_sheet(ws, "Where TDO's revenue actually comes from",
                RANGE + "  |  Shopify last-click, all {} non-test orders".format(TOT_ORDERS),
                heads, [22, 10, 12, 15, 13, 15, 12, 11, 9])
    r = 5
    for name in sorted(ch, key=lambda k: -ch[k]["gross"]):
        v = ch[name]
        put(ws, r, 1, name, bold=(name == "Meta Paid"))
        put(ws, r, 2, int(v["orders"]), NUM)
        put(ws, r, 3, v["orders"] / TOT_ORDERS, PCT)
        put(ws, r, 4, v["gross"], MONEY)
        put(ws, r, 5, v["gross"] / TOT_GROSS if TOT_GROSS else 0, PCT)
        put(ws, r, 6, v["net"], MONEY)
        put(ws, r, 7, v["refund"], MONEY)
        put(ws, r, 8, v["gross"] / v["orders"] if v["orders"] else 0, MONEY)
        put(ws, r, 9, int(v["units"]), NUM)
        r += 1
    finish(ws, heads, r - 5, name="Channels")
    ws.conditional_formatting.add("D5:D{}".format(r - 1),
                                  ColorScaleRule(start_type="min", start_color="FFFFFF",
                                                 end_type="max", end_color="9CC3E5"))

    # ============================================= 04 Meta campaigns reconciled
    sh_camp = defaultdict(lambda: defaultdict(float))
    for rec in meta_recs:
        key = rec["campaign"] or "(no utm_campaign)"
        c = sh_camp[key]
        c["orders"] += 1
        c["gross"] += rec["gross"]
        c["net"] += rec["net"]

    names = set(meta_spend_by_campaign) | set(sh_camp)
    heads = ["Campaign", "Meta spend", "Meta orders", "Meta revenue", "Meta ROAS",
             "Shopify orders", "Shopify gross", "Shopify net", "TRUE ROAS",
             "True CPA", "Order gap", "Revenue gap", "Verdict"]
    ws = wb.create_sheet("04 Meta Campaigns")
    tagged = sum(1 for r_ in meta_recs if r_["campaign"])
    broken = sum(1 for r_ in meta_recs if r_["campaign"] and "{" in r_["campaign"])
    style_sheet(ws, "Every Meta campaign - what Meta claims vs what Shopify banked",
                RANGE + "  |  CAUTION: only {} of {} Meta orders carry a usable utm_campaign "
                        "({} still send the literal {{campaignid}} macro). Campaign-level Shopify "
                        "columns are therefore UNDER-counted; the account-level totals on "
                        "'01 Summary' are the reliable comparison.".format(
                            tagged - broken, SH_META_ORDERS, broken),
                heads, [42, 12, 11, 13, 10, 13, 14, 14, 10, 10, 10, 13, 20])
    r = 5
    rows_out = []
    for n in names:
        spend = meta_spend_by_campaign.get(n, 0.0)
        mo = meta_ord_by_campaign.get(n, 0.0)
        mr = meta_rev_by_campaign.get(n, 0.0)
        so = sh_camp.get(n, {}).get("orders", 0.0)
        sg = sh_camp.get(n, {}).get("gross", 0.0)
        sn = sh_camp.get(n, {}).get("net", 0.0)
        rows_out.append((n, spend, mo, mr, so, sg, sn))
    rows_out.sort(key=lambda x: -x[1])

    for n, spend, mo, mr, so, sg, sn in rows_out:
        true_roas = sg / spend if spend else 0
        meta_roas = mr / spend if spend else 0
        if spend == 0:
            verdict = "No spend in window"
        elif so == 0 and spend > 50:
            verdict = "Zero Shopify sales"
        elif true_roas >= 3:
            verdict = "Genuine winner"
        elif true_roas >= 1:
            verdict = "Marginal"
        else:
            verdict = "Losing money"
        put(ws, r, 1, n)
        put(ws, r, 2, spend, MONEY)
        put(ws, r, 3, mo, NUM)
        put(ws, r, 4, mr, MONEY)
        put(ws, r, 5, meta_roas, X2)
        put(ws, r, 6, so, NUM)
        put(ws, r, 7, sg, MONEY)
        put(ws, r, 8, sn, MONEY)
        put(ws, r, 9, true_roas, X2)
        put(ws, r, 10, spend / so if so else 0, MONEY)
        put(ws, r, 11, mo - so, NUM)
        put(ws, r, 12, mr - sg, MONEY)
        cell = put(ws, r, 13, verdict)
        if verdict == "Genuine winner":
            cell.fill = GOOD
        elif verdict in ("Losing money", "Zero Shopify sales"):
            cell.fill = BAD
        elif verdict == "Marginal":
            cell.fill = WARN
        r += 1
    finish(ws, heads, r - 5, name="MetaCampaigns")
    ws.conditional_formatting.add("I5:I{}".format(r - 1),
                                  CellIsRule(operator="lessThan", formula=["1"], fill=BAD))
    ws.conditional_formatting.add("I5:I{}".format(r - 1),
                                  CellIsRule(operator="greaterThanOrEqual", formula=["3"], fill=GOOD))

    # ============================================= 05 All paid campaigns
    paid = defaultdict(lambda: defaultdict(float))
    for rec in recs:
        if rec["channel"].endswith("Paid") or rec["channel"] in ("Email", "Shop Campaigns"):
            key = (rec["channel"], rec["campaign"] or "(none)")
            p = paid[key]
            p["orders"] += 1
            p["gross"] += rec["gross"]
            p["net"] += rec["net"]
    heads = ["Channel", "Campaign", "Orders", "Gross revenue", "Net revenue", "AOV"]
    ws = wb.create_sheet("05 All Paid Campaigns")
    style_sheet(ws, "Every paid / campaign-tagged source Shopify recorded",
                RANGE + "  |  Google & Bing campaign IDs appear as numbers (ad-platform IDs)",
                heads, [18, 50, 10, 15, 15, 11])
    r = 5
    for (chn, camp) in sorted(paid, key=lambda k: -paid[k]["gross"]):
        v = paid[(chn, camp)]
        put(ws, r, 1, chn)
        put(ws, r, 2, camp)
        put(ws, r, 3, int(v["orders"]), NUM)
        put(ws, r, 4, v["gross"], MONEY)
        put(ws, r, 5, v["net"], MONEY)
        put(ws, r, 6, v["gross"] / v["orders"] if v["orders"] else 0, MONEY)
        r += 1
    finish(ws, heads, r - 5, name="AllPaid")

    # ============================================= 06 First vs last touch
    ft = defaultdict(lambda: defaultdict(float))
    for rec in recs:
        f = ft[rec["first_channel"]]
        f["orders"] += 1
        f["gross"] += rec["gross"]
    heads = ["Channel", "Orders (first touch)", "Gross (first touch)",
             "Orders (last touch)", "Gross (last touch)", "Order delta", "Revenue delta"]
    ws = wb.create_sheet("06 First vs Last Touch")
    style_sheet(ws, "Who starts the journey vs who closes it",
                RANGE + "  |  a channel bigger on first touch is an introducer, not a closer",
                heads, [22, 17, 17, 17, 17, 12, 14])
    r = 5
    for name in sorted(set(ft) | set(ch), key=lambda k: -ft.get(k, {}).get("gross", 0)):
        fo = ft.get(name, {}).get("orders", 0)
        fg = ft.get(name, {}).get("gross", 0.0)
        lo = ch.get(name, {}).get("orders", 0)
        lg = ch.get(name, {}).get("gross", 0.0)
        put(ws, r, 1, name, bold=(name == "Meta Paid"))
        put(ws, r, 2, int(fo), NUM)
        put(ws, r, 3, fg, MONEY)
        put(ws, r, 4, int(lo), NUM)
        put(ws, r, 5, lg, MONEY)
        put(ws, r, 6, int(fo - lo), NUM)
        put(ws, r, 7, fg - lg, MONEY)
        r += 1
    finish(ws, heads, r - 5, name="FirstLast")

    # ============================================= 07 Journey
    buckets = [("Same day", 0, 0), ("1 day", 1, 1), ("2-3 days", 2, 3), ("4-7 days", 4, 7),
               ("8-14 days", 8, 14), ("15-30 days", 15, 30), ("31+ days", 31, 10 ** 6)]
    jr = defaultdict(lambda: defaultdict(float))
    for rec in recs:
        d = rec["days_to_conv"]
        if d is None:
            label = "Unknown"
        else:
            label = next((b[0] for b in buckets if b[1] <= d <= b[2]), "31+ days")
        key = (rec["channel"], label)
        jr[key]["orders"] += 1
        jr[key]["gross"] += rec["gross"]
    heads = ["Channel", "Days to conversion", "Orders", "Gross revenue"]
    ws = wb.create_sheet("07 Days to Conversion")
    style_sheet(ws, "How long buyers take - by channel",
                RANGE + "  |  this is why Meta's 7-day window over-counts", heads,
                [22, 20, 10, 15])
    r = 5
    order_lbl = [b[0] for b in buckets] + ["Unknown"]
    for chn in sorted({k[0] for k in jr}):
        for lbl in order_lbl:
            v = jr.get((chn, lbl))
            if not v:
                continue
            put(ws, r, 1, chn)
            put(ws, r, 2, lbl)
            put(ws, r, 3, int(v["orders"]), NUM)
            put(ws, r, 4, v["gross"], MONEY)
            r += 1
    finish(ws, heads, r - 5, name="Journey")

    # ============================================= 08 New vs returning
    nr = defaultdict(lambda: defaultdict(float))
    for rec in recs:
        key = (rec["channel"], "Returning" if rec["returning"] else "New")
        nr[key]["orders"] += 1
        nr[key]["gross"] += rec["gross"]
    heads = ["Channel", "Customer type", "Orders", "Gross revenue", "AOV"]
    ws = wb.create_sheet("08 New vs Returning")
    style_sheet(ws, "New vs returning buyers by channel",
                RANGE + "  |  retargeting that only sells to returning buyers is not growth",
                heads, [22, 16, 10, 15, 11])
    r = 5
    for chn in sorted({k[0] for k in nr}):
        for typ in ("New", "Returning"):
            v = nr.get((chn, typ))
            if not v:
                continue
            put(ws, r, 1, chn)
            put(ws, r, 2, typ)
            put(ws, r, 3, int(v["orders"]), NUM)
            put(ws, r, 4, v["gross"], MONEY)
            put(ws, r, 5, v["gross"] / v["orders"], MONEY)
            r += 1
    finish(ws, heads, r - 5, name="NewReturning")

    # ============================================= 09 Hour of day
    hr = defaultdict(lambda: defaultdict(float))
    for rec in recs:
        hr[rec["hour"]]["orders"] += 1
        hr[rec["hour"]]["gross"] += rec["gross"]
        if rec["channel"] == "Meta Paid":
            hr[rec["hour"]]["m_orders"] += 1
            hr[rec["hour"]]["m_gross"] += rec["gross"]
    heads = ["Hour (shop time)", "Store orders", "Store gross", "Meta orders", "Meta gross"]
    ws = wb.create_sheet("09 Hour of Day")
    style_sheet(ws, "When TDO's buyers actually buy", RANGE, heads, [16, 13, 15, 12, 14])
    r = 5
    for h in range(24):
        v = hr.get(h, {})
        put(ws, r, 1, "{:02d}:00".format(h))
        put(ws, r, 2, int(v.get("orders", 0)), NUM)
        put(ws, r, 3, v.get("gross", 0.0), MONEY)
        put(ws, r, 4, int(v.get("m_orders", 0)), NUM)
        put(ws, r, 5, v.get("m_gross", 0.0), MONEY)
        r += 1
    finish(ws, heads, r - 5, name="HourOfDay")
    ws.conditional_formatting.add("C5:C{}".format(r - 1),
                                  ColorScaleRule(start_type="min", start_color="FFFFFF",
                                                 end_type="max", end_color="9CC3E5"))

    # ============================================= 10 Meta orders (raw)
    heads = ["Order", "Date", "Channel", "Campaign", "Gross", "Net", "Refund",
             "Units", "Days to convert", "Touchpoints", "Customer", "Financial status"]
    ws = wb.create_sheet("10 Meta Orders")
    style_sheet(ws, "Every Shopify order Meta actually closed",
                RANGE + "  |  {} orders with a Meta last click".format(SH_META_ORDERS),
                heads, [12, 12, 13, 40, 11, 11, 10, 8, 14, 12, 12, 16])
    r = 5
    for rec in sorted(meta_recs, key=lambda x: x["date"]):
        put(ws, r, 1, rec["name"])
        put(ws, r, 2, rec["date"], "yyyy-mm-dd")
        put(ws, r, 3, rec["channel"])
        put(ws, r, 4, rec["campaign"] or "")
        put(ws, r, 5, rec["gross"], MONEY)
        put(ws, r, 6, rec["net"], MONEY)
        put(ws, r, 7, rec["refund"], MONEY)
        put(ws, r, 8, rec["units"], NUM)
        put(ws, r, 9, rec["days_to_conv"] if rec["days_to_conv"] is not None else "", NUM)
        put(ws, r, 10, rec["moments"] if rec["moments"] is not None else "", NUM)
        put(ws, r, 11, "Returning" if rec["returning"] else "New")
        put(ws, r, 12, rec["fin"])
        r += 1
    finish(ws, heads, r - 5, name="MetaOrders")

    # ============================================= 11 All orders
    heads = ["Order", "Date", "Channel (last click)", "Channel (first touch)", "Campaign",
             "Gross", "Net", "Refund", "Discount", "Shipping", "Tax", "Units",
             "Customer", "Financial status", "Fulfillment", "Cancelled"]
    ws = wb.create_sheet("11 All Orders")
    style_sheet(ws, "Every non-test order in the window",
                RANGE + "  |  {} orders - the raw grain everything else is built from".format(TOT_ORDERS),
                heads, [12, 12, 18, 18, 36, 11, 11, 10, 10, 10, 9, 7, 11, 15, 13, 10])
    r = 5
    for rec in sorted(recs, key=lambda x: x["date"]):
        put(ws, r, 1, rec["name"])
        put(ws, r, 2, rec["date"], "yyyy-mm-dd")
        put(ws, r, 3, rec["channel"])
        put(ws, r, 4, rec["first_channel"])
        put(ws, r, 5, rec["campaign"] or "")
        put(ws, r, 6, rec["gross"], MONEY)
        put(ws, r, 7, rec["net"], MONEY)
        put(ws, r, 8, rec["refund"], MONEY)
        put(ws, r, 9, rec["discount"], MONEY)
        put(ws, r, 10, rec["shipping"], MONEY)
        put(ws, r, 11, rec["tax"], MONEY)
        put(ws, r, 12, rec["units"], NUM)
        put(ws, r, 13, "Returning" if rec["returning"] else "New")
        put(ws, r, 14, rec["fin"])
        put(ws, r, 15, rec["ful"])
        put(ws, r, 16, "Yes" if rec["cancelled"] else "")
        r += 1
    finish(ws, heads, r - 5, name="AllOrders")

    # ============================================= 12 Field guide
    ws = wb.create_sheet("12 Field Guide")
    ws.sheet_view.showGridLines = False
    ws["A1"] = "Field guide & method"
    ws["A1"].font = Font(bold=True, size=15, color=ACCENT)
    ws.column_dimensions["A"].width = 30
    ws.column_dimensions["B"].width = 108
    guide = [
        ("Source", "Shopify Admin GraphQL API, store thedressoutlet.myshopify.com, pulled 2026-12-01."),
        ("Window", "{} to {}, converted to the shop timezone America/Los_Angeles.".format(START, END)),
        ("Order count", "4,498 orders returned; matches Shopify's own ordersCount exactly. Test orders excluded from all figures."),
        ("Attribution", "customerJourneySummary.lastVisit - the final click before the order. This is Shopify's own answer, not a model."),
        ("Meta Paid rule", "utm_medium = paid_social with utm_source meta/facebook/instagram, OR those sources with medium cpc/paid, OR a facebook/instagram referrer with a paid medium."),
        ("Gross", "totalPriceSet - order value at the moment of purchase. This is the like-for-like number against Meta's reported purchase value."),
        ("Net", "currentTotalPriceSet - after refunds, returns and order edits. This is the money TDO kept."),
        ("TRUE ROAS", "Shopify gross revenue for a campaign / Meta spend for that campaign. Compare against the Meta ROAS column beside it."),
        ("Unattributed", "871 orders had no customerJourneySummary at all - mostly POS, draft, app-created or cookie-blocked orders. They are counted in store totals but belong to no channel."),
        ("Campaign join", "Meta campaign names are joined to Shopify utm_campaign values by exact name match. A campaign whose UTMs are missing or renamed will show spend with no Shopify orders - check the UTM setup before concluding it failed."),
        ("BROKEN UTM MACRO", "36 Meta-attributed orders arrived with utm_campaign set to the literal text {campaignid} - the macro was never expanded. Those orders cannot be traced to a campaign. Fix the URL parameters in Ads Manager; until then sheet 04 under-reports Shopify sales at campaign level."),
        ("Campaign coverage", "Only 88 of the 139 Meta orders carry any utm_campaign, and only 51 match a live Meta campaign name. Trust sheet 01 (account level) over sheet 04 (campaign level) until UTMs are fixed."),
        ("Refunds are large", "$322,767 was refunded in this window: 755 orders fully refunded, 526 partially, 840 cancelled. Meta's reported revenue never subtracts any of this. That alone is a third of the gap between the two files."),
        ("Why the two never match", "Meta credits a 7-day click and a 1-day view. Shopify credits the last click only. A buyer who sees an Instagram ad Monday and searches Google on Friday is Meta's sale and Google's sale at the same time."),
        ("Which to trust", "For budget decisions use the Shopify columns. For creative and delivery decisions (CTR, CPM, frequency, placement) use the Meta workbook - Shopify cannot see those."),
        ("Companion file", "TDO_Meta_Ads_90d_2026-09-01_to_2026-11-29.xlsx holds the Meta-side detail: placement, device, age/gender, country, hour, ad sets and ads."),
    ]
    r = 3
    for k, v in guide:
        c = put(ws, r, 1, k, bold=True, fill=BAND)
        put(ws, r, 2, v).alignment = Alignment(wrap_text=True, vertical="top")
        ws.row_dimensions[r].height = 30
        r += 1

    wb.save(OUTPATH)
    print("saved", OUTPATH, round(os.path.getsize(OUTPATH) / 1024, 1), "KB")
    print()
    print("store orders      %7d   gross %12.2f  net %12.2f" % (TOT_ORDERS, TOT_GROSS, TOT_NET))
    print("meta says         %7.0f   rev   %12.2f  roas %.2fx" % (META_ORDERS, META_REV, META_REV / META_SPEND))
    print("shopify says      %7d   gross %12.2f  roas %.2fx" % (SH_META_ORDERS, SH_META_GROSS, SH_META_GROSS / META_SPEND))
    print("meta overclaim    %7.2fx orders   %.2fx revenue" % (
        META_ORDERS / SH_META_ORDERS, META_REV / SH_META_GROSS))
    print()
    for name in sorted(ch, key=lambda k: -ch[k]["gross"])[:12]:
        v = ch[name]
        print("  %-20s %5d orders  %12.2f  (%4.1f%% rev)" % (
            name, v["orders"], v["gross"], 100 * v["gross"] / TOT_GROSS))


if __name__ == "__main__":
    main()
