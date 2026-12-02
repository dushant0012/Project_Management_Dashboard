# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations


def repair_backfilled_aggregates() -> dict[str, Any]:
    """Rebuild revenue / daily / top order for every customer holding an order
    the currency backfill converted (it carries `fx_rate`)."""
    with get_db() as conn:
        rows = conn.execute(
            "SELECT id, shopify_top_orders FROM customer_master WHERE shopify_top_orders LIKE '%fx_rate%'"
        ).fetchall()
    fixed = 0
    for row in rows:
        orders = _parse_top_orders(row["shopify_top_orders"])
        if any(isinstance(o, dict) and str(o.get("paid_currency") or "USD").upper() != "USD" for o in orders):
            _write_order_aggregates(row["id"], orders)
            fixed += 1
    return {"customers_rebuilt": fixed}


# ── Line → product backfill ────────────────────────────────────
# 16k stored order lines carry no product link. Asked of Shopify (measured on a
# sample across all stores) most are lines whose product was DELETED — Shopify
# keeps the title/price/SKU but returns `product: null` — and some are LIVE
# products saved by an older sync without their link. This asks Shopify once
# per order and records the truth on each line: live -> product_id, variant_id,
# SKU and image restored; deleted (product null but a real SKU) ->
# `product_deleted: true`. Custom hand-typed lines (no product, no SKU) are
# left alone; the style resolver already enriches those.
_LINE_PRODUCT_FIELDS = """
  name
  lineItems(first: 100) {
    edges { node {
      title variantTitle sku
      product { id }
      variant { id image { url } }
      image { url }
    } }
  }
"""


def _fetch_order_lines(store: str, names: list[str]) -> dict[str, list[dict]]:
    parts = []
    for i, name in enumerate(names):
        parts.append(f"o{i}: orders(first: 3, query: {json.dumps('name:' + name)}) {{ edges {{ node {{ {_LINE_PRODUCT_FIELDS} }} }} }}")
    body = _draft_graphql(store, "query {\n" + "\n".join(parts) + "\n}", {})
    data = (body or {}).get("data") or {}
    out: dict[str, list[dict]] = {}
    for i, name in enumerate(names):
        for edge in ((data.get(f"o{i}") or {}).get("edges") or []):
            node = edge.get("node") or {}
            if str(node.get("name") or "") == name:
                out[name] = [((e or {}).get("node") or {}) for e in ((node.get("lineItems") or {}).get("edges") or [])]
                break
    return out


def _needs_product_check(line: Any) -> bool:
    return (
        isinstance(line, dict)
        and not line.get("product_id")
        and "product_deleted" not in line
        and not _is_draft_payment_line(line)
    )


def backfill_line_products(dry_run: bool = True, limit: int | None = None) -> dict[str, Any]:
    """Link stored order lines to their Shopify product, or mark them deleted."""
    with get_db() as conn:
        rows = conn.execute(
            "SELECT id, store, customer_name, shopify_top_orders FROM customer_master "
            "WHERE shopify_top_orders IS NOT NULL AND shopify_top_orders != ''"
        ).fetchall()
    todo = []
    for row in rows:
        orders = _parse_top_orders(row["shopify_top_orders"])
        if any(_needs_product_check(p) for o in orders if isinstance(o, dict) for p in (o.get("products") or [])):
            todo.append((dict(row), orders))
    if limit:
        todo = todo[:limit]

    report: dict[str, Any] = {"dry_run": dry_run, "customers": len(todo), "orders": 0, "not_found": 0,
                              "linked": 0, "deleted": 0, "custom": 0, "unmatched": 0}
    for row, orders in todo:
        store = str(row["store"] or "")
        if store.upper() == "FAIRE":
            continue
        names = [str(o.get("order_name") or "") for o in orders
                 if isinstance(o, dict) and o.get("order_name") and any(_needs_product_check(p) for p in (o.get("products") or []))]
        report["orders"] += len(names)
        fetched: dict[str, list[dict]] = {}
        for i in range(0, len(names), CURRENCY_BACKFILL_BATCH):
            try:
                fetched.update(_fetch_order_lines(store, names[i:i + CURRENCY_BACKFILL_BATCH]))
            except Exception as exc:  # noqa: BLE001 - one failing store must not stop the rest
                log.warning("[LineBackfill] %s fetch failed: %s", store, exc)
        changed = False
        for o in orders:
            if not isinstance(o, dict):
                continue
            lines = fetched.get(str(o.get("order_name") or ""))
            if lines is None:
                if any(_needs_product_check(p) for p in (o.get("products") or [])):
                    report["not_found"] += 1
                continue
            used: set[int] = set()
            for p in o.get("products") or []:
                if not _needs_product_check(p):
                    continue
                key = (str(p.get("title") or "").strip().lower(), str(p.get("variant_title") or "").strip().lower())
                match = None
                for i, li in enumerate(lines):
                    if i in used:
                        continue
                    if (str(li.get("title") or "").strip().lower(), str(li.get("variantTitle") or "").strip().lower()) == key:
                        match = i
                        break
                if match is None:
                    report["unmatched"] += 1
                    continue
                used.add(match)
                li = lines[match]
                sku = str(li.get("sku") or "").strip()
                if sku and not str(p.get("sku") or "").strip():
                    p["sku"] = sku
                product_id = _gid_num((li.get("product") or {}).get("id"))
                if product_id:
                    p["product_id"] = product_id
                    p["variant_id"] = _gid_num((li.get("variant") or {}).get("id")) or p.get("variant_id")
                    image = (li.get("image") or {}).get("url") or ((li.get("variant") or {}).get("image") or {}).get("url")
                    if image and not p.get("image_url"):
                        p["image_url"] = image
                    report["linked"] += 1
                elif sku:
                    p["product_deleted"] = True
                    report["deleted"] += 1
                else:
                    report["custom"] += 1
                    continue
                changed = True
        if changed and not dry_run:
            with get_db() as conn:
                conn.execute("UPDATE customer_master SET shopify_top_orders = ? WHERE id = ? AND shopify_top_orders IS ?", (json.dumps(orders), row["id"], row["shopify_top_orders"]))
                conn.commit()
    return report


