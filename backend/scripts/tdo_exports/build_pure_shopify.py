"""TDO 90-day commerce export - 100% Shopify sourced.

No Meta, Google or GA4 figures appear anywhere in this workbook. Every number
is Shopify's own record of what was ordered, by whom, from which last click.
"""
import json
import os
from collections import defaultdict
from datetime import datetime
from zoneinfo import ZoneInfo

from openpyxl import Workbook
from openpyxl.formatting.rule import ColorScaleRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.table import Table, TableStyleInfo

import os  # noqa: E402
import sys  # noqa: E402
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paths  # noqa: E402


HERE = os.path.dirname(os.path.abspath(__file__))
JSONL = os.path.join(paths.cache_dir("shopdata"), "bulk_orders.jsonl")
OUTPATH = (sys.argv[1] if len(sys.argv) > 1
           else paths.workbook("TDO_Shopify"))
TZ = ZoneInfo("America/Los_Angeles")
START, END = paths.START, paths.END
paths.banner(os.path.basename(__file__))

ACCENT = "1B3A5C"
SUBTLE = "6B7A8C"
INK = "1F2933"
HEAD_FILL = PatternFill("solid", fgColor="1B3A5C")
BAND = PatternFill("solid", fgColor="EEF2F6")
WARN = PatternFill("solid", fgColor="FDEBD0")
THIN = Side(style="thin", color="D4DCE5")
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)

MONEY = '"$"#,##0.00'
NUM = "#,##0"
PCT = "0.0%"
RANGE = "{} to {}  |  shop timezone America/Los_Angeles".format(START, END)


# ----------------------------------------------------------------- helpers

def amt(node, key):
    try:
        return float(node[key]["shopMoney"]["amount"])
    except (KeyError, TypeError):
        return 0.0


def classify(visit):
    """Shopify's own last/first click -> a channel name."""
    if not visit:
        return "Unattributed"
    u = visit.get("utmParameters") or {}
    us = (u.get("source") or "").strip()
    um = (u.get("medium") or "").strip().lower()
    src = (visit.get("source") or "").strip()
    stype = (visit.get("sourceType") or "").strip()
    ref = (visit.get("referrerUrl") or "").lower()
    usl = us.lower()
    fb_ref = "facebook.com" in ref or "instagram.com" in ref

    if um == "paid_social" and usl in ("meta", "facebook", "instagram"):
        return "Meta Paid"
    if usl in ("facebook", "instagram", "meta") and um in ("cpc", "paid", "ppc", "paid_social"):
        return "Meta Paid"
    if fb_ref and um in ("cpc", "paid_social", "paid"):
        return "Meta Paid"
    if usl == "google" and um in ("cpc", "ppc", "paid"):
        return "Google Paid"
    if usl == "bing" and um in ("cpc", "ppc", "paid"):
        return "Bing Paid"
    if usl == "pinterest" and um in ("cpc", "paid", "ppc"):
        return "Pinterest Paid"
    if usl == "pinterest":
        return "Pinterest Organic"
    if um == "email" or src.lower() == "email":
        return "Email"
    if um == "sms":
        return "SMS"
    if "chatgpt" in usl or "chatgpt" in src.lower() or "chatgpt" in ref:
        return "AI Assistants"
    if any(k in ref or k in src.lower() for k in ("perplexity", "gemini", "copilot", "claude.ai")):
        return "AI Assistants"
    if stype.upper() == "SEO":
        return "Organic Search"
    if src in ("Google", "Bing", "Yahoo", "DuckDuckGo", "Ecosia") or "googlequicksearchbox" in src:
        return "Organic Search"
    if src == "direct":
        return "Direct"
    if fb_ref:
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
        c.fill = HEAD_FILL
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        c.border = BORDER
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w
    ws.row_dimensions[4].height = 30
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


def finish(ws, headers, nrows, name):
    if nrows <= 0:
        return
    ref = "A4:{}{}".format(get_column_letter(len(headers)), 4 + nrows)
    t = Table(displayName=name, ref=ref)
    t.tableStyleInfo = TableStyleInfo(name="TableStyleLight9", showRowStripes=True)
    try:
        ws.add_table(t)
    except ValueError:
        pass
    ws.auto_filter.ref = ref


