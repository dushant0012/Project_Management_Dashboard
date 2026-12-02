# Loaded with the other parts of this package. Names defined above are shared.


def _fetch_style_revenue_for_store(
    store: dict,
    style_numbers: set[str],
    since: str,
    until: str | None = None,
) -> dict:
    """Fetch orders for one store and aggregate line-item revenue by style prefix."""
    store_name = store["store_name"]
    shop_domain = store["shop_domain"]
    api_version = store.get("api_version") or "2024-04"
    styles = sorted({s.strip().upper() for s in style_numbers if s.strip()}, key=len, reverse=True)
    out: dict[str, dict] = defaultdict(lambda: {"revenue": 0.0, "orders": 0, "items": 0})
    order_seen: dict[str, set[str]] = defaultdict(set)

    if not styles:
        return {}

    try:
        token = get_valid_token(store_name)
    except Exception as e:
        print(f"[StyleRev] âš  {store_name}: {e}")
        return {}

    url = f"https://{shop_domain}/admin/api/{api_version}/orders.json"
    headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}
    params: dict | None = {
        "status": "any",
        "financial_status": "paid,partially_paid,partially_refunded",
        "created_at_min": since,
        "limit": 250,
        "fields": "id,created_at,line_items",
    }
    if until:
        params["created_at_max"] = until

    while url:
        try:
            resp = requests.get(url, headers=headers, params=params, timeout=30)
            if resp.status_code == 429:
                time.sleep(float(resp.headers.get("Retry-After", 2)))
                continue
            resp.raise_for_status()
        except Exception as e:
            print(f"[StyleRev] âš  {store_name}: {e}")
            break

        orders = resp.json().get("orders", [])
        for order in orders:
            order_id = str(order.get("id") or "")
            for item in order.get("line_items", []):
                sku = (item.get("sku") or "").strip().upper()
                if not sku:
                    continue
                style = next((s for s in styles if sku.startswith(s)), "")
                if not style:
                    continue
                qty = int(item.get("quantity") or 0)
                try:
                    price = float(item.get("price") or 0)
                    discount = float(item.get("total_discount") or 0)
                except (TypeError, ValueError):
                    price = 0.0
                    discount = 0.0
                out[style]["revenue"] += max((price * qty) - discount, 0)
                out[style]["items"] += qty
                if order_id and order_id not in order_seen[style]:
                    order_seen[style].add(order_id)
                    out[style]["orders"] += 1

        link_header = resp.headers.get("Link", "")
        url = None
        params = None
        if 'rel="next"' in link_header:
            for part in link_header.split(","):
                if 'rel="next"' in part:
                    url = part.split("<")[1].split(">")[0]
                    break
        if not orders:
            break

    return dict(out)


def fetch_style_revenue_attribution(
    style_numbers: list[str],
    days: int = 30,
    start_date: str | None = None,
    end_date: str | None = None,
) -> dict[str, dict]:
    """
    Aggregate product revenue by matching Shopify line_item SKU prefixes.
    Returns {STYLE: {"revenue": float, "orders": int, "items": int}}.
    """
    styles = {s.strip().upper() for s in style_numbers if s and s.strip()}
    if not styles:
        return {}
    stores = get_all_stores()
    if not stores:
        return {}

    since = _shopify_iso_day(start_date) if start_date else (datetime.utcnow() - timedelta(days=days)).strftime("%Y-%m-%dT00:00:00Z")
    until = _shopify_iso_day(end_date, end_of_day=True) if end_date else None
    combined: dict[str, dict] = defaultdict(lambda: {"revenue": 0.0, "orders": 0, "items": 0})

    with ThreadPoolExecutor(max_workers=len(stores) or 1) as pool:
        futures = {
            pool.submit(_fetch_style_revenue_for_store, s, styles, since, until): s["store_name"]
            for s in stores
        }
        for fut in as_completed(futures):
            store_name = futures[fut]
            try:
                per_store = fut.result()
            except Exception as e:
                print(f"[StyleRev] âš  {store_name} aggregation failed: {e}")
                continue
            for style, m in per_store.items():
                combined[style]["revenue"] += m["revenue"]
                combined[style]["orders"] += m["orders"]
                combined[style]["items"] += m["items"]

    return {style: {**m, "revenue": round(m["revenue"], 2)} for style, m in combined.items()}


