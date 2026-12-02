# Part of routes.products. Loaded in order by routes/products/__init__.py.
# Earlier feature files already defined the names this file uses.
if __name__ != "routes.products":
    raise RuntimeError("Import routes.products. This file is not a standalone module.")

def _push_and_log(style_number: str, admin_link: str, action_type: str, payload: dict, execute_fn):
    """Push to Shopify immediately and log result in queue for history."""
    pid = extract_product_id(admin_link)
    if not pid:
        err_msg = "No product ID in admin link"
        if action_type == "price_update":
            attempted_price = payload.get("newPrice") or payload.get("price") or ""
            compare_at = payload.get("compareAtPrice")
            price_details = f"Target Price: ${attempted_price}"
            if compare_at:
                price_details += f" (Compare At: ${compare_at})"
            err_msg = f"{price_details} | {err_msg}"
        _insert_shopify_queue(style_number, admin_link, action_type, payload, "failed", err_msg)
        raise HTTPException(status_code=400, detail=f"Could not extract product ID from admin link: {err_msg}")

    try:
        msg = execute_fn(pid, payload)
        print(f"[Shopify] âœ… {action_type} for {style_number} (product {pid}): {msg}")
        _insert_shopify_queue(style_number, admin_link, action_type, payload, "done", msg)
        return {"success": True, "message": msg, "product_id": pid}
    except Exception as e:
        print(f"[Shopify] âŒ {action_type} for {style_number} (product {pid}): {e}")
        traceback.print_exc()
        err_str = str(e)
        if action_type == "price_update":
            attempted_price = payload.get("newPrice") or payload.get("price") or ""
            compare_at = payload.get("compareAtPrice")
            price_details = f"Target Price: ${attempted_price}"
            if compare_at:
                price_details += f" (Compare At: ${compare_at})"
            err_str = f"{price_details} | Error: {e}"
        _insert_shopify_queue(style_number, admin_link, action_type, payload, "failed", err_str)
        raise HTTPException(status_code=502, detail=f"Shopify push failed: {err_str}")


def _resolve_store_admin_link(style_number: str, store: str) -> str:
    """Get admin_link for a specific store from data.db."""
    try:
        data_conn = _get_data_db()
        row = data_conn.execute("SELECT * FROM dashboard WHERE style = ?", (style_number,)).fetchone()
        data_conn.close()
        if row:
            admin_link = dict(row).get(f"{store}_admin_link") or ""
            if admin_link:
                return admin_link
    except Exception:
        pass
    return ""


def _admin_link_with_product_id(admin_link: str, product_id: str) -> str:
    if admin_link:
        return admin_link.rstrip("/").rsplit("/", 1)[0] + f"/{product_id}"
    return f"https://admin.shopify.com/products/{product_id}"


def _save_store_admin_link(style_number: str, store: str, admin_link: str) -> None:
    if store not in STORE_NAMES or not admin_link:
        return
    try:
        db_path = settings.DATA_DB_PATH
        pid = extract_product_id(admin_link)
        data_conn = sqlite3.connect(db_path, timeout=30.0)
        if pid:
            data_conn.execute(
                f"UPDATE dashboard SET {store}_admin_link = ?, {store}_product_id = ? WHERE style = ?",
                (admin_link, pid, style_number),
            )
        else:
            data_conn.execute(
                f"UPDATE dashboard SET {store}_admin_link = ? WHERE style = ?",
                (admin_link, style_number),
            )
        data_conn.commit()
        data_conn.close()
    except Exception as exc:
        print(f"[Shopify] Could not save refreshed {store} admin link for {style_number}: {exc}")


def _recover_store_admin_link_by_style(style_number: str, store: str, current_admin_link: str = "") -> str:
    """Find the live Shopify product by style/SKU when data.db has a stale product id."""
    try:
        from services.shopify_service import graphql_search_product

        product = (
            graphql_search_product(store, f"sku:'{style_number}'")
            or graphql_search_product(store, f"sku:{style_number}")
            or graphql_search_product(store, style_number)
        )
        product_id = str((product or {}).get("id") or "")
        if not product_id:
            return ""

        refreshed = _admin_link_with_product_id(current_admin_link, product_id)
        _save_store_admin_link(style_number, store, refreshed)
        return refreshed
    except Exception as exc:
        print(f"[Shopify] Could not recover {store} product link for {style_number}: {exc}")
        return ""


@router.post("/shopify/push-tag")
async def push_tag(data: TagPush, user: dict = Depends(require_dashboard_feature("products", "can_feature_products_all"))):
    if user["role"] != "admin" and not (
        check_section_access(user, "products", need_sub_edit_push_edit_tags=True)
    ):
        raise HTTPException(status_code=403, detail="Insufficient permissions to push tags. Requires Products All Tags Edit access.")
    from services.shopify_service import update_tags

    # Extract target store from payload or use admin_link to determine
    store = getattr(data, "store", None) or "tdo"
    admin_link = data.admin_link or _resolve_store_admin_link(data.style_number, store)
    if not admin_link:
        raise HTTPException(status_code=400, detail=f"No admin link for store {store}")

    action_type = f"tag_{data.action}"
    try:
        result = _push_and_log(
            data.style_number, admin_link, action_type,
            {"tag": data.tag, "store": store, **_push_history_actor(user)},
            lambda pid, p: update_tags(store, pid, action_type, p["tag"]),
        )
    except HTTPException as exc:
        if exc.status_code != 502 or "404" not in str(exc.detail):
            raise

        refreshed_admin_link = _recover_store_admin_link_by_style(data.style_number, store, admin_link)
        if not refreshed_admin_link or refreshed_admin_link == admin_link:
            raise

        result = _push_and_log(
            data.style_number, refreshed_admin_link, action_type,
            {"tag": data.tag, "store": store, "recoveredFromStaleProductId": True, **_push_history_actor(user)},
            lambda pid, p: update_tags(store, pid, action_type, p["tag"]),
        )

    # Invalidate card cache
    cache_delete_pattern(f"card:{data.style_number}:*")
    cache_delete_pattern(f"publication_status:{store}:{data.style_number}:*")
    return result


