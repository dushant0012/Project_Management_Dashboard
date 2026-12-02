# -*- coding: utf-8 -*-
"""Build the 90-day Meta ads workbook for the TDO Paid Ads bot."""
import json
import os
import sys
from collections import defaultdict

import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.table import Table, TableStyleInfo
from openpyxl.formatting.rule import CellIsRule, ColorScaleRule

import os  # noqa: E402
import sys  # noqa: E402
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paths  # noqa: E402


D = paths.cache_dir("adsdata")
OUTFILE = (sys.argv[1] if len(sys.argv) > 1
           else paths.workbook("TDO_Meta_Ads"))
START, END = paths.START, paths.END
paths.banner(os.path.basename(__file__))
ACCOUNT = "act_1028950031291946"

NAVY = "1F3864"
HEADBG = "1F4E78"
BAND = "F2F6FB"
GOOD, GOODF = "C6EFCE", "006100"
BAD, BADF = "FFC7CE", "9C0006"
WARN, WARNF = "FFEB9C", "9C6500"


def L(name):
    p = os.path.join(D, name + ".json")
    return json.load(open(p, encoding="utf-8")) if os.path.exists(p) else []


def act(lst, *types):
    """Value of the first matching action type."""
    if not lst:
        return 0.0
    for t in types:
        for a in lst:
            if a.get("action_type") == t:
                try:
                    return float(a.get("value") or 0)
                except (TypeError, ValueError):
                    return 0.0
    return 0.0


def num(v):
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return 0.0


def metrics(r):
    """Every derived metric for one insights row."""
    spend = num(r.get("spend"))
    imp = num(r.get("impressions"))
    clicks = num(r.get("clicks"))
    reach = num(r.get("reach"))
    lclicks = num(r.get("inline_link_clicks"))
    a = r.get("actions")
    av = r.get("action_values")
    pur = act(a, "purchase", "omni_purchase", "offsite_conversion.fb_pixel_purchase")
    rev = act(av, "purchase", "omni_purchase", "offsite_conversion.fb_pixel_purchase")
    atc = act(a, "add_to_cart", "omni_add_to_cart", "offsite_conversion.fb_pixel_add_to_cart")
    ic = act(a, "initiate_checkout", "omni_initiated_checkout", "offsite_conversion.fb_pixel_initiate_checkout")
    lpv = act(a, "landing_page_view")
    vc = act(a, "view_content", "omni_view_content", "offsite_conversion.fb_pixel_view_content")
    return {
        "spend": round(spend, 2), "impressions": int(imp), "reach": int(reach),
        "frequency": round(num(r.get("frequency")), 2), "clicks": int(clicks),
        "link_clicks": int(lclicks),
        "ctr": round(clicks / imp * 100, 2) if imp else 0.0,
        "link_ctr": round(lclicks / imp * 100, 2) if imp else 0.0,
        "cpc": round(spend / clicks, 2) if clicks else 0.0,
        "cpm": round(spend / imp * 1000, 2) if imp else 0.0,
        "view_content": int(vc), "add_to_cart": int(atc), "initiate_checkout": int(ic),
        "landing_page_views": int(lpv),
        "purchases": int(pur), "revenue": round(rev, 2),
        "roas": round(rev / spend, 2) if spend else 0.0,
        "cpa": round(spend / pur, 2) if pur else 0.0,
        "aov": round(rev / pur, 2) if pur else 0.0,
        "profit": round(rev - spend, 2),
        "cvr": round(pur / lclicks * 100, 2) if lclicks else 0.0,
        "atc_rate": round(atc / lclicks * 100, 2) if lclicks else 0.0,
        "checkout_cvr": round(pur / ic * 100, 2) if ic else 0.0,
    }


FMT_MONEY = '"$"#,##0.00'
FMT_INT = "#,##0"
FMT_PCT = '0.00"%"'
FMT_X = '0.00"x"'

