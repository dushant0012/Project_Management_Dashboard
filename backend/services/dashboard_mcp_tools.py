from __future__ import annotations

import json
import math
import sqlite3
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from config import settings
from redis_cache import cache_delete_pattern
from services import task_directory
from services.ai_assistant_provenance import sections_from_provenance
from services.viktor_assistant import _create_ai_task, _format_master_product_row, _format_master_product_variant, _format_product_inventory_answer, _format_return_analysis_row, _format_return_reason, _format_return_style, _is_product_variant_question, _klaviyo_native_answer, _klaviyo_snapshot, _master_product_snapshot, _returns_snapshot, ask_viktor, build_dashboard_context_with_provenance


TOOL_NAME_DASHBOARD_CONTEXT = "dashboard_context"
TOOL_NAME_SEARCH_PRODUCTS = "search_products"
TOOL_NAME_CUSTOMER_DATA = "customer_data"
TOOL_NAME_KLAVIYO_DATA = "klaviyo_data"
TOOL_NAME_CUSTOMER_SERVICE_DATA = "customer_service_data"
TOOL_NAME_MISSED_CALLS_DATA = "missed_calls_data"
TOOL_NAME_CHARGEBACK_RISK_DATA = "chargeback_risk_data"
TOOL_NAME_PRODUCTS_DATA = "products_data"
TOOL_NAME_PRODUCTS_DATA_BULK = "products_data_bulk"
TOOL_NAME_UPDATE_PRODUCT_COST = "update_product_cost"
TOOL_NAME_DROPSHIP_CHECKER_DATA = "dropship_checker_data"
TOOL_NAME_VIKTOR_LOGS_DATA = "viktor_logs_data"
TOOL_NAME_LISTING_MAINTENANCE_DATA = "listing_maintenance_data"
TOOL_NAME_VENDOR_COVERAGE_DATA = "vendor_coverage_data"
TOOL_NAME_ADS_DATA = "ads_data"
TOOL_NAME_SEO_DATA = "seo_data"
TOOL_NAME_CONTENT_DATA = "content_data"
TOOL_NAME_REVIEWS_DATA = "reviews_data"
TOOL_NAME_RETURNS_DATA = "returns_data"
TOOL_NAME_COLLECTION_DATA = "collection_data"
TOOL_NAME_SOCIAL_MEDIA_DATA = "social_media_data"
TOOL_NAME_STYLEHUB_DATA = "stylehub_data"
TOOL_NAME_SOP_DATA = "sop_data"
TOOL_NAME_SECURITY_AUDIT_DATA = "security_audit_data"
TOOL_NAME_CLONE_DETECTION_DATA = "clone_detection_data"
TOOL_NAME_SHIPPING_COST_CONTROL_DATA = "shipping_cost_control_data"
TOOL_NAME_SHIPSTATION_EXCEPTIONS_DATA = "shipstation_exceptions_data"
TOOL_NAME_PREORDER_DATA = "preorder_data"
TOOL_NAME_RISKY_ORDERS_DATA = "risky_orders_data"
TOOL_NAME_PRODUCT_FEED_AUDIT = "product_feed_audit"
TOOL_NAME_UPDATE_PRODUCT_FEED_AUDIT = "update_product_feed_audit"
TOOL_NAME_CREATE_TASK = "create_task"
TOOL_NAME_VIKTOR_ANSWER = "viktor_answer"

VIKTOR_NATIVE_TOOLS: dict[str, dict[str, str]] = {
    TOOL_NAME_VIKTOR_ANSWER: {
        "section": "Dashboard AI",
        "hint": "Return the final Dashboard AI answer for a general user question. For a read-only Product Cost question use products_data. For any Product Cost create, update, clear, or remove request use update_product_cost; never answer a cost mutation yourself.",
    },
    TOOL_NAME_PRODUCTS_DATA: {
        "section": "Products",
        "hint": "Read-only Products / Master Product query for up to 30 displayed styles. For requests beyond 30 styles, use products_data_bulk, which returns up to 5000 complete product rows per call with pagination. The update_product_cost field is an internal reference-only cost entered for our own reference. It is not a selling price, wholesale price, retail price, or a value for pricing calculations. When we ask about product cost, read the value from update_product_cost exactly as stored. Do not calculate, modify, or use it for any other purpose.",
    },
    TOOL_NAME_DROPSHIP_CHECKER_DATA: {
        "section": "Dropship Checker",
        "hint": "Dropship Checker query. Use for dropship order checks, vendor/order matching, WDO/TDO status, inventory, and dropship line items.",
    },
    TOOL_NAME_VIKTOR_LOGS_DATA: {
        "section": "Viktor Logs",
        "hint": "Viktor Logs query. Use for workflow dashboard, run history, prompt history, new task requests, blocked/ready/complete workflow status, and notes.",
    },
    TOOL_NAME_LISTING_MAINTENANCE_DATA: {
        "section": "Listing Maintenance",
        "hint": "Listing Maintenance query. Use for vendor list, OOS items, inventory update emails, listing manager overview, and missing/verified source checks.",
    },
    TOOL_NAME_VENDOR_COVERAGE_DATA: {
        "section": "Viktor Logs · Vendor Coverage",
        "hint": "Vendor Coverage query. Use for managed vendors, Freshdesk vendor attachments, parser status, listing work batches, content issues, Viktor execution, and Shopify baseline/final verification.",
    },
    TOOL_NAME_ADS_DATA: {
        "section": "Ads Department",
        "hint": "Ads Department query. Use for Meta ads, paid campaigns, spend, ROAS, revenue, clicks, CTR, CPC, campaign performance, and ad insights.",
    },
    TOOL_NAME_SEO_DATA: {
        "section": "SEO Dashboard",
        "hint": "SEO Dashboard query. Use for GSC technical audits, SEO issues, clicks, impressions, pages, search performance, and SEO health.",
    },
    TOOL_NAME_CONTENT_DATA: {
        "section": "Content Dashboard",
        "hint": "Content Dashboard query. Use for blogs, published content, drafts, content reviews, quotas, content tasks, and content performance.",
    },
    TOOL_NAME_REVIEWS_DATA: {
        "section": "Reviews Dashboard",
        "hint": "Reviews Dashboard query. Use for order review lookup, ratings, low-rated reviews, review summary, and customer review details.",
    },
    TOOL_NAME_RETURNS_DATA: {
        "section": "Returns",
        "hint": "Returns query. Use for Returns Dashboard, Redo Return, Manual Returns, Return Analysis, style return lookup, refund reason, return rate, and returned order details.",
    },
    TOOL_NAME_COLLECTION_DATA: {
        "section": "Collection",
        "hint": "Collection query. Use for Shopify collections, product counts, collection detail, GA4 views/ranking, Semrush views/ranking, and image alt status.",
    },
    TOOL_NAME_SOCIAL_MEDIA_DATA: {
        "section": "Social Media",
        "hint": "Social Media query. Use for Facebook/Instagram posts, reels, media gallery, likes, comments, shares, views, leads, and top posts.",
    },
    TOOL_NAME_STYLEHUB_DATA: {
        "section": "StyleHub",
        "hint": "StyleHub / Pic Bank query. Use for styles, media assets, editable asset names, types, vendors, created dates, custom columns, tagged assets, upload history, Shopify status, R2 storage usage, asset sources, and Canva-ready asset checks.",
    },
    TOOL_NAME_SOP_DATA: {
        "section": "SOP",
        "hint": "SOP query. Use for SOP dashboard tasks, all department tabs, daily tasks, owners, spot checkers, frequency, priority, today status, subtasks, and TDO Responsibility Tracker rows.",
    },
    TOOL_NAME_SECURITY_AUDIT_DATA: {
        "section": "Security",
        "hint": "Security & Audit query. Use for Shopify product logs, store activity feed, installed apps, app changes, audit events, and theme/app security checks.",
    },
    TOOL_NAME_CLONE_DETECTION_DATA: {
        "section": "Security",
        "hint": "Clone Detection query. Use for suspicious clone sites, likely clones, risk score, CAPTCHA protection, protected pages, and clone scan candidates.",
    },
    TOOL_NAME_SHIPPING_COST_CONTROL_DATA: {
        "section": "Shipping Cost Control",
        "hint": "Shipping Cost Control query. Use for accounting overview, invoice ledger, exception queue, carrier adjustments, UPS vs ShipStation variance, and shipping cost reconciliation.",
    },
    TOOL_NAME_SHIPSTATION_EXCEPTIONS_DATA: {
        "section": "ShipStation Exceptions",
        "hint": "ShipStation Exceptions query. Use for order shipment exceptions, ShipStation status, tracking issues, and exception details by order.",
    },
    TOOL_NAME_PREORDER_DATA: {
        "section": "Pre-Order Dashboard",
        "hint": "Pre-Order Dashboard query. Use for preorder tracker, preorder order lookup, ETA, vendor preorder status, and customer preorder checks.",
    },
    TOOL_NAME_RISKY_ORDERS_DATA: {
        "section": "Risky Orders",
        "hint": "Risky Orders query. Use for risky order summary, chargeback risk order checks, high-risk/critical cases, and fraud/risk review questions.",
    },
}


