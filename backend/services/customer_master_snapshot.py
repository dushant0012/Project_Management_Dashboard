"""Persistence and validation for source-owned W List customer snapshots.

Profile refresh and order refresh have separate success semantics. A failed order
request must neither erase a profile nor replace previously verified metrics.
"""
from __future__ import annotations

import re
import sqlite3
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation


SOURCE_COLUMNS = (
    "store", "customer_name", "customer_email", "customer_phone",
    "customer_company", "customer_address", "customer_country", "primary_persona",
    "total_spend_365d", "aov", "frequency", "last_order_date", "health_status",
    "anomaly_risk", "recommendation", "manager_notes", "agent_notes",
    "shopify_revenue_generated", "shopify_orders_count", "shopify_top_order_name",
    "shopify_top_order_value", "shopify_revenue_daily", "shopify_top_orders",
    "first_order_date", "created_at", "synced_at",
)
EXTRA_COLUMNS = {
    "source_customer_id": "TEXT", "registered_at": "TEXT", "source_updated_at": "TEXT",
    "customer_city": "TEXT", "customer_province": "TEXT", "customer_zip": "TEXT", "source_currency": "TEXT",
    "lifetime_spend": "REAL", "lifetime_orders_count": "INTEGER",
    "order_metrics_status": "TEXT", "order_metrics_error": "TEXT", "metrics_as_of": "TEXT",
    "order_history_status": "TEXT",
    "source_active": "INTEGER NOT NULL DEFAULT 1",
}
LOCAL_COLUMNS = {"primary_persona", "health_status", "recommendation", "manager_notes", "agent_notes"}
METRIC_COLUMNS = {
    "total_spend_365d", "aov", "frequency", "last_order_date", "anomaly_risk",
    "shopify_revenue_generated", "shopify_orders_count", "shopify_top_order_name",
    "shopify_top_order_value", "shopify_revenue_daily", "shopify_top_orders",
    "first_order_date", "metrics_as_of",
}
HISTORY_COLUMNS = {"frequency", "shopify_orders_count", "first_order_date", "last_order_date", "shopify_top_orders"}


def _quote(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def _customer_references(conn: sqlite3.Connection) -> list[tuple[str, str, str]]:
    """Single-column foreign keys that point at customer_master."""
    refs: list[tuple[str, str, str]] = []
    tables = conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
    )
    for (table,) in tables:
        groups: dict[int, list] = {}
        for fk in conn.execute(f"PRAGMA foreign_key_list({_quote(table)})"):
            if fk[2] == "customer_master":
                groups.setdefault(fk[0], []).append(fk)
        for parts in groups.values():
            if len(parts) == 1:
                refs.append((table, parts[0][3], parts[0][4]))
    return refs


def _customer_fk_violation(conn: sqlite3.Connection):
    """A broken customer_master link. Other tables in app.db are not this migration's problem."""
    hit = conn.execute('PRAGMA foreign_key_check("customer_master")').fetchone()
    if hit:
        return hit
    seen: set[str] = set()
    for table, _child, _parent in _customer_references(conn):
        if table in seen:
            continue
        seen.add(table)
        for row in conn.execute(f"PRAGMA foreign_key_check({_quote(table)})"):
            if row[2] == "customer_master":
                return row
    return None


