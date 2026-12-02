# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations


@_serialized_customer_sync
def sync_customer_master_api_stores(
    stores: list[str],
    progress_cb=None,
) -> dict[str, Any]:
    """Fast sync for selected API stores only (e.g. FAIRE)."""
    _ensure_table()
    normalized = []
    for s in stores or []:
        key = str(s or "").strip().upper()
        if key and key in API_PRIMARY_STORES and key not in normalized:
            normalized.append(key)
    if not normalized:
        return {
            "rows_synced": 0,
            "rows_skipped": 0,
            "api_rows_synced": 0,
            "api_stores": [],
            "error": f"No valid API stores provided. Allowed: {', '.join(API_PRIMARY_STORES)}",
        }

    start_ts = datetime.now(timezone.utc).isoformat()
    _set_live_sync_state(
        running=True,
        done=False,
        pct=0,
        step=f"Starting API-only sync for {', '.join(normalized)}",
        started_at=start_ts,
        updated_at=start_ts,
        completed_at=None,
        error=None,
    )

    def emit(step: str, pct: int) -> None:
        log.info("[CustomerMaster][API-only] %s (%d%%)", step, pct)
        _set_live_sync_state(step=step, pct=pct, updated_at=datetime.now(timezone.utc).isoformat())
        if progress_cb:
            progress_cb(step, pct)

    sync_errors: dict[str, str] = {}
    api_synced = 0
    api_skipped = 0
    now_iso = datetime.now(timezone.utc).isoformat()
    total = max(len(normalized), 1)

    for idx, api_store in enumerate(normalized, start=1):
        sync_state.store_started(api_store)
        pct_start = int(((idx - 1) / total) * 90)
        pct_end = int((idx / total) * 90)
        try:
            if api_store == "FAIRE":
                store_rows, store_skipped = _fetch_faire_customers(
                    now_iso,
                    progress_cb=lambda done, total_rows, s=api_store, ps=pct_start, pe=pct_end: emit(
                        f"Loading {s} customers... {done}/{max(total_rows, 1)}",
                        min(pe, ps + int((done / max(total_rows, 1)) * max(pe - ps, 1))),
                    ),
                )
            else:
                store_rows, store_skipped = _fetch_shopify_store_customers(
                    api_store,
                    now_iso,
                    progress_cb=lambda done, total_rows, s=api_store, ps=pct_start, pe=pct_end: emit(
                        f"Loading {s} customers... {done}/{max(total_rows, 1)}",
                        min(pe, ps + int((done / max(total_rows, 1)) * max(pe - ps, 1))),
                    ),
                )
            api_skipped += int(store_skipped or 0)
            removed = _reconcile_api_store(api_store, store_rows)
            incomplete = int(store_skipped or 0) + sum(snapshots.row_values(row).get("order_metrics_status") == "partial" for row in store_rows)
            if incomplete:
                sync_errors[api_store] = f"{incomplete} customers have incomplete data; previous verified metrics retained"
            sync_state.store_finished(api_store, len(store_rows), incomplete, sync_errors.get(api_store))
            log.info("[CustomerMaster][API-only] Removed %d absent customers from %s", removed, api_store)
            api_synced += len(store_rows)
            emit(f"Loaded {api_store} customers ({len(store_rows)} rows)", pct_end)
        except Exception as e:
            sync_errors[api_store] = "Store snapshot failed; retry sync and check server logs"
            sync_state.store_finished(api_store, error=sync_errors[api_store])
            log.warning("[CustomerMaster][API-only] Failed syncing %s: %s", api_store, e)
            api_skipped += 1
            emit(f"{api_store} sync skipped: {e}", pct_end)

    enriched_api = 0
    # A selected-store refresh never advances the all-store checkpoint.
    try:
        rebuild_draft_index()
    except Exception as exc:  # noqa: BLE001 - an index refresh must not fail a sync
        log.warning("[CustomerMaster] draft index rebuild failed: %s", exc)
    invalidate_customer_master_cache()
    end_ts = datetime.now(timezone.utc).isoformat()
    _set_live_sync_state(
        running=False,
        done=True,
        pct=100,
        step="API-only sync completed with errors" if sync_errors else "API-only sync completed",
        updated_at=end_ts,
        completed_at=end_ts,
        error="; ".join(f"{store}: {error}" for store, error in sync_errors.items()) or None,
    )
    return {
        "rows_synced": api_synced,
        "rows_skipped": api_skipped,
        "rows_enriched": enriched_api,
        "api_rows_synced": api_synced,
        "api_stores": normalized,
        "mode": "api_only",
        "errors": sync_errors,
    }


def _customer_phone(customer: dict[str, Any] | None) -> str | None:
    """The customer's phone, wherever Shopify keeps it.

    `customer.phone` is the SMS/login number and is usually empty on a store
    customer; the number typed at checkout lives on the default address. Reading
    only the first left ~75% of WDO/KOS/IA customers with no phone.
    """
    customer = customer or {}
    address = customer.get("defaultAddress") or customer.get("default_address") or {}
    for value in (customer.get("phone"), address.get("phone")):
        if str(value or "").strip():
            return str(value).strip()
    fields = snapshots.note_fields(customer.get("note"))
    return fields.get("phone_number") or fields.get("phone")


def _format_shopify_address(default_address: dict[str, Any]) -> tuple[str | None, str | None]:
    company = (default_address.get("company") or "").strip() or None
    address_parts = [
        default_address.get("address1"),
        default_address.get("address2"),
        default_address.get("city"),
        default_address.get("province"),
        default_address.get("zip"),
        default_address.get("country"),
    ]
    address = ", ".join(str(part).strip() for part in address_parts if str(part or "").strip()) or None
    return company, address


