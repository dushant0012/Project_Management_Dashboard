"""
GMC Product Error Extractor
============================
Extracts ALL product errors from your Google Merchant Center
and saves them to an Excel file.

Token auto-regeneration:
  If your token.json is expired/revoked and can't be refreshed,
  the script automatically launches a new OAuth2 consent flow
  using your client_secret.json to generate a fresh token.

Setup:
  pip install google-api-python-client google-auth google-auth-oauthlib openpyxl

Usage:
  1. Put your token.json AND client_secret.json in the same folder as this script
  2. Set your Merchant ID below (line 27)
  3. Run:  python gmc_extract_errors.py
"""

import json
import os
from datetime import datetime, timezone

# ╔══════════════════════════════════════════════════════════════╗
# ║  👇 PUT YOUR MERCHANT ID HERE                               ║
# ╚══════════════════════════════════════════════════════════════╝
MERCHANT_ID = "7415956"   # <-- Replace with your GMC Merchant ID (e.g. "123456789")

# ╔══════════════════════════════════════════════════════════════╗
# ║  👇 PATH TO YOUR token.json                                 ║
# ╚══════════════════════════════════════════════════════════════╝
TOKEN_PATH = "token.json"               # <-- Update path if token.json is in a different folder

# ╔══════════════════════════════════════════════════════════════╗
# ║  👇 PATH TO YOUR client_secret.json (for token regeneration)║
# ╚══════════════════════════════════════════════════════════════╝
CLIENT_SECRET_PATH = "client_secret.json"  # <-- Also accepts "credentials.json"


# ── Don't change anything below this line ──────────────────────

from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import InstalledAppFlow
from googleapiclient.discovery import build
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter

SCOPES = ["https://www.googleapis.com/auth/content"]


# ─── Authentication ────────────────────────────────────────────

def authenticate(token_path: str, client_secret_path: str = None):
    """
    Authenticate with Google using OAuth2 token.json.

    Flow:
      1. Load token.json → if valid, use it.
      2. If access token expired but refresh_token exists → auto-refresh.
      3. If refresh fails (token revoked/expired) → re-run the full OAuth2
         consent flow using client_secret.json to get a brand-new token.
      4. Save the new/refreshed token back to token.json.
    """
    creds = None

    # ── Step 1: Try loading existing token ──────────────────────
    if os.path.exists(token_path):
        try:
            creds = Credentials.from_authorized_user_file(token_path, SCOPES)
            print(f"📄 Loaded existing token from {token_path}")
        except Exception as e:
            print(f"⚠️  Could not parse {token_path}: {e}")
            creds = None

    # ── Step 2: Refresh if expired ──────────────────────────────
    if creds and creds.expired and creds.refresh_token:
        try:
            print("🔄 Token expired — attempting refresh...")
            creds.refresh(Request())
            with open(token_path, "w") as f:
                f.write(creds.to_json())
            print("✅ Token refreshed and saved back to token.json")
        except Exception as e:
            print(f"⚠️  Refresh failed: {e}")
            creds = None  # Fall through to full re-auth

    # ── Step 3: Full re-auth if token is still invalid ──────────
    if not creds or not creds.valid:
        # Try to locate a client secret file
        secret_path = client_secret_path
        if not secret_path or not os.path.exists(secret_path):
            token_dir = os.path.dirname(os.path.abspath(token_path))
            for candidate in ["client_secret.json", "credentials.json", "client_secrets.json"]:
                candidate_full = os.path.join(token_dir, candidate)
                if os.path.exists(candidate_full):
                    secret_path = candidate_full
                    print(f"🔍 Found client secret: {candidate_full}")
                    break

        if not secret_path or not os.path.exists(secret_path):
            print("❌ Token is invalid and no client_secret.json found for regeneration.")
            print("   Place your client_secret.json in the same folder as this script,")
            print("   or update CLIENT_SECRET_PATH at the top of this file.")
            exit(1)

        print("🔑 Launching OAuth2 consent flow to generate a new token...")
        print("   A browser window will open. Log in and grant access.\n")

        flow = InstalledAppFlow.from_client_secrets_file(secret_path, SCOPES)
        # Try launching a local server; fall back to console if headless
        try:
            creds = flow.run_local_server(port=0)
        except Exception:
            creds = flow.run_console()

        # Save the brand-new token
        with open(token_path, "w") as f:
            f.write(creds.to_json())
        print(f"✅ New token generated and saved to {token_path}")

    service = build("content", "v2.1", credentials=creds)
    print("🔑 Authenticated successfully!")
    return service