COLS = {
    "spend": ("Spend", FMT_MONEY, 12), "revenue": ("Revenue", FMT_MONEY, 13),
    "roas": ("ROAS", FMT_X, 10), "profit": ("Profit", FMT_MONEY, 13),
    "purchases": ("Purchases", FMT_INT, 11), "cpa": ("CPA", FMT_MONEY, 11),
    "aov": ("AOV", FMT_MONEY, 11), "impressions": ("Impressions", FMT_INT, 13),
    "reach": ("Reach", FMT_INT, 12), "frequency": ("Freq", "0.00", 9),
    "clicks": ("Clicks", FMT_INT, 10), "link_clicks": ("Link Clicks", FMT_INT, 12),
    "ctr": ("CTR", FMT_PCT, 10), "link_ctr": ("Link CTR", FMT_PCT, 11),
    "cpc": ("CPC", FMT_MONEY, 10), "cpm": ("CPM", FMT_MONEY, 10),
    "view_content": ("View Content", FMT_INT, 13), "add_to_cart": ("Add To Cart", FMT_INT, 12),
    "initiate_checkout": ("Checkouts", FMT_INT, 11), "landing_page_views": ("Landing Views", FMT_INT, 14),
    "cvr": ("CVR", FMT_PCT, 10), "atc_rate": ("ATC Rate", FMT_PCT, 11),
    "checkout_cvr": ("Checkout CVR", FMT_PCT, 13),
}

PERF = ["spend", "revenue", "roas", "profit", "purchases", "cpa", "aov", "impressions", "reach",
        "frequency", "clicks", "link_clicks", "ctr", "link_ctr", "cpc", "cpm",
        "view_content", "add_to_cart", "initiate_checkout", "landing_page_views",
        "cvr", "atc_rate", "checkout_cvr"]

wb = openpyxl.Workbook()
wb.remove(wb.active)
_used_names = set()


def sheet(title, dim_heads, dim_widths, rows, metric_keys=None, note=None):
    """One formatted sheet: title band, header row, data, table, conditional formats."""
    metric_keys = metric_keys or PERF
    ws = wb.create_sheet(title[:31])
    heads = list(dim_heads) + [COLS[k][0] for k in metric_keys]
    ws.append(["TDO - Meta Ads - " + title])
    sub = "Account {}  |  {} to {} (90 days)  |  {:,} rows".format(ACCOUNT, START, END, len(rows))
    ws.append([sub + ("  |  " + note if note else "")])
    ws.append([])
    ws.append(heads)
    ws["A1"].font = Font(name="Calibri", size=14, bold=True, color=NAVY)
    ws["A2"].font = Font(name="Calibri", size=9, italic=True, color="5A6472")
    hrow = 4
    for c in range(1, len(heads) + 1):
        cell = ws.cell(row=hrow, column=c)
        cell.fill = PatternFill("solid", start_color=HEADBG, end_color=HEADBG)
        cell.font = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.border = Border(bottom=Side("thin", color=NAVY))
    ws.row_dimensions[hrow].height = 30
    nd = len(dim_heads)
    for i, (dims, mt) in enumerate(rows):
        ws.append(list(dims) + [mt.get(k, 0) for k in metric_keys])
        r = hrow + 1 + i
        for j, k in enumerate(metric_keys):
            cell = ws.cell(row=r, column=nd + 1 + j)
            cell.number_format = COLS[k][1]
            cell.alignment = Alignment(horizontal="right")
    last = hrow + len(rows)
    for j, w in enumerate(dim_widths):
        ws.column_dimensions[get_column_letter(j + 1)].width = w
    for j, k in enumerate(metric_keys):
        ws.column_dimensions[get_column_letter(nd + 1 + j)].width = COLS[k][2]
    if rows:
        base = "".join(ch for ch in title if ch.isalnum())[:24] or "T"
        name = "T_" + base
        n = 2
        while name in _used_names:
            name = "T_{}{}".format(base, n)
            n += 1
        _used_names.add(name)
        ref = "A{}:{}{}".format(hrow, get_column_letter(len(heads)), last)
        t = Table(displayName=name, ref=ref)
        t.tableStyleInfo = TableStyleInfo(name="TableStyleLight1", showRowStripes=True)
        ws.add_table(t)
        if "roas" in metric_keys:
            col = get_column_letter(nd + 1 + metric_keys.index("roas"))
            rng = "{}{}:{}{}".format(col, hrow + 1, col, last)
            ws.conditional_formatting.add(rng, CellIsRule(operator="greaterThanOrEqual", formula=["2"],
                fill=PatternFill("solid", start_color=GOOD), font=Font(color=GOODF, bold=True)))
            ws.conditional_formatting.add(rng, CellIsRule(operator="between", formula=["0.0001", "1.9999"],
                fill=PatternFill("solid", start_color=WARN), font=Font(color=WARNF)))
        if "profit" in metric_keys:
            col = get_column_letter(nd + 1 + metric_keys.index("profit"))
            ws.conditional_formatting.add("{}{}:{}{}".format(col, hrow + 1, col, last),
                CellIsRule(operator="lessThan", formula=["0"],
                           fill=PatternFill("solid", start_color=BAD), font=Font(color=BADF, bold=True)))
        if "spend" in metric_keys:
            col = get_column_letter(nd + 1 + metric_keys.index("spend"))
            ws.conditional_formatting.add("{}{}:{}{}".format(col, hrow + 1, col, last),
                ColorScaleRule(start_type="min", start_color="FFFFFF", end_type="max", end_color="BDD7EE"))
    ws.freeze_panes = ws.cell(row=hrow + 1, column=nd + 1)
    ws.sheet_view.showGridLines = False
    return ws