CUSTOMER_GRAPHQL_QUERY = """
query getCustomerInfo($q: String!) {
  customers(first: 5, query: $q) {
    edges {
      node {
        id
        email
        phone
        firstName
        lastName
        defaultAddress {
          phone
          company
          address1
          address2
          city
          province
          zip
          country
        }
        numberOfOrders
        amountSpent {
          amount
          currencyCode
        }
        orders(first: 1) {
          edges {
            node {
              name
              createdAt
              transactions(first: 10) {
                kind status
                amountSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
              }
              currentTotalPriceSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
              totalPriceSet {
                presentmentMoney {
                  amount
                  currencyCode
                }
              }
              displayFinancialStatus
              lineItems(first: 100) {
                edges {
                  node {
                    title
                    quantity
                    originalUnitPriceSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
                    discountedUnitPriceAfterAllDiscountsSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
                    image {
                      url
                    }
                    sku
                    variantTitle
                    variant {
                      id
                      product { id }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
"""

CUSTOMER_ORDERS_GRAPHQL_QUERY = """
query CustomerOrdersForMaster($id: ID!, $first: Int!, $after: String) {
  customer(id: $id) {
    orders(first: $first, after: $after, sortKey: CREATED_AT, reverse: true) {
      pageInfo { hasNextPage endCursor }
      edges {
        node {
          name
          createdAt
          transactions(first: 10) {
            kind status
            amountSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
          }
          currentTotalPriceSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
          totalPriceSet {
            presentmentMoney {
              amount
              currencyCode
            }
          }
          displayFinancialStatus
          lineItems(first: __LINE_ITEMS_PER_ORDER__) {
            edges {
              node {
                title
                quantity
                originalUnitPriceSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
                discountedUnitPriceAfterAllDiscountsSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
                image {
                  url
                }
                sku
                variantTitle
                variant {
                  id
                  product { id }
                }
              }
            }
          }
        }
      }
    }
  }
}
""".replace("__LINE_ITEMS_PER_ORDER__", str(LINE_ITEMS_PER_ORDER))


def _line_prices(node: dict) -> dict:
    """`{price, original_price}` for one GraphQL order line.

    `price` is the unit price actually charged (after every discount);
    `original_price` is the pre-discount unit price, present only when a
    discount really lowered it. Shopify shows the pair as "$25.00 ~~$689.00~~"."""
    def amount(key: str) -> float | None:
        raw = ((node.get(key) or {}).get("presentmentMoney") or {}).get("amount")
        try:
            return float(raw) if raw is not None else None
        except (TypeError, ValueError):
            return None
    original = amount("originalUnitPriceSet") or 0.0
    charged = amount("discountedUnitPriceAfterAllDiscountsSet")
    if charged is None:
        charged = original
    out = {"price": round(charged, 2)}
    if original > charged + 0.004:
        out["original_price"] = round(original, 2)
    return out


def _rest_line_prices(item: dict) -> dict:
    """The REST twin of `_line_prices`. REST's `price` is the PRE-discount unit
    price; what was taken off lives in `discount_allocations`, per line."""
    try:
        original = float(item.get("price") or 0)
    except (TypeError, ValueError):
        original = 0.0
    qty = max(int(item.get("quantity") or 1), 1)
    off = 0.0
    for alloc in item.get("discount_allocations") or []:
        try:
            off += float((alloc or {}).get("amount") or 0)
        except (TypeError, ValueError):
            continue
    charged = max(original - off / qty, 0.0)
    out = {"price": round(charged, 2)}
    if original > charged + 0.004:
        out["original_price"] = round(original, 2)
    return out


def _fetch_shopify_customer_orders_graphql(
    store: str,
    creds: dict[str, Any],
    customer_gid: str | None,
) -> list[dict[str, Any]]:
    if not customer_gid:
        return []

    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    url = f"https://{creds['shop_domain']}/admin/api/{api_version}/graphql.json"
    headers = {
        "X-Shopify-Access-Token": creds["access_token"],
        "Content-Type": "application/json",
    }
    orders: list[dict[str, Any]] = []
    cursor: str | None = None
    while len(orders) < ORDERS_PER_CUSTOMER:
        payload = {
            "query": CUSTOMER_ORDERS_GRAPHQL_QUERY,
            "variables": {
                "id": customer_gid,
                "first": min(ORDER_PAGE_SIZE, ORDERS_PER_CUSTOMER - len(orders)),
                "after": cursor,
            },
        }
        try:
            resp = requests.post(url, headers=headers, json=payload, timeout=20)
            if resp.status_code == 401:
                fresh_creds = _refresh_shopify_customer_creds_after_auth_failure(store, creds)
                if fresh_creds:
                    creds = fresh_creds
                    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
                    url = f"https://{creds['shop_domain']}/admin/api/{api_version}/graphql.json"
                    headers = {"X-Shopify-Access-Token": creds["access_token"], "Content-Type": "application/json"}
                    resp = requests.post(url, headers=headers, json=payload, timeout=20)
            if resp.status_code == 429:
                log.warning("[CustomerMaster] GraphQL order lookup rate limited for %s", store)
                break
            resp.raise_for_status()
            data = resp.json()
            if data.get("errors"):
                log.warning("[CustomerMaster] GraphQL order lookup errors for %s: %s", store, data["errors"])
                break
        except Exception as e:
            log.warning("[CustomerMaster] GraphQL order lookup failed for %s customer %s: %s", store, customer_gid, e)
            break

        orders_conn = (((data.get("data") or {}).get("customer") or {}).get("orders") or {})
        edges = orders_conn.get("edges") or []
        if not edges:
            break
        orders.extend((edge.get("node") or {}) for edge in edges if edge.get("node"))
        page_info = orders_conn.get("pageInfo") or {}
        if not page_info.get("hasNextPage"):
            break
        cursor = page_info.get("endCursor")
        if not cursor:
            break
        time.sleep(0.15)
    return orders

def _format_graphql_address(addr: dict | None) -> tuple[str | None, str | None]:
    if not addr:
        return None, None
    company = (addr.get("company") or "").strip() or None
    address_parts = [
        addr.get("address1"),
        addr.get("address2"),
        addr.get("city"),
        addr.get("province"),
        addr.get("zip"),
        addr.get("country"),
    ]
    address = ", ".join(str(part).strip() for part in address_parts if str(part or "").strip()) or None
    return company, address

