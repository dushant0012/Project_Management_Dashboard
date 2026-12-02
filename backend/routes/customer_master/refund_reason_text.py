# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations


def _refund_reason_text(reason: str | None, note: str | None, restock: str | None) -> str | None:
    """The most informative return reason available, in order of usefulness.

    A human note beats a machine code, and a machine code beats nothing.
    Shopify's `not_specified` is a placeholder rather than a reason, so it is
    treated as absent; `restock_type` is a last resort because it describes the
    disposition (was it returned to stock, was it a cancellation) rather than
    the cause, which is still more than an empty cell.
    """
    text = (note or "").strip()
    if text:
        return text
    code = (reason or "").strip()
    if code and code.lower() != "not_specified":
        return code.replace("_", " ").capitalize()
    disposition = (restock or "").strip().lower()
    if disposition in {"return", "cancel", "legacy_restock", "no_restock"}:
        return {
            "return": "Returned to stock",
            "cancel": "Order cancelled",
            "legacy_restock": "Restocked",
            "no_restock": "Not restocked",
        }[disposition]
    return None


def _refund_rows_for_orders(order_names: list[str]) -> tuple[dict, bool]:
    """Refund rows for these orders, bucketed by (order, product title).

    Its own short query rather than a join: `shopify_refunds` is written by an
    unrelated sync (`services/shopify_refund_service.py`) and is not guaranteed
    to exist on a fresh database, so a failure here must cost the caller the
    refund columns — not the whole order history.
    """
    from database import get_db

    buckets: dict[tuple[str, str], dict] = {}
    if not order_names:
        return buckets, False

    variants: set[str] = set()
    for name in order_names:
        bare = _norm_order_name(name)
        if bare:
            variants.add(bare)
            variants.add(f"#{bare}")

    try:
        with get_db() as conn:
            placeholders = ",".join("?" for _ in variants)
            # DISTINCT is load-bearing, not tidiness. `shopify_refunds` holds
            # duplicate rows — its sync guards against re-inserting an
            # identical line, but that guard does not hold in practice: order
            # #230003 stores each of its three refund lines THREE times, and
            # summing them raw reports $9,657.30 refunded against a $5,523.10
            # order. De-duplicating on the full natural key collapses those
            # back to one line each. It cannot merge two genuinely separate
            # refunds of the same product for the same amount on the same day,
            # which is the right trade: understating a rare double refund beats
            # trebling every ordinary one.
            # `store`, `refund_note` and `restock_type` are added by
            # `_migrate_shopify_refunds_multistore`. Selected defensively so a
            # database that has not migrated yet degrades to the old columns
            # instead of failing the whole request.
            available = {r[1] for r in conn.execute("PRAGMA table_info(shopify_refunds)").fetchall()}
            extra = ", ".join(
                f"{column}" if column in available else f"NULL AS {column}"
                for column in ("store", "refund_note", "restock_type")
            )
            rows = conn.execute(
                f"""
                SELECT DISTINCT order_name, product_title, refund_amount,
                       refund_reason, refund_date, {extra}
                FROM shopify_refunds
                WHERE lower(trim(order_name)) IN ({placeholders})
                """,
                tuple(variants),
            ).fetchall()
    except Exception as exc:  # noqa: BLE001 - refunds are supplementary
        log.warning("[CustomerMaster] refund lookup failed: %s", exc)
        return buckets, False

    for row in rows:
        # Store is part of the key: order numbers are only unique WITHIN a
        # store, so `#1424` can legitimately exist in both KOS and TDO. Without
        # this, one store's refund could be attributed to another store's
        # order. Rows predating the multi-store migration carry no store and
        # fall back to matching on order name alone.
        key = (
            str(row["store"] or "").strip().upper(),
            _norm_order_name(row["order_name"]),
            _norm_title(row["product_title"]),
        )
        bucket = buckets.setdefault(key, {"amount": 0.0, "reason": None, "date": None})
        bucket["amount"] += float(row["refund_amount"] or 0)
        if not bucket["reason"]:
            bucket["reason"] = _refund_reason_text(
                row["refund_reason"], row["refund_note"], row["restock_type"]
            )
        date = (row["refund_date"] or "").strip()
        if date and (not bucket["date"] or date > bucket["date"]):
            bucket["date"] = date

    return buckets, bool(rows)


@router.get("/directory-details")
def get_customer_directory_details(
    customer_name: str = Query(..., min_length=1),
    store: str = Query("", description="customer_master.store, so a name shared by two stores resolves to the right shop"),
    customer_id: int | None = Query(None, ge=1),
    customer_ids: list[int] = Query([], description="Every customer_master id behind this W List row, one per store"),
    user: dict = Depends(require_section("w_list")),
):
    """The business behind a customer name — storefront address, public contact
    details and social links, from that store's enrichment sheet.

    Covers FAIRE, TDO, WDO and KOS; a customer in any other store has no
    directory and gets `null`.

    Returns `{"details": null}` rather than a 404 when no sheet covers this
    account. A missing enrichment row is the ordinary case — most of the base
    has one — and an error status would have the popup logging failures on
    almost every open.
    """
    from services import customer_directory

    try:
        details = customer_directory.for_customer(customer_name, store or None, customer_id, customer_ids)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return {"details": details}


@router.post("/directory-details/sync")
def sync_customer_directory_details(
    store: str = Query("", description="One store, or every store when omitted"),
    user: dict = Depends(require_section("w_list", need_edit=True)),
):
    """Re-read the enrichment sheets. Edit rights, because it replaces the
    local copy — a read-only viewer should not be able to do that.

    One store failing does not fail the others: the result carries a per-store
    breakdown and an `errors` map, and is returned with a 200 so the caller can
    show which sheets came back and which did not. A 502 here would have told
    the reader nothing came through when three of four had.
    """
    from services import customer_directory

    try:
        return customer_directory.sync(store or None)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Could not read the directory sheets: {exc}")


@router.get("/directory-details/status")
def customer_directory_details_status(
    user: dict = Depends(require_section("w_list")),
):
    """How many customers the local copy holds per store, and when each sheet
    was last read."""
    from services import customer_directory

    return customer_directory.status()


# The Styles Bought sheet's stock figures, on their own.
#
# WHY SEPARATELY FROM `/order-details`
# ------------------------------------
# Stock rode along on the order-details response, and that response is cached in
# the browser for the life of the tab with no expiry. Order history barely
# changes; stock does. Reopening a customer an hour later re-used the inventory
# figures fetched the first time, indefinitely, with no way to refresh them
# short of a reload.
#
# Splitting the read fixes that without touching the order-history cache at all:
# the sheet paints from whatever the order-details response carried, then this
# endpoint refreshes just the numbers, on its own short TTL.
_MAX_STOCK_STYLES = 200