# ----------------------------------------------------------------- status maps
status_campaign = L("status_campaign") or {}
status_adset = L("status_adset") or {}
status_ad = L("status_ad") or {}
if isinstance(status_campaign, list):
    status_campaign = {}

camp_by_name = {k.lower(): v for k, v in status_campaign.items()} if isinstance(status_campaign, dict) else {}


def c_status(name):
    return camp_by_name.get((name or "").lower(), {}).get("effective_status", "UNKNOWN")


def c_budget(name, key):
    return camp_by_name.get((name or "").lower(), {}).get(key, 0.0)


# ----------------------------------------------------------------- 02 Account daily
daily = sorted(L("account_daily"), key=lambda r: r.get("date_start", ""))
rows = [((r.get("date_start", ""),), metrics(r)) for r in daily]
sheet("02 Account Daily", ["Date"], [13], rows, note="one row per day")

# ----------------------------------------------------------------- 03 Campaigns
camp = L("campaign_total")
crows = []
for r in camp:
    nm = r.get("campaign_name", "")
    m = metrics(r)
    crows.append(((r.get("campaign_id", ""), nm, r.get("objective", ""), c_status(nm),
                   c_budget(nm, "daily_budget"), c_budget(nm, "lifetime_budget")), m))
crows.sort(key=lambda x: -x[1]["spend"])
ws = sheet("03 Campaigns", ["Campaign ID", "Campaign Name", "Objective", "Status", "Daily Budget", "Lifetime Budget"],
           [20, 44, 22, 18, 14, 15], crows, note="sorted by spend")
for r in range(5, 5 + len(crows)):
    ws.cell(row=r, column=5).number_format = FMT_MONEY
    ws.cell(row=r, column=6).number_format = FMT_MONEY

# ----------------------------------------------------------------- 04 Campaign daily
cd = sorted(L("campaign_daily"), key=lambda r: (r.get("campaign_name", ""), r.get("date_start", "")))
rows = [((r.get("date_start", ""), r.get("campaign_id", ""), r.get("campaign_name", "")), metrics(r)) for r in cd]
sheet("04 Campaign Daily", ["Date", "Campaign ID", "Campaign Name"], [13, 20, 44], rows,
      note="one row per campaign per day - the trend source")

# ----------------------------------------------------------------- 05 Ad sets
aset = L("adset_total")
rows = []
for r in aset:
    sid = str(r.get("adset_id") or "")
    st = status_adset.get(sid, {}) if isinstance(status_adset, dict) else {}
    rows.append(((r.get("campaign_name", ""), sid, r.get("adset_name", ""),
                  st.get("effective_status", "UNKNOWN")), metrics(r)))
rows.sort(key=lambda x: -x[1]["spend"])
sheet("05 Ad Sets", ["Campaign Name", "Ad Set ID", "Ad Set Name", "Status"], [38, 20, 40, 18], rows,
      note="sorted by spend")

# ----------------------------------------------------------------- 06 Ads
ad = L("ad_total")
rows = []
for r in ad:
    aid = str(r.get("ad_id") or "")
    st = status_ad.get(aid, {}) if isinstance(status_ad, dict) else {}
    rows.append(((r.get("campaign_name", ""), r.get("adset_name", ""), aid, r.get("ad_name", ""),
                  st.get("effective_status", "UNKNOWN")), metrics(r)))
rows.sort(key=lambda x: -x[1]["spend"])
sheet("06 Ads", ["Campaign Name", "Ad Set Name", "Ad ID", "Ad Name", "Status"], [34, 34, 20, 40, 18], rows,
      note="creative level - sorted by spend")

# ----------------------------------------------------------------- 07-11 breakdowns
def bd(name, title, keys, heads, widths, note=None):
    rows = []
    for r in L(name):
        dims = tuple(str(r.get(k) or "(not set)") for k in keys)
        rows.append((dims, metrics(r)))
    rows.sort(key=lambda x: -x[1]["spend"])
    if rows:
        sheet(title, heads, widths, rows, note=note)


