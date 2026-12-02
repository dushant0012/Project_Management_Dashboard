# Part of routes.products. Loaded in order by routes/products/__init__.py.
# Earlier feature files already defined the names this file uses.
if __name__ != "routes.products":
    raise RuntimeError("Import routes.products. This file is not a standalone module.")

@router.get("/vendors")
def get_vendors(user: dict = Depends(_require_product_metadata(shared_dashboards=("stylehub",)))):
    cached = cache_get("product_vendors")
    if cached:
        return cached

    try:
        data_conn = _get_data_db()
        rows = data_conn.execute(
            "SELECT TRIM(vendor) as vendor, COUNT(*) as cnt FROM dashboard WHERE vendor IS NOT NULL AND TRIM(vendor) != '' GROUP BY UPPER(TRIM(vendor)) ORDER BY UPPER(TRIM(vendor))"
        ).fetchall()
        data_conn.close()
    except Exception as e:
        import traceback as _tb
        _tb.print_exc()
        raise HTTPException(status_code=500, detail=f"vendors error: {type(e).__name__}: {e}")

    result = [{"vendor": r["vendor"], "count": r["cnt"]} for r in rows]
    cache_set("product_vendors", result, ttl=300)
    return result


@router.get("/stats")
def get_stats(user: dict = Depends(_require_product_metadata())):
    cached = cache_get("product_stats")
    if cached:
        return cached

    try:
        data_conn = _get_data_db()
        total = data_conn.execute("SELECT COUNT(*) FROM dashboard").fetchone()[0]
        total_views = data_conn.execute("SELECT COALESCE(SUM(pageviews_30d), 0) FROM dashboard").fetchone()[0]
        total_sold = data_conn.execute("SELECT COALESCE(SUM(units_sold_30d), 0) FROM dashboard").fetchone()[0]
        data_conn.close()
    except Exception as e:
        import traceback as _tb
        _tb.print_exc()
        raise HTTPException(status_code=500, detail=f"stats error: {type(e).__name__}: {e}")

    result = {
        "total": total,
        "total_views": total_views,
        "total_sold": total_sold,
        "avg_cvr": 0,
        "high_return": 0,
        "pending_actions": 0,
    }
    cache_set("product_stats", result, ttl=300)
    return result


@router.get("/top-performers")
def get_top_performers(limit: int = 5, user: dict = Depends(_require_product_metadata())):
    cached = cache_get(f"top_performers:{limit}")
    if cached:
        return cached

    try:
        data_conn = _get_data_db()
        rows = data_conn.execute(
            "SELECT * FROM dashboard WHERE units_sold_30d IS NOT NULL ORDER BY units_sold_30d DESC LIMIT ?",
            (limit,),
        ).fetchall()
        data_conn.close()
    except Exception as e:
        import traceback as _tb
        _tb.print_exc()
        raise HTTPException(status_code=500, detail=f"top-performers error: {type(e).__name__}: {e}")

    result = []
    for row in rows:
        result.append({
            "style_number": row["style"],
            "vendor": row["vendor"],
            "units_sold_90d": row["units_sold_30d"],
            "conversion_rate": None,
            "page_views_90d": row["pageviews_30d"],
        })

    cache_set(f"top_performers:{limit}", result, ttl=300)
    return result


@router.get("/high-returns")
async def get_high_returns(user: dict = Depends(_require_product_metadata())):
    # No return data in data.db currently
    return []


# â”€â”€ Product-level analytics (pageview charts) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

