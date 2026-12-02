# -*- coding: utf-8 -*-
"""Build the 90-day SEO (Google Search Console) workbook for the TDO bots."""
import glob
import json
import os
import sys

import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.table import Table, TableStyleInfo
from openpyxl.formatting.rule import CellIsRule, ColorScaleRule

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import seo_small as S

import os  # noqa: E402
import sys  # noqa: E402
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paths  # noqa: E402


DATA_END = S.DAILY_WEB[-1][0]          # last finalised day Google returned
DAYS = len(S.DAILY_WEB)

# The Search Console connector dump. Session-specific on a laptop, so
# it has to be pointed at explicitly on the server.
TOOLDIR = os.environ.get("TDO_SEO_TOOLDIR") or paths.data_dir("seodata")
OUT = (sys.argv[1] if len(sys.argv) > 1
       else paths.out_file("TDO_SEO_SearchConsole_%dd_%s_to_%s.xlsx"
                           % (DAYS, S.START, DATA_END)))

NAVY, HEADBG, BAND = "1F3864", "1F4E78", "F2F6FB"
GOOD, GOODF = "C6EFCE", "006100"
BAD, BADF = "FFC7CE", "9C0006"

FMT_INT = "#,##0"
FMT_PCT = "0.00%"
FMT_POS = "0.0"
FMT_SIGNED = '+#,##0;-#,##0;0'

wb = openpyxl.Workbook()
wb.remove(wb.active)
_names = set()


def grid(title, heads, widths, rows, fmts, note=None, pct_cols=(), bar_col=None,
         signed_col=None, pos_col=None):
    ws = wb.create_sheet(title[:31])
    ws.append(["TDO - Google Search Console - " + title])
    sub = "{}  |  {} to {} ({} days finalised)  |  {:,} rows".format(
        S.SITE, S.START, DATA_END, DAYS, len(rows))
    ws.append([sub + ("  |  " + note if note else "")])
    ws.append([])
    ws.append(list(heads))
    ws["A1"].font = Font(name="Calibri", size=14, bold=True, color=NAVY)
    ws["A2"].font = Font(name="Calibri", size=9, italic=True, color="5A6472")
    hr = 4
    for c in range(1, len(heads) + 1):
        cell = ws.cell(row=hr, column=c)
        cell.fill = PatternFill("solid", start_color=HEADBG, end_color=HEADBG)
        cell.font = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.border = Border(bottom=Side("thin", color=NAVY))
    ws.row_dimensions[hr].height = 30
    for i, row in enumerate(rows):
        ws.append(list(row))
        r = hr + 1 + i
        for j, f in enumerate(fmts):
            if f:
                cell = ws.cell(row=r, column=j + 1)
                cell.number_format = f
                cell.alignment = Alignment(horizontal="right")
    last = hr + len(rows)
    for j, w in enumerate(widths):
        ws.column_dimensions[get_column_letter(j + 1)].width = w
    if rows:
        base = "".join(ch for ch in title if ch.isalnum())[:24] or "T"
        name, n = "T_" + base, 2
        while name in _names:
            name = "T_{}{}".format(base, n); n += 1
        _names.add(name)
        t = Table(displayName=name, ref="A{}:{}{}".format(hr, get_column_letter(len(heads)), last))
        t.tableStyleInfo = TableStyleInfo(name="TableStyleLight1", showRowStripes=True)
        ws.add_table(t)
        if bar_col:
            col = get_column_letter(bar_col)
            ws.conditional_formatting.add("{}{}:{}{}".format(col, hr + 1, col, last),
                ColorScaleRule(start_type="min", start_color="FFFFFF", end_type="max", end_color="BDD7EE"))
        if signed_col:
            col = get_column_letter(signed_col)
            rng = "{}{}:{}{}".format(col, hr + 1, col, last)
            ws.conditional_formatting.add(rng, CellIsRule(operator="lessThan", formula=["0"],
                fill=PatternFill("solid", start_color=BAD), font=Font(color=BADF, bold=True)))
            ws.conditional_formatting.add(rng, CellIsRule(operator="greaterThan", formula=["0"],
                fill=PatternFill("solid", start_color=GOOD), font=Font(color=GOODF, bold=True)))
        if pos_col:
            col = get_column_letter(pos_col)
            rng = "{}{}:{}{}".format(col, hr + 1, col, last)
            ws.conditional_formatting.add(rng, CellIsRule(operator="lessThanOrEqual", formula=["3"],
                fill=PatternFill("solid", start_color=GOOD), font=Font(color=GOODF, bold=True)))
            ws.conditional_formatting.add(rng, CellIsRule(operator="greaterThan", formula=["10"],
                fill=PatternFill("solid", start_color=BAD), font=Font(color=BADF)))
    ws.freeze_panes = ws.cell(row=hr + 1, column=2)
    ws.sheet_view.showGridLines = False
    return ws