def _fetch_top_sold_for_store(store: dict, since: str) -> dict[str, int]:
    """Fetch orders for one store and aggregate sold qty by style prefix.
    Returns dict like { "STYLE123": 45, "STYLE456": 12 }.
    """
    store_name = store["store_name"]
    shop_domain = store["shop_domain"]
    api_version = store.get("api_version") or "2024-04"

    by_style: dict[str, int] = defaultdict(int)

    try:
        creds = get_creds_with_valid_token(store_name)
        token = creds["access_token"]
    except Exception as e:
        print(f"[TopSold] âš  {store_name}: {e}")
        return by_style

    url = f"https://{shop_domain}/admin/api/{api_version}/orders.json"
    headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}
    params = {
        "status": "any",
        "created_at_min": since,
        "limit": 250,
        "fields": "id,created_at,line_items",
    }

    page = 0
    while url:
        page += 1
        resp = _fetch_with_retry(url, headers, params, context=f"[TopSold] {store_name} page {page}")
        if resp is None:
            break

        data = resp.json()
        orders = data.get("orders", [])

        for order in orders:
            for item in order.get("line_items", []):
                sku = (item.get("sku") or "").strip().upper()
                if not sku:
                    continue
                style = sku.split("-")[0] if "-" in sku else sku
                qty = item.get("quantity", 1)
                by_style[style] += qty

        link_header = resp.headers.get("Link", "")
        url = None
        params = None
        if 'rel="next"' in link_header:
            for part in link_header.split(","):
                if 'rel="next"' in part:
                    url = part.split("<")[1].split(">")[0]
                    break
        if not orders:
            break

    return by_style


def fetch_top_sold_products(days: int = 30, limit: int = 10) -> list[dict]:
    """Fetch top N products by units sold across all Shopify stores.

    Returns list sorted by sold descending:
        [{"style_number": "STYLE123", "sold": 45}, ...]
    """
    stores = get_all_stores()
    since = (datetime.utcnow() - timedelta(days=days)).strftime("%Y-%m-%dT00:00:00Z")

    aggregated: dict[str, int] = defaultdict(int)

    with ThreadPoolExecutor(max_workers=4) as pool:
        futures = {
            pool.submit(_fetch_top_sold_for_store, s, since): s["store_name"]
            for s in stores
        }
        for fut in as_completed(futures):
            try:
                result = fut.result()
                for style, qty in result.items():
                    aggregated[style] += qty
            except Exception as e:
                print(f"[TopSold] âš  {futures[fut]}: {e}")

    sorted_styles = sorted(aggregated.items(), key=lambda x: x[1], reverse=True)
    return [
        {"style_number": style, "sold": qty}
        for style, qty in sorted_styles[:limit]
    ]


# â”€â”€ Blog revenue attribution â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