@router.get("/analytics/{style_number}")
def product_pageviews_for_style(
    style_number: str,
    days: int = Query(7, ge=1, le=365),
    live: bool = Query(False),
    store: str = Query("all"),
    user: dict = Depends(_require_product_read("need_sub_edit_details", "need_sub_edit_graphs")),
):
    """Daily pageviews for a single product.
    Merges live GA4 rows with cached rows for all known URL forms of the product path.
    """

    store_key = (store or "all").strip().lower()
    if store_key not in {"tdo", "wdo", "kos", "im"}:
        store_key = "all"
    cache_key = f"analytics:{style_number}:{days}:{store_key}"
    cached = cache_get(cache_key)
    if cached and not live:
        return cached

    def clean_path(raw_url: str) -> str:
        if not raw_url:
            return ""
        parsed = urlparse(raw_url) if raw_url.startswith("http") else None
        value = parsed.path if parsed else raw_url
        value = value.split("?")[0].rstrip("/")
        return value if value.startswith("/") else f"/{value}" if value else ""

    def add_candidate(raw_url: str, urls: list[str], paths: list[str]) -> None:
        raw_url = (raw_url or "").strip()
        if raw_url and raw_url not in urls:
            urls.append(raw_url)
        path_value = clean_path(raw_url)
        if path_value and path_value not in paths:
            paths.append(path_value)

    product_urls: list[str] = []
    product_paths: list[str] = []
    dashboard_pageviews_90d = 0

    try:
        data_conn = _get_data_db()
        p = data_conn.execute(
            "SELECT tdo_store_link, wdo_store_link, kos_store_link, im_store_link, pageviews_90d FROM dashboard WHERE style = ?",
            (style_number,),
        ).fetchone()
        data_conn.close()
        if p:
            dashboard_pageviews_90d = int(p["pageviews_90d"] or 0)
            store_link_keys = (f"{store_key}_store_link",) if store_key != "all" else ("tdo_store_link", "wdo_store_link", "kos_store_link", "im_store_link")
            for key in store_link_keys:
                add_candidate(p[key], product_urls, product_paths)
    except Exception:
        pass

    with get_db() as conn:
        pc = conn.execute(
            "SELECT product_url, page_views_90d FROM product_cache WHERE style_number = ?",
            (style_number,),
        ).fetchone()
    if pc and store_key == "all":
        add_candidate(pc["product_url"] or "", product_urls, product_paths)

    if not product_urls and not product_paths:
        return {"data": [], "source": "none", "error": f"No product_url found for {style_number}"}

    ga4_error = None
    live_rows: list[dict] = []

    try:
        from services.ga4_service import fetch_product_pageviews_daily, GA4_AVAILABLE
        if not GA4_AVAILABLE:
            ga4_error = "google-analytics-data package not installed"
        else:
            for path_value in product_paths:
                rows = fetch_product_pageviews_daily(path_value, days)
                if rows:
                    live_rows.extend(rows)
                    cache_url = next((url for url in product_urls if clean_path(url) == path_value), path_value)
                    with get_db() as conn:
                        for row in rows:
                            conn.execute("""
                                INSERT INTO analytics_cache (url, date, pageviews, sessions, users)
                                VALUES (?, ?, ?, ?, ?)
                                ON CONFLICT(url, date) DO UPDATE SET
                                    pageviews=excluded.pageviews, sessions=excluded.sessions,
                                    users=excluded.users, cached_at=datetime('now')
                            """, (cache_url, row["date"], row["pageviews"], row["sessions"], row["users"]))
    except Exception as e:
        ga4_error = str(e)
        # A disabled/unconfigured GA4 Data API is an expected deployment
        # condition. The response below already falls back to analytics_cache,
        # so do not flood the backend log with a traceback for every product
        # modal opened. Keep tracebacks for unexpected failures.
        ga4_error_text = ga4_error.lower()
        ga4_service_disabled = (
            "service_disabled" in ga4_error_text
            or "analytics data api has not been used" in ga4_error_text
            or "permission_denied" in ga4_error_text
        )
        if ga4_service_disabled:
            print("[GA4] Live pageview API unavailable; using cached analytics data.")
        else:
            traceback.print_exc()

    clauses: list[str] = []
    params: list[str] = []
    for url in product_urls:
        clauses.append("url = ?")
        params.append(url)
    for path_value in product_paths:
        clauses.append("url = ?")
        params.append(path_value)
        clauses.append("url LIKE ?")
        params.append(f"%{path_value}")
        clauses.append("url LIKE ?")
        params.append(f"%{path_value}?%")

    cache_rows: list[dict] = []
    if clauses:
        with get_db() as conn:
            rows = conn.execute(f"""
                SELECT date, pageviews, sessions, users
                FROM analytics_cache
                WHERE ({' OR '.join(clauses)}) AND date >= date('now', ?)
                ORDER BY date
            """, [*params, f"-{days} days"]).fetchall()
        cache_rows = [dict(r) for r in rows]

    merged_by_date: dict[str, dict] = {}
    for row in [*cache_rows, *live_rows]:
        date_value = row.get("date")
        if not date_value:
            continue
        current = merged_by_date.get(date_value)
        if current is None or int(row.get("pageviews") or 0) > int(current.get("pageviews") or 0):
            merged_by_date[date_value] = {
                "date": date_value,
                "pageviews": int(row.get("pageviews") or 0),
                "sessions": int(row.get("sessions") or 0),
                "users": int(row.get("users") or 0),
            }

    result_data = []
    today = datetime.now().date()
    for i in range(days - 1, -1, -1):
        date_value = (today - timedelta(days=i)).isoformat()
        result_data.append(merged_by_date.get(date_value) or {"date": date_value, "pageviews": 0, "sessions": 0, "users": 0})

    if result_data:
        source = "ga4+cache" if live_rows and cache_rows else "ga4" if live_rows else "cache" if cache_rows else "none"
        result = {
            "data": result_data,
            "source": source,
            "urls": product_urls,
            "paths": product_paths,
            "total_pageviews_90d": dashboard_pageviews_90d or (int(pc["page_views_90d"] or 0) if pc else 0),
        }
        if ga4_error and not live_rows:
            result["error"] = ga4_error
        cache_set(cache_key, result, ttl=600)
        return result

    return {"data": [], "source": "none", "error": ga4_error}


