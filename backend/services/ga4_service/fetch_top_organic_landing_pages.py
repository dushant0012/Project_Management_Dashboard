# Loaded with the other parts of this package. Names defined above are shared.



########################### END OF COLLECTION PARTS   ###########################




def fetch_top_organic_landing_pages(start_date: str, end_date: str, limit: int = 10) -> list[dict]:
    """
    Top landing pages from organic search over the given window, ordered by
    sessions. Uses the `landingPage` dimension (first page in each session).
    """
    client = _get_ga4_client()
    try:
        from google.analytics.data_v1beta.types import OrderBy
    except ImportError:
        OrderBy = None  # type: ignore

    request_kwargs = dict(
        property=f"properties/{GA4_PROPERTY_ID}",
        date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
        dimensions=[Dimension(name="landingPage")],
        metrics=[
            Metric(name="sessions"),
            Metric(name="totalUsers"),
        ],
        dimension_filter=_organic_channel_filter(),
        limit=limit,
    )
    if OrderBy is not None:
        request_kwargs["order_bys"] = [
            OrderBy(metric=OrderBy.MetricOrderBy(metric_name="sessions"), desc=True)
        ]

    try:
        response = _ga4_report(client, RunReportRequest(**request_kwargs))
    except Exception as e:
        print(f"[GA4-SEO] Ã¢Å¡Â  top organic landing pages query failed: {e}")
        return []

    results = []
    for row in response.rows or []:
        path = row.dimension_values[0].value.split("?")[0].rstrip("/")
        m = row.metric_values
        results.append({
            "url": path or "/",
            "sessions": int(m[0].value),
            "users": int(m[1].value),
        })
    print(f"[GA4-SEO] Top organic landing pages: {len(results)} rows")
    return results


def fetch_top_revenue_blogs(days: int = 30, limit: int = 5) -> list[dict]:
    """
    Fetch the top blog URLs (under /blogs/*) by purchaseRevenue from GA4.
    Returns list of {url, revenue, transactions, sessions, users, pageviews}
    sorted descending by revenue. Empty list if e-commerce events not configured.
    """
    client = _get_ga4_client()

    try:
        from google.analytics.data_v1beta.types import OrderBy
    except ImportError:
        OrderBy = None  # type: ignore

    print(f"[GA4] Fetching top {limit} revenue-generating blogs over {days} days")

    request_kwargs = dict(
        property=f"properties/{GA4_PROPERTY_ID}",
        date_ranges=[DateRange(start_date=f"{days}daysAgo", end_date="today")],
        dimensions=[Dimension(name="pagePath")],
        metrics=[
            Metric(name="purchaseRevenue"),
            Metric(name="transactions"),
            Metric(name="sessions"),
            Metric(name="totalUsers"),
            Metric(name="screenPageViews"),
        ],
        dimension_filter=FilterExpression(
            filter=Filter(
                field_name="pagePath",
                string_filter=Filter.StringFilter(
                    value="/blogs/",
                    match_type=Filter.StringFilter.MatchType.BEGINS_WITH,
                ),
            )
        ),
        limit=limit,
    )
    if OrderBy is not None:
        request_kwargs["order_bys"] = [
            OrderBy(metric=OrderBy.MetricOrderBy(metric_name="purchaseRevenue"), desc=True)
        ]

    try:
        response = _ga4_report(client, RunReportRequest(**request_kwargs))
    except Exception as e:
        print(f"[GA4] Ã¢Å¡Â  Revenue query failed (e-commerce likely not configured): {e}")
        return []

    results = []
    for row in response.rows:
        raw_path = row.dimension_values[0].value.split("?")[0].rstrip("/")
        m = row.metric_values
        revenue = float(m[0].value)
        # Skip zero-revenue rows Ã¢â‚¬â€ they're not "top revenue" by definition
        if revenue <= 0:
            continue
        results.append({
            "url": raw_path,
            "revenue": revenue,
            "transactions": int(m[1].value),
            "sessions": int(m[2].value),
            "users": int(m[3].value),
            "pageviews": int(m[4].value),
        })

    print(f"[GA4] Ã¢Å“â€¦ Top revenue blogs: {len(results)} with non-zero revenue")
    return results


# Ã¢â€â‚¬Ã¢â€â‚¬ Organic Audit functions Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
# All filtered to Organic Search channel only.


