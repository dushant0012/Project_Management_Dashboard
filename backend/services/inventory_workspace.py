"""Inventory workspace: source facts stay separate from staff work.

Reads the existing Shopify caches. No external stock writes are performed.
The catalogue index is cached briefly; location quantities are read for the
requested page only, rather than scanning the full inventory-level history.
"""
from __future__ import annotations

import contextlib
import hashlib
import json
import sqlite3
import threading
import time
import uuid
from functools import lru_cache
from datetime import datetime, timezone

from fastapi import HTTPException
from config import settings as app_settings
from services.inventory_read_cache import read_cache

WAREHOUSE_BRANDS = [
    "Adrianna Papell", "Aidan Mattox", "Alex Evenings", "Badgley Mischka", "Betsy & Adam",
    "Connected Apparel", "Jewel Badgley Mischka", "Jewel by Badgley Mischka", "Kos Couture",
    "Liv Foster", "London Times", "Maggy London", "R&M Richards", "SL Fashions", "Tahari ASL",
    "Taylor", "The Dress Outlet", "The Dress Outlet Bridal", "The Dress Outlet Couture",
    "The Dress Outlet Quince", "Xscape",
]
STAGES = ["Flagged", "Assigned", "Checked", "Corrected", "Verified"]
DEFAULT_RULES = {"primary_store": "", "warehouse_brands": WAREHOUSE_BRANDS, "vendor_prefix": "D-", "locations": [], "option_positions": [], "freshness_hours": 24}
_catalog_cache = {}
_catalog_lock = threading.Lock()


def stamp():
    return datetime.now(timezone.utc).isoformat()


def age_hours(value):
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        age = (datetime.now(timezone.utc) - parsed).total_seconds() / 3600
        return age if age >= 0 else None
    except (ValueError, TypeError):
        return None


def exists(conn, table):
    return bool(conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone())


def ensure_schema(conn):
    for statement in (
        """CREATE TABLE IF NOT EXISTS inventory_workspace_settings (
            id INTEGER PRIMARY KEY CHECK(id=1), rules_json TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1)""",
        """CREATE TABLE IF NOT EXISTS inventory_workspace_mappings (
            item_id TEXT PRIMARY KEY, canonical_id TEXT NOT NULL, evidence TEXT NOT NULL,
            actor_id INTEGER NOT NULL, updated_at TEXT NOT NULL)""",
        """CREATE TABLE IF NOT EXISTS inventory_workspace_issues (
            id TEXT PRIMARY KEY, item_id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'Flagged', owner_id INTEGER, next_action TEXT NOT NULL DEFAULT '',
            evidence TEXT NOT NULL DEFAULT '', checked_quantity INTEGER, version INTEGER NOT NULL DEFAULT 1,
            created_by INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)""",
        "CREATE INDEX IF NOT EXISTS idx_inventory_issue_item ON inventory_workspace_issues(item_id,status)",
        """CREATE TABLE IF NOT EXISTS inventory_workspace_activity (
            id INTEGER PRIMARY KEY, record_id TEXT NOT NULL, actor_id INTEGER NOT NULL,
            action TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL)""",
        "CREATE INDEX IF NOT EXISTS idx_inventory_activity_record ON inventory_workspace_activity(record_id,id)",
        """CREATE TABLE IF NOT EXISTS inventory_workspace_receipts (
            id TEXT PRIMARY KEY, item_id TEXT NOT NULL, kind TEXT NOT NULL, reference TEXT NOT NULL,
            expected INTEGER NOT NULL, received INTEGER NOT NULL DEFAULT 0,
            inspected INTEGER NOT NULL DEFAULT 0, ready INTEGER NOT NULL DEFAULT 0,
            damaged INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1,
            actor_id INTEGER NOT NULL, updated_at TEXT NOT NULL)""",
        """CREATE TABLE IF NOT EXISTS inventory_workspace_vendor_reports (
            item_id TEXT PRIMARY KEY, quantity INTEGER NOT NULL, reference TEXT NOT NULL,
            confirmed_at TEXT NOT NULL, expected_at TEXT, actor_id INTEGER NOT NULL)""",
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_receipt_reference ON inventory_workspace_receipts(item_id,kind,reference)",
        """CREATE TABLE IF NOT EXISTS inventory_workspace_stock_snapshots (
            item_id TEXT PRIMARY KEY, payload_json TEXT NOT NULL, checked_at TEXT NOT NULL)""",
        """CREATE TABLE IF NOT EXISTS inventory_workspace_receipt_sources (
            source_key TEXT PRIMARY KEY, receipt_id TEXT NOT NULL UNIQUE,
            source_json TEXT NOT NULL)""",
        """CREATE TABLE IF NOT EXISTS inventory_workspace_receiving_mappings (
            source_key TEXT PRIMARY KEY, item_id TEXT NOT NULL, identity_hash TEXT NOT NULL,
            evidence TEXT NOT NULL, actor_id INTEGER NOT NULL, updated_at TEXT NOT NULL)""",
        """CREATE TABLE IF NOT EXISTS inventory_workspace_transfer_cache (
            store TEXT PRIMARY KEY, payload_json TEXT NOT NULL DEFAULT '[]',
            last_success TEXT, last_attempt TEXT, error TEXT)""",
        """CREATE TABLE IF NOT EXISTS inventory_workspace_check_state (
            item_id TEXT PRIMARY KEY, signature TEXT NOT NULL, checked_at TEXT NOT NULL)""",
        """CREATE TABLE IF NOT EXISTS inventory_workspace_reorder_rules (
            item_id TEXT PRIMARY KEY, minimum INTEGER NOT NULL, target INTEGER NOT NULL,
            version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL, actor_id INTEGER NOT NULL)""",
        """CREATE TABLE IF NOT EXISTS inventory_workspace_corrections (
            id TEXT PRIMARY KEY, item_id TEXT NOT NULL, payload_json TEXT NOT NULL, status TEXT NOT NULL,
            created_by INTEGER NOT NULL, reviewed_by INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            result_json TEXT, error TEXT)""",
    ):
        conn.execute(statement)
    conn.execute("INSERT OR IGNORE INTO inventory_workspace_settings(id,rules_json) VALUES(1,?)", (json.dumps(DEFAULT_RULES),))
    if "due_at" not in {r[1] for r in conn.execute("PRAGMA table_info(inventory_workspace_issues)")}:
        conn.execute("ALTER TABLE inventory_workspace_issues ADD COLUMN due_at TEXT")
    from services.inventory_read_cache import ensure_schema as ensure_cache_schema
    ensure_cache_schema(conn)