def _viktor_native_tool_schema(name: str, meta: dict[str, str]) -> dict[str, Any]:
    return {
        "name": name,
        "description": meta["hint"],
        "inputSchema": {
            "type": "object",
            "properties": {
                "question": {"type": "string", "description": "The exact user question to answer from this dashboard area."},
                "history": {
                    "type": "array",
                    "description": "Optional recent chat history for follow-up questions such as 'this style'.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "role": {"type": "string"},
                            "content": {"type": "string"},
                        },
                        "additionalProperties": True,
                    },
                },
                "created_by_id": {"type": "integer", "description": "Optional dashboard user id for task/user context. Defaults to 1."},
                "created_by_name": {"type": "string", "description": "Optional requester display name."},
                "created_by_email": {"type": "string", "description": "Optional requester email."},
            },
            "required": ["question"],
            "additionalProperties": False,
        },
    }


def _cost_multiplier(price: Any, cost: Any) -> str:
    try:
        price_value = float(price)
        cost_value = float(cost)
    except (TypeError, ValueError):
        return "-"
    return f"{price_value / cost_value:.1f} x" if price_value > 0 and cost_value > 0 else "-"


def _is_product_cost_question(question: str) -> bool:
    lowered = question.casefold()
    return "cost" in lowered and (
        any(term in lowered for term in ("product", "style", "sku", "retail", "wholesale"))
        or any(character.isdigit() for character in lowered)
    )


def _attach_product_costs(rows: list[dict[str, Any]]) -> bool:
    styles = {
        str(row.get("style") or "").strip().upper()
        for row in rows
        if str(row.get("style") or "").strip()
    }
    if not styles:
        return False
    placeholders = ",".join("?" for _ in styles)
    try:
        uri = Path(settings.DB_PATH).resolve().as_uri() + "?mode=ro"
        with closing(sqlite3.connect(uri, uri=True, timeout=10.0)) as conn:
            costs = {
                str(style or "").strip().upper(): cost
                for style, cost in conn.execute(
                    f"SELECT style_number, cost FROM product_costs WHERE UPPER(TRIM(style_number)) IN ({placeholders})",
                    tuple(styles),
                )
            }
    except sqlite3.Error:
        return False
    for row in rows:
        cost = costs.get(str(row.get("style") or "").strip().upper())
        row["cost"] = cost
        row["retail_x"] = _cost_multiplier(row.get("retail_value"), cost)
        row["wholesale_x"] = _cost_multiplier(row.get("wholesale_value"), cost)
    return True


def _products_data_bulk(args: dict[str, Any]) -> dict[str, Any]:
    from services.products_bulk_data import query_products

    payload = query_products(args)
    costs_available = _attach_product_costs(payload["products"])
    provenance = [{"section": "Products", "tool": TOOL_NAME_PRODUCTS_DATA_BULK,
                   "source": "backend/data.db:dashboard"}]
    if costs_available:
        provenance.append({"section": "Products", "tool": TOOL_NAME_PRODUCTS_DATA_BULK,
                           "source": "backend/app.db:product_costs"})
    payload.update({
        "tool": TOOL_NAME_PRODUCTS_DATA_BULK,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "section_hint": "Products",
        "costs_available": costs_available,
        "provenance": provenance,
    })
    # Return every requested row. No 30-row answer or 1,200-character preview cap.
    return _text_result(payload)


def _products_data(args: dict[str, Any]) -> dict[str, Any]:
    question = str(args.get("question") or "").strip()
    if not question:
        raise ValueError("question is required")
    history = args.get("history") if isinstance(args.get("history"), list) else []
    snapshot = _master_product_snapshot(question, history=history)
    provenance = [{"section": "Products", "tool": TOOL_NAME_PRODUCTS_DATA, "source": "backend/data.db:dashboard"}]
    if not snapshot.get("available"):
        answer = f"I could not load Products data: {snapshot.get('error') or 'unknown error'}"
    else:
        counts = snapshot.get("counts") or {}
        rows = snapshot.get("rows") or []
        costs_available = _attach_product_costs(rows)
        if costs_available:
            provenance.append({
                "section": "Products",
                "tool": TOOL_NAME_PRODUCTS_DATA,
                "source": "backend/app.db:product_costs",
            })
        pricing_intent = any(term in question.lower() for term in ("cost", "retail x", "wholesale x", "markup", "multiplier"))
        inventory_intent = any(term in question.lower() for term in ("inventory", "stock", "available units", "quantity on hand"))
        if _is_product_cost_question(question) and snapshot.get("style_terms"):
            requested_style = ", ".join(snapshot.get("style_terms") or [])
            row = rows[0] if rows and snapshot.get("exact_match") else None
            cost = row.get("cost") if row else None
            style = str(row.get("style") or requested_style) if row else requested_style
            if row is None:
                answer = f"No exact product style matched {requested_style}; no Product Cost was returned."
            elif not costs_available:
                answer = f"Product Cost for exact style {style} is currently unavailable."
            elif cost is None:
                answer = f"Product Cost for exact style {style} is not set in the Products Cost column."
            else:
                answer = f"Product Cost for exact style {style} is ${float(cost):,.2f}."
            product_cost = {
                "style": style,
                "cost": cost,
                "source": "backend/app.db:product_costs",
            }
            return _text_result({
                "generated_at": datetime.now(timezone.utc).isoformat(),
                "tool": TOOL_NAME_PRODUCTS_DATA,
                "section_hint": "Products",
                "question": question,
                "answer": answer,
                "sections": ["Products"],
                "provenance": provenance,
                "product_cost": product_cost,
                "context_preview": json.dumps({"product_cost": product_cost}, ensure_ascii=False, default=str),
                "native_answer": True,
            })
        if rows:
            inventory_source = str(rows[0].get("inventory_source") or "")
            inventory_source_label = {
                "variants": "backend/app.db:product_variants",
                "catalogue": "backend/data.db:products",
                "dashboard": "backend/data.db:dashboard",
            }.get(inventory_source, inventory_source or "inventory source unavailable")
            provenance.append({
                "section": "Products",
                "tool": TOOL_NAME_PRODUCTS_DATA,
                "source": inventory_source_label,
            })
        if inventory_intent and not pricing_intent and snapshot.get("style_terms") and rows:
            answer = _format_product_inventory_answer(rows[0], question)
            return _text_result({
                "generated_at": datetime.now(timezone.utc).isoformat(),
                "tool": TOOL_NAME_PRODUCTS_DATA,
                "section_hint": "Products",
                "question": question,
                "answer": answer,
                "sections": ["Products"],
                "provenance": provenance,
                "inventory": {
                    "style": rows[0].get("style"),
                    "quantity": rows[0].get("inventory"),
                    "store": rows[0].get("inventory_scope"),
                    "source": rows[0].get("inventory_source"),
                    "as_of": rows[0].get("inventory_as_of"),
                    "as_of_kind": rows[0].get("inventory_as_of_kind"),
                    "status": rows[0].get("inventory_status"),
                    "by_store": rows[0].get("inventory_by_store") or {},
                },
                "context_preview": json.dumps({"products": snapshot}, ensure_ascii=False, default=str)[:1200],
                "native_answer": True,
            })
        days = snapshot.get("days") or 60
        window_label = "12m" if days == 365 else f"{days}d"
        sold_label = "TDO sold" if snapshot.get("sold_scope") == "TDO" else "Total sold"
        sold_detail_label = "sold through TDO" if snapshot.get("sold_scope") == "TDO" else "sold"
        title = "Matched Master Product rows" if snapshot.get("style_terms") else "Top Master Product rows"
        result_label = "Matched products" if snapshot.get("style_terms") else "Ranked products"
        lines = [
            f"Products summary ({window_label} window):",
            f"- Catalog rows: {counts.get('catalog_rows', 0)}",
            f"- {result_label}: {counts.get('matched_products', 0)}",
            f"- Rows shown: {counts.get('rows_shown', 0)}",
            f"- {sold_label}: {counts.get('total_sold', 0)}",
            f"- Total returns: {counts.get('total_returns', 0)}",
            f"- Total inventory: {counts.get('total_inventory', 0)}",
            f"- With Google label: {counts.get('with_google_label', 0)}",
        ]
        if pricing_intent and not costs_available:
            lines.append("- Cost data is currently unavailable.")
        if rows:
            if snapshot.get("style_terms"):
                row = rows[0]
                lines.extend([
                    "\nInsights:",
                    f"- Style {row.get('style')} is found in Master Product with vendor {row.get('vendor') or '-'}." if snapshot.get("exact_match") else f"- No exact style match was found; showing the closest Master Product matches, starting with {row.get('style')}.",
                    f"- For the {window_label} window it shows {row.get('sold') or 0} {sold_detail_label}, {row.get('returns') or 0} returns, {row.get('views') or 0} views, and {row.get('inventory') or 0} units in inventory.",
                ])
            else:
                top = rows[0]
                lines.extend(["\nInsights:", f"- Top row in this view is style {top.get('style')} with {top.get('sold') or 0} {sold_detail_label} in the selected window."])
        elif snapshot.get("style_terms"):
            lines.extend(["\nInsights:", f"- No Master Product row matched {', '.join(snapshot.get('style_terms') or [])}."])
        if rows and not _is_product_variant_question(question):
            lines.append(f"\n{title}:")
            for row in rows[:30]:
                lines.append(f"- {_format_master_product_row(row)}")
        variants = snapshot.get("variants") or {}
        variant_rows = variants.get("rows") or []
        if _is_product_variant_question(question):
            variant_counts = variants.get("counts") or {}
            lines.append("\nVariant Tracker summary:")
            if variants.get("available"):
                lines.extend([
                    f"- Store: {variants.get('store') or 'TDO'}",
                    f"- Variants: {variant_counts.get('variants', 0)}",
                    f"- Colors: {variant_counts.get('colors', 0)}",
                    f"- Sizes: {variant_counts.get('sizes', 0)}",
                    f"- Sold: {variant_counts.get('sold', 0)}",
                    f"- Available: {variant_counts.get('available', 0)}",
                    f"- Sold source: {variants.get('sold_source') or '-'}",
                ])
            else:
                lines.append(f"- Status: No cached variants found for {', '.join(snapshot.get('style_terms') or []) or 'this style'}")
        if variant_rows:
            lines.append("\nVariant Tracker rows:")
            for row in variant_rows[:60]:
                lines.append(f"- {_format_master_product_variant(row)}")
        answer = "\n".join(lines)
    return _text_result({
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "tool": TOOL_NAME_PRODUCTS_DATA,
        "section_hint": "Products",
        "question": question,
        "answer": answer,
        "sections": ["Products"],
        "provenance": provenance,
        "context_preview": json.dumps({"products": snapshot}, ensure_ascii=False, default=str)[:1200],
        "native_answer": True,
    })