# Order lines that are NOT garments: shipping and courier charges, marketplace
# fees, tax, re:do return labels / package protection, deposits and balance
# payments, typed into the order as items ("DHL Shipping", "Faire Commission
# Fee", "Prepaid Label", "Remaining Balance"). Measured across the database
# (11 Sep): ~480 charge lines + ~250 service/payment lines. Only a line with no
# product and no real SKU can be one (an app SKU like `x-redo` counts as none),
# so a catalogue garment is never caught.
CHARGE_LINE_RE = re.compile(
    r"\b(shipping|ship|dhl|fedex|fed ex|ups|usps|freight|delivery|express|handling|fee|fees|tax|taxes|"
    r"duty|duties|insurance|customs|postage|courier|label|labels|protection|re:do|redo|returns?|"
    r"deposit|balance|remaining|appointment|hangars?)\b"
    r"|^\s*(custom (sale|item)|items?|kos)\s*$",
    re.I,
)


def _is_charge_line(line: dict) -> bool:
    sku = str(line.get("sku") or "").strip().lower()
    # An app service SKU (re:do's `x-redo` labels/protection) is a charge even
    # when the app gave it a product of its own.
    if sku.startswith("x-"):
        return True
    return (
        not line.get("product_id")
        and not sku
        and bool(CHARGE_LINE_RE.search(str(line.get("title") or "")))
    )


def _is_draft_payment_line(line: dict) -> bool:
    """A payment against a wholesale draft: no product, no SKU, a D#### ref.
    Same rule as `isDraftLine` in the UI. Testing the title alone wrongly
    skipped real garments named after their style (Jovani D5724, Nox D1574)."""
    return (
        not line.get("product_id")
        and not str(line.get("sku") or "").strip()
        and bool(DRAFT_REF_RE.search(str(line.get("title") or "")))
    )


def _stamp_style_numbers(store: str | None, top_orders: Any) -> Any:
    """Save each garment's style number ON the stored line at sync time, with
    the same resolver the popup uses, so a style never has to be guessed at
    read time and survives the product later being deleted from Shopify.
    Draft payment lines are skipped; a failure leaves the orders unchanged."""
    if not isinstance(top_orders, list):
        return top_orders
    for o in top_orders:
        for p in (o.get("products") or []) if isinstance(o, dict) else []:
            if isinstance(p, dict) and _is_charge_line(p):
                p["is_charge"] = True
    lines = [
        p for o in top_orders if isinstance(o, dict) for p in (o.get("products") or [])
        if isinstance(p, dict) and not p.get("is_charge") and not _is_draft_payment_line(p)
        and not _is_customer_style_candidate(_normalize_customer_style_code(p.get("style_number") or ""))
    ]
    if not lines:
        return top_orders
    try:
        answers = resolve_styles_bulk(store, lines)
    except Exception as exc:  # noqa: BLE001 - a style must never fail a sync
        log.warning("[CustomerMaster] style stamping failed for %s: %s", store, exc)
        return top_orders
    for p in lines:
        style = answers.get(id(p))
        if style:
            p["style_number"] = style
    return top_orders


def backfill_variant_skus(dry_run: bool = True) -> dict[str, Any]:
    """Fill the SKU of LINKED lines saved without one, from the Shopify variant.

    Some orders store an empty line SKU although the variant has one
    (KOS "Long Sweetheart Polka Dot Prom Dress" -> `1667-Black-2`), and a
    product newer than the local catalogue cannot be matched any other way.
    One `nodes(ids:)` request resolves up to 100 variants."""
    with get_db() as conn:
        rows = conn.execute(
            "SELECT id, store, shopify_top_orders FROM customer_master "
            "WHERE shopify_top_orders IS NOT NULL AND shopify_top_orders != ''"
        ).fetchall()
    wanted: dict[str, set[str]] = {}
    parsed = []
    for row in rows:
        orders = _parse_top_orders(row["shopify_top_orders"])
        hit = False
        for o in orders:
            for p in (o.get("products") or []) if isinstance(o, dict) else []:
                if (isinstance(p, dict) and p.get("variant_id") and not str(p.get("sku") or "").strip()
                        and not p.get("style_number") and not p.get("is_charge")):
                    wanted.setdefault(str(row["store"] or ""), set()).add(str(p["variant_id"]))
                    hit = True
        if hit:
            parsed.append((dict(row), orders))
    skus: dict[tuple[str, str], str] = {}
    for store, ids in wanted.items():
        ids_list = sorted(ids)
        for i in range(0, len(ids_list), 100):
            chunk = ids_list[i:i + 100]
            gids = json.dumps([f"gid://shopify/ProductVariant/{v}" for v in chunk])
            body = _draft_graphql(store, f"query {{ nodes(ids: {gids}) {{ ... on ProductVariant {{ id sku }} }} }}", {})
            for node in ((body or {}).get("data") or {}).get("nodes") or []:
                if node and str(node.get("sku") or "").strip():
                    skus[(store, _gid_num(node.get("id")) or "")] = str(node["sku"]).strip()
    report = {"dry_run": dry_run, "variants_asked": sum(len(v) for v in wanted.values()), "skus_found": len(skus), "lines_filled": 0}
    for row, orders in parsed:
        changed = False
        for o in orders:
            for p in (o.get("products") or []) if isinstance(o, dict) else []:
                if not isinstance(p, dict) or str(p.get("sku") or "").strip():
                    continue
                sku = skus.get((str(row["store"] or ""), str(p.get("variant_id") or "")))
                if sku:
                    p["sku"] = sku
                    report["lines_filled"] += 1
                    changed = True
        if changed and not dry_run:
            with get_db() as conn:
                conn.execute("UPDATE customer_master SET shopify_top_orders = ? WHERE id = ? AND shopify_top_orders IS ?", (json.dumps(orders), row["id"], row["shopify_top_orders"]))
                conn.commit()
    return report


