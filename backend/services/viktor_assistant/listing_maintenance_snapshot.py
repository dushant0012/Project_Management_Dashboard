# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations


def _listing_maintenance_snapshot(question: str = "", tracker: SourceTracker | None = None) -> dict[str, Any]:
    lowered = (question or "").lower()
    order_terms = _extract_order_lookup_terms(question)
    try:
        from services.merchandising.vendor_list_service import get_vendor_list

        vendor_payload = get_vendor_list(force=False)
        vendor_rows = vendor_payload.get("rows") or []
        if tracker:
            tracker.add(section="Listing Maintenance", section_key="listing_maintenance", source="Vendor List sheet")

        def _max_days(row: dict[str, Any]) -> int:
            return max(
                int(row.get("days_since_1") or 0),
                int(row.get("days_since_2") or 0),
                int(row.get("days_since_3") or 0),
            )

        matched_vendor = ""
        for row in vendor_rows:
            designer = str(row.get("designer") or "").strip()
            if designer and designer.lower() in lowered:
                matched_vendor = designer
                break

        top_stale = sorted(vendor_rows, key=_max_days, reverse=True)[:12]
        zero_inventory = [row for row in vendor_rows if int(row.get("total_inv") or 0) == 0][:12]
        matched_rows = [row for row in vendor_rows if str(row.get("designer") or "").strip() == matched_vendor][:3]

        listing_health: dict[str, Any] = {"available": False}
        try:
            from services.listing_health_service import fetch_product_listing_health

            health_payload = fetch_product_listing_health(force_refresh=False)
            products = health_payload.get("products") or []
            if tracker:
                tracker.add(section="Listing Maintenance", section_key="listing_maintenance", source="Google Listing Health sheet")
            health_counts = {
                "critical": sum(1 for row in products if str(row.get("health") or "").lower() == "critical"),
                "needs_attention": sum(1 for row in products if str(row.get("health") or "").lower() == "attention"),
                "healthy": sum(1 for row in products if str(row.get("health") or "").lower() == "healthy"),
                "not_checked": sum(1 for row in products if str(row.get("health") or "").lower() == "notchecked"),
            }
            issue_rows = [row for row in products if row.get("issues")]
            listing_health = {
                "available": True,
                "period": health_payload.get("period"),
                "last_refresh": health_payload.get("last_refresh"),
                "total_products": health_payload.get("total_products") or len(products),
                "counts": health_counts,
                "top_issue_products": [
                    {
                        "sku": row.get("sku"),
                        "title": row.get("title"),
                        "vendor": row.get("vendor"),
                        "health": row.get("health"),
                        "google": row.get("google"),
                        "shopify": row.get("shopify"),
                        "priority": row.get("priority"),
                        "issues": [
                            {
                                "name": issue.get("name"),
                                "category": issue.get("category"),
                                "source": issue.get("source"),
                                "priority": issue.get("priority"),
                                "severity": issue.get("severity"),
                                "fix": issue.get("fix"),
                            }
                            for issue in (row.get("issues") or [])[:3]
                        ],
                    }
                    for row in issue_rows[:10]
                ],
            }
        except Exception as exc:
            listing_health = {"available": False, "error": str(exc)}

        oos: dict[str, Any] = {"available": False}
        try:
            from routes.wholesale_oos import _fetch as fetch_oos_queue

            oos_payload = fetch_oos_queue(refresh=False)
            orders = oos_payload.get("orders") or []
            try:
                from services.warehouse.shipping_summary_sheet import get_shipstation_summary_sheet
                sheet_payload = get_shipstation_summary_sheet(force_refresh=False)
            except Exception:
                sheet_payload = {}
            oos_sheet = sheet_payload.get("all_oos_items_sheet") or {}
            sheet_rows = oos_sheet.get("rows") or []

            def _sheet_cell(row: dict[str, Any], *keys: str) -> str:
                for key in keys:
                    value = row.get(key)
                    if value not in (None, ""):
                        return str(value).strip()
                return ""

            def _sheet_order(row: dict[str, Any]) -> str:
                return _sheet_cell(row, "Order #", "Order", "order", "order_number").lstrip("#").upper()

            def _is_oos_sheet_row(row: dict[str, Any]) -> bool:
                status = _sheet_cell(row, "Stock Status", "stock_status").upper()
                return "OUT OF STOCK" in status

            matched_sheet_rows = []
            if order_terms:
                term_set = {str(term).upper().lstrip("#") for term in order_terms}
                matched_sheet_rows = [row for row in sheet_rows if _sheet_order(row) in term_set][:30]

            flat_items: list[dict[str, Any]] = []
            for order in orders:
                for item in order.get("items") or []:
                    flat_items.append({
                        "order_number": order.get("order_number"),
                        "channel": order.get("channel"),
                        "store": order.get("store"),
                        "order_date": order.get("date"),
                        "status": order.get("status"),
                        "status_key": order.get("status_key"),
                        "decision": order.get("decision"),
                        "vendor": order.get("person") or "",
                        "sku": item.get("sku"),
                        "qty_ordered": item.get("qty_ordered"),
                        "qty_available": item.get("qty_available"),
                        "units_short": max(0, int(item.get("qty_ordered") or 0) - int(item.get("qty_available") or 0)),
                        "approved_sku": item.get("approved_sku"),
                        "approved_qty": item.get("approved_qty"),
                        "confirmed_by_manu": order.get("recounted"),
                        "recount": order.get("recounted"),
                        "note": order.get("comments") or order.get("customer_request") or order.get("ticket_id") or "",
                    })
            matched_oos_orders = []
            matched_oos_items = []
            if order_terms:
                term_set = {str(term).upper().lstrip("#") for term in order_terms}
                matched_oos_orders = [
                    order for order in orders
                    if str(order.get("order_number") or "").upper().lstrip("#") in term_set
                ][:5]
                matched_order_numbers = {str(order.get("order_number") or "").upper().lstrip("#") for order in matched_oos_orders}
                matched_oos_items = [
                    item for item in flat_items
                    if str(item.get("order_number") or "").upper().lstrip("#") in matched_order_numbers
                ][:30]

            oos = {
                "available": True,
                "sheet_url": oos_payload.get("sheet_url"),
                "fetched_at": oos_payload.get("fetched_at"),
                "cached": oos_payload.get("cached"),
                "totals": oos_payload.get("totals") or {},
                "facets": oos_payload.get("facets") or {},
                "sheet_url": sheet_payload.get("source_url") or oos_payload.get("sheet_url"),
                "all_oos_sheet_title": oos_sheet.get("title"),
                "all_oos_sheet_rows": len(sheet_rows),
                "all_oos_out_of_stock_rows": sum(1 for row in sheet_rows if _is_oos_sheet_row(row)),
                "matched_sheet_rows": matched_sheet_rows,
                "top_sheet_rows": [row for row in sheet_rows if _is_oos_sheet_row(row)][:20],
                "item_count": len(flat_items),
                "top_orders": [
                    {
                        "order_number": order.get("order_number"),
                        "channel": order.get("channel"),
                        "store": order.get("store"),
                        "date": order.get("date"),
                        "status": order.get("status"),
                        "decision": order.get("decision"),
                        "items_count": order.get("items_count"),
                        "units_short": order.get("units_short"),
                        "replacements_approved": order.get("replacements_approved"),
                        "person": order.get("person"),
                        "comments": order.get("comments"),
                        "ticket_id": order.get("ticket_id"),
                    }
                    for order in orders[:12]
                ],
                "top_items": flat_items[:20],
                "matched_orders": matched_oos_orders,
                "matched_items": matched_oos_items,
            }
            if tracker:
                tracker.add(section="Listing Maintenance", section_key="listing_maintenance", source="All OOS Items sheet")
        except Exception as exc:
            oos = {"available": False, "error": str(exc)}
        listing_manager: dict[str, Any] = {"available": False}
        try:
            from services.sheets import read_sheet

            def _clean_cell(value: Any) -> str:
                return str(value or "").strip()

            def _table_from_rows(raw_rows: list[list[Any]]) -> dict[str, Any]:
                rows = [[_clean_cell(cell) for cell in row] for row in raw_rows]
                rows = [row for row in rows if any(row)]
                if not rows:
                    return {"headers": [], "rows": []}
                headers = rows[0]
                out_rows = [
                    {header: row[idx] if idx < len(row) else "" for idx, header in enumerate(headers)}
                    for row in rows[1:]
                ]
                return {"headers": headers, "rows": out_rows}

            spreadsheet_id = settings.LISTING_OVERVIEW_SHEET_ID
            today_tab = settings.LISTING_OVERVIEW_TODAY_TAB
            mtd_tab = settings.LISTING_OVERVIEW_MTD_TAB
            today_table = _table_from_rows(read_sheet(spreadsheet_id, f"'{today_tab}'!A1:Z1000"))
            mtd_table = _table_from_rows(read_sheet(spreadsheet_id, f"'{mtd_tab}'!A1:Z400"))
            today_rows = today_table.get("rows") or []
            mtd_rows = mtd_table.get("rows") or []
            mtd_total = 0
            business_days = 0
            vendor_counts: dict[str, int] = {}
            for row in mtd_rows:
                try:
                    mtd_total += int(str(row.get("New Styles") or "0").replace(",", ""))
                except Exception:
                    pass
                if str(row.get("Weekday?") or "").lower() == "business day":
                    business_days += 1
                for part in str(row.get("Vendors Added") or "").split("|"):
                    if ":" not in part:
                        continue
                    vendor, count = part.rsplit(":", 1)
                    try:
                        vendor_counts[vendor.strip()] = vendor_counts.get(vendor.strip(), 0) + int(count.strip())
                    except Exception:
                        pass
            active_today = sum(1 for row in today_rows if str(row.get("Status") or "").lower() == "active")
            listing_manager = {
                "available": True,
                "source_url": f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit?gid=0#gid=0",
                "today_title": today_tab,
                "mtd_title": mtd_tab,
                "metrics": {
                    "today_listings": len(today_rows),
                    "today_active": active_today,
                    "mtd_new_styles": mtd_total,
                    "business_days": business_days,
                    "vendor_count": len(vendor_counts),
                },
                "top_vendors_mtd": [
                    {"vendor": vendor, "count": count}
                    for vendor, count in sorted(vendor_counts.items(), key=lambda item: item[1], reverse=True)[:10]
                ],
                "today_rows": today_rows[:12],
                "mtd_rows": mtd_rows[:12],
                "mtd_row_count": len(mtd_rows),
            }
            if tracker:
                tracker.add(section="Listing Maintenance", section_key="listing_maintenance", source="Listing Manager overview sheet")
        except Exception as exc:
            listing_manager = {"available": False, "error": str(exc)}
        inventory_update: dict[str, Any] = {"available": False}
        try:
            import asyncio
            from routes.seo.merchant_center import get_inventory_update_emails

            try:
                asyncio.get_running_loop()
                feed_payload = None
            except RuntimeError:
                feed_payload = asyncio.run(get_inventory_update_emails(user={"id": 0}))
            emails = (feed_payload or {}).get("emails") or []
            inventory_count = sum(1 for email in emails if email.get("attachment_kind") == "doc" or (email.get("attachment_kind") is None and email.get("has_attachments") is True))
            new_update_count = sum(1 for email in emails if email.get("matched_keywords"))
            designer_counts: dict[str, int] = {}
            for email in emails:
                designer = str(email.get("designer") or "Other")
                designer_counts[designer] = designer_counts.get(designer, 0) + 1
            inventory_update = {
                "available": True,
                "window_days": (feed_payload or {}).get("window_days"),
                "inboxes": (feed_payload or {}).get("inboxes") or [],
                "attachment_checks_pending": (feed_payload or {}).get("attachment_checks_pending") or 0,
                "counts": {
                    "items": len(emails),
                    "inventory": inventory_count,
                    "new_update": new_update_count,
                    "designers": len(designer_counts),
                },
                "designer_counts": dict(sorted(designer_counts.items(), key=lambda item: item[1], reverse=True)[:12]),
                "recent_emails": [
                    {
                        "ticket_id": email.get("ticket_id"),
                        "from": email.get("from"),
                        "subject": email.get("subject"),
                        "date": email.get("date"),
                        "status": email.get("status"),
                        "designer": email.get("designer"),
                        "has_attachments": email.get("has_attachments"),
                        "attachment_kind": email.get("attachment_kind"),
                        "matched_keywords": email.get("matched_keywords") or [],
                        "inventory_mention": email.get("inventory_mention"),
                        "snippet": email.get("snippet"),
                    }
                    for email in emails[:12]
                ],
            }
            if tracker:
                tracker.add(section="Listing Maintenance", section_key="listing_maintenance", source="Inventory Update emails")
        except Exception as exc:
            inventory_update = {"available": False, "error": str(exc)}
        missing_items: dict[str, Any] = {"available": False}
        try:
            with _connect(settings.DB_PATH) as conn:
                exists = _safe_scalar(conn, "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='verified_sources_missing_items'")
                if exists:
                    if tracker:
                        tracker.add_db_table("listing_maintenance", conn, "verified_sources_missing_items")
                    by_status_rows = _safe_rows(
                        conn,
                        "SELECT status AS label, COUNT(*) AS count FROM verified_sources_missing_items WHERE is_resolved = 0 GROUP BY status ORDER BY count DESC",
                        tracker=tracker,
                        section_key="listing_maintenance",
                    )
                    by_status = {str(row.get("label") or "Unknown"): int(row.get("count") or 0) for row in by_status_rows}
                    color_rows = conn.execute(
                        "SELECT missing_colors FROM verified_sources_missing_items WHERE status = 'missing_colors' AND is_resolved = 0"
                    ).fetchall()
                    missing_color_variants = 0
                    for color_row in color_rows:
                        try:
                            raw_colors = color_row["missing_colors"] if hasattr(color_row, "keys") else color_row[0]
                            parsed = json.loads(raw_colors or "[]")
                            if isinstance(parsed, list):
                                missing_color_variants += len(parsed)
                        except Exception:
                            pass
                    total_open = _safe_scalar(conn, "SELECT COUNT(*) FROM verified_sources_missing_items WHERE is_resolved = 0", tracker=tracker, section_key="listing_maintenance") or 0
                    resolved = _safe_scalar(conn, "SELECT COUNT(*) FROM verified_sources_missing_items WHERE is_resolved = 1", tracker=tracker, section_key="listing_maintenance") or 0
                    active_vendors = _safe_scalar(conn, "SELECT COUNT(DISTINCT vendor) FROM verified_sources_missing_items", tracker=tracker, section_key="listing_maintenance") or 0
                    last_synced_at = _safe_scalar(conn, "SELECT MAX(last_synced_at) FROM verified_sources_missing_items", tracker=tracker, section_key="listing_maintenance")
                    vendor_counts = _safe_rows(
                        conn,
                        """
                        SELECT vendor, COUNT(*) AS total,
                               SUM(status = 'not_carried') AS not_carried,
                               SUM(status = 'missing_colors') AS missing_colors,
                               SUM(status = 'out_of_stock') AS out_of_stock
                        FROM verified_sources_missing_items
                        WHERE is_resolved = 0
                        GROUP BY vendor
                        ORDER BY total DESC
                        LIMIT 12
                        """,
                        tracker=tracker,
                        section_key="listing_maintenance",
                    )
                    top_items = _safe_rows(
                        conn,
                        """
                        SELECT style_number, title, vendor, competitor_name, status, missing_colors,
                               competitor_price, tdo_price, sheet_note, sheet_done, first_seen_at
                        FROM verified_sources_missing_items
                        WHERE is_resolved = 0
                        ORDER BY CASE status WHEN 'not_carried' THEN 0 WHEN 'out_of_stock' THEN 1 ELSE 2 END,
                                 vendor, style_number
                        LIMIT 15
                        """,
                        tracker=tracker,
                        section_key="listing_maintenance",
                    )
                    for item in top_items:
                        try:
                            parsed = json.loads(item.get("missing_colors") or "[]")
                            item["missing_colors"] = parsed if isinstance(parsed, list) else []
                        except Exception:
                            item["missing_colors"] = []
                    missing_items = {
                        "available": True,
                        "counts": {
                            "actionable_total": int(by_status.get("not_carried", 0)) + int(by_status.get("missing_colors", 0)),
                            "not_carried": int(by_status.get("not_carried", 0)),
                            "missing_color_variants": int(missing_color_variants),
                            "styles_with_missing_colors": int(by_status.get("missing_colors", 0)),
                            "out_of_stock": int(by_status.get("out_of_stock", 0)),
                            "active_vendors": int(active_vendors),
                            "resolved_or_hidden": int(resolved),
                            "open_total_all_statuses": int(total_open),
                        },
                        "status_counts": by_status,
                        "top_vendors": vendor_counts,
                        "top_items": top_items,
                        "last_synced_at": last_synced_at,
                    }
        except Exception as exc:
            missing_items = {"available": False, "error": str(exc)}
        return {
            "available": True,
            "title": "Listing Maintenance",
            "vendor_list": {
                "summary": vendor_payload.get("summary") or {},
                "alerts": (vendor_payload.get("alerts") or [])[:12],
                "top_stale_vendors": [
                    {
                        "designer": row.get("designer"),
                        "current_date": row.get("current_date"),
                        "new_style_check_date": row.get("last_checked_1"),
                        "days_since_new_style_check": row.get("days_since_1"),
                        "inventory_checked_date": row.get("last_checked_2"),
                        "days_since_inventory_checked": row.get("days_since_2"),
                        "total_inventory_count": row.get("total_inv"),
                        "missing_style_check_date": row.get("last_checked_3"),
                        "days_since_missing_style_check": row.get("days_since_3"),
                        "sold_30d": row.get("sold_30d"),
                        "max_days_since_check": _max_days(row),
                    }
                    for row in top_stale
                ],
                "zero_inventory_vendors": [
                    {
                        "designer": row.get("designer"),
                        "current_date": row.get("current_date"),
                        "total_inventory_count": row.get("total_inv"),
                        "days_since_inventory_checked": row.get("days_since_2"),
                        "days_since_missing_style_check": row.get("days_since_3"),
                        "sold_30d": row.get("sold_30d"),
                    }
                    for row in zero_inventory
                ],
                "matched_vendor": matched_vendor,
                "matched_vendor_rows": [
                    {
                        "designer": row.get("designer"),
                        "current_date": row.get("current_date"),
                        "new_style_check_date": row.get("last_checked_1"),
                        "days_since_new_style_check": row.get("days_since_1"),
                        "inventory_checked_date": row.get("last_checked_2"),
                        "days_since_inventory_checked": row.get("days_since_2"),
                        "total_inventory_count": row.get("total_inv"),
                        "missing_style_check_date": row.get("last_checked_3"),
                        "days_since_missing_style_check": row.get("days_since_3"),
                        "sold_30d": row.get("sold_30d"),
                    }
                    for row in matched_rows
                ],
            },
            "listing_health": listing_health,
            "missing_items": missing_items,
            "inventory_update": inventory_update,
            "listing_manager": listing_manager,
            "oos": oos,
            "note": "Use this for Listing Maintenance / product-errors questions: Vendor List counts, stale checks, zero inventory, per-designer check dates, missing style checks, Missing Items from Verified Sources, Inventory Update email feed, Listing Manager overview, OOS / All OOS Items, audit inventory, and Google Listing Health products/issues.",
        }
    except Exception as exc:
        return {"available": False, "error": str(exc)}