# ─── Fetch Products ────────────────────────────────────────────

def fetch_all_product_statuses(service, merchant_id: str) -> list:
    """Fetch ALL product statuses from GMC (handles pagination, retries, and checkpointing)."""
    import time
    import json
    import os
    
    checkpoint_file = f"gmc_checkpoint_{merchant_id}_updated.json"
    
    all_statuses = []
    page = 0
    page_token = None
    
    if os.path.exists(checkpoint_file):
        try:
            with open(checkpoint_file, "r") as f:
                data = json.load(f)
                all_statuses = data.get("statuses", [])
                page_token = data.get("lastPageToken")
                page = data.get("page", 0)
                print(f"📂 Resuming from checkpoint: {len(all_statuses)} products already fetched")
        except Exception as e:
            print(f"⚠️  Could not load checkpoint: {e}")

    request = service.productstatuses().list(
        merchantId=merchant_id, maxResults=250, pageToken=page_token
    )

    while request is not None:
        page += 1
        
        # Robust network retry loop for massive catalogs
        retries = 0
        max_retries = 5
        response = None
        
        while retries < max_retries:
            try:
                response = request.execute()
                break
            except Exception as e:
                retries += 1
                error_msg = str(e).splitlines()[-1] if str(e) else type(e).__name__
                print(f"   ⚠️ Network timeout on page {page} ({error_msg}). Retrying {retries}/{max_retries}...")
                time.sleep(3 * retries)
                if retries == max_retries:
                    print("❌ Maximum retries reached. Aborting fetch.")
                    raise

        resources = response.get("resources", [])
        all_statuses.extend(resources)
        print(f"   📦 Page {page}: fetched {len(resources)} products (total: {len(all_statuses)})")
        
        request = service.productstatuses().list_next(request, response)
        next_page_token = response.get("nextPageToken")
        
        # Save checkpoint every 10 pages or if it's the last page
        if page % 10 == 0 or request is None:
            # ATOMIC SAVE: Write to a .tmp file first, then safely rename.
            # This guarantees the checkpoint file is NEVER corrupted if your IDE crashes mid-save!
            tmp_checkpoint = checkpoint_file + ".tmp"
            with open(tmp_checkpoint, "w") as f:
                json.dump({"statuses": all_statuses, "lastPageToken": next_page_token, "page": page}, f)
            os.replace(tmp_checkpoint, checkpoint_file)

    # Clean up checkpoint on complete success
    if os.path.exists(checkpoint_file):
        os.remove(checkpoint_file)

    return all_statuses


# ─── Extract Errors ────────────────────────────────────────────

def extract_errors(statuses: list, merchant_id: str) -> dict:
    """Parse product statuses into a structured error report."""
    products_with_issues = []
    severity_counts = {"error": 0, "warning": 0, "info": 0}
    total_products = len(statuses)
    error_type_summary = {}

    for status in statuses:
        product_id = status.get("productId", "unknown")
        title = status.get("title", "Untitled")
        link = status.get("link", "")
        issues = status.get("itemLevelIssues", [])

        if not issues:
            continue

        product_issues = []
        for issue in issues:
            severity = (issue.get("severity") or "info").lower()
            code = issue.get("code", "unknown")
            description = issue.get("description", "")
            detail = issue.get("detail", "")
            documentation = issue.get("documentation", "")
            servability = issue.get("servability", "")
            destination = issue.get("destination", "")
            resolution = issue.get("resolution", "")

            severity_counts[severity] = severity_counts.get(severity, 0) + 1

            if code not in error_type_summary:
                error_type_summary[code] = {
                    "code": code,
                    "description": description,
                    "severity": severity,
                    "count": 0,
                    "documentation": documentation,
                }
            error_type_summary[code]["count"] += 1

            product_issues.append({
                "code": code,
                "severity": severity,
                "description": description,
                "detail": detail,
                "documentation": documentation,
                "servability": servability,
                "destination": destination,
                "resolution": resolution,
            })

        severity_order = {"error": 0, "warning": 1, "info": 2}
        product_issues.sort(key=lambda x: severity_order.get(x["severity"], 3))

        products_with_issues.append({
            "productId": product_id,
            "title": title,
            "link": link,
            "issueCount": len(product_issues),
            "issues": product_issues,
        })

    products_with_issues.sort(key=lambda x: x["issueCount"], reverse=True)
    sorted_error_types = sorted(
        error_type_summary.values(), key=lambda x: x["count"], reverse=True
    )

    return {
        "extractedAt": datetime.now(timezone.utc).isoformat(),
        "merchantId": merchant_id,
        "summary": {
            "totalProducts": total_products,
            "productsWithIssues": len(products_with_issues),
            "productsClean": total_products - len(products_with_issues),
            "severityCounts": severity_counts,
            "totalIssues": sum(severity_counts.values()),
        },
        "errorTypes": sorted_error_types,
        "products": products_with_issues,
    }