# ---------------------------------------------------------------- load big tables
def load_dim(dim):
    merged = {}
    for f in glob.glob(os.path.join(TOOLDIR, "mcp-claude_ai_Dashboard-seo_data-*.txt")):
        try:
            d = json.load(open(f, encoding="utf-8"))
        except Exception:
            continue
        if d.get("report") != "performance_rows" or d.get("dimension") != dim:
            continue
        if d.get("range") != "{}:{}".format(S.START, S.END):
            continue
        for r in d["data"]["rows"]:
            merged[r[dim]] = r
    rows = sorted(merged.values(), key=lambda r: -r["clicks"])
    return rows


queries = load_dim("query")
pages = load_dim("page")
print("loaded: queries=%d pages=%d" % (len(queries), len(pages)))

QP_HEADS = ["#", "Query", "Clicks", "Impressions", "CTR", "Avg Position"]
QP_FMT = [FMT_INT, None, FMT_INT, FMT_INT, FMT_PCT, FMT_POS]

# ---------------------------------------------------------------- 02 daily
rows = [(d, c, i, ctr, p) for (d, c, i, ctr, p) in S.DAILY_WEB]
grid("02 Daily Web", ["Date", "Clicks", "Impressions", "CTR", "Avg Position"],
     [14, 12, 14, 11, 13], rows, [None, FMT_INT, FMT_INT, FMT_PCT, FMT_POS],
     note="Google web search, one row per day", bar_col=2, pos_col=5)

rows = [(d, c, i, (c / i if i else 0)) for (d, c, i) in S.DAILY_DISCOVER]
grid("03 Daily Discover", ["Date", "Clicks", "Impressions", "CTR"], [14, 12, 14, 11],
     rows, [None, FMT_INT, FMT_INT, FMT_PCT],
     note="Discover surface - only days with impressions; total %d clicks in window" % S.DISCOVER_TOTAL_CLICKS)

# ---------------------------------------------------------------- 04/05 queries & pages
rows = [(n + 1, r["query"], r["clicks"], r["impressions"], r["ctr"], r["position"])
        for n, r in enumerate(queries)]
grid("04 Queries", QP_HEADS, [7, 60, 11, 14, 11, 13], rows, QP_FMT,
     note="all %d rows Google returns for this window" % len(queries), bar_col=3, pos_col=6)

rows = [(n + 1, r["page"], r["clicks"], r["impressions"], r["ctr"], r["position"])
        for n, r in enumerate(pages)]
grid("05 Pages", ["#", "Page", "Clicks", "Impressions", "CTR", "Avg Position"],
     [7, 95, 11, 14, 11, 13], rows, QP_FMT,
     note="all %d rows Google returns for this window" % len(pages), bar_col=3, pos_col=6)

# ---------------------------------------------------------------- 06-08 breakdowns
grid("06 Countries", ["Country", "Clicks", "Impressions", "CTR", "Avg Position"],
     [14, 12, 15, 11, 13], S.COUNTRIES, [None, FMT_INT, FMT_INT, FMT_PCT, FMT_POS],
     bar_col=2, pos_col=5)
grid("07 Devices", ["Device", "Clicks", "Impressions", "CTR", "Avg Position"],
     [16, 12, 15, 11, 13], S.DEVICES, [None, FMT_INT, FMT_INT, FMT_PCT, FMT_POS], pos_col=5)
grid("08 Search Appearance", ["Search Appearance", "Clicks", "Impressions", "CTR", "Avg Position"],
     [26, 12, 15, 11, 13], S.APPEARANCE, [None, FMT_INT, FMT_INT, FMT_PCT, FMT_POS], pos_col=5)

# ---------------------------------------------------------------- 09 sitemaps
rows = [(p, "Index" if ix else "Sitemap", sub, dl, e, w, pg, im)
        for (p, ix, sub, dl, e, w, pg, im) in S.SITEMAPS]
