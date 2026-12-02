"""Working-day helpers. The day turns over at 00:00 America/New_York.

Uses zoneinfo when tzdata is available; otherwise falls back to the US DST
rule, so a server without tzdata still gets the right day.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

try:
    from zoneinfo import ZoneInfo
    _NY = ZoneInfo("America/New_York")
except Exception:  # tzdata missing
    _NY = None


def _nth_sunday(year: int, month: int, n: int) -> date:
    d = date(year, month, 1)
    d += timedelta(days=(6 - d.weekday()) % 7)  # first Sunday
    return d + timedelta(weeks=n - 1)


def _ny_offset_hours(utc_now: datetime) -> int:
    """-4 during US daylight time, else -5 (DST: 2nd Sun Mar 07:00Z to 1st Sun Nov 06:00Z)."""
    y = utc_now.year
    start = datetime.combine(_nth_sunday(y, 3, 2), datetime.min.time(), tzinfo=timezone.utc) + timedelta(hours=7)
    end = datetime.combine(_nth_sunday(y, 11, 1), datetime.min.time(), tzinfo=timezone.utc) + timedelta(hours=6)
    return -4 if start <= utc_now < end else -5


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def working_day(now: datetime | None = None) -> str:
    """YYYY-MM-DD of the working day for this UTC instant."""
    now = (now or utc_now()).astimezone(timezone.utc)
    if _NY is not None:
        return now.astimezone(_NY).date().isoformat()
    return (now + timedelta(hours=_ny_offset_hours(now))).date().isoformat()


def age_days(pick_date: str, today: str) -> int:
    """0 for today, 1 for yesterday ... shown as the 1d / 2d badge."""
    return max(0, (date.fromisoformat(today) - date.fromisoformat(pick_date)).days)
