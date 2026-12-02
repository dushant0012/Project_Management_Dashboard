"""
GMC Product Error Extractor
============================
Extracts ALL product errors from your Google Merchant Center
and saves them to an Excel file.

Setup:
  pip install google-api-python-client google-auth google-auth-oauthlib openpyxl

Usage:
  1. Put your token.json in the same folder as this script
  2. Set your Merchant ID below (line 24)
  3. Run:  python gmc_extract_errors.py
"""

import argparse
import json
import os
import time
from datetime import datetime, timezone

# ╔══════════════════════════════════════════════════════════════╗
# ║  👇 PUT YOUR MERCHANT ID HERE                               ║
# ╚══════════════════════════════════════════════════════════════╝
MERCHANT_ID = "7415956"   # <-- Replace with your GMC Merchant ID (e.g. "123456789")

# ╔══════════════════════════════════════════════════════════════╗
# ║  👇 PATH TO YOUR token.json                                 ║
# ╚══════════════════════════════════════════════════════════════╝
TOKEN_PATH = "token.json"               # <-- Update path if token.json is in a different folder


# ── Don't change anything below this line ──────────────────────

from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from googleapiclient.discovery import build
from googleapiclient.errors import HttpError
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter

SCOPES = ["https://www.googleapis.com/auth/content"]
CHECKPOINT_FILE = f"gmc_checkpoint_{MERCHANT_ID}.json"
CHECKPOINT_SAVE_INTERVAL = 1000


# ─── Authentication ────────────────────────────────────────────

def authenticate(token_path: str):
    """Authenticate with Google using OAuth2 token.json."""
    if not os.path.exists(token_path):
        print(f"❌ token.json not found at: {token_path}")
        print(f"   Make sure token.json is in the same folder as this script,")
        print(f"   or update TOKEN_PATH at the top of this file.")
        exit(1)

    creds = Credentials.from_authorized_user_file(token_path, SCOPES)

    # Auto-refresh if expired
    if creds and creds.expired and creds.refresh_token:
        print("🔄 Token expired — refreshing automatically...")
        creds.refresh(Request())
        with open(token_path, "w") as f:
            f.write(creds.to_json())
        print("✅ Token refreshed and saved back to token.json")

    if not creds or not creds.valid:
        print("❌ Token is invalid and couldn't be refreshed.")
        print("   You'll need to regenerate your token.json via the OAuth2 flow.")
        exit(1)

    service = build("content", "v2.1", credentials=creds)
    print("🔑 Authenticated successfully!")
    return service


# ─── Fetch Products ────────────────────────────────────────────

def load_checkpoint(checkpoint_interval: int) -> dict:
    """Load checkpoint data if it exists."""
    if os.path.exists(CHECKPOINT_FILE):
        try:
            with open(CHECKPOINT_FILE, "r") as f:
                data = json.load(f)
                data["statuses"] = data.get("statuses", [])
                data["lastPageToken"] = data.get("lastPageToken")
                data["totalFetched"] = data.get("totalFetched", len(data["statuses"]))
                data["page"] = data.get("page", 0)
                data["nextSaveAt"] = max(data.get("nextSaveAt", checkpoint_interval), checkpoint_interval)
                print(f"📂 Resuming from checkpoint: {len(data['statuses'])} products already fetched")
                return data
        except Exception as e:
            print(f"⚠️  Could not load checkpoint: {e}")
    return {
        "statuses": [],
        "lastPageToken": None,
        "totalFetched": 0,
        "page": 0,
        "lastUpdate": None,
        "nextSaveAt": checkpoint_interval,
    }


def save_checkpoint(data: dict):
    """Save checkpoint to disk."""
    with open(CHECKPOINT_FILE, "w") as f:
        json.dump(data, f, indent=2)


def reset_checkpoint():
    """Remove the existing checkpoint file so the next run starts from page 1."""
    if os.path.exists(CHECKPOINT_FILE):
        os.remove(CHECKPOINT_FILE)
        print(f"♻️  Checkpoint reset: {CHECKPOINT_FILE}")
    else:
        print("ℹ️  No checkpoint file was found to reset.")