def fetch_organic_traffic_leaks(start_date: str, end_date: str, min_sessions: int = 10) -> list[dict]:
    """
    Product pages with significant organic traffic but ZERO revenue.
    Collection pages are excluded Ã¢â‚¬â€ they don't directly attribute revenue in GA4.
    Also excludes homepage, search, account, and static pages.

    Returns: [{url, sessions, users}] sorted by sessions desc.
    These are genuine product-page revenue recovery opportunities.
    """
    client = _get_ga4_client()
    # Pages to exclude from leak detection
    _EXCLUDED_PREFIXES = (
        "/search", "/account", "/cart", "/checkout",
        "/pages/", "/policies/", "/sitemap",
    )
    _EXCLUDED_EXACT = {"/", ""}

    try:
        from google.analytics.data_v1beta.types import OrderBy, FilterExpressionList
        resp = client.run_report(RunReportRequest(
            property=f"properties/{GA4_PROPERTY_ID}",
            date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
            dimensions=[Dimension(name="pagePath")],
            metrics=[
                Metric(name="sessions"),
                Metric(name="totalUsers"),
                Metric(name="purchaseRevenue"),
                Metric(name="transactions"),
            ],
            dimension_filter=FilterExpression(
                and_group=FilterExpressionList(expressions=[
                    _organic_channel_filter(),
                    # Only /products/* pages Ã¢â‚¬â€ these directly sell items
                    FilterExpression(filter=Filter(
                        field_name="pagePath",
                        string_filter=Filter.StringFilter(
                            value="/products/",
                            match_type=Filter.StringFilter.MatchType.BEGINS_WITH,
                        ),
                    )),
                ])
            ),
            order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="sessions"), desc=True)],
            limit=5000,
        ), timeout=_GA4_TIMEOUT)
        rows = []
        for row in resp.rows or []:
            url      = row.dimension_values[0].value.split("?")[0].rstrip("/") or "/"
            sessions = int(row.metric_values[0].value)
            revenue  = float(row.metric_values[2].value)
            txns     = int(row.metric_values[3].value)
            if sessions < min_sessions:
                continue
            if url in _EXCLUDED_EXACT:
                continue
            if any(url.startswith(p) for p in _EXCLUDED_PREFIXES):
                continue
            if revenue > 0 or txns > 0:
                continue   # only zero-revenue product pages
            rows.append({
                "url":      url,
                "sessions": sessions,
                "users":    int(row.metric_values[1].value),
            })
        return rows
    except Exception as e:
        print(f"[GA4-OA] Ã¢Å¡Â  fetch_organic_traffic_leaks failed: {e}")
        return []


def fetch_organic_declining_pages(start_date: str, end_date: str, limit: int = 15) -> list[dict]:
    """
    Pages that lost the most organic sessions vs the prior equal-length period.

    Uses TWO separate GA4 queries (one per period) instead of a single
    multi-date-range query. This avoids the ordering bias that cuts off
    declining pages: a multi-date-range query orders by current-period sessions
    descending, so pages with low current but high previous sessions (the ones
    we want) fall below the row limit and are never returned.

    Returns: [{url, sessions_curr, sessions_prev, pct_change}] sorted worst first.
    """
    from google.analytics.data_v1beta.types import OrderBy
    from concurrent.futures import ThreadPoolExecutor as _TP

    client = _get_ga4_client()
    try:
        s      = datetime.strptime(start_date, "%Y-%m-%d").date()
        e      = datetime.strptime(end_date,   "%Y-%m-%d").date()
        days   = (e - s).days + 1
        prev_e = s - timedelta(days=1)
        prev_s = prev_e - timedelta(days=days - 1)

        def _run_period(sd: str, ed: str) -> dict[str, int]:
            resp = client.run_report(RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[DateRange(start_date=sd, end_date=ed)],
                dimensions=[Dimension(name="pagePath")],
                metrics=[Metric(name="sessions")],
                dimension_filter=_organic_channel_filter(),
                order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="sessions"), desc=True)],
                limit=500,
            ), timeout=_GA4_TIMEOUT)
            return {
                row.dimension_values[0].value.split("?")[0].rstrip("/") or "/":
                int(row.metric_values[0].value)
                for row in resp.rows or []
            }

        with _TP(max_workers=2) as pool:
            f_curr = pool.submit(_run_period, start_date, end_date)
            f_prev = pool.submit(_run_period, prev_s.isoformat(), prev_e.isoformat())
        curr = f_curr.result()
        prev = f_prev.result()

        rows = []
        # Check all URLs that had traffic in the PREVIOUS period (catches drops to near-zero)
        all_urls = set(prev.keys()) | set(curr.keys())
        for url in all_urls:
            prev_val = prev.get(url, 0)
            curr_val = curr.get(url, 0)
            if prev_val < 30:
                continue   # too little prior traffic Ã¢â‚¬â€ noise
            pct = round((curr_val - prev_val) / prev_val * 100, 1)
            if pct >= -15:
                continue   # only flag meaningful drops (>15%)
            rows.append({
                "url":           url,
                "sessions_curr": curr_val,
                "sessions_prev": prev_val,
                "pct_change":    pct,
            })

        rows.sort(key=lambda x: x["pct_change"])   # worst first
        return rows[:limit]
    except Exception as ex:
        print(f"[GA4-OA] Ã¢Å¡Â  fetch_organic_declining_pages failed: {ex}")
        return []


