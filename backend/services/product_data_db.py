"""Shared read-only access to the synced product catalog in data.db."""

import sqlite3
from pathlib import Path

from config import settings

_created_at_index_ready = False
_catalog_wal_ready: set[str] = set()
_catalog_dashboard_ready: set[str] = set()


def _stored_index_sql(conn: sqlite3.Connection, name: str) -> str:
    row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?",
        (name,),
    ).fetchone()
    if not row or not row[0]:
        return ""
    return " ".join(str(row[0]).split())


def _ensure_visible_list_index(conn: sqlite3.Connection) -> None:
    """Narrow index for the Products page count and the first page.

    Counting the catalogue used to read every wide `dashboard` row. The list
    filter is the visibility predicate plus the normalized vendor, so a partial
    index on exactly that pair answers both ``COUNT(*)`` and
    ``ORDER BY created_at LIMIT 50`` from the index. The predicate is rebuilt
    when the visibility rule changes, otherwise an old index would no longer
    match the query and SQLite would go back to scanning the table.
    """
    from services.dashboard_visibility import visible_sql_for

    visible = " ".join(visible_sql_for(conn).split())
    name = "idx_dashboard_visible_vendor_created"
    expected = (
        f"CREATE INDEX {name} ON dashboard "
        "(UPPER(TRIM(COALESCE(vendor, ''))), created_at) "
        f"WHERE {visible}"
    )
    if _stored_index_sql(conn, name) == expected:
        return
    conn.execute(f"DROP INDEX IF EXISTS {name}")
    conn.execute(expected)


def ensure_dashboard_created_at_index() -> None:
    """Index the columns the product list and catalog webhooks look up.

    The default page is ``ORDER BY created_at DESC LIMIT 50``, and every page
    also runs ``COUNT(*)`` with the visibility rule and a normalized vendor.
    Without these indexes SQLite reads the whole dashboard table — a second or
    more, and much longer while Shopify webhooks are scanning it too. The
    catalog connection is read-only, so the indexes are created on a separate
    writable connection, once per process.
    """
    global _created_at_index_ready
    if _created_at_index_ready:
        return
    db_path = settings.DATA_DB_PATH
    if not Path(db_path).exists():
        return
    conn = sqlite3.connect(db_path, timeout=30.0)
    try:
        conn.execute("PRAGMA busy_timeout=30000")
        # The list page filters with UPPER(TRIM(...)) and looks styles up by the
        # raw value. A plain column index cannot serve a function call, so the
        # expression indexes match the predicates the query actually runs.
        # Product-id lookups compare CAST(column AS TEXT); without an expression
        # index every inventory webhook scans the catalogue and stalls this page.
        for statement in (
            "CREATE INDEX IF NOT EXISTS idx_dashboard_created_at ON dashboard(created_at)",
            "CREATE INDEX IF NOT EXISTS idx_dashboard_style ON dashboard(style)",
            "CREATE INDEX IF NOT EXISTS idx_dashboard_vendor ON dashboard(vendor)",
            "CREATE INDEX IF NOT EXISTS idx_dashboard_style_norm ON dashboard(UPPER(TRIM(style)))",
            "CREATE INDEX IF NOT EXISTS idx_dashboard_vendor_norm ON dashboard(UPPER(TRIM(COALESCE(vendor, ''))))",
        ):
            conn.execute(statement)
        # Older catalog files can lack a store id column. Skip that index
        # instead of failing the products page.
        for column in ("tdo_product_id", "wdo_product_id", "kos_product_id", "im_product_id"):
            try:
                conn.execute(
                    "CREATE INDEX IF NOT EXISTS "
                    f"idx_dashboard_{column}_text ON dashboard(CAST({column} AS TEXT))"
                )
            except sqlite3.OperationalError as exc:
                print(f"[Products] {column} index skipped: {exc}")
        try:
            _ensure_visible_list_index(conn)
        except sqlite3.Error as exc:
            print(f"[Products] Visible list index skipped: {exc}")
        if conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='products'"
        ).fetchone():
            columns = {row[1] for row in conn.execute("PRAGMA table_info(products)")}
            for column in ("shopify_published_at", "shopify_updated_at"):
                if column not in columns:
                    conn.execute(f"ALTER TABLE products ADD COLUMN {column} TEXT")
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_products_store_status_vendor "
                "ON products(store_name, status, vendor)"
            )
        conn.commit()
        _created_at_index_ready = True
    finally:
        conn.close()


def open_product_data_db() -> sqlite3.Connection:
    db_path = settings.DATA_DB_PATH
    if not Path(db_path).exists():
        raise RuntimeError(f"data.db not found at {db_path}")

    conn = sqlite3.connect(db_path, timeout=30.0)
    conn.row_factory = sqlite3.Row
    resolved = str(Path(db_path).resolve())
    # WAL is persistent, and this connection is about to be marked read-only.
    # Set the mode once per process, before query_only, then skip it.
    if resolved not in _catalog_wal_ready:
        conn.execute("PRAGMA journal_mode=WAL")
        _catalog_wal_ready.add(resolved)
    conn.execute("PRAGMA busy_timeout=30000")
    conn.execute("PRAGMA cache_size=-32768")
    conn.execute("PRAGMA temp_store=MEMORY")
    conn.execute("PRAGMA mmap_size=268435456")
    conn.execute("PRAGMA query_only=ON")
    if resolved not in _catalog_dashboard_ready:
        if not conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'dashboard'"
        ).fetchone():
            conn.close()
            raise RuntimeError(
                f"data.db at {db_path} does not contain the required dashboard table"
            )
        _catalog_dashboard_ready.add(resolved)
    return conn
