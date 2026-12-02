# Part of routes.products. Loaded in order by routes/products/__init__.py.
# Earlier feature files already defined the names this file uses.
if __name__ != "routes.products":
    raise RuntimeError("Import routes.products. This file is not a standalone module.")

"""
Product routes â€” data.db sync, CRUD, notes, todos, SKU analysis, Shopify push queue.
Now reads from data.db (dashboard table) instead of Google Sheets.
"""
import asyncio
import base64
import hashlib
import hmac
import json
import math
import os
import re
import sqlite3
import traceback
import time
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
import requests
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlparse
from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request
from services.dashboard_visibility import visible_sql_for
from services.product_numeric_ranges import validate_ranges, filter_dashboard_ranges
from services.product_data_db import ensure_dashboard_created_at_index, open_product_data_db
from services.operations.vendor_tracker_service import MEANINGFUL_INVENTORY_SKUS, MEANINGFUL_INVENTORY_UNITS
from fastapi.responses import StreamingResponse
from starlette.concurrency import run_in_threadpool
from pydantic import BaseModel
from typing import Optional

from auth import check_section_access, get_current_user, require_dashboard_feature, require_section
from database import background_sync_context, get_db
from models import CostUpdate, NoteUpsert, TodoCreate, TagPush, PricePush, CustomGoogleLabelPush, FairePricePush, StatusPush, PublishChannelsPush, SheetApprovalUpdate, LocalTagsUpdate, CustomTagRequest, InternalTagAdd, InternalTagBulk
from services.shopify_service import (
    _post_graphql_with_retry,
    _shopify_get,
    extract_product_id,
    fetch_live_sold_totals,
    get_creds_with_valid_token,
)
from services.sheets import append_sheet_rows, batch_update, get_sheet_title_by_gid, read_sheet, read_sheet_cached, write_sheet
from services.variant_sync import (
    get_variants_for_product, get_images_for_product,
    sync_variants_for_product, get_sku_analysis,
    get_variants_by_style, get_images_by_style,
    get_first_image_for_products,
    resolve_store_from_shop_domain,
)
from config import settings
from redis_cache import cache_get, cache_set, cache_delete, cache_delete_pattern

router = APIRouter(prefix="/api/products", tags=["products"])

def _backend_dir() -> Path:
    """Directory that contains main.py, from products.py or a feature file."""
    here = Path(__file__).resolve()
    for parent in (here.parent, *here.parents):
        if (parent / "main.py").is_file() and (parent / "errorsheet").is_dir():
            return parent
    return here.parents[2]




def _require_product_read(*legacy_flags: str, features: tuple[str, ...] = (), shared_dashboards: tuple[str, ...] = ()):
    """Allow each real consumer of a shared product read without widening access."""
    async def checker(user: dict = Depends(require_section("products"))):
        from services.dashboard_features import enforce_dashboard_feature

        if shared_dashboards:
            from services.dashboard_menu import menu_snapshot
            for item in menu_snapshot()["dashboards"]:
                if not item["enabled"] or item["id"] not in shared_dashboards:
                    continue
                if item["id"] == "product_errors":
                    # Embedded Listing/OOS use this card for images as well.
                    # Their legacy tab entitlement remains a prerequisite.
                    for legacy, key in (
                        ("can_sub_view_product_errors_listing", "can_feature_pe_listing_details"),
                        ("can_sub_view_product_errors_oos", "can_feature_pe_oos_overview"),
                        ("can_sub_view_product_errors_oos", "can_feature_pe_oos_details"),
                    ):
                        if not check_section_access(user, "product_errors", need_sub_view=legacy):
                            continue
                        try:
                            enforce_dashboard_feature(user, "product_errors", key)
                            return user
                        except HTTPException as exc:
                            if exc.status_code != 403:
                                raise
                    continue
                if item["id"] == "sop":
                    try:
                        enforce_dashboard_feature(user, "sop", "can_feature_sop_create_task")
                        return user
                    except HTTPException as exc:
                        if exc.status_code != 403:
                            raise
                    continue
                if item["id"] == "stylehub":
                    # Product vendor options serve the real StyleHub create
                    # and edit forms, without replacing original Products view.
                    for key in ("can_feature_sh_create_asset", "can_feature_sh_edit_style"):
                        try:
                            enforce_dashboard_feature(user, "stylehub", key)
                            return user
                        except HTTPException as exc:
                            if exc.status_code != 403:
                                raise
                    continue
                if any(check_section_access(user, section) for section in item.get("access_sections", [])):
                    # Every caller still requires Products access, as before.
                    return user
        if any(check_section_access(user, "products", **{flag: True}) for flag in legacy_flags):
            enforce_dashboard_feature(user, "products", "can_feature_products_all")
            return user
        for key in features:
            try:
                enforce_dashboard_feature(user, "products", key)
                return user
            except HTTPException as exc:
                if exc.status_code != 403:
                    raise
        raise HTTPException(status_code=403, detail="Products popup access required")

    return checker