@router.post("/shopify/push-price")
async def push_price(data: PricePush, user: dict = Depends(require_dashboard_feature("products", "can_feature_products_edit_price"))):
    if user["role"] != "admin" and not (
        check_section_access(user, "products", need_sub_edit_push_edit_price=True)
    ):
        raise HTTPException(status_code=403, detail="Insufficient permissions to push prices. Requires Products Price Edit access.")
    from services.shopify_service import update_price

    store = getattr(data, "store", None) or "tdo"
    admin_link = data.admin_link or _resolve_store_admin_link(data.style_number, store)
    if not admin_link:
        err_msg = f"No admin link for store {store}"
        price_details = f"Target Price: ${data.new_price}"
        if data.compare_at_price:
            price_details += f" (Compare At: ${data.compare_at_price})"
        full_err = f"{price_details} | Error: {err_msg}"
        _insert_shopify_queue(
            data.style_number,
            "No Link",
            "price_update",
            {"newPrice": data.new_price, "compareAtPrice": data.compare_at_price, "store": store, **_push_history_actor(user)},
            "failed",
            full_err,
        )
        raise HTTPException(status_code=400, detail=full_err)

    payload = {"newPrice": data.new_price, "compareAtPrice": data.compare_at_price, "store": store, **_push_history_actor(user)}

    def _price_push_runner(link: str, extra_payload: dict | None = None):
        return _push_and_log(
            data.style_number, link, "price_update",
            {**payload, **(extra_payload or {})},
            lambda pid, p: f"{store.upper()}: {update_price(store, pid, p['newPrice'], p.get('compareAtPrice'))}",
        )

    try:
        result = await run_in_threadpool(_price_push_runner, admin_link, None)
    except HTTPException as exc:
        detail = str(exc.detail or "")
        if exc.status_code == 502 and "404" in detail:
            refreshed_admin_link = _recover_store_admin_link_by_style(data.style_number, store, admin_link)
            if not refreshed_admin_link or refreshed_admin_link == admin_link:
                raise
            result = await run_in_threadpool(
                _price_push_runner,
                refreshed_admin_link,
                {"recoveredFromStaleProductId": True, "retryReason": "shopify_404_refresh_keys"},
            )
            admin_link = refreshed_admin_link
        elif exc.status_code == 502 and "409" in detail:
            await asyncio.sleep(2)
            result = await run_in_threadpool(
                _price_push_runner,
                admin_link,
                {"retryReason": "shopify_409_wait_2s"},
            )
        else:
            raise

    # Keep the local table sources in sync after Shopify accepts the update.
    pid = extract_product_id(admin_link)
    if pid:
        with get_db() as conn:
            update_sql = "UPDATE product_variants SET price = ?"
            params: list = [data.new_price]
            if data.compare_at_price is not None:
                update_sql += ", compare_at_price = ?"
                params.append(data.compare_at_price or "")
            update_sql += " WHERE product_id = ? AND UPPER(store_name) = UPPER(?)"
            params.extend([pid, store])
            updated = conn.execute(update_sql, params).rowcount
            print(f"[Shopify] Updated app.db price for {updated} {store.upper()} variants (product {pid})")

        price_col = f"{store}_price"
        compare_col = f"{store}_compare_at"
        product_id_col = f"{store}_product_id"

        def dashboard_price(value: str | None) -> float | None:
            if value is None or str(value).strip() == "":
                return None
            try:
                return float(value)
            except (TypeError, ValueError):
                return None

        try:
            with sqlite3.connect(settings.DATA_DB_PATH, timeout=30.0) as data_conn:
                dashboard_cols = {
                    row[1] for row in data_conn.execute("PRAGMA table_info(dashboard)").fetchall()
                }
                if price_col in dashboard_cols:
                    set_parts = [f"{price_col} = ?"]
                    update_params: list = [dashboard_price(data.new_price)]
                    if compare_col in dashboard_cols:
                        set_parts.append(f"{compare_col} = ?")
                        update_params.append(dashboard_price(data.compare_at_price))

                    where_parts = ["style = ?"]
                    where_params: list = [data.style_number]
                    if product_id_col in dashboard_cols:
                        where_parts.append(f"CAST({product_id_col} AS TEXT) = ?")
                        where_params.append(str(pid))

                    update_params.extend(where_params)
                    updated_dashboard = data_conn.execute(
                        f"UPDATE dashboard SET {', '.join(set_parts)} WHERE {' OR '.join(where_parts)}",
                        update_params,
                    ).rowcount
                    data_conn.commit()
                    print(f"[Shopify] Updated data.db dashboard price for {updated_dashboard} {store.upper()} rows")
        except Exception as exc:
            print(f"[Shopify] Could not update data.db dashboard price for {data.style_number} {store.upper()}: {exc}")

    cache_delete_pattern("products:*")
    cache_delete_pattern(f"card:{data.style_number}:*")
    return result


@router.post("/shopify/push-custom-google-label")
def push_custom_google_label(data: CustomGoogleLabelPush, user: dict = Depends(require_dashboard_feature("products", "can_feature_products_all"))):
    if user["role"] != "admin" and not (
        check_section_access(user, "products", need_sub_edit_push_edit_google_label=True)
    ):
        raise HTTPException(status_code=403, detail="Insufficient permissions to push custom Google labels. Requires Products Google Label Edit access.")
    from services.shopify_service import update_custom_google_label

    store = getattr(data, "store", None) or "tdo"
    admin_link = data.admin_link or _resolve_store_admin_link(data.style_number, store)
    if not admin_link:
        raise HTTPException(status_code=400, detail=f"No admin link for store {store}")
    label = (data.label or "").strip()
    key = (data.key or "custom_label_0").strip() or "custom_label_0"
    label_column = _google_shopping_label_column(key)
    payload = {"label": label, "key": key, "store": store, **_push_history_actor(user)}

    try:
        result = _push_and_log(
            data.style_number, admin_link, "custom_google_label_update",
            payload,
            lambda pid, p: update_custom_google_label(store, pid, p["label"], p.get("key") or "custom_label_0"),
        )
    except HTTPException as exc:
        if exc.status_code != 502 or "404" not in str(exc.detail):
            raise

        refreshed_admin_link = _recover_store_admin_link_by_style(data.style_number, store, admin_link)
        if not refreshed_admin_link or refreshed_admin_link == admin_link:
            raise

        result = _push_and_log(
            data.style_number, refreshed_admin_link, "custom_google_label_update",
            {**payload, "recoveredFromStaleProductId": True},
            lambda pid, p: update_custom_google_label(store, pid, p["label"], p.get("key") or "custom_label_0"),
        )

    try:
        data_conn = sqlite3.connect(settings.DATA_DB_PATH, timeout=30.0)
        columns = {row[1] for row in data_conn.execute("PRAGMA table_info(dashboard)").fetchall()}
        if label_column in columns:
            data_conn.execute(
                f"UPDATE dashboard SET {label_column} = ? WHERE style = ?",
                (label, data.style_number),
            )
            data_conn.commit()
        data_conn.close()
    except Exception as exc:
        print(f"[Shopify] Could not update {label_column} locally for {data.style_number}: {exc}")

    cache_delete_pattern("products:*")
    cache_delete_pattern(f"card:{data.style_number}:*")
    return result


