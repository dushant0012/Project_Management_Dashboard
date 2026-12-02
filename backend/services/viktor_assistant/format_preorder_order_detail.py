# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations


def _format_preorder_order_detail(order: dict[str, Any]) -> str:
    custom = order.get("custom_fields") if isinstance(order.get("custom_fields"), dict) else {}
    style = custom.get("Style Number / SKU") or order.get("link_to_order") or "-"
    return "\n".join([
        f"Pre-Order detail for {order.get('order_id') or order.get('id') or '-'}:",
        f"- Customer: {order.get('customer') or '-'}",
        f"- Order type: {order.get('order_type') or '-'}",
        f"- Order date: {order.get('order_date') or '-'}",
        f"- Qty: {order.get('qty') or '-'}",
        f"- Style / SKU: {style}",
        f"- China status: {order.get('china_status') or '-'}",
        f"- China expected ship date: {order.get('china_ship_date') or '-'}",
        f"- Warehouse status: {order.get('warehouse_status') or '-'}",
        f"- Carol preorder: {order.get('carol_preorder') or '-'}",
        f"- Carol pending action: {order.get('carol_pending') or '-'}",
        f"- ShipStation status: {order.get('shipstation_status') or '-'}",
        f"- Tracking number: {order.get('tracking_number') or '-'}",
        f"- Overall status: {order.get('overall_status') or '-'}",
        f"- Notes: {order.get('notes') or '-'}",
    ])


def _history_mentions_shipstation_exceptions(history: list[dict[str, Any]] | None) -> bool:
    for item in reversed(history or []):
        if not isinstance(item, dict):
            continue
        content = str(item.get("content") or "")
        if _is_shipstation_exceptions_question(content) or "ShipStation Exceptions" in content or "ShipStation Exceptions sheet" in content:
            return True
    return False


def _find_shipstation_exception_orders(terms: list[str]) -> list[dict[str, Any]]:
    if not terms:
        return []
    try:
        from services.warehouse.shipstation_exceptions_service import get_exceptions

        payload = get_exceptions()
    except Exception:
        return []

    clean_terms = [term.lstrip("#").upper() for term in terms if term]
    matches: list[dict[str, Any]] = []
    for order in payload.get("orders") or []:
        searchable = " ".join(
            str(value or "")
            for value in (
                order.get("order_number"),
                order.get("status"),
                order.get("issue_type"),
                order.get("root_cause"),
                order.get("suggested_action"),
                order.get("assignee"),
                order.get("stage"),
                order.get("note"),
            )
        ).upper().replace("#", "")
        if any(term in searchable for term in clean_terms):
            matches.append(order)
    return matches


def _format_shipstation_exception_detail(order: dict[str, Any]) -> str:
    return "\n".join([
        f"ShipStation exception detail for {order.get('order_number') or '-'}:",
        f"- Priority: {order.get('priority') or '-'}",
        f"- Store: {order.get('store') or '-'}",
        f"- ShipStation status: {order.get('status') or '-'}",
        f"- Issue type: {order.get('issue_type') or '-'}",
        f"- Time pending: {order.get('time_pending') or '-'}",
        f"- Root cause: {order.get('root_cause') or '-'}",
        f"- Suggested action: {order.get('suggested_action') or '-'}",
        f"- Owner: {order.get('assignee') or '-'}",
        f"- Workflow status: {order.get('stage') or '-'}",
        f"- Due date: {order.get('due_date') or '-'}",
        f"- Note: {order.get('note') or '-'}",
    ])


def _history_mentions_reviews_dashboard(history: list[dict[str, Any]] | None) -> bool:
    for item in reversed(history or []):
        if not isinstance(item, dict):
            continue
        content = str(item.get("content") or "")
        if _is_reviews_dashboard_question(content) or "Reviews Dashboard" in content or "Reviews sheets" in content:
            return True
    return False


