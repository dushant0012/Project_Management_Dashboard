"""Where the scheduled background jobs run: in the web process, in a separate worker, or both.

Set BACKGROUND_JOBS in the environment:

  all     (default, today's behaviour)  one process serves pages AND runs every job.
  web     serve pages only. Runs just the small cache warmers the pages depend on.
  worker  run the scheduled jobs only (use with `python worker.py`); serves no pages.

Two kinds of startup work are separated:
  * "jobs"     - syncs and schedulers (Shopify, Freshdesk, Klaviyo, inventory, audits, ...).
                 They run in `all` and `worker`.
  * "warmers"  - in-process cache warm-ups and the 2-hourly cache reset. Web pages read the
                 caches they fill, so they stay with the web process: `all` and `web`.

Unknown values fall back to `all`, so a typo can never switch the jobs off silently.
"""
from __future__ import annotations

import asyncio
import os

VALID_MODES = ("all", "web", "worker")


def mode() -> str:
    value = os.environ.get("BACKGROUND_JOBS", "all").strip().lower()
    return value if value in VALID_MODES else "all"


def jobs_enabled() -> bool:
    return mode() in ("all", "worker")


def warmers_enabled() -> bool:
    return mode() in ("all", "web")


class NullTask:
    """Stands in for an asyncio task that was deliberately not started.

    The shutdown code calls .cancel() on these tasks, so it must exist and do nothing.
    """

    def cancel(self) -> bool:
        return False

    def cancelled(self) -> bool:
        return False

    def done(self) -> bool:
        return True

    def add_done_callback(self, _fn) -> None:
        return None


def _skip(coro, kind: str):
    # A coroutine that is never awaited raises a warning; close it cleanly.
    try:
        coro.close()
    except Exception:
        pass
    print(f"[BG] skipped {kind} (BACKGROUND_JOBS={mode()})")
    return NullTask()


def spawn_job(coro):
    """asyncio.create_task for a scheduled job: only runs where jobs are enabled."""
    if jobs_enabled():
        return asyncio.create_task(coro)
    return _skip(coro, "job")


def spawn_warmer(coro):
    """asyncio.create_task for a cache warmer: only runs where warmers are enabled."""
    if warmers_enabled():
        return asyncio.create_task(coro)
    return _skip(coro, "warmer")


def start_job(starter, name: str = "scheduler"):
    """Call a scheduler's start function only where jobs are enabled."""
    if jobs_enabled():
        return starter()
    print(f"[BG] skipped {name} (BACKGROUND_JOBS={mode()})")
    return None


def start_warmer_thread(thread) -> None:
    """Start a prepared threading.Thread only where warmers are enabled."""
    if warmers_enabled():
        thread.start()
    else:
        print(f"[BG] skipped warmer thread {getattr(thread, 'name', '')} (BACKGROUND_JOBS={mode()})")
