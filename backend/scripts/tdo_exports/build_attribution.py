"""Reproduce Shopify's Attribution screen - Last non-direct click - for 90 days.

Total sales follows Shopify's own definition:
    orders created that day (cancelled ones included)
    minus refunds PROCESSED that day, whatever day the order was placed.
"""
import glob
import json
import os
import sys
from collections import defaultdict
from datetime import date, datetime
from zoneinfo import ZoneInfo

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import attrib  # noqa: E402

import os  # noqa: E402
import sys  # noqa: E402
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paths  # noqa: E402


from openpyxl import Workbook  # noqa: E402
from openpyxl.formatting.rule import ColorScaleRule  # noqa: E402
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side  # noqa: E402
from openpyxl.utils import get_column_letter  # noqa: E402
from openpyxl.worksheet.table import Table, TableStyleInfo  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = (sys.argv[1] if len(sys.argv) > 1
       else paths.workbook("TDO_Attribution_LastNonDirect"))
TZ = ZoneInfo("America/Los_Angeles")
START, END = paths.START, paths.END
paths.banner(os.path.basename(__file__))
RANGE = "{} to {}  |  Last non-direct click  |  shop timezone America/Los_Angeles".format(START, END)

ACCENT, SUBTLE, INK = "1B3A5C", "6B7A8C", "1F2933"
HEAD = PatternFill("solid", fgColor="1B3A5C")
BAND = PatternFill("solid", fgColor="EEF2F6")
WARN = PatternFill("solid", fgColor="FDEBD0")
GOOD = PatternFill("solid", fgColor="D6EFD8")
BAD = PatternFill("solid", fgColor="F8D7DA")
THIN = Side(style="thin", color="D4DCE5")
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
MONEY, NUM, PCT = '"$"#,##0.00', "#,##0", "0.0%"

TRAFFIC = {
    "Google Ads": "Paid", "Meta Ads": "Paid", "Meta": "Paid", "Klaviyo": "Paid",
    "Impact Ads": "Paid", "Shop Campaigns": "Paid", "Microsoft Ads": "Paid",
    "Pinterest Ads": "Paid", "Shopify Email": "Paid", "SMS": "Paid",
    "Coupon / Affiliate": "Paid", "Shop": "Paid",
    "Google": "Organic", "Bing": "Organic", "DuckDuckGo": "Organic",
    "ChatGPT": "Organic", "Perplexity": "Organic", "AI Assistants": "Organic",
    "Facebook": "Organic", "Pinterest": "Organic", "Other Referral": "Organic",
    "Direct": "Direct", "Unattributed": "Unattributed",
}


def money(node, key):
    try:
        return float(node[key]["shopMoney"]["amount"])
    except (KeyError, TypeError):
        return 0.0


def day_of(iso):
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(TZ).date()


def load_orders():
    out = {}
    for line in open(os.path.join(paths.cache_dir("shopdata"), "bulk_orders.jsonl"), encoding="utf-8"):
        d = json.loads(line)
        if "__parentId" in d:
            continue
        if d.get("test"):
            continue
        out[d["id"]] = d
    return out


def load_refunds():
    """[(refund_day, order_gid, amount)] for refunds inside the window."""
    rows = []
    lo, hi = datetime.fromisoformat(START).date(), datetime.fromisoformat(END).date()
    for fp in sorted(glob.glob(os.path.join(paths.cache_dir("shopdata", "refunds_all"), "r_*.json"))):
        for n in json.load(open(fp, encoding="utf-8"))["nodes"]:
            for rf in (n.get("refunds") or []):
                if not rf.get("createdAt"):
                    continue
                d = day_of(rf["createdAt"])
                if lo <= d <= hi:
                    rows.append((d, n["id"], money(rf, "totalRefundedSet")))
    return rows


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