def _fetch_blog_attributed_orders_for_store(store: dict, since: str) -> dict:
    """
    Fetch orders for one store, attribute revenue to /blogs/* landing pages.
    Returns dict keyed by blog URL path:
      { "/blogs/dresses/foo": {"revenue": 1234.56, "orders": 12, "items": 18} }
    """
    store_name = store["store_name"]
    shop_domain = store["shop_domain"]
    api_version = store.get("api_version") or "2024-04"

    attributed: dict[str, dict] = defaultdict(lambda: {"revenue": 0.0, "orders": 0, "items": 0})

    try:
        creds = get_creds_with_valid_token(store_name)
        token = creds["access_token"]
    except Exception as e:
        print(f"[BlogRev] âš  {store_name}: {e}")
        return dict(attributed)

    url = f"https://{shop_domain}/admin/api/{api_version}/orders.json"
    headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}
    params: dict | None = {
        "status": "any",
        "financial_status": "paid,partially_paid,partially_refunded",
        "created_at_min": since,
        "limit": 250,
        "fields": "id,created_at,total_price,landing_site,referring_site,line_items",
    }

    page = 0
    while url:
        page += 1
        resp = _fetch_with_retry(url, headers, params, context=f"[BlogRev] {store_name} page {page}")
        if resp is None:
            break

        data = resp.json()
        orders = data.get("orders", [])

        for order in orders:
            landing = (order.get("landing_site") or "").split("?")[0].rstrip("/")
            if not landing or not landing.startswith("/blogs/"):
                continue
            try:
                revenue = float(order.get("total_price") or 0)
            except (TypeError, ValueError):
                revenue = 0.0
            items = sum(int(li.get("quantity") or 0) for li in (order.get("line_items") or []))
            attributed[landing]["revenue"] += revenue
            attributed[landing]["orders"] += 1
            attributed[landing]["items"] += items

        link_header = resp.headers.get("Link", "")
        url = None
        params = None
        if 'rel="next"' in link_header:
            for part in link_header.split(","):
                if 'rel="next"' in part:
                    url = part.split("<")[1].split(">")[0]
                    break
        if not orders:
            break

    return dict(attributed)


def fetch_blog_revenue_attribution(days: int = 30, limit: int = 5) -> list[dict]:
    """
    Aggregate blog-attributed revenue across all connected Shopify stores.

    Returns top N blogs by total revenue (orders with landing_site starting with /blogs/).
    Each item: {"url", "revenue", "orders", "items", "stores": [store_name, ...]}
    """
    stores = get_all_stores()
    since = (datetime.utcnow() - timedelta(days=days)).strftime("%Y-%m-%dT00:00:00Z")

    combined: dict[str, dict] = defaultdict(lambda: {"revenue": 0.0, "orders": 0, "items": 0, "stores": set()})

    with ThreadPoolExecutor(max_workers=len(stores) or 1) as pool:
        futures = {
            pool.submit(_fetch_blog_attributed_orders_for_store, s, since): s["store_name"]
            for s in stores
        }
        for fut in as_completed(futures):
            store_name = futures[fut]
            try:
                per_store = fut.result()
            except Exception as e:
                print(f"[BlogRev] âš  {store_name} aggregation failed: {e}")
                continue
            for url, m in per_store.items():
                combined[url]["revenue"] += m["revenue"]
                combined[url]["orders"] += m["orders"]
                combined[url]["items"] += m["items"]
                combined[url]["stores"].add(store_name)

    result = [
        {
            "url": url,
            "revenue": round(m["revenue"], 2),
            "orders": m["orders"],
            "items": m["items"],
            "stores": sorted(m["stores"]),
        }
        for url, m in combined.items()
    ]
    result.sort(key=lambda r: r["revenue"], reverse=True)
    return result[:limit]


