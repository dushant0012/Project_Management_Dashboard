"""Order Shipping Health: the shipping bot's tracker (Grok Shipping Bot sheet).

Port of buildModel()/loadSheet() in the owner's shipping-health-dashboard.html: the same 24 health checks, the same
four board columns (Needs a person · Bot working on · Order problems · Fix the system) and the same Settings tab.
The page's "Preview: problems / all good" switch is `example()`: made-up rows that go through the same rules.
"""
from __future__ import annotations

import random
import re
from collections import Counter
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from services import sheets

from .common import (EPOCH, NEVER, PT, TabSpec, ago, build_model, card, check, column, count_text, detail, field,
                     hours_since, latest, link, number_text, pt_date, pt_midnight, pt_time, read_tracker, short_ago,
                     system_cards, table, tag, text_date_check, when_text)

TITLE = "Order Shipping Health"
GID = {"requests": 466577168, "exceptions": 171663070, "vchecks": 222657169}
OPEN_STATUSES = ("New", "In progress", "Waiting on approval", "Waiting on person", "Waiting on Viktor", "Waiting on vendor",
                 "Waiting on customer")
PEOPLE_STATUSES = ("Waiting on approval", "Waiting on person", "Waiting on Viktor")
RED_EXC = ("Not shipped on time", "Marketplace ship-by at risk", "Event date at risk")
NO_CHANGE = ("Notify customer", "Where is my order", "Add note")
STORE_SHORT = {"TDO Retail": "TDO", "TDO UK": "TDO UK", "Fustan Sahra": "Fustan", "TikTok Shop": "TikTok"}

TABS = {
    "requests": TabSpec("Requests", "id", {
        "Request ID": "id", "Received (PT)": "received", "Source": "source", "Requested by": "by", "Slack thread link": "slack",
        "Store / channel": "store", "Order #": "order", "ShipStation link": "sslink", "Order value ($)": "value",
        "Dropship (Y/N)": "dropship", "Request type": "rtype", "What's asked (short)": "details", "Event date": "event",
        "Status": "status", "Picked up (PT)": "picked", "Needs approval (Y/N)": "needok", "Approval": "approval",
        "Approved by": "approver", "Approved (PT)": "approved", "Waiting on": "assigned", "Handed over (PT)": "assignedat",
        "What was done": "donewhat", "Label prepared (Y/N)": "lblprep", "Minerva told (PT)": "lbltold",
        "Label printed (Y/N)": "lblprint", "Extra shipping cost ($)": "cost", "Customer billed": "billed",
        "Customer to be told (Y/N)": "notify", "Handed to Customer Replies (PT)": "notified", "Done (PT)": "done",
        "Next check (PT)": "next", "Last updated (PT)": "updated", "Notes": "notes"},
        dates=("received", "event", "picked", "approved", "assignedat", "lbltold", "notified", "done", "next", "updated"),
        numbers=("value", "cost")),
    "exceptions": TabSpec("Exceptions", "key", {
        "Exception key": "key", "Found (PT)": "found", "Problem": "etype", "Store / channel": "store", "Order #": "order",
        "Order date": "orderdate", "Should ship by": "shipby", "Order value ($)": "value", "Carrier / service": "carrier",
        "Tracking #": "tracking", "What's wrong": "details", "Status": "status", "Waiting on": "assigned",
        "Request ID": "req", "Fixed (PT)": "fixed", "How it was fixed": "how", "Last checked (PT)": "updated"},
        dates=("found", "orderdate", "shipby", "fixed", "updated"), numbers=("value",)),
    "vchecks": TabSpec("Vendor Checks", "id", {
        "Check ID": "id", "Opened (PT)": "opened", "Request ID": "req", "Store / channel": "store", "Order #": "order",
        "SKU": "sku", "Style #": "style", "Vendor": "vendor", "Vendor email": "contact", "Contact from": "csource",
        "Contact OK'd (Y/N)": "cok", "Freshdesk ticket": "ticket", "Asked vendor (PT)": "asked", "Follow-ups": "fus",
        "Last follow-up (PT)": "lastfu", "Vendor replied (PT)": "replied", "Vendor answer": "answer",
        "Available / ships on": "avail", "Buyer told (PT)": "buyer", "Order placed with vendor (Y/N)": "po",
        "Status": "status", "Notes": "notes"},
        dates=("opened", "asked", "lastfu", "replied", "avail", "buyer"), numbers=("fus",)),
    "vendors": TabSpec("Vendors", "vendor", {
        "Vendor": "vendor", "Stock / order email": "email", "Rep name": "rep", "Website / B2B portal": "site", "Best way to check stock": "how",
        "Usual reply time (hours)": "reply_hours", "Last asked (PT)": "last_asked", "Confirmed by": "confirmed", "Dropships for us (Y/N)": "dropship",
        "Notes": "notes"}, dates=("last_asked",), numbers=("reply_hours",)),
    "runs": TabSpec("Run Log", "time", {
        "Run time (PT)": "time", "Routine": "routine", "New requests": "newreq", "Requests done": "done",
        "Handed to people": "handed", "Sent to Viktor": "viktor", "New exceptions": "exc", "Exceptions fixed": "fixed",
        "Vendor emails": "vend", "Errors (Y/N)": "errors", "Error detail": "error_detail", "Blocker": "blocker", "Note": "note"},
        dates=("time",), numbers=("newreq", "done", "handed", "viktor", "exc", "fixed", "vend"), blank_number=0),
    "ignore": TabSpec("Ignore List", "type", {
        "Type": "type", "Value": "value", "Reason": "reason", "Added by": "by", "Added (PT)": "added",
        "Expires (PT)": "expires", "Active (Y/N)": "active"}, dates=("added", "expires")),
}
SETTINGS_RANGE = "B5:B24"
SETTINGS_ORDER = ["open_hour", "close_hour", "run_gap_hours", "pickup_minutes", "done_hours", "approval_hours", "person_hours",
                  "label_hours", "value_limit", "vendor_hours", "vendor_followups", "buyer_days", "hold_days", "scan_days",
                  "transit_days", "event_days", "err_count", "blockers", "include_wholesale", "automate_dropship"]
DEFAULTS = {"open_hour": 8.5, "close_hour": 17, "run_gap_hours": 2, "pickup_minutes": 60, "done_hours": 24, "approval_hours": 4,
            "person_hours": 4, "label_hours": 3, "value_limit": 500, "vendor_hours": 24, "vendor_followups": 2, "buyer_days": 1,
            "hold_days": 3, "scan_days": 2, "transit_days": 5, "event_days": 7, "err_count": 2, "blockers": 3}


def load(sheet_id: str) -> dict:
    data = read_tracker(sheet_id, TABS, SETTINGS_RANGE, SETTINGS_ORDER, DEFAULTS)
    return build(data, sheet_id)


def faceted(item: dict, store: str, kind: str, owner: str) -> dict:
    """What the Store / Type / Owner dropdowns filter a card by."""
    item["facets"] = {"Store": store or "", "Type": kind or "", "Owner": owner or ""}
    return item


def detail_of(title, subtitle="", *, fields, status=None, link=None):
    return detail(title, subtitle, status=status, fields=[item for item in fields if item], link=link)


def usd(value) -> str:
    amount = round(abs(value or 0))
    return ("-$" if (value or 0) < 0 else "$") + f"{amount:,}"


def warehouse_open(now: datetime, S) -> bool:
    local = now.astimezone(PT)
    hour = local.hour + local.minute / 60
    return local.weekday() < 5 and S.open_hour <= hour < S.close_hour


