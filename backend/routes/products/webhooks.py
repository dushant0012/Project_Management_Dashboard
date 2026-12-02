# Part of routes.products. Loaded in order by routes/products/__init__.py.
# Earlier feature files already defined the names this file uses.
if __name__ != "routes.products":
    raise RuntimeError("Import routes.products. This file is not a standalone module.")

def _shopify_webhook_secret() -> str:
    """Shared fallback HMAC secret from SHOPIFY_WEBHOOK_SECRET env."""
    return (settings.SHOPIFY_WEBHOOK_SECRET or os.getenv("SHOPIFY_WEBHOOK_SECRET") or "").strip()


def _per_store_webhook_secrets() -> dict[str, str]:
    """Store name → HMAC secret from TDO_SHOPIFY_WEBHOOK_SECRET and the others."""
    raw = getattr(settings, "SHOPIFY_WEBHOOK_SECRETS", None) or {}
    return {
        str(store).upper(): str(secret).strip()
        for store, secret in raw.items()
        if str(secret or "").strip()
    }


def _store_app_webhook_secrets() -> dict[str, str]:
    """Store name → Shopify app client secret. App webhooks are signed with this."""
    from services.shopify_service import get_store_creds

    secrets = {}
    for store in ("TDO", "WDO", "KOS", "IM"):
        try:
            creds = get_store_creds(store)
        except Exception:
            continue
        secret = str((creds or {}).get("client_secret") or "").strip()
        if secret:
            secrets[store] = secret
    return secrets


def _webhook_log(message: str) -> None:
    print(f"[ProductWebhook] {message}", flush=True)


def _webhook_response_log(
    webhook_id: str,
    status_code: int,
    status: str,
    **details,
) -> None:
    """Log the HTTP outcome without echoing payloads or authentication values."""
    suffix = " ".join(
        f"{key}={value!r}" for key, value in details.items() if value not in (None, "")
    )
    _webhook_log(
        f"response webhook_id={webhook_id or '-'} http={status_code} "
        f"status={status!r}" + (f" {suffix}" if suffix else "")
    )


def _secret_label(secret: str) -> str:
    """Length only. Do not print the secret itself."""
    return f"len={len(secret or '')}"


def _hmac_matches(body: bytes, shopify_hmac: str, secret: str) -> bool:
    if not secret:
        return False
    digest = hmac.new(secret.encode("utf-8"), body, hashlib.sha256).digest()
    calc_hmac_b64 = base64.b64encode(digest).decode("utf-8")
    return hmac.compare_digest(shopify_hmac, calc_hmac_b64)


def _verify_shopify_webhook_hmac(
    body: bytes,
    shopify_hmac: str | None,
    store_name: str | None,
) -> str | None:
    """Verify HMAC against env secrets and each store's app client secret.

    All stores post to the same endpoint. A matching per-store secret identifies
    that store even when the shop-domain header does not. Returns the store name.
    """
    if not shopify_hmac:
        _webhook_log("HMAC header missing (X-Shopify-Hmac-Sha256)")
        raise HTTPException(status_code=401, detail="Missing HMAC header")

    per_store = _per_store_webhook_secrets()
    app_secrets = _store_app_webhook_secrets()
    shared = _shopify_webhook_secret()
    resolved = (store_name or "").strip().upper() or None
    _webhook_log(
        "secrets loaded: "
        + (
            ", ".join(f"{name}_SHOPIFY_WEBHOOK_SECRET {_secret_label(secret)}" for name, secret in per_store.items())
            or "no per-store env secrets"
        )
        + "; "
        + (
            ", ".join(f"{name} app client secret {_secret_label(secret)}" for name, secret in app_secrets.items())
            or "no app client secrets"
        )
        + f"; SHOPIFY_WEBHOOK_SECRET={'set ' + _secret_label(shared) if shared else 'not set'}"
        f"; hmac_header_len={len(shopify_hmac)}"
    )

    candidates: list[tuple[str | None, str, str]] = []
    if resolved and resolved in per_store:
        candidates.append((resolved, f"{resolved}_SHOPIFY_WEBHOOK_SECRET", per_store[resolved]))
    if resolved and resolved in app_secrets:
        candidates.append((resolved, f"{resolved} app client secret", app_secrets[resolved]))
    if shared:
        candidates.append((resolved, "SHOPIFY_WEBHOOK_SECRET", shared))
    for store, secret in per_store.items():
        if store != resolved:
            candidates.append((store, f"{store}_SHOPIFY_WEBHOOK_SECRET", secret))
    for store, secret in app_secrets.items():
        if store != resolved:
            candidates.append((store, f"{store} app client secret", secret))

    if not candidates:
        raise HTTPException(
            status_code=500,
            detail="No Shopify webhook secret is configured",
        )

    seen: set[str] = set()
    for return_store, label, secret in candidates:
        if secret in seen:
            continue
        seen.add(secret)
        matched = _hmac_matches(body, shopify_hmac, secret)
        _webhook_log(f"check {label} {_secret_label(secret)} match={matched}")
        if not matched:
            continue
        if resolved and return_store and resolved != return_store:
            _webhook_log(
                f"HMAC matched {label} but shop domain resolved to {resolved}; using {return_store}"
            )
        else:
            _webhook_log(f"HMAC matched {label}")
        return return_store

    _webhook_log(
        f"HMAC failed for store={resolved!r}; tried {[label for _, label, _ in candidates]}"
    )
    raise HTTPException(status_code=401, detail="HMAC verification failed")


