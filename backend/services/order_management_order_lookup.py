"""Cached Vendor/Store enrichment for Order custom-page rows.

Order rows originate in Google Sheets but do not consistently carry commerce
metadata.  Resolve that metadata by order number without putting remote
Shopify calls on the page-load path: local application caches are read
synchronously, and missing/stale orders are refreshed in bounded background
batches.
"""
from __future__ import annotations

import json
import logging
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable

from database import get_db


_LOG = logging.getLogger(__name__)
_SCHEMA_LOCK = threading.Lock()
_SCHEMA_READY = False
_WORK_LOCK = threading.Lock()
_PENDING: dict[str, str] = {}
_IN_FLIGHT: set[str] = set()
_WORKER_RUNNING = False
_CACHE_TTL = timedelta(hours=12)
_LOOKUP_VERSION = 2
_LIVE_BATCH_SIZE = 5
_LIVE_WORK_SIZE = 100
_SHOPIFY_STORES = ("TDO", "WDO", "KOS", "IA")
_DISPLAY_STORE = {"IA": "IM"}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _order_key(value: Any) -> str:
    order_number = str(value or "").strip().lstrip("#")
    return order_number.casefold() if 0 < len(order_number) <= 100 else ""


def _display_order(value: Any) -> str:
    return str(value or "").strip().lstrip("#")


def _normalise_store(value: Any) -> str:
    label = " ".join(str(value or "").strip().split())
    key = label.casefold().replace("-", " ").replace("_", " ")
    aliases = {
        "tdo": "TDO", "the dress outlet": "TDO", "thedressoutlet": "TDO",
        "wdo": "WDO", "wholesale dress outlet": "WDO", "wholesaledressoutlet": "WDO",
        "kos": "KOS", "kos couture": "KOS", "discount dresses": "KOS", "discountdresses": "KOS",
        "ia": "IM", "im": "IM", "immediate apparel": "IM", "immediateapparel": "IM",
        "faire": "Faire", "faire im": "Faire IM",
    }
    return aliases.get(key, label)


def _clean_values(values: Iterable[Any], *, stores: bool = False) -> list[str]:
    result: dict[str, str] = {}
    for raw in values:
        value = _normalise_store(raw) if stores else " ".join(str(raw or "").strip().split())
        if value:
            result.setdefault(value.casefold(), value)
    return sorted(result.values(), key=str.casefold)


def _decode_list(value: Any) -> list[str]:
    try:
        decoded = json.loads(str(value or "[]"))
    except (TypeError, ValueError):
        return []
    return [str(item) for item in decoded] if isinstance(decoded, list) else []


def _fresh(value: Any) -> bool:
    try:
        checked = datetime.fromisoformat(str(value or "").replace("Z", "+00:00"))
        if checked.tzinfo is None:
            checked = checked.replace(tzinfo=timezone.utc)
        return datetime.now(timezone.utc) - checked.astimezone(timezone.utc) < _CACHE_TTL
    except ValueError:
        return False


def ensure_schema() -> None:
    global _SCHEMA_READY
    if _SCHEMA_READY:
        return
    with _SCHEMA_LOCK:
        if _SCHEMA_READY:
            return
        with get_db(write=True) as conn:
            conn.execute("""
                CREATE TABLE IF NOT EXISTS order_management_order_lookup (
                    order_key TEXT PRIMARY KEY,
                    order_number TEXT NOT NULL,
                    stores_json TEXT NOT NULL DEFAULT '[]',
                    vendors_json TEXT NOT NULL DEFAULT '[]',
                    lookup_version INTEGER NOT NULL DEFAULT 0,
                    checked_at TEXT NOT NULL DEFAULT '',
                    updated_at TEXT NOT NULL
                )
            """)
            columns = {str(row["name"]) for row in conn.execute("PRAGMA table_info(order_management_order_lookup)")}
            if "lookup_version" not in columns:
                conn.execute("ALTER TABLE order_management_order_lookup ADD COLUMN lookup_version INTEGER NOT NULL DEFAULT 0")
        _SCHEMA_READY = True


