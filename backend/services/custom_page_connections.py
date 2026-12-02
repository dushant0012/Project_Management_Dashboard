"""Scheduled Sheet/API imports and webhook ingestion for custom pages."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import ipaddress
import json
import random
import socket
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urljoin, urlparse

import requests
from cryptography.fernet import Fernet, InvalidToken

from config import settings
from database import get_db


_task: asyncio.Task | None = None
_run_lock = threading.Lock()
_last_api_call: dict[str, float] = {}
# Separate from the request thread pool so a slow import cannot stall API handlers.
_webhook_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="custom-page-webhook")


class WebhookRejected(Exception):
    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(value: datetime) -> str:
    return value.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def _fernet() -> Fernet:
    key = hashlib.sha256(settings.SECRET_KEY.encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(key))


def encrypt_secret(value: str | None) -> str | None:
    return _fernet().encrypt(value.encode("utf-8")).decode("ascii") if value else None


def decrypt_secret(value: str | None) -> str:
    if not value:
        return ""
    try:
        return _fernet().decrypt(value.encode("ascii")).decode("utf-8")
    except (InvalidToken, ValueError):
        raise RuntimeError("The saved API credential cannot be decrypted; please save it again")


def webhook_secret_hash(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _public_http_url(raw_url: str) -> str:
    """Block local/private destinations to prevent an API connector becoming SSRF."""
    parsed = urlparse(raw_url.strip())
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ValueError("Enter a valid HTTP or HTTPS URL")
    if parsed.username or parsed.password:
        raise ValueError("Credentials must not be included in the URL")
    try:
        addresses = {item[4][0] for item in socket.getaddrinfo(parsed.hostname, parsed.port or 443)}
    except socket.gaierror as exc:
        raise ValueError("The API hostname could not be resolved") from exc
    for address in addresses:
        ip = ipaddress.ip_address(address)
        if not ip.is_global:
            raise ValueError("Private or local API addresses are not allowed")
    return raw_url.strip()


def _nested_value(item: Any, path: str) -> Any:
    current = item
    for part in [part for part in path.split(".") if part]:
        if isinstance(current, dict):
            current = current.get(part)
        else:
            return None
    return current


def _records_from_payload(payload: Any, records_path: str) -> list[dict[str, Any]]:
    records = _nested_value(payload, records_path) if records_path.strip() else payload
    if isinstance(records, dict):
        records = [records]
    if not isinstance(records, list):
        raise ValueError("The configured records path does not contain a list")
    if len(records) > 10000:
        raise ValueError("A single sync is limited to 10,000 records")
    return [item for item in records if isinstance(item, dict)]


def _map_records(records: list[dict[str, Any]], mapping: dict[str, str], columns: list[dict[str, Any]]) -> list[dict[str, Any]]:
    target_names = [str(column["name"]) for column in columns]
    result: list[dict[str, Any]] = []
    for record in records:
        values: dict[str, Any] = {}
        for target in target_names:
            source = str(mapping.get(target) or target)
            value = _nested_value(record, source)
            if isinstance(value, (dict, list)):
                value = json.dumps(value, ensure_ascii=False)
            values[target] = "" if value is None else value
        if any(str(value).strip() for value in values.values()):
            result.append(values)
    return result


def _key_identity(value: Any) -> str:
    normalized = str(value or "").strip().casefold()
    return normalized.rstrip("/") if normalized.startswith(("http://", "https://")) else normalized


def _reconcile_collection_sheet_rows(page_id: str, records: list[dict[str, Any]]) -> int:
    """Remove stale Collection rows for the store domains supplied by a source sheet.

    Collection sheet URLs are the source of truth.  Limit removal to domains in
    this provider run so a second store connection on the same custom page is
    never touched.
    """
    active_urls = {_key_identity(record.get("Collection URL", "")) for record in records}
    source_hosts = {urlparse(url).netloc.casefold() for url in active_urls if urlparse(url).netloc}
    if not source_hosts:
        return 0
    from routes.custom_pages import _get_database_dataset, _json_object

    with get_db(write=True) as conn:
        dataset, _columns = _get_database_dataset(conn, page_id)
        rows = conn.execute("SELECT id, data_json FROM custom_page_rows WHERE dataset_id=?", (dataset["id"],)).fetchall()
        stale_ids = []
        for row in rows:
            values = _json_object(row["data_json"], {})
            url = _key_identity(values.get("Collection URL", ""))
            if urlparse(url).netloc.casefold() in source_hosts and url not in active_urls:
                stale_ids.append(row["id"])
        if stale_ids:
            conn.executemany("DELETE FROM custom_page_rows WHERE id=? AND dataset_id=?", [(row_id, dataset["id"]) for row_id in stale_ids])
    return len(stale_ids)


def _apply_database_rows(
    page_id: str,
    raw_rows: list[dict[str, Any]],
    sync_mode: str,
    unique_key: str | None,
    *,
    sparse: bool = False,
    insert_missing: bool = True,
    run_id: str | None = None,
    batch_size: int = 250,
) -> dict[str, int]:
    from routes.custom_pages import _get_database_dataset, _json_object, _validate_row_values

    with get_db(write=True) as conn:
        dataset, columns = _get_database_dataset(conn, page_id)
        known_names = {str(column["name"]) for column in columns}
        prepared = [
            {str(key): value for key, value in values.items() if str(key) in known_names}
            for values in raw_rows
        ]
        validated = prepared if sparse else [_validate_row_values(columns, values) for values in prepared]
        existing_rows = conn.execute(
            "SELECT id, data_json FROM custom_page_rows WHERE dataset_id = ?", (dataset["id"],)
        ).fetchall()
        canonical_to_id: dict[str, str] = {}
        keyed_to_id: dict[str, str] = {}
        values_by_id: dict[str, dict[str, Any]] = {}
        for row in existing_rows:
            values = _json_object(row["data_json"], {})
            values_by_id[row["id"]] = values
            canonical_to_id[json.dumps(values, sort_keys=True, separators=(",", ":"))] = row["id"]
            if unique_key and str(values.get(unique_key, "")).strip():
                keyed_to_id[_key_identity(values[unique_key])] = row["id"]

        inserted = updated = skipped = 0
        for processed, values in enumerate(validated, start=1):
            key_value = _key_identity(values.get(unique_key, "")) if unique_key else ""
            if sync_mode == "upsert" and unique_key and key_value and key_value in keyed_to_id:
                row_id = keyed_to_id[key_value]
                if sparse:
                    existing = values_by_id.get(row_id, {})
                    values = _validate_row_values(columns, {**existing, **values})
                canonical = json.dumps(values, sort_keys=True, separators=(",", ":"))
                conn.execute(
                    "UPDATE custom_page_rows SET data_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    (json.dumps(values), row_id),
                )
                updated += 1
                values_by_id[row_id] = values
                canonical_to_id[canonical] = row_id
                values_by_id[row_id] = values
            elif sparse and not insert_missing:
                skipped += 1
                continue
            else:
                if sparse:
                    values = _validate_row_values(columns, values)
                canonical = json.dumps(values, sort_keys=True, separators=(",", ":"))
                if canonical in canonical_to_id:
                    skipped += 1
                    continue
                row_id = f"row-{uuid.uuid4().hex[:16]}"
                conn.execute(
                    "INSERT INTO custom_page_rows (id, dataset_id, data_json) VALUES (?, ?, ?)",
                    (row_id, dataset["id"], json.dumps(values)),
                )
                canonical_to_id[canonical] = row_id
                if unique_key and key_value:
                    keyed_to_id[key_value] = row_id
                inserted += 1
            if run_id and (processed % batch_size == 0 or processed == len(validated)):
                conn.execute(
                    """UPDATE custom_page_sync_runs SET rows_read=?, rows_inserted=?, rows_updated=?, rows_skipped=?
                       WHERE id=? AND status='running'""",
                    (processed, inserted, updated, skipped, run_id),
                )
                conn.commit()
    return {"rows_inserted": inserted, "rows_updated": updated, "rows_skipped": skipped}


def _load_connection(connection_id: str) -> dict[str, Any]:
    with get_db() as conn:
        row = conn.execute(
            """
            SELECT c.*, p.source_type, p.sources_json, p.sheet_url, p.tab_name
            FROM custom_page_connections c JOIN custom_pages p ON p.id = c.page_id
            WHERE c.id = ?
            """, (connection_id,),
        ).fetchone()
    if not row:
        raise ValueError("Connection not found")
    return dict(row)


def _sync_sheet(
    connection: dict[str, Any], config: dict[str, Any], run_id: str | None = None,
) -> dict[str, int]:
    from routes.custom_pages import _get_database_dataset, _load_sheet_source, _normalise_sources

    if connection["source_type"] == "sheet":
        sources = _normalise_sources(
            connection.get("sources_json"), connection.get("sheet_url") or "", connection.get("tab_name") or "Sheet1"
        )
        rows_read = 0
        for source in sources:
            _headers, rows = _load_sheet_source(source, force_refresh=True)
            rows_read += len(rows)
        return {"rows_read": rows_read, "rows_inserted": 0, "rows_updated": 0, "rows_skipped": 0}

    source = {
        "sheet_url": str(config.get("sheet_url") or "").strip(),
        "tab_name": str(config.get("tab_name") or "Sheet1").strip(),
        "label": str(config.get("tab_name") or "Sheet1").strip(),
    }
    headers, rows = _load_sheet_source(source, force_refresh=True)
    if str(config.get("purpose") or "") in {"tag_catalog", "klaviyo_sheet"}:
        # Tag-catalog Sheets are read and written by the shared row-workspace
        # endpoints. Klaviyo working Sheets are also shown directly as tabs.
        # Neither source may insert records or overwrite API metrics.
        return {"rows_read": len(rows), "rows_inserted": 0, "rows_updated": 0, "rows_skipped": 0}
    if not headers:
        raise ValueError("No columns were found in the selected Sheet tab")
    with get_db() as conn:
        _dataset, columns = _get_database_dataset(conn, connection["page_id"])
    mapping = config.get("mapping") if isinstance(config.get("mapping"), dict) else {}
    header_lookup = {header.strip().casefold(): header for header in headers}
    actual_mapping = {
        str(column["name"]): str(mapping.get(str(column["name"])) or header_lookup.get(str(column["name"]).casefold()) or "")
        for column in columns
    }
    actual_mapping = {target: source for target, source in actual_mapping.items() if source}
    if not actual_mapping:
        raise ValueError("The Sheet has no headers matching this page's database columns")
    mapped = [
        {target: row.get(source_header, "") for target, source_header in actual_mapping.items()}
        for row in rows
    ]
    # A Sheet connected to a provider-backed page is an enrichment source.
    # Only matched Sheet headers are written so omitted fields cannot erase
    # Shopify, GA4, GMC, or another connection's values.
    result = _apply_database_rows(
        connection["page_id"], mapped, connection["sync_mode"], connection.get("unique_key"), sparse=True,
        run_id=run_id,
    )
    return {"rows_read": len(rows), **result}


def _api_get(connection: dict[str, Any], config: dict[str, Any], page_number: int | None = None) -> Any:
    url = _public_http_url(str(config.get("url") or ""))
    requests_per_minute = min(600, max(1, int(config.get("requests_per_minute") or 60)))
    minimum_gap = 60.0 / requests_per_minute
    with _run_lock:
        delay = minimum_gap - (time.monotonic() - _last_api_call.get(connection["id"], 0.0))
        if delay > 0:
            time.sleep(delay)
        _last_api_call[connection["id"]] = time.monotonic()

    headers = {str(k): str(v) for k, v in (config.get("headers") or {}).items() if str(k).strip()}
    secret = decrypt_secret(connection.get("secret_value"))
    auth_type = config.get("auth_type")
    if auth_type == "bearer" and secret:
        headers["Authorization"] = f"Bearer {secret}"
    elif auth_type == "api_key" and secret:
        headers[str(config.get("api_key_header") or "X-API-Key")] = secret

    for attempt in range(4):
        params = None
        if page_number is not None:
            params = {str(config.get("page_parameter") or "page"): page_number}
        response = requests.get(url, headers=headers, params=params, timeout=(5, 20), allow_redirects=False)
        if response.status_code < 400:
            if len(response.content) > 10 * 1024 * 1024:
                raise ValueError("API response is larger than 10 MB")
            try:
                return response.json()
            except ValueError as exc:
                raise ValueError("API response is not valid JSON") from exc
        if response.status_code not in {429, 500, 502, 503, 504} or attempt == 3:
            raise ValueError(f"API returned HTTP {response.status_code}")
        retry_after = response.headers.get("Retry-After", "")
        try:
            delay = min(30.0, max(0.5, float(retry_after)))
        except ValueError:
            delay = min(8.0, (2 ** attempt) + random.random())
        time.sleep(delay)
    raise ValueError("API request failed")


def _ensure_api_sheet_source(connection: dict[str, Any], config: dict[str, Any]) -> dict[str, str]:
    from routes.custom_pages import _extract_spreadsheet_info, _normalise_sources
    from services.sheets import add_sheet_tab, get_sheet_titles

    sources = _normalise_sources(
        connection.get("sources_json"), connection.get("sheet_url") or "", connection.get("tab_name") or "Sheet1"
    )
    target_id = str(config.get("target_source_id") or "").strip()
    source = next((item for item in sources if item["id"] == target_id), None)
    if source:
        return source
    if not sources:
        raise ValueError("Connect a Google Sheet before adding a REST API tab")
    tab_name = str(config.get("new_tab_name") or "").strip()
    if not tab_name:
        raise ValueError("Enter a name for the new API tab")
    spreadsheet_id, _gid = _extract_spreadsheet_info(sources[0]["sheet_url"])
    if not spreadsheet_id:
        raise ValueError("The connected Google Sheet URL is invalid")
    titles = get_sheet_titles(spreadsheet_id, force_refresh=True)
    if tab_name.casefold() in {title.casefold() for title in titles}:
        raise ValueError(f'A worksheet named "{tab_name}" already exists')
    sheet_id = add_sheet_tab(spreadsheet_id, tab_name)
    if sheet_id is None:
        raise RuntimeError("Google Sheets created the API worksheet but did not return its identifier")
    target_id = f"source-api-{connection['id'].removeprefix('connection-')[:16]}"
    source = {
        "id": target_id,
        "sheet_url": f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit#gid={sheet_id}",
        "tab_name": tab_name,
        "label": tab_name,
    }
    sources.append(source)
    config["target_source_id"] = target_id
    with get_db(write=True) as conn:
        conn.execute(
            "UPDATE custom_pages SET sources_json=?, updated_at=CURRENT_TIMESTAMP WHERE id=?",
            (json.dumps(sources), connection["page_id"]),
        )
        conn.execute(
            "UPDATE custom_page_connections SET config_json=?, updated_at=CURRENT_TIMESTAMP WHERE id=?",
            (json.dumps(config), connection["id"]),
        )
    return source


def provision_api_sheet_tab(connection_id: str) -> None:
    connection = _load_connection(connection_id)
    if connection["kind"] != "api" or connection["source_type"] != "sheet":
        return
    config = json.loads(connection.get("config_json") or "{}")
    _ensure_api_sheet_source(connection, config)


def _sync_api(connection: dict[str, Any], config: dict[str, Any], run_id: str | None = None) -> dict[str, int]:
    from routes.custom_pages import (
        _a1_column, _clear_custom_sheet_cache, _extract_spreadsheet_info, _get_database_dataset,
        _load_sheet_source, _normalise_sources, _quoted_sheet_range,
    )
    provider_id = str(config.get("provider_id") or "").strip()
    if provider_id:
        from services.custom_page_providers import provider_definition, run_provider

        provider = provider_definition(provider_id)
        if not provider:
            raise ValueError("Unknown predefined data provider")
        # Provider schemas are additive. This upgrades already-created custom
        # pages when a reusable provider gains fields, without replacing user
        # columns or requiring the page to be recreated.
        provider_columns = provider.get("columns") if isinstance(provider.get("columns"), list) else []
        if provider_columns:
            with get_db(write=True) as conn:
                dataset, existing_columns = _get_database_dataset(conn, connection["page_id"])
                existing_names = {
                    str(column.get("name") or "").casefold()
                    for column in existing_columns if isinstance(column, dict)
                }
                missing_columns = [
                    column for column in provider_columns
                    if isinstance(column, dict)
                    and str(column.get("name") or "").casefold() not in existing_names
                ]
                if missing_columns:
                    conn.execute(
                        "UPDATE custom_page_datasets SET columns_json=?, updated_at=CURRENT_TIMESTAMP WHERE id=?",
                        (json.dumps([*existing_columns, *missing_columns]), dataset["id"]),
                    )
        # Pages created before collection providers retained sheet_url keep it
        # on the Semrush connection only. Reuse that page-specific source for
        # Shopify/GA4 so existing pages also filter and join by the Sheet URLs.
        collection_provider_ids = {"shopify.collections", "ga4.collections", "google_sheets.semrush_collections"}
        if provider_id in collection_provider_ids and not str(config.get("sheet_url") or "").strip():
            with get_db() as conn:
                sibling_rows = conn.execute(
                    "SELECT config_json FROM custom_page_connections WHERE page_id=? AND enabled=1",
                    (connection["page_id"],),
                ).fetchall()
            for sibling in sibling_rows:
                sibling_config = json.loads(sibling["config_json"] or "{}")
                sheet_url = str(sibling_config.get("sheet_url") or "").strip()
                if sibling_config.get("provider_id") in collection_provider_ids and sheet_url:
                    config = {**config, "sheet_url": sheet_url}
                    break
        records = run_provider(provider_id, config)
        result = _apply_database_rows(
            connection["page_id"], records, "upsert", str(provider["unique_key"]),
            sparse=True, insert_missing=bool(provider["can_insert"]), run_id=run_id,
        )
        if provider_id == "shopify.collections":
            result["rows_removed"] = _reconcile_collection_sheet_rows(connection["page_id"], records)
        return {"rows_read": len(records), **result}

    records: list[dict[str, Any]] = []
    pagination_mode = config.get("pagination_mode")
    max_pages = min(100, max(1, int(config.get("max_pages") or 10)))
    page_numbers = range(1, max_pages + 1) if pagination_mode == "page" else [None]
    for page_number in page_numbers:
        payload = _api_get(connection, config, page_number)
        page_records = _records_from_payload(payload, str(config.get("records_path") or ""))
        records.extend(page_records)
        if len(records) > 10000:
            raise ValueError("A single sync is limited to 10,000 records")
        if pagination_mode != "page" or not page_records:
            break
    mapping = config.get("mapping") if isinstance(config.get("mapping"), dict) else {}
    if connection["source_type"] == "sheet":
        from services.sheets import batch_update, write_sheet

        source = _ensure_api_sheet_source(connection, config)
        headers, existing_rows = _load_sheet_source(source, force_refresh=True)
        if not headers:
            seen_headers: set[str] = set()
            headers = []
            for record in records:
                for key in record:
                    header = str(key).strip()
                    if header and header.casefold() not in seen_headers:
                        headers.append(header[:200])
                        seen_headers.add(header.casefold())
                    if len(headers) >= 200:
                        break
                if len(headers) >= 200:
                    break
            if headers:
                spreadsheet_id, target_gid = _extract_spreadsheet_info(source["sheet_url"])
                if not spreadsheet_id:
                    raise ValueError("The connected Google Sheet URL is invalid")
                if len(headers) > 26:
                    if target_gid is None:
                        raise ValueError("The API worksheet identifier is missing")
                    batch_update(spreadsheet_id, [{"appendDimension": {
                        "sheetId": int(target_gid),
                        "dimension": "COLUMNS", "length": len(headers) - 26,
                    }}])
                write_sheet(
                    spreadsheet_id,
                    _quoted_sheet_range(source["tab_name"], f"A1:{_a1_column(len(headers) - 1)}1"),
                    [headers],
                    value_input_option="RAW",
                )
                _clear_custom_sheet_cache(spreadsheet_id, source["tab_name"])
        if not headers:
            return {"rows_read": len(records), "rows_inserted": 0, "rows_updated": 0, "rows_skipped": 0}
        mapped = _map_records(records, {}, [{"name": header} for header in headers])
        existing_canonical = {
            json.dumps([str(row.get(header, "")) for header in headers], ensure_ascii=False, separators=(",", ":"))
            for row in existing_rows
        }
        pending: list[list[str]] = []
        skipped = 0
        for row in mapped:
            values = [str(row.get(header, "")) for header in headers]
            canonical = json.dumps(values, ensure_ascii=False, separators=(",", ":"))
            if canonical in existing_canonical:
                skipped += 1
                continue
            existing_canonical.add(canonical)
            pending.append(values)
        if pending:
            spreadsheet_id, _gid = _extract_spreadsheet_info(source["sheet_url"])
            if not spreadsheet_id:
                raise ValueError("The destination Google Sheet URL is invalid")
            last_row = max([int(str(row.get("_row_id") or "1")) for row in existing_rows] or [1])
            first_row = last_row + 1
            end_row = first_row + len(pending) - 1
            end_column = _a1_column(len(headers) - 1)
            write_sheet(
                spreadsheet_id,
                _quoted_sheet_range(source["tab_name"], f"A{first_row}:{end_column}{end_row}"),
                pending,
                value_input_option="USER_ENTERED",
            )
            _clear_custom_sheet_cache(spreadsheet_id, source["tab_name"])
        return {"rows_read": len(records), "rows_inserted": len(pending), "rows_updated": 0, "rows_skipped": skipped}

    with get_db() as conn:
        _dataset, columns = _get_database_dataset(conn, connection["page_id"])
    mapped = _map_records(records, mapping, columns)
    result = _apply_database_rows(connection["page_id"], mapped, connection["sync_mode"], connection.get("unique_key"), run_id=run_id)
    return {"rows_read": len(records), **result}


def start_connection_run(connection_id: str, trigger_type: str = "manual") -> tuple[str, bool]:
    _load_connection(connection_id)
    with get_db(write=True) as conn:
        conn.execute(
            """UPDATE custom_page_sync_runs
               SET status='failed', error_message='The previous worker stopped before completing this run.',
                   completed_at=CURRENT_TIMESTAMP
               WHERE connection_id=? AND status='running'
                 AND started_at < datetime('now', '-15 minutes')""",
            (connection_id,),
        )
        running = conn.execute(
            """SELECT id FROM custom_page_sync_runs
               WHERE connection_id=? AND status='running'
               ORDER BY started_at DESC LIMIT 1""",
            (connection_id,),
        ).fetchone()
        if running:
            return str(running["id"]), False
        run_id = f"run-{uuid.uuid4().hex[:16]}"
        conn.execute(
            "INSERT INTO custom_page_sync_runs (id, connection_id, trigger_type, status) VALUES (?, ?, ?, 'running')",
            (run_id, connection_id, trigger_type),
        )
        conn.execute(
            "UPDATE custom_page_connections SET last_status='running', last_error=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=?",
            (connection_id,),
        )
    return run_id, True


def run_connection(
    connection_id: str,
    trigger_type: str = "manual",
    config_overrides: dict[str, Any] | None = None,
    run_id: str | None = None,
) -> dict[str, Any]:
    connection = _load_connection(connection_id)
    if run_id is None:
        run_id, created = start_connection_run(connection_id, trigger_type)
        if not created:
            return {"id": run_id, "status": "running", "already_running": True}
    try:
        config = json.loads(connection.get("config_json") or "{}")
        if config_overrides:
            config.update(config_overrides)
        if connection["kind"] == "sheet":
            result = _sync_sheet(connection, config, run_id=run_id)
        elif connection["kind"] == "api":
            result = _sync_api(connection, config, run_id=run_id)
        else:
            raise ValueError("Webhook connections receive data automatically and cannot be pulled")
        with get_db(write=True) as conn:
            conn.execute(
                """UPDATE custom_page_sync_runs SET status='success', rows_read=?, rows_inserted=?, rows_updated=?,
                   rows_skipped=?, completed_at=CURRENT_TIMESTAMP WHERE id=?""",
                (result["rows_read"], result["rows_inserted"], result["rows_updated"], result["rows_skipped"], run_id),
            )
            conn.execute(
                "UPDATE custom_page_connections SET last_status='success', last_error=NULL, last_run_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE id=?",
                (connection_id,),
            )
        return {"id": run_id, "status": "success", **result}
    except Exception as exc:
        message = str(exc)[:1000]
        with get_db(write=True) as conn:
            conn.execute(
                "UPDATE custom_page_sync_runs SET status='failed', error_message=?, completed_at=CURRENT_TIMESTAMP WHERE id=?",
                (message, run_id),
            )
            conn.execute(
                "UPDATE custom_page_connections SET last_status='failed', last_error=?, last_run_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE id=?",
                (message, connection_id),
            )
        raise


def _webhook_connection(webhook_token: str):
    with get_db() as conn:
        row = None
        try:
            row = conn.execute(
                """SELECT id, webhook_secret_hash FROM custom_page_connections
                   WHERE kind='webhook' AND enabled=1 AND webhook_token=?""",
                (webhook_token,),
            ).fetchone()
        except Exception:
            row = None
        if row:
            return row
        candidates = conn.execute(
            "SELECT id, config_json, webhook_secret_hash FROM custom_page_connections WHERE kind='webhook' AND enabled=1"
        ).fetchall()
    for row in candidates:
        try:
            config = json.loads(row["config_json"] or "{}")
        except (TypeError, ValueError):
            continue
        if config.get("webhook_token") == webhook_token:
            return row
    return None


def accept_webhook_delivery(
    webhook_token: str,
    secret: str | None,
    provider_event_id: str | None,
    payload: dict,
) -> dict:
    """Store one delivery and queue the import off the request thread."""
    connection = _webhook_connection(webhook_token)
    supplied_hash = webhook_secret_hash(secret or "")
    if not connection or not hmac.compare_digest(connection["webhook_secret_hash"] or "", supplied_hash):
        raise WebhookRejected(401, "Invalid webhook credentials")
    with get_db() as conn:
        recent_events = conn.execute(
            """SELECT COUNT(*) AS count FROM custom_page_webhook_events
               WHERE connection_id=? AND received_at >= datetime('now', '-1 minute')""",
            (connection["id"],),
        ).fetchone()["count"]
    if recent_events >= 120:
        raise WebhookRejected(429, "Webhook rate limit exceeded; retry in one minute")
    event_id = f"event-{uuid.uuid4().hex[:16]}"
    provider_id = provider_event_id.strip()[:200] if provider_event_id and provider_event_id.strip() else None
    try:
        with get_db(write=True) as conn:
            conn.execute(
                """INSERT INTO custom_page_webhook_events
                   (id, connection_id, provider_event_id, payload_json) VALUES (?, ?, ?, ?)""",
                (event_id, connection["id"], provider_id, json.dumps(payload)),
            )
    except Exception as exc:
        if provider_id and "UNIQUE constraint failed" in str(exc):
            return {"accepted": True, "duplicate": True}
        raise
    _webhook_executor.submit(process_webhook_event, event_id)
    return {"accepted": True, "event_id": event_id}


def process_webhook_event(event_id: str) -> None:
    with get_db() as conn:
        event = conn.execute(
            """SELECT e.*, c.page_id, c.config_json, c.sync_mode, c.unique_key
               FROM custom_page_webhook_events e JOIN custom_page_connections c ON c.id=e.connection_id
               WHERE e.id=?""", (event_id,),
        ).fetchone()
    if not event:
        return
    try:
        from routes.custom_pages import _get_database_dataset
        config = json.loads(event["config_json"] or "{}")
        payload = json.loads(event["payload_json"])
        records = _records_from_payload(payload, str(config.get("records_path") or "records"))
        with get_db() as conn:
            _dataset, columns = _get_database_dataset(conn, event["page_id"])
        mapped = _map_records(records, config.get("mapping") or {}, columns)
        result = _apply_database_rows(event["page_id"], mapped, event["sync_mode"], event["unique_key"])
        with get_db(write=True) as conn:
            conn.execute("UPDATE custom_page_webhook_events SET status='success', processed_at=CURRENT_TIMESTAMP WHERE id=?", (event_id,))
            conn.execute(
                "UPDATE custom_page_connections SET last_status='success', last_error=NULL, last_run_at=CURRENT_TIMESTAMP WHERE id=?",
                (event["connection_id"],),
            )
            conn.execute(
                """INSERT INTO custom_page_sync_runs
                   (id, connection_id, trigger_type, status, rows_read, rows_inserted, rows_updated, rows_skipped, completed_at)
                   VALUES (?, ?, 'webhook', 'success', ?, ?, ?, ?, CURRENT_TIMESTAMP)""",
                (f"run-{uuid.uuid4().hex[:16]}", event["connection_id"], len(records), result["rows_inserted"], result["rows_updated"], result["rows_skipped"]),
            )
    except Exception as exc:
        message = str(exc)[:1000]
        with get_db(write=True) as conn:
            conn.execute("UPDATE custom_page_webhook_events SET status='failed', error_message=?, processed_at=CURRENT_TIMESTAMP WHERE id=?", (message, event_id))
            conn.execute("UPDATE custom_page_connections SET last_status='failed', last_error=?, last_run_at=CURRENT_TIMESTAMP WHERE id=?", (message, event["connection_id"]))
            conn.execute(
                """INSERT INTO custom_page_sync_runs
                   (id, connection_id, trigger_type, status, error_message, completed_at)
                   VALUES (?, ?, 'webhook', 'failed', ?, CURRENT_TIMESTAMP)""",
                (f"run-{uuid.uuid4().hex[:16]}", event["connection_id"], message),
            )


async def _scheduler_loop() -> None:
    await asyncio.sleep(20)
    while True:
        try:
            now = _iso(_utc_now())
            with get_db() as conn:
                due = conn.execute(
                    """SELECT id, schedule_minutes FROM custom_page_connections
                       WHERE enabled=1 AND kind IN ('sheet','api') AND schedule_minutes>0
                       AND (next_run_at IS NULL OR next_run_at<=?) LIMIT 10""", (now,),
                ).fetchall()
            for row in due:
                next_run = _iso(_utc_now() + timedelta(minutes=max(5, int(row["schedule_minutes"]))))
                with get_db(write=True) as conn:
                    claimed = conn.execute(
                        "UPDATE custom_page_connections SET next_run_at=? WHERE id=? AND (next_run_at IS NULL OR next_run_at<=?)",
                        (next_run, row["id"], now),
                    ).rowcount
                if claimed:
                    try:
                        await asyncio.to_thread(run_connection, row["id"], "scheduled")
                    except Exception:
                        pass
        except Exception as exc:
            print(f"[CustomPageSync] scheduler error: {exc}")
        await asyncio.sleep(30)


def start_custom_page_connection_scheduler() -> None:
    global _task
    if _task is None:
        _task = asyncio.create_task(_scheduler_loop())


def stop_custom_page_connection_scheduler() -> None:
    global _task
    if _task is not None:
        _task.cancel()
        _task = None
