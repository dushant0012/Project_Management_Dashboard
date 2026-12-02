"""Product Listings Health: the Listings Bot's tracker (Grok Product Listings sheet).

Port of buildModel() in the owner's listings-health-dashboard.html. Check names
match the sheet's Dashboard tab, so an Ignore List 'Health check' row snoozes a
check in both places.
"""
from __future__ import annotations

import math
from types import SimpleNamespace

from .common import (EPOCH, NEVER, TabSpec, active_ignores, ago, build_model, card, check, column, count_text,
                     detail, field, hours_since, js_round, latest, link, number_text, pt_date, pt_midnight, pt_time,
                     read_tracker, short_ago, system_cards, table, tag, text_date_check, when_text)
from .inventory import IGNORE

TITLE = "Product Listings Health"
TABS = {
    "vendors": TabSpec("Vendors", "name", {
        "Vendor (exact TDO vendor name)": "name", "Watch (Y/N)": "watch",
        "Max days without a new listing": "max_days", "Confirmed: no new products until": "confirmed_until",
        "Confirmed by": "confirmed_by", "Confirmation note": "confirm_note",
        "Active products on TDO": "active_products", "Newest product created on TDO": "newest_created",
        "New products on TDO, last 30 days": "new30", "Last synced (PT)": "last_synced",
        "Notes / price rule": "notes"},
        dates=("confirmed_until", "newest_created", "last_synced"), numbers=("max_days", "active_products", "new30")),
    "requests": TabSpec("Listing Requests", "id", {
        "Request ID": "id", "Requested (PT)": "requested", "Source": "source", "Vendor": "vendor",
        "Style #": "style", "Colors / sizes": "colors", "Units available": "units", "Reason": "reason",
        "Status": "status", "Status changed (PT)": "status_changed", "Waiting on": "waiting_on",
        "Listed (PT)": "listed", "Listing ID / SKU": "listing_id", "Gap sheet / email link": "link",
        "Notes": "notes"}, dates=("requested", "status_changed", "listed"), numbers=("units",)),
    "listings": TabSpec("Listings Log", "id", {
        "Listing ID": "id", "Listed on TDO (PT)": "listed", "Vendor": "vendor", "Style # / full SKU": "style",
        "Title": "title", "Type": "type", "Request ID": "request_id", "TDO status": "tdo_status",
        "TDO price": "price", "Price rule": "price_rule", "Photos verified": "photos", "Stock > 0": "stock",
        "UPC / barcode set": "upc", "WDO": "wdo", "IM": "im", "KOS": "kos", "Faire": "faire",
        "Stores last checked (PT)": "stores_checked", "Read-back verified": "verified",
        "Listed by": "listed_by", "Notes": "notes"}, dates=("listed", "stores_checked"), numbers=("price",)),
    "runs": TabSpec("Run Log", "time", {
        "Run time (PT)": "time", "Routine": "routine", "Products listed": "listed",
        "Products fixed (stock / price)": "fixed", "Requests received": "requests_in",
        "Requests closed": "requests_closed", "Errors (Y/N)": "errors", "Error detail": "error_detail",
        "Blocker": "blocker", "Note": "note"},
        dates=("time",), numbers=("listed", "fixed", "requests_in", "requests_closed")),
    "issues": TabSpec("Issues", "id", {
        "Problem ID": "id", "Opened (PT)": "opened", "Severity": "severity", "Problem type": "type",
        "Vendor": "vendor", "What's wrong": "what", "Requests / listings involved": "involved",
        "Suggested fix": "fix", "Owner": "owner", "Status": "status", "Closed (PT)": "closed",
        "Resolution": "resolution"}, dates=("opened", "closed")),
    "ignore": IGNORE,
}
SETTINGS_RANGE = "B5:B15"
SETTINGS_ORDER = ["bot_hours", "sync_days", "quiet_days", "req_yellow", "req_red", "frank_days", "verify_hours",
                  "mirror_days", "err_count", "blockers", "confirm_days"]
