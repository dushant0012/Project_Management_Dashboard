"""Reusable, trusted data providers for database-backed custom pages.

Provider connections are stored as ordinary ``api`` connections with a
``provider_id`` in config_json.  This keeps the scheduler/run-history model
shared with generic REST connections while avoiding an HTTP call back into our
own authenticated API.
"""
from __future__ import annotations

import json
import re
import sqlite3
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable
from database import get_db
from services.custom_page_data_sources import LISTING_COLUMNS, WORKFOLIO_COLUMNS
from services.custom_page_oos import OOS_COLUMNS
from services.custom_page_templates import public_template_definitions


# Database-backed dashboards that already keep a normalized local cache.  The
# custom-page provider copies those cached rows; it never calls our own HTTP API
# or exposes arbitrary table names supplied by a client.
DASHBOARD_TABLE_SOURCES: dict[str, dict[str, str]] = {
    "freshdesk": {
        "label": "Customer Service / Freshdesk", "table": "freshdesk_tickets", "section": "customer_service", "unique_key": "ID",
        "description": "Freshdesk tickets, ownership, status, timing and customer-service details.",
    },
    "shipping": {
        "label": "ShipStation / Shipping", "table": "shipstation_order_issues", "section": "shipstation_exceptions", "unique_key": "ID",
        "description": "ShipStation order issues, tracking state, diagnosis and exception age.",
    },
    "returns": {
        "label": "Returns", "table": "redo_return_orders", "section": "returns", "unique_key": "Order ID",
        "description": "Return orders and their current processing state from the Returns dashboard.",
    },
    "customers": {
        "label": "W List / Customers", "table": "customer_master", "section": "w_list", "unique_key": "ID",
        "description": "The unified customer records used by the W List dashboard.",
    },
    "content": {
        "label": "Content", "table": "content_data", "section": "content", "unique_key": "ID",
        "description": "Content workflow records stored by the Content dashboard.",
    },
    "seo": {
        "label": "SEO Audit", "table": "seo_audit_page_results", "section": "seo", "unique_key": "ID",
        "description": "Per-page SEO crawl results and audit fields from the SEO dashboard.",
    },
    "reviews": {
        "label": "Reviews", "table": "product_review_summary", "section": "reviews", "unique_key": "Style",
        "description": "Product review summaries used by the Reviews dashboard.",
    },
    "work_orders": {
        "label": "Work Orders", "table": "work_order_activity", "section": "work_orders", "unique_key": "SQL ID",
        "description": "Work-order activity records from the operations dashboard.",
    },
    "product_errors": {
        "label": "Listing Maintenance", "table": "product_errors", "section": "product_errors", "unique_key": "ID",
        "database": "product_error.db",
        "description": "Product listing errors and affected styles from the Listing Maintenance database.",
    },
}


def _dashboard_column_label(name: str) -> str:
    if str(name).lower() == "sqlid":
        return "SQL ID"
    abbreviations = {"id": "ID", "url": "URL", "sku": "SKU", "csat": "CSAT", "json": "JSON"}
    return " ".join(abbreviations.get(part.lower(), part.capitalize()) for part in str(name).split("_"))


def _dashboard_column_type(declared_type: str) -> str:
    value = str(declared_type or "").upper()
    if any(token in value for token in ("INT", "REAL", "FLOA", "DOUB", "NUM", "DEC")):
        return "number"
    return "text"


def _dashboard_source_schemas() -> dict[str, list[dict[str, Any]]]:
    schemas: dict[str, list[dict[str, Any]]] = {}
    with get_db() as conn:
        for source_id, source in DASHBOARD_TABLE_SOURCES.items():
            if source.get("database"):
                continue
            table = source["table"].replace('"', '""')
            columns = conn.execute(f'PRAGMA table_info("{table}")').fetchall()
            schemas[source_id] = [
                _column(
                    _dashboard_column_label(row["name"]),
                    _dashboard_column_type(row["type"]),
                    required=bool(row["pk"]),
                    filterable=any(token in str(row["name"]).lower() for token in ("status", "type", "category", "agent", "vendor", "store", "priority")),
                )
                for row in columns
            ]
    for source_id, source in DASHBOARD_TABLE_SOURCES.items():
        if not source.get("database"):
            continue
        database = sqlite3.connect(str(Path(__file__).resolve().parents[1] / source["database"]))
        database.row_factory = sqlite3.Row
        try:
            table = source["table"].replace('"', '""')
            columns = database.execute(f'PRAGMA table_info("{table}")').fetchall()
            schemas[source_id] = [
                _column(
                    _dashboard_column_label(row["name"]), _dashboard_column_type(row["type"]),
                    required=bool(row["pk"]),
                    filterable=any(token in str(row["name"]).lower() for token in ("status", "type", "vendor", "store", "issue")),
                )
                for row in columns
            ]
        finally:
            database.close()
    return schemas


def _dashboard_table_rows(source_id: str) -> list[dict[str, Any]]:
    source = DASHBOARD_TABLE_SOURCES[source_id]
    table = source["table"].replace('"', '""')
    if source.get("database"):
        database = sqlite3.connect(str(Path(__file__).resolve().parents[1] / source["database"]))
        database.row_factory = sqlite3.Row
        try:
            rows = database.execute(f'SELECT * FROM "{table}" ORDER BY rowid').fetchall()
        finally:
            database.close()
    else:
        with get_db() as conn:
            rows = conn.execute(f'SELECT * FROM "{table}" ORDER BY rowid').fetchall()
    records: list[dict[str, Any]] = []
    for row in rows:
        record: dict[str, Any] = {}
        for name in row.keys():
            value = row[name]
            if isinstance(value, bytes):
                value = value.decode("utf-8", errors="replace")
            record[_dashboard_column_label(name)] = value
        records.append(record)
    return records


COLLECTION_COLUMNS: list[dict[str, Any]] = [
    {"name": "Image", "type": "url", "required": False, "filterable": False},
    {"name": "Collection", "type": "text", "required": False, "filterable": False},
    {"name": "Collection URL", "type": "url", "required": True, "filterable": False},
    {"name": "Store", "type": "text", "required": False, "filterable": True},
    {"name": "Products", "type": "number", "required": False, "filterable": False},
    {"name": "Tags Condition", "type": "text", "required": False, "filterable": True},
    {"name": "Inventory Conditions", "type": "text", "required": False, "filterable": True},
    {"name": "Image Alt", "type": "text", "required": False, "filterable": False},
    {"name": "GA4 Ranking", "type": "number", "required": False, "filterable": False},
    {"name": "GA4 Views", "type": "number", "required": False, "filterable": False},
    {"name": "GA4 Synced At", "type": "text", "required": False, "filterable": False},
    {"name": "Semrush Ranking", "type": "number", "required": False, "filterable": False},
    {"name": "Semrush Views", "type": "number", "required": False, "filterable": False},
    {"name": "Semrush Synced At", "type": "text", "required": False, "filterable": False},
    {"name": "Collection Type", "type": "text", "required": False, "filterable": True},
    {"name": "Sales Channels", "type": "text", "required": False, "filterable": True},
    {"name": "Additional Conditions", "type": "text", "required": False, "filterable": False},
    {"name": "Image Alt Available", "type": "boolean", "required": False, "filterable": True},
    {"name": "Shopify Updated At", "type": "text", "required": False, "filterable": False},
    {"name": "Shopify Synced At", "type": "text", "required": False, "filterable": False},
    {"name": "GA4 Rank Change", "type": "number", "required": False, "filterable": False},
    {"name": "Semrush Rank Change", "type": "number", "required": False, "filterable": False},
]


def _column(name: str, column_type: str = "text", *, required: bool = False, filterable: bool = False) -> dict[str, Any]:
    return {"name": name, "type": column_type, "required": required, "filterable": filterable}


# One schema is shared by every Product provider. Providers only write their own
# fields and merge by Style Number, so reconnecting one source cannot erase data
# supplied by another source.
PRODUCT_COLUMNS: list[dict[str, Any]] = [
    _column("Style Number", required=True),
    _column("Image", "url"), _column("Approval", filterable=True), _column("Vendor", filterable=True),
    _column("Retail", "number"), _column("Retail X"), _column("Wholesale", "number"),
    _column("Wholesale X"), _column("Cost", "number"), _column("Price Diff", filterable=True),
    _column("Volume", "number"), _column("Position", "number"),
    _column("Views", "number"), _column("Sold", "number"), _column("Retail Sold", "number"),
    _column("Return No", "number"), _column("Return", "number"), _column("Conversion Rate", "number"),
    _column("Best Color"), _column("Best Size"), _column("Stock", "number"),
    _column("Days of Inventory", "number"),
    _column("Avg Rating", "number"), _column("Notes"),
    _column("Status", filterable=True),
    _column("Created At"), _column("Tags"),
    *[_column(f"{store} Product ID") for store in ("TDO", "WDO", "KOS", "IM")],
    *[_column(f"{store} Product URL", "url") for store in ("TDO", "WDO", "KOS", "IM")],
    *[_column(f"{store} Admin URL", "url") for store in ("TDO", "WDO", "KOS", "IM")],
    *[_column(f"{store} Status", filterable=True) for store in ("TDO", "WDO", "KOS", "IM", "Faire", "Faire IM")],
    *[_column(f"{store} Price", "number") for store in ("TDO", "WDO", "KOS", "IM", "Faire", "Faire IM")],
    *[_column(f"{store} Compare At", "number") for store in ("TDO", "WDO", "KOS", "IM", "Faire IM")],
    *[_column(f"{store} Inventory", "number") for store in ("TDO", "WDO", "KOS", "IM", "Faire", "Faire IM")],
    _column("Inventory Issues"),
    *[_column(f"Google Label {index}", filterable=True) for index in range(5)],
    _column("Semrush Volume", "number"), _column("Semrush Position", "number"),
    _column("Semrush Previous Position", "number"), _column("Semrush Rank Change", "number"),
    _column("Semrush Keyword Count", "number"),
    _column("Total Reviews", "number"), _column("Average Rating", "number"),
    _column("Listing Notes"), _column("Internal Tags"),
    _column("GMC Approval", filterable=True), _column("GMC Issues", "number"),
    _column("GMC Warnings", "number"), _column("GMC Affected Variants", "number"),
    _column("GMC Shopping Approved", "number"), _column("GMC Shopping Disapproved", "number"),
    _column("GMC Shopping Pending", "number"), _column("GMC Local Disapproved", "number"),
    _column("GMC Top Codes"), _column("GMC Top Issues"),
    # Internal window payloads are projected into the generic analytics fields
    # by the data endpoint and are never offered as selectable UI columns.
    _column("_Product GA4 Windows"), _column("_Product Sales Windows"), _column("_Product Return Windows"),
    _column("_Product GMC Status Rows", "number"),
]

PRODUCT_DEFAULT_TABS = [
    {"id": "overview", "label": "Overview", "columns": []},
]

PRODUCT_INTERNAL_COLUMNS = {
    "_Product GA4 Windows", "_Product Sales Windows", "_Product Return Windows", "_Product GMC Status Rows",
}


KLAVIYO_COLUMNS: list[dict[str, Any]] = [
    _column("Message ID", required=True),
    # Preview screenshots are same-origin assets such as
    # /uploads/klaviyo-previews/<message-id>.jpg. Keep this as text so the
    # database accepts the portable relative URL in local and production.
    _column("Preview"),
    _column("Attribute"),
    _column("Message"),
    _column("Type", filterable=True),
    _column("Status", filterable=True),
    _column("Subject"),
    _column("Sent Date", "date"),
    _column("Last Activity", "date"),
    _column("Delivered", "number"),
    _column("Opened", "number"),
    _column("Open Rate", "number"),
    _column("Clicked", "number"),
    _column("Click Rate", "number"),
    _column("Revenue", "number"),
    _column("Revenue per Delivered", "number"),
    _column("Unsubscribed", "number"),
    _column("Unsub", "number"),
    _column("Bounced", "number"),
    _column("Bounce Rate %", "number"),
    _column("Spam", "number"),
    _column("Spam Rate %", "number"),
    _column("Skipped", "number"),
    _column("Top Clicked URL", "url"),
    _column("Synced At"),
    # Master-template fields are intentionally not emitted by the provider.
    # Sparse upserts therefore preserve the team's own organization and notes.
    _column("Tags", filterable=True),
    _column("Notes"),
]

KLAVIYO_DEFAULT_TABS = [{
    "id": "overview", "label": "Overview", "columns": [
        "Attribute", "Type", "Status", "Sent Date", "Delivered", "Open Rate",
        "Click Rate", "Unsub", "Revenue", "Bounced", "Spam", "Skipped",
    ],
}]

AUDIT_COLUMNS: list[dict[str, Any]] = [
    _column("ID", required=True),
    _column("Main Category", filterable=True),
    _column("Subcategory", filterable=True),
    _column("Error / What to Check"),
    _column("Exact Tool & Where to Look"),
    _column("What It Means / What to Count"),
    _column("Pass Criteria"),
    _column("Priority", filterable=True),
]

