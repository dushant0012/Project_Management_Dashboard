"""Out of Stock Health: the out-of-stock bot's tracker (Grok Out of Stock sheet).

Rules, check names and Settings thresholds come from the owner's page
(Desktop/tdo-work/claude code/Out of Stock Dashboard): the same 22 checks as the
sheet's Dashboard tab, so an Ignore List 'Health check' row snoozes a check in
both places. "Open" means Closed (Y/N) is not Y.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from datetime import timedelta
from types import SimpleNamespace

from .common import (NEVER, TabSpec, active_ignores, ago, build_model, card, check, column, count_text, detail, field,
                     hours_since, latest, link, pt_date, pt_midnight, pt_time, read_tracker, short_ago, system_cards,
                     tag, text_date_check, when_text)
from .inventory import IGNORE

TITLE = "Out of Stock Health"
TABS = {
    "items": TabSpec("OOS Items", "id", {
        "OOS ID": "id", "Logged (PT)": "logged", "Posted by": "posted_by", "Slack post link": "slack",
        "Store / channel": "store", "Order #": "order", "Order date": "order_date", "SKU": "sku", "Product": "product",
        "Style #": "style", "Vendor": "vendor", "Color": "color", "Size": "size", "Qty": "qty", "Item price ($)": "price",
        "Dropship (Y/N)": "dropship", "Found by": "found_by", "Variant zeroed (Y/N)": "zeroed", "Zeroed (PT)": "zeroed_at",
        "Freshdesk ticket #": "ticket", "Ticket link": "ticket_link", "Out-of-stock email sent (PT)": "contacted",
        "Text sent (Y/N)": "texted", "Alternatives offered": "alternatives", "Follow-ups sent (0-3)": "followups",
        "Last contact (PT)": "last_contact", "Next action due (PT)": "next_due", "Customer replied (PT)": "replied",
        "Event date": "event", "Expedite requested (Y/N)": "expedite", "Minerva notified (PT)": "minerva",
        "Customer choice": "choice", "Outcome": "outcome", "Replacement SKU": "new_sku",
        "Replacement / exchange order #": "new_order", "Price difference ($)": "diff", "Difference status": "diff_status",
        "Refund amount ($)": "refund", "Refund approved by": "approved_by", "Refund status": "refund_status",
        "Refund submitted (PT)": "submitted", "Refund processed (PT)": "processed", "Stage": "stage",
        "Closed (Y/N)": "closed", "Last updated (PT)": "updated", "Notes": "notes"},
        dates=("logged", "order_date", "zeroed_at", "contacted", "last_contact", "next_due", "replied", "event", "minerva",
               "submitted", "processed", "updated"),
        numbers=("qty", "price", "followups", "diff", "refund")),
    "runs": TabSpec("Run Log", "time", {
        "Run time (PT)": "time", "Routine": "routine", "New items picked up": "picked", "Emails sent": "emails",
        "Texts sent": "texts", "Follow-ups sent": "followups", "Replies handled": "replies",
        "Refunds processed": "refunds", "Errors (Y/N)": "errors", "Error detail": "error_detail", "Blocker": "blocker",
        "Note": "note"}, dates=("time",), numbers=("picked", "emails", "texts", "followups", "replies", "refunds")),
    "issues": TabSpec("Issues", "id", {
        "Problem ID": "id", "Opened (PT)": "opened", "Severity": "severity", "Problem type": "type",
        "OOS ID / order": "ref", "What's wrong": "what", "Items involved": "involved", "Suggested fix": "fix",
        "Owner": "owner", "Status": "status", "Closed (PT)": "closed_at", "Resolution": "resolution"},
        dates=("opened", "closed_at")),
    "ignore": IGNORE,
}
SETTINGS_RANGE = "B5:B22"
SETTINGS_ORDER = ["bot_hours", "contact_hours", "followup_days", "max_followups", "cancel_days", "grace_hours",
                  "zero_hours", "approve_hours", "refund_days", "replace_days", "reply_days", "diff_days", "event_days",
                  "restock_days", "sku_count", "sku_days", "err_count", "blockers"]
DEFAULTS = {"bot_hours": 12, "contact_hours": 24, "followup_days": 2, "max_followups": 3, "cancel_days": 2,
            "grace_hours": 12, "zero_hours": 4, "approve_hours": 24, "refund_days": 2, "replace_days": 2,
            "reply_days": 1, "diff_days": 3, "event_days": 7, "restock_days": 14, "sku_count": 3, "sku_days": 30,
            "err_count": 2, "blockers": 3}


def load(sheet_id: str) -> dict:
    return build(read_tracker(sheet_id, TABS, SETTINGS_RANGE, SETTINGS_ORDER, DEFAULTS))


def money_text(value) -> str:
    return f"${value:,.2f}" if value not in (None, "") else "—"


def build(d: SimpleNamespace) -> dict:
    S, now = d.settings, d.now
    hours = lambda when: hours_since(when, now)
    days = lambda when: hours(when) / 24
    older_h = lambda when, limit: bool(when) and hours(when) > limit  # a blank date never counts, like the sheet
    older_d = lambda when, limit: bool(when) and days(when) > limit
    today = pt_midnight(now)
    ignored = {row.value for row in active_ignores(d) if row.type.lower().startswith("oos")}
    items = [x for x in d.items if x.id not in ignored]
    is_open = lambda x: x.closed != "Y"
    open_items = [x for x in items if is_open(x)]
    refunded = lambda x: x.outcome.startswith("Refunded")

    recent_sku = [x for x in items if x.sku and x.logged and days(x.logged) <= S.sku_days]
    sku_counts = Counter(x.sku for x in recent_sku)
    order_sku = Counter((x.order, x.sku) for x in items if x.order and x.sku)
    sets = {
        "not_contacted": [x for x in open_items if not x.contacted and older_h(x.logged, S.contact_hours)],
        "not_zeroed": [x for x in open_items if x.zeroed != "Y" and older_h(x.logged, S.zero_hours)],
        "fu_overdue": [x for x in open_items if not x.replied and x.next_due and older_h(x.next_due, S.grace_hours)],
        "no_answer": [x for x in open_items if not x.replied and (x.followups or 0) >= S.max_followups
                      and older_d(x.last_contact, S.cancel_days)],
        "refund_owed": [x for x in items if refunded(x) and x.refund_status in ("", "Not needed")],
        "refund_stuck": [x for x in items if (x.refund_status == "Approved" and older_d(x.updated, S.refund_days))
                         or (x.refund_status == "Submitted" and older_d(x.submitted, S.refund_days))],
        "swap_no_order": [x for x in open_items if x.choice.startswith("Swap") and not x.new_order
                          and older_d(x.replied, S.replace_days)],
        "event": [x for x in open_items if x.event and today <= x.event <= today + timedelta(days=S.event_days)],
        "approve": [x for x in open_items if x.refund_status == "Waiting on approval" and older_h(x.updated, S.approve_hours)],
        "replied_idle": [x for x in open_items if x.stage == "Customer replied" and older_d(x.replied, S.reply_days)],
        "diff": [x for x in open_items if x.diff_status == "Invoice sent" and older_d(x.updated, S.diff_days)],
        "expedite": [x for x in open_items if x.expedite == "Y" and not x.minerva],
        "restock": [x for x in open_items if x.outcome == "Waiting for restock" and older_d(x.logged, S.restock_days)],
        "same_sku": [x for x in recent_sku if sku_counts[x.sku] >= S.sku_count],
        "dupes": [x for x in items if x.order and x.sku and order_sku[(x.order, x.sku)] > 1],
        "missing": [x for x in items if not (x.store and x.order and x.sku and x.logged)],
    }

    item_rows = lambda xs: [field(f"#{x.order} · {x.sku}" if x.order else x.sku or x.id,
                                  " · ".join(part for part in (x.stage, x.vendor, x.notes) if part), url=x.ticket_link)
                            for x in xs]
    run_rows = lambda runs: [field(pt_time(r.time), f"{r.routine}: {r.error_detail or r.blocker}") for r in runs]
    issue_rows = lambda issues: [field(f"{i.id} · {i.owner}", i.what, note=i.fix) for i in issues]
    C = lambda *args, **kwargs: check(d, *args, **kwargs)

    def X(check_id, name, level, todo, kind="system"):
        found = sets[check_id]
        return C(check_id, name, level, len(found), 1, ">=", todo, rows=item_rows(found), kind=kind)

    last_run = latest(r.time for r in d.runs)
    last_logged = latest(x.logged for x in items)
    error_runs = [r for r in d.runs if r.errors == "Y" and hours(r.time) <= 24]
    blockers = [r for r in d.runs if hours(r.time) <= 24 and r.blocker and r.blocker != "None"]
    red_issues = [i for i in d.issues if i.severity == "Red" and i.status == "Open"]
    yellow_issues = [i for i in d.issues if i.severity == "Yellow" and i.status == "Open"]
    checks = [
        C("bot", "Out-of-stock bot hasn't run (hours since last run)", "RED", hours(last_run) if last_run else NEVER,
          S.bot_hours, ">", "Check the Grok out-of-stock routine.", unit="h", kind="system"),
        X("not_contacted", "Customers not contacted yet", "RED", "Logged over a day ago, no out-of-stock email."),
        X("not_zeroed", "Variants not zeroed", "RED", "Others can still buy these. Ask Viktor to zero them."),
        X("fu_overdue", "Follow-ups overdue", "RED", "Next follow-up / cancellation date passed.", "card"),
        X("no_answer", "No answer after the last follow-up, not cancelled yet", "RED",
          "Cancel + refund (policy: no response).", "card"),
        X("refund_owed", "Refund outcome but no refund recorded", "RED", "A customer is owed money."),
        X("refund_stuck", "Refunds approved / submitted but not processed", "RED", "Check Shopify / the processor. Never resubmit."),
        X("swap_no_order", "Swap chosen but no replacement order", "RED", "Place the replacement order.", "card"),
        X("event", "Event date coming up, still unresolved", "RED", "Call the customer and rush it.", "card"),
        C("errors", "Bot runs with errors (last 24 hours)", "RED", len(error_runs), S.err_count, ">=",
          "Read Run Log error detail.", rows=run_rows(error_runs), kind="system"),
        C("red_issues", "Red problems open on Issues tab", "RED", len(red_issues), 1, ">=", "See the Issues tab.",
          rows=issue_rows(red_issues), kind="system"),
        X("approve", "Refunds waiting on a human's OK", "YELLOW", "Approve or deny.", "card"),
        X("replied_idle", "Customer replied, nothing done yet", "YELLOW", "Act on their choice."),
        X("diff", "Price difference not settled", "YELLOW", "Customer hasn't paid the difference."),
        X("expedite", "Expedite requested, Minerva not told", "YELLOW", "Slack Minerva to rush it."),
        X("restock", "Waiting for restock too long", "YELLOW", "Check the vendor date or offer alternatives again."),
        X("same_sku", "Same SKU out of stock again and again", "YELLOW",
          "Inventory count is probably wrong. Recount / fix the feed."),
        X("dupes", "Duplicate rows (same order + SKU)", "YELLOW", "Viktor logged it twice. Merge into one row."),
        X("missing", "Rows missing basics (store, order, SKU or date)", "YELLOW", "Viktor must fill every purple column."),
        C("blockers", "Tool blockers (last 24 hours)", "YELLOW", len(blockers), S.blockers, ">=", "Run Log Blocker column.",
          rows=run_rows(blockers), kind="system"),
        C("yel_issues", "Yellow problems open on Issues tab", "YELLOW", len(yellow_issues), 1, ">=", "See the Issues tab.",
          rows=issue_rows(yellow_issues), kind="system"),
        text_date_check(d),
    ]

    # ---- the board ----
    def item_detail(x, level):
        flags = [c["name"] for c in checks if c["id"] in sets and x in sets[c["id"]]]
        return detail(f"#{x.order} · {x.sku}" if x.order else x.id, " · ".join(part for part in (x.store, x.stage) if part),
                      status=level, fields=[
            field("Item", " · ".join(part for part in (x.product or x.style, x.vendor, f"{x.color} / {x.size}".strip(" /"),
                                                      f"qty {count_text(x.qty or 1)}", money_text(x.price) if x.price else "",
                                                      "dropship" if x.dropship == "Y" else "") if part)),
            field("Logged", f"{when_text(x.logged, now)} by {x.posted_by or '—'} · found by {x.found_by or '—'}"),
            field("Variant zeroed", f"Yes {ago(x.zeroed_at, now, '')}".strip() if x.zeroed == "Y" else "No"),
            field("Contacted", f"{pt_time(x.contacted)} · {'email + text' if x.texted == 'Y' else 'email'}" if x.contacted else "Not yet"),
            field("Follow-ups", f"{count_text(x.followups or 0)} of {count_text(S.max_followups)}"
                                + (f" · next {ago(x.next_due, now)}" if x.next_due else "")),
            field("Customer", f"replied {ago(x.replied, now)} · {x.choice}" if x.replied else "No answer yet"),
            field("Outcome", " · ".join(part for part in (x.outcome, f"new order #{x.new_order}" if x.new_order else "",
                                                         f"difference {money_text(x.diff)} ({x.diff_status})" if x.diff else "") if part)),
            field("Refund", " · ".join(part for part in (money_text(x.refund) if x.refund else "", x.refund_status,
                                                        f"approved by {x.approved_by}" if x.approved_by else "") if part)),
            field("Event / rush", " · ".join(part for part in (f"event {pt_date(x.event)}" if x.event else "No event",
                                                              ("expedite requested, " + ("Minerva told" if x.minerva else "Minerva not told"))
                                                              if x.expedite == "Y" else "") if part)),
            field("Alternatives offered", x.alternatives),
            field("Slack post", "Open the post" if x.slack else "", url=x.slack),
            field("Flags", " · ".join(flags)),
            field("Notes", x.notes),
        ], link=link("Open Freshdesk ticket", x.ticket_link))

    def item_card(x, prefix, level, age, what, extra=()):
        store = "TDO" if x.store == "TDO Retail" else x.store
        return card(f"{prefix}:{x.row}", level, f"#{x.order} · {x.sku}" if x.order else x.id, age, what, key=("oos", x.id), tag_text=store,
                    tags=[tag(x.vendor), tag(money_text(x.price)) if x.price else None, *extra],
                    detail_=item_detail(x, level))

    rank = {"RED": 0, "YELLOW": 1, "OK": 2}
    by_level = lambda cards: sorted(cards, key=lambda c: rank[c["level"]])

    need_you = [x for x in open_items if x.refund_status == "Waiting on approval" or x in sets["event"]]
    need_rows = {x.row for x in need_you}
    you_cards = [
        item_card(x, "needs_you", "RED" if older_h(x.updated, S.approve_hours) else "YELLOW", short_ago(x.updated, now, "—"),
                  f"Approve refund of {money_text(x.refund or x.price)}", [tag("event soon", "bad") if x in sets["event"] else None])
        if x.refund_status == "Waiting on approval" else
        item_card(x, "needs_you", "RED", f"event {pt_date(x.event)}", f"Event coming up: {x.stage or 'open'}",
                  [tag("expedite", "warn") if x.expedite == "Y" else None])
        for x in need_you]

    def waiting_card(x):
        level = "RED" if x in sets["no_answer"] or x in sets["fu_overdue"] else "YELLOW" if (x.followups or 0) >= S.max_followups else "OK"
        what = ("No answer after the last follow-up: cancel + refund" if x in sets["no_answer"]
                else f"{'Follow-up ' + count_text(x.followups) if x.followups else 'Contacted'} · next {ago(x.next_due, now, '—')}")
        return item_card(x, "waiting", level, short_ago(x.contacted, now, "—"), what)

    def progress_card(x):
        red = x in sets["swap_no_order"] or x in sets["refund_stuck"] or x in sets["refund_owed"]
        yellow = any(x in sets[key] for key in ("replied_idle", "diff", "restock", "expedite"))
        what = ("Marked refunded, but no refund recorded" if x in sets["refund_owed"]
                else "Swap chosen, no replacement order yet" if x in sets["swap_no_order"]
                else f"Refund submitted {short_ago(x.submitted, now, '—')} ago" if x.refund_status == "Submitted"
                else "Waiting for restock" if x.outcome == "Waiting for restock"
                else f"Replied: {x.choice}" if x.stage == "Customer replied" else x.stage or "In progress")
        return item_card(x, "progress", "RED" if red else "YELLOW" if yellow else "OK", short_ago(x.replied or x.updated, now, "—"), what)

    waiting = [waiting_card(x) for x in open_items if not x.replied and x.contacted and x.row not in need_rows]
    progress = [progress_card(x) for x in open_items if x.replied and x.row not in need_rows]
    progress += [progress_card(x) for x in items if not is_open(x) and x in sets["refund_owed"]]
    columns = [
        column("needs_you", "Needs you", "Refund approvals and event dates", "Nothing waiting on you", "bad", by_level(you_cards)),
        column("waiting", "Waiting on customer", f"{len(waiting)} contacted, no reply yet · problems first", "Nobody waiting",
               "warn", by_level(waiting)),
        column("system", "Fix the system", "Contact, zeroing, refunds, Viktor data", "Bots and refunds running cleanly",
               "info", system_cards(checks)),
        column("progress", "In progress", f"{len(progress)} swaps, restocks and refunds under way", "Nothing in progress",
               "neutral", by_level(progress)),
    ]

    # ---- numbers, bot line and the last-30-days footer (same as the sheet's sections) ----
    last30 = [x for x in items if x.logged and days(x.logged) <= 30]
    saved = sum(x.price or 0 for x in last30 if x.outcome == "Replaced")
    refunded_30 = sum(x.refund or 0 for x in last30 if refunded(x))
    same_day = [x for x in last30 if x.contacted and x.contacted.astimezone(today.tzinfo).date() == x.logged.astimezone(today.tzinfo).date()]
    nums = [
        (count_text(len(open_items)), "open items"),
        (count_text(len(need_you)), "need you"),
        (count_text(sum(1 for x in items if x.logged and x.logged >= today)), "new today"),
        (f"{round(100 * len(same_day) / len(last30)) if last30 else 0}%", "contacted same day"),
        (money_text(saved), "saved by swaps (30d)"),
        (money_text(refunded_30), "refunded (30d)"),
    ]
    bots = [
        (last_run is not None and hours(last_run) <= S.bot_hours,
         f"Out-of-stock bot {'ran ' + ago(last_run, now) if last_run else 'never logged'}"),
        (last_logged is not None, f"Viktor last logged an item {ago(last_logged, now)}"),
    ]
    vendors: dict[str, list] = defaultdict(list)
    for x in last30:
        vendors[x.vendor or "(blank)"].append(x)
    top_vendors = sorted(vendors.items(), key=lambda pair: -len(pair[1]))[:10]
    closed30 = Counter(x.outcome or "No outcome" for x in last30 if not is_open(x))
    return build_model(
        "oos", TITLE, d, checks, ok_title="You're good",
        ok_text="Every customer contacted, nothing stuck, refunds settled.",
        nums=nums, bots=bots, columns=columns,
        footer_summary=f"Top vendors, last 30 days · {sum(closed30.values())} closed",
        footer=[{"name": vendor, "status": f"{len(xs)} items · {sum(1 for x in xs if is_open(x))} open",
                 "tone": "warn" if len(xs) >= S.sku_count else "neutral"} for vendor, xs in top_vendors]
               + [{"name": outcome, "status": str(n), "tone": "good" if outcome == "Replaced" else "neutral"}
                  for outcome, n in closed30.most_common()],
    )
