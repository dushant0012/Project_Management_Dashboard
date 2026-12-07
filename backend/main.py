import os
"""
TDO Ops Dashboard Ã¢â‚¬â€ FastAPI backend.
Python 3.13+ required.
"""
import sys
import asyncio
import threading
import traceback
assert sys.version_info >= (3, 12), "Python 3.13+ is required"

from contextlib import asynccontextmanager
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pathlib import Path

from config import settings
from database import init_db, sync_env_tokens_to_db
from background_mode import mode as _bg_mode, spawn_job, spawn_warmer, start_job, start_warmer_thread


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup
    print(f"[BG] BACKGROUND_JOBS={_bg_mode()} (all = pages + jobs, web = pages only, worker = jobs only)")
    # Ã¢â€â‚¬Ã¢â€â‚¬ Increase thread pool so sync route handlers aren't starved by
    # background sync threads (Freshdesk, OOS, Klaviyo, etc.) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    import asyncio as _asyncio
    import concurrent.futures as _cf
    loop = _asyncio.get_event_loop()
    loop.set_default_executor(_cf.ThreadPoolExecutor(max_workers=100))
    print("[TDO] Thread pool set to 100 workers")
    # The executor above only serves asyncio.to_thread / run_in_executor.
    # FastAPI runs plain `def` route handlers and dependencies on AnyIO's own
    # limiter, which defaults to 40 threads no matter what the executor is set
    # to. Most handlers are sync and do SQLite work, so this is the limit that
    # decides how many requests can be in flight.
    try:
        import anyio.to_thread as _anyio_threads
        _anyio_threads.current_default_thread_limiter().total_tokens = 80
        print("[TDO] Request handler thread limit set to 80")
    except Exception as _limit_exc:
        print(f"[TDO] Could not raise request handler thread limit: {_limit_exc}")

    print("[TDO] Initializing database...")
    init_db()
    from database import start_db_maintenance
    start_db_maintenance()
    from database import get_db as _workspace_db, background_sync_context as _workspace_lock
    from services.sop_oos_workspace import ensure_schema as ensure_oos_workspace
    from services.marketplace_workspace import ensure_schema as ensure_marketplace_workspace
    try:  # a failure here must not stop every other dashboard from starting
        with _workspace_lock():
            with _workspace_db(write=True) as workspace_db:
                ensure_oos_workspace(workspace_db)
                ensure_marketplace_workspace(workspace_db)
    except Exception as e:
        print(f"[TDO] OOS/Marketplace workspace schema init failed: {e}")
    try:  # Pick Desk tables; adds tables only, and must not stop other dashboards
        from services.pick_desk.schema import ensure_pick_desk_schema
        with _workspace_lock():
            with _workspace_db(write=True) as pick_desk_db:
                ensure_pick_desk_schema(pick_desk_db)
    except Exception as e:
        print(f"[TDO] Pick Desk schema init failed: {e}")
    from services.dashboard_menu import ensure_dashboard_menu_schema
    ensure_dashboard_menu_schema()
    from services.dashboard_features import ensure_dashboard_feature_schema
    ensure_dashboard_feature_schema()
    from services.access_updates import ensure_access_updates_schema
    ensure_access_updates_schema()
    from routes.audit_dashboard import ensure_audit_schema
    ensure_audit_schema()
    from services.customer_master_service import _ensure_table as _cm_table
    try:
        _cm_table()
    except Exception as e:
        print(f"[TDO] Customer master schema init failed: {e}")
    from services.customer_reach_outs import ensure_schema as ensure_reach_out_schema
    ensure_reach_out_schema()
    from services.customer_master_service import start_auto_sync as _cm_auto_sync
    _cm_auto_sync()  # W List: sync every CUSTOMER_MASTER_AUTO_SYNC_HOURS (default 12)
    from services.customer_master_service import warm_phone_index as _cm_phone_index
    _cm_phone_index()  # W List phone search index, built off the request path
    sync_env_tokens_to_db()

    # ── One-time cleanup: remove Abhishek Pant account ──────────────────────
    try:
        from database import get_db as _get_db, get_user_db as _get_user_db
        _TARGET_EMAIL = "aiintern.webvory@gmail.com"
        with _get_user_db() as _uconn:
            _user = _uconn.execute(
                "SELECT id, name FROM users_data WHERE email = ?", (_TARGET_EMAIL,)
            ).fetchone()
            if _user:
                _uid = _user["id"]
                _uconn.execute("DELETE FROM users_data WHERE id = ?", (_uid,))
                print(f"[TDO] Startup cleanup: deleted user '{_user['name']}' (id={_uid}, email={_TARGET_EMAIL}) from hitl.db")
            else:
                print(f"[TDO] Startup cleanup: user '{_TARGET_EMAIL}' not found in hitl.db — skipping")
        # Also clean up visibility_rules from app.db if user was found
        if _user:
            with _get_db() as _conn:
                _conn.execute("DELETE FROM visibility_rules WHERE user_id = ?", (_uid,))
                print(f"[TDO] Startup cleanup: removed visibility_rules for user id={_uid}")
    except Exception as _ce:
        print(f"[TDO] Startup cleanup failed: {_ce}")
    # ── End one-time cleanup ─────────────────────────────────────────────────
    
    print("[TDO] Checking performance snapshots backfill...")
    try:
        from database import get_db
        with get_db() as conn:
            cnt = conn.execute("SELECT COUNT(*) as c FROM performance_snapshots").fetchone()["c"]
        if cnt == 0:
            print("[TDO] Backfilling initial performance snapshots...")
            from routes.admin import _performance_summary_rows
            from datetime import datetime
            rows = _performance_summary_rows()
            today_str = datetime.utcnow().strftime("%b %d")
            with get_db() as conn:
                for row in rows:
                    conn.execute(
                        "INSERT INTO performance_snapshots (user_id, snapshot_date, activity_score) VALUES (?, ?, ?)",
                        (row["user_id"], today_str, row["activity_score"])
                    )
            print("[TDO] Initial performance snapshots backfill complete.")
    except Exception as e:
        print(f"[TDO] Failed to backfill performance snapshots: {e}")

    print("[TDO] Creating uploads directory...")
    Path(__file__).parent.joinpath("uploads", "work_orders").mkdir(parents=True, exist_ok=True)
    Path(__file__).parent.joinpath("uploads", "tasks").mkdir(parents=True, exist_ok=True)
    try:
        from services.viktor.vendor_coverage import ensure_vendor_coverage_schema
        ensure_vendor_coverage_schema()
        print("[TDO] Viktor Vendor Coverage schema ready [OK]")
    except Exception as e:
        print(f"[TDO] Viktor Vendor Coverage schema init failed: {e}")

    print("[TDO] Initialising task tracker schema...")
    try:
        from services.task_tracker_schema import init_task_tracker
        init_task_tracker()
        print("[TDO] Task tracker schema ready [OK]")
    except Exception as e:
        print(f"[TDO] Task tracker schema init failed: {e}")

    print("[TDO] Initialising StyleHub tagging schema...")
    try:
        from services.stylehub_tags_service import init_stylehub_tags_schema
        init_stylehub_tags_schema()
        from services.stylehub_assets_service import init_stylehub_assets_schema
        init_stylehub_assets_schema()
        from services.canva_service import init_canva_schema
        init_canva_schema()
        from services.canva_placement_schema import init_canva_placement_schema
        init_canva_placement_schema()
        print("[TDO] StyleHub and Canva schemas ready [OK]")
    except Exception as e:
        print(f"[TDO] StyleHub tagging schema init failed: {e}")

    # Ã¢â€â‚¬Ã¢â€â‚¬ Redis Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    print("[TDO] Connecting to Redis...")
    try:
        from redis_cache import init_redis
        init_redis()
        print("[TDO] Redis connected [OK]")
    except Exception as e:
        print(f"[TDO] Redis not available ({e}) - running without cache")

    redis_flush_task = None
    async def _redis_flush_loop():
        await _asyncio.sleep(2 * 3600)
        while True:
            try:
                from redis_cache import cache_flushdb
                flushed = await _asyncio.to_thread(cache_flushdb)
                if flushed:
                    print("[Redis] Scheduled FLUSHDB complete (2-hour cache reset)")
                else:
                    print("[Redis] Scheduled cache reset cleared in-memory fallback; Redis not connected")
            except Exception as _e:
                print(f"[Redis] Scheduled FLUSHDB failed: {_e}")
            await _asyncio.sleep(2 * 3600)

    redis_flush_task = spawn_warmer(_redis_flush_loop())
    print("[Redis] Scheduled FLUSHDB every 2 hours")
    # Ã¢â€â‚¬Ã¢â€â‚¬ Shopify inventory cache warm (OOS + zero-traffic product lists) Ã¢â€â‚¬Ã¢â€â‚¬
    # Runs 60s after startup in a background thread so it doesn't block
    # server readiness. Takes ~7 min to complete (Shopify REST rate limit).
    # Refreshes every hour via the scheduled warm below.
    import asyncio as _asyncio

    async def _shopify_cache_warm_loop():
        await _asyncio.sleep(60)   # wait for server to be fully ready
        while True:
            try:
                from database import background_sync_context
                with background_sync_context():
                    from services.seo.organic_audit_service import _warm_shopify_caches_async
                    print("[TDO] Shopify inventory cache warm starting...")
                    _warm_shopify_caches_async()
            except Exception as _e:
                print(f"[TDO] Shopify cache warm failed: {_e}")
            await _asyncio.sleep(3600)   # repeat every hour

    spawn_warmer(_shopify_cache_warm_loop())
    print("[TDO] Shopify inventory cache warm scheduled (60s delay, then hourly)")

    # ── Auto-sync Push History to Google Sheet every 2 hours ──
    async def _auto_push_history_sheet_sync_loop():
        await _asyncio.sleep(15)
        while True:
            try:
                def _run_push_history_sync():
                    from database import background_sync_context
                    with background_sync_context():
                        from routes.products import auto_sync_push_history_to_sheet_internal
                        return auto_sync_push_history_to_sheet_internal()

                res = await _asyncio.to_thread(_run_push_history_sync)
                print(f"[PushHistory Sheet AutoSync] {res.get('message')}")
            except Exception as _e:
                print(f"[PushHistory Sheet AutoSync] Error: {_e}")
            await _asyncio.sleep(2 * 3600)

    spawn_job(_auto_push_history_sheet_sync_loop())

    # ── Audit: pull the connected Google Sheet into app.db every 4 hours ──
    async def _audit_sheet_sync_loop():
        await _asyncio.sleep(90)
        while True:
            try:
                def _run_audit_sync():
                    from database import background_sync_context
                    with background_sync_context():
                        from routes.audit_dashboard import TEMPLATE_KEY, run_sync
                        return run_sync(TEMPLATE_KEY, "Auto sync")
                res = await _asyncio.to_thread(_run_audit_sync)
                print(f"[Audit Sheet AutoSync] {res['last_run']}")
            except Exception as _e:
                print(f"[Audit Sheet AutoSync] Skipped: {_e}")
            await _asyncio.sleep(4 * 3600)

    spawn_job(_audit_sheet_sync_loop())
    print("[TDO] Auto Push History Google Sheet Sync scheduled (every 2 hours)")

    async def _product_semrush_csv_startup_import():
        await _asyncio.sleep(5)
        try:
            from database import background_sync_context
            from services.collection_sync import sync_collection_semrush_metrics
            from services.product_semrush_import import sync_product_semrush_csv
            with background_sync_context():
                result = await _asyncio.to_thread(sync_product_semrush_csv)
                collection_result = None
                if not result.get("skipped"):
                    collection_result = await _asyncio.to_thread(sync_collection_semrush_metrics, "tdo")
            if result.get("skipped"):
                print(f"[ProductSemrush] Startup CSV import skipped: {result}")
            else:
                print(f"[ProductSemrush] Startup CSV import OK: {result}")
                print(f"[CollectionSemrush] Startup CSV sync OK: {collection_result}")
        except Exception as e:
            print(f"[ProductSemrush] Startup CSV import failed: {e}")

    spawn_job(_product_semrush_csv_startup_import())
    print(f"[ProductSemrush] Startup CSV import scheduled from {settings.SEMRUSH_PRODUCT_CSV_PATH}")
    # Ã¢â€â‚¬Ã¢â€â‚¬ Freshdesk auto-sync (every FRESHDESK_SYNC_INTERVAL seconds) Ã¢â€â‚¬Ã¢â€â‚¬
    import asyncio
    freshdesk_task = None
    if settings.FRESHDESK_DOMAIN and settings.FRESHDESK_API_KEY:
        async def _freshdesk_loop():
            from services import freshdesk_service
            # Initial sync 10s after startup so the app is responsive first.
            await asyncio.sleep(10)
            while True:
                try:
                    print("[Freshdesk] Auto-sync startingÃ¢â‚¬Â¦")
                    from database import background_sync_context
                    with background_sync_context():
                        result = await asyncio.to_thread(freshdesk_service.sync_all)
                    print(f"[Freshdesk] Auto-sync [OK] {result}")
                except Exception as e:
                    print(f"[Freshdesk] Auto-sync failed: {e}")
                await asyncio.sleep(settings.FRESHDESK_SYNC_INTERVAL)
        freshdesk_task = spawn_job(_freshdesk_loop())
        print(f"[TDO] Freshdesk auto-sync scheduled every {settings.FRESHDESK_SYNC_INTERVAL}s")
    else:
        print("[TDO] Freshdesk auto-sync disabled (FRESHDESK_DOMAIN/API_KEY not set)")

    try:
        from services.workfolio_screenshot_scheduler import start_workfolio_screenshot_scheduler
        start_job(start_workfolio_screenshot_scheduler, 'workfolio screenshot scheduler')
        print(
            "[TDO] Workfolio screenshot monitoring scheduled "
            f"(poll={settings.WORKFOLIO_SCREENSHOT_INTERVAL}s, "
            f"Viktor={settings.WORKFOLIO_VIKTOR_REQUESTS_PER_MINUTE}/min)"
        )
    except Exception as _e:
        print(f"[WorkfolioScreenshots] scheduler failed to start: {_e}")
    
    # Ã¢â€â‚¬Ã¢â€â‚¬ Deadline reminder scheduler (APScheduler) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    try:
        from apscheduler.schedulers.background import BackgroundScheduler
        from apscheduler.triggers.cron import CronTrigger
        from datetime import datetime, timedelta
        from database import get_db
        
        def send_deadline_reminders():
            """Send notifications for tasks due within 24 hours."""
            try:
                now = datetime.utcnow()
                tomorrow = now + timedelta(hours=24)
                
                with get_db() as conn:
                    # Find all tasks with deadline between now and tomorrow, not completed, not archived
                    tasks = conn.execute("""
                        SELECT w.sqlid, w.display_id, w.title FROM work_orders w
                        WHERE w.deadline >= datetime(?) AND w.deadline < datetime(?)
                        AND w.status != 'completed' AND w.is_archived = 0
                    """, (now.isoformat(), tomorrow.isoformat())).fetchall()
                    
                    for task in tasks:
                        # Get all assignees
                        assignees = conn.execute(
                            "SELECT user_id FROM work_order_assignees WHERE work_order_id = ?",
                            (task["sqlid"],)
                        ).fetchall()
                        
                        for assignee in assignees:
                            conn.execute("""
                                INSERT INTO notifications (user_id, work_order_id, type, message, created_at)
                                VALUES (?, ?, 'deadline_reminder', ?, datetime('now'))
                            """, (assignee["user_id"], task["sqlid"], f"{task['display_id']} is due in less than 24 hours"))
                    
                    print(f"[DeadlineReminder] Sent {len(tasks)} deadline reminders")
            except Exception as e:
                print(f"[DeadlineReminder] Error: {e}")
        def take_weekly_performance_snapshots():
            """Snapshot user performance scores for trend tracking."""
            try:
                from routes.admin import _performance_summary_rows
                from datetime import datetime
                today_str = datetime.utcnow().strftime("%b %d")
                rows = _performance_summary_rows()
                with get_db() as conn:
                    for row in rows:
                        conn.execute(
                            "INSERT INTO performance_snapshots (user_id, snapshot_date, activity_score) VALUES (?, ?, ?)",
                            (row["user_id"], today_str, row["activity_score"])
                        )
                print(f"[PerformanceSnapshot] Captured {len(rows)} user snapshots")
            except Exception as e:
                print(f"[PerformanceSnapshot] Error: {e}")

        app.state.scheduler = BackgroundScheduler()
        try:  # Pick Desk: webhook queue sweep (60 s) and Shopify backstop (15 min); both skip stores whose ingest switch is off
            from services.pick_desk.runtime import schedule as schedule_pick_desk
            schedule_pick_desk(app.state.scheduler)
        except Exception as _pick_desk_exc:
            print(f"[PickDesk] scheduler jobs failed to register: {_pick_desk_exc}")
        # Run every day at 08:00 UTC
        app.state.scheduler.add_job(send_deadline_reminders, CronTrigger(hour=8, minute=0))
        # Run every Friday at 18:30 UTC
        app.state.scheduler.add_job(take_weekly_performance_snapshots, CronTrigger(day_of_week='fri', hour=18, minute=30))
        
        # Verified-sources catalog gaps — the tracker sheet is rebuilt monthly,
        # so a monthly read matches it. "Sync Now" covers everything in between.
        try:
            from database import get_db as _get_app_db
            from services import verified_sources_sync as _vs_sync

            def _sync_verified_sources():
                try:
                    with _get_app_db() as conn:
                        result = _vs_sync.sync(conn)
                        # The manual Sync button refreshes both; the scheduled
                        # run must too, or the vendor registry behind the
                        # Verified Sources tab slowly goes stale.
                        _vs_sync.refresh_registry(conn)
                    print(f"[TDO] Verified-sources sync ({result['outcome']}): "
                          f"{result['rows_upserted']} rows, {result['rows_removed']} removed, "
                          f"{len(result['skipped'])} tab(s) skipped")
                except Exception as exc:
                    print(f"[TDO] Verified-sources sync failed: {exc}")

            # timezone is explicit because the log line and the Connections
            # card both say UTC; BackgroundScheduler otherwise uses the host's
            # local zone, which on an IST machine fires at 21:30 UTC the day
            # before. A stable id with replace_existing stops a reload stacking
            # duplicates, and max_instances=1 keeps two copies of a destructive
            # reconciliation from overlapping.
            app.state.scheduler.add_job(
                _sync_verified_sources,
                CronTrigger(day=1, hour=3, minute=0, timezone="UTC"),
                id="verified_sources_missing_items_sync",
                replace_existing=True,
                max_instances=1,
                coalesce=True,
                misfire_grace_time=3600,
            )
            print("[TDO] Scheduled verified-sources missing-items sync (1st of month, 03:00 UTC)")
        except Exception as e:
            print(f"[TDO] Could not schedule verified-sources sync: {e}")

        # The first Products request in a fresh process pays for the dashboard indexes (~15s) and for the first
        # app.db connection (~1.5s). Do both once at start so no user opens the Sync tab to a cold start.
        def _warm_products_db():
            from database import get_db as _get_db
            from services.product_data_db import ensure_dashboard_created_at_index
            ensure_dashboard_created_at_index()
            with _get_db() as conn:
                conn.execute("SELECT COUNT(*) FROM product_variants WHERE LOWER(store_name) = 'tdo'").fetchone()

        try:
            app.state.scheduler.add_job(
                _warm_products_db, 'date', run_date=datetime.now() + timedelta(seconds=5),
                id="products_index_warmup", replace_existing=True, misfire_grace_time=3600,
            )
            if _bg_mode() == "web":
                # The scheduler is not started in web mode, but this warm-up is for the web process's first request.
                threading.Thread(target=_warm_products_db, name="products-index-warm", daemon=True).start()
        except Exception as ie:
            print(f"[TDO] Failed to schedule Products warm-up: {ie}")

        # Faire / Faire IM price + stock into product_variants for the Products Sync tab
        try:
            from routes.products import sync_faire_inventory
            # APScheduler's default misfire grace is 1s: a busy startup would silently skip the run.
            app.state.scheduler.add_job(
                sync_faire_inventory, 'date', run_date=datetime.now() + timedelta(seconds=90),
                id="faire_inventory_sync_startup", replace_existing=True,
                max_instances=1, misfire_grace_time=3600,
            )
            app.state.scheduler.add_job(
                sync_faire_inventory, 'interval', hours=6,
                id="faire_inventory_sync", replace_existing=True,
                max_instances=1, coalesce=True, misfire_grace_time=3600,
            )
            print("[TDO] Scheduled Faire inventory sync (startup & every 6 hours)")
        except Exception as fe:
            print(f"[TDO] Failed to schedule Faire inventory sync: {fe}")

        # New dashboard history: Sales/Ads daily rows and the Klaviyo sync, every 2 hours (locked, logged in v2_sync_runs).
        try:
            from v2 import history as _v2_history
            _v2_history.register_scheduler(app.state.scheduler, hours=2)
            print("[TDO] Scheduled v2 history sync (Sales, Ads, Klaviyo) every 2 hours")
        except Exception as he:
            print(f"[TDO] Failed to schedule v2 history sync: {he}")

        # Shopify store token refresh - check and refresh tokens automatically
        try:
            from refresh_shopify_tokens import run_all_refreshes
            # Run once on startup (5 seconds in)
            app.state.scheduler.add_job(run_all_refreshes, 'date', run_date=datetime.now() + timedelta(seconds=5))
            # Schedule to repeat every 4 hours
            app.state.scheduler.add_job(run_all_refreshes, 'interval', hours=4)
            print("[TDO] Scheduled Shopify token auto-refresh (runs on startup & every 4 hours)")
        except Exception as se:
            print(f"[TDO] Failed to schedule Shopify token auto-refresh: {se}")
        # Collection GA4 + Semrush metrics auto-sync: startup delay, then every 24 hours.
        try:
            def run_collection_metrics_scheduled():
                try:
                    from database import background_sync_context
                    from services.collection_sync import ensure_collection_table, sync_collection_ga4_all_metrics, sync_collection_semrush_metrics
                    print("[CollectionMetrics] Scheduled GA4 + Semrush sync starting...")
                    with background_sync_context():
                        ensure_collection_table()
                        ga4_result = sync_collection_ga4_all_metrics(store_name="tdo")
                        semrush_result = sync_collection_semrush_metrics(store_name="tdo")
                    print(f"[CollectionMetrics] Scheduled sync OK ga4={ga4_result} semrush={semrush_result}")
                except Exception as e:
                    print(f"[CollectionMetrics] Scheduled sync failed: {e}")

            app.state.scheduler.add_job(
                run_collection_metrics_scheduled,
                'date',
                run_date=datetime.now() + timedelta(minutes=5),
                id="collection_metrics_startup",
                replace_existing=True,
                max_instances=1,
            )
            app.state.scheduler.add_job(
                run_collection_metrics_scheduled,
                'interval',
                hours=24,
                id="collection_metrics_24h",
                replace_existing=True,
                max_instances=1,
                coalesce=True,
            )
            # Vendor List 30d Sales 24-hour auto-sync job
            try:
                def run_vendor_list_scheduled():
                    try:
                        from services.merchandising.vendor_list_service import get_vendor_list
                        print("[VendorList] Starting 24h scheduled 30d sales refresh...")
                        get_vendor_list(force=True)
                        print("[VendorList] 24h scheduled 30d sales refresh completed OK")
                    except Exception as ve:
                        print(f"[VendorList] Scheduled refresh failed: {ve}")

                app.state.scheduler.add_job(
                    run_vendor_list_scheduled,
                    'interval',
                    hours=24,
                    id="vendor_list_24h_sync",
                    replace_existing=True,
                    max_instances=1,
                    coalesce=True,
                )
                # Redo Returns 12-hour auto-sync job (2 times a day)
                try:
                    def run_redo_returns_scheduled():
                        try:
                            from database import background_sync_context
                            from services.merchandising.redo_returns_service import sync_redo_returns, sync_redo_reason_data
                            print("[RedoReturns] Starting 12-hour scheduled auto-sync...")
                            with background_sync_context():
                                res = sync_redo_returns(days=90, force_full=False)
                                print(f"[RedoReturns] 12h scheduled auto-sync OK: {res.get('items_written', 0)} items written")
                                res_reasons = sync_redo_reason_data(days=90)
                                print(f"[RedoReturns] 12h scheduled reason sync OK: {res_reasons.get('reasons_written', 0)} reasons written")
                        except Exception as re_err:
                            print(f"[RedoReturns] Scheduled 12h auto-sync failed: {re_err}")

                    app.state.scheduler.add_job(
                        run_redo_returns_scheduled,
                        'date',
                        run_date=datetime.now() + timedelta(minutes=3),
                        id="redo_returns_startup_sync",
                        replace_existing=True,
                        max_instances=1,
                    )
                    app.state.scheduler.add_job(
                        run_redo_returns_scheduled,
                        'interval',
                        hours=12,
                        id="redo_returns_12h_sync",
                        replace_existing=True,
                        max_instances=1,
                        coalesce=True,
                    )
                    print("[TDO] Scheduled Redo Returns auto-sync (3 min after startup & every 12 hours / 2x a day)")
                except Exception as re_sched_err:
                    print(f"[TDO] Failed to schedule Redo Returns auto-sync: {re_sched_err}")
                print("[TDO] Scheduled Vendor List 30d sales auto-sync (every 24 hours)")
            except Exception as ve_err:
                print(f"[TDO] Failed to schedule Vendor List auto-sync: {ve_err}")
            print("[TDO] Collection GA4 + Semrush auto-sync scheduled (5 min after startup, then every 24 hours)")
        except Exception as ce:
            print(f"[TDO] Failed to schedule collection metrics auto-sync: {ce}")
        # Audit sync jobs disabled Ã¢â‚¬â€  syncing only happens manually via "Sync New" button.
        print("[TDO] Audit sync scheduler jobs DISABLED Ã¢â‚¬â€  manual sync only.")

        # Ã¢â€ â‚¬Ã¢â€ â‚¬ Clone Detection daily scan Ã¢â€ â‚¬Ã¢â€ â‚¬
        try:
            def run_clone_scan_scheduled():
                try:
                    from services.clone_detection_service import run_scan
                    for store in ["tdo", "wdo", "kos", "im"]:
                        results = run_scan(store)
                        print(f"[CloneScan] {store}: {len(results)} domains scanned")
                except Exception as e:
                    print(f"[CloneScan] Scheduled scan failed: {e}")
            app.state.scheduler.add_job(run_clone_scan_scheduled, CronTrigger(hour=6, minute=0))
            print("[TDO] Clone detection scan scheduled daily at 6:00 UTC")

            # Weekly full audit (Sunday 8:00 UTC) Ã¢â‚¬â€ scans + alerts for all stores
            app.state.scheduler.add_job(run_clone_scan_scheduled, CronTrigger(day_of_week='sun', hour=8, minute=0))
            print("[TDO] Clone detection weekly full audit scheduled Sunday at 8:00 UTC")
        except Exception as e:
            print(f"[TDO] Clone detection scheduler failed: {e}")

        try:
            from services.viktor.listing_queue.scheduler import register_listing_queue_scheduler
            register_listing_queue_scheduler(app.state.scheduler)
        except Exception as e:
            print(f"[TDO] Viktor Listing Queue scheduler failed: {e}")

        try:
            from services.viktor.vendor_coverage import register_vendor_coverage_scheduler
            register_vendor_coverage_scheduler(app.state.scheduler)
        except Exception as e:
            print(f"[TDO] Viktor Vendor Coverage scheduler failed: {e}")

        try:
            from services.warehouse.shipstation_reconciliation_service import register_scheduler
            register_scheduler(app.state.scheduler)
        except Exception as e:
            print(f"[TDO] ShipStation reconciliation scheduler failed: {e}")

        from services.sop_oos_connectors import register_scheduler as register_oos_workspace_scheduler
        from services.marketplace_connectors import register_scheduler as register_marketplace_workspace_scheduler
        register_oos_workspace_scheduler(app.state.scheduler)
        register_marketplace_workspace_scheduler(app.state.scheduler)
        from services.inventory_operations import register_scheduler as register_inventory_operations
        register_inventory_operations(app.state.scheduler)
        try:
            from services.gmc_snapshot_sync import register_scheduler as register_gmc_snapshot_scheduler
            register_gmc_snapshot_scheduler(app.state.scheduler)
            print("[GMC] Database snapshot sync registered (every 12 hours, with overdue startup recovery)")
        except Exception as e:
            print(f"[GMC] Database snapshot scheduler failed: {e}")
        start_job(app.state.scheduler.start, 'APScheduler (deadline reminders, snapshots, marketplace/inventory/GMC jobs)')
        print("[TDO] Schedulers started (Deadline: 08:00 UTC daily | Snapshots: 18:30 UTC Friday)")
    except Exception as e:
        print(f"[TDO] APScheduler not available ({e}) - deadline reminders disabled")

    # Warm the SOP sheet cache so the first visitor after a deploy does not wait
    # ~20s for Google. Background thread: startup never blocks on it.
    def _warm_sop_cache():
        try:
            from routes import sop_sheet
            sop_sheet._read_tasks()
            sop_sheet._tab_gids()
        except Exception as exc:
            print(f"[TDO] SOP cache warm-up skipped: {exc}")
    start_warmer_thread(threading.Thread(target=_warm_sop_cache, daemon=True))

    # Ã¢â€â‚¬Ã¢â€â‚¬ Content sheet poller Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    try:
        from services.content_sync_scheduler import start_content_sync_scheduler
        start_job(start_content_sync_scheduler, 'content sync scheduler')
    except Exception as e:
        print(f"[TDO] Content sync scheduler failed to start ({e})")

    try:
        from services.custom_page_connections import start_custom_page_connection_scheduler
        start_job(start_custom_page_connection_scheduler, 'custom page connection scheduler')
        from services.shipping_scheduler import start_shipping_scheduler
        start_job(start_shipping_scheduler, 'shipping scheduler')
    except Exception as e:
        print(f"[TDO] Custom page connection scheduler failed to start ({e})")

    # Ã¢â€â‚¬Ã¢â€â‚¬ Blog analytics auto-sync (GA4 Ã¢â€ â€™ analytics_cache for /blogs/*) Ã¢â€â‚¬Ã¢â€â‚¬
    import asyncio
    blog_sync_task = None
    BLOG_SYNC_INTERVAL = 6 * 3600  # re-sync every 6 hours
    def _run_blog_sync_once():
        from database import get_db, background_sync_context
        from services.ga4_service import fetch_all_blogs_pageviews_daily

        with background_sync_context():
            path_data = fetch_all_blogs_pageviews_daily(30)
            rows_written = 0
            with get_db() as conn:
                for url_path, daily in path_data.items():
                    for row in daily:
                        if row.get("pageviews", 0) == 0 and row.get("sessions", 0) == 0:
                            continue
                        conn.execute("""
                            INSERT INTO analytics_cache (url, date, pageviews, sessions, users)
                            VALUES (?, ?, ?, ?, ?)
                            ON CONFLICT(url, date) DO UPDATE SET
                                pageviews=excluded.pageviews, sessions=excluded.sessions,
                                users=excluded.users, cached_at=datetime('now')
                        """, (url_path, row["date"], row["pageviews"], row["sessions"], row["users"]))
                        rows_written += 1
        return len(path_data), rows_written

    async def _blog_sync_loop():
        # Wait 15s after startup so the server is responsive first
        await asyncio.sleep(15)
        while True:
            try:
                print("[BlogSync] Auto-syncing blog pageviews from GA4...")
                blogs_count, rows_written = await asyncio.to_thread(_run_blog_sync_once)
                print(f"[BlogSync] Done - {blogs_count} blogs, {rows_written} rows written")
            except Exception as e:
                print(f"[BlogSync] Auto-sync failed: {e}")
            await asyncio.sleep(BLOG_SYNC_INTERVAL)
    blog_sync_task = spawn_job(_blog_sync_loop())
    print(f"[TDO] Blog analytics auto-sync scheduled (initial in 15s, then every {BLOG_SYNC_INTERVAL//3600}h)")

    # Ã¢â€â‚¬Ã¢â€â‚¬ ShipStation OOS sync (APScheduler, runs at 2am daily) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    try:
        from apscheduler.triggers.cron import CronTrigger
        from services.oos_sync import sync_oos_shipments
        from database import get_db

        async def _oos_sync_job():
            try:
                from database import background_sync_context
                with background_sync_context():
                    result = await sync_oos_shipments()
                print(f"[OOSSync] Scheduled sync [OK] {result}")
            except Exception as e:
                print(f"[OOSSync] Scheduled sync failed: {e}")

        def _oos_scheduled_job():
            # BackgroundScheduler runs regular functions in its worker threads.
            # Passing it a coroutine directly never awaited the daily sync.
            return asyncio.run(_oos_sync_job())

        # Add to existing BackgroundScheduler (already started)
        app.state.scheduler.add_job(
            _oos_scheduled_job,
            CronTrigger(hour=2, minute=0),
            id="oos_shipments_sync",
            replace_existing=True,
        )

        # Stagger startup network traffic behind the other integrations.
        async def _oos_startup_delayed():
            await asyncio.sleep(90)
            await _oos_sync_job()
        spawn_job(_oos_startup_delayed())
        print("[TDO] ShipStation OOS sync scheduled at 2:00 UTC daily + startup (delayed 90s)")
    except Exception as e:
        print(f"[TDO] ShipStation OOS sync scheduler failed ({e})")

    # Ã¢â€â‚¬Ã¢â€â‚¬ Daily sync (Klaviyo API + Shipping Sheets, every 24 hours) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    daily_sync_task = None
    async def _daily_sync_loop():
        # Delay 180s Ã¢â‚¬â€ starts after OOS (90s) + CS Audit (120s) have started
        await asyncio.sleep(180)
        while True:
            try:
                print("[DailySync] Starting daily auto-sync...")
                from database import background_sync_context
                with background_sync_context():
                    from services.klaviyo.klaviyo_sync import sync_klaviyo
                    from services.warehouse.shipping_sync import sync_shipping
                    
                    # Execute in thread pools to keep event loop responsive
                    k_counts = await asyncio.to_thread(sync_klaviyo)
                    print(f"[DailySync] Klaviyo synced [OK] {k_counts}")
                    
                    s_counts = await asyncio.to_thread(sync_shipping)
                    print(f"[DailySync] Shipping synced [OK] {s_counts}")
            except Exception as e:
                print(f"[DailySync] Daily sync failed: {e}")
            # Wait 24 hours
            await asyncio.sleep(24 * 3600)
            
    daily_sync_task = spawn_job(_daily_sync_loop())
    print("[TDO] Daily auto-sync scheduled every 24 hours")

    # Ã¢â€â‚¬Ã¢â€â‚¬ CS Audit: Shopify refund sync + fraud detection (every 4h) Ã¢â€â‚¬Ã¢â€â‚¬
    cs_audit_task = None
    async def _cs_audit_loop():
        # Delay 120s Ã¢â‚¬â€ starts after OOS sync (90s) and Freshdesk (10s) complete
        await asyncio.sleep(120)
        while True:
            try:
                print("[CSAudit] Starting Shopify refund sync...")
                # Shopify pagination stays outside the database. Each write batch
                # takes the lock only for its own rows, so a SOP reload can read
                # while this sync is still calling Shopify.
                from services.shopify_refund_service import sync_all as _shopify_sync_all
                r = await asyncio.to_thread(_shopify_sync_all)
                print(f"[CSAudit] Refund sync [OK] {r}")
            except Exception as e:
                print(f"[CSAudit] Refund sync failed: {e}")
            try:
                from database import background_sync_context
                with background_sync_context():
                    from services.cs_fraud_engine import run_fraud_detection
                    fr = await asyncio.to_thread(run_fraud_detection)
                    print(f"[CSAudit] Fraud detection [OK] {fr}")
            except Exception as e:
                print(f"[CSAudit] Fraud detection failed: {e}")
            await asyncio.sleep(settings.CS_REFUND_SYNC_INTERVAL)
    cs_audit_task = spawn_job(_cs_audit_loop())
    print(f"[TDO] CS Audit sync scheduled every {settings.CS_REFUND_SYNC_INTERVAL}s")

    # Ã¢â€â‚¬Ã¢â€â‚¬ Auto sync 1: Product dashboard (data.db Ã¢â€ â€™ product_cache) every 6 hours Ã¢â€â‚¬Ã¢â€â‚¬
    # Replaces manual "Sync" button click on Products page.
    # Delay 240s so all other startup syncs settle first.
    product_sync_task = None
    async def _product_sync_loop():
        await asyncio.sleep(240)
        while True:
            try:
                print("[ProductSync] Auto-syncing data.db dashboard Ã¢â€ â€™ product_cache...")
                from services.product_cache_sync import sync_product_cache

                synced = await asyncio.to_thread(sync_product_cache)

                print(f"[ProductSync] Auto-sync complete Ã¢â‚¬â€ {synced} products updated in product_cache")
            except Exception as e:
                print(f"[ProductSync] Auto-sync failed: {e}")
            await asyncio.sleep(6 * 3600)  # run every 6 hours

    product_sync_task = spawn_job(_product_sync_loop())
    print("[TDO] Product auto-sync scheduled every 6 hours (first run in 240s)")

    # Auto sync: Live Shopify inventory for default Products vendor every 6 hours.
    live_inventory_task = None
    async def _live_inventory_loop():
        await asyncio.sleep(300)
        while True:
            try:
                print("[LiveInventory] Auto-refresh starting for Master Products...")
                from routes.products import refresh_live_inventory_for_vendor
                result = await asyncio.to_thread(refresh_live_inventory_for_vendor, "Master Products", 1000)
                print(
                    f"[LiveInventory] Auto-refresh complete - "
                    f"{len(result.get('products') or [])} products checked, "
                    f"{result.get('saved_variants') or 0} variants saved"
                )
            except Exception as e:
                print(f"[LiveInventory] Auto-refresh failed: {e}")
            await asyncio.sleep(6 * 3600)

    live_inventory_task = spawn_job(_live_inventory_loop())
    print("[TDO] Live inventory auto-refresh scheduled every 6 hours (first run in 300s)")

    async def _inventory_stock_loop():
        from services.inventory_sync import sync_due_stores
        await asyncio.sleep(30)
        while True:
            try:
                await asyncio.to_thread(sync_due_stores)
            except Exception as exc:
                print(f"[InventoryStock] Scheduler error: {type(exc).__name__}")
            await asyncio.sleep(60)

    inventory_stock_task = spawn_job(_inventory_stock_loop())
    print(f"[TDO] Full warehouse stock sync scheduled every {settings.INVENTORY_STOCK_SYNC_HOURS} hours")

    async def _receiving_variant_backfill_loop():
        # Return records can refer to live Shopify variants missing from the
        # local catalogue. Repair only exact store/product/variant matches;
        # leave ambiguous or no-longer-live variants for staff review.
        await asyncio.sleep(600)
        while True:
            try:
                from run_inventory_receiving_variant_backfill import run_variant_pass
                await asyncio.to_thread(run_variant_pass)
            except Exception as exc:
                print(f"[InventoryReceiving] Variant backfill failed: {type(exc).__name__}: {exc}")
            await asyncio.sleep(24 * 3600)

    receiving_variant_backfill_task = spawn_job(_receiving_variant_backfill_loop())
    print("[TDO] Receiving variant backfill scheduled 10 minutes after startup and every 24 hours")
    shopify_catalog_task = None
    async def _shopify_catalog_loop():
        await asyncio.sleep(360)
        while True:
            from sync_store_products import (
                ensure_store_catalog_webhooks,
                sync_store_catalog,
            )
            try:
                callback = f"{settings.FRONTEND_URL.rstrip('/')}/api/products/webhook"
                webhooks = await asyncio.to_thread(
                    ensure_store_catalog_webhooks, "TDO", callback,
                )
                print(f"[ShopifyCatalog] TDO webhook subscriptions: {webhooks}")
            except Exception as e:
                print(f"[ShopifyCatalog] TDO webhook subscription check failed: {e}")
            try:
                print("[ShopifyCatalog] TDO reconciliation starting...")
                catalog = await asyncio.to_thread(sync_store_catalog, "TDO")
                print(f"[ShopifyCatalog] TDO reconciliation complete: catalog={catalog}")
            except Exception as e:
                print(f"[ShopifyCatalog] TDO reconciliation failed: {e}")
            await asyncio.sleep(6 * 3600)

    shopify_catalog_task = spawn_job(_shopify_catalog_loop())
    print("[TDO] Shopify catalog reconciliation scheduled every 6 hours (first run in 360s)")

    # Ã¢â€â‚¬Ã¢â€â‚¬ Auto sync 2: Vendor audit data (Shopify Ã¢â€ â€™ vendor_audit_data) nightly 3am Ã¢â€â‚¬Ã¢â€â‚¬
    # Uses asyncio sleep loop Ã¢â‚¬â€ no APScheduler dependency.
    vendor_audit_task = None
    try:
        from datetime import datetime as _dt, timedelta as _td

        async def _vendor_audit_loop():
            """Sleep until 03:00 UTC, then run, then repeat every 24h."""
            while True:
                now = _dt.utcnow()
                target = now.replace(hour=3, minute=0, second=0, microsecond=0)
                if target <= now:
                    target += _td(days=1)
                secs = (target - now).total_seconds()
                print(f"[VendorAudit] Next sync at {target.strftime('%Y-%m-%d %H:%M')} UTC (in {secs/3600:.1f}h)")
                await asyncio.sleep(secs)
                try:
                    print("[VendorAudit] Nightly auto-sync starting...")
                    from services.vendor_audit_sync import sync_vendor_audit_data
                    count = await asyncio.to_thread(sync_vendor_audit_data)
                    print(f"[VendorAudit] Nightly sync complete Ã¢â‚¬â€ {count} products synced")
                except Exception as e:
                    print(f"[VendorAudit] Nightly sync failed: {e}")

        vendor_audit_task = spawn_job(_vendor_audit_loop())
        print("[TDO] Vendor audit auto-sync scheduled nightly at 3:00 UTC")
    except Exception as e:
        print(f"[TDO] Vendor audit scheduler failed: {e}")

    # Ã¢â€â‚¬Ã¢â€â‚¬ Auto sync 3: Order revenue (actual revenue per product) daily 4am Ã¢â€â‚¬Ã¢â€â‚¬
    order_revenue_task = None
    try:
        async def _order_revenue_loop():
            """Sleep until 04:00 UTC, then run, then repeat every 24h."""
            while True:
                now = _dt.utcnow()
                target = now.replace(hour=4, minute=0, second=0, microsecond=0)
                if target <= now:
                    target += _td(days=1)
                secs = (target - now).total_seconds()
                await asyncio.sleep(secs)
                try:
                    print("[OrderRevenue] Daily sync starting...")
                    from services.product_enrichment_service import sync_order_revenue
                    result = await asyncio.to_thread(lambda: sync_order_revenue(lookback_days=90))
                    print(f"[OrderRevenue] Done Ã¢â‚¬â€ {result.get('products_with_revenue')} products, ${result.get('revenue_30d_total', 0):,.0f} revenue")
                except Exception as e:
                    print(f"[OrderRevenue] Sync failed: {e}")

        order_revenue_task = spawn_job(_order_revenue_loop())
        print("[TDO] Order revenue sync scheduled daily at 4:00 UTC")
    except Exception as e:
        print(f"[TDO] Order revenue scheduler failed: {e}")

    # Ã¢â€â‚¬Ã¢â€â‚¬ Auto sync 4: AI Vision Audit Nightly Batch (Top 100 Opp Score) Ã¢â€â‚¬Ã¢â€â‚¬
    vision_audit_task = None
    try:
        async def _vision_audit_loop():
            """Sleep until 05:00 UTC, then run batch vision audit, then repeat every 24h."""
            while True:
                now = _dt.utcnow()
                target = now.replace(hour=5, minute=0, second=0, microsecond=0)
                if target <= now:
                    target += _td(days=1)
                secs = (target - now).total_seconds()
                await asyncio.sleep(secs)
                try:
                    print("[VisionAudit] Nightly auto-audit starting...")
                    from services.ai_vision_audit import run_batch_vision_audit
                    # limit=100 as per plan (Tier 3)
                    result = await asyncio.to_thread(lambda: run_batch_vision_audit(limit=100, force_refresh=False))
                    print(f"[VisionAudit] Done Ã¢â‚¬â€ {result.get('success')} successes, {result.get('failed')} failed")
                except Exception as e:
                    print(f"[VisionAudit] Nightly sync failed: {e}")

        vision_audit_task = spawn_job(_vision_audit_loop())
        print("[TDO] AI Vision audit auto-sync scheduled daily at 5:00 UTC")
    except Exception as e:
        print(f"[TDO] AI Vision audit scheduler failed: {e}")

    # Auto sync 5: Returns imports, evidence refresh and nightly reconciliation.
    redo_returns_task = None
    try:
        async def _redo_returns_loop():
            # Initial sleep (120s) so other startup syncs settle first
            await asyncio.sleep(120)
            while True:
                try:
                    from services.merchandising.returns_connectors import refresh_sources
                    await asyncio.to_thread(refresh_sources)
                except Exception:
                    print("[Returns] Background refresh failed; saved records retained")
                from services.merchandising.returns_connectors import poll_seconds
                await asyncio.sleep(poll_seconds())

        redo_returns_task = spawn_job(_redo_returns_loop())
        print("[TDO] Returns recovery polling scheduled (first run in 120s)")
    except Exception as e:
        print(f"[TDO] Redo returns scheduler failed: {e}")

    # Auto sync 6: Google Listing Health spreadsheet sync every 15 minutes
    listing_health_task = None
    try:
        async def _listing_health_sync_loop():
            # Initial short sleep (30s) so server boots up completely first
            await asyncio.sleep(30)
            while True:
                try:
                    print("[ListingHealthSync] Background sync starting...")
                    from services.listing_health_service import fetch_product_listing_health
                    await asyncio.to_thread(fetch_product_listing_health, True)
                    print("[ListingHealthSync] Background sync complete [OK]")
                except Exception as e:
                    print(f"[ListingHealthSync] Background sync failed: {e}")
                await asyncio.sleep(15 * 60)

        listing_health_task = spawn_job(_listing_health_sync_loop())
        print("[TDO] Listing health auto-sync scheduled every 15 minutes (first run in 30s)")

    except Exception as e:
        print(f"[TDO] Listing health scheduler failed: {e}")

    # Auto sync 7: Faire customer details enrichment sheet.
    # Runs once shortly after boot so the W List popup has the data on its first
    # open, then on the cadence in config. A failure costs only the extra card
    # in the popup, so it is logged and the loop carries on.
    faire_details_task = None
    try:
        # The directory sheets have their own cadence: they are worked on by
        # hand every day, unlike the occasional Faire enrichment run.
        faire_hours = float(getattr(settings, "DIRECTORY_REFRESH_HOURS", 12) or 0)
        if faire_hours > 0:
            async def _faire_details_sync_loop():
                await asyncio.sleep(45)
                while True:
                    try:
                        from services import customer_directory
                        result = await asyncio.to_thread(customer_directory.sync)
                        # Per store, not one total: "4,100 accounts" cannot say
                        # whether KOS's workbook was read at all, and a sheet
                        # whose share link was revoked is exactly the failure
                        # this log line exists to surface.
                        for name, done in result["stores"].items():
                            print(f"[Directory] {name} sync [OK] {done['stored']} customers")
                        for name, error in result["errors"].items():
                            print(f"[Directory] {name} sync FAILED: {error}")
                    except Exception as exc:
                        print(f"[Directory] Sheet sync failed: {exc}")
                    await asyncio.sleep(faire_hours * 3600)

            faire_details_task = spawn_job(_faire_details_sync_loop())
            print(f"[TDO] Customer directory sync scheduled every {faire_hours}h (first run in 45s) for {len(__import__('services.customer_directory', fromlist=['SOURCES']).SOURCES)} stores")
        else:
            print("[TDO] Customer directory auto-sync disabled (DIRECTORY_REFRESH_HOURS=0)")
    except Exception as e:
        print(f"[TDO] Faire customer details scheduler failed: {e}")

    # The style -> stock/linkability index behind the W List Styles Bought sheet.
    # Built here so the first popup of the day is as fast as the hundredth, and
    # rebuilt on a timer because it is a read-only projection of three tables
    # that other syncs rewrite. A failed rebuild keeps the previous index rather
    # than emptying it — see services/style_stock.py.
    style_stock_task = None
    try:
        stock_hours = float(getattr(settings, "STYLE_STOCK_REFRESH_HOURS", 24) or 0)
        if stock_hours > 0:
            async def _style_stock_loop():
                while True:
                    try:
                        from services import style_stock
                        meta = await asyncio.to_thread(style_stock.refresh)
                        note = f" (degraded: {', '.join(meta['degraded'])})" if meta.get("degraded") else ""
                        print(f"[StyleStock] Index built: {meta['styles']} styles, {meta['linkable']} linkable{note}")
                    except Exception as exc:
                        print(f"[StyleStock] Index build failed: {exc}")
                    await asyncio.sleep(stock_hours * 3600)

            style_stock_task = spawn_job(_style_stock_loop())
            print(f"[TDO] Style stock index scheduled every {stock_hours}h (first run now)")
        else:
            # The read path still rebuilds anything older than MAX_AGE_SECONDS,
            # so turning the timer off degrades freshness, never correctness.
            print("[TDO] Style stock background rebuild disabled (STYLE_STOCK_REFRESH_HOURS=0)")
    except Exception as e:
        print(f"[TDO] Style stock scheduler failed: {e}")

    # Read-only inventory history: publish complete snapshots away from requests.
    inventory_history_task = None
    try:
        from database import background_sync_context as inventory_sync_context, get_db as inventory_db
        from services.inventory_history import ensure_schema as ensure_inventory_history_schema, REFRESH_SECONDS

        with inventory_sync_context():
            with inventory_db(write=True) as inventory_conn:
                ensure_inventory_history_schema(inventory_conn)

        async def _inventory_history_loop():
            await _asyncio.sleep(30)
            while True:
                try:
                    from services.inventory_history_sources import refresh_history
                    await _asyncio.to_thread(refresh_history)
                except Exception as exc:
                    import logging
                    logging.getLogger(__name__).warning(
                        "Inventory history refresh could not run (%s)", type(exc).__name__
                    )
                await _asyncio.sleep(REFRESH_SECONDS)

        inventory_history_task = spawn_job(_inventory_history_loop())
    except Exception as exc:
        import logging
        logging.getLogger(__name__).warning(
            "Inventory history scheduling is unavailable (%s)", type(exc).__name__
        )

    from services.custom_tasks import initialize as initialize_custom_tasks, process_pending as sync_custom_tasks
    initialize_custom_tasks()

    async def _custom_task_sync_loop():
        while True:
            try:
                await _asyncio.to_thread(sync_custom_tasks)
            except Exception:
                import logging
                logging.getLogger(__name__).exception("Custom task sheet synchronization failed")
            await _asyncio.sleep(20)

    custom_task_sync = spawn_job(_custom_task_sync_loop())
    print("[TDO] Backend ready [OK]")
    def _warm_sop_first_open():
        # A browser that has never opened SOP still has to wait on Google unless
        # these reads are already saved. Warming here does not block startup.
        try:
            from routes.tdo_sop import SPREADSHEET_ID, SHEET_TAB, MAX_ROWS
            from services.sheets import read_sheet_cached
            read_sheet_cached(SPREADSHEET_ID, f"'{SHEET_TAB}'!A1:ZZ{MAX_ROWS}")
        except Exception as exc:
            print(f"[TDO] SOP sheet warm failed: {exc}")
        try:
            from datetime import date, timedelta
            from routes.cs_dashboard import _cached_week
            monday = date.today() - timedelta(days=date.today().weekday())
            _cached_week(monday.isoformat(), None, False)
        except Exception as exc:
            print(f"[TDO] SOP week warm failed: {exc}")

    start_warmer_thread(threading.Thread(target=_warm_sop_first_open, name="sop-first-open-warm", daemon=True))
    from services.custom_page_oos import warm_oos_cache_forever
    start_warmer_thread(threading.Thread(target=warm_oos_cache_forever, name="oos-cache-warm", daemon=True))

    yield
    custom_task_sync.cancel()
    if inventory_history_task:
        # Do not await it. The loop is often inside a thread-pool sync, and
        # waiting here holds process exit — and `systemctl restart` — until
        # that sync finishes.
        inventory_history_task.cancel()

    # ── Shutdown cleanup ──
    if redis_flush_task:
        redis_flush_task.cancel()
    if listing_health_task:
        listing_health_task.cancel()
    if faire_details_task:
        faire_details_task.cancel()
    if style_stock_task:
        style_stock_task.cancel()
    if blog_sync_task:
        blog_sync_task.cancel()
    if freshdesk_task:
        freshdesk_task.cancel()
    if daily_sync_task:
        daily_sync_task.cancel()
    if cs_audit_task:
        cs_audit_task.cancel()
    if product_sync_task:
        product_sync_task.cancel()
    if live_inventory_task:
        live_inventory_task.cancel()
    if shopify_catalog_task:
        shopify_catalog_task.cancel()
    inventory_stock_task.cancel()
    receiving_variant_backfill_task.cancel()
    if vendor_audit_task:
        vendor_audit_task.cancel()
    if order_revenue_task:
        order_revenue_task.cancel()
    if vision_audit_task:
        vision_audit_task.cancel()
    if redo_returns_task:
        redo_returns_task.cancel()
    try:
        from services.freshdesk_sync_scheduler import stop_freshdesk_sync_scheduler
        stop_freshdesk_sync_scheduler()
    except Exception:
        pass
    try:
        from services.workfolio_screenshot_scheduler import stop_workfolio_screenshot_scheduler
        stop_workfolio_screenshot_scheduler()
    except Exception:
        pass
    try:
        if hasattr(app.state, 'scheduler') and app.state.scheduler.running:
            app.state.scheduler.shutdown(wait=False)
    except Exception:
        pass
    try:
        from services.content_sync_scheduler import stop_content_sync_scheduler
        stop_content_sync_scheduler()
    except Exception:
        pass
    try:
        from services.custom_page_connections import stop_custom_page_connection_scheduler
        stop_custom_page_connection_scheduler()
        from services.shipping_scheduler import stop_shipping_scheduler
        stop_shipping_scheduler()
    except Exception:
        pass
    try:
        from services.ai_review import stop_ai_review_executor
        stop_ai_review_executor()
    except Exception:
        pass
    try:
        from redis_cache import close_redis
        close_redis()
    except Exception:
        pass
    print("[TDO] Shutting down...")