def backfill_style_numbers(dry_run: bool = True) -> dict[str, Any]:
    """Store every order line's style number ON the line, once.

    Every garment has a style. It used to be worked out on each popup open, and
    lines saved without a SKU or product link (older sync) could not be worked
    out at all, so the Style Bought sheet showed "-". After
    `backfill_line_products` restored their SKUs from Shopify, this resolves
    each line with the SAME `resolve_styles_bulk` the page uses (existing
    style -> SKU pattern -> catalog by product id / SKU / title) and saves the
    answer as `style_number`, so the sheet reads it directly — including for
    products Shopify has since deleted. Draft payment lines are skipped; lines
    already carrying a valid style are left as they are. Nothing is removed.
    """
    with get_db() as conn:
        rows = conn.execute(
            "SELECT id, store, shopify_top_orders FROM customer_master "
            "WHERE shopify_top_orders IS NOT NULL AND shopify_top_orders != ''"
        ).fetchall()
    report: dict[str, Any] = {"dry_run": dry_run, "lines": 0, "already": 0, "resolved": 0, "unresolved": 0,
                              "charges": 0, "customers_updated": 0, "unresolved_samples": []}
    for row in rows:
        orders = _parse_top_orders(row["shopify_top_orders"])
        todo: list[dict] = []
        charges_marked: list[dict] = []
        for o in orders:
            if not isinstance(o, dict):
                continue
            for p in o.get("products") or []:
                if not isinstance(p, dict) or _is_draft_payment_line(p):
                    continue
                report["lines"] += 1
                if p.get("style_number") and _is_non_style_sku(p.get("sku")):
                    p.pop("style_number", None)
                    charges_marked.append(p)  # forces this customer to be saved
                    report["bundle_styles_cleared"] = report.get("bundle_styles_cleared", 0) + 1
                if _is_charge_line(p):
                    if not p.get("is_charge"):
                        p["is_charge"] = True
                        charges_marked.append(p)
                    report["charges"] += 1
                    continue
                if _is_customer_style_candidate(_normalize_customer_style_code(p.get("style_number") or "")):
                    report["already"] += 1
                    continue
                todo.append(p)
        if not todo and not charges_marked:
            continue
        try:
            answers = resolve_styles_bulk(row["store"], todo) if todo else {}
        except Exception as exc:  # noqa: BLE001 - one customer must not stop the rest
            log.warning("[StyleBackfill] resolve failed for %s: %s", row["id"], exc)
            continue
        changed = bool(charges_marked)
        for p in todo:
            style = answers.get(id(p))
            if style:
                p["style_number"] = style
                report["resolved"] += 1
                changed = True
            else:
                report["unresolved"] += 1
                if len(report["unresolved_samples"]) < 25:
                    report["unresolved_samples"].append(f'{row["store"]} | {p.get("title")} | sku={p.get("sku")!r}')
        if changed and not dry_run:
            with get_db() as conn:
                conn.execute("UPDATE customer_master SET shopify_top_orders = ? WHERE id = ? AND shopify_top_orders IS ?", (json.dumps(orders), row["id"], row["shopify_top_orders"]))
                conn.commit()
            report["customers_updated"] += 1
    return report


def draft_index_for_orders(top_orders: list[dict] | None) -> tuple[int, list[dict]]:
    """`(count, [{ref, order_name, date, amount, currency}, ...])` for one customer.

    Cheap and pure — no network, no database — so it can run inside a sync, a
    backfill or a request without thinking about cost.
    """
    entries: list[dict] = []
    for order in top_orders or []:
        if not isinstance(order, dict):
            continue
        ref = order_draft_ref(order)
        if not ref:
            continue
        entries.append(
            {
                "ref": ref,
                "order_name": str(order.get("order_name") or ""),
                "date": str(order.get("created_at") or "")[:10],
                "amount": float(order.get("revenue") or 0.0),
                "currency": str(order.get("paid_currency") or order.get("currency") or "USD"),
                "items": int(order.get("draft_item_count") or 0),
            }
        )
    entries.sort(key=lambda e: e["date"], reverse=True)
    return len(entries), entries


