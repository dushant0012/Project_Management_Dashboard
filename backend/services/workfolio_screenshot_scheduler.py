"""Near-real-time Workfolio discovery with an independent Viktor worker."""

from __future__ import annotations

import asyncio
import traceback

from config import settings
from services.workfolio_screenshots import (
    discover_new_screenshots,
    get_monitoring_state,
    monitoring_enabled,
    process_pending,
)

_poll_task: asyncio.Task | None = None
_worker_task: asyncio.Task | None = None
_wake_worker = asyncio.Event()


async def _poll_loop() -> None:
    interval = max(60, settings.WORKFOLIO_SCREENSHOT_INTERVAL)
    print(f"[WorkfolioScreenshots] Workfolio poller started — every {interval}s")
    await asyncio.sleep(30)
    while True:
        if settings.VIKTOR_API_KEY and monitoring_enabled():
            try:
                result = await asyncio.to_thread(discover_new_screenshots)
                print(
                    "[WorkfolioScreenshots] "
                    f"discovered={result['discovered']} discovery_errors={result.get('errors', 0)}"
                )
            except Exception:
                print("[WorkfolioScreenshots] discovery failed:")
                traceback.print_exc()
            _wake_worker.set()
        await asyncio.sleep(interval)


async def _worker_loop() -> None:
    while True:
        await _wake_worker.wait()
        _wake_worker.clear()
        if not settings.VIKTOR_API_KEY:
            continue
        while monitoring_enabled():
            try:
                result = await asyncio.to_thread(process_pending)
                print(
                    "[WorkfolioScreenshots] "
                    f"analyzed={result['analyzed']} failed={result['failed']} "
                    f"pending={result.get('pending', False)}"
                )
            except Exception:
                print("[WorkfolioScreenshots] Viktor processing failed:")
                traceback.print_exc()
                break
            if result.get("daily_limited") or not result.get("pending"):
                break
            delay = result.get("retry_after") or (
                60 / max(1, settings.WORKFOLIO_VIKTOR_REQUESTS_PER_MINUTE)
            )
            await asyncio.sleep(max(1, delay))


def start_workfolio_screenshot_scheduler() -> None:
    global _poll_task, _worker_task
    if _poll_task is not None:
        return
    state = get_monitoring_state()
    status = f"on since {state['activated_at']}" if state["enabled"] else "off"
    print(f"[WorkfolioScreenshots] global monitoring is {status}")
    _poll_task = asyncio.create_task(_poll_loop())
    _worker_task = asyncio.create_task(_worker_loop())
    _wake_worker.set()


def stop_workfolio_screenshot_scheduler() -> None:
    global _poll_task, _worker_task
    for task in (_poll_task, _worker_task):
        if task is not None:
            task.cancel()
    _poll_task = None
    _worker_task = None
    _wake_worker.clear()
