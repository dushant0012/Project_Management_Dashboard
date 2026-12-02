"""Conservative, display-only recipient enrichment for validated W List IDs.

No customer creation or writes occur here. Names never select profiles. A
variant's shared profile ID is not identity evidence: its email must also match.
"""
import hashlib
import logging
import re
import sqlite3
from typing import Any

logger = logging.getLogger(__name__)

FIELDS = {
    "company_name": ("input_company", "company", "Company"),
    "email": ("input_email", "email", "Email"),
    "phone": ("input_phone", "phone", "Phone"),
    "country_code": ("input_country", "country", "Country"),
}
ADDRESS_FIELDS = (
    "address_line1", "address_line2", "address_line3", "city_locality",
    "state_province", "postal_code", "country_code",
)
VALUE_FIELDS = tuple(dict.fromkeys([*FIELDS, *ADDRESS_FIELDS]))


def email_key(value: Any) -> str:
    return str(value or "").strip().lower()


def clean(value: Any) -> str:
    return " ".join(str(value or "").split())


def value_key(field: str, value: str) -> str:
    if field == "email":
        return email_key(value)
    if field == "phone":
        return re.sub(r"\D", "", value)
    return value.casefold()  # callers pass values already cleaned once


def address(payload: dict) -> str:
    # Preserve the established trailing city, state, postcode, country order.
    # The frontend's existing plausibility rules suppress ambiguous City/State.
    if not clean(payload.get("address_line1")):
        return ""
    return ", ".join(clean(payload.get(field)) for field in ADDRESS_FIELDS if clean(payload.get(field)))


def resolve_profiles(profiles: list[dict], email: str) -> dict | None:
    """Resolve one email, withholding disagreements rather than choosing order.

    A single profile may explicitly carry alternative same-email recipients.
    For a shared email, disagreements anywhere in those profiles/variants
    withhold the affected field from both inputs and extras.
    """
    email = email_key(email)
    profiles = [p for p in profiles if email and email_key(p.get("email")) == email]
    if not profiles:
        return None
    candidates = []
    primary = []
    seen_candidates = set()

    def prepared(source):
        # Spreadsheet exports prefix numbers with "'" to keep them as text;
        # that quote is not part of the phone and made it look new.
        values = tuple(str(source.get(field) or "").strip() if field == "email"
                       else clean(source.get(field)).lstrip("'").strip() if field == "phone"
                       else clean(source.get(field)) for field in VALUE_FIELDS)
        result = dict(zip(VALUE_FIELDS, values))
        # The export usually repeats the primary recipient as its first
        # variant. Normalize/dedupe once, especially for heavily shared emails.
        if values not in seen_candidates:
            seen_candidates.add(values)
            candidates.append(result)
        return result

    withheld_variants = 0
    for profile in profiles:
        primary.append(prepared(profile))
        for variant in profile.get("recipient_variants", []):
            if email_key(variant.get("email")) == email:
                prepared(variant)
            else:
                withheld_variants += 1
    review = set()
    # A single profile's primary values fill first; variants are explicit extras.
    # Missing primary fields can fill only when its variants agree.
    compared = candidates if len(profiles) > 1 else primary
    consensus = {}
    for field in VALUE_FIELDS:
        values = {value_key(field, p[field]): p[field] for p in compared if p[field]}
        if not values:
            values = {value_key(field, p[field]): p[field] for p in candidates if p[field]}
        if len(values) == 1:
            consensus[field] = next(iter(values.values()))
        elif values:
            review.add(FIELDS[field][0] if field in FIELDS else "input_address")
    address_conflict = "input_address" in review or "input_country" in review
    inputs = {target: consensus[field] for field, (target, _, _) in FIELDS.items()
              if consensus.get(field) and target not in review}
    if not address_conflict and address(consensus):
        inputs["input_address"] = address(consensus)
    facts = []
    seen = set()

    def add(kind: str, label: str, value: str) -> None:
        if not value:
            return
        key = (kind, value_key(kind, value))
        if key in seen:
            return
        seen.add(key)
        # Deterministic value-derived keys survive changes in CSV row ordering.
        token = hashlib.sha256((kind + "\0" + key[1]).encode()).hexdigest()[:20]
        facts.append({"key": "recipient_" + kind + "_" + token, "kind": kind, "label": label, "value": value})

    for candidate in candidates:
        for field, (target, kind, label) in FIELDS.items():
            if target not in review:
                add(kind, label, candidate[field])
        if not address_conflict:
            add("address", "Address", address(candidate))
            for field in ("address_line2", "address_line3"):
                add(field, "Address line " + field[-1], candidate[field])
    if withheld_variants:
        review.add("variant_identity")
    return {"inputs": inputs, "facts": facts, "matched_profile_count": len(profiles),
            "address_location_complete": not address_conflict and all(
                consensus.get(field) for field in ("city_locality", "state_province", "postal_code", "country_code")),
            "profile_ids": sorted({str(p["profile_id"]) for p in profiles}),
            "review_fields": sorted(review), "withheld_variants": withheld_variants}


def for_customers(customers: list[dict]) -> dict | None:
    """Only called after the directory validates every selected W List ID."""
    if not customers:
        return None
    emails = {email_key(c["customer_email"]) for c in customers if email_key(c["customer_email"])}
    # Existing multi-store sheet precedence stays unchanged, but a merged
    # recipient response must not expose one person's email to another record.
    if len(emails) != 1:
        return None
    email = next(iter(emails))
    if any(email_key(c.get("customer_email_override")) not in ("", email) for c in customers):
        return None
    from services import recipient_profiles
    try:
        return resolve_profiles(recipient_profiles.lookup_profiles(email), email)
    except (OSError, sqlite3.Error):
        # Recipient storage being unavailable must never break a customer popup.
        logger.exception("Recipient profile storage unavailable")
        return None