ADS_COLUMNS: list[dict[str, Any]] = [
    _column("Campaign ID", required=True),
    _column("_Ads Record Type", filterable=True),
    _column("_Ads Children"),
    _column("Campaign"),
    _column("Level", filterable=True),
    _column("Type", filterable=True),
    _column("Ad / Creative"),
    _column("Landing Page", "url"),
    _column("Placement / Position"),
    _column("Account ID"),
    _column("_Ads Currency"),
    _column("_Ads Timezone"),
    _column("_Ads Account Name"),
    _column("Status", filterable=True),
    _column("Spend", "number"),
    _column("Views", "number"),
    _column("Likes", "number"),
    _column("Shares", "number"),
    _column("Impressions", "number"),
    _column("Reach", "number"),
    _column("Clicks", "number"),
    _column("CTR", "number"),
    _column("CPC", "number"),
    _column("CPM", "number"),
    _column("Frequency", "number"),
    _column("Purchases", "number"),
    _column("Purchase Amt", "number"),
    _column("Purchase Value", "number"),
    _column("ROAS", "number"),
    _column("CPA", "number"),
    _column("Add to Cart", "number"),
    _column("Content Views", "number"),
    _column("Daily Budget", "number"),
    _column("Lifetime Budget", "number"),
    _column("Budget Remaining", "number"),
    _column("Budget"),
    _column("Freq", "number"),
    _column("Audience"),
    _column("Audience Details"),
    _column("Source System", filterable=True),
    _column("Source", filterable=True),
    _column("Paid Rows", "number"),
    _column("Orders", "number"),
    _column("Order"),
    _column("1st Visit Page"),
    _column("Last Visit Page"),
    _column("Order Value", "number"),
    _column("No. of Items", "number"),
    _column("Conversion Window"),
    _column("Synced At", "date"),
]

ADS_DEFAULT_TABS = [
    {
        "id": "overview", "label": "Ads", "columns": [
            "Campaign", "Status", "Spend", "Purchase Amt", "Purchases", "ROAS", "CPA", "CTR",
        ],
    }, {
        "id": "conversions", "label": "Conversions", "columns": [
            "Source System", "Source", "Paid Rows", "Spend", "Purchases", "Orders",
            "Purchase Value", "ROAS", "CPA",
        ],
    }, {
        "id": "order-tracking", "label": "Order Tracking", "columns": [
            "Order", "1st Visit Page", "Last Visit Page", "Order Value", "No. of Items",
            "Conversion Window",
        ],
    },
]

SOP_COLUMNS: list[dict[str, Any]] = [
    _column("SOP Row Key", required=True),
    _column("_SOP Source", filterable=True),
    _column("_SOP Tab", filterable=True),
    _column("_SOP Children"),
    _column("_SOP Procedure"),
    _column("_SOP Resource"),
    _column("Procedure ID", filterable=True),
    _column("Task"),
    _column("Parent Task"),
    _column("Subtask"),
    _column("Level", filterable=True),
    _column("Department", filterable=True),
    _column("Description"),
    _column("Owner", filterable=True),
    _column("Assignees", filterable=True),
    _column("Doer", filterable=True),
    _column("Spot Checker", filterable=True),
    _column("Frequency", filterable=True),
    _column("Length"),
    _column("Recommended Next Step"),
    _column("Systems"),
    _column("Inputs"),
    _column("Procedure Steps"),
    _column("Quick Steps"),
    _column("Validation"),
    _column("Stop Conditions"),
    _column("Approval Gate"),
    _column("Source Library", filterable=True),
    _column("Today", filterable=True),
    _column("Priority", filterable=True),
    _column("Status", filterable=True),
    _column("Access Requirements"),
    _column("Videos"),
    _column("Notes"),
    _column("Changes Required"),
    _column("Links", "url"),
    # Customer Service uses counts while other Tracker departments use checks,
    # so these shared day columns intentionally remain text rather than boolean.
    _column("Monday"),
    _column("Tuesday"),
    _column("Wednesday"),
    _column("Thursday"),
    _column("Friday"),
    _column("Saturday"),
    _column("Sunday"),
    _column("Completion Total", "number"),
    _column("Created At", "date"),
    _column("Created By", filterable=True),
    _column("Work Order ID"),
    _column("Workflow Type", filterable=True),
    _column("Style"),
    _column("Deadline", "date"),
    _column("Expected Hours", "number"),
    _column("Output Target", "number"),
    _column("Output Done", "number"),
    _column("Subtasks"),
    _column("Image Links"),
    _column("Video Links"),
    _column("Reference Links"),
    _column("Sync Status", filterable=True),
    _column("Department Synced", "boolean", filterable=True),
    _column("Log Synced", "boolean", filterable=True),
    _column("Sheet Row", "number"),
    _column("Source Tab", filterable=True),
    _column("Activity Date", "date"),
    _column("Synced At", "date"),
]

# Preserve the familiar SOP navigation while keeping every tab inside the
# shared custom-page tab/column model. Operators can add, rename, reorder or
# hide tabs later without introducing a second SOP-only tab system.
_SOP_DEPARTMENTS = [
    "Customer Service", "AI Team", "Content", "Finance", "Klaviyo", "Marketing",
    "Marketplaces", "Operations", "Remote", "Returns", "Reviews", "Shipping",
    "Social Media", "W List",
]


def _sop_tab_id(department: str) -> str:
    return "dept_" + "_".join(str(department).strip().lower().split())


_SOP_STANDARD_COLUMNS = [
    "Task", "Level", "Department", "Description", "Owner", "Doer", "Spot Checker",
    "Frequency", "Length", "Recommended Next Step", "Today", "Priority", "Status",
]

_SOP_LISTING_COLUMNS = [
    "Task", "Parent Task", "Subtask", "Level", "Description", "Owner",
    "Spot Checker", "Frequency", "Length", "Recommended Next Step", "Today", "Priority",
]
_SOP_TRACKER_COLUMNS = [
    "Task", "Owner", "Doer", "Spot Checker", "Access Requirements", "Videos",
    "Department", "Frequency", "Notes", "Priority", "Status", "Monday", "Tuesday",
    "Wednesday", "Thursday", "Friday", "Saturday", "Sunday", "Completion Total",
]
_SOP_AI_COLUMNS = ["Task", "Owner", "Changes Required", "Links", "Frequency", "Notes"]
_SOP_CUSTOM_TASK_COLUMNS = [
    "Created At", "Work Order ID", "Task", "Workflow Type", "Department", "Style",
    "Assignees", "Created By", "Priority", "Status", "Deadline", "Description",
    "Subtasks", "Image Links", "Video Links", "Reference Links", "Expected Hours",
    "Output Target", "Output Done", "Sync Status", "Department Synced", "Log Synced",
]

_SOP_LIBRARY_COLUMNS = [
    "Procedure ID", "Task", "Department", "Description", "Owner", "Spot Checker",
    "Frequency", "Systems", "Inputs", "Procedure Steps", "Quick Steps",
    "Validation", "Stop Conditions", "Approval Gate", "Source Library",
]

_SOP_MAIN_RESOURCE_COLUMNS = [
    "Task", "Department", "Description", "Owner", "Status", "Links", "Source Library",
]

_SOP_MAIN_TABS = [
    {"id": "main_all", "label": "All procedures", "columns": _SOP_LIBRARY_COLUMNS},
    {"id": "main_retail", "label": "Retail customer service", "columns": _SOP_LIBRARY_COLUMNS},
    {"id": "main_listings", "label": "Catalog & listings", "columns": _SOP_LIBRARY_COLUMNS},
    {"id": "main_shipping", "label": "Shipping & warehouse", "columns": _SOP_LIBRARY_COLUMNS},
    {"id": "main_wholesale", "label": "Wholesale operations", "columns": _SOP_LIBRARY_COLUMNS},
    {"id": "main_reporting", "label": "Reporting & ad-hoc", "columns": _SOP_LIBRARY_COLUMNS},
    {"id": "main_visuals", "label": "Screenshot library", "columns": _SOP_MAIN_RESOURCE_COLUMNS},
    {"id": "main_ownership", "label": "People & oversight", "columns": _SOP_MAIN_RESOURCE_COLUMNS},
    {"id": "main_setup", "label": "Rules & readiness", "columns": _SOP_MAIN_RESOURCE_COLUMNS},
    {"id": "main_sources", "label": "Knowledge & sources", "columns": _SOP_MAIN_RESOURCE_COLUMNS},
]


# These are the source views on the original SOP Overview, in the same order.
# They still use the common managed-tab implementation so users can add their
# own tabs and reuse/reorder columns without creating another renderer.
SOP_DEFAULT_TABS = [
    {"id": "all_departments", "label": "All Departments", "columns": _SOP_TRACKER_COLUMNS},
    {"id": "listings", "label": "Listings", "columns": _SOP_LISTING_COLUMNS},
    {"id": "dept_customer_service", "label": "Customer Service", "columns": _SOP_TRACKER_COLUMNS},
    {"id": "wholesale_cs", "label": "Wholesale Customer Service", "columns": _SOP_LISTING_COLUMNS},
    *[
        {"id": _sop_tab_id(department), "label": department, "columns": _SOP_AI_COLUMNS if department == "AI Team" else _SOP_TRACKER_COLUMNS}
        for department in _SOP_DEPARTMENTS[1:]
    ],
    {"id": "first_overview", "label": "First Overview", "columns": _SOP_STANDARD_COLUMNS},
    {"id": "custom_tasks", "label": "Custom Task", "columns": _SOP_CUSTOM_TASK_COLUMNS},
    {"id": "new_overview_retail", "label": "Retail customer service", "columns": _SOP_LIBRARY_COLUMNS},
    {"id": "new_overview_wholesale", "label": "Wholesale operations", "columns": _SOP_LIBRARY_COLUMNS},
    *_SOP_MAIN_TABS,
]


def project_product_analytics_row(
    item: dict[str, Any], window: str, provider_ids: set[str], headers: set[str],
) -> None:
    """Project one saved Product analytics window into generic display fields."""
    def payload(column: str) -> dict[str, Any]:
        try:
            decoded = json.loads(str(item.get(column) or "{}"))
        except (TypeError, ValueError):
            decoded = {}
        selected = decoded.get(window, {}) if isinstance(decoded, dict) else {}
        return selected if isinstance(selected, dict) else {}

    def number(value: Any) -> float:
        try:
            result = float(value or 0)
            return result if result == result and abs(result) != float("inf") else 0
        except (TypeError, ValueError):
            return 0

    def metric(window_values: dict[str, Any], key: str, legacy: str, generic: str) -> Any:
        if key in window_values:
            return window_values[key]
        if legacy in item and item[legacy] not in (None, ""):
            return item[legacy]
        # Generic values from older syncs represent 30 days only. Never reuse
        # them for a different window, or invent a zero for unavailable data.
        return item.get(generic, "") if window == "30d" else ""

    ga4 = payload("_Product GA4 Windows")
    sales = payload("_Product Sales Windows")
    returns = payload("_Product Return Windows")
    views_value = metric(ga4, "views", f"GA4 Views {window}", "Views")
    sold_value = metric(sales, "sold", f"Sold {window}", "Sold")
    retail_sold_value = metric(sales, "retail_sold", f"Retail Sold {window}", "Retail Sold")
    returned_value = metric(returns, "returned", f"Returned {window}", "Return No")

    def display(value: Any) -> str:
        return "" if value is None else str(value)

    if "ga4.products" in provider_ids and "Views" in headers:
        item["Views"] = display(views_value)
    if "shopify.products" in provider_ids:
        for target, value in (
            ("Sold", sold_value), ("Retail Sold", retail_sold_value),
            ("Best Color", metric(sales, "best_color", f"Best Color {window}", "Best Color")),
            ("Best Size", metric(sales, "best_size", f"Best Size {window}", "Best Size")),
        ):
            if target in headers:
                item[target] = display(value)
        if "Days of Inventory" in headers:
            sold = number(retail_sold_value)
            stock = item.get("Stock", item.get("TDO Inventory"))
            days = {"30d": 30, "60d": 60, "90d": 90, "12m": 365}.get(window)
            item["Days of Inventory"] = (
                str(round(max(0, number(stock)) * days / sold, 1))
                if sold > 0 and stock not in (None, "") and days else ""
            )
    if "database.products" in provider_ids:
        if "Return No" in headers:
            item["Return No"] = display(returned_value)
        if "Return" in headers:
            rate = metric(returns, "return_rate", f"Return Rate {window}", "Return")
            if rate in (None, "") and returned_value not in (None, "") and sold_value not in (None, ""):
                sold = number(sold_value)
                rate = (number(returned_value) / sold * 100) if sold > 0 else ""
            item["Return"] = display(rate)
    if "Conversion Rate" in headers and {"ga4.products", "shopify.products"}.issubset(provider_ids):
        views = number(views_value)
        item["Conversion Rate"] = (
            str(number(sold_value) / views * 100)
            if views > 0 and sold_value not in (None, "") else ""
        )
    if "gmc.products" in provider_ids:
        status = str(item.get("GMC Approval") or item.get("Approval") or "unknown").strip().lower()
        status_rows = number(item.get("_Product GMC Status Rows"))
        labels = {
            "approved": "Approved", "partial": "Partial", "disapproved": "Disapproved",
            "pending": "Pending", "unknown": "Unknown" if status_rows > 0 else "No GMC Data",
        }
        label = labels.get(status, status.title() if status else "No GMC Data")
        if "Approval" in headers:
            item["Approval"] = label
        if "GMC Approval" in headers:
            item["GMC Approval"] = label


