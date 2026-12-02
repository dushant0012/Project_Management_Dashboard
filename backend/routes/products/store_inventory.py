# Part of routes.products. Loaded in order by routes/products/__init__.py.
# Earlier feature files already defined the names this file uses.
if __name__ != "routes.products":
    raise RuntimeError("Import routes.products. This file is not a standalone module.")

def _get_variants_for_style(style_number: str, admin_link: str | None = None) -> list[dict]:
    """Get TDO variants â€” try style_number first, then product_id from admin_link."""
    rows = get_variants_by_style(style_number)
    tdo_rows = [r for r in rows if r.get("store_name", "").upper() == "TDO"]
    if tdo_rows:
        return tdo_rows

    pid = extract_product_id(admin_link or "")
    if pid:
        rows = get_variants_for_product(pid)
        if rows:
            return rows

    return []


def _get_images_for_style(style_number: str, admin_link: str | None = None) -> list[dict]:
    """Get images â€” try style_number first, then product_id from admin_link."""
    rows = get_images_by_style(style_number)
    if rows:
        return rows

    pid = extract_product_id(admin_link or "")
    if pid:
        rows = get_images_for_product(pid)
        if rows:
            return rows

    return []


def _auto_fetch_if_empty(style_number: str, admin_link: str | None, store_name: str = "tdo") -> tuple[list[dict], list[dict]]:
    """Try to get variants & images. If empty, auto-sync from Shopify REST API."""
    variants = _get_variants_for_style(style_number, admin_link)
    images = _get_images_for_style(style_number, admin_link)

    if not variants and admin_link:
        pid = extract_product_id(admin_link)
        if pid:
            try:
                print(f"[AutoSync] No cached variants for {style_number} (pid={pid}), fetching from Shopify ({store_name})...")
                sync_variants_for_product(store_name, pid)
                variants = get_variants_for_product(pid)
                images = get_images_for_product(pid)
                print(f"[AutoSync] âœ… Fetched {len(variants)} variants, {len(images)} images for {style_number}")
            except Exception as e:
                print(f"[AutoSync] âš  Failed to fetch {style_number}: {e}")

    return variants, images


def _cached_store_retail_price(conn: sqlite3.Connection, product_id, store: str):
    """Return the cached Shopify variant retail price for a store, if variants are available."""
    if not product_id:
        return None

    rows = conn.execute(
        """
        SELECT price
          FROM product_variants
         WHERE product_id = ?
           AND LOWER(store_name) = LOWER(?)
           AND price IS NOT NULL
           AND TRIM(price) != ''
        """,
        (str(product_id), store),
    ).fetchall()

    prices: list[float] = []
    for r in rows:
        try:
            price = float(r["price"])
        except (TypeError, ValueError):
            continue
        if price > 0:
            prices.append(price)

    return min(prices) if prices else None

def _cached_store_inventory(conn: sqlite3.Connection, product_id, store: str):
    """Return cached Shopify inventory summed across variants for a store product."""
    if not product_id:
        return None

    row = conn.execute(
        """
        SELECT SUM(COALESCE(inventory_quantity, 0)) AS inventory
          FROM product_variants
         WHERE product_id = ?
           AND LOWER(store_name) = LOWER(?)
        """,
        (str(product_id), store),
    ).fetchone()
    if not row or row["inventory"] is None:
        return None
    try:
        return int(row["inventory"])
    except (TypeError, ValueError):
        return None


# Faire stores have no Shopify product id; their synced variants are grouped per style.
_FAIRE_STORES = ("faire", "faire_im")
_SYNC_COMPARE_STORES = ("tdo", "wdo", "kos", "im", *_FAIRE_STORES)


def _store_product_key(row, store: str):
    """product_variants.product_id for a dashboard row's store, or None when not listed."""
    if store in _FAIRE_STORES:
        return f"{store}:{row['style']}"
    return row[f"{store}_product_id"] or None