@router.post("/faire/push-price")
async def push_faire_price(data: FairePricePush, user: dict = Depends(require_dashboard_feature("products", "can_feature_products_edit_price"))):
    if user["role"] != "admin" and not (
        check_section_access(user, "products", need_sub_edit_push_edit_price=True)
    ):
        raise HTTPException(status_code=403, detail="Insufficient permissions to push Faire prices. Requires Products Price Edit access.")
    try:
        wholesale_price = float(data.new_price)
        retail_price = float(data.retail_price) if data.retail_price else None
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Invalid Faire price")

    if wholesale_price <= 0:
        raise HTTPException(status_code=400, detail="Faire price must be greater than 0")

    admin_link = f"faire:{data.style_number}"
    payload = {
        "style_number": data.style_number,
        "wholesale_price": wholesale_price,
        "retail_price": retail_price,
        "target": "faire",
        "store": "faire",
        **_push_history_actor(user),
    }

    try:
        FaireService, normalize_sku = _import_faire_service()
        service = FaireService()
        matched = _faire_matches_style(service, normalize_sku, data.style_number)
        variant_ids = [v.get("id") or v.get("product_variant_id") for v in matched]
        variant_ids = [str(v) for v in variant_ids if v]
        if not variant_ids:
            err_msg = f"No Faire variants found for {data.style_number}"
            price_details = f"Target Price: ${wholesale_price:.2f}"
            if retail_price:
                price_details += f" (Retail: ${retail_price:.2f})"
            full_err = f"{price_details} | {err_msg}"
            _insert_shopify_queue(data.style_number, admin_link, "Faire Price", payload, "failed", full_err)
            raise HTTPException(status_code=404, detail=full_err)

        result = service.update_prices_by_variant_ids(
            variant_ids,
            wholesale_price=wholesale_price,
            retail_price=retail_price,
        )
        _FAIRE_VARIANTS_CACHE["loaded_at"] = 0.0
        _FAIRE_VARIANTS_CACHE["variants"] = None
        cache_delete_pattern(f"card:{data.style_number}:*")
        cache_delete_pattern(f"faire_available:*:{data.style_number}")
        cache_delete_pattern("faire:variants_by_sku:*")

        success_msg = f"Faire price updated to ${wholesale_price:.2f} across {result['updated']} variant(s)"
        _insert_shopify_queue(data.style_number, admin_link, "Faire Price", payload, "done", success_msg)
        return {
            "success": True,
            "message": success_msg,
            "updated": result["updated"],
        }
    except HTTPException as http_exc:
        if "Target Price:" not in str(http_exc.detail):
            price_details = f"Target Price: ${wholesale_price:.2f}"
            if retail_price:
                price_details += f" (Retail: ${retail_price:.2f})"
            full_err = f"{price_details} | Error: {http_exc.detail}"
            _insert_shopify_queue(data.style_number, admin_link, "Faire Price", payload, "failed", full_err)
            raise HTTPException(status_code=http_exc.status_code, detail=full_err)
        raise
    except Exception as exc:
        price_details = f"Target Price: ${wholesale_price:.2f}"
        if retail_price:
            price_details += f" (Retail: ${retail_price:.2f})"
        err_msg = f"{price_details} | Faire price update failed: {exc}"
        print(f"[Faire] Price update failed for {data.style_number}: {exc}")
        traceback.print_exc()
        _insert_shopify_queue(data.style_number, admin_link, "Faire Price", payload, "failed", err_msg)
        raise HTTPException(status_code=502, detail=err_msg)


@router.post("/faire-im/push-price")
async def push_faire_im_price(data: FairePricePush, user: dict = Depends(require_dashboard_feature("products", "can_feature_products_edit_price"))):
    if user["role"] != "admin" and not (
        check_section_access(user, "products", need_sub_edit_push_edit_price=True)
    ):
        raise HTTPException(status_code=403, detail="Insufficient permissions to push Faire IM prices. Requires Products Price Edit access.")
    try:
        wholesale_price = float(data.new_price)
        retail_price = float(data.retail_price) if data.retail_price else None
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Invalid Faire IM price")

    if wholesale_price <= 0:
        raise HTTPException(status_code=400, detail="Faire IM price must be greater than 0")

    admin_link = f"faire_im:{data.style_number}"
    payload = {
        "style_number": data.style_number,
        "wholesale_price": wholesale_price,
        "retail_price": retail_price,
        "target": "faire_im",
        "store": "faire_im",
        **_push_history_actor(user),
    }

    try:
        FaireService, normalize_sku = _import_faire_service()
        service = _faire_im_service(FaireService)
        variant_ids, db_skus = _faire_im_variant_ids_for_style(service, normalize_sku, data.style_number)
        if not variant_ids:
            sku_text = ", ".join(db_skus[:5]) if db_skus else "no faire_im_sku in DB"
            err_msg = f"No Faire IM variants found for {data.style_number} ({sku_text})"
            price_details = f"Target Price: ${wholesale_price:.2f}"
            if retail_price:
                price_details += f" (Retail: ${retail_price:.2f})"
            full_err = f"{price_details} | {err_msg}"
            _insert_shopify_queue(data.style_number, admin_link, "Faire IM Price", payload, "failed", full_err)
            raise HTTPException(status_code=404, detail=full_err)

        result = service.update_prices_by_variant_ids(
            variant_ids,
            wholesale_price=wholesale_price,
            retail_price=retail_price,
        )
        cache_delete_pattern(f"card:{data.style_number}:*")
        cache_delete_pattern("faire:variants_by_sku:*")

        success_msg = f"Faire IM price updated to ${wholesale_price:.2f} across {result['updated']} variant(s)"
        _insert_shopify_queue(data.style_number, admin_link, "Faire IM Price", payload, "done", success_msg)
        return {"success": True, "message": success_msg, "updated": result["updated"]}
    except HTTPException as http_exc:
        if "Target Price:" not in str(http_exc.detail):
            price_details = f"Target Price: ${wholesale_price:.2f}"
            if retail_price:
                price_details += f" (Retail: ${retail_price:.2f})"
            full_err = f"{price_details} | Error: {http_exc.detail}"
            _insert_shopify_queue(data.style_number, admin_link, "Faire IM Price", payload, "failed", full_err)
            raise HTTPException(status_code=http_exc.status_code, detail=full_err)
        raise
    except Exception as exc:
        price_details = f"Target Price: ${wholesale_price:.2f}"
        if retail_price:
            price_details += f" (Retail: ${retail_price:.2f})"
        err_msg = f"{price_details} | Faire IM price update failed: {exc}"
        print(f"[Faire IM] Price update failed for {data.style_number}: {exc}")
        traceback.print_exc()
        _insert_shopify_queue(data.style_number, admin_link, "Faire IM Price", payload, "failed", err_msg)
        raise HTTPException(status_code=502, detail=err_msg)