def _product_dashboard_rows(limit: int | None = None) -> list[dict[str, Any]]:
    from services.dashboard_visibility import visible_sql_for
    from services.product_data_db import open_product_data_db

    conn = open_product_data_db()
    try:
        predicate = visible_sql_for(conn)
        query = f"SELECT * FROM dashboard WHERE {predicate} ORDER BY id"
        params: tuple[Any, ...] = ()
        if limit is not None:
            query += " LIMIT ?"
            params = (max(1, int(limit)),)
        rows = [dict(row) for row in conn.execute(query, params).fetchall()]
        # Shopify's house-vendor rows represent one catalogue: combine The
        # Dress Outlet and Kos Couture as Master Products. Prefer an existing
        # enriched Master row, then fill any missing store fields from its raw
        # house rows. Other vendors remain independent when no house row exists.
        house_names = {"master products", "the dress outlet", "kos couture"}
        house_by_style: dict[str, list[dict[str, Any]]] = {}
        for item in rows:
            style = str(_value(item, "style") or "").strip().casefold()
            vendor = str(_value(item, "vendor") or "").strip().casefold()
            if style and vendor in house_names:
                house_by_style.setdefault(style, []).append(item)

        canonical_house: dict[str, dict[str, Any]] = {}
        for style, candidates in house_by_style.items():
            preferred = next(
                (item for item in candidates if str(_value(item, "vendor") or "").strip().casefold() == "master products"),
                candidates[0],
            )
            combined = dict(preferred)
            for candidate in candidates:
                for key, value in candidate.items():
                    if (combined.get(key) is None or combined.get(key) == "") and value is not None and value != "":
                        combined[key] = value
            combined["vendor"] = "Master Products"
            canonical_house[style] = combined

        result: list[dict[str, Any]] = []
        emitted_house: set[str] = set()
        for item in rows:
            style = str(_value(item, "style") or "").strip().casefold()
            if style in canonical_house:
                if style not in emitted_house:
                    result.append(canonical_house[style])
                    emitted_house.add(style)
                continue
            result.append(item)
        return result
    finally:
        conn.close()


def _value(row: dict[str, Any], *names: str, default: Any = "") -> Any:
    # Product dashboard keys already use stable lowercase names. Fast-path
    # exact matches and only allocate a case-folded lookup for legacy aliases.
    for name in names:
        if name in row and row[name] is not None:
            return row[name]
    lookup = {str(key).casefold(): value for key, value in row.items()}
    for name in names:
        value = lookup.get(name.casefold())
        if value is not None:
            return value
    return default


def _number(value: Any, default: float = 0) -> float:
    try:
        result = float(value)
        return result if result == result else default
    except (TypeError, ValueError):
        return default


def _date_only(value: Any) -> str:
    """Return a database-safe date, ignoring status text in Sheet date cells."""
    raw = str(value or "").strip()
    if not raw:
        return ""
    iso_candidate = raw[:10]
    try:
        return date.fromisoformat(iso_candidate).isoformat()
    except ValueError:
        pass
    for pattern in ("%m/%d/%Y", "%m/%d/%y", "%d/%m/%Y", "%d-%m-%Y"):
        try:
            return datetime.strptime(raw, pattern).date().isoformat()
        except ValueError:
            continue
    return ""


def _wholesale_price(row: dict[str, Any]) -> float:
    preferred = [_number(_value(row, f"{store}_price", f"{store.upper()} Price")) for store in ("wdo", "kos")]
    preferred = [value for value in preferred if value > 0]
    if preferred:
        return min(preferred)
    immediate = _number(_value(row, "im_price", "IM Price"))
    return immediate if immediate > 0 else 0


def _price_diff(row: dict[str, Any]) -> str:
    prices = [_number(_value(row, f"{store}_price", f"{store.upper()} Price")) for store in ("wdo", "kos", "im")]
    prices = [value for value in prices if value > 0]
    if not prices:
        return "No wholesale prices"
    return "Synced" if len(prices) == 1 or all(abs(value - prices[0]) < 0.001 for value in prices) else "Mismatch"


def _listing_status(row: dict[str, Any]) -> str:
    missing: list[str] = []
    draft: list[str] = []
    for store, label in (("tdo", "TDO"), ("wdo", "WDO"), ("kos", "KOS"), ("im", "IM")):
        product_id = str(_value(row, f"{store}_product_id") or "").strip()
        status = str(_value(row, f"{store}_status") or "").strip().lower()
        if not product_id or status in {"", "none"}:
            missing.append(label)
        elif status == "draft":
            draft.append(label)
    faire_status = str(_value(row, "faire_status") or "").strip()
    faire_link = str(_value(row, "faire_store_link") or "").strip()
    faire_lower = faire_status.lower()
    warnings: list[str] = []
    if not faire_link and not ("publish" in faire_lower and "unpublish" not in faire_lower):
        if not faire_status or faire_lower == "none":
            missing.append("Faire")
        elif "unpublish" in faire_lower:
            warnings.append("Faire Unpublished")
        elif "publish" not in faire_lower:
            warnings.append(f"Faire {faire_status}")
    if not missing and not draft and not warnings:
        return "Synced"
    parts = [
        f"Missing on {', '.join(missing)}" if missing else "",
        f"Draft on {', '.join(draft)}" if draft else "",
        *warnings,
    ]
    return ", ".join(part for part in parts if part)


def _shopify_products(config: dict[str, Any]) -> list[dict[str, Any]]:
    from routes.products import _store_product_key, _store_variant_stats

    # Creation needs only enough rows to paint the first table page. The full
    # provider run follows in the background and continues merging every style.
    dashboard_rows = _product_dashboard_rows(limit=100 if config.get("_bootstrap_only") else None)
    with get_db() as conn:
        variant_summaries, variant_gaps = _store_variant_stats(conn, dashboard_rows)
    records: list[dict[str, Any]] = []
    for row in dashboard_rows:
        record: dict[str, Any] = {
            "Style Number": _value(row, "style"), "Image": _value(row, "image_url"),
            "Vendor": _value(row, "vendor"), "Created At": _value(row, "created_at"), "Tags": _value(row, "tags"),
        }
        for store, key in (("TDO", "tdo"), ("WDO", "wdo"), ("KOS", "kos"), ("IM", "im")):
            record.update({
                f"{store} Product ID": _value(row, f"{key}_product_id"),
                f"{store} Product URL": _value(row, f"{key}_store_link"),
                f"{store} Admin URL": _value(row, f"{key}_admin_link"),
                f"{store} Status": _value(row, f"{key}_status"),
                f"{store} Price": _value(row, f"{key}_price", default=0),
                f"{store} Compare At": _value(row, f"{key}_compare_at", default=0),
            })
        days_inventory_sold = _number(_value(row, "merch_sold_30", "merch_sold"))
        record.update({
            "Faire Status": _value(row, "faire_status"), "Faire Price": _value(row, "faire_price", default=0),
            "Faire Compare At": _value(row, "faire_compare_at", default=0),
            "Faire IM Status": _value(row, "faire_im_status"), "Faire IM Price": _value(row, "faire_im_price", default=0),
            "Faire IM Compare At": _value(row, "faire_im_compare_at", default=0),
            "TDO Inventory": _value(row, "total_inventory", default=0),
        })
        for store, label in (("tdo", "TDO"), ("wdo", "WDO"), ("kos", "KOS"), ("im", "IM"), ("faire", "Faire"), ("faire_im", "Faire IM")):
            product_key = _store_product_key(row, store)
            summary = variant_summaries.get((str(product_key), store), {}) if product_key else {}
            if summary.get("inventory") is not None:
                record[f"{label} Inventory"] = summary["inventory"]
            if summary.get("price") is not None:
                record[f"{label} Price"] = summary["price"]
        record["Inventory Issues"] = json.dumps(
            variant_gaps.get(str(_value(row, "style")), {}), ensure_ascii=False, separators=(",", ":")
        )
        record.update({
            "Retail": record.get("TDO Price") or 0,
            "Wholesale": _wholesale_price(record),
            "Price Diff": _price_diff(record),
            "Stock": record.get("TDO Inventory") or 0,
            "Days of Inventory": round(
                max(0, _number(record.get("TDO Inventory"))) * 30 / days_inventory_sold,
                1,
            ) if days_inventory_sold > 0 else "",
            "TDO Status": _value(row, "tdo_status"),
            "Status": _listing_status(row),
        })
        for index in range(5):
            aliases = (f"google_shopping_label_{index}", f"custom_label_{index}")
            if index == 0:
                aliases += ("custom_google_label", "custom_label", "google_custom_label")
            record[f"Google Label {index}"] = _value(row, *aliases)
        sales_windows: dict[str, dict[str, Any]] = {}
        for window, sold_sources, retail_sources, color, size in (
            ("30d", ("units_sold_30d",), ("merch_sold_30", "merch_sold"), "most_sold_color", "most_sold_size"),
            ("60d", ("units_sold_60d",), ("merch_sold_60",), "most_sold_color_60d", "most_sold_size_60d"),
            ("90d", ("units_sold_90d",), ("merch_sold_90",), "most_sold_color_90d", "most_sold_size_90d"),
            ("12m", ("sold_12", "units_sold_12m", "units_sold_1yr"), ("merch_sold_12m",), "most_sold_color_12m", "most_sold_size_12m"),
        ):
            sales_windows[window] = {
                "sold": _value(row, *sold_sources, default=""),
                "retail_sold": _value(row, *retail_sources, default=""),
                "best_color": _value(row, color), "best_size": _value(row, size),
            }
        record.update({
            "Sold": sales_windows["30d"]["sold"], "Retail Sold": sales_windows["30d"]["retail_sold"],
            "Best Color": sales_windows["30d"]["best_color"], "Best Size": sales_windows["30d"]["best_size"],
            "_Product Sales Windows": json.dumps(sales_windows, ensure_ascii=False, separators=(",", ":")),
        })
        records.append(record)
    return records


def _ga4_products(_config: dict[str, Any]) -> list[dict[str, Any]]:
    fields = (("30d", ("pageviews_30d",)), ("60d", ("pageviews_60d",)), ("90d", ("pageviews_90d",)), ("12m", ("view_12mnd", "pageviews_12m", "pageviews_1yr")))
    records = []
    for row in _product_dashboard_rows():
        windows = {window: {"views": _value(row, *sources, default="")} for window, sources in fields}
        records.append({
            "Style Number": _value(row, "style"), "Views": windows["30d"]["views"],
            "_Product GA4 Windows": json.dumps(windows, ensure_ascii=False, separators=(",", ":")),
        })
    return records


def _database_products(_config: dict[str, Any]) -> list[dict[str, Any]]:
    from routes.products import _load_product_semrush_metrics, _product_semrush_path
    from services.reviews_service import get_product_review_summary_map

    dashboard_rows = _product_dashboard_rows()
    reviews = get_product_review_summary_map(autoload=False)
    with get_db() as conn:
        semrush = _load_product_semrush_metrics(conn)
        try:
            costs = {str(item["style_number"]): item["cost"] for item in conn.execute("SELECT style_number, cost FROM product_costs WHERE cost IS NOT NULL").fetchall()}
        except Exception:
            costs = {}
        tags: dict[str, list[str]] = {}
        for row in conn.execute("SELECT style_number, tag FROM internal_product_tags ORDER BY tag COLLATE NOCASE").fetchall():
            tags.setdefault(str(row["style_number"]), []).append(str(row["tag"]))
    records = []
    for row in dashboard_rows:
        style = str(_value(row, "style") or "").strip()
        url = str(_value(row, "tdo_store_link", "wdo_store_link", "kos_store_link", "im_store_link") or "")
        path = _product_semrush_path(url)
        metric = semrush.get(path, {})
        review = reviews.get(style.upper(), {})
        record = {
            "Style Number": style, "Total Reviews": review.get("count") or 0,
            "Average Rating": review.get("average_rating") or 0,
            "Semrush Volume": metric.get("volume", ""), "Semrush Position": metric.get("position", ""),
            "Semrush Previous Position": metric.get("previous_position", ""),
            "Semrush Rank Change": metric.get("rank_change", ""),
            "Semrush Keyword Count": metric.get("keyword_count", ""),
            "Listing Notes": _value(row, "notes"), "Internal Tags": ", ".join(tags.get(style, [])),
            "Avg Rating": review.get("average_rating") or 0, "Notes": _value(row, "notes"),
            "Volume": metric.get("volume", ""), "Position": metric.get("position", ""),
        }
        cost = costs.get(style)
        retail = _number(_value(row, "tdo_price"))
        wholesale = _wholesale_price(row)
        record.update({
            "Cost": cost if cost is not None else "",
            "Retail X": f"{retail / float(cost):.1f} x" if cost and retail > 0 else "",
            "Wholesale X": f"{wholesale / float(cost):.1f} x" if cost and wholesale > 0 else "",
        })
        return_windows: dict[str, dict[str, Any]] = {}
        for window in ("30d", "60d", "90d", "12m"):
            returned = _value(row, f"units_returned_{window}", f"returns_{window}", f"refunds_{window}", default="")
            rate = _value(row, f"return_rate_{window}", f"returns_rate_{window}", default="")
            return_windows[window] = {"returned": returned, "return_rate": rate}
        record.update({
            "Return No": return_windows["30d"]["returned"], "Return": return_windows["30d"]["return_rate"],
            "_Product Return Windows": json.dumps(return_windows, ensure_ascii=False, separators=(",", ":")),
        })
        records.append(record)
    return records


def _gmc_products(_config: dict[str, Any]) -> list[dict[str, Any]]:
    from routes.products import _gmc_summaries_for_row, _load_gmc_tdo_issue_summary, _merge_gmc_summaries

    summaries = _load_gmc_tdo_issue_summary()
    records = []
    for raw in _product_dashboard_rows():
        # The existing helper accepts sqlite.Row semantics; a dict provides the
        # same key access used by that function.
        summary = _merge_gmc_summaries(_gmc_summaries_for_row(raw, summaries))
        status = str(summary.get("gmc_approval_status") or "unknown").lower()
        status_rows = int(summary.get("gmc_status_rows") or 0)
        approval = "No GMC Data" if status == "unknown" and status_rows == 0 else status.title()
        records.append({
            "Style Number": _value(raw, "style"), "Approval": approval,
            "GMC Approval": approval, "_Product GMC Status Rows": status_rows,
            "GMC Issues": summary.get("gmc_issue_count", 0), "GMC Warnings": summary.get("gmc_warning_count", 0),
            "GMC Affected Variants": summary.get("gmc_affected_variants", 0),
            "GMC Shopping Approved": summary.get("gmc_shopping_approved_count", 0),
            "GMC Shopping Disapproved": summary.get("gmc_shopping_disapproved_count", 0),
            "GMC Shopping Pending": summary.get("gmc_shopping_pending_count", 0),
            "GMC Local Disapproved": summary.get("gmc_local_disapproved_count", 0),
            "GMC Top Codes": ", ".join(str(item.get("code") or "") for item in summary.get("gmc_top_codes", [])),
            "GMC Top Issues": " | ".join(str(item.get("description") or "") for item in summary.get("gmc_top_issues", [])),
        })
    return records


