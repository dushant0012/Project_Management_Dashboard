"""
Background poller — syncs Freshdesk tickets/agents on a timer.

Started from the FastAPI lifespan; cancelled on shutdown. Polls every
FRESHDESK_SYNC_INTERVAL seconds (default 3600 = 1h).

Each sync:
1. Pulls new/updated tickets and agents from Freshdesk
2. Purges tickets older than FRESHDESK_RETENTION_DAYS
3. Invalidates Redis cache (TTL aligned with sync interval)
"""
from __future__ import annotations

import asyncio
import traceback
from datetime import datetime

from config import settings


_task: asyncio.Task | None = None
_lock = asyncio.Lock()


async def _run_one_sync() -> None:
    """One sync iteration — pull Freshdesk data, purge old, invalidate cache. Idempotent."""
    if _lock.locked():
        print("[FreshdeskSync] previous sync still running — skipping this tick")
        return

    async with _lock:
        try:
            loop = asyncio.get_event_loop()

            # Freshdesk API calls are blocking — push to threadpool
            from services.freshdesk_service import sync_all
            result = await loop.run_in_executor(None, sync_all)

            print(
                f"[FreshdeskSync] {datetime.now().isoformat(timespec='seconds')} "
                f"→ agents={result.get('agents_imported', 0)} "
                f"tickets={result.get('tickets_imported', 0)} "
                f"csat={result.get('csat_ratings_imported', 0)} "
                f"purged={result.get('tickets_purged', 0)}"
            )
        except Exception:
            # Never let an exception kill the loop. Log + continue on next tick.
            print("[FreshdeskSync] ⚠ sync iteration failed:")
            traceback.print_exc()


async def _scheduler_loop() -> None:
    interval = max(60, settings.FRESHDESK_SYNC_INTERVAL)
    print(f"[FreshdeskSync] poller started — every {interval}s ({interval//60} min)")
    # Brief delay so app finishes starting
    await asyncio.sleep(30)
    while True:
        await _run_one_sync()
        await asyncio.sleep(interval)


def start_freshdesk_sync_scheduler() -> None:
    """Kick off the background poller. Safe to call once on app startup."""
    global _task
    if _task is not None:
        return
    if not settings.FRESHDESK_DOMAIN or not settings.FRESHDESK_API_KEY:
        print("[FreshdeskSync] FRESHDESK_DOMAIN/API_KEY not configured — poller NOT started")
        return
    _task = asyncio.create_task(_scheduler_loop())


def stop_freshdesk_sync_scheduler() -> None:
    """Cancel the background poller. Called from FastAPI lifespan shutdown."""
    global _task
    if _task is not None:
        _task.cancel()
        _task = None