def _find_review_rows(terms: list[str]) -> list[dict[str, Any]]:
    if not terms:
        return []
    try:
        from services.reviews_service import get_store_reviews_data

        payload = get_store_reviews_data(force=False)
    except Exception:
        return []

    clean_terms = [term.lstrip("#").upper() for term in terms if term]
    matches: list[dict[str, Any]] = []
    for row in payload.get("all_reviews") or []:
        searchable = " ".join(
            str(value or "")
            for value in (
                row.get("order_id"),
                row.get("author"),
                row.get("email"),
                row.get("comments"),
                row.get("_extracted_style"),
                row.get("_extracted_vendor"),
                row.get("tags"),
            )
        ).upper().replace("#", "")
        if any(term in searchable for term in clean_terms):
            matches.append(row)
    return matches


def _format_review_detail(row: dict[str, Any]) -> str:
    return "\n".join([
        f"Review detail for order {row.get('order_id') or '-'}:",
        f"- Rating: {row.get('rating') or '-'}",
        f"- Author: {row.get('author') or '-'}",
        f"- Date: {row.get('date_created') or '-'}",
        f"- Status: {row.get('status') or '-'}",
        f"- Style: {row.get('_extracted_style') or '-'}",
        f"- Vendor: {row.get('_extracted_vendor') or '-'}",
        f"- Location: {row.get('location') or '-'}",
        f"- Tags: {row.get('tags') or '-'}",
        f"- Reply: {row.get('reply') or '-'}",
        f"- Comments: {row.get('comments') or '-'}",
    ])

def _history_mentions_ads_department(history: list[dict[str, Any]] | None) -> bool:
    for item in reversed(history or []):
        if not isinstance(item, dict):
            continue
        content = str(item.get("content") or "")
        if _is_ads_department_question(content) or "Ads Department" in content or "Meta Ads overview" in content:
            return True
    return False


def _find_ads_campaigns(question: str, snapshot: dict[str, Any]) -> list[dict[str, Any]]:
    q = (question or "").lower()
    ignored = {
        "what", "show", "campaign", "campaigns", "detail", "details", "status", "about",
        "ads", "meta", "performance", "for", "the", "this", "last", "days", "day", "summary",
    }
    query_tokens = [
        token for token in re.findall(r"[a-z0-9]+", q)
        if len(token) >= 3 and token not in ignored and not token.endswith("d")
    ]
    if not query_tokens:
        return []

    rows: list[dict[str, Any]] = []
    for key in ("top_campaigns_by_spend", "top_campaigns_by_roas", "wasted_spend_campaigns", "campaign_issues"):
        rows.extend(snapshot.get(key) or [])

    scored: list[tuple[int, dict[str, Any]]] = []
    for row in rows:
        name = str(row.get("name") or "")
        normalized_name = " ".join(re.findall(r"[a-z0-9]+", name.lower()))
        score = sum(1 for token in query_tokens if token in normalized_name)
        if score:
            scored.append((score, row))

    scored.sort(key=lambda item: item[0], reverse=True)
    seen = set()
    unique: list[dict[str, Any]] = []
    for _score, row in scored:
        name = str(row.get("name") or "")
        if name and name not in seen:
            seen.add(name)
            unique.append(row)
    return unique


def _format_ads_campaign(row: dict[str, Any]) -> str:
    spend = float(row.get("spend") or 0)
    purchases = int(row.get("purchases") or 0)
    cpa = round(spend / purchases, 2) if purchases else 0
    return "\n".join([
        f"Ads campaign detail for {row.get('name') or '-'}:",
        f"- Spend: ${spend:,.2f}",
        f"- ROAS: {row.get('roas') or 0}x",
        f"- Purchases: {purchases}",
        f"- Purchase value: ${float(row.get('purchase_value') or 0):,.2f}",
        f"- CPA: ${cpa:,.2f}",
        f"- CTR: {row.get('ctr') or 0}%",
        f"- CPC: ${float(row.get('cpc') or 0):,.2f}",
        f"- CPM: ${float(row.get('cpm') or 0):,.2f}",
        f"- Reach: {int(row.get('reach') or 0):,}",
        f"- Status: {row.get('effective_status') or row.get('efficiency_tag') or '-'}",
    ])


