"""Email Marketing: Klaviyo campaigns, flows and the emails inside each flow.

Reads ``klaviyo_message_performance`` (one row per message per day, filled by
services/klaviyo/klaviyo_sync.py) and totals it over the chosen date range.
Rates are recomputed from the totals, never averaged from daily rates.
"""

from __future__ import annotations

import hashlib
from collections import defaultdict
from datetime import date, timedelta
from typing import Any

from database import get_db
from v2 import live
from v2.contract import Field, Source, row
from v2.sources import email_board

FIELDS = [
    Field("name", "Name"),
    Field("store", "Store", "status"),
    Field("type", "Type", "status"),
    Field("subject", "Subject line"),
    Field("status", "Status", "status"),
    Field("sent_date", "Sent", "date", description="Day this email was sent the most in the range."),
    Field("delivered", "Delivered", "number", "sum"),
    Field("opened", "Opens", "number", "sum"),
    Field("open_rate", "Open rate", "percent", description="Opens ÷ delivered. Klaviyo counts every open, not each person, so this can pass 100%."),
    Field("clicked", "Clicks", "number", "sum"),
    Field("click_rate", "Click rate", "percent", description="Clicks ÷ delivered."),
    Field("unsubscribed", "Unsubscribes", "number", "sum"),
    Field("unsub_rate", "Unsub rate", "percent", description="Unsubscribes ÷ delivered."),
    Field("bounced", "Bounces", "number", "sum"),
    Field("bounce_rate", "Bounce rate", "percent", description="Bounces ÷ delivered."),
    Field("spam", "Spam", "number", "sum"),
    Field("spam_rate", "Spam rate", "percent", description="Spam complaints ÷ delivered."),
    Field("orders", "Orders", "number", "sum", description="Orders Klaviyo attributes to this email."),
    Field("conversion_rate", "Conversion", "percent", description="Orders ÷ delivered."),
    Field("revenue", "Revenue", "currency", "sum", description="Placed-order value Klaviyo attributes to this email."),
    Field("revenue_per_recipient", "Rev / recipient", "currency", description="Revenue ÷ delivered."),
    Field("preview_image", "Preview", "image"),
]

COUNTS = ("delivered", "opened", "clicked", "unsubscribed", "bounced", "spam", "orders", "revenue")

_MESSAGE_KEY = "COALESCE(NULLIF(message_id, ''), message_name)"


def _default_range(start: str | None, end: str | None) -> tuple[str, str]:
    end_d = date.fromisoformat(end) if end else date.today()
    start_d = date.fromisoformat(start) if start else end_d - timedelta(days=29)
    if start_d > end_d:
        start_d, end_d = end_d, start_d
    return start_d.isoformat(), end_d.isoformat()


def _flow_name(attribute_name: str | None, message_name: str | None) -> str:
    if attribute_name and attribute_name.strip():
        return attribute_name.strip()
    if message_name and " - " in message_name:
        return message_name.split(" - ", 1)[0].strip()
    return "Other flow emails"


def _email_name(flow: str, message_name: str | None) -> str:
    name = (message_name or "").strip()
    prefix = f"{flow} - "
    return name[len(prefix):] if name.startswith(prefix) else (name or "Untitled email")


def _with_rates(totals: dict[str, Any]) -> dict[str, Any]:
    delivered = totals.get("delivered") or 0

    def pct(n: float) -> float | None:
        return round(n / delivered * 100, 2) if delivered else None

    totals["open_rate"] = pct(totals.get("opened") or 0)
    totals["click_rate"] = pct(totals.get("clicked") or 0)
    totals["unsub_rate"] = pct(totals.get("unsubscribed") or 0)
    totals["bounce_rate"] = pct(totals.get("bounced") or 0)
    totals["spam_rate"] = round((totals.get("spam") or 0) / delivered * 100, 3) if delivered else None
    totals["conversion_rate"] = pct(totals.get("orders") or 0)
    totals["revenue_per_recipient"] = round((totals.get("revenue") or 0) / delivered, 2) if delivered else None
    totals["revenue"] = round(totals.get("revenue") or 0, 2)
    return totals


def _sample(key: str, salt: str) -> float:
    """A steady number between 0 and 1 for this message, so sample values don't jump on refresh."""
    return int(hashlib.md5(f"{salt}:{key}".encode()).hexdigest()[:8], 16) / 0xFFFFFFFF