app = FastAPI(
    title="TDO Ops Dashboard",
    version="2.0.0",
    lifespan=lifespan,
)

# Prevent browser caching of API responses
@app.middleware("http")
async def add_no_cache_header(request: Request, call_next):
    response = await call_next(request)
    is_thumbnail = request.url.path.startswith(("/api/v1/stylehub/thumbnails/", "/api/v1/stylehub/media/")) and "Cache-Control" in response.headers
    # A response with its own ETag has opted into revalidation ("private,
    # no-cache" + If-None-Match → 304); forcing no-store would defeat it.
    is_revalidated = "ETag" in response.headers and "Cache-Control" in response.headers
    if request.url.path.startswith("/api/") and not is_thumbnail and not is_revalidated:
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    return response


# Local development only: refuse anything that would change the live Shopify
# or Faire stores (prices, tags, labels, status, channels). Off unless the
# backend is started with LOCAL_NO_PUSH=1 (see docs/rebuild/DEVELOPER_QUESTIONS.md).
_LOCAL_NO_PUSH = os.getenv("LOCAL_NO_PUSH", "") == "1"
_PUSH_PATHS = (
    "/api/products/shopify/push-",
    "/api/products/shopify/publish-channels",
    "/api/products/shopify/process-queue",
    "/api/products/faire/push-",
    "/api/products/faire-im/push-",
)