def _history_mentions_listing_maintenance(history: list[dict[str, Any]] | None) -> bool:
    for item in reversed(history or []):
        if not isinstance(item, dict):
            continue
        content = str(item.get("content") or "")
        if _is_listing_maintenance_question(content) or "Listing Maintenance" in content or "Vendor List sheet" in content:
            return True
    return False


def _format_listing_vendor(row: dict[str, Any]) -> str:
    return (
        f"{row.get('designer') or '-'} | Inv {row.get('total_inventory_count', row.get('total_inv', 0))} | "
        f"New style {row.get('days_since_new_style_check', row.get('days_since_1', 0))}d | "
        f"Inventory {row.get('days_since_inventory_checked', row.get('days_since_2', 0))}d | "
        f"Missing style {row.get('days_since_missing_style_check', row.get('days_since_3', 0))}d | "
        f"Sold 30d {row.get('sold_30d', 0)}"
    )

SOP_DEPARTMENT_TABS = [
    "SOP", "Customer Service", "AI Team", "Content", "Finance", "Klaviyo", "Listings", "Marketing",
    "Marketplaces", "Operations", "Remote", "Returns", "Reviews", "Shipping", "Social Media", "W List", "First Overview",
]


def _is_sop_question(question: str) -> bool:
    lowered = (question or "").lower()
    if "stylehub" in lowered or "dropship" in lowered or "shipstation" in lowered:
        return False
    keywords = (
        "sop", "standard operating", "daily task", "daily tasks", "sop task", "sop tasks",
        "prepare listings", "update inventory", "check missing styles", "product listings",
        "wholesale listings", "marketplace listings", "listing errors", "first overview",
        "ai team sheet", "responsibility tracker", "task owner", "task doer", "task frequency", "task priority",
    )
    return any(keyword in lowered for keyword in keywords)


