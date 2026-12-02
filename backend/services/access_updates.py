"""Transaction-bound access revisions and a shared per-worker read cache."""
import asyncio
import hashlib
import time
from dataclasses import dataclass
from typing import Callable

from auth import is_active_user
from database import get_db, get_identity_admin_db, get_user_db, identity_storage_table


CACHE_TTL_SECONDS = 1.0


def ensure_access_updates_schema() -> None:
    """Run after identity and feature schemas; no backfill changes user grants."""
    with get_identity_admin_db() as conn:
        identity_table = identity_storage_table(conn)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS access_update_versions (
                user_id INTEGER PRIMARY KEY,
                revision INTEGER NOT NULL DEFAULT 0 CHECK(revision >= 0)
            )
        """)
        for table, column in (("visibility_rules", "user_id"), ("user_dashboard_feature_grants", "user_id"), (identity_table, "id")):
            for event in ("INSERT", "UPDATE", "DELETE"):
                timing = event
                when = ""
                if table == identity_table and event == "UPDATE":
                    tracked = ("role", "department_id", "is_active", "password_hash", "name", "email")
                    timing += " OF " + ", ".join(tracked)
                    # The compatibility view writes every physical column on
                    # each UPDATE, including activity updates. Compare values so
                    # merely setting last_login/updated_at does not invalidate.
                    when = "WHEN " + " OR ".join(f"OLD.{field} IS NOT NEW.{field}" for field in tracked)
                reference = "OLD" if event == "DELETE" else "NEW"
                statements = f"""
                    INSERT INTO access_update_versions (user_id, revision) VALUES ({reference}.{column}, 1)
                    ON CONFLICT(user_id) DO UPDATE SET revision = revision + 1;
                    INSERT INTO access_update_versions (user_id, revision) VALUES (0, 1)
                    ON CONFLICT(user_id) DO UPDATE SET revision = revision + 1;
                """
                if event == "UPDATE" and table != identity_table:
                    statements += f"""
                        INSERT INTO access_update_versions (user_id, revision)
                        SELECT OLD.{column}, 1 WHERE OLD.{column} != NEW.{column}
                        ON CONFLICT(user_id) DO UPDATE SET revision = revision + 1;
                    """
                # Static identifiers only; execute each DDL statement without
                # executescript's implicit COMMIT, preserving startup atomicity.
                conn.execute(f"""
                    CREATE TRIGGER IF NOT EXISTS access_revision_{table}_{event.lower()}
                    AFTER {timing} ON {table}
                    {when}
                    BEGIN {statements} END
                """)


def password_version(password_hash: str | None) -> str:
    """Keep a one-way comparison value in memory, never in an SSE payload."""
    return hashlib.sha256((password_hash or "").encode("utf-8")).hexdigest()


@dataclass(frozen=True)
class AccessIdentity:
    revision: int
    role: str
    active: bool
    password_version: str


@dataclass(frozen=True)
class AccessSnapshot:
    users: dict[int, AccessIdentity]
    directory: int
    menu: int
    reach_outs: int = 0
    audit: int = 0


def read_access_snapshot() -> AccessSnapshot:
    # One identity query for all connected users, rather than per-stream reads.
    with get_user_db() as conn:
        rows = conn.execute("""
            SELECT u.id, u.role, u.is_active, u.password_hash,
                   COALESCE(v.revision, 0) AS revision,
                   COALESCE((SELECT revision FROM access_update_versions WHERE user_id = 0), 0) AS directory_revision
            FROM users_data u
            LEFT JOIN access_update_versions v ON v.user_id = u.id
        """).fetchall()
    users = {
        row["id"]: AccessIdentity(
            revision=row["revision"], role=row["role"],
            active=is_active_user({"is_active": row["is_active"]}),
            password_version=password_version(row["password_hash"]),
        ) for row in rows
    }
    with get_db() as conn:
        # Tab switches are menu changes too, so open sessions hide/show tabs live.
        menu = conn.execute("SELECT COALESCE(SUM(revision), 0) FROM dashboard_menu_overrides").fetchone()[0]
        if conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'dashboard_tab_overrides'").fetchone():
            menu += conn.execute("SELECT COALESCE(SUM(revision), 0) FROM dashboard_tab_overrides").fetchone()[0]
        from services.customer_reach_outs import revision
        reach_outs = revision(conn)
        from routes.audit_dashboard import revision as audit_revision
        audit = audit_revision(conn)
    return AccessSnapshot(users=users, directory=rows[0]["directory_revision"] if rows else 0, menu=menu, reach_outs=reach_outs, audit=audit)


class AccessSnapshotCache:
    def __init__(self, reader: Callable[[], AccessSnapshot] = read_access_snapshot, *, ttl=CACHE_TTL_SECONDS, clock=time.monotonic):
        self._reader = reader
        self._ttl = ttl
        self._clock = clock
        self._lock = asyncio.Lock()
        self._snapshot: AccessSnapshot | None = None
        self._error: Exception | None = None
        self._refresh_at = 0.0

    async def get(self) -> AccessSnapshot:
        if self._clock() >= self._refresh_at:
            async with self._lock:
                if self._clock() >= self._refresh_at:
                    try:
                        self._snapshot = await asyncio.to_thread(self._reader)
                        self._error = None
                    except Exception as exc:
                        # Failed reads also receive a short TTL: a locked DB must
                        # not trigger one retry per connected browser.
                        self._error = exc
                    self._refresh_at = self._clock() + self._ttl
        if self._error is not None:
            raise self._error
        if self._snapshot is None:
            raise RuntimeError("Access snapshot is unavailable")
        return self._snapshot


snapshot_cache = AccessSnapshotCache()
