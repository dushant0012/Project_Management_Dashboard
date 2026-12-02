# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations
"""
customer_master.py — Customer Master routes

GET  /api/customer-master          list + filter + stats
POST /api/customer-master/sync     trigger sync (background)
GET  /api/customer-master/stream   SSE sync with live progress
GET  /api/customer-master/stores   distinct store list
"""

import asyncio
import datetime as _dt
import hashlib
import json
import logging
import re
import sqlite3
import threading
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from auth import get_current_user, require_admin, require_section

def _require_wlist_leads(need_edit: bool = False):
    """New Customers Leads: Products users keep their existing access unchanged;
    W List users also need the per-person Leads key (edits need "Add & edit leads")."""
    base = require_section(["w_list", "products"], need_edit=need_edit)
    key = "can_feature_wl_leads_edit" if need_edit else "can_feature_wl_leads"

    async def checker(user: dict = Depends(base)):
        from auth import check_section_access
        from services.dashboard_features import enforce_dashboard_feature
        if user.get("role") == "admin" or check_section_access(user, "products", need_edit):
            return user
        enforce_dashboard_feature(user, "w_list", key)
        return user
    return checker

from models import CustomerLinksUpdate, CustomerNotesUpdate
from redis_cache import cache_delete, cache_get, cache_set
from config import settings
from services.wlist_integrations import require_new_customer_leads
from services import customer_reach_outs as reach_out_service
from services.customer_reach_outs import ReachOutCreate as CustomerReachOutCreate, ReachOutOwnerUpdate, ReachOutSummaryRequest, SortKey


log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/customer-master", tags=["customer-master"])


def require_customer_details_edit(user: dict = Depends(get_current_user)):
    """W-List's popup-view grant does not by itself permit editing its fields."""
    if user["role"] == "admin":
        return user

    from database import get_user_db

    with get_user_db() as conn:
        rules = conn.execute(
            "SELECT * FROM visibility_rules WHERE user_id = ? AND section IN (?, ?)",
            (user["id"], "w_list", "products"),
        ).fetchall()

    for rule in rules:
        if not bool(rule["can_view"]):
            continue
        if "can_sub_edit_details" not in rule.keys() or not bool(rule["can_sub_edit_details"]):
            continue
        # Products already treats this as a granular edit grant. W-List labels
        # it as popup viewing, so it also needs the section's Edit permission.
        if rule["section"] == "products" or (rule["section"] == "w_list" and bool(rule["can_edit"])):
            return user

    raise HTTPException(status_code=403, detail="Insufficient permission to edit customer details")


class CustomerMasterColumnCreate(BaseModel):
    name: str


class CustomerMasterColumnValueUpdate(BaseModel):
    customer_id: int
    value: str = ""


class CustomerOrderStyleHintProduct(BaseModel):
    title: str | None = None
    sku: str | None = None
    variant_title: str | None = None
    product_id: int | str | None = None
    variant_id: int | str | None = None


class CustomerOrderStyleHintsRequest(BaseModel):
    store: str
    order_name: str | None = None
    products: list[CustomerOrderStyleHintProduct] = []


_CUSTOMER_STORE_TO_SHOPIFY = {
    "TDO": "tdo",
    "WDO": "wdo",
    "KOS": "kos",
    "IA": "im",
    "IM": "im",
}



def _normalize_product_store(value: str | None) -> str:
    code = str(value or "").strip().upper()
    if code == "IA":
        return "IM"
    return code


def _clean_lookup_text(value: str | None) -> str:
    return re.sub(r"\s+", " ", str(value or "").strip()).lower()


def _db_style_from_product_row(row: sqlite3.Row | None) -> str | None:
    if not row:
        return None
    return _extract_customer_style_code(row["sku"], row["title"]) or _extract_customer_style_code(row["handle"], row["title"])


def _lookup_style_in_products_db(store: str | None, sku: str | None, title: str | None, product_id: int | str | None = None) -> str | None:
    db_path = getattr(settings, "DATA_DB_PATH", None) or getattr(settings, "DB_PATH", "backend/data.db")
    store_code = _normalize_product_store(store)
    raw_sku = str(sku or "").strip()
    raw_title = str(title or "").strip()
    product_id_text = str(product_id or "").strip()

    try:
        conn = sqlite3.connect(str(db_path))
        conn.row_factory = sqlite3.Row
    except Exception as exc:
        log.warning("[CustomerMaster] products DB open failed: %s", exc)
        return None

    try:
        store_clause = ""
        params: list[object] = []
        if store_code in {"TDO", "WDO", "KOS", "IM", "IA"}:
            store_clause = " AND upper(store_name) IN (?, ?)"
            params.extend([store_code, "IM" if store_code == "IA" else store_code])

        if product_id_text:
            row = conn.execute(
                f"SELECT sku, title, handle FROM products WHERE CAST(product_id AS TEXT)=?{store_clause} LIMIT 1",
                [product_id_text, *params],
            ).fetchone()
            style = _db_style_from_product_row(row)
            if style:
                return style

        if raw_sku:
            base_style = _extract_customer_style_code(raw_sku, None)
            if base_style:
                return base_style
            row = conn.execute(
                f"SELECT sku, title, handle FROM products WHERE lower(sku)=lower(?){store_clause} LIMIT 1",
                [raw_sku, *params],
            ).fetchone()
            style = _db_style_from_product_row(row)
            if style:
                return style
            row = conn.execute(
                f"SELECT sku, title, handle FROM products WHERE lower(sku) LIKE lower(?){store_clause} LIMIT 1",
                [f"%{raw_sku}%", *params],
            ).fetchone()
            style = _db_style_from_product_row(row)
            if style:
                return style

        title_style = _extract_customer_style_code(None, raw_title)
        if title_style:
            return title_style

        cleaned_title = _clean_lookup_text(raw_title)
        if cleaned_title:
            row = conn.execute(
                f"SELECT sku, title, handle FROM products WHERE lower(title)=lower(?){store_clause} LIMIT 1",
                [raw_title, *params],
            ).fetchone()
            style = _db_style_from_product_row(row)
            if style:
                return style

            words = [w for w in re.split(r"[^a-zA-Z0-9]+", cleaned_title) if len(w) >= 3]
            title_clauses = []
            title_params: list[object] = []
            for width in range(min(5, len(words)), 1, -1):
                title_clauses.append("lower(title) LIKE ?")
                title_params.append(f"%{' '.join(words[:width])}%")
            for word in words:
                title_clauses.append("lower(title) LIKE ?")
                title_params.append(f"%{word}%")
            if title_clauses:
                row = conn.execute(
                    f"SELECT sku, title, handle FROM products WHERE ({' OR '.join(title_clauses)}){store_clause} ORDER BY length(coalesce(title, '')) ASC LIMIT 1",
                    [*title_params, *params],
                ).fetchone()
                style = _db_style_from_product_row(row)
                if style:
                    return style
    except Exception as exc:
        log.warning("[CustomerMaster] products DB style lookup failed for %s/%s: %s", raw_sku, raw_title, exc)
    finally:
        conn.close()

    app_db_path = getattr(settings, "DB_PATH", None)
    if app_db_path:
        app_conn = None
        try:
            app_conn = sqlite3.connect(str(app_db_path))
            app_conn.row_factory = sqlite3.Row
            variant_store_clause = ""
            variant_params: list[object] = []
            if store_code in {"TDO", "WDO", "KOS", "IM", "IA"}:
                variant_store_clause = " AND upper(store_name) IN (?, ?)"
                variant_params.extend([store_code, "IM" if store_code == "IA" else store_code])

            def style_from_variant(row: sqlite3.Row | None) -> str | None:
                if not row:
                    return None
                style_number = _normalize_customer_style_code(row["style_number"] or "")
                if style_number:
                    return style_number
                return _extract_customer_style_code(row["sku"], row["title"])

            if product_id_text:
                row = app_conn.execute(
                    f"SELECT style_number, sku, title FROM product_variants WHERE CAST(product_id AS TEXT)=?{variant_store_clause} AND coalesce(style_number, '') != '' LIMIT 1",
                    [product_id_text, *variant_params],
                ).fetchone()
                style = style_from_variant(row)
                if style:
                    return style

            if raw_sku:
                row = app_conn.execute(
                    f"SELECT style_number, sku, title FROM product_variants WHERE lower(sku)=lower(?){variant_store_clause} LIMIT 1",
                    [raw_sku, *variant_params],
                ).fetchone()
                style = style_from_variant(row)
                if style:
                    return style

            cleaned_title = _clean_lookup_text(raw_title)
            if cleaned_title:
                words = [w for w in re.split(r"[^a-zA-Z0-9]+", cleaned_title) if len(w) >= 3]
                for width in range(min(5, len(words)), 1, -1):
                    phrase = " ".join(words[:width])
                    row = app_conn.execute(
                        f"SELECT style_number, sku, title FROM product_variants WHERE lower(title) LIKE ?{variant_store_clause} AND coalesce(style_number, '') != '' LIMIT 1",
                        [f"%{phrase}%", *variant_params],
                    ).fetchone()
                    style = style_from_variant(row)
                    if style:
                        return style
        except Exception as exc:
            log.warning("[CustomerMaster] variant cache style lookup failed for %s/%s: %s", raw_sku, raw_title, exc)
        finally:
            if app_conn is not None:
                app_conn.close()

    return None

