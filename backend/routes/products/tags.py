# Part of routes.products. Loaded in order by routes/products/__init__.py.
# Earlier feature files already defined the names this file uses.
if __name__ != "routes.products":
    raise RuntimeError("Import routes.products. This file is not a standalone module.")

def _init_custom_tags_table():
    try:
        db_path = settings.DATA_DB_PATH
        conn = sqlite3.connect(db_path)
        conn.execute("CREATE TABLE IF NOT EXISTS custom_tags (tag TEXT PRIMARY KEY)")
        conn.commit()
        conn.close()
    except Exception as e:
        print(f"Error initializing custom_tags table: {e}")
        traceback.print_exc()


@router.get("/tags")
def get_tags(user: dict = Depends(require_section("products"))):
    cached = cache_get("product_tags")
    if cached:
        return cached

    _init_custom_tags_table()

    try:
        data_conn = _get_data_db()
        rows = data_conn.execute(
            "SELECT tags FROM dashboard WHERE tags IS NOT NULL AND TRIM(tags) != ''"
        ).fetchall()
        data_conn.close()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

    tag_counts = {}
    for r in rows:
        tag_str = r["tags"]
        if tag_str:
            for tag in tag_str.split(","):
                tag = tag.strip()
                if tag:
                    tag_counts[tag] = tag_counts.get(tag, 0) + 1

    try:
        db_path = settings.DATA_DB_PATH
        conn = sqlite3.connect(db_path)
        custom_rows = conn.execute("SELECT tag FROM custom_tags").fetchall()
        conn.close()
        for r in custom_rows:
            ct = r[0].strip()
            if ct and ct not in tag_counts:
                tag_counts[ct] = 0
    except Exception as e:
        print(f"Error reading custom_tags: {e}")
        traceback.print_exc()

    result = [{"tag": tag, "count": count} for tag, count in sorted(tag_counts.items(), key=lambda x: x[0].lower())]
    cache_set("product_tags", result, ttl=300)
    return result