@router.get("/style-stock")
def get_style_stock(
    styles: str = Query(..., description="Comma-separated style codes, at most 200"),
    store: str | None = Query(None, description="Scope the quantity to one store's inventory"),
    user: dict = Depends(require_section("w_list")),
):
    """Stock for a specific set of styles, optionally scoped to one store.

    Sanitised and bounded on purpose: the input is a user-supplied list, and an
    unbounded one would let a single request walk the whole index. Anything past
    the cap is dropped rather than erroring — the sheet asks for what it is
    drawing, and a request larger than that is a bug in the caller, not a thing
    the reader should be shown a 400 for.
    """
    wanted = [part.strip() for part in str(styles or "").split(",") if part.strip()][:_MAX_STOCK_STYLES]
    if not wanted:
        return {"stock_by_style": {}, "store": store, "checked_at": None}

    from services import style_stock

    try:
        resolved = style_stock.for_styles(wanted, store=store)
    except Exception as exc:
        log.warning("[CustomerMaster] style stock unavailable: %s", exc)
        # A failure is reported AS a failure. Returning an empty map would be
        # indistinguishable from "none of these styles are known", and the sheet
        # would draw every row as unknown with nothing saying why.
        raise HTTPException(status_code=503, detail="Stock index is unavailable right now")

    return {
        "stock_by_style": {key: StyleStockEntry(**entry) for key, entry in resolved.items()},
        "store": store,
        # When the INDEX was built. Not a per-style inventory time — each entry
        # carries its own `as_of`, which is the number that actually matters.
        "index_built_at": style_stock.status().get("built_at"),
    }