def fetch_organic_session_duration(start_date: str, end_date: str, limit: int = 2000) -> list[dict]:
    """
    Pages with very short average organic session duration (< 20 seconds).
    Short sessions = content doesn't match search intent = ranking signal.
    Returns: [{url, sessions, avg_duration_s}] sorted by avg_duration_s asc.
    """
    client = _get_ga4_client()
    try:
        from google.analytics.data_v1beta.types import OrderBy
        resp = client.run_report(RunReportRequest(
            property=f"properties/{GA4_PROPERTY_ID}",
            date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
            dimensions=[Dimension(name="pagePath")],
            metrics=[
                Metric(name="sessions"),
                Metric(name="userEngagementDuration"),
            ],
            dimension_filter=_organic_channel_filter(),
            order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="sessions"), desc=True)],
            limit=1000,
        ), timeout=_GA4_TIMEOUT)
        # Exclude navigation/utility pages Ã¢â‚¬â€ only flag product + collection pages
        _CONTENT_PREFIXES = ("/products/", "/collections/", "/blogs/")
        rows = []
        for row in resp.rows or []:
            url      = row.dimension_values[0].value.split("?")[0].rstrip("/") or "/"
            sessions = int(row.metric_values[0].value)
            if sessions < 30:
                continue
            if not any(url.startswith(p) for p in _CONTENT_PREFIXES):
                continue   # skip homepage, search, account, etc.
            eng_dur = float(row.metric_values[1].value)
            avg_dur = round(eng_dur / sessions, 1) if sessions else 0
            if avg_dur > 30:
                continue   # only very low engagement
            rows.append({
                "url":            url,
                "sessions":       sessions,
                "avg_duration_s": avg_dur,
            })
        rows.sort(key=lambda x: x["avg_duration_s"])
        return rows[:limit]
    except Exception as e:
        print(f"[GA4-OA] Ã¢Å¡Â  fetch_organic_session_duration failed: {e}")
        return []


def fetch_organic_by_device(start_date: str, end_date: str) -> dict:
    """
    Organic conversion rate broken down by device category.
    Returns: {desktop: {sessions, conv_rate}, mobile: {...}, tablet: {...}}
    """
    client = _get_ga4_client()
    try:
        resp = client.run_report(RunReportRequest(
            property=f"properties/{GA4_PROPERTY_ID}",
            date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
            dimensions=[Dimension(name="deviceCategory")],
            metrics=[
                Metric(name="sessions"),
                Metric(name="transactions"),
                Metric(name="purchaseRevenue"),
            ],
            dimension_filter=_organic_channel_filter(),
            limit=10,
        ), timeout=_GA4_TIMEOUT)
        result = {}
        for row in resp.rows or []:
            device   = row.dimension_values[0].value.lower()
            sessions = int(row.metric_values[0].value)
            txns     = int(row.metric_values[1].value)
            revenue  = float(row.metric_values[2].value)
            conv     = round(txns / sessions * 100, 2) if sessions else 0.0
            result[device] = {
                "sessions":     sessions,
                "transactions": txns,
                "revenue":      round(revenue, 2),
                "conv_rate":    conv,
            }
        return result
    except Exception as e:
        print(f"[GA4-OA] Ã¢Å¡Â  fetch_organic_by_device failed: {e}")
        return {}


