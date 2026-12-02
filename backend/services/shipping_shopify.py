"""Read-only Shopify enrichment shared by Shipping pages. No sheet dependencies."""
from __future__ import annotations

import json
import re
import threading
import time
from datetime import datetime, timedelta, timezone

import requests
from database import get_db
from services.shipping_window import cutoff, includes, DAYS

LOCK = threading.Lock()
READY = False
API_VERSION = "2026-01"
FIELDS_VERSION = 2
FIELDS = """id legacyResourceId name createdAt updatedAt cancelledAt cancelReason
displayFinancialStatus displayFulfillmentStatus note tags customAttributes { key value }
risk { recommendation assessments { riskLevel } }
lineItems(first:50) { nodes { id title sku vendor quantity currentQuantity unfulfilledQuantity } pageInfo { hasNextPage endCursor } }
fulfillmentOrders(first:5) { nodes { id status requestStatus fulfillAt fulfillBy
 assignedLocation { name } fulfillmentHolds { reason reasonNotes displayReason }
 lineItems(first:20) { nodes { totalQuantity remainingQuantity lineItem { id sku } } pageInfo { hasNextPage endCursor } }
} pageInfo { hasNextPage endCursor } }
fulfillments(first:20) { id status displayStatus createdAt inTransitAt deliveredAt estimatedDeliveryAt
 trackingInfo { company number url }
 fulfillmentLineItems(first:20) { nodes { quantity lineItem { id sku } } pageInfo { hasNextPage endCursor } }
 events(first:10,reverse:true) { nodes { status happenedAt message } pageInfo { hasNextPage endCursor } }
} """