@router.get("/order-details", response_model=CustomerOrderDetailsResponse)
def get_customer_order_details(
    customer_name: str = Query(..., min_length=1),
    customer_ids: list[int] | None = Query(default=None),
    user: dict = Depends(require_section(["w_list", "products"])),
):
    """Every order this customer placed, flattened to line items and joined to
    refunds — what the popup's Order Details tab reads.

    Separate from `/orders`, which stays exactly as it was: that endpoint hands
    back the raw stored shape and has other callers. This one is a view, and a
    view is allowed to change without breaking them.
    """
    from services.customer_master_service import (
        _parse_top_orders,
        _lookup_customer_product_style,
    )
    from database import get_db

    name = customer_name.strip()
    _ensure_schema_once()
    with get_db() as conn:
        rows = _customer_history_rows(conn, name, customer_ids)
    revision = hashlib.sha256(json.dumps([name, [
        (row["id"], row["synced_at"], row["shopify_top_orders"]) for row in rows
    ]], ensure_ascii=False).encode()).hexdigest()
    cache_key = f"customer_master:order_details:v2:{revision}"
    cached = cache_get(cache_key)
    if cached:
        return cached

    # Style numbers, resolved ONCE per distinct product instead of once per
    # line. `_lookup_customer_product_style` opens a fresh SQLite connection on
    # every call and can run three queries including a title LIKE, so the
    # shared helper `_attach_style_numbers_to_top_orders` costs one connection
    # per line item — a customer here has 190 lines across 9 orders, which is
    # ~190 connections and ~570 queries for a single popup, and it is the whole
    # reason this tab was slow. Real order histories repeat the same product
    # heavily (the same dress in several sizes, reorders of a favourite), so
    # memoising on the identity the lookup actually uses collapses most of that
    # work. Done here rather than in the service because the service is shared
    # with `/orders` and is not in this task's scope.
    style_cache: dict[tuple, str | None] = {}

    def _prime_styles(rows_by_store: dict[str, list[dict]]) -> None:
        """Resolve every line's style number for the whole popup, in a handful
        of queries, and seed the per-identity cache with the answers.

        MEASURED: doing this a product at a time cost **9.9 of this request's
        10.2 seconds** on Rifi Sachdev — 103 distinct products, each opening its
        own SQLite connection and, on a miss, re-scanning the product table with
        its own `title LIKE`. Batched, that becomes one connection and a handful
        of statements per store."""
        from services.customer_master_service import resolve_styles_bulk

        for store_value, items in rows_by_store.items():
            try:
                answers = resolve_styles_bulk(store_value, items)
            except Exception as exc:  # noqa: BLE001 - a style is decoration
                log.warning("[CustomerMaster] bulk style prime failed for %s: %s", store_value, exc)
                continue
            for product in items:
                style_cache[_style_key(store_value, product)] = answers.get(id(product))

    def _style_key(store: str | None, product: dict) -> tuple:
        return (
            str(store or ""),
            str(product.get("product_id") or ""),
            str(product.get("sku") or ""),
            str(product.get("title") or ""),
        )

    def _style_for(store: str | None, product: dict) -> str | None:
        key = _style_key(store, product)
        if key not in style_cache:
            try:
                style_cache[key] = _lookup_customer_product_style(store, product)
            except Exception as exc:  # noqa: BLE001 - a style is decoration, not the payload
                log.warning("[CustomerMaster] style lookup failed: %s", exc)
                style_cache[key] = None
        return style_cache[key]

    def _resolve_image(product: dict, style_value, store_value) -> str | None:
        """Image, in order of trust: what the order stored, the product row,
        then the style's own photo, then a title match. Anything is better than
        an empty square, and all three fallbacks point at the same garment."""
        direct = str(product.get("image_url") or "").strip()
        if direct:
            return direct
        from_product = image_by_product.get(str(product.get("product_id") or ""))
        if from_product:
            return from_product
        by_style, by_title = _store_image_maps(store_value)
        if style_value:
            hit = by_style.get(str(style_value).strip().upper())
            if hit:
                return hit
        hit = by_title.get(_clean_lookup_text(product.get("title")))
        return hit or None

    raw_orders: list[dict] = []
    # Two passes on purpose: gather every line first so the styles can be
    # resolved in bulk, then assign. Resolving inside the walk is what made this
    # endpoint take ten seconds for a customer with a long history.
    parsed_by_store: dict[str, list[dict]] = {}
    for row in rows:
        for order in _parse_top_orders(row["shopify_top_orders"]):
            if not isinstance(order, dict):
                continue
            order.setdefault("store", row["store"])
            bucket = parsed_by_store.setdefault(str(row["store"] or ""), [])
            bucket.extend(p for p in (order.get("products") or []) if isinstance(p, dict))
            raw_orders.append(order)
    _prime_styles(parsed_by_store)
    for order in raw_orders:
        store_value = str(order.get("store") or "")
        for product in order.get("products") or []:
            if isinstance(product, dict):
                product["style_number"] = _style_for(store_value, product)

    refunds, matched_any = _refund_rows_for_orders(
        [str(o.get("order_name") or "") for o in raw_orders]
    )

    # Backfill what Shopify did not send: exact variant SKU/colour/size, and a
    # product image. Two batched queries per store, never per line.
    variants_needed: dict[str, set[str]] = {}
    images_needed: dict[str, set[str]] = {}
    for raw in raw_orders:
        store_key = str(raw.get("store") or "")
        for product in raw.get("products") or []:
            if not isinstance(product, dict):
                continue
            vid = str(product.get("variant_id") or "").strip()
            if vid and not str(product.get("sku") or "").strip():
                variants_needed.setdefault(store_key, set()).add(vid)
            pid = str(product.get("product_id") or "").strip()
            if pid and not str(product.get("image_url") or "").strip():
                images_needed.setdefault(store_key, set()).add(pid)

    variant_info: dict[str, dict] = {}
    image_by_product: dict[str, str] = {}
    style_pattern_by_product: dict[str, str] = {}
    # Product ids are needed for the SKU pattern too, not only for images.
    pattern_ids: dict[str, set[str]] = {}
    for raw in raw_orders:
        store_key = str(raw.get("store") or "")
        for product in raw.get("products") or []:
            if isinstance(product, dict) and not str(product.get("sku") or "").strip():
                pid = str(product.get("product_id") or "").strip()
                if pid:
                    pattern_ids.setdefault(store_key, set()).add(pid)

    for store_key in set(variants_needed) | set(images_needed) | set(pattern_ids):
        found_variants, found_images, found_patterns = _variant_details(
            store_key,
            variants_needed.get(store_key, set()),
            images_needed.get(store_key, set()) | pattern_ids.get(store_key, set()),
        )
        variant_info.update(found_variants)
        image_by_product.update(found_images)
        style_pattern_by_product.update(found_patterns)

    orders: list[CustomerOrderDetail] = []
    color_units: dict[str, int] = {}
    size_units: dict[str, int] = {}
    styles: set[str] = set()
    skus: set[str] = set()

    for raw in raw_orders:
        order_key = _norm_order_name(raw.get("order_name"))
        order_store = str(raw.get("store") or "").strip().upper()

        def _refund_for(title: str) -> dict:
            """This order's refund bucket for a product title, preferring an
            exact store match and falling back to pre-migration rows that
            carry no store."""
            title_key = _norm_title(title)
            return (
                refunds.get((order_store, order_key, title_key))
                or (refunds.get(("", order_key, title_key)) if not raw.get("revenue_basis") else None)
                or {}
            )

        products = [p for p in (raw.get("products") or []) if isinstance(p, dict)]

        # A refund bucket is keyed by product TITLE, because that is the only
        # identifier `shopify_refunds` stores — and one order can legitimately
        # contain the same title twice (the same dress in two sizes). Handing
        # each of those lines the bucket's full amount double-counts the
        # refund: a real order here reported $9,978.60 refunded against a
        # $5,523.10 total. So the bucket is shared out across the lines that
        # claim it, weighted by what each line actually cost, and the parts sum
        # back to exactly the bucket.
        claim_weight: dict[str, float] = {}
        for product in products:
            key = _norm_title(product.get("title"))
            if not _refund_for(str(product.get("title") or "")):
                continue
            weight = float(product.get("price") or 0) * max(int(product.get("quantity") or 0), 1)
            claim_weight[key] = claim_weight.get(key, 0.0) + max(weight, 0.0)

        lines: list[CustomerOrderLine] = []
        units = 0
        order_refunded = 0.0

        for product in products:
            quantity = int(product.get("quantity") or 0)
            unit_price = float(product.get("price") or 0)
            title = str(product.get("title") or "")
            color, size = _split_variant_title(product.get("variant_title"), title)
            # The catalogue's own normalised colour/size beat a parsed title.
            variant = variant_info.get(str(product.get("variant_id") or "")) or {}
            color = variant.get("color") or color
            size = variant.get("size") or size

            style = product.get("style_number") or variant.get("style_number") or None

            # SKU, in order of trust: what Shopify sent, then the exact variant
            # row, then a reconstruction from the store's proven pattern.
            #
            # The third tier exists because `product_variants` holds only the
            # ACTIVE catalogue — style 1249 has no WDO variant rows at all — so
            # for discontinued products no lookup can succeed. The pattern is
            # not guesswork: the product's own SKU shows this store builds
            # `<style>-<colour>-<size>`, and this line's colour and size are
            # known. It is still a reconstruction, so it is flagged
            # `sku_derived` and rendered differently rather than passed off as
            # confirmed. Measured lift on previously-blank lines: WDO 23%->38%,
            # IA 28%->40%, KOS 78%->82%.
            resolved_sku = str(product.get("sku") or "").strip() or variant.get("sku", "")
            sku_is_derived = False
            if not resolved_sku and color and size:
                # Prefer this product's own proven prefix; fall back to the
                # style number already resolved for the row. The style is what
                # the UI is ALREADY showing, so if it is good enough to print
                # as the style it is good enough to build the SKU from.
                style_prefix = (
                    style_pattern_by_product.get(str(product.get("product_id") or ""))
                    or (str(style) if style and _store_uses_style_colour_size(raw.get("store")) else None)
                )
                if style_prefix:
                    resolved_sku = f"{style_prefix}-{color}-{size}"
                    sku_is_derived = True
            title_key = _norm_title(title)
            refund = _refund_for(title)
            bucket_amount = float(refund.get("amount") or 0)
            total_weight = claim_weight.get(title_key, 0.0)
            line_weight = unit_price * max(quantity, 1)
            if bucket_amount <= 0:
                refunded_amount = 0.0
            elif total_weight > 0:
                refunded_amount = bucket_amount * (line_weight / total_weight)
            else:
                # Zero-priced lines still share the refund, just evenly.
                sharers = sum(1 for q in products if _norm_title(q.get("title")) == title_key) or 1
                refunded_amount = bucket_amount / sharers
            order_refunded += refunded_amount
            units += quantity

            if color:
                color_units[color] = color_units.get(color, 0) + max(quantity, 1)
            if size:
                size_units[size] = size_units.get(size, 0) + max(quantity, 1)
            sku_value = str(product.get("sku") or "").strip()
            if sku_value:
                skus.add(sku_value)
            if style:
                styles.add(str(style))

            lines.append(
                CustomerOrderLine(
                    sku=resolved_sku,
                    sku_derived=sku_is_derived,
                    title=title,
                    style_number=str(style) if style else None,
                    color=color,
                    size=size,
                    variant_title=str(product.get("variant_title") or ""),
                    quantity=quantity,
                    unit_price=round(unit_price, 2),
                    product_deleted=bool(product.get("product_deleted")),
                    is_charge=bool(product.get("is_charge")),
                    paid_unit_price=(
                        round(float(product["paid_price"]), 2)
                        if product.get("paid_price") else None
                    ),
                    original_unit_price=(
                        round(float(product["original_price"]), 2)
                        if product.get("original_price") else None
                    ),
                    # The line's real cost to the customer, which the stored
                    # blob does not carry — it holds the UNIT price only, so a
                    # quantity of three read as one order line's value is a
                    # threefold understatement.
                    line_total=round(unit_price * max(quantity, 0), 2),
                    image_url=_resolve_image(product, style, raw.get("store")),
                    product_id=str(product.get("product_id")) if product.get("product_id") else None,
                    variant_id=str(product.get("variant_id")) if product.get("variant_id") else None,
                    refunded=refunded_amount > 0,
                    refunded_amount=round(refunded_amount, 2),
                    refund_reason=refund.get("reason") or None,
                    refund_date=refund.get("date") or None,
                )
            )

        order_total = float(raw.get("revenue") or 0)
        net_total = order_total - order_refunded
        if raw.get("revenue_basis") == "net_payment":
            # The canonical importer already stores netPaymentSet. Refund
            # line enrichment may explain it, but cannot deduct it again.
            net_total = order_total
            if raw.get("refunded_amount") is not None:
                order_refunded = float(raw["refunded_amount"])
            elif raw.get("gross_received") is not None:
                order_refunded = max(0, float(raw["gross_received"]) - net_total)
            order_total = float(raw["gross_received"]) if raw.get("gross_received") is not None else net_total + order_refunded
        financial_status = str(raw.get("financial_status") or "")
        orders.append(
            CustomerOrderDetail(
                order_name=str(raw.get("order_name") or ""),
                store=raw.get("store"),
                created_at=str(raw.get("created_at") or "")[:10],
                currency=str(raw.get("currency") or "USD"),
                financial_status=financial_status,
                order_total=round(order_total, 2),
                items_count=len(lines),
                units_count=units,
                refunded_amount=round(order_refunded, 2),
                net_total=round(net_total, 2),
                needs_fx=bool(raw.get("needs_fx")),
                return_status=_return_status(financial_status, order_refunded, order_total),
                lines=lines,
            )
        )

    # Newest first. The stored blob is sorted by revenue, which is the right
    # order for a "top orders" cell and the wrong one for a history a person
    # reads down.
    # Explain every order that claims a return but carries no figures.
    _today = _dt.date.today()
    for order in orders:
        if order.return_status == "none" or order.refunded_amount > 0:
            continue
        age_days: int | None = None
        try:
            age_days = (_today - _dt.date.fromisoformat(order.created_at)).days
        except (ValueError, TypeError):
            age_days = None
        if age_days is not None and age_days > _REFUND_SYNC_ROUTINE_DAYS:
            order.return_detail = (
                f"Shopify marks this order {order.financial_status.replace('_', ' ')}, and it is "
                f"{age_days:,} days old. The routine refund sync only reaches back "
                f"{_REFUND_SYNC_ROUTINE_DAYS} days, so its per-item amounts and reasons have not been "
                "fetched yet — a refund backfill covering this date range will bring them in."
            )
        else:
            order.return_detail = (
                f"Shopify marks this order {order.financial_status.replace('_', ' ')}. "
                "Per-item amounts and reasons appear after the next refund sync."
            )

    orders.sort(key=lambda o: (o.created_at or "", o.order_name), reverse=True)

    # The view exposes calendar dates; the canonical blob retains source ISO
    # timestamps, including their timezone, for metrics and reconciliation.
    today = _dt.date.today()

    def _days_ago(value: str) -> int | None:
        try:
            return (today - _dt.date.fromisoformat(value)).days
        except (ValueError, TypeError):
            return None

    for position, order in enumerate(orders, start=1):
        order.sequence = len(orders) - position + 1
        order.days_since_order = _days_ago(order.created_at)

    # ── What they buy most ───────────────────────────────────────
    # Keyed on the VARIANT (sku when known, else style+colour+size), so the
    # same dress in two sizes counts as two things — which is the point of the
    # question. Falling back to the title keeps unidentifiable lines out of one
    # giant "unknown" bucket.
    favourites: dict[str, dict] = {}
    color_units: dict[str, int] = dict(color_units)
    size_totals: dict[str, int] = dict(size_units)
    for order in orders:
        for line in order.lines:
            key = line.sku or "|".join(
                filter(None, [line.style_number or line.title, line.color or "", line.size or ""])
            )
            if not key:
                continue
            entry = favourites.setdefault(key, {
                "sku": line.sku, "style_number": line.style_number, "title": line.title,
                "color": line.color, "size": line.size, "image_url": line.image_url,
                "units": 0, "orders": 0, "total_spent": 0.0, "last_ordered": None,
            })
            entry["units"] += line.quantity
            entry["orders"] += 1
            entry["total_spent"] += line.line_total
            if not entry["image_url"] and line.image_url:
                entry["image_url"] = line.image_url
            if order.created_at and (not entry["last_ordered"] or order.created_at > entry["last_ordered"]):
                entry["last_ordered"] = order.created_at

    top_items = [
        CustomerFavouriteItem(**{**entry, "total_spent": round(entry["total_spent"], 2)})
        for entry in sorted(favourites.values(), key=lambda e: (e["units"], e["total_spent"]), reverse=True)[:5]
    ]
    top_sizes = [
        {"value": size, "units": units}
        for size, units in sorted(size_totals.items(), key=lambda kv: kv[1], reverse=True)[:4]
    ]
    top_colors = [
        {"value": color, "units": units}
        for color, units in sorted(color_units.items(), key=lambda kv: kv[1], reverse=True)[:4]
    ]

    dates = sorted([o.created_at for o in orders if o.created_at])
    gross = sum(o.order_total for o in orders)
    refunded_total = sum(o.refunded_amount for o in orders)
    returned = sum(1 for o in orders if o.return_status != "none")

    summary = CustomerOrderDetailsSummary(
        orders_count=len(orders),
        units_count=sum(o.units_count for o in orders),
        gross_paid=round(gross, 2),
        refunded_amount=round(refunded_total, 2),
        net_paid=round(sum(order.net_total for order in orders if not order.needs_fx), 2),
        has_unconverted_orders=any(order.needs_fx for order in orders),
        returned_orders=returned,
        return_rate=round((returned / len(orders)) * 100, 1) if orders else 0.0,
        currency=orders[0].currency if orders else "USD",
        first_order_date=dates[0] if dates else None,
        last_order_date=dates[-1] if dates else None,
        avg_order_value=round(gross / len(orders), 2) if orders else 0.0,
        top_color=max(color_units, key=lambda k: color_units[k]) if color_units else None,
        top_size=max(size_units, key=lambda k: size_units[k]) if size_units else None,
        distinct_styles=len(styles),
        distinct_skus=len(skus),
        lifetime_days=(
            (_dt.date.fromisoformat(dates[-1]) - _dt.date.fromisoformat(dates[0])).days
            if len(dates) >= 2 else 0 if dates else None
        ),
        days_since_last_order=_days_ago(dates[-1]) if dates else None,
        top_items=top_items,
        top_sizes=top_sizes,
        top_colors=top_colors,
        avg_days_between_orders=(
            round(
                (_dt.date.fromisoformat(dates[-1]) - _dt.date.fromisoformat(dates[0])).days
                / (len(dates) - 1)
            )
            if len(dates) >= 2 else None
        ),
    )

    # One in-memory lookup per distinct style, off a prebuilt index — no I/O on
    # this path. See `services/style_stock.py` for why it is an index and not a
    # query. A failure here must not cost the reader their order history, so the
    # sheet simply renders without stock rather than the popup failing to open.
    try:
        from services import style_stock

        stock_by_style = {
            key: StyleStockEntry(**entry)
            for key, entry in style_stock.for_styles(
                line.style_number for order in orders for line in order.lines
            ).items()
        }
    except Exception as exc:
        log.warning("[CustomerMaster] style stock unavailable: %s", exc)
        stock_by_style = {}

    payload = CustomerOrderDetailsResponse(
        customer_name=name,
        summary=summary,
        orders=orders,
        stock_by_style=stock_by_style,
        refunds_matched_by_title=matched_any,
    )
    # Short TTL: this is a read-heavy popup view over data a background sync
    # rewrites, so it must go stale on its own rather than needing invalidation
    # from every writer that touches an order.
    cache_set(cache_key, payload.model_dump(), ttl=300)
    return payload