def _has_products_issues_access(user: dict) -> bool:
    from services.dashboard_menu import menu_snapshot
    if not check_section_access(user, "products", need_sub_view="can_sub_view_products_issues"):
        return False
    return any(
        item["id"] == "products" and item["enabled"]
        and any(tab["key"] == "issues" and tab["enabled"] for tab in item.get("tabs", []))
        for item in menu_snapshot()["dashboards"]
    )


async def _require_product_table(user: dict = Depends(require_section("products"))):
    # Sync lists the whole catalogue, 50 rows at a time. Opening Sync is enough
    # for that read; the All tab stays behind its own feature flag.
    if _has_products_issues_access(user):
        return user
    return await _require_product_read(
        features=("can_feature_products_all", "can_feature_products_price"), shared_dashboards=("task_tracker", "sop"),
    )(user)


def _require_product_metadata(*, shared_dashboards: tuple[str, ...] = ()):
    async def checker(user: dict = Depends(require_section("products"))):
        if _has_products_issues_access(user):
            return user
        return await _require_product_read(
            features=("can_feature_products_all", "can_feature_products_price", "can_feature_products_connection_sheet", "can_feature_products_connection"),
            shared_dashboards=shared_dashboards,
        )(user)
    return checker


def _require_product_push_history(need_edit: bool = False):
    """Allow Shopify Push or Products section access for viewing push & sync history."""
    base = require_section(["shopify_push", "products"], need_edit=need_edit)
    key = "can_feature_products_sync_push_history" if need_edit else "can_feature_products_push_history"

    async def checker(user: dict = Depends(base)):
        if user.get("role") == "admin":
            return user
        from services.dashboard_features import enforce_dashboard_feature
        try:
            enforce_dashboard_feature(user, "products", key)
        except HTTPException:
            # Also allow if user has push or products access
            if not (
                check_section_access(user, "products", need_sub_edit_push=True) or
                check_section_access(user, "products", need_sub_edit_push_view_price=True) or
                check_section_access(user, "products", need_edit=need_edit) or
                check_section_access(user, "shopify_push")
            ):
                raise
        return user

    return checker

# â”€â”€ Store names â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

STORE_NAMES = ["tdo", "wdo", "kos", "im"]
STORE_LABELS = {"tdo": "TDO", "wdo": "WDO", "kos": "KOS", "im": "IM", "faire": "Faire", "faire_im": "Faire IM"}
DB_DRAWER_SOURCES = ["faire_im"]


def _current_user_display_name(user: dict | None) -> str:
    if not user:
        return ""
    return str(user.get("name") or user.get("email") or user.get("username") or user.get("id") or "").strip()


def _current_user_id(user: dict | None) -> int | None:
    try:
        return int((user or {}).get("id"))
    except (TypeError, ValueError):
        return None


def _push_history_actor(user: dict | None) -> dict:
    return {
        "actor_user_id": _current_user_id(user),
        "pushed_by": _current_user_display_name(user),
    }


def _insert_shopify_queue(
    style_number: str,
    admin_link: str,
    action_type: str,
    payload: dict,
    status: str,
    result_message: str,
) -> None:
    actor_user_id = payload.get("actor_user_id")
    try:
        actor_user_id = int(actor_user_id) if actor_user_id is not None else None
    except (TypeError, ValueError):
        actor_user_id = None
    with get_db(write=True) as conn:
        conn.execute(
            """
            INSERT INTO shopify_queue
                (style_number, admin_link, action_type, payload, actor_user_id, status, result_message, processed_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
            """,
            (style_number, admin_link, action_type, json.dumps(payload), actor_user_id, status, result_message),
        )


def _push_history_store_label(payload: dict | None, result_message: str | None = None, admin_link: str | None = None) -> str:
    payload = payload or {}
    stores = payload.get("stores")
    if isinstance(stores, list) and stores:
        labels = []
        for store in stores:
            key = str(store or "").strip().lower()
            labels.append(STORE_LABELS.get(key, str(store or "").strip()))
        return ", ".join([label for label in labels if label])

    store = str(payload.get("store") or payload.get("target") or "").strip().lower()
    if store:
        return STORE_LABELS.get(store, store.upper())

    link = str(admin_link or "").lower()
    if link.startswith("faire_im:"):
        return STORE_LABELS["faire_im"]
    if link.startswith("faire:"):
        return STORE_LABELS["faire"]

    message = str(result_message or "")
    pushed_part = message.split("Skipped:", 1)[0]
    found = []
    for key, label in STORE_LABELS.items():
        if re.search(rf"\b{re.escape(label)}\b", pushed_part, re.I):
            found.append(label)
    return ", ".join(dict.fromkeys(found))
