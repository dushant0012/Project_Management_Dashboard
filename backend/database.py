"""
SQLite database setup — app tables + imported store_credentials from in_stock_3.db.

hitl.db is the dedicated database for users, authentication, and login only.
All other application data lives in app.db.
These two databases are kept completely separate to avoid lock contention
from background sync tasks.
"""
import logging
import random
import sqlite3
import time
from pathlib import Path
from contextlib import contextmanager
import contextvars
import threading
from config import settings
from services.ai_assistant_exports import ensure_ai_assistant_export_schema
from services.ai_assistant_memory import ensure_ai_assistant_memory_schema
from services.ai_assistant_sessions import ensure_ai_assistant_session_schema

logger = logging.getLogger(__name__)

# Context variable to flag if the current execution is within a background sync task.
is_background_sync = contextvars.ContextVar("is_background_sync", default=False)
_atomic_connection = contextvars.ContextVar("atomic_app_connection", default=None)


@contextmanager
def atomic_db():
    """Let existing task helpers share one transaction without nested commits."""
    with get_db(write=True) as conn:
        token = _atomic_connection.set((str(Path(settings.DB_PATH).resolve()), conn))
        try:
            yield conn
        finally:
            _atomic_connection.reset(token)

# Global lock to serialize database writes/accesses across different background sync threads.
# This avoids writer-writer lock contentions and SQLite "database is locked" errors.
_bg_sync_db_lock = threading.Lock()

# app.db is over a gigabyte. A quick_check reads the whole file, and doing that
# inside the first connection held a lock that made every API wait. The check
# now runs in the background; request connections do not scan the file.
# journal_mode=WAL is persistent. Asking for it on every connection takes a
# lock round-trip on the hot path, so each database file is switched once.
_app_db_wal_ready_paths: set[str] = set()
_user_db_wal_ready_paths: set[str] = set()

# ── hitl.db per-thread read-connection pool ───────────────────────────────
# get_user_db() used to open+close a fresh sqlite3 connection on every call.
# Auth runs on every API request (get_current_user), so N concurrent requests
# = N file opens against hitl.db. Reusing one connection per thread cuts that
# to zero for repeat callers on the same thread (Uvicorn worker, APScheduler
# thread, etc.). Pattern mirrors _read_pool_local already used for app.db.
_user_read_pool_local = threading.local()


class _UserReadLease:
    __slots__ = ("conn", "depth", "failed")

    def __init__(self, conn: sqlite3.Connection):
        self.conn = conn
        self.depth = 0
        self.failed = False


def _user_read_pool() -> dict[str, "_UserReadLease"]:
    pool = getattr(_user_read_pool_local, "pool", None)
    if pool is None:
        pool = {}
        _user_read_pool_local.pool = pool
    return pool


def _checkout_user_read() -> "_UserReadLease":
    hitl_path = str(Path(settings.DB_PATH).parent / "hitl.db")
    key = str(Path(hitl_path).resolve())
    pool = _user_read_pool()
    lease = pool.get(key)
    if lease is not None:
        try:
            lease.conn.execute("SELECT 1")
        except sqlite3.Error:
            try:
                lease.conn.close()
            except sqlite3.Error:
                pass
            pool.pop(key, None)
            lease = None
    if lease is None:
        lease = _UserReadLease(_get_user_conn())
        pool[key] = lease
    lease.depth += 1
    return lease


def _release_user_read(lease: "_UserReadLease") -> None:
    lease.depth -= 1
    if lease.depth > 0:
        return
    hitl_path = str(Path(settings.DB_PATH).parent / "hitl.db")
    key = str(Path(hitl_path).resolve())
    try:
        if lease.failed:
            lease.conn.rollback()
        else:
            lease.conn.commit()
        lease.failed = False
    except sqlite3.Error:
        try:
            lease.conn.close()
        except sqlite3.Error:
            pass
        _user_read_pool().pop(key, None)



@contextmanager
def background_sync_context():
    """Helper context manager to mark the current execution block as a background sync."""
    token = is_background_sync.set(True)
    try:
        yield
    finally:
        is_background_sync.reset(token)


# How long a request-path WRITE may wait for the write lock, and how many times
# it retries. Deliberately longer than the 8 s read budget: a read that stalls
# should fail fast and let the user retry, but a write has already been asked
# for and losing it means losing work. Still far below any sane request timeout.
_WRITE_BUSY_MS = 15000
_WRITE_RETRIES = 3


def _is_locked_error(exc: BaseException) -> bool:
    """SQLite surfaces every write-lock refusal as OperationalError text."""
    return isinstance(exc, sqlite3.OperationalError) and "locked" in str(exc).lower()


def _get_conn(db_path: str | None = None, api_read: bool = False) -> sqlite3.Connection:
    """Open a connection to app.db (or a given path). Never attaches hitl.db."""
    # API reads use a shorter timeout so they fail fast instead of hanging for
    # 60 s waiting on a background sync write-lock.  WAL mode allows concurrent
    # readers alongside a single writer, so reads don't need the global lock.
    timeout = 8.0 if api_read else 60.0
    target_path = db_path or settings.DB_PATH
    conn = sqlite3.connect(target_path, timeout=timeout)
    conn.row_factory = sqlite3.Row
    from services.customer_identity import register_sqlite_functions
    register_sqlite_functions(conn)
    resolved_path = str(Path(target_path).resolve())
    if resolved_path not in _app_db_wal_ready_paths:
        conn.execute("PRAGMA journal_mode=WAL")
        _app_db_wal_ready_paths.add(resolved_path)
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA foreign_keys=ON")
    # Keep a larger page cache and spill sorts to memory. Both are per
    # connection, so they have to be set every time one is opened. mmap lets
    # large reads come from the OS file cache instead of copying pages through
    # the SQLite heap on every query.
    conn.execute("PRAGMA cache_size=-32768")
    conn.execute("PRAGMA temp_store=MEMORY")
    conn.execute("PRAGMA mmap_size=268435456")
    # After a checkpoint, don't leave a hundreds-of-MB WAL behind. A large WAL
    # makes every later read on every page slower.
    conn.execute("PRAGMA journal_size_limit=67108864")
    busy_ms = 8000 if api_read else 60000
    conn.execute(f"PRAGMA busy_timeout={busy_ms}")
    return conn


# Read connections are reused on the thread that opened them. Opening app.db
# (more than a gigabyte) costs several milliseconds, and list endpoints open it
# more than once per request. Writes stay one-shot so a write lock is never
# left on a pooled connection. cache_size is a ceiling, not a reservation.
_read_pool_local = threading.local()


class _ReadLease:
    __slots__ = ("conn", "depth", "failed")

    def __init__(self, conn: sqlite3.Connection):
        self.conn = conn
        self.depth = 0
        self.failed = False


def _read_pool() -> dict[str, _ReadLease]:
    pool = getattr(_read_pool_local, "pool", None)
    if pool is None:
        pool = {}
        _read_pool_local.pool = pool
    return pool


def _checkout_read(db_path: str | None) -> _ReadLease:
    key = str(Path(db_path or settings.DB_PATH).resolve())
    pool = _read_pool()
    lease = pool.get(key)
    if lease is not None:
        try:
            lease.conn.execute("SELECT 1")
        except sqlite3.Error:
            try:
                lease.conn.close()
            except sqlite3.Error:
                pass
            pool.pop(key, None)
            lease = None
    if lease is None:
        lease = _ReadLease(_get_conn(db_path, api_read=True))
        pool[key] = lease
    lease.depth += 1
    return lease


def _release_read(db_path: str | None, lease: _ReadLease) -> None:
    lease.depth -= 1
    if lease.depth > 0:
        return
    key = str(Path(db_path or settings.DB_PATH).resolve())
    try:
        if lease.failed:
            lease.conn.rollback()
        else:
            lease.conn.commit()
        lease.failed = False
    except sqlite3.Error:
        try:
            lease.conn.close()
        except sqlite3.Error:
            pass
        _read_pool().pop(key, None)


@contextmanager
def _db_session(db_path: str | None, *, api_read: bool, immediate: bool, busy_ms: int | None = None):
    """One connection, one transaction. Reads reuse a thread-local connection.
    Writes are opened and closed here so the write lock cannot outlive the call."""
    if api_read and not immediate:
        lease = _checkout_read(db_path)
        conn = lease.conn
        try:
            if busy_ms is not None:
                conn.execute(f"PRAGMA busy_timeout={int(busy_ms)}")
            yield conn
        except Exception:
            lease.failed = True
            raise
        finally:
            _release_read(db_path, lease)
        return

    conn = _get_conn(db_path, api_read=api_read)
    try:
        if busy_ms is not None:
            conn.execute(f"PRAGMA busy_timeout={busy_ms}")
        if immediate:
            # Take the write lock UP FRONT. A deferred transaction that reads and
            # only then writes has to upgrade mid-flight, and by that point it is
            # holding a read snapshot another writer may already have invalidated.
            conn.execute("BEGIN IMMEDIATE")
        yield conn
        conn.commit()
    except Exception:
        try:
            conn.rollback()
        except Exception:
            pass
        raise
    finally:
        conn.close()


@contextmanager
def get_db(db_path: str | None = None, *, write: bool = False, write_timeout_ms: int | None = None):
    """Context manager for app.db. Use for all non-user application data.

    Three modes, because they have genuinely different failure budgets:

    * Background sync (is_background_sync=True) — takes the global write lock
      and an IMMEDIATE transaction, with the long 60 s budget. Serialised
      against every other background sync in this process.

    * Request-path READ (the default) — no lock, 8 s budget. WAL gives readers a
      consistent snapshot alongside one writer, so a read never queues behind a
      sync and fails fast if the database is genuinely wedged.

    * Request-path WRITE (`write=True`) — IMMEDIATE transaction, a longer 15 s
      budget, and bounded lock-acquisition retries with jittered backoff. This is the mode that
      request handlers which INSERT/UPDATE must use. Called without it, such a
      handler runs as a deferred read that upgrades to a writer partway through
      and gets a bare "database is locked" the moment a sync is mid-write —
      which is exactly how that message reached the SOP dashboard.

    A write that still cannot get the lock after its retries raises as before:
    callers whose write is optional should catch it, not silently widen the
    budget here.

    Interactive callers may opt into a shorter write_timeout_ms. This is one
    lock-acquisition attempt without the default retry loop; a caller can then
    report contention before its HTTP request times out. Other writes retain
    their existing budget.
    """
    shared = _atomic_connection.get()
    if shared and shared[0] == str(Path(db_path or settings.DB_PATH).resolve()):
        yield shared[1]
        return
    if is_background_sync.get():
        _bg_sync_db_lock.acquire()
        try:
            with _db_session(db_path, api_read=False, immediate=True) as conn:
                yield conn
        finally:
            _bg_sync_db_lock.release()
        return

    if not write:
        with _db_session(db_path, api_read=True, immediate=False) as conn:
            yield conn
        return

    if write_timeout_ms is not None:
        if write_timeout_ms < 0:
            raise ValueError("write_timeout_ms must be nonnegative")
        with _db_session(db_path, api_read=True, immediate=True, busy_ms=write_timeout_ms) as conn:
            yield conn
        return

    last_error: Exception | None = None
    for attempt in range(_WRITE_RETRIES + 1):
        entered = False
        try:
            with _db_session(db_path, api_read=True, immediate=True, busy_ms=_WRITE_BUSY_MS) as conn:
                entered = True
                yield conn
            return
        except Exception as exc:
            # Only acquisition can be retried. Once yielded, the caller's body
            # cannot be replayed by a context manager, including after a failed
            # commit. _db_session has already rolled back and closed the connection.
            if entered or not _is_locked_error(exc) or attempt == _WRITE_RETRIES:
                raise
            last_error = exc
            # Jittered backoff. Without the jitter, two handlers rejected by the
            # same sync would retry in lockstep and collide again.
            time.sleep(min(0.25 * 2 ** attempt, 2.0) * (0.5 + random.random()))
    if last_error:
        raise last_error


# Tables that have already been seen in this process. A request must not run
# CREATE TABLE just to find out the table is there: that statement takes the
# write lock even when it changes nothing, and it queues behind every sync.
_known_app_tables: set[tuple[str, str]] = set()
_known_app_tables_lock = threading.Lock()


def app_tables_exist(db_path: str | None, *names: str) -> bool:
    """True when every named table is already in app.db. Read-only, then remembered."""
    key_path = str(db_path or settings.DB_PATH)
    missing = [name for name in names if (key_path, name) not in _known_app_tables]
    if not missing:
        return True
    with get_db(db_path) as conn:
        found = {
            row[0]
            for row in conn.execute(
                f"SELECT name FROM sqlite_master WHERE type='table' AND name IN ({','.join('?' for _ in missing)})",
                missing,
            )
        }
    if not set(missing).issubset(found):
        return False
    with _known_app_tables_lock:
        _known_app_tables.update((key_path, name) for name in missing)
    return True


def remember_app_tables(db_path: str | None, *names: str) -> None:
    key_path = str(db_path or settings.DB_PATH)
    with _known_app_tables_lock:
        _known_app_tables.update((key_path, name) for name in names)


_user_schema_lock = threading.Lock()
_user_schema_ready: set[str] = set()


def _get_user_conn() -> sqlite3.Connection:
    """Open a direct connection to hitl.db (users / auth only)."""
    hitl_path = str(Path(settings.DB_PATH).parent / "hitl.db")
    conn = sqlite3.connect(hitl_path, timeout=30.0)
    conn.row_factory = sqlite3.Row
    # journal_mode is persistent. Asking for it on every login/session check
    # takes a lock round-trip, so each hitl.db file is switched once.
    resolved_hitl = str(Path(hitl_path).resolve())
    if resolved_hitl not in _user_db_wal_ready_paths:
        conn.execute("PRAGMA journal_mode=WAL")
        _user_db_wal_ready_paths.add(resolved_hitl)
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA busy_timeout=30000")
    conn.execute("PRAGMA cache_size=-8192")
    conn.execute("PRAGMA temp_store=MEMORY")
    schema_key = str(Path(hitl_path).resolve())
    try:
        if schema_key not in _user_schema_ready:
            with _user_schema_lock:
                if schema_key not in _user_schema_ready:
                    _ensure_user_connection_schema(conn)
                    conn.commit()
                    _user_schema_ready.add(schema_key)
    except Exception:
        conn.close()
        raise
    return conn