def _condition_text(rule: dict[str, Any]) -> str:
    column = str(rule.get("column") or "").replace("_", " ").title()
    relation = str(rule.get("relation") or "").replace("_", " ").lower()
    condition = str(rule.get("condition") or "").strip()
    return " ".join(part for part in (column, relation, condition) if part).strip()


def _conditions(raw: Any) -> tuple[str, str, str]:
    try:
        rules = json.loads(raw or "[]") if isinstance(raw, str) else (raw or [])
    except (TypeError, ValueError):
        rules = []
    tag_values: list[str] = []
    inventory_values: list[str] = []
    other_values: list[str] = []
    for rule in rules:
        if not isinstance(rule, dict):
            continue
        value = _condition_text(rule)
        if not value:
            continue
        column = str(rule.get("column") or "").upper()
        if "TAG" in column:
            tag_values.append(value)
        elif any(token in column for token in ("INVENTORY", "STOCK", "AVAILABLE")):
            inventory_values.append(value)
        else:
            other_values.append(value)
    return (
        " + ".join(tag_values),
        " + ".join(inventory_values),
        " + ".join(other_values),
    )


def _collection_vendors(raw: Any) -> str:
    """Extract explicit vendor rules without guessing from collection products."""
    try:
        rules = json.loads(raw or "[]") if isinstance(raw, str) else (raw or [])
    except (TypeError, ValueError):
        rules = []
    vendors: list[str] = []
    for rule in rules:
        if not isinstance(rule, dict) or str(rule.get("column") or "").upper() != "VENDOR":
            continue
        value = str(rule.get("condition") or "").strip()
        if value and value not in vendors:
            vendors.append(value)
    return ", ".join(vendors)


def _collection_rows(store: str | None = None) -> list[dict[str, Any]]:
    from services.collection_sync import list_collections

    return list_collections(store_name=store).get("rows", [])


def _collection_sheet_paths(config: dict[str, Any]) -> set[str] | None:
    sheet_url = str(config.get("sheet_url") or "").strip()
    if not sheet_url:
        return None
    from services.collection_sync import collection_paths_from_semrush_sheet

    return collection_paths_from_semrush_sheet(sheet_url)


def _collection_sheet_urls(config: dict[str, Any]) -> dict[str, str] | None:
    sheet_url = str(config.get("sheet_url") or "").strip()
    if not sheet_url:
        return None
    from services.collection_sync import collection_urls_from_semrush_sheet

    return collection_urls_from_semrush_sheet(sheet_url)


def _filter_collection_records(records: list[dict[str, Any]], allowed_paths: set[str] | None) -> list[dict[str, Any]]:
    if allowed_paths is None:
        return records
    from services.collection_sync import _collection_path_key

    return [record for record in records if _collection_path_key(str(record.get("Collection URL") or "")) in allowed_paths]


def _shopify_collections(config: dict[str, Any]) -> list[dict[str, Any]]:
    from services.collection_sync import (
        configured_shopify_store_names, sync_all_shopify_collections, sync_first_shopify_collection_store,
    )

    # Shopify owns the collection row set. Stores are discovered from the
    # credential catalog and synchronized sequentially in 100-row API pages.
    if config.get("_bootstrap_only"):
        sync_first_shopify_collection_store()
    elif not config.get("_cached_only"):
        sync_all_shopify_collections()
    active_stores = set(configured_shopify_store_names())
    records = []
    for row in _collection_rows():
        if str(row.get("store_name") or "").lower() not in active_stores:
            continue
        first, second, additional = _conditions(row.get("condition_json"))
        records.append({
            "Collection URL": row.get("url") or "",
            "Image": row.get("image_url") or "",
            "Collection": row.get("name") or "",
            "Store": str(row.get("store_name") or "").upper(),
            "Products": row.get("product_count") or 0,
            "Collection Type": row.get("collection_type") or "",
            "Sales Channels": row.get("sales_channels") or "",
            "Tags Condition": first,
            "Inventory Conditions": second,
            "Additional Conditions": additional,
            "Image Alt": row.get("image_alt") or "",
            "Image Alt Available": bool(row.get("image_alt_available")),
            "Shopify Updated At": row.get("updated_at_shopify") or "",
            "Shopify Synced At": row.get("synced_at") or "",
        })
    return records


def _collection_metric_target(metric_url: Any, collection_rows: list[dict[str, Any]]) -> str:
    """Resolve an analytics URL to one cached Shopify collection without cross-store collisions."""
    from services.collection_sync import _collection_path_key, _collection_url_key

    full_key = _collection_url_key(str(metric_url or ""))
    if full_key:
        exact = [str(row.get("url") or "") for row in collection_rows if _collection_url_key(row.get("url")) == full_key]
        if len(exact) == 1:
            return exact[0]
    path = _collection_path_key(str(metric_url or ""))
    matches = [str(row.get("url") or "") for row in collection_rows if _collection_path_key(row.get("url")) == path]
    return matches[0] if path and len(matches) == 1 else ""


def _ga4_collections(config: dict[str, Any]) -> list[dict[str, Any]]:
    """Fetch every supported GA4 window and enrich the cached Shopify catalog."""
    from services.collection_sync import GA4_WINDOWS, _collection_path_key
    from services.ga4_service import fetch_top_organic_collections

    collection_rows = _collection_rows()
    end = date.today() - timedelta(days=1)
    synced_at = datetime.now(timezone.utc).isoformat()
    records_by_url: dict[str, dict[str, Any]] = {}
    cache_updates: list[tuple[int, int, int, int, str]] = []

    # Fetch each period once. The results are cached on the shared Shopify
    # collection rows, then the data endpoint projects the selected period into
    # the existing generic GA4 columns without exposing extra table columns.
    for days in GA4_WINDOWS:
        start = end - timedelta(days=days - 1)
        previous_end = start - timedelta(days=1)
        previous_start = previous_end - timedelta(days=days - 1)
        current = fetch_top_organic_collections(start.isoformat(), end.isoformat(), limit=10000)
        previous = fetch_top_organic_collections(previous_start.isoformat(), previous_end.isoformat(), limit=10000)
        current_ranked = sorted(current, key=lambda row: (-int(row.get("pageviews") or 0), _collection_path_key(row.get("url"))))
        previous_ranked = sorted(previous, key=lambda row: (-int(row.get("pageviews") or 0), _collection_path_key(row.get("url"))))
        current_rank = {_collection_path_key(row.get("url")): index + 1 for index, row in enumerate(current_ranked)}
        previous_rank = {_collection_path_key(row.get("url")): index + 1 for index, row in enumerate(previous_ranked)}

        for metric_row in current:
            path = _collection_path_key(metric_row.get("url"))
            collection_url = _collection_metric_target(metric_row.get("url"), collection_rows)
            if not path or not collection_url:
                continue
            rank = current_rank[path]
            views = int(metric_row.get("pageviews") or 0)
            rank_change = previous_rank[path] - rank if path in previous_rank else 0
            cache_updates.append((days, views, rank, rank_change, collection_url))
            if days == 30:
                records_by_url[collection_url] = {
                    "Collection URL": collection_url,
                    "GA4 Ranking": rank,
                    "GA4 Rank Change": rank_change,
                    "GA4 Views": views,
                    "GA4 Synced At": synced_at,
                }

    if cache_updates:
        with get_db(write=True) as conn:
            for days, views, rank, rank_change, collection_url in cache_updates:
                assignments = (
                    f"ga4_views_{days} = ?, ga4_rank_{days} = ?, "
                    f"ga4_rank_change_{days} = ?, ga4_synced_at = ?"
                )
                values: tuple[Any, ...] = (views, rank, rank_change, synced_at)
                if days == 30:
                    assignments += ", ga4_views = ?, ga4_rank = ?, ga4_rank_change = ?"
                    values += (views, rank, rank_change)
                conn.execute(
                    f"UPDATE collection SET {assignments} WHERE lower(rtrim(url, '/')) = lower(rtrim(?, '/'))",
                    (*values, collection_url),
                )

    return list(records_by_url.values())


def _semrush_collections(config: dict[str, Any]) -> list[dict[str, Any]]:
    from services.collection_sync import sync_collection_semrush_metrics

    sync_collection_semrush_metrics(store_name=None, source="google_sheet", sheet_url=str(config.get("sheet_url") or "").strip() or None)
    records = []
    for row in _collection_rows():
        if not row.get("semrush_synced_at"):
            continue
        record: dict[str, Any] = {
            "Collection URL": row.get("url") or "",
            "Semrush Ranking": row.get("semrush_rank") or 0,
            "Semrush Rank Change": row.get("semrush_rank_change") or 0,
            "Semrush Views": row.get("semrush_views") or 0,
            "Semrush Synced At": row.get("semrush_synced_at") or "",
        }
        records.append(record)
    return records


def _klaviyo_messages(_config: dict[str, Any]) -> list[dict[str, Any]]:
    """Return one canonical row per Klaviyo message from the local sync cache.

    Klaviyo stores daily metric buckets. Aggregating here keeps custom-page
    synchronization bounded to one row per message and prevents pagination or
    UI filtering from producing partial rates.
    """
    with get_db() as conn:
        available = {
            str(row["name"])
            for row in conn.execute("PRAGMA table_info(klaviyo_message_performance)").fetchall()
        }
        if not available:
            return []

        def value(column: str, fallback: str) -> str:
            return f'p."{column}"' if column in available else fallback

        message_id = value("message_id", "NULL")
        opened = value("opened", "0")
        clicked = value("clicked", "0")
        unsubscribed = value("unsubscribed", "0")
        status = value("status", "NULL")
        query = f"""
            WITH normalized AS (
                SELECT
                    COALESCE(NULLIF(TRIM({message_id}), ''),
                        'legacy:' || COALESCE(p.message_type, '') || ':' ||
                        COALESCE(p.attribute_name, '') || ':' || COALESCE(p.message_name, '')
                    ) AS record_key,
                    p.*,
                    COALESCE({opened}, 0) AS metric_opened,
                    COALESCE({clicked}, 0) AS metric_clicked,
                    COALESCE({unsubscribed}, 0) AS metric_unsubscribed,
                    {status} AS metric_status
                FROM klaviyo_message_performance p
                WHERE COALESCE(TRIM(p.message_name), '') != ''
                  AND p.message_name NOT LIKE 'Flow Msg %'
                  AND NOT (p.message_name LIKE 'Campaign 01%' AND LENGTH(p.message_name) = 35)
            ),
            ranked_dates AS (
                SELECT record_key, date,
                       ROW_NUMBER() OVER (
                           PARTITION BY record_key ORDER BY COALESCE(delivered, 0) DESC, date ASC
                       ) AS rank
                FROM normalized
            ),
            totals AS (
                SELECT
                    record_key,
                    MAX(NULLIF(TRIM(message_id), '')) AS message_id,
                    MAX(message_name) AS message_name,
                    MAX(attribute_name) AS attribute_name,
                    MAX(message_type) AS message_type,
                    MAX(metric_status) AS status,
                    MAX(subject_line) AS subject_line,
                    MAX(preview_image) AS preview_image,
                    MAX(top_clicked_url) AS top_clicked_url,
                    MAX(date) AS last_activity,
                    MAX(imported_at) AS imported_at,
                    SUM(COALESCE(delivered, 0)) AS delivered,
                    SUM(metric_opened) AS opened,
                    SUM(metric_clicked) AS clicked,
                    SUM(metric_unsubscribed) AS unsubscribed,
                    SUM(COALESCE(revenue_generated, 0)) AS revenue,
                    SUM(COALESCE(bounced, 0)) AS bounced,
                    SUM(COALESCE(spam_complaints, 0)) AS spam,
                    SUM(COALESCE(skipped_sends, 0)) AS skipped
                FROM normalized
                GROUP BY record_key
            )
            SELECT totals.*, ranked_dates.date AS sent_date
            FROM totals
            LEFT JOIN ranked_dates
              ON ranked_dates.record_key = totals.record_key AND ranked_dates.rank = 1
            ORDER BY sent_date DESC, message_name COLLATE NOCASE
        """
        rows = [dict(row) for row in conn.execute(query).fetchall()]

    def rate(numerator: Any, denominator: Any) -> float:
        try:
            base = float(denominator or 0)
            return round(float(numerator or 0) / base * 100, 2) if base > 0 else 0.0
        except (TypeError, ValueError):
            return 0.0

    records: list[dict[str, Any]] = []
    for row in rows:
        delivered = int(row.get("delivered") or 0)
        revenue = round(float(row.get("revenue") or 0), 2)
        open_rate = rate(row.get("opened"), delivered)
        click_rate = rate(row.get("clicked"), delivered)
        unsub_rate = rate(row.get("unsubscribed"), delivered)
        records.append({
            "Message ID": row.get("message_id") or row["record_key"],
            "Preview": row.get("preview_image") or "",
            "Message": row.get("message_name") or "",
            "Message Name": row.get("message_name") or "",
            "Attribute": row.get("attribute_name") or "",
            "Parent": row.get("attribute_name") or "",
            "Type": row.get("message_type") or "",
            "Status": row.get("status") or "",
            "Subject": row.get("subject_line") or "",
            "Sent Date": row.get("sent_date") or "",
            "Last Activity": row.get("last_activity") or "",
            "Delivered": delivered,
            "Opened": int(row.get("opened") or 0),
            "Open Rate": open_rate,
            "Open Rate %": open_rate,
            "Clicked": int(row.get("clicked") or 0),
            "Click Rate": click_rate,
            "Click Rate %": click_rate,
            "Revenue": revenue,
            "Revenue per Delivered": round(revenue / delivered, 2) if delivered > 0 else 0.0,
            "Unsubscribed": int(row.get("unsubscribed") or 0),
            "Unsub": unsub_rate,
            "Unsubscribe Rate %": unsub_rate,
            "Bounced": int(row.get("bounced") or 0),
            "Bounce Rate %": rate(row.get("bounced"), delivered),
            "Spam": int(row.get("spam") or 0),
            "Spam Complaints": int(row.get("spam") or 0),
            "Spam Rate %": rate(row.get("spam"), delivered),
            "Skipped": int(row.get("skipped") or 0),
            "Skipped Sends": int(row.get("skipped") or 0),
            "Top Clicked URL": row.get("top_clicked_url") or "",
            "Synced At": row.get("imported_at") or "",
        })
    return records