def _fill_sample(mkey: str, base: dict[str, Any]) -> None:
    """Made-up but realistic numbers for what the local data lacks (never saved).

    Unique opens 35-60% of delivered, unsubscribes 0.05-0.4%, and orders from
    revenue at a $70-150 average order.
    """
    delivered = base["delivered"]
    base["opened"] = round(delivered * (0.35 + 0.25 * _sample(mkey, "open")))
    base["unsubscribed"] = round(delivered * (0.0005 + 0.0035 * _sample(mkey, "unsub")))
    base["orders"] = round(base["revenue"] / (70 + 80 * _sample(mkey, "aov"))) if base["revenue"] else 0


def _load_all(start: str | None = None, end: str | None = None, sample: bool = False) -> dict[str, Any]:
    start, end = _default_range(start, end)
    with get_db() as conn:
        # `orders` arrives with the next Klaviyo sync; until then count none.
        has_orders = any(c["name"] == "orders" for c in conn.execute("PRAGMA table_info(klaviyo_message_performance)"))
        orders_col = "orders" if has_orders else "NULL"
        messages = conn.execute(
            f"""
            SELECT {_MESSAGE_KEY} AS mkey,
                   MAX(message_type) AS message_type,
                   MAX(attribute_name) AS attribute_name,
                   MAX(message_name) AS message_name,
                   MAX(subject_line) AS subject,
                   MAX(status) AS status,
                   MAX(preview_image) AS preview_image,
                   SUM(delivered) AS delivered, SUM(opened) AS opened, SUM(clicked) AS clicked,
                   SUM(unsubscribed) AS unsubscribed, SUM(bounced) AS bounced,
                   SUM(spam_complaints) AS spam, SUM({orders_col}) AS orders,
                   SUM(revenue_generated) AS revenue
            FROM klaviyo_message_performance
            WHERE date BETWEEN ? AND ?
            GROUP BY mkey
            """,
            (start, end),
        ).fetchall()
        # The send day is the day with the most deliveries for that message.
        send_days = {
            r["mkey"]: r["date"]
            for r in conn.execute(
                f"""
                SELECT mkey, date FROM (
                    SELECT {_MESSAGE_KEY} AS mkey, date,
                           ROW_NUMBER() OVER (PARTITION BY {_MESSAGE_KEY} ORDER BY delivered DESC, date) AS rn
                    FROM klaviyo_message_performance
                    WHERE date BETWEEN ? AND ? AND delivered > 0
                ) WHERE rn = 1
                """,
                (start, end),
            ).fetchall()
        }
        last_sync = conn.execute("SELECT MAX(imported_at), MAX(date) FROM klaviyo_message_performance").fetchone()

    # Fresh from Klaviyo: its numbers for the dates replace the stored ones; messages we hadn't stored yet are added.
    messages = [dict(m) for m in messages]
    live_msgs, live_info = ({}, {}) if sample else live.klaviyo_messages(start, end)
    if live_msgs:
        stored = {m["mkey"]: m for m in messages}
        for mid, lv in live_msgs.items():
            if not lv["delivered"]:
                continue
            m = stored.get(mid)
            if m is None:
                m = {"mkey": mid, "store": lv.get("store"), "message_type": lv["type"], "attribute_name": lv["attribute_name"], "message_name": lv["message_name"],
                     "subject": lv["subject"], "status": lv["status"], "preview_image": ""}
                messages.append(m)
            m.update({k: lv[k] for k in COUNTS})
            for k in ("attribute_name", "message_name", "subject", "status"):
                m[k] = m.get(k) or lv[k]
            m["store"] = lv.get("store") or m.get("store")
            if lv.get("sent") and mid not in send_days:
                send_days[mid] = lv["sent"]

    rows: list[dict[str, Any]] = []
    flows: dict[str, dict[str, Any]] = defaultdict(lambda: {k: 0 for k in COUNTS} | {"emails": 0, "active": False})

    for m in messages:
        base = {k: (m[k] or 0) for k in COUNTS}
        if sample:
            _fill_sample(m["mkey"], base)
        is_flow = (m["message_type"] or "").lower() == "flow"
        status = m["status"] or ""
        common = {
            "subject": m["subject"] or "",
            "status": status,
            "sent_date": send_days.get(m["mkey"]),
            "preview_image": m.get("preview_image") or "",
            **({"store": m["store"]} if m.get("store") else {}),
        }
        if is_flow:
            flow = _flow_name(m["attribute_name"], m["message_name"])
            fid = f"flow:{flow}"
            agg = flows[fid]
            agg["name"] = flow
            for k in COUNTS:
                agg[k] += base[k]
            agg["emails"] += 1
            agg["active"] = agg["active"] or status.lower() == "active"
            rows.append(row(
                f"email:{m['mkey']}",
                _with_rates(base | common | {"name": _email_name(flow, m["message_name"]), "type": "Flow email"}),
                parent_id=fid, group="flows", subtitle=flow,
            ))
        else:
            rows.append(row(
                f"campaign:{m['mkey']}",
                _with_rates(base | common | {"name": m["attribute_name"] or m["message_name"] or "Untitled campaign", "type": "Campaign"}),
                group="campaigns",
            ))

    for fid, agg in flows.items():
        emails = agg.pop("emails")
        active = agg.pop("active")
        rows.append(row(
            fid,
            _with_rates(agg | {"type": "Flow", "status": "Active" if active else "Inactive", "subject": "",
                               "sent_date": None, "preview_image": ""}),
            group="flows", subtitle=f"{emails} email{'s' if emails != 1 else ''}",
        ))

    unavailable = [] if has_orders or sample or live_msgs else ["orders", "conversion_rate"]
    for r in rows:
        for k in unavailable:
            r["fields"][k] = None
    rows = email_board.enrich(rows, unavailable)

    return {
        "fields": [f.to_dict() for f in FIELDS],
        "rows": rows,
        "meta": {
            # Fields with no data yet: shown as "–", never as 0.
            "unavailable": unavailable,
            "supports_sample": True,
            "sample": sample,
            "start": start,
            "end": end,
            "last_synced_at": last_sync[0],
            "live": live_info,
            "latest_data_date": last_sync[1],
            "groups": [
                {"key": "campaigns", "label": "Campaigns"},
                {"key": "flows", "label": "Flows"},
                {"key": "account", "label": "Account"},
            ],
            "stores": email_board.STORES,
        },
    }


