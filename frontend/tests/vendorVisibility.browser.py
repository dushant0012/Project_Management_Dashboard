"""Listing vendor visibility/backdrop regressions; all requests are intercepted."""
import json
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from playwright.sync_api import expect, sync_playwright

frontend = Path(__file__).resolve().parents[1]
output = frontend.parent / "outputs" / "vendor-visibility-check"
output.mkdir(parents=True, exist_ok=True)
bundle = output / "fixture.js"
if "--reuse" not in sys.argv:
    fixture = """
import React from 'react';
import {createRoot} from 'react-dom/client';
import {Provider} from 'react-redux';
import {MemoryRouter} from 'react-router-dom';
import {store} from './src/store';
import {DashboardMenuProvider} from './src/context/DashboardMenuContext';
import VendorTrackerPage from './src/pages/VendorTrackerPage';
import './src/index.css';
const user=JSON.parse(localStorage.getItem('tdo_user'));
createRoot(document.getElementById('root')).render(<Provider store={store}><MemoryRouter><DashboardMenuProvider sessionKey="visibility-test"><main style={{padding:16,height:'100vh',marginLeft:innerWidth>768?520:60}}><div id="vendor-tracker-actions-slot"/><VendorTrackerPage embedded listingMaintenance canSync={!location.search.includes('readonly')} tableUser={user}/></main></DashboardMenuProvider></MemoryRouter></Provider>);
"""
    builder = """
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
await build({stdin:{contents:readFileSync(0,'utf8'),resolveDir:process.cwd(),loader:'tsx'},outfile:process.argv[1],bundle:true,format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{}','import.meta.hot':'undefined'},plugins:[{name:'fixture-route-catalog',setup(builder){builder.onResolve({filter:/dashboardPages$/},()=>({path:'pages',namespace:'fixture'}));builder.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const installedPageNames=new Set(); export function prefetchDashboardPage(){} export function dashboardPage(){return null}',loader:'js'}));}}],loader:{'.svg':'dataurl','.png':'dataurl'},logLevel:'warning'});
"""
    subprocess.run(["node", "--input-type=module", "-e", builder, str(bundle)], input=fixture, text=True, cwd=frontend, check=True)
    subprocess.run(["node", "node_modules/tailwindcss/lib/cli.js", "-i", str(bundle.with_suffix(".css")), "-o", str(output / "styles.css"), "--content", "./src/**/*.{ts,tsx}"], cwd=frontend, check=True, capture_output=True)
