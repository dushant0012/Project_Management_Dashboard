"""
Campaign Full Audit Script
Fetches LIVE data from Meta Ads API and evaluates ALL campaigns.
Shows: status, spend, ROAS, CTR, CPA, frequency, purchases, and ISSUES.
"""

import sys, os, json
REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))  # repo root (scripts live in scripts/adhoc/)
from datetime import date, timedelta

sys.path.append(os.path.join(REPO_ROOT, 'backend'))
os.environ['PROJECT_ROOT'] = REPO_ROOT

from services.ads.meta_ads_service import (
    _call_meta,
    _fetch_campaign_statuses_and_budgets,
    _get_action,
    _get_action_value,
    _norm_campaign_name,
    ACCOUNT_ID,
)

# ── Date range: last 30 days ───────────────────────────────
today = date.today()
end   = today.isoformat()
start = (today - timedelta(days=29)).isoformat()

print(f"\n{'='*80}")
print(f"  FULL CAMPAIGN AUDIT  |  Period: {start}  →  {end}")
print(f"{'='*80}\n")

# ── Thresholds (same as MetaOverviewTab.tsx) ───────────────
ROAS_LOW       = 1.5
ROAS_HIGH      = 6.0
ROAS_TOP       = 10.0
CTR_LOW        = 0.5
CTR_STRONG     = 4.0
CTR_SUPER      = 8.0
CPA_HIGH       = 33.0
CPA_LOW        = 18.0
FREQ_WARN      = 3.5
MISMATCH_CLICK = 120
LOW_INTENT_CLICK = 150
LOW_INTENT_CONV  = 0.5  # %

# ── 1. Fetch status/budget for ALL campaigns ───────────────
print("⏳ Fetching campaign statuses & budgets from Meta...")
status_map = _fetch_campaign_statuses_and_budgets()

# Show all campaigns in status map
print(f"\n📋 Total campaigns found in Meta account: {len(status_map)}")

# Count by status
status_counts = {}
for name, data in status_map.items():
    s = data.get('effective_status', 'UNKNOWN')
    status_counts[s] = status_counts.get(s, 0) + 1

print("\n--- Campaign Status Breakdown ---")
for status, count in sorted(status_counts.items()):
    icon = "✅" if status == "ACTIVE" else ("⏸️" if status == "PAUSED" else "❓")
    print(f"  {icon}  {status:<25} : {count}")

# ── 2. Fetch insight data (campaign level) ─────────────────
print(f"\n⏳ Fetching campaign insights for {start} → {end}...")
raw = _call_meta(
    ACCOUNT_ID,
    "campaign_id,campaign_name,spend,impressions,reach,clicks,ctr,cpc,cpm,frequency,actions,action_values",
    {"level": "campaign", "time_range": f'{{"since":"{start}","until":"{end}"}}'},
)
print(f"✅ Got {len(raw)} campaign insight records\n")

# ── 3. Merge status + insights ─────────────────────────────
ALLOWED = {"ACTIVE", "PAUSED", "IN_PROCESS", "CAMPAIGN_PAUSED", "ADSET_PAUSED"}
campaigns = []

