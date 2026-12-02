# Part of routes.products. Loaded in order by routes/products/__init__.py.
# Earlier feature files already defined the names this file uses.
if __name__ != "routes.products":
    raise RuntimeError("Import routes.products. This file is not a standalone module.")

@router.get("/style-suggest")
async def suggest_product_styles(
    query: str = Query("", max_length=64),
    limit: int = Query(8, ge=1, le=20),
    user: dict = Depends(require_section("products")),
):
    """Fast style-code suggestions for inputs outside the Products page."""
    q = query.strip()
    if len(q) < 2:
        return []

    cache_key = f"products:style-suggest:v4:{q.lower()}:{limit}"
    cached = cache_get(cache_key)
    if isinstance(cached, list):
        return cached

    def find(pattern: str, excluded: list[str] | None = None) -> list[dict]:
        excluded = excluded or []
        exclusion = ""
        params: list = [pattern]
        if excluded:
            exclusion = f" AND LOWER(TRIM(d.style)) NOT IN ({','.join('?' for _ in excluded)})"
            params.extend(excluded)
        params.append(limit)
        with _get_data_db() as data_conn:
            rows = data_conn.execute(
                f"""
                SELECT DISTINCT TRIM(d.style) AS style_number,
                       TRIM(COALESCE(d.vendor, '')) AS vendor
                FROM dashboard d
                WHERE TRIM(COALESCE(d.style, '')) <> ''
                  AND LOWER(TRIM(d.style)) LIKE LOWER(?) {exclusion}
                ORDER BY LOWER(TRIM(d.style)), LOWER(TRIM(d.vendor))
                LIMIT ?
                """,
                params,
            ).fetchall()
            has_products = data_conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'products'"
            ).fetchone() is not None
            results = []
            for row in rows:
                style_number = row["style_number"]
                vendor = row["vendor"] or ""
                product_name = ""
                if has_products:
                    title_row = data_conn.execute(
                        """
                        SELECT TRIM(title) AS product_name
                        FROM products
                        WHERE sku LIKE ? COLLATE NOCASE
                          AND TRIM(COALESCE(title, '')) <> ''
                        ORDER BY CASE WHEN LOWER(TRIM(COALESCE(vendor, ''))) = LOWER(?) THEN 0 ELSE 1 END,
                                 LENGTH(title)
                        LIMIT 1
                        """,
                        (f"{style_number}%", vendor),
                    ).fetchone()
                    product_name = title_row["product_name"] if title_row else ""
                results.append({
                    "style_number": style_number,
                    "vendor": vendor,
                    "product_name": product_name,
                })
        return results
    results = find(f"{q}%")
    if len(results) < limit:
        seen = [str(item["style_number"]).lower() for item in results]
        results.extend(find(f"%{q}%", seen))
    results = results[:limit]
    cache_set(cache_key, results, ttl=60)
    return results


