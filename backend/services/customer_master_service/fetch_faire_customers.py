# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations


def _fetch_faire_customers(
    now_iso: str,
    progress_cb=None,
) -> tuple[list[tuple], int]:
    FaireService = _import_faire_service()
    service = FaireService()
    orders = service.get_orders(excluded_states=("CANCELED",))

    def _safe_float(v: Any) -> float:
        try:
            if isinstance(v, dict):
                v = (
                    v.get("amount")
                    or v.get("value")
                    or v.get("price")
                    or v.get("wholesale_amount")
                    or v.get("retail_amount")
                    or v.get("unit_amount")
                    or v.get("total_amount")
                )
            if isinstance(v, str):
                cleaned = re.sub(r"[^0-9.\-]", "", v)
                v = cleaned or 0.0
            return float(v or 0.0)
        except Exception:
            return 0.0

    def _safe_cents_to_amount(v: Any) -> float:
        try:
            return float(v or 0) / 100.0
        except Exception:
            return 0.0

    def _extract_order_total(order: dict[str, Any]) -> float:
        # 1) common direct order totals
        direct_candidates = [
            order.get("total_amount"),
            order.get("total_price"),
            order.get("amount"),
            order.get("order_total"),
            order.get("total"),
            order.get("subtotal"),
            order.get("wholesale_total"),
        ]
        for candidate in direct_candidates:
            val = _safe_float(candidate)
            if val > 0:
                return val

        # 2) cents-style fields
        cents_candidates = [
            order.get("total_amount_cents"),
            order.get("amount_cents"),
            order.get("total_price_cents"),
            order.get("order_total_cents"),
        ]
        for candidate in cents_candidates:
            val = _safe_cents_to_amount(candidate)
            if val > 0:
                return val

        # 3) line-item fallback
        total = 0.0
        for item in (order.get("items") or []):
            qty = int(item.get("quantity") or 1)
            line_candidates = [
                item.get("line_total"),
                item.get("total_amount"),
                item.get("line_price"),
                item.get("amount"),
            ]
            line_val = 0.0
            for candidate in line_candidates:
                line_val = _safe_float(candidate)
                if line_val > 0:
                    break
            if line_val <= 0:
                unit_candidates = [
                    item.get("price"),
                    item.get("unit_price"),
                    item.get("wholesale_price"),
                    item.get("retail_price"),
                    item.get("amount"),
                ]
                unit_val = 0.0
                for candidate in unit_candidates:
                    unit_val = _safe_float(candidate)
                    if unit_val > 0:
                        break
                if unit_val <= 0:
                    cents_unit_candidates = [
                        item.get("price_cents"),
                        item.get("unit_price_cents"),
                        item.get("wholesale_price_cents"),
                        item.get("retail_price_cents"),
                        item.get("amount_cents"),
                    ]
                    for candidate in cents_unit_candidates:
                        unit_val = _safe_cents_to_amount(candidate)
                        if unit_val > 0:
                            break
                line_val = unit_val * max(qty, 1)
            total += max(line_val, 0.0)
        return round(total, 2)

    def _pick(*values: Any) -> str | None:
        for value in values:
            if isinstance(value, str) and value.strip():
                return value.strip()
        return None

    def _address_text(addr: dict[str, Any] | None) -> str | None:
        if not isinstance(addr, dict):
            return None
        parts = [
            addr.get("address1") or addr.get("line1"),
            addr.get("address2") or addr.get("line2"),
            addr.get("city"),
            addr.get("province") or addr.get("state") or addr.get("state_code"),
            addr.get("zip") or addr.get("postal_code"),
            addr.get("country"),
        ]
        txt = ", ".join(str(p).strip() for p in parts if str(p or "").strip())
        return txt or None

    by_customer: dict[str, dict[str, Any]] = {}
    order_detail_cache: dict[str, dict[str, Any] | None] = {}
    faire_variants_by_sku: dict[str, dict[str, Any]] = {}
    try:
        raw_variants_by_sku = service.get_variants_by_sku()
        for sku_key, variant in (raw_variants_by_sku or {}).items():
            if not isinstance(variant, dict):
                continue
            for candidate in (sku_key, variant.get("raw_sku"), variant.get("display_sku"), variant.get("sku")):
                normalized = str(candidate or "").strip()
                if normalized:
                    faire_variants_by_sku[normalized.upper()] = variant
                    if normalized[:2].upper() == "DD":
                        faire_variants_by_sku[normalized[2:].upper()] = variant
    except Exception as exc:
        log.warning("[CustomerMaster] Faire variant lookup unavailable: %s", exc)
    total_orders = len(orders)
    for idx, order in enumerate(orders, start=1):
        retailer = order.get("retailer") or {}
        customer = order.get("customer") or {}
        shipping = order.get("shipping_address") or order.get("ship_to") or {}
        billing = order.get("billing_address") or {}
        addr = order.get("address") or {}

        customer_full_name = " ".join(
            p.strip() for p in [str(customer.get("first_name") or ""), str(customer.get("last_name") or "")]
            if p and p.strip()
        ).strip()

        email = _pick(
            order.get("retailer_email"),
            retailer.get("email"),
            customer.get("email"),
            shipping.get("email"),
            billing.get("email"),
            order.get("customer_email"),
        )
        name = _pick(
            order.get("retailer_name"),
            retailer.get("name"),
            customer_full_name,
            addr.get("name"),
            order.get("buyer_name"),
            order.get("customer_name"),
        )
        company = _pick(
            order.get("retailer_company_name"),
            retailer.get("company"),
            addr.get("company_name"),
            shipping.get("company"),
            billing.get("company"),
        )
        if not name:
            name = company or (email.split("@")[0] if email else None) or str(order.get("id") or "").strip()
        if not name:
            continue

        phone = _pick(
            order.get("retailer_phone"),
            addr.get("phone_number"),
            shipping.get("phone"),
            billing.get("phone"),
        )
        address = _address_text(shipping) or _address_text(billing) or _address_text(addr)

        order_id = str(order.get("id") or "").strip()
        # Fetch per-order detail when any core contact field is missing,
        # including email (if Faire provides it in detailed payload).
        if order_id and (not email or not phone or not company or not address):
            if order_id not in order_detail_cache:
                try:
                    order_detail_cache[order_id] = service.get_order(order_id)
                except Exception:
                    order_detail_cache[order_id] = None
            detailed = order_detail_cache.get(order_id) or {}
            detailed_retailer = detailed.get("retailer") or {}
            detailed_customer = detailed.get("customer") or {}
            detailed_shipping = detailed.get("shipping_address") or detailed.get("ship_to") or {}
            detailed_billing = detailed.get("billing_address") or {}
            detailed_addr = detailed.get("address") or {}
            detailed_customer_full_name = " ".join(
                p.strip() for p in [
                    str(detailed_customer.get("first_name") or ""),
                    str(detailed_customer.get("last_name") or ""),
                ] if p and p.strip()
            ).strip()
            if not email:
                email = _pick(
                    detailed.get("retailer_email"),
                    detailed_retailer.get("email"),
                    detailed_customer.get("email"),
                    detailed_shipping.get("email"),
                    detailed_billing.get("email"),
                    detailed.get("customer_email"),
                )
            if not name:
                name = _pick(
                    detailed.get("retailer_name"),
                    detailed_retailer.get("name"),
                    detailed_customer_full_name,
                    detailed_addr.get("name"),
                    detailed.get("buyer_name"),
                    detailed.get("customer_name"),
                )
            if not company:
                company = _pick(
                    detailed.get("retailer_company_name"),
                    detailed_retailer.get("company"),
                    detailed_addr.get("company_name"),
                    detailed_shipping.get("company"),
                    detailed_billing.get("company"),
                )
            if not phone:
                phone = _pick(
                    detailed.get("retailer_phone"),
                    detailed_addr.get("phone_number"),
                    detailed_shipping.get("phone"),
                    detailed_billing.get("phone"),
                )
            if not address:
                address = _address_text(detailed_shipping) or _address_text(detailed_billing) or _address_text(detailed_addr)

        retailer_id = order.get("retailer_id") or retailer.get("id") or customer.get("id")
        customer_key = "faire:" + str(retailer_id) if retailer_id else "faire-email:" + (email or "").lower().strip() if email else "faire-name:" + name.strip().lower()
        rec = by_customer.setdefault(
            customer_key,
            {
                "source_customer_id": customer_key,
                "name": name,
                "email": email,
                "phone": phone,
                "company": company,
                "address": address,
                "orders_count": 0,
                "total_spend": 0.0,
                "top_order_name": None,
                "top_order_value": 0.0,
                "top_orders": [],
                "daily": {},
                "last_order_date": None,
                "first_order_date": None,
            },
        )
        rec["orders_count"] += 1
        if email and not rec.get("email"):
            rec["email"] = email
        if phone and not rec.get("phone"):
            rec["phone"] = phone
        if company and not rec.get("company"):
            rec["company"] = company
        if address and not rec.get("address"):
            rec["address"] = address

        order_total = _extract_order_total(order)
        rec["total_spend"] += order_total
        order_name = (
            str(order.get("display_id") or "").strip()
            or str(order.get("id") or "").strip()
            or f"faire-{rec['orders_count']}"
        )
        created_date = str(order.get("created_at") or "")[:10] or None
        financial_status = str(order.get("state") or "").strip().lower()
        if created_date:
            bucket = rec["daily"].setdefault(created_date, {"date": created_date, "revenue": 0.0, "orders": 0})
            bucket["revenue"] += order_total
            bucket["orders"] += 1
            if not rec["last_order_date"] or created_date > rec["last_order_date"]:
                rec["last_order_date"] = created_date
            if not rec["first_order_date"] or created_date < rec["first_order_date"]:
                rec["first_order_date"] = created_date
        if order_total > float(rec["top_order_value"] or 0.0):
            rec["top_order_value"] = order_total
            rec["top_order_name"] = order_name

        products = []
        raw_items = order.get("items") or []
        for item in raw_items:
            qty = int(item.get("quantity") or 1)
            unit_price = 0.0

            line_total_candidates = [
                item.get("line_total"),
                item.get("total_amount"),
                item.get("line_price"),
                item.get("amount"),
            ]
            for candidate in line_total_candidates:
                line_total = _safe_float(candidate)
                if line_total > 0:
                    unit_price = line_total / max(qty, 1)
                    break

            if unit_price <= 0:
                unit_candidates = [
                    item.get("price"),
                    item.get("unit_price"),
                    item.get("wholesale_price"),
                    item.get("retail_price"),
                    item.get("amount"),
                ]
                for candidate in unit_candidates:
                    unit_price = _safe_float(candidate)
                    if unit_price > 0:
                        break

            if unit_price <= 0:
                cents_candidates = [
                    item.get("price_cents"),
                    item.get("unit_price_cents"),
                    item.get("wholesale_price_cents"),
                    item.get("retail_price_cents"),
                    item.get("amount_cents"),
                ]
                for candidate in cents_candidates:
                    unit_price = _safe_cents_to_amount(candidate)
                    if unit_price > 0:
                        break

            raw_sku = str(item.get("sku") or item.get("variant_sku") or "").strip()
            sku_lookup = raw_sku.upper()
            variant_lookup = faire_variants_by_sku.get(sku_lookup) or faire_variants_by_sku.get(sku_lookup[2:] if sku_lookup.startswith("DD") else sku_lookup)
            product_id = (
                item.get("product_id")
                or item.get("productId")
                or item.get("product_token")
                or item.get("productToken")
                or (variant_lookup or {}).get("product_id")
            )
            variant_id = (
                item.get("variant_id")
                or item.get("variantId")
                or item.get("product_variant_id")
                or item.get("productVariantId")
                or (variant_lookup or {}).get("id")
            )
            products.append(
                {
                    "title": item.get("product_name") or item.get("title") or item.get("name") or (variant_lookup or {}).get("product_name") or "Faire Item",
                    "variant_title": raw_sku,
                    "quantity": qty,
                    "price": round(unit_price, 2) if unit_price > 0 else 0.0,
                    "image_url": None,
                    "product_id": str(product_id).strip() if product_id else None,
                    "variant_id": str(variant_id).strip() if variant_id else None,
                }
            )

        # Faire can omit item-level prices; if all are zero, apportion order total by quantity.
        if products and order_total > 0 and all(float(p.get("price") or 0) <= 0 for p in products):
            total_qty = sum(int(p.get("quantity") or 1) for p in products) or 1
            fallback_unit = round(order_total / total_qty, 2)
            for p in products:
                p["price"] = fallback_unit
        rec["top_orders"].append(
            {
                "order_name": order_name,
                "created_at": created_date,
                "revenue": round(order_total, 2),
                "currency": order.get("currency") or "USD",
                "financial_status": financial_status,
                "products": products,
            }
        )
        if progress_cb and (idx == total_orders or idx % 50 == 0):
            try:
                progress_cb(idx, total_orders)
            except Exception:
                pass

    rows: list[tuple] = []
    for rec in by_customer.values():
        top_orders = sorted(rec["top_orders"], key=lambda x: float(x.get("revenue") or 0.0), reverse=True)
        revenue_daily = [rec["daily"][d] for d in sorted(rec["daily"].keys())]
        spend = round(float(rec["total_spend"] or 0.0), 2)
        orders_count = int(rec["orders_count"] or 0)
        aov = round(spend / orders_count, 2) if orders_count > 0 else None

        rows.append(
            (
                "FAIRE",
                rec["name"],
                rec.get("email"),
                rec.get("phone"),
                rec.get("company"),
                rec.get("address"),
                _derive_country(rec.get("address"), rec.get("phone")),
                None,
                spend,
                aov,
                orders_count if orders_count > 0 else None,
                rec.get("last_order_date"),
                None,
                None,
                None,
                None,
                None,
                spend if spend > 0 else None,
                orders_count if orders_count > 0 else None,
                rec.get("top_order_name"),
                round(float(rec.get("top_order_value") or 0.0), 2) if rec.get("top_order_name") else None,
                json.dumps(revenue_daily) if revenue_daily else None,
                json.dumps(_stamp_style_numbers("FAIRE", top_orders)) if top_orders else None,
                rec.get("first_order_date"),
                now_iso,
                now_iso,
                {"source_customer_id": rec["source_customer_id"]},
            )
        )
    return rows, 0