def build(d: SimpleNamespace, sheet_id: str = "") -> dict:
    S, now = d.settings, d.now
    hrs = lambda when: (now - when).total_seconds() / 3600 if when else -float("inf")  # a missing date is never "older"
    days = lambda when: hrs(when) / 24
    older = lambda when, limit: bool(when) and hrs(when) > limit
    today0 = pt_midnight(now)
    is_open_now = warehouse_open(now, S)
    R, X, V = d.requests, d.exceptions, d.vchecks
    open_ = [x for x in R if x.status in OPEN_STATUSES]
    open_x = [x for x in X if x.status == "Open"]
    open_v = [x for x in V if x.status == "Open"]
    short = lambda store: STORE_SHORT.get(store, store)

    slack_count = Counter(x.slack for x in R if x.slack)
    sets = SimpleNamespace(
        notpicked=[x for x in open_ if not x.picked and x.received and (now - x.received).total_seconds() / 60 > S.pickup_minutes] if is_open_now else [],
        late=[x for x in open_x if x.etype == "Not shipped on time"],
        shipby=[x for x in open_x if x.etype == "Marketplace ship-by at risk"],
        event_x=[x for x in open_x if x.etype == "Event date at risk"],
        event_r=[x for x in open_ if x.event and today0 <= x.event <= today0 + timedelta(days=S.event_days)],
        bignoapp=[x for x in R if (x.value or 0) >= S.value_limit and x.status == "Done" and x.approval != "Approved" and x.rtype not in NO_CHANGE],
        toolong=[x for x in open_ if older(x.received, S.done_hours)],
        approval=[x for x in open_ if x.status == "Waiting on approval" and older(x.updated, S.approval_hours)],
        person=[x for x in open_ if x.status in ("Waiting on person", "Waiting on Viktor") and older(x.assignedat, S.person_hours)],
        noprint=[x for x in R if x.lblprep == "Y" and x.lblprint != "Y" and older(x.lbltold, S.label_hours)],
        nottold=[x for x in open_ if x.lblprep == "Y" and not x.lbltold],
        notbilled=[x for x in R if (x.cost or 0) > 0 and (not x.billed or x.billed == "Not needed")],
        custnot=[x for x in R if x.notify == "Y" and not x.notified and x.status == "Done"],
        vwait=[x for x in open_v if not x.replied and older(x.asked, S.vendor_hours * (S.vendor_followups + 1))],
        vstock=[x for x in open_v if x.answer == "In stock" and x.po != "Y" and x.replied and days(x.replied) > S.buyer_days],
        vnew=[x for x in open_v if x.csource == "New - needs OK" and x.cok != "Y"],
        hold=[x for x in open_x if x.etype == "On hold too long"],
        scan=[x for x in open_x if x.etype == "Label not scanned"],
        transit=[x for x in open_x if x.etype in ("Stuck in transit", "Delivered late / lost claim")],
        address=[x for x in open_x if x.etype in ("Address problem", "Missing from ShipStation")],
        dupes=[x for x in R if x.slack and slack_count[x.slack] > 1],
    )
    dup_count = sum(count - 1 for count in slack_count.values())
    in_set = lambda items: {x.row for x in items}
    last_run = latest(r.time for r in d.runs)
    err_runs = [r for r in d.runs if r.errors == "Y" and hrs(r.time) <= 24]
    blockers = [r for r in d.runs if hrs(r.time) <= 24 and r.blocker and r.blocker != "None"]

    # ---- rows behind each check ----
    r_row = lambda x: field(f"{x.id} · {short(x.store)} #{x.order}",
                            f"{x.rtype} · {x.status}{' · ' + x.assigned if x.assigned else ''} · {ago(x.received, now)}")
    x_row = lambda x: field(f"{short(x.store)} #{x.order}", f"{x.etype} · {x.details}")
    v_row = lambda x: field(f"{x.id} · {x.vendor}", f"{x.sku} · {x.answer or ''} · asked {ago(x.asked, now, '—')}")
    run_row = lambda r: field(pt_time(r.time), f"{r.routine}: {r.error_detail or r.blocker}")

    def listed(check_id, name, level, items, row, todo, kind="card"):
        return check(d, check_id, name, level, len(items), 1, ">=", todo, rows=[row(item) for item in items], kind=kind)

    checks = [
        check(d, "bot", "Shipping bot hasn't run during warehouse hours (hours)", "RED",
              0 if not is_open_now else hrs(last_run) if last_run else NEVER, S.run_gap_hours, ">",
              "Check the Grok shipping routine.", unit="h", kind="system"),
        listed("notpicked", "Requests not picked up", "RED", sets.notpicked, r_row, "Nobody (not even the bot) reacted to these Slack requests."),
        listed("late", "Orders not shipped on time", "RED", sets.late, x_row, "Past the next-business-day ship date. Get them out."),
        listed("shipby", "Marketplace ship-by date at risk", "RED", sets.shipby, x_row, "Late marketplace shipments hurt the account. Ship today."),
        check(d, "event", "Event date at risk", "RED", len(sets.event_x) + len(sets.event_r), 1, ">=",
              "Rush it (rush person confirms with the customer).", rows=[x_row(x) for x in sets.event_x] + [r_row(x) for x in sets.event_r], kind="card"),
        listed("bignoapp", "Changed a big order without approval", "RED", sets.bignoapp, r_row,
               f"${number_text(S.value_limit)}+ orders need a manager's OK before any change.", "system"),
        check(d, "errors", "Bot runs with errors (last 24 hours)", "RED", len(err_runs), S.err_count, ">=", "Read Run Log error detail.",
              rows=[run_row(r) for r in err_runs], kind="system"),
        listed("toolong", "Requests open too long", "YELLOW", sets.toolong, r_row, "Older than a business day and still not done."),
        listed("approval", "Waiting on a manager's approval", "YELLOW", sets.approval, r_row, "Approve or reject in Slack (or the Approval column)."),
        listed("person", "Waiting on a person or Viktor", "YELLOW", sets.person, r_row, "Handed over but no answer."),
        listed("noprint", "Labels ready but not printed", "YELLOW", sets.noprint, r_row, "Minerva: print these from ShipStation."),
        listed("nottold", "Label ready but Minerva not told", "YELLOW", sets.nottold, r_row, "The bot must message the label person.", "system"),
        listed("notbilled", "Upgrade cost not billed to the customer", "YELLOW", sets.notbilled,
               lambda x: field(r_row(x)["label"], f"{usd(x.cost)} · {x.rtype}"),
               "Send the invoice (or mark Waived).", "system"),
        listed("custnot", "Customer not told yet", "YELLOW", sets.custnot, r_row, "Hand it to the Customer Replies bot.", "system"),
        listed("vwait", "Waiting on a vendor", "YELLOW", sets.vwait, v_row, "No answer after the follow-ups. Call the vendor or pick another option."),
        listed("vstock", "Vendor said in stock, not ordered yet", "YELLOW", sets.vstock, v_row, "Purchasing: place the order with the vendor."),
        listed("vnew", "New vendor contact waiting for OK", "YELLOW", sets.vnew, v_row, "Manager: confirm the vendor's email."),
        listed("hold", "Orders on hold too long", "YELLOW", sets.hold, x_row, "Release them or say why they're held."),
        listed("scan", "Labels not scanned by the carrier", "YELLOW", sets.scan, x_row, "Check the shelf or void the label."),
        listed("transit", "Packages stuck in transit", "YELLOW", sets.transit, x_row, "Open a carrier trace; tell the customer."),
        listed("address", "Address problems / missing from ShipStation", "YELLOW", sets.address, x_row, "Fix the address, or ask Viktor to resync."),
        check(d, "dupes", "Same Slack thread logged twice", "YELLOW", dup_count, 1, ">=", "One Slack request = one row. Merge them.",
              rows=[r_row(x) for x in sets.dupes], kind="system"),
        check(d, "blockers", "Tool blockers (last 24 hours)", "YELLOW", len(blockers), S.blockers, ">=", "Run Log Blocker column.",
              rows=[run_row(r) for r in blockers], kind="system"),
        text_date_check(d),
    ]

    # ---- details ----
    def sheet_link(tab: str, row: int):
        return link("Open in sheet", f"https://docs.google.com/spreadsheets/d/{sheet_id}/edit#gid={GID[tab]}&range=A{row}") if sheet_id else None

    def req_detail(x, level):
        needs_approval = (x.value or 0) >= S.value_limit
        label = ("prepared · " + (f"Minerva told {ago(x.lbltold, now)}" if x.lbltold else "Minerva not told") + " · " + ("printed" if x.lblprint == "Y" else "not printed")) if x.lblprep == "Y" else "—"
        return detail_of(f"{short(x.store)} #{x.order}: {x.rtype}",
                      f"{x.id} · {x.status}" + (f" · waiting on {x.assigned}" if x.assigned else "") + f" · from {x.by or '—'} ({x.source})",
                      status=level, fields=[
            field("What's asked", x.details),
            field("Order", f"{usd(x.value)}" + (f" · ${number_text(S.value_limit)}+ order: needs approval for changes" if needs_approval else "")
                  + (" · dropship" if x.dropship == "Y" else "") + (f" · event {pt_date(x.event)}" if x.event else "")),
            field("Timeline", f"received {when_text(x.received, now)} · picked up " + (ago(x.picked, now) if x.picked else "not yet")
                  + (f" · done {ago(x.done, now)}" if x.done else "")),
            field("Approval", (x.approval or "—") + (f" · {x.approver}" if x.approver else "") + (f" · {ago(x.approved, now)}" if x.approved else "")),
            field("Handed to", f"{x.assigned} · {ago(x.assignedat, now)}" if x.assigned else "the bot"),
            field("Label", label),
            field("Upgrade cost", f"{usd(x.cost)} · {x.billed or 'not billed'}" if x.cost else "—"),
            field("Customer", ("handed to Customer Replies " + ago(x.notified, now) if x.notified else "not told yet") if x.notify == "Y" else "nothing to tell"),
            field("What was done", x.donewhat), field("Notes", x.notes),
            field("Slack thread", "Open", url=x.slack) if x.slack else None,
            field("ShipStation", "Open order", url=x.sslink) if x.sslink else None,
        ], link=sheet_link("requests", x.row))

    def exc_detail(x, level):
        return detail_of(f"{short(x.store)} #{x.order}: {x.etype}", f"{x.key} · found {ago(x.found, now)} · {x.status}", status=level, fields=[
            field("What's wrong", x.details),
            field("Order", f"{usd(x.value)} · ordered {pt_date(x.orderdate)} · should ship by {pt_date(x.shipby)}"),
            field("Carrier", x.carrier + (f" · {x.tracking}" if x.tracking else "")),
            field("Waiting on", x.assigned or "the bot"), field("Request", x.req),
            field("Last checked", ago(x.updated, now, "—")),
        ], link=sheet_link("exceptions", x.row))

    def vendor_detail(x, level):
        contact = f"{x.contact or '—'} · {x.csource or '—'}" + ((" · OK'd" if x.cok == "Y" else " · needs OK") if x.csource == "New - needs OK" else "")
        return detail_of(f"{x.vendor}: {x.sku}", f"{x.id} · {short(x.store)} #{x.order} · {x.status}", status=level, fields=[
            field("Contact", contact),
            field("Asked", f"{when_text(x.asked, now)} · {number_text(x.fus or 0)} follow-ups" if x.asked else "not yet"),
            field("Answer", (x.answer or "—") + (f" · {ago(x.replied, now)}" if x.replied else "") + (f" · ships {pt_date(x.avail)}" if x.avail else "")),
            field("Purchasing", f"told {ago(x.buyer, now)} · " + ("ordered" if x.po == "Y" else "not ordered yet") if x.buyer else "—"),
            field("Freshdesk ticket", "Open", url=x.ticket) if x.ticket else None,
        ], link=sheet_link("vchecks", x.row))

    # ---- board ----
    rank = {"RED": 0, "YELLOW": 1, "OK": 2}
    by_level = lambda entries: [entry[2] for entry in sorted(entries, key=lambda e: (rank[e[0]], e[1] or EPOCH))]

    def req_card(prefix, x, level, what, tag_text=""):
        return (level, x.received, faceted(card(f"{prefix}:{x.row}", level, f"{short(x.store)} #{x.order}", short_ago(x.received, now, "—"), what,
                                        key=("request", x.id), tag_text=tag_text,
                                        tags=[tag(x.rtype), tag(usd(x.value), "warn") if (x.value or 0) >= S.value_limit else None],
                                        detail_=req_detail(x, level)), short(x.store), x.rtype, tag_text or x.assigned))

    def vendor_card(prefix, x, level, title, when, what, tag_text=""):
        return (level, when, faceted(card(f"{prefix}:{x.row}", level, title, short_ago(when, now, "—"), what, key=("vcheck", x.id),
                                          tag_text=tag_text, tags=[tag(x.sku)], detail_=vendor_detail(x, level)), short(x.store), "Vendor check", tag_text))

    approval_rows, event_rows = in_set(sets.approval), in_set(sets.event_r)
    app = [req_card("approve", x, "YELLOW" if x.row in approval_rows else "OK", "Approve: " + (x.details or x.rtype), x.approver or "Minerva")
           for x in open_ if x.status == "Waiting on approval"]
    per = [req_card("person", x, "RED" if x.row in event_rows else "YELLOW" if older(x.assignedat, S.person_hours) else "OK",
                    x.details or x.rtype, x.assigned or ("Viktor" if x.status == "Waiting on Viktor" else ""))
           for x in open_ if x.status in ("Waiting on person", "Waiting on Viktor")]
    lbl = [req_card("label", x, "YELLOW" if older(x.lbltold, S.label_hours) else "OK",
                    "Print the label" + (": " + x.donewhat if x.donewhat else ""), "Minerva")
           for x in R if x.lblprep == "Y" and x.lblprint != "Y" and x.lbltold]
    stock_rows, new_rows = in_set(sets.vstock), in_set(sets.vnew)
    vend_person = [vendor_card("vstock", x, "YELLOW" if x.row in stock_rows else "OK", f"{x.vendor}: {x.style}", x.replied,
                               f"In stock: place the vendor order for #{x.order}", "Aiza")
                   for x in open_v if x.answer == "In stock" and x.po != "Y"]
    vend_person += [vendor_card("vnew", x, "YELLOW", f"{x.vendor}: new contact", x.opened, f"OK this email? {x.contact}", "Minerva") for x in sets.vnew]
    need_person_entries = app + per + lbl + vend_person
    need_person = by_level(need_person_entries)

    notpicked_rows, toolong_rows, vwait_rows = in_set(sets.notpicked), in_set(sets.toolong), in_set(sets.vwait)
    bot_entries = [req_card("bot", x, "RED" if x.row in notpicked_rows or x.row in event_rows else "YELLOW" if x.row in toolong_rows else "OK",
                            f"{x.status}{' · not picked up' if not x.picked else ''}: {x.details or ''}")
                   for x in open_ if x.status not in PEOPLE_STATUSES]
    bot_entries += [vendor_card("vbot", x, "YELLOW" if x.row in vwait_rows else "OK", f"Vendor check: {x.vendor}", x.opened,
                                x.answer if x.replied else f"Asked, {number_text(x.fus or 0)} follow-ups, no answer yet")
                    for x in open_v if x.answer != "In stock" and not (x.csource == "New - needs OK" and x.cok != "Y")]

    exc_cards = []
    for x in open_x:
        level = "RED" if x.etype in RED_EXC else "YELLOW"
        exc_cards.append((level, x.found, faceted(card(f"exc:{x.row}", level, f"{short(x.store)} #{x.order}", short_ago(x.found, now, "—"),
                                                       f"{x.etype}: {x.details}", key=("exception", x.key), tag_text=x.assigned,
                                                       tags=[tag(x.carrier), tag(usd(x.value))], detail_=exc_detail(x, level)), short(x.store), x.etype, x.assigned)))

    def fold(cards, label, keep):
        attention = [c for c in cards if c["level"] != "OK"]
        fine = [c for c in cards if c["level"] == "OK"]
        if len(fine) <= keep + 1:
            return cards
        hidden = fine[keep:]
        more = card(f"fold:{label}", "OK", f"{len(hidden)} more {label}", "", "All on schedule. See the list inside.", key=("fold", label),
                    detail_=detail(f"{len(hidden)} more {label}", "", table=table("", ["What", "Status", "Since"], [[c["title"], c["what"], c["age"]] for c in hidden])))
        return attention + fine[:keep] + [more]

    def system_age(item):
        return "never" if item["count"] >= NEVER else item["label"] if item["unit"] else f"{item['label']} found"

    columns = [
        column("person", "Needs a person", "Approvals, hand-offs, labels to print, vendor orders", "Nothing waiting on people", "bad",
               fold(need_person, "waiting on people", 5)),
        column("bot", "Bot working on", f"{len(bot_entries)} open requests and vendor checks", "Queue is empty", "info",
               fold(by_level(bot_entries), "in the bot's queue", 4)),
        column("orders", "Order problems", "Late, ship-by, holds, scans, addresses", "No order problems open", "warn", by_level(exc_cards)),
        column("system", "Fix the system", "Bot, approvals, billing, data", "Bot and data running cleanly", "neutral",
               system_cards(checks, age_of=system_age)),
    ]

    # ---- numbers and the lists under the board ----
    r30 = [x for x in R if x.received and days(x.received) <= 30]
    done30 = [x for x in r30 if x.status == "Done"]
    bot30 = [x for x in done30 if not x.assigned]
    done_today = sum(1 for x in R if x.done and x.done >= today0)
    late_now = len(sets.late) + len(sets.shipby)
    nums = [
        (count_text(len(open_)), "open requests"), (count_text(len(need_person)), "waiting on people"), (count_text(done_today), "done today"),
        (f"{round(100 * len(bot30) / len(done30))}%" if done30 else "—", "done by bot alone (30d)"),
        (count_text(late_now), "late orders now"), (count_text(len(open_v)), "vendor checks open"),
    ]
    bots = [(not is_open_now or bool(last_run and hrs(last_run) <= S.run_gap_hours),
             f"Shipping bot {'ran ' + ago(last_run, now) if last_run else 'never logged'}"),
            (True, "Warehouse open now" if is_open_now else "Warehouse closed (pickup checks paused)")]

    people: dict[str, dict] = {}
    for x in open_:
        name = x.assigned or ("Viktor" if x.status == "Waiting on Viktor" else "Shipping bot")
        entry = people.setdefault(name, {"n": 0, "late": 0, "oldest": None})
        entry["n"] += 1
        if older(x.assignedat, S.person_hours) if x.assigned else older(x.received, S.done_hours):
            entry["late"] += 1
        since = x.assignedat or x.received
        if since and (not entry["oldest"] or since < entry["oldest"]):
            entry["oldest"] = since
    for _ in lbl:
        entry = people.setdefault("Minerva", {"n": 0, "late": 0, "oldest": None})
        entry["n"] += 1
    who_chips = [{"text": f"{name} · {e['n']} open" + (f" · {e['late']} over the limit" if e["late"] else "") + (f" · oldest {short_ago(e['oldest'], now)}" if e["oldest"] else ""),
                  "tone": "bad" if e["late"] else "neutral"} for name, e in sorted(people.items(), key=lambda item: -item[1]["n"])]

    type_stats: dict[str, dict] = {}
    for x in r30:
        t = type_stats.setdefault(x.rtype or "Other", {"n": 0, "done": 0, "bot": 0})
        t["n"] += 1
        if x.status == "Done":
            t["done"] += 1
            t["bot"] += 0 if x.assigned else 1
    type_chips = [{"text": f"{name} · {t['n']} asked · {t['done']} done · {t['bot']} by the bot alone", "tone": "neutral"}
                  for name, t in sorted(type_stats.items(), key=lambda item: -item[1]["n"])]

    exc_stats: dict[str, dict] = {}
    for x in X:
        if x.found and days(x.found) <= 30:
            t = exc_stats.setdefault(x.etype or "Other", {"n": 0, "fixed": 0, "open": 0})
            t["n"] += 1
            t["fixed"] += 1 if x.status == "Fixed" else 0
            t["open"] += 1 if x.status == "Open" else 0
    exc_chips = [{"text": f"{name} · {t['n']} found · {t['fixed']} fixed" + (f" · {t['open']} still open" if t["open"] else ""), "tone": "bad" if t["open"] else "good"}
                 for name, t in sorted(exc_stats.items(), key=lambda item: -item[1]["n"])]

    vend_stats: dict[str, dict] = {}
    for x in V:
        if x.opened and days(x.opened) <= 60:
            t = vend_stats.setdefault(x.vendor or "—", {"n": 0, "yes": 0, "open": 0})
            t["n"] += 1
            t["yes"] += 1 if x.answer == "In stock" else 0
            t["open"] += 1 if x.status == "Open" else 0
    vend_chips = [{"text": f"{name} · {t['n']} asked · {t['yes']} in stock" + (f" · {t['open']} open" if t["open"] else ""), "tone": "neutral"}
                  for name, t in sorted(vend_stats.items(), key=lambda item: -item[1]["n"])[:10]]

    page = build_model(
        "order_shipping", TITLE, d, checks, ok_title="You're good", ok_text="Requests handled, orders shipping on time.",
        nums=nums, bots=bots, columns=columns,
        footer_summary=f"{len(r30)} requests in the last 30 days, {len(bot30)} done by the bot alone", footer=[],
    )
    page["sections"] = [
        {"title": "Who has what right now", "chips": who_chips},
        {"title": "Last 30 days by request type", "chips": type_chips},
        {"title": "Order problems found (last 30 days)", "chips": exc_chips},
        {"title": "Vendors (last 60 days)", "chips": vend_chips},
    ]
    return page


