"""Returns Health: the Returns Bot's tracker (Grok Returns sheet).

No HTML page came with this one, so the rules are the sheet's own Dashboard tab
formulas (the same 28 checks, names and Settings thresholds) and its Bot
Instructions tab; the page is the same frame as the other bot-health pages.
Check names match the sheet, so an Ignore List 'Health check' row snoozes a
check in both places, and a 'Return ID' row leaves that return off the board.
"""
from __future__ import annotations

from collections import Counter
from types import SimpleNamespace

from .common import (EPOCH, NEVER, TabSpec, active_ignores, ago, build_model, card, check, column, count_text,
                     detail, field, hours_since, latest, link, pt_time, read_tracker, short_ago, system_cards,
                     tag, text_date_check, when_text)
from .inventory import IGNORE

TITLE = "Returns Health"
TABS = {
    "returns": TabSpec("Returns", "id", {
        "Return ID": "id", "Method": "method", "Store": "store", "Order #": "order",
        "Ticket / conversation link": "ticket", "Redo / Shopify return link": "return_link",
        "Handled by": "handled_by", "Customer asked for": "asked", "Reason": "reason", "Our error (Y/N)": "our_error",
        "Policy exception": "exception", "Exception approved by": "exception_by",
        "Exception approved (PT)": "exception_at", "Main style #": "style", "Vendor": "vendor", "Units": "units",
        "Item value ($)": "value", "Payment method": "payment", "Chargeback open (Y/N)": "chargeback",
        "Requested (PT)": "requested", "Return label": "label", "Return tracking #": "tracking",
        "Carrier status": "carrier", "Tracking last checked (PT)": "tracking_checked",
        "Shipped back (PT)": "shipped", "Delivered to warehouse (PT)": "delivered", "Inspected (PT)": "inspected",
        "Inspection result": "inspection", "Inspected by": "inspected_by",
        "Fail reported to office (PT)": "fail_reported", "Redo stopped / held (Y/N)": "redo_stopped",
        "Disposition": "disposition", "Sale tag #": "sale_tag", "Restocked / listed (Y/N)": "restocked",
        "Resolution": "resolution", "Refund to payment ($)": "refund", "Store credit issued ($)": "credit",
        "Exchange value ($)": "exchange", "Restocking fee kept ($)": "fee", "Label cost we paid ($)": "label_paid",
        "Label cost charged to customer ($)": "label_charged", "Money status": "money",
        "Money approved by": "money_by", "Money submitted (PT)": "submitted", "Money processed (PT)": "processed",
        "Exchange / replacement order #": "exchange_order", "Stage": "stage", "Next follow-up (PT)": "followup",
        "Closed (Y/N)": "closed", "Last updated (PT)": "updated", "Notes": "notes"},
        dates=("exception_at", "requested", "tracking_checked", "shipped", "delivered", "inspected", "fail_reported",
               "submitted", "processed", "followup", "updated"),
        numbers=("units", "value", "refund", "credit", "exchange", "fee", "label_paid", "label_charged")),
    "runs": TabSpec("Run Log", "time", {
        "Run time (PT)": "time", "Routine": "routine", "New returns found": "found", "Returns updated": "changed",
        "Money verified": "verified", "Fails reported": "fails", "Errors (Y/N)": "errors",
        "Error detail": "error_detail", "Blocker": "blocker", "Note": "note"},
        dates=("time",), numbers=("found", "changed", "verified", "fails")),
    "issues": TabSpec("Issues", "id", {
        "Problem ID": "id", "Opened (PT)": "opened", "Severity": "severity", "Problem type": "type",
        "Return ID / order": "return_ref", "What's wrong": "what", "Returns involved": "involved",
        "Suggested fix": "fix", "Owner": "owner", "Status": "status", "Closed (PT)": "closed_at",
        "Resolution": "resolution"}, dates=("opened", "closed_at")),
    "ignore": IGNORE,
}
SETTINGS_RANGE = "B5:B21"
SETTINGS_ORDER = ["bot_hours", "redo_hours", "manual_wait_days", "tracking_days", "delivered_days", "submitted_days",
                  "bnpl_days", "never_back_days", "approval_days", "label_days", "transit_days", "sale_days",
                  "style_count", "style_days", "our_error_count", "err_count", "blockers"]