@app.middleware("http")
async def block_store_pushes_locally(request: Request, call_next):
    if _LOCAL_NO_PUSH and request.method in ("POST", "PUT", "PATCH", "DELETE") and request.url.path.startswith(_PUSH_PATHS):
        from fastapi.responses import JSONResponse

        return JSONResponse(status_code=403, content={"detail": "Pushing to the stores is switched off on this computer (LOCAL_NO_PUSH=1). Nothing was changed."})
    return await call_next(request)


# CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        settings.FRONTEND_URL,
        "http://localhost:5173",
        "http://localhost:5174",
        "http://localhost:3000",
        settings.CANVA_APP_ORIGIN,
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Product tables and other list endpoints return large JSON. Browsers send
# Accept-Encoding: gzip, and this middleware leaves event streams and anything
# that already set Content-Encoding untouched.
# Level 1 is the fast setting. Level 5 holds the whole JSON body on the
# CPU before the first byte, which on the small production VPS shows up as
# a long wait. The ratio loss is small next to that delay.
app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=1)

from routes.auth_routes import router as auth_router
from routes.products import router as products_router
from routes.inventory_history import router as inventory_history_router
from routes.inventory_workspace import router as inventory_workspace_router
from routes.dashboard_sheet_connections import router as dashboard_sheet_connections_router
from routes.content import router as content_router
from routes.analytics import router as analytics_router
from routes.admin import router as admin_router
from routes.access_updates import router as access_updates_router
from routes.customer_service import router as customer_service_router
from routes.seo.seo import router as seo_router
from routes.seo.audit import router as seo_audit_router
from routes.seo.merchant_center import router as seo_merchant_center_router
from routes.seo_console import router as seo_console_router
from routes.merchandising.vendor_list import router as vendor_list_router
from routes.operations.vendor_tracker import router as vendor_tracker_router
from routes.operations.onboarding_tracker import router as onboarding_tracker_router
from routes.merchandising.returns import router as returns_router
from routes.merchandising.collections import router as collections_router
from routes.merchandising.template_sheet import router as template_sheet_router
from routes.ads.ads import router as ads_router
from routes.ads.meta import router as meta_ads_router
from routes.ads.record_content import router as ads_record_content_router
from routes.listing import router as listing_router
from routes.listing_audit import router as listing_audit_router
from routes.ai_assistant import router as ai_assistant_router
from routes.mcp import router as mcp_router
from routes.work_orders import router as work_orders_router, notif_router
from routes.klaviyo.klaviyo import router as klaviyo_router
from v2.router import router as v2_router
from routes.warehouse.shipping import router as shipping_router
from routes.shipping_cost_control import router as shipping_cost_control_router
from routes.warehouse.shipstation_issues import router as shipstation_issues_router
from routes.warehouse.shipstation_exceptions import router as shipstation_exceptions_router
from routes.dispatch_board import router as dispatch_board_router
from routes.pick_desk import router as pick_desk_router
from routes.cs_audit import router as cs_audit_router
from routes.task_tracker import router as task_tracker_router
from routes.custom_tasks import router as custom_tasks_router
from routes.customer_master import router as customer_master_router
from routes.reviews import router as reviews_router
from routes.security import router as security_router
from routes.audit import router as audit_router
from routes.authorization import router as authorization_router
from routes.clone_detection import router as clone_detection_router
from routes.sop_template import router as sop_template_router
from routes.tdo_sop import router as tdo_sop_router
from routes.sop_oos_workspace_routes import router as sop_oos_workspace_router
from routes.sop_marketplaces import router as sop_marketplaces_router
from routes.sop_sheet import router as sop_sheet_router
from routes.sop_execution import router as sop_execution_router
from routes.cs_dashboard import router as cs_dashboard_router
from routes.preferences import router as preferences_router
from routes.master_template_shared import router as master_template_shared_router
from routes.shared_labels import router as shared_labels_router
from routes.panel_columns import router as panel_columns_router
from routes.recycle_bin import router as recycle_bin_router
from routes.ecommerce_dashboards import router as ecommerce_dashboards_router
from routes.panel_media import router as panel_media_router
from routes.missing_items import router as missing_items_router
from routes.productivity import router as productivity_router
from routes.drive import router as drive_router
from routes.drive_connections import router as drive_connections_router
from routes.drive_auth import router as drive_auth_router
from routes.designer import router as designer_router
from routes.designer_pipeline import router as designer_pipeline_router
from routes.user_ui_prefs import router as user_ui_prefs_router
from routes.workfolio import router as workfolio_router
from routes.listing_health import router as listing_health_router
from routes.preorder_dashboard import router as preorder_dashboard_router
from routes.missed_calls import router as missed_calls_router, prime_cache as prime_missed_calls
from routes.audit_dashboard import router as audit_dashboard_router
from routes.chargeback_risk import router as chargeback_risk_router, prime_cache as prime_chargeback_risk
from routes.wholesale_oos import router as wholesale_oos_router, prime_cache as prime_wholesale_oos
from routes.stylehub_tags import router as stylehub_tags_router, thumbnail_router as stylehub_thumbnail_router, media_share_router as stylehub_media_share_router
from routes.risky_orders import router as risky_orders_router
from routes.viktor.listing_queue.router import router as viktor_listing_queue_router
from routes.viktor.vendor_coverage import router as viktor_vendor_coverage_router
from routes.task_management_routes import router as task_management_router
from routes.task_template_routes import router as task_template_router
from routes.custom_pages import router as custom_pages_router
from routes.custom_page_shipping import router as custom_page_shipping_router
from routes.order_management import router as order_management_router
from routes.custom_page_workfolio import router as custom_page_workfolio_router
from routes.custom_page_listing import router as custom_page_listing_router
from routes.custom_page_oos import router as custom_page_oos_router
from routes.ops_health import router as ops_health_router
from routes.item_signals import router as item_signals_router
from routes.dashboard_customizations import router as dashboard_customizations_router


