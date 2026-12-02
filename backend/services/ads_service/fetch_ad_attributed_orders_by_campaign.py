# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations


def fetch_ad_attributed_orders_by_campaign(start_d: date, end_d: date) -> dict:
    """
    Verified Shopify paid orders grouped by utm_campaign.

    Returns campaigns keyed by utm_campaign plus totals for paid orders that
    are missing utm_campaign. No inference is made when Shopify lacks UTM data.
    """
    try:
        stores = get_all_stores()
    except Exception as e:
        print(f"[Ads/Shopify] ⚠ get_all_stores failed: {e}")
        return {
            "campaigns": {},
            "paid_without_campaign": {
                "revenue": 0.0, "orders": 0, "items": 0,
                "new_orders": 0, "new_revenue": 0.0, "returning_orders": 0, "returning_revenue": 0.0
            },
            "daily_stats": {},
            "store_error": True
        }

    since_iso = f"{start_d.isoformat()}T00:00:00Z"
    until_iso = f"{end_d.isoformat()}T23:59:59Z"
    combined: dict[str, dict] = defaultdict(lambda: {
        "revenue": 0.0,
        "orders": 0,
        "items": 0,
        "sources": defaultdict(int),
        "mediums": defaultdict(int),
        "stores": set(),
        "new_orders": 0,
        "new_revenue": 0.0,
        "returning_orders": 0,
        "returning_revenue": 0.0,
    })
    missing = {
        "revenue": 0.0, "orders": 0, "items": 0,
        "new_orders": 0, "new_revenue": 0.0, "returning_orders": 0, "returning_revenue": 0.0
    }
    daily_combined: dict[str, dict] = defaultdict(lambda: {
        "new_orders": 0,
        "new_revenue": 0.0,
        "returning_orders": 0,
        "returning_revenue": 0.0,
    })

    with ThreadPoolExecutor(max_workers=max(1, len(stores))) as pool:
        futures = {pool.submit(_fetch_ad_orders_by_campaign_for_store, s, since_iso, until_iso): s["store_name"] for s in stores}
        for fut in as_completed(futures):
            try:
                result = fut.result()
            except Exception as e:
                print(f"[Ads/Shopify] ⚠ campaign attribution aggregation failed: {e}")
                continue
            for name, rec in result.get("campaigns", {}).items():
                dst = combined[name]
                dst["revenue"] += rec["revenue"]
                dst["orders"] += rec["orders"]
                dst["items"] += rec["items"]
                dst["new_orders"] += rec.get("new_orders", 0)
                dst["new_revenue"] += rec.get("new_revenue", 0.0)
                dst["returning_orders"] += rec.get("returning_orders", 0)
                dst["returning_revenue"] += rec.get("returning_revenue", 0.0)
                for src, count in rec.get("sources", {}).items():
                    dst["sources"][src] += count
                for med, count in rec.get("mediums", {}).items():
                    dst["mediums"][med] += count
                dst["stores"].update(rec.get("stores", []))
            gap = result.get("paid_without_campaign", {})
            missing["revenue"] += gap.get("revenue", 0.0)
            missing["orders"] += gap.get("orders", 0)
            missing["items"] += gap.get("items", 0)
            missing["new_orders"] += gap.get("new_orders", 0)
            missing["new_revenue"] += gap.get("new_revenue", 0.0)
            missing["returning_orders"] += gap.get("returning_orders", 0)
            missing["returning_revenue"] += gap.get("returning_revenue", 0.0)

            for d, v in result.get("daily_stats", {}).items():
                daily_combined[d]["new_orders"] += v["new_orders"]
                daily_combined[d]["new_revenue"] += v["new_revenue"]
                daily_combined[d]["returning_orders"] += v["returning_orders"]
                daily_combined[d]["returning_revenue"] += v["returning_revenue"]

    return {
        "campaigns": {
            name: {
                "revenue": round(v["revenue"], 2),
                "orders": v["orders"],
                "items": v["items"],
                "sources": dict(v["sources"]),
                "mediums": dict(v["mediums"]),
                "stores": sorted(v["stores"]),
                "new_orders": v["new_orders"],
                "new_revenue": round(v["new_revenue"], 2),
                "returning_orders": v["returning_orders"],
                "returning_revenue": round(v["returning_revenue"], 2),
            }
            for name, v in combined.items()
        },
        "paid_without_campaign": {
            "revenue": round(missing["revenue"], 2),
            "orders": missing["orders"],
            "items": missing["items"],
            "new_orders": missing["new_orders"],
            "new_revenue": round(missing["new_revenue"], 2),
            "returning_orders": missing["returning_orders"],
            "returning_revenue": round(missing["returning_revenue"], 2),
        },
        "daily_stats": {
            d: {
                "new_orders": v["new_orders"],
                "new_revenue": round(v["new_revenue"], 2),
                "returning_orders": v["returning_orders"],
                "returning_revenue": round(v["returning_revenue"], 2),
            }
            for d, v in daily_combined.items()
        }
    }


