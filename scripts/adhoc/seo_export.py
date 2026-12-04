"""
seo_export.py
==============
Fetches organic traffic data from GA4 and cross-references it with local product DB and Shopify sales.
Identifies SEO and conversion issues for all pages (no 60-row limit).
Exports a styled multi-tab Excel workbook:
  Tab 1 - Out of Stock     (OOS pages getting organic traffic)
  Tab 2 - 404 Errors       (landing pages returning 404)
  Tab 3 - No Revenue       (high-traffic products with zero sales)
  Tab 4 - Declining        (pages with traffic drop > 15%)
  Tab 5 - Low ATC          (products with add-to-cart rate <= 15%)
  Tab 6 - Low Engagement   (pages with duration < 30s or bounce > 60%)
"""

import sys
import os
REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))  # repo root (scripts live in scripts/adhoc/)
import sqlite3
import time
import requests
from datetime import datetime, timezone, timedelta
from concurrent.futures import ThreadPoolExecutor

# Set up project root and python path so backend modules are importable
sys.path.append(os.path.join(REPO_ROOT, "backend"))
os.environ["PROJECT_ROOT"] = REPO_ROOT

from config import settings

# ── Dynamic Path Resolution ──────────────────────────────────
# When running from the project root, relative paths in settings (starting with './')
# resolve relative to the root instead of the backend folder. We correct them here.
backend_dir = os.path.abspath(os.path.join(REPO_ROOT, "backend"))
for attr in dir(settings):
    if not attr.startswith("__"):
        val = getattr(settings, attr)
        if isinstance(val, str) and (val.startswith("./") or val.startswith(".\\")):
            abs_path = os.path.abspath(os.path.join(backend_dir, val))
            setattr(settings, attr, abs_path)

# Import GA4 client and report type classes
try:
    from services.ga4_service import (
        _get_ga4_client,
        _organic_channel_filter,
        fetch_organic_404_pages,
        fetch_organic_traffic_leaks,
        fetch_organic_declining_pages,
        fetch_organic_session_duration,
        fetch_organic_bounce_rate,
        fetch_organic_atc_rate_by_product,
        fetch_top_organic_products,
        GA4_AVAILABLE
    )
    from google.analytics.data_v1beta.types import (
        RunReportRequest, DateRange, Dimension, Metric
    )
except ImportError as e:
    print("[-] Error importing GA4 libraries:", e)
    sys.exit(1)

# Import Shopify database and orders helpers
try:
    from services.seo.organic_audit_service import (
        _load_product_db_map,
        _fetch_shopify_product_revenue,
        _verify_live_404_pages
    )
except ImportError as e:
    print("[-] Error importing organic audit helpers:", e)
    sys.exit(1)

import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter

# ═══════════════════════════════════════════════════════════════
#  CONFIG & DATE WINDOW (Last 30 Days)
# ═══════════════════════════════════════════════════════════════
today = datetime.now(timezone.utc).date()
END = today.isoformat()
START = (today - timedelta(days=29)).isoformat()

OUTPUT_FILE = os.path.join(REPO_ROOT, f"SEO_Audit_{START}_to_{END}.xlsx")

# Style Colors
C = {
    "header_dark":  "1A1F36",  # deep navy
    "header_light": "FFFFFF",
    "tab_red":      "DC3545",
    "tab_amber":    "FFC107",
    "tab_blue":     "0D6EFD",
    
    # Fills
    "fill_red":     "FFE5E5",  # Critical issues
    "fill_amber":   "FFF8E1",  # Warnings
    "fill_white":   "FFFFFF"
}

def _border():
    thin = Side(style="thin", color="D0D0D0")
    return Border(left=thin, right=thin, top=thin, bottom=thin)

def _align(h="left", v="center", wrap=False):
    return Alignment(horizontal=h, vertical=v, wrap_text=wrap)

def _font(bold=False, color="000000", size=10):
    return Font(bold=bold, color=color, size=size, name="Calibri")

def _fill(hex_color: str):
    return PatternFill("solid", fgColor=hex_color)

