"""
campaign_export.py
==================
Fetches LIVE campaign data from Meta Ads API.
Analyzes every campaign for:
  - Spend efficiency  (low spend → high sales  vs  high spend → low sales)
  - ROAS, CPA, CTR, Frequency, Audience quality
  - Issue detection using the same thresholds as the dashboard

Exports a multi-tab Excel file:
  Tab 1  – SUMMARY           (account totals + issue counts)
  Tab 2  – ALL CAMPAIGNS     (every campaign, all metrics, color-coded)
  Tab 3  – LOW SPEND HIGH PERFORMANCE  (efficient, underbudgeted)
  Tab 4  – HIGH SPEND LOW PERFORMANCE  (wasting money)
  Tab 5  – HEALTHY           (no issues)
  Tab 6  – ISSUES LOG        (one row per issue across all campaigns)
  Tab 7  – SPEND EFFICIENCY  (ranked by revenue-per-dollar)
"""

import sys, os
REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))  # repo root (scripts live in scripts/adhoc/)
from datetime import date, timedelta

sys.path.append(os.path.join(REPO_ROOT, "backend"))
os.environ["PROJECT_ROOT"] = REPO_ROOT

from services.ads.meta_ads_service import (
    _call_meta,
    _fetch_campaign_statuses_and_budgets,
    _get_action,
    _get_action_value,
    _norm_campaign_name,
    ACCOUNT_ID,
)

import openpyxl
from openpyxl.styles import (
    Font, PatternFill, Alignment, Border, Side, numbers
)
from openpyxl.utils import get_column_letter

# ═══════════════════════════════════════════════════════════════
#  CONFIG
# ═══════════════════════════════════════════════════════════════
today = date.today()
END   = today.isoformat()
START = (today - timedelta(days=29)).isoformat()

OUTPUT_FILE = os.path.join(REPO_ROOT, f"Campaign_Audit_{START}_to_{END}.xlsx")

# Thresholds — match MetaOverviewTab.tsx exactly
ROAS_TOP        = 10.0
ROAS_HIGH       = 8.0
ROAS_LOW        = 5.0
CTR_SUPER       = 8.0
CTR_STRONG      = 4.0
CTR_LOW         = 0.5
CPA_HIGH        = 33.0
CPA_LOW         = 18.0
FREQ_WARN       = 3.5
MISMATCH_CLICK  = 120   # clicks with 0 purchases → audience mismatch
LOW_INTENT_CONV = 0.5   # % conv rate below which low-intent badge fires

# Spend efficiency classification
# "Low spend, high performance"  = ROAS >= 6x  AND spend < median spend
# "High spend, low performance"  = spend >= 75th pct  AND (ROAS < 3 OR 0 purchases)

# ═══════════════════════════════════════════════════════════════
#  COLOUR PALETTE
# ═══════════════════════════════════════════════════════════════
C = {
    "header_dark":  "1A1F36",   # deep navy
    "header_light": "FFFFFF",
    "tab_red":      "DC3545",
    "tab_green":    "198754",
    "tab_amber":    "FFC107",
    "tab_blue":     "0D6EFD",
    "tab_purple":   "6F42C1",
    "tab_cyan":     "0DCAF0",
    "tab_gray":     "6C757D",

    # Row fills
    "fill_red":     "FFE5E5",
    "fill_amber":   "FFF8E1",
    "fill_green":   "E8F5E9",
    "fill_blue":    "E3F2FD",
    "fill_purple":  "F3E5F5",
    "fill_gray":    "F5F5F5",
    "fill_white":   "FFFFFF",

    # Spend-efficiency fills
    "fill_lshp":    "D4EDDA",   # low spend high perf = soft green
    "fill_hslp":    "F8D7DA",   # high spend low perf = soft red
}

def _fill(hex_color: str):
    return PatternFill("solid", fgColor=hex_color)

def _font(bold=False, color="000000", size=10):
    return Font(bold=bold, color=color, size=size, name="Calibri")

def _border():
    thin = Side(style="thin", color="D0D0D0")
    return Border(left=thin, right=thin, top=thin, bottom=thin)

def _align(h="left", v="center", wrap=False):
    return Alignment(horizontal=h, vertical=v, wrap_text=wrap)

def _pct(n): return f"{n:.2f}%"
def _money(n): return f"${n:,.2f}"
def _x(n): return f"{n:.2f}x"