def _is_security_audit_question(question: str) -> bool:
    lowered = (question or "").lower()
    keywords = (
        "security audit",
        "security & audit",
        "security and audit",
        "store activity feed",
        "audit event",
        "audit events",
        "installed apps",
        "app changes",
        "app diff",
        "live theme",
        "theme changes",
        "collection updated",
        "security feed",
        "security summary",
        "security dashboard",
    )
    return any(keyword in lowered for keyword in keywords)


def _security_days_from_question(question: str) -> int:
    lowered = (question or "").lower()
    for candidate in (1, 7, 14, 30, 60, 90):
        if f"{candidate}d" in lowered or f"{candidate} days" in lowered or (candidate == 1 and "24h" in lowered):
            return candidate
    return 60 if "security" in lowered else 7


def _strip_html_text(value: Any) -> str:
    text = str(value or "")
    text = re.sub(r"<[^>]+>", "", text)
    text = text.replace("&amp;", "&").replace("&quot;", '"').replace("&#39;", "'")
    return re.sub(r"\s+", " ", text).replace("|", "/").strip()


def _security_audit_snapshot(question: str = "", tracker: SourceTracker | None = None) -> dict[str, Any]:
    from database import get_db

    days = _security_days_from_question(question)
    try:
        with get_db() as conn:
            theme_name_row = conn.execute("SELECT value FROM audit_config WHERE key = 'active_theme_name'").fetchone()
            theme_id_row = conn.execute("SELECT value FROM audit_config WHERE key = 'active_theme_id'").fetchone()
            active_theme_name = theme_name_row["value"] if theme_name_row else "Unknown"
            active_theme_id = theme_id_row["value"] if theme_id_row else "Unknown"

            snapshots = conn.execute("""
                SELECT store_name, installed_apps, snapshot_time
                FROM app_installation_snapshots
                ORDER BY snapshot_time DESC LIMIT 2
            """).fetchall()
            current_apps = []
            previous_apps = []
            snapshot_time = None
            snapshot_store = ""
            if snapshots:
                snapshot_store = snapshots[0]["store_name"] or ""
                snapshot_time = snapshots[0]["snapshot_time"]
                try:
                    current_apps = json.loads(snapshots[0]["installed_apps"] or "[]")
                except Exception:
                    current_apps = []
            if len(snapshots) > 1:
                try:
                    previous_apps = json.loads(snapshots[1]["installed_apps"] or "[]")
                except Exception:
                    previous_apps = []
            current_map = {str(app.get("title") or ""): app for app in current_apps if isinstance(app, dict)}
            previous_map = {str(app.get("title") or ""): app for app in previous_apps if isinstance(app, dict)}
            installed = [app for title, app in current_map.items() if title and title not in previous_map]
            removed = [app for title, app in previous_map.items() if title and title not in current_map]

            selected_events_count = conn.execute("""
                SELECT COUNT(*) AS count FROM shopify_events_log
                WHERE REPLACE(SUBSTR(occurred_at, 1, 19), 'T', ' ') >= datetime('now', ?)
                  AND subject_type NOT IN ('PRODUCT')
            """, (f"-{days} days",)).fetchone()["count"]
            rows = conn.execute("""
                SELECT id, subject_type, subject_id, event_type, message, occurred_at, store_name,
                       COALESCE(json_extract(raw_data, '$.author'), 'Unknown') as author
                FROM shopify_events_log
                WHERE REPLACE(SUBSTR(occurred_at, 1, 19), 'T', ' ') >= datetime('now', ?)
                  AND subject_type NOT IN ('PRODUCT')
                ORDER BY REPLACE(SUBSTR(occurred_at, 1, 19), 'T', ' ') DESC
                LIMIT 500
            """, (f"-{days} days",)).fetchall()
            events = [dict(row) for row in rows]
            events_7d = conn.execute("""
                SELECT COUNT(*) AS count FROM shopify_events_log
                WHERE REPLACE(SUBSTR(occurred_at, 1, 19), 'T', ' ') >= datetime('now', '-7 days')
                  AND subject_type NOT IN ('PRODUCT')
            """).fetchone()["count"]
            app_changes_7d = conn.execute("""
                SELECT COUNT(*) AS count FROM audit_alerts
                WHERE alert_type IN ('APP_INSTALLED', 'APP_UNINSTALLED')
                  AND created_at >= datetime('now', '-7 days')
            """).fetchone()["count"]

        def _counts(rows: list[dict[str, Any]], key: str) -> dict[str, int]:
            counts: dict[str, int] = {}
            for row in rows:
                label = str(row.get(key) or "Unknown").strip() or "Unknown"
                counts[label] = counts.get(label, 0) + 1
            return dict(sorted(counts.items(), key=lambda item: item[1], reverse=True)[:12])

        terms = [t.lower() for t in _extract_search_terms(question) if len(str(t)) >= 3]
        ignored = {"security", "audit", "store", "activity", "feed", "show", "summary", "apps", "installed", "events", "event", "theme", "changes", "change"}
        terms = [t for t in terms if t not in ignored and not re.fullmatch(r"\d+d", t)]
        matched_events = []
        if terms:
            for row in events:
                blob = json.dumps(row, ensure_ascii=False, default=str).lower()
                if any(term in blob for term in terms):
                    matched_events.append(row)

        if tracker:
            tracker.add(section="Security", section_key="security_audit", source="shopify_events_log / audit tables")
            if current_apps:
                tracker.add(section="Security", section_key="installed_apps", source="app_installation_snapshots")

        return {
            "available": True,
            "days": days,
            "active_theme_name": active_theme_name,
            "active_theme_id": active_theme_id,
            "app_count": len(current_apps),
            "app_snapshot_time": snapshot_time,
            "app_snapshot_store": snapshot_store,
            "events_count": selected_events_count,
            "events_7d": events_7d,
            "app_changes_7d": app_changes_7d,
            "subject_counts": _counts(events, "subject_type"),
            "type_counts": _counts(events, "event_type"),
            "recent_events": events[:30],
            "matched_events": matched_events[:30],
            "current_apps": current_apps[:50],
            "installed_apps": installed[:30],
            "removed_apps": removed[:30],
        }
    except Exception as exc:
        return {"available": False, "error": str(exc)}


