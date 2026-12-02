# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations


def _klaviyo_snapshot(question: str, tracker: SourceTracker | None = None) -> dict[str, Any]:
    """Compact Klaviyo context for dashboard AI answers.

    This uses the same persisted analytics tables that power the Klaviyo page.
    It intentionally separates Campaigns from Flows because "running now" usually
    means active/live flows, while campaigns are usually sent/scheduled/draft.
    """
    lowered = (question or "").lower()
    current_question = lowered.split("\n\nprevious user context:", 1)[0]
    all_store_question = any(
        phrase in current_question
        for phrase in (
            "all stores",
            "all store",
            "across stores",
            "across all stores",
            "from all stores",
            "every store",
            "overall",
            "rollup",
        )
    ) or re.search(r"\b(?:on|for|from|in)\s+all\b", current_question) is not None
    requested_store = None
    if not all_store_question:
        store_aliases = {
            "kos": ("kos", "ko's", "kos couture", "discount dresses"),
            "wdo": ("wdo", "wholesale dress outlet", "wholesale"),
            "im": ("im", "immediate apparel", "immediate"),
            "tdo": ("tdo", "the dress outlet", "dress outlet"),
        }
        for store_code, aliases in store_aliases.items():
            if any(re.search(rf"\b{re.escape(alias)}\b", lowered) for alias in aliases):
                requested_store = store_code
                break
    requested_day = None
    day_match = re.search(r"\b(?:last|past|previous)\s+(7|14|30|60|90)\s+days?\b", lowered)
    if day_match:
        requested_day = int(day_match.group(1))
    elif re.search(r"\b90d\b", lowered):
        requested_day = 90
    elif re.search(r"\b60d\b", lowered):
        requested_day = 60
    elif re.search(r"\b30d\b", lowered):
        requested_day = 30
    elif "14d" in lowered:
        requested_day = 14
    elif "7d" in lowered:
        requested_day = 7

    out: dict[str, Any] = {"available": False}
    try:
        with _connect(settings.DB_PATH) as conn:
            cols = {r["name"] for r in conn.execute("PRAGMA table_info(klaviyo_message_performance)").fetchall()}
            status_expr = "status" if "status" in cols else "''"
            send_date_expr = "campaign_send_date" if "campaign_send_date" in cols else "date"
            opened_expr = "opened" if "opened" in cols else "0"
            clicked_expr = "clicked" if "clicked" in cols else "0"
            bounced_expr = "bounced" if "bounced" in cols else "0"
            skipped_expr = "skipped_sends" if "skipped_sends" in cols else "0"
            preview_expr = "preview_image" if "preview_image" in cols else "''"

            latest_messages = _safe_rows(
                conn,
                f"""
                SELECT date, {send_date_expr} AS campaign_send_date, message_type, {status_expr} AS status,
                       attribute_name, message_name, subject_line, delivered,
                       {opened_expr} AS opened, {clicked_expr} AS clicked,
                       open_rate_pct, click_rate_pct, revenue_generated,
                       {bounced_expr} AS bounced, {skipped_expr} AS skipped_sends,
                       top_clicked_url, {preview_expr} AS preview_image
                FROM klaviyo_message_performance
                ORDER BY date DESC, revenue_generated DESC
                LIMIT 12
                """,
                limit=12,
                tracker=tracker,
                section_key="klaviyo",
            )
            active_or_draft_campaigns = _safe_rows(
                conn,
                f"""
                SELECT MAX(date) AS last_metric_date, {send_date_expr} AS campaign_send_date,
                       message_type, {status_expr} AS status, attribute_name, message_name,
                       subject_line, SUM(delivered) AS delivered, SUM({opened_expr}) AS opened,
                       SUM({clicked_expr}) AS clicked, SUM(revenue_generated) AS revenue_generated,
                       AVG(open_rate_pct) AS open_rate_pct, AVG(click_rate_pct) AS click_rate_pct,
                       SUM({bounced_expr}) AS bounced, SUM({skipped_expr}) AS skipped_sends,
                       MAX(preview_image) AS preview_image
                FROM klaviyo_message_performance
                WHERE message_type = 'Campaign'
                  AND lower(COALESCE({status_expr}, '')) IN ('active', 'draft', 'scheduled', 'queued', 'sending')
                GROUP BY message_name, subject_line, {status_expr}, {send_date_expr}, attribute_name
                ORDER BY CASE lower(COALESCE({status_expr}, ''))
                           WHEN 'sending' THEN 0 WHEN 'active' THEN 1 WHEN 'scheduled' THEN 2
                           WHEN 'queued' THEN 3 WHEN 'draft' THEN 4 ELSE 5 END,
                         last_metric_date DESC
                LIMIT 20
                """,
                limit=20,
                tracker=tracker,
                section_key="klaviyo",
            )
            recent_sent_campaigns = _safe_rows(
                conn,
                f"""
                SELECT MAX(date) AS last_metric_date, {send_date_expr} AS campaign_send_date,
                       message_type, {status_expr} AS status, attribute_name, message_name,
                       subject_line, SUM(delivered) AS delivered, SUM({opened_expr}) AS opened,
                       SUM({clicked_expr}) AS clicked, SUM(revenue_generated) AS revenue_generated,
                       MAX(preview_image) AS preview_image
                FROM klaviyo_message_performance
                WHERE message_type = 'Campaign'
                GROUP BY message_name, subject_line, {status_expr}, {send_date_expr}, attribute_name
                ORDER BY revenue_generated DESC, last_metric_date DESC
                LIMIT 20
                """,
                limit=20,
                tracker=tracker,
                section_key="klaviyo",
            )
            active_flows = _safe_rows(
                conn,
                f"""
                SELECT MAX(date) AS last_metric_date, message_type, {status_expr} AS status,
                       attribute_name AS flow_name, message_name, subject_line,
                       SUM(delivered) AS delivered, SUM({opened_expr}) AS opened,
                       SUM({clicked_expr}) AS clicked, SUM(revenue_generated) AS revenue_generated,
                       MAX(preview_image) AS preview_image
                FROM klaviyo_message_performance
                WHERE message_type = 'Flow'
                  AND lower(COALESCE({status_expr}, '')) IN ('active', 'live')
                GROUP BY attribute_name, message_name, subject_line, {status_expr}
                ORDER BY revenue_generated DESC, last_metric_date DESC
                LIMIT 10
                """,
                limit=10,
                tracker=tracker,
                section_key="klaviyo",
            )
            daily_totals = _safe_rows(
                conn,
                """
                SELECT date, total_revenue, klaviyo_attributed_revenue, klaviyo_revenue_share_pct,
                       total_sent, net_new_subscribers, total_list_size
                FROM klaviyo_daily_totals
                ORDER BY date DESC
                LIMIT 10
                """,
                limit=10,
                tracker=tracker,
                section_key="klaviyo",
            )
            engagement = _safe_rows(
                conn,
                """
                SELECT store, email_campaign_name, date, revenue_generated, orders_driven, aov, top_purchased_styles
                FROM klaviyo_messaging_engagement
                ORDER BY date DESC, revenue_generated DESC
                LIMIT 12
                """,
                limit=12,
                tracker=tracker,
                section_key="klaviyo",
            )
            store_payload = None
            if requested_store:
                try:
                    from routes.klaviyo.klaviyo import get_messaging_engagement
                    payload = get_messaging_engagement(
                        store=requested_store,
                        day=requested_day or 14,
                        start_date=None,
                        end_date=None,
                        user={"id": 0, "email": "ai-assistant"},
                    )
                    rows = payload.get("rows") or [] if isinstance(payload, dict) else []
                    store_payload = {
                        "store": requested_store,
                        "requested_day_bucket": requested_day or 14,
                        "row_count": len(rows),
                        "last_updated": payload.get("last_updated") if isinstance(payload, dict) else None,
                        "error": payload.get("error") if isinstance(payload, dict) else None,
                        "rows": rows[:15],
                    }
                except Exception as exc:
                    store_payload = {
                        "store": requested_store,
                        "requested_day_bucket": requested_day or 14,
                        "error": str(exc),
                        "rows": [],
                    }

            all_store_views = None
            all_store_top_rows: list[dict[str, Any]] = []
            if all_store_question:
                all_store_views = {}
                try:
                    from datetime import timedelta
                    from routes.klaviyo.klaviyo import get_messaging_engagement
                    bucket_days = requested_day or 90
                    end_date = datetime.utcnow().date().isoformat()
                    start_date = (datetime.utcnow().date() - timedelta(days=bucket_days - 1)).isoformat()

                    def row_revenue(row: dict[str, Any]) -> float:
                        try:
                            raw = row.get("revenue_generated") if row.get("revenue_generated") is not None else row.get("revenue")
                            return float(str(raw or 0).replace("$", "").replace(",", ""))
                        except Exception:
                            return 0.0

                    for store_code in ("tdo", "wdo", "kos", "im", "klaviyo"):
                        payload = get_messaging_engagement(
                            store=store_code,
                            day=bucket_days,
                            start_date=start_date if store_code in {"tdo", "klaviyo"} else None,
                            end_date=end_date if store_code in {"tdo", "klaviyo"} else None,
                            user={"id": 0, "email": "ai-assistant"},
                        )
                        rows = payload.get("rows") or [] if isinstance(payload, dict) else []
                        rows_for_context = sorted(rows, key=row_revenue, reverse=True)[:12]
                        compact_rows = []
                        for row in rows_for_context:
                            compact = {
                                "store": row.get("store") or row.get("source_store") or store_code,
                                "name": row.get("email_campaign_name") or row.get("message_name") or row.get("flow_name"),
                                "type": row.get("type") or row.get("message_type") or row.get("channel"),
                                "status": row.get("status"),
                                "revenue": row.get("revenue_generated") or row.get("revenue") or 0,
                                "orders": row.get("orders_driven") or row.get("orders") or 0,
                                "delivered": row.get("delivered") or 0,
                                "open_rate": row.get("open_rate") or row.get("open_rate_pct"),
                                "click_rate": row.get("click_rate") or row.get("click_rate_pct"),
                                "sent_date": row.get("sent_date_campaign") or row.get("campaign_send_date") or row.get("date"),
                                "day": row.get("day") or bucket_days,
                            }
                            compact_rows.append(compact)
                            all_store_top_rows.append(compact)
                        all_store_views[store_code] = {
                            "row_count": len(rows),
                            "error": payload.get("error") if isinstance(payload, dict) else None,
                            "rows": compact_rows,
                        }
                except Exception as exc:
                    all_store_views = {"error": str(exc)}
                all_store_top_rows.sort(key=lambda row: float(row.get("revenue") or 0), reverse=True)
                all_store_top_rows = all_store_top_rows[:20]

            out = {
                "available": True,
                "note": "Campaign rows show saved Klaviyo status. For current/live automation, use active_flows. Store-specific WDO/KOS/IM page data comes from klaviyo_store_view when requested.",
                "requested_scope": "all_stores" if all_store_question else None,
                "requested_store": requested_store,
                "requested_day_bucket": requested_day,
                "status_counts": _safe_group_count(conn, "klaviyo_message_performance", "status", tracker=tracker, section_key="klaviyo"),
                "message_type_counts": _safe_group_count(conn, "klaviyo_message_performance", "message_type", tracker=tracker, section_key="klaviyo"),
                "latest_messages": latest_messages,
                "active_or_draft_campaigns": active_or_draft_campaigns,
                "recent_sent_campaigns": recent_sent_campaigns,
                "active_flows": active_flows,
                "daily_totals": daily_totals,
                "campaign_order_engagement": engagement,
                "klaviyo_store_view": store_payload,
                "all_store_views": all_store_views,
                "all_store_top_rows": all_store_top_rows,
            }
    except Exception as exc:
        out = {"available": False, "error": str(exc)}
    return out