DEFAULTS = {"bot_hours": 26, "sync_days": 2, "quiet_days": 4, "req_yellow": 7, "req_red": 21, "frank_days": 3,
            "verify_hours": 24, "mirror_days": 3, "err_count": 2, "blockers": 3, "confirm_days": 30}
CLOSED = ("Listed", "Won't list", "Duplicate")
STORES = (("wdo", "WDO"), ("im", "IM"), ("kos", "KOS"), ("faire", "Faire"))
NO_NEW, NO_DATA = "No new listing in a while", "No listing data yet"


def load(sheet_id: str) -> dict:
    return build(read_tracker(sheet_id, TABS, SETTINGS_RANGE, SETTINGS_ORDER, DEFAULTS))


def _vendor_status(vendor, last_new, old_requests, ignored, today0, days):
    """The Dashboard tab's per-vendor rules, checked in this order."""
    if vendor.watch != "Y":
        return "Not watched", "MUTED"
    if vendor.name in ignored:
        return "Ignored", "MUTED"
    if vendor.confirmed_until and vendor.confirmed_until >= today0:
        return "Confirmed: no new products", "CONFIRMED"
    if not last_new:
        return NO_DATA, "YELLOW"
    if days(last_new) > (vendor.max_days or 30):
        return NO_NEW, "YELLOW"
    if old_requests:
        return "Missing products waiting", "YELLOW"
    return "OK", "OK"


