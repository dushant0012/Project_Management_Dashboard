# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations


@router.get("/messaging-engagement")
def get_messaging_engagement(
    store: str = Query("wdo", description="Store code: wdo, kos, im, tdo, klaviyo"),
    start_date: str | None = Query(None, description="Start date YYYY-MM-DD"),
    end_date: str | None = Query(None, description="End date YYYY-MM-DD"),
    day: int | None = Query(30, description="Sheet day filter preset for WDO/KOS: 7, 14, 30, 60, 90"),
    user: dict = Depends(_require_email_feature("can_feature_email_overview")),
):
    """Read messaging engagement data from Google Sheet for WDO/KOS, otherwise app.db for a given store."""
    store = store.lower()
    if store not in _MESSAGE_STORE_NAMES:
        return {"store": store, "rows": [], "last_updated": None, "error": f"Invalid store '{store}'. Must be one of: {', '.join(_MESSAGE_STORE_NAMES)}"}

    if store == "tdo":
        return get_tdo_messaging_engagement(start_date=start_date, end_date=end_date, user=user)

    if store == "klaviyo":
        where_clauses = ["1=1"]
        params = []
        if start_date:
            where_clauses.append("date >= ?")
            params.append(start_date)
        if end_date:
            where_clauses.append("date <= ?")
            params.append(end_date)
        where_str = " AND ".join(where_clauses)
        with get_db() as conn:
            rows = [dict(r) for r in conn.execute(f"SELECT * FROM klaviyo_message_performance WHERE {where_str} ORDER BY date DESC", params).fetchall()]
        return {"store": "klaviyo", "rows": rows, "last_updated": datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S"), "error": None}

    if store in {"wdo", "kos", "im"}:
        # Single source of truth = the Google Sheet (connection tab).
        # The former DOC_STORE_METRICS hardcoded override has been removed so the
        # dashboard always reflects live sheet data for WDO / KOS / IM.
        sheet_url, is_own_sheet = _campaign_sheet_url_for_store(store)
        if not sheet_url:
            return {
                "store": store,
                "rows": [],
                "last_updated": None,
                "error": f"No campaign sheet is configured for {store.upper()}. "
                         f"Set {store.upper()}_CAMPAIGN_SHEET_URL on the server.",
            }
        sheet_id, gid = _sheet_url_parts(sheet_url)
        sheet_name = get_sheet_title_by_gid(sheet_id, gid) or getattr(settings, "WDO_CAMPAIGN_SHEET_TAB", "Sheet1")

        csv_url = f"https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=csv&gid={gid}"
        try:
            # Prefer the authenticated Sheets API (works for a private sheet shared
            # with the service account). Fall back to the public CSV export only if
            # the API path is unavailable, so the dashboard degrades gracefully.
            raw_sheet_rows: list[list[Any]] = []
            try:
                raw_sheet_rows = read_sheet_cached(sheet_id, f"'{sheet_name}'!A1:ZZ", ttl=60)
            except Exception as se:
                print(f"[{store.upper()} Sheet] Authenticated read failed ({se}); falling back to public CSV export")
                raw_sheet_rows = []
            if not raw_sheet_rows:
                resp = requests.get(csv_url, timeout=15)
                if resp.status_code != 200:
                    return {"store": store, "rows": [], "last_updated": None, "error": f"Failed to fetch sheet: HTTP {resp.status_code}"}
                resp.encoding = "utf-8"
                raw_sheet_rows = list(csv.reader(io.StringIO(resp.text)))

            sheet_columns = _sheet_columns_from_raw(raw_sheet_rows)
            sheet_headers, sheet_reader = _dict_rows_with_sheet_rows(raw_sheet_rows, sheet_columns)
            store_column_present = any(str(header).strip().lower() == "store" for header in sheet_headers)

            # Borrowing another store's sheet is only safe when that sheet can
            # say which store each row belongs to. Without a `store` column the
            # reader below keeps EVERY row, so KOS/IM would be served WDO's
            # campaigns under their own name. Refuse, and say why, rather than
            # hand back numbers for the wrong store.
            if not is_own_sheet and not store_column_present:
                return {
                    "store": store,
                    "rows": [],
                    "last_updated": None,
                    "error": f"{store.upper()} has no campaign sheet of its own, and the shared "
                             f"WDO sheet has no 'store' column to separate the rows. Set "
                             f"{store.upper()}_CAMPAIGN_SHEET_URL, or add a 'store' column to the "
                             f"shared sheet.",
                }
            
            # Fetch orders/styles from SQLite to match
            db_campaigns = {}
            try:
                with get_db() as conn:
                    cur = conn.execute(
                        "SELECT email_campaign_name, orders_driven, top_purchased_styles "
                        "FROM klaviyo_messaging_engagement WHERE store = ?",
                        (store,),
                    )
                    for r in cur.fetchall():
                        name_val = r["email_campaign_name"]
                        if name_val:
                            db_campaigns[name_val.lower().strip()] = {
                                "orders": r["orders_driven"] or 0,
                                "styles": r["top_purchased_styles"] or "—"
                            }
            except Exception as dbe:
                print(f"[{store.upper()} Sheet Sync] Warning: Could not read local campaign DB info: {dbe}")

            def get_db_match(c_name):
                if not c_name:
                    return None
                c_name_lower = c_name.lower().strip()
                cleaned = re.sub(r'\s*\([a-z0-9]{6}\)$', '', c_name_lower)
                if cleaned in db_campaigns:
                    return db_campaigns[cleaned]
                for k, v in db_campaigns.items():
                    if k in cleaned or cleaned in k:
                        return v
                return None

            def get_cell(row, *names):
                lower_map = {(k or "").strip().lower(): v for k, v in row.items()}
                for name in names:
                    val = lower_map.get(name.lower())
                    if val is not None:
                        return val
                return ""

            reader = sheet_reader

            # Collect available day buckets in sheet for this store
            store_rows_raw = []
            available_days = set()
            for r in reader:
                r_store = (get_cell(r, "store") or "").strip().lower()
                if (store_column_present and r_store == store) or not store_column_present:
                    store_rows_raw.append(r)
                    d_val = to_int(get_cell(r, "day"))
                    if d_val > 0:
                        available_days.add(d_val)

            # Determine best target_day for filtering
            target_day = day
            if day and day > 0 and available_days:
                if day not in available_days:
                    # Pick closest available day bucket (e.g. 14 -> 7 or 30)
                    target_day = min(available_days, key=lambda d: (abs(d - day), d))
            elif (day == 0 or day is None) and available_days:
                target_day = max(available_days)

            rows = []
            for row in store_rows_raw:
                row_type = (get_cell(row, "type") or "").strip()
                if row_type.lower() not in {"flow", "campaign"}:
                    continue

                c_name = get_cell(row, "name") or ""
                db_match = get_db_match(c_name)
                orders_driven = db_match["orders"] if db_match else 0
                top_styles = db_match["styles"] if db_match else "—"
                
                revenue = to_float(get_cell(row, "revenue"))
                aov = revenue / orders_driven if orders_driven > 0 else 0.0
                sent_date_campaign = get_cell(
                    row,
                    "sent date(campaign)",
                    "sent date (campaign)",
                    "sent_date_campaign",
                    "sent date",
                ).strip()

                # Filter by target_day
                row_day_str = get_cell(row, "day")
                row_day_val = to_int(row_day_str)
                
                if target_day and target_day > 0 and row_day_str:
                    if row_day_val != target_day:
                        continue

                delivered_cnt = to_int(get_cell(row, "delivered"))
                status_str = (get_cell(row, "status") or "active").strip().lower()

                # Hide a campaign from a preset view only if it is TRULY empty — no
                # deliveries, no revenue, and no open activity. Campaigns that have
                # real engagement (open/revenue) but a blank "delivered" cell still
                # show, so doc-sourced campaigns without a delivered count stay visible.
                _open_val = (get_cell(row, "open", "opend") or "").strip().rstrip("%")
                _has_open = _open_val not in ("", "0", "0.0", "-")
                if (row_type.lower() == "campaign" and target_day and target_day > 0
                        and delivered_cnt == 0 and revenue <= 0 and not _has_open
                        and "draft" not in status_str):
                    continue

                rows.append({
                    "sheet_row": row.get("_sheet_row"),
                    "source_store": store,
                    "store": store,
                    "email_campaign_name": c_name,
                    "revenue_generated": revenue,
                    "orders_driven": orders_driven,
                    "aov": aov,
                    "top_purchased_styles": top_styles,
                    "spend": to_float(get_cell(row, "spend")),
                    "delivered": delivered_cnt,
                    "delivery_rate": get_cell(row, "delivery rate") or "100%",
                    "open_rate": get_cell(row, "open", "opend") or "0%",
                    "click_rate": get_cell(row, "click") or "0%",
                    "bounced": get_cell(row, "bounced") or "0",
                    "skipped": get_cell(row, "skipped") or "0",
                    "spam": get_cell(row, "spam") or "0",
                    "status": get_cell(row, "status") or "active",
                    "type": row_type,
                    "sent_date_campaign": sent_date_campaign if row_type.lower() == "campaign" else "",
                    "scheduled_date": sent_date_campaign if row_type.lower() == "campaign" else "",
                    "unsubscribe": get_cell(row, "unsubscribe") or "0",
                    "day": row_day_val,
                    **{
                        f"__sheet_col_{int(col['col_index'])}": row.get(f"__sheet_col_{int(col['col_index'])}", "")
                        for col in sheet_columns
                    },
                })
            
            rows.sort(key=lambda x: x["revenue_generated"], reverse=True)
            return {
                "store": store,
                "rows": rows,
                "columns": sheet_columns,
                "headers": sheet_headers,
                "spreadsheet_id": sheet_id,
                "sheet_name": sheet_name,
                "gid": gid,
                "sheet_key": f"klaviyo_message_log_{store}",
                "last_updated": datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S"),
                "error": None,
            }
        except Exception as e:
            return {"store": store, "rows": [], "columns": [], "headers": [], "last_updated": None, "error": f"Error loading sheet data: {str(e)}"}

    # Default to last 90 days if dates are not provided
    if not start_date:
        start_date = (datetime.utcnow() - timedelta(days=90)).strftime("%Y-%m-%d")
    if not end_date:
        end_date = datetime.utcnow().strftime("%Y-%m-%d")

    from collections import defaultdict
    aggregated = defaultdict(lambda: {"revenue": 0.0, "orders": 0, "styles": set(), "last_updated": None})

    with get_db() as conn:
        cur = conn.execute(
            "SELECT email_campaign_name, revenue_generated, orders_driven, top_purchased_styles, updated_at "
            "FROM klaviyo_messaging_engagement "
            "WHERE store = ? AND date >= ? AND date <= ?",
            (store, start_date, end_date),
        )
        for r in cur.fetchall():
            name = r["email_campaign_name"]
            aggregated[name]["revenue"] += r["revenue_generated"]
            aggregated[name]["orders"] += r["orders_driven"]
            if r["top_purchased_styles"] and r["top_purchased_styles"] != "—":
                for s in r["top_purchased_styles"].split(","):
                    style = s.strip().upper()
                    if style:
                        aggregated[name]["styles"].add(style)
            if aggregated[name]["last_updated"] is None or r["updated_at"] > aggregated[name]["last_updated"]:
                aggregated[name]["last_updated"] = r["updated_at"]

    rows = []
    last_updated = None
    for name, data in sorted(aggregated.items(), key=lambda x: x[1]["revenue"], reverse=True):
        revenue = data["revenue"]
        orders = data["orders"]
        aov = revenue / orders if orders > 0 else 0.0
        styles_str = ", ".join(list(data["styles"])[:5])
        rows.append({
            "store": store,
            "email_campaign_name": name,
            "revenue_generated": revenue,
            "orders_driven": orders,
            "aov": aov,
            "top_purchased_styles": styles_str or "—",
        })
        if last_updated is None or (data["last_updated"] and data["last_updated"] > last_updated):
            last_updated = data["last_updated"]

    return {"store": store, "rows": rows, "last_updated": last_updated, "error": None}
@router.get("/messaging-engagement/stores")
def get_messaging_engagement_stores(
    user: dict = Depends(require_section("email")),
):
    """Return metadata about all available store engagement data."""
    results = []
    for store in _MESSAGE_STORE_NAMES:
        data = get_messaging_engagement(store=store, user=user)
        results.append({
            "store": store,
            "row_count": len(data["rows"]),
            "last_updated": data["last_updated"],
            "has_data": len(data["rows"]) > 0,
            "error": data["error"],
        })
    return results


def _fetch_and_store_messaging_engagement(store: str) -> None:
    """Query Shopify GraphQL for email-attributed orders and write to app.db."""
    from services.shopify_service import get_creds_with_valid_token

    try:
        creds = get_creds_with_valid_token(store)
        shop_domain = creds.get("shop_domain", f"{store}.myshopify.com")
        api_version = creds.get("api_version") or "2024-04"
        token = creds["access_token"]
    except Exception as e:
        print(f"[MessagingSync] Error getting {store} credentials: {e}")
        raise

    url = f"https://{shop_domain}/admin/api/{api_version}/graphql.json"
    headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}

    from collections import defaultdict
    campaigns: dict[tuple[str, str], dict] = defaultdict(lambda: {"revenue": 0.0, "orders": 0, "styles": set()})

    page_size = 250
    has_next = True
    cursor = None
    orders_fetched = 0

    while has_next:
        query = """
        query($first: Int!, $after: String, $query: String) {
          orders(first: $first, after: $after, query: $query) {
            pageInfo { hasNextPage endCursor }
            edges {
              node {
                name
                createdAt
                totalPriceSet { shopMoney { amount } }
                customerJourneySummary {
                  lastVisit { utmParameters { source medium campaign } }
                }
                lineItems(first: 50) {
                  edges { node { sku quantity } }
                }
              }
            }
          }
        }
        """
        variables = {
            "first": page_size,
            "after": cursor,
            "query": "created_at:>=2026-03-01",
        }

        try:
            import requests
            resp = requests.post(url, json={"query": query, "variables": variables}, headers=headers, timeout=20)
            if resp.status_code != 200:
                print(f"[MessagingSync] GraphQL request failed: {resp.status_code}")
                break
            res_data = resp.json()
            if "errors" in res_data:
                print(f"[MessagingSync] GraphQL errors: {res_data['errors']}")
                break

            orders_connection = res_data.get("data", {}).get("orders", {})
            edges = orders_connection.get("edges", [])
            if not edges:
                break

            for edge in edges:
                node = edge.get("node", {})
                journey = node.get("customerJourneySummary") or {}
                last_visit = journey.get("lastVisit") or {}
                utm = last_visit.get("utmParameters") or {}

                source = (utm.get("source") or "").lower()
                medium = (utm.get("medium") or "").lower()
                campaign_utm = utm.get("campaign") or ""

                is_email = (
                    "email" in medium or "email" in source or
                    "klaviyo" in source or "newsletter" in source
                )

                if is_email:
                    campaign_name = campaign_utm if campaign_utm else f"Email Campaign ({source.capitalize() or 'Unknown'})"
                    price = float(node.get("totalPriceSet", {}).get("shopMoney", {}).get("amount") or 0.0)
                    created_at_full = node.get("createdAt") or ""
                    order_date = created_at_full[:10] if created_at_full else datetime.utcnow().strftime("%Y-%m-%d")

                    key = (campaign_name, order_date)
                    campaigns[key]["revenue"] += price
                    campaigns[key]["orders"] += 1

                    for li in node.get("lineItems", {}).get("edges", []):
                        sku = (li.get("node", {}).get("sku") or "").strip().upper()
                        if sku:
                            style = sku.split("-")[0] if "-" in sku else sku
                            campaigns[key]["styles"].add(style)

            orders_fetched += len(edges)
            print(f"[MessagingSync] {store}: scanned {orders_fetched} orders...")

            page_info = orders_connection.get("pageInfo", {})
            has_next = page_info.get("hasNextPage", False)
            cursor = page_info.get("endCursor")

        except Exception as e:
            print(f"[MessagingSync] Error during pagination: {e}")
            break

    print(f"[MessagingSync] {store}: found {len(campaigns)} daily email campaigns, writing to DB...")

    now = datetime.utcnow().isoformat()
    with get_db() as conn:
        conn.execute("DELETE FROM klaviyo_messaging_engagement WHERE store = ?", (store,))
        for (name, date), data in campaigns.items():
            revenue = data["revenue"]
            orders = data["orders"]
            aov = revenue / orders if orders > 0 else 0.0
            styles_str = ", ".join(list(data["styles"])[:5])
            conn.execute(
                "INSERT OR REPLACE INTO klaviyo_messaging_engagement (store, email_campaign_name, date, revenue_generated, orders_driven, aov, top_purchased_styles, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (store, name, date, revenue, orders, aov, styles_str or "—", now),
            )