def _shopify_iso_day(date_str: str, end_of_day: bool = False) -> str:
    dt = datetime.strptime(date_str, "%Y-%m-%d")
    if end_of_day:
        dt = dt.replace(hour=23, minute=59, second=59)
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def _fetch_blog_order_details_for_store(
    store: dict,
    blog_path: str,
    since: str,
    until: str | None = None,
) -> list[dict]:
    """Return Shopify orders whose landing_site exactly matches one blog path."""
    store_name = store["store_name"]
    shop_domain = store["shop_domain"]
    api_version = store.get("api_version") or "2024-04"
    out: list[dict] = []

    try:
        token = get_valid_token(store_name)
    except Exception as e:
        print(f"[BlogOrders] âš  {store_name}: {e}")
        return out

    url = f"https://{shop_domain}/admin/api/{api_version}/orders.json"
    headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}
    params: dict | None = {
        "status": "any",
        "financial_status": "paid,partially_paid,partially_refunded",
        "created_at_min": since,
        "limit": 250,
        "fields": "id,name,order_number,created_at,total_price,currency,email,customer,landing_site,line_items",
    }
    if until:
        params["created_at_max"] = until

    while url:
        try:
            resp = requests.get(url, headers=headers, params=params, timeout=30)
            if resp.status_code == 429:
                time.sleep(float(resp.headers.get("Retry-After", 2)))
                continue
            resp.raise_for_status()
        except Exception as e:
            print(f"[BlogOrders] âš  {store_name}: {e}")
            break

        orders = resp.json().get("orders", [])
        for order in orders:
            landing = (order.get("landing_site") or "").split("?", 1)[0].rstrip("/")
            if landing != blog_path:
                continue
            customer = order.get("customer") or {}
            first = (customer.get("first_name") or "").strip()
            last = (customer.get("last_name") or "").strip()
            email = (order.get("email") or customer.get("email") or "").strip()
            try:
                revenue = float(order.get("total_price") or 0)
            except (TypeError, ValueError):
                revenue = 0.0
            items = [
                {
                    "title": li.get("title") or "",
                    "sku": li.get("sku") or "",
                    "quantity": int(li.get("quantity") or 0),
                    "price": float(li.get("price") or 0),
                }
                for li in (order.get("line_items") or [])
            ]
            out.append({
                "store": store_name,
                "order_id": str(order.get("id") or ""),
                "order_name": order.get("name") or f"#{order.get('order_number') or ''}",
                "created_at": order.get("created_at") or "",
                "customer_name": " ".join(p for p in (first, last) if p).strip(),
                "customer_email": email,
                "revenue": round(revenue, 2),
                "currency": order.get("currency") or "USD",
                "items": items,
            })

        link_header = resp.headers.get("Link", "")
        url = None
        params = None
        if 'rel="next"' in link_header:
            for part in link_header.split(","):
                if 'rel="next"' in part:
                    url = part.split("<")[1].split(">")[0]
                    break
        if not orders:
            break

    return out


def fetch_blog_order_details(
    blog_path: str,
    days: int = 30,
    start_date: str | None = None,
    end_date: str | None = None,
) -> list[dict]:
    """Order/customer details for direct blog landing-site attribution."""
    clean_path = (blog_path or "").split("?", 1)[0].rstrip("/")
    if not clean_path.startswith("/blogs/"):
        return []

    stores = get_all_stores()
    if not stores:
        return []

    since = _shopify_iso_day(start_date) if start_date else (datetime.utcnow() - timedelta(days=days)).strftime("%Y-%m-%dT00:00:00Z")
    until = _shopify_iso_day(end_date, end_of_day=True) if end_date else None
    orders: list[dict] = []

    with ThreadPoolExecutor(max_workers=len(stores) or 1) as pool:
        futures = {
            pool.submit(_fetch_blog_order_details_for_store, s, clean_path, since, until): s["store_name"]
            for s in stores
        }
        for fut in as_completed(futures):
            try:
                orders.extend(fut.result())
            except Exception as e:
                print(f"[BlogOrders] âš  aggregation failed: {e}")

    orders.sort(key=lambda o: o.get("created_at") or "", reverse=True)
    return orders