def _history_mentions_security_audit(history: list[dict[str, Any]] | None) -> bool:
    for item in reversed(history or []):
        if not isinstance(item, dict):
            continue
        content = str(item.get("content") or "")
        if _is_security_audit_question(content) or "Security & Audit" in content:
            return True
    return False


def _format_security_event(row: dict[str, Any]) -> str:
    return " | ".join([
        str(row.get("occurred_at") or "-"),
        str(row.get("subject_type") or "-"),
        _strip_html_text(row.get("message"))[:120] or "-",
        str(row.get("event_type") or "-"),
        str(row.get("author") or "-") or "-",
        str(row.get("store_name") or "-") or "-",
    ])


def _format_security_app(row: dict[str, Any]) -> str:
    scopes = row.get("scopes") if isinstance(row.get("scopes"), list) else []
    return " | ".join([
        str(row.get("title") or "Unknown App"),
        str(row.get("handle") or "-"),
        f"Scopes {len(scopes)}",
        ", ".join(str(scope) for scope in scopes[:8]) or "-",
    ])



def _is_clone_detection_question(question: str) -> bool:
    lowered = (question or "").lower()
    keywords = (
        "clone detection",
        "clone site",
        "clone sites",
        "likely clone",
        "likely clones",
        "suspicious domain",
        "suspicious site",
        "suspicious sites",
        "captcha protection",
        "captcha status",
        "phishing domain",
        "brand impersonation",
        "domain similarity",
        "risk score",
    )
    return any(keyword in lowered for keyword in keywords)