# ─── Save to Excel ─────────────────────────────────────────────

HEADER_FONT = Font(bold=True, color="FFFFFF", size=11)
HEADER_FILL = PatternFill(start_color="2C3E50", end_color="2C3E50", fill_type="solid")
ERROR_FILL = PatternFill(start_color="FADBD8", end_color="FADBD8", fill_type="solid")
WARNING_FILL = PatternFill(start_color="FEF9E7", end_color="FEF9E7", fill_type="solid")
INFO_FILL = PatternFill(start_color="D6EAF8", end_color="D6EAF8", fill_type="solid")
THIN_BORDER = Border(
    left=Side(style="thin"), right=Side(style="thin"),
    top=Side(style="thin"), bottom=Side(style="thin"),
)
SEVERITY_FILLS = {"error": ERROR_FILL, "warning": WARNING_FILL, "info": INFO_FILL}


def style_header(ws, cols):
    for c in range(1, cols + 1):
        cell = ws.cell(row=1, column=c)
        cell.font = HEADER_FONT
        cell.fill = HEADER_FILL
        cell.alignment = Alignment(horizontal="center", vertical="center")
        cell.border = THIN_BORDER


def auto_width(ws):
    for col_cells in ws.columns:
        mx = max((len(str(c.value or "")) for c in col_cells), default=10)
        ws.column_dimensions[get_column_letter(col_cells[0].column)].width = min(mx + 4, 50)


def save_to_excel(report: dict, path: str) -> str:
    """Save report to a styled Excel workbook with 3 sheets."""
    wb = Workbook()
    s = report["summary"]

    # ── Sheet 1: Summary ────────────────────────────────────────
    ws = wb.active
    ws.title = "Summary"
    rows = [
        ["GMC Product Error Report"], [],
        ["Extracted At", report["extractedAt"]],
        ["Merchant ID", report["merchantId"]], [],
        ["Metric", "Value"],
        ["Total Products", s["totalProducts"]],
        ["Products with Issues", s["productsWithIssues"]],
        ["Clean Products", s["productsClean"]],
        ["Total Issues", s["totalIssues"]], [],
        ["Severity", "Count"],
        ["🔴 Errors", s["severityCounts"].get("error", 0)],
        ["🟡 Warnings", s["severityCounts"].get("warning", 0)],
        ["🔵 Info", s["severityCounts"].get("info", 0)],
    ]
    for row in rows:
        ws.append(row)
    ws.cell(row=1, column=1).font = Font(bold=True, size=16, color="2C3E50")
    ws.merge_cells("A1:B1")
    for r in [6, 12]:
        for c in [1, 2]:
            cell = ws.cell(row=r, column=c)
            cell.font = HEADER_FONT
            cell.fill = HEADER_FILL
            cell.border = THIN_BORDER
    ws.cell(row=13, column=1).fill = ERROR_FILL
    ws.cell(row=13, column=2).fill = ERROR_FILL
    ws.cell(row=14, column=1).fill = WARNING_FILL
    ws.cell(row=14, column=2).fill = WARNING_FILL
    ws.cell(row=15, column=1).fill = INFO_FILL
    ws.cell(row=15, column=2).fill = INFO_FILL
    auto_width(ws)

    # ── Sheet 2: Error Types ────────────────────────────────────
    ws2 = wb.create_sheet("Error Types")
    h2 = ["Error Code", "Description", "Severity", "Affected Products", "Documentation"]
    ws2.append(h2)
    style_header(ws2, len(h2))
    for i, et in enumerate(report["errorTypes"], start=2):
        ws2.append([et["code"], et["description"], et["severity"].upper(), et["count"], et["documentation"]])
        fill = SEVERITY_FILLS.get(et["severity"])
        if fill:
            for c in range(1, len(h2) + 1):
                ws2.cell(row=i, column=c).fill = fill
                ws2.cell(row=i, column=c).border = THIN_BORDER
    auto_width(ws2)

    # ── Sheet 3: Product Issues (flat table) ────────────────────
    ws3 = wb.create_sheet("Product Issues")
    h3 = [
        "Product ID", "Title", "Link", "# Issues",
        "Issue Code", "Severity", "Description", "Detail",
        "Servability", "Destination", "Resolution", "Documentation",
    ]
    ws3.append(h3)
    style_header(ws3, len(h3))
    row_num = 2
    for product in report["products"]:
        for issue in product["issues"]:
            ws3.append([
                product["productId"], product["title"], product["link"], product["issueCount"],
                issue["code"], issue["severity"].upper(), issue["description"], issue["detail"],
                issue["servability"], issue["destination"], issue["resolution"], issue["documentation"],
            ])
            fill = SEVERITY_FILLS.get(issue["severity"])
            if fill:
                for c in range(1, len(h3) + 1):
                    ws3.cell(row=row_num, column=c).fill = fill
                    ws3.cell(row=row_num, column=c).border = THIN_BORDER
            row_num += 1
    auto_width(ws3)
    ws3.auto_filter.ref = ws3.dimensions

    wb.save(path)
    return path