def _store_variant_stats(conn: sqlite3.Connection, rows) -> tuple[dict[tuple[str, str], dict], dict[str, dict]]:
    """One indexed pass over product_variants for a page of dashboard rows.

    Returns (summaries, gaps):
    * summaries[(product_key, store)] -> {"price": lowest positive price, "inventory": total units}
    * gaps[style][store] -> why the store differs from TDO, per color (compared case-insensitively):
      "missing_variants": [{"color", "count"}]  TDO variants (color + size) the store does not list
      "qty_diff": [{"color", "tdo", "store"}]   colors both list, or only the store lists, with other stock
      This is the Sync tab's "Inventory is mismatched" detail.
    """
    keys = sorted({
        str(key)
        for row in rows
        for store in _SYNC_COMPARE_STORES
        if (key := _store_product_key(row, store))
    })
    stores_sql = ",".join(f"'{store}'" for store in _SYNC_COMPARE_STORES)
    # (key, store) -> color_lower -> [name, qty, price, {size_lower: [name, qty]}]
    by_color: dict[tuple[str, str], dict[str, list]] = {}
    for start in range(0, len(keys), 500):
        batch = keys[start:start + 500]
        placeholders = ",".join("?" for _ in batch)
        for r in conn.execute(
            f"""
            SELECT product_id,
                   LOWER(store_name) AS store,
                   COALESCE(NULLIF(TRIM(color), ''), NULLIF(TRIM(option1), ''), '(no color)') AS color,
                   COALESCE(NULLIF(TRIM(size), ''), NULLIF(TRIM(option2), ''), '') AS size,
                   MIN(CASE
                       WHEN price IS NOT NULL
                        AND TRIM(price) != ''
                        AND CAST(price AS REAL) > 0
                       THEN CAST(price AS REAL)
                   END) AS price,
                   SUM(COALESCE(inventory_quantity, 0)) AS qty
              FROM product_variants
             WHERE product_id IN ({placeholders})
               AND LOWER(store_name) IN ({stores_sql})
             GROUP BY product_id, LOWER(store_name), color, size
            """,
            batch,
        ).fetchall():
            entry = by_color.setdefault((str(r["product_id"]), r["store"]), {}).setdefault(r["color"].lower(), [r["color"], 0, None, {}])
            entry[1] += int(r["qty"] or 0)
            if r["price"] is not None:
                entry[2] = r["price"] if entry[2] is None else min(entry[2], r["price"])
            if r["size"]:
                size = entry[3].setdefault(r["size"].lower(), [r["size"], 0])
                size[1] += int(r["qty"] or 0)

    summaries: dict[tuple[str, str], dict] = {}
    for key, colors in by_color.items():
        prices = [c[2] for c in colors.values() if c[2] is not None]
        summaries[key] = {"price": min(prices) if prices else None, "inventory": sum(c[1] for c in colors.values())}

    gaps: dict[str, dict] = {}
    for row in rows:
        tdo_pid = row["tdo_product_id"]
        tdo_colors = by_color.get((str(tdo_pid), "tdo")) if tdo_pid else None
        if not tdo_colors:
            continue
        per_store: dict[str, dict] = {}
        for store in _SYNC_COMPARE_STORES[1:]:
            pid = _store_product_key(row, store)
            store_colors = by_color.get((str(pid), store)) if pid else None
            if store_colors is None:
                continue
            missing = []
            for key, (name, _qty, _price, tdo_sizes) in tdo_colors.items():
                if key not in store_colors:
                    count = len(tdo_sizes) or 1  # a color without sizes is one variant
                else:
                    count = sum(1 for size in tdo_sizes if size not in store_colors[key][3])
                if count:
                    missing.append({"color": name, "count": count})
            qty_diff = [
                {"color": name, "tdo": qty, "store": store_colors[key][1]}
                for key, (name, qty, _price, _sizes) in tdo_colors.items()
                if key in store_colors and store_colors[key][1] != qty
            ] + [
                {"color": entry[0], "tdo": 0, "store": entry[1]}
                for key, entry in store_colors.items()
                if key not in tdo_colors and entry[1] != 0
            ]
            if missing or qty_diff:
                per_store[store] = {"missing_variants": missing, "qty_diff": qty_diff}
        if per_store:
            gaps[str(row["style"])] = per_store
    return summaries, gaps


def _displayed_tdo_stock_by_product(product_ids: list) -> dict[str, int]:
    """Summed TDO variant stock for product ids that have a cached variant row.

    Missing ids are omitted so callers can fall back to dashboard.total_inventory,
    matching `_cached_store_inventory`.
    """
    ids = []
    seen = set()
    for product_id in product_ids:
        if not product_id:
            continue
        key = str(product_id)
        if key in seen:
            continue
        seen.add(key)
        ids.append(key)
    if not ids:
        return {}

    totals: dict[str, int] = {}
    with get_db() as app_conn:
        for start in range(0, len(ids), 400):
            chunk = ids[start:start + 400]
            placeholders = ",".join(["?"] * len(chunk))
            stock_rows = app_conn.execute(
                f"""
                SELECT product_id, SUM(COALESCE(inventory_quantity, 0)) AS inventory
                  FROM product_variants
                 WHERE product_id IN ({placeholders})
                   AND LOWER(store_name) = 'tdo'
                 GROUP BY product_id
                """,
                chunk,
            ).fetchall()
            for stock_row in stock_rows:
                if stock_row["inventory"] is None:
                    continue
                try:
                    totals[str(stock_row["product_id"])] = int(stock_row["inventory"])
                except (TypeError, ValueError):
                    continue
    return totals


