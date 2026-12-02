"""Read-only source transport and cached product context for inventory history.

The existing Sheets/Shopify clients own authentication. This module only calls
their read methods; inventory quantities and the source sheet are never written.

Optional INVENTORY_HISTORY_PRODUCT_OVERRIDES_JSON is a JSON object keyed by an
exact, full SKU. Each value has store, product_id, variant_id and reference.
All IDs must match an existing cached SKU mapping or a verified Shopify product.
A reference documents why the operator selected that mapping. Prefix overrides
are deliberately unsupported. Example shape (not configured):
{"full-SKU": {"store": "store code", "product_id": "numeric ID",
              "variant_id": "numeric ID", "reference": "mapping evidence"}}
"""

from __future__ import annotations

import contextlib
import json
import logging
import os
import sqlite3
import threading
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import quote, urlsplit

from database import background_sync_context, get_db
from services import inventory_history as history
from services.product_data_db import open_product_data_db
from services.sheets import get_sheet_title_by_gid, read_sheet

logger = logging.getLogger(__name__)
SPREADSHEET_ID = history.SPREADSHEET_ID
SHEET_GID = 0
REFRESH_SECONDS = history.REFRESH_SECONDS
PRODUCT_REFRESH_HOURS = 6
_refresh_lock = threading.Lock()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def ensure_source_schema(conn: sqlite3.Connection) -> None:
    conn.execute("""CREATE TABLE IF NOT EXISTS inventory_history_product_cache (
        store TEXT NOT NULL, product_id TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        last_attempt_at TEXT, fetched_at TEXT, error TEXT,
        PRIMARY KEY (store, product_id)
    )""")


def _table_exists(conn: sqlite3.Connection, name: str) -> bool:
    return bool(conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)
    ).fetchone())


def _json(value: str | None, fallback: Any) -> Any:
    try:
        return json.loads(value or "")
    except (ValueError, TypeError):
        return fallback