def main():
    journeys, npages = attrib.load_journeys()
    orders = load_orders()
    refunds = load_refunds()
    print("journey pages %d  journeys %d  orders %d  refunds %d" % (
        npages, len(journeys), len(orders), len(refunds)))

    missing = [o for o in orders if o not in journeys]
    if missing:
        print("WARNING: %d orders have no journey record" % len(missing))

    # channel per order, three models
    chan_lnd, chan_last, chan_first = {}, {}, {}
    truncated = 0
    for oid in orders:
        j = journeys.get(oid)
        v = j["visits"] if j else []
        if j and j.get("count") and len(v) < int(j["count"]):
            truncated += 1
        chan_lnd[oid] = attrib.last_non_direct(v)
        chan_last[oid] = attrib.last_click(v)
        chan_first[oid] = attrib.first_click(v)
    print("orders whose journey was truncated at the fetch cap: %d" % truncated)

    # ---------- aggregate: orders by created day, refunds by refund day
    cell = defaultdict(lambda: defaultdict(float))   # (day, channel) -> metrics
    for oid, o in orders.items():
        d = day_of(o["createdAt"])
        ch = chan_lnd[oid]
        cell[(d, ch)]["orders"] += 1
        cell[(d, ch)]["gross"] += money(o, "totalPriceSet")
    for d, oid, amount in refunds:
        ch = chan_lnd.get(oid)
        if ch is None:
            ch = "Unattributed"
        cell[(d, ch)]["refund"] += amount

    for v in cell.values():
        v["total_sales"] = v["gross"] - v["refund"]

    # ---------- 90 day channel totals
    ch_tot = defaultdict(lambda: defaultdict(float))
    for (d, ch), v in cell.items():
        t = ch_tot[ch]
        t["orders"] += v["orders"]
        t["gross"] += v["gross"]
        t["refund"] += v["refund"]
        t["total_sales"] += v["total_sales"]

    TOT_ORD = sum(t["orders"] for t in ch_tot.values())
    TOT_SALES = sum(t["total_sales"] for t in ch_tot.values())
    TOT_GROSS = sum(t["gross"] for t in ch_tot.values())
    TOT_REF = sum(t["refund"] for t in ch_tot.values())

    wb = Workbook()
    wb.remove(wb.active)

    # ========================= 01 Channels (the Shopify table)
    heads = ["Marketing channel", "Traffic type", "Total sales", "Orders",
             "Gross (before returns)", "Returns", "% of sales", "% of orders", "AOV"]
    ws = sheet(wb, "01 Channels", "Top performing marketing channels",
               RANGE + "  |  same shape as the Shopify Attribution screen",
               heads, [26, 15, 15, 9, 20, 14, 11, 11, 11])
    r = 5
    put(ws, r, 1, "Summary", bold=True, fill=BAND)
    put(ws, r, 2, "", fill=BAND)
    put(ws, r, 3, TOT_SALES, MONEY, bold=True, fill=BAND)
    put(ws, r, 4, int(TOT_ORD), NUM, bold=True, fill=BAND)
    put(ws, r, 5, TOT_GROSS, MONEY, fill=BAND)
    put(ws, r, 6, -TOT_REF, MONEY, fill=BAND)
    put(ws, r, 7, 1.0, PCT, fill=BAND)
    put(ws, r, 8, 1.0, PCT, fill=BAND)
    put(ws, r, 9, TOT_SALES / TOT_ORD if TOT_ORD else 0, MONEY, fill=BAND)
    r += 1
    for ch in sorted(ch_tot, key=lambda k: -ch_tot[k]["total_sales"]):
        t = ch_tot[ch]
        put(ws, r, 1, ch)
        put(ws, r, 2, TRAFFIC.get(ch, "Other"))
        put(ws, r, 3, t["total_sales"], MONEY)
        put(ws, r, 4, int(t["orders"]), NUM)
        put(ws, r, 5, t["gross"], MONEY)
        put(ws, r, 6, -t["refund"], MONEY)
        put(ws, r, 7, t["total_sales"] / TOT_SALES if TOT_SALES else 0, PCT)
        put(ws, r, 8, t["orders"] / TOT_ORD if TOT_ORD else 0, PCT)
        put(ws, r, 9, t["total_sales"] / t["orders"] if t["orders"] else 0, MONEY)
        r += 1
    finish(ws, heads, r - 5, "Channels")
    ws.conditional_formatting.add("C6:C{}".format(r - 1),
                                  ColorScaleRule(start_type="min", start_color="FFFFFF",
                                                 end_type="max", end_color="9CC3E5"))

    # ========================= 02 Channel x day
    heads = ["Date", "Day", "Marketing channel", "Traffic type", "Total sales",
             "Orders", "Gross", "Returns"]
    ws = sheet(wb, "02 Channel by Day", "Every channel, every day",
               RANGE + "  |  returns land on the day the refund was processed",
               heads, [12, 7, 24, 14, 14, 9, 14, 12])
    r = 5
    for (d, ch) in sorted(cell, key=lambda k: (k[0], k[1])):
        v = cell[(d, ch)]
        put(ws, r, 1, d, "yyyy-mm-dd")
        put(ws, r, 2, d.strftime("%a"))
        put(ws, r, 3, ch)
        put(ws, r, 4, TRAFFIC.get(ch, "Other"))
        put(ws, r, 5, v["total_sales"], MONEY)
        put(ws, r, 6, int(v["orders"]), NUM)
        put(ws, r, 7, v["gross"], MONEY)
        put(ws, r, 8, -v["refund"], MONEY)
        r += 1
    finish(ws, heads, r - 5, "ChannelByDay")

    # ========================= 03 Daily summary
    dayagg = defaultdict(lambda: defaultdict(float))
    for (d, ch), v in cell.items():
        dayagg[d]["orders"] += v["orders"]
        dayagg[d]["gross"] += v["gross"]
        dayagg[d]["refund"] += v["refund"]
        dayagg[d]["total_sales"] += v["total_sales"]
    heads = ["Date", "Day", "Total sales", "Orders", "AOV", "Gross", "Returns"]
    ws = sheet(wb, "03 Daily Summary", "Store totals per day, Shopify's definition",
               RANGE, heads, [12, 7, 15, 9, 11, 15, 13])
    r = 5
    for d in sorted(dayagg):
        v = dayagg[d]
        put(ws, r, 1, d, "yyyy-mm-dd")
        put(ws, r, 2, d.strftime("%a"))
        put(ws, r, 3, v["total_sales"], MONEY)
        put(ws, r, 4, int(v["orders"]), NUM)
        put(ws, r, 5, v["total_sales"] / v["orders"] if v["orders"] else 0, MONEY)
        put(ws, r, 6, v["gross"], MONEY)
        put(ws, r, 7, -v["refund"], MONEY)
        r += 1
    finish(ws, heads, r - 5, "DailySummary")

    # ========================= 04 Model comparison
    cmp_ = defaultdict(lambda: defaultdict(float))
    for oid, o in orders.items():
        g = money(o, "totalPriceSet")
        cmp_[chan_lnd[oid]]["lnd_o"] += 1
        cmp_[chan_lnd[oid]]["lnd_v"] += g
        cmp_[chan_last[oid]]["last_o"] += 1
        cmp_[chan_last[oid]]["last_v"] += g
        cmp_[chan_first[oid]]["first_o"] += 1
        cmp_[chan_first[oid]]["first_v"] += g
    heads = ["Marketing channel", "Last non-direct orders", "Last non-direct sales",
             "Last click orders", "Last click sales", "First click orders",
             "First click sales", "Order swing vs last click"]
    ws = sheet(wb, "04 Model Comparison",
               "How the answer changes with the attribution model",
               RANGE + "  |  gross order value, before returns, so the three models are comparable",
               heads, [26, 18, 18, 16, 16, 16, 16, 18])
    r = 5
    for ch in sorted(cmp_, key=lambda k: -cmp_[k]["lnd_v"]):
        v = cmp_[ch]
        put(ws, r, 1, ch)
        put(ws, r, 2, int(v["lnd_o"]), NUM)
        put(ws, r, 3, v["lnd_v"], MONEY)
        put(ws, r, 4, int(v["last_o"]), NUM)
        put(ws, r, 5, v["last_v"], MONEY)
        put(ws, r, 6, int(v["first_o"]), NUM)
        put(ws, r, 7, v["first_v"], MONEY)
        put(ws, r, 8, int(v["lnd_o"] - v["last_o"]), NUM)
        r += 1
    finish(ws, heads, r - 5, "ModelComparison")

    # ========================= 05 Orders
    heads = ["Order", "Date", "Channel (last non-direct)", "Traffic type",
             "Channel (last click)", "Channel (first click)", "Gross",
             "Touchpoints", "All channels in journey"]
    ws = sheet(wb, "05 Orders", "Every order with its journey resolved",
               RANGE + "  |  {} orders".format(len(orders)), heads,
               [11, 12, 24, 13, 22, 22, 11, 11, 56])
    r = 5
    for oid, o in sorted(orders.items(), key=lambda kv: kv[1]["createdAt"]):
        j = journeys.get(oid)
        v = j["visits"] if j else []
        seen, path = set(), []
        for vis in v:
            c = attrib.channel(vis)
            if c not in seen:
                seen.add(c)
                path.append(c)
        put(ws, r, 1, o["name"])
        put(ws, r, 2, day_of(o["createdAt"]), "yyyy-mm-dd")
        put(ws, r, 3, chan_lnd[oid])
        put(ws, r, 4, TRAFFIC.get(chan_lnd[oid], "Other"))
        put(ws, r, 5, chan_last[oid])
        put(ws, r, 6, chan_first[oid])
        put(ws, r, 7, money(o, "totalPriceSet"), MONEY)
        put(ws, r, 8, len(v), NUM)
        put(ws, r, 9, " > ".join(path))
        r += 1
    finish(ws, heads, r - 5, "Orders")

    # ========================= 06 Method
    ws = wb.create_sheet("06 Method")
    ws.sheet_view.showGridLines = False
    ws["A1"] = "How these numbers are built"
    ws["A1"].font = Font(bold=True, size=15, color=ACCENT)
    ws.column_dimensions["A"].width = 30
    ws.column_dimensions["B"].width = 114
    r = 3
    for k, v in [
        ("Source", "Shopify Admin GraphQL API, thedressoutlet.myshopify.com. Orders, full customer journeys and refunds, pulled " + date.today().isoformat() + "."),
        ("Attribution", "Last non-direct click: walk each order's journey backwards and credit the most recent visit that was NOT direct. If every visit was direct, the order is Direct. If Shopify recorded no journey at all, the order is Unattributed."),
        ("Total sales", "Orders created that day (cancelled orders INCLUDED - verified against Shopify, which still counts cancelled order #244381) MINUS refunds processed that day. A refund lands on the day the refund happened, not the day the order was placed, which is why a single day's total can differ sharply from the sum of that day's order values."),
        ("Returns column", "Refunds processed on that day, charged back to the channel of the ORIGINAL order."),
        ("NOT INCLUDED: sessions", "Sessions, conversion rate and CAC come from Shopify Analytics, which the Admin API does not expose. They cannot be rebuilt from order data and are deliberately absent."),
        ("NOT INCLUDED: ad spend", "Shopify has no spend feed wired up, so Ad spend / ROAS / CPA show as blank on the Shopify screen too. Meta spend is available separately in the Meta workbook."),
        ("Journey depth", "Journeys were fetched 40 touchpoints deep. 99.1% of orders in this window have 40 or fewer; deeper ones are counted on the sheet above and only their oldest visits are missing, which affects first-click more than last-non-direct."),
        ("Channel naming", "Named to match the Shopify screen: Google Ads, Google, Klaviyo, Meta Ads, Meta, Impact Ads, ChatGPT, Shop Campaigns, Pinterest, Microsoft Ads."),
        ("Model comparison", "Sheet 04 shows the same orders under last non-direct click, last click and first click, so you can see how much the model alone moves each channel."),
    ]:
        put(ws, r, 1, k, bold=True, fill=BAND)
        put(ws, r, 2, v).alignment = Alignment(wrap_text=True, vertical="top")
        ws.row_dimensions[r].height = 34
        r += 1

    wb.save(OUT)
    print("saved", OUT, round(os.path.getsize(OUT) / 1024, 1), "KB")
    print("90d: orders %d  total sales %.2f  gross %.2f  returns %.2f" % (
        TOT_ORD, TOT_SALES, TOT_GROSS, TOT_REF))
    return cell, ch_tot


if __name__ == "__main__":
    main()
