"""Read-only SOP projection of the existing weekly Ooma report."""

import re
from datetime import date as date_type, datetime, timedelta
from typing import Any, Literal

from pydantic import BaseModel, Field


class CallTotals(BaseModel):
    inbound: int | None = None
    outbound: int | None = None
    missed: int | None = None
    returned: int | None = None
    unanswered_callbacks: int | None = None
    missed_rate: float | None = None


class CallDay(CallTotals):
    date: date_type | None = None
    date_label: str


class SopCallReport(BaseModel):
    title: str
    sheet_url: str
    period_start: date_type | None = None
    period_end: date_type | None = None
    period_text: str = ""
    period_status: Literal["previous_week", "older_report", "current_period", "unknown"]
    cadence: Literal["weekly_manual"] = "weekly_manual"
    totals: CallTotals
    daily: list[CallDay] = Field(default_factory=list)
    has_unanswered_callbacks: bool = False
    fetched_at: str | None = None
    stale: bool = False
    notes: str = ""


_CALLBACK_LABELS = {
    "unanswered_callbacks", "unanswered_callback_calls", "unanswered_return_calls",
    "unanswered_returned_calls", "missed_return_calls", "returned_unanswered",
}
_COUNT_KEYS = ("inbound", "outbound", "missed", "returned", "unanswered_callbacks")


def _label_key(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", value.strip().lower()).strip("_")


def _report_date(value: Any) -> date_type | None:
    if not isinstance(value, str):
        return None
    for pattern in ("%Y-%m-%d", "%m/%d/%Y", "%m/%d/%y", "%b %d, %Y", "%B %d, %Y"):
        try:
            return datetime.strptime(value.strip(), pattern).date()
        except ValueError:
            continue
    return None


def _count(value: Any) -> int | None:
    # The shared parser already supplies integers. Blank/text cells stay missing.
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def _missed_rate(inbound: int | None, missed: int | None) -> float | None:
    if inbound is None or missed is None or inbound <= 0:
        return None
    return round(missed / inbound * 100, 1)


def build_call_report(payload: dict[str, Any], *, today: date_type | None = None) -> SopCallReport:
    """Keep the exported period intact, including old reports and missing cells.

    This is a pure projection: no new sheet fetch, database write, scheduler or
    inferred completion status. Summary totals take precedence over daily sums.
    """
    callback_keys = {
        col["key"] for col in payload.get("columns", [])
        if _label_key(str(col.get("label", ""))) in _CALLBACK_LABELS
        or col.get("key") in _CALLBACK_LABELS
    }
    summary_callback = next((
        item for item in payload.get("summary", [])
        if _label_key(str(item.get("metric", ""))) in _CALLBACK_LABELS
    ), None)

    daily = []
    for raw in payload.get("daily", []):
        values = {key: _count(raw.get(key)) for key in _COUNT_KEYS}
        if callback_keys:
            values["unanswered_callbacks"] = next((
                _count(raw.get(key)) for key in sorted(callback_keys)
                if _count(raw.get(key)) is not None
            ), None)
        raw_date = str(raw.get("date") or "").strip()
        daily.append(CallDay(
            **values, date=_report_date(raw_date), date_label=raw_date or "Date unavailable",
            missed_rate=_missed_rate(values["inbound"], values["missed"]),
        ))
    daily.sort(key=lambda item: item.date or date_type.max)

    source_totals = payload.get("totals") or {}
    counts = {key: _count(source_totals.get(key)) for key in _COUNT_KEYS}
    if summary_callback is not None:
        counts["unanswered_callbacks"] = _count(summary_callback.get("count"))
    for key in _COUNT_KEYS:
        if counts[key] is None and daily:
            values = [getattr(day, key) for day in daily]
            # A partial daily column cannot establish a full weekly total.
            if all(value is not None for value in values):
                counts[key] = sum(values)

    coverage = payload.get("coverage") or {}
    known_dates = [day.date for day in daily if day.date is not None]
    start = _report_date(coverage.get("start")) or (min(known_dates) if known_dates else None)
    end = _report_date(coverage.get("end")) or (max(known_dates) if known_dates else None)
    current_date = today or date_type.today()
    status = "unknown"
    if start and end and start <= end:
        # Ooma exports can use Sunday-Saturday. Follow the source's week
        # boundary rather than assuming the generic SOP Monday-Sunday grid.
        this_report_week = current_date - timedelta(days=(current_date.weekday() - start.weekday()) % 7)
        previous_report_week = this_report_week - timedelta(days=7)
        if end >= this_report_week:
            status = "current_period"
        elif end >= previous_report_week:
            status = "previous_week"
        else:
            status = "older_report"

    return SopCallReport(
        title=payload.get("title") or "Ooma Calls Review",
        sheet_url=payload.get("sheet_url") or "",
        period_start=start, period_end=end,
        period_text=coverage.get("text") or "",
        period_status=status,
        totals=CallTotals(**counts, missed_rate=_missed_rate(counts["inbound"], counts["missed"])),
        daily=daily,
        has_unanswered_callbacks=bool(callback_keys or summary_callback is not None),
        fetched_at=payload.get("fetched_at"),
        stale=bool(payload.get("stale")),
        notes=payload.get("notes") or "",
    )
