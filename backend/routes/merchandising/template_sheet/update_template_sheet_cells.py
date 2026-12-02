# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations
import re
import json
import uuid
import urllib.parse as urlparse
import sqlite3
import hashlib
import math
from pathlib import Path
from datetime import datetime, timezone
from dataclasses import dataclass
from fastapi import APIRouter, Depends, HTTPException, File, UploadFile, Query
from pydantic import BaseModel, Field
from typing import List, Any, Optional

from auth import require_section, get_current_user, check_section_access, require_admin
from config import settings
from redis_cache import cache_delete_pattern
from services.sheets import read_sheet, read_sheet_cached, write_sheet, append_sheet_rows, get_sheet_title_by_gid, get_sheet_id_by_title, get_sheet_titles, batch_update, batch_write_cells, invalidate_read_cache
from services.viktor_registry import discard_unreferenced_asset, read_registry, registry_lock, write_registry
from database import get_db

router = APIRouter(prefix="/api/merchandising/template-sheet", tags=["merchandising"])

# ── Pydantic Models ───────────────────────────────────────────────────────────

class CellUpdate(BaseModel):
    sheet_row: int
    col_index: int
    value: Any

class BatchCellUpdateItem(BaseModel):
    sheet_row: int
    col_index: int
    value: Any

class BatchCellUpdate(BaseModel):
    updates: List[BatchCellUpdateItem]

class RowAdd(BaseModel):
    values: List[str]
    sheet_row: int | None = None

class ColumnAdd(BaseModel):
    name: str

class ColumnUpdate(BaseModel):
    col_index: int
    name: str

class CustomSheetCreate(BaseModel):
    section_group: str
    label: str
    sheet_url: str
    tab_name: str
    viewer_emails: Optional[str] = "*"
    editor_emails: Optional[str] = "*"
    fields: List[str] = Field(default_factory=list, max_length=100)
    initial_rows: int = Field(default=0, ge=0, le=1000)

class CustomSheetUpdate(BaseModel):
    label: str
    sheet_url: str
    tab_name: str
    viewer_emails: Optional[str] = "*"
    editor_emails: Optional[str] = "*"

class WorkflowRunRequest(BaseModel):
    sheet_row: int
    input_value: str = ""
    custom_changes: str = ""

class NewTaskRequestCreate(BaseModel):
    task_goal: str = Field(max_length=45000)
    detailed_prompt: str = Field(max_length=45000)
    links_files: str = Field(default="", max_length=45000)

class InvoiceRequestCreate(BaseModel):
    dashboard_row: int
    store_key: str
    template_key: str
    order_name: str
    invoice_data: dict[str, Any]
    action: str = "preview"
    revision_of: str = ""
    discount_type: str = ""
    discount_value: str = ""
    refresh_data: bool = False

class InvoiceTemplateUpload(BaseModel):
    file_name: str
    content: str

# ── Helpers ───────────────────────────────────────────────────────────────────

def _parse_url_config(sheet_key: str = "template") -> tuple[str, int]:
    """Parse spreadsheet ID and gid from a configured sheet URL."""
    from services.wlist_integrations import require_sheet_tab
    require_sheet_tab(sheet_key)
    sheet_urls = {
        "template": settings.TEMPLATE_SHEET_URL,
        "wholesale_oos": getattr(settings, "WHOLESALE_OOS_SHEET_URL", ""),
    }
    url = sheet_urls.get(sheet_key)
    if not url:
        raise HTTPException(status_code=404, detail="Unknown template sheet")
    # Extract Spreadsheet ID
    match = re.search(r"/d/([a-zA-Z0-9-_]+)", url)
    if not match:
        raise HTTPException(status_code=500, detail=f"Invalid {sheet_key} sheet URL in backend configuration")
    spreadsheet_id = match.group(1)
    
    # Extract GID
    try:
        parsed = urlparse.urlparse(url)
        query_params = urlparse.parse_qs(parsed.query)
        gid = int(query_params.get("gid", [0])[0])
    except Exception:
        gid = 0
        
    return spreadsheet_id, gid

