"""Pick Desk tables (spec section 3), adapted to SQLite.

Call ensure_pick_desk_schema(conn) at startup. It is idempotent. Timestamps are
ISO-8601 UTC text. Enums are CHECK constraints. Rows are never hard-deleted by
application code; line_events is append-only (enforced by triggers).
"""
from __future__ import annotations

import sqlite3

SCHEMA_VERSION = 6

_SECTIONS = "('warehouse','sale','wholesale','pickup')"
_STORES = "('tdo','wdo','kos','ia','manual')"
_STATUSES = "('open','picked','oos','hold','conf','done')"
_RACK_SOURCES = "('typed','sku','memory','import')"

_STATEMENTS = (
    f"""
    CREATE TABLE IF NOT EXISTS pick_lines (
        id TEXT PRIMARY KEY,
        store TEXT NOT NULL DEFAULT 'manual' CHECK (store IN {_STORES}),
        section TEXT NOT NULL CHECK (section IN {_SECTIONS}),
        section_source TEXT NOT NULL DEFAULT 'rule' CHECK (section_source IN ('rule','person')),
        sku TEXT NOT NULL,
        style TEXT NOT NULL,
        color TEXT NOT NULL DEFAULT '',
        size TEXT NOT NULL DEFAULT '',
        order_ref TEXT NOT NULL,
        is_exchange INTEGER NOT NULL DEFAULT 0,
        channel TEXT NOT NULL,
        qty INTEGER NOT NULL DEFAULT 1 CHECK (qty BETWEEN 1 AND 99),
        rack TEXT NOT NULL DEFAULT '',
        rack_source TEXT CHECK (rack_source IS NULL OR rack_source IN {_RACK_SOURCES}),
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN {_STATUSES}),
        notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 500),
        vendor_conf TEXT NOT NULL DEFAULT '',
        pick_date TEXT NOT NULL,
        shopify_order_id INTEGER,
        shopify_line_item_id INTEGER,
        import_batch_id TEXT,
        removed_after_pick INTEGER NOT NULL DEFAULT 0,
        version INTEGER NOT NULL DEFAULT 1,
        archived_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )
    """,
    # No two non-archived lines may share (store, shopify_line_item_id).
    """
    CREATE UNIQUE INDEX IF NOT EXISTS ux_pick_lines_shopify_item
    ON pick_lines (store, shopify_line_item_id)
    WHERE archived_at IS NULL AND shopify_line_item_id IS NOT NULL
    """,
    "CREATE INDEX IF NOT EXISTS ix_pick_lines_board ON pick_lines (section, status, rack)",
    "CREATE INDEX IF NOT EXISTS ix_pick_lines_order ON pick_lines (order_ref)",
    "CREATE INDEX IF NOT EXISTS ix_pick_lines_style ON pick_lines (style)",
    "CREATE INDEX IF NOT EXISTS ix_pick_lines_sku_order ON pick_lines (sku, order_ref)",
    "CREATE INDEX IF NOT EXISTS ix_pick_lines_batch ON pick_lines (import_batch_id)",
    "CREATE INDEX IF NOT EXISTS ix_pick_lines_active ON pick_lines (archived_at, pick_date)",
    """
    CREATE TABLE IF NOT EXISTS pick_desk_line_content (
        line_id TEXT NOT NULL REFERENCES pick_lines(id),
        content_id TEXT NOT NULL CHECK (content_id IN ('subtasks','files','tags')),
        value_json TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (line_id, content_id)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS rack_memory (
        style TEXT PRIMARY KEY,
        rack TEXT NOT NULL,
        set_by TEXT,
        set_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS closeout_styles (
        style TEXT PRIMARY KEY,
        style_number TEXT NOT NULL DEFAULT '',
        color TEXT NOT NULL DEFAULT '',
        retail_price REAL,
        closeout_price REAL,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS ix_closeout_styles_upper ON closeout_styles (upper(style))",
    """
    CREATE TABLE IF NOT EXISTS import_batches (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('csv','paste','manual')),
        file_name TEXT,
        detected_format TEXT,
        column_map TEXT,
        rows_read INTEGER NOT NULL DEFAULT 0,
        rows_added INTEGER NOT NULL DEFAULT 0,
        rows_skipped_duplicate INTEGER NOT NULL DEFAULT 0,
        rows_skipped_no_sku INTEGER NOT NULL DEFAULT 0,
        undone_at TEXT,
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS line_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        line_id TEXT NOT NULL,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        field TEXT,
        old_value TEXT,
        new_value TEXT,
        at TEXT NOT NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS ix_line_events_line ON line_events (line_id, id)",
    """
    CREATE TRIGGER IF NOT EXISTS trg_line_events_no_update
    BEFORE UPDATE ON line_events
    BEGIN SELECT RAISE(ABORT, 'line_events is append-only'); END
    """,
    """
    CREATE TRIGGER IF NOT EXISTS trg_line_events_no_delete
    BEFORE DELETE ON line_events
    BEGIN SELECT RAISE(ABORT, 'line_events is append-only'); END
    """,
    """
    CREATE TABLE IF NOT EXISTS webhook_receipts (
        store TEXT NOT NULL,
        webhook_id TEXT NOT NULL,
        topic TEXT,
        received_at TEXT NOT NULL,
        processed_at TEXT,
        result TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (store, webhook_id)
    )
    """,
    # Small key/value store: per-store ingest switches, prefix lists, overrides.
    """
    CREATE TABLE IF NOT EXISTS pick_desk_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_by TEXT,
        updated_at TEXT NOT NULL
    )
    """,
    "CREATE TABLE IF NOT EXISTS pick_desk_schema_version (version INTEGER NOT NULL)",
    # Shopify webhook jobs. The receipt is written and answered first; this queue is worked after.
    """
    CREATE TABLE IF NOT EXISTS pick_desk_queue (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        store TEXT NOT NULL,
        webhook_id TEXT NOT NULL,
        topic TEXT NOT NULL,
        payload TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','done','failed')),
        attempts INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        created_at TEXT NOT NULL,
        processed_at TEXT
    )
    """,
    "CREATE INDEX IF NOT EXISTS ix_pick_desk_queue_status ON pick_desk_queue (status, id)",
    # One row per backstop pass over a store (every 15 minutes).
    """
    CREATE TABLE IF NOT EXISTS pick_desk_backstop_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        store TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        since TEXT,
        orders_seen INTEGER NOT NULL DEFAULT 0,
        lines_changed INTEGER NOT NULL DEFAULT 0,
        error TEXT
    )
    """,
    "CREATE INDEX IF NOT EXISTS ix_pick_desk_backstop_store ON pick_desk_backstop_runs (store, id)",
    # The parity report written by the one-time load from the old sheet (kept so the owner can sign it off later).
    """
    CREATE TABLE IF NOT EXISTS pick_desk_migration_reports (
        batch_id TEXT PRIMARY KEY,
        summary TEXT NOT NULL,
        csv TEXT NOT NULL,
        created_by TEXT,
        created_at TEXT NOT NULL
    )
    """,
    # Raw import files, kept 90 days so any import can be replayed (purge_expired_import_files).
    """
    CREATE TABLE IF NOT EXISTS pick_desk_import_files (
        batch_id TEXT PRIMARY KEY,
        file_name TEXT,
        content BLOB NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
    )
    """,
)