@router.get("/shopify/publications")
async def shopify_publications(store: str = "tdo", user: dict = Depends(require_dashboard_feature("products", "can_feature_products_all"))):
    if user["role"] != "admin" and not (
        check_section_access(user, "products", need_sub_edit_push_view_publish_channels=True)
    ):
        raise HTTPException(status_code=403, detail="Insufficient permissions to view Shopify publications.")
    from services.shopify_service import get_publications

    try:
        publications = get_publications(store)
        return {"store": store, "publications": publications}
    except Exception as exc:
        message = str(exc)
        if "read_publications" in message or "Access denied for publications" in message:
            raise HTTPException(status_code=403, detail=f"{store.upper()} permission missing: read_publications scope required")
        raise HTTPException(status_code=502, detail=f"Failed to load {store.upper()} sales channels")


@router.get("/shopify/publication-status/{style_number}")
async def shopify_product_publication_status(
    style_number: str,
    store: str = "tdo",
    user: dict = Depends(require_dashboard_feature("products", "can_feature_products_all")),
):
    if user["role"] != "admin" and not (
        check_section_access(user, "products", need_sub_edit_push_view_publish_channels=True)
    ):
        raise HTTPException(status_code=403, detail="Insufficient permissions to view Shopify publication status.")

    store = str(store or "tdo").strip().lower()
    if store not in STORE_NAMES:
        raise HTTPException(status_code=400, detail="Publication status is available only for Shopify stores.")

    row = _dashboard_style_row_for_store(style_number, store)
    if not row:
        raise HTTPException(status_code=404, detail=f"Style {style_number} not found")

    row_dict = dict(row)
    product_id = row_dict.get(f"{store}_product_id")
    if not product_id:
        product_id = extract_product_id(str(row_dict.get(f"{store}_admin_link") or ""))
    if not product_id and store == "tdo":
        product_id = extract_product_id(str(row_dict.get("admin_link") or ""))
    if not product_id:
        raise HTTPException(status_code=404, detail=f"No {store.upper()} Shopify product ID found for style {style_number}")

    from services.shopify_service import get_product_publication_channels

    cache_key = f"publication_status:{store}:{style_number}:{product_id}"
    cached = cache_get(cache_key)
    if cached:
        return cached

    try:
        result = get_product_publication_channels(store, str(product_id))
        result.update({
            "style_number": style_number,
            "store": store,
        })
        cache_set(cache_key, result, ttl=300)
        return result
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        message = str(exc)
        if "read_publications" in message or "Access denied for publications" in message:
            raise HTTPException(status_code=403, detail=f"{store.upper()} permission missing: read_publications scope required")
        raise HTTPException(status_code=502, detail=f"Failed to load {store.upper()} publication status")


@router.post("/shopify/publish-channels")
async def publish_channels(data: PublishChannelsPush, user: dict = Depends(require_dashboard_feature("products", "can_feature_products_all"))):
    if user["role"] != "admin" and not (
        check_section_access(user, "products", need_sub_edit_push_edit_publish_channels=True)
    ):
        raise HTTPException(status_code=403, detail="Insufficient permissions to publish channels. Requires Products Publish Channels Edit access.")
    from services.shopify_service import publish_product_to_all_channels

    store = getattr(data, "store", None) or "tdo"
    admin_link = data.admin_link or _resolve_store_admin_link(data.style_number, store)
    if not admin_link:
        raise HTTPException(status_code=400, detail=f"No {store.upper()} admin link/product id for {data.style_number}")
    try:
        result = _push_and_log(
            data.style_number,
            admin_link,
            "publish_channels",
            {"store": store, "publication_ids": data.publication_ids or [], **_push_history_actor(user)},
            lambda pid, p: publish_product_to_all_channels(store, pid, data.publication_ids),
        )
    except HTTPException as exc:
        if exc.status_code == 404 and "Product not found" in str(exc.detail):
            fresh = _resolve_store_admin_link(data.style_number, store, refresh=True)
            if fresh and fresh != admin_link:
                result = _push_and_log(
                    data.style_number,
                    fresh,
                    "publish_channels",
                    {"store": store, "publication_ids": data.publication_ids or [], "refreshed_admin_link": True, **_push_history_actor(user)},
                    lambda pid, p: publish_product_to_all_channels(store, pid, data.publication_ids),
                )
            else:
                raise
        else:
            raise
    cache_delete_pattern(f"card:{data.style_number}:*")
    cache_delete_pattern(f"publication_status:{store}:{data.style_number}:*")
    return result


