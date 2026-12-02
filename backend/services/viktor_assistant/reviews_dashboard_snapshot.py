# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations


def _reviews_dashboard_snapshot(tracker: SourceTracker | None = None) -> dict[str, Any]:
    try:
        from services.reviews_service import get_store_reviews_data, get_reviews_data

        store_payload = get_store_reviews_data(force=False)
        product_payload = get_reviews_data(force=False)
        store_reviews = store_payload.get("all_reviews") or []
        by_style = store_payload.get("by_style") or []
        product_styles = product_payload.get("by_style") or []
        if tracker:
            tracker.add(
                section="Reviews Dashboard",
                section_key="reviews",
                source="Reviews sheets",
            )

        def _rating_counts(rows: list[dict[str, Any]]) -> dict[str, int]:
            counts: dict[str, int] = {}
            for row in rows:
                key = str(row.get("rating") or "Unrated")
                counts[key] = counts.get(key, 0) + 1
            return counts

        total = len(store_reviews)
        avg_rating = round(
            sum(float(row.get("rating") or 0) for row in store_reviews) / total,
            1,
        ) if total else 0
        low_reviews = [row for row in store_reviews if 1 <= int(row.get("rating") or 0) <= 3]
        recent_reviews = sorted(
            store_reviews,
            key=lambda row: str(row.get("date_created") or ""),
            reverse=True,
        )[:20]
        top_styles = sorted(
            by_style,
            key=lambda row: int(row.get("count") or 0),
            reverse=True,
        )[:15]
        low_styles = sorted(
            by_style,
            key=lambda row: (int(row.get("low_rated_count") or 0), int(row.get("count") or 0)),
            reverse=True,
        )[:10]

        return {
            "available": True,
            "title": "Reviews Dashboard",
            "sheet_url": store_payload.get("sheet_url") or product_payload.get("sheet_url"),
            "store_sheet_url": store_payload.get("sheet_url"),
            "product_sheet_url": product_payload.get("sheet_url"),
            "generated_at": (store_payload.get("_meta") or {}).get("generated_at"),
            "cached": (store_payload.get("_meta") or {}).get("cached"),
            "counts": {
                "store_reviews": total,
                "store_styles": len(by_style),
                "product_reviews": int(product_payload.get("total_reviews") or 0),
                "product_styles": len(product_styles),
                "average_rating": avg_rating,
                "low_rated_reviews": len(low_reviews),
            },
            "rating_counts": _rating_counts(store_reviews),
            "top_styles": [
                {
                    "style": row.get("style"),
                    "vendor": row.get("vendor"),
                    "count": row.get("count"),
                    "average_rating": row.get("average_rating"),
                    "low_rated_count": row.get("low_rated_count"),
                    "last_review_date": row.get("last_review_date"),
                }
                for row in top_styles
            ],
            "low_rated_styles": [
                {
                    "style": row.get("style"),
                    "vendor": row.get("vendor"),
                    "count": row.get("count"),
                    "average_rating": row.get("average_rating"),
                    "low_rated_count": row.get("low_rated_count"),
                    "last_review_date": row.get("last_review_date"),
                }
                for row in low_styles
                if int(row.get("low_rated_count") or 0) > 0
            ],
            "recent_reviews": [
                {
                    "order_id": row.get("order_id"),
                    "rating": row.get("rating"),
                    "author": row.get("author"),
                    "comments": row.get("comments"),
                    "status": row.get("status"),
                    "date_created": row.get("date_created"),
                    "style": row.get("_extracted_style"),
                    "vendor": row.get("_extracted_vendor"),
                    "reply": row.get("reply"),
                    "location": row.get("location"),
                }
                for row in recent_reviews
            ],
            "note": "Use this for Reviews Dashboard questions: store/product review counts, average rating, rating distribution, top styles by reviews, low-rated reviews/styles, authors, comments, dates, replies, and specific review/order lookups.",
        }
    except Exception as exc:
        return {"available": False, "error": str(exc)}


def _is_seo_dashboard_question(question: str) -> bool:
    lowered = (question or "").lower()
    keywords = (
        "seo dashboard", "seo summary", "seo audit", "technical audit", "gsc technical audit",
        "google search console", "gsc", "organic seo", "organic search", "indexing",
        "canonical", "schema", "crawl health", "sitemap", "orphan pages", "404 errors",
        "never crawled", "seo issues", "critical seo", "seo warnings",
    )
    return any(keyword in lowered for keyword in keywords)


def _seo_date_range_from_question(question: str) -> tuple[str, str, int]:
    lowered = (question or "").lower()
    days = 30
    match = re.search(r"\b(7|14|30|60|90)\s*d(?:ays?)?\b", lowered)
    if match:
        days = int(match.group(1))
    elif "last week" in lowered or "7 day" in lowered:
        days = 7
    elif "last 14" in lowered:
        days = 14
    elif "last 60" in lowered:
        days = 60
    elif "last 90" in lowered:
        days = 90
    end = date.today()
    start = end - timedelta(days=days - 1)
    return start.isoformat(), end.isoformat(), days


def _seo_dashboard_snapshot(question: str = "", tracker: SourceTracker | None = None) -> dict[str, Any]:
    start, end, days = _seo_date_range_from_question(question)
    try:
        from services.seo.gsc_audit_service import get_gsc_audit_data

        payload = get_gsc_audit_data(start, end, force=False)
        issues = payload.get("issues") or []
        summary = payload.get("summary") or {}
        if tracker:
            tracker.add(section="SEO Dashboard", section_key="seo", source="GSC Technical Audit")
        return {
            "available": True,
            "date_range": {"start": start, "end": end, "days": days},
            "last_updated": payload.get("last_updated"),
            "total_inspected": payload.get("total_inspected"),
            "total_urls": payload.get("total_urls"),
            "summary": summary,
            "by_category": summary.get("by_category") or {},
            "by_severity": summary.get("by_severity") or {},
            "by_resource_type": summary.get("by_resource_type") or {},
            "top_issues": issues[:12],
            "critical_issues": [issue for issue in issues if str(issue.get("severity") or "").lower() == "critical"][:8],
            "warning_issues": [issue for issue in issues if str(issue.get("severity") or "").lower() == "warning"][:8],
            "note": "Use this for SEO Dashboard / GSC Technical Audit questions: total issues, critical/warning/info counts, categories, resource types, and top affected URLs.",
        }
    except Exception as exc:
        fallback: dict[str, Any] = {"available": False, "error": str(exc), "date_range": {"start": start, "end": end, "days": days}}
        try:
            with _connect(settings.DB_PATH) as conn:
                run = conn.execute(
                    "SELECT * FROM seo_audit_runs ORDER BY COALESCE(completed_at, started_at, created_at) DESC LIMIT 1"
                ).fetchone()
                if not run:
                    return fallback
                run_row = _row_dict(run)
                run_id = run_row.get("id")
                if tracker:
                    tracker.add_db_table("seo", conn, "seo_audit_runs")
                    tracker.add_db_table("seo", conn, "seo_audit_issues")
                return {
                    "available": True,
                    "fallback": True,
                    "fallback_error": str(exc),
                    "latest_run": run_row,
                    "summary": {
                        "total": run_row.get("issue_count") or 0,
                        "by_severity": _safe_rows(conn, "SELECT severity AS label, COUNT(*) AS count FROM seo_audit_issues WHERE run_id=? GROUP BY severity ORDER BY count DESC", (run_id,), tracker=tracker, section_key="seo"),
                        "by_category": _safe_rows(conn, "SELECT issue_type AS label, COUNT(*) AS count FROM seo_audit_issues WHERE run_id=? GROUP BY issue_type ORDER BY count DESC LIMIT 12", (run_id,), tracker=tracker, section_key="seo"),
                    },
                    "top_issues": _safe_rows(
                        conn,
                        "SELECT url, issue_type AS issue, severity, field AS issue_category, description, recommendation FROM seo_audit_issues WHERE run_id=? ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, id LIMIT 12",
                        (run_id,),
                        tracker=tracker,
                        section_key="seo",
                    ),
                    "note": "Fallback from latest stored SEO crawl audit because live GSC audit could not load.",
                }
        except Exception:
            return fallback