bd("bd_placement", "07 Placement", ["publisher_platform", "platform_position"],
   ["Platform", "Position"], [18, 26], "where the money went")
bd("bd_device", "08 Device", ["impression_device"], ["Device"], [26])
bd("bd_agegender", "09 Age and Gender", ["age", "gender"], ["Age", "Gender"], [14, 14])
bd("bd_country", "10 Country", ["country"], ["Country"], [14])
bd("bd_hour", "11 Hour of Day", ["hourly_stats_aggregated_by_advertiser_time_zone"],
   ["Hour (account TZ)"], [22], "best hours to run")
bd("bd_campaign_placement", "12 Campaign x Placement",
   ["campaign_name", "publisher_platform", "platform_position"],
   ["Campaign Name", "Platform", "Position"], [40, 16, 24])

# ----------------------------------------------------------------- 01 Summary (built last, moved first)
tot = L("account_total")
T = metrics(tot[0]) if tot else metrics({})
ws = wb.create_sheet("01 Summary")
ws.sheet_view.showGridLines = False
ws.column_dimensions["A"].width = 34
ws.column_dimensions["B"].width = 22
ws.column_dimensions["C"].width = 60
ws["A1"] = "TDO - Meta Ads - 90 Day Complete Export"
ws["A1"].font = Font(name="Calibri", size=18, bold=True, color=NAVY)
ws["A2"] = "Account {}  |  {} to {}  |  built for the TDO Paid Ads bot".format(ACCOUNT, START, END)
ws["A2"].font = Font(name="Calibri", size=10, italic=True, color="5A6472")

r = 4
ws.cell(row=r, column=1, value="ACCOUNT TOTALS (90 days)").font = Font(bold=True, size=12, color=NAVY)
r += 1
headline = [
    ("Total spend", T["spend"], FMT_MONEY), ("Total revenue", T["revenue"], FMT_MONEY),
    ("ROAS", T["roas"], FMT_X), ("Profit (revenue - spend)", T["profit"], FMT_MONEY),
    ("Purchases", T["purchases"], FMT_INT), ("CPA", T["cpa"], FMT_MONEY),
    ("AOV", T["aov"], FMT_MONEY), ("Impressions", T["impressions"], FMT_INT),
    ("Reach", T["reach"], FMT_INT), ("Frequency", T["frequency"], "0.00"),
    ("Clicks (all)", T["clicks"], FMT_INT), ("Link clicks", T["link_clicks"], FMT_INT),
    ("CTR", T["ctr"], FMT_PCT), ("Link CTR", T["link_ctr"], FMT_PCT),
    ("CPC", T["cpc"], FMT_MONEY), ("CPM", T["cpm"], FMT_MONEY),
    ("View content", T["view_content"], FMT_INT), ("Add to cart", T["add_to_cart"], FMT_INT),
    ("Initiate checkout", T["initiate_checkout"], FMT_INT),
    ("Landing page views", T["landing_page_views"], FMT_INT),
    ("CVR (purchase / link click)", T["cvr"], FMT_PCT),
    ("ATC rate", T["atc_rate"], FMT_PCT), ("Checkout CVR", T["checkout_cvr"], FMT_PCT),
]
for i, (lab, val, fmt) in enumerate(headline):
    ws.cell(row=r + i, column=1, value=lab).font = Font(bold=(i < 4))
    c = ws.cell(row=r + i, column=2, value=val)
    c.number_format = fmt
    c.font = Font(bold=(i < 4), size=12 if i < 4 else 11)
    c.alignment = Alignment(horizontal="right")
    if i % 2:
        for col in (1, 2):
            ws.cell(row=r + i, column=col).fill = PatternFill("solid", start_color=BAND, end_color=BAND)
r += len(headline) + 2