def _customer_edit_rows(
    conn: sqlite3.Connection, customer_name: str, customer_ids: list[int] | None,
) -> list[sqlite3.Row]:
    """Resolve an explicit selection; legacy name-only edits must be unique.

    Validate the entire selection before writing any row. IDs are stable across
    syncs, and the supplied name protects against a stale or mismatched form.
    """
    # Avoid loading order-history blobs merely to edit a profile field.
    columns = """id, customer_name, customer_company, customer_email, customer_phone,
        customer_address, customer_country, customer_company_override,
        customer_email_override, customer_phone_override, customer_address_override,
        customer_country_override, customer_company_override_auto, customer_links"""
    if customer_ids is not None:
        ids = list(dict.fromkeys(customer_ids))
        if not ids or len(ids) > 100 or any(value <= 0 for value in ids):
            raise HTTPException(status_code=400, detail="Select between 1 and 100 valid customer IDs")
        placeholders = ",".join("?" for _ in ids)
        rows = conn.execute(
            f"SELECT {columns} FROM customer_master WHERE id IN ({placeholders})", ids,
        ).fetchall()
        if len(rows) != len(ids):
            raise HTTPException(status_code=404, detail="One or more selected customers no longer exist")
        name_key = customer_name.strip().casefold()
        if any(str(row["customer_name"] or "").strip().casefold() != name_key for row in rows):
            raise HTTPException(status_code=409, detail="Customer selection changed; reopen the details")
        return rows

    rows = conn.execute(
        f"SELECT {columns} FROM customer_master WHERE lower(trim(customer_name)) = lower(trim(?)) LIMIT 2",
        (customer_name,),
    ).fetchall()
    if not rows:
        raise HTTPException(status_code=404, detail="Customer not found")
    if len(rows) != 1:
        raise HTTPException(status_code=409, detail="Customer name is ambiguous; supply customer_ids")
    return rows