def _klaviyo_money(value: Any) -> str:
    try:
        return f"${float(value or 0):,.2f}"
    except Exception:
        return str(value or "$0")



def _klaviyo_normalize_attribute_name(name: str) -> str:
    text = re.sub(r"\s*\(clone\)\s*", " ", name or "", flags=re.I)
    text = re.sub(r"\s+\(copy\)\s*", " ", text, flags=re.I)
    text = re.sub(r"\s*\(\d+\)\s*", " ", text)
    return re.sub(r"\s{2,}", " ", text).strip()


def _klaviyo_strip_lead_date(name: str) -> str:
    return re.sub(r"^\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\s*[/-]?\s*", "", name or "").strip()


def _klaviyo_message_log_rows(question: str, limit: int = 20) -> list[dict[str, Any]]:
    lowered = (question or "").lower()
    day_match = re.search(r"\b(?:last|past|previous)\s+(7|14|30|60|90)\s+days?\b", lowered)
    requested_day = int(day_match.group(1)) if day_match else None
    if requested_day is None:
        for marker, days in (("90d", 90), ("60d", 60), ("30d", 30), ("14d", 14), ("7d", 7)):
            if marker in lowered:
                requested_day = days
                break
    params: list[Any] = []
    where_clauses: list[str] = []
    if "flow" in lowered and "campaign" not in lowered:
        where_clauses.append("message_type = 'Flow'")
    elif "campaign" in lowered:
        where_clauses.append("message_type = 'Campaign'")
    where = ""
    if requested_day:
        start = (date.today() - timedelta(days=requested_day - 1)).isoformat()
        where_clauses.append("date >= ?")
        params.append(start)
    where = "WHERE " + " AND ".join(where_clauses) if where_clauses else ""
    sql = f"""
        SELECT date, campaign_send_date, message_type, status, attribute_name, message_name,
               subject_line, delivered, opened, clicked, unsubscribed, revenue_generated,
               bounced, spam_complaints, skipped_sends, preview_image
        FROM klaviyo_message_performance
        {where}
    """
    groups: dict[str, dict[str, Any]] = {}
    try:
        with _connect(settings.DB_PATH) as conn:
            conn.row_factory = sqlite3.Row
            rows = conn.execute(sql, params).fetchall()
    except Exception:
        return []
    for raw in rows:
        row = dict(raw)
        attr = row.get("attribute_name") or row.get("message_name") or ""
        key = _klaviyo_normalize_attribute_name(str(attr)) or str(attr)
        if not key:
            key = str(row.get("message_name") or "-")
        group = groups.setdefault(key, {
            "attribute_name": _klaviyo_strip_lead_date(key) or key,
            "message_names": set(),
            "message_types": set(),
            "statuses": set(),
            "delivered": 0,
            "opened": 0,
            "clicked": 0,
            "unsubscribed": 0,
            "revenue_generated": 0.0,
            "bounced": 0,
            "spam_complaints": 0,
            "skipped_sends": 0,
            "first_date": "",
            "last_date": "",
            "campaign_send_date": None,
            "preview_image": None,
        })
        if row.get("message_name"):
            group["message_names"].add(row.get("message_name"))
        if row.get("message_type"):
            group["message_types"].add(row.get("message_type"))
        if row.get("status"):
            group["statuses"].add(row.get("status"))
        for field in ("delivered", "opened", "clicked", "unsubscribed", "bounced", "spam_complaints", "skipped_sends"):
            group[field] += int(row.get(field) or 0)
        group["revenue_generated"] += float(row.get("revenue_generated") or 0)
        current_date = str(row.get("date") or "")
        if current_date:
            if not group["first_date"] or current_date < group["first_date"]:
                group["first_date"] = current_date
            if not group["last_date"] or current_date > group["last_date"]:
                group["last_date"] = current_date
        send_date = row.get("campaign_send_date")
        if send_date and (not group["campaign_send_date"] or send_date > group["campaign_send_date"]):
            group["campaign_send_date"] = send_date
        if not group["preview_image"] and row.get("preview_image"):
            group["preview_image"] = row.get("preview_image")
    output: list[dict[str, Any]] = []
    for group in groups.values():
        delivered = int(group["delivered"] or 0)
        message_types = sorted(str(v) for v in group.pop("message_types"))
        statuses = sorted(str(v) for v in group.pop("statuses"))
        message_names = group.pop("message_names")
        group["message_type"] = message_types[0] if len(message_types) == 1 else "Mixed"
        group["status"] = statuses[0] if len(statuses) == 1 else ("Sent" if delivered > 0 else "-")
        group["message_count"] = len(message_names)
        group["message_name"] = group["attribute_name"]
        group["open_rate_pct"] = round(min(100, (group["opened"] / delivered) * 100), 2) if delivered else None
        group["click_rate_pct"] = round(min(100, (group["clicked"] / delivered) * 100), 2) if delivered else None
        group["unsubscribe_rate_pct"] = round(min(100, (group["unsubscribed"] / delivered) * 100), 2) if delivered else None
        output.append(group)
    return sorted(output, key=lambda r: (float(r.get("revenue_generated") or 0), str(r.get("last_date") or "")), reverse=True)[:limit]