# ═══════════════════════════════════════════════════════════════
#  STEP 1 — FETCH LIVE DATA
# ═══════════════════════════════════════════════════════════════
print(f"\n{'='*70}")
print(f"  CAMPAIGN EXPORT  |  {START}  →  {END}")
print(f"{'='*70}\n")

print("⏳  Fetching campaign statuses & budgets …")
status_map = _fetch_campaign_statuses_and_budgets()
print(f"✅  Found {len(status_map)} campaigns in account")

print("⏳  Fetching 30-day insights …")
raw = _call_meta(
    ACCOUNT_ID,
    "campaign_id,campaign_name,spend,impressions,reach,clicks,ctr,cpc,cpm,frequency,actions,action_values",
    {"level": "campaign", "time_range": f'{{"since":"{START}","until":"{END}"}}'},
)
print(f"✅  Got {len(raw)} insight records\n")

ALLOWED = {"ACTIVE", "PAUSED", "IN_PROCESS", "CAMPAIGN_PAUSED", "ADSET_PAUSED"}

# ═══════════════════════════════════════════════════════════════
#  STEP 2 — BUILD CAMPAIGN RECORDS
# ═══════════════════════════════════════════════════════════════
campaigns = []
for c in raw:
    cname       = c.get("campaign_name", "")
    cname_lower = cname.lower()

    status = status_map.get(cname_lower, {}).get("effective_status")
    if not status:
        norm = _norm_campaign_name(cname)
        for k, v in status_map.items():
            if _norm_campaign_name(k) == norm:
                status = v.get("effective_status")
                break
    if not status:
        status = "UNKNOWN"

    if status not in ALLOWED:
        continue

    spend          = float(c.get("spend", 0))
    impressions    = int(c.get("impressions", 0))
    clicks         = int(c.get("clicks", 0))
    reach          = int(c.get("reach", 0))
    purchases      = int(_get_action(c.get("actions"), "purchase"))
    purchase_value = _get_action_value(c.get("action_values"), "purchase")
    atc            = int(_get_action(c.get("actions"), "add_to_cart"))
    vc             = int(_get_action(c.get("actions"), "view_content"))
    ctr            = float(c.get("ctr", 0))
    cpc            = float(c.get("cpc", 0))
    cpm            = float(c.get("cpm", 0))
    freq           = float(c.get("frequency", 0))

    roas      = round(purchase_value / spend, 2) if spend > 0 else 0.0
    cpa       = round(spend / purchases, 2)       if purchases > 0 else None
    conv_rate = round(purchases / clicks * 100, 2) if clicks > 0 else 0.0
    rev_per_dollar = round(purchase_value / spend, 4) if spend > 0 else 0.0

    db = status_map.get(cname_lower, {}).get("daily_budget", 0)
    lb = status_map.get(cname_lower, {}).get("lifetime_budget", 0)
    br = status_map.get(cname_lower, {}).get("budget_remaining", 0)
    budget_label = f"${db}/day" if db else (f"${lb} lifetime" if lb else "N/A")

    # ── Issue detection ──────────────────────────────────────
    issues   = []
    positives= []
    score    = 0

    if spend > 0:
        if purchases == 0:
            issues.append("ZERO PURCHASES")
            score += 10
        elif roas < ROAS_LOW:
            issues.append(f"BAD ROAS ({roas}x)")
            score += 6
        elif roas < ROAS_HIGH:
            issues.append(f"LOW PERFORMANCE ROAS ({roas}x)")
            score += 3
    if ctr < CTR_LOW:
        issues.append(f"LOW CTR ({ctr:.2f}%)")
        score += 3
    if cpa is not None and cpa >= CPA_HIGH:
        issues.append(f"HIGH CPA (${cpa:.2f})")
        score += 4
    if freq >= FREQ_WARN:
        issues.append(f"FATIGUE RISK (freq {freq:.1f}x)")
        score += 4
    if clicks > MISMATCH_CLICK and purchases == 0:
        issues.append(f"AUDIENCE MISMATCH ({clicks} clicks, 0 purchases)")
        score += 6
    elif clicks > 150 and conv_rate < LOW_INTENT_CONV:
        issues.append(f"LOW INTENT (conv {conv_rate:.2f}%)")
        score += 3

    if roas >= 10.0:
        positives.append(f"TOP ROAS ({roas}x)")
    elif roas >= ROAS_HIGH:
        positives.append(f"STRONG ROAS ({roas}x)")
    if ctr >= CTR_SUPER:
        positives.append(f"SUPER CTR ({ctr:.2f}%)")
    elif ctr >= CTR_STRONG:
        positives.append(f"STRONG CTR ({ctr:.2f}%)")
    if cpa is not None and cpa < CPA_LOW:
        positives.append(f"LOW CPA (${cpa:.2f})")

    campaigns.append({
        "name":           cname,
        "status":         status,
        "budget":         budget_label,
        "daily_budget":   db,
        "lifetime_budget":lb,
        "budget_remaining":br,
        "spend":          spend,
        "impressions":    impressions,
        "reach":          reach,
        "clicks":         clicks,
        "ctr":            ctr,
        "cpc":            cpc,
        "cpm":            cpm,
        "freq":           freq,
        "purchases":      purchases,
        "purchase_value": round(purchase_value, 2),
        "revenue":        round(purchase_value, 2),
        "atc":            atc,
        "vc":             vc,
        "roas":           roas,
        "cpa":            cpa,
        "conv_rate":      conv_rate,
        "rev_per_dollar": rev_per_dollar,
        "issues":         issues,
        "positives":      positives,
        "score":          score,
    })