for c in raw:
    cname = c.get("campaign_name", "")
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

    spend         = float(c.get("spend", 0))
    impressions   = int(c.get("impressions", 0))
    clicks        = int(c.get("clicks", 0))
    reach         = int(c.get("reach", 0))
    purchases     = int(_get_action(c.get("actions"), "purchase"))
    purchase_value= _get_action_value(c.get("action_values"), "purchase")
    atc           = int(_get_action(c.get("actions"), "add_to_cart"))
    vc            = int(_get_action(c.get("actions"), "view_content"))
    ctr           = float(c.get("ctr", 0))
    cpc           = float(c.get("cpc", 0))
    cpm           = float(c.get("cpm", 0))
    freq          = float(c.get("frequency", 0))
    roas          = round(purchase_value / spend, 2) if spend > 0 else 0.0
    cpa           = round(spend / purchases, 2) if purchases > 0 else None
    conv_rate     = (purchases / clicks * 100) if clicks > 0 else 0.0

    # Issue detection
    issues = []
    score  = 0

    if spend > 0 and purchases == 0:
        issues.append("🔴 ZERO PURCHASES (spend wasted)")
        score += 10
    if roas > 0 and roas < ROAS_LOW:
        issues.append(f"🔴 LOW ROAS ({roas}x < {ROAS_LOW}x target)")
        score += 5
    if ctr < CTR_LOW:
        issues.append(f"🟡 LOW CTR ({ctr:.2f}% < {CTR_LOW}%)")
        score += 3
    if cpa is not None and cpa >= CPA_HIGH:
        issues.append(f"🟡 HIGH CPA (${cpa:.2f} > ${CPA_HIGH} threshold)")
        score += 4
    if freq >= FREQ_WARN:
        issues.append(f"🟠 FATIGUE RISK (freq={freq:.1f}x ≥ {FREQ_WARN}x)")
        score += 4
    if clicks > MISMATCH_CLICK and purchases == 0:
        issues.append(f"🔴 AUDIENCE MISMATCH ({clicks} clicks, 0 purchases)")
        score += 6
    elif clicks > LOW_INTENT_CLICK and conv_rate < LOW_INTENT_CONV:
        issues.append(f"🟡 LOW INTENT (conv rate={conv_rate:.2f}% < {LOW_INTENT_CONV}%)")
        score += 3

    # Positives
    positives = []
    if roas >= ROAS_TOP:
        positives.append(f"⭐ TOP ROAS ({roas}x)")
    elif roas >= ROAS_HIGH:
        positives.append(f"✅ HIGH ROAS ({roas}x)")
    if ctr >= CTR_SUPER:
        positives.append(f"✅ SUPER CTR ({ctr:.2f}%)")
    elif ctr >= CTR_STRONG:
        positives.append(f"✅ STRONG CTR ({ctr:.2f}%)")
    if cpa is not None and cpa < CPA_LOW:
        positives.append(f"✅ LOW CPA (${cpa:.2f})")

    db = status_map.get(cname_lower, {}).get("daily_budget", 0)
    lb = status_map.get(cname_lower, {}).get("lifetime_budget", 0)
    br = status_map.get(cname_lower, {}).get("budget_remaining", 0)

    campaigns.append({
        "name": cname,
        "status": status,
        "spend": spend,
        "impressions": impressions,
        "clicks": clicks,
        "reach": reach,
        "purchases": purchases,
        "purchase_value": round(purchase_value, 2),
        "atc": atc,
        "vc": vc,
        "ctr": ctr,
        "cpc": cpc,
        "cpm": cpm,
        "freq": freq,
        "roas": roas,
        "cpa": cpa,
        "conv_rate": round(conv_rate, 2),
        "daily_budget": db,
        "lifetime_budget": lb,
        "budget_remaining": br,
        "issues": issues,
        "positives": positives,
        "score": score,
    })

# Sort worst first
campaigns.sort(key=lambda x: (-x["score"], -x["spend"]))

# ── 4. Print report ────────────────────────────────────────
print(f"\n{'='*80}")
print(f"  CAMPAIGN-BY-CAMPAIGN ANALYSIS  ({len(campaigns)} campaigns with spend data)")
print(f"{'='*80}")

bad  = [c for c in campaigns if c["score"] > 0]
good = [c for c in campaigns if c["score"] == 0]

print(f"\n  🔴 UNDERPERFORMING  : {len(bad)}")
print(f"  ✅ HEALTHY          : {len(good)}")

