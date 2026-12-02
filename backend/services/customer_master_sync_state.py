"""Durable per-store outcomes and a renewable, cross-process sync lease."""
from __future__ import annotations

import threading
import time
import uuid
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timezone

from database import background_sync_context, get_db

_owner: ContextVar[str | None] = ContextVar("customer_sync_owner", default=None)
LEASE_SECONDS = 180


def stamp():
    return datetime.now(timezone.utc).isoformat()


def assert_lease(conn):
    owner = _owner.get()
    if owner and not conn.execute(
        "SELECT 1 FROM customer_master_sync_lease WHERE id=1 AND owner=? AND expires_at>?",
        (owner, time.time()),
    ).fetchone():
        raise RuntimeError("Customer sync lease expired; refusing stale snapshot write")


@contextmanager
def sync_lease():
    owner = uuid.uuid4().hex
    with background_sync_context(), get_db() as conn:
        acquired = conn.execute("""INSERT INTO customer_master_sync_lease(id, owner, expires_at)
            VALUES(1, ?, ?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner, expires_at=excluded.expires_at
            WHERE customer_master_sync_lease.expires_at < ?""", (owner, time.time() + LEASE_SECONDS, time.time())).rowcount
    if not acquired:
        yield False
        return
    stop = threading.Event()

    def renew():
        while not stop.wait(30):
            try:
                with background_sync_context(), get_db() as conn:
                    if not conn.execute("UPDATE customer_master_sync_lease SET expires_at=? WHERE id=1 AND owner=?", (time.time() + LEASE_SECONDS, owner)).rowcount:
                        return
            except Exception:
                # The transaction fence refuses writes if renewal cannot recover
                # before expiration. No stale worker may overwrite a newer run.
                continue

    thread = threading.Thread(target=renew, name="wlist-sync-lease", daemon=True)
    thread.start()
    token = _owner.set(owner)
    try:
        yield True
    finally:
        _owner.reset(token)
        stop.set()
        thread.join(timeout=1)
        with background_sync_context(), get_db() as conn:
            conn.execute("DELETE FROM customer_master_sync_lease WHERE id=1 AND owner=?", (owner,))


def store_started(store):
    with background_sync_context(), get_db() as conn:
        assert_lease(conn)
        conn.execute("""INSERT INTO customer_master_sync_stores(store, status, started_at, run_owner)
            VALUES(?, 'running', ?, ?) ON CONFLICT(store) DO UPDATE SET
            status='running', started_at=excluded.started_at, run_owner=excluded.run_owner,
            finished_at=NULL, error=NULL""", (store, stamp(), _owner.get()))


def store_finished(store, count=0, incomplete=0, error=None):
    now = stamp()
    status = "failed" if error and not count else "partial" if incomplete or error else "complete"
    with background_sync_context(), get_db() as conn:
        assert_lease(conn)
        conn.execute("""UPDATE customer_master_sync_stores SET status=?, finished_at=?,
            last_success_at=CASE WHEN ?='complete' THEN ? ELSE last_success_at END,
            rows_synced=?, incomplete_customers=?, error=? WHERE store=?""",
            (status, now, status, now, count, incomplete, error, store))


def store_states(conn, store=None):
    where, params = ("WHERE store=?", (store.upper(),)) if store else ("", ())
    rows = [dict(row) for row in conn.execute(f"SELECT * FROM customer_master_sync_stores {where} ORDER BY store", params)]
    lease = conn.execute("SELECT owner FROM customer_master_sync_lease WHERE expires_at>?", (time.time(),)).fetchone()
    for row in rows:
        if row["status"] == "running" and (not lease or lease[0] != row.get("run_owner")):
            row.update(status="interrupted", error="Sync worker stopped before completion; retry sync")
        row.pop("run_owner", None)
    return rows