# ── Spend-efficiency classification ─────────────────────────
all_spends = [c["spend"] for c in campaigns if c["spend"] > 0]
all_spends.sort()

def _percentile(lst, pct):
    if not lst: return 0
    idx = int(len(lst) * pct / 100)
    return lst[min(idx, len(lst)-1)]

median_spend = _percentile(all_spends, 50)
p75_spend    = _percentile(all_spends, 75)

for c in campaigns:
    sp = c["spend"]
    r  = c["roas"]
    p  = c["purchases"]
    cpa_val = c["cpa"]

    # Low Spend, High Performance = spend below median BUT roas >= ROAS_HIGH
    is_lshp = (
        sp <= median_spend and
        r >= ROAS_HIGH
    )

    # High Spend, Low Performance = spend in top 25% AND (0 purchases OR roas < ROAS_HIGH)
    is_hslp = (
        sp >= p75_spend and
        (p == 0 or r < ROAS_HIGH)
    )

    c["efficiency_tag"] = (
        "LOW SPEND → HIGH PERF" if is_lshp else
        "HIGH SPEND → LOW PERF" if is_hslp else
        "NORMAL"
    )

# Calculate account totals for headers/sheets
total_spend   = sum(c["spend"] for c in campaigns)
total_rev     = sum(c["revenue"] for c in campaigns)
total_pur     = sum(c["purchases"] for c in campaigns)
total_imp     = sum(c["impressions"] for c in campaigns)
total_clicks  = sum(c["clicks"] for c in campaigns)
overall_roas  = round(total_rev / total_spend, 2) if total_spend else 0
overall_cpa   = round(total_spend / total_pur, 2) if total_pur else 0
overall_ctr   = round(total_clicks / total_imp * 100, 2) if total_imp else 0
wasted_spend  = sum(c["spend"] for c in campaigns if c["purchases"] == 0)
wasted_pct    = round(wasted_spend / total_spend * 100, 1) if total_spend else 0

n_active   = sum(1 for c in campaigns if c["status"] == "ACTIVE")
n_paused   = sum(1 for c in campaigns if "PAUSED" in c["status"])
n_issues   = sum(1 for c in campaigns if c["score"] > 0)
n_healthy  = sum(1 for c in campaigns if c["score"] == 0)
n_lshp     = sum(1 for c in campaigns if c["efficiency_tag"] == "LOW SPEND → HIGH PERF")
n_hslp     = sum(1 for c in campaigns if c["efficiency_tag"] == "HIGH SPEND → LOW PERF")

# ── Pre-calculate sheet data lists early ───────────────────────────
lshp_camps = [c for c in campaigns if c["efficiency_tag"] == "LOW SPEND → HIGH PERF"]
lshp_camps.sort(key=lambda x: -x["roas"])

hslp_camps = [c for c in campaigns if c["efficiency_tag"] == "HIGH SPEND → LOW PERF"]
hslp_camps.sort(key=lambda x: -x["spend"])