# ═══════════════════════════════════════════════════════════════
#  EXCEL SHEET BUILDER HELPER
# ═══════════════════════════════════════════════════════════════
def write_sheet(wb, title, headers, rows, tab_color=None):
    ws = wb.create_sheet(title)
    if tab_color:
        ws.sheet_properties.tabColor = tab_color
        
    # Write Headers
    ws.append(headers)
    for col_idx, h in enumerate(headers, 1):
        cell = ws.cell(row=1, column=col_idx)
        cell.font = _font(bold=True, color=C["header_light"], size=11)
        cell.fill = _fill(C["header_dark"])
        cell.alignment = _align("center", "center", wrap=True)
        cell.border = _border()
    
    # Write Rows
    for row_idx, r in enumerate(rows, 2):
        ws.append(r)
        # Apply borders & fonts to cells
        for col_idx in range(1, len(headers) + 1):
            cell = ws.cell(row=row_idx, column=col_idx)
            cell.font = _font(bold=False)
            cell.border = _border()
            # Align center if is status or boolean
            val_str = str(cell.value or "")
            if val_str in ("Yes", "No", "active", "draft", "archived", "out_of_stock", "low_stock", "in_stock"):
                cell.alignment = _align("center", "center")
            elif val_str.startswith("/") or val_str.startswith("http"):
                cell.alignment = _align("left", "center")
            elif any(c in val_str for c in ("$", "%")) or (val_str.replace(".", "", 1).isdigit() and col_idx > 1):
                cell.alignment = _align("right", "center")
            else:
                cell.alignment = _align("left", "center")

    ws.freeze_panes = "A2"
    ws.views.sheetView[0].showGridLines = True
    
    # Auto-adjust column widths
    for col in ws.columns:
        col_letter = get_column_letter(col[0].column)
        max_len = 0
        for cell in col:
            val = str(cell.value or "")
            if cell.row == 1:
                # Add extra padding for headers because they are bold
                max_len = max(max_len, len(val) + 4)
            else:
                max_len = max(max_len, len(val))
        ws.column_dimensions[col_letter].width = min(max(max_len + 3, 10), 50)
        
    print(f"[+] Sheet '{title}' created with {len(rows)} rows.")

