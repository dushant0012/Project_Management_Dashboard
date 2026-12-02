"""Pure calendar and deadline calculations from explicit operational evidence."""
from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from services.warehouse.shipstation_policy_service import ShipStationPolicy

UTC = timezone.utc
_RULES = {
    "missing_label": ("Ready To Ship At", "ready_to_label_business_days"),
    "no_acceptance": ("Label Created At", "label_to_acceptance_business_days"),
    "no_movement": ("Last Carrier Event At", "no_movement_days"),
    "inventory_hold": ("Inventory Hold At", "inventory_followup_business_days"),
}
_FAMILY_ALIASES = {"ready_to_label": "missing_label", "label_to_acceptance": "no_acceptance"}


def parse_aware_timestamp(value) -> datetime | None:
    try:
        if isinstance(value, datetime):
            parsed = value
        else:
            parsed = datetime.fromisoformat(str(value or "").strip().replace("Z", "+00:00"))
        return parsed.astimezone(UTC) if parsed.tzinfo is not None and parsed.utcoffset() is not None else None
    except (ValueError, TypeError, OverflowError):
        return None


def _policy(value: ShipStationPolicy | dict) -> ShipStationPolicy:
    return value if isinstance(value, ShipStationPolicy) else ShipStationPolicy.model_validate(value)


def resolve_local_time(wall: datetime, zone: ZoneInfo) -> datetime:
    """Use the later fold; move a skipped wall time forward by its DST gap."""
    naive = wall.replace(tzinfo=None)
    candidates = [naive.replace(tzinfo=zone, fold=fold).astimezone(UTC).astimezone(zone) for fold in (0, 1)]
    exact = [item for item in candidates if item.replace(tzinfo=None) == naive]
    if exact:
        return max(exact, key=lambda item: item.astimezone(UTC))
    forward = [item for item in candidates if item.replace(tzinfo=None) > naive]
    return min(forward, key=lambda item: item.astimezone(UTC))


def is_business_day(day: date, policy: ShipStationPolicy | dict) -> bool:
    rules = _policy(policy)
    return day.weekday() in rules.business_days and day.isoformat() not in rules.holidays


def business_deadline(start: datetime, days: int, policy: ShipStationPolicy | dict) -> datetime:
    rules = _policy(policy)
    if start.tzinfo is None or start.utcoffset() is None or days < 0:
        raise ValueError("A timezone-aware basis and nonnegative business-day window are required")
    zone = ZoneInfo(rules.timezone)
    local = start.astimezone(zone)
    day = local.date()
    cutoff = time.fromisoformat(rules.daily_ship_cutoff)
    if days:
        for _ in range(days):
            day += timedelta(days=1)
            while not is_business_day(day, rules):
                day += timedelta(days=1)
    else:
        while not is_business_day(day, rules):
            day += timedelta(days=1)
        due = resolve_local_time(datetime.combine(day, cutoff), zone)
        if due.astimezone(UTC) < start.astimezone(UTC):
            day += timedelta(days=1)
            while not is_business_day(day, rules):
                day += timedelta(days=1)
    return resolve_local_time(datetime.combine(day, cutoff), zone).astimezone(UTC)


def _reported(row: dict, name: str) -> str:
    return str(row.get(name) or "").strip()


def _conflicts(row: dict, family: str) -> list[str]:
    voided = str(row.get("Label Voided") or "").strip().lower() in {"true", "1", "yes"} or _reported(row, "Label Status").lower() in {"voided", "cancelled", "canceled"}
    accepted = _reported(row, "Carrier Accepted At") or _reported(row, "First Carrier Acceptance At")
    reasons = []
    if family == "missing_label" and _reported(row, "Label Created At") and not voided:
        reasons.append("Missing-label exception conflicts with an existing label-created timestamp")
    if family == "no_acceptance" and accepted:
        reasons.append("No-acceptance exception conflicts with a reported carrier acceptance timestamp")
    if family == "no_acceptance" and voided:
        reasons.append("A voided label cannot start a carrier-acceptance SLA")
    if family == "no_movement":
        event = (_reported(row, "Last Carrier Event") or _reported(row, "Last Event")).casefold()
        if any(term in event for term in ("label created", "pre-transit", "pre_transit", "awaiting item", "shipment information received")):
            reasons.append("Label-only tracking information is not evidence of physical carrier movement")
    return reasons


