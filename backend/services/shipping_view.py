"""Order-level presentation of separately retained commerce and carrier facts."""
from __future__ import annotations

import json
import re
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from urllib.parse import quote_plus

from services.shipping_evidence import classify, delivered, exception, moving, parse_time, status_code
from services.shipping_shopify import store_key
from services.shipping_window import includes


def decode(value, fallback=None):
    try:
        return json.loads(value or "null") or fallback
    except (ValueError, TypeError):
        return fallback


def source_order_id(raw, store, known):
    explicit = str(raw.get("_shopify_anchor") or raw.get("external_order_id") or "")
    if (store, explicit) in known:
        return explicit
    match = re.fullmatch(r"(\d+)-(\d+)", str(raw.get("external_shipment_id") or ""))
    if match and (store, match[1]) in known:
        return match[1]
    return ""


def _package_evidence_rank(package):
    return (parse_time(package.get("last_scan_at")) or datetime.min.replace(tzinfo=timezone.utc), delivered(package))


def shipment_display_status(source_status, packages):
    """Keep source values unless package tracking establishes a more precise state."""
    statuses = []
    for package in packages:
        code = status_code(package.get("tracking_status"))
        if package.get("tracking_conflict"):
            status = "Unconfirmed"
        elif delivered(package):
            status = "Delivered"
        elif exception(package):
            status = package.get("tracking_description") or code.replace("_", " ").capitalize()
        elif moving(package):
            status = "Out for delivery" if code in {"OUT_FOR_DELIVERY", "OUT FOR DELIVERY"} else "In transit" if code in {"IT", "IN_TRANSIT", "IN TRANSIT"} else "Carrier accepted"
        elif code not in {"", "UN", "UNKNOWN", "CONFIRMED", "NY", "LABEL_CREATED", "LABEL_PURCHASED", "PRE_TRANSIT"}:
            status = package.get("tracking_description") or code.replace("_", " ").capitalize()
        elif package.get("label_id"):
            status = "Label purchased" if source_status == "label_purchased" else "Label created"
        else:
            status = (source_status or "Unconfirmed").replace("_", " ").capitalize()
        statuses.append(status)
    if not statuses:
        return (source_status or "Unconfirmed").replace("_", " ").capitalize()
    counts = Counter(statuses)
    return next(iter(counts)) if len(counts) == 1 else ", ".join(f"{count} {status.lower()}" for status, count in sorted(counts.items()))