@router.post("/sync-messaging-engagement")
async def trigger_messaging_sync(
    store: str = Query("wdo", description="Store code: wdo, kos, im"),
    user: dict = Depends(_require_email_feature("can_feature_email_sync_store", need_edit=True)),
):
    """Fetch email-attributed orders from Shopify GraphQL and store in app.db."""
    store = store.lower()
    if store not in _STORE_NAMES:
        return {"success": False, "error": f"Invalid store '{store}'. Must be one of: {', '.join(_STORE_NAMES)}"}

    try:
        loop = asyncio.get_running_loop()
        await loop.run_in_executor(None, _fetch_and_store_messaging_engagement, store)
        return {"success": True, "message": f"Sync completed for {store}"}
    except Exception as e:
        print(f"[MessagingSync] {store} sync failed: {e}")
        return {"success": False, "error": str(e)}


@router.get("/exceptions")
async def get_klaviyo_exceptions(user: dict = Depends(require_section("email"))):
    """Read the Klaviyo Fix Now sheet and return the tabs dynamically."""
    cache_key = "klaviyo:exceptions:v15"
    cached = cache_get(cache_key)
    if cached:
        return cached

    sheet_id = settings.KLAVIYO_FIX_NOW_SHEET_ID
    data = {}
    
    try:
        tabs_info = {
            "Fix This Now": getattr(settings, "KLAVIYO_FIX_NOW_SHEET_GID", "0"),
            "Executive Summary": getattr(settings, "KLAVIYO_EXECUTIVE_SUMMARY_GID", "1203777898"),
            "Flow Failures": getattr(settings, "KLAVIYO_FLOW_FAILURES_GID", "1041574884"),
            "Flow Revenue": getattr(settings, "KLAVIYO_FLOW_REVENUE_GID", "749156802"),
            "Abandoned Cart": getattr(settings, "KLAVIYO_ABANDONED_CART_GID", "386237117"),
            "Revenue Leaks": getattr(settings, "KLAVIYO_REVENUE_LEAKS_GID", "1375038288"),
            "Winback Failures": getattr(settings, "KLAVIYO_WINBACK_FAILURES_GID", "360393858"),
            "List Quality": getattr(settings, "KLAVIYO_LIST_QUALITY_GID", "1779829252"),
            "Lifecycle Gaps": getattr(settings, "KLAVIYO_LIFECYCLE_GAPS_GID", "737706180"),
            "What Changed": getattr(settings, "KLAVIYO_WHAT_CHANGED_GID", "968876999")
        }
            
        async with httpx.AsyncClient(follow_redirects=True) as client:
            tasks = []
            for tab_name, gid in tabs_info.items():
                tasks.append(fetch_sheet_async(client, tab_name, gid, sheet_id))
            
            results = await asyncio.gather(*tasks)
            
            # Populate data in the exact order the tasks were created
            for tab_name, res in results:
                data[tab_name] = res

            # Replace sheet-backed Flow Revenue with live Klaviyo API-backed data
            # from the synced message performance table. Sync button invalidates
            # this cache, so the tab updates after /api/klaviyo/sync.
            # Run in thread pool — makes blocking requests.get() Klaviyo API calls
            data["Flow Revenue"] = await asyncio.to_thread(_live_flow_revenue_tab)
                
    except Exception as e:
        print(f"[Sheets Metadata] Failed to process sheet: {e}")
        data["Error"] = {"headers": [], "rows": [], "error": f"Failed to read spreadsheet data: {e}"}

    cache_set(cache_key, data, ttl=1800)
    return data