def fetch_ad_attributed_orders(start_d: date, end_d: date) -> dict:
    """
    Aggregate ad-attributed Shopify orders across all stores in parallel.

    Returns:
      {
        "revenue": float,        # total ad-attributed revenue
        "orders": int,
        "items": int,
        "aov": float,
        "by_medium": {medium: {"revenue", "orders"}},
        "by_source": {source: {"revenue", "orders"}},
        "by_date":   [{"date", "revenue", "orders"}]   # zero-filled
      }
    """
    try:
        stores = get_all_stores()
    except Exception as e:
        print(f"[Ads/Shopify] ⚠ get_all_stores failed: {e}")
        return {"revenue": 0.0, "orders": 0, "items": 0, "aov": 0.0,
                "by_medium": {}, "by_source": {}, "by_date": []}

    if not stores:
        return {"revenue": 0.0, "orders": 0, "items": 0, "aov": 0.0,
                "by_medium": {}, "by_source": {}, "by_date": []}

    since_iso = f"{start_d.isoformat()}T00:00:00Z"
    until_iso = f"{end_d.isoformat()}T23:59:59Z"

    combined: dict = {
        "revenue": 0.0, "orders": 0, "items": 0,
        "by_medium": defaultdict(lambda: {"revenue": 0.0, "orders": 0}),
        "by_source": defaultdict(lambda: {"revenue": 0.0, "orders": 0}),
        "by_date":   defaultdict(lambda: {"revenue": 0.0, "orders": 0}),
    }

    with ThreadPoolExecutor(max_workers=max(1, len(stores))) as pool:
        futures = {
            pool.submit(_fetch_ad_orders_for_store, s, since_iso, until_iso): s["store_name"]
            for s in stores
        }
        for fut in as_completed(futures):
            store_name = futures[fut]
            try:
                per = fut.result()
            except Exception as e:
                print(f"[Ads/Shopify] ⚠ {store_name} aggregation failed: {e}")
                continue
            combined["revenue"] += per["revenue"]
            combined["orders"]  += per["orders"]
            combined["items"]   += per["items"]
            for med, m in per["by_medium"].items():
                combined["by_medium"][med]["revenue"] += m["revenue"]
                combined["by_medium"][med]["orders"]  += m["orders"]
            for src, m in per["by_source"].items():
                combined["by_source"][src]["revenue"] += m["revenue"]
                combined["by_source"][src]["orders"]  += m["orders"]
            for d, m in per["by_date"].items():
                combined["by_date"][d]["revenue"] += m["revenue"]
                combined["by_date"][d]["orders"]  += m["orders"]

    # Zero-fill the date series
    date_series: list[dict] = []
    days = (end_d - start_d).days + 1
    for i in range(days):
        d = (start_d + timedelta(days=i)).isoformat()
        m = combined["by_date"].get(d) or {"revenue": 0.0, "orders": 0}
        date_series.append({
            "date":    d,
            "revenue": round(m["revenue"], 2),
            "orders":  m["orders"],
        })

    aov = round(combined["revenue"] / combined["orders"], 2) if combined["orders"] else 0.0

    return {
        "revenue":   round(combined["revenue"], 2),
        "orders":    combined["orders"],
        "items":     combined["items"],
        "aov":       aov,
        "by_medium": {k: {"revenue": round(v["revenue"], 2), "orders": v["orders"]}
                      for k, v in combined["by_medium"].items()},
        "by_source": {k: {"revenue": round(v["revenue"], 2), "orders": v["orders"]}
                      for k, v in combined["by_source"].items()},
        "by_date":   date_series,
    }


def _ga4_date_dimension() -> Dimension:
    return Dimension(name="date")


def _parse_ga4_date(raw: str | None) -> str:
    """Convert GA4 YYYYMMDD date string to YYYY-MM-DD."""
    if not raw or len(raw) != 8:
        return ""
    return f"{raw[:4]}-{raw[4:6]}-{raw[6:8]}"