def fetch_organic_by_country(start_date: str, end_date: str, limit: int = 25) -> list[dict]:
    """
    Non-US countries sending organic traffic with low/zero conversion.
    Returns: [{country, sessions, revenue, conv_rate}] sorted by sessions desc.
    """
    client = _get_ga4_client()
    try:
        from google.analytics.data_v1beta.types import OrderBy
        resp = client.run_report(RunReportRequest(
            property=f"properties/{GA4_PROPERTY_ID}",
            date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
            dimensions=[Dimension(name="country")],
            metrics=[
                Metric(name="sessions"),
                Metric(name="transactions"),
                Metric(name="purchaseRevenue"),
            ],
            dimension_filter=_organic_channel_filter(),
            order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="sessions"), desc=True)],
            limit=20,
        ), timeout=_GA4_TIMEOUT)
        rows = []
        for row in resp.rows or []:
            country  = row.dimension_values[0].value
            if country in ("United States", "(not set)"):
                continue
            sessions = int(row.metric_values[0].value)
            txns     = int(row.metric_values[1].value)
            revenue  = float(row.metric_values[2].value)
            if sessions < 20:
                continue
            conv = round(txns / sessions * 100, 2) if sessions else 0.0
            rows.append({
                "country":      country,
                "sessions":     sessions,
                "transactions": txns,
                "revenue":      round(revenue, 2),
                "conv_rate":    conv,
            })
        return rows[:limit]
    except Exception as e:
        print(f"[GA4-OA] Ã¢Å¡Â  fetch_organic_by_country failed: {e}")
        return []


def fetch_organic_blog_performance(start_date: str, end_date: str, limit: int = 420) -> list[dict]:
    """
    Blog pages by organic traffic: sessions, revenue, and engagement.
    Shows which blog content is working vs dead weight.
    Returns: [{url, sessions, revenue, transactions, avg_duration_s}] sorted by sessions desc.
    """
    client = _get_ga4_client()
    try:
        from google.analytics.data_v1beta.types import OrderBy, FilterExpressionList
        resp = client.run_report(RunReportRequest(
            property=f"properties/{GA4_PROPERTY_ID}",
            date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
            dimensions=[Dimension(name="pagePath")],
            metrics=[
                Metric(name="sessions"),
                Metric(name="purchaseRevenue"),
                Metric(name="transactions"),
                Metric(name="userEngagementDuration"),
            ],
            dimension_filter=FilterExpression(
                and_group=FilterExpressionList(expressions=[
                    _organic_channel_filter(),
                    FilterExpression(filter=Filter(
                        field_name="pagePath",
                        string_filter=Filter.StringFilter(
                            value="/blogs/",
                            match_type=Filter.StringFilter.MatchType.BEGINS_WITH,
                        ),
                    )),
                ])
            ),
            order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="sessions"), desc=True)],
            limit=limit * 2,
        ), timeout=_GA4_TIMEOUT)
        rows = []
        for row in resp.rows or []:
            sessions = int(row.metric_values[0].value)
            if sessions < 5:
                continue
            eng_dur  = float(row.metric_values[3].value)
            avg_dur  = round(eng_dur / sessions, 1) if sessions else 0
            rows.append({
                "url":            row.dimension_values[0].value.split("?")[0].rstrip("/"),
                "sessions":       sessions,
                "revenue":        round(float(row.metric_values[1].value), 2),
                "transactions":   int(row.metric_values[2].value),
                "avg_duration_s": avg_dur,
            })
        return rows[:limit]
    except Exception as e:
        print(f"[GA4-OA] Ã¢Å¡Â  fetch_organic_blog_performance failed: {e}")
        return []