def _returns_data(args: dict[str, Any]) -> dict[str, Any]:
    question = str(args.get("question") or "").strip()
    if not question:
        raise ValueError("question is required")
    snapshot = _returns_snapshot(question)
    provenance = [{"section": "Returns", "tool": "native", "source": "Redo returns DB"}]
    if not snapshot.get("available"):
        answer = f"I could not load Returns data: {snapshot.get('error') or 'unknown error'}"
    else:
        counts = snapshot.get("counts") or {}
        date_range = snapshot.get("date_range") or {}
        lowered = question.lower()
        wants_analysis = any(term in lowered for term in (
            "return analysis", "refund cost", "total refunds", "total sales", "conversion rate",
            "page views", "pageviews", "fee kept", "gift card", "sales", "refunded",
        ))
        if wants_analysis and snapshot.get("analysis_totals"):
            totals = snapshot.get("analysis_totals") or {}
            if "return rate" in lowered:
                rows = snapshot.get("analysis_top_by_return_rate") or []
                title = "Return Analysis rows by return rate"
            elif "sales" in lowered:
                rows = snapshot.get("analysis_top_by_sales") or []
                title = "Return Analysis rows by sales"
            elif "returned" in lowered or "units returned" in lowered:
                rows = snapshot.get("analysis_top_by_returned") or []
                title = "Return Analysis rows by units returned"
            elif "refund" in lowered or "refunded" in lowered:
                rows = snapshot.get("analysis_top_by_refunded") or []
                title = "Return Analysis rows by refund cost"
            else:
                rows = snapshot.get("analysis_rows") or []
                title = "Return Analysis rows"
            lines = [
                "Return Analysis summary:",
                f"- Total refunds: {totals.get('total_refunds', 0)}",
                f"- Total page views: {totals.get('total_page_views', 0)}",
                f"- Total refund cost: ${float(totals.get('total_refund_cost') or 0):,.0f}",
                f"- Total sales: ${float(totals.get('total_sales') or 0):,.0f}",
                f"- Total units sold: {totals.get('total_units_sold', 0)}",
                f"- Units returned: {totals.get('units_returned', 0)}",
                "- Scope: Return Analysis Google Sheet aggregate, not the date-filtered Redo Returns DB.",
            ]
            if rows:
                lines.append(f"\n{title}:")
                for row in rows[:30]:
                    lines.append(f"- {_format_return_analysis_row(row)}")
            provenance.append({"section": "Returns", "tool": "native", "source": "Return Analysis Google Sheet"})
        else:
            if snapshot.get("matched_styles"):
                rows = snapshot.get("matched_styles") or []
                title = "Matched return styles"
                row_formatter = _format_return_style
            elif "reason" in lowered:
                rows = snapshot.get("top_reasons") or []
                title = "Top return reasons"
                row_formatter = _format_return_reason
            else:
                rows = snapshot.get("top_styles") or []
                title = "Top returned styles"
                row_formatter = _format_return_style
            rate = counts.get("return_rate")
            rate_label = f"{rate}%" if rate is not None else "Not available"
            lines = [
                f"Returns Dashboard summary ({date_range.get('days', 30)}d, {date_range.get('start') or '-'} to {date_range.get('end') or '-'}):",
                f"- Total returns: {counts.get('total_returns', 0)}",
                f"- Unique styles: {counts.get('unique_styles', 0)}",
                f"- Top style: {counts.get('top_style') or '-'}",
                f"- Top style returns: {counts.get('top_style_returns', 0)}",
                f"- Returned orders: {counts.get('returned_orders', 0)}",
                f"- Return rate: {rate_label}",
                "- Source: Redo returns DB date-filtered by return date.",
            ]
            if rows:
                lines.append(f"\n{title}:")
                for row in rows[:30]:
                    lines.append(f"- {row_formatter(row)}")
        answer = "\n".join(lines)
    return _text_result({
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "tool": TOOL_NAME_RETURNS_DATA,
        "section_hint": "Returns",
        "question": question,
        "answer": answer,
        "sections": ["Returns"],
        "provenance": provenance,
        "context_preview": json.dumps({"returns": snapshot}, ensure_ascii=False, default=str)[:1200],
        "native_answer": True,
    })
def _viktor_native_data(tool_name: str, args: dict[str, Any]) -> dict[str, Any]:
    question = str(args.get("question") or "").strip()
    if not question:
        raise ValueError("question is required")
    if tool_name == TOOL_NAME_VIKTOR_ANSWER and _is_product_cost_question(question):
        return _products_data(args)
    history = args.get("history") if isinstance(args.get("history"), list) else []
    user = {
        "id": int(args.get("created_by_id") or 1),
        "name": str(args.get("created_by_name") or "MCP").strip(),
        "email": str(args.get("created_by_email") or "mcp@dashboard.local").strip(),
        "role": "mcp",
    }
    # This wrapper is itself called by Viktor's canonical tool router. Skip a
    # second routing pass so native tools cannot recurse back into themselves.
    result = ask_viktor(question, history, user, _skip_tool_routing=True)
    return _text_result({
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "tool": tool_name,
        "section_hint": VIKTOR_NATIVE_TOOLS.get(tool_name, {}).get("section"),
        "question": question,
        "answer": result.get("answer"),
        "sections": result.get("sections") or [],
        "provenance": result.get("provenance") or [],
        "context_preview": result.get("context_preview"),
        "native_answer": bool((result.get("viktor") or {}).get("native_answer")),
    })


