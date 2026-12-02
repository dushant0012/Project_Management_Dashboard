"""Fixed rolling retention window shared by both Shipping sources."""
from datetime import datetime, timedelta, timezone
from services.shipping_evidence import parse_time

DAYS = 90


def cutoff(now=None):
    return (now or datetime.now(timezone.utc)) - timedelta(days=DAYS)


def includes(value, now=None):
    now = now or datetime.now(timezone.utc)
    created = parse_time(value)
    return bool(created and cutoff(now) <= created <= now)
