"""Read-only marketplace source diagnostics and paginated normalized imports.

Direct seller-account credentials are absent in the current configuration.
Shopify and ShipStation diagnostics therefore never assert original-order,
inventory, account-health or finance coverage. No external write is implemented.
"""
from __future__ import annotations

import json
import logging
import re
import threading
import time
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode, urlsplit

import httplib2

from config import settings
from database import background_sync_context, get_db
from services import marketplace_workspace as workspace

logger = logging.getLogger(__name__)
_lock = threading.Lock()


class SourceReadError(RuntimeError):
    def __init__(self, message, calls=0):
        super().__init__(message)
        self.calls = calls


def _freshdesk_host(url):
    host = (urlsplit(url).hostname or "").lower()
    return host == "freshdesk.com" or host.endswith(".freshdesk.com")


def read_json(url, headers, *, body=None, attempts=3, with_headers=False):
    """Transport already verified live in this environment; sanitized failures."""
    if not workspace.safe_url(url):
        raise SourceReadError("Source URL must be HTTPS without embedded credentials")
    freshdesk = _freshdesk_host(url)
    if freshdesk:
        from services.freshdesk_service import freshdesk_retry_after, note_freshdesk_budget, note_freshdesk_limit, wait_for_freshdesk_slot
    limit = attempts
    attempt = 0
    while attempt < limit:
        try:
            if freshdesk:
                wait_for_freshdesk_slot()
            response, content = httplib2.Http(timeout=20).request(url, method="POST" if body else "GET",
                headers=headers, body=json.dumps(body) if body else None, redirections=0)
            status = int(response.status)
            if 300 <= status < 400:
                raise SourceReadError(f"HTTP {status}: source redirect refused", attempt + 1)
            if status == 429 or status >= 500:
                if status == 429 and freshdesk:
                    limit = max(limit, attempts + 3)
                if attempt + 1 < limit:
                    if status == 429 and freshdesk:
                        delay = note_freshdesk_limit(freshdesk_retry_after(response))
                    else:
                        try:
                            delay = float(response.get("retry-after", 2 ** attempt))
                        except (TypeError, ValueError):
                            delay = 2 ** attempt
                        delay = min(max(delay, 0), 10)
                    time.sleep(delay)
                    attempt += 1
                    continue
            if status >= 400:
                raise SourceReadError(f"HTTP {status}", attempt + 1)
            if freshdesk:
                note_freshdesk_budget(response)
            parsed = json.loads(content)
            if not isinstance(parsed, (dict, list)):
                raise SourceReadError(f"HTTP {status}: unsupported response shape", attempt + 1)
            return (parsed, status, attempt + 1, dict(response)) if with_headers else (parsed, status, attempt + 1)
        except SourceReadError:
            raise
        except Exception as exc:
            if attempt + 1 >= limit:
                # Do not attach request exception text: it can contain credentials.
                raise SourceReadError("Connection failed: " + type(exc).__name__, attempt + 1) from None
            time.sleep(2 ** attempt)
            attempt += 1
    raise SourceReadError("Source read failed")


def save_health(conn, source, name, *, status, message, records_count=None, calls=0,
                cursor=None, complete=False, metadata=None, checked_at=None):
    stamp = workspace.now_iso()
    prior = conn.execute("SELECT last_success_at,metadata_json FROM marketplace_sync_health WHERE source=?", (source,)).fetchone()
    success = stamp if status == "success" else (prior[0] if prior else None)
    metadata = {**(json.loads(prior["metadata_json"]) if prior else {}), **(metadata or {})}
    conn.execute("""INSERT INTO marketplace_sync_health(source,name,status,message,last_attempt_at,last_success_at,
        checked_at,cursor,coverage_complete,records_count,calls,metadata_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(source) DO UPDATE SET name=excluded.name,status=excluded.status,message=excluded.message,
        last_attempt_at=excluded.last_attempt_at,last_success_at=excluded.last_success_at,
        checked_at=COALESCE(excluded.checked_at,marketplace_sync_health.checked_at),
        cursor=COALESCE(excluded.cursor,marketplace_sync_health.cursor),coverage_complete=excluded.coverage_complete,
        records_count=COALESCE(excluded.records_count,marketplace_sync_health.records_count),calls=excluded.calls,
        metadata_json=excluded.metadata_json""",
        (source, name, status, message, stamp, success, checked_at, cursor, int(complete), records_count, calls, workspace.json_text(metadata or {})))