def _vendor_coverage_data(args: dict[str, Any]) -> dict[str, Any]:
    question = str(args.get("question") or "").strip()
    if not question:
        raise ValueError("question is required")
    from services.viktor import vendor_coverage

    overview = vendor_coverage.get_overview()
    lowered = question.casefold()
    candidates = [
        row for row in overview.get("vendors") or []
        if (name := str(row.get("vendor") or "").strip().casefold())
        and (name == lowered.strip() or (len(name) >= 4 and name in lowered))
    ]
    matched = max(candidates, key=lambda row: len(str(row.get("vendor") or "")), default=None)
    data: dict[str, Any]
    if matched:
        detail = vendor_coverage.get_vendor_detail(str(matched["vendor"]))
        for batch in detail.get("batches") or []:
            batch["changes"] = (batch.get("changes") or [])[:25]
        detail["files"] = (detail.get("files") or [])[:10]
        detail["batches"] = (detail.get("batches") or [])[:20]
        detail["events"] = (detail.get("events") or [])[:20]
        data = {"summary": overview.get("summary"), "vendor": detail}
    else:
        vendors = overview.get("vendors") or []
        if any(term in lowered for term in ("pending", "needs review", "open work", "issue", "error", "gap", "missing", "blocked")):
            vendors = [
                row for row in vendors
                if int(row.get("open_batches") or 0)
                or int(row.get("open_changes") or row.get("open_items") or 0)
                or int(row.get("file_errors") or 0)
                or int(row.get("baseline_mismatches") or 0)
                or int(row.get("baseline_missing") or 0)
                or int(row.get("baseline_errors") or 0)
                or int(row.get("baseline_blocked") or 0)
            ]
        data = {
            "summary": overview.get("summary"),
            "sources": overview.get("sources"),
            "vendors": vendors[:120],
        }
    return _text_result({
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "tool": TOOL_NAME_VENDOR_COVERAGE_DATA,
        "section_hint": "Viktor Logs · Vendor Coverage",
        "question": question,
        "data": data,
        "provenance": [{
            "section": "Viktor Logs · Vendor Coverage",
            "tool": TOOL_NAME_VENDOR_COVERAGE_DATA,
            "source": "app.db Vendor Coverage tables; Freshdesk receipts; Sheet1 reference; Shopify evidence",
        }],
    })