def _history_mentions_seo_dashboard(history: list[dict[str, Any]] | None) -> bool:
    for item in reversed(history or []):
        if not isinstance(item, dict):
            continue
        content = str(item.get("content") or "")
        if _is_seo_dashboard_question(content) or "SEO Dashboard" in content or "GSC Technical Audit" in content:
            return True
    return False


def _format_seo_issue(issue: dict[str, Any]) -> str:
    url = issue.get("url") or issue.get("full_url") or "-"
    label = issue.get("issue") or issue.get("issue_type") or "-"
    category = issue.get("issue_category") or issue.get("category") or issue.get("field") or "-"
    severity = issue.get("severity") or "-"
    resource = issue.get("resource_type") or issue.get("type") or "-"
    return f"{url} | {label} | {category} | {severity} | {resource}"
def _is_content_dashboard_question(question: str) -> bool:
    lowered = (question or "").lower()
    keywords = (
        "content dashboard", "content page", "content summary", "content report", "content kpi",
        "content status", "content score", "health score", "blog", "blogs", "article", "articles",
        "posted content", "pending content", "content views", "content revenue", "author", "authors",
        "ai human", "ai/human", "prabhdeep",
    )
    return any(keyword in lowered for keyword in keywords)


def _content_title_from_url(url: str | None) -> str:
    raw = (url or "").strip().split("?", 1)[0].rstrip("/")
    if not raw:
        return ""
    slug = raw.rsplit("/", 1)[-1]
    slug = re.sub(r"[-_]+", " ", slug).strip()
    return slug.title() if slug else raw


def _content_dashboard_snapshot(question: str = "", tracker: SourceTracker | None = None) -> dict[str, Any]:
    out: dict[str, Any] = {"available": False}
    lowered = (question or "").lower()
    try:
        with _connect(settings.DB_PATH) as conn:
            exists = _safe_scalar(conn, "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='content_data'")
            if not exists:
                return {"available": False, "error": "content_data table not found"}
            if tracker:
                tracker.add_db_table("content", conn, "content_data")
                tracker.add_db_table("content", conn, "content_reviews")

            total = _safe_scalar(conn, "SELECT COUNT(*) FROM content_data", tracker=tracker, section_key="content") or 0
            reviewed = _safe_scalar(conn, "SELECT COUNT(*) FROM content_reviews WHERE status='completed'", tracker=tracker, section_key="content") or 0
            avg_score = _safe_scalar(conn, "SELECT AVG(score) FROM content_reviews WHERE status='completed'", tracker=tracker, section_key="content") or 0
            pass_count = _safe_scalar(conn, "SELECT COUNT(*) FROM content_reviews WHERE status='completed' AND score >= 70", tracker=tracker, section_key="content") or 0
            health_score = int(round((float(pass_count) * 100.0) / float(reviewed))) if reviewed else 0

            recent_rows = _safe_rows(
                conn,
                """
                SELECT cd.id, cd.date, cd.live_url, cd.employee, cd.status, cd.type, cd.process, cd.ai_human,
                       cr.score, cr.grade, cr.recommendation, cr.status AS review_status
                FROM content_data cd
                LEFT JOIN content_reviews cr ON cr.content_id = cd.id
                ORDER BY COALESCE(cd.imported_at, cd.date) DESC, cd.id DESC
                LIMIT 10
                """,
                tracker=tracker,
                section_key="content",
            )
            top_reviewed = _safe_rows(
                conn,
                """
                SELECT cd.id, cd.date, cd.live_url, cd.employee, cd.status, cd.type, cd.process,
                       cr.score, cr.grade, cr.recommendation
                FROM content_data cd
                JOIN content_reviews cr ON cr.content_id = cd.id AND cr.status='completed'
                ORDER BY cr.score DESC, cd.date DESC, cd.id DESC
                LIMIT 8
                """,
                tracker=tracker,
                section_key="content",
            )
            low_reviewed = _safe_rows(
                conn,
                """
                SELECT cd.id, cd.date, cd.live_url, cd.employee, cd.status, cd.type, cd.process,
                       cr.score, cr.grade, cr.recommendation
                FROM content_data cd
                JOIN content_reviews cr ON cr.content_id = cd.id AND cr.status='completed'
                WHERE cr.score < 70
                ORDER BY cr.score ASC, cd.date DESC, cd.id DESC
                LIMIT 8
                """,
                tracker=tracker,
                section_key="content",
            )
            pending_rows = _safe_rows(
                conn,
                """
                SELECT id, date, live_url, employee, status, type, process, ai_human
                FROM content_data
                WHERE lower(COALESCE(status, '')) IN ('pending', 'in progress', 'changed')
                ORDER BY date DESC, id DESC
                LIMIT 8
                """,
                tracker=tracker,
                section_key="content",
            )

            employee_matches: list[dict[str, Any]] = []
            employees = _safe_rows(conn, "SELECT DISTINCT employee FROM content_data WHERE COALESCE(employee, '') != ''", tracker=tracker, section_key="content")
            matched_employee = next((str(row.get("employee") or "") for row in employees if str(row.get("employee") or "").lower() in lowered), "")
            if matched_employee:
                employee_matches = _safe_rows(
                    conn,
                    """
                    SELECT cd.id, cd.date, cd.live_url, cd.employee, cd.status, cd.type, cd.process, cd.ai_human,
                           cr.score, cr.grade, cr.recommendation
                    FROM content_data cd
                    LEFT JOIN content_reviews cr ON cr.content_id = cd.id AND cr.status='completed'
                    WHERE lower(cd.employee) = lower(?)
                    ORDER BY cd.date DESC, cd.id DESC
                    LIMIT 12
                    """,
                    (matched_employee,),
                    tracker=tracker,
                    section_key="content",
                )

            for rows in (recent_rows, top_reviewed, low_reviewed, pending_rows, employee_matches):
                for row in rows:
                    row["title"] = _content_title_from_url(row.get("live_url"))

            out = {
                "available": True,
                "counts": {
                    "total_content": int(total),
                    "reviewed": int(reviewed),
                    "avg_content_score": round(float(avg_score or 0), 1),
                    "health_score": health_score,
                    "pass_count": int(pass_count),
                },
                "status_counts": _safe_group_count(conn, "content_data", "status", tracker=tracker, section_key="content"),
                "type_counts": _safe_group_count(conn, "content_data", "type", tracker=tracker, section_key="content"),
                "employee_counts": _safe_group_count(conn, "content_data", "employee", tracker=tracker, section_key="content"),
                "ai_human_counts": _safe_group_count(conn, "content_data", "ai_human", tracker=tracker, section_key="content"),
                "review_status_counts": _safe_group_count(conn, "content_reviews", "status", tracker=tracker, section_key="content"),
                "grade_counts": _safe_group_count(conn, "content_reviews", "grade", "WHERE status='completed'", tracker=tracker, section_key="content"),
                "recent_content": recent_rows,
                "top_reviewed": top_reviewed,
                "low_reviewed": low_reviewed,
                "pending_content": pending_rows,
                "matched_employee": matched_employee,
                "employee_recent_content": employee_matches,
            }
    except Exception as exc:
        out = {"available": False, "error": str(exc)}
    return out