def migrate_identity(conn: sqlite3.Connection) -> None:
    """Remove the legacy name constraint atomically, retaining IDs and dependents.

    Called before schema writes on a connection without an active transaction.
    Foreign keys must be disabled *before* BEGIN; disabling them mid-transaction
    is a SQLite no-op and would cascade-delete custom values during the rebuild.
    No values are reconstructed: every existing column is copied verbatim.
    """
    table = conn.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='customer_master'").fetchone()
    if not table or not re.search(r"UNIQUE\s*\(\s*store\s*,\s*customer_name\s*\)", table[0], re.I):
        return
    if conn.in_transaction:
        raise RuntimeError("Customer identity migration requires a dedicated connection before writes")
    fk_enabled = conn.execute("PRAGMA foreign_keys").fetchone()[0]
    conn.execute("PRAGMA foreign_keys=OFF")
    try:
        conn.execute("BEGIN IMMEDIATE")
        # Another process may have migrated while this connection awaited the lock.
        sql = conn.execute("SELECT sql FROM sqlite_master WHERE name='customer_master'").fetchone()[0]
        if not re.search(r"UNIQUE\s*\(\s*store\s*,\s*customer_name\s*\)", sql, re.I):
            conn.commit()
            return
        removed = 0
        for table, child_col, parent_col in _customer_references(conn):
            cursor = conn.execute(
                f"DELETE FROM {_quote(table)} WHERE {_quote(child_col)} IS NOT NULL "
                f"AND {_quote(child_col)} NOT IN (SELECT {_quote(parent_col)} FROM customer_master)"
            )
            removed += cursor.rowcount or 0
        if removed:
            print(f"[CustomerMaster] Removed {removed} orphan row(s) that referenced a missing customer")
        if _customer_fk_violation(conn):
            raise sqlite3.IntegrityError("Repair existing foreign-key violations before customer migration")
        views = conn.execute("SELECT name, sql FROM sqlite_master WHERE type='view'").fetchall()
        objects = conn.execute("SELECT sql FROM sqlite_master WHERE tbl_name='customer_master' AND type IN ('index','trigger') AND sql IS NOT NULL").fetchall()
        # Drop views temporarily so ALTER TABLE can validate the schema. All DDL
        # and data changes roll back together if copying or validation fails.
        for name, _ in views:
            conn.execute('DROP VIEW "' + name.replace('"', '""') + '"')
        create_sql = re.sub(r",?\s*UNIQUE\s*\(\s*store\s*,\s*customer_name\s*\)", "", sql, flags=re.I)
        create_sql = re.sub(r"(CREATE\s+TABLE\s+)(?:\"customer_master\"|customer_master)", r"\1customer_master_identity_new", create_sql, count=1, flags=re.I)
        conn.execute(create_sql)
        columns = [r[1] for r in conn.execute("PRAGMA table_info(customer_master)")]
        names = ",".join('"' + c.replace('"', '""') + '"' for c in columns)
        old_count = conn.execute("SELECT COUNT(*) FROM customer_master").fetchone()[0]
        has_sequence = conn.execute("SELECT 1 FROM sqlite_master WHERE name='sqlite_sequence'").fetchone()
        sequence = conn.execute("SELECT seq FROM sqlite_sequence WHERE name='customer_master'").fetchone() if has_sequence else None
        conn.execute(f"INSERT INTO customer_master_identity_new ({names}) SELECT {names} FROM customer_master")
        if conn.execute("SELECT COUNT(*) FROM customer_master_identity_new").fetchone()[0] != old_count:
            raise sqlite3.IntegrityError("Customer migration row-count mismatch")
        conn.execute("DROP TABLE customer_master")
        conn.execute("ALTER TABLE customer_master_identity_new RENAME TO customer_master")
        if sequence:
            conn.execute("UPDATE sqlite_sequence SET seq=MAX(seq, ?) WHERE name='customer_master'", (sequence[0],))
        for (statement,) in objects:
            conn.execute(statement)
        for _, statement in views:
            conn.execute(statement)
        if _customer_fk_violation(conn):
            raise sqlite3.IntegrityError("Customer migration foreign-key validation failed")
        conn.commit()
    except BaseException:
        conn.rollback()
        raise
    finally:
        conn.execute(f"PRAGMA foreign_keys={int(fk_enabled)}")


def ensure_snapshot_schema(conn: sqlite3.Connection) -> None:
    existing = {r[1] for r in conn.execute("PRAGMA table_info(customer_master)")}
    for column, kind in EXTRA_COLUMNS.items():
        if column not in existing:
            conn.execute(f"ALTER TABLE customer_master ADD COLUMN {column} {kind}")
    conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_cm_source_identity ON customer_master(store, source_customer_id) WHERE source_customer_id IS NOT NULL")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_cm_name ON customer_master(store, customer_name)")
    if "customer_email" in existing:
        conn.execute("CREATE INDEX IF NOT EXISTS idx_cm_legacy_email ON customer_master(store, lower(trim(customer_email))) WHERE source_customer_id IS NULL")
    conn.execute("""CREATE TABLE IF NOT EXISTS customer_master_sync_stores (
        store TEXT PRIMARY KEY, status TEXT NOT NULL, started_at TEXT, finished_at TEXT,
        last_success_at TEXT, rows_synced INTEGER NOT NULL DEFAULT 0,
        incomplete_customers INTEGER NOT NULL DEFAULT 0, error TEXT
    )""")
    state_columns = {row[1] for row in conn.execute("PRAGMA table_info(customer_master_sync_stores)")}
    if "run_owner" not in state_columns:
        conn.execute("ALTER TABLE customer_master_sync_stores ADD COLUMN run_owner TEXT")
    conn.execute("""CREATE TABLE IF NOT EXISTS customer_master_sync_lease (
        id INTEGER PRIMARY KEY CHECK(id=1), owner TEXT NOT NULL, expires_at REAL NOT NULL
    )""")


def note_fields(note: str | None) -> dict[str, str]:
    """Only explicit storefront form keys; never infer a phone from free text."""
    fields = {}
    for line in str(note or "").splitlines():
        match = re.fullmatch(r"\s*(phone_number|phone|company|company_name)\s*:\s*(.+?)\s*", line, re.I)
        if match:
            fields[match[1].lower()] = match[2].strip()
    return fields


def instant(value: str | None) -> datetime | None:
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return parsed.replace(tzinfo=timezone.utc) if parsed.tzinfo is None else parsed.astimezone(timezone.utc)
    except (ValueError, TypeError):
        return None