def _clone_detection_snapshot(question: str = "", tracker: SourceTracker | None = None) -> dict[str, Any]:
    from database import get_db

    actionable_sql = """
        status IN ('Likely Clone', 'Suspicious')
        AND (
            COALESCE(domain_similarity, 0) >= 50
            OR COALESCE(image_match, 0) >= 40
            OR COALESCE(logo_match, 0) >= 40
            OR COALESCE(screenshot_similarity, 0) >= 40
            OR COALESCE(structure_similarity, 0) >= 40
        )
    """
    try:
        with get_db() as conn:
            status = conn.execute(f"""
                SELECT SUM(CASE WHEN {actionable_sql} THEN 1 ELSE 0 END) as total,
                       SUM(CASE WHEN status = 'Likely Clone' AND (
                            COALESCE(domain_similarity, 0) >= 50
                            OR COALESCE(image_match, 0) >= 40
                            OR COALESCE(logo_match, 0) >= 40
                            OR COALESCE(screenshot_similarity, 0) >= 40
                            OR COALESCE(structure_similarity, 0) >= 40
                       ) THEN 1 ELSE 0 END) as high_risk,
                       SUM(CASE WHEN status = 'Suspicious' AND (
                            COALESCE(domain_similarity, 0) >= 50
                            OR COALESCE(image_match, 0) >= 40
                            OR COALESCE(logo_match, 0) >= 40
                            OR COALESCE(screenshot_similarity, 0) >= 40
                            OR COALESCE(structure_similarity, 0) >= 40
                       ) THEN 1 ELSE 0 END) as suspicious,
                       MAX(scanned_at) as last_scan
                FROM clone_detection_results
            """).fetchone()
            rows = conn.execute(f"""
                SELECT id, domain, risk_score, text_match, image_match, logo_match,
                       domain_similarity, screenshot_similarity, structure_similarity,
                       status, details, scanned_at
                FROM clone_detection_results
                WHERE {actionable_sql}
                ORDER BY risk_score DESC, scanned_at DESC
                LIMIT 30
            """).fetchall()
            captcha_rows = conn.execute("""
                SELECT store_name, page_type, url, final_url, status_code, captcha_present,
                       provider, evidence, checked_at
                FROM security_captcha_checks
                WHERE store_name = 'tdo'
                ORDER BY checked_at DESC, page_type ASC
            """).fetchall()
            alerts = conn.execute("""
                SELECT id, type, domain, message, risk_score, acknowledged, created_at
                FROM clone_alerts
                WHERE acknowledged = 0
                ORDER BY created_at DESC
                LIMIT 20
            """).fetchall()

        status_dict = dict(status) if status else {}
        candidates = [dict(row) for row in rows]
        captcha = [dict(row) for row in captcha_rows]
        for row in candidates:
            try:
                details = json.loads(row.get("details") or "{}")
            except Exception:
                details = {}
            row["final_url"] = details.get("final_url") or ""
            row["discovery_source"] = details.get("discovery_source") or details.get("search_source") or ""
            row["page_title"] = details.get("title") or details.get("page_title") or ""
            row["matched_reasons"] = details.get("matched_reasons") if isinstance(details.get("matched_reasons"), list) else []

        if tracker:
            tracker.add(section="Security", section_key="clone_detection", source="clone_detection_results")
            if captcha:
                tracker.add(section="Security", section_key="captcha", source="security_captcha_checks")

        protected = sum(1 for row in captcha if row.get("captcha_present"))
        return {
            "available": True,
            "total": int(status_dict.get("total") or 0),
            "likely_clones": int(status_dict.get("high_risk") or 0),
            "suspicious": int(status_dict.get("suspicious") or 0),
            "last_scan": status_dict.get("last_scan"),
            "candidates": candidates,
            "captcha_pages": len(captcha),
            "captcha_protected": protected,
            "captcha_not_detected": len(captcha) - protected,
            "captcha_last_checked": captcha[0].get("checked_at") if captcha else None,
            "captcha_rows": captcha[:12],
            "alerts": [dict(row) for row in alerts],
        }
    except Exception as exc:
        return {"available": False, "error": str(exc)}