def load(q: str = "", store_key: str = "", status: str = "", group: str = "", sort: str = "revenue",
         desc: bool = True, offset: int = 0, limit: int | None = None, start: str | None = None,
         end: str | None = None, sample: bool = False, **_: Any) -> dict[str, Any]:
    """Every campaign and flow, searched, filtered, sorted and paged here for the
    AI master template. The status (Problem, Good…) comes from the page's checks in
    the browser, so a status filter returns every match and the browser narrows it."""
    data = _load_all(start, end, sample)
    rows = data["rows"]
    kids: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in rows:
        if r.get("parent_id"):
            kids[r["parent_id"]].append(r)
    top = [r for r in rows if not r.get("parent_id")]

    def text(r: dict[str, Any]) -> str:
        return f"{r.get('title') or ''} {r['fields'].get('subject') or ''}".lower()

    def stores(r: dict[str, Any]) -> set[str]:
        own = {r["fields"].get("store")} if r["fields"].get("store") else set()
        return own | {k["fields"].get("store") for k in kids.get(r["id"], []) if k["fields"].get("store")}

    needle = (q or "").strip().lower()
    if needle:
        top = [r for r in top if needle in text(r) or any(needle in text(k) for k in kids.get(r["id"], []))]
    if group and group != "all":
        top = [r for r in top if r.get("group") == group]
    if store_key and store_key != "all":
        top = [r for r in top if store_key in stores(r) or not stores(r)]

    def key(r: dict[str, Any]) -> tuple[int, Any]:
        v = r["fields"].get(sort) if sort != "name" else (r.get("title") or "").lower()
        return (v is None, v if v is not None else 0)

    try:
        top.sort(key=key, reverse=bool(desc))
        if sort != "name":
            top.sort(key=lambda r: r["fields"].get(sort) is None)  # blanks last either way
    except TypeError:
        pass

    totals = _with_rates({k: sum((r["fields"].get(k) or 0) for r in top) for k in COUNTS})
    for k in data["meta"].get("unavailable") or []:
        totals[k] = None
    total = len(top)
    paged = top if status or not limit else top[int(offset or 0): int(offset or 0) + int(limit)]
    out = [x for r in paged for x in (r, *kids.get(r["id"], []))]
    meta = {**data["meta"], "server": True, "client_status": True, "total": total, "offset": int(offset or 0),
            "totals": {**totals, "records": total},
            "store_keys": {s: s for s in data["meta"].get("stores") or []}}
    if limit:
        meta["limit"] = int(limit)
    return {**data, "rows": out, "meta": meta}