# Columns added after version 1. Added in place so an existing app.db keeps its data.
_ADDED_COLUMNS = (
    ("import_batches", "rows_skipped_invalid", "INTEGER NOT NULL DEFAULT 0"),
    ("import_batches", "rows_skipped_finished", "INTEGER NOT NULL DEFAULT 0"),
    ("pick_desk_backstop_runs", "orders_fetched", "INTEGER NOT NULL DEFAULT 0"),
    ("pick_desk_backstop_runs", "orders_total", "INTEGER"),
    ("pick_desk_backstop_runs", "lines_created", "INTEGER"),
    ("pick_desk_backstop_runs", "lines_linked", "INTEGER"),
    ("pick_desk_backstop_runs", "progress_at", "TEXT"),
)


def ensure_pick_desk_schema(conn: sqlite3.Connection) -> None:
    for statement in _STATEMENTS:
        conn.execute(statement)
    for table, column, ddl in _ADDED_COLUMNS:
        existing = {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}
        if column not in existing:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")
    row = conn.execute("SELECT version FROM pick_desk_schema_version").fetchone()
    if row is None:
        conn.execute("INSERT INTO pick_desk_schema_version (version) VALUES (?)", (SCHEMA_VERSION,))
    elif row[0] < SCHEMA_VERSION:
        conn.execute("UPDATE pick_desk_schema_version SET version = ?", (SCHEMA_VERSION,))