def _webhook_product_body(payload: dict) -> dict:
    if isinstance(payload.get("product"), dict):
        return payload["product"]
    return payload if isinstance(payload, dict) else {}


# Shopify storefront vendor for house/catalogue products. On Master Product these
# must land as "Master Products" — the browse list suppresses the raw names so
# styles are not double-counted when they also exist under a real brand vendor.
MASTER_PRODUCTS_VENDOR = "Master Products"
_AGGREGATE_SHOPIFY_VENDORS = frozenset({"the dress outlet", "kos couture"})


def _normalize_webhook_dashboard_vendor(vendor: str | None) -> str:
    """Map Shopify aggregate vendors onto the Master Products catalogue vendor."""
    value = str(vendor or "").strip()
    if value.lower() in _AGGREGATE_SHOPIFY_VENDORS:
        return MASTER_PRODUCTS_VENDOR
    return value


def _style_from_webhook_product(product: dict) -> str:
    """Resolve a dashboard style key from SKU, then handle, then product id."""
    for variant in product.get("variants") or []:
        sku = str((variant or {}).get("sku") or "").strip()
        if not sku:
            continue
        parts = sku.rsplit("-", 2)
        style = parts[0].strip() if len(parts) >= 2 else sku
        if style:
            return style

    handle = str(product.get("handle") or "").strip()
    if handle:
        return handle

    product_id = str(product.get("id") or "").strip()
    return product_id


def _float_or_none(value) -> float | None:
    try:
        if value is None or value == "":
            return None
        return float(value)
    except (TypeError, ValueError):
        return None


def _tags_to_csv(tags) -> str:
    if isinstance(tags, list):
        return ", ".join(str(t).strip() for t in tags if str(t).strip())
    return str(tags or "").strip()


def _webhook_total_inventory(product: dict) -> int:
    total = 0
    tracked = 0
    for variant in product.get("variants") or []:
        qty = _variant_inventory_quantity(variant or {})
        if qty is None:
            continue
        total += qty
        tracked += 1
    return total if tracked else int(product.get("total_inventory") or 0) or 0


def _variant_inventory_log_bits(variants) -> list[dict]:
    """Compact per-variant inventory fields for webhook logs (no secrets)."""
    bits = []
    for variant in variants or []:
        if not isinstance(variant, dict):
            continue
        bits.append({
            "variant_id": variant.get("id"),
            "inventory_item_id": variant.get("inventory_item_id"),
            "inventory_management": variant.get("inventory_management"),
            "inventory_management_key": "inventory_management" in variant,
            "inventory_quantity": variant.get("inventory_quantity"),
            "tracked": _variant_is_tracked(variant),
            "saved_qty": _variant_inventory_quantity(variant),
        })
        if len(bits) >= 8:
            break
    return bits


def _shop_admin_and_store_links(shop_domain: str, product_id: str, handle: str) -> tuple[str, str]:
    domain = (shop_domain or "").strip().lower()
    if domain and "." not in domain:
        domain = f"{domain}.myshopify.com"
    shop_slug = domain.removesuffix(".myshopify.com") if domain else ""
    admin_link = (
        f"https://admin.shopify.com/store/{shop_slug}/products/{product_id}"
        if shop_slug and product_id
        else (f"https://admin.shopify.com/products/{product_id}" if product_id else "")
    )
    store_link = (
        f"https://{domain}/products/{handle}"
        if domain and handle
        else ""
    )
    return admin_link, store_link


def _log_webhook_received(
    topic: str,
    store_name: str | None,
    shop_domain: str,
    payload: dict,
) -> None:
    """Log a compact summary of the inbound Shopify webhook payload."""
    if topic in ("products/create", "products/update"):
        product = _webhook_product_body(payload)
        variants = product.get("variants") or []
        images = product.get("images") or []
        skus = [str(v.get("sku") or "").strip() for v in variants if isinstance(v, dict)]
        skus = [s for s in skus if s][:8]
        print(
            "[ProductWebhook] received "
            f"topic={topic} store={store_name or '-'} shop={shop_domain or '-'} "
            f"product_id={product.get('id')} title={product.get('title')!r} "
            f"handle={product.get('handle')!r} vendor={product.get('vendor')!r} "
            f"status={product.get('status')!r} style={_style_from_webhook_product(product)!r} "
            f"variants={len(variants)} images={len(images)} "
            f"tags={_tags_to_csv(product.get('tags'))[:120]!r} "
            f"skus={skus} total_inventory={_webhook_total_inventory(product)} "
            f"variant_inventory={_variant_inventory_log_bits(variants)}",
            flush=True,
        )
        return

    if topic == "inventory_levels/update":
        print(
            "[ProductWebhook] received "
            f"topic={topic} store={store_name or '-'} shop={shop_domain or '-'} "
            f"inventory_item_id={payload.get('inventory_item_id')} "
            f"location_id={payload.get('location_id')} available={payload.get('available')} "
            f"updated_at={payload.get('updated_at')!r}",
            flush=True,
        )
        return

    keys = sorted(payload.keys()) if isinstance(payload, dict) else []
    print(
        "[ProductWebhook] received "
        f"topic={topic} store={store_name or '-'} shop={shop_domain or '-'} keys={keys}"
    )