@router.put("/details", response_model=CustomerDetailsSaveResult)
def update_customer_details(
    data: CustomerDetailsUpdate,
    user: dict = Depends(require_customer_details_edit),
):
    customer_name = data.customer_name.strip()
    if not customer_name:
        raise HTTPException(status_code=400, detail="customer_name is required")

    # Omitted fields are untouched. Empty or source-equal values clear an
    # override; an unchanged automatic value retains ownership unless the
    # source has caught up. Source columns are never edited by this route.
    overridable = {
        "customer_company": "customer_company_override",
        "customer_email": "customer_email_override",
        "customer_phone": "customer_phone_override",
        "customer_address": "customer_address_override",
        "customer_country": "customer_country_override",
    }
    sent = data.model_fields_set
    if not (sent & {*overridable, "customer_since_override"}):
        raise HTTPException(status_code=400, detail="No editable fields supplied")

    from services.customer_master_service import _ensure_table
    _ensure_table()
    from database import background_sync_context, get_db
    with background_sync_context(), get_db() as conn:
        rows = _customer_edit_rows(conn, customer_name, data.customer_ids)

        # Per row, because a customer in several stores is several rows and
        # each carries its own synced values.
        for row in rows:
            updates: list[str] = []
            params: list[object] = []
            for synced_column, override_column in overridable.items():
                if synced_column not in sent:
                    continue
                value = (getattr(data, synced_column) or "").strip()
                current = (row[override_column] or "").strip()
                if value and value == current and value != (row[synced_column] or "").strip():
                    continue                              # unchanged: keep it, and who set it
                keep = value if value and value != (row[synced_column] or "").strip() else None
                updates.append(f"{override_column} = ?")
                params.append(keep)
                if synced_column == "customer_company":
                    updates.append("customer_company_override_auto = 0")   # a person decided
            if "customer_since_override" in sent:
                since = (data.customer_since_override or "").strip()
                # A cleared override is NULL, so the read path's COALESCE falls
                # back to the synced first-order date instead of a blank.
                updates.append("customer_since_override = ?")
                params.append(since or None)
            if updates:
                conn.execute(
                    f"UPDATE customer_master SET {', '.join(updates)} WHERE id = ?",
                    [*params, row["id"]],
                )
        conn.commit()

    from services.customer_master_service import invalidate_customer_master_cache
    invalidate_customer_master_cache()
    return {"success": True, "updated": len(rows)}


@router.put("/links", response_model=CustomerLinksSaveResult)
def update_customer_links(
    data: CustomerLinksUpdate,
    user: dict = Depends(require_customer_details_edit),
):
    customer_name = data.customer_name.strip()
    if not customer_name:
        raise HTTPException(status_code=400, detail="customer_name is required")

    from services.customer_master_service import _ensure_table, invalidate_customer_master_cache
    from database import background_sync_context, get_db

    _ensure_table()
    link_fields = (
        "second_email", "second_phone", "instagram_link", "website_link",
        "facebook_link", "tiktok_link", "other_link", "other_address", "notes",
    )
    saved = {}
    with background_sync_context(), get_db() as conn:
        rows = _customer_edit_rows(conn, customer_name, data.customer_ids)
        for row in rows:
            try:
                payload = json.loads(row["customer_links"] or "{}")
            except (TypeError, ValueError):
                payload = {}
            if not isinstance(payload, dict):
                payload = {}
            # Preserve each selected row's omitted fields independently.
            for field in link_fields:
                if field in data.model_fields_set:
                    payload[field] = (getattr(data, field) or "").strip()
            if data.custom_fields is not None:
                payload["custom_fields"] = [
                    {"label": field.label.strip(), "value": field.value.strip()}
                    for field in data.custom_fields if field.label.strip()
                ]
            if data.extra_details is not None:
                payload["extra_details"] = {
                    key.strip(): value.strip()
                    for key, value in data.extra_details.items()
                    if key.strip() and value.strip()
                }
            conn.execute(
                "UPDATE customer_master SET customer_links = ? WHERE id = ?",
                (json.dumps(payload, ensure_ascii=False), row["id"]),
            )
            saved[row["id"]] = payload

    invalidate_customer_master_cache()
    return {"success": True, "updated": len(rows), "customer_links": saved[rows[0]["id"]]}