def import_normalized_page(conn, page):
    """Adapters pass verified canonical fields, never guess native seller schemas."""
    changed = 0
    for order in page.get("orders", []):
        identity, is_changed = workspace.upsert_order(conn, order)
        changed += is_changed
        # Deadlines can elapse while the source record itself stays unchanged.
        # Evaluate the saved (potentially newer) order after deduplication.
        order = json.loads(conn.execute("SELECT record_json FROM marketplace_orders WHERE id=?", (identity,)).fetchone()[0])
        for rule in workspace.shipping_rules(order, import_grace_seconds=page.get("import_grace_seconds")):
            titles = {"overdue_shipment": "Order missed shipping deadline", "missing_import": "Order missing from expected route",
                      "cancellation_review": "Etsy cancellation needs downstream review", "tracking_failed": "Marketplace tracking acknowledgment failed"}
            workspace.upsert_work(conn, {"channel": order["channel"], "account_id": order["account_id"],
                "entity_id": identity, "rule": rule, "kind": "Orders", "title": titles[rule], "scope": order["source_order_id"],
                "expected": "Original marketplace order meets the required routing and shipment evidence",
                "observed": order.get("observation", titles[rule]), "next_action": "Review the original order and verify the downstream outcome",
                "due_at": order.get("ship_by"), "due_basis": "Original marketplace deadline", "severity": "failed",
                "amount_minor": order.get("amount_minor"), "currency": order.get("currency"), "source_links": order.get("source_links", [])})
    for event in page.get("stock_events", []):
        workspace.apply_stock_event(conn, event)
    for entry in page.get("financial_entries", []):
        workspace.upsert_financial_entry(conn, entry)
    for item in page.get("work", []):
        workspace.upsert_work(conn, item)
    for batch in page.get("inventory_batches", []):
        workspace.reconcile_inventory_batch(conn, **batch)
    for verification in page.get("verifications", []):
        workspace.save_verification(conn, **verification)
    return changed


def import_pages(source, name, fetch_page, *, cursor=None, max_pages=100):
    """Save every successful page; a failed cursor resumes that page on retry.

    fetch_page returns normalized {orders,stock_events,financial_entries,work,
    next_cursor,complete}. This contract deliberately is not a vendor API claim.
    """
    count, calls, pages_saved = 0, 0, 0
    if cursor is None:
        with get_db() as conn:
            old = conn.execute("SELECT cursor FROM marketplace_sync_health WHERE source=?", (source,)).fetchone()
        cursor = old[0] if old else None
    current = cursor or None
    try:
        for _ in range(max_pages):
            calls += 1
            page = fetch_page(current)
            with background_sync_context(), get_db(write=True) as conn:
                workspace.ensure_schema(conn)
                count += import_normalized_page(conn, page)
                pages_saved += 1
                next_cursor = page.get("next_cursor")
                complete = next_cursor is None and page.get("complete") is True
                save_health(conn, source, name, status="success" if complete else "partial",
                            message="Complete source import" if complete else "Partial source import; more evidence required",
                            records_count=count, calls=calls, cursor=(page.get("checkpoint") or "") if complete else next_cursor or current, complete=complete,
                            checked_at=workspace.now_iso())
            if next_cursor is None:
                return {"status": "success" if complete else "partial", "records": count, "calls": calls, "cursor": current}
            if next_cursor == current:
                raise SourceReadError("Repeated upstream cursor")
            current = next_cursor
        raise SourceReadError("Pagination limit reached; resume saved cursor")
    except Exception as exc:
        logger.exception("Marketplace normalized import failed for source %s", source)
        message = str(exc) if isinstance(exc, SourceReadError) else type(exc).__name__
        with background_sync_context(), get_db(write=True) as conn:
            workspace.ensure_schema(conn)
            save_health(conn, source, name, status="partial" if pages_saved else "failed", message=message,
                        records_count=count, calls=calls, cursor=current, complete=False)
        return {"status": "partial" if pages_saved else "failed", "records": count, "calls": calls, "cursor": current}