def _history_mentions_content_dashboard(history: list[dict[str, Any]] | None) -> bool:
    for item in reversed(history or []):
        if not isinstance(item, dict):
            continue
        content = str(item.get("content") or "")
        if _is_content_dashboard_question(content) or "Content Dashboard" in content or "content_data" in content:
            return True
    return False


def _format_content_row(row: dict[str, Any]) -> str:
    return " | ".join([
        str(row.get("title") or _content_title_from_url(row.get("live_url")) or f"Content #{row.get('id') or '-'}"),
        str(row.get("type") or "-"),
        str(row.get("employee") or "-"),
        str(row.get("status") or "-"),
        f"Score {row.get('score')}" if row.get("score") is not None else "Score -",
        str(row.get("date") or "-"),
    ])



def _is_returns_dashboard_question(question: str) -> bool:
    lowered = (question or "").lower()
    keywords = (
        "returns dashboard",
        "return dashboard",
        "redo return",
        "redo returns",
        "top returned style",
        "returned styles",
        "return reasons",
        "return reason",
        "return rate",
        "return analysis",
        "refund cost",
        "total refunds",
        "total sales",
        "conversion rate",
        "page views",
        "fee kept",
        "gift card",
        "units returned",
        "units sold",
        "return detail",
        "return details",
        "manual returns",
        "returned orders",
        "returns by style",
        "return for this style",
        "return for style",
        "returns for style",
    )
    return any(keyword in lowered for keyword in keywords) or (("returns" in lowered or "return" in lowered) and any(word in lowered for word in ("summary", "top", "reason", "style", "rate", "order")))


def _returns_date_range_from_question(question: str) -> tuple[str, str, int]:
    lowered = (question or "").lower()
    today = date.today()
    if any(term in lowered for term in ("this month", "current month", "mtd", "month to date", "september", "sep")):
        start = today.replace(day=1)
        return start.isoformat(), today.isoformat(), (today - start).days + 1
    days = 30
    for candidate in (1, 7, 14, 30, 60, 90):
        if f"{candidate}d" in lowered or f"{candidate} days" in lowered or (candidate == 1 and "24h" in lowered):
            days = candidate
            break
    end = today
    start = end - timedelta(days=max(days - 1, 0))
    return start.isoformat(), end.isoformat(), days


def _compact_return_style(row: dict[str, Any]) -> dict[str, Any]:
    details = row.get("details") if isinstance(row.get("details"), list) else []
    return {
        "style": row.get("style") or "Unknown",
        "count": _to_int(row.get("count")),
        "pct": row.get("pct"),
        "units_sold": _to_int(row.get("units_sold")),
        "last_return_date": row.get("last_return_date") or "",
        "details": details[:8],
    }



def _num_float(value: Any) -> float:
    raw = str(value or "").strip().replace(",", "").replace("$", "").replace("%", "")
    try:
        return float(raw)
    except Exception:
        return 0.0


def _returns_analysis_rows() -> list[dict[str, Any]]:
    from services.sheets import read_sheet_cached

    sheet_id = "1OuRT1i5MgsxXNiJ9WTbAmkWwmhL1hTq8yvya8VPRrvs"
    values = read_sheet_cached(sheet_id, "A1:T", ttl=300, force_refresh=False)
    expected = ["Vendor", "Style Number", "Product", "Shopify Listing", "Sold", "Returned", "Return Rate %", "Sales", "Refunded", "Refunded %", "GA4 Page Views", "GA4 Purchases", "Product Conversion %", "Refunded Orders", "Refunded Order #s", "Partial Refund / Fee Kept Orders", "Fee Kept $", "Fee Kept Order #s", "Gift Card/Store Credit Refund Orders", "GC/SC Refund Order #s"]
    headers = [str(value).strip() for value in (values[0] if values else [])][:20]
    if headers != expected:
        return []
    rows: list[dict[str, Any]] = []
    for index, source in enumerate(values[1:], start=2):
        row = list(source) + [""] * (20 - len(source))
        if not any(str(value).strip() for value in row[:20]):
            continue
        rows.append({
            "sheet_row": index,
            "vendor": str(row[0]).strip(),
            "style": str(row[1]).strip(),
            "product": str(row[2]).strip(),
            "shopify_listing": str(row[3]).strip(),
            "sold": _num_float(row[4]),
            "returned": _num_float(row[5]),
            "return_rate": _num_float(row[6]),
            "sales": _num_float(row[7]),
            "refunded": _num_float(row[8]),
            "refunded_percent": _num_float(row[9]),
            "ga4_page_views": _num_float(row[10]),
            "ga4_purchases": _num_float(row[11]),
            "product_conversion": _num_float(row[12]),
            "refunded_orders": _num_float(row[13]),
            "refunded_order_numbers": str(row[14]).strip(),
            "fee_kept_orders": _num_float(row[15]),
            "fee_kept_amount": _num_float(row[16]),
            "fee_kept_order_numbers": str(row[17]).strip(),
            "gift_card_refund_orders": _num_float(row[18]),
            "gift_card_order_numbers": str(row[19]).strip(),
        })
    return rows


def _format_return_analysis_row(row: dict[str, Any]) -> str:
    return " | ".join([
        str(row.get("vendor") or "-"),
        str(row.get("style") or "-"),
        str(row.get("product") or "-")[:80],
        f"Sold {int(row.get('sold') or 0)}",
        f"Returned {int(row.get('returned') or 0)}",
        f"Return rate {round(float(row.get('return_rate') or 0), 1)}%",
        f"Sales ${round(float(row.get('sales') or 0)):,.0f}",
        f"Refunded ${round(float(row.get('refunded') or 0)):,.0f}",
    ])