def fetch_paid_sources_conversions(start_d: date, end_d: date) -> list[dict]:
    """Fetch GA4 transactions and revenue grouped by date, traffic source and campaign, filtered to paid."""
    if not GA4_AVAILABLE:
        return []
    try:
        client = _get_ga4_client()
        resp = _ga4_report(client, RunReportRequest(
            property=f"properties/{GA4_PROPERTY_ID}",
            date_ranges=[_date_range(start_d, end_d)],
            dimensions=[
                Dimension(name="date"),
                Dimension(name="sessionSource"),
                Dimension(name="sessionCampaignName")
            ],
            metrics=[
                Metric(name="transactions"),
                Metric(name="purchaseRevenue")
            ],
            dimension_filter=_paid_filter(),
            order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="transactions"), desc=True)],
            limit=100000,
        ))
        rows = []
        for row in resp.rows or []:
            date_str = _parse_ga4_date(row.dimension_values[0].value)
            source = (row.dimension_values[1].value or "other").lower()
            campaign = (row.dimension_values[2].value or "").strip()
            if campaign.lower() in ("(not set)", "(organic)", "(direct)", "null", "undefined"):
                campaign = ""

            if "google" in source:
                source = "google"
            elif "facebook" in source or "instagram" in source or "fb" in source:
                source = "facebook"
            elif "bing" in source:
                source = "bing"
            elif "pinterest" in source:
                source = "pinterest"
            
            purchases = _safe_int(row.metric_values[0].value)
            revenue = _safe_float(row.metric_values[1].value)
            rows.append({
                "date": date_str,
                "source_system": "GA4",
                "source": source,
                "campaign": campaign,
                "spend": "",
                "purchases": str(purchases),
                "orders": str(purchases),
                "purchase_value": f"{revenue:.2f}",
                "roas": "",
                "cpa": "",
            })
        return rows
    except Exception as e:
        print(f"[Ads/GA4] ⚠ fetch_paid_sources_conversions failed: {e}")
        return []


def fetch_shopify_sources_conversions(start_d: date, end_d: date) -> list[dict]:
    """Fetch Shopify orders and revenue grouped by date, traffic source and campaign, filtered to paid."""
    try:
        stores = get_all_stores()
    except Exception as e:
        print(f"[Ads/Shopify] ⚠ get_all_stores failed: {e}")
        return []

    if not stores:
        return []

    since_iso = f"{start_d.isoformat()}T00:00:00Z"
    until_iso = f"{end_d.isoformat()}T23:59:59Z"
    
    by_key = defaultdict(lambda: {"orders": 0, "revenue": 0.0})
    import threading
    lock = threading.Lock()

    def fetch_store_orders(store: dict):
        store_name = store["store_name"]
        shop_domain = store["shop_domain"]
        api_version = store.get("api_version") or "2024-04"
        try:
            token = get_valid_token(store_name)
        except Exception as e:
            print(f"[Ads/Shopify] ⚠ {store_name} token fetch failed: {e}")
            return
            
        url = f"https://{shop_domain}/admin/api/{api_version}/orders.json"
        headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}
        params = {
            "status": "any",
            "financial_status": "paid,partially_paid,partially_refunded",
            "created_at_min": since_iso,
            "created_at_max": until_iso,
            "limit": 250,
            "fields": "id,created_at,total_price,landing_site,line_items",
        }
        
        while url:
            try:
                resp = requests.get(url, headers=headers, params=params, timeout=30)
                if resp.status_code == 429:
                    time.sleep(float(resp.headers.get("Retry-After", 2)))
                    continue
                resp.raise_for_status()
            except Exception as e:
                print(f"[Ads/Shopify] ⚠ {store_name} fetch failed: {e}")
                break
                
            orders = resp.json().get("orders", [])
            local_by_key = defaultdict(lambda: {"orders": 0, "revenue": 0.0})
            for order in orders:
                landing = order.get("landing_site")
                medium = _utm_medium_from_landing(landing)
                if medium not in PAID_UTM_MEDIUMS:
                    continue
                source = (_utm_source_from_landing(landing) or "other").lower()
                campaign = _utm_campaign_from_landing(landing) or ""
                
                if "google" in source:
                    source = "google"
                elif "facebook" in source or "instagram" in source or "fb" in source:
                    source = "facebook"
                elif "bing" in source:
                    source = "bing"
                elif "pinterest" in source:
                    source = "pinterest"
                
                order_date = (order.get("created_at") or "")[:10]
                if order_date < start_d.isoformat() or order_date > end_d.isoformat():
                    continue
                revenue = _safe_float(order.get("total_price"))
                local_by_key[(order_date, source, campaign)]["orders"] += 1
                local_by_key[(order_date, source, campaign)]["revenue"] += revenue
                
            with lock:
                for key, metrics in local_by_key.items():
                    by_key[key]["orders"] += metrics["orders"]
                    by_key[key]["revenue"] += metrics["revenue"]
                    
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

    with ThreadPoolExecutor(max_workers=max(1, len(stores))) as pool:
        pool.map(fetch_store_orders, stores)
        
    rows = []
    for (order_date, source, campaign), data in by_key.items():
        if not order_date:
            continue
        rows.append({
            "date": order_date,
            "source_system": "Shopify",
            "source": source,
            "campaign": campaign,
            "spend": "",
            "purchases": str(data["orders"]),
            "orders": str(data["orders"]),
            "purchase_value": f"{data['revenue']:.2f}",
            "roas": "",
            "cpa": "",
        })
    return rows


