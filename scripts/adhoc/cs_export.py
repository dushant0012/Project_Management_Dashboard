"""
cs_export.py
============
Fetches LIVE ticket data directly from the Freshdesk v2 API (last 30 days).
Analyzes every ticket for:
  - First response time (hours)
  - Resolution/close time (hours)
  - Return policy compliance (7-day rule)
  - Ticket closing compliance (48-hour SLA rule)


  
Exports a styled multi-tab Excel workbook:
  Tab 1 – SLA VIOLATIONS        (tickets violating 48-hour close SLA)
  Tab 2 – RETURN POLICY AUDIT   (returns tickets & 7-day compliance status)
  Tab 3 – ALL TICKETS           (every ticket with complete metrics)
  Tab 4 – AGENT PERFORMANCE     (performance metrics aggregated by agent)
"""

import sys, os
REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))  # repo root (scripts live in scripts/adhoc/)
import json
import time
import requests
from datetime import datetime, timezone, timedelta

sys.path.append(os.path.join(REPO_ROOT, "backend"))
os.environ["PROJECT_ROOT"] = REPO_ROOT

from config import settings

import openpyxl
from openpyxl.styles import (
    Font, PatternFill, Alignment, Border, Side
)
from openpyxl.utils import get_column_letter

# ═══════════════════════════════════════════════════════════════
#  CONFIG & DATE WINDOW
# ═══════════════════════════════════════════════════════════════
today = datetime.now(timezone.utc)
END = today.date().isoformat()
START = (today - timedelta(days=29)).date().isoformat()

# Format date for Freshdesk API updated_since parameter
SINCE_ISO = f"{START}T00:00:00Z"

OUTPUT_FILE = os.path.join(REPO_ROOT, f"Ticket_Audit_{START}_to_{END}.xlsx")

# SLA Rules in Seconds
SLA_CLOSE_SECS = 48 * 3600          # 48 hours closing limit
SLA_RETURN_SECS = 7 * 24 * 3600      # 7 days return policy limit

# ═══════════════════════════════════════════════════════════════
#  COLOUR PALETTE
# ═══════════════════════════════════════════════════════════════
C = {
    "header_dark":  "1A1F36",   # deep navy
    "header_light": "FFFFFF",
    "tab_red":      "DC3545",
    "tab_green":    "198754",
    "tab_blue":     "0D6EFD",
    "tab_purple":   "6F42C1",

    # Fills
    "fill_red":     "FFE5E5",   # SLA breached
    "fill_green":   "E8F5E9",   # Complied / Healthy
    "fill_amber":   "FFF8E1",   # Open / Pending warning
    "fill_gray":    "F5F5F5",   # Neutral / N/A
    "fill_white":   "FFFFFF"
}

def _border():
    thin = Side(style="thin", color="D0D0D0")
    return Border(left=thin, right=thin, top=thin, bottom=thin)

def _align(h="left", v="center", wrap=False):
    return Alignment(horizontal=h, vertical=v, wrap_text=wrap)

def _font(bold=False, color="000000", size=10):
    return Font(bold=bold, color=color, size=size, name="Calibri")


# ═══════════════════════════════════════════════════════════════
#  API HELPERS
# ═══════════════════════════════════════════════════════════════
def fetch_agents(domain, auth):
    print("⏳  Fetching agents from Freshdesk …")
    agent_map = {}
    page = 1
    while True:
        url = f"{domain}/api/v2/agents"
        params = {"per_page": 100, "page": page}
        resp = requests.get(url, auth=auth, params=params, timeout=30)
        resp.raise_for_status()
        data = resp.json()
        if not data:
            break
        for a in data:
            contact = a.get("contact") or {}
            agent_map[a["id"]] = contact.get("name") or "Agent"
        if len(data) < 100:
            break
        page += 1
    print(f"✅  Found {len(agent_map)} agents")
    return agent_map

def fetch_groups(domain, auth):
    print("⏳  Fetching groups from Freshdesk …")
    group_map = {}
    resp = requests.get(f"{domain}/api/v2/groups", auth=auth, timeout=30)
    resp.raise_for_status()
    data = resp.json()
    for g in data:
        group_map[g["id"]] = g["name"]
    print(f"✅  Found {len(group_map)} groups")
    return group_map