def ensure_schema():
    global READY
    if READY:
        return
    with get_db(write=True) as c:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS shipping_shopify_orders (
          store TEXT NOT NULL, order_id TEXT NOT NULL, legacy_id TEXT NOT NULL,
          order_number TEXT NOT NULL, payload_json TEXT NOT NULL, synced_at TEXT NOT NULL,
          PRIMARY KEY(store,order_id));
        CREATE INDEX IF NOT EXISTS shipping_shopify_order_number ON shipping_shopify_orders(store,order_number);
        CREATE INDEX IF NOT EXISTS shipping_shopify_order_identity ON shipping_shopify_orders(store,legacy_id);
        CREATE TABLE IF NOT EXISTS shipping_source_state (
          source TEXT PRIMARY KEY, payload_json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS shipping_order_dates (
          store TEXT NOT NULL, legacy_id TEXT NOT NULL, created_at TEXT,
          PRIMARY KEY(store,legacy_id));
        INSERT OR IGNORE INTO shipping_order_dates
          SELECT store,legacy_id,json_extract(payload_json,'$.createdAt') FROM shipping_shopify_orders;
        CREATE TABLE IF NOT EXISTS shipping_work_archive (
          page_id TEXT NOT NULL, shipment_id TEXT NOT NULL, work_json TEXT NOT NULL,
          archived_at TEXT NOT NULL, PRIMARY KEY(page_id,shipment_id));
        """)
    READY = True


def state(source):
    with get_db() as c:
        r = c.execute("SELECT payload_json FROM shipping_source_state WHERE source=?", (source,)).fetchone()
    return json.loads(r[0]) if r else {}


def save_state(source, data):
    with get_db(write=True) as c:
        c.execute("INSERT INTO shipping_source_state VALUES (?,?) ON CONFLICT(source) DO UPDATE SET payload_json=excluded.payload_json",
                  (source, json.dumps(data)))


from services.shipping_stores import SHOPIFY_STORES


def credentials():
    from services.shopify_service import get_store_creds
    with get_db() as c:
        try:
            rows = c.execute("SELECT store_name FROM store_credentials").fetchall()
        except Exception:
            return []
    # Reuse the application's credential selection, including IM's verified
    # data.db connection. A direct app.db token can belong to an obsolete app.
    return [get_store_creds(r["store_name"]) for r in rows if r["store_name"] in SHOPIFY_STORES]


def request(creds, query, variables=None):
    from services.shipping_sync_control import checkpoint, wait
    domain = str(creds.get("shop_domain") or "").strip().removeprefix("https://").rstrip("/")
    if not re.fullmatch(r"[a-zA-Z0-9-]+\.myshopify\.com", domain):
        raise RuntimeError("Shopify store domain is not a canonical myshopify.com domain")
    # Only queries are accepted; credentials cannot be used for mutations here.
    if not query.lstrip().startswith("query"):
        raise ValueError("Shipping only permits Shopify read queries")
    for attempt in range(4):
        checkpoint()
        try:
            response = requests.post(f"https://{domain}/admin/api/{API_VERSION}/graphql.json",
                                     json={"query": query, "variables": variables or {}},
                                     headers={"X-Shopify-Access-Token": creds.get("access_token") or ""}, timeout=(10, 35))
        except (requests.Timeout, requests.ConnectionError) as exc:
            if attempt < 3:
                wait(2 ** attempt)
                continue
            reason = "Shopify did not respond in time" if isinstance(exc, requests.Timeout) else "Could not connect to Shopify"
            raise RuntimeError(reason + " after 4 attempts. Already fetched data is kept; the next sync will retry.") from None
        if response.status_code == 429 and attempt < 3:
            wait(min(10, max(1, int(response.headers.get("Retry-After") or 2))))
            continue
        if response.status_code >= 400:
            raise RuntimeError(f"Shopify HTTP {response.status_code}; previous store data retained")
        body = response.json()
        errors = body.get("errors") or []
        if errors:
            if all(e.get("extensions", {}).get("code") == "THROTTLED" for e in errors) and attempt < 3:
                wait(2)
                continue
            # Never return partially denied data as a complete snapshot.
            raise RuntimeError("Shopify query unavailable: " + "; ".join(str(e.get("message") or "Unknown error") for e in errors)[:500])
        return body.get("data") or {}
    raise RuntimeError("Shopify rate limit; previous store data retained")


def complete_connection(creds, parent, field, selection, connection):
    nodes = list(connection.get("nodes") or [])
    info = connection.get("pageInfo") or {}
    seen = set()
    while info.get("hasNextPage"):
        cursor = info.get("endCursor")
        if not cursor or cursor in seen:
            raise RuntimeError("Shopify returned an incomplete pagination cursor")
        seen.add(cursor)
        kind = parent["id"].split("/")[-2]
        reverse = ",reverse:true" if field == "events" else ""
        q = f"query($id:ID!,$after:String!) {{ node(id:$id) {{ ... on {kind} {{ {field}(first:50,after:$after{reverse}) {{ nodes {{ {selection} }} pageInfo {{ hasNextPage endCursor }} }} }} }} }}"
        data = request(creds, q, {"id": parent["id"], "after": cursor}).get("node") or {}
        page = data.get(field)
        if not page:
            raise RuntimeError("Shopify connection disappeared during pagination")
        nodes.extend(page.get("nodes") or [])
        info = page.get("pageInfo") or {}
    return {"nodes": nodes, "pageInfo": {"hasNextPage": False}}


def complete_order(creds, order):
    order["lineItems"] = complete_connection(creds, order, "lineItems", "id title sku vendor quantity currentQuantity unfulfilledQuantity", order["lineItems"])
    order["fulfillmentOrders"] = complete_connection(creds, order, "fulfillmentOrders", "id status requestStatus fulfillAt fulfillBy assignedLocation { name } fulfillmentHolds { reason reasonNotes displayReason } lineItems(first:20) { nodes { totalQuantity remainingQuantity lineItem { id sku } } pageInfo { hasNextPage endCursor } }", order["fulfillmentOrders"])
    for fo in order["fulfillmentOrders"]["nodes"]:
        fo["lineItems"] = complete_connection(creds, fo, "lineItems", "totalQuantity remainingQuantity lineItem { id sku }", fo["lineItems"])
    for f in order.get("fulfillments") or []:
        f["events"] = complete_connection(creds, f, "events", "status happenedAt message", f["events"])
        f["fulfillmentLineItems"] = complete_connection(creds, f, "fulfillmentLineItems", "quantity lineItem { id sku }", f["fulfillmentLineItems"])
    # Order.fulfillments is a truncated array, not a cursor connection.
    if len(order.get("fulfillments") or []) >= 20:
        selection = "id status displayStatus createdAt inTransitAt deliveredAt estimatedDeliveryAt trackingInfo { company number url } fulfillmentLineItems(first:20) { nodes { quantity lineItem { id sku } } pageInfo { hasNextPage endCursor } } events(first:10,reverse:true) { nodes { status happenedAt message } pageInfo { hasNextPage endCursor } }"
        all_fulfillments = {f["id"]: f for f in order["fulfillments"]}
        for fo in order["fulfillmentOrders"]["nodes"]:
            q = "query($id:ID!){node(id:$id){...on FulfillmentOrder{fulfillments(first:50){nodes{" + selection + "}pageInfo{hasNextPage endCursor}}}}}"
            data = request(creds, q, {"id": fo["id"]}).get("node") or {}
            connection = complete_connection(creds, fo, "fulfillments", selection, data.get("fulfillments") or {})
            for f in connection["nodes"]:
                f["events"] = complete_connection(creds, f, "events", "status happenedAt message", f["events"])
                f["fulfillmentLineItems"] = complete_connection(creds, f, "fulfillmentLineItems", "quantity lineItem { id sku }", f["fulfillmentLineItems"])
                all_fulfillments[f["id"]] = f
        order["fulfillments"] = list(all_fulfillments.values())
        order["coverage_incomplete"] = not bool(order["fulfillmentOrders"]["nodes"])
    return order


def store_order(creds, order):
    with get_db(write=True) as c:
        c.execute("INSERT INTO shipping_order_dates VALUES (?,?,?) ON CONFLICT(store,legacy_id) DO UPDATE SET created_at=excluded.created_at", (creds["store_name"], str(order["legacyResourceId"]), order.get("createdAt")))
    if not includes(order.get("createdAt")):
        with get_db(write=True) as c:
            c.execute("DELETE FROM shipping_shopify_orders WHERE store=? AND legacy_id=?", (creds["store_name"], str(order["legacyResourceId"])))
        return False
    order = complete_order(creds, order)
    with get_db(write=True) as c:
        c.execute("INSERT INTO shipping_shopify_orders VALUES (?,?,?,?,?,?) ON CONFLICT(store,order_id) DO UPDATE SET legacy_id=excluded.legacy_id,order_number=excluded.order_number,payload_json=excluded.payload_json,synced_at=excluded.synced_at",
                  (creds["store_name"], order["id"], str(order["legacyResourceId"]), order["name"].lstrip("#"), json.dumps(order), datetime.now(timezone.utc).isoformat()))
    return True


def sync(search="", max_pages=None, on_batch=None):
    if not LOCK.acquire(blocking=False):
        return
    try:
        for creds in credentials():
            source = "shopify:" + creds["store_name"]
            prior = state(source)
            if not search and prior.get("checked_at") and time.time() - float(prior.get("checked_epoch") or 0) < 240:
                continue
            current = dict(prior)
            try:
                meta = request(creds, "query { shop { name myshopifyDomain ianaTimezone } currentAppInstallation { accessScopes { handle } } }")
                scopes = {x["handle"] for x in meta["currentAppInstallation"]["accessScopes"]}
                current.update(shop=meta["shop"], scopes=sorted(scopes), status="syncing", error="")
                required = {"read_orders", "write_orders"} & scopes
                fulfillment = any("fulfillment_orders" in x for x in scopes)
                if not required or not fulfillment:
                    raise RuntimeError("Shopify order or fulfillment-order access is missing; enrichment unavailable")
                # Connection recovery is separate from full import completion.
                # Do not leave an old timeout visible throughout a long import.
                if not search:
                    save_state(source, current)
                started = datetime.now(timezone.utc)
                if search:
                    term = search.lstrip("#")
                    if not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", term):
                        continue
                    queries = [f"name:{term}"]
                elif prior.get("last_success_at") and prior.get("window_days") == DAYS and prior.get("fields_version") == FIELDS_VERSION:
                    since = datetime.fromisoformat(prior["last_success_at"]) - timedelta(minutes=5)
                    queries = ["updated_at:>=" + since.isoformat()]
                else:
                    queries = [""]
                queries = [f"({q}) AND created_at:>={cutoff(started).isoformat()} AND created_at:<={started.isoformat()}" if q else f"created_at:>={cutoff(started).isoformat()} AND created_at:<={started.isoformat()}" for q in queries]
                pages = 0
                complete = True
                for query in queries:
                    cursor = None
                    while True:
                        data = request(creds, "query($query:String!,$after:String){ orders(first:20,query:$query,after:$after,sortKey:UPDATED_AT){nodes{" + FIELDS + "}pageInfo{hasNextPage endCursor}}}", {"query": query, "after": cursor})
                        page = data["orders"]
                        imported = [order for order in page["nodes"] if store_order(creds, order)]
                        if on_batch:
                            on_batch([{"store": creds["store_name"], "legacy_id": str(o["legacyResourceId"]), "order_number": o["name"].lstrip("#"), "order": o, "synced_at": datetime.now(timezone.utc).isoformat()} for o in imported])
                        pages += 1
                        if not page["pageInfo"]["hasNextPage"]:
                            break
                        if max_pages and pages >= max_pages:
                            complete = False
                            break
                        following = page["pageInfo"].get("endCursor")
                        if not following or following == cursor:
                            raise RuntimeError("Shopify order pagination did not advance")
                        cursor = following
                    if not complete:
                        break
                if search:
                    # A successful lookup cannot certify a complete store import.
                    current.update(status=prior.get("status") or "partial", error=prior.get("error") or "")
                else:
                    current.update(status="connected" if complete else "partial", error="")
                if complete and not search:
                    current["last_success_at"] = started.isoformat()
                    current["window_days"] = DAYS
                    current["fields_version"] = FIELDS_VERSION
                if not search:
                    current.update(checked_at=started.isoformat(), checked_epoch=time.time() if complete else 0)
            except Exception as exc:
                current.update(status="unavailable", error=str(exc)[:600], checked_at=datetime.now(timezone.utc).isoformat(), checked_epoch=time.time())
            save_state(source, current)
    finally:
        LOCK.release()


def fetch_ids(store, ids):
    """Resolve old ShipStation reimports by exact Shopify identity, not date/name."""
    creds = next((x for x in credentials() if x["store_name"] == store), None)
    if not creds or state("shopify:" + store).get("status") == "unavailable":
        return
    attempted = 0
    for oid in sorted(ids):
        with get_db() as c:
            exists = c.execute("SELECT 1 FROM shipping_shopify_orders WHERE store=? AND legacy_id=?", (store, oid)).fetchone()
        if exists:
            continue
        attempt_key = "shopify-order:" + store + ":" + oid
        if time.time() - float(state(attempt_key).get("attempt_epoch") or 0) < 3600:
            continue
        if attempted >= 50:
            break
        attempted += 1
        try:
            data = request(creds, "query($id:ID!){order(id:$id){" + FIELDS + "}}", {"id": "gid://shopify/Order/" + oid})
            if data.get("order"):
                store_order(creds, data["order"])
            save_state(attempt_key, {"attempt_epoch": time.time(), "status": "resolved" if data.get("order") else "not_returned"})
        except Exception as exc:
            save_state(attempt_key, {"attempt_epoch": time.time(), "status": "failed"})
            current = state("shopify:" + store)
            current["error"] = "Some historical source orders could not be resolved: " + str(exc)[:300]
            save_state("shopify:" + store, current)
            break


def cached():
    with get_db() as c:
        rows = c.execute("SELECT * FROM shipping_shopify_orders").fetchall()
        states = c.execute("SELECT source,payload_json FROM shipping_source_state").fetchall()
    return [dict(r) | {"order": json.loads(r["payload_json"])} for r in rows], {r["source"]: json.loads(r["payload_json"]) for r in states}


def store_key(name):
    # Explicit aliases verified against the connected ShipStation stores; no
    # guesses based on order numbers or fuzzy brand matches.
    return {"thedressoutlet": "tdo", "wholesaledressoutlet": "wdo", "koscouture": "kos", "immediateapparel": "im"}.get(re.sub(r"[^a-z0-9]", "", str(name).lower()), "")
