"""Persisted scheduling and health for the full-store, read-only stock refresh."""
import json
import uuid
from datetime import datetime, timedelta, timezone

from config import settings


def ensure_schema(conn):
    columns = {r[1] for r in conn.execute("PRAGMA table_info(shopify_inventory_levels)")}
    if columns and "stock_states_json" not in columns:
        conn.execute("ALTER TABLE shopify_inventory_levels ADD COLUMN stock_states_json TEXT")
    conn.execute("""CREATE TABLE IF NOT EXISTS inventory_stock_sync_status (
        store TEXT PRIMARY KEY, status TEXT NOT NULL, run_id TEXT,
        last_started TEXT, heartbeat TEXT, last_success TEXT, next_due TEXT,
        levels_synced INTEGER NOT NULL DEFAULT 0, error TEXT)""")


def configured_stores(conn):
    exists = conn.execute("SELECT 1 FROM sqlite_master WHERE name='inventory_workspace_settings'").fetchone()
    row = conn.execute("SELECT rules_json FROM inventory_workspace_settings WHERE id=1").fetchone() if exists else None
    rules = json.loads(row[0]) if row else {}
    stores = {str(loc['store']).strip().upper() for loc in rules.get('locations', []) if loc.get('kind') == 'warehouse'}
    stores.add(str(rules.get('primary_store') or 'TDO').strip().upper())
    return sorted(stores - {''})


def claim(conn, store, *, force=False):
    """One worker per store, including across server processes and manual runs."""
    now = datetime.now(timezone.utc)
    stamp = now.isoformat()
    expired = (now - timedelta(minutes=15)).isoformat()
    run_id = uuid.uuid4().hex
    conn.execute("BEGIN IMMEDIATE")
    try:
        row = conn.execute("SELECT status,heartbeat,next_due FROM inventory_stock_sync_status WHERE store=?", (store,)).fetchone()
        if row and ((row[0] == 'running' and (row[1] or '') > expired) or (not force and (row[2] or '') > stamp and row[0] != 'running')):
            conn.rollback()
            return None
        conn.execute("""INSERT INTO inventory_stock_sync_status(store,status,run_id,last_started,heartbeat,levels_synced)
            VALUES(?,'running',?,?,?,0) ON CONFLICT(store) DO UPDATE SET
            status='running',run_id=excluded.run_id,last_started=excluded.last_started,
            heartbeat=excluded.heartbeat,levels_synced=0,error=NULL""", (store, run_id, stamp, stamp))
        conn.commit()
        return run_id
    except Exception:
        conn.rollback()
        raise


def heartbeat(conn, store, run_id, count):
    if conn.execute("""UPDATE inventory_stock_sync_status SET heartbeat=?,levels_synced=?
        WHERE store=? AND run_id=? AND status='running'""",
        (datetime.now(timezone.utc).isoformat(), count, store, run_id)).rowcount != 1:
        raise RuntimeError("Stock sync lease was replaced; this worker has stopped")


def finish(conn, store, run_id, error=None):
    now = datetime.now(timezone.utc)
    started = conn.execute("SELECT last_started FROM inventory_stock_sync_status WHERE store=? AND run_id=?", (store, run_id)).fetchone()
    # Keep the cadence based on start time, rather than adding the scan duration.
    next_due = now + timedelta(minutes=15) if error else datetime.fromisoformat(started[0]) + timedelta(hours=settings.INVENTORY_STOCK_SYNC_HOURS) if started else now
    conn.execute("""UPDATE inventory_stock_sync_status SET status=?,heartbeat=?,next_due=?,error=?,
        last_success=CASE WHEN ? IS NULL THEN ? ELSE last_success END
        WHERE store=? AND run_id=?""",
        ('failed' if error else 'complete', now.isoformat(), next_due.isoformat(), error, error, now.isoformat(), store, run_id))


def status(conn):
    exists = conn.execute("SELECT 1 FROM sqlite_master WHERE name='inventory_stock_sync_status'").fetchone()
    saved = {r['store']: dict(r) for r in conn.execute("SELECT store,status,last_started,heartbeat,last_success,next_due,levels_synced,error FROM inventory_stock_sync_status")} if exists else {}
    return {'interval_hours': settings.INVENTORY_STOCK_SYNC_HOURS,
            'stores': [saved.get(store, {'store': store, 'status': 'pending', 'last_success': None}) for store in configured_stores(conn)]}


def sync_due_stores():
    from database import get_db
    from sync_store_products import sync_store_inventory_levels
    with get_db() as conn:
        stores = configured_stores(conn)
    for store in stores:
        try:
            result = sync_store_inventory_levels(store, force=False)
            if not result.get('skipped'):
                print(f"[InventoryStock] {store}: {result['levels']} location records synced")
        except Exception as exc:
            # Detailed third-party responses must not be exposed in the dashboard.
            print(f"[InventoryStock] {store}: sync failed ({type(exc).__name__}); retry in 15 minutes")
