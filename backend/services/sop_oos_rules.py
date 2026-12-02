"""Evidence rules for the combined OOS workspace; no source writes or I/O."""
from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timezone
from decimal import Decimal, DecimalException, InvalidOperation, ROUND_HALF_UP
import re
from urllib.parse import urlparse

STAGES = {
    "first_contact": "Needs first contact", "waiting": "Waiting for customer",
    "ready": "Ready to resolve", "verification": "Verify completion",
    "attention": "Needs attention", "completed": "Completed",
}
NEXT_ACTIONS = {
    "first_contact": "Review alternatives and confirm first contact through the existing outreach workflow",
    "waiting": "Review the customer reply or follow up when due",
    "ready": "Recheck alternative stock and apply the recorded customer choice",
    "verification": "Verify the order, refund and fulfillment evidence",
    "attention": "Resolve the missing or conflicting evidence",
    "completed": "Outcome verified for every affected unit",
}


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def timestamp(value) -> datetime | None:
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return parsed.replace(tzinfo=timezone.utc) if parsed.tzinfo is None else parsed.astimezone(timezone.utc)
    except (TypeError, ValueError):
        return None


def safe_url(value) -> str | None:
    try:
        parsed = urlparse(str(value or ""))
        return str(value) if parsed.scheme == "https" and parsed.hostname and not parsed.username and not parsed.password else None
    except ValueError:
        return None


def decimal_value(value) -> Decimal | None:
    try:
        result = Decimal(str(value))
        return result if result.is_finite() and result >= 0 else None
    except (InvalidOperation, ValueError, TypeError):
        return None


def unit_net_price(price, ordered_quantity, allocated_discount) -> Decimal | None:
    """Order-level discount allocations belong to the original line, not shipping/tax."""
    price, discount = decimal_value(price), decimal_value(allocated_discount)
    quantity = decimal_value(ordered_quantity)
    if price is None or discount is None or not quantity or discount > price * quantity:
        return None
    return price - discount / quantity


