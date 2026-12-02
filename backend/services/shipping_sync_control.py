"""Page-scoped background imports with persistent user pause and cooperative stop."""
import contextvars
import json
import threading
import time
from datetime import datetime, timezone

from services import shipping_shopify
from database import get_db
from services.shipping_evidence import parse_time

_page = contextvars.ContextVar("shipping_import_page", default=None)
_jobs = {}
_lock = threading.RLock()


def sync_interval(page_id):
    with get_db() as conn:
        row = conn.execute("SELECT workspace_config FROM custom_pages WHERE id=?", (page_id,)).fetchone()
    try:
        config = json.loads(row[0] or "{}") if row else {}
        value = int(config.get("shipping_sync_interval_seconds", 60))
    except (ValueError, TypeError, AttributeError):
        return 60
    return value if value in {60, 3600, 21600, 86400} else 60


def scheduled_sync_due(page_id, prior=None):
    prior = state(page_id) if prior is None else prior
    if prior.get("paused"):
        return False
    last = parse_time(prior.get("completed_at") or prior.get("started_at"))
    interval = sync_interval(page_id)
    if prior.get("status") in {"failed", "running", "stopping"}:
        # An interrupted first import must not leave incomplete data waiting
        # a full daily interval after a server restart.
        interval = min(interval, 300)
    return last is None or (datetime.now(timezone.utc) - last).total_seconds() >= interval


class SyncStopped(BaseException):
    """Cancellation must bypass source-error handlers that retain cached facts."""


def state(page_id):
    return shipping_shopify.state("shipping-job:" + page_id)


def active(page_id):
    with _lock:
        job = _jobs.get(page_id)
        return bool(job and job[0].is_alive())


def checkpoint():
    page_id = _page.get()
    if page_id:
        with _lock:
            job = _jobs.get(page_id)
        if job and job[1].is_set():
            raise SyncStopped()


def wait(seconds):
    page_id = _page.get()
    with _lock:
        job = _jobs.get(page_id)
    if job:
        if job[1].wait(seconds):
            raise SyncStopped()
    else:
        time.sleep(seconds)


def progress(phase):
    page_id = _page.get()
    if page_id:
        current = state(page_id)
        shipping_shopify.save_state("shipping-job:" + page_id, {**current, "phase": phase, "updated_at": datetime.now(timezone.utc).isoformat()})


def stop(page_id):
    shipping_shopify.ensure_schema()
    with _lock:
        current = state(page_id)
        running = active(page_id)
        shipping_shopify.save_state("shipping-job:" + page_id, {**current, "paused": True, "status": "stopping" if running else "paused", "phase": "Stopping after the current request" if running else "Stopped; fetched data kept"})
        job = _jobs.get(page_id)
        if job:
            job[1].set()


def start(page_id, *, resume=False, search="", force_tracking=False, scheduled=False):
    from services.custom_page_shipping import sync_page, ensure_schema
    ensure_schema()
    with _lock:
        if active(page_id):
            return False
        prior = state(page_id)
        if prior.get("paused") and not resume:
            return False
        if scheduled and not scheduled_sync_due(page_id, prior):
            return False
        shipping_shopify.save_state("shipping-job:" + page_id, {**prior, "paused": False, "status": "running", "phase": "Fetching ShipStation orders", "error": "", "completed_at": "", "started_at": datetime.now(timezone.utc).isoformat()})
        event = threading.Event()

        def run():
            token = _page.set(page_id)
            try:
                result = sync_page(page_id, search=search, force_tracking=force_tracking)
                checkpoint()
                current = state(page_id)
                shipping_shopify.save_state("shipping-job:" + page_id, {**current, "status": "idle", "completed_at": datetime.now(timezone.utc).isoformat(), "phase": "Import pass complete" if result.get("status") == "success" else "Another import is running"})
            except SyncStopped:
                current = state(page_id)
                shipping_shopify.save_state("shipping-job:" + page_id, {**current, "paused": True, "status": "paused", "phase": "Stopped; fetched data kept"})
            except Exception as exc:
                current = state(page_id)
                shipping_shopify.save_state("shipping-job:" + page_id, {**current, "status": "failed", "phase": "Import interrupted; fetched data kept", "error": str(exc)[:600]})
            finally:
                _page.reset(token)

        thread = threading.Thread(target=run, name="shipping-import-" + page_id, daemon=True)
        _jobs[page_id] = (thread, event)
        thread.start()
        return True