def _col_letter(index: int) -> str:
    """Convert a 0-based column index to a Google Sheets column letter."""
    if index < 0:
        return ""
    result = ""
    while index >= 0:
        result = chr(65 + (index % 26)) + result
        index = (index // 26) - 1
    return result


@dataclass(frozen=True)
class SheetConfig:
    key: str
    section: str | list[str]
    edit_section: str | list[str] | None = None
    url: str = ""
    spreadsheet_id: str = ""
    gid: Optional[int] = None
    tab_name: str = ""
    range_name: str = "A1:ZZ"
    append_range: str = "A:ZZ"
    min_append_col_index: int = 0
    cache_patterns: tuple[str, ...] = ()
    viewer_emails: Optional[str] = None
    editor_emails: Optional[str] = None
    # (section, feature key) additionally required for edits, e.g. a per-person edit grant.
    edit_feature: Optional[tuple[str, str]] = None


def _spreadsheet_id_from_url(url: str) -> str:
    """Extract a spreadsheet id without raising.

    `_parse_sheet_url` raises HTTPException on a bad URL. Calling it while
    building the config registry would mean one malformed URL breaks every
    sheet, not just its own, since `_named_sheet_configs()` constructs the
    entire dict on every request. Returning "" defers the failure to the
    request for that specific sheet, which already handles an empty id.
    """
    match = re.search(r"/d/([a-zA-Z0-9-_]+)", url or "")
    return match.group(1) if match else ""


def _named_sheet_configs() -> dict[str, SheetConfig]:
    return {
        "template": SheetConfig("template", "products", url=settings.TEMPLATE_SHEET_URL),
        "alt_tag": SheetConfig(
            "alt_tag",
            "collection",
            edit_section="collection",
            url=getattr(settings, "ALT_TAG_SHEET_URL", ""),
            tab_name="Products",
            gid=1673408662,
            range_name="A1:ZZ",
        ),
        # Dropship Checker — Sheet1 (orders) + Sheet2 (line-item detail).
        #
        # Deliberately configured with `spreadsheet_id` rather than `url`:
        # `_resolve_named_sheet` pins `gid` from the URL when one is present,
        # and this sheet's URL carries `gid=0`. With `url` set, a request for
        # `?tab=Sheet2` would resolve sheet_name="Sheet2" but keep gid=0, so
        # row/column deletes — which address the tab by gid — would silently
        # mutate Sheet1. Leaving gid unset lets it resolve per tab from the tab
        # name, and `source_url` is then auto-built pointing at the right tab.
        "dropship_checker": SheetConfig(
            "dropship_checker",
            "dropship_checker",
            edit_section="dropship_checker",
            edit_feature=("dropship_checker", "can_feature_dropship_edit_sheet"),
            spreadsheet_id=_spreadsheet_id_from_url(
                getattr(settings, "DROPSHIP_CHECKER_SHEET_URL", "")
            ),
            tab_name="Sheet1",
            cache_patterns=("dropship_checker:*",),
        ),
        "wholesale_oos": SheetConfig(
            "wholesale_oos",
            ["w_list", "products"],
            url=getattr(settings, "WHOLESALE_OOS_SHEET_URL", ""),
        ),
        "ecommerce_discount": SheetConfig(
            "ecommerce_discount",
            "ecommerce",
            edit_section="ecommerce",
            url=getattr(settings, "ECOMMERCE_DISCOUNT_SHEET_URL", ""),
            range_name="A1:ZZ",
            append_range="A:ZZ",
            cache_patterns=("ecommerce_discount:*",),
        ),
        "ecommerce_size_chart": SheetConfig(
            "ecommerce_size_chart",
            "ecommerce",
            edit_section="ecommerce",
            url=getattr(settings, "ECOMMERCE_SIZE_CHART_SHEET_URL", ""),
            range_name="A1:ZZ",
            append_range="A:ZZ",
            cache_patterns=("ecommerce_size_chart:*",),
        ),
        "reviews_store_sheet": SheetConfig(
            "reviews_store_sheet",
            ["reviews", "customer_service"],
            edit_section="reviews",
            edit_feature=("reviews", "can_feature_reviews_store_edit"),
            spreadsheet_id="17O98gyn5xBtAHRRn3b8EAFPGO4cPa7fNI-T6zYp2t60",
            gid=814687758,
            min_append_col_index=24,
            cache_patterns=(
                "reviews:sheet_data:*:store_resolved_v1",
                "reviews:sheet_data:*:unified",
                "products:*",
            ),
        ),
        "products_bulk_tags": SheetConfig(
            "products_bulk_tags",
            "products",
            edit_section="products",
            spreadsheet_id=settings.PRODUCT_BULK_TAGS_SHEET_ID,
            gid=settings.PRODUCT_BULK_TAGS_SHEET_GID,
            range_name="A1:ZZ",
            append_range="A:ZZ",
            cache_patterns=("product_tags",),
        ),
        "listing_vendor_list": SheetConfig(
            "listing_vendor_list",
            ["product_errors", "products"],
            edit_section="product_errors",
            spreadsheet_id=settings.VENDOR_LIST_SHEET_ID,
            gid=settings.VENDOR_LIST_SHEET_GID,
            min_append_col_index=21,
            cache_patterns=("vendor_list*",),
        ),
        "listing_product_error_tdo": SheetConfig(
            "listing_product_error_tdo",
            "product_errors",
            spreadsheet_id=settings.PRODUCT_PERFORMANCE_SHEET_ID,
            tab_name="TDO",
            cache_patterns=("product_performance_sheet:*",),
        ),
        "listing_audit_inventory": SheetConfig(
            "listing_audit_inventory",
            "product_errors",
            spreadsheet_id="1_hoYOOAcoSUzdUkju2FGtJQdF_2pudisg0fm3fPqTQ8",
            gid=0,
        ),
        "listing_product_error_wdo": SheetConfig(
            "listing_product_error_wdo",
            "product_errors",
            spreadsheet_id=settings.PRODUCT_PERFORMANCE_SHEET_ID,
            tab_name="WDO",
            cache_patterns=("product_performance_sheet:*",),
        ),
        "listing_product_error_kos": SheetConfig(
            "listing_product_error_kos",
            "product_errors",
            spreadsheet_id=settings.PRODUCT_PERFORMANCE_SHEET_ID,
            tab_name="KOS",
            cache_patterns=("product_performance_sheet:*",),
        ),
        "listing_product_error_im": SheetConfig(
            "listing_product_error_im",
            "product_errors",
            spreadsheet_id=settings.PRODUCT_PERFORMANCE_SHEET_ID,
            tab_name="IM",
            cache_patterns=("product_performance_sheet:*",),
        ),
        "seo_tdo": SheetConfig(
            "seo_tdo",
            "seo",
            spreadsheet_id=settings.SEO_SHEET_ID,
            tab_name="TDO",
            cache_patterns=("seo:sheet_data:*",),
        ),
        "seo_pages": SheetConfig(
            "seo_pages",
            "seo",
            spreadsheet_id=settings.SEO_SHEET_ID,
            tab_name="pages",
            cache_patterns=("seo:sheet_data:*",),
        ),
        "seo_kos_product_issue": SheetConfig(
            "seo_kos_product_issue",
            "seo",
            spreadsheet_id=settings.SEO_SHEET_ID,
            tab_name="Kos product issue",
            cache_patterns=("seo:sheet_data:*",),
        ),
        "seo_wholesaletdo": SheetConfig(
            "seo_wholesaletdo",
            "seo",
            spreadsheet_id=settings.SEO_SHEET_ID,
            tab_name="Wholesaletdo",
            cache_patterns=("seo:sheet_data:*",),
        ),
        "customer_service_issues_anomalies": SheetConfig(
            "customer_service_issues_anomalies",
            "customer_service",
            spreadsheet_id="1ed4hPSt2KKPD4Y4-hnyZVk7OySDODewPuzriSsF5d5E",
            tab_name="Issues & Anomalies",
            edit_feature=("customer_service", "can_feature_cs_issues_edit"),
        ),
        "klaviyo_message_log_wdo": SheetConfig(
            "klaviyo_message_log_wdo",
            "email",
            edit_section="email",
            edit_feature=("email", "can_feature_email_sheet_edit"),
            url=getattr(settings, "WDO_CAMPAIGN_SHEET_URL", ""),
            cache_patterns=("klaviyo:*",),
        ),
        "klaviyo_message_log_kos": SheetConfig(
            "klaviyo_message_log_kos",
            "email",
            edit_section="email",
            edit_feature=("email", "can_feature_email_sheet_edit"),
            url=getattr(settings, "KOS_CAMPAIGN_SHEET_URL", "") or getattr(settings, "WDO_CAMPAIGN_SHEET_URL", ""),
            cache_patterns=("klaviyo:*",),
        ),
        "klaviyo_message_log_im": SheetConfig(
            "klaviyo_message_log_im",
            "email",
            edit_section="email",
            edit_feature=("email", "can_feature_email_sheet_edit"),
            url=getattr(settings, "IM_CAMPAIGN_SHEET_URL", "") or getattr(settings, "WDO_CAMPAIGN_SHEET_URL", ""),
            cache_patterns=("klaviyo:*",),
        ),
        "viktor_logs": SheetConfig(
            "viktor_logs",
            "viktor_logs",
            edit_section="viktor_logs",
            url=getattr(settings, "VIKTOR_LOGS_SHEET_URL", ""),
            tab_name="Dashboard",
            range_name="A1:ZZ",
            append_range="A:ZZ",
            cache_patterns=("viktor_logs:*",),
        ),
    }


def _enforce_alt_tag_feature(sheet_key: str, user: dict, *features: str) -> None:
    if sheet_key != "alt_tag":
        return
    from services.dashboard_features import enforce_dashboard_feature
    for feature in features:
        try:
            enforce_dashboard_feature(user, "collection", f"can_feature_alt_tag_{feature}")
            return
        except HTTPException as exc:
            if exc.status_code != 403:
                raise
    raise HTTPException(status_code=403, detail="Access denied for this Alt Tag feature")


def _validate_alt_tag_targets(
    config: SheetConfig,
    spreadsheet_id: str,
    sheet_name: str,
    user: dict,
    targets: list[tuple[int | None, int]],
    *,
    creating: bool = False,
) -> None:
    if config.key != "alt_tag":
        return
    end_column = re.sub(r"[^A-Za-z]", "", config.range_name.split(":")[-1]).upper()
    column_count = 0
    for letter in end_column:
        column_count = column_count * 26 + ord(letter) - ord("A") + 1
    for sheet_row, col_index in targets:
        if sheet_row is not None and sheet_row < 2:
            raise HTTPException(status_code=400, detail="Cannot edit the header row")
        if col_index < 0 or col_index >= column_count:
            raise HTTPException(status_code=400, detail="Column index is out of range")
    if not creating:
        try:
            _enforce_alt_tag_feature(config.key, user, "add_rows")
        except HTTPException as exc:
            if exc.status_code != 403:
                raise
        else:
            # An editor granted both row domains does not need a remote lookup.
            return
    for sheet_row in sorted({row for row, _ in targets if row is not None}):
        try:
            # An empty-display formula is still occupied. Do not validate against
            # the cached/formatted table data, which can hide formulas or be stale.
            current = read_sheet(spreadsheet_id, f"'{sheet_name}'!{sheet_row}:{sheet_row}", value_render_option="FORMULA")
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"Unable to validate the target row: {exc}")
        occupied = any(value is not None and str(value).strip() for row in current for value in row)
        if creating and occupied:
            raise HTTPException(status_code=409, detail="This row is no longer blank. Refresh before adding a row.")
        if not creating and not occupied:
            # A cell/batch/workflow write can also create a row; that requires
            # the additional creation grant, not an alternative to Edit Cells.
            raise HTTPException(status_code=403, detail="Add Rows access is required to write a blank row")


