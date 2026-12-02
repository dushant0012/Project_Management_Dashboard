"""Shipping states derived from explicit source evidence, never substring guesses."""
from __future__ import annotations

import os
from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

DELIVERED = {"DE", "DELIVERED"}
MOVING = {"AC", "ACCEPTED", "IT", "IN_TRANSIT", "IN TRANSIT", "OUT_FOR_DELIVERY", "OUT FOR DELIVERY"}
EXCEPTIONS = {"EX", "EXCEPTION", "ERROR", "FAILURE", "FAILED_ATTEMPT", "DELIVERY_ATTEMPT", "ATTEMPTED_DELIVERY", "NOT_DELIVERED", "DELAYED", "AT", "UNDELIVERABLE", "RETURN_TO_SENDER"}
UNKNOWN = {"", "UN", "UNKNOWN", "CONFIRMED"}


def status_code(value):
    return str(value or "").strip().upper().replace("-", "_")


def delivered(package):
    return status_code(package.get("tracking_status")) in DELIVERED


def moving(package):
    return status_code(package.get("tracking_status")) in MOVING or delivered(package) or bool(package.get("accepted_at"))


def exception(package):
    return status_code(package.get("tracking_status")) in EXCEPTIONS


def parse_time(value):
    try:
        result = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return result.replace(tzinfo=timezone.utc) if result.tzinfo is None else result.astimezone(timezone.utc)
    except (ValueError, TypeError):
        return None


def timing_policy():
    approved = os.getenv("SHIPSTATION_SHIPPING_TIMING_APPROVED", "").lower() == "true"
    movement_approved = os.getenv("SHIPSTATION_SHIPPING_NO_MOVEMENT_APPROVED", "true").lower() == "true"
    try:
        hours = float(os.getenv("SHIPSTATION_SHIPPING_NO_MOVEMENT_HOURS", "48"))
    except ValueError:
        hours = 0
    return {"approved": approved, "no_movement_hours": hours if movement_approved and hours > 0 else None,
            "timezone": os.getenv("SHIPSTATION_SHIPPING_TIMEZONE", "").strip()}


def due_state(deadline, now, store_timezone=""):
    if not deadline:
        return "date_unavailable"
    zone_name = timing_policy()["timezone"] or store_timezone
    if not zone_name:
        return "timezone_unavailable"
    try:
        zone = ZoneInfo(zone_name)
    except (ZoneInfoNotFoundError, ValueError):
        return "timezone_unavailable"
    # Date-only deadlines stay dates; never turn them into UTC-midnight instants.
    if len(str(deadline)) == 10:
        try:
            day = datetime.strptime(deadline, "%Y-%m-%d").date()
        except ValueError:
            return "date_unavailable"
    else:
        parsed = parse_time(deadline)
        if not parsed:
            return "date_unavailable"
        day = parsed.astimezone(zone).date()
    today = now.astimezone(zone).date()
    if day == today:
        return "due_today"
    if day > today:
        return "upcoming"
    return "overdue" if timing_policy()["approved"] else "timing_unconfigured"


def classify(order, packages, now):
    active = [p for p in packages if not p.get("voided") and not p.get("is_return")
              and status_code(p.get("label_status")) not in {"VOIDED", "CANCELLED", "CANCELED"}]
    reasons = list(order.get("data_issues") or [])
    due = due_state(order.get("ship_by_date"), now, order.get("store_timezone", ""))
    unshipped = bool(order.get("has_unshipped"))
    if "has_unshipped" not in order:
        unshipped = not active or any(not moving(p) for p in active)
    if due == "overdue" and unshipped:
        reasons.append("Unshipped after the confirmed ship-by date")
    hours = timing_policy()["no_movement_hours"]
    for p in active:
        if exception(p):
            reasons.append(p.get("exception_description") or p.get("tracking_description") or "Carrier reports a delivery exception")
        scan = parse_time(p.get("last_movement_at") or p.get("accepted_at"))
        if hours and not p.get("tracking_conflict") and moving(p) and not delivered(p) and scan and (now - scan).total_seconds() >= hours * 3600:
            elapsed = int((now - scan).total_seconds() // 3600)
            reference = p.get("tracking_number") or p.get("package_id")
            prefix = f"Package {reference}: " if reference else ""
            reasons.append(f"{prefix}No confirmed carrier movement for {elapsed} hours ({hours:g}-hour threshold)")
        if p.get("tracking_error"):
            reasons.append(p["tracking_error"])
    stages = []
    all_delivered = bool(active) and all(delivered(p) and not p.get("tracking_conflict") for p in active) and not unshipped and not order.get("coverage_incomplete")
    if all_delivered:
        return ["delivered"], [], due
    else:
        if unshipped and not order.get("cancelled"):
            stages.append("needs_shipping")
        if any(p.get("label_id") and not p.get("tracking_conflict") and status_code(p.get("tracking_status")) in UNKNOWN | {"NY", "LABEL_CREATED", "LABEL_PURCHASED", "PRE_TRANSIT"} and not moving(p) for p in active):
            stages.append("label_created")
        if any(not p.get("tracking_conflict") and moving(p) and not delivered(p) and not exception(p) for p in active):
            stages.append("in_transit")
    if not stages and not order.get("cancelled") and not order.get("tracking_pending"):
        reasons.append("Shipment movement is unknown; tracking or package coverage is unavailable")
    if reasons:
        stages.append("needs_attention")
    return list(dict.fromkeys(stages)), list(dict.fromkeys(reasons)), due


def tracking_details(body):
    events = []
    for e in body.get("events") or []:
        if not isinstance(e, dict):
            continue
        code = status_code(e.get("status_code") or e.get("status"))
        events.append({"time": str(e.get("occurred_at") or e.get("happenedAt") or ""),
                       "status": code, "description": str(e.get("description") or e.get("message") or ""),
                       "city": str(e.get("city_locality") or ""), "state": str(e.get("state_province") or ""),
                       "country": str(e.get("country_code") or "")})
    events.sort(key=lambda e: parse_time(e["time"]) or datetime.min.replace(tzinfo=timezone.utc), reverse=True)
    code = status_code(body.get("status_code") or body.get("displayStatus") or "UN")
    physical = [e for e in events if e["status"] in MOVING | DELIVERED]
    delivered_events = [e for e in events if e["status"] in DELIVERED]
    return {"tracking_status": code, "tracking_description": str(body.get("status_description") or code),
            "accepted_at": physical[-1]["time"] if physical else str(body.get("inTransitAt") or ""),
            "last_scan_at": events[0]["time"] if events else "",
            "last_movement_at": physical[0]["time"] if physical else "",
            "estimated_delivery_at": str(body.get("estimated_delivery_date") or body.get("estimatedDeliveryAt") or ""),
            "delivered_at": str(body.get("actual_delivery_date") or body.get("deliveredAt") or (delivered_events[0]["time"] if delivered_events else "")) if code in DELIVERED else "",
            "tracking_url": str(body.get("tracking_url") or ""),
            "exception_description": str(body.get("exception_description") or ""), "events": events}
