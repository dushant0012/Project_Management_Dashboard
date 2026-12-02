"""Store-account outreach, atomic writes and inexpensive change notifications."""
from datetime import timezone
from contextlib import contextmanager
import hashlib
import json
import re
import sqlite3
from typing import Literal
from uuid import UUID

from fastapi import HTTPException
from pydantic import AwareDatetime, BaseModel, Field, TypeAdapter, field_validator

from database import get_db
from services.customer_identity import name_key, register_sqlite_functions


CHANNELS = {"instagram": "Instagram", "email": "Email", "phone": "Phone",
            "whatsapp": "WhatsApp", "website_form": "Website Form", "sms": "SMS"}
LEGACY_OUTCOMES = {"replied", "sent_info", "no_answer", "requested_info", "no_response"}
SortKey = Literal["occurred_at", "author_name", "worked", "outcome"]
_aware_timestamp = TypeAdapter(AwareDatetime)
_WRITE_TIMEOUT_MS = 8000


@contextmanager
def _write_db():
    # A save must return before the client's 20-second request deadline. Keep
    # the draft/retry key usable while a background sync holds the write lock.
    try:
        with get_db(write=True, write_timeout_ms=_WRITE_TIMEOUT_MS) as conn:
            yield conn
    except sqlite3.OperationalError as exc:
        if "locked" not in str(exc).lower():
            raise
        raise HTTPException(
            status_code=503,
            detail="The database is busy syncing. No changes were saved; please retry.",
            headers={"Retry-After": "1"},
        ) from exc


class ReachOutCreate(BaseModel):
    customer_id: int = Field(gt=0)
    customer_key: str = Field(default="", max_length=500)
    request_id: UUID
    occurred_at: str = Field(min_length=1, max_length=64)
    author_name: str = Field(min_length=1, max_length=200)
    channel: str = Field(min_length=1, max_length=100)
    worked: bool = True
    outcome: str = Field(default="", max_length=100)
    notes: str = Field(default="", max_length=500)

    @field_validator("occurred_at", mode="before")
    @classmethod
    def iso_timestamp(cls, value):
        if not isinstance(value, str):
            raise ValueError("Use an ISO timestamp including its timezone")
        value = value.strip()
        if not re.match(r"^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}", value):
            raise ValueError("Use an ISO timestamp including its timezone")
        _aware_timestamp.validate_python(value)
        return value

    @field_validator("author_name", "channel")
    @classmethod
    def nonblank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Must not be blank")
        return value.strip()


class ReachOutSummaryRequest(BaseModel):
    customer_ids: list[int] = Field(min_length=1, max_length=2000)

    @field_validator("customer_ids")
    @classmethod
    def positive_ids(cls, values):
        if any(value <= 0 for value in values):
            raise ValueError("Customer IDs must be positive")
        return list(dict.fromkeys(values))