@router.put("/notes")
def update_customer_notes(
    data: CustomerNotesUpdate,
    user: dict = Depends(require_section(["w_list", "products"], need_edit=True))
):
    if data.communication_preference is not None or data.communication_notes is not None:
        from auth import check_section_access
        has_perm = check_section_access(user, "w_list", need_sub_edit_notes=True) or check_section_access(user, "products", need_sub_edit_notes=True)
        if not has_perm:
            raise HTTPException(status_code=403, detail="Insufficient permission to edit Communication Preferences")

    updates = []
    params = []
    if data.manager_notes is not None:
        updates.append("manager_notes = ?")
        params.append(data.manager_notes)
    if data.agent_notes is not None:
        updates.append("agent_notes = ?")
        params.append(data.agent_notes)
    if data.communication_preference is not None:
        updates.append("communication_preference = ?")
        params.append(data.communication_preference.strip())
    if data.communication_notes is not None:
        updates.append("communication_notes = ?")
        params.append(data.communication_notes)
        
    if not updates:
        return {"success": True, "message": "No notes provided"}
        
    params.append(data.customer_name.strip())
    
    from services.customer_master_service import _ensure_table
    _ensure_table()
    from database import get_db
    with get_db(write=True) as conn:
        conn.execute(f"""
            UPDATE customer_master
            SET {", ".join(updates)}
            WHERE lower(trim(customer_name)) = lower(trim(?))
        """, params)
        conn.commit()
    from services.customer_master_service import invalidate_customer_master_cache
    invalidate_customer_master_cache()
    return {"success": True}


class CustomerPrivateNoteUpsert(BaseModel):
    customer_key: str
    note: str = ""


@router.get("/private-notes")
def list_private_notes(user: dict = Depends(require_section(["w_list", "products"]))):
    from database import get_db
    user_id = int(user["id"])
    with get_db() as conn:
        rows = conn.execute(
            "SELECT customer_key, note, updated_at, updated_by FROM customer_private_notes WHERE user_id = ?",
            (user_id,),
        ).fetchall()
    return {r["customer_key"]: dict(r) for r in rows}


@router.put("/private-notes")
def upsert_private_note(
    data: CustomerPrivateNoteUpsert,
    user: dict = Depends(require_section(["w_list", "products"], need_edit=True)),
):
    from database import get_db
    user_id = int(user["id"])
    key = data.customer_key.strip()
    if not key:
        raise HTTPException(status_code=400, detail="customer_key is required")
    updated_by = user.get("email") or user.get("username") or user.get("name") or str(user_id)
    with get_db(write=True) as conn:
        conn.execute(
            """
            INSERT INTO customer_private_notes (customer_key, user_id, note, updated_at, updated_by)
            VALUES (?, ?, ?, datetime('now'), ?)
            ON CONFLICT(customer_key, user_id) DO UPDATE SET
                note=excluded.note, updated_at=datetime('now'), updated_by=excluded.updated_by
            """,
            (key, user_id, data.note, updated_by),
        )
        conn.commit()
    return {"success": True}


# ── Reach Outs ────────────────────────────────────────────────────────────
# The W-List customer popup's "Reach Outs" tab. Unlike private notes these are
# TEAM-SHARED: several members log outreach against the same customer, so the
# rows are keyed by customer only and every reader sees all of them.

REACH_OUT_CHANNELS = set(reach_out_service.CHANNELS)


def _channel_key(label: str) -> str:
    """`Text Message` -> `text_message`. The stored key, so a channel renamed
    for display never orphans the rows already recorded against it."""
    return re.sub(r"[^a-z0-9]+", "_", label.strip().lower()).strip("_")


class ReachOutChannelCreate(BaseModel):
    label: str


class ReachOutOutcomeCreate(BaseModel):
    label: str


@router.get("/reach-out-outcomes")
def list_reach_out_outcomes(user: dict = Depends(require_section(["w_list", "products", "ads"]))):
    """Current outcomes; defaults are seeded at startup, never by a read request."""
    from database import get_db
    with get_db() as conn:
        rows = conn.execute(
            "SELECT key, label, created_by FROM customer_reach_out_outcomes ORDER BY id"
        ).fetchall()
    # `system` marks the four this install was seeded with. They can be RENAMED
    # like any other, but not deleted: they are the vocabulary every reach out
    # ever logged was recorded against, and emptying the list entirely would
    # leave the form with nothing to pick.
    result = {"outcomes": [
        {"key": r["key"], "label": r["label"], "system": (r["created_by"] or "") == "system"}
        for r in rows
    ]}
    return result


@router.post("/reach-out-outcomes")
def add_reach_out_outcome(
    data: ReachOutOutcomeCreate,
    user: dict = Depends(require_section(["w_list", "products", "ads"], need_edit=True)),
):
    label = " ".join((data.label or "").split())
    if not label:
        raise HTTPException(status_code=400, detail="label is required")
    if len(label) > 40:
        raise HTTPException(status_code=400, detail="label is too long (max 40 characters)")
    key = _channel_key(label)
    if not key:
        raise HTTPException(status_code=400, detail="label must contain a letter or number")
    created_by = user.get("email") or user.get("username") or user.get("name") or str(user.get("id"))
    from database import get_db
    with get_db(write=True) as conn:
        conn.execute(
            "INSERT OR IGNORE INTO customer_reach_out_outcomes (key, label, created_at, created_by) "
            "VALUES (?, ?, datetime('now'), ?)",
            (key, label, created_by),
        )
        conn.commit()
        row = conn.execute(
            "SELECT key, label FROM customer_reach_out_outcomes WHERE key = ?", (key,)
        ).fetchone()
    cache_delete("customer_master:reach_out_outcomes")
    return {"success": True, "key": key, "label": row["label"] if row else label}


@router.put("/reach-out-outcomes/{outcome_key}")
def rename_reach_out_outcome(
    outcome_key: str,
    data: ReachOutOutcomeCreate,
    user: dict = Depends(require_section(["w_list", "products", "ads"], need_edit=True)),
):
    """Rename any outcome, seeded or hand-added.

    ONLY the label changes. The key is what every logged reach out stores, so
    renaming "Sent Info" to "Info Sent" must re-label the history rather than
    orphan it — which is exactly what changing the key would do.
    """
    label = " ".join((data.label or "").split())
    if not label:
        raise HTTPException(status_code=400, detail="label is required")
    if len(label) > 40:
        raise HTTPException(status_code=400, detail="label is too long (max 40 characters)")
    key = (outcome_key or "").strip().lower()
    from database import get_db
    with get_db(write=True) as conn:
        cur = conn.execute(
            "UPDATE customer_reach_out_outcomes SET label = ? WHERE key = ?", (label, key)
        )
        conn.commit()
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="Outcome not found")
    cache_delete("customer_master:reach_out_outcomes")
    return {"success": True, "key": key, "label": label}