def build_records(orders, packages, work, shopify_rows, states, store_names, *, order_dates=None):
    now = datetime.now(timezone.utc)
    catalogue = states.get("shipstation:carriers", {}).get("names") or {}
    service_names = defaultdict(set)
    for key, name in catalogue.items():
        if key.startswith("service:"):
            service_names[key.rsplit(":", 1)[-1]].add(name)
    unique_services = {code: next(iter(names)) for code, names in service_names.items() if len(names) == 1}
    known = {(r["store"], r["legacy_id"]): r["order"] for r in shopify_rows}
    groups = defaultdict(list)
    for row in orders:
        raw = decode(row.get("raw_json"), {})
        store = store_key(store_names.get(row["store_id"]) or row.get("store_name"))
        if order_dates is not None:
            source_id = str(raw.get("_shopify_anchor") or raw.get("external_order_id") or "")
            match = re.fullmatch(r"(\d+)-(\d+)", str(raw.get("external_shipment_id") or ""))
            if not source_id and match:
                source_id = match[1]
            if not includes(order_dates.get((store, source_id), row.get("created_at")), now):
                continue
        oid = source_order_id(raw, store, known)
        sales = raw.get("sales_order_ids") or []
        identity = f"shopify:{store}:{oid}" if oid else f"ss:{row['store_id']}:{','.join(sorted(sales))}" if sales else "shipment:" + row["shipment_id"]
        groups[identity].append((row, raw, store, oid))
    by_shipment = defaultdict(list)
    for p in packages:
        by_shipment[p["shipment_id"]].append(p)
    records = []
    for identity, members in groups.items():
        anchor = next((r for r, raw, _, _ in members if raw.get("_shopify_anchor")), None)
        anchor = anchor or min((m[0] for m in members), key=lambda r: r["shipment_id"])
        store, oid = members[0][2:]
        shop = known.get((store, oid)) or {}
        state = states.get("shopify:" + store, {})
        shop_url = "https://" + str(state.get("shop", {}).get("myshopifyDomain") or "") + "/admin/orders/" + oid if oid else ""
        record = dict(anchor)
        record["member_ids"] = [r["shipment_id"] for r, *_ in members]
        record["shipments"] = [{"shipment_id": r["shipment_id"], "status": r["shipment_status"], "created_at": r.get("created_at") or ""} for r, raw, *_ in members if not raw.get("_shopify_anchor")]
        record["shopify_url"] = shop_url
        record["identity"] = identity
        record["store_name"] = store_names.get(record["store_id"]) or record.get("store_name") or record["store_id"]
        record["source_notes"] = []
        record["data_issues"] = []
        record["blockers"] = []
        record["store_timezone"] = state.get("shop", {}).get("ianaTimezone", "")
        record["cancelled"] = bool(shop.get("cancelledAt")) if shop else all("cancel" in r["shipment_status"].lower() for r, *_ in members)
        record["coverage_incomplete"] = False
        record["tracking_load_status"] = "loaded"
        missing_lookups = []
        record["created_at"] = shop.get("createdAt") or record.get("created_at") or ""
        record["order_date_source"] = "Shopify" if shop else "ShipStation shipment creation"
        record["payment_status"] = shop.get("displayFinancialStatus") or "Unavailable"
        item_members = [m for m in members if "cancel" not in m[0]["shipment_status"].lower()] or members
        record["items"] = ([{"item_id": l.get("id") or "", "sku": l.get("sku") or "", "name": l.get("title") or "", "vendor": l.get("vendor") or "", "quantity": l.get("currentQuantity", l.get("quantity", 0)), "unfulfilled_quantity": l.get("unfulfilledQuantity"), "image_url": ""}
                            for l in shop.get("lineItems", {}).get("nodes", []) if l.get("currentQuantity", l.get("quantity", 0)) > 0]
                           if shop else [l for r, *_ in item_members for l in decode(r.get("items_json"), []) if (l.get("quantity") or 0) > 0])
        record["item_count"] = sum(l.get("quantity") or 0 for l in record["items"])
        record["item_line_count"] = len(record["items"])
        record["fulfillment_work"] = [{"id": f["id"], "status": f.get("status") or "", "request_status": f.get("requestStatus") or "", "assigned_location": (f.get("assignedLocation") or {}).get("name") or "", "items": [{"item_id": (l.get("lineItem") or {}).get("id") or "", "sku": (l.get("lineItem") or {}).get("sku") or "", "quantity": l.get("totalQuantity"), "remaining_quantity": l.get("remainingQuantity")} for l in f.get("lineItems", {}).get("nodes", [])]} for f in shop.get("fulfillmentOrders", {}).get("nodes", [])]
        reference_fields = {"channel", "sales channel order#", "faire order number", "original faire order number", "requested ship date", "store name"}
        record["source_references"] = [{"label": a["key"], "value": a["value"], "source": "Shopify order attribute"} for a in shop.get("customAttributes") or [] if str(a.get("key") or "").strip().lower() in reference_fields and a.get("value")]
        for ticket in dict.fromkeys(re.findall(r"\bFreshdesk(?:\s+ticket)?\s*#?\s*(\d+)\b", shop.get("note") or "", re.IGNORECASE)):
            record["source_references"].append({"label": "Freshdesk ticket reference", "value": ticket, "source": "Shopify order note; ticket not verified"})
        record["has_unshipped"] = any(l.get("unfulfilledQuantity", 0) > 0 for l in shop.get("lineItems", {}).get("nodes", [])) if shop else any(r["shipment_status"] in {"pending", "processing", "awaiting_payment", "on_hold"} for r, raw, *_ in members if not raw.get("_shopify_anchor"))
        record["has_unshipped"] = record["has_unshipped"] and not record["cancelled"]
        deadlines = [r.get("ship_by_date") for r, raw, *_ in members if r.get("ship_by_date") and not raw.get("_shopify_anchor") and "cancel" not in r["shipment_status"].lower()]
        for fo in shop.get("fulfillmentOrders", {}).get("nodes", []):
            if fo.get("status") not in {"CLOSED", "CANCELLED", "INCOMPLETE"} and fo.get("fulfillBy"):
                deadlines.append(fo["fulfillBy"])
            for hold in fo.get("fulfillmentHolds") or []:
                record["blockers"].append({"label": hold.get("reasonNotes") or hold.get("displayReason") or hold.get("reason") or "Hold reason unavailable", "source_tab": "Shopify hold", "record_key": fo["id"], "work_status": "On hold", "notes": hold.get("reason") or "", "url": shop_url})
        record["ship_by_date"] = min(deadlines) if deadlines else ""
        # A shipment date is available even when ShipStation has no deadline.
        # Retain it separately so the UI fallback never drives overdue checks.
        dated_members = [(r, raw) for r, raw, *_ in members if not raw.get("_shopify_anchor")]
        dated_members = [(r, raw) for r, raw in dated_members if "cancel" not in r["shipment_status"].lower()] or dated_members
        ship_dates = [str(raw["ship_date"])[:10] if raw.get("ship_date") else str(raw.get("ship_datetime") or "") for r, raw in dated_members]
        record["ship_date"] = min((value for value in ship_dates if parse_time(value)), default="")
        if len(set(deadlines)) > 1:
            record["source_notes"].append("Multiple recorded ship-by deadlines: " + "; ".join(sorted(set(deadlines))))
        if shop.get("note"):
            record["blockers"].append({"label": shop["note"], "source_tab": "Shopify order note", "record_key": oid, "work_status": "Recorded instruction", "notes": "Source note; not an inferred formal hold", "url": shop_url})
        if shop.get("tags"):
            record["source_notes"].append("Shopify tags: " + ", ".join(shop["tags"]))
        risk = (shop.get("risk") or {}).get("recommendation")
        if risk in {"INVESTIGATE", "CANCEL"}:
            record["data_issues"].append("Shopify risk recommendation: " + risk + "; human review required, not a confirmed fraud finding")
        if record["payment_status"] in {"PENDING", "PARTIALLY_PAID"} and not record["cancelled"]:
            record["blockers"].append({"label": "Payment status: " + record["payment_status"].replace("_", " ").lower(), "source_tab": "Shopify", "record_key": oid, "work_status": "Payment recorded as pending", "notes": "Source financial status; shipping authorization is not inferred", "url": shop_url})
        actual = []
        history = []
        label_ids = set()
        for row, raw, _, _ in members:
            if raw.get("_shopify_anchor"):
                continue
            url = "https://ship.shipstation.com/orders?quickSearch=" + quote_plus(row["order_number"])
            if "cancel" not in row["shipment_status"].lower() and (row.get("hold_until_date") and (parse_time(row["hold_until_date"]) or now) > now or row["shipment_status"] == "on_hold"):
                record["blockers"].append({"label": "ShipStation hold" + (" until " + row["hold_until_date"] if row.get("hold_until_date") else " — reason unavailable"), "source_tab": "ShipStation", "record_key": row["shipment_id"], "work_status": "On hold", "notes": "", "url": url})
                record["data_issues"].append(record["blockers"][-1]["label"])
            if row["shipment_status"] == "awaiting_payment" and not shop:
                record["blockers"].append({"label": "Awaiting payment", "source_tab": "ShipStation", "record_key": row["shipment_id"], "work_status": "Awaiting payment", "notes": "", "url": url})
            if raw.get("internal_notes"):
                record["blockers"].append({"label": str(raw["internal_notes"]), "source_tab": "ShipStation internal note", "record_key": row["shipment_id"], "work_status": "Recorded instruction", "notes": "", "url": url})
            if raw.get("tags"):
                record["source_notes"].append("ShipStation tags: " + ", ".join(str(t.get("name") or "") for t in raw["tags"] if isinstance(t, dict)))
            source_packages = by_shipment[row["shipment_id"]]
            represented = 0
            for pkg in source_packages:
                p = dict(pkg)
                raw_package = decode(p.get("raw_json"), {})
                tracked = raw_package.get("tracking") or {}
                # Legacy content generated with substring matching is not proof.
                if not tracked:
                    p.update(tracking_status="UN", accepted_at="", delivered_at="", events=[])
                else:
                    p.update(tracked)
                p["source"] = "ShipStation"
                p["shipstation_estimated_delivery_at"] = p.get("estimated_delivery_at") or ""
                p["is_return"] = bool(raw_package.get("is_return"))
                p["voided"] = str(p.get("label_status") or "").lower() in {"voided", "cancelled", "canceled"}
                if not p["voided"] and not p["is_return"]:
                    represented += 1
                check = states.get("tracking:" + p["label_id"], {})
                p["tracking_error"] = check.get("error") or ""
                p["tracking_checked_at"] = check.get("last_success_at") or p.get("tracking_checked_at") or ""
                label_packages = (raw_package.get("label") or {}).get("packages") or []
                numbers = {str(item.get("tracking_number") or "") for item in label_packages if isinstance(item, dict) and item.get("tracking_number")}
                if len(numbers) > 1 and status_code(p.get("tracking_status")) in {"", "UN", "UNKNOWN"}:
                    p["tracking_conflict"] = True
                    p["tracking_checked_at"] = ""
                    record["coverage_incomplete"] = True
                    record["data_issues"].append("Individual tracking confirmation unavailable for package " + (p.get("tracking_number") or p["package_id"]))
                # Parsed tracking fields/events above are the API contract.
                # Keep the duplicate provider payload only in the database.
                p.pop("raw_json", None)
                p.pop("events_json", None)
                if p["voided"] or p["is_return"] or "cancel" in row["shipment_status"].lower() and not moving(p):
                    history.append(p)
                else:
                    actual.append(p)
                    label_ids.add(p["label_id"])
            if "cancel" not in row["shipment_status"].lower():
                expected = len(raw.get("packages") or [])
                if row["shipment_status"] in {"label_purchased", "shipped"} and not any(p.get("label_id") for p in source_packages):
                    lookup = states.get("shipping-labels:" + row["page_id"] + ":" + row["shipment_id"], {})
                    version = [row.get("modified_at") or "", row["shipment_status"]]
                    checked = bool(lookup.get("last_success_at") and lookup.get("version") == version and lookup.get("label_count") == 0)
                    missing_lookups.append("unavailable" if checked else "pending")
                for index in range(max(0, expected - represented)):
                    actual.append({"package_id": f"{row['shipment_id']}:unlabelled:{index}", "shipment_id": row["shipment_id"], "label_id": "", "tracking_number": "", "tracking_status": "UN", "tracking_description": "Tracking unavailable", "label_status": "", "source": "ShipStation shipment package", "carrier_code": "", "service_code": raw.get("service_code") or "", "label_created_at": "", "accepted_at": "", "delivered_at": "", "last_scan_at": "", "estimated_delivery_at": "", "tracking_url": "", "events": []})
        # ShipStation alone supplies package/tracking/delivery evidence.
        # Shopify supplies order context, not carrier statuses or package claims.
        ss_members = [(r, raw) for r, raw, *_ in members if not raw.get("_shopify_anchor")]
        if ss_members:
            record["has_unshipped"] = not record["cancelled"] and any(r["shipment_status"] in {"pending", "processing", "awaiting_payment", "on_hold"} for r, raw in ss_members)
            for r, raw in ss_members:
                if r["shipment_status"] in {"shipped", "label_purchased"} and not any(p.get("shipment_id") == r["shipment_id"] for p in actual):
                    record["coverage_incomplete"] = True
        if missing_lookups:
            record["tracking_load_status"] = "pending" if "pending" in missing_lookups else "unavailable"
            record["tracking_pending"] = "pending" in missing_lookups
            record["source_notes"].append("Tracking details not loaded yet" if record["tracking_pending"] else "Tracking unavailable from ShipStation after a successful label lookup")
            if "unavailable" in missing_lookups:
                record["data_issues"].append("ShipStation label lookup returned no label or tracking details")
            for p in actual:
                if not p.get("label_id"):
                    p["tracking_description"] = "Tracking details not loaded yet" if record["tracking_pending"] else "Tracking unavailable from ShipStation"
        # Deduplicate repeated tracking references (replacement labels can share
        # a number); label counts remain independent of package counts.
        # Resolve each shipment before order-wide deduplication so shared tracking
        # references cannot erase another shipment's evidence.
        shipment_packages = defaultdict(list)
        for package in actual:
            shipment_packages[package["shipment_id"]].append(package)
        for shipment in record["shipments"]:
            shipment["display_status"] = shipment_display_status(shipment["status"], shipment_packages[shipment["shipment_id"]])
        counts = Counter(s["display_status"] for s in record["shipments"])
        record["shipping_status_summary"] = "Unconfirmed"
        if len(counts) == 1:
            record["shipping_status_summary"] = next(iter(counts))
        elif counts:
            record["shipping_status_summary"] = ", ".join(f"{count} {status.lower()}" for status, count in sorted(counts.items()))
        unique = {}
        for p in actual:
            key = p.get("tracking_number") or p["package_id"]
            previous = unique.get(key)
            if previous is None or _package_evidence_rank(p) > _package_evidence_rank(previous):
                unique[key] = p
        actual = list(unique.values())
        if record["coverage_incomplete"]:
            for p in actual:
                if p.get("tracking_number") and status_code(p.get("tracking_status")) in {"", "UN", "UNKNOWN", "CONFIRMED"}:
                    record["data_issues"].append("Individual tracking confirmation unavailable for package " + p["tracking_number"])
        if shop and record["has_unshipped"] and actual and all(p.get("label_id") for p in actual):
            # Label purchase does not itself prove fulfillment or dispatch.
            record["source_notes"].append("Shopify still records unfulfilled quantities; labels are not proof of handoff")
        record["packages"] = actual
        record["package_history"] = history
        record["package_count"] = len(actual)
        record["label_count"] = len(label_ids)
        if not missing_lookups and not shop and any(r["shipment_status"] in {"shipped", "label_purchased"} for r, *_ in members) and not any(p.get("label_id") or moving(p) for p in actual):
            record["data_issues"].append("ShipStation reports shipped/label purchased, but label and movement evidence is unavailable")
        queues, reasons, due = classify(record, actual, now)
        created = parse_time(shop.get("createdAt"))
        historical_unknown = bool(created and created < now - timedelta(days=180) and shop.get("displayFulfillmentStatus") == "FULFILLED" and not any(moving(p) for p in actual))
        if historical_unknown:
            # An old fulfillment without carrier evidence is searchable history,
            # not newly created shipping work or an invented delivery failure.
            queues = []
            record["source_notes"].append("Historical fulfilled order; current carrier movement/delivery is unverified")
        record.update(queues=queues, queue="needs_attention" if reasons else queues[0] if queues else "cancelled" if record["cancelled"] else "pending_sync", due_state=due, attention_reasons=reasons)
        latest = max(actual, key=lambda p: str(p.get("last_scan_at") or ""), default={})
        record.update(latest_tracking_status=latest.get("tracking_status") or "Unknown", latest_tracking_at=latest.get("last_scan_at") or "", estimated_delivery_at=latest.get("estimated_delivery_at") or "", carrier=latest.get("carrier_code") or "", service=latest.get("service_code") or "")
        record["shopify_fulfillment_status"] = shop.get("displayFulfillmentStatus") or "Unavailable"
        ss_rows = [r for r, raw in ss_members if "cancel" not in r["shipment_status"].lower()] or [r for r, raw in ss_members]
        latest_ss = max(ss_rows, key=lambda r: parse_time(r.get("modified_at") or r.get("created_at")) or datetime.min.replace(tzinfo=timezone.utc), default={})
        record["shipment_status"] = latest_ss.get("shipment_status") or "ShipStation shipment unavailable"
        selected = next((raw for row, raw in ss_members if row["shipment_id"] == latest_ss.get("shipment_id")), {})
        selected_carrier = str(selected.get("carrier_code") or selected.get("carrier_id") or "")
        carrier_key = record["carrier"] or selected_carrier
        record["carrier"] = catalogue.get(record["carrier"] or selected_carrier) or record["carrier"] or catalogue.get(selected_carrier) or selected_carrier
        record["service"] = record["service"] or str(selected.get("service_code") or "")
        record["service"] = catalogue.get(f"service:{carrier_key}:{record['service']}") or unique_services.get(record["service"]) or record["service"]
        record["carrier_selection_only"] = not any(p.get("label_id") for p in actual) and bool(record["carrier"] or record["service"])
        for p in actual:
            p["service_code"] = catalogue.get(f"service:{p.get('carrier_code')}:{p.get('service_code')}") or unique_services.get(p.get("service_code")) or p.get("service_code") or ""
            p["carrier_code"] = catalogue.get(p.get("carrier_code")) or p.get("carrier_code") or ""
        record["shipstation_url"] = "https://ship.shipstation.com/orders?quickSearch=" + quote_plus(record["order_number"])
        saved = [work[mid] for mid in record["member_ids"] if mid in work]
        primary = work.get(anchor["shipment_id"]) or (max(saved, key=lambda w: w.get("updated_at") or "") if saved else {})
        if len(saved) > 1:
            record["source_notes"].extend("Saved shipment work: " + str(w.get("note") or w.get("next_action") or w.get("work_status") or "") for w in saved if w is not primary)
        record.update(assignee_id=primary.get("assignee_id"), work_status=primary.get("work_status") or "Pending", note=primary.get("note") or "", next_action=primary.get("next_action") or "", work_updated_at=primary.get("updated_at") or "", work_version=primary.get("updated_at") or "")
        record["work_record_id"] = primary.get("shipment_id") or anchor["shipment_id"]
        record["source_notes"] = list(dict.fromkeys(record["source_notes"]))
        record.pop("raw_json", None)
        record.pop("items_json", None)
        records.append(record)
    return records