def _upsert_data_db_products_row(store_name: str, product: dict, shop_domain: str = "") -> dict:
    """Upsert Shopify product webhook body into data.db `products`."""
    product_id = str(product.get("id") or "").strip()
    if not product_id:
        return {"ok": False, "error": "missing product id"}

    variants = [v for v in (product.get("variants") or []) if isinstance(v, dict)]
    first = variants[0] if variants else {}
    images = [i for i in (product.get("images") or []) if isinstance(i, dict)]
    image_url = ""
    if images:
        image_url = str(images[0].get("src") or "").strip()
    if not image_url:
        image_url = str((product.get("image") or {}).get("src") or "").strip()

    tags = _tags_to_csv(product.get("tags"))
    status = str(product.get("status") or "").strip().lower()
    now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    row = {
        "product_id": int(product_id) if product_id.isdigit() else product_id,
        "store_name": store_name.upper(),
        "sku": str(first.get("sku") or "").strip(),
        "handle": str(product.get("handle") or "").strip(),
        "title": str(product.get("title") or "").strip(),
        "vendor": str(product.get("vendor") or "").strip(),
        "product_type": str(product.get("product_type") or product.get("productType") or "").strip(),
        "tags": tags,
        "price": _float_or_none(first.get("price")),
        "compare_at_price": _float_or_none(first.get("compare_at_price")),
        "status": status,
        "total_inventory": _webhook_total_inventory(product),
        "image_url": image_url,
        "shopify_created_at": str(product.get("created_at") or "").strip(),
        "shopify_published_at": str(product.get("published_at") or "").strip(),
        "shopify_updated_at": str(product.get("updated_at") or "").strip(),
        "now": now,
    }

    conn = _get_data_db_writable()
    try:
        existing = conn.execute(
            "SELECT 1 FROM products WHERE product_id = ? AND store_name = ?",
            (row["product_id"], row["store_name"]),
        ).fetchone()
        conn.execute(
            """
            INSERT INTO products (
                product_id, store_name, sku, handle, title, vendor,
                product_type, tags, price, compare_at_price, status,
                total_inventory, image_url, shopify_created_at,
                shopify_published_at, shopify_updated_at,
                created_at, updated_at
            ) VALUES (
                :product_id, :store_name, :sku, :handle, :title, :vendor,
                :product_type, :tags, :price, :compare_at_price, :status,
                :total_inventory, :image_url, :shopify_created_at,
                :shopify_published_at, :shopify_updated_at,
                :now, :now
            )
            ON CONFLICT(product_id, store_name) DO UPDATE SET
                sku              = CASE WHEN excluded.sku != '' THEN excluded.sku ELSE products.sku END,
                handle           = CASE WHEN excluded.handle != '' THEN excluded.handle ELSE products.handle END,
                title            = CASE WHEN excluded.title != '' THEN excluded.title ELSE products.title END,
                vendor           = CASE WHEN excluded.vendor != '' THEN excluded.vendor ELSE products.vendor END,
                product_type     = CASE WHEN excluded.product_type != '' THEN excluded.product_type ELSE products.product_type END,
                tags             = excluded.tags,
                price            = COALESCE(excluded.price, products.price),
                compare_at_price = COALESCE(excluded.compare_at_price, products.compare_at_price),
                status           = CASE WHEN excluded.status != '' THEN excluded.status ELSE products.status END,
                total_inventory  = excluded.total_inventory,
                image_url        = CASE WHEN excluded.image_url != '' THEN excluded.image_url ELSE products.image_url END,
                shopify_created_at = CASE WHEN excluded.shopify_created_at != '' THEN excluded.shopify_created_at ELSE products.shopify_created_at END,
                shopify_published_at = excluded.shopify_published_at,
                shopify_updated_at = CASE WHEN excluded.shopify_updated_at != '' THEN excluded.shopify_updated_at ELSE products.shopify_updated_at END,
                updated_at       = excluded.updated_at
            WHERE excluded.shopify_updated_at = ''
               OR products.shopify_updated_at IS NULL
               OR excluded.shopify_updated_at >= products.shopify_updated_at
            """,
            row,
        )
        conn.commit()
        action = "updated" if existing else "inserted"
        return {
            "ok": True,
            "action": action,
            "product_id": str(product_id),
            "store": row["store_name"],
            "sku": row["sku"],
            "title": row["title"],
            "shop_domain": shop_domain,
        }
    finally:
        conn.close()


def _find_dashboard_row_for_webhook(
    conn: sqlite3.Connection,
    store_key: str,
    product_id: str,
    style: str,
) -> sqlite3.Row | None:
    """Locate an existing dashboard row for a webhook product.

    Prefer the store-specific product id, then any store's product id, then style.
    Webhooks must only refresh rows already in the app — never invent new styles.
    """
    pid_col = f"{store_key}_product_id"
    if product_id:
        row = conn.execute(
            f"SELECT id, style, tags FROM dashboard WHERE CAST({pid_col} AS TEXT) = ? LIMIT 1",
            (product_id,),
        ).fetchone()
        if row:
            return row
        row = conn.execute(
            """
            SELECT id, style, tags FROM dashboard
             WHERE CAST(tdo_product_id AS TEXT) = ?
                OR CAST(wdo_product_id AS TEXT) = ?
                OR CAST(kos_product_id AS TEXT) = ?
                OR CAST(im_product_id AS TEXT) = ?
             LIMIT 1
            """,
            (product_id, product_id, product_id, product_id),
        ).fetchone()
        if row:
            return row
    if style:
        return conn.execute(
            "SELECT id, style, tags FROM dashboard WHERE style = ? LIMIT 1",
            (style,),
        ).fetchone()
    return None


