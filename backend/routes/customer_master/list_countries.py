# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations


@router.get("/countries")
def list_countries(user: dict = Depends(require_section(["w_list", "products"]))):
    cache_key = "customer_master:countries"
    cached = cache_get(cache_key)
    if cached is not None:
        return cached
    from database import get_db
    from services.customer_master_service import _derive_country
    countries = set()
    with get_db() as conn:
        rows = conn.execute(
            "SELECT customer_country, customer_address, customer_phone FROM customer_master"
        ).fetchall()
    for r in rows:
        country = (r["customer_country"] or "").strip() or _derive_country(r["customer_address"], r["customer_phone"])
        if country:
            countries.add(country)
    result = sorted(countries)
    cache_set(cache_key, result, ttl=300)
    return result


@router.post("/sync")
async def trigger_sync(
    force: bool = Query(default=False),
    user: dict = Depends(require_section(["w_list", "products"], need_edit=True)),
):
    """Queue sync in background, return immediately. Pass force=true to bypass 24h cache."""
    loop = asyncio.get_event_loop()
    from services.customer_master_service import sync_customer_master
    loop.run_in_executor(None, lambda: sync_customer_master(force=force))
    return {"queued": True, "message": "Customer Master sync started in background", "force": force}


@router.post("/sync-store")
async def trigger_store_sync(
    store: str = Query(..., description="Single store code or comma-separated stores, e.g. FAIRE or WDO,KOS"),
    user: dict = Depends(require_section(["w_list", "products"], need_edit=True)),
):
    """Queue fast API-store-only sync (no TDO sheet pass)."""
    stores = [s.strip().upper() for s in str(store or "").split(",") if s.strip()]
    loop = asyncio.get_event_loop()
    from services.customer_master_service import sync_customer_master_api_stores
    loop.run_in_executor(None, lambda: sync_customer_master_api_stores(stores=stores))
    return {
        "queued": True,
        "message": "Customer Master store-only sync started in background",
        "stores": stores,
    }


@router.get("/currency-audit")
def currency_audit(user: dict = Depends(require_section(["w_list", "products"]))):
    """How many stored orders are still not in USD, and which customers hold them.

    Read-only. Exists so the currency backfill can be VERIFIED rather than
    assumed: run it before a sync to see the scope, and after to confirm the
    count fell. An order is "unconverted" if it still carries a non-USD
    `currency`, or if the sync marked it `needs_fx` because Shopify returned no
    USD figure for it at all.
    """
    from database import get_db
    from collections import Counter

    by_currency: Counter = Counter()
    by_store: Counter = Counter()
    affected: list[dict] = []
    total_orders = 0

    with get_db() as conn:
        rows = conn.execute(
            "SELECT customer_name, customer_email, store, shopify_top_orders "
            "FROM customer_master "
            "WHERE shopify_top_orders IS NOT NULL AND shopify_top_orders != ''"
        ).fetchall()

    for r in rows:
        try:
            orders = json.loads(r["shopify_top_orders"])
        except Exception:
            continue
        if not isinstance(orders, list):
            continue
        bad = []
        for o in orders:
            if not isinstance(o, dict):
                continue
            total_orders += 1
            currency = str(o.get("currency") or "USD").upper()
            if o.get("needs_fx") or currency != "USD":
                label = str(o.get("paid_currency") or currency).upper()
                by_currency[label] += 1
                by_store[r["store"] or "?"] += 1
                bad.append({"order_name": o.get("order_name"), "currency": label,
                            "amount": o.get("paid_amount") or o.get("revenue")})
        if bad:
            affected.append({
                "customer_name": r["customer_name"],
                "customer_email": r["customer_email"],
                "store": r["store"],
                "orders": bad[:10],
                "order_count": len(bad),
            })

    affected.sort(key=lambda a: -a["order_count"])
    return {
        "total_orders": total_orders,
        "unconverted_orders": sum(by_currency.values()),
        "by_currency": dict(by_currency.most_common()),
        "by_store": dict(by_store.most_common()),
        "affected_customers": len(affected),
        "sample": affected[:25],
    }