ws.cell(row=r, column=1, value="WHAT IS IN THIS FILE").font = Font(bold=True, size=12, color=NAVY)
r += 1
guide = [
    ("02 Account Daily", "One row per day. Use for trend, week-over-week and spend pacing."),
    ("03 Campaigns", "90-day totals per campaign + live status, daily and lifetime budget."),
    ("04 Campaign Daily", "Campaign x day. The source for any trend or change-point question."),
    ("05 Ad Sets", "90-day totals per ad set + live status."),
    ("06 Ads", "90-day totals per ad (creative level) + live status."),
    ("07 Placement", "Spend and return by platform and position (Feed, Reels, Stories...)."),
    ("08 Device", "Spend and return by impression device."),
    ("09 Age and Gender", "Audience demographics."),
    ("10 Country", "Geography."),
    ("11 Hour of Day", "Hour in the account time zone - dayparting."),
    ("12 Campaign x Placement", "Which placement works for which campaign."),
    ("13 Field Guide", "What every column means and how it was calculated."),
]
for i, (name, desc) in enumerate(guide):
    ws.cell(row=r + i, column=1, value=name).font = Font(bold=True)
    ws.cell(row=r + i, column=3, value=desc)
    if i % 2:
        for col in (1, 2, 3):
            ws.cell(row=r + i, column=col).fill = PatternFill("solid", start_color=BAND, end_color=BAND)
r += len(guide) + 2

ws.cell(row=r, column=1, value="READ THIS BEFORE DRAWING CONCLUSIONS").font = Font(bold=True, size=12, color="9C0006")
r += 1
caveats = [
    "Attribution is Meta's own (default 7-day click / 1-day view). It is NOT Shopify last-click.",
    "The Paid Ads bot's rule is to score on Shopify last-click sales. Meta ROAS here will read higher.",
    "Revenue and purchases are Meta-reported conversions and can double-count across campaigns.",
    "Profit here is revenue minus ad spend only. No COGS, shipping, returns or fees.",
    "Rows with zero spend in the window are still listed where Meta returned them.",
    "Breakdown sheets do not sum exactly to account totals (Meta de-duplicates reach differently).",
]
for i, c in enumerate(caveats):
    ws.cell(row=r + i, column=1, value="- " + c)
    ws.cell(row=r + i, column=1).font = Font(size=10)
wb.move_sheet("01 Summary", offset=-len(wb.sheetnames) + 1)

# ----------------------------------------------------------------- 13 Field guide
fg = wb.create_sheet("13 Field Guide")
fg.sheet_view.showGridLines = False
fg.column_dimensions["A"].width = 22
fg.column_dimensions["B"].width = 78
fg["A1"] = "Field Guide"
fg["A1"].font = Font(size=14, bold=True, color=NAVY)
fg.append([])
defs = [
    ("Spend", "Amount spent, account currency (USD)."),
    ("Revenue", "Meta-attributed purchase conversion value."),
    ("ROAS", "Revenue / Spend. Meta attribution, not Shopify."),
    ("Profit", "Revenue - Spend. Ad spend only, no COGS or fees."),
    ("Purchases", "Meta-attributed purchase conversions."),
    ("CPA", "Spend / Purchases. Blank-equivalent (0) when no purchases."),
    ("AOV", "Revenue / Purchases."),
    ("Impressions", "Times the ad was shown."),
    ("Reach", "Unique people reached."),
    ("Freq", "Impressions / Reach. Above ~3 on cold audiences means fatigue."),
    ("Clicks", "All clicks, including likes and expands."),
    ("Link Clicks", "Clicks on the link only. Use this, not Clicks, for CVR."),
    ("CTR", "Clicks / Impressions as a percentage."),
    ("Link CTR", "Link clicks / Impressions. The honest creative signal."),
    ("CPC", "Spend / Clicks."),
    ("CPM", "Spend / Impressions x 1000."),
    ("View Content", "Pixel ViewContent events."),
    ("Add To Cart", "Pixel AddToCart events."),
    ("Checkouts", "Pixel InitiateCheckout events."),
    ("Landing Views", "Landing page views - the page actually loaded."),
    ("CVR", "Purchases / Link clicks as a percentage."),
    ("ATC Rate", "Add to cart / Link clicks as a percentage."),
    ("Checkout CVR", "Purchases / Checkouts. Low here means checkout friction, not ad friction."),
    ("Status", "Live effective_status read from Meta at export time, not during the window."),
]
hr = fg.max_row + 1
fg.append(["Column", "Meaning"])
for c in (1, 2):
    cell = fg.cell(row=hr, column=c)
    cell.fill = PatternFill("solid", start_color=HEADBG, end_color=HEADBG)
    cell.font = Font(bold=True, color="FFFFFF")
for i, (k, v) in enumerate(defs):
    fg.append([k, v])
    if i % 2:
        for c in (1, 2):
            fg.cell(row=fg.max_row, column=c).fill = PatternFill("solid", start_color=BAND, end_color=BAND)
    fg.cell(row=fg.max_row, column=1).font = Font(bold=True)

wb.save(OUTFILE)
print("saved:", OUTFILE)
print("sheets:", wb.sheetnames)