class ReachOutOwnerUpdate(BaseModel):
    customer_id: int = Field(gt=0)
    reason: str = Field(min_length=1, max_length=500)

    @field_validator("reason")
    @classmethod
    def nonblank_reason(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Describe how the store account was confirmed")
        return value.strip()


def ensure_schema(conn=None) -> None:
    """Startup migration. Old entries are retained without guessing an owner."""
    if conn is None:
        with get_db(write=True) as db:
            ensure_schema(db)
        return
    columns = {r["name"] for r in conn.execute("PRAGMA table_info(customer_reach_outs)")}
    register_sqlite_functions(conn)
    if "customer_id" not in columns:
        conn.execute("ALTER TABLE customer_reach_outs ADD COLUMN customer_id INTEGER")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_cro_identity_time ON customer_reach_outs(customer_id, julianday(occurred_at) DESC, id DESC)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_cro_legacy ON customer_reach_outs(customer_key) WHERE customer_id IS NULL")
    conn.execute("""CREATE TABLE IF NOT EXISTS customer_reach_out_versions (
        id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL DEFAULT 0)""")
    conn.execute("INSERT OR IGNORE INTO customer_reach_out_versions(id, revision) VALUES(1, 0)")
    if not conn.execute("SELECT 1 FROM customer_reach_out_outcomes LIMIT 1").fetchone():
        conn.executemany("INSERT OR IGNORE INTO customer_reach_out_outcomes(key, label, created_by) VALUES(?, ?, 'system')",
                         [("replied", "Replied"), ("sent_info", "Sent Info"), ("requested_info", "Requested Info"), ("no_response", "No Response")])
    conn.execute("""CREATE TABLE IF NOT EXISTS customer_reach_out_requests (
        user_id INTEGER NOT NULL, request_id TEXT NOT NULL, payload_hash TEXT NOT NULL,
        reach_out_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY(user_id, request_id))""")
    # Every directory row is a separate store account. Name-only legacy matches
    # are safe only when that name identifies exactly one account in the full directory.
    conn.execute("DROP VIEW IF EXISTS customer_reach_out_targets")
    conn.execute("DROP VIEW IF EXISTS customer_reach_out_matches")
    conn.execute("DROP VIEW IF EXISTS customer_reach_out_scope")
    conn.execute("""CREATE VIEW customer_reach_out_scope AS
        SELECT id AS customer_id, id AS identity_id, store,
            customer_identity_name(customer_name) AS name_key,
            COUNT(*) OVER (PARTITION BY customer_identity_name(customer_name)) AS candidate_count
        FROM customer_master""")
    conn.execute("""CREATE VIEW customer_reach_out_matches AS
        WITH scope AS MATERIALIZED (SELECT * FROM customer_reach_out_scope)
        SELECT ro.id AS reach_out_id, cm.id AS customer_id, 1 AS verified
        FROM customer_reach_outs ro
        JOIN customer_master cm ON cm.id=ro.customer_id
        UNION ALL
        SELECT ro.id, target.customer_id,
            target.candidate_count=1 AND TRIM(COALESCE(target.store, ''))!='' FROM customer_reach_outs ro
        JOIN scope target ON target.name_key = customer_identity_name(ro.customer_key)
        WHERE ro.customer_id IS NULL AND target.name_key != ''
    """)
    conn.execute("""CREATE VIEW customer_reach_out_targets AS
        SELECT reach_out_id, customer_id FROM customer_reach_out_matches WHERE verified=1""")
    # Revisions commit/roll back with the data and work across server processes.
    for table in ("customer_reach_outs", "customer_reach_out_channels", "customer_reach_out_outcomes", "customer_reach_out_assignees"):
        for event in ("INSERT", "UPDATE", "DELETE"):
            conn.execute(f"""CREATE TRIGGER IF NOT EXISTS reach_revision_{table}_{event.lower()}
                AFTER {event} ON {table} BEGIN
                UPDATE customer_reach_out_versions SET revision=revision+1 WHERE id=1; END""")
    _review_inferred_ownership(conn)
    _backfill_legacy_ownership(conn)


def _review_inferred_ownership(conn) -> None:
    """Recheck all automatic repairs, including the earlier single-customer repair."""
    rows = conn.execute("""WITH repairs AS MATERIALIZED (
            SELECT id, new_value FROM audit_logs
            WHERE action='customer.reach_out.ownership_repair' AND user_id IS NULL AND json_valid(new_value)
        ), inferred AS (
            SELECT a.id AS audit_id,
                CASE WHEN json_type(a.new_value)='array' THEN json_extract(link.value, '$.id') ELSE link.value END AS reach_out_id,
                CASE WHEN json_type(a.new_value)='array' THEN json_extract(link.value, '$.customer_id')
                     ELSE json_extract(a.new_value, '$.customer_id') END AS customer_id
            FROM repairs a JOIN json_each(CASE WHEN json_type(a.new_value)='array' THEN a.new_value
                ELSE json_extract(a.new_value, '$.reach_out_ids') END) link
        ), scope AS MATERIALIZED (SELECT * FROM customer_reach_out_scope)
        SELECT ro.* FROM inferred a
        JOIN customer_reach_outs ro ON ro.id=a.reach_out_id
        JOIN scope s ON s.customer_id=ro.customer_id
        WHERE ro.customer_id=a.customer_id
          AND (s.candidate_count>1 OR TRIM(COALESCE(s.store, ''))='')
          AND NOT EXISTS (SELECT 1 FROM audit_logs confirmed
              WHERE confirmed.action='customer.reach_out.owner_verified' AND confirmed.user_id IS NOT NULL
                AND confirmed.resource_id=CAST(ro.id AS TEXT) AND confirmed.id>a.audit_id)
        GROUP BY ro.id ORDER BY ro.id""").fetchall()
    if not rows:
        return
    from audit import record_audit
    record_audit(user=None, action="customer.reach_out.store_scope_repair", resource_type="reach_out",
                 resource_id="legacy_inferred", old_value=[dict(row) for row in rows],
                 new_value=[{"id": row["id"], "customer_id": None} for row in rows],
                 reason="Earlier automatic repairs did not identify a unique valid store account", conn=conn)
    conn.executemany("UPDATE customer_reach_outs SET customer_id=NULL WHERE id=?", [(row["id"],) for row in rows])
    print(f"[Migration] Returned {len(rows)} inferred reach-out(s) to store/account review")


def _backfill_legacy_ownership(conn) -> None:
    """Link only names with one account across all stores; administrators resolve the rest."""
    rows = conn.execute("""WITH scope AS MATERIALIZED (SELECT * FROM customer_reach_out_scope)
        SELECT ro.*, MIN(s.customer_id) AS owner_id FROM customer_reach_outs ro
        JOIN scope s ON s.name_key=customer_identity_name(ro.customer_key)
        WHERE ro.customer_id IS NULL AND s.candidate_count=1 AND s.name_key!=''
          AND TRIM(COALESCE(s.store, ''))!=''
        GROUP BY ro.id ORDER BY ro.id""").fetchall()
    if not rows:
        return
    entries = [dict(row) for row in rows]
    links = [{"id": row["id"], "customer_id": row.pop("owner_id")} for row in entries]
    from audit import record_audit
    record_audit(user=None, action="customer.reach_out.ownership_repair", resource_type="reach_out",
                 resource_id="legacy_store_account", old_value=entries, new_value=links,
                 reason="Link legacy entries with exactly one customer account across all stores", conn=conn)
    conn.executemany("UPDATE customer_reach_outs SET customer_id=? WHERE id=? AND customer_id IS NULL",
                     [(row["customer_id"], row["id"]) for row in links])
    print(f"[Migration] Linked {len(entries)} unambiguous legacy reach-out(s)")


def revision(conn=None) -> int:
    if conn is None:
        with get_db() as db:
            return revision(db)
    return int(conn.execute("SELECT revision FROM customer_reach_out_versions WHERE id=1").fetchone()[0])


def _scope(conn, customer_id: int) -> tuple[list[int], str, bool]:
    row = conn.execute("SELECT customer_name, store FROM customer_master WHERE id=?", (customer_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Customer not found")
    name = name_key(row["customer_name"])
    legacy = name and conn.execute("""SELECT 1 FROM customer_reach_outs
        WHERE customer_id IS NULL AND customer_identity_name(customer_key)=? LIMIT 1""", (name,)).fetchone()
    ambiguous = bool(legacy) and (not str(row["store"] or "").strip() or conn.execute("""SELECT COUNT(*) FROM customer_master
        WHERE customer_identity_name(customer_name)=?""", (name,)).fetchone()[0] > 1)
    return [customer_id], name, ambiguous


def _selection(ids: list[int], name: str, *, legacy: bool = True) -> tuple[str, list]:
    clause = f"customer_id IN ({','.join('?' for _ in ids)})"
    args: list = list(ids)
    if legacy and name:
        clause += " OR (customer_id IS NULL AND customer_identity_name(customer_key)=?)"
        args.append(name)
    return f"({clause})", args


def list_entries(customer_id: int, *, limit: int = 50, offset: int = 0,
                 sort_by: SortKey = "occurred_at", sort_dir: str = "desc",
                 review: bool = False, user: dict | None = None) -> dict:
    if review and (not user or user.get("role") != "admin"):
        raise HTTPException(status_code=403, detail="Admin access required to review unassigned history")
    # One read snapshot keeps the page, total and summary consistent during saves.
    with get_db() as conn:
        conn.execute("BEGIN")
        ids, name, ambiguous = _scope(conn, customer_id)
        verified, verified_args = _selection(ids, name, legacy=not ambiguous)
        pending_where = "customer_id IS NULL AND customer_identity_name(customer_key)=?" if ambiguous else "0"
        pending_args = [name] if ambiguous else []
        pending_count = conn.execute(f"SELECT COUNT(*) FROM customer_reach_outs WHERE {pending_where}", pending_args).fetchone()[0]
        where, args = (pending_where, pending_args) if review else (verified, verified_args)
        sort = {"occurred_at": "julianday(occurred_at)", "author_name": "author_name COLLATE NOCASE",
                "worked": "worked", "outcome": "outcome COLLATE NOCASE"}[sort_by]
        direction = "ASC" if sort_dir == "asc" else "DESC"
        total = conn.execute(f"SELECT COUNT(*) FROM customer_reach_outs WHERE {where}", args).fetchone()[0]
        rows = conn.execute(f"""SELECT * FROM customer_reach_outs WHERE {where}
            ORDER BY {sort} {direction}, id {direction} LIMIT ? OFFSET ?""", [*args, limit, offset]).fetchall()
        # Only timestamps/channels leave the summary query, never unbounded notes.
        stamps = conn.execute(f"""SELECT occurred_at, channel FROM customer_reach_outs
            WHERE {verified} GROUP BY occurred_at, channel
            ORDER BY julianday(occurred_at) DESC, MAX(id) DESC""", verified_args).fetchall()
        count = conn.execute(f"SELECT COUNT(*) FROM customer_reach_outs WHERE {verified}", verified_args).fetchone()[0]
        labels = {**CHANNELS, **{r["key"]: r["label"] for r in conn.execute("SELECT key, label FROM customer_reach_out_channels")}}
        preferences = conn.execute(f"""SELECT id, communication_preference FROM customer_master
            WHERE id IN ({','.join('?' for _ in ids)}) ORDER BY id""", ids).fetchall()
        summary = {"customerIds": ids, "lastAt": stamps[0]["occurred_at"] if stamps else None,
                   "count": count, "unverifiedCount": pending_count,
                   "stamps": list(dict.fromkeys(r["occurred_at"] for r in stamps)),
                   "channels": sorted({labels.get(r["channel"], r["channel"]) for r in stamps}),
                   "customerPreferences": [dict(row) for row in preferences]}
        account_fields = """id, store, customer_name,
            COALESCE(NULLIF(TRIM(customer_email_override), ''), customer_email) AS customer_email,
            COALESCE(NULLIF(TRIM(customer_phone_override), ''), customer_phone) AS customer_phone,
            COALESCE(NULLIF(TRIM(customer_company_override), ''), customer_company) AS customer_company,
            last_order_date, shopify_top_order_name"""
        target = conn.execute(f"SELECT {account_fields} FROM customer_master WHERE id=?", (customer_id,)).fetchone()
        candidates = [dict(r) for r in conn.execute(f"""SELECT {account_fields}, COUNT(*) OVER () AS candidate_total
            FROM customer_master WHERE customer_identity_name(customer_name)=?
            ORDER BY (id=?) DESC, store, id LIMIT 200""", (name, customer_id))] if review and ambiguous else []
        candidate_total = candidates[0]["candidate_total"] if candidates else 0
        for candidate in candidates:
            candidate.pop("candidate_total")
        return {"reach_outs": [{**dict(r), "worked": bool(r["worked"]),
                                "legacy_ambiguous": review} for r in rows],
                "total": total, "limit": limit, "offset": offset, "summary": summary,
                "ownership_target": dict(target), "ownership_candidates": candidates,
                "ownership_candidates_total": candidate_total, "revision": revision(conn)}


def label_customer_channels(conn, customers: list[dict]) -> list[dict]:
    """Label verified history for display without changing saved preferences."""
    labels = {**CHANNELS, **{row["key"]: row["label"] for row in conn.execute("SELECT key, label FROM customer_reach_out_channels")}}
    for customer in customers:
        channels = json.loads(customer.get("reach_out_channels") or "[]")
        customer["reach_out_channels"] = sorted({labels.get(channel, channel) for channel in channels if channel})
    return customers


def summaries(customer_ids: list[int]) -> dict:
    """Refresh visible Overview cells without loading orders or directory enrichment."""
    with get_db() as conn:
        placeholders = ','.join('?' for _ in customer_ids)
        rows = conn.execute(f"""WITH entries AS (
            SELECT t.customer_id, ro.occurred_at, ro.channel, t.verified,
                ROW_NUMBER() OVER (PARTITION BY t.customer_id ORDER BY t.verified DESC, julianday(ro.occurred_at) DESC, ro.id DESC) AS position
            FROM customer_reach_out_matches t JOIN customer_reach_outs ro ON ro.id=t.reach_out_id
            WHERE t.customer_id IN ({placeholders})
        ), totals AS (
            SELECT customer_id, SUM(verified) AS count, SUM(1-verified) AS unverified_count,
                   GROUP_CONCAT(DISTINCT CASE WHEN verified=1 THEN occurred_at END) AS stamps,
                   JSON_GROUP_ARRAY(DISTINCT CASE WHEN verified=1 THEN channel END) AS channels,
                   MAX(CASE WHEN verified=1 AND position=1 THEN occurred_at END) AS latest FROM entries GROUP BY customer_id
        )
        SELECT cm.id, cm.communication_preference, COALESCE(t.count,0) AS reach_out_count,
               COALESCE(t.unverified_count,0) AS reach_out_unverified_count,
               t.latest AS last_reach_out_at, t.stamps AS reach_out_days, t.channels AS reach_out_channels
        FROM customer_master cm LEFT JOIN totals t ON t.customer_id=cm.id
        WHERE cm.id IN ({placeholders})""", [*customer_ids, *customer_ids]).fetchall()
        return {"customers": label_customer_channels(conn, [dict(r) for r in rows])}


def assign_owner(reach_out_id: int, customer_id: int, user: dict, reason: str) -> dict:
    if user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Admin access required to verify legacy ownership")
    if not reason.strip() or len(reason) > 500:
        raise HTTPException(status_code=400, detail="Describe how the store account was confirmed (up to 500 characters)")
    with _write_db() as conn:
        entry = conn.execute("SELECT * FROM customer_reach_outs WHERE id=?", (reach_out_id,)).fetchone()
        if entry is None:
            raise HTTPException(status_code=404, detail="Reach out not found")
        _, name, _ = _scope(conn, customer_id)
        if not str(conn.execute("SELECT store FROM customer_master WHERE id=?", (customer_id,)).fetchone()[0] or "").strip():
            raise HTTPException(status_code=400, detail="The selected account has no store")
        if not name or name_key(entry["customer_key"]) != name:
            raise HTTPException(status_code=400, detail="This entry belongs to a different customer name")
        if entry["customer_id"] == customer_id:
            return {"success": True, "id": reach_out_id, "replayed": True}
        if entry["customer_id"] is not None:
            raise HTTPException(status_code=409, detail="This entry is already linked to another customer; refresh the log")
        from audit import record_audit
        record_audit(user=user, action="customer.reach_out.owner_verified", resource_type="reach_out",
                     resource_id=reach_out_id, old_value=dict(entry), new_value={"customer_id": customer_id},
                     reason=reason.strip(), conn=conn)
        conn.execute("UPDATE customer_reach_outs SET customer_id=? WHERE id=? AND customer_id IS NULL",
                     (customer_id, reach_out_id))
    return {"success": True, "id": reach_out_id, "replayed": False}


def create_entry(data: ReachOutCreate, user: dict) -> dict:
    author = data.author_name.strip()
    if user.get("role") != "admin":
        own = str(user.get("name") or user.get("email") or user.get("username") or "").strip()
        aliases = {str(user.get(k) or "").strip().casefold() for k in ("name", "email", "username")}
        if author.casefold() == "customer":
            author = "Customer"
        elif author.casefold() in aliases and own:
            author = own
        else:
            raise HTTPException(status_code=403, detail="You can assign your own reach out or Customer")
    channel, outcome = data.channel.lower(), data.outcome.strip().lower()
    # Preserve the client's established timestamp/offset. Normalize only the
    # private retry fingerprint; neither stored dates nor display rules change.
    stamp = data.occurred_at
    instant = _aware_timestamp.validate_python(stamp).astimezone(timezone.utc).isoformat()
    payload = {"customer_id": data.customer_id, "occurred_at": instant, "author_name": author,
               "channel": channel, "worked": data.worked, "outcome": outcome, "notes": data.notes}
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()
    with _write_db() as conn:
        receipt = conn.execute("SELECT * FROM customer_reach_out_requests WHERE user_id=? AND request_id=?",
                               (user["id"], str(data.request_id))).fetchone()
        if receipt:
            if receipt["payload_hash"] != digest:
                raise HTTPException(status_code=409, detail="This retry key was already used for a different reach out")
            return {"success": True, "id": receipt["reach_out_id"], "replayed": True}
        ids, _, _ = _scope(conn, data.customer_id)
        custom = {r["key"]: r["label"] for r in conn.execute("SELECT key, label FROM customer_reach_out_channels")}
        if channel not in CHANNELS and channel not in custom:
            raise HTTPException(status_code=400, detail="Unknown channel")
        if outcome and outcome not in LEGACY_OUTCOMES and not conn.execute("SELECT 1 FROM customer_reach_out_outcomes WHERE key=?", (outcome,)).fetchone():
            raise HTTPException(status_code=400, detail="Unknown outcome")
        customer = conn.execute("SELECT customer_name, store FROM customer_master WHERE id=?", (data.customer_id,)).fetchone()
        if not str(customer["store"] or "").strip():
            raise HTTPException(status_code=400, detail="The selected account has no store")
        cur = conn.execute("""INSERT INTO customer_reach_outs
            (customer_id, customer_key, occurred_at, author_name, channel, worked, outcome, notes, user_id, created_at, created_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)""",
            (data.customer_id, str(customer["customer_name"] or "").strip(), stamp, author, channel, int(data.worked), outcome,
             data.notes, user["id"], user.get("email") or author))
        new_id = cur.lastrowid
        conn.execute("INSERT INTO customer_reach_out_requests(user_id, request_id, payload_hash, reach_out_id) VALUES(?,?,?,?)",
                     (user["id"], str(data.request_id), digest, new_id))
        # Additive and in the same transaction. Opening a modal never writes preferences.
        label = CHANNELS.get(channel) or custom[channel]
        placeholders = ','.join('?' for _ in ids)
        for row in conn.execute(f"SELECT id, communication_preference FROM customer_master WHERE id IN ({placeholders})", ids).fetchall():
            current = [v.strip() for v in (row["communication_preference"] or "").split(",") if v.strip()]
            if label.casefold() not in {v.casefold() for v in current}:
                conn.execute("UPDATE customer_master SET communication_preference=? WHERE id=?", (", ".join([*current, label]), row["id"]))
    # The committed revision is part of every Overview list cache key. Return
    # after commit: a Redis SCAN is unnecessary and would also evict unrelated
    # cached orders while a user is waiting for this save to finish.
    return {"success": True, "id": new_id, "replayed": False}


def _remove_unused_channel_preference(conn, entry) -> None:
    """Withdraw only the deleted channel, without replacing other preferences."""
    if entry["customer_id"] is not None:
        customer_id = entry["customer_id"]
        if not conn.execute("SELECT 1 FROM customer_master WHERE id=?", (customer_id,)).fetchone():
            return
    else:
        # Check the directory, even after deleting the last name-only entry.
        name = name_key(entry["customer_key"])
        if not name:
            return
        candidates = conn.execute("""SELECT id, store FROM customer_master
            WHERE customer_identity_name(customer_name)=? ORDER BY id LIMIT 2""", (name,)).fetchall()
        if len(candidates) != 1 or not str(candidates[0]["store"] or "").strip():
            return
        customer_id = candidates[0]["id"]
    ids, name, ambiguous = _scope(conn, customer_id)
    if entry["customer_id"] is None and ambiguous:
        return

    labels = {**CHANNELS, **{r["key"]: r["label"] for r in conn.execute("SELECT key, label FROM customer_reach_out_channels")}}
    aliases = {label.strip().casefold(): key for key, label in labels.items()}

    def channel_key(value) -> str:
        value = str(value or "").strip()
        # Custom keys are derived from their labels by this same rule. It also
        # recognizes an old label after its dropdown option has been removed.
        return aliases.get(value.casefold(), re.sub(r"[^a-z0-9]+", "_", value.lower()).strip("_"))

    deleted_channel = channel_key(entry["channel"])
    if not deleted_channel:
        return
    where, args = _selection(ids, name, legacy=not ambiguous)
    remaining = conn.execute(f"SELECT DISTINCT channel FROM customer_reach_outs WHERE {where}", args)
    if any(channel_key(row["channel"]) == deleted_channel for row in remaining):
        return
    placeholders = ','.join('?' for _ in ids)
    for row in conn.execute(f"SELECT id, communication_preference FROM customer_master WHERE id IN ({placeholders})", ids).fetchall():
        current = [value.strip() for value in (row["communication_preference"] or "").split(",") if value.strip()]
        kept = [value for value in current if channel_key(value) != deleted_channel]
        if kept != current:
            conn.execute("UPDATE customer_master SET communication_preference=? WHERE id=?", (", ".join(kept), row["id"]))


def delete_entry(reach_out_id: int) -> dict:
    with _write_db() as conn:
        owner = conn.execute("SELECT * FROM customer_reach_outs WHERE id=?", (reach_out_id,)).fetchone()
        if owner is None:
            raise HTTPException(status_code=404, detail="Reach out not found")
        conn.execute("DELETE FROM customer_reach_outs WHERE id=?", (reach_out_id,))
        _remove_unused_channel_preference(conn, owner)
        # Keep the request receipt: retrying a previously deleted save cannot recreate it.
    return dict(owner)