@router.get("/analytics-health")
async def ga4_health(user: dict = Depends(require_section("products"))):
    try:
        from services.ga4_service import ga4_health_check
        return ga4_health_check()
    except Exception as e:
        return {"error": str(e)}


@router.get("/faire-availability/{style_number}")
async def get_faire_availability(style_number: str, user: dict = Depends(_require_product_read("need_sub_edit_details", "need_sub_edit_graphs"))):
    """Lightweight Faire tab availability check; does not fetch inventory or orders."""
    return _faire_availability(style_number)


@router.get("/style-image/{style_number}")
async def get_style_image(style_number: str, user: dict = Depends(get_current_user)):
    """Lightweight endpoint: returns only image_url for a style from data.db.
    Used by ProductionSheetTable to load style thumbnails without triggering
    a full Shopify card sync or requiring products section permission."""
    cache_key = f"style-image:v2:{style_number}"
    cached = cache_get(cache_key)
    if cached is not None:
        return cached
    image_url = _style_image_url_from_data_db(style_number)
    result = {"image_url": image_url}
    if image_url:
        cache_set(cache_key, result, ttl=3600)
    return result


@router.get("/detail/{style_number}")
def get_product_detail(style_number: str, user: dict = Depends(_require_product_read("need_sub_edit_details", "need_sub_edit_graphs"))):
    # Try data.db first
    try:
        row = _dashboard_style_row_for_store(style_number, "tdo")
    except Exception:
        row = None

    if not row:
        # Fallback to product_cache
        with get_db() as conn:
            p = conn.execute("SELECT * FROM product_cache WHERE style_number = ?", (style_number,)).fetchone()
        if not p:
            raise HTTPException(status_code=404, detail="Product not found")
        result = dict(p)
    else:
        admin_link = row["tdo_admin_link"] or row["wdo_admin_link"] or ""
        result = {
            "style_number": row["style"],
            "vendor": row["vendor"],
            "admin_link": admin_link,
            "product_url": row["tdo_store_link"] or "",
        }

    admin_link = result.get("admin_link") or ""
    variants, images = _auto_fetch_if_empty(style_number, admin_link)
    result["variants"] = variants
    result["images"] = images

    with get_db() as conn:
        note = conn.execute("SELECT * FROM product_notes WHERE style_number = ? AND user_id = ?", (style_number, int(user["id"]))).fetchone()
        todos_rows = conn.execute(
            "SELECT * FROM product_todos WHERE style_number = ? ORDER BY completed, created_at DESC",
            (style_number,),
        ).fetchall()
    result["note"] = dict(note) if note else None
    result["todos"] = [dict(t) for t in todos_rows]
    return result