def fetch_meta_conversions_daily(start_str: str, end_str: str) -> list[dict]:
    """Fetch Meta campaign insights with daily breakdown (time_increment=1)."""
    try:
        raw = _meta_call_insights(
            META_ACCOUNT_ID,
            "campaign_name,date_start,spend,actions,action_values",
            {
                "level": "campaign",
                "time_range": f'{{"since":"{start_str}","until":"{end_str}"}}',
                "time_increment": 1,
            },
        )
    except Exception as e:
        print(f"[Conversions/Meta] ⚠ _call_meta failed: {e}")
        return []

    rows = []
    for r in raw:
        date_str = r.get("date_start", "")
        campaign = r.get("campaign_name", "")
        if not date_str or not campaign:
            continue
        spend = float(r.get("spend", 0))
        purchases = int(_meta_get_action(r.get("actions"), "purchase"))
        val = float(_meta_get_action_value(r.get("action_values"), "purchase"))
        roas = round(val / spend, 2) if spend else 0.0
        cpa = round(spend / purchases, 2) if purchases else 0.0
        rows.append({
            "date": date_str,
            "source_system": "Meta",
            "source": "meta",
            "campaign": campaign,
            "spend": f"{spend:.2f}",
            "purchases": str(purchases),
            "orders": str(purchases),
            "purchase_value": f"{val:.2f}",
            "roas": f"{roas:.2f}" if spend else "",
            "cpa": f"{cpa:.2f}" if purchases else "",
        })
    return rows



def _page_path(value: str | None) -> str:
    raw = (value or "").strip()
    if not raw:
        return "-"
    try:
        parsed = urlparse(raw)
        path = parsed.path or raw
        if parsed.query:
            path = f"{path}?{parsed.query}"
        return path or raw
    except Exception:
        return raw


def _is_paid_visit(visit: dict | None) -> bool:
    if not visit:
        return False
    landing = visit.get("landingPage") or ""
    utm = visit.get("utmParameters") or {}
    medium = (utm.get("medium") or _utm_medium_from_landing(landing) or "").lower()
    if medium in PAID_UTM_MEDIUMS:
        return True
    source = (utm.get("source") or visit.get("source") or _utm_source_from_landing(landing) or "").lower()
    return any(token in source for token in ("google", "facebook", "instagram", "bing", "pinterest")) and medium not in {"organic", "email", "referral"}