def _lookup_shopify_customer_graphql(
    store: str,
    email: str | None = None,
    customer_name: str | None = None,
    customer_phone: str | None = None,
) -> dict[str, Any] | None:
    store_normalized = "im" if store.strip().lower() == "ia" else store
    creds = _get_shopify_creds_for_customer_lookup(store_normalized)
    if not creds:
        return None

    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    url = f"https://{creds['shop_domain']}/admin/api/{api_version}/graphql.json"
    headers = {
        "X-Shopify-Access-Token": creds["access_token"],
        "Content-Type": "application/json"
    }

    # Build queries candidates in priority
    queries: list[str] = []
    if email:
        queries.append(f"email:{email}")
    
    clean_phone = _normalize_phone_for_query(customer_phone)
    if clean_phone:
        queries.append(f"phone:{clean_phone}")
        
    name = (customer_name or "").strip()
    if name:
        name_query = name.replace('"', "").strip()
        if name_query:
            queries.append(name_query)
            parts = [p for p in name_query.split() if p]
            if len(parts) >= 2:
                queries.append(f"first_name:{parts[0]} last_name:{parts[-1]}")

    if not queries:
        return None

    seen_ids: set[str] = set()
    candidates: list[dict[str, Any]] = []

    for q in queries:
        payload = {
            "query": CUSTOMER_GRAPHQL_QUERY,
            "variables": {"q": q}
        }
        try:
            resp = requests.post(url, headers=headers, json=payload, timeout=12)
            if resp.status_code == 401:
                fresh_creds = _refresh_shopify_customer_creds_after_auth_failure(store_normalized, creds)
                if fresh_creds:
                    creds = fresh_creds
                    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
                    url = f"https://{creds['shop_domain']}/admin/api/{api_version}/graphql.json"
                    headers = {"X-Shopify-Access-Token": creds["access_token"], "Content-Type": "application/json"}
                    resp = requests.post(url, headers=headers, json=payload, timeout=12)
            if resp.status_code == 429:
                log.warning("[CustomerMaster] GraphQL lookup rate limited for %s", store)
                continue
            resp.raise_for_status()
            data = resp.json()
            if "errors" in data:
                log.warning("[CustomerMaster] GraphQL errors for %s query %s: %s", store, q, data["errors"])
                continue
            
            edges = data.get("data", {}).get("customers", {}).get("edges") or []
            for edge in edges:
                cust = edge.get("node")
                if not cust:
                    continue
                cid = cust.get("id")
                if not cid or cid in seen_ids:
                    continue
                seen_ids.add(cid)
                candidates.append(cust)
        except Exception as e:
            log.warning("[CustomerMaster] GraphQL lookup failed for %s query %s: %s", store, q, e)
            continue

    if not candidates:
        return None

    # Score best candidate if multiple found (primarily used when we searched without email)
    def _score(cust: dict[str, Any]) -> int:
        s = 0
        full_name = f"{str(cust.get('firstName') or '').strip()} {str(cust.get('lastName') or '').strip()}".strip().lower()
        target_name = (customer_name or "").strip().lower()
        if target_name and full_name == target_name:
            s += 5
        elif target_name and full_name and (target_name in full_name or full_name in target_name):
            s += 3
        phone_val = _normalize_phone_for_query(cust.get("phone"))
        if clean_phone and phone_val and (clean_phone.endswith(phone_val[-7:]) or phone_val.endswith(clean_phone[-7:])):
            s += 4
        if (cust.get("email") or "").strip():
            s += 1
        return s

    best = sorted(candidates, key=_score, reverse=True)[0]
    
    company, address = _format_graphql_address(best.get("defaultAddress"))
    phone = _customer_phone(best)
    
    # Process orders. The customer search query keeps order edges tiny for query cost, then fetches full order detail after the best candidate is known.
    orders_edges = best.get("orders", {}).get("edges") or []
    orders_count = int(best.get("numberOfOrders") or 0)
    revenue_generated = float(best.get("amountSpent", {}).get("amount") or 0.0)
    
    # Compile order metrics
    revenue = 0.0
    top_order_name = None
    top_order_value = 0.0
    daily: dict[str, dict[str, Any]] = {}
    top_orders_list = []
    
    # We want to process orders to get first_order_date, daily graphs, etc.
    # Shopify GraphQL returns orders in default sort order (typically created_at desc)
    parsed_orders = _fetch_shopify_customer_orders_graphql(store, creds, best.get("id")) if orders_count > 0 else []
    for edge in orders_edges:
        o = edge.get("node")
        if not o:
            continue
        if not parsed_orders:
            parsed_orders.append(o)
        
    for o in parsed_orders:
        # USD from Shopify's own shopMoney / transactions — never the buyer's
        # currency, which is what stored HUF and CHF totals as dollars.
        money = _order_money(o)
        total = money["usd"] if money["usd"] is not None else 0.0
        revenue += total
        if total > top_order_value:
            top_order_value = total
            top_order_name = o.get("name")
        day = str(o.get("createdAt") or "")[:10]
        if day:
            bucket = daily.setdefault(day, {"date": day, "revenue": 0.0, "orders": 0})
            bucket["revenue"] += total
            bucket["orders"] += 1

    revenue_daily = [
        {"date": day, "revenue": round(m["revenue"], 2), "orders": m["orders"]}
        for day, m in sorted(daily.items())
    ]
    
    first_order_date = None
    if parsed_orders:
        oldest_order = parsed_orders[-1]
        first_order_date_raw = oldest_order.get("createdAt")
        if first_order_date_raw:
            first_order_date = str(first_order_date_raw)[:10]

    # For top_orders we format similar to REST model
    top_orders_list = sorted(
        [
            {
                "order_name": o.get("name") or "",
                "created_at": str(o.get("createdAt") or "")[:10],
                "revenue": float(o.get("totalPriceSet", {}).get("presentmentMoney", {}).get("amount") or 0.0),
                "currency": o.get("totalPriceSet", {}).get("presentmentMoney", {}).get("currencyCode") or "USD",
                "financial_status": (o.get("displayFinancialStatus") or "").lower(),
                "products": [
                    {
                        "title": item.get("node", {}).get("title") or "Unknown Product",
                        "variant_title": item.get("node", {}).get("variantTitle") or "",
                        "quantity": int(item.get("node", {}).get("quantity") or 1),
                        # What the customer was CHARGED per unit, after line and
                        # order discounts — a $689 dress sold at $25 off a draft
                        # is a $25 sale. The pre-discount figure is kept as
                        # `original_price` so the UI can strike it through.
                        **_line_prices(item.get("node", {})),
                        "image_url": item.get("node", {}).get("image", {}).get("url") if item.get("node", {}).get("image") else None,
                        "sku": item.get("node", {}).get("sku") or "",
                        "product_id": _gid_num((item.get("node", {}).get("product") or {}).get("id") or (((item.get("node", {}).get("variant") or {}).get("product") or {}).get("id"))),
                        "variant_id": _gid_num((item.get("node", {}).get("variant") or {}).get("id")),
                        "product_deleted": not ((item.get("node", {}).get("product") or {}).get("id") or (((item.get("node", {}).get("variant") or {}).get("product") or {}).get("id"))) and bool(str(item.get("node", {}).get("sku") or "").strip()),
                    }
                    for item in (item for item in (o.get("lineItems", {}).get("edges") or []))
                ]
            }
            for o in parsed_orders
        ],
        key=lambda o: o["revenue"],
        reverse=True,
    )
    # Same USD shape the main sync writes ($ first, buyer's currency beside it),
    # via the one function the currency backfill also uses.
    by_name = {str(o.get("name") or ""): o for o in parsed_orders}
    top_orders_list = [
        _converted_order(t, by_name[t["order_name"]]) or {**t, "needs_fx": t.get("currency") != "USD"}
        if t["order_name"] in by_name and str(t.get("currency") or "USD").upper() != "USD" else t
        for t in top_orders_list
    ]
    top_orders_list.sort(key=lambda o: float(o.get("revenue") or 0.0), reverse=True)

    return {
        "phone": phone,
        "company": company,
        "address": address,
        "revenue_generated": round(revenue_generated, 2) if revenue_generated > 0 else round(revenue, 2),
        "orders_count": orders_count if orders_count > 0 else len(parsed_orders),
        "top_order_name": top_order_name,
        "top_order_value": round(top_order_value, 2) if top_order_name else None,
        "revenue_daily": revenue_daily,
        "top_orders": top_orders_list,
        "first_order_date": first_order_date,
    }