# â”€â”€ Product card (rich detail for drawer) â€” NOW MULTI-STORE â”€â”€

@router.get("/card/{style_number}")
def get_product_card(
    style_number: str,
    store: str = "tdo",
    vendor: str | None = Query(None),
    user: dict = Depends(_require_product_read(
        "need_sub_edit_details", "need_sub_edit_graphs", features=("can_feature_products_variant_tracker", "can_feature_products_comparison"),
        shared_dashboards=("listing", "warehouse", "product_errors"),
    )),
):
    """Rich product card data for a specific store.
    Pass ?store=tdo|wdo|kos|im for Shopify data, or ?store=faire for Faire data."""
    store = store.lower()
    if store not in DRAWER_SOURCES:
        raise HTTPException(status_code=400, detail=f"Invalid store: {store}. Must be one of {DRAWER_SOURCES}")

    # â”€â”€ Check Redis cache â”€â”€
    cache_key = f"card:v10:{style_number}:{store}:{vendor or ''}"
    cached = cache_get(cache_key)
    if cached:
        return cached

    # â”€â”€ Get product from data.db â”€â”€
    try:
        row = _dashboard_style_row_for_store(style_number, store, vendor)
    except Exception:
        row = None

    if not row:
        raise HTTPException(status_code=404, detail="Product not found in data.db")

    if store == "faire":
        result = _faire_card_for_style(style_number, row)
        if not result.get("variants"):
            result = _legacy_faire_card(style_number) or result
        if result.get("wholesale_price") is None and "faire_compare_at" in row.keys():
            result["wholesale_price"] = _float_or_none(row["faire_compare_at"])
        cache_set(cache_key, result, ttl=900)
        return result

    if store in DB_DRAWER_SOURCES:
        result = _db_drawer_card_for_style(store, row)
        cache_set(cache_key, result, ttl=900)
        return result

    # Get store-specific IDs
    product_id = row[f"{store}_product_id"]
    admin_link = row[f"{store}_admin_link"] or ""
    store_link = row[f"{store}_store_link"] or ""
    store_status = row[f"{store}_status"] or "none"
    store_price = row[f"{store}_price"]
    store_compare_at = row[f"{store}_compare_at"]
    shopify_created_at = row["created_at"]
    shopify_published_at = None
    if product_id:
        try:
            from services.shopify_service import _shopify_get
            meta = _shopify_get(store, f"products/{product_id}.json?fields=id,created_at,published_at")
            product_meta = meta.get("product") or {}
            shopify_created_at = product_meta.get("created_at") or shopify_created_at
            shopify_published_at = product_meta.get("published_at")
        except Exception as exc:
            print(f"[Card] Could not fetch product dates for {style_number} from {store}: {exc}")

    row_statuses = _base_store_statuses(row)
    row_product_ids = _base_store_product_ids(row)
    row_statuses["faire"] = (row["faire_status"] if "faire_status" in row.keys() else None) or "none"
    row_product_ids["faire"] = (row["faire_product_id"] if "faire_product_id" in row.keys() else None)
    for source in DB_DRAWER_SOURCES:
        source_pid = row[f"{source}_product_id"] if f"{source}_product_id" in row.keys() else None
        source_link = row[f"{source}_store_link"] if f"{source}_store_link" in row.keys() else None
        row_statuses[source] = (row[f"{source}_status"] if f"{source}_status" in row.keys() else None) or "none"
        row_product_ids[source] = source_pid or (source if source_link else None)

    result: dict = {
        "style_number": row["style"],
        "vendor": row["vendor"],
        "admin_link": admin_link,
        "product_url": store_link,
        "date_created": shopify_created_at,
        "published_at": shopify_published_at,
        "current_target_tags": row["tags"] or "",
        "listing_notes": row["notes"] or "",
        "image_url": row["image_url"] or "",
        "total_inventory": row["total_inventory"] or 0,
        "pageviews_7d": row["pageviews_7d"] or 0,
        "pageviews_30d": row["pageviews_30d"] or 0,
        "units_sold_30d": row["units_sold_30d"] or 0,
        "most_sold_color": row["most_sold_color"] or "",
        "most_sold_size": row["most_sold_size"] or "",
        "merch_sold": row["merch_sold"] if "merch_sold" in row.keys() else 0,
        # Multi-window analytics
        "pageviews_60d": row["pageviews_60d"] if "pageviews_60d" in row.keys() else 0,
        "pageviews_90d": row["pageviews_90d"] if "pageviews_90d" in row.keys() else 0,
        "units_sold_60d": row["units_sold_60d"] if "units_sold_60d" in row.keys() else 0,
        "units_sold_90d": row["units_sold_90d"] if "units_sold_90d" in row.keys() else 0,
        "most_sold_color_60d": row["most_sold_color_60d"] if "most_sold_color_60d" in row.keys() else "",
        "most_sold_color_90d": row["most_sold_color_90d"] if "most_sold_color_90d" in row.keys() else "",
        "most_sold_size_60d": row["most_sold_size_60d"] if "most_sold_size_60d" in row.keys() else "",
        "most_sold_size_90d": row["most_sold_size_90d"] if "most_sold_size_90d" in row.keys() else "",
        # Store-specific
        "store_name": store,
        "store_product_id": product_id,
        "store_status": store_status,
        "store_price": store_price,
        "store_compare_at": store_compare_at,
        # All store statuses for the tab badges
        "all_store_statuses": row_statuses,
        "all_store_product_ids": row_product_ids,
    }

    # â”€â”€ Fetch variants + images from Shopify for the selected store â”€â”€
    variants = []
    images = []
    if product_id:
        pid = str(product_id)

        # Check if we have complete cached variants in DB. Live inventory can create
        # inventory-only rows, so do not treat blank SKU/price rows as a valid cache.
        with get_db() as conn:
            counts = conn.execute(
                """
                SELECT
                    COUNT(*) AS total,
                    SUM(CASE WHEN COALESCE(sku, '') != '' AND COALESCE(price, '') != '' THEN 1 ELSE 0 END) AS complete,
                    MAX(updated_at) AS last_updated
                  FROM product_variants
                 WHERE product_id = ? AND UPPER(store_name) = UPPER(?)
                """,
                (pid, store),
            ).fetchone()
            existing = int(counts["total"] or 0)
            complete = int(counts["complete"] or 0)
            last_updated = str(counts["last_updated"] or "")

        # Check cache freshness (auto-refresh if older than 2 hours or missing)
        is_stale = False
        if last_updated:
            try:
                from datetime import datetime, timezone
                cleaned_dt = last_updated.replace("Z", "+00:00")
                if "+" not in cleaned_dt and " " in cleaned_dt:
                    cleaned_dt = cleaned_dt.replace(" ", "T") + "+00:00"
                elif "+" not in cleaned_dt and "T" in cleaned_dt:
                    cleaned_dt = cleaned_dt + "+00:00"
                dt = datetime.fromisoformat(cleaned_dt)
                age_seconds = (datetime.now(timezone.utc) - dt).total_seconds()
                if age_seconds > 7200:  # 2 hours
                    is_stale = True
            except Exception:
                is_stale = True
        else:
            is_stale = True

        if existing > 0 and complete == existing and not is_stale:
            # Use cached variants
            variants = get_variants_for_product(pid)
            images = get_images_for_product(pid)
            if not images:
                try:
                    count = sync_variants_for_product(store, pid)
                    variants = get_variants_for_product(pid)
                    images = get_images_for_product(pid)
                except Exception as e:
                    print(f"[Card] Failed to refresh images from {store}: {e}")
        else:
            # Auto-sync live from Shopify when stale, incomplete, or missing
            try:
                count = sync_variants_for_product(store, pid)
                variants = get_variants_for_product(pid)
                images = get_images_for_product(pid)
            except Exception as e:
                print(f"[Card] Live sync failed from {store}: {e}")
                if existing > 0:
                    variants = get_variants_for_product(pid)
                    images = get_images_for_product(pid)

    # Filter to current store
    store_variants = [v for v in variants if v.get("store_name", "").upper() == store.upper()]
    if not store_variants and variants:
        store_variants = variants

    result["variants"] = store_variants
    result["images"] = images
    result["first_image_url"] = images[0]["src"] if images else (row["image_url"] or "")
    result["image_count"] = len(images)

    # Color summary
    color_map: dict[str, dict] = {}
    for v in store_variants:
        c = v.get("color") or v.get("option1") or ""
        if c and c != "Default Title":
            if c not in color_map:
                color_map[c] = {"name": c, "inventory": 0, "variants": 0}
            # `_safe_int`, because an untracked variant now stores NULL and
            # `+= None` would take this whole response down.
            color_map[c]["inventory"] += _safe_int(v.get("inventory_quantity"))
            color_map[c]["variants"] += 1
    result["colors"] = sorted(color_map.values(), key=lambda x: x["inventory"], reverse=True)

    # Size inventory grid
    from services.variant_sync import sort_sizes
    size_map: dict[str, int] = {}
    for v in store_variants:
        s = v.get("size") or v.get("option2") or ""
        if s and s != "Default Title":
            size_map[s] = size_map.get(s, 0) + _safe_int(v.get("inventory_quantity"))
    sorted_sizes = sort_sizes(list(size_map.keys()))
    result["size_grid"] = {
        "headers": sorted_sizes,
        "inventory": [size_map.get(s, 0) for s in sorted_sizes],
    }

    # Total stock for this store
    result["total_stock"] = sum(_safe_int(v.get("inventory_quantity")) for v in store_variants)

    # Retail price from store variant
    prices = [float(v["price"]) for v in store_variants if v.get("price")]
    result["retail_price"] = min(prices) if prices else store_price

    # Active status
    result["tdo_active"] = store_status not in ("none", "", None)

    # Cache for 30 minutes (Shopify live call)
    cache_set(cache_key, result, ttl=1800)

    return result