def activity(conn, record_id, actor_id, action, body):
    conn.execute("INSERT INTO inventory_workspace_activity(record_id,actor_id,action,body,created_at) VALUES(?,?,?,?,?)",
                 (record_id, actor_id, action, body, stamp()))


def settings(conn):
    row = conn.execute("SELECT * FROM inventory_workspace_settings WHERE id=1").fetchone()
    return {"rules": {**DEFAULT_RULES, **json.loads(row["rules_json"])}, "version": row["version"]}


def save_settings(conn, payload, actor_id):
    rules = payload["rules"]
    locations = [(loc["store"].upper(), loc["location_id"]) for loc in rules["locations"]]
    stores = [(option["store"].upper(), option.get("product_id", "")) for option in rules["option_positions"]]
    if len(set(locations)) != len(locations) or len(set(stores)) != len(stores):
        raise HTTPException(422, "Each location and store option mapping must be unique")
    result = conn.execute("UPDATE inventory_workspace_settings SET rules_json=?,version=version+1 WHERE id=1 AND version=?",
                          (json.dumps(rules), payload["version"]))
    if not result.rowcount:
        raise HTTPException(409, "Inventory settings changed. Refresh before saving.")
    activity(conn, "settings", actor_id, "Rules updated", json.dumps(rules))
    return settings(conn)


@lru_cache(maxsize=32)
def _warehouse_brands(brands):
    return frozenset(b.strip().casefold() for b in brands)


def route_stock(style, brand, rules):
    prefix = rules["vendor_prefix"].strip().casefold()
    if prefix and str(style).casefold().startswith(prefix):
        return "vendor"
    if str(brand).strip().casefold() in _warehouse_brands(tuple(rules["warehouse_brands"])):
        return "warehouse"
    return "vendor"


def item_key(store, variant):
    return hashlib.sha256(f"{store.upper()}:{variant}".encode()).hexdigest()[:24]


def catalog(conn, *, refresh=False, metadata=None):
    """Return identities only. Never interpret product-level totals as warehouse stock."""
    db = next((r[2] for r in conn.execute("PRAGMA database_list") if r[1] == "main"), "")
    cacheable = bool(db) and metadata is None
    revision = read_cache.revision(conn, (app_settings.DATA_DB_PATH,), ("product_variants",)) if cacheable else None
    with _catalog_lock:
        cached = _catalog_cache.get(db)
        if cacheable and revision is not None and cached and cached[3] == revision and not refresh and time.monotonic() - cached[0] < 60:
            return cached[1], cached[2]
        lookup, warning = {}, None
        if metadata is None:
            from services.product_data_db import open_product_data_db
            try:
                with contextlib.closing(open_product_data_db()) as source:
                    metadata = [dict(r) for r in source.execute("SELECT style,vendor,image_url,tdo_product_id,wdo_product_id,kos_product_id,im_product_id FROM dashboard")]
            except (RuntimeError, OSError, sqlite3.Error):
                metadata = []
                warning = "Product catalogue unavailable. Style and brand mappings need confirmation."
        for row in metadata:
            for store in ("tdo", "wdo", "kos", "im"):
                if row.get(f"{store}_product_id"):
                    key = (store.upper(), str(row[f"{store}_product_id"]))
                    old = lookup.get(key)
                    lookup[key] = row if old is None or old.get("style") == row.get("style") else {"ambiguous": True}
        by_identity = {}
        if exists(conn, "product_variants"):
            for row in conn.execute("SELECT store_name,product_id,variant_id,inventory_item_id,sku,title,option1,option2,option3,inventory_quantity,updated_at FROM product_variants ORDER BY store_name,product_id,variant_id"):
                item = dict(row)
                meta = lookup.get((item["store_name"].upper(), item["product_id"]), {})
                projected = {**item, "id": item_key(item["store_name"], item["variant_id"]),
                              "style": str(meta.get("style") or ""), "brand": str(meta.get("vendor") or ""),
                              "image_url": meta.get("image_url"), "identity_confirmed": bool(meta.get("style"))}
                old = by_identity.get(projected["id"])
                if old is None or (projected["updated_at"] or "") > (old["updated_at"] or ""):
                    by_identity[projected["id"]] = projected
        items = list(by_identity.values())
        items.sort(key=lambda i: (not i["identity_confirmed"], i["store_name"].upper() != "TDO", i["style"], i["sku"] or ""))
        if cacheable and revision is not None and revision == read_cache.revision(conn, (app_settings.DATA_DB_PATH,), ("product_variants",)):
            _catalog_cache[db] = (time.monotonic(), items, warning, revision)
        return items, warning