def _chunks(values: list[str], size: int = 300) -> Iterable[list[str]]:
    for start in range(0, len(values), size):
        yield values[start:start + size]


def _cached(keys: list[str]) -> dict[str, dict[str, Any]]:
    if not keys:
        return {}
    result: dict[str, dict[str, Any]] = {}
    with get_db() as conn:
        for batch in _chunks(keys):
            marks = ",".join("?" for _ in batch)
            for row in conn.execute(
                f"SELECT order_key,order_number,stores_json,vendors_json,lookup_version,checked_at FROM order_management_order_lookup WHERE order_key IN ({marks})",
                batch,
            ):
                result[str(row["order_key"])] = {
                    "order_number": str(row["order_number"]),
                    "stores": _clean_values(_decode_list(row["stores_json"]), stores=True),
                    "vendors": _clean_values(_decode_list(row["vendors_json"])),
                    "lookup_version": int(row["lookup_version"] or 0),
                    "checked_at": str(row["checked_at"] or ""),
                }
    return result


def _table_columns(conn: Any, table: str) -> set[str]:
    exists = conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone()
    return {str(row["name"]) for row in conn.execute(f"PRAGMA table_info({table})")} if exists else set()


def _vendors_from_json(value: Any) -> list[str]:
    try:
        payload = json.loads(str(value or "{}"))
    except (TypeError, ValueError):
        return []
    vendors: list[str] = []

    def visit(item: Any) -> None:
        if isinstance(item, dict):
            for key, nested in item.items():
                field = " ".join(str(key).replace("_", " ").split()).casefold()
                if field in {"vendor", "supplier", "brand vendor"} and not isinstance(nested, (dict, list)):
                    vendors.append(str(nested or ""))
                elif isinstance(nested, (dict, list)):
                    visit(nested)
        elif isinstance(item, list):
            for nested in item:
                visit(nested)

    visit(payload)
    return _clean_values(vendors)


def _local_facets(orders: dict[str, str]) -> dict[str, dict[str, list[str]]]:
    """Read only existing local caches; never perform network I/O here."""
    facets = {key: {"stores": [], "vendors": []} for key in orders}
    if not facets:
        return facets

    def merge(raw_order: Any, *, store: Any = "", vendors: Iterable[Any] = ()) -> None:
        key = _order_key(raw_order)
        if key not in facets:
            return
        facets[key]["stores"] = _clean_values([*facets[key]["stores"], store], stores=True)
        facets[key]["vendors"] = _clean_values([*facets[key]["vendors"], *vendors])

    keys = list(orders)
    with get_db() as conn:
        sources = (
            ("shopify_orders_cache", "order_number"),
            ("shipstation_source_records_v2", "order_number"),
            ("shipstation_live_facts_v1", "order_number"),
            ("shipstation_order_issues", "order_number"),
            ("shopify_refunds", "order_name"),
            ("sop_oos_cases", "order_number"),
            ("custom_page_shipping_orders", "order_number"),
        )
        for table, order_column in sources:
            columns = _table_columns(conn, table)
            if order_column not in columns:
                continue
            selected = [order_column]
            selected.extend(column for column in ("store", "store_name", "vendor", "rows_json", "payload_json", "record_json", "items_json") if column in columns)
            for batch in _chunks(keys):
                marks = ",".join("?" for _ in batch)
                normalised = f"LOWER(LTRIM(TRIM(CAST({order_column} AS TEXT)), '#'))"
                for row in conn.execute(f"SELECT {','.join(selected)} FROM {table} WHERE {normalised} IN ({marks})", batch):
                    store = row["store"] if "store" in columns else row["store_name"] if "store_name" in columns else ""
                    if table == "shopify_orders_cache":
                        store = "TDO"
                    vendors = [row["vendor"]] if "vendor" in columns else []
                    for json_column in ("rows_json", "payload_json", "record_json", "items_json"):
                        if json_column in columns:
                            vendors.extend(_vendors_from_json(row[json_column]))
                    merge(row[order_column], store=store, vendors=vendors)
    return facets