def _history_mentions_sop(history: list[dict[str, Any]] | None) -> bool:
    for item in reversed(history or []):
        if not isinstance(item, dict):
            continue
        content = str(item.get("content") or "")
        if _is_sop_question(content) or "SOP summary" in content:
            return True
    return False


def _sop_search_term(question: str) -> str:
    lowered = (question or "").lower()
    if any(term in lowered for term in ("all tabs", "all department", "all departments", "summary", "overview")):
        return ""
    ignored = {"sop", "summary", "tasks", "task", "daily", "today", "all", "department", "departments", "tabs", "data", "this"}

    def clean_value(value: str) -> str:
        value = value.strip().strip("#.,:;()[]{}?")
        value = re.sub(r"\b(?:this|the|sop|task)\b", " ", value, flags=re.I)
        return re.sub(r"\s+", " ", value).strip()

    task_lookup_patterns = [
        r"(?:who\s+is|who's)\s+(.{2,80}?)\s+(?:this\s+)?(?:sop\s+)?(?:task\s+)?(?:owner|doer|spot[\s-]?checker)\b",
        r"(?:who\s+owns|owner\s+of|doer\s+of|spot[\s-]?checker\s+of)\s+(?:the\s+)?(?:sop\s+)?(?:task\s+)?(.{2,80})",
        r"(?:owner|doer|frequency|priority)\s+(?:for\s+|of\s+)?(?:the\s+)?(?:sop\s+)?(?:task\s+)?(.{2,60})",
        r"(.{2,80}?)\s+(?:sop\s+)?(?:task\s+)?(?:owner|doer|frequency|priority)\b",
    ]
    for pattern in task_lookup_patterns:
        match = re.search(pattern, question or "", re.I)
        if match:
            value = clean_value(match.group(1))
            if value and value.lower() not in ignored:
                return value

    for dept in SOP_DEPARTMENT_TABS:
        if dept.lower() == "sop":
            if "sop tab" in lowered or "department sop" in lowered:
                return dept
            continue
        if dept.lower() in lowered:
            return dept

    general_patterns = [
        r"(?:find|show|search|detail|details?)\s+(?:sop\s+)?(?:task\s+)?(.{3,80})",
    ]
    for pattern in general_patterns:
        match = re.search(pattern, question or "", re.I)
        if match:
            value = clean_value(match.group(1))
            if value and value.lower() not in ignored:
                return value
    return ""


def _sop_status_counts(tasks: list[dict[str, Any]]) -> dict[str, int]:
    counts: dict[str, int] = {"open": 0, "in_progress": 0, "done": 0, "pending": 0}
    for task in tasks:
        status = ((task.get("status") or {}).get("status") if isinstance(task.get("status"), dict) else None) or "pending"
        if status == "on_hold":
            status = "pending"
        counts[status] = counts.get(status, 0) + 1
    return counts