def find_item(conn, item_id):
    items, _ = catalog(conn)
    item = next((i for i in items if i["id"] == item_id), None)
    if not item:
        raise HTTPException(404, "Inventory item not found")
    return item


def dimensions(item, rules):
    options = [p for p in rules["option_positions"] if p["store"].upper() == item["store_name"].upper()]
    option = next((p for p in options if p.get("product_id") and p["product_id"] == str(item["product_id"])), None)
    if option is None:
        option = next((p for p in options if not p.get("product_id")), None)
    return ({"size": item.get(f"option{option['size']}") or "", "color": item.get(f"option{option['color']}") or ""}
            if option else {"size": "", "color": ""})


def date_matches(value, start=None, end=None):
    # Calendar filters use inclusive UTC dates, as labelled in the workspace.
    if not start and not end:
        return True
    if not value:
        return False
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        day = (parsed.astimezone(timezone.utc) if parsed.tzinfo else parsed).date().isoformat()
    except (ValueError, TypeError):
        return False
    return (not start or day >= start) and (not end or day <= end)


def stock_evidence(conn, items=None):
    """Bulk stock reads, scoped to matching identities when filtering/sorting."""
    by_inventory, by_variant = {}, {}
    def stock_rows():
        if items is None:
            yield from conn.execute("SELECT * FROM shopify_inventory_levels")
            return
        for offset in range(0, len(items), 500):
            identities = [[i['store_name'].upper(), str(i.get('inventory_item_id') or ''), str(i['product_id']), str(i['variant_id'])] for i in items[offset:offset+500]]
            # Existing store/inventory and store/product indexes avoid scanning
            # every store's entire stock table for each sort or page request.
            yield from conn.execute("""WITH wanted AS (
                SELECT json_extract(value,'$[0]') AS store,
                       json_extract(value,'$[1]') AS inventory_id,
                       json_extract(value,'$[2]') AS product_id,
                       json_extract(value,'$[3]') AS variant_id FROM json_each(?)
                )
                SELECT levels.* FROM wanted JOIN shopify_inventory_levels levels
                    ON levels.store_name=wanted.store AND levels.inventory_item_id=wanted.inventory_id
                UNION
                SELECT levels.* FROM wanted JOIN shopify_inventory_levels levels
                    ON levels.store_name=wanted.store AND levels.product_id=wanted.product_id AND levels.variant_id=wanted.variant_id
                WHERE NOT EXISTS (SELECT 1 FROM shopify_inventory_levels direct
                    WHERE direct.store_name=wanted.store AND direct.inventory_item_id=wanted.inventory_id)
                """, (json.dumps(identities),))
    if exists(conn, "shopify_inventory_levels"):
        for row in stock_rows():
            store = str(row['store_name']).upper()
            value = dict(row)
            if value["inventory_item_id"]:
                by_inventory.setdefault((store,str(value["inventory_item_id"])),[]).append(value)
            by_variant.setdefault((store,str(value["product_id"]),str(value["variant_id"])),[]).append(value)
    snapshots = {}
    if exists(conn, "inventory_workspace_stock_snapshots"):
        if items is None:
            snapshots = {r["item_id"]: dict(r) for r in conn.execute("SELECT item_id,payload_json,checked_at FROM inventory_workspace_stock_snapshots")}
        else:
            for offset in range(0, len(items), 500):
                ids = [item['id'] for item in items[offset:offset+500]]
                placeholders = ','.join('?' for _ in ids)
                snapshots.update((r['item_id'], dict(r)) for r in conn.execute(f'SELECT item_id,payload_json,checked_at FROM inventory_workspace_stock_snapshots WHERE item_id IN ({placeholders})', ids))
    return by_inventory, by_variant, snapshots


