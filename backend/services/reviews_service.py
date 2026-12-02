import os
import re
import sqlite3
import time
from datetime import datetime
from typing import Any
from urllib.parse import quote
from redis_cache import cache_get, cache_set, cache_delete_pattern
from services.sheets import read_sheet_as_dicts, read_sheet, _get_service
from config import settings

_TTL_SECONDS = 30 * 60  # 30-min Redis cache

_STYLE_PATTERNS = [
    re.compile(r"\b([A-Z]{1,4}\d{3,8}[A-Z]?)\b"),    # e.g. RM9009P, AE81171137, DD1349
    re.compile(r"\b(\d{5,6})\b"),                      # 5–6-digit numeric
    re.compile(r"\b([A-Z]+-\d{3,6})\b"),               # e.g. BL-2024
]

VENDOR_PREFIX_MAP = {
  "ava presley":        "AV",
  "cameron blake":      "CB",
  "cinderella couture": "CC",
  "adora design":       "AD",
  "adrianna papell":    "AP",
  "aleta":              "ALT",
  "alex evening":       "AE",
  "alex evenings":      "AE",
  "alexander by daymor": "AX",
  "amarra":             "AR",
  "ladivine":           "CD",
  "cinderella divine":  "CD",
  "andrea & leo":       "CD",
  "andrea and leo":     "CD",
  "amoris":             "CD",
  "astee":              "CD",
  "colors":             "CL",
  "eureka fashion":     "EK",
  "eva fashion":        "EV",
  "faviana":            "FA",
  "flying tomato":      "FT",
  "immediate apparel":  "IM",
  "jessica angel":      "JA",
  "jovani":             "JVN",
  "juliet":             "JU",
  "kiyonna":            "KY",
  "lara dresses":       "LD",
  "lenovia":            "LN",
  "mac duggal":         "MD",
  "mnm couture":        "MN",
  "modessa couture":    "MO",
  "montage":            "MT",
  "nox anabel":         "NX",
  "odrella":            "OD",
  "poly usa":           "PL",
  "primavera couture":  "PC",
  "r&m richards":       "RM",
  "r & m richards":     "RM",
  "rm richards":        "RM",
  "nightway":           "NW",
  "morgan & co":        "MC",
  "morgan and co":      "MC",
  "rachel allan":       "RA",
  "scala":              "SCA",
  "sl fashions":        "SL",
  "sydneys closet":     "CE",
  "tadashi shoji":      "TSH",
  "tadashi shojij":     "TSH",
  "ted baker":          "TB",
  "tina holly":         "TY",
  "may queen":          "MQ",
  "terani couture":     "TC"
}

def ensure_style_prefix(style: str, vendor: str) -> str:
    if not style or style == "UNKNOWN" or not vendor:
        return style
        
    vendor_clean = vendor.strip().lower()
    
    # For The Dress Outlet, strip DD prefix if present, and do not append it. If 3 digits, prepend '1'.
    if vendor_clean in ("the dress outlet", "dylan & davids", "dylan and davids"):
        clean_style = style
        if style.upper().startswith("DD") and len(style) > 2 and style[2].isdigit():
            clean_style = style[2:]
        if len(clean_style) == 3 and clean_style.isdigit():
            return "1" + clean_style
        return clean_style
        
    style_upper = style.upper()
    
    # 1. Check if the style already starts with ANY known prefix.
    # If it does, we do NOT prepend anything to avoid double-prefix issues like CDDD, CDRM, etc.
    known_prefixes = set()
    for pref in VENDOR_PREFIX_MAP.values():
        p_clean = pref.upper()
        if p_clean.startswith("D-"):
            p_clean = p_clean[2:]
        if p_clean.startswith("IM-"):
            p_clean = p_clean[3:]
        known_prefixes.add(p_clean)
        known_prefixes.add(pref.upper())
        
    for p in known_prefixes:
        if style_upper.startswith(p):
            return style
            
    # 2. Look up target prefix and prepend it
    vendor_clean = vendor.strip().lower()
    prefix = VENDOR_PREFIX_MAP.get(vendor_clean)
    if not prefix:
        return style
        
    prefix_upper = prefix.upper()
    check_prefix = prefix_upper
    if check_prefix.startswith("D-"):
        check_prefix = check_prefix[2:]
    if check_prefix.startswith("IM-"):
        check_prefix = check_prefix[3:]
        
    return check_prefix + style