def derive_deadline(row: dict, family: str, policy: ShipStationPolicy | dict, *, now: datetime | None = None) -> dict:
    rules = _policy(policy)
    current = now or datetime.now(UTC)
    if current.tzinfo is None or current.utcoffset() is None:
        raise ValueError("now must include a timezone")
    family = _FAMILY_ALIASES.get(family, family)
    conflicts = _conflicts(row, family)
    result = {"deadline_at": "", "deadline_source": "unknown", "deadline_kind": "shipping",
              "basis_at": "", "basis_field": "", "rule": "", "facts": [],
              "review_reasons": list(conflicts), "conflict": bool(conflicts), "overdue": False}
    explicit = _reported(row, "Shipping Deadline")
    if explicit:
        deadline = parse_aware_timestamp(explicit)
        if deadline is None:
            result["review_reasons"].append("Shipping Deadline must be a valid ISO timestamp with a timezone; policy did not replace it")
            return result
        return {**result, "deadline_at": deadline.isoformat(), "deadline_source": "sheet", "basis_at": deadline.isoformat(),
                "basis_field": "Shipping Deadline", "rule": "explicit_shipping_deadline",
                "facts": ["Explicit source-sheet Shipping Deadline takes precedence over policy"], "overdue": deadline < current}
    if family not in _RULES:
        result["review_reasons"].append("No configured operational deadline rule for this exception family")
        return result
    field, rule = _RULES[family]
    result.update(basis_field=field, rule=rule)
    basis = parse_aware_timestamp(row.get(field))
    if basis is None:
        result["review_reasons"].append(f"{field} is missing or lacks a valid timezone-aware timestamp; no deadline was inferred")
        return result
    result["basis_at"] = basis.isoformat()
    if basis > current:
        result["review_reasons"].append(f"{field} is in the future; verify source time before applying an SLA")
        return result
    if conflicts:
        return result
    days = getattr(rules, rule)
    try:
        if family == "no_movement":
            zone = ZoneInfo(rules.timezone)
            wall = basis.astimezone(zone).replace(tzinfo=None) + timedelta(days=days)
            deadline = resolve_local_time(wall, zone).astimezone(UTC)
            detail = f"{days} calendar days after {field}; weekends and holidays do not pause carrier inactivity"
            used_fields = {"timezone", rule}
        else:
            deadline = business_deadline(basis, days, rules)
            detail = f"{days} business days after {field}, due at {rules.daily_ship_cutoff} {rules.timezone}"
            used_fields = {"timezone", "daily_ship_cutoff", "business_days", "holidays", rule}
    except (OverflowError, ValueError):
        result["review_reasons"].append(f"{field} and its SLA exceed the supported calendar range; verify the source date")
        return result
    unconfirmed = sorted(used_fields - set(rules.confirmed_defaults))
    facts = [detail, f"Source basis: {basis.isoformat()}"]
    if unconfirmed:
        result["review_reasons"].append("Policy defaults awaiting confirmation: " + ", ".join(unconfirmed))
    return {**result, "deadline_at": deadline.isoformat(), "deadline_source": "policy", "facts": facts,
            "overdue": deadline < current}


def effective_priority(original: str, deadline, now: datetime, policy: ShipStationPolicy | dict) -> str:
    rules = _policy(policy)
    label = {"p1": "Critical", "p2": "High", "p3": "Medium", "p4": "Low"}.get(original.casefold(), original.title())
    label = label if label in {"Critical", "High", "Medium", "Low"} else "Unrated"
    due = parse_aware_timestamp(deadline)
    if due is None or due >= now:
        return label
    hours = (now.astimezone(UTC) - due).total_seconds() / 3600
    if hours >= rules.priority_escalation.overdue_critical_hours:
        return "Critical"
    if hours >= rules.priority_escalation.overdue_high_hours and label != "Critical":
        return "High"
    return label