def _sop_snapshot(question: str = "", tracker: SourceTracker | None = None) -> dict[str, Any]:
    try:
        from routes.sop_sheet import SHEET_TAB as LISTINGS_SOP_TAB, _daily_state, _is_daily, _read_tasks, _seed_daily
        from routes.tdo_sop import get_tdo_sop_sheet

        today = date.today().isoformat()
        search_term = _sop_search_term(question)
        base_tasks = _read_tasks(refresh=False)
        _seed_daily(today, base_tasks)
        daily_state = _daily_state(today)
        listing_rows: list[dict[str, Any]] = []
        for task in base_tasks:
            task_state = daily_state.get((task.get("task"), ""))
            listing_rows.append({
                "department": "SOP", "task": task.get("task"), "subtask": "", "description": task.get("description"),
                "owner": task.get("owner"), "spot_checker": task.get("spot_checker"), "frequency": task.get("often"),
                "priority": "Medium", "today": "Open" if _is_daily(task.get("often") or "") else "-",
                "status": (task_state or {}).get("status") if task_state else "pending", "subtask_count": len(task.get("subtasks") or []),
            })
        tracker_rows: list[dict[str, Any]] = []
        tracker_errors: list[str] = []
        try:
            payload = get_tdo_sop_sheet(owner=None, doer=None, department=None, frequency=None, week_start=None, refresh=False, user={"role": "admin", "id": 1})
            headers = [str(h or "").strip() for h in (payload.get("headers") or [])]
            def idx_contains(*names: str, default: int = -1) -> int:
                for i, h in enumerate(headers):
                    hl = h.lower()
                    if any(name.lower() in hl for name in names):
                        return i
                return default
            idx_task = idx_contains("task", default=1)
            idx_owner = idx_contains("owner", "final approval", default=2)
            idx_doer = idx_contains("doer", default=3)
            idx_desc = idx_contains("description", "desc", default=4)
            idx_dept = idx_contains("department", default=6)
            idx_freq = idx_contains("frequency", default=7)
            for row in payload.get("rows") or []:
                values = row.get("values") or []
                def val(i: int) -> str:
                    return re.sub(r"\s+", " ", str(values[i]).strip()) if 0 <= i < len(values) else ""
                dept = val(idx_dept) or "Unassigned"
                tracker_rows.append({
                    "department": dept, "task": val(idx_task) or f"Tracker row {row.get('sheet_row')}", "subtask": "",
                    "description": val(idx_desc), "owner": val(idx_owner), "doer": val(idx_doer), "frequency": val(idx_freq),
                    "priority": "-", "today": "-", "status": "tracker", "sheet_row": row.get("sheet_row"),
                })
        except Exception as exc:
            tracker_errors.append(str(exc))
        all_rows = listing_rows + tracker_rows
        lowered = (question or "").lower()
        query = search_term.lower()
        if query and query.lower() not in {d.lower() for d in SOP_DEPARTMENT_TABS}:
            matched = [r for r in all_rows if query in " ".join(str(r.get(k) or "") for k in ("department", "task", "subtask", "description", "owner", "doer", "frequency", "priority")).lower()]
        elif query:
            matched = [r for r in all_rows if str(r.get("department") or "").lower() == query]
        else:
            matched = all_rows
        department_counts = {dept: 0 for dept in SOP_DEPARTMENT_TABS}
        for row in all_rows:
            dept = str(row.get("department") or "Unassigned")
            department_counts[dept] = department_counts.get(dept, 0) + 1
        frequency_counts: dict[str, int] = {}
        owner_counts: dict[str, int] = {}
        for row in matched:
            freq = re.sub(r"\s+", " ", str(row.get("frequency") or "-"))
            owner = re.sub(r"\s+", " ", str(row.get("owner") or row.get("doer") or "-"))
            frequency_counts[freq] = frequency_counts.get(freq, 0) + 1
            owner_counts[owner] = owner_counts.get(owner, 0) + 1
        if tracker:
            tracker.add(section="SOP", section_key="sop", source="Listings SOP Google Sheet / TDO Responsibility Tracker")
        return {
            "available": True,
            "date": today,
            "query": search_term or None,
            "tabs": SOP_DEPARTMENT_TABS,
            "counts": {
                "tabs": len(SOP_DEPARTMENT_TABS), "tasks_total": len(all_rows), "matched_tasks": len(matched),
                "rows_shown": min(len(matched), 30), "listing_sop_tasks": len(listing_rows), "tracker_tasks": len(tracker_rows),
                "daily_today": sum(1 for r in listing_rows if str(r.get("frequency") or "").lower() == "daily"),
            },
            "status_counts": _sop_status_counts(listing_rows),
            "department_counts": department_counts,
            "frequency_counts": frequency_counts,
            "owner_counts": owner_counts,
            "rows": matched[:30],
            "errors": tracker_errors,
            "sheet_tab": LISTINGS_SOP_TAB,
            "note": "Use this for SOP questions across all visible tabs/departments, including daily tasks, task/subtask details, owner, spot checker, frequency, priority, today status, and TDO Responsibility Tracker rows.",
        }
    except Exception as exc:
        return {"available": False, "error": str(exc)}


def _format_sop_row(row: dict[str, Any]) -> str:
    return " | ".join([
        str(row.get("department") or "-"),
        str(row.get("task") or "-")[:80] or "-",
        str(row.get("description") or "-")[:100] or "-",
        re.sub(r"\s+", " ", str(row.get("owner") or "-")),
        re.sub(r"\s+", " ", str(row.get("doer") or row.get("spot_checker") or "-")),
        str(row.get("frequency") or "-"),
        str(row.get("today") or "-"),
        str(row.get("priority") or "-"),
        f"Subtasks {row.get('subtask_count') or 0}",
    ])


def _sop_native_answer(question: str) -> dict[str, Any]:
    snapshot = _sop_snapshot(question)
    provenance = [{"section": "SOP", "tool": "native", "source": "Listings SOP Google Sheet / TDO Responsibility Tracker"}]
    if not snapshot.get("available"):
        return {
            "answer": f"I could not load SOP data: {snapshot.get('error') or 'unknown error'}",
            "sections": ["SOP"],
            "provenance": provenance,
            "viktor": {"native_answer": True},
            "context_preview": json.dumps({"sop": snapshot}, ensure_ascii=False, default=str)[:1200],
        }
    counts = snapshot.get("counts") or {}
    lines = [
        "SOP summary:",
        f"- Department tabs: {counts.get('tabs', 0)}",
        f"- Total tasks: {counts.get('tasks_total', 0)}",
        f"- Matched tasks: {counts.get('matched_tasks', 0)}",
        f"- Rows shown: {counts.get('rows_shown', 0)}",
        f"- Listing SOP tasks: {counts.get('listing_sop_tasks', 0)}",
        f"- Responsibility tracker tasks: {counts.get('tracker_tasks', 0)}",
        f"- Daily today: {counts.get('daily_today', 0)}",
    ]
    lines.append("\nInsights:")
    lines.append(f"- Visible tabs covered: {', '.join(snapshot.get('tabs') or [])}")
    lines.append(f"- Department mix: {_format_count_map(snapshot.get('department_counts') or {})}")
    lines.append(f"- Frequency mix: {_format_count_map(snapshot.get('frequency_counts') or {})}")
    lines.append(f"- Owner/doer mix: {_format_count_map(snapshot.get('owner_counts') or {})}")
    if snapshot.get("errors"):
        lines.append(f"- Some SOP sub-source could not load: {'; '.join(snapshot.get('errors') or [])[:180]}")
    rows = snapshot.get("rows") or []
    if rows:
        lines.append("\nSOP task rows:")
        for row in rows[:30]:
            lines.append(f"- {_format_sop_row(row)}")
    return {
        "answer": "\n".join(lines),
        "sections": ["SOP"],
        "provenance": provenance,
        "viktor": {"native_answer": True},
        "context_preview": json.dumps({"sop": snapshot}, ensure_ascii=False, default=str)[:1200],
    }


