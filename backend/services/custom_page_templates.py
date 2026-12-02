"""Central custom-page template definitions.

Keep behavior flags here instead of spreading template-name comparisons across
routes. Adding a template starts with one registry entry and one provider
preset; generic pages receive conservative defaults when reading legacy data.
"""
from __future__ import annotations

import re
from copy import deepcopy
from typing import Any


_TEMPLATE_ID_RE = re.compile(r"^[a-z][a-z0-9_-]{0,49}$")

MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES: dict[str, Any] = {
    "managed_tabs": True,
    "row_selection": True,
    "sticky_column_count": 2,
    "sticky_columns": [],
    "quick_date_ranges": [7, 14, 30, 60, 90],
    "store_filter": False,
    "strip_columns": [],
    "include_columns": [],
    "required_source_type": None,
    "fixed_sheet_tab": None,
    "max_sources": None,
    "max_sheet_urls": None,
    "date_filter_priority": ["Created At", "Updated At", "Date"],
    "expandable_rows": False,
    "allow_column_reuse_across_tabs": False,
    "default_sheet_tabs": [],
}

CUSTOM_PAGE_TEMPLATES: dict[str, dict[str, Any]] = {
    "custom": {
        "id": "custom",
        "label": "Smart",
        "preset_id": "custom_dashboard",
        "capabilities": {
            **MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
            "analytics_mode": None,
            "data_projection": None,
        },
    },
    "collection": {
        "id": "collection",
        "label": "Collection",
        "preset_id": "collection_dashboard",
        "capabilities": {
            **MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
            "analytics_mode": "collection",
            "data_projection": "collection",
            "strip_columns": ["Handle", "Vendor"],
            "sticky_columns": ["Collection", "Image"],
            "date_filter_priority": [
                "Shopify Updated At", "Shopify Synced At", "GA4 Synced At",
                "Created At", "Updated At", "Date",
            ],
        },
    },
    "products": {
        "id": "products",
        "label": "Products",
        "preset_id": "products_dashboard",
        "capabilities": {
            **MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
            "analytics_mode": "products",
            "data_projection": "products",
            "store_filter": True,
            "sticky_columns": ["Style Number", "Image"],
            "date_filter_priority": ["Created At", "Shopify Updated At", "Updated At", "Date"],
        },
    },
    "klaviyo": {
        "id": "klaviyo",
        "label": "Klaviyo",
        "preset_id": "klaviyo_dashboard",
        "capabilities": {
            **MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
            "analytics_mode": None,
            "data_projection": None,
            "sticky_columns": ["Message", "Type"],
            "date_filter_priority": ["Sent Date", "Last Activity", "Synced At", "Date"],
        },
    },
    "audit": {
        "id": "audit",
        "label": "Audit",
        "preset_id": "audit_dashboard",
        "capabilities": {
            **MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
            "analytics_mode": None,
            "data_projection": None,
            "managed_tabs": False,
            "sticky_columns": ["ID", "Main Category"],
            "include_columns": [
                "ID", "Main Category", "Subcategory", "Error / What to Check",
                "Exact Tool & Where to Look", "What It Means / What to Count",
                "Pass Criteria", "Priority",
            ],
            "required_source_type": "sheet",
            "max_sheet_urls": 1,
            "date_filter_priority": ["Created At", "Updated At", "Date"],
        },
    },
    "ads": {
        "id": "ads",
        "label": "Ads",
        "preset_id": "ads_dashboard",
        "capabilities": {
            **MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
            "analytics_mode": None,
            "data_projection": None,
            "expandable_rows": True,
            "allow_column_reuse_across_tabs": True,
            "sticky_columns": ["Campaign", "Status"],
            "date_filter_priority": ["Synced At", "Created At", "Updated At", "Date"],
        },
    },
    "sop": {
        "id": "sop",
        "label": "SOP",
        "preset_id": "sop_dashboard",
        "capabilities": {
            **MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
            "analytics_mode": None,
            "data_projection": None,
            "expandable_rows": True,
            "allow_column_reuse_across_tabs": True,
            "sticky_columns": ["Task", "Level"],
            "date_filter_priority": ["Activity Date", "Synced At", "Created At", "Updated At", "Date"],
        },
    },
    "order": {
        "id": "order",
        "label": "Order",
        "preset_id": "order_dashboard",
        "capabilities": {
            **MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
            "analytics_mode": None,
            "data_projection": "order",
            "managed_tabs": False,
            "row_selection": False,
            "sticky_columns": ["Order #", "SKU"],
            "required_source_type": "sheet",
            "max_sheet_urls": 1,
            "default_sheet_tabs": ["Pickups", "Pick List", "RF Hold Orders", "RISKEY"],
            "date_filter_priority": ["Date", "Date Flagged", "Resolution Date"],
        },
    },
    "dispatch": {
        "id": "dispatch",
        "label": "Dispatch Board",
        "preset_id": "dispatch_dashboard",
        "capabilities": {
            **MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
            "analytics_mode": None,
            "data_projection": None,
            "managed_tabs": False,
            "row_selection": False,
            "required_source_type": "sheet",
            "max_sheet_urls": 1,
            "default_sheet_tabs": ["Pickups", "Pick List", "RF Hold Orders", "RISKEY"],
        },
    },
    "inventory": {
        "id": "inventory", "label": "Inventory", "preset_id": "inventory_dashboard",
        "capabilities": {
            **MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
            "analytics_mode": None, "data_projection": "inventory", "required_source_type": "database",
            "managed_tabs": False, "row_selection": False, "sticky_columns": ["Style", "SKU"],
            "quick_date_ranges": [7, 30, 60, 90], "date_filter_priority": ["Updated At"],
        },
    },
    "inventory_update": {
        "id": "inventory_update",
        "label": "Inventory Update",
        "preset_id": "inventory_update_dashboard",
        "capabilities": {
            **MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
            "analytics_mode": None,
            "data_projection": "inventory_update",
            "required_source_type": "database",
            "managed_tabs": False,
            "row_selection": False,
            "sticky_columns": ["Style"],
            "quick_date_ranges": [7, 30, 90],
            "date_filter_priority": ["Recorded Date", "Update Date"],
        },
    },
    "shipping": {
        "id": "shipping",
        "label": "Shipping",
        "preset_id": "shipping_dashboard",
        "capabilities": {
            **MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
            "analytics_mode": None,
            "data_projection": "shipping",
            "managed_tabs": False,
            "row_selection": True,
            "sticky_columns": ["Order Number"],
            "required_source_type": "database",
            "date_filter_priority": ["Ship-by Date", "Label Date", "Latest Scan", "Delivered At"],
        },
    },
    "workfolio": {
        "id": "workfolio",
        "label": "Workfolio",
        "preset_id": "workfolio_dashboard",
        "capabilities": {
            **MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
            "analytics_mode": None,
            "data_projection": None,
            "managed_tabs": False,
            "sticky_columns": [],
            "required_source_type": "database",
            "date_filter_priority": ["Date"],
        },
    },
    "listing": {
        "id": "listing",
        "label": "Listing",
        "preset_id": "listing_dashboard",
        "capabilities": {
            **MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
            "analytics_mode": None,
            "data_projection": None,
            "managed_tabs": False,
            "row_selection": True,
            "sticky_columns": ["Style"],
            "required_source_type": "database",
            "date_filter_priority": ["Received At", "Updated At"],
        },
    },
    "oos": {
        "id": "oos",
        "label": "Out of Stock",
        "preset_id": "oos_dashboard",
        "capabilities": {
            **MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
            "analytics_mode": None,
            "data_projection": "oos",
            "managed_tabs": False,
            "row_selection": True,
            "sticky_columns": ["Image", "Style"],
            "required_source_type": "database",
            "date_filter_priority": ["Date Reported", "Order Date"],
        },
    },
}

GENERIC_TEMPLATE_CAPABILITIES: dict[str, Any] = {
    **MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
    "analytics_mode": None,
    "data_projection": None,
}


def template_definition(template_type: str) -> dict[str, Any] | None:
    definition = CUSTOM_PAGE_TEMPLATES.get(str(template_type or "").strip().lower())
    return deepcopy(definition) if definition else None


def template_capabilities(template_type: str) -> dict[str, Any]:
    definition = template_definition(template_type)
    return definition["capabilities"] if definition else deepcopy(GENERIC_TEMPLATE_CAPABILITIES)


def validate_template_type(template_type: str) -> str:
    normalized = str(template_type or "").strip().lower()
    if not _TEMPLATE_ID_RE.fullmatch(normalized):
        raise ValueError("Template type must be a lowercase identifier")
    if normalized not in CUSTOM_PAGE_TEMPLATES:
        raise ValueError(f"Unknown custom-page template: {normalized}")
    return normalized


def public_template_definitions() -> list[dict[str, Any]]:
    return [deepcopy(definition) for definition in CUSTOM_PAGE_TEMPLATES.values()]