def _sync_product_cache_tags(style: str, tags: str) -> None:
    """Keep app.db product_cache tags aligned with dashboard (All Tags UI source)."""
    style = str(style or "").strip()
    if not style:
        return
    try:
        with get_db() as conn:
            exists = conn.execute(
                "SELECT 1 FROM product_cache WHERE style_number = ? LIMIT 1",
                (style,),
            ).fetchone()
            if not exists:
                return
            conn.execute(
                """
                UPDATE product_cache
                   SET current_target_tags = ?, cached_at = datetime('now')
                 WHERE style_number = ?
                """,
                (tags or "", style),
            )
    except Exception as exc:
        _webhook_log(f"product_cache tag sync failed for style={style!r}: {exc}")


def _upsert_data_db_dashboard_row(store_name: str, product: dict, shop_domain: str = "") -> dict:
    """Update store fields on data.db `dashboard` from a product webhook body.

    Only updates products that already exist in the application. Shopify product
    deletes are ignored elsewhere; creates for unknown styles are also skipped
    so the dashboard stays the source of which styles we manage.
    """
    store = store_name.upper()
    store_key = store.lower()
    if store_key not in STORE_NAMES:
        return {"ok": False, "error": f"unsupported store {store}"}

    product_id = str(product.get("id") or "").strip()
    if not product_id:
        return {"ok": False, "error": "missing product id"}

    style = _style_from_webhook_product(product)
    variants = [v for v in (product.get("variants") or []) if isinstance(v, dict)]
    first = variants[0] if variants else {}
    price = _float_or_none(first.get("price"))
    compare_at = _float_or_none(first.get("compare_at_price"))
    status = str(product.get("status") or "").strip().lower() or "none"
    # House vendors from Shopify must become Master Products on the dashboard,
    # otherwise browse/search hides them under the aggregate-vendor rule.
    vendor = _normalize_webhook_dashboard_vendor(product.get("vendor"))
    # Shopify is source of truth for storefront tags on update — write even when
    # empty so removals in Admin show up as unchecked on the All Tags page.
    tags = _tags_to_csv(product.get("tags"))
    handle = str(product.get("handle") or "").strip()
    total_inventory = _webhook_total_inventory(product)
    images = [i for i in (product.get("images") or []) if isinstance(i, dict)]
    image_url = str(images[0].get("src") or "").strip() if images else ""
    if not image_url:
        image_url = str((product.get("image") or {}).get("src") or "").strip()
    admin_link, store_link = _shop_admin_and_store_links(shop_domain, product_id, handle)

    pid_col = f"{store_key}_product_id"
    admin_col = f"{store_key}_admin_link"
    store_col = f"{store_key}_store_link"
    status_col = f"{store_key}_status"
    price_col = f"{store_key}_price"
    compare_col = f"{store_key}_compare_at"

    conn = _get_data_db_writable()
    try:
        row = _find_dashboard_row_for_webhook(conn, store_key, product_id, style)
        if not row:
            return {
                "ok": False,
                "action": "skipped",
                "error": "product not in application",
                "product_id": product_id,
                "style": style,
                "store": store,
            }

        conn.execute(
            f"""
            UPDATE dashboard SET
                {pid_col} = ?,
                {admin_col} = CASE WHEN ? != '' THEN ? ELSE {admin_col} END,
                {store_col} = CASE WHEN ? != '' THEN ? ELSE {store_col} END,
                {status_col} = CASE WHEN ? != '' THEN ? ELSE {status_col} END,
                {price_col} = COALESCE(?, {price_col}),
                {compare_col} = COALESCE(?, {compare_col}),
                vendor = CASE
                    WHEN ? != '' AND (
                        COALESCE(TRIM(vendor), '') = ''
                        OR UPPER(TRIM(COALESCE(vendor, ''))) IN ('THE DRESS OUTLET', 'KOS COUTURE')
                    ) THEN ?
                    ELSE vendor
                END,
                tags = ?,
                image_url = CASE WHEN ? != '' THEN ? ELSE image_url END,
                total_inventory = ?
            WHERE id = ?
            """,
            (
                product_id,
                admin_link, admin_link,
                store_link, store_link,
                status, status,
                price,
                compare_at,
                vendor, vendor,
                tags,
                image_url, image_url,
                total_inventory,
                row["id"],
            ),
        )
        conn.commit()
        resolved_style = str(row["style"] or style or "").strip()
        _sync_product_cache_tags(resolved_style, tags)
        return {
            "ok": True,
            "action": "updated",
            "dashboard_id": row["id"],
            "style": resolved_style,
            "product_id": product_id,
            "store": store,
            "vendor": vendor,
            "tags": tags,
        }
    finally:
        conn.close()


def _sync_webhook_product_to_data_db(store_name: str, product: dict, shop_domain: str = "") -> dict:
    """Write webhook product into data.db products + dashboard tables."""
    products_result = _upsert_data_db_products_row(store_name, product, shop_domain)
    dashboard_result = _upsert_data_db_dashboard_row(store_name, product, shop_domain)
    return {"products": products_result, "dashboard": dashboard_result}


