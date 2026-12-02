"""Per-store ingest switches, health status and webhook registration (Owner).

All four stores launch OFF. While a store is off, its webhooks are verified and
recorded but ignored, and the backstop skips it. Turning a store on starts it
from that moment; it does not backfill older orders.
"""
from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta
from typing import Any, Callable
from urllib.parse import urlsplit

from . import rules, settings
from . import shopify_ingest as ingest
from .days import iso, utc_now

KEY_ENABLED = "ingest_enabled"
KEY_SINCE = "ingest_since"
KEY_BACKSTOP_LAST = "backstop_last"
CHECK_STALE_AFTER = timedelta(minutes=5)
STORES = tuple(ingest.STORE_NAMES)
WEBHOOK_TOPICS = {"orders/create": "ORDERS_CREATE", "orders/updated": "ORDERS_UPDATED",
                  "orders/cancelled": "ORDERS_CANCELLED", "fulfillments/create": "FULFILLMENTS_CREATE"}


def _map(conn, key: str) -> dict:
    return dict(settings.get_setting(conn, key, default={}) or {})


def check_store(store: str) -> str:
    store = (store or "").lower()
    if store not in ingest.STORE_NAMES:
        raise rules.RuleError("bad_store", f"Unknown store: {store or '(none)'}.", "store")
    return store


def is_enabled(conn: sqlite3.Connection, store: str) -> bool:
    return bool(_map(conn, KEY_ENABLED).get(store))


def set_enabled(conn: sqlite3.Connection, store: str, enabled: bool, *, actor: str, now: datetime | None = None) -> dict:
    """Switch one store. Turning it on records the start time and resets the backstop window."""
    store = check_store(store)
    now = now or utc_now()
    flags = _map(conn, KEY_ENABLED)
    was = bool(flags.get(store))
    flags[store] = bool(enabled)
    settings.set_setting(conn, KEY_ENABLED, flags, actor=actor, now=now)
    if enabled and not was:
        since, last = _map(conn, KEY_SINCE), _map(conn, KEY_BACKSTOP_LAST)
        since[store] = last[store] = iso(now)
        settings.set_setting(conn, KEY_SINCE, since, actor=actor, now=now)
        settings.set_setting(conn, KEY_BACKSTOP_LAST, last, actor=actor, now=now)
    return {"store": store, "enabled": bool(enabled), "changed": was != bool(enabled)}


def backstop_window_start(conn: sqlite3.Connection, store: str, now: datetime, overlap: timedelta) -> str:
    """Orders updated since this are replayed. Starts a little before the last pass so nothing slips between passes."""
    last = _map(conn, KEY_BACKSTOP_LAST).get(store) or _map(conn, KEY_SINCE).get(store)
    if not last:
        return iso(now - timedelta(hours=1))
    return iso(datetime.fromisoformat(last.replace("Z", "+00:00")) - overlap)


def mark_backstop_done(conn: sqlite3.Connection, store: str, started: datetime) -> None:
    last = _map(conn, KEY_BACKSTOP_LAST)
    last[store] = iso(started)
    settings.set_setting(conn, KEY_BACKSTOP_LAST, last, actor="system", now=started)


def status(conn: sqlite3.Connection, *, now: datetime | None = None,
           readiness: Callable[[str], dict] | None = None) -> list[dict]:
    """One row per store for the Owner panel. `alert` is on when the backstop changed any
    line in the last 24 hours: it means a webhook was dropped and the backstop caught it."""
    now = now or utc_now()
    since24 = iso(now - timedelta(hours=24))
    active_since = iso(now - CHECK_STALE_AFTER)
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    flags, since = _map(conn, KEY_ENABLED), _map(conn, KEY_SINCE)
    out = []
    for store in STORES:
        last_hook = cur.execute("SELECT MAX(received_at) FROM webhook_receipts WHERE store = ?", (store,)).fetchone()[0]
        queue = {r["status"]: r["n"] for r in cur.execute("SELECT status, COUNT(*) AS n FROM pick_desk_queue WHERE store = ? GROUP BY status", (store,))}
        run = cur.execute("SELECT * FROM pick_desk_backstop_runs WHERE store = ? AND finished_at IS NOT NULL ORDER BY id DESC LIMIT 1", (store,)).fetchone()
        progress = cur.execute("SELECT * FROM pick_desk_backstop_runs WHERE store = ? AND finished_at IS NULL AND progress_at >= ? ORDER BY id DESC LIMIT 1", (store, active_since)).fetchone()
        linked = cur.execute("SELECT COUNT(*) FROM pick_lines WHERE store = ? AND shopify_line_item_id IS NOT NULL AND archived_at IS NULL", (store,)).fetchone()[0]
        changed = cur.execute("SELECT COALESCE(SUM(lines_changed), 0) FROM pick_desk_backstop_runs WHERE store = ? AND started_at >= ?",
                              (store, since24)).fetchone()[0]
        out.append({
            "store": store, "name": ingest.STORE_NAMES[store], "domain": ingest.STORE_LABELS[store],
            "enabled": bool(flags.get(store)), "since": since.get(store),
            "ready": (readiness or (lambda s: {}))(store),
            "last_webhook_at": last_hook, "queue_pending": queue.get("pending", 0), "queue_failed": queue.get("failed", 0),
            "last_backstop": dict(run) if run else None, "backstop_changed_24h": changed, "alert": changed > 0,
            "check_in_progress": dict(progress) if progress else None, "shopify_linked_lines": linked,
        })
    return out


def register_webhooks(store: str, base_url: str, *, graphql: Callable[..., dict]) -> dict:
    """Create the four webhook subscriptions on one store, skipping any already pointing at us.
    Only runs when an Owner asks. Shopify needs a public https address."""
    store = check_store(store)
    parts = urlsplit((base_url or "").strip())
    if parts.scheme != "https" or not parts.hostname or parts.hostname in ("localhost", "127.0.0.1") or parts.hostname.endswith(".local"):
        raise rules.RuleError("bad_url", "Use the public https address of this dashboard (Shopify cannot reach localhost).", "base_url")
    callback = f"{parts.scheme}://{parts.netloc}/api/pick-desk/webhooks/shopify/{store}"
    have = graphql(store, "{ webhookSubscriptions(first: 100) { nodes { topic uri } } }")
    present = {(n.get("topic"), n.get("uri")) for n in (have.get("webhookSubscriptions") or {}).get("nodes") or []}
    result: dict[str, Any] = {"callback": callback, "created": [], "existing": [], "errors": []}
    mutation = ("mutation($topic: WebhookSubscriptionTopic!, $uri: String!) { webhookSubscriptionCreate(topic: $topic, "
                "webhookSubscription: {uri: $uri, format: JSON}) { webhookSubscription { id } userErrors { field message } } }")
    for topic, enum in WEBHOOK_TOPICS.items():
        if (enum, callback) in present:
            result["existing"].append(topic)
            continue
        out = (graphql(store, mutation, {"topic": enum, "uri": callback}).get("webhookSubscriptionCreate") or {})
        errs = out.get("userErrors") or []
        if errs:
            result["errors"].append({"topic": topic, "message": "; ".join(str(e.get("message")) for e in errs)[:300]})
        elif (out.get("webhookSubscription") or {}).get("id"):
            result["created"].append(topic)
        else:
            result["errors"].append({"topic": topic, "message": "Shopify did not return a subscription ID."})
    return result
