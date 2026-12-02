"""Real custom-template modal checks; all API and media requests are intercepted."""
import json
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect, sync_playwright

frontend = Path(__file__).resolve().parents[3]
output = frontend.parent / "outputs" / "ads-template-check"
output.mkdir(parents=True, exist_ok=True)
campaign = {"_row_id": "campaign-row", "Campaign ID": "c1", "Campaign": "Campaign Alpha", "Level": "Campaign",
            "Status": "ACTIVE", "Spend": "30", "Purchases": "3", "Purchase Value": "90", "ROAS": "3", "_Ads Record Type": "ads", "_Ads Currency": "EUR"}
data = {"id": "ads-fixture", "title": "Ads", "template_type": "ads", "data_source_id": "ads", "source_type": "database",
        "sheet_url": "", "tab_name": "", "sources": [], "database_config": {"columns": [{"name": key, "type": "text"} for key in campaign], "default_filters": {}},
        "filter_config": {"columns": [], "default_filters": {}}, "active_source_id": None,
        "headers": list(campaign), "columns": [], "column_types": {}, "rows": [campaign], "filter_options": {},
        "source_total_rows": 1, "total_rows": 1, "page": 1, "limit": 50, "total_pages": 1,
        "tools_config": {key: True for key in ("search", "filter", "table", "columns", "sorting", "pagination")},
        "updated_at": "2026-11-17", "reach_out_users": []}
workspace = {"tabs_by_source": {"database": [{"id": "custom-notes", "label": "Notes", "visible": True, "order": 1,
              "contents": [{"id": "notes-content", "kind": "notes", "label": "Notes", "source_column": "", "order": 0}]}]}, "charts": []}
workspace["product_tabs"] = [{"id": tab, "label": label, "columns": list(campaign)} for tab, label in
                             (("overview", "Overview"), ("conversions", "Conversions"), ("order-tracking", "Order Tracking"))]
ads = [{"id": f"a{index}", "campaign_id": "c1", "adset_id": "s1" if index < 3 else "s2", "adset_name": "Same set name",
        "name": f"Creative {index}", "spend": 10, "purchases": 1, "purchase_value": 30, "impressions": 100, "clicks": 10,
        "effective_status": "ACTIVE", "landing_page_url": "https://example.test/landing"} for index in (1, 2, 3)]