def build_dashboard_context_with_provenance(question: str) -> tuple[str, list[dict[str, str]]]:
    lowered = (question or "").lower()
    is_customer_order_question = any(word in lowered for word in ("customer", "order", "orders", "revenue", "spend"))
    is_customer_service_question = _needs_customer_service_mcp(question)
    is_missed_calls_question = _is_missed_calls_question(question)
    is_chargeback_risk_question = _is_chargeback_risk_question(question)
    is_risky_orders_question = _is_risky_orders_question(question)
    is_preorder_dashboard_question = _is_preorder_dashboard_question(question)
    is_shipstation_exceptions_question = _is_shipstation_exceptions_question(question)
    is_reviews_dashboard_question = _is_reviews_dashboard_question(question)
    is_returns_dashboard_question = _is_returns_dashboard_question(question)
    is_social_media_question = _is_social_media_question(question)
    is_stylehub_question = _is_stylehub_question(question)
    is_sop_question = _is_sop_question(question)
    is_collection_question = _is_collection_question(question)
    is_ads_department_question = _is_ads_department_question(question)
    is_content_dashboard_question = _is_content_dashboard_question(question)
    is_seo_dashboard_question = _is_seo_dashboard_question(question)
    is_listing_maintenance_question = _is_listing_maintenance_question(question)
    is_viktor_logs_question = _is_viktor_logs_question(question)
    is_dropship_checker_question = _is_dropship_checker_question(question)
    is_klaviyo_question = any(word in lowered for word in ("klaviyo", "campaign", "email", "flow", "message", "open rate", "click rate", "subscriber"))
    tracker = SourceTracker()

    if is_klaviyo_question:
        klaviyo = _klaviyo_snapshot(question, tracker=tracker)
        if klaviyo.get("requested_scope") == "all_stores":
            klaviyo = {
                "available": klaviyo.get("available"),
                "note": klaviyo.get("note"),
                "requested_scope": klaviyo.get("requested_scope"),
                "requested_day_bucket": klaviyo.get("requested_day_bucket") or 90,
                "all_store_top_rows": klaviyo.get("all_store_top_rows"),
                "all_store_views": klaviyo.get("all_store_views"),
            }
        elif klaviyo.get("requested_store"):
            klaviyo = {
                "available": klaviyo.get("available"),
                "note": klaviyo.get("note"),
                "requested_store": klaviyo.get("requested_store"),
                "requested_day_bucket": klaviyo.get("requested_day_bucket"),
                "klaviyo_store_view": klaviyo.get("klaviyo_store_view"),
            }
        snapshot = {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "klaviyo": klaviyo,
            "context_note": "For store-specific campaign questions, use klaviyo.klaviyo_store_view.rows first. Those rows are the same store/day-bucket data shown in the Klaviyo Message Performance Log.",
        }
    else:
        snapshot = {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "top_customers": _top_customers_snapshot(question, limit=10, tracker=tracker),
            "customers": _customer_master_snapshot(question, tracker=tracker),
            "dashboard_json": _dashboard_json_snapshot(tracker=tracker),
            "products": _product_snapshot(question, tracker=tracker),
            "operations": _operations_snapshot(tracker=tracker),
            "customer_service": _customer_service_snapshot(question, tracker=tracker) if is_customer_service_question else {"available": False, "omitted": "not a customer-service question"},
            "chargeback_risk": _chargeback_risk_snapshot(tracker=tracker) if is_chargeback_risk_question else {"available": False, "omitted": "not a chargeback-risk question"},
            "risky_orders": _risky_orders_snapshot(tracker=tracker) if is_risky_orders_question else {"available": False, "omitted": "not a risky-orders question"},
            "preorder_dashboard": _preorder_dashboard_snapshot(tracker=tracker) if is_preorder_dashboard_question else {"available": False, "omitted": "not a preorder-dashboard question"},
            "shipstation_exceptions": _shipstation_exceptions_snapshot(tracker=tracker) if is_shipstation_exceptions_question else {"available": False, "omitted": "not a shipstation-exceptions question"},
            "reviews": _reviews_dashboard_snapshot(tracker=tracker) if is_reviews_dashboard_question else {"available": False, "omitted": "not a reviews question"},
            "returns": _returns_snapshot(question, tracker=tracker) if is_returns_dashboard_question else {"available": False, "omitted": "not a returns question"},
            "social_media": _social_media_snapshot(question, tracker=tracker) if is_social_media_question else {"available": False, "omitted": "not a social-media question"},
            "stylehub": _stylehub_snapshot(question, tracker=tracker) if is_stylehub_question else {"available": False, "omitted": "not a stylehub question"},
            "sop": _sop_snapshot(question, tracker=tracker) if is_sop_question else {"available": False, "omitted": "not a sop question"},
            "collection": _collection_snapshot(question, tracker=tracker) if is_collection_question else {"available": False, "omitted": "not a collection question"},
            "ads": _ads_department_snapshot(question, tracker=tracker) if is_ads_department_question else {"available": False, "omitted": "not an ads question"},
            "content": _content_dashboard_snapshot(question, tracker=tracker) if is_content_dashboard_question else {"available": False, "omitted": "not a content question"},
            "seo": _seo_dashboard_snapshot(question, tracker=tracker) if is_seo_dashboard_question else {"available": False, "omitted": "not an seo question"},
            "listing_maintenance": _listing_maintenance_snapshot(question, tracker=tracker) if is_listing_maintenance_question else {"available": False, "omitted": "not a listing-maintenance question"},
            "viktor_logs": _viktor_logs_snapshot(question, tracker=tracker) if is_viktor_logs_question else {"available": False, "omitted": "not a viktor-logs question"},
            "dropship_checker": _dropship_checker_snapshot(question, tracker=tracker) if is_dropship_checker_question else {"available": False, "omitted": "not a dropship-checker question"},
            "missed_calls": _missed_calls_snapshot(tracker=tracker) if is_missed_calls_question else {"available": False, "omitted": "not a missed-calls question"},
        }

    if is_seo_dashboard_question and not is_klaviyo_question and not is_missed_calls_question and not is_chargeback_risk_question and not is_risky_orders_question and not is_preorder_dashboard_question and not is_shipstation_exceptions_question and not is_reviews_dashboard_question and not is_ads_department_question and not is_content_dashboard_question and not is_listing_maintenance_question:
        snapshot = {
            "generated_at": snapshot.get("generated_at"),
            "seo": snapshot.get("seo"),
            "context_note": "SEO Dashboard questions should be answered from seo first. Use summary totals, by_category/by_severity/by_resource_type, and top_issues for affected URLs.",
        }
    if is_content_dashboard_question and not is_klaviyo_question and not is_missed_calls_question and not is_chargeback_risk_question and not is_risky_orders_question and not is_preorder_dashboard_question and not is_shipstation_exceptions_question and not is_reviews_dashboard_question and not is_ads_department_question and not is_listing_maintenance_question:
        snapshot = {
            "generated_at": snapshot.get("generated_at"),
            "content": snapshot.get("content"),
            "context_note": "Content Dashboard questions should be answered from content first. Use counts for KPI tiles, status/type/employee breakdowns for filters, pending_content for work queue, and top_reviewed/low_reviewed for quality examples.",
        }
    if is_social_media_question and not is_klaviyo_question and not is_missed_calls_question and not is_chargeback_risk_question and not is_risky_orders_question and not is_preorder_dashboard_question and not is_shipstation_exceptions_question and not is_reviews_dashboard_question and not is_ads_department_question and not is_content_dashboard_question and not is_listing_maintenance_question and not is_collection_question:
        snapshot = {
            "generated_at": snapshot.get("generated_at"),
            "social_media": snapshot.get("social_media"),
            "context_note": "Social Media questions should be answered from social_media first. Use totals/platform_counts for summary cards, top_posts_by_likes/top_posts_by_views/top_posts_by_comments for rankings, and recent_posts for latest posts.",
        }
    if is_collection_question and not is_sop_question and not is_klaviyo_question and not is_missed_calls_question and not is_chargeback_risk_question and not is_risky_orders_question and not is_preorder_dashboard_question and not is_shipstation_exceptions_question and not is_reviews_dashboard_question and not is_ads_department_question and not is_content_dashboard_question and not is_listing_maintenance_question and not is_social_media_question:
        snapshot = {
            "generated_at": snapshot.get("generated_at"),
            "collection": snapshot.get("collection"),
            "context_note": "Collection questions should be answered from collection first. Use counts for KPI cards, top_by_products/top_by_ga4_views/top_by_semrush_views/best_ga4_rank/best_semrush_rank/missing_image_alt for rankings, and matched_collections for name or handle lookups.",
        }
    if is_listing_maintenance_question and not is_klaviyo_question and not is_missed_calls_question and not is_chargeback_risk_question and not is_risky_orders_question and not is_preorder_dashboard_question and not is_shipstation_exceptions_question and not is_reviews_dashboard_question and not is_ads_department_question and not is_content_dashboard_question and not is_seo_dashboard_question:
        snapshot = {
            "generated_at": snapshot.get("generated_at"),
            "listing_maintenance": snapshot.get("listing_maintenance"),
            "context_note": "Listing Maintenance questions should be answered from listing_maintenance first. Use vendor_list.summary for KPI chips, top_stale_vendors for stale vendor rows, zero_inventory_vendors for zero inventory, matched_vendor_rows for designer details, and listing_health for Google Listing Health issues.",
        }
    if is_viktor_logs_question and not is_klaviyo_question and not is_missed_calls_question and not is_chargeback_risk_question and not is_risky_orders_question and not is_preorder_dashboard_question and not is_shipstation_exceptions_question and not is_reviews_dashboard_question and not is_ads_department_question and not is_content_dashboard_question and not is_seo_dashboard_question and not is_listing_maintenance_question and not is_dropship_checker_question:
        snapshot = {
            "generated_at": snapshot.get("generated_at"),
            "viktor_logs": snapshot.get("viktor_logs"),
            "context_note": "Viktor Logs questions should be answered from viktor_logs first. Use counts and status_counts for summaries, blocked_workflows/ready_workflows for queues, and recent_run_history/recent_prompt_history for history questions.",
        }
    if is_dropship_checker_question and not is_klaviyo_question and not is_missed_calls_question and not is_chargeback_risk_question and not is_risky_orders_question and not is_preorder_dashboard_question and not is_shipstation_exceptions_question and not is_reviews_dashboard_question and not is_ads_department_question and not is_content_dashboard_question and not is_seo_dashboard_question and not is_listing_maintenance_question:
        snapshot = {
            "generated_at": snapshot.get("generated_at"),
            "dropship_checker": snapshot.get("dropship_checker"),
            "context_note": "Dropship Checker questions should be answered from dropship_checker first. Use matched_order_rows and matched_detail_rows for order/SKU/style lookups, wdo_status_counts for summaries, and recent_order_rows for examples.",
        }
    if is_missed_calls_question and not is_klaviyo_question:
        snapshot = {
            "generated_at": snapshot.get("generated_at"),
            "missed_calls": snapshot.get("missed_calls"),
            "context_note": "Missed Calls questions should be answered from missed_calls first. Use totals for KPI tiles and daily/highlights for trends.",
        }

    if is_chargeback_risk_question and not is_klaviyo_question and not is_missed_calls_question:
        snapshot = {
            "generated_at": snapshot.get("generated_at"),
            "chargeback_risk": snapshot.get("chargeback_risk"),
            "context_note": "Chargeback Risk questions should be answered from chargeback_risk first. Use counts for the tiles and top_cases for examples.",
        }


    if is_risky_orders_question and not is_klaviyo_question and not is_missed_calls_question and not is_chargeback_risk_question:
        snapshot = {
            "generated_at": snapshot.get("generated_at"),
            "risky_orders": snapshot.get("risky_orders"),
            "context_note": "Risky Orders questions should be answered from risky_orders first. Use counts/summary for KPI tiles and top_orders for examples.",
        }

    if is_shipstation_exceptions_question and not is_klaviyo_question and not is_missed_calls_question and not is_chargeback_risk_question and not is_risky_orders_question and not is_preorder_dashboard_question and not is_content_dashboard_question and not is_seo_dashboard_question:
        snapshot = {
            "generated_at": snapshot.get("generated_at"),
            "shipstation_exceptions": snapshot.get("shipstation_exceptions"),
            "context_note": "ShipStation Exceptions questions should be answered from shipstation_exceptions first. Use counts/summary for KPI tiles, breakdowns for filters, and top_exceptions for examples.",
        }

    if is_preorder_dashboard_question and not is_klaviyo_question and not is_missed_calls_question and not is_chargeback_risk_question and not is_risky_orders_question:
        snapshot = {
            "generated_at": snapshot.get("generated_at"),
            "preorder_dashboard": snapshot.get("preorder_dashboard"),
            "context_note": "Pre-Order Dashboard questions should be answered from preorder_dashboard first. Use summary for tiles, pipelines for workflow counts, and top_orders for examples.",
        }

    if is_customer_service_question and not is_klaviyo_question and not is_chargeback_risk_question and not is_missed_calls_question and not is_risky_orders_question and not is_preorder_dashboard_question and not is_shipstation_exceptions_question and not is_content_dashboard_question and not is_seo_dashboard_question and not is_listing_maintenance_question:
        operations = snapshot.get("operations") or {}
        snapshot = {
            "generated_at": snapshot.get("generated_at"),
            "customer_service": snapshot.get("customer_service"),
            "operations": {
                "available": operations.get("available"),
                "table_counts": operations.get("table_counts", {}),
            },
            "context_note": "Customer Service questions should be answered from customer_service first. Use common_issues for issue rankings, repeat_questions for recurring FAQ/repeat question answers, and kpis for totals/open/solved/response-time metrics.",
        }
    if is_ads_department_question and not is_klaviyo_question:
        snapshot = {
            "generated_at": snapshot.get("generated_at"),
            "ads": snapshot.get("ads"),
            "context_note": "Ads Department questions should be answered from ads first. Use kpis for totals (spend, roas, cpa, cpc, purchases), top_campaigns_by_spend/top_campaigns_by_roas for top campaigns, wasted_spend_campaigns for wasted spend, and campaign_issues for alerts.",
        }
    if is_customer_order_question and not is_klaviyo_question and not is_customer_service_question and not is_risky_orders_question and not is_preorder_dashboard_question and not is_shipstation_exceptions_question and not is_content_dashboard_question and not is_seo_dashboard_question and not is_listing_maintenance_question and not is_ads_department_question:
        products = snapshot.get("products") or {}
        snapshot["dashboard_json"] = {"available": snapshot.get("dashboard_json", {}).get("available"), "omitted": "not needed for customer/order question"}
        snapshot["products"] = {
            "available": products.get("available"),
            "question_product_matches": products.get("question_product_matches", [])[:4],
        }
        operations = snapshot.get("operations") or {}
        snapshot["operations"] = {
            "available": operations.get("available"),
            "table_counts": operations.get("table_counts", {}),
        }
    text = json.dumps(snapshot, ensure_ascii=False, default=str, indent=2)
    if len(text) > MAX_CONTEXT_CHARS:
        text = text[:MAX_CONTEXT_CHARS] + "\n...TRUNCATED..."
    active_section_keys = {
        key
        for key, value in snapshot.items()
        if key not in {"generated_at", "context_note"}
        and isinstance(value, dict)
        and value.get("available") is True
        and not value.get("omitted")
    }
    return text, tracker.provenance(active_section_keys)