def _save_facets(orders: dict[str, str], facets: dict[str, dict[str, list[str]]], checked_at: str) -> None:
    timestamp = _now()
    with get_db(write=True) as conn:
        for key, order_number in orders.items():
            value = facets.get(key, {"stores": [], "vendors": []})
            conn.execute("""
                INSERT INTO order_management_order_lookup
                    (order_key,order_number,stores_json,vendors_json,lookup_version,checked_at,updated_at)
                VALUES (?,?,?,?,?,?,?)
                ON CONFLICT(order_key) DO UPDATE SET
                    order_number=excluded.order_number,
                    stores_json=excluded.stores_json,
                    vendors_json=excluded.vendors_json,
                    lookup_version=excluded.lookup_version,
                    checked_at=excluded.checked_at,
                    updated_at=excluded.updated_at
            """, (
                key, order_number,
                json.dumps(_clean_values(value.get("stores", []), stores=True), ensure_ascii=False),
                json.dumps(_clean_values(value.get("vendors", [])), ensure_ascii=False),
                _LOOKUP_VERSION, checked_at, timestamp,
            ))


def _shopify_store_facets(store: str, orders: dict[str, str]) -> dict[str, dict[str, list[str]]]:
    """Resolve exact order names for one store in cost-bounded GraphQL batches."""
    # Import from the package namespace: its split modules intentionally share
    # globals, including the credential loader used by this GraphQL helper.
    from services.customer_master_service import _draft_graphql

    found: dict[str, dict[str, list[str]]] = {}
    items = list(orders.items())
    for start in range(0, len(items), _LIVE_BATCH_SIZE):
        batch = items[start:start + _LIVE_BATCH_SIZE]
        variables: dict[str, str] = {}
        declarations: list[str] = []
        selections: list[str] = []
        for index, (_, order_number) in enumerate(batch):
            variable = f"q{index}"
            variables[variable] = f"name:#{order_number}"
            declarations.append(f"${variable}: String!")
            selections.append(
                f"o{index}: orders(first: 1, query: ${variable}) "
                "{ edges { node { name lineItems(first: 100) { edges { node { vendor } } } } } }"
            )
        body = _draft_graphql(store, f"query({', '.join(declarations)}) {{ {' '.join(selections)} }}", variables)
        if body is None:
            raise RuntimeError(f"Shopify order lookup failed for {store}")
        data = (body or {}).get("data") or {}
        for index, (expected_key, _) in enumerate(batch):
            for edge in ((data.get(f"o{index}") or {}).get("edges") or []):
                node = edge.get("node") or {}
                if _order_key(node.get("name")) != expected_key:
                    continue
                vendors = [
                    (line.get("node") or {}).get("vendor")
                    for line in ((node.get("lineItems") or {}).get("edges") or [])
                ]
                found[expected_key] = {
                    "stores": [_DISPLAY_STORE.get(store, store)],
                    "vendors": _clean_values(vendors),
                }
                break
    return found