def line_value(line: dict, *, cohort: bool = False) -> Decimal | None:
    quantity = decimal_value(line.get("affected_quantity"))
    resolved = decimal_value(line.get("resolved_quantity", 0))
    unit = decimal_value(line.get("unit_net"))
    currency = line.get("currency") or ""
    if quantity is None or resolved is None or unit is None or not re.fullmatch(r"[A-Z]{3}", currency) or resolved > quantity:
        return None
    if quantity != quantity.to_integral_value() or resolved != resolved.to_integral_value():
        return None
    precision = 0 if currency in {"BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "VND", "VUV", "XAF", "XOF", "XPF"} else 3 if currency in {"BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"} else 2
    try:
        return ((quantity if cohort else quantity - resolved) * unit).quantize(Decimal(1).scaleb(-precision), rounding=ROUND_HALF_UP)
    except DecimalException:
        return None


def money(lines: list[dict], *, cohort: bool = False) -> dict:
    totals: dict[str, Decimal] = defaultdict(Decimal)
    unknown = 0
    for line in lines:
        value = line_value(line, cohort=cohort)
        if value is None:
            unknown += 1
        else:
            totals[line["currency"]] += value
    return {"affected_value_by_currency": {key: float(value) for key, value in sorted(totals.items())}, "unpriced_lines": unknown}


def vendor_rate(affected, ordered, previous_affected=None, previous_ordered=None) -> dict:
    def rate(a, b):
        a, b = decimal_value(a), decimal_value(b)
        return float(a * 100 / b) if a is not None and b and a <= b else None
    current, previous = rate(affected, ordered), rate(previous_affected, previous_ordered)
    return {"rate": current, "previous_rate": previous,
            "change_pp": current - previous if current is not None and previous is not None else None}


def resolution_verified(action: dict, line: dict | None = None) -> bool:
    """A label, requested refund or checkbox never completes an action."""
    verified = timestamp(action.get("verified_at"))
    if not action.get("source_reference") or not verified or verified > datetime.now(timezone.utc) or not action.get("quantity"):
        return False
    if line and line.get("source_line_id") and (action.get("origin_order_id") != line.get("origin_order_id") or action.get("origin_line_id") != line["source_line_id"]):
        return False
    if action.get("kind") == "refund":
        expected, actual = decimal_value(action.get("expected_amount")), decimal_value(action.get("actual_amount"))
        if line is not None:
            allocated = line_value({**line, "affected_quantity": action["quantity"], "resolved_quantity": 0})
            if allocated is None or allocated != expected or action.get("currency") != line.get("currency"):
                return False
        return bool(action.get("financial_status") == "success" and action.get("cancelled_quantity_verified")
                    and expected is not None and expected == actual and action.get("currency")
                    and action.get("currency") == action.get("actual_currency"))
    if action.get("kind") == "replacement":
        return all(action.get(key) is True for key in (
            "customer_approved", "stock_checked", "amendment_verified", "price_difference_handled", "fulfillment_verified"))
    return False


# Historical orders rarely change; re-read them weekly instead of every 6 hours so the
# bounded Shopify budget reaches never-checked orders. Shared by the queue and the stale blocker.
ORDER_EVIDENCE_MAX_AGE_SECONDS = 7 * 24 * 3600


def resolved_quantities(record: dict) -> dict[str, int]:
    totals: dict[str, int] = defaultdict(int)
    seen = set()
    lines = {line["id"]: line for line in record.get("lines", [])}
    for action in record.get("resolutions", []):
        identity = (action.get("source_reference"), action.get("line_id"), action.get("kind"))
        if identity not in seen and resolution_verified(action, lines.get(action.get("line_id"))):
            totals[str(action.get("line_id"))] += int(action["quantity"])
            seen.add(identity)
    return dict(totals)


def classify(record: dict, now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    contacts, choices, resolutions = (record.get(key, []) for key in ("contacts", "choices", "resolutions"))
    current_offer = record.get("offer_version")
    contact_matches = lambda c: not current_offer or str(c.get("offer_version")) == str(current_offer)
    accepted = [c for c in contacts if contact_matches(c) and c.get("status") in {"accepted", "delivered"}
                and c.get("message_id") and timestamp(c.get("sent_at")) and timestamp(c.get("sent_at")) <= now]
    failed = [c for c in contacts if contact_matches(c) and c.get("status") in {"failed", "bounced", "rejected"}]
    latest = max(choices, key=lambda c: (c.get("revision") or 0, c.get("submitted_at") or ""), default=None)
    explicit_choice = bool(latest and latest.get("explicit") and latest.get("source_reference"))
    failed_writeback = bool(latest and latest.get("writeback_status") == "failed")
    blockers = list(record.get("blockers", []))
    lines = record.get("lines", [])
    resolved = resolved_quantities(record)
    verified_lines = []
    for line in lines:
        quantity = line.get("affected_quantity")
        verified_lines.append(quantity is not None and quantity > 0 and resolved.get(line["id"], 0) == quantity)
    complete = bool(lines and all(verified_lines) and not record.get("verification_stale"))
    if failed_writeback:
        blockers.append("Customer choice saved; sheet write-back failed")
    if latest and latest.get("conflict"):
        blockers.append("Customer choice changed after processing began")
    if latest and latest.get("availability") == "unavailable":
        blockers.append("Selected alternative is unavailable")
    if explicit_choice and current_offer and str(latest.get("offer_version")) != str(current_offer):
        blockers.append("Customer choice refers to an earlier offer; confirm the current selection")
    if complete and not blockers:
        stage = "completed"
    elif blockers:
        stage = "attention"
    elif any(action.get("submitted_at") or action.get("applied_at") for action in resolutions):
        stage = "verification"
    elif explicit_choice:
        stage = "ready"
    elif accepted:
        stage = "waiting"
    else:
        stage = "first_contact"
    flags = list(record.get("flags", []))
    if failed or failed_writeback:
        flags.append("automation_failure")
    if failed and not accepted:
        flags.append("failed_first_contact")
    due = timestamp(record.get("due_at"))
    overdue = stage != "completed" and due is not None and due < now
    first = min((timestamp(c["sent_at"]) for c in accepted if timestamp(c["sent_at"])), default=None)
    detected = timestamp(record.get("detected_at"))
    return {"stage": stage, "stage_label": STAGES[stage],
            "next_action": record.get("next_action") or (blockers[0] if blockers else NEXT_ACTIONS[stage]),
            "flags": sorted(set(flags)), "blockers": blockers, "overdue": overdue,
            "overdue_hours": round((now - due).total_seconds() / 3600, 1) if overdue else 0,
            "deadline_kind": "customer" if stage == "waiting" else "staff",
            "first_contact_at": first.isoformat() if first else None,
            "first_contact_age_hours": round(((first or now) - detected).total_seconds() / 3600, 1) if detected else None,
            "automation_failure_attempts": len(failed) + int(failed_writeback),
            "choice_awaiting_action": explicit_choice and stage != "completed" and not any(a.get("applied_at") for a in resolutions),
            "reminders_stopped": bool(record.get("reply_received_at") or explicit_choice or stage == "completed" or record.get("outreach_paused"))}


def summary(cases: list[dict]) -> dict:
    opened = [case for case in cases if case["stage"] != "completed"]
    known = {case["customer_key"] for case in opened if case.get("customer_key")}
    unknown = sum(not case.get("customer_key") for case in opened)
    totals: dict[str, Decimal] = defaultdict(Decimal)
    for case in opened:
        for currency, value in case["affected_value_by_currency"].items():
            totals[currency] += Decimal(str(value))
    stages = {key: sum(case["stage"] == key for case in opened) for key in STAGES if key != "completed"}
    return {"open_cases": len(opened), "distinct_customers": len(known) if not unknown else None,
            "known_distinct_customers": len(known), "unidentified_customers": unknown,
            "affected_value_by_currency": {key: float(value) for key, value in totals.items()},
            "unpriced_lines": sum(case["unpriced_lines"] for case in opened),
            "unconfigured_deadlines": sum(not case.get("due_at") for case in opened),
            "overdue": sum(case["overdue"] for case in opened),
            "overdue_staff": sum(case["overdue"] and case["deadline_kind"] == "staff" for case in opened),
            "overdue_customer": sum(case["overdue"] and case["deadline_kind"] == "customer" for case in opened),
            "choices": sum(case["choice_awaiting_action"] for case in opened),
            "automation_failures": sum("automation_failure" in case["flags"] for case in opened),
            "automation_failure_attempts": sum(case["automation_failure_attempts"] for case in opened),
            "stage_counts": stages}