grid("09 Sitemaps", ["Sitemap", "Type", "Last Submitted", "Last Read", "Errors", "Warnings", "Pages", "Images"],
     [78, 10, 15, 13, 10, 11, 11, 11], rows,
     [None, None, None, None, FMT_INT, FMT_INT, FMT_INT, FMT_INT],
     note="7 sitemaps - %s pages, %s images, %d warnings" % (
         format(S.SITEMAP_SUMMARY["pages"], ","), format(S.SITEMAP_SUMMARY["images"], ","),
         S.SITEMAP_SUMMARY["warnings"]), signed_col=None)

# ---------------------------------------------------------------- 10 issues
grid("10 Issues", ["Report", "Issue", "Severity", "Affected Items"], [20, 56, 12, 16],
     S.ISSUES, [None, None, None, FMT_INT],
     note="live Search Console issues at export time", bar_col=4)

# ---------------------------------------------------------------- 11 indexing
rows = [(r, n) for (r, n) in S.INDEX_REASONS]
ws = grid("11 Indexing", ["Reason not indexed", "Pages"], [52, 14], rows, [None, FMT_INT],
          note="%s URLs inspected - %s indexed, %s not indexed (checked %s)" % (
              format(S.INDEXING["inspected"], ","), format(S.INDEXING["indexed"], ","),
              format(S.INDEXING["not_indexed"], ","), S.INDEXING["last_checked"][:10]), bar_col=2)

# ---------------------------------------------------------------- 12 enhancements
grid("12 Enhancements", ["Enhancement", "Valid", "Warning", "Invalid"], [24, 14, 14, 12],
     S.ENHANCEMENTS, [None, FMT_INT, FMT_INT, FMT_INT],
     note="rich-result types across inspected URLs")

# ---------------------------------------------------------------- 13/14 CWV
grid("13 Core Web Vitals", ["Device", "Metric", "p75", "Good", "Needs Improvement", "Poor"],
     [12, 32, 12, 11, 19, 11], S.CWV, [None, None, "0.00", FMT_PCT, FMT_PCT, FMT_PCT],
     note=S.CWV_PERIOD)
grid("14 CWV Trend", ["Week", "Mobile LCP", "Mobile INP", "Mobile CLS",
                      "Desktop LCP", "Desktop INP", "Desktop CLS"],
     [13, 13, 13, 13, 13, 13, 13], S.CWV_TREND,
     [None, FMT_INT, FMT_INT, "0.00", FMT_INT, FMT_INT, "0.00"],
     note="weekly CrUX p75, 25 weeks")

# ---------------------------------------------------------------- 15-17 insights
rows = [(n + 1, p, c, i, ctr, pos, pc, ch) for n, (p, c, i, ctr, pos, pc, ch) in enumerate(S.TOP_PAGES)]
grid("15 Top Pages 28d", ["#", "Page", "Clicks", "Impressions", "CTR", "Avg Position", "Prev Clicks", "Change"],
     [6, 90, 11, 14, 11, 13, 13, 11], rows,
     [FMT_INT, None, FMT_INT, FMT_INT, FMT_PCT, FMT_POS, FMT_INT, FMT_SIGNED],
     note="%s to %s vs %s to %s" % S.INS_PERIOD, signed_col=8, pos_col=6)

rows = [(n + 1, p, c, i, pos, pc, ch) for n, (p, c, i, pos, pc, ch) in enumerate(S.TRENDING_UP)]
grid("16 Trending Up", ["#", "Page", "Clicks", "Impressions", "Avg Position", "Prev Clicks", "Change"],
     [6, 90, 11, 14, 13, 13, 11], rows,
     [FMT_INT, None, FMT_INT, FMT_INT, FMT_POS, FMT_INT, FMT_SIGNED],
     note="%s to %s vs %s to %s" % S.INS_PERIOD, signed_col=7)

rows = [(n + 1, p, c, i, pos, pc, ch) for n, (p, c, i, pos, pc, ch) in enumerate(S.TRENDING_DOWN)]
grid("17 Trending Down", ["#", "Page", "Clicks", "Impressions", "Avg Position", "Prev Clicks", "Change"],
     [6, 90, 11, 14, 13, 13, 11], rows,
     [FMT_INT, None, FMT_INT, FMT_INT, FMT_POS, FMT_INT, FMT_SIGNED],
     note="%s to %s vs %s to %s" % S.INS_PERIOD, signed_col=7)

# ---------------------------------------------------------------- 01 Summary
ws = wb.create_sheet("01 Summary")
ws.sheet_view.showGridLines = False
for col, w in (("A", 36), ("B", 20), ("C", 62)):
    ws.column_dimensions[col].width = w