def _check_named_access(config: SheetConfig, user: dict, need_edit: bool = False) -> None:
    if config.key == "reviews_store_sheet":
        from services.dashboard_features import enforce_dashboard_feature
        enforce_dashboard_feature(user, "reviews", "can_feature_reviews_store_details")
    if config.key == "listing_audit_inventory" and need_edit:
        raise HTTPException(status_code=403, detail="This audit inventory sheet is read-only.")
    if config.key in {"klaviyo_message_log_wdo", "klaviyo_message_log_kos", "klaviyo_message_log_im"}:
        from services.dashboard_features import enforce_dashboard_feature
        enforce_dashboard_feature(user, "email", "can_feature_email_overview")
    if user.get("role") == "admin":
        return
    if need_edit and config.edit_feature:
        from services.dashboard_features import enforce_dashboard_feature
        enforce_dashboard_feature(user, *config.edit_feature)

    section_flags: dict[str, str] = {}
    if config.key == "listing_audit_inventory":
        section_flags = {"product_errors": "can_sub_view_product_errors_audit_inventory"}
    elif config.key.startswith("listing_product_error_"):
        section_flags = {"product_errors": "can_sub_view_product_errors_product_error"}
    elif config.key in {"seo_tdo", "seo_pages", "seo_kos_product_issue", "seo_wholesaletdo"}:
        section_flags = {"seo": "can_sub_view_seo_sheet_data"}
    elif config.key == "wholesale_oos":
        section_flags = {"w_list": "can_sub_view_w_list_wholesale_oos"}

    section_config = config.edit_section if need_edit and config.edit_section is not None else config.section
    sections = section_config if isinstance(section_config, list) else [section_config]
    section_granted = any(
        check_section_access(user, section, need_edit, need_sub_view=section_flags.get(section))
        for section in sections
    )
    if section_flags and not section_granted:
        raise HTTPException(status_code=403, detail="Access denied for this dashboard tab.")

    # Check custom email permissions
    viewer_emails_str = getattr(config, "viewer_emails", None)
    editor_emails_str = getattr(config, "editor_emails", None)
    user_email = user.get("email", "").strip().lower()

    if need_edit:
        # For edits, user must be explicitly in editor_emails
        if editor_emails_str is not None:
            editors = [e.strip().lower() for e in editor_emails_str.split(",") if e.strip()]
            if user_email and user_email in editors:
                return
            if "*" in editors:
                # Everyone can edit who has standard edit access for the section group
                if section_granted:
                    return
            raise HTTPException(status_code=403, detail="Access denied: you do not have edit permission for this sheet")
    elif viewer_emails_str is not None or editor_emails_str is not None:
        # For viewing, user can be in editor_emails OR viewer_emails
        editors = [e.strip().lower() for e in (editor_emails_str or "").split(",") if e.strip()]
        viewers = [e.strip().lower() for e in (viewer_emails_str or "").split(",") if e.strip()]
        
        if user_email and (user_email in editors or user_email in viewers):
            return
            
        if "*" in editors or "*" in viewers:
            # Check standard view permission for section group
            if section_granted:
                return
        raise HTTPException(status_code=403, detail="Access denied: you do not have permission to view this sheet")

    # Default fallback to section role
    if section_granted:
        return
    raise HTTPException(status_code=403, detail=f"Access denied for section: {sections[0]}")