def _returns_snapshot(question: str = "", tracker: SourceTracker | None = None) -> dict[str, Any]:
    try:
        from services.merchandising.redo_returns_service import (
            count_redo_returned_orders_by_return_date,
            get_returns_by_style,
            get_shopify_sold_order_count,
            get_top_reasons,
            get_top_styles,
            load_redo_return_items,
            redo_sync_status,
        )

        start, end, days = _returns_date_range_from_question(question)
        items = load_redo_return_items(start, end)
        top_styles = [_compact_return_style(row) for row in get_top_styles(items, limit=30, days=days)]
        reasons = get_top_reasons(items, limit=20)
        by_style = [_compact_return_style(row) for row in get_returns_by_style(items)]
        style_metrics = {str(row.get("style") or "").upper(): row for row in top_styles}
        for row in by_style:
            metric = style_metrics.get(str(row.get("style") or "").upper())
            if metric:
                row["pct"] = metric.get("pct")
                row["units_sold"] = metric.get("units_sold")
        ignored_terms = {"returns", "return", "returned", "quantity", "qty", "dashboard", "style", "styles", "reason", "reasons", "summary", "show", "top", "detail", "details", "order", "orders", "rate", "redo", "this", "current", "month", "mtd", "september", "sep", "sorted", "sort", "by"}
        terms = []
        for term in _extract_search_terms(question):
            clean_l = str(term).lower()
            if clean_l in ignored_terms or re.fullmatch(r"\d+d", clean_l):
                continue
            terms.append(str(term).upper())
        matched_styles = []
        if terms:
            for row in by_style:
                blob = json.dumps(row, ensure_ascii=False, default=str).upper()
                compact_blob = re.sub(r"[^A-Z0-9]+", "", blob)
                if any(term in blob or re.sub(r"[^A-Z0-9]+", "", term) in compact_blob for term in terms):
                    matched_styles.append(row)
        total_items = len(items)
        total_orders = len({item.get("order_number") for item in items if item.get("order_number")})
        returned_orders = count_redo_returned_orders_by_return_date(start, end)
        sold_orders = 0
        return_rate = None
        try:
            sold_orders = get_shopify_sold_order_count(start, end, "tdo")
            if sold_orders > 0:
                return_rate = round((returned_orders / sold_orders) * 100, 2)
        except Exception:
            return_rate = None
        analysis_rows = _returns_analysis_rows()
        analysis_totals = {
            "styles": len(analysis_rows),
            "vendors": len({row.get("vendor") for row in analysis_rows if row.get("vendor")}),
            "total_refunds": int(sum(row.get("refunded_orders") or 0 for row in analysis_rows)),
            "total_page_views": int(sum(row.get("ga4_page_views") or 0 for row in analysis_rows)),
            "total_purchases": int(sum(row.get("ga4_purchases") or 0 for row in analysis_rows)),
            "total_refund_cost": round(sum(row.get("refunded") or 0 for row in analysis_rows), 2),
            "total_sales": round(sum(row.get("sales") or 0 for row in analysis_rows), 2),
            "total_units_sold": int(sum(row.get("sold") or 0 for row in analysis_rows)),
            "units_returned": int(sum(row.get("returned") or 0 for row in analysis_rows)),
            "total_fee_kept": round(sum(row.get("fee_kept_amount") or 0 for row in analysis_rows), 2),
            "total_gift_card": int(sum(row.get("gift_card_refund_orders") or 0 for row in analysis_rows)),
        }
        analysis_totals["total_conversion_rate"] = round((analysis_totals["total_purchases"] / analysis_totals["total_page_views"]) * 100, 2) if analysis_totals["total_page_views"] else 0
        analysis_totals["returned_percent_of_sold"] = round((analysis_totals["units_returned"] / analysis_totals["total_units_sold"]) * 100, 1) if analysis_totals["total_units_sold"] else 0
        status = redo_sync_status()
        if tracker:
            tracker.add(section="Returns", section_key="returns", source="Redo returns DB")
            if analysis_rows:
                tracker.add(section="Returns", section_key="return_analysis", source="Return Analysis Google Sheet")
        return {
            "available": True,
            "date_range": {"start": start, "end": end, "days": days},
            "analysis_totals": analysis_totals,
            "analysis_top_by_refunded": sorted(analysis_rows, key=lambda row: row.get("refunded") or 0, reverse=True)[:30],
            "analysis_top_by_return_rate": sorted([row for row in analysis_rows if row.get("sold")], key=lambda row: row.get("return_rate") or 0, reverse=True)[:30],
            "analysis_top_by_returned": sorted(analysis_rows, key=lambda row: row.get("returned") or 0, reverse=True)[:30],
            "analysis_top_by_sales": sorted(analysis_rows, key=lambda row: row.get("sales") or 0, reverse=True)[:30],
            "analysis_rows": analysis_rows[:30],
            "counts": {
                "total_returns": total_items,
                "unique_styles": len(by_style),
                "top_style": top_styles[0].get("style") if top_styles else "-",
                "top_style_returns": top_styles[0].get("count") if top_styles else 0,
                "returned_orders": returned_orders,
                "total_orders": total_orders,
                "sold_orders": sold_orders,
                "return_rate": return_rate,
            },
            "top_styles": top_styles,
            "top_reasons": reasons,
            "by_style": by_style[:30],
            "matched_styles": matched_styles[:10],
            "sync_status": status,
            "note": "Use this for Returns Dashboard questions: Redo return totals, top returned styles, top return reasons, returned orders, return rate, per-style return details, and Return Analysis metrics such as refunds, conversion rate, page views, refund cost, sales, units sold/returned, fee kept, and gift card refunds.",
        }
    except Exception as exc:
        return {"available": False, "error": str(exc)}


def _history_mentions_returns_dashboard(history: list[dict[str, Any]] | None) -> bool:
    for item in reversed(history or []):
        if not isinstance(item, dict):
            continue
        content = str(item.get("content") or "")
        if _is_returns_dashboard_question(content) or "Returns Dashboard" in content:
            return True
    return False


def _format_return_style(row: dict[str, Any]) -> str:
    pct = row.get("pct")
    pct_label = f"{pct}%" if pct is not None else "-"
    return " | ".join([
        str(row.get("style") or "-"),
        f"Returns {row.get('count') or 0}",
        f"Rate {pct_label}",
        f"Units sold {row.get('units_sold') or 0}",
        f"Last {row.get('last_return_date') or '-'}",
    ])


def _format_return_detail_row(row: dict[str, Any]) -> str:
    price = row.get("price")
    currency = row.get("currency") or ""
    if price not in (None, ""):
        try:
            price_label = f"{currency} {float(price):,.2f}".strip()
        except Exception:
            price_label = f"{currency} {price}".strip()
    else:
        price_label = "-"
    order = str(row.get("order_number") or "-").strip()
    if order and order != "-" and not order.startswith("#"):
        order = f"#{order}"
    return " | ".join([
        str(row.get("style") or "-"),
        str(row.get("date") or "-"),
        order or "-",
        str(row.get("product_name") or "-")[:90],
        str(row.get("sku") or "-"),
        str(row.get("size") or "-"),
        str(row.get("status") or "-"),
        str(row.get("reason") or "Not specified"),
        f"Qty {row.get('quantity') or 0}",
        f"Price {price_label}",
    ])


def _format_return_reason(row: dict[str, Any]) -> str:
    return " | ".join([
        str(row.get("reason") or "Not specified"),
        f"Returns {row.get('count') or 0}",
        f"Share {row.get('pct') if row.get('pct') is not None else '-'}%",
    ])

def _is_collection_question(question: str) -> bool:
    lowered = (question or "").lower()
    if "stylehub" in lowered or "style hub" in lowered:
        return False
    keywords = (
        "collection",
        "collections",
        "collection page",
        "shopify collection",
        "collection ga4",
        "collection semrush",
        "collection ranking",
        "collection rank",
        "collection views",
        "collection products",
        "collection image alt",
        "missing collection alt",
    )
    return any(keyword in lowered for keyword in keywords)


def _to_int(value: Any) -> int:
    try:
        return int(float(value or 0))
    except Exception:
        return 0


def _collection_metric_value(row: dict[str, Any], source: str, metric: str, days: int = 30) -> int:
    key = f"{source}_{metric}_{days}"
    value = _to_int(row.get(key))
    if days == 30 and value == 0:
        value = _to_int(row.get(f"{source}_{metric}"))
    return value