def _fetch_shopify_store_customers(
    store: str,
    now_iso: str,
    progress_cb=None,
    customer_emails: set[str] | None = None,
    customer_ids: set[str] | None = None,
) -> tuple[list[tuple], int]:
    from services.shopify_service import get_creds_with_valid_token

    store_code = str(store or "").strip().upper()
    store_key = "im" if store_code == "IA" else store_code.lower()
    if not store_key:
        return [], 0

    creds = get_creds_with_valid_token(store_key)
    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    endpoint = f"https://{creds['shop_domain']}/admin/api/{api_version}/graphql.json"
    headers = {"X-Shopify-Access-Token": creds["access_token"], "Content-Type": "application/json"}

    def _graphql(query: str, variables: dict[str, Any]) -> dict[str, Any]:
        nonlocal creds, endpoint, headers
        payload = {"query": query, "variables": variables}
        last_exc: Exception | None = None
        for attempt in range(3):
            try:
                resp = requests.post(endpoint, headers=headers, json=payload, timeout=45)
                if resp.status_code == 401:
                    fresh_creds = _refresh_shopify_customer_creds_after_auth_failure(store_key, creds)
                    if fresh_creds:
                        creds = fresh_creds
                        api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
                        endpoint = f"https://{creds['shop_domain']}/admin/api/{api_version}/graphql.json"
                        headers = {"X-Shopify-Access-Token": creds["access_token"], "Content-Type": "application/json"}
                        resp = requests.post(endpoint, headers=headers, json=payload, timeout=45)
                if resp.status_code == 429:
                    retry_after = int(resp.headers.get("Retry-After", "2") or 2)
                    time.sleep(max(1, retry_after))
                    continue
                resp.raise_for_status()
                data = resp.json() if resp.content else {}
                if data.get("errors"):
                    codes = {str((error.get("extensions") or {}).get("code") or "GRAPHQL_ERROR") for error in data["errors"]}
                    if codes == {"THROTTLED"} and attempt < 2:
                        cost = (data.get("extensions") or {}).get("cost") or {}
                        throttle = cost.get("throttleStatus") or {}
                        delay = max(1, (float(cost.get("requestedQueryCost") or 1) - float(throttle.get("currentlyAvailable") or 0)) / max(float(throttle.get("restoreRate") or 1), 1))
                        time.sleep(min(delay, 60))
                        continue
                    raise RuntimeError("Shopify GraphQL: " + ", ".join(sorted(codes)))
                if not isinstance(data.get("data"), dict):
                    raise RuntimeError("Shopify returned no GraphQL data")
                return data["data"]
            except Exception as exc:
                last_exc = exc
                if attempt < 2:
                    time.sleep(attempt + 1)
                    continue
        raise last_exc or RuntimeError("GraphQL request failed")

    customers = shopify_snapshot.customers(_graphql)
    if customer_emails is not None:
        customers = [customer for customer in customers
                     if customer.get("id") in (customer_ids or set())
                     or str(customer.get("email") or "").strip().lower() in customer_emails]
    try:
        scope_data = _graphql("{ currentAppInstallation { accessScopes { handle } } }", {})
        scopes = {scope["handle"] for scope in (scope_data.get("currentAppInstallation") or {}).get("accessScopes", [])}
        has_all_orders = "read_all_orders" in scopes
    except Exception:
        has_all_orders = False

    def _compute_api_risk_flag(order_details: dict[str, Any], orders_count: int) -> str | None:
        top_orders = order_details.get("top_orders") or []
        revenue_daily = order_details.get("revenue_daily") or []
        statuses = [str(o.get("financial_status") or "").strip().lower() for o in top_orders if isinstance(o, dict)]

        if any(("chargeback" in s) or ("dispute" in s) for s in statuses):
            return "Chargeback/Dispute Signal"

        refunded = sum(1 for s in statuses if "refund" in s)
        total_for_rate = max(len(statuses), int(orders_count or 0), 1)
        refund_rate = int(round((refunded / total_for_rate) * 100))
        if refunded >= 2 and refund_rate >= 50:
            return f"High Return Rate ({refund_rate}%)"

        max_daily_orders = 0
        for day in revenue_daily:
            try:
                max_daily_orders = max(max_daily_orders, int(day.get("orders") or 0))
            except Exception:
                continue
        if int(orders_count or 0) >= 10 and max_daily_orders >= 4:
            return "Velocity Anomaly"
        return None

    _load_product_images_cache()
    rows: list[tuple] = []
    skipped = 0
    total_customers = len(customers)
    for idx, cust in enumerate(customers, start=1):
        first = str(cust.get("firstName") or "").strip()
        last = str(cust.get("lastName") or "").strip()
        email = str(cust.get("email") or "").strip() or None
        customer_name = f"{first} {last}".strip() or (email.split("@")[0] if email else "")
        if not customer_name:
            cid = str(_gid_num(cust.get("id")) or cust.get("id") or "").strip()
            customer_name = f"{store_code}-customer-{cid}" if cid else ""
        if not customer_name:
            skipped += 1
            continue

        phone = _customer_phone(cust)
        default_address = cust.get("default_address") or {}
        if not default_address:
            default_address = cust.get("defaultAddress") or {}
        form_fields = snapshots.note_fields(cust.get("note"))
        company = str(default_address.get("company") or form_fields.get("company") or form_fields.get("company_name") or "").strip() or None
        address_parts = [
            default_address.get("address1"),
            default_address.get("address2"),
            default_address.get("city"),
            default_address.get("province"),
            default_address.get("zip"),
            default_address.get("country"),
        ]
        address = ", ".join(str(p).strip() for p in address_parts if str(p or "").strip()) or None

        spent_node = cust.get("amountSpent") or {}
        try:
            spend = float(spent_node["amount"])
        except (KeyError, TypeError, ValueError):
            spend = None
        try:
            orders_count = int(cust["numberOfOrders"])
            summary_valid = orders_count >= 0
        except (KeyError, TypeError, ValueError):
            orders_count = 0
            summary_valid = False
        aov = round(spend / orders_count, 2) if orders_count > 0 and spend is not None else None
        inline_orders = ((cust.get("orders") or {}).get("edges") or [])
        orders = []
        order_error = None
        try:
            if cust.get("_orders_error"):
                raise ValueError(cust["_orders_error"])
            if not summary_valid:
                raise ValueError("Customer order count missing or invalid")
            if orders_count > 0 or inline_orders:
                orders = shopify_snapshot.customer_orders(_graphql, cust["id"])
                if len(orders) < orders_count:
                    raise ValueError("Order history is shorter than Shopify's lifetime count; verify read_all_orders access")
                registered = snapshots.instant(cust.get("createdAt"))
                if not has_all_orders and (registered is None or (snapshots.instant(now_iso) - registered).days >= 60):
                    raise ValueError("read_all_orders access is required to verify historical order metrics")
            elif (cust.get("orders") or {}).get("pageInfo", {}).get("hasNextPage") is not False:
                raise ValueError("Order summary is incomplete")
        except Exception as exc:
            order_error = str(exc) if isinstance(exc, ValueError) else "Shopify order request failed; retry sync"
            orders = []

        if not phone:
            # Newest order first: the number the customer last gave at checkout.
            for o in orders:
                candidates = (o.get("phone"), (o.get("shippingAddress") or {}).get("phone"),
                              (o.get("billingAddress") or {}).get("phone"))
                phone = next((str(v).strip() for v in candidates if str(v or "").strip()), None)
                if phone:
                    break

        last_order = str((orders[0].get("createdAt") if orders else "") or "")[:10] or None
        revenue = 0.0
        top_order_name = None
        top_order_value = 0.0
        daily: dict[str, dict[str, Any]] = {}
        top_orders: list[dict[str, Any]] = []
        first_order_date = str((orders[-1].get("createdAt") if orders else "") or "")[:10] or None
        for o in orders:
            # Net payment is only meaningful once money has arrived. A pending
            # (unpaid / payment-terms) order has net 0 but is still a sale, so
            # it is valued at its current total, the way Shopify's
            # "Amount spent" counts it.
            unpaid = str(o.get("displayFinancialStatus") or "").upper() in {"PENDING", "AUTHORIZED", "PARTIALLY_PAID"}
            uses_net = bool(o.get("netPaymentSet")) and not unpaid
            money = _order_money({**o, "currentTotalPriceSet": o.get("netPaymentSet") if uses_net else o.get("currentTotalPriceSet")})
            # Only USD totals are summed. A non-convertible order is still shown
            # on its own row, but it must not silently inflate a dollar total.
            total = money["usd"] if money["usd"] is not None else 0.0
            revenue += total
            if total > top_order_value:
                top_order_value = total
                top_order_name = o.get("name") or f"#{_gid_num(o.get('id')) or ''}"
            day = str(o.get("createdAt") or "")[:10]
            if day:
                bucket = daily.setdefault(day, {"date": day, "revenue": 0.0, "orders": 0})
                bucket["revenue"] += total
                bucket["orders"] += 1
            line_edges = ((o.get("lineItems") or {}).get("edges") or [])
            products = []
            for le in line_edges:
                li = le.get("node") or {}
                # Same two-sided money problem as the order total: a line
                # priced Ft93,100 was being stored as 93100 and printed "$".
                line_money = _money_pair(li.get("discountedUnitPriceAfterAllDiscountsSet"))
                if line_money["usd"] is None and money.get("fx_rate"):
                    # Same order, same rate — dividing the charged price by it
                    # gives the true USD unit price, not an approximation.
                    line_money["usd"] = round(line_money["paid_amount"] / money["fx_rate"], 2)
                    line_money["needs_fx"] = False
                variant_node = li.get("variant") or {}
                product_gid = (li.get("product") or {}).get("id") or (variant_node.get("product") or {}).get("id")
                product_id = _gid_num(product_gid)
                variant_id = _gid_num(variant_node.get("id"))
                image_url = (li.get("image") or {}).get("url")
                if not image_url and product_id:
                    image_url = _PRODUCT_IMAGES_CACHE.get((store_code.lower(), str(product_id)))
                # `price` is the USD unit price the dashboard adds up. When
                # Shopify gives no USD side it stays 0 rather than silently
                # becoming a foreign number wearing a dollar sign; the figure
                # the customer was charged is kept beside it either way.
                price = line_money["usd"] if line_money["usd"] is not None else 0.0
                # The pre-discount unit price, kept only when a discount really
                # lowered it, so the sheet can strike it through like Shopify.
                original_money = _money_pair(li.get("originalUnitPriceSet"))
                original_usd = original_money["usd"]
                if original_usd is None and money.get("fx_rate") and original_money["paid_amount"]:
                    original_usd = round(original_money["paid_amount"] / money["fx_rate"], 2)
                products.append(
                    {
                        "title": li.get("title") or "Unknown Product",
                        "variant_title": li.get("variantTitle") or "",
                        "sku": li.get("sku") or "",
                        "quantity": li.get("quantity") or 1,
                        "price": price,
                        "original_price": original_usd if original_usd and price and original_usd > price + 0.004 else None,
                        # A catalog line whose product Shopify no longer has.
                        "product_deleted": product_id is None and bool(str(li.get("sku") or "").strip()),
                        "paid_price": line_money["paid_amount"],
                        "paid_currency": line_money["paid_currency"],
                        "needs_fx": line_money["needs_fx"],
                        "image_url": image_url,
                        "product_id": product_id,
                        "variant_id": variant_id,
                    }
                )
            top_orders.append(
                {
                    "order_name": o.get("name") or f"#{_gid_num(o.get('id')) or ''}",
                    "id": o.get("id"),
                    "created_at": str(o.get("createdAt") or ""),
                    # `revenue` stays the USD figure the dashboard adds up.
                    # `paid_amount`/`paid_currency` keep what the customer was
                    # actually charged, so the UI can show "$430.38" with
                    # "Ft132,425.00 HUF" beneath it exactly as Shopify does.
                    "revenue": total,
                    "revenue_basis": "net_payment" if uses_net else "order_total",
                    "gross_received": _money_pair(o.get("totalReceivedSet"))["usd"] if o.get("totalReceivedSet") else None,
                    "refunded_amount": _money_pair(o.get("totalRefundedSet"))["usd"] if o.get("totalRefundedSet") else None,
                    "currency": "USD" if money["usd"] is not None else money["paid_currency"],
                    "paid_amount": money["paid_amount"],
                    "paid_currency": money["paid_currency"],
                    "needs_fx": money["needs_fx"],
                    "fx_rate": money.get("fx_rate"),
                    "financial_status": str(o.get("displayFinancialStatus") or ""),
                    "products": products,
                }
            )
        top_orders = sorted(top_orders, key=lambda x: float(x.get("revenue") or 0.0), reverse=True)
        # Draft payments carry one custom line; go and get what the draft
        # actually contained. Cached per reference, and fails soft.
        _attach_draft_details(store_code, top_orders)
        revenue_daily = [
            {"date": d, "revenue": round(v["revenue"], 2), "orders": v["orders"]}
            for d, v in sorted(daily.items())
        ]
        order_details = {
            "revenue_generated": round(revenue, 2),
            "orders_count": orders_count or len(orders),
            "top_order_name": top_order_name,
            "top_order_value": round(top_order_value, 2) if top_order_name else None,
            "revenue_daily": revenue_daily,
            "top_orders": top_orders,
            "first_order_date": first_order_date,
        }
        revenue_generated = order_details.get("revenue_generated")
        if revenue_generated is None:
            revenue_generated = spend if spend is not None and spend > 0 else None
        enriched_orders_count = order_details.get("orders_count")
        if enriched_orders_count is None:
            enriched_orders_count = orders_count if orders_count > 0 else None
        anomaly_risk = _compute_api_risk_flag(order_details, int(enriched_orders_count or orders_count or 0))

        metadata = {
            "source_customer_id": cust["id"], "registered_at": cust.get("createdAt"),
            "source_updated_at": cust.get("updatedAt"),
            "customer_city": default_address.get("city"), "customer_province": default_address.get("province"),
            "customer_zip": default_address.get("zip"),
            "source_currency": spent_node.get("currencyCode"),
            "lifetime_spend": spend, "lifetime_orders_count": orders_count if summary_valid else None,
            "order_metrics_status": "complete", "order_metrics_error": None,
            "order_history_status": "partial",
        }
        if not order_error:
            try:
                metadata.update(snapshots.order_history_metrics(top_orders))
                metadata["order_history_status"] = "complete"
                # Orders can arrive while a large store import is running.
                # Use collection completion, so those orders count in both
                # frequency and rolling spend in the same snapshot.
                metrics_at = max(snapshots.instant(now_iso), datetime.now(timezone.utc)).isoformat()
                metadata.update(snapshots.order_metrics(top_orders, metrics_at))
            except ValueError as exc:
                order_error = str(exc)
        if not snapshots.instant(metadata["registered_at"]):
            metadata["registered_at"] = None
            order_error = order_error or "Customer registration timestamp missing or invalid"
        if order_error:
            metadata.update(order_metrics_status="partial", order_metrics_error=order_error)

        rows.append((
            store_code,
            customer_name,
            email,
            phone,
            company,
            address,
            _derive_country(address, phone),
            None,  # primary_persona
            spend,
            aov,
            orders_count if orders_count > 0 else None,
            last_order,
            None,  # health_status
            anomaly_risk,
            None,  # recommendation
            None,  # manager_notes
            None,  # agent_notes
            revenue_generated,
            enriched_orders_count,
            order_details.get("top_order_name"),
            order_details.get("top_order_value"),
            json.dumps(order_details.get("revenue_daily")) if order_details.get("revenue_daily") else None,
            json.dumps(_stamp_style_numbers(store_code, order_details.get("top_orders"))) if order_details.get("top_orders") else None,
            order_details.get("first_order_date"),
            now_iso,
            now_iso,
            metadata,
        ))
        if progress_cb and (idx == total_customers or idx % 25 == 0):
            try:
                progress_cb(idx, total_customers)
            except Exception:
                pass
    return rows, skipped