def fetch_shopify_conversion_orders(start_d: date, end_d: date) -> dict[str, Any]:
    """Order-level Shopify conversion journey table for paid-attributed orders."""
    try:
        stores = get_all_stores()
    except Exception as e:
        print(f"[Ads/Shopify] get_all_stores failed: {e}")
        return {"rows": [], "row_count": 0, "error": str(e)}

    query = """
    query conversionOrders($query: String!, $cursor: String) {
      orders(first: 50, after: $cursor, query: $query, sortKey: CREATED_AT) {
        pageInfo { hasNextPage endCursor }
        edges {
          node {
            name
            createdAt
            currentSubtotalLineItemsQuantity
            currentTotalPriceSet { shopMoney { amount currencyCode } }
            customerJourneySummary {
              ready
              daysToConversion
              firstVisit { landingPage source occurredAt utmParameters { source medium campaign term content } }
              lastVisit { landingPage source occurredAt utmParameters { source medium campaign term content } }
            }
          }
        }
      }
    }
    """
    date_query = f"created_at:>={start_d.isoformat()} created_at:<={end_d.isoformat()} financial_status:paid"
    rows: list[dict] = []

    def fetch_store(store: dict) -> list[dict]:
        store_name = store.get("store_name") or ""
        shop_domain = store.get("shop_domain") or ""
        api_version = store.get("api_version") or "2024-04"
        if not shop_domain:
            return []
        try:
            token = get_valid_token(store_name)
        except Exception as e:
            print(f"[Ads/Shopify] {store_name} token fetch failed: {e}")
            return []

        url = f"https://{shop_domain}/admin/api/{api_version}/graphql.json"
        headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}
        cursor = None
        store_rows: list[dict] = []
        while True:
            try:
                resp = requests.post(url, headers=headers, json={"query": query, "variables": {"query": date_query, "cursor": cursor}}, timeout=30)
                if resp.status_code == 429:
                    time.sleep(float(resp.headers.get("Retry-After", 2)))
                    continue
                resp.raise_for_status()
                payload = resp.json()
                if payload.get("errors"):
                    print(f"[Ads/Shopify] order journey GraphQL errors for {store_name}: {payload.get('errors')}")
                    break
            except Exception as e:
                print(f"[Ads/Shopify] {store_name} order journey fetch failed: {e}")
                break

            orders = (((payload.get("data") or {}).get("orders") or {}))
            for edge in orders.get("edges") or []:
                order = edge.get("node") or {}
                journey = order.get("customerJourneySummary") or {}
                first_visit = journey.get("firstVisit") or {}
                last_visit = journey.get("lastVisit") or {}
                if not (_is_paid_visit(first_visit) or _is_paid_visit(last_visit)):
                    continue
                amount = (((order.get("currentTotalPriceSet") or {}).get("shopMoney") or {}).get("amount"))
                days = journey.get("daysToConversion")
                if days is None:
                    conversion_window = "Pending" if journey and not journey.get("ready", True) else "-"
                else:
                    conversion_window = f"{days} day" if int(days) == 1 else f"{days} days"
                store_rows.append({
                    "order": order.get("name") or "-",
                    "first_visit_page": _page_path(first_visit.get("landingPage")),
                    "last_visit_page": _page_path(last_visit.get("landingPage")),
                    "order_value": f"{_safe_float(amount):.2f}",
                    "no_of_items": int(order.get("currentSubtotalLineItemsQuantity") or 0),
                    "conversion_window": conversion_window,
                    "store": store_name,
                    "created_at": order.get("createdAt") or "",
                })
            page_info = orders.get("pageInfo") or {}
            if not page_info.get("hasNextPage"):
                break
            cursor = page_info.get("endCursor")
        return store_rows

    with ThreadPoolExecutor(max_workers=max(1, len(stores))) as pool:
        for result in pool.map(fetch_store, stores):
            rows.extend(result)

    rows.sort(key=lambda row: row.get("created_at") or "", reverse=True)
    return {
        "headers": ["order", "first_visit_page", "last_visit_page", "order_value", "no_of_items", "conversion_window"],
        "rows": rows,
        "row_count": len(rows),
        "last_updated": datetime.now().isoformat(),
    }

def fetch_conversions_live(start_d: date, end_d: date) -> dict[str, Any]:
    """Fetch live conversions from Meta, GA4, and Shopify in parallel with daily breakdown."""

    start_str = start_d.isoformat()
    end_str = end_d.isoformat()

    with ThreadPoolExecutor(max_workers=3) as pool:
        f_meta = pool.submit(fetch_meta_conversions_daily, start_str, end_str)
        f_ga4 = pool.submit(fetch_paid_sources_conversions, start_d, end_d)
        f_shopify = pool.submit(fetch_shopify_sources_conversions, start_d, end_d)

    try:
        meta_rows = f_meta.result()
    except Exception as e:
        print(f"[Conversions/Meta] ⚠ fetch_meta_conversions_daily failed: {e}")
        meta_rows = []

    try:
        ga4_rows = f_ga4.result()
    except Exception as e:
        print(f"[Conversions/GA4] ⚠ fetch_paid_sources_conversions failed: {e}")
        ga4_rows = []

    try:
        shopify_rows = f_shopify.result()
    except Exception as e:
        print(f"[Conversions/Shopify] ⚠ fetch_shopify_sources_conversions failed: {e}")
        shopify_rows = []

    all_rows = meta_rows + shopify_rows + ga4_rows

    headers = [
        "date",
        "source_system",
        "source",
        "campaign",
        "spend",
        "purchases",
        "orders",
        "purchase_value",
        "roas",
        "cpa"
    ]

    from datetime import timezone
    return {
        "headers": headers,
        "rows": all_rows,
        "row_count": len(all_rows),
        "last_updated": datetime.now(timezone.utc).isoformat(),
    }