@router.post("/shopify/push-status")
async def push_status(data: StatusPush, user: dict = Depends(require_dashboard_feature("products", "can_feature_products_all"))):
    if user["role"] != "admin" and not (
        check_section_access(user, "products", need_sub_edit_push_edit_status=True)
    ):
        raise HTTPException(status_code=403, detail="Insufficient permissions to push status. Requires Products Status Edit access.")
    from services.shopify_service import update_status

    store = getattr(data, "store", None) or "tdo"
    admin_link = data.admin_link or _resolve_store_admin_link(data.style_number, store)
    if not admin_link:
        raise HTTPException(status_code=400, detail=f"No admin link for store {store}")

    try:
        result = _push_and_log(
            data.style_number, admin_link, "status_update",
            {"status": data.status, "store": store, **_push_history_actor(user)},
            lambda pid, p: update_status(store, pid, p["status"]),
        )
    except HTTPException as exc:
        if exc.status_code != 502 or "404" not in str(exc.detail):
            raise

        refreshed_admin_link = _recover_store_admin_link_by_style(data.style_number, store, admin_link)
        if not refreshed_admin_link or refreshed_admin_link == admin_link:
            raise

        result = _push_and_log(
            data.style_number, refreshed_admin_link, "status_update",
            {"status": data.status, "store": store, "recoveredFromStaleProductId": True, **_push_history_actor(user)},
            lambda pid, p: update_status(store, pid, p["status"]),
        )

    cache_delete_pattern(f"card:{data.style_number}:*")
    return result


def _format_money(value) -> str:
    if value in (None, ""):
        return ""
    try:
        cleaned = str(value).replace("$", "").replace(",", "").strip()
        return f"${float(cleaned):.2f}"
    except Exception:
        return str(value)


def _resolve_synced_column_and_value(action_type: str, payload: dict, result_message: str = "") -> tuple[str, str, str, str]:
    """
    Returns (synced_column, synced_value, retail_price, wholesale_price)
    """
    act = (action_type or "").strip().lower()
    payload = payload or {}
    store = str(payload.get("store") or payload.get("target") or "").strip().lower()

    retail = ""
    wholesale = ""
    column = "General"
    value = ""

    price_val = payload.get("newPrice") or payload.get("price") or payload.get("retailPrice")

    if "price" in act:
        if "faire im" in act:
            column = "Faire IM Price"
            ret = _format_money(payload.get("retailPrice") or payload.get("retail"))
            wh = _format_money(payload.get("wholesalePrice") or payload.get("wholesale"))
            retail = ret
            wholesale = wh
            value = f"Retail: {ret} / Wholesale: {wh}" if (ret and wh) else (ret or wh)
        elif "faire" in act:
            column = "Faire Price"
            ret = _format_money(payload.get("retailPrice") or payload.get("retail"))
            wh = _format_money(payload.get("wholesalePrice") or payload.get("wholesale"))
            retail = ret
            wholesale = wh
            value = f"Retail: {ret} / Wholesale: {wh}" if (ret and wh) else (ret or wh)
        elif store == "tdo":
            column = "Retail Price"
            retail = _format_money(price_val)
            value = retail
        else:
            column = "Wholesale Price"
            wholesale = _format_money(price_val)
            value = wholesale
    elif "status" in act:
        column = "Status"
        value = str(payload.get("status") or "").upper()
    elif "tag" in act:
        column = "Tags"
        tags = payload.get("tags") or payload.get("tag") or ""
        value = ", ".join(tags) if isinstance(tags, list) else str(tags)
    elif "google" in act or "label" in act:
        column = "Google Label"
        value = str(payload.get("label") or payload.get("custom_label_0") or "")
    elif "channel" in act or "publish" in act:
        column = "Sales Channels"
        pids = payload.get("publication_ids") or []
        value = f"{len(pids)} Channels" if pids else "Published"
    elif "note" in act:
        column = "Notes"
        value = str(payload.get("note") or payload.get("content") or "")
    else:
        column = action_type.replace("_", " ").title() if action_type else "Sync"
        value = str(payload.get("value") or price_val or "")

    if not retail:
        m = re.search(r"\bTDO\s+\$([0-9,.]+(?:\.\d+)?)", result_message or "", re.I)
        if m:
            retail = _format_money(m.group(1))
    if not wholesale:
        m = re.search(r"\b(?:WDO|KOS|IM)\s+\$([0-9,.]+(?:\.\d+)?)", result_message or "", re.I)
        if m:
            wholesale = _format_money(m.group(1))

    return column, value, retail, wholesale