def _fetch_landing_page_revenue_for_store(
    store: dict,
    landing_paths: set[str],
    since: str,
    until: str | None = None,
) -> dict:
    """
    Fetch orders for one store and attribute revenue to exact landing_site paths.
    Used by the Content table for blogs, product pages, and meta-description rows.
    """
    store_name = store["store_name"]
    shop_domain = store["shop_domain"]
    api_version = store.get("api_version") or "2024-04"

    attributed: dict[str, dict] = defaultdict(lambda: {"revenue": 0.0, "orders": 0, "items": 0})

    try:
        token = get_valid_token(store_name)
    except Exception as e:
        print(f"[LandingRev] âš  {store_name}: {e}")
        return dict(attributed)

    url = f"https://{shop_domain}/admin/api/{api_version}/orders.json"
    headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}
    params: dict | None = {
        "status": "any",
        "financial_status": "paid,partially_paid,partially_refunded",
        "created_at_min": since,
        "limit": 250,
        "fields": "id,created_at,total_price,landing_site,line_items",
    }
    if until:
        params["created_at_max"] = until

    while url:
        try:
            resp = requests.get(url, headers=headers, params=params, timeout=30)
            if resp.status_code == 429:
                time.sleep(float(resp.headers.get("Retry-After", 2)))
                continue
            resp.raise_for_status()
        except Exception as e:
            print(f"[LandingRev] âš  {store_name}: {e}")
            break

        orders = resp.json().get("orders", [])
        for order in orders:
            landing = (order.get("landing_site") or "").split("?")[0].rstrip("/")
            if landing not in landing_paths:
                continue
            try:
                revenue = float(order.get("total_price") or 0)
            except (TypeError, ValueError):
                revenue = 0.0
            items = sum(int(li.get("quantity") or 0) for li in (order.get("line_items") or []))
            attributed[landing]["revenue"] += revenue
            attributed[landing]["orders"] += 1
            attributed[landing]["items"] += items

        link_header = resp.headers.get("Link", "")
        url = None
        params = None
        if 'rel="next"' in link_header:
            for part in link_header.split(","):
                if 'rel="next"' in part:
                    url = part.split("<")[1].split(">")[0]
                    break
        if not orders:
            break

    return dict(attributed)


def fetch_landing_page_revenue_attribution(
    landing_paths: list[str],
    days: int = 30,
    start_date: str | None = None,
    end_date: str | None = None,
) -> dict[str, dict]:
    """
    Aggregate exact landing-page revenue across all connected Shopify stores.
    Returns {path: {"revenue": float, "orders": int, "items": int}}.
    """
    paths = {p.rstrip("/") for p in landing_paths if p}
    if not paths:
        return {}

    stores = get_all_stores()
    if not stores:
        return {}

    since = _shopify_iso_day(start_date) if start_date else (datetime.utcnow() - timedelta(days=days)).strftime("%Y-%m-%dT00:00:00Z")
    until = _shopify_iso_day(end_date, end_of_day=True) if end_date else None
    combined: dict[str, dict] = defaultdict(lambda: {"revenue": 0.0, "orders": 0, "items": 0})

    with ThreadPoolExecutor(max_workers=len(stores) or 1) as pool:
        futures = {
            pool.submit(_fetch_landing_page_revenue_for_store, s, paths, since, until): s["store_name"]
            for s in stores
        }
        for fut in as_completed(futures):
            store_name = futures[fut]
            try:
                per_store = fut.result()
            except Exception as e:
                print(f"[LandingRev] âš  {store_name} aggregation failed: {e}")
                continue
            for path, m in per_store.items():
                combined[path]["revenue"] += m["revenue"]
                combined[path]["orders"] += m["orders"]
                combined[path]["items"] += m["items"]

    return {path: {**m, "revenue": round(m["revenue"], 2)} for path, m in combined.items()}


# â”€â”€ SEO organic revenue attribution â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
#
# Heuristic: an order is "organic-attributed" when its referring_site host
# is a known search engine AND its landing_site does NOT carry a paid-ad
# click identifier (gclid, msclkid, fbclid, etc.). Used as a fallback when
# GA4 e-commerce events aren't fully configured.

_ORGANIC_HOSTS_RX = re.compile(
    r"(?:^|\.)(google\.|bing\.|yahoo\.|duckduckgo\.|ecosia\.|yandex\.|baidu\.)",
    re.IGNORECASE,
)
_PAID_CLICK_PARAMS = ("gclid=", "gad_source=", "msclkid=", "fbclid=", "utm_medium=cpc",
                      "utm_medium=paid", "utm_medium=ppc")


def _is_organic_order(order: dict) -> bool:
    """True when referring_site is a search engine and landing has no paid-click params."""
    ref = (order.get("referring_site") or "").lower()
    landing = (order.get("landing_site") or "").lower()
    if not _ORGANIC_HOSTS_RX.search(ref):
        return False
    return not any(p in landing for p in _PAID_CLICK_PARAMS)