def _dashboard_row_displayed_stock(row, stock_by_product: dict[str, int]) -> int:
    product_id = row["tdo_product_id"]
    if product_id is not None and str(product_id) in stock_by_product:
        return stock_by_product[str(product_id)]
    try:
        return int(row["total_inventory"] or 0)
    except (TypeError, ValueError):
        return 0


def _sort_dashboard_rows_by_displayed_stock(rows, sort_dir: Optional[str]):
    stock_by_product = _displayed_tdo_stock_by_product(
        [row["tdo_product_id"] for row in rows]
    )
    descending = sort_dir != "asc"
    ordered = list(rows)
    ordered.sort(
        key=lambda row: (
            -_dashboard_row_displayed_stock(row, stock_by_product) if descending else _dashboard_row_displayed_stock(row, stock_by_product),
            str(row["style"] or ""),
        )
    )
    return ordered



# Shopify's variants endpoint returns 50 rows unless told otherwise, and pages
# by `since_id`. Both matter here: a product with more than 50 variants was
# being totalled from its first 50, and the result was stored as that style's
# stock — silently low, with nothing to say it was a partial read.
_VARIANT_PAGE = 250          # Shopify's maximum for this endpoint
_VARIANT_PAGE_LIMIT = 20     # 5,000 variants for one product; a guard, not a cap


def _live_store_inventory(store: str, product_id) -> dict:
    """Latest inventory for one Shopify product, read whole.

    Returns `inventory=None` when NOTHING about this product is tracked — which
    is not the same as zero. Shopify leaves `inventory_management` empty for a
    product it does not count, and its `inventory_quantity` is then meaningless;
    coercing that to 0 made an always-available product read as sold out.
    """
    if not product_id:
        return {"inventory": None, "variants": [], "error": "missing product id"}
    pid = str(product_id).strip()
    try:
        fields = (
            "id,sku,title,option1,option2,option3,price,compare_at_price,"
            "inventory_quantity,inventory_management,inventory_item_id,image_id"
        )
        variants: list[dict] = []
        since_id = 0
        for _ in range(_VARIANT_PAGE_LIMIT):
            data = _shopify_get(
                store,
                f"products/{pid}/variants.json?fields={fields}"
                f"&limit={_VARIANT_PAGE}&since_id={since_id}",
            )
            page = data.get("variants") or []
            variants.extend(page)
            # A short page is the last page. A full one means there may be more,
            # and `since_id` continues from the highest id we have seen.
            if len(page) < _VARIANT_PAGE:
                break
            try:
                since_id = max(int(v.get("id") or 0) for v in page)
            except (TypeError, ValueError):
                break

        if not variants:
            return {"inventory": None, "variants": [], "error": "no variants"}

        total, tracked = 0, 0
        for variant in variants:
            qty = _variant_inventory_quantity(variant)
            if qty is None:
                continue
            total += qty
            tracked += 1
        # Every variant untracked: there is no number to report, and 0 would be
        # a lie in the most damaging direction.
        return {"inventory": total if tracked else None, "variants": variants, "error": None}
    except Exception as exc:
        return {"inventory": None, "variants": [], "error": str(exc)}


def _variant_is_tracked(variant: dict) -> bool:
    """Whether Shopify counts this variant's stock at all.

    `inventory_management` is the shop's own answer: "shopify" (or a fulfilment
    service) when it is counted, empty/None when the variant is always available.
    An untracked variant still reports `inventory_quantity: 0`, which is exactly
    why this check has to exist rather than reading that number.

    Product webhooks often omit `inventory_management` entirely. In that case
    treat the variant as tracked when qty or inventory_item_id is present so we
    do not discard real stock updates as "untracked".
    """
    if "inventory_management" in variant:
        return bool(str(variant.get("inventory_management") or "").strip())
    return (
        variant.get("inventory_quantity") is not None
        or bool(str(variant.get("inventory_item_id") or "").strip())
    )