def list_tools() -> list[dict[str, Any]]:
    from services.products_bulk_data import DEFAULT_PRODUCTS, MAX_PRODUCTS, SORT_FIELDS
    from services import live_api_mcp_tools
    from services import seo_mcp_tools
    from services import reach_out_mcp_tools

    return [
        *live_api_mcp_tools.list_tools(),
        {
            "name": TOOL_NAME_PRODUCTS_DATA_BULK,
            "description": f"Read-only bulk Products / Master Product data for requests beyond 30 styles: top 100, top 5000, sales, returns, views, stock, prices, labels and product cost. Returns full product rows (never a truncated preview), at most {MAX_PRODUCTS} unique styles per call, plus total_matching, has_more and next_offset. Use explicit filters, days and sort parameters to express the question; question alone only infers row count, period and common ranking metrics. Inventory is saved dashboard stock. For more results, repeat with next_offset and identical filters. Product cost is reference-only, not a selling price. This tool does not write data or query other dashboard areas.",
            "annotations": {"readOnlyHint": True, "destructiveHint": False},
            "inputSchema": {
                "type": "object",
                "properties": {
                    "question": {"type": "string", "maxLength": 2000, "description": "Original product question; explicit arguments take precedence."},
                    "limit": {"type": "integer", "minimum": 1, "maximum": MAX_PRODUCTS, "description": f"Number of product rows, up to {MAX_PRODUCTS}. Defaults to the requested count in question, otherwise {DEFAULT_PRODUCTS}."},
                    "offset": {"type": "integer", "minimum": 0, "description": "Zero-based pagination offset, default 0. Use next_offset for the next page."},
                    "days": {"type": "integer", "enum": [30, 60, 90, 365], "description": "Sales/views period. Inferred from question, otherwise 60. For 365, returns metrics use 90 days."},
                    "sort_by": {"type": "string", "enum": list(SORT_FIELDS), "description": "Ranking metric. sold means all-store units, retail_sold means TDO units. Default sold, or inferred from question."},
                    "sort_dir": {"type": "string", "enum": ["asc", "desc"], "description": "Default desc. Missing values always last."},
                    "vendor": {"type": "string", "maxLength": 2000, "description": "Exact vendor filter, case-insensitive; e.g. Master Products. Omit for all visible vendors."},
                    "search": {"type": "string", "maxLength": 2000, "description": "Literal substring in style, vendor, tags or title."},
                    "styles": {"type": "array", "maxItems": MAX_PRODUCTS, "items": {"type": "string", "minLength": 1, "maxLength": 100}, "description": f"Optional exact style numbers to retrieve, up to {MAX_PRODUCTS}."},
                },
                "additionalProperties": False,
            },
        },
        {
            "name": TOOL_NAME_DASHBOARD_CONTEXT,
            "description": "Return a focused TDO Ops dashboard context snapshot for a user question.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "question": {
                        "type": "string",
                        "description": "The dashboard question or task the assistant should answer.",
                    }
                },
                "required": ["question"],
                "additionalProperties": False,
            },
        },
        {
            "name": TOOL_NAME_SEARCH_PRODUCTS,
            "description": "Search the product catalog by SKU, title, handle, vendor, tag, or store. Returned price is a store listing/selling price, not the private Products Cost column. For a Product Cost read use products_data; for a Product Cost create, update, clear, or remove request use update_product_cost.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Search text, SKU, style, vendor, handle, or tag."},
                    "store": {"type": "string", "description": "Optional store filter, such as tdo, wdo, kos, or im."},
                    "limit": {"type": "integer", "description": "Maximum rows to return. Defaults to 10."},
                },
                "required": ["query"],
                "additionalProperties": False,
            },
        },
        {
            "name": TOOL_NAME_CUSTOMER_DATA,
            "description": "Use this for all customer data questions. Count total customers across stores, search customer master by name, email, or phone, or return top customers by revenue/spend.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Optional customer name, email, phone number, or search text. Leave blank for count or top customers."},
                    "mode": {"type": "string", "enum": ["count", "search", "top"], "description": "Use count for total customer counts and store breakdown; use search for a specific customer; use top for top customers by revenue/spend."},
                    "store": {"type": "string", "description": "Optional store filter, such as tdo, wdo, kos, im, or faire."},
                    "limit": {"type": "integer", "description": "Maximum rows to return. Defaults to 10."},
                },
                "additionalProperties": False,
            },
        },
        {
            "name": TOOL_NAME_KLAVIYO_DATA,
            "description": "Use this for all Klaviyo email marketing data questions, including campaigns, flows, messages, open rate, click rate, revenue, subscribers, store-specific Klaviyo performance, and recent/scheduled/active emails.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "question": {"type": "string", "description": "The Klaviyo question to answer, such as top campaigns, active flows, WDO email performance, open rates, revenue, or recent messages."},
                    "store": {"type": "string", "description": "Optional store hint, such as tdo, wdo, kos, im, all stores, or klaviyo."},
                    "days": {"type": "integer", "description": "Optional lookback window such as 7, 14, 30, 60, or 90."},
                },
                "additionalProperties": False,
            },
        },
        {
            "name": TOOL_NAME_CUSTOMER_SERVICE_DATA,
            "description": "Use this for all Customer Service and Freshdesk support data questions, including ticket volume, open/solved tickets, returns/refunds, shipping/tracking, out-of-stock issues, sizing, wholesale, repeat questions, common issues, CSAT, response time, agent workload, and specific support ticket lookup.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "question": {"type": "string", "description": "The customer service question to answer."},
                    "query": {"type": "string", "description": "Optional search text for ticket subject, requester email, description, category, agent, tag, or ticket id."},
                    "mode": {"type": "string", "enum": ["summary", "tickets", "faq", "agents"], "description": "Use summary for KPIs/common issues, tickets for specific ticket lookup, faq for repeated questions, agents for workload."},
                    "days": {"type": "integer", "description": "Lookback window in days. Defaults to 90."},
                    "category": {"type": "string", "description": "Optional Freshdesk/customer service category filter."},
                    "limit": {"type": "integer", "description": "Maximum rows to return. Defaults to 10."},
                },
                "additionalProperties": False,
            },
        },
        {
            "name": TOOL_NAME_MISSED_CALLS_DATA,
            "description": "Use this for Missed Calls tab questions, including calls received, answered calls, missed calls, called back, missed rate, return rate, average return time, busiest day, and daily phone-call trends.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "question": {"type": "string", "description": "The missed-calls question to answer."},
                    "refresh": {"type": "boolean", "description": "Optional: force refresh from the Missed Calls sheet."}
                },
                "additionalProperties": False
            }
        },
        {
            "name": TOOL_NAME_CHARGEBACK_RISK_DATA,
            "description": "Use this for Chargeback Risk tab questions, including cases in queue, review now, contact today, no order matched, critical/high/medium priority cases, unassigned cases, top problems, owners, and next steps.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "question": {"type": "string", "description": "The chargeback-risk question to answer."},
                    "refresh": {"type": "boolean", "description": "Optional: force refresh from the Chargeback Risk sheet."},
                    "limit": {"type": "integer", "description": "Maximum cases to return. Defaults to 12."}
                },
                "additionalProperties": False
            }
        },
        seo_mcp_tools.tool_schema(),
        reach_out_mcp_tools.tool_schema(),
        *[_viktor_native_tool_schema(name, meta) for name, meta in VIKTOR_NATIVE_TOOLS.items() if name != TOOL_NAME_SEO_DATA],
        {
            "name": TOOL_NAME_UPDATE_PRODUCT_COST,
            "description": (
                "Use this tool only when the user explicitly asks to set, update, change, "
                "clear, or remove the Product Cost reference value for an exact style number. "
                "The `update_product_cost` column exists in the dashboard database only. "
                "Make changes to this column in the dashboard database only; never update "
                "Shopify or any other external system. "
                "Product Cost is an internal reference-only value entered by the user. "
                "It is not a selling price, retail price, wholesale price, listing price, "
                "or any other pricing field. Never use it for pricing calculations, "
                "multipliers, or price-related decisions. When asked about Product Cost, "
                "read or update only the `update_product_cost` column. "
                "Each style has one Product Cost value identified solely by `style_number`. "
                "It is not store-, SKU-, color-, size-, or variant-specific. "
                "Never ask the user to specify a store or variant. "
                "A request such as 'set cost for style 1319 to 10' is complete. "
                "For setting or updating the value, use operation='set' with a numeric "
                "cost, including zero if requested. For removing the value, use "
                "operation='clear' and omit the cost. "
                "Before changing the database, call this tool with confirmed=false. "
                "Return the confirmation_prompt provided by the tool verbatim as the "
                "entire response, without adding any explanation or other text. "
                "If the user's next reply explicitly confirms with yes, call the tool "
                "again with the same operation, style_number, and cost, setting "
                "confirmed=true. If the user replies no, do not call the tool again; "
                "respond that the change was cancelled. If the user does not clearly "
                "confirm, do not proceed with the change. "
                "Never modify the database before confirmation, and never append "
                "instructions, explanations, or parenthetical text to the confirmation_prompt."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "style_number": {
                        "type": "string",
                        "description": (
                            "Exact product style number. This uniquely identifies the "
                            "style-wide Product Cost reference value in the dashboard "
                            "database. No store or variant is required."
                        ),
                    },
                    "operation": {
                        "type": "string",
                        "enum": ["set", "clear"],
                        "description": (
                            "'set' creates or updates the reference value in the "
                            "dashboard database. 'clear' removes the reference value. "
                            "This operation does not update Shopify or other systems."
                        ),
                    },
                    "cost": {
                        "anyOf": [
                            {"type": "number", "minimum": 0},
                            {"type": "null"},
                        ],
                        "description": (
                            "The internal reference-only value stored in the "
                            "`update_product_cost` column. Required for operation='set'; "
                            "omit for operation='clear'. Never interpret this value "
                            "as a selling price or use it in pricing calculations."
                        ),
                    },
                    "confirmed": {
                        "type": "boolean",
                        "description": (
                            "Use false for the initial request to obtain the confirmation "
                            "prompt. Use true only after the user's subsequent, explicit "
                            "affirmative reply. If the user declines or does not clearly "
                            "confirm, do not perform the update."
                        ),
                    },
                },
                "required": ["style_number", "operation", "confirmed"],
                "additionalProperties": False,
            },
        },

        {
            "name": TOOL_NAME_PRODUCT_FEED_AUDIT,
            "description": "Read Product Feed Audit rules and current results from the shared Google Sheet. Process rules in batches using each row's Exact Tool & Where to Look instructions; never report PASS when required access or evidence is missing.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "run_id": {"type": "integer", "minimum": 1, "description": "Dashboard Product Feed Audit run id."},
                    "offset": {"type": "integer", "minimum": 0, "description": "Zero-based row offset. Defaults to 0."},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 50, "description": "Rows to return. Defaults to 25."},
                    "only_pending": {"type": "boolean", "description": "Return only rows without a completed result."},
                    "refresh": {"type": "boolean", "description": "Force a fresh read from Google Sheets."},
                },
                "additionalProperties": False,
                "required": ["run_id"],
            },
        },
        {
            "name": TOOL_NAME_UPDATE_PRODUCT_FEED_AUDIT,
            "description": "Write verified Product Feed Audit results to columns J:P of the shared Google Sheet. Use after checking each rule with its named source. Use NOT CHECKED/Blocked when access or proof is unavailable; never guess or invent evidence.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "run_id": {"type": "integer", "minimum": 1, "description": "Dashboard Product Feed Audit run id."},
                    "results": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 50,
                        "items": {
                            "type": "object",
                            "properties": {
                                "id": {"type": "string"},
                                "audit_completion": {"type": "string", "enum": ["Completed", "Partial", "Blocked", "Not started"]},
                                "result_error_found": {"type": "string", "enum": ["PASS", "WARNING", "ERROR", "NOT CHECKED"]},
                                "evidence_scope": {"type": "string"},
                                "recommended_fix_next_action": {"type": "string"},
                                "source_report": {"type": "string"},
                                "audit_date": {"type": "string", "description": "Audit date, preferably YYYY-MM-DD."},
                                "access_needed_remaining_verification": {"type": "string"},
                            },
                            "required": [
                                "id", "audit_completion", "result_error_found", "evidence_scope",
                                "recommended_fix_next_action", "source_report", "audit_date",
                                "access_needed_remaining_verification"
                            ],
                            "additionalProperties": False,
                        },
                    }
                },
                "required": ["run_id", "results"],
                "additionalProperties": False,
            },
        },
        {
            "name": TOOL_NAME_CREATE_TASK,
            "description": "Create a dashboard task assigned to a known user.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "assignee": {"type": "string", "description": "Assignee name or email."},
                    "title": {"type": "string", "description": "Task title."},
                    "description": {"type": "string", "description": "Task description."},
                    "due_date": {"type": "string", "description": "Due date in YYYY-MM-DD format."},
                    "priority": {"type": "string", "enum": ["Urgent", "High", "Medium", "Low"]},
                    "style": {"type": "string", "description": "Optional product style or SKU."},
                    "vendor": {"type": "string", "description": "Optional vendor/store tag."},
                    "retail_price": {"type": "string", "description": "Optional retail price."},
                    "created_by_id": {"type": "integer", "description": "Dashboard user id creating the task. Defaults to 1."},
                    "created_by_name": {"type": "string", "description": "Dashboard user display name."},
                    "created_by_email": {"type": "string", "description": "Dashboard user email."},
                },
                "required": ["assignee", "title", "due_date"],
                "additionalProperties": False,
            },
        },
    ]

def call_tool(name: str, arguments: dict[str, Any] | None = None) -> dict[str, Any]:
    from services import live_api_mcp_tools

    args = arguments or {}
    if name in live_api_mcp_tools.TOOL_NAMES:
        return _text_result(live_api_mcp_tools.call_tool(name, args))
    if name == TOOL_NAME_DASHBOARD_CONTEXT:
        return _dashboard_context(args)
    if name == TOOL_NAME_SEARCH_PRODUCTS:
        return _search_products(args)
    if name == TOOL_NAME_CUSTOMER_DATA or name == "search_customers" or name == "top_customers":
        return _customer_data(name, args)
    if name == TOOL_NAME_KLAVIYO_DATA:
        return _klaviyo_data(args)
    if name == TOOL_NAME_ADS_DATA:
        return _ads_data(args)
    if name == TOOL_NAME_CUSTOMER_SERVICE_DATA:
        return _customer_service_data(args)
    if name == TOOL_NAME_MISSED_CALLS_DATA:
        return _missed_calls_data(args)
    if name == TOOL_NAME_CHARGEBACK_RISK_DATA:
        return _chargeback_risk_data(args)
    if name == TOOL_NAME_PRODUCTS_DATA:
        return _products_data(args)
    if name == TOOL_NAME_PRODUCTS_DATA_BULK:
        return _products_data_bulk(args)
    if name == TOOL_NAME_UPDATE_PRODUCT_COST:
        return _update_product_cost(args)
    if name == TOOL_NAME_RETURNS_DATA:
        return _returns_data(args)
    if name == TOOL_NAME_PRODUCT_FEED_AUDIT:
        return _product_feed_audit(args)
    if name == TOOL_NAME_UPDATE_PRODUCT_FEED_AUDIT:
        return _update_product_feed_audit(args)
    if name == TOOL_NAME_VENDOR_COVERAGE_DATA:
        return _vendor_coverage_data(args)
    if name == "customer_reach_outs_data":
        from services.reach_out_mcp_tools import read as read_reach_outs
        return _text_result(read_reach_outs(args))
    if name == TOOL_NAME_SEO_DATA:
        from services.seo_mcp_tools import read
        payload = read(args)
        result = _text_result(payload)
        result["isError"] = not payload["available"]
        return result
    if name in VIKTOR_NATIVE_TOOLS:
        return _viktor_native_data(name, args)
    if name == TOOL_NAME_CREATE_TASK:
        return _create_task(args)
    raise ValueError(f"Unknown MCP tool: {name}")