def _shopify_probe():
    from services.shopify_service import get_store_creds
    creds = get_store_creds("TDO")
    version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    # The complete selection was checked live on the configured account.
    query = "{ orders(first:2,reverse:true) { nodes { id name createdAt sourceName app { name } channelInformation { app { title } channelId } } pageInfo { hasNextPage endCursor } } }"
    payload, status, calls = read_json(f"https://{creds['shop_domain']}/admin/api/{version}/graphql.json",
        {"X-Shopify-Access-Token": creds["access_token"], "Content-Type": "application/json"}, body={"query": query})
    if payload.get("errors"):
        raise SourceReadError(f"HTTP {status}: Shopify GraphQL source access failed", calls)
    orders = payload.get("data", {}).get("orders")
    if not isinstance(orders, dict) or not isinstance(orders.get("nodes"), list):
        raise SourceReadError(f"HTTP {status}: Shopify order evidence unavailable", calls)
    return {"records_count": len(orders["nodes"]), "calls": calls,
            "message": f"HTTP {status}: TDO order-source read succeeded; seller-account mapping and original-order coverage remain unverified",
            "metadata": {"used_in": ["Order route checks"], "coverage": "Diagnostic sample only", "has_next_page": orders.get("pageInfo", {}).get("hasNextPage")}}


def normalize_sellbrite_order(raw, shop_domain):
    """Only the exact attributes observed live identify the marketplace route."""
    if raw.get("source_name") != "sellbrite":
        return None
    attrs = {}
    for attribute in raw.get("note_attributes") or []:
        if not isinstance(attribute, dict):
            continue
        name, value = attribute.get("name"), attribute.get("value")
        if name in attrs and attrs[name] != value and name in {"Channel", "Sales Channel Order#"}:
            return None
        attrs[name] = value
    channel = {"amazon": "Amazon", "walmart": "Walmart", "ebay": "eBay", "etsy": "Etsy"}.get(str(attrs.get("Channel") or "").lower())
    original = str(attrs.get("Sales Channel Order#") or "").strip()
    if not channel or not original:
        return None
    shopify_id = str(raw["id"])
    # Only currencies with a verified two-decimal contract feed this adapter.
    # Other currencies retain order identity without guessed monetary precision.
    supported_currency = raw.get("currency") in {"USD", "CAD", "EUR", "GBP", "AUD", "NZD"}
    def money(value):
        return workspace.minor_units(value) if supported_currency else None
    record = {"channel": channel, "account_id": "shopify:TDO:sellbrite", "source_order_id": original,
        "order_number": raw.get("name"), "placed_at": raw.get("created_at"), "source_updated_at": raw.get("updated_at"),
        "original_verified": False, "account_mapping": "Observed Shopify TDO / Sellbrite route; native seller account unverified",
        "fulfillment_method": "unknown", "downstream_present": True, "downstream_checked": True,
        "downstream_complete": False, "canceled": bool(raw.get("cancelled_at")),
        "paid": raw.get("financial_status") in {"paid", "partially_refunded", "refunded"}, "currency": raw.get("currency"),
        "cost_complete": False,
        "has_refunds": bool(raw.get("refunds")), "observed_financial_status": raw.get("financial_status"),
        "observed_fulfillment_status": raw.get("fulfillment_status"),
        "links": [{"source": "Shopify", "account_id": "TDO", "external_id": shopify_id}],
        "source_links": [{"label": "Shopify " + str(raw.get("name") or shopify_id),
                          "url": f"https://{shop_domain}/admin/orders/{shopify_id}"}],
        "item_revenue_minor": money(raw.get("total_line_items_price")),
        "discount_minor": money(raw.get("total_discounts")),
        "customer_shipping_minor": money((raw.get("total_shipping_price_set") or {}).get("shop_money", {}).get("amount"))}
    shipping_currency = (raw.get("total_shipping_price_set") or {}).get("shop_money", {}).get("currency_code")
    record["finance_complete"] = (isinstance(raw.get("refunds"), list) and not raw["refunds"] and bool(record["currency"]) and
        shipping_currency == record["currency"] and all(type(record[k]) is int for k in
        ("item_revenue_minor", "discount_minor", "customer_shipping_minor")))
    return record