def _klaviyo_percent(value: Any) -> str:
    if value is None:
        return "-"
    text = str(value).strip()
    return text if text.endswith("%") else f"{text}%"

def _format_klaviyo_campaign_row(row: dict[str, Any]) -> str:
    name = row.get("email_campaign_name") or row.get("message_name") or row.get("attribute_name") or row.get("name") or "-"
    campaign_type = row.get("message_type") or row.get("type") or row.get("channel") or "-"
    status = row.get("status") or "-"
    sent = row.get("campaign_send_date") or row.get("sent_date_campaign") or row.get("date") or row.get("last_metric_date") or "-"
    revenue = row.get("revenue_generated") if row.get("revenue_generated") is not None else row.get("revenue")
    delivered = row.get("delivered") or 0
    open_rate = row.get("open_rate_pct") if row.get("open_rate_pct") is not None else row.get("open_rate")
    click_rate = row.get("click_rate_pct") if row.get("click_rate_pct") is not None else row.get("click_rate")
    orders = row.get("orders_driven") if row.get("orders_driven") is not None else row.get("orders")
    bits = [str(name), str(campaign_type), str(status), str(sent), f"Revenue {_klaviyo_money(revenue)}", f"Delivered {delivered}"]
    if orders is not None:
        bits.append(f"Orders {orders}")
    if open_rate is not None:
        bits.append(f"Open {_klaviyo_percent(open_rate)}")
    if click_rate is not None:
        bits.append(f"Click {_klaviyo_percent(click_rate)}")
    if row.get("bounced") is not None:
        bits.append(f"Bounced {row.get('bounced')}")
    if row.get("skipped_sends") is not None:
        bits.append(f"Spam/Skipped {row.get('skipped_sends')}")
    return " | ".join(bits)


def _klaviyo_native_answer(question: str) -> dict[str, Any]:
    snapshot = _klaviyo_snapshot(question)
    provenance = [{"section": "Klaviyo", "tool": "native", "source": "klaviyo_message_performance / klaviyo_messaging_engagement"}]
    if not snapshot.get("available"):
        return {
            "answer": f"I could not load Klaviyo data: {snapshot.get('error') or 'unknown error'}",
            "sections": ["Klaviyo"],
            "provenance": provenance,
            "viktor": {"native_answer": True},
            "context_preview": json.dumps({"klaviyo": snapshot}, ensure_ascii=False, default=str)[:1200],
        }
    lowered_q = (question or "").lower()
    if snapshot.get("klaviyo_store_view") and (snapshot.get("klaviyo_store_view") or {}).get("rows"):
        rows = (snapshot.get("klaviyo_store_view") or {}).get("rows") or []
        title = f"Top Klaviyo rows for {(snapshot.get('requested_store') or '').upper() or 'store'}"
    elif snapshot.get("all_store_top_rows"):
        rows = snapshot.get("all_store_top_rows") or []
        title = "Top Klaviyo campaigns across stores"
    elif "flow" in lowered_q:
        rows = snapshot.get("active_flows") or []
        title = "Top Klaviyo flows"
    elif "active" in lowered_q or "draft" in lowered_q or "scheduled" in lowered_q:
        rows = snapshot.get("active_or_draft_campaigns") or []
        title = "Active / scheduled Klaviyo campaigns"
    else:
        rows = _klaviyo_message_log_rows(question) or snapshot.get("recent_sent_campaigns") or snapshot.get("campaign_order_engagement") or snapshot.get("latest_messages") or []
        title = "Top Klaviyo campaigns by revenue"
    lines = [
        "Klaviyo summary:",
        f"- Message types: {_format_count_map(snapshot.get('message_type_counts') or {})}",
        f"- Statuses: {_format_count_map(snapshot.get('status_counts') or {})}",
        f"- Requested store: {snapshot.get('requested_store') or 'All / Klaviyo'}",
        f"- Requested window: {snapshot.get('requested_day_bucket') or 'default'}",
    ]
    daily = snapshot.get("daily_totals") or []
    if daily:
        latest = daily[0]
        lines.append(f"- Latest daily Klaviyo revenue: {_klaviyo_money(latest.get('klaviyo_attributed_revenue'))} on {latest.get('date') or '-'}")
    if rows:
        lines.append(f"\n{title}:")
        for row in rows[:20]:
            lines.append(f"- {_format_klaviyo_campaign_row(row)}")
    return {
        "answer": "\n".join(lines),
        "sections": ["Klaviyo"],
        "provenance": provenance,
        "viktor": {"native_answer": True},
        "context_preview": json.dumps({"klaviyo": snapshot}, ensure_ascii=False, default=str)[:1200],
    }
