"""Shopify orders to pick lines (spec section 5, "Shopify").

One handler serves webhooks and the 15-minute backstop, so both give the same
result for the same order. Orders arrive in two shapes (webhook JSON and the
Admin GraphQL API); both are turned into one snapshot first.

Snapshot: {order_id, name, financial_status, cancelled, line_items: [
    {id, sku, name, quantity, current_quantity, unfulfilled, requires_shipping, gift_card}]}

`current_quantity` is what is still on the order after edits and refunds (0 means
removed). `unfulfilled` is what has not shipped yet. Telling them apart is how a
shipped line (unfulfilled 0, current > 0) is not mistaken for a removed one.
"""
from __future__ import annotations

import sqlite3
from datetime import datetime
from typing import Any, Mapping

from . import repo, rules, settings
from .days import iso, utc_now, working_day

# Pick Desk store code -> store_credentials.store_name. "ia" is the existing IM store.
STORE_NAMES = {"tdo": "TDO", "wdo": "WDO", "kos": "KOS", "ia": "IM"}
STORE_LABELS = {"tdo": "thedressoutlet.com", "wdo": "wholesaledressoutlet.com", "kos": "koscouture.com", "ia": "immediateapparel.com"}
ACTOR_WEBHOOK = "shopify-webhook"
ACTOR_BACKSTOP = "backstop"
# Spec: paid or partially paid. A partly refunded order still has items to ship (its
# refunded lines drop out through current_quantity), so it stays eligible; see the track file.
PAID_STATUSES = frozenset({"paid", "partially_paid", "partially_refunded"})
CHANGE_KEYS = ("created", "updated", "archived", "flagged", "finished", "adopted")