def _lookup_shopify_customer(store: str, email: str) -> dict[str, str | None] | None:
    res = _lookup_shopify_customer_graphql(store, email=email)
    if res:
        return res
    # Fallback to REST lookup
    return _lookup_shopify_order_customer_details(store, email=email)


def _normalize_phone_for_query(phone: str | None) -> str:
    if not phone:
        return ""
    return "".join(ch for ch in str(phone) if ch.isdigit())


def _shopify_customer_search(store: str, query: str, limit: int = 5) -> list[dict[str, Any]]:
    store_normalized = "im" if store.strip().lower() == "ia" else store
    creds = _get_shopify_creds_for_customer_lookup(store_normalized)
    if not creds:
        return []

    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    url = f"https://{creds['shop_domain']}/admin/api/{api_version}/customers/search.json"
    headers = {"X-Shopify-Access-Token": creds["access_token"], "Content-Type": "application/json"}
    params = {
        "query": query,
        "fields": "id,email,phone,first_name,last_name,default_address",
        "limit": max(1, min(limit, 20)),
    }
    try:
        resp = requests.get(url, headers=headers, params=params, timeout=10)
        if resp.status_code == 401:
            fresh_creds = _refresh_shopify_customer_creds_after_auth_failure(store_normalized, creds)
            if fresh_creds:
                creds = fresh_creds
                api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
                url = f"https://{creds['shop_domain']}/admin/api/{api_version}/customers/search.json"
                headers = {"X-Shopify-Access-Token": creds["access_token"], "Content-Type": "application/json"}
                resp = requests.get(url, headers=headers, params=params, timeout=10)
        if resp.status_code == 429:
            return []
        resp.raise_for_status()
        return resp.json().get("customers") or []
    except requests.RequestException:
        return []


def _lookup_shopify_customer_without_email(
    store: str,
    customer_name: str | None = None,
    customer_phone: str | None = None,
) -> dict[str, Any] | None:
    res = _lookup_shopify_customer_graphql(
        store,
        customer_name=customer_name,
        customer_phone=customer_phone
    )
    if res:
        return res

    queries: list[str] = []
    clean_phone = _normalize_phone_for_query(customer_phone)
    if clean_phone:
        queries.append(f"phone:{clean_phone}")

    name = (customer_name or "").strip()
    if name:
        name_query = name.replace('"', "").strip()
        if name_query:
            queries.append(name_query)
            parts = [p for p in name_query.split() if p]
            if len(parts) >= 2:
                queries.append(f"first_name:{parts[0]} last_name:{parts[-1]}")

    seen_ids: set[str] = set()
    candidates: list[dict[str, Any]] = []
    for q in queries:
        for cust in _shopify_customer_search(store, q, limit=10):
            cid = str(cust.get("id") or "").strip()
            if not cid or cid in seen_ids:
                continue
            seen_ids.add(cid)
            candidates.append(cust)

    if not candidates:
        return None

    def _score(cust: dict[str, Any]) -> int:
        s = 0
        full_name = f"{str(cust.get('first_name') or '').strip()} {str(cust.get('last_name') or '').strip()}".strip().lower()
        target_name = name.lower()
        if target_name and full_name == target_name:
            s += 5
        elif target_name and full_name and (target_name in full_name or full_name in target_name):
            s += 3
        phone_val = _normalize_phone_for_query(cust.get("phone"))
        if clean_phone and phone_val and (clean_phone.endswith(phone_val[-7:]) or phone_val.endswith(clean_phone[-7:])):
            s += 4
        if (cust.get("email") or "").strip():
            s += 1
        return s

    best = sorted(candidates, key=_score, reverse=True)[0]
    company, address = _format_shopify_address(best.get("default_address") or {})
    best_id = str(best.get("id") or "").strip() or None
    best_email = (best.get("email") or "").strip() or None
    order_details = _lookup_shopify_order_customer_details(
        store,
        email=best_email,
        customer_id=best_id,
    )
    if not order_details:
        return {
            "phone": _customer_phone(best),
            "company": company,
            "address": address,
        }

    return {
        "phone": _customer_phone(best) or order_details.get("phone"),
        "company": company or order_details.get("company"),
        "address": address or order_details.get("address"),
        "revenue_generated": order_details.get("revenue_generated"),
        "orders_count": order_details.get("orders_count"),
        "top_order_name": order_details.get("top_order_name"),
        "top_order_value": order_details.get("top_order_value"),
        "revenue_daily": order_details.get("revenue_daily"),
        "top_orders": order_details.get("top_orders"),
        "first_order_date": order_details.get("first_order_date"),
    }


