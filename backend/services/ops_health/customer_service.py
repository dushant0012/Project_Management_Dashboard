"""Customer Service Health: the Freshdesk and Quo bots' tracker (Grok Customer Service sheet).

Port of computeHealth()/render() in the owner's cs-health-dashboard.html. Per the
owner's video the first column reads "Needs you (Manager)", so the page says
"manager" where the sheet's columns say Frank.
"""
from __future__ import annotations

from collections import Counter
from datetime import datetime, time, timedelta
from types import SimpleNamespace

from .common import (EPOCH, NEVER, PT, TabSpec, age_level, ago, build_model, card, check, column, count_text,
                     detail, field, hours_since, latest, link, number_text, pt_midnight, pt_time, read_tracker,
                     short_ago, system_cards, tag, text_date_check, when_text)

TITLE = "Customer Service Health"
TABS = {
    "cases": TabSpec("Cases", "id", {
        "Case ID": "id", "Link": "link", "Channel": "channel", "Brand / line": "brand",
        "Retail / Wholesale": "segment", "Order #": "order", "First received (PT)": "received",
        "Last customer message (PT)": "last_message", "First real reply (PT)": "first_reply",
        "Replied by": "replied_by", "Staff owner": "staff", "Issue type": "issue", "Style / SKU": "sku",
        "Current state": "state", "Customer waiting since (PT)": "waiting_since", "Needs Frank (Y/N)": "needs_manager",
        "Why Frank needed": "why_manager", "Sent to Frank (PT)": "sent_to_manager",
        "Frank decided (PT)": "manager_decided", "Action status": "action_status",
        "Action status changed (PT)": "action_changed", "Next follow-up (PT)": "next_followup",
        "Times customer contacted": "contacts", "Came back after resolved (Y/N)": "reopened",
        "Case closed (Y/N)": "closed", "Last updated (PT)": "updated", "Notes": "notes"},
        dates=("received", "last_message", "first_reply", "waiting_since", "sent_to_manager", "manager_decided",
               "action_changed", "next_followup", "updated"),
        numbers=("contacts",), blank_number=0),
    "runs": TabSpec("Run Log", "time", {
        "Run time (PT)": "time", "Bot": "bot", "Mode": "mode", "New items found": "found",
        "Replies sent": "replies", "Sent to Frank": "to_manager", "Closed as junk": "junk",
        "Marked read (Quo)": "read", "Marked done (Quo)": "done", "Errors (Y/N)": "errors",
        "Error detail": "error_detail", "Blocker": "blocker", "Note": "note"},
        dates=("time",), numbers=("found", "replies", "to_manager", "junk", "read", "done"), blank_number=0),
    "issues": TabSpec("Issues", "id", {
        "Problem ID": "id", "Opened (PT)": "opened", "Severity": "severity", "Problem type": "type",
        "What's wrong": "what", "Cases involved": "cases", "Suggested fix": "fix", "Owner": "owner",
        "Status": "status", "Closed (PT)": "closed", "Resolution": "resolution"}, dates=("opened", "closed")),
}
SETTINGS_RANGE = "B5:B17"
SETTINGS_ORDER = ["fd_hours", "quo_hours", "err_count", "err_window", "cust_wait", "appr_wait", "staff_wait",
                  "stuck_hours", "sku_count", "sku_days", "contacts", "reopen_days", "blockers"]
DEFAULTS = {"fd_hours": 2, "quo_hours": 1, "err_count": 3, "err_window": 6, "cust_wait": 24, "appr_wait": 24,
            "staff_wait": 24, "stuck_hours": 48, "sku_count": 3, "sku_days": 3, "contacts": 3, "reopen_days": 7,
            "blockers": 3}
BOTS = (("Freshdesk", "fd_hours"), ("Quo", "quo_hours"))
STAFF = "Left to staff"


def load(sheet_id: str) -> dict:
    return build(read_tracker(sheet_id, TABS, SETTINGS_RANGE, SETTINGS_ORDER, DEFAULTS))