def _safe_url(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = urlsplit(value.strip())
        if parsed.scheme == "https" and parsed.hostname and not parsed.username and not parsed.password:
            return value.strip()
    except ValueError:
        pass
    return None


def _overrides() -> dict[str, dict]:
    raw = _json(os.getenv("INVENTORY_HISTORY_PRODUCT_OVERRIDES_JSON"), {})
    if not isinstance(raw, dict):
        return {}
    result = {}
    for sku, value in raw.items():
        if not isinstance(sku, str) or not sku.strip() or not isinstance(value, dict):
            continue
        store = value.get("store")
        product_id = str(value.get("product_id") or "")
        variant_id = str(value.get("variant_id") or "")
        reference = value.get("reference")
        if (isinstance(store, str) and store.strip() and product_id.isdecimal()
                and variant_id.isdecimal() and isinstance(reference, str) and reference.strip()):
            result[sku.strip()] = {"store": store.strip().upper(), "product_id": product_id,
                                  "variant_id": variant_id, "reference": reference.strip()}
    return result


def _chunks(values: list, size: int = 400):
    for offset in range(0, len(values), size):
        yield values[offset:offset + size]


def _cached_variants(conn: sqlite3.Connection, skus: list[str], variant_ids: list[str] | None = None) -> dict[str, list[dict]]:
    result: dict[str, list[dict]] = defaultdict(list)
    if not _table_exists(conn, "product_variants"):
        return result
    seen = set()
    for field, values in (("sku", skus), ("variant_id", variant_ids or [])):
        for chunk in _chunks(values):
            placeholders = ",".join("?" for _ in chunk)
            for row in conn.execute(f"""SELECT store_name, product_id, variant_id, sku,
                    title, option1, option2, option3, inventory_quantity, updated_at
                    FROM product_variants WHERE {field} IN ({placeholders})""", chunk):
                value = dict(row)
                value["store_name"] = str(value["store_name"]).upper()
                value["product_id"] = str(value["product_id"])
                value["variant_id"] = str(value["variant_id"])
                identity = (value["store_name"], value["product_id"], value["variant_id"], value["sku"])
                if identity in seen:
                    continue
                seen.add(identity)
                result[value["sku"]].append(value)
    return result


def _valid_product_payload(product: Any, product_id: str) -> bool:
    if not isinstance(product, dict) or str(product.get("id")) != product_id:
        return False
    if any(product.get(field) is not None and not isinstance(product[field], str)
           for field in ("title", "vendor")):
        return False
    options = product.get("options")
    if not isinstance(options, list) or any(
            not isinstance(option, dict) or not isinstance(option.get("name"), str)
            or not isinstance(option.get("values"), list)
            or any(not isinstance(value, str) for value in option["values"])
            for option in options):
        return False
    variants = product.get("variants")
    if not isinstance(variants, list) or any(
            not isinstance(variant, dict) or not isinstance(variant.get("sku"), (str, type(None)))
            for variant in variants):
        return False
    variant_ids = [str(variant.get("id") or "") for variant in variants]
    return all(value.isdecimal() for value in variant_ids) and len(variant_ids) == len(set(variant_ids))


def _product_cache(conn: sqlite3.Connection) -> dict[tuple[str, str], dict]:
    if not _table_exists(conn, "inventory_history_product_cache"):
        return {}
    result = {}
    for row in conn.execute("SELECT * FROM inventory_history_product_cache"):
        payload = _json(row["payload_json"], {})
        valid = _valid_product_payload(payload, row["product_id"])
        invalid_payload = bool(row["fetched_at"] and not valid)
        # Older imports may already contain malformed vendor data. Do not let
        # it break reads, claim verified details, or delay its next refresh.
        result[(row["store"], row["product_id"])] = {
            "payload": payload if valid else {},
            "fetched_at": row["fetched_at"] if valid else None,
            "last_attempt_at": row["last_attempt_at"],
            "error": row["error"] or ("Saved Shopify product details are unavailable" if invalid_payload else None),
            "invalid_payload": invalid_payload,
        }
    return result


def _observed_at(value: str | None) -> datetime:
    try:
        parsed = datetime.fromisoformat((value or "").replace("Z", "+00:00"))
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
    except (ValueError, TypeError):
        return datetime.min.replace(tzinfo=timezone.utc)


def _mapping_candidates(conn: sqlite3.Connection, skus: list[str]) -> dict[str, list[dict]]:
    cache = _product_cache(conn)
    cached_ids = {str(variant.get("id") or "") for cached in cache.values()
                  for variant in cached["payload"].get("variants", []) if variant.get("sku") in skus}
    shared = _cached_variants(conn, skus, sorted(cached_ids))
    candidates = defaultdict(list, {sku: list(shared[sku]) for sku in skus})
    by_id = {(row["store_name"], row["variant_id"]): row for rows in shared.values() for row in rows}
    requested = set(skus)
    # A product read by this importer can also confirm a full SKU that has not
    # yet been picked up by the shared product-variant synchronization job.
    for (store, product_id), cached in cache.items():
        if not cached.get("fetched_at") or not cached["payload"].get("id"):
            continue
        stamp = _observed_at(cached["fetched_at"])
        # A successful complete product observation supersedes older shared
        # rows even when a previously seen SKU was deleted or renamed.
        for sku in skus:
            candidates[sku] = [row for row in candidates[sku] if (
                (row["store_name"], row["product_id"]) != (store, product_id)
                or _observed_at(row.get("updated_at")) > stamp)]
        for variant in cached["payload"].get("variants", []):
            sku = variant.get("sku")
            if sku not in requested:
                continue
            newer = by_id.get((store, str(variant.get("id") or "")))
            if newer and _observed_at(newer.get("updated_at")) > stamp:
                # This also prevents an old cached SKU being resurrected when
                # the shared cache has a later name for the same variant ID.
                continue
            candidate = {**variant, "store_name": store, "product_id": product_id,
                         "variant_id": str(variant.get("id") or ""),
                         "updated_at": cached["fetched_at"]}
            old = [row for row in candidates[sku] if not (
                row["store_name"] == store and row["product_id"] == product_id
                and row["variant_id"] == candidate["variant_id"])]
            candidates[sku] = old + [candidate]
    for sku, override in _overrides().items():
        if sku in requested:
            candidates[sku] = [row for row in candidates[sku] if (
                row["store_name"] == override["store"]
                and row["product_id"] == override["product_id"]
                and row["variant_id"] == override["variant_id"])]
    return candidates


def _catalog_context(keys: set[tuple[str, str]]) -> dict[tuple[str, str], dict]:
    """Batch-read the existing product mapping; never make a vendor request."""
    result = {key: {} for key in keys}
    if not keys:
        return result
    try:
        with contextlib.closing(open_product_data_db()) as catalog:
            ids = sorted({pid for _, pid in keys})
            if _table_exists(catalog, "products"):
                for chunk in _chunks(ids):
                    marks = ",".join("?" for _ in chunk)
                    for row in catalog.execute(f"""SELECT product_id, store_name, title,
                            vendor, image_url, handle, updated_at FROM products
                            WHERE product_id IN ({marks})""", chunk):
                        key = (str(row["store_name"]).upper(), str(row["product_id"]))
                        if key in result:
                            result[key].update(dict(row))
            # These are the same four explicitly keyed mappings used by the
            # product dashboard; no store is inferred from an arbitrary style.
            for store, prefix in (("TDO", "tdo"), ("WDO", "wdo"), ("KOS", "kos"), ("IM", "im")):
                store_ids = [pid for candidate_store, pid in keys if candidate_store == store]
                for chunk in _chunks(store_ids):
                    marks = ",".join("?" for _ in chunk)
                    for row in catalog.execute(f"""SELECT style, {prefix}_product_id AS product_id,
                            {prefix}_admin_link AS admin_link, {prefix}_store_link AS store_link
                            FROM dashboard WHERE {prefix}_product_id IN ({marks})""", chunk):
                        key = (store, str(row["product_id"]))
                        entry = result[key]
                        if not entry.get("admin_link"):
                            entry["admin_link"] = row["admin_link"]
                        if not entry.get("store_link"):
                            entry["store_link"] = row["store_link"]
                        entry.setdefault("dashboard_styles", set()).add(str(row["style"]))
    except (sqlite3.Error, RuntimeError, OSError):
        logger.warning("Inventory history product catalog is unavailable")
    return result


def _quantity(value: Any) -> int | float | None:
    # Do not coerce NULL/empty/untracked stock to zero.
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
        if not (-float("inf") < number < float("inf")):
            return None
        return int(number) if number.is_integer() else number
    except (ValueError, TypeError):
        return None


def get_products(conn: sqlite3.Connection, style: str) -> dict:
    scopes = list(conn.execute("""SELECT DISTINCT sku,
        json_extract(payload_json, '$.store_location_raw') AS store_location
        FROM inventory_history_events WHERE style=? AND current=1 ORDER BY sku""", (style,)))
    skus = sorted({row["sku"] for row in scopes})
    response = {"style": style, "status": "unmatched", "message": "No confirmed product match",
                "product": None, "matched_skus": [], "unmatched_skus": list(skus)}
    if not skus:
        return response
    recorded_stores = defaultdict(set)
    for row in scopes:
        store, _ = history.recorded_scope(row["store_location"] or "")
        if store:
            recorded_stores[row["sku"]].add(store.upper())
    # A full SKU is not globally unique across stores. Recorded evidence takes
    # precedence over a coincidental match or an override for another store.
    if any(len(stores) > 1 for stores in recorded_stores.values()):
        response["status"] = "ambiguous"
        return response
    candidates = _mapping_candidates(conn, skus)
    for sku, stores in recorded_stores.items():
        candidates[sku] = [row for row in candidates[sku] if row["store_name"] in stores]
    ambiguous = any(len(rows) > 1 for rows in candidates.values())
    keys = {(row["store_name"], row["product_id"])
            for rows in candidates.values() for row in rows}
    if ambiguous or len(keys) > 1:
        response["status"] = "ambiguous"
        return response
    if not keys:
        return response
    key = next(iter(keys))
    # A broad prefix is only a grouping key. Every SKU must independently match
    # the same product before the style can have a single product preview.
    matched = [sku for sku in skus if len(candidates[sku]) == 1]
    missing = [sku for sku in skus if sku not in matched]
    response.update(matched_skus=matched, unmatched_skus=missing)
    if missing:
        return response
    store, product_id = key
    context = _catalog_context({key}).get(key, {})
    cached = _product_cache(conn).get(key, {})
    product = cached.get("payload", {})
    fetched_at = cached.get("fetched_at")
    verified = bool(product and fetched_at and not cached.get("error")
                    and not _needs_refresh(cached, datetime.now(timezone.utc)))
    option_defs = [option for option in product.get("options", [])
                   if isinstance(option, dict) and option.get("name")]
    options = [{"name": str(option["name"]),
                "values": [str(value) for value in option.get("values", [])]}
               for option in option_defs]
    variants = []
    for sku in skus:
        row = candidates[sku][0]
        # Option names come only from the verified product definition; values
        # and quantity share the selected variant's freshest observation.
        live_options = [{"name": str(option["name"]), "value": str(row.get(f"option{option.get('position')}") or "")}
                        for option in option_defs if row.get(f"option{option.get('position')}") is not None]
        quantity = _quantity(row.get("inventory_quantity"))
        if "inventory_management" in row and not row.get("inventory_management"):
            quantity = None
        variants.append({"sku": sku, "variant_id": row["variant_id"], "options": live_options,
                         "current_quantity": quantity, "location": "All Shopify locations (total)",
                         "fetched_at": row.get("updated_at")})
    dashboard_styles = context.get("dashboard_styles", set())
    dashboard_style = style if style in dashboard_styles else (
        next(iter(dashboard_styles)) if len(dashboard_styles) == 1 else None)
    image = product.get("image") or {}
    image_url = image.get("src") if isinstance(image, dict) else None
    if not image_url and _table_exists(conn, "product_images"):
        image_row = conn.execute("""SELECT src FROM product_images WHERE UPPER(store_name)=?
            AND product_id=? ORDER BY position LIMIT 1""", key).fetchone()
        image_url = image_row[0] if image_row else None
    response.update(status="matched", message="Matched by full variant SKU", product={
        "store": store, "product_id": product_id,
        "title": product.get("title") or context.get("title") or "Matched Shopify product",
        "vendor": product.get("vendor") or context.get("vendor") or None,
        "image_url": _safe_url(image_url or context.get("image_url")), "options": options,
        "variants": variants, "links": {
            "admin": _safe_url(context.get("admin_link")),
            "storefront": _safe_url(context.get("store_link")),
            "dashboard": f"/products?style={quote(dashboard_style, safe='')}" if dashboard_style else None,
        }, "fetched_at": fetched_at or context.get("updated_at"),
        "metadata_status": "verified" if verified else "cached",
        "message": ("Shopify details could not be refreshed. Showing saved details." if cached.get("error")
                    else "Showing saved Shopify details." if not verified else None),
    })
    return response


def _needs_refresh(cached: dict | None, now: datetime) -> bool:
    if not cached or not cached.get("fetched_at"):
        return True
    try:
        fetched = datetime.fromisoformat(cached["fetched_at"].replace("Z", "+00:00"))
        if fetched.tzinfo is None:
            fetched = fetched.replace(tzinfo=timezone.utc)
        return fetched < now - timedelta(hours=PRODUCT_REFRESH_HOURS)
    except (ValueError, TypeError):
        return True


def source_details(conn: sqlite3.Connection) -> dict:
    cached = list(_product_cache(conn).values())
    successful = [entry for entry in cached if entry.get("fetched_at")]
    last_success = max((entry["fetched_at"] for entry in successful), default=None)
    last_attempt = max((entry["last_attempt_at"] for entry in cached if entry.get("last_attempt_at")), default=None)
    stale = any(entry.get("error") or _needs_refresh(entry, datetime.now(timezone.utc)) for entry in cached)
    status = "not_connected" if not successful else "stale" if stale else "connected"
    error = ("Shopify details could not be refreshed. Saved details remain available."
             if any(entry.get("error") for entry in cached)
             else "No confirmed Shopify product details have been refreshed yet." if not successful else None)
    return {**history.get_source(conn), "refresh_in_progress": _refresh_lock.locked(),
            "shopify": {"status": status, "last_attempt_at": last_attempt,
                        "last_success_at": last_success, "error": error}}


def refresh_product_cache() -> dict:
    """Refresh each mapped product at most once; all vendor calls stay outside DB locks."""
    from services.shopify_service import get_product

    with get_db() as conn:
        skus = [row[0] for row in conn.execute(
            "SELECT DISTINCT sku FROM inventory_history_events WHERE current=1")]
        candidates = _mapping_candidates(conn, skus)
        keys = {(rows[0]["store_name"], rows[0]["product_id"])
                for rows in candidates.values() if len(rows) == 1}
        # Explicit overrides can acquire missing catalog context, but they only
        # become matches after the returned full SKU and variant IDs agree.
        keys.update((value["store"], value["product_id"]) for sku, value in _overrides().items() if sku in skus)
        cached = _product_cache(conn)
        # A damaged cached SKU cannot identify its product again. The stored
        # product key still permits a fresh read to recover that observation.
        keys.update(key for key, entry in cached.items() if entry["invalid_payload"])
    counts = {"refreshed": 0, "failed": 0, "cached": 0}
    now = datetime.now(timezone.utc)
    for store, product_id in sorted(keys):
        if not _needs_refresh(cached.get((store, product_id)), now):
            counts["cached"] += 1
            continue
        fetched_at = _now()
        try:
            product = get_product(store, product_id)
            if not _valid_product_payload(product, product_id):
                raise ValueError("Incomplete product response")
            # Only retain the display fields. Descriptions and unrelated vendor
            # payloads are neither needed nor sent through the history API.
            payload = {field: product.get(field) for field in ("id", "title", "vendor", "image", "options")}
            payload["variants"] = [{field: variant.get(field) for field in (
                "id", "sku", "title", "option1", "option2", "option3", "inventory_quantity", "inventory_management")}
                for variant in product["variants"]]
            with background_sync_context(), get_db() as conn:
                ensure_source_schema(conn)
                conn.execute("""INSERT INTO inventory_history_product_cache
                    (store,product_id,payload_json,last_attempt_at,fetched_at,error) VALUES(?,?,?,?,?,NULL)
                    ON CONFLICT(store,product_id) DO UPDATE SET payload_json=excluded.payload_json,
                    last_attempt_at=excluded.last_attempt_at,fetched_at=excluded.fetched_at,error=NULL""",
                    (store, product_id, json.dumps(payload, ensure_ascii=False), fetched_at, fetched_at))
            counts["refreshed"] += 1
        except Exception as exc:
            logger.warning("Inventory history product refresh failed (%s)", type(exc).__name__)
            with background_sync_context(), get_db() as conn:
                ensure_source_schema(conn)
                conn.execute("""INSERT INTO inventory_history_product_cache
                    (store,product_id,last_attempt_at,error) VALUES(?,?,?,?)
                    ON CONFLICT(store,product_id) DO UPDATE SET
                    last_attempt_at=excluded.last_attempt_at,error=excluded.error""",
                    (store, product_id, fetched_at, "Shopify details could not be refreshed"))
            counts["failed"] += 1
    return counts


def refresh_history(*, enrich: bool = True) -> dict:
    if not _refresh_lock.acquire(blocking=False):
        with get_db() as conn:
            return source_details(conn)
    attempted_at = _now()
    try:
        with background_sync_context(), get_db() as conn:
            history.ensure_schema(conn)
            ensure_source_schema(conn)
        try:
            title = get_sheet_title_by_gid(SPREADSHEET_ID, SHEET_GID)
            if not title:
                raise ValueError("The inventory source worksheet is unavailable")
            source_range = "'" + title.replace("'", "''") + "'!A:N"
            rows = read_sheet(SPREADSHEET_ID, source_range, value_render_option="FORMATTED_VALUE")
            fetched_at = _now()
            with background_sync_context(), get_db() as conn:
                counts = history.import_rows(conn, rows, refreshed_at=fetched_at)
                history.mark_sync(conn, status="connected", last_attempt_at=attempted_at,
                                  last_success_at=fetched_at, error=None, counts=counts)
        except Exception as exc:
            logger.warning("Inventory history sheet refresh failed (%s)", type(exc).__name__)
            with background_sync_context(), get_db() as conn:
                old = history.get_source(conn)
                history.mark_sync(conn, status="stale" if old.get("last_success_at") else "not_connected",
                                  last_attempt_at=attempted_at,
                                  error="Inventory history could not be refreshed. Saved history is still available.")
                return source_details(conn)
        enrichment = None
        if enrich:
            try:
                enrichment = refresh_product_cache()
            except Exception as exc:
                logger.warning("Inventory history product context unavailable (%s)", type(exc).__name__)
                enrichment = {"status": "unavailable"}
        with get_db() as conn:
            return {**source_details(conn), "enrichment": enrichment}
    finally:
        _refresh_lock.release()