def _operations_snapshot(tracker: SourceTracker | None = None) -> dict[str, Any]:
    tables = [
        "tasks", "work_orders", "freshdesk_tickets", "content_data", "klaviyo_message_performance",
        "listing_audit_results", "cs_ai_insights", "customer_master", "hubstaff_time_entries",
    ]
    out: dict[str, Any] = {"available": False}
    try:
        with _connect(settings.DB_PATH) as conn:
            counts = {}
            for table in tables:
                exists = _safe_scalar(conn, "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?", (table,))
                if exists:
                    counts[table] = _safe_scalar(conn, f"SELECT COUNT(*) FROM {table}", tracker=tracker, section_key="operations")
            out = {
                "available": True,
                "table_counts": counts,
                "task_status_counts": _safe_group_count(conn, "tasks", "status", tracker=tracker, section_key="operations"),
                "task_priority_counts": _safe_group_count(conn, "tasks", "priority", tracker=tracker, section_key="operations"),
                "recent_tasks": _safe_rows(
                    conn,
                    "SELECT display_id, title, status, priority, due_date, created_at FROM tasks ORDER BY COALESCE(updated_at, created_at) DESC LIMIT 8",
                    tracker=tracker,
                    section_key="operations",
                ),
                "work_order_status_counts": _safe_group_count(conn, "work_orders", "status", "WHERE COALESCE(is_archived, 0)=0", tracker=tracker, section_key="operations"),
                "recent_work_orders": _safe_rows(
                    conn,
                    "SELECT display_id, title, priority, status, deadline, created_at FROM work_orders WHERE COALESCE(is_archived, 0)=0 ORDER BY updated_at DESC LIMIT 8",
                    tracker=tracker,
                    section_key="operations",
                ),
                "freshdesk_status_counts": _safe_group_count(conn, "freshdesk_tickets", "status_label", tracker=tracker, section_key="operations"),
                "freshdesk_priority_counts": _safe_group_count(conn, "freshdesk_tickets", "priority_label", tracker=tracker, section_key="operations"),
                "content_status_counts": _safe_group_count(conn, "content_data", "status", tracker=tracker, section_key="operations"),
                "recent_content": _safe_rows(
                    conn,
                    "SELECT date, employee, status, type, process, ai_human, live_url FROM content_data ORDER BY imported_at DESC LIMIT 8",
                    tracker=tracker,
                    section_key="operations",
                ),
                "latest_klaviyo_messages": _safe_rows(
                    conn,
                    "SELECT date, message_type, status, message_name, subject_line, delivered, opened, clicked, open_rate_pct, click_rate_pct, revenue_generated, preview_image FROM klaviyo_message_performance ORDER BY date DESC, revenue_generated DESC LIMIT 8",
                    tracker=tracker,
                    section_key="operations",
                ),
                "listing_audit_status_counts": _safe_group_count(conn, "listing_audit_results", "status", tracker=tracker, section_key="operations"),
                "recent_listing_audits": _safe_rows(
                    conn,
                    "SELECT audit_type, window_days, status, flagged_count, started_at, completed_at, error FROM listing_audit_results ORDER BY started_at DESC LIMIT 6",
                    tracker=tracker,
                    section_key="operations",
                ),
            }
    except Exception as exc:
        out = {"available": False, "error": str(exc)}
    return out



def _is_viktor_logs_question(question: str) -> bool:
    lowered = (question or "").lower()
    keywords = (
        "viktor logs",
        "viktor workflow",
        "viktor workflows",
        "workflow logs",
        "run history",
        "prompt history",
        "new task requests",
        "quick run",
        "viktor task",
        "viktor run",
    )
    return any(keyword in lowered for keyword in keywords)


def _read_viktor_logs_tab(tab_name: str) -> tuple[list[dict[str, Any]], str]:
    from routes.merchandising.template_sheet import _resolve_named_sheet, _sheet_columns, _sheet_rows
    from services.sheets import read_sheet

    config, spreadsheet_id, gid, sheet_name = _resolve_named_sheet("viktor_logs", tab_name)
    raw_data = read_sheet(spreadsheet_id, f"'{sheet_name}'!{config.range_name}")
    columns = _sheet_columns(raw_data or [])
    rows = _sheet_rows(raw_data or [], columns)
    source_url = config.url or f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit?gid={gid}#gid={gid}"
    return rows, source_url


def _viktor_row_value(row: dict[str, Any], *keys: str) -> str:
    return _row_value_ci(row, *keys)


def _compact_viktor_workflow(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "sheet_row": row.get("sheet_row"),
        "category": _viktor_row_value(row, "Category", "__col_0") or "General",
        "task": _viktor_row_value(row, "Task", "Task Name", "__col_1") or "Untitled Workflow",
        "what_it_does": _viktor_row_value(row, "What it does", "Purpose", "__col_2"),
        "requirements": _viktor_row_value(row, "Requirements", "__col_3"),
        "input_value": _viktor_row_value(row, "Input Value", "__col_4"),
        "custom_changes": _viktor_row_value(row, "Custom changes", "__col_5"),
        "run_it": _viktor_row_value(row, "Run it", "__col_6"),
        "status": _viktor_row_value(row, "Status", "__col_7") or "Ready",
        "output_report": _viktor_row_value(row, "Output document / report", "__col_8"),
        "result_link": _viktor_row_value(row, "What changed / result link", "__col_9"),
    }


def _compact_viktor_history(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "sheet_row": row.get("sheet_row"),
        "requested_at": _viktor_row_value(row, "Requested at", "__col_0"),
        "task": _viktor_row_value(row, "Task", "__col_1") or "Unnamed Task",
        "requested_by": _viktor_row_value(row, "Requested by", "__col_2") or "User",
        "status": _viktor_row_value(row, "Status", "__col_3") or "Logged",
        "result_link": _viktor_row_value(row, "Result / output link", "__col_4"),
        "notes": _viktor_row_value(row, "Notes", "__col_5"),
    }


def _compact_viktor_prompt(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "sheet_row": row.get("sheet_row"),
        "request_id": _viktor_row_value(row, "Request ID", "__col_0"),
        "task_goal": _viktor_row_value(row, "Task / Goal", "__col_1"),
        "detailed_prompt": _viktor_row_value(row, "Detailed prompt / instructions", "__col_2"),
        "links_files": _viktor_row_value(row, "Links / files", "__col_3"),
        "requested_by": _viktor_row_value(row, "Requested by", "__col_4"),
        "run_request": _viktor_row_value(row, "Run request", "__col_5"),
        "status": _viktor_row_value(row, "Status", "__col_6"),
        "clarification": _viktor_row_value(row, "Clarification / approval needed", "__col_7"),
        "quick_run_name": _viktor_row_value(row, "Quick Run name", "__col_9"),
        "output_link": _viktor_row_value(row, "Output link", "__col_13"),
        "result_notes": _viktor_row_value(row, "Result / notes", "__col_14"),
    }


