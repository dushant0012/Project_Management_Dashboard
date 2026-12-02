"""Read-only evidence for the sources consumed by the Products workspace.

Saved rows prove data availability, not current third-party API connectivity.
Opening diagnostics must never trigger a catalog sync or an external API call.
"""
import sqlite3
import logging
from datetime import datetime, timezone
from pathlib import Path
from time import monotonic
from urllib.parse import urlparse

from services.dashboard_visibility import visible_sql_for

logger = logging.getLogger(__name__)


def inspect_product_connections(data_path: str, app_path: str, product_path) -> dict:
    checked_at = datetime.now(timezone.utc).isoformat()
    sources = []

    def source(key, name, used_in, message, query, conn):
        started = monotonic()
        result = {"id": key, "name": name, "used_in": used_in, "message": message,
                  "status": "unavailable", "record_count": None, "last_saved_at": None}
        try:
            if conn is None:
                raise sqlite3.OperationalError("Database unavailable")
            row = conn.execute(query).fetchone()
            result.update(record_count=int(row[0] or 0), last_saved_at=row[1],
                          status="saved_data" if row[0] else "no_data")
        except sqlite3.Error as exc:
            logger.warning("Products source evidence unavailable (%s): %s", key, exc)
            result["message"] += (" The evidence check timed out; try refreshing."
                                  if "interrupted" in str(exc).lower()
                                  else " Saved evidence could not be read; the database or required table may be unavailable.")
        sources.append(result)
        logger.debug("Products evidence %s: %.3fs", key, monotonic() - started)
        return result

    data = app = None
    try:
        # mode=ro prevents diagnostics from creating a missing database.
        data = sqlite3.connect(Path(data_path).resolve().as_uri() + "?mode=ro", uri=True, timeout=3)
        data.execute("PRAGMA query_only=ON")
        data.execute("PRAGMA busy_timeout=3000")
        # Bound work even when a deployed database lacks an expected index.
        deadline = monotonic() + 8
        data.set_progress_handler(lambda: int(monotonic() > deadline), 10000)
        visible = visible_sql_for(data)
        source("database", "Product catalog", ["All", "Price", "Sync", "Google Custom Labels", "Product details"],
               "Products reads these visible styles from data.db. This check reads the catalog itself.",
               f"SELECT COUNT(*), NULL FROM dashboard WHERE {visible}", data)
    except sqlite3.Error:
        visible = "0=1"
        source("database", "Product catalog", ["All", "Price", "Sync", "Google Custom Labels", "Product details"],
               "Products needs the saved catalog to list styles.", "", None)

    try:
        app = sqlite3.connect(Path(app_path).resolve().as_uri() + "?mode=ro", uri=True, timeout=3)
        app.execute("PRAGMA query_only=ON")
        app.execute("PRAGMA busy_timeout=3000")
        app_deadline = monotonic() + 8
        app.set_progress_handler(lambda: int(monotonic() > app_deadline), 10000)
        # Attach read-only so joins count only records matching the Products catalog.
        app.execute("ATTACH DATABASE ? AS catalog", (Path(data_path).resolve().as_uri() + "?mode=ro",))
        app.create_function("product_path", 1, product_path, deterministic=True)
        app.create_function("analytics_path", 1, lambda value: urlparse(str(value or "")).path.rstrip("/"), deterministic=True)
    except sqlite3.Error:
        if app:
            app.close()
        app = None

    try:
        for store, label in (("tdo", "TDO"), ("wdo", "WDO"), ("kos", "KOS"), ("im", "IM"), ("faire", "Faire"), ("faire_im", "Faire IM")):
            # Same product keys used by _store_variant_stats in the Products API.
            key = f"'{store}:' || style" if store.startswith("faire") else f"CAST({store}_product_id AS TEXT)"
            source(store, f"{label} product data", ["Price", "Sync", "Stock", "Product variants"],
                   "Saved variant records matched to visible Products styles. A saved record does not verify the live API or write access.",
                   f"""WITH product_keys AS (
                       SELECT DISTINCT {key} AS product_key FROM catalog.dashboard WHERE {visible}
                   ) SELECT COUNT(*), MAX(v.updated_at) FROM product_keys k
                   JOIN product_variants v ON v.product_id=k.product_key AND LOWER(v.store_name)='{store}'""", app)

        source("ga4", "Google Analytics 4", ["Views", "Conversion rate", "Pageview charts"],
               "Saved daily analytics matched to product URLs. Main-table views also come from catalog snapshots; charts request GA4 on demand. Live access is not checked here.",
               f"""WITH links AS (
                   SELECT tdo_store_link AS url FROM catalog.dashboard WHERE {visible}
                   UNION SELECT wdo_store_link FROM catalog.dashboard WHERE {visible}
                   UNION SELECT kos_store_link FROM catalog.dashboard WHERE {visible}
                   UNION SELECT im_store_link FROM catalog.dashboard WHERE {visible}
               ), urls AS (SELECT url FROM links UNION SELECT analytics_path(url) FROM links)
               SELECT COUNT(*), MAX(a.cached_at) FROM urls u JOIN analytics_cache a ON a.url=u.url
               WHERE COALESCE(u.url, '') != ''""", app)
        redo = source("redo", "Redo returns", ["Product return charts", "Return details"],
                     "Redo charts call the API on demand. Saved return records do not verify that live request; table return totals also use catalog snapshots.",
                     f"""SELECT COUNT(*), MAX(r.synced_at) FROM redo_return_items r WHERE EXISTS (
                         SELECT 1 FROM catalog.dashboard d WHERE ({visible}) AND UPPER(TRIM(d.style))=UPPER(TRIM(r.style)))""", app)
        # Never promote the live Redo chart connection based on an unrelated saved sync.
        redo["status"] = "not_verified" if redo["status"] == "saved_data" else redo["status"]
        source("gmc", "Google Merchant Center", ["Google Custom Labels", "Approval", "GMC product details"],
               "Active Merchant Center snapshot matched to Products. Approval reads saved snapshots, not a live Google request.",
               f"""SELECT COUNT(*), MAX(p.synced_at) FROM gmc_product_snapshots p
                   WHERE EXISTS (SELECT 1 FROM gmc_sync_state s WHERE s.active_run=p.run_id AND s.merchant_id=p.merchant_id)
                   AND EXISTS (SELECT 1 FROM catalog.dashboard d WHERE ({visible}) AND CAST(d.tdo_product_id AS TEXT)=p.product_id)""", app)
        source("semrush", "Semrush CSV import", ["Volume", "Position"],
               "Imported URL metrics matched to visible Products. This source is a CSV import, not a live Semrush API connection.",
               f"""WITH paths AS (SELECT DISTINCT product_path(COALESCE(NULLIF(tdo_store_link, ''),
                   NULLIF(wdo_store_link, ''), NULLIF(kos_store_link, ''), im_store_link)) AS path
                   FROM catalog.dashboard WHERE {visible})
               SELECT COUNT(*), MAX(m.synced_at) FROM paths p JOIN product_semrush_metrics m ON m.path=p.path
               WHERE p.path != ''""", app)
        source("reviews", "Product reviews", ["Total Reviews", "Avg Rating", "Product details"],
               "Saved review summaries matched to Products styles.",
               f"""WITH styles AS (SELECT DISTINCT UPPER(TRIM(style)) AS style FROM catalog.dashboard WHERE {visible})
               SELECT COUNT(*), MAX(r.synced_at) FROM styles s JOIN product_review_summary r ON r.style=s.style""", app)
        source("app_database", "Product workspace storage", ["Notes", "Cost", "Internal tags", "Saved edits"],
               "Products also uses app.db for workspace data. This confirms database readability; it does not test edits.",
               "SELECT COUNT(*), NULL FROM sqlite_master WHERE type='table'", app)
    finally:
        if data:
            data.close()
        if app:
            app.close()
    return {"checked_at": checked_at, "status_basis": "saved_data", "sources": sources}