def _text_result(payload: dict[str, Any]) -> dict[str, Any]:
    return {
        "content": [
            {
                "type": "text",
                "text": json.dumps(payload, ensure_ascii=False, default=str, indent=2),
            }
        ],
        "isError": False,
    }


def _update_product_cost(args: dict[str, Any]) -> dict[str, Any]:
    if not str(getattr(settings, "DASHBOARD_MCP_TOKEN", "") or "").strip():
        raise ValueError("DASHBOARD_MCP_TOKEN must be configured before product costs can be updated")

    requested_style = str(args.get("style_number") or "").strip()
    if not requested_style:
        raise ValueError("style_number is required")
    if len(requested_style) > 100:
        raise ValueError("style_number must be 100 characters or fewer")

    operation = str(args.get("operation") or "").strip().lower()
    if not operation:
        operation = "clear" if "cost" in args and args.get("cost") is None else "set"
    if operation not in {"set", "clear"}:
        raise ValueError("operation must be set or clear")

    if operation == "clear":
        cost = None
    else:
        if "cost" not in args or args.get("cost") is None:
            raise ValueError("cost is required when operation=set")
        raw_cost = args["cost"]
        if isinstance(raw_cost, bool):
            raise ValueError("cost must be a non-negative number or null")
        try:
            cost = float(raw_cost)
        except (TypeError, ValueError):
            raise ValueError("cost must be a non-negative number or null")
        if not math.isfinite(cost) or cost < 0:
            raise ValueError("cost must be a non-negative number or null")

    with sqlite3.connect(settings.DATA_DB_PATH, timeout=10.0) as conn:
        product = conn.execute(
            """
            SELECT style FROM dashboard
            WHERE TRIM(style) NOT LIKE '#%'
              AND UPPER(TRIM(style)) = UPPER(TRIM(?))
            LIMIT 1
            """,
            (requested_style,),
        ).fetchone()
    if not product:
        raise ValueError(f"No exact product style found: {requested_style}")
    style_number = str(product[0]).strip()

    updated_by = "viktor-mcp"
    with sqlite3.connect(settings.DB_PATH, timeout=10.0) as conn:
        previous = conn.execute(
            "SELECT style_number, cost FROM product_costs WHERE UPPER(TRIM(style_number)) = UPPER(TRIM(?)) LIMIT 1",
            (style_number,),
        ).fetchone()
        previous_cost = previous[1] if previous else None
        if args.get("confirmed") is not True:
            prompt = (
                f"Clear the product cost for style {style_number}? Reply yes or no."
                if cost is None
                else f"Change the product cost for style {style_number} to ${cost:,.2f}? Reply yes or no."
            )
            return _text_result({
                "generated_at": datetime.now(timezone.utc).isoformat(),
                "tool": TOOL_NAME_UPDATE_PRODUCT_COST,
                "ok": True,
                "requires_confirmation": True,
                "confirmation_prompt": prompt,
                "operation": operation,
                "style_number": style_number,
                "previous_cost": previous_cost,
                "cost": cost,
            })
        if previous:
            conn.execute(
                "UPDATE product_costs SET cost = ?, updated_at = datetime('now'), updated_by = ? WHERE style_number = ?",
                (cost, updated_by, previous[0]),
            )
            style_number = str(previous[0])
        else:
            conn.execute(
                "INSERT INTO product_costs (style_number, cost, updated_at, updated_by) VALUES (?, ?, datetime('now'), ?)",
                (style_number, cost, updated_by),
            )

    cache_delete_pattern("products:*")
    return _text_result({
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "tool": TOOL_NAME_UPDATE_PRODUCT_COST,
        "ok": True,
        "operation": operation,
        "style_number": style_number,
        "previous_cost": previous_cost,
        "cost": cost,
        "updated_by": updated_by,
        "source": "backend/app.db:product_costs",
    })


def _product_feed_audit(args: dict[str, Any]) -> dict[str, Any]:
    from services.product_feed_audit import get_product_feed_audit, require_active_product_feed_audit_run

    try:
        run_id = int(args["run_id"])
        offset = max(0, int(args.get("offset") or 0))
        limit = max(1, min(50, int(args.get("limit") or 25)))
    except (KeyError, TypeError, ValueError):
        raise ValueError("run_id, offset and limit must be integers")

    require_active_product_feed_audit_run(run_id)
    audit = get_product_feed_audit(force_refresh=bool(args.get("refresh")))
    rows = audit["rows"]
    if args.get("only_pending"):
        rows = [
            row for row in rows
            if row["audit_completion"].strip() != "Completed"
        ]
    page = rows[offset:offset + limit]
    return _text_result({
        "run_id": run_id,
        **{key: value for key, value in audit.items() if key != "rows"},
        "offset": offset,
        "limit": limit,
        "returned": len(page),
        "filtered_total": len(rows),
        "has_more": offset + len(page) < len(rows),
        "rows": page,
    })


def _update_product_feed_audit(args: dict[str, Any]) -> dict[str, Any]:
    from services.product_feed_audit import update_product_feed_audit_results

    results = args.get("results")
    if not isinstance(results, list):
        raise ValueError("results must be an array")
    try:
        run_id = int(args["run_id"])
    except (KeyError, TypeError, ValueError):
        raise ValueError("run_id must be an integer")
    return _text_result(update_product_feed_audit_results(results, run_id=run_id))


def _dashboard_context(args: dict[str, Any]) -> dict[str, Any]:
    question = str(args.get("question") or "").strip()
    if not question:
        raise ValueError("question is required")

    context, provenance = build_dashboard_context_with_provenance(question)
    payload = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "tool": TOOL_NAME_DASHBOARD_CONTEXT,
        "question": question,
        "sections": sections_from_provenance(provenance),
        "provenance": provenance,
    }
    try:
        payload["context"] = json.loads(context)
    except json.JSONDecodeError:
        payload["context_text"] = context
        payload["context_truncated"] = True
    return _text_result(payload)


def _search_products(args: dict[str, Any]) -> dict[str, Any]:
    query = str(args.get("query") or "").strip()
    if not query:
        raise ValueError("query is required")
    store = str(args.get("store") or "").strip().lower()
    try:
        limit = max(1, min(50, int(args.get("limit") or 10)))
    except (TypeError, ValueError):
        limit = 10

    like = f"%{query}%"
    where = "(sku LIKE ? OR title LIKE ? OR handle LIKE ? OR vendor LIKE ? OR tags LIKE ? OR product_type LIKE ?)"
    params: list[Any] = [like, like, like, like, like, like]
    if store:
        where += " AND lower(store_name) = ?"
        params.append(store)
    params.extend([like, limit])

    sql = f"""
        SELECT store_name, sku, title, vendor, product_type, price, status,
               total_inventory, handle, google_shopping_label_0
        FROM products
        WHERE {where}
        ORDER BY CASE WHEN sku LIKE ? THEN 0 ELSE 1 END, total_inventory DESC
        LIMIT ?
    """
    with sqlite3.connect(settings.DATA_DB_PATH, timeout=10.0) as conn:
        conn.row_factory = sqlite3.Row
        rows = [dict(row) for row in conn.execute(sql, tuple(params)).fetchall()]

    return _text_result(
        {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "tool": TOOL_NAME_SEARCH_PRODUCTS,
            "query": query,
            "store": store or None,
            "count": len(rows),
            "warning": "products[].price is a store listing/selling price, never the private Products Cost column. Use products_data for Cost.",
            "products": rows,
        }
    )


CUSTOMER_COLUMNS = """
    id, store, customer_name, customer_email, customer_phone, customer_country,
    total_spend_365d, aov, frequency, first_order_date, last_order_date,
    shopify_revenue_generated, shopify_orders_count,
    shopify_top_order_name, shopify_top_order_value
"""