# ---------------------------------------------------------------- example data ("Preview: problems / all good")

def example_data(scenario: str = "problems") -> SimpleNamespace:
    """Made-up rows (about 10 requests a weekday for 6 weeks) that go through the same rules as the real sheet."""
    now = datetime.now(timezone.utc)
    rnd = random.Random(91)
    bad = scenario == "problems"
    H, DAY = timedelta(hours=1), timedelta(days=1)
    th = lambda hours: now - hours * H
    td = lambda days_: now - days_ * DAY
    pick = lambda items: items[int(rnd.random() * len(items))]
    stores = ["TDO Retail"] * 4 + ["Amazon", "Amazon", "Walmart", "eBay", "Etsy", "TikTok Shop", "TDO UK", "Fustan Sahra"]
    types = [("Upgrade shipping", 18), ("Change address", 14), ("Wrong size / swap item", 12), ("Remove item", 8), ("Out of stock", 14),
             ("Notify customer", 8), ("Where is my order", 9), ("Hold order", 4), ("Release hold", 3), ("Add note", 4),
             ("Rush / event date", 3), ("Redo label", 3), ("Cancel order", 2), ("Split order", 2), ("Other", 2)]
    total = sum(weight for _, weight in types)

    def ptype():
        x = rnd.random() * total
        for name, weight in types:
            x -= weight
            if x < 0:
                return name
        return "Other"

    ask = {"Upgrade shipping": "Upgrade to UPS Next Day Air, customer paid", "Change address": "Customer moved: new address in Freshdesk ticket",
           "Wrong size / swap item": "Swap size 8 for size 10, same price", "Remove item": "Remove the second dress, refund it",
           "Out of stock": "Item out of stock on the shelf", "Notify customer": "Tell customer it ships Monday",
           "Where is my order": "Customer asking where it is", "Hold order": "Hold until customer confirms the color",
           "Release hold": "Customer confirmed, release it", "Add note": "Add 'fragile beading' note",
           "Rush / event date": "Prom on Saturday, needs it by Friday", "Redo label": "Label printed with the old address",
           "Cancel order": "Customer wants to cancel before it ships", "Split order": "Ship what's here now, rest later", "Other": "Check the packing slip"}
    done_what = {"Upgrade shipping": "Changed service to UPS Next Day Air, invoiced the difference, label ready for Minerva",
                 "Change address": "Updated address in Shopify + ShipStation, verified, new label prepared", "Out of stock": "Opened vendor check",
                 "Where is my order": "UPS: in transit, arrives Thursday"}
    counter = SimpleNamespace(row=1)

    def make(**values):
        counter.row += 1
        return SimpleNamespace(row=counter.row, **values)

    blank_request = dict(id="", received=None, source="Slack #warehouse", by="Aiza", slack="", store="TDO Retail", order="", sslink="", value=0, dropship="N",
                         rtype="Other", details="", event=None, status="Done", picked=None, needok="N", approval="Not needed", approver="", approved=None,
                         assigned="", assignedat=None, donewhat="", lblprep="N", lbltold=None, lblprint="", cost=0, billed="", notify="N", notified=None,
                         done=None, next=None, updated=None, notes="")
    requests: list[SimpleNamespace] = []
    n, order_no = 1, 244100
    for back in range(45, -1, -1):
        day = td(back)
        if day.astimezone(PT).weekday() >= 5:
            continue
        for _ in range(6 + int(rnd.random() * 8)):
            received = day.astimezone(PT).replace(hour=9 + int(rnd.random() * 7), minute=int(rnd.random() * 60), second=0, microsecond=0).astimezone(timezone.utc)
            if received > now:
                continue
            rtype, store = ptype(), pick(stores)
            value = round(60 + rnd.random() ** 2 * 900)
            picked = received + (5 + rnd.random() * 25) * timedelta(minutes=1)
            x = dict(blank_request, id=f"R-{n:06d}", received=received, source="Slack #out-of-stock" if rtype == "Out of stock" else "Customer Replies bot" if rnd.random() < 0.25 else "Slack #warehouse",
                     by=pick(["Aiza", "Minerva", "Shy C", "Emmy", "Customer Replies bot"]), slack=f"https://example.slack.com/archives/C01/p{1700000000 + n}", store=store,
                     order=f"113-{4000000 + n}" if store == "Amazon" else str(order_no), sslink=f"https://ship.shipstation.com/orders/{90000 + n}", value=value,
                     dropship="Y" if rnd.random() < 0.06 else "N", rtype=rtype, details=ask[rtype], picked=picked, updated=received,
                     event=received + 4 * DAY if rtype == "Rush / event date" else None)
            n += 1
            order_no += 0 if store == "Amazon" else 1
            needs_person = (rtype in ("Wrong size / swap item", "Rush / event date") and rnd.random() < 0.6) or (rtype == "Remove item" and rnd.random() < 0.3)
            big_or_refund = (value >= 500 and rtype not in NO_CHANGE) or rtype in ("Cancel order", "Remove item")
            if big_or_refund:
                x.update(needok="Y", approval="Approved", approver="Minerva", approved=picked + (0.3 + rnd.random() * 2) * H)
            if rtype in ("Upgrade shipping", "Change address", "Redo label", "Rush / event date", "Wrong size / swap item"):
                x.update(lblprep="Y", lbltold=picked + 0.5 * H, lblprint="Y")
            if rtype in ("Upgrade shipping", "Rush / event date"):
                x.update(cost=15 + round(rnd.random() * 45), billed="Paid")
            if rtype in ("Change address", "Wrong size / swap item", "Remove item", "Cancel order", "Notify customer"):
                x.update(notify="Y", notified=picked + 1 * H)
            if needs_person:
                x.update(assigned="Shy C" if rtype == "Rush / event date" else pick(["Emmy", "Manu", "Mario"]), assignedat=picked + 0.2 * H)
            done = picked + ((2 + rnd.random() * 6) if needs_person or big_or_refund else (0.2 + rnd.random() * 1.2)) * H
            x.update(done=done, updated=done, donewhat=done_what.get(rtype, "Done in ShipStation"))
            if done > now:
                x.update(done=None, status="Waiting on person" if needs_person else "In progress")
            requests.append(make(**x))

    blank_exc = dict(key="", found=None, etype="", store="TDO Retail", order="", orderdate=None, shipby=None, value=160, carrier="UPS Ground", tracking="",
                     details="", status="Fixed", assigned="", req="", fixed=None, how="Fixed by the bot", updated=None)
    exceptions: list[SimpleNamespace] = []
    e = 1
    etypes = ["Not shipped on time", "On hold too long", "Label not scanned", "Stuck in transit", "Address problem", "Missing from ShipStation", "Marketplace ship-by at risk"]
    for back in range(28, 0, -1):
        day = td(back)
        if day.astimezone(PT).weekday() >= 5:
            continue
        for _ in range(1 + int(rnd.random() * 3)):
            etype, store = pick(etypes), pick(stores)
            exceptions.append(make(**dict(blank_exc, key=f"{etype.split(' ')[0].upper()}-{STORE_SHORT.get(store, store).upper()}-{243000 + e}", found=day + 8 * H, etype=etype, store=store,
                                          order=str(243000 + e), orderdate=td(back + 2), shipby=td(back + 1), value=80 + round(rnd.random() * 300),
                                          carrier=pick(["UPS Ground", "USPS Ground Advantage", "FedEx Connect Plus"]), tracking=f"1Z{int(rnd.random() * 1e12)}",
                                          details={"Address problem": "ShipStation can't verify the street", "Stuck in transit": "No movement for 6 days",
                                                   "Label not scanned": "Label created 2 business days ago, no scan"}.get(etype, etype),
                                          fixed=day + (3 + rnd.random() * 20) * H, updated=day + 20 * H)))
            e += 1

    blank_vendor = dict(id="", opened=None, req="", store="TDO Retail", order="", sku="", style="", vendor="", contact="", csource="Vendors tab", cok="", ticket="",
                        asked=None, fus=0, lastfu=None, replied=None, answer="", avail=None, buyer=None, po="", status="Closed", notes="")
    vchecks: list[SimpleNamespace] = []
    v = 1
    for x in [r for r in requests if r.rtype == "Out of stock"]:
        vendor = pick(["Jovani", "Mac Duggal", "Terani Couture", "Ladivine", "Juliet", "Alexander by Daymor"])
        answer = pick(["In stock", "In stock", "Back in stock on date", "Discontinued", "Partial"])
        v += 1
        item = dict(blank_vendor, id=f"V-{v - 1:04d}", opened=x.picked, req=x.id, store=x.store, order=x.order, sku=f"{vendor[:3].upper()}{1000 + v}-Black-8",
                    style=f"{vendor[:3].upper()}{1000 + v}", vendor=vendor, contact=f"orders@{''.join(c for c in vendor.lower() if c.isalpha())}.com",
                    ticket=f"https://example.freshdesk.com/a/tickets/{70000 + v}", asked=x.picked, replied=x.picked + (3 + rnd.random() * 20) * H, answer=answer,
                    avail=x.picked + 12 * DAY if answer == "Back in stock on date" else None, buyer=x.picked + 24 * H if answer == "In stock" else None,
                    po="Y" if answer == "In stock" else "")
        if item["replied"] > now:
            item.update(replied=None, answer="No answer yet", buyer=None, po="", status="Open")
        vchecks.append(make(**item))

    defaults = SimpleNamespace(**DEFAULTS)
    runs: list[SimpleNamespace] = []
    blank_run = dict(time=None, routine="Hourly run", newreq=1, done=1, handed=0, viktor=0, exc=0, fixed=0, vend=0, errors="N", error_detail="", blocker="None", note="")
    step = 0.0
    while step < 72:
        when = now - step * H
        if warehouse_open(when, defaults):
            runs.append(make(**dict(blank_run, time=when)))
        step += 0.5
    if not runs:
        runs.append(make(**dict(blank_run, time=th(14), routine="End-of-day check")))

    if bad:
        last = requests[-1]
        nonlocal_n = [n]

        def mk(**values):
            nonlocal_n[0] += 1
            base = dict(vars(last))
            base.pop("row", None)
            base.update(id=f"R-{nonlocal_n[0]:06d}", slack=f"https://example.slack.com/archives/C01/p{1800000000 + nonlocal_n[0]}", order=str(order_no + nonlocal_n[0]), done=None,
                        status="In progress", assigned="", assignedat=None, lblprep="N", lbltold=None, lblprint="", cost=0, billed="", notify="N", notified=None,
                        approval="Not needed", needok="N", event=None, value=120 + (nonlocal_n[0] * 37) % 300, donewhat="", store="TDO Retail")
            base.update(values)
            item = make(**base)
            requests.append(item)
            return item

        mk(received=th(2.5), picked=None, status="New", rtype="Upgrade shipping", details="Yes, upgrade to overnight", by="Aiza")
        mk(received=th(30), picked=th(29.5), rtype="Change address", details="New address, customer emailed twice", status="In progress", updated=th(29))
        mk(received=th(7), picked=th(6.8), rtype="Cancel order", details="Cancel before it ships", status="Waiting on approval", needok="Y", approval="Waiting", updated=th(6.7), value=340)
        mk(received=th(8), picked=th(7.9), rtype="Wrong size / swap item", details="Swap size 6 for 4; size 4 is on rack B12", status="Waiting on person", assigned="Manu", assignedat=th(7.5))
        mk(received=th(9), picked=th(8.9), rtype="Upgrade shipping", status="Done", done=th(8), lblprep="Y", lbltold=th(8.2), lblprint="N", cost=42, billed="", notify="Y",
           notified=None, details="Upgrade to 2nd Day Air", donewhat="Changed to UPS 2nd Day Air, label ready")
        mk(received=th(5), picked=th(4.9), rtype="Remove item", value=720, status="Done", done=th(4), approval="Not needed", details="Remove the jacket from the order")
        mk(received=th(3), picked=th(2.9), rtype="Rush / event date", details="Wedding Saturday", event=now + 3 * DAY, status="Waiting on person", assigned="Shy C",
           assignedat=th(2.8), lblprep="Y", lbltold=None)
        twin = dict(vars(requests[-1]))
        twin.pop("row", None)
        twin.update(id=f"R-{nonlocal_n[0] + 1:06d}", details="(logged twice)")
        requests.append(make(**twin))

        def add_exception(etype, **values):
            nonlocal e
            item = dict(blank_exc, key=f"{etype.split(' ')[0].upper()}-X-{250000 + e}", found=th(5), etype=etype, order=str(250000 + e),
                        orderdate=td(3), shipby=td(1), details=etype, status="Open", updated=th(1), fixed=None, how="")
            item.update(values)
            exceptions.append(make(**item))
            e += 1

        add_exception("Not shipped on time", details="Ordered Monday, should have shipped yesterday, still awaiting shipment")
        add_exception("Not shipped on time", details="In yesterday's batch but no label created")
        add_exception("Marketplace ship-by at risk", store="Amazon", details="Amazon ship-by today 5 PM, still unshipped")
        add_exception("On hold too long", details="On hold 5 days: 'waiting on customer color'")
        add_exception("Label not scanned", details="Label created 3 business days ago, no UPS scan", tracking="1Z999AA10123456784")
        add_exception("Address problem", details="Apartment number missing; UPS address validation failed")
        vchecks.append(make(**dict(blank_vendor, id=f"V-{v:04d}", opened=td(4), order="244999", sku="JVN44655-Blush-16", style="JVN44655", vendor="Jovani",
                                   contact="orders@jovani.com", asked=td(4), fus=2, lastfu=td(1.5), answer="No answer yet", status="Open")))
        vchecks.append(make(**dict(blank_vendor, id=f"V-{v + 1:04d}", opened=td(3), order="244998", sku="MQ1093-Navy-10", style="MQ1093", vendor="Mac Duggal",
                                   contact="rep@macduggal.com", asked=td(3), replied=td(2), answer="In stock", buyer=td(2), status="Open")))
        vchecks.append(make(**dict(blank_vendor, id=f"V-{v + 2:04d}", opened=th(6), store="eBay", order="244997", sku="NX-E1012-Red-4", style="NX-E1012", vendor="Nox Anabel",
                                   contact="info@noxanabel.com", csource="New - needs OK", status="Open")))
        for run in runs:
            run.time = run.time - 3 * H
        runs[0].errors, runs[0].error_detail = "Y", "ShipStation API timeout"
        if len(runs) > 1:
            runs[1].errors, runs[1].error_detail = "Y", "ShipStation API timeout"

    vendors = [make(vendor=name, email=f"orders@{''.join(c for c in name.lower() if c.isalpha())}.com", rep=pick(["Dana", "Lee", "Priya", ""]), site="", how="Email the rep",
                    reply_hours=pick([4, 8, 24]), last_asked=th(rnd.random() * 200), confirmed="Aiza", dropship=pick(["Y", "N", "N"]), notes="")
               for name in ["Jovani", "Mac Duggal", "Terani Couture", "Ladivine", "Juliet", "Alexander by Daymor"]]
    return SimpleNamespace(now=now, requests=requests, exceptions=exceptions, vchecks=vchecks, vendors=vendors, runs=runs, ignore=[], settings=defaults, text_dates=[])


