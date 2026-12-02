"""Canonical external tool registry shared by MCP clients and AI assistants."""
from __future__ import annotations

import json
from typing import Any

from services import dashboard_mcp_tools as _dashboard_tools


# Keep aliases at the boundary so clients converge on one implementation name.
TOOL_ALIASES: dict[str, str] = {
    "search_customers": _dashboard_tools.TOOL_NAME_CUSTOMER_DATA,
    "top_customers": _dashboard_tools.TOOL_NAME_CUSTOMER_DATA,
}


def canonical_tool_name(name: str) -> str:
    return TOOL_ALIASES.get(name, name)


def list_tools() -> list[dict[str, Any]]:
    """Return the single tool catalog exposed to MCP and AI assistant clients."""
    from services import task_management_mcp_tools
    return [*_dashboard_tools.list_tools(), *task_management_mcp_tools.list_tools()]


def call_tool(name: str, arguments: dict[str, Any] | None = None, *, task_user: dict | None = None) -> dict[str, Any]:
    """Execute a canonical external tool and return its standard MCP envelope."""
    from services import task_management_mcp_tools
    if name in task_management_mcp_tools.TOOL_NAMES:
        return task_management_mcp_tools.call_tool(name, arguments or {}, user=task_user)
    return _dashboard_tools.call_tool(canonical_tool_name(name), arguments)


def text_from_result(result: dict[str, Any]) -> str:
    parts = [
        str(item.get("text") or "")
        for item in result.get("content") or []
        if isinstance(item, dict) and item.get("type") == "text"
    ]
    return "\n".join(part for part in parts if part).strip()


def dashboard_context(question: str) -> str:
    text = text_from_result(call_tool("dashboard_context", {"question": question}))
    if not text:
        return ""
    try:
        return json.dumps(json.loads(text), ensure_ascii=False, default=str, indent=2)
    except ValueError:
        return text


def tool_names() -> set[str]:
    return {tool["name"] for tool in list_tools()}


