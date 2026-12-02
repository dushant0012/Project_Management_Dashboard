"""Data-source identity and source-owned behavior for custom pages.

Presentation templates are intentionally separate.  During the first migration
phase, established source behavior is projected from the existing registry so
old pages retain their exact loading and synchronization semantics.
"""
from __future__ import annotations

import re
import hashlib
import math
from copy import deepcopy
from datetime import date, timedelta
from typing import Any

from services.custom_page_templates import template_capabilities
from services.custom_page_workfolio_source import fetch_workfolio_snapshot


_SOURCE_ID_RE = re.compile(r"^[a-z][a-z0-9_-]{0,49}$")

BUILT_IN_CUSTOM_PAGE_DATA_SOURCE_IDS = {
    "manual", "collection", "products", "klaviyo", "audit", "ads", "sop", "order", "dispatch", "shipping", "workfolio", "listing",
    "freshdesk", "returns", "customers", "content", "seo", "reviews", "work_orders", "product_errors",
    "inventory_update", "inventory", "oos",
}

_GENERIC_DATABASE_SOURCE_IDS = {
    "freshdesk", "returns", "customers", "content", "seo", "reviews", "work_orders", "product_errors",
}

WORKFOLIO_COLUMNS = [
    {"name": name, "type": column_type, "required": False, "filterable": True}
    for name, column_type in (
        ("Employee", "text"), ("Email", "text"), ("Date", "date"),
        ("Tracked Minutes", "number"), ("Idle Minutes", "number"),
        ("Productive Minutes", "number"), ("Neutral Minutes", "number"),
        ("Unproductive Minutes", "number"), ("Unproductive Share", "number"),
        ("Tracking Status", "text"), ("Data Issues", "text"),
    )
]

LISTING_COLUMNS = [
    {"name": name, "type": column_type, "required": False, "filterable": filterable}
    for name, column_type, filterable in (
        ("Batch", "text", True), ("Vendor", "text", True), ("Brand", "text", True),
        ("Style", "text", True), ("SKU", "text", True), ("Color", "text", True),
        ("Size", "text", True), ("Status", "text", True), ("Owner", "text", True),
        ("Target Store", "text", True), ("Next Action", "text", False),
        ("Received At", "date", False), ("Updated At", "date", False),
    )
]


