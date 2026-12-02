"""
Background poller — pulls new rows from the Content - Work Google Sheet into
content_data on a timer, then auto-queues AI reviews for any Changed/Posted
rows that don't yet have a completed review.

Started from the FastAPI lifespan; cancelled on shutdown. Polls every
CONTENT_SYNC_INTERVAL seconds (default 300). Service-account auth comes from
GOOGLE_SERVICE_ACCOUNT_JSON / GOOGLE_SHEETS_TOKEN_JSON via services.sheets.
"""
from __future__ import annotations

import asyncio
import traceback
from datetime import datetime

from config import settings
from database import background_sync_context


_task: asyncio.Task | None = None
_lock = asyncio.Lock()


def _sync_content_from_sheet_locked() -> dict:
    """Run the blocking sheet import under the shared background DB lock."""
    from services.content_import import sync_content_from_sheet

    with background_sync_context():
        return sync_content_from_sheet(
            settings.CONTENT_SHEET_ID,
            settings.CONTENT_SHEET_TAB,
        )


async def _run_one_sync() -> None:
    """One sync iteration — pull sheet, UPSERT, queue reviews. Idempotent."""
    if _lock.locked():
        print("[ContentSync] previous sync still running - skipping this tick")
        return

    async with _lock:
        try:
            loop = asyncio.get_event_loop()

            # Sheet read + SQLite writes are blocking — push to threadpool so
            # the event loop stays responsive.
            result = await loop.run_in_executor(None, _sync_content_from_sheet_locked)
            auto_queued = result.pop("auto_queued", [])

            # Only log when something actually changed — avoids spamming the
            # console on every tick when the sheet is idle.
            if (
                result.get("imported", 0) > 0
                or result.get("updated", 0) > 0
                or auto_queued
            ):
                print(
                    f"[ContentSync] {datetime.now().isoformat(timespec='seconds')} "
                    f"-> imported={result.get('imported', 0)} "
                    f"updated={result.get('updated', 0)} "
                    f"queued_reviews={len(auto_queued)} "
                    f"skipped_docs={result.get('skipped_docs', 0)}"
                )
                # Date-of-content breakdown — tells us "what dates' content
                # is being reviewed", not when the review ran.
                if auto_queued:
                    from collections import Counter
                    by_date = Counter(item.get("date") or "(no date)" for item in auto_queued)
                    summary = ", ".join(f"{d}={n}" for d, n in sorted(by_date.items(), reverse=True))
                    print(f"[ContentSync]   queued by content date: {summary}")

            # Queue AI reviews for newly Changed/Posted rows. queue_review()
            # submits to the dedicated review executor (max 5 threads) so this
            # never starves the FastAPI threadpool used by the dashboard.
            if auto_queued:
                from services.ai_review import queue_review, _mark_pending
                for item in auto_queued:
                    cid = item["id"]
                    _mark_pending(cid)
                    queue_review(cid)
        except Exception:
            # Never let an exception kill the loop. Log + continue on next tick.
            print("[ContentSync] sync iteration failed:")
            traceback.print_exc()


async def _scheduler_loop() -> None:
    interval = max(60, settings.CONTENT_SYNC_INTERVAL)
    print(f"[ContentSync] poller started - every {interval}s")
    # Brief delay so app finishes starting + first request gets fast handling.
    await asyncio.sleep(15)
    while True:
        await _run_one_sync()
        await asyncio.sleep(interval)


def start_content_sync_scheduler() -> None:
    """Kick off the background poller. Safe to call once on app startup."""
    global _task
    if _task is not None:
        return
    if not settings.CONTENT_SHEET_ID or not settings.CONTENT_SHEET_TAB:
        print("[ContentSync] CONTENT_SHEET_ID/TAB not configured - poller NOT started")
        return
    _task = asyncio.create_task(_scheduler_loop())


def stop_content_sync_scheduler() -> None:
    """Cancel the background poller. Called from FastAPI lifespan shutdown."""
    global _task
    if _task is not None:
        _task.cancel()
        _task = None