EXAMPLE_NOTE = "Example data: these are made-up rows to show how the page looks, not your sheet."


def example(scenario: str = "problems") -> dict:
    page = build(example_data(scenario))
    page["warning"] = EXAMPLE_NOTE
    return page


def example_tab(key: str, scenario: str = "problems") -> dict:
    page = build_tab(example_data(scenario), key)
    page["warning"] = EXAMPLE_NOTE
    return page


# ---------------------------------------------------------------- one page per tab of the sheet (the page's sub-tabs)

def _cell(value) -> str:
    if value is None or value == "":
        return ""
    if isinstance(value, datetime):
        return pt_time(value)
    if isinstance(value, float):
        return number_text(value)
    return str(value)


# tab -> (sub-tab title, the column the board is grouped by, group order, tone per group)
TAB_VIEWS = {
    "requests": ("Requests", "status", [*OPEN_STATUSES, "Done", "Can't do"]),
    "exceptions": ("Exceptions", "status", ["Open", "Fixed"]),
    "vchecks": ("Vendor Checks", "status", ["Open", "Closed"]),
    "vendors": ("Vendors", "kind", ["Dropships for us", "Doesn't dropship", "Not set"]),
    "runs": ("Run Log", "kind", ["Errors", "Blocked", "Clean"]),
    "ignore": ("Ignore List", "kind", ["Active", "Inactive"]),
}
TAB_PAGE_KINDS = {key: f"order_shipping_{key}" for key in TAB_VIEWS}
_GOOD = ("Done", "Fixed", "Closed", "Clean", "Active", "Dropships for us")
_BAD = ("Open", "Errors")
_INFO = ("New", "In progress")