def build(d: SimpleNamespace) -> dict:
    S, now = d.settings, d.now
    hours = lambda when: hours_since(when, now)
    open_cases = [c for c in d.cases if c.closed != "Y"]
    overdue = lambda c: bool(c.next_followup and c.next_followup < now)

    def silent_hours(bot):
        when = latest(r.time for r in d.runs if r.bot == bot)
        return hours(when) if when else NEVER

    # A case without a received date is outside every "last N days" window (the
    # page's JS counted it as received now; the sheet's formula and the guide don't).
    sku_recent = [c for c in d.cases if c.sku and c.issue != "Spam / junk" and c.received
                  and hours(c.received) <= S.sku_days * 24]
    sku_counts = Counter(c.sku for c in sku_recent)
    runs24 = [r for r in d.runs if hours(r.time) <= 24]
    error_runs = [r for r in d.runs if r.errors == "Y" and hours(r.time) <= S.err_window]
    blockers = [r for r in runs24 if r.blocker and r.blocker != "None"]

    def why(c):
        if c.sent_to_manager and not c.manager_decided:
            return f"Waiting on manager {short_ago(c.sent_to_manager, now, '—')}: {c.why_manager}"
        if c.action_status == "Submitted":
            return f"Action submitted {ago(c.action_changed, now, '—')}, not verified"
        if c.waiting_since:
            return f"Customer waiting {short_ago(c.waiting_since, now, '—')}" + (" (Sona only)" if c.replied_by == "Sona only" else "")
        if c.reopened == "Y":
            return "Came back after 'resolved'"
        return c.state

    case_rows = lambda items: [field(c.id, f"{why(c)} · {c.brand}" + (f" · style {c.sku}" if c.sku else ""), url=c.link)
                               for c in items]
    run_rows = lambda items: [field(pt_time(r.time), f"{r.bot}: {r.error_detail or r.blocker or r.mode}") for r in items]
    issue_rows = lambda items: [field(f"{i.id} · {i.owner}", i.what, note=i.fix) for i in items]

    def case_check(check_id, name, level, items, todo):
        return check(d, check_id, name, level, len(items), 1, ">=", todo, rows=case_rows(items), kind="case")

    red_issues = [i for i in d.issues if i.severity == "Red" and i.status == "Open"]
    yellow_issues = [i for i in d.issues if i.severity == "Yellow" and i.status == "Open"]
    shadow = [r for r in runs24 if r.mode == "SHADOW"]
    checks = [
        check(d, "fd_silent", "Freshdesk bot hasn't checked in", "RED", silent_hours("Freshdesk"), S.fd_hours, ">",
              "Check the Freshdesk routine and poller.", unit="h", kind="bot"),
        check(d, "quo_silent", "Quo bot hasn't checked in", "RED", silent_hours("Quo"), S.quo_hours, ">",
              "Check the Quo routine and QUO_API_KEY.", unit="h", kind="bot"),
        check(d, "errors", "Bot runs with errors", "RED", len(error_runs), S.err_count, ">=",
              "Read the error detail below.", rows=run_rows(error_runs), kind="run"),
        case_check("cust_wait", "Customers waiting on us too long", "RED",
                   [c for c in open_cases if c.waiting_since and hours(c.waiting_since) > S.cust_wait and c.state != STAFF],
                   "Answer or escalate these now."),
        case_check("stuck", "Refunds/cancels submitted but not verified", "RED",
                   [c for c in open_cases if c.action_status == "Submitted" and c.action_changed
                    and hours(c.action_changed) > S.stuck_hours],
                   "Check Shopify / processor. Never resubmit."),
        check(d, "red_issues", "Red problems open", "RED", len(red_issues), 1, ">=", "See the Issues list.",
              rows=issue_rows(red_issues), kind="issue"),
        case_check("approvals", "Approvals waiting on the manager", "YELLOW",
                   [c for c in open_cases if c.sent_to_manager and not c.manager_decided
                    and hours(c.sent_to_manager) > S.appr_wait],
                   "Decide these."),
        case_check("staff", "Staff-owned cases with no answer", "YELLOW",
                   [c for c in open_cases if c.state == STAFF and c.waiting_since and hours(c.waiting_since) > S.staff_wait],
                   "Nudge the staff owner."),
        case_check("followups", "Follow-ups overdue", "YELLOW", [c for c in open_cases if overdue(c)],
                   "Do the promised follow-up."),
        case_check("sku", "Same style/SKU keeps coming up", "YELLOW",
                   [c for c in sku_recent if sku_counts[c.sku] >= S.sku_count],
                   "Check listing, size chart or stock for that style."),
        case_check("contacts", "Customers contacting us repeatedly", "YELLOW",
                   [c for c in open_cases if (c.contacts or 0) >= S.contacts], "First answers didn't land."),
        case_check("reopened", "Came back after 'resolved'", "YELLOW",
                   [c for c in d.cases if c.reopened == "Y" and c.updated and hours(c.updated) <= S.reopen_days * 24],
                   "The resolved reply didn't fix it."),
        check(d, "blockers", "Tool blockers (24h)", "YELLOW", len(blockers), S.blockers, ">=",
              "2FA, blocked browser, queued notes.", rows=run_rows(blockers), kind="run"),
        check(d, "shadow", "Bot in SHADOW mode (not sending)", "YELLOW", len(shadow), 1, ">=",
              "Switch MODE.txt to LIVE if unintended.", rows=run_rows(shadow), kind="run"),
        check(d, "yel_issues", "Yellow problems open", "YELLOW", len(yellow_issues), 1, ">=", "See the Issues list.",
              rows=issue_rows(yellow_issues), kind="issue"),
        text_date_check(d),
    ]

    # ---- the board: who has to act ----
    since_hours = lambda when: hours(when) if when else 0
    item = lambda c, since, limit, what: SimpleNamespace(c=c, since=since, limit=limit, what=what)
    manager = [item(c, c.sent_to_manager or c.received, S.appr_wait, c.why_manager or "Needs your decision")
               for c in open_cases if c.needs_manager == "Y" and not c.manager_decided and c.action_status != "Submitted"]
    manager += [item(c, c.action_changed, S.stuck_hours, "Refund/cancel submitted, never verified")
                for c in open_cases if c.action_status == "Submitted" and since_hours(c.action_changed) > S.stuck_hours]
    taken = {entry.c.row for entry in manager}
    staff = [item(c, c.waiting_since or c.received, S.staff_wait if c.state == STAFF else S.cust_wait,
                  f"{c.staff or 'Staff'} owns it, no answer yet" if c.state == STAFF
                  else "Customer waiting on a reply" + (" (Sona only)" if c.replied_by == "Sona only" else ""))
             for c in open_cases if c.row not in taken and (c.state == STAFF or c.waiting_since)]
    taken |= {entry.c.row for entry in staff}
    watching = [item(c, c.next_followup if overdue(c) else (c.updated or c.received), 0 if overdue(c) else 72,
                     (c.state or "Open") + (f" · follow-up {'overdue' if overdue(c) else 'due'} {ago(c.next_followup, now, '—')}"
                                            if c.next_followup else ""))
                for c in open_cases if c.row not in taken]
    oldest_first = lambda entries: sorted(entries, key=lambda entry: entry.since or EPOCH)

    def case_detail(c, what, level):
        first_reply = (f"{when_text(c.first_reply, now)} by {c.replied_by}" if c.first_reply
                       else "None yet" + (" (Sona only)" if c.replied_by == "Sona only" else ""))
        return detail(f"{c.id} · {c.brand}" if c.brand else c.id, what, status=level, fields=[
            field("Issue", c.issue + (f" · style {c.sku}" if c.sku else "")),
            field("Order", f"#{c.order}" if c.order else ""),
            field("Channel", " · ".join(part for part in (c.channel, c.segment) if part)),
            field("First received", when_text(c.received, now)),
            field("First real reply", first_reply),
            field("Customer waiting since", when_text(c.waiting_since, now)),
            field("Current state", c.state + (f" · {c.staff}" if c.staff else "")),
            field("Why the manager is needed", c.why_manager),
            field("Sent to manager / decided", f"{when_text(c.sent_to_manager, now)} / {when_text(c.manager_decided, now)}"),
            field("Action", (c.action_status or "—") + (f" · {ago(c.action_changed, now)}" if c.action_changed else "")),
            field("Next follow-up", when_text(c.next_followup, now)),
            field("Times contacted", number_text(c.contacts or 0) + (" · came back after 'resolved'" if c.reopened == "Y" else "")),
            field("Notes", c.notes),
        ], link=link(f"Open in {'Quo' if c.channel.startswith('Quo') else 'Freshdesk'}", c.link))

    def case_card(entry, prefix):
        c = entry.c
        level = "RED" if entry.limit == 0 else age_level(since_hours(entry.since), entry.limit)
        issue = c.issue.split(" /")[0] if c.issue else ""
        return card(f"{prefix}:{c.row}", level, c.id, short_ago(entry.since, now, "—"), entry.what, key=("case", c.id), tag_text=c.brand, tags=[
            tag(issue or "—"),
            tag(f"#{c.order}") if c.order else None,
            tag(f"style {c.sku}") if c.sku else None,
            tag(f"{number_text(c.contacts)}× contacted", "warn") if (c.contacts or 0) >= S.contacts else None,
            tag("came back", "warn") if c.reopened == "Y" else None,
            tag("follow-up overdue", "bad") if overdue(c) else None,
        ], detail_=case_detail(c, entry.what, level))

    def system_age(check_):
        if check_["kind"] == "bot":
            return "never ran" if check_["count"] >= NEVER else f"{check_['label']} since last run"
        return f"{check_['label']} found"

    in_system = lambda check_: check_["kind"] in ("bot", "run", "issue", "system") or check_["id"] in ("sku", "contacts", "reopened")
    columns = [
        column("manager", "Needs you (Manager)", "Approvals and money actions, oldest first", "Nothing waiting on you", "bad",
               [case_card(entry, "manager") for entry in oldest_first(manager)]),
        column("staff", "Needs staff", "Customers waiting on a real answer", "Every customer has an answer", "warn",
               [case_card(entry, "staff") for entry in oldest_first(staff)]),
        column("system", "Fix the system", "Bots, tools and repeating patterns", "Bots running, no patterns", "info",
               system_cards(checks, wanted=in_system, age_of=system_age)),
        column("watching", "Watching", "Waiting on customer, warehouse or vendor", "Nothing pending", "neutral",
               [case_card(entry, "watching") for entry in oldest_first(watching)]),
    ]

    start = pt_midnight(now)
    end = datetime.combine(start.date() + timedelta(days=1), time(0), tzinfo=PT)
    today = [c for c in d.cases if c.received and start <= c.received < end]
    nums = [
        (len(today), "in today"),
        (sum(1 for c in today if c.first_reply), "answered"),
        (sum(1 for c in today if c.state == "Resolved by bot"), "solved by bot"),
        (len(manager), "need you"),
        (len(staff), "need staff"),
        (len(open_cases), "open cases"),
    ]
    bots = []
    for bot, limit_key in BOTS:
        runs = [r for r in d.runs if r.bot == bot]
        last = latest(r.time for r in runs)
        recent = [r for r in runs if hours(r.time) <= 24]
        mode = max(recent, key=lambda r: r.time).mode if recent else ""
        late = not last or hours(last) > getattr(S, limit_key)
        bots.append((not late, f"{bot} bot {'ran ' + ago(last, now) if last else 'never logged'} · {mode or '—'}"))

    return build_model(
        "customer_service", TITLE, d, checks, ok_title="You're good",
        ok_text="Bots are running, customers are answered, nothing is stuck.",
        nums=[(count_text(value) if isinstance(value, int) else value, label) for value, label in nums],
        bots=bots, columns=columns, footer_summary="", footer=[],
    )