def _fetch_organic_orders_for_store(store: dict, since: str) -> dict:
    """Per-store totals for organic-attributed orders. Returns {revenue, orders, items}."""
    store_name = store["store_name"]
    shop_domain = store["shop_domain"]
    api_version = store.get("api_version") or "2024-04"

    totals = {"revenue": 0.0, "orders": 0, "items": 0}

    try:
        creds = get_creds_with_valid_token(store_name)
        token = creds["access_token"]
    except Exception as e:
        print(f"[SEORev] âš  {store_name}: {e}")
        return totals

    url = f"https://{shop_domain}/admin/api/{api_version}/orders.json"
    headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}
    params: dict | None = {
        "status": "any",
        "financial_status": "paid,partially_paid,partially_refunded",
        "created_at_min": since,
        "limit": 250,
        "fields": "id,created_at,total_price,landing_site,referring_site,line_items",
    }

    page = 0
    while url:
        page += 1
        resp = _fetch_with_retry(url, headers, params, context=f"[SEORev] {store_name} page {page}")
        if resp is None:
            break

        data = resp.json()
        orders = data.get("orders", [])

        for order in orders:
            if not _is_organic_order(order):
                continue
            try:
                revenue = float(order.get("total_price") or 0)
            except (TypeError, ValueError):
                revenue = 0.0
            items = sum(int(li.get("quantity") or 0) for li in (order.get("line_items") or []))
            totals["revenue"] += revenue
            totals["orders"] += 1
            totals["items"] += items

        link_header = resp.headers.get("Link", "")
        url = None
        params = None
        if 'rel="next"' in link_header:
            for part in link_header.split(","):
                if 'rel="next"' in part:
                    url = part.split("<")[1].split(">")[0]
                    break
        if not orders:
            break

    return totals


def fetch_organic_revenue_attribution(days: int = 30) -> dict:
    """
    Sum organic-attributed revenue across all connected Shopify stores.
    Used as fallback when GA4 e-commerce events return zero revenue.

    Returns: {"revenue": float, "orders": int, "items": int, "stores": [names]}
    """
    stores = get_all_stores()
    since = (datetime.utcnow() - timedelta(days=days)).strftime("%Y-%m-%dT00:00:00Z")

    combined = {"revenue": 0.0, "orders": 0, "items": 0, "stores": []}

    if not stores:
        return combined

    with ThreadPoolExecutor(max_workers=len(stores)) as pool:
        futures = {
            pool.submit(_fetch_organic_orders_for_store, s, since): s["store_name"]
            for s in stores
        }
        for fut in as_completed(futures):
            store_name = futures[fut]
            try:
                per_store = fut.result()
            except Exception as e:
                print(f"[SEORev] âš  {store_name} aggregation failed: {e}")
                continue
            combined["revenue"] += per_store["revenue"]
            combined["orders"] += per_store["orders"]
            combined["items"] += per_store["items"]
            if per_store["orders"] > 0:
                combined["stores"].append(store_name)

    combined["revenue"] = round(combined["revenue"], 2)
    combined["stores"].sort()
    return combined


# â”€â”€ Collection revenue attribution â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
#
# Mirrors the blog attribution logic but matches `/collections/*` landing
# pages. GA4 can't attribute revenue/transactions to a non-checkout pagePath,
# so the SEO Collection Performance tab merges GA4 traffic with this Shopify
# per-collection revenue lookup.

