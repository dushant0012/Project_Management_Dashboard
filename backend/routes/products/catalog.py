# Part of routes.products. Loaded in order by routes/products/__init__.py.
# Earlier feature files already defined the names this file uses.
if __name__ != "routes.products":
    raise RuntimeError("Import routes.products. This file is not a standalone module.")

@router.get("/connection-diagnostics")
def get_product_connection_diagnostics(
    user: dict = Depends(require_dashboard_feature("products", "can_feature_products_connection")),
):
    from services.product_connections import inspect_product_connections
    return inspect_product_connections(settings.DATA_DB_PATH, settings.DB_PATH, _product_semrush_path)


@router.get("/connected-stores")
def get_product_connected_stores(user: dict = Depends(_require_product_metadata())):
    """List configured product-store accounts without returning credentials."""
    from services.shopify_service import get_store_creds, _credential_is_bad
    from urllib.parse import urlparse

    stores = []
    for code in ("tdo", "wdo", "kos", "im"):
        try:
            creds = get_store_creds(code)
        except ValueError:
            continue
        domain = str(creds.get("shop_domain") or "").strip()
        hostname = urlparse(domain if "://" in domain else f"https://{domain}").hostname
        if hostname and not _credential_is_bad(creds):
            stores.append({"id": code, "name": code.upper(), "platform": "Shopify", "domain": hostname})

    FaireService, _ = _import_faire_service()
    try:
        service = FaireService()
    except ValueError:
        pass
    else:
        stores.append({"id": "faire", "name": "Faire", "platform": "Faire", "domain": ""})
        service.session.close()
    if _faire_im_access_token():
        stores.append({"id": "faire_im", "name": "Faire IM", "platform": "Faire", "domain": ""})
    return {"stores": stores, "total": len(stores), "status_basis": "configured"}