@router.get("/tag-counts")
def get_filtered_tag_counts(
    search: Optional[str] = None,
    vendor: Optional[str] = None,
    approval: Optional[str] = None,
    inventory: Optional[str] = None,
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    channel_status: Optional[str] = None,
    tag: Optional[str] = None,
    tag_prefix: Optional[str] = None,
    gmc_country: Optional[str] = Query(None, pattern="^(all|[A-Z]{2})$"),
    user: dict = Depends(require_section("products")),
):
    """Return tag counts for the current product filters without loading products."""
    _init_custom_tags_table()
    if (channel_status or "").strip().lower() == "issues" and not check_section_access(
        user, "products", need_sub_view="can_sub_view_products_issues"
    ):
        raise HTTPException(status_code=403, detail="Products Issues access required")

    try:
        data_conn = _get_data_db()
        query = f"SELECT tags FROM dashboard WHERE 1=1 AND {visible_sql_for(data_conn)}"
        params: list = []
        if search:
            query += " AND (style LIKE ? OR vendor LIKE ? OR COALESCE(google_shopping_label_0, '') LIKE ? OR instr(LOWER(',' || REPLACE(REPLACE(COALESCE(tags, ''), ', ', ','), ' ,', ',') || ','), ',' || LOWER(?) || ',') > 0)"
            search_value = f"%{search}%"
            params.extend([search_value, search_value, search_value, search])

        vendor_key = (vendor or "").strip()
        if vendor_key and vendor_key != "all":
            if vendor_key == NEW_YORK_VENDOR_FILTER or vendor_key.lower() == "new york vendor":
                placeholders = ",".join(["?"] * len(NEW_YORK_VENDOR_NAMES))
                query += f" AND UPPER(TRIM(COALESCE(vendor, ''))) IN ({placeholders})"
                params.extend([name.upper() for name in NEW_YORK_VENDOR_NAMES])
            else:
                # COALESCE matches idx_dashboard_vendor_norm. UPPER(TRIM(vendor))
                # does not, and the count then reads every dashboard row.
                query += " AND UPPER(TRIM(COALESCE(vendor, ''))) = UPPER(TRIM(?))"
                params.append(vendor_key)
        else:
            query += " AND UPPER(TRIM(COALESCE(vendor, ''))) NOT IN ('THE DRESS OUTLET', 'KOS COUTURE')"

        inventory_filter = (inventory or "").strip().lower()
        if inventory_filter and inventory_filter != "all":
            if inventory_filter == "lt10":
                query += " AND COALESCE(total_inventory, 0) < 10"
            elif inventory_filter == "gt10":
                query += " AND COALESCE(total_inventory, 0) > 10"
            else:
                raise HTTPException(status_code=400, detail="Invalid inventory filter")

        channel_filter = (channel_status or "").strip().lower()
        if channel_filter == "tdo_only":
            query += " AND UPPER(COALESCE(tdo_status, '')) = 'ACTIVE' AND UPPER(COALESCE(wdo_status, '')) NOT IN ('ACTIVE', 'DRAFT') AND UPPER(COALESCE(kos_status, '')) NOT IN ('ACTIVE', 'DRAFT') AND UPPER(COALESCE(im_status, '')) NOT IN ('ACTIVE', 'DRAFT') AND UPPER(COALESCE(faire_status, '')) NOT IN ('ACTIVE', 'DRAFT')"
        elif channel_filter == "tdo_wholesale":
            query += " AND UPPER(COALESCE(tdo_status, '')) = 'ACTIVE' AND (UPPER(COALESCE(wdo_status, '')) IN ('ACTIVE', 'DRAFT') OR UPPER(COALESCE(kos_status, '')) IN ('ACTIVE', 'DRAFT') OR UPPER(COALESCE(im_status, '')) IN ('ACTIVE', 'DRAFT')) AND NOT (UPPER(COALESCE(wdo_status, '')) = 'ACTIVE' AND UPPER(COALESCE(kos_status, '')) = 'ACTIVE' AND UPPER(COALESCE(im_status, '')) = 'ACTIVE')"
        elif channel_filter not in {"", "all", "issues", "inventory_sync"}:
            raise HTTPException(status_code=400, detail="Invalid channel_status filter")

        if approval and approval.lower() != "all":
            if approval.lower() not in {"approved", "partial", "disapproved", "pending", "unknown"}:
                raise HTTPException(status_code=400, detail="Invalid approval filter")
            summaries = _load_gmc_tdo_issue_summary(gmc_country)
            columns = ("tdo_product_id", "wdo_product_id", "kos_product_id", "im_product_id")
            matching_ids = [str(product_id) for product_id, summary in summaries.items() if (summary.get("gmc_approval_status") or "unknown").lower() == approval.lower()]
            if approval.lower() == "unknown":
                known_ids = [str(product_id) for product_id, summary in summaries.items() if (summary.get("gmc_approval_status") or "unknown").lower() != "unknown"]
                if known_ids:
                    placeholders = ",".join(["?"] * len(known_ids))
                    query += " AND " + " AND ".join(f"COALESCE(CAST({column} AS TEXT), '') NOT IN ({placeholders})" for column in columns)
                    for _ in columns:
                        params.extend(known_ids)
                else:
                    query += " AND 1=0"
            elif matching_ids:
                placeholders = ",".join(["?"] * len(matching_ids))
                query += " AND (" + " OR ".join(f"CAST({column} AS TEXT) IN ({placeholders})" for column in columns) + ")"
                for _ in columns:
                    params.extend(matching_ids)
            else:
                query += " AND 1=0"

        tag_expr = "',' || REPLACE(REPLACE(COALESCE(tags, ''), ', ', ','), ' ,', ',') || ','"
        tag_prefix_value = (tag_prefix or "").strip().lower()
        if tag_prefix_value:
            if tag_prefix_value not in {"best", "top", "sale"}:
                raise HTTPException(status_code=400, detail="Invalid tag_prefix filter")
            query += f" AND LOWER({tag_expr}) LIKE ?"
            params.append(f"%,{tag_prefix_value}%")
        for selected_tag in [item.strip() for item in (tag or "").split(",") if item.strip() and item.strip() != "all"]:
            query += f" AND instr({tag_expr}, ',' || ? || ',') > 0"
            params.append(selected_tag)
        if date_from:
            query += " AND created_at >= ?"
            params.append(date_from)
        if date_to:
            query += " AND created_at <= ?"
            params.append(date_to + "T23:59:59")

        rows = data_conn.execute(query, params).fetchall()
        data_conn.close()
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

    tag_counts = {}
    for row in rows:
        for item in (row["tags"] or "").split(","):
            item = item.strip()
            if item:
                tag_counts[item] = tag_counts.get(item, 0) + 1
    try:
        with sqlite3.connect(settings.DATA_DB_PATH) as conn:
            custom_rows = conn.execute("SELECT tag FROM custom_tags").fetchall()
        for row in custom_rows:
            item = row[0].strip()
            if item and item not in tag_counts:
                tag_counts[item] = 0
    except Exception as e:
        print(f"Error reading custom_tags: {e}")
    return [{"tag": tag, "count": count} for tag, count in sorted(tag_counts.items(), key=lambda item: item[0].lower())]