# ── read-path schema guard ────────────────────────────────────
# `_ensure_table()` below is the writers' entry point: it reconciles the schema
# AND backfills legacy rows, which means table scans and UPDATEs. It was being
# called at the top of every read, so each list request paid ~20 PRAGMA/ALTER
# checks, six CREATE INDEX statements, a full scan for rows missing a country,
# an UPDATE over created_at, and a scan plus a Python loop over every row
# missing a first_order_date — all before a single customer was fetched.
#
# Reads need the schema to exist; they do not need it reconciled again on every
# keystroke. This runs the cheap, idempotent half once per process and leaves
# the backfills to the writers that actually create rows needing them, so no
# write behaviour changes.
_SCHEMA_READY = False


# Columns and tables a read needs. When they are already present, confirming
# that must stay a read: `_ensure_table` takes a write lock, scans the whole
# customer list, and backfills rows. A status check that did that failed with
# "database is locked" whenever inventory sync (or any other writer) was in
# the middle of a transaction.
_READ_SCHEMA_TABLES = (
    "customer_master",
    "customer_master_custom_columns",
    "customer_master_custom_values",
    "customer_master_sync_stores",
    "customer_master_sync_lease",
)
_READ_SCHEMA_COLUMNS = frozenset({
    "created_at", "first_order_date", "customer_email", "customer_phone",
    "customer_company", "customer_address", "customer_country",
    "customer_since_override", "customer_company_override", "customer_email_override",
    "customer_phone_override", "customer_address_override", "customer_country_override",
    "customer_company_override_auto", "communication_preference", "communication_notes",
    "customer_links", "manager_notes", "agent_notes", "shopify_revenue_generated",
    "shopify_orders_count", "shopify_top_order_name", "shopify_top_order_value",
    "shopify_revenue_daily", "shopify_top_orders", "draft_order_count", "draft_refs",
    *snapshots.EXTRA_COLUMNS,
})