NEW_YORK_VENDOR_FILTER = "__new_york_vendor__"
NEW_YORK_VENDOR_NAMES = (
    "Adrianna Papell",
    "Aidan Mattox",
    "Badgley Mischka",
    "London Times",
    "Maggy London",
    "SL Fashion",
    "Betsy Adams",
    "Betsy & Adam",
    "Tahari",
    "Alex Evenings",
    "RM Richards",
)
DRAWER_SOURCES = STORE_NAMES + ["faire"] + DB_DRAWER_SOURCES
_FAIRE_VARIANTS_CACHE: dict = {"loaded_at": 0.0, "variants": None}
_FAIRE_VARIANTS_TTL = 6 * 60 * 60
_FAIRE_SOLD_CACHE: dict = {}
_FAIRE_SOLD_TTL = 60 * 60
_SYNC_BATCH_SIZE = 500
_AUTO_SYNC_MAX_CACHE_AGE = 6 * 60 * 60
_SYNC_LOCK = threading.Lock()
_SYNC_STATUS_LOCK = threading.Lock()
_SYNC_STATUS: dict = {
    "status": "idle",
    "started_at": None,
    "finished_at": None,
    "synced": 0,
    "total": 0,
    "error": None,
}
_FAIRE_LISTING_STATUS_CACHE: dict = {"loaded_at": 0.0, "statuses": {}}

AD_NABU_FIELDS = [
    ("title", ("title",)),
    ("description", ("description",)),
    ("brand", ("brand",)),
    ("productTypes", ("productTypes",)),
    ("googleProductCategory", ("googleProductCategory",)),
    ("productHighlights", ("productHighlights",)),
    ("productDetails", ("productDetails",)),
    ("gtin", ("gtin",)),
    ("mpn", ("mpn",)),
    ("identifierExists", ("identifierExists",)),
    ("availability", ("availability",)),
    ("availabilityDate", ("availabilityDate",)),
    ("costOfGoodsSold", ("costOfGoodsSold",)),
    ("expirationDate", ("expirationDate",)),
    ("adult", ("adult",)),
    ("multipack", ("multipack",)),
    ("isBundle", ("isBundle",)),
    ("salePriceEffectiveDate", ("salePriceEffectiveDate",)),
    ("unitPricingMeasure", ("unitPricingMeasure",)),
    ("unitPricingBaseMeasure", ("unitPricingBaseMeasure",)),
    ("installment", ("installment",)),
    ("subscriptionCost", ("subscriptionCost",)),
    ("color", ("color",)),
    ("sizes", ("sizes",)),
    ("pattern", ("pattern",)),
    ("material", ("material",)),
    ("ageGroup", ("ageGroup",)),
    ("gender", ("gender",)),
    ("condition", ("condition",)),
    ("sizeType", ("sizeType",)),
    ("sizeSystem", ("sizeSystem",)),
    ("productHeight", ("productHeight",)),
    ("productWidth", ("productWidth",)),
    ("productWeight", ("productWeight",)),
    ("productLength", ("productLength",)),
    ("taxCategory", ("taxCategory",)),
    ("promotionIds", ("promotionIds",)),
    ("canonicalLink", ("canonicalLink",)),
    ("linkTemplate", ("linkTemplate",)),
    ("mobileLinkTemplate", ("mobileLinkTemplate",)),
    ("certifications", ("certifications",)),
    ("includedDestinations", ("includedDestinations",)),
    ("excludedDestinations", ("excludedDestinations",)),
    ("energyEfficiencyClass", ("energyEfficiencyClass",)),
    ("minEnergyEfficiencyClass", ("minEnergyEfficiencyClass",)),
    ("maxEnergyEfficiencyClass", ("maxEnergyEfficiencyClass",)),
    ("shoppingAdsExcludedCountries", ("shoppingAdsExcludedCountries",)),
    ("customLabel0", ("customLabel0",)),
    ("customLabel1", ("customLabel1",)),
    ("customLabel2", ("customLabel2",)),
    ("customLabel3", ("customLabel3",)),
    ("customLabel4", ("customLabel4",)),
    ("shippingLabel", ("shippingLabel",)),
    ("shippingWeight", ("shippingWeight",)),
    ("shippingLength", ("shippingLength",)),
    ("shippingWidth", ("shippingWidth",)),
    ("shippingHeight", ("shippingHeight",)),
    ("minHandlingTime", ("minHandlingTime",)),
    ("maxHandlingTime", ("maxHandlingTime",)),
    ("transitTimeLabel", ("transitTimeLabel",)),
    ("shipping", ("shipping",)),
    ("autoPricingMinPrice", ("autoPricingMinPrice",)),
    ("loyaltyProgram", ("loyaltyProgram",)),
]


# â”€â”€ Helpers: read from data.db â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

def _get_data_db():
    return open_product_data_db()


def _get_data_db_writable():
    """Writable connection to data.db for webhook upserts."""
    ensure_dashboard_created_at_index()
    db_path = settings.DATA_DB_PATH
    if not Path(db_path).exists():
        raise RuntimeError(f"data.db not found at {db_path}")
    conn = sqlite3.connect(db_path, timeout=60.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=60000")
    return conn