def build_dashboard_context_with_sections(question: str) -> tuple[str, list[str]]:
    context, provenance = build_dashboard_context_with_provenance(question)
    return context, sections_from_provenance(provenance)


def build_dashboard_context(question: str) -> str:
    context, _sections = build_dashboard_context_with_sections(question)
    return context


def _headers() -> dict[str, str]:
    if not settings.VIKTOR_API_KEY:
        raise RuntimeError("VIKTOR_API_KEY is not configured in backend/.env")
    return {
        "Authorization": f"Bearer {settings.VIKTOR_API_KEY}",
        "Accept": "application/json",
        "Content-Type": "application/json",
    }


def _base_url() -> str:
    return (settings.VIKTOR_API_BASE_URL or "https://api.viktor.com/api/public/v1").rstrip("/")


def _extract_text(payload: Any) -> str:
    if isinstance(payload, str):
        return payload
    if isinstance(payload, dict):
        choices = payload.get("choices")
        if isinstance(choices, list) and choices:
            msg = choices[0].get("message") if isinstance(choices[0], dict) else None
            if isinstance(msg, dict) and msg.get("content"):
                return str(msg["content"])
            if isinstance(choices[0], dict) and choices[0].get("text"):
                return str(choices[0]["text"])
        for key in ("answer", "content", "text", "markdown", "output", "result"):
            value = payload.get(key)
            if isinstance(value, str) and value.strip():
                return value
        data = payload.get("data")
        if isinstance(data, dict):
            nested = _extract_text(data)
            if nested:
                return nested
        if isinstance(data, list):
            parts = [_extract_text(item) for item in data]
            return "\n".join(p for p in parts if p)
    if isinstance(payload, list):
        parts = [_extract_text(item) for item in payload]
        return "\n".join(p for p in parts if p)
    return ""

def _json_or_empty(resp: requests.Response) -> Any:
    try:
        return resp.json()
    except ValueError:
        return {}


def _viktor_error_code(payload: Any) -> str:
    if not isinstance(payload, dict):
        return ""
    detail = payload.get("detail")
    if isinstance(detail, dict):
        return str(detail.get("error") or "").lower()
    return str(payload.get("error") or "").lower()


def _viktor_error_message(payload: Any) -> str:
    if not isinstance(payload, dict):
        return ""
    detail = payload.get("detail")
    if isinstance(detail, dict):
        return str(detail.get("message") or "")
    return str(payload.get("message") or "")


