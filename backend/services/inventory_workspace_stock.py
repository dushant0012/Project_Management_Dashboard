"""Read exact Shopify variant stock into a local snapshot; never mutate Shopify."""
import json
import logging
import threading
import time

import requests
from fastapi import HTTPException

from database import get_db
from services import inventory_workspace as workspace

_locks = [threading.Lock() for _ in range(32)]
logger = logging.getLogger(__name__)
QUERY = """query InventoryWorkspaceStock($id: ID!) {
  productVariant(id: $id) {
    id product { id }
    inventoryItem {
      id tracked
      inventoryLevels(first: 100) {
        nodes {
          location { id name }
          quantities(names: ["available", "on_hand", "committed", "incoming", "reserved", "damaged", "safety_stock", "quality_control"]) { name quantity }
        }
        pageInfo { hasNextPage }
      }
    }
  }
}"""


def _read_stock(item, *, query=QUERY, variables=None, api_version=None):
    from services import shopify_service
    from config import settings
    try:
        creds = shopify_service.get_creds_with_valid_token(item["store_name"])
        domain = creds["shop_domain"].strip().lower()
        used_fallback = False
        for attempt in range(3):
            try:
                response = requests.post(
                    f"https://{domain}/admin/api/{api_version or creds.get('api_version') or settings.SHOPIFY_API_VERSION}/graphql.json",
                    headers={"X-Shopify-Access-Token": creds["access_token"]},
                    json={"query": query, "variables": variables if variables is not None else {"id": f"gid://shopify/ProductVariant/{item['variant_id']}"}},
                    timeout=(5, 25),
                )
            except (requests.Timeout, requests.ConnectionError):
                if attempt == 2:
                    raise
                time.sleep(0.5 * (attempt + 1))
                continue
            if response.status_code == 401:
                # Reuse the existing credential selector, but only for this same
                # Shopify shop. Long-lived app tokens must not be OAuth-refreshed.
                shopify_service._mark_credential_auth_failed(creds)
                alternative = shopify_service.get_creds_with_valid_token(item["store_name"])
                if not used_fallback and attempt < 2 and alternative.get("shop_domain", "").strip().lower() == domain and alternative.get("access_token") != creds.get("access_token"):
                    creds = alternative
                    used_fallback = True
                    continue
                raise HTTPException(502, "TDO Shopify connection is unauthorized. Reconnect the store in Connections; previous stock is retained." if item["store_name"].upper() == "TDO" else "Shopify connection is unauthorized. Reconnect this store in Connections; previous stock is retained.")
            if response.status_code == 403:
                raise HTTPException(502, "The Shopify connection cannot read inventory. Check its inventory access; previous stock is retained.")
            if response.status_code == 429 or response.status_code >= 500:
                try:
                    delay = float(response.headers.get("Retry-After", 1))
                except (TypeError, ValueError):
                    delay = 1
                if attempt < 2 and 0 <= delay <= 3:
                    time.sleep(delay)
                    continue
            response.raise_for_status()
            body = response.json()
            errors = body.get("errors") or []
            if errors and all(e.get("extensions", {}).get("code") == "THROTTLED" for e in errors) and attempt < 2:
                time.sleep(1)
                continue
            return body
    except (requests.RequestException, KeyError, ValueError, RuntimeError) as exc:
        logger.warning("Inventory stock refresh failed store=%s cause=%s status=%s", item["store_name"], type(exc).__name__, getattr(getattr(exc, "response", None), "status_code", None))
        raise HTTPException(502, "Shopify stock could not refresh. Previous stock is retained; retry shortly.") from exc


def fetch_stock(item):
    body = _read_stock(item)
    if body.get("errors"):
        raise HTTPException(502, "Shopify could not read inventory states. Check the connected store's inventory access.")
    node = (body.get("data") or {}).get("productVariant")
    if not node:
        raise HTTPException(404, "This variant is no longer available in Shopify. Previous stock is retained.")
    short = lambda value: str(value or "").rsplit("/", 1)[-1]
    if short(node.get("id")) != str(item["variant_id"]) or short((node.get("product") or {}).get("id")) != str(item["product_id"]):
        raise HTTPException(502, "Shopify variant identity did not match. Stock was not replaced.")
    inventory = node.get("inventoryItem") or {}
    connection = inventory.get("inventoryLevels") or {}
    if not inventory.get("id") or connection.get("pageInfo", {}).get("hasNextPage"):
        raise HTTPException(502, "Shopify returned incomplete inventory locations. Previous stock is retained.")
    checked = workspace.stamp()
    levels = []
    if inventory.get("tracked") is True:
        for level in connection.get("nodes", []):
            quantities = {q["name"]: q.get("quantity") for q in level.get("quantities", [])}
            held = [quantities.get(k) for k in ("reserved", "damaged", "safety_stock", "quality_control")]
            levels.append({"location_id": short(level["location"]["id"]),
                           "location_name": level["location"].get("name"),
                           **{k: quantities.get(k) for k in ("available", "on_hand", "committed", "incoming")},
                           "unavailable": sum(held) if all(v is not None for v in held) else None,
                           "updated_at": checked, "shopify_updated_at": checked})
    return {"inventory_item_id": short(inventory["id"]), "tracked": inventory.get("tracked"), "levels": levels}, checked


def refresh_stock(item_id):
    # Shared listings refresh the canonical item. Network access is outside DB transactions.
    with get_db() as conn:
        mapping = conn.execute("SELECT canonical_id FROM inventory_workspace_mappings WHERE item_id=?", (item_id,)).fetchone()
        canonical = mapping[0] if mapping else item_id
        item = workspace.find_item(conn, canonical)
    with _locks[hash(canonical) % len(_locks)]:
        with get_db() as conn:
            previous = conn.execute("SELECT checked_at FROM inventory_workspace_stock_snapshots WHERE item_id=?", (canonical,)).fetchone()
        if previous and workspace.age_hours(previous[0]) is not None and workspace.age_hours(previous[0]) < 30 / 3600:
            return {"checked_at": previous[0]}
        payload, checked = fetch_stock(item)
        with get_db(write=True) as conn:
            conn.execute("""INSERT INTO inventory_workspace_stock_snapshots VALUES(?,?,?)
                ON CONFLICT(item_id) DO UPDATE SET payload_json=excluded.payload_json,checked_at=excluded.checked_at""",
                (canonical, json.dumps(payload), checked))
            conn.execute("""UPDATE product_variants SET inventory_item_id=?
                WHERE UPPER(store_name)=? AND product_id=? AND variant_id=?""",
                (payload["inventory_item_id"], item["store_name"].upper(), item["product_id"], item["variant_id"]))
        return {"checked_at": checked}
