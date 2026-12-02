import re
from datetime import datetime
from fastapi import HTTPException
from config import settings
from services.sheets import read_sheet_cached
from database import get_db

def _extract_spreadsheet_id(url: str) -> str:
    if not url:
        raise HTTPException(status_code=404, detail="Product issues sheet URL not configured")
    match = re.search(r"/d/([a-zA-Z0-9-_]+)", url)
    if not match:
        raise HTTPException(status_code=500, detail="Invalid Product issues sheet URL in config")
    return match.group(1)

# List of standard letter size suffixes
RECOGNIZED_SIZES = {
    "XXS", "XS", "S", "M", "L", "XL", "XXL", "XXXL",
    "1X", "2X", "3X", "4X", "5X", "6X",
    "1XL", "2XL", "3XL", "4XL", "5XL", "6XL",
    "OS", "O/S", "S/M", "M/L", "L/XL"
}

def is_size_suffix(segment: str) -> bool:
    val = segment.strip().upper()
    if val in RECOGNIZED_SIZES:
        return True
    if re.match(r"^[0-9]+W?$", val):
        return True
    return False

def get_style_group(sku: str) -> str:
    sku = sku.strip()
    if not sku:
        return ""
    if "-" not in sku:
        return sku
    parts = sku.split("-")
    if len(parts) >= 2 and is_size_suffix(parts[-1]):
        return "-".join(parts[:-1])
    return sku

def get_vendor_for_style(style_number: str) -> str:
    style_number = style_number.strip()
    try:
        with get_db() as conn:
            row = conn.execute(
                "SELECT vendor FROM product_cache WHERE style_number = ? LIMIT 1",
                (style_number,)
            ).fetchone()
            if row and row["vendor"]:
                return row["vendor"]
    except Exception as e:
        print(f"[ListingHealth] Failed to query vendor for style {style_number}: {e}")
    return "The Dress Outlet"

