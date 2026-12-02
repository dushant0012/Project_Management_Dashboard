"""Custom Pages / Dynamic Section Builder router."""
import asyncio
import csv
import hmac
import json
import re
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from typing import Any, Dict, List, Literal, Optional, Sequence
from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field, StrictInt, field_validator

from auth import check_section_access, get_current_user, require_section
from database import get_db, get_user_db
from services.sheets import add_sheet_tab, batch_update, batch_write_cells, get_spreadsheet_sheets_metadata, read_sheet, read_sheet_cached, write_sheet
from services.custom_page_type_inference import infer_column_schema, typed_sort_value
from services.custom_page_templates import validate_template_type
from services.custom_page_data_sources import LISTING_COLUMNS, WORKFOLIO_COLUMNS, data_source_capabilities, validate_data_source_id, workfolio_source_rows
from services.order_management_legacy_guard import guard_legacy_order_page
from services.custom_page_workfolio_source import fetch_workfolio_snapshot
from services.custom_page_cell_status import annotate_rows_with_cell_tones
from services.custom_page_orders import (
    normalize_order_values, overlay_work_state, source_row_url,
)
from services.custom_page_metadata import (
    LAST_UPDATED_COLUMN,
    attach_row_freshness,
    column_metadata as get_column_metadata,
    delete_column_metadata,
    save_column_metadata,
)

router = APIRouter(prefix="/api/custom-pages", tags=["custom_pages"], dependencies=[Depends(guard_legacy_order_page)])

_SOURCE_CACHE_TTL_SECONDS = 30
_source_cache_lock = threading.Lock()
_source_cache: Dict[tuple[str, str, Optional[str]], tuple[float, List[str], List[Dict[str, str]]]] = {}
_CHART_CACHE_TTL_SECONDS = 30
_chart_cache_lock = threading.Lock()
_chart_cache: Dict[tuple[Any, ...], tuple[float, Dict[str, Any]]] = {}


class ToolsConfig(BaseModel):
    search: bool = True
    filter: bool = True
    table: bool = True
    columns: bool = True
    sorting: bool = True
    pagination: bool = True


class SheetSource(BaseModel):
    id: Optional[str] = None
    sheet_url: str = Field(..., min_length=1)
    tab_name: str = Field(default="Sheet1", min_length=1)
    label: Optional[str] = None


class DatabaseColumn(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    type: Literal["text", "number", "date", "url", "boolean"] = "text"
    ui_type: Optional[Literal["dropdown", "text", "boolean", "emoji", "color", "date", "url"]] = None
    options: List[str] = Field(default_factory=list, max_length=100)
    required: bool = False
    filterable: bool = True


class DatabaseConfig(BaseModel):
    columns: List[DatabaseColumn] = Field(default_factory=list)
    default_filters: Dict[str, str] = Field(default_factory=dict)


class FilterConfig(BaseModel):
    columns: List[str] = Field(default_factory=list)
    default_filters: Dict[str, str] = Field(default_factory=dict)


class CreateCustomPageRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=100)
    icon: Optional[str] = "TableProperties"
    template_type: str = Field(default="collection", min_length=1, max_length=50)
    data_source_id: str = Field(default="manual", min_length=1, max_length=50)
    source_type: Literal["sheet", "database"] = "sheet"
    sheet_url: Optional[str] = None
    tab_name: Optional[str] = "Sheet1"
    sources: List[SheetSource] = Field(default_factory=list)
    database_config: Optional[DatabaseConfig] = None
    filter_config: Optional[FilterConfig] = None
    confirm_source_change: bool = False
    reach_out_user_ids: Optional[List[StrictInt]] = Field(default=None, max_length=1000)
    tools_config: ToolsConfig = Field(default_factory=ToolsConfig)

    @field_validator("template_type")
    @classmethod
    def validate_registered_template(cls, value: str) -> str:
        return validate_template_type(value)

    @field_validator("data_source_id")
    @classmethod
    def validate_registered_data_source(cls, value: str) -> str:
        return validate_data_source_id(value)

class CustomPageRowRequest(BaseModel):
    values: Dict[str, Any] = Field(default_factory=dict)


class CustomPageColumnRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    type: Literal["text", "number", "date", "url", "boolean"] = "text"
    column_type: Literal["dropdown", "text", "boolean", "emoji", "color", "date", "url"] = "text"
    options: List[str] = Field(default_factory=list, max_length=100)
    initial_value: str = Field(default="", max_length=200)
    source_id: Optional[str] = Field(default=None, max_length=100)


class CustomPageColumnUpdateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    type: Literal["text", "number", "date", "url", "boolean"] = "text"
    column_type: Literal["dropdown", "text", "boolean", "emoji", "color", "date", "url"] = "text"
    options: List[str] = Field(default_factory=list, max_length=100)
    required: bool = False
    filterable: bool = False
    source_id: Optional[str] = Field(default=None, max_length=100)


class CustomPageColumnOptionRequest(BaseModel):
    value: str = Field(..., min_length=1, max_length=200)


class CustomPageColumnApplyRequest(BaseModel):
    value: str = Field(..., min_length=1, max_length=200)


class SheetCellUpdate(BaseModel):
    row_id: str = Field(..., min_length=3, max_length=250)
    column: str = Field(..., min_length=1, max_length=200)
    value: str = Field(default="", max_length=50000)


class SheetCellsUpdateRequest(BaseModel):
    updates: List[SheetCellUpdate] = Field(..., min_length=1, max_length=5000)


class OrderWorkStateRequest(BaseModel):
    work_status: Literal["Pending", "In progress", "Waiting", "Blocked", "Complete"]
    assignee_id: Optional[int] = Field(default=None, ge=1)
    notes: str = Field(default="", max_length=20000)
    source_status: str = Field(default="", max_length=500)
    source_tab: str = Field(..., min_length=1, max_length=100)
    order_number: str = Field(default="", max_length=200)
    sku: str = Field(default="", max_length=500)
    group_name: str = Field(default="", max_length=200)