def item_levels(conn, item, evidence=None):
    if evidence is not None:
        by_inventory, by_variant, snapshots = evidence
        levels = [dict(level) for level in (by_inventory.get((item["store_name"].upper(), str(item.get("inventory_item_id") or ""))) or by_variant.get((item["store_name"].upper(), str(item["product_id"]), str(item["variant_id"]))) or [])]
    else:
        levels = []
    if evidence is None and exists(conn, "shopify_inventory_levels") and item.get("inventory_item_id"):
        levels = [dict(r) for r in conn.execute("""SELECT * FROM shopify_inventory_levels
            WHERE store_name=? AND inventory_item_id=? ORDER BY location_id""", (item["store_name"].upper(), item["inventory_item_id"]))]
    if evidence is None and not levels and exists(conn, "shopify_inventory_levels"):
        # Older product caches can lack inventory_item_id. Match exact store,
        # product and variant using idx_sil_product, never a potentially shared SKU.
        levels = [dict(r) for r in conn.execute("""SELECT * FROM shopify_inventory_levels
            WHERE store_name=? AND product_id=? AND variant_id=? ORDER BY location_id""",
            (item["store_name"].upper(), item["product_id"], item["variant_id"]))]
    for level in levels:
        states = json.loads(level.pop('stock_states_json', None) or '{}')
        # A later available-only webhook invalidates the other states; never mix
        # its new available quantity with an older on-hand/committed quantity.
        if states.get('checked_at') == level.get('updated_at'):
            level.update({key: states.get(key) for key in ('on_hand', 'committed', 'incoming', 'unavailable')})
    snapshot = evidence[2].get(item["id"]) if evidence is not None else None
    if evidence is None and exists(conn, "inventory_workspace_stock_snapshots"):
        snapshot = conn.execute("SELECT payload_json,checked_at FROM inventory_workspace_stock_snapshots WHERE item_id=?", (item["id"],)).fetchone()
    if snapshot:
        # A later webhook takes precedence over an older live snapshot. Its
        # unavailable states must not be filled using stale snapshot quantities.
        checked_age = age_hours(snapshot["checked_at"])
        newer_cache = any(age_hours(l["updated_at"]) is not None and checked_age is not None and age_hours(l["updated_at"]) < checked_age for l in levels)
        if not newer_cache:
            levels = json.loads(snapshot["payload_json"])["levels"]
    return levels


def item_quantities(conn, item, rules, mappings, *, evidence=None, reports=None, verified_checks=None, items_by_id=None):
    primary = mappings.get(item["id"])
    source_item = (items_by_id.get(primary["canonical_id"]) if items_by_id is not None else None) if primary else item
    if source_item is None:
        source_item = find_item(conn, primary["canonical_id"])
    levels = item_levels(conn, source_item, evidence)
    roles = {loc["location_id"]: loc for loc in rules["locations"] if loc["store"].upper() == source_item["store_name"].upper()}
    warehouse = [l for l in levels if roles.get(l["location_id"], {}).get("kind") == "warehouse"]
    fresh = bool(warehouse) and all(age_hours(l["updated_at"]) is not None and age_hours(l["updated_at"]) <= rules["freshness_hours"] for l in warehouse)
    def total(field):
        return sum(l[field] for l in warehouse) if warehouse and all(l.get(field) is not None for l in warehouse) else None
    available = total("available")
    report = reports.get(item["id"]) if reports is not None else conn.execute("SELECT * FROM inventory_workspace_vendor_reports WHERE item_id=?", (item["id"],)).fetchone()
    report = dict(report) if report else None
    route = route_stock(item["style"], item["brand"], rules)
    report_fresh = report and age_hours(report["confirmed_at"]) is not None and age_hours(report["confirmed_at"]) <= rules["freshness_hours"]
    state = "Needs confirmation"
    if route == "warehouse" and fresh and available is not None and item["identity_confirmed"]:
        state = "Warehouse reported" if available > 0 else "Physical check required"
        verified = verified_checks.get(source_item["id"]) if verified_checks is not None else conn.execute("SELECT checked_quantity,updated_at FROM inventory_workspace_issues WHERE item_id=? AND kind IN ('physical_check','missing','mismatch') AND status='Verified' ORDER BY updated_at DESC LIMIT 1", (source_item["id"],)).fetchone()
        if verified and verified["checked_quantity"] is not None and verified["checked_quantity"] == total("on_hand") and age_hours(verified["updated_at"]) is not None and age_hours(verified["updated_at"]) <= rules["freshness_hours"]:
            state = "Warehouse confirmed" if available > 0 else "Warehouse unavailable"
    elif route == "vendor" and report_fresh:
        state = "Vendor reported" if report["quantity"] > 0 else "Vendor unavailable"
    for level in levels:
        level["source_kind"] = roles.get(level["location_id"], {}).get("kind", "unconfirmed")
    return {**item, **dimensions(item, rules), "route": route, "state": state,
            "canonical_id": primary["canonical_id"] if primary else item["id"], "mapping": primary,
            "available": available, "on_hand": total("on_hand"), "committed": total("committed"), "incoming": total("incoming"),
            "unavailable": total("unavailable"), "vendor_quantity": report["quantity"] if report else None,
            "vendor_report": report, "stale": not fresh, "levels": levels,
            "stock_updated_at": max((l["updated_at"] for l in warehouse), default=None)}