_SHOPIFY_PRODUCT_STYLE_CACHE: dict[tuple[str, str, str, str], str | None] = {}


def _lookup_style_from_shopify_product(
    store: str | None,
    sku: str | None,
    title: str | None,
    product_id: int | str | None = None,
    variant_id: int | str | None = None,
) -> str | None:
    product_id_text = str(product_id or "").strip()
    if not product_id_text:
        return None

    store_code = str(store or "").strip().upper()
    shopify_store = _CUSTOMER_STORE_TO_SHOPIFY.get(store_code, store_code.lower())
    cache_key = (shopify_store, product_id_text, str(variant_id or "").strip(), str(sku or "").strip().lower())
    if cache_key in _SHOPIFY_PRODUCT_STYLE_CACHE:
        return _SHOPIFY_PRODUCT_STYLE_CACHE[cache_key]

    style: str | None = None
    try:
        from services.shopify_service import get_product

        product = get_product(shopify_store, product_id_text)
        product_title = product.get("title") or title
        variants = product.get("variants") or []
        raw_variant_id = str(variant_id or "").strip()
        raw_sku = str(sku or "").strip().lower()

        candidates = []
        if raw_variant_id:
            candidates.extend(v for v in variants if str(v.get("id") or "").strip() == raw_variant_id)
        if raw_sku:
            candidates.extend(v for v in variants if str(v.get("sku") or "").strip().lower() == raw_sku)
        candidates.extend(variants)

        seen_variant_ids: set[str] = set()
        for variant in candidates:
            variant_key = str(variant.get("id") or id(variant))
            if variant_key in seen_variant_ids:
                continue
            seen_variant_ids.add(variant_key)
            variant_sku = variant.get("sku") or sku
            variant_title = variant.get("title") or ""
            style = _extract_customer_style_code(variant_sku, product_title) or _extract_customer_style_code(variant_sku, variant_title)
            if style:
                break

        if not style:
            style = _extract_customer_style_code(product.get("handle"), product_title)
    except Exception as exc:
        log.warning("[CustomerMaster] Shopify product style lookup failed for %s/%s: %s", shopify_store, product_id_text, exc)

    _SHOPIFY_PRODUCT_STYLE_CACHE[cache_key] = style
    return style


def _product_hint_payload(product: CustomerOrderStyleHintProduct, store_code: str) -> dict:
    title = product.title or "Unknown Product"
    sku = product.sku or product.variant_title or ""
    style = _lookup_style_in_products_db(store_code, sku, title, product.product_id)
    if not style:
        style = _extract_customer_style_code(sku, title) or _extract_customer_style_code(product.variant_title, title)
    if not style:
        style = _lookup_style_from_shopify_product(store_code, sku, title, product.product_id, product.variant_id)
    if not style:
        style = _lookup_style_from_shopify_product(store_code, sku, title, product.product_id, product.variant_id)
    return {
        "title": title,
        "sku": sku,
        "variant_title": product.variant_title or "",
        "product_id": product.product_id,
        "variant_id": product.variant_id,
        "style": style,
    }


def _normalize_customer_style_code(value: str) -> str:
    code = str(value or "").strip().upper()
    if code.startswith("DD") and len(code) > 2:
        code = code[2:]
    return code


def _is_customer_style_candidate(value: str) -> bool:
    code = _normalize_customer_style_code(re.sub(r"^[A-Z]{1,4}-", "", str(value or "")))
    if not code or len(code) < 3:
        return False
    if re.fullmatch(r"XS|S|M|L|XL|XXL|XXXL|PLUS|PRE|SALE|CUSTOM|SPECIAL|BLACK|WHITE|NAVY|IVORY|PINK|BLUE|GOLD|ROSE|CHARCOAL", code, re.I):
        return False
    return bool(
        re.fullmatch(r"(?:[A-Z]{1,6})?\d{3,10}[A-Z]{0,5}", code)
        or re.fullmatch(r"[A-Z]{1,8}\d[A-Z0-9]{2,14}", code)
    )