def _meta_ads_campaigns(config: dict[str, Any]) -> list[dict[str, Any]]:
    """Reuse one Ads dashboard source as tab-scoped custom-page records."""
    from services.ads.meta_ads_service import _fetch_account_info, get_meta_gallery, get_overview
    from services.ads_service import fetch_conversions_live, fetch_shopify_conversion_orders

    mode = str(config.get("_ads_mode") or "campaigns")
    days = max(1, min(int(config.get("days") or 30), 365))
    end_date = datetime.now(timezone.utc).date()
    start_date = end_date - timedelta(days=days - 1)
    overview = get_overview(start_date.isoformat(), end_date.isoformat()) if mode == "campaigns" else {}
    gallery = get_meta_gallery(start_date.isoformat(), end_date.isoformat()) if mode == "creatives" else {}
    conversions = fetch_conversions_live(start_date, end_date) if mode == "conversions" else {}
    orders = fetch_shopify_conversion_orders(start_date, end_date) if mode == "orders" else {}
    account = overview.get("account") or (_fetch_account_info() if mode in {"campaigns", "creatives"} else {})
    account_details = {
        column: account[field]
        for column, field in (("_Ads Currency", "currency"), ("_Ads Timezone", "timezone"), ("_Ads Account Name", "name"))
        if account.get(field)
    }
    currency_suffix = f' {account["currency"]}' if account.get("currency") else ""

    # Database date columns intentionally accept YYYY-MM-DD only. Connection
    # run timestamps remain full UTC values in the shared Sync history.
    synced_at = datetime.now(timezone.utc).date().isoformat()
    records: list[dict[str, Any]] = []

    def campaign_type(name: str) -> str:
        normalized = name.casefold()
        if "retarget" in normalized or "retg" in normalized:
            return "Retargeting"
        if any(token in normalized for token in ("dpa", "catalog", "catalogue")):
            return "Catalog"
        if "asc" in normalized or "advantage+" in normalized:
            return "Prospecting (ASC)"
        return "Prospecting (Manual)"

    gallery_by_campaign: dict[str, list[dict[str, Any]]] = {}
    for ad in gallery.get("ads", []):
        campaign_id = str(ad.get("campaign_id") or "").strip()
        if campaign_id:
            gallery_by_campaign.setdefault(campaign_id, []).append(ad)

    def audience_label(ads: list[dict[str, Any]]) -> str:
        spend_by_gender = {"female": 0.0, "male": 0.0, "other": 0.0}
        spend_by_age: dict[str, float] = {}
        for ad in ads:
            demographics = ad.get("demographics") or {}
            for gender in spend_by_gender:
                spend_by_gender[gender] += float((demographics.get(gender) or {}).get("spend") or 0)
            for age, values in (demographics.get("age_groups") or {}).items():
                spend_by_age[str(age)] = spend_by_age.get(str(age), 0) + float((values or {}).get("spend") or 0)
        parts: list[str] = []
        if any(spend_by_gender.values()):
            parts.append(max(spend_by_gender, key=spend_by_gender.get).title())
        if spend_by_age:
            parts.append(max(spend_by_age, key=spend_by_age.get))
        return " · ".join(parts) or "Not reported"

    def compact_ad(ad: dict[str, Any]) -> dict[str, Any]:
        placements = ad.get("placements") or []
        placement_names = list(dict.fromkeys(
            f'{str(item.get("channel") or "").title()} / {str(item.get("position") or "").replace("_", " ").title()}'
            for item in placements if item.get("channel")
        ))
        post = ad.get("post_engagement") or {}
        spend = float(ad.get("spend") or 0)
        purchases = float(ad.get("purchases") or 0)
        return {
            "id": str(ad.get("id") or ""),
            "campaign_id": str(ad.get("campaign_id") or ""),
            "adset_id": str(ad.get("adset_id") or ""),
            "name": ad.get("name") or "Unknown Ad",
            "adset": ad.get("adset_name") or "Unknown Ad Set",
            "thumbnail": ad.get("thumbnail_url") or ad.get("image_url") or "",
            "landing_page": ad.get("landing_page_url") or "",
            "placement": ", ".join(placement_names),
            "spend": round(spend, 2),
            "views": int(ad.get("video_views") or 0),
            "likes": int(post.get("likes") or 0),
            "shares": int(post.get("shares") or 0),
            "clicks": int(ad.get("clicks") or 0),
            "purchases": purchases,
            "roas": float(ad.get("roas") or 0),
            "purchase_value": float(ad.get("purchase_value") or 0),
            "cpa": round(spend / purchases, 2) if purchases else None,
            "ctr": float(ad.get("ctr") or 0),
            "cpc": float(ad.get("cpc") or 0),
            "impressions": int(ad.get("impressions") or 0),
            "status": ad.get("effective_status") or "UNKNOWN",
            "frequency": float(ad.get("frequency") or 0),
            "audience": audience_label([ad]),
        }

    if mode == "creatives":
        for campaign_ads in gallery_by_campaign.values():
            if not campaign_ads:
                continue
            first_ad = campaign_ads[0]
            campaign_id = str(first_ad.get("campaign_id") or "").strip()
            campaign_name = str(first_ad.get("campaign_name") or "").strip()
            if not campaign_id and not campaign_name:
                continue
            compact_children = [compact_ad(ad) for ad in campaign_ads]
            placements = list(dict.fromkeys(
                placement
                for child in compact_children
                for placement in str(child["placement"] or "").split(", ")
                if placement
            ))
            landing_pages = list(dict.fromkeys(child["landing_page"] for child in compact_children if child["landing_page"]))
            records.append({
                **account_details,
                "Campaign ID": campaign_id or campaign_name,
                "_Ads Record Type": "ads",
                "_Ads Children": json.dumps(compact_children, separators=(",", ":")),
                "Ad / Creative": f"{len(campaign_ads)} ads",
                # The campaign row keeps one valid URL; every creative URL is
                # retained in the expandable child payload.
                "Landing Page": landing_pages[0] if landing_pages else "",
                "Placement / Position": ", ".join(placements[:3]),
                "Views": sum(child["views"] for child in compact_children),
                "Likes": sum(child["likes"] for child in compact_children),
                "Shares": sum(child["shares"] for child in compact_children),
                "Audience": audience_label(campaign_ads),
                "Synced At": synced_at,
            })
        return records

    for campaign in overview.get("campaigns", []):
        campaign_id = str(campaign.get("id") or "").strip()
        campaign_name = str(campaign.get("name") or "").strip()
        if not campaign_id and not campaign_name:
            continue
        spend = float(campaign.get("spend") or 0)
        purchases = float(campaign.get("purchases") or 0)
        daily_budget = float(campaign.get("daily_budget") or 0)
        lifetime_budget = float(campaign.get("lifetime_budget") or 0)
        records.append({
            **account_details,
            "Campaign ID": campaign_id or campaign_name,
            "_Ads Record Type": "ads",
            "Campaign": campaign_name,
            "Level": "Campaign",
            "Type": campaign_type(campaign_name),
            "Account ID": campaign.get("account_id") or "",
            "Status": campaign.get("effective_status") or "UNKNOWN",
            "Spend": spend,
            "Impressions": campaign.get("impressions") or 0,
            "Reach": campaign.get("reach") or 0,
            "Clicks": campaign.get("clicks") or 0,
            "CTR": campaign.get("ctr") or 0,
            "CPC": campaign.get("cpc") or 0,
            "CPM": campaign.get("cpm") or 0,
            "Frequency": campaign.get("frequency") or 0,
            "Freq": campaign.get("frequency") or 0,
            "Purchases": campaign.get("purchases") or 0,
            "Purchase Amt": campaign.get("purchase_value") or 0,
            "Purchase Value": campaign.get("purchase_value") or 0,
            "ROAS": campaign.get("roas") or 0,
            "CPA": round(spend / purchases, 2) if purchases else None,
            "Add to Cart": campaign.get("add_to_cart") or 0,
            "Content Views": campaign.get("view_content") or 0,
            "Daily Budget": campaign.get("daily_budget") or 0,
            "Lifetime Budget": campaign.get("lifetime_budget") or 0,
            "Budget Remaining": campaign.get("budget_remaining") or 0,
            "Budget": f"{daily_budget:,.0f}{currency_suffix} daily" if daily_budget else (f"{lifetime_budget:,.0f}{currency_suffix} life" if lifetime_budget else ""),
            "Audience Details": json.dumps(campaign.get("demographics") or {}, separators=(",", ":")),
            "Synced At": synced_at,
        })

    conversion_groups: dict[tuple[str, str], dict[str, float]] = {}
    for item in conversions.get("rows", []):
        system = str(item.get("source_system") or "unknown").strip().lower()
        source = str(item.get("source") or "unattributed").strip().lower()
        key = (system, source)
        group = conversion_groups.setdefault(key, {
            "paid_rows": 0, "spend": 0, "purchases": 0, "orders": 0, "purchase_value": 0,
        })
        group["paid_rows"] += 1
        for field in ("spend", "purchases", "orders", "purchase_value"):
            try:
                group[field] += float(item.get(field) or 0)
            except (TypeError, ValueError):
                pass
    for (system, source), group in conversion_groups.items():
        spend = group["spend"]
        purchases = group["purchases"]
        value = group["purchase_value"]
        records.append({
            "Campaign ID": f"conversion:{system}:{source}",
            "_Ads Record Type": "conversions",
            "Source System": system.upper(),
            "Source": source,
            "Paid Rows": int(group["paid_rows"]),
            "Spend": round(spend, 2),
            "Purchases": round(purchases, 2),
            "Orders": round(group["orders"], 2),
            "Purchase Value": round(value, 2),
            "ROAS": round(value / spend, 2) if spend else 0,
            "CPA": round(spend / purchases, 2) if purchases else None,
            "Synced At": synced_at,
        })

    for index, item in enumerate(orders.get("rows", [])):
        order = str(item.get("order") or "-")
        store = str(item.get("store") or "")
        records.append({
            "Campaign ID": f"order:{store}:{order}:{index}",
            "_Ads Record Type": "order-tracking",
            "Order": order,
            "1st Visit Page": item.get("first_visit_page") or "",
            "Last Visit Page": item.get("last_visit_page") or "",
            "Order Value": item.get("order_value") or 0,
            "No. of Items": item.get("no_of_items") or 0,
            "Conversion Window": item.get("conversion_window") or "-",
            "Synced At": synced_at,
        })
    return records


def _meta_ads_creatives(config: dict[str, Any]) -> list[dict[str, Any]]:
    return _meta_ads_campaigns({**config, "_ads_mode": "creatives"})


def _ads_conversions(config: dict[str, Any]) -> list[dict[str, Any]]:
    return _meta_ads_campaigns({**config, "_ads_mode": "conversions"})


def _ads_orders(config: dict[str, Any]) -> list[dict[str, Any]]:
    return _meta_ads_campaigns({**config, "_ads_mode": "orders"})