# ─── Print each campaign ───────────────────────────────────
def print_campaign(c, idx):
    status_icon = "✅" if c["status"] == "ACTIVE" else ("⏸️" if "PAUSED" in c["status"] else "⏳")
    print(f"\n  [{idx}] {status_icon} {c['name']}")
    print(f"       Status    : {c['status']}")
    print(f"       Spend     : ${c['spend']:,.2f}   |  Budget: {'$'+str(c['daily_budget'])+'/day' if c['daily_budget'] else ('$'+str(c['lifetime_budget'])+' lifetime' if c['lifetime_budget'] else 'N/A')}")
    print(f"       Impressions: {c['impressions']:,}  |  Reach: {c['reach']:,}  |  Freq: {c['freq']:.1f}x")
    print(f"       Clicks    : {c['clicks']:,}     |  CTR: {c['ctr']:.2f}%  |  CPC: ${c['cpc']:.2f}")
    print(f"       Purchases : {c['purchases']}         |  Revenue: ${c['purchase_value']:,.2f}")
    print(f"       ROAS      : {c['roas']}x       |  CPA: {'$'+str(c['cpa']) if c['cpa'] else 'N/A'}  |  Conv Rate: {c['conv_rate']:.2f}%")
    print(f"       ATC       : {c['atc']}           |  View Content: {c['vc']}")
    if c["issues"]:
        print(f"       ── ISSUES ──")
        for iss in c["issues"]:
            print(f"         {iss}")
    if c["positives"]:
        print(f"       ── STRENGTHS ──")
        for pos in c["positives"]:
            print(f"         {pos}")

print(f"\n{'─'*80}")
print(f"  ❌ UNDERPERFORMING CAMPAIGNS (sorted worst → best)")
print(f"{'─'*80}")
for i, c in enumerate(bad, 1):
    print_campaign(c, i)

print(f"\n{'─'*80}")
print(f"  ✅ HEALTHY / PERFORMING CAMPAIGNS")
print(f"{'─'*80}")
for i, c in enumerate(good, 1):
    print_campaign(c, i)

# ── 5. Global totals ───────────────────────────────────────
total_spend   = sum(c["spend"] for c in campaigns)
total_rev     = sum(c["purchase_value"] for c in campaigns)
total_pur     = sum(c["purchases"] for c in campaigns)
total_imp     = sum(c["impressions"] for c in campaigns)
total_clicks  = sum(c["clicks"] for c in campaigns)
overall_roas  = round(total_rev / total_spend, 2) if total_spend else 0
overall_cpa   = round(total_spend / total_pur, 2) if total_pur else 0
overall_ctr   = round(total_clicks / total_imp * 100, 2) if total_imp else 0
wasted_spend  = sum(c["spend"] for c in campaigns if c["purchases"] == 0)

print(f"\n{'='*80}")
print(f"  ACCOUNT-LEVEL SUMMARY")
print(f"{'='*80}")
print(f"  Total Spend       : ${total_spend:,.2f}")
print(f"  Total Revenue     : ${total_rev:,.2f}")
print(f"  Total Purchases   : {total_pur}")
print(f"  Overall ROAS      : {overall_roas}x")
print(f"  Overall CPA       : ${overall_cpa}")
print(f"  Overall CTR       : {overall_ctr}%")
print(f"  Total Impressions : {total_imp:,}")
print(f"  Total Clicks      : {total_clicks:,}")
print(f"  Wasted Spend (0 purchases) : ${wasted_spend:,.2f}  ({round(wasted_spend/total_spend*100,1) if total_spend else 0}% of budget)")

# ── 6. Issue frequency summary ─────────────────────────────
print(f"\n{'='*80}")
print(f"  ISSUE FREQUENCY ACROSS ALL CAMPAIGNS")
print(f"{'='*80}")
issue_freq = {}
for c in campaigns:
    for iss in c["issues"]:
        key = iss.split("(")[0].strip()
        issue_freq[key] = issue_freq.get(key, 0) + 1

for issue, count in sorted(issue_freq.items(), key=lambda x: -x[1]):
    print(f"  {issue:<45} : {count} campaign(s)")

print(f"\n{'='*80}")
print("  AUDIT COMPLETE")
print(f"{'='*80}\n")
