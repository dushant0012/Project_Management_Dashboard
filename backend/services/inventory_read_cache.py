"""Bounded, process-local Inventory projections, invalidated by SQLite commits.

Transactional source counters avoid invalidation by unrelated background writes.
Read-only observers track the separate product database. Writes bypass caching.
"""
from collections import OrderedDict
from contextlib import contextmanager
from copy import deepcopy
from pathlib import Path
import sqlite3
import threading
import time

SOURCE_TABLES = {
    "catalog": ("product_variants",),
    "availability": ("product_variants", "inventory_workspace_settings", "inventory_workspace_mappings", "shopify_inventory_levels", "inventory_workspace_stock_snapshots", "inventory_workspace_vendor_reports", "inventory_workspace_issues"),
    "receiving": ("product_variants", "inventory_workspace_settings", "inventory_workspace_receipts", "inventory_workspace_receipt_sources", "inventory_workspace_receiving_mappings", "inventory_workspace_transfer_cache", "sop_return_cases", "sop_return_children"),
    "order-cases": ("sop_oos_cases", "sop_oos_evidence", "sop_oos_source_rows", "sop_oos_investigations", "sop_oos_case_investigations", "sop_oos_tasks"),
    "vendor-health": ("product_variants", "inventory_workspace_settings", "vendor_settings", "vendor_source_files", "vendor_work_batches"),
    "shared-candidates": ("product_variants", "inventory_workspace_settings", "inventory_workspace_mappings"),
}
TRACKED_TABLES = frozenset(table for tables in SOURCE_TABLES.values() for table in tables)


def _return_projection(record):
    # Only these item keys participate in receiving identity fallback. Keeping
    # customer/raw return payloads out makes cold reads small even during sync.
    return f"""json_insert(json_extract({record},'$.physical_status',
        '$.original_obligation','$.merged_into','$.cancellation_verified'),'$[#]',json((
            SELECT json_group_array(json_object('id',json_extract(value,'$.id'),
                'variantId',json_extract(value,'$.variantId')))
            FROM json_each({record},'$.raw_payload.items') WHERE type='object')))"""


def _ensure_return_projection(conn):
    conn.execute("CREATE TABLE IF NOT EXISTS inventory_workspace_return_projection(case_id TEXT PRIMARY KEY, receiving_json TEXT NOT NULL)")
    triggers = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'iw_return_projection_%'")}
    if not all(f'iw_return_projection_{event}' in triggers for event in ('insert', 'update', 'delete')):
        # Recreated source tables must not inherit an older table's derived rows.
        conn.execute('DELETE FROM inventory_workspace_return_projection')
    for event in ("INSERT", "UPDATE", "DELETE"):
        action = "DELETE FROM inventory_workspace_return_projection WHERE case_id=OLD.id;" if event == "DELETE" else f"""
            INSERT INTO inventory_workspace_return_projection(case_id,receiving_json) VALUES(NEW.id,{_return_projection('NEW.record_json')})
            ON CONFLICT(case_id) DO UPDATE SET receiving_json=excluded.receiving_json;"""
        condition = "WHEN NEW.record_json IS NOT OLD.record_json OR NEW.id IS NOT OLD.id" if event == "UPDATE" else ""
        if event == 'UPDATE':
            action = 'DELETE FROM inventory_workspace_return_projection WHERE case_id=OLD.id AND OLD.id IS NOT NEW.id;' + action
        conn.execute(f"""CREATE TRIGGER IF NOT EXISTS iw_return_projection_{event.lower()} AFTER {event} ON sop_return_cases {condition}
            BEGIN {action} END""")
    conn.execute(f"""INSERT INTO inventory_workspace_return_projection(case_id,receiving_json)
        SELECT id,{_return_projection('record_json')} FROM sop_return_cases cases
        WHERE NOT EXISTS(SELECT 1 FROM inventory_workspace_return_projection cached WHERE cached.case_id=cases.id)""")


def ensure_schema(conn):
    """Small counters participate in the source transaction, including rollback."""
    conn.execute("CREATE TABLE IF NOT EXISTS inventory_workspace_cache_versions(name TEXT PRIMARY KEY, version INTEGER NOT NULL DEFAULT 0)")
    existing = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    for table in sorted(TRACKED_TABLES & existing):
        conn.execute("INSERT OR IGNORE INTO inventory_workspace_cache_versions(name) VALUES(?)", (table,))
        for event in ("INSERT", "UPDATE", "DELETE"):
            conn.execute(f"""CREATE TRIGGER IF NOT EXISTS iw_cache_{table}_{event.lower()} AFTER {event} ON {table}
                BEGIN UPDATE inventory_workspace_cache_versions SET version=version+1 WHERE name='{table}'; END""")
    if 'sop_return_cases' in existing:
        _ensure_return_projection(conn)