def _sop_listings(config: dict[str, Any]) -> list[dict[str, Any]]:
    """Adapt every source view from the existing SOP page to shared rows.

    Listings and Wholesale retain their existing parsers, department views
    retain the Tracker snapshot, and Custom Task retains the work-order store.
    No source-reading logic is duplicated in the custom-page renderer.
    """
    from routes.sop_sheet import (
        MAX_ROWS, SHEET_TAB, SPREADSHEET_ID, WHOLESALE_TAB, _daily_state,
        _parse_wholesale_cs_rows, _read_tasks, _schedule_seed,
    )
    from routes.tdo_sop import AI_HEADERS, AI_SHEET_TAB, SPREADSHEET_ID as TRACKER_SPREADSHEET_ID, _tracker_source
    from services.sheets import read_sheet_cached

    activity_date = date.today().isoformat()
    tasks, _review = _read_tasks(refresh=bool(config.get("force_refresh")))
    state = _daily_state(activity_date)
    _schedule_seed(activity_date, tasks)
    synced_at = datetime.now(timezone.utc).date().isoformat()

    # Tracker, AI Team and Customer Service render their Priority pills from
    # this shared table rather than from their worksheet cells. Read that same
    # source so the template does not show a stale/default sheet value.
    stored_priorities: dict[str, str] = {}
    try:
        with get_db() as conn:
            priority_rows = conn.execute(
                "SELECT sop_task_key, priority FROM sop_task_details "
                "WHERE priority IS NOT NULL AND TRIM(priority) != ''"
            ).fetchall()
        for priority_row in priority_rows:
            key = str(priority_row["sop_task_key"] or "").strip().casefold()
            if key:
                stored_priorities[key] = str(priority_row["priority"] or "").strip()
    except Exception:
        stored_priorities = {}

    normalized_priorities = {
        "".join(character for character in key if character.isalnum()): value
        for key, value in stored_priorities.items()
    }

    def stored_priority(task_name: str, fallback: str = "") -> str:
        key = str(task_name or "").strip().casefold()
        normalized = "".join(character for character in key if character.isalnum())
        return stored_priorities.get(key) or normalized_priorities.get(normalized) or fallback

    def status_for(task_name: str, subtask_name: str = "") -> str:
        current = state.get((task_name, subtask_name)) or {}
        return str(current.get("status") or "open")

    def child_row(task: dict[str, Any], child: dict[str, Any], *, source_tab: str, source_key: str) -> dict[str, Any]:
        child_name = str(child.get("subtask") or "").strip()
        task_name = str(task.get("task") or "").strip()
        return {
            "SOP Row Key": f"{source_key}:{task_name}|{child_name}",
            "_SOP Source": "Listings" if source_key == "listings" else "Wholesale",
            "_SOP Tab": source_key,
            "Task": child_name,
            "Parent Task": task_name,
            "Subtask": child_name,
            "Level": "Subtask",
            "Description": child.get("description") or "",
            "Owner": child.get("owner") or task.get("owner") or "",
            "Spot Checker": child.get("spot_checker") or task.get("spot_checker") or "",
            "Frequency": child.get("often") or task.get("often") or "",
            "Length": child.get("length") or "",
            "Recommended Next Step": child.get("next_step") or "",
            "Today": status_for(task_name, child_name),
            "Priority": child.get("priority") or task.get("priority") or "medium",
            "Sheet Row": child.get("sheet_row") or 0,
            "Source Tab": source_tab,
            "Activity Date": activity_date,
            "Synced At": synced_at,
        }

    def append_task_tree(records: list[dict[str, Any]], source_tasks: list[dict[str, Any]], *, source_tab: str, source_key: str) -> None:
      for task in source_tasks:
        task_name = str(task.get("task") or "").strip()
        if not task_name:
            continue
        children = [child_row(task, child, source_tab=source_tab, source_key=source_key) for child in task.get("subtasks") or []]
        records.append({
            "SOP Row Key": f"{source_key}:{task_name}|",
            "_SOP Source": "Listings" if source_key == "listings" else "Wholesale",
            "_SOP Tab": source_key,
            "_SOP Children": json.dumps(children, ensure_ascii=False, separators=(",", ":")),
            "Task": task_name,
            "Parent Task": task_name,
            "Level": "Task",
            "Description": task.get("description") or "",
            "Owner": task.get("owner") or "",
            "Spot Checker": task.get("spot_checker") or "",
            "Frequency": task.get("often") or "",
            "Length": task.get("length") or "",
            "Recommended Next Step": task.get("next_step") or "",
            "Today": status_for(task_name),
            "Priority": task.get("priority") or "medium",
            "Sheet Row": task.get("sheet_row") or 0,
            "Source Tab": source_tab,
            "Activity Date": activity_date,
            "Synced At": synced_at,
        })

    records: list[dict[str, Any]] = []
    append_task_tree(records, tasks, source_tab=SHEET_TAB, source_key="listings")

    wholesale_raw = read_sheet_cached(
        SPREADSHEET_ID, f"'{WHOLESALE_TAB}'!A1:H{MAX_ROWS}", ttl=180,
        force_refresh=bool(config.get("force_refresh")),
    )
    wholesale_tasks = _parse_wholesale_cs_rows(wholesale_raw)
    _schedule_seed(activity_date, wholesale_tasks)
    append_task_tree(records, wholesale_tasks, source_tab=WHOLESALE_TAB, source_key="wholesale_cs")

    # Department tabs on the original page are filtered views over the same
    # Tracker sheet, not nineteen separately maintained connections.
    headers, tracker_rows, tracker_synced_at = _tracker_source(
        bool(config.get("force_refresh")), "custom-page-provider",
    )
    normalized_headers = {str(header or "").strip().casefold(): index for index, header in enumerate(headers)}

    def tracker_value(values: list[Any], *names: str) -> str:
        for name in names:
            index = normalized_headers.get(name.casefold())
            if index is not None and index < len(values):
                value = str(values[index] or "").strip()
                if value:
                    return value
        return ""

    def tracker_index(*names: str, fallback: int = -1) -> int:
        for name in names:
            index = normalized_headers.get(name.casefold())
            if index is not None:
                return index
        return fallback

    tracker_core_indices = [
        tracker_index("Task / Responsibility", "Task", fallback=1),
        tracker_index("Spot-Checker", "Spot Checker", "Final Approval", fallback=2),
        tracker_index("Doers", "Owner", "Assignees", fallback=3),
        tracker_index("Access Requirements", fallback=4),
        tracker_index("Videos", "Video Links", fallback=5),
        tracker_index("Department", fallback=6),
        tracker_index("Frequency", fallback=7),
        tracker_index("Notes", fallback=8),
        tracker_index("Priority", fallback=9),
    ]
    tracker_day_start = max(tracker_core_indices) + 1
    tracker_days = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")

    def tracker_checked(value: Any) -> str:
        return "true" if str(value or "").strip().casefold() in {"true", "1", "yes", "y", "checked", "done", "complete", "completed", "x", "✓"} else "false"

    customer_service_tracker: dict[str, dict[str, Any]] = {}
    for item in tracker_rows:
        values = list(item.get("values") or [])
        task_name = tracker_value(values, "Task / Responsibility", "Task Title", "Task")
        if not task_name:
            continue
        department = tracker_value(values, "Department")
        tab_id = _sop_tab_id(department) if department else "all_departments"
        sheet_row = int(item.get("sheet_row") or 0)
        day_values = {
            day: tracker_checked(values[tracker_day_start + offset] if tracker_day_start + offset < len(values) else "")
            for offset, day in enumerate(tracker_days)
        }
        tracker_record = {
            "SOP Row Key": f"tracker:{sheet_row}",
            "_SOP Source": "Departments",
            "_SOP Tab": tab_id,
            "Task": task_name,
            "Level": "Responsibility",
            "Department": department,
            "Description": tracker_value(values, "Description", "Notes"),
            "Owner": tracker_value(values, "Owner", "Final Approval"),
            "Assignees": tracker_value(values, "Doers", "Assignees"),
            "Doer": tracker_value(values, "Doers", "Assignees"),
            "Spot Checker": tracker_value(values, "Spot-Checker", "Spot Checker"),
            "Frequency": tracker_value(values, "Frequency"),
            "Priority": stored_priority(task_name, tracker_value(values, "Priority") or "Medium"),
            "Status": tracker_value(values, "Status"),
            "Access Requirements": tracker_value(values, "Access Requirements"),
            "Videos": tracker_value(values, "Videos", "Video Links"),
            "Notes": tracker_value(values, "Notes"),
            "Work Order ID": tracker_value(values, "Work Order ID"),
            "Workflow Type": tracker_value(values, "Workflow Type"),
            "Deadline": _date_only(tracker_value(values, "Deadline")),
            **day_values,
            "Completion Total": sum(value == "true" for value in day_values.values()),
            "Sheet Row": sheet_row,
            "Source Tab": "Tracker",
            "Activity Date": activity_date,
            "Synced At": str(tracker_synced_at or synced_at)[:10],
        }
        if department.casefold() == "customer service":
            customer_service_tracker["".join(character for character in task_name.casefold() if character.isalnum())] = tracker_record
        else:
            records.append(tracker_record)

    # The original Customer Service tab is a live weekly dashboard, not merely
    # a filtered Tracker view. Reuse its cached builder and merge the Tracker
    # ownership/access metadata exactly as the standalone UI does.
    try:
        from routes.cs_dashboard import _cached_week

        cs_week = _cached_week(activity_date, "Customer Service", bool(config.get("force_refresh")))
        cs_day_names = [str(day.get("weekday") or "") for day in cs_week.get("days") or []]
        for metric in cs_week.get("metrics") or []:
            task_name = str(metric.get("label") or "").strip()
            if not task_name:
                continue
            normalized_task = "".join(character for character in task_name.casefold() if character.isalnum())
            tracker_record = customer_service_tracker.pop(normalized_task, {})
            day_values: dict[str, Any] = {}
            for offset, cell in enumerate(metric.get("days") or []):
                day = cs_day_names[offset] if offset < len(cs_day_names) else ""
                if day not in tracker_days:
                    continue
                if cell.get("checked") is not None:
                    day_values[day] = "true" if cell.get("checked") else "false"
                else:
                    value = cell.get("value")
                    day_values[day] = "" if value is None else value
            records.append({
                **tracker_record,
                "SOP Row Key": f"cs-metric:{metric.get('key') or normalized_task}",
                "_SOP Source": "Departments",
                "_SOP Tab": "dept_customer_service",
                "Task": task_name,
                "Level": "Metric",
                "Department": str(metric.get("department") or "Customer Service"),
                "Owner": str(metric.get("owner") or tracker_record.get("Owner") or ""),
                "Doer": str(tracker_record.get("Doer") or ""),
                "Spot Checker": str(tracker_record.get("Spot Checker") or ""),
                "Frequency": str(metric.get("frequency") or tracker_record.get("Frequency") or ""),
                "Status": str(metric.get("status") or ""),
                "Priority": stored_priority(task_name, str(tracker_record.get("Priority") or "Medium")),
                "Access Requirements": str(metric.get("access") or tracker_record.get("Access Requirements") or ""),
                "Videos": str(metric.get("videos") or tracker_record.get("Videos") or ""),
                "Notes": str(metric.get("notes") or metric.get("note") or tracker_record.get("Notes") or ""),
                **day_values,
                "Completion Total": metric.get("total") if metric.get("total") is not None else "",
                "Source Tab": "Customer Service Dashboard",
                "Activity Date": str(cs_week.get("week_start") or activity_date)[:10],
                "Synced At": synced_at,
            })
        # Keep Tracker-only responsibilities that do not have a weekly metric.
        records.extend(customer_service_tracker.values())
    except Exception:
        # A transient live-metric failure must not remove the stable Tracker
        # responsibilities from the reusable template.
        records.extend(customer_service_tracker.values())

    # AI Team is the one department whose original view intentionally reads a
    # dedicated worksheet instead of filtering the Tracker worksheet.
    ai_raw = read_sheet_cached(
        TRACKER_SPREADSHEET_ID, f"'{AI_SHEET_TAB}'!A1:ZZ5000", ttl=180,
        force_refresh=bool(config.get("force_refresh")),
    )
    ai_headers = [str(value or "").strip() for value in (ai_raw[0] if ai_raw else AI_HEADERS)]
    ai_header_map = {header.casefold(): index for index, header in enumerate(ai_headers)}

    def ai_value(values: list[Any], *names: str) -> str:
        for name in names:
            index = ai_header_map.get(name.casefold())
            if index is not None and index < len(values):
                value = str(values[index] or "").strip()
                if value:
                    return value
        return ""

    for sheet_row, values in enumerate(ai_raw[1:] if ai_raw else [], start=2):
        task_name = ai_value(values, "Task / Responsibility", "Task")
        if not task_name:
            continue
        records.append({
            "SOP Row Key": f"ai-team:{sheet_row}",
            "_SOP Source": "Departments",
            "_SOP Tab": "dept_ai_team",
            "Task": task_name,
            "Level": "Responsibility",
            "Department": "AI Team",
            "Description": ai_value(values, "Changes Required", "Notes"),
            "Owner": ai_value(values, "Owner"),
            "Frequency": ai_value(values, "Frequency"),
            "Videos": ai_value(values, "Links"),
            "Notes": ai_value(values, "Notes"),
            "Changes Required": ai_value(values, "Changes Required"),
            "Links": ai_value(values, "Links"),
            "Priority": stored_priority(task_name, "Medium"),
            "Work Order ID": ai_value(values, "Work Order ID"),
            "Sheet Row": sheet_row,
            "Source Tab": AI_SHEET_TAB,
            "Activity Date": activity_date,
            "Synced At": synced_at,
        })

    # Custom Task is app data on the original page. Read its authoritative
    # work-order tables directly so the provider remains usable by the shared
    # scheduler without manufacturing an authenticated HTTP request.
    with get_db() as conn:
        custom_rows = conn.execute(
            """
            SELECT w.sqlid, w.display_id, w.title, w.description, w.priority,
                   w.status, w.deadline, w.created_at, w.recurrence_rule,
                   w.imported_from, w.amount_target, w.amount_done,
                   w.created_by, c.department_name, c.workflow, c.expected_hours,
                   c.output_target, c.revision, c.department_version, c.log_version,
                   c.department_error, c.log_error,
                   COALESCE(u.name, '') AS owner, COALESCE(creator.name, '') AS created_by_name
            FROM custom_tasks c
            JOIN work_orders w ON w.sqlid = c.work_order_id
            LEFT JOIN users u ON u.id = w.assigned_to
            LEFT JOIN users creator ON creator.id = w.created_by
            WHERE COALESCE(w.is_archived, 0) = 0
            ORDER BY w.created_at DESC, w.sqlid DESC
            """
        ).fetchall()
        custom_ids = [int(row["sqlid"]) for row in custom_rows]
        assignees_by_task: dict[int, list[str]] = {task_id: [] for task_id in custom_ids}
        subtasks_by_task: dict[int, list[str]] = {task_id: [] for task_id in custom_ids}
        attachments_by_task: dict[int, dict[str, list[str]]] = {
            task_id: {"Image": [], "Video": [], "Reference": []} for task_id in custom_ids
        }
        if custom_ids:
            placeholders = ",".join("?" for _ in custom_ids)
            for row in conn.execute(
                f"SELECT a.work_order_id, COALESCE(u.name, '') AS name FROM work_order_assignees a LEFT JOIN users u ON u.id=a.user_id WHERE a.work_order_id IN ({placeholders})",
                custom_ids,
            ):
                if row["name"]:
                    assignees_by_task[int(row["work_order_id"])].append(str(row["name"]))
            for row in conn.execute(
                f"SELECT work_order_id, name FROM work_order_custom_assignees WHERE work_order_id IN ({placeholders})",
                custom_ids,
            ):
                if row["name"]:
                    assignees_by_task[int(row["work_order_id"])].append(str(row["name"]))
            for row in conn.execute(
                f"SELECT work_order_id, title, status FROM work_order_subtasks WHERE work_order_id IN ({placeholders}) ORDER BY id",
                custom_ids,
            ):
                subtasks_by_task[int(row["work_order_id"])].append(f"{row['title']} ({row['status'] or 'open'})")
            for row in conn.execute(
                f"SELECT work_order_id, filename, file_path FROM work_order_attachments WHERE work_order_id IN ({placeholders}) ORDER BY id",
                custom_ids,
            ):
                filename = str(row["filename"] or "")
                kind = next((candidate for candidate in ("Image", "Video", "Reference") if filename.casefold().startswith(candidate.casefold())), "Reference")
                if row["file_path"]:
                    attachments_by_task[int(row["work_order_id"])][kind].append(str(row["file_path"]))
    for raw in custom_rows:
        item = dict(raw)
        task_id = int(item["sqlid"])
        assignees = list(dict.fromkeys(assignees_by_task.get(task_id, [])))
        if not assignees and item.get("owner"):
            assignees = [str(item["owner"])]
        attachments = attachments_by_task.get(task_id, {})
        sync_status = "failed" if item.get("department_error") or item.get("log_error") else (
            "synced" if int(item.get("department_version") or 0) >= int(item.get("revision") or 0)
            and int(item.get("log_version") or 0) >= int(item.get("revision") or 0) else "pending"
        )
        custom_record = {
            "SOP Row Key": f"custom:{item['sqlid']}",
            "_SOP Source": "Custom Task",
            "_SOP Tab": "custom_tasks",
            "Task": item.get("title") or "",
            "Level": "Custom Task",
            "Department": item.get("department_name") or "",
            "Description": item.get("description") or "",
            "Owner": item.get("owner") or "",
            "Assignees": ", ".join(assignees),
            "Frequency": item.get("recurrence_rule") or "",
            "Length": item.get("expected_hours") or "",
            "Priority": item.get("priority") or "",
            "Status": item.get("status") or "",
            "Work Order ID": item.get("display_id") or item.get("sqlid") or "",
            "Workflow Type": item.get("workflow") or "",
            "Style": item.get("imported_from") or "",
            "Deadline": _date_only(item.get("deadline")),
            "Created At": _date_only(item.get("created_at")),
            "Created By": item.get("created_by_name") or "",
            "Expected Hours": item.get("expected_hours") or 0,
            "Output Target": item.get("output_target") or item.get("amount_target") or 0,
            "Output Done": item.get("amount_done") or 0,
            "Subtasks": "\n".join(subtasks_by_task.get(task_id, [])),
            "Image Links": ", ".join(attachments.get("Image", [])),
            "Video Links": ", ".join(attachments.get("Video", [])),
            "Reference Links": ", ".join(attachments.get("Reference", [])),
            "Sync Status": sync_status,
            "Department Synced": "true" if int(item.get("department_version") or 0) >= int(item.get("revision") or 0) else "false",
            "Log Synced": "true" if int(item.get("log_version") or 0) >= int(item.get("revision") or 0) else "false",
            "Source Tab": "Custom Task",
            "Activity Date": activity_date,
            "Synced At": synced_at,
        }
        records.append(custom_record)
        # The original department views append their app-created tasks beneath
        # the Sheet rows. Duplicate the presentation record (not the source
        # task) so both that department and Custom Task remain independently
        # filterable in the generic paginated table.
        department = str(item.get("department_name") or "").strip()
        if department:
            department_tab = (
                "listings" if department.casefold() == "listings"
                else "wholesale_cs" if department.casefold() in {"wholesale", "wholesale customer service"}
                else _sop_tab_id(department)
            )
            records.append({
                **custom_record,
                "SOP Row Key": f"department-custom:{item['sqlid']}",
                "_SOP Source": "Listings" if department_tab == "listings" else "Wholesale" if department_tab == "wholesale_cs" else "Departments",
                "_SOP Tab": department_tab,
            })

    # Main and New Overview are independent application-backed SOP libraries,
    # not filtered copies of the Listings Sheet. Read their authoritative
    # app.db stores directly so a custom SOP page keeps working even when the
    # standalone SOP dashboard (or one of its menu features) is disabled.
    from services.sop_main_store import read_library_data as read_main_library
    from services.sop_new_overview_store import (
        DEPARTMENTS as NEW_OVERVIEW_DEPARTMENTS,
        read_library_data as read_new_overview_library,
    )

    def append_library(
        source_key: str,
        source_label: str,
        library: dict[str, Any],
        departments: set[str] | None = None,
        department_tabs: dict[str, str] | None = None,
    ) -> None:
        for procedure in library.get("sops") or []:
            if not isinstance(procedure, dict):
                continue
            department = str(procedure.get("department") or "").strip()
            if departments is not None and department not in departments:
                # New Overview intentionally exposes only these two panels.
                # Other retained procedures remain internal popup dependencies
                # in its standalone renderer and must not become list rows.
                continue
            procedure_id = str(procedure.get("id") or "").strip()
            title = str(procedure.get("title") or "").strip()
            if not procedure_id or not title:
                continue
            steps = [str(step).strip() for step in procedure.get("steps") or [] if str(step).strip()]
            step_titles = [str(step).strip() for step in procedure.get("stepTitles") or [] if str(step).strip()]
            procedure_steps = "\n".join(
                f"{index + 1}. {step_titles[index] if index < len(step_titles) else step}"
                + (f"\n{step}" if index < len(step_titles) else "")
                for index, step in enumerate(steps)
            )
            quick_steps = "\n".join(
                " · ".join(str(item.get(key) or "").strip() for key in ("app", "path", "brief") if str(item.get(key) or "").strip())
                for item in procedure.get("quickSteps") or [] if isinstance(item, dict)
            )
            children = []
            for child in procedure.get("subtasks") or []:
                if not isinstance(child, dict):
                    continue
                child_name = str(child.get("name") or "").strip()
                if not child_name:
                    continue
                children.append({
                    "SOP Row Key": f"{source_key}:{procedure_id}:{child_name}",
                    "Task": child_name,
                    "Description": child.get("description") or "",
                    "Owner": child.get("owner") or procedure.get("owner") or "",
                    "Spot Checker": child.get("checker") or procedure.get("checker") or "",
                    "Frequency": child.get("frequency") or procedure.get("frequency") or "",
                    "Workflow Steps": ", ".join(str(value) for value in child.get("workflowSteps") or []),
                })
            source = procedure.get("source") if isinstance(procedure.get("source"), dict) else {}
            procedure_payload = {
                **procedure,
                "guideCount": sum(1 for key in (library.get("guideMap") or {}) if str(key).startswith(f"{procedure_id}-")),
                "libraryStats": {
                    "procedures": len(library.get("sops") or []),
                    "departments": len({str(item.get("department") or "") for item in (library.get("sops") or []) if isinstance(item, dict) and item.get("department")}),
                    "sourceTabs": 6,
                },
            }
            records.append({
                "SOP Row Key": f"{source_key}:{procedure_id}",
                "_SOP Source": source_label,
                "_SOP Tab": (department_tabs or {}).get(department, source_key),
                "_SOP Children": json.dumps(children, ensure_ascii=False, separators=(",", ":")),
                "_SOP Procedure": json.dumps(procedure_payload, ensure_ascii=False, separators=(",", ":")),
                "Procedure ID": procedure_id,
                "Task": title,
                "Level": "Procedure",
                "Department": department,
                "Description": procedure.get("description") or "",
                "Owner": procedure.get("owner") or source.get("owner") or "",
                "Spot Checker": procedure.get("checker") or source.get("checker") or "",
                "Frequency": procedure.get("frequency") or "",
                "Systems": procedure.get("systems") or "",
                "Inputs": procedure.get("inputs") or "",
                "Procedure Steps": procedure_steps,
                "Quick Steps": quick_steps,
                "Validation": procedure.get("validate") or "",
                "Stop Conditions": procedure.get("stop") or "",
                "Approval Gate": procedure.get("gate") or "",
                "Source Library": source_label,
                "Sheet Row": source.get("row") or 0,
                "Source Tab": source_label,
                "Synced At": synced_at,
            })

    append_library(
        "new_overview",
        "New Overview",
        read_new_overview_library(),
        set(NEW_OVERVIEW_DEPARTMENTS),
        {
            "Retail Customer Service": "new_overview_retail",
            "Wholesale": "new_overview_wholesale",
        },
    )
    main_library = read_main_library()
    append_library(
        "main",
        "Main",
        main_library,
        department_tabs={
            "Retail Customer Service": "main_retail",
            "Listings": "main_listings",
            "Shipping & Warehouse": "main_shipping",
            "Wholesale": "main_wholesale",
            "Ad-Hoc": "main_reporting",
        },
    )

    def browser_link(*candidates: Any) -> str:
        """Return only links the custom-page URL column can safely open."""
        for candidate in candidates:
            value = str(candidate or "").strip()
            if re.match(r"^https?://", value, re.IGNORECASE) or re.match(r"^/(?!/)", value):
                return value
        return ""

    def append_main_resource(tab_id: str, resource_key: str, item: dict[str, Any], *,
                             title: str, description: str = "", department: str = "",
                             owner: str = "", status: str = "", link: str = "") -> None:
        raw_link = str(link or "").strip()
        safe_link = browser_link(raw_link)
        compact = {
            **{key: value for key, value in item.items() if key != "src"},
            **({"sourceReference": raw_link} if raw_link and not safe_link else {}),
            "libraryStats": {
                "procedures": len(main_library.get("sops") or []),
                "departments": len({str(value.get("department") or "") for value in (main_library.get("sops") or []) if isinstance(value, dict) and value.get("department")}),
                "sourceTabs": 6,
            },
        }
        records.append({
            "SOP Row Key": f"main-resource:{tab_id}:{resource_key}",
            "_SOP Source": "Main",
            "_SOP Tab": tab_id,
            "_SOP Resource": json.dumps(compact, ensure_ascii=False, separators=(",", ":")),
            "Task": title,
            "Level": "Resource",
            "Department": department,
            "Description": description,
            "Owner": owner,
            "Status": status,
            "Links": safe_link,
            "Source Library": "Main",
            "Source Tab": tab_id,
            "Synced At": synced_at,
        })

    reference_data = main_library.get("referenceData") if isinstance(main_library.get("referenceData"), dict) else {}
    for index, person in enumerate(reference_data.get("PEOPLE") or []):
        if not isinstance(person, list) or not person:
            continue
        values = [str(value or "") for value in person]
        append_main_resource(
            "main_ownership", f"person-{index}", {"kind": "person", "values": values},
            title=values[0], department=values[1] if len(values) > 1 else "",
            description="\n".join(value for value in values[2:] if value), owner=values[0],
        )
    for index, setup in enumerate(reference_data.get("SETUP") or []):
        if not isinstance(setup, list) or not setup:
            continue
        values = [str(value or "") for value in setup]
        append_main_resource(
            "main_setup", f"rule-{index}", {"kind": "readiness", "values": values},
            title=values[0], owner=values[1] if len(values) > 1 else "",
            description=values[2] if len(values) > 2 else "", status="Needs confirmation",
        )

    assets = main_library.get("assets") if isinstance(main_library.get("assets"), dict) else {}
    guide_map = main_library.get("guideMap") if isinstance(main_library.get("guideMap"), dict) else {}
    for asset_key, raw_asset in assets.items():
        if not isinstance(raw_asset, dict):
            continue
        related = [str(step_key).split("-", 1)[0] for step_key, asset_ids in guide_map.items()
                   if asset_key in (asset_ids if isinstance(asset_ids, list) else [])]
        asset = {**raw_asset, "kind": "screenshot", "assetKey": str(asset_key), "relatedProcedures": list(dict.fromkeys(related))}
        append_main_resource(
            "main_visuals", str(asset_key), asset,
            title=str(raw_asset.get("caption") or asset_key),
            department=str(raw_asset.get("account") or "Screenshot library"),
            description=str(raw_asset.get("kind") or "Visual process guide"),
            status=str(raw_asset.get("captured") or ""), link=str(raw_asset.get("source") or ""),
        )

    knowledge = main_library.get("knowledge") if isinstance(main_library.get("knowledge"), dict) else {}
    for category in ("articles", "stores", "tools", "records", "questions"):
        for index, raw_item in enumerate(knowledge.get(category) or []):
            if not isinstance(raw_item, dict):
                continue
            title = str(raw_item.get("title") or raw_item.get("name") or raw_item.get("issue") or raw_item.get("id") or f"{category} {index + 1}")
            description = str(raw_item.get("gist") or raw_item.get("use") or raw_item.get("issue") or raw_item.get("note") or raw_item.get("mapping") or "")
            departments = raw_item.get("departments") if isinstance(raw_item.get("departments"), list) else []
            department = str(raw_item.get("department") or (", ".join(str(value) for value in departments if value)) or raw_item.get("brand") or "Shared")
            sources = raw_item.get("sources") if isinstance(raw_item.get("sources"), list) else []
            source_link = next((str(source.get("url") or "") for source in sources if isinstance(source, dict) and source.get("url")), "")
            link = browser_link(raw_item.get("url"), raw_item.get("backend"), source_link)
            resource_status = str(raw_item.get("status") or "")
            if category == "questions" and not resource_status:
                resource_status = "Decision recorded" if raw_item.get("resolved") else "Open question"
            append_main_resource(
                "main_sources", f"{category}-{raw_item.get('id') or index}", {**raw_item, "kind": category},
                title=title, description=description, department=department,
                owner=str(raw_item.get("owner") or raw_item.get("reviewer") or raw_item.get("decisionOwner") or ""),
                status=resource_status,
                link=link,
            )
    return records


