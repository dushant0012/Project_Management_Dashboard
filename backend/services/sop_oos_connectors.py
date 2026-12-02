"""Read-only adapters for the OOS workspace, with bounded enrichment and checkpoints."""
from __future__ import annotations

import json
import base64
import logging
import re
import threading
import time
from collections import defaultdict
from datetime import datetime, timedelta, timezone

import httplib2
from urllib.parse import urlencode, urlsplit

from config import settings
from database import background_sync_context, get_db
from services import sop_oos_workspace as workspace
from services.sop_oos_rules import now_iso, safe_url, timestamp

logger = logging.getLogger(__name__)
_SYNC_LOCK = threading.Lock()
_BATCH_SIZE = 100
_MAX_ORDER_BATCH = 20
_MAX_ORDER_ROUNDS = 25  # up to 500 orders per store per run
_MAX_FRESHDESK_PAGES = 5


def _cell(row, index):
    return str(row[index]).strip() if index < len(row) else ""


def _order(value):
    return re.sub(r"\s+", "", str(value or "")).lstrip("#").upper()


def _date(value):
    from services.sop_oos_tracking import _date as parse
    return parse(value)


def _channel(raw, business):
    normalized = re.sub(r"\s+", " ", raw.strip()).casefold()
    if business == "retail":
        aliases = {"tdo retail": ("TDO", "tdo"), "shopify": ("TDO", "tdo"), "tdo": ("TDO", "tdo"),
                   "shopify/tdo": ("TDO", "tdo"), "amazon": ("Amazon", None), "walmart": ("Walmart", None),
                   "etsy": ("Etsy", None), "ebay": ("eBay", None), "tiktok": ("TikTok", None)}
    else:
        aliases = {"wdo": ("WDO", "wdo"), "kos": ("KOS", "kos"), "ia": ("IA/IM", "im"), "im": ("IA/IM", "im"),
                   "ia/im": ("IA/IM", "im"), "faire ia": ("IA/IM–Faire", None), "faire kos": ("KOS–Faire", None),
                   "faire wdo": ("WDO–Faire", None), "wdo-faire": ("WDO–Faire", None),
                   "fashiongo wdo": ("WDO–FashionGo", None)}
    return aliases.get(normalized, (raw.strip() or "Unmapped", None))


def _line(sku):
    return {"id": workspace.stable_id("line", sku.casefold()), "sku": sku,
            "style": None, "color": None, "size": None, "vendor_key": None, "vendor_name": None,
            "ordered_quantity": None, "affected_quantity": None, "resolved_quantity": 0,
            "unit_net": None, "currency": None, "identity_verified": False}


def _locator_key(occurrences, *identity):
    base = workspace.stable_id(*identity)
    occurrences[base] += 1
    return base if occurrences[base] == 1 else workspace.stable_id(base, occurrences[base])