def fetch_all_tickets(domain, auth, since_iso):
    tickets_list = []
    page = 1
    while True:
        print(f"⏳  Fetching page {page} of tickets from Freshdesk …")
        url = f"{domain}/api/v2/tickets"
        params = {
            "updated_since": since_iso,
            "include": "requester,stats,description",
            "per_page": 100,
            "page": page
        }
        resp = requests.get(url, auth=auth, params=params, timeout=30)
        if resp.status_code == 429:
            retry_after = int(resp.headers.get("Retry-After", 5))
            print(f"⚠️  Rate limited. Sleeping for {retry_after} seconds …")
            time.sleep(retry_after)
            continue
        resp.raise_for_status()
        data = resp.json()
        if not data:
            break
        tickets_list.extend(data)
        print(f"   ↳ Got {len(data)} tickets")
        if len(data) < 100:
            break
        page += 1
    return tickets_list


# ═══════════════════════════════════════════════════════════════
#  STEP 1 — FETCH & PROCESS TICKETS FROM API DIRECTLY
# ═══════════════════════════════════════════════════════════════
print(f"\n{'='*70}")
print(f"  CUSTOMER SERVICE LIVE TICKET AUDIT  |  {START}  →  {END}")
print(f"{'='*70}\n")

domain = settings.FRESHDESK_DOMAIN or os.getenv("FRESHDESK_DOMAIN")
if not domain:
    print("💡  Freshdesk domain not found in backend configuration.")
    domain = input("🔑  Enter your Freshdesk Domain (e.g. company.freshdesk.com): ").strip()
if not domain:
    print("❌  Error: Freshdesk Domain is required.")
    sys.exit(1)

if not domain.startswith("https://") and not domain.startswith("http://"):
    domain = f"https://{domain}"

api_key = settings.FRESHDESK_API_KEY or os.getenv("FRESHDESK_API_KEY")
if not api_key:
    print("💡  Freshdesk API key not found in backend configuration.")
    api_key = input("🔑  Enter your Freshdesk API Key: ").strip()
if not api_key:
    print("❌  Error: Freshdesk API Key is required.")
    sys.exit(1)

auth = (api_key, "X")

agent_map = fetch_agents(domain, auth)
group_map = fetch_groups(domain, auth)
raw_tickets = fetch_all_tickets(domain, auth, SINCE_ISO)

print(f"\n✅  Successfully downloaded {len(raw_tickets)} live tickets")
print("⏳  Processing SLA compliance metrics …")

tickets = []

for t in raw_tickets:
    ticket_id = t["id"]
    subject = t.get("subject") or ""
    created_str = t.get("created_at")
    
    stats = t.get("stats") or {}
    first_resp_str = stats.get("first_responded_at")
    resolved_str = stats.get("resolved_at")
    closed_str = stats.get("closed_at")
    
    status = t.get("status", 2)
    status_lbl = {2: "Open", 3: "Pending", 4: "Resolved", 5: "Closed", 6: "Waiting"}.get(status, f"Status-{status}")
    priority = t.get("priority", 1)
    priority_lbl = {4: "Urgent", 3: "High", 2: "Medium", 1: "Low"}.get(priority, "Low")
    
    responder_id = t.get("responder_id") or t.get("agent_id")
    agent_name = agent_map.get(responder_id) if responder_id else "Unassigned"
    
    gid = t.get("group_id")
    group_name = group_map.get(gid) if gid else "Unassigned"
    
    requester = t.get("requester") or {}
    customer_email = requester.get("email") or t.get("email") or "Unknown"

    tags = t.get("tags") or []

    # Calculate SLA Response Seconds
    first_resp_secs = None
    if first_resp_str and created_str:
        try:
            s = datetime.fromisoformat(created_str.replace("Z", "+00:00"))
            e = datetime.fromisoformat(first_resp_str.replace("Z", "+00:00"))
            first_resp_secs = int((e - s).total_seconds())
        except Exception:
            pass

    # Determine Close SLA Compliance (48-hour close rule)
    is_solved = status in (4, 5)
    resolved_at_str = resolved_str or closed_str
    
    parsed_created = None
    if created_str:
        try:
            parsed_created = datetime.fromisoformat(created_str.replace("Z", "+00:00"))
        except Exception:
            pass

    # Resolution/closing duration calculation
    close_duration = None
    if resolved_at_str and created_str:
        try:
            s = datetime.fromisoformat(created_str.replace("Z", "+00:00"))
            e = datetime.fromisoformat(resolved_at_str.replace("Z", "+00:00"))
            close_duration = int((e - s).total_seconds())
        except Exception:
            pass
    
    # If not resolved yet, check time elapsed since creation
    if close_duration is None and parsed_created:
        close_duration = int((today - parsed_created).total_seconds())

    sla_violated = False
    if close_duration is not None:
        if close_duration > SLA_CLOSE_SECS:
            sla_violated = True

    # ── Return Policy Compliance (7-day rule) ───────────────────
    # Determine if return-related
    subj_lower = subject.lower()
    tag_lower = [tg.lower() for tg in tags]
    
    is_return_ticket = (
        "return" in subj_lower or
        "refund" in subj_lower or
        "exchange" in subj_lower or
        "chargeback" in subj_lower or
        any("return" in tg or "refund" in tg or "exchange" in tg for tg in tag_lower)
    )

    return_policy_breached = False
    if is_return_ticket and close_duration is not None:
        if close_duration > SLA_RETURN_SECS:
            return_policy_breached = True

    # Convert metrics to hours
    first_resp_hrs = round(first_resp_secs / 3600.0, 2) if first_resp_secs is not None else None
    resolution_hrs = round(close_duration / 3600.0, 2) if close_duration is not None else 0.0

    tickets.append({
        "id": ticket_id,
        "subject": subject,
        "status": status_lbl,
        "is_solved": is_solved,
        "priority": priority_lbl,
        "agent": agent_name,
        "group": group_name,
        "customer_email": customer_email,
        "created_at": created_str,
        "first_responded_at": first_resp_str,
        "resolved_at": resolved_at_str,
        "first_response_hrs": first_resp_hrs,
        "resolution_hrs": resolution_hrs,
        "close_duration_secs": close_duration or 0,
        "sla_violated": sla_violated,
        "is_return_ticket": is_return_ticket,
        "return_policy_breached": return_policy_breached,
    })