@router.get("/")
def get_products(
    search: Optional[str] = None,
    style: Optional[str] = None,
    styles: Optional[str] = None,
    vendor: Optional[str] = None,
    approval: Optional[str] = None,
    inventory: Optional[str] = None,
    oos_sold_window: Optional[str] = None,
    inventory_window: str = "30d",
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    merch: Optional[bool] = None,
    channel_status: Optional[str] = None,
    listing_issue: Optional[str] = None,
    include_listing_issue_counts: bool = False,
    tag: Optional[str] = None,
    tag_prefix: Optional[str] = None,
    exclude_tag: Optional[str] = None,
    sort: Optional[str] = None,
    sort_dir: Optional[str] = None,
    stock_min: Optional[int] = None,
    stock_max: Optional[int] = None,
    retail_min: Optional[float] = None,
    retail_max: Optional[float] = None,
    wholesale_min: Optional[float] = None,
    wholesale_max: Optional[float] = None,
    page: int = 1,
    per_page: int = 200,
    internal_tag: Optional[str] = None,
    export_csv: bool = Query(False, alias="export"),
    gmc_country: Optional[str] = Query(None, pattern="^(all|[A-Z]{2})$"),
    user: dict = Depends(_require_product_table),
):
    """Get all products from data.db dashboard table with optional filters.
    date_from/date_to: filter by created_at date (YYYY-MM-DD).
    merch=true: preset filter for TDO products created in last 6 months."""
    numeric_ranges = {"stock": (stock_min, stock_max), "retail": (retail_min, retail_max), "wholesale": (wholesale_min, wholesale_max)}
    validate_ranges(numeric_ranges)
    if inventory_window not in {"30d", "60d", "90d", "12m"}:
        raise HTTPException(status_code=400, detail="Invalid inventory_window")
    range_filter = any(bound is not None for bounds in numeric_ranges.values() for bound in bounds)
    stock_page = False
    search = (search or "").strip() or None
    sort = (sort or "").strip().lower() or None
    sort_dir = (sort_dir or "").strip().lower() or None
    listing_issue = (listing_issue or "").strip().lower() or None
    if listing_issue in {"all", "any"}:  # Retire the previous combined filter in saved clients.
        listing_issue = None
    if listing_issue:
        from services.product_listing_checks import ISSUE_CODES
        if listing_issue not in ISSUE_CODES:
            raise HTTPException(status_code=400, detail="Invalid listing issue filter")
        if not _has_products_issues_access(user):
            raise HTTPException(status_code=403, detail="Products Sync access required")
    if include_listing_issue_counts and not _has_products_issues_access(user):
        raise HTTPException(status_code=403, detail="Products Sync access required")
    if page < 1 or per_page < 1 or per_page > 100_000:
        raise HTTPException(status_code=400, detail="page must be >= 1 and per_page must be between 1 and 100000")
    if search and len(search) > 100:
        raise HTTPException(status_code=400, detail="Search is limited to 100 characters")
    if sort in {"cost", "retail_multiplier", "wholesale_multiplier"} and not _is_ferzan_admin(user):
        raise HTTPException(status_code=403, detail="Forbidden: Ferzan admin account only")
    if export_csv:
        from services.dashboard_features import enforce_dashboard_feature
        enforce_dashboard_feature(user, "products", "can_feature_products_export")
    if (channel_status or "").strip().lower() == "issues" and not check_section_access(
        user, "products", need_sub_view="can_sub_view_products_issues"
    ):
        raise HTTPException(status_code=403, detail="Products Issues access required")
    # Check if search query starts with "tag:" to filter by internal tags
    if search and search.lower().startswith("tag:"):
        internal_tag = search[4:].strip()
        search = None

    # ── The cache key is DERIVED, never hand-listed ───────────────────────
    # It used to be an f-string naming seventeen parameters, and the eighteenth
    # was added without it. `style` therefore hashed to the same key as a plain
    # unfiltered first page, so `?style=134134` was answered from whatever that
    # page had cached — a list that does not contain 134134 — and the lookup
    # reported a style that is plainly on the dashboard as missing. Worse, it
    # did so only when that entry happened to be warm, which is why it looked
    # intermittent.
    #
    # Built from the function's own arguments instead. A parameter added later
    # is part of the key the moment it is part of the signature, and this class
    # of bug cannot come back. `user` is excluded deliberately: the rows do not
    # vary by reader, only the permission to ask does, and that is checked above.
    #
    # Version bumped to retire every key written under the old, incomplete
    # scheme — some of them are poisoned with the wrong page.
    _cache_args = {key: value for key, value in locals().items() if key != "user"}
    from services.gmc_snapshot_sync import snapshot_revision
    _cache_args["gmc_snapshot"] = snapshot_revision()
    if include_listing_issue_counts or listing_issue or (channel_status or "").strip().lower() == "issues":
        from services.product_listing_checks import cache_revision
        _cache_args["listing_checks_revision"] = cache_revision()
    cache_key = "products:v51:" + hashlib.sha1(
        json.dumps(_cache_args, sort_keys=True, default=str).encode("utf-8")
    ).hexdigest()
    cached = cache_get(cache_key)
    if cached:
        return cached

    # Read directly from data.db dashboard
    try:
        internal_styles_filter = None
        if internal_tag:
            try:
                with get_db() as app_conn:
                    style_rows = app_conn.execute(
                        "SELECT DISTINCT style_number FROM internal_product_tags WHERE tag = ?",
                        (internal_tag,)
                    ).fetchall()
                    internal_styles_filter = [r["style_number"] for r in style_rows]
            except Exception as exc:
                print(f"[Products] Internal tag query failed: {exc}")

        # These reads used to run while data.db was already open, and the review
        # autoload could pull a Google Sheet into the request. Do them first,
        # from the saved summary only, then open the catalogue connection.
        ensure_dashboard_created_at_index()
        gmc_issues_by_product = _load_gmc_tdo_issue_summary(gmc_country)
        reviews_by_style = {}
        try:
            from services.reviews_service import get_product_review_summary_map
            reviews_by_style = get_product_review_summary_map(autoload=False)
        except Exception as exc:
            print(f"[Products] Reviews summary load failed: {exc}")

        data_conn = _get_data_db()

        # Bound to THIS file's columns: a data.db that has not yet gained the
        # newer Faire-IM columns must still return products, not fail the whole
        # statement and leave the page empty.
        query = f"SELECT * FROM dashboard WHERE 1=1 AND {visible_sql_for(data_conn)}"
        params: list = []

        if internal_tag:
            if internal_styles_filter:
                placeholders = ",".join(["?"] * len(internal_styles_filter))
                query += f" AND style IN ({placeholders})"
                params.extend(internal_styles_filter)
            else:
                query += " AND 1=0"

        # ── Asking for ONE style, by name ─────────────────────────────────
        # `search` is a browse: a substring across style, vendor, label and
        # tags, narrowed further by whatever the reader has set. `style` is a
        # lookup: this exact style, or nothing.
        #
        # They are kept apart because the browse carries a rule a lookup must
        # not inherit — see the vendor note below. Conflating them is what made
        # a valid link land on a list that did not contain the thing it named.
        # `styles`: a comma list from a Master custom-column filter (e.g. Status = Ready).
        # An empty list after parsing means "nothing matches" — never "no filter".
        if styles is not None:
            wanted = list(dict.fromkeys(item.strip() for item in styles.split(",") if item.strip()))[:5000]
            if wanted:
                query += f" AND style IN ({','.join(['?'] * len(wanted))})"
                params.extend(wanted)
            else:
                query += " AND 1=0"

        style_lookup = (style or "").strip()
        if style_lookup:
            query += " AND UPPER(TRIM(style)) = UPPER(TRIM(?))"
            params.append(style_lookup)

        if search:
            # Exact style searches use the existing (style, vendor) index. All
            # other searches match every word, including partial tag text.
            exact_style = data_conn.execute(
                "SELECT 1 FROM dashboard WHERE style = ? LIMIT 1", (search,)
            ).fetchone()
            if exact_style:
                query += " AND style = ?"
                params.append(search)
            else:
                for term in search.lower().split():
                    query += """
                        AND (
                            instr(LOWER(COALESCE(style, '')), ?) > 0
                            OR instr(LOWER(COALESCE(vendor, '')), ?) > 0
                            OR instr(LOWER(COALESCE(google_shopping_label_0, '')), ?) > 0
                            OR instr(LOWER(COALESCE(tags, '')), ?) > 0
                        )
                    """
                    params.extend([term, term, term, term])
        vendor_key = (vendor or "").strip()
        if vendor_key and vendor_key != "all":
            if vendor_key == NEW_YORK_VENDOR_FILTER or vendor_key.lower() == "new york vendor":
                placeholders = ",".join(["?"] * len(NEW_YORK_VENDOR_NAMES))
                query += f" AND UPPER(TRIM(COALESCE(vendor, ''))) IN ({placeholders})"
                params.extend([name.upper() for name in NEW_YORK_VENDOR_NAMES])
            else:
                # Must match idx_dashboard_vendor_norm / the visible-list index.
                # UPPER(TRIM(vendor)) cannot, so every page paid for a full scan.
                query += " AND UPPER(TRIM(COALESCE(vendor, ''))) = UPPER(TRIM(?))"
                params.append(vendor_key)
        elif not style_lookup:
            # ── A BROWSE-ONLY rule, and the bug that proved it ─────────────
            # Browsing every vendor at once, these two aggregate vendors are
            # suppressed: nearly every style they carry also appears under a
            # real vendor, so leaving them in shows the catalogue twice.
            #
            # That is a presentation rule about a LIST. It is not a statement
            # that the style does not exist, and applying it to a lookup made
            # it read as one: style 1356 is carried only by Kos Couture, so
            # "open 1356" returned nothing while 1357 — which also sits under
            # Master Products — opened fine. Two styles, same link, different
            # outcome, for a reason no reader could have guessed.
            #
            # So it is skipped for a lookup. Asked for one style by name, this
            # endpoint answers about that style and not about how a list of
            # them is best presented.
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
        if channel_filter and channel_filter != "all":
            if channel_filter == "tdo_only":
                query += """
                    AND UPPER(COALESCE(tdo_status, '')) = 'ACTIVE'
                    AND UPPER(COALESCE(wdo_status, '')) NOT IN ('ACTIVE', 'DRAFT')
                    AND UPPER(COALESCE(kos_status, '')) NOT IN ('ACTIVE', 'DRAFT')
                    AND UPPER(COALESCE(im_status, '')) NOT IN ('ACTIVE', 'DRAFT')
                    AND UPPER(COALESCE(faire_status, '')) NOT IN ('ACTIVE', 'DRAFT')
                """
            elif channel_filter == "tdo_wholesale":
                query += """
                    AND UPPER(COALESCE(tdo_status, '')) IN ('ACTIVE')
                    AND (
                        UPPER(COALESCE(wdo_status, '')) IN ('ACTIVE', 'DRAFT')
                        OR UPPER(COALESCE(kos_status, '')) IN ('ACTIVE', 'DRAFT')
                        OR UPPER(COALESCE(im_status, '')) IN ('ACTIVE', 'DRAFT')
                    )
                    AND NOT (
                        UPPER(COALESCE(wdo_status, '')) = 'ACTIVE'
                        AND UPPER(COALESCE(kos_status, '')) = 'ACTIVE'
                        AND UPPER(COALESCE(im_status, '')) = 'ACTIVE'
                    )
                """
            elif channel_filter in {"inventory_sync", "issues"}:
                pass
            else:
                raise HTTPException(status_code=400, detail="Invalid channel_status filter")
        approval_filter = (approval or "").strip().lower()
        if approval_filter and approval_filter != "all":
            allowed_approvals = {"approved", "partial", "disapproved", "pending", "unknown"}
            if approval_filter not in allowed_approvals:
                raise HTTPException(status_code=400, detail="Invalid approval filter")

            store_id_columns = ("tdo_product_id", "wdo_product_id", "kos_product_id", "im_product_id")
            if approval_filter == "unknown":
                known_product_ids = [
                    product_id
                    for product_id, summary in gmc_issues_by_product.items()
                    if (summary.get("gmc_approval_status") or "unknown").lower() != "unknown"
                ]
                if known_product_ids:
                    placeholders = ",".join(["?"] * len(known_product_ids))
                    known_checks = [
                        f"COALESCE(CAST({column} AS TEXT), '') NOT IN ({placeholders})"
                        for column in store_id_columns
                    ]
                    query += f" AND {' AND '.join(known_checks)}"
                    for _ in store_id_columns:
                        params.extend(known_product_ids)
            else:
                matching_product_ids = [
                    product_id
                    for product_id, summary in gmc_issues_by_product.items()
                    if (summary.get("gmc_approval_status") or "unknown").lower() == approval_filter
                ]
                if matching_product_ids:
                    placeholders = ",".join(["?"] * len(matching_product_ids))
                    match_checks = [
                        f"CAST({column} AS TEXT) IN ({placeholders})"
                        for column in store_id_columns
                    ]
                    query += f" AND ({' OR '.join(match_checks)})"
                    for _ in store_id_columns:
                        params.extend(matching_product_ids)
                else:
                    query += " AND 1=0"
        tag_list = [t.strip() for t in (tag or "").split(",") if t.strip() and t.strip() != "all"]
        exclude_tag_list = [t.strip() for t in (exclude_tag or "").split(",") if t.strip() and t.strip() != "all"]
        tag_expr = "',' || REPLACE(REPLACE(COALESCE(tags, ''), ', ', ','), ' ,', ',') || ','"
        tag_prefix_value = (tag_prefix or "").strip().lower()
        if tag_prefix_value:
            if tag_prefix_value not in {"best", "top", "sale"}:
                raise HTTPException(status_code=400, detail="Invalid tag_prefix filter")
            query += f" AND LOWER({tag_expr}) LIKE ?"
            params.append(f"%,{tag_prefix_value}%")
        for include in tag_list:
            query += f" AND instr({tag_expr}, ',' || ? || ',') > 0"
            params.append(include)
        for exclude in exclude_tag_list:
            query += f" AND instr({tag_expr}, ',' || ? || ',') = 0"
            params.append(exclude)

        # â”€â”€ Date range filter â”€â”€
        if merch:
            # Merch preset: TDO products created in last 6 months
            from datetime import datetime, timedelta
            six_months_ago = (datetime.utcnow() - timedelta(days=183)).strftime("%Y-%m-%dT00:00:00")
            query += " AND tdo_product_id IS NOT NULL AND created_at >= ?"
            params.append(six_months_ago)
        else:
            if date_from:
                query += " AND created_at >= ?"
                params.append(date_from)
            if date_to:
                query += " AND created_at <= ?"
                params.append(date_to + "T23:59:59")

        listing_issue_counts = None
        if include_listing_issue_counts:
            from services.product_listing_checks import issue_style_sets, count_issue_styles
            issue_sets = issue_style_sets()
            known_styles = set().union(*issue_sets.values())
            weights = {}
            if known_styles:
                # Only load rows with a saved issue; never scan other stores'
                # live APIs or build the full catalogue just to show counts.
                facet_query = query + " AND style IN (SELECT value FROM json_each(?))"
                facet_params = [*params, json.dumps(sorted(known_styles))]
                if channel_filter == "inventory_sync":
                    facet_rows = data_conn.execute(facet_query, facet_params).fetchall()
                    with get_db() as facet_conn:
                        summaries, _ = _store_variant_stats(facet_conn, facet_rows)
                    for row in facet_rows:
                        values = [summaries.get((str(row[f"{store}_product_id"]), store), {}).get("inventory") for store in STORE_NAMES]
                        if any(not isinstance(v, int) for v in values) or len(set(values)) > 1:
                            style_key = str(row["style"])
                            weights[style_key] = weights.get(style_key, 0) + 1
                else:
                    # Needs attention includes every saved issue, so no extra
                    # channel predicate is needed for its issue counts.
                    facet_query = facet_query.replace("SELECT *", "SELECT style, COUNT(*) AS n", 1) + " GROUP BY style"
                    weights = {str(row["style"]): row["n"] for row in data_conn.execute(facet_query, facet_params)}
            listing_issue_counts = count_issue_styles(weights, issue_sets)

        if listing_issue:
            from services.product_listing_checks import styles_with_issues
            # Filter before counting, sorting and pagination. A single JSON
            # parameter avoids SQLite's variable limit for large result sets.
            query += " AND style IN (SELECT value FROM json_each(?))"
            matching_styles = issue_sets[listing_issue] if include_listing_issue_counts else styles_with_issues(listing_issue)
            params.append(json.dumps(sorted(matching_styles)))

        inventory_sync_mode = channel_filter in {"inventory_sync", "issues"}
        oos_window = (oos_sold_window or "").strip().lower()
        if oos_window and oos_window not in {"30d", "60d", "90d", "12m"}:
            raise HTTPException(status_code=400, detail="Invalid oos_sold_window filter")
        oos_sold_mode = bool(oos_window)
        requested_sort = (sort or "").strip().lower()
        stock_sort = requested_sort == "total_inventory"
        post_sort_key = requested_sort if requested_sort in {
            "total_reviews", "avg_rating", "wholesale_price", "wholesale_diff",
            "semrush_volume", "semrush_position", "conversion_rate_30d",
            "conversion_rate_60d", "conversion_rate_90d", "conversion_rate_12m",
            "status", "cost", "retail_multiplier", "wholesale_multiplier",
            "days_of_inventory", "gmc_error_name",
        } or (inventory_sync_mode and requested_sort in _SYNC_STORE_METRIC_SORTS) else ""
        # "custom_<id>": a column added on Master Template. Its values live in the app database, so, like the
        # other derived sorts, the whole filtered list is built and sorted before the page is cut.
        import re as _re
        _custom_sort = _re.fullmatch(r"custom_(\d{1,12})", requested_sort)
        custom_sort_column = int(_custom_sort.group(1)) if _custom_sort else 0
        if custom_sort_column:
            post_sort_key = requested_sort
        count_query = query.replace("SELECT *", "SELECT COUNT(*)", 1)
        total = data_conn.execute(count_query, params).fetchone()[0]
        list_select = _dashboard_list_select(data_conn)
        if list_select != "SELECT *" and query.startswith("SELECT *"):
            query = list_select + query[len("SELECT *"):]

        # â”€â”€ Sort â”€â”€
        dashboard_columns = {
            str(col["name"])
            for col in data_conn.execute("PRAGMA table_info(dashboard)").fetchall()
        }
        sort_col_map = {
            "style_number": "style",
            "vendor": "vendor",
            "date_created": "created_at",
            "total_inventory": "total_inventory",
            "tdo_price": "tdo_price",
            "pageviews_30d": "pageviews_30d",
            "pageviews_60d": "pageviews_60d",
            "pageviews_90d": "pageviews_90d",
            "pageviews_12m": "VIEW_12MND",
            "units_sold_30d": "units_sold_30d",
            "units_sold_60d": "units_sold_60d",
            "units_sold_90d": "units_sold_90d",
            "units_sold_12m": "SOLD_12",
            "merch_sold_30": "merch_sold_30",
            "merch_sold_60": "merch_sold_60",
            "merch_sold_90": "merch_sold_90",
            "merch_sold_12m": "merch_sold_12m",
            "units_returned_30d": "units_returned_30d",
            "units_returned_60d": "units_returned_60d",
            "units_returned_90d": "units_returned_90d",
            "return_rate_30d": "return_rate_30d",
            "return_rate_60d": "return_rate_60d",
            "return_rate_90d": "return_rate_90d",
        }
        order_col = sort_col_map.get(sort or "", "created_at")
        dashboard_col_lc = {col.lower(): col for col in dashboard_columns}
        order_col = dashboard_col_lc.get(str(order_col).lower(), order_col)
        if order_col not in dashboard_columns:
            return_fallback_map = {
                "return_rate_30d": ("returns_30d", "units_returned_30d", "refunds_30d"),
                "return_rate_60d": ("returns_60d", "units_returned_60d", "refunds_60d"),
                "return_rate_90d": ("returns_90d", "units_returned_90d", "refunds_90d"),
            }
            fallback_candidates = return_fallback_map.get(order_col, ())
            order_col = next((col for col in fallback_candidates if col in dashboard_columns), None) or (
                "return_rate_90d" if "return_rate_90d" in dashboard_columns else "created_at"
            )
        order_dir = "ASC" if sort_dir == "asc" else "DESC"
        # Stock is ordered by the number the table shows (TDO variant cache,
        # else dashboard.total_inventory). That value is not a dashboard column.
        # Sort the narrow id/stock projection, then load only this page. A numeric
        # range still has to see every matching row before it can be sliced.
        stock_page = stock_sort and not range_filter and not inventory_sync_mode and not oos_sold_mode
        if not stock_page:
            query += f" ORDER BY {order_col} {order_dir}"
            if not range_filter and not inventory_sync_mode and not oos_sold_mode and not post_sort_key and not stock_sort:
                query += " LIMIT ? OFFSET ?"
                params.extend([per_page, (page - 1) * per_page])

        if stock_page:
            from_at = query.upper().find(" FROM ")
            narrow_sql = "SELECT id, style, tdo_product_id, total_inventory" + query[from_at:]
            narrow_rows = _sort_dashboard_rows_by_displayed_stock(
                data_conn.execute(narrow_sql, params).fetchall(),
                sort_dir,
            )
            offset = (page - 1) * per_page
            page_ids = [row["id"] for row in narrow_rows[offset:offset + per_page]]
            if not page_ids:
                rows = []
            else:
                placeholders = ",".join("?" * len(page_ids))
                fetched = data_conn.execute(
                    f"{list_select} FROM dashboard WHERE id IN ({placeholders})",
                    page_ids,
                ).fetchall()
                by_id = {row["id"]: row for row in fetched}
                rows = [by_id[row_id] for row_id in page_ids if row_id in by_id]
        else:
            rows = data_conn.execute(query, params).fetchall()
        data_conn.close()
    except HTTPException:
        raise
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"data.db read failed: {e}")

    # Filter displayed values before any pagination or derived-metric sorting.
    if range_filter:
        with get_db() as range_conn:
            rows = filter_dashboard_ranges(range_conn, rows, numeric_ranges)
        total = len(rows)
        if not inventory_sync_mode and not oos_sold_mode and not post_sort_key and not stock_sort:
            offset = (page - 1) * per_page
            rows = rows[offset:offset + per_page]

    # Issues and out-of-stock-sold filters drop rows after they are built, so
    # those modes sort the finished products instead of slicing here.
    if stock_sort and not stock_page and not inventory_sync_mode and not oos_sold_mode:
        rows = _sort_dashboard_rows_by_displayed_stock(rows, sort_dir)
        offset = (page - 1) * per_page
        rows = rows[offset:offset + per_page]

    # Fetch internal tags for all retrieved styles
    style_tags_map = {}
    if rows:
        matching_styles = [r["style"] for r in rows if r["style"]]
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
                print(f"[Products] Failed to query tags map: {exc}")

    products = []
    with get_db() as app_conn:
        if post_sort_key in {"semrush_volume", "semrush_position"}:
            product_semrush_by_path = _load_product_semrush_metrics(app_conn)
        else:
            page_paths = []
            for row in rows:
                product_url = row["tdo_store_link"] or row["wdo_store_link"] or row["kos_store_link"] or row["im_store_link"] or ""
                page_paths.append(_product_semrush_path(product_url))
            product_semrush_by_path = _load_product_semrush_metrics(app_conn, page_paths)
        if post_sort_key in {"semrush_volume", "semrush_position"}:
            def _semrush_metric_for_dashboard_row(row) -> float:
                product_url = row["tdo_store_link"] or row["wdo_store_link"] or row["kos_store_link"] or row["im_store_link"] or ""
                metrics = product_semrush_by_path.get(_product_semrush_path(product_url), {})
                if post_sort_key == "semrush_volume":
                    return float(metrics.get("volume") or 0)
                value = float(metrics.get("position") or 0)
                return value if value > 0 else 0

            rows = list(rows)
            rows.sort(key=lambda row: str(row["style"] or ""))
            if post_sort_key == "semrush_position":
                reverse = sort_dir != "asc"
                rows.sort(
                    key=lambda row: (
                        _semrush_metric_for_dashboard_row(row) <= 0,
                        -_semrush_metric_for_dashboard_row(row) if reverse else _semrush_metric_for_dashboard_row(row),
                    )
                )
            else:
                rows.sort(key=_semrush_metric_for_dashboard_row, reverse=(sort_dir != "asc"))
            offset = (page - 1) * per_page
            rows = rows[offset:offset + per_page]

        store_summaries, variant_gaps = _store_variant_stats(app_conn, rows)
        product_costs = {}
        if post_sort_key in {"cost", "retail_multiplier", "wholesale_multiplier"}:
            product_costs = {
                str(cost_row["style_number"]): float(cost_row["cost"])
                for cost_row in app_conn.execute(
                    "SELECT style_number, cost FROM product_costs WHERE cost IS NOT NULL"
                ).fetchall()
            }

        for row in rows:
            # Map dashboard columns â†’ Product shape expected by frontend
            admin_link = row["tdo_admin_link"] or row["wdo_admin_link"] or row["kos_admin_link"] or row["im_admin_link"] or ""
            product_url = row["tdo_store_link"] or row["wdo_store_link"] or row["kos_store_link"] or row["im_store_link"] or ""
            semrush_metrics = product_semrush_by_path.get(_product_semrush_path(product_url), {})

            def _store_summary(store: str) -> dict:
                product_id = row[f"{store}_product_id"]
                return store_summaries.get((str(product_id), store), {}) if product_id else {}

            tdo_summary = _store_summary("tdo")
            wdo_summary = _store_summary("wdo")
            kos_summary = _store_summary("kos")
            im_summary = _store_summary("im")
            faire_summary = store_summaries.get((f"faire:{row['style']}", "faire"), {})
            faire_im_summary = store_summaries.get((f"faire_im:{row['style']}", "faire_im"), {})
            tdo_price, tdo_inventory = tdo_summary.get("price"), tdo_summary.get("inventory")
            wdo_price, wdo_inventory = wdo_summary.get("price"), wdo_summary.get("inventory")
            kos_price, kos_inventory = kos_summary.get("price"), kos_summary.get("inventory")
            im_price, im_inventory = im_summary.get("price"), im_summary.get("inventory")
            row_keys = row.keys()
            row_keys_lc = {key.lower(): key for key in row_keys}
            def _row_val(*names: str):
                for name in names:
                    key = row_keys_lc.get(name.lower())
                    if key:
                        return row[key]
                return None
            faire_status_key = next((key for key in row_keys if key.lower() == "faire_status"), None)
            faire_store_link_key = next((key for key in row_keys if key.lower() == "faire_store_link"), None)
            faire_status = row[faire_status_key] if faire_status_key else ""
            faire_store_link = row[faire_store_link_key] if faire_store_link_key else ""
            faire_status_lower = str(faire_status or "").strip().lower()
            faire_is_published = "publish" in faire_status_lower and "unpublish" not in faire_status_lower
            faire_im_status = _row_val("faire_im_status") or ""
            faire_im_store_link = _row_val("faire_im_store_link") or ""
            faire_im_product_id_raw = _row_val("faire_im_product_id")
            faire_im_status_lower = str(faire_im_status or "").strip().lower()
            faire_im_is_published = "publish" in faire_im_status_lower and "unpublish" not in faire_im_status_lower
            gmc_summary = _merge_gmc_summaries(_gmc_summaries_for_row(row, gmc_issues_by_product))
            return_rate_30d = _row_val("return_rate_30d", "returns_rate_30d")
            return_rate_60d = _row_val("return_rate_60d", "returns_rate_60d")
            return_rate_90d = _row_val("return_rate_90d", "returns_rate_90d")
            returns_30d = _row_val("returns_30d", "units_returned_30d", "refunds_30d")
            returns_60d = _row_val("returns_60d", "units_returned_60d", "refunds_60d")
            returns_90d = _row_val("returns_90d", "units_returned_90d", "refunds_90d")
            review_summary = reviews_by_style.get(str(row["style"] or "").strip().upper(), {})

            products.append({
                "id": row["id"],
                "style_number": row["style"],
                "product_url": product_url,
                "admin_link": admin_link,
                "date_created": row["created_at"],
                "vendor": row["vendor"],
                "total_reviews": int(review_summary.get("count") or 0),
                "avg_rating": review_summary.get("average_rating") or 0,
                "semrush_volume": int(semrush_metrics.get("volume") or 0),
                "semrush_position": int(semrush_metrics.get("position") or 0),
                "semrush_previous_position": semrush_metrics.get("previous_position") or 0,
                "semrush_rank_change": semrush_metrics.get("rank_change") or 0,
                "semrush_keyword_count": int(semrush_metrics.get("keyword_count") or 0),
                "page_views_90d": row["pageviews_30d"] or 0,
                "units_sold_90d": row["units_sold_30d"] or 0,
                "views_per_unit": None,
                "conversion_rate": None,
                "return_rate_30d": return_rate_30d,
                "return_rate_60d": return_rate_60d,
                "return_rate_90d": return_rate_90d,
                "returns_30d": returns_30d,
                "returns_60d": returns_60d,
                "returns_90d": returns_90d,
                "current_target_tags": row["tags"] or "",
                "other_tags": "",
                "anomalies": "",
                "suggested_tag_action": "",
                "frank_approval": "",
                "listing_notes": row["notes"] or "",
                "blog_sync_status": "",
                "monitoring_status": "",
                "last_updated": "",
                "cached_at": "",
                "first_image_url": row["image_url"] or "",
                "total_inventory": tdo_inventory if tdo_inventory is not None else (row["total_inventory"] or 0),
                "tdo_inventory": tdo_inventory,
                "wdo_inventory": wdo_inventory,
                "kos_inventory": kos_inventory,
                "im_inventory": im_inventory,
                "faire_inventory": faire_summary.get("inventory"),
                "faire_im_inventory": faire_im_summary.get("inventory"),
                # Multi-store IDs (frontend needs these for card tabs)
                "tdo_product_id": row["tdo_product_id"],
                "wdo_product_id": row["wdo_product_id"],
                "kos_product_id": row["kos_product_id"],
                "im_product_id": row["im_product_id"],
                "tdo_admin_link": row["tdo_admin_link"],
                "wdo_admin_link": row["wdo_admin_link"],
                "kos_admin_link": row["kos_admin_link"],
                "im_admin_link": row["im_admin_link"],
                "tdo_store_link": row["tdo_store_link"],
                "wdo_store_link": row["wdo_store_link"],
                "kos_store_link": row["kos_store_link"],
                "im_store_link": row["im_store_link"],
                "faire_store_link": faire_store_link,
                "faire_im_product_id": faire_im_product_id_raw or ("faire_im" if faire_im_store_link or faire_im_is_published else None),
                "faire_im_sku": _row_val("faire_im_sku"),
                "faire_im_admin_link": _row_val("faire_im_admin_link"),
                "faire_im_store_link": faire_im_store_link,
                "tdo_status": row["tdo_status"],
                "wdo_status": row["wdo_status"],
                "kos_status": row["kos_status"],
                "im_status": row["im_status"],
                "faire_status": faire_status,
                "faire_im_status": faire_im_status,
                "faire_product_id": "faire" if faire_store_link or faire_is_published else None,
                "tdo_price": tdo_price if tdo_price is not None else row["tdo_price"],
                "wdo_price": wdo_price if wdo_price is not None else row["wdo_price"],
                "kos_price": kos_price if kos_price is not None else row["kos_price"],
                "im_price": im_price if im_price is not None else row["im_price"],
                "faire_price": faire_summary.get("price"),
                "faire_im_price": faire_im_summary.get("price") if faire_im_summary.get("price") is not None else _row_val("faire_im_price"),
                "variant_gaps": variant_gaps.get(str(row["style"]), {}),
                "tdo_compare_at": row["tdo_compare_at"],
                "wdo_compare_at": row["wdo_compare_at"],
                "kos_compare_at": row["kos_compare_at"],
                "im_compare_at": row["im_compare_at"],
                "faire_im_compare_at": _row_val("faire_im_compare_at"),
                "internal_tags": style_tags_map.get(row["style"], []),
                "google_shopping_label_0": _row_val("google_shopping_label_0", "custom_google_label", "custom_label", "google_custom_label", "custom_label_0") or "",
                "google_shopping_label_1": _row_val("google_shopping_label_1", "custom_label_1") or "",
                "google_shopping_label_2": _row_val("google_shopping_label_2", "custom_label_2") or "",
                "google_shopping_label_3": _row_val("google_shopping_label_3", "custom_label_3") or "",
                "google_shopping_label_4": _row_val("google_shopping_label_4", "custom_label_4") or "",
                "custom_google_label": _row_val("google_shopping_label_0", "custom_google_label", "custom_label", "google_custom_label", "custom_label_0") or "",
                "merch_sold": row["merch_sold"] if "merch_sold" in row.keys() else 0,
                "merch_sold_30": _row_val("merch_sold_30", "merchsold_30", "merch_sold") or 0,
                "merch_sold_60": _row_val("merch_sold_60", "merchsold_60") or 0,
                "merch_sold_90": _row_val("merch_sold_90", "merchsold_90") or 0,
                "merch_sold_12m": _row_val("merch_sold_12m", "merchsold_12m") or 0,
                # Multi-window analytics
                "pageviews_30d": row["pageviews_30d"] or 0,
                "pageviews_60d": row["pageviews_60d"] if "pageviews_60d" in row.keys() else 0,
                "pageviews_90d": row["pageviews_90d"] if "pageviews_90d" in row.keys() else 0,
                "pageviews_12m": _row_val("VIEW_12MND", "view_12mnd", "pageviews_12m", "pageviews_1yr") or 0,
                "pageviews_1yr": _row_val("VIEW_12MND", "view_12mnd", "pageviews_12m", "pageviews_1yr") or 0,
                "units_sold_30d": row["units_sold_30d"] or 0,
                "units_sold_60d": row["units_sold_60d"] if "units_sold_60d" in row.keys() else 0,
                "units_sold_90d": row["units_sold_90d"] if "units_sold_90d" in row.keys() else 0,
                "units_sold_12m": _row_val("SOLD_12", "sold_12", "units_sold_12m", "units_sold_1yr") or 0,
                "sold_12": _row_val("SOLD_12", "sold_12", "units_sold_12m", "units_sold_1yr") or 0,
                "most_sold_color_30d": row["most_sold_color"] or "",
                "most_sold_color_60d": row["most_sold_color_60d"] if "most_sold_color_60d" in row.keys() else "",
                "most_sold_color_90d": row["most_sold_color_90d"] if "most_sold_color_90d" in row.keys() else "",
                "most_sold_size_30d": row["most_sold_size"] or "",
                "most_sold_size_60d": row["most_sold_size_60d"] if "most_sold_size_60d" in row.keys() else "",
                "most_sold_size_90d": row["most_sold_size_90d"] if "most_sold_size_90d" in row.keys() else "",
                "gmc_issue_count": gmc_summary.get("gmc_issue_count", 0),
                "gmc_error_count": gmc_summary.get("gmc_error_count", 0),
                "gmc_warning_count": gmc_summary.get("gmc_warning_count", 0),
                "gmc_info_count": gmc_summary.get("gmc_info_count", 0),
                "gmc_affected_variants": gmc_summary.get("gmc_affected_variants", 0),
                "gmc_status_rows": gmc_summary.get("gmc_status_rows", 0),
                "gmc_approval_status": gmc_summary.get("gmc_approval_status", "unknown"),
                "gmc_shopping_approved_count": gmc_summary.get("gmc_shopping_approved_count", 0),
                "gmc_shopping_disapproved_count": gmc_summary.get("gmc_shopping_disapproved_count", 0),
                "gmc_shopping_pending_count": gmc_summary.get("gmc_shopping_pending_count", 0),
                "gmc_shopping_unknown_count": gmc_summary.get("gmc_shopping_unknown_count", 0),
                "gmc_local_disapproved_count": gmc_summary.get("gmc_local_disapproved_count", 0),
                "gmc_top_codes": gmc_summary.get("gmc_top_codes", []),
                "gmc_top_issues": gmc_summary.get("gmc_top_issues", []),
                "gmc_issue_details": gmc_summary.get("gmc_issue_details", []),
                "variants": [],
                "images": [],
            })

    def _post_sort_numeric_value(product: dict) -> float:
        if post_sort_key in {"retail_multiplier", "wholesale_multiplier"}:
            cost = product_costs.get(str(product.get("style_number") or ""))
            if cost is None or not math.isfinite(cost) or cost <= 0:
                return 0
            def positive_price(store):
                try:
                    value = float(product.get(f"{store}_price"))
                    return value if math.isfinite(value) and value > 0 else 0
                except (TypeError, ValueError):
                    return 0
            price = positive_price("tdo")
            if post_sort_key == "wholesale_multiplier":
                prices = [value for store in ("wdo", "kos") if (value := positive_price(store)) > 0]
                price = min(prices) if prices else positive_price("im")
            return price / cost
        if post_sort_key == "total_reviews":
            return float(product.get("total_reviews") or 0)
        if post_sort_key == "avg_rating":
            return float(product.get("avg_rating") or 0)
        if post_sort_key == "wholesale_price":
            values = []
            for store in ("wdo", "kos", "im"):
                value = product.get(f"{store}_price")
                try:
                    numeric = float(value)
                except (TypeError, ValueError):
                    continue
                if numeric > 0:
                    values.append(numeric)
            return min(values) if values else 0
        if post_sort_key == "wholesale_diff":
            prices = []
            for store in ("wdo", "kos", "im"):
                try:
                    price = float(product.get(f"{store}_price") or 0)
                except (TypeError, ValueError):
                    continue
                if price > 0:
                    prices.append(price)
            if not prices:
                return 0
            return 1 if len(prices) == 1 or all(abs(price - prices[0]) < 0.001 for price in prices) else 2
        if post_sort_key.startswith("conversion_rate_"):
            window = post_sort_key.removeprefix("conversion_rate_")
            views = float(product.get(f"pageviews_{window}") or 0)
            sold = float(product.get(f"units_sold_{window}") or 0)
            return sold / views if views > 0 else 0
        if post_sort_key == "status":
            for store in ("tdo", "wdo", "kos", "im"):
                product_id = product.get(f"{store}_product_id")
                status = str(product.get(f"{store}_status") or "").strip().lower()
                if not product_id or status in {"", "none", "draft"}:
                    return 1
            faire_status = str(product.get("faire_status") or "").strip().lower()
            faire_link = str(product.get("faire_store_link") or "").strip()
            faire_published = "publish" in faire_status and "unpublish" not in faire_status
            return 0 if faire_link or faire_published else 1
        if post_sort_key == "cost":
            return float(product_costs.get(str(product.get("style_number") or ""), -1))
        if post_sort_key == "semrush_volume":
            return float(product.get("semrush_volume") or 0)
        if post_sort_key == "semrush_position":
            value = float(product.get("semrush_position") or 0)
            return value if value > 0 else 0
        return 0


    if oos_sold_mode:
        def _oos_sold_value(product: dict) -> int:
            if oos_window == "60d":
                return int(product.get("units_sold_60d") or 0)
            if oos_window == "90d":
                return int(product.get("units_sold_90d") or 0)
            if oos_window == "12m":
                return int(product.get("units_sold_12m") or product.get("sold_12") or 0)
            return int(product.get("units_sold_30d") or 0)

        products = [
            product for product in products
            if int(product.get("total_inventory") or 0) <= 0 and _oos_sold_value(product) > 0
        ]
        total = len(products)

    if inventory_sync_mode:
        def _store_status(product: dict, store: str) -> str:
            return str(product.get(f"{store}_status") or "").strip().upper()

        def _is_active_or_draft(product: dict, store: str) -> bool:
            return _store_status(product, store) in {"ACTIVE", "DRAFT"}

        def _is_active(product: dict, store: str) -> bool:
            return _store_status(product, store) == "ACTIVE"

        def _matches_tdo_only(product: dict) -> bool:
            return (
                _is_active(product, "tdo")
                and not _is_active_or_draft(product, "wdo")
                and not _is_active_or_draft(product, "kos")
                and not _is_active_or_draft(product, "im")
                and not _is_active_or_draft(product, "faire")
            )

        def _matches_tdo_wholesale(product: dict) -> bool:
            has_wholesale = any(_is_active_or_draft(product, store) for store in ("wdo", "kos", "im"))
            all_wholesale_active = all(_is_active(product, store) for store in ("wdo", "kos", "im"))
            return _is_active(product, "tdo") and has_wholesale and not all_wholesale_active

        def _needs_inventory_sync(product: dict) -> bool:
            values = [
                product.get("tdo_inventory"),
                product.get("wdo_inventory"),
                product.get("kos_inventory"),
                product.get("im_inventory"),
            ]
            if any(not isinstance(value, int) for value in values):
                return True
            return len(set(values)) > 1

        if channel_filter == "issues":
            from services.product_listing_checks import styles_with_issues
            listing_issue_styles = styles_with_issues()
            products = [
                product for product in products
                if _matches_tdo_only(product) or _matches_tdo_wholesale(product) or _needs_inventory_sync(product)
                or str(product["style_number"]) in listing_issue_styles
            ]
        else:
            products = [product for product in products if _needs_inventory_sync(product)]
        total = len(products)

    if post_sort_key and post_sort_key not in {"semrush_volume", "semrush_position"}:
        products.sort(key=lambda product: str(product.get("style_number") or ""))
        if post_sort_key in _SYNC_STORE_METRIC_SORTS:
            products.sort(key=lambda product: _sync_store_metric_sort_key(product, post_sort_key, sort_dir != "asc"))
        elif custom_sort_column:
            # Only the Master Template's own columns, and only the products' own rows ("<page>::<row>" is another page's value).
            with get_db() as custom_conn:
                custom_values = {
                    str(value_row["row_key"]): str(value_row["value"] or "").strip()
                    for value_row in custom_conn.execute(
                        """SELECT v.row_key, v.value FROM panel_custom_values v
                           JOIN panel_custom_columns c ON c.id = v.column_id
                           WHERE c.id = ? AND c.panel_key IN ('products', 'products.master') AND c.archived_at IS NULL""",
                        (custom_sort_column,),
                    )
                    if "::" not in str(value_row["row_key"])
                }

            def custom_value(product) -> str:
                return custom_values.get(str(product.get("style_number") or ""), "")

            def custom_number(text: str):
                try:
                    number = float(text.replace(",", ""))
                except ValueError:
                    return None
                return number if math.isfinite(number) else None

            filled = [product for product in products if custom_value(product)]
            empty = [product for product in products if not custom_value(product)]
            # A column whose every value is a number sorts as numbers; anything else sorts as text.
            if filled and all(custom_number(custom_value(product)) is not None for product in filled):
                filled.sort(key=lambda product: custom_number(custom_value(product)), reverse=(sort_dir == "desc"))
            else:
                filled.sort(key=lambda product: custom_value(product).casefold(), reverse=(sort_dir == "desc"))
            # Rows with nothing in the column stay last in both directions.
            products[:] = filled + empty
        elif post_sort_key == "gmc_error_name":
            def error_name(product):
                details = product.get("gmc_issue_details") or []
                errors = [issue for issue in details if issue.get("severity") == "error"]
                names = [str(issue.get("description") or issue.get("code") or "").casefold()
                         for issue in (errors or details or product.get("gmc_top_issues") or product.get("gmc_top_codes") or [])]
                return min((name for name in names if name), default="")
            products.sort(key=error_name, reverse=(sort_dir == "desc"))
            # Keep errors first and missing GMC data last in either direction,
            # across the full result set before pagination.
            def gmc_group(product):
                if has_gmc_errors(product):
                    return 0
                has_data = any(int(product.get(key) or 0) > 0 for key in (
                    "gmc_status_rows", "gmc_issue_count", "gmc_warning_count",
                )) or any(product.get(key) for key in (
                    "gmc_issue_details", "gmc_top_issues", "gmc_top_codes",
                ))
                return 1 if has_data else 2
            products.sort(key=gmc_group)
        elif post_sort_key == "days_of_inventory":
            def inventory_order(product):
                value = _days_of_inventory(product, inventory_window)
                return (value is None, -value if value is not None and sort_dir != "asc" else value or 0)
            products.sort(key=inventory_order)
        elif post_sort_key in {"retail_multiplier", "wholesale_multiplier"}:
            # Missing price/cost displays a dash; keep these rows last in both directions.
            descending = sort_dir != "asc"
            def multiplier_order(product):
                value = _post_sort_numeric_value(product)
                return (value <= 0, -value if descending else value)
            products.sort(key=multiplier_order)
        elif post_sort_key == "semrush_position":
            reverse = sort_dir != "asc"
            products.sort(
                key=lambda product: (
                    _post_sort_numeric_value(product) <= 0,
                    -_post_sort_numeric_value(product) if reverse else _post_sort_numeric_value(product),
                )
            )
        else:
            products.sort(key=_post_sort_numeric_value, reverse=(sort_dir != "asc"))

    if stock_sort and (inventory_sync_mode or oos_sold_mode):
        descending = sort_dir != "asc"
        products.sort(
            key=lambda product: (
                -(int(product.get("total_inventory") or 0)) if descending else int(product.get("total_inventory") or 0),
                str(product.get("style_number") or ""),
            )
        )

    if inventory_sync_mode or oos_sold_mode or (post_sort_key and post_sort_key not in {"semrush_volume", "semrush_position"}):
        offset = (page - 1) * per_page
        products = products[offset:offset + per_page]
    result = {"products": products, "total": total, "page": page, "per_page": per_page}
    if listing_issue_counts is not None:
        result["listing_issue_counts"] = listing_issue_counts

    # Cache result
    # A sort on an added column is not cached: its values are edited right in the table, and the order must follow.
    if not custom_sort_column:
        cache_set(cache_key, result, ttl=120)

    return result