@router.get("/messaging-engagement-tdo")
def get_tdo_messaging_engagement(
    start_date: str | None = Query(None, description="Start date YYYY-MM-DD"),
    end_date: str | None = Query(None, description="End date YYYY-MM-DD"),
    user: dict = Depends(_require_email_feature("can_feature_email_overview")),
):
    """Read TDO messaging engagement data from app.db, aggregated by campaign in the date range."""
    if not start_date:
        start_date = (datetime.utcnow() - timedelta(days=90)).strftime("%Y-%m-%d")
    if not end_date:
        end_date = datetime.utcnow().strftime("%Y-%m-%d")

    tsv_rows = _tdo_message_tsv_rows(start_date, end_date)
    if tsv_rows:
        return {
            "store": "tdo",
            "rows": tsv_rows,
            "last_updated": datetime.fromtimestamp(os.path.getmtime(TDO_MESSAGE_TSV_PATH)).strftime("%Y-%m-%d %H:%M:%S"),
            "source": "tsv",
        }

    # Load Klaviyo Campaign Metadata from SQLite
    klaviyo_data = {}
    with get_db() as conn:
        cursor = conn.execute("""
            SELECT message_name, subject_line, message_type, date, open_rate_pct, click_rate_pct, delivered
            FROM klaviyo_message_performance
        """)
        for row in cursor.fetchall():
            name = row["message_name"]
            if name:
                klaviyo_data[name.lower().strip()] = {
                    "subject": row["subject_line"] or "",
                    "channel": row["message_type"] or "Email",
                    "date": row["date"] or "",
                    "open_rate": row["open_rate_pct"] or 0.0,
                    "click_rate": row["click_rate_pct"] or 0.0,
                    "delivered": row["delivered"] or 0,
                }

    def find_klaviyo_match(campaign_name):
        if not campaign_name:
            return None
        name_lower = campaign_name.lower().strip()
        import re
        cleaned_name = re.sub(r'\s*\([a-z0-9]{6}\)$', '', name_lower)

        if cleaned_name in klaviyo_data:
            return klaviyo_data[cleaned_name]

        for k_name, k_val in klaviyo_data.items():
            if k_name in cleaned_name or cleaned_name in k_name:
                return k_val
        return None

    from collections import defaultdict
    aggregated = defaultdict(lambda: {"revenue": 0.0, "orders": 0, "styles": set(), "last_updated": None})

    with get_db() as conn:
        cur = conn.execute(
            "SELECT email_campaign_name, revenue_generated, orders_driven, top_purchased_styles, updated_at "
            "FROM klaviyo_messaging_engagement "
            "WHERE store = 'tdo' AND date >= ? AND date <= ?",
            (start_date, end_date),
        )
        for r in cur.fetchall():
            name = r["email_campaign_name"]
            aggregated[name]["revenue"] += r["revenue_generated"]
            aggregated[name]["orders"] += r["orders_driven"]
            if r["top_purchased_styles"] and r["top_purchased_styles"] != "—":
                for s in r["top_purchased_styles"].split(","):
                    style = s.strip().upper()
                    if style:
                        aggregated[name]["styles"].add(style)
            if aggregated[name]["last_updated"] is None or r["updated_at"] > aggregated[name]["last_updated"]:
                aggregated[name]["last_updated"] = r["updated_at"]

    rows = []
    last_updated = None
    for name, data in sorted(aggregated.items(), key=lambda x: x[1]["revenue"], reverse=True):
        revenue = data["revenue"]
        orders = data["orders"]
        aov = revenue / orders if orders > 0 else 0.0
        styles_str = ", ".join(list(data["styles"])[:5])

        # Match with Klaviyo metadata
        klaviyo_match = find_klaviyo_match(name)
        
        subject = "—"
        channel = "Email"
        status = "Draft"
        scheduled_date = "—"
        open_rate = "—"
        click_rate = "—"
        conversion_rate = "—"

        if klaviyo_match:
            subject = klaviyo_match["subject"]
            channel = klaviyo_match["channel"]
            delivered = klaviyo_match["delivered"]
            status = "Sent" if delivered > 0 else "Draft"
            scheduled_date = klaviyo_match["date"]
            open_rate = f"{klaviyo_match['open_rate']:.2f}%"
            click_rate = f"{klaviyo_match['click_rate']:.2f}%"
            
            if delivered > 0:
                conv = (orders / delivered) * 100
                conversion_rate = f"{conv:.2f}%"
        else:
            channel = "Shopify Email" if "shopify" in name.lower() or "shopify_cart" in name.lower() else "Email"

        rows.append({
            "store": "tdo",
            "email_campaign_name": name,
            "subject_line": subject,
            "channel": channel,
            "status": status,
            "scheduled_date": scheduled_date,
            "open_rate": open_rate,
            "click_rate": click_rate,
            "conversion_rate": conversion_rate,
            "revenue_generated": revenue,
            "orders_driven": orders,
            "aov": aov,
            "top_purchased_styles": styles_str or "—",
        })
        if last_updated is None or (data["last_updated"] and data["last_updated"] > last_updated):
            last_updated = data["last_updated"]

    return {"store": "tdo", "rows": rows, "last_updated": last_updated}