def _limit_arg(value: Any, default: int = 10, maximum: int = 50) -> int:
    try:
        return max(1, min(maximum, int(value or default)))
    except (TypeError, ValueError):
        return default





def _iso_days_ago(days: int) -> str:
    return (datetime.now(timezone.utc) - timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")


def _json_or_none(value: Any) -> Any:
    if not value:
        return None
    try:
        return json.loads(str(value))
    except (TypeError, ValueError):
        return value


def _customer_service_data(args: dict[str, Any]) -> dict[str, Any]:
    question = str(args.get("question") or "").strip()
    query = str(args.get("query") or "").strip()
    mode = str(args.get("mode") or "summary").strip().lower()
    category = str(args.get("category") or "").strip()
    days = _limit_arg(args.get("days"), default=90, maximum=365)
    limit = _limit_arg(args.get("limit"), default=10, maximum=50)
    since = _iso_days_ago(days)

    with sqlite3.connect(settings.DB_PATH, timeout=10.0) as conn:
        conn.row_factory = sqlite3.Row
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
        category_rows = conn.execute(
            """
            SELECT COALESCE(category, 'Uncategorized') AS category, COUNT(*) AS count
            FROM freshdesk_tickets
            WHERE created_at >= ?
              AND COALESCE(category, '') != 'Customer Service'
            GROUP BY COALESCE(category, 'Uncategorized')
            ORDER BY count DESC
            LIMIT 12
            """,
            (since,),
        ).fetchall()
        priority_rows = conn.execute(
            """
            SELECT COALESCE(priority_label, 'Unknown') AS priority, COUNT(*) AS count
            FROM freshdesk_tickets
            WHERE created_at >= ?
            GROUP BY COALESCE(priority_label, 'Unknown')
            ORDER BY count DESC
            LIMIT 8
            """,
            (since,),
        ).fetchall()
        agent_rows = conn.execute(
            """
            SELECT COALESCE(agent_name, 'Unassigned') AS agent_name,
                   COUNT(*) AS total_assigned,
                   SUM(CASE WHEN status IN (4,5) THEN 1 ELSE 0 END) AS resolved,
                   SUM(CASE WHEN status IN (2,3,6,7) THEN 1 ELSE 0 END) AS open_count,
                   AVG(first_response_secs) AS avg_first_response_secs,
                   AVG(resolution_secs) AS avg_resolution_secs
            FROM freshdesk_tickets
            WHERE created_at >= ?
            GROUP BY COALESCE(agent_name, 'Unassigned')
            HAVING total_assigned > 0
            ORDER BY total_assigned DESC
            LIMIT ?
            """,
            (since, limit),
        ).fetchall()

        where = ["created_at >= ?"]
        params: list[Any] = [since]
        if category:
            where.append("COALESCE(category, 'Uncategorized') = ?")
            params.append(category)
        search_text = query or question
        if mode == "tickets" or query:
            like = f"%{search_text}%"
            where.append("(subject LIKE ? OR description_text LIKE ? OR requester_email LIKE ? OR agent_name LIKE ? OR category LIKE ? OR tags LIKE ? OR CAST(id AS TEXT) LIKE ?)")
            params.extend([like, like, like, like, like, like, like])
        where_sql = " AND ".join(where)
        params.extend([limit])
        ticket_rows = conn.execute(
            f"""
            SELECT id, subject, status_label, priority_label, category, agent_name,
                   requester_email, support_email, group_name, tags, created_at,
                   updated_at, resolved_at, first_response_secs, resolution_secs,
                   escalated, description_text
            FROM freshdesk_tickets
            WHERE {where_sql}
            ORDER BY created_at DESC
            LIMIT ?
            """,
            tuple(params),
        ).fetchall()

        ai_rows = conn.execute(
            """
            SELECT window_days, payload, generated_at
            FROM cs_ai_insights
            WHERE window_days IN (?, -1, -2, ?)
            ORDER BY generated_at DESC
            LIMIT 4
            """,
            (days, -5000 - days),
        ).fetchall()

    k = dict(kpis or {})
    csat_rated = k.get("csat_rated") or 0
    payload = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "tool": TOOL_NAME_CUSTOMER_SERVICE_DATA,
        "question": question or None,
        "query": query or None,
        "mode": mode,
        "window_days": days,
        "kpis": {
            "total_tickets": k.get("total_tickets") or 0,
            "solved_tickets": k.get("solved_tickets") or 0,
            "open_tickets": k.get("open_tickets") or 0,
            "avg_first_response_secs": int(k["avg_first_response_secs"]) if k.get("avg_first_response_secs") else None,
            "avg_resolution_secs": int(k["avg_resolution_secs"]) if k.get("avg_resolution_secs") else None,
            "escalated_tickets": k.get("escalated_tickets") or 0,
            "csat_score": round((k.get("csat_positive") or 0) / csat_rated * 100, 1) if csat_rated else None,
            "csat_sample_size": csat_rated,
        },
        "common_issues": [dict(row) for row in category_rows],
        "priority_breakdown": [dict(row) for row in priority_rows],
        "agent_workload": [dict(row) for row in agent_rows],
        "tickets": [dict(row) for row in ticket_rows],
        "cached_ai_insights": [
            {"window_days": row["window_days"], "generated_at": row["generated_at"], "payload": _json_or_none(row["payload"])}
            for row in ai_rows
        ],
        "notes": "Freshdesk/customer service dashboard data from freshdesk_tickets, freshdesk_agents, and cs_ai_insights. Use tickets for source examples and cached_ai_insights for repeat questions or AI pain-point summaries when present.",
    }
    return _text_result(payload)
def _klaviyo_data(args: dict[str, Any]) -> dict[str, Any]:
    question = str(args.get("question") or "").strip()
    store = str(args.get("store") or "").strip()
    days = args.get("days")
    parts = [question or "Klaviyo email marketing performance summary"]
    if store:
        parts.append(f"store: {store}")
    if days:
        parts.append(f"last {days} days")
    routed_question = "; ".join(parts)
    answer = _klaviyo_native_answer(routed_question)
    snapshot = _klaviyo_snapshot(routed_question)
    return _text_result(
        {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "tool": TOOL_NAME_KLAVIYO_DATA,
            "question": question or None,
            "store": store or None,
            "days": days,
            "answer": answer.get("answer"),
            "sections": answer.get("sections") or ["Klaviyo"],
            "provenance": answer.get("provenance") or [],
            "klaviyo": snapshot,
            "native_answer": True,
        }
    )


def _ads_data(args: dict[str, Any]) -> dict[str, Any]:
    question = str(args.get("question") or "").strip()
    routed_question = question or "Ads Department summary"
    from services.viktor_assistant import _ads_department_snapshot, _native_sheet_dashboard_answer
    user = {
        "id": int(args.get("created_by_id") or 1),
        "name": str(args.get("created_by_name") or "MCP").strip(),
        "email": str(args.get("created_by_email") or "mcp@dashboard.local").strip(),
        "role": "mcp",
    }
    snapshot = _ads_department_snapshot(routed_question)
    native = _native_sheet_dashboard_answer(routed_question, user)
    answer_text = native.get("answer") if native else None
    if not answer_text:
        kpis = snapshot.get("kpis") or {}
        dr = snapshot.get("date_range") or {}
        answer_text = (
            f"Ads Department summary ({dr.get('days', 30)}d: {dr.get('start')} to {dr.get('end')}):\n"
            f"- Total spend: ${float(kpis.get('total_spend') or 0):,.2f}\n"
            f"- ROAS: {kpis.get('roas') or 0}x\n"
            f"- CPA: ${float(kpis.get('cpa') or 0):,.2f}\n"
            f"- Purchases: {int(kpis.get('purchases') or 0):,}\n"
            f"- Clicks: {int(kpis.get('clicks') or 0):,}\n"
            f"- Impressions: {int(kpis.get('impressions') or 0):,}"
        )
    return _text_result(
        {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "tool": TOOL_NAME_ADS_DATA,
            "question": question or None,
            "answer": answer_text,
            "sections": ["Ads Department"],
            "provenance": [{"section": "Ads Department", "tool": "ads_data", "source": "Meta Ads overview"}],
            "ads": snapshot,
            "native_answer": True,
        }
    )