def _attach_draft_details(store: str, top_orders: list[dict]) -> None:
    """Fill in draft item counts, in place, for orders that are draft payments."""
    for order in top_orders or []:
        ref = order_draft_ref(order)
        if not ref:
            continue
        order["draft_ref"] = ref
        details = _fetch_draft_order(store, ref)
        if details:
            order.update(details)


def rebuild_draft_index(stores: list[str] | None = None, limit: int | None = None) -> dict:
    """Recompute `draft_order_count` / `draft_refs` for every stored customer.

    Exists so the main W-List's drafts filter is an indexed integer comparison
    rather than a LIKE over a JSON blob, and so the index can be corrected
    without waiting for a full Shopify sync. Idempotent: running it twice
    produces the same rows.

    Writes only the customers whose index actually CHANGED, so a re-run on an
    up-to-date base touches nothing and cannot hold the SQLite write lock.
    """
    from database import get_db

    scanned = 0
    changed = 0
    with_drafts = 0
    updates: list[tuple] = []

    with get_db() as conn:
        sql = (
            "SELECT id, store, shopify_top_orders, draft_order_count, draft_refs "
            "FROM customer_master WHERE shopify_top_orders IS NOT NULL AND shopify_top_orders != ''"
        )
        params: list[Any] = []
        if stores:
            sql += " AND upper(store) IN (%s)" % ",".join("?" for _ in stores)
            params.extend(s.strip().upper() for s in stores)
        if limit:
            sql += " LIMIT ?"
            params.append(int(limit))
        rows = conn.execute(sql, params).fetchall()

    for row in rows:
        scanned += 1
        count, entries = draft_index_for_orders(_parse_top_orders(row["shopify_top_orders"]))
        if count:
            with_drafts += 1
        payload = json.dumps(entries, ensure_ascii=False) if entries else None
        if int(row["draft_order_count"] or 0) == count and (row["draft_refs"] or None) == payload:
            continue
        changed += 1
        updates.append((count, payload, row["id"]))

    if updates:
        with get_db() as conn:
            conn.executemany(
                "UPDATE customer_master SET draft_order_count = ?, draft_refs = ? WHERE id = ?",
                updates,
            )
    return {"scanned": scanned, "customers_with_drafts": with_drafts, "updated": changed}


_SLIM_ORDER_KEYS = ("order_name", "created_at", "revenue", "currency", "financial_status")
_SLIM_PRODUCT_KEYS = ("title", "sku", "variant_title", "quantity", "price", "original_price", "style_number", "product_deleted")


def _slim_listed_order(value: Any) -> dict | None:
    """One order, without image URLs, for the W List page.

    The sheet and the popup's first paint read the name, the date, the money
    and the style. Picture URLs are most of the bytes and arrive with `/orders`.
    """
    if isinstance(value, str):
        if not value:
            return None
        try:
            value = json.loads(value)
        except (TypeError, ValueError):
            return None
    if isinstance(value, list):
        value = value[0] if value else None
    if not isinstance(value, dict):
        return None
    order = {key: value.get(key) for key in _SLIM_ORDER_KEYS if key in value}
    products = value.get("products")
    if isinstance(products, list):
        order["products"] = [
            {key: product.get(key) for key in _SLIM_PRODUCT_KEYS if key in product}
            for product in products
            if isinstance(product, dict)
        ]
    return order


def _parse_top_orders(value: Any) -> list:
    """The `shopify_top_orders` column as a list, whatever shape it arrives in.

    It is stored as a JSON string but has already been decoded by the time some
    callers see it, and a malformed or empty cell must not take a page down —
    an unreadable history is an empty one.
    """
    if isinstance(value, list):
        return value
    if not value:
        return []
    try:
        parsed = json.loads(value)
    except (TypeError, ValueError):
        return []
    return parsed if isinstance(parsed, list) else []


_directory_read_local = threading.local()


def _cached_directory_read(conn, key: tuple, read):
    """Reuse small read results on this thread's pooled connection until it changes.

    data_version detects commits by other connections; total_changes detects
    this connection's own writes, and schema_version catches its own DDL.
    Never reuse or publish results from an uncommitted transaction.
    """
    from collections import OrderedDict
    from copy import deepcopy

    if conn.in_transaction:
        return read()

    def version():
        return (conn.execute("PRAGMA data_version").fetchone()[0], conn.total_changes,
                conn.execute("PRAGMA schema_version").fetchone()[0])

    stamp = version()
    state = getattr(_directory_read_local, "state", None)
    if state is None or state[0] is not conn or state[1] != stamp:
        state = (conn, stamp, OrderedDict())
        _directory_read_local.state = state
    entries = state[2]
    if key in entries:
        entries.move_to_end(key)
        return deepcopy(entries[key])

    result = read()
    if not conn.in_transaction and version() == stamp:
        entries[key] = deepcopy(result)
        # Cache only a few small facets/page-ID lists, never the full directory.
        while len(entries) > 8:
            entries.popitem(last=False)
    return result


def _cm_cache_key(prefix: str, payload: dict[str, Any]) -> str:
    return f"customer_master:{prefix}:{json.dumps(payload, sort_keys=True, default=str)}"


COUNTRY_ALIASES = {
    "usa": "United States",
    "us": "United States",
    "u.s.": "United States",
    "u.s.a.": "United States",
    "united states of america": "United States",
    "uk": "United Kingdom",
    "u.k.": "United Kingdom",
}