@router.post("/sync-messaging-engagement-tdo")
async def trigger_tdo_messaging_sync(
    user: dict = Depends(_require_email_feature("can_feature_email_sync_store", need_edit=True)),
):
    """Fetch TDO email-attributed orders from Shopify GraphQL and store in app.db."""
    try:
        loop = asyncio.get_running_loop()
        await loop.run_in_executor(None, _fetch_and_store_messaging_engagement, "tdo")
        return {"success": True, "message": "Sync completed for tdo"}
    except Exception as e:
        print(f"[MessagingSync] tdo sync failed: {e}")
        return {"success": False, "error": str(e)}


# ═══════════════════════════════════════════════════════════════════════
# Plan Screenshots — upload / list / delete screenshots for the
# Klaviyo tab so the team can share plan-remaining visuals daily.
# ═══════════════════════════════════════════════════════════════════════

PLAN_SCREENSHOTS_DIR = Path(settings.UPLOADS_DIR) / "klaviyo_plan_screenshots"
PLAN_SCREENSHOTS_DIR.mkdir(parents=True, exist_ok=True)


def _plan_screenshot_table():
    """Ensure the plan_screenshots table exists."""
    with get_db() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS plan_screenshots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                filename TEXT NOT NULL,
                file_path TEXT NOT NULL,
                file_size INTEGER DEFAULT 0,
                uploaded_by TEXT,
                caption TEXT DEFAULT '',
                uploaded_at TEXT NOT NULL
            )
        """)


@router.post("/plan-screenshots")
async def upload_plan_screenshot(
    file: UploadFile = File(...),
    user: dict = Depends(require_section('email', need_sub_edit_push=True, need_sub_view='can_sub_view_email_klaviyo')),
):
    """Upload a plan screenshot image."""
    _plan_screenshot_table()

    allowed_types = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".gif": "image/gif",
        ".webp": "image/webp",
    }
    extension = Path(file.filename or "").suffix.lower()
    if allowed_types.get(extension) != file.content_type:
        raise HTTPException(status_code=400, detail="Only image files are allowed")

    content = await file.read()
    if len(content) > 10 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="File too large (max 10 MB)")

    base_name = os.path.basename(file.filename or "screenshot.png")
    safe_name = re.sub(r"[^a-zA-Z0-9_\-\.]", "_", base_name)
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    safe_name = f"{ts}_{safe_name}"

    file_path = PLAN_SCREENSHOTS_DIR / safe_name
    with open(file_path, "wb") as f:
        f.write(content)

    relative_path = f"/uploads/klaviyo_plan_screenshots/{safe_name}"
    now = datetime.utcnow().isoformat() + "Z"
    uploader = user.get("name", user.get("email", "unknown"))

    with get_db(write=True) as conn:
        cursor = conn.cursor()
        cursor.execute("""
            INSERT INTO plan_screenshots (filename, file_path, file_size, uploaded_by, uploaded_at)
            VALUES (?, ?, ?, ?, ?)
        """, (safe_name, relative_path, len(content), uploader, now))
        row_id = cursor.lastrowid

    return {
        "id": row_id,
        "filename": safe_name,
        "file_path": relative_path,
        "file_size": len(content),
        "file_exists": True,
        "uploaded_by": uploader,
        "uploaded_at": now,
    }


@router.get("/plan-screenshots")
def list_plan_screenshots(
    user: dict = Depends(require_section('email', need_sub_view='can_sub_view_email_klaviyo')),
):
    """List all uploaded plan screenshots, newest first."""
    _plan_screenshot_table()
    with get_db() as conn:
        rows = conn.execute(
            "SELECT id, filename, file_path, file_size, uploaded_by, caption, uploaded_at "
            "FROM plan_screenshots ORDER BY uploaded_at DESC"
        ).fetchall()
    return [
        {**dict(row), "file_exists": (PLAN_SCREENSHOTS_DIR / row["filename"]).is_file()}
        for row in rows
    ]


@router.delete("/plan-screenshots/{screenshot_id}")
def delete_plan_screenshot(
    screenshot_id: int,
    user: dict = Depends(require_section('email', need_sub_edit_push=True, need_sub_view='can_sub_view_email_klaviyo')),
):
    """Delete a plan screenshot by ID."""
    _plan_screenshot_table()
    with get_db(write=True) as conn:
        row = conn.execute("SELECT file_path, filename FROM plan_screenshots WHERE id = ?", (screenshot_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Screenshot not found")
        disk_path = PLAN_SCREENSHOTS_DIR / row["filename"]
        if disk_path.exists():
            disk_path.unlink()
        conn.execute("DELETE FROM plan_screenshots WHERE id = ?", (screenshot_id,))
    return {"deleted": True}
