"""Reviewed physical-count corrections with CAS and source readback."""
import json
import uuid

from fastapi import HTTPException
from database import get_db
from services import inventory_workspace as w, inventory_workspace_stock as stock

SET_QUANTITY = """mutation InventoryPhysicalCount($input: InventorySetQuantitiesInput!, $key: String!) {
 inventorySetQuantities(input: $input) @idempotent(key: $key) {
  inventoryAdjustmentGroup { reason referenceDocumentUri changes { name delta quantityAfterChange } }
  userErrors { code field message }
 }
}"""


def warehouse(conn, item_id, location_id):
    item = w.find_item(conn, item_id)
    mapping = conn.execute("SELECT canonical_id FROM inventory_workspace_mappings WHERE item_id=?", (item_id,)).fetchone()
    if mapping:
        item = w.find_item(conn, mapping[0])
    allowed = any(l["store"].upper() == item["store_name"].upper() and l["location_id"] == location_id and l["kind"] == "warehouse" for l in w.settings(conn)["rules"]["locations"])
    if not allowed:
        raise HTTPException(422, "Select a configured warehouse location for the primary stock item")
    return item


def level(payload, location_id):
    match = next((l for l in payload["levels"] if l["location_id"] == location_id), None)
    if not match or match.get("on_hand") is None:
        raise HTTPException(422, "A current tracked warehouse on-hand quantity is required")
    return match


def propose(item_id, location_id, quantity, evidence, actor_id):
    with get_db() as conn:
        item = warehouse(conn, item_id, location_id)
    payload, checked = stock.fetch_stock(item)
    current = level(payload, location_id)["on_hand"]
    if current == quantity:
        raise HTTPException(422, "The physical count already matches on-hand stock; no correction is needed")
    proposal_id = uuid.uuid4().hex
    data = {"item_id": item["id"], "store": item["store_name"], "product_id": item["product_id"], "variant_id": item["variant_id"],
            "inventory_item_id": payload["inventory_item_id"], "location_id": location_id, "expected": current,
            "quantity": quantity, "evidence": evidence, "checked_at": checked}
    with get_db(write=True) as conn:
        conn.execute("INSERT INTO inventory_workspace_corrections(id,item_id,payload_json,status,created_by,created_at,updated_at) VALUES(?,?,?,'pending',?,?,?)", (proposal_id,item["id"],json.dumps(data),actor_id,w.stamp(),w.stamp()))
        w.activity(conn, item["id"], actor_id, "Stock correction proposed", json.dumps(data))
    return proposal_id