@router.delete("/reach-out-outcomes/{outcome_key}")
def delete_reach_out_outcome(
    outcome_key: str,
    user: dict = Depends(require_admin),
):
    """Remove any outcome, seeded or hand-added — they are all just rows.

    Reach outs already logged against it keep their stored key, the same trade
    the assignee delete makes: the row records what happened, and rewriting
    history to tidy a dropdown would be the wrong way round. The client keeps a
    label for retired keys so those rows still read correctly.
    """
    key = (outcome_key or "").strip().lower()
    from database import get_db
    with get_db(write=True) as conn:
        seeded = conn.execute(
            "SELECT 1 FROM customer_reach_out_outcomes WHERE key = ? AND created_by = 'system'",
            (key,),
        ).fetchone()
        if seeded:
            raise HTTPException(
                status_code=400,
                detail="Standard outcomes can be renamed but not deleted",
            )
        doomed = conn.execute(
            "SELECT key, label, created_by FROM customer_reach_out_outcomes WHERE key = ?", (key,)
        ).fetchone()
        cur = conn.execute("DELETE FROM customer_reach_out_outcomes WHERE key = ?", (key,))
        conn.commit()
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="Outcome not found")
    cache_delete("customer_master:reach_out_outcomes")
    from routes.recycle_bin import record_deletion
    record_deletion(user, "outcome", key, f"Outcome \"{doomed['label'] if doomed else key}\"",
                    dict(doomed) if doomed else {"key": key}, surface="Reach Outs")
    return {"success": True}


@router.get("/reach-out-channels")
def list_reach_out_channels(user: dict = Depends(require_section(["w_list", "products", "ads"]))):
    """Channels added by hand. The five built-in ones live in the client, which
    also owns their icons and colours, so only the extras travel."""
    from database import get_db
    with get_db() as conn:
        rows = conn.execute(
            "SELECT key, label FROM customer_reach_out_channels ORDER BY label COLLATE NOCASE"
        ).fetchall()
    result = {"channels": [{"key": r["key"], "label": r["label"]} for r in rows]}
    return result


@router.post("/reach-out-channels")
def add_reach_out_channel(
    data: ReachOutChannelCreate,
    user: dict = Depends(require_section(["w_list", "products", "ads"], need_edit=True)),
):
    label = " ".join((data.label or "").split())
    if not label:
        raise HTTPException(status_code=400, detail="label is required")
    if len(label) > 40:
        raise HTTPException(status_code=400, detail="label is too long (max 40 characters)")
    key = _channel_key(label)
    if not key:
        raise HTTPException(status_code=400, detail="label must contain a letter or number")
    if key in REACH_OUT_CHANNELS:
        # Already built in — hand back the existing key rather than duplicating it.
        return {"success": True, "key": key, "label": label}
    created_by = user.get("email") or user.get("username") or user.get("name") or str(user.get("id"))
    from database import get_db
    with get_db(write=True) as conn:
        conn.execute(
            "INSERT OR IGNORE INTO customer_reach_out_channels (key, label, created_at, created_by) "
            "VALUES (?, ?, datetime('now'), ?)",
            (key, label, created_by),
        )
        conn.commit()
        row = conn.execute(
            "SELECT key, label FROM customer_reach_out_channels WHERE key = ?", (key,)
        ).fetchone()
    cache_delete("customer_master:reach_out_channels")
    return {"success": True, "key": key, "label": row["label"] if row else label}


@router.delete("/reach-out-assignees")
def delete_reach_out_assignee(
    name: str = Query(..., description="The hand-added name to remove"),
    user: dict = Depends(require_admin),
):
    """Remove a name that was added by hand.

    Only touches `customer_reach_out_assignees` — a real `users_data` employee
    is never reachable from here, so a mistyped entry can be cleaned up without
    any risk of removing a colleague from the roster. Reach outs already logged
    against the name keep it: they record who did the work, and rewriting
    history to tidy a dropdown would be the wrong trade.
    """
    key = " ".join((name or "").split()).lower()
    if not key:
        raise HTTPException(status_code=400, detail="name is required")
    from database import get_db
    with get_db(write=True) as conn:
        doomed = conn.execute(
            "SELECT name, name_key FROM customer_reach_out_assignees WHERE name_key = ?", (key,)
        ).fetchone()
        cur = conn.execute("DELETE FROM customer_reach_out_assignees WHERE name_key = ?", (key,))
        conn.commit()
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="That name is not a custom entry")
    cache_delete("customer_master:reach_out_team_members")
    from routes.recycle_bin import record_deletion
    record_deletion(user, "assignee", key, f"Assignee \"{doomed['name'] if doomed else key}\"",
                    dict(doomed) if doomed else {"name_key": key}, surface="Reach Outs")
    return {"success": True}


@router.delete("/reach-out-channels/{channel_key}")
def delete_reach_out_channel(
    channel_key: str,
    user: dict = Depends(require_admin),
):
    """Remove a hand-added channel. The five built-in ones are not removable."""
    key = (channel_key or "").strip().lower()
    if key in REACH_OUT_CHANNELS:
        raise HTTPException(status_code=400, detail="Built-in channels cannot be removed")
    from database import get_db
    with get_db(write=True) as conn:
        doomed = conn.execute(
            "SELECT key, label FROM customer_reach_out_channels WHERE key = ?", (key,)
        ).fetchone()
        cur = conn.execute("DELETE FROM customer_reach_out_channels WHERE key = ?", (key,))
        conn.commit()
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="Channel not found")
    cache_delete("customer_master:reach_out_channels")
    from routes.recycle_bin import record_deletion
    record_deletion(user, "channel", key, f"Channel \"{doomed['label'] if doomed else key}\"",
                    dict(doomed) if doomed else {"key": key}, surface="Reach Outs")
    return {"success": True}


class ReachOutAssigneeCreate(BaseModel):
    name: str