_RUNNERS: dict[str, Callable[[dict[str, Any]], list[dict[str, Any]]]] = {
    "shopify.collections": _shopify_collections,
    "ga4.collections": _ga4_collections,
    "google_sheets.semrush_collections": _semrush_collections,
    "shopify.products": _shopify_products,
    "ga4.products": _ga4_products,
    "gmc.products": _gmc_products,
    "database.products": _database_products,
    "klaviyo.messages": _klaviyo_messages,
    "meta_ads.campaigns": _meta_ads_campaigns,
    "meta_ads.creatives": _meta_ads_creatives,
    "ads.conversions": _ads_conversions,
    "ads.orders": _ads_orders,
    "sop.listings": _sop_listings,
    **{
        f"database.{source_id}": (lambda _config, selected_source=source_id: _dashboard_table_rows(selected_source))
        for source_id in DASHBOARD_TABLE_SOURCES
    },
}

_PROVIDERS: dict[str, dict[str, Any]] = {
    "shopify.collections": {
        "id": "shopify.collections", "group": "shopify", "label": "Collections",
        "description": "Collection details from every configured Shopify store, synchronized in bounded batches.",
        "unique_key": "Collection URL", "can_insert": True,
    },
    "ga4.collections": {
        "id": "ga4.collections", "group": "ga4", "label": "Collections",
        "description": "Organic collection views and rankings from the connected GA4 property.",
        "unique_key": "Collection URL", "can_insert": False,
    },
    "google_sheets.semrush_collections": {
        "id": "google_sheets.semrush_collections", "group": "google_sheets", "label": "Semrush Collections",
        "description": "Collection SEO rankings and sync time from the connected Semrush Positions Google Sheet, matched by Collection URL.",
        "unique_key": "Collection URL", "can_insert": False,
    },
    "shopify.products": {
        "id": "shopify.products", "group": "shopify", "label": "Products",
        "description": "The existing multi-store Shopify and Faire product catalog, prices, inventory, sales and labels.",
        "unique_key": "Style Number", "can_insert": True,
    },
    "ga4.products": {
        "id": "ga4.products", "group": "ga4", "label": "Product Analytics",
        "description": "The GA4 product views already used by the Products dashboard for 30d, 60d, 90d and 12m.",
        "unique_key": "Style Number", "can_insert": True,
    },
    "gmc.products": {
        "id": "gmc.products", "group": "gmc", "label": "Product GMC",
        "description": "The same Merchant Center approval and issue summary used by the Products dashboard.",
        "unique_key": "Style Number", "can_insert": True,
    },
    "database.products": {
        "id": "database.products", "group": "database", "label": "Product Enrichment",
        "description": "Existing database enrichment: returns, Semrush metrics, reviews, notes and internal tags.",
        "unique_key": "Style Number", "can_insert": True,
    },
    "klaviyo.messages": {
        "id": "klaviyo.messages", "group": "klaviyo", "label": "Message Performance",
        "description": "Campaign and flow-email performance aggregated from the local Klaviyo sync cache.",
        "unique_key": "Message ID", "can_insert": True,
    },
    "meta_ads.campaigns": {
        "id": "meta_ads.campaigns", "group": "meta_ads", "label": "Campaign Performance",
        "description": "Fast campaign-level Meta performance for the last 30 days.",
        "unique_key": "Campaign ID", "can_insert": True, "columns": ADS_COLUMNS,
    },
    "meta_ads.creatives": {
        "id": "meta_ads.creatives", "group": "meta_ads", "label": "Creative Details",
        "description": "Meta ad creative, placement, engagement and audience details used by expandable campaign rows.",
        "unique_key": "Campaign ID", "can_insert": False, "columns": ADS_COLUMNS,
    },
    "ads.conversions": {
        "id": "ads.conversions", "group": "meta_ads", "label": "Paid Conversions",
        "description": "The existing Meta, Shopify and GA4 paid conversion attribution aggregates.",
        "unique_key": "Campaign ID", "can_insert": True, "columns": ADS_COLUMNS,
    },
    "ads.orders": {
        "id": "ads.orders", "group": "meta_ads", "label": "Order Tracking",
        "description": "The existing paid Shopify order-journey tracking data.",
        "unique_key": "Campaign ID", "can_insert": True, "columns": ADS_COLUMNS,
    },
    "sop.listings": {
        "id": "sop.listings", "group": "sop", "label": "SOP Sources",
        "description": "The existing Listings, Wholesale, Tracker, AI Team, Customer Service metrics and Custom Task sources.",
        "unique_key": "SOP Row Key", "can_insert": True, "columns": SOP_COLUMNS,
    },
    **{
        f"database.{source_id}": {
            "id": f"database.{source_id}",
            "group": "database",
            "label": source["label"],
            "description": source["description"],
            "unique_key": source["unique_key"],
            "can_insert": True,
        }
        for source_id, source in DASHBOARD_TABLE_SOURCES.items()
    },
}