def _collection_match_blob(row: dict[str, Any]) -> str:
    raw = " ".join(str(row.get(key) or "") for key in ("name", "handle", "url", "product_condition", "image_alt"))
    return re.sub(r"[^a-z0-9]+", "", raw.lower())


def _collection_search_tokens(question: str) -> list[str]:
    ignored = {"collection", "collections", "summary", "show", "top", "by", "ga4", "semrush", "views", "rank", "ranking", "products", "image", "alt", "missing", "with", "most", "highest", "lowest", "page", "shopify", "detail", "details", "for", "about"}
    return [term for term in _extract_search_terms(question) if str(term).lower() not in ignored and not str(term).isdigit()]


def _compact_collection_row(row: dict[str, Any], days: int = 30) -> dict[str, Any]:
    return {
        "name": row.get("name") or "Untitled collection",
        "handle": row.get("handle") or "",
        "url": row.get("url") or "",
        "collection_id": row.get("collection_id") or "",
        "products": _to_int(row.get("product_count")),
        "condition": row.get("product_condition") or "-",
        "collection_type": row.get("collection_type") or "-",
        "image_alt": row.get("image_alt") or "",
        "image_alt_available": bool(_to_int(row.get("image_alt_available"))),
        "ga4_views": _collection_metric_value(row, "ga4", "views", days),
        "ga4_rank": _collection_metric_value(row, "ga4", "rank", days),
        "ga4_rank_change": _collection_metric_value(row, "ga4", "rank_change", days),
        "semrush_views": _to_int(row.get("semrush_views")),
        "semrush_rank": _to_int(row.get("semrush_rank")),
        "semrush_rank_change": _to_int(row.get("semrush_rank_change")),
        "synced_at": row.get("synced_at") or "",
        "ga4_synced_at": row.get("ga4_synced_at") or "",
        "semrush_synced_at": row.get("semrush_synced_at") or "",
    }


def _collection_snapshot(question: str = "", tracker: SourceTracker | None = None) -> dict[str, Any]:
    try:
        from services.collection_sync import list_collections

        lowered = (question or "").lower()
        days = 30
        for candidate in (7, 14, 30, 60):
            if f"{candidate}d" in lowered or f"{candidate} days" in lowered:
                days = candidate
                break
        useful_terms = _collection_search_tokens(question)
        search = ""
        if useful_terms and not any(word in lowered for word in ("top", "summary", "missing", "without", "all")):
            search = " ".join(useful_terms[:4])
        payload = list_collections(store_name="tdo", search=search)
        rows = [_compact_collection_row(row, days=days) for row in (payload.get("rows") or [])]
        total = _to_int(payload.get("total")) or len(rows)
        if search and not rows:
            fallback_payload = list_collections(store_name="tdo", search="")
            fallback_rows = [_compact_collection_row(row, days=days) for row in (fallback_payload.get("rows") or [])]
            tokens = [re.sub(r"[^a-z0-9]+", "", term.lower()) for term in useful_terms]
            tokens = [token for token in tokens if token]
            rows = [row for row in fallback_rows if tokens and all(token in _collection_match_blob(row) for token in tokens)][:30]
        if tracker:
            tracker.add(section="Collection", section_key="collection", source="collection table")
        total_products = sum(row["products"] for row in rows)
        missing_alt = [row for row in rows if not row.get("image_alt_available")]
        with_ga4 = [row for row in rows if row.get("ga4_rank") or row.get("ga4_views")]
        with_semrush = [row for row in rows if row.get("semrush_rank") or row.get("semrush_views")]
        return {
            "available": True,
            "days": days,
            "search": search,
            "counts": {
                "collections": total,
                "shown_rows": len(rows),
                "total_products": total_products,
                "missing_image_alt": len(missing_alt),
                "with_ga4_metrics": len(with_ga4),
                "with_semrush_metrics": len(with_semrush),
            },
            "top_by_products": sorted(rows, key=lambda row: row.get("products") or 0, reverse=True)[:30],
            "top_by_ga4_views": sorted(rows, key=lambda row: row.get("ga4_views") or 0, reverse=True)[:30],
            "top_by_semrush_views": sorted(rows, key=lambda row: row.get("semrush_views") or 0, reverse=True)[:30],
            "best_ga4_rank": sorted([row for row in rows if row.get("ga4_rank")], key=lambda row: row.get("ga4_rank") or 999999)[:30],
            "best_semrush_rank": sorted([row for row in rows if row.get("semrush_rank")], key=lambda row: row.get("semrush_rank") or 999999)[:30],
            "missing_image_alt": missing_alt[:30],
            "matched_collections": rows[:30] if search else [],
            "recent_rows": rows[:30],
            "note": "Use this for Collection page questions: Shopify collections, product counts, product conditions, image alt availability, GA4 views/rank, Semrush views/rank, and collection search by name/handle.",
        }
    except Exception as exc:
        return {"available": False, "error": str(exc)}


def _history_mentions_collection(history: list[dict[str, Any]] | None) -> bool:
    for item in reversed(history or []):
        if not isinstance(item, dict):
            continue
        content = str(item.get("content") or "")
        if _is_collection_question(content) or "Collection" in content:
            return True
    return False


def _format_collection_row(row: dict[str, Any]) -> str:
    return " | ".join([
        str(row.get("name") or "-"),
        str(row.get("handle") or "-"),
        f"Products {row.get('products') or 0}",
        f"GA4 rank {row.get('ga4_rank') or '-'}",
        f"GA4 views {row.get('ga4_views') or 0}",
        f"Semrush rank {row.get('semrush_rank') or '-'}",
        f"Semrush views {row.get('semrush_views') or 0}",
        "Alt Yes" if row.get("image_alt_available") else "Alt No",
    ])

def _is_social_media_question(question: str) -> bool:
    lowered = (question or "").lower()
    keywords = (
        "social media",
        "organic facebook",
        "organic instagram",
        "facebook organic",
        "instagram organic",
        "facebook post",
        "instagram post",
        "reel",
        "reels",
        "media gallery",
        "social posts",
        "post engagement",
        "social engagement",
        "social leads",
        "facebook leads",
        "instagram leads",
        "fb",
        "fb post",
        "fb posts",
        "posts this month",
        "top posts",
    )
    if any(keyword in lowered for keyword in keywords):
        return True
    return (("post" in lowered or "posts" in lowered) and any(platform in lowered for platform in ("fb", "facebook", "ig", "instagram")))


def _social_date_range_from_question(question: str) -> tuple[str, str, int]:
    return _ads_date_range_from_question(question)


def _compact_social_post(row: dict[str, Any], platform: str) -> dict[str, Any]:
    engagement = row.get("post_engagement") if isinstance(row.get("post_engagement"), dict) else {}
    return {
        "id": row.get("id"),
        "platform": platform.title(),
        "post": str(row.get("name") or row.get("campaign_name") or "Untitled post")[:220],
        "date": str(row.get("created_time") or "")[:10],
        "status": row.get("effective_status") or "Active",
        "likes": int(float(engagement.get("likes") or 0)),
        "comments": int(float(engagement.get("comments_count") or 0)),
        "shares": int(float(engagement.get("shares") or 0)),
        "views": int(float(row.get("video_views") or 0)),
        "preview_url": row.get("preview_url") or "",
        "thumbnail_url": row.get("thumbnail_url") or row.get("media_url") or "",
    }