def fetch_organic_404_pages(start_date: str, end_date: str) -> list[dict]:
    """
    Detect organic traffic landing on 404 error pages.

    Shopify's 404 page loads with GA4 tracking, so GA4 records the session.
    We detect them by page title containing '404', 'not found', or 'page not found'.
    These represent wasted organic clicks: Google ranked a URL Ã¢â€ â€™ user clicked Ã¢â€ â€™ got an error.

    Returns: [{url, page_title, sessions, users}] sorted by sessions desc.
    These are high-priority fixes Ã¢â‚¬â€ Google will eventually drop these rankings.
    """
    client = _get_ga4_client()
    try:
        from google.analytics.data_v1beta.types import OrderBy, FilterExpressionList

        # Two detection strategies in parallel:
        # 1. Page title contains 404-related text (most reliable for Shopify)
        # 2. pagePath contains "/404" (some platforms use this)
        def _query_by_filter(filter_expr) -> list[dict]:
            resp = client.run_report(RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
                dimensions=[Dimension(name="pagePath"), Dimension(name="pageTitle")],
                metrics=[Metric(name="sessions"), Metric(name="totalUsers")],
                dimension_filter=FilterExpression(
                    and_group=FilterExpressionList(expressions=[
                        _organic_channel_filter(),
                        filter_expr,
                    ])
                ),
                order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="sessions"), desc=True)],
                limit=200,
            ), timeout=_GA4_TIMEOUT)
            rows = []
            for row in resp.rows or []:
                sessions = int(row.metric_values[0].value)
                if sessions < 2:
                    continue
                rows.append({
                    "url":         row.dimension_values[0].value.split("?")[0].rstrip("/") or "/",
                    "page_title":  row.dimension_values[1].value,
                    "sessions":    sessions,
                    "users":       int(row.metric_values[1].value),
                })
            return rows

        # Strategy 1: page title contains "not found" (catches Shopify's "404 Page Not Found")
        title_filter = FilterExpression(filter=Filter(
            field_name="pageTitle",
            string_filter=Filter.StringFilter(
                value="not found",
                match_type=Filter.StringFilter.MatchType.CONTAINS,
                case_sensitive=False,
            ),
        ))

        # Strategy 2: pagePath starts with "/404" or contains "/404"
        path_filter = FilterExpression(filter=Filter(
            field_name="pagePath",
            string_filter=Filter.StringFilter(
                value="/404",
                match_type=Filter.StringFilter.MatchType.CONTAINS,
            ),
        ))

        # Run both, deduplicate by URL
        from concurrent.futures import ThreadPoolExecutor as _TPE
        all_rows: dict[str, dict] = {}
        with _TPE(max_workers=2) as pool:
            f1 = pool.submit(_query_by_filter, title_filter)
            f2 = pool.submit(_query_by_filter, path_filter)
            for rows in [f1.result(), f2.result()]:
                for row in rows:
                    url = row["url"]
                    if url not in all_rows or row["sessions"] > all_rows[url]["sessions"]:
                        all_rows[url] = row

        result = sorted(all_rows.values(), key=lambda x: x["sessions"], reverse=True)
        print(f"[GA4-OA] Organic 404 pages: {len(result)} found")
        return result

    except Exception as e:
        print(f"[GA4-OA] Ã¢Å¡Â  fetch_organic_404_pages failed: {e}")
        return []


def fetch_organic_bounce_rate(start_date: str, end_date: str, limit: int = 500) -> list[dict]:
    """
    Product and collection pages with high organic bounce rate (>60%).
    High bounce = visitors open the page and immediately leave.
    Returns: [{url, sessions, bounce_rate}] sorted by bounce_rate desc.
    """
    client = _get_ga4_client()
    try:
        from google.analytics.data_v1beta.types import OrderBy, FilterExpressionList
        resp = client.run_report(RunReportRequest(
            property=f"properties/{GA4_PROPERTY_ID}",
            date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
            dimensions=[Dimension(name="pagePath")],
            metrics=[Metric(name="sessions"), Metric(name="bounceRate")],
            dimension_filter=FilterExpression(
                and_group=FilterExpressionList(expressions=[
                    _organic_channel_filter(),
                    FilterExpression(filter=Filter(
                        field_name="pagePath",
                        string_filter=Filter.StringFilter(
                            value="/products/",
                            match_type=Filter.StringFilter.MatchType.BEGINS_WITH,
                        ),
                    )),
                ])
            ),
            order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="bounceRate"), desc=True)],
            limit=1000,
        ), timeout=_GA4_TIMEOUT)
        rows = []
        for row in resp.rows or []:
            sessions     = int(row.metric_values[0].value)
            bounce_rate  = round(float(row.metric_values[1].value) * 100, 1)
            if sessions < 30:
                continue
            if bounce_rate < 60:
                continue   # only high-bounce pages
            rows.append({
                "url":         row.dimension_values[0].value.split("?")[0].rstrip("/"),
                "sessions":    sessions,
                "bounce_rate": bounce_rate,
            })
        rows.sort(key=lambda x: x["bounce_rate"], reverse=True)
        return rows[:limit]
    except Exception as e:
        print(f"[GA4-OA] Ã¢Å¡Â  fetch_organic_bounce_rate failed: {e}")
        return []