def _history_mentions_clone_detection(history: list[dict[str, Any]] | None) -> bool:
    for item in reversed(history or []):
        if not isinstance(item, dict):
            continue
        content = str(item.get("content") or "")
        if _is_clone_detection_question(content) or "Clone Detection" in content:
            return True
    return False


def _format_clone_candidate(row: dict[str, Any]) -> str:
    return " | ".join([
        str(row.get("domain") or "-"),
        f"Risk {int(row.get('risk_score') or 0)}/100",
        f"Text {int(row.get('text_match') or 0)}%",
        f"Image {int(row.get('image_match') or 0)}%",
        f"Logo {int(row.get('logo_match') or 0)}%",
        f"Domain {int(row.get('domain_similarity') or 0)}%",
        f"Screenshot {int(row.get('screenshot_similarity') or 0)}%",
        f"Structure {int(row.get('structure_similarity') or 0)}%",
        str(row.get("status") or "-"),
    ])


def _format_captcha_page(row: dict[str, Any]) -> str:
    return " | ".join([
        str(row.get("page_type") or "-").title(),
        str(row.get("url") or "-"),
        "Detected" if row.get("captcha_present") else "Not found",
        str(row.get("provider") or "-"),
        str(row.get("evidence") or "-")[:90],
    ])



def _is_shipping_cost_control_question(question: str) -> bool:
    lowered = (question or "").lower()
    keywords = (
        "shipping cost control", "accounting workspace", "invoice ledger", "exception queue",
        "carrier adjustments", "shipping billing", "ups vs shipstation", "shipstation rate",
        "customer shipping collected", "shipping variance", "ups correction", "shipping invoice",
        "shipping exceptions", "shipping cost", "billing tracker",
    )
    return any(keyword in lowered for keyword in keywords)


def _shipping_money(value: Any) -> str:
    if value is None:
        return "-"
    try:
        return f"${float(value):,.2f}"
    except Exception:
        return str(value or "-")


def _shipping_signed_money(value: Any) -> str:
    if value is None:
        return "-"
    try:
        amount = float(value)
        return f"{'+' if amount >= 0 else '-'}${abs(amount):,.2f}"
    except Exception:
        return str(value or "-")


def _shipping_metrics(records: list[dict[str, Any]], invoice_total: float | None) -> dict[str, Any]:
    def val(row: dict[str, Any], key: str) -> float:
        value = row.get(key)
        return float(value) if isinstance(value, (int, float)) else 0.0
    def available(key: str) -> bool:
        return any(isinstance(row.get(key), (int, float)) for row in records)
    billed = sum(val(row, "ups_billed_amount") for row in records)
    quoted = sum(val(row, "shipstation_rated") for row in records)
    base = sum(val(row, "ups_base_billed") for row in records) if available("ups_base_billed") else None
    adjustments = sum(val(row, "ups_adjustment") for row in records) if available("ups_adjustment") else None
    collected_rows = [row for row in records if isinstance(row.get("customer_paid_shipping"), (int, float))]
    collected = sum(val(row, "customer_paid_shipping") for row in collected_rows)
    variance = billed - quoted
    exceptions = [row for row in records if row.get("priority") != "clean"]
    drivers: dict[str, dict[str, Any]] = {}
    for row in exceptions:
        for category in (row.get("normalized_exceptions") or []):
            amount = val(row, "ups_adjustment") if "correction" in category.lower() or "audit" in category.lower() else val(row, "billed_vs_rated_delta")
            current = drivers.setdefault(category, {"name": category, "amount": 0.0, "count": 0})
            current["amount"] += amount
            current["count"] += 1
    return {
        "invoice_total": invoice_total if invoice_total is not None else billed,
        "shipment_count": len(records), "billed": round(billed, 2), "quoted": round(quoted, 2),
        "base": round(base, 2) if base is not None else None,
        "adjustments": round(adjustments, 2) if adjustments is not None else None,
        "collected": round(collected, 2), "collected_count": len(collected_rows),
        "variance": round(variance, 2), "variance_pct": round(variance / quoted * 100, 1) if quoted else None,
        "exception_count": len(exceptions), "exception_records": exceptions,
        "drivers": sorted(drivers.values(), key=lambda item: abs(item.get("amount") or 0), reverse=True),
    }