ws["A1"] = "TDO - Google Search Console - 90 Day Complete Export"
ws["A1"].font = Font(name="Calibri", size=18, bold=True, color=NAVY)
ws["A2"] = "{}  |  requested {} to {}; Google finalised {} to {} ({} days)  |  built for the TDO SEO bot".format(
    S.SITE, S.START, S.END, S.START, DATA_END, DAYS)
ws["A2"].font = Font(name="Calibri", size=10, italic=True, color="5A6472")

tot_c = sum(r[1] for r in S.DAILY_WEB)
tot_i = sum(r[2] for r in S.DAILY_WEB)
avg_pos = sum(r[4] * r[2] for r in S.DAILY_WEB) / tot_i if tot_i else 0
qclicks = sum(r["clicks"] for r in queries)
pclicks = sum(r["clicks"] for r in pages)
first30 = sum(r[1] for r in S.DAILY_WEB[:30])
last30 = sum(r[1] for r in S.DAILY_WEB[-30:])

r = 4
ws.cell(row=r, column=1, value="ACCOUNT TOTALS (web search, %s to %s)" % (S.START, DATA_END)).font = Font(bold=True, size=12, color=NAVY)
r += 1
head = [
    ("Total clicks", tot_c, FMT_INT), ("Total impressions", tot_i, FMT_INT),
    ("Average CTR", tot_c / tot_i if tot_i else 0, FMT_PCT),
    ("Average position (impression-weighted)", round(avg_pos, 2), FMT_POS),
    ("Discover clicks", S.DISCOVER_TOTAL_CLICKS, FMT_INT),
    ("Queries returned by Google", len(queries), FMT_INT),
    ("Pages returned by Google", len(pages), FMT_INT),
    ("Countries with impressions", len(S.COUNTRIES), FMT_INT),
    ("Clicks, first 30 days", first30, FMT_INT),
    ("Clicks, last 30 days", last30, FMT_INT),
    ("Change, last 30 vs first 30", last30 - first30, FMT_SIGNED),
    ("URLs inspected", S.INDEXING["inspected"], FMT_INT),
    ("URLs indexed", S.INDEXING["indexed"], FMT_INT),
    ("URLs not indexed", S.INDEXING["not_indexed"], FMT_INT),
    ("Sitemap pages submitted", S.SITEMAP_SUMMARY["pages"], FMT_INT),
    ("Branded clicks (28d)", S.BRANDED["branded"], FMT_INT),
    ("Non-branded clicks (28d)", S.BRANDED["non_branded"], FMT_INT),
]
for i, (lab, val, fmt) in enumerate(head):
    ws.cell(row=r + i, column=1, value=lab).font = Font(bold=(i < 4))
    c = ws.cell(row=r + i, column=2, value=val)
    c.number_format = fmt
    c.font = Font(bold=(i < 4), size=12 if i < 4 else 11)
    c.alignment = Alignment(horizontal="right")
    if i % 2:
        for col in (1, 2):
            ws.cell(row=r + i, column=col).fill = PatternFill("solid", start_color=BAND, end_color=BAND)
r += len(head) + 2

ws.cell(row=r, column=1, value="WHAT IS IN THIS FILE").font = Font(bold=True, size=12, color=NAVY)
r += 1
guide = [
    ("02 Daily Web", "Clicks, impressions, CTR, position per day. Trend source."),
    ("03 Daily Discover", "Discover surface; only days with impressions."),
    ("04 Queries", "Every query Google returns for the window, with position."),
    ("05 Pages", "Every landing page Google returns, with position."),
    ("06 Countries", "244 countries by clicks."),
    ("07 Devices", "Mobile / desktop / tablet split."),
    ("08 Search Appearance", "Product snippets, merchant listings, review snippets."),
    ("09 Sitemaps", "All 7 sitemaps, when read, errors and warnings."),
    ("10 Issues", "Live Search Console errors and warnings by count."),
    ("11 Indexing", "Why pages are not indexed."),
    ("12 Enhancements", "Rich-result validity by type."),
    ("13 Core Web Vitals", "Current p75 and good/poor split, mobile and desktop."),
    ("14 CWV Trend", "25 weeks of LCP, INP and CLS."),
    ("15 Top Pages 28d", "Top 50 pages with change vs the previous 28 days."),
    ("16 Trending Up", "50 biggest click gains."),
    ("17 Trending Down", "50 biggest click losses."),
    ("18 Field Guide", "What every column means."),
]
for i, (n, d) in enumerate(guide):
    ws.cell(row=r + i, column=1, value=n).font = Font(bold=True)
    ws.cell(row=r + i, column=3, value=d)
    if i % 2:
        for col in (1, 2, 3):
            ws.cell(row=r + i, column=col).fill = PatternFill("solid", start_color=BAND, end_color=BAND)
