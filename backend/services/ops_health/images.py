"""Image Health: the Image Taste bot's tracker (Grok Taste Tracker sheet).

Rules come from the owner's Image Taste Board (Desktop/tdo-work/claude code/Image
Taste Dash): Claude reviews each style's photos and scores them, Viktor fixes the
approved ones on TDO and syncs them to WDO, KOS and IA. A style is red when it
needs the owner (flagged, wrong-color photo live, bot stuck, fix not synced),
amber while it is in the workflow and green once synced or kept. The sheet has no
Settings tab, so the two limits are the board's CONFIG values.
"""
from __future__ import annotations

import math
from collections import Counter, defaultdict
from types import SimpleNamespace

from services import sheets

from .common import (TabSpec, ago, build_model, card, check, column, count_text, detail, field, hours_since, latest,
                     link, pt_date, pt_time, short_ago, table, tag, tracker_data)

TITLE = "Image Health"
STALE_DAYS = 3  # Approved / In progress this long without "Fixed" turns red (board CONFIG.STALE_DAYS)
SYNC_DAYS = 2  # Fixed this long without "Synced" turns red (board CONFIG.SYNC_DAYS)
TABS = {
    "styles": TabSpec("Styles", "style", {
        "Priority Rank": "rank", "Style #": "style", "Product Title": "title", "Vendor": "vendor",
        "Created Date": "created", "TDO Product URL": "url", "Units Sold": "units", "# Images": "images",
        "Min Short Side (px)": "min_side", "Widest Ratio (w÷h)": "ratio", "Resolution Check": "res_check",
        "Aspect Check": "aspect_check", "Variants Missing Images": "missing", "On Model": "on_model",
        "Lifestyle Images (#)": "lifestyle", "Shots Present": "shots", "Order OK": "order_ok",
        "Full Dress Visible": "full_dress", "Color/Style Match": "color_match", "Watermark": "watermark",
        "AI Glitches": "ai_glitch", "Consistency (1–10)": "consistency", "Taste Score (0–10)": "score", "Grade": "grade",
        "Top Issues": "issues", "Suggested Fix": "fix", "Action": "action", "Reshoot?": "reshoot", "Status": "status",
        "Date Flagged": "flagged", "Date Approved": "approved", "Date Fixed": "fixed", "Synced WDO": "wdo",
        "Synced KOS": "kos", "Synced IA": "ia", "Date Synced": "synced", "Reviewed By": "reviewed_by",
        "Last Checked": "checked", "Notes": "notes", "Bot Fix Steps": "steps"},
        dates=("created", "flagged", "approved", "fixed", "synced", "checked"),
        numbers=("rank", "units", "images", "min_side", "ratio", "missing", "lifestyle", "consistency", "score")),
    "images": TabSpec("Images", "style", {
        "Style #": "style", "Position": "pos", "Image URL": "url", "Variant / Color": "color", "Width (px)": "w",
        "Height (px)": "h"}, numbers=("pos", "w", "h")),
    "log": TabSpec("Activity Log", "ts", {
        "Timestamp": "ts", "Style #": "style", "Agent": "agent", "Action": "action", "From Status": "from_status",
        "To Status": "to_status", "Details": "details"}, dates=("ts",)),
}
DONE = ("Synced", "Keep (no action)")
GRADE_TONE = {"A": "good", "B": "info", "C": "warn", "F": "bad"}
STATUS_TONE = {"Flagged": "bad", "Fix suggested": "muted", "Approved": "info", "In progress": "info", "Fixed": "warn",
               "Synced": "good", "Keep (no action)": "good"}
BOT_WORK = ("In progress", "Fixed", "Synced")  # the fixing bot's own steps: run started, TDO fixed, store synced


def load(sheet_id: str) -> dict:
    ranges = {key: "'" + spec.sheet.replace("'", "''") + "'" for key, spec in TABS.items()}
    values = sheets.read_sheet_ranges(sheet_id, list(ranges.values()), value_render_option="UNFORMATTED_VALUE")
    return build(tracker_data({key: values.get(name, []) for key, name in ranges.items()}, TABS, [], [], {}))