def _refresh_live_inventory_products(raw_products: list, limit: int = 1000) -> dict:
    """Fetch and save latest Shopify inventory for product rows."""
    requested = raw_products[:limit]
    results: dict[str, dict] = {}
    futures = {}
    live_rows: list[tuple[str, str, object, list[dict]]] = []

    # Keep concurrency low: each call hits variants.json and shares the store
    # bucket with webhooks / refunds / other syncs.
    with ThreadPoolExecutor(max_workers=2) as pool:
        for item in requested:
            if not isinstance(item, dict):
                continue
            style = str(item.get("style_number") or "").strip()
            if not style:
                continue
            results.setdefault(style, {"style_number": style, "errors": {}})
            for store in STORE_NAMES:
                pid = item.get(f"{store}_product_id")
                if not pid:
                    results[style][f"{store}_inventory"] = None
                    results[style]["errors"][store] = "missing product id"
                    continue
                future = pool.submit(_live_store_inventory, store, pid)
                futures[future] = (style, store, pid)

        for future in as_completed(futures):
            style, store, pid = futures[future]
            try:
                outcome = future.result()
            except Exception as exc:
                outcome = {"inventory": None, "variants": [], "error": str(exc)}
            results.setdefault(style, {"style_number": style, "errors": {}})
            results[style][f"{store}_inventory"] = outcome.get("inventory")
            if outcome.get("error"):
                results[style].setdefault("errors", {})[store] = outcome["error"]
            else:
                live_rows.append((style, store, pid, outcome.get("variants") or []))

    checked_at = datetime.utcnow().isoformat() + "Z"
    saved_variants = 0
    if live_rows:
        with get_db() as conn:
            for _style, store, pid, variants in live_rows:
                saved_variants += _save_live_store_inventory(conn, store, pid, variants, checked_at)
            conn.commit()
        cache_delete_pattern("products:*")

    return {
        "checked_at": checked_at,
        "saved": saved_variants > 0,
        "saved_variants": saved_variants,
        "products": list(results.values()),
    }