def normalize_retail(rows, spreadsheet_id, gid):
    from services.sop_oos_tracking import _header
    header = _header(rows)
    grouped, occurrences = {}, defaultdict(int)
    for number, row in enumerate(rows[header + 1:], header + 2):
        if not any(str(value).strip() for value in row):
            continue
        order, sku = _order(_cell(row, 4)), _cell(row, 3)
        channel, store = _channel(_cell(row, 2), "retail")
        # Invalid source identity remains a countable exception, never silently dropped.
        identity = order or "unlinked:" + workspace.stable_id(row)
        key = f"retail:{channel}:{identity}"
        record = grouped.setdefault(key, {"canonical_key": key, "channel": channel, "business": "retail", "store": store,
            "order_number": order or "Unlinked source record", "order_date": _date(_cell(row, 1)),
            "detected_at": _date(_cell(row, 0)), "source_updated_at": _date(_cell(row, 0)), "lines": [], "locators": [],
            "source_claims": [], "contacts": [], "choices": [], "resolutions": [], "blockers": [], "flags": []})
        if not order or not sku:
            record["blockers"] = ["Source record is missing an order or original SKU"]
        if sku and not any(line["sku"].casefold() == sku.casefold() for line in record["lines"]):
            record["lines"].append(_line(sku))
        claim = {"notification_status": _cell(row, 7), "refund_status": _cell(row, 8),
                 "pending_reason": _cell(row, 9), "notes": _cell(row, 10), "recovered_date": _cell(row, 11),
                 "classification_f": _cell(row, 5), "classification_g": _cell(row, 6), "generic_m": _cell(row, 12), "generic_n": _cell(row, 13)}
        record["source_claims"].append(claim)
        if any(word in (claim["notification_status"] + " " + claim["refund_status"]).casefold() for word in ("refunded", "shipped", "replaced", "cancel")):
            record["source_status_claim"] = True
        locator_key = _locator_key(occurrences, key, sku.casefold(), _cell(row, 0))
        record["locators"].append({"source": "retail_sheet", "source_key": locator_key, "row_number": number, "raw": row,
            "label": f"Retail sheet · row {number}", "url": f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit#gid={gid}&range=A{number}:N{number}"})
    return list(grouped.values())


def normalize_wholesale(rows, spreadsheet_id, gid):
    from routes.wholesale_oos import _resolve_columns
    columns = _resolve_columns(rows)
    if not all(key in columns for key in ("store", "order_number", "sku", "qty_ordered", "qty_available")):
        raise ValueError("Wholesale OOS header mapping changed")
    grouped, current, occurrences = {}, None, defaultdict(int)
    for number, row in enumerate(rows[3:], 4):
        if not any(str(value).strip() for value in row):
            continue
        cell = lambda key: _cell(row, columns[key]) if key in columns else ""
        if current and cell("store") and not cell("order_number") and _channel(cell("store"), "wholesale")[0] != current["channel"]:
            current = None
        if cell("order_number"):
            channel, store = _channel(cell("store"), "wholesale")
            order = _order(cell("order_number"))
            key = f"wholesale:{channel}:{order}"
            current = grouped.setdefault(key, {"canonical_key": key, "channel": channel, "business": "wholesale", "store": store,
                "order_number": order, "order_date": None, "detected_at": None,
                "source_updated_at": _date(cell("last_update")), "source_owner": cell("person") or None,
                "lines": [], "locators": [], "source_claims": [], "contacts": [], "choices": [], "resolutions": [],
                "offers": [], "blockers": [], "flags": [], "ticket_ids": [], "source_links": []})
        if not current:
            key = "wholesale:unlinked:" + workspace.stable_id(row)
            current = grouped.setdefault(key, {"canonical_key": key, "channel": "Unmapped", "business": "wholesale", "store": None,
                "order_number": "Unlinked source record", "order_date": None, "lines": [], "locators": [], "source_claims": [],
                "contacts": [], "choices": [], "resolutions": [], "offers": [], "ticket_ids": [], "source_links": [],
                "blockers": ["Source row has no preceding order identity"], "flags": []})
        sku = cell("sku")
        if sku and not any(line["sku"].casefold() == sku.casefold() for line in current["lines"]):
            current["lines"].append(_line(sku))
        claim = {key: cell(key) for key in ("date", "qty_ordered", "qty_available", "decision", "approved_sku", "approved_qty",
                    "final", "comments", "viktor_status", "ticket_id", "responded_at", "customer_request", "minerva")}
        current["source_claims"].append(claim)
        if claim["final"]:
            current["source_status_claim"] = True
        if any(word in claim["viktor_status"].casefold() for word in ("failed", "bounced", "rejected")):
            current["flags"].extend(["automation_failure", "failed_first_contact"])
        if claim["responded_at"]:
            current["reply_received_at"] = claim["responded_at"]
        # A recorded decision is usable choice evidence, but quantities and outcome remain unverified.
        if claim["decision"] or claim["customer_request"]:
            choice_id = workspace.stable_id(current["canonical_key"], claim["decision"], claim["customer_request"], claim["responded_at"])
            choice = {"id": choice_id, "revision": 1, "explicit": True, "source_reference": f"sheet:{spreadsheet_id}:{gid}:{choice_id}",
                      "choice": claim["decision"] or claim["customer_request"], "quantity": None,
                      "submitted_at": claim["responded_at"] or None, "writeback_status": "observed_in_sheet", "offer_version": None}
            if not any(item["id"] == choice_id for item in current["choices"]):
                current["choices"].append(choice)
        approved = [text.strip() for text in claim["approved_sku"].splitlines() if text.strip()]
        quantities = [text.strip() for text in claim["approved_qty"].splitlines() if text.strip()]
        if approved and (len(approved) != len(quantities) or not all(re.fullmatch(r"[1-9]\d*", value) for value in quantities)):
            current["blockers"].append("Approved replacement SKUs and quantities do not reconcile")
        if cell("color") or cell("size") or approved:
            current["offers"].append({"original_sku": sku, "offered_colors": cell("color"), "offered_sizes": cell("size"),
                                     "approved_skus": approved, "approved_quantities": quantities,
                                     "availability_checked_at": None, "price": None})
        ticket = re.search(r"\d+", claim["ticket_id"])
        if ticket and int(ticket.group()) not in current["ticket_ids"]:
            current["ticket_ids"].append(int(ticket.group()))
            domain = str(settings.FRESHDESK_DOMAIN or "").removeprefix("https://").strip("/")
            if domain:
                current["source_links"].append({"label": "Freshdesk ticket " + ticket.group(), "url": f"https://{domain}/a/tickets/{ticket.group()}"})
        current["locators"].append({"source": "wholesale_sheet", "source_key": _locator_key(occurrences, current["canonical_key"], sku.casefold(), cell("date")),
            "row_number": number, "raw": row, "label": f"Wholesale sheet · row {number}",
            "url": f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit#gid={gid}&range=A{number}:U{number}"})
    return list(grouped.values())


def _error_message(exc, label):
    status = getattr(exc, "http_status", None) or getattr(getattr(exc, "response", None), "status_code", None) or getattr(getattr(exc, "resp", None), "status", None)
    return f"{label}: HTTP {status}" if status else f"{label}: {type(exc).__name__}"


class SourceReadError(RuntimeError):
    def __init__(self, status):
        self.http_status = status
        super().__init__(f"Source read failed: HTTP {status}")


def _freshdesk_host(url):
    host = (urlsplit(url).hostname or "").lower()
    return host == "freshdesk.com" or host.endswith(".freshdesk.com")


def _read_json(method, url, *, counter, **kwargs):
    # Same installed HTTP transport as the working Sheets client. It avoids
    # requests' incompatible proxy transport without changing environment/config.
    if method not in {"GET", "POST"}:
        raise ValueError("OOS source adapters only permit reads")
    if method == "POST":
        query = (kwargs.get("json") or {}).get("query", "")
        if not isinstance(query, str) or not re.match(r"^\s*(?:query\b|\{)", query) or re.search(r"\bmutation\s*(?:\{|\w)", query):
            raise ValueError("OOS POST requests must be read-only GraphQL queries")
    headers = dict(kwargs.get("headers") or {})
    if kwargs.get("auth"):
        headers["Authorization"] = "Basic " + base64.b64encode(":".join(kwargs["auth"]).encode()).decode()
    params = kwargs.get("params")
    if params:
        url += ("&" if "?" in url else "?") + urlencode(params)
    body = None
    if "json" in kwargs:
        body = json.dumps(kwargs["json"]).encode()
        headers["Content-Type"] = "application/json"
    freshdesk = _freshdesk_host(url)
    if freshdesk:
        from services.freshdesk_service import freshdesk_retry_after, note_freshdesk_budget, note_freshdesk_limit, wait_for_freshdesk_slot
    attempt = 0
    limit = 3
    while attempt < limit:
        if freshdesk:
            wait_for_freshdesk_slot()
        counter["vendor_calls"] += 1
        try:
            response, content = httplib2.Http(timeout=20).request(url, method, body=body, headers=headers)
            if response.status == 429 or response.status >= 500:
                if response.status == 429 and freshdesk:
                    limit = max(limit, 6)
                if attempt + 1 < limit:
                    if response.status == 429 and freshdesk:
                        delay = note_freshdesk_limit(freshdesk_retry_after(response))
                    else:
                        retry = str(response.get("retry-after", "") or "")
                        delay = min(float(retry) if retry.isdigit() else 2 ** attempt, 8)
                    time.sleep(delay)
                    attempt += 1
                    continue
            if response.status >= 400:
                raise SourceReadError(response.status)
            if freshdesk:
                note_freshdesk_budget(response)
            return json.loads(content)
        except (OSError, httplib2.HttpLib2Error):
            if attempt + 1 >= limit:
                raise
            time.sleep(2 ** attempt)
            attempt += 1
    raise RuntimeError("Read attempts exhausted")


def _shopify_batch(store, numbers, counter):
    # Variant identity adds query cost; keep each GraphQL request below Shopify's
    # 1,000-point limit without dropping line pagination/ambiguity evidence.
    if len(numbers) > 10:
        result = {}
        for offset in range(0, len(numbers), 10):
            result.update(_shopify_batch(store, numbers[offset:offset+10], counter))
        return result
    from services import shopify_service
    creds = shopify_service.get_creds_with_valid_token(store)
    if not creds.get("access_token"):
        raise ValueError("Shopify access token is missing")
    fields = """id name createdAt updatedAt currencyCode cancelledAt cancelReason displayFulfillmentStatus
        customer { id displayName }
        lineItems(first:100) { pageInfo { hasNextPage endCursor } nodes {
          id sku name quantity currentQuantity unfulfilledQuantity vendor variantTitle variant { id }
          discountedUnitPriceAfterAllDiscountsSet { presentmentMoney { amount currencyCode } }
        } }"""
    parts = [f'o{i}: orders(first:5, query:{json.dumps("name:" + str(number))}) {{ nodes {{ {fields} }} pageInfo {{ hasNextPage endCursor }} }}'
             for i, number in enumerate(numbers)]
    domain = creds["shop_domain"].strip().lower()
    for attempt in range(2):
        try:
            body = _read_json("POST", f"https://{domain}/admin/api/{creds.get('api_version') or settings.SHOPIFY_API_VERSION}/graphql.json",
                counter=counter, headers={"X-Shopify-Access-Token": creds["access_token"]}, json={"query": "query {" + "\n".join(parts) + "}"})
            break
        except SourceReadError as exc:
            if exc.http_status != 401 or attempt:
                raise
            shopify_service._mark_credential_auth_failed(creds)
            alternative = shopify_service.get_creds_with_valid_token(store)
            if alternative.get("shop_domain", "").strip().lower() != domain or alternative.get("access_token") == creds.get("access_token"):
                raise
            creds = alternative
    if body.get("errors"):
        raise ValueError("Shopify HTTP 200 returned GraphQL errors; requested order evidence unavailable")
    result = {}
    for i, number in enumerate(numbers):
        connection = (body.get("data") or {}).get(f"o{i}")
        if not isinstance(connection, dict) or not isinstance(connection.get("nodes"), list):
            raise ValueError("Shopify response omitted a requested order connection")
        nodes = [node for node in connection.get("nodes", []) if _order(node.get("name")) == _order(number)]
        if len(nodes) != 1:
            result[number] = {"mapping_status": "unmatched" if not nodes else "ambiguous", "inventory_evidence_version": 1}
            continue
        order = nodes[0]
        lines = []
        for node in order.get("lineItems", {}).get("nodes", []):
            value = (node.get("discountedUnitPriceAfterAllDiscountsSet") or {}).get("presentmentMoney") or {}
            lines.append({"id": node.get("id"), "sku": node.get("sku") or "", "ordered_quantity": node.get("quantity"), "current_quantity": node.get("currentQuantity"), "unfulfilled_quantity": node.get("unfulfilledQuantity"), "variant_id": (node.get("variant") or {}).get("id"),
                          "unit_net": value.get("amount"), "currency": value.get("currencyCode"),
                          "vendor_key": str(node.get("vendor") or "").strip().casefold() or None,
                          "vendor_name": node.get("vendor") or None, "style": None, "color": None, "size": None})
        result[number] = {"id": order["id"], "name": order["name"], "inventory_evidence_version": 1, "order_date": order.get("createdAt", "")[:10],
            "updated_at": order.get("updatedAt"), "cancelled_at": order.get("cancelledAt"), "cancel_reason": order.get("cancelReason"), "fulfillment_status": order.get("displayFulfillmentStatus"), "line_items": lines, "customer": order.get("customer"),
            "incomplete_lines": bool(order.get("lineItems", {}).get("pageInfo", {}).get("hasNextPage")),
            "url": f"https://{creds['shop_domain']}/admin/orders/{str(order['id']).split('/')[-1]}"}
    return result


def order_candidates(conn, skip_stores=()):
    """One batch of up to 20 changed/missing/stale orders per store, never-checked first.

    Order evidence is re-read after ORDER_EVIDENCE_MAX_AGE_SECONDS: refunds or amendments
    can change history even when the sheet row is unchanged.
    """
    cutoff = (datetime.now(timezone.utc) - timedelta(seconds=workspace.ORDER_EVIDENCE_MAX_AGE_SECONDS)).isoformat()
    stores = [store for store in ("tdo", "wdo", "kos", "im") if store not in skip_stores]
    if not stores:
        return []
    return [dict(row) for row in conn.execute(f"""WITH eligible AS (
        SELECT c.id,c.store,c.order_number,c.source_hash,c.record_json,c.source_updated_at,o.checked_at,
        ROW_NUMBER() OVER (PARTITION BY c.store ORDER BY o.checked_at ASC,c.source_updated_at DESC,c.id) AS batch_rank,
        COUNT(*) OVER (PARTITION BY c.store) AS pending_count
        FROM sop_oos_cases c LEFT JOIN sop_oos_order_cache o ON o.store=c.store AND o.order_number=c.order_number
        WHERE c.store IN ({",".join("?" for _ in stores)}) AND
        (o.checked_at IS NULL OR o.checked_at<? OR o.source_hash!=c.source_hash OR COALESCE(json_extract(o.record_json,'$.inventory_evidence_version'),0)<1)
        ) SELECT * FROM eligible WHERE batch_rank<=? ORDER BY store,batch_rank""", (*stores, cutoff, _MAX_ORDER_BATCH))]


def enrich_orders(counter, max_rounds=_MAX_ORDER_ROUNDS):
    """Run 20-order batches per store until the queue is empty or the per-run budget is spent.

    A failing store is skipped for the rest of the run instead of retrying every round.
    """
    failed: set[str] = set()
    for _ in range(max_rounds):
        if not _enrich_round(counter, failed):
            return


def _enrich_round(counter, failed):
    # Existing sheet semantics cannot establish affected quantities. Enrichment supplies
    # identity, vendor, customer and charged net unit price only.
    with get_db() as conn:
        rows = order_candidates(conn, failed)
    if not rows:
        return False
    by_store = defaultdict(list)
    pending_counts = defaultdict(int)
    for row in rows:
        pending_counts[row["store"]] = row["pending_count"]
        by_store[row["store"]].append(row)
    for store, batch in by_store.items():
        try:
            found = _shopify_batch(store, [row["order_number"] for row in batch], counter)
            with background_sync_context(), get_db() as conn:
                for row in batch:
                    order = found.get(row["order_number"], {})
                    order["inventory_evidence_version"] = 1
                    order["checked_at"] = now_iso()
                    # A source refresh may run concurrently; never overwrite its newer record.
                    fresh = conn.execute("SELECT record_json,source_hash FROM sop_oos_cases WHERE id=?", (row["id"],)).fetchone()
                    if fresh["source_hash"] != row["source_hash"]:
                        continue
                    data = json.loads(fresh["record_json"])
                    data["order_evidence"] = order
                    if order.get("id"):
                        data["order_date"] = order.get("order_date") or data.get("order_date")
                        data["order_url"] = order.get("url")
                        customer = order.get("customer") or {}
                        data["customer_key"] = f"{store}:{customer['id']}" if customer.get("id") else None
                        data["customer_name"] = customer.get("displayName")
                    conn.execute("UPDATE sop_oos_cases SET record_json=?,updated_at=?,version=version+1 WHERE id=?",
                                 (workspace.encode(data), now_iso(), row["id"]))
                    conn.execute("""INSERT INTO sop_oos_order_cache(store,order_number,record_json,checked_at,source_hash) VALUES (?,?,?,?,?)
                        ON CONFLICT(store,order_number) DO UPDATE SET record_json=excluded.record_json,checked_at=excluded.checked_at,source_hash=excluded.source_hash""",
                        (store, row["order_number"], workspace.encode(order), now_iso(), row["source_hash"]))
                matched = sum(bool(order.get("id")) for order in found.values())
                remaining = max(0, pending_counts[store] - len(batch))
                incomplete = any(order.get("incomplete_lines") for order in found.values())
                workspace.save_health(conn, "shopify_" + store, "partial" if remaining or incomplete else "connected",
                    f"HTTP 200 · {matched}/{len(batch)} exact order mappings checked · {remaining} orders await the next bounded batch" + (" · line pagination incomplete" if incomplete else ""), count=matched)
        except Exception as exc:
            failed.add(store)
            logger.exception("OOS Shopify order enrichment failed for store %s", store)
            with background_sync_context(), get_db() as conn:
                workspace.save_health(conn, "shopify_" + store, "error", _error_message(exc, "Order verification failed"))
    return True


def sync_freshdesk(counter):
    if not settings.FRESHDESK_DOMAIN or not settings.FRESHDESK_API_KEY:
        with background_sync_context(), get_db() as conn:
            workspace.save_health(conn, "freshdesk", "not_connected", "Not connected: FRESHDESK_DOMAIN or FRESHDESK_API_KEY is missing")
        return
    from services.freshdesk_service import _auth, _base_url
    with get_db() as conn:
        health = dict(conn.execute("SELECT * FROM sop_oos_sync_health WHERE source='freshdesk'").fetchone())
        references = conn.execute("""SELECT c.id AS case_id,ticket.value AS ticket_id FROM sop_oos_cases c,
            json_each(c.record_json,'$.ticket_ids') ticket WHERE ticket.type='integer'""").fetchall()
    matched = defaultdict(list)
    for reference in references:
        matched[reference["ticket_id"]].append(reference["case_id"])
    checkpoint = json.loads(health["cursor"]) if health.get("cursor") else {}
    metadata = json.loads(health.get("metadata_json") or "{}")
    since = checkpoint.get("since") or ((timestamp(metadata.get("watermark")) or timestamp(health["last_success_at"]) or datetime.now(timezone.utc) - timedelta(days=30)) - timedelta(minutes=10)).isoformat()
    run_started_at = checkpoint.get("run_started_at") or checkpoint.get("since") or now_iso()
    first_page = int(checkpoint.get("page", 1))
    imported = 0
    for page in range(first_page, first_page + _MAX_FRESHDESK_PAGES):
        try:
            tickets = _read_json("GET", _base_url() + "/api/v2/tickets", counter=counter, auth=_auth(),
                                 params={"updated_since": since, "page": page, "per_page": 100, "include": "description"})
            if not isinstance(tickets, list):
                raise ValueError("Freshdesk ticket response is not a list")
            with background_sync_context(), get_db() as conn:
                for ticket in tickets:
                    for case_id in matched.get(ticket.get("id"), []):
                        payload = {"ticket_id": ticket["id"], "subject": ticket.get("subject"),
                                   "body": ticket.get("description_text"), "status": "ticket_record",
                                   "updated_at": ticket.get("updated_at"),
                                   "source_reference": f"freshdesk:ticket:{ticket['id']}",
                                   "note": "Ticket status is not evidence of delivery or an explicit customer choice"}
                        conn.execute("""INSERT INTO sop_oos_evidence(case_id,kind,source_id,payload_json,created_at) VALUES (?,?,?,?,?)
                            ON CONFLICT(case_id,kind,source_id) DO UPDATE SET payload_json=excluded.payload_json""",
                            (case_id, "contacts", f"ticket:{ticket['id']}", workspace.encode(payload), now_iso()))
                        imported += 1
                done = len(tickets) < 100
                workspace.save_health(conn, "freshdesk", "connected" if done else "partial",
                    f"HTTP 200 · ticket page {page} saved; conversation delivery evidence remains unverified", count=imported,
                    cursor=None if done else workspace.encode({"since": since, "page": page + 1, "run_started_at": run_started_at}),
                    metadata={"watermark": run_started_at} if done else metadata)
            if done:
                break
        except Exception as exc:
            if getattr(exc, "http_status", None) == 429:
                logger.warning("OOS Freshdesk import paused on page %s: rate limited; resume continues from this page", page)
            else:
                logger.exception("OOS Freshdesk import failed on page %s", page)
            with background_sync_context(), get_db() as conn:
                workspace.save_health(conn, "freshdesk", "partial" if page > 1 else "error",
                    _error_message(exc, f"Freshdesk page {page} failed"), count=imported,
                    cursor=workspace.encode({"since": since, "page": page, "run_started_at": run_started_at}), metadata=metadata, failed=True)
            break


def sync_faire(counter):
    """Read incremental native orders. Account access never implies a store alias."""
    from faire_service import FaireService
    try:
        client = FaireService()
    except ValueError:
        with background_sync_context(), get_db() as conn:
            workspace.save_health(conn, "faire", "not_connected", "Not connected: existing Faire token settings are missing")
        return
    with get_db() as conn:
        status = dict(conn.execute("SELECT * FROM sop_oos_sync_health WHERE source='faire'").fetchone())
        records = [(dict(row), json.loads(row["record_json"])) for row in conn.execute("SELECT * FROM sop_oos_cases WHERE channel LIKE '%Faire%'")]
    checkpoint = json.loads(status["cursor"]) if status.get("cursor") else {}
    params = {"limit": 50}
    if checkpoint.get("cursor"):
        params["cursor"] = checkpoint["cursor"]
    try:
        data = _read_json("GET", client.base_url + "/orders", counter=counter,
                          headers={"X-FAIRE-ACCESS-TOKEN": client.access_token}, params=params)
        orders = data.get("orders")
        if not isinstance(orders, list):
            raise ValueError("Faire response omitted the orders list")
        matched = 0
        with background_sync_context(), get_db() as conn:
            for row, record in records:
                matches = [order for order in orders if _order(order.get("id")) == row["order_number"] or _order(order.get("display_id")) == row["order_number"]]
                if len(matches) != 1:
                    continue
                order = matches[0]
                record["native_faire_order"] = {key: order.get(key) for key in ("id", "display_id", "state", "created_at", "updated_at")}
                # Native identity is observed; price fields and store/vendor aliases
                # remain unclaimed until their account-specific semantics are proven.
                record["source_links"] = record.get("source_links", [])
                conn.execute("UPDATE sop_oos_cases SET record_json=?,version=version+1,updated_at=? WHERE id=?",
                             (workspace.encode(record), now_iso(), row["id"]))
                matched += 1
            cursor = data.get("cursor")
            workspace.save_health(conn, "faire", "partial" if cursor else "connected",
                f"HTTP 200 · {len(orders)} native orders read · {matched} exact source references; store mapping requires verification",
                count=matched, cursor=workspace.encode({"cursor": cursor}) if cursor else None)
    except Exception as exc:
        logger.exception("OOS Faire source read failed")
        with background_sync_context(), get_db() as conn:
            workspace.save_health(conn, "faire", "error", _error_message(exc, "Faire order read failed"), cursor=status.get("cursor"))


def sync_shipstation_health(counter):
    # Shipment matching is optional. A source being reachable is not proof of
    # fulfillment; no case is closed from this connection probe or a label.
    if not settings.SHIPSTATION_API_KEY:
        return
    try:
        data = _read_json("GET", "https://api.shipstation.com/v2/shipments", counter=counter,
                          headers={"API-Key": settings.SHIPSTATION_API_KEY}, params={"page": 1, "page_size": 1})
        with background_sync_context(), get_db() as conn:
            workspace.save_health(conn, "shipstation", "partial",
                "HTTP 200 · shipment source reachable; exact replacement linkage unverified", count=len(data.get("shipments", [])))
    except Exception as exc:
        logger.exception("OOS ShipStation source read failed")
        with background_sync_context(), get_db() as conn:
            workspace.save_health(conn, "shipstation", "error", _error_message(exc, "Shipment read failed"))


def sync_workspace():
    if not _SYNC_LOCK.acquire(blocking=False):
        return {"status": "running", "message": "An OOS source check is already running", "vendor_calls": 0}
    counter = {"vendor_calls": 0}
    counts = {}
    try:
        with background_sync_context(), get_db() as conn:
            workspace.ensure_schema(conn)
        from services import sheets
        from services.sop_oos_tracking import _config
        from routes.wholesale_oos import SPREADSHEET_ID, SHEET_GID
        retail = _config()
        sources = [
            ("retail_sheet", retail["spreadsheet_id"], retail["gid"], f"'{retail['tab']}'!A1:N", normalize_retail),
            ("wholesale_sheet", SPREADSHEET_ID, SHEET_GID, "'OOS'!A1:U", normalize_wholesale),
        ]
        for source, spreadsheet_id, gid, range_name, normalizer in sources:
            try:
                counter["vendor_calls"] += 1
                rows = sheets.read_sheet(spreadsheet_id, range_name)
                records = normalizer(rows, spreadsheet_id, gid)
                for start in range(0, len(records), _BATCH_SIZE):
                    with background_sync_context(), get_db() as conn:
                        workspace.upsert_source_batch(conn, records[start:start + _BATCH_SIZE])
                        workspace.save_health(conn, source, "partial", "Source batch saved; reconciliation in progress",
                                              count=min(start + _BATCH_SIZE, len(records)), cursor=str(start + _BATCH_SIZE))
                with background_sync_context(), get_db() as conn:
                    workspace.save_health(conn, source, "connected", f"HTTP 200 · {len(rows)} sheet rows · {len(records)} canonical cases",
                                          count=len(records), metadata={"raw_rows": len(rows)})
                counts[source] = len(records)
            except Exception as exc:
                logger.exception("OOS sheet import failed for %s", source)
                with background_sync_context(), get_db() as conn:
                    workspace.save_health(conn, source, "error", _error_message(exc, "Sheet import failed"))
        enrich_orders(counter)
        sync_freshdesk(counter)
        sync_faire(counter)
        sync_shipstation_health(counter)
        with get_db() as conn:
            diagnostics = workspace.health(conn)
        complete = len(counts) == 2 and all(item["status"] == "connected" for item in diagnostics)
        return {"status": "completed" if complete else "partial", "message": "Read-only OOS source checks finished; review source coverage", "counts": counts, **counter}
    finally:
        _SYNC_LOCK.release()


def register_scheduler(scheduler):
    """Use the application's existing scheduler, never start a competing loop."""
    # An interval job first fires one interval AFTER start, so every deploy left the
    # workspace empty ("not connected") until then. Run the first sync shortly after start.
    scheduler.add_job(sync_workspace, "interval", hours=1, id="sop_oos_workspace_sync",
                      replace_existing=True, max_instances=1, coalesce=True,
                      next_run_time=datetime.now(timezone.utc) + timedelta(seconds=30))