@router.post("/reach-out-assignees")
def add_reach_out_assignee(
    data: ReachOutAssigneeCreate,
    user: dict = Depends(require_admin),
):
    """Add a name to the Reach Outs "Assigned" dropdown.

    For people who are not rows in `users_data` — a freelancer, an agency
    contact, a colleague without a login yet. Idempotent: re-adding an existing
    name (in any casing) returns the stored spelling rather than erroring, so a
    race between two people adding the same name cannot fail either of them.
    """
    name = " ".join((data.name or "").split())
    if not name:
        raise HTTPException(status_code=400, detail="name is required")
    if len(name) > 80:
        raise HTTPException(status_code=400, detail="name is too long (max 80 characters)")
    created_by = user.get("email") or user.get("username") or user.get("name") or str(user.get("id"))
    from database import get_db
    with get_db(write=True) as conn:
        conn.execute(
            "INSERT OR IGNORE INTO customer_reach_out_assignees (name, name_key, created_at, created_by) "
            "VALUES (?, ?, datetime('now'), ?)",
            (name, name.lower(), created_by),
        )
        conn.commit()
        row = conn.execute(
            "SELECT name FROM customer_reach_out_assignees WHERE name_key = ?", (name.lower(),)
        ).fetchone()
    cache_delete("customer_master:reach_out_team_members")
    return {"success": True, "name": row["name"] if row else name}


@router.get("/team-members")
def list_team_members(user: dict = Depends(require_section(["w_list", "products", "ads"]))):
    """Active employees, for the Reach Outs "Assigned" dropdown.

    The app's existing roster call is `admin.users.list()`, which is
    `require_admin`-gated and silently yields [] to everyone else — so a normal
    agent would face an empty dropdown. This returns names only (no email, no
    role, no department), which is all the dropdown needs and nothing an
    ordinary W-List user should not already see on shared work orders.
    """

    from database import get_user_db
    with get_user_db() as conn:
        # Employees only. Admin logins are operator accounts, not people who
        # reach out to customers, so listing them just made the dropdown longer
        # and invited the wrong name being recorded against an outreach.
        rows = conn.execute(
            "SELECT id, name FROM users_data "
            "WHERE COALESCE(is_active, 1) = 1 AND name IS NOT NULL AND TRIM(name) != '' "
            "AND LOWER(COALESCE(role, '')) != 'admin' "
            "ORDER BY name COLLATE NOCASE"
        ).fetchall()
    members = [{"id": r["id"], "name": r["name"], "custom": False} for r in rows]

    # Names added by hand through the Reach Outs dropdown. Merged here rather
    # than fetched separately so the client has ONE roster to render, and
    # de-duplicated case-insensitively against the real users above.
    from database import get_db
    seen = {m["name"].strip().lower() for m in members}
    with get_db() as conn:
        extra = conn.execute(
            "SELECT name FROM customer_reach_out_assignees ORDER BY name COLLATE NOCASE"
        ).fetchall()
    for r in extra:
        name = (r["name"] or "").strip()
        if name and name.lower() not in seen:
            seen.add(name.lower())
            # `custom` is what lets the UI offer a delete on this row only.
            members.append({"id": 0, "name": name, "custom": True})

    members.sort(key=lambda m: m["name"].casefold())
    result = {"members": members}
    return result


@router.post("/reach-out-summaries")
def reach_out_summaries(data: ReachOutSummaryRequest, user: dict = Depends(require_section(["w_list", "products"]))):
    return reach_out_service.summaries(data.customer_ids)


@router.get("/reach-outs")
def list_reach_outs(
    customer_id: int = Query(..., gt=0),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    sort_by: SortKey = Query("occurred_at"),
    sort_dir: str = Query("desc", pattern="^(asc|desc)$"),
    review: bool = Query(False),
    user: dict = Depends(require_section(["w_list", "products"])),
):
    return reach_out_service.list_entries(customer_id, limit=limit, offset=offset, sort_by=sort_by, sort_dir=sort_dir, review=review, user=user)


@router.post("/reach-outs")
def create_reach_out(
    data: CustomerReachOutCreate,
    user: dict = Depends(require_section(["w_list", "products"], need_edit=True)),
):
    return reach_out_service.create_entry(data, user)


@router.post("/reach-outs/{reach_out_id}/owner")
def assign_reach_out_owner(reach_out_id: int, data: ReachOutOwnerUpdate, user: dict = Depends(require_admin)):
    return reach_out_service.assign_owner(reach_out_id, data.customer_id, user, data.reason)


@router.delete("/reach-outs/{reach_out_id}")
def delete_reach_out(reach_out_id: int, user: dict = Depends(require_admin)):
    owner = reach_out_service.delete_entry(reach_out_id)
    from routes.recycle_bin import record_deletion
    record_deletion(user, "reach_out", str(reach_out_id),
                    f"Reach out to {owner['customer_key']} on {str(owner['occurred_at'])[:10]}",
                    owner, surface="W-List")
    return {"success": True}


@router.get("/columns")
def list_columns(user: dict = Depends(require_section(["w_list", "products"]))):
    from services.customer_master_service import list_customer_master_custom_columns
    return {"columns": list_customer_master_custom_columns()}


@router.post("/columns")
def add_column(
    data: CustomerMasterColumnCreate,
    user: dict = Depends(require_section(["w_list", "products"], need_edit=True)),
):
    from services.customer_master_service import add_customer_master_custom_column
    try:
        return {"success": True, "column": add_customer_master_custom_column(data.name)}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.delete("/columns/{column_id}")
def delete_column(
    column_id: int,
    user: dict = Depends(require_section(["w_list", "products"], need_edit=True)),
):
    from services.customer_master_service import delete_customer_master_custom_column
    delete_customer_master_custom_column(column_id)
    return {"success": True}


@router.put("/columns/{column_id}/value")
def update_column_value(
    column_id: int,
    data: CustomerMasterColumnValueUpdate,
    user: dict = Depends(require_section(["w_list", "products"], need_edit=True)),
):
    from services.customer_master_service import update_customer_master_custom_value
    try:
        update_customer_master_custom_value(data.customer_id, column_id, data.value)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    return {"success": True}



@router.get("/recommendations")
def list_recommendations(user: dict = Depends(require_section(["w_list", "products"]))):
    """Distinct recommendation values for filter dropdown."""
    cache_key = "customer_master:recommendations"
    cached = cache_get(cache_key)
    if cached is not None:
        return cached
    from database import get_db
    with get_db() as conn:
        rows = conn.execute(
            "SELECT DISTINCT recommendation FROM customer_master "
            "WHERE recommendation IS NOT NULL AND recommendation != '' "
            "ORDER BY recommendation"
        ).fetchall()
    result = [r["recommendation"] for r in rows]
    cache_set(cache_key, result, ttl=300)
    return result


@router.get("/stores")
def list_stores(user: dict = Depends(require_section(["w_list", "products"]))):
    cache_key = "customer_master:stores"
    cached = cache_get(cache_key)
    if cached is not None:
        return cached
    from database import get_db
    with get_db() as conn:
        rows = conn.execute(
            "SELECT DISTINCT store FROM customer_master WHERE store IS NOT NULL ORDER BY store"
        ).fetchall()
    result = [r["store"] for r in rows]
    cache_set(cache_key, result, ttl=300)
    return result