def _refresh_live_inventory_one_product(store: str, product_id: str) -> dict:
    """Same fetch+save path as the 6h live-inventory cron, for one product.

    Prefer webhook payload upserts for create/update/inventory events — those
    already carry variant qty and must not call Admin API on every webhook.
    """
    store_key = str(store or "").strip().lower()
    pid = str(product_id or "").strip()
    outcome = _live_store_inventory(store_key, pid)
    if outcome.get("error"):
        return {
            "checked_at": None,
            "saved": False,
            "saved_variants": 0,
            "inventory": outcome.get("inventory"),
            "error": outcome["error"],
            "store": store_key,
            "product_id": pid,
        }

    checked_at = datetime.utcnow().isoformat() + "Z"
    with get_db() as conn:
        saved = _save_live_store_inventory(
            conn, store_key, pid, outcome.get("variants") or [], checked_at,
        )
        conn.commit()
    cache_delete_pattern("products:*")
    return {
        "checked_at": checked_at,
        "saved": saved > 0,
        "saved_variants": saved,
        "inventory": outcome.get("inventory"),
        "error": None,
        "store": store_key,
        "product_id": pid,
    }


def refresh_live_inventory_for_vendor(vendor: str = "Master Products", limit: int = 1000) -> dict:
    """Scheduled live inventory refresh for the default Products page vendor."""
    data_conn = _get_data_db()
    rows = data_conn.execute(
        """
        SELECT style AS style_number, tdo_product_id, wdo_product_id, kos_product_id, im_product_id
          FROM dashboard
         WHERE LOWER(TRIM(vendor)) = LOWER(TRIM(?))
           AND (
                tdo_product_id IS NOT NULL OR wdo_product_id IS NOT NULL
             OR kos_product_id IS NOT NULL OR im_product_id IS NOT NULL
           )
         ORDER BY style
         LIMIT ?
        """,
        (vendor, limit),
    ).fetchall()
    data_conn.close()
    products = [dict(row) for row in rows]
    return _refresh_live_inventory_products(products, limit=limit)