def order_history_metrics(orders: list[dict]) -> dict:
    dates = [instant(order.get("created_at")) for order in orders]
    if any(stamp is None for stamp in dates):
        raise ValueError("Order timestamp missing or invalid")
    dates.sort()
    return {
        "frequency": len(orders), "shopify_orders_count": len(orders),
        "first_order_date": dates[0].date().isoformat() if dates else None,
        "last_order_date": dates[-1].date().isoformat() if dates else None,
    }


def order_metrics(orders: list[dict], now_iso: str) -> dict:
    """USD net order totals in a rolling 365-day window, count/dates lifetime.

    Order revenue is already refund-adjusted by the importer. Never subtract
    refunds a second time or mix another store's email-based refund records.
    Missing currency conversion is unknown, not a zero dollar sale.
    """
    now = instant(now_iso)
    if now is None:
        raise ValueError("Invalid metrics timestamp")
    cutoff = now - timedelta(days=365)
    dated = [(order, instant(order.get("created_at"))) for order in orders]
    if any(stamp is None for _, stamp in dated):
        raise ValueError("Order timestamp missing or invalid")
    recent = [order for order, stamp in dated if cutoff <= stamp <= now]
    if any(order.get("needs_fx") or order.get("revenue") is None for order in recent):
        raise ValueError("USD conversion unavailable for one or more recent orders")
    try:
        amount = sum((Decimal(str(order["revenue"])) for order in recent), Decimal(0))
        if not amount.is_finite():
            raise ValueError("Non-finite order revenue")
    except (InvalidOperation, KeyError) as exc:
        raise ValueError("Invalid order revenue") from exc
    spend = float(amount.quantize(Decimal("0.01")))
    return {
        **order_history_metrics(orders),
        "total_spend_365d": spend, "shopify_revenue_generated": spend,
        "aov": round(spend / len(recent), 2) if recent else None,
        "metrics_as_of": now_iso,
    }


def row_values(row: tuple) -> dict:
    values = dict(zip(SOURCE_COLUMNS, row[:len(SOURCE_COLUMNS)]))
    if len(row) > len(SOURCE_COLUMNS):
        values.update(row[len(SOURCE_COLUMNS)])
    return values


def upsert_snapshot(conn: sqlite3.Connection, rows: list[tuple]) -> set[int]:
    """Adopt unambiguous legacy records once, then always match by source ID."""
    kept = set()
    incoming_emails: dict[str, int] = {}
    incoming_names: dict[str, int] = {}
    for row in rows:
        values = row_values(row)
        email = str(values.get("customer_email") or "").strip().lower()
        incoming_emails[email] = incoming_emails.get(email, 0) + 1
        name = str(values["customer_name"]).strip().lower()
        incoming_names[name] = incoming_names.get(name, 0) + 1
    for row in rows:
        values = row_values(row)
        store, name = values["store"], values["customer_name"]
        source_id = values.get("source_customer_id")
        email = str(values.get("customer_email") or "").strip().lower()
        current = None
        if source_id:
            current = conn.execute("SELECT id FROM customer_master WHERE store=? AND source_customer_id=?", (store, source_id)).fetchone()
        if current is None:
            candidates = []
            if email and incoming_emails[email] == 1:
                candidates = conn.execute("SELECT id FROM customer_master WHERE store=? AND source_customer_id IS NULL AND lower(trim(customer_email))=?", (store, email)).fetchall()
            if not candidates and incoming_names[name.strip().lower()] == 1:
                candidates = conn.execute("""SELECT id FROM customer_master WHERE store=? AND source_customer_id IS NULL
                    AND lower(trim(customer_name))=lower(trim(?))
                    AND (COALESCE(trim(customer_email),'')='' OR lower(trim(customer_email))=?)""", (store, name, email)).fetchall()
            if len(candidates) == 1 and candidates[0][0] not in kept:
                current = candidates[0]
        values["source_active"] = 1
        if values.get("order_metrics_status") == "partial":
            preserve = METRIC_COLUMNS - HISTORY_COLUMNS if values.get("order_history_status") == "complete" else METRIC_COLUMNS
            for column in preserve:
                values.pop(column, None)
        if current:
            # Source imports never own notes, personas, overrides or the local
            # creation timestamp. Preserve all of them, even on a source rename.
            update = {k: v for k, v in values.items() if k not in LOCAL_COLUMNS | {"created_at", "store"}}
            if values.get("order_metrics_status") == "partial" and not update.get("customer_phone"):
                update.pop("customer_phone", None)
            for column in ("registered_at", "source_updated_at", "lifetime_spend", "lifetime_orders_count"):
                if update.get(column) is None:
                    update.pop(column, None)
            assignments = ",".join(f"{column}=?" for column in update)
            conn.execute(f"UPDATE customer_master SET {assignments} WHERE id=?", (*update.values(), current[0]))
            kept.add(current[0])
        else:
            columns = ",".join(values)
            placeholders = ",".join("?" for _ in values)
            cursor = conn.execute(f"INSERT INTO customer_master ({columns}) VALUES ({placeholders})", tuple(values.values()))
            kept.add(cursor.lastrowid)
    return kept