@router.get("/google-labels")
async def get_google_labels(user: dict = Depends(require_section("products"))):
    cached = cache_get("product_google_labels")
    if cached:
        return cached

    try:
        data_conn = _get_data_db()
        columns = {row[1] for row in data_conn.execute("PRAGMA table_info(dashboard)").fetchall()}
        if "google_shopping_label_0" not in columns:
            data_conn.close()
            return []
        rows = data_conn.execute(
            """
            SELECT TRIM(google_shopping_label_0) AS label, COUNT(*) AS count
              FROM dashboard
             WHERE google_shopping_label_0 IS NOT NULL
               AND TRIM(google_shopping_label_0) != ''
             GROUP BY TRIM(google_shopping_label_0)
             ORDER BY LOWER(TRIM(google_shopping_label_0))
            """
        ).fetchall()
        data_conn.close()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

    result = [
        {"label": str(row["label"]).strip(), "count": row["count"]}
        for row in rows
        if str(row["label"] or "").strip()
    ]
    cache_set("product_google_labels", result, ttl=300)
    return result


@router.get("/gmc-summary")
async def get_gmc_summary(user: dict = Depends(require_section("products"))):
    """Last synced GMC summary from the database, keyed by TDO Shopify product ID."""
    return await run_in_threadpool(_load_gmc_tdo_issue_summary)


@router.post("/gmc-targeted-summary")
async def get_targeted_gmc_summary(
    payload: dict = Body(...),
    user: dict = Depends(require_section("products")),
):
    """Read saved GMC statuses for product IDs currently visible in the UI."""
    raw_ids = payload.get("product_ids") or []
    product_ids = [str(pid).strip() for pid in raw_ids if str(pid or "").strip()]
    if not product_ids:
        return {}

    rows = [{"tdo_product_id": pid} for pid in product_ids[:100]]
    country = payload.get("country")
    if country and not re.fullmatch(r"all|[A-Z]{2}", str(country)):
        raise HTTPException(status_code=400, detail="Invalid GMC country")
    return await run_in_threadpool(_load_targeted_gmc_issue_summary_for_rows, rows, country)


@router.get("/gmc-product-details/{product_id}")
async def get_gmc_product_details(
    product_id: str,
    refresh: bool = Query(False),
    country: Optional[str] = Query(None, pattern="^(all|[A-Z]{2})$"),
    user: dict = Depends(require_dashboard_feature("products", "can_feature_products_gmc_approval")),
):
    return await run_in_threadpool(_load_gmc_product_details, product_id, refresh, country)


@router.post("/gmc-product-details/{product_id}/sync")
async def sync_gmc_product_details(
    product_id: str,
    country: Optional[str] = Query(None, pattern="^(all|[A-Z]{2})$"),
    user: dict = Depends(require_dashboard_feature("products", "can_feature_products_gmc_approval")),
):
    if not re.fullmatch(r"\d+", product_id):
        raise HTTPException(400, "A valid Shopify product ID is required.")
    from services.gmc_snapshot_sync import sync_product
    return await run_in_threadpool(sync_product, product_id, country)


@router.get("/gmc-sync-status")
async def get_gmc_sync_status(user: dict = Depends(require_section("products"))):
    from services.gmc_snapshot_sync import get_sync_status
    return await run_in_threadpool(get_sync_status)