def _variant_inventory_quantity(variant: dict) -> int | None:
    """Qty to store, or None when this variant is not inventory-tracked."""
    if not _variant_is_tracked(variant):
        return None
    try:
        return int(variant.get("inventory_quantity") or 0)
    except (TypeError, ValueError):
        return None


_GOOGLE_LABEL_DB_COLUMNS = {
    "custom_label_0": "google_shopping_label_0",
    "custom_label_1": "google_shopping_label_1",
    "custom_label_2": "google_shopping_label_2",
    "custom_label_3": "google_shopping_label_3",
    "custom_label_4": "google_shopping_label_4",
}


def _google_shopping_label_column(key: str) -> str:
    column = _GOOGLE_LABEL_DB_COLUMNS.get(str(key or "custom_label_0").strip() or "custom_label_0")
    if not column:
        raise HTTPException(status_code=400, detail="Invalid Google custom label key")
    return column


def _normalized_meta_key(value) -> str:
    return re.sub(r"[^a-z0-9]", "", str(value or "").lower())


def _clean_google_label_value(value) -> str:
    if value is None:
        return ""
    if isinstance(value, (dict, list)):
        return ""
    label = str(value).strip()
    if not label or label.lower() in {"none", "null", "undefined", "-"}:
        return ""
    if label.startswith("{") or label.startswith("["):
        return ""
    return label


def _google_label_match_keys(preferred_key: str) -> set[str]:
    """Normalized keys for one label column. custom_label_3 never matches custom_label_0."""
    preferred = _normalized_meta_key(preferred_key) or "customlabel0"
    keys = {preferred}
    suffix = preferred[-1:]
    if suffix.isdigit():
        keys.update({
            f"customlabel{suffix}",
            f"googlecustomlabel{suffix}",
            f"googleshoppinglabel{suffix}",
            f"googlelabel{suffix}",
        })
    return keys


def _extract_google_label_from_nested(value, match_keys: set[str]) -> str:
    if isinstance(value, str):
        raw = value.strip()
        if not raw:
            return ""
        if raw.startswith("{") or raw.startswith("["):
            try:
                return _extract_google_label_from_nested(json.loads(raw), match_keys)
            except Exception:
                return ""
        return ""

    if isinstance(value, list):
        for item in value:
            found = _extract_google_label_from_nested(item, match_keys)
            if found:
                return found
        return ""

    if isinstance(value, dict):
        marker = _normalized_meta_key(value.get("key") or value.get("name") or value.get("label"))
        if marker in match_keys:
            for value_key in ("value", "text", "name"):
                found = _clean_google_label_value(value.get(value_key))
                if found:
                    return found

        for key, nested_value in value.items():
            if _normalized_meta_key(key) in match_keys:
                found = _clean_google_label_value(nested_value)
                if found:
                    return found
                found = _extract_google_label_from_nested(nested_value, match_keys)
                if found:
                    return found

        for nested_value in value.values():
            found = _extract_google_label_from_nested(nested_value, match_keys)
            if found:
                return found
    return ""


def _metafield_google_label(metafield: dict, preferred_key: str = "custom_label_0") -> str:
    match_keys = _google_label_match_keys(preferred_key)
    key = _normalized_meta_key(metafield.get("key"))
    value = metafield.get("value")
    if key in match_keys:
        return _clean_google_label_value(value) or _extract_google_label_from_nested(value, match_keys)
    return _extract_google_label_from_nested(value, match_keys)


def _first_matching_google_label(metafields, preferred_key: str) -> tuple[str, str]:
    """First value that belongs to this label column. Another column's value is not a match."""
    match_keys = _google_label_match_keys(preferred_key)
    ordered = sorted(
        metafields or [],
        key=lambda mf: (
            0 if _normalized_meta_key((mf or {}).get("key")) in match_keys else 1,
            0 if "google" in str((mf or {}).get("namespace") or "").lower() or "shopping" in str((mf or {}).get("namespace") or "").lower() else 1,
        ),
    )
    for metafield in ordered:
        if not isinstance(metafield, dict):
            continue
        label = _metafield_google_label(metafield, preferred_key)
        if label:
            return label, f"{metafield.get('namespace')}.{metafield.get('key')}"
    return "", ""