def fetch_organic_atc_rate_by_product(start_date: str, end_date: str, limit: int = 500) -> list[dict]:
    """
    Product pages with low add-to-cart rate from organic traffic.
    ATC rate = add_to_cart events / view_item events per product page.
    Low ATC rate = product description / images / price are not convincing.
    Returns: [{url, view_item_count, atc_count, atc_rate_pct}] sorted by atc_rate asc.
    """
    client = _get_ga4_client()
    try:
        from google.analytics.data_v1beta.types import FilterExpressionList

        def _run(event_name: str) -> dict[str, int]:
            resp = client.run_report(RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
                dimensions=[Dimension(name="pagePath")],
                metrics=[Metric(name="eventCount")],
                dimension_filter=FilterExpression(
                    and_group=FilterExpressionList(expressions=[
                        _organic_channel_filter(),
                        FilterExpression(filter=Filter(
                            field_name="eventName",
                            string_filter=Filter.StringFilter(
                                value=event_name,
                                match_type=Filter.StringFilter.MatchType.EXACT,
                            ),
                        )),
                        FilterExpression(filter=Filter(
                            field_name="pagePath",
                            string_filter=Filter.StringFilter(
                                value="/products/",
                                match_type=Filter.StringFilter.MatchType.BEGINS_WITH,
                            ),
                        )),
                    ])
                ),
                limit=1000,
            ), timeout=_GA4_TIMEOUT)
            return {
                row.dimension_values[0].value.split("?")[0].rstrip("/"): int(row.metric_values[0].value)
                for row in resp.rows or []
            }

        # Run both GA4 event queries in parallel â€” independent, no data dependency
        from concurrent.futures import ThreadPoolExecutor as _TP2
        with _TP2(max_workers=2) as _p:
            f_views = _p.submit(_run, "view_item")
            f_atcs  = _p.submit(_run, "add_to_cart")
        views = f_views.result()
        atcs  = f_atcs.result()

        rows = []
        for url, view_count in views.items():
            if view_count < 20:
                continue
            atc_count = atcs.get(url, 0)
            atc_rate  = round(atc_count / view_count * 100, 1)
            if atc_rate > 15:
                continue   # only flag low-ATC pages

            # Distinguish genuine low ATC from tracking gaps.
            # atc_count == 0 with many views = likely a variant-selector product
            # where GA4 fires add_to_cart on a different URL (e.g. after selecting size).
            # Flag it but mark as possible tracking gap so the UI can differentiate.
            tracking_gap = (atc_count == 0 and view_count >= 50)

            rows.append({
                "url":             url,
                "view_item_count": view_count,
                "atc_count":       atc_count,
                "atc_rate_pct":    atc_rate,
                "tracking_gap":    tracking_gap,
            })
        # Sort: real low-ATC first (atc_count > 0), then 0-event pages
        rows.sort(key=lambda x: (x["tracking_gap"], x["atc_rate_pct"]))
        return rows[:limit]
    except Exception as e:
        print(f"[GA4-OA] Ã¢Å¡Â  fetch_organic_atc_rate_by_product failed: {e}")
        return []


# Ã¢â€â‚¬Ã¢â€â‚¬ NEW: 4 enhanced organic audit functions Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

def fetch_organic_yoy_trend(start_date: str, end_date: str) -> dict:
    """
    Compare organic traffic/revenue this period vs the same period 1 year ago.
    Uses two separate GA4 queries (dateRange is NOT a valid dimension in GA4 API).
    Returns: {curr_sessions, prev_sessions, pct_change, curr_revenue, prev_revenue, rev_pct_change, trend}
    """
    from concurrent.futures import ThreadPoolExecutor as _TP
    client = _get_ga4_client()
    try:
        s     = datetime.strptime(start_date, "%Y-%m-%d").date()
        e     = datetime.strptime(end_date,   "%Y-%m-%d").date()
        yoy_s = (s - timedelta(days=365)).isoformat()
        yoy_e = (e - timedelta(days=365)).isoformat()

        def _period(sd: str, ed: str) -> dict:
            resp = client.run_report(RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[DateRange(start_date=sd, end_date=ed)],
                metrics=[
                    Metric(name="sessions"),
                    Metric(name="purchaseRevenue"),
                    Metric(name="transactions"),
                ],
                dimension_filter=_organic_channel_filter(),
            ), timeout=_GA4_TIMEOUT)
            if resp.rows:
                row = resp.rows[0]
                return {
                    "sessions":     int(row.metric_values[0].value),
                    "revenue":      round(float(row.metric_values[1].value), 2),
                    "transactions": int(row.metric_values[2].value),
                }
            return {"sessions": 0, "revenue": 0.0, "transactions": 0}

        with _TP(max_workers=2) as pool:
            f_curr = pool.submit(_period, start_date, end_date)
            f_prev = pool.submit(_period, yoy_s, yoy_e)
        curr = f_curr.result()
        prev = f_prev.result()

        pct     = round((curr["sessions"] - prev["sessions"]) / prev["sessions"] * 100, 1) if prev["sessions"] else 0
        rev_pct = round((curr["revenue"]  - prev["revenue"])  / prev["revenue"]  * 100, 1) if prev["revenue"]  else 0
        return {
            "curr_sessions":  curr["sessions"],
            "prev_sessions":  prev["sessions"],
            "pct_change":     pct,
            "curr_revenue":   curr["revenue"],
            "prev_revenue":   prev["revenue"],
            "rev_pct_change": rev_pct,
            "trend":          "growing" if pct > 5 else "declining" if pct < -5 else "stable",
        }
    except Exception as ex:
        print(f"[GA4-OA] Ã¢Å¡Â  fetch_organic_yoy_trend failed: {ex}")
        return {}