# AI Copilot removed from company app (Level 1 disconnect)
# Copilot code remains in Chat/ folder but runs standalone
copilot_router = None


app.include_router(auth_router)
app.include_router(products_router)
app.include_router(inventory_history_router)
app.include_router(inventory_workspace_router)
app.include_router(dashboard_sheet_connections_router)
app.include_router(content_router)
app.include_router(analytics_router)
from routes.bot_management import router as bot_management_router
app.include_router(bot_management_router)
from routes.ai_usages import router as ai_usages_router
app.include_router(ai_usages_router)
app.include_router(admin_router)
app.include_router(access_updates_router)
app.include_router(customer_service_router)
app.include_router(seo_router)
app.include_router(seo_audit_router)
app.include_router(seo_merchant_center_router)
app.include_router(seo_console_router)
app.include_router(vendor_list_router)
app.include_router(vendor_tracker_router)
app.include_router(onboarding_tracker_router)
app.include_router(missing_items_router)
app.include_router(returns_router)
app.include_router(collections_router)
app.include_router(template_sheet_router)
app.include_router(ads_router)
app.include_router(meta_ads_router)
app.include_router(ads_record_content_router)
app.include_router(listing_router)
app.include_router(listing_audit_router)
app.include_router(ai_assistant_router)
app.include_router(mcp_router)
app.include_router(work_orders_router)
app.include_router(notif_router)
app.include_router(klaviyo_router)
app.include_router(v2_router)
app.include_router(shipping_router)
app.include_router(shipping_cost_control_router)
app.include_router(dashboard_customizations_router)
app.include_router(shipstation_issues_router)
app.include_router(shipstation_exceptions_router)
app.include_router(dispatch_board_router)
app.include_router(pick_desk_router)
app.include_router(cs_audit_router)
app.include_router(customer_master_router)
app.include_router(reviews_router)
app.include_router(security_router)
app.include_router(audit_router)
app.include_router(authorization_router)
app.include_router(clone_detection_router)
app.include_router(sop_template_router)
app.include_router(tdo_sop_router)
app.include_router(sop_oos_workspace_router)
app.include_router(sop_marketplaces_router)
app.include_router(sop_sheet_router)
app.include_router(sop_execution_router)
app.include_router(cs_dashboard_router)
app.include_router(preferences_router)
app.include_router(master_template_shared_router)
app.include_router(shared_labels_router)
app.include_router(panel_columns_router)
app.include_router(recycle_bin_router)
app.include_router(ecommerce_dashboards_router)
app.include_router(panel_media_router)
app.include_router(productivity_router)
app.include_router(drive_router)
app.include_router(drive_connections_router)
app.include_router(drive_auth_router)
app.include_router(designer_router)
app.include_router(designer_pipeline_router)
app.include_router(user_ui_prefs_router)
app.include_router(workfolio_router)
app.include_router(listing_health_router)
app.include_router(task_tracker_router)
app.include_router(task_management_router)
app.include_router(task_template_router)
app.include_router(custom_tasks_router)
app.include_router(custom_pages_router)
app.include_router(custom_page_shipping_router)
from routes.record_tools import router as record_tools_router
app.include_router(record_tools_router)
app.include_router(order_management_router)
app.include_router(custom_page_workfolio_router)
app.include_router(custom_page_listing_router)
app.include_router(custom_page_oos_router)
app.include_router(ops_health_router)
app.include_router(item_signals_router)
app.include_router(preorder_dashboard_router)
app.include_router(missed_calls_router)
app.include_router(audit_dashboard_router)
app.include_router(chargeback_risk_router)
app.include_router(wholesale_oos_router)
# Read the Missed Calls sheet once in the background at boot, so the first person
# to open the dashboard is served from a warm cache instead of waiting on Google.
# Daemon thread, every error swallowed — it can neither delay nor fail startup.
prime_missed_calls()
# Same for the Chargeback Risk queue: the audit sheet is read once at boot and
# then on its own schedule, so the first person to open the tab is not the one
# waiting on Google.
prime_chargeback_risk()
prime_wholesale_oos()
app.include_router(stylehub_tags_router)
app.include_router(stylehub_thumbnail_router)
app.include_router(stylehub_media_share_router)
from routes.canva_routes import router as canva_router
app.include_router(canva_router)
from routes.canva_placement_routes import router as canva_placement_router, sdk_router as canva_sdk_placement_router
app.include_router(canva_placement_router)
app.include_router(canva_sdk_placement_router)
app.include_router(risky_orders_router)
app.include_router(viktor_listing_queue_router)
app.include_router(viktor_vendor_coverage_router)