def _shopify_store_order_lines(
    store: str,
    orders: dict[str, tuple[str, set[str]]],
) -> dict[tuple[str, str], dict[str, str]]:
    """Return exact Order # + SKU matches for one Shopify store."""
    from services.customer_master_service import _draft_graphql

    found: dict[tuple[str, str], dict[str, str]] = {}
    items = list(orders.items())
    for start in range(0, len(items), _LIVE_BATCH_SIZE):
        batch = items[start:start + _LIVE_BATCH_SIZE]
        variables: dict[str, str] = {}
        declarations: list[str] = []
        selections: list[str] = []
        for index, (_, (order_number, _)) in enumerate(batch):
            variable = f"q{index}"
            variables[variable] = f"name:#{order_number}"
            declarations.append(f"${variable}: String!")
            selections.append(
                f"o{index}: orders(first: 1, query: ${variable}) "
                "{ edges { node { name createdAt lineItems(first: 100) { edges { node { "
                "sku vendor image { url } "
                "discountedUnitPriceSet { shopMoney { amount currencyCode } } "
                "originalUnitPriceSet { shopMoney { amount currencyCode } } "
                "} } } } } }"
            )
        body = _draft_graphql(store, f"query({', '.join(declarations)}) {{ {' '.join(selections)} }}", variables)
        if body is None:
            raise RuntimeError(f"Shopify order-line lookup failed for {store}")
        data = (body or {}).get("data") or {}
        for index, (expected_order, (_, requested_skus)) in enumerate(batch):
            for edge in ((data.get(f"o{index}") or {}).get("edges") or []):
                node = edge.get("node") or {}
                if _order_key(node.get("name")) != expected_order:
                    continue
                for line_edge in ((node.get("lineItems") or {}).get("edges") or []):
                    line = line_edge.get("node") or {}
                    sku_key = str(line.get("sku") or "").strip().casefold()
                    if sku_key in requested_skus:
                        money = ((line.get("discountedUnitPriceSet") or {}).get("shopMoney") or {})
                        if money.get("amount") in (None, ""):
                            money = ((line.get("originalUnitPriceSet") or {}).get("shopMoney") or {})
                        found[(expected_order, sku_key)] = {
                            "store": _DISPLAY_STORE.get(store, store),
                            "vendor": " ".join(str(line.get("vendor") or "").strip().split()),
                            "order_date": str(node.get("createdAt") or "")[:10],
                            "price": str(money.get("amount") or ""),
                            "image_url": str((line.get("image") or {}).get("url") or "").strip(),
                        }
                break
    return found


def exact_order_line_facets(
    order_skus: Iterable[tuple[Any, Any]],
) -> tuple[dict[tuple[str, str], dict[str, str]], bool]:
    """Resolve exact Shopify Store/Vendor values without cross-SKU fallback.

    Stores are checked in the existing configured priority. Once every requested
    SKU for an order is found, that order is omitted from later store queries.
    The boolean is false when any store lookup failed, allowing callers to retry
    unresolved rows instead of caching a transient failure.
    """
    pending: dict[str, tuple[str, set[str]]] = {}
    for raw_order, raw_sku in order_skus:
        order_key = _order_key(raw_order)
        sku_key = str(raw_sku or "").strip().casefold()
        if not order_key or not sku_key:
            continue
        order_number, skus = pending.setdefault(order_key, (_display_order(raw_order), set()))
        skus.add(sku_key)

    result: dict[tuple[str, str], dict[str, str]] = {}
    complete = True
    for store in _SHOPIFY_STORES:
        if not pending:
            break
        try:
            result.update(_shopify_store_order_lines(store, pending))
        except Exception as exc:
            complete = False
            _LOG.warning("Exact order-line lookup failed for %s (%s)", store, type(exc).__name__)
            continue
        pending = {
            order_key: (order_number, {
                sku for sku in skus if (order_key, sku) not in result
            })
            for order_key, (order_number, skus) in pending.items()
        }
        pending = {key: value for key, value in pending.items() if value[1]}
    return result, complete