def resolve_tools_for_query(
    question: str,
    history: list[dict[str, Any]] | None = None,
) -> list[tuple[str, dict[str, Any]]]:
    """Inspect the user's natural language request and resolve one or more canonical tools to execute."""
    import re

    q = (question or "").strip()
    lowered = q.lower()
    tools: list[tuple[str, dict[str, Any]]] = []

    # Store hint extraction
    store_match = None
    for s in ("ia", "wdo", "tdo", "kos", "faire"):
        if re.search(r"\b" + s + r"\b", lowered):
            store_match = s.upper()
            break

    # 1. Customer Data tool
    wants_cust_count = any(
        w in lowered
        for w in (
            "customer count",
            "count of customer",
            "how many customer",
            "total customer",
            "number of customer",
            "customer total",
            "customer overview",
        )
    ) or ("customer" in lowered and any(w in lowered for w in ("count", "how many", "total", "number")))

    wants_top_cust = "customer" in lowered and any(
        w in lowered for w in ("top", "highest", "best", "most spend", "most revenue", "big spender")
    )
    wants_search_cust = "customer" in lowered and any(
        w in lowered for w in ("search", "find", "lookup", "named", "who is", "email", "phone")
    )

    if wants_cust_count:
        cust_args: dict[str, Any] = {"mode": "count"}
        if store_match:
            cust_args["store"] = store_match
        tools.append((_dashboard_tools.TOOL_NAME_CUSTOMER_DATA, cust_args))
    elif wants_top_cust:
        cust_args = {"mode": "top", "limit": 10}
        if store_match:
            cust_args["store"] = store_match
        tools.append((_dashboard_tools.TOOL_NAME_CUSTOMER_DATA, cust_args))
    elif wants_search_cust:
        tools.append((_dashboard_tools.TOOL_NAME_CUSTOMER_DATA, {"mode": "search", "query": q}))

    # 2. Products / Master Product / Variant Tracker tool
    wants_products = any(
        w in lowered
        for w in (
            "product",
            "products",
            "style",
            "styles",
            "best seller",
            "top seller",
            "top sold",
            "best sold",
            "variant tracker",
            "product inventory",
            "sku",
            "retail price",
            "product cost",
            "product costs",
            "retail x",
            "wholesale x",
            "markup",
            "multiplier",
        )
    ) or ("cost" in lowered and any(word in lowered for word in ("product", "style", "retail", "wholesale"))) or re.search(r"\b\d{4,9}\b", q) is not None
    if wants_products:
        from services.products_bulk_data import requested_product_limit

        product_limit = requested_product_limit(q)
        if product_limit is not None and product_limit > 30:
            tools.append((_dashboard_tools.TOOL_NAME_PRODUCTS_DATA_BULK, {"question": q}))
        else:
            tools.append((_dashboard_tools.TOOL_NAME_PRODUCTS_DATA, {"question": q, "history": history or []}))

    # 3. Returns tool
    wants_returns = any(w in lowered for w in ("return", "returns", "refund", "refunds", "redo", "return rate"))
    if wants_returns:
        tools.append((_dashboard_tools.TOOL_NAME_RETURNS_DATA, {"question": q}))

    # 4. Klaviyo Email Marketing tool
    wants_klaviyo = any(
        w in lowered
        for w in (
            "klaviyo",
            "email campaign",
            "campaigns",
            "flows",
            "email performance",
            "open rate",
            "click rate",
            "subscribers",
        )
    )
    if wants_klaviyo:
        klaviyo_args: dict[str, Any] = {"question": q}
        if store_match:
            klaviyo_args["store"] = store_match
        tools.append((_dashboard_tools.TOOL_NAME_KLAVIYO_DATA, klaviyo_args))

    # 5. Customer Service / Freshdesk tool
    wants_cs = any(
        w in lowered
        for w in (
            "customer service",
            "freshdesk",
            "support ticket",
            "tickets",
            "csat",
            "support agent",
            "response time",
        )
    )
    if wants_cs:
        mode = "summary"
        if any(k in lowered for k in ("agent", "workload", "response time")):
            mode = "agents"
        elif any(k in lowered for k in ("repeat", "faq", "common question")):
            mode = "faq"
        elif any(k in lowered for k in ("ticket #", "ticket id", "specific ticket")):
            mode = "tickets"
        tools.append((_dashboard_tools.TOOL_NAME_CUSTOMER_SERVICE_DATA, {"question": q, "mode": mode, "days": 90, "limit": 10}))

    # 6. Ads Department / Meta Ads tool
    wants_ads = any(
        w in lowered
        for w in ("ad", "ads", "meta ads", "facebook ads", "roas", "ad spend", "cpc", "cpa", "ctr", "ad campaign")
    )
    if wants_ads:
        tools.append((_dashboard_tools.TOOL_NAME_ADS_DATA, {"question": q, "history": history or []}))

    # 7. SEO Dashboard / GSC tool
    wants_seo = any(
        w in lowered
        for w in ("seo", "gsc", "google search console", "crawl", "indexing", "sitemap", "technical audit", "orphan page")
    )
    if wants_seo:
        tools.append((_dashboard_tools.TOOL_NAME_SEO_DATA, {"question": q, "history": history or []}))

    # 8. Content Dashboard tool
    wants_content = any(
        w in lowered
        for w in ("content dashboard", "blog", "blogs", "article", "articles", "published content", "drafts", "content quota")
    )
    if wants_content:
        tools.append((_dashboard_tools.TOOL_NAME_CONTENT_DATA, {"question": q, "history": history or []}))

    # 9. Reviews Dashboard tool
    wants_reviews = any(
        w in lowered
        for w in ("store review", "store reviews", "product review", "product reviews", "rating", "low rated", "5 star")
    )
    if wants_reviews:
        tools.append((_dashboard_tools.TOOL_NAME_REVIEWS_DATA, {"question": q, "history": history or []}))

    # 10. Dropship Checker tool
    wants_dropship = any(
        w in lowered
        for w in ("dropship", "drop ship", "dropship checker", "supplier status", "vendor fulfillment")
    ) or (
        not wants_products
        and any(w in lowered for w in ("wdo status", "wdo inventory"))
    )
    if wants_dropship:
        tools.append((_dashboard_tools.TOOL_NAME_DROPSHIP_CHECKER_DATA, {"question": q, "history": history or []}))

    # 11. Missed Calls tool
    wants_missed_calls = any(
        w in lowered
        for w in ("missed call", "missed calls", "answered call", "phone calls", "call volume")
    )
    if wants_missed_calls:
        tools.append((_dashboard_tools.TOOL_NAME_MISSED_CALLS_DATA, {"question": q}))

    # 12. Chargeback Risk tool
    wants_chargeback = any(
        w in lowered
        for w in ("chargeback", "chargeback risk", "dispute", "review now", "contact today")
    )
    if wants_chargeback:
        tools.append((_dashboard_tools.TOOL_NAME_CHARGEBACK_RISK_DATA, {"question": q, "limit": 10}))

    # 13. Risky Orders tool
    wants_risky_orders = any(
        w in lowered
        for w in ("risky order", "risky orders", "fraud", "flagged order", "flagged orders", "high risk order")
    )
    if wants_risky_orders:
        tools.append((_dashboard_tools.TOOL_NAME_RISKY_ORDERS_DATA, {"question": q, "history": history or []}))

    # 14. Pre-Order Dashboard tool
    wants_preorder = any(w in lowered for w in ("preorder", "pre-order", "pre order", "china pipeline"))
    if wants_preorder:
        tools.append((_dashboard_tools.TOOL_NAME_PREORDER_DATA, {"question": q, "history": history or []}))

    # 15. ShipStation Exceptions tool
    wants_shipstation = any(
        w in lowered
        for w in ("shipstation exception", "shipping exception", "carrier stall", "label stall", "open exception")
    )
    if wants_shipstation:
        tools.append((_dashboard_tools.TOOL_NAME_SHIPSTATION_EXCEPTIONS_DATA, {"question": q, "history": history or []}))

    # 16. Shipping Cost Control tool
    wants_shipping_cost = any(
        w in lowered
        for w in ("shipping cost", "shipping billing", "carrier adjustment", "ups rate", "shipstation variance")
    )
    if wants_shipping_cost:
        tools.append((_dashboard_tools.TOOL_NAME_SHIPPING_COST_CONTROL_DATA, {"question": q, "history": history or []}))

    # 17. SOP tool
    wants_sop = any(
        w in lowered
        for w in ("sop", "standard operating procedure", "daily task", "daily tasks", "responsibility tracker")
    )
    if wants_sop:
        tools.append((_dashboard_tools.TOOL_NAME_SOP_DATA, {"question": q, "history": history or []}))

    # 18. Social Media tool
    wants_social = any(
        w in lowered
        for w in ("social media", "organic facebook", "organic instagram", "facebook post", "instagram post", "reel", "media gallery")
    )
    if wants_social:
        tools.append((_dashboard_tools.TOOL_NAME_SOCIAL_MEDIA_DATA, {"question": q, "history": history or []}))

    # 19. StyleHub tool
    wants_stylehub = any(
        w in lowered
        for w in ("stylehub", "style hub", "pic bank", "picture bank", "tagged assets", "media library", "r2 storage", "canva-ready")
    )
    if wants_stylehub:
        tools.append((_dashboard_tools.TOOL_NAME_STYLEHUB_DATA, {"question": q, "history": history or []}))

    # 20. Collection tool
    wants_collection = any(
        w in lowered
        for w in ("shopify collection", "collections", "top collection", "collection ranking")
    )
    if wants_collection:
        tools.append((_dashboard_tools.TOOL_NAME_COLLECTION_DATA, {"question": q, "history": history or []}))

    # 21. Viktor Logs tool
    wants_viktor_logs = any(
        w in lowered
        for w in ("viktor log", "viktor logs", "viktor workflow", "run history", "prompt history", "workflow status")
    )
    if wants_viktor_logs:
        tools.append((_dashboard_tools.TOOL_NAME_VIKTOR_LOGS_DATA, {"question": q, "history": history or []}))

    # 22. Security & Audit tool
    wants_security = any(
        w in lowered
        for w in ("security audit", "installed apps", "app change", "store activity feed", "product audit")
    )
    if wants_security:
        tools.append((_dashboard_tools.TOOL_NAME_SECURITY_AUDIT_DATA, {"question": q, "history": history or []}))

    # 23. Clone Detection tool
    wants_clone = any(
        w in lowered
        for w in ("clone detection", "suspicious clone", "clone site", "captcha protection")
    )
    if wants_clone:
        tools.append((_dashboard_tools.TOOL_NAME_CLONE_DETECTION_DATA, {"question": q, "history": history or []}))

    # 24. Listing Maintenance tool
    wants_listing = any(
        w in lowered
        for w in ("listing maintenance", "vendor list", "oos items", "inventory update emails", "stale vendors")
    )
    if wants_listing:
        tools.append((_dashboard_tools.TOOL_NAME_LISTING_MAINTENANCE_DATA, {"question": q, "history": history or []}))

    wants_vendor_coverage = any(
        phrase in lowered
        for phrase in (
            "vendor coverage", "vendor attachment", "vendor file", "parsed vendor",
            "pending vendor", "vendor work batch", "vendor source file",
            "shopify gap", "shopify missing", "shopify comparison", "shopify verification",
            "inventory comparison", "missing sku", "missing style", "missing color",
        )
    )
    if wants_vendor_coverage:
        tools.append((_dashboard_tools.TOOL_NAME_VENDOR_COVERAGE_DATA, {"question": q, "history": history or []}))

    # Fallback to general dashboard context if no specific tool was triggered
    if not tools:
        tools.append((_dashboard_tools.TOOL_NAME_DASHBOARD_CONTEXT, {"question": q}))

    return tools