r += len(guide) + 2

ws.cell(row=r, column=1, value="READ THIS BEFORE DRAWING CONCLUSIONS").font = Font(bold=True, size=12, color="9C0006")
r += 1
caveats = [
    "Queries and Pages are capped at 10,000 rows each - this is what Google returns, not every query.",
    "The 10,000 queries carry {:,} of {:,} clicks ({:.0f}%); the remainder is Google's anonymised long tail.".format(
        qclicks, tot_c, qclicks / tot_c * 100),
    "The 10,000 pages carry {:,} clicks ({:.0f}%), so page-level data is far more complete than query-level.".format(
        pclicks, pclicks / tot_c * 100),
    "Query rows and Page rows cannot be joined: Google reports them as separate aggregations.",
    "CTR is a fraction formatted as a percentage. Position is an average, so it hides distribution.",
    "Indexing and enhancement counts cover INSPECTED URLs only (%s of %s candidates), not the whole site." % (
        format(S.INDEXING["inspected"], ","), format(S.INDEXING["candidates"], ",")),
    "The URL inspection quota was fully used on the last sweep (%d of %d), so the backlog is not yet complete." % (
        S.INDEXING["quota_used"], S.INDEXING["quota_limit"]),
    "Core Web Vitals come from CrUX field data on a 28-day rolling window, not the 90-day window.",
    "Sheets 15-17 compare 28 days (%s..%s) against the previous 28, not the full window." % (S.INS_PERIOD[0], S.INS_PERIOD[1]),
    "%s returned no finalised data at export time, so the window is %d days, not 90." % (S.END, DAYS),
    "There is no revenue here. Search Console reports clicks, never sales - join to Shopify for value.",
]
for i, c in enumerate(caveats):
    ws.cell(row=r + i, column=1, value="- " + c).font = Font(size=10)
wb.move_sheet("01 Summary", offset=-len(wb.sheetnames) + 1)

# ---------------------------------------------------------------- 18 field guide
fg = wb.create_sheet("18 Field Guide")
fg.sheet_view.showGridLines = False
fg.column_dimensions["A"].width = 24
fg.column_dimensions["B"].width = 82
fg["A1"] = "Field Guide"
fg["A1"].font = Font(size=14, bold=True, color=NAVY)
fg.append([])
hr = fg.max_row + 1
fg.append(["Column", "Meaning"])
for c in (1, 2):
    cell = fg.cell(row=hr, column=c)
    cell.fill = PatternFill("solid", start_color=HEADBG, end_color=HEADBG)
    cell.font = Font(bold=True, color="FFFFFF")
defs = [
    ("Clicks", "Times someone clicked through to the site from Google."),
    ("Impressions", "Times a URL appeared in results, whether or not it was seen."),
    ("CTR", "Clicks / Impressions. Shown as a percentage."),
    ("Avg Position", "Average rank of the topmost result. Lower is better. 1-3 green, over 10 red."),
    ("Prev Clicks", "Clicks in the previous 28-day period (sheets 15-17 only)."),
    ("Change", "Clicks minus previous clicks. Green is a gain, red is a loss."),
    ("p75", "75th percentile: 75% of real visits were at least this fast."),
    ("Good / Needs Improvement / Poor", "Share of real visits in each CrUX band."),
    ("LCP", "Largest Contentful Paint. Good is under 2500 ms."),
    ("INP", "Interaction to Next Paint. Good is under 200 ms."),
    ("CLS", "Cumulative Layout Shift. Good is under 0.1."),
    ("Severity", "Google's own classification: error blocks indexing, warning does not."),
    ("Affected Items", "URLs or items Google reports for that issue."),
    ("Valid / Warning / Invalid", "Rich-result status across inspected URLs."),
    ("Branded", "Queries containing the brand name. Non-branded is everything else."),
]
for i, (k, v) in enumerate(defs):
    fg.append([k, v])
    if i % 2:
        for c in (1, 2):
            fg.cell(row=fg.max_row, column=c).fill = PatternFill("solid", start_color=BAND, end_color=BAND)
    fg.cell(row=fg.max_row, column=1).font = Font(bold=True)

wb.save(OUT)
print("saved:", OUT)
print("sheets:", wb.sheetnames)