def _fetch_collection_attributed_orders_for_store(store: dict, since: str) -> dict:
    """Per-store orders attributed to /collections/* landing pages."""
    store_name = store["store_name"]
    shop_domain = store["shop_domain"]
    api_version = store.get("api_version") or "2024-04"

    attributed: dict[str, dict] = defaultdict(lambda: {"revenue": 0.0, "orders": 0, "items": 0})

    try:
        creds = get_creds_with_valid_token(store_name)
        token = creds["access_token"]
    except Exception as e:
        print(f"[CollRev] âš  {store_name}: {e}")
        return dict(attributed)

    url = f"https://{shop_domain}/admin/api/{api_version}/orders.json"
    headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}
    params: dict | None = {
        "status": "any",
        "financial_status": "paid,partially_paid,partially_refunded",
        "created_at_min": since,
        "limit": 250,
        "fields": "id,created_at,total_price,landing_site,referring_site,line_items",
    }

    page = 0
    while url:
        page += 1
        resp = _fetch_with_retry(url, headers, params, context=f"[CollRev] {store_name} page {page}")
        if resp is None:
            break

        data = resp.json()
        orders = data.get("orders", [])

        for order in orders:
            landing = (order.get("landing_site") or "").split("?")[0].rstrip("/")
            if not landing or not landing.startswith("/collections/"):
                continue
            try:
                revenue = float(order.get("total_price") or 0)
            except (TypeError, ValueError):
                revenue = 0.0
            items = sum(int(li.get("quantity") or 0) for li in (order.get("line_items") or []))
            attributed[landing]["revenue"] += revenue
            attributed[landing]["orders"] += 1
            attributed[landing]["items"] += items

        link_header = resp.headers.get("Link", "")
        url = None
        params = None
        if 'rel="next"' in link_header:
            for part in link_header.split(","):
                if 'rel="next"' in part:
                    url = part.split("<")[1].split(">")[0]
                    break
        if not orders:
            break

    return dict(attributed)


def fetch_collection_revenue_attribution(days: int = 30) -> dict[str, dict]:
    """
    Aggregate /collections/* landing-page revenue across all Shopify stores.
    Returns dict keyed by collection URL path:
      { "/collections/prom-dresses": {"revenue": float, "orders": int, "items": int} }
    Empty dict when no orders match.
    """
    stores = get_all_stores()
    if not stores:
        return {}
    since = (datetime.utcnow() - timedelta(days=days)).strftime("%Y-%m-%dT00:00:00Z")

    combined: dict[str, dict] = defaultdict(lambda: {"revenue": 0.0, "orders": 0, "items": 0})

    with ThreadPoolExecutor(max_workers=len(stores)) as pool:
        futures = {
            pool.submit(_fetch_collection_attributed_orders_for_store, s, since): s["store_name"]
            for s in stores
        }
        for fut in as_completed(futures):
            store_name = futures[fut]
            try:
                per_store = fut.result()
            except Exception as e:
                print(f"[CollRev] âš  {store_name} aggregation failed: {e}")
                continue
            for url, m in per_store.items():
                combined[url]["revenue"] += m["revenue"]
                combined[url]["orders"] += m["orders"]
                combined[url]["items"] += m["items"]

    # Round revenue once at the end
    result = {url: {**m, "revenue": round(m["revenue"], 2)} for url, m in combined.items()}
    print(f"[CollRev] {days}d: {len(result)} collections with attributed revenue")
    return result