def _extract_customer_style_code(sku: str | None, title: str | None) -> str | None:
    sources = [str(value or "").strip() for value in (sku, title) if str(value or "").strip()]
    for source in sources:
        normalized_source = source.replace("#", "-")
        chunks = [part.strip() for part in re.split(r"[^A-Za-z0-9]+", normalized_source) if part.strip()]
        for idx, chunk in enumerate(chunks):
            normalized = _normalize_customer_style_code(re.sub(r"^(?:IM|IA|NY|S|DD)$", "", chunk, flags=re.I))
            if _is_customer_style_candidate(normalized):
                return normalized
            if re.fullmatch(r"IM|IA|NY|S|DD", chunk, re.I) and idx + 1 < len(chunks):
                next_code = _normalize_customer_style_code(chunks[idx + 1])
                if _is_customer_style_candidate(next_code):
                    return next_code
        for match in re.findall(r"[A-Z]{1,8}\d[A-Z0-9]{2,14}|\d{3,10}[A-Z]{0,5}", normalized_source, re.I):
            normalized = _normalize_customer_style_code(match)
            if _is_customer_style_candidate(normalized):
                return normalized
    return None


@router.post("/order-style-hints")
def post_customer_order_style_hints(
    payload: CustomerOrderStyleHintsRequest,
    user: dict = Depends(require_section(["w_list", "products"])),
):
    store_code = str(payload.store or "").strip().upper()
    clean_order_name = str(payload.order_name or "").strip()
    products = [_product_hint_payload(product, store_code) for product in (payload.products or [])]

    unresolved_titles = {p["title"].strip().lower() for p in products if not p.get("style") and p.get("title")}
    if unresolved_titles and clean_order_name:
        shopify_store = _CUSTOMER_STORE_TO_SHOPIFY.get(store_code, store_code.lower())
        lookup_order_name = clean_order_name
        if not lookup_order_name.startswith("#") and lookup_order_name.isdigit():
            lookup_order_name = f"#{lookup_order_name}"
        try:
            from services.shopify_service import _shopify_get
            qs = urlencode({
                "status": "any",
                "name": lookup_order_name,
                "fields": "id,name,line_items,created_at",
            })
            data = _shopify_get(shopify_store, f"orders.json?{qs}")
            live_by_title: dict[str, str] = {}
            for order in (data.get("orders") or [])[:1]:
                for item in order.get("line_items") or []:
                    title = item.get("title") or item.get("name") or "Unknown Product"
                    sku = item.get("sku") or item.get("variant_title") or ""
                    style = (
                        _lookup_style_in_products_db(store_code, sku, title, item.get("product_id"))
                        or _extract_customer_style_code(sku, title)
                        or _lookup_style_from_shopify_product(store_code, sku, title, item.get("product_id"), item.get("variant_id"))
                    )
                    if style:
                        live_by_title[_clean_lookup_text(title)] = style
            if live_by_title:
                for product in products:
                    if not product.get("style"):
                        product["style"] = live_by_title.get(_clean_lookup_text(product.get("title")))
        except Exception as exc:
            log.warning("[CustomerMaster] Shopify fallback style hint lookup failed for %s %s: %s", shopify_store, clean_order_name, exc)

    return {
        "success": True,
        "store": store_code,
        "shopify_store": _CUSTOMER_STORE_TO_SHOPIFY.get(store_code, store_code.lower()),
        "order_name": clean_order_name,
        "found": bool(products),
        "products": products,
    }


@router.get("/order-style-hints")
def get_customer_order_style_hints(
    store: str = Query(...),
    order_name: str = Query(...),
    user: dict = Depends(require_section(["w_list", "products"])),
):
    store_code = str(store or "").strip().upper()
    shopify_store = _CUSTOMER_STORE_TO_SHOPIFY.get(store_code, store_code.lower())
    clean_order_name = str(order_name or "").strip()
    if not clean_order_name:
        raise HTTPException(status_code=400, detail="order_name is required")
    if not clean_order_name.startswith("#") and clean_order_name.isdigit():
        clean_order_name = f"#{clean_order_name}"

    try:
        from services.shopify_service import _shopify_get
        qs = urlencode({
            "status": "any",
            "name": clean_order_name,
            "fields": "id,name,line_items,created_at",
        })
        data = _shopify_get(shopify_store, f"orders.json?{qs}")
    except Exception as exc:
        log.warning("[CustomerMaster] Shopify style hint lookup failed for %s %s: %s", shopify_store, clean_order_name, exc)
        return {
            "success": False,
            "store": store_code,
            "shopify_store": shopify_store,
            "order_name": clean_order_name,
            "error": str(exc),
            "products": [],
        }

    orders = data.get("orders") or []
    products = []
    for order in orders[:1]:
        for item in order.get("line_items") or []:
            title = item.get("title") or item.get("name") or "Unknown Product"
            sku = item.get("sku") or item.get("variant_title") or ""
            variant_title = item.get("variant_title") or ""
            style = (
                _lookup_style_in_products_db(store_code, sku, title, item.get("product_id"))
                or _extract_customer_style_code(sku, title)
                or _lookup_style_from_shopify_product(store_code, sku, title, item.get("product_id"), item.get("variant_id"))
            )
            products.append({
                "title": title,
                "sku": sku,
                "variant_title": variant_title,
                "product_id": item.get("product_id"),
                "variant_id": item.get("variant_id"),
                "style": style,
            })

    return {
        "success": True,
        "store": store_code,
        "shopify_store": shopify_store,
        "order_name": clean_order_name,
        "found": bool(orders),
        "products": products,
    }
class CustomerDetailsUpdate(BaseModel):
    customer_name: str
    customer_ids: list[int] | None = None
    customer_email: str | None = None
    customer_phone: str | None = None
    customer_company: str | None = None
    customer_address: str | None = None
    customer_country: str | None = None
    # Hand-typed "Customer Since". Kept apart from `first_order_date`, which the
    # sync recomputes on every run. Sending "" clears the override and the synced
    # date takes over again.
    customer_since_override: str | None = None


class CustomerDetailsSaveResult(BaseModel):
    success: bool
    updated: int


class CustomerLinksSaveResult(CustomerDetailsSaveResult):
    customer_links: dict[str, object]



class NewCustomerLeadCellUpdate(BaseModel):
    sheet_row: int
    header: str
    value: str = ""


class NewCustomerLeadRowCreate(BaseModel):
    values: dict[str, str] | None = None


class NewCustomerLeadColumnCreate(BaseModel):
    name: str


NEW_CUSTOMER_LEADS_SPREADSHEET_ID = "1-eNSSlU5T_7aMfFIP5m5be4rajgL1s-nLoZK1vOJXbw"
NEW_CUSTOMER_LEADS_GID = 0
NEW_CUSTOMER_LEADS_URL = (
    f"https://docs.google.com/spreadsheets/d/{NEW_CUSTOMER_LEADS_SPREADSHEET_ID}/edit"
    f"?gid={NEW_CUSTOMER_LEADS_GID}#gid={NEW_CUSTOMER_LEADS_GID}"
)



NEW_CUSTOMER_LEADS_CACHE_KEY = "customer_master:new_customer_leads:v1"


def _lead_col_letter(zero_based_index: int) -> str:
    """Convert a 0-based column index to a Google Sheets column letter."""
    index = zero_based_index + 1
    letters = ""
    while index > 0:
        index, remainder = divmod(index - 1, 26)
        letters = chr(65 + remainder) + letters
    return letters