def _viktor_logs_snapshot(question: str = "", tracker: SourceTracker | None = None) -> dict[str, Any]:
    terms = _extract_order_lookup_terms(question) or _extract_search_terms(question)
    try:
        workflow_rows, dashboard_url = _read_viktor_logs_tab("Dashboard")
        workflows = [
            _compact_viktor_workflow(row)
            for row in workflow_rows
            if _viktor_row_value(row, "Category", "__col_0") or _viktor_row_value(row, "Task", "Task Name", "__col_1") or _viktor_row_value(row, "What it does", "Purpose", "__col_2")
        ]
        workflows = [row for row in workflows if not (row.get("category", "").lower() == "category" and row.get("task", "").lower() == "task")]

        history_rows: list[dict[str, Any]] = []
        prompt_rows: list[dict[str, Any]] = []
        errors: dict[str, str] = {}
        try:
            history_raw, _history_url = _read_viktor_logs_tab("Run History")
            history_rows = [_compact_viktor_history(row) for row in history_raw]
            history_rows = [row for row in history_rows if row.get("requested_at") or row.get("task") or row.get("status")]
        except Exception as exc:
            errors["run_history"] = str(exc)
        try:
            prompt_raw, _prompt_url = _read_viktor_logs_tab("New Task Requests")
            prompt_rows = [_compact_viktor_prompt(row) for row in prompt_raw]
            prompt_rows = [row for row in prompt_rows if row.get("request_id") or row.get("task_goal") or row.get("detailed_prompt") or row.get("requested_by")]
        except Exception as exc:
            errors["new_task_requests"] = str(exc)

        def _counts(rows: list[dict[str, Any]], key: str) -> dict[str, int]:
            counts: dict[str, int] = {}
            for row in rows:
                label = str(row.get(key) or "Unknown").strip() or "Unknown"
                counts[label] = counts.get(label, 0) + 1
            return dict(sorted(counts.items(), key=lambda item: item[1], reverse=True)[:12])

        query_tokens = [str(term).lower().lstrip("#") for term in terms if term]
        def _matches(row: dict[str, Any]) -> bool:
            if not query_tokens:
                return False
            blob = json.dumps(row, ensure_ascii=False, default=str).lower()
            return any(token in blob for token in query_tokens)

        if tracker:
            tracker.add(section="Viktor Logs", section_key="viktor_logs", source="Viktor Logs Google Sheet: Dashboard")
            if history_rows:
                tracker.add(section="Viktor Logs", section_key="viktor_logs", source="Viktor Logs Google Sheet: Run History")
            if prompt_rows:
                tracker.add(section="Viktor Logs", section_key="viktor_logs", source="Viktor Logs Google Sheet: New Task Requests")

        return {
            "available": True,
            "source_url": dashboard_url,
            "errors": errors,
            "counts": {
                "workflows": len(workflows),
                "run_history": len(history_rows),
                "prompt_history": len(prompt_rows),
                "blocked": sum(1 for row in workflows if str(row.get("status") or "").lower() == "blocked"),
                "ready": sum(1 for row in workflows if str(row.get("status") or "").lower() == "ready"),
                "complete": sum(1 for row in workflows if str(row.get("status") or "").lower() in {"complete", "completed"}),
            },
            "status_counts": _counts(workflows, "status"),
            "category_counts": _counts(workflows, "category"),
            "matched_workflows": [row for row in workflows if _matches(row)][:12],
            "matched_run_history": [row for row in history_rows if _matches(row)][:12],
            "matched_prompt_history": [row for row in prompt_rows if _matches(row)][:12],
            "blocked_workflows": [row for row in workflows if str(row.get("status") or "").lower() == "blocked"][:12],
            "ready_workflows": [row for row in workflows if str(row.get("status") or "").lower() == "ready"][:12],
            "recent_run_history": history_rows[:12],
            "recent_prompt_history": prompt_rows[:12],
            "top_workflows": workflows[:15],
        }
    except Exception as exc:
        return {"available": False, "error": str(exc)}


def _history_mentions_viktor_logs(history: list[dict[str, Any]] | None) -> bool:
    for item in reversed(history or []):
        if not isinstance(item, dict):
            continue
        content = str(item.get("content") or "")
        if _is_viktor_logs_question(content) or "Viktor Logs" in content:
            return True
    return False


def _format_viktor_workflow(row: dict[str, Any]) -> str:
    bits = [
        str(row.get("category") or "General"),
        str(row.get("task") or "Untitled Workflow"),
        f"Status {row.get('status') or 'Ready'}",
    ]
    if row.get("input_value"):
        bits.append(f"Input {row.get('input_value')}")
    if row.get("output_report"):
        bits.append(str(row.get("output_report"))[:120])
    return " | ".join(bits)

def _is_dropship_checker_question(question: str) -> bool:
    lowered = (question or "").lower()
    keywords = (
        "dropship",
        "drop ship",
        "drop-ship",
        "dropship checker",
        "supplier status",
        "vendor fulfillment",
        "vendor assigned",
        "wdo status",
        "wdo inventory",
        "tdo sku",
    )
    return any(keyword in lowered for keyword in keywords)


def _read_dropship_checker_tab(tab_name: str) -> tuple[list[dict[str, Any]], str]:
    from routes.merchandising.template_sheet import _resolve_named_sheet, _sheet_columns, _sheet_rows
    from services.sheets import read_sheet

    config, spreadsheet_id, gid, sheet_name = _resolve_named_sheet("dropship_checker", tab_name)
    raw_data = read_sheet(spreadsheet_id, f"'{sheet_name}'!{config.range_name}")
    columns = _sheet_columns(raw_data or [])
    rows = _sheet_rows(raw_data or [], columns)
    source_url = f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit?gid={gid}#gid={gid}"
    return rows, source_url


def _row_value_ci(row: dict[str, Any], *keys: str) -> str:
    if not row:
        return ""
    direct = {str(k).strip().lower(): v for k, v in row.items()}
    for key in keys:
        value = direct.get(str(key).strip().lower())
        if value not in (None, ""):
            return str(value).strip()
    return ""


def _dropship_search_blob(row: dict[str, Any]) -> str:
    return " ".join(str(value or "") for key, value in row.items() if not str(key).startswith("__col_")).upper()


def _dropship_term_matches(row: dict[str, Any], terms: list[str]) -> bool:
    if not terms:
        return False
    blob = _dropship_search_blob(row)
    compact_blob = blob.replace("#", "").replace(" ", "")
    for term in terms:
        clean = str(term or "").strip().upper().lstrip("#")
        if not clean:
            continue
        if clean in blob or clean in compact_blob:
            return True
    return False


def _dropship_checker_snapshot(question: str = "", tracker: SourceTracker | None = None) -> dict[str, Any]:
    terms = _extract_order_lookup_terms(question) or _extract_search_terms(question)
    try:
        main_rows, main_url = _read_dropship_checker_tab("Sheet1")
        detail_rows: list[dict[str, Any]] = []
        detail_url = ""
        detail_error = ""
        try:
            detail_rows, detail_url = _read_dropship_checker_tab("Sheet2")
        except Exception as exc:
            detail_error = str(exc)
        if tracker:
            tracker.add(section="Dropship Checker", section_key="dropship_checker", source="Dropship Checker Google Sheet: Sheet1")
            if detail_rows:
                tracker.add(section="Dropship Checker", section_key="dropship_checker", source="Dropship Checker Google Sheet: Sheet2")

        def _status_counts(rows: list[dict[str, Any]], key: str) -> dict[str, int]:
            counts: dict[str, int] = {}
            for row in rows:
                label = _row_value_ci(row, key) or "Unknown"
                counts[label] = counts.get(label, 0) + 1
            return dict(sorted(counts.items(), key=lambda item: item[1], reverse=True)[:12])

        matched_orders = [row for row in main_rows if _dropship_term_matches(row, terms)]
        matched_details = [row for row in detail_rows if _dropship_term_matches(row, terms)]
        return {
            "available": True,
            "sheet1_url": main_url,
            "sheet2_url": detail_url,
            "sheet2_error": detail_error,
            "order_row_count": len(main_rows),
            "detail_row_count": len(detail_rows),
            "search_terms": terms,
            "wdo_status_counts": _status_counts(main_rows, "WDO STATUS"),
            "matched_order_rows": matched_orders[:10],
            "matched_detail_rows": matched_details[:20],
            "recent_order_rows": main_rows[:12],
            "note": "Sheet1 has one row per Dropship Checker order; Sheet2 has line-item detail. A row in this sheet means the order is tracked by Dropship Checker.",
        }
    except Exception as exc:
        return {"available": False, "error": str(exc), "matched_order_rows": [], "matched_detail_rows": []}


def _history_mentions_dropship_checker(history: list[dict[str, Any]] | None) -> bool:
    for item in reversed(history or []):
        if not isinstance(item, dict):
            continue
        content = str(item.get("content") or "")
        if _is_dropship_checker_question(content) or "Dropship Checker" in content:
            return True
    return False