def _tone(group: str) -> str:
    return "good" if group in _GOOD else "bad" if group in _BAD else "info" if group in _INFO else "warn" if group.startswith("Waiting") or group == "Blocked" else "muted"


def build_tab(d: SimpleNamespace, key: str, sheet_id: str = "", options: dict[str, list[str]] | None = None) -> dict:
    """The rows of one tab as a board grouped by its status, with every column of the sheet in each card and in the Sheet view."""
    title, group_field, order = TAB_VIEWS[key]
    spec, rows, now, S = TABS[key], getattr(d, key), d.now, d.settings
    headers, names = list(spec.columns), list(spec.columns.values())
    short = lambda store: STORE_SHORT.get(store, store)

    def group_of(x) -> str:
        if key == "runs":
            return "Errors" if x.errors == "Y" else "Blocked" if x.blocker and x.blocker != "None" else "Clean"
        if key == "ignore":
            return "Active" if x.active == "Y" else "Inactive"
        if key == "vendors":
            return "Dropships for us" if x.dropship == "Y" else "Doesn't dropship" if x.dropship == "N" else "Not set"
        return x.status or "No status"

    titles = {"requests": lambda x: f"{short(x.store)} #{x.order}", "exceptions": lambda x: f"{short(x.store)} #{x.order}",
              "vchecks": lambda x: f"{x.vendor}: {x.style or x.sku}", "vendors": lambda x: x.vendor, "runs": lambda x: pt_time(x.time), "ignore": lambda x: f"{x.type}: {x.value}"}
    whats = {"requests": lambda x: f"{x.rtype}: {x.details}", "exceptions": lambda x: f"{x.etype}: {x.details}",
             "vchecks": lambda x: x.answer or "No answer yet", "vendors": lambda x: x.how or x.email or x.site,
             "runs": lambda x: x.error_detail or (x.blocker if x.blocker not in ("", "None") else x.routine), "ignore": lambda x: x.reason}
    whens = {"requests": lambda x: x.received, "exceptions": lambda x: x.found, "vchecks": lambda x: x.opened, "vendors": lambda x: x.last_asked, "runs": lambda x: x.time,
             "ignore": lambda x: x.added}
    kinds = {"requests": lambda x: x.rtype, "exceptions": lambda x: x.etype, "vchecks": lambda x: "Vendor check", "vendors": lambda x: "Vendor", "runs": lambda x: x.routine,
             "ignore": lambda x: x.type}
    row_title, row_what, row_when, row_kind = titles[key], whats[key], whens[key], kinds[key]

    def row_owner(x) -> str:
        return getattr(x, "assigned", "") if key in ("requests", "exceptions") else ""

    def row_store(x) -> str:
        return short(getattr(x, "store", "")) if key in ("requests", "exceptions", "vchecks") else ""

    def level_of(x, group) -> str:
        if key == "exceptions":
            return "RED" if group == "Open" and x.etype in RED_EXC else "YELLOW" if group == "Open" else "OK"
        if key == "requests":
            return "YELLOW" if group in OPEN_STATUSES and older_than(x.received, S.done_hours) else "OK"
        if key == "vchecks":
            return "YELLOW" if group == "Open" and not x.replied and older_than(x.asked, S.vendor_hours * (S.vendor_followups + 1)) else "OK"
        if key == "runs":
            return "RED" if group == "Errors" else "YELLOW" if group == "Blocked" else "OK"
        return "OK"

    def older_than(when, limit) -> bool:
        return bool(when) and (now - when).total_seconds() / 3600 > limit

    options = options or {}
    if group_field == "status" and options.get("Status"):
        order = list(options["Status"])  # the sheet's own Status dropdown decides the columns
    groups = [*order, *sorted({group_of(x) for x in rows} - set(order))]
    cards: dict[str, list] = {name: [] for name in groups}
    for x in rows:
        group = group_of(x)
        level = level_of(x, group)
        fields = [field(header, _cell(getattr(x, name, ""))) for header, name in zip(headers, names) if _cell(getattr(x, name, ""))]
        sheet = sheet_url(sheet_id, key, x.row)
        item = card(f"{key}:{x.row}", level, row_title(x), short_ago(row_when(x), now, "—"), row_what(x), key=(key, getattr(x, spec.key)),
                    tag_text=row_owner(x), tags=[tag(row_kind(x)), tag(group, _tone(group))],
                    detail_=detail(row_title(x), f"{title} · row {x.row}", status=level, fields=fields, link=link("Open in sheet", sheet) if sheet else None))
        item["cells"] = [_cell(getattr(x, name, "")) for name in names]
        item["facets"] = {"Store": row_store(x), "Type": row_kind(x), "Owner": row_owner(x)}
        cards[group].append((row_when(x) or EPOCH, item))
    group_header = {"requests": "Status", "exceptions": "Status", "vchecks": "Status", "vendors": "Dropships for us (Y/N)", "runs": "Errors (Y/N) / Blocker", "ignore": "Active (Y/N)"}[key]
    columns = [column(f"g{index}", name, f"{group_header}: {name}", "Nothing here", _tone(name),
                      [item for _, item in sorted(cards[name], key=lambda pair: pair[0], reverse=True)]) for index, name in enumerate(groups)]
    nums = [(count_text(len(rows)), "rows")] + [(count_text(len(cards[name])), name) for name in groups if cards[name]][:5]
    page = build_model(TAB_PAGE_KINDS[key], title, d, [], ok_title=f"{len(rows)} rows", ok_text=f"Every row of the {title} tab in the sheet.",
                       nums=nums, bots=[], columns=columns, footer_summary="", footer=[])
    page["sheet_heads"] = headers
    page["sheet_options"] = {header: values for header, values in options.items() if values}
    return page