# A draft reference as it appears on the paid order's single custom line. The
# param is fed straight into a Shopify search, so it is validated to this shape
# and nothing else can be searched for through it.
DRAFT_REF_PARAM_RE = re.compile(r"^D\d{2,}$", re.I)
# An order name as the dashboard stores it: "#3602", or "3602".
ORDER_NAME_PARAM_RE = re.compile(r"^#?[A-Za-z0-9._/-]{1,32}$")


def _enrich_draft_lines(store: str, products: list[dict]) -> None:
    """Give drafted lines the style number, colour, size and photo an order line gets.

    Registered with the service (rather than called from it) so a BACKGROUND
    cache refresh enriches exactly like a foreground one — a cached payload is
    never half-finished. Memoised on the identity the lookup uses: a 47-line
    draft is usually one dress in many sizes, which collapses to a handful of
    real queries.
    """
    if not products:
        return
    from services.customer_master_service import _lookup_customer_product_style

    store_key = str(store or "").strip().upper()
    style_cache: dict[tuple, str | None] = {}
    by_style, by_title = _store_image_maps(store_key)

    for product in products:
        key = (str(product.get("product_id") or ""), str(product.get("sku") or ""), str(product.get("title") or ""))
        if key not in style_cache:
            try:
                style_cache[key] = _lookup_customer_product_style(store_key, product)
            except Exception as exc:  # noqa: BLE001 - a style is decoration, not the payload
                log.warning("[CustomerMaster] draft style lookup failed: %s", exc)
                style_cache[key] = None
        style_value = style_cache[key] or _extract_customer_style_code(product.get("sku"), product.get("title"))
        product["style_number"] = style_value
        colour, size = _split_variant_title(product.get("variant_title"), product.get("title"))
        product["color"] = colour or ""
        product["size"] = size or ""
        # Shopify gives a photo for most draft lines, but a draft built from a
        # deleted or image-less product will not — so the same style-then-title
        # fallbacks the order lines use apply here rather than a grey square.
        if not str(product.get("image_url") or "").strip():
            hit = by_style.get(str(style_value).strip().upper()) if style_value else None
            product["image_url"] = hit or by_title.get(_clean_lookup_text(product.get("title"))) or None

    # Anything the local tables could not place: ask Shopify itself.
    #
    # These are HAND-TYPED custom lines — "AE 8455298 3XL Taupe" with no
    # product behind it — so they arrive with no SKU, no colour, no size, no
    # photo and no real product name. The local catalogue cannot help: they are
    # brand styles this store never stocked. Shopify still knows them, and one
    # batched lookup per draft returns the true title, the picture and the
    # variant list, which is what lets the colour and size be READ OUT of the
    # typed text rather than guessed from its word order.
    #
    # Runs once per draft and is stored with the payload, so it never repeats.
    incomplete = [
        p for p in products
        if not str(p.get("image_url") or "").strip()
        or not str(p.get("sku") or "").strip()
        or not str(p.get("color") or "").strip()
    ]
    if incomplete:
        from services.customer_master_service import (
            fetch_product_facts_by_term,
            match_variant_from_text,
            size_from_text,
        )

        def _term_for(product: dict) -> str:
            term = str(product.get("style_number") or "").strip()
            if term:
                return term
            # No style either: the first few words of the typed line are the
            # best search it can offer.
            return " ".join(str(product.get("title") or "").split()[:4]).strip()

        try:
            facts = fetch_product_facts_by_term(store_key, [_term_for(p) for p in incomplete])
        except Exception as exc:  # noqa: BLE001 - these are decoration, not the payload
            log.warning("[CustomerMaster] draft product lookup failed for %s: %s", store_key, exc)
            facts = {}

        for product in incomplete:
            fact = facts.get(_term_for(product))
            if not fact:
                continue
            typed = str(product.get("title") or "")
            variant, exact = match_variant_from_text(typed, fact.get("variants") or [])
            if variant and exact:
                # Colour AND size both matched this variant, so everything on it
                # describes THIS line and can be taken.
                if not str(product.get("sku") or "").strip() and variant.get("sku"):
                    product["sku"] = variant["sku"]
                if not str(product.get("color") or "").strip() and variant.get("color"):
                    product["color"] = variant["color"]
                if not str(product.get("size") or "").strip() and variant.get("size"):
                    product["size"] = variant["size"]
                if not str(product.get("image_url") or "").strip() and variant.get("image_url"):
                    product["image_url"] = variant["image_url"]
            elif variant:
                # Only the colour matched. The SKU and size belong to a DIFFERENT
                # variant of the same product, so neither is taken — the size is
                # read back out of the line the buyer typed instead.
                if not str(product.get("color") or "").strip() and variant.get("color"):
                    product["color"] = variant["color"]
            if not str(product.get("size") or "").strip():
                derived = size_from_text(typed, product.get("style_number"), product.get("color"))
                if derived:
                    product["size"] = derived
            if not str(product.get("image_url") or "").strip() and fact.get("image_url"):
                product["image_url"] = fact["image_url"]
            # The real product name replaces the typed shorthand, and the
            # original is kept beside it — a rep reading the row wants "Alex
            # Evenings Long Off Shoulder Fitted Formal Dress", but the words the
            # draft was actually written with are what they will find if they go
            # looking in Shopify admin.
            if fact.get("title"):
                product["source_title"] = typed
                product["title"] = fact["title"]