def workfolio_source_rows(start: date, end: date, user: dict, refresh: bool = False) -> tuple[list[dict[str, str]], str]:
    """Project imported daily facts into the existing generic custom-page grid."""
    if end < start or (end - start).days >= 92:
        raise ValueError("Select an ordered Workfolio date range of at most 92 days")
    rows, notices, seen, fetched_at = [], [], {}, []
    cursor = start
    while cursor <= end:
        chunk_end = min(end, cursor + timedelta(days=30))
        payload = fetch_workfolio_snapshot(cursor, chunk_end, force_refresh=refresh)
        if payload.get("source_fetched_at"):
            fetched_at.append(str(payload["source_fetched_at"]))
        if payload.get("source_stale"):
            notices.append("Workfolio source data may be stale; refresh before reviewing.")
        notices.extend(str(issue) for issue in payload.get("data_issues") or [])
        for notice in (payload.get("apps_notice"), payload.get("scope_notice")):
            if notice:
                notices.append(str(notice))
        for key, employee in (payload.get("employees") or {}).items():
            email = str(employee.get("email") or "").strip().lower()
            identity = email or str(key)
            for day in employee.get("days") or []:
                day_text = str(day.get("date") or "")
                try:
                    actual_day = date.fromisoformat(day_text)
                except ValueError:
                    continue
                if actual_day.isoformat() != day_text or not start <= actual_day <= end:
                    continue
                if (identity, day_text) in seen:
                    notice = "Duplicate daily records are excluded from totals; check source coverage."
                    notices.append(notice)
                    previous = rows[seen[(identity, day_text)]]
                    for column in WORKFOLIO_COLUMNS:
                        if column["type"] == "number":
                            previous[column["name"]] = ""
                    previous["Tracking Status"] = "Unknown"
                    previous["Data Issues"] = "; ".join(filter(None, (previous["Data Issues"], notice)))
                    continue
                seen[(identity, day_text)] = len(rows)
                issues = []
                app_day = (employee.get("appDays") or {}).get(day_text)
                synthetic = day.get("data_status") == "missing" or (
                    day.get("status") == "Unsure" and not app_day and not day.get("workMin") and not day.get("idleMin")
                )
                duplicate = day.get("data_status") == "duplicate"

                def minutes(value):
                    return value if not isinstance(value, bool) and isinstance(value, (int, float)) and math.isfinite(value) and 0 <= value <= 1440 else None

                tracked = None if synthetic or duplicate else minutes(day.get("workMin"))
                idle = None if synthetic or duplicate else minutes(day.get("idleMin"))
                productive, neutral, unproductive = [minutes((app_day or {}).get(kind)) for kind in ("p", "n", "u")]
                if duplicate or synthetic:
                    productive = neutral = unproductive = None
                if tracked is None or idle is None:
                    issues.append("Daily tracking totals unavailable")
                if any(value is None for value in (productive, neutral, unproductive)):
                    issues.append("Daily app classifications unavailable")
                classified = None if any(value is None for value in (productive, neutral, unproductive)) else productive + neutral + unproductive
                if idle is not None and tracked is not None and idle > tracked:
                    issues.append("Idle exceeds tracked time")
                if classified is not None and (classified > 1440 or tracked is not None and classified > tracked + 1):
                    issues.append("Classified time conflicts with tracked time")
                if day.get("issue") and str(day["issue"]).strip().lower() not in {"—", "-", "none", "n/a"}:
                    issues.append(str(day["issue"]))
                values = [str(employee.get("name") or key), email, day_text, tracked, idle, productive, neutral,
                          unproductive, round(unproductive / classified * 100, 2) if classified else None,
                          "No tracking record" if synthetic else "Unknown" if duplicate else str(day.get("status") or "Unknown"), "; ".join(issues)]
                rows.append({"_row_id": "workfolio:" + hashlib.sha256(f"{identity}:{day_text}".encode()).hexdigest()[:32],
                             **{column["name"]: "" if value is None else str(value) for column, value in zip(WORKFOLIO_COLUMNS, values)}})
        cursor = chunk_end + timedelta(days=1)
    if fetched_at:
        notices.append(f"Workfolio API fetched {min(fetched_at)} (oldest requested date chunk). Unproductive share uses classified app time.")
    return rows, " ".join(dict.fromkeys(notices))


def validate_data_source_id(data_source_id: str) -> str:
    normalized = str(data_source_id or "").strip().lower()
    if not _SOURCE_ID_RE.fullmatch(normalized):
        raise ValueError("Data source must be a lowercase identifier")
    if normalized not in BUILT_IN_CUSTOM_PAGE_DATA_SOURCE_IDS:
        raise ValueError(f"Unknown custom-page data source: {normalized}")
    return normalized


def data_source_capabilities(data_source_id: str) -> dict[str, Any]:
    """Return source-owned loading rules independently from visual templates."""
    normalized = validate_data_source_id(data_source_id)
    if normalized == "manual":
        return {
            "data_projection": None,
            "required_source_type": None,
            "max_sources": None,
            "max_sheet_urls": None,
            "fixed_sheet_tab": None,
            "date_filter_priority": ["Created At", "Updated At", "Date"],
            "store_filter": False,
        }
    if normalized in _GENERIC_DATABASE_SOURCE_IDS:
        return {
            "data_projection": None,
            "required_source_type": "database",
            "max_sources": None,
            "max_sheet_urls": None,
            "fixed_sheet_tab": None,
            "date_filter_priority": ["Updated At", "Created At", "Date", "Synced At"],
            "store_filter": False,
            "include_columns": [],
            "strip_columns": [],
        }
    capabilities = template_capabilities(normalized)
    return deepcopy({
        key: capabilities.get(key)
        for key in (
            "data_projection", "required_source_type", "max_sources", "max_sheet_urls",
            "fixed_sheet_tab", "date_filter_priority", "store_filter", "include_columns", "strip_columns",
        )
    })