# Ã¢â€â‚¬Ã¢â€â‚¬ Global error handler Ã¢â‚¬â€ always print traceback to terminal Ã¢â€â‚¬
@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    traceback.print_exc()
    return JSONResponse(status_code=500, content={"detail": str(exc)})


# Ã¢â€â‚¬Ã¢â€â‚¬ Health check Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
@app.get("/health", include_in_schema=False)
@app.get("/api/health")
async def health():
    from redis_cache import get_redis
    redis_ok = get_redis() is not None
    return {"status": "ok", "version": "2.0.0", "redis": redis_ok}


# Ã¢â€â‚¬Ã¢â€â‚¬ Serve static data files Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
data_dir = Path(__file__).parent / "data"
if data_dir.exists():
    app.mount("/data", StaticFiles(directory=str(data_dir)), name="data")

uploads_dir = Path(settings.UPLOADS_DIR)
uploads_dir.mkdir(parents=True, exist_ok=True)
app.mount("/uploads", StaticFiles(directory=str(uploads_dir)), name="uploads")
app.mount("/api/uploads", StaticFiles(directory=str(uploads_dir)), name="api_uploads")



if __name__ == "__main__":
    import uvicorn
    import concurrent.futures
    import asyncio

    # Increase the default thread pool so sync route handlers don't queue
    # behind background task threads (Freshdesk, OOS, Klaviyo syncs, etc.).
    # FastAPI runs sync def routes in asyncio's default ThreadPoolExecutor.
    loop = asyncio.new_event_loop()
    loop.set_default_executor(concurrent.futures.ThreadPoolExecutor(max_workers=100))
    asyncio.set_event_loop(loop)

    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=False, loop="none")
    