def series(row_id: str, start: str | None = None, end: str | None = None, **_: Any) -> dict[str, Any]:
    """Daily totals for one campaign, flow or flow email."""
    start, end = _default_range(start, end)
    kind, _, key = row_id.partition(":")
    if kind in ("campaign", "email"):
        where, params = f"{_MESSAGE_KEY} = ?", [key]
    elif kind == "flow":
        # Flow rows are named after attribute_name (or the message-name prefix when it is blank).
        where = "message_type = 'Flow' AND (attribute_name = ? OR ((attribute_name IS NULL OR attribute_name = '') AND message_name LIKE ?))"
        params = [key, f"{key} - %"]
    else:
        return {"points": []}
    with get_db() as conn:
        points = conn.execute(
            f"""
            SELECT date, SUM(delivered) AS delivered, SUM(opened) AS opened, SUM(clicked) AS clicked,
                   SUM(unsubscribed) AS unsubscribed, ROUND(SUM(revenue_generated), 2) AS revenue
            FROM klaviyo_message_performance
            WHERE {where} AND date BETWEEN ? AND ?
            GROUP BY date ORDER BY date
            """,
            (*params, start, end),
        ).fetchall()
    return {
        "metrics": [
            {"key": "delivered", "label": "Delivered", "type": "number"},
            {"key": "opened", "label": "Opens", "type": "number"},
            {"key": "clicked", "label": "Clicks", "type": "number"},
            {"key": "revenue", "label": "Revenue", "type": "currency"},
        ],
        "points": [dict(p) for p in points],
    }


def connections(meta: dict[str, Any], rows: int = 0, **_: Any) -> list[dict[str, Any]]:
    """Klaviyo (live, one account per store), the daily Klaviyo sync, orders and the Email Communication board."""
    import os
    from datetime import datetime, timezone

    from config import settings
    from v2.connections import fresh_status

    keys = {"TDO": bool(settings.KLAVIYO_API_KEY), **{st: bool(os.getenv(f"KLAVIYO_API_KEY_{st}")) for st in ("UK", "KOS", "WDO", "IA")}}
    info = meta.get("live") if isinstance(meta.get("live"), dict) else {}
    failed = info.get("failed") or {}
    stores = []
    for st, has in keys.items():
        if not has:
            stores.append({"store": st, "status": "not_connected", "message": f"Add KLAVIYO_API_KEY{'' if st == 'TDO' else '_' + st} on the server"})
        elif st in failed:
            stores.append({"store": st, "status": "error", "message": str(failed[st])})
        else:
            stores.append({"store": st, "status": "ok" if info.get("live") else "stale", "message": "" if info.get("live") else "Not read yet"})
    if not any(keys.values()):
        live_status, live_msg = "not_connected", "No Klaviyo key is set on the server."
    elif info.get("error"):
        live_status, live_msg = "error", str(info["error"])
    elif failed and not info.get("connected"):
        live_status, live_msg = "error", "Every store with a key failed."
    elif info.get("live"):
        live_status = "ok"
        waiting = [s["store"] for s in stores if s["status"] == "not_connected"]
        live_msg = f"{len(info.get('connected') or [])} store(s) live" + (f" · {', '.join(waiting)} waiting for a key" if waiting else "")
    else:
        live_status, live_msg = "stale", "Still reading Klaviyo. Check again in a minute."

    last = meta.get("last_synced_at")
    unavailable = meta.get("unavailable") or []
    board_file = email_board._FILE
    try:
        board_at = datetime.fromtimestamp(board_file.stat().st_mtime, timezone.utc).isoformat(timespec="seconds")
        board_items = len(email_board._items())
    except OSError:
        board_at, board_items = None, 0

    return [
        {"key": "klaviyo-live", "name": "Klaviyo API", "kind": "Live API", "used_for": "Opens, clicks, revenue and unsubscribes for every campaign and flow",
         "status": live_status, "message": live_msg, "last_success_at": info.get("at"), "records": info.get("fetched"),
         "needs": [{"label": f"Klaviyo key for {st}", "ok": has} for st, has in keys.items()], "stores": stores},
        {"key": "klaviyo-sync", "name": "Klaviyo daily sync", "kind": "Database (data.db)", "used_for": "Day-by-day history: line charts and last period",
         "status": fresh_status(last, has_data=bool(last)), "message": f"Newest day in the data: {meta.get('latest_data_date') or 'none'}",
         "last_success_at": last, "records": rows, "needs": [{"label": "klaviyo_message_performance table has rows", "ok": bool(last)}], "stores": []},
        {"key": "orders", "name": "Orders from emails", "kind": "Klaviyo metric", "used_for": "Orders and conversion rate columns",
         "status": "not_connected" if "orders" in unavailable else "ok",
         "message": "Arrives with the next Klaviyo sync; shown as – until then." if "orders" in unavailable else "",
         "last_success_at": last if "orders" not in unavailable else None, "records": None, "needs": [], "stores": []},
        {"key": "email-board", "name": "Email Communication board", "kind": "Saved board (file)", "used_for": "Findings, plans and our take on each row",
         "status": "ok" if board_items else "not_connected", "message": f"{board_items} items" if board_items else "The board file is missing.",
         "last_success_at": board_at, "records": board_items, "needs": [], "stores": []},
    ]


SOURCE = Source(key="email-marketing", section="email", load=load, series=series, workspace=email_board.workspace, connections=connections)