@router.get("/ad-nabu")
async def get_ad_nabu_products(
    page: int = Query(1, ge=1),
    per_page: int = Query(50, ge=1, le=50),
    days: int = Query(1, ge=1, le=365),
    max_pages: int = Query(80, ge=1, le=400),
    batch_size: int = Query(100, ge=25, le=250),
    batch_delay_ms: int = Query(200, ge=0, le=2000),
    force: bool = Query(False),
    user: dict = Depends(require_section(["products", "product_errors"])),
):
    """Live GMC product field coverage for Ad Nabu-style product attributes."""
    payload = _ad_nabu_cached_rows(
        days=days,
        max_pages=max_pages,
        force=force,
        batch_size=batch_size,
        batch_delay_ms=batch_delay_ms,
    )
    rows = payload.get("rows", []) or []
    total = len(rows)
    start = (page - 1) * per_page
    end = start + per_page
    return {
        "merchant_id": payload.get("merchant_id"),
        "days": payload.get("days"),
        "date_source": payload.get("date_source"),
        "scanned": payload.get("scanned", 0),
        "pages_scanned": payload.get("pages_scanned", 0),
        "fetched_at": payload.get("fetched_at"),
        "cache": payload.get("cache", {}),
        "fields": [label for label, _keys in AD_NABU_FIELDS],
        "total": total,
        "page": page,
        "per_page": per_page,
        "total_pages": max(1, (total + per_page - 1) // per_page),
        "rows": rows[start:end],
    }


@router.get("/ad-nabu/stream")
async def stream_ad_nabu_products(
    days: int = Query(1, ge=1, le=365),
    max_pages: int = Query(80, ge=1, le=400),
    batch_size: int = Query(100, ge=25, le=250),
    batch_delay_ms: int = Query(200, ge=0, le=2000),
    force: bool = Query(False),
    token: str | None = Query(None),
):
    if token:
        user = get_current_user(token)
        if not (check_section_access(user, "products") or check_section_access(user, "product_errors")):
            raise HTTPException(status_code=403, detail="Access denied for Product Errors")
    else:
        raise HTTPException(status_code=401, detail="Missing auth token")
    return StreamingResponse(
        _ad_nabu_stream_events(
            days=days,
            max_pages=max_pages,
            force=force,
            batch_size=batch_size,
            batch_delay_ms=batch_delay_ms,
        ),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/tags")
def add_custom_tag(data: CustomTagRequest, user: dict = Depends(require_dashboard_feature("products", "can_feature_products_edit_tag_management"))):
    _init_custom_tags_table()
    tag = data.tag.strip()
    if not tag:
        raise HTTPException(status_code=400, detail="Tag cannot be empty")
    try:
        db_path = settings.DATA_DB_PATH
        conn = sqlite3.connect(db_path)
        conn.execute("INSERT OR IGNORE INTO custom_tags (tag) VALUES (?)", (tag,))
        conn.commit()
        conn.close()
        cache_delete("product_tags")
        return {"success": True, "message": "Custom tag added successfully"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.delete("/tags")
def delete_custom_tag(tag: str = Query(...), user: dict = Depends(require_dashboard_feature("products", "can_feature_products_edit_tag_management"))):
    if user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")
    _init_custom_tags_table()
    tag = tag.strip()
    if not tag:
        raise HTTPException(status_code=400, detail="Tag cannot be empty")
    try:
        db_path = settings.DATA_DB_PATH
        conn = sqlite3.connect(db_path)
        conn.execute("DELETE FROM custom_tags WHERE UPPER(tag) = UPPER(?)", (tag,))
        
        # Remove tag from dashboard products in data.db
        cursor = conn.cursor()
        cursor.execute("SELECT style, tags FROM dashboard WHERE tags IS NOT NULL AND TRIM(tags) != ''")
        rows = cursor.fetchall()
        for style, tag_str in rows:
            if not tag_str:
                continue
            tags_list = [t.strip() for t in tag_str.split(",") if t.strip()]
            new_tags_list = [t for t in tags_list if t.lower() != tag.lower()]
            if len(new_tags_list) != len(tags_list):
                new_tags_str = ", ".join(new_tags_list)
                conn.execute("UPDATE dashboard SET tags = ? WHERE style = ?", (new_tags_str, style))
        conn.commit()
        conn.close()

        # Remove tag from product_cache in app.db
        with get_db(write=True) as app_conn:
            app_cursor = app_conn.cursor()
            app_cursor.execute("SELECT style_number, current_target_tags FROM product_cache WHERE current_target_tags IS NOT NULL AND TRIM(current_target_tags) != ''")
            app_rows = app_cursor.fetchall()
            for style_number, tag_str in app_rows:
                if not tag_str:
                    continue
                tags_list = [t.strip() for t in tag_str.split(",") if t.strip()]
                new_tags_list = [t for t in tags_list if t.lower() != tag.lower()]
                if len(new_tags_list) != len(tags_list):
                    new_tags_str = ", ".join(new_tags_list)
                    app_conn.execute("UPDATE product_cache SET current_target_tags = ? WHERE style_number = ?", (new_tags_str, style_number))
            app_conn.commit()

        cache_delete_pattern("products:*")
        cache_delete("product_tags")
        return {"success": True, "message": "Custom tag deleted successfully"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


class MasterProductLabelRequest(BaseModel):
    label: str


def _open_master_product_labels_db():
    # Labels for the Master Product Name card on the Google Label board.
    conn = sqlite3.connect(settings.DATA_DB_PATH)
    conn.execute(
        "CREATE TABLE IF NOT EXISTS master_product_labels ("
        "label TEXT PRIMARY KEY COLLATE NOCASE, "
        "created_at TEXT DEFAULT CURRENT_TIMESTAMP)"
    )
    return conn


@router.get("/master-product-labels")
async def get_master_product_labels(user: dict = Depends(require_section("products"))):
    try:
        conn = _open_master_product_labels_db()
        rows = conn.execute("SELECT label FROM master_product_labels ORDER BY label COLLATE NOCASE").fetchall()
        conn.close()
        return [r[0] for r in rows]
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/master-product-labels")
async def add_master_product_label(data: MasterProductLabelRequest, user: dict = Depends(require_dashboard_feature("products", "can_feature_products_edit_tag_management"))):
    label = data.label.strip()
    if not label:
        raise HTTPException(status_code=400, detail="Label cannot be empty")
    try:
        conn = _open_master_product_labels_db()
        conn.execute("INSERT OR IGNORE INTO master_product_labels (label) VALUES (?)", (label,))
        conn.commit()
        conn.close()
        return {"success": True, "label": label}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.delete("/master-product-labels")
async def delete_master_product_label(label: str = Query(...), user: dict = Depends(require_dashboard_feature("products", "can_feature_products_edit_tag_management"))):
    if user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")
    label = label.strip()
    if not label:
        raise HTTPException(status_code=400, detail="Label cannot be empty")
    try:
        conn = _open_master_product_labels_db()
        conn.execute("DELETE FROM master_product_labels WHERE label = ?", (label,))
        conn.commit()
        conn.close()
        return {"success": True}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))




def _product_semrush_path(value: str | None) -> str:
    raw = str(value or "").strip()
    if not raw:
        return ""
    if raw.startswith("/"):
        path = raw
    else:
        if not raw.startswith(("http://", "https://")):
            raw = "https://" + raw
        parsed = urlparse(raw)
        host = (parsed.netloc or "").lower()
        if host and host not in {"thedressoutlet.com", "www.thedressoutlet.com"}:
            return ""
        path = parsed.path or ""
    path = path.split("?", 1)[0].strip().rstrip("/").lower()
    return path if path.startswith("/products/") else ""


def _ensure_product_semrush_table(conn: sqlite3.Connection) -> None:
    conn.execute("""
        CREATE TABLE IF NOT EXISTS product_semrush_metrics (
            path TEXT PRIMARY KEY,
            url TEXT,
            volume INTEGER DEFAULT 0,
            position INTEGER DEFAULT 0,
            previous_position REAL DEFAULT 0,
            rank_change REAL DEFAULT 0,
            keyword_count INTEGER DEFAULT 0,
            synced_at TEXT
        )
    """)


def _load_product_semrush_metrics(conn: sqlite3.Connection, paths: list[str] | None = None) -> dict[str, dict]:
    _ensure_product_semrush_table(conn)
    columns = "path, volume, position, previous_position, rank_change, keyword_count, synced_at"
    if paths is None:
        rows = conn.execute(f"SELECT {columns} FROM product_semrush_metrics").fetchall()
        return {str(row["path"]): dict(row) for row in rows}
    wanted = list(dict.fromkeys(path for path in paths if path))
    if not wanted:
        return {}
    found: dict[str, dict] = {}
    for start in range(0, len(wanted), 400):
        chunk = wanted[start:start + 400]
        placeholders = ",".join("?" for _ in chunk)
        rows = conn.execute(
            f"SELECT {columns} FROM product_semrush_metrics WHERE path IN ({placeholders})",
            chunk,
        ).fetchall()
        found.update({str(row["path"]): dict(row) for row in rows})
    return found


# Columns the product table actually renders. Anything else on `dashboard`
# (long descriptions, feed blobs, unused store fields) stays out of the page query.
_DASHBOARD_LIST_COLUMNS = (
    "id", "style", "created_at", "vendor", "tags", "notes", "image_url", "total_inventory",
    "tdo_admin_link", "wdo_admin_link", "kos_admin_link", "im_admin_link",
    "tdo_store_link", "wdo_store_link", "kos_store_link", "im_store_link",
    "tdo_product_id", "wdo_product_id", "kos_product_id", "im_product_id",
    "tdo_status", "wdo_status", "kos_status", "im_status",
    "tdo_price", "wdo_price", "kos_price", "im_price",
    "tdo_compare_at", "wdo_compare_at", "kos_compare_at", "im_compare_at",
    "pageviews_30d", "pageviews_60d", "pageviews_90d",
    "units_sold_30d", "units_sold_60d", "units_sold_90d",
    "most_sold_color", "most_sold_color_60d", "most_sold_color_90d",
    "most_sold_size", "most_sold_size_60d", "most_sold_size_90d",
    "merch_sold",
    "faire_status", "faire_store_link", "faire_price", "faire_im_status", "faire_im_store_link",
    "faire_im_product_id", "faire_im_sku", "faire_im_admin_link", "faire_im_price", "faire_im_compare_at",
    "return_rate_30d", "returns_rate_30d", "return_rate_60d", "returns_rate_60d",
    "return_rate_90d", "returns_rate_90d",
    "returns_30d", "units_returned_30d", "refunds_30d",
    "returns_60d", "units_returned_60d", "refunds_60d",
    "returns_90d", "units_returned_90d", "refunds_90d",
    "google_shopping_label_0", "custom_google_label", "custom_label", "google_custom_label", "custom_label_0",
    "google_shopping_label_1", "custom_label_1",
    "google_shopping_label_2", "custom_label_2",
    "google_shopping_label_3", "custom_label_3",
    "google_shopping_label_4", "custom_label_4",
    "merch_sold_30", "merchsold_30", "merch_sold_60", "merchsold_60",
    "merch_sold_90", "merchsold_90", "merch_sold_12m", "merchsold_12m",
    "VIEW_12MND", "view_12mnd", "pageviews_12m", "pageviews_1yr",
    "SOLD_12", "sold_12", "units_sold_12m", "units_sold_1yr",
)
_dashboard_select_cache: dict[tuple[str, ...], str] = {}


def _dashboard_list_select(conn: sqlite3.Connection) -> str:
    """SELECT list limited to columns this data.db actually has."""
    names = tuple(str(col["name"]) for col in conn.execute("PRAGMA table_info(dashboard)").fetchall())
    cached = _dashboard_select_cache.get(names)
    if cached:
        return cached
    present = {name.lower(): name for name in names}
    chosen: list[str] = []
    seen: set[str] = set()
    for wanted in _DASHBOARD_LIST_COLUMNS:
        actual = present.get(wanted.lower())
        if not actual or actual.lower() in seen:
            continue
        seen.add(actual.lower())
        chosen.append('"' + actual.replace('"', '""') + '"')
    sql = "SELECT " + ", ".join(chosen) if chosen else "SELECT *"
    _dashboard_select_cache[names] = sql
    return sql


# Sync tab: per-store Price / Inventory columns. Availability is a status, not a
# number, so it is deliberately not sortable.
_SYNC_STORE_METRIC_SORTS = frozenset(
    f"{store}_{field}"
    for store in ("tdo", "wdo", "kos", "im", "faire", "faire_im")
    for field in ("price", "inventory")
)


def _days_of_inventory(product: dict, window: str = "30d") -> float | None:
    stock = product.get("total_inventory")
    days = {"30d": 30, "60d": 60, "90d": 90, "12m": 365}[window]
    sold = product.get("merch_sold_12m" if window == "12m" else f"merch_sold_{window[:-1]}")
    if sold is None and window == "30d":
        sold = product.get("merch_sold")
    try:
        stock, sold = float(stock), float(sold)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(stock) or not math.isfinite(sold) or sold <= 0:
        return None
    return max(0, stock) * days / sold


def _sync_store_metric_sort_key(product: dict, key: str, descending: bool) -> tuple:
    """Rows with no value (not listed / not synced) sink to the bottom in both
    directions. Mirrors the table's readStorePrice / readStoreInventory."""
    raw = product.get(key)
    if key.endswith("_price"):
        try:
            value = float(raw)
        except (TypeError, ValueError):
            value = None
        if value is not None and value <= 0:
            value = None
    else:
        value = raw if isinstance(raw, (int, float)) and not isinstance(raw, bool) else None
    if value is None:
        return (1, 0.0)
    return (0, -value if descending else value)