# Pre-filter lists for the combined issues worksheet
combined_issues = []
for t in tickets:
    is_sla = t["sla_violated"]
    is_ret = t["is_return_ticket"] and t["return_policy_breached"]
    if is_sla or is_ret:
        # Determine status text for separate columns
        t["sla_status"] = "SLA BREACHED" if is_sla else "SLA COMPLIANT"
        t["return_status"] = "OVER SLA (7+ days)" if is_ret else ("COMPLIANT" if t["is_return_ticket"] else "N/A")
        combined_issues.append(t)

combined_issues.sort(key=lambda x: -x["close_duration_secs"])

# KPI Calculations
total_audited = len(tickets)
sla_breaches = sum(1 for t in tickets if t["sla_violated"])
return_breaches = sum(1 for t in tickets if t["return_policy_breached"])
both_breaches = sum(1 for t in tickets if t["sla_violated"] and t["return_policy_breached"])
total_issues = len(combined_issues)


# ═══════════════════════════════════════════════════════════════
#  STEP 2 — GENERATE EXCEL WORKBOOK
# ═══════════════════════════════════════════════════════════════
wb = openpyxl.Workbook()

# Sheet Helper Functions
def write_header(ws, row_num, headers, bg_color="1A1F36", fg_color="FFFFFF", height=22):
    ws.row_dimensions[row_num].height = height
    for col, h in enumerate(headers, 1):
        cell = ws.cell(row=row_num, column=col, value=h)
        cell.font      = Font(bold=True, color=fg_color, size=10, name="Calibri")
        cell.fill      = PatternFill("solid", fgColor=bg_color)
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.border    = _border()

def write_title(ws, text, row=1, color="1A1F36", cols_count=12):
    ws.merge_cells(f"A{row}:{get_column_letter(cols_count)}{row}")
    cell = ws.cell(row=row, column=1, value=text)
    cell.font      = Font(bold=True, color="FFFFFF", size=13, name="Calibri")
    cell.fill      = PatternFill("solid", fgColor=color)
    cell.alignment = Alignment(horizontal="center", vertical="center")
    ws.row_dimensions[row].height = 28

def write_subtitle(ws, text, row=2, cols_count=12):
    ws.merge_cells(f"A{row}:{get_column_letter(cols_count)}{row}")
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

# ── TAB 1: SUMMARY ───────────────────────────────────────────
ws_summary = wb.active
ws_summary.title = "SUMMARY"
ws_summary.sheet_properties.tabColor = C["tab_blue"].replace("#","")

write_title(ws_summary, "Customer Service Ticket Audit Summary", row=1, color="1A1F36", cols_count=3)
write_subtitle(ws_summary, f"Executive KPI counts and audit metrics for the period {START} to {END}.", row=2, cols_count=3)

SUMMARY_HEADERS = ["Metric", "Ticket Count", "Share of Total"]
ws_summary.row_dimensions[3].height = 8  # Spacer
write_header(ws_summary, 4, SUMMARY_HEADERS, bg_color="1A1F36")

def _pct_str(part, total):
    return f"{round(part / total * 100, 1)}%" if total else "0.0%"

