"""Local inventory work derived from source evidence; never writes store quantities."""
from collections import defaultdict
import hashlib
import json
import threading

from database import get_db
from services import inventory_workspace as w

_scan_lock = threading.Lock()


def shared_candidates(conn):
    from services.inventory_read_cache import read_cache
    return read_cache.read(conn, "shared-candidates", lambda: _shared_candidates(conn), dependencies=(w.app_settings.DATA_DB_PATH,))


def _shared_candidates(conn):
    items, _ = w.catalog(conn)
    rules = w.settings(conn)["rules"]
    existing = {r[0] for r in conn.execute("SELECT item_id FROM inventory_workspace_mappings")}
    primary = defaultdict(list)
    for item in items:
        if item["store_name"].upper() != "TDO" or not item["identity_confirmed"]:
            continue
        dims = w.dimensions(item, rules)
        if all(dims.values()):
            primary[(item["style"].strip().casefold(), dims["size"].strip().casefold(), dims["color"].strip().casefold())].append(item)
    result = []
    for item in items:
        if item["store_name"].upper() != "KOS" or item["id"] in existing:
            continue
        dims = w.dimensions(item, rules)
        matches = primary.get((item["style"].strip().casefold(), dims["size"].strip().casefold(), dims["color"].strip().casefold()), []) if item["identity_confirmed"] and all(dims.values()) else []
        result.append({"item_id": item["id"], "style": item["style"], "sku": item["sku"], **dims,
                       "canonical_id": matches[0]["id"] if len(matches) == 1 else None,
                       "reason": "Unique catalogue style, size and color" if len(matches) == 1 else "Review product identity and size/color mapping"})
    return result


def scan(actor_id=0):
    if not _scan_lock.acquire(blocking=False):
        return {"status": "running"}
    try:
        with get_db() as conn:
            if not w.exists(conn, "inventory_workspace_check_state"):
                return {"status": "not_initialized"}
            rules = w.settings(conn)["rules"]
            items, _ = w.catalog(conn)
            mappings = {r["item_id"]: dict(r) for r in conn.execute("SELECT * FROM inventory_workspace_mappings")}
            previous = {r["item_id"]: r["signature"] for r in conn.execute("SELECT * FROM inventory_workspace_check_state")}
            changes = []
            warehouse_stores = {location['store'].upper() for location in rules['locations'] if location['kind'] == 'warehouse'}
            candidates = [item for item in items if item['id'] not in mappings and item['identity_confirmed']
                          and item['store_name'].upper() in warehouse_stores
                          and w.route_stock(item['style'], item['brand'], rules) == 'warehouse']
            context = w.quantity_context(conn, candidates)
            for item in candidates:
                stock = w.item_quantities(conn, item, rules, {}, **context)
                reason = "Warehouse stock needs confirmation" if stock["available"] is None or stock["stale"] else "Warehouse available stock is zero" if stock["available"] <= 0 else None
                signature = hashlib.sha256(json.dumps([reason, stock["available"], stock["on_hand"]]).encode()).hexdigest()
                if signature != previous.get(item["id"]):
                    changes.append((item["id"], signature, reason))
        created = 0
        # Small transactions avoid holding the writer for the entire catalogue scan.
        for offset in range(0, len(changes), 100):
            with get_db(write=True) as conn:
                for item_id, signature, reason in changes[offset:offset+100]:
                    if reason:
                        old = conn.execute("SELECT id FROM inventory_workspace_issues WHERE item_id=? AND kind='physical_check' AND status!='Verified'", (item_id,)).fetchone()
                        if not old:
                            issue_id = w.create_issue(conn, item_id, "physical_check", reason, actor_id)
                            conn.execute("UPDATE inventory_workspace_issues SET next_action=? WHERE id=?", ("Refresh warehouse stock, count the exact size/color, and record the result. If unavailable, review vendor sourcing or customer alternatives.", issue_id))
                            created += 1
                    conn.execute("INSERT INTO inventory_workspace_check_state VALUES(?,?,?) ON CONFLICT(item_id) DO UPDATE SET signature=excluded.signature,checked_at=excluded.checked_at", (item_id, signature, w.stamp()))
        return {"status": "complete", "created": created, "checked": len(items)}
    finally:
        _scan_lock.release()


def register_scheduler(scheduler):
    scheduler.add_job(scan, "interval", minutes=5, id="inventory_physical_checks", replace_existing=True, max_instances=1, coalesce=True)
    scheduler.add_job(sync_receiving, "interval", minutes=5, id="inventory_receiving_sources", replace_existing=True, max_instances=1, coalesce=True)


def sync_receiving():
    with get_db() as conn:
        if not w.exists(conn,"inventory_workspace_transfer_cache"):
            return
    from services.inventory_receiving import sync_transfers
    return sync_transfers()


def issue_report(conn, start=None, end=None):
    rows = [dict(r) for r in conn.execute("SELECT * FROM inventory_workspace_issues")]
    opened = [r for r in rows if r["status"] != "Verified"]
    resolved = [r for r in rows if r["status"] == "Verified" and (not start or r["updated_at"][:10] >= start) and (not end or r["updated_at"][:10] <= end)]
    status_counts = {stage: sum(r["status"] == stage for r in (resolved if stage == "Verified" else opened)) for stage in w.STAGES}
    return {"open": len(opened), "unassigned": sum(not r["owner_id"] for r in opened), "resolved": len(resolved),
            "in_progress": sum(status_counts[stage] for stage in ("Assigned", "Checked", "Corrected")), "status_counts": status_counts,
            "oldest_open_days": round(max((w.age_hours(r["created_at"]) or 0 for r in opened), default=0)/24, 1),
            "age_bands": {label: sum(low <= (w.age_hours(r["created_at"]) or 0)/24 < high for r in opened)
                          for label, low, high in [("Under 7 days",0,7),("7–29 days",7,30),("30 days or more",30,float('inf'))]}}
