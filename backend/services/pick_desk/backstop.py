"""The 15-minute backstop (spec section 5, rule 9).

Webhooks get dropped. Every 15 minutes each ENABLED store is asked for orders
updated since the last pass, and every one is replayed through the same handler
the webhooks use. If webhooks all arrived, this changes nothing. Every pass is
logged with how many lines it changed; more than 0 over a whole day is an alert
(see ingest_admin.status).
"""
from __future__ import annotations

from datetime import datetime, timedelta
from typing import Callable

from . import ingest_admin, rules, shopify_client
from . import shopify_ingest as ingest
from .days import iso, utc_now

OVERLAP = timedelta(minutes=5)
PAGE_SIZE = 50
MAX_PAGES = 40

ORDERS_QUERY = """
query($q: String!, $after: String) {
  orders(first: %d, after: $after, query: $q, sortKey: UPDATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      legacyResourceId name displayFinancialStatus cancelledAt sourceName app { name }
      lineItems(first: 100) { nodes { id sku name quantity currentQuantity unfulfilledQuantity requiresShipping isGiftCard } }
    }
  }
}""" % PAGE_SIZE

Fetch = Callable[[str, str], list[dict]]


def fetch_orders_updated_since(store: str, since_iso: str, *, graphql: Callable[..., dict] | None = None,
                               on_page: Callable[[int], None] | None = None) -> list[dict]:
    """Snapshots of orders updated at or after `since_iso` (read-only)."""
    graphql = graphql or shopify_client.graphql
    query = f"updated_at:>='{since_iso[:19]}Z'"
    out: list[dict] = []
    after = None
    for _ in range(MAX_PAGES):
        data = graphql(store, ORDERS_QUERY, {"q": query, "after": after})
        page = data.get("orders") or {}
        out += [ingest.snapshot_from_graphql(n) for n in page.get("nodes") or []]
        if on_page:
            on_page(len(out))
        info = page.get("pageInfo") or {}
        if not info.get("hasNextPage"):
            return out
        after = info.get("endCursor")
    raise shopify_client.ShopifyError(f"{ingest.STORE_NAMES[store]}: more than {MAX_PAGES * PAGE_SIZE} orders changed since {since_iso}")


def run_store(store: str, *, db, fetch: Fetch | None = None, now: datetime | None = None,
              min_gap: timedelta | None = None) -> dict:
    """One pass for one store. `db(write=...)` yields a connection. Network calls happen
    outside any database transaction. With `min_gap`, a store whose last pass started less
    than that long ago is left alone (used by the check at server start, so quick restarts
    do not repeat work)."""
    started = now or utc_now()
    started_at = iso(started)

    def timestamp() -> str:
        return iso(now or utc_now())

    with db(write=True) as conn:
        if not ingest_admin.is_enabled(conn, store):
            return {"store": store, "skipped": "ingest is off"}
        if min_gap is not None:
            last = conn.execute("SELECT MAX(started_at) FROM pick_desk_backstop_runs WHERE store = ?", (store,)).fetchone()[0]
            if last and last >= iso(started - min_gap):
                return {"store": store, "skipped": "checked moments ago"}
        active_since = iso(started - ingest_admin.CHECK_STALE_AFTER)
        if conn.execute("SELECT 1 FROM pick_desk_backstop_runs WHERE store = ? AND finished_at IS NULL AND progress_at >= ?",
                        (store, active_since)).fetchone():
            return {"store": store, "skipped": "an order check is already running"}
        conn.execute("UPDATE pick_desk_backstop_runs SET finished_at = ?, error = ? WHERE store = ? AND finished_at IS NULL",
                     (started_at, "The order check stopped reporting progress.", store))
        since = ingest_admin.backstop_window_start(conn, store, started, OVERLAP)
        run_id = conn.execute("INSERT INTO pick_desk_backstop_runs (store, started_at, since, lines_created, lines_linked, progress_at) "
                              "VALUES (?, ?, ?, 0, 0, ?)", (store, started_at, since, started_at)).lastrowid

    def record_fetch(count: int, *, complete: bool = False) -> None:
        with db(write=True) as conn:
            updated = conn.execute("UPDATE pick_desk_backstop_runs SET orders_fetched = ?, orders_total = ?, progress_at = ? "
                                   "WHERE id = ? AND finished_at IS NULL", (count, count if complete else None, timestamp(), run_id))
            if not updated.rowcount:
                raise RuntimeError("This order check has already ended.")

    error = None
    seen = changed = created = linked = 0
    try:
        snaps = fetch(store, since) if fetch else fetch_orders_updated_since(store, since, on_page=record_fetch)
        record_fetch(len(snaps), complete=True)
        for snap in snaps:
            with db(write=True) as conn:
                try:
                    stats = ingest.sync_order(conn, store, snap, actor=ingest.ACTOR_BACKSTOP, now=started)
                except rules.RuleError:
                    continue  # an order without an id or number; nothing to do
                order_changes = ingest.lines_changed(stats)
                updated = conn.execute("UPDATE pick_desk_backstop_runs SET orders_seen = ?, lines_changed = ?, lines_created = ?, "
                                       "lines_linked = ?, progress_at = ? WHERE id = ? AND finished_at IS NULL",
                                       (seen + 1, changed + order_changes, created + stats["created"],
                                        linked + stats["adopted"], timestamp(), run_id))
                if not updated.rowcount:
                    raise RuntimeError("This order check has already ended.")
            seen += 1
            changed += order_changes
            created += stats["created"]
            linked += stats["adopted"]
    except Exception as e:
        error = f"{type(e).__name__}: {e}"[:500]
    with db(write=True) as conn:
        updated = conn.execute("UPDATE pick_desk_backstop_runs SET finished_at = ?, error = ? WHERE id = ? AND finished_at IS NULL",
                               (timestamp(), error, run_id))
        if not updated.rowcount and error is None:
            error = "This order check has already ended."
        elif error is None:
            ingest_admin.mark_backstop_done(conn, store, started)
    return {"store": store, "since": since, "orders_seen": seen, "lines_changed": changed,
            "lines_created": created, "lines_linked": linked, "error": error}


def run_all(db, *, fetch: Fetch | None = None, now: datetime | None = None,
            min_gap: timedelta | None = None) -> list[dict]:
    results = []
    for store in ingest_admin.STORES:
        try:
            results.append(run_store(store, db=db, fetch=fetch, now=now, min_gap=min_gap))
        except Exception as e:  # one store must not stop the others
            results.append({"store": store, "error": f"{type(e).__name__}: {e}"[:300]})
    return results