def _shopify_cursor(url, domain):
    try:
        parsed = urlsplit(url)
        return bool(workspace.safe_url(url) and parsed.hostname.casefold() == domain.casefold() and parsed.port in {None, 443})
    except (ValueError, AttributeError):
        return False


def _withdraw_mapping(conn, raw):
    """Keep historical order identity, but withdraw unsupported derived sales."""
    row = conn.execute("""SELECT o.* FROM marketplace_order_links l JOIN marketplace_orders o ON o.id=l.order_id
        WHERE l.source='Shopify' AND l.account_id='TDO' AND l.external_id=?""", (str(raw.get("id")),)).fetchone()
    if not row:
        return
    record = json.loads(row["record_json"])
    incoming, old = workspace.timestamp(raw.get("updated_at")), workspace.timestamp(record.get("source_updated_at"))
    if not incoming or (old and incoming < old):
        return
    record.update(source_updated_at=raw["updated_at"], finance_complete=False, downstream_mapping_current=False,
                  mapping_observation="Current Shopify channel attributes no longer establish this marketplace route")
    identity, changed = workspace.upsert_order(conn, record)
    if not changed:
        return
    conn.execute("DELETE FROM marketplace_financial_entries WHERE source='shopify_sellbrite' AND order_id=?", (identity,))
    workspace.upsert_work(conn, {"channel": record["channel"], "account_id": record["account_id"], "entity_id": identity,
        "rule": "native_order_check", "kind": "Orders", "title": "Marketplace order mapping needs verification",
        "scope": record["source_order_id"], "expected": "Current original marketplace identity and Shopify mapping",
        "observed": record["mapping_observation"], "next_action": "Review the original marketplace order and current Shopify source attributes",
        "severity": "unknown", "source_links": record.get("source_links", [])})