def sheet_url(sheet_id: str, key: str, row: int) -> str:
    gid = GID.get(key)
    return f"https://docs.google.com/spreadsheets/d/{sheet_id}/edit#gid={gid}&range=A{row}" if sheet_id and gid else ""


def make_tab_loader(key: str):
    def load_tab(sheet_id: str) -> dict:
        return build_tab(read_tracker(sheet_id, TABS, SETTINGS_RANGE, SETTINGS_ORDER, DEFAULTS), key, sheet_id, dropdown_options(sheet_id, key))
    return load_tab


# ---------------------------------------------------------------- writing back to the sheet (the tab pages' editable Sheet view)

def _column_letter(index: int) -> str:
    letters = ""
    index += 1
    while index:
        index, remainder = divmod(index - 1, 26)
        letters = chr(65 + remainder) + letters
    return letters


def _header_row(sheet_id: str, key: str) -> list[str]:
    rows = sheets.read_sheet(sheet_id, f"'{TABS[key].sheet}'!1:1", value_render_option="UNFORMATTED_VALUE")
    return [str(cell).strip() for cell in (rows[0] if rows else [])]


# column title -> the column of the sheet's Lists tab that holds its dropdown choices
LIST_COLUMNS = {
    "requests": {"Source": "Source", "Store / channel": "Store", "Request type": "Request type", "Status": "Status", "Approval": "Approval",
                 "Approved by": "Person", "Waiting on": "Person", "Customer billed": "Billed", "Dropship (Y/N)": "Y/N", "Needs approval (Y/N)": "Y/N",
                 "Label prepared (Y/N)": "Y/N", "Label printed (Y/N)": "Y/N", "Customer to be told (Y/N)": "Y/N"},
    "exceptions": {"Problem": "Exception type", "Store / channel": "Store", "Status": "Exception status", "Waiting on": "Person"},
    "vchecks": {"Store / channel": "Store", "Contact from": "Contact source", "Contact OK'd (Y/N)": "Y/N", "Vendor answer": "Vendor answer",
                "Order placed with vendor (Y/N)": "Y/N", "Status": "Vendor status"},
    "vendors": {"Dropships for us (Y/N)": "Y/N"},
    "runs": {"Routine": "Routine", "Errors (Y/N)": "Y/N", "Blocker": "Blocker"},
    "ignore": {"Type": "Ignore type", "Active (Y/N)": "Y/N"},
}