def _format_dropship_row(row: dict[str, Any]) -> str:
    order_no = (_row_value_ci(row, 'TDO ORDER', 'Order', 'Order #') or '-').lstrip('#')
    order_label = f"#{order_no}" if order_no != '-' else '-'
    return (
        f"{order_label} | "
        f"{_row_value_ci(row, 'ITEM', 'Item') or '-'} | "
        f"{_row_value_ci(row, 'VARIANT', 'Variant') or '-'} | "
        f"Qty {_row_value_ci(row, 'QTY', 'Qty') or '-'} | "
        f"SKU {_row_value_ci(row, 'TDO SKU', 'SKU') or '-'} | "
        f"WDO status {_row_value_ci(row, 'WDO STATUS') or '-'}"
    )


def _format_dropship_order_detail(order_no: str, order_rows: list[dict[str, Any]], detail_rows: list[dict[str, Any]]) -> str:
    first = order_rows[0] if order_rows else (detail_rows[0] if detail_rows else {})
    clean_order = (order_no or _row_value_ci(first, "TDO ORDER", "Order", "Order #") or "-").lstrip("#")
    lines = [
        f"Dropship Checker detail for #{clean_order}:",
        "- Dropship Checker match: Yes" if first else "- Dropship Checker match: No",
        f"- Run date (PT): {_row_value_ci(first, 'RUN DATE (PT)', 'Run Date') or '-'}",
        f"- Order date (PT): {_row_value_ci(first, 'ORDER DATE (PT)', 'Order Date') or '-'}",
        f"- WDO status: {_row_value_ci(first, 'WDO STATUS') or '-'}",
        f"- WDO inventory: {_row_value_ci(first, 'WDO INVENTORY') or '-'}",
    ]
    link = _row_value_ci(first, "TDO ORDER LINK", "Order Link", "Link")
    if link:
        lines.append(f"- TDO order link: {link}")

    rows = order_rows or detail_rows
    if rows:
        lines.append("\nLine items:")
        for row in rows[:12]:
            lines.append(f"- {_format_dropship_row(row)}")
    if detail_rows and order_rows:
        extra = [row for row in detail_rows if row not in order_rows]
        if extra:
            lines.append("\nDetail sheet matches:")
            for row in extra[:8]:
                lines.append(f"- {_format_dropship_row(row)}")
    return "\n".join(lines)

def _customer_service_snapshot(question: str, tracker: SourceTracker | None = None) -> dict[str, Any]:
    lowered = (question or "").lower()
    days = 90
    for value in (7, 14, 30, 60, 90, 180, 365):
        if re.search(rf"\b{value}\s*(?:day|days|d)\b", lowered):
            days = value
            break
    since = (datetime.now(timezone.utc) - timedelta(days=days)).date().isoformat()
    out: dict[str, Any] = {"available": False, "window_days": days}
    try:
        with _connect(settings.DB_PATH) as conn:
            kpis = conn.execute(
                """
                SELECT COUNT(*) AS total_tickets,
                       SUM(CASE WHEN status IN (4,5) THEN 1 ELSE 0 END) AS solved_tickets,
                       SUM(CASE WHEN status IN (2,3,6,7) THEN 1 ELSE 0 END) AS open_tickets,
                       AVG(first_response_secs) AS avg_first_response_secs,
                       AVG(resolution_secs) AS avg_resolution_secs,
                       SUM(CASE WHEN escalated = 1 THEN 1 ELSE 0 END) AS escalated_tickets,
                       SUM(CASE WHEN csat_rating >= 100 THEN 1 ELSE 0 END) AS csat_positive,
                       COUNT(csat_rating) AS csat_rated
                  FROM freshdesk_tickets
                 WHERE created_at >= ?
                """,
                (since,),
            ).fetchone()
            if tracker:
                tracker.add_db_table("customer_service", conn, "freshdesk_tickets")
            k = _row_dict(kpis) if kpis else {}
            rated = k.get("csat_rated") or 0
            out = {
                "available": True,
                "window_days": days,
                "kpis": {
                    "total_tickets": k.get("total_tickets") or 0,
                    "solved_tickets": k.get("solved_tickets") or 0,
                    "open_tickets": k.get("open_tickets") or 0,
                    "avg_first_response_secs": int(k["avg_first_response_secs"]) if k.get("avg_first_response_secs") else None,
                    "avg_resolution_secs": int(k["avg_resolution_secs"]) if k.get("avg_resolution_secs") else None,
                    "escalated_tickets": k.get("escalated_tickets") or 0,
                    "csat_score": round((k.get("csat_positive") or 0) / rated * 100, 1) if rated else None,
                    "csat_sample_size": rated,
                },
                "unclassified_tickets": _safe_scalar(conn, "SELECT COUNT(*) FROM freshdesk_tickets WHERE created_at >= ? AND COALESCE(category, '') = ''", (since,), tracker=tracker, section_key="customer_service"),
                "common_issues": _safe_rows(
                    conn,
                    """
                    SELECT COALESCE(category, 'Uncategorized') AS category, COUNT(*) AS count
                      FROM freshdesk_tickets
                     WHERE created_at >= ?
                       AND COALESCE(category, '') NOT IN ('', 'Customer Service')
                     GROUP BY COALESCE(category, 'Uncategorized')
                     ORDER BY count DESC
                     LIMIT 12
                    """,
                    (since,),
                    limit=12,
                    tracker=tracker,
                    section_key="customer_service",
                ),
                "priority_breakdown": _safe_rows(
                    conn,
                    """
                    SELECT COALESCE(priority_label, 'Unknown') AS priority, COUNT(*) AS count
                      FROM freshdesk_tickets
                     WHERE created_at >= ?
                     GROUP BY COALESCE(priority_label, 'Unknown')
                     ORDER BY count DESC
                     LIMIT 8
                    """,
                    (since,),
                    limit=8,
                    tracker=tracker,
                    section_key="customer_service",
                ),
                "daily_trend": _safe_rows(
                    conn,
                    """
                    SELECT substr(created_at,1,10) AS date,
                           COUNT(*) AS opened,
                           SUM(CASE WHEN status IN (4,5) THEN 1 ELSE 0 END) AS resolved
                      FROM freshdesk_tickets
                     WHERE created_at >= ?
                     GROUP BY date
                     ORDER BY date DESC
                     LIMIT 14
                    """,
                    (since,),
                    limit=14,
                    tracker=tracker,
                    section_key="customer_service",
                ),
                "most_escalated": _safe_rows(
                    conn,
                    """
                    SELECT COALESCE(category, 'Uncategorized') AS category,
                           SUM(CASE WHEN escalated=1 THEN 1 ELSE 0 END) AS escalated,
                           COUNT(*) AS total
                      FROM freshdesk_tickets
                     WHERE created_at >= ?
                       AND COALESCE(category, '') NOT IN ('', 'Customer Service')
                     GROUP BY COALESCE(category, 'Uncategorized')
                    HAVING escalated > 0
                     ORDER BY escalated DESC
                     LIMIT 10
                    """,
                    (since,),
                    limit=10,
                    tracker=tracker,
                    section_key="customer_service",
                ),
                "recent_tickets": _safe_rows(
                    conn,
                    """
                    SELECT id, subject, status_label, priority_label, category,
                           agent_name, created_at, resolved_at, first_response_secs,
                           resolution_secs, escalated
                      FROM freshdesk_tickets
                     WHERE created_at >= ?
                     ORDER BY created_at DESC
                     LIMIT 10
                    """,
                    (since,),
                    limit=10,
                    tracker=tracker,
                    section_key="customer_service",
                ),
                "repeat_questions": [
                    {
                        "question": item.get("question"),
                        "answer": item.get("answer"),
                        "frequency": item.get("frequency"),
                    }
                    for row in _safe_rows(
                        conn,
                        """
                        SELECT window_days, generated_at, payload
                          FROM cs_ai_insights
                         WHERE window_days < -5000
                         ORDER BY generated_at DESC
                         LIMIT 1
                        """,
                        limit=1,
                        tracker=tracker,
                        section_key="customer_service",
                    )
                    for item in (json.loads(row.get("payload") or "[]") if isinstance(row.get("payload"), str) else [])
                    if isinstance(item, dict)
                ],
                "cached_ai_insights": _safe_rows(
                    conn,
                    """
                    SELECT window_days, generated_at
                      FROM cs_ai_insights
                     WHERE window_days IN (?, -1, -2, ?)
                        OR window_days < -5000
                     ORDER BY generated_at DESC
                     LIMIT 4
                    """,
                    (days, -5000 - days),
                    limit=4,
                    tracker=tracker,
                    section_key="customer_service",
                ),
                "note": "Use common_issues for classified top issue rankings. unclassified_tickets is the raw Freshdesk volume without a category and should not be treated as an issue type. Use recent_tickets for examples and cached_ai_insights for repeated questions/pain-point summaries when present.",
            }
    except Exception as exc:
        out = {"available": False, "window_days": days, "error": str(exc)}
    return out