def _new_customer_leads_sheet_title() -> str:
    require_new_customer_leads()
    from services.sheets import get_sheet_title_by_gid

    sheet_title = get_sheet_title_by_gid(NEW_CUSTOMER_LEADS_SPREADSHEET_ID, NEW_CUSTOMER_LEADS_GID)
    if not sheet_title:
        raise HTTPException(status_code=404, detail="New customer leads sheet tab was not found.")
    return sheet_title


def _read_new_customer_leads_raw(force_refresh: bool = False) -> tuple[str, list[list[str]]]:
    from services.sheets import read_sheet_cached

    sheet_title = _new_customer_leads_sheet_title()
    raw_rows = read_sheet_cached(
        NEW_CUSTOMER_LEADS_SPREADSHEET_ID,
        f"'{sheet_title}'!A1:ZZ5000",
        ttl=120,
        force_refresh=force_refresh,
    )
    return sheet_title, raw_rows or []


def _new_customer_leads_headers(force_refresh: bool = False) -> tuple[str, list[str]]:
    sheet_title, raw_rows = _read_new_customer_leads_raw(force_refresh=force_refresh)
    headers = [str(h or "").strip() for h in raw_rows[0]] if raw_rows else []
    return sheet_title, headers


def _lead_header_key(value: str | None) -> str:
    return re.sub(r"[^a-z0-9]+", "_", str(value or "").strip().lower()).strip("_")


def _pick_lead_value(row: dict[str, str], aliases: set[str]) -> str:
    for key, value in row.items():
        if key in aliases and str(value or "").strip():
            return str(value or "").strip()
    return ""


@router.get("/new-customer-leads", dependencies=[Depends(require_new_customer_leads)])
def get_new_customer_leads(
    force_refresh: bool = Query(default=False),
    user: dict = Depends(_require_wlist_leads()),
):
    cache_key = NEW_CUSTOMER_LEADS_CACHE_KEY
    if not force_refresh:
        cached = cache_get(cache_key)
        if cached is not None:
            return cached

    try:
        sheet_title, raw_rows = _read_new_customer_leads_raw(force_refresh=force_refresh)
    except HTTPException:
        raise
    except Exception as exc:
        log.exception("[CustomerMaster] Failed to read new customer leads sheet")
        raise HTTPException(status_code=502, detail=f"Could not read New Customers Leads sheet: {exc}") from exc

    if not raw_rows:
        payload = {
            "headers": [],
            "rows": [],
            "total": 0,
            "sheet_title": sheet_title,
            "source_url": NEW_CUSTOMER_LEADS_URL,
        }
        cache_set(cache_key, payload, ttl=120)
        return payload

    headers = [str(h or "").strip() for h in raw_rows[0]]
    normalized_headers = [_lead_header_key(h) for h in headers]
    rows: list[dict] = []

    for row_index, raw in enumerate(raw_rows[1:], start=2):
        if not any(str(cell or "").strip() for cell in raw):
            continue
        raw_map: dict[str, str] = {}
        display_map: dict[str, str] = {}
        for idx, header in enumerate(headers):
            if not header:
                continue
            value = str(raw[idx]).strip() if idx < len(raw) else ""
            raw_map[normalized_headers[idx]] = value
            display_map[header] = value

        lead = {
            "sheet_row": row_index,
            "phone_number": _pick_lead_value(raw_map, {"phone", "phone_number", "mobile", "mobile_number", "contact_number", "whatsapp", "whatsapp_number"}),
            "date": _pick_lead_value(raw_map, {"date", "lead_date", "created_date", "created_at", "timestamp", "time_stamp", "submitted_at"}),
            "contacted": _pick_lead_value(raw_map, {"contacted", "whether_they_ve_been_contacted", "whether_they_have_been_contacted", "called", "reached", "status"}),
            "language": _pick_lead_value(raw_map, {"language", "language_they_speak", "what_language_they_speak", "preferred_language"}),
            "note": _pick_lead_value(raw_map, {"note", "notes", "note_section", "remarks", "comment", "comments"}),
            "raw": display_map,
        }
        lead["name"] = _pick_lead_value(raw_map, {"name", "customer", "customer_name", "full_name", "lead_name"})
        lead["email"] = _pick_lead_value(raw_map, {"email", "email_address", "customer_email"})
        rows.append(lead)

    payload = {
        "headers": headers,
        "rows": rows,
        "total": len(rows),
        "sheet_title": sheet_title,
        "source_url": NEW_CUSTOMER_LEADS_URL,
    }
    cache_set(cache_key, payload, ttl=120)
    return payload


@router.put("/new-customer-leads/cell", dependencies=[Depends(require_new_customer_leads)])
def update_new_customer_lead_cell(
    data: NewCustomerLeadCellUpdate,
    user: dict = Depends(_require_wlist_leads(need_edit=True)),
):
    if data.sheet_row < 2:
        raise HTTPException(status_code=400, detail="Cannot edit header row")
    header = str(data.header or "").strip()
    if not header:
        raise HTTPException(status_code=400, detail="Column header is required")

    try:
        from services.sheets import write_sheet

        sheet_title, headers = _new_customer_leads_headers(force_refresh=True)
        try:
            col_index = next(idx for idx, current in enumerate(headers) if current == header)
        except StopIteration:
            raise HTTPException(status_code=404, detail=f"Column '{header}' was not found")

        cell_range = f"'{sheet_title}'!{_lead_col_letter(col_index)}{data.sheet_row}"
        write_sheet(NEW_CUSTOMER_LEADS_SPREADSHEET_ID, cell_range, [[str(data.value or "")]], value_input_option="RAW")
        cache_delete(NEW_CUSTOMER_LEADS_CACHE_KEY)
        return {"ok": True, "cell": cell_range, "value": data.value}
    except HTTPException:
        raise
    except Exception as exc:
        log.exception("[CustomerMaster] Failed to update new customer lead cell")
        raise HTTPException(status_code=500, detail=f"Failed to write lead cell: {exc}") from exc


@router.post("/new-customer-leads/row", dependencies=[Depends(require_new_customer_leads)])
def add_new_customer_lead_row(
    data: NewCustomerLeadRowCreate,
    user: dict = Depends(_require_wlist_leads(need_edit=True)),
):
    try:
        from services.sheets import append_sheet_rows

        sheet_title, headers = _new_customer_leads_headers(force_refresh=True)
        if not headers:
            headers = ["Store", "First Name", "Last Name", "Email", "Phone", "Country", "Contacted", "language", "Notes"]
        values_by_header = {str(k or "").strip(): str(v or "") for k, v in (data.values or {}).items()}
        row_values = [values_by_header.get(header, "") for header in headers]
        if not any(str(value).strip() for value in row_values) and row_values:
            row_values[0] = "New"
        append_sheet_rows(NEW_CUSTOMER_LEADS_SPREADSHEET_ID, f"'{sheet_title}'!A:ZZ", [row_values], value_input_option="RAW")
        cache_delete(NEW_CUSTOMER_LEADS_CACHE_KEY)
        return {"ok": True}
    except Exception as exc:
        log.exception("[CustomerMaster] Failed to add new customer lead row")
        raise HTTPException(status_code=500, detail=f"Failed to add lead row: {exc}") from exc