ISSUE_META = {
    "ZERO PURCHASES":      ("CRITICAL", "Spend wasted — no conversions. Pixel not firing or checkout broken.",
                            "Check Meta Pixel Purchase event. Verify checkout page URL in ad creative."),
    "AUDIENCE MISMATCH":   ("CRITICAL", "High click volume with zero conversions — audience intent misaligned.",
                            "Check landing page relevance. Audit checkout funnel. Verify Pixel."),
    "BAD ROAS":            ("CRITICAL", f"ROAS is below {ROAS_LOW}x (unprofitable/critical).",
                            "Reduce budget, refresh creative, or tighten audience targeting."),
    "LOW PERFORMANCE ROAS":("HIGH",     f"ROAS is between {ROAS_LOW}x and {ROAS_HIGH}x (needs improvement).",
                            "Monitor performance, optimize ad creatives, and check landing page conversion."),
    "HIGH CPA":            ("MEDIUM",   f"Cost per acquisition above ${CPA_HIGH} threshold.",
                            "Set CPA bid cap. Improve landing page conversion rate. Check AOV."),
    "FATIGUE RISK":        ("MEDIUM",   f"Frequency too high — audience is oversaturated with this ad.",
                            "Refresh creative immediately. Expand audience. Set frequency cap (max 3/week)."),
    "LOW CTR":             ("LOW",      f"Ad is not generating clicks — creative or audience mismatch.",
                            "Test new ad creatives. Refresh headlines. Check audience relevance."),
    "LOW INTENT":          ("LOW",      f"Clicks happening but very low conversion — wrong audience or offer.",
                            "Retarget hot audiences. Add urgency/discount. Review offer relevance."),
}

def _severity_fill(sev):
    if sev == "CRITICAL": return C["fill_red"]
    if sev == "HIGH":     return C["fill_red"]
    if sev == "MEDIUM":   return C["fill_amber"]
    return C["fill_gray"]

all_issues_rows = []
for c in campaigns:
    for iss in c["issues"]:
        key = None
        for k in ISSUE_META:
            if k in iss.upper():
                key = k
                break
        severity, root_cause, action = ISSUE_META.get(key, ("MEDIUM", "See issue description.", "Review and optimize."))
        all_issues_rows.append({
            "campaign":    c["name"],
            "status":      c["status"],
            "issue":       iss,
            "severity":    severity,
            "spend":       c["spend"],
            "roas":        c["roas"],
            "cpa":         c["cpa"] if c["cpa"] else "N/A",
            "ctr":         c["ctr"],
            "freq":        c["freq"],
            "purchases":   c["purchases"],
            "score":       c["score"],
            "root_cause":  root_cause,
            "action":      action,
        })

SEV_ORDER = {"CRITICAL": 0, "HIGH": 1, "MEDIUM": 2, "LOW": 3}
all_issues_rows.sort(key=lambda x: (SEV_ORDER.get(x["severity"], 9), -x["spend"]))


# ═══════════════════════════════════════════════════════════════
#  STEP 3 — BUILD EXCEL
# ═══════════════════════════════════════════════════════════════
wb = openpyxl.Workbook()

# TAB 1: ISSUES LOG (rename active sheet to place first)
ws_iss = wb.active
ws_iss.title = "ISSUES LOG"
ws_iss.sheet_properties.tabColor = C["tab_red"].replace("#","")

# TAB 2: LOW SPEND → HIGH PERFORMANCE
ws_lshp = wb.create_sheet("LOW SPEND → HIGH PERFORMANCE")
ws_lshp.sheet_properties.tabColor = C["tab_green"].replace("#","")

# TAB 3: HIGH SPEND LOW PERFORMANCE
ws_hslp = wb.create_sheet("HIGH SPEND LOW PERFORMANCE")
ws_hslp.sheet_properties.tabColor = C["tab_red"].replace("#","")

# TAB 4: ALL CAMPAIGNS
ws_all = wb.create_sheet("ALL CAMPAIGNS")
ws_all.sheet_properties.tabColor = C["tab_blue"].replace("#","")

# TAB 5: SPEND EFFICIENCY RANK
ws_eff = wb.create_sheet("SPEND EFFICIENCY RANK")
ws_eff.sheet_properties.tabColor = C["tab_purple"].replace("#","")