def _get_shopify_creds_for_customer_lookup(store: str) -> dict[str, Any] | None:
    store_key = (store or "").strip().lower()
    if store_key == "ia":
        store_key = "im"
    if not store_key:
        return None
    if store_key in _SHOPIFY_CUSTOMER_CREDS_CACHE:
        return _SHOPIFY_CUSTOMER_CREDS_CACHE[store_key]

    try:
        from services.shopify_service import get_creds_with_valid_token

        creds = get_creds_with_valid_token(store_key)
    except Exception as e:
        log.warning("[CustomerMaster] Shopify creds unavailable for %s: %s", store, e)
        creds = None
    _SHOPIFY_CUSTOMER_CREDS_CACHE[store_key] = creds
    return creds


def _lookup_shopify_order_customer_details(
    store: str,
    email: str | None = None,
    customer_id: str | None = None,
) -> dict[str, Any] | None:
    store_normalized = "im" if store.strip().lower() == "ia" else store
    creds = _get_shopify_creds_for_customer_lookup(store_normalized)
    if not creds:
        return None

    api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    url = f"https://{creds['shop_domain']}/admin/api/{api_version}/orders.json"
    headers = {"X-Shopify-Access-Token": creds["access_token"], "Content-Type": "application/json"}
    params: dict[str, Any] = {
        "status": "any",
        "fields": "id,name,email,phone,customer,shipping_address,billing_address,created_at,total_price,currency,financial_status,line_items",
        "limit": 100,
        "order": "created_at desc",
    }
    if customer_id:
        params["customer_id"] = customer_id
    elif email:
        params["email"] = email
    else:
        return None
    try:
        resp = requests.get(url, headers=headers, params=params, timeout=8)
        if resp.status_code == 401:
            fresh_creds = _refresh_shopify_customer_creds_after_auth_failure(store_normalized, creds)
            if fresh_creds:
                creds = fresh_creds
                api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
                url = f"https://{creds['shop_domain']}/admin/api/{api_version}/orders.json"
                headers = {"X-Shopify-Access-Token": creds["access_token"], "Content-Type": "application/json"}
                resp = requests.get(url, headers=headers, params=params, timeout=8)
        if resp.status_code == 429:
            log.warning("[CustomerMaster] Shopify order lookup rate limited for %s", store)
            return None
        resp.raise_for_status()
    except requests.RequestException as e:
        lookup_key = f"customer_id:{customer_id}" if customer_id else f"email:{email}"
        log.warning("[CustomerMaster] Shopify order lookup failed for %s/%s: %s", store, lookup_key, e)
        return None

    orders = resp.json().get("orders") or []
    if not orders:
        return None

    _load_product_images_cache()

    def _get_image(product_id):
        if not product_id:
            return None
        key = (store_normalized.strip().lower(), str(product_id).strip())
        return _PRODUCT_IMAGES_CACHE.get(key)

    order = orders[0]
    customer = order.get("customer") or {}
    phone = (
        (order.get("phone") or "").strip()
        or (_customer_phone(customer) or "")
        or ((order.get("shipping_address") or {}).get("phone") or "").strip()
        or ((order.get("billing_address") or {}).get("phone") or "").strip()
        or None
    )
    address_source = order.get("shipping_address") or order.get("billing_address") or {}
    company, address = _format_shopify_address(address_source)

    revenue = 0.0
    top_order_name = None
    top_order_value = 0.0
    daily: dict[str, dict[str, Any]] = {}
    for o in orders:
        try:
            total = float(o.get("total_price") or 0)
        except (TypeError, ValueError):
            total = 0.0
        revenue += total
        if total > top_order_value:
            top_order_value = total
            top_order_name = o.get("name") or f"#{o.get('id') or ''}"
        day = str(o.get("created_at") or "")[:10]
        if day:
            bucket = daily.setdefault(day, {"date": day, "revenue": 0.0, "orders": 0})
            bucket["revenue"] += total
            bucket["orders"] += 1

    revenue_daily = [
        {"date": day, "revenue": round(m["revenue"], 2), "orders": m["orders"]}
        for day, m in sorted(daily.items())
    ]
    first_order_date = None
    if orders:
        oldest_order = orders[-1]
        first_order_date_raw = oldest_order.get("created_at")
        if first_order_date_raw:
            first_order_date = str(first_order_date_raw)[:10]

    def _get_product_image(item: dict) -> str | None:
        """Try DB cache first, then check if item has image data from Shopify."""
        product_id = item.get("product_id")
        # 1. Try our product_images DB cache
        if product_id:
            key = (store_normalized.strip().lower(), str(product_id).strip())
            cached = _PRODUCT_IMAGES_CACHE.get(key)
            if cached:
                return cached
        # 2. Try direct image from line_item (Shopify includes this in some API versions)
        img = item.get("image")
        if isinstance(img, dict):
            return img.get("src") or img.get("url")
        if isinstance(img, str) and img.startswith("http"):
            return img
        return None

    top_orders = sorted(
        [
            {
                "order_name": o.get("name") or f"#{o.get('id') or ''}",
                "created_at": str(o.get("created_at") or "")[:10],
                "revenue": float(o.get("total_price") or 0),
                "currency": o.get("currency") or "USD",
                "financial_status": o.get("financial_status") or "",
                "products": [
                    {
                        "title": item.get("title") or "Unknown Product",
                        "variant_title": item.get("variant_title") or "",
                        "quantity": item.get("quantity") or 1,
                        **_rest_line_prices(item),
                        "image_url": _get_product_image(item),
                        "sku": item.get("sku") or "",
                        "product_id": item.get("product_id"),
                        "variant_id": item.get("variant_id"),
                        "product_deleted": not item.get("product_id") and bool(str(item.get("sku") or "").strip()),
                    }
                    for item in o.get("line_items") or []
                ]
            }
            for o in orders
        ],
        key=lambda o: o["revenue"],
        reverse=True,
    )
    return {
        "phone": phone,
        "company": company,
        "address": address,
        "revenue_generated": round(revenue, 2),
        "orders_count": len(orders),
        "top_order_name": top_order_name,
        "top_order_value": round(top_order_value, 2) if top_order_name else None,
        "revenue_daily": revenue_daily,
        "top_orders": top_orders,
        "first_order_date": first_order_date,
    }


