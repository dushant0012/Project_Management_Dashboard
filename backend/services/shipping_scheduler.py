"""Refresh Shipping without requiring a visible browser tab."""
import logging
import threading

from database import get_db

_stop = threading.Event()
_thread = None
_log = logging.getLogger(__name__)


def _run():
    if _stop.wait(15):
        return
    while not _stop.is_set():
        try:
            from services.custom_page_shipping import shipstation_configured, ensure_schema
            from services.shipping_sync_control import start
            if shipstation_configured():
                with get_db() as c:
                    pages = c.execute("SELECT id FROM custom_pages WHERE data_source_id='shipping' OR (data_source_id IS NULL AND template_type='shipping')").fetchall()
                for row in pages:
                    if _stop.is_set():
                        break
                    try:
                        ensure_schema()
                        start(row["id"], scheduled=True)
                    except Exception:
                        # The per-page persisted sync warning is shown in the UI.
                        _log.warning("Shipping background refresh failed for page %s", row["id"])
        except Exception:
            _log.warning("Shipping background refresh could not enumerate pages")
        if _stop.wait(60):
            return


def start_shipping_scheduler():
    global _thread
    if _thread and _thread.is_alive():
        return
    _stop.clear()
    _thread = threading.Thread(target=_run, name="shipping-refresh", daemon=True)
    _thread.start()


def stop_shipping_scheduler():
    _stop.set()