# ─── MAIN ──────────────────────────────────────────────────────

def main():
    # Validate config
    if MERCHANT_ID == "YOUR_MERCHANT_ID_HERE" or not MERCHANT_ID:
        print("❌ You forgot to set your Merchant ID!")
        print("   Open this file and replace YOUR_MERCHANT_ID_HERE on line 27")
        print('   Example: MERCHANT_ID = "123456789"')
        exit(1)

    print(f"🚀 GMC Product Error Extractor")
    print(f"   Merchant ID: {MERCHANT_ID}")
    print(f"   Token: {TOKEN_PATH}")
    print(f"   Client Secret: {CLIENT_SECRET_PATH}\n")

    # Step 1: Authenticate (with auto-regeneration)
    service = authenticate(TOKEN_PATH, CLIENT_SECRET_PATH)

    # Step 2: Fetch all products
    print(f"\n📡 Fetching product statuses from Merchant Center...")
    statuses = fetch_all_product_statuses(service, MERCHANT_ID)
    print(f"\n   ✅ Found {len(statuses)} total products")

    if not statuses:
        print("\n⚠️  No products found! Check your Merchant ID is correct.")
        exit(1)

    # Step 3: Extract errors
    print(f"\n🔍 Analyzing product issues...")
    report = extract_errors(statuses, MERCHANT_ID)

    # Step 4: Save to Excel
    xlsx_path = f"gmc_errors_{MERCHANT_ID}.xlsx"
    save_to_excel(report, xlsx_path)

    # Step 5: Save to JSON (for frontend)
    json_path = f"gmc_errors_{MERCHANT_ID}.json"
    with open(json_path, "w") as f:
        json.dump(report, f, indent=2)

    # Print summary
    s = report["summary"]
    print(f"\n{'='*55}")
    print(f"  📊 RESULTS")
    print(f"{'='*55}")
    print(f"  Total Products:         {s['totalProducts']}")
    print(f"  Products with Issues:   {s['productsWithIssues']}")
    print(f"  Clean Products:         {s['productsClean']}")
    print(f"  ──────────────────────────────")
    print(f"  🔴 Errors:    {s['severityCounts'].get('error', 0)}")
    print(f"  🟡 Warnings:  {s['severityCounts'].get('warning', 0)}")
    print(f"  🔵 Info:      {s['severityCounts'].get('info', 0)}")
    print(f"{'='*55}")

    if report["errorTypes"]:
        print(f"\n  Top Error Types:")
        for et in report["errorTypes"][:10]:
            print(f"    [{et['severity'].upper():>7}] {et['code']}: {et['count']} products")
            print(f"             {et['description']}")

    print(f"\n✅ Excel saved:  {xlsx_path}")
    print(f"✅ JSON saved:   {json_path}")
    print(f"\n   Use the JSON for your frontend!")
    print(f"   Open the Excel to review the errors visually!")


if __name__ == "__main__":
    main()