PHONE_COUNTRY_PREFIXES = {
    "1": "United States",
    "502": "Guatemala",
    "503": "El Salvador",
    "504": "Honduras",
    "505": "Nicaragua",
    "506": "Costa Rica",
    "507": "Panama",
    "51": "Peru",
    "52": "Mexico",
    "54": "Argentina",
    "55": "Brazil",
    "56": "Chile",
    "57": "Colombia",
    "34": "Spain",
    "44": "United Kingdom",
    "91": "India",
    "971": "United Arab Emirates",
}


def _gid_num(gid: str | None) -> str | None:
    if not gid:
        return None
    match = re.search(r"/(\d+)$", str(gid))
    return match.group(1) if match else None



def _normalize_customer_style_code(value: str | None) -> str:
    code = str(value or "").strip().upper()
    if code.startswith("DD") and len(code) > 2:
        code = code[2:]
    return code


def _is_customer_style_candidate(value: str | None) -> bool:
    code = _normalize_customer_style_code(value)
    if not code or len(code) < 3:
        return False
    if re.fullmatch(r"XS|S|M|L|XL|XXL|XXXL|PLUS|PRE|SALE|CUSTOM|SPECIAL|BLACK|WHITE|NAVY|IVORY|PINK|BLUE|GOLD|ROSE|CHARCOAL", code, re.I):
        return False
    return bool(re.search(r"\d", code)) and bool(re.fullmatch(r"[A-Z0-9]{3,16}", code))


# SKUs of bundles and freebies ("MYSTERY-10-500", "SAMPLE-…") carry no style
# number; reading one out of them produced a fake style ("500").
NON_STYLE_SKU_WORDS = {"MYSTERY", "SAMPLE", "SAMPLES", "GIFT", "BUNDLE", "BOX", "FREE"}


def _is_non_style_sku(sku: str | None) -> bool:
    first = re.split(r"[^A-Za-z0-9]+", str(sku or "").strip().lstrip("#"), maxsplit=1)[0].upper()
    return first in NON_STYLE_SKU_WORDS


def _extract_customer_style_code(sku: str | None, title: str | None) -> str | None:
    sources = [str(value or "").strip() for value in (sku, title) if str(value or "").strip()]
    if _is_non_style_sku(sku):
        return None
    for source in sources:
        normalized_source = source.replace("#", "-")
        chunks = [part.strip() for part in re.split(r"[^A-Za-z0-9]+", normalized_source) if part.strip()]
        for idx, chunk in enumerate(chunks):
            normalized = _normalize_customer_style_code(re.sub(r"^(?:IM|IA|NY|S|DD)$", "", chunk, flags=re.I))
            if _is_customer_style_candidate(normalized):
                return normalized
            if re.fullmatch(r"(?:IM|IA|NY|S|DD)", chunk, re.I) and idx + 1 < len(chunks):
                next_code = _normalize_customer_style_code(chunks[idx + 1])
                if _is_customer_style_candidate(next_code):
                    return next_code
        for match in re.findall(r"[A-Z]{1,8}\d[A-Z0-9]{2,14}|\d{3,10}[A-Z]{0,5}", normalized_source, flags=re.I):
            normalized = _normalize_customer_style_code(match)
            if _is_customer_style_candidate(normalized):
                return normalized
    return None


def _clean_customer_lookup_text(value: str | None) -> str:
    return re.sub(r"\s+", " ", str(value or "").strip()).lower()


def _normalize_product_lookup_store(store: str | None) -> str:
    code = str(store or "").strip().upper()
    return "IM" if code == "IA" else code


def _style_from_product_row(row: sqlite3.Row | None) -> str | None:
    if not row:
        return None
    return _extract_customer_style_code(row["sku"], row["title"]) or _extract_customer_style_code(row["handle"], row["title"])


def _lookup_customer_product_style(store: str | None, product: dict[str, Any]) -> str | None:
    existing = _normalize_customer_style_code(product.get("style_number") or "")
    if _is_customer_style_candidate(existing):
        return existing

    store_code = _normalize_product_lookup_store(store)
    raw_sku = str(product.get("sku") or product.get("variant_title") or "").strip()
    raw_title = str(product.get("title") or "").strip()
    product_id_text = str(product.get("product_id") or "").strip()

    style = _extract_customer_style_code(raw_sku, raw_title)
    if style:
        return style

    db_path = getattr(settings, "DATA_DB_PATH", None) or getattr(settings, "DB_PATH", "backend/data.db")
    try:
        with sqlite3.connect(str(db_path)) as conn:
            conn.row_factory = sqlite3.Row
            store_clause = ""
            params: list[object] = []
            if store_code in {"TDO", "WDO", "KOS", "IM", "IA"}:
                store_clause = " AND upper(store_name) IN (?, ?)"
                params.extend([store_code, "IM" if store_code == "IA" else store_code])
            if product_id_text:
                row = conn.execute(
                    f"SELECT sku, title, handle FROM products WHERE CAST(product_id AS TEXT)=?{store_clause} LIMIT 1",
                    [product_id_text, *params],
                ).fetchone()
                style = _style_from_product_row(row)
                if style:
                    return style
            if raw_sku:
                row = conn.execute(
                    f"SELECT sku, title, handle FROM products WHERE lower(sku)=lower(?){store_clause} LIMIT 1",
                    [raw_sku, *params],
                ).fetchone()
                style = _style_from_product_row(row)
                if style:
                    return style
            if raw_title:
                row = conn.execute(
                    f"SELECT sku, title, handle FROM products WHERE lower(title)=lower(?){store_clause} LIMIT 1",
                    [raw_title, *params],
                ).fetchone()
                style = _style_from_product_row(row)
                if style:
                    return style
                cleaned_title = _clean_customer_lookup_text(raw_title)
                words = [w for w in re.split(r"[^a-zA-Z0-9]+", cleaned_title) if len(w) >= 3]
                title_clauses = []
                title_params: list[object] = []
                for width in range(min(5, len(words)), 1, -1):
                    title_clauses.append("lower(title) LIKE ?")
                    title_params.append(f"%{' '.join(words[:width])}%")
                if title_clauses:
                    row = conn.execute(
                        f"SELECT sku, title, handle FROM products WHERE ({' OR '.join(title_clauses)}){store_clause} ORDER BY length(coalesce(title, '')) ASC LIMIT 1",
                        [*title_params, *params],
                    ).fetchone()
                    style = _style_from_product_row(row)
                    if style:
                        return style
    except Exception as exc:
        log.debug("[CustomerMaster] product style lookup failed for %s/%s: %s", raw_sku, raw_title, exc)

    return None