def sync_shopify_downstream(max_pages=20):
    """Save each live Shopify page, resuming failed pages and overlapping updates.

    Native order completeness and deadlines stay unknown. Refunded orders are
    excluded from sales until the refund component contract is verified live.
    """
    from services.shopify_service import get_store_creds
    creds = get_store_creds("TDO")
    version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
    domain = creds["shop_domain"]
    end = datetime.now(timezone.utc)
    with get_db() as conn:
        old = conn.execute("SELECT cursor,metadata_json FROM marketplace_sync_health WHERE source='shopify'").fetchone()
    metadata = json.loads(old["metadata_json"]) if old else {}
    checkpoint = workspace.timestamp(metadata.get("checkpoint"))
    start = (checkpoint-timedelta(minutes=10)) if checkpoint else end-timedelta(days=15)
    fields = "id,name,created_at,updated_at,source_name,note_attributes,total_line_items_price,total_discounts,total_shipping_price_set,currency,refunds,cancelled_at,financial_status,fulfillment_status"
    query = urlencode({"status": "any", "limit": 250, "updated_at_min": start.isoformat(), "updated_at_max": end.isoformat(), "fields": fields})
    url = old["cursor"] if old and old["cursor"] else f"https://{domain}/admin/api/{version}/orders.json?{query}"
    if not _shopify_cursor(url, domain):
        raise SourceReadError("Saved Shopify cursor does not match the configured store")
    calls = pages = imported = unmapped = 0
    cycle_end = (metadata.get("cycle_end") or end.isoformat()) if old and old["cursor"] else end.isoformat()
    metadata = {**metadata, "cycle_end": cycle_end}
    try:
        for _ in range(max_pages):
            payload, status, used, headers = read_json(url, {"X-Shopify-Access-Token": creds["access_token"]}, with_headers=True)
            calls += used
            rows = payload.get("orders") if isinstance(payload, dict) else None
            if not isinstance(rows, list):
                raise SourceReadError(f"HTTP {status}: Shopify order page shape changed")
            match = re.search(r'<([^>]+)>;\s*rel="next"', headers.get("link", ""))
            next_url = match.group(1) if match else ""
            if next_url and not _shopify_cursor(next_url, domain):
                raise SourceReadError("Shopify next page does not match configured store")
            with background_sync_context(), get_db(write=True) as conn:
                for raw in rows:
                    normalized = normalize_sellbrite_order(raw, domain)
                    if normalized is None:
                        unmapped += raw.get("source_name") == "sellbrite"
                        _withdraw_mapping(conn, raw)
                        continue
                    identity, changed = workspace.upsert_order(conn, normalized)
                    imported += 1
                    if not changed:
                        continue
                    conn.execute("UPDATE marketplace_channels SET currency=COALESCE(currency,?),route=? WHERE name=?",
                        (normalized["currency"], "Observed: Sellbrite → Shopify TDO; expected fulfillment: ShipStation", normalized["channel"]))
                    # ponytail: Shopify never marks Sellbrite orders fulfilled (all 146 observed unfulfilled),
                    # so no per-order work is created here; shipping work needs native marketplace evidence.
                    # Changed/refunded/canceled evidence removes only this order's
                    # old derived entries inside the same page transaction.
                    conn.execute("DELETE FROM marketplace_financial_entries WHERE source='shopify_sellbrite' AND order_id=?", (identity,))
                    if normalized["finance_complete"]:
                        for field, kind in (("item_revenue_minor", "item_revenue"), ("discount_minor", "discount"), ("customer_shipping_minor", "customer_shipping")):
                            if normalized[field] is not None and normalized["currency"]:
                                workspace.upsert_financial_entry(conn, {"source": "shopify_sellbrite", "entry_id": str(raw["id"])+":"+kind,
                                    "channel": normalized["channel"], "account_id": normalized["account_id"], "order_id": identity,
                                    "kind": kind, "amount_minor": normalized[field], "currency": normalized["currency"],
                                    "occurred_at": normalized["placed_at"], "status": "observed"})
                pages += 1
                metadata = {"used_in": ["Imported orders", "Sales & payouts"], "coverage": "Shopify downstream only; native originals unavailable",
                    "checkpoint": cycle_end if not next_url else (checkpoint.isoformat() if checkpoint else None),
                    "cycle_end": cycle_end, "mapped_orders": imported, "unmapped_orders": unmapped, "pages": pages}
                cached_count = conn.execute("SELECT COUNT(*) FROM marketplace_orders WHERE account_id='shopify:TDO:sellbrite'").fetchone()[0]
                save_health(conn, "shopify", "Shopify TDO / Sellbrite", status="success" if not next_url else "partial",
                    message=f"HTTP {status}: {cached_count} imported orders retained; {imported} read this refresh. Native order completeness and seller health remain unverified",
                    records_count=cached_count, calls=calls, cursor=next_url, complete=False, metadata=metadata, checked_at=workspace.now_iso())
            if not next_url:
                return {"source": "shopify", "status": "success", "calls": calls, "orders": imported, "pages": pages}
            url = next_url
        raise SourceReadError("Page budget reached; continuing from saved next page")
    except Exception as exc:
        calls += getattr(exc, "calls", 0)
        logger.exception("Marketplace Shopify downstream import failed")
        message = str(exc) if isinstance(exc, SourceReadError) else type(exc).__name__
        message += f" on page {pages + 1}"
        with background_sync_context(), get_db(write=True) as conn:
            cached_count = conn.execute("SELECT COUNT(*) FROM marketplace_orders WHERE account_id='shopify:TDO:sellbrite'").fetchone()[0]
            save_health(conn, "shopify", "Shopify TDO / Sellbrite", status="partial" if pages else "failed", message=message,
                calls=calls, cursor=url, complete=False, metadata=metadata, records_count=cached_count)
        return {"source": "shopify", "status": "partial" if pages else "failed", "calls": calls, "orders": imported, "pages": pages}