class TagCatalogCategory(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    tags: List[str] = Field(default_factory=list, max_length=1000)


class TagCatalogRequest(BaseModel):
    categories: List[TagCatalogCategory] = Field(default_factory=list, max_length=100)
    previous_category_names: List[str] = Field(default_factory=list, max_length=100)
    record_key: str = Field(..., min_length=1, max_length=250)
    record_name: str = Field(..., min_length=1, max_length=200)
    selected_tags: List[str] = Field(default_factory=list, max_length=5000)


class CustomPageWorkspaceRequest(BaseModel):
    config: Dict[str, Any] = Field(default_factory=dict)
    merge: bool = False


class CustomPageSidebarPlacementRequest(BaseModel):
    section: Optional[str] = Field(default=None, max_length=100)


class CustomPageRowContentRequest(BaseModel):
    source_key: str = Field(..., min_length=1, max_length=240)
    row_id: str = Field(..., min_length=1, max_length=250)
    content_id: str = Field(..., min_length=1, max_length=80)
    content_kind: str = Field(..., min_length=1, max_length=30)
    value: Dict[str, Any] = Field(default_factory=dict)


class BulkRowItem(BaseModel):
    id: Optional[str] = None
    values: Dict[str, Any] = Field(default_factory=dict)


class BulkDeleteRowsRequest(BaseModel):
    row_ids: List[str] = Field(default_factory=list)


class BulkRowsRequest(BaseModel):
    rows: List[BulkRowItem] = Field(default_factory=list)
    skip_duplicates: bool = True





class ImportSheetRequest(BaseModel):
    sheet_url: str = Field(..., min_length=1)
    tab_name: str = Field(default="Sheet1", min_length=1)
    skip_duplicates: bool = True





class PreviewSheetSourcesRequest(BaseModel):
    sources: List[SheetSource] = Field(default_factory=list)


class CustomPageConnectionRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    kind: Literal["sheet", "api", "webhook"]
    enabled: bool = True
    schedule_minutes: int = Field(default=0, ge=0, le=43200)
    sync_mode: Literal["append", "upsert", "refresh"] = "append"
    unique_key: Optional[str] = None
    config: Dict[str, Any] = Field(default_factory=dict)
    secret: Optional[str] = Field(default=None, max_length=10000)


def _json_object(value: Any, fallback: Any) -> Any:
    if not value:
        return fallback
    try:
        decoded = json.loads(value) if isinstance(value, str) else value
        return decoded
    except (TypeError, ValueError):
        return fallback


def _data_source_select(conn: Any) -> str:
    """Keep helpers compatible with pre-migration and isolated test databases."""
    columns = {str(row[1]) for row in conn.execute("PRAGMA table_info(custom_pages)").fetchall()}
    return "data_source_id" if "data_source_id" in columns else "template_type AS data_source_id"


def _normalise_database_config(config: Optional[DatabaseConfig]) -> Dict[str, Any]:
    if not config or not config.columns:
        raise HTTPException(status_code=400, detail="At least one database column is required")

    columns: List[Dict[str, Any]] = []
    seen: set[str] = set()
    for raw_column in config.columns:
        column = raw_column.model_dump()
        name = str(column["name"]).strip()
        identity = name.casefold()
        if not name:
            raise HTTPException(status_code=400, detail="Database column names cannot be empty")
        if name == "_row_id":
            raise HTTPException(status_code=400, detail="_row_id is reserved")
        if identity in seen:
            raise HTTPException(status_code=400, detail=f"Duplicate database column: {name}")
        seen.add(identity)
        column["name"] = name
        columns.append(column)

    filterable_column_names = {column["name"] for column in columns if column.get("filterable", True)}
    default_filters = {
        str(name): str(value).strip()
        for name, value in config.default_filters.items()
        if str(name) in filterable_column_names and str(value).strip()
    }
    return {"columns": columns, "default_filters": default_filters}


def _normalise_filter_config(config: Optional[FilterConfig]) -> Optional[Dict[str, Any]]:
    if config is None:
        return None
    columns: List[str] = []
    seen: set[str] = set()
    for raw_name in config.columns:
        name = str(raw_name).strip()
        if name and name not in seen:
            seen.add(name)
            columns.append(name)
    defaults = {
        str(name): str(value).strip()
        for name, value in config.default_filters.items()
        if str(name) in seen and str(value).strip()
    }
    return {"columns": columns, "default_filters": defaults}


def _validate_row_values(columns: Sequence[Dict[str, Any]], raw_values: Dict[str, Any]) -> Dict[str, str]:
    known = {str(column["name"]): column for column in columns}
    IGNORE_SYSTEM_COLUMNS = {LAST_UPDATED_COLUMN, "last_synced_updated", "Source Sheet"}
    cleaned_raw = {
        k: v for k, v in raw_values.items()
        # Declared internal columns carry provider analytics windows. Keep
        # them through both sync and ordinary row edits; discard transport
        # metadata such as _row_id that is not part of the dataset schema.
        if k not in IGNORE_SYSTEM_COLUMNS and (not str(k).startswith("_") or k in known)
    }
    unknown = sorted(set(cleaned_raw) - set(known))
    if unknown:
        raise HTTPException(status_code=400, detail=f"Unknown database column: {unknown[0]}")

    values: Dict[str, str] = {}
    for name, column in known.items():
        raw_value = cleaned_raw.get(name, "")
        if isinstance(raw_value, bool):
            value = "true" if raw_value else "false"
        elif raw_value is None:
            value = ""
        else:
            value = str(raw_value).strip()
        if len(value) > 10000:
            raise HTTPException(status_code=400, detail=f"{name} exceeds the 10,000 character limit")
        if column.get("required") and not value:
            raise HTTPException(status_code=400, detail=f"{name} is required")
        if value and column.get("type") == "number":
            try:
                Decimal(value.replace(",", ""))
            except InvalidOperation:
                raise HTTPException(status_code=400, detail=f"{name} must be a number")
        if value and column.get("type") == "date":
            try:
                date.fromisoformat(value)
            except ValueError:
                raise HTTPException(status_code=400, detail=f"{name} must be a date in YYYY-MM-DD format")
        if value and column.get("type") == "url" and not (
            re.match(r"^https?://", value, re.IGNORECASE) or re.match(r"^/(?!/)", value)
        ):
            raise HTTPException(status_code=400, detail=f"{name} must start with http://, https://, or /")
        if value and column.get("type") == "boolean" and value.casefold() not in {"true", "false", "yes", "no", "1", "0"}:
            raise HTTPException(status_code=400, detail=f"{name} must be true or false")
        values[name] = value
    return values


def _database_config_from_row(row: Any) -> Dict[str, Any]:
    if not row:
        return {"columns": [], "default_filters": {}}
    columns = _json_object(row["columns_json"], [])
    default_filters = _json_object(row["default_filters_json"], {})
    return {
        "columns": columns if isinstance(columns, list) else [],
        "default_filters": default_filters if isinstance(default_filters, dict) else {},
    }


def _normalise_sources(raw_sources: Any, fallback_url: str = "", fallback_tab: str = "Sheet1") -> List[Dict[str, str]]:
    sources: List[Dict[str, str]] = []
    if isinstance(raw_sources, str) and raw_sources.strip():
        try:
            raw_sources = json.loads(raw_sources)
        except (TypeError, ValueError):
            raw_sources = []
    if isinstance(raw_sources, list):
        for item in raw_sources:
            if not isinstance(item, dict) or not str(item.get("sheet_url", "")).strip():
                continue
            tab_name = str(item.get("tab_name") or "Sheet1").strip()
            sources.append({
                "id": str(item.get("id") or f"source-{uuid.uuid4().hex[:8]}"),
                "sheet_url": str(item.get("sheet_url", "")).strip(),
                "tab_name": tab_name,
                "label": str(item.get("label") or tab_name).strip(),
            })
    if not sources and fallback_url:
        sources.append({
            "id": "source-primary",
            "sheet_url": fallback_url,
            "tab_name": fallback_tab or "Sheet1",
            "label": fallback_tab or "Sheet1",
        })
    return sources


def _extract_spreadsheet_info(url_or_id: str) -> tuple[Optional[str], Optional[str]]:
    if not url_or_id:
        return None, None
    cleaned = url_or_id.strip()

    spreadsheet_id = None
    match_id = re.search(r"/d/([a-zA-Z0-9-_]{15,})", cleaned)
    if match_id:
        spreadsheet_id = match_id.group(1)
    elif re.match(r"^[a-zA-Z0-9-_]{20,}$", cleaned):
        spreadsheet_id = cleaned

    gid = None
    match_gid = re.search(r"[#&?]gid=([0-9]+)", cleaned)
    if match_gid:
        gid = match_gid.group(1)

    return spreadsheet_id, gid


def _normalise_sheet_values(values: Sequence[Sequence[Any]]) -> tuple[list[str], list[dict[str, str]]]:
    """Map sheet values while preserving the source column positions."""
    if not values:
        return [], []

    used_names: Dict[str, int] = {}
    positioned_headers: list[tuple[int, str]] = []
    for column_index, raw_header in enumerate(values[0]):
        header = str(raw_header or "").strip()
        if not header:
            continue
        occurrence = used_names.get(header, 0) + 1
        used_names[header] = occurrence
        display_header = header if occurrence == 1 else f"{header} ({occurrence})"
        positioned_headers.append((column_index, display_header))

    headers = [header for _, header in positioned_headers]
    rows: list[dict[str, str]] = []
    for row_index, raw_row in enumerate(values[1:], start=2):
        source_row = list(raw_row)
        row_dict: dict[str, str] = {"_row_id": str(row_index)}
        for column_index, header in positioned_headers:
            value = source_row[column_index] if column_index < len(source_row) else ""
            row_dict[header] = "" if value is None else str(value).strip()
        if any(row_dict.get(header, "") for header in headers):
            rows.append(row_dict)

    return headers, rows


def _build_filter_options(
    headers: Sequence[str],
    rows: Sequence[Dict[str, str]],
    *,
    include_configured: bool = False,
) -> Dict[str, List[str]]:
    """Build dropdown values from the complete, unpaginated sheet."""
    result: Dict[str, List[str]] = {}
    for header in headers:
        values = sorted(
            {str(row.get(header, "")).strip() for row in rows if str(row.get(header, "")).strip()},
            key=str.casefold,
        )
        if not values:
            if include_configured:
                result[header] = []
            continue
        url_values = sum(value.lower().startswith(("http://", "https://", "www.")) for value in values)
        if not include_configured and url_values / len(values) >= 0.5:
            continue
        result[header] = values[:200]
    return result


def _database_filter_options(dataset_id: str, headers: Sequence[str]) -> Dict[str, List[str]]:
    """Read distinct filter values from the full dataset without loading every row."""
    result: Dict[str, List[str]] = {}
    with get_db() as conn:
        for header in headers:
            json_path = '$."' + str(header).replace('"', '\\"') + '"'
            rows = conn.execute(
                """SELECT value FROM (
                       SELECT DISTINCT TRIM(CAST(json_extract(data_json, ?) AS TEXT)) AS value
                       FROM custom_page_rows
                       WHERE dataset_id=? AND json_valid(data_json)=1
                   )
                   WHERE value IS NOT NULL AND value<>''
                   ORDER BY value COLLATE NOCASE LIMIT 200""",
                (json_path, dataset_id),
            ).fetchall()
            result[str(header)] = [str(item["value"]) for item in rows]
    return result


def _fetch_sheet_csv_http(spreadsheet_id: str, tab_name: str = "Sheet1", gid: Optional[str] = None) -> tuple[list[str], list[dict[str, str]]]:
    """Fetch sheet rows directly via Google Sheets CSV export endpoint as a resilient fallback."""
    headers: list[str] = []
    rows: list[dict[str, str]] = []
    try:
        import urllib.request
        import urllib.parse

        if tab_name:
            encoded_sheet = urllib.parse.quote(tab_name or "Sheet1", safe="")
            # Google otherwise guesses how many leading rows are headers. On
            # text-heavy sheets that can make it concatenate dozens of data
            # rows into each column name ("Store TDO TDO ...").
            csv_url = f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/gviz/tq?tqx=out:csv&headers=1&sheet={encoded_sheet}"
        elif gid:
            csv_url = f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/gviz/tq?tqx=out:csv&headers=1&gid={gid}"
        else:
            csv_url = f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/gviz/tq?tqx=out:csv&headers=1"

        req = urllib.request.Request(csv_url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=10) as resp:
            lines = [line.decode("utf-8", errors="ignore") for line in resp.readlines()]
            headers, rows = _normalise_sheet_values(list(csv.reader(lines)))
    except Exception as exc:
        print(f"[CustomPage] HTTP CSV fetch failed for {spreadsheet_id} (gid={gid}): {exc}")
    return headers, rows


def _sheet_header_positions(raw_headers: Sequence[Any]) -> Dict[str, int]:
    used_names: Dict[str, int] = {}
    positions: Dict[str, int] = {}
    for column_index, raw_header in enumerate(raw_headers):
        header = str(raw_header or "").strip()
        if not header:
            continue
        occurrence = used_names.get(header, 0) + 1
        used_names[header] = occurrence
        display_header = header if occurrence == 1 else f"{header} ({occurrence})"
        positions[display_header] = column_index
    return positions


def _a1_column(index: int) -> str:
    result = ""
    current = index + 1
    while current:
        current, remainder = divmod(current - 1, 26)
        result = chr(65 + remainder) + result
    return result


def _quoted_sheet_range(tab_name: str, cells: str) -> str:
    return f"'{tab_name.replace(chr(39), chr(39) * 2)}'!{cells}"


def _clear_custom_sheet_cache(spreadsheet_id: str, tab_name: str) -> None:
    with _source_cache_lock:
        stale_keys = [key for key in _source_cache if key[0] == spreadsheet_id and key[1] == tab_name]
        for key in stale_keys:
            _source_cache.pop(key, None)


def _sheet_page_sources(page_id: str) -> List[Dict[str, str]]:
    with get_db() as conn:
        page = conn.execute(
            "SELECT source_type, sheet_url, tab_name, sources_json FROM custom_pages WHERE id = ?",
            (page_id,),
        ).fetchone()
    if not page:
        raise HTTPException(status_code=404, detail="Custom page not found")
    if page["source_type"] != "sheet":
        raise HTTPException(status_code=400, detail="This custom page is not Sheet-backed")
    return _normalise_sources(page["sources_json"], page["sheet_url"] or "", page["tab_name"] or "Sheet1")


def _klaviyo_sheet_sources(page_id: str) -> List[Dict[str, str]]:
    """Return the working Sheets attached to a database-backed Klaviyo page."""
    with get_db() as conn:
        rows = conn.execute(
            """SELECT id, config_json FROM custom_page_connections
               WHERE page_id = ? AND kind = 'sheet' AND enabled = 1
               ORDER BY created_at ASC""",
            (page_id,),
        ).fetchall()
    sources: List[Dict[str, str]] = []
    for index, row in enumerate(rows):
        config = _json_object(row["config_json"], {})
        if str(config.get("purpose") or "") != "klaviyo_sheet":
            continue
        sheet_url = str(config.get("sheet_url") or "").strip()
        tab_name = str(config.get("tab_name") or "Sheet1").strip() or "Sheet1"
        if sheet_url:
            sources.append({
                "id": str(row["id"]),
                "sheet_url": sheet_url,
                "tab_name": tab_name,
                "label": str(config.get("label") or f"Sheet {index + 1}").strip() or f"Sheet {index + 1}",
                "purpose": "klaviyo_sheet",
            })
    return sources


def _validate_data_source(data_source_id: str, source_type: str, sources: Sequence[Dict[str, str]]) -> None:
    """Enforce constraints owned by a reusable data source, not its presentation."""
    capabilities = data_source_capabilities(data_source_id)
    required_source_type = capabilities.get("required_source_type")
    if required_source_type and source_type != required_source_type:
        source_label = "Google Sheet" if required_source_type == "sheet" else "application database"
        article = "a" if required_source_type == "sheet" else "an"
        raise HTTPException(status_code=400, detail=f"The {data_source_id.title()} data source requires {article} {source_label} source")
    max_sources = capabilities.get("max_sources")
    if max_sources is not None and len(sources) > int(max_sources):
        raise HTTPException(status_code=400, detail=f"The {data_source_id.title()} data source supports only {int(max_sources)} Sheet source")
    max_sheet_urls = capabilities.get("max_sheet_urls")
    distinct_sheet_urls = {str(source.get("sheet_url") or "").strip() for source in sources if str(source.get("sheet_url") or "").strip()}
    if max_sheet_urls is not None and len(distinct_sheet_urls) > int(max_sheet_urls):
        raise HTTPException(status_code=400, detail=f"The {data_source_id.title()} data source supports tabs from only {int(max_sheet_urls)} Google Sheet URL")
    fixed_sheet_tab = str(capabilities.get("fixed_sheet_tab") or "").strip()
    if fixed_sheet_tab and (len(sources) != 1 or sources[0].get("tab_name") != fixed_sheet_tab):
        raise HTTPException(status_code=400, detail=f"The {data_source_id.title()} data source must use the '{fixed_sheet_tab}' Sheet tab")


def _enforce_workfolio_custom_page_access(
    user: dict,
    template_type: str = "",
    data_source_id: str = "",
    *,
    need_edit: bool = False,
    workspace_config: Any = None,
) -> None:
    if str(data_source_id or template_type or "").strip().lower() != "workfolio":
        return
    from services.dashboard_features import enforce_dashboard_feature

    if not check_section_access(user, "custom_pages", need_edit=need_edit) or not check_section_access(user, "productivity"):
        raise HTTPException(status_code=403, detail="Custom page and Workfolio access required")
    enforce_dashboard_feature(user, "productivity", "can_feature_productivity_overview", require_dashboard_enabled=False)
    if need_edit and workspace_config is not None:
        config = _json_object(workspace_config, {})
        raw_audience = config.get("reach_out_user_ids") if isinstance(config, dict) else None
        audience = {int(value) for value in raw_audience if str(value).isdigit() and int(value) > 0} if isinstance(raw_audience, list) else set()
        if audience and user.get("role") != "admin" and int(user["id"]) not in audience:
            raise HTTPException(status_code=403, detail="This custom page is restricted to its selected users")


def _normalise_reach_out_user_ids(raw_ids: Any) -> List[int]:
    if not isinstance(raw_ids, list) or len(raw_ids) > 1000:
        raise HTTPException(status_code=400, detail="Select at most 1000 active Reach Out users")
    requested_ids: List[int] = []
    for raw_id in raw_ids:
        if isinstance(raw_id, bool) or not re.fullmatch(r"[1-9][0-9]*", str(raw_id)):
            raise HTTPException(status_code=400, detail="Reach Out user IDs must be positive integers")
        user_id = int(raw_id)
        if user_id not in requested_ids:
            requested_ids.append(user_id)
    if requested_ids:
        placeholders = ",".join("?" for _ in requested_ids)
        with get_user_db() as conn:
            active_ids = {int(row["id"]) for row in conn.execute(
                f"SELECT id FROM users_data WHERE id IN ({placeholders}) AND COALESCE(is_active, 1) = 1", requested_ids,
            ).fetchall()}
        if any(user_id not in active_ids for user_id in requested_ids):
            raise HTTPException(status_code=400, detail="A selected Reach Out user is unavailable or inactive; refresh the user list")
    return requested_ids


def _validate_template_sources(template_type: str, source_type: str, sources: Sequence[Dict[str, str]]) -> None:
    """Backward-compatible test/helper alias for pages created before source separation."""
    _validate_data_source(template_type, source_type, sources)


def _load_order_sheet_source(source: Dict[str, str], force_refresh: bool = False) -> tuple[List[str], List[Dict[str, str]]]:
    spreadsheet_id, _gid = _extract_spreadsheet_info(source["sheet_url"])
    if not spreadsheet_id:
        return [], []
    values = read_sheet_cached(
        spreadsheet_id,
        _quoted_sheet_range(source["tab_name"], "A1:AZ"),
        ttl=30,
        force_refresh=force_refresh,
    )
    headers, rows = normalize_order_values(source["tab_name"], values or [], namespace=source["id"])
    sheet_gid = None
    try:
        properties = next((
            item.get("properties") or {}
            for item in get_spreadsheet_sheets_metadata(spreadsheet_id, force_refresh=False)
            if str((item.get("properties") or {}).get("title") or "") == source["tab_name"]
        ), {})
        sheet_gid = properties.get("sheetId")
    except Exception:
        # Rows remain usable if Drive metadata is temporarily unavailable.
        sheet_gid = None
    for item in rows:
        item["_source_id"] = source["id"]
        item["_source_url"] = source_row_url(source["sheet_url"], sheet_gid, item.get("_source_row", ""))
    return headers, rows


def _order_state_map(page_id: str) -> Dict[str, Dict[str, Any]]:
    with get_db() as conn:
        rows = conn.execute(
            """SELECT record_key, work_status, assignee_id, notes,
                      source_status_snapshot, updated_at
                 FROM custom_page_order_work_state WHERE page_id=?""",
            (page_id,),
        ).fetchall()
    return {str(item["record_key"]): dict(item) for item in rows}


_LEGACY_TAG_CATALOG_TAB = "Tags"
_TAG_RECORD_NAME_HEADER = "Collection Name"
_TAG_CATEGORY_HEADER = "Category"
_TAG_VALUE_HEADER = "Tag"
_TAG_RECORD_KEY_HEADER = "_Record Key"
_TAG_CATALOG_ROW_NAME = "_Tag Catalog"
_DEFAULT_TAG_CATALOG = [
    {"name": "Pin Tag", "tags": ["PinProm", "PinFormal", "PinMOB", "PinPlus"]},
    {"name": "Best Tag", "tags": ["BestProm", "BestFormal", "BestMOB", "BestPlus"]},
    {"name": "Top Tag", "tags": ["TopProm", "TopFormal", "TopMOB", "TopPlus"]},
    {"name": "No Tag", "tags": ["NoProm", "NoFormal"]},
    {"name": "Collection Tag", "tags": []},
]


def _default_tag_catalog(page_id: str) -> List[Dict[str, Any]]:
    return [{"name": category["name"], "tags": list(category["tags"])} for category in _DEFAULT_TAG_CATALOG]


def _migrate_audit_tag_catalog(
    source: Dict[str, str],
    categories: List[Dict[str, Any]],
    records: List[Dict[str, Any]],
) -> tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Upgrade the former single Audit Tags category to the Collection catalog."""
    if source.get("_template_type") != "audit" or len(categories) != 1 or str(categories[0].get("name") or "").strip().casefold() != "tags":
        return categories, records
    legacy_tags = list(categories[0].get("tags") or [])
    migrated = _default_tag_catalog("")
    migrated[-1]["tags"] = list(dict.fromkeys([*migrated[-1]["tags"], *legacy_tags]))
    for record in records:
        assignments = record.get("assignments") if isinstance(record.get("assignments"), dict) else {}
        legacy_selected = list(assignments.pop("Tags", []) or [])
        assignments["Collection Tag"] = list(dict.fromkeys([*assignments.get("Collection Tag", []), *legacy_selected]))
        record["assignments"] = assignments
    return migrated, records


def _tag_catalog_source(
    page_id: str,
    source_id: Optional[str],
    record_key: str = "",
    record_name: str = "",
) -> tuple[Dict[str, str], str]:
    with get_db() as conn:
        page = conn.execute(
            f"SELECT source_type, template_type, {_data_source_select(conn)} FROM custom_pages WHERE id = ?", (page_id,),
        ).fetchone()
        if not page:
            raise HTTPException(status_code=404, detail="Custom page not found")
        if page["source_type"] == "sheet":
            sources = _sheet_page_sources(page_id)
        else:
            rows = conn.execute(
                """SELECT id, config_json FROM custom_page_connections
                   WHERE page_id = ? AND kind = 'sheet' AND enabled = 1
                   ORDER BY created_at ASC""",
                (page_id,),
            ).fetchall()
            sources = []
            ads_sheet_sources = []
            for row in rows:
                config = _json_object(row["config_json"], {})
                purpose = str(config.get("purpose") or "")
                sheet_url = str(config.get("sheet_url") or "").strip()
                tab_name = str(config.get("tab_name") or "Tags").strip() or "Tags"
                if not sheet_url:
                    continue
                item = {
                        "id": str(row["id"]), "sheet_url": sheet_url,
                        "tab_name": tab_name,
                        "label": str(config.get("label") or tab_name),
                        "purpose": purpose,
                }
                if purpose in {"tag_catalog", "klaviyo_sheet"}:
                    sources.append(item)
                elif (page["data_source_id"] or page["template_type"]) == "ads":
                    # Ads Quick Setup already has an optional working Sheet. Reuse
                    # that spreadsheet for the shared tag worksheet instead of
                    # requiring users to attach the same URL a second time.
                    ads_sheet_sources.append(item)
            if not sources and (page["data_source_id"] or page["template_type"]) == "ads":
                sources = ads_sheet_sources
            if not sources and (page["data_source_id"] or page["template_type"]) == "sop":
                # The SOP provider reads the application-configured Listings
                # spreadsheet. Expose that same spreadsheet to the shared tag
                # catalog without storing or duplicating its URL per page.
                from config import settings
                sheet_url = str(settings.SOP_SHEET_URL or "").strip()
                if not sheet_url and str(settings.SOP_SPREADSHEET_ID or "").strip():
                    sheet_url = f"https://docs.google.com/spreadsheets/d/{settings.SOP_SPREADSHEET_ID}/edit"
                if sheet_url:
                    sources = [{
                        "id": "sop-listings", "sheet_url": sheet_url,
                        "tab_name": str(settings.SOP_SHEET_TAB or "Listings"),
                        "label": "Listings SOP", "purpose": "",
                    }]
            if not sources and (page["data_source_id"] or page["template_type"]) == "oos":
                # OOS pages read the application-configured ShipStation summary
                # spreadsheet; keep one shared "OOS Tags" worksheet beside it.
                from config import settings
                oos_sheet_id = str(settings.SHIPSTATION_SUMMARY_SHEET_ID or "").strip()
                if oos_sheet_id:
                    sources = [{
                        "id": "oos-tags", "sheet_url": f"https://docs.google.com/spreadsheets/d/{oos_sheet_id}/edit",
                        "tab_name": "OOS Tags", "label": "OOS Tags", "purpose": "tag_catalog",
                    }]
            if not sources:
                # Database-backed panels still need a Sheet-owned tag catalog.
                # Store each panel in its own "<Panel> Tags" worksheet inside
                # the configured shared catalog workbook.
                from config import settings
                catalog_sheet_id = str(settings.CUSTOM_PAGE_TAG_CATALOG_SHEET_ID or "").strip()
                if catalog_sheet_id:
                    sources = [{
                        "id": "page-tags",
                        "sheet_url": f"https://docs.google.com/spreadsheets/d/{catalog_sheet_id}/edit",
                        "tab_name": "Custom Page Tags",
                        "label": "Custom Page Tags",
                        "purpose": "tag_catalog",
                    }]
            if not sources:
                raise HTTPException(status_code=400, detail="Configure CUSTOM_PAGE_TAG_CATALOG_SHEET_ID to use panel tags")
    # A Sheet-backed Custom Section owns one catalog in its primary workbook,
    # even when table rows are combined from several worksheets/workbooks.
    # This keeps one authoritative tag list per panel.
    source = sources[0] if page["source_type"] == "sheet" and sources else (
        next((item for item in sources if item["id"] == source_id), None) if source_id else None
    )
    if not source and (record_key or record_name):
        key_headers = {"message id", "message_id", "id"}
        name_headers = {"message", "message name", "message_name", "name", "campaign", "campaign name"}
        matches: List[Dict[str, str]] = []
        for item in sources:
            if item.get("purpose") != "klaviyo_sheet":
                continue
            headers, rows = _load_sheet_source(item, force_refresh=False)
            key_header = next((header for header in headers if header.strip().casefold() in key_headers), "")
            name_header = next((header for header in headers if header.strip().casefold() in name_headers), "")
            if any(
                (record_key and key_header and str(row.get(key_header, "")).strip() == record_key)
                or (record_name and name_header and str(row.get(name_header, "")).strip().casefold() == record_name.strip().casefold())
                for row in rows
            ):
                matches.append(item)
        if len(matches) == 1:
            source = matches[0]
    if not source:
        if any(item.get("purpose") == "klaviyo_sheet" for item in sources):
            if source_id and source_id != "database":
                raise HTTPException(status_code=404, detail="Attached Klaviyo Sheet source not found")
            raise HTTPException(status_code=400, detail="This message was not found in exactly one attached Klaviyo Sheet")
        distinct_spreadsheets = {}
        for item in sources:
            spreadsheet_id, _gid = _extract_spreadsheet_info(item["sheet_url"])
            if spreadsheet_id:
                distinct_spreadsheets.setdefault(spreadsheet_id, item)
        if len(distinct_spreadsheets) == 1:
            spreadsheet_id, source = next(iter(distinct_spreadsheets.items()))
            source["_template_type"] = str(page["data_source_id"] or page["template_type"] or "")
            return source, spreadsheet_id
        if source_id and source_id != "database":
            raise HTTPException(status_code=404, detail="Custom-page Sheet source not found")
        raise HTTPException(status_code=400, detail="Select a specific Sheet source for the tag catalog")
    spreadsheet_id, _gid = _extract_spreadsheet_info(source["sheet_url"])
    if not spreadsheet_id:
        raise HTTPException(status_code=400, detail="Invalid Google Sheet URL")
    source["_template_type"] = str(page["data_source_id"] or page["template_type"] or "")
    return source, spreadsheet_id


def _legacy_tag_catalog_from_values(values: List[List[Any]]) -> List[Dict[str, Any]]:
    if not values:
        return []
    categories: List[Dict[str, Any]] = []
    seen_names: set[str] = set()
    for column_index, raw_name in enumerate(values[0]):
        name = str(raw_name or "").strip()
        folded_name = name.casefold()
        if not name or folded_name in seen_names:
            continue
        seen_names.add(folded_name)
        tags: List[str] = []
        seen_tags: set[str] = set()
        for row in values[1:]:
            tag = str(row[column_index] if column_index < len(row) else "").strip()
            folded_tag = tag.casefold()
            if tag and folded_tag not in seen_tags:
                seen_tags.add(folded_tag)
                tags.append(tag)
        categories.append({"name": name, "tags": tags})
    return categories


def _tag_catalog_tab_name(page_id: str) -> str:
    with get_db() as conn:
        row = conn.execute("SELECT title FROM custom_pages WHERE id = ?", (page_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Custom page not found")
    title = re.sub(r"[\[\]:*?/\\]+", " ", str(row["title"] or "")).strip()
    # Every Custom Section owns a visibly separate worksheet.  The suffix also
    # prevents a page named after its data worksheet from overwriting that data.
    return f"{(title or 'Collection')[:95]} Tags"


def _tag_catalog_target_tab_name(page_id: str, source: Dict[str, str]) -> str:
    """Return the page-owned worksheet name inside the connected workbook."""
    return _tag_catalog_tab_name(page_id)


def _split_tag_cell(value: Any) -> List[str]:
    seen: set[str] = set()
    tags: List[str] = []
    for raw_tag in str(value or "").splitlines():
        tag = raw_tag.strip()
        folded = tag.casefold()
        if tag and folded not in seen:
            seen.add(folded)
            tags.append(tag)
    return tags


def _tag_matrix_from_values(values: List[List[Any]]) -> tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    if not values:
        return [], []
    headers = [str(value or "").strip() for value in values[0]]
    if len(headers) > 1 and headers[1] == _TAG_RECORD_KEY_HEADER:
        catalog_rows: List[List[Any]] = []
        for row in values[1:]:
            name = str(row[0] if row else "").strip()
            record_key = str(row[1] if len(row) > 1 else "").strip()
            if name == _TAG_CATALOG_ROW_NAME or record_key == _TAG_CATALOG_ROW_NAME or (not name and not record_key):
                catalog_rows.append(row)
                continue
            break
        categories: List[Dict[str, Any]] = []
        for column_index, name in enumerate(headers[2:], start=2):
            if not name:
                continue
            tags: List[str] = []
            seen: set[str] = set()
            # The leading catalog rows are authoritative. Each tag normally has
            # its own row; splitlines also keeps older compact worksheets valid.
            tag_rows = catalog_rows or values[1:]
            for row in tag_rows:
                for tag in _split_tag_cell(row[column_index] if column_index < len(row) else ""):
                    if tag.casefold() not in seen:
                        seen.add(tag.casefold())
                        tags.append(tag)
            categories.append({"name": name, "tags": tags})
        records: List[Dict[str, Any]] = []
        for row in values[1:]:
            name = str(row[0] if row else "").strip()
            record_key = str(row[1] if len(row) > 1 else "").strip()
            if (not name and not record_key) or name == _TAG_CATALOG_ROW_NAME or record_key == _TAG_CATALOG_ROW_NAME:
                continue
            records.append({
                "name": name,
                "key": record_key,
                "assignments": {
                    category["name"]: _split_tag_cell(row[index + 2] if index + 2 < len(row) else "")
                    for index, category in enumerate(categories)
                },
            })
        return categories, records
    catalog: List[Dict[str, Any]] = []
    if len(values) > 1 and str(values[1][0] if values[1] else "").strip() == _TAG_CATALOG_ROW_NAME:
        raw_catalog = str(values[1][3] if len(values[1]) > 3 else "").strip()
        try:
            decoded = json.loads(raw_catalog) if raw_catalog else []
            if isinstance(decoded, list):
                catalog = _normalise_tag_catalog([TagCatalogCategory(**item) for item in decoded if isinstance(item, dict)])
        except (HTTPException, TypeError, ValueError):
            catalog = []

    category_order = [category["name"] for category in catalog]
    tags_by_category = {category["name"]: list(category["tags"]) for category in catalog}
    category_names = {name.casefold(): name for name in category_order}
    tags_seen = {name: {tag.casefold() for tag in tags} for name, tags in tags_by_category.items()}
    records_by_key: Dict[str, Dict[str, Any]] = {}
    record_order: List[str] = []
    active_name = ""
    active_key = ""
    for row_index, row in enumerate(values[1:], start=2):
        name = str(row[0] if row else "").strip()
        if name == _TAG_CATALOG_ROW_NAME:
            continue
        category = str(row[1] if len(row) > 1 else "").strip()
        tag = str(row[2] if len(row) > 2 else "").strip()
        record_key = str(row[3] if len(row) > 3 else "").strip()
        if name:
            active_name = name
            active_key = record_key
        if record_key:
            active_key = record_key
        resolved_name = name or active_name
        resolved_key = record_key or active_key
        if not resolved_name or not category or not tag:
            continue
        canonical_category = category_names.get(category.casefold())
        if not canonical_category:
            canonical_category = category
            category_names[category.casefold()] = category
            category_order.append(category)
            tags_by_category[category] = []
            tags_seen[category] = set()
        if tag.casefold() not in tags_seen[canonical_category]:
            tags_seen[canonical_category].add(tag.casefold())
            tags_by_category[canonical_category].append(tag)
        grouping_key = resolved_key or f"name:{resolved_name.casefold()}"
        if grouping_key not in records_by_key:
            records_by_key[grouping_key] = {"name": resolved_name, "key": resolved_key, "assignments": {}}
            record_order.append(grouping_key)
        assignments = records_by_key[grouping_key]["assignments"]
        current_tags = assignments.setdefault(canonical_category, [])
        if tag.casefold() not in {item.casefold() for item in current_tags}:
            current_tags.append(tag)
    categories = [{"name": name, "tags": tags_by_category[name]} for name in category_order]
    return categories, [records_by_key[key] for key in record_order]


def _normalise_tag_catalog(categories: Sequence[TagCatalogCategory]) -> List[Dict[str, Any]]:
    cleaned: List[Dict[str, Any]] = []
    seen_names: set[str] = set()
    for category in categories:
        name = category.name.strip()
        folded_name = name.casefold()
        if not name or folded_name in seen_names:
            raise HTTPException(status_code=400, detail="Tag category names must be unique")
        seen_names.add(folded_name)
        tags: List[str] = []
        seen_tags: set[str] = set()
        for raw_tag in category.tags:
            tag = str(raw_tag).strip()[:200]
            folded_tag = tag.casefold()
            if tag and folded_tag not in seen_tags:
                seen_tags.add(folded_tag)
                tags.append(tag)
        cleaned.append({"name": name, "tags": tags})
    return cleaned


def _tag_catalog_matrix(
    categories: Sequence[Dict[str, Any]],
    records: Sequence[Dict[str, Any]],
) -> List[List[Any]]:
    """Build the human-editable worksheet used by every Custom Section.

    Category names live in row 1 and the complete available tag lists live in
    row 2.  Remaining rows hold the selections for individual records.
    """
    matrix: List[List[Any]] = [
        ["Record Name", _TAG_RECORD_KEY_HEADER, *[category["name"] for category in categories]],
    ]
    catalog_row_count = max(1, max((len(category["tags"]) for category in categories), default=0))
    matrix.extend([
        [
            _TAG_CATALOG_ROW_NAME if row_index == 0 else "",
            _TAG_CATALOG_ROW_NAME,
            *[
                category["tags"][row_index] if row_index < len(category["tags"]) else ""
                for category in categories
            ],
        ]
        for row_index in range(catalog_row_count)
    ])
    matrix.extend([
        [
            record["name"], record["key"],
            *["\n".join(record.get("assignments", {}).get(category["name"], [])) for category in categories],
        ]
        for record in records
    ])
    return matrix


def _write_tag_catalog_worksheet(
    spreadsheet_id: str,
    tab_name: str,
    categories: Sequence[Dict[str, Any]],
    records: Sequence[Dict[str, Any]],
    *,
    existing_values: Optional[List[List[Any]]] = None,
) -> str:
    """Create or replace a page-owned tag worksheet and return its real title."""
    sheets = get_spreadsheet_sheets_metadata(spreadsheet_id, force_refresh=True)
    sheet = next((item for item in sheets if str((item.get("properties") or {}).get("title") or "").casefold() == tab_name.casefold()), None)
    if not sheet:
        add_sheet_tab(spreadsheet_id, tab_name)
        sheets = get_spreadsheet_sheets_metadata(spreadsheet_id, force_refresh=True)
        sheet = next((item for item in sheets if str((item.get("properties") or {}).get("title") or "").casefold() == tab_name.casefold()), None)
    properties = (sheet or {}).get("properties") or {}
    sheet_id = properties.get("sheetId")
    if sheet_id is None:
        raise HTTPException(status_code=502, detail="The panel tag worksheet could not be created")
    actual_tab_name = str(properties.get("title") or tab_name)
    if existing_values is None:
        existing_values = read_sheet(spreadsheet_id, _quoted_sheet_range(actual_tab_name, "A1:ZZ")) or []
    matrix = _tag_catalog_matrix(categories, records)
    grid = properties.get("gridProperties") or {}
    current_rows = max(1, int(grid.get("rowCount") or 1))
    current_columns = max(1, int(grid.get("columnCount") or 1))
    required_rows = len(matrix)
    required_columns = max((len(row) for row in matrix), default=2)
    occupied_rows = max(1, len(existing_values))
    occupied_columns = max(1, max((len(row) for row in existing_values), default=0))
    requests: List[Dict[str, Any]] = []
    if required_rows > current_rows:
        requests.append({"appendDimension": {"sheetId": sheet_id, "dimension": "ROWS", "length": required_rows - current_rows}})
    if required_columns > current_columns:
        requests.append({"appendDimension": {"sheetId": sheet_id, "dimension": "COLUMNS", "length": required_columns - current_columns}})
    requests.extend([
        {"updateCells": {
            "range": {
                "sheetId": sheet_id,
                "startRowIndex": 0,
                "endRowIndex": max(occupied_rows, required_rows),
                "startColumnIndex": 0,
                "endColumnIndex": max(occupied_columns, required_columns),
            },
            "fields": "userEnteredValue",
        }},
        {"updateDimensionProperties": {
            "range": {"sheetId": sheet_id, "dimension": "COLUMNS", "startIndex": 0, "endIndex": 2},
            "properties": {"hiddenByUser": True},
            "fields": "hiddenByUser",
        }},
    ])
    batch_update(spreadsheet_id, requests)
    write_sheet(spreadsheet_id, _quoted_sheet_range(actual_tab_name, "A1"), matrix, value_input_option="RAW")
    _clear_custom_sheet_cache(spreadsheet_id, actual_tab_name)
    return actual_tab_name


def _legacy_tag_catalog_sheet(
    source: Dict[str, str],
    sheets: Sequence[Dict[str, Any]],
    target_tab_name: str,
) -> Optional[Dict[str, Any]]:
    """Find the former shared catalog so existing tags survive the migration."""
    candidates: List[str] = []
    if source.get("purpose") == "tag_catalog":
        candidates.append(str(source.get("tab_name") or ""))
    candidates.append(_LEGACY_TAG_CATALOG_TAB)
    folded_candidates = {name.casefold() for name in candidates if name and name.casefold() != target_tab_name.casefold()}
    return next((
        item for item in sheets
        if str((item.get("properties") or {}).get("title") or "").casefold() in folded_candidates
    ), None)


def _initialise_page_tag_catalog(
    page_id: str,
    source_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Ensure the Custom Section has its own Sheet tab, seeding defaults once."""
    source, spreadsheet_id = _tag_catalog_source(page_id, source_id)
    if source.get("purpose") == "klaviyo_sheet":
        return {"ok": True, "exists": True, "tab_name": source["tab_name"], "source_id": source["id"], "created": False}
    tab_name = _tag_catalog_target_tab_name(page_id, source)
    sheets = get_spreadsheet_sheets_metadata(spreadsheet_id, force_refresh=True)
    sheet = next((item for item in sheets if str((item.get("properties") or {}).get("title") or "").casefold() == tab_name.casefold()), None)
    if sheet:
        actual_tab_name = str((sheet.get("properties") or {}).get("title") or tab_name)
        return {"ok": True, "exists": True, "tab_name": actual_tab_name, "source_id": source["id"], "created": False}

    categories = _default_tag_catalog(page_id)
    records: List[Dict[str, Any]] = []
    legacy_sheet = _legacy_tag_catalog_sheet(source, sheets, tab_name)
    if legacy_sheet:
        legacy_name = str((legacy_sheet.get("properties") or {}).get("title") or _LEGACY_TAG_CATALOG_TAB)
        legacy_values = read_sheet(spreadsheet_id, _quoted_sheet_range(legacy_name, "A1:ZZ")) or []
        migrated_categories, migrated_records = _tag_matrix_from_values(legacy_values)
        if not migrated_categories:
            migrated_categories = _legacy_tag_catalog_from_values(legacy_values)
        categories = migrated_categories or categories
        records = migrated_records
    actual_tab_name = _write_tag_catalog_worksheet(spreadsheet_id, tab_name, categories, records, existing_values=[])
    return {"ok": True, "exists": True, "tab_name": actual_tab_name, "source_id": source["id"], "created": True}


def _klaviyo_sheet_tag_state(
    source: Dict[str, str], record_key: str, record_name: str,
) -> tuple[List[str], List[Dict[str, str]], Dict[str, str], str, List[str]]:
    headers, rows = _load_sheet_source(source, force_refresh=True)
    key_names = {"message id", "message_id", "id"}
    display_names = {"message", "message name", "message_name", "name", "campaign", "campaign name"}
    key_header = next((header for header in headers if header.strip().casefold() in key_names), "")
    name_header = next((header for header in headers if header.strip().casefold() in display_names), "")
    tag_header = next((header for header in headers if header.strip().casefold() in {"tag", "tags"}), "")
    record = next((row for row in rows if record_key and key_header and str(row.get(key_header, "")).strip() == record_key), None)
    if not record and record_name and name_header:
        matches = [row for row in rows if str(row.get(name_header, "")).strip().casefold() == record_name.strip().casefold()]
        record = matches[0] if len(matches) == 1 else None
    if not record:
        raise HTTPException(status_code=404, detail="The Klaviyo message row was not found in this attached Sheet")

    def split_tags(value: Any) -> List[str]:
        seen: set[str] = set()
        result: List[str] = []
        for raw in re.split(r"[,;|\n]+", str(value or "")):
            tag = raw.strip()
            if tag and tag.casefold() not in seen:
                seen.add(tag.casefold())
                result.append(tag)
        return result

    selected = split_tags(record.get(tag_header, "")) if tag_header else []
    available: List[str] = []
    seen_available: set[str] = set()
    if tag_header:
        for row in rows:
            for tag in split_tags(row.get(tag_header, "")):
                if tag.casefold() not in seen_available:
                    seen_available.add(tag.casefold())
                    available.append(tag)
    return headers, rows, record, tag_header, available


def _load_sheet_source(source: Dict[str, str], force_refresh: bool = False) -> tuple[List[str], List[Dict[str, str]]]:
    spreadsheet_id, gid = _extract_spreadsheet_info(source["sheet_url"])
    if not spreadsheet_id:
        return [], []
    cache_key = (spreadsheet_id, source["tab_name"], gid)
    now = time.monotonic()
    with _source_cache_lock:
        cached = _source_cache.get(cache_key)
        if not force_refresh and cached and now - cached[0] < _SOURCE_CACHE_TTL_SECONDS:
            return list(cached[1]), [dict(row) for row in cached[2]]

    headers, rows = _fetch_sheet_csv_http(spreadsheet_id, source["tab_name"], gid)
    if not headers:
        try:
            values = read_sheet_cached(spreadsheet_id, f"'{source['tab_name']}'!A1:ZZ", ttl=30)
            headers, rows = _normalise_sheet_values(values or [])
        except Exception as exc:
            print(f"[CustomPage] API fetch failed reading sheet {spreadsheet_id}: {exc}")
    if headers:
        with _source_cache_lock:
            _source_cache[cache_key] = (now, list(headers), [dict(row) for row in rows])
    return headers, rows


@router.post("/preview-sheet-columns")
def preview_sheet_columns(
    payload: PreviewSheetSourcesRequest,
    current_user: dict = Depends(get_current_user),
):
    sources = _normalise_sources([source.model_dump() for source in payload.sources])
    if not sources:
        raise HTTPException(status_code=400, detail="At least one Google Sheet source is required")
    headers: List[str] = []
    preview_rows: List[Dict[str, str]] = []
    for source in sources:
        spreadsheet_id, _gid = _extract_spreadsheet_info(source["sheet_url"])
        if not spreadsheet_id:
            raise HTTPException(status_code=400, detail=f"Invalid Google Sheet URL for {source['label']}")
        source_headers, source_rows = _load_sheet_source(source, force_refresh=True)
        if not source_headers:
            raise HTTPException(status_code=502, detail=f"Could not read columns from {source['label']}")
        for header in source_headers:
            if header not in headers:
                headers.append(header)
        preview_rows.extend(source_rows[:200])
    columns = infer_column_schema(headers, preview_rows)
    return {"headers": headers, "columns": columns, "column_types": {column["name"]: column["type"] for column in columns}}


@router.get("")
def list_custom_pages(current_user: dict = Depends(get_current_user)):
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT p.id, p.title, p.icon, p.template_type, p.data_source_id, p.source_type, p.sheet_url, p.tab_name, p.sidebar_section,
                   p.sources_json, p.filter_config, p.tools_config, p.created_at, p.updated_at,
                   d.columns_json, d.default_filters_json
            FROM custom_pages p
            LEFT JOIN custom_page_datasets d ON d.page_id = p.id
            ORDER BY p.created_at ASC
            """
        ).fetchall()

    result = []
    can_view_orders = check_section_access(current_user, "custom_pages")
    workfolio_allowed: Optional[bool] = None
    for r in rows:
        if (r["data_source_id"] or r["template_type"]) == "order" and not can_view_orders:
            continue
        if (r["data_source_id"] or r["template_type"]) == "workfolio":
            if workfolio_allowed is None:
                try:
                    _enforce_workfolio_custom_page_access(current_user, r["template_type"], r["data_source_id"])
                    workfolio_allowed = True
                except HTTPException as exc:
                    if exc.status_code != 403:
                        raise
                    workfolio_allowed = False
            if not workfolio_allowed:
                continue
        tools = {}
        try:
            tools = json.loads(r["tools_config"])
        except Exception:
            tools = {"search": True, "filter": True, "table": True, "columns": True, "sorting": True, "pagination": True}
        sources = _normalise_sources(r["sources_json"], r["sheet_url"] or "", r["tab_name"] or "Sheet1")
        filter_config = _json_object(r["filter_config"], None)
        result.append({
            "id": r["id"],
            "title": r["title"],
            "icon": r["icon"] or "TableProperties",
            "template_type": r["template_type"] or "collection",
            "data_source_id": r["data_source_id"] or r["template_type"] or "manual",
            "source_type": r["source_type"] or "sheet",
            "sheet_url": r["sheet_url"] or "",
            "tab_name": r["tab_name"] or "Sheet1",
            "sources": sources,
            "filter_config": filter_config if isinstance(filter_config, dict) else None,
            "database_config": _database_config_from_row(r) if r["source_type"] == "database" else None,
            "tools_config": tools,
            "sidebar_section": r["sidebar_section"] or None,
            "created_at": r["created_at"],
            "updated_at": r["updated_at"],
        })
    return result


@router.post("")
def create_custom_page(payload: CreateCustomPageRequest, current_user: dict = Depends(require_section("custom_pages", need_edit=True))):
    _enforce_workfolio_custom_page_access(current_user, payload.template_type, payload.data_source_id, need_edit=True)
    workspace = {} if payload.reach_out_user_ids is None else {"reach_out_user_ids": _normalise_reach_out_user_ids(payload.reach_out_user_ids)}
    page_id = f"custom-page-{uuid.uuid4().hex[:8]}"
    tools_json = json.dumps(payload.tools_config.model_dump())
    title_clean = payload.title.strip()
    filter_config = _normalise_filter_config(payload.filter_config) if payload.source_type == "sheet" else None
    sources: List[Dict[str, str]] = []
    database_config: Optional[Dict[str, Any]] = None
    if payload.source_type == "sheet":
        sources = _normalise_sources(
            [source.model_dump() for source in payload.sources],
            payload.sheet_url or "",
            payload.tab_name or "Sheet1",
        )
        if not sources:
            raise HTTPException(status_code=400, detail="At least one Google Sheet source is required")
        _validate_data_source(payload.data_source_id, payload.source_type, sources)
        primary = sources[0]
    else:
        _validate_data_source(payload.data_source_id, payload.source_type, sources)
        managed_columns = WORKFOLIO_COLUMNS if payload.data_source_id == "workfolio" else LISTING_COLUMNS if payload.data_source_id == "listing" else None
        database_config = None if payload.data_source_id == "dispatch" else _normalise_database_config(DatabaseConfig(columns=managed_columns) if managed_columns else payload.database_config)
        primary = {"sheet_url": "", "tab_name": ""}
        if payload.data_source_id == "workfolio":
            today = datetime.now(timezone.utc).date()
            fetch_workfolio_snapshot(today, today)
    sources_json = json.dumps(sources)

    with get_db(write=True) as conn:
        conn.execute(
            """
            INSERT INTO custom_pages (id, title, icon, template_type, data_source_id, source_type, sheet_url, tab_name, sources_json, filter_config, tools_config, workspace_config)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (page_id, title_clean, payload.icon or "TableProperties", payload.template_type, payload.data_source_id, payload.source_type, primary["sheet_url"], primary["tab_name"], sources_json, json.dumps(filter_config) if filter_config is not None else None, tools_json, json.dumps(workspace))
        )
        if database_config:
            conn.execute(
                """
                INSERT INTO custom_page_datasets
                    (id, page_id, name, columns_json, default_filters_json)
                VALUES (?, ?, ?, ?, ?)
                """,
                (
                    f"dataset-{uuid.uuid4().hex[:12]}", page_id, title_clean,
                    json.dumps(database_config["columns"]),
                    json.dumps(database_config["default_filters"]),
                ),
            )

    return {
        "id": page_id,
        "title": title_clean,
        "icon": payload.icon or "TableProperties",
        "template_type": payload.template_type,
        "data_source_id": payload.data_source_id,
        "source_type": payload.source_type,
        "sheet_url": primary["sheet_url"],
        "tab_name": primary["tab_name"],
        "sources": sources,
        "filter_config": filter_config,
        "database_config": database_config,
        "tools_config": payload.tools_config.model_dump(),
        "sidebar_section": None,
    }


