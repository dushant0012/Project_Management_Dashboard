"""Glue for the running app: a database handle for jobs, and the scheduled jobs.

  every 60 s   sweep_queue          works any webhook job the response-time worker missed
  every 15 min backstop_all         replays recently changed orders for every ENABLED store
  once, ~20 s  backstop_on_start    the same pass right after the server starts, so a restart
               after boot            never delays the checks (the 15-minute timer restarts
                                     from zero on every start)

All of them do nothing for a store whose ingest switch is off. The start-up pass also skips
a store that was checked in the last few minutes, so quick restarts do not repeat work.
"""
from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timedelta, timezone

from . import backstop, webhooks

STARTUP_DELAY = timedelta(seconds=20)     # let the server finish starting before the first pass
STARTUP_MIN_GAP = timedelta(minutes=5)    # a store checked more recently than this is skipped at start


@contextmanager
def db(write: bool = False):
    from database import get_db
    with get_db(write=write) as conn:
        yield conn


def sweep_queue() -> None:
    try:
        webhooks.process_queue(db)
    except Exception as e:
        print(f"[PickDesk] queue sweep failed: {e}", flush=True)


def _log(results: list[dict]) -> None:
    for result in results:
        if result.get("error") or result.get("lines_changed"):
            print(f"[PickDesk] backstop {result}", flush=True)


def backstop_all() -> None:
    try:
        _log(backstop.run_all(db))
    except Exception as e:
        print(f"[PickDesk] backstop failed: {e}", flush=True)


def backstop_on_start() -> None:
    """One catch-up pass shortly after the server starts."""
    try:
        _log(backstop.run_all(db, min_gap=STARTUP_MIN_GAP))
    except Exception as e:
        print(f"[PickDesk] start-up backstop failed: {e}", flush=True)


def schedule(scheduler) -> None:
    """Add the jobs to the app's APScheduler."""
    scheduler.add_job(sweep_queue, "interval", seconds=60, id="pick_desk_queue", max_instances=1, coalesce=True, replace_existing=True)
    scheduler.add_job(backstop_all, "interval", minutes=15, id="pick_desk_backstop", max_instances=1, coalesce=True, replace_existing=True)
    scheduler.add_job(backstop_on_start, "date", run_date=datetime.now(timezone.utc) + STARTUP_DELAY, id="pick_desk_backstop_start",
                      max_instances=1, replace_existing=True, misfire_grace_time=120)