def _ensure_user_connection_schema(conn: sqlite3.Connection) -> None:
    """Run connection-era migrations once per database per process, before use.

    quick_check is intentionally removed from here: on a large hitl.db it reads
    every page and blocks the first auth request. A background REINDEX on a
    healthy database causes more harm than good; corruption surfaces naturally
    via OperationalError on the first read that touches a bad page.
    """
    conn.execute("""
        CREATE TABLE IF NOT EXISTS visibility_rules (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            section     TEXT NOT NULL,
            can_view    INTEGER NOT NULL DEFAULT 1,
            can_edit    INTEGER NOT NULL DEFAULT 0,
            can_sub_edit INTEGER NOT NULL DEFAULT 0,
            can_sub_edit_prices INTEGER NOT NULL DEFAULT 0,
            can_sub_edit_push INTEGER NOT NULL DEFAULT 0,
            can_sub_edit_details INTEGER NOT NULL DEFAULT 0,
            can_sub_edit_graphs INTEGER NOT NULL DEFAULT 0,
            can_sub_edit_inventory INTEGER NOT NULL DEFAULT 0,
            can_sub_edit_notes INTEGER NOT NULL DEFAULT 0,
            can_sub_edit_push_view_tags INTEGER NOT NULL DEFAULT 0,
            can_sub_edit_push_edit_tags INTEGER NOT NULL DEFAULT 0,
            can_sub_edit_push_view_google_label INTEGER NOT NULL DEFAULT 0,
            can_sub_edit_push_edit_google_label INTEGER NOT NULL DEFAULT 0,
            can_sub_edit_push_view_status INTEGER NOT NULL DEFAULT 0,
            can_sub_edit_push_edit_status INTEGER NOT NULL DEFAULT 0,
            can_sub_edit_push_view_price INTEGER NOT NULL DEFAULT 0,
            can_sub_edit_push_edit_price INTEGER NOT NULL DEFAULT 0,
            can_sub_edit_push_view_publish_channels INTEGER NOT NULL DEFAULT 0,
            can_sub_edit_push_edit_publish_channels INTEGER NOT NULL DEFAULT 0,
            can_sub_edit_push_view_notes INTEGER NOT NULL DEFAULT 0,
            can_sub_edit_push_edit_notes INTEGER NOT NULL DEFAULT 0,
            can_sub_view_ads_conversions INTEGER NOT NULL DEFAULT 0,
            can_sub_view_ads_order_tracking INTEGER NOT NULL DEFAULT 0,
            can_sub_view_email_klaviyo INTEGER NOT NULL DEFAULT 0,
            can_sub_view_seo_sheet_data INTEGER NOT NULL DEFAULT 0,
            can_sub_view_product_errors_inventory_update INTEGER NOT NULL DEFAULT 0,
            can_sub_view_product_errors_audit_inventory INTEGER NOT NULL DEFAULT 0,
            can_sub_view_product_errors_listing INTEGER NOT NULL DEFAULT 0,
            can_sub_view_product_errors_oos INTEGER NOT NULL DEFAULT 0,
            can_sub_view_product_errors_error_overview INTEGER NOT NULL DEFAULT 0,
            can_sub_view_product_errors_product_error INTEGER NOT NULL DEFAULT 0,
            can_sub_view_products_issues INTEGER NOT NULL DEFAULT 0,
            can_sub_view_returns_returns_redo INTEGER NOT NULL DEFAULT 0,
            can_sub_view_returns_manual_returns INTEGER NOT NULL DEFAULT 0,
            can_sub_view_customer_service_overview INTEGER NOT NULL DEFAULT 0,
            can_sub_view_w_list_wholesale_oos INTEGER NOT NULL DEFAULT 0,
            can_sub_view_designer_images INTEGER NOT NULL DEFAULT 0,
            can_sub_view_designer_option1 INTEGER NOT NULL DEFAULT 0,
            can_sub_view_designer_connections INTEGER NOT NULL DEFAULT 0,
            UNIQUE(user_id, section)
        )
    """)

    # ── Additive column migrations for visibility_rules ──────────────────────
    # Uses PRAGMA table_info once to discover existing columns, then issues only
    # the missing ALTERs. This replaces 40+ individual try/except blocks that:
    #   1. Issued a write-lock-taking ALTER even for columns that already exist
    #   2. Swallowed ALL OperationalErrors, hiding disk-full / corruption errors
    # We still catch only the "duplicate column" error variant so real errors
    # (disk full, permission denied) propagate and surface to the caller.
    _VISIBILITY_COLUMNS = [
        ("can_sub_edit",                                "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_edit_prices",                         "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_edit_push",                           "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_edit_details",                        "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_edit_graphs",                         "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_edit_inventory",                      "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_edit_notes",                          "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_edit_push_view_tags",                 "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_edit_push_edit_tags",                 "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_edit_push_view_google_label",         "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_edit_push_edit_google_label",         "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_edit_push_view_status",               "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_edit_push_edit_status",               "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_edit_push_view_price",                "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_edit_push_edit_price",                "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_edit_push_view_publish_channels",     "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_edit_push_edit_publish_channels",     "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_edit_push_view_notes",                "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_edit_push_edit_notes",                "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_view_ads_conversions",                "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_view_ads_order_tracking",             "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_view_email_klaviyo",                  "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_view_seo_sheet_data",                 "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_view_product_errors_inventory_update","INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_view_product_errors_audit_inventory", "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_view_product_errors_listing",         "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_view_product_errors_oos",             "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_view_product_errors_error_overview",  "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_view_product_errors_product_error",   "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_view_products_issues",                "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_view_returns_returns_redo",            "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_view_returns_manual_returns",          "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_view_customer_service_overview",       "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_view_w_list_wholesale_oos",            "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_view_designer_images",                "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_view_designer_connections",           "INTEGER NOT NULL DEFAULT 0"),
        ("can_sub_view_designer_option1",               "INTEGER NOT NULL DEFAULT 0"),
    ]
    existing_cols = {
        row[1]
        for row in conn.execute("PRAGMA table_info(visibility_rules)").fetchall()
    }
    for col_name, col_def in _VISIBILITY_COLUMNS:
        if col_name in existing_cols:
            continue
        try:
            conn.execute(f"ALTER TABLE visibility_rules ADD COLUMN {col_name} {col_def}")
        except sqlite3.OperationalError as exc:
            # "duplicate column name" means another process already added it;
            # any other OperationalError (disk full, locked, corrupt) re-raises.
            if "duplicate column" not in str(exc).lower():
                raise
    # Designer used to ride on the Drive grant, so everyone reaching the page
    # today holds `drive`. Splitting it into its own section would revoke the
    # page from all of them on first boot, which is a silent regression rather
    # than a permission decision — so each existing Drive rule is copied across
    # once. UNIQUE(user_id, section) makes the copy idempotent, and a rule that
    # has since been edited by hand is never overwritten.
    conn.execute("""
        INSERT OR IGNORE INTO visibility_rules (user_id, section, can_view, can_edit)
        SELECT user_id, 'designer', can_view, can_edit
        FROM visibility_rules WHERE section = 'drive'
    """)
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS user_preferences (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id     INTEGER NOT NULL,
            pref_key    TEXT NOT NULL,
            pref_value  TEXT NOT NULL,
            updated_at  TEXT DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(user_id, pref_key)
        );

        -- Per-user UI preferences (used by Products access tab and column presets)
        CREATE TABLE IF NOT EXISTS user_ui_prefs (
            user_id     INTEGER NOT NULL,
            module      TEXT NOT NULL,
            prefs       TEXT NOT NULL,
            updated_at  TEXT DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (user_id, module)
        );

    """)


@contextmanager
def get_user_db(*, write: bool = False):
    """Context manager for hitl.db.

    Used for login, signup, user CRUD, auth token validation, and visibility rules.
    User queries here use the 'users_data' table directly.

    * Default (read) mode: reuses the per-thread pooled connection so repeated
      auth checks (get_current_user runs on every request) don't each pay the
      cost of opening and closing hitl.db.
    * write=True: opens a dedicated connection with an IMMEDIATE transaction and
      closes it on exit, so write-locks are never left on a pooled connection.
    """
    if write:
        conn = _get_user_conn()
        try:
            conn.execute("BEGIN IMMEDIATE")
            yield conn
            conn.commit()
        except Exception:
            try:
                conn.rollback()
            except Exception:
                pass
            raise
        finally:
            conn.close()
        return

    # Read path: pooled per-thread connection.
    lease = _checkout_user_read()
    try:
        yield lease.conn
    except Exception:
        lease.failed = True
        raise
    finally:
        _release_user_read(lease)


@contextmanager
def get_identity_admin_db():
    """One transaction for identity, visibility, department links, and audit writes.

    app.db remains separate for ordinary requests. Administrative mutations
    attach it only for the lifetime of this transaction so a failed audit or
    manager cleanup rolls back the identity change as well.
    """
    conn = _get_user_conn()
    try:
        conn.execute("ATTACH DATABASE ? AS app_data", (str(Path(settings.DB_PATH).resolve()),))
        conn.execute("BEGIN IMMEDIATE")
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def identity_storage_table(conn) -> str:
    """Resolve the physical identity table behind the users_data API view."""
    objects = {row[0]: row[1] for row in conn.execute(
        "SELECT name, type FROM sqlite_master WHERE name IN ('users', 'users_data')"
    )}
    if objects.get("users_data") == "table":
        return "users_data"
    if objects.get("users_data") == "view" and objects.get("users") == "table":
        return "users"
    raise RuntimeError("The physical identity table is unavailable")


def resolve_user_names(user_ids) -> dict:
    """Batched authoritative name lookup from hitl.db users_data.

    hitl.db is the single source of truth for user identity (name/email/role/
    department). Returns ``{user_id: name}`` for every id found; ids absent
    from hitl.db are omitted so callers can apply their own placeholder policy.
    Missing users never fall back to the legacy app.db ``users`` table.

    Uses the per-thread pooled read connection — safe to call in a loop
    (e.g. attaching names to 100 work orders) without opening a new file
    handle per row.
    """
    ids = [int(i) for i in (user_ids or []) if i]
    if not ids:
        return {}
    placeholders = ",".join("?" for _ in ids)
    names: dict = {}
    with get_user_db() as conn:
        rows = conn.execute(
            f"SELECT id, name FROM users_data WHERE id IN ({placeholders})", ids
        ).fetchall()
    for row in rows:
        names[row["id"]] = row["name"] or ""
    return names


def resolve_user_identities(user_ids) -> dict:
    """Batched authoritative identity rows from hitl.db users_data.

    Returns ``{user_id: {id, name, email, department_id, role, is_active}}``.
    Ids absent from hitl.db are omitted (no legacy fallback). Callers that
    need email/department for notifications must use this, never app.db users.

    Uses the per-thread pooled read connection — safe to call in a loop
    without opening a new file handle per row.
    """
    ids = [int(i) for i in (user_ids or []) if i]
    if not ids:
        return {}
    placeholders = ",".join("?" for _ in ids)
    users: dict = {}
    with get_user_db() as conn:
        rows = conn.execute(
            f"SELECT id, name, email, department_id, role, is_active "
            f"FROM users_data WHERE id IN ({placeholders})", ids
        ).fetchall()
    for row in rows:
        users[row["id"]] = dict(row)
    return users


_db_maintenance_started = False


def start_db_maintenance() -> None:
    """Keep app.db's WAL from growing without bound.

    A customer sync writes order history into a multi-gigabyte file. If that
    write-ahead log is never checkpointed, every later API — W List, products,
    the menu — reads through it. This runs beside requests and never holds the
    connection lock a page is waiting on.
    """
    global _db_maintenance_started
    if _db_maintenance_started:
        return
    _db_maintenance_started = True

    def loop() -> None:
        time.sleep(20)
        while True:
            for path in (settings.DB_PATH, settings.DATA_DB_PATH):
                try:
                    conn = sqlite3.connect(path, timeout=5)
                    try:
                        conn.execute("PRAGMA busy_timeout=5000")
                        conn.execute("PRAGMA journal_size_limit=67108864")
                        result = conn.execute("PRAGMA wal_checkpoint(PASSIVE)").fetchone()
                        # result = (busy, log, checkpointed); log > 0 means WAL has pages
                        if result and result[1] > 1000:
                            logger.debug(
                                "[DB] WAL checkpoint %s: log=%s checkpointed=%s",
                                Path(path).name, result[1], result[2],
                            )
                    finally:
                        conn.close()
                except Exception as exc:
                    logger.warning("[DB] WAL checkpoint skipped for %s: %s", path, exc)
            time.sleep(120)

    threading.Thread(target=loop, name="db-wal-checkpoint", daemon=True).start()


def init_db():
    """Create all application tables and import store_credentials if needed."""
    with get_db() as conn:
        conn.execute("PRAGMA busy_timeout=10000")

        # Drop old klaviyo_messaging_engagement if it doesn't have the date column
        try:
            conn.execute("SELECT date FROM klaviyo_messaging_engagement LIMIT 1")
        except Exception:
            conn.execute("DROP TABLE IF EXISTS klaviyo_messaging_engagement")

        conn.executescript("""

        -- ── Performance & AI Reviews ─────────────────────
        CREATE TABLE IF NOT EXISTS ai_reviews_cache (
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            days INTEGER NOT NULL,
            review_text TEXT NOT NULL,
            generated_at TEXT NOT NULL,
            UNIQUE(user_id, days)
        );

        CREATE TABLE IF NOT EXISTS team_reports_cache (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            days INTEGER NOT NULL,
            team_summary TEXT NOT NULL,
            team_review TEXT NOT NULL,
            employees_json TEXT NOT NULL,
            employee_count INTEGER NOT NULL DEFAULT 0,
            generated_at TEXT NOT NULL,
            is_stale INTEGER NOT NULL DEFAULT 0,
            UNIQUE(days)
        );

        CREATE TABLE IF NOT EXISTS user_ui_prefs (
            user_id     INTEGER NOT NULL,
            module      TEXT NOT NULL,
            prefs       TEXT NOT NULL,
            updated_at  TEXT DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (user_id, module)
        );

        CREATE TABLE IF NOT EXISTS dashboard_customizations (
            dashboard_id TEXT PRIMARY KEY,
            config_json TEXT NOT NULL DEFAULT '{}',
            updated_by INTEGER,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS shipping_cost_control_connection (
            id INTEGER PRIMARY KEY CHECK(id = 1),
            spreadsheet_id TEXT NOT NULL,
            sheet_url TEXT NOT NULL,
            tabs_json TEXT NOT NULL DEFAULT '[]',
            updated_by INTEGER,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS shipping_cost_control_connections (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            spreadsheet_id TEXT NOT NULL UNIQUE,
            sheet_url TEXT NOT NULL,
            tabs_json TEXT NOT NULL DEFAULT '[]',
            is_default INTEGER NOT NULL DEFAULT 0,
            updated_by INTEGER,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS dashboard_sheet_connections (
            dashboard_id TEXT NOT NULL,
            id TEXT NOT NULL,
            name TEXT NOT NULL,
            spreadsheet_id TEXT NOT NULL,
            sheet_url TEXT NOT NULL,
            tabs_json TEXT NOT NULL DEFAULT '[]',
            is_default INTEGER NOT NULL DEFAULT 0,
            updated_by INTEGER,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (dashboard_id, id),
            UNIQUE (dashboard_id, spreadsheet_id)
        );

        CREATE TABLE IF NOT EXISTS shipping_cost_control_row_content (
            tab_title TEXT NOT NULL,
            row_number INTEGER NOT NULL,
            content_id TEXT NOT NULL,
            content_kind TEXT NOT NULL,
            value_json TEXT NOT NULL DEFAULT '{}',
            updated_by INTEGER,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (tab_title, row_number, content_id)
        );

        CREATE TABLE IF NOT EXISTS performance_snapshots (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            snapshot_date TEXT NOT NULL,
            activity_score REAL NOT NULL
        );

        CREATE TABLE IF NOT EXISTS custom_pages (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            icon TEXT DEFAULT 'TableProperties',
            template_type TEXT NOT NULL DEFAULT 'collection',
            data_source_id TEXT NOT NULL DEFAULT 'manual',
            source_type TEXT NOT NULL DEFAULT 'sheet' CHECK(source_type IN ('sheet', 'database')),
            sheet_url TEXT,
            tab_name TEXT,
            sources_json TEXT,
            filter_config TEXT,
            workspace_config TEXT NOT NULL DEFAULT '{}',
            sidebar_section TEXT,
            tools_config TEXT NOT NULL,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS custom_page_datasets (
            id TEXT PRIMARY KEY,
            page_id TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            columns_json TEXT NOT NULL DEFAULT '[]',
            default_filters_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY(page_id) REFERENCES custom_pages(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS custom_page_rows (
            id TEXT PRIMARY KEY,
            dataset_id TEXT NOT NULL,
            data_json TEXT NOT NULL DEFAULT '{}',
            created_by INTEGER,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY(dataset_id) REFERENCES custom_page_datasets(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_custom_page_rows_dataset
            ON custom_page_rows(dataset_id, created_at, id);

        -- Per-row freshness for Sheet/API-backed custom pages. Fingerprints
        -- keep no-op refreshes from falsely changing every row timestamp.
        CREATE TABLE IF NOT EXISTS custom_page_row_freshness (
            page_id TEXT NOT NULL,
            source_key TEXT NOT NULL,
            row_key TEXT NOT NULL,
            fingerprint TEXT NOT NULL,
            changed_at TEXT NOT NULL,
            PRIMARY KEY (page_id, source_key, row_key),
            FOREIGN KEY(page_id) REFERENCES custom_pages(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_custom_page_row_freshness_page
            ON custom_page_row_freshness(page_id, source_key);

        -- UI-only Sheet column types cannot be inferred from plain cell
        -- values. Store them centrally so shared/imported pages retain them.
        CREATE TABLE IF NOT EXISTS custom_page_column_metadata (
            page_id TEXT NOT NULL,
            source_key TEXT NOT NULL,
            column_name TEXT NOT NULL,
            data_type TEXT NOT NULL DEFAULT 'text',
            ui_type TEXT NOT NULL DEFAULT 'text',
            options_json TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (page_id, source_key, column_name),
            FOREIGN KEY(page_id) REFERENCES custom_pages(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_custom_page_column_metadata_page
            ON custom_page_column_metadata(page_id, source_key);

        CREATE TABLE IF NOT EXISTS custom_page_row_content (
            page_id TEXT NOT NULL,
            source_key TEXT NOT NULL,
            row_id TEXT NOT NULL,
            content_id TEXT NOT NULL,
            content_kind TEXT NOT NULL,
            value_json TEXT NOT NULL DEFAULT '{}',
            updated_by INTEGER,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (page_id, source_key, row_id, content_id),
            FOREIGN KEY(page_id) REFERENCES custom_pages(id) ON DELETE CASCADE
        );

        -- Stable operational state for the Order custom-page template. Source
        -- workbook rows remain read-only; assignments and team decisions are
        -- durable even when Sheet rows are sorted or inserted.
        CREATE TABLE IF NOT EXISTS custom_page_order_work_state (
            page_id TEXT NOT NULL,
            record_key TEXT NOT NULL,
            source_tab TEXT NOT NULL,
            order_number TEXT,
            sku TEXT,
            group_name TEXT,
            work_status TEXT NOT NULL DEFAULT 'Pending'
                CHECK(work_status IN ('Pending','In progress','Waiting','Blocked','Complete')),
            assignee_id INTEGER,
            notes TEXT NOT NULL DEFAULT '',
            source_status_snapshot TEXT NOT NULL DEFAULT '',
            updated_by INTEGER,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (page_id, record_key),
            FOREIGN KEY(page_id) REFERENCES custom_pages(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_cpow_page_status
            ON custom_page_order_work_state(page_id, work_status);
        CREATE INDEX IF NOT EXISTS idx_cpow_page_assignee
            ON custom_page_order_work_state(page_id, assignee_id);

        CREATE TABLE IF NOT EXISTS onboarding_setting_work (
            workbook_id TEXT NOT NULL,
            worksheet_id INTEGER NOT NULL,
            setting_id TEXT NOT NULL,
            content_json TEXT NOT NULL,
            PRIMARY KEY (workbook_id, worksheet_id, setting_id)
        );

        -- Checklist subtasks for items that live in a Google Sheet (health pages, Onboarding
        -- Tracker people), keyed by the sheet's own ID for the item. services/item_subtasks.py
        CREATE TABLE IF NOT EXISTS item_subtasks (
            scope TEXT NOT NULL,
            item_key TEXT NOT NULL,
            subtasks_json TEXT NOT NULL,
            updated_by TEXT,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (scope, item_key)
        );
        -- Items the team added on a health page's board column themselves (the bots' sheet is not touched).
        CREATE TABLE IF NOT EXISTS item_manual (
            id TEXT PRIMARY KEY,
            scope TEXT NOT NULL,
            column_key TEXT NOT NULL,
            title TEXT NOT NULL,
            created_by TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_item_manual_scope ON item_manual(scope);
        -- Dashboard values for such an item: title and level overrides, and linked files and tags.
        CREATE TABLE IF NOT EXISTS item_overrides (
            scope TEXT NOT NULL,
            item_key TEXT NOT NULL,
            field TEXT NOT NULL,
            value TEXT NOT NULL,
            updated_by TEXT,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (scope, item_key, field)
        );

        CREATE TABLE IF NOT EXISTS custom_page_connections (
            id TEXT PRIMARY KEY,
            page_id TEXT NOT NULL,
            name TEXT NOT NULL,
            kind TEXT NOT NULL CHECK(kind IN ('sheet', 'api', 'webhook')),
            enabled INTEGER NOT NULL DEFAULT 1,
            config_json TEXT NOT NULL DEFAULT '{}',
            secret_value TEXT,
            webhook_secret_hash TEXT,
            webhook_token TEXT,
            schedule_minutes INTEGER NOT NULL DEFAULT 0,
            sync_mode TEXT NOT NULL DEFAULT 'append' CHECK(sync_mode IN ('append', 'upsert', 'refresh')),
            unique_key TEXT,
            last_status TEXT,
            last_error TEXT,
            last_run_at TEXT,
            next_run_at TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY(page_id) REFERENCES custom_pages(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_custom_page_connections_due
            ON custom_page_connections(enabled, next_run_at);
        CREATE INDEX IF NOT EXISTS idx_custom_page_connections_page
            ON custom_page_connections(page_id);

        CREATE TABLE IF NOT EXISTS custom_page_sync_runs (
            id TEXT PRIMARY KEY,
            connection_id TEXT NOT NULL,
            trigger_type TEXT NOT NULL,
            status TEXT NOT NULL,
            rows_read INTEGER NOT NULL DEFAULT 0,
            rows_inserted INTEGER NOT NULL DEFAULT 0,
            rows_updated INTEGER NOT NULL DEFAULT 0,
            rows_skipped INTEGER NOT NULL DEFAULT 0,
            error_message TEXT,
            started_at TEXT DEFAULT CURRENT_TIMESTAMP,
            completed_at TEXT,
            FOREIGN KEY(connection_id) REFERENCES custom_page_connections(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_custom_page_sync_runs_connection
            ON custom_page_sync_runs(connection_id, started_at DESC);

        -- Listing custom-page control plane. Viktor owns connected-service
        -- execution; these tables keep the reviewed facts and durable evidence.
        CREATE TABLE IF NOT EXISTS listing_intake_batches (
            id TEXT PRIMARY KEY,
            page_id TEXT NOT NULL,
            vendor TEXT NOT NULL,
            owner TEXT NOT NULL DEFAULT '',
            target_stores_json TEXT NOT NULL DEFAULT '[]',
            status TEXT NOT NULL DEFAULT 'received',
            next_action TEXT NOT NULL DEFAULT '',
            received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            published_at TEXT,
            revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
            created_by INTEGER NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY(page_id) REFERENCES custom_pages(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_listing_batches_page_status
            ON listing_intake_batches(page_id, status, received_at DESC);

        CREATE TABLE IF NOT EXISTS listing_batch_sources (
            id TEXT PRIMARY KEY,
            batch_id TEXT NOT NULL,
            source_type TEXT NOT NULL CHECK(source_type IN ('freshdesk','upload','url','image','inventory')),
            name TEXT NOT NULL DEFAULT '',
            url TEXT,
            external_id TEXT,
            content_hash TEXT,
            revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
            metadata_json TEXT NOT NULL DEFAULT '{}',
            received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY(batch_id) REFERENCES listing_intake_batches(id) ON DELETE CASCADE
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_listing_source_external_revision
            ON listing_batch_sources(batch_id, source_type, external_id, revision)
            WHERE external_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_listing_sources_batch
            ON listing_batch_sources(batch_id, received_at DESC);

        CREATE TABLE IF NOT EXISTS listing_inventory_candidates (
            id TEXT PRIMARY KEY,
            batch_id TEXT NOT NULL,
            sku TEXT NOT NULL,
            available TEXT,
            inventory_json TEXT NOT NULL DEFAULT '{}',
            source_ids_json TEXT NOT NULL DEFAULT '[]',
            match_status TEXT NOT NULL DEFAULT 'pending',
            matches_json TEXT NOT NULL DEFAULT '[]',
            error_message TEXT,
            verified_at TEXT,
            promoted_style_id TEXT,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY(batch_id) REFERENCES listing_intake_batches(id) ON DELETE CASCADE
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_listing_inventory_batch_sku
            ON listing_inventory_candidates(batch_id, sku COLLATE NOCASE);
        CREATE INDEX IF NOT EXISTS idx_listing_inventory_batch_status
            ON listing_inventory_candidates(batch_id, match_status);

        CREATE TABLE IF NOT EXISTS listing_inventory_parsed_sources (
            batch_id TEXT NOT NULL,
            source_id TEXT NOT NULL,
            content_hash TEXT,
            parsed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY(batch_id, source_id),
            FOREIGN KEY(batch_id) REFERENCES listing_intake_batches(id) ON DELETE CASCADE,
            FOREIGN KEY(source_id) REFERENCES listing_batch_sources(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS listing_styles (
            id TEXT PRIMARY KEY,
            batch_id TEXT NOT NULL,
            vendor TEXT NOT NULL,
            brand TEXT,
            style_number TEXT,
            title TEXT,
            materials TEXT,
            description TEXT,
            measurements TEXT,
            unit_cost TEXT,
            vendor_retail TEXT,
            approved_price TEXT,
            currency TEXT,
            target_store TEXT,
            classification TEXT,
            proposed_actions_json TEXT NOT NULL DEFAULT '[]',
            verification_evidence_json TEXT NOT NULL DEFAULT '[]',
            status TEXT NOT NULL DEFAULT 'received',
            missing_fields_json TEXT NOT NULL DEFAULT '[]',
            provenance_json TEXT NOT NULL DEFAULT '{}',
            shopify_product_id TEXT,
            live_url TEXT,
            version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY(batch_id) REFERENCES listing_intake_batches(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_listing_styles_batch_status
            ON listing_styles(batch_id, status);
        CREATE INDEX IF NOT EXISTS idx_listing_styles_number
            ON listing_styles(style_number COLLATE NOCASE);

        CREATE TABLE IF NOT EXISTS listing_variants (
            id TEXT PRIMARY KEY,
            style_id TEXT NOT NULL,
            sku TEXT,
            color TEXT,
            size TEXT,
            shopify_variant_id TEXT,
            match_status TEXT,
            provenance_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY(style_id) REFERENCES listing_styles(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_listing_variants_style
            ON listing_variants(style_id);
        CREATE INDEX IF NOT EXISTS idx_listing_variants_sku
            ON listing_variants(sku COLLATE NOCASE);

        CREATE TABLE IF NOT EXISTS listing_images (
            id TEXT PRIMARY KEY,
            style_id TEXT NOT NULL,
            variant_id TEXT,
            source_id TEXT,
            color TEXT,
            url TEXT NOT NULL,
            thumbnail_url TEXT,
            usage_approved INTEGER NOT NULL DEFAULT 0 CHECK(usage_approved IN (0,1)),
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY(style_id) REFERENCES listing_styles(id) ON DELETE CASCADE,
            FOREIGN KEY(variant_id) REFERENCES listing_variants(id) ON DELETE SET NULL,
            FOREIGN KEY(source_id) REFERENCES listing_batch_sources(id) ON DELETE SET NULL
        );
        CREATE INDEX IF NOT EXISTS idx_listing_images_style
            ON listing_images(style_id, sort_order, id);

        CREATE TABLE IF NOT EXISTS listing_batch_runs (
            id TEXT PRIMARY KEY,
            batch_id TEXT NOT NULL,
            stage TEXT NOT NULL,
            batch_revision INTEGER NOT NULL,
            idempotency_key TEXT NOT NULL UNIQUE,
            status TEXT NOT NULL DEFAULT 'starting',
            provider_status TEXT NOT NULL DEFAULT 'starting',
            viktor_thread_id TEXT,
            viktor_run_id TEXT UNIQUE,
            request_json TEXT NOT NULL,
            result_json TEXT,
            error_message TEXT,
            parent_run_id TEXT,
            plan_hash TEXT,
            approval_status TEXT,
            approved_scope_json TEXT,
            reviewed_by INTEGER,
            reviewed_at TEXT,
            rejection_reason TEXT,
            created_by INTEGER NOT NULL,
            started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            finished_at TEXT,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY(batch_id) REFERENCES listing_intake_batches(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_listing_runs_batch
            ON listing_batch_runs(batch_id, started_at DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_listing_runs_one_active_batch
            ON listing_batch_runs(batch_id) WHERE status IN ('starting','running');

        CREATE TABLE IF NOT EXISTS custom_page_webhook_events (
            id TEXT PRIMARY KEY,
            connection_id TEXT NOT NULL,
            provider_event_id TEXT,
            payload_json TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            error_message TEXT,
            received_at TEXT DEFAULT CURRENT_TIMESTAMP,
            processed_at TEXT,
            FOREIGN KEY(connection_id) REFERENCES custom_page_connections(id) ON DELETE CASCADE
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_custom_page_webhook_event_dedupe
            ON custom_page_webhook_events(connection_id, provider_event_id)
            WHERE provider_event_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_custom_page_webhook_events_recent
            ON custom_page_webhook_events(connection_id, received_at);

        -- ── Data Migration ───────────────────────────────
        CREATE TABLE IF NOT EXISTS work_orders (
            sqlid INTEGER PRIMARY KEY AUTOINCREMENT,
            display_id TEXT,
            title TEXT NOT NULL,
            description TEXT,
            priority TEXT DEFAULT 'medium',
            status TEXT DEFAULT 'pending',
            assigned_to INTEGER,
            created_by INTEGER,
            deadline TEXT,
            created_at TEXT,
            updated_at TEXT,
            is_archived INTEGER DEFAULT 0,
            recurrence_rule TEXT,
            recurrence_next_due TEXT,
            department_id INTEGER,
            imported_from TEXT,
            time_spent_minutes INTEGER DEFAULT 0,
            pending_reason TEXT,
            started_at TEXT,
            completed_at TEXT,
            actual_time_minutes INTEGER DEFAULT 0,
            amount_target REAL DEFAULT 0,
            amount_done REAL DEFAULT 0,
            amount_unit TEXT,
            progress_percent REAL DEFAULT 0,
            task_id INTEGER
        );

        CREATE TABLE IF NOT EXISTS work_order_assignees (
            work_order_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            PRIMARY KEY (work_order_id, user_id)
        );

        CREATE TABLE IF NOT EXISTS work_order_custom_assignees (
            work_order_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            PRIMARY KEY (work_order_id, name)
        );

        INSERT OR IGNORE INTO work_order_assignees (work_order_id, user_id)
        SELECT sqlid, assigned_to FROM work_orders WHERE assigned_to IS NOT NULL;

        -- ── Product cache (from Google Sheets) ───────────
        CREATE TABLE IF NOT EXISTS product_cache (
            id                  INTEGER PRIMARY KEY AUTOINCREMENT,
            style_number        TEXT UNIQUE NOT NULL,
            product_url         TEXT,
            admin_link          TEXT,
            date_created        TEXT,
            vendor              TEXT,
            page_views_90d      INTEGER,
            units_sold_90d      INTEGER,
            views_per_unit      TEXT,
            conversion_rate     REAL,
            return_rate_90d     REAL,
            current_target_tags TEXT,
            other_tags          TEXT,
            anomalies           TEXT,
            suggested_tag_action TEXT,
            frank_approval      TEXT,
            listing_notes       TEXT,
            blog_sync_status    TEXT,
            monitoring_status   TEXT,
            last_updated        TEXT,
            cached_at           TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_pc_style ON product_cache(style_number);
        CREATE INDEX IF NOT EXISTS idx_pc_vendor ON product_cache(vendor);

        -- ── Product notes ────────────────────────────────
        CREATE TABLE IF NOT EXISTS product_notes (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            style_number    TEXT NOT NULL,
            user_id         INTEGER NOT NULL DEFAULT 0,
            note            TEXT,
            updated_at      TEXT DEFAULT (datetime('now')),
            updated_by      TEXT,
            UNIQUE(style_number, user_id)
        );

        -- ── Product costs (Ferzan admin only) ─────────────
        CREATE TABLE IF NOT EXISTS product_costs (
            style_number    TEXT PRIMARY KEY,
            cost            REAL,
            updated_at      TEXT DEFAULT (datetime('now')),
            updated_by      TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_product_costs_style ON product_costs(style_number);

        -- ── Customer private notes (per-user, mirrors product_notes) ──
        CREATE TABLE IF NOT EXISTS customer_private_notes (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            customer_key    TEXT NOT NULL,
            user_id         INTEGER NOT NULL,
            note            TEXT,
            updated_at      TEXT DEFAULT (datetime('now')),
            updated_by      TEXT,
            UNIQUE(customer_key, user_id)
        );
        CREATE INDEX IF NOT EXISTS idx_cpn_user_key ON customer_private_notes(user_id, customer_key);

        -- ── Customer reach outs (W-List popup "Reach Outs" tab) ──────────
        -- Shared across the team, not per-user: several team members log
        -- their own outreach against the SAME customer, which is what the
        -- tab's own banner promises. Keyed by customer_key exactly like
        -- customer_private_notes above (trimmed customer_name).
        CREATE TABLE IF NOT EXISTS customer_reach_outs (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            customer_key    TEXT NOT NULL,
            occurred_at     TEXT NOT NULL,
            author_name     TEXT NOT NULL,
            channel         TEXT NOT NULL,
            worked          INTEGER NOT NULL DEFAULT 0,
            outcome         TEXT,
            notes           TEXT,
            user_id         INTEGER NOT NULL DEFAULT 0,
            created_at      TEXT DEFAULT (datetime('now')),
            created_by      TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_cro_key ON customer_reach_outs(customer_key, occurred_at DESC);

        -- ── Drafted-order detail cache ───────────────────────────────────
        -- A paid wholesale draft reaches Shopify as ONE custom line, so the
        -- 47 garments behind it live only in the draft itself and the payment
        -- history only in the order. Both are read from Shopify once and kept
        -- here, because the popup must paint from local disk rather than wait
        -- on two network round-trips every time it is opened.
        -- `order_name` is part of the key: several orders can pay one draft
        -- (a deposit and a balance), and each has its own payment history.
        CREATE TABLE IF NOT EXISTS customer_draft_cache (
            store       TEXT NOT NULL,
            draft_ref   TEXT NOT NULL,
            order_name  TEXT NOT NULL DEFAULT '',
            payload     TEXT NOT NULL,
            fetched_at  TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (store, draft_ref, order_name)
        );
        CREATE INDEX IF NOT EXISTS idx_cdc_fetched ON customer_draft_cache(fetched_at);

        -- ── SOP Activity: per-day counts and per-row owner ───────────────
        -- The Activity tab's day cells used to live in localStorage, which
        -- means per-browser and invisible to the rest of the team. A daily
        -- count is a shared record of work done, so it belongs here.
        -- `row_key` is the activity row (the task, or one of its subtasks).
        CREATE TABLE IF NOT EXISTS sop_activity_daily (
            sop_task_key TEXT NOT NULL,
            row_key      TEXT NOT NULL,
            day          TEXT NOT NULL,          -- YYYY-MM-DD, the real date
            count        INTEGER NOT NULL DEFAULT 0,
            updated_at   TEXT DEFAULT (datetime('now')),
            updated_by   TEXT,
            PRIMARY KEY (sop_task_key, row_key, day)
        );
        CREATE INDEX IF NOT EXISTS idx_sop_activity_daily_task
            ON sop_activity_daily(sop_task_key, day);

        CREATE TABLE IF NOT EXISTS sop_activity_owner (
            sop_task_key TEXT NOT NULL,
            row_key      TEXT NOT NULL,
            owner        TEXT NOT NULL DEFAULT '',
            -- The Activity frequency ("Daily Count", "Daily", ...). It used to
            -- live in localStorage while the component RESET it from the sheet
            -- on every open, so choosing Daily Count and refreshing put the
            -- checkboxes back and the counts became invisible. Stored per row,
            -- empty meaning "use whatever the sheet says".
            frequency    TEXT NOT NULL DEFAULT '',
            updated_at   TEXT DEFAULT (datetime('now')),
            updated_by   TEXT,
            PRIMARY KEY (sop_task_key, row_key)
        );

        -- Extra Reach Outs assignees: people who should appear in the
        -- "Assigned" dropdown but are not rows in users_data (freelancers,
        -- agency contacts, a colleague without a login yet). Team-shared and
        -- customer-independent, so a name added once is offered everywhere.
        -- `name_key` is the lower-cased name and carries the UNIQUE, so the
        -- same person cannot be added twice under different casing.
        -- Extra Reach Outs channels, alongside the five built in ones.
        CREATE TABLE IF NOT EXISTS customer_reach_out_channels (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            key         TEXT NOT NULL UNIQUE,
            label       TEXT NOT NULL,
            created_at  TEXT DEFAULT (datetime('now')),
            created_by  TEXT
        );

        -- ── RECYCLE BIN ──────────────────────────────────────────────
        -- Every deletion anywhere in the dashboard lands here first, so no
        -- action a person takes in anger or by accident is unrecoverable.
        --
        -- `payload` is the deleted thing in full, as JSON. That is what makes
        -- RESTORE possible without this table knowing anything about tools,
        -- components, reach outs or accounts: whoever deletes something hands
        -- over enough to put it back, and the restorer hands it to the same
        -- code that would have created it.
        --
        -- `actor_*` is captured at DELETE time and never joined at read time.
        -- An account that is itself deleted later must not erase the record of
        -- what it did — the whole point of this table is that history survives
        -- the people in it.
        CREATE TABLE IF NOT EXISTS recycle_bin (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            -- What KIND of thing: "tool", "component", "reach_out", "column",
            -- "outcome", "channel", "user", ... Free text on purpose, so a new
            -- deletable thing needs no migration here.
            entity_type   TEXT NOT NULL,
            -- Its own id in its own table, as text so any key shape fits.
            entity_id     TEXT NOT NULL,
            -- What to show a human in the list, decided by the deleter, who is
            -- the only one who still knows ("Sheet View on Overview 2").
            label         TEXT NOT NULL,
            -- Where it lived, for grouping: "W-List", "SOP", "Designer"...
            surface       TEXT,
            payload       TEXT NOT NULL,
            actor_id      INTEGER,
            actor_name    TEXT,
            actor_email   TEXT,
            actor_role    TEXT,
            deleted_at    TEXT DEFAULT (datetime('now')),
            -- Set when the item is put back, so the bin keeps the whole story
            -- rather than losing the row on restore.
            restored_at   TEXT,
            restored_by   TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_recycle_actor ON recycle_bin(actor_email);
        CREATE INDEX IF NOT EXISTS idx_recycle_when  ON recycle_bin(deleted_at DESC);
        CREATE INDEX IF NOT EXISTS idx_recycle_type  ON recycle_bin(entity_type);
        CREATE INDEX IF NOT EXISTS idx_recycle_state ON recycle_bin(restored_at, deleted_at DESC);

        -- Team-shared title overrides. A renamed box reads the same for
        -- everyone, unlike `user_preferences`, which is per person. Keyed by a
        -- surface key (e.g. `wlist.customerDetails`) holding a JSON map of
        -- field id -> title, so one row covers a whole panel and a rename is a
        -- single write rather than one row per label.
        CREATE TABLE IF NOT EXISTS shared_labels (
            label_key   TEXT PRIMARY KEY,
            label_value TEXT NOT NULL,
            updated_at  TEXT DEFAULT (datetime('now')),
            updated_by  TEXT
        );

        -- Team-shared custom columns for dashboard tables (routes/panel_columns.py).
        -- One row per column per panel; values are one row per cell so two
        -- people editing different cells never overwrite each other.
        CREATE TABLE IF NOT EXISTS panel_custom_columns (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            panel_key    TEXT NOT NULL,
            label        TEXT NOT NULL,
            col_type     TEXT NOT NULL CHECK(col_type IN ('text','date','dropdown')),
            options_json TEXT NOT NULL DEFAULT '[]',
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_by   TEXT,
            created_at   TEXT NOT NULL DEFAULT (datetime('now')),
            archived_at  TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_panel_custom_columns_panel
            ON panel_custom_columns(panel_key, archived_at, sort_order);
        CREATE TABLE IF NOT EXISTS panel_custom_values (
            column_id  INTEGER NOT NULL REFERENCES panel_custom_columns(id) ON DELETE CASCADE,
            row_key    TEXT NOT NULL,
            value      TEXT NOT NULL DEFAULT '',
            updated_by TEXT,
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (column_id, row_key)
        );

        -- Extra Reach Outs outcomes ("What happened?"), alongside the five
        -- built in ones. Same shape and same rules as the channels table above:
        -- team-shared, keyed so a relabel never orphans rows already recorded,
        -- and the built-ins are not stored here so they can never be deleted.
        CREATE TABLE IF NOT EXISTS customer_reach_out_outcomes (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            key         TEXT NOT NULL UNIQUE,
            label       TEXT NOT NULL,
            created_at  TEXT DEFAULT (datetime('now')),
            created_by  TEXT
        );

        CREATE TABLE IF NOT EXISTS customer_reach_out_assignees (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            name        TEXT NOT NULL,
            name_key    TEXT NOT NULL UNIQUE,
            created_at  TEXT DEFAULT (datetime('now')),
            created_by  TEXT
        );

        -- Redo returns data (manual sync; dashboard reads from DB)
        CREATE TABLE IF NOT EXISTS redo_return_orders (
            order_id       TEXT PRIMARY KEY,
            order_number   TEXT,
            customer_email TEXT,
            status         TEXT,
            order_date     TEXT,
            updated_at     TEXT,
            raw_json       TEXT,
            synced_at      TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_rro_updated_at ON redo_return_orders(updated_at);
        CREATE INDEX IF NOT EXISTS idx_rro_order_date ON redo_return_orders(order_date);

        CREATE TABLE IF NOT EXISTS redo_return_items (
            item_key       TEXT PRIMARY KEY,
            order_id       TEXT NOT NULL,
            order_number   TEXT,
            return_date    TEXT,
            product_name   TEXT,
            product_id     TEXT,
            variant_name   TEXT,
            sku            TEXT,
            style          TEXT,
            size           TEXT,
            quantity       INTEGER DEFAULT 0,
            price          REAL,
            currency       TEXT,
            customer_email TEXT,
            reason         TEXT,
            status         TEXT,
            raw_json       TEXT,
            synced_at      TEXT DEFAULT (datetime('now')),
            FOREIGN KEY(order_id) REFERENCES redo_return_orders(order_id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_rri_return_date ON redo_return_items(return_date);
        CREATE INDEX IF NOT EXISTS idx_rri_style ON redo_return_items(style);
        CREATE INDEX IF NOT EXISTS idx_rri_order_id ON redo_return_items(order_id);
        CREATE INDEX IF NOT EXISTS idx_rri_reason ON redo_return_items(reason);

        CREATE TABLE IF NOT EXISTS redo_sync_state (
            key        TEXT PRIMARY KEY,
            value      TEXT,
            updated_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS redo_return_ranges (
            range_key     TEXT PRIMARY KEY,
            start_date    TEXT NOT NULL,
            end_date      TEXT NOT NULL,
            days          INTEGER,
            synced_at     TEXT NOT NULL,
            orders_seen   INTEGER DEFAULT 0,
            items_written INTEGER DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_rrr_dates ON redo_return_ranges(start_date, end_date);

        CREATE TABLE IF NOT EXISTS redo_return_range_items (
            range_key TEXT NOT NULL,
            item_key  TEXT NOT NULL,
            PRIMARY KEY(range_key, item_key),
            FOREIGN KEY(range_key) REFERENCES redo_return_ranges(range_key) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_rrri_item_key ON redo_return_range_items(item_key);

        CREATE TABLE IF NOT EXISTS redo_return_reasons (
            reason_item_id    TEXT PRIMARY KEY,
            return_id         TEXT NOT NULL,
            external_order_id TEXT,
            order_number      TEXT,
            sku               TEXT,
            reason            TEXT,
            reasons_json      TEXT,
            customer_comment  TEXT,
            status            TEXT,
            return_status     TEXT,
            return_type       TEXT,
            created_at        TEXT,
            updated_at        TEXT,
            synced_at         TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_rdr_sku ON redo_return_reasons(sku);
        CREATE INDEX IF NOT EXISTS idx_rdr_return_id ON redo_return_reasons(return_id);
        CREATE INDEX IF NOT EXISTS idx_rdr_ext_order ON redo_return_reasons(external_order_id);
        CREATE INDEX IF NOT EXISTS idx_rdr_updated ON redo_return_reasons(updated_at);

        CREATE TABLE IF NOT EXISTS shopify_sold_order_ranges (
            range_key   TEXT PRIMARY KEY,
            store_name  TEXT NOT NULL,
            start_date  TEXT NOT NULL,
            end_date    TEXT NOT NULL,
            sold_orders INTEGER NOT NULL DEFAULT 0,
            fetched_at  TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ssor_dates ON shopify_sold_order_ranges(start_date, end_date);

        -- ── Product to-dos ───────────────────────────────
        CREATE TABLE IF NOT EXISTS product_todos (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            style_number    TEXT NOT NULL,
            product_url     TEXT,
            text            TEXT NOT NULL,
            completed       INTEGER DEFAULT 0,
            created_at      TEXT DEFAULT (datetime('now')),
            completed_at    TEXT,
            created_by      TEXT
        );

        -- ── Internal tags (local dashboard only) ─────────
        CREATE TABLE IF NOT EXISTS internal_product_tags (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            style_number    TEXT NOT NULL,
            tag             TEXT NOT NULL,
            created_at      TEXT DEFAULT (datetime('now')),
            UNIQUE(style_number, tag)
        );
        CREATE INDEX IF NOT EXISTS idx_internal_tags_style ON internal_product_tags(style_number);
        CREATE INDEX IF NOT EXISTS idx_internal_tags_tag ON internal_product_tags(tag);

        -- ── Shopify push queue ───────────────────────────
        CREATE TABLE IF NOT EXISTS shopify_queue (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            style_number    TEXT NOT NULL,
            admin_link      TEXT NOT NULL,
            action_type     TEXT NOT NULL,  -- tag_add, tag_remove, price_update, status_update
            payload         TEXT,           -- JSON
            actor_user_id   INTEGER,
            status          TEXT NOT NULL DEFAULT 'pending',
            result_message  TEXT,
            created_at      TEXT DEFAULT (datetime('now')),
            processed_at    TEXT
        );

        -- ── Viktor product work log ──
        CREATE TABLE IF NOT EXISTS viktor_product_activity (
            id                INTEGER PRIMARY KEY AUTOINCREMENT,
            request_id        TEXT NOT NULL UNIQUE,
            catalog_row_id    INTEGER NOT NULL,
            style             TEXT NOT NULL,
            vendor            TEXT,
            image_url         TEXT,
            product_url       TEXT,
            total_inventory   INTEGER,
            store_statuses    TEXT NOT NULL DEFAULT '{}',
            action_type       TEXT NOT NULL,
            action_label      TEXT NOT NULL,
            section           TEXT NOT NULL,
            status            TEXT NOT NULL DEFAULT 'queued',
            storefronts       TEXT NOT NULL DEFAULT '[]',
            instructions      TEXT,
            approval_first    INTEGER NOT NULL DEFAULT 0,
            policy_version    TEXT,
            request_payload   TEXT NOT NULL DEFAULT '{}',
            result_summary    TEXT,
            result_json       TEXT,
            error_message     TEXT,
            conversation_id   INTEGER,
            viktor_thread_id  TEXT,
            viktor_run_id     TEXT,
            provider_status   TEXT,
            requires_action_prompt TEXT,
            duration_ms       INTEGER,
            credits           REAL,
            cost_usd          REAL,
            cost_source       TEXT,
            created_by        INTEGER NOT NULL,
            created_by_name   TEXT,
            updated_by        INTEGER,
            created_at        TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at        TEXT NOT NULL DEFAULT (datetime('now')),
            started_at        TEXT,
            finished_at       TEXT,
            completed_at      TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_vpa_section_created
            ON viktor_product_activity(section, created_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_vpa_status_created
            ON viktor_product_activity(status, created_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_vpa_catalog_created
            ON viktor_product_activity(catalog_row_id, created_at DESC, id DESC);

        CREATE TABLE IF NOT EXISTS viktor_product_activity_attempts (
            id                  INTEGER PRIMARY KEY AUTOINCREMENT,
            activity_id         INTEGER NOT NULL REFERENCES viktor_product_activity(id),
            attempt_number      INTEGER NOT NULL,
            operation           TEXT NOT NULL,
            viktor_run_id       TEXT NOT NULL,
            status              TEXT NOT NULL DEFAULT 'queued',
            request_latency_ms  INTEGER,
            latency_ms          INTEGER,
            input_tokens        INTEGER NOT NULL DEFAULT 0,
            output_tokens       INTEGER NOT NULL DEFAULT 0,
            usage_reported      INTEGER NOT NULL DEFAULT 0,
            credits             REAL,
            cost_usd            REAL,
            cost_source         TEXT,
            error_message       TEXT,
            started_at          TEXT NOT NULL DEFAULT (datetime('now')),
            completed_at        TEXT,
            UNIQUE(activity_id, attempt_number),
            UNIQUE(viktor_run_id)
        );
        CREATE INDEX IF NOT EXISTS idx_vpaa_activity
            ON viktor_product_activity_attempts(activity_id, attempt_number);

        -- ── Viktor Listing Queue sheet snapshot ──
        CREATE TABLE IF NOT EXISTS viktor_listing_queue_items (
            id                      INTEGER PRIMARY KEY AUTOINCREMENT,
            source_key              TEXT NOT NULL UNIQUE,
            batch_id                TEXT NOT NULL,
            queue_id                TEXT NOT NULL,
            source_file             TEXT NOT NULL,
            source_row              TEXT NOT NULL,
            vendor                  TEXT,
            sku                     TEXT,
            style                   TEXT,
            color                   TEXT,
            size                    TEXT,
            source_quantity         TEXT,
            validation_status       TEXT,
            tdo_match_status        TEXT,
            tdo_product_variant_id  TEXT,
            current_quantity        TEXT,
            proposed_quantity       TEXT,
            reason_evidence         TEXT,
            approval_status         TEXT,
            applied_evidence        TEXT,
            raw_json                TEXT NOT NULL DEFAULT '{}',
            active                  INTEGER NOT NULL DEFAULT 1,
            first_seen_at           TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at              TEXT NOT NULL DEFAULT (datetime('now')),
            last_seen_at            TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_vlqi_active_updated
            ON viktor_listing_queue_items(active, updated_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_vlqi_style
            ON viktor_listing_queue_items(style);
        CREATE INDEX IF NOT EXISTS idx_vlqi_sku
            ON viktor_listing_queue_items(sku);
        CREATE INDEX IF NOT EXISTS idx_vlqi_queue
            ON viktor_listing_queue_items(queue_id);

        CREATE TABLE IF NOT EXISTS viktor_listing_queue_sync_state (
            id                  INTEGER PRIMARY KEY CHECK (id = 1),
            auto_enabled        INTEGER NOT NULL DEFAULT 1,
            status              TEXT NOT NULL DEFAULT 'idle',
            last_trigger        TEXT,
            last_started_at     TEXT,
            last_completed_at   TEXT,
            last_error          TEXT,
            last_total_rows     INTEGER NOT NULL DEFAULT 0,
            last_inserted       INTEGER NOT NULL DEFAULT 0,
            last_updated        INTEGER NOT NULL DEFAULT 0,
            last_unchanged      INTEGER NOT NULL DEFAULT 0,
            last_inactive       INTEGER NOT NULL DEFAULT 0,
            updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT OR IGNORE INTO viktor_listing_queue_sync_state (id, auto_enabled)
        VALUES (1, 1);

        -- ── Store credentials (synced from data.db on startup) ──
        CREATE TABLE IF NOT EXISTS store_credentials (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            store_name      TEXT UNIQUE NOT NULL,
            shop_name       TEXT,
            shop_domain     TEXT,
            client_id       TEXT,
            client_secret   TEXT,
            access_token    TEXT,
            api_version     TEXT DEFAULT '2024-04',
            last_error      TEXT,
            last_checked_at TEXT
        );

        -- ── Product variants (synced from Shopify every 4h) ──
        -- Hotyon frontend sync credentials and run history
        CREATE TABLE IF NOT EXISTS hotyon_sync_credentials (
            key        TEXT PRIMARY KEY,
            value      TEXT NOT NULL,
            is_secret  INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_by TEXT
        );

        CREATE TABLE IF NOT EXISTS hotyon_sync_runs (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            mode         TEXT NOT NULL,
            status       TEXT NOT NULL,
            started_at   TEXT DEFAULT CURRENT_TIMESTAMP,
            finished_at  TEXT,
            duration_ms  INTEGER,
            message      TEXT,
            stdout       TEXT,
            stderr       TEXT,
            triggered_by TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_hotyon_sync_runs_started ON hotyon_sync_runs(started_at DESC);
        DELETE FROM hotyon_sync_credentials
        WHERE key IN (
            'SHOPIFY_ADMIN_TOKEN',
            'SHOPIFY_CLIENT_ID',
            'SHOPIFY_CLIENT_SECRET',
            'HOTYON_API_KEY'
        );
        CREATE TABLE IF NOT EXISTS product_variants (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            store_name      TEXT NOT NULL,
            product_id      TEXT NOT NULL,
            variant_id      TEXT NOT NULL UNIQUE,
            image_id        TEXT,
            inventory_item_id TEXT,
            sku             TEXT,
            title           TEXT,
            option1         TEXT,  -- usually color
            option2         TEXT,  -- usually size
            option3         TEXT,
            price           TEXT,
            compare_at_price TEXT,
            inventory_quantity INTEGER DEFAULT 0,
            updated_at      TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_pv_product ON product_variants(product_id);
        CREATE INDEX IF NOT EXISTS idx_pv_sku ON product_variants(sku);
        CREATE INDEX IF NOT EXISTS idx_pv_product_store_lower
            ON product_variants(product_id, LOWER(store_name));
        CREATE INDEX IF NOT EXISTS idx_pv_store_inventory_item
            ON product_variants(store_name, inventory_item_id);

        CREATE TABLE IF NOT EXISTS shopify_inventory_levels (
            store_name          TEXT NOT NULL,
            inventory_item_id   TEXT NOT NULL,
            location_id         TEXT NOT NULL,
            product_id          TEXT NOT NULL,
            variant_id          TEXT,
            vendor              TEXT NOT NULL,
            available           INTEGER NOT NULL DEFAULT 0,
            shopify_updated_at  TEXT NOT NULL,
            updated_at          TEXT DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (store_name, inventory_item_id, location_id)
        );
        CREATE INDEX IF NOT EXISTS idx_sil_product
            ON shopify_inventory_levels(store_name, product_id);
        CREATE INDEX IF NOT EXISTS idx_sil_vendor
            ON shopify_inventory_levels(store_name, vendor);

        CREATE TABLE IF NOT EXISTS shopify_inventory_activity (
            id                  INTEGER PRIMARY KEY AUTOINCREMENT,
            store_name          TEXT NOT NULL,
            vendor              TEXT NOT NULL,
            inventory_item_id   TEXT NOT NULL,
            location_id         TEXT NOT NULL,
            quantity_delta      INTEGER NOT NULL,
            occurred_at         TEXT NOT NULL,
            created_at          TEXT DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_sia_vendor_time
            ON shopify_inventory_activity(store_name, vendor, occurred_at);
        CREATE INDEX IF NOT EXISTS idx_sia_vendor_created
            ON shopify_inventory_activity(store_name, vendor, created_at);

        CREATE TABLE IF NOT EXISTS shopify_vendor_inventory_metrics (
            store_name                 TEXT NOT NULL,
            vendor                     TEXT NOT NULL,
            last_meaningful_update_at   TEXT,
            updated_at                 TEXT DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (store_name, vendor)
        );

        CREATE TABLE IF NOT EXISTS shopify_webhook_receipts (
            store_name          TEXT NOT NULL,
            webhook_id          TEXT NOT NULL,
            topic               TEXT NOT NULL,
            status              TEXT NOT NULL DEFAULT 'pending',
            received_at         TEXT DEFAULT CURRENT_TIMESTAMP,
            processed_at        TEXT,
            PRIMARY KEY (store_name, webhook_id)
        );
        CREATE INDEX IF NOT EXISTS idx_shopify_webhook_receipts_received
            ON shopify_webhook_receipts(received_at);

        -- ── Product images (synced from Shopify every 4h) ────
        CREATE TABLE IF NOT EXISTS product_images (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            store_name      TEXT NOT NULL,
            product_id      TEXT NOT NULL,
            image_id        TEXT NOT NULL UNIQUE,
            src             TEXT,
            alt             TEXT,
            position        INTEGER DEFAULT 1,
            updated_at      TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_pi_product ON product_images(product_id);

        CREATE TABLE IF NOT EXISTS product_listing_checks (
            style TEXT NOT NULL,
            store TEXT NOT NULL,
            product_id TEXT NOT NULL,
            checked_at REAL NOT NULL,
            result_json TEXT NOT NULL,
            PRIMARY KEY (style, store, product_id)
        );
        CREATE INDEX IF NOT EXISTS idx_listing_checks_checked_at ON product_listing_checks(checked_at);

        -- ── Content work logs ────────────────────────────
        CREATE TABLE IF NOT EXISTS work_logs (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            date            TEXT NOT NULL,
            employee_email  TEXT NOT NULL,
            employee_name   TEXT NOT NULL,
            category        TEXT NOT NULL,
            count           INTEGER DEFAULT 0,
            notes           TEXT,
            updated_at      TEXT DEFAULT (datetime('now')),
            UNIQUE(date, employee_email, category)
        );

        -- ── Content data (row-per-task work log) ─────────
        CREATE TABLE IF NOT EXISTS content_data (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            date         TEXT,                    -- normalized YYYY-MM-DD
            live_url     TEXT NOT NULL UNIQUE,    -- unique → idempotent import
            employee     TEXT,
            status       TEXT,
            type         TEXT,
            process      TEXT,                    -- what work the employee did: 'Wriiten', 'Internal Linking', 'Tagging', ...
            ai_human     TEXT,                    -- AI / Human / Hybrid classification
            imported_at  TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_cd_date     ON content_data(date);
        CREATE INDEX IF NOT EXISTS idx_cd_employee ON content_data(employee);
        CREATE INDEX IF NOT EXISTS idx_cd_type     ON content_data(type);

        -- Raw content sheet rows (duplicates allowed). Used by Daily quota so
        -- repeated live URLs are counted exactly as they appear in the Work tab.
        CREATE TABLE IF NOT EXISTS content_sheet_rows (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            sheet_id     TEXT NOT NULL,
            sheet_tab    TEXT NOT NULL,
            sheet_row    INTEGER NOT NULL,          -- 1-based (header row = 1)
            date         TEXT,
            live_url     TEXT NOT NULL,
            employee     TEXT,
            status       TEXT,
            type         TEXT,
            process      TEXT,
            ai_human     TEXT,
            imported_at  TEXT DEFAULT (datetime('now')),
            UNIQUE(sheet_id, sheet_tab, sheet_row)
        );
        CREATE INDEX IF NOT EXISTS idx_csr_date     ON content_sheet_rows(date);
        CREATE INDEX IF NOT EXISTS idx_csr_employee ON content_sheet_rows(employee);
        CREATE INDEX IF NOT EXISTS idx_csr_type     ON content_sheet_rows(type);

        -- Thumbnail cache for content rows (og:image / resolved URLs)
        CREATE TABLE IF NOT EXISTS content_url_images (
            url         TEXT PRIMARY KEY,
            image_url   TEXT NOT NULL,
            fetched_at  TEXT DEFAULT (datetime('now'))
        );
        -- idx_cd_process index is created in _migrate_variant_columns(), after the
        -- ALTER TABLE adds the column (existing DBs don't have it from CREATE TABLE).

        -- ── Blog ideas ───────────────────────────────────
        CREATE TABLE IF NOT EXISTS blog_ideas (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            date            TEXT UNIQUE NOT NULL,
            titles          TEXT,  -- JSON array
            source          TEXT,
            generated_at    TEXT DEFAULT (datetime('now'))
        );

        -- ── Analytics cache ──────────────────────────────
        CREATE TABLE IF NOT EXISTS analytics_cache (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            url             TEXT NOT NULL,
            date            TEXT NOT NULL,
            pageviews       INTEGER DEFAULT 0,
            sessions        INTEGER DEFAULT 0,
            users           INTEGER DEFAULT 0,
            cached_at       TEXT DEFAULT (datetime('now')),
            UNIQUE(url, date)
        );
        CREATE INDEX IF NOT EXISTS idx_analytics_cache_date ON analytics_cache(date);

        -- ── Blog topics (AI-generated, driven by Google Trends + OpenAI) ──
        -- status: 'pending' (default after generation) | 'accepted' | 'written' | 'rejected'
        CREATE TABLE IF NOT EXISTS blog_topics (
            id                  INTEGER PRIMARY KEY AUTOINCREMENT,
            title               TEXT NOT NULL,
            reason              TEXT,
            category            TEXT,
            trending_keyword    TEXT,
            status              TEXT DEFAULT 'pending',
            created_at          TEXT DEFAULT (datetime('now'))
        );

        -- ── Variant sync log ─────────────────────────────
        CREATE TABLE IF NOT EXISTS sync_log (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            sync_type       TEXT NOT NULL,
            store_name      TEXT,
            status          TEXT,
            items_synced    INTEGER DEFAULT 0,
            error           TEXT,
            started_at      TEXT DEFAULT (datetime('now')),
            completed_at    TEXT
        );

        -- ── AI content reviews (one per content_data row) ─
        -- UNIQUE(content_id) means re-running a review UPDATEs the existing row.
        CREATE TABLE IF NOT EXISTS content_reviews (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            content_id      INTEGER NOT NULL UNIQUE REFERENCES content_data(id) ON DELETE CASCADE,
            status          TEXT NOT NULL DEFAULT 'pending',   -- pending | running | completed | failed
            score           INTEGER,                            -- overall_score 0-100 (denormalised for sorting)
            grade           TEXT,                               -- A | B | C | D | F
            recommendation  TEXT,                               -- approve | revise | reject
            review_json     TEXT,                               -- full AI provider response (JSON blob)
            error           TEXT,                               -- error message if status='failed'
            started_at      TEXT DEFAULT (datetime('now')),
            completed_at    TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_cr_status ON content_reviews(status);
        CREATE INDEX IF NOT EXISTS idx_cr_completed ON content_reviews(completed_at);

        -- ── Freshdesk tickets (Customer Service module) ──────
        CREATE TABLE IF NOT EXISTS freshdesk_tickets (
            id                   INTEGER PRIMARY KEY,           -- Freshdesk ticket id
            subject              TEXT,
            description_text     TEXT,
            status               INTEGER,                       -- 2=Open 3=Pending 4=Resolved 5=Closed 6=Waiting
            status_label         TEXT,
            priority             INTEGER,                       -- 1=Low 2=Med 3=High 4=Urgent
            priority_label       TEXT,
            source               INTEGER,
            type                 TEXT,                          -- ticket type field (often used as category)
            category             TEXT,                          -- our normalized category
            agent_id             INTEGER,
            agent_name           TEXT,
            group_id             INTEGER,
            requester_id         INTEGER,
            requester_email      TEXT,
            tags                 TEXT,                          -- JSON array
            created_at           TEXT,
            updated_at           TEXT,
            first_responded_at   TEXT,                          -- from ticket.stats
            resolved_at          TEXT,
            closed_at            TEXT,
            first_response_secs  INTEGER,                       -- resolved_at - created_at
            resolution_secs      INTEGER,
            csat_rating          INTEGER,                       -- 0..103 (Freshdesk codes) or null
            escalated            INTEGER DEFAULT 0,
            support_email        TEXT,
            recipient_emails_json TEXT,                        -- Freshdesk to_emails JSON array
            group_name           TEXT,
            email_config_id      INTEGER,
            synced_at            TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_fd_tickets_created  ON freshdesk_tickets(created_at);
        CREATE INDEX IF NOT EXISTS idx_fd_tickets_agent    ON freshdesk_tickets(agent_id);
        CREATE INDEX IF NOT EXISTS idx_fd_tickets_status   ON freshdesk_tickets(status);
        CREATE INDEX IF NOT EXISTS idx_fd_tickets_category ON freshdesk_tickets(category);
        CREATE INDEX IF NOT EXISTS idx_fd_tickets_source   ON freshdesk_tickets(source);

        -- ── Freshdesk agents (cached for employee cards) ─────
        CREATE TABLE IF NOT EXISTS freshdesk_agents (
            id            INTEGER PRIMARY KEY,
            name          TEXT,
            email         TEXT,
            active        INTEGER DEFAULT 1,
            occasional    INTEGER DEFAULT 0,
            ticket_scope  INTEGER,
            avatar_url    TEXT,
            synced_at     TEXT DEFAULT (datetime('now'))
        );

        -- ── Freshdesk sync log ───────────────────────────────
        CREATE TABLE IF NOT EXISTS freshdesk_sync_log (
            id                INTEGER PRIMARY KEY AUTOINCREMENT,
            sync_type         TEXT NOT NULL,                   -- 'tickets' | 'agents' | 'all'
            status            TEXT,                            -- running | completed | failed
            tickets_imported  INTEGER DEFAULT 0,
            agents_imported   INTEGER DEFAULT 0,
            error             TEXT,
            started_at        TEXT DEFAULT (datetime('now')),
            completed_at      TEXT
        );

        -- ── Customer Service AI insights cache ───────────────
        CREATE TABLE IF NOT EXISTS cs_ai_insights (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            window_days  INTEGER NOT NULL,
            payload      TEXT,                                 -- JSON blob from OpenAI
            generated_at TEXT DEFAULT (datetime('now'))
        );

        -- ── AI usage monitoring (token & cost tracking) ──────
        CREATE TABLE IF NOT EXISTS ai_usage_log (
            id                      INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp               TEXT DEFAULT (datetime('now')),
            service                 TEXT NOT NULL,              -- e.g. 'customer_service_ai', 'ai_insights'
            operation               TEXT NOT NULL,              -- e.g. 'analyze_tickets', 'generate_blog_insights'
            model                   TEXT NOT NULL,              -- e.g. 'claude-haiku-4-5'
            input_tokens            INTEGER NOT NULL,
            output_tokens           INTEGER NOT NULL,
            cache_read_tokens       INTEGER DEFAULT 0,
            cache_creation_tokens   INTEGER DEFAULT 0,
            total_tokens            INTEGER NOT NULL,
            total_cost_usd          REAL NOT NULL,
            context                 TEXT                        -- JSON blob with call context
        );
        CREATE INDEX IF NOT EXISTS idx_ai_usage_timestamp ON ai_usage_log(timestamp);
        CREATE INDEX IF NOT EXISTS idx_ai_usage_service   ON ai_usage_log(service);
        CREATE INDEX IF NOT EXISTS idx_ai_usage_model     ON ai_usage_log(model);

        -- Chatbot audit log: durable trace of business assistant usage.
        CREATE TABLE IF NOT EXISTS chat_audit_logs (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id      TEXT NOT NULL,
            user_id         INTEGER,
            user_email      TEXT,
            message         TEXT NOT NULL,
            classification  TEXT,
            tool_calls      TEXT,       -- JSON array
            sources         TEXT,       -- JSON array
            answer          TEXT,
            error           TEXT,
            latency_ms      INTEGER,
            created_at      TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_chat_audit_session ON chat_audit_logs(session_id);
        CREATE INDEX IF NOT EXISTS idx_chat_audit_created ON chat_audit_logs(created_at);

        -- ── SEO audit known URLs (from sitemap) ──────────
        CREATE TABLE IF NOT EXISTS seo_audit_known_urls (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            url             TEXT UNIQUE NOT NULL,
            url_hash        TEXT NOT NULL,
            store           TEXT NOT NULL DEFAULT 'tdo',
            page_type       TEXT,                               -- product | collection | page | blog
            first_seen      TEXT DEFAULT (datetime('now')),
            last_seen       TEXT DEFAULT (datetime('now')),
            active          INTEGER DEFAULT 1,                  -- 0 = removed from sitemap
            last_modified   TEXT,
            image_url       TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_saku_hash ON seo_audit_known_urls(url_hash);
        CREATE INDEX IF NOT EXISTS idx_saku_store ON seo_audit_known_urls(store);

        -- ── SEO audit runs ────────────────────────────────
        CREATE TABLE IF NOT EXISTS seo_audit_runs (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            store           TEXT NOT NULL DEFAULT 'tdo',
            status          TEXT NOT NULL DEFAULT 'pending',   -- pending | running | completed | failed
            source          TEXT DEFAULT 'sitemap',             -- sitemap | manual
            total_urls      INTEGER DEFAULT 0,
            crawled_urls    INTEGER DEFAULT 0,
            issue_count     INTEGER DEFAULT 0,
            error_log       TEXT,                               -- last error message
            started_at      TEXT,
            completed_at    TEXT,
            created_at      TEXT DEFAULT (datetime('now'))
        );

        -- ── SEO audit issues (individual problems found) ───
        CREATE TABLE IF NOT EXISTS seo_audit_issues (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            run_id          INTEGER NOT NULL REFERENCES seo_audit_runs(id),
            url             TEXT NOT NULL,
            issue_type      TEXT NOT NULL,  -- broken_link | redirect | missing_title | missing_meta | missing_h1 | missing_alt | canonical_mismatch | duplicate_content | readability_low | hreflang_missing
            severity        TEXT NOT NULL,  -- critical | warning | info
            field           TEXT,           -- e.g. 'meta_description', 'h1', 'alt', 'canonical'
            expected        TEXT,
            actual          TEXT,
            description     TEXT,
            recommendation  TEXT,
            created_at      TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_sai_run ON seo_audit_issues(run_id);
        CREATE INDEX IF NOT EXISTS idx_sai_severity ON seo_audit_issues(severity);
        CREATE INDEX IF NOT EXISTS idx_sai_type ON seo_audit_issues(issue_type);

        -- ── SEO audit per-page results ────────────────────
        CREATE TABLE IF NOT EXISTS seo_audit_page_results (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            run_id          INTEGER NOT NULL REFERENCES seo_audit_runs(id),
            url             TEXT NOT NULL,
            body_text       TEXT,               -- extracted visible text, used by AI issue generation
            status_code     INTEGER,
            title           TEXT,
            meta_description TEXT,
            canonical       TEXT,
            h1              TEXT,
            word_count      INTEGER DEFAULT 0,
            readability_score REAL,
            readability_issues TEXT,        -- JSON array from OpenAI
            duplicate_cluster INTEGER,      -- cluster id if part of a duplicate group
            hreflangs       TEXT,           -- JSON array of hreflang tags found
            img_tags        INTEGER DEFAULT 0,     -- total <img> tags
            img_with_alt    INTEGER DEFAULT 0,     -- <img> with alt attribute
            images_without_alt TEXT,            -- JSON array of image URLs missing alt text
            response_time_ms REAL,
            page_size_bytes INTEGER,
            has_viewport    INTEGER,
            structured_data_types TEXT,
            ai_processed    INTEGER DEFAULT 0,      -- 1 if AI analysis done for this page
            issues_json     TEXT,                   -- all issues on this page as JSON
            crawled_at      TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_sapr_run ON seo_audit_page_results(run_id);

        -- ── Listing audit results (AI-powered product audits) ────
        CREATE TABLE IF NOT EXISTS listing_audit_results (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            audit_type      TEXT NOT NULL,       -- inventory_sales | sku_coverage | price_anomalies | tagging
            window_days     INTEGER DEFAULT 30,
            status          TEXT DEFAULT 'running',  -- running | completed | failed
            summary_json    TEXT,                -- full AI response + aggregate metrics (JSON)
            flagged_items   TEXT,                -- JSON array of flagged product items
            flagged_count   INTEGER DEFAULT 0,
            ai_model        TEXT,
            error           TEXT,
            started_at      TEXT DEFAULT (datetime('now')),
            completed_at    TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_lar_type ON listing_audit_results(audit_type);
        CREATE INDEX IF NOT EXISTS idx_lar_started ON listing_audit_results(started_at);

        -- Dashboard-controlled Viktor Product Feed Audit runs
        CREATE TABLE IF NOT EXISTS product_feed_audit_runs (
            id                  INTEGER PRIMARY KEY AUTOINCREMENT,
            status              TEXT NOT NULL DEFAULT 'starting',
            active_slot         INTEGER,
            viktor_thread_id    TEXT,
            viktor_run_id       TEXT,
            provider_status     TEXT,
            initial_pending     INTEGER NOT NULL DEFAULT 0,
            processed_count     INTEGER NOT NULL DEFAULT 0,
            requested_by        INTEGER,
            requested_by_name   TEXT,
            error               TEXT,
            started_at          TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at          TEXT NOT NULL DEFAULT (datetime('now')),
            finished_at         TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_pfar_one_active
            ON product_feed_audit_runs(active_slot) WHERE active_slot = 1;
        CREATE INDEX IF NOT EXISTS idx_pfar_started ON product_feed_audit_runs(started_at);

        CREATE TABLE IF NOT EXISTS product_feed_audit_run_items (
            run_id              INTEGER NOT NULL REFERENCES product_feed_audit_runs(id) ON DELETE CASCADE,
            audit_id            TEXT NOT NULL,
            audit_completion    TEXT NOT NULL,
            result_error_found  TEXT NOT NULL,
            updated_at          TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (run_id, audit_id)
        );

        -- ⭐ Vendor Audit Data (Fresh Sync) ⭐
        CREATE TABLE IF NOT EXISTS vendor_audit_data (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            style           TEXT UNIQUE NOT NULL,
            vendor          TEXT,
            title           TEXT,
            tags            TEXT,
            total_inventory INTEGER DEFAULT 0,
            units_sold_30d  INTEGER DEFAULT 0,
            units_sold_7d   INTEGER DEFAULT 0,
            units_sold_24h  INTEGER DEFAULT 0,
            units_sold_90d  INTEGER DEFAULT 0,
            units_sold_180d INTEGER DEFAULT 0,
            price           REAL,
            compare_at_price REAL,
            tdo_product_id  TEXT,
            wdo_product_id  TEXT,
            kos_product_id  TEXT,
            im_product_id   TEXT,
            tdo_description TEXT,
            wdo_description TEXT,
            kos_description TEXT,
            im_description TEXT,
            tdo_options     TEXT,
            wdo_options     TEXT,
            kos_options     TEXT,
            im_options     TEXT,
            variants_json   TEXT,
            created_at      TEXT,
            last_synced     TEXT DEFAULT (datetime('now')),
            images_json     TEXT,
            has_video       INTEGER DEFAULT 0,
            has_structured_description INTEGER DEFAULT 0,
            has_material_care INTEGER DEFAULT 0,
            image_quality_json TEXT,
            image_quality_last_audited TEXT,
            add_to_cart_rate REAL DEFAULT 0.0,
            bounce_rate REAL DEFAULT 0.0,
            manual_size_chart_verified INTEGER DEFAULT 0,
            manual_brand_voice_verified INTEGER DEFAULT 0,
            manual_photography_verified INTEGER DEFAULT 0,
            tdo_meta_description TEXT,
            wdo_meta_description TEXT,
            kos_meta_description TEXT,
            im_meta_description TEXT
        );

        -- ── AI Description Drafts ───────────
        CREATE TABLE IF NOT EXISTS ai_description_drafts (
            id                          INTEGER PRIMARY KEY AUTOINCREMENT,
            style                       TEXT UNIQUE NOT NULL,
            original_description        TEXT,
            ai_generated_description    TEXT,
            ai_generated_meta_description TEXT,
            status                      TEXT DEFAULT 'pending', -- pending, approved, rejected
            created_at                  TEXT DEFAULT (datetime('now'))
        );

        -- ── Dead Stock Audit ───────────
        CREATE TABLE IF NOT EXISTS dead_stock_brands (
            id                          INTEGER PRIMARY KEY AUTOINCREMENT,
            store_name                  TEXT NOT NULL,
            brand_vendor                TEXT NOT NULL,
            window_days                 INTEGER NOT NULL,
            total_products_in_store     INTEGER DEFAULT 0,
            dead_products               INTEGER DEFAULT 0,
            dead_stock_pct              REAL DEFAULT 0.0,
            generated_at                TEXT DEFAULT (datetime('now')),
            UNIQUE(store_name, brand_vendor, window_days)
        );

        CREATE TABLE IF NOT EXISTS dead_stock_products (
            id                          INTEGER PRIMARY KEY AUTOINCREMENT,
            store_name                  TEXT NOT NULL,
            brand_vendor                TEXT NOT NULL,
            style                       TEXT NOT NULL,
            title                       TEXT,
            inventory                   INTEGER DEFAULT 0,
            age_days                    INTEGER DEFAULT 0,
            window_days                 INTEGER NOT NULL,
            created_at                  TEXT,
            generated_at                TEXT DEFAULT (datetime('now')),
            UNIQUE(store_name, style, window_days)
        );

        -- ── SEO AI suggestions / rewrites cache ───────────
        CREATE TABLE IF NOT EXISTS seo_audit_ai_rewrites (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            url             TEXT NOT NULL,
            issue_type      TEXT NOT NULL,
            suggestion_json TEXT NOT NULL,
            created_at      TEXT DEFAULT (datetime('now')),
            UNIQUE(url, issue_type)
        );
        CREATE INDEX IF NOT EXISTS idx_saar_url ON seo_audit_ai_rewrites(url);

        -- ── Klaviyo Performance Tables ──────────────────────
        CREATE TABLE IF NOT EXISTS klaviyo_daily_totals (
            id                          INTEGER PRIMARY KEY AUTOINCREMENT,
            date                        TEXT UNIQUE NOT NULL, -- YYYY-MM-DD
            total_revenue               REAL DEFAULT 0.0,
            klaviyo_attributed_revenue  REAL DEFAULT 0.0,
            klaviyo_revenue_share_pct   REAL DEFAULT 0.0,
            total_sent                  INTEGER DEFAULT 0,
            net_new_subscribers         INTEGER DEFAULT 0,
            total_list_size             INTEGER DEFAULT 0,
            imported_at                 TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS klaviyo_message_performance (
            id                      INTEGER PRIMARY KEY AUTOINCREMENT,
            message_id              TEXT,
            date                    TEXT NOT NULL,
            message_type            TEXT, -- Campaign | Flow
            attribute_name          TEXT,
            message_name            TEXT,
            subject_line            TEXT,
            delivered               INTEGER DEFAULT 0,
            opened                  INTEGER DEFAULT 0,
            clicked                 INTEGER DEFAULT 0,
            unsubscribed            INTEGER DEFAULT 0,
            bounced                 INTEGER DEFAULT 0,
            spam_complaints         INTEGER DEFAULT 0,
            skipped_sends           INTEGER DEFAULT 0,
            open_rate_pct           REAL DEFAULT 0.0,
            click_rate_pct          REAL DEFAULT 0.0,
            unsubscribe_rate_pct    REAL DEFAULT 0.0,
            revenue_generated       REAL DEFAULT 0.0,
            orders                  INTEGER DEFAULT 0, -- Placed Order count attributed to the message
            top_clicked_url         TEXT,
            preview_image           TEXT, -- /uploads/klaviyo-previews/<message_id>.jpg, set by klaviyo_previews.py
            status                  TEXT,
            imported_at             TEXT DEFAULT (datetime('now')),
            UNIQUE(date, message_name)
        );

        CREATE TABLE IF NOT EXISTS klaviyo_recommendations (
            id                  INTEGER PRIMARY KEY AUTOINCREMENT,
            generated_date      TEXT NOT NULL,
            period              TEXT,
            category            TEXT,
            priority            TEXT, -- HIGH | MEDIUM | LOW
            recommendation      TEXT,
            rationale           TEXT,
            expected_impact     TEXT,
            imported_at         TEXT DEFAULT (datetime('now')),
            UNIQUE(generated_date, recommendation)
        );

        CREATE TABLE IF NOT EXISTS klaviyo_messaging_engagement (
            id                  INTEGER PRIMARY KEY AUTOINCREMENT,
            store               TEXT NOT NULL,
            email_campaign_name TEXT NOT NULL,
            date                TEXT NOT NULL,
            revenue_generated   REAL DEFAULT 0.0,
            orders_driven       INTEGER DEFAULT 0,
            aov                 REAL DEFAULT 0.0,
            top_purchased_styles TEXT,
            updated_at          TEXT DEFAULT (datetime('now')),
            UNIQUE(store, email_campaign_name, date)
        );

        -- ── Shipping & Warehouse Tables ───────────────────
        CREATE TABLE IF NOT EXISTS shipping_daily_totals (
            id                      INTEGER PRIMARY KEY AUTOINCREMENT,
            date                    TEXT UNIQUE NOT NULL, -- YYYY-MM-DD
            total_packages_shipped  INTEGER DEFAULT 0,
            total_label_cost        REAL DEFAULT 0.0,
            avg_cost_per_package    REAL DEFAULT 0.0,
            total_weight_lbs        REAL DEFAULT 0.0,
            avg_order_to_ship_hours REAL DEFAULT 0.0,
            imported_at             TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS shipping_carrier_performance (
            id                      INTEGER PRIMARY KEY AUTOINCREMENT,
            date                    TEXT NOT NULL,
            carrier                 TEXT, -- UPS, USPS, DHL
            service_level           TEXT, -- Ground, 2-Day, Next Day
            package_count           INTEGER DEFAULT 0,
            total_spend             REAL DEFAULT 0.0,
            avg_cost_per_service    REAL DEFAULT 0.0,
            top_destination_state   TEXT,
            imported_at             TEXT DEFAULT (datetime('now')),
            UNIQUE(date, carrier, service_level)
        );

        -- ── ShipStation OOS Tagged Shipments ───────────
        CREATE TABLE IF NOT EXISTS shipstation_oos_shipments (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            shipment_id     TEXT NOT NULL,
            shipment_number TEXT,
            shipment_status TEXT,
            ship_date       TEXT,
            created_at      TEXT,
            customer_name   TEXT,
            customer_email  TEXT,
            item_name       TEXT,
            item_sku        TEXT,
            item_qty        INTEGER DEFAULT 0,
            unit_price      REAL DEFAULT 0.0,
            tags            TEXT,
            store_id        TEXT,
            service_code    TEXT,
            vendor          TEXT,
            imported_at     TEXT DEFAULT (datetime('now')),
            UNIQUE(shipment_id, item_sku)
        );

        -- ── ShipStation Order Issues (aggregated for overview) ──
        CREATE TABLE IF NOT EXISTS shipstation_order_issues (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            order_number    TEXT NOT NULL,
            order_id        TEXT,
            issue_type      TEXT NOT NULL,
            issue_bucket    TEXT,
            sku             TEXT,
            item_name       TEXT,
            vendor          TEXT,
            diagnosis       TEXT,
            tags            TEXT,
            hold_until      TEXT,
            tracking_status TEXT,
            last_tracking   TEXT,
            age_days        INTEGER DEFAULT 0,
            created_at      TEXT,
            synced_at       TEXT DEFAULT (datetime('now')),
            UNIQUE(order_number, issue_type)
        );
        CREATE INDEX IF NOT EXISTS idx_ssoi_type    ON shipstation_order_issues(issue_type);
        CREATE INDEX IF NOT EXISTS idx_ssoi_bucket  ON shipstation_order_issues(issue_bucket);
        CREATE INDEX IF NOT EXISTS idx_ssoi_synced  ON shipstation_order_issues(synced_at);

        -- ── Departments (work order module) ───────────────
        CREATE TABLE IF NOT EXISTS departments (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            name        TEXT NOT NULL UNIQUE,
            description TEXT,
            created_at  TEXT NOT NULL,
            manager_id  INTEGER
        );

        -- ── Centralized audit log (Phase 3) ───────────────
        -- One generic audit table for every module/resource type. Identity,
        -- role and timestamp are always server-derived (see backend/audit.py).
        CREATE TABLE IF NOT EXISTS audit_logs (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id       INTEGER,
            user_role     TEXT,
            action        TEXT NOT NULL,
            resource_type TEXT NOT NULL,
            resource_id   TEXT,
            old_value     TEXT,
            new_value     TEXT,
            reason        TEXT,
            ip_address    TEXT,
            created_at    TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);
        CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_logs(user_id);
        CREATE INDEX IF NOT EXISTS idx_audit_resource ON audit_logs(resource_type, resource_id);
        CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_logs(action);

        -- ── Verified-sources catalog gaps ────────────────
        -- A local mirror of the competitor tracker sheet. The page reads only
        -- from here: the sheet takes tens of seconds to walk across nine tabs,
        -- which is fine for a sync job and not for a page load.
        -- (vendor, style_number, competitor_name) is what a row IS, so a
        -- re-sync updates rows rather than stacking duplicates.
        CREATE TABLE IF NOT EXISTS verified_sources_missing_items (
            id               INTEGER PRIMARY KEY AUTOINCREMENT,
            vendor           TEXT NOT NULL,
            style_number     TEXT NOT NULL,
            title            TEXT,
            image_url        TEXT,
            competitor_name  TEXT,
            source_url       TEXT,
            competitor_url   TEXT,
            status           TEXT NOT NULL,   -- not_carried | missing_colors | out_of_stock
            raw_status       TEXT,            -- the sheet's own wording, kept for tracing
            missing_colors   TEXT,            -- JSON array
            all_colors       TEXT,            -- JSON array
            vendor_price     REAL,
            competitor_price REAL,
            tdo_price        REAL,
            sheet_name       TEXT,
            sheet_row_id     INTEGER,
            last_synced_at   TEXT DEFAULT CURRENT_TIMESTAMP,
            created_at       TEXT DEFAULT CURRENT_TIMESTAMP,
            first_seen_at    TEXT,             -- set once, never on re-sync: drives "what's new"
            issue_fingerprint TEXT,            -- status + colours, hashed: detects a changed problem
            -- The merchandiser's own working columns from the sheet (L, M, O on
            -- the Couture Candy tabs). Read-only here: this is their record of
            -- what was decided and whether it was done.
            sheet_note       TEXT,             -- col L: "Add Missing Color Variation ...", "All Colour Present"
            sheet_action_at  TEXT,             -- col M: the date they worked it
            sheet_done       TEXT,             -- col O: "Added colors", "Create new file", ...
            is_resolved      INTEGER DEFAULT 0,
            notes            TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_vs_vendor ON verified_sources_missing_items (vendor);
        CREATE INDEX IF NOT EXISTS idx_vs_style  ON verified_sources_missing_items (style_number);
        CREATE INDEX IF NOT EXISTS idx_vs_status ON verified_sources_missing_items (status);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_vs_identity
            ON verified_sources_missing_items (vendor, style_number, competitor_name);
        -- idx_vs_first_seen is created by _migrate_missing_items_first_seen(),
        -- NOT here: on a legacy database this table already exists without the
        -- first_seen_at column, so indexing it at boot would raise before the
        -- migration had a chance to add it.

        -- One row per sync run of the competitor tracker. Two jobs depend on
        -- this: pruning may only touch tabs that were read successfully, and
        -- the Verified Sources view needs "is this vendor covered?" to survive
        -- a vendor having zero problems this month.
        CREATE TABLE IF NOT EXISTS verified_sources_sync_state (
            id               INTEGER PRIMARY KEY AUTOINCREMENT,
            started_at       TEXT NOT NULL,
            finished_at      TEXT,
            outcome          TEXT NOT NULL,   -- complete | partial | failed
            tabs_discovered  INTEGER DEFAULT 0,
            tabs_completed   TEXT,            -- JSON array of tab titles
            tabs_skipped     TEXT,            -- JSON array of {tab, reason}
            rows_upserted    INTEGER DEFAULT 0,
            rows_removed     INTEGER DEFAULT 0,
            error            TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_vs_sync_started
            ON verified_sources_sync_state (started_at DESC);

        -- The verified-sources registry, mirrored so an ordinary page load does
        -- not make a live Sheets call.
        CREATE TABLE IF NOT EXISTS verified_sources_registry (
            vendor               TEXT PRIMARY KEY,
            tdo_listings         INTEGER,
            competitor_inventory INTEGER,
            source_1             TEXT,
            source_2             TEXT,
            synced_at            TEXT
        );

        -- ── Work Order Subtasks ──────────────────────────
        CREATE TABLE IF NOT EXISTS work_order_subtasks (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            work_order_id   INTEGER NOT NULL REFERENCES work_orders(sqlid) ON DELETE CASCADE,
            title           TEXT NOT NULL,
            is_completed    INTEGER NOT NULL DEFAULT 0,
            assigned_to     INTEGER REFERENCES users(id),
            deadline        TEXT,
            start_date      TEXT,
            priority        TEXT DEFAULT 'medium',
            status          TEXT DEFAULT 'open',
            created_by      INTEGER REFERENCES users(id),
            created_at      TEXT NOT NULL,
            completed_at    TEXT,
            time_spent_minutes INTEGER DEFAULT 0,
            pending_reason TEXT,
            started_at TEXT,
            actual_time_minutes INTEGER DEFAULT 0,
            amount_target REAL DEFAULT 0,
            amount_done REAL DEFAULT 0,
            amount_unit TEXT,
            progress_percent REAL DEFAULT 0
        );

        -- ── Employee Activity Logs ───────────────────────
        CREATE TABLE IF NOT EXISTS employee_activity_logs (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id         INTEGER NOT NULL REFERENCES users(id),
            work_order_id   INTEGER REFERENCES work_orders(sqlid) ON DELETE SET NULL,
            action_type     TEXT NOT NULL,
            detail          TEXT,
            duration_seconds INTEGER,
            logged_at       TEXT NOT NULL
        );

        -- ── CS Audit: Shopify refunds (synced from TDO store) ───
        CREATE TABLE IF NOT EXISTS shopify_refunds (
            id               INTEGER PRIMARY KEY AUTOINCREMENT,
            order_id         TEXT NOT NULL,
            order_name       TEXT,
            customer_email   TEXT,
            customer_id      TEXT,
            refund_amount    REAL DEFAULT 0,
            refund_reason    TEXT,
            product_title    TEXT,
            product_category TEXT,
            refund_date      TEXT,
            synced_at        TEXT DEFAULT (datetime('now')),
            product_id       TEXT,
            variant_sku      TEXT,
            store            TEXT,
            refund_note      TEXT,
            restock_type     TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_sref_email  ON shopify_refunds(customer_email);
        CREATE INDEX IF NOT EXISTS idx_sref_date   ON shopify_refunds(refund_date);
        CREATE INDEX IF NOT EXISTS idx_sref_reason ON shopify_refunds(refund_reason);
        CREATE INDEX IF NOT EXISTS idx_sref_order  ON shopify_refunds(order_id);
        CREATE INDEX IF NOT EXISTS idx_sref_product ON shopify_refunds(product_id);

        -- ── CS Audit: Shopify customers (LTV + repeat purchase intel) ──
        CREATE TABLE IF NOT EXISTS shopify_customers (
            id              TEXT PRIMARY KEY,
            email           TEXT UNIQUE,
            phone           TEXT,
            company         TEXT,
            address         TEXT,
            first_name      TEXT,
            last_name       TEXT,
            orders_count    INTEGER DEFAULT 0,
            total_spent     REAL DEFAULT 0,
            last_order_date TEXT,
            refund_count    INTEGER DEFAULT 0,
            refund_total    REAL DEFAULT 0,
            tags            TEXT,
            synced_at       TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_sc_email ON shopify_customers(email);
        CREATE INDEX IF NOT EXISTS idx_sc_spent ON shopify_customers(total_spent);

        -- ── CS Audit: Fraud flags (rule-based detection) ─────────
        CREATE TABLE IF NOT EXISTS cs_fraud_flags (
            id             INTEGER PRIMARY KEY AUTOINCREMENT,
            customer_email TEXT NOT NULL,
            rule_name      TEXT NOT NULL,
            severity       TEXT NOT NULL CHECK(severity IN ('high','medium','low')),
            details        TEXT,
            flagged_at     TEXT DEFAULT (datetime('now')),
            reviewed       INTEGER DEFAULT 0,
            review_status  TEXT,
            review_note    TEXT,
            reviewed_by    TEXT,
            reviewed_at    TEXT,
            UNIQUE(customer_email, rule_name)
        );
        CREATE INDEX IF NOT EXISTS idx_cff_email    ON cs_fraud_flags(customer_email);
        CREATE INDEX IF NOT EXISTS idx_cff_severity ON cs_fraud_flags(severity);
        CREATE INDEX IF NOT EXISTS idx_cff_reviewed ON cs_fraud_flags(reviewed);

        -- ── CS Audit: Case outcomes (won/lost ticket results) ────
        CREATE TABLE IF NOT EXISTS cs_case_outcomes (
            id                INTEGER PRIMARY KEY AUTOINCREMENT,
            ticket_id         INTEGER NOT NULL UNIQUE,
            customer_email    TEXT,
            outcome           TEXT NOT NULL CHECK(outcome IN ('refund_given','refund_refused','exchange','escalated','resolved')),
            confidence        TEXT NOT NULL DEFAULT 'confirmed' CHECK(confidence IN ('confirmed','auto','low')),
            order_id          TEXT,
            order_value       REAL,
            resolution_method TEXT,
            recorded_by       TEXT,
            recorded_at       TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_cco_ticket  ON cs_case_outcomes(ticket_id);
        CREATE INDEX IF NOT EXISTS idx_cco_outcome ON cs_case_outcomes(outcome);
        CREATE INDEX IF NOT EXISTS idx_cco_email   ON cs_case_outcomes(customer_email);

        -- ── CS Audit: AI weekly report cache ─────────────────────
        CREATE TABLE IF NOT EXISTS cs_audit_ai_reports (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            window_days  INTEGER NOT NULL,
            payload      TEXT NOT NULL,
            generated_at TEXT DEFAULT (datetime('now'))
        );

        -- ── Hubstaff Data (typed tables) ────────────────────────
        CREATE TABLE IF NOT EXISTS hubstaff_organizations (
            id          INTEGER PRIMARY KEY,
            org_id      TEXT,
            name        TEXT,
            time_zone   TEXT,
            currency    TEXT,
            date_format TEXT,
            week_start  TEXT,
            raw_json    TEXT,
            updated_at  TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hubstaff_members (
            id          INTEGER PRIMARY KEY,
            user_id     TEXT,
            name        TEXT,
            email       TEXT,
            role        TEXT,
            status      TEXT,
            first_name  TEXT,
            last_name   TEXT,
            raw_json    TEXT,
            updated_at  TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hubstaff_projects (
            id           INTEGER PRIMARY KEY,
            project_id   TEXT,
            name         TEXT,
            description  TEXT,
            status       TEXT,
            budget_type  TEXT,
            budget_rate  REAL,
            budget       REAL,
            raw_json     TEXT,
            updated_at   TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hubstaff_tasks (
            id              INTEGER PRIMARY KEY,
            task_id         TEXT,
            summary         TEXT,
            description     TEXT,
            status          TEXT,
            project_id      TEXT,
            user_id         TEXT,
            estimated_hours REAL,
            raw_json        TEXT,
            updated_at      TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hubstaff_time_entries (
            id            INTEGER PRIMARY KEY,
            entry_id      TEXT,
            user_id       TEXT,
            project_id    TEXT,
            task_id       TEXT,
            start_time    TEXT,
            stop_time     TEXT,
            tracked       INTEGER,
            description   TEXT,
            user_name     TEXT,
            project_name  TEXT,
            raw_json      TEXT,
            updated_at    TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hubstaff_activities (
            id           INTEGER PRIMARY KEY,
            activity_id  TEXT,
            user_id      TEXT,
            tracked      INTEGER,
            keyboard     INTEGER,
            mouse        INTEGER,
            overall      REAL,
            app          TEXT,
            app_name     TEXT,
            user_name    TEXT,
            raw_json     TEXT,
            updated_at   TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hubstaff_daily_reports (
            id          INTEGER PRIMARY KEY,
            report_date TEXT,
            user_id     TEXT,
            tracked     INTEGER,
            online      INTEGER,
            activity    REAL,
            keyboard    INTEGER,
            mouse       INTEGER,
            user_name   TEXT,
            raw_json    TEXT,
            updated_at  TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hubstaff_screenshots (
            id             INTEGER PRIMARY KEY,
            screenshot_id  TEXT,
            user_id        TEXT,
            recorded_at    TEXT,
            app            TEXT,
            activity       REAL,
            url            TEXT,
            thumb_url      TEXT,
            user_name      TEXT,
            raw_json       TEXT,
            updated_at     TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hubstaff_sync_log (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            started_at    TEXT,
            completed_at  TEXT,
            status        TEXT,
            records_count INTEGER,
            error_message TEXT
        );

        -- ── Staff & Store Audit Tables ────────────────────

        CREATE TABLE IF NOT EXISTS shopify_events_log (
            id              TEXT PRIMARY KEY,
            store_name      TEXT DEFAULT 'tdo',
            event_type      TEXT,
            subject_type    TEXT,
            subject_id      TEXT,
            message         TEXT,
            occurred_at     DATETIME,
            raw_data        TEXT,
            fetched_at      DATETIME DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_shopify_events_occurred ON shopify_events_log(occurred_at);
        CREATE INDEX IF NOT EXISTS idx_shopify_events_subject ON shopify_events_log(subject_type);
        CREATE INDEX IF NOT EXISTS idx_shopify_events_type ON shopify_events_log(event_type);

        CREATE TABLE IF NOT EXISTS app_installation_snapshots (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            store_name      TEXT NOT NULL DEFAULT 'tdo',
            snapshot_time   DATETIME DEFAULT (datetime('now')),
            installed_apps  TEXT
        );

        CREATE TABLE IF NOT EXISTS staff_permission_snapshots (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            store_name      TEXT NOT NULL DEFAULT 'tdo',
            snapshot_time   DATETIME DEFAULT (datetime('now')),
            staff_data      TEXT
        );

        CREATE TABLE IF NOT EXISTS permission_diffs (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            detected_at     DATETIME DEFAULT (datetime('now')),
            diff_type       TEXT,
            staff_email     TEXT,
            old_value       TEXT,
            new_value       TEXT
        );

        CREATE TABLE IF NOT EXISTS audit_alerts (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            alert_type      TEXT,
            title           TEXT,
            description     TEXT,
            severity        TEXT, -- info | warning | critical
            metadata        TEXT,
            resolved        INTEGER DEFAULT 0,
            created_at      DATETIME DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS audit_config (
            key             TEXT PRIMARY KEY,
            value           TEXT
        );

        CREATE TABLE IF NOT EXISTS theme_snapshots (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            snapshot_at DATETIME DEFAULT (datetime('now')),
            themes_json TEXT
        );

        CREATE TABLE IF NOT EXISTS clone_detection_results (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            domain TEXT NOT NULL,
            risk_score INTEGER DEFAULT 0,
            text_match INTEGER DEFAULT 0,
            image_match INTEGER DEFAULT 0,
            logo_match INTEGER DEFAULT 0,
            domain_similarity INTEGER DEFAULT 0,
            screenshot_similarity INTEGER DEFAULT 0,
            structure_similarity INTEGER DEFAULT 0,
            status TEXT DEFAULT 'Low Risk',
            details TEXT,
            scanned_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS clone_alerts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            type TEXT NOT NULL,
            domain TEXT NOT NULL,
            message TEXT NOT NULL,
            risk_score INTEGER DEFAULT 0,
            acknowledged INTEGER DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        -- ── GSC URL Inspection persistent cache ───────────────────────────
        -- Stores raw URL Inspection API results per URL. Acts as a durable
        -- fallback when Redis is unavailable or flushed. Results are reused
        -- for 24 hours before being refreshed (same TTL as Redis layer).
        CREATE TABLE IF NOT EXISTS security_captcha_checks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            store_name TEXT NOT NULL DEFAULT 'tdo',
            page_type TEXT,
            url TEXT NOT NULL,
            final_url TEXT,
            status_code INTEGER,
            captcha_present INTEGER DEFAULT 0,
            provider TEXT,
            evidence TEXT,
            raw_details TEXT,
            checked_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_security_captcha_store ON security_captcha_checks(store_name);
        CREATE INDEX IF NOT EXISTS idx_security_captcha_checked ON security_captcha_checks(checked_at);

        CREATE TABLE IF NOT EXISTS gsc_url_inspections (
            url             TEXT NOT NULL,
            site_url        TEXT NOT NULL DEFAULT 'sc-domain:thedressoutlet.com',
            result_json     TEXT NOT NULL,   -- raw inspectionResult JSON blob
            fetched_at      TEXT NOT NULL,   -- ISO-8601 UTC
            PRIMARY KEY (url, site_url)
        );
        CREATE INDEX IF NOT EXISTS idx_gui_site_url ON gsc_url_inspections(site_url);
        CREATE INDEX IF NOT EXISTS idx_gui_fetched_at ON gsc_url_inspections(fetched_at);

        CREATE TABLE IF NOT EXISTS custom_google_sheets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sheet_key TEXT UNIQUE NOT NULL,
            section_group TEXT NOT NULL,
            label TEXT NOT NULL,
            sheet_url TEXT NOT NULL,
            spreadsheet_id TEXT NOT NULL,
            tab_name TEXT NOT NULL,
            viewer_emails TEXT DEFAULT '*',
            editor_emails TEXT DEFAULT '*',
            created_at TEXT DEFAULT (datetime('now')),
            last_synced_at TEXT
        );

        CREATE TABLE IF NOT EXISTS drive_connections (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            connection_key TEXT UNIQUE NOT NULL,
            label TEXT NOT NULL,
            folder_url TEXT NOT NULL,
            folder_id TEXT NOT NULL,
            owner_user_id INTEGER NOT NULL DEFAULT 0,
            viewer_emails TEXT DEFAULT '*',
            editor_emails TEXT DEFAULT '*',
            created_at TEXT DEFAULT (datetime('now')),
            is_active INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS drive_oauth (
            user_id INTEGER PRIMARY KEY,
            google_email TEXT,
            token_json TEXT NOT NULL,
            created_at TEXT DEFAULT (datetime('now')),
            updated_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS tags (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            normalized_name TEXT NOT NULL UNIQUE,
            usage_count INTEGER NOT NULL DEFAULT 0,
            created_at TEXT DEFAULT (datetime('now')),
            created_by INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_tags_normalized_name ON tags(normalized_name);
        CREATE INDEX IF NOT EXISTS idx_tags_usage_count ON tags(usage_count);
        CREATE INDEX IF NOT EXISTS idx_tags_usage_name ON tags(usage_count DESC, normalized_name);

        CREATE TABLE IF NOT EXISTS image_tags (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            drive_file_id TEXT NOT NULL,
            connection_key TEXT NOT NULL DEFAULT '',
            tag_id INTEGER NOT NULL,
            created_by INTEGER,
            created_at TEXT DEFAULT (datetime('now')),
            FOREIGN KEY(tag_id) REFERENCES tags(id) ON DELETE CASCADE,
            UNIQUE(drive_file_id, connection_key, tag_id)
        );
        CREATE INDEX IF NOT EXISTS idx_image_tags_file_connection ON image_tags(drive_file_id, connection_key);
        CREATE INDEX IF NOT EXISTS idx_image_tags_connection_file ON image_tags(connection_key, drive_file_id);
        CREATE INDEX IF NOT EXISTS idx_image_tags_tag ON image_tags(tag_id);
        CREATE INDEX IF NOT EXISTS idx_image_tags_connection ON image_tags(connection_key);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_image_tags_connection_file_tag
            ON image_tags(connection_key, drive_file_id, tag_id);

        CREATE TABLE IF NOT EXISTS designer_sheets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_type TEXT NOT NULL DEFAULT 'upload',
            drive_file_id TEXT,
            connection_key TEXT NOT NULL,
            spreadsheet_id TEXT,
            sheet_url TEXT,
            sheet_name TEXT NOT NULL,
            created_at TEXT DEFAULT (datetime('now')),
            created_by INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_designer_sheets_connection
            ON designer_sheets(connection_key, created_at DESC);

        CREATE TABLE IF NOT EXISTS designer_images (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sheet_id INTEGER NOT NULL,
            image_url TEXT NOT NULL,
            row_number INTEGER NOT NULL,
            drive_file_id TEXT,
            created_at TEXT DEFAULT (datetime('now')),
            FOREIGN KEY(sheet_id) REFERENCES designer_sheets(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_designer_images_sheet
            ON designer_images(sheet_id, row_number);
        CREATE INDEX IF NOT EXISTS idx_designer_images_drive_file
            ON designer_images(drive_file_id);
        CREATE INDEX IF NOT EXISTS idx_designer_images_url
            ON designer_images(image_url);
        """)

        # Sheet images linked from Drive: the row's SKU and the original (read-only)
        # Drive image. `drive_file_id` stays reserved for saved/overwritable copies.
        for column in ("sku TEXT", "source_file_id TEXT"):
            try:
                conn.execute(f"ALTER TABLE designer_images ADD COLUMN {column}")
            except Exception:
                pass
        conn.execute("CREATE INDEX IF NOT EXISTS idx_designer_images_sku ON designer_images(sku)")

        ensure_ai_assistant_session_schema(conn)
        ensure_ai_assistant_memory_schema(conn)
        ensure_ai_assistant_export_schema(conn)

        try:
            conn.execute("ALTER TABLE shopify_events_log ADD COLUMN store_name TEXT DEFAULT 'tdo'")
        except Exception:
            pass

        try:
            conn.execute("ALTER TABLE app_installation_snapshots ADD COLUMN store_name TEXT NOT NULL DEFAULT 'tdo'")
        except Exception:
            pass

        try:
            conn.execute("ALTER TABLE staff_permission_snapshots ADD COLUMN store_name TEXT NOT NULL DEFAULT 'tdo'")
        except Exception:
            pass

        try:
            conn.execute("ALTER TABLE clone_detection_results ADD COLUMN screenshot_similarity INTEGER DEFAULT 0")
        except Exception:
            pass
        try:
            conn.execute("ALTER TABLE clone_detection_results ADD COLUMN structure_similarity INTEGER DEFAULT 0")
        except Exception:
            pass

        # Drive connections: add is_active so disconnect can hide an owner's links
        try:
            conn.execute("ALTER TABLE drive_connections ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1")
        except Exception:
            pass

        try:
            conn.execute("ALTER TABLE tags ADD COLUMN usage_count INTEGER NOT NULL DEFAULT 0")
        except Exception:
            pass
        try:
            conn.execute("ALTER TABLE designer_sheets ADD COLUMN source_type TEXT NOT NULL DEFAULT 'upload'")
        except Exception:
            pass
        try:
            conn.execute("ALTER TABLE designer_sheets ADD COLUMN spreadsheet_id TEXT")
        except Exception:
            pass
        try:
            conn.execute("ALTER TABLE designer_sheets ADD COLUMN sheet_url TEXT")
        except Exception:
            pass
        try:
            conn.execute("ALTER TABLE custom_pages ADD COLUMN sources_json TEXT")
        except Exception:
            pass
        try:
            conn.execute("ALTER TABLE custom_pages ADD COLUMN source_type TEXT NOT NULL DEFAULT 'sheet'")
        except Exception:
            pass
        try:
            conn.execute("ALTER TABLE custom_pages ADD COLUMN filter_config TEXT")
        except Exception:
            pass
        try:
            conn.execute("ALTER TABLE custom_pages ADD COLUMN workspace_config TEXT NOT NULL DEFAULT '{}'")
        except Exception:
            pass
        try:
            conn.execute("ALTER TABLE custom_pages ADD COLUMN template_type TEXT NOT NULL DEFAULT 'collection'")
        except Exception:
            pass
        try:
            conn.execute("ALTER TABLE custom_pages ADD COLUMN data_source_id TEXT NOT NULL DEFAULT 'manual'")
            conn.execute("UPDATE custom_pages SET data_source_id=template_type WHERE data_source_id='manual' AND template_type!='custom'")
        except Exception:
            pass
        try:
            conn.execute("ALTER TABLE custom_pages ADD COLUMN sidebar_section TEXT")
        except Exception:
            pass
        for column, definition in (
            ("message_id", "TEXT"), ("opened", "INTEGER DEFAULT 0"),
            ("clicked", "INTEGER DEFAULT 0"), ("unsubscribed", "INTEGER DEFAULT 0"),
            ("status", "TEXT"),
        ):
            try:
                conn.execute(f"ALTER TABLE klaviyo_message_performance ADD COLUMN {column} {definition}")
            except Exception:
                pass
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_klaviyo_message_performance_message_id "
            "ON klaviyo_message_performance(message_id, date)"
        )
        conn.execute("UPDATE image_tags SET connection_key = '' WHERE connection_key IS NULL")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_tags_usage_count ON tags(usage_count)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_tags_usage_name ON tags(usage_count DESC, normalized_name)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_image_tags_connection_file ON image_tags(connection_key, drive_file_id)")
        conn.execute(
            """
            CREATE UNIQUE INDEX IF NOT EXISTS idx_image_tags_connection_file_tag
                ON image_tags(connection_key, drive_file_id, tag_id)
            """
        )
        conn.execute(
            """
            UPDATE tags
            SET usage_count = (
                SELECT COUNT(*) FROM image_tags WHERE image_tags.tag_id = tags.id
            )
            """
        )

    _migrate_custom_pages_template_type_constraint()
    _migrate_listing_style_nullable_facts()
    _migrate_listing_execution_columns()
    _migrate_product_notes_user_scope()
    _migrate_shopify_refunds_multistore()
    _migrate_customer_master_name_index()
    _migrate_missing_items_first_seen()
    _import_store_credentials()
    _migrate_variant_columns()
    _migrate_reach_out_timezones()
    _seed_default_departments()
    init_user_db()


def reach_out_offset_minutes(occurred_at: str, created_at: str) -> int | None:
    """The UTC offset, in minutes, of the clock a reach out was logged on —
    measured from the gap between the wall clock the user saw (`occurred_at`)
    and the UTC moment SQLite stamped the row (`created_at`). None when the gap
    does not describe a real timezone.

    ROUNDED TO THE NEAREST QUARTER HOUR, WITH A TOLERANCE. The first version
    demanded the gap be an exact multiple of 15 minutes, and that was a real
    bug: `occurred_at` is cut to the minute ("15:54") while `created_at`
    carries seconds and is written a moment after the form read the clock
    ("10:24:45"). The gap is therefore always a little SHORT of the true offset
    — 5h29m15s, not 5h30m — and every row saved in the second half of its
    minute rounded to 329, failed the check and was skipped. About half the
    legacy rows were left unconverted.

    Real offsets are all quarter hours. A gap within 3 minutes of one is that
    offset plus saving latency; anything further from a quarter hour is not a
    timezone and is left alone.
    """
    from datetime import datetime

    try:
        wall = datetime.strptime(str(occurred_at)[:16], "%Y-%m-%dT%H:%M")
        utc = datetime.strptime(str(created_at)[:19].replace("T", " "), "%Y-%m-%d %H:%M:%S")
    except (ValueError, TypeError):
        return None
    # A user may log a reach out against an earlier DAY, so the gap can be days
    # plus the offset. Modulo one day removes the days.
    gap = ((wall - utc).total_seconds() / 60) % (24 * 60)
    if gap > 14 * 60:
        gap -= 24 * 60                                  # 23h ahead is 1h behind
    offset = round(gap / 15) * 15
    if abs(gap - offset) > 3 or not (-12 * 60 <= offset <= 14 * 60):
        return None
    return offset


def _offset_suffix(minutes: int) -> str:
    sign = "-" if minutes < 0 else "+"
    minutes = abs(minutes)
    return f"{sign}{minutes // 60:02d}:{minutes % 60:02d}"


def _migrate_reach_out_timezones():
    """Give the reach outs logged before 16 Sep 2026 the timezone they were
    actually written in.

    THE PROBLEM
    `customer_reach_outs.occurred_at` used to be stored as a bare wall clock —
    "2026-09-14T16:26", the logger's own screen, with nothing saying which zone
    that screen was in. From 16 Sep a new row carries its UTC offset, so it
    names an instant and every reader can render it in their own time. The rows
    written before that cannot be converted, because nobody recorded the zone.

    WHY THEY CAN BE CONVERTED AFTER ALL
    Nobody recorded the zone, but the database recorded something that implies
    it: `created_at`, written by SQLite as `datetime('now')`, which is UTC. The
    gap between the wall clock the user saw and the UTC instant the server
    stamped IS that user's offset:

        occurred_at 2026-09-14T16:26  -  created_at 2026-09-14 10:56 UTC
                                      =  +05:30, which is India

    So this is not a guess about where the team sits. It is measured, per row,
    from evidence that was already in the table. A row logged from the US
    resolves to a US offset on its own.

    THE ONE COMPLICATION
    The DATE half of `occurred_at` is picked by the user — the form lets them
    log a reach out against an earlier day — while the TIME half is always
    "now". A back-dated row therefore sits whole days away from its
    `created_at`, so the raw difference is "N days + the offset". Taking it
    modulo 24 hours removes the days and leaves the offset, which is the only
    part that was ever a timezone.

    WHAT IT REFUSES TO TOUCH
      * rows that already carry an offset — so this is idempotent and a second
        run is a no-op
      * rows with no `created_at`, which have no evidence to read
      * a computed offset that is not a real one (not within 3 minutes of a quarter hour —
        see `reach_out_offset_minutes`,
        or outside UTC-12..UTC+14)
    Anything it cannot prove, it leaves exactly as it found it. A row left
    alone still displays the way it did yesterday; a row converted wrongly
    would move somebody's history by hours, which is the outcome worth paying
    a few skipped rows to avoid.
    """
    with get_db() as conn:
        exists = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='customer_reach_outs'"
        ).fetchone()
        if not exists:
            return
        rows = conn.execute(
            """SELECT id, occurred_at, created_at FROM customer_reach_outs
               WHERE created_at IS NOT NULL
                 AND occurred_at IS NOT NULL
                 AND occurred_at NOT LIKE '%+%'
                 AND occurred_at NOT LIKE '%Z'
                 AND occurred_at NOT LIKE '____-__-__T__:__-%'"""
        ).fetchall()
        if not rows:
            return

        updates = []
        for row in rows:
            minutes = reach_out_offset_minutes(str(row["occurred_at"]), str(row["created_at"]))
            if minutes is None:
                continue
            updates.append((f"{str(row['occurred_at'])[:16]}{_offset_suffix(minutes)}", row["id"]))

        if updates:
            conn.executemany(
                "UPDATE customer_reach_outs SET occurred_at = ? WHERE id = ?", updates
            )
            conn.commit()
        skipped = len(rows) - len(updates)
        print(
            f"[Migration] Reach out timezones: {len(updates)} row(s) stamped"
            + (f", {skipped} left alone (no usable evidence)" if skipped else "")
        )


def _migrate_missing_items_first_seen():
    """Bring the verified-sources tables up to the current shape.

    Runs on every boot and is idempotent: each step is skipped if already done,
    so a database left half-migrated by an interrupted start repairs itself.
    Adds, in order, the column then the index that depends on it — the reverse
    order cannot work, which is why the index is not in the boot script.

    Existing rows are backfilled from created_at so the "New" filter does not
    report the whole backlog as new on the first run after deploy.
    """
    with get_db() as conn:
        table = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' "
            "AND name='verified_sources_missing_items'"
        ).fetchone()
        if not table:
            return  # boot script creates it with the column already present

        cols = {row[1] for row in conn.execute(
            "PRAGMA table_info(verified_sources_missing_items)").fetchall()}

        registry_cols = {row[1] for row in conn.execute(
            "PRAGMA table_info(verified_sources_registry)").fetchall()}
        if "competitor_inventory" not in registry_cols:
            conn.execute(
                "ALTER TABLE verified_sources_registry ADD COLUMN competitor_inventory INTEGER")

        if "first_seen_at" not in cols:
            conn.execute(
                "ALTER TABLE verified_sources_missing_items ADD COLUMN first_seen_at TEXT")
            conn.execute(
                "UPDATE verified_sources_missing_items "
                "SET first_seen_at = COALESCE(created_at, last_synced_at)")

        # A row's problem, hashed. A re-sync compares it to decide whether the
        # issue is still the same one the human resolved.
        if "issue_fingerprint" not in cols:
            conn.execute(
                "ALTER TABLE verified_sources_missing_items ADD COLUMN issue_fingerprint TEXT")

        # The merchandiser's working columns off the right-hand side of the sheet.
        for column in ("sheet_note", "sheet_action_at", "sheet_done"):
            if column not in cols:
                conn.execute(
                    f"ALTER TABLE verified_sources_missing_items ADD COLUMN {column} TEXT")

        # Backfill any row still missing a first_seen_at (e.g. added by a build
        # that had the column but wrote NULL).
        conn.execute(
            "UPDATE verified_sources_missing_items "
            "SET first_seen_at = COALESCE(created_at, last_synced_at) "
            "WHERE first_seen_at IS NULL")

        # Backfill fingerprints for rows that predate the column. Without this
        # the next sync sees NULL != <hash> on every row, calls each one
        # "materially changed", and resets the whole table's first_seen_at —
        # which would make the "New (30d)" filter report the entire backlog.
        pending = conn.execute(
            "SELECT id, status, missing_colors FROM verified_sources_missing_items "
            "WHERE issue_fingerprint IS NULL"
        ).fetchall()
        if pending:
            import hashlib as _hashlib
            import json as _json

            def _fp(status, raw):
                try:
                    parsed = _json.loads(raw or "[]")
                    colours = parsed if isinstance(parsed, list) else []
                except Exception:
                    colours = []
                joined = ",".join(sorted(str(c).strip().lower() for c in colours if str(c).strip()))
                return _hashlib.sha1(f"{status}|{joined}".encode("utf-8")).hexdigest()

            conn.executemany(
                "UPDATE verified_sources_missing_items SET issue_fingerprint = ? WHERE id = ?",
                [(_fp(r[1], r[2]), r[0]) for r in pending],
            )

        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_vs_first_seen "
            "ON verified_sources_missing_items (first_seen_at)")
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_vs_sheet "
            "ON verified_sources_missing_items (sheet_name)")
        conn.commit()


def _migrate_customer_master_name_index():
    """Index the expression the customer lookups actually use.

    Every per-customer read — the popup's order history, Order Details,
    Analytics — filters with `lower(trim(customer_name)) = lower(trim(?))`.
    Wrapping the column in functions makes a plain index on `customer_name`
    useless, so SQLite full-scanned all ~11,700 rows on every one of those
    reads. The table has indexes on store, health_status, primary_persona,
    total_spend_365d and customer_country, but none that this query can use.

    SQLite supports indexes on expressions, and the expression here must match
    the query's TEXT exactly or the planner will ignore it. Verified on a copy
    of the live database: the plan moves from `SCAN customer_master` to
    `SEARCH customer_master USING INDEX idx_cm_customer_name (<expr>=?)`, and
    the lookup drops from ~3.8 ms to ~0.01 ms on fast local storage — a far
    larger saving on the WSL `/mnt/c` mount the live file sits on.

    Idempotent, and cheap to create: one index over a single text expression.
    """
    with get_db() as conn:
        existing = {row[1] for row in conn.execute("PRAGMA table_info(customer_master)").fetchall()}
        if "customer_name" not in existing:
            return  # table not created yet; the service's own DDL will make it
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_cm_customer_name "
            "ON customer_master(lower(trim(customer_name)))"
        )
        conn.commit()


def _migrate_shopify_refunds_multistore():
    """Widen `shopify_refunds` from TDO-only to every store, capture the real
    refund reason, and make duplicate rows structurally impossible.

    Three problems this fixes, all observed in live data:

    1. **Single-store.** The sync hardcoded TDO credentials, so a KOS, WDO or
       IM order could be flagged returned by Shopify while carrying no refund
       rows at all — the W List popup had to show "amounts not synced" for
       three of the four stores. A `store` column lets rows from all four
       coexist and be told apart.

    2. **No usable reason.** Every one of the existing rows reads
       `refund_reason = 'not_specified'`, because Shopify does not populate
       `refund_line_items[].reason` for this merchant. The human-entered reason
       lives on the refund's `note`, and the disposition in `restock_type`;
       neither was stored, so `refund_note` and `restock_type` are added here.

    3. **No product identity.** Sync inserts `product_id` / `variant_sku` so
       return counts can match `vendor_audit_data` by product rather than
       fuzzy title. Those columns were added to the INSERT before the schema,
       so existing DBs must get them via ALTER.

    4. **Duplicate rows.** The sync guards duplicates with a SELECT-then-INSERT
       check, which is not atomic and demonstrably did not hold: order #230003
       stored each of its three refund lines THREE times, so summing them
       reported $9,657.30 refunded against a $5,523.10 order. A SELECT cannot
       enforce an invariant; a UNIQUE index can. Existing duplicates are
       collapsed first (lowest id wins), because the index cannot be created
       over dirty data.

    Idempotent throughout: safe to run on every startup, and on a fresh
    database where the table has just been created.
    """
    with get_db() as conn:
        existing = {row[1] for row in conn.execute("PRAGMA table_info(shopify_refunds)").fetchall()}
        if not existing:
            return  # table not created yet; the schema DDL will make it

        for column, ddl in (
            ("store", "TEXT"),
            ("refund_note", "TEXT"),
            ("restock_type", "TEXT"),
            # Sync writes these for return_count_30d / product matching; older
            # DBs created before the columns existed must get them via ALTER.
            ("product_id", "TEXT"),
            ("variant_sku", "TEXT"),
        ):
            if column not in existing:
                conn.execute(f"ALTER TABLE shopify_refunds ADD COLUMN {column} {ddl}")

        # Existing rows all came from the TDO-only sync, so they can be
        # attributed rather than left null — otherwise every historical row
        # would be indistinguishable from an unattributed one.
        conn.execute("UPDATE shopify_refunds SET store = 'TDO' WHERE store IS NULL OR trim(store) = ''")

        # Collapse duplicates before the unique index can exist. Keeping the
        # lowest id preserves the earliest `synced_at`.
        conn.execute(
            """
            DELETE FROM shopify_refunds
             WHERE id NOT IN (
                   SELECT MIN(id) FROM shopify_refunds
                    GROUP BY store, order_id, product_title, refund_amount, refund_date
             )
            """
        )

        conn.execute(
            """
            CREATE UNIQUE INDEX IF NOT EXISTS idx_sref_unique
                ON shopify_refunds(store, order_id, product_title, refund_amount, refund_date)
            """
        )
        conn.execute("CREATE INDEX IF NOT EXISTS idx_sref_store ON shopify_refunds(store)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_sref_product ON shopify_refunds(product_id)")
        conn.commit()


def _migrate_custom_pages_template_type_constraint(db_path: str | None = None):
    """Remove the legacy two-template CHECK while preserving page relations.

    Template membership is validated by the application registry. Keeping it
    in a SQLite CHECK would require rebuilding this table for every new
    template, which is both slow and operationally risky.
    """
    # This migration changes connection-local foreign-key enforcement. Never
    # return that connection to the read pool with foreign keys disabled.
    with _db_session(db_path, api_read=False, immediate=False) as conn:
        create_row = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='custom_pages'"
        ).fetchone()
        create_sql = str(create_row[0] if create_row else "")
        normalized_sql = "".join(create_sql.lower().split())
        if "check(template_typein(" not in normalized_sql:
            return

        # This connection has not opened a transaction yet, so foreign-key
        # enforcement can be disabled for the atomic parent-table rebuild.
        conn.execute("PRAGMA foreign_keys=OFF")
        conn.execute("""
            CREATE TABLE custom_pages_new (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                icon TEXT DEFAULT 'TableProperties',
                template_type TEXT NOT NULL DEFAULT 'collection',
                data_source_id TEXT NOT NULL DEFAULT 'manual',
                source_type TEXT NOT NULL DEFAULT 'sheet' CHECK(source_type IN ('sheet', 'database')),
                sheet_url TEXT,
                tab_name TEXT,
                sources_json TEXT,
                filter_config TEXT,
                workspace_config TEXT NOT NULL DEFAULT '{}',
                sidebar_section TEXT,
                tools_config TEXT NOT NULL,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT DEFAULT CURRENT_TIMESTAMP
            )
        """)
        existing_columns = {str(row[1]) for row in conn.execute("PRAGMA table_info(custom_pages)").fetchall()}
        data_source_select = "data_source_id" if "data_source_id" in existing_columns else "template_type"
        conn.execute(f"""
            INSERT INTO custom_pages_new (
                id, title, icon, template_type, data_source_id, source_type, sheet_url, tab_name,
                sources_json, filter_config, workspace_config, sidebar_section,
                tools_config, created_at, updated_at
            )
            SELECT id, title, icon, template_type, {data_source_select}, source_type, sheet_url, tab_name,
                   sources_json, filter_config, workspace_config, sidebar_section,
                   tools_config, created_at, updated_at
              FROM custom_pages
        """)
        conn.execute("DROP TABLE custom_pages")
        conn.execute("ALTER TABLE custom_pages_new RENAME TO custom_pages")
        violations = conn.execute("PRAGMA foreign_key_check").fetchall()
        if violations:
            raise RuntimeError("Custom-page template migration failed foreign-key validation")


def _migrate_listing_style_nullable_facts(db_path: str | None = None):
    """Allow unknown extracted facts to remain NULL in Stage 2 databases."""
    with _db_session(db_path, api_read=False, immediate=False) as conn:
        columns = {
            str(row["name"]): int(row["notnull"])
            for row in conn.execute("PRAGMA table_info(listing_styles)").fetchall()
        }
        optional = {"brand", "title", "materials", "description", "measurements"}
        if not columns or not any(columns.get(name) for name in optional):
            return
        conn.execute("PRAGMA foreign_keys=OFF")
        conn.executescript("""
            CREATE TABLE listing_styles_new (
                id TEXT PRIMARY KEY,
                batch_id TEXT NOT NULL,
                vendor TEXT NOT NULL,
                brand TEXT,
                style_number TEXT,
                title TEXT,
                materials TEXT,
                description TEXT,
                measurements TEXT,
                unit_cost TEXT,
                vendor_retail TEXT,
                approved_price TEXT,
                currency TEXT,
                target_store TEXT,
                classification TEXT,
                proposed_actions_json TEXT NOT NULL DEFAULT '[]',
                verification_evidence_json TEXT NOT NULL DEFAULT '[]',
                status TEXT NOT NULL DEFAULT 'received',
                missing_fields_json TEXT NOT NULL DEFAULT '[]',
                provenance_json TEXT NOT NULL DEFAULT '{}',
                shopify_product_id TEXT,
                live_url TEXT,
                version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(batch_id) REFERENCES listing_intake_batches(id) ON DELETE CASCADE
            );
            INSERT INTO listing_styles_new
            SELECT id,batch_id,vendor,NULLIF(brand,''),style_number,NULLIF(title,''),
                   NULLIF(materials,''),NULLIF(description,''),NULLIF(measurements,''),
                   unit_cost,vendor_retail,approved_price,currency,target_store,classification,'[]','[]',
                   status,missing_fields_json,provenance_json,shopify_product_id,live_url,
                   version,created_at,updated_at
              FROM listing_styles;
            DROP TABLE listing_styles;
            ALTER TABLE listing_styles_new RENAME TO listing_styles;
            CREATE INDEX idx_listing_styles_batch_status ON listing_styles(batch_id, status);
            CREATE INDEX idx_listing_styles_number ON listing_styles(style_number COLLATE NOCASE);
        """)
        violations = conn.execute("PRAGMA foreign_key_check").fetchall()
        if violations:
            raise RuntimeError("Listing nullable-facts migration failed foreign-key validation")


def _migrate_listing_execution_columns(db_path: str | None = None):
    """Add Stage 4 plan/approval evidence without rebuilding existing Listing data."""
    with _db_session(db_path, api_read=False, immediate=False) as conn:
        tables = {
            str(row[0]) for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            ).fetchall()
        }
        additions = {
            "listing_styles": (
                ("proposed_actions_json", "TEXT NOT NULL DEFAULT '[]'"),
                ("verification_evidence_json", "TEXT NOT NULL DEFAULT '[]'"),
            ),
            "listing_batch_runs": (
                ("parent_run_id", "TEXT"),
                ("plan_hash", "TEXT"),
                ("approval_status", "TEXT"),
                ("approved_scope_json", "TEXT"),
                ("reviewed_by", "INTEGER"),
                ("reviewed_at", "TEXT"),
                ("rejection_reason", "TEXT"),
            ),
            "listing_inventory_candidates": (
                ("promoted_style_id", "TEXT"),
            ),
        }
        for table, columns in additions.items():
            if table not in tables:
                continue
            existing = {
                str(row[1]) for row in conn.execute(f"PRAGMA table_info({table})").fetchall()
            }
            for name, definition in columns:
                if name not in existing:
                    conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {definition}")


def _migrate_product_notes_user_scope():
    """Migrate product notes from global-per-style to per-user notes."""
    with get_db() as conn:
        cols = {row[1] for row in conn.execute("PRAGMA table_info(product_notes)").fetchall()}
        has_user_id = "user_id" in cols
        create_sql = (conn.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='product_notes'").fetchone() or [""])[0] or ""
        has_global_style_unique = "style_number    TEXT UNIQUE" in create_sql or "style_number TEXT UNIQUE" in create_sql
        if has_user_id and not has_global_style_unique:
            conn.execute("CREATE INDEX IF NOT EXISTS idx_product_notes_user_style ON product_notes(user_id, style_number)")
            return

        conn.execute("""
            CREATE TABLE IF NOT EXISTS product_notes_new (
                id              INTEGER PRIMARY KEY AUTOINCREMENT,
                style_number    TEXT NOT NULL,
                user_id         INTEGER NOT NULL DEFAULT 0,
                note            TEXT,
                updated_at      TEXT DEFAULT (datetime('now')),
                updated_by      TEXT,
                UNIQUE(style_number, user_id)
            )
        """)
        if has_user_id:
            conn.execute("""
                INSERT OR IGNORE INTO product_notes_new (id, style_number, user_id, note, updated_at, updated_by)
                SELECT id, style_number, COALESCE(user_id, 0), note, updated_at, updated_by FROM product_notes
            """)
        else:
            conn.execute("""
                INSERT OR IGNORE INTO product_notes_new (id, style_number, user_id, note, updated_at, updated_by)
                SELECT id, style_number, 0, note, updated_at, updated_by FROM product_notes
            """)
        conn.execute("DROP TABLE product_notes")
        conn.execute("ALTER TABLE product_notes_new RENAME TO product_notes")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_product_notes_user_style ON product_notes(user_id, style_number)")

def _migrate_variant_columns():
    """Add columns that were introduced after the initial schema. Idempotent."""
    migrations = [
        ("product_variants", "style_number", "TEXT"),
        ("product_variants", "color", "TEXT"),
        ("product_variants", "size", "TEXT"),
        ("product_variants", "image_id", "TEXT"),
        ("product_variants", "inventory_item_id", "TEXT"),
        ("work_orders", "display_id", "TEXT"),
        ("work_orders", "is_archived", "INTEGER NOT NULL DEFAULT 0"),
        ("vendor_audit_data", "tdo_meta_description", "TEXT"),
        ("vendor_audit_data", "wdo_meta_description", "TEXT"),
        ("vendor_audit_data", "kos_meta_description", "TEXT"),
        ("vendor_audit_data", "im_meta_description", "TEXT"),
        ("ai_description_drafts", "ai_generated_meta_description", "TEXT"),
        ("freshdesk_tickets", "support_email", "TEXT"),
        ("freshdesk_tickets", "recipient_emails_json", "TEXT"),
        ("freshdesk_tickets", "group_name", "TEXT"),
        ("freshdesk_tickets", "email_config_id", "INTEGER"),
        # freshdesk_tickets.has_attachments — 1/0 once checked via the
        # per-ticket Freshdesk API (ticket + conversations), NULL = not yet
        # checked. Used by the Inventory Update email feed (Listing Maintenance).
        ("freshdesk_tickets", "has_attachments", "INTEGER"),
        # freshdesk_tickets.attachment_kind — 'doc' (any non-image file: pdf/csv/
        # xls/etc.), 'image' (only images, usually customer photos), or 'none'.
        # NULL = not yet classified. Drives the Inventory Update "Inventory" filter
        # (documents only) in Listing Maintenance.
        ("freshdesk_tickets", "attachment_kind", "TEXT"),
        # content_data.process — what work the employee did on each row
        # (e.g. 'Wriiten' [sic], 'Internal Linking', 'Tagging'). Added after the
        # initial import so existing DBs need this ALTER on next init_db().
        ("content_data", "process", "TEXT"),
        # content_data.ai_human — AI / Human / Hybrid classification
        ("content_data", "ai_human", "TEXT"),
        ("content_sheet_rows", "ai_human", "TEXT"),
        # blog_topics.status — pending/accepted/written/rejected. Added after
        # the initial blog_topics schema so existing rows need this ALTER.
        ("blog_topics", "status", "TEXT DEFAULT 'pending'"),
        ("seo_audit_known_urls", "last_modified", "TEXT"),
        ("listing_audit_results", "impact_metrics", "TEXT"),
        ("listing_audit_results", "severity_breakdown", "TEXT"),
        ("listing_audit_results", "vendor_ranking", "TEXT"),
        ("listing_audit_results", "local_json", "TEXT"),
        ("seo_audit_known_urls", "image_url", "TEXT"),
        ("seo_audit_runs", "ai_status", "TEXT DEFAULT 'idle'"),
        ("seo_audit_runs", "ai_progress", "INTEGER DEFAULT 0"),
        ("seo_audit_runs", "ai_total", "INTEGER DEFAULT 0"),
        ("seo_audit_page_results", "response_time_ms", "REAL"),
        ("seo_audit_page_results", "page_size_bytes", "INTEGER"),
        ("seo_audit_page_results", "has_viewport", "INTEGER"),
        ("seo_audit_page_results", "structured_data_types", "TEXT"),
        ("seo_audit_page_results", "body_text", "TEXT"),
        ("seo_audit_page_results", "images_without_alt", "TEXT"),
        ("seo_audit_page_results", "ai_processed", "INTEGER DEFAULT 0"),
        ("cs_fraud_flags", "review_status", "TEXT"),
        ("cs_fraud_flags", "review_note", "TEXT"),
        # Fix schema bug — service_code and vendor were missing from CREATE TABLE
        ("shipstation_oos_shipments", "service_code", "TEXT"),
        ("shipstation_oos_shipments", "vendor", "TEXT"),
        # Phase 3: manager -> department relationship (app.db). No cross-DB FK
        # is possible (users live in hitl.db); enforced in code (authz).
        ("departments", "manager_id", "INTEGER"),
        ("viktor_product_activity", "approval_first", "INTEGER NOT NULL DEFAULT 0"),
        ("viktor_product_activity", "policy_version", "TEXT"),
        ("viktor_product_activity", "request_payload", "TEXT NOT NULL DEFAULT '{}'"),
        ("viktor_product_activity", "result_json", "TEXT"),
        ("viktor_product_activity", "viktor_thread_id", "TEXT"),
        ("viktor_product_activity", "viktor_run_id", "TEXT"),
        ("viktor_product_activity", "provider_status", "TEXT"),
        ("viktor_product_activity", "requires_action_prompt", "TEXT"),
        ("viktor_product_activity", "duration_ms", "INTEGER"),
        ("viktor_product_activity", "credits", "REAL"),
        ("viktor_product_activity", "cost_usd", "REAL"),
        ("viktor_product_activity", "cost_source", "TEXT"),
        ("viktor_product_activity", "started_at", "TEXT"),
        ("viktor_product_activity", "finished_at", "TEXT"),
        ("viktor_product_activity_attempts", "usage_reported", "INTEGER NOT NULL DEFAULT 0"),
        ("shopify_queue", "actor_user_id", "INTEGER"),
    ]
    with get_db() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS product_review_summary (
                style TEXT PRIMARY KEY,
                source_style TEXT,
                vendor TEXT,
                total_reviews INTEGER NOT NULL DEFAULT 0,
                avg_rating REAL NOT NULL DEFAULT 0,
                low_rated_count INTEGER NOT NULL DEFAULT 0,
                last_review_date TEXT,
                synced_at TEXT DEFAULT (datetime('now'))
            )
        """)
        conn.execute("CREATE INDEX IF NOT EXISTS idx_prs_total_reviews ON product_review_summary(total_reviews)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_prs_avg_rating ON product_review_summary(avg_rating)")
        # Backfill table for older DBs.
        conn.execute("""
            CREATE TABLE IF NOT EXISTS content_sheet_rows (
                id           INTEGER PRIMARY KEY AUTOINCREMENT,
                sheet_id     TEXT NOT NULL,
                sheet_tab    TEXT NOT NULL,
                sheet_row    INTEGER NOT NULL,
                date         TEXT,
                live_url     TEXT NOT NULL,
                employee     TEXT,
                status       TEXT,
                type         TEXT,
                process      TEXT,
                ai_human     TEXT,
                imported_at  TEXT DEFAULT (datetime('now')),
                UNIQUE(sheet_id, sheet_tab, sheet_row)
            )
        """)
        conn.execute("CREATE INDEX IF NOT EXISTS idx_csr_date ON content_sheet_rows(date)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_csr_employee ON content_sheet_rows(employee)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_csr_type ON content_sheet_rows(type)")

        for table, col, col_type in migrations:
            try:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {col_type}")
                print(f"[DB] Added column {table}.{col}")
            except Exception:
                pass  # column already exists

        conn.execute("CREATE INDEX IF NOT EXISTS idx_shopify_queue_actor_user_id ON shopify_queue(actor_user_id)")
        
        # ── New columns for users table ──────────────────
        for col_sql in [
            "ALTER TABLE users ADD COLUMN department_id INTEGER REFERENCES departments(id)",
            "ALTER TABLE users ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE users ADD COLUMN created_by INTEGER REFERENCES users(id)",
            "ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0",
        ]:
            try:
                conn.execute(col_sql)
                print(f"[DB] Added column to users table")
            except Exception:
                pass  # column already exists

        # One manager leads at most one department (UNIQUE permits multiple NULLs).
        try:
            conn.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS idx_departments_manager "
                "ON departments(manager_id)"
            )
        except Exception:
            pass
        
        # ── New columns for work_orders table ────────────
        for col_sql in [
            "ALTER TABLE work_orders ADD COLUMN recurrence_rule TEXT",
            "ALTER TABLE work_orders ADD COLUMN recurrence_next_due TEXT",
            "ALTER TABLE work_orders ADD COLUMN department_id INTEGER REFERENCES departments(id)",
            "ALTER TABLE work_orders ADD COLUMN imported_from TEXT",
            "ALTER TABLE work_orders ADD COLUMN time_spent_minutes INTEGER DEFAULT 0",
            "ALTER TABLE work_orders ADD COLUMN pending_reason TEXT",
            "ALTER TABLE work_orders ADD COLUMN started_at TEXT",
            "ALTER TABLE work_orders ADD COLUMN completed_at TEXT",
            "ALTER TABLE work_orders ADD COLUMN actual_time_minutes INTEGER DEFAULT 0",
            "ALTER TABLE work_orders ADD COLUMN amount_target REAL DEFAULT 0",
            "ALTER TABLE work_orders ADD COLUMN amount_done REAL DEFAULT 0",
            "ALTER TABLE work_orders ADD COLUMN amount_unit TEXT",
            "ALTER TABLE work_orders ADD COLUMN progress_percent REAL DEFAULT 0",
        ]:
            try:
                conn.execute(col_sql)
                print(f"[DB] Added column to work_orders table")
            except Exception:
                pass  # column already exists

        # ── New columns for work_order_subtasks table ─────
        for col_sql in [
            "ALTER TABLE work_order_subtasks ADD COLUMN start_date TEXT",
            "ALTER TABLE work_order_subtasks ADD COLUMN priority TEXT DEFAULT 'medium'",
            "ALTER TABLE work_order_subtasks ADD COLUMN status TEXT DEFAULT 'open'",
            "ALTER TABLE work_order_subtasks ADD COLUMN time_spent_minutes INTEGER DEFAULT 0",
            "ALTER TABLE work_order_subtasks ADD COLUMN pending_reason TEXT",
            "ALTER TABLE work_order_subtasks ADD COLUMN started_at TEXT",
            "ALTER TABLE work_order_subtasks ADD COLUMN actual_time_minutes INTEGER DEFAULT 0",
            "ALTER TABLE work_order_subtasks ADD COLUMN amount_target REAL DEFAULT 0",
            "ALTER TABLE work_order_subtasks ADD COLUMN amount_done REAL DEFAULT 0",
            "ALTER TABLE work_order_subtasks ADD COLUMN amount_unit TEXT",
            "ALTER TABLE work_order_subtasks ADD COLUMN progress_percent REAL DEFAULT 0",
        ]:
            try:
                conn.execute(col_sql)
                print(f"[DB] Added column to work_order_subtasks table")
            except Exception:
                pass  # column already exists
        
        # Migrate old "viewer" role to "employee"
        try:
            conn.execute("UPDATE users SET role = 'employee' WHERE role = 'viewer'")
        except Exception:
            pass
        
        # Vendor audit data — description/options columns for SKU audit
        for col_sql in [
            "ALTER TABLE vendor_audit_data ADD COLUMN tdo_description TEXT",
            "ALTER TABLE vendor_audit_data ADD COLUMN wdo_description TEXT",
            "ALTER TABLE vendor_audit_data ADD COLUMN kos_description TEXT",
            "ALTER TABLE vendor_audit_data ADD COLUMN im_description TEXT",
            "ALTER TABLE vendor_audit_data ADD COLUMN tdo_options TEXT",
            "ALTER TABLE vendor_audit_data ADD COLUMN wdo_options TEXT",
            "ALTER TABLE vendor_audit_data ADD COLUMN kos_options TEXT",
            "ALTER TABLE vendor_audit_data ADD COLUMN im_options TEXT",
        ]:
            try:
                conn.execute(col_sql)
                print(f"[DB] Added column to vendor_audit_data")
            except Exception:
                pass

        # Vendor audit data — rename units_sold_7d → units_sold_30d
        try:
            conn.execute("ALTER TABLE vendor_audit_data RENAME COLUMN units_sold_7d TO units_sold_30d")
            print("[DB] Renamed vendor_audit_data.units_sold_7d → units_sold_30d")
        except Exception:
            pass  # already renamed or older SQLite

        # Vendor audit data — new sales columns + price columns
        for col_sql in [
            "ALTER TABLE vendor_audit_data ADD COLUMN units_sold_7d INTEGER DEFAULT 0",
            "ALTER TABLE vendor_audit_data ADD COLUMN units_sold_24h INTEGER DEFAULT 0",
            "ALTER TABLE vendor_audit_data ADD COLUMN price REAL",
            "ALTER TABLE vendor_audit_data ADD COLUMN compare_at_price REAL",
            "ALTER TABLE vendor_audit_data ADD COLUMN units_sold_90d INTEGER DEFAULT 0",
            "ALTER TABLE vendor_audit_data ADD COLUMN units_sold_180d INTEGER DEFAULT 0",
            "ALTER TABLE vendor_audit_data ADD COLUMN images_json TEXT",
            "ALTER TABLE vendor_audit_data ADD COLUMN has_video INTEGER DEFAULT 0",
            "ALTER TABLE vendor_audit_data ADD COLUMN has_structured_description INTEGER DEFAULT 0",
            "ALTER TABLE vendor_audit_data ADD COLUMN has_material_care INTEGER DEFAULT 0",
            "ALTER TABLE vendor_audit_data ADD COLUMN image_quality_json TEXT",
            "ALTER TABLE vendor_audit_data ADD COLUMN image_quality_last_audited TEXT",
        ]:
            try:
                conn.execute(col_sql)
                print(f"[DB] Added column to vendor_audit_data")
            except Exception:
                pass

        # Hubstaff screenshots — url column
        for col_sql in [
            "ALTER TABLE hubstaff_screenshots ADD COLUMN url TEXT",
            "ALTER TABLE hubstaff_screenshots ADD COLUMN thumb_url TEXT",
        ]:
            try:
                conn.execute(col_sql)
                print("[DB] Added column hubstaff_screenshots.url")
            except Exception:
                pass

        # Hubstaff daily reports are one row per user per date. Older syncs
        # used an auto id, so repeated 7-day syncs could append duplicates.
        try:
            conn.execute("""
                DELETE FROM hubstaff_daily_reports
                WHERE id NOT IN (
                    SELECT MAX(id)
                    FROM hubstaff_daily_reports
                    GROUP BY report_date, user_id
                )
            """)
            conn.execute("""
                CREATE UNIQUE INDEX IF NOT EXISTS idx_hdr_report_date_user
                ON hubstaff_daily_reports(report_date, user_id)
            """)
        except Exception as e:
            print(f"[DB] Hubstaff daily report dedupe/index skipped: {e}")

        # Cross-store style index for variants
        try:
            conn.execute("CREATE INDEX IF NOT EXISTS idx_pv_style_number ON product_variants(style_number)")
        except Exception:
            pass
        try:
            conn.execute("CREATE INDEX IF NOT EXISTS idx_pv_inventory_item ON product_variants(inventory_item_id)")
        except Exception:
            pass
        try:
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_pv_product_store_lower "
                "ON product_variants(product_id, LOWER(store_name))"
            )
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_pv_store_inventory_item "
                "ON product_variants(store_name, inventory_item_id)"
            )
        except Exception as exc:
            print(f"[DB] product variant index skipped: {exc}")
        try:
            columns = {row["name"] for row in conn.execute("PRAGMA table_info(custom_page_connections)")}
            if columns and "webhook_token" not in columns:
                conn.execute("ALTER TABLE custom_page_connections ADD COLUMN webhook_token TEXT")
            if columns:
                import json as _json
                pending = conn.execute(
                    """SELECT id, config_json FROM custom_page_connections
                       WHERE kind='webhook' AND (webhook_token IS NULL OR webhook_token='')"""
                ).fetchall()
                for row in pending:
                    try:
                        token = _json.loads(row["config_json"] or "{}").get("webhook_token")
                    except (TypeError, ValueError):
                        token = None
                    if isinstance(token, str) and token.strip():
                        conn.execute(
                            "UPDATE custom_page_connections SET webhook_token=? WHERE id=?",
                            (token.strip()[:200], row["id"]),
                        )
                conn.execute(
                    """CREATE UNIQUE INDEX IF NOT EXISTS idx_custom_page_webhook_token
                       ON custom_page_connections(webhook_token)
                       WHERE webhook_token IS NOT NULL"""
                )
            conn.execute(
                """CREATE INDEX IF NOT EXISTS idx_custom_page_webhook_events_recent
                   ON custom_page_webhook_events(connection_id, received_at)"""
            )
        except Exception as exc:
            print(f"[DB] webhook index skipped: {exc}")
        # Process index for the employee report breakdown query
        try:
            conn.execute("CREATE INDEX IF NOT EXISTS idx_cd_process ON content_data(process)")
        except Exception:
            pass

        conn.execute("""CREATE TABLE IF NOT EXISTS content_url_images (
            url         TEXT PRIMARY KEY,
            image_url   TEXT NOT NULL,
            fetched_at  TEXT DEFAULT (datetime('now'))
        )""")

        # ── Migration: seo_audit_known_urls (added later) ──
        conn.execute("""CREATE TABLE IF NOT EXISTS seo_audit_known_urls (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            url             TEXT UNIQUE NOT NULL,
            url_hash        TEXT NOT NULL,
            store           TEXT NOT NULL DEFAULT 'tdo',
            page_type       TEXT,
            first_seen      TEXT DEFAULT (datetime('now')),
            last_seen       TEXT DEFAULT (datetime('now')),
            active          INTEGER DEFAULT 1,
            last_modified   TEXT,
            image_url       TEXT
        )""")
        try:
            conn.execute("CREATE INDEX IF NOT EXISTS idx_saku_hash ON seo_audit_known_urls(url_hash)")
        except Exception:
            pass
        try:
            conn.execute("CREATE INDEX IF NOT EXISTS idx_saku_store ON seo_audit_known_urls(store)")
        except Exception:
            pass


        try:
            conn.execute("CREATE TABLE IF NOT EXISTS ad_media_attachments (id INTEGER PRIMARY KEY AUTOINCREMENT, ad_id TEXT, file_path TEXT, file_name TEXT, media_type TEXT, ad_text TEXT DEFAULT '', uploaded_at TEXT DEFAULT CURRENT_TIMESTAMP)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_ama_ad_id ON ad_media_attachments(ad_id)")
            conn.execute("CREATE TABLE IF NOT EXISTS dashboard_media_library (id INTEGER PRIMARY KEY AUTOINCREMENT, file_path TEXT, file_name TEXT, media_type TEXT, default_text TEXT DEFAULT '', uploaded_at TEXT DEFAULT CURRENT_TIMESTAMP)")
            conn.execute("CREATE TABLE IF NOT EXISTS publish_history (id INTEGER PRIMARY KEY AUTOINCREMENT, ad_id TEXT, platform TEXT, post_url TEXT, platform_post_id TEXT, published_at TEXT DEFAULT CURRENT_TIMESTAMP)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_ph_ad_id ON publish_history(ad_id)")
            
            # Ensure platform_post_id column exists for backwards-compatibility
            cursor = conn.execute("PRAGMA table_info(publish_history)")
            cols = [row[1] for row in cursor.fetchall()]
            if "platform_post_id" not in cols:
                conn.execute("ALTER TABLE publish_history ADD COLUMN platform_post_id TEXT")
            library_cols = {row[1] for row in conn.execute("PRAGMA table_info(dashboard_media_library)").fetchall()}
            if "storage_provider" not in library_cols:
                conn.execute("ALTER TABLE dashboard_media_library ADD COLUMN storage_provider TEXT DEFAULT 'cloudinary'")
            if "cloudinary_public_id" not in library_cols:
                conn.execute("ALTER TABLE dashboard_media_library ADD COLUMN cloudinary_public_id TEXT")
            if "cloudinary_resource_type" not in library_cols:
                conn.execute("ALTER TABLE dashboard_media_library ADD COLUMN cloudinary_resource_type TEXT")
            conn.executescript("""
                CREATE TABLE IF NOT EXISTS user_preferences (
                    id          INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id     INTEGER NOT NULL,
                    pref_key    TEXT NOT NULL,
                    pref_value  TEXT NOT NULL,
                    updated_at  TEXT DEFAULT CURRENT_TIMESTAMP,
                    UNIQUE(user_id, pref_key)
                );
            """)
        except Exception as e:
            print(f"[DB] Media library / preferences migration skipped: {e}")

        # SOP & Task Tracker Integration Tables
        try:
            # 1. Alter work_orders
            for col in ["sop_id INTEGER", "sop_version_id INTEGER", "sop_run_id INTEGER", "task_template_id INTEGER", "task_id INTEGER"]:
                try:
                    conn.execute(f"ALTER TABLE work_orders ADD COLUMN {col}")
                except Exception:
                    pass
            # 2. Alter work_order_subtasks
            try:
                conn.execute("ALTER TABLE work_order_subtasks ADD COLUMN is_required INTEGER NOT NULL DEFAULT 0")
            except Exception:
                pass

            # 3. Create tables
            conn.executescript("""
                CREATE TABLE IF NOT EXISTS sops (
                    id          INTEGER PRIMARY KEY AUTOINCREMENT,
                    name        TEXT NOT NULL,
                    description TEXT,
                    owner_id    INTEGER REFERENCES users(id),
                    created_at  TEXT NOT NULL,
                    updated_at  TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS sop_versions (
                    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
                    sop_id              INTEGER NOT NULL REFERENCES sops(id) ON DELETE CASCADE,
                    version_number      TEXT NOT NULL,
                    approval_status     TEXT NOT NULL DEFAULT 'DRAFT',
                    is_active           INTEGER NOT NULL DEFAULT 0,
                    review_cadence_days INTEGER DEFAULT 90,
                    next_review_date    TEXT,
                    created_by          INTEGER REFERENCES users(id),
                    approved_by         INTEGER REFERENCES users(id),
                    approved_at         TEXT,
                    created_at          TEXT NOT NULL,
                    updated_at          TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS sop_runs (
                    id               INTEGER PRIMARY KEY AUTOINCREMENT,
                    sop_id           INTEGER NOT NULL REFERENCES sops(id),
                    sop_version_id   INTEGER NOT NULL REFERENCES sop_versions(id),
                    work_order_id    INTEGER REFERENCES work_orders(sqlid) ON DELETE SET NULL,
                    started_by       INTEGER NOT NULL REFERENCES users(id),
                    assignee_id      INTEGER REFERENCES users(id),
                    status           TEXT NOT NULL DEFAULT 'open',
                    failure_reason   TEXT,
                    started_at       TEXT NOT NULL,
                    completed_at     TEXT,
                    due_date         TEXT,
                    created_at       TEXT NOT NULL,
                    updated_at       TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS task_templates (
                    id              INTEGER PRIMARY KEY AUTOINCREMENT,
                    name            TEXT NOT NULL UNIQUE,
                    workflow_type   TEXT NOT NULL DEFAULT 'hourly',
                    style           TEXT,
                    assignee        TEXT,
                    priority        TEXT,
                    status          TEXT,
                    expected_hours  REAL,
                    expected_deadline TEXT,
                    images          TEXT,
                    videos          TEXT,
                    created_at      TEXT NOT NULL,
                    updated_at      TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS task_template_checklists (
                    id               INTEGER PRIMARY KEY AUTOINCREMENT,
                    task_template_id INTEGER NOT NULL REFERENCES task_templates(id) ON DELETE CASCADE,
                    title            TEXT NOT NULL,
                    is_required      INTEGER NOT NULL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS sop_task_details (
                    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
                    sop_task_key        TEXT UNIQUE NOT NULL,
                    workflow_type       TEXT NOT NULL DEFAULT 'hourly',
                    style               TEXT,
                    assignee            TEXT,
                    priority            TEXT,
                    status              TEXT,
                    expected_hours      REAL,
                    expected_deadline   TEXT,
                    images              TEXT,
                    videos              TEXT,
                    department          TEXT
                );

                CREATE TABLE IF NOT EXISTS sop_stage_progress (
                    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
                    sop_task_key        TEXT NOT NULL,
                    stage_idx           INTEGER NOT NULL,
                    status              TEXT NOT NULL DEFAULT 'wait',
                    assigned_to         TEXT,
                    urgency             TEXT NOT NULL DEFAULT 'normal',
                    due_date            TEXT,
                    notes               TEXT,
                    images              TEXT,
                    videos              TEXT,
                    links               TEXT,
                    UNIQUE(sop_task_key, stage_idx)
                );
            """)
            # Safe migration for description, reference_links & department in sop_task_details
            try:
                conn.execute("ALTER TABLE sop_task_details ADD COLUMN description TEXT")
            except Exception:
                pass
            try:
                conn.execute("ALTER TABLE sop_task_details ADD COLUMN reference_links TEXT")
            except Exception:
                pass
            try:
                conn.execute("ALTER TABLE sop_task_details ADD COLUMN department TEXT")
            except Exception:
                pass
            try:
                conn.execute("ALTER TABLE sop_task_details ADD COLUMN subtasks TEXT")
            except Exception:
                pass
            print("[DB] SOP and Task Template tables initialized successfully.")
        except Exception as e:
            print(f"[DB] SOP & Task Template migration failed: {e}")

        # Work order attachment asset buckets ('assigned' vs 'employee')
        try:
            cols = [r["name"] for r in conn.execute("PRAGMA table_info(work_order_attachments)").fetchall()]
            if "category" not in cols:
                conn.execute("ALTER TABLE work_order_attachments ADD COLUMN category TEXT")
                print("[DB] Added category column to work_order_attachments")
            conn.execute("""
                UPDATE work_order_attachments
                SET category = CASE
                    WHEN EXISTS (
                        SELECT 1 FROM work_orders w
                        WHERE w.sqlid = work_order_attachments.work_order_id
                          AND (work_order_attachments.uploaded_by = w.created_by)
                    ) THEN 'assigned'
                    WHEN EXISTS (
                        SELECT 1 FROM work_orders w
                        JOIN work_order_assignees wa ON wa.work_order_id = w.sqlid
                        WHERE w.sqlid = work_order_attachments.work_order_id
                          AND wa.user_id = work_order_attachments.uploaded_by
                    ) THEN 'employee'
                    ELSE 'assigned'
                END
                WHERE category IS NULL OR category = ''
            """)
            conn.commit()
            print("[DB] Work order attachment categories backfilled")
        except Exception as e:
            print(f"[DB] Work order attachment category migration failed: {e}")

        # Task Sheet data lives in Google Sheets (not SQLite)
        # No local table needed — sheets_service.py handles all read/write


def _seed_default_departments():
    """Insert the default departments if they don't exist yet.

    Uses INSERT OR IGNORE so it is fully idempotent — safe to call on every
    startup.

    Every name here MUST map to a live dashboard through `sectionsForDept` in
    SettingsPage.tsx, or the department seeds itself back on each restart while
    granting nothing. Three entries were removed on 2026-08-31 for exactly that
    reason — they were deleted from the database and this function silently
    recreated them on the next boot:
      • "ShipStation" — no dashboard of its own; the Warehouse department covers it
      • "Hubstaff"    — excluded by policy everywhere in Settings; grants nothing
    Task Tracker uses "ShipStation" and "Hubstaff" as sheet labels; those are a
    different concept and are untouched.
    """
    from datetime import datetime as _dt
    defaults = [
        ("SEO",                 "Search engine optimisation team"),
        ("Content",             "Content writing and blog team"),
        ("Ads",                 "Paid advertising team"),
        ("Customer Service",    "Support and customer-facing team"),
        ("Products",            "Product management team"),
        ("Listing",             "Product listing and merchandising team"),
        ("Listing Maintenance", "Merchant Center, vendor list, OOS and listing maintenance"),
        ("Warehouse",           "Warehouse inventory, shipping and stock operations"),
    ]
    now = _dt.utcnow().isoformat()
    with get_db() as conn:
        for name, description in defaults:
            try:
                conn.execute(
                    "INSERT OR IGNORE INTO departments (name, description, created_at) VALUES (?, ?, ?)",
                    (name, description, now)
                )
            except Exception:
                pass
    print("[DB] Default departments seeded")


def _import_store_credentials():
    """Copy store_credentials from data.db into app.db if app.db is empty."""
    src_path = settings.DATA_DB_PATH
    if not Path(src_path).exists():
        print(f"[DB] data.db not found at {src_path} — skipping credential import")
        return

    with get_db() as app_conn:
        existing = app_conn.execute("SELECT COUNT(*) FROM store_credentials").fetchone()[0]
        if existing > 0:
            return  # already imported

    src_conn = sqlite3.connect(src_path)
    src_conn.row_factory = sqlite3.Row
    try:
        rows = src_conn.execute("""
            SELECT store_name, shop_name, shop_domain, client_id, client_secret,
                   access_token, api_version, last_error, last_checked_at
            FROM store_credentials
        """).fetchall()
    except sqlite3.OperationalError as e:
        print(f"[DB] Could not read store credentials from {src_path}: {e}")
        rows = []
    finally:
        src_conn.close()

    if not rows:
        return

    with get_db() as app_conn:
        for r in rows:
            app_conn.execute("""
                INSERT OR IGNORE INTO store_credentials
                    (store_name, shop_name, shop_domain, client_id, client_secret,
                     access_token, api_version, last_error, last_checked_at)
                VALUES (?,?,?,?,?,?,?,?,?)
            """, (r["store_name"], r["shop_name"], r["shop_domain"],
                  r["client_id"], r["client_secret"], r["access_token"],
                  r["api_version"], r["last_error"], r["last_checked_at"]))
    print(f"[DB] Imported {len(rows)} store credentials from data.db to app.db")


def sync_env_tokens_to_db():
    """Upsert per-store tokens from env vars (e.g. TDO_SHOPIFY_TOKEN) into app.db."""
    from config import settings
    from datetime import datetime, timezone

    stores = ["tdo", "wdo", "kos", "im"]
    updated = 0
    now = datetime.now(timezone.utc).isoformat()
    with get_db() as conn:
        for store_key in stores:
            token = settings.STORE_TOKENS.get(store_key)
            domain = settings.STORE_DOMAINS.get(store_key)
            if not token and not domain:
                continue
            existing = conn.execute(
                "SELECT id FROM store_credentials WHERE LOWER(store_name) = ?",
                (store_key,)
            ).fetchone()
            if existing:
                if token:
                    conn.execute(
                        "UPDATE store_credentials SET access_token = ?, last_checked_at = ? WHERE id = ?",
                        (token, now, existing[0])
                    )
                if domain:
                    conn.execute(
                        "UPDATE store_credentials SET shop_domain = ?, last_checked_at = ? WHERE id = ?",
                        (domain, now, existing[0])
                    )
            else:
                conn.execute("""
                    INSERT INTO store_credentials (store_name, shop_name, shop_domain, access_token, api_version, last_checked_at)
                    VALUES (?, ?, ?, ?, '2024-04', ?)
                """, (store_key, store_key.upper(), domain or f"{store_key}.myshopify.com", token or "", now))
            updated += 1
        conn.commit()
    if updated:
        print(f"[DB] Synced {updated} store credential(s) from env vars to app.db")


def init_user_db():
    """Ensure hitl.db schema is up to date, including users table columns, view, and triggers."""
    print("[DB hitl] Running schema migration check on hitl.db...")
    with get_user_db() as conn:
        cursor = conn.cursor()
        
        # 1. Ensure users table exists in hitl.db
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'user',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            perm_email INTEGER DEFAULT 1,
            perm_whatsapp INTEGER DEFAULT 1,
            perm_freshdesk INTEGER DEFAULT 1,
            perm_settings INTEGER DEFAULT 1,
            perm_freshdesk_digest INTEGER DEFAULT 1,
            perm_external INTEGER DEFAULT 1,
            perm_inventory INTEGER DEFAULT 12,
            perm_dashboard INTEGER DEFAULT 1,
            last_login TIMESTAMP,
            email TEXT,
            name TEXT,
            password TEXT,
            updated_at TEXT,
            department_id INTEGER,
            is_active INTEGER DEFAULT 1,
            created_by INTEGER,
            must_change_password INTEGER DEFAULT 0,
            login_count INTEGER DEFAULT 0
        )
        """)

        # ── Centralized permission store (Phase 3) ─────────────
        # Role-level and user-level permission configuration, layered on top of
        # the static role matrix in backend/authz.py. Generic columns
        # (resource/section/subsection/action) so future modules/sections can
        # register themselves without schema changes.
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS permissions (
            id             INTEGER PRIMARY KEY AUTOINCREMENT,
            principal_type TEXT NOT NULL CHECK (principal_type IN ('role', 'user')),
            principal_id   TEXT NOT NULL,
            resource       TEXT NOT NULL,
            section        TEXT,
            subsection     TEXT,
            action         TEXT NOT NULL,
            effect         TEXT NOT NULL DEFAULT 'allow' CHECK (effect IN ('allow', 'deny')),
            scope          TEXT,
            created_by     INTEGER,
            created_at     TEXT DEFAULT CURRENT_TIMESTAMP,
            UNIQUE (principal_type, principal_id, resource, section, subsection, action)
        )
        """)
        cursor.execute("""
        CREATE INDEX IF NOT EXISTS idx_permissions_principal
        ON permissions (principal_type, principal_id)
        """)
        cursor.execute("""
        CREATE INDEX IF NOT EXISTS idx_permissions_resource
        ON permissions (resource)
        """)
        
        # 2. Check for missing columns and alter table to add them if they are missing
        cursor.execute("PRAGMA table_info(users)")
        existing_cols = {row["name"] for row in cursor.fetchall()}
        
        needed_cols = [
            ("perm_email", "INTEGER DEFAULT 1"),
            ("perm_whatsapp", "INTEGER DEFAULT 1"),
            ("perm_freshdesk", "INTEGER DEFAULT 1"),
            ("perm_settings", "INTEGER DEFAULT 1"),
            ("perm_freshdesk_digest", "INTEGER DEFAULT 1"),
            ("perm_external", "INTEGER DEFAULT 1"),
            ("perm_inventory", "INTEGER DEFAULT 12"),
            ("perm_dashboard", "INTEGER DEFAULT 1"),
            ("last_login", "TIMESTAMP"),
            ("email", "TEXT"),
            ("name", "TEXT"),
            ("password", "TEXT"),
            ("updated_at", "TEXT"),
            ("department_id", "INTEGER"),
            ("is_active", "INTEGER DEFAULT 1"),
            ("created_by", "INTEGER"),
            ("must_change_password", "INTEGER DEFAULT 0"),
            ("login_count", "INTEGER DEFAULT 0")
        ]
        
        for col_name, col_def in needed_cols:
            if col_name not in existing_cols:
                try:
                    cursor.execute(f"ALTER TABLE users ADD COLUMN {col_name} {col_def}")
                    print(f"[DB hitl] Added column users.{col_name}")
                except Exception as e:
                    print(f"[DB hitl] Failed to add column users.{col_name}: {e}")

        try:
            cursor.execute("CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users(lower(email))")
        except Exception as exc:
            print(f"[DB hitl] email index skipped: {exc}")
        
        # 3. Always recreate view and triggers to ensure they are up to date and correct
        try:
            cursor.execute("DROP TRIGGER IF EXISTS users_data_insert")
            cursor.execute("DROP TRIGGER IF EXISTS users_data_update")
            cursor.execute("DROP TRIGGER IF EXISTS users_data_delete")
            cursor.execute("DROP VIEW IF EXISTS users_data")
            
            cursor.execute("CREATE VIEW users_data AS SELECT * FROM users")
            
            cursor.execute("""
            CREATE TRIGGER users_data_insert
            INSTEAD OF INSERT ON users_data
            BEGIN
                INSERT INTO users (
                    id, username, password_hash, role, created_at,
                    email, name, password, updated_at, department_id,
                    is_active, created_by, must_change_password,
                    perm_email, perm_whatsapp, perm_freshdesk, perm_settings,
                    perm_freshdesk_digest, perm_external, perm_inventory,
                    perm_dashboard, last_login, login_count
                ) VALUES (
                    new.id,
                    COALESCE(new.username, new.email),
                    COALESCE(new.password_hash, new.password),
                    new.role,
                    new.created_at,
                    new.email,
                    new.name,
                    new.password,
                    new.updated_at,
                    new.department_id,
                    new.is_active,
                    new.created_by,
                    new.must_change_password,
                    COALESCE(new.perm_email, 1),
                    COALESCE(new.perm_whatsapp, 1),
                    COALESCE(new.perm_freshdesk, 1),
                    COALESCE(new.perm_settings, 1),
                    COALESCE(new.perm_freshdesk_digest, 1),
                    COALESCE(new.perm_external, 1),
                    COALESCE(new.perm_inventory, 12),
                    COALESCE(new.perm_dashboard, 1),
                    new.last_login,
                    COALESCE(new.login_count, 0)
                );
            END
            """)
            
            cursor.execute("""
            CREATE TRIGGER users_data_update
            INSTEAD OF UPDATE ON users_data
            BEGIN
                UPDATE users SET
                    username = COALESCE(new.username, new.email),
                    password_hash = COALESCE(new.password_hash, new.password),
                    role = new.role,
                    created_at = new.created_at,
                    email = new.email,
                    name = new.name,
                    password = new.password,
                    updated_at = new.updated_at,
                    department_id = new.department_id,
                    is_active = new.is_active,
                    created_by = new.created_by,
                    must_change_password = new.must_change_password,
                    perm_email = COALESCE(new.perm_email, perm_email),
                    perm_whatsapp = COALESCE(new.perm_whatsapp, perm_whatsapp),
                    perm_freshdesk = COALESCE(new.perm_freshdesk, perm_freshdesk),
                    perm_settings = COALESCE(new.perm_settings, perm_settings),
                    perm_freshdesk_digest = COALESCE(new.perm_freshdesk_digest, perm_freshdesk_digest),
                    perm_external = COALESCE(new.perm_external, perm_external),
                    perm_inventory = COALESCE(new.perm_inventory, perm_inventory),
                    perm_dashboard = COALESCE(new.perm_dashboard, perm_dashboard),
                    last_login = new.last_login,
                    login_count = COALESCE(new.login_count, login_count)
                WHERE id = old.id;
            END
            """)
            
            cursor.execute("""
            CREATE TRIGGER users_data_delete
            INSTEAD OF DELETE ON users_data
            BEGIN
                DELETE FROM users WHERE id = old.id;
            END
            """)
            print("[DB hitl] Recreated view and triggers successfully.")
        except Exception as e:
            print(f"[DB hitl] Failed to recreate triggers/view: {e}")