def _social_media_snapshot(question: str = "", tracker: SourceTracker | None = None) -> dict[str, Any]:
    try:
        from services.ads.meta_ads_service import _cache_get, get_meta_organic, get_meta_leadgen

        start, end, days = _social_date_range_from_question(question)
        requested_platforms = []
        lowered = (question or "").lower()
        if "facebook" in lowered or "fb" in lowered:
            requested_platforms.append("facebook")
        if "instagram" in lowered or "ig" in lowered or "reel" in lowered:
            requested_platforms.append("instagram")
        if not requested_platforms:
            requested_platforms = ["facebook"]

        posts_by_platform: dict[str, list[dict[str, Any]]] = {}
        errors: dict[str, str] = {}
        for platform in requested_platforms:
            try:
                payload = _cache_get(f"meta_organic:{platform}:{start}:{end}")
                source = "cache"
                if payload is None:
                    payload = get_meta_organic(platform, start, end)
                    source = "live"
                posts_by_platform[platform] = [_compact_social_post(row, platform) for row in (payload.get("posts") or [])]
                if source == "live" and not posts_by_platform[platform]:
                    errors[platform] = "No cached rows and live fetch returned no posts."
            except Exception as exc:
                posts_by_platform[platform] = []
                errors[platform] = str(exc)

        all_posts = [post for rows in posts_by_platform.values() for post in rows]
        all_posts.sort(key=lambda row: (int(row.get("likes") or 0), int(row.get("comments") or 0), int(row.get("shares") or 0), int(row.get("views") or 0)), reverse=True)

        lead_count = None
        wants_leads = "lead" in lowered
        if wants_leads:
            try:
                leadgen = _cache_get("meta_leadgen") or get_meta_leadgen()
                lead_count = sum(len(form.get("leads") or []) for form in (leadgen.get("forms") or []))
            except Exception as exc:
                errors["leadgen"] = str(exc)

        totals = {
            "posts": len(all_posts),
            "likes": sum(int(row.get("likes") or 0) for row in all_posts),
            "comments": sum(int(row.get("comments") or 0) for row in all_posts),
            "shares": sum(int(row.get("shares") or 0) for row in all_posts),
            "views": sum(int(row.get("views") or 0) for row in all_posts),
            "leads": lead_count if lead_count is not None else "Ask for leads to load leadgen data",
        }
        platform_counts = {
            platform.title(): {
                "posts": len(rows),
                "likes": sum(int(row.get("likes") or 0) for row in rows),
                "comments": sum(int(row.get("comments") or 0) for row in rows),
                "shares": sum(int(row.get("shares") or 0) for row in rows),
                "views": sum(int(row.get("views") or 0) for row in rows),
            }
            for platform, rows in posts_by_platform.items()
        }
        if tracker:
            tracker.add(section="Social Media", section_key="social_media", source="Meta organic Facebook/Instagram posts")
            tracker.add(section="Social Media", section_key="social_media", source="Meta leadgen forms")
        return {
            "available": True,
            "date_range": {"start": start, "end": end, "days": days},
            "platforms": [platform.title() for platform in requested_platforms],
            "totals": totals,
            "platform_counts": platform_counts,
            "top_posts_by_likes": sorted(all_posts, key=lambda row: int(row.get("likes") or 0), reverse=True)[:30],
            "top_posts_by_views": sorted(all_posts, key=lambda row: int(row.get("views") or 0), reverse=True)[:30],
            "top_posts_by_comments": sorted(all_posts, key=lambda row: int(row.get("comments") or 0), reverse=True)[:30],
            "recent_posts": sorted(all_posts, key=lambda row: str(row.get("date") or ""), reverse=True)[:30],
            "errors": errors,
            "note": "Use this for Social Media page questions: Facebook/Instagram organic posts, gallery creatives, likes, comments, shares, views, leads, top posts, recent posts, and date-window summaries. Default range is last 30 days unless the user asks 7d/14d/60d/90d.",
        }
    except Exception as exc:
        return {"available": False, "error": str(exc)}


def _history_mentions_social_media(history: list[dict[str, Any]] | None) -> bool:
    for item in reversed(history or []):
        if not isinstance(item, dict):
            continue
        content = str(item.get("content") or "")
        if _is_social_media_question(content) or "Social Media" in content:
            return True
    return False


def _format_social_post(row: dict[str, Any]) -> str:
    post_text = re.sub(r"\s+", " ", str(row.get("post") or "-")).strip()
    return " | ".join([
        str(row.get("platform") or "-"),
        str(row.get("date") or "-"),
        post_text[:120],
        f"Likes {row.get('likes') or 0}",
        f"Comments {row.get('comments') or 0}",
        f"Shares {row.get('shares') or 0}",
        f"Views {row.get('views') or 0}",
    ])

def _is_stylehub_question(question: str) -> bool:
    lowered = (question or "").lower()
    keywords = (
        "stylehub", "style hub", "pic bank", "picture bank", "media library", "asset library", "stylehub asset",
        "tagged assets", "asset tags", "upload history", "send to canva", "canva asset",
        "dashboard only", "shopify urls", "sync shopify urls",
    )
    return any(keyword in lowered for keyword in keywords)


def _history_mentions_stylehub(history: list[dict[str, Any]] | None) -> bool:
    for item in reversed(history or []):
        if not isinstance(item, dict):
            continue
        content = str(item.get("content") or "")
        if _is_stylehub_question(content) or "StyleHub summary" in content:
            return True
    return False


def _stylehub_search_term(question: str) -> str:
    lowered = (question or "").lower()
    patterns = (
        r"(?:stylehub|style hub|pic bank|picture bank)\s+(?:style|asset|detail|search)?\s*#?([A-Za-z0-9_-]{2,80})",
        r"(?:style|asset)\s*#?([A-Za-z0-9_-]{2,80})\s+(?:in\s+)?(?:stylehub|style hub|pic bank|picture bank)",
        r"(?:find|show|search)\s+(?:stylehub|style hub|pic bank|picture bank)?\s*(?:style|asset)?\s*#?([A-Za-z0-9_-]{2,80})",
    )
    ignored = {"stylehub", "style hub", "pic", "picture", "bank", "summary", "overview", "asset", "assets", "style", "styles", "upload", "history", "tag", "tags", "tagged", "task", "tasks", "canva", "media", "library"}
    for pattern in patterns:
        match = re.search(pattern, lowered, flags=re.IGNORECASE)
        if match:
            value = match.group(1).strip().strip("#.,:;()[]{}")
            if value.lower() not in ignored:
                return value
    for token in _extract_search_terms(question):
        if token.lower() not in ignored and (any(ch.isdigit() for ch in token) or len(token) >= 4):
            return token
    return ""