def _refresh_live(orders: dict[str, str]) -> None:
    cached = _cached(list(orders))
    facets: dict[str, dict[str, list[str]]] = {}
    for key in orders:
        facets[key] = {
            "stores": _clean_values(cached.get(key, {}).get("stores") or [], stores=True),
            "vendors": _clean_values(cached.get(key, {}).get("vendors") or []),
        }

    store_orders: dict[str, dict[str, str]] = {store: {} for store in _SHOPIFY_STORES}
    for key, order_number in orders.items():
        known = {store.casefold() for store in facets[key]["stores"]}
        candidates = [
            store for store in _SHOPIFY_STORES
            if not known or _DISPLAY_STORE.get(store, store).casefold() in known
        ]
        for store in candidates or _SHOPIFY_STORES:
            store_orders[store][key] = order_number

    lookup_failed = False
    with ThreadPoolExecutor(max_workers=len(_SHOPIFY_STORES)) as executor:
        futures = {
            executor.submit(_shopify_store_facets, store, values): store
            for store, values in store_orders.items() if values
        }
        for future in as_completed(futures):
            store = futures[future]
            try:
                live = future.result()
            except Exception as exc:
                lookup_failed = True
                _LOG.warning("Order facet lookup failed for %s (%s)", store, type(exc).__name__)
                continue
            for key, value in live.items():
                facets[key]["stores"] = _clean_values([*facets[key]["stores"], *value["stores"]], stores=True)
                facets[key]["vendors"] = _clean_values([*facets[key]["vendors"], *value["vendors"]])
            if live:
                # Make each completed store available to cache-only page reads
                # while the remaining stores continue in parallel.
                _save_facets(orders, facets, "")
    # A failed store must not turn an empty result into a fresh 12-hour cache.
    # Keep locally known values, but leave the batch stale so the next read can
    # retry Shopify after a transient credential/network/API failure.
    _save_facets(orders, facets, "" if lookup_failed else _now())


def _worker() -> None:
    global _WORKER_RUNNING
    try:
        while True:
            with _WORK_LOCK:
                batch = dict(list(_PENDING.items())[:_LIVE_WORK_SIZE])
                for key in batch:
                    _PENDING.pop(key, None)
                _IN_FLIGHT.update(batch)
            if not batch:
                return
            try:
                _refresh_live(batch)
            except Exception as exc:
                _LOG.warning("Order facet background refresh failed (%s)", type(exc).__name__)
            finally:
                with _WORK_LOCK:
                    _IN_FLIGHT.difference_update(batch)
    finally:
        with _WORK_LOCK:
            _WORKER_RUNNING = False
            restart = bool(_PENDING)
        if restart:
            _schedule({})


def _schedule(orders: dict[str, str]) -> None:
    global _WORKER_RUNNING
    with _WORK_LOCK:
        _PENDING.update({key: value for key, value in orders.items() if key not in _IN_FLIGHT})
        if _WORKER_RUNNING or not _PENDING:
            return
        _WORKER_RUNNING = True
    threading.Thread(target=_worker, name="order-facet-lookup", daemon=True).start()


def order_facets(order_numbers: Iterable[Any]) -> tuple[dict[str, dict[str, list[str]]], bool]:
    """Return cached/local facets immediately and queue stale live lookups."""
    ensure_schema()
    orders = {
        key: _display_order(value)
        for value in order_numbers
        if (key := _order_key(value))
    }
    keys = list(orders)
    cached = _cached(keys)
    stale = {
        key: order_number
        for key, order_number in orders.items()
        if cached.get(key, {}).get("lookup_version") != _LOOKUP_VERSION
        or not _fresh(cached.get(key, {}).get("checked_at"))
    }
    local = _local_facets(stale)
    result: dict[str, dict[str, list[str]]] = {}
    for key in orders:
        local_value = local.get(key, {"stores": [], "vendors": []})
        result[key] = {
            "stores": _clean_values([*(cached.get(key, {}).get("stores") or []), *local_value["stores"]], stores=True),
            "vendors": _clean_values([*(cached.get(key, {}).get("vendors") or []), *local_value["vendors"]]),
        }
    if stale:
        # Save immediately available local evidence so the current response can
        # use it and another process can reuse it while live enrichment runs.
        _save_facets(stale, {key: result[key] for key in stale}, "")
        _schedule(stale)
    return result, bool(stale)