# shortcut: --reuse keeps the last bundle; omit it after application changes.
javascript = bundle.read_text(encoding="utf-8")
css = (output / "styles.css").read_text(encoding="utf-8")
selected = set(sys.argv[1:]) - {"--reuse"} or {"116", "117", "119", "122", "152", "153", "154"}
assert selected <= {"116", "117", "119", "122", "152", "153", "154"}, selected
hidden_key, columns_key = "vendor_tracker.hidden_vendors", "vendor_tracker.workflow_columns.v2"
names = ["Adora Design", "Aidan Mattox", "Amarra"]
rows = [{"sheet_row": index + 2, "vendor": name, "active_products": 10, "available_inventory": 20, "notes": ""} for index, name in enumerate(names)]
tracker = {"rows": rows, "source": {"synced_at": "2026-11-18T06:00:00Z", "url": "https://example.test/sheet"}}
metrics = [{"vendor": name, "total_styles": 10, "total_inventory": 20, "new_in_period": index + 1, "inventory_added_in_period": 10, "last_inventory_updated": "2026-11-18", "last_listing_date": "2026-11-18"} for index, name in enumerate(names)]
state = {"delay": "116" in selected, "fail_preference": False, "fail_snapshot": False, "cold_metrics": False, "hidden": names + [" ADORA DESIGN ", "Retired vendor", None, 42]}
metric_reads = {}
pending, writes, errors = [], [], []

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(channel="msedge", headless=True)
    page = browser.new_page(viewport={"width": 1366, "height": 900})
    page.clock.set_fixed_time(datetime(2026, 11, 18, 6, tzinfo=timezone.utc))
    page.add_init_script("""if(!localStorage.getItem('tdo_user')) {
        localStorage.setItem('tdo_user',JSON.stringify({id:1,role:'admin'}));
        localStorage.setItem('tdo_token','fixture');
        localStorage.setItem('vendor_tracker.hidden_vendors',JSON.stringify(['Adora Design','Aidan Mattox','Amarra']));
        localStorage.setItem('vendor_tracker.hidden_vendors::u:1',JSON.stringify({invalid:true}));
    }""")
    page.add_init_script(f"localStorage.setItem('vendor_tracker.local_cache', {json.dumps(json.dumps(tracker))})")
    page.on("pageerror", lambda error: errors.append(str(error)))

    def snapshot(data, refreshing=False):
        return {"data": data, "snapshot": {"updated_at": "2026-11-18T06:00:00Z" if data else None, "refreshing": refreshing, "stale": data is None, "error": None}}

    def respond(route):
        path = unquote(urlparse(route.request.url).path)
        if path == "/fixture.js":
            return route.fulfill(body=javascript, content_type="text/javascript")
        if path == "/fixture.css":
            return route.fulfill(body=css, content_type="text/css")
        if not path.startswith("/api/"):
            return route.fulfill(body='<html class="light" data-theme="light"><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script src="/fixture.js"></script></html>', content_type="text/html")
        assert route.request.method == "GET" or path.startswith("/api/preferences/") or path == "/api/operations/vendor-tracker/sync", "Only mocked preferences and the fixture sync may be written"
        result = {}
        if path == "/api/operations/vendor-tracker/sync":
            result = tracker
        elif path.startswith("/api/preferences/"):
            key = path.rsplit("/", 1)[1]
            if route.request.method != "GET":
                value = route.request.post_data_json["value"]
                if key in (hidden_key, columns_key):
                    writes.append((key, value))
                if key == hidden_key:
                    state["hidden"] = value
                return route.fulfill(json={"value": value})
            if key == hidden_key and state["delay"]:
                pending.append(route)
                return
            if key == hidden_key and state["fail_preference"]:
                return route.fulfill(status=500, json={"detail": "Fixture preference failure"})
            result = {"value": state["hidden"] if key == hidden_key else None}
        elif "vendor-tracker/product-errors-snapshot" in path:
            result = snapshot(tracker)
        elif "/listing/vendor-sync/product-errors" in path:
            if state["cold_metrics"]:
                params = parse_qs(urlparse(route.request.url).query)
                assert params.get("refresh") == ["false"], params
                days = params["days"][0]
                metric_reads[days] = metric_reads.get(days, 0) + 1
                if metric_reads[days] <= 2:
                    return route.fulfill(json=snapshot(None, refreshing=metric_reads[days] == 2))
                return route.fulfill(json=snapshot({"vendors": [dict(row, new_in_period=row["new_in_period"] * int(days)) for row in metrics]}))
            if state["fail_snapshot"]:
                return route.fulfill(status=500, json={"detail": "Fixture snapshot failure"})
            result = snapshot({"vendors": metrics})
        elif path.endswith("/missing-items/vendors"):
            result = {"vendors": [{"vendor": name, "total": 5} for name in names]}
        elif path.endswith("/missing-items/sources"):
            result = {"sources": [{"vendor": name, "is_tracked": True, "competitor_inventory": 20} for name in names]}
        elif "panel-columns" in path:
            result = {"columns": [], "values": {}, "can_edit": True}
        elif path.endswith("/dashboard-menu"):
            result = {"dashboards": [], "capabilities": [], "revision": 1}
        return route.fulfill(json=result)

    page.route("**/*", respond)
    vendor_button = page.get_by_role("button", name=re.compile(r"^Vendors"))
    table = page.locator("table").first

    if "116" in selected:
        page.goto("http://localhost/")
        expect(page.get_by_text("Loading vendor visibility…", exact=True)).to_be_visible()
        expect(table.get_by_role("cell", name=names[0], exact=True)).to_have_count(0)
        assert not writes, writes
        assert pending, "Expected a delayed visibility preference request"
        state["delay"] = False
        for route in pending:
            route.fulfill(json={"value": state["hidden"]})
        pending.clear()
        expect(page.get_by_text("0 of 3 vendors shown - 3 hidden", exact=True)).to_be_visible()
        expect(page.get_by_text("All vendors are hidden by your visibility settings.", exact=False)).to_be_visible()
        expect(page.get_by_role("button", name="Show all vendors", exact=True)).to_be_in_viewport()
        page.screenshot(path=str(output / "BUG-116-all-hidden.png"))
        vendor_button.click()
        scrim = page.locator(".tdo-dialog-scrim")
        expect(scrim.get_by_text("0 shown - 3 hidden", exact=True)).to_be_visible()
        expect(scrim.get_by_role("checkbox")).to_have_count(3)
        expect(scrim.get_by_role("button", name="Show all", exact=True)).to_be_visible()
        scrim.get_by_role("button", name="Done", exact=True).click()
        with page.expect_response(lambda response: response.request.method == "PUT" and response.url.endswith(hidden_key) and response.request.post_data_json["value"] == []):
            page.get_by_role("button", name="Show all vendors", exact=True).click()
        expect(table.get_by_role("cell", name=names[0], exact=True)).to_be_visible()
        expect(page.get_by_text("3 of 3 vendors shown", exact=True)).to_be_visible()
        for days in (7, 30, 60, 90):
            page.get_by_role("button", name=f"{days}d", exact=True).click()
            expect(page.get_by_text(f"Listed ({days}d)", exact=True).locator("..").get_by_text("6", exact=True)).to_be_visible()
        page.screenshot(path=str(output / "BUG-116-restored.png"))
        with page.expect_response(lambda response: response.request.method == "PUT" and response.url.endswith(hidden_key) and response.request.post_data_json["value"] == ["adora design"]):
            page.get_by_role("button", name=f"Hide {names[0]} from this table", exact=True).click()
        # Finish this page's debounced saves before counting writes from the failed-read case below.
        with page.expect_response(lambda response: response.request.method == "PUT" and response.url.endswith(columns_key)):
            page.reload()
        expect(page.get_by_text("2 of 3 vendors shown - 1 hidden", exact=True)).to_be_visible()
        expect(table.get_by_role("cell", name=names[0], exact=True)).to_have_count(0)
        state["fail_snapshot"] = True
        page.clock.set_fixed_time(datetime(2026, 11, 18, 6, 2, tzinfo=timezone.utc))
        with page.expect_response(lambda response: "/listing/vendor-sync/product-errors" in response.url and response.status == 500):
            page.get_by_role("button", name="Sync sheet", exact=True).click()
        expect(table.get_by_role("cell", name=names[1], exact=True)).to_be_visible()
        expect(page.get_by_text("Some updates failed. Last successful values are retained.", exact=True)).to_be_visible()
        state["fail_snapshot"], state["fail_preference"] = False, True
        previous_writes = len(writes)
        page.reload()
        expect(page.get_by_role("alert")).to_contain_text("Saved visibility settings could not be loaded")
        expect(page.get_by_text("2 of 3 vendors shown - 1 hidden", exact=True)).to_be_visible()
        page.wait_for_timeout(400)  # Past the 250ms save debounce: a failed read must never overwrite server preferences.
        assert len(writes) == previous_writes, writes[previous_writes:]
        page.evaluate("localStorage.setItem('tdo_user',JSON.stringify({id:2,role:'admin'}))")
        page.reload()
        expect(page.get_by_role("alert")).to_be_visible()
        expect(page.get_by_text("3 of 3 vendors shown", exact=True)).to_be_visible()
        assert page.evaluate("JSON.parse(localStorage.getItem('vendor_tracker.hidden_vendors::u:1'))") == ["adora design"]
        page.screenshot(path=str(output / "BUG-116.png"))
        print("BUG-116 PASS: delayed hydration, valid counts, Show all, dates, reload, failed reads/refresh, user isolation", flush=True)

    if selected & {"117", "122"}:
        state["delay"], state["fail_preference"], state["fail_snapshot"] = False, False, False
        for width, theme, sidebar in ((1366, "light", 210), (1366, "dark", 60), (390, "light", 60), (390, "dark", 60)):
            state["hidden"] = []
            page.set_viewport_size({"width": width, "height": 900})
            page.goto("http://localhost/")
            page.evaluate("({theme,sidebar}) => {document.documentElement.className=theme;document.documentElement.dataset.theme=theme;document.documentElement.style.setProperty('--tdo-sidebar-w',sidebar+'px')}", {"theme": theme, "sidebar": sidebar})
            expect(vendor_button).to_be_enabled()
            vendor_button.click()
            scrim = page.locator(".tdo-dialog-scrim")
            expect(scrim.get_by_role("heading", name="Choose visible vendors", exact=True)).to_be_visible()
            color = scrim.evaluate("e => getComputedStyle(e).backgroundColor")
            assert color.startswith("rgba(") and 0 < float(color.rstrip(")").split(",")[-1]) < 1, color
            for utility in ("bg-slate-900/60", "bg-slate-950/60"):
                assert scrim.evaluate("(e,utility) => {e.classList.add(utility);const color=getComputedStyle(e).backgroundColor;e.classList.remove(utility);return color}", utility) == color
            if theme == "light":
                photo_color = page.evaluate("""() => {
                    const overlay = document.createElement('div'), caption = document.createElement('div');
                    overlay.className = 'tdo-pdp-image-overlay'; caption.className = 'bg-black/80';
                    overlay.append(caption); document.body.append(overlay);
                    const color = getComputedStyle(caption).backgroundColor; overlay.remove(); return color;
                }""")
                assert photo_color == "rgba(0, 0, 0, 0.8)", photo_color
            assert abs(scrim.bounding_box()["x"] - sidebar) < 1
            expect(scrim.get_by_text("3 shown - 0 hidden", exact=True)).to_be_visible()
            expect(scrim.get_by_role("button", name="Show all", exact=True)).to_have_count(0)
            scrim.get_by_placeholder("Find vendor...").fill("adora")
            expect(scrim.get_by_role("checkbox")).to_have_count(1)
            expect(scrim.get_by_text("1 shown - 0 hidden", exact=True)).to_be_visible()
            expect(scrim.get_by_role("button", name="Show all", exact=True)).to_have_count(0)
            page.screenshot(path=str(output / f"vendor-search-count-{theme}-{width}.png"))
            scrim.get_by_role("checkbox").uncheck()
            expect(scrim.get_by_text("0 shown - 1 hidden", exact=True)).to_be_visible()
            scrim.get_by_role("button", name="Show all", exact=True).click()
            expect(scrim.get_by_role("checkbox")).to_be_checked()
            expect(scrim.get_by_text("1 shown - 0 hidden", exact=True)).to_be_visible()
            expect(scrim.get_by_role("button", name="Show all", exact=True)).to_have_count(0)
            scrim.get_by_placeholder("Find vendor...").fill("ma")
            expect(scrim.get_by_role("checkbox")).to_have_count(2)
            expect(scrim.get_by_text("2 shown - 0 hidden", exact=True)).to_be_visible()
            expect(scrim.get_by_role("button", name="Show all", exact=True)).to_have_count(0)
            scrim.get_by_role("checkbox").first.uncheck()
            expect(scrim.get_by_text("1 shown - 1 hidden", exact=True)).to_be_visible()
            expect(scrim.get_by_role("button", name="Show all", exact=True)).to_be_visible()
            scrim.get_by_placeholder("Find vendor...").fill("adora")
            expect(scrim.get_by_text("1 shown - 0 hidden", exact=True)).to_be_visible()
            expect(scrim.get_by_role("button", name="Show all", exact=True)).to_have_count(0)
            scrim.get_by_placeholder("Find vendor...").clear()
            expect(scrim.get_by_text("2 shown - 1 hidden", exact=True)).to_be_visible()
            expect(scrim.get_by_role("button", name="Show all", exact=True)).to_be_visible()
            scrim.get_by_placeholder("Find vendor...").fill("ma")
            scrim.get_by_role("checkbox").first.check()
            expect(scrim.get_by_text("2 shown - 0 hidden", exact=True)).to_be_visible()
            expect(scrim.get_by_role("button", name="Show all", exact=True)).to_have_count(0)
            if "122" in selected:
                scrim.get_by_placeholder("Find vendor...").fill("no-matching-vendor")
                expect(scrim.get_by_role("checkbox")).to_have_count(0)
                expect(scrim.get_by_role("button", name="Show all", exact=True)).to_have_count(0)
                expect(scrim.get_by_text(re.compile(r"\d+ shown - \d+ hidden"))).to_have_count(0)
                expect(scrim.get_by_text("No vendors match your search.", exact=True)).to_be_visible()
                page.screenshot(path=str(output / f"BUG-122-{theme}-{width}.png"))
                scrim.get_by_placeholder("Find vendor...").fill("  ADORA  ")
                expect(scrim.get_by_role("checkbox")).to_have_count(1)
                expect(scrim.get_by_role("button", name="Show all", exact=True)).to_have_count(0)
                expect(scrim.get_by_text("1 shown - 0 hidden", exact=True)).to_be_visible()
                expect(scrim.get_by_text("No vendors match your search.", exact=True)).to_have_count(0)
            scrim.get_by_placeholder("Find vendor...").clear()
            expect(scrim.get_by_role("checkbox")).to_have_count(3)
            expect(scrim.get_by_text("3 shown - 0 hidden", exact=True)).to_be_visible()
            expect(scrim.get_by_role("button", name="Show all", exact=True)).to_have_count(0)
            page.screenshot(path=str(output / f"BUG-117-{theme}-{width}.png"))
            scrim.get_by_role("button", name="Done", exact=True).click()
            expect(scrim).to_have_count(0)
            expect(page.get_by_text("3 of 3 vendors shown", exact=True)).to_be_visible()
            vendor_button.click()
            scrim.get_by_role("button", name="Done", exact=True).click()
        if "117" in selected:
            print("BUG-117 PASS: translucent light/dark backdrop, desktop/mobile, sidebar offsets and vendor controls", flush=True)
        if "122" in selected:
            print("BUG-122 PASS: no-match searches hide counts/Show all; matching/cleared searches restore controls in both themes and sizes", flush=True)
    if "119" in selected:
        state.update(delay=False, fail_preference=False, fail_snapshot=False, hidden=[], cold_metrics=True)
        page.set_viewport_size({"width": 1366, "height": 900})
        page.evaluate("localStorage.setItem('vendorTracker.reportingDays::u:'+JSON.parse(localStorage.getItem('tdo_user')).id,'14')")
        page.goto("http://localhost/?readonly")
        expect(page.get_by_role("button", name="Sync sheet", exact=True)).to_be_disabled()
        expect(table.get_by_role("cell", name=names[0], exact=True)).to_be_visible()
        for days in (14, 7, 30, 60, 90):
            page.get_by_role("button", name=f"{days}d", exact=True).click()
            card = page.get_by_text(f"Listed ({days}d)", exact=True).locator("..")
            if days != 14:
                expect(card.get_by_text("Loading…", exact=True)).to_be_visible()
            expect(card.get_by_text(str(6 * days), exact=True)).to_be_visible(timeout=7000)
            assert metric_reads[str(days)] == 3, metric_reads
        page.screenshot(path=str(output / "BUG-119.png"))
        before = metric_reads["90"]
        page.reload()
        expect(page.get_by_text("Listed (90d)", exact=True).locator("..").get_by_text("540", exact=True)).to_be_visible()
        assert metric_reads["90"] == before + 1, metric_reads
        print("BUG-119 PASS: cold ranges poll read-only, legacy 14d loads, range values stay isolated, warm reload uses one read", flush=True)
    if "153" in selected:
        state.update(delay=False, fail_preference=False, fail_snapshot=False, hidden=[], cold_metrics=False)
        styles_key = "vendorTracker.columnStyles::u:1"
        emoji_styles = {"vendor:vendor": {"emoji": "\u274c"}, "vendor:competitor_inventory": {"emoji": "\U0001f4e6"}}
        page.add_init_script(f"""if(!sessionStorage.getItem('vendor-fixture.emoji-seeded')) {{
            localStorage.setItem('{styles_key}', JSON.stringify({json.dumps(emoji_styles)}));
            sessionStorage.setItem('vendor-fixture.emoji-seeded', 'true');
        }}""")
        page.set_viewport_size({"width": 1366, "height": 900})
        page.goto("http://localhost/")
        vendor_header = table.locator('th[data-col="vendor"]')
        expect(vendor_header).to_contain_text("\u274c")
        expect(vendor_header.locator('button').first).to_have_css("border-top-width", "0px")
        page.screenshot(path=str(output / "BUG-153-saved-emoji-before.png"))
        page.get_by_role("button", name="Columns", exact=True).click()
        columns = page.get_by_role("dialog", name="Visible columns", exact=True)
        columns.get_by_title("Emoji: \u274c (click to change)", exact=True).click()
        columns.get_by_role("button", name="Clear emoji", exact=True).click()
        expect(vendor_header.locator('button').first).to_have_text("Vendor")
        styles = page.evaluate("key=>JSON.parse(localStorage.getItem(key))", styles_key)
        assert not styles["vendor:vendor"].get("emoji")
        assert styles["vendor:competitor_inventory"]["emoji"] == "\U0001f4e6"
        page.keyboard.press("Escape")
        page.reload()
        expect(vendor_header.locator('button').first).to_have_text("Vendor")
        expect(vendor_header.locator('button').first).to_have_css("border-top-width", "0px")
        expect(table.locator('th[data-col="competitor_inventory"]')).to_contain_text("\U0001f4e6")
        page.screenshot(path=str(output / "BUG-153-saved-emoji-cleared.png"))
        print("BUG-153 QA PASS: existing Clear emoji removes the saved cross and persists; inner border is already absent and other emoji preferences survive", flush=True)
    if selected & {"152", "154"}:
        state.update(delay=False, fail_preference=False, fail_snapshot=False, hidden=[], cold_metrics=False)
        page.set_viewport_size({"width": 1366, "height": 900})
        page.goto("http://localhost/")
        expect(table.get_by_role("cell", name=names[0], exact=True)).to_be_visible()
        expect(table.get_by_role("cell", name="Gaps found", exact=True).first).to_be_visible()
        vendor_header = table.locator('th[data-col="vendor"]')
        expect(vendor_header.locator('button').first).to_have_css("border-top-width", "0px")
        expect(vendor_header.locator('button').first).to_have_text("Vendor")
        page.screenshot(path=str(output / "BUG-153-default-header.png"))
        table.get_by_role("cell", name=names[0], exact=True).click()
        popup = page.get_by_role("dialog")
        expect(popup).to_be_visible()
        tabs = popup.get_by_role("tablist", name="Sections", exact=True)
        if "152" in selected:
            expect(tabs).to_have_class(re.compile(r"product-popup-tabs"))
            for tab in tabs.get_by_role("tab").all():
                expect(tab.locator("svg")).to_have_count(1)
            expect(tabs.get_by_role("tab", name="Overview", exact=True)).to_have_attribute("aria-selected", "true")
        for theme, muted in (("light", "rgb(100, 105, 117)"), ("dark", "rgb(168, 170, 178)")):
            page.evaluate("theme=>{document.documentElement.className=theme;document.documentElement.dataset.theme=theme}", theme)
            if "154" in selected:
                tabs.get_by_role("tab", name="Sources", exact=True).click()
                expect(popup.locator("dl dd")).to_have_count(5)
                for value in popup.locator("dl dd").all():
                    expect(value).to_have_css("color", muted)
                    expect(value).to_have_css("font-weight", "500")
            for width in (1366, 390):
                page.set_viewport_size({"width": width, "height": 900})
                assert popup.evaluate("node=>node.scrollWidth<=node.clientWidth+1"), "Vendor popup must keep overflow within its tabs"
                page.screenshot(path=str(output / f"BUG-152-154-{theme}-{width}.png"))
        page.keyboard.press("Escape")
        expect(popup).to_have_count(0)
        print("BUG-152/154 PASS: Product tabs/icons, uniform metric text, light/dark and desktop/mobile", flush=True)
    assert not errors, errors
    browser.close()