def _register_draft_enricher_once() -> None:
    from services.customer_master_service import register_draft_line_enricher

    register_draft_line_enricher(_enrich_draft_lines)


_register_draft_enricher_once()


@router.get("/draft-order")
def get_draft_order_detail(
    store: str = Query(..., description="Store the order belongs to (TDO, WDO, KOS, IA)"),
    ref: str = Query(..., description="Draft reference from the order line, e.g. D735"),
    order_name: str = Query(default="", description="The order that paid this draft, e.g. #3602"),
    user: dict = Depends(require_section(["w_list", "products"])),
):
    """Everything about one drafted order: its garments AND how it was paid.

    WHY THIS EXISTS: a wholesale draft is built in Shopify admin with dozens of
    real product lines, but once the customer pays, the ORDER that results
    carries a single custom line — "Draft Order D735", quantity 1, at the full
    total. Rifi Sachdev's #3602 is 47 garments the dashboard could only ever
    describe as "1 item" costing $3,213.

    Served from `app.db` first and Shopify second, stale-while-revalidate: a
    cached payload comes back in single-digit milliseconds whatever its age,
    and a refresh runs in a background thread when it is older than the TTL.

    Read-only, and fail-soft: an unreadable draft returns `found: false` with a
    reason at HTTP 200, so a row says why it is empty instead of a popup
    breaking on a 500.
    """
    store_key = str(store or "").strip().upper()
    if store_key not in _CUSTOMER_STORE_TO_SHOPIFY:
        raise HTTPException(status_code=400, detail=f"Unknown store '{store}'")
    ref_key = str(ref or "").strip().upper()
    if not DRAFT_REF_PARAM_RE.match(ref_key):
        raise HTTPException(status_code=400, detail=f"Invalid draft reference '{ref}'")
    order_key = str(order_name or "").strip()
    if order_key and not ORDER_NAME_PARAM_RE.match(order_key):
        raise HTTPException(status_code=400, detail=f"Invalid order name '{order_name}'")

    from services.customer_master_service import get_draft_payload

    try:
        payload = get_draft_payload(store_key, ref_key, order_key)
    except Exception as exc:  # noqa: BLE001 - a draft must never 500 the popup
        log.warning("[CustomerMaster] draft payload failed for %s/%s: %s", store_key, ref_key, exc)
        payload = None

    if not payload:
        return {
            "found": False,
            "store": store_key,
            "draft_ref": ref_key,
            "order_name": order_key,
            "reason": "This draft could not be read from Shopify. It may have been deleted, or this store's app may not have draft-order permissions.",
            "draft": None,
            "order": None,
        }
    return payload