def _is_missed_calls_question(question: str) -> bool:
    lowered = (question or "").lower()
    keywords = (
        "missed call", "missed calls", "calls missed", "mised calls", "mised calss",
        "missed calss", "called back", "call back", "return time", "phone call",
        "phone calls", "calls received", "answered calls", "answer rate", "missed rate",
    )
    return any(keyword in lowered for keyword in keywords)


def _missed_calls_snapshot(tracker: SourceTracker | None = None) -> dict[str, Any]:
    try:
        from routes.missed_calls import _fetch

        payload = _fetch(refresh=False)
        if tracker:
            tracker.add(section="Missed Calls", section_key="missed_calls", source="Missed Calls sheet")
        daily = payload.get("daily") or []
        return {
            "available": True,
            "title": payload.get("title") or "Missed Calls",
            "coverage": payload.get("coverage") or {},
            "fetched_at": payload.get("fetched_at"),
            "cached": payload.get("cached"),
            "totals": payload.get("totals") or {},
            "highlights": payload.get("highlights") or {},
            "summary": payload.get("summary") or [],
            "daily": daily[-14:] if len(daily) > 14 else daily,
            "notes": payload.get("notes") or "",
            "note": "Use this for Missed Calls tab questions: calls received, answered, missed, called back, missed rate, return rate, average return time, busiest day, and worst missed-call day.",
        }
    except Exception as exc:
        return {"available": False, "error": str(exc)}
def _is_chargeback_risk_question(question: str) -> bool:
    lowered = (question or "").lower()
    keywords = (
        "chargeback", "chargebacks", "risk case", "risk cases", "cases in queue",
        "review now", "contact today", "no order matched", "matched order",
        "unassigned", "critical case", "critical cases", "chargeback risk",
    )
    return any(keyword in lowered for keyword in keywords)


def _chargeback_risk_snapshot(tracker: SourceTracker | None = None) -> dict[str, Any]:
    try:
        from routes.chargeback_risk import _fetch

        payload = _fetch(refresh=False)
        cases = payload.get("cases") or []
        if tracker:
            tracker.add(
                section="Chargeback Risk",
                section_key="chargeback_risk",
                source="Chargeback Risk Auditor sheet",
            )

        def _assignment_label(case: dict[str, Any]) -> str:
            assignment = case.get("assignment") if isinstance(case.get("assignment"), dict) else None
            if assignment:
                return assignment.get("assignee_name") or assignment.get("assignee_email") or "Assigned"
            return "Unassigned"

        review_now = [case for case in cases if str(case.get("next_step") or "").lower() == "review now"]
        contact_today = [case for case in cases if "contact" in str(case.get("next_step") or "").lower()]
        no_order_matched = [case for case in cases if not case.get("order_resolved")]
        top_cases = sorted(cases, key=lambda c: (int(c.get("priority_rank") or 9), str(c.get("date") or "")), reverse=False)[:12]

        return {
            "available": True,
            "title": payload.get("title") or "Chargeback Risk",
            "store": payload.get("store"),
            "fetched_at": payload.get("fetched_at"),
            "cached": payload.get("cached"),
            "totals": payload.get("totals") or {},
            "priority_breakdown": payload.get("facets", {}).get("priorities") or [],
            "next_step_breakdown": payload.get("facets", {}).get("next_steps") or [],
            "counts": {
                "cases_in_queue": len(cases),
                "review_now": len(review_now),
                "contact_today": len(contact_today),
                "no_order_matched": len(no_order_matched),
                "unassigned": sum(1 for case in cases if _assignment_label(case) == "Unassigned"),
            },
            "top_cases": [
                {
                    "date": case.get("date"),
                    "order_number": case.get("order_number"),
                    "ticket_id": case.get("ticket_id"),
                    "issue": case.get("issue"),
                    "priority": case.get("priority"),
                    "next_step": case.get("next_step"),
                    "handled_by": _assignment_label(case),
                    "order_resolved": case.get("order_resolved"),
                }
                for case in top_cases
            ],
            "note": "Use this for Chargeback Risk tab questions: queue count, review now, contact today, unmatched orders, priority, owner, and next-step summaries.",
        }
    except Exception as exc:
        return {"available": False, "error": str(exc)}

def _is_risky_orders_question(question: str) -> bool:
    lowered = (question or "").lower()
    keywords = (
        "risky order", "risky orders", "risky-orders", "risk order", "risk orders",
        "riskey", "flagged order", "flagged orders", "pending review",
        "review status", "reviewer notes", "warning signs", "why flagged",
    )
    return any(keyword in lowered for keyword in keywords)


def _risky_orders_snapshot(tracker: SourceTracker | None = None) -> dict[str, Any]:
    try:
        from routes.risky_orders import _read_sheet

        payload = _read_sheet(force_refresh=False)
        rows = payload.get("rows") or []
        if tracker:
            tracker.add(
                section="Risky Orders",
                section_key="risky_orders",
                source="RISKEY sheet",
            )

        def _money(value: Any) -> float:
            try:
                return float(re.sub(r"[^0-9.\-]", "", str(value or "")) or 0)
            except Exception:
                return 0.0

        def _risk_rank(row: dict[str, Any]) -> int:
            risk = str(row.get("risk_level") or "").lower()
            if risk in {"critical", "high"}:
                return 0
            if risk == "medium":
                return 1
            if risk == "low":
                return 2
            return 3

        pending_rows = [
            row for row in rows
            if "pending" in str(row.get("review_status") or "").lower()
            or not str(row.get("review_status") or "").strip()
        ]
        high_rows = [
            row for row in rows
            if str(row.get("risk_level") or "").lower() in {"critical", "high"}
        ]
        top_rows = sorted(
            rows,
            key=lambda row: (_risk_rank(row), -_money(row.get("order_value")), str(row.get("date_flagged") or "")),
        )[:15]

        return {
            "available": True,
            "title": "Risky Orders",
            "sheet_url": payload.get("sheet_url"),
            "fetched_at": payload.get("fetched_at"),
            "summary": payload.get("summary") or {},
            "counts": {
                "flagged_orders": len(rows),
                "pending_review": len(pending_rows),
                "high_risk": len(high_rows),
                "order_value": sum(_money(row.get("order_value")) for row in rows),
            },
            "risk_counts": (payload.get("summary") or {}).get("risk_counts") or {},
            "status_counts": (payload.get("summary") or {}).get("status_counts") or {},
            "top_orders": [
                {
                    "date_flagged": row.get("date_flagged"),
                    "order_number": row.get("order_number"),
                    "customer": row.get("customer"),
                    "risk_level": row.get("risk_level"),
                    "why_flagged": row.get("why_flagged"),
                    "warning_signs": row.get("warning_signs"),
                    "review_items": row.get("review_items"),
                    "order_value": row.get("order_value"),
                    "review_status": row.get("review_status"),
                    "reviewer_notes": row.get("reviewer_notes"),
                    "resolution_date": row.get("resolution_date"),
                }
                for row in top_rows
            ],
            "note": "Use this for Risky Orders questions: flagged order count, pending review, high-risk orders, risk/status breakdowns, warning signs, review items, reviewer notes, and examples by order/customer.",
        }
    except Exception as exc:
        return {"available": False, "error": str(exc)}