def fetch_organic_single_page_sessions(start_date: str, end_date: str, limit: int = 15) -> list[dict]:
    """
    Product landing pages where organic visitors have very low engagement (non-engaged > 65%).
    High non-engagement approximates single-page / bounce visits.
    Returns: [{url, sessions, non_engaged_pct, bounce_rate_pct}] sorted by non_engaged_pct desc.
    """
    from google.analytics.data_v1beta.types import OrderBy, FilterExpressionList
    client = _get_ga4_client()
    try:
        resp = client.run_report(RunReportRequest(
            property=f"properties/{GA4_PROPERTY_ID}",
            date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
            dimensions=[Dimension(name="landingPage")],
            metrics=[
                Metric(name="sessions"),
                Metric(name="engagementRate"),
                Metric(name="bounceRate"),
            ],
            dimension_filter=FilterExpression(
                and_group=FilterExpressionList(expressions=[
                    _organic_channel_filter(),
                    FilterExpression(filter=Filter(
                        field_name="landingPage",
                        string_filter=Filter.StringFilter(
                            value="/products/",
                            match_type=Filter.StringFilter.MatchType.BEGINS_WITH,
                        ),
                    )),
                ])
            ),
            order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="sessions"), desc=True)],
            limit=500,
        ), timeout=_GA4_TIMEOUT)

        rows = []
        for row in resp.rows or []:
            sessions    = int(row.metric_values[0].value)
            eng_rate    = float(row.metric_values[1].value)
            bounce_rate = float(row.metric_values[2].value)
            if sessions < 20:
                continue
            non_engaged = round((1 - eng_rate) * 100, 1)
            if non_engaged < 65:
                continue
            rows.append({
                "url":             row.dimension_values[0].value.split("?")[0].rstrip("/"),
                "sessions":        sessions,
                "non_engaged_pct": non_engaged,
                "bounce_rate_pct": round(bounce_rate * 100, 1),
            })
        rows.sort(key=lambda x: x["non_engaged_pct"], reverse=True)
        return rows[:limit]
    except Exception as ex:
        print(f"[GA4-OA] Ã¢Å¡Â  fetch_organic_single_page_sessions failed: {ex}")
        return []


def fetch_organic_cart_abandonment(start_date: str, end_date: str) -> dict:
    """
    Organic visitors who added to cart but never started checkout.
    Returns: {atc_count, checkout_count, abandoned_count, abandonment_rate_pct}
    """
    from google.analytics.data_v1beta.types import FilterExpressionList
    from concurrent.futures import ThreadPoolExecutor as _TP
    client = _get_ga4_client()

    def _event_count(event_name: str) -> int:
        try:
            resp = client.run_report(RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
                metrics=[Metric(name="eventCount")],
                dimension_filter=FilterExpression(
                    and_group=FilterExpressionList(expressions=[
                        _organic_channel_filter(),
                        FilterExpression(filter=Filter(
                            field_name="eventName",
                            string_filter=Filter.StringFilter(
                                value=event_name,
                                match_type=Filter.StringFilter.MatchType.EXACT,
                            ),
                        )),
                    ])
                ),
            ), timeout=_GA4_TIMEOUT)
            return int(resp.rows[0].metric_values[0].value) if resp.rows else 0
        except Exception as ex:
            print(f"[GA4-OA] âš  cart_abandonment event_count({event_name}) failed: {ex}")
            return 0

    try:
        with _TP(max_workers=2) as pool:
            f_atc = pool.submit(_event_count, "add_to_cart")
            f_chk = pool.submit(_event_count, "begin_checkout")
        atc_count      = f_atc.result()
        checkout_count = f_chk.result()
        abandoned      = max(atc_count - checkout_count, 0)
        abandonment_pct = round(abandoned / atc_count * 100, 1) if atc_count else 0
        return {
            "atc_count":            atc_count,
            "checkout_count":       checkout_count,
            "abandoned_count":      abandoned,
            "abandonment_rate_pct": abandonment_pct,
        }
    except Exception as ex:
        print(f"[GA4-OA] Ã¢Å¡Â  fetch_organic_cart_abandonment failed: {ex}")
        return {}