with tempfile.TemporaryDirectory(prefix="ads-template-", dir=output) as temporary:
    bundle = Path(temporary) / "fixture.js"
    css_file = Path(temporary) / "fixture.css"
    subprocess.run(["node", str(Path(__file__).with_name("adsTemplate.fixture.mjs")), str(bundle)], cwd=frontend, check=True)
    subprocess.run(["node", "node_modules/tailwindcss/lib/cli.js", "-i", "src/index.css", "-o", str(css_file)], cwd=frontend, check=True)
    javascript, css = bundle.read_text(encoding="utf-8"), css_file.read_text(encoding="utf-8")
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel="msedge", headless=True)
        page = browser.new_page(viewport={"width": 1366, "height": 900})
        page.add_init_script("localStorage.setItem('tdo_token','fixture'); sessionStorage.setItem('custom-page:ads-fixture:active-tab','overview');")
        errors, saves, tag_state, content_state, requests = [], [], {}, {}, []
        hierarchy_failure = [True]
        page.on("pageerror", lambda error: (errors.append(str(error)), print("Browser error:", ascii(str(error)))))

        def respond(route):
            parsed = urlparse(route.request.url)
            path, query, method = parsed.path, parse_qs(parsed.query), route.request.method
            requests.append(f"{method} {path}")
            if path == "/fixture.js":
                return route.fulfill(body=javascript, content_type="text/javascript; charset=utf-8")
            if path == "/fixture.css":
                return route.fulfill(body=css, content_type="text/css; charset=utf-8")
            if not path.startswith("/api/"):
                return route.fulfill(body='<meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><style>html,body,#root{height:100%;margin:0}</style><div id="root"></div><script src="/fixture.js"></script>', content_type="text/html; charset=utf-8")
            result = {}
            if path.endswith("/workspace"):
                result = {"config": workspace}
            elif path.endswith("/ads-hierarchy"):
                if hierarchy_failure[0]:
                    hierarchy_failure[0] = False
                    return route.fulfill(status=502, json={"detail": "Campaign report temporarily unavailable"})
                result = {"ads": ads, "start": "2026-10-19", "end": "2026-11-17"}
            elif path.endswith("/tag-catalog"):
                payload = route.request.post_data_json if method == "PUT" else None
                record = payload["record_key"] if payload else query["record_key"][0]
                if payload:
                    saves.append(payload)
                    tag_state[record] = payload["selected_tags"]
                result = {"exists": True, "record_exists": True, "tab_name": "Tags", "source_id": "database",
                          "categories": [{"name": "Campaign labels", "tags": ["Review"]}], "selected_tags": tag_state.get(record, [])}
            elif path.endswith("/row-content"):
                if method == "PUT":
                    payload = route.request.post_data_json
                    content_state.setdefault(payload["row_id"], {})[payload["content_id"]] = {"value": payload["value"]}
                    result = {"ok": True}
                else:
                    result = {"items": content_state.get(query["row_id"][0], {})}
            elif path.endswith("/connection-catalog"):
                result = {"providers": [], "page_presets": [], "data_sources": []}
            elif path.endswith("/connections"):
                result = []
            elif path.endswith("/task-management/connection"):
                result = {"connection_key": "fixture"}
            elif path.endswith("/task-management/board"):
                result = {"tasks": [], "lists": [], "me": {"can_create": False}}
            elif path.endswith("/data") or path == "/api/custom-pages/ads-fixture":
                result = data
            return route.fulfill(json=result)

        page.route("**/*", respond)
        page.goto("http://ads-template.test/")
        page.get_by_role("button", name="Ads", exact=True).last.click()
        try:
            page.get_by_role("button", name="Campaign Alpha", exact=True).press("Enter", timeout=10000)
        except Exception:
            print("Fixture requests:", requests)
            print("Fixture body:", page.locator("body").inner_text()[:3000])
            print("Fixture tabs:", page.evaluate("Object.fromEntries(Object.entries(sessionStorage))"))
            page.screenshot(path=str(output / "failure.png"))
            raise
        dialog = page.get_by_role("dialog")
        expect(dialog).to_be_visible()
        expect(dialog.get_by_role("alert")).to_contain_text("Campaign report temporarily unavailable")
        dialog.get_by_role("button", name="Retry", exact=True).press("Enter")
        expect(dialog.get_by_role("table", name="Ad sets").locator("tbody tr")).to_have_count(2)
        for label in ("All Tags", "Work", "Subtasks", "Checklist", "Files & Sheets", "Activity", "Notes"):
            expect(dialog.get_by_role("tab", name=label, exact=True)).to_have_count(1)
        dialog.get_by_role("tab", name="Notes", exact=True).click()
        dialog.get_by_placeholder("Write a note...").fill("Campaign-only note")
        with page.expect_response(lambda response: response.url.split("?")[0].endswith("/row-content") and response.request.method == "PUT"):
            dialog.get_by_placeholder("Write a note...").press("Control+Enter")
        dialog.get_by_role("tab", name="All Tags", exact=True).click()
        with page.expect_response(lambda response: response.url.split("?")[0].endswith("/tag-catalog") and response.request.method == "PUT"):
            dialog.get_by_role("checkbox", name="Review", exact=True).check()
        dialog.get_by_role("tab", name="Info", exact=True).click()
        dialog.get_by_role("table", name="Ad sets").get_by_role("button", name="Same set name", exact=True).first.press("Enter")
        expect(dialog.get_by_role("table", name="Ads").locator("tbody tr")).to_have_count(2)
        dialog.get_by_role("tab", name="Notes", exact=True).click()
        expect(dialog.get_by_text("Campaign-only note", exact=True)).to_have_count(0)
        dialog.get_by_role("tab", name="All Tags", exact=True).click()
        expect(dialog.get_by_role("checkbox", name="Review", exact=True)).not_to_be_checked()
        with page.expect_response(lambda response: response.url.split("?")[0].endswith("/tag-catalog") and response.request.method == "PUT"):
            dialog.get_by_role("checkbox", name="Review", exact=True).check()
        dialog.get_by_role("tab", name="Info", exact=True).click()
        dialog.get_by_role("button", name="Creative 1", exact=True).click()
        expect(dialog.get_by_role("link", name="Open landing page")).to_be_visible()
        dialog.get_by_role("tab", name="All Tags", exact=True).click()
        expect(dialog.get_by_role("checkbox", name="Review", exact=True)).not_to_be_checked()
        dialog.get_by_role("tab", name="Info", exact=True).click()
        page.screenshot(path=str(output / "ad-details.png"))
        dialog.get_by_role("navigation", name="Campaign hierarchy").get_by_role("button", name="Campaign Alpha", exact=True).click()
        dialog.get_by_role("tab", name="Notes", exact=True).click()
        expect(dialog.get_by_text("Campaign-only note", exact=True)).to_be_visible()
        dialog.get_by_role("tab", name="All Tags", exact=True).click()
        expect(dialog.get_by_role("checkbox", name="Review", exact=True)).to_be_checked()
        assert {save["record_key"] for save in saves} == {"campaign-row", "campaign-row:adset:s1"}, saves
        page.keyboard.press("Escape")
        expect(dialog).to_have_count(0)
        page.set_viewport_size({"width": 390, "height": 844})
        page.get_by_text("Campaign Alpha", exact=True).first.click()
        expect(dialog.get_by_role("table", name="Ad sets")).to_be_visible()
        expect(dialog.get_by_role("table", name="Ad sets").get_by_role("button", name="Same set name", exact=True).first).to_be_in_viewport()
        box = dialog.bounding_box()
        assert box and box["x"] >= 0 and box["x"] + box["width"] <= 391, box
        page.screenshot(path=str(output / "campaign-mobile.png"))
        assert not errors, errors
        browser.close()
        print("Ads modal hierarchy, tabs, isolated tags, breadcrumbs, close, and mobile checks passed.")