def _shipping_cost_snapshot(question: str = "", tracker: SourceTracker | None = None) -> dict[str, Any]:
    from services.shipping_cost_control import get_shipping_cost_control_data
    try:
        data = get_shipping_cost_control_data(force_refresh=False)
        periods = data.get("periods") or []
        if not periods:
            return {"available": False, "error": "No shipping reconciliation periods found"}
        lowered = (question or "").lower()
        period = periods[0]
        for candidate in periods:
            label = " ".join(str(candidate.get(k) or "") for k in ("tab", "invoice_date", "invoice_number", "key")).lower()
            if candidate.get("invoice_number") and str(candidate.get("invoice_number")).lower() in lowered:
                period = candidate; break
            if candidate.get("tab") and str(candidate.get("tab")).lower() in lowered:
                period = candidate; break
        records = period.get("records") or []
        metrics = _shipping_metrics(records, period.get("invoice_total"))
        ledger = []
        for item in periods[:30]:
            m = _shipping_metrics(item.get("records") or [], item.get("invoice_total"))
            ledger.append({"period": item, "metrics": m})
        adjustments = [row for row in records if (row.get("ups_adjustment") or 0) != 0 or any(re.search(r"correction|audit", str(e), re.I) for e in (row.get("normalized_exceptions") or []))]
        if tracker:
            tracker.add(section="Shipping Cost Control", section_key="shipping_cost_control", source="Shipping Billing Tracker Google Sheet")
        return {
            "available": True, "spreadsheet_id": data.get("spreadsheet_id"), "format_errors": data.get("format_errors") or [],
            "period": period, "period_count": len(periods), "connected_tabs": [p.get("tab") for p in periods],
            "metrics": metrics, "ledger": ledger, "exception_records": metrics.get("exception_records") or [],
            "adjustment_records": adjustments, "drivers": metrics.get("drivers") or [],
        }
    except Exception as exc:
        return {"available": False, "error": str(exc)}


def _history_mentions_shipping_cost_control(history: list[dict[str, Any]] | None) -> bool:
    for item in reversed(history or []):
        if not isinstance(item, dict):
            continue
        content = str(item.get("content") or "")
        if _is_shipping_cost_control_question(content) or "Shipping Cost Control" in content:
            return True
    return False


def _format_shipping_record(row: dict[str, Any]) -> str:
    return " | ".join([
        str(row.get("priority") or "-").title(), str(row.get("tracking_number") or "-"), str(row.get("order_number") or "-"),
        str(row.get("channel") or "-"), str(row.get("order_type") or "-"), str(row.get("ship_date") or "-"),
        str(row.get("destination_service_billed") or "-"), str(row.get("service_type_rated") or "-"),
        _shipping_money(row.get("ups_base_billed")), _shipping_signed_money(row.get("ups_adjustment")),
        _shipping_money(row.get("ups_billed_amount")), _shipping_money(row.get("shipstation_rated")),
        _shipping_signed_money(row.get("billed_vs_rated_delta")), ", ".join(row.get("normalized_exceptions") or []) or "-",
    ])


def _format_shipping_ledger(row: dict[str, Any]) -> str:
    p = row.get("period") or {}; m = row.get("metrics") or {}
    label = p.get("invoice_date") or p.get("tab") or "-"
    if p.get("invoice_number"):
        label = f"{label} / {p.get('invoice_number')}"
    return " | ".join([label, f"Shipments {m.get('shipment_count', 0)}", f"Invoice {_shipping_money(m.get('invoice_total'))}", f"Quoted {_shipping_money(m.get('quoted'))}", f"UPS final {_shipping_money(m.get('billed'))}", f"Collected {_shipping_money(m.get('collected'))}", f"Variance {_shipping_signed_money(m.get('variance'))}", f"Exceptions {m.get('exception_count', 0)}"])