def _result_available(payload: Any) -> bool:
    if not isinstance(payload, dict):
        return False
    result = payload.get("result")
    if isinstance(result, dict) and result.get("available") is True:
        return True
    return payload.get("result_available") is True


def _retry_after_seconds(resp: requests.Response, default: int = 2) -> int:
    value = resp.headers.get("Retry-After")
    if value:
        try:
            return max(1, min(10, int(value)))
        except ValueError:
            return default
    return default


def _result_pending_conflict(payload: Any) -> bool:
    code = _viktor_error_code(payload)
    message = _viktor_error_message(payload).lower()
    return "not_available" in code or "not available" in message or "not ready" in message


def _chat_completion(messages: list[dict[str, str]]) -> tuple[str, dict[str, Any]]:
    url = f"{_base_url()}/chat/completions"
    body = {"messages": messages}
    headers = {**_headers(), "Idempotency-Key": f"tdo-chat-{uuid.uuid4().hex}"}
    resp = requests.post(url, headers=headers, json=body, timeout=settings.VIKTOR_ASSISTANT_TIMEOUT_SECONDS)
    if resp.status_code in {403, 404}:
        raise FileNotFoundError("Viktor chat completions endpoint is not available or permitted")
    resp.raise_for_status()
    payload = resp.json()
    answer = _extract_text(payload)
    if not answer:
        raise RuntimeError("Viktor returned no answer text")
    return answer, {"endpoint": "chat/completions", "raw": payload}


def _thread_run(messages: list[dict[str, str]]) -> tuple[str, dict[str, Any]]:
    base = _base_url()
    timeout_sec = max(30, settings.VIKTOR_ASSISTANT_TIMEOUT_SECONDS)
    thread_message = "\n\n".join(f"{m['role'].upper()}: {m['content']}" for m in messages)
    headers = {**_headers(), "Idempotency-Key": f"tdo-thread-{uuid.uuid4().hex}"}
    create = requests.post(f"{base}/threads", headers=headers, json={"message": thread_message, "speed": "faster"}, timeout=timeout_sec)
    create.raise_for_status()
    thread_payload = create.json()
    thread_id = thread_payload.get("thread_id") or thread_payload.get("id") or thread_payload.get("thread", {}).get("id")
    run_id = thread_payload.get("run_id") or thread_payload.get("run", {}).get("id")

    if not run_id:
        run = requests.post(
            f"{base}/threads/{thread_id}/runs",
            headers={**_headers(), "Idempotency-Key": f"tdo-run-{uuid.uuid4().hex}"},
            json={"speed": "faster"},
            timeout=timeout_sec,
        )
        run.raise_for_status()
        run_payload = run.json()
        run_id = run_payload.get("run_id") or run_payload.get("id")

    if not run_id:
        answer = _extract_text(thread_payload)
        if answer:
            return answer, {"endpoint": "threads", "thread_id": thread_id, "raw": thread_payload}
        raise RuntimeError("Viktor did not return a run id")

    deadline = time.time() + timeout_sec
    last_payload: dict[str, Any] = {}
    terminal_statuses = {"completed", "complete", "succeeded", "success", "done", "requires_action"}
    while time.time() < deadline:
        status_resp = requests.get(f"{base}/runs/{run_id}", headers=_headers(), timeout=timeout_sec)
        status_resp.raise_for_status()
        last_payload = status_resp.json()
        status = str(last_payload.get("status") or last_payload.get("state") or "").lower()
        result_marker = last_payload.get("result") if isinstance(last_payload, dict) else None
        if status in terminal_statuses and (not isinstance(result_marker, dict) or _result_available(last_payload)):
            break
        if status in {"failed", "error", "cancelled", "canceled", "timed_out", "timeout"}:
            raise RuntimeError(f"Viktor run failed: {last_payload}")
        time.sleep(2)

    result_payload: Any = {}
    while time.time() < deadline:
        result_resp = requests.get(f"{base}/runs/{run_id}/result", headers=_headers(), timeout=timeout_sec)
        if result_resp.status_code == 404 and thread_id:
            result_resp = requests.get(f"{base}/threads/{thread_id}/messages", headers=_headers(), timeout=timeout_sec)
        if result_resp.status_code == 409:
            result_payload = _json_or_empty(result_resp)
            if _result_pending_conflict(result_payload):
                time.sleep(_retry_after_seconds(result_resp))
                continue
        result_resp.raise_for_status()
        result_payload = result_resp.json()
        break
    answer = _extract_text(result_payload)
    if not answer:
        answer = _extract_text(last_payload)
    if not answer:
        raise RuntimeError("Viktor run completed but no answer text was returned")
    return answer, {"endpoint": "threads/runs", "thread_id": thread_id, "run_id": run_id, "raw": result_payload}



def _context_question(question: str, history: list[dict[str, Any]] | None) -> str:
    previous_user_messages: list[str] = []
    for item in reversed(history or []):
        if not isinstance(item, dict) or item.get("role") != "user":
            continue
        content = str(item.get("content") or "").strip()
        if content:
            previous_user_messages.append(content[:500])
        if len(previous_user_messages) >= 3:
            break
    if not previous_user_messages:
        return question
    return question + "\n\nPrevious user context:\n" + "\n".join(previous_user_messages)
CUSTOMER_SERVICE_MCP_KEYWORDS = (
    "customer service",
    "freshdesk",
    "support ticket",
    "support tickets",
    "ticket",
    "tickets",
    "refund",
    "refunds",
    "return",
    "returns",
    "shipping",
    "tracking",
    "out of stock",
    "oos",
    "sizing",
    "fit",
    "wholesale",
    "repeat question",
    "repeat questions",
    "common issue",
    "common issues",
    "csat",
    "response time",
    "agent workload",
)


def _needs_customer_service_mcp(question: str) -> bool:
    q = (question or "").lower()
    return any(keyword in q for keyword in CUSTOMER_SERVICE_MCP_KEYWORDS)




def _attachment_marker_index(question: str) -> int:
    return (question or "").find("Attached material for Viktor to analyze")


def _has_attachment_material(question: str) -> bool:
    return _attachment_marker_index(question) >= 0


def _visible_user_request(question: str) -> str:
    marker = _attachment_marker_index(question)
    prompt = (question[:marker] if marker >= 0 else question).strip()
    placeholder_prompts = {
        "",
        "(see attachments)",
        "(see attachment)",
        "see attachments",
        "see attachment",
        "voice message",
        "audio recording",
        "video recording",
    }
    if prompt.lower() in placeholder_prompts and marker >= 0:
        tail = question[marker:]
        json_start = tail.find("```json\n")
        if json_start >= 0:
            json_end = tail.find("\n```", json_start + 8)
            if json_end >= 0:
                try:
                    mat = json.loads(tail[json_start + 8 : json_end])
                    if isinstance(mat, list):
                        for it in mat:
                            txt = str(it.get("extracted_text") or "").strip()
                            if txt:
                                return txt
                except Exception:
                    pass
    return prompt


def _wants_dashboard_context(question: str) -> bool:
    lowered = (question or "").lower()
    dashboard_terms = (
        "dashboard", "sales", "revenue", "customer", "customers", "order", "orders",
        "product", "products", "inventory", "klaviyo", "freshdesk", "chargeback",
        "missed call", "task tracker", "work order", "preorder", "pre-order", "risky order", "risky orders", "shipstation exception", "shipping exception", "exception queue", "reviews dashboard", "store reviews", "product reviews", "customer reviews", "ads department", "meta ads", "ad performance", "roas", "cpa", "cpc", "ctr", "content dashboard", "content page", "content summary", "blog", "blogs", "article", "articles", "seo dashboard", "seo summary", "seo audit", "technical audit", "gsc", "google search console", "crawl health", "indexing", "sitemap", "orphan pages", "listing maintenance", "product errors", "vendor list", "stale over 30", "zero inventory", "listing health", "google listing health", "missing style check", "compare with", "based on our data", "dropship", "drop ship", "dropship checker", "supplier status", "vendor fulfillment", "wdo status", "wdo inventory", "viktor logs", "viktor workflow", "run history", "prompt history", "new task requests", "quick run", "social media", "organic facebook", "organic instagram", "facebook post", "instagram post", "reel", "media gallery", "social leads",
    )
    return any(term in lowered for term in dashboard_terms) or _is_ads_department_question(question)