def _save_webhook_product_images(
    conn: sqlite3.Connection,
    store_name: str,
    product_id: str,
    product: dict,
) -> int:
    """Upsert product images from a products/create|update webhook body."""
    images = [i for i in (product.get("images") or []) if isinstance(i, dict) and i.get("id")]
    if not images:
        image = product.get("image") if isinstance(product.get("image"), dict) else None
        if image and image.get("id"):
            images = [image]
    if not images:
        return 0

    now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    saved = 0
    for img in images:
        image_id = str(img.get("id") or "").strip()
        if not image_id:
            continue
        conn.execute(
            """
            INSERT INTO product_images
                (store_name, product_id, image_id, src, alt, position, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(image_id) DO UPDATE SET
                store_name=excluded.store_name,
                product_id=excluded.product_id,
                src=CASE WHEN excluded.src != '' THEN excluded.src ELSE product_images.src END,
                alt=excluded.alt,
                position=excluded.position,
                updated_at=excluded.updated_at
            """,
            (
                store_name.upper(),
                str(product_id),
                image_id,
                str(img.get("src") or ""),
                str(img.get("alt") or ""),
                int(img.get("position") or 1),
                now,
            ),
        )
        saved += 1
    return saved


def _save_product_webhook_payload(store_name: str, payload: dict) -> dict:
    """Persist products/create|update body into variants + images (no Admin API).

    Shopify is authoritative for vendor metrics, so new products are retained
    even before a dashboard style row exists.
    """
    product = _webhook_product_body(payload)
    product_id = str((product or {}).get("id") or "").strip()
    variants = list((product or {}).get("variants") or [])
    style = _style_from_webhook_product(product or {})
    if not product_id:
        return {"saved_variants": 0, "saved_images": 0, "error": "missing product id", "product_id": ""}
    if not variants:
        return {
            "saved_variants": 0,
            "saved_images": 0,
            "error": "missing variants in webhook payload",
            "product_id": product_id,
        }

    checked_at = datetime.utcnow().isoformat() + "Z"
    with get_db() as conn:
        saved = _save_live_store_inventory(conn, store_name, product_id, variants, checked_at)
        saved_images = _save_webhook_product_images(conn, store_name, product_id, product or {})
        conn.commit()
    return {
        "saved_variants": saved,
        "saved_images": saved_images,
        "error": None,
        "product_id": product_id,
        "style": style,
    }


def _handle_product_create_or_update(
    store_name: str,
    payload: dict,
    shop_domain: str = "",
) -> None:
    """products/create|update → app.db variants/images + data.db products/dashboard."""
    product = _webhook_product_body(payload)
    try:
        saved = _save_product_webhook_payload(store_name, payload)
        product_id = saved.get("product_id") or str(product.get("id") or "")
        if saved.get("error"):
            print(
                f"[ProductWebhook] {store_name}: payload upsert failed for "
                f"product {product_id or '?'}: {saved['error']}"
            )
        else:
            print(
                f"[ProductWebhook] {store_name}: app.db upserted "
                f"product {product_id} variants={saved.get('saved_variants', 0)} "
                f"images={saved.get('saved_images', 0)} "
                f"variant_inventory={_variant_inventory_log_bits(product.get('variants') or [])}",
                flush=True,
            )

        try:
            data_sync = _sync_webhook_product_to_data_db(store_name, product, shop_domain)
            dash = data_sync.get("dashboard") or {}
            print(
                f"[ProductWebhook] {store_name}: data.db sync "
                f"products={data_sync.get('products')} dashboard={dash} "
                f"tags={dash.get('tags')!r}",
                flush=True,
            )
        except Exception as e:
            print(f"[ProductWebhook] {store_name}: data.db sync failed for product {product_id}: {e}")

        # Invalidate after all writers finish so the All Tags page cannot
        # re-read a stale products:* entry that still has the old tag set.
        cache_delete_pattern("products:*")
        cache_delete("product_tags")
        # No Admin API refresh here. products/create|update already includes
        # variants; re-fetching variants.json on every webhook causes 429 storms
        # when Shopify sends bursts (and stacks with the 6h live-inventory cron).
    except Exception as e:
        print(f"[ProductWebhook] {store_name}: sync failed: {e}")


def _numeric_gid(value: str) -> str:
    match = re.search(r"/(\d+)$", str(value or ""))
    return match.group(1) if match else str(value or "").strip()


