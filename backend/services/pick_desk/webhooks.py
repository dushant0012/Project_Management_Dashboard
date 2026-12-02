"""Shopify webhooks: verify, record, answer, then work the queue (spec section 5).

Order of events for one delivery:
  1. The route checks X-Shopify-Hmac-Sha256 against the raw body (401 on mismatch).
  2. accept() writes the receipt (primary key store + X-Shopify-Webhook-Id, so a
     repeated delivery is ignored) and a queue row, in one short transaction.
  3. The route answers 200 at once. process_queue() works the queue afterwards,
     right after the response and again from a once-a-minute sweep.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import sqlite3
from datetime import datetime
from typing import Callable, ContextManager, Sequence

from . import ingest_admin, shopify_client, shopify_ingest as ingest
from .days import iso, utc_now

TOPICS = ("orders/create", "orders/updated", "orders/cancelled", "fulfillments/create")
MAX_ATTEMPTS = 5
DbFactory = Callable[..., ContextManager[sqlite3.Connection]]


def verify_hmac(body: bytes, header: str | None, secrets: Sequence[str]) -> bool:
    """Shopify signs the raw body with the app secret (base64 HMAC-SHA256). Any configured secret may match."""
    if not header:
        return False
    for secret in secrets:
        if not secret:
            continue
        digest = base64.b64encode(hmac.new(secret.encode("utf-8"), body, hashlib.sha256).digest()).decode("ascii")
        if hmac.compare_digest(digest, header.strip()):
            return True
    return False


def secrets_for_store(store: str) -> list[str]:
    """Secrets for the store's configured Shopify apps and its environment overrides."""
    from config import settings as app_settings
    name = ingest.STORE_NAMES[store]
    found: list[str] = []
    try:
        found.extend(str(creds.get("client_secret") or "").strip() for creds in shopify_client.credential_candidates(store))
    except Exception:
        pass
    per_store = getattr(app_settings, "SHOPIFY_WEBHOOK_SECRETS", None) or {}
    found.append(str(per_store.get(name) or per_store.get(name.upper()) or "").strip())
    found.append(str(getattr(app_settings, "SHOPIFY_WEBHOOK_SECRET", "") or "").strip())
    return [s for i, s in enumerate(found) if s and s not in found[:i]]


def accept(conn: sqlite3.Connection, store: str, webhook_id: str, topic: str, body_text: str,
           now: datetime | None = None) -> str:
    """Record a verified delivery. Returns 'queued', 'duplicate' or 'ignored'."""
    ts = iso(now or utc_now())
    if conn.execute("INSERT OR IGNORE INTO webhook_receipts (store, webhook_id, topic, received_at, created_at, updated_at) "
                    "VALUES (?,?,?,?,?,?)", (store, webhook_id, topic, ts, ts, ts)).rowcount == 0:
        return "duplicate"

    def close(result: str) -> str:
        conn.execute("UPDATE webhook_receipts SET processed_at = ?, result = ?, updated_at = ? WHERE store = ? AND webhook_id = ?",
                     (ts, result, ts, store, webhook_id))
        return "ignored"

    if topic not in TOPICS:
        return close(f"ignored: topic {topic or '(none)'} is not used")
    if not ingest_admin.is_enabled(conn, store):
        return close("ignored: ingest is off for this store")
    try:
        json.loads(body_text)
    except ValueError:
        return close("ignored: body is not JSON")
    conn.execute("INSERT INTO pick_desk_queue (store, webhook_id, topic, payload, created_at) VALUES (?,?,?,?,?)",
                 (store, webhook_id, topic, body_text, ts))
    return "queued"


def handle(conn: sqlite3.Connection, store: str, topic: str, payload: dict, now: datetime | None = None) -> dict:
    if topic == "fulfillments/create":
        return ingest.sync_fulfillment(conn, store, payload, now=now)
    snap = ingest.snapshot_from_webhook(payload)
    if topic == "orders/cancelled":
        snap["cancelled"] = True
    return ingest.sync_order(conn, store, snap, actor=ingest.ACTOR_WEBHOOK, now=now)


def process_queue(db: DbFactory, *, limit: int = 50, now: datetime | None = None) -> int:
    """Work pending jobs, oldest first, each in its own transaction. A job that raises is
    rolled back alone and retried on later passes, up to MAX_ATTEMPTS times. Returns how many finished."""
    finished = 0
    tried: list[int] = []  # a job that fails waits for the next pass instead of being retried in a tight loop
    for _ in range(limit):
        with db(write=True) as conn:
            cur = conn.cursor()
            cur.row_factory = sqlite3.Row
            row = cur.execute("SELECT * FROM pick_desk_queue WHERE status = 'pending' AND id NOT IN (%s) ORDER BY id LIMIT 1"
                              % ",".join("?" * len(tried)) if tried else
                              "SELECT * FROM pick_desk_queue WHERE status = 'pending' ORDER BY id LIMIT 1", tried).fetchone()
            if row is None:
                return finished
            tried.append(row["id"])
            ts = iso(now or utc_now())
            conn.execute("SAVEPOINT pd_job")
            try:
                stats = handle(conn, row["store"], row["topic"], json.loads(row["payload"]), now)
                conn.execute("RELEASE pd_job")
            except Exception as e:  # one bad job must not stop the rest
                conn.execute("ROLLBACK TO pd_job")
                conn.execute("RELEASE pd_job")
                attempts = row["attempts"] + 1
                dead = attempts >= MAX_ATTEMPTS
                conn.execute("UPDATE pick_desk_queue SET attempts = ?, status = ?, error = ?, processed_at = ? WHERE id = ?",
                             (attempts, "failed" if dead else "pending", f"{type(e).__name__}: {e}"[:500], ts if dead else None, row["id"]))
                if dead:
                    conn.execute("UPDATE webhook_receipts SET processed_at = ?, result = ?, updated_at = ? WHERE store = ? AND webhook_id = ?",
                                 (ts, f"failed: {e}"[:500], ts, row["store"], row["webhook_id"]))
                continue
            conn.execute("UPDATE pick_desk_queue SET status = 'done', processed_at = ?, error = NULL WHERE id = ?", (ts, row["id"]))
            conn.execute("UPDATE webhook_receipts SET processed_at = ?, result = ?, updated_at = ? WHERE store = ? AND webhook_id = ?",
                         (ts, ingest.summarize(stats), ts, row["store"], row["webhook_id"]))
            finished += 1
    return finished