def _schema_is_readable(conn) -> bool:
    present = {
        row[0]
        for row in conn.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ({})".format(
                ",".join("?" for _ in _READ_SCHEMA_TABLES)
            ),
            _READ_SCHEMA_TABLES,
        )
    }
    if present != set(_READ_SCHEMA_TABLES):
        return False
    columns = {row["name"] for row in conn.execute("PRAGMA table_info(customer_master)")}
    if not _READ_SCHEMA_COLUMNS.issubset(columns):
        return False
    state_columns = {row["name"] for row in conn.execute("PRAGMA table_info(customer_master_sync_stores)")}
    return "run_owner" in state_columns


def _ensure_schema_for_read() -> None:
    """Make sure the tables a read needs already exist. Once per process, then free."""
    global _SCHEMA_READY
    if _SCHEMA_READY:
        return
    with get_db() as conn:
        if _schema_is_readable(conn):
            _SCHEMA_READY = True
            return
    _ensure_table()
    _SCHEMA_READY = True

    # NOTE: an index on `shopify_customers(lower(trim(email)))` was tried here
    # and deliberately removed. Measured on the real database (11,491 customers,
    # 19,273 shopify_customers), it did nothing for the rewritten query —
    # 389ms without it, 398ms with — because the `IN (SELECT ...)` subquery is
    # materialised rather than probed per row. It also made the *old* whole-table
    # aggregate materially worse (6.3s → 13.1s) by pushing SQLite onto a poorer
    # plan. The query shape was the fix, not the index; adding one that pays for
    # itself on every write and never gets read would just be cruft.