# ── Helper: style a header row ───────────────────────────────
def write_header(ws, row_num, headers, bg_color="1A1F36", fg_color="FFFFFF", height=22):
    ws.row_dimensions[row_num].height = height
    for col, h in enumerate(headers, 1):
        cell = ws.cell(row=row_num, column=col, value=h)
        cell.font      = Font(bold=True, color=fg_color, size=10, name="Calibri")
        cell.fill      = PatternFill("solid", fgColor=bg_color)
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.border    = _border()

def write_title(ws, text, row=1, color="1A1F36"):
    ws.merge_cells(f"A{row}:{get_column_letter(23)}{row}")
    cell = ws.cell(row=row, column=1, value=text)
    cell.font      = Font(bold=True, color="FFFFFF", size=13, name="Calibri")
    cell.fill      = PatternFill("solid", fgColor=color)
    cell.alignment = Alignment(horizontal="center", vertical="center")
    ws.row_dimensions[row].height = 28

def write_subtitle(ws, text, row=2):
    ws.merge_cells(f"A{row}:{get_column_letter(23)}{row}")
    cell = ws.cell(row=row, column=1, value=text)
    cell.font      = Font(italic=True, color="555555", size=9, name="Calibri")
    cell.fill      = PatternFill("solid", fgColor="F8F9FA")
    cell.alignment = Alignment(horizontal="center", vertical="center")
    ws.row_dimensions[row].height = 16

def auto_width(ws, min_w=10, max_w=45):
    for col in ws.columns:
        try:
            max_len = max(len(str(cell.value or "")) for cell in col if cell.value)
        except ValueError:
            max_len = 10
        ws.column_dimensions[get_column_letter(col[0].column)].width = min(max(max_len + 3, min_w), max_w)

def style_row_fill(ws, row_num, ncols, fill_hex):
    fill = PatternFill("solid", fgColor=fill_hex)
    for col in range(1, ncols + 1):
        ws.cell(row=row_num, column=col).fill = fill
        ws.cell(row=row_num, column=col).border = _border()
        ws.cell(row=row_num, column=col).alignment = _align()


# ── Helper: write_campaigns_tab ───────────────────────────────
ALL_COLS = [
    "Campaign Name","Status","Budget","Efficiency Tag",
    "Spend","Revenue","Purchases","ROAS","CPA",
    "CTR %","CPC","CPM","Impressions","Reach","Clicks",
    "Frequency","Add-to-Cart","View Content","Conv Rate %",
    "Rev / $ Spent","Issues","Strengths","Issue Score"
]

def _row_fill(c):
    tag = c["efficiency_tag"]
    sc  = c["score"]
    if tag == "LOW SPEND → HIGH PERF":
        return C["fill_lshp"]
    if tag == "HIGH SPEND → LOW PERF":
        return C["fill_hslp"]
    if sc == 0:
        return C["fill_green"]
    if sc >= 8:
        return C["fill_red"]
    return C["fill_amber"]

def write_campaigns_tab(ws, camp_list, title_text, subtitle_text, header_color="1A1F36"):
    write_title(ws, title_text, row=1, color=header_color)
    write_subtitle(ws, subtitle_text, row=2)
    ws.row_dimensions[3].height = 8  # spacer
    write_header(ws, 4, ALL_COLS, bg_color=header_color)
    ws.freeze_panes = "A5"

    for i, c in enumerate(camp_list):
        r = 5 + i
        fill_hex = _row_fill(c)
        row_vals = [
            c["name"],
            c["status"],
            c["budget"],
            c["efficiency_tag"],
            c["spend"],
            c["revenue"],
            c["purchases"],
            c["roas"],
            c["cpa"] if c["cpa"] is not None else "N/A",
            c["ctr"],
            c["cpc"],
            c["cpm"],
            c["impressions"],
            c["reach"],
            c["clicks"],
            c["freq"],
            c["atc"],
            c["vc"],
            c["conv_rate"],
            c["rev_per_dollar"],
            "; ".join(c["issues"]) if c["issues"] else "—",
            "; ".join(c["positives"]) if c["positives"] else "—",
            c["score"],
        ]
        fill = PatternFill("solid", fgColor=fill_hex)
        for col, val in enumerate(row_vals, 1):
            cell = ws.cell(row=r, column=col, value=val)
            cell.fill      = fill
            cell.border    = _border()
            cell.alignment = _align(h="right" if isinstance(val, (int, float)) and col > 4 else "left", wrap=True)
            cell.font      = _font(size=9)
        ws.row_dimensions[r].height = 18

    auto_width(ws)
    # Fix col widths for key columns
    ws.column_dimensions["A"].width = 38   # Campaign Name
    ws.column_dimensions["D"].width = 26   # Efficiency Tag
    ws.column_dimensions["U"].width = 50   # Issues
    ws.column_dimensions["V"].width = 35   # Strengths