@router.get("/draft-orders")
def list_customer_draft_orders(
    customer_name: str = Query(..., description="Customer whose drafted orders to list"),
    customer_ids: list[int] | None = Query(default=None),
    warm: bool = Query(default=True, description="Start background fetches for drafts not yet cached"),
    user: dict = Depends(require_section(["w_list", "products"])),
):
    """Every drafted order this customer has placed, with anything already cached.

    Answers from `app.db` alone, so the Analytics tab can call it on open
    without paying for Shopify. Drafts that are not cached yet come back as
    index entries with `cached: false` and are warmed in a background thread,
    so by the time anyone clicks one it is usually already on disk.
    """
    from services.customer_master_service import (
        _parse_top_orders,
        draft_index_for_orders,
        get_draft_payload,
        refresh_draft_payload_async,
    )
    from database import get_db

    name = str(customer_name or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="customer_name is required")

    _ensure_schema_once()
    with get_db() as conn:
        rows = _customer_history_rows(conn, name, customer_ids)

    drafts: list[dict] = []
    backfill: list[tuple] = []
    for row in rows:
        store_key = str(row["store"] or "").strip().upper()
        entries = None
        if row["draft_refs"]:
            try:
                entries = json.loads(row["draft_refs"])
            except Exception:
                entries = None
        if entries is None:
            # The index has never been built for this row (or is unreadable).
            # Derive it now so the popup works on the first ever open, and
            # write it back so the main list's filter learns about it too.
            count, entries = draft_index_for_orders(_parse_top_orders(row["shopify_top_orders"]))
            backfill.append((count, json.dumps(entries, ensure_ascii=False) if entries else None, row["id"], row["shopify_top_orders"]))
        for entry in entries or []:
            ref = str(entry.get("ref") or "").upper()
            order_key = str(entry.get("order_name") or "")
            if not ref:
                continue
            payload = get_draft_payload(store_key, ref, order_key, allow_fetch=False)
            if payload:
                drafts.append(payload)
                continue
            if warm:
                refresh_draft_payload_async(store_key, ref, order_key)
            drafts.append({
                "found": True,
                "cached": False,
                "store": store_key,
                "draft_ref": ref,
                "order_name": order_key,
                "index": entry,
                "draft": None,
                "order": None,
            })

    if backfill:
        try:
            with get_db() as conn:
                conn.executemany(
                    "UPDATE customer_master SET draft_order_count = ?, draft_refs = ? WHERE id = ? AND shopify_top_orders IS ?",
                    backfill,
                )
        except Exception as exc:  # noqa: BLE001 - the answer is still correct without the write
            log.warning("[CustomerMaster] draft index backfill failed: %s", exc)

    drafts.sort(key=lambda d: str((d.get("index") or {}).get("date") or (d.get("order") or {}).get("created_at") or ""), reverse=True)
    return {
        "customer_name": name,
        "count": len(drafts),
        "cached": sum(1 for d in drafts if d.get("cached")),
        "drafts": drafts,
    }


@router.post("/rebuild-draft-index")
def rebuild_customer_draft_index(
    store: str | None = Query(default=None, description="Optional single store or comma-separated stores"),
    limit: int | None = Query(default=None, ge=1, le=50000),
    user: dict = Depends(require_section(["w_list", "products"], need_edit=True)),
):
    """Recompute which customers hold draft-paid orders.

    The main W-List's drafts filter reads an indexed integer column rather than
    pattern-matching a JSON blob, and this is what fills that column. A sync
    does it automatically; this exists so it can also be corrected without
    waiting for one. Idempotent, and it writes only the rows that changed.
    """
    from services.customer_master_service import rebuild_draft_index, invalidate_customer_master_cache

    stores = [s.strip().upper() for s in str(store or "").split(",") if s.strip()] or None
    result = rebuild_draft_index(stores=stores, limit=limit)
    invalidate_customer_master_cache()
    return {"success": True, **result}


@router.post("/repair-order-metrics")
def repair_order_metrics(
    store: str | None = Query(default=None, description="Optional single store or comma-separated stores"),
    limit: int | None = Query(default=None, ge=1, le=5000),
    dry_run: bool = Query(default=True),
    user: dict = Depends(require_section(["w_list", "products"], need_edit=True)),
):
    """Backfill only missing top-order/revenue-graph JSON for customers that already have revenue."""
    stores = [s.strip().upper() for s in str(store or "").split(",") if s.strip()] or None
    from services.customer_master_service import repair_missing_customer_order_metrics
    return repair_missing_customer_order_metrics(limit=limit, stores=stores, dry_run=dry_run)