def _is_preorder_dashboard_question(question: str) -> bool:
    lowered = (question or "").lower()
    keywords = (
        "preorder", "pre-order", "pre order", "preorder dashboard", "pre-order dashboard",
        "preorder tracker", "pre-order tracker", "china status", "warehouse status",
        "shipstation status", "carol preorder", "carol pending", "ready to ship",
        "shipped from factory", "backordered", "backorder",
    )
    return any(keyword in lowered for keyword in keywords)


def _preorder_dashboard_snapshot(tracker: SourceTracker | None = None) -> dict[str, Any]:
    try:
        from routes.preorder_dashboard import get_preorder_data

        payload = get_preorder_data(sheet_url=None)
        orders = payload.get("orders") or []
        if tracker:
            tracker.add(
                section="Pre-Order Dashboard",
                section_key="preorder_dashboard",
                source="Pre-Order Tracker sheet",
            )

        def _interesting(order: dict[str, Any]) -> tuple[int, str]:
            status = " ".join(
                str(order.get(key) or "").lower()
                for key in ("overall_status", "china_status", "warehouse_status", "shipstation_status", "carol_pending")
            )
            if "delayed" in status or "exception" in status or "backorder" in status:
                return (0, str(order.get("order_date") or ""))
            if "ready" in status or "not received" in status or "unfulfilled" in status:
                return (1, str(order.get("order_date") or ""))
            return (2, str(order.get("order_date") or ""))

        top_orders = sorted(orders, key=_interesting)[:15]
        delayed_orders = [
            order for order in orders
            if "delayed" in str(order.get("overall_status") or "").lower()
            or "delayed" in str(order.get("china_status") or "").lower()
            or "exception" in str(order.get("shipstation_status") or "").lower()
            or "backorder" in str(order.get("warehouse_status") or "").lower()
        ]

        return {
            "available": True,
            "title": "Pre-Order Dashboard",
            "sheet_url": payload.get("sheet_url"),
            "summary": payload.get("summary") or {},
            "pipelines": payload.get("pipelines") or {},
            "counts": {
                "total_orders": len(orders),
                "delayed_or_exception": len(delayed_orders),
            },
            "top_orders": [
                {
                    "order_id": order.get("order_id"),
                    "customer": order.get("customer"),
                    "order_type": order.get("order_type"),
                    "order_date": order.get("order_date"),
                    "qty": order.get("qty"),
                    "china_status": order.get("china_status"),
                    "china_ship_date": order.get("china_ship_date"),
                    "warehouse_status": order.get("warehouse_status"),
                    "carol_preorder": order.get("carol_preorder"),
                    "carol_pending": order.get("carol_pending"),
                    "shipstation_status": order.get("shipstation_status"),
                    "tracking_number": order.get("tracking_number"),
                    "overall_status": order.get("overall_status"),
                    "notes": order.get("notes"),
                }
                for order in top_orders
            ],
            "note": "Use this for Pre-Order Dashboard questions: total/open/pending/ready/delayed/completed orders, China/Warehouse/Carol/ShipStation pipeline status, delayed or exception orders, order IDs, customers, quantities, tracking, and notes.",
        }
    except Exception as exc:
        return {"available": False, "error": str(exc)}
def _is_shipstation_exceptions_question(question: str) -> bool:
    lowered = (question or "").lower()
    keywords = (
        "shipstation exception", "shipstation exceptions", "shipping exception", "shipping exceptions",
        "carrier stall", "carrier stalls", "label stall", "label stalls", "stockout", "stockouts",
        "p1 needs action", "p1 exception", "p1 exceptions", "exception queue", "shipstation queue",
    )
    return any(keyword in lowered for keyword in keywords)


def _shipstation_exceptions_snapshot(tracker: SourceTracker | None = None) -> dict[str, Any]:
    try:
        from services.warehouse.shipstation_exceptions_service import get_exceptions

        payload = get_exceptions()
        orders = payload.get("orders") or []
        if tracker:
            tracker.add(
                section="ShipStation Exceptions",
                section_key="shipstation_exceptions",
                source="ShipStation Exceptions sheet",
            )

        def _issue_count_contains(term: str) -> int:
            return sum(1 for order in orders if term in str(order.get("issue_type") or "").lower())

        top_orders = sorted(
            orders,
            key=lambda order: (
                str(order.get("priority") or "") != "P1",
                -float(order.get("age_hours") or 0),
            ),
        )[:20]
        summary = payload.get("summary") or {}
        return {
            "available": True,
            "title": "ShipStation Exceptions",
            "sheet_url": payload.get("sheet_url"),
            "summary": summary,
            "counts": {
                "total": len(orders),
                "p1_needs_action": summary.get("p1", 0),
                "stockouts": _issue_count_contains("stockout"),
                "carrier_or_label_stalls": _issue_count_contains("carrier") + _issue_count_contains("label"),
                "unassigned": summary.get("unassigned", 0),
            },
            "by_priority": summary.get("by_priority") or {},
            "by_store": summary.get("by_store") or {},
            "by_status": summary.get("by_status") or {},
            "by_issue_type": summary.get("by_issue_type") or {},
            "by_assignee": summary.get("by_assignee") or {},
            "by_stage": summary.get("by_stage") or {},
            "last_updated": summary.get("last_updated"),
            "top_exceptions": [
                {
                    "priority": order.get("priority"),
                    "store": order.get("store"),
                    "order_number": order.get("order_number"),
                    "status": order.get("status"),
                    "issue_type": order.get("issue_type"),
                    "time_pending": order.get("time_pending"),
                    "root_cause": order.get("root_cause"),
                    "suggested_action": order.get("suggested_action"),
                    "assignee": order.get("assignee"),
                    "stage": order.get("stage"),
                    "due_date": order.get("due_date"),
                    "note": order.get("note"),
                }
                for order in top_orders
            ],
            "note": "Use this for ShipStation Exceptions questions: P1 needs action, stockouts, carrier/label stalls, unassigned exceptions, owners, stages/statuses, time pending, root causes, suggested actions, and specific exception order lookups.",
        }
    except Exception as exc:
        return {"available": False, "error": str(exc)}
def _is_reviews_dashboard_question(question: str) -> bool:
    lowered = (question or "").lower()
    keywords = (
        "reviews dashboard", "review dashboard", "reviews summary", "review summary", "store reviews", "product reviews",
        "customer reviews", "review by store", "avg rating", "average rating",
        "low rated", "low-rated", "review comments", "review author", "review rating",
    )
    return any(keyword in lowered for keyword in keywords)