# ── Style numbers, resolved for a whole popup at once ──────────────
# `_lookup_customer_product_style` answers for ONE product and, when nothing
# matches by id, sku or exact title, falls back to a `lower(title) LIKE '%...%'`
# scan. That is correct and it is also the single slowest thing in the customer
# popup: measured on Rifi Sachdev, 103 distinct products cost 103 fresh SQLite
# connections, 242 statements and **9.9 of the request's 10.2 seconds**, because
# each fallback re-scans the product table on its own.
#
# The work does not need to be done a product at a time. One connection, three
# indexed batched lookups, and — for whatever is still unresolved — ONE scan
# carrying every remaining pattern, instead of one scan per product.
#
# Semantics are preserved exactly, including "shortest title wins", which is
# what `ORDER BY length(title) ASC LIMIT 1` was expressing.
_STYLE_SCAN_ROW_CAP = 600


def _style_title_patterns(title: str) -> list[str]:
    """The same widening word windows the single-product fallback tries."""
    cleaned = _clean_customer_lookup_text(title)
    words = [w for w in re.split(r"[^a-zA-Z0-9]+", cleaned) if len(w) >= 3]
    return [" ".join(words[:width]) for width in range(min(5, len(words)), 1, -1)]



# One query per store per ten minutes, held shortest-title-first. The fuzzy
# style match is a substring test against exactly this list, and a `%pattern%`
# LIKE with no wildcards inside the pattern IS a substring test — so doing it
# here gives the same answer the database gave, without a table scan per line.
_STORE_TITLE_INDEX: dict[str, tuple[float, list]] = {}
_STORE_TITLE_INDEX_TTL_SECONDS = 600


def _store_title_index(store_code: str, store_clause: str, store_params: list, db_path: str) -> list:
    import time

    cached = _STORE_TITLE_INDEX.get(store_code)
    if cached and (time.time() - cached[0]) < _STORE_TITLE_INDEX_TTL_SECONDS:
        return cached[1]
    index: list = []
    try:
        with sqlite3.connect(f"file:{db_path}?mode=ro", uri=True) as conn:
            conn.row_factory = sqlite3.Row
            rows = conn.execute(
                # `store_clause` already begins with " AND", so it appends
                # straight on. Slicing it apart is how an earlier attempt
                # produced " ANDupper(...)", a syntax error that silently
                # emptied the index and made every fuzzy match return None.
                f"SELECT sku, title, handle FROM products "
                f"WHERE coalesce(title, '') != ''{store_clause} "
                f"ORDER BY length(title) ASC",
                store_params,
            ).fetchall()
        index = [(str(r["title"] or "").lower(), r) for r in rows]
    except Exception as exc:  # noqa: BLE001
        log.warning("[CustomerMaster] title index build failed for %s: %s", store_code, exc)
    _STORE_TITLE_INDEX[store_code] = (time.time(), index)
    return index

