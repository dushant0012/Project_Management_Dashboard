"""Nightly Listing Queue sync registration."""

from config import settings
from services.viktor.listing_queue.sync import (
    ListingQueueSyncInProgress,
    _schedule_parts,
    auto_sync_enabled,
    run_listing_queue_sync,
)


def _scheduled_sync() -> None:
    if not auto_sync_enabled():
        return
    try:
        result = run_listing_queue_sync("auto")
        print(
            "[ViktorListingQueue] nightly sync complete: "
            f"{result['total_rows']} rows, {result['inserted']} new, {result['updated']} updated"
        )
    except ListingQueueSyncInProgress:
        print("[ViktorListingQueue] nightly sync skipped because another sync is running")
    except Exception as exc:
        print(f"[ViktorListingQueue] nightly sync failed: {exc}")


def register_listing_queue_scheduler(scheduler) -> None:
    if not settings.VICTOR_LISTING_QUEUE:
        print("[ViktorListingQueue] sheet URL not configured - nightly sync not scheduled")
        return
    from apscheduler.triggers.cron import CronTrigger

    hour, minute, zone = _schedule_parts()
    scheduler.add_job(
        _scheduled_sync,
        CronTrigger(hour=hour, minute=minute, timezone=zone),
        id="viktor_listing_queue_nightly_sync",
        replace_existing=True,
        max_instances=1,
        coalesce=True,
        misfire_grace_time=3600,
    )
    print(
        "[ViktorListingQueue] nightly sync scheduled at "
        f"{hour:02d}:{minute:02d} {settings.VICTOR_LISTING_QUEUE_SYNC_TIMEZONE}"
    )