def _missed_calls_data(args: dict[str, Any]) -> dict[str, Any]:
    refresh = bool(args.get("refresh") or False)
    question = str(args.get("question") or "").strip()
    from routes.missed_calls import _fetch

    payload = _fetch(refresh=refresh)
    daily = payload.get("daily") or []
    return _text_result(
        {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "tool": TOOL_NAME_MISSED_CALLS_DATA,
            "question": question or None,
            "title": payload.get("title") or "Missed Calls",
            "coverage": payload.get("coverage") or {},
            "fetched_at": payload.get("fetched_at"),
            "cached": payload.get("cached"),
            "totals": payload.get("totals") or {},
            "highlights": payload.get("highlights") or {},
            "summary": payload.get("summary") or [],
            "daily": daily[-14:] if len(daily) > 14 else daily,
            "notes": payload.get("notes") or "",
        }
    )


def _chargeback_risk_data(args: dict[str, Any]) -> dict[str, Any]:
    refresh = bool(args.get("refresh") or False)
    question = str(args.get("question") or "").strip()
    limit = _limit_arg(args.get("limit"), default=12, maximum=50)
    from routes.chargeback_risk import _fetch

    payload = _fetch(refresh=refresh)
    cases = payload.get("cases") or []

    def _assignment_label(case: dict[str, Any]) -> str:
        assignment = case.get("assignment") if isinstance(case.get("assignment"), dict) else None
        if assignment:
            return assignment.get("assignee_name") or assignment.get("assignee_email") or "Assigned"
        return "Unassigned"

    review_now = [case for case in cases if str(case.get("next_step") or "").lower() == "review now"]
    contact_today = [case for case in cases if "contact" in str(case.get("next_step") or "").lower()]
    no_order_matched = [case for case in cases if not case.get("order_resolved")]
    top_cases = sorted(cases, key=lambda c: (int(c.get("priority_rank") or 9), str(c.get("date") or "")), reverse=False)[:limit]

    return _text_result(
        {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "tool": TOOL_NAME_CHARGEBACK_RISK_DATA,
            "question": question or None,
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
        }
    )

def _customer_count(args: dict[str, Any]) -> dict[str, Any]:
    store = str(args.get("store") or "").strip().upper()
    where = ""
    params: list[Any] = []
    if store:
        where = "WHERE upper(store) = ?"
        params.append(store)

    with sqlite3.connect(settings.DB_PATH, timeout=10.0) as conn:
        conn.row_factory = sqlite3.Row
        cur = conn.cursor()
        cur.execute(f"SELECT COUNT(*) as total FROM customer_master {where}", tuple(params))
        total_row = cur.fetchone()
        total_count = int(total_row["total"] if total_row else 0)

        cur.execute("SELECT store, COUNT(*) as count FROM customer_master GROUP BY store ORDER BY count DESC")
        store_counts = {str(row["store"]): int(row["count"]) for row in cur.fetchall()}

        cur.execute(
            f"SELECT SUM(COALESCE(shopify_revenue_generated, total_spend_365d, 0)) as total_revenue, AVG(COALESCE(aov, 0)) as avg_aov FROM customer_master {where}",
            tuple(params),
        )
        metrics_row = cur.fetchone()
        total_rev = round(float(metrics_row["total_revenue"] or 0), 2) if metrics_row else 0.0
        avg_aov = round(float(metrics_row["avg_aov"] or 0), 2) if metrics_row else 0.0

    return _text_result(
        {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "tool": TOOL_NAME_CUSTOMER_DATA,
            "customer_data_mode": "count",
            "store_filter": store or None,
            "total_customers": total_count,
            "customers_by_store": store_counts,
            "total_revenue": total_rev,
            "average_aov": avg_aov,
            "basis": "customer_master database",
        }
    )


def _customer_data(name: str, args: dict[str, Any]) -> dict[str, Any]:
    mode = str(args.get("mode") or "").strip().lower()
    query = str(args.get("query") or "").strip()

    is_count_request = mode in {"count", "total", "summary"} or (
        bool(query) and any(w in query.lower() for w in ("count", "how many", "total customer", "customer count", "number of customer"))
    )

    if is_count_request:
        return _customer_count(args)

    if name == "top_customers" or mode == "top" or not query:
        result = _top_customers(args)
        active_mode = "top"
    else:
        result = _search_customers(args)
        active_mode = "search"

    for item in result.get("content") or []:
        if isinstance(item, dict) and item.get("type") == "text":
            try:
                payload = json.loads(str(item.get("text") or "{}"))
                payload["tool"] = TOOL_NAME_CUSTOMER_DATA
                payload["customer_data_mode"] = active_mode
                item["text"] = json.dumps(payload, ensure_ascii=False, default=str, indent=2)
            except ValueError:
                pass
    return result
def _search_customers(args: dict[str, Any]) -> dict[str, Any]:
    query = str(args.get("query") or "").strip()
    if not query:
        raise ValueError("query is required")
    store = str(args.get("store") or "").strip().lower()
    limit = _limit_arg(args.get("limit"))

    like = f"%{query}%"
    where = "(customer_name LIKE ? OR customer_email LIKE ? OR customer_phone LIKE ?)"
    params: list[Any] = [like, like, like]
    if store:
        where += " AND lower(store) = ?"
        params.append(store)
    params.append(limit)

    sql = f"""
        SELECT {CUSTOMER_COLUMNS}
        FROM customer_master
        WHERE {where}
        ORDER BY COALESCE(shopify_revenue_generated, total_spend_365d, 0) DESC
        LIMIT ?
    """
    with sqlite3.connect(settings.DB_PATH, timeout=10.0) as conn:
        conn.row_factory = sqlite3.Row
        rows = [dict(row) for row in conn.execute(sql, tuple(params)).fetchall()]

    return _text_result(
        {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "tool": "search_customers",
            "query": query,
            "store": store or None,
            "count": len(rows),
            "customers": rows,
        }
    )


def _top_customers(args: dict[str, Any]) -> dict[str, Any]:
    store = str(args.get("store") or "").strip().lower()
    limit = _limit_arg(args.get("limit"))

    where = "COALESCE(shopify_revenue_generated, total_spend_365d, 0) > 0"
    params: list[Any] = []
    if store:
        where += " AND lower(store) = ?"
        params.append(store)
    params.append(limit)

    sql = f"""
        SELECT {CUSTOMER_COLUMNS}
        FROM customer_master
        WHERE {where}
        ORDER BY COALESCE(shopify_revenue_generated, total_spend_365d, 0) DESC
        LIMIT ?
    """
    with sqlite3.connect(settings.DB_PATH, timeout=10.0) as conn:
        conn.row_factory = sqlite3.Row
        rows = [dict(row) for row in conn.execute(sql, tuple(params)).fetchall()]

    return _text_result(
        {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "tool": "top_customers",
            "store": store or None,
            "basis": "customer_master.shopify_revenue_generated fallback total_spend_365d",
            "count": len(rows),
            "customers": rows,
        }
    )
def _resolve_user(value: str) -> dict[str, Any] | None:
    candidate = value.strip().lower()
    users = task_directory.list_users(active_only=True)
    for user in users:
        if candidate in {
            str(user.get("name") or "").strip().lower(),
            str(user.get("email") or "").strip().lower(),
            str(user.get("email") or "").split("@")[0].strip().lower(),
        }:
            return user
    for user in users:
        if candidate in str(user.get("name") or "").lower() or candidate in str(user.get("email") or "").lower():
            return user
    return None


def _create_task(args: dict[str, Any]) -> dict[str, Any]:
    assignee_text = str(args.get("assignee") or "").strip()
    title = str(args.get("title") or "").strip()
    due_date = str(args.get("due_date") or "").strip()
    if not assignee_text:
        raise ValueError("assignee is required")
    if not title:
        raise ValueError("title is required")
    if not due_date:
        raise ValueError("due_date is required")

    assignee = _resolve_user(assignee_text)
    if not assignee:
        raise ValueError(f"Could not match assignee to a dashboard user: {assignee_text}")

    priority = str(args.get("priority") or "Medium").strip().title()
    if priority not in {"Urgent", "High", "Medium", "Low"}:
        priority = "Medium"
    parsed = {
        "assignee": assignee,
        "title": title,
        "description": str(args.get("description") or "Created from MCP create_task tool.").strip(),
        "due_date": due_date,
        "priority": priority,
        "style": str(args.get("style") or "").strip() or None,
        "vendor": str(args.get("vendor") or "").strip() or None,
        "retail_price": str(args.get("retail_price") or "").strip() or None,
        "source_text": title,
    }
    user = {
        "id": int(args.get("created_by_id") or 1),
        "name": str(args.get("created_by_name") or "MCP").strip(),
        "email": str(args.get("created_by_email") or "mcp@dashboard.local").strip(),
        "role": "mcp",
    }
    task = _create_ai_task(parsed, user)
    return _text_result(
        {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "tool": TOOL_NAME_CREATE_TASK,
            "ok": True,
            "task": task,
        }
    )