# â”€â”€ Sold data endpoints (Shopify live calls) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

class LiveSoldBatchRequest(BaseModel):
    styles: list[str] = []
    days: int = 30


@router.post("/sold-live-batch")
async def sold_live_batch(
    body: LiveSoldBatchRequest,
    user: dict = Depends(_require_product_read("need_sub_edit_details", "need_sub_edit_graphs")),
):
    """Live Shopify sold series for the styles on screen, counted the same way as the sold modal."""
    days = max(1, min(int(body.days or 30), 365))
    series = await run_in_threadpool(fetch_live_sold_totals, body.styles or [], days)
    return {"days": days, "series": series}


@router.get("/sold-daily/{style_number}")
async def get_daily_sold(
    style_number: str,
    days: int = Query(7, ge=1, le=365),
    live: bool = Query(False),
    store: str = Query("all"),
    user: dict = Depends(_require_product_read("need_sub_edit_details", "need_sub_edit_graphs")),
):
    """Daily sold quantities from one Shopify store or all Shopify and Faire stores."""
    store_key = (store or "all").strip().lower()
    store_filter = None if store_key in ("", "all") else store_key
    cache_key = f"sold_daily:{style_number}:{days}:{store_key}:faire_v1"
    cached = cache_get(cache_key)
    if cached and not live:
        return cached

    try:
        from services.shopify_service import fetch_style_orders
        result = fetch_style_orders(style_number, days, store_filter, include_faire=True)
        cache_set(cache_key, result, ttl=600)
        return result
    except Exception as e:
        traceback.print_exc()
        return {"daily": [], "by_sku": {}, "error": str(e)}