@router.get("/shopify/push-history")
def get_shopify_push_history(
    date: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    action: Optional[str] = None,
    status: Optional[str] = None,
    style_number: Optional[str] = None,
    store: Optional[str] = None,
    search: Optional[str] = None,
    sync_fields: Optional[str] = None,
    limit: int = Query(default=100, ge=1, le=1000),
    user: dict = Depends(_require_product_push_history()),
):
    where = []
    params: list = []

    if user.get("role") != "admin":
        actor_user_id = _current_user_id(user)
        if actor_user_id is None:
            where.append("1=0")
        else:
            where.append("actor_user_id = ?")
            params.append(actor_user_id)

    target_date = (date or "").strip()
    if target_date.lower() == "all":
        pass
    elif start_date or end_date:
        if start_date:
            where.append("substr(COALESCE(processed_at, created_at), 1, 10) >= ?")
            params.append(start_date.strip())
        if end_date:
            where.append("substr(COALESCE(processed_at, created_at), 1, 10) <= ?")
            params.append(end_date.strip())
        target_date = f"{start_date or ''} - {end_date or ''}".strip(" -")
    elif target_date:
        where.append("(substr(COALESCE(processed_at, created_at), 1, 10) = ? OR substr(created_at, 1, 10) = ?)")
        params.extend([target_date, target_date])
    else:
        target_date = datetime.utcnow().strftime("%Y-%m-%d")
        where.append("(substr(COALESCE(processed_at, created_at), 1, 10) = ? OR substr(created_at, 1, 10) = ?)")
        params.extend([target_date, target_date])

    if action and action != "all":
        if action == "price":
            where.append("(action_type LIKE '%price%' OR action_type = 'Price')")
        elif action == "status":
            where.append("action_type LIKE '%status%'")
        elif action == "tags":
            where.append("(action_type LIKE '%tag%' OR action_type = 'Tags')")
        elif action == "google_label":
            where.append("(action_type LIKE '%label%' OR action_type LIKE '%google%')")
        else:
            where.append("action_type = ?")
            params.append(action)

    if status and status != "all":
        where.append("status = ?")
        params.append(status.lower())

    if style_number and style_number.strip():
        where.append("style_number LIKE ?")
        params.append(f"%{style_number.strip()}%")

    if store and store != "all":
        s_val = f"%{store.strip()}%"
        where.append("(payload LIKE ? OR admin_link LIKE ?)")
        params.extend([s_val, s_val])

    if search and search.strip():
        s = f"%{search.strip()}%"
        where.append("(style_number LIKE ? OR payload LIKE ? OR result_message LIKE ?)")
        params.extend([s, s, s])

    # Sync Log only displays these payload keys. Filtering here keeps stock and
    # other queue rows from filling the limit when no date is selected.
    allowed_sync_fields = ("retail", "wholesale", "google_label", "tags", "stock")
    requested_sync_fields = []
    for key in (sync_fields or "").split(","):
        key = key.strip()
        if key in allowed_sync_fields and key not in requested_sync_fields:
            requested_sync_fields.append(key)
    if requested_sync_fields:
        where.append("(" + " OR ".join(
            f"json_extract(payload, '$.sync_fields.{key}') IS NOT NULL" for key in requested_sync_fields
        ) + ")")

    where_sql = " AND ".join(where) if where else "1=1"

    with get_db() as conn:
        try:
            conn.execute("DELETE FROM shopify_queue WHERE datetime(COALESCE(processed_at, created_at)) < datetime('now', '-30 days')")
        except Exception:
            pass
        rows = conn.execute(
            f"""
            SELECT id, style_number, admin_link, action_type, payload, actor_user_id, status, result_message, created_at, processed_at
            FROM shopify_queue
            WHERE {where_sql}
            ORDER BY COALESCE(processed_at, created_at) DESC, id DESC
            LIMIT ?
            """,
            [*params, limit],
        ).fetchall()
        summary_rows = conn.execute(
            f"""
            SELECT status, COUNT(*) AS count
            FROM shopify_queue
            WHERE {where_sql}
            GROUP BY status
            """,
            params,
        ).fetchall()

    history = []
    style_set = set()
    for row in rows:
        item = dict(row)
        try:
            item["payload"] = json.loads(item.get("payload") or "{}")
        except Exception:
            item["payload"] = {}
        item["store"] = _push_history_store_label(item.get("payload"), item.get("result_message"), item.get("admin_link"))
        item["pushed_by"] = str(item.get("payload", {}).get("pushed_by") or item.get("payload", {}).get("pushedBy") or "")

        col, val, ret, wh = _resolve_synced_column_and_value(item.get("action_type") or "", item["payload"], item.get("result_message") or "")
        item["synced_column"] = col
        item["synced_value"] = val
        item["pushed_retail"] = ret
        item["pushed_wholesale"] = wh

        st_num = str(item.get("style_number") or "").strip()
        if st_num:
            style_set.add(st_num)
        history.append(item)

    if style_set:
        try:
            data_conn = sqlite3.connect(settings.DATA_DB_PATH, timeout=5.0)
            placeholders = ",".join("?" for _ in style_set)
            img_rows = data_conn.execute(
                f"SELECT style, image_url FROM dashboard WHERE style IN ({placeholders}) AND image_url IS NOT NULL AND image_url != ''",
                list(style_set)
            ).fetchall()
            img_map = {str(r[0]): str(r[1]) for r in img_rows}
            data_conn.close()
            for item in history:
                item["image_url"] = img_map.get(str(item.get("style_number") or "").strip(), "")
        except Exception:
            pass

    summary = {"total": sum(int(r["count"] or 0) for r in summary_rows), "done": 0, "failed": 0, "pending": 0}
    for row in summary_rows:
        key = str(row["status"] or "").lower()
        if key in summary:
            summary[key] = int(row["count"] or 0)

    return {"date": target_date, "summary": summary, "history": history}


@router.get("/shopify/ingestion-status")
def get_shopify_ingestion_status(
    user: dict = Depends(_require_product_push_history()),
):
    stores_data = []
    store_meta = {
        "TDO": {"name": "The Dress Outlet (TDO)", "type": "Shopify Retail"},
        "WDO": {"name": "Wholesale Dress Outlet (WDO)", "type": "Shopify Wholesale"},
        "KOS": {"name": "Kids Outlet Store (KOS)", "type": "Shopify Kids"},
        "IM": {"name": "Inventory Master (IM)", "type": "Shopify Main"},
        "FAIRE": {"name": "Faire Wholesale & IM", "type": "B2B Marketplace"},
    }

    store_counts = {}
    total_catalog = 0
    last_catalog_sync = None
    try:
        data_conn = sqlite3.connect(settings.DATA_DB_PATH, timeout=5.0)
        try:
            prod_rows = data_conn.execute(
                "SELECT store_name, COUNT(*) AS count, MAX(updated_at) AS last_sync FROM products GROUP BY store_name"
            ).fetchall()
            for r in prod_rows:
                s_name = str(r[0] or "").upper()
                store_counts[s_name] = {"count": int(r[1] or 0), "last_sync": str(r[2] or "")}
        except Exception:
            pass

        try:
            dash_row = data_conn.execute("SELECT COUNT(*), MAX(live_inventory_checked_at) FROM dashboard").fetchone()
            if dash_row:
                total_catalog = int(dash_row[0] or 0)
                last_catalog_sync = str(dash_row[1] or "")
        except Exception:
            pass
        data_conn.close()
    except Exception as exc:
        print(f"[Ingestion Status] data.db query error: {exc}")

    for code, meta in store_meta.items():
        c_info = store_counts.get(code, {})
        stores_data.append({
            "store": code,
            "name": meta["name"],
            "type": meta["type"],
            "count": c_info.get("count", total_catalog if code == "TDO" else 0),
            "last_synced": c_info.get("last_sync") or last_catalog_sync or "",
            "status": "healthy" if (c_info.get("count") or (total_catalog if code == "TDO" else 0)) > 0 else "standby",
        })

    queue_summary = {"total": 0, "done": 0, "failed": 0, "pending": 0, "last_push": None}
    try:
        with get_db() as conn:
            q_rows = conn.execute(
                """
                SELECT status, COUNT(*) AS count, MAX(COALESCE(processed_at, created_at)) AS last_time
                FROM shopify_queue
                WHERE substr(COALESCE(processed_at, created_at), 1, 10) = date('now')
                GROUP BY status
                """
            ).fetchall()
            max_time = None
            for r in q_rows:
                st = str(r["status"] or "").lower()
                cnt = int(r["count"] or 0)
                queue_summary["total"] += cnt
                if st in queue_summary:
                    queue_summary[st] = cnt
                if r["last_time"]:
                    if not max_time or str(r["last_time"]) > max_time:
                        max_time = str(r["last_time"])
            queue_summary["last_push"] = max_time
    except Exception as exc:
        print(f"[Ingestion Status] queue query error: {exc}")

    return {
        "stores": stores_data,
        "catalog": {
            "total_styles": total_catalog,
            "last_inventory_check": last_catalog_sync,
        },
        "queue_today": queue_summary,
    }