@router.post("/new-customer-leads/column", dependencies=[Depends(require_new_customer_leads)])
def add_new_customer_lead_column(
    data: NewCustomerLeadColumnCreate,
    user: dict = Depends(_require_wlist_leads(need_edit=True)),
):
    name = str(data.name or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Column name is required")

    try:
        from services.sheets import write_sheet

        sheet_title, headers = _new_customer_leads_headers(force_refresh=True)
        if any(_lead_header_key(header) == _lead_header_key(name) for header in headers):
            raise HTTPException(status_code=400, detail="Column already exists")
        col_index = len(headers)
        cell_range = f"'{sheet_title}'!{_lead_col_letter(col_index)}1"
        write_sheet(NEW_CUSTOMER_LEADS_SPREADSHEET_ID, cell_range, [[name]], value_input_option="RAW")
        cache_delete(NEW_CUSTOMER_LEADS_CACHE_KEY)
        return {"ok": True, "column": name, "cell": cell_range}
    except HTTPException:
        raise
    except Exception as exc:
        log.exception("[CustomerMaster] Failed to add new customer lead column")
        raise HTTPException(status_code=500, detail=f"Failed to add lead column: {exc}") from exc

@router.get("")
def list_customers(
    store:          str | None = Query(None),
    health:         str | None = Query(None),
    persona:        str | None = Query(None),
    country:        str | None = Query(None),
    assignee:       str | None = Query(None),
    recommendation: str | None = Query(None),
    search:         str | None = Query(None),
    drafts:         str | None = Query(None, description='"__has_drafts__" or "__no_drafts__"'),
    limit:          int        = Query(default=200, ge=1, le=500),
    offset:         int        = Query(default=0, ge=0),
    slim:           bool       = Query(default=False),
    sort_by:        str | None = Query(None),
    sort_dir:       str | None = Query(None, pattern="^(asc|desc)$"),
    group_by_identity: bool    = Query(default=False),
    user: dict = Depends(require_section(["w_list", "products"])),
):
    """List customers.

    `slim=true` trims each row's `shopify_top_orders` to the single entry the
    table cell reads and adds `shopify_top_orders_count`; the full history for
    one customer comes from `/orders` below. That column is ~84% of a 200-row
    page, and the list view never reads past its first element. The default is
    False, so any existing caller keeps the old shape.
    """
    from services.customer_master_service import get_customer_master
    return get_customer_master(store=store, health=health, persona=persona,
                               country=country, recommendation=recommendation,
                               search=search, drafts=drafts, assignee=assignee,
                               limit=limit, offset=offset, slim=slim,
                               sort_by=sort_by, sort_dir=sort_dir,
                               group_by_identity=group_by_identity)


def _customer_history_rows(conn, name: str, customer_ids: list[int] | None):
    """Read exactly the active identities selected by the overview row."""
    if customer_ids is not None:
        ids = sorted(set(customer_ids))
        if not ids or len(ids) > 100 or any(value <= 0 for value in ids):
            raise HTTPException(status_code=400, detail="Supply 1 to 100 positive customer IDs")
        marks = ",".join("?" for _ in ids)
        rows = conn.execute(f"SELECT * FROM customer_master WHERE id IN ({marks}) AND source_active=1 ORDER BY id", ids).fetchall()
        if len(rows) != len(ids):
            raise HTTPException(status_code=404, detail="Customer selection is no longer active; refresh the list")
        normalized = " ".join(name.split()).casefold()
        if any(" ".join(str(row["customer_name"] or "").split()).casefold() != normalized for row in rows):
            raise HTTPException(status_code=409, detail="Customer selection changed; refresh the list")
        return rows
    rows = conn.execute("SELECT * FROM customer_master WHERE lower(trim(customer_name))=lower(trim(?)) AND source_active=1 ORDER BY id LIMIT 2", (name,)).fetchall()
    if len(rows) > 1:
        raise HTTPException(status_code=409, detail="Customer name is ambiguous; supply customer_ids")
    return rows


@router.get("/orders")
def get_customer_orders(
    customer_name: str = Query(..., min_length=1),
    customer_ids: list[int] | None = Query(default=None),
    user: dict = Depends(require_section(["w_list", "products"])),
):
    """Full `shopify_top_orders` history for one customer, across every store.

    Paired with `list?slim=true`: the table carries only the top order, and
    this is fetched once when a customer popup opens.
    """
    from services.customer_master_service import _parse_top_orders, _attach_style_numbers_to_top_orders
    from database import get_db

    _ensure_schema_once()
    name = customer_name.strip()
    with get_db() as conn:
        rows = _customer_history_rows(conn, name, customer_ids)

    orders: list = []
    for row in rows:
        top_ords = _attach_style_numbers_to_top_orders(row["store"], row["shopify_top_orders"])
        for order in _parse_top_orders(top_ords):
            if isinstance(order, dict):
                order.setdefault("store", row["store"])
            orders.append(order)

    return {"customer_name": name, "orders": orders, "count": len(orders)}


# ─────────────────────────────────────────────────────────────────────
# Order Details — the line-item view of one customer's purchase history
# ─────────────────────────────────────────────────────────────────────
#
# Everything here is DERIVED from data the platform already holds. The
# `shopify_top_orders` blob on `customer_master` is written by the Shopify sync
# and already carries order number, date, paid total, currency, financial
# status and, per line, title / sku / variant / quantity / unit price / image —
# with `style_number` injected at read time. Calling Shopify again per popup
# would add seconds of latency to re-fetch what is already on disk, so this
# endpoint reshapes what exists and joins the one thing that lives elsewhere:
# refunds.
#
# The reshaping that is NOT free, and why it is done here rather than in the
# component:
#   • colour/size are fused into one `variant_title` string
#   • refunds live in their own table, keyed by order name + product title
#   • the summary is an aggregate over every line of every order
# Doing that in React would mean re-deriving it on every render, in a component
# that also has to lay it out. One shaped payload, one place to fix.


class CustomerOrderLine(BaseModel):
    """One line item, flattened — the row the Order Details table draws."""

    sku: str = ""
    """True when `sku` was DERIVED from the product's own SKU pattern rather
    than read from a catalogue row — the UI marks these so nobody mistakes a
    reconstruction for a confirmed identifier."""
    sku_derived: bool = False
    title: str = ""
    style_number: str | None = None
    color: str | None = None
    size: str | None = None
    variant_title: str = ""
    quantity: int = 0
    unit_price: float = 0.0
    # Pre-discount unit price, only when a discount lowered it ($689 -> $25).
    original_unit_price: float | None = None
    # What the buyer paid per unit in their own currency (order `paid_currency`).
    paid_unit_price: float | None = None
    # Shopify returns `product: null` for this line: the product was deleted.
    product_deleted: bool = False
    # A charge typed in as an item (shipping, marketplace fee, tax) — not a garment.
    is_charge: bool = False
    line_total: float = 0.0
    image_url: str | None = None
    product_id: str | None = None
    variant_id: str | None = None
    # ── returns ──
    refunded: bool = False
    refunded_amount: float = 0.0
    refund_reason: str | None = None
    refund_date: str | None = None


class CustomerOrderDetail(BaseModel):
    """One order, with its lines and its own money rollup."""

    order_name: str = ""
    store: str | None = None
    created_at: str = ""
    currency: str = "USD"
    financial_status: str = ""
    order_total: float = 0.0
    items_count: int = 0
    units_count: int = 0
    refunded_amount: float = 0.0
    net_total: float = 0.0
    needs_fx: bool = False
    """Whole days between the order date and today. The popup shows "142 days
    ago" beside the date because a bare date makes the reader do the
    subtraction, and recency is the thing they are actually reading for."""
    days_since_order: int | None = None
    """Position in this customer's own history — order 3 of 7. Cheap to
    compute here, impossible for a component that only sees one order."""
    sequence: int | None = None
    # "none" | "partial" | "full" — the honest three states, see _return_status.
    return_status: str = "none"
    """Why this order shows a return but no amounts — empty when it has them.

    A returned order with no figures is not a bug to hide behind a dash. There
    are two distinct causes and they deserve different words: the order is
    older than the refund sync's window and never will be covered, or it is
    inside the window and simply has not been synced yet. One is permanent,
    the other resolves itself."""
    return_detail: str | None = None
    lines: list[CustomerOrderLine] = []


# The ROUTINE refund sync uses a 90-day window, so an older order has simply
# never been fetched. That is no longer permanent: the sync endpoint now
# accepts a lookback of up to 3650 days, so a backfill can reach these orders.
# The wording below reflects that — "not covered by the syncs run so far",
# not "impossible".
_REFUND_SYNC_ROUTINE_DAYS = 90


class CustomerFavouriteItem(BaseModel):
    """One variant this customer buys repeatedly — the exact SKU, colour and
    size, not just a style. Ranked by UNITS rather than money, because "what do
    they reorder" is a different question from "what did they spend most on":
    six cheap dresses in the same size say more about their buying than one
    expensive gown."""

    sku: str = ""
    style_number: str | None = None
    title: str = ""
    color: str | None = None
    size: str | None = None
    image_url: str | None = None
    units: int = 0
    orders: int = 0
    total_spent: float = 0.0
    last_ordered: str | None = None


class CustomerOrderDetailsSummary(BaseModel):
    orders_count: int = 0
    units_count: int = 0
    gross_paid: float = 0.0
    refunded_amount: float = 0.0
    net_paid: float = 0.0
    has_unconverted_orders: bool = False
    returned_orders: int = 0
    return_rate: float = 0.0
    currency: str = "USD"
    first_order_date: str | None = None
    last_order_date: str | None = None
    avg_order_value: float = 0.0
    top_color: str | None = None
    top_size: str | None = None
    distinct_styles: int = 0
    distinct_skus: int = 0
    """Days between this customer's first and most recent order — the span the
    relationship covers, which two bare dates do not communicate."""
    lifetime_days: int | None = None
    days_since_last_order: int | None = None
    """Average gap between consecutive orders — how often this customer comes
    back, which two bare dates do not say. None below two orders, because a
    single order has no interval to average."""
    avg_days_between_orders: int | None = None
    """The variants, colours and sizes they buy most, ranked by units."""
    top_items: list[CustomerFavouriteItem] = []
    top_sizes: list[dict] = []
    top_colors: list[dict] = []


class StyleStockEntry(BaseModel):
    """What is left of one style, and whether it opens in Products.

    Every field here exists to stop a number being read as a stronger claim than
    it is — see `services/style_stock.py` for the three defects that made that
    necessary.
    """

    """NULL means UNKNOWN, and the UI must not draw it as 0. `status` says which
    kind of unknown it is."""
    qty: int | None = None
    """Which table the number came from — "variants" (the inventory sync),
    "catalogue" or "dashboard"."""
    source: str | None = None
    """When the number was true, taken from the rows THIS style was computed
    from — never from another style, and never from the time of this request."""
    as_of: str | None = None
    """What that timestamp means: "inventory_sync" (we counted the stock then)
    or "record_written" (a row was rewritten then, which is not the same claim)."""
    as_of_kind: str | None = None
    """ok | stale | unverified | ambiguous | unknown."""
    status: str = "unknown"
    """Which store's inventory this is: a store code, "all stores agree", the
    store-less roll-up marker "*", or "ambiguous" when the stores disagree."""
    scope: str | None = None
    """Per-store quantities, never summed — so the caller can show its own
    store's figure instead of a total that counts mirrored stock four times."""
    by_store: dict[str, int] = {}
    """The style spelled exactly as the Products dashboard holds it, ready to be
    put straight into `/products?style=`. None when Products does not list this
    style, which is what makes it render as plain text instead of a link."""
    link_style: str | None = None


class CustomerOrderDetailsResponse(BaseModel):
    customer_name: str
    summary: CustomerOrderDetailsSummary
    orders: list[CustomerOrderDetail] = []
    """Stock and Products-linkability for every style in `orders`, keyed by the
    UPPER-CASED style code.

    Carried on this response rather than fetched per row: the sheet already has
    everything else it draws from here, and a second request per style would be
    forty round trips for a table that renders in one pass. A style missing from
    this map is UNKNOWN, not zero — the two must not look alike."""
    stock_by_style: dict[str, StyleStockEntry] = {}
    """True when refund rows were matched by title because the refund table
    carries no SKU — lets the UI be honest about an approximate match rather
    than presenting it as exact."""
    refunds_matched_by_title: bool = False


# Schema migration is a STARTUP concern, not a per-request one. `_ensure_table`
# is a 167-line routine that runs ~25 CREATE/ALTER/PRAGMA statements, and it was
# being executed on every popup open — against a 359 MB SQLite file, taking a
# write lock that queues behind the background sync. That, not the data, is why
# this tab felt slow. The schema cannot change within a process lifetime, so
# running it once per worker is sufficient and the rest is pure waste.
_SCHEMA_READY = False


def _ensure_schema_once() -> None:
    global _SCHEMA_READY
    if _SCHEMA_READY:
        return
    from services.customer_master_service import _ensure_table

    _ensure_table()
    _SCHEMA_READY = True


_SIZE_TOKEN = re.compile(r"^(?:\d{1,2}(?:-\d{1,2})?|X{0,3}[SLM]|XX?X?L|XS|PLUS|O/S|ONE SIZE)$", re.I)


def _split_variant_title(variant_title: str | None, title: str | None = None) -> tuple[str | None, str | None]:
    """Colour and size for one line item, from whichever field actually holds
    them in this store's data.

    Three real shapes, all confirmed against live rows:
      * `"Sienna / 3XL"` — the normal Shopify variant. Split on the LAST
        separator: `"Nude/Multi / 20"` is a genuine colour containing a slash,
        and a naive `split("/")` yields colour `"Nude"`, size `"Multi"` —
        silently wrong rather than obviously broken.
      * `"1580-Hot Pink-12"` — FAIRE, which packs style, colour and size into
        one hyphenated token. Rendered whole it filled the Colour column with
        the entire string.
      * variant empty, e.g. `"T8046M LILAC/BLUE 14-16"` — IA, where the title
        itself is the only carrier. Half of IA's lines have no variant at all.

    Returns `(None, None)` rather than guessing when nothing matches: a blank
    cell is honest, a wrong colour is not.
    """
    raw = (variant_title or "").strip()

    if "/" in raw:
        color, _, size = raw.rpartition("/")
        color, size = color.strip(), size.strip()
        if color and size:
            return color, size

    if raw and "-" in raw:
        # "<style>-<colour>-<size>": only trust it when the tail really looks
        # like a size, otherwise a hyphenated colour name would be split.
        parts = [part.strip() for part in raw.split("-") if part.strip()]
        if len(parts) >= 3 and _SIZE_TOKEN.match(parts[-1]):
            return " ".join(parts[1:-1]) or None, parts[-1]

    if raw:
        return raw, None

    # No variant at all — the title is the only source left.
    text = re.sub(r"\s+", " ", str(title or "").strip())
    if text:
        tokens = text.split(" ")
        if len(tokens) >= 3 and _SIZE_TOKEN.match(tokens[-1]):
            # Trailing token is the size; the token(s) before it, in caps or
            # slashed form, are the colour.
            colour_tokens = [tok for tok in tokens[1:-1] if tok.isupper() or "/" in tok]
            if colour_tokens:
                return " ".join(colour_tokens), tokens[-1]
    return None, None


def _norm_order_name(value: str | None) -> str:
    """Order names are compared across two tables that do not agree on the
    leading `#` — normalise rather than trusting either side."""
    return str(value or "").strip().lstrip("#").lower()


def _norm_title(value: str | None) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip().lower()


def _return_status(financial_status: str, refunded_amount: float, order_total: float) -> str:
    """Full vs partial return, preferring Shopify's own verdict.

    `financial_status` is authoritative when it is explicit — Shopify decided
    it. The amount comparison is only a fallback, and it is deliberately fuzzy
    (a cent of rounding, or shipping excluded from a refund, must not turn a
    full return into a partial one).
    """
    status = (financial_status or "").strip().lower()
    if status == "refunded":
        return "full"
    if status == "partially_refunded":
        return "partial"
    if refunded_amount <= 0:
        return "none"
    if order_total > 0 and refunded_amount >= order_total - 0.01:
        return "full"
    return "partial"


def _variant_details(store: str | None, variant_ids: set[str], product_ids: set[str]) -> tuple[dict, dict]:
    """Exact per-variant SKU, colour and size, in one batched query.

    Shopify returns a line-item SKU for TDO (99.1%) and for **0.0%** of IA, KOS
    and WDO lines, so those stores showed an empty SKU column.

    An earlier version of this filled the gap from `products.sku` — and that was
    WRONG. `products` holds one row per product, and its `sku` is the FIRST
    variant's: an Eggplant / 14 line was rendered with SKU `1249-Silver-2`,
    a real SKU belonging to a different variant. A plausible-looking wrong
    identifier is worse than a blank, because nobody can tell it is wrong.

    `product_variants` is keyed by `variant_id`, which is exactly what the line
    item carries, so every SKU returned here belongs to the variant that was
    actually bought. It is a partial catalogue — roughly 26k variants against
    52k products, so discontinued products are absent — and measured coverage
    of the previously-blank lines is IA 28%, KOS 78%, WDO 23%. Those remaining
    lines stay blank on purpose: their variants are no longer in the catalogue
    and there is no truthful way to recover them here.

    Colour and size come back too, since the same table stores them normalised
    and they are more reliable than parsing a variant title.
    """
    from database import get_db

    by_variant: dict[str, dict] = {}
    images: dict[str, str] = {}
    patterns: dict[str, str] = {}
    if not variant_ids and not product_ids:
        return by_variant, images, patterns

    store_code = _normalize_product_store(store)
    try:
        with get_db() as conn:
            ids = [vid for vid in variant_ids if vid]
            for start in range(0, len(ids), 400):
                chunk = ids[start:start + 400]
                placeholders = ",".join("?" for _ in chunk)
                params: list[object] = list(chunk)
                store_clause = ""
                if store_code in {"TDO", "WDO", "KOS", "IM"}:
                    store_clause = " AND upper(store_name) = ?"
                    params.append(store_code)
                for row in conn.execute(
                    f"""
                    SELECT CAST(variant_id AS TEXT) AS vid, sku, color, size, style_number
                    FROM product_variants
                    WHERE CAST(variant_id AS TEXT) IN ({placeholders}){store_clause}
                    """,
                    params,
                ):
                    by_variant[str(row["vid"])] = {
                        "sku": (row["sku"] or "").strip(),
                        "color": (row["color"] or "").strip(),
                        "size": (row["size"] or "").strip(),
                        "style_number": (row["style_number"] or "").strip(),
                    }
    except Exception as exc:  # noqa: BLE001 - a SKU is supplementary
        log.warning("[CustomerMaster] variant lookup failed: %s", exc)

    # Product images, for the Analytics order list. Product-level is correct
    # here: it is a thumbnail of the product, not an identifier, so the
    # first-variant caveat above does not apply.
    db_path = getattr(settings, "DATA_DB_PATH", None) or getattr(settings, "DB_PATH", "backend/data.db")
    try:
        with sqlite3.connect(f"file:{db_path}?mode=ro", uri=True) as conn:
            conn.row_factory = sqlite3.Row
            ids = [pid for pid in product_ids if pid]
            for start in range(0, len(ids), 400):
                chunk = ids[start:start + 400]
                placeholders = ",".join("?" for _ in chunk)
                params = list(chunk)
                store_clause = ""
                if store_code in {"TDO", "WDO", "KOS", "IM"}:
                    store_clause = " AND upper(store_name) = ?"
                    params.append(store_code)
                for row in conn.execute(
                    f"""
                    SELECT CAST(product_id AS TEXT) AS pid, image_url, sku
                    FROM products
                    WHERE CAST(product_id AS TEXT) IN ({placeholders}){store_clause}
                    """,
                    params,
                ):
                    url = (row["image_url"] or "").strip()
                    if url:
                        images[str(row["pid"])] = url
                    # The product's own SKU proves this store's pattern. Only a
                    # genuine `<style>-<colour>-<size>` counts: the last segment
                    # must look like a size, or a hyphenated colour name would
                    # be mistaken for one.
                    product_sku = (row["sku"] or "").strip()
                    parts = [part for part in product_sku.split("-") if part]
                    if len(parts) >= 3 and _SIZE_TOKEN.match(parts[-1]):
                        patterns[str(row["pid"])] = parts[0]
    except Exception as exc:  # noqa: BLE001 - an image is decoration
        log.warning("[CustomerMaster] product image lookup failed: %s", exc)

    return by_variant, images, patterns


_STORE_SKU_PATTERN_CACHE: dict[str, bool] = {}

# Style/title -> product image, per store. Built once and reused, because it is
# the same answer for every customer and rebuilding it per request would mean
# scanning TDO's 50k products on every popup open.
_STORE_IMAGE_CACHE: dict[str, tuple[float, dict[str, str], dict[str, str]]] = {}
_STORE_IMAGE_TTL_SECONDS = 1800


def _style_suffixes(prefix: str) -> list[str]:
    """`CDJ810` -> `DJ810`, `J810` — the same style with its vendor code trimmed.

    The two systems do NOT spell a style the same way, which is the whole
    reason images went missing. `products` stores the merchant's full SKU
    prefix (`CDJ810` = Cinderella Divine + J810), while an order's title
    carries only the vendor's own style (`J810`). Same dress, different string,
    so an equality check finds nothing.

    Only leading LETTERS are trimmed, at most four, and the remainder must keep
    a digit and stay at least four characters — so `1249` is never shortened
    into something that could collide with another style.
    """
    match = re.match(r"^([A-Za-z]{1,4})(\d.*|[A-Za-z]\d.*)$", prefix)
    if not match:
        return []
    out: list[str] = []
    for start in range(1, len(match.group(1)) + 1):
        suffix = prefix[start:].upper()
        if len(suffix) >= 4 and re.search(r"\d", suffix):
            out.append(suffix)
    return out


def _store_image_maps(store: str | None) -> tuple[dict[str, str], dict[str, str]]:
    """Two fallback lookups for a product image: by STYLE number, and by title.

    Measured need: **33.7% of order lines carry no image at all**, and — the
    detail that makes the obvious fix useless — almost none of those lines
    carry a `product_id` either, so a product_id lookup rescues virtually
    nothing. What they DO have is a style number and a title.

    A style maps to an image because a style is the SKU prefix: any product
    whose SKU starts `1830-` is that dress in some colour, and its photo is the
    right photo. Title is a weaker second pass for the handful of lines whose
    style cannot be read.

    Measured coverage of all order lines: 66.3% before any fallback, 89.3% with
    exact style matching, **94.9% once vendor-prefixed styles are matched by
    suffix** — see `_style_suffixes` for why the two systems spell a style
    differently.
    """
    import time

    store_code = _normalize_product_store(store)
    cached = _STORE_IMAGE_CACHE.get(store_code)
    if cached and (time.time() - cached[0]) < _STORE_IMAGE_TTL_SECONDS:
        return cached[1], cached[2]

    by_style: dict[str, str] = {}
    by_title: dict[str, str] = {}
    # A suffix is only usable if it identifies ONE product. `suffix_owners`
    # tracks which prefixes claim each suffix so ambiguous ones can be dropped.
    suffix_owners: dict[str, set] = {}
    suffix_image: dict[str, str] = {}
    db_path = getattr(settings, "DATA_DB_PATH", None) or getattr(settings, "DB_PATH", "backend/data.db")
    try:
        with sqlite3.connect(f"file:{db_path}?mode=ro", uri=True) as conn:
            conn.row_factory = sqlite3.Row
            for row in conn.execute(
                """
                SELECT sku, title, image_url FROM products
                WHERE upper(store_name) = ?
                  AND image_url IS NOT NULL AND trim(image_url) != ''
                """,
                (store_code,),
            ):
                image = (row["image_url"] or "").strip()
                if not image:
                    continue
                sku = (row["sku"] or "").strip()
                if sku and "-" in sku:
                    prefix = sku.split("-")[0].upper()
                    # `setdefault` keeps the FIRST image seen for a style, so a
                    # style resolves to one stable photo rather than flickering
                    # between colourways on every rebuild.
                    by_style.setdefault(prefix, image)
                    for suffix in _style_suffixes(prefix):
                        suffix_owners.setdefault(suffix, set()).add(prefix)
                        suffix_image.setdefault(suffix, image)
                title = _clean_lookup_text(row["title"])
                if title:
                    by_title.setdefault(title, image)

        # Only suffixes owned by exactly one product survive. Measured: this
        # keeps ~70k usable keys across the stores while making a wrong-photo
        # match structurally impossible, and it recovers MORE than the naive
        # version did (94.9% vs 94.5%) because the ambiguous keys it drops were
        # never reliable matches anyway.
        for suffix, owners in suffix_owners.items():
            if len(owners) == 1 and suffix not in by_style:
                by_style[suffix] = suffix_image[suffix]
    except Exception as exc:  # noqa: BLE001 - an image is decoration
        log.warning("[CustomerMaster] image map build failed for %s: %s", store_code, exc)

    _STORE_IMAGE_CACHE[store_code] = (time.time(), by_style, by_title)
    return by_style, by_title


def _store_uses_style_colour_size(store: str | None) -> bool:
    """Whether this store builds SKUs as `<style>-<colour>-<size>`.

    Keyed on the STORE, not the product. The earlier version looked up the
    pattern from the line's own `product_id`, which fails for exactly the
    products that need it — discontinued items are missing from `products`, so
    the lookup returned nothing and the SKU stayed blank even though the style,
    colour and size were all known and displayed on screen.

    The convention is a property of the store's catalogue, so it is measured
    once from a sample: WDO 96%, KOS 100%, IM 94%, TDO 83% of SKUs follow it.
    Cached per process — a merchant does not change SKU convention at runtime.
    """
    store_code = _normalize_product_store(store)
    if store_code in _STORE_SKU_PATTERN_CACHE:
        return _STORE_SKU_PATTERN_CACHE[store_code]

    matches = total = 0
    db_path = getattr(settings, "DATA_DB_PATH", None) or getattr(settings, "DB_PATH", "backend/data.db")
    try:
        with sqlite3.connect(f"file:{db_path}?mode=ro", uri=True) as conn:
            conn.row_factory = sqlite3.Row
            for row in conn.execute(
                """
                SELECT sku FROM products
                WHERE upper(store_name) = ? AND sku IS NOT NULL AND trim(sku) != ''
                LIMIT 400
                """,
                (store_code,),
            ):
                total += 1
                parts = [part for part in (row["sku"] or "").split("-") if part]
                if len(parts) >= 3 and _SIZE_TOKEN.match(parts[-1]):
                    matches += 1
    except Exception as exc:  # noqa: BLE001 - a missing pattern only costs a blank SKU
        log.warning("[CustomerMaster] SKU pattern probe failed for %s: %s", store_code, exc)

    # A clear majority, not a coincidence — below this the convention is not
    # safe to apply and blank stays the honest answer.
    verdict = total >= 20 and (matches / total) >= 0.8
    _STORE_SKU_PATTERN_CACHE[store_code] = verdict
    return verdict