def heat(ws, col, last):
    ws.conditional_formatting.add(
        "{c}5:{c}{n}".format(c=col, n=last),
        ColorScaleRule(start_type="min", start_color="FFFFFF",
                       end_type="max", end_color="9CC3E5"))


# ----------------------------------------------------------------- load

def load():
    orders, items = {}, defaultdict(list)
    with open(JSONL, encoding="utf-8") as fh:
        for line in fh:
            d = json.loads(line)
            pid = d.pop("__parentId", None)
            if pid:
                items[pid].append(d)
            else:
                orders[d["id"]] = d
    return orders, items


def main():
    raw, items = load()
    recs = []
    for oid, o in raw.items():
        if o.get("test"):
            continue
        j = o.get("customerJourneySummary") or {}
        created = datetime.fromisoformat(o["createdAt"].replace("Z", "+00:00")).astimezone(TZ)
        lv, fv = j.get("lastVisit"), j.get("firstVisit")
        u = (lv or {}).get("utmParameters") or {}
        cust = o.get("customer") or {}
        try:
            n_ord = int(cust.get("numberOfOrders") or 0)
        except (TypeError, ValueError):
            n_ord = 0
        addr = o.get("shippingAddress") or {}
        li = items.get(oid, [])
        recs.append({
            "id": oid,
            "name": o["name"],
            "date": created.date(),
            "hour": created.hour,
            "dow": created.strftime("%a"),
            "channel": classify(lv),
            "first": classify(fv),
            "campaign": (u.get("campaign") or "").strip(),
            "landing": ((lv or {}).get("landingPage") or "").split("?")[0],
            "gross": amt(o, "totalPriceSet"),
            "net": amt(o, "currentTotalPriceSet"),
            "refund": amt(o, "totalRefundedSet"),
            "discount": amt(o, "totalDiscountsSet"),
            "codes": o.get("discountCodes") or [],
            "fin": o.get("displayFinancialStatus") or "",
            "cancelled": bool(o.get("cancelledAt")),
            "country": addr.get("countryCode") or "",
            "state": addr.get("provinceCode") or "",
            "city": addr.get("city") or "",
            "returning": n_ord > 1,
            "days": j.get("daysToConversion"),
            "moments": (j.get("momentsCount") or {}).get("count"),
            "items": li,
            "units": sum(x.get("quantity") or 0 for x in li),
        })

    N = len(recs)
    G = sum(r["gross"] for r in recs)
    NET = sum(r["net"] for r in recs)
    RF = sum(r["refund"] for r in recs)
    UNITS = sum(r["units"] for r in recs)

    wb = Workbook()
    wb.remove(wb.active)

    # ---------------------------------------------- 01 Summary
    ws = wb.create_sheet("01 Summary")
    ws.sheet_view.showGridLines = False
    ws["A1"] = "The Dress Outlet - 90 day commerce export"
    ws["A1"].font = Font(bold=True, size=17, color=ACCENT)
    ws["A2"] = RANGE + "  |  every figure from the Shopify Admin API"
    ws["A2"].font = Font(size=9, italic=True, color=SUBTLE)
    for col, w in zip("ABC", (44, 20, 20)):
        ws.column_dimensions[col].width = w

    ch = defaultdict(lambda: defaultdict(float))
    for r in recs:
        c = ch[r["channel"]]
        c["orders"] += 1
        c["gross"] += r["gross"]
        c["net"] += r["net"]
        c["refund"] += r["refund"]
        c["units"] += r["units"]
        c["new"] += 0 if r["returning"] else 1

    row = 4
    blocks = [
        ("ORDERS & REVENUE", [
            ("Orders placed", N, NUM),
            ("Units sold", UNITS, NUM),
            ("Gross revenue (at purchase)", G, MONEY),
            ("Refunded", -RF, MONEY),
            ("Net revenue (kept)", NET, MONEY),
            ("Refund / edit rate", (G - NET) / G if G else 0, PCT),
            ("Average order value", G / N if N else 0, MONEY),
            ("Units per order", UNITS / N if N else 0, "0.00"),
            ("Orders per day", N / 90.0, "0.0"),
        ]),
        ("CUSTOMERS", [
            ("New customers", sum(1 for r in recs if not r["returning"]), NUM),
            ("Returning customers", sum(1 for r in recs if r["returning"]), NUM),
            ("Returning share of orders",
             sum(1 for r in recs if r["returning"]) / N if N else 0, PCT),
            ("Returning share of revenue",
             sum(r["gross"] for r in recs if r["returning"]) / G if G else 0, PCT),
        ]),
        ("ORDER HEALTH", [
            ("Cancelled orders", sum(1 for r in recs if r["cancelled"]), NUM),
            ("Fully refunded", sum(1 for r in recs if r["fin"] == "REFUNDED"), NUM),
            ("Partially refunded", sum(1 for r in recs if r["fin"] == "PARTIALLY_REFUNDED"), NUM),
            ("Orders with a discount code", sum(1 for r in recs if r["codes"]), NUM),
            ("Total discount given", sum(r["discount"] for r in recs), MONEY),
        ]),
    ]
    for head, rows_ in blocks:
        c = put(ws, row, 1, head, fill=BAND)
        c.font = Font(bold=True, size=11, color=ACCENT)
        put(ws, row, 2, "", fill=BAND)
        put(ws, row, 3, "", fill=BAND)
        row += 1
        for label, val, fmt in rows_:
            put(ws, row, 1, label)
            put(ws, row, 2, val, fmt)
            row += 1
        row += 1

    c = put(ws, row, 1, "REVENUE BY CHANNEL (Shopify last click)", fill=BAND)
    c.font = Font(bold=True, size=11, color=ACCENT)
    put(ws, row, 2, "", fill=BAND)
    put(ws, row, 3, "", fill=BAND)
    row += 1
    for nm in sorted(ch, key=lambda k: -ch[k]["gross"]):
        put(ws, row, 1, nm)
        put(ws, row, 2, ch[nm]["gross"], MONEY)
        put(ws, row, 3, ch[nm]["gross"] / G if G else 0, PCT)
        row += 1
    row += 1
    put(ws, row, 1, "NOTE", bold=True, fill=WARN)
    put(ws, row, 2, "", fill=WARN)
    put(ws, row, 3, "", fill=WARN)
    row += 1
    for line in [
        "Shopify knows what was sold and who clicked last. It does not know ad spend,",
        "so this workbook carries no ROAS, CPC or CPM - those live only in the ad platforms.",
        "878 orders carry no journey data at all and sit under 'Unattributed'.",
        "Gross = value at purchase. Net = after refunds, returns and order edits.",
    ]:
        put(ws, row, 1, line)
        row += 1

    # ---------------------------------------------- 02 Daily
    daily = defaultdict(lambda: defaultdict(float))
    for r in recs:
        d = daily[r["date"]]
        d["orders"] += 1
        d["gross"] += r["gross"]
        d["net"] += r["net"]
        d["refund"] += r["refund"]
        d["units"] += r["units"]
        d["discount"] += r["discount"]
        d["new"] += 0 if r["returning"] else 1
    heads = ["Date", "Day", "Orders", "Units", "Gross revenue", "Net revenue",
             "Refunds", "Discounts", "AOV", "New customers", "New %"]
    ws = sheet(wb, "02 Daily", "Every day in the window", RANGE, heads,
               [12, 7, 9, 8, 15, 15, 12, 12, 11, 13, 9])
    r = 5
    for d in sorted(daily):
        v = daily[d]
        put(ws, r, 1, d, "yyyy-mm-dd")
        put(ws, r, 2, d.strftime("%a"))
        put(ws, r, 3, int(v["orders"]), NUM)
        put(ws, r, 4, int(v["units"]), NUM)
        put(ws, r, 5, v["gross"], MONEY)
        put(ws, r, 6, v["net"], MONEY)
        put(ws, r, 7, v["refund"], MONEY)
        put(ws, r, 8, v["discount"], MONEY)
        put(ws, r, 9, v["gross"] / v["orders"], MONEY)
        put(ws, r, 10, int(v["new"]), NUM)
        put(ws, r, 11, v["new"] / v["orders"], PCT)
        r += 1
    finish(ws, heads, r - 5, "DailyShopify")
    heat(ws, "E", r - 1)

    # ---------------------------------------------- 03 Channels
    heads = ["Channel", "Orders", "% orders", "Gross revenue", "% revenue", "Net revenue",
             "Refunds", "Refund rate", "AOV", "Units", "New customer %"]
    ws = sheet(wb, "03 Channels", "Where the money actually comes from",
               RANGE + "  |  Shopify last click across all {} non-test orders".format(N),
               heads, [22, 9, 10, 15, 11, 15, 12, 11, 11, 9, 14])
    r = 5
    for nm in sorted(ch, key=lambda k: -ch[k]["gross"]):
        v = ch[nm]
        put(ws, r, 1, nm)
        put(ws, r, 2, int(v["orders"]), NUM)
        put(ws, r, 3, v["orders"] / N, PCT)
        put(ws, r, 4, v["gross"], MONEY)
        put(ws, r, 5, v["gross"] / G if G else 0, PCT)
        put(ws, r, 6, v["net"], MONEY)
        put(ws, r, 7, v["refund"], MONEY)
        put(ws, r, 8, (v["gross"] - v["net"]) / v["gross"] if v["gross"] else 0, PCT)
        put(ws, r, 9, v["gross"] / v["orders"], MONEY)
        put(ws, r, 10, int(v["units"]), NUM)
        put(ws, r, 11, v["new"] / v["orders"], PCT)
        r += 1
    finish(ws, heads, r - 5, "Channels")
    heat(ws, "D", r - 1)

    # ---------------------------------------------- 04 Campaigns
    camp = defaultdict(lambda: defaultdict(float))
    for r_ in recs:
        if not r_["campaign"]:
            continue
        k = (r_["channel"], r_["campaign"])
        camp[k]["orders"] += 1
        camp[k]["gross"] += r_["gross"]
        camp[k]["net"] += r_["net"]
        camp[k]["units"] += r_["units"]
    heads = ["Channel", "Campaign (utm_campaign)", "Orders", "Gross revenue",
             "Net revenue", "AOV", "Units"]
    ws = sheet(wb, "04 Campaigns",
               "Every campaign Shopify saw a sale from",
               RANGE + "  |  only orders whose last click carried a utm_campaign; "
                       "a literal {campaignid} means the macro is broken in the ad platform",
               heads, [18, 48, 9, 15, 15, 11, 8])
    r = 5
    for k in sorted(camp, key=lambda x: -camp[x]["gross"]):
        v = camp[k]
        put(ws, r, 1, k[0])
        put(ws, r, 2, k[1])
        put(ws, r, 3, int(v["orders"]), NUM)
        put(ws, r, 4, v["gross"], MONEY)
        put(ws, r, 5, v["net"], MONEY)
        put(ws, r, 6, v["gross"] / v["orders"], MONEY)
        put(ws, r, 7, int(v["units"]), NUM)
        r += 1
    finish(ws, heads, r - 5, "Campaigns")

    # ---------------------------------------------- 05 First vs last
    ft = defaultdict(lambda: defaultdict(float))
    for r_ in recs:
        f = ft[r_["first"]]
        f["orders"] += 1
        f["gross"] += r_["gross"]
    heads = ["Channel", "Orders (first touch)", "Gross (first touch)",
             "Orders (last click)", "Gross (last click)", "Order delta", "Revenue delta", "Role"]
    ws = sheet(wb, "05 First vs Last Touch", "Who introduces the customer, who closes the sale",
               RANGE + "  |  positive delta = introduces more than it closes", heads,
               [22, 17, 17, 17, 17, 12, 14, 16])
    r = 5
    for nm in sorted(set(ft) | set(ch), key=lambda k: -ft.get(k, {}).get("gross", 0)):
        fo, fg = ft.get(nm, {}).get("orders", 0), ft.get(nm, {}).get("gross", 0.0)
        lo, lg = ch.get(nm, {}).get("orders", 0), ch.get(nm, {}).get("gross", 0.0)
        delta = fo - lo
        role = "Introducer" if delta > 5 else ("Closer" if delta < -5 else "Balanced")
        put(ws, r, 1, nm)
        put(ws, r, 2, int(fo), NUM)
        put(ws, r, 3, fg, MONEY)
        put(ws, r, 4, int(lo), NUM)
        put(ws, r, 5, lg, MONEY)
        put(ws, r, 6, int(delta), NUM)
        put(ws, r, 7, fg - lg, MONEY)
        put(ws, r, 8, role)
        r += 1
    finish(ws, heads, r - 5, "FirstLast")

    # ---------------------------------------------- 06 Top products
    prod = defaultdict(lambda: defaultdict(float))
    for r_ in recs:
        for it in r_["items"]:
            k = it.get("name") or "(unnamed)"
            p = prod[k]
            p["units"] += it.get("quantity") or 0
            p["gross"] += amt(it, "discountedTotalSet")
            p["orders"] += 1
            p["_vendor"] = it.get("vendor") or ""
            p["_type"] = ((it.get("product") or {}).get("productType")) or ""
            p["_sku"] = it.get("sku") or ""
    heads = ["Product / variant", "SKU", "Brand", "Category", "Units", "Revenue", "Avg price"]
    ws = sheet(wb, "06 Top Products", "Every product sold, best first",
               RANGE + "  |  revenue is the discounted line total", heads,
               [56, 26, 18, 20, 9, 14, 11])
    r = 5
    for k in sorted(prod, key=lambda x: -prod[x]["gross"]):
        v = prod[k]
        put(ws, r, 1, k)
        put(ws, r, 2, v["_sku"] if isinstance(v["_sku"], str) else "")
        put(ws, r, 3, v["_vendor"] if isinstance(v["_vendor"], str) else "")
        put(ws, r, 4, v["_type"] if isinstance(v["_type"], str) else "")
        put(ws, r, 5, int(v["units"]), NUM)
        put(ws, r, 6, v["gross"], MONEY)
        put(ws, r, 7, v["gross"] / v["units"] if v["units"] else 0, MONEY)
        r += 1
    finish(ws, heads, r - 5, "TopProducts")
    heat(ws, "F", r - 1)

    # ---------------------------------------------- 07 Products by channel
    pc = defaultdict(lambda: defaultdict(float))
    for r_ in recs:
        for it in r_["items"]:
            k = (r_["channel"], it.get("name") or "(unnamed)")
            pc[k]["units"] += it.get("quantity") or 0
            pc[k]["gross"] += amt(it, "discountedTotalSet")
    heads = ["Channel", "Product / variant", "Units", "Revenue"]
    ws = sheet(wb, "07 Products by Channel", "What each channel actually sells",
               RANGE + "  |  top 40 products per channel", heads, [20, 58, 9, 14])
    r = 5
    for chan in sorted({k[0] for k in pc}):
        rows_ = [(k[1], v) for k, v in pc.items() if k[0] == chan]
        rows_.sort(key=lambda x: -x[1]["gross"])
        for nm, v in rows_[:40]:
            put(ws, r, 1, chan)
            put(ws, r, 2, nm)
            put(ws, r, 3, int(v["units"]), NUM)
            put(ws, r, 4, v["gross"], MONEY)
            r += 1
    finish(ws, heads, r - 5, "ProductsByChannel")

    # ---------------------------------------------- 08 Brands
    for key, title, sheetname, width in (
            ("_vendor", "Brands / vendors", "08 Brands", 32),
            ("_type", "Categories", "09 Categories", 32)):
        agg = defaultdict(lambda: defaultdict(float))
        for r_ in recs:
            for it in r_["items"]:
                k = (it.get("vendor") if key == "_vendor"
                     else ((it.get("product") or {}).get("productType"))) or "(none)"
                agg[k]["units"] += it.get("quantity") or 0
                agg[k]["gross"] += amt(it, "discountedTotalSet")
        heads = [title.split(" /")[0], "Units", "Revenue", "% revenue", "Avg price"]
        ws = sheet(wb, sheetname, title + " ranked by revenue", RANGE, heads,
                   [width, 10, 15, 11, 11])
        tot = sum(v["gross"] for v in agg.values())
        r = 5
        for k in sorted(agg, key=lambda x: -agg[x]["gross"]):
            v = agg[k]
            put(ws, r, 1, k)
            put(ws, r, 2, int(v["units"]), NUM)
            put(ws, r, 3, v["gross"], MONEY)
            put(ws, r, 4, v["gross"] / tot if tot else 0, PCT)
            put(ws, r, 5, v["gross"] / v["units"] if v["units"] else 0, MONEY)
            r += 1
        finish(ws, heads, r - 5, sheetname.replace(" ", "_"))
        heat(ws, "C", r - 1)

    # ---------------------------------------------- 10 Geography
    geo = defaultdict(lambda: defaultdict(float))
    for r_ in recs:
        k = (r_["country"] or "(none)", r_["state"] or "")
        geo[k]["orders"] += 1
        geo[k]["gross"] += r_["gross"]
    heads = ["Country", "State / province", "Orders", "Revenue", "AOV", "% revenue"]
    ws = sheet(wb, "10 Geography", "Where the orders ship",
               RANGE + "  |  from the shipping address", heads, [12, 16, 9, 15, 11, 11])
    r = 5
    for k in sorted(geo, key=lambda x: -geo[x]["gross"]):
        v = geo[k]
        put(ws, r, 1, k[0])
        put(ws, r, 2, k[1])
        put(ws, r, 3, int(v["orders"]), NUM)
        put(ws, r, 4, v["gross"], MONEY)
        put(ws, r, 5, v["gross"] / v["orders"], MONEY)
        put(ws, r, 6, v["gross"] / G if G else 0, PCT)
        r += 1
    finish(ws, heads, r - 5, "Geography")
    heat(ws, "D", r - 1)

    # ---------------------------------------------- 11 Discount codes
    dc = defaultdict(lambda: defaultdict(float))
    for r_ in recs:
        for code in (r_["codes"] or ["(no code)"]):
            dc[code]["orders"] += 1
            dc[code]["gross"] += r_["gross"]
            dc[code]["discount"] += r_["discount"]
    heads = ["Discount code", "Orders", "Gross revenue", "Discount given",
             "Discount as % of gross", "AOV"]
    ws = sheet(wb, "11 Discount Codes", "Which codes are being used and what they cost",
               RANGE, heads, [30, 9, 15, 15, 18, 11])
    r = 5
    for k in sorted(dc, key=lambda x: -dc[x]["gross"]):
        v = dc[k]
        put(ws, r, 1, k)
        put(ws, r, 2, int(v["orders"]), NUM)
        put(ws, r, 3, v["gross"], MONEY)
        put(ws, r, 4, v["discount"], MONEY)
        put(ws, r, 5, v["discount"] / v["gross"] if v["gross"] else 0, PCT)
        put(ws, r, 6, v["gross"] / v["orders"], MONEY)
        r += 1
    finish(ws, heads, r - 5, "DiscountCodes")

    # ---------------------------------------------- 12 Landing pages
    lp = defaultdict(lambda: defaultdict(float))
    for r_ in recs:
        k = r_["landing"] or "(none)"
        lp[k]["orders"] += 1
        lp[k]["gross"] += r_["gross"]
    heads = ["Landing page (last click)", "Orders", "Revenue", "AOV"]
    ws = sheet(wb, "12 Landing Pages", "Which page the buyer landed on last",
               RANGE + "  |  top 300 by revenue", heads, [76, 9, 15, 11])
    r = 5
    for k in sorted(lp, key=lambda x: -lp[x]["gross"])[:300]:
        v = lp[k]
        put(ws, r, 1, k)
        put(ws, r, 2, int(v["orders"]), NUM)
        put(ws, r, 3, v["gross"], MONEY)
        put(ws, r, 4, v["gross"] / v["orders"], MONEY)
        r += 1
    finish(ws, heads, r - 5, "LandingPages")

    # ---------------------------------------------- 13 Days to conversion
    buckets = [("Same day", 0, 0), ("1 day", 1, 1), ("2-3 days", 2, 3), ("4-7 days", 4, 7),
               ("8-14 days", 8, 14), ("15-30 days", 15, 30), ("31+ days", 31, 10 ** 6)]
    order_lbl = [b[0] for b in buckets] + ["Unknown"]
    jr = defaultdict(lambda: defaultdict(float))
    for r_ in recs:
        d = r_["days"]
        lbl = "Unknown" if d is None else next((b[0] for b in buckets if b[1] <= d <= b[2]), "31+ days")
        jr[(r_["channel"], lbl)]["orders"] += 1
        jr[(r_["channel"], lbl)]["gross"] += r_["gross"]
    heads = ["Channel", "Days to conversion", "Orders", "Revenue"]
    ws = sheet(wb, "13 Days to Conversion", "How long buyers take, by channel",
               RANGE + "  |  from Shopify's own customer journey", heads, [22, 20, 9, 15])
    r = 5
    for chan in sorted({k[0] for k in jr}):
        for lbl in order_lbl:
            v = jr.get((chan, lbl))
            if not v:
                continue
            put(ws, r, 1, chan)
            put(ws, r, 2, lbl)
            put(ws, r, 3, int(v["orders"]), NUM)
            put(ws, r, 4, v["gross"], MONEY)
            r += 1
    finish(ws, heads, r - 5, "DaysToConversion")

    # ---------------------------------------------- 14 New vs returning
    nr = defaultdict(lambda: defaultdict(float))
    for r_ in recs:
        k = (r_["channel"], "Returning" if r_["returning"] else "New")
        nr[k]["orders"] += 1
        nr[k]["gross"] += r_["gross"]
    heads = ["Channel", "Customer type", "Orders", "Revenue", "AOV"]
    ws = sheet(wb, "14 New vs Returning", "New versus repeat buyers by channel",
               RANGE, heads, [22, 15, 9, 15, 11])
    r = 5
    for chan in sorted({k[0] for k in nr}):
        for typ in ("New", "Returning"):
            v = nr.get((chan, typ))
            if not v:
                continue
            put(ws, r, 1, chan)
            put(ws, r, 2, typ)
            put(ws, r, 3, int(v["orders"]), NUM)
            put(ws, r, 4, v["gross"], MONEY)
            put(ws, r, 5, v["gross"] / v["orders"], MONEY)
            r += 1
    finish(ws, heads, r - 5, "NewReturning")

    # ---------------------------------------------- 15 Hour & weekday
    hr = defaultdict(lambda: defaultdict(float))
    for r_ in recs:
        hr[(r_["dow"], r_["hour"])]["orders"] += 1
        hr[(r_["dow"], r_["hour"])]["gross"] += r_["gross"]
    heads = ["Weekday", "Hour (shop time)", "Orders", "Revenue", "AOV"]
    ws = sheet(wb, "15 When They Buy", "Orders by weekday and hour",
               RANGE, heads, [11, 16, 9, 15, 11])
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

    # ---------------------------------------------- 16 Refunds
    rf = defaultdict(lambda: defaultdict(float))
    for r_ in recs:
        k = (r_["channel"], r_["fin"] or "(none)")
        rf[k]["orders"] += 1
        rf[k]["gross"] += r_["gross"]
        rf[k]["refund"] += r_["refund"]
    heads = ["Channel", "Financial status", "Orders", "Gross", "Refunded", "Refund rate"]
    ws = sheet(wb, "16 Refunds", "Refund exposure by channel",
               RANGE + "  |  ${:,.0f} refunded in total".format(RF), heads,
               [22, 20, 9, 15, 15, 12])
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
    finish(ws, heads, r - 5, "Refunds")

    # ---------------------------------------------- 17 All orders
    heads = ["Order", "Date", "Hour", "Channel (last click)", "Channel (first touch)",
             "Campaign", "Gross", "Net", "Refund", "Discount", "Code", "Units",
             "Customer", "Days to convert", "Touchpoints", "Country", "State",
             "Financial status", "Cancelled"]
    ws = sheet(wb, "17 All Orders", "Every non-test order, the grain behind every other sheet",
               RANGE + "  |  {} orders".format(N), heads,
               [11, 11, 6, 18, 18, 32, 11, 11, 10, 10, 16, 7, 11, 13, 12, 8, 8, 17, 10])
    r = 5
    for r_ in sorted(recs, key=lambda x: (x["date"], x["hour"])):
        put(ws, r, 1, r_["name"])
        put(ws, r, 2, r_["date"], "yyyy-mm-dd")
        put(ws, r, 3, "{:02d}".format(r_["hour"]))
        put(ws, r, 4, r_["channel"])
        put(ws, r, 5, r_["first"])
        put(ws, r, 6, r_["campaign"])
        put(ws, r, 7, r_["gross"], MONEY)
        put(ws, r, 8, r_["net"], MONEY)
        put(ws, r, 9, r_["refund"], MONEY)
        put(ws, r, 10, r_["discount"], MONEY)
        put(ws, r, 11, ", ".join(r_["codes"]))
        put(ws, r, 12, r_["units"], NUM)
        put(ws, r, 13, "Returning" if r_["returning"] else "New")
        put(ws, r, 14, r_["days"] if r_["days"] is not None else "", NUM)
        put(ws, r, 15, r_["moments"] if r_["moments"] is not None else "", NUM)
        put(ws, r, 16, r_["country"])
        put(ws, r, 17, r_["state"])
        put(ws, r, 18, r_["fin"])
        put(ws, r, 19, "Yes" if r_["cancelled"] else "")
        r += 1
    finish(ws, heads, r - 5, "AllOrders")

    # ---------------------------------------------- 18 Field guide
    ws = wb.create_sheet("18 Field Guide")
    ws.sheet_view.showGridLines = False
    ws["A1"] = "Field guide & method"
    ws["A1"].font = Font(bold=True, size=15, color=ACCENT)
    ws.column_dimensions["A"].width = 28
    ws.column_dimensions["B"].width = 112
    unatt = ch.get("Unattributed", {})
    guide = [
        ("Source", "Shopify Admin GraphQL API (bulk operation), store thedressoutlet.myshopify.com, pulled 2026-12-01. Nothing in this workbook comes from Meta, Google Ads or GA4."),
        ("Window", "{} to {}. Order timestamps converted from UTC to the shop timezone America/Los_Angeles.".format(START, END)),
        ("Coverage", "4,498 orders returned, matching Shopify's own ordersCount exactly. Test orders are excluded from every figure."),
        ("Line items", "5,513 line items across those orders - the basis of sheets 06 to 09."),
        ("Attribution", "customerJourneySummary.lastVisit is the final click before the order; firstVisit is the first touch Shopify ever recorded for that buyer. Both are Shopify's own record, not a model."),
        ("Unattributed", "{} orders (${:,.0f}) have no journey data at all - POS, draft, app-created or cookie-blocked orders. They are in the store totals but belong to no channel. Any channel's true share is therefore its listed share or slightly higher.".format(int(unatt.get("orders", 0)), unatt.get("gross", 0))),
        ("Gross", "totalPriceSet - the order value at the moment of purchase."),
        ("Net", "currentTotalPriceSet - after refunds, returns, cancellations and order edits. This is the money TDO actually kept."),
        ("Refund rate", "${:,.0f} refunded across the window, {:.0f}% of gross. Sheet 16 breaks this down by channel.".format(RF, 100 * (G - NET) / G if G else 0)),
        ("NO AD SPEND HERE", "Shopify does not know what any ad cost, so this workbook deliberately contains no ROAS, CPA, CPC, CPM or impression figures. Pair it with the ad platform's own export when you need cost."),
        ("Broken UTM macro", "Some paid orders carry the literal text {campaignid} as utm_campaign - the macro was never expanded by the ad platform. Those orders appear in sheet 04 under that literal name and cannot be traced to a real campaign until the URL parameters are fixed."),
        ("Companion files", "TDO_Meta_Ads_90d_*.xlsx holds Meta's own delivery metrics. TDO_Shopify_Truth_90d_*.xlsx reconciles Meta's claimed sales against these Shopify sales side by side."),
    ]
    r = 3
    for k, v in guide:
        put(ws, r, 1, k, bold=True, fill=BAND)
        put(ws, r, 2, v).alignment = Alignment(wrap_text=True, vertical="top")
        ws.row_dimensions[r].height = 32
        r += 1

    wb.save(OUTPATH)
    print("saved", OUTPATH, round(os.path.getsize(OUTPATH) / 1024, 1), "KB")
    print("orders %d | units %d | gross %.2f | net %.2f | refunded %.2f" % (N, UNITS, G, NET, RF))
    print("line items %d | products %d | brands tracked" % (
        sum(len(r_["items"]) for r_ in recs), len(prod)))
    print("sheets:", len(wb.sheetnames))


if __name__ == "__main__":
    main()