def execute_query_tools(
    question: str,
    history: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Resolve and execute all relevant canonical tools for the user query."""
    planned_tools = resolve_tools_for_query(question, history)
    executed: list[dict[str, Any]] = []

    for name, args in planned_tools:
        try:
            mcp_envelope = call_tool(name, args)
            raw_text = text_from_result(mcp_envelope)
            parsed_data: Any = None
            if raw_text:
                try:
                    parsed_data = json.loads(raw_text)
                except ValueError:
                    parsed_data = raw_text

            executed.append(
                {
                    "tool": name,
                    "arguments": args,
                    "envelope": mcp_envelope,
                    "text": raw_text,
                    "data": parsed_data,
                    "isError": bool(mcp_envelope.get("isError")),
                }
            )
        except Exception as exc:
            executed.append(
                {
                    "tool": name,
                    "arguments": args,
                    "envelope": {"isError": True, "error": str(exc)},
                    "text": f"Tool execution failed: {exc}",
                    "data": {"error": str(exc)},
                    "isError": True,
                }
            )
    return executed


def build_multi_tool_context(
    question: str,
    executed_tools: list[dict[str, Any]],
) -> tuple[str, list[dict[str, Any]]]:
    """Format executed tool results into a structured prompt context block and provenance list."""
    provenance: list[dict[str, Any]] = []
    blocks: list[str] = [
        "Canonical assistant tools were dynamically executed for this user request using the shared MCP tool registry:"
    ]

    for item in executed_tools:
        tool_name = item["tool"]
        tool_args = json.dumps(item["arguments"], ensure_ascii=False)
        tool_data = item.get("data")
        tool_text = item.get("text") or ""

        section_name = tool_name.replace("_data", "").replace("_", " ").title()
        provenance.append(
            {
                "section": section_name,
                "tool": tool_name,
                "source": "canonical assistant tool registry",
            }
        )

        blocks.append(f"\n#### Tool: `{tool_name}` (arguments: `{tool_args}`)")
        if isinstance(tool_data, (dict, list)):
            formatted = json.dumps(tool_data, ensure_ascii=False, default=str, indent=2)
            blocks.append(f"```json\n{formatted}\n```")
        else:
            blocks.append(f"```text\n{tool_text}\n```")

    context_str = "\n".join(blocks)
    return context_str, provenance