def resolve_styles_bulk(store: str | None, products: list[dict]) -> dict[int, str | None]:
    """`{id(product): style}` for every product handed in, in a handful of queries.

    Drop-in for calling `_lookup_customer_product_style` in a loop. Keyed by
    object identity so two different lines that happen to share a title still
    each get their answer without the caller building a key.
    """
    resolved: dict[int, str | None] = {}
    pending: list[dict] = []

    # 1. Anything readable without touching the database at all. On a healthy
    #    store this is most of the list.
    for product in products:
        existing = _normalize_customer_style_code(product.get("style_number") or "")
        if _is_customer_style_candidate(existing):
            resolved[id(product)] = existing
            continue
        style = _extract_customer_style_code(
            str(product.get("sku") or product.get("variant_title") or "").strip(),
            str(product.get("title") or "").strip(),
        )
        if style:
            resolved[id(product)] = style
            continue
        pending.append(product)

    if not pending:
        return resolved

    store_code = _normalize_product_lookup_store(store)
    store_clause = ""
    store_params: list[object] = []
    if store_code in {"TDO", "WDO", "KOS", "IM", "IA"}:
        store_clause = " AND upper(store_name) IN (?, ?)"
        store_params.extend([store_code, "IM" if store_code == "IA" else store_code])

    db_path = getattr(settings, "DATA_DB_PATH", None) or getattr(settings, "DB_PATH", "backend/data.db")
    try:
        # ONE read-only connection for the whole batch, not one per product.
        with sqlite3.connect(f"file:{db_path}?mode=ro", uri=True) as conn:
            conn.row_factory = sqlite3.Row

            def batched(column_sql: str, keys: list[str]) -> dict[str, sqlite3.Row]:
                """`{key: row}` for up to a few hundred keys, in chunks SQLite accepts."""
                out: dict[str, sqlite3.Row] = {}
                unique = [k for k in dict.fromkeys(keys) if k]
                for start in range(0, len(unique), 400):
                    chunk = unique[start : start + 400]
                    marks = ",".join("?" for _ in chunk)
                    rows = conn.execute(
                        f"SELECT sku, title, handle, {column_sql} AS match_key FROM products "
                        f"WHERE {column_sql} IN ({marks}){store_clause}",
                        [*chunk, *store_params],
                    ).fetchall()
                    for row in rows:
                        out.setdefault(str(row["match_key"]), row)
                return out

            # 2. By product id, then exact sku, then exact title — all three are
            #    equality tests an index can serve.
            by_id = batched("CAST(product_id AS TEXT)", [str(p.get("product_id") or "").strip() for p in pending])
            still: list[dict] = []
            for product in pending:
                row = by_id.get(str(product.get("product_id") or "").strip())
                style = _style_from_product_row(row) if row else None
                if style:
                    resolved[id(product)] = style
                else:
                    still.append(product)

            by_sku = batched("lower(sku)", [str(p.get("sku") or p.get("variant_title") or "").strip().lower() for p in still])
            pending = []
            for product in still:
                row = by_sku.get(str(product.get("sku") or product.get("variant_title") or "").strip().lower())
                style = _style_from_product_row(row) if row else None
                if style:
                    resolved[id(product)] = style
                else:
                    pending.append(product)

            by_title = batched("lower(title)", [str(p.get("title") or "").strip().lower() for p in pending])
            still = []
            for product in pending:
                row = by_title.get(str(product.get("title") or "").strip().lower())
                style = _style_from_product_row(row) if row else None
                if style:
                    resolved[id(product)] = style
                else:
                    still.append(product)

            # 3. The fuzzy tail. The original SQL ORs every width together and
            #    takes the SHORTEST matching title overall — not the widest
            #    window that happens to match. Getting that subtly wrong is not
            #    a rounding error: an early version of this batch tried widest
            #    window first and disagreed with the per-product answer on
            #    **230 of 2,609 lines**, quietly relabelling one dress as
            #    another. So the ordering rule is reproduced exactly, against a
            #    per-store title list held in memory.
            #
            #    Deduped by TITLE, because this branch reads nothing else — the
            #    same dress in nine sizes is one lookup, not nine.
            titles_needed: dict[str, list[dict]] = {}
            for product in still:
                key = str(product.get("title") or "").strip().lower()
                if key:
                    titles_needed.setdefault(key, []).append(product)
            if titles_needed:
                index = _store_title_index(store_code, store_clause, store_params, db_path)
                for _, group in titles_needed.items():
                    patterns = _style_title_patterns(str(group[0].get("title") or ""))
                    if not patterns:
                        continue
                    # Shortest-first, so the first row matching ANY pattern is
                    # the row `ORDER BY length(title) ASC LIMIT 1` returned.
                    hit = None
                    for lower_title, row in index:
                        if any(pattern in lower_title for pattern in patterns):
                            hit = row
                            break
                    style = _style_from_product_row(hit) if hit else None
                    if style:
                        for product in group:
                            resolved[id(product)] = style
    except Exception as exc:  # noqa: BLE001 - a style is decoration, not the payload
        log.warning("[CustomerMaster] bulk style resolve failed for %s: %s", store, exc)

    for product in products:
        resolved.setdefault(id(product), None)
    return resolved


def _attach_style_numbers_to_top_orders(store: str | None, top_orders_json: Any) -> Any:
    if not top_orders_json:
        return top_orders_json
    try:
        orders = json.loads(top_orders_json) if isinstance(top_orders_json, str) else top_orders_json
    except Exception:
        return top_orders_json
    if not isinstance(orders, list):
        return top_orders_json
    changed = False
    for order in orders:
        if not isinstance(order, dict):
            continue
        products = order.get("products") or []
        if not isinstance(products, list):
            continue
        for product in products:
            if not isinstance(product, dict):
                continue
            style = _lookup_customer_product_style(store, product)
            if style and product.get("style_number") != style:
                product["style_number"] = style
                changed = True
    if isinstance(top_orders_json, str):
        return json.dumps(orders) if changed else top_orders_json
    return orders

def _derive_country(address: str | None, phone: str | None = None) -> str | None:
    if address:
        parts = [part.strip(" \t\r\n,") for part in str(address).split(",") if part.strip(" \t\r\n,")]
        if parts:
            candidate = parts[-1]
            normalized = re.sub(r"\s+", " ", candidate).strip()
            if normalized:
                lowered = normalized.lower()
                if lowered in COUNTRY_ALIASES:
                    return COUNTRY_ALIASES[lowered]
                if not re.search(r"\d", normalized):
                    return normalized
    digits = re.sub(r"\D", "", str(phone or ""))
    for length in (3, 2, 1):
        prefix = digits[:length]
        if prefix in PHONE_COUNTRY_PREFIXES:
            return PHONE_COUNTRY_PREFIXES[prefix]
    return None