def _shipstation_probe():
    if not settings.SHIPSTATION_API_KEY:
        raise ValueError("SHIPSTATION_API_KEY is missing")
    payload, status, calls = read_json("https://api.shipstation.com/v2/shipments?page=1&page_size=1",
                                      {"API-Key": settings.SHIPSTATION_API_KEY})
    if not isinstance(payload, dict) or not isinstance(payload.get("shipments"), list):
        raise SourceReadError(f"HTTP {status}: shipment evidence unavailable", calls)
    return {"records_count": len(payload["shipments"]), "calls": calls,
            "message": f"HTTP {status}: shipment read succeeded; original channel and seller-account mapping are unverified",
            "metadata": {"used_in": ["Shipment evidence"], "coverage": "Diagnostic sample only", "pages": payload.get("pages")}}


def _freshdesk_probe():
    from services.freshdesk_service import _base_url
    import base64
    if not settings.FRESHDESK_API_KEY:
        raise ValueError("FRESHDESK_API_KEY is missing")
    auth = base64.b64encode((settings.FRESHDESK_API_KEY + ":X").encode()).decode()
    payload, status, calls = read_json(_base_url() + "/api/v2/tickets?per_page=1&page=1", {"Authorization": "Basic " + auth})
    if not isinstance(payload, list):
        raise SourceReadError(f"HTTP {status}: support evidence unavailable", calls)
    return {"records_count": len(payload), "calls": calls,
            "message": f"HTTP {status}: ticket read succeeded; marketplace case linkage and submission receipts are unverified",
            "metadata": {"used_in": ["Customer case evidence"], "coverage": "Diagnostic sample only"}}


def refresh_sources(force=False):
    if not _lock.acquire(blocking=False):
        return {"status": "running", "calls": 0}
    results = []
    try:
        with background_sync_context(), get_db(write=True) as conn:
            workspace.ensure_schema(conn)
        try:
            results.append(sync_shopify_downstream())
        except Exception as exc:
            logger.exception("Marketplace Shopify connector could not start")
            message = str(exc) if isinstance(exc, (SourceReadError, ValueError)) else type(exc).__name__
            with background_sync_context(), get_db(write=True) as conn:
                save_health(conn, "shopify", "Shopify TDO / Sellbrite", status="not_connected", message=message,
                            calls=getattr(exc, "calls", 0), complete=False, metadata={"used_in": ["Imported orders", "Sales & payouts"]})
            results.append({"source": "shopify", "status": "failed", "calls": getattr(exc, "calls", 0)})
        for source, name, probe in (("shipstation", "ShipStation", _shipstation_probe),
                                    ("freshdesk", "Freshdesk", _freshdesk_probe)):
            with get_db() as conn:
                old = conn.execute("SELECT last_attempt_at FROM marketplace_sync_health WHERE source=?", (source,)).fetchone()
            if not force and old and workspace.timestamp(old[0]) and datetime.now(timezone.utc) - workspace.timestamp(old[0]) < timedelta(minutes=15):
                continue
            try:
                result = probe()
                with background_sync_context(), get_db(write=True) as conn:
                    save_health(conn, source, name, status="success", complete=False, checked_at=workspace.now_iso(), **result)
                results.append({"source": source, "status": "success", "calls": result["calls"]})
            except Exception as exc:
                message = str(exc) if isinstance(exc, (SourceReadError, ValueError)) else type(exc).__name__
                if "429" in message:
                    logger.warning("Marketplace source diagnostic rate limited for %s: %s", source, message)
                else:
                    logger.exception("Marketplace source diagnostic failed for %s", source)
                calls = getattr(exc, "calls", 0)
                with background_sync_context(), get_db(write=True) as conn:
                    save_health(conn, source, name, status="not_connected" if isinstance(exc, ValueError) else "failed",
                                message=message, complete=False, calls=calls,
                                metadata={"used_in": ["Marketplace evidence"]})
                results.append({"source": source, "status": "failed", "calls": calls})
        return {"status": "finished", "sources": results, "calls": sum(r["calls"] for r in results)}
    finally:
        _lock.release()


def register_scheduler(scheduler):
    scheduler.add_job(refresh_sources, "interval", minutes=15, id="marketplace_evidence_diagnostics",
                      replace_existing=True, coalesce=True, max_instances=1,
                      next_run_time=datetime.now(timezone.utc) + timedelta(seconds=45))  # first run right after deploy