def fetch_organic_new_vs_returning(start_date: str, end_date: str) -> dict:
    """
    New vs returning visitor breakdown for organic traffic.
    Returns: {new_sessions, returning_sessions, new_pct, returning_pct, new_conv, returning_conv}
    """
    client = _get_ga4_client()
    try:
        resp = client.run_report(RunReportRequest(
            property=f"properties/{GA4_PROPERTY_ID}",
            date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
            dimensions=[Dimension(name="newVsReturning")],
            metrics=[
                Metric(name="sessions"),
                Metric(name="transactions"),
                Metric(name="purchaseRevenue"),
            ],
            dimension_filter=_organic_channel_filter(),
            limit=5,
        ), timeout=_GA4_TIMEOUT)

        data: dict = {}
        for row in resp.rows or []:
            label    = row.dimension_values[0].value.lower()
            sessions = int(row.metric_values[0].value)
            txns     = int(row.metric_values[1].value)
            rev      = round(float(row.metric_values[2].value), 2)
            conv     = round(txns / sessions * 100, 2) if sessions else 0.0
            data[label] = {"sessions": sessions, "transactions": txns, "revenue": rev, "conv_rate": conv}

        new_s  = data.get("new",       {}).get("sessions", 0)
        ret_s  = data.get("returning", {}).get("sessions", 0)
        total  = new_s + ret_s
        return {
            "new_sessions":       new_s,
            "returning_sessions": ret_s,
            "new_pct":            round(new_s / total * 100, 1) if total else 0,
            "returning_pct":      round(ret_s / total * 100, 1) if total else 0,
            "new_conv":           data.get("new",       {}).get("conv_rate", 0.0),
            "returning_conv":     data.get("returning", {}).get("conv_rate", 0.0),
            "new_revenue":        data.get("new",       {}).get("revenue",   0.0),
            "returning_revenue":  data.get("returning", {}).get("revenue",   0.0),
        }
    except Exception as ex:
        print(f"[GA4-OA] Ã¢Å¡Â  fetch_organic_new_vs_returning failed: {ex}")
        return {}


def fetch_organic_landing_page_revenue(start_date: str, end_date: str) -> dict:
    """
    Returns per-URL organic revenue using the landingPage dimension.

    landingPage attribution = revenue from sessions that STARTED on that URL.
    This avoids double-counting that occurs with pagePath attribution
    (where every page touched in a session gets full revenue credit).

    Returns: { "/products/my-dress": {"revenue": 342.50, "transactions": 3} }
    Only includes URLs with revenue > 0; pages absent from the dict earned $0.
    """
    from google.analytics.data_v1beta.types import OrderBy
    client = _get_ga4_client()
    try:
        resp = client.run_report(RunReportRequest(
            property=f"properties/{GA4_PROPERTY_ID}",
            date_ranges=[DateRange(start_date=start_date, end_date=end_date)],
            dimensions=[Dimension(name="landingPage")],
            metrics=[
                Metric(name="purchaseRevenue"),
                Metric(name="transactions"),
                Metric(name="sessions"),
            ],
            dimension_filter=_organic_channel_filter(),
            order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="purchaseRevenue"), desc=True)],
            limit=2000,
        ), timeout=_GA4_TIMEOUT)

        result: dict = {}
        for row in resp.rows or []:
            url      = row.dimension_values[0].value.split("?")[0].rstrip("/") or "/"
            revenue  = round(float(row.metric_values[0].value), 2)
            txns     = int(row.metric_values[1].value)
            sessions = int(row.metric_values[2].value)
            if revenue <= 0 and txns == 0:
                continue   # skip zero-revenue rows Ã¢â‚¬â€ absence from dict signals $0
            result[url] = {
                "revenue":      revenue,
                "transactions": txns,
                "sessions":     sessions,
            }

        print(f"[GA4-OA] Landing page revenue: {len(result)} URLs with revenue > $0")
        return result
    except Exception as ex:
        print(f"[GA4-OA] Ã¢Å¡Â  fetch_organic_landing_page_revenue failed: {ex}")
        return {}