def fetch_all_product_statuses(service, merchant_id: str, checkpoint_interval: int) -> list:
    """Fetch ALL product statuses from GMC with retry logic and incremental saving."""
    
    # Load checkpoint for resuming
    checkpoint = load_checkpoint(checkpoint_interval)
    all_statuses = checkpoint["statuses"]
    page_token = checkpoint["lastPageToken"]
    page = checkpoint.get("page", 0)
    next_save_at = checkpoint.get("nextSaveAt", checkpoint_interval)
    
    request = service.productstatuses().list(
        merchantId=merchant_id, maxResults=100, pageToken=page_token
    )
    
    max_retries = 5
    base_delay = 2
    
    while request is not None:
        page += 1
        retry_count = 0
        
        while retry_count < max_retries:
            try:
                response = request.execute()
                resources = response.get("resources", [])
                all_statuses.extend(resources)
                
                page_token = response.get("nextPageToken")
                checkpoint = {
                    "statuses": all_statuses,
                    "lastPageToken": page_token,
                    "totalFetched": len(all_statuses),
                    "page": page,
                    "lastUpdate": datetime.now(timezone.utc).isoformat(),
                    "nextSaveAt": next_save_at,
                }

                # Save checkpoint after every N products or on the final page.
                if len(all_statuses) >= next_save_at or page_token is None:
                    next_save_at = ((len(all_statuses) // checkpoint_interval) + 1) * checkpoint_interval
                    checkpoint["nextSaveAt"] = next_save_at
                    save_checkpoint(checkpoint)
                    print(f"   📦 Page {page}: fetched {len(resources)} products (total: {len(all_statuses)})")
                    print(f"      💾 Checkpoint saved at {len(all_statuses)} products")
                else:
                    print(f"   📦 Page {page}: fetched {len(resources)} products (total: {len(all_statuses)})")
                    print(f"      ⏳ Next checkpoint save at {next_save_at} products")
                
                # Delay to avoid rate limiting
                time.sleep(0.2)
                break  # Success, exit retry loop
                
            except HttpError as e:
                retry_count += 1
                status_code = e.resp.status
                
                if status_code == 500:
                    # Server error - retry with exponential backoff
                    wait_time = base_delay ** retry_count
                    print(f"   ⚠️  HTTP {status_code} on page {page} (Unknown Error) — retry {retry_count}/{max_retries}")
                    print(f"      Waiting {wait_time}s before retry...")
                    time.sleep(wait_time)
                    
                elif status_code == 429:
                    # Rate limited - wait longer
                    wait_time = base_delay ** retry_count * 2
                    print(f"   ⚠️  HTTP {status_code} on page {page} (Rate Limited) — retry {retry_count}/{max_retries}")
                    print(f"      Waiting {wait_time}s before retry...")
                    time.sleep(wait_time)
                    
                else:
                    # Other error - fail immediately
                    print(f"   ❌ HTTP {status_code} on page {page}: {e}")
                    raise
                    
        else:
            # Max retries exceeded
            print(f"\n❌ Failed after {max_retries} retries on page {page}")
            print(f"✅ Successfully fetched {len(all_statuses)} products before failure")
            print(f"📝 Checkpoint saved — run again to resume from page {page + 1}")
            return all_statuses
        
        request = service.productstatuses().list_next(request, response)
    
    # Clean up checkpoint on success
    if os.path.exists(CHECKPOINT_FILE):
        os.remove(CHECKPOINT_FILE)
        print(f"\n✅ Completed! Checkpoint file removed.")
    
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

def parse_args():
    parser = argparse.ArgumentParser(description="GMC Product Error Extractor")
    parser.add_argument("--merchant-id", default=MERCHANT_ID, help="GMC Merchant ID")
    parser.add_argument("--token-path", default=TOKEN_PATH, help="Path to token.json")
    parser.add_argument("--reset-checkpoint", action="store_true", help="Delete existing checkpoint and start from page 1")
    parser.add_argument("--checkpoint-size", type=int, default=CHECKPOINT_SAVE_INTERVAL, help="Save checkpoint every N products")
    return parser.parse_args()


def main():
    args = parse_args()
    merchant_id = args.merchant_id
    token_path = args.token_path
    checkpoint_interval = args.checkpoint_size

    if args.reset_checkpoint:
        reset_checkpoint()

    # Validate config
    if merchant_id == "YOUR_MERCHANT_ID_HERE" or not merchant_id:
        print("❌ You forgot to set your Merchant ID!")
        print("   Open this file and replace YOUR_MERCHANT_ID_HERE on line 24")
        print('   Example: MERCHANT_ID = "123456789"')
        exit(1)

    print(f"🚀 GMC Product Error Extractor")
    print(f"   Merchant ID: {merchant_id}")
    print(f"   Token: {token_path}")
    print(f"   Checkpoint save interval: {checkpoint_interval} products\n")

    # Step 1: Authenticate
    service = authenticate(token_path)

    # Step 2: Fetch all products
    print(f"\n📡 Fetching product statuses from Merchant Center...")
    statuses = fetch_all_product_statuses(service, merchant_id, checkpoint_interval)
    print(f"\n   ✅ Found {len(statuses)} total products")

    if not statuses:
        print("\n⚠️  No products found! Check your Merchant ID is correct.")
        exit(1)

    # Step 3: Extract errors
    print(f"\n🔍 Analyzing product issues...")
    report = extract_errors(statuses, merchant_id)

    # Step 4: Save to Excel
    xlsx_path = f"gmc_errors_{merchant_id}.xlsx"
    save_to_excel(report, xlsx_path)

    # Step 5: Save to JSON (for frontend)
    json_path = f"gmc_errors_{merchant_id}.json"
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