def _live_google_custom_label(store: str, product_id, key: str = "custom_label_0") -> dict:
    """Fetch one Google Shopping custom label from Shopify metafields.

    Checks the mm-google-shopping metafield for this key, then other namespaces
    and JSON values for the same key. A missing custom_label_3 stays blank; it
    is not filled from custom_label_0.
    """
    if not product_id:
        return {"label": "", "error": "missing product id", "source": ""}
    pid = str(product_id).strip()
    clean_key = str(key or "custom_label_0").strip() or "custom_label_0"
    try:
        exact = _shopify_get(store, f"products/{pid}/metafields.json?namespace=mm-google-shopping&key={clean_key}&limit=250")
        label, source = _first_matching_google_label(exact.get("metafields") or [], clean_key)
        if label:
            return {"label": label, "error": None, "source": source}

        data = _shopify_get(store, f"products/{pid}/metafields.json?limit=250")
        label, source = _first_matching_google_label(data.get("metafields") or [], clean_key)
        if label:
            return {"label": label, "error": None, "source": source}
        return {"label": "", "error": None, "source": "not found"}
    except Exception as exc:
        return {"label": "", "error": str(exc), "source": ""}


def _save_live_store_inventory(conn: sqlite3.Connection, store: str, product_id, variants: list[dict], checked_at: str, *, reconcile: bool = True) -> int:
    """Persist live Shopify variant inventory so later page loads use latest full variant data."""
    if not product_id or not variants:
        return 0

    saved = 0
    for variant in variants:
        variant_id = variant.get("id")
        if not variant_id:
            continue
        sku = str(variant.get("sku") or "").strip()
        parts = sku.rsplit("-", 2)
        style_number = parts[0].strip() if len(parts) >= 2 else sku
        color = variant.get("option1") or ""
        size = variant.get("option2") or ""
        # NULL for an untracked variant, and NULL means untracked EVERYWHERE
        # downstream. Writing 0 here was the last place in this path where "we
        # do not count this" became "there are none left" — the same class of
        # bug the Styles Bought column was rewritten for, one layer lower.
        inventory = _variant_inventory_quantity(variant)

        inventory_item_id = str(variant.get("inventory_item_id") or "")

        conn.execute(
            """
            INSERT INTO product_variants
                (store_name, product_id, variant_id, image_id, inventory_item_id, sku, style_number,
                 title, color, size, option1, option2, option3,
                 price, compare_at_price, inventory_quantity, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(variant_id) DO UPDATE SET
                store_name=excluded.store_name,
                product_id=excluded.product_id,
                image_id=CASE WHEN excluded.image_id != '' THEN excluded.image_id ELSE product_variants.image_id END,
                inventory_item_id=CASE
                    WHEN excluded.inventory_item_id != '' THEN excluded.inventory_item_id
                    ELSE product_variants.inventory_item_id
                END,
                sku=CASE WHEN excluded.sku != '' THEN excluded.sku ELSE product_variants.sku END,
                style_number=CASE WHEN excluded.style_number != '' THEN excluded.style_number ELSE product_variants.style_number END,
                title=CASE WHEN excluded.title != '' THEN excluded.title ELSE product_variants.title END,
                color=CASE WHEN excluded.color != '' THEN excluded.color ELSE product_variants.color END,
                size=CASE WHEN excluded.size != '' THEN excluded.size ELSE product_variants.size END,
                option1=CASE WHEN excluded.option1 != '' THEN excluded.option1 ELSE product_variants.option1 END,
                option2=CASE WHEN excluded.option2 != '' THEN excluded.option2 ELSE product_variants.option2 END,
                option3=CASE WHEN excluded.option3 != '' THEN excluded.option3 ELSE product_variants.option3 END,
                price=CASE WHEN excluded.price != '' THEN excluded.price ELSE product_variants.price END,
                compare_at_price=CASE WHEN excluded.compare_at_price != '' THEN excluded.compare_at_price ELSE product_variants.compare_at_price END,
                inventory_quantity=excluded.inventory_quantity,
                updated_at=excluded.updated_at
            """,
            (
                store.upper(), str(product_id), str(variant_id), str(variant.get("image_id") or ""),
                inventory_item_id, sku, style_number,
                str(variant.get("title") or ""), color, size, color, size,
                str(variant.get("option3") or ""), str(variant.get("price") or ""),
                str(variant.get("compare_at_price") or ""), inventory, checked_at,
            ),
        )
        saved += 1

    # ── Variants Shopify no longer has ────────────────────────────────────
    # This was an upsert and nothing else, so a variant deleted in Shopify kept
    # its last known quantity here forever and went on being counted into its
    # style's total. The rows for THIS product in THIS store are now reconciled
    # against what the read actually returned.
    #
    # Scoped to (store, product_id) and run only after a SUCCESSFUL read of that
    # product — never a blanket delete. A failed or empty fetch returns earlier,
    # so a Shopify outage can never empty the table.
    seen = [str(v.get("id")) for v in variants if v.get("id")]
    if seen and reconcile:
        placeholders = ",".join("?" * len(seen))
        conn.execute(
            f"""DELETE FROM product_variants
                 WHERE store_name = ? AND product_id = ?
                   AND variant_id NOT IN ({placeholders})""",
            (store.upper(), str(product_id), *seen),
        )
    return saved