def _dashboard_hint_labels_from_attachment(question: str) -> list[str]:
    lowered = (question or "").lower()
    labels: list[str] = []
    hint_map = (
        ("Risky Orders", ("risky orders", "flagged orders", "pending review", "high risk", "/risky-orders")),
        ("Pre-Order Dashboard", ("pre-order dashboard", "preorder dashboard", "pre-order tracker", "preorder tracker", "/preorder-dashboard", "shipstation status overview")),
        ("ShipStation Exceptions", ("shipstation exceptions", "carrier / label stalls", "stockouts", "open only", "/shipstation-exceptions")),
        ("Reviews Dashboard", ("reviews dashboard", "store reviews", "product reviews", "review by store", "/reviews")),
        ("Ads Department", ("ads department", "live conversions", "meta paid", "shopify paid", "ga4 paid", "campaign performance", "/ads")),
        ("Content Dashboard", ("content dashboard", "content page", "content summary", "blogs posted", "article", "articles", "/content")),
        ("SEO Dashboard", ("seo dashboard", "gsc technical audit", "technical audit", "organic seo audit", "seo audit", "google search console", "crawl health", "orphan pages", "/seo")),
        ("Listing Maintenance", ("listing maintenance", "product errors", "vendor list", "google listing health", "missing style check", "inventory checked", "stale >30", "zero inv", "/product-errors")),
        ("Viktor Logs", ("viktor logs", "viktor workflow", "run history", "prompt history", "new task requests", "/viktor-logs")),
        ("Social Media", ("social media", "organic facebook", "organic instagram", "facebook post", "instagram post", "media gallery", "social leads", "/social-media")),
        ("Dropship Checker", ("dropship checker", "dropship", "drop ship", "vendor fulfillment", "/dropship-checker")),
        ("Products", ("master product", "products dashboard", "/products", "style id", "product sku")),
        ("W List", ("w list", "wlist", "wishlist", "/w-list")),
    )
    for label, keywords in hint_map:
        if any(keyword in lowered for keyword in keywords):
            labels.append(label)
    return labels


def _dashboard_hint_question(visible_question: str, full_question: str) -> str:
    labels = _dashboard_hint_labels_from_attachment(full_question)
    if not labels:
        return visible_question
    existing = visible_question or "analyze this dashboard"
    return f"{existing}\n\nDetected dashboard hints from attachment/context: {', '.join(labels)}"
def _customer_service_mcp_mode(question: str) -> str:
    q = (question or "").lower()
    if any(keyword in q for keyword in ("agent", "workload", "response time", "csat")):
        return "agents"
    if any(keyword in q for keyword in ("repeat", "question", "faq")):
        return "faq"
    if any(keyword in q for keyword in ("ticket #", "ticket id", "specific ticket", "lookup")):
        return "tickets"
    return "summary"


def _append_mcp_tool_context(
    messages: list[dict[str, str]],
    *,
    tool_name: str,
    tool_text: str,
    max_chars: int = 12000,
) -> None:
    if not tool_text:
        return
    if len(tool_text) > max_chars:
        tool_text = tool_text[:max_chars] + "\n...TRUNCATED..."
    messages.append(
        {
            "role": "user",
            "content": (
                f"MCP tool result from {tool_name}. Prefer this tool context when it matches the user's question:\n"
                f"```json\n{tool_text}\n```"
            ),
        }
    )


def _tool_call_metadata(executed_tools: list[dict[str, Any]]) -> list[dict[str, Any]]:
    calls: list[dict[str, Any]] = []
    for item in executed_tools:
        raw_args = item.get("arguments") if isinstance(item.get("arguments"), dict) else {}
        arguments = {key: value for key, value in raw_args.items() if key != "history"}
        if isinstance(raw_args.get("history"), list):
            arguments["history_message_count"] = len(raw_args["history"])
        data = item.get("data") if isinstance(item.get("data"), dict) else {}
        calls.append({
            "name": item.get("tool"),
            "arguments": arguments,
            "ok": not bool(item.get("isError")),
            "sections": data.get("sections") if isinstance(data.get("sections"), list) else [],
            "source": [
                row.get("source")
                for row in (data.get("provenance") or [])
                if isinstance(row, dict) and row.get("source")
            ],
        })
    return calls


def _direct_tool_result(item: dict[str, Any], tool_calls: list[dict[str, Any]]) -> dict[str, Any] | None:
    if item.get("isError") or not isinstance(item.get("data"), dict):
        return None
    data = item["data"]
    answer = str(data.get("answer") or "").strip()
    if not answer:
        return None
    tool_name = str(item.get("tool") or "dashboard_tool")
    raw_provenance = data.get("provenance") if isinstance(data.get("provenance"), list) else []
    provenance = [
        {**row, "tool": tool_name}
        for row in raw_provenance
        if isinstance(row, dict) and row.get("section") and row.get("source")
    ]
    if not provenance:
        provenance = [{
            "section": tool_name.replace("_data", "").replace("_", " ").title(),
            "tool": tool_name,
            "source": "canonical assistant tool registry",
        }]
    sections = data.get("sections") if isinstance(data.get("sections"), list) else sections_from_provenance(provenance)
    preview = data.get("context_preview")
    if not isinstance(preview, str):
        preview = json.dumps(data, ensure_ascii=False, default=str)[:1200]
    return {
        "answer": answer,
        "sections": sections,
        "provenance": provenance,
        "viktor": {
            "native_answer": bool(data.get("native_answer")),
            "tool_routed": True,
            "tool": tool_name,
        },
        "context_preview": preview,
        "tool_calls": tool_calls,
    }


def _format_count_map(values: Any) -> str:
    if not values:
        return "None"
    if isinstance(values, dict):
        return ", ".join(f"{key}: {value}" for key, value in values.items())
    if isinstance(values, list):
        parts = []
        for item in values:
            if isinstance(item, dict):
                label = item.get("label") or item.get("key") or item.get("name") or "Unknown"
                count = item.get("count") if item.get("count") is not None else item.get("value")
                parts.append(f"{label}: {count}")
        return ", ".join(parts) if parts else "None"
    return str(values)



def _extract_order_lookup_terms(question: str) -> list[str]:
    text = question or ""
    terms: list[str] = []
    ignored = {
        "CHINA", "WAREHOUSE", "SHIPSTATION", "PREORDER", "DASHBOARD", "SUMMARY",
        "ORDER", "ORDERS", "DETAIL", "DETAILS", "STATUS", "CURRENT", "THIS",
    }
    for match in re.findall(r"\border\s+#?([A-Z0-9][A-Z0-9-]{3,})\b", text, flags=re.IGNORECASE):
        value = match.strip().upper()
        if value not in ignored and value not in terms:
            terms.append(value)
    for match in re.findall(r"#([A-Z0-9][A-Z0-9-]{3,})\b", text, flags=re.IGNORECASE):
        value = match.strip().upper()
        if value not in ignored and any(ch.isdigit() for ch in value) and value not in terms:
            terms.append(value)
    for match in re.findall(r"\b[A-Z0-9][A-Z0-9-]{7,}\b", text, flags=re.IGNORECASE):
        value = match.strip().upper()
        if value not in ignored and any(ch.isdigit() for ch in value) and value not in terms:
            terms.append(value)
    return terms


def _history_mentions_preorder(history: list[dict[str, Any]] | None) -> bool:
    for item in reversed(history or []):
        if not isinstance(item, dict):
            continue
        content = str(item.get("content") or "")
        if _is_preorder_dashboard_question(content) or "Pre-Order Dashboard" in content or "Pre-Order Tracker" in content:
            return True
    return False


def _find_preorder_orders(terms: list[str]) -> list[dict[str, Any]]:
    if not terms:
        return []
    try:
        from routes.preorder_dashboard import get_preorder_data

        payload = get_preorder_data(sheet_url=None)
    except Exception:
        return []

    matches: list[dict[str, Any]] = []
    for order in payload.get("orders") or []:
        searchable = " ".join(
            str(value or "")
            for value in (
                order.get("order_id"),
                order.get("link_to_order"),
                order.get("tracking_number"),
                order.get("notes"),
                json.dumps(order.get("custom_fields") or {}, ensure_ascii=False, default=str),
            )
        ).upper()
        if any(term.upper() in searchable for term in terms):
            matches.append(order)
    return matches
