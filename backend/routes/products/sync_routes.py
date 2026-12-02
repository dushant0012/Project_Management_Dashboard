# Part of routes.products. Loaded in order by routes/products/__init__.py.
# Earlier feature files already defined the names this file uses.
if __name__ != "routes.products":
    raise RuntimeError("Import routes.products. This file is not a standalone module.")

@router.post("/sync")
async def start_product_sync(
    force: bool = False,
    user: dict = Depends(require_dashboard_feature("products", "can_feature_products_sync_products")),
):
    status = _get_sync_status()
    if status.get("status") == "running":
        return {"status": "running", **status}

    if not force and _is_product_cache_fresh():
        cache_age = _get_product_cache_age()
        return {
            **status,
            "status": "skipped",
            "reason": "cache_fresh",
            "cache": cache_age,
        }

    thread = threading.Thread(target=_run_product_sync, daemon=True)
    thread.start()
    return {**_get_sync_status(), "status": "started"}


@router.get("/sync-status")
async def get_product_sync_status(
    user: dict = Depends(require_dashboard_feature("products", "can_feature_products_all")),
):
    return _get_sync_status()


@router.post("/sync-blocking")
def sync_from_data_db(
    force: bool = False,
    user: dict = Depends(require_dashboard_feature("products", "can_feature_products_sync_products")),
):
    """Pull latest product data from data.db (dashboard table) â†’ app.db product_cache."""
    try:
        data_conn = _get_data_db()
        rows = data_conn.execute("SELECT * FROM dashboard WHERE TRIM(style) NOT LIKE '#%'").fetchall()
        data_conn.close()
        print(f"[Sync] data.db returned {len(rows)} dashboard rows")
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"data.db read failed: {e}")

    synced = 0
    with get_db(write=True) as conn:
        for row in rows:
            style = row["style"]
            if not style:
                continue
            vendor = row["vendor"] or ""

            # Use TDO links as primary (first available)
            admin_link = row["tdo_admin_link"] or row["wdo_admin_link"] or row["kos_admin_link"] or row["im_admin_link"] or ""
            product_url = row["tdo_store_link"] or row["wdo_store_link"] or row["kos_store_link"] or row["im_store_link"] or ""

            conn.execute("""
                INSERT INTO product_cache
                    (style_number, product_url, admin_link, date_created,
                     vendor, page_views_90d, units_sold_90d, views_per_unit,
                     conversion_rate, return_rate_90d, current_target_tags,
                     other_tags, anomalies, suggested_tag_action,
                     frank_approval, listing_notes, blog_sync_status,
                     monitoring_status, last_updated, cached_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
                ON CONFLICT(style_number) DO UPDATE SET
                    product_url=excluded.product_url,
                    admin_link=excluded.admin_link,
                    date_created=excluded.date_created,
                    vendor=excluded.vendor,
                    page_views_90d=excluded.page_views_90d,
                    units_sold_90d=excluded.units_sold_90d,
                    views_per_unit=excluded.views_per_unit,
                    conversion_rate=excluded.conversion_rate,
                    return_rate_90d=excluded.return_rate_90d,
                    current_target_tags=excluded.current_target_tags,
                    other_tags=excluded.other_tags,
                    anomalies=excluded.anomalies,
                    suggested_tag_action=excluded.suggested_tag_action,
                    frank_approval=excluded.frank_approval,
                    listing_notes=excluded.listing_notes,
                    blog_sync_status=excluded.blog_sync_status,
                    monitoring_status=excluded.monitoring_status,
                    last_updated=excluded.last_updated,
                    cached_at=datetime('now')
            """, (
                style,
                product_url,
                admin_link,
                row["created_at"] or "",
                vendor,
                row["pageviews_30d"] or 0,          # best proxy for 90d
                row["units_sold_30d"] or 0,          # best proxy for 90d
                "",                                   # views_per_unit (compute later if needed)
                None,                                 # conversion_rate
                None,                                 # return_rate
                row["tags"] or "",
                "",                                   # other_tags
                "",                                   # anomalies
                "",                                   # suggested_tag_action
                "",                                   # frank_approval
                row["notes"] or "",
                "",                                   # blog_sync_status
                "",                                   # monitoring_status
                "",                                   # last_updated
            ))
            synced += 1

    # Invalidate Redis caches
    cache_delete_pattern("products:*")
    cache_delete("product_stats")
    cache_delete("product_vendors")

    print(f"[Sync] Synced {synced} products from data.db â†’ product_cache")
    return {"synced": synced}


# â”€â”€ Helpers to get variants/images with fallback to product_id â”€â”€