def dropdown_options(sheet_id: str, key: str) -> dict[str, list[str]]:
    """The sheet's own dropdown choices per column title, read from its Lists tab (they also decide the board's columns).
    Best effort: a read that fails gives none and the page falls back to the usual columns."""
    try:
        rows = sheets.read_sheet(sheet_id, "'Lists'!A1:Z300", value_render_option="UNFORMATTED_VALUE")
        if not rows:
            return {}
        heads = [str(cell).strip() for cell in rows[0]]
        lists = {head: [str(row[index]).strip() for row in rows[1:] if index < len(row) and str(row[index]).strip()] for index, head in enumerate(heads) if head}
        return {header: lists[list_name] for header, list_name in LIST_COLUMNS[key].items() if lists.get(list_name)}
    except Exception as exc:  # the page still works without the lists
        print(f"[OrderShipping] dropdown lists for {key} unavailable: {exc}")
        return {}


def edit_cell(sheet_id: str, key: str, row: int, header: str, value: str, expected_key: str = "") -> None:
    """Write one cell of a row. Refuses a row that moved (its ID is not the one the person was looking at) and unknown columns."""
    spec = TABS[key]
    if header not in spec.columns:
        raise ValueError("That column is not part of this tab.")
    if row < 2:
        raise ValueError("The header row can't be edited.")
    headers = _header_row(sheet_id, key)
    if header not in headers:
        raise ValueError(f"The sheet has no column called “{header}”.")
    if expected_key:
        key_header = next(iter(spec.columns))
        key_index = headers.index(key_header) if key_header in headers else 0
        cell = f"'{spec.sheet}'!{_column_letter(key_index)}{row}"
        current = sheets.read_sheet(sheet_id, cell, value_render_option="UNFORMATTED_VALUE")
        current_key = str(current[0][0]).strip() if current and current[0] else ""
        if current_key != expected_key:
            raise ValueError("That row changed in the sheet since the page loaded. Refresh and try again.")
    field_name = spec.columns[header]
    text = value.strip()
    if field_name in spec.numbers:
        try:
            new_value: str | float = float(text.replace(",", "").replace("$", "")) if text else ""
        except ValueError as exc:
            raise ValueError(f"“{header}” needs a number.") from exc
    else:
        new_value = text
    # Dates are typed (so the sheet's formulas see real dates); everything else is stored as typed, never as a formula.
    option = "USER_ENTERED" if field_name in spec.dates else "RAW"
    sheets.write_sheet(sheet_id, f"'{spec.sheet}'!{_column_letter(headers.index(header))}{row}", [[new_value]], value_input_option=option)