def _ensure_table() -> None:
    with get_db() as conn:
        snapshots.migrate_identity(conn)
        # Serialize the column checks with their ALTERs across worker processes.
        # Otherwise two simultaneous startups can both observe a missing column.
        if not conn.in_transaction:
            conn.execute("BEGIN IMMEDIATE")
        conn.execute("""
            CREATE TABLE IF NOT EXISTS customer_master (
                id               INTEGER PRIMARY KEY AUTOINCREMENT,
                store            TEXT,
                customer_name    TEXT,
                customer_email   TEXT,
                customer_phone   TEXT,
                customer_company TEXT,
                customer_address TEXT,
                customer_country TEXT,
                communication_preference TEXT,
                communication_notes TEXT,
                customer_links TEXT,
                primary_persona  TEXT,
                total_spend_365d REAL,
                aov              REAL,
                frequency        INTEGER,
                last_order_date  TEXT,
                health_status    TEXT,
                anomaly_risk     TEXT,
                recommendation   TEXT,
                manager_notes    TEXT,
                agent_notes      TEXT,
                shopify_revenue_generated REAL,
                shopify_orders_count INTEGER,
                shopify_top_order_name TEXT,
                shopify_top_order_value REAL,
                shopify_revenue_daily TEXT,
                shopify_top_orders TEXT,
                created_at       TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
                first_order_date TEXT,
                synced_at        TEXT DEFAULT (datetime('now'))
            )
        """)
        snapshots.ensure_snapshot_schema(conn)
        existing = {row["name"] for row in conn.execute("PRAGMA table_info(customer_master)").fetchall()}
        if "created_at" not in existing:
            conn.execute("ALTER TABLE customer_master ADD COLUMN created_at TEXT")
        if "first_order_date" not in existing:
            conn.execute("ALTER TABLE customer_master ADD COLUMN first_order_date TEXT")
        if "customer_email" not in existing:
            conn.execute("ALTER TABLE customer_master ADD COLUMN customer_email TEXT")
        if "customer_phone" not in existing:
            conn.execute("ALTER TABLE customer_master ADD COLUMN customer_phone TEXT")
        if "customer_company" not in existing:
            conn.execute("ALTER TABLE customer_master ADD COLUMN customer_company TEXT")
        if "customer_address" not in existing:
            conn.execute("ALTER TABLE customer_master ADD COLUMN customer_address TEXT")
        if "customer_country" not in existing:
            conn.execute("ALTER TABLE customer_master ADD COLUMN customer_country TEXT")
        # `first_order_date` is RECOMPUTED from the earliest order on every sync,
        # so a hand-typed value written there would be silently reverted the next
        # time one runs. The override is a separate column the sync never touches;
        # the read path prefers it and falls back to the synced date when it is
        # cleared, which is what makes the edit reversible.
        if "customer_since_override" not in existing:
            conn.execute("ALTER TABLE customer_master ADD COLUMN customer_since_override TEXT")
        # ── Profile overrides: the same idea as `customer_since_override` ──
        # Both customer syncs — the Wholesale List sheet and the Shopify API
        # stores — upsert company, email, phone, address and country with
        # `= excluded.<column>` on EVERY run. So a value written into those
        # columns from the dashboard, by a person pressing Save or by the
        # storefront rule, was silently reverted the next time a sync ran.
        #
        # These columns are never named in either upsert. The read path takes
        # an override when it is set and falls back to the synced value when it
        # is NULL, so clearing one hands the field back to the sync.
        #
        # `customer_company_override_auto` records WHO set the company: 1 for
        # the storefront rule, 0 for a person. The rule may replace or withdraw
        # its own value when the storefront changes; it never touches one a
        # person chose.
        for column in (
            "customer_company_override",
            "customer_email_override",
            "customer_phone_override",
            "customer_address_override",
            "customer_country_override",
        ):
            if column not in existing:
                conn.execute(f"ALTER TABLE customer_master ADD COLUMN {column} TEXT")
        if "customer_company_override_auto" not in existing:
            conn.execute("ALTER TABLE customer_master ADD COLUMN customer_company_override_auto INTEGER NOT NULL DEFAULT 0")
        if "communication_preference" not in existing:
            conn.execute("ALTER TABLE customer_master ADD COLUMN communication_preference TEXT")
        if "communication_notes" not in existing:
            conn.execute("ALTER TABLE customer_master ADD COLUMN communication_notes TEXT")
        if "customer_links" not in existing:
            conn.execute("ALTER TABLE customer_master ADD COLUMN customer_links TEXT")
        if "manager_notes" not in existing:
            conn.execute("ALTER TABLE customer_master ADD COLUMN manager_notes TEXT")
        if "agent_notes" not in existing:
            conn.execute("ALTER TABLE customer_master ADD COLUMN agent_notes TEXT")
        if "shopify_revenue_generated" not in existing:
            conn.execute("ALTER TABLE customer_master ADD COLUMN shopify_revenue_generated REAL")
        if "shopify_orders_count" not in existing:
            conn.execute("ALTER TABLE customer_master ADD COLUMN shopify_orders_count INTEGER")
        if "shopify_top_order_name" not in existing:
            conn.execute("ALTER TABLE customer_master ADD COLUMN shopify_top_order_name TEXT")
        if "shopify_top_order_value" not in existing:
            conn.execute("ALTER TABLE customer_master ADD COLUMN shopify_top_order_value REAL")
        if "shopify_revenue_daily" not in existing:
            conn.execute("ALTER TABLE customer_master ADD COLUMN shopify_revenue_daily TEXT")
        if "shopify_top_orders" not in existing:
            conn.execute("ALTER TABLE customer_master ADD COLUMN shopify_top_orders TEXT")
        # ── Draft index ────────────────────────────────────────────────
        # Which of a customer's orders were payments against a wholesale draft.
        # Derived from `shopify_top_orders`, but stored as its own column so the
        # main W-List can filter on it with an indexed integer comparison
        # instead of pattern-matching a JSON blob on every page of every query.
        if "draft_order_count" not in existing:
            conn.execute("ALTER TABLE customer_master ADD COLUMN draft_order_count INTEGER DEFAULT 0")
        if "draft_refs" not in existing:
            conn.execute("ALTER TABLE customer_master ADD COLUMN draft_refs TEXT")
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_cm_draft_count ON customer_master(draft_order_count)"
        )
        try:
            rows = conn.execute(
                """
                SELECT id, customer_address, customer_phone
                FROM customer_master
                WHERE COALESCE(customer_country, '') = ''
                """
            ).fetchall()
            updates = [
                (country, r["id"])
                for r in rows
                for country in [_derive_country(r["customer_address"], r["customer_phone"])]
                if country
            ]
            if updates:
                conn.executemany("UPDATE customer_master SET customer_country = ? WHERE id = ?", updates)
        except Exception:
            pass
        try:
            conn.execute("ALTER TABLE shopify_customers ADD COLUMN phone TEXT")
        except Exception:
            pass
        try:
            conn.execute("ALTER TABLE shopify_customers ADD COLUMN company TEXT")
        except Exception:
            pass
        try:
            conn.execute("ALTER TABLE shopify_customers ADD COLUMN address TEXT")
        except Exception:
            pass
        conn.execute("CREATE INDEX IF NOT EXISTS idx_cm_store ON customer_master(store)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_cm_health ON customer_master(health_status)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_cm_persona ON customer_master(primary_persona)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_cm_spend ON customer_master(total_spend_365d DESC)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_cm_country ON customer_master(customer_country)")
        conn.execute("""
            CREATE TABLE IF NOT EXISTS customer_master_custom_columns (
                id         INTEGER PRIMARY KEY AUTOINCREMENT,
                name       TEXT NOT NULL,
                position   INTEGER NOT NULL DEFAULT 0,
                created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS customer_master_custom_values (
                customer_id INTEGER NOT NULL,
                column_id   INTEGER NOT NULL,
                value       TEXT,
                PRIMARY KEY (customer_id, column_id),
                FOREIGN KEY (customer_id) REFERENCES customer_master(id) ON DELETE CASCADE,
                FOREIGN KEY (column_id) REFERENCES customer_master_custom_columns(id) ON DELETE CASCADE
            )
        """)
        try:
            conn.execute("""
                CREATE INDEX IF NOT EXISTS idx_sc_full_name_norm
                ON shopify_customers(lower(trim(COALESCE(first_name, '') || ' ' || COALESCE(last_name, ''))))
            """)
        except Exception:
            pass
        # Backfill created_at and first_order_date for legacy rows
        try:
            conn.execute("UPDATE customer_master SET created_at = COALESCE(created_at, synced_at) WHERE created_at IS NULL")
            rows = conn.execute(
                "SELECT id, shopify_top_orders, shopify_revenue_daily FROM customer_master WHERE first_order_date IS NULL"
            ).fetchall()
            for r in rows:
                dates = []
                if r["shopify_top_orders"]:
                    try:
                        ords = json.loads(r["shopify_top_orders"])
                        for o in ords:
                            if isinstance(o, dict) and o.get("created_at"):
                                dates.append(o["created_at"])
                    except Exception:
                        pass
                if r["shopify_revenue_daily"]:
                    try:
                        daily = json.loads(r["shopify_revenue_daily"])
                        for d in daily:
                            if isinstance(d, dict) and d.get("date"):
                                dates.append(d["date"])
                    except Exception:
                        pass
                if dates:
                    earliest = sorted(dates)[0][:10]
                    conn.execute("UPDATE customer_master SET first_order_date = ? WHERE id = ?", (earliest, r["id"]))
            conn.commit()
        except Exception as e:
            log.warning("[CustomerMaster] Migration backfill failed: %s", e)
        conn.commit()