# ── One-time order-data repair (run once per environment) ─────────────────
# The fixes of 11 Sep correct how NEW orders are stored, but orders already in
# a database keep their old shape until repaired: foreign totals without USD,
# lines saved without SKU/product link, no stored style, charges not flagged.
# This runs the three repairs in order, in the background, once, and records
# the outcome for GET below. Admin-only; reads Shopify, writes only app.db.
_ORDER_REPAIR_STATE: dict[str, Any] = {"status": "idle"}


@router.post("/repair-order-data")
async def repair_order_data(dry_run: bool = Query(default=True), user: dict = Depends(require_admin)):
    if _ORDER_REPAIR_STATE.get("status") == "running":
        return _ORDER_REPAIR_STATE

    def run() -> None:
        from services.customer_master_service import (
            backfill_line_products, backfill_order_currencies, backfill_style_numbers, backfill_variant_skus,
        )
        import time as _time
        started = _time.time()
        _ORDER_REPAIR_STATE.update(status="running", dry_run=dry_run, started_by=user.get("email"), steps={})
        try:
            for name, step in (
                ("currencies", backfill_order_currencies),
                ("line_products", backfill_line_products),
                ("variant_skus", backfill_variant_skus),
                ("style_numbers", backfill_style_numbers),
            ):
                _ORDER_REPAIR_STATE["current"] = name
                result = step(dry_run=dry_run)
                if isinstance(result, dict):
                    result = {k: v for k, v in result.items() if not isinstance(v, list)}
                _ORDER_REPAIR_STATE["steps"][name] = result
            _ORDER_REPAIR_STATE.update(status="done", seconds=round(_time.time() - started))
        except Exception as exc:  # noqa: BLE001 - surfaced through the status route
            log.exception("[CustomerMaster] order-data repair failed")
            _ORDER_REPAIR_STATE.update(status="failed", error=str(exc))
        finally:
            _ORDER_REPAIR_STATE.pop("current", None)

    asyncio.get_event_loop().run_in_executor(None, run)
    return {"status": "started", "dry_run": dry_run}


@router.get("/repair-order-data")
def repair_order_data_status(user: dict = Depends(require_admin)):
    return _ORDER_REPAIR_STATE


@router.get("/sync-status")
def sync_status(user: dict = Depends(require_section(["w_list", "products"]))):
    """Return last sync time and cache freshness info."""
    from services.customer_master_service import get_sync_status
    return get_sync_status()


@router.get("/stream")
async def stream_sync(
    token: str = Query(default=""),
    force: bool = Query(default=False),
    store: str | None = Query(default=None),
    user: dict = Depends(require_section(["w_list", "products"], need_edit=True)),
):
    """SSE progress for an explicit user-requested store/customer sync."""
    import queue as _queue

    q: _queue.Queue = _queue.Queue()

    def _emit(step: str, pct: int, done: bool = False, result: dict = None):
        payload = {"step": step, "pct": pct, "done": done}
        if result:
            payload["result"] = result
        q.put(payload)

    def _run():
        try:
            from services.customer_master_service import sync_customer_master, sync_customer_master_api_stores, API_PRIMARY_STORES
            selected = str(store or "").strip().upper()
            if selected in API_PRIMARY_STORES:
                result = sync_customer_master_api_stores([selected], progress_cb=lambda step, pct: _emit(step, pct))
            else:
                result = sync_customer_master(progress_cb=lambda step, pct: _emit(step, pct), force=force)
            _emit("All done!", 100, done=True, result=result)
        except Exception as e:
            import traceback; traceback.print_exc()
            try:
                from services.customer_master_service import mark_live_sync_failed
                mark_live_sync_failed(str(e))
            except Exception:
                pass
            _emit(f"Error: {e}", 0, done=True, result={"error": str(e)})

    threading.Thread(target=_run, daemon=True).start()

    async def _generator():
        yield "retry: 3000\n\n"
        while True:
            try:
                payload = await asyncio.to_thread(q.get, True, 15)
                yield f"data: {json.dumps(payload)}\n\n"
                if payload.get("done"):
                    break
            except _queue.Empty:
                yield ": heartbeat\n\n"

    return StreamingResponse(
        _generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