DEFAULTS = {"bot_hours": 26, "redo_hours": 26, "manual_wait_days": 3, "tracking_days": 2, "delivered_days": 7,
            "submitted_days": 5, "bnpl_days": 10, "never_back_days": 14, "approval_days": 2, "label_days": 14,
            "transit_days": 10, "sale_days": 7, "style_count": 3, "style_days": 14, "our_error_count": 2,
            "err_count": 2, "blockers": 3}
REDO = "Redo portal"
KEEP = "Keep item (no return)"
STOPPED_STAGES = ("Denied", "Cancelled")
MONEY_DONE = ("Processed", "Submitted", "Not needed")
STAGES = ("Requested", "Approved / label sent", "In transit", "Delivered to warehouse", "Inspected",
          "Waiting on decision", "Money pending", "Exchange shipping")


def load(sheet_id: str) -> dict:
    return build(read_tracker(sheet_id, TABS, SETTINGS_RANGE, SETTINGS_ORDER, DEFAULTS))


def money_text(value) -> str:
    return f"${value:,.2f}" if value not in (None, "") else "—"


def build(d: SimpleNamespace) -> dict:
    S, now = d.settings, d.now
    hours = lambda when: hours_since(when, now)
    days = lambda when: hours(when) / 24
    before = lambda when, limit_days: bool(when) and days(when) > limit_days  # the sheet's "<"&(NOW()-n): blank never counts
    within = lambda when, limit_days: bool(when) and days(when) <= limit_days
    ignored = {row.value for row in active_ignores(d) if row.type.lower().startswith("return")}
    rows = [r for r in d.returns if r.id not in ignored]
    failed = lambda r: r.inspection.startswith("Fail")
    is_open = lambda r: r.closed != "Y"
    live = lambda r: r.stage not in STOPPED_STAGES
    manual = lambda r: r.method != REDO
    goes_back = lambda r: r.label != "No return needed" and r.method != KEEP

    # ---- the sheet's per-return checks, in its Dashboard order ----
    refund_orders = Counter(r.order for r in rows if r.order and (r.refund or 0) > 0)
    recent_styles = [r for r in rows if r.style and within(r.requested, S.style_days)]
    style_counts = Counter(r.style for r in recent_styles)
    slow_pay = lambda r: S.bnpl_days if r.payment in ("Klarna", "Afterpay") else S.submitted_days
    sets = {
        "fail_not_stopped": [r for r in rows if is_open(r) and r.method == REDO and failed(r) and r.redo_stopped != "Y"],
        "money_on_fail": [r for r in rows if failed(r) and r.money == "Processed" and not r.money_by],
        "delivered_no_money": [r for r in rows if is_open(r) and live(r) and before(r.delivered, S.delivered_days)
                               and r.money not in MONEY_DONE and not failed(r)],
        "submitted_stuck": [r for r in rows if r.money == "Submitted" and before(r.submitted, slow_pay(r))],
        "never_back": [r for r in rows if r.money == "Processed" and before(r.processed, S.never_back_days)
                       and not r.delivered and goes_back(r)],
        "duplicate_refunds": [r for r in rows if r.order and (r.refund or 0) > 0 and r.money in ("Submitted", "Processed")
                              and refund_orders[r.order] > 1],
        "chargeback_refund": [r for r in rows if r.chargeback == "Y" and r.money in ("Submitted", "Processed")],
        "ready_to_refund": [r for r in rows if is_open(r) and live(r) and manual(r) and before(r.delivered, S.manual_wait_days)
                            and not failed(r) and r.money in ("Not started", "")],
        "tracking_unchecked": [r for r in rows if is_open(r) and live(r) and manual(r) and r.tracking and not r.delivered
                               and (not r.tracking_checked or before(r.tracking_checked, S.tracking_days))],
        "carrier_problem": [r for r in rows if is_open(r) and r.carrier in ("Exception / delay", "Returned to sender")],
        "exception_unapproved": [r for r in rows if is_open(r) and r.exception not in ("", "None")
                                 and r.exception_by in ("", "Not approved yet") and live(r)],
        "approval_slow": [r for r in rows if is_open(r) and r.money == "Waiting on approval" and before(r.updated, S.approval_days)],
        "label_not_shipped": [r for r in rows if is_open(r) and live(r) and before(r.requested, S.label_days)
                              and not r.shipped and not r.delivered and goes_back(r)],
        "transit_slow": [r for r in rows if is_open(r) and before(r.shipped, S.transit_days) and not r.delivered],
        "sale_not_listed": [r for r in rows if r.disposition == "To sale listing (other vendor)" and r.restocked != "Y"
                            and before(r.delivered, S.sale_days)],
        "fee_missing": [r for r in rows if r.resolution == "Refund" and r.our_error != "Y" and r.exception in ("", "None")
                        and not (r.fee or 0) and (r.refund or 0) > 0 and within(r.requested, 30)],
        "fee_on_our_error": [r for r in rows if r.our_error == "Y" and ((r.fee or 0) > 0 or (r.label_charged or 0) > 0)
                             and within(r.requested, 30)],
        "style_repeat": [r for r in recent_styles if style_counts[r.style] >= S.style_count],
        "our_error": [r for r in rows if r.our_error == "Y" and within(r.requested, 7)],
        "followups_overdue": [r for r in rows if is_open(r) and r.followup and r.followup < now],
        "manual_no_followup": [r for r in rows if is_open(r) and live(r) and manual(r) and not r.followup],
    }

    def why(r):
        if r.stage == "Waiting on decision" or (failed(r) and r.redo_stopped != "Y"):
            return f"Failed inspection: {r.inspection.removeprefix('Fail - ') or 'fail'}" if failed(r) else "Waiting on a decision"
        if r.money == "Waiting on approval":
            return f"Waiting on approval {short_ago(r.updated, now, '—')}"
        if r.money == "Submitted":
            return f"Money submitted {ago(r.submitted, now, '—')}, not processed"
        if r.delivered and r.money not in MONEY_DONE:
            return f"Delivered {ago(r.delivered, now)}, no refund / credit / exchange yet"
        if r.shipped and not r.delivered:
            return f"In transit since {short_ago(r.shipped, now)}" + (f" · {r.carrier}" if r.carrier else "")
        return r.stage or "Open"

    return_rows = lambda items: [field(r.id, f"{why(r)} · {r.store or r.method}" + (f" · #{r.order}" if r.order else ""),
                                       url=r.return_link) for r in items]
    run_rows = lambda items: [field(pt_time(r.time), f"{r.routine}: {r.error_detail or r.blocker}") for r in items]
    issue_rows = lambda items: [field(f"{i.id} · {i.owner}", i.what, note=i.fix) for i in items]
    C = lambda *args, **kwargs: check(d, *args, **kwargs)

    def R(check_id, name, level, todo, flag_at=1, kind=""):
        items = sets[check_id]
        return C(check_id, name, level, len(items), flag_at, ">=", todo, rows=return_rows(items), kind=kind)

    last_run = latest(r.time for r in d.runs)
    last_redo = latest(r.time for r in d.runs if r.routine == "Redo sync")
    error_runs = [r for r in d.runs if r.errors == "Y" and hours(r.time) <= 24]
    blockers = [r for r in d.runs if hours(r.time) <= 24 and r.blocker and r.blocker != "None"]
    red_issues = [i for i in d.issues if i.severity == "Red" and i.status == "Open"]
    yellow_issues = [i for i in d.issues if i.severity == "Yellow" and i.status == "Open"]
    checks = [
        C("bot_silent", "Returns Bot hasn't run (hours since last run)", "RED", hours(last_run) if last_run else NEVER,
          S.bot_hours, ">", "Check the Returns Bot routine.", unit="h", kind="system"),
        C("redo_silent", "Redo sync hasn't run (hours)", "RED", hours(last_redo) if last_redo else NEVER, S.redo_hours, ">",
          "Redo returns aren't being copied into the sheet.", unit="h", kind="system"),
        R("fail_not_stopped", "Failed inspection but Redo not stopped", "RED",
          "Stop/hold the return in Redo, then decide (partial refund, ship back, deny)."),
        R("money_on_fail", "Money sent on a failed return without approval", "RED",
          "Refund/credit went out on a return that failed inspection. Check with Redo / Shopify."),
        R("delivered_no_money", "Delivered but no refund / credit / exchange yet", "RED",
          "No fail reported, but the customer hasn't been paid / credited / shipped an exchange. Redo may be stuck."),
        R("submitted_stuck", "Refunds submitted but not processed", "RED",
          "Check the processor. Never resubmit just because it's pending."),
        R("never_back", "Money sent but item never came back", "RED",
          "Refunded or credited, but no delivery back to us. Check tracking with the customer."),
        R("duplicate_refunds", "Possible duplicate refunds (same order)", "RED",
          "Same order has more than one refund row. Confirm it's a real partial + final, not a double refund."),
        R("chargeback_refund", "Refund while a chargeback is open", "RED", "Open chargeback = no refund. Hand to Chargeback Bot."),
        C("run_errors", "Bot runs with errors (last 24 hours)", "RED", len(error_runs), S.err_count, ">=",
          "Read Run Log error detail.", rows=run_rows(error_runs), kind="system"),
        C("red_issues", "Red problems open on Issues tab", "RED", len(red_issues), 1, ">=", "See Issues tab.",
          rows=issue_rows(red_issues), kind="system"),
        R("ready_to_refund", "Manual returns past the warehouse wait, ready to refund", "YELLOW",
          "No problem reported by the warehouse: approve the refund / credit / exchange."),
        R("tracking_unchecked", "Manual return tracking not being checked", "YELLOW",
          "The bot should look up every open manual return's tracking daily.", kind="system"),
        R("carrier_problem", "Carrier problem on a return shipment", "YELLOW", "Contact the customer / carrier."),
        R("exception_unapproved", "Policy exceptions without approval", "YELLOW",
          "Outside window / international / final sale / wholesale returns need Frank's or Shy's OK."),
        R("approval_slow", "Waiting on approval too long", "YELLOW", "Approve or deny these refunds / credits."),
        R("label_not_shipped", "Label sent but customer never shipped", "YELLOW", "Nudge the customer or cancel the return."),
        R("transit_slow", "Shipped back but not delivered", "YELLOW", "Check carrier tracking."),
        R("sale_not_listed", "Sale items not listed yet", "YELLOW",
          "Other-vendor returns tagged for sale but not listed yet (list at cost minus 10%).", kind="system"),
        R("fee_missing", "Restocking fee missing", "YELLOW",
          "Normal refunds keep a 20% restocking fee unless it was our error or a waiver was approved.", kind="system"),
        R("fee_on_our_error", "Fee or label charged on our mistake", "YELLOW", "Our error = fees and labels waived.", kind="system"),
        R("style_repeat", "Same style returned again and again", "YELLOW",
          "Check size chart, photos and description for that style.", kind="system"),
        R("our_error", "Our-error returns piling up (last 7 days)", "YELLOW",
          "Wrong item / size / damaged going out. Check warehouse picking and packing.", flag_at=S.our_error_count, kind="system"),
        R("followups_overdue", "Follow-ups overdue", "YELLOW", "Filter Returns by Next follow-up."),
        R("manual_no_followup", "Manual returns with no follow-up date", "YELLOW",
          "Every open manual return needs a next-check date.", kind="system"),
        C("blockers", "Tool blockers (last 24 hours)", "YELLOW", len(blockers), S.blockers, ">=", "Run Log Blocker column.",
          rows=run_rows(blockers), kind="system"),
        C("yel_issues", "Yellow problems open on Issues tab", "YELLOW", len(yellow_issues), 1, ">=", "See Issues tab.",
          rows=issue_rows(yellow_issues), kind="system"),
        text_date_check(d),
    ]

    # ---- the board: who has to act on each open return ----
    flagged = {item["id"]: item for item in checks}
    in_set = lambda key, r: flagged[key]["status"] not in ("OK", "SNOOZED") and r in sets[key]
    hits = lambda r, keys: [key for key in keys if r in sets[key]]
    RED_KEYS = ("fail_not_stopped", "money_on_fail", "delivered_no_money", "submitted_stuck", "never_back",
                "duplicate_refunds", "chargeback_refund")
    MANAGER = ("fail_not_stopped", "money_on_fail", "exception_unapproved", "approval_slow", "ready_to_refund")
    MONEY = ("delivered_no_money", "submitted_stuck", "never_back", "duplicate_refunds", "chargeback_refund")
    WATCH = ("carrier_problem", "label_not_shipped", "transit_slow", "followups_overdue")
    open_rows = [r for r in rows if is_open(r) and live(r)]

    def level_of(r):
        """Red if a red check names this return; yellow if any other flagged check does."""
        if any(in_set(key, r) for key in RED_KEYS):
            return "RED"
        return "YELLOW" if any(in_set(key, r) for key in sets) else "OK"

    def return_detail(r, level):
        amounts = " · ".join(f"{label} {money_text(value)}" for label, value in (
            ("Refund", r.refund), ("Credit", r.credit), ("Exchange", r.exchange), ("Fee kept", r.fee),
            ("Label we paid", r.label_paid), ("Label charged", r.label_charged)) if value)
        flags = [flagged[key]["name"] for key in flagged if key in sets and r in sets[key]]
        return detail(r.id, why(r), status=level, fields=[
            field("Method · store", " · ".join(part for part in (r.method, r.store) if part)),
            field("Order", f"#{r.order}" if r.order else "", url=r.ticket),
            field("Customer asked for", r.asked),
            field("Reason", r.reason + (" · our error" if r.our_error == "Y" else "")),
            field("Policy exception", r.exception + (f" · approved by {r.exception_by} {pt_time(r.exception_at)}"
                                                      if r.exception_by and r.exception_by != "Not approved yet" else "")),
            field("Style · vendor", " · ".join(part for part in (r.style, r.vendor) if part)),
            field("Units · item value · payment", " · ".join(part for part in (
                count_text(r.units) if r.units else "", money_text(r.value) if r.value else "", r.payment) if part)),
            field("Chargeback open", r.chargeback),
            field("Requested", when_text(r.requested, now)),
            field("Label · tracking", " · ".join(part for part in (r.label, r.tracking, r.carrier) if part)),
            field("Tracking last checked", when_text(r.tracking_checked, now)),
            field("Shipped back", when_text(r.shipped, now)),
            field("Delivered to warehouse", when_text(r.delivered, now)),
            field("Inspection", " · ".join(part for part in (r.inspection, r.inspected_by, pt_time(r.inspected) if r.inspected else "") if part)),
            field("Disposition", " · ".join(part for part in (r.disposition, f"tag {r.sale_tag}" if r.sale_tag else "",
                                                              "listed" if r.restocked == "Y" else "") if part)),
            field("Resolution", " · ".join(part for part in (r.resolution, amounts) if part)),
            field("Money", " · ".join(part for part in (r.money, f"approved by {r.money_by}" if r.money_by else "",
                                                        f"submitted {pt_time(r.submitted)}" if r.submitted else "",
                                                        f"processed {pt_time(r.processed)}" if r.processed else "") if part)),
            field("Stage", r.stage),
            field("Next follow-up", when_text(r.followup, now)),
            field("Flags", " · ".join(flags)),
            field("Notes", r.notes),
        ], link=link("Open in Redo" if r.method == REDO else "Open the return", r.return_link))

    def return_card(r, prefix):
        level = level_of(r)
        since = r.updated or r.requested
        store = r.store.replace("The Dress Outlet", "TDO") if r.store else ""
        return card(f"{prefix}:{r.row}", level, r.id, short_ago(since, now, "—"), why(r), key=("return", r.id), tag_text=store, tags=[
            tag("Redo" if r.method == REDO else r.method.split(" (")[0]),
            tag(f"#{r.order}") if r.order else None,
            tag(f"style {r.style}") if r.style else None,
            tag(money_text(r.value)) if r.value else None,
            tag(r.payment, "warn") if r.payment in ("Klarna", "Afterpay") else None,
            tag("our error", "warn") if r.our_error == "Y" else None,
            tag("chargeback", "bad") if r.chargeback == "Y" else None,
            tag("follow-up overdue", "bad") if r in sets["followups_overdue"] else None,
        ], detail_=return_detail(r, level))

    oldest_first = lambda items: sorted(items, key=lambda r: r.updated or r.requested or EPOCH)
    manager = [r for r in open_rows if hits(r, MANAGER) or r.stage == "Waiting on decision" or r.money == "Waiting on approval"]
    taken = {r.row for r in manager}
    money = [r for r in rows if r.row not in taken and hits(r, MONEY)]
    taken |= {r.row for r in money}
    watching = [r for r in open_rows if r.row not in taken]
    columns = [
        column("manager", "Needs you (Manager)", "Decisions, approvals and failed returns, oldest first",
               "Nothing waiting on you", "bad", [return_card(r, "manager") for r in oldest_first(manager)]),
        column("money", "Money stuck", "Paid, credited or exchanged out of order, oldest first",
               "No money is stuck", "warn", [return_card(r, "money") for r in oldest_first(money)]),
        column("system", "Fix the system", "Bot, Redo sync, tracking and process problems", "Bots and process running cleanly",
               "info", system_cards(checks)),
        column("watching", "Watching", "Every other open return: label sent, in transit, at the warehouse",
               "No other open returns", "neutral", [return_card(r, "watching") for r in oldest_first(watching)]),
    ]

    last30 = lambda when: within(when, 30)
    stage_counts = Counter(r.stage or "No stage" for r in open_rows)
    in_transit = [r for r in open_rows if r.shipped and not r.delivered]
    nums = [
        (len(open_rows), "open returns"),
        (len(manager), "need you"),
        (len(money), "money stuck"),
        (len(in_transit), "in transit"),
        (money_text(sum(r.refund or 0 for r in rows if r.money == "Processed" and last30(r.processed))), "refunded, 30 days"),
        (money_text(sum(r.credit or 0 for r in rows if r.money == "Processed" and last30(r.processed))), "store credit, 30 days"),
    ]
    bots = [
        (last_run is not None and hours(last_run) <= S.bot_hours,
         f"Returns Bot {'ran ' + ago(last_run, now) if last_run else 'never logged'}"),
        (last_redo is not None and hours(last_redo) <= S.redo_hours,
         f"Redo sync {'ran ' + ago(last_redo, now) if last_redo else 'never logged'}"),
    ]
    ordered_stages = [*[s for s in STAGES if stage_counts[s]], *[s for s in stage_counts if s not in STAGES]]
    return build_model(
        "returns", TITLE, d, checks, ok_title="You're good",
        ok_text="Returns are moving, money is going out on time, nothing is stuck.",
        nums=[(count_text(value) if isinstance(value, int) else value, label) for value, label in nums],
        bots=bots, columns=columns,
        footer_summary=f"{len(open_rows)} open return{'s' if len(open_rows) != 1 else ''} by stage",
        footer=[{"name": stage, "status": str(stage_counts[stage]), "tone": "neutral"} for stage in ordered_stages],
    )