def auto_sync_push_history_to_sheet_internal(target_date: Optional[str] = None) -> dict:
    target_date = (target_date or datetime.utcnow().strftime("%Y-%m-%d")).strip()
    spreadsheet_id = "1gZsdYocHDpvb8h4nICQNkH8K0alHus9HkQySBd2WRUY"

    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT style_number, admin_link, action_type, payload, status, result_message, COALESCE(processed_at, created_at) AS timestamp
            FROM shopify_queue
            WHERE (substr(COALESCE(processed_at, created_at), 1, 10) = ? OR substr(created_at, 1, 10) = ?)
            ORDER BY COALESCE(processed_at, created_at) ASC, id ASC
            """,
            (target_date, target_date),
        ).fetchall()

    if not rows:
        return {"success": True, "synced": 0, "message": f"No push history records found for {target_date}"}

    from services.google_drive_service import _load_credentials
    from googleapiclient.discovery import build

    creds = _load_credentials()
    sheets_service = build("sheets", "v4", credentials=creds)

    def format_link(link: str | None, style_number: str) -> str:
        resolved_link = str(link or "").strip()
        if not resolved_link.startswith("http"):
            resolved_link = (
                _resolve_store_admin_link(style_number, "wdo") or
                _resolve_store_admin_link(style_number, "tdo") or
                _resolve_store_admin_link(style_number, "im") or
                _resolve_store_admin_link(style_number, "kos") or ""
            )
        if resolved_link.startswith("http"):
            return f'=HYPERLINK("{resolved_link}", "Open Link")'
        return resolved_link or style_number

    def pushed_prices(row) -> tuple[str, str]:
        try:
            payload = json.loads(row["payload"] or "{}")
        except Exception:
            payload = {}

        def money(value) -> str:
            if value in (None, ""):
                return ""
            try:
                cleaned = str(value).replace("$", "").replace(",", "")
                return f"${float(cleaned):.2f}"
            except Exception:
                return ""

        store = str(payload.get("store") or "").lower()
        payload_price = money(payload.get("newPrice") or payload.get("price"))
        message = str(row["result_message"] or "")
        retail_match = re.search(r"\bTDO\s+\$([0-9,.]+(?:\.\d+)?)", message, re.I)
        wholesale_match = re.search(r"\b(?:WDO|KOS|IM)\s+\$([0-9,.]+(?:\.\d+)?)", message, re.I)
        retail = payload_price if store == "tdo" else money(retail_match.group(1) if retail_match else "")
        wholesale = payload_price if store and store not in ("tdo", "faire") else money(wholesale_match.group(1) if wholesale_match else "")
        return retail, wholesale

    values = []
    for r in rows:
        retail_price, wholesale_price = pushed_prices(r)
        try:
            payload = json.loads(r["payload"] or "{}")
        except Exception:
            payload = {}
        values.append([
            str(r["timestamp"] or ""),
            str(r["style_number"] or ""),
            format_link(r["admin_link"], r["style_number"]),
            _push_history_store_label(payload, r["result_message"], r["admin_link"]),
            str(payload.get("pushed_by") or payload.get("pushedBy") or ""),
            str(r["action_type"] or ""),
            str(r["status"] or "").upper(),
            retail_price,
            wholesale_price,
            str(r["result_message"] or ""),
        ])

    header_body = {
        "values": [["Date & Time", "Style Number", "Product Link", "Store", "Pushed By", "Action", "Status", "Pushed Retail Price", "Pushed Wholesale Price", "Message"]]
    }
    try:
        sheets_service.spreadsheets().values().clear(
            spreadsheetId=spreadsheet_id,
            range="A1:Z10000",
        ).execute()
    except Exception as _cls_err:
        print(f"[PushHistory Sheet Clear Warning] {_cls_err}")

    sheets_service.spreadsheets().values().update(
        spreadsheetId=spreadsheet_id,
        range="A1:J1",
        valueInputOption="USER_ENTERED",
        body=header_body,
    ).execute()

    body_data = {"values": values}
    sheets_service.spreadsheets().values().update(
        spreadsheetId=spreadsheet_id,
        range="A2",
        valueInputOption="USER_ENTERED",
        body=body_data,
    ).execute()

    return {
        "success": True,
        "synced": len(rows),
        "date": target_date,
        "message": f"Successfully synced {len(rows)} push history entries to Google Sheet for {target_date}",
    }


class PushHistorySyncPayload(BaseModel):
    date: Optional[str] = None


@router.post("/shopify/push-history/sync-sheet")
async def sync_push_history_to_google_sheet(
    body: PushHistorySyncPayload = Body(default_factory=PushHistorySyncPayload),
    user: dict = Depends(_require_product_push_history(need_edit=True)),
):
    try:
        return auto_sync_push_history_to_sheet_internal(body.date)
    except Exception as exc:
        print(f"[PushHistory Sheet Sync] Error: {exc}")
        traceback.print_exc()
        raise HTTPException(
            status_code=502,
            detail=f"Google Sheet sync failed: {exc}. Ensure sheet '1gZsdYocHDpvb8h4nICQNkH8K0alHus9HkQySBd2WRUY' is shared with 'pmo-drive-service@figma-504407.iam.gserviceaccount.com' as Editor."
        )


class PushHistoryLogPayload(BaseModel):
    style_number: str
    admin_link: Optional[str] = None
    action_type: str = "Price"
    status: str = "failed"
    result_message: str
    store: Optional[str] = None
    pushed_by: Optional[str] = None
    sync_fields: Optional[dict] = None
    store_results: Optional[list[dict]] = None


@router.post("/shopify/push-history/log")
async def log_push_history_entry(
    body: PushHistoryLogPayload,
    user: dict = Depends(require_dashboard_feature("products", "can_feature_products_all")),
):
    allowed_actions = _shopify_queue_actions(user, edit=True)
    if user.get("role") != "admin" and body.action_type.lower() not in allowed_actions:
        raise HTTPException(status_code=403, detail="Not authorized to log this push action.")
    admin_link = body.admin_link or f"shopify:{body.style_number}"
    payload = {
        "style_number": body.style_number,
        "store": body.store,
        "stores": [s.strip() for s in str(body.store or "").split(",") if s.strip()],
        **_push_history_actor(user),
    }
    if body.sync_fields is not None:
        payload["sync_fields"] = body.sync_fields
    if body.store_results is not None:
        payload["store_results"] = body.store_results
    _insert_shopify_queue(
        body.style_number,
        admin_link,
        body.action_type,
        payload,
        body.status,
        body.result_message,
    )

    try:
        import asyncio
        asyncio.create_task(run_in_threadpool(auto_sync_push_history_to_sheet_internal))
    except Exception as _sync_err:
        print(f"[PushHistory Auto-Sync Warning] {_sync_err}")

    return {"success": True}


def _shopify_queue_actions(user: dict, *, edit: bool = False) -> set[str]:
    """Resolve each push capability once, before filtering or processing rows."""
    action_groups = {
        "tags": {"tag_add", "tag_remove", "tags", "tag"},
        "google_label": {"custom_google_label_update", "google_label_update", "google_label", "google label"},
        "status": {"status_update", "status"},
        "price": {"price_update", "faire_price_update", "faire price", "faire im price", "price"},
        "publish_channels": {"publish_channels", "publish", "publication_update"},
        "notes": {"notes", "note"},
    }
    mode = "edit" if edit else "view"
    allowed = set()
    for capability, actions in action_groups.items():
        if capability == "price":
            from services.dashboard_features import enforce_dashboard_feature
            try:
                enforce_dashboard_feature(user, "products", "can_feature_products_edit_price" if edit else "can_feature_products_price")
            except HTTPException as exc:
                if exc.status_code != 403:
                    raise
                continue
        flag = f"need_sub_edit_push_{mode}_{capability}"
        if check_section_access(user, "products", **{flag: True}):
            allowed.update(actions)
    return allowed


@router.get("/shopify/queue")
def get_shopify_queue(status: str = "pending", user: dict = Depends(require_dashboard_feature("products", "can_feature_products_all"))):
    allowed_actions = _shopify_queue_actions(user)
    if user["role"] != "admin" and not allowed_actions:
        raise HTTPException(status_code=403, detail="Insufficient permissions to view Shopify queue.")
    action_filter = ""
    params = [status]
    if user["role"] != "admin":
        action_filter = f" AND LOWER(action_type) IN ({','.join('?' for _ in allowed_actions)})"
        params.extend(sorted(allowed_actions))
    with get_db() as conn:
        rows = conn.execute(
            f"SELECT * FROM shopify_queue WHERE status = ?{action_filter} ORDER BY created_at DESC LIMIT 50",
            params,
        ).fetchall()
    return [dict(r) for r in rows]


@router.post("/shopify/process-queue")
def process_queue(user: dict = Depends(require_dashboard_feature("products", "can_feature_products_all"))):
    """Process pending Shopify push queue items."""
    allowed_actions = _shopify_queue_actions(user, edit=True)
    if user["role"] != "admin" and not allowed_actions:
        raise HTTPException(status_code=403, detail="Insufficient permissions to process queue. Requires Products Push Sub-Edit access.")
    from services.shopify_service import update_tags, update_price, update_status

    with get_db() as conn:
        items = conn.execute(
            "SELECT * FROM shopify_queue WHERE status = 'pending' ORDER BY created_at"
        ).fetchall()

    processed = 0
    skipped = 0
    for item in items:
        item = dict(item)
        if user["role"] != "admin" and str(item.get("action_type", "")).lower() not in allowed_actions:
            skipped += 1
            continue
        pid = extract_product_id(item["admin_link"])
        payload = json.loads(item.get("payload", "{}") or "{}")
        if not pid:
            err_str = "No product ID"
            if item.get("action_type") == "price_update":
                attempted_price = payload.get("newPrice") or payload.get("price") or ""
                compare_at = payload.get("compareAtPrice")
                price_details = f"Target Price: ${attempted_price}"
                if compare_at:
                    price_details += f" (Compare At: ${compare_at})"
                err_str = f"{price_details} | {err_str}"
            with get_db(write=True) as conn:
                conn.execute(
                    "UPDATE shopify_queue SET status='failed', result_message=?, processed_at=datetime('now') WHERE id=?",
                    (err_str, item["id"]),
                )
            continue

        store = payload.get("store", "tdo")  # Get store from payload
        try:
            if item["action_type"] in ("tag_add", "tag_remove"):
                msg = update_tags(store, pid, item["action_type"], payload["tag"])
            elif item["action_type"] == "price_update":
                msg = update_price(store, pid, payload["newPrice"], payload.get("compareAtPrice"))
            elif item["action_type"] == "status_update":
                msg = update_status(store, pid, payload["status"])
            else:
                msg = f"Unknown action: {item['action_type']}"

            with get_db(write=True) as conn:
                conn.execute(
                    "UPDATE shopify_queue SET status='done', result_message=?, processed_at=datetime('now') WHERE id=?",
                    (msg, item["id"]),
                )
            processed += 1
        except Exception as e:
            err_str = str(e)
            if item.get("action_type") == "price_update":
                attempted_price = payload.get("newPrice") or payload.get("price") or ""
                compare_at = payload.get("compareAtPrice")
                price_details = f"Target Price: ${attempted_price}"
                if compare_at:
                    price_details += f" (Compare At: ${compare_at})"
                err_str = f"{price_details} | Error: {e}"
            with get_db(write=True) as conn:
                conn.execute(
                    "UPDATE shopify_queue SET status='failed', result_message=?, processed_at=datetime('now') WHERE id=?",
                    (err_str, item["id"]),
                )

    return {"processed": processed, "total": len(items), "skipped": skipped}


# ── Shopify product webhooks (create / update / inventory only) ───────────