# ─────────────────────────────────────────────────────────────
# POPULATE TAB 1: ISSUES LOG
# ─────────────────────────────────────────────────────────────
write_title(ws_iss, "Issues Log — All Issues Across All Campaigns", row=1, color="7F0000")
write_subtitle(ws_iss, "One row per issue. Sorted by severity (worst first).", row=2)

ISS_COLS = [
    "Campaign Name","Status","Issue Description","Severity",
    "Spend","ROAS","CPA","CTR %","Frequency","Purchases",
    "Issue Score","Root Cause","Recommended Action"
]

write_header(ws_iss, 4, ISS_COLS, bg_color="7F0000")
ws_iss.freeze_panes = "A5"

for i, row in enumerate(all_issues_rows):
    r = 5 + i
    fill = PatternFill("solid", fgColor=_severity_fill(row["severity"]))
    row_vals = [
        row["campaign"], row["status"], row["issue"], row["severity"],
        row["spend"], row["roas"], row["cpa"], row["ctr"], row["freq"],
        row["purchases"], row["score"], row["root_cause"], row["action"],
    ]
    for col, val in enumerate(row_vals, 1):
        cell = ws_iss.cell(row=r, column=col, value=val)
        cell.fill      = fill
        cell.border    = _border()
        cell.alignment = _align(h="right" if isinstance(val, (int, float)) and col > 4 else "left", wrap=True)
        cell.font      = _font(size=9, bold=(col == 4))
    ws_iss.row_dimensions[r].height = 36

auto_width(ws_iss)
ws_iss.column_dimensions["A"].width = 38
ws_iss.column_dimensions["C"].width = 40
ws_iss.column_dimensions["L"].width = 55
ws_iss.column_dimensions["M"].width = 60


# ─────────────────────────────────────────────────────────────
# POPULATE TAB 2: LOW SPEND → HIGH PERFORMANCE
# ─────────────────────────────────────────────────────────────
write_campaigns_tab(
    ws_lshp,
    lshp_camps,
    "Low Spend → High Performance Campaigns",
    f"Spend ≤ ${median_spend:,.0f} (median)  AND  ROAS ≥ 8x  |  "
    f"{len(lshp_camps)} campaigns — these are UNDER-BUDGETED and should be scaled!",
    header_color="1B5E20",
)


# ─────────────────────────────────────────────────────────────
# POPULATE TAB 3: HIGH SPEND LOW PERFORMANCE
# ─────────────────────────────────────────────────────────────
write_campaigns_tab(
    ws_hslp,
    hslp_camps,
    "High Spend → Low Performance Campaigns",
    f"Spend ≥ ${p75_spend:,.0f} (75th percentile)  AND  (Purchases = 0 OR ROAS < 8x)  |  "
    f"{len(hslp_camps)} campaigns — these are wasting budget and should be optimized or paused!",
    header_color="7F0000",
)


# ─────────────────────────────────────────────────────────────
# POPULATE TAB 3: ALL CAMPAIGNS
# ─────────────────────────────────────────────────────────────
write_campaigns_tab(
    ws_all,
    campaigns,
    f"All Campaigns  |  {START} → {END}",
    f"Total: {len(campaigns)} campaigns with spend  |  "
    f"Active: {n_active}  |  Paused: {n_paused}  |  "
    f"Account Spend: {_money(total_spend)}  |  Account ROAS: {_x(overall_roas)}",
    header_color="1A1F36",
)


# ─────────────────────────────────────────────────────────────
# POPULATE TAB 4: SPEND EFFICIENCY RANK
# ─────────────────────────────────────────────────────────────
write_title(ws_eff, "Spend Efficiency Ranking — Revenue Generated Per $1 Spent", row=1, color=C["tab_purple"])
write_subtitle(ws_eff,
    "Sorted by Revenue per $1 Spent (highest = most efficient).  "
    "Shows where to scale budget vs where to cut.",
    row=2)