def _enrich_missing_customer_details_from_shopify(
    limit: int | None = 600,
    stores: list[str] | None = None,
    progress_cb=None,
) -> int:
    conditions = [
        "source_customer_id IS NULL",
        "( (customer_email IS NOT NULL AND trim(customer_email) != '')"
        " OR (customer_phone IS NOT NULL AND trim(customer_phone) != '')"
        " OR (customer_name IS NOT NULL AND trim(customer_name) != '') )",
    ]
    params: list[Any] = []
    if stores:
        normalized = [str(s or "").strip().upper() for s in stores if str(s or "").strip()]
        if normalized:
            placeholders = ",".join("?" for _ in normalized)
            conditions.append(f"UPPER(TRIM(store)) IN ({placeholders})")
            params.extend(normalized)

    where_sql = " AND ".join(conditions)
    limit_sql = ""
    if isinstance(limit, int) and limit > 0:
        limit_sql = "LIMIT ?"
        params.append(limit)

    with get_db() as conn:
        rows = conn.execute(
            f"""
            SELECT id, store, customer_name, customer_email, customer_phone, customer_company, customer_address,
                   customer_country,
                   shopify_revenue_generated, shopify_orders_count,
                   shopify_top_order_name, shopify_top_order_value,
                   shopify_revenue_daily, shopify_top_orders, first_order_date
              FROM customer_master
             WHERE {where_sql}
             ORDER BY
               -- New customers (first order in last 30 days) always enriched first
               CASE WHEN date(first_order_date) >= date('now', '-30 days') THEN 0 ELSE 1 END,
               total_spend_365d DESC NULLS LAST
             {limit_sql}
            """,
            params,
        ).fetchall()

    if not rows:
        return 0

    enriched_rows: list[tuple] = []
    completed = 0

    def _build_update(row) -> tuple | None:
        email = (row["customer_email"] or "").strip()
        if email:
            details = _lookup_shopify_customer(row["store"], email)
        else:
            details = _lookup_shopify_customer_without_email(
                row["store"],
                customer_name=row["customer_name"],
                customer_phone=row["customer_phone"],
            )
        if not details:
            return None
        phone = details.get("phone") if not (row["customer_phone"] or "").strip() else row["customer_phone"]
        company = details.get("company") if not (row["customer_company"] or "").strip() else row["customer_company"]
        address = details.get("address") if not (row["customer_address"] or "").strip() else row["customer_address"]
        country = row["customer_country"] or _derive_country(address, phone)
        revenue_generated = details.get("revenue_generated")
        if revenue_generated is None:
            revenue_generated = row["shopify_revenue_generated"]
        orders_count = details.get("orders_count")
        if orders_count is None:
            orders_count = row["shopify_orders_count"]
        top_order_name = details.get("top_order_name") or row["shopify_top_order_name"]
        top_order_value = details.get("top_order_value")
        if top_order_value is None:
            top_order_value = row["shopify_top_order_value"]
        revenue_daily = details.get("revenue_daily")
        revenue_daily_json = json.dumps(revenue_daily) if revenue_daily else row["shopify_revenue_daily"]
        top_orders = _stamp_style_numbers(row["store"], details.get("top_orders"))
        top_orders_json = json.dumps(top_orders) if top_orders else row["shopify_top_orders"]
        first_order_date = details.get("first_order_date") or row["first_order_date"]
        changed = (
            phone != row["customer_phone"]
            or company != row["customer_company"]
            or address != row["customer_address"]
            or country != row["customer_country"]
            or revenue_generated != row["shopify_revenue_generated"]
            or orders_count != row["shopify_orders_count"]
            or top_order_name != row["shopify_top_order_name"]
            or top_order_value != row["shopify_top_order_value"]
            or revenue_daily_json != row["shopify_revenue_daily"]
            or top_orders_json != row["shopify_top_orders"]
            or first_order_date != row["first_order_date"]
        )
        if not changed:
            return None
        return (
            phone,
            company,
            address,
            country,
            revenue_generated,
            orders_count,
            top_order_name,
            top_order_value,
            revenue_daily_json,
            top_orders_json,
            first_order_date,
            row["id"],
        )

    with ThreadPoolExecutor(max_workers=8) as pool:
        futures = [pool.submit(_build_update, row) for row in rows]
        for fut in as_completed(futures):
            try:
                update = fut.result()
                if update:
                    enriched_rows.append(update)
            except Exception as e:
                log.warning("[CustomerMaster] Shopify enrichment row failed: %s", e)
            completed += 1
            if progress_cb and (completed == len(rows) or completed % 25 == 0):
                progress_cb(completed, len(rows))

    if enriched_rows:
        with background_sync_context(), get_db() as conn:
            conn.executemany(
                """
                UPDATE customer_master
                   SET customer_phone = ?,
                       customer_company = ?,
                       customer_address = ?,
                       customer_country = ?,
                       shopify_revenue_generated = ?,
                       shopify_orders_count = ?,
                       shopify_top_order_name = ?,
                       shopify_top_order_value = ?,
                       shopify_revenue_daily = ?,
                       shopify_top_orders = ?,
                       first_order_date = ?
                 WHERE id = ? AND source_customer_id IS NULL
                """,
                enriched_rows,
            )
            conn.commit()
    return len(enriched_rows)