@router.get("/returns-daily/{style_number}")
async def get_daily_returns(
    style_number: str,
    days: int = Query(7, ge=1, le=90),
    user: dict = Depends(_require_product_read("need_sub_edit_graphs")),
):
    """Daily returns for a style from REDO API (direct source)."""
    cache_key = f"returns_daily:v6:redo_live:{style_number}:{days}"
    cached = cache_get(cache_key)
    if cached:
        return cached

    redo_result = _redo_daily_returns_for_style(style_number, days)
    result = redo_result if isinstance(redo_result, dict) else {
        "daily": _empty_daily_returns(days),
        "source": "redo",
        "error": "invalid_redo_response",
    }

    cache_set(cache_key, result, ttl=60 * 5)
    return result


@router.get("/faire-sold-daily/{style_number}")
async def get_faire_daily_sold(
    style_number: str,
    days: int = Query(7, ge=1, le=365),
    user: dict = Depends(_require_product_read("need_sub_edit_details", "need_sub_edit_graphs")),
):
    """Daily Faire sold quantities for a style."""
    return _faire_daily_sold_for_style(style_number, days)


@router.get("/sku-sold/{style_number}")
async def get_sku_sold(
    style_number: str,
    days: int = Query(30, ge=1, le=365),
    store: str = Query("all"),
    user: dict = Depends(require_dashboard_feature("products", "can_feature_products_variant_tracker")),
):
    """Per-SKU sold quantities from one Shopify store or all Shopify and Faire stores."""
    store_key = (store or "all").strip().lower()
    store_filter = None if store_key in ("", "all") else store_key
    cache_key = f"sku_sold:{style_number}:{days}:{store_key}:faire_v1"
    cached = cache_get(cache_key)
    if cached:
        return cached

    try:
        from services.shopify_service import fetch_style_orders
        result = fetch_style_orders(style_number, days, store_filter, include_faire=True)
        by_sku = result.get("by_sku", {})
        cache_set(cache_key, by_sku, ttl=2592000)  # 30 days
        return by_sku
    except Exception as e:
        traceback.print_exc()
        return {}