summary_rows = [
    ("Total Tickets Audited", total_audited, "100.0%"),
    ("Total Tickets with Issues", total_issues, _pct_str(total_issues, total_audited)),
    ("SLA Breaches (Exceeded 48h Close)", sla_breaches, _pct_str(sla_breaches, total_audited)),
    ("Return Policy Breaches (Exceeded 7d Close)", return_breaches, _pct_str(return_breaches, total_audited)),
    ("Tickets with Both SLA & Return Breaches", both_breaches, _pct_str(both_breaches, total_audited))
]

for idx, (metric, count, share) in enumerate(summary_rows, 5):
    ws_summary.row_dimensions[idx].height = 20
    ws_summary.cell(row=idx, column=1, value=metric).font = _font(bold=(idx == 6))
    ws_summary.cell(row=idx, column=2, value=count).font = _font()
    ws_summary.cell(row=idx, column=3, value=share).font = _font()
    
    # Border & Alignments
    for col in range(1, 4):
        cell = ws_summary.cell(row=idx, column=col)
        cell.border = _border()
        cell.alignment = _align(h="right" if col in (2, 3) else "left")
        if idx == 6:
            cell.fill = PatternFill("solid", fgColor=C["fill_red"])
        elif idx in (7, 8, 9) and count > 0:
            cell.fill = PatternFill("solid", fgColor=C["fill_amber"])

auto_width(ws_summary)
ws_summary.column_dimensions["A"].width = 38
ws_summary.column_dimensions["B"].width = 15
ws_summary.column_dimensions["C"].width = 15


# ── TAB 2: TICKET ISSUES ─────────────────────────────────────
ws_issues = wb.create_sheet("TICKET ISSUES")
ws_issues.sheet_properties.tabColor = C["tab_red"].replace("#","")

write_title(ws_issues, "Customer Service Ticket Issues Audit Log", row=1, color="7F0000", cols_count=12)
write_subtitle(ws_issues, f"Listing {len(combined_issues)} tickets breaching the 48-hour close SLA or 7-day return policy resolution limit.", row=2, cols_count=12)

HEADERS = [
    "Ticket ID", "Subject", "Status", "Priority", "Assigned Agent", "Customer Email",
    "Opened At", "Resolved/Closed At", "Duration (Hours)", "Duration (Days)", "SLA Status", "Return Status"
]
ws_issues.row_dimensions[3].height = 8  # Spacer
write_header(ws_issues, 4, HEADERS, bg_color="7F0000")
ws_issues.freeze_panes = "A5"

for i, t in enumerate(combined_issues):
    r = 5 + i
    
    # Styling color based on issue type
    if t["sla_status"] == "SLA BREACHED":
        fill_hex = C["fill_red"]
    else:
        fill_hex = C["fill_amber"]
        
    fill = PatternFill("solid", fgColor=fill_hex)
    days_val = round(t["resolution_hrs"] / 24.0, 1)
    
    row_vals = [
        t["id"], t["subject"], t["status"], t["priority"], t["agent"],
        t["customer_email"], t["created_at"], t["resolved_at"] or "Still Open",
        t["resolution_hrs"], days_val, t["sla_status"], t["return_status"]
    ]
    for col, val in enumerate(row_vals, 1):
        cell = ws_issues.cell(row=r, column=col, value=val)
        cell.fill      = fill
        cell.border    = _border()
        cell.alignment = _align(h="right" if col in (1, 9, 10) else ("center" if col in (11, 12) else "left"), wrap=True)
        cell.font      = _font(size=9, bold=(col in (11, 12)))
    ws_issues.row_dimensions[r].height = 18

auto_width(ws_issues)
ws_issues.column_dimensions["A"].width = 12
ws_issues.column_dimensions["B"].width = 40
ws_issues.column_dimensions["F"].width = 28
ws_issues.column_dimensions["K"].width = 18
ws_issues.column_dimensions["L"].width = 22


# ═══════════════════════════════════════════════════════════════
#  SAVE EXCEL WORKBOOK
# ═══════════════════════════════════════════════════════════════
try:
    wb.save(OUTPUT_FILE)
    print(f"\n{'='*70}")
    print(f"  ✅  EXCEL EXPORTED SUCCESSFULLY")
    print(f"  📁  {OUTPUT_FILE}")
    print(f"{'='*70}")
    print(f"\n  Tabs created:")
    print(f"    SUMMARY                  — KPI counts and ticket metrics")
    print(f"    TICKET ISSUES            — {len(combined_issues)} tickets with SLA or return policy breaches")
    print()
except PermissionError:
    print(f"\n{'='*70}")
    print(f"  ❌  EXPORT FAILED: PERMISSION DENIED")
    print(f"  Please close the Excel file if it is open in another program:")
    print(f"  {OUTPUT_FILE}")
    print(f"  Then try running the script again.")
    print(f"{'='*70}")
    sys.exit(1)