def repair_missing_customer_order_metrics(
    limit: int | None = None,
    stores: list[str] | None = None,
    dry_run: bool = False,
    progress_cb=None,
) -> dict[str, Any]:
    """
    Backfill only order-derived display fields for customers that already have
    revenue/spend but are missing top-order JSON. Leaves spend, notes, contact
    data, revenue totals, frequency, and dates untouched.
    """
    _ensure_table()
    conditions = [
        "(COALESCE(total_spend_365d, 0) > 0 OR COALESCE(shopify_revenue_generated, 0) > 0)",
        "("
        "shopify_top_orders IS NULL OR trim(shopify_top_orders) = '' OR trim(shopify_top_orders) = '[]' "
        "OR shopify_top_order_name IS NULL OR trim(shopify_top_order_name) = ''"
        ")",
    ]
    params: list[Any] = []
    if stores:
        normalized = [str(s or "").strip().upper() for s in stores if str(s or "").strip()]
        if normalized:
            placeholders = ",".join("?" for _ in normalized)
            conditions.append(f"UPPER(TRIM(store)) IN ({placeholders})")
            params.extend(normalized)

    limit_sql = ""
    if isinstance(limit, int) and limit > 0:
        limit_sql = "LIMIT ?"
        params.append(limit)

    with get_db() as conn:
        rows = conn.execute(
            f"""
            SELECT id, store, customer_name, customer_email, customer_phone,
                   shopify_top_order_name, shopify_top_order_value,
                   shopify_revenue_daily, shopify_top_orders
              FROM customer_master
             WHERE source_customer_id IS NULL AND {" AND ".join(conditions)}
             ORDER BY total_spend_365d DESC NULLS LAST
             {limit_sql}
            """,
            params,
        ).fetchall()

    if dry_run:
        by_store: dict[str, int] = {}
        for row in rows:
            store_key = str(row["store"] or "").upper()
            by_store[store_key] = by_store.get(store_key, 0) + 1
        return {
            "dry_run": True,
            "candidates": len(rows),
            "by_store": by_store,
            "updated": 0,
            "failed": 0,
        }

    updates: list[tuple[Any, ...]] = []
    failures: list[dict[str, Any]] = []
    completed = 0

    def _build_update(row) -> tuple[Any, ...] | None:
        email = (row["customer_email"] or "").strip()
        time.sleep(0.75)
        if email:
            details = _lookup_shopify_order_customer_details(row["store"], email=email)
            if not details:
                details = _lookup_shopify_customer(row["store"], email)
        else:
            details = _lookup_shopify_customer_without_email(
                row["store"],
                customer_name=row["customer_name"],
                customer_phone=row["customer_phone"],
            )
        if not details:
            return None

        top_orders = _stamp_style_numbers(row["store"], details.get("top_orders") or [])
        revenue_daily = details.get("revenue_daily") or []
        top_order_name = details.get("top_order_name")
        top_order_value = details.get("top_order_value")
        if not top_orders and not top_order_name:
            return None

        return (
            top_order_name or row["shopify_top_order_name"],
            top_order_value if top_order_value is not None else row["shopify_top_order_value"],
            json.dumps(revenue_daily) if revenue_daily else row["shopify_revenue_daily"],
            json.dumps(top_orders) if top_orders else row["shopify_top_orders"],
            row["id"],
        )

    with ThreadPoolExecutor(max_workers=1) as pool:
        futures = {pool.submit(_build_update, row): row for row in rows}
        for fut in as_completed(futures):
            row = futures[fut]
            try:
                update = fut.result()
                if update:
                    updates.append(update)
            except Exception as e:
                failures.append({
                    "id": row["id"],
                    "store": row["store"],
                    "customer_name": row["customer_name"],
                    "error": str(e),
                })
            completed += 1
            if progress_cb and (completed == len(rows) or completed % 25 == 0):
                progress_cb(completed, len(rows))

    if updates:
        with background_sync_context(), get_db() as conn:
            conn.executemany(
                """
                UPDATE customer_master
                   SET shopify_top_order_name = ?,
                       shopify_top_order_value = ?,
                       shopify_revenue_daily = ?,
                       shopify_top_orders = ?
                 WHERE id = ? AND source_customer_id IS NULL
                """,
                updates,
            )
            conn.commit()
        invalidate_customer_master_cache()

    return {
        "dry_run": False,
        "candidates": len(rows),
        "updated": len(updates),
        "failed": len(failures) + (len(rows) - len(updates) - len(failures)),
        "errors": failures[:20],
    }


def _apply_net_revenue_365d(conn, customers: list[dict[str, Any]]) -> None:
    """Compatibility hook: revenue is computed once by the source snapshot.

    Reading a page must never overwrite stored revenue or subtract email-based
    refunds from a different store. Legacy values remain until a verified sync.
    """
    return None


_OVERVIEW_SORT_KEYS = {
    "total_spend_365d", "frequency", "shopify_revenue_generated",
    "last_order_date", "first_order_date", "registered_at", "last_reach_out_at",
}
_OVERVIEW_DATE_KEYS = {"last_order_date", "first_order_date", "registered_at", "last_reach_out_at"}