def _stylehub_snapshot(question: str = "", tracker: SourceTracker | None = None) -> dict[str, Any]:
    try:
        from services.stylehub_assets_service import list_styles, list_upload_history, storage_usage
        from services.stylehub_tags_service import search_tags

        lowered = (question or "").lower()
        search_term = _stylehub_search_term(question)
        wants_tags = any(term in lowered for term in ("tag", "tags", "tagged"))
        tag_filter = search_term if wants_tags and search_term else ""
        all_styles_for_count = list_styles()
        styles = list_styles(tag=tag_filter) if tag_filter else (list_styles(query=search_term) if search_term else all_styles_for_count)
        uploads = list_upload_history(20)
        tags = search_tags(tag_filter if tag_filter else "", 20)
        usage = storage_usage()
        shown = styles[:20]
        all_assets = [asset for style in styles for asset in (style.get("assets") or [])]
        shown_assets = [asset for style in shown for asset in (style.get("assets") or [])]
        tagged_asset_rows: list[dict[str, Any]] = []
        for style in styles:
            for asset in style.get("assets") or []:
                asset_tags = [str(tag) for tag in (asset.get("tags") or [])]
                if not asset_tags:
                    continue
                if tag_filter and tag_filter.lower() not in {tag.lower() for tag in asset_tags}:
                    continue
                tagged_asset_rows.append({
                    "styleNo": style.get("styleNo"),
                    "productName": style.get("productName"),
                    "store": style.get("store"),
                    "shopifyStatus": style.get("shopifyStatus"),
                    "assetId": asset.get("id"),
                    "assetName": asset.get("assetName"),
                    "assetType": asset.get("assetType"),
                    "vendor": asset.get("vendor"),
                    "customColumns": asset.get("customColumns") or {},
                    "fileName": asset.get("fileName"),
                    "source": asset.get("source"),
                    "date": asset.get("date"),
                    "url": asset.get("url"),
                    "tags": asset_tags,
                    "isStoredInR2": asset.get("isStoredInR2"),
                })
        source_counts: dict[str, int] = {}
        status_counts: dict[str, int] = {}
        store_counts: dict[str, int] = {}
        for style in styles:
            status = str(style.get("shopifyStatus") or "Dashboard Only")
            store = str(style.get("store") or "-")
            status_counts[status] = status_counts.get(status, 0) + 1
            store_counts[store] = store_counts.get(store, 0) + 1
            for asset in style.get("assets") or []:
                source = str(asset.get("source") or "-")
                source_counts[source] = source_counts.get(source, 0) + 1
        tagged_assets = sum(1 for asset in all_assets if asset.get("tags"))
        active_uploads = [row for row in uploads if str(row.get("status") or "").lower() in {"queued", "running", "paused", "stopping"}]
        if tracker:
            tracker.add(section="StyleHub", section_key="stylehub", source="stylehub_styles / stylehub_assets / stylehub_tags")
            tracker.add(section="StyleHub", section_key="stylehub", source="stylehub_upload_history")
        return {
            "available": True,
            "query": search_term or None,
            "wants_upload_history": any(term in lowered for term in ("upload history", "history", "dropbox import", "import")),
            "wants_tags": wants_tags,
            "tag_filter": tag_filter or None,
            "counts": {
                "total_styles": len(all_styles_for_count),
                "matched_styles": len(styles),
                "rows_shown": len(shown),
                "media_library": len(all_assets),
                "shown_assets": len(shown_assets),
                "tagged_assets": tagged_assets,
                "active_uploads": len(active_uploads),
                "saved_tags": len(tags),
                "r2_assets": int(usage.get("assetCount") or 0),
                "storage_used_mb": round(float(usage.get("usedBytes") or 0) / (1024 * 1024), 2),
                "storage_remaining_mb": round(float(usage.get("remainingBytes") or 0) / (1024 * 1024), 2),
            },
            "status_counts": status_counts,
            "store_counts": store_counts,
            "source_counts": source_counts,
            "styles": shown,
            "top_tags": tags,
            "tagged_assets": tagged_asset_rows[:30],
            "recent_uploads": uploads[:10],
            "note": "Use this for StyleHub questions: styles, media library assets, asset tags, upload history, source/store/status counts, stored R2 assets, and Canva-ready asset references. Browser-local StyleHub task-list items are not guaranteed to be available server-side.",
        }
    except Exception as exc:
        return {"available": False, "error": str(exc)}


def _format_stylehub_style(row: dict[str, Any]) -> str:
    assets = row.get("assets") or []
    tag_names = sorted({tag for asset in assets for tag in (asset.get("tags") or [])})
    sources = sorted({str(asset.get("source") or "-") for asset in assets})
    return " | ".join([
        str(row.get("styleNo") or "-"),
        str(row.get("productName") or "-")[:80] or "-",
        str(row.get("store") or "-"),
        str(row.get("shopifyStatus") or "-"),
        f"Assets {len(assets)}",
        "Media " + ("; ".join(_format_stylehub_asset(asset) for asset in assets[:3]) or "-"),
        "Sources " + (", ".join(sources[:3]) if sources else "-"),
        "Tags " + (", ".join(tag_names[:4]) if tag_names else "-"),
        str(row.get("notes") or "-")[:80] or "-",
    ])


def _format_stylehub_upload(row: dict[str, Any]) -> str:
    return " | ".join([
        str(row.get("startedAt") or "-"),
        str(row.get("sourceType") or "-"),
        str(row.get("sourceName") or "-")[:80] or "-",
        str(row.get("status") or "-"),
        f"Completed {row.get('completedFiles') or 0}/{row.get('totalFiles') or 0}",
        str(row.get("error") or "-")[:100] or "-",
    ])


def _format_stylehub_tag(row: dict[str, Any]) -> str:
    return " | ".join([
        str(row.get("name") or "-"),
        str(row.get("category") or "-"),
        str(row.get("color") or "-"),
        f"Usage {row.get('usageCount') or 0}",
    ])


def _format_stylehub_asset(row: dict[str, Any]) -> str:
    return " | ".join([
        str(row.get("assetName") or row.get("fileName") or "-"),
        str(row.get("assetType") or row.get("type") or "-"),
        str(row.get("vendor") or "-"),
        str(row.get("date") or "-"),
    ])


def _format_stylehub_tagged_asset(row: dict[str, Any]) -> str:
    tags = row.get("tags") or []
    return " | ".join([
        str(row.get("styleNo") or "-"),
        str(row.get("productName") or "-")[:80] or "-",
        str(row.get("assetId") or "-"),
        _format_stylehub_asset(row),
        str(row.get("fileName") or "-")[:80] or "-",
        str(row.get("source") or "-"),
        ", ".join(str(tag) for tag in tags) or "-",
        str(row.get("url") or "-")[:140] or "-",
    ])

def _is_ads_department_question(question: str) -> bool:
    lowered = (question or "").lower()
    strong_keywords = (
        "ads department", "ad department", "ads summary", "ad summary", "meta ads",
        "facebook ads", "instagram ads", "ad performance", "roas", "cpa", "cpc",
        "ctr", "cpm", "ad spend", "total spend", "wasted spend", "ad sets", "adsets",
        "top ads", "running ads", "ads running", "active ads", "paid ads",
        "data of ads", "ads data", "ad data", "see ads", "show ads", "ads report",
        "ad report", "about ads", "performance of ads", "ad numbers", "ads metrics",
    )
    if any(keyword in lowered for keyword in strong_keywords):
        return True
    if re.search(r"\b(?:ads?|meta|campaigns?)\b", lowered) and any(
        kw in lowered for kw in (
            "data", "stat", "stats", "metric", "metrics", "spend", "cost", "performance",
            "report", "overview", "last", "number", "numbers", "result", "results",
            "roas", "cpc", "cpa", "see", "show", "check", "how"
        )
    ):
        return True
    if "campaign" in lowered or "campaigns" in lowered:
        ad_qualifiers = (" ad", "ads", "meta", "facebook", "instagram", "roas", "cpa", "cpc", "ctr", "cpm", "spend", "purchase", "reach")
        return any(keyword in lowered for keyword in ad_qualifiers)
    return False