def quantity_context(conn, items, *, evidence=None):
    verified_checks = {}
    for check in conn.execute("SELECT item_id,checked_quantity,updated_at FROM inventory_workspace_issues WHERE kind IN ('physical_check','missing','mismatch') AND status='Verified' ORDER BY updated_at DESC"):
        verified_checks.setdefault(check["item_id"], dict(check))
    return {"evidence": evidence if evidence is not None else stock_evidence(conn, items),
            "reports": {r["item_id"]: dict(r) for r in conn.execute("SELECT * FROM inventory_workspace_vendor_reports")},
            "verified_checks": verified_checks}


def availability(conn, **filters):
    if filters.get("refresh") or filters.get("metadata") is not None:
        return _availability(conn, **filters)
    return read_cache.read(conn, ("availability", tuple(sorted(filters.items()))),
                           lambda: _availability(conn, **filters), dependencies=(app_settings.DATA_DB_PATH,), ttl=15)


def _availability(conn, *, q="", brand="", store="", size="", color="", route="", state="", page=1, page_size=50, refresh=False, metadata=None, start=None, end=None, sort_by="", sort_order="asc"):
    if sort_by not in ('', 'available', 'on_hand', 'committed') or sort_order not in ('asc', 'desc'):
        raise HTTPException(422, 'Invalid inventory sort')
    rules = settings(conn)["rules"]
    items, warning = catalog(conn, refresh=refresh, metadata=metadata)
    mappings = {r["item_id"]: dict(r) for r in conn.execute("SELECT * FROM inventory_workspace_mappings")}
    by_id = {i["id"]: i for i in items}
    alias_search = {}
    alias_stores = {}
    for mapping in mappings.values():
        alias = by_id.get(mapping["item_id"], {})
        alias_search.setdefault(mapping["canonical_id"], []).append(f"{alias.get('style', '')} {alias.get('sku', '')}".casefold())
        alias_stores.setdefault(mapping["canonical_id"], set()).add(str(alias.get("store_name") or "").upper())
    filtered = []
    for item in items:
        if item["id"] in mappings:
            continue  # Only the authoritative listing counts as stock; aliases appear inside its details.
        dims = dimensions(item, rules)
        if q and q.casefold() not in " ".join(str(item.get(k) or "") for k in ("style", "sku", "title", "brand")).casefold():
            # Keep mapped aliases searchable without adding their quantities.
            if not any(q.casefold() in text for text in alias_search.get(item["id"], [])):
                continue
        if brand and brand.casefold() != item["brand"].casefold() or store and store.upper() != item["store_name"].upper() and store.upper() not in alias_stores.get(item["id"], set()):
            continue
        if size and size.casefold() != dims["size"].casefold() or color and color.casefold() != dims["color"].casefold():
            continue
        if route and route != route_stock(item["style"], item["brand"], rules):
            continue
        filtered.append(item)
    evidence = stock_evidence(conn, filtered) if start or end or sort_by or state else None
    def project(values):
        context = quantity_context(conn, values, evidence=evidence)
        return [item_quantities(conn, i, rules, mappings, **context, items_by_id=by_id) for i in values]
    if start or end:
        warehouses = {(loc["store"].upper(), loc["location_id"]) for loc in rules["locations"] if loc["kind"] == "warehouse"}
        filtered = [item for item in filtered if date_matches(max((level["updated_at"] for level in item_levels(conn,item,evidence)
            if (item["store_name"].upper(),level["location_id"]) in warehouses and level.get("updated_at")), default=None), start, end)]
    projected = None
    if state:
        projected = project(filtered)
        projected = [i for i in projected if i["state"] == state]
        filtered = projected
    if sort_by:
        warehouses = {(loc['store'].upper(), loc['location_id']) for loc in rules['locations'] if loc['kind'] == 'warehouse'}
        def sort_value(item):
            if projected is not None:
                value = item[sort_by]
            else:
                levels = [level for level in item_levels(conn, item, evidence)
                          if (item['store_name'].upper(), level['location_id']) in warehouses]
                value = sum(level[sort_by] for level in levels) if levels and all(level.get(sort_by) is not None for level in levels) else None
            # Stable ties retain catalogue order. Unknown quantities are last in
            # both directions; genuine zero and negative values remain numeric.
            return (value is None, (-value if sort_order == 'desc' else value) if value is not None else 0)
        filtered.sort(key=sort_value)
    total = len(filtered)
    page = min(page, max(1, (total + page_size - 1) // page_size))
    rows = filtered[(page-1)*page_size:page*page_size] if projected is not None else project(filtered[(page-1)*page_size:page*page_size])
    return {"items": rows, "total": total, "page": page, "page_size": page_size,
            "brands": sorted({i["brand"] for i in items if i["brand"]}), "stores": sorted({i["store_name"].upper() for i in items}),
            "warning": warning, "checked_at": stamp(), "option_mapping_missing": not bool(rules["option_positions"])}


def save_mapping(conn, item_id, canonical_id, evidence, actor_id, *, items_by_id=None):
    if item_id == canonical_id:
        conn.execute("DELETE FROM inventory_workspace_mappings WHERE item_id=?", (item_id,))
    else:
        item, target = (items_by_id[item_id], items_by_id[canonical_id]) if items_by_id is not None else (find_item(conn, item_id), find_item(conn, canonical_id))
        rules = settings(conn)["rules"]
        left, right = dimensions(item, rules), dimensions(target, rules)
        if not all(left.values()) or {k: v.casefold() for k, v in left.items()} != {k: v.casefold() for k, v in right.items()}:
            raise HTTPException(422, "Confirm matching size and color before mapping shared stock")
        if conn.execute("SELECT 1 FROM inventory_workspace_mappings WHERE item_id=? OR canonical_id=?", (canonical_id, item_id)).fetchone():
            raise HTTPException(422, "Choose a primary item directly; mapping chains are not allowed")
        conn.execute("INSERT INTO inventory_workspace_mappings VALUES(?,?,?,?,?) ON CONFLICT(item_id) DO UPDATE SET canonical_id=excluded.canonical_id,evidence=excluded.evidence,actor_id=excluded.actor_id,updated_at=excluded.updated_at",
                     (item_id, canonical_id, evidence, actor_id, stamp()))
    activity(conn, item_id, actor_id, "Shared stock mapping updated", evidence)


def create_issue(conn, item_id, kind, title, actor_id):
    find_item(conn, item_id)
    if kind in {"physical_check","mismatch","missing"}:
        primary = conn.execute("SELECT canonical_id FROM inventory_workspace_mappings WHERE item_id=?",(item_id,)).fetchone()
        if primary:
            item_id = primary[0]
    existing = conn.execute("SELECT id FROM inventory_workspace_issues WHERE item_id=? AND kind=? AND status!='Verified'", (item_id, kind)).fetchone()
    if existing:
        return existing["id"]
    issue_id = uuid.uuid4().hex
    conn.execute("INSERT INTO inventory_workspace_issues(id,item_id,kind,title,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
                 (issue_id, item_id, kind, title, actor_id, stamp(), stamp()))
    activity(conn, issue_id, actor_id, "Flagged", title)
    return issue_id


def update_issue(conn, issue_id, payload, actor_id):
    issue = conn.execute("SELECT * FROM inventory_workspace_issues WHERE id=?", (issue_id,)).fetchone()
    if not issue:
        raise HTTPException(404, "Issue not found")
    stage = payload["status"]
    if STAGES.index(stage) > STAGES.index(issue["status"]) + 1:
        raise HTTPException(422, "Complete each verification step before advancing")
    if stage != "Flagged" and not payload["owner_id"]:
        raise HTTPException(422, "Assign an owner before advancing")
    if stage in ("Checked", "Corrected", "Verified") and not payload["evidence"].strip():
        raise HTTPException(422, "Record verification evidence before advancing")
    if stage != "Verified" and not payload["next_action"].strip():
        raise HTTPException(422, "Record the next action")
    if stage == "Verified" and issue["kind"] in ("physical_check", "mismatch", "missing"):
        item = find_item(conn, issue["item_id"])
        mappings = {r["item_id"]: dict(r) for r in conn.execute("SELECT * FROM inventory_workspace_mappings")}
        quantities = item_quantities(conn, item, settings(conn)["rules"], mappings)
        if payload["checked_quantity"] is None or quantities["stale"] or quantities["on_hand"] is None or quantities["on_hand"] != payload["checked_quantity"]:
            raise HTTPException(422, "Verification requires fresh warehouse on-hand stock matching the physical count, including committed and unavailable units")
    if stage == "Verified" and issue["kind"] == "vendor_check":
        report = conn.execute("SELECT confirmed_at FROM inventory_workspace_vendor_reports WHERE item_id=?", (issue["item_id"],)).fetchone()
        if not report or age_hours(report[0]) is None or age_hours(report[0]) > settings(conn)["rules"]["freshness_hours"]:
            raise HTTPException(422, "Record a current vendor confirmation before verifying")
    from services.sop_oos_workspace import owner_name
    owner_name(payload["owner_id"])
    result = conn.execute("""UPDATE inventory_workspace_issues SET status=?,owner_id=?,next_action=?,evidence=?,checked_quantity=?,due_at=?,version=version+1,updated_at=?
        WHERE id=? AND version=?""", (stage, payload["owner_id"], payload["next_action"], payload["evidence"], payload["checked_quantity"], payload.get("due_at"), stamp(), issue_id, payload["version"]))
    if not result.rowcount:
        raise HTTPException(409, "Issue changed. Refresh before saving.")
    activity(conn, issue_id, actor_id, stage, json.dumps(payload))


def issues(conn, *, q="", status="open", store="", start=None, end=None, page=1, page_size=50):
    items, _ = catalog(conn)
    by_id = {i["id"]: i for i in items}
    result = []
    stores = set()
    for row in conn.execute("SELECT * FROM inventory_workspace_issues ORDER BY created_at DESC,id"):
        value = {**dict(row), "item": by_id.get(row["item_id"])}
        if status == "open" and row["status"] == "Verified" or status in STAGES and row["status"] != status:
            continue
        if row["status"] == "Verified" and ((start and row["updated_at"][:10] < start) or (end and row["updated_at"][:10] > end)):
            continue
        if q and q.casefold() not in json.dumps(value).casefold():
            continue
        store_name = str((value["item"] or {}).get("store_name") or "").strip()
        if store_name:
            stores.add(store_name)
        if store.strip() and store_name.casefold() != store.strip().casefold():
            continue
        result.append(value)
    return {"items": result[(page-1)*page_size:page*page_size], "total": len(result), "stores": sorted(stores, key=str.casefold)}


def receipt(conn, payload, actor_id):
    find_item(conn, payload["item_id"])
    if not 0 <= payload["ready"] + payload["damaged"] <= payload["inspected"] <= payload["received"] <= payload["expected"]:
        raise HTTPException(422, "Require ready + damaged <= inspected <= received <= expected")
    receipt_id = payload.get("id") or uuid.uuid4().hex
    values = (payload["expected"], payload["received"], payload["inspected"], payload["ready"], payload["damaged"], actor_id, stamp())
    if payload.get("id"):
        if conn.execute("SELECT 1 FROM inventory_workspace_receipt_sources WHERE receipt_id=?", (receipt_id,)).fetchone() and not payload.get("source_key"):
            raise HTTPException(409, "Open this receipt from Receiving & returns to verify its source before editing.")
        updated = conn.execute("""UPDATE inventory_workspace_receipts SET expected=?,received=?,inspected=?,ready=?,damaged=?,actor_id=?,updated_at=?,version=version+1
            WHERE id=? AND item_id=? AND version=?""", (*values, receipt_id, payload["item_id"], payload["version"]))
        if not updated.rowcount:
            raise HTTPException(409, "Receiving record changed. Refresh before saving.")
    else:
        if conn.execute("SELECT 1 FROM inventory_workspace_receipts WHERE item_id=? AND kind=? AND reference=?", (payload["item_id"], payload["kind"], payload["reference"])).fetchone():
            raise HTTPException(409, "This receiving reference already exists. Update the existing receipt.")
        conn.execute("INSERT INTO inventory_workspace_receipts(id,item_id,kind,reference,expected,received,inspected,ready,damaged,actor_id,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                     (receipt_id, payload["item_id"], payload["kind"], payload["reference"], *values))
    activity(conn, payload["item_id"], actor_id, "Receiving / inspection recorded", json.dumps(payload))
    return receipt_id


def vendor_health(conn):
    return read_cache.read(conn, "vendor-health", lambda: _vendor_health(conn), dependencies=(app_settings.DATA_DB_PATH,), ttl=15)


def _vendor_health(conn):
    """Use existing vendor settings, files and batches. A received file is not a successful import."""
    names, files, batches, rules = set(), {}, {}, {}
    items, _ = catalog(conn)
    rules_for_stock = settings(conn)["rules"]
    names.update(i["brand"].strip() for i in items if i.get("brand", "").strip() and route_stock(i["style"], i["brand"], rules_for_stock) == "vendor")
    if exists(conn, "vendor_settings"):
        rules = {r["canonical_name"].casefold(): dict(r) for r in conn.execute("SELECT canonical_name,expected_frequency_days,version FROM vendor_settings")}
        names.update(r["canonical_name"] for r in rules.values())
    if exists(conn, "vendor_source_files"):
        for row in conn.execute("""SELECT vendor_name,MAX(received_at) AS last_received,
            SUM(CASE WHEN parse_status='error' THEN 1 ELSE 0 END) AS failed_files,
            SUM(CASE WHEN parse_status IN ('stored_review','pending','stored') THEN 1 ELSE 0 END) AS pending_files
            FROM vendor_source_files WHERE classification='inventory_update' AND parse_status NOT IN ('ignored','superseded','staging') GROUP BY vendor_name"""):
            files[row["vendor_name"].casefold()] = dict(row)
            names.add(row["vendor_name"])
    if exists(conn, "vendor_work_batches"):
        for row in conn.execute("""SELECT vendor_name,MAX(CASE WHEN status='verified_live' OR verification_status='verified_live' THEN updated_at END) AS last_success,
            SUM(CASE WHEN excluded=0 AND verification_status NOT IN ('verified_live','verified') THEN 1 ELSE 0 END) AS open_batches
            FROM vendor_work_batches WHERE excluded=0 AND work_type='inventory_update' GROUP BY vendor_name"""):
            batches[row["vendor_name"].casefold()] = dict(row)
            names.add(row["vendor_name"])
    result = []
    for name in sorted(names, key=str.casefold):
        key = name.casefold()
        rule, f, b = rules.get(key, {}), files.get(key, {}), batches.get(key, {})
        configured_frequency = rule.get("expected_frequency_days")
        frequency = configured_frequency or app_settings.INVENTORY_VENDOR_UPDATE_DAYS
        age = age_hours(b.get("last_success"))
        overdue = age is not None and age > frequency*24
        status = "No verified update" if age is None else "Overdue" if overdue else "Current"
        result.append({"vendor": name, "settings_version": rule.get("version", 0), "frequency_days": frequency, "frequency_source": "vendor" if configured_frequency else "default", "last_success": b.get("last_success"), "last_received": f.get("last_received"),
                       "failed_files": f.get("failed_files", 0), "pending_files": f.get("pending_files", 0), "open_batches": b.get("open_batches", 0),
                       "overdue": overdue, "status": status})
    return result


def source_rows(conn):
    """Generic templates get the selected Inventory source without workflow-specific UI."""
    items, _ = catalog(conn)
    rules = settings(conn)["rules"]
    aliases = {r[0] for r in conn.execute("SELECT item_id FROM inventory_workspace_mappings")}
    headers = ["Style", "SKU", "Brand", "Store", "Size", "Color", "Stock route", "Shopify reported available", "Updated At"]
    rows = [{"_row_id": i["id"], "Style": i["style"], "SKU": i["sku"] or "", "Brand": i["brand"], "Store": i["store_name"],
             "Size": dimensions(i, rules)["size"], "Color": dimensions(i, rules)["color"], "Stock route": route_stock(i["style"], i["brand"], rules),
             "Shopify reported available": str(i["inventory_quantity"]) if i["inventory_quantity"] is not None else "", "Updated At": i["updated_at"] or ""}
            for i in items if i["id"] not in aliases]
    return headers, rows


def summary(conn):
    vendors = vendor_health(conn)
    open_issues = conn.execute("SELECT COUNT(*) FROM inventory_workspace_issues WHERE status!='Verified'").fetchone()[0]
    receipts = conn.execute("SELECT COUNT(*) FROM inventory_workspace_receipts WHERE expected>received OR received>inspected OR inspected>ready+damaged").fetchone()[0]
    # Missing history is a review gap, not evidence that the vendor missed a deadline.
    overdue_count = sum(v["overdue"] for v in vendors) if any(age_hours(v["last_success"]) is not None for v in vendors) else None
    return {"open_issues": open_issues, "overdue_vendors": overdue_count,
            "vendor_count": len(vendors), "vendors_needing_setup": sum(not v["last_success"] for v in vendors), "vendor_update_days": app_settings.INVENTORY_VENDOR_UPDATE_DAYS, "pending_receipts": receipts,
            "resolved_issues": conn.execute("SELECT COUNT(*) FROM inventory_workspace_issues WHERE status='Verified'").fetchone()[0]}


def detail(conn, item_id):
    item = find_item(conn, item_id)
    rules = settings(conn)["rules"]
    mappings = {r["item_id"]: dict(r) for r in conn.execute("SELECT * FROM inventory_workspace_mappings")}
    result = item_quantities(conn, item, rules, mappings)
    result["corrections"] = [{**dict(r), "proposal": json.loads(r["payload_json"])} for r in conn.execute("SELECT id,item_id,payload_json,status,created_by,reviewed_by,created_at,updated_at,error FROM inventory_workspace_corrections WHERE item_id=? ORDER BY created_at DESC LIMIT 30", (result["canonical_id"],))]
    rule = conn.execute("SELECT * FROM inventory_workspace_reorder_rules WHERE item_id=?", (result["canonical_id"],)).fetchone()
    result["reorder_rule"] = dict(rule) if rule else None
    result["reorder_suggestion"] = None
    if rule and result["identity_confirmed"] and not result["stale"] and result["available"] is not None and result["incoming"] is not None and result["route"] == "warehouse":
        result["reorder_suggestion"] = max(0, rule["target"] - result["available"] - result["incoming"]) if result["available"] < rule["minimum"] else 0
    result["aliases"] = [m for m in mappings.values() if m["canonical_id"] == result["canonical_id"]]
    result["issues"] = [dict(r) for r in conn.execute("SELECT * FROM inventory_workspace_issues WHERE item_id IN (?,?) ORDER BY created_at DESC", (item_id,result["canonical_id"]))]
    result["receipts"] = [dict(r) for r in conn.execute("SELECT * FROM inventory_workspace_receipts r WHERE item_id=? AND NOT EXISTS (SELECT 1 FROM inventory_workspace_receipt_sources s WHERE s.receipt_id=r.id) ORDER BY updated_at DESC", (item_id,))]
    result["activity"] = [dict(r) for r in conn.execute("SELECT * FROM inventory_workspace_activity WHERE record_id=? OR record_id IN (SELECT id FROM inventory_workspace_issues WHERE item_id=?) ORDER BY id DESC LIMIT 100", (item_id, item_id))]
    result["history"] = []
    if item["sku"] and exists(conn, "inventory_history_events"):
        from services.inventory_history import recorded_scope
        for row in conn.execute("SELECT payload_json FROM inventory_history_events WHERE sku=? AND current=1 ORDER BY recorded_date DESC", (item["sku"],)):
            entry = json.loads(row[0])
            store, location = recorded_scope(entry.get("store_location_raw") or "")
            store_code = (store or "").split("(",1)[0].strip().upper()
            if store_code and store_code != item["store_name"].upper():
                continue
            entry["scope_warning"] = None if store_code and location else "Historical log: store/location not confirmed; this is not current stock proof."
            result["history"].append(entry)
            if len(result["history"]) == 30:
                break
    return result