def approve(proposal_id, actor_id):
    with get_db(write=True) as conn:
        row = conn.execute("SELECT * FROM inventory_workspace_corrections WHERE id=?", (proposal_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Correction not found")
        if row["status"] != "pending":
            raise HTTPException(409, "This correction has already been reviewed; refresh its result")
        data = json.loads(row["payload_json"])
        if w.age_hours(data["checked_at"]) is None or w.age_hours(data["checked_at"]) > w.settings(conn)["rules"]["freshness_hours"]:
            raise HTTPException(409, "Physical count evidence is stale. Record a new count before approval")
        item = warehouse(conn, row["item_id"], data["location_id"])
        conn.execute("UPDATE inventory_workspace_corrections SET status='applying',reviewed_by=?,updated_at=? WHERE id=?", (actor_id,w.stamp(),proposal_id))
        w.activity(conn, item["id"], actor_id, "Stock correction approved", proposal_id)
    sent = False
    try:
        payload, _ = stock.fetch_stock(item)
        if payload["inventory_item_id"] != data["inventory_item_id"] or level(payload, data["location_id"])["on_hand"] != data["expected"]:
            raise HTTPException(409, "Warehouse quantity or identity changed. Recount and submit a new proposal")
        sent = True
        result = stock._read_stock(item, query=SET_QUANTITY, api_version="2026-10", variables={"key": proposal_id,
            "input": {"name": "on_hand", "reason": "correction", "referenceDocumentUri": f"inventory://physical-count/{proposal_id}",
                      "quantities": [{"inventoryItemId": f"gid://shopify/InventoryItem/{data['inventory_item_id']}",
                                      "locationId": f"gid://shopify/Location/{data['location_id']}", "quantity": data["quantity"], "changeFromQuantity": data["expected"]}]}})
        receipt = (result.get("data") or {}).get("inventorySetQuantities") or {}
        if result.get("errors") or receipt.get("userErrors"):
            errors = result.get("errors") or receipt["userErrors"]
            sent = False  # Shopify explicitly rejected the write.
            raise HTTPException(409, "; ".join(e.get("message", "Correction rejected") for e in errors))
        if not receipt.get("inventoryAdjustmentGroup"):
            raise HTTPException(502, "No Shopify adjustment receipt was returned; verify the source before further action")
        with get_db(write=True) as conn:
            conn.execute("UPDATE inventory_workspace_corrections SET status='applied_unverified',result_json=?,updated_at=? WHERE id=?", (json.dumps(receipt),w.stamp(),proposal_id))
        return verify(proposal_id, actor_id)
    except Exception as exc:
        with get_db(write=True) as conn:
            row = conn.execute("SELECT status FROM inventory_workspace_corrections WHERE id=?", (proposal_id,)).fetchone()
            if row[0] == "applying":
                conn.execute("UPDATE inventory_workspace_corrections SET status=?,error=?,updated_at=? WHERE id=?", ("application_unknown" if sent else "rejected", str(getattr(exc,"detail",exc))[:1000],w.stamp(),proposal_id))
        raise


def verify(proposal_id, actor_id):
    with get_db() as conn:
        row = conn.execute("SELECT * FROM inventory_workspace_corrections WHERE id=?", (proposal_id,)).fetchone()
        if not row or row["status"] not in {"applied_unverified","application_unknown","verified"}:
            raise HTTPException(409, "Only an attempted correction can be checked")
        data = json.loads(row["payload_json"])
        item = warehouse(conn,row["item_id"],data["location_id"])
    payload, checked = stock.fetch_stock(item)
    observed = level(payload,data["location_id"])["on_hand"]
    confirmed = bool(row["result_json"]) and observed == data["quantity"] and payload["inventory_item_id"] == data["inventory_item_id"]
    with get_db(write=True) as conn:
        conn.execute("UPDATE inventory_workspace_corrections SET status=?,error=?,updated_at=? WHERE id=?", ("verified" if confirmed else "applied_unverified" if row["result_json"] else "application_unknown", None if confirmed else f"Current on-hand: {observed}. Review the source and adjustment receipt.", checked,proposal_id))
        conn.execute("INSERT INTO inventory_workspace_stock_snapshots VALUES(?,?,?) ON CONFLICT(item_id) DO UPDATE SET payload_json=excluded.payload_json,checked_at=excluded.checked_at", (item["id"],json.dumps(payload),checked))
        w.activity(conn,item["id"],actor_id,"Correction source readback",f"{proposal_id}: on-hand {observed}; {'verified' if confirmed else 'needs review'}")
    return {"status": "verified" if confirmed else "needs_review", "observed_on_hand": observed}


def reject(proposal_id, reason, actor_id):
    with get_db(write=True) as conn:
        row = conn.execute("SELECT item_id,status FROM inventory_workspace_corrections WHERE id=?",(proposal_id,)).fetchone()
        if not row or row["status"] != "pending":
            raise HTTPException(409,"Only a pending correction can be rejected")
        conn.execute("UPDATE inventory_workspace_corrections SET status='rejected',reviewed_by=?,error=?,updated_at=? WHERE id=?",(actor_id,reason,w.stamp(),proposal_id))
        w.activity(conn,row["item_id"],actor_id,"Stock correction rejected",f"{proposal_id}: {reason}")
    return {"status":"rejected"}