def _ads_date_range_from_question(question: str) -> tuple[str, str, int]:
    lowered = (question or "").lower()
    if any(term in lowered for term in ("this month", "current month", "mtd", "month to date")):
        end_d = date.today()
        start_d = end_d.replace(day=1)
        return start_d.isoformat(), end_d.isoformat(), (end_d - start_d).days + 1
    days = None
    m = re.search(r"\b(\d+)\s*(?:days?|d)\b", lowered)
    if m:
        try:
            days = int(m.group(1))
        except ValueError:
            days = None
    if not days:
        for value in (7, 14, 30, 60, 90):
            if f"{value}d" in lowered or f"{value} days" in lowered or f"{value} day" in lowered or f"{value}-day" in lowered:
                days = value
                break
    if not days:
        days = 30
    end_d = date.today()
    start_d = end_d - timedelta(days=days - 1)
    return start_d.isoformat(), end_d.isoformat(), days


def _ads_department_snapshot(question: str, tracker: SourceTracker | None = None) -> dict[str, Any]:
    try:
        from services.ads.meta_ads_service import get_overview, get_campaign_issues

        start, end, days = _ads_date_range_from_question(question)
        overview = get_overview(start, end)
        campaigns = overview.get("campaigns") or []
        conversions_summary: dict[str, dict[str, Any]] = {}
        try:
            from services.ads_service import fetch_conversions_live

            conversions_payload = fetch_conversions_live(date.fromisoformat(start), date.fromisoformat(end))
            for row in conversions_payload.get("rows") or []:
                key = str(row.get("source_system") or row.get("source") or "Unknown").strip() or "Unknown"
                bucket = conversions_summary.setdefault(key, {"rows": 0, "spend": 0.0, "purchases": 0, "orders": 0, "purchase_value": 0.0})
                bucket["rows"] += 1
                bucket["spend"] += float(row.get("spend") or 0)
                bucket["purchases"] += int(float(row.get("purchases") or 0))
                bucket["orders"] += int(float(row.get("orders") or 0))
                bucket["purchase_value"] += float(row.get("purchase_value") or 0)
            for bucket in conversions_summary.values():
                spend = float(bucket.get("spend") or 0)
                purchases = int(bucket.get("purchases") or 0)
                value = float(bucket.get("purchase_value") or 0)
                bucket["spend"] = round(spend, 2)
                bucket["purchase_value"] = round(value, 2)
                bucket["roas"] = round(value / spend, 2) if spend else 0
                bucket["cpa"] = round(spend / purchases, 2) if purchases else 0
        except Exception as exc:
            conversions_summary = {"available": False, "error": str(exc)}
        issues_payload: dict[str, Any] = {}
        try:
            issues_payload = get_campaign_issues(start, end)
        except Exception as exc:
            issues_payload = {"available": False, "error": str(exc)}
        if tracker:
            tracker.add(
                section="Ads Department",
                section_key="ads",
                source="Meta Ads overview",
            )

        top_spend = sorted(campaigns, key=lambda row: float(row.get("spend") or 0), reverse=True)[:15]
        top_roas = sorted(
            [row for row in campaigns if float(row.get("spend") or 0) > 0],
            key=lambda row: float(row.get("roas") or 0),
            reverse=True,
        )[:10]
        wasted = [row for row in campaigns if float(row.get("spend") or 0) > 0 and int(row.get("purchases") or 0) == 0]
        issue_campaigns = (issues_payload.get("campaigns") or [])[:15] if isinstance(issues_payload, dict) else []

        return {
            "available": True,
            "title": "Ads Department",
            "date_range": {"start": start, "end": end, "days": days},
            "kpis": {
                "total_spend": overview.get("total_spend", 0),
                "roas": overview.get("overall_roas", 0),
                "cpa": overview.get("overall_cpa", 0),
                "cpc": overview.get("overall_cpc", 0),
                "ctr": overview.get("overall_ctr", 0),
                "cpm": overview.get("overall_cpm", 0),
                "purchases": overview.get("total_purchases", 0),
                "purchase_value": overview.get("total_purchase_value", 0),
                "reach": overview.get("total_reach", 0),
                "impressions": overview.get("total_impressions", 0),
                "clicks": overview.get("total_clicks", 0),
                "campaigns": len(campaigns),
                "wasted_spend_pct": round((sum(float(row.get("spend") or 0) for row in wasted) / float(overview.get("total_spend") or 1)) * 100, 1) if float(overview.get("total_spend") or 0) else 0,
            },
            "conversions": conversions_summary,
            "top_campaigns_by_spend": [
                {
                    "name": row.get("name"),
                    "id": row.get("id"),
                    "spend": row.get("spend"),
                    "roas": row.get("roas"),
                    "purchases": row.get("purchases"),
                    "purchase_value": row.get("purchase_value"),
                    "ctr": row.get("ctr"),
                    "cpc": row.get("cpc"),
                    "cpm": row.get("cpm"),
                    "reach": row.get("reach"),
                    "effective_status": row.get("effective_status"),
                }
                for row in top_spend
            ],
            "top_campaigns_by_roas": [
                {
                    "name": row.get("name"),
                    "spend": row.get("spend"),
                    "roas": row.get("roas"),
                    "purchases": row.get("purchases"),
                    "purchase_value": row.get("purchase_value"),
                    "ctr": row.get("ctr"),
                    "cpa": round(float(row.get("spend") or 0) / int(row.get("purchases") or 1), 2) if int(row.get("purchases") or 0) else 0,
                }
                for row in top_roas
            ],
            "wasted_spend_campaigns": [
                {
                    "name": row.get("name"),
                    "spend": row.get("spend"),
                    "reach": row.get("reach"),
                    "clicks": row.get("clicks"),
                    "ctr": row.get("ctr"),
                    "effective_status": row.get("effective_status"),
                }
                for row in wasted[:10]
            ],
            "campaign_issues": [
                {
                    "name": row.get("name"),
                    "spend": row.get("spend"),
                    "roas": row.get("roas"),
                    "purchases": row.get("purchases"),
                    "issue_score": row.get("issue_score"),
                    "issues": row.get("issues"),
                    "positives": row.get("positives"),
                    "efficiency_tag": row.get("efficiency_tag"),
                }
                for row in issue_campaigns
            ],
            "note": "Use this for Ads Department questions: spend, ROAS, CPA/CPC/CTR/CPM, purchases, reach, campaign performance, top ROAS, wasted spend, campaign issues, and specific campaign lookups. Default range is last 30 days unless the user asks 7d/14d/60d/90d.",
        }
    except Exception as exc:
        return {"available": False, "error": str(exc)}


def _is_listing_maintenance_question(question: str) -> bool:
    lowered = (question or "").lower()
    keywords = (
        "listing maintenance", "product errors", "product-errors", "/product-errors",
        "vendor list", "stale >30", "stale over 30", "stale over thirty",
        "zero inv", "zero inventory", "inventory checked", "inventory updated",
        "days since inventory", "days since new style", "new style check",
        "missing style check", "audit inventory", "google listing health",
        "listing health", "incoming", "missing items", "inventory update",
        "oos", "vendor stale",
    )
    return any(keyword in lowered for keyword in keywords)
