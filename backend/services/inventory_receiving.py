"""Receiving projection over existing Returns and Shopify transfer observations.

Source refresh never overwrites staff counts or writes inventory to Shopify.
Only exact store/variant or unique store/SKU identities can receive local work.
"""
import hashlib
import json
import threading
from collections import defaultdict

from fastapi import HTTPException

from database import get_db
from services import inventory_workspace as workspace

_sync_lock = threading.Lock()
LIST_QUERY = """query InventoryReceivingTransfers($after: String) {
  inventoryTransfers(first: 50, after: $after) {
    nodes { id name status dateCreated destination { name location { id } } }
    pageInfo { hasNextPage endCursor }
  }
}"""
ITEMS_QUERY = """query InventoryReceivingTransferItems($id: ID!, $after: String) {
  inventoryTransfer(id: $id) {
    id lineItems(first: 100, after: $after) {
      nodes { id title totalQuantity inventoryItem { id sku variant { id } } }
      pageInfo { hasNextPage endCursor }
    }
  }
}"""


def _short(value):
    return str(value or "").rsplit("/", 1)[-1]


def _quantity(value):
    return value if type(value) is int and value >= 0 else None


def _revision(row):
    return hashlib.sha256(json.dumps(row, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def _next(connection, seen):
    info = connection.get("pageInfo") or {}
    if not info.get("hasNextPage"):
        return None
    cursor = info.get("endCursor")
    if not cursor or cursor in seen:
        raise HTTPException(502, "Shopify transfer pagination was incomplete. Previous records are retained.")
    seen.add(cursor)
    return cursor


def fetch_transfers(store, locations):
    from services.inventory_workspace_stock import _read_stock
    calls = 0

    def read(query, variables):
        nonlocal calls
        calls += 1
        if calls > 150:
            raise HTTPException(502, "Transfer sync exceeded its page limit. Previous complete records are retained.")
        body = _read_stock({"store_name": store}, query=query, variables=variables)
        if body.get("errors") or not body.get("data"):
            raise HTTPException(502, "Could not read Shopify transfers. Check read_inventory_transfers access; previous records are retained.")
        return body["data"]

    rows, after, seen = [], None, set()
    while True:
        connection = read(LIST_QUERY, {"after": after}).get("inventoryTransfers")
        if not isinstance(connection, dict) or not isinstance(connection.get("nodes"), list):
            raise HTTPException(502, "Shopify returned incomplete transfers; previous records are retained.")
        for transfer in connection["nodes"]:
            destination = transfer.get("destination") or {}
            location = _short((destination.get("location") or {}).get("id"))
            # Do not turn drafts/canceled transfers into expected warehouse stock.
            if transfer.get("status") in {"DRAFT", "CANCELED", "CANCELLED"} or location not in locations:
                continue
            line_after, line_seen = None, set()
            while True:
                result = read(ITEMS_QUERY, {"id": transfer["id"], "after": line_after}).get("inventoryTransfer")
                if not result or result.get("id") != transfer["id"] or not isinstance(result.get("lineItems", {}).get("nodes"), list):
                    raise HTTPException(502, "Transfer identity or lines changed during sync; previous records are retained.")
                lines = result["lineItems"]
                for line in lines["nodes"]:
                    inventory = line.get("inventoryItem") or {}
                    rows.append({"source_key": f"transfer:{store}:{transfer['id']}:{line['id']}",
                                 "source": "Shopify transfer", "kind": "incoming", "store": store,
                                 "reference": f"{transfer['name']} / {_short(line['id'])}", "source_id": transfer["id"],
                                 "sku": inventory.get("sku") or "", "variant_id": _short((inventory.get("variant") or {}).get("id")),
                                 "description": line.get("title") or "Transfer item", "expected": _quantity(line.get("totalQuantity")),
                                 "source_status": transfer.get("status") or "Unknown", "source_date": transfer.get("dateCreated"),
                                 "location": destination.get("name") or location, "location_id": location})
                line_after = _next(lines, line_seen)
                if line_after is None:
                    break
        after = _next(connection, seen)
        if after is None:
            return rows


def sync_transfers():
    """Read configured warehouse stores, at most once per five minutes per store."""
    if not _sync_lock.acquire(blocking=False):
        return {"status": "running"}
    try:
        with get_db() as conn:
            rules = workspace.settings(conn)["rules"]
            previous = {r["store"]: dict(r) for r in conn.execute("SELECT * FROM inventory_workspace_transfer_cache")}
        stores = defaultdict(set)
        for location in rules["locations"]:
            if location["kind"] == "warehouse":
                stores[location["store"].upper()].add(location["location_id"])
        changed = False
        for store, locations in stores.items():
            age = workspace.age_hours(previous.get(store, {}).get("last_attempt"))
            if age is not None and age < 5 / 60:
                continue
            changed = True
            attempted = workspace.stamp()
            try:
                rows = fetch_transfers(store, locations)
            except HTTPException as exc:
                with get_db(write=True) as conn:
                    conn.execute("""INSERT INTO inventory_workspace_transfer_cache(store,last_attempt,error) VALUES(?,?,?)
                        ON CONFLICT(store) DO UPDATE SET last_attempt=excluded.last_attempt,error=excluded.error""",
                                 (store, attempted, str(exc.detail)))
                continue
            with get_db(write=True) as conn:
                conn.execute("""INSERT INTO inventory_workspace_transfer_cache(store,payload_json,last_success,last_attempt,error) VALUES(?,?,?,?,NULL)
                    ON CONFLICT(store) DO UPDATE SET payload_json=excluded.payload_json,last_success=excluded.last_success,last_attempt=excluded.last_attempt,error=NULL""",
                             (store, json.dumps(rows), workspace.stamp(), attempted))
        return {"status": "checked" if changed else "unchanged"}
    finally:
        _sync_lock.release()


def return_rows(conn):
    if not workspace.exists(conn, "sop_return_cases") or not workspace.exists(conn, "sop_return_children"):
        return []
    # Project only operational fields, never copy customer/financial/raw payloads.
    has_projection = workspace.exists(conn, 'inventory_workspace_return_projection')
    fallback = "json_extract(record_json,'$.physical_status','$.original_obligation','$.merged_into','$.cancellation_verified','$.raw_payload.items')"
    projection = f"COALESCE(cached.receiving_json,{fallback})" if has_projection else fallback
    cases = conn.execute(f"""SELECT id,source,source_return_id,store_id,order_number,source_status,source_updated_at,
        {projection} AS receiving_json FROM sop_return_cases cases
        {"LEFT JOIN inventory_workspace_return_projection cached ON cached.case_id=cases.id" if has_projection else ""}""")
    by_case = {}
    for row in cases:
        # Extract all paths together so SQLite parses each large source record
        # once. Do not transfer/decode customer, financial or other raw fields.
        physical_status, obligation, merged_into, canceled, source_items = json.loads(row["receiving_json"])
        if merged_into or canceled or obligation in {"waived", "resolved"}:
            continue
        case = dict(row)
        case.pop("receiving_json")
        case["physical_status"] = physical_status
        case["source_items"] = {str(item.get("id")): item for item in (source_items or []) if isinstance(item, dict) and item.get("id")}
        by_case[row["id"]] = case
    result = []
    for line in conn.execute("SELECT case_id,source_id,record_json FROM sop_return_children WHERE kind='items'"):
        case = by_case.get(line["case_id"])
        if not case:
            continue
        item = json.loads(line["record_json"])
        source_item = case["source_items"].get(str(line["source_id"])) or {}
        result.append({"source_key": f"return:{case['id']}:{line['source_id']}",
                       "source": "Returns / " + case["source"], "kind": "return", "store": (case["store_id"] or "").upper(),
                       "reference": f"{case['order_number'] or case['source_return_id']} / {case['source_return_id']} / {line['source_id']}",
                       "source_id": case["source_return_id"], "return_case_id": case["id"],
                       "sku": item.get("sku") or "", "variant_id": _short(item.get("variant_id") or source_item.get("variantId")),
                       "description": item.get("description") or "Return item", "expected": _quantity(item.get("quantity")),
                       "source_status": case["physical_status"] or case["source_status"] or "Unknown", "source_date": case["source_updated_at"]})
    return result


def rows(conn, *, include_returns=True):
    from services.inventory_read_cache import read_cache
    from config import settings
    return read_cache.read(conn, ("receiving", include_returns),
                           lambda: _rows(conn, include_returns=include_returns), dependencies=(settings.DATA_DB_PATH,))


def _rows(conn, *, include_returns=True):
    catalog, _ = workspace.catalog(conn)
    by_id = {i["id"]: i for i in catalog}
    by_sku = defaultdict(list)
    for item in catalog:
        if item.get("sku"):
            by_sku[(item["store_name"].upper(), item["sku"].strip())].append(item)
    saved = {r["id"]: dict(r) for r in conn.execute("SELECT * FROM inventory_workspace_receipts")}
    links = {r["source_key"]: dict(r) for r in conn.execute("SELECT * FROM inventory_workspace_receipt_sources")}
    reviewed = {r["source_key"]: dict(r) for r in conn.execute("SELECT * FROM inventory_workspace_receiving_mappings")}
    linked_ids = {r["receipt_id"] for r in links.values()}
    result = []
    for receipt in saved.values():
        if receipt["id"] in linked_ids:
            continue
        item = by_id.get(receipt["item_id"])
        result.append({**receipt, "row_key": receipt["id"], "item": item, "store": item["store_name"] if item else "",
                       "sku": item.get("sku") if item else "", "source": "Manual", "warning": None,
                       "can_receive": bool(item), "pending": _pending(receipt), "source_status": "Staff record"})
    source_rows = return_rows(conn) if include_returns else []
    rules = workspace.settings(conn)["rules"]
    allowed_locations = {(r["store"].upper(), r["location_id"]) for r in rules["locations"] if r["kind"] == "warehouse"}
    for cache in conn.execute("SELECT * FROM inventory_workspace_transfer_cache"):
        for source in json.loads(cache["payload_json"]):
            if (source["store"], source.get("location_id")) in allowed_locations:
                source_rows.append({**source, "source_checked_at": cache["last_success"], "source_error": cache["error"]})
    seen = set()
    for source in source_rows:
        key = source["source_key"]
        if key in seen:
            continue
        seen.add(key)
        if source.get("variant_id"):
            item = by_id.get(workspace.item_key(source["store"], source["variant_id"]))
        else:
            matches = by_sku.get((source["store"], source["sku"].strip()), [])
            item = matches[0] if len(matches) == 1 else None
        manual_map = reviewed.get(key)
        if manual_map and manual_map["identity_hash"] == _revision({k: source.get(k) for k in ("source_key","store","sku","variant_id")}):
            candidate = by_id.get(manual_map["item_id"])
            if candidate and candidate["store_name"].upper() == source["store"] and (not source.get("variant_id") or str(candidate["variant_id"]) == source["variant_id"]):
                item = candidate
        if item:
            warning = None
        elif not source["store"]:
            warning = "Source store is missing. Verify the original order before mapping."
        elif source.get("variant_id"):
            warning = "Source variant is absent from this store's local catalog. Verify it in Shopify before mapping."
        elif not source["sku"].strip():
            warning = "Source SKU and variant ID are missing. Verify the original order before mapping."
        else:
            warning = "No unique SKU match exists in this store's local catalog. Verify the original order before mapping."
        old = saved.get(links.get(key, {}).get("receipt_id"))
        if old and (not item or old["item_id"] != item["id"]):
            warning = "Source identity changed. Saved inspection is retained; review the mapping."
        expected = source["expected"]
        if old and expected is not None and expected != old["expected"]:
            warning = "Source expected quantity changed. Review and save the current quantity; previous counts are retained."
        if old and expected is not None and expected < old["received"]:
            warning = "Source quantity is below the recorded received count. Resolve the discrepancy before editing."
        revision = _revision({k: v for k, v in source.items() if k not in {"source_checked_at", "source_error"}} | {"item_id": item["id"] if item else None})
        row = {**source, "row_key": key, "source_revision": revision, "item": item, "item_id": item["id"] if item else "",
               "id": old["id"] if old else None, "version": old["version"] if old else 1,
               **{k: old[k] if old else None for k in ("received", "inspected", "ready", "damaged")},
               "expected": expected if expected is not None else old["expected"] if old else None,
               "updated_at": old["updated_at"] if old else source.get("source_date"), "warning": warning, "mapping_evidence": manual_map["evidence"] if manual_map and item else None,
               "can_receive": bool(item) and (not old or old["item_id"] == item["id"]) and not (old and expected is not None and expected < old["received"])}
        row["pending"] = bool(warning) or _pending(row)
        result.append(row)
    for key, link in links.items():
        if key in seen or (key.startswith("return:") and not include_returns):
            continue
        old = saved.get(link["receipt_id"])
        if old:
            result.append({**json.loads(link["source_json"]), **old, "row_key": key, "item": by_id.get(old["item_id"]),
                           "can_receive": False, "pending": True, "warning": "Source is no longer in the active feed. Saved inspection is retained for review."})
    return result


def _pending(row):
    values = [row.get(k) for k in ("expected", "received", "inspected", "ready", "damaged")]
    if any(v is None for v in values):
        return True
    expected, received, inspected, ready, damaged = values
    return expected > received or received > inspected or inspected > ready + damaged


def map_source(conn, payload, actor_id, *, include_returns):
    row = next((r for r in rows(conn, include_returns=include_returns) if r.get("source_key") == payload["source_key"]), None)
    if not row or row.get("source_revision") != payload["source_revision"]:
        raise HTTPException(409, "Receiving source changed or is unavailable; refresh before mapping")
    item = workspace.find_item(conn, payload["item_id"])
    if item["store_name"].upper() != row["store"]:
        raise HTTPException(422, "Choose a variant from the exact source store")
    if row.get("variant_id") and str(item["variant_id"]) != row["variant_id"]:
        raise HTTPException(422, "The source variant ID cannot be overridden by a different variant")
    if row.get("id") and row["item_id"] != item["id"]:
        raise HTTPException(409, "An inspection already belongs to this source. Review the saved work before changing its identity")
    fingerprint = _revision({k: row.get(k) for k in ("source_key","store","sku","variant_id")})
    conn.execute("INSERT INTO inventory_workspace_receiving_mappings VALUES(?,?,?,?,?,?) ON CONFLICT(source_key) DO UPDATE SET item_id=excluded.item_id,identity_hash=excluded.identity_hash,evidence=excluded.evidence,actor_id=excluded.actor_id,updated_at=excluded.updated_at", (payload["source_key"], item["id"],fingerprint,payload["evidence"],actor_id,workspace.stamp()))
    workspace.activity(conn,item["id"],actor_id,"Receiving identity reviewed",json.dumps(payload))


def listing(conn, *, include_returns=True, q="", status="pending", kind="", store="", item_id="", mapping="all", page=1, page_size=50, start=None, end=None):
    values = rows(conn, include_returns=include_returns)
    values = [r for r in values if (status == "all" or (r["pending"] if status == "pending" else not r["pending"]))
              and (not kind or r["kind"] == kind) and (not store or r["store"].upper() == store.upper())
              and (not item_id or r["item_id"] == item_id)
              and (mapping == "all" or (r["can_receive"] if mapping == "matched" else not r["can_receive"]))
              and (not q or q.casefold() in (" ".join(str(r.get(k) or "") for k in ("reference", "sku", "description", "store")) + " " + str((r.get("item") or {}).get("style") or "")).casefold())]
    values = [r for r in values if workspace.date_matches(r.get("updated_at"), start, end)]
    values.sort(key=lambda r: (r.get("updated_at") or "", r["row_key"]), reverse=True)
    total = len(values)
    page = min(page, max(1, (total + page_size - 1) // page_size))
    health = [dict(r) for r in conn.execute("SELECT store,last_success,last_attempt,error FROM inventory_workspace_transfer_cache")]
    warnings = []
    if not include_returns:
        warnings.append("Returns records require Returns workspace access; only permitted receiving records are shown.")
    elif not workspace.exists(conn, "sop_return_cases"):
        warnings.append("Returns source has not been synced yet.")
    return_health = [dict(r) for r in conn.execute("SELECT source,status,last_successful_fetch FROM sop_return_sync_health WHERE source IN ('redo','manual')")] if include_returns and workspace.exists(conn, "sop_return_sync_health") else []
    return {"items": values[(page-1)*page_size:page*page_size], "total": total, "page": page, "page_size": page_size,
            "transfer_health": health, "return_health": return_health, "warnings": warnings}


def save(conn, payload, actor_id, *, include_returns):
    key = payload.get("source_key")
    if not key:
        return workspace.receipt(conn, payload, actor_id)
    source = next((r for r in rows(conn, include_returns=include_returns) if r.get("source_key") == key), None)
    if not source:
        raise HTTPException(404, "Receiving source is unavailable or not permitted")
    if not source.get("can_receive") or source["item_id"] != payload["item_id"]:
        raise HTTPException(409, "Verify the exact inventory item mapping before receiving")
    if source.get("source_revision") != payload.get("source_revision") or source.get("id") != payload.get("id"):
        raise HTTPException(409, "Receiving source changed. Refresh before saving.")
    if source["expected"] is not None and source["expected"] != payload["expected"]:
        raise HTTPException(409, "Expected quantity must match the source record")
    if payload["kind"] != source["kind"] or payload["reference"] != source["reference"]:
        raise HTTPException(422, "Receiving reference must match its source")
    receipt_id = workspace.receipt(conn, payload, actor_id)
    snapshot = {k: source.get(k) for k in ("source_key", "source", "store", "sku", "reference", "kind", "source_status", "return_case_id")}
    conn.execute("""INSERT INTO inventory_workspace_receipt_sources(source_key,receipt_id,source_json) VALUES(?,?,?)
        ON CONFLICT(source_key) DO UPDATE SET source_json=excluded.source_json""", (key, receipt_id, json.dumps(snapshot)))
    return receipt_id