def _base_store_statuses(row: sqlite3.Row) -> dict:
    return {
        "tdo": row["tdo_status"] or "none",
        "wdo": row["wdo_status"] or "none",
        "kos": row["kos_status"] or "none",
        "im": row["im_status"] or "none",
    }


def _base_store_product_ids(row: sqlite3.Row) -> dict:
    return {
        "tdo": row["tdo_product_id"],
        "wdo": row["wdo_product_id"],
        "kos": row["kos_product_id"],
        "im": row["im_product_id"],
    }


def _safe_float(value):
    try:
        if value in (None, ""):
            return None
        return float(value)
    except (TypeError, ValueError):
        return None


def _safe_int(value, default: int = 0) -> int:
    try:
        if value in (None, ""):
            return default
        return int(float(value))
    except (TypeError, ValueError):
        return default


def _faire_price(variant: dict) -> float | None:
    cents = (
        variant.get("retail_price_cents")
        or variant.get("wholesale_price_cents")
        or variant.get("price_cents")
    )
    if cents not in (None, ""):
        amount = _safe_float(cents)
        return amount / 100 if amount is not None else None

    for price in variant.get("prices") or []:
        retail = price.get("retail_price") or {}
        wholesale = price.get("wholesale_price") or {}
        amount_minor = retail.get("amount_minor") or wholesale.get("amount_minor")
        amount = _safe_float(amount_minor)
        if amount is not None:
            return amount / 100

    return (
        _safe_float(variant.get("retail_price"))
        or _safe_float(variant.get("price"))
        or _safe_float(variant.get("wholesale_price"))
    )


def _faire_wholesale_price(variant: dict) -> float | None:
    cents = variant.get("wholesale_price_cents")
    if cents not in (None, ""):
        amount = _float_or_none(cents)
        if amount is not None:
            return amount / 100

    for price in variant.get("prices") or []:
        wholesale = price.get("wholesale_price") or {}
        amount = _float_or_none(wholesale.get("amount_minor"))
        if amount is not None:
            return amount / 100
        amount = _float_or_none(wholesale.get("amount"))
        if amount is not None:
            return amount

    return _float_or_none(variant.get("wholesale_price"))


def _faire_inventory_quantity(inventory: dict, raw_sku: str, display_sku: str, fallback=0) -> int:
    if not isinstance(inventory, dict):
        return _safe_int(fallback)

    inventories = inventory.get("inventories") if "inventories" in inventory else inventory
    item = (inventories.get(raw_sku) or inventories.get(display_sku)) if isinstance(inventories, dict) else None
    if isinstance(item, dict):
        available = item.get("available_quantity")
        if isinstance(available, dict):
            return _safe_int(available.get("quantity"), _safe_int(fallback))
        return _safe_int(available, _safe_int(fallback))

    return _safe_int(item, _safe_int(fallback))


def _faire_option_value(variant: dict, name: str) -> str:
    wanted = name.lower()
    for option in variant.get("options") or []:
        if str(option.get("name") or "").lower() == wanted:
            return str(option.get("value") or "")
    return ""


def _faire_sold_lookup(sold_rows) -> dict[str, int]:
    lookup: dict[str, int] = {}
    if isinstance(sold_rows, dict):
        items = sold_rows.items()
    else:
        items = []
        for item in sold_rows or []:
            if isinstance(item, dict):
                sku = item.get("sku") or item.get("raw_sku") or item.get("display_sku")
                qty = item.get("sold") or item.get("quantity") or item.get("total_sold") or 0
                if sku:
                    lookup[str(sku).upper()] = _safe_int(qty)
        return lookup

    for sku, qty in items:
        lookup[str(sku).upper()] = _safe_int(qty)
    return lookup