def _parse_sheet_url(url: str, sheet_key: str) -> tuple[str, Optional[int]]:
    match = re.search(r"/d/([a-zA-Z0-9-_]+)", url or "")
    if not match:
        raise HTTPException(status_code=500, detail=f"Invalid {sheet_key} sheet URL in backend configuration")
    gid: Optional[int] = None
    try:
        parsed = urlparse.urlparse(url)
        values = urlparse.parse_qs(parsed.query).get("gid")
        if values and str(values[0]).strip():
            gid = int(values[0])
    except Exception:
        gid = None
    return match.group(1), gid


def _resolve_named_sheet(sheet_key: str, tab: str | None = None) -> tuple[SheetConfig, str, int, str]:
    from services.wlist_integrations import require_sheet_tab
    require_sheet_tab(sheet_key)
    config = _named_sheet_configs().get(sheet_key)
    if not config:
        # Fallback: check custom database sheets
        with get_db() as conn:
            row = conn.execute("SELECT * FROM custom_google_sheets WHERE sheet_key = ?", (sheet_key,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Unknown template sheet")
        
        config = SheetConfig(
            key=row["sheet_key"],
            section=row["section_group"].lower(),
            edit_section=row["section_group"].lower(),
            spreadsheet_id=row["spreadsheet_id"],
            tab_name=row["tab_name"],
            url=row["sheet_url"],
            viewer_emails=row["viewer_emails"],
            editor_emails=row["editor_emails"]
        )

    spreadsheet_id = config.spreadsheet_id
    gid = config.gid
    if config.url:
        spreadsheet_id, url_gid = _parse_sheet_url(config.url, sheet_key)
        if gid is None:
            gid = url_gid
    if not spreadsheet_id:
        raise HTTPException(status_code=500, detail=f"{sheet_key} sheet is not configured")

    sheet_name = ""
    if tab:
        sheet_name = tab
    elif gid is not None:
        sheet_name = get_sheet_title_by_gid(spreadsheet_id, gid) or ""

    if not sheet_name and config.tab_name:
        sheet_name = config.tab_name

    if "," in sheet_name:
        sheet_name = sheet_name.split(",")[0].strip()

    if not sheet_name:
        titles = get_sheet_titles(spreadsheet_id)
        sheet_name = titles[0] if titles else "Sheet1"

    if gid is None:
        gid = get_sheet_id_by_title(spreadsheet_id, sheet_name) or 0

    return config, spreadsheet_id, gid, sheet_name


def _sheet_columns(raw_data: list[list[Any]]) -> list[dict]:
    if not raw_data:
        return []
    header_row = raw_data[0]
    max_width = max((len(row) for row in raw_data), default=len(header_row))
    columns = []
    for idx in range(max_width):
        header = str(header_row[idx]).strip() if idx < len(header_row) else ""
        has_data = any(idx < len(row) and str(row[idx]).strip() for row in raw_data[1:])
        if not header and not has_data:
            continue
        columns.append({"name": header, "col_index": idx, "letter": _col_letter(idx), "source_header": header})
    return columns


def _sheet_rows(raw_data: list[list[Any]], columns: list[dict]) -> list[dict]:
    rows = []
    for i, row in enumerate(raw_data[1:]):
        row_dict = {"sheet_row": i + 2}
        for col in columns:
            idx = int(col["col_index"])
            value = str(row[idx]).strip() if idx < len(row) else ""
            row_dict[f"__col_{idx}"] = value
            if col.get("name"):
                row_dict[str(col["name"])] = value
        rows.append(row_dict)
    return rows



def _shopify_admin_store_slug(store_name: str | None) -> str:
    normalized = (store_name or "tdo").strip().lower()
    return {
        "tdo": "thedressoutlet",
        "wdo": "wholesaledressoutlet",
        "kos": "discountdresses",
        "im": "immediateapparel",
    }.get(normalized, normalized or "thedressoutlet")


def _row_product_id(row: dict) -> str:
    for key in ("ID", "Id", "id", "Product ID", "product_id", "PRODUCT ID"):
        value = str(row.get(key) or "").strip()
        if value:
            return value
    return ""


def _row_variant_id(row: dict) -> str:
    for key in ("Variant ID", "variant_id", "VARIANT ID", "Variant Id", "variant id"):
        value = str(row.get(key) or "").strip()
        if value:
            return value
    return ""


def _enrich_product_admin_links(rows: list[dict]) -> list[dict]:
    product_ids = sorted({pid for row in rows for pid in [_row_product_id(row)] if pid.isdigit()})
    variant_ids = sorted({vid for row in rows for vid in [_row_variant_id(row)] if vid.isdigit()})

    admin_urls: dict[str, str] = {}
    variant_admin_urls: dict[str, str] = {}

    if product_ids:
        try:
            placeholders = ",".join("?" for _ in product_ids)
            conn = sqlite3.connect(settings.DATA_DB_PATH, timeout=10.0)
            conn.row_factory = sqlite3.Row
            try:
                records = conn.execute(
                    f"SELECT product_id, store_name FROM products WHERE product_id IN ({placeholders})",
                    product_ids,
                ).fetchall()
            finally:
                conn.close()
            admin_urls = {
                str(record["product_id"]): f"https://admin.shopify.com/store/{_shopify_admin_store_slug(record['store_name'])}/products/{record['product_id']}"
                for record in records
            }
        except Exception as exc:
            print(f"[TemplateSheet] Product admin link lookup failed: {exc}")

    if variant_ids:
        try:
            placeholders = ",".join("?" for _ in variant_ids)
            conn = sqlite3.connect(settings.DB_PATH, timeout=10.0)
            conn.row_factory = sqlite3.Row
            try:
                records = conn.execute(
                    f"SELECT variant_id, product_id, store_name FROM product_variants WHERE variant_id IN ({placeholders})",
                    variant_ids,
                ).fetchall()
            finally:
                conn.close()
            variant_admin_urls = {
                str(record["variant_id"]): f"https://admin.shopify.com/store/{_shopify_admin_store_slug(record['store_name'])}/products/{record['product_id']}/variants/{record['variant_id']}"
                for record in records
            }
        except Exception as exc:
            print(f"[TemplateSheet] Variant admin link lookup failed: {exc}")

    for row in rows:
        admin_url = admin_urls.get(_row_product_id(row))
        if admin_url:
            row["__admin_url"] = admin_url
        variant_admin_url = variant_admin_urls.get(_row_variant_id(row))
        if variant_admin_url:
            row["__variant_admin_url"] = variant_admin_url
    return rows

def _invalidate_named_sheet_caches(config: SheetConfig) -> None:
    if config.spreadsheet_id:
        invalidate_read_cache(config.spreadsheet_id)
    for pattern in config.cache_patterns:
        try:
            cache_delete_pattern(pattern)
        except Exception as exc:
            print(f"[TemplateSheet] Cache invalidation failed for {pattern}: {exc}")


def _is_ecommerce_sheet(sheet_key: str) -> bool:
    return sheet_key in {"ecommerce_discount", "ecommerce_size_chart"}


def _ensure_ecommerce_cache_table() -> None:
    with get_db(write=True) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS ecommerce_sheet_cache (
                sheet_key TEXT PRIMARY KEY,
                spreadsheet_id TEXT NOT NULL,
                sheet_name TEXT NOT NULL,
                raw_data_json TEXT NOT NULL,
                synced_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
            """
        )


def _ecommerce_cache_data(
    sheet_key: str,
    spreadsheet_id: str,
    sheet_name: str,
    *,
    sync_from_sheet: bool = False,
) -> list[list[Any]]:
    """Import once from Google Sheets, then serve Ecommerce data from SQLite."""
    _ensure_ecommerce_cache_table()
    with get_db() as conn:
        cached = conn.execute(
            "SELECT raw_data_json FROM ecommerce_sheet_cache WHERE sheet_key = ?",
            (sheet_key,),
        ).fetchone()
    if cached and not sync_from_sheet:
        try:
            value = json.loads(cached["raw_data_json"])
            if isinstance(value, list):
                return value
        except (TypeError, ValueError, json.JSONDecodeError):
            pass

    try:
        raw_data = read_sheet(spreadsheet_id, f"'{sheet_name}'!A1:ZZ")
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Failed to sync Ecommerce sheet: {exc}")
    if not isinstance(raw_data, list):
        raw_data = []
    _save_ecommerce_cache(sheet_key, spreadsheet_id, sheet_name, raw_data)
    return raw_data


def _save_ecommerce_cache(sheet_key: str, spreadsheet_id: str, sheet_name: str, raw_data: list[list[Any]]) -> None:
    _ensure_ecommerce_cache_table()
    with get_db(write=True) as conn:
        conn.execute(
            """
            INSERT INTO ecommerce_sheet_cache (sheet_key, spreadsheet_id, sheet_name, raw_data_json, synced_at)
            VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(sheet_key) DO UPDATE SET
                spreadsheet_id = excluded.spreadsheet_id,
                sheet_name = excluded.sheet_name,
                raw_data_json = excluded.raw_data_json,
                synced_at = CURRENT_TIMESTAMP
            """,
            (sheet_key, spreadsheet_id, sheet_name, json.dumps(raw_data, ensure_ascii=False)),
        )


def _ecommerce_response(spreadsheet_id: str, gid: int, sheet_name: str, raw_data: list[list[Any]]) -> dict:
    columns = _sheet_columns(raw_data)
    return {
        "spreadsheet_id": spreadsheet_id,
        "sheet_name": sheet_name,
        "source_url": f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit?gid={gid}#gid={gid}",
        "headers": [col["name"] for col in columns],
        "columns": columns,
        "rows": _sheet_rows(raw_data, columns),
    }


def _ensure_sheet_column_capacity(spreadsheet_id: str, sheet_id: int, target_col_index: int) -> None:
    """Expand the sheet grid so target_col_index can be written."""
    try:
        batch_update(spreadsheet_id, [{
            "appendDimension": {
                "sheetId": sheet_id,
                "dimension": "COLUMNS",
                "length": 1,
            }
        }])
    except Exception as exc:
        message = str(exc)
        if "already has" not in message.lower() and "exceeds grid limits" not in message.lower():
            print(f"[TemplateSheet] Column capacity append warning for {sheet_id}: {exc}")

# ── Endpoints ─────────────────────────────────────────────────────────────────

@router.get("")
def get_template_sheet(user: dict = Depends(require_section("products"))):
    """
    Fetch headers and rows from the connected Google Sheet tab.
    """
    spreadsheet_id, gid = _parse_url_config()
    
    # Resolve sheet tab name from gid
    try:
        sheet_name = get_sheet_title_by_gid(spreadsheet_id, gid) or "Sheet1"
    except Exception as e:
        print(f"[TemplateSheet] Failed to resolve sheet name by GID: {e}")
        sheet_name = "Sheet1"

    # Read data from spreadsheet tab
    try:
        raw_data = read_sheet_cached(spreadsheet_id, f"'{sheet_name}'!A1:Z", ttl=30)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to read Google Sheet: {e}")
        
    if not raw_data:
        return {
            "spreadsheet_id": spreadsheet_id,
            "sheet_name": sheet_name,
            "headers": [],
            "rows": []
        }
        
    # First row is headers
    headers = [h.strip() for h in raw_data[0] if h.strip()]
    rows = []
    
    # Subsequent rows are data
    for i, row in enumerate(raw_data[1:]):
        sheet_row = i + 2  # 1-based index (header is row 1)
        row_dict = {"sheet_row": sheet_row}
        for col_idx, h in enumerate(headers):
            row_dict[h] = row[col_idx].strip() if col_idx < len(row) else ""
        rows.append(row_dict)
        
    return {
        "spreadsheet_id": spreadsheet_id,
        "sheet_name": sheet_name,
        "headers": headers,
        "rows": rows
    }

@router.put("/cell")
def update_template_sheet_cell(
    data: CellUpdate,
    user: dict = Depends(require_section("products", need_edit=True))
):
    """
    Update a single cell in the template sheet.
    """
    if data.sheet_row < 2:
        raise HTTPException(status_code=400, detail="Cannot edit header row")
        
    spreadsheet_id, gid = _parse_url_config()
    
    try:
        sheet_name = get_sheet_title_by_gid(spreadsheet_id, gid) or "Sheet1"
    except Exception:
        sheet_name = "Sheet1"
        
    col_letter = _col_letter(data.col_index)
    cell_range = f"'{sheet_name}'!{col_letter}{data.sheet_row}"
    
    try:
        write_sheet(spreadsheet_id, cell_range, [[str(data.value)]])
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to write cell: {e}")
        
    return {"ok": True, "cell": cell_range, "value": data.value}

@router.post("/row")
def add_template_sheet_row(
    data: RowAdd,
    user: dict = Depends(require_section("products", need_edit=True))
):
    """
    Append a new row to the template sheet.
    """
    spreadsheet_id, gid = _parse_url_config()
    
    try:
        sheet_name = get_sheet_title_by_gid(spreadsheet_id, gid) or "Sheet1"
    except Exception:
        sheet_name = "Sheet1"
        
    # Append values
    try:
        append_sheet_rows(spreadsheet_id, f"'{sheet_name}'!A:Z", [data.values])
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to append row: {e}")
        
    return {"ok": True}

@router.post("/column")
def add_template_sheet_column(
    data: ColumnAdd,
    user: dict = Depends(require_section("products", need_edit=True))
):
    """
    Add a new column header to the template sheet.
    """
    name = data.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Column name cannot be empty")
        
    spreadsheet_id, gid = _parse_url_config()
    
    try:
        sheet_name = get_sheet_title_by_gid(spreadsheet_id, gid) or "Sheet1"
    except Exception:
        sheet_name = "Sheet1"
        
    # First, read row 1 to see how many columns currently exist
    try:
        raw_headers = read_sheet(spreadsheet_id, f"'{sheet_name}'!1:1")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to read sheet headers: {e}")
        
    col_index = 0
    if raw_headers and raw_headers[0]:
        # Count non-empty headers to find the next available column index
        col_index = len(raw_headers[0])
        
    col_letter = _col_letter(col_index)
    cell_range = f"'{sheet_name}'!{col_letter}1"
    
    try:
        write_sheet(spreadsheet_id, cell_range, [[name]])
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to add column header: {e}")
        
    return {"ok": True, "column": name, "cell": cell_range}

@router.delete("/row/{sheet_row}")
def delete_template_sheet_row(
    sheet_row: int,
    user: dict = Depends(require_section("products", need_edit=True))
):
    """
    Delete a specific row from the template sheet.
    """
    if sheet_row < 2:
        raise HTTPException(status_code=400, detail="Cannot delete header row")
        
    spreadsheet_id, gid = _parse_url_config()
    
    # Build DeleteDimensionRequest for ROWS
    request_body = {
        "deleteDimension": {
            "range": {
                "sheetId": gid,
                "dimension": "ROWS",
                "startIndex": sheet_row - 1,
                "endIndex": sheet_row
            }
        }
    }
    
    try:
        batch_update(spreadsheet_id, [request_body])
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to delete row: {e}")
        
    return {"ok": True}

@router.delete("/column/{col_index}")
def delete_template_sheet_column(
    col_index: int,
    user: dict = Depends(require_section("products", need_edit=True))
):
    """
    Delete a specific column from the template sheet.
    """
    if col_index < 0:
        raise HTTPException(status_code=400, detail="Invalid column index")
        
    spreadsheet_id, gid = _parse_url_config()
    
    # Build DeleteDimensionRequest for COLUMNS
    request_body = {
        "deleteDimension": {
            "range": {
                "sheetId": gid,
                "dimension": "COLUMNS",
                "startIndex": col_index,
                "endIndex": col_index + 1
            }
        }
    }
    
    try:
        batch_update(spreadsheet_id, [request_body])
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to delete column: {e}")
        
    return {"ok": True}

@router.put("/column")
def update_template_sheet_column(
    data: ColumnUpdate,
    user: dict = Depends(require_section("products", need_edit=True))
):
    """
    Update an existing column header title.
    """
    name = data.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Column name cannot be empty")
        
    spreadsheet_id, gid = _parse_url_config()
    
    try:
        sheet_name = get_sheet_title_by_gid(spreadsheet_id, gid) or "Sheet1"
    except Exception:
        sheet_name = "Sheet1"
        
    col_letter = _col_letter(data.col_index)
    cell_range = f"'{sheet_name}'!{col_letter}1"
    
    try:
        write_sheet(spreadsheet_id, cell_range, [[name]])
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to update column header: {e}")
        
    return {"ok": True}

# ── Custom Sheet Registration & Management Endpoints ──────────────────────────

@router.post("/custom")
def create_custom_sheet(
    data: CustomSheetCreate,
    user: dict = Depends(require_admin),
):
    valid_groups = ["Admin control panel", "Core", "Dashboard", "Merchandising", "Operations", "Tool"]
    matched_group = None
    for g in valid_groups:
        if g.lower() == data.section_group.lower():
            matched_group = g
            break
    if not matched_group:
        raise HTTPException(status_code=400, detail="Invalid section group")

    # Extract Spreadsheet ID
    match = re.search(r"/d/([a-zA-Z0-9-_]+)", data.sheet_url)
    if not match:
        raise HTTPException(status_code=400, detail="Invalid Google Sheet URL")
    spreadsheet_id = match.group(1)

    fields = []
    seen_fields: set[str] = set()
    for field in data.fields:
        name = str(field).strip()
        if name and name.lower() not in seen_fields:
            fields.append(name)
            seen_fields.add(name.lower())
    if data.initial_rows and not fields:
        raise HTTPException(status_code=400, detail="Add at least one custom field before creating blank rows")
    if fields:
        try:
            tab_name = data.tab_name.strip().split(",")[0].strip()
            write_sheet(
                spreadsheet_id,
                f"'{tab_name}'!A1:{_col_letter(len(fields) - 1)}1",
                [fields],
                value_input_option="RAW",
            )
            if data.initial_rows:
                append_sheet_rows(
                    spreadsheet_id,
                    f"'{tab_name}'!A:ZZ",
                    [[""] * len(fields) for _ in range(data.initial_rows)],
                )
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Failed to initialize custom sheet fields: {exc}")

    # Generate unique sheet_key
    clean_label = re.sub(r"[^a-zA-Z0-9]+", "-", data.label.strip().lower()).strip("-")
    if not clean_label:
        clean_label = "custom-sheet"
    
    import time
    sheet_key = f"{clean_label}-{int(time.time())}"

    with get_db(write=True) as conn:
        conn.execute(
            """
            INSERT INTO custom_google_sheets (sheet_key, section_group, label, sheet_url, spreadsheet_id, tab_name, viewer_emails, editor_emails)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                sheet_key,
                matched_group,
                data.label.strip(),
                data.sheet_url.strip(),
                spreadsheet_id,
                data.tab_name.strip(),
                data.viewer_emails.strip() if data.viewer_emails else "*",
                data.editor_emails.strip() if data.editor_emails else "*"
            )
        )
    
    return {
        "sheet_key": sheet_key,
        "section_group": matched_group,
        "label": data.label.strip(),
        "sheet_url": data.sheet_url.strip(),
        "spreadsheet_id": spreadsheet_id,
        "tab_name": data.tab_name.strip(),
        "viewer_emails": data.viewer_emails,
        "editor_emails": data.editor_emails,
        "fields": fields,
        "initial_rows": data.initial_rows,
    }


@router.get("/custom")
def list_custom_sheets(user: dict = Depends(get_current_user)):
    with get_db() as conn:
        rows = conn.execute("SELECT * FROM custom_google_sheets ORDER BY label ASC").fetchall()
    
    result = []
    for row in rows:
        row_dict = dict(row)
        try:
            config = SheetConfig(
                key=row_dict["sheet_key"],
                section=row_dict["section_group"].lower(),
                viewer_emails=row_dict["viewer_emails"],
                editor_emails=row_dict["editor_emails"]
            )
            _check_named_access(config, user)
            result.append(row_dict)
        except HTTPException:
            continue
    return result


@router.delete("/custom/{sheet_key}")
def delete_custom_sheet(
    sheet_key: str,
    user: dict = Depends(require_admin),
):
    with get_db(write=True) as conn:
        conn.execute("DELETE FROM custom_google_sheets WHERE sheet_key = ?", (sheet_key,))
    return {"ok": True}


@router.get("/custom/meta/{sheet_key}")
def get_custom_sheet_metadata(
    sheet_key: str,
    user: dict = Depends(get_current_user),
):
    with get_db() as conn:
        row = conn.execute("SELECT * FROM custom_google_sheets WHERE sheet_key = ?", (sheet_key,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Custom sheet not found")
    
    row_dict = dict(row)
    config = SheetConfig(
        key=row_dict["sheet_key"],
        section=row_dict["section_group"].lower(),
        viewer_emails=row_dict["viewer_emails"],
        editor_emails=row_dict["editor_emails"]
    )
    _check_named_access(config, user)
    return row_dict


@router.put("/custom/{sheet_key}")
def update_custom_sheet(
    sheet_key: str,
    data: CustomSheetUpdate,
    user: dict = Depends(require_admin),
):
    match = re.search(r"/d/([a-zA-Z0-9-_]+)", data.sheet_url)
    if not match:
        raise HTTPException(status_code=400, detail="Invalid Google Sheet URL")
    spreadsheet_id = match.group(1)

    with get_db(write=True) as conn:
        row = conn.execute("SELECT * FROM custom_google_sheets WHERE sheet_key = ?", (sheet_key,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Custom sheet not found")
        
        conn.execute(
            """
            UPDATE custom_google_sheets
            SET label = ?, sheet_url = ?, spreadsheet_id = ?, tab_name = ?, viewer_emails = ?, editor_emails = ?
            WHERE sheet_key = ?
            """,
            (
                data.label.strip(),
                data.sheet_url.strip(),
                spreadsheet_id,
                data.tab_name.strip(),
                data.viewer_emails.strip() if data.viewer_emails else "*",
                data.editor_emails.strip() if data.editor_emails else "*",
                sheet_key
            )
        )
    return {"ok": True}


@router.get("/custom/tabs")
def get_custom_sheet_tabs(
    spreadsheet_id: str,
    user: dict = Depends(get_current_user),
):
    try:
        titles = get_sheet_titles(spreadsheet_id)
        return {"tabs": titles}
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Failed to fetch spreadsheet tabs: {e}")


@router.get("/custom/permissions")
def get_custom_sheet_permissions(
    spreadsheet_id: str,
    user: dict = Depends(get_current_user),
):
    try:
        from services.sheets import get_sheet_permissions
        res = get_sheet_permissions(spreadsheet_id)
        if isinstance(res, dict):
            return res
        return {"permissions": res}
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Failed to fetch spreadsheet permissions: {e}")


class PermissionAddRequest(BaseModel):
    spreadsheet_id: str
    email: str
    role: str = "viewer"

class PermissionUpdateRequest(BaseModel):
    spreadsheet_id: str
    permission_id: str
    role: str = "viewer"


@router.post("/custom/permissions/add")
def add_custom_sheet_permission(
    data: PermissionAddRequest,
    user: dict = Depends(require_admin),
):
    try:
        from services.sheets import add_sheet_permission
        res = add_sheet_permission(data.spreadsheet_id, data.email, data.role)
        return {"ok": True, "permission": res}
    except Exception as e:
        err_str = str(e)
        if "insufficientPermissions" in err_str or "403" in err_str:
            detail = "Cannot add permission: Please grant Editor access to tdo-ops@email-agent-491107.iam.gserviceaccount.com in Google Sheets first."
        else:
            detail = f"Failed to add permission: {e}"
        raise HTTPException(status_code=400, detail=detail)


@router.put("/custom/permissions/update")
def update_custom_sheet_permission(
    data: PermissionUpdateRequest,
    user: dict = Depends(require_admin),
):
    try:
        from services.sheets import update_sheet_permission
        res = update_sheet_permission(data.spreadsheet_id, data.permission_id, data.role)
        return {"ok": True, "permission": res}
    except Exception as e:
        err_str = str(e)
        if "insufficientPermissions" in err_str or "403" in err_str:
            detail = "Cannot update permission: Please grant Editor access to tdo-ops@email-agent-491107.iam.gserviceaccount.com in Google Sheets first."
        else:
            detail = f"Failed to update permission: {e}"
        raise HTTPException(status_code=400, detail=detail)


@router.delete("/custom/permissions/remove")
def remove_custom_sheet_permission(
    spreadsheet_id: str,
    permission_id: str,
    user: dict = Depends(require_admin),
):
    try:
        from services.sheets import remove_sheet_permission
        remove_sheet_permission(spreadsheet_id, permission_id)
        return {"ok": True}
    except Exception as e:
        err_str = str(e)
        if "insufficientPermissions" in err_str or "403" in err_str:
            detail = "Cannot remove permission: Please grant Editor access to tdo-ops@email-agent-491107.iam.gserviceaccount.com in Google Sheets first."
        else:
            detail = f"Failed to remove permission: {e}"
        raise HTTPException(status_code=400, detail=detail)


@router.get("/{sheet_key}")
def get_named_template_sheet(
    sheet_key: str,
    tab: str | None = None,
    metadata: bool = False,
    refresh: bool = False,
    live: bool = False,
    user: dict = Depends(get_current_user),
):
    features = ("overview", "connection_sheet", "connection") if metadata else ("overview",)
    _enforce_alt_tag_feature(sheet_key, user, *features)
    if refresh:
        _enforce_alt_tag_feature(sheet_key, user, "refresh")
    if live:
        _enforce_alt_tag_feature(sheet_key, user, "live_sync")
    config, spreadsheet_id, gid, sheet_name = _resolve_named_sheet(sheet_key, tab)
    _check_named_access(config, user)

    if _is_ecommerce_sheet(sheet_key):
        raw_data = _ecommerce_cache_data(sheet_key, spreadsheet_id, sheet_name)
        return _ecommerce_response(spreadsheet_id, gid, sheet_name, raw_data)

    try:
        raw_data = read_sheet_cached(spreadsheet_id, f"'{sheet_name}'!{config.range_name}", ttl=30)
    except Exception as e:
        err_msg = str(e)
        if "Unable to parse range" in err_msg or "400" in err_msg:
            try:
                available_titles = get_sheet_titles(spreadsheet_id)
                matched_title = next((t for t in available_titles if t.strip().lower() == sheet_name.strip().lower()), None)
                if matched_title and matched_title != sheet_name:
                    sheet_name = matched_title
                    raw_data = read_sheet_cached(spreadsheet_id, f"'{sheet_name}'!{config.range_name}", ttl=30)
                else:
                    raise HTTPException(
                        status_code=404,
                        detail=f"Tab '{sheet_name}' not found in Google Sheet. Available tabs: {', '.join(available_titles) if available_titles else 'None'}",
                    )
            except HTTPException:
                raise
            except Exception:
                raise HTTPException(status_code=500, detail=f"Failed to read Google Sheet tab '{sheet_name}': {e}")
        else:
            raise HTTPException(status_code=500, detail=f"Failed to read Google Sheet: {e}")

    source_url = config.url or f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit?gid={gid}#gid={gid}"

    if not raw_data:
        return {"spreadsheet_id": spreadsheet_id, "sheet_name": sheet_name, "source_url": source_url, "headers": [], "columns": [], "rows": []}

    columns = _sheet_columns(raw_data)
    headers = [col["name"] for col in columns]
    rows = [] if config.key == "alt_tag" and metadata else _sheet_rows(raw_data, columns)
    if config.key == "alt_tag":
        rows = _enrich_product_admin_links(rows)

    return {"spreadsheet_id": spreadsheet_id, "sheet_name": sheet_name, "source_url": source_url, "headers": headers, "columns": columns, "rows": rows}


@router.get("/{sheet_key}/columns")
def get_named_template_sheet_columns(
    sheet_key: str,
    tab: str | None = None,
    user: dict = Depends(get_current_user),
):
    _enforce_alt_tag_feature(sheet_key, user, "overview", "connection_sheet", "connection")
    config, spreadsheet_id, gid, sheet_name = _resolve_named_sheet(sheet_key, tab)
    _check_named_access(config, user)

    try:
        raw_headers = read_sheet(spreadsheet_id, f"'{sheet_name}'!1:1")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to read sheet headers: {e}")

    headers = raw_headers[0] if raw_headers and raw_headers[0] else []
    columns = [
        {
            "name": str(header).strip(),
            "col_index": idx,
            "letter": _col_letter(idx),
            "source_header": str(header).strip(),
        }
        for idx, header in enumerate(headers)
    ]

    return {
        "spreadsheet_id": spreadsheet_id,
        "sheet_name": sheet_name,
        "headers": [col["name"] for col in columns],
        "columns": columns,
    }