@router.get("/global-search")
async def global_search(query: str = Query(""), user: dict = Depends(require_section("products"))):
    q = query.strip()
    if not q:
        return []
    q_lower = q.lower()
    global_search_cache_key = f"global_search:query:v3:{q_lower}"
    cached_global_search = cache_get(global_search_cache_key)
    if isinstance(cached_global_search, list):
        return cached_global_search

    def row_matches_query(row):
        return any(q_lower in str(val).lower() for val in row if val is not None)

    def detect_style_from_row(row, headers):
        normalized_headers = [
            str(header or "").strip().lower().replace(" ", "_").replace("-", "_")
            for header in headers
        ]
        preferred_headers = {
            "style",
            "style_#",
            "style_number",
            "style_no",
            "style_id",
            "sku_style",
            "product_style",
        }
        for idx, header in enumerate(normalized_headers):
            if header in preferred_headers and idx < len(row):
                value = str(row[idx] or "").strip()
                if value:
                    return value
        for val in row:
            value = str(val or "").strip()
            if value and q_lower in value.lower():
                return value[:80]
        return q

    def detect_vendor_from_row(row, headers):
        normalized_headers = [
            str(header or "").strip().lower().replace(" ", "_").replace("-", "_")
            for header in headers
        ]
        for idx, header in enumerate(normalized_headers):
            if header in {"vendor", "brand", "designer", "supplier"} and idx < len(row):
                value = str(row[idx] or "").strip()
                if value:
                    return value
        return "Subsection"

    def detect_image_from_row(row, headers):
        normalized_headers = [
            str(header or "").strip().lower().replace(" ", "_").replace("-", "_")
            for header in headers
        ]
        for idx, header in enumerate(normalized_headers):
            if (header in {"image", "image_url", "image_link", "photo", "thumbnail"} or "image" in header) and idx < len(row):
                value = str(row[idx] or "").strip()
                if value.startswith(("http://", "https://")):
                    return value
        return ""

    def count_style_in_sheet_rows(style, sheet_rows):
        style_lower = str(style or "").lower().strip()
        if not style_lower or not sheet_rows:
            return 0
        import re
        style_pattern = re.compile(rf"(?<![A-Za-z0-9]){re.escape(style_lower)}(?![A-Za-z0-9])")
        count = 0
        for row in sheet_rows[1:]:
            if any(val and style_pattern.search(str(val).lower()) for val in row):
                count += 1
        return count

    def sheet_contains_style(style, sheet_rows):
        return count_style_in_sheet_rows(style, sheet_rows) > 0

    def text_contains_style(style, text):
        style_lower = str(style or "").lower().strip()
        if not style_lower:
            return False
        style_pattern = re.compile(rf"(?<![A-Za-z0-9]){re.escape(style_lower)}(?![A-Za-z0-9])")
        return bool(style_pattern.search(str(text or "").lower()))

    def read_gviz_sheet(spreadsheet_id, gid=0, ttl=300):
        cache_key = f"global_search:gviz:{spreadsheet_id}:{gid}:v1"
        cached = cache_get(cache_key)
        if isinstance(cached, list):
            return cached
        callback_name = "globalSearchSheet"
        url = (
            f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/gviz/tq"
            f"?gid={gid}&tqx=responseHandler:{callback_name};out:json"
        )
        response = requests.get(url, timeout=12)
        response.raise_for_status()
        match = re.search(rf"{callback_name}\((.*)\);?\s*$", response.text, re.S)
        if not match:
            match = re.search(r"setResponse\((.*)\);?\s*$", response.text, re.S)
        if not match:
            return []
        table = json.loads(match.group(1)).get("table", {})
        columns = table.get("cols", []) or []
        headers = [str(col.get("label") or col.get("id") or "").strip() for col in columns]
        rows = [headers]
        for row in table.get("rows", []) or []:
            cells = row.get("c") or []
            values = []
            for idx in range(max(len(headers), len(cells))):
                cell = cells[idx] if idx < len(cells) else None
                values.append("" if cell is None else str(cell.get("f") if cell.get("f") is not None else cell.get("v") or ""))
            if any(value.strip() for value in values):
                rows.append(values)
        cache_set(cache_key, rows, ttl=ttl)
        return rows
    
    # 1. Search style numbers matching the internal tags in app.db
    tagged_styles = []
    try:
        with get_db() as app_conn:
            rows = app_conn.execute(
                """
                SELECT DISTINCT TRIM(style_number) AS style_number
                FROM internal_product_tags
                WHERE LOWER(TRIM(tag)) = LOWER(TRIM(?))
                   OR LOWER(TRIM(tag)) LIKE LOWER(?)
                """,
                (q, f"%{q}%")
            ).fetchall()
            tagged_styles = [
                str(r["style_number"] or "").strip()
                for r in rows
                if str(r["style_number"] or "").strip()
            ]
    except Exception as exc:
        print(f"[GlobalSearch] Failed to query internal tags: {exc}")

    # 2. Query dashboard in data.db for style, vendor, and tagged styles
    results = []
    try:
        data_conn = _get_data_db()
        if tagged_styles:
            placeholders = ",".join(["?"] * len(tagged_styles))
            sql = f"""
                SELECT style, vendor, tdo_product_id, wdo_product_id, kos_product_id, im_product_id, tdo_store_link, total_inventory, image_url
                FROM dashboard
                WHERE TRIM(CAST(style AS TEXT)) IN ({placeholders})
                   OR style LIKE ?
                   OR vendor LIKE ?
            """
            params = tagged_styles + [f"%{q}%", f"%{q}%"]
        else:
            sql = "SELECT style, vendor, tdo_product_id, wdo_product_id, kos_product_id, im_product_id, tdo_store_link, total_inventory, image_url FROM dashboard WHERE style LIKE ? OR vendor LIKE ?"
            params = [f"%{q}%", f"%{q}%"]
            
        sql += " ORDER BY style LIMIT 200"
        rows = data_conn.execute(sql, params).fetchall()
        data_conn.close()
        
        # Get reviews summary map and GMC issues to check active sections
        reviews_by_style = {}
        try:
            from services.reviews_service import get_product_review_summary_map
            reviews_by_style = get_product_review_summary_map(autoload=True)
        except Exception:
            pass
            
        gmc_issues_by_product = _load_gmc_tdo_issue_summary()

        # Get custom sheets only for regular text search. Internal-tag searches should return product matches fast.
        custom_sheets = []
        if not tagged_styles:
            try:
                with get_db() as app_conn:
                    custom_sheets_rows = app_conn.execute(
                        "SELECT sheet_key, label, sheet_url, tab_name FROM custom_google_sheets"
                    ).fetchall()
                    custom_sheets = [dict(row) for row in custom_sheets_rows]
            except Exception as exc:
                print(f"[GlobalSearch] Failed to query custom_google_sheets: {exc}")
            
        # Parallel custom sheet downloader helper
        import re
        import urllib.parse as urlparse
        from services.sheets import get_sheet_title_by_gid
        import concurrent.futures

        def parse_sheet_url(url: str):
            match = re.search(r"/d/([a-zA-Z0-9-_]+)", url)
            if not match:
                return None
            spreadsheet_id = match.group(1)
            parsed = urlparse.urlparse(url)
            query_params = urlparse.parse_qs(parsed.query)
            gid_str = query_params.get("gid", [None])[0]
            gid = int(gid_str) if gid_str is not None else None
            return spreadsheet_id, gid

        def get_sheet_data(sheet):
            try:
                url = sheet.get("sheet_url")
                tab_name = sheet.get("tab_name")
                sheet_key = sheet.get("sheet_key")
                if not url:
                    return sheet_key, None
                
                parsed_res = parse_sheet_url(url)
                if not parsed_res:
                    return sheet_key, None
                spreadsheet_id, gid = parsed_res
                
                sheet_name = tab_name
                if not sheet_name and gid is not None:
                    try:
                        sheet_name = get_sheet_title_by_gid(spreadsheet_id, gid)
                    except:
                        pass
                if not sheet_name:
                    sheet_name = "Sheet1"
                
                data = read_sheet_cached(spreadsheet_id, f"'{sheet_name}'!A1:ZZ", ttl=30)
                return sheet_key, data
            except Exception as e:
                print(f"[GlobalSearch] Failed to read sheet {sheet.get('sheet_key')}: {e}")
                return sheet.get("sheet_key"), None

        custom_sheets_data = {}
        custom_sheet_cache_key = "global_search:custom_sheets_data:v1"
        cached_custom_sheets_data = cache_get(custom_sheet_cache_key)
        if isinstance(cached_custom_sheets_data, dict):
            custom_sheets_data = cached_custom_sheets_data
        elif custom_sheets:
            with concurrent.futures.ThreadPoolExecutor(max_workers=len(custom_sheets)) as executor:
                results_futures = [executor.submit(get_sheet_data, s) for s in custom_sheets]
                for fut in concurrent.futures.as_completed(results_futures):
                    res_key, data = fut.result()
                    if data:
                        custom_sheets_data[res_key] = data
            cache_set(custom_sheet_cache_key, custom_sheets_data, ttl=30)
        
        # Get internal tags for all matching styles in one query
        matching_styles = [r["style"] for r in rows]
        style_tags_map = {}
        if matching_styles:
            try:
                with get_db() as app_conn:
                    placeholders = ",".join(["?"] * len(matching_styles))
                    tag_rows = app_conn.execute(
                        f"SELECT style_number, tag FROM internal_product_tags WHERE style_number IN ({placeholders})",
                        matching_styles
                    ).fetchall()
                    for tr in tag_rows:
                        sn = tr["style_number"]
                        if sn not in style_tags_map:
                            style_tags_map[sn] = []
                        style_tags_map[sn].append(tr["tag"])
            except Exception as exc:
                print(f"[GlobalSearch] Failed to query tags map: {exc}")

        returns_count_by_style = {}
        try:
            from datetime import date as date_type
            from services.merchandising.redo_returns_service import load_redo_return_items, get_returns_by_style
            returns_end = date_type.today().isoformat()
            returns_start = (date_type.today() - timedelta(days=89)).isoformat()
            return_items = load_redo_return_items(returns_start, returns_end)
            for group in get_returns_by_style(return_items):
                returns_count_by_style[str(group.get("style") or "").strip().upper()] = int(group.get("count") or 0)
        except Exception as exc:
            print(f"[GlobalSearch] Failed to build returns count map: {exc}")

        customer_master_count_by_style = {}
        try:
            customer_master_styles = set(tagged_styles)
            customer_master_styles.update(str(row["style"] or "").strip() for row in rows)
            if customer_master_styles:
                with get_db() as app_conn:
                    for candidate_style in customer_master_styles:
                        style_text = str(candidate_style or "").strip()
                        if not style_text:
                            continue
                        row = app_conn.execute(
                            """
                            SELECT COUNT(DISTINCT id) AS c
                            FROM customer_master
                            WHERE shopify_top_order_name LIKE ?
                               OR shopify_top_orders LIKE ?
                            """,
                            (f"%{style_text}%", f"%{style_text}%"),
                        ).fetchone()
                        count = int(row["c"] or 0) if row else 0
                        if count > 0:
                            customer_master_count_by_style[style_text.upper()] = count
        except Exception as exc:
            print(f"[GlobalSearch] Failed to build customer master count map: {exc}")

        listing_maintenance_destinations_by_style = {}

        def add_listing_destination(style_value, label, path, param="search"):
            style_key = str(style_value or "").strip().upper()
            if not style_key:
                return
            destination = {"label": label, "path": path, "param": param}
            destinations = listing_maintenance_destinations_by_style.setdefault(style_key, [])
            if not any(d["path"] == destination["path"] and d.get("param") == destination.get("param") for d in destinations):
                destinations.append(destination)

        if not tagged_styles:
            try:
                from routes.seo.merchant_center import get_product_performance_sheet
                product_error_sheet = await get_product_performance_sheet(store="ALL", force=False, user=user)
                headers = [str(h or "").strip().lower() for h in product_error_sheet.get("headers", [])]
                style_idx = next((idx for idx, h in enumerate(headers) if h in {"style number", "style", "style_number"}), -1)
                for sheet_row in product_error_sheet.get("rows", []) or []:
                    values = sheet_row.get("values", []) or []
                    if style_idx >= 0 and style_idx < len(values):
                        add_listing_destination(values[style_idx], "Product Error", "/product-errors?tab=performance")
            except Exception as exc:
                print(f"[GlobalSearch] Failed to build product error style map: {exc}")

        candidate_styles = set(tagged_styles)
        candidate_styles.update(str(row["style"] or "").strip() for row in rows)

        if not tagged_styles:
            try:
                audit_inventory_rows = read_gviz_sheet("1_hoYOOAcoSUzdUkju2FGtJQdF_2pudisg0fm3fPqTQ8", gid=0, ttl=5 * 60)
                if audit_inventory_rows:
                    for candidate_style in candidate_styles:
                        if sheet_contains_style(candidate_style, audit_inventory_rows):
                            add_listing_destination(candidate_style, "Audit Inventory", "/product-errors?tab=audit-inventory")
            except Exception as exc:
                print(f"[GlobalSearch] Failed to build audit inventory style map: {exc}")

            try:
                from routes.seo.merchant_center import (
                    _cached_product_lookup_from_data_db,
                    _load_merchant_issue_csv_rows,
                    _merchant_issue_lookup_value,
                )
                product_lookup = _cached_product_lookup_from_data_db("TDO")
                for issue_row in _load_merchant_issue_csv_rows():
                    style_value = _merchant_issue_lookup_value(issue_row, product_lookup, "style")
                    if style_value:
                        add_listing_destination(style_value, "Error Overview", "/product-errors?tab=dashboard")
                    issue_blob = " ".join(str(issue_row.get(key) or "") for key in [
                        "Product ID",
                        "Title",
                        "Issue Code",
                        "Style",
                        "Description",
                        "Detail",
                        "Destination",
                        "Resolution",
                        "Vendor",
                        "Store",
                    ])
                    for candidate_style in candidate_styles:
                        if text_contains_style(candidate_style, issue_blob):
                            add_listing_destination(candidate_style, "Error Overview", "/product-errors?tab=dashboard")
            except Exception as exc:
                print(f"[GlobalSearch] Failed to build error overview style map: {exc}")

        result_styles = set()
        rows_by_style = {}
        for r in rows:
            style_key = str(r["style"] or "").strip().lower()
            if style_key and style_key not in rows_by_style:
                rows_by_style[style_key] = r

        for r in rows_by_style.values():
            style = r["style"]
            vendors_for_style = []
            for source_row in rows:
                if str(source_row["style"] or "").strip().lower() == str(style or "").strip().lower():
                    vendor_value = str(source_row["vendor"] or "").strip()
                    if vendor_value and vendor_value not in vendors_for_style:
                        vendors_for_style.append(vendor_value)
            vendor = ", ".join(vendors_for_style[:3]) or r["vendor"]
            result_styles.add(str(style).strip().lower())
            
            section_counts = {
                "products": 1,
                "returns": 0,
                "errors": 0,
                "customer_master": 0,
            }
            section_destinations = {
                "products": [{"label": "Products", "path": "/products", "param": "style"}],
                "returns": [],
                "errors": [],
                "customer_master": [],
            }
            active_sections = ["products", "returns", "errors", "customer_master"]
            
            # Check returns
            return_count = 0
            try:
                return_count = returns_count_by_style.get(str(style or "").strip().upper(), 0)
            except Exception:
                pass
            if return_count > 0:
                section_counts["returns"] = 1
                section_destinations["returns"] = [{"label": "Returns 90d", "path": "/returns?range=90d", "param": "search"}]
                
            # Check errors (GMC Issues)
            listing_destinations = list(listing_maintenance_destinations_by_style.get(str(style or "").strip().upper(), []))
            for col in ["tdo_product_id", "wdo_product_id", "kos_product_id", "im_product_id"]:
                pid = r[col]
                if pid and pid in gmc_issues_by_product:
                    add_listing_destination(style, "Error Overview", "/product-errors?tab=dashboard")
                    listing_destinations = list(listing_maintenance_destinations_by_style.get(str(style or "").strip().upper(), []))
                    break
            if listing_destinations:
                section_counts["errors"] = len(listing_destinations)
                section_destinations["errors"] = listing_destinations

            customer_master_count = customer_master_count_by_style.get(str(style or "").strip().upper(), 0)
            if customer_master_count > 0:
                section_counts["customer_master"] = 1
                section_destinations["customer_master"] = [{"label": "Customer Master", "path": "/customer-master", "param": "search"}]
                
            # Check dynamic sheets
            for sheet_key, sheet_rows in custom_sheets_data.items():
                sheet_count = count_style_in_sheet_rows(style, sheet_rows)
                if sheet_count > 0:
                    section = f"custom_sheet:{sheet_key}"
                    section_counts[section] = sheet_count
                    section_destinations[section] = [{"label": "Subsection", "path": f"/custom-sheet/{sheet_key}", "param": "search"}]
                    active_sections.append(section)
                
            results.append({
                "style_number": style,
                "vendor": vendor,
                "image_url": r["image_url"] or f"https://productscraper.dtlamarketing.com/images/tdo/{style}.jpg",
                "internal_tags": style_tags_map.get(style, []),
                "active_sections": active_sections,
                "section_counts": section_counts,
                "section_destinations": section_destinations
            })

        # Add subsection/custom-sheet-only matches, even when the style is not in dashboard.
        custom_sheet_meta_by_key = {sheet.get("sheet_key"): sheet for sheet in custom_sheets}
        for sheet_key, sheet_rows in custom_sheets_data.items():
            if not sheet_rows:
                continue
            headers = sheet_rows[0] if sheet_rows else []
            for row in sheet_rows[1:]:
                if not row_matches_query(row):
                    continue
                style = detect_style_from_row(row, headers)
                style_key = str(style).strip().lower()
                section = f"custom_sheet:{sheet_key}"
                existing = next((item for item in results if str(item["style_number"]).strip().lower() == style_key), None)
                sheet_count = count_style_in_sheet_rows(style, sheet_rows) or sum(1 for sheet_row in sheet_rows[1:] if row_matches_query(sheet_row))
                if existing:
                    if section not in existing["active_sections"]:
                        existing["active_sections"].append(section)
                    existing.setdefault("section_counts", {})[section] = sheet_count
                    existing.setdefault("section_destinations", {})[section] = [{"label": "Subsection", "path": f"/custom-sheet/{sheet_key}", "param": "search"}]
                    continue
                sheet_meta = custom_sheet_meta_by_key.get(sheet_key, {})
                vendor = detect_vendor_from_row(row, headers) or sheet_meta.get("label") or "Subsection"
                image_url = detect_image_from_row(row, headers)
                results.append({
                    "style_number": style,
                    "vendor": vendor,
                    "image_url": image_url or "/placeholder-image.png",
                    "internal_tags": style_tags_map.get(style, []),
                    "active_sections": [section],
                    "section_counts": {section: sheet_count},
                    "section_destinations": {section: [{"label": "Subsection", "path": f"/custom-sheet/{sheet_key}", "param": "search"}]}
                })
                result_styles.add(style_key)
                if len(results) >= 50:
                    break
            if len(results) >= 50:
                break
    except Exception as e:
        print(f"[GlobalSearch] Error: {e}")
        import traceback
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(e))
        
    cache_set(global_search_cache_key, results, ttl=60)
    return results


# â”€â”€ Todos â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