def schema_ready(conn):
    names = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type IN ('table','trigger')")}
    projection_ready = 'sop_return_cases' not in names or ('inventory_workspace_return_projection' in names and all(f'iw_return_projection_{event}' in names for event in ('insert', 'update', 'delete')))
    return projection_ready and "inventory_workspace_cache_versions" in names and all(
        f"iw_cache_{table}_{event}" in names for table in TRACKED_TABLES & names for event in ("insert", "update", "delete"))


class InventoryReadCache:
    def __init__(self, max_entries=12, max_databases=4):
        self.max_entries = max_entries
        self.max_databases = max_databases
        self._lock = threading.RLock()
        self._observers = OrderedDict()
        self._entries = OrderedDict()
        self._building = {}
        self._epoch = 0

    def _version(self, path):
        path = Path(path).resolve()
        stat = path.stat()
        identity = (stat.st_dev, stat.st_ino, getattr(stat, 'st_birthtime_ns', None))
        key = str(path)
        with self._lock:
            observer = self._observers.get(key)
            if observer is None or observer[0] != identity:
                if observer:
                    observer[1].close()
                connection = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, check_same_thread=False, timeout=1)
                connection.execute("PRAGMA query_only=ON")
                self._epoch += 1
                observer = (identity, connection, self._epoch)
                self._observers[key] = observer
            self._observers.move_to_end(key)
            version = observer[1].execute("PRAGMA data_version").fetchone()[0]
            while len(self._observers) > self.max_databases:
                self._observers.popitem(last=False)[1][1].close()
            return (key, observer[2], version)

    def revision(self, conn, dependencies=(), tables=None):
        # A transaction may intentionally see an older snapshot or uncommitted
        # edits. Such callers must always read their own connection directly.
        if conn.in_transaction or conn.total_changes:
            return None
        databases = list(conn.execute("PRAGMA database_list"))
        path = next((row[2] for row in databases if row[1] == "main"), "")
        if not path or any(row[1] not in {"main", "temp"} for row in databases):
            return None
        try:
            if tables is None:
                main = self._version(path)
            else:
                placeholders = ','.join('?' for _ in tables)
                existing = {row[0] for row in conn.execute(f"SELECT name FROM sqlite_master WHERE type='table' AND name IN ({placeholders})", tables)}
                versions = dict(conn.execute(f"SELECT name,version FROM inventory_workspace_cache_versions WHERE name IN ({placeholders})", tables))
                triggers = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'iw_cache_%'")}
                if not existing.issubset(versions) or any(f"iw_cache_{table}_{event}" not in triggers for table in existing for event in ("insert", "update", "delete")):
                    return None
                # The observer epoch also protects against a database file being
                # replaced while retaining identical schema/counter values.
                observed = self._version(path)
                main = (observed[0], observed[1], conn.execute('PRAGMA schema_version').fetchone()[0], tuple((table, versions.get(table)) for table in tables))
            return (main, *(self._version(p) for p in dependencies))
        except (OSError, sqlite3.Error):
            return None  # Caching is optional; source reads retain their errors.

    @contextmanager
    def _flight(self, key):
        with self._lock:
            flight = self._building.setdefault(key, [threading.Lock(), 0])
            flight[1] += 1
        try:
            with flight[0]:
                yield
        finally:
            with self._lock:
                flight[1] -= 1
                if not flight[1]:
                    self._building.pop(key, None)

    def read(self, conn, key, build, *, dependencies=(), ttl=30):
        tables = SOURCE_TABLES.get(key[0] if isinstance(key, tuple) else key)
        revision = self.revision(conn, dependencies, tables)
        if revision is None:
            return build()
        cache_key = (revision[0][0], key)
        # Concurrent summary/list requests share one build. Different tabs do
        # not wait behind one global lock while their sources are read.
        with self._flight(cache_key):
            revision = self.revision(conn, dependencies, tables)
            with self._lock:
                entry = self._entries.get(cache_key)
                if revision is not None and entry and entry[0] == revision and time.monotonic() - entry[1] < ttl:
                    self._entries.move_to_end(cache_key)
                    value = entry[2]
                else:
                    value = None
            if value is not None:
                return deepcopy(value)
            value = build()
            if revision is not None and revision == self.revision(conn, dependencies, tables):
                stored = deepcopy(value)
                with self._lock:
                    self._entries[cache_key] = (revision, time.monotonic(), stored)
                    self._entries.move_to_end(cache_key)
                    while len(self._entries) > self.max_entries:
                        self._entries.popitem(last=False)
            return value

    def close(self):
        with self._lock:
            for _, connection, _ in self._observers.values():
                connection.close()
            self._observers.clear()
            self._entries.clear()
            self._building.clear()


read_cache = InventoryReadCache()
