"""Inventory Health: the Inventory Bot's tracker (Grok Inventory sheet).

Port of buildModel() in the owner's inventory-health-dashboard.html. Check names
match the sheet's Dashboard tab, so an Ignore List 'Health check' row snoozes a
check in both places.
"""
from __future__ import annotations

import re
from collections import defaultdict
from types import SimpleNamespace

from .common import (EPOCH, NEVER, PT, TabSpec, active_ignores, ago, build_model, card, check, column, count_text, detail,
                     field, hours_since, latest, number_text, pt_midnight, pt_time, read_tracker, short_ago,
                     system_cards, table, tag, text_date_check, when_text)

TITLE = "Inventory Health"
IGNORE = TabSpec("Ignore List", "type", {
    "Type": "type", "Value": "value", "Reason": "reason", "Added by": "by", "Added (PT)": "added",
    "Expires (PT)": "expires", "Active (Y/N)": "active"}, dates=("added", "expires"))
TABS = {
    "sources": TabSpec("Sources", "name", {
        "Source name": "name", "Type": "type", "Vendor Sync name": "sync_name", "Comes from": "comes_from",
        "Expected cadence": "cadence", "Max days without a file": "max_days", "Watch (Y/N)": "watch",
        "Snooze until": "snooze", "Notes / special rules": "notes"}, dates=("snooze",), numbers=("max_days",)),
    "updates": TabSpec("Updates Log", "id", {
        "Update ID": "id", "Source": "source", "File received (PT)": "received", "Finished (PT)": "finished",
        "File name": "file", "Store(s)": "stores", "Route": "route", "Result": "result", "SKUs in file": "skus",
        "Updated": "updated", "Unchanged": "unchanged", "Zeroed (missing from file)": "zeroed",
        "Not found on store": "not_found", "Held / ambiguous": "held", "China-guard skips": "china",
        "Verified (Y/Partial/N)": "verified", "Mirror WDO/IA verified": "mirror", "API error (Y/N)": "api_error",
        "Error stage": "error_stage", "Error message": "error_message", "Missing styles (gap)": "gap_count",
        "Gap sheet link": "gap_link", "Notes": "notes"},
        dates=("received", "finished"),
        numbers=("skus", "updated", "unchanged", "zeroed", "not_found", "held", "china", "gap_count")),
    "runs": TabSpec("Run Log", "time", {
        "Run time (PT)": "time", "Routine": "routine", "New emails found": "emails", "Vendor files found": "files",
        "Files processed": "processed", "Notices to Frank (new styles / sale / price)": "notices",
        "Handoffs to Listings Bot": "handoffs", "Errors (Y/N)": "errors", "Error detail": "error_detail",
        "Blocker": "blocker", "Note": "note"},
        dates=("time",), numbers=("emails", "files", "processed", "notices", "handoffs")),
    "issues": TabSpec("Issues", "id", {
        "Problem ID": "id", "Opened (PT)": "opened", "Severity": "severity", "Problem type": "type",
        "Source / vendor": "source", "What's wrong": "what", "Update IDs involved": "involved",
        "Suggested fix": "fix", "Owner": "owner", "Status": "status", "Closed (PT)": "closed",
        "Resolution": "resolution"}, dates=("opened", "closed")),
    "ignore": IGNORE,
}
SETTINGS_RANGE = "B5:B12"
SETTINGS_ORDER = ["email_hours", "err_count", "err_window", "grace_hours", "unverified_hours", "zero_pct",
                  "lookback_days", "blockers"]
DEFAULTS = {"email_hours": 16, "err_count": 2, "err_window": 24, "grace_hours": 4, "unverified_hours": 24,
            "zero_pct": 0.2, "lookback_days": 7, "blockers": 2}
OTHER_ROUTINES = ("Four-store sync", "UK + Fustan Sahra sync", "China received")
NOT_APPLIED, FAILED_LAST = "File received, not applied", "Last attempt failed"
NO_FILE, NOTHING_LOGGED = "Vendor hasn't sent a file", "No file logged yet"


def load(sheet_id: str) -> dict:
    return build(read_tracker(sheet_id, TABS, SETTINGS_RANGE, SETTINGS_ORDER, DEFAULTS))