# â”€â”€ Variant sync trigger â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

@router.post("/sync-variants/{style_number}")
def sync_product_variants(
    style_number: str,
    store: str = "tdo",
    user: dict = Depends(require_dashboard_feature("products", "can_feature_products_sync_variants")),
):
    """Sync variants from Shopify for a specific store."""
    store = store.lower()

    # Get product_id from data.db
    try:
        data_conn = _get_data_db()
        row = data_conn.execute("SELECT * FROM dashboard WHERE style = ?", (style_number,)).fetchone()
        data_conn.close()
    except Exception:
        row = None

    if row:
        pid = dict(row).get(f"{store}_product_id")
        if pid:
            count = sync_variants_for_product(store, str(pid))
            # Invalidate caches
            cache_delete_pattern(f"card:*:{style_number}:{store}:*")
            cache_delete_pattern(f"sold_daily:{style_number}:*")
            cache_delete_pattern(f"sku_sold:{style_number}:*")
            return {"synced": count, "product_id": str(pid), "store": store}

    # Fallback: try product_cache admin_link
    with get_db() as conn:
        p = conn.execute("SELECT admin_link FROM product_cache WHERE style_number = ?", (style_number,)).fetchone()
    if not p or not p["admin_link"]:
        raise HTTPException(status_code=404, detail="No admin link for product")

    pid = extract_product_id(p["admin_link"])
    if not pid:
        raise HTTPException(status_code=400, detail="Could not extract product ID")

    count = sync_variants_for_product(store, pid)
    cache_delete_pattern(f"card:*:{style_number}:{store}:*")
    cache_delete_pattern(f"sold_daily:{style_number}:*")
    cache_delete_pattern(f"sku_sold:{style_number}:*")
    return {"synced": count, "product_id": pid, "store": store}


# â”€â”€ SKU analysis â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

@router.get("/sku-analysis")
async def sku_analysis_endpoint(user: dict = Depends(require_section("products"))):
    cached = cache_get("sku_analysis")
    if cached:
        return cached
    result = get_sku_analysis()
    cache_set("sku_analysis", result, ttl=600)
    return result


# â”€â”€ Notes â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€


SHEET_NOTE_SPREADSHEET_ID = "1KJ2QXwNV2ywNwk9AMxtxUM1IYcEfGWPpRvnqJ_gCRls"
SHEET_NOTE_GID = 0
