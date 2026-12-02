from datetime import datetime
from decimal import Decimal, InvalidOperation
from zoneinfo import ZoneInfo

from ai_usage.integrations.google_sheets import SheetReadError
from ai_usage.integrations.viktor_api import API_BASE
from ai_usage.models import UsageRecord

BUCKETS = {"one_off_credits": "One-off work", "scheduled_task_credits": "Scheduled tasks", "media_credits": "Media", "spaces_credits": "Spaces"}


def credits(value):
    try:
        if isinstance(value, bool) or value is None:
            raise ValueError
        result = Decimal(str(value))
        if not result.is_finite() or result < 0:
            raise ValueError
        return result
    except (InvalidOperation, ValueError, TypeError):
        raise SheetReadError("schema_error", "Viktor returned an invalid credit quantity; no partial total was loaded.") from None


def total_credits(payload):
    for name in ("total_credits", "credits_used", "credits_spent"):
        if name in payload:
            return credits(payload[name])
    raise SheetReadError("schema_error", "Viktor's usage response needs a verified total-credit field. Check the API response schema before relying on totals.")


def normalize_usage(source, summary, daily, usd_per_credit=Decimal("0.0025")):
    """A window total is a control, never an additional spend record."""
    summary_total = total_credits(summary)
    if daily.get("window") != summary.get("window"):
        raise SheetReadError("summary_mismatch", "Viktor returned different reporting windows for summary and daily usage.")
    if "total_credits" in daily and total_credits(daily) != summary_total:
        raise SheetReadError("summary_mismatch", "Viktor's daily and summary endpoint totals differ. Refresh again.")
    raw_breakdown = summary.get("breakdown", {})
    breakdown = {label: credits(raw_breakdown[field]) for field, label in BUCKETS.items() if field in raw_breakdown}
    if breakdown and sum(breakdown.values(), Decimal(0)) != summary_total:
        raise SheetReadError("summary_mismatch", "Viktor's summary credit categories do not match its total.")
    rows = daily.get("days", daily.get("daily"))
    if not isinstance(rows, list):
        raise SheetReadError("schema_error", "Viktor's daily response format needs verification; expected dated credit summaries.")
    records, seen = [], set()
    for row in rows:
        if not isinstance(row, dict):
            raise SheetReadError("schema_error", "Viktor returned an invalid daily summary.")
        try:
            day = datetime.strptime(row["date"], "%Y-%m-%d").replace(tzinfo=ZoneInfo(source.timezone))
        except (KeyError, ValueError, TypeError):
            raise SheetReadError("schema_error", "Viktor returned a daily row without a valid reporting date.") from None
        if day.date() in seen:
            raise SheetReadError("schema_error", "Viktor returned duplicate dates; no overlapping daily totals were loaded.")
        seen.add(day.date())
        quantity = total_credits(row)
        day_breakdown = {label: credits(row[field]) for field,label in BUCKETS.items() if field in row}
        if day_breakdown and sum(day_breakdown.values(),Decimal(0)) != quantity:
            raise SheetReadError("summary_mismatch", "Viktor's daily credit categories do not match its total.")
        records.append(UsageRecord(
            id=f"{source.id}:daily:{day.date().isoformat()}", provider=source.id, provider_name=source.name,
            account="Viktor workspace", task="Workspace credit usage", occurred_at=day, usage_date=day.date(),
            quantity=quantity, unit="credits", cost=quantity * usd_per_credit, currency="USD", cost_status="estimated",
            granularity="daily_summary", source_reference=API_BASE + "/usage/daily", source_row=0,
            source_type="viktor_api",
            credit_breakdown=day_breakdown,
        ))
    daily_total = sum((r.quantity for r in records), Decimal(0))
    if abs(daily_total - summary_total) > Decimal("0.000001"):
        raise SheetReadError("summary_mismatch", "Viktor's summary and daily credit totals do not match for this window. Refresh again; no partial total was loaded.")
    window = summary.get("window", {})
    safe_window = {field: window[field] for field in ["period", "start_time", "end_time", "timezone"] if field in window}
    return records, {"total_credits": str(summary_total), "days": len(records), "timezone": source.timezone,
                     "breakdown": {label:str(value) for label,value in breakdown.items()}, "window": safe_window,
                     "estimated_usd":str(summary_total * usd_per_credit), "usd_per_credit":str(usd_per_credit),
                     "breakdown_usd":{label:str(value * usd_per_credit) for label,value in breakdown.items()},
                     "valuation_source":"https://viktor.com/docs/plans-and-credits"}