def _overview_number(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number == number and number not in (float("inf"), float("-inf")) else None


def _overview_instant(value: Any) -> float | None:
    """Epoch seconds for an ISO date/stamp; a stamp without an offset is UTC."""
    text = str(value or "").strip()
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00").replace("z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.timestamp()


def _overview_identity_groups(rows: list[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    """Each store account remains separate, even when names and emails match."""
    return [[row] for row in rows]


def _overview_group_value(group: list[dict[str, Any]], key: str) -> float | None:
    if key in _OVERVIEW_DATE_KEYS:
        values = [v for v in (_overview_instant(r.get(key)) for r in group) if v is not None]
        if not values:
            return None
        return min(values) if key in {"first_order_date", "registered_at"} else max(values)
    values = [v for v in (_overview_number(r.get(key)) for r in group) if v is not None]
    return sum(values) if values else None


def _overview_identity_page(conn, where: str, params: list[Any], sort_by: str | None,
                            sort_dir: str | None, limit: int, offset: int) -> tuple[int, list[list[int]]]:
    key = ("identity_page", where, tuple(params), sort_by, sort_dir, limit, offset)
    return _cached_directory_read(
        conn, key,
        lambda: _build_overview_identity_page(conn, where, params, sort_by, sort_dir, limit, offset),
    )


def _build_overview_identity_page(conn, where: str, params: list[Any], sort_by: str | None,
                            sort_dir: str | None, limit: int, offset: int) -> tuple[int, list[list[int]]]:
    """Group EVERY filtered row by identity, sort the groups by the value the
    Overview displays, then paginate groups. Returns (group count, page groups
    as id lists). Sorting one page, or raw rows before grouping, is what put
    the wrong customers on top."""
    key = sort_by if sort_by in _OVERVIEW_SORT_KEYS else "total_spend_365d"
    desc = sort_dir != "asc" if sort_by in _OVERVIEW_SORT_KEYS else True
    wants_revenue = key == "shopify_revenue_generated"
    rows = [dict(r) for r in conn.execute(
        f"""
        SELECT id, customer_name,
               COALESCE(NULLIF(TRIM(customer_email_override), ''), NULLIF(customer_email, '')) AS customer_email,
               total_spend_365d, frequency, last_order_date, first_order_date,
               COALESCE(NULLIF(customer_since_override, ''), registered_at, first_order_date) AS registered_at,
               shopify_revenue_generated
        FROM customer_master
        {where}
        """,
        params,
    ).fetchall()]
    if key == "last_reach_out_at":
        latest = {r["customer_id"]: r["stamp"] for r in conn.execute("""
            SELECT t.customer_id, MAX(julianday(ro.occurred_at)) AS stamp
            FROM customer_reach_out_targets t JOIN customer_reach_outs ro ON ro.id=t.reach_out_id
            GROUP BY t.customer_id
        """)}
        for row in rows:
            stamp = latest.get(row["id"])
            row["last_reach_out_at"] = datetime.fromtimestamp((stamp - 2440587.5) * 86400, timezone.utc).isoformat() if stamp is not None else None
    if wants_revenue:
        _apply_net_revenue_365d(conn, rows)

    groups = _overview_identity_groups(rows)

    def tiebreak(group: list[dict[str, Any]]):
        first = group[0]
        return (" ".join(str(first.get("customer_name") or "").split()).lower(),
                str(first.get("customer_email") or "").strip().lower(), int(first["id"]))

    present = [(g, _overview_group_value(g, key)) for g in groups]
    valued = sorted((p for p in present if p[1] is not None), key=lambda p: tiebreak(p[0]))
    valued.sort(key=lambda p: p[1], reverse=desc)  # stable: ties keep name/email/id order
    missing = sorted((p[0] for p in present if p[1] is None), key=tiebreak)
    ordered = [p[0] for p in valued] + missing
    return len(ordered), [[int(r["id"]) for r in g] for g in ordered[offset:offset + limit]]


# ── Phone search ─────────────────────────────────────────────────────────────
# Staff search the W List by the number that just called, typed any way:
# "+1 (781) 862-1085", "781-862-1085", "7818621085". A text LIKE on one column
# matched none of those against "(781) 862-1085", and the Extra Customer
# Details numbers (storefront / public phones from the directory sheets) were
# never searched at all. Numbers are compared as digits, from every place the
# popup shows one, via an index rebuilt at most every five minutes.
_PHONE_MIN_SEARCH_DIGITS = 6
_PHONE_INDEX_TTL_SECONDS = 300
_phone_index_lock = threading.Lock()
_phone_index_cache: tuple[float, list[tuple[int, frozenset[str]]]] | None = None
_PHONE_SEARCH_RE = re.compile(r"^[\s+().\-/0-9]+$")


def _phone_numbers(value: Any) -> set[str]:
    """Digits of every phone in a value (a string, list or JSON list of them)."""
    if value is None:
        return set()
    if isinstance(value, (list, tuple, set)):
        return set().union(*(_phone_numbers(item) for item in value)) if value else set()
    text = str(value).strip()
    if text.startswith("["):
        try:
            return _phone_numbers(json.loads(text))
        except ValueError:
            pass
    found = set()
    for part in re.split(r"[,;|\n]|\s{2,}|\s/\s", text):
        digits = re.sub(r"\D", "", part)
        if len(digits) >= 7:
            found.add(digits)
    return found


def _phone_search_digits(search: str | None) -> str | None:
    """The digits of a search that looks like a phone number, else None."""
    text = str(search or "").strip()
    if not text or not _PHONE_SEARCH_RE.match(text):
        return None
    digits = re.sub(r"\D", "", text)
    return digits if len(digits) >= _PHONE_MIN_SEARCH_DIGITS else None


def _phone_index() -> list[tuple[int, frozenset[str]]]:
    """[(customer_master id, phone digits)] from Customer Details and Extra Customer Details.

    Stale-while-revalidate: an expired index is still answered from (it is at
    most minutes old) while a background thread rebuilds it, so no search ever
    waits the ~2s a rebuild takes. Only the very first build blocks, and
    start-up warms that (see `warm_phone_index`)."""
    cached = _phone_index_cache
    if cached:
        if time.time() - cached[0] >= _PHONE_INDEX_TTL_SECONDS and not _phone_index_lock.locked():
            threading.Thread(target=_rebuild_phone_index, name="cm-phone-index", daemon=True).start()
        return cached[1]
    return _rebuild_phone_index()


def warm_phone_index() -> None:
    threading.Thread(target=_rebuild_phone_index, name="cm-phone-index-warm", daemon=True).start()