def _get_sheet_id() -> str:
    url = settings.REVIEWS_SHEET_URL
    if not url:
        return "1xRe4By1fkmU_odFyFAQc5EEt8B_MzkE7ILNDrGmkABM"
    if "docs.google.com/spreadsheets" in url:
        parts = url.split("/d/")
        if len(parts) > 1:
            sub = parts[1].split("/")
            if sub:
                return sub[0]
    return url

def _get_first_tab_title(spreadsheet_id: str) -> str:
    try:
        service = _get_service()
        sheet_metadata = service.spreadsheets().get(spreadsheetId=spreadsheet_id).execute()
        sheets = sheet_metadata.get('sheets', '')
        if sheets:
            return sheets[0].get('properties', {}).get('title')
    except Exception as e:
        print(f"[Reviews Service] Failed to get spreadsheet tabs: {e}")
    return "Sheet1"

def _review_col_letter(index: int) -> str:
    if index < 0:
        return ""
    result = ""
    while index >= 0:
        result = chr(65 + (index % 26)) + result
        index = (index // 26) - 1
    return result

def _store_review_custom_columns(
    spreadsheet_id: str,
    tab_title: str,
    headers: list[str],
    raw_data: list[list[str]],
    start_index: int,
) -> list[dict[str, Any]]:
    """Dashboard-added review columns only.

    The Review by store dashboard intentionally hides the source sheet's
    internal columns. Columns appended after the known source range are treated
    as dashboard-managed custom columns, unless hidden in Google Sheets.
    """
    if not headers and not raw_data:
        return []

    hidden_indices: set[int] = set()
    try:
        service = _get_service()
        meta = service.spreadsheets().get(
            spreadsheetId=spreadsheet_id,
            ranges=[f"'{tab_title}'!A:ZZ"],
            includeGridData=True,
            fields="sheets(properties(title),data(columnMetadata(hiddenByUser,hiddenByFilter,pixelSize)))",
        ).execute(num_retries=1)
        for sheet in meta.get("sheets", []):
            if sheet.get("properties", {}).get("title") != tab_title:
                continue
            data_blocks = sheet.get("data", [])
            column_metadata = data_blocks[0].get("columnMetadata", []) if data_blocks else []
            for idx, metadata in enumerate(column_metadata):
                if metadata.get("hiddenByUser") or metadata.get("hiddenByFilter") or metadata.get("pixelSize") == 0:
                    hidden_indices.add(idx)
            break
    except Exception as exc:
        print(f"[Reviews Service] Failed to read review sheet column metadata: {exc}")

    max_width = max(len(headers), max((len(row) for row in raw_data), default=0))
    columns: list[dict[str, Any]] = []
    for idx in range(start_index, max_width):
        if idx in hidden_indices:
            continue
        header = str(headers[idx]).strip() if idx < len(headers) else ""
        if not header and raw_data:
            header = str(raw_data[0][idx]).strip() if idx < len(raw_data[0]) else ""
        if not header:
            continue
        columns.append({
            "name": header,
            "col_index": idx,
            "letter": _review_col_letter(idx),
            "source_header": header,
        })
    return columns

def extract_style(sku: str, product_name: str = "") -> str:
    """
    Best-effort style extraction from product SKU or title, stripping common vendor prefixes.
    """
    sku = (sku or "").strip()
    product_name = (product_name or "").strip()
    
    style_val = ""
    # 1. Try regex pattern match first
    for source in (sku, product_name):
        if not source:
            continue
        for pat in _STYLE_PATTERNS:
            m = pat.search(source.upper())
            if m:
                style_val = m.group(1).upper()
                break
        if style_val:
            break
            
    if not style_val:
        # 2. Fallback: split by hyphens and handle short prefixes (like D-, W-)
        if sku:
            if sku.startswith("#"):
                sku = sku.lstrip("#")
            if "#" in sku:
                sku = sku.split("#")[0]
                
            parts = [part.strip() for part in sku.split("-") if part.strip()]
            if len(parts) > 1 and len(parts[0]) <= 2:
                style_val = parts[1].upper()
            else:
                # Also handle spaces or underscores in fallback
                found = False
                for char in [" ", "_"]:
                    if char in parts[0]:
                        sub_parts = parts[0].split(char)
                        style_val = sub_parts[0].strip().upper()
                        found = True
                        break
                if not found:
                    style_val = parts[0].upper() if parts else sku[:10].upper()
        else:
            style_val = (product_name or "UNKNOWN")[:30].strip().upper()

    return style_val

def resolve_vendor(style: str, style_to_vendor: dict[str, str]) -> str:
    """
    Resolves the vendor name for a style by trying direct lookups,
    stripping vendor prefixes (DD, TC, JVN, MD, GL, CD) and substring matches.
    """
    if not style or style == "UNKNOWN":
        return "UNKNOWN"
        
    # Prioritize DD prefix mapping to The Dress Outlet
    if style.upper().startswith("DD") and len(style) > 2 and style[2].isdigit():
        return "The Dress Outlet"
        
    # 1. Direct lookup
    if style in style_to_vendor:
        return style_to_vendor[style]
        
    # 2. Check for DD prefix (The Dress Outlet)
    if style.startswith("DD") and len(style) > 2 and style[2].isdigit():
        base = style[2:]
        if base in style_to_vendor:
            return style_to_vendor[base]
        for k in style_to_vendor:
            if base.startswith(k) or k.startswith(base):
                return style_to_vendor[k]
        return "The Dress Outlet"
        
    # 3. Check for TC prefix (Terani Couture)
    if style.startswith("TC") and len(style) > 2 and style[2].isdigit():
        base = style[2:]
        if base in style_to_vendor:
            return style_to_vendor[base]
        for k in style_to_vendor:
            if base.startswith(k) or k.startswith(base):
                return style_to_vendor[k]
        return "Terani Couture"
        
    # 4. Check for other common prefixes
    for pref, default_v in [("JVN", "Jovani"), ("MD", "Mac Duggal"), ("GL", "GLS"), ("CD", "LaDivine")]:
        if style.startswith(pref) and len(style) > len(pref) and style[len(pref)].isdigit():
            base = style[len(pref):]
            if base in style_to_vendor:
                return style_to_vendor[base]
            for k in style_to_vendor:
                if base.startswith(k) or k.startswith(base):
                    return style_to_vendor[k]
            return default_v

    # 5. Check if any database key is a substring or vice versa
    for k, v in style_to_vendor.items():
        if len(k) >= 3 and (k in style or style in k):
            return v
            
    return "UNKNOWN"

def get_reviews_data(force: bool = False) -> dict[str, Any]:
    """
    Load reviews from the configured Google Sheet URL, group them by style,
    attaches the vendor from data.db, and return structured lists for the frontend.
    """
    spreadsheet_id = _get_sheet_id()
    cache_key = f"reviews:sheet_data:{spreadsheet_id}:unified"

    if not force:
        cached = cache_get(cache_key)
        if cached is not None:
            cached_total = int(cached.get("total_reviews") or 0)
            cached_styles = cached.get("by_style") or []
            if cached_total > 0 or cached_styles:
                cached.setdefault("_meta", {})["cached"] = True
                return cached
            print("[Reviews Service] Ignoring empty cached reviews payload; refreshing sheet")
    base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    db_path = os.path.join(base_dir, "data.db")
    app_db_path = os.path.join(base_dir, "app.db")
    
    # Load style-to-vendor mapping from data.db
    style_to_vendor = {}
    if os.path.exists(db_path):
        try:
            conn = sqlite3.connect(db_path)
            cursor = conn.cursor()
            
            # 1. Load from dashboard first (these are clean and take priority)
            rows_dash = cursor.execute("SELECT style, vendor FROM dashboard").fetchall()
            for style, vendor in rows_dash:
                if style and vendor:
                    v = vendor.strip()
                    if v.lower() == "b_av43xzgdd9":
                        v = "The Dress Outlet"
                    style_to_vendor[style.strip()] = v
                    
            # 2. Load from products for remaining styles
            rows_prod = cursor.execute("SELECT sku, vendor FROM products").fetchall()
            for sku, vendor in rows_prod:
                if sku and vendor:
                    style = extract_style(sku)
                    if style not in style_to_vendor:
                        v = vendor.strip()
                        if v.lower() == "b_av43xzgdd9":
                            v = "The Dress Outlet"
                        style_to_vendor[style] = v
                        
            conn.close()
            print(f"[Reviews Service] Loaded {len(style_to_vendor)} style-to-vendor mappings from data.db")
        except Exception as e:
            print(f"[Reviews Service] Failed to read style-to-vendor mapping: {e}")

    all_reviews = []
    
    try:
        # Get first tab title dynamically
        tab_title = _get_first_tab_title(spreadsheet_id)
        
        # Read the sheet values as dicts
        _, rows = read_sheet_as_dicts(spreadsheet_id, tab_title)
        
        for row in rows:
            sku_val = row.get("product_sku") or row.get("sku") or ""
            if not sku_val:
                continue
                
            try:
                rating_val = int(float(row.get("rating", 5)))
            except ValueError:
                rating_val = 5

            all_reviews.append({
                "order_id": row.get("order_id") or "",
                "review_title": row.get("review_title") or "",
                "comments": row.get("comments") or "",
                "rating": rating_val,
                "status": row.get("status") or "",
                "date_created": row.get("date_created") or "",
                "email": row.get("email") or "",
                "product_sku": sku_val,
                "product_name": row.get("product_name") or "",
                "product_link": row.get("product_link") or "",
                "product_category": row.get("product_category") or "",
                "handle": row.get("handle") or "",
                "location": row.get("location") or "",
            })
    except Exception as e:
        print(f"[Reviews Service] Error reading Google Sheet: {e}")

    # Group by Style
    grouped_styles = {}
    for r in all_reviews:
        style = extract_style(r["product_sku"], r["product_name"])
        vendor_name = resolve_vendor(style, style_to_vendor)
        style = ensure_style_prefix(style, vendor_name)
        if style not in grouped_styles:
            grouped_styles[style] = {
                "style": style,
                "vendor": vendor_name,
                "count": 0,
                "low_rated_count": 0,
                "total_rating": 0,
                "last_review_date": "",
                "details": []
            }
            
        g = grouped_styles[style]
        g["count"] += 1
        g["total_rating"] += r["rating"]
        
        if 1 <= r["rating"] <= 3:
            g["low_rated_count"] += 1
            
        if r["date_created"] > g["last_review_date"]:
            g["last_review_date"] = r["date_created"]
            
        g["details"].append(r)

    by_style_list = []
    for s, data in grouped_styles.items():
        data["average_rating"] = round(data["total_rating"] / data["count"], 1) if data["count"] > 0 else 0
        data["details"].sort(key=lambda x: x["date_created"], reverse=True)
        by_style_list.append(data)
    
    by_style_list.sort(key=lambda x: x["count"], reverse=True)

    result = {
        "total_reviews": len(all_reviews),
        "by_style": by_style_list,
        "sheet_url": f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit",
        "spreadsheet_id": spreadsheet_id,
        "_meta": {
            "generated_at": datetime.utcnow().isoformat() + "Z",
            "cached": False
        }
    }

    if all_reviews:
        try:
            cache_set(cache_key, result, ttl=_TTL_SECONDS)
        except Exception:
            pass
    else:
        print("[Reviews Service] No reviews loaded; skipping cache write")
    return result

def get_store_reviews_data(force: bool = False) -> dict[str, Any]:
    spreadsheet_id = "17O98gyn5xBtAHRRn3b8EAFPGO4cPa7fNI-T6zYp2t60"
    cache_key = f"reviews:sheet_data:{spreadsheet_id}:store_resolved_v1"

    if not force:
        cached = cache_get(cache_key)
        if cached is not None:
            cached["_meta"]["cached"] = True
            return cached

    base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    db_path = os.path.join(base_dir, "data.db")
    app_db_path = os.path.join(base_dir, "app.db")
    
    style_to_vendor = {}
    if os.path.exists(db_path):
        try:
            conn = sqlite3.connect(db_path)
            cursor = conn.cursor()
            
            rows_dash = cursor.execute("SELECT style, vendor FROM dashboard").fetchall()
            for style, vendor in rows_dash:
                if style and vendor:
                    v = vendor.strip()
                    if v.lower() == "b_av43xzgdd9":
                        v = "The Dress Outlet"
                    style_to_vendor[style.strip()] = v
                    
            rows_prod = cursor.execute("SELECT sku, vendor FROM products").fetchall()
            for sku, vendor in rows_prod:
                if sku and vendor:
                    style = extract_style(sku)
                    if style not in style_to_vendor:
                        v = vendor.strip()
                        if v.lower() == "b_av43xzgdd9":
                            v = "The Dress Outlet"
                        style_to_vendor[style] = v
                        
            conn.close()
        except Exception as e:
            print(f"[Reviews Service] Failed to read style-to-vendor mapping: {e}")

    # Load Shopify order cache mappings
    order_to_sku_vendor = {}
    if os.path.exists(app_db_path):
        try:
            conn = sqlite3.connect(app_db_path)
            cursor = conn.cursor()
            cursor.execute("""
            CREATE TABLE IF NOT EXISTS shopify_orders_cache (
                order_number TEXT PRIMARY KEY,
                sku TEXT,
                product_name TEXT,
                vendor TEXT
            )
            """)
            conn.commit()
            rows_cache = cursor.execute("SELECT order_number, sku, vendor FROM shopify_orders_cache").fetchall()
            for row_num, sku, vendor in rows_cache:
                if row_num:
                    order_to_sku_vendor[str(row_num).strip().lstrip("#")] = (sku or "", vendor or "")
            conn.close()
        except Exception as e:
            print(f"[Reviews Service] Failed to read shopify_orders_cache: {e}")

    all_reviews = []
    sheet_order_ids = set()
    
    try:
        tab_title = _get_first_tab_title(spreadsheet_id)
        raw_data = read_sheet(spreadsheet_id, f"'{tab_title}'!A1:ZZ")
        if not raw_data:
            return {"total_reviews": 0, "by_style": [], "all_reviews": []}
            
        # Determine if sheet has a header row.
        # If Column A of first row is "order_id" (or case-insensitive variations), it has headers.
        has_headers = False
        if raw_data[0] and str(raw_data[0][0]).strip().lower() in ("order_id", "order", "order_number", "id"):
          has_headers = True
            
        headers = raw_data[0] if has_headers else []
        data_rows = raw_data[1:] if has_headers else raw_data
        data_rows = [r for r in data_rows if r and str(r[0]).strip().lower() not in ("order_id", "order", "order_number", "id")]
        
        # Standard column mapping indices (if no headers)
        idx_map = {
            "order_id": 0,
            "review_title": 1,
            "comments": 2,
            "rating": 3,
            "status": 4,
            "tags": 5,
            "date_created": 6,
            "author": 7,
            "email": 8,
            "widget_fingerprint": 9,
            "reply": 12,
            "location": 11,
            "reply_date": 14,
            "reviewer_desc": 23,
            "nps": -1,
            "investigate_reason": -1,
            "published_images": -1,
            "unpublished_images": -1,
            "published_videos": -1,
            "unpublished_videos": -1,
            "source": -1,
            "shopify_metaobject_handle": -1,
            "address": -1,
            "video_review_prompt_id": -1,
            "video_first_campaign": -1,
            "branch": -1
        }
        custom_columns = _store_review_custom_columns(
            spreadsheet_id,
            tab_title,
            headers,
            raw_data,
            max((idx for idx in idx_map.values() if idx >= 0), default=23) + 1,
        )
        
        def get_val(row_vals: list[str], field_name: str) -> str:
            if has_headers:
                if field_name in headers:
                    idx = headers.index(field_name)
                    return str(row_vals[idx]).strip() if idx < len(row_vals) else ""
            else:
                idx = idx_map.get(field_name, -1)
                if idx >= 0 and idx < len(row_vals):
                    return str(row_vals[idx]).strip()
            return ""



        # Map sheet rows to SKU/Vendor and build reviews objects
        for sheet_row, row_vals in enumerate(data_rows, start=2 if has_headers else 1):
            oid = get_val(row_vals, "order_id")
            rating_str = get_val(row_vals, "rating")
            try:
                rating_val = int(float(rating_str)) if rating_str else 5
            except ValueError:
                rating_val = 5
                
            clean_oid = oid.lstrip("#")
            
            sku_val = ""
            vendor_val = ""
            if clean_oid in order_to_sku_vendor:
                sku_val, vendor_val = order_to_sku_vendor[clean_oid]
                
            style_val = ""
            if sku_val:
                style_val = extract_style(sku_val)
                
            vendor_name = ""
            if style_val:
                vendor_name = resolve_vendor(style_val, style_to_vendor)
            if not vendor_name and vendor_val:
                vendor_name = vendor_val
            if vendor_name.lower() == "b_av43xzgdd9":
                vendor_name = "The Dress Outlet"
            if style_val:
                style_val = ensure_style_prefix(style_val, vendor_name)

            custom_values = []
            for col in custom_columns:
                col_index = int(col["col_index"])
                if not has_headers and sheet_row == 1:
                    custom_values.append("")
                else:
                    custom_values.append(str(row_vals[col_index]).strip() if col_index < len(row_vals) else "")
            review_row = {
                "order_id": oid,
                "nps": get_val(row_vals, "nps"),
                "comments": get_val(row_vals, "comments"),
                "rating": rating_val,
                "status": get_val(row_vals, "status"),
                "investigate_reason": get_val(row_vals, "investigate_reason"),
                "date_created": get_val(row_vals, "date_created"),
                "author": get_val(row_vals, "author"),
                "email": get_val(row_vals, "email"),
                "widget_fingerprint": get_val(row_vals, "widget_fingerprint"),
                "tags": get_val(row_vals, "tags"),
                "location": get_val(row_vals, "location"),
                "reply": get_val(row_vals, "reply"),
                "reply_private": get_val(row_vals, "reply_private"),
                "reply_date": get_val(row_vals, "reply_date"),
                "published_images": get_val(row_vals, "published_images"),
                "unpublished_images": get_val(row_vals, "unpublished_images"),
                "published_videos": get_val(row_vals, "published_videos"),
                "unpublished_videos": get_val(row_vals, "unpublished_videos"),
                "source": get_val(row_vals, "source"),
                "shopify_metaobject_handle": get_val(row_vals, "shopify_metaobject_handle"),
                "address": get_val(row_vals, "address"),
                "video_review_prompt_id": get_val(row_vals, "video_review_prompt_id"),
                "reviewer_desc": get_val(row_vals, "reviewer_desc"),
                "video_first_campaign": get_val(row_vals, "video_first_campaign"),
                "branch": get_val(row_vals, "branch"),
                "_extracted_style": style_val,
                "_extracted_vendor": vendor_name,
                "_custom_values": custom_values,
                "_sheet_row": sheet_row,
                "sheet_row": sheet_row,
            }
            for col, value in zip(custom_columns, custom_values):
                review_row[f"__col_{col['col_index']}"] = value
                if col.get("name"):
                    review_row[str(col["name"])] = value
            all_reviews.append(review_row)
    except Exception as e:
        print(f"[Reviews Service] Error reading Google Sheet: {e}")

    grouped_styles = {}
    for r in all_reviews:
        style = r["_extracted_style"]
        vendor_name = r["_extracted_vendor"]
        
        # We group by style
        group_key = style
        if group_key not in grouped_styles:
            grouped_styles[group_key] = {
                "style": style,
                "vendor": vendor_name,
                "count": 0,
                "low_rated_count": 0,
                "total_rating": 0,
                "last_review_date": "",
                "details": []
            }
            
        g = grouped_styles[group_key]
        g["count"] += 1
        g["total_rating"] += r["rating"]
        
        if 1 <= r["rating"] <= 3:
            g["low_rated_count"] += 1
            
        date_str = r.get("date_created", "")
        if date_str and (not g["last_review_date"] or date_str > g["last_review_date"]):
            g["last_review_date"] = date_str
            
        g["details"].append(r)

    by_style_list = []
    for s, data in grouped_styles.items():
        data["average_rating"] = round(data["total_rating"] / data["count"], 1) if data["count"] > 0 else 0
        data["details"].sort(key=lambda x: x.get("date_created", ""), reverse=True)
        by_style_list.append(data)
    
    by_style_list.sort(key=lambda x: x["count"], reverse=True)

    result = {
        "total_reviews": len(all_reviews),
        "by_style": by_style_list,
        "all_reviews": all_reviews,
        "custom_columns": custom_columns if 'custom_columns' in locals() else [],
        "sheet_url": f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit",
        "spreadsheet_id": spreadsheet_id,
        "_meta": {
            "generated_at": datetime.utcnow().isoformat() + "Z",
            "cached": False
        }
    }

    try:
        cache_set(cache_key, result, ttl=_TTL_SECONDS)
    except Exception:
        pass

    return result


def _review_summary_aliases(style: str) -> set[str]:
    key = str(style or "").strip().upper()
    if not key:
        return set()
    aliases = {key}
    if key.startswith("DD") and len(key) > 2 and key[2].isdigit():
        aliases.add(key[2:])
    if key.isdigit():
        aliases.add(f"DD{key}")
    return aliases


def _ensure_product_review_summary_table(conn) -> None:
    conn.execute("""
        CREATE TABLE IF NOT EXISTS product_review_summary (
            style TEXT PRIMARY KEY,
            source_style TEXT,
            vendor TEXT,
            total_reviews INTEGER NOT NULL DEFAULT 0,
            avg_rating REAL NOT NULL DEFAULT 0,
            low_rated_count INTEGER NOT NULL DEFAULT 0,
            last_review_date TEXT,
            synced_at TEXT DEFAULT (datetime('now'))
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_prs_total_reviews ON product_review_summary(total_reviews)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_prs_avg_rating ON product_review_summary(avg_rating)")


def sync_product_review_summary(force: bool = False, payload: dict[str, Any] | None = None) -> dict[str, Any]:
    """Persist review aggregates to app.db so product table reads stay fast."""
    from database import get_db

    data = payload if payload is not None else get_reviews_data(force=force)
    rows = data.get("by_style", []) or []
    synced_at = datetime.utcnow().isoformat() + "Z"
    written = 0
    with get_db() as conn:
        _ensure_product_review_summary_table(conn)
        conn.execute("DELETE FROM product_review_summary")
        for item in rows:
            source_style = str(item.get("style") or "").strip().upper()
            if not source_style:
                continue
            count = int(item.get("count") or 0)
            avg_rating = float(item.get("average_rating") or 0)
            low_rated_count = int(item.get("low_rated_count") or 0)
            vendor = item.get("vendor") or ""
            last_review_date = item.get("last_review_date") or ""
            for style in _review_summary_aliases(source_style):
                conn.execute("""
                    INSERT INTO product_review_summary (
                        style, source_style, vendor, total_reviews, avg_rating,
                        low_rated_count, last_review_date, synced_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(style) DO UPDATE SET
                        source_style=excluded.source_style,
                        vendor=excluded.vendor,
                        total_reviews=excluded.total_reviews,
                        avg_rating=excluded.avg_rating,
                        low_rated_count=excluded.low_rated_count,
                        last_review_date=excluded.last_review_date,
                        synced_at=excluded.synced_at
                    WHERE excluded.total_reviews >= product_review_summary.total_reviews
                """, (style, source_style, vendor, count, avg_rating, low_rated_count, last_review_date, synced_at))
                written += 1
    cache_delete_pattern("products:*")
    _REVIEW_SUMMARY_CACHE["data"] = None
    _REVIEW_SUMMARY_CACHE["loaded_at"] = 0.0
    return {
        "source_styles": len(rows),
        "summary_rows": written,
        "total_reviews": int(data.get("total_reviews") or 0),
        "synced_at": synced_at,
    }


_REVIEW_SUMMARY_CACHE: dict[str, Any] = {"loaded_at": 0.0, "data": None}
_REVIEW_SUMMARY_TTL = 60.0


def get_product_review_summary_map(autoload: bool = True) -> dict[str, dict[str, Any]]:
    """Read persisted product review summaries from app.db; autoload once if empty."""
    from database import get_db

    now = time.monotonic()
    cached = _REVIEW_SUMMARY_CACHE.get("data")
    if isinstance(cached, dict) and now - float(_REVIEW_SUMMARY_CACHE["loaded_at"]) < _REVIEW_SUMMARY_TTL:
        if cached or not autoload:
            return cached

    def _read() -> dict[str, dict[str, Any]]:
        with get_db() as conn:
            _ensure_product_review_summary_table(conn)
            rows = conn.execute("""
                SELECT style, total_reviews, avg_rating, low_rated_count, last_review_date
                FROM product_review_summary
            """).fetchall()
        return {
            str(row["style"] or "").strip().upper(): {
                "count": int(row["total_reviews"] or 0),
                "average_rating": float(row["avg_rating"] or 0),
                "low_rated_count": int(row["low_rated_count"] or 0),
                "last_review_date": row["last_review_date"] or "",
            }
            for row in rows
            if str(row["style"] or "").strip()
        }

    summaries = _read()
    if not summaries and autoload:
        try:
            sync_product_review_summary(force=False)
            summaries = _read()
        except Exception as exc:
            print(f"[Reviews Service] Product review summary autoload failed: {exc}")
    _REVIEW_SUMMARY_CACHE["data"] = summaries
    _REVIEW_SUMMARY_CACHE["loaded_at"] = time.monotonic()
    return summaries