def invalidate_customer_master_cache() -> None:
    cache_delete_pattern("customer_master:*")


def _get_live_sync_state() -> dict[str, Any]:
    with _LIVE_SYNC_LOCK:
        return dict(_LIVE_SYNC_STATE)


def mark_live_sync_failed(error: str) -> None:
    ts = datetime.now(timezone.utc).isoformat()
    _set_live_sync_state(
        running=False,
        done=True,
        error=str(error),
        updated_at=ts,
        completed_at=ts,
    )


def _get_last_sync_time() -> datetime | None:
    """Return the last successful sync timestamp from the settings table."""
    try:
        with get_db() as conn:
            conn.execute("""
                CREATE TABLE IF NOT EXISTS app_settings (
                    key   TEXT PRIMARY KEY,
                    value TEXT
                )
            """)
            row = conn.execute(
                "SELECT value FROM app_settings WHERE key = 'customer_master_last_synced_at'"
            ).fetchone()
            if row and row["value"]:
                return datetime.fromisoformat(row["value"])
    except Exception as e:
        log.warning("[CustomerMaster] Could not read last sync time: %s", e)
    return None


def _set_last_sync_time() -> None:
    """Save current UTC time as the last successful sync timestamp."""
    now = datetime.now(timezone.utc).isoformat()
    try:
        with get_db() as conn:
            conn.execute("""
                CREATE TABLE IF NOT EXISTS app_settings (
                    key   TEXT PRIMARY KEY,
                    value TEXT
                )
            """)
            conn.execute(
                "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('customer_master_last_synced_at', ?)",
                (now,)
            )
            conn.commit()
    except Exception as e:
        log.warning("[CustomerMaster] Could not save sync time: %s", e)


def get_sync_status() -> dict[str, Any]:
    """Freshness is the oldest successful store, never another store's row stamp."""
    _ensure_schema_for_read()
    with get_db() as conn:
        states = sync_state.store_states(conn)
        lease_active = bool(conn.execute("SELECT 1 FROM customer_master_sync_lease WHERE expires_at>?", (time.time(),)).fetchone())
    expected = {SHEET_PRIMARY_STORE, *API_PRIMARY_STORES}
    successes = [snapshots.instant(state["last_success_at"]) for state in states if state.get("last_success_at")]
    last = min(successes) if len(successes) == len(expected) and all(successes) else None
    hours = (datetime.now(timezone.utc) - last).total_seconds() / 3600 if last else None
    live = _get_live_sync_state()
    live["running"] = lease_active
    return {
        "last_synced_at": last.isoformat() if last else None,
        "is_fresh": bool(hours is not None and hours < CACHE_TTL_HOURS and all(state["status"] == "complete" for state in states)),
        "hours_since_sync": round(hours, 2) if hours is not None else None,
        "cache_ttl_hours": CACHE_TTL_HOURS, "live": live, "stores": states,
    }


def _load_product_images_cache() -> None:
    global _PRODUCT_IMAGES_CACHE
    if _PRODUCT_IMAGES_CACHE:
        return
    try:
        with get_db() as conn:
            rows = conn.execute("SELECT store_name, product_id, src FROM product_images ORDER BY position ASC").fetchall()
            for r in rows:
                key = (str(r["store_name"]).strip().lower(), str(r["product_id"]).strip())
                if key not in _PRODUCT_IMAGES_CACHE:
                    _PRODUCT_IMAGES_CACHE[key] = r["src"]
    except Exception as e:
        log.warning("[CustomerMaster] Failed to load product images cache: %s", e)


def _reconcile_api_store(store: str, rows: list[tuple]) -> int:
    """Commit a validated snapshot; archive absent rows without deleting user data."""
    store = store.strip().upper()
    if not rows:
        raise ValueError(f"Refusing empty customer snapshot for {store}; verify store access")
    if any(row[0] != store or not str(row[1] or "").strip() for row in rows):
        raise ValueError(f"Invalid customer identity in {store} snapshot")
    source_ids = [snapshots.row_values(row).get("source_customer_id") for row in rows]
    if any(not value for value in source_ids) or len(set(source_ids)) != len(source_ids):
        raise ValueError(f"Missing or duplicate source customer IDs in {store} snapshot")
    with background_sync_context(), get_db() as conn:
        sync_state.assert_lease(conn)
        kept = snapshots.upsert_snapshot(conn, rows)
        conn.execute("CREATE TEMP TABLE incoming_customer_ids (id INTEGER PRIMARY KEY)")
        conn.executemany("INSERT INTO incoming_customer_ids VALUES (?)", ((cid,) for cid in kept))
        archived = conn.execute("""UPDATE customer_master SET source_active=0
            WHERE store=? AND source_active=1 AND NOT EXISTS (
                SELECT 1 FROM incoming_customer_ids incoming WHERE incoming.id=customer_master.id
            )""", (store,)).rowcount
        conn.execute("DROP TABLE incoming_customer_ids")
    return archived


def _import_faire_service():
    try:
        from faire_service import FaireService
        return FaireService
    except Exception:
        from backend.faire_service import FaireService
        return FaireService