def _shopify_inventory_item_snapshot(store_name: str, inventory_item_id: str) -> dict | None:
    """Resolve an inventory item and its current product total from Shopify."""
    creds = get_creds_with_valid_token(store_name)
    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    url = f"https://{creds['shop_domain']}/admin/api/{api_version}/graphql.json"
    response = _post_graphql_with_retry(
        url,
        {"X-Shopify-Access-Token": creds["access_token"], "Content-Type": "application/json"},
        {
            "query": """
                query InventoryItemSnapshot($id: ID!) {
                  inventoryItem(id: $id) {
                    variant {
                      id sku price compareAtPrice inventoryQuantity
                      product {
                        id handle title vendor productType tags status totalInventory
                        createdAt publishedAt updatedAt featuredImage { url }
                      }
                    }
                  }
                }
            """,
            "variables": {"id": f"gid://shopify/InventoryItem/{inventory_item_id}"},
        },
        timeout=30,
        context=f"{store_name} inventory item {inventory_item_id}",
    )
    if response is None:
        return None
    body = response.json()
    if body.get("errors"):
        raise RuntimeError(body["errors"])
    variant = (((body.get("data") or {}).get("inventoryItem") or {}).get("variant") or {})
    product = variant.get("product") or {}
    product_id = _numeric_gid(product.get("id"))
    if not product_id:
        return None
    featured = product.get("featuredImage") or {}
    return {
        "product_id": product_id,
        "variant_id": _numeric_gid(variant.get("id")),
        "variant_inventory": variant.get("inventoryQuantity"),
        "sku": str(variant.get("sku") or "").strip(),
        "price": variant.get("price"),
        "compare_at_price": variant.get("compareAtPrice"),
        "vendor": str(product.get("vendor") or "").strip(),
        "total_inventory": int(product.get("totalInventory") or 0),
        "product": {
            "id": product_id,
            "handle": product.get("handle"),
            "title": product.get("title"),
            "vendor": product.get("vendor"),
            "product_type": product.get("productType"),
            "tags": product.get("tags") or [],
            "status": str(product.get("status") or "").lower(),
            "total_inventory": product.get("totalInventory") or 0,
            "created_at": product.get("createdAt"),
            "published_at": product.get("publishedAt"),
            "updated_at": product.get("updatedAt"),
            "image": {"src": featured.get("url") or ""},
            "variants": [],
        },
    }