@router.get("/connection-catalog")
def get_custom_page_connection_catalog(current_user: dict = Depends(require_section("custom_pages", need_edit=True))):
    from services.custom_page_providers import DASHBOARD_TABLE_SOURCES, connection_catalog

    catalog = connection_catalog()
    try:
        _enforce_workfolio_custom_page_access(current_user, "workfolio", "workfolio")
    except HTTPException as exc:
        if exc.status_code != 403:
            raise
        catalog["page_presets"] = [item for item in catalog["page_presets"] if item.get("template_type") != "workfolio"]
        catalog["data_sources"] = [item for item in catalog.get("data_sources", []) if item.get("id") != "workfolio"]
    allowed_ids: set[str] = set()
    allowed_providers = []
    for provider in catalog["providers"]:
        try:
            _enforce_provider_access(current_user, {"provider_id": provider["id"]})
        except HTTPException as exc:
            if exc.status_code == 403:
                continue
            raise
        allowed_ids.add(provider["id"])
        allowed_providers.append(provider)
    catalog["providers"] = allowed_providers
    is_ferzan_admin = current_user.get("role") == "admin" and str(current_user.get("email") or "").strip().lower() == "felyasof@thedressoutlet.com"
    for preset in catalog["page_presets"]:
        preset["providers"] = [provider_id for provider_id in preset["providers"] if provider_id in allowed_ids]
        preset["default_providers"] = [provider_id for provider_id in preset["default_providers"] if provider_id in allowed_ids]
        if preset.get("id") == "products_dashboard" and not is_ferzan_admin:
            protected = {"Cost", "Retail X", "Wholesale X"}
            preset["columns"] = [column for column in preset.get("columns", []) if column.get("name") not in protected]
    for source in catalog.get("data_sources", []):
        source["providers"] = [provider_id for provider_id in source.get("providers", []) if provider_id in allowed_ids]
        source["default_providers"] = [provider_id for provider_id in source.get("default_providers", []) if provider_id in allowed_ids]
        if source.get("id") == "products" and not is_ferzan_admin:
            protected = {"Cost", "Retail X", "Wholesale X"}
            source["columns"] = [column for column in source.get("columns", []) if column.get("name") not in protected]
    catalog["data_sources"] = [
        source for source in catalog.get("data_sources", [])
        if (source.get("providers") or source.get("id") not in DASHBOARD_TABLE_SOURCES)
        and source.get("id") not in {"order", "shipping"}
    ]
    return catalog


@router.get("/reach-out-users")
def get_custom_page_reach_out_users(
    current_user: dict = Depends(require_section("custom_pages", need_edit=True)),
):
    """Return the reusable active-user directory for template assignment."""
    with get_user_db() as conn:
        rows = conn.execute(
            "SELECT id, name, email FROM users_data "
            "WHERE COALESCE(is_active, 1) = 1 AND name IS NOT NULL AND TRIM(name) != '' "
            "ORDER BY name COLLATE NOCASE, id"
        ).fetchall()
    return {
        "users": [
            {"id": int(row["id"]), "name": str(row["name"]), "email": str(row["email"] or "")}
            for row in rows
        ]
    }