def list_customer_master_custom_columns() -> list[dict[str, Any]]:
    _ensure_table()
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT id, name, position, created_at
            FROM customer_master_custom_columns
            ORDER BY position ASC, id ASC
            """
        ).fetchall()
    return [dict(row) for row in rows]


def add_customer_master_custom_column(name: str) -> dict[str, Any]:
    clean_name = str(name or "").strip()
    if not clean_name:
        raise ValueError("Column name cannot be empty")
    _ensure_table()
    with get_db() as conn:
        position = conn.execute(
            "SELECT COALESCE(MAX(position), -1) + 1 AS next_position FROM customer_master_custom_columns"
        ).fetchone()["next_position"]
        cur = conn.execute(
            "INSERT INTO customer_master_custom_columns (name, position) VALUES (?, ?)",
            (clean_name, position),
        )
        conn.commit()
        row = conn.execute(
            "SELECT id, name, position, created_at FROM customer_master_custom_columns WHERE id = ?",
            (cur.lastrowid,),
        ).fetchone()
    invalidate_customer_master_cache()
    return dict(row)


def delete_customer_master_custom_column(column_id: int) -> None:
    _ensure_table()
    with get_db() as conn:
        conn.execute("DELETE FROM customer_master_custom_values WHERE column_id = ?", (int(column_id),))
        conn.execute("DELETE FROM customer_master_custom_columns WHERE id = ?", (int(column_id),))
        conn.commit()
    invalidate_customer_master_cache()


def update_customer_master_custom_value(customer_id: int, column_id: int, value: str) -> None:
    _ensure_table()
    clean_value = str(value or "")
    with get_db() as conn:
        column = conn.execute(
            "SELECT id FROM customer_master_custom_columns WHERE id = ?",
            (int(column_id),),
        ).fetchone()
        customer = conn.execute(
            "SELECT id FROM customer_master WHERE id = ?",
            (int(customer_id),),
        ).fetchone()
        if not column:
            raise ValueError("Column not found")
        if not customer:
            raise ValueError("Customer not found")

        if clean_value.strip():
            conn.execute(
                """
                INSERT INTO customer_master_custom_values (customer_id, column_id, value)
                VALUES (?, ?, ?)
                ON CONFLICT(customer_id, column_id) DO UPDATE SET value = excluded.value
                """,
                (int(customer_id), int(column_id), clean_value),
            )
        else:
            conn.execute(
                "DELETE FROM customer_master_custom_values WHERE customer_id = ? AND column_id = ?",
                (int(customer_id), int(column_id)),
            )
        conn.commit()
    invalidate_customer_master_cache()


def _refresh_tdo_contacts_from_shopify(progress_cb=None) -> dict[str, int]:
    """Keep curated TDO membership; match source IDs first, legacy emails once."""
    with get_db() as conn:
        rows = conn.execute("SELECT id, source_customer_id, lower(trim(customer_email)) AS email FROM customer_master WHERE store='TDO'").fetchall()
    by_source = {row["source_customer_id"]: row["id"] for row in rows if row["source_customer_id"]}
    legacy_by_email: dict[str, list[int]] = {}
    for row in rows:
        if row["email"] and not row["source_customer_id"]:
            legacy_by_email.setdefault(row["email"], []).append(row["id"])
    emails = {email for email, ids in legacy_by_email.items() if len(ids) == 1}
    if not emails and not by_source:
        return {"matched": 0, "updated": 0, "incomplete": len(rows)}
    fetched, skipped = _fetch_shopify_store_customers(
        "TDO", datetime.now(timezone.utc).isoformat(), progress_cb=progress_cb,
        customer_emails=emails, customer_ids=set(by_source),
    )
    counts: dict[str, int] = {}
    for row in fetched:
        email = str(row[2] or "").strip().lower()
        counts[email] = counts.get(email, 0) + 1
    matched = []
    with background_sync_context(), get_db() as conn:
        sync_state.assert_lease(conn)
        for row in fetched:
            email = str(row[2] or "").strip().lower()
            source_id = snapshots.row_values(row)["source_customer_id"]
            cid = by_source.get(source_id)
            if cid is None and email in emails and counts[email] == 1:
                cid = legacy_by_email[email][0]
            if cid is None:
                continue
            conn.execute("UPDATE customer_master SET source_customer_id=? WHERE id=?", (source_id, cid))
            matched.append(row)
        snapshots.upsert_snapshot(conn, matched)
    incomplete = skipped + len(rows) - len(matched) + sum(snapshots.row_values(row).get("order_metrics_status") == "partial" for row in matched)
    return {"matched": len(matched), "updated": len(matched), "incomplete": incomplete}


def _serialized_customer_sync(function):
    @wraps(function)
    def run(*args, **kwargs):
        _ensure_table()
        with sync_state.sync_lease() as acquired:
            if not acquired:
                return {"busy": True, "error": "A customer sync is already running; follow its status"}
            try:
                return function(*args, **kwargs)
            except Exception as exc:
                mark_live_sync_failed(str(exc))
                raise
            finally:
                invalidate_customer_master_cache()
    return run


@_serialized_customer_sync
def sync_customer_master(progress_cb=None, force: bool = False) -> dict[str, Any]:
    """
    Refresh source snapshots and persist per-store completeness in app.db.
    progress_cb(step: str, pct: int) called for SSE streaming.
    If force=False and last sync was within CACHE_TTL_HOURS, skip and return cached status.
    """
    _ensure_table()
    now_iso = datetime.now(timezone.utc).isoformat()
    _set_live_sync_state(
        running=True,
        done=False,
        pct=0,
        step="Starting sync...",
        started_at=now_iso,
        updated_at=now_iso,
        completed_at=None,
        error=None,
    )

    def emit(step: str, pct: int):
        log.info("[CustomerMaster] %s (%d%%)", step, pct)
        _set_live_sync_state(step=step, pct=pct, updated_at=datetime.now(timezone.utc).isoformat())
        if progress_cb:
            progress_cb(step, pct)

    # 24-hour cache guard
    if not force:
        status = get_sync_status()
        if status["is_fresh"]:
            hours = status.get("hours_since_sync", 0)
            msg = f"Sync skipped - data is fresh (last synced {hours:.1f}h ago, TTL={CACHE_TTL_HOURS}h)."
            log.info("[CustomerMaster] %s", msg)
            emit(f"Already synced {hours:.1f}h ago - data cached (valid {CACHE_TTL_HOURS}h)", 100)
            result = {"skipped": True, "reason": msg, **status}
            _set_live_sync_state(
                running=False,
                done=True,
                pct=100,
                step="Skipped - data already fresh",
                updated_at=datetime.now(timezone.utc).isoformat(),
                completed_at=datetime.now(timezone.utc).isoformat(),
                error=None,
            )
            return result
    # end cache guard

    # TDO contact details come from Shopify, matched by email. The Customer
    # Intelligence sheet is no longer read: the rows it created stay, with their
    # persona, health and notes, but it no longer owns any Customer Details field.
    emit("Refreshing TDO contact details from Shopify...", 10)
    now = datetime.now(timezone.utc).isoformat()
    upserted = 0
    skipped = 0
    sync_errors: dict[str, str] = {}
    sync_state.store_started(SHEET_PRIMARY_STORE)
    try:
        tdo_result = _refresh_tdo_contacts_from_shopify(
            progress_cb=lambda done, total: emit(
                f"Refreshing TDO contact details from Shopify... {done}/{total}",
                10 + int(done / max(total, 1) * 70),
            ),
        )
        upserted = tdo_result["updated"]
        incomplete = tdo_result.get("incomplete", 0)
        if incomplete:
            sync_errors[SHEET_PRIMARY_STORE] = f"{incomplete} customer profiles or order histories need retry"
        sync_state.store_finished(SHEET_PRIMARY_STORE, upserted, incomplete, sync_errors.get(SHEET_PRIMARY_STORE))
        log.info("[CustomerMaster] TDO contacts: %d matched in Shopify, %d updated",
                 tdo_result["matched"], tdo_result["updated"])
    except Exception as e:
        sync_errors[SHEET_PRIMARY_STORE] = str(e)
        sync_state.store_finished(SHEET_PRIMARY_STORE, error="TDO snapshot failed; retry sync")
        log.warning("[CustomerMaster] TDO contact refresh failed: %s", e)
        emit(f"TDO contact refresh skipped: {e}", 80)

    emit("Loading WDO/KOS/IA/FAIRE customers from store APIs...", 82)

    api_synced = 0
    api_skipped = 0
    api_total = max(len(API_PRIMARY_STORES), 1)
    for idx, api_store in enumerate(API_PRIMARY_STORES, start=1):
        sync_state.store_started(api_store)
        try:
            pct_start = 82 + int(((idx - 1) / api_total) * 12)
            pct_end = 82 + int((idx / api_total) * 12)
            if str(api_store).upper() == "FAIRE":
                store_rows, store_skipped = _fetch_faire_customers(
                    now,
                    progress_cb=lambda done, total, s=api_store, ps=pct_start, pe=pct_end: emit(
                        f"Loading {s} customers from store APIs... {done}/{max(total, 1)}",
                        min(pe, ps + int((done / max(total, 1)) * max(pe - ps, 1))),
                    ),
                )
            else:
                store_rows, store_skipped = _fetch_shopify_store_customers(
                    api_store,
                    now,
                    progress_cb=lambda done, total, s=api_store, ps=pct_start, pe=pct_end: emit(
                        f"Loading {s} customers from store APIs... {done}/{max(total, 1)}",
                        min(pe, ps + int((done / max(total, 1)) * max(pe - ps, 1))),
                    ),
                )
            api_skipped += store_skipped
            removed = _reconcile_api_store(api_store, store_rows)
            incomplete = int(store_skipped or 0) + sum(snapshots.row_values(row).get("order_metrics_status") == "partial" for row in store_rows)
            if incomplete:
                sync_errors[api_store] = f"{incomplete} customers have incomplete data; previous verified metrics retained"
            sync_state.store_finished(api_store, len(store_rows), incomplete, sync_errors.get(api_store))
            log.info("[CustomerMaster] Removed %d absent customers from %s", removed, api_store)
            api_synced += len(store_rows)
            emit(
                f"Loaded {api_store} customers from API ({len(store_rows)} rows)",
                min(82 + idx * 5, 94),
            )
        except Exception as e:
            sync_errors[api_store] = "Store snapshot failed; retry sync and check server logs"
            sync_state.store_finished(api_store, error=sync_errors[api_store])
            log.warning("[CustomerMaster] Failed fetching %s customers from API: %s", api_store, e)
            emit(f"{api_store} API sync skipped: {e}", min(82 + idx * 5, 94))

    # Profile and order data have already been mapped and committed together.
    enriched_api = enriched_tdo = enriched = 0

    total_synced = upserted + api_synced
    total_skipped = skipped + api_skipped
    emit(f"Done - {total_synced} customers synced", 100)
    log.info(
        "[CustomerMaster] Sync complete: sheet_upserted=%d api_upserted=%d skipped=%d enriched=%d (api=%d tdo=%d)",
        upserted,
        api_synced,
        total_skipped,
        enriched,
        enriched_api,
        enriched_tdo,
    )
    if not sync_errors:
        _set_last_sync_time()  # A partial sync must remain retryable.
    # Recompute which customers hold draft-paid orders, so the W-List's drafts
    # filter stays an indexed integer comparison. Pure Python over rows already
    # written; it never blocks on Shopify and cannot fail a completed sync.
    try:
        rebuild_draft_index()
    except Exception as exc:  # noqa: BLE001 - an index refresh must not fail a sync
        log.warning("[CustomerMaster] draft index rebuild failed: %s", exc)
    invalidate_customer_master_cache()
    result = {
        "rows_synced": total_synced,
        "rows_skipped": total_skipped,
        "rows_enriched": enriched,
        "rows_enriched_api_stores": enriched_api,
        "rows_enriched_tdo": enriched_tdo,
        "sheet_store": SHEET_PRIMARY_STORE,
        "api_stores": list(API_PRIMARY_STORES),
        "sheet_rows_synced": upserted,
        "api_rows_synced": api_synced,
        "errors": sync_errors,
    }
    _set_live_sync_state(
        running=False,
        done=True,
        pct=100,
        step="Sync completed with errors" if sync_errors else "Sync completed",
        updated_at=datetime.now(timezone.utc).isoformat(),
        completed_at=datetime.now(timezone.utc).isoformat(),
        error="; ".join(f"{store}: {error}" for store, error in sync_errors.items()) or None,
    )
    return result