def new_row_values(sheet_id: str, key: str, who: str) -> dict[str, str]:
    """What a new row starts with: its ID, the time, and the usual starting status."""
    spec = TABS[key]
    now_text = datetime.now(PT).strftime("%Y-%m-%d %H:%M")
    ids = [str(row[0]) for row in sheets.read_sheet(sheet_id, f"'{spec.sheet}'!A2:A", value_render_option="UNFORMATTED_VALUE") if row]

    def next_id(prefix: str, width: int) -> str:
        used = [int(match.group(1)) for value in ids if (match := re.fullmatch(rf"{re.escape(prefix)}(\d+)", value.strip()))]
        return f"{prefix}{(max(used) + 1 if used else 1):0{width}d}"

    def next_name(base: str) -> str:
        taken = {value.strip().lower() for value in ids}
        return base if base.lower() not in taken else next(f"{base} {n}" for n in range(2, 1000) if f"{base} {n}".lower() not in taken)

    return {
        "requests": {"Request ID": next_id("R-", 6), "Received (PT)": now_text, "Source": "Dashboard", "Requested by": who, "Status": "New", "Last updated (PT)": now_text},
        "exceptions": {"Exception key": f"MANUAL-{datetime.now(PT):%Y%m%d%H%M}", "Found (PT)": now_text, "Status": "Open", "Last checked (PT)": now_text},
        "vchecks": {"Check ID": next_id("V-", 4), "Opened (PT)": now_text, "Status": "Open"},
        "vendors": {"Vendor": next_name("New vendor"), "Dropships for us (Y/N)": "N"},
        "runs": {"Run time (PT)": now_text, "Routine": "Manual entry", "Errors (Y/N)": "N", "Blocker": "None"},
        "ignore": {"Type": "Health check", "Added by": who, "Added (PT)": now_text, "Active (Y/N)": "Y"},
    }[key]


def add_row(sheet_id: str, key: str, who: str, typed: dict[str, str] | None = None) -> int:
    """Append a new row (with its ID, time and starting status, then whatever was typed over them) and return its row number in the sheet."""
    spec = TABS[key]
    headers = _header_row(sheet_id, key)
    if not headers:
        raise ValueError(f"The {spec.sheet} tab has no header row.")
    values = new_row_values(sheet_id, key, who)
    for header, text in (typed or {}).items():
        if header in spec.columns and str(text).strip():
            # A value is stored as typed; one that starts with = would be run as a formula, so it is kept as plain text.
            values[header] = ("'" + str(text).strip()) if str(text).strip().startswith(("=", "@")) else str(text).strip()
    result = sheets.append_sheet_rows(sheet_id, f"'{spec.sheet}'!A1", [[values.get(header, "") for header in headers]], value_input_option="USER_ENTERED")
    updated = str((result or {}).get("updates", {}).get("updatedRange", ""))
    match = re.search(r"(\d+)(?::[A-Z]+(\d+))?$", updated)
    return int(match.group(1)) if match else 0