@router.put("/{page_id}")
def update_custom_page(page_id: str, payload: CreateCustomPageRequest, current_user: dict = Depends(get_current_user)):
    _enforce_workfolio_custom_page_access(current_user, payload.template_type, payload.data_source_id, need_edit=True)
    requested_audience = None if payload.reach_out_user_ids is None else _normalise_reach_out_user_ids(payload.reach_out_user_ids)
    title_clean = payload.title.strip()
    requested_filter_config = _normalise_filter_config(payload.filter_config) if payload.source_type == "sheet" else None
    sources: List[Dict[str, str]] = []
    database_config: Optional[Dict[str, Any]] = None
    if payload.source_type == "sheet":
        sources = _normalise_sources(
            [source.model_dump() for source in payload.sources],
            payload.sheet_url or "",
            payload.tab_name or "Sheet1",
        )
        if not sources:
            raise HTTPException(status_code=400, detail="At least one Google Sheet source is required")
        _validate_data_source(payload.data_source_id, payload.source_type, sources)
        primary = sources[0]
    else:
        _validate_data_source(payload.data_source_id, payload.source_type, sources)
        managed_columns = WORKFOLIO_COLUMNS if payload.data_source_id == "workfolio" else LISTING_COLUMNS if payload.data_source_id == "listing" else None
        database_config = None if payload.data_source_id == "dispatch" else _normalise_database_config(DatabaseConfig(columns=managed_columns) if managed_columns else payload.database_config)
        primary = {"sheet_url": "", "tab_name": ""}
    if payload.data_source_id == "workfolio":
        with get_db() as conn:
            previous_source = conn.execute(
                "SELECT data_source_id, template_type FROM custom_pages WHERE id = ?", (page_id,),
            ).fetchone()
        if previous_source and (previous_source["data_source_id"] or previous_source["template_type"]) != "workfolio":
            if not payload.confirm_source_change:
                raise HTTPException(status_code=409, detail="Confirm the custom-page data source change")
            today = datetime.now(timezone.utc).date()
            fetch_workfolio_snapshot(today, today)
    with get_db(write=True) as conn:
        existing_page = conn.execute(
            "SELECT source_type, data_source_id, template_type, filter_config, workspace_config FROM custom_pages WHERE id = ?", (page_id,)
        ).fetchone()
        if not existing_page:
            raise HTTPException(status_code=404, detail="Custom page not found")
        _enforce_workfolio_custom_page_access(
            current_user,
            existing_page["template_type"],
            existing_page["data_source_id"],
            need_edit=True,
            workspace_config=existing_page["workspace_config"],
        )
        source_type_changed = (existing_page["source_type"] or "sheet") != payload.source_type
        existing_data_source_id = str(existing_page["data_source_id"] or existing_page["template_type"] or "manual")
        data_source_changed = existing_data_source_id != payload.data_source_id
        source_changed = source_type_changed or data_source_changed
        if source_changed and not payload.confirm_source_change:
            raise HTTPException(status_code=409, detail="Confirm the custom-page data source change")
        workspace = _json_object(existing_page["workspace_config"], {})
        workspace = workspace if isinstance(workspace, dict) else {}
        if source_changed:
            workspace = {"reach_out_user_ids": workspace["reach_out_user_ids"]} if "reach_out_user_ids" in workspace else {}
        if requested_audience is not None:
            workspace["reach_out_user_ids"] = requested_audience
        if source_changed:
            # Source-bound records and automations cannot safely be reinterpreted
            # under a different registered source, even when both use the database.
            conn.execute("DELETE FROM custom_page_connections WHERE page_id = ?", (page_id,))
            conn.execute("DELETE FROM custom_page_row_content WHERE page_id = ?", (page_id,))
            conn.execute("DELETE FROM custom_page_order_work_state WHERE page_id = ?", (page_id,))
            conn.execute("DELETE FROM custom_page_row_freshness WHERE page_id = ?", (page_id,))
            conn.execute("DELETE FROM custom_page_column_metadata WHERE page_id = ?", (page_id,))
            conn.execute("DELETE FROM custom_page_datasets WHERE page_id = ?", (page_id,))
        filter_config = requested_filter_config
        if payload.source_type == "sheet" and payload.filter_config is None:
            existing_filter_config = _json_object(existing_page["filter_config"], None)
            filter_config = existing_filter_config if isinstance(existing_filter_config, dict) else None
        cursor = conn.execute(
            """
            UPDATE custom_pages
            SET title = ?, icon = ?, template_type = ?, data_source_id = ?, source_type = ?, sheet_url = ?, tab_name = ?, sources_json = ?, filter_config = ?,
                tools_config = ?, workspace_config = ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
            """,
            (
                title_clean,
                payload.icon or "TableProperties",
                payload.template_type,
                payload.data_source_id,
                payload.source_type,
                primary["sheet_url"],
                primary["tab_name"],
                json.dumps(sources),
                json.dumps(filter_config) if filter_config is not None else None,
                json.dumps(payload.tools_config.model_dump()),
                json.dumps(workspace),
                page_id,
            ),
        )
        if database_config:
            existing_dataset = conn.execute(
                """
                SELECT d.id, d.columns_json,
                       (SELECT COUNT(*) FROM custom_page_rows r WHERE r.dataset_id = d.id) AS row_count
                FROM custom_page_datasets d
                WHERE d.page_id = ?
                """,
                (page_id,),
            ).fetchone()
            if existing_dataset:
                if existing_dataset["row_count"]:
                    old_columns = _json_object(existing_dataset["columns_json"], [])
                    old_names = {str(column.get("name", "")) for column in old_columns if isinstance(column, dict)}
                    new_names = {str(column.get("name", "")) for column in database_config["columns"]}
                    removed_names = sorted(old_names - new_names)
                    if removed_names:
                        raise HTTPException(
                            status_code=400,
                            detail=f"Cannot remove or rename a column that contains stored data: {removed_names[0]}",
                        )
                conn.execute(
                    """
                    UPDATE custom_page_datasets
                    SET name = ?, columns_json = ?, default_filters_json = ?, updated_at = CURRENT_TIMESTAMP
                    WHERE page_id = ?
                    """,
                    (title_clean, json.dumps(database_config["columns"]), json.dumps(database_config["default_filters"]), page_id),
                )
            else:
                conn.execute(
                    """
                    INSERT INTO custom_page_datasets
                        (id, page_id, name, columns_json, default_filters_json)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (
                        f"dataset-{uuid.uuid4().hex[:12]}", page_id, title_clean,
                        json.dumps(database_config["columns"]), json.dumps(database_config["default_filters"]),
                    ),
                )
        else:
            conn.execute("DELETE FROM custom_page_datasets WHERE page_id = ?", (page_id,))
    return {
        "id": page_id,
        "title": title_clean,
        "icon": payload.icon or "TableProperties",
        "template_type": payload.template_type,
        "data_source_id": payload.data_source_id,
        "source_type": payload.source_type,
        "sheet_url": primary["sheet_url"],
        "tab_name": primary["tab_name"],
        "sources": sources,
        "filter_config": filter_config,
        "database_config": database_config,
        "tools_config": payload.tools_config.model_dump(),
    }


@router.delete("/{page_id}")
def delete_custom_page(page_id: str, current_user: dict = Depends(get_current_user)):
    # Authorization is read-only. Do it before opening the write transaction so
    # deletion holds SQLite's single writer slot for only the actual cascade.
    with get_db() as conn:
        existing_page = conn.execute(
            f"SELECT template_type, {_data_source_select(conn)}, workspace_config FROM custom_pages WHERE id = ?", (page_id,),
        ).fetchone()
    if not existing_page:
        raise HTTPException(status_code=404, detail="Custom page not found")
    _enforce_workfolio_custom_page_access(
        current_user, existing_page["template_type"], existing_page["data_source_id"],
        need_edit=True, workspace_config=existing_page["workspace_config"],
    )

    with get_db(write=True) as conn:
        # Recheck authorization-relevant fields under the write lock in case a
        # teammate changed the page after the fast read above.
        current_page = conn.execute(
            f"SELECT template_type, {_data_source_select(conn)}, workspace_config FROM custom_pages WHERE id = ?", (page_id,),
        ).fetchone()
        if not current_page:
            raise HTTPException(status_code=404, detail="Custom page not found")
        if tuple(current_page) != tuple(existing_page):
            _enforce_workfolio_custom_page_access(
                current_user, current_page["template_type"], current_page["data_source_id"],
                need_edit=True, workspace_config=current_page["workspace_config"],
            )
        cursor = conn.execute("DELETE FROM custom_pages WHERE id = ?", (page_id,))
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Custom page not found")

    return {"status": "success", "id": page_id}


@router.patch("/{page_id}/sidebar-placement")
def update_custom_page_sidebar_placement(
    page_id: str,
    payload: CustomPageSidebarPlacementRequest,
    current_user: dict = Depends(require_section("custom_pages", need_edit=True)),
):
    section = " ".join(str(payload.section or "").split()).strip() or None
    with get_db(write=True) as conn:
        cursor = conn.execute(
            "UPDATE custom_pages SET sidebar_section=?, updated_at=CURRENT_TIMESTAMP WHERE id=?",
            (section, page_id),
        )
    if not cursor.rowcount:
        raise HTTPException(status_code=404, detail="Custom page not found")
    return {"id": page_id, "sidebar_section": section}


def _get_database_dataset(conn: Any, page_id: str) -> tuple[Any, List[Dict[str, Any]]]:
    page = conn.execute(
        f"SELECT template_type, {_data_source_select(conn)} FROM custom_pages WHERE id = ?", (page_id,),
    ).fetchone()
    if page and (page["data_source_id"] or page["template_type"]) in {"workfolio", "shipping", "listing"}:
        raise HTTPException(status_code=409, detail="Imported source facts are read-only; use the source-specific review or work actions")
    dataset = conn.execute(
        """
        SELECT d.id, d.columns_json, d.default_filters_json
        FROM custom_page_datasets d
        JOIN custom_pages p ON p.id = d.page_id
        WHERE d.page_id = ? AND p.source_type = 'database'
        """,
        (page_id,),
    ).fetchone()
    if not dataset:
        raise HTTPException(status_code=404, detail="Database-backed custom page not found")
    columns = _json_object(dataset["columns_json"], [])
    if not isinstance(columns, list):
        raise HTTPException(status_code=500, detail="Database column configuration is invalid")
    return dataset, columns


@router.post("/{page_id}/columns")
def add_custom_page_column(
    page_id: str,
    payload: CustomPageColumnRequest,
    current_user: dict = Depends(get_current_user),
):
    name = payload.name.strip()
    if not name or name == "_row_id" or name.casefold() in {"source sheet", LAST_UPDATED_COLUMN.casefold()}:
        raise HTTPException(status_code=400, detail="Enter a valid column name")
    clean_options = list(dict.fromkeys(str(value).strip()[:200] for value in payload.options if str(value).strip()))[:100]
    initial_value = payload.initial_value.strip()
    if payload.column_type == "dropdown" and initial_value and initial_value not in clean_options:
        raise HTTPException(status_code=400, detail="The initial value must be one of the dropdown options")
    with get_db() as conn:
        page = conn.execute("SELECT source_type FROM custom_pages WHERE id = ?", (page_id,)).fetchone()
    if not page:
        raise HTTPException(status_code=404, detail="Custom page not found")
    if page["source_type"] == "database":
        with get_db(write=True) as conn:
            dataset, columns = _get_database_dataset(conn, page_id)
            if name.casefold() in {str(column.get("name", "")).casefold() for column in columns}:
                raise HTTPException(status_code=400, detail="A column with that name already exists")
            if len(columns) >= 250:
                raise HTTPException(status_code=400, detail="This custom page has reached its column limit")
            columns.append({
                "name": name,
                "type": payload.type,
                "ui_type": payload.column_type,
                "options": clean_options,
                "required": False,
                "filterable": False,
            })
            conn.execute(
                "UPDATE custom_page_datasets SET columns_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (json.dumps(columns), dataset["id"]),
            )
            if initial_value:
                existing_rows = conn.execute(
                    "SELECT id, data_json FROM custom_page_rows WHERE dataset_id = ?",
                    (dataset["id"],),
                ).fetchall()
                updates = []
                for row in existing_rows:
                    values = _json_object(row["data_json"], {})
                    if not isinstance(values, dict):
                        values = {}
                    values[name] = initial_value
                    updates.append((json.dumps(values), row["id"], dataset["id"]))
                if updates:
                    conn.executemany(
                        "UPDATE custom_page_rows SET data_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND dataset_id = ?",
                        updates,
                    )
        return {"ok": True, "source_type": "database", "column": columns[-1]}

    sources = _sheet_page_sources(page_id)
    if len(sources) > 1 and not payload.source_id:
        raise HTTPException(status_code=400, detail="Select a specific Sheet tab before adding a column")
    source = next((item for item in sources if item["id"] == payload.source_id), sources[0] if len(sources) == 1 else None)
    if not source:
        raise HTTPException(status_code=404, detail="Custom-page Sheet source not found")
    spreadsheet_id, _gid = _extract_spreadsheet_info(source["sheet_url"])
    if not spreadsheet_id:
        raise HTTPException(status_code=400, detail="Invalid Google Sheet URL")
    # Adding a header only needs the first row. Reading thousands of data rows here
    # made a simple column addition wait on a large Google Sheets request and retry.
    rows = read_sheet(spreadsheet_id, _quoted_sheet_range(source["tab_name"], "A1:ZZ1"))
    positions = _sheet_header_positions(rows[0] if rows else [])
    if name.casefold() in {header.casefold() for header in positions}:
        raise HTTPException(status_code=400, detail="A column with that name already exists")
    column_index = len(rows[0]) if rows else 0
    if column_index >= 702:
        raise HTTPException(status_code=400, detail="This worksheet has reached the supported column limit")
    properties = next((
        (sheet.get("properties") or {}) for sheet in get_spreadsheet_sheets_metadata(spreadsheet_id, force_refresh=True)
        if str((sheet.get("properties") or {}).get("title") or "") == source["tab_name"]
    ), None)
    if not properties:
        raise HTTPException(status_code=404, detail="The selected worksheet no longer exists")
    grid = properties.get("gridProperties") or {}
    column_count = int(grid.get("columnCount") or 0)
    if column_index >= column_count:
        batch_update(spreadsheet_id, [{"appendDimension": {
            "sheetId": properties.get("sheetId"), "dimension": "COLUMNS", "length": column_index - column_count + 1,
        }}])
    initial_row_count = 0
    if initial_value:
        # The first data column is the row anchor used by custom pages. Reading only
        # that column avoids downloading the whole worksheet to find its used rows.
        anchor_rows = read_sheet(spreadsheet_id, _quoted_sheet_range(source["tab_name"], "A2:A"))
        initial_row_count = len(anchor_rows)
    column_letter = _a1_column(column_index)
    column_values = [[name], *([[initial_value]] * initial_row_count)]
    write_sheet(
        spreadsheet_id,
        _quoted_sheet_range(source["tab_name"], f"{column_letter}1:{column_letter}{max(1, initial_row_count + 1)}"),
        column_values,
        value_input_option="RAW",
    )
    row_count = max(2, int(grid.get("rowCount") or 1000))
    cell_range = {"sheetId": properties.get("sheetId"), "startRowIndex": 1, "endRowIndex": row_count, "startColumnIndex": column_index, "endColumnIndex": column_index + 1}
    if payload.column_type == "date":
        batch_update(spreadsheet_id, [{"repeatCell": {"range": cell_range, "cell": {"userEnteredFormat": {"numberFormat": {"type": "DATE", "pattern": "yyyy-mm-dd"}}}, "fields": "userEnteredFormat.numberFormat"}}])
    elif payload.column_type == "boolean":
        batch_update(spreadsheet_id, [{"setDataValidation": {"range": cell_range, "rule": {"condition": {"type": "BOOLEAN"}, "strict": False, "showCustomUi": True}}}])
    elif payload.column_type == "dropdown" and clean_options:
        batch_update(spreadsheet_id, [{"setDataValidation": {"range": cell_range, "rule": {"condition": {"type": "ONE_OF_LIST", "values": [{"userEnteredValue": value} for value in clean_options]}, "strict": False, "showCustomUi": True}}}])
    _clear_custom_sheet_cache(spreadsheet_id, source["tab_name"])
    metadata = save_column_metadata(
        page_id,
        source["id"],
        name,
        data_type=payload.type,
        ui_type=payload.column_type,
        options=clean_options,
        db_factory=get_db,
    )
    return {"ok": True, "source_type": "sheet", "column": metadata, "source_id": source["id"]}


@router.patch("/{page_id}/columns/{column_name}")
def update_custom_page_column(
    page_id: str,
    column_name: str,
    payload: CustomPageColumnUpdateRequest,
    current_user: dict = Depends(get_current_user),
):
    old_name = column_name.strip()
    new_name = payload.name.strip()
    if not old_name or not new_name or new_name == "_row_id" or new_name.casefold() in {"source sheet", LAST_UPDATED_COLUMN.casefold()}:
        raise HTTPException(status_code=400, detail="Enter a valid column name")
    clean_options = list(dict.fromkeys(str(value).strip()[:200] for value in payload.options if str(value).strip()))[:100]
    with get_db() as conn:
        page = conn.execute("SELECT source_type FROM custom_pages WHERE id = ?", (page_id,)).fetchone()
    if not page:
        raise HTTPException(status_code=404, detail="Custom page not found")
    if page["source_type"] == "database":
        with get_db(write=True) as conn:
            dataset, columns = _get_database_dataset(conn, page_id)
            match = next((column for column in columns if str(column.get("name", "")).casefold() == old_name.casefold()), None)
            if not match:
                raise HTTPException(status_code=404, detail="Column not found")
            if new_name.casefold() != old_name.casefold() and any(str(column.get("name", "")).casefold() == new_name.casefold() for column in columns):
                raise HTTPException(status_code=400, detail="A column with that name already exists")
            stored_name = str(match.get("name") or old_name)
            match.update({"name": new_name, "type": payload.type, "ui_type": payload.column_type, "options": clean_options, "required": payload.required, "filterable": payload.filterable})
            defaults = _json_object(dataset["default_filters_json"], {})
            if isinstance(defaults, dict) and stored_name in defaults and stored_name != new_name:
                defaults[new_name] = defaults.pop(stored_name)
            conn.execute("UPDATE custom_page_datasets SET columns_json=?, default_filters_json=?, updated_at=CURRENT_TIMESTAMP WHERE id=?", (json.dumps(columns), json.dumps(defaults), dataset["id"]))
            conn.execute("UPDATE custom_pages SET updated_at=CURRENT_TIMESTAMP WHERE id=?", (page_id,))
            updates = []
            for row in conn.execute("SELECT id, data_json FROM custom_page_rows WHERE dataset_id=?", (dataset["id"],)).fetchall():
                values = _json_object(row["data_json"], {})
                if isinstance(values, dict) and stored_name in values and stored_name != new_name:
                    values[new_name] = values.pop(stored_name)
                    updates.append((json.dumps(values), row["id"]))
            if updates:
                conn.executemany("UPDATE custom_page_rows SET data_json=?, updated_at=CURRENT_TIMESTAMP WHERE id=?", updates)
        return {"ok": True, "source_type": "database", "old_name": stored_name, "column": match}

    sources = _sheet_page_sources(page_id)
    if len(sources) > 1 and not payload.source_id:
        raise HTTPException(status_code=400, detail="Select a specific Sheet tab before configuring a column")
    source = next((item for item in sources if item["id"] == payload.source_id), sources[0] if len(sources) == 1 else None)
    if not source:
        raise HTTPException(status_code=404, detail="Custom-page Sheet source not found")
    spreadsheet_id, _gid = _extract_spreadsheet_info(source["sheet_url"])
    if not spreadsheet_id:
        raise HTTPException(status_code=400, detail="Invalid Google Sheet URL")
    rows = read_sheet(spreadsheet_id, _quoted_sheet_range(source["tab_name"], "A1:ZZ1"))
    headers = [str(value).strip() for value in (rows[0] if rows else [])]
    column_index = next((index for index, header in enumerate(headers) if header.casefold() == old_name.casefold()), None)
    if column_index is None:
        raise HTTPException(status_code=404, detail="Column not found")
    if new_name.casefold() != old_name.casefold() and any(header.casefold() == new_name.casefold() for header in headers):
        raise HTTPException(status_code=400, detail="A column with that name already exists")
    column_letter = _a1_column(column_index)
    write_sheet(spreadsheet_id, _quoted_sheet_range(source["tab_name"], f"{column_letter}1"), [[new_name]], value_input_option="RAW")
    properties = next(((sheet.get("properties") or {}) for sheet in get_spreadsheet_sheets_metadata(spreadsheet_id, force_refresh=True) if str((sheet.get("properties") or {}).get("title") or "") == source["tab_name"]), None)
    if properties:
        row_count = max(2, int((properties.get("gridProperties") or {}).get("rowCount") or 1000))
        cell_range = {"sheetId": properties.get("sheetId"), "startRowIndex": 1, "endRowIndex": row_count, "startColumnIndex": column_index, "endColumnIndex": column_index + 1}
        if payload.column_type == "date":
            batch_update(spreadsheet_id, [{"repeatCell": {"range": cell_range, "cell": {"userEnteredFormat": {"numberFormat": {"type": "DATE", "pattern": "yyyy-mm-dd"}}}, "fields": "userEnteredFormat.numberFormat"}}])
        elif payload.column_type == "boolean":
            batch_update(spreadsheet_id, [{"setDataValidation": {"range": cell_range, "rule": {"condition": {"type": "BOOLEAN"}, "strict": False, "showCustomUi": True}}}])
        elif payload.column_type == "dropdown" and clean_options:
            batch_update(spreadsheet_id, [{"setDataValidation": {"range": cell_range, "rule": {"condition": {"type": "ONE_OF_LIST", "values": [{"userEnteredValue": value} for value in clean_options]}, "strict": False, "showCustomUi": True}}}])
        else:
            batch_update(spreadsheet_id, [{"setDataValidation": {"range": cell_range, "rule": None}}])
    _clear_custom_sheet_cache(spreadsheet_id, source["tab_name"])
    metadata = save_column_metadata(
        page_id,
        source["id"],
        new_name,
        old_name=headers[column_index],
        data_type=payload.type,
        ui_type=payload.column_type,
        options=clean_options,
        db_factory=get_db,
    )
    with get_db(write=True) as conn:
        conn.execute("UPDATE custom_pages SET updated_at=CURRENT_TIMESTAMP WHERE id=?", (page_id,))
    return {"ok": True, "source_type": "sheet", "old_name": headers[column_index], "column": {**metadata, "required": payload.required, "filterable": payload.filterable}, "source_id": source["id"]}


def _update_database_dropdown_option(page_id: str, column_name: str, option_value: str, *, remove: bool) -> Dict[str, Any]:
    name = column_name.strip()
    value = option_value.strip()
    if not name or not value:
        raise HTTPException(status_code=400, detail="Enter a valid dropdown value")
    with get_db(write=True) as conn:
        dataset, columns = _get_database_dataset(conn, page_id)
        column = next((item for item in columns if str(item.get("name", "")).casefold() == name.casefold()), None)
        if not column:
            raise HTTPException(status_code=404, detail="Column not found")
        if column.get("ui_type") != "dropdown":
            raise HTTPException(status_code=400, detail="Values can only be managed for dropdown columns")
        options = [str(item).strip() for item in column.get("options", []) if str(item).strip()]
        if remove:
            options = [item for item in options if item.casefold() != value.casefold()]
        elif not any(item.casefold() == value.casefold() for item in options):
            if len(options) >= 100:
                raise HTTPException(status_code=400, detail="This dropdown has reached its value limit")
            options.append(value)
        column["options"] = options
        conn.execute(
            "UPDATE custom_page_datasets SET columns_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (json.dumps(columns), dataset["id"]),
        )
    return {"ok": True, "column": str(column.get("name") or name), "value": value, "options": options}


@router.post("/{page_id}/columns/{column_name}/options")
def add_custom_page_column_option(
    page_id: str,
    column_name: str,
    payload: CustomPageColumnOptionRequest,
    current_user: dict = Depends(get_current_user),
):
    return _update_database_dropdown_option(page_id, column_name, payload.value, remove=False)


@router.delete("/{page_id}/columns/{column_name}/options/{option_value}")
def delete_custom_page_column_option(
    page_id: str,
    column_name: str,
    option_value: str,
    current_user: dict = Depends(get_current_user),
):
    return _update_database_dropdown_option(page_id, column_name, option_value, remove=True)


@router.post("/{page_id}/columns/{column_name}/clear")
def clear_custom_page_column_values(
    page_id: str,
    column_name: str,
    source_id: Optional[str] = Query(default=None, max_length=100),
    current_user: dict = Depends(get_current_user),
):
    name = column_name.strip()
    if not name or name == "_row_id" or name.casefold() in {"source sheet", LAST_UPDATED_COLUMN.casefold()}:
        raise HTTPException(status_code=400, detail="This column cannot be reset")
    with get_db() as conn:
        page = conn.execute("SELECT source_type FROM custom_pages WHERE id = ?", (page_id,)).fetchone()
    if not page:
        raise HTTPException(status_code=404, detail="Custom page not found")

    if page["source_type"] == "database":
        cleared = 0
        with get_db(write=True) as conn:
            dataset, columns = _get_database_dataset(conn, page_id)
            match = next((column for column in columns if str(column.get("name", "")).casefold() == name.casefold()), None)
            if not match:
                raise HTTPException(status_code=404, detail="Column not found")
            stored_name = str(match.get("name") or name)
            for row in conn.execute("SELECT id, data_json FROM custom_page_rows WHERE dataset_id = ?", (dataset["id"],)).fetchall():
                values = _json_object(row["data_json"], {})
                if isinstance(values, dict) and values.get(stored_name) not in (None, ""):
                    values[stored_name] = ""
                    conn.execute("UPDATE custom_page_rows SET data_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (json.dumps(values), row["id"]))
                    cleared += 1
        return {"ok": True, "source_type": "database", "column": stored_name, "cleared": cleared}

    sources = _sheet_page_sources(page_id)
    if len(sources) > 1 and not source_id:
        raise HTTPException(status_code=400, detail="Select a specific Sheet tab before resetting a column")
    source = next((item for item in sources if item["id"] == source_id), sources[0] if len(sources) == 1 else None)
    if not source:
        raise HTTPException(status_code=404, detail="Custom-page Sheet source not found")
    spreadsheet_id, _gid = _extract_spreadsheet_info(source["sheet_url"])
    if not spreadsheet_id:
        raise HTTPException(status_code=400, detail="Invalid Google Sheet URL")
    rows = read_sheet(spreadsheet_id, _quoted_sheet_range(source["tab_name"], "A1:ZZ1"))
    headers = [str(value).strip() for value in (rows[0] if rows else [])]
    column_index = next((index for index, header in enumerate(headers) if header.casefold() == name.casefold()), None)
    if column_index is None:
        raise HTTPException(status_code=404, detail="Column not found")
    properties = next(((sheet.get("properties") or {}) for sheet in get_spreadsheet_sheets_metadata(spreadsheet_id, force_refresh=True) if str((sheet.get("properties") or {}).get("title") or "") == source["tab_name"]), None)
    if not properties:
        raise HTTPException(status_code=404, detail="The selected worksheet no longer exists")
    row_count = max(2, int((properties.get("gridProperties") or {}).get("rowCount") or 2))
    batch_update(spreadsheet_id, [{"updateCells": {
        "range": {"sheetId": properties.get("sheetId"), "startRowIndex": 1, "endRowIndex": row_count, "startColumnIndex": column_index, "endColumnIndex": column_index + 1},
        "fields": "userEnteredValue",
    }}])
    _clear_custom_sheet_cache(spreadsheet_id, source["tab_name"])
    return {"ok": True, "source_type": "sheet", "column": headers[column_index], "source_id": source["id"], "cleared": max(0, row_count - 1)}


@router.post("/{page_id}/columns/{column_name}/apply")
def apply_custom_page_column_value(
    page_id: str,
    column_name: str,
    payload: CustomPageColumnApplyRequest,
    source_id: Optional[str] = Query(default=None, max_length=100),
    current_user: dict = Depends(get_current_user),
):
    name = column_name.strip()
    value = payload.value.strip()
    if not name or name == "_row_id" or name.casefold() in {"source sheet", LAST_UPDATED_COLUMN.casefold()}:
        raise HTTPException(status_code=400, detail="This column cannot be updated")
    if not value:
        raise HTTPException(status_code=400, detail="Choose a value to apply")
    with get_db() as conn:
        page = conn.execute("SELECT source_type FROM custom_pages WHERE id = ?", (page_id,)).fetchone()
    if not page:
        raise HTTPException(status_code=404, detail="Custom page not found")

    if page["source_type"] == "database":
        with get_db(write=True) as conn:
            dataset, columns = _get_database_dataset(conn, page_id)
            match = next((column for column in columns if str(column.get("name", "")).casefold() == name.casefold()), None)
            if not match:
                raise HTTPException(status_code=404, detail="Column not found")
            options = [str(option) for option in match.get("options", [])]
            if match.get("ui_type") == "dropdown" and value not in options:
                raise HTTPException(status_code=400, detail="Choose a saved dropdown option")
            stored_name = str(match.get("name") or name)
            updated = 0
            for row in conn.execute("SELECT id, data_json FROM custom_page_rows WHERE dataset_id = ?", (dataset["id"],)).fetchall():
                values = _json_object(row["data_json"], {})
                if not isinstance(values, dict):
                    values = {}
                if values.get(stored_name) == value:
                    continue
                values[stored_name] = value
                conn.execute("UPDATE custom_page_rows SET data_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (json.dumps(values), row["id"]))
                updated += 1
        return {"ok": True, "source_type": "database", "column": stored_name, "value": value, "updated": updated}

    sources = _sheet_page_sources(page_id)
    if len(sources) > 1 and not source_id:
        raise HTTPException(status_code=400, detail="Select a specific Sheet tab before applying a column value")
    source = next((item for item in sources if item["id"] == source_id), sources[0] if len(sources) == 1 else None)
    if not source:
        raise HTTPException(status_code=404, detail="Custom-page Sheet source not found")
    spreadsheet_id, _gid = _extract_spreadsheet_info(source["sheet_url"])
    if not spreadsheet_id:
        raise HTTPException(status_code=400, detail="Invalid Google Sheet URL")
    rows = read_sheet(spreadsheet_id, _quoted_sheet_range(source["tab_name"], "A1:ZZ1"))
    headers = [str(item).strip() for item in (rows[0] if rows else [])]
    column_index = next((index for index, header in enumerate(headers) if header.casefold() == name.casefold()), None)
    if column_index is None:
        raise HTTPException(status_code=404, detail="Column not found")
    anchor_rows = read_sheet(spreadsheet_id, _quoted_sheet_range(source["tab_name"], "A2:A"))
    updated = len(anchor_rows)
    if updated:
        column_letter = _a1_column(column_index)
        write_sheet(
            spreadsheet_id,
            _quoted_sheet_range(source["tab_name"], f"{column_letter}2:{column_letter}{updated + 1}"),
            [[value]] * updated,
            value_input_option="RAW",
        )
    _clear_custom_sheet_cache(spreadsheet_id, source["tab_name"])
    return {"ok": True, "source_type": "sheet", "column": headers[column_index], "source_id": source["id"], "value": value, "updated": updated}


@router.delete("/{page_id}/columns/{column_name}")
def delete_custom_page_column(
    page_id: str,
    column_name: str,
    source_id: Optional[str] = Query(default=None, max_length=100),
    current_user: dict = Depends(get_current_user),
):
    name = column_name.strip()
    if not name or name == "_row_id" or name.casefold() in {"source sheet", LAST_UPDATED_COLUMN.casefold()}:
        raise HTTPException(status_code=400, detail="This column cannot be deleted")
    with get_db() as conn:
        page = conn.execute("SELECT source_type FROM custom_pages WHERE id = ?", (page_id,)).fetchone()
    if not page:
        raise HTTPException(status_code=404, detail="Custom page not found")

    if page["source_type"] == "database":
        with get_db(write=True) as conn:
            dataset, columns = _get_database_dataset(conn, page_id)
            match = next((column for column in columns if str(column.get("name", "")).casefold() == name.casefold()), None)
            if not match:
                return {"ok": True, "source_type": "database", "column": name, "already_deleted": True}
            stored_name = str(match.get("name", name))
            next_columns = [column for column in columns if column is not match]
            defaults = _json_object(dataset["default_filters_json"], {})
            if isinstance(defaults, dict):
                defaults.pop(stored_name, None)
            conn.execute(
                "UPDATE custom_page_datasets SET columns_json = ?, default_filters_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (json.dumps(next_columns), json.dumps(defaults), dataset["id"]),
            )
            row_updates = []
            for row in conn.execute("SELECT id, data_json FROM custom_page_rows WHERE dataset_id = ?", (dataset["id"],)).fetchall():
                values = _json_object(row["data_json"], {})
                if isinstance(values, dict) and stored_name in values:
                    values.pop(stored_name, None)
                    row_updates.append((json.dumps(values), row["id"]))
            if row_updates:
                conn.executemany("UPDATE custom_page_rows SET data_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", row_updates)
        return {"ok": True, "source_type": "database", "column": stored_name}

    sources = _sheet_page_sources(page_id)
    if len(sources) > 1 and not source_id:
        raise HTTPException(status_code=400, detail="Select a specific Sheet tab before deleting a column")
    source = next((item for item in sources if item["id"] == source_id), sources[0] if len(sources) == 1 else None)
    if not source:
        raise HTTPException(status_code=404, detail="Custom-page Sheet source not found")
    spreadsheet_id, _gid = _extract_spreadsheet_info(source["sheet_url"])
    if not spreadsheet_id:
        raise HTTPException(status_code=400, detail="Invalid Google Sheet URL")
    rows = read_sheet(spreadsheet_id, _quoted_sheet_range(source["tab_name"], "A1:ZZ1"))
    headers = [str(value).strip() for value in (rows[0] if rows else [])]
    column_index = next((index for index, header in enumerate(headers) if header.casefold() == name.casefold()), None)
    if column_index is None:
        delete_column_metadata(page_id, source["id"], name, db_factory=get_db)
        return {"ok": True, "source_type": "sheet", "column": name, "source_id": source["id"], "already_deleted": True}
    properties = next(((sheet.get("properties") or {}) for sheet in get_spreadsheet_sheets_metadata(spreadsheet_id, force_refresh=True) if str((sheet.get("properties") or {}).get("title") or "") == source["tab_name"]), None)
    if not properties:
        raise HTTPException(status_code=404, detail="The selected worksheet no longer exists")
    batch_update(spreadsheet_id, [{"deleteDimension": {"range": {"sheetId": properties.get("sheetId"), "dimension": "COLUMNS", "startIndex": column_index, "endIndex": column_index + 1}}}])
    _clear_custom_sheet_cache(spreadsheet_id, source["tab_name"])
    delete_column_metadata(page_id, source["id"], headers[column_index], db_factory=get_db)
    return {"ok": True, "source_type": "sheet", "column": headers[column_index], "source_id": source["id"]}


@router.put("/{page_id}/sheet/cells")
def update_custom_page_sheet_cells(
    page_id: str,
    payload: SheetCellsUpdateRequest,
    current_user: dict = Depends(get_current_user),
):
    sources = _sheet_page_sources(page_id)
    sources_by_id = {source["id"]: source for source in sources}
    prepared: List[tuple[str, str, str, str]] = []
    headers_by_source: Dict[str, Dict[str, int]] = {}
    for update in payload.updates:
        source_id, separator, raw_row = update.row_id.rpartition(":")
        source = sources_by_id.get(source_id) if separator else None
        if not source:
            raise HTTPException(status_code=400, detail="The source Sheet for an edited row could not be identified")
        try:
            source_row = int(raw_row)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Invalid Google Sheet row") from exc
        if source_row < 2 or source_row > 100000:
            raise HTTPException(status_code=400, detail="Invalid Google Sheet row")
        spreadsheet_id, _gid = _extract_spreadsheet_info(source["sheet_url"])
        if not spreadsheet_id:
            raise HTTPException(status_code=400, detail="Invalid Google Sheet URL")
        if source_id not in headers_by_source:
            header_rows = read_sheet(spreadsheet_id, _quoted_sheet_range(source["tab_name"], "A1:ZZ1"))
            headers_by_source[source_id] = _sheet_header_positions(header_rows[0] if header_rows else [])
        column_index = headers_by_source[source_id].get(update.column)
        if column_index is None:
            raise HTTPException(status_code=400, detail=f"Column no longer exists: {update.column}")
        cell_range = _quoted_sheet_range(source["tab_name"], f"{_a1_column(column_index)}{source_row}")
        prepared.append((spreadsheet_id, source["tab_name"], cell_range, update.value))

    grouped: Dict[str, List[Dict[str, Any]]] = {}
    touched_tabs: set[tuple[str, str]] = set()
    for spreadsheet_id, tab_name, cell_range, value in prepared:
        grouped.setdefault(spreadsheet_id, []).append({"range": cell_range, "majorDimension": "ROWS", "values": [[value]]})
        touched_tabs.add((spreadsheet_id, tab_name))
    for spreadsheet_id, updates in grouped.items():
        batch_write_cells(spreadsheet_id, updates, value_input_option="RAW")
    for spreadsheet_id, tab_name in touched_tabs:
        _clear_custom_sheet_cache(spreadsheet_id, tab_name)
    return {"ok": True, "updated": len(prepared)}


@router.post("/{page_id}/tag-catalog/initialize")
def initialize_custom_page_tag_catalog(
    page_id: str,
    source_id: Optional[str] = Query(default=None, max_length=100),
    current_user: dict = Depends(require_section("custom_pages", need_edit=True)),
):
    return _initialise_page_tag_catalog(page_id, source_id)


def _tag_catalog_sheet_url(spreadsheet_id: str, tab_name: str, sheets: Optional[List[Dict[str, Any]]] = None) -> str:
    """Link to the actual tag worksheet, never the workbook's default tab."""
    if sheets is None:
        sheets = get_spreadsheet_sheets_metadata(spreadsheet_id)
    properties = next((
        item.get("properties") or {} for item in sheets
        if str((item.get("properties") or {}).get("title") or "").casefold() == tab_name.casefold()
    ), {})
    sheet_id = properties.get("sheetId")
    return f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit#gid={sheet_id}" if sheet_id is not None else ""


@router.get("/{page_id}/tag-catalog")
def get_custom_page_tag_catalog(
    page_id: str,
    source_id: Optional[str] = Query(default=None, max_length=100),
    record_key: Optional[str] = Query(default=None, max_length=250),
    record_name: Optional[str] = Query(default=None, max_length=200),
    current_user: dict = Depends(get_current_user),
):
    source, spreadsheet_id = _tag_catalog_source(page_id, source_id, record_key or "", record_name or "")
    if source.get("purpose") == "klaviyo_sheet":
        _headers, _rows, record, tag_header, available = _klaviyo_sheet_tag_state(source, record_key or "", record_name or "")
        selected = []
        if tag_header:
            selected = [tag.strip() for tag in re.split(r"[,;|\n]+", str(record.get(tag_header, ""))) if tag.strip()]
        return {
            "exists": bool(tag_header),
            "tab_name": source["tab_name"],
            "sheet_url": _tag_catalog_sheet_url(spreadsheet_id, source["tab_name"]),
            "source_id": source["id"],
            "categories": [{"name": "Tags", "tags": available}],
            "selected_tags": list(dict.fromkeys(selected)),
            "record_exists": True,
        }
    tab_name = _tag_catalog_target_tab_name(page_id, source)
    dedicated_catalog = True
    # Opening the Tags tab is a read path. Reuse the five-minute metadata cache;
    # write paths refresh it after adding or changing a worksheet.
    sheets = get_spreadsheet_sheets_metadata(spreadsheet_id)
    sheet = next((item for item in sheets if str((item.get("properties") or {}).get("title") or "").casefold() == tab_name.casefold()), None)
    if not sheet and check_section_access(current_user, "custom_pages", need_edit=True):
        # Editors materialise the page-owned worksheet on first access. New
        # panels also call the initialise endpoint during creation; this path
        # repairs older panels created before that behaviour existed.
        _initialise_page_tag_catalog(page_id, source_id)
        sheets = get_spreadsheet_sheets_metadata(spreadsheet_id, force_refresh=True)
        sheet = next((item for item in sheets if str((item.get("properties") or {}).get("title") or "").casefold() == tab_name.casefold()), None)
    if not sheet:
        legacy_sheet = next((item for item in sheets if str((item.get("properties") or {}).get("title") or "").casefold() == _LEGACY_TAG_CATALOG_TAB.casefold()), None)
        categories: List[Dict[str, Any]] = _default_tag_catalog(page_id)
        if legacy_sheet:
            legacy_name = str((legacy_sheet.get("properties") or {}).get("title") or _LEGACY_TAG_CATALOG_TAB)
            legacy_values = read_sheet(spreadsheet_id, _quoted_sheet_range(legacy_name, "A1:ZZ"))
            categories = _legacy_tag_catalog_from_values(legacy_values or []) or categories
        return {
            "exists": False,
            "tab_name": tab_name,
            "sheet_url": "",
            "source_id": source["id"],
            "categories": categories,
            "selected_tags": [],
            "record_exists": False,
        }
    tab_name = str((sheet.get("properties") or {}).get("title") or tab_name)
    values = read_sheet(spreadsheet_id, _quoted_sheet_range(tab_name, "A1:ZZ"))
    categories, records = _tag_matrix_from_values(values or [])
    categories, records = _migrate_audit_tag_catalog(source, categories, records)
    if dedicated_catalog and not categories:
        categories = _legacy_tag_catalog_from_values(values or [])
    record = next((item for item in records if record_key and item["key"] == record_key), None)
    if not record and record_name:
        name_matches = [item for item in records if item["name"].casefold() == record_name.strip().casefold()]
        record = name_matches[0] if len(name_matches) == 1 else None
    selected_tags: List[str] = []
    seen_tags: set[str] = set()
    if record:
        for category in categories:
            for tag in record["assignments"].get(category["name"], []):
                if tag.casefold() not in seen_tags:
                    seen_tags.add(tag.casefold())
                    selected_tags.append(tag)
    return {
        "exists": True,
        "tab_name": tab_name,
        "sheet_url": _tag_catalog_sheet_url(spreadsheet_id, tab_name, sheets),
        "source_id": source["id"],
        "categories": categories,
        "selected_tags": selected_tags,
        "record_exists": record is not None,
    }


@router.put("/{page_id}/tag-catalog")
def save_custom_page_tag_catalog(
    page_id: str,
    payload: TagCatalogRequest,
    source_id: Optional[str] = Query(default=None, max_length=100),
    current_user: dict = Depends(require_section("custom_pages", need_edit=True)),
):
    source, spreadsheet_id = _tag_catalog_source(page_id, source_id, payload.record_key, payload.record_name)
    categories = _normalise_tag_catalog(payload.categories)
    record_name = payload.record_name.strip()
    if not record_name:
        raise HTTPException(status_code=400, detail="Record name is required")
    if source.get("purpose") == "klaviyo_sheet":
        headers, _rows, record, tag_header, _available = _klaviyo_sheet_tag_state(source, payload.record_key, record_name)
        if not tag_header:
            tag_header = "Tags"
            column_index = len(headers)
            properties = next((
                (sheet.get("properties") or {}) for sheet in get_spreadsheet_sheets_metadata(spreadsheet_id, force_refresh=True)
                if str((sheet.get("properties") or {}).get("title") or "").casefold() == source["tab_name"].casefold()
            ), None)
            if not properties:
                raise HTTPException(status_code=404, detail="The attached Klaviyo worksheet no longer exists")
            column_count = int((properties.get("gridProperties") or {}).get("columnCount") or 0)
            if column_index >= column_count:
                batch_update(spreadsheet_id, [{"appendDimension": {
                    "sheetId": properties.get("sheetId"), "dimension": "COLUMNS", "length": column_index - column_count + 1,
                }}])
            write_sheet(
                spreadsheet_id,
                _quoted_sheet_range(source["tab_name"], f"{_a1_column(column_index)}1"),
                [[tag_header]],
                value_input_option="RAW",
            )
        else:
            column_index = headers.index(tag_header)
        source_row = int(str(record.get("_row_id") or "0"))
        if source_row < 2:
            raise HTTPException(status_code=400, detail="The attached Klaviyo Sheet row is invalid")
        selected_tags = list(dict.fromkeys(str(tag).strip()[:200] for tag in payload.selected_tags if str(tag).strip()))
        write_sheet(
            spreadsheet_id,
            _quoted_sheet_range(source["tab_name"], f"{_a1_column(column_index)}{source_row}"),
            [[", ".join(selected_tags)]],
            value_input_option="RAW",
        )
        _clear_custom_sheet_cache(spreadsheet_id, source["tab_name"])
        return {
            "ok": True,
            "exists": True,
            "record_exists": True,
            "tab_name": source["tab_name"],
            "sheet_url": _tag_catalog_sheet_url(spreadsheet_id, source["tab_name"]),
            "source_id": source["id"],
            "categories": categories or [{"name": "Tags", "tags": selected_tags}],
            "selected_tags": selected_tags,
        }
    tab_name = _tag_catalog_target_tab_name(page_id, source)
    dedicated_catalog = True
    sheets = get_spreadsheet_sheets_metadata(spreadsheet_id, force_refresh=True)
    sheet = next((item for item in sheets if str((item.get("properties") or {}).get("title") or "").casefold() == tab_name.casefold()), None)
    legacy_sheet = next((item for item in sheets if str((item.get("properties") or {}).get("title") or "").casefold() == _LEGACY_TAG_CATALOG_TAB.casefold()), None)
    existing_values: List[List[Any]] = []
    existing_categories: List[Dict[str, Any]] = []
    records: List[Dict[str, Any]] = []
    if sheet:
        existing_title = str((sheet.get("properties") or {}).get("title") or tab_name)
        existing_values = read_sheet(spreadsheet_id, _quoted_sheet_range(existing_title, "A1:ZZ")) or []
        existing_categories, records = _tag_matrix_from_values(existing_values)
        existing_categories, records = _migrate_audit_tag_catalog(source, existing_categories, records)
        if dedicated_catalog and not existing_categories:
            existing_categories = _legacy_tag_catalog_from_values(existing_values)
    if not sheet:
        add_sheet_tab(spreadsheet_id, tab_name)
        sheets = get_spreadsheet_sheets_metadata(spreadsheet_id, force_refresh=True)
        sheet = next((item for item in sheets if str((item.get("properties") or {}).get("title") or "").casefold() == tab_name.casefold()), None)
    properties = (sheet or {}).get("properties") or {}
    sheet_id = properties.get("sheetId")
    if sheet_id is None:
        raise HTTPException(status_code=502, detail="The template tag worksheet could not be created")
    tab_name = str(properties.get("title") or tab_name)

    previous_names = [str(name).strip() for name in payload.previous_category_names]
    renamed_sources: Dict[str, str] = {}
    if len(previous_names) == len(categories):
        for index, category in enumerate(categories):
            if previous_names[index]:
                renamed_sources[category["name"].casefold()] = previous_names[index]
    allowed_by_category = {
        category["name"].casefold(): {tag.casefold() for tag in category["tags"]}
        for category in categories
    }
    next_records: List[Dict[str, Any]] = []
    for record in records:
        if record["key"] == payload.record_key or (not record["key"] and record["name"].casefold() == record_name.casefold()):
            continue
        assignments: Dict[str, List[str]] = {}
        for category in categories:
            source_name = category["name"]
            if source_name not in record["assignments"]:
                source_name = renamed_sources.get(category["name"].casefold(), source_name)
            assignments[category["name"]] = [
                tag for tag in record["assignments"].get(source_name, [])
                if tag.casefold() in allowed_by_category[category["name"].casefold()]
            ]
        next_records.append({"name": record["name"], "key": record["key"], "assignments": assignments})

    selected_keys = {str(tag).strip()[:200].casefold() for tag in payload.selected_tags if str(tag).strip()}
    current_assignments = {
        category["name"]: [tag for tag in category["tags"] if tag.casefold() in selected_keys]
        for category in categories
    }
    next_records.append({"name": record_name, "key": payload.record_key, "assignments": current_assignments})

    tab_name = _write_tag_catalog_worksheet(
        spreadsheet_id,
        tab_name,
        categories,
        next_records,
        existing_values=existing_values,
    )
    return {
        "ok": True,
        "exists": True,
        "tab_name": tab_name,
        "source_id": source["id"],
        "categories": categories,
        "selected_tags": [tag for category in categories for tag in category["tags"] if tag.casefold() in selected_keys],
        "sheet_url": _tag_catalog_sheet_url(spreadsheet_id, tab_name, sheets),
        "record_exists": True,
    }


@router.post("/{page_id}/rows")
def create_custom_page_row(
    page_id: str,
    payload: CustomPageRowRequest,
    current_user: dict = Depends(get_current_user),
):
    row_id = f"row-{uuid.uuid4().hex[:16]}"
    with get_db(write=True) as conn:
        dataset, columns = _get_database_dataset(conn, page_id)
        values = _validate_row_values(columns, payload.values)
        conn.execute(
            "INSERT INTO custom_page_rows (id, dataset_id, data_json, created_by) VALUES (?, ?, ?, ?)",
            (row_id, dataset["id"], json.dumps(values), current_user.get("id")),
        )
    return {"id": row_id, "values": values}


@router.post("/{page_id}/rows/bulk")
def save_custom_page_rows_bulk(
    page_id: str,
    payload: BulkRowsRequest,
    current_user: dict = Depends(get_current_user),
):
    if not payload.rows:
        raise HTTPException(status_code=400, detail="At least one row is required")
    if len(payload.rows) > 1000:
        raise HTTPException(status_code=400, detail="A single inline save is limited to 1,000 rows")
    submitted_ids = [item.id for item in payload.rows if item.id]
    if len(submitted_ids) != len(set(submitted_ids)):
        raise HTTPException(status_code=400, detail="The same row was submitted more than once")

    with get_db(write=True) as conn:
        dataset, columns = _get_database_dataset(conn, page_id)
        existing_rows = conn.execute(
            "SELECT id, data_json FROM custom_page_rows WHERE dataset_id = ?", (dataset["id"],)
        ).fetchall()
        existing_by_id = {row["id"]: row for row in existing_rows}
        missing_ids = [row_id for row_id in submitted_ids if row_id not in existing_by_id]
        if missing_ids:
            raise HTTPException(status_code=404, detail=f"Custom-page row not found: {missing_ids[0]}")

        validated = [(item, _validate_row_values(columns, item.values)) for item in payload.rows]
        canonical_values = {
            json.dumps(_json_object(row["data_json"], {}), sort_keys=True, separators=(",", ":"))
            for row in existing_rows if row["id"] not in submitted_ids
        }
        created_ids: List[str] = []
        updated_ids: List[str] = []
        skipped = 0
        for item, values in validated:
            canonical = json.dumps(values, sort_keys=True, separators=(",", ":"))
            if item.id:
                conn.execute(
                    "UPDATE custom_page_rows SET data_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND dataset_id = ?",
                    (json.dumps(values), item.id, dataset["id"]),
                )
                updated_ids.append(item.id)
                canonical_values.add(canonical)
                continue
            if payload.skip_duplicates and canonical in canonical_values:
                skipped += 1
                continue
            row_id = f"row-{uuid.uuid4().hex[:16]}"
            conn.execute(
                "INSERT INTO custom_page_rows (id, dataset_id, data_json, created_by) VALUES (?, ?, ?, ?)",
                (row_id, dataset["id"], json.dumps(values), current_user.get("id")),
            )
            created_ids.append(row_id)
            canonical_values.add(canonical)
    return {
        "created": len(created_ids),
        "updated": len(updated_ids),
        "skipped": skipped,
        "created_ids": created_ids,
        "updated_ids": updated_ids,
    }


@router.put("/{page_id}/rows/{row_id}")
def update_custom_page_row(
    page_id: str,
    row_id: str,
    payload: CustomPageRowRequest,
    current_user: dict = Depends(get_current_user),
):
    with get_db(write=True) as conn:
        dataset, columns = _get_database_dataset(conn, page_id)
        values = _validate_row_values(columns, payload.values)
        cursor = conn.execute(
            """
            UPDATE custom_page_rows
            SET data_json = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND dataset_id = ?
            """,
            (json.dumps(values), row_id, dataset["id"]),
        )
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Custom-page row not found")
    return {"id": row_id, "values": values}


@router.delete("/{page_id}/rows/{row_id}")
def delete_custom_page_row(
    page_id: str,
    row_id: str,
    current_user: dict = Depends(get_current_user),
):
    with get_db(write=True) as conn:
        dataset, _columns = _get_database_dataset(conn, page_id)
        cursor = conn.execute(
            "DELETE FROM custom_page_rows WHERE id = ? AND dataset_id = ?",
            (row_id, dataset["id"]),
        )
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Custom-page row not found")
    return {"status": "success", "id": row_id}


@router.post("/{page_id}/rows/delete-bulk")
@router.delete("/{page_id}/rows")
def delete_custom_page_rows_bulk(
    page_id: str,
    payload: BulkDeleteRowsRequest,
    current_user: dict = Depends(get_current_user),
):
    if not payload.row_ids:
        raise HTTPException(status_code=400, detail="At least one row id is required")
    row_ids = list(dict.fromkeys(str(r_id).strip() for r_id in payload.row_ids if str(r_id).strip()))
    if not row_ids:
        raise HTTPException(status_code=400, detail="At least one row id is required")
    with get_db(write=True) as conn:
        dataset, _columns = _get_database_dataset(conn, page_id)
        placeholders = ",".join("?" for _ in row_ids)
        cursor = conn.execute(
            f"DELETE FROM custom_page_rows WHERE dataset_id = ? AND id IN ({placeholders})",
            (dataset["id"], *row_ids),
        )
    return {"status": "success", "deleted_count": cursor.rowcount}


@router.post("/{page_id}/import-sheet")
def import_sheet_into_custom_page(
    page_id: str,
    payload: ImportSheetRequest,
    current_user: dict = Depends(get_current_user),
):
    with get_db() as conn:
        _dataset, columns = _get_database_dataset(conn, page_id)

    source = {
        "sheet_url": payload.sheet_url.strip(),
        "tab_name": payload.tab_name.strip(),
        "label": payload.tab_name.strip(),
    }
    spreadsheet_id, _gid = _extract_spreadsheet_info(source["sheet_url"])
    if not spreadsheet_id:
        raise HTTPException(status_code=400, detail="Invalid Google Sheet URL")
    headers, source_rows = _load_sheet_source(source, force_refresh=True)
    if not headers:
        raise HTTPException(status_code=502, detail="Could not read the selected Google Sheet tab")
    if len(source_rows) > 10000:
        raise HTTPException(status_code=400, detail="A single import is limited to 10,000 rows")

    header_lookup = {header.strip().casefold(): header for header in headers}
    column_mapping = {
        str(column["name"]): header_lookup.get(str(column["name"]).strip().casefold())
        for column in columns
    }
    missing_required = [
        str(column["name"]) for column in columns
        if column.get("required") and not column_mapping.get(str(column["name"]))
    ]
    if missing_required:
        raise HTTPException(
            status_code=400,
            detail=f"Required database column is missing from the Sheet: {missing_required[0]}",
        )

    validated_rows: List[Dict[str, str]] = []
    for index, source_row in enumerate(source_rows, start=2):
        raw_values = {
            name: source_row.get(sheet_header, "") if sheet_header else ""
            for name, sheet_header in column_mapping.items()
        }
        if not any(str(value).strip() for value in raw_values.values()):
            continue
        try:
            validated_rows.append(_validate_row_values(columns, raw_values))
        except HTTPException as exc:
            raise HTTPException(status_code=400, detail=f"Sheet row {index}: {exc.detail}") from exc

    imported = 0
    skipped = 0
    with get_db(write=True) as conn:
        dataset, current_columns = _get_database_dataset(conn, page_id)
        if current_columns != columns:
            raise HTTPException(status_code=409, detail="Page columns changed during import; please retry")
        existing_rows = conn.execute(
            "SELECT data_json FROM custom_page_rows WHERE dataset_id = ?", (dataset["id"],)
        ).fetchall()
        existing_values = {
            json.dumps(_json_object(row["data_json"], {}), sort_keys=True, separators=(",", ":"))
            for row in existing_rows
        }
        for values in validated_rows:
            canonical = json.dumps(values, sort_keys=True, separators=(",", ":"))
            if payload.skip_duplicates and canonical in existing_values:
                skipped += 1
                continue
            conn.execute(
                "INSERT INTO custom_page_rows (id, dataset_id, data_json, created_by) VALUES (?, ?, ?, ?)",
                (f"row-{uuid.uuid4().hex[:16]}", dataset["id"], json.dumps(values), current_user.get("id")),
            )
            existing_values.add(canonical)
            imported += 1
    return {
        "imported": imported,
        "skipped": skipped,
        "total_sheet_rows": len(source_rows),
        "matched_columns": [name for name, header in column_mapping.items() if header],
    }


def _inventory_record_tools_access(page_id: str, user: dict, *, edit: bool = False):
    """Keep shared record tools behind the native Inventory permissions."""
    with get_db() as conn:
        page = conn.execute(f"SELECT {_data_source_select(conn)} FROM custom_pages WHERE id=?", (page_id,)).fetchone()
    if page and page["data_source_id"] == "inventory":
        for section in ("custom_pages", "products"):
            if not check_section_access(user, section, need_edit=edit):
                raise HTTPException(403, "Inventory record tools require Products and Custom Pages access")


@router.get("/{page_id}/workspace")
def get_custom_page_workspace(page_id: str, current_user: dict = Depends(get_current_user)):
    _inventory_record_tools_access(page_id, current_user)
    with get_db() as conn:
        row = conn.execute(f"SELECT workspace_config, template_type, {_data_source_select(conn)} FROM custom_pages WHERE id = ?", (page_id,)).fetchone()
        if row:
            _enforce_workfolio_custom_page_access(current_user, row["template_type"], row["data_source_id"])
        dataset = conn.execute(
            "SELECT columns_json FROM custom_page_datasets WHERE page_id = ? ORDER BY created_at LIMIT 1",
            (page_id,),
        ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Custom page not found")
    config = _json_object(row["workspace_config"], {})
    data_source_id = str(row["data_source_id"] or row["template_type"] or "manual")
    template_type = str(row["template_type"] or "custom")
    # An older renderer normalized managed tabs using the visual template.
    # With a cross-template page this could persist Ads/SOP tab IDs and discard
    # most real source columns (for example Products + Ads retained only Views
    # and Status). Detect only those unmistakable foreign built-in signatures
    # and rebuild Overview from the stored dataset schema. User-created tabs
    # without these signatures remain untouched.
    if data_source_id != template_type and isinstance(config, dict) and dataset:
        saved_tabs = config.get("product_tabs") if isinstance(config.get("product_tabs"), list) else []
        saved_tab_ids = {
            str(tab.get("id") or "")
            for tab in saved_tabs
            if isinstance(tab, dict)
        }
        foreign_ads_tabs = template_type == "ads" and bool(saved_tab_ids & {"conversions", "order-tracking"})
        foreign_sop_tabs = template_type == "sop" and any(
            tab_id == "all_departments"
            or tab_id.startswith(("dept_", "new_overview_", "main_"))
            for tab_id in saved_tab_ids
        )
        if foreign_ads_tabs or foreign_sop_tabs:
            raw_columns = _json_object(dataset["columns_json"], [])
            can_view_protected_product_values = (
                current_user.get("role") == "admin"
                and str(current_user.get("email") or "").strip().lower() == "felyasof@thedressoutlet.com"
            )
            protected_product_columns = set() if can_view_protected_product_values else {"Cost", "Retail X", "Wholesale X"}
            source_columns = [
                str(column.get("name") or "").strip()
                for column in raw_columns
                if isinstance(column, dict)
                and str(column.get("name") or "").strip()
                and not str(column.get("name") or "").startswith("_")
                and (data_source_id != "products" or str(column.get("name") or "").strip() not in protected_product_columns)
            ]
            shared_key = {
                "products": "Style Number",
                "klaviyo": "Message",
                "sop": "Task",
                "audit": "ID",
                "order": "Order #",
                "shipping": "Order Number",
            }.get(data_source_id)
            assigned_columns = [column for column in source_columns if column != shared_key]
            visible_columns = [*([shared_key] if shared_key in source_columns else []), *assigned_columns]
            dashboard = config.get("dashboard") if isinstance(config.get("dashboard"), dict) else {}
            config = {
                **config,
                "product_tabs": [{"id": "overview", "label": "Overview", "columns": assigned_columns}],
                "dashboard": {
                    **dashboard,
                    "visible_columns_by_tab": {"overview": visible_columns},
                    "pinned_columns_by_tab": {
                        "overview": [column for column in (shared_key, "Image") if column and column in source_columns][:2],
                    },
                    "tab_labels": {**(dashboard.get("tab_labels") if isinstance(dashboard.get("tab_labels"), dict) else {}), "overview": "Overview"},
                },
                "cross_template_schema_version": 1,
            }
    # Products pages created before Days of Inventory existed need the new
    # provider field in their existing Overview assignment. Apply this once;
    # subsequent user customization remains authoritative.
    if (row["data_source_id"] or row["template_type"]) == "products" and isinstance(config, dict) and not config.get("products_schema_version"):
        saved_tabs = config.get("product_tabs") if isinstance(config.get("product_tabs"), list) else []
        upgraded_tabs = []
        for index, tab in enumerate(saved_tabs):
            if not isinstance(tab, dict) or index > 0:
                upgraded_tabs.append(tab)
                continue
            columns = [str(column) for column in tab.get("columns") or []]
            upgraded_tabs.append({**tab, "columns": [*columns, *([] if "Days of Inventory" in columns else ["Days of Inventory"])]})
        dashboard = config.get("dashboard") if isinstance(config.get("dashboard"), dict) else {}
        visible_by_tab = dashboard.get("visible_columns_by_tab") if isinstance(dashboard.get("visible_columns_by_tab"), dict) else {}
        if upgraded_tabs:
            first_tab_id = str(upgraded_tabs[0].get("id") or "overview")
            visible = [str(column) for column in visible_by_tab.get(first_tab_id) or []]
            visible_by_tab = {**visible_by_tab, first_tab_id: [*visible, *([] if "Days of Inventory" in visible else ["Days of Inventory"])]}
        config = {
            **config,
            "product_tabs": upgraded_tabs,
            "dashboard": {**dashboard, "visible_columns_by_tab": visible_by_tab},
            "products_schema_version": 2,
        }
    # SOP pages created by the first preset used four generic placeholder tabs.
    # Present the canonical source tabs to those pages too, while retaining any
    # genuinely user-created tabs. New pages already receive this list at build
    # time from the same shared preset constant.
    if (row["data_source_id"] or row["template_type"]) == "sop" and isinstance(config, dict):
        from services.custom_page_providers import SOP_DEFAULT_TABS

        saved_tabs = config.get("product_tabs") if isinstance(config.get("product_tabs"), list) else []
        legacy_new_overview = next((tab for tab in saved_tabs if isinstance(tab, dict) and str(tab.get("id") or "") == "new_overview"), None)
        legacy_main = next((tab for tab in saved_tabs if isinstance(tab, dict) and str(tab.get("id") or "") == "main"), None)
        canonical_ids = {tab["id"] for tab in SOP_DEFAULT_TABS}
        canonical_tabs = {tab["id"]: tab for tab in SOP_DEFAULT_TABS}
        legacy_ids = {"overview", "new-overview", "new_overview", "main", "connection-sheet"}
        # The custom SOP page directly exposes the tabs that lived inside the
        # original Overview. Its old outer page-navigation tabs are not data
        # views and must never be rendered as managed table tabs.
        saved_tabs = [
            tab for tab in saved_tabs
            if isinstance(tab, dict) and str(tab.get("id") or "") not in legacy_ids
        ]
        if not canonical_ids.issubset({str(tab.get("id") or "") for tab in saved_tabs if isinstance(tab, dict)}):
            custom_tabs = [
                tab for tab in saved_tabs
                if isinstance(tab, dict) and str(tab.get("id") or "") not in legacy_ids | canonical_ids
            ]
            replacement_tabs = []
            for tab in SOP_DEFAULT_TABS:
                if legacy_new_overview and tab["id"].startswith("new_overview_"):
                    replacement_tabs.append({**tab, "columns": list(legacy_new_overview.get("columns") or tab["columns"])})
                elif legacy_main and tab["id"].startswith("main_"):
                    replacement_tabs.append({**tab, "columns": list(legacy_main.get("columns") or tab["columns"])})
                else:
                    replacement_tabs.append(tab)
            dashboard = config.get("dashboard") if isinstance(config.get("dashboard"), dict) else {}
            hidden_tabs = [str(tab_id) for tab_id in dashboard.get("hidden_tabs") or []]
            if "new_overview" in hidden_tabs:
                hidden_tabs = [tab_id for tab_id in hidden_tabs if tab_id != "new_overview"]
                hidden_tabs.extend(["new_overview_retail", "new_overview_wholesale"])
                dashboard = {**dashboard, "hidden_tabs": list(dict.fromkeys(hidden_tabs))}
            if "main" in hidden_tabs:
                hidden_tabs = [tab_id for tab_id in hidden_tabs if tab_id != "main"]
                hidden_tabs.extend(tab["id"] for tab in SOP_DEFAULT_TABS if tab["id"].startswith("main_"))
                dashboard = {**dashboard, "hidden_tabs": list(dict.fromkeys(hidden_tabs))}
            config = {**config, "product_tabs": [*replacement_tabs, *custom_tabs], "dashboard": dashboard, "sop_hierarchy_version": 2}
        else:
            # Upgrade only untouched legacy defaults. A user-customized column
            # assignment is preserved exactly, while old generic SOP tabs gain
            # the complete source-specific defaults introduced by the provider.
            legacy_columns = [
                "Task", "Level", "Department", "Description", "Owner", "Doer", "Spot Checker",
                "Frequency", "Length", "Recommended Next Step", "Today", "Priority", "Status",
            ]
            upgraded_tabs = []
            for saved_tab in saved_tabs:
                tab_id = str(saved_tab.get("id") or "") if isinstance(saved_tab, dict) else ""
                if isinstance(saved_tab, dict) and saved_tab.get("columns") == legacy_columns and tab_id in canonical_tabs:
                    upgraded_tabs.append({**saved_tab, "columns": canonical_tabs[tab_id]["columns"]})
                else:
                    upgraded_tabs.append(saved_tab)
            # A former shared-tab save path treated columns as exclusive and
            # consequently emptied most SOP tabs after the first one. Detect
            # that specific multi-tab signature and restore only the damaged
            # built-in tabs from the canonical source schema.
            dashboard = config.get("dashboard") if isinstance(config.get("dashboard"), dict) else {}
            visible_by_tab = dashboard.get("visible_columns_by_tab") if isinstance(dashboard.get("visible_columns_by_tab"), dict) else {}
            damaged_ids: set[str] = set()
            for saved_tab in upgraded_tabs:
                if not isinstance(saved_tab, dict):
                    continue
                tab_id = str(saved_tab.get("id") or "")
                if tab_id not in canonical_tabs:
                    continue
                assigned = [str(column) for column in saved_tab.get("columns") or [] if str(column) != "Task"]
                visible = [str(column) for column in visible_by_tab.get(tab_id, []) if str(column) != "Task"] if tab_id in visible_by_tab else None
                if not assigned or visible == []:
                    damaged_ids.add(tab_id)
            # New SOP Quick Setup pages intentionally allow every optional
            # column to be hidden. Only apply this repair to legacy workspaces
            # that predate the parent/child SOP hierarchy marker.
            if not config.get("sop_hierarchy_version") and len(damaged_ids) >= 2:
                upgraded_tabs = [
                    {**saved_tab, "columns": canonical_tabs[str(saved_tab.get("id"))]["columns"]}
                    if isinstance(saved_tab, dict) and str(saved_tab.get("id") or "") in damaged_ids
                    else saved_tab
                    for saved_tab in upgraded_tabs
                ]
                repaired_visible = {
                    **visible_by_tab,
                    **{tab_id: canonical_tabs[tab_id]["columns"] for tab_id in damaged_ids},
                }
                dashboard = {**dashboard, "visible_columns_by_tab": repaired_visible}
            config = {**config, "product_tabs": upgraded_tabs, "dashboard": dashboard}
        # Normalize legacy virtual-parent visibility even when all canonical
        # children were already saved (for example after a partial rollout).
        dashboard = config.get("dashboard") if isinstance(config.get("dashboard"), dict) else {}
        hidden_tabs = [str(tab_id) for tab_id in dashboard.get("hidden_tabs") or []]
        if "new_overview" in hidden_tabs:
            hidden_tabs = [tab_id for tab_id in hidden_tabs if tab_id != "new_overview"]
            hidden_tabs.extend(["new_overview_retail", "new_overview_wholesale"])
        if "main" in hidden_tabs:
            hidden_tabs = [tab_id for tab_id in hidden_tabs if tab_id != "main"]
            hidden_tabs.extend(tab["id"] for tab in SOP_DEFAULT_TABS if tab["id"].startswith("main_"))
        config = {
            **config,
            "dashboard": {**dashboard, "hidden_tabs": list(dict.fromkeys(hidden_tabs))},
            "sop_hierarchy_version": 2,
        }
    return {"config": config if isinstance(config, dict) else {}}


@router.put("/{page_id}/workspace")
def save_custom_page_workspace(page_id: str, payload: CustomPageWorkspaceRequest, current_user: dict = Depends(get_current_user)):
    _inventory_record_tools_access(page_id, current_user, edit=True)
    config = dict(payload.config)
    if "reach_out_user_ids" in config:
        config["reach_out_user_ids"] = _normalise_reach_out_user_ids(config["reach_out_user_ids"])
    with get_db(write=True) as conn:
        existing_page = conn.execute(
            f"SELECT template_type, {_data_source_select(conn)}, workspace_config FROM custom_pages WHERE id = ?", (page_id,),
        ).fetchone()
        if existing_page:
            _enforce_workfolio_custom_page_access(
                current_user, existing_page["template_type"], existing_page["data_source_id"],
                need_edit=True, workspace_config=existing_page["workspace_config"],
            )
            existing_config = _json_object(existing_page["workspace_config"], {})
            if payload.merge and isinstance(existing_config, dict):
                if "column_overrides" in config and isinstance(config["column_overrides"], dict):
                    overrides = dict(existing_config.get("column_overrides") or {})
                    for column, patch in config["column_overrides"].items():
                        if isinstance(patch, dict):
                            item = {**(overrides.get(column) or {}), **patch}
                            overrides[column] = {key: value for key, value in item.items() if value is not None}
                    config["column_overrides"] = overrides
                config = {**existing_config, **config}
            if "reach_out_user_ids" not in config and isinstance(existing_config, dict) and "reach_out_user_ids" in existing_config:
                config["reach_out_user_ids"] = existing_config["reach_out_user_ids"]
        encoded = json.dumps(config, ensure_ascii=False, separators=(",", ":"))
        if len(encoded.encode("utf-8")) > 100_000:
            raise HTTPException(status_code=413, detail="Custom page workspace is too large")
        # Keep the page record (navigation) and customization title in sync.
        dashboard = config.get("dashboard")
        general = dashboard.get("general") if isinstance(dashboard, dict) else None
        requested_dashboard = payload.config.get("dashboard")
        requested_general = requested_dashboard.get("general") if isinstance(requested_dashboard, dict) else None
        if isinstance(requested_general, dict) and "display_name" in requested_general:
            title = str(requested_general.get("display_name") or "").strip()
            if not title or len(title) > 100:
                raise HTTPException(status_code=422, detail="Enter a page title of 1?100 characters")
            general["display_name"] = title
            encoded = json.dumps(config, ensure_ascii=False, separators=(",", ":"))
            cursor = conn.execute(
                "UPDATE custom_pages SET workspace_config = ?, title = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (encoded, title, page_id),
            )
        else:
            cursor = conn.execute(
                "UPDATE custom_pages SET workspace_config = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (encoded, page_id),
            )
    if not cursor.rowcount:
        raise HTTPException(status_code=404, detail="Custom page not found")
    return {"config": config}


@router.get("/{page_id}/ads-hierarchy")
def get_custom_page_ads_hierarchy(
    page_id: str,
    row_id: str = Query(..., min_length=1, max_length=250),
    current_user: dict = Depends(require_section("custom_pages")),
):
    from services.ads.meta_ads_service import get_meta_gallery

    with get_db() as conn:
        page = conn.execute(f"SELECT {_data_source_select(conn)} FROM custom_pages WHERE id=?", (page_id,)).fetchone()
        if not page:
            raise HTTPException(404, "Custom page not found")
        if page["data_source_id"] != "ads":
            raise HTTPException(400, "Campaign details require an Ads data source")
        dataset, _ = _get_database_dataset(conn, page_id)
        record = conn.execute("SELECT data_json FROM custom_page_rows WHERE dataset_id=? AND id=?", (dataset["id"], row_id)).fetchone()
        if not record:
            raise HTTPException(404, "Campaign record not found")
        connections = conn.execute("SELECT config_json FROM custom_page_connections WHERE page_id=? AND enabled=1", (page_id,)).fetchall()
    values = _json_object(record["data_json"], {})
    campaign_id = str(values.get("Campaign ID") or "").strip()
    if not campaign_id or values.get("_Ads Record Type") not in (None, "", "ads"):
        raise HTTPException(400, "Select a campaign record")
    configs = [_json_object(item["config_json"], {}) for item in connections]
    config = next((item for item in configs if item.get("provider_id") == "meta_ads.campaigns"),
                  next((item for item in configs if item.get("provider_id") == "meta_ads.creatives"), {}))
    if not config:
        raise HTTPException(409, "Enable a Meta Ads connection to load campaign details")
    _enforce_provider_access(current_user, {"provider_id": "meta_ads.campaigns"})
    try:
        days = max(1, min(int(config.get("days") or 30), 365))
    except (TypeError, ValueError):
        days = 30
    try:
        end = date.fromisoformat(str(values.get("Synced At") or "")[:10])
    except ValueError:
        end = datetime.now(timezone.utc).date()
    start = end - timedelta(days=days - 1)
    try:
        gallery = get_meta_gallery(start.isoformat(), end.isoformat())
    except Exception as exc:
        raise HTTPException(502, "Meta campaign details could not be loaded. Try again.") from exc
    fields = {"id", "name", "campaign_id", "campaign_name", "adset_id", "adset_name", "effective_status",
              "spend", "impressions", "reach", "clicks", "purchases", "purchase_value", "video_views",
              "thumbnail_url", "image_url", "video_url", "thumbnail_source", "landing_page_url", "placements",
              "add_to_cart", "view_content", "demographics"}
    ads = []
    for ad in gallery.get("ads", []):
        if str(ad.get("campaign_id") or "") == campaign_id:
            post = ad.get("post_engagement") or {}
            ads.append({**{key: value for key, value in ad.items() if key in fields},
                        "post_engagement": {key: post[key] for key in ("likes", "shares", "permission_denied") if key in post}})
    return {"start": start.isoformat(), "end": end.isoformat(),
            "ads": ads}


@router.get("/{page_id}/row-content")
def get_custom_page_row_content(
    page_id: str,
    source_key: str = Query(..., min_length=1, max_length=240),
    row_id: str = Query(..., min_length=1, max_length=250),
    current_user: dict = Depends(get_current_user),
):
    _inventory_record_tools_access(page_id, current_user)
    with get_db() as conn:
        if not conn.execute("SELECT 1 FROM custom_pages WHERE id = ?", (page_id,)).fetchone():
            raise HTTPException(status_code=404, detail="Custom page not found")
        rows = conn.execute(
            "SELECT content_id, content_kind, value_json, updated_at FROM custom_page_row_content WHERE page_id=? AND source_key=? AND row_id=?",
            (page_id, source_key, row_id),
        ).fetchall()
    return {"items": {row["content_id"]: {"kind": row["content_kind"], "value": _json_object(row["value_json"], {}), "updated_at": row["updated_at"]} for row in rows}}


@router.put("/{page_id}/row-content")
def save_custom_page_row_content(page_id: str, payload: CustomPageRowContentRequest, current_user: dict = Depends(get_current_user)):
    _inventory_record_tools_access(page_id, current_user, edit=True)
    encoded = json.dumps(payload.value, ensure_ascii=False, separators=(",", ":"))
    if len(encoded.encode("utf-8")) > 250_000:
        raise HTTPException(status_code=413, detail="Row content is too large")
    with get_db(write=True) as conn:
        if not conn.execute("SELECT 1 FROM custom_pages WHERE id = ?", (page_id,)).fetchone():
            raise HTTPException(status_code=404, detail="Custom page not found")
        conn.execute(
            """INSERT INTO custom_page_row_content
               (page_id, source_key, row_id, content_id, content_kind, value_json, updated_by)
               VALUES (?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(page_id, source_key, row_id, content_id) DO UPDATE SET
                 content_kind=excluded.content_kind, value_json=excluded.value_json,
                 updated_by=excluded.updated_by, updated_at=CURRENT_TIMESTAMP""",
            (page_id, payload.source_key, payload.row_id, payload.content_id, payload.content_kind, encoded, current_user.get("id")),
        )
    return {"ok": True, "content_id": payload.content_id}


@router.put("/{page_id}/order-work-state/{record_key}")
def save_order_work_state(
    page_id: str,
    record_key: str,
    payload: OrderWorkStateRequest,
    current_user: dict = Depends(require_section("custom_pages", need_edit=True)),
):
    """Persist team-owned Order workflow fields separately from source status."""
    if not re.fullmatch(r"order-[a-f0-9]{24}(?:-\d+)?", record_key):
        raise HTTPException(status_code=400, detail="Invalid Order record key")
    with get_db() as conn:
        page = conn.execute(
            f"SELECT template_type, {_data_source_select(conn)}, sheet_url, tab_name, sources_json FROM custom_pages WHERE id=?", (page_id,),
        ).fetchone()
    if not page:
        raise HTTPException(status_code=404, detail="Custom page not found")
    if (page["data_source_id"] or page["template_type"]) != "order":
        raise HTTPException(status_code=400, detail="Order work state is available only on Order Management pages")
    page_sources = _normalise_sources(page["sources_json"], page["sheet_url"] or "", page["tab_name"] or "Sheet1")
    if payload.source_tab not in {source["tab_name"] for source in page_sources}:
        raise HTTPException(status_code=400, detail="Invalid Order source tab")
    assignee_name = ""
    if payload.assignee_id is not None:
        with get_user_db() as user_conn:
            user = user_conn.execute(
                """SELECT name FROM users_data WHERE id=? AND COALESCE(is_active, 1)=1
                     AND name IS NOT NULL AND TRIM(name) != ''""",
                (payload.assignee_id,),
            ).fetchone()
        if not user:
            raise HTTPException(status_code=400, detail="Assignee is not an active user")
        assignee_name = str(user["name"])
    notes = payload.notes.strip()
    with get_db(write=True) as conn:
        conn.execute(
            """INSERT INTO custom_page_order_work_state
               (page_id, record_key, source_tab, order_number, sku, group_name,
                work_status, assignee_id, notes, source_status_snapshot, updated_by)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(page_id, record_key) DO UPDATE SET
                 source_tab=excluded.source_tab, order_number=excluded.order_number,
                 sku=excluded.sku, group_name=excluded.group_name,
                 work_status=excluded.work_status, assignee_id=excluded.assignee_id,
                 notes=excluded.notes, source_status_snapshot=excluded.source_status_snapshot,
                 updated_by=excluded.updated_by, updated_at=CURRENT_TIMESTAMP""",
            (
                page_id, record_key, payload.source_tab, payload.order_number.strip(),
                payload.sku.strip(), payload.group_name.strip(), payload.work_status,
                payload.assignee_id, notes, payload.source_status.strip(), current_user.get("id"),
            ),
        )
        saved = conn.execute(
            """SELECT work_status, assignee_id, notes, source_status_snapshot, updated_at
                 FROM custom_page_order_work_state WHERE page_id=? AND record_key=?""",
            (page_id, record_key),
        ).fetchone()
    return {
        "ok": True,
        "record_key": record_key,
        "work_status": saved["work_status"],
        "assignee_id": saved["assignee_id"],
        "assignee": assignee_name,
        "notes": saved["notes"],
        "source_status_snapshot": saved["source_status_snapshot"],
        "updated_at": saved["updated_at"],
    }


@router.get("/{page_id}/data")
def get_custom_page_data(
    page_id: str,
    background_tasks: BackgroundTasks,
    source_id: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=500),
    sort_col: Optional[str] = Query(None),
    sort_dir: Optional[str] = Query("asc"),
    filters: Optional[str] = Query(None),
    date_from: Optional[date] = Query(None),
    date_to: Optional[date] = Query(None),
    product_store: Optional[str] = Query(None),
    analytics_window: int = Query(30),
    refresh: bool = Query(False),
    current_user: dict = Depends(get_current_user)
):
    if analytics_window not in {7, 14, 30, 60, 90, 365}:
        raise HTTPException(status_code=422, detail="analytics_window must be one of: 7, 14, 30, 60, 90, 365")
    if date_from and date_to and date_from > date_to:
        raise HTTPException(status_code=422, detail="date_from cannot be after date_to")
    normalized_product_store = (product_store or "all").strip().lower()
    if normalized_product_store not in {"all", "tdo", "wdo", "kos", "im", "faire", "faire_im"}:
        raise HTTPException(status_code=422, detail="Unknown product store")

    database_rows_are_paged = False
    database_total_rows: Optional[int] = None
    database_page_eff = page
    with get_db() as conn:
        row = conn.execute(
            "SELECT id, title, icon, template_type, data_source_id, source_type, sheet_url, tab_name, sources_json, filter_config, tools_config, workspace_config, updated_at FROM custom_pages WHERE id = ?",
            (page_id,)
        ).fetchone()
        if row:
            _enforce_workfolio_custom_page_access(current_user, row["template_type"], row["data_source_id"])
        dataset = None
        database_rows = []
        row_columns = {str(info[1]) for info in conn.execute("PRAGMA table_info(custom_page_rows)").fetchall()}
        row_updated_select = "updated_at" if "updated_at" in row_columns else "created_at AS updated_at"
        if row and row["source_type"] == "database" and (row["data_source_id"] or row["template_type"]) not in {"workfolio", "shipping", "listing"}:
            dataset = conn.execute(
                "SELECT id, name, columns_json, default_filters_json FROM custom_page_datasets WHERE page_id = ?",
                (page_id,),
            ).fetchone()
            if dataset:
                filter_text = (filters or "").strip()
                early_filters = _json_object(filter_text, {}) if filter_text else {}
                ads_record_type = ""
                if (row["data_source_id"] or row["template_type"]) == "ads" and isinstance(early_filters, dict):
                    ads_record_type = str(early_filters.get("_Ads Record Type") or "").strip()
                remaining_filters = {
                    key: value for key, value in early_filters.items()
                    if key != "_Ads Record Type" and str(value).strip()
                } if isinstance(early_filters, dict) else {}
                has_requested_filters = bool(remaining_filters)
                saved_defaults = _json_object(dataset["default_filters_json"], {})
                defaults_apply = filters is None and (
                    bool(saved_defaults) or (row["data_source_id"] or row["template_type"]) == "products"
                )
                database_rows_are_paged = (
                    row["template_type"] not in ("inventory_update", "inventory")
                    and (row["data_source_id"] or row["template_type"]) not in ("inventory_update", "inventory")
                    and not (search or "").strip()
                    and not sort_col
                    and not has_requested_filters
                    and not defaults_apply
                    and not date_from
                    and not date_to
                    and normalized_product_store == "all"
                )
                scope_sql = " AND json_extract(data_json, '$.\"_Ads Record Type\"') = ?" if ads_record_type else ""
                scope_params: tuple[Any, ...] = (ads_record_type,) if ads_record_type else ()
                if database_rows_are_paged:
                    database_total_rows = int(conn.execute(
                        f"SELECT COUNT(*) FROM custom_page_rows WHERE dataset_id = ?{scope_sql}",
                        (dataset["id"], *scope_params),
                    ).fetchone()[0])
                    total_database_pages = max(1, (database_total_rows + limit - 1) // limit)
                    database_page_eff = min(max(1, page), total_database_pages)
                    database_rows = conn.execute(
                        f"""SELECT id, data_json, {row_updated_select} FROM custom_page_rows
                           WHERE dataset_id = ?{scope_sql} ORDER BY created_at ASC, id ASC
                           LIMIT ? OFFSET ?""",
                        (dataset["id"], *scope_params, limit, (database_page_eff - 1) * limit),
                    ).fetchall()
                else:
                    database_rows = conn.execute(
                        f"SELECT id, data_json, {row_updated_select} FROM custom_page_rows WHERE dataset_id = ?{scope_sql} ORDER BY created_at ASC, id ASC",
                        (dataset["id"], *scope_params),
                    ).fetchall()

    if not row:
        raise HTTPException(status_code=404, detail="Custom page not found")

    template_type = str(row["template_type"] or "collection")
    data_source_id = str(row["data_source_id"] or template_type or "manual")
    source_features = data_source_capabilities(data_source_id)
    workspace_config = _json_object(row["workspace_config"], {})
    reach_out_user_ids = []
    if isinstance(workspace_config, dict) and isinstance(workspace_config.get("reach_out_user_ids"), list):
        reach_out_user_ids = [
            int(value) for value in workspace_config["reach_out_user_ids"]
            if str(value).isdigit() and int(value) > 0
        ]
    if data_source_id == "workfolio" and reach_out_user_ids and current_user.get("role") != "admin" and int(current_user["id"]) not in reach_out_user_ids:
        raise HTTPException(status_code=403, detail="This custom page is restricted to its selected users")
    reach_out_users: List[Dict[str, Any]] = []
    if reach_out_user_ids:
        with get_user_db() as user_conn:
            placeholders = ",".join("?" for _ in reach_out_user_ids)
            directory_rows = user_conn.execute(
                f"SELECT id, name FROM users_data WHERE id IN ({placeholders}) "
                "AND COALESCE(is_active, 1) = 1 AND name IS NOT NULL AND TRIM(name) != ''",
                reach_out_user_ids,
            ).fetchall()
            directory = {
                int(user_row["id"]): {"id": int(user_row["id"]), "name": str(user_row["name"])}
                for user_row in directory_rows
            }
        reach_out_users = [directory[user_id] for user_id in reach_out_user_ids if user_id in directory]

    tools_config = {}
    try:
        tools_config = json.loads(row["tools_config"])
    except Exception:
        tools_config = {"search": True, "filter": True, "table": True, "columns": True, "sorting": True, "pagination": True}

    source_type = row["source_type"] or "sheet"
    saved_filter_config = _json_object(row["filter_config"], None)
    sources = _normalise_sources(row["sources_json"], row["sheet_url"] or "", row["tab_name"] or "Sheet1")
    if data_source_id == "order":
        # Logical tables are derived from the four guarded worksheets. Rebuild
        # their stable definitions on every read so pages created by the older
        # four-tab implementation upgrade without a destructive migration.
        from services.order_management import presentation_source_definitions

        sources = presentation_source_definitions(row["sheet_url"] or "")
    if source_type == "database" and data_source_id == "klaviyo":
        sources = _klaviyo_sheet_sources(page_id)
    selected_sources = sources
    auxiliary_sheet_selected = source_type == "database" and bool(source_id)
    if auxiliary_sheet_selected:
        selected_sources = [source for source in sources if source["id"] == source_id]
        if not selected_sources:
            raise HTTPException(status_code=404, detail="Attached Klaviyo Sheet source not found")
        database_rows_are_paged = False
        database_total_rows = None
    if source_type == "sheet" and source_id:
        selected_sources = [source for source in sources if source["id"] == source_id]
        if not selected_sources:
            raise HTTPException(status_code=404, detail="Custom-page sheet source not found")

    sheet_url = selected_sources[0]["sheet_url"] if selected_sources and (source_type == "sheet" or auxiliary_sheet_selected) else ""
    tab_name = selected_sources[0]["label"] if selected_sources and (source_id or data_source_id == "order") else ("Database" if source_type == "database" else "All Sources")
    raw_headers: List[str] = []
    raw_rows: List[Dict[str, str]] = []
    database_row_timestamps_attached = False
    source_observed_at: Optional[str] = None
    order_dashboard = None
    order_queue_counts: Dict[str, Dict[str, int]] = {}
    order_items_by_number: Dict[str, List[Dict[str, Any]]] = {}
    database_config = _database_config_from_row(dataset) if source_type == "database" else None
    include_source_column = source_type == "sheet" and not source_id and len(sources) > 1
    if include_source_column:
        raw_headers.append("Source Sheet")

    source_notice = ""
    source_date_range = None
    if data_source_id == "inventory":
        if not check_section_access(current_user, "products"):
            raise HTTPException(status_code=403, detail="Products access is required for Inventory")
        from services import inventory_workspace
        with get_db() as inventory_conn:
            initialized = inventory_workspace.exists(inventory_conn, "inventory_workspace_settings")
        if not initialized:
            with get_db(write=True) as inventory_conn:
                inventory_workspace.ensure_schema(inventory_conn)
        if template_type == "inventory":
            raw_headers, raw_rows = ["Style", "SKU"], []
        else:
            with get_db() as inventory_conn:
                raw_headers, raw_rows = inventory_workspace.source_rows(inventory_conn)
        database_rows_are_paged = False
    elif data_source_id == "inventory_update":
        if not check_section_access(current_user, "products"):
            raise HTTPException(status_code=403, detail="Products access is required for the Inventory Update source")
        from services.custom_page_inventory import recorded_inventory_rows
        with get_db() as inventory_conn:
            raw_headers, raw_rows = recorded_inventory_rows(inventory_conn)
        database_rows_are_paged = False
    elif data_source_id == "workfolio":
        if refresh is True:
            from services.dashboard_features import enforce_dashboard_feature

            enforce_dashboard_feature(current_user, "productivity", "can_feature_productivity_refresh", require_dashboard_enabled=False)
        # Native Workfolio loads facts and saved reviews independently after this metadata bootstrap.
        if template_type != "workfolio":
            today = datetime.now(timezone.utc).date()
            start, end = date_from or date_to or today, date_to or today
            source_date_range = {"start": start.isoformat(), "end": end.isoformat()}
            try:
                raw_rows, source_notice = workfolio_source_rows(start, end, current_user, refresh=refresh is True)
            except HTTPException:
                raise
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc
            except Exception as exc:
                raise HTTPException(status_code=502, detail="Workfolio data is unavailable; try again") from exc
            source_notice = f"Workfolio requested period: {start.isoformat()} to {end.isoformat()} (UTC). Daily totals only; missing data stays blank. {source_notice}".strip()
        raw_headers = [column["name"] for column in WORKFOLIO_COLUMNS]
        database_config = {"columns": WORKFOLIO_COLUMNS, "default_filters": {}}
        database_rows_are_paged = False
        tab_name = "Workfolio"
    elif data_source_id == "listing":
        raw_headers = [column["name"] for column in LISTING_COLUMNS]
        database_config = {"columns": LISTING_COLUMNS, "default_filters": {}}
        database_rows_are_paged = False
        tab_name = "Listing"
    elif data_source_id == "shipping":
        from routes.custom_page_shipping import get_shipping_page

        shipping = get_shipping_page(
            page_id,
            background_tasks=background_tasks,
            refresh=refresh is True,
            current_user=current_user,
        )
        shipping_columns = {
            "Order Number": "order_number", "Store": "store_name", "Queue": "queue", "Ship-by Date": "ship_by_date",
            "Shipment Status": "shipment_status", "Carrier": "carrier",
            "Service": "service", "Tracking Status": "latest_tracking_status", "Latest Scan": "latest_tracking_at",
            "Estimated Delivery": "estimated_delivery_at", "Packages": "package_count", "Labels": "label_count",
            "Work Status": "work_status", "Next Action": "next_action", "Notes": "note", "ShipStation URL": "shipstation_url",
        }
        raw_headers = list(shipping_columns)
        raw_rows = [{"_row_id": str(record["shipment_id"]), **{
            header: str(record.get(key) if record.get(key) is not None else "") for header, key in shipping_columns.items()
        }, "_explicit_updated_at": str(record.get("last_synced_updated") or "")} for record in shipping["records"]]
        source_observed_at = str(shipping.get("last_success_at") or "") or None
        source_notice = str(shipping.get("warning") or "")
        database_config = None
        database_rows_are_paged = False
        tab_name = "Shipping"
    elif source_type == "database" and not auxiliary_sheet_selected:
        if not dataset:
            raise HTTPException(status_code=500, detail="Database dataset is missing for this custom page")
        if data_source_id == "oos":
            from services.custom_page_oos import OOS_COLUMNS, projected_style_rows
            database_rows_are_paged = False
            database_total_rows = None
            raw_headers, raw_rows = projected_style_rows(force_refresh=refresh is True)
            database_config = {
                "columns": OOS_COLUMNS,
                "default_filters": (database_config or {}).get("default_filters", {}),
            }
            if normalized_product_store != "all":
                raw_rows = [row for row in raw_rows if normalized_product_store in row.get("_stores", "").split(",")]
        else:
            raw_headers = [str(column.get("name", "")).strip() for column in database_config["columns"] if str(column.get("name", "")).strip()]
            for database_row in database_rows:
                values = _json_object(database_row["data_json"], {})
                if not isinstance(values, dict):
                    values = {}
                raw_rows.append({
                    "_row_id": database_row["id"],
                    **{header: str(values.get(header, "")) for header in raw_headers},
                    LAST_UPDATED_COLUMN: str(database_row["updated_at"] or ""),
                })
            database_row_timestamps_attached = True
    elif data_source_id == "order" and source_type == "sheet":
        from services.order_management import presentation_sources
        order_dashboard, order_sources, loaded_order_sources = presentation_sources(page_id, refresh=refresh is True)
        source_observed_at = str(order_dashboard.get("last_successful_refresh") or "") or None
        sources = order_sources
        selected_sources = sources if not source_id else [source for source in sources if source["id"] == source_id]
        if source_id and not selected_sources:
            raise HTTPException(status_code=404, detail="Order table not found")
        order_work_statuses = {
            record["key"]: record["work"]["status"]
            for queue in order_dashboard["queues"]
            for record in queue["rows"]
        }
        order_rows_by_source: Dict[str, tuple[List[str], List[Dict[str, str]]]] = {}
        for source, (source_headers, source_rows) in zip(sources, loaded_order_sources):
            order_rows_by_source[source["id"]] = (source_headers, source_rows)
            completed = 0
            for item in source_rows:
                item["_source_id"] = source["id"]
                item["_source_tab"] = source["tab_name"]
                record_keys = [str(item.get("_row_id") or "")]
                try:
                    merged_keys = json.loads(str(item.get("_merged_record_keys") or "[]"))
                    if isinstance(merged_keys, list) and merged_keys:
                        record_keys = [str(key) for key in merged_keys if str(key)]
                except (TypeError, ValueError):
                    pass
                if record_keys and all(order_work_statuses.get(key) == "Complete" for key in record_keys):
                    completed += 1
                order_number = str(item.get("Order #") or "").strip()
                # Combined repeats the same underlying RISKEY/RF records for
                # presentation. Detail aggregation uses the two physical-sheet
                # projections so modal content is not duplicated.
                if not order_number or source["tab_name"] == "RISKEY + RF Hold Orders":
                    continue
                follow_ups = {
                    header: value for header, value in item.items()
                    if not header.startswith("_") and value and re.search(r"follow|email|call|contact|confirm|resolution|final status|review", header, re.I)
                }
                order_items_by_number.setdefault(order_number.casefold(), []).append({
                    "record_key": item.get("_row_id", ""),
                    "source_tab": source["label"],
                    "sku": item.get("SKU", ""),
                    "item": item.get("Item", "") or item.get("Product", "") or item.get("Style", ""),
                    "group": item.get("Group", ""),
                    "location": item.get("Location", "") or item.get("Rack", "") or item.get("Warehouse", ""),
                    "vendor": item.get("Vendor", "") or item.get("Supplier", ""),
                    "channel": item.get("Channel", ""),
                    "source_status": item.get("_source_status", ""),
                    "source_notes": item.get("Source Notes", "") or item.get("Notes / OOS / Other", "") or item.get("Notes", "") or item.get("Reviewer Notes", ""),
                    "follow_ups": follow_ups,
                    "source_url": item.get("_source_url", ""),
                })
            order_queue_counts[source["id"]] = {
                "pending": len(source_rows) - completed,
                "completed": completed,
                "total": len(source_rows),
            }
        for source in selected_sources:
            source_headers, source_rows = order_rows_by_source.get(source["id"], ([], []))
            for header in source_headers:
                if header not in raw_headers:
                    raw_headers.append(header)
            for source_row in source_rows:
                order_number = str(source_row.get("Order #") or "").strip().casefold()
                source_row["_order_items"] = json.dumps(order_items_by_number.get(order_number, []), ensure_ascii=False) if order_number else "[]"
                if include_source_column:
                    source_row["Source Sheet"] = source["label"]
                raw_rows.append(source_row)
    else:
        if len(selected_sources) > 1:
            with ThreadPoolExecutor(max_workers=min(4, len(selected_sources))) as executor:
                loaded_sources = list(executor.map(lambda source: _load_sheet_source(source, force_refresh=refresh is True), selected_sources))
        else:
            loaded_sources = [_load_sheet_source(source, force_refresh=refresh is True) for source in selected_sources]
        for source, (source_headers, source_rows) in zip(selected_sources, loaded_sources):
            for header in source_headers:
                if header not in raw_headers:
                    raw_headers.append(header)
            for source_row in source_rows:
                source_row["_row_id"] = f"{source['id']}:{source_row.get('_row_id', '')}"
                if include_source_column:
                    source_row["Source Sheet"] = source["label"]
                raw_rows.append(source_row)

    # Template-level exclusions also clean older saved schemas without mutating
    # their stored rows during a read.
    stripped_columns = {str(column) for column in (source_features.get("strip_columns") or [])}
    if stripped_columns:
        raw_headers = [header for header in raw_headers if header not in stripped_columns]
        for item in raw_rows:
            for header in stripped_columns:
                item.pop(header, None)

    included_columns = [str(column) for column in (source_features.get("include_columns") or []) if str(column)]
    if included_columns:
        raw_headers = [header for header in included_columns if header in raw_headers]
        for item in raw_rows:
            for header in list(item):
                if not header.startswith("_") and header not in raw_headers:
                    item.pop(header, None)

    # Collection provider connections already write their selected Sheet/API
    # values into this custom page.  Do not overlay the shared collection cache
    # here: that cache can belong to another Semrush source and would replace a
    # correct per-page Sheet Position with a stale zero.
    has_collection_analytics = False
    collection_provider_ids: set[str] = set()
    if source_type == "database" and source_features.get("data_projection") == "collection" and "Collection URL" in raw_headers:
        with get_db() as conn:
            connection_rows = conn.execute(
                "SELECT config_json FROM custom_page_connections WHERE page_id=? AND enabled=1",
                (page_id,),
            ).fetchall()
            configs = [_json_object(item["config_json"], {}) for item in connection_rows]
            collection_provider_ids = {
                str(config.get("provider_id") or "") for config in configs
                if str(config.get("provider_id") or "") in {"ga4.collections", "google_sheets.semrush_collections"}
            }
            has_collection_analytics = bool(collection_provider_ids)

        if "ga4.collections" in collection_provider_ids:
            from services.collection_sync import _collection_url_key, list_collections

            cached_by_url = {
                _collection_url_key(item.get("url")): item
                for item in list_collections(store_name=None).get("rows", [])
                if _collection_url_key(item.get("url"))
            }
            for item in raw_rows:
                cached = cached_by_url.get(_collection_url_key(item.get("Collection URL")))
                if not cached:
                    continue
                if "GA4 Views" in raw_headers:
                    item["GA4 Views"] = str(cached.get(f"ga4_views_{analytics_window}") or 0)
                if "GA4 Ranking" in raw_headers:
                    item["GA4 Ranking"] = str(cached.get(f"ga4_rank_{analytics_window}") or 0)
                if "GA4 Rank Change" in raw_headers:
                    item["GA4 Rank Change"] = str(cached.get(f"ga4_rank_change_{analytics_window}") or 0)
                if "GA4 Synced At" in raw_headers:
                    item["GA4 Synced At"] = str(cached.get("ga4_synced_at") or "")

    # Product providers persist each supported window in compact internal JSON
    # fields. Project the selected window into the same generic columns used by
    # the Products grid, keeping period-specific fields out of column pickers.
    has_product_analytics = False
    if source_type == "database" and source_features.get("data_projection") == "products" and "Style Number" in raw_headers:
        with get_db() as conn:
            connection_rows = conn.execute(
                "SELECT config_json FROM custom_page_connections WHERE page_id=? AND enabled=1",
                (page_id,),
            ).fetchall()
        product_provider_ids = {
            str(config.get("provider_id") or "")
            for item in connection_rows
            if isinstance((config := _json_object(item["config_json"], {})), dict)
            and str(config.get("provider_id") or "").endswith(".products")
        }
        has_product_analytics = bool(product_provider_ids & {"shopify.products", "ga4.products", "database.products"})
        product_window = "12m" if analytics_window == 365 else f"{analytics_window}d"
        legacy_generic_columns = {
            "GA4 Views ": "Views", "Sold ": "Sold", "Retail Sold ": "Retail Sold",
            "Returned ": "Return No", "Return Rate ": "Return",
            "Best Color ": "Best Color", "Best Size ": "Best Size",
        }
        original_headers = list(raw_headers)
        for prefix, generic in legacy_generic_columns.items():
            if generic not in raw_headers and any(header.startswith(prefix) for header in original_headers):
                raw_headers.append(generic)
        if "Conversion Rate" not in raw_headers and "Views" in raw_headers and "Sold" in raw_headers:
            raw_headers.append("Conversion Rate")
        from services.custom_page_providers import PRODUCT_INTERNAL_COLUMNS, project_product_analytics_row
        product_headers = set(raw_headers)
        for item in raw_rows:
            project_product_analytics_row(item, product_window, product_provider_ids, product_headers)

        legacy_product_window_column = re.compile(r"^(?:GA4 Views|Sold|Retail Sold|Returned|Return Rate|Best Color|Best Size) (?:30d|60d|90d|12m)$")
        raw_headers = [header for header in raw_headers if header not in PRODUCT_INTERNAL_COLUMNS and not legacy_product_window_column.match(header)]
        for item in raw_rows:
            for header in PRODUCT_INTERNAL_COLUMNS:
                item.pop(header, None)

        is_ferzan_admin = current_user.get("role") == "admin" and str(current_user.get("email") or "").strip().lower() == "felyasof@thedressoutlet.com"
        if not is_ferzan_admin:
            protected_columns = {"Cost", "Retail X", "Wholesale X"}
            raw_headers = [header for header in raw_headers if header not in protected_columns]
            for item in raw_rows:
                for header in protected_columns:
                    item.pop(header, None)

    # Every template exposes the same read-only system field. Database rows use
    # their durable row timestamp; imported/API rows use content fingerprints,
    # so merely refreshing an unchanged source does not rewrite its time.
    if not database_row_timestamps_attached:
        try:
            with get_db() as conn:
                content_rows = conn.execute(
                    """SELECT row_id, MAX(updated_at) AS updated_at
                         FROM custom_page_row_content WHERE page_id=? GROUP BY row_id""",
                    (page_id,),
                ).fetchall()
        except Exception:
            # Isolated/legacy databases may predate modal row content. Their
            # source freshness still works and init_db creates the table.
            content_rows = []
        content_updated = {str(item["row_id"]): str(item["updated_at"] or "") for item in content_rows}
        freshness_groups: Dict[str, List[Dict[str, Any]]] = {}
        explicit_by_group: Dict[str, Dict[str, str]] = {}
        for item in raw_rows:
            row_id = str(item.get("_row_id") or "")
            source_key = str(item.get("_source_id") or "")
            if not source_key and ":" in row_id:
                source_key = row_id.split(":", 1)[0]
            source_key = source_key or data_source_id
            freshness_groups.setdefault(source_key, []).append(item)
            explicit = str(item.pop("_explicit_updated_at", "") or "")
            latest_manual = max((value for value in (explicit, content_updated.get(row_id, "")) if value), default="")
            if latest_manual:
                explicit_by_group.setdefault(source_key, {})[row_id] = latest_manual
        for freshness_source, freshness_rows in freshness_groups.items():
            attach_row_freshness(
                page_id,
                freshness_source,
                freshness_rows,
                observed_at=source_observed_at,
                explicit_updated_at=explicit_by_group.get(freshness_source),
                db_factory=get_db,
            )

    if LAST_UPDATED_COLUMN not in raw_headers:
        raw_headers.append(LAST_UPDATED_COLUMN)

    metadata_source_keys = [str(source.get("id") or "") for source in selected_sources]
    persisted_column_metadata = get_column_metadata(
        page_id,
        [*metadata_source_keys, data_source_id, "pickups", "pick-list-warehouse", "pick-list-sale-items", "pick-list-wholesale", "risky", "rf-hold-orders", "risk-rf-holds"] if (source_type == "sheet" or auxiliary_sheet_selected or data_source_id == "order") else None,
        db_factory=get_db,
    )

    # Keep every named header visible. A newly added Sheet column starts empty
    # and must remain visible so users can enter its first value.
    active_headers: List[str] = list(raw_headers)
    if database_config:
        configured_types = {str(column.get("name", "")): str(column.get("type", "text")) for column in database_config["columns"]}
        column_schema = [
            {"name": header, "type": configured_types.get(header, "text"), "confidence": 1.0, "sample_count": len(raw_rows), "unique_count": len({str(item.get(header, "")).casefold() for item in raw_rows if str(item.get(header, "")).strip()})}
            for header in active_headers
        ]
    else:
        # A bounded sample keeps schema detection cheap on very large Sheets;
        # each individual column then caps itself at 200 populated values.
        column_schema = infer_column_schema(active_headers, raw_rows[:500])
        if data_source_id == "order":
            # "NO" is the literal Pickups sheet heading/value, not an editable
            # boolean control.
            for column in column_schema:
                if column.get("name") == "NO":
                    column["type"] = "text"
    column_types = {column["name"]: column["type"] for column in column_schema}
    column_types[LAST_UPDATED_COLUMN] = "datetime"
    for column in column_schema:
        if column.get("name") == LAST_UPDATED_COLUMN:
            column["type"] = "datetime"
        metadata = persisted_column_metadata.get(str(column.get("name") or ""))
        if metadata:
            column["ui_type"] = metadata["ui_type"]
            column["options"] = metadata["options"]
            if metadata.get("ui_type"):
                column_types[str(column.get("name") or "")] = metadata["ui_type"]

    preferred_date_headers = source_features.get("date_filter_priority", ["Created At", "Updated At", "Date"])
    date_filter_column = "Source Date" if order_dashboard else next((header for header in preferred_date_headers if header in active_headers), None)
    if not date_filter_column:
        date_filter_column = next((column["name"] for column in column_schema if column.get("type") in {"date", "datetime"}), None)

    source_total_rows = database_total_rows if database_rows_are_paged and database_total_rows is not None else len(raw_rows)
    # Dashboard customization decides which of these filters are visible. Keep
    # options available for every real column so a previously unconfigured
    # column can be enabled without editing the page structure first.
    filter_headers = [header for header in active_headers if header != "Source Sheet"]
    filter_options = _build_filter_options(
        filter_headers,
        raw_rows,
        include_configured=True,
    )
    if order_dashboard:
        # Vendor and Store can contain multiple order-line matches. Present
        # each value as its own filter option instead of one newline-joined
        # label while retaining the complete value in the table/detail view.
        for facet_header in ("Vendor", "Store"):
            if facet_header not in filter_headers:
                continue
            filter_options[facet_header] = sorted({
                part.strip()
                for item in raw_rows
                for part in str(item.get(facet_header, "") or "").splitlines()
                if part.strip()
            }, key=str.casefold)[:200]
    if database_config:
        globally_filterable = [
            str(column.get("name") or "")
            for column in database_config["columns"]
            if column.get("filterable") and str(column.get("name") or "") in filter_headers
        ]
        if data_source_id == "products" and "Vendor" in filter_headers and "Vendor" not in globally_filterable:
            globally_filterable.append("Vendor")
        if database_rows_are_paged and globally_filterable:
            filter_options.update(_database_filter_options(str(dataset["id"]), globally_filterable))
        for configured_column in database_config["columns"]:
            configured_name = str(configured_column.get("name") or "")
            configured_options = [str(value) for value in configured_column.get("options", []) if str(value).strip()]
            if configured_name in filter_options and configured_options:
                filter_options[configured_name] = list(dict.fromkeys([*configured_options, *filter_options[configured_name]]))[:200]

    if database_config:
        configured_defaults = database_config["default_filters"]
        effective_filter_config = {
            # Keep every real column available in filter_options, but do not
            # display filter controls until the user selects them. Explicit
            # default filters remain visible so an active filter is never
            # hidden from the user.
            "columns": [header for header in configured_defaults if header in filter_headers],
            "default_filters": configured_defaults,
        }
    elif isinstance(saved_filter_config, dict):
        effective_filter_config = {
            "columns": [
                str(header)
                for header in saved_filter_config.get("columns", [])
                if str(header) in filter_headers
            ],
            "default_filters": {
                str(header): str(value)
                for header, value in saved_filter_config.get("default_filters", {}).items()
                if str(header) in filter_headers and str(value).strip()
            },
        }
    else:
        effective_filter_config = {"columns": filter_headers, "default_filters": {}}

    if data_source_id == "order":
        # Order filters are opt-in through page customization. Supplying filter
        # options is useful for configured controls, but must not create new
        # dropdowns by itself.
        configured_order_filters = saved_filter_config if isinstance(saved_filter_config, dict) else {}
        effective_filter_config = {
            "columns": [
                str(header)
                for header in configured_order_filters.get("columns", [])
                if str(header) in filter_headers
            ],
            "default_filters": {
                str(header): str(value)
                for header, value in configured_order_filters.get("default_filters", {}).items()
                if str(header) in filter_headers and str(value).strip()
            },
        }

    # Vendor selection belongs to the Products source, independent of layout
    # and saved per-tab filter visibility. Explicit filters (including {})
    # still let users select another vendor or view all vendors.
    if data_source_id == "products" and "Vendor" in filter_headers:
        effective_filter_config["columns"] = list(dict.fromkeys(["Vendor", *effective_filter_config["columns"]]))
        effective_filter_config["default_filters"] = {
            **effective_filter_config["default_filters"], "Vendor": "Master Products",
        }
        filter_options["Vendor"] = list(dict.fromkeys(["Master Products", *filter_options.get("Vendor", [])]))

    requested_filters: Dict[str, str] = {}
    if filters is None:
        requested_filters = dict(effective_filter_config["default_filters"])
    elif filters:
        try:
            decoded_filters = json.loads(filters)
            if isinstance(decoded_filters, dict):
                requested_filters = {
                    str(header): str(value).strip()
                    for header, value in decoded_filters.items()
                    if header in filter_headers and str(value).strip()
                }
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="Invalid custom-page filters")

    # Apply exact dropdown filters and global search before pagination.
    filtered_rows = raw_rows
    requested_oos_status = requested_filters.get("Status") if data_source_id == "oos" and not auxiliary_sheet_selected else None
    for header, value in requested_filters.items():
        if requested_oos_status and header == "Status":
            continue
        filtered_rows = [
            item for item in filtered_rows
            if (
                value in {part.strip() for part in str(item.get(header, "") or "").splitlines() if part.strip()}
                if order_dashboard and header in {"Vendor", "Store"}
                else str(item.get(header, "")).strip() == value
            )
        ]

    if (date_from or date_to) and date_filter_column:
        def row_date(item: Dict[str, str]) -> Optional[date]:
            value = str(item.get(date_filter_column, "")).strip()
            if not value:
                return None
            try:
                return date.fromisoformat(value[:10])
            except ValueError:
                return None

        filtered_rows = [
            item for item in filtered_rows
            if (parsed := row_date(item)) is not None
            and (date_from is None or parsed >= date_from)
            and (date_to is None or parsed <= date_to)
        ]

    # OOS was already filtered by its hidden `_stores` projection metadata above.
    if data_source_id != "oos" and source_features.get("store_filter") and normalized_product_store != "all":
        store_labels = {"tdo": "TDO", "wdo": "WDO", "kos": "KOS", "im": "IM", "faire": "Faire", "faire_im": "Faire IM"}
        store_label = store_labels[normalized_product_store]

        def is_listed_on_store(item: Dict[str, str]) -> bool:
            if any(str(item.get(key, "") or "").strip() for key in (f"{store_label} Product ID", f"{store_label} Admin URL")):
                return True
            status = str(item.get(f"{store_label} Status", "") or "").strip().lower()
            return status not in {"", "0", "none", "null", "unknown", "unavailable", "unpublished", "not listed", "not connected", "no data"}

        filtered_rows = [item for item in filtered_rows if is_listed_on_store(item)]

    if search and search.strip():
        q = search.strip().lower()
        filtered_rows = [
            r for r in filtered_rows
            if any(q in str(r.get(h, "")).lower() for h in active_headers)
        ]

    oos_status_stats = None
    oos_stats = None
    if data_source_id == "oos" and not auxiliary_sheet_selected:
        from services.custom_page_oos import oos_status_counts, oos_summary
        oos_status_stats = oos_status_counts(filtered_rows)
        oos_stats = oos_summary(filtered_rows)
        if requested_oos_status:
            wanted_status = requested_oos_status.strip().casefold()
            filtered_rows = [
                item for item in filtered_rows
                if str(item.get("Status") or "").strip().casefold() == wanted_status
            ]

    # Step 3: Apply Sorting if sort_col is specified
    if sort_col and sort_col in active_headers:
        reverse = (sort_dir == "desc")
        def _sort_key(item: Dict[str, str]):
            return typed_sort_value(column_types.get(sort_col, "text"), item.get(sort_col, ""))
        populated_rows = [item for item in filtered_rows if str(item.get(sort_col, "")).strip()]
        empty_rows = [item for item in filtered_rows if not str(item.get(sort_col, "")).strip()]
        filtered_rows = sorted(populated_rows, key=_sort_key, reverse=reverse) + empty_rows

    inventory_stats = None
    if template_type == "inventory_update":
        from services.custom_page_inventory import inventory_summary
        inventory_stats = inventory_summary(active_headers, filtered_rows)
    total_rows = database_total_rows if database_rows_are_paged and database_total_rows is not None else len(filtered_rows)

    # Step 4: Auto Pagination — if > 50 rows, activate pagination
    total_pages = (total_rows + limit - 1) // limit if total_rows > 0 else 1
    page_eff = database_page_eff if database_rows_are_paged else min(max(1, page), total_pages)
    start_idx = (page_eff - 1) * limit
    end_idx = start_idx + limit
    # The Order view performs search, configured filters, sorting and paging on
    # its already-loaded queue. This prevents those UI operations from making
    # another Sheet-backed request and also preserves every non-empty row.
    paginated_rows = filtered_rows if database_rows_are_paged or order_dashboard else filtered_rows[start_idx:end_idx]
    annotate_rows_with_cell_tones(paginated_rows)

    return {
        "id": page_id,
        "title": row["title"],
        "template_type": template_type,
        "data_source_id": data_source_id,
        "source_type": source_type,
        "sheet_url": sheet_url,
        "tab_name": tab_name,
        "sources": sources,
        "database_config": database_config,
        "filter_config": effective_filter_config,
        "active_source_id": source_id,
        "headers": active_headers,
        "columns": column_schema,
        "column_types": column_types,
        "column_metadata": persisted_column_metadata,
        "rows": paginated_rows,
        "filter_options": filter_options,
        "source_total_rows": source_total_rows,
        "total_rows": total_rows,
        "page": page_eff,
        "limit": limit,
        "total_pages": total_pages,
        "tools_config": tools_config,
        "reach_out_users": reach_out_users,
        "analytics_window": analytics_window if has_collection_analytics or has_product_analytics else None,
        "date_filter_column": date_filter_column,
        "updated_at": row["updated_at"],
        "queue_counts": order_queue_counts,
        "warning": order_dashboard["warning"] if order_dashboard else None,
        "last_successful_refresh": order_dashboard["last_successful_refresh"] if order_dashboard else None,
        "sync_history": order_dashboard.get("sync_history", []) if order_dashboard else [],
        "initial_sync_pending": bool(order_dashboard and order_dashboard.get("initial_sync_pending")),
        "order_lookup_pending": bool(order_dashboard and order_dashboard.get("order_lookup_pending")),
        "source_notice": source_notice,
        "source_date_range": source_date_range,
        "read_only_source": data_source_id in {"workfolio", "shipping", "listing"},
        "inventory_summary": inventory_stats,
        "oos_summary": oos_stats,
        "oos_status_counts": oos_status_stats,
    }


def _chart_number(value: Any) -> float:
    try:
        return float(re.sub(r"[^0-9.\-]", "", str(value or "")) or 0)
    except ValueError:
        return 0.0


_CHART_DATE_FORMATS = ("%Y-%m-%d", "%m/%d/%Y", "%d/%m/%Y", "%d-%m-%Y", "%m/%d/%y", "%b %d %Y", "%d %b %Y")


def _chart_date(value: Any) -> Optional[date]:
    text = str(value or "").strip()
    if not text:
        return None
    try:
        return date.fromisoformat(text[:10])
    except ValueError:
        pass
    head = text.split(" ")[0] if "/" in text or "-" in text else " ".join(text.replace(",", "").split()[:3])
    for fmt in _CHART_DATE_FORMATS:
        try:
            return datetime.strptime(head, fmt).date()
        except ValueError:
            continue
    try:  # "Sep 2" style (Klaviyo exports drop the year): latest such date not in the future
        parsed = datetime.strptime(f"{head} {date.today().year}", "%b %d %Y").date()
        return parsed if parsed <= date.today() else parsed.replace(year=parsed.year - 1)
    except ValueError:
        return None


def _header_key(value: Any) -> str:
    return re.sub(r"[^a-z0-9]", "", str(value or "").lower())


def _match_header(headers: Sequence[str], name: Optional[str]) -> Optional[str]:
    """Exact match first, then ignoring case/spacing/punctuation, then the shortest header containing the name ("Sent Date" -> "sent date(campaign)")."""
    wanted = _header_key(name)
    if not wanted:
        return None
    exact = next((header for header in headers if str(header).strip() == str(name).strip()), None)
    if exact:
        return exact
    loose = [header for header in headers if _header_key(header) == wanted]
    if loose:
        return loose[0]
    partial = sorted((header for header in headers if wanted in _header_key(header)), key=lambda header: len(_header_key(header)))
    return partial[0] if partial else None


DEFAULT_KLAVIYO_CHARTS = [
    {"title": "Revenue & Delivered", "x": "Sent Date", "y": ["Revenue", "Delivered"]},
    {"title": "Open & Click Rate", "x": "Sent Date", "y": ["Open Rate", "Click Rate"]},
]


def build_chart(rows: List[Dict[str, Any]], headers: Sequence[str], spec: Dict[str, Any]) -> Dict[str, Any]:
    """Groups rows by the X column (by day when it holds dates) and totals each Y column; percent columns are averaged."""
    x_col = _match_header(headers, spec.get("x"))
    y_cols = [_match_header(headers, name) for name in (spec.get("y") or [])[:2]]
    missing = [name for name, col in zip([spec.get("x"), *(spec.get("y") or [])[:2]], [x_col, *y_cols]) if name and not col]
    result = {"title": str(spec.get("title") or ""), "x": spec.get("x"), "y": list((spec.get("y") or [])[:2]), "missing": missing, "points": []}
    if not x_col or not any(y_cols):
        return result
    x_values = [str(item.get(x_col) or "").strip() for item in rows]
    filled = [value for value in x_values if value]
    as_dates = bool(filled) and sum(_chart_date(value) is not None for value in filled) >= len(filled) * 0.8
    percent = [any("%" in str(item.get(col) or "") for item in rows[:200]) if col else False for col in y_cols]
    buckets: Dict[Any, List[List[float]]] = {}
    for item, raw_x in zip(rows, x_values):
        key = _chart_date(raw_x) if as_dates else raw_x
        if key is None or key == "":
            continue
        sums = buckets.setdefault(key, [[0.0, 0] for _ in y_cols])
        for index, col in enumerate(y_cols):
            if col and str(item.get(col) or "").strip():
                sums[index][0] += _chart_number(item.get(col))
                sums[index][1] += 1
    keys = sorted(buckets) if as_dates else list(buckets)
    for key in keys:
        point: Dict[str, Any] = {"x": key.isoformat() if as_dates else key}
        for index, (total, count) in enumerate(buckets[key]):
            point[f"y{index}"] = round(total / count if percent[index] and count else total, 2)
        result["points"].append(point)
    return result


@router.get("/{page_id}/charts")
def get_custom_page_charts(
    page_id: str,
    source_id: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    filters: Optional[str] = Query(None),
    date_from: Optional[date] = Query(None),
    date_to: Optional[date] = Query(None),
    current_user: dict = Depends(get_current_user),
):
    # Reuse the table loader so charts and table filters always agree. Cache the
    # aggregate briefly because parsing a large JSON-backed dataset is the
    # expensive part and chart requests can repeat during view re-renders.
    with get_db() as conn:
        meta = conn.execute(
            """SELECT p.workspace_config, p.updated_at,
                      COUNT(r.id) AS row_count, MAX(r.updated_at) AS rows_updated_at
                 FROM custom_pages p
                 LEFT JOIN custom_page_datasets d ON d.page_id = p.id
                 LEFT JOIN custom_page_rows r ON r.dataset_id = d.id
                WHERE p.id = ?
                GROUP BY p.id""",
            (page_id,),
        ).fetchone()
    if not meta:
        raise HTTPException(status_code=404, detail="Custom page not found")
    workspace = _json_object(meta["workspace_config"], {})
    specs = workspace.get("charts") if isinstance(workspace, dict) and isinstance(workspace.get("charts"), list) and workspace.get("charts") else DEFAULT_KLAVIYO_CHARTS
    cache_key = (
        page_id, current_user.get("id"), source_id or "", search or "", filters or "",
        date_from.isoformat() if date_from else "", date_to.isoformat() if date_to else "",
        meta["updated_at"] or "", int(meta["row_count"] or 0), meta["rows_updated_at"] or "",
        json.dumps(specs[:2], sort_keys=True, default=str),
    )
    now = time.monotonic()
    with _chart_cache_lock:
        cached = _chart_cache.get(cache_key)
        if cached and now - cached[0] < _CHART_CACHE_TTL_SECONDS:
            return cached[1]

    data = get_custom_page_data(
        page_id, background_tasks=BackgroundTasks(), source_id=source_id, search=search, page=1, limit=1_000_000,
        sort_col=None, sort_dir="asc", filters=filters, date_from=date_from, date_to=date_to,
        product_store=None, analytics_window=30, refresh=False, current_user=current_user,
    )
    rows, headers = data.get("rows") or [], data.get("headers") or []
    response = {"charts": [build_chart(rows, headers, spec) for spec in specs[:2] if isinstance(spec, dict)]}
    with _chart_cache_lock:
        expired = [key for key, value in _chart_cache.items() if now - value[0] >= _CHART_CACHE_TTL_SECONDS]
        for key in expired:
            _chart_cache.pop(key, None)
        _chart_cache[cache_key] = (now, response)
    return response


def _connection_response(row: Any) -> Dict[str, Any]:
    config = _json_object(row["config_json"], {})
    if not isinstance(config, dict):
        config = {}
    return {
        "id": row["id"],
        "page_id": row["page_id"],
        "name": row["name"],
        "kind": row["kind"],
        "enabled": bool(row["enabled"]),
        "config": config,
        "has_secret": bool(row["secret_value"] or row["webhook_secret_hash"]),
        "schedule_minutes": row["schedule_minutes"],
        "sync_mode": row["sync_mode"],
        "unique_key": row["unique_key"],
        "last_status": row["last_status"],
        "last_error": row["last_error"],
        "last_run_at": row["last_run_at"],
        "next_run_at": row["next_run_at"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        **({"webhook_url": f"/api/custom-pages/webhooks/{config.get('webhook_token')}"} if row["kind"] == "webhook" else {}),
    }


def _validated_connection(
    conn: Any,
    page_id: str,
    payload: CustomPageConnectionRequest,
) -> tuple[Any, Dict[str, Any], Optional[str]]:
    page = conn.execute("SELECT id, source_type FROM custom_pages WHERE id = ?", (page_id,)).fetchone()
    if not page:
        raise HTTPException(status_code=404, detail="Custom page not found")
    config = dict(payload.config or {})
    unique_key = str(payload.unique_key or "").strip() or None
    if payload.schedule_minutes and payload.schedule_minutes < 5:
        raise HTTPException(status_code=400, detail="Automatic sync can run at most once every 5 minutes")
    if payload.kind == "webhook" and page["source_type"] != "database":
        raise HTTPException(status_code=400, detail="Webhook connections require a database custom page")
    if page["source_type"] == "database":
        _dataset, columns = _get_database_dataset(conn, page_id)
        column_names = {str(column["name"]) for column in columns}
        if unique_key and unique_key not in column_names:
            raise HTTPException(status_code=400, detail="Choose a valid unique-key column")
        raw_mapping = config.get("mapping") if isinstance(config.get("mapping"), dict) else {}
        config["mapping"] = {
            str(target): str(source).strip()
            for target, source in raw_mapping.items()
            if str(target) in column_names and str(source).strip()
        }
    if payload.kind == "sheet":
        if page["source_type"] == "database" and not str(config.get("sheet_url") or "").strip():
            raise HTTPException(status_code=400, detail="Google Sheet URL is required")
        config["sheet_url"] = str(config.get("sheet_url") or "").strip()
        config["tab_name"] = str(config.get("tab_name") or "Sheet1").strip() or "Sheet1"
        if page["source_type"] == "database" and config.get("purpose") in {"tag_catalog", "klaviyo_sheet"}:
            config["purpose"] = str(config["purpose"])
            if config["purpose"] == "klaviyo_sheet":
                config["label"] = str(config.get("label") or config["tab_name"]).strip()[:100]
        else:
            config.pop("purpose", None)
    elif payload.kind == "api":
        provider_id = str(config.get("provider_id") or "").strip()
        if provider_id:
            from services.custom_page_providers import provider_definition

            provider = provider_definition(provider_id)
            if not provider:
                raise HTTPException(status_code=400, detail="Unknown predefined data provider")
            if page["source_type"] != "database":
                raise HTTPException(status_code=400, detail="Predefined providers require a database custom page")
            collection_provider_ids = {
                "shopify.collections", "ga4.collections", "google_sheets.semrush_collections",
            }
            store = str(config.get("store") or "tdo").strip().lower()
            if provider_id not in collection_provider_ids and provider["group"] in {"shopify", "ga4", "google_sheets"}:
                exists = conn.execute(
                    "SELECT 1 FROM store_credentials WHERE lower(store_name)=lower(?)", (store,)
                ).fetchone()
                if not exists:
                    raise HTTPException(status_code=400, detail="Choose a connected store")
            config = {"provider_id": provider_id}
            if provider_id not in collection_provider_ids:
                config["store"] = store
            if provider_id == "google_sheets.semrush_collections":
                sheet_url = str(payload.config.get("sheet_url") or "").strip()
                if not sheet_url:
                    raise HTTPException(status_code=400, detail="Enter the Semrush Google Sheet URL")
                config["sheet_url"] = sheet_url
            unique_key = str(provider["unique_key"])
            if unique_key not in column_names:
                raise HTTPException(
                    status_code=400,
                    detail=f'This provider requires the "{unique_key}" database column',
                )
        else:
            from services.custom_page_connections import _public_http_url
            try:
                config["url"] = _public_http_url(str(config.get("url") or ""))
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
        config["records_path"] = str(config.get("records_path") or "").strip()
        config["auth_type"] = config.get("auth_type") if config.get("auth_type") in {"none", "bearer", "api_key"} else "none"
        config["api_key_header"] = str(config.get("api_key_header") or "X-API-Key").strip()
        config["requests_per_minute"] = min(600, max(1, int(config.get("requests_per_minute") or 60)))
        config["pagination_mode"] = "page" if config.get("pagination_mode") == "page" else "none"
        config["page_parameter"] = str(config.get("page_parameter") or "page").strip()
        config["max_pages"] = min(100, max(1, int(config.get("max_pages") or 10)))
        raw_headers = config.get("headers") if isinstance(config.get("headers"), dict) else {}
        config["headers"] = {
            str(key).strip(): str(value)
            for key, value in raw_headers.items()
            if str(key).strip() and str(key).strip().casefold() not in {"authorization", "proxy-authorization", "host"}
        }
        if page["source_type"] == "sheet" and not provider_id:
            new_tab_name = str(config.get("new_tab_name") or "").strip()
            if not new_tab_name:
                raise HTTPException(status_code=400, detail="Enter a name for the new API tab")
            if len(new_tab_name) > 100 or any(character in new_tab_name for character in "[]:*?/\\"):
                raise HTTPException(status_code=400, detail="Tab names must be 100 characters or fewer and cannot contain [ ] : * ? / or \\")
            config["new_tab_name"] = new_tab_name
            config["mapping"] = {}
    else:
        config["records_path"] = str(config.get("records_path") or "records").strip()
        config.setdefault("webhook_token", uuid.uuid4().hex)
    return page, config, unique_key


def _enforce_provider_access(user: dict, config: Dict[str, Any]) -> None:
    provider_id = str(config.get("provider_id") or "")
    if provider_id.startswith("database."):
        from services.custom_page_providers import DASHBOARD_TABLE_SOURCES

        source = DASHBOARD_TABLE_SOURCES.get(provider_id.removeprefix("database."))
        if source and not check_section_access(user, source["section"]):
            raise HTTPException(status_code=403, detail=f"Access to {source['label']} is required")
    # Collection providers configured inside a custom page belong to the
    # Custom Pages workspace. Their routes already require Custom Pages edit
    # access, so they must not be disabled with the separate /collection page.
    if provider_id in {"shopify.collections", "ga4.collections", "google_sheets.semrush_collections"}:
        return
    if provider_id.endswith(".products"):
        from services.dashboard_features import enforce_dashboard_feature

        enforce_dashboard_feature(user, "products", "can_feature_products_all")
    if provider_id == "klaviyo.messages":
        from services.dashboard_features import enforce_dashboard_feature

        enforce_dashboard_feature(user, "email", "can_feature_email_overview")
    # The Ads custom-page provider belongs to the Custom Pages workspace.
    # Disabling the standalone Ads dashboard must not hide or break an Ads
    # template that the user is otherwise allowed to manage here.
    if provider_id == "meta_ads.campaigns":
        return


@router.get("/{page_id}/connections")
def list_custom_page_connections(page_id: str, current_user: dict = Depends(get_current_user)):
    with get_db() as conn:
        if not conn.execute("SELECT 1 FROM custom_pages WHERE id = ?", (page_id,)).fetchone():
            raise HTTPException(status_code=404, detail="Custom page not found")
        rows = conn.execute(
            "SELECT * FROM custom_page_connections WHERE page_id = ? ORDER BY created_at ASC", (page_id,)
        ).fetchall()
    return [_connection_response(row) for row in rows]


@router.post("/{page_id}/connections")
def create_custom_page_connection(
    page_id: str,
    payload: CustomPageConnectionRequest,
    current_user: dict = Depends(require_section("custom_pages", need_edit=True)),
):
    from services.custom_page_connections import encrypt_secret, provision_api_sheet_tab, webhook_secret_hash

    connection_id = f"connection-{uuid.uuid4().hex[:16]}"
    plain_webhook_secret: Optional[str] = None
    with get_db(write=True) as conn:
        page, config, unique_key = _validated_connection(conn, page_id, payload)
        _enforce_provider_access(current_user, config)
        if payload.kind == "webhook":
            plain_webhook_secret = uuid.uuid4().hex + uuid.uuid4().hex
        sync_mode = "upsert" if config.get("provider_id") else ("refresh" if page["source_type"] == "sheet" and payload.kind == "sheet" else payload.sync_mode)
        next_run = "CURRENT_TIMESTAMP" if payload.enabled and payload.schedule_minutes else "NULL"
        conn.execute(
            f"""INSERT INTO custom_page_connections
                (id, page_id, name, kind, enabled, config_json, secret_value, webhook_secret_hash, webhook_token,
                 schedule_minutes, sync_mode, unique_key, next_run_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, {next_run})""",
            (
                connection_id, page_id, payload.name.strip(), payload.kind, int(payload.enabled), json.dumps(config),
                encrypt_secret(payload.secret) if payload.kind == "api" else None,
                webhook_secret_hash(plain_webhook_secret) if plain_webhook_secret else None,
                config.get("webhook_token") if payload.kind == "webhook" else None,
                payload.schedule_minutes, sync_mode, unique_key,
            ),
        )
        should_provision_api_tab = page["source_type"] == "sheet" and payload.kind == "api"
        row = conn.execute("SELECT * FROM custom_page_connections WHERE id = ?", (connection_id,)).fetchone()
    if should_provision_api_tab:
        try:
            provision_api_sheet_tab(connection_id)
        except Exception as exc:
            with get_db(write=True) as conn:
                conn.execute("DELETE FROM custom_page_connections WHERE id=?", (connection_id,))
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        with get_db() as conn:
            row = conn.execute("SELECT * FROM custom_page_connections WHERE id = ?", (connection_id,)).fetchone()
    response = _connection_response(row)
    if plain_webhook_secret:
        response["webhook_secret"] = plain_webhook_secret
    return response


@router.put("/{page_id}/connections/{connection_id}")
def update_custom_page_connection(
    page_id: str,
    connection_id: str,
    payload: CustomPageConnectionRequest,
    current_user: dict = Depends(require_section("custom_pages", need_edit=True)),
):
    from services.custom_page_connections import encrypt_secret, provision_api_sheet_tab

    with get_db(write=True) as conn:
        existing = conn.execute(
            "SELECT * FROM custom_page_connections WHERE id = ? AND page_id = ?", (connection_id, page_id)
        ).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Connection not found")
        page, config, unique_key = _validated_connection(conn, page_id, payload)
        _enforce_provider_access(current_user, config)
        if existing["kind"] == "webhook" and payload.kind == "webhook":
            old_config = _json_object(existing["config_json"], {})
            config["webhook_token"] = old_config.get("webhook_token") or uuid.uuid4().hex
        secret_value = existing["secret_value"]
        if payload.kind == "api" and payload.secret:
            secret_value = encrypt_secret(payload.secret)
        elif payload.kind != "api":
            secret_value = None
        sync_mode = "upsert" if config.get("provider_id") else ("refresh" if page["source_type"] == "sheet" and payload.kind == "sheet" else payload.sync_mode)
        conn.execute(
            """UPDATE custom_page_connections SET name=?, kind=?, enabled=?, config_json=?, secret_value=?,
               webhook_token=?, schedule_minutes=?, sync_mode=?, unique_key=?,
               next_run_at=CASE WHEN ?=1 AND ?>0 THEN COALESCE(next_run_at, CURRENT_TIMESTAMP) ELSE NULL END,
               updated_at=CURRENT_TIMESTAMP WHERE id=? AND page_id=?""",
            (
                payload.name.strip(), payload.kind, int(payload.enabled), json.dumps(config), secret_value,
                config.get("webhook_token") if payload.kind == "webhook" else None,
                payload.schedule_minutes, sync_mode, unique_key, int(payload.enabled), payload.schedule_minutes,
                connection_id, page_id,
            ),
        )
        should_provision_api_tab = page["source_type"] == "sheet" and payload.kind == "api"
        row = conn.execute("SELECT * FROM custom_page_connections WHERE id = ?", (connection_id,)).fetchone()
    if should_provision_api_tab:
        try:
            provision_api_sheet_tab(connection_id)
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        with get_db() as conn:
            row = conn.execute("SELECT * FROM custom_page_connections WHERE id = ?", (connection_id,)).fetchone()
    return _connection_response(row)


@router.delete("/{page_id}/connections/{connection_id}")
def delete_custom_page_connection(page_id: str, connection_id: str, current_user: dict = Depends(require_section("custom_pages", need_edit=True))):
    with get_db(write=True) as conn:
        cursor = conn.execute(
            "DELETE FROM custom_page_connections WHERE id = ? AND page_id = ?", (connection_id, page_id)
        )
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Connection not found")
    return {"status": "success", "id": connection_id}


@router.post("/{page_id}/connections/{connection_id}/sync")
def sync_custom_page_connection(
    page_id: str,
    connection_id: str,
    cached_only: bool = False,
    bootstrap_only: bool = False,
    current_user: dict = Depends(require_section("custom_pages", need_edit=True)),
):
    from services.custom_page_connections import run_connection

    with get_db() as conn:
        connection = conn.execute(
            "SELECT config_json FROM custom_page_connections WHERE id=? AND page_id=?", (connection_id, page_id)
        ).fetchone()
        if not connection:
            raise HTTPException(status_code=404, detail="Connection not found")
    _enforce_provider_access(current_user, _json_object(connection["config_json"], {}))
    try:
        return run_connection(
            connection_id,
            "manual",
            {"_cached_only": True} if cached_only else ({"_bootstrap_only": True} if bootstrap_only else None),
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


def _run_custom_page_connection_background(connection_id: str, run_id: str) -> None:
    from database import background_sync_context
    from services.custom_page_connections import run_connection

    try:
        with background_sync_context():
            run_connection(connection_id, "manual", run_id=run_id)
    except Exception:
        # run_connection persists the failure and message for the polling client.
        pass


@router.post("/{page_id}/connections/sync-products", status_code=202)
def start_custom_page_product_sync(
    page_id: str,
    background_tasks: BackgroundTasks,
    current_user: dict = Depends(require_section("custom_pages", need_edit=True)),
):
    """Queue the complete product pipeline on the server, surviving navigation."""
    from services.custom_page_connections import start_connection_run

    order = {"shopify.products": 0, "ga4.products": 1, "database.products": 2, "gmc.products": 3}
    with get_db() as conn:
        page = conn.execute("SELECT data_source_id, template_type FROM custom_pages WHERE id=?", (page_id,)).fetchone()
        if not page or (page["data_source_id"] or page["template_type"]) != "products":
            raise HTTPException(status_code=400, detail="This page does not use the Products source")
        connections = conn.execute(
            "SELECT id, config_json FROM custom_page_connections WHERE page_id=? AND enabled=1 AND kind='api'", (page_id,),
        ).fetchall()
        selected = []
        for connection in connections:
            config = _json_object(connection["config_json"], {})
            if config.get("provider_id") in order:
                _enforce_provider_access(current_user, config)
                selected.append((order[config["provider_id"]], connection["id"]))
        # Do not overlap a separately running provider with this ordered queue.
        if any(conn.execute("SELECT 1 FROM custom_page_sync_runs WHERE connection_id=? AND status='running'", (connection_id,)).fetchone()
               for _, connection_id in selected):
            raise HTTPException(status_code=409, detail="A Products sync is already running. Check Sync history.")
    runs = []
    for _, connection_id in sorted(selected):
        run_id, created = start_connection_run(connection_id, "manual")
        if created:
            # BackgroundTasks executes these in order. Each wrapper records
            # failures without preventing the remaining enrichment providers.
            background_tasks.add_task(_run_custom_page_connection_background, connection_id, run_id)
        runs.append({"connection_id": connection_id, "id": run_id, "status": "running"})
    return {"runs": runs}


@router.post("/{page_id}/connections/{connection_id}/sync/start", status_code=202)
def start_custom_page_connection_sync(
    page_id: str,
    connection_id: str,
    background_tasks: BackgroundTasks,
    current_user: dict = Depends(require_section("custom_pages", need_edit=True)),
):
    from services.custom_page_connections import start_connection_run

    with get_db() as conn:
        connection = conn.execute(
            "SELECT config_json FROM custom_page_connections WHERE id=? AND page_id=?",
            (connection_id, page_id),
        ).fetchone()
    if not connection:
        raise HTTPException(status_code=404, detail="Connection not found")
    _enforce_provider_access(current_user, _json_object(connection["config_json"], {}))
    run_id, created = start_connection_run(connection_id, "manual")
    if created:
        background_tasks.add_task(_run_custom_page_connection_background, connection_id, run_id)
    return {"id": run_id, "status": "running", "already_running": not created}


@router.get("/{page_id}/connections/{connection_id}/runs")
def list_custom_page_connection_runs(
    page_id: str,
    connection_id: str,
    limit: int = Query(20, ge=1, le=100),
    current_user: dict = Depends(get_current_user),
):
    with get_db() as conn:
        if not conn.execute(
            "SELECT 1 FROM custom_page_connections WHERE id=? AND page_id=?", (connection_id, page_id)
        ).fetchone():
            raise HTTPException(status_code=404, detail="Connection not found")
        rows = conn.execute(
            "SELECT * FROM custom_page_sync_runs WHERE connection_id=? ORDER BY started_at DESC LIMIT ?",
            (connection_id, limit),
        ).fetchall()
    return [dict(row) for row in rows]


@router.get("/{page_id}/connections/{connection_id}/runs/{run_id}")
def get_custom_page_connection_run(
    page_id: str,
    connection_id: str,
    run_id: str,
    current_user: dict = Depends(get_current_user),
):
    with get_db() as conn:
        row = conn.execute(
            """SELECT r.* FROM custom_page_sync_runs r
               JOIN custom_page_connections c ON c.id=r.connection_id
               WHERE r.id=? AND r.connection_id=? AND c.page_id=?""",
            (run_id, connection_id, page_id),
        ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Sync run not found")
    return dict(row)


@router.post("/webhooks/{webhook_token}")
async def receive_custom_page_webhook(
    webhook_token: str,
    request: Request,
    x_webhook_secret: Optional[str] = Header(None, alias="X-Webhook-Secret"),
    x_event_id: Optional[str] = Header(None, alias="X-Event-ID"),
):
    from services.custom_page_connections import WebhookRejected, accept_webhook_delivery

    body = await request.body()
    if len(body) > 2 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Webhook payload is limited to 2 MB")
    try:
        payload = json.loads(body or b"{}")
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="Webhook body must be valid JSON") from exc
    try:
        # The insert is synchronous SQLite. Run it off the event loop, then the
        # import itself is queued on a webhook worker rather than a request thread.
        return await asyncio.to_thread(
            accept_webhook_delivery, webhook_token, x_webhook_secret, x_event_id, payload,
        )
    except WebhookRejected as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