def fetch_product_listing_health(force_refresh: bool = False) -> dict:
    url = getattr(settings, "PRODUCT_ISSUES_SHEET_URL", "")
    spreadsheet_id = _extract_spreadsheet_id(url)
    
    # 1. Fetch raw rows from Products!A:K
    products_rows = read_sheet_cached(
        spreadsheet_id=spreadsheet_id,
        range_name="Products!A:K",
        ttl=300,
        force_refresh=force_refresh
    )
    
    # 2. Fetch raw rows from Issues!A:M
    issues_rows = read_sheet_cached(
        spreadsheet_id=spreadsheet_id,
        range_name="Issues!A:M",
        ttl=300,
        force_refresh=force_refresh
    )
    
    if not products_rows or len(products_rows) <= 1:
        return {
            "products": [],
            "period": "Weekly Audit",
            "total_products": 0,
            "last_refresh": ""
        }
        
    # Group issues from Issues sheet by parent style-color group
    grouped_issues = {}
    if issues_rows and len(issues_rows) > 1:
        for row in issues_rows[1:]:
            if not row or not any(row):
                continue
            sku_val = str(row[0]).strip() if len(row) > 0 and row[0] is not None else ""
            if not sku_val or sku_val.upper() == "SKU":
                continue
                
            parent_sku = get_style_group(sku_val)
            
            title = str(row[1]).strip() if len(row) > 1 and row[1] is not None else ""
            category = str(row[2]).strip() if len(row) > 2 and row[2] is not None else ""
            issue_name = str(row[3]).strip() if len(row) > 3 and row[3] is not None else ""
            source = str(row[4]).strip() if len(row) > 4 and row[4] is not None else ""
            current_val = str(row[5]).strip() if len(row) > 5 and row[5] is not None else ""
            expected_val = str(row[6]).strip() if len(row) > 6 and row[6] is not None else ""
            google_issue_code = str(row[7]).strip() if len(row) > 7 and row[7] is not None else ""
            google_raw_message = str(row[8]).strip() if len(row) > 8 and row[8] is not None else ""
            priority = str(row[9]).strip() if len(row) > 9 and row[9] is not None else ""
            fix_location = str(row[12]).strip() if len(row) > 12 and row[12] is not None else ""
            
            severity = "critical" if priority == "P0" else "warning"
            
            issue_record = {
                "name": issue_name,
                "category": category,
                "source": source,
                "current": current_val,
                "expected": expected_val,
                "fix": fix_location,
                "severity": severity,
                "priority": priority,
                "google_issue_code": google_issue_code if google_issue_code else None,
                "google_raw_message": google_raw_message if google_raw_message else None,
                "variant_skus": [sku_val]
            }
            
            if parent_sku not in grouped_issues:
                grouped_issues[parent_sku] = []
                
            # Group identical issues visually
            existing_issue = None
            for existing in grouped_issues[parent_sku]:
                if (existing["name"] == issue_name and 
                    existing["category"] == category and 
                    existing["source"] == source and
                    existing["priority"] == priority):
                    existing_issue = existing
                    break
                    
            if existing_issue:
                if sku_val not in existing_issue["variant_skus"]:
                    existing_issue["variant_skus"].append(sku_val)
            else:
                grouped_issues[parent_sku].append(issue_record)
                
    # Parse base products and left-join issues
    products_list = []
    
    # Track stats for verification logs
    stats = {
        "total_products": 0,
        "matched_with_issues": 0,
        "no_issues": 0,
        "critical": 0,
        "needs_attention": 0,
        "healthy": 0,
        "not_checked": 0
    }
    
    for row in products_rows[1:]:
        if not row or not any(row):
            continue
        prod_sku = str(row[0]).strip() if len(row) > 0 and row[0] is not None else ""
        if not prod_sku or prod_sku.upper() == "SKU":
            continue
            
        parent_sku = get_style_group(prod_sku)
        
        # Read fields from Products row
        title = str(row[1]).strip() if len(row) > 1 and row[1] is not None else ""
        vendor_sheet = str(row[2]).strip() if len(row) > 2 and row[2] is not None else ""
        health_raw = str(row[3]).strip().lower() if len(row) > 3 and row[3] is not None else ""
        google_free = str(row[4]).strip() if len(row) > 4 and row[4] is not None else ""
        google_shop = str(row[5]).strip() if len(row) > 5 and row[5] is not None else ""
        shopify_status = str(row[6]).strip() if len(row) > 6 and row[6] is not None else ""
        consistency_status = str(row[7]).strip() if len(row) > 7 and row[7] is not None else ""
        priority_raw = str(row[9]).strip() if len(row) > 9 and row[9] is not None else ""
        
        # Resolve vendor
        base_style = prod_sku.split("-")[0] if "-" in prod_sku else prod_sku
        vendor = vendor_sheet if vendor_sheet else get_vendor_for_style(base_style)
        
        # Determine Listing Health category from Products sheet
        if "critical" in health_raw:
            health = "critical"
            stats["critical"] += 1
        elif "needs attention" in health_raw:
            health = "attention"
            stats["needs_attention"] += 1
        elif "healthy" in health_raw:
            health = "healthy"
            stats["healthy"] += 1
        elif "not checked" in health_raw:
            health = "notchecked"
            stats["not_checked"] += 1
        else:
            health = "healthy"
            stats["healthy"] += 1
            
        # Left join issues
        issues = grouped_issues.get(parent_sku, [])
        if issues:
            stats["matched_with_issues"] += 1
        else:
            stats["no_issues"] += 1
            
        # Determine Google dot based on Google issue presence
        google_issues = [i for i in issues if "google" in i["source"].lower() or "merchant center" in i["source"].lower()]
        if not google_issues:
            google = "healthy"
        elif any(i["priority"] in ("P0", "P1") for i in google_issues):
            google = "critical"
        else:
            google = "attention"
            
        # Determine Shopify dot based on Shopify issue presence
        shopify_issues = [i for i in issues if "shopify" in i["source"].lower()]
        if not shopify_issues:
            shopify = "healthy"
        elif any(i["priority"] in ("P0", "P1") for i in shopify_issues):
            shopify = "critical"
        else:
            shopify = "attention"
            
        priority = priority_raw if priority_raw else "—"
        
        stats["total_products"] += 1
        
        products_list.append({
            "sku": parent_sku,
            "title": title,
            "vendor": vendor,
            "health": health,
            "google": google,
            "shopify": shopify,
            "priority": priority,
            "issues": issues,
            "google_status": {
                "free": google_free,
                "shopping": google_shop,
                "display": "Not Checked" if (google_free == "Not Checked" and google_shop == "Not Checked") else "Unaffected"
            }
        })
        
    print(f"[ListingHealth] Verification Summary:")
    print(f"  Total products from Products sheet: {stats['total_products']}")
    print(f"  Products with issues: {stats['matched_with_issues']}")
    print(f"  Products with no issues: {stats['no_issues']}")
    print(f"  Critical: {stats['critical']}")
    print(f"  Needs Attention: {stats['needs_attention']}")
    print(f"  Healthy: {stats['healthy']}")
    print(f"  Not Checked: {stats['not_checked']}")
    print(f"  Sum check: {stats['critical'] + stats['needs_attention'] + stats['healthy'] + stats['not_checked']} (Expected: {stats['total_products']})")
    
    result = {
        "products": products_list,
        "period": "Weekly Audit",
        "total_products": stats["total_products"],
        "last_refresh": datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    }
    
    return result