def _int(value: Any, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def gid_to_int(value: Any) -> int | None:
    """gid://shopify/LineItem/123 or 123 -> 123."""
    text = str(value or "").rsplit("/", 1)[-1]
    return int(text) if text.isdigit() else None


# ── Snapshots ────────────────────────────────────────────────────────────────

def snapshot_from_webhook(payload: Mapping) -> dict:
    items = []
    for li in payload.get("line_items") or []:
        qty = _int(li.get("quantity"))
        items.append({
            "id": _int(li.get("id")) or None, "sku": str(li.get("sku") or "").strip(), "name": str(li.get("name") or ""),
            "quantity": qty,
            "current_quantity": _int(li.get("current_quantity"), qty) if li.get("current_quantity") is not None else qty,
            "unfulfilled": _int(li.get("fulfillable_quantity"), qty) if li.get("fulfillable_quantity") is not None else qty,
            "requires_shipping": li.get("requires_shipping") is not False,
            "gift_card": bool(li.get("gift_card")),
        })
    return {
        "order_id": _int(payload.get("id")) or None, "name": str(payload.get("name") or "").strip(),
        "financial_status": str(payload.get("financial_status") or "").lower(),
        "channel": rules.marketplace_channel(str(payload.get("source_name") or "")) or "SHOPIFY",
        "cancelled": bool(payload.get("cancelled_at")), "line_items": items,
    }


def snapshot_from_graphql(node: Mapping) -> dict:
    items = []
    for li in (node.get("lineItems") or {}).get("nodes") or []:
        qty = _int(li.get("quantity"))
        items.append({
            "id": gid_to_int(li.get("id")), "sku": str(li.get("sku") or "").strip(), "name": str(li.get("name") or ""),
            "quantity": qty, "current_quantity": _int(li.get("currentQuantity"), qty),
            "unfulfilled": _int(li.get("unfulfilledQuantity"), qty),
            "requires_shipping": li.get("requiresShipping") is not False, "gift_card": bool(li.get("isGiftCard")),
        })
    return {
        "order_id": gid_to_int(node.get("legacyResourceId") or node.get("id")), "name": str(node.get("name") or "").strip(),
        "financial_status": str(node.get("displayFinancialStatus") or "").lower(),
        "channel": (rules.marketplace_channel(str(node.get("sourceName") or ""))
                    or rules.marketplace_channel(str((node.get("app") or {}).get("name") or "")) or "SHOPIFY"),
        "cancelled": bool(node.get("cancelledAt")), "line_items": items,
    }


def _order_ok(snap: Mapping) -> bool:
    """Not cancelled, and paid (or partly paid / partly refunded: it still has items to ship)."""
    return not snap["cancelled"] and snap["financial_status"] in PAID_STATUSES


def _item_ok(li: Mapping) -> bool:
    """A real, shippable item still on the order: not a gift card, has a SKU, not removed."""
    return not li["gift_card"] and bool(li["sku"]) and li["requires_shipping"] and li["current_quantity"] > 0


# ── The order handler ────────────────────────────────────────────────────────

def sync_order(conn: sqlite3.Connection, store: str, snap: Mapping, *, actor: str, now: datetime | None = None) -> dict:
    """Bring this store's pick lines for one order in line with the order. Idempotent.

    Returns counts: created, updated, archived, flagged, finished, adopted (the lines it
    changed) plus skipped_gift_card, skipped_no_sku, skipped_invalid.

    For a line that already exists:
      removed or cancelled   not finished -> archived ('removed-in-shopify');
                             already picked -> kept, flagged "Removed after pick"
      fully shipped          -> finished
      quantity changed       open -> qty updated; already picked -> flagged
    """
    if store not in STORE_NAMES:
        raise rules.RuleError("bad_store", f"Unknown store: {store}.")
    if not snap.get("order_id") or not snap.get("name"):
        raise rules.RuleError("bad_order", "The order has no id or number.")
    now = now or utc_now()
    stats = {k: 0 for k in CHANGE_KEYS} | {"skipped_gift_card": 0, "skipped_no_sku": 0, "skipped_invalid": 0}
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    existing = {r["shopify_line_item_id"]: r["id"] for r in cur.execute(
        "SELECT id, shopify_line_item_id FROM pick_lines WHERE store = ? AND shopify_order_id = ? "
        "AND archived_at IS NULL AND shopify_line_item_id IS NOT NULL", (store, snap["order_id"]))}
    order_ok = _order_ok(snap)
    ctx = None
    seen: set[int] = set()

    for li in snap["line_items"]:
        li_id = li["id"]
        if li_id is None:
            continue
        seen.add(li_id)
        item_ok = order_ok and _item_ok(li)

        if li_id not in existing:
            if order_ok and li["gift_card"]:
                stats["skipped_gift_card"] += 1
            elif order_ok and not li["sku"]:
                stats["skipped_no_sku"] += 1
            if not (item_ok and li["unfulfilled"] > 0):
                continue
            if _adopt(conn, store, snap, li, actor, now):
                stats["adopted"] += 1
                continue
            ctx = ctx or settings.load_rule_context(conn)
            try:
                prepared = rules.prepare_line({"sku": li["sku"], "order": snap["name"], "channel": snap.get("channel") or "SHOPIFY",
                                               "qty": min(99, li["unfulfilled"])}, ctx, store=store)
            except rules.RuleError:
                stats["skipped_invalid"] += 1
                continue
            repo.add_line(conn, prepared, actor=actor, now=now, pick_date=working_day(now),
                          shopify_order_id=snap["order_id"], shopify_line_item_id=li_id)
            stats["created"] += 1
            continue

        line = repo.get_line(conn, existing[li_id])
        if not item_ok:                                   # removed, cancelled or no longer shippable
            outcome = _remove(conn, line, actor, now)
            if outcome:
                stats[outcome] += 1
        elif li["unfulfilled"] <= 0:                      # shipped
            if not line["finished"]:
                repo.update_line(conn, line["id"], {"status": rules.FINISHED_STATUS[line["section"]]},
                                 version=line["version"], actor=actor, now=now)
                stats["finished"] += 1
        else:                                             # still to ship: did the quantity change?
            want = min(99, li["unfulfilled"])
            if want != line["qty"]:
                if not line["finished"]:
                    repo.update_line(conn, line["id"], {"qty": want}, version=line["version"], actor=actor, now=now)
                    stats["updated"] += 1
                elif not line["removed_after_pick"]:
                    repo.update_line(conn, line["id"], {"removed_after_pick": True}, version=line["version"], actor=actor, now=now)
                    stats["flagged"] += 1

    for li_id, line_id in existing.items():               # on our board, gone from the order
        if li_id in seen:
            continue
        outcome = _remove(conn, repo.get_line(conn, line_id), actor, now)
        if outcome:
            stats[outcome] += 1
    return stats


def _remove(conn, line: dict, actor: str, now: datetime) -> str | None:
    """Removal in Shopify. Not finished: archive it. Already picked: keep it and flag it so
    someone puts the dress back. Returns 'archived', 'flagged' or None (nothing to do)."""
    fresh = repo.get_line(conn, line["id"]) if line else None
    if fresh is None or fresh["archived_at"]:
        return None
    if fresh["finished"]:
        if fresh["removed_after_pick"]:
            return None
        repo.update_line(conn, fresh["id"], {"removed_after_pick": True}, version=fresh["version"], actor=actor, now=now)
        return "flagged"
    repo.archive_line(conn, fresh["id"], version=fresh["version"], actor=actor, now=now,
                      action="removed-in-shopify", reason="removed or cancelled in Shopify")
    return "archived"


def _adopt(conn, store: str, snap: Mapping, li: Mapping, actor: str, now: datetime) -> bool:
    """A line typed or imported earlier for this SKU and order has no Shopify ids yet. Link it
    instead of adding a second one (this is what makes the shadow week safe)."""
    row = conn.execute(
        "SELECT id, version FROM pick_lines WHERE archived_at IS NULL AND shopify_line_item_id IS NULL "
        "AND sku = ? AND order_ref = ? LIMIT 1", (li["sku"], rules.normalize_order_ref(snap["name"]))).fetchone()
    if not row:
        return False
    ts = iso(now)
    done = conn.execute(
        "UPDATE pick_lines SET store = ?, shopify_order_id = ?, shopify_line_item_id = ?, version = version + 1, updated_at = ? "
        "WHERE id = ? AND version = ?", (store, snap["order_id"], li["id"], ts, row[0], row[1])).rowcount
    if done:
        conn.execute("INSERT INTO line_events (line_id, actor, action, field, old_value, new_value, at) "
                     "VALUES (?, ?, 'linked-to-shopify', 'shopify_line_item_id', NULL, ?, ?)", (row[0], actor, str(li["id"]), ts))
    return bool(done)


def sync_fulfillment(conn: sqlite3.Connection, store: str, payload: Mapping, *, actor: str = ACTOR_WEBHOOK,
                     now: datetime | None = None) -> dict:
    """fulfillments/create: ShipStation already writes fulfillments back to Shopify, so a line
    that is fully fulfilled is finished here. A partial quantity is left to orders/updated,
    which sets the remaining quantity (doing both would count it twice)."""
    now = now or utc_now()
    stats = {"finished": 0, "ignored": 0}
    if str(payload.get("status") or "success").lower() != "success":
        return stats
    order_id = _int(payload.get("order_id")) or None
    for li in payload.get("line_items") or []:
        li_id = _int(li.get("id")) or None
        row = conn.execute(
            "SELECT id FROM pick_lines WHERE store = ? AND shopify_line_item_id = ? AND archived_at IS NULL"
            + (" AND shopify_order_id = ?" if order_id else ""),
            (store, li_id) + ((order_id,) if order_id else ())).fetchone() if li_id else None
        if not row:
            stats["ignored"] += 1
            continue
        line = repo.get_line(conn, row[0])
        if line["finished"] or _int(li.get("quantity")) < line["qty"]:
            stats["ignored"] += 1
            continue
        repo.update_line(conn, line["id"], {"status": rules.FINISHED_STATUS[line["section"]]},
                         version=line["version"], actor=actor, now=now)
        stats["finished"] += 1
    return stats


def lines_changed(stats: Mapping) -> int:
    """How many lines a pass changed (the backstop alarm counts these)."""
    return sum(int(stats.get(k, 0)) for k in CHANGE_KEYS)


def summarize(stats: Mapping) -> str:
    parts = [f"{k} {v}" for k, v in stats.items() if v]
    return ", ".join(parts) or "no changes"