def get_shopify_product_details_by_skus(skus: list[str]) -> dict[str, dict]:
    """
    Query Shopify GraphQL API in parallel to fetch live metadata (title, tags, status, price, inventory)
    for a list of SKUs.
    """
    if not skus:
        return {}

    unique_skus = list(set(s for s in skus if s))
    results = {}

    try:
        creds = get_creds_with_valid_token("tdo")
        api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
        url = f"https://{creds['shop_domain']}/admin/api/{api_version}/graphql.json"
        headers = {
            "X-Shopify-Access-Token": creds["access_token"],
            "Content-Type": "application/json",
        }
    except Exception as e:
        print(f"[ShopifyMarketing] Failed to get credentials or token: {e}")
        return {}

    query = """
    query searchProduct($q: String!) {
      products(first: 1, query: $q) {
        edges {
          node {
            id
            handle
            title
            status
            tags
            onlineStoreUrl
            variants(first: 10) {
              edges {
                node {
                  sku
                  price
                  inventoryQuantity
                }
              }
            }
          }
        }
      }
    }
    """

    def _fetch_one(sku: str) -> tuple[str, dict | None]:
        try:
            q = f"sku:'{sku}'"
            resp = requests.post(
                url,
                headers=headers,
                json={"query": query, "variables": {"q": q}},
                timeout=10,
            )
            if resp.status_code == 200:
                data_json = resp.json()
                edges = data_json.get("data", {}).get("products", {}).get("edges", [])
                if edges:
                    node = edges[0]["node"]
                    variants = [v["node"] for v in node.get("variants", {}).get("edges", [])]
                    # Find a variant matching the SKU (case insensitive)
                    var_match = next(
                        (v for v in variants if (v.get("sku") or "").strip().upper() == sku.strip().upper()),
                        {}
                    )
                    
                    price_val = None
                    if var_match.get("price") is not None:
                        try:
                            price_val = float(var_match["price"])
                        except ValueError:
                            pass

                    return sku, {
                        "title": node.get("title"),
                        "status": node.get("status"),
                        "tags": node.get("tags") or [],
                        "online_url": node.get("onlineStoreUrl"),
                        "price": price_val,
                        "inventory": var_match.get("inventoryQuantity"),
                    }
        except Exception as e:
            print(f"[ShopifyMarketing] SKU {sku} search failed: {e}")
        return sku, None

    with ThreadPoolExecutor(max_workers=5) as pool:
        for sku, info in pool.map(_fetch_one, unique_skus):
            if info:
                results[sku] = info

    return results


def fetch_vendor_30d_sales() -> dict[str, int]:
    """
    Fetch units sold in the last 30 days grouped by vendor (designer) name from all Shopify stores.
    Returns: {"Dylan & Davids": 42, "Vendor B": 10, ...} (keys formatted in lowercase for matching)
    """
    stores = get_all_stores()
    since = (datetime.utcnow() - timedelta(days=30)).strftime("%Y-%m-%dT00:00:00Z")
    vendor_sales = defaultdict(int)

    def fetch_store_orders(store: dict) -> dict[str, int]:
        st_name = store["store_name"]
        st_domain = store["shop_domain"]
        api_ver = store.get("api_version") or "2024-04"
        res = defaultdict(int)

        try:
            creds = get_creds_with_valid_token(st_name)
            token = creds["access_token"]
        except Exception as e:
            print(f"[Vendor30dSales] Could not get token for {st_name}: {e}")
            return res

        url = f"https://{st_domain}/admin/api/{api_ver}/orders.json"
        headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}
        params = {
            "status": "any",
            "created_at_min": since,
            "limit": 250,
            "fields": "id,line_items",
        }

        page = 0
        while url:
            page += 1
            resp = _fetch_with_retry(url, headers, params, context=f"[Vendor30dSales] {st_name} page {page}")
            if resp is None:
                break

            data = resp.json()
            orders = data.get("orders", [])
            for order in orders:
                for item in order.get("line_items", []):
                    v_name = (item.get("vendor") or "").strip()
                    if v_name:
                        qty = int(item.get("quantity") or 1)
                        res[v_name.lower()] += qty

            link_header = resp.headers.get("Link", "")
            url = None
            params = None
            if 'rel="next"' in link_header:
                for part in link_header.split(","):
                    if 'rel="next"' in part:
                        url = part.split("<")[1].split(">")[0]
                        break

            if not orders:
                break

        return res

    with ThreadPoolExecutor(max_workers=min(len(stores), 8) or 1) as pool:
        futures = {pool.submit(fetch_store_orders, s): s["store_name"] for s in stores}
        for fut in as_completed(futures):
            try:
                st_sales = fut.result()
                for v_key, qty in st_sales.items():
                    vendor_sales[v_key] += qty
            except Exception as e:
                print(f"[Vendor30dSales] Error fetching for {futures[fut]}: {e}")

    return dict(vendor_sales)