def _vendor_status(source, last_file, last_ok, last_fail, ignored, today0, settings, hours):
    """The Dashboard tab's per-source rules, checked in this order."""
    if source.watch != "Y":
        return "Not watched", "MUTED"
    if source.snooze and source.snooze >= today0:
        return "Snoozed", "MUTED"
    if source.name in ignored:
        return "Ignored", "MUTED"
    if not last_file and not last_ok:
        return NOTHING_LOGGED, "YELLOW"
    if last_file and (not last_ok or last_file > last_ok) and hours(last_file) > settings.grace_hours:
        return NOT_APPLIED, "RED"
    if hours(last_file) / 24 > (source.max_days or 3):
        return NO_FILE, "YELLOW"
    if last_fail and (not last_ok or last_fail > last_ok):
        return FAILED_LAST, "YELLOW"
    return "OK", "OK"


def _short_name(name: str) -> str:
    """'LaDivine group (LaDivine, Andrea & Leo, …)' -> 'LaDivine group'; short brackets stay."""
    return re.sub(r" \(.*\)$", lambda match: "" if len(match.group(0)) > 22 else match.group(0), name)


def build(d: SimpleNamespace) -> dict:
    S, now = d.settings, d.now
    hours = lambda when: hours_since(when, now)
    today0 = pt_midnight(now)
    ignored = {row.value for row in active_ignores(d) if row.type == "Vendor / source"}
    names = {source.name for source in d.sources}

    vendors = []
    for source in d.sources:
        ups = sorted((u for u in d.updates if u.source == source.name),
                     key=lambda u: u.finished or u.received or EPOCH, reverse=True)
        last_file = latest(u.received for u in ups)
        last_ok = latest(u.finished for u in ups if u.result == "Success")
        last_fail = latest(u.finished for u in ups if u.result == "Failed")
        status, level = _vendor_status(source, last_file, last_ok, last_fail, ignored, today0, S, hours)
        vendors.append(SimpleNamespace(s=source, ups=ups, last_file=last_file, last_ok=last_ok,
                                       last_fail=last_fail, status=status, level=level))

    look_hours = S.lookback_days * 24
    in_look = lambda u: u.finished is not None and hours(u.finished) <= look_hours
    last_run = latest(r.time for r in d.runs if r.routine == "Vendor email check")
    not_applied = [v for v in vendors if v.status == NOT_APPLIED]
    stopped = [v for v in vendors if v.status in (NO_FILE, NOTHING_LOGGED)]
    failed24 = [u for u in d.updates if u.result == "Failed" and hours(u.finished) <= 24]
    error_runs = [r for r in d.runs if r.errors == "Y" and hours(r.time) <= S.err_window]
    api_errors = [u for u in d.updates if u.api_error == "Y" and hours(u.finished) <= 24]
    unverified = [u for u in d.updates if u.result in ("Success", "Partial") and u.verified != "Y"
                  and hours(u.finished) > S.unverified_hours and in_look(u)]
    zeroing = [u for u in d.updates if in_look(u) and (u.skus or 0) > 0 and (u.zeroed or 0) > u.skus * S.zero_pct]
    mirror = [u for u in d.updates if u.mirror == "N" and in_look(u)]
    blockers = [r for r in d.runs if hours(r.time) <= 24 and r.blocker and r.blocker != "None"]
    red_issues = [i for i in d.issues if i.severity == "Red" and i.status == "Open"]
    yellow_issues = [i for i in d.issues if i.severity == "Yellow" and i.status == "Open"]
    unknown = [u for u in d.updates if u.source and u.source not in names]

    def update_row(u):
        value = f"{u.result} {pt_time(u.finished)}"
        if u.error_message:
            value += f" · {u.error_stage}: {u.error_message}"
        if u.skus:
            value += f" · {count_text(u.zeroed or 0)}/{count_text(u.skus)} zeroed"
        return field(f"{u.id} · {u.source}", value)

    vendor_row = lambda v: field(v.s.name, f"Last file {ago(v.last_file, now)} · last success {ago(v.last_ok, now)}")
    issue_row = lambda i: field(f"{i.id} · {i.owner}", i.what, note=i.fix)
    run_row = lambda r: field(pt_time(r.time), f"{r.routine}: {r.error_detail or r.blocker}")
    C = lambda *args, **kwargs: check(d, *args, **kwargs)
    checks = [
        C("email_silent", "Vendor email check hasn't run (hours since last run)", "RED",
          hours(last_run) if last_run else NEVER, S.email_hours, ">",
          "Check the routine is enabled and the Zoho script runs.", unit="h", kind="system"),
        C("not_applied", "Vendor files received but not applied", "RED", len(not_applied), 1, ">=",
          "The file arrived but no successful update followed.", rows=[vendor_row(v) for v in not_applied]),
        C("failed24", "Updates that failed (last 24 hours)", "RED", len(failed24), 1, ">=",
          "Read the error stage / message.", rows=[update_row(u) for u in failed24], kind="system"),
        C("run_errors", "Bot runs with errors", "RED", len(error_runs), S.err_count, ">=",
          "Zoho, Vendor Sync, Shopify sign-in…", rows=[run_row(r) for r in error_runs], kind="system"),
        C("red_issues", "Red problems open on Issues tab", "RED", len(red_issues), 1, ">=",
          "See the Issues tab.", rows=[issue_row(i) for i in red_issues], kind="system"),
        C("stopped", "Watched vendors that stopped sending files", "YELLOW", len(stopped), 1, ">=",
          "Email the vendor, or snooze it on Sources if expected.", rows=[vendor_row(v) for v in stopped]),
        C("api_err", "Vendor Sync API errors (last 24 hours)", "YELLOW", len(api_errors), 1, ">=",
          "Old route covers it, but the API needs fixing.", rows=[update_row(u) for u in api_errors], kind="system"),
        C("unverified", "Updates not verified", "YELLOW", len(unverified), 1, ">=",
          "Bot should do a live read after each update and set Verified = Y.",
          rows=[update_row(u) for u in unverified], kind="system"),
        C("zeroing", "Suspicious zeroing (one file zeroed a big share of SKUs)", "YELLOW", len(zeroing), 1, ">=",
          "Often a truncated file or changed layout. Check before trusting.",
          rows=[update_row(u) for u in zeroing], kind="system"),
        C("mirror", "Mirror to WDO/IA not verified", "YELLOW", len(mirror), 1, ">=",
          "TDO changed but followers weren't confirmed.", rows=[update_row(u) for u in mirror], kind="system"),
        C("blockers", "Tool blockers (last 24 hours)", "YELLOW", len(blockers), S.blockers, ">=",
          "Run Log 'Blocker' column.", rows=[run_row(r) for r in blockers], kind="system"),
        C("yel_issues", "Yellow problems open on Issues tab", "YELLOW", len(yellow_issues), 1, ">=",
          "See the Issues tab.", rows=[issue_row(i) for i in yellow_issues], kind="system"),
        text_date_check(d),
        C("unknown", "Updates Log sources not on Sources tab", "YELLOW", len(unknown), 1, ">=",
          "Add the vendor on Sources or fix the name.", rows=[update_row(u) for u in unknown], kind="system"),
    ]

    def vendor_detail(v):
        s = v.s
        limit = number_text(s.max_days) if s.max_days is not None else "—"
        return detail(s.name, v.status, status=None if v.level == "MUTED" else v.level, fields=[
            field("Type", s.type),
            field("Watch / limit", f"{s.watch or '—'} · flag after {limit} days without a file"),
            field("Last file received", when_text(v.last_file, now)),
            field("Last successful update", when_text(v.last_ok, now)),
            field("Last failed attempt", when_text(v.last_fail, now)),
            field("Notes", s.notes),
        ], table=table("Recent updates", ["Finished (PT)", "Result", "Route", "Updated", "Zeroed", "Held", "Verified", "Error"],
                       [[pt_time(u.finished), u.result, u.route, count_text(u.updated), count_text(u.zeroed),
                         count_text(u.held), u.verified, u.error_message] for u in v.ups[:8]]))

    def vendor_card(v, age, what):
        u = v.ups[0] if v.ups else None
        big_zeroing = u is not None and (u.skus or 0) > 0 and (u.zeroed or 0) > u.skus * S.zero_pct
        return card(f"source:{v.s.row}", "OK" if v.level == "MUTED" else v.level, _short_name(v.s.name), age, what, key=("source", v.s.name), tags=[
            tag(f"updated {ago(v.last_ok, now)}" if v.last_ok else "never updated"),
            tag(f"{count_text(u.held)} held", "warn") if u and u.held else None,
            tag("big zeroing", "bad") if big_zeroing else None,
            tag("not verified", "warn") if u and u.verified and u.verified != "Y" else None,
        ], detail_=vendor_detail(v))

    failing = sorted((v for v in vendors if v.status in (NOT_APPLIED, FAILED_LAST)), key=lambda v: v.last_file or EPOCH)
    silent = sorted(stopped, key=lambda v: v.last_file or EPOCH)
    watched = [v for v in vendors if v.level != "MUTED"]
    current = sorted((v for v in watched if v.level == "OK"), key=lambda v: v.last_ok or EPOCH, reverse=True)

    def failing_what(v):
        message = v.ups[0].error_message if v.ups else ""
        return f"{v.status}: {message}" if message else v.status

    def current_what(v):
        u = v.ups[0] if v.ups else None
        if not u:
            return ""
        return f"{count_text(u.updated or 0)} SKUs changed" + (f", {count_text(u.zeroed)} zeroed" if u.zeroed else "")

    columns = [
        column("not_updated", "Not getting updated", "Files arrived but didn't go through",
               "Every file that arrived was applied", "bad",
               [vendor_card(v, f"file {short_ago(v.last_file, now)}", failing_what(v)) for v in failing]),
        column("no_file", "Vendor hasn't sent a file", "Past the vendor's limit on the Sources tab",
               "All watched vendors are sending", "warn",
               [vendor_card(v, short_ago(v.last_file, now) if v.last_file else "never",
                            f"{v.status} (limit {number_text(v.s.max_days or 3)} days)") for v in silent]),
        column("system", "Fix the system", "Bot, API, verification and data problems",
               "Bot and tools running cleanly", "info", system_cards(checks)),
        column("current", "Up to date", "Most recently updated first", "No vendors updated yet", "good",
               [vendor_card(v, short_ago(v.last_ok, now), current_what(v)) for v in current]),
    ]

    today = today0.date().isoformat()
    activity_by_day = defaultdict(lambda: {"files": 0, "succeeded": 0, "skus_changed": 0})
    for update in d.updates:
        if not update.finished:
            continue
        totals = activity_by_day[update.finished.astimezone(PT).date().isoformat()]
        totals["files"] += 1
        totals["succeeded"] += update.result == "Success"
        totals["skus_changed"] += update.updated or 0
    today_activity = activity_by_day[today]
    nums = [
        (today_activity["files"], "files today"),
        (today_activity["succeeded"], "succeeded"),
        (today_activity["files"] - today_activity["succeeded"], "failed / partial"),
        (count_text(today_activity["skus_changed"]), "SKUs changed"),
        (f"{len(current)}/{len(watched)}", "vendors current"),
        (sum(1 for i in d.issues if i.status == "Open"), "open problems"),
    ]
    bots = [(last_run is not None and hours(last_run) <= S.email_hours,
             f"Vendor email check {'ran ' + ago(last_run, now) if last_run else 'never logged'}")]
    for routine in OTHER_ROUTINES:  # these only show once the bot logs them
        when = latest(r.time for r in d.runs if r.routine == routine)
        if when:
            bots.append((hours(when) <= 26, f"{routine} ran {ago(when, now)}"))

    muted = [v for v in vendors if v.level == "MUTED"]
    model = build_model(
        "inventory", TITLE, d, checks, ok_title="You're good",
        ok_text="Every watched vendor is updating and the bot is running cleanly.",
        nums=nums, bots=bots, columns=columns,
        footer_summary=f"{len(muted)} sources not watched, snoozed or ignored",
        footer=[{"name": v.s.name, "status": v.status, "tone": "muted"} for v in muted],
    )
    model["inventory_activity"] = {"today": today, "by_day": dict(activity_by_day)}
    return model