def _record_meaningful_inventory_change(
    conn: sqlite3.Connection,
    store_name: str,
    vendor: str,
    inventory_item_id: str,
    location_id: str,
    delta: int,
    occurred_at: str,
) -> bool:
    """Mark a vendor after >=10 net units or >=3 changed SKUs within 15 minutes."""
    if not vendor or not delta:
        return False
    conn.execute(
        """
        INSERT INTO shopify_inventory_activity
            (store_name, vendor, inventory_item_id, location_id, quantity_delta, occurred_at)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        (store_name, vendor, inventory_item_id, location_id, delta, occurred_at),
    )
    net_units, changed_items = conn.execute(
        """
        SELECT COALESCE(SUM(quantity_delta), 0), COUNT(DISTINCT inventory_item_id)
          FROM shopify_inventory_activity
         WHERE store_name = ? AND LOWER(TRIM(vendor)) = LOWER(TRIM(?))
           AND created_at >= datetime('now', '-15 minutes')
        """,
        (store_name, vendor),
    ).fetchone()
    meaningful = (
        abs(int(net_units or 0)) >= MEANINGFUL_INVENTORY_UNITS
        or int(changed_items or 0) >= MEANINGFUL_INVENTORY_SKUS
    )
    if meaningful:
        conn.execute(
            """
            INSERT INTO shopify_vendor_inventory_metrics
                (store_name, vendor, last_meaningful_update_at, updated_at)
            VALUES (?, ?, ?, datetime('now'))
            ON CONFLICT(store_name, vendor) DO UPDATE SET
                last_meaningful_update_at=excluded.last_meaningful_update_at,
                updated_at=excluded.updated_at
            """,
            (store_name, vendor, occurred_at),
        )
    conn.execute(
        "DELETE FROM shopify_inventory_activity WHERE created_at < datetime('now', '-1 day')"
    )
    return meaningful


def _set_data_db_product_inventory(
    store_name: str,
    product_id: str,
    *,
    exact_total: int | None = None,
    delta: int | None = None,
) -> dict:
    """Apply an exact Shopify total, or a known location delta, to data.db."""
    store = store_name.upper()
    store_key = store.lower()
    conn = _get_data_db_writable()
    try:
        row = conn.execute(
            "SELECT vendor, total_inventory FROM products WHERE CAST(product_id AS TEXT)=? AND store_name=?",
            (str(product_id), store),
        ).fetchone()
        if not row:
            return {"ok": False, "error": "product not found", "product_id": product_id}
        total = exact_total if exact_total is not None else int(row["total_inventory"] or 0) + int(delta or 0)
        now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
        conn.execute(
            "UPDATE products SET total_inventory=?, updated_at=? WHERE CAST(product_id AS TEXT)=? AND store_name=?",
            (total, now, str(product_id), store),
        )
        pid_col = f"{store_key}_product_id"
        style_row = conn.execute(
            f"SELECT style FROM dashboard WHERE CAST({pid_col} AS TEXT)=? LIMIT 1",
            (str(product_id),),
        ).fetchone()
        if style_row:
            conn.execute(
                f"UPDATE dashboard SET total_inventory=? WHERE CAST({pid_col} AS TEXT)=?",
                (total, str(product_id)),
            )
        conn.commit()
        return {
            "ok": True,
            "product_id": str(product_id),
            "total_inventory": total,
            "vendor": str(row["vendor"] or "").strip(),
            "style": str(style_row[0] or "").strip() if style_row else "",
        }
    finally:
        conn.close()


def _handle_inventory_level_update(
    store_name: str,
    payload: dict,
    shop_domain: str = "",
) -> None:
    """Apply a location-level Shopify inventory webhook without double counting."""
    inventory_item_id = str(payload.get("inventory_item_id") or "").strip()
    location_id = str(payload.get("location_id") or "unknown").strip()
    event_at = str(payload.get("updated_at") or datetime.now(timezone.utc).isoformat()).strip()
    store = store_name.upper()
    try:
        available = int(payload.get("available"))
    except (TypeError, ValueError):
        _webhook_log(f"{store}: inventory item {inventory_item_id or '-'} has invalid available quantity")
        return
    if not inventory_item_id:
        _webhook_log(f"{store}: inventory update missing inventory_item_id")
        return

    with get_db() as conn:
        variant = conn.execute(
            "SELECT product_id, variant_id FROM product_variants WHERE store_name=? AND CAST(inventory_item_id AS TEXT)=? LIMIT 1",
            (store, inventory_item_id),
        ).fetchone()
        prior = conn.execute(
            "SELECT available FROM shopify_inventory_levels WHERE store_name=? AND inventory_item_id=? AND location_id=?",
            (store, inventory_item_id, location_id),
        ).fetchone()

    snapshot = None
    if not variant or not prior:
        try:
            snapshot = _shopify_inventory_item_snapshot(store, inventory_item_id)
            if snapshot:
                _upsert_data_db_products_row(store, snapshot["product"], shop_domain)
        except Exception as exc:
            _webhook_log(f"{store}: Shopify inventory lookup failed for {inventory_item_id}: {exc}")

    product_id = str((snapshot or {}).get("product_id") or (variant["product_id"] if variant else "")).strip()
    variant_id = str((snapshot or {}).get("variant_id") or (variant["variant_id"] if variant else "")).strip()
    if not product_id:
        _webhook_log(f"{store}: inventory item {inventory_item_id} could not be mapped to a product")
        return

    data_row = _set_data_db_product_inventory(
        store, product_id, exact_total=(snapshot or {}).get("total_inventory"),
    )
    vendor = str((snapshot or {}).get("vendor") or data_row.get("vendor") or "").strip()
    checked_at = datetime.now(timezone.utc).isoformat()
    delta = None
    meaningful = False
    with get_db() as conn:
        prior = conn.execute(
            "SELECT available, shopify_updated_at FROM shopify_inventory_levels WHERE store_name=? AND inventory_item_id=? AND location_id=?",
            (store, inventory_item_id, location_id),
        ).fetchone()
        if prior and prior["shopify_updated_at"] and event_at <= str(prior["shopify_updated_at"]):
            _webhook_log(f"{store}: ignored stale inventory event for item={inventory_item_id} location={location_id}")
            return
        if prior:
            delta = available - int(prior["available"] or 0)
        conn.execute(
            """
            INSERT INTO shopify_inventory_levels
                (store_name, inventory_item_id, location_id, product_id, variant_id, vendor, available, shopify_updated_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(store_name, inventory_item_id, location_id) DO UPDATE SET
                product_id=excluded.product_id, variant_id=excluded.variant_id,
                vendor=excluded.vendor, available=excluded.available,
                shopify_updated_at=excluded.shopify_updated_at, updated_at=excluded.updated_at
            """,
            (store, inventory_item_id, location_id, product_id, variant_id, vendor, available, event_at, checked_at),
        )
        if variant_id:
            conn.execute(
                """
                INSERT INTO product_variants
                    (store_name, product_id, variant_id, inventory_item_id, sku, price, compare_at_price, inventory_quantity, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(variant_id) DO UPDATE SET
                    store_name=excluded.store_name, product_id=excluded.product_id,
                    inventory_item_id=excluded.inventory_item_id,
                    sku=CASE WHEN excluded.sku!='' THEN excluded.sku ELSE product_variants.sku END,
                    price=COALESCE(excluded.price, product_variants.price),
                    compare_at_price=COALESCE(excluded.compare_at_price, product_variants.compare_at_price),
                    inventory_quantity=CASE
                        WHEN excluded.inventory_quantity IS NOT NULL THEN excluded.inventory_quantity
                        WHEN ? IS NOT NULL THEN COALESCE(product_variants.inventory_quantity, 0) + ?
                        ELSE product_variants.inventory_quantity END,
                    updated_at=excluded.updated_at
                """,
                (
                    store, product_id, variant_id, inventory_item_id,
                    (snapshot or {}).get("sku", ""), (snapshot or {}).get("price"),
                    (snapshot or {}).get("compare_at_price"), (snapshot or {}).get("variant_inventory"), checked_at,
                    delta, delta,
                ),
            )
        if delta:
            meaningful = _record_meaningful_inventory_change(
                conn, store, vendor, inventory_item_id, location_id, delta, event_at,
            )
        conn.commit()

    if snapshot is None and delta is not None:
        data_row = _set_data_db_product_inventory(store, product_id, delta=delta)
    cache_delete_pattern("products:*")
    _webhook_log(
        f"{store}: inventory item={inventory_item_id} product={product_id} "
        f"available={available} delta={delta!r} total={data_row.get('total_inventory')} meaningful={meaningful}"
    )


def _reverify_vendor_coverage(store_name: str, topic: str, payload: dict) -> None:
    try:
        from services.viktor.vendor_coverage import reverify_from_shopify_webhook
        reverify_from_shopify_webhook(store_name, topic, payload)
    except Exception as exc:
        _webhook_log(f"{store_name}: Vendor Coverage re-verification failed: {exc}")


# Inventory webhooks arrive in bursts. A dedicated worker keeps that write
# work off the event loop and off the threads that serve dashboard requests.
_shopify_webhook_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="shopify-webhook")


def _claim_shopify_webhook(store_name: str, webhook_id: str, topic: str) -> bool:
    with get_db() as conn:
        conn.execute(
            "DELETE FROM shopify_webhook_receipts WHERE received_at < datetime('now', '-30 days')"
        )
        cursor = conn.execute(
            "INSERT OR IGNORE INTO shopify_webhook_receipts(store_name, webhook_id, topic, status) VALUES (?, ?, ?, 'pending')",
            (store_name.upper(), webhook_id, topic),
        )
        if cursor.rowcount == 0:
            cursor = conn.execute(
                """
                UPDATE shopify_webhook_receipts
                   SET status='pending', received_at=datetime('now'), processed_at=NULL
                 WHERE store_name=? AND webhook_id=? AND status='failed'
                """,
                (store_name.upper(), webhook_id),
            )
        conn.commit()
        return cursor.rowcount == 1


def _finish_shopify_webhook(store_name: str, webhook_id: str, status: str) -> None:
    with get_db() as conn:
        conn.execute(
            "UPDATE shopify_webhook_receipts SET status=?, processed_at=datetime('now') WHERE store_name=? AND webhook_id=?",
            (status, store_name.upper(), webhook_id),
        )
        conn.commit()


def _handle_product_delete(store_name: str, payload: dict) -> None:
    product_id = str(payload.get("id") or "").strip()
    if not product_id:
        return
    conn = _get_data_db_writable()
    try:
        conn.execute(
            "UPDATE products SET status='deleted', total_inventory=0, updated_at=datetime('now') WHERE store_name=? AND CAST(product_id AS TEXT)=?",
            (store_name.upper(), product_id),
        )
        conn.commit()
    finally:
        conn.close()
    with get_db() as conn:
        conn.execute(
            "DELETE FROM shopify_inventory_levels WHERE store_name=? AND product_id=?",
            (store_name.upper(), product_id),
        )
        conn.commit()
    cache_delete_pattern("products:*")


def _process_shopify_webhook(
    store_name: str,
    topic: str,
    payload: dict,
    shop_domain: str,
    webhook_id: str,
) -> None:
    try:
        if topic in ("products/create", "products/update"):
            _handle_product_create_or_update(store_name, payload, shop_domain)
        elif topic == "products/delete":
            _handle_product_delete(store_name, payload)
        elif topic == "inventory_levels/update":
            _handle_inventory_level_update(store_name, payload, shop_domain)
        _finish_shopify_webhook(store_name, webhook_id, "processed")
    except Exception as exc:
        _finish_shopify_webhook(store_name, webhook_id, "failed")
        _webhook_log(f"{store_name}: {topic} processing failed: {exc}")


@router.post("/webhook")
async def shopify_product_webhook(request: Request):
    """Receive verified, idempotent Shopify catalog and inventory webhooks."""
    body = await request.body()
    topic = (request.headers.get("X-Shopify-Topic") or "").strip().lower()
    shop_domain = (request.headers.get("X-Shopify-Shop-Domain") or "").strip()
    webhook_id = (request.headers.get("X-Shopify-Webhook-Id") or "").strip()
    store_name = resolve_store_from_shop_domain(shop_domain)
    _webhook_log(
        f"incoming webhook_id={webhook_id or '-'!r} "
        f"topic={topic or '(none)'!r} shop={shop_domain or '(none)'!r} "
        f"resolved_store={store_name or '(unknown)'!r} body_bytes={len(body)} "
        f"from={request.client.host if request.client else '?'}"
    )
    try:
        store_name = _verify_shopify_webhook_hmac(
            body,
            request.headers.get("X-Shopify-Hmac-Sha256"),
            store_name,
        )
    except HTTPException as exc:
        _webhook_response_log(
            webhook_id,
            exc.status_code,
            "rejected",
            topic=topic,
            shop=shop_domain,
            reason=exc.detail,
        )
        raise

    try:
        payload = json.loads(body) if body else {}
    except json.JSONDecodeError:
        _webhook_response_log(
            webhook_id,
            400,
            "rejected",
            topic=topic,
            store=store_name,
            reason="invalid JSON body",
        )
        raise HTTPException(status_code=400, detail="Invalid JSON body")

    _log_webhook_received(topic, store_name, shop_domain, payload)

    if not store_name:
        print(f"[ProductWebhook] Unknown shop domain: {shop_domain!r} (topic={topic})")
        _webhook_response_log(
            webhook_id, 200, "ignored", topic=topic, reason="unknown_shop"
        )
        return {"status": "ignored", "reason": "unknown_shop"}

    if topic in {"products/create", "products/update", "products/delete", "inventory_levels/update"}:
        receipt_id = webhook_id or hashlib.sha256(body).hexdigest()
        if not _claim_shopify_webhook(store_name, receipt_id, topic):
            _webhook_response_log(
                webhook_id, 200, "duplicate", topic=topic, store=store_name,
            )
            return {"status": "duplicate", "topic": topic, "store": store_name}
        _shopify_webhook_executor.submit(
            _process_shopify_webhook, store_name, topic, payload, shop_domain, receipt_id,
        )
        _shopify_webhook_executor.submit(
            _reverify_vendor_coverage, store_name, topic, payload,
        )
        _webhook_response_log(
            webhook_id, 200, "accepted", topic=topic, store=store_name
        )
        return {"status": "accepted", "topic": topic, "store": store_name}

    print(f"[ProductWebhook] {store_name}: unhandled topic {topic!r}")
    _webhook_response_log(
        webhook_id, 200, "ignored", topic=topic, store=store_name,
        reason="unhandled_topic",
    )
    return {"status": "ignored", "reason": "unhandled_topic", "topic": topic}