@router.post("/live-inventory")
def get_live_inventory(payload: dict = Body(...), user: dict = Depends(require_dashboard_feature("products", "can_feature_products_live_inventory"))):
    """Fetch latest Shopify inventory for the current product table page."""
    raw_products = payload.get("products") if isinstance(payload, dict) else None
    if not isinstance(raw_products, list):
        raise HTTPException(status_code=400, detail="products list is required")
    return _refresh_live_inventory_products(raw_products, limit=1000)
@router.post("/live-google-labels")
def refresh_live_google_labels(payload: dict = Body(...), user: dict = Depends(require_dashboard_feature("products", "can_feature_products_live_labels"))):
    """Fetch Shopify google_shopping_label_0 live and persist it to data.db dashboard."""
    raw_products = payload.get("products") if isinstance(payload, dict) else None
    if not isinstance(raw_products, list):
        raise HTTPException(status_code=400, detail="products list is required")

    store = str(payload.get("store") or "tdo").strip().lower()
    if store not in STORE_NAMES:
        raise HTTPException(status_code=400, detail=f"Unsupported store: {store}")
    key = str(payload.get("key") or "custom_label_0").strip() or "custom_label_0"
    if key not in {"custom_label_0", "custom_label_1", "custom_label_2", "custom_label_3", "custom_label_4"}:
        raise HTTPException(status_code=400, detail="Invalid Google custom label key")

    requested = raw_products[:1000]
    results: dict[str, dict] = {}
    futures = {}
    from services.product_listing_checks import verified_unlisted_styles
    not_listed_styles = verified_unlisted_styles(store)

    with ThreadPoolExecutor(max_workers=6) as pool:
        for item in requested:
            if not isinstance(item, dict):
                continue
            style = str(item.get("style_number") or "").strip()
            if not style:
                continue
            vendor = str(item.get("vendor") or "").strip()
            pid = item.get(f"{store}_product_id")
            if not pid:
                # The general admin_link may belong to WDO/KOS/IM. Its product
                # ID must never be queried against a different Shopify store.
                admin_link = str(item.get(f"{store}_admin_link") or "")
                pid = extract_product_id(admin_link) if admin_link else None
            results.setdefault(style, {"style_number": style, "vendor": vendor, "label": "", "error": None})
            if not pid:
                if style in not_listed_styles:
                    results[style]["source"] = "not_listed"
                    continue
                results[style]["error"] = "missing product id"
                continue
            future = pool.submit(_live_google_custom_label, store, pid, key)
            futures[future] = (style, vendor)

        for future in as_completed(futures):
            style, vendor = futures[future]
            try:
                outcome = future.result()
            except Exception as exc:
                outcome = {"label": "", "error": str(exc)}
            results.setdefault(style, {"style_number": style, "vendor": vendor, "label": "", "error": None})
            results[style]["label"] = outcome.get("label") or ""
            results[style]["source"] = outcome.get("source") or ""
            results[style]["error"] = outcome.get("error")

    checked_at = datetime.utcnow().isoformat() + "Z"
    updated = 0
    failures = [item for item in results.values() if item.get("error")]
    missing_mapping_count = sum(item.get("error") == "missing product id" for item in failures)
    not_listed = [item for item in results.values() if item.get("source") == "not_listed"]
    blanks = [item for item in results.values() if not item.get("error") and item.get("source") != "not_listed" and not str(item.get("label") or "").strip()]
    successful = [item for item in results.values() if not item.get("error") and str(item.get("label") or "").strip()]

    if successful:
        data_conn = sqlite3.connect(settings.DATA_DB_PATH, timeout=30.0)
        try:
            columns = {row[1] for row in data_conn.execute("PRAGMA table_info(dashboard)").fetchall()}
            label_column = _google_shopping_label_column(key)
            if label_column not in columns:
                raise HTTPException(status_code=500, detail=f"dashboard.{label_column} column not found")
            for item in successful:
                style = item.get("style_number") or ""
                vendor = item.get("vendor") or ""
                label = item.get("label") or ""
                if vendor:
                    cur = data_conn.execute(
                        f"UPDATE dashboard SET {label_column} = ? WHERE style = ? AND COALESCE(vendor, '') = ?",
                        (label, style, vendor),
                    )
                    if cur.rowcount == 0:
                        cur = data_conn.execute(
                            f"UPDATE dashboard SET {label_column} = ? WHERE style = ?",
                            (label, style),
                        )
                else:
                    cur = data_conn.execute(
                        f"UPDATE dashboard SET {label_column} = ? WHERE style = ?",
                        (label, style),
                    )
                updated += max(cur.rowcount or 0, 0)
            data_conn.commit()
        finally:
            data_conn.close()
        cache_delete_pattern("products:*")
        cache_delete("product_google_labels")

    return {
        "checked_at": checked_at,
        "store": store,
        "key": key,
        "requested": len(requested),
        "updated": updated,
        "failed": len(failures),
        "failure_counts": {"missing_product_id": missing_mapping_count, "lookup_failed": len(failures) - missing_mapping_count},
        "not_listed": len(not_listed),
        "blank": len(blanks),
        "products": list(results.values()),
    }