EFF_COLS = [
    "Rank","Campaign Name","Status","Efficiency Tag",
    "Spend","Revenue","Rev per $1 Spent","ROAS",
    "Purchases","CPA","CTR %","Frequency",
    "Budget","Action"
]

write_header(ws_eff, 4, EFF_COLS, bg_color=C["tab_purple"])
ws_eff.freeze_panes = "A5"

ranked = sorted(campaigns, key=lambda x: -x["rev_per_dollar"])

ACTION_MAP = {
    "LOW SPEND → HIGH PERF": "🚀 SCALE — increase budget aggressively",
    "HIGH SPEND → LOW PERF": "🛑 CUT — reduce budget, fix conversion issues first",
    "NORMAL":                "📊 MONITOR — maintain current budget",
}

for i, c in enumerate(ranked):
    r = 5 + i
    rank = i + 1
    eff  = c["efficiency_tag"]
    rev_dollar = c["rev_per_dollar"]

    if rev_dollar >= ROAS_HIGH:
        fill_hex = "D4EDDA"   # strong green (normal/good ROAS)
    elif rev_dollar >= ROAS_LOW:
        fill_hex = "FFF8E1"   # amber (low performance ROAS)
    elif rev_dollar > 0:
        fill_hex = "FFE5E5"   # red (bad ROAS)
    else:
        fill_hex = "F0F0F0"   # gray (zero revenue)

    action = ACTION_MAP.get(eff, "📊 MONITOR")
    if c["score"] == 0 and eff == "NORMAL":
        action = "📈 HEALTHY — small scale test possible"

    row_vals = [
        rank, c["name"], c["status"], eff,
        c["spend"], c["revenue"], rev_dollar, c["roas"],
        c["purchases"], c["cpa"] if c["cpa"] else "N/A", c["ctr"], c["freq"],
        c["budget"], action,
    ]
    fill = PatternFill("solid", fgColor=fill_hex)
    for col, val in enumerate(row_vals, 1):
        cell = ws_eff.cell(row=r, column=col, value=val)
        cell.fill      = fill
        cell.border    = _border()
        cell.alignment = _align(h="right" if isinstance(val, (int, float)) and col > 4 else "left")
        cell.font      = _font(size=9, bold=(col == 1))
    ws_eff.row_dimensions[r].height = 18

auto_width(ws_eff)
ws_eff.column_dimensions["B"].width = 38
ws_eff.column_dimensions["D"].width = 26
ws_eff.column_dimensions["N"].width = 45


# ─────────────────────────────────────────────────────────────
# SAVE WITH EXCEL LOCK HANDLING
# ─────────────────────────────────────────────────────────────
try:
    wb.save(OUTPUT_FILE)
    print(f"\n{'='*70}")
    print(f"  ✅  EXCEL EXPORTED SUCCESSFULLY")
    print(f"  📁  {OUTPUT_FILE}")
    print(f"{'='*70}")
    print(f"\n  Tabs created:")
    print(f"    ISSUES LOG               — {len(all_issues_rows)} total issue entries")
    print(f"    LOW SPEND → HIGH PERFORMANCE — {len(lshp_camps)} campaigns: under-budgeted winners")
    print(f"    HIGH SPEND LOW PERFORMANCE — {len(hslp_camps)} campaigns: wasting budget")
    print(f"    ALL CAMPAIGNS            — Every campaign, all metrics, color-coded")
    print(f"    SPEND EFFICIENCY RANK    — All campaigns ranked by revenue per $1 spent")
    print(f"\n  COLOR LEGEND (row highlights):")
    print(f"    🟢 Soft Green   = No issues / Low Spend High Performance")
    print(f"    🔴 Soft Red     = Critical issues / High Spend Low Performance")
    print(f"    🟡 Soft Amber   = Warnings (CPA, Frequency)")
    print(f"    ⬜ White        = Normal / unclassified")
    print()
except PermissionError:
    print(f"\n{'='*70}")
    print(f"  ❌  EXPORT FAILED: PERMISSION DENIED")
    print(f"  Please close the Excel file if it is open in another program:")
    print(f"  {OUTPUT_FILE}")
    print(f"  Then try running the script again.")
    print(f"{'='*70}")
    import sys
    sys.exit(1)