def build(d: SimpleNamespace) -> dict:
    S, now = d.settings, d.now
    hours = lambda when: hours_since(when, now)
    days = lambda when: hours(when) / 24
    today0 = pt_midnight(now)
    ignored = {row.value for row in active_ignores(d) if row.type == "Vendor"}
    names = {vendor.name for vendor in d.vendors}
    open_requests = [q for q in d.requests if q.status not in CLOSED]
    is_new = lambda listing: listing.type in ("New style", "New color")

    vendors = []
    for vendor in d.vendors:
        logs = [listing for listing in d.listings if listing.vendor == vendor.name]
        last_new = latest([vendor.newest_created, latest(listing.listed for listing in logs if is_new(listing))])
        requests = [q for q in open_requests if q.vendor == vendor.name]
        old_requests = [q for q in requests if days(q.requested) > S.req_yellow]
        status, level = _vendor_status(vendor, last_new, old_requests, ignored, today0, days)
        vendors.append(SimpleNamespace(v=vendor, logs=logs, last_new=last_new, requests=requests, status=status,
                                       level=level, log30=sum(1 for listing in logs if days(listing.listed) <= 30)))

    last_run = latest(r.time for r in d.runs)
    last_sync = latest(vendor.last_synced for vendor in d.vendors)
    last_any = latest([*(listing.listed for listing in d.listings), *(vendor.newest_created for vendor in d.vendors)])
    requests_red = [q for q in open_requests if days(q.requested) > S.req_red]
    requests_yellow = [q for q in open_requests if days(q.requested) > S.req_yellow]
    error_runs = [r for r in d.runs if r.errors == "Y" and hours(r.time) <= 24]
    red_issues = [i for i in d.issues if i.severity == "Red" and i.status == "Open"]
    yellow_issues = [i for i in d.issues if i.severity == "Yellow" and i.status == "Open"]
    stale = [x for x in vendors if x.status in (NO_NEW, NO_DATA)]
    waiting_frank = [q for q in open_requests if q.status == "Waiting on Frank" and days(q.status_changed) > S.frank_days]
    unverified = [listing for listing in d.listings if listing.verified != "Y"
                  and hours(listing.listed) > S.verify_hours and days(listing.listed) <= 14]
    bad_store = lambda listing: any(getattr(listing, key) in ("Pending", "Failed") for key, _ in STORES)
    mirror = [listing for listing in d.listings if bad_store(listing)
              and S.mirror_days < days(listing.listed) <= 30]
    photos = [listing for listing in d.listings if listing.tdo_status == "Active"
              and (listing.photos == "N" or listing.stock == "N")]
    blockers = [r for r in d.runs if hours(r.time) <= 24 and r.blocker and r.blocker != "None"]
    unknown = [name for name in (*(q.vendor for q in d.requests), *(listing.vendor for listing in d.listings))
               if name and name not in names]
    unlogged = [x for x in vendors if (x.v.new30 or 0) > x.log30]

    stores_text = lambda listing: ", ".join(f"{label} {getattr(listing, key) or '—'}" for key, label in STORES)
    request_row = lambda q: field(f"{q.id} · {q.vendor}", f"{q.style} · {q.status} · requested {ago(q.requested, now)}")
    listing_row = lambda listing: field(f"{listing.style} · {listing.vendor}",
                                        f"Listed {ago(listing.listed, now)} · {stores_text(listing)} · verified {listing.verified or '—'}")
    vendor_row = lambda x: field(x.v.name, f"Last new product {ago(x.last_new, now)} · Shopify 30d: {count_text(x.v.new30)} · logged 30d: {x.log30}")
    issue_row = lambda i: field(f"{i.id} · {i.owner}", i.what, note=i.fix)
    run_row = lambda r: field(pt_time(r.time), f"{r.routine}: {r.error_detail or r.blocker}")
    C = lambda *args, **kwargs: check(d, *args, **kwargs)
    checks = [
        C("bot_silent", "Listings Bot hasn't run (hours since last run)", "RED", hours(last_run) if last_run else NEVER,
          S.bot_hours, ">", "Check the daily routine is enabled.", unit="h", kind="system"),
        C("sync_stale", "Vendor catalog sync is out of date (days)", "RED", days(last_sync) if last_sync else NEVER,
          S.sync_days, ">", "Bot must refresh Vendors columns G-J from TDO Shopify daily.", unit="d", kind="system"),
        C("quiet", "Days since anything new was listed (store-wide)", "RED", days(last_any) if last_any else NEVER,
          S.quiet_days, ">", "Nothing is getting listed. Check the bot and the request queue.", unit="d", kind="system"),
        C("req_red", "Missing products still not listed (red age)", "RED", len(requests_red), 1, ">=",
          "Oldest requests first.", rows=[request_row(q) for q in requests_red]),
        C("run_errors", "Bot runs with errors (last 24 hours)", "RED", len(error_runs), S.err_count, ">=",
          "Read the Run Log error detail.", rows=[run_row(r) for r in error_runs], kind="system"),
        C("red_issues", "Red problems open on Issues tab", "RED", len(red_issues), 1, ">=", "See the Issues tab.",
          rows=[issue_row(i) for i in red_issues], kind="system"),
        C("stale", "Watched vendors with no new products in their window", "YELLOW", len(stale), 1, ">=",
          "List what's missing, or confirm 'no new products' on the Vendors tab.", rows=[vendor_row(x) for x in stale]),
        C("req_yellow", "Missing products waiting (yellow age)", "YELLOW", len(requests_yellow), 1, ">=",
          "Requests older than the yellow limit.", rows=[request_row(q) for q in requests_yellow]),
        C("frank", "Requests waiting on Frank", "YELLOW", len(waiting_frank), 1, ">=",
          "Decide these so they can be listed.", rows=[request_row(q) for q in waiting_frank]),
        C("unverified", "Listings not read-back verified", "YELLOW", len(unverified), 1, ">=",
          "Bot should confirm each listing with an API read-back.", rows=[listing_row(x) for x in unverified], kind="system"),
        C("mirror", "Listed on TDO but not yet on other stores", "YELLOW", len(mirror), 1, ">=",
          "WDO / IM / KOS / Faire still Pending or Failed.", rows=[listing_row(x) for x in mirror], kind="system"),
        C("photos", "Active listings missing photos or stock", "YELLOW", len(photos), 1, ">=",
          "Rule: activate only with verified photos, stock and key info.", rows=[listing_row(x) for x in photos], kind="system"),
        C("blockers", "Tool blockers (last 24 hours)", "YELLOW", len(blockers), S.blockers, ">=",
          "Run Log 'Blocker' column.", rows=[run_row(r) for r in blockers], kind="system"),
        C("yel_issues", "Yellow problems open on Issues tab", "YELLOW", len(yellow_issues), 1, ">=", "See the Issues tab.",
          rows=[issue_row(i) for i in yellow_issues], kind="system"),
        text_date_check(d),
        C("unknown", "Vendor names not on Vendors tab", "YELLOW", len(unknown), 1, ">=",
          "Add the vendor on Vendors or fix the spelling.",
          rows=[field(name, "not on Vendors tab") for name in dict.fromkeys(unknown)], kind="system"),
        C("unlogged", "Vendors where Shopify shows new products the bot didn't log", "YELLOW", len(unlogged), 1, ">=",
          "The bot listed without logging, or someone listed by hand.", rows=[vendor_row(x) for x in unlogged], kind="system"),
    ]

    def request_detail(q, level):
        waiting = f" · waiting on {q.waiting_on}" if q.waiting_on and q.waiting_on != "Nothing" else ""
        return detail(f"{q.style} · {q.vendor}", q.status + waiting, status=level, fields=[
            field("Request", f"{q.id} · {q.source}"),
            field("Requested", when_text(q.requested, now)),
            field("Reason", q.reason),
            field("Colors / sizes", q.colors),
            field("Units available", count_text(q.units)),
            field("Status changed", when_text(q.status_changed, now)),
            field("Notes", q.notes),
        ], link=link("Open gap sheet / email", q.link))

    def vendor_detail(x):
        v = x.v
        confirmed = f"{pt_date(v.confirmed_until)} by {v.confirmed_by}: {v.confirm_note}" if v.confirmed_until else ""
        latest_logs = sorted(x.logs, key=lambda listing: listing.listed or EPOCH, reverse=True)[:6]
        return detail(v.name, x.status, status="YELLOW" if x.level == "YELLOW" else None, fields=[
            field("Last new product", when_text(x.last_new, now)),
            field("Limit", f"{number_text(v.max_days or 30)} days without a new listing"),
            field("Active products on TDO", count_text(v.active_products)),
            field("New in last 30 days", f"Shopify {count_text(v.new30)} · logged by bot {x.log30}"),
            field("Open requests", len(x.requests)),
            field("Confirmed quiet until", confirmed),
            field("Catalog synced", ago(v.last_synced, now)),
            field("Notes", v.notes),
        ], note=f"Is this right? Tell the Listings Bot either “list what's missing from {v.name}” or "
                f"“confirm no new products from {v.name} until <date>”.",
           table=table("Latest listings", ["Listed (PT)", "Style", "Type", "Status"],
                       [[pt_time(listing.listed), listing.style, listing.type, listing.tdo_status] for listing in latest_logs]))

    def listing_detail(listing, level):
        price = f"${number_text(listing.price)} · {listing.price_rule}" if listing.price else ""
        return detail(f"{listing.style} · {listing.vendor}", listing.title, status=level, fields=[
            field("Listed on TDO", f"{when_text(listing.listed, now)} by {listing.listed_by or '—'}"),
            field("Type / status", f"{listing.type} · {listing.tdo_status}"),
            field("Price", price),
            field("Photos / stock / UPC", f"{listing.photos or '—'} / {listing.stock or '—'} / {listing.upc or '—'}"),
            field("Other stores", " · ".join(f"{label}: {getattr(listing, key) or '—'}" for key, label in STORES)),
            field("Read-back verified", listing.verified),
            field("Request", listing.request_id),
            field("Notes", listing.notes),
        ])

    def request_card(q):
        age = days(q.requested)
        level = "RED" if age > S.req_red else "YELLOW" if age > S.req_yellow else "OK"
        waiting = (f" · waiting on {q.waiting_on}" if q.waiting_on and q.waiting_on != "Nothing"
                   and not q.status.startswith("Waiting") else "")
        return card(f"request:{q.row}", level, q.style, short_ago(q.requested, now), q.status + waiting, key=("request", q.id), tag_text=q.vendor,
                    tags=[tag(f"{count_text(q.units)} units") if q.units else None, tag(q.reason), tag(q.source)],
                    detail_=request_detail(q, level))

    def quiet_card(x):
        age = f"{js_round(days(x.last_new))}d" if x.last_new else "never"
        return card(f"vendor:{x.v.row}", "YELLOW", x.v.name, age, f"{x.status} (limit {number_text(x.v.max_days or 30)}d)", key=("vendor", x.v.name),
                    tags=[tag(f"{len(x.requests)} open requests" if x.requests else "no open requests"),
                          tag(f"Shopify 30d: {count_text(x.v.new30)}")], detail_=vendor_detail(x))

    def store_tag(listing, key, label):
        state = getattr(listing, key)
        if not state or state == "Not needed":
            return None
        if state == "Listed":
            return tag(label, "good")
        return tag(f"{label} {state.lower()}", "bad" if state == "Failed" else "warn")

    def listing_card(listing):
        failed = (any(getattr(listing, key) == "Failed" for key, _ in STORES) or listing.photos == "N"
                  or listing.stock == "N" or (listing.verified != "Y" and hours(listing.listed) > S.verify_hours))
        pending = any(getattr(listing, key) == "Pending" for key, _ in STORES) or listing.verified != "Y"
        level = "RED" if failed else "YELLOW" if pending else "OK"
        return card(f"listing:{listing.row}", level, listing.style, short_ago(listing.listed, now),
                    listing.type + (" · verified" if listing.verified == "Y" else " · not verified"), key=("listing", listing.id), tag_text=listing.vendor,
                    tags=[store_tag(listing, key, label) for key, label in STORES], detail_=listing_detail(listing, level))

    recent7 = sorted((listing for listing in d.listings if days(listing.listed) <= 7), key=lambda listing: listing.listed, reverse=True)
    shown = f" (15 of {len(recent7)})" if len(recent7) > 15 else ""
    columns = [
        column("missing", "Missing products to list", "Open listing requests, oldest first",
               "Nothing waiting to be listed", "bad",
               [request_card(q) for q in sorted(open_requests, key=lambda q: q.requested or EPOCH)]),
        column("quiet", "Vendors gone quiet", "No new product within the vendor's limit",
               "Every watched vendor has something new", "warn",
               [quiet_card(x) for x in sorted(stale, key=lambda x: x.last_new or EPOCH)]),
        column("system", "Fix the system", "Bot, sync, store and data problems", "Bot and stores in sync", "info",
               system_cards(checks)),
        column("recent", "Recently listed", f"Last 7 days, newest first{shown}, with other-store status",
               "Nothing listed in the last 7 days", "good", [listing_card(listing) for listing in recent7[:15]]),
    ]

    watched = [x for x in vendors if x.level != "MUTED"]
    current = [x for x in watched if x.level in ("OK", "CONFIRMED")]
    quiet_or_muted = [x for x in vendors if x.level in ("MUTED", "CONFIRMED")]
    nums = [
        (sum(1 for listing in d.listings if days(listing.listed) <= 7), "listed in 7 days"),
        (len(open_requests), "missing to list"),
        (sum(1 for q in open_requests if q.status == "Waiting on Frank"), "waiting on you"),
        (f"{len(current)}/{len(watched)}", "vendors current"),
        (f"{max(0, math.floor(days(last_any)))}d" if last_any else "—", "since last listing"),
        (sum(1 for i in d.issues if i.status == "Open"), "open problems"),
    ]
    bots = [
        (last_run is not None and hours(last_run) <= S.bot_hours,
         f"Listings Bot {'ran ' + ago(last_run, now) if last_run else 'never logged'}"),
        (last_sync is not None and days(last_sync) <= S.sync_days,
         f"Shopify catalog sync {ago(last_sync, now) if last_sync else 'never'}"),
    ]
    return build_model(
        "listings", TITLE, d, checks, ok_title="You're good",
        ok_text="Listing regularly, nothing missing, every watched vendor is current.",
        nums=[(count_text(value) if isinstance(value, int) else value, label) for value, label in nums],
        bots=bots, columns=columns,
        footer_summary=f"{len(quiet_or_muted)} vendors confirmed quiet, not watched or ignored",
        footer=[{"name": x.v.name,
                 "status": x.status + (f" until {pt_date(x.v.confirmed_until)}" if x.level == "CONFIRMED" else ""),
                 "tone": "good" if x.level == "CONFIRMED" else "muted"} for x in quiet_or_muted],
    )