def build(d: SimpleNamespace) -> dict:
    now = d.now
    days = lambda when: math.floor(hours_since(when, now) / 24) if when else None  # the board's whole days since
    styles = d.styles
    by_style_images: dict[str, list] = defaultdict(list)
    for image in d.images:
        by_style_images[image.style].append(image)
    by_style_log: dict[str, list] = defaultdict(list)
    for entry in d.log:
        by_style_log[entry.style].append(entry)

    status_of = lambda s: s.status or "Not started"
    parked = lambda s: status_of(s) == "Fix suggested" and (s.steps.startswith("PARKED") or s.action == "AI re-model")

    def level(s) -> tuple[str, str]:
        """The board's stoplight: (level, why), checked in its order."""
        st = status_of(s)
        if st == "Flagged":
            return "RED", "Needs your decision"
        if s.color_match == "N" and st not in ("Fixed", "Synced"):
            return "RED", "Wrong color photo is live"
        if st in ("Approved", "In progress") and (days(s.approved) or 0) > STALE_DAYS:
            return "RED", f"Bot hasn't fixed it in {days(s.approved)} days"
        if st == "Fixed" and (days(s.fixed) or 0) > SYNC_DAYS:
            return "RED", f"Fixed on TDO, not synced for {days(s.fixed)} days"
        if st == "Approved":
            return "YELLOW", "In the bot's queue"
        if st == "In progress":
            return "YELLOW", "Bot is working on it"
        if st == "Fixed":
            return "YELLOW", "Fixed on TDO, syncing to stores"
        if parked(s):
            return "YELLOW", "Parked: needs AI re-model budget"
        if st == "Fix suggested":
            return "YELLOW", "Fix suggested, not approved"
        if st == "Not started":
            return "YELLOW", "Not reviewed yet"
        return "OK", "Fixed and synced everywhere" if st == "Synced" else "Looks good"

    levels = {s.row: level(s) for s in styles}
    red = [s for s in styles if levels[s.row][0] == "RED"]
    why_in = lambda pattern: [s for s in red if levels[s.row][1].startswith(pattern)]
    style_rows = lambda found: [field(f"{s.style} · {s.vendor or '—'}", levels[s.row][1], url=s.url) for s in found]
    C = lambda *args, **kwargs: check(d, *args, **kwargs)

    def S(check_id, name, level_, found, todo):
        return C(check_id, name, level_, len(found), 1, ">=", todo, rows=style_rows(found), kind="card")

    in_status = lambda *names: [s for s in styles if status_of(s) in names and levels[s.row][0] != "RED"]
    checks = [
        S("flagged", "Styles flagged for your decision", "RED", [s for s in styles if status_of(s) == "Flagged"],
          "Answer the question in Bot Fix Steps / Notes, then approve it for the bot or keep it."),
        S("wrong_color", "Wrong color photo is live", "RED", why_in("Wrong color"),
          "A photo shows a different color than its variant. Approve the fix or flag it."),
        S("bot_stuck", f"Approved but not fixed in {STALE_DAYS} days", "RED", why_in("Bot hasn't"),
          "Viktor hasn't fixed these yet. Check the bot's run."),
        S("not_synced", f"Fixed on TDO, not synced in {SYNC_DAYS} days", "RED", why_in("Fixed on TDO, not synced"),
          "Copy the fixed images to WDO, KOS and IA."),
        S("bot_queue", "In the bot's queue", "YELLOW", in_status("Approved", "In progress"), "Viktor works through these."),
        S("syncing", "Fixed on TDO, syncing to stores", "YELLOW", in_status("Fixed"), "Waiting for the WDO / KOS / IA copy."),
        S("parked", "Parked: needs AI re-model budget", "YELLOW", [s for s in styles if parked(s) and levels[s.row][0] != "RED"],
          "Approve the AI re-model budget, or keep the images as they are."),
        S("suggested", "Fix suggested, not approved", "YELLOW",
          [s for s in in_status("Fix suggested") if not parked(s)], "Approve the suggested fix for the bot, or keep."),
        S("not_reviewed", "Not reviewed yet", "YELLOW", in_status("Not started"), "Claude hasn't scored these styles yet."),
    ]

    # ---- the board: the board's tabs, each style in one column ----
    def since(s):
        st = status_of(s)
        return {"Flagged": s.flagged, "Approved": s.approved, "In progress": s.approved, "Fixed": s.fixed,
                "Synced": s.synced}.get(st) or s.checked

    def synced_text(s):
        mark = lambda value: "✓" if value == "Y" else "n/a" if value == "N/A" else "·"
        return f"WDO {mark(s.wdo)} · KOS {mark(s.kos)} · IA {mark(s.ia)}"

    def number(value, suffix=""):
        return "—" if value in (None, "") else f"{count_text(value)}{suffix}"

    def style_detail(s, level_, why):
        images = sorted(by_style_images.get(s.style, []), key=lambda image: image.pos or 0)
        history = sorted(by_style_log.get(s.style, []), key=lambda entry: entry.ts, reverse=True)[:12]
        image_lines = "\n".join(f"{number(image.pos)} · {image.color or '—'} · {number(image.w)}×{number(image.h)}" for image in images[:12])
        return detail(f"{s.style} · {s.title}" if s.title else s.style, why, status=level_, fields=[
            field("Vendor · created · sold", " · ".join(part for part in (
                s.vendor, f"created {pt_date(s.created)}" if s.created else "", f"{number(s.units)} sold" if s.units is not None else "") if part)),
            field("Taste score · grade", " · ".join(part for part in (
                f"{number(s.score)}/10" if s.score is not None else "", f"grade {s.grade}" if s.grade else "",
                f"priority #{number(s.rank)}" if s.rank is not None else "") if part)),
            field("Top issues", s.issues),
            field("Suggested fix", s.fix),
            field("Bot fix steps (what Viktor will do)", s.steps),
            field("Action · reshoot", " · ".join(part for part in (s.action, "reshoot" if s.reshoot == "Y" else "") if part)),
            field("Images", f"{number(s.images)} images · smallest side {number(s.min_side, 'px')} · widest ratio {number(s.ratio)}"),
            field("Resolution · aspect", f"{s.res_check or '—'} · {s.aspect_check or '—'}"),
            field("On model · lifestyle images", f"{s.on_model or '—'} · {number(s.lifestyle)}"),
            field("Shots present", s.shots),
            field("Order OK · full dress · color match", f"{s.order_ok or '—'} · {s.full_dress or '—'} · {s.color_match or '—'}"),
            field("Watermark · AI glitches · consistency", f"{s.watermark or '—'} · {s.ai_glitch or '—'} · {number(s.consistency, '/10')}"),
            field("Colors with no photo", number(s.missing)),
            field("Workflow", f"{status_of(s)} · flagged {pt_date(s.flagged)} · approved {pt_date(s.approved)} · "
                              f"fixed {pt_date(s.fixed)} · synced {pt_date(s.synced)}"),
            field("Synced to", synced_text(s)),
            field("Reviewed", " · ".join(part for part in (s.reviewed_by, f"last checked {pt_date(s.checked)}" if s.checked else "") if part)),
            field("Images on file", image_lines + (f"\n+{len(images) - 12} more" if len(images) > 12 else "")),
            field("Notes", s.notes),
        ], table=table("History", ["When", "Agent", "Action", "Status", "Details"], [
            [pt_time(entry.ts), entry.agent, entry.action,
             f"{entry.from_status} → {entry.to_status}" if entry.to_status and entry.to_status != entry.from_status else entry.to_status,
             entry.details[:140]] for entry in history]),
            link=link("View on TDO", s.url))

    def style_card(s, prefix):
        level_, why = levels[s.row]
        return card(f"{prefix}:{s.row}", level_, s.style, short_ago(since(s), now, "—"), why, key=("style", s.style), tag_text=s.vendor, tags=[
            tag(f"Grade {s.grade}", GRADE_TONE.get(s.grade, "neutral")) if s.grade else None,
            tag(f"{number(s.score)}/10") if s.score is not None else None,
            tag(s.action) if s.action else None,
            tag("reshoot", "warn") if s.reshoot == "Y" else None,
        ], detail_=style_detail(s, level_, why))

    def column_of(s):
        st = status_of(s)
        if levels[s.row][0] == "RED":
            return "needs_you"
        if st in ("Approved", "In progress"):
            return "bot"
        if st == "Fixed":
            return "sync"
        if st in DONE:
            return "done"
        return "parked"

    ordered = sorted(styles, key=lambda s: ({"RED": 0, "YELLOW": 1, "OK": 2}[levels[s.row][0]], s.rank if s.rank is not None else math.inf))
    cards_in = lambda key: [style_card(s, key) for s in ordered if column_of(s) == key]
    columns = [
        column("needs_you", "Needs you", "Flagged, wrong-color photos live, bot stuck or fixes not synced", "Nothing waiting on you",
               "bad", cards_in("needs_you")),
        column("bot", "Bot queue", "Approved for Viktor, or being fixed now", "Nothing in the bot's queue", "info", cards_in("bot")),
        column("parked", "Parked", "Fix suggested or not reviewed yet: waiting on a decision", "Nothing parked", "warn", cards_in("parked")),
        column("sync", "Syncing", "Fixed on TDO, being copied to WDO, KOS and IA", "Nothing syncing", "neutral", cards_in("sync")),
        column("done", "Done", "Synced everywhere, or kept as they are", "Nothing done yet", "good", cards_in("done")),
    ]

    # ---- numbers, bots and the overview lists (the board's Overview page) ----
    reviewed = [s for s in styles if s.score is not None]
    average = sum(s.score for s in reviewed) / len(reviewed) if reviewed else 0
    need_fix = [s for s in styles if status_of(s) in ("Approved", "In progress", "Fixed", "Synced", "Flagged", "Fix suggested")]
    fixed_or_synced = [s for s in styles if status_of(s) in ("Fixed", "Synced")]
    week = [entry for entry in d.log if (days(entry.ts) if entry.ts else 99) < 7]
    nums = [
        (count_text(len(red)), "need you now"),
        (count_text(sum(1 for s in styles if status_of(s) in ("Approved", "In progress"))), "in the bot's queue"),
        (f"{round(100 * len(fixed_or_synced) / len(need_fix)) if need_fix else 0}% ({len(fixed_or_synced)}/{len(need_fix)})", "fixes done"),
        (f"{average:.1f}", "avg taste score (0–10)"),
        (f"{len(reviewed)} of {count_text(len(styles))}", "styles reviewed"),
        (count_text(len(week)), "actions logged, 7 days"),
    ]
    bot_entries = [entry for entry in d.log if entry.agent and entry.agent != "Human"]
    last_fix = latest(entry.ts for entry in bot_entries if entry.to_status in BOT_WORK)
    fixer = next((entry.agent for entry in bot_entries if entry.ts == last_fix), "Bot") if last_fix else "Bot"
    last_review = latest(entry.ts for entry in bot_entries if "review" in entry.action.lower())
    reviewer = next((entry.agent for entry in bot_entries if entry.ts == last_review), "Bot") if last_review else "Bot"
    bots = [
        (last_fix is not None and days(last_fix) < 7,
         f"{fixer} last worked on a fix {ago(last_fix, now)}" if last_fix else "No fix logged yet"),
        (last_review is not None, f"{reviewer} last reviewed {ago(last_review, now)}" if last_review else "No review logged yet"),
    ]

    count = lambda test: sum(1 for s in styles if test(s))
    top_issues = [
        ("Low resolution (<1000px)", count(lambda s: s.res_check == "Fail"), "bad"),
        ("Wrong color / style", count(lambda s: s.color_match == "N"), "bad"),
        ("Color unsure", count(lambda s: s.color_match == "Unsure"), "warn"),
        ("No lifestyle image", count(lambda s: s.lifestyle == 0), "warn"),
        ("Image order wrong", count(lambda s: s.order_ok == "N"), "warn"),
        ("Color with no photo", count(lambda s: (s.missing or 0) > 0), "warn"),
        ("Not on a model", count(lambda s: s.on_model in ("Mannequin", "Flat lay")), "bad"),
        ("Watermark", count(lambda s: s.watermark == "Y"), "bad"),
        ("Inconsistent set (≤4/10)", count(lambda s: s.consistency is not None and s.consistency <= 4), "warn"),
    ]
    vendors: dict[str, list] = defaultdict(list)
    for s in reviewed:
        vendors[s.vendor or "(blank)"].append(s)
    worst_first = sorted(vendors.items(), key=lambda pair: sum(s.score for s in pair[1]) / len(pair[1]))
    statuses = Counter(status_of(s) for s in styles)
    actions = Counter(s.action for s in styles if s.action)
    page = build_model(
        "images", TITLE, d, checks, ok_title="All images look good",
        ok_text="Every style is synced or kept: nothing waiting on you or the bot.",
        nums=nums, bots=bots, columns=columns,
        footer_summary=f"{len(reviewed)} of {count_text(len(styles))} styles reviewed · {count_text(len(d.images))} images on file",
        footer=[],
    )
    page["sections"] = [
        {"title": "Top issues", "chips": [{"text": f"{label} · {n}", "tone": tone} for label, n, tone in top_issues if n]},
        {"title": "Grades", "chips": [{"text": f"Grade {grade} · {count(lambda s, g=grade: s.grade == g)}", "tone": GRADE_TONE[grade]}
                                      for grade in GRADE_TONE]},
        {"title": "Pipeline", "chips": [{"text": f"{name} · {statuses[name]}", "tone": STATUS_TONE.get(name, "muted")}
                                        for name in (*STATUS_TONE, "Not started") if statuses[name]]},
        {"title": "Vendors (worst first)", "chips": [
            {"text": f"{vendor} · avg {sum(s.score for s in group) / len(group):.1f} · {len(group)} styles",
             "tone": "bad" if sum(s.score for s in group) / len(group) < 5 else "warn" if sum(s.score for s in group) / len(group) < 7 else "good"}
            for vendor, group in worst_first[:10]]},
        {"title": "Fix types", "chips": [{"text": f"{name} · {n}", "tone": "info"} for name, n in actions.most_common()]},
    ]
    return page