# ═══════════════════════════════════════════════════════════════
#  MAIN EXECUTION
# ═══════════════════════════════════════════════════════════════
def main():
    print("=" * 70)
    print(f"  SEO EXPORT AUDIT REPORT  |  {START}  to  {END}")
    print("=" * 70)
    
    # 1. Initialize GA4 Client
    print("\n[GA4] Connecting to Google Analytics 4...")
    try:
        client = _get_ga4_client()
        print("[GA4] Client loaded successfully.")
    except Exception as e:
        print("[-] Error: Failed to connect to GA4 API:", e)
        sys.exit(1)
        
    # 2. Fire Queries in Parallel
    print("\n[Parallel] Running queries (GA4 reports + Shopify sales)...")
    with ThreadPoolExecutor(max_workers=8) as pool:
        f_products    = pool.submit(fetch_top_organic_products,           START, END, 100000)
        f_404         = pool.submit(fetch_organic_404_pages,             START, END)
        f_leaks       = pool.submit(fetch_organic_traffic_leaks,         START, END)
        f_declining   = pool.submit(fetch_organic_declining_pages,       START, END, 100000)
        f_duration    = pool.submit(fetch_organic_session_duration,      START, END, 100000)
        f_bounce      = pool.submit(fetch_organic_bounce_rate,           START, END, 100000)
        f_atc         = pool.submit(fetch_organic_atc_rate_by_product,   START, END, 100000)
        f_shopify_rev = pool.submit(_fetch_shopify_product_revenue,      START, END)
        
    # Fetch results
    products_raw  = f_products.result() or []
    pages_404     = f_404.result() or []
    leaks         = f_leaks.result() or []
    declining     = f_declining.result() or []
    duration      = f_duration.result() or []
    bounce        = f_bounce.result() or []
    atc_rates     = f_atc.result() or []
    shopify_rev   = f_shopify_rev.result() or {}
    
    print(f"[GA4] Fetched {len(products_raw)} organic product paths.")
    print(f"[GA4] Fetched {len(pages_404)} historic 404 landing pages.")
    print(f"[GA4] Fetched {len(leaks)} traffic leak pages.")
    print(f"[GA4] Fetched {len(declining)} declining pages.")
    print(f"[GA4] Fetched {len(duration)} short engagement pages.")
    print(f"[GA4] Fetched {len(bounce)} high bounce pages.")
    print(f"[GA4] Fetched {len(atc_rates)} ATC product rates.")
    print(f"[Shopify] Fetched {len(shopify_rev)} product sales records.")
    
    # 3. Load Local Database map
    print("\n[DB] Loading product inventory levels from local data.db...")
    product_map = _load_product_db_map("TDO")
    print(f"[DB] Loaded {len(product_map)} products from cache database.")
    
    # Create openpyxl Workbook
    wb = openpyxl.Workbook()
    # Remove default sheet
    wb.remove(wb.active)
    
    # ═══════════════════════════════════════════════════════════════
    #  TAB 1: OUT OF STOCK
    # ═══════════════════════════════════════════════════════════════
    print("\n[Tab 1] Building Out of Stock sheet...")
    oos_rows = []
    for p in products_raw:
        url = p.get("url") or ""
        if "/products/" not in url:
            continue
        handle = url.split("/products/")[-1].split("?")[0].rstrip("/")
        if not handle:
            continue
        
        # Check stock in local DB products
        rec = product_map.get(handle)
        if rec:
            inv = int(rec.get("inventory") or 0)
            if inv <= 0:
                oos_rows.append([
                    url,
                    rec.get("title") or handle,
                    p.get("sessions", 0),
                    inv,
                    rec.get("status") or "unknown",
                    f"${rec.get('price', 0.0):.2f}"
                ])
                
    # Sort Out of Stock by Sessions Descending
    oos_rows.sort(key=lambda x: x[2], reverse=True)
    
    write_sheet(
        wb,
        "Out of Stock",
        ["URL Path", "Product Title", "Organic Sessions", "Current Inventory", "Product Status", "Price"],
        oos_rows,
        tab_color=C["tab_red"]
    )
    
    # ═══════════════════════════════════════════════════════════════
    #  TAB 2: 404 ERRORS
    # ═══════════════════════════════════════════════════════════════
    print("\n[Tab 2] Building 404 Errors sheet...")
    # Verify live check for top 404s (limit check to top 300 to be polite/fast)
    active_404, _ = _verify_live_404_pages(pages_404)
    
    errors_rows = []
    for p in active_404:
        errors_rows.append([
            p.get("url") or "/",
            p.get("sessions", 0),
            p.get("users", 0),
            p.get("page_title") or "(no title)",
            p.get("current_status") or "404",
            p.get("final_url") or ""
        ])
    
    write_sheet(
        wb,
        "404 Errors",
        ["URL Path", "Sessions", "Users", "Page Title", "Live Status", "Redirect/Final URL"],
        errors_rows,
        tab_color=C["tab_red"]
    )
    
    # ═══════════════════════════════════════════════════════════════
    #  TAB 3: NO REVENUE
    # ═══════════════════════════════════════════════════════════════
    print("\n[Tab 3] Building No Revenue sheet...")
    # Calculate recovery estimates
    # Formula: sessions * average conversion rate * average AOV
    # Standard averages (derived from organic audit or fallback)
    site_sessions = sum(p.get("sessions", 0) for p in products_raw)
    
    # Calculate averages from shopify_rev
    total_sales = sum(v.get("revenue", 0.0) for v in shopify_rev.values())
    total_units = sum(v.get("units_sold", 0) for v in shopify_rev.values())
    
    # Safe fallback AOV and conversion rate if orders are empty
    avg_aov = total_sales / total_units if total_units else 95.0
    avg_conv = total_units / site_sessions if site_sessions else 0.015
    
    norev_rows = []
    for leak in leaks:
        url = leak.get("url") or ""
        sessions = leak.get("sessions", 0)
        
        # Verify with Shopify sales
        sales_rec = shopify_rev.get(url) or shopify_rev.get(url.rstrip("/"))
        sales_rev = sales_rec.get("revenue", 0.0) if sales_rec else 0.0
        units_sold = sales_rec.get("units_sold", 0) if sales_rec else 0
        
        # Exclude from sheet if it actually generated revenue in Shopify
        if sales_rev > 0:
            continue
            
        # Get Title from DB
        handle = url.split("/products/")[-1].split("?")[0].rstrip("/") if "/products/" in url else ""
        db_rec = product_map.get(handle) if handle else None
        title = db_rec.get("title") if db_rec else "(non-product or unknown)"
        
        recovery_est = sessions * avg_conv * avg_aov
        
        norev_rows.append([
            url,
            title,
            sessions,
            leak.get("users", 0),
            f"${sales_rev:.2f}",
            units_sold,
            f"${recovery_est:.2f}"
        ])
        
    norev_rows.sort(key=lambda x: x[2], reverse=True)
    
    write_sheet(
        wb,
        "No Revenue",
        ["URL Path", "Product Title", "Organic Sessions", "Organic Users", "Shopify Sales", "Units Sold", "Estimated Recovery"],
        norev_rows,
        tab_color=C["tab_red"]
    )
    
    # ═══════════════════════════════════════════════════════════════
    #  TAB 4: DECLINING PAGES
    # ═══════════════════════════════════════════════════════════════
    print("\n[Tab 4] Building Declining sheet...")
    decline_rows = []
    for item in declining:
        curr_sessions = item.get("sessions_curr", 0)
        prev_sessions = item.get("sessions_prev", 0)
        lost = prev_sessions - curr_sessions
        decline_rows.append([
            item.get("url") or "",
            curr_sessions,
            prev_sessions,
            lost if lost > 0 else 0,
            f"{item.get('pct_change', 0.0):+.1f}%"
        ])
        
    write_sheet(
        wb,
        "Declining",
        ["URL Path", "Current Sessions", "Previous Sessions", "Sessions Lost", "Change %"],
        decline_rows,
        tab_color=C["tab_amber"]
    )
    
    # ═══════════════════════════════════════════════════════════════
    #  TAB 5: LOW ATC
    # ═══════════════════════════════════════════════════════════════
    print("\n[Tab 5] Building Low ATC sheet...")
    atc_rows = []
    for p in atc_rates:
        url = p.get("url") or ""
        view_count = p.get("view_item_count", 0)
        atc_count = p.get("atc_count", 0)
        atc_rate = p.get("atc_rate_pct", 0.0)
        
        atc_rows.append([
            url,
            view_count,
            atc_count,
            f"{atc_rate:.1f}%",
            "Yes" if p.get("tracking_gap") else "No"
        ])
        
    write_sheet(
        wb,
        "Low ATC",
        ["URL Path", "Product Views (view_item)", "Add to Carts", "ATC Rate %", "Possible Tracking Gap"],
        atc_rows,
        tab_color=C["tab_amber"]
    )
    
    # ═══════════════════════════════════════════════════════════════
    #  TAB 6: LOW ENGAGEMENT
    # ═══════════════════════════════════════════════════════════════
    print("\n[Tab 6] Building Low Engagement sheet...")
    # Merge low engagement duration and high bounce rate pages
    engagement_map = {}
    for p in duration:
        url = p["url"]
        engagement_map[url] = {
            "url": url,
            "sessions": p["sessions"],
            "avg_duration_s": p["avg_duration_s"],
            "bounce_rate": None
        }
    for p in bounce:
        url = p["url"]
        if url in engagement_map:
            engagement_map[url]["bounce_rate"] = p["bounce_rate"]
            if p["sessions"] > engagement_map[url]["sessions"]:
                engagement_map[url]["sessions"] = p["sessions"]
        else:
            engagement_map[url] = {
                "url": url,
                "sessions": p["sessions"],
                "avg_duration_s": None,
                "bounce_rate": p["bounce_rate"]
            }
            
    engagement_rows = []
    for item in engagement_map.values():
        dur_str = f"{item['avg_duration_s']:.1f}s" if item['avg_duration_s'] is not None else "N/A"
        bounce_str = f"{item['bounce_rate']:.1f}%" if item['bounce_rate'] is not None else "N/A"
        engagement_rows.append([
            item["url"],
            item["sessions"],
            dur_str,
            bounce_str
        ])
        
    engagement_rows.sort(key=lambda x: x[1], reverse=True)
    
    write_sheet(
        wb,
        "Low Engagement",
        ["URL Path", "Organic Sessions", "Avg Session Duration", "Bounce Rate"],
        engagement_rows,
        tab_color=C["tab_blue"]
    )
    
    # 4. Save Workbook
    print(f"\n[+] Saving final workbook to {OUTPUT_FILE}...")
    wb.save(OUTPUT_FILE)
    print("=" * 70)
    print("  SEO EXPORT REPORT COMPLETED SUCCESSFULLY")
    print("=" * 70)

if __name__ == "__main__":
    main()