def provider_definition(provider_id: str) -> dict[str, Any] | None:
    provider = _PROVIDERS.get(str(provider_id or ""))
    if not provider:
        return None
    definition = dict(provider)
    if provider_id in {"shopify.products", "ga4.products", "gmc.products", "database.products"}:
        definition["columns"] = PRODUCT_COLUMNS
    return definition


def run_provider(provider_id: str, config: dict[str, Any]) -> list[dict[str, Any]]:
    runner = _RUNNERS.get(provider_id)
    if not runner:
        raise ValueError("Unknown predefined data provider")
    return runner(config)


def connection_catalog() -> dict[str, Any]:
    with get_db() as conn:
        try:
            stores = [
                {
                    "value": str(row["store_name"]),
                    "label": str(row["shop_name"] or row["store_name"]).strip(),
                    "collections_url": (
                        f"https://{str(row['shop_domain']).strip().split('://')[-1].split('/')[0]}/collections"
                        if str(row["shop_domain"] or "").strip() else ""
                    ),
                }
                for row in conn.execute(
                    "SELECT store_name, shop_name, shop_domain FROM store_credentials ORDER BY store_name COLLATE NOCASE"
                ).fetchall()
            ]
        except Exception:
            stores = []
    collection_provider_ids = ["shopify.collections", "ga4.collections", "google_sheets.semrush_collections"]
    catalog = {
        "providers": list(_PROVIDERS.values()),
        "templates": public_template_definitions(),
        "stores": stores,
        "page_presets": [{
            "id": "collection_dashboard",
            "label": "Collection",
            "template_type": "collection",
            "source_type": "database",
            "columns": COLLECTION_COLUMNS,
            "providers": collection_provider_ids,
            "default_providers": ["shopify.collections", "ga4.collections"],
        }, {
            "id": "products_dashboard",
            "label": "Products",
            "template_type": "products",
            "source_type": "database",
            "columns": PRODUCT_COLUMNS,
            "providers": ["shopify.products", "ga4.products", "gmc.products", "database.products"],
            "default_providers": ["shopify.products", "ga4.products", "gmc.products", "database.products"],
            "default_tabs": PRODUCT_DEFAULT_TABS,
            "shared_key_column": "Style Number",
        }, {
            "id": "klaviyo_dashboard",
            "label": "Klaviyo ",
            "template_type": "klaviyo",
            "source_type": "database",
            "columns": KLAVIYO_COLUMNS,
            "providers": ["klaviyo.messages"],
            "default_providers": ["klaviyo.messages"],
            "default_tabs": KLAVIYO_DEFAULT_TABS,
            "shared_key_column": "Message",
        }, {
            "id": "audit_dashboard",
            "label": "Audit",
            "template_type": "audit",
            "source_type": "sheet",
            "columns": AUDIT_COLUMNS,
            "providers": [],
            "default_providers": [],
            "shared_key_column": "ID",
        }, {
            "id": "ads_dashboard",
            "label": "Ads",
            "template_type": "ads",
            "source_type": "database",
            "columns": ADS_COLUMNS,
            "providers": ["meta_ads.campaigns", "meta_ads.creatives", "ads.conversions", "ads.orders"],
            "default_providers": ["meta_ads.campaigns", "meta_ads.creatives", "ads.conversions", "ads.orders"],
            "default_tabs": ADS_DEFAULT_TABS,
            "shared_key_column": None,
        }, {
            "id": "sop_dashboard",
            "label": "SOP Dashboard",
            "template_type": "sop",
            "source_type": "database",
            "columns": SOP_COLUMNS,
            "providers": ["sop.listings"],
            "default_providers": ["sop.listings"],
            "default_tabs": SOP_DEFAULT_TABS,
            "shared_key_column": "Task",
        }, {
            "id": "shipping_dashboard",
            "label": "Shipping Dashboard",
            "template_type": "shipping",
            "source_type": "database",
            "columns": [],
            "providers": [],
            "default_providers": [],
            "shared_key_column": "Order Number",
        }, {
            "id": "dispatch_dashboard",
            "label": "Order",
            "template_type": "dispatch",
            "source_type": "database",
            "columns": [],
            "providers": [],
            "default_providers": [],
            "shared_key_column": None,
        }, {
            "id": "workfolio_dashboard",
            "label": "Workfolio",
            "template_type": "workfolio",
            "source_type": "database",
            "columns": WORKFOLIO_COLUMNS,
            "providers": [],
            "default_providers": [],
            "shared_key_column": None,
        }, {
            "id": "listing_dashboard",
            "label": "Listing",
            "template_type": "listing",
            "source_type": "database",
            "columns": LISTING_COLUMNS,
            "providers": [],
            "default_providers": [],
            "shared_key_column": "Style",
        }, {
            "id": "oos_dashboard",
            "label": "Out of Stock",
            "template_type": "oos",
            "source_type": "database",
            "columns": OOS_COLUMNS,
            "providers": [],
            "default_providers": [],
            "shared_key_column": "Style",
        }, {
            "id": "custom_dashboard",
            "label": "Smart Dashboard",
            "template_type": "custom",
            "source_type": "database",
            "columns": [],
            "providers": [],
            "default_providers": [],
            "shared_key_column": None,
        }, {
            "id": "inventory_dashboard", "label": "Inventory", "template_type": "inventory",
            "source_type": "database", "columns": [_column("Style")], "providers": [],
            "default_providers": [], "shared_key_column": "Style",
        }, {
            "id": "inventory_update_dashboard",
            "label": "Inventory Update",
            "template_type": "inventory_update",
            "source_type": "database",
            "columns": [_column("Style")],
            "providers": [],
            "default_providers": [],
            "shared_key_column": "Style",
        }],
    }
    dashboard_schemas = _dashboard_source_schemas()
    for source_id, source in DASHBOARD_TABLE_SOURCES.items():
        preset = {
            "id": f"{source_id}_dashboard",
            "label": source["label"],
            "template_type": source_id,
            "source_type": "database",
            "columns": dashboard_schemas.get(source_id, []),
            "providers": [f"database.{source_id}"],
            "default_providers": [f"database.{source_id}"],
            "default_tabs": [],
            "shared_key_column": source["unique_key"],
        }
        existing_index = next((index for index, item in enumerate(catalog["page_presets"]) if item["template_type"] == source_id), None)
        if existing_index is None:
            catalog["page_presets"].append(preset)
        else:
            catalog["page_presets"][existing_index] = preset

    descriptions = {
        "collection": "Shopify collection performance enriched with analytics and SEO data.",
        "products": "Shopify products enriched with analytics, Merchant Center, returns, reviews and internal data.",
        "klaviyo": "Klaviyo campaign and flow-message performance from the local sync cache.",
        "audit": "Operational audit records loaded from a Google Sheet.",
        "ads": "Meta advertising, conversion and paid-order performance.",
        "sop": "Listings and operational SOP records from the connected business sources.",
        "dispatch": "Live ShipStation orders, pick lists, risk reviews, CS follow-ups and email notifications.",
        "shipping": "Shipping and tracking records synced from the existing commerce integrations.",
        **{source_id: source["description"] for source_id, source in DASHBOARD_TABLE_SOURCES.items()},
        "workfolio": "Existing Workfolio employee performance data from the Productivity Overview.",
        "listing": "Vendor listing batches, line-sheet facts and publication status managed through Viktor.",
        "inventory_update": "Recorded Viktor inventory changes, variant history and assigned verification checks.",
        "inventory": "Variant availability, inventory issues, receiving and vendor update health from connected sources.",
        "oos": "Merged OOS Overview and All OOS Items: one row per style, with SKU details in a popup.",
    }
    catalog["data_sources"] = [
        {
            "id": preset["template_type"],
            "label": preset["label"],
            "description": descriptions[preset["template_type"]],
            "source_type": preset["source_type"],
            "columns": preset.get("columns", []),
            "providers": preset.get("providers", []),
            "default_providers": preset.get("default_providers", []),
            "default_tabs": preset.get("default_tabs", []),
            "shared_key_column": preset.get("shared_key_column"),
            "recommended_template": preset["template_type"],
        }
        for preset in catalog["page_presets"]
        if preset["template_type"] != "custom"
    ]
    catalog["data_sources"].append({
        "id": "manual",
        "label": "Google Sheet",
        "description": "Use your own Google Sheet columns as a reusable page data source.",
        "source_type": "sheet",
        "columns": [],
        "providers": [],
        "default_providers": [],
        "default_tabs": [],
        "shared_key_column": None,
        "recommended_template": "custom",
    })
    return catalog
