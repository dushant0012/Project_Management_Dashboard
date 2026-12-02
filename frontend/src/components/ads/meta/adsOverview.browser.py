"""Browser regression check using local source and intercepted fixtures; never calls Meta."""
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urlparse, unquote

from playwright.sync_api import sync_playwright, expect


frontend = Path(__file__).resolve().parents[4]
EURO, DASH = "\N{EURO SIGN}", "\N{EM DASH}"
THUMBNAIL = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"
fixture_auth = "localStorage.setItem('tdo_token','fixture-only');localStorage.setItem('tdo_user',JSON.stringify({id:1,name:'Fixture User',role:location.search.includes('editor')?'user':'admin'}));"
campaigns = [
    {"id": "c1", "name": "Alpha Campaign", "spend": 120, "purchases": 4, "purchase_value": 400, "impressions": 10000, "clicks": 300, "reach": 8000, "effective_status": "ACTIVE"},
    {"id": "c2", "name": "Beta Paused", "spend": 50, "purchases": 0, "purchase_value": 0, "impressions": 1000, "clicks": 20, "reach": 900, "effective_status": "PAUSED"},
    {"id": "c3", "name": "Gamma Campaign", "spend": 30, "purchases": 1, "purchase_value": 80, "impressions": 2000, "clicks": 60, "reach": 1700, "effective_status": "ACTIVE"},
    {"id": "c4", "name": "Alpha Campaign", "spend": 20, "purchases": 2, "purchase_value": 140, "impressions": 500, "clicks": 40, "reach": 400, "effective_status": "ACTIVE"},
]
overview = {"total_spend": 220, "total_purchases": 7, "total_purchase_value": 620, "total_impressions": 13500, "total_clicks": 420, "total_reach": 11000, "campaigns": campaigns, "account": {"id": "123", "name": "Fixture Account", "currency": "EUR", "timezone": "Europe/Paris", "api_version": "v22.0"}}
ads = [
    {"id": "a1", "campaign_id": "c1", "campaign_name": "Alpha Campaign", "adset_id": "s1", "adset_name": "Alpha Ad Set", "name": "Alpha Creative", "spend": 70, "purchases": 3, "purchase_value": 300, "impressions": 6000, "clicks": 180, "effective_status": "ACTIVE", "landing_page_url": "https://example.test/alpha", "thumbnail_url": THUMBNAIL},
    {"id": "a2", "campaign_id": "c1", "campaign_name": "Alpha Campaign", "adset_id": "s1", "adset_name": "Alpha Ad Set", "name": "Alpha Secondary", "spend": 30, "purchases": 1, "purchase_value": 100, "impressions": 3000, "clicks": 100, "effective_status": "ACTIVE"},
    {"id": "a3", "campaign_id": "c1", "campaign_name": "Alpha Campaign", "adset_id": "s2", "adset_name": "Paused Ad Set", "name": "Paused Creative", "spend": 20, "purchases": 0, "purchase_value": 0, "impressions": 1000, "clicks": 20, "effective_status": "PAUSED"},
    {"id": "a4", "campaign_id": "c2", "campaign_name": "Beta Paused", "adset_id": "s3", "adset_name": "Retarget Set", "name": "Beta Creative", "spend": 50, "purchases": 0, "purchase_value": 0, "impressions": 1000, "clicks": 20, "effective_status": "PAUSED"},
    {"id": "a5", "campaign_id": "c3", "campaign_name": "Gamma Campaign", "adset_id": "s4", "adset_name": "Gamma Set", "name": "Gamma Creative", "spend": 30, "purchases": 1, "purchase_value": 80, "impressions": 2000, "clicks": 60, "effective_status": "ACTIVE"},
    {"id": "a6", "campaign_id": "c4", "campaign_name": "Alpha Campaign", "adset_id": "s1", "adset_name": "Alpha Ad Set", "name": "Duplicate Branch Creative", "spend": 20, "purchases": 2, "purchase_value": 140, "impressions": 500, "clicks": 40, "effective_status": "ACTIVE"},
]

output = frontend.parent / "outputs" / "ads-main-check"
output.mkdir(parents=True, exist_ok=True)
with tempfile.TemporaryDirectory(prefix="ads-browser-", dir=output) as temporary:
    bundle = Path(temporary) / "fixture.js"
    subprocess.run(["node", str(Path(__file__).with_name("adsOverview.fixture.mjs")), str(bundle)], cwd=frontend, check=True)
    javascript = bundle.read_text(encoding="utf-8")
    stylesheet = Path(temporary) / "fixture.css"
    subprocess.run(["node", str(frontend / "node_modules/tailwindcss/lib/cli.js"), "-i", "src/index.css", "-o", str(stylesheet)], cwd=frontend, check=True)
    css = stylesheet.read_text(encoding="utf-8") + "\n" + (frontend / "src/components/ui/PageSkeleton.css").read_text(encoding="utf-8")
    css += "\n" + (frontend / "src/components/products/ProductSelect.css").read_text(encoding="utf-8")
    css += "\n" + (frontend / "src/components/task_management/template.css").read_text(encoding="utf-8")
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel="msedge", headless=True)
        context = browser.new_context(viewport={"width": 1920, "height": 1080}, timezone_id="Asia/Kolkata")
        context.add_init_script(fixture_auth)
        page = context.new_page()
        errors, requests, record_content, content_writes = [], [], {}, []
        legacy_colors = {
            "Campaign": {"pillColor": "#ede9fe", "textColor": "#5b21b6"},
            "Ad set": {"pillColor": "#dbeafe", "textColor": "#1e40af"},
            "Ad": {"pillColor": "#ccfbf1", "textColor": "#115e59"},
            "Spend": {"pillColor": "#eef2ff", "textColor": "#3730a3"},
            "Meta purchase value": {"pillColor": "#dcfce7", "textColor": "#166534"},
            "Purchases": {"pillColor": "#ccfbf1", "textColor": "#115e59"},
            "CPA": {"pillColor": "#fff1f2", "textColor": "#9f1239"},
            "CTR": {"pillColor": "#e0f2fe", "textColor": "#075985"},
            "CPC": {"pillColor": "#fff7ed", "textColor": "#9a3412"},
            "Impressions": {"pillColor": "#f5f3ff", "textColor": "#5b21b6"},
        }
        preferences = {f"table-colors:{table_id}": dict(legacy_colors) for table_id in (
            "MetaOverviewTab-1", "MetaOverviewTab-adsets", "MetaOverviewTab-ads",
            "MetaRecordModal-adset", "MetaRecordModal-ad", "MetaRecordModal-summary",
        )}
        preferences["table-colors:MetaOverviewTab-1"].update({
            "Spend": {"pillColor": "#fde68a", "textColor": "#78350f"},
            "Meta purchase value": {"textColor": "#065f46"},
            "Campaign": {"valueColors": {"alpha campaign": {"pillColor": "#e9d5ff", "textColor": "#6b21a8"}}},
        })
        mode = {"zero": False, "partial": False, "hold_preview": False, "long_table": False, "centered_custom": False, "thumbnail_alignment": False, "fail_work_save": False, "lose_work_response": False, "fail_work_options": False, "fail_work_load": False, "hold_work_load": False}
        work_options = {"members": [{"id": 1, "name": "Fixture User"}, {"id": 2, "name": "Team Colleague"}],
                        "channels": [{"key": "gmail", "label": "gmail"}], "outcomes": [{"key": "no_response", "label": "did not Reply"}]}
        pending_previews = []
        pending_work_reads = []
        page.on("pageerror", lambda error: (errors.append(str(error)), print("Browser error:", ascii(str(error)))))

        def respond(route):
            path = urlparse(route.request.url).path
            if path == "/fixture.js":
                route.fulfill(content_type="text/javascript; charset=utf-8", body=javascript)
                return
            if path == "/fixture.css":
                route.fulfill(content_type="text/css; charset=utf-8", body=css)
                return
            if path.startswith("/api/"):
                requests.append(route.request.url)
                result = {"value": {}}
                if path.endswith("/preview") and mode["hold_preview"]:
                    pending_previews.append(route)
                    return
                if path.endswith("/meta/overview"):
                    result = dict(overview)
                    if mode["zero"]:
                        result.update(total_purchases=0, total_purchase_value=0)
                    if mode["long_table"]:
                        result["campaigns"] = [{**campaigns[0], "id": f"long-{index}", "name": f"Long table campaign {index + 1}"} for index in range(125)]
                    if mode["centered_custom"]:
                        result["campaigns"] = [{**campaign, "account_id": "123", "daily_budget": 100, "frequency": 1.5} for campaign in campaigns]
                elif path.endswith("/meta/gallery"):
                    result = {"ads": ads, "warnings": []}
                    if mode["centered_custom"]:
                        result["ads"] = [{**ad, "creative_format": "image", "thumbnail_url": THUMBNAIL, "post_engagement": {"likes": 12, "shares": 3}, "video_views": 100} for ad in ads]
                    if mode["thumbnail_alignment"]:
                        result["ads"][0]["name"] = "A"
                        result["ads"][1].update(name="A very long ad name that must truncate inside the available text column", campaign_name="A campaign with a much longer name", adset_name="An equally long audience name", thumbnail_url=None)
                        result["ads"][2]["thumbnail_url"] = "data:image/png;base64,invalid"
                elif path.endswith("/meta/placements"):
                    result = {"placements_by_ad": {"a1": [
                        {"channel": "facebook", "position": "feed", "spend": 60, "purchases": 3, "purchase_value": 300, "impressions": 5000, "clicks": 160},
                        {"channel": "instagram", "position": "story", "spend": 10, "purchases": 0, "purchase_value": 0, "impressions": 1000, "clicks": 20},
                        {"channel": "threads", "position": "feed", "spend": 0, "purchases": 0, "purchase_value": 0, "impressions": 0, "clicks": 0},
                    ]}}
                elif path.endswith("/meta/trend"):
                    if mode["partial"]:
                        route.fulfill(status=502, json={"detail": "Fixture trend failure"})
                        return
                    result = {"series": [{"date": "2026-11-15", "spend": 120, "purchases": 4}, {"date": "2026-11-16", "spend": 80, "purchases": 1}]}
                elif path.endswith("/meta/breakdowns"):
                    result = {
                        "platforms": [{"platform": "facebook", "spend": 123456.78, "purchases": 1234, "roas": 2.82}],
                        "devices": [{"device": "mobile", "spend": 123456.78, "purchases": 1234, "roas": 2.82}],
                        "placements": [{"placement": "facebook / instream_video_mobile", "spend": 123456.78, "purchases": 1234, "roas": 2.82}],
                        "demographics": [{"segment": "45-54 / female", "spend": 123456.78, "purchases": 1234, "roas": 2.82}],
                    }
                elif "/meta/records/" in path and path.endswith("/content"):
                    record_key = unquote(path.split("/records/", 1)[1].removesuffix("/content"))
                    if route.request.method == "PUT":
                        payload = route.request.post_data_json
                        if payload["content_kind"] == "reachouts" and mode["fail_work_save"]:
                            route.fulfill(status=503, json={"detail": "Fixture Work save failure"})
                            return
                        previous = record_content.get(record_key, {}).get(payload["content_id"], {}).get("value", {})
                        if payload["content_kind"] == "reachouts" and previous != payload["value"]:
                            current_ids = sorted(entry["id"] for entry in previous.get("entries", []))
                            if sorted(payload.get("base_entry_ids", [])) != current_ids:
                                route.fulfill(status=409, json={"detail": "Work history changed. Review the latest entries and retry."})
                                return
                        content_writes.append((record_key, payload))
                        record_content.setdefault(record_key, {})[payload["content_id"]] = {"kind": payload["content_kind"], "value": payload["value"]}
                        if payload["content_kind"] == "reachouts" and mode["lose_work_response"]:
                            route.fulfill(status=503, json={"detail": "Fixture response lost after saving"})
                            return
                        result = {"ok": True}
                    else:
                        if mode["hold_work_load"]:
                            pending_work_reads.append(route)
                            return
                        if mode["fail_work_load"]:
                            route.fulfill(status=503, json={"detail": "Fixture Work load failure"})
                            return
                        result = {"items": record_content.get(record_key, {})}
                elif "/preferences/" in path:
                    pref_key = unquote(path.split("/preferences/", 1)[1])
                    if route.request.method == "PUT":
                        preferences[pref_key] = route.request.post_data_json["value"]
                    result = {"value": preferences.get(pref_key, {})}
                elif path.endswith("/task-management/connection"):
                    result = {"connection_key": "fixture"}
                elif path.endswith("/task-management/board"):
                    result = {"tasks": [], "lists": [], "me": {"can_create": False}}
                elif path.endswith("/work-orders"):
                    result = []
                elif path.endswith("/customer-master/team-members"):
                    result = {"members": work_options["members"]}
                elif path.endswith("/customer-master/reach-out-assignees"):
                    if route.request.method == "POST":
                        name = route.request.post_data_json["name"]
                        work_options["members"].append({"id": 0, "name": name, "custom": True})
                        result = {"name": name}
                    else:
                        from urllib.parse import parse_qs
                        name = parse_qs(urlparse(route.request.url).query)["name"][0]
                        work_options["members"] = [member for member in work_options["members"] if member["name"] != name]
                        result = {"success": True}
                elif path.endswith("/customer-master/reach-out-channels"):
                    if mode["fail_work_options"]:
                        route.fulfill(status=503, json={"detail": "Fixture Work options failure"})
                        return
                    if route.request.method == "POST":
                        label = route.request.post_data_json["label"]
                        result = {"key": label.lower().replace(" ", "_"), "label": label}
                        work_options["channels"].append(result)
                    else:
                        result = {"channels": work_options["channels"]}
                elif path.endswith("/customer-master/reach-out-outcomes"):
                    if route.request.method == "POST":
                        label = route.request.post_data_json["label"]
                        result = {"key": label.lower().replace(" ", "_"), "label": label}
                        work_options["outcomes"].append(result)
                    else:
                        result = {"outcomes": work_options["outcomes"]}
                elif "/customer-master/reach-out-channels/" in path:
                    key = path.rsplit("/", 1)[1]
                    work_options["channels"] = [option for option in work_options["channels"] if option["key"] != key]
                    result = {"success": True}
                elif "/customer-master/reach-out-outcomes/" in path:
                    key = path.rsplit("/", 1)[1]
                    if route.request.method == "PUT":
                        result = {"key": key, "label": route.request.post_data_json["label"]}
                        work_options["outcomes"] = [result if option["key"] == key else option for option in work_options["outcomes"]]
                    else:
                        work_options["outcomes"] = [option for option in work_options["outcomes"] if option["key"] != key]
                        result = {"success": True}
                elif path.endswith("/preview"):
                    result = {"html": "<p>Fixture creative preview</p>"}
                elif "/panel-columns/" in path:
                    result = {"columns": [], "values": {}, "can_edit": True}
                    if mode["centered_custom"]:
                        result = {"columns": [{"id": 701, "label": "Owner note", "type": "text", "options": []}], "values": {"c1": {"701": "Scale candidate"}, "campaign:c1/adset:s1": {"701": "Audience sample"}, "ad:a1": {"701": "Creative sample"}}, "can_edit": False}
                route.fulfill(json=result)
                return
            route.fulfill(content_type="text/html; charset=utf-8", body='<html class="light" data-theme="light"><head><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"></head><body style="margin:0"><div id="root"></div><script src="/fixture.js"></script></body></html>')

        def set_navigation(primary_expanded, secondary_expanded):
            primary_action = "Expand primary navigation" if primary_expanded else "Collapse primary navigation"
            primary_button = page.get_by_role("button", name=primary_action, exact=True)
            if primary_button.count():
                primary_button.click()
            if secondary_expanded is not None:
                secondary_action = "Keep Marketing panel open" if secondary_expanded else "Collapse panel"
                secondary_button = page.get_by_role("button", name=secondary_action, exact=True)
                if secondary_button.count() and secondary_button.is_visible():
                    secondary_button.click()
            page.mouse.move(page.viewport_size["width"] - 50, page.viewport_size["height"] - 1)
            floating_panel = page.locator('[data-workspace-panel] > aside.absolute')
            if floating_panel.count():
                expect(floating_panel).to_be_hidden()

        def check_badge_contrast(scope, label):
            failures = scope.evaluate("""scope => {
                const root = document.documentElement, classes = root.className, theme = root.dataset.theme;
                const failures = ['light', 'dark'].flatMap(mode => {
                    root.classList.remove('light', 'dark'); root.classList.add(mode); root.dataset.theme = mode;
                    return [...scope.querySelectorAll('.table-value-pill')].flatMap(badge => {
                        const style = getComputedStyle(badge);
                        return style.color === 'rgb(255, 255, 255)' ? [] : [{theme:mode,text:badge.textContent.trim(),color:style.color}];
                    });
                });
                root.className = classes; root.dataset.theme = theme;
                return failures;
            }""")
            assert not failures, (label, failures)

        def check_selective_pills(table_locator, label):
            expect(table_locator.locator('thead th.tc-head').first).to_be_visible()
            failures = table_locator.evaluate("""table => [...table.querySelectorAll('tbody tr td')].flatMap(cell => {
                if (cell.colSpan !== 1 || !cell.textContent.trim()) return [];
                const value = cell.querySelector('[data-cell-value], .tc-value');
                if (!value) return [{text:cell.textContent.trim(), reason:'No displayed value'}];
                const style = getComputedStyle(value);
                const transparent = ['transparent', 'rgba(0, 0, 0, 0)'].includes(style.backgroundColor);
                if (cell.cellIndex === 1) return !transparent && style.color === 'rgb(255, 255, 255)' && style.backgroundColor.startsWith('rgb(')
                    ? [] : [{text:value.textContent.trim(), reason:'Status needs a solid fill and white text', background:style.backgroundColor, color:style.color}];
                if (!cell.classList.contains('tc-fill') && !transparent) return [{text:value.textContent.trim(), reason:'Ordinary value should be plain', background:style.backgroundColor}];
                return [];
            })""")
            assert not failures, (label, failures)
            check_badge_contrast(table_locator, label)
            badges = table_locator.locator('tbody td:first-child .table-value-pill')
            for badge in badges.all():
                expect(badge).to_have_css("color", "rgb(255, 255, 255)")

        def check_centered(table_locator, label):
            failures = table_locator.evaluate("""table => {
                const failures = [];
                const contentCenter = element => {
                    const r = element.getBoundingClientRect(), style = getComputedStyle(element);
                    return (r.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft) + r.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight)) / 2;
                };
                const compare = (bounds, expected, kind, text) => {
                    const actual = (bounds.left + bounds.right) / 2;
                    if (Math.abs(actual - expected) > 2) failures.push({kind,text,actual,expected});
                };
                const union = elements => {
                    const boxes = [...elements].map(element => {
                        if (element.nodeType !== Node.TEXT_NODE) return element.getBoundingClientRect();
                        if (!element.textContent.trim()) return null;
                        const range = document.createRange(); range.selectNodeContents(element);
                        return range.getBoundingClientRect();
                    }).filter(r => r && r.width > 0 && r.height > 0);
                    return boxes.length ? {left:Math.min(...boxes.map(r => r.left)),right:Math.max(...boxes.map(r => r.right))} : null;
                };
                for (const cell of table.querySelectorAll('th,td')) {
                    const style = getComputedStyle(cell), text = cell.textContent.trim().slice(0,80), center = contentCenter(cell);
                    if (style.textAlign !== 'center') failures.push({kind:'cell text alignment',text,actual:style.textAlign});
                    if (style.verticalAlign !== 'middle') failures.push({kind:'cell vertical alignment',text,actual:style.verticalAlign});
                    if (cell.tagName === 'TH') {
                        const contents = union([...cell.children].filter(element => getComputedStyle(element).position !== 'absolute'));
                        if (contents) compare(contents, center, 'header pill', text);
                        else {
                            const range = document.createRange(); range.selectNodeContents(cell);
                            compare(range.getBoundingClientRect(), center, 'plain header text', text);
                        }
                        continue;
                    }
                    const directFlex = [...cell.children].filter(element => getComputedStyle(element).display.includes('flex'));
                    for (const group of directFlex) {
                        const contents = union(group.childNodes);
                        if (contents) compare(contents, center, 'cell content group', text);
                    }
                    if (cell.dataset.align === 'name') {
                        const name = cell.querySelector('[data-cell-value]');
                        const nameText = name?.querySelector('.truncate') || name;
                        if (name && nameText && nameText.scrollWidth <= nameText.clientWidth + 1) {
                            const range = document.createRange(); range.selectNodeContents(nameText);
                            compare(range.getBoundingClientRect(), contentCenter(name), 'name text', text);
                        }
                        const badges = union(cell.querySelectorAll('.table-value-pill'));
                        if (badges) compare(badges, center, 'signal badges', text);
                    } else {
                        const values = cell.querySelectorAll('[data-cell-value]');
                        for (const value of values) compare(value.getBoundingClientRect(), center, 'status or metric value', text);
                        if (!values.length && !directFlex.length) {
                            const range = document.createRange(); range.selectNodeContents(cell);
                            const bounds = range.getBoundingClientRect();
                            if (bounds.width > 0) compare(bounds, center, 'plain cell text', text);
                        }
                    }
                }
                return failures;
            }""")
            assert not failures, (label, failures)

        def check_layout(label):
            assert page.get_by_text("Account totals for", exact=False).count() == 0
            assert page.get_by_text("Search and status filter the table only.", exact=False).count() == 0
            check_centered(page.locator(".ads-performance-table table"), label)
            if page.get_by_role("table", name="Ad placements", exact=True).count():
                check_centered(page.get_by_role("table", name="Ad placements", exact=True), (label, "placements"))
            geometry = page.evaluate("""() => {
                const rect = element => {
                    if (!element) return null;
                    const r = element.getBoundingClientRect();
                    return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:r.width,height:r.height,clientWidth:element.clientWidth,scrollWidth:element.scrollWidth};
                };
                const find = selector => rect(document.querySelector(selector));
                const header = document.querySelector('.ads-workspace .tdo-page-header');
                return {
                    zoom:parseFloat(getComputedStyle(document.body).zoom)||1,
                    workspace:find('[data-workspace-content]'),page:find('.ads-page'),overview:find('.ads-overview'),
                    header:rect(header),headerRow:rect(header?.firstElementChild),toolbar:find('[aria-label="Marketing controls"]'),
                    summary:find('.ads-summary-scroll'),summaryRow:find('.ads-summary-row'),
                    cards:[...document.querySelectorAll('[data-kpi]')].map(rect),
                    report:find('[aria-label="Campaign performance"]'),reportScroll:find('.ads-report-scroll'),
                    dialog:find('[role="dialog"]'),viewportWidth:innerWidth,viewportHeight:innerHeight,
                    breakdowns:[...document.querySelectorAll('.ads-breakdowns > *')].map(rect),
                    breakdownRows:[...document.querySelectorAll('.ads-breakdown-row,.ads-breakdown-metrics')].map(rect),
                    documentFits:document.documentElement.scrollWidth<=innerWidth
                };
            }""")
            zoom, tolerance = geometry["zoom"], 9 * geometry["zoom"]
            assert geometry["documentFits"], (label, geometry)
            assert all(geometry[key] for key in ("workspace", "page", "overview", "header", "headerRow", "toolbar", "summary", "summaryRow", "report", "reportScroll")), (label, geometry)
            workspace, page_box, overview_box = geometry["workspace"], geometry["page"], geometry["overview"]
            assert abs(page_box["width"] - workspace["clientWidth"] * zoom) < tolerance, (label, "Page must fill available workspace", geometry)
            assert abs(page_box["x"] - workspace["x"]) < tolerance, (label, geometry)
            assert abs(geometry["headerRow"]["x"] - geometry["summary"]["x"]) < tolerance, (label, "Header/body left gutter", geometry)
            assert abs(geometry["headerRow"]["right"] - geometry["summary"]["right"]) < tolerance, (label, "Header/body right gutter", geometry)
            assert abs(geometry["report"]["x"] - geometry["summary"]["x"]) < tolerance, (label, geometry)
            assert abs(geometry["report"]["right"] - geometry["summary"]["right"]) < tolerance, (label, geometry)
            cards = geometry["cards"]
            summary = geometry["summary"]
            assert len(cards) == 10, (label, cards)
            assert summary["scrollWidth"] <= summary["clientWidth"] + 1, (label, "KPI grid must fit without a horizontal scroller", geometry)
            assert all(card["x"] >= summary["x"] - tolerance and card["right"] <= summary["right"] + tolerance for card in cards), (label, "KPI cards must stay inside the summary", cards)
            assert abs(cards[0]["y"] - cards[1]["y"]) < tolerance and cards[1]["x"] > cards[0]["right"], (label, "KPI cards share a row", cards)
            assert max(card["y"] for card in cards) - min(card["y"] for card in cards) > 8 * zoom, (label, "KPI cards wrap like the other reports", cards)
            toolbar_box = geometry["toolbar"]
            assert toolbar_box["clientWidth"] > 40 and toolbar_box["right"] <= geometry["header"]["right"] + tolerance, (label, geometry)
            toolbar_controls = page.get_by_label("Marketing controls")
            control_centers = [locator.evaluate("node=>{const r=node.getBoundingClientRect();return r.y+r.height/2}") for locator in (
                toolbar_controls.get_by_role("button", name="Today", exact=True), toolbar_controls.get_by_role("button", name="Date range", exact=True),
                toolbar_controls.get_by_role("button", name="Columns", exact=True), toolbar_controls.get_by_role("button", name="Refresh", exact=True))]
            assert max(control_centers) - min(control_centers) < 3 * zoom, (label, control_centers)
            if overview_box["clientWidth"] < 600:
                assert toolbar_box["scrollWidth"] > toolbar_box["clientWidth"], (label, "Narrow header must scroll inside its row", geometry)
                search_box = page.locator(".ads-report-search").bounding_box()
                filters_box = page.locator(".ads-report-filters").bounding_box()
                assert search_box and filters_box and abs(search_box["width"] - filters_box["width"]) < tolerance, (label, "Narrow search must use its full row", geometry)
                assert page.locator(".ads-report-scroll").evaluate("node=>getComputedStyle(node).maxHeight") == "none", (label, geometry)
            expected_position = "static" if overview_box["clientWidth"] < 400 else "sticky"
            assert page.locator('.ads-performance-table td[data-align="name"]').first.evaluate("node=>getComputedStyle(node).position") == expected_position, (label, expected_position)
            assert page.locator(".ads-performance-table thead th").first.evaluate("node=>getComputedStyle(node).position") == expected_position, (label, expected_position)
            charts = geometry["breakdowns"]
            assert len(charts) == 4, (label, charts)
            assert all(row["scrollWidth"] <= row["clientWidth"] + 1 for row in geometry["breakdownRows"]), (label, "Breakdown values must not overflow their rows", geometry)
            if overview_box["clientWidth"] >= 900:
                assert abs(charts[0]["y"] - charts[1]["y"]) < tolerance and charts[1]["x"] > charts[0]["right"], (label, "Wide charts need two columns", geometry)
            else:
                assert abs(charts[0]["x"] - charts[1]["x"]) < tolerance and charts[1]["y"] >= charts[0]["bottom"], (label, "Narrow charts need one column", geometry)
            dialog_box = geometry["dialog"]
            if dialog_box:
                assert dialog_box["x"] >= 0 and dialog_box["right"] <= geometry["viewportWidth"] + 2, (label, "Popup must fit viewport width", geometry)
                assert dialog_box["y"] >= 0 and dialog_box["bottom"] <= geometry["viewportHeight"] + 2, (label, "Popup must fit viewport height", geometry)
                assert dialog_box["scrollWidth"] <= dialog_box["clientWidth"] + 1, (label, "Popup content must not be clipped horizontally", geometry)
            return geometry

        page.route("**/*", respond)
        page.goto("https://ads-fixture.test/")
        expect(page.get_by_role("searchbox", name="Search campaigns")).to_be_visible()
        expect(page.locator("[data-kpi]")).to_have_count(10)
        assert page.get_by_text("More metrics", exact=True).count() == 0
        assert page.get_by_role("button", name="Assign task", exact=False).count() == 0
        expect(page.locator('[data-kpi="spend"]')).to_contain_text(EURO)
        cards = page.locator("[data-kpi]").evaluate_all("nodes=>nodes.map(node=>node.getBoundingClientRect().top)")
        assert max(cards) - min(cards) > 8, cards
        toolbar = page.get_by_label("Marketing controls")
        controls = [toolbar.get_by_role("button", name="Today", exact=True), toolbar.get_by_role("button", name="Date range", exact=True), toolbar.get_by_role("button", name="Columns", exact=True), toolbar.get_by_role("button", name="Refresh", exact=True)]
        centers = [locator.evaluate("node=>{const r=node.getBoundingClientRect();return r.top+r.height/2}") for locator in controls]
        assert max(centers) - min(centers) < 3, centers
        heading = page.locator("header h1").bounding_box()
        assert heading and abs(heading["y"] + heading["height"] / 2 - centers[0]) < 8
        assert page.get_by_text("Source:", exact=True).count() == 0
        table = page.locator("table").first
        expect(table.locator("tbody tr")).to_have_count(4)
        expect(page.get_by_role("navigation", name="Campaigns pagination", exact=True)).to_contain_text("Showing 1-4 of 4 campaigns")
        headers = table.locator("thead th").evaluate_all("nodes=>nodes.map(node=>node.querySelector('button[aria-label^=\"Sort by\"]')?.getAttribute('aria-label'))")
        assert headers == ["Sort by Campaign", "Sort by Status", "Sort by Spend", "Sort by Meta purchase value", "Sort by Purchases", "Sort by ROAS", "Sort by CPA", "Sort by CTR"], headers
        # Renaming changes display text without changing sorting or color preference keys.
        page.get_by_role("button", name="Change colors for Meta purchase value", exact=True).click()
        rename_dialog = page.get_by_role("dialog", name="Colors for Meta purchase value", exact=True)
        rename_dialog.get_by_role("textbox", name="Header name").fill("Revenue")
        rename_dialog.get_by_role("button", name="Save name", exact=True).click()
        expect(rename_dialog.get_by_role("status")).to_have_text("Header name saved")
        rename_dialog.get_by_role("button", name="Done", exact=True).click()
        renamed_header = page.get_by_role("button", name="Sort by Revenue", exact=True)
        renamed_header.click()
        expect(renamed_header.locator("xpath=ancestor::th")).to_have_attribute("aria-sort", "descending")
        page.reload()
        expect(page.get_by_role("button", name="Sort by Revenue", exact=True)).to_be_visible()
        page.get_by_role("button", name="Change colors for Meta purchase value", exact=True).click()
        rename_dialog.get_by_role("button", name="Reset name", exact=True).click()
        expect(rename_dialog.get_by_role("textbox", name="Header name")).to_have_value("Meta purchase value")
        rename_dialog.get_by_role("button", name="Done", exact=True).click()
        expect(page.get_by_role("button", name="Sort by Meta purchase value", exact=True)).to_be_visible()

        def choose_delivery(name):
            page.get_by_role("button", name="Delivery filter", exact=True).click()
            page.get_by_role("option", name=name, exact=True).click()

        def open_level(name):
            menu = page.get_by_role("button", name="Open Marketing menu", exact=True)
            if menu.count() and menu.is_visible():
                menu.click()
                page.locator(".tdo-flyout-in").get_by_role("button", name=name, exact=True).click()
                return
            keep = page.get_by_role("button", name="Keep Marketing panel open", exact=True)
            if keep.count() and keep.is_visible():
                keep.click()
            page.locator("[data-workspace-panel] aside:not(.absolute)").get_by_role("button", name=name, exact=True).click()

        open_level("Ad sets")
        expect(page.get_by_role("searchbox", name="Search ad sets")).to_be_visible()
        expect(page.locator("[data-workspace-panel] aside:not(.absolute)").get_by_role("button", name="Ad sets", exact=True)).to_have_attribute("aria-current", "page")
        open_level("Ads")
        expect(page.get_by_role("searchbox", name="Search ads")).to_be_visible()
        open_level("Campaigns")
        expect(page.get_by_role("searchbox", name="Search campaigns")).to_be_visible()
        expect(page.locator("[data-workspace-panel] aside:not(.absolute)").get_by_role("button", name="Campaigns", exact=True)).to_have_attribute("aria-current", "page")
        page.get_by_role("button", name="Columns", exact=True).click()
        name_toggle = page.locator("label").filter(has_text="Campaign").filter(has=page.get_by_role("checkbox"))
        name_toggle.get_by_role("checkbox").uncheck()
        toolbar.get_by_role("button", name="Columns", exact=True).click()
        hidden_name_row = page.get_by_role("row", name="Campaign Gamma Campaign", exact=True)
        hidden_name_row.press("Enter")
        hidden_dialog = page.get_by_role("dialog")
        expect(hidden_dialog).to_have_count(1)
        expect(page.get_by_role("searchbox", name="Search campaigns")).to_be_visible()
        expect(hidden_dialog.get_by_role("button", name="Gamma Set", exact=True)).to_be_visible()
        hidden_dialog.get_by_role("button", name="Close modal", exact=True).click()
        page.get_by_role("button", name="Columns", exact=True).click()
        name_toggle.get_by_role("checkbox").check()
        toolbar.get_by_role("button", name="Columns", exact=True).click()
        page.get_by_role("searchbox", name="Search campaigns").fill("beta")
        expect(table.locator("tbody tr")).to_have_count(1)
        expect(table.locator("tbody tr").first.locator("td").nth(6)).to_have_text(DASH)
        choose_delivery("Active")
        expect(table).to_contain_text("No campaigns")
        page.get_by_role("searchbox", name="Search campaigns").fill("")
        choose_delivery("All")
        check_centered(table, "Campaigns default columns")
        assert not any("/meta/placements?" in request for request in requests), requests
        page.get_by_role("button", name="Sort by Spend", exact=True).click()
        expect(table.locator("tbody tr").first).to_contain_text(EURO + "20.00")
        page.get_by_role("button", name="Sort by Spend", exact=True).click()
        alpha = table.locator("tbody tr").filter(has=page.get_by_role("button", name="Alpha Campaign", exact=True)).filter(has_text=EURO + "120.00")
        page.wait_for_function("document.querySelector('.ads-performance-table td.tc-fill .tc-value') !== null")
        spend_cell = alpha.locator("td").nth(2)
        assert spend_cell.evaluate("node=>node.style.getPropertyValue('--tc-fill')") == "#fde68a"
        check_selective_pills(table, "Campaign row values")
        assert preferences["table-colors:MetaOverviewTab-1:selective-pills-v1"] is True
        assert preferences["table-colors:MetaOverviewTab-1"]["Purchases"] == {}
        expect(alpha.locator('td [data-cell-value]').first).to_have_css("background-color", "rgb(233, 213, 255)")
        expect(alpha.locator("td").nth(3).locator("[data-cell-value]")).to_have_css("background-color", "rgba(0, 0, 0, 0)")
        expect(alpha.locator("td").nth(3).locator("[data-cell-value]")).to_have_css("color", "rgb(6, 95, 70)")
        page.get_by_role("button", name="Change colors for Campaign", exact=True).click()
        name_editor = page.get_by_role("dialog", name="Colors for Campaign", exact=True)
        name_editor.get_by_label("Color scope", exact=True).select_option("value")
        values = name_editor.get_by_label("Value or status to color", exact=True)
        assert set(values.locator("option").all_text_contents()[1:]) == {"Alpha Campaign", "Beta Paused", "Gamma Campaign"}
        values.select_option("beta paused")
        name_editor.get_by_placeholder("#FF0000", exact=True).fill("#ede9fe")
        name_editor.get_by_role("button", name="Done", exact=True).click()
        beta_value = table.get_by_role("button", name="Beta Paused", exact=True).locator("[data-cell-value]")
        expect(beta_value).to_have_css("background-color", "rgb(237, 233, 254)")
        expect(alpha.locator('td [data-cell-value]').first).to_have_css("background-color", "rgb(233, 213, 255)")
        page.get_by_role("button", name="Change colors for Spend", exact=True).click()
        color_editor = page.get_by_role("dialog", name="Colors for Spend", exact=True)
        expect(color_editor.get_by_label("Color scope")).to_be_visible()
        color_editor.get_by_role("button", name="Done", exact=True).click()
        alpha.get_by_role("button", name="Alpha Campaign", exact=True).press("Enter")
        dialog = page.get_by_role("dialog")
        expect(dialog).to_have_count(1)
        expect(page.get_by_role("searchbox", name="Search campaigns")).to_be_visible()
        expect(table.locator("tbody tr")).to_have_count(4)
        expect(dialog.get_by_role("table", name="Campaign ad sets", exact=True).locator("tbody tr")).to_have_count(2)
        check_selective_pills(dialog.get_by_role("table", name="Campaign ad sets", exact=True), "Modal ad set row values")
        expect(dialog.get_by_role("heading", name="Campaign performance", exact=True)).to_have_count(0)
        expect(dialog.get_by_role("table", name="Selected record metrics", exact=True)).to_have_count(0)
        for label in ("Info", "All Tags", "Work", "Subtasks", "Checklist", "Files & Sheets", "Activity", "Notes"):
            expect(dialog.get_by_role("button", name=label, exact=False)).to_have_count(1)
        record_tabs = dialog.locator('nav[data-record-tabs="blue"]')
        for theme, muted in (("light", "rgb(100, 105, 117)"), ("dark", "rgb(168, 170, 178)")):
            page.evaluate("theme=>{document.documentElement.className=theme;document.documentElement.dataset.theme=theme}", theme)
            expect(record_tabs.get_by_role("button", name="Work", exact=True)).to_have_css("color", muted)
            expect(record_tabs.get_by_role("button", name="Work", exact=True)).to_have_css("font-weight", "400")
            expect(record_tabs.get_by_role("button", name="Info", exact=True)).to_have_css("color", "rgb(255, 255, 255)")
            expect(record_tabs.get_by_role("button", name="Info", exact=True)).to_have_css("background-color", "rgb(22, 131, 207)")
            page.screenshot(path=str(output / f"campaign-tabs-{theme}.png"))
        page.evaluate("document.documentElement.className='light';document.documentElement.dataset.theme='light'")
        expect(dialog.get_by_role("button", name="Tasks", exact=True)).to_have_count(0)
        close_button = dialog.get_by_role("button", name="Close modal", exact=True)
        expect(close_button).to_be_focused()
        page.screenshot(path=str(output / "campaign-modal.png"))
        dialog.get_by_role("button", name="Change colors for Spend", exact=True).first.click()
        nested_colors = page.get_by_role("dialog", name="Colors for Spend", exact=True)
        expect(nested_colors).to_be_visible()
        nested_colors.locator('input[type="text"]').fill("#22c55e")
        nested_colors.get_by_role("button", name="Done", exact=True).click()
        expect(dialog).to_have_count(1)
        page.keyboard.press("Tab")
        assert dialog.evaluate("node=>node.contains(document.activeElement)")
        close_button.focus()
        close_button.press("Shift+Tab")
        assert dialog.evaluate("node=>node.contains(document.activeElement)")
        for label in ("Subtasks", "Checklist", "Files & Sheets", "Activity"):
            dialog.get_by_role("button", name=label, exact=False).first.click()
            expect(dialog.get_by_text("No saved items for Alpha Campaign yet.", exact=True)).to_be_visible()
            expect(dialog.get_by_role("button", name="Create task", exact=True)).to_have_count(0)
            expect(dialog.get_by_role("region", name="Sample task preview", exact=True)).to_have_count(0)
            expect(dialog.get_by_role("textbox", name="Write a comment", exact=True)).to_have_count(0)
            if label == "Subtasks":
                expect(dialog.get_by_text("No subtasks yet.", exact=True)).to_be_visible()
                expect(dialog.get_by_role("table")).to_have_count(0)
                expect(dialog.get_by_role("button", name="Add subtask", exact=True)).to_have_count(0)
        dialog.get_by_role("button", name="Notes", exact=True).click()
        dialog.get_by_placeholder("Write a note...").fill("Campaign-only note")
        with page.expect_response(lambda response: "/records/campaign%3Ac1/content" in response.url and response.request.method == "PUT"):
            dialog.get_by_placeholder("Write a note...").press("Control+Enter")
        dialog.get_by_role("button", name="All Tags", exact=True).click()
        with page.expect_response(lambda response: "/records/campaign%3Ac1/content" in response.url and response.request.method == "PUT"):
            dialog.get_by_role("checkbox", name="PinProm", exact=True).check()
        expect(dialog.get_by_role("button", name="Dispatch Task", exact=True)).to_have_count(0)
        dialog.get_by_role("button", name="Work", exact=True).click()
        expect(dialog.locator("#ro-author")).to_have_text("Fixture User")
        dialog.locator("#ro-channel").click()
        page.get_by_role("option", name="gmail", exact=False).click()
        dialog.locator("#ro-outcome").click()
        page.get_by_role("option", name="did not Reply", exact=False).click()
        dialog.locator("#ro-worked").select_option("no")
        dialog.locator("#ro-notes").fill("Campaign-only reach out")
        mode["fail_work_save"] = True
        dialog.get_by_role("button", name="Add Reach Out", exact=True).click()
        expect(dialog.get_by_role("alert")).to_contain_text("Fixture Work save failure")
        expect(dialog.locator("#ro-notes")).to_have_value("Campaign-only reach out")
        mode["fail_work_save"] = False
        dialog.get_by_role("button", name="Add Reach Out", exact=True).click()
        expect(dialog.get_by_text("Campaign-only reach out", exact=True)).to_be_visible()
        expect(dialog.locator("#ro-notes")).to_have_value("")
        expect(dialog.get_by_role("button", name="gmail", exact=True)).to_have_count(2)
        expect(dialog.get_by_role("button", name="Gmail", exact=True)).to_have_count(0)
        assert len(record_content["campaign:c1"]["connected-reachouts"]["value"]["entries"]) == 1
        for theme in ("light", "dark"):
            page.evaluate("theme=>{document.documentElement.className=theme;document.documentElement.dataset.theme=theme}", theme)
            page.screenshot(path=str(output / f"campaign-work-{theme}.png"))
        page.evaluate("document.documentElement.className='light';document.documentElement.dataset.theme='light'")
        page.set_viewport_size({"width": 390, "height": 844})
        work_bounds = dialog.bounding_box()
        assert work_bounds and work_bounds["x"] >= 0 and work_bounds["x"] + work_bounds["width"] <= 392, work_bounds
        assert dialog.evaluate("node=>node.scrollWidth<=node.clientWidth+1"), "Work content must scroll inside the modal"
        page.screenshot(path=str(output / "campaign-work-mobile.png"))
        page.set_viewport_size({"width": 1920, "height": 1080})
        for picker in ("ro-author", "ro-channel", "ro-outcome", "ro-date"):
            trigger = dialog.locator(f"#{picker}")
            trigger.click()
            expect(trigger).to_have_attribute("aria-expanded", "true")
            page.keyboard.press("Escape")
            expect(dialog).to_have_count(1)
            expect(trigger).to_have_attribute("aria-expanded", "false")
            expect(trigger).to_be_focused()
        dialog.locator("#ro-date").click()
        dialog.get_by_role("button", name="Today", exact=True).click()
        expect(dialog.locator("#ro-date")).to_have_attribute("aria-expanded", "false")

        # A committed save whose response is lost must be safe to retry.
        dialog.locator("#ro-notes").fill("Lost-response reach out")
        mode["lose_work_response"] = True
        dialog.get_by_role("button", name="Add Reach Out", exact=True).click()
        expect(dialog.get_by_role("alert")).to_contain_text("Fixture response lost after saving")
        expect(dialog.locator("table").get_by_text("Lost-response reach out", exact=True)).to_be_visible()
        mode["lose_work_response"] = False
        dialog.get_by_role("button", name="Add Reach Out", exact=True).click()
        expect(dialog.locator("#ro-notes")).to_have_value("")
        assert len(record_content["campaign:c1"]["connected-reachouts"]["value"]["entries"]) == 2

        # Another open modal added a row; reject stale writes and preserve the draft.
        entries = record_content["campaign:c1"]["connected-reachouts"]["value"]["entries"]
        peer = {**entries[0], "id": max(entry["id"] for entry in entries) + 1, "request_id": "peer-request", "author_name": "Team Colleague", "notes": "Teammate reach out"}
        record_content["campaign:c1"]["connected-reachouts"]["value"] = {"entries": [peer, *entries]}
        dialog.locator("#ro-notes").fill("Concurrent draft")
        dialog.get_by_role("button", name="Add Reach Out", exact=True).click()
        expect(dialog.get_by_role("alert")).to_contain_text("Work history changed")
        expect(dialog.locator("#ro-notes")).to_have_value("Concurrent draft")
        expect(dialog.get_by_text("Teammate reach out", exact=True)).to_be_visible()
        dialog.get_by_role("button", name="Add Reach Out", exact=True).click()
        expect(dialog.get_by_text("Concurrent draft", exact=True)).to_be_visible()
        assert len(record_content["campaign:c1"]["connected-reachouts"]["value"]["entries"]) == 4

        # Admin deletion confirms, reports errors, and persists after retry.
        lost_row = dialog.get_by_role("row").filter(has=page.get_by_text("Lost-response reach out", exact=True))
        lost_row.get_by_title("Delete this reach out", exact=True).click()
        confirmation = page.get_by_role("alertdialog")
        expect(confirmation).to_be_visible()
        page.keyboard.press("Tab")
        assert confirmation.evaluate("node=>node.contains(document.activeElement)"), "Confirmation keeps keyboard focus"
        page.keyboard.press("Escape")
        expect(confirmation).to_have_count(0)
        expect(dialog).to_have_count(1)
        lost_row.get_by_title("Delete this reach out", exact=True).click()
        mode["fail_work_save"] = True
        confirmation.get_by_role("button", name="Yes", exact=True).click()
        expect(dialog.get_by_role("alert")).to_contain_text("Fixture Work save failure")
        expect(dialog.get_by_text("Lost-response reach out", exact=True)).to_be_visible()
        mode["fail_work_save"] = False
        lost_row.get_by_title("Delete this reach out", exact=True).click()
        confirmation.get_by_role("button", name="Yes", exact=True).click()
        expect(dialog.get_by_text("Lost-response reach out", exact=True)).to_have_count(0)
        expect(dialog.get_by_role("status")).to_contain_text("Reach out deleted")

        # Shared metadata actions use real API paths and visible failure feedback.
        for picker, placeholder, label in (("ro-author", "Search or add a name...", "Temporary teammate"),
                                            ("ro-channel", "Search or add a channel...", "Messenger"),
                                            ("ro-outcome", "Search or add an outcome...", "Call scheduled")):
            trigger = dialog.locator(f"#{picker}")
            trigger.click()
            dialog.get_by_placeholder(placeholder, exact=True).fill(label)
            dialog.get_by_role("button", name=f'Add "{label}"', exact=True).click()
            expect(trigger).to_have_text(label)
            trigger.click()
            option = page.get_by_role("option", name=label, exact=False)
            option.get_by_role("button", name=f"Remove {label}", exact=True).click()
            option.get_by_role("button", name="Remove", exact=True).click()
            expect(option).to_have_count(0)
            page.keyboard.press("Escape")
            expect(dialog).to_have_count(1)

        dialog.locator("#ro-outcome").click()
        outcome = page.get_by_role("option", name="did not Reply", exact=False)
        outcome.get_by_role("button", name="Rename did not Reply", exact=True).click()
        outcome.get_by_role("textbox").fill("Callback booked")
        outcome.get_by_role("textbox").press("Enter")
        expect(page.get_by_role("option", name="Callback booked", exact=False)).to_be_visible()
        page.keyboard.press("Escape")

        mode["fail_work_options"] = True
        dialog.locator("#ro-channel").click()
        dialog.get_by_placeholder("Search or add a channel...", exact=True).fill("Failed channel")
        dialog.get_by_role("button", name='Add "Failed channel"', exact=True).click()
        expect(dialog.get_by_text("Could not add that channel", exact=True)).to_be_visible()
        page.keyboard.press("Escape")
        dialog.get_by_role("button", name="Info", exact=True).click()
        dialog.get_by_role("button", name="Work", exact=True).click()
        expect(dialog.get_by_role("button", name="Retry Work options", exact=True)).to_be_visible()
        mode["fail_work_options"] = False
        dialog.get_by_role("button", name="Retry Work options", exact=True).click()
        expect(dialog.get_by_role("button", name="Retry Work options", exact=True)).to_have_count(0)
        dialog.get_by_role("button", name="Info", exact=True).click()
        mode["fail_work_load"] = True
        dialog.get_by_role("button", name="Work", exact=True).click()
        expect(dialog.get_by_role("alert")).to_contain_text("Fixture Work load failure")
        expect(dialog.get_by_role("button", name="Add Reach Out", exact=True)).to_be_disabled()
        mode["fail_work_load"] = False
        dialog.get_by_role("button", name="Retry", exact=True).click()
        expect(dialog.get_by_text("Campaign-only reach out", exact=True)).to_be_visible()
        expect(dialog.get_by_text("Teammate reach out", exact=True)).to_be_visible()
        mode["hold_work_load"] = True
        with page.expect_request(lambda req: "/records/campaign%3Ac1/content" in req.url and req.method == "GET"):
            dialog.get_by_role("button", name="Sort by Date", exact=True).click()
        dialog.get_by_role("button", name="Sort by Date", exact=True).click()  # Identical in-flight GETs are shared.
        expect(dialog.get_by_text("Loading reach outs...", exact=True)).to_be_visible()
        dialog.locator("#ro-notes").fill("Saved during refresh")
        dialog.get_by_role("button", name="Add Reach Out", exact=True).click()
        expect(dialog.get_by_text("Saved during refresh", exact=True)).to_be_visible()
        expect(dialog.get_by_text("Loading reach outs...", exact=True)).to_have_count(0)
        mode["hold_work_load"] = False
        for pending in pending_work_reads:
            pending.fulfill(json={"items": record_content["campaign:c1"]})
        pending_work_reads.clear()
        dialog.get_by_role("button", name="Info", exact=True).click()
        child_table = dialog.get_by_role("table", name="Campaign ad sets", exact=True)
        alpha_set = child_table.locator("tbody tr").filter(has=page.get_by_role("button", name="Alpha Ad Set", exact=True))
        expect(alpha_set).to_contain_text(EURO + "100.00")
        expect(alpha_set).to_contain_text(EURO + "25.00")
        expect(alpha_set).to_contain_text("4.00x")
        child_table.get_by_role("button", name="Alpha Ad Set", exact=True).press("Enter")
        expect(dialog).to_have_count(1)
        expect(page.get_by_role("searchbox", name="Search campaigns")).to_be_visible()
        expect(table.locator("tbody tr")).to_have_count(4)
        ad_table = dialog.get_by_role("table", name="Ad set ads", exact=True)
        expect(ad_table.locator("tbody tr")).to_have_count(2)
        expect(ad_table.locator("[data-ad-thumbnail]")).to_have_count(2)
        expect(ad_table.locator("[data-ad-thumbnail] img")).to_have_attribute("src", THUMBNAIL)
        assert 51.5 <= ad_table.locator("tbody tr").first.bounding_box()["height"] <= 53
        check_selective_pills(ad_table, "Modal ad row values")
        expect(dialog.get_by_role("heading", name="Ad set performance", exact=True)).to_have_count(0)
        expect(dialog.get_by_role("table", name="Selected record metrics", exact=True)).to_have_count(0)
        expect(ad_table).not_to_contain_text("Duplicate Branch Creative")
        dialog.get_by_role("button", name="Work", exact=True).click()
        expect(dialog.get_by_text("Campaign-only reach out", exact=True)).to_have_count(0)
        dialog.locator("#ro-notes").fill("Ad-set-only reach out")
        dialog.get_by_role("button", name="Add Reach Out", exact=True).click()
        expect(dialog.get_by_text("Ad-set-only reach out", exact=True)).to_be_visible()
        dialog.get_by_role("button", name="Notes", exact=True).click()
        expect(dialog.get_by_text("Campaign-only note", exact=True)).to_have_count(0)
        dialog.get_by_role("button", name="All Tags", exact=True).click()
        expect(dialog.get_by_role("checkbox", name="PinProm", exact=True)).not_to_be_checked()
        with page.expect_response(lambda response: "/records/adset%3As1/content" in response.url and response.request.method == "PUT"):
            dialog.get_by_role("checkbox", name="PinProm", exact=True).check()
        dialog.get_by_role("button", name="Info", exact=True).click()
        ad_table.get_by_role("button", name="Alpha Creative", exact=True).press("Enter")
        expect(dialog).to_have_count(1)
        expect(page.get_by_role("searchbox", name="Search campaigns")).to_be_visible()
        expect(dialog.locator('a[href="https://example.test/alpha"]')).to_be_visible()
        expect(dialog.get_by_role("heading", name="Ad performance", exact=True)).to_be_visible()
        expect(dialog.get_by_role("table", name="Selected record metrics", exact=True)).to_have_count(1)
        summary_image = dialog.get_by_role("table", name="Selected record metrics", exact=True).locator("[data-ad-thumbnail] img")
        expect(summary_image).to_have_attribute("src", THUMBNAIL)
        expect(summary_image).to_be_visible()
        check_selective_pills(dialog.get_by_role("table", name="Selected record metrics", exact=True), "Ad detail values")
        check_badge_contrast(dialog, "Ad modal badges")
        expect(dialog.get_by_role("table", name="Ad placements", exact=True)).to_contain_text(EURO + "60.00")
        placement_table = dialog.get_by_role("table", name="Ad placements", exact=True)
        expect(placement_table.locator("thead .tc-pill")).to_have_count(4)
        expect(placement_table.get_by_role("button", name="Change colors for Placement", exact=True)).to_be_visible()
        expect(placement_table.locator("tbody tr")).to_have_count(2)
        expect(placement_table.locator("tbody .table-value-pill, tbody .tc-value")).to_have_count(0)
        assert 51.5 <= placement_table.locator("tbody tr").first.bounding_box()["height"] <= 53
        dialog.get_by_role("button", name="Show 1 placements with no spend", exact=True).click()
        expect(placement_table.locator("tbody tr")).to_have_count(3)
        dialog.get_by_role("button", name="Hide placements with no spend", exact=True).click()
        expect(placement_table.locator("tbody tr")).to_have_count(2)
        assert any("/meta/placements?" in request for request in requests), requests
        dialog.get_by_role("button", name="Work", exact=True).click()
        expect(dialog.get_by_text("Campaign-only reach out", exact=True)).to_have_count(0)
        expect(dialog.get_by_text("Ad-set-only reach out", exact=True)).to_have_count(0)
        dialog.locator("#ro-notes").fill("Ad-only reach out")
        dialog.get_by_role("button", name="Add Reach Out", exact=True).click()
        expect(dialog.get_by_text("Ad-only reach out", exact=True)).to_be_visible()
        dialog.get_by_role("button", name="All Tags", exact=True).click()
        expect(dialog.get_by_role("checkbox", name="PinProm", exact=True)).not_to_be_checked()
        dialog.get_by_role("button", name="Info", exact=True).click()
        page.screenshot(path=str(output / "ad-details.png"))
        dialog.get_by_role("button", name="Open creative preview", exact=True).click()
        expect(dialog.locator('[aria-label="Creative preview"] iframe')).to_be_visible()
        expect(dialog).to_have_count(1)
        dialog.get_by_role("button", name="Close creative preview", exact=True).click()
        dialog.get_by_role("navigation", name="Ads record hierarchy").get_by_role("button", name="Alpha Campaign", exact=True).click()
        dialog.get_by_role("button", name="Work", exact=True).click()
        expect(dialog.get_by_text("Campaign-only reach out", exact=True)).to_be_visible()
        expect(dialog.get_by_text("Ad-set-only reach out", exact=True)).to_have_count(0)
        expect(dialog.get_by_text("Ad-only reach out", exact=True)).to_have_count(0)
        dialog.get_by_role("button", name="Notes", exact=True).click()
        expect(dialog.get_by_text("Campaign-only note", exact=True)).to_be_visible()
        dialog.get_by_role("button", name="All Tags", exact=True).click()
        expect(dialog.get_by_role("checkbox", name="PinProm", exact=True)).to_be_checked()
        page.keyboard.press("Escape")
        expect(dialog).to_have_count(0)
        expect(alpha.get_by_role("button", name="Alpha Campaign", exact=True)).to_be_focused()
        assert {key for key, payload in content_writes} == {"campaign:c1", "adset:s1", "ad:a1"}, content_writes
        # Direct level views still work, and their row clicks also open the popup.
        open_level("Ad sets")
        expect(table.locator("tbody tr")).to_have_count(5)
        check_selective_pills(table, "Ad set row values")
        page.get_by_role("searchbox", name="Search ad sets").fill("paused")
        expect(table.locator("tbody tr")).to_have_count(1)
        table.get_by_role("button", name="Paused Ad Set", exact=True).click()
        check_selective_pills(dialog.get_by_role("table", name="Ad set ads", exact=True), "Paused ad set modal")
        dialog.get_by_role("button", name="Paused Creative", exact=True).click()
        expect(dialog.get_by_role("table", name="Selected record metrics", exact=True)).to_be_visible()
        check_badge_contrast(dialog, "Paused ad modal badges")
        dialog.get_by_role("button", name="Close modal", exact=True).click()
        page.get_by_role("searchbox", name="Search ad sets").fill("")
        open_level("Ads")
        expect(table.locator("tbody tr")).to_have_count(6)
        check_selective_pills(table, "Ad row values")
        choose_delivery("Paused")
        expect(table.locator("tbody tr")).to_have_count(2)
        choose_delivery("Active")
        expect(table.locator("tbody tr")).to_have_count(4)
        choose_delivery("All")
        page.get_by_role("searchbox", name="Search ads").fill("secondary")
        expect(table.locator("tbody tr")).to_have_count(1)
        page.get_by_role("searchbox", name="Search ads").fill("")
        ad_button = table.get_by_role("button", name="Alpha Creative", exact=True)
        ad_button.click()
        mode["hold_preview"] = True
        with page.expect_request("**/meta/ads/a1/preview*"):
            dialog.get_by_role("button", name="Open creative preview", exact=True).click()
        expect(dialog.get_by_role("button", name="Loading preview...", exact=True)).to_be_disabled()
        dialog.get_by_role("button", name="Close modal", exact=True).click()
        expect(dialog).to_have_count(0)
        assert pending_previews
        pending_previews.pop().fulfill(json={"html": "<div>Late fixture preview</div>"})
        page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
        expect(page.locator('[aria-label="Creative preview"]')).to_have_count(0)
        mode["hold_preview"] = False
        open_level("Campaigns")
        page.wait_for_function("document.querySelector('.ads-performance-table td:nth-child(3)')?.style.getPropertyValue('--tc-fill') === '#fde68a'")
        duplicate = table.locator("tbody tr").filter(has=page.get_by_role("button", name="Alpha Campaign", exact=True)).filter(has_text=EURO + "20.00")
        duplicate.get_by_role("button", name="Alpha Campaign", exact=True).click()
        dialog.get_by_role("button", name="Alpha Ad Set", exact=True).click()
        expect(dialog.get_by_role("table", name="Ad set ads", exact=True)).to_contain_text("Duplicate Branch Creative")
        expect(dialog.get_by_role("table", name="Ad set ads", exact=True)).not_to_contain_text("Alpha Secondary")
        dialog.get_by_role("button", name="Close modal", exact=True).click()
        before = len([request for request in requests if "/meta/overview?" in request])
        toolbar.get_by_role("button", name="Refresh", exact=True).click()
        page.wait_for_function("document.querySelector('[aria-busy=\"true\"]')===null")
        after = len([request for request in requests if "/meta/overview?" in request])
        assert after >= before + 2, (before, after)
        page.reload()
        expect(page.locator("[data-kpi]")).to_have_count(10)
        expect(table.get_by_role("button", name="Beta Paused", exact=True).locator("[data-cell-value]")).to_have_css("background-color", "rgb(237, 233, 254)")
        scenarios = (
            (2560, 1440, True, True, 1), (1920, 1080, True, True, 1),
            (1920, 1080, False, False, 1), (1366, 900, True, True, 1),
            (1366, 900, False, False, 1), (1920, 1080, True, True, 1.25),
            (1366, 900, True, True, 1.25), (1024, 900, True, True, 1),
            (736, 1000, False, None, 1), (390, 844, False, None, 1),
        )
        for width, height, primary, secondary, zoom in scenarios:
            page.set_viewport_size({"width": width, "height": height})
            page.evaluate("zoom=>document.body.style.zoom=String(zoom)", zoom)
            set_navigation(primary, secondary)
            check_layout((width, primary, secondary, zoom, "campaigns"))
            if width == 2560:
                page.screenshot(path=str(frontend.parent / "outputs/ads-responsive-wide.png"), full_page=True)
        page.set_viewport_size({"width": 1920, "height": 1080})
        page.evaluate("document.body.style.zoom='1'")
        set_navigation(False, False)
        open_level("Ads")
        for width, height, primary, secondary, zoom in scenarios:
            page.set_viewport_size({"width": width, "height": height})
            page.evaluate("zoom=>document.body.style.zoom=String(zoom)", zoom)
            set_navigation(primary, secondary)
            table.get_by_role("button", name="Alpha Creative", exact=True).click()
            try:
                expect(page.get_by_role("dialog")).to_have_count(1)
            except Exception:
                print("Popup layout scenario:", (width, height, primary, secondary, zoom))
                print("Selected rows:", table.locator('tr[aria-selected="true"]').all_text_contents())
                print("Browser errors:", errors)
                page.screenshot(path=str(output / "popup-layout-failure.png"))
                raise
            check_layout((width, primary, secondary, zoom, "details"))
            screenshot = "ads-responsive-details-wide.png" if width == 1920 and not primary and zoom == 1 else "ads-responsive-details-narrow.png" if width == 1366 and primary and zoom == 1 else "ads-responsive-mobile.png" if width == 390 else None
            if screenshot:
                page.screenshot(path=str(frontend.parent / "outputs" / screenshot), full_page=True)
            page.get_by_role("dialog").get_by_role("button", name="Close modal", exact=True).click()
        page.set_viewport_size({"width": 1920, "height": 1080})
        page.evaluate("document.body.style.zoom='1'")
        set_navigation(False, False)
        open_level("Campaigns")
        set_navigation(True, True)
        page.wait_for_function("Array.from(document.querySelectorAll('[data-loading-phase]')).every(node=>node.dataset.loadingPhase==='ready')")
        page.screenshot(path=str(frontend.parent / "outputs/ads-implemented-desktop.png"), full_page=True)
        page.screenshot(path=str(frontend.parent / "outputs/ads-centered-desktop.png"), full_page=True)
        page.evaluate("document.documentElement.dataset.theme='dark';document.documentElement.classList.replace('light','dark')")
        expect(page.locator('.ads-performance-table').get_by_text("Paused", exact=True).first).to_have_css("color", "rgb(255, 255, 255)")
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        page.evaluate("document.documentElement.dataset.theme='light';document.documentElement.classList.replace('dark','light')")
        expect(page.locator('.ads-performance-table').get_by_text("Paused", exact=True).first).to_have_css("color", "rgb(255, 255, 255)")
        mode["zero"] = True
        mode["partial"] = True
        page.reload()
        expect(page.locator('[data-kpi="cpa"]')).to_contain_text(DASH)
        expect(page.get_by_role("button", name="Retry daily performance")).to_be_visible()
        expect(page.get_by_role("searchbox", name="Search campaigns")).to_be_visible()
        requests.clear()
        page.goto("https://ads-fixture.test/?restricted")
        expect(page.get_by_text("No Ads views are enabled for your account.")).to_be_visible()
        assert not any("/ads/meta/" in request for request in requests), requests
        page.goto("https://ads-fixture.test/?readonly")
        page.locator(".ads-performance-table").get_by_role("button", name="Alpha Campaign", exact=True).first.click()
        readonly_dialog = page.get_by_role("dialog")
        readonly_dialog.get_by_role("button", name="All Tags", exact=True).click()
        expect(readonly_dialog.get_by_role("checkbox", name="PinProm", exact=True)).to_be_disabled()
        readonly_dialog.get_by_role("button", name="Work", exact=True).click()
        expect(readonly_dialog.get_by_text("Campaign-only reach out", exact=True)).to_be_visible()
        expect(readonly_dialog.get_by_role("button", name="Add Reach Out", exact=True)).to_be_disabled()
        expect(readonly_dialog.locator("#ro-notes")).to_be_disabled()
        expect(readonly_dialog.get_by_role("button", name="Delete the reach out", exact=False)).to_have_count(0)
        readonly_dialog.get_by_role("button", name="Close modal", exact=True).click()
        page.goto("https://ads-fixture.test/?editor")
        page.locator(".ads-performance-table").get_by_role("button", name="Alpha Campaign", exact=True).first.click()
        editor_dialog = page.get_by_role("dialog")
        editor_dialog.get_by_role("button", name="Work", exact=True).click()
        expect(editor_dialog.get_by_role("button", name="Add Reach Out", exact=True)).to_be_enabled()
        expect(editor_dialog.get_by_text("Campaign-only reach out", exact=True)).to_be_visible()
        expect(editor_dialog.get_by_role("button", name="Delete the reach out", exact=False)).to_have_count(0)
        editor_dialog.locator("#ro-author").click()
        expect(page.get_by_role("option", name="Fixture User", exact=True)).to_be_visible()
        expect(page.get_by_role("option", name="Team Colleague", exact=False)).to_have_count(0)
        editor_dialog.locator("#ro-author").click()
        editor_dialog.get_by_role("button", name="Close modal", exact=True).click()
        mode.update(zero=False, partial=False, hold_preview=False)
        touch_context = browser.new_context(viewport={"width": 390, "height": 844}, has_touch=True, timezone_id="Asia/Kolkata")
        touch_context.add_init_script(fixture_auth)
        page = touch_context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.route("**/*", respond)
        page.goto("https://ads-fixture.test/")
        expect(page.get_by_role("searchbox", name="Search campaigns")).to_be_visible()
        assert page.evaluate("matchMedia('(pointer: coarse)').matches")
        open_level("Ads")
        page.get_by_role("button", name="Alpha Creative", exact=True).click()
        expect(page.get_by_role("dialog")).to_have_count(1)
        popup_box = page.get_by_role("dialog").bounding_box()
        assert popup_box and popup_box["x"] >= 0 and popup_box["x"] + popup_box["width"] <= 391, popup_box
        assert page.get_by_role("dialog").evaluate("node=>node.scrollLeft===0 && node.scrollWidth<=node.clientWidth+1")
        page.screenshot(path=str(output / "mobile-popup.png"))
        page.get_by_role("dialog").get_by_role("button", name="Close modal", exact=True).click()
        for width in (390, 320):
            page.set_viewport_size({"width": width, "height": 844})
            check_layout((width, "coarse pointer"))
            report_scroll = page.locator(".ads-report-scroll")
            original_scroll = report_scroll.evaluate("node=>node.scrollLeft")
            for metric in ("Spend", "ROAS"):
                visible_metric = report_scroll.evaluate("""(scroller, metric) => {
                    const button = scroller.querySelector('button[aria-label="Sort by ' + metric + '"]');
                    const header = button.closest('th');
                    const viewport = scroller.getBoundingClientRect();
                    const before = header.getBoundingClientRect();
                    scroller.scrollLeft += before.left - viewport.left - (scroller.clientWidth - before.width) / 2;
                    const headerBox = header.getBoundingClientRect();
                    const valueBox = scroller.querySelector('tbody tr').cells[header.cellIndex].getBoundingClientRect();
                    return {left:viewport.left + scroller.clientLeft,right:viewport.left + scroller.clientLeft + scroller.clientWidth,headerLeft:headerBox.left,headerRight:headerBox.right,valueLeft:valueBox.left,valueRight:valueBox.right,scrollLeft:scroller.scrollLeft};
                }""", metric)
                assert visible_metric["scrollLeft"] > 0 and visible_metric["headerLeft"] >= visible_metric["left"] - 1 and visible_metric["headerRight"] <= visible_metric["right"] + 1, (width, metric, visible_metric)
                assert visible_metric["valueLeft"] >= visible_metric["left"] - 1 and visible_metric["valueRight"] <= visible_metric["right"] + 1, (width, metric, visible_metric)
            report_scroll.evaluate("(node, value)=>node.scrollLeft=value", original_scroll)
            targets = page.locator('.tdo-filter-bar button,.ads-level-tabs button,.ads-status-filter button,.ads-report-pagination button,.ads-report-pagination [role="button"]')
            target_boxes = targets.evaluate_all("nodes=>nodes.map(node=>{const r=node.getBoundingClientRect();return {name:node.textContent||node.getAttribute('aria-label'),width:r.width,height:r.height}})")
            assert target_boxes and all(box["height"] >= 43.5 and box["width"] >= 43.5 for box in target_boxes), (width, target_boxes)
            menu_box = page.get_by_role("button", name="Open Marketing menu", exact=True).bounding_box()
            assert menu_box and menu_box["height"] >= 43.5 and menu_box["width"] >= 43.5, (width, menu_box)
            search = page.get_by_role("searchbox", name="Search ads")
            assert search.evaluate("node=>getComputedStyle(node).fontSize") == "16px"
            assert search.bounding_box()["height"] >= 44
            dates = page.get_by_label("Marketing controls").locator('input[type="date"]')
            assert all(value["height"] >= 44 and value["fontSize"] >= 16 for value in dates.evaluate_all("nodes=>nodes.map(node=>({height:node.getBoundingClientRect().height,fontSize:parseFloat(getComputedStyle(node).fontSize)}))"))
            page.locator("[data-workspace-content]").evaluate("node=>node.scrollTop=0")
            page.screenshot(path=str(frontend.parent / f"outputs/ads-responsive-touch-{width}.png"), full_page=True)
        touch_context.close()

        mode["long_table"] = True
        short_context = browser.new_context(viewport={"width": 1366, "height": 768}, timezone_id="Asia/Kolkata")
        short_context.add_init_script(fixture_auth)
        page = short_context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.route("**/*", respond)
        page.goto("https://ads-fixture.test/")
        expect(page.locator('[data-report-level="campaigns"]')).to_have_count(50)
        pagination = page.get_by_role("navigation", name="Campaigns pagination", exact=True)
        expect(pagination).to_contain_text("Page 1 of 3 - Showing 1-50 of 125 campaigns")
        pagination.get_by_role("button", name="Next page", exact=True).click()
        expect(pagination).to_contain_text("Showing 51-100 of 125 campaigns")
        expect(page.locator('.ads-performance-table tbody tr').first).to_contain_text("Long table campaign 51")
        page.get_by_role("button", name="Long table campaign 51", exact=True).press("Enter")
        expect(page.get_by_role("dialog")).to_have_count(1)
        page.get_by_role("dialog").get_by_role("button", name="Close modal", exact=True).click()
        expect(pagination).to_contain_text("Page 2 of 3")
        pagination.get_by_role("button", name="Next page", exact=True).click()
        expect(page.locator('[data-report-level="campaigns"]')).to_have_count(25)
        expect(pagination).to_contain_text("Showing 101-125 of 125 campaigns")
        expect(pagination.get_by_role("button", name="Next page", exact=True)).to_be_disabled()
        pagination.get_by_label("Rows per page", exact=True).click()
        page.get_by_role("option", name="100/page", exact=True).click()
        expect(page.locator('[data-report-level="campaigns"]')).to_have_count(100)
        expect(pagination).to_contain_text("Page 1 of 2 - Showing 1-100 of 125 campaigns")
        pagination.get_by_role("button", name="Next page", exact=True).click()
        page.get_by_role("searchbox", name="Search campaigns", exact=True).fill("campaign 125")
        expect(pagination).to_contain_text("Page 1 of 1 - Showing 1-1 of 1 campaigns")
        expect(page.locator('[data-report-level="campaigns"]')).to_have_count(1)
        page.get_by_role("searchbox", name="Search campaigns", exact=True).fill("")
        choose_delivery("Paused")
        expect(pagination).to_contain_text("Showing 0-0 of 0 campaigns")
        choose_delivery("All")
        pagination.get_by_label("Rows per page", exact=True).click()
        page.get_by_role("option", name="50/page", exact=True).click()
        report_scroll = page.locator(".ads-report-scroll")
        cap = page.locator(".ads-report-table").evaluate("node=>({maxHeight:parseFloat(getComputedStyle(node).maxHeight),height:node.clientHeight})")
        assert abs(cap["maxHeight"] - (768 - 230)) < 2 and cap["height"] <= cap["maxHeight"] + 1, cap
        assert report_scroll.evaluate("node=>node.scrollHeight>node.clientHeight")
        assert page.locator('.ads-performance-table tbody tr').first.evaluate("node=>node.getBoundingClientRect().height") <= 64
        page.screenshot(path=str(output / "product-style-pagination.png"))
        workspace_content = page.locator("[data-workspace-content]")
        workspace_content.evaluate("node=>node.scrollTop=node.scrollHeight")
        footer_box = page.locator(".ads-breakdowns > *").last.bounding_box()
        workspace_box = workspace_content.bounding_box()
        assert footer_box and workspace_box and footer_box["y"] + footer_box["height"] <= workspace_box["y"] + workspace_box["height"] + 2, (footer_box, workspace_box)
        short_context.close()
        mode.update(long_table=False, centered_custom=True)
        centered_context = browser.new_context(viewport={"width": 1920, "height": 1080}, timezone_id="Asia/Kolkata")
        centered_context.add_init_script(fixture_auth)
        page = centered_context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.route("**/*", respond)
        page.goto("https://ads-fixture.test/")
        expect(page.get_by_role("searchbox", name="Search campaigns")).to_be_visible()
        set_navigation(False, False)
        for level in ("Campaigns", "Ad sets", "Ads"):
            open_level(level)
            centered_table = page.locator(".ads-performance-table table")
            expect(centered_table.locator("thead th").filter(has_text="Owner note")).to_be_visible()
            page.get_by_role("button", name="Columns", exact=True).click()
            for column in ("Type", "Ad / Creative", "Landing Page", "Placement / Position", "Views", "Likes", "Shares", "Clicks", "CPC", "Impressions", "Budget", "Freq", "Audience"):
                page.locator("label").filter(has_text=column).filter(has=page.get_by_role("checkbox")).get_by_role("checkbox").check()
            page.get_by_role("button", name="Columns", exact=True).click()
            expect(centered_table.locator("thead th")).to_have_count(22)
            check_centered(centered_table, level + " optional/custom columns")
        page.screenshot(path=str(frontend.parent / "outputs/ads-centered-optional-columns.png"), full_page=True)
        mode["thumbnail_alignment"] = True
        page.get_by_label("Marketing controls").get_by_role("button", name="Refresh", exact=True).click()
        expect(page.get_by_role("button", name="A", exact=True)).to_be_visible()
        thumbnail_rows = page.locator('.ads-performance-table tbody tr[data-report-level="ads"]')
        expect(thumbnail_rows).to_have_count(6)
        valid_image = thumbnail_rows.filter(has=page.get_by_role("button", name="A", exact=True)).locator("[data-ad-thumbnail] img")
        valid_image.scroll_into_view_if_needed()
        expect(valid_image).to_be_visible()
        page.wait_for_function("() => document.querySelector('[data-ad-thumbnail] img')?.naturalWidth > 0")
        missing_slot = thumbnail_rows.filter(has=page.get_by_role("button", name="A very long ad name that must truncate inside the available text column", exact=True)).locator("[data-ad-thumbnail]")
        expect(missing_slot).to_be_visible()
        expect(missing_slot.locator("img")).to_have_count(0)
        broken_slot = thumbnail_rows.filter(has=page.get_by_role("button", name="Paused Creative", exact=True)).locator("[data-ad-thumbnail]")
        broken_slot.scroll_into_view_if_needed()
        expect(broken_slot.locator("img")).to_be_hidden()
        expect(broken_slot).to_be_visible()
        for width in (1920, 1366, 390, 320):
            page.set_viewport_size({"width": width, "height": 1080 if width > 1000 else 844})
            set_navigation(False, False if width > 1000 else None)
            check_layout((width, "aligned thumbnails"))
            boxes = page.locator(".ads-ad-name [data-ad-thumbnail]").evaluate_all("nodes=>nodes.map(node=>{const r=node.getBoundingClientRect();return {x:r.x,width:r.width,height:r.height}})")
            assert len(boxes) == 6 and all(abs(box["width"] - 36) < 1 and abs(box["height"] - 36) < 1 for box in boxes), (width, boxes)
            assert max(box["x"] for box in boxes) - min(box["x"] for box in boxes) < 1, (width, "Thumbnail slots must share one vertical column", boxes)
        page.set_viewport_size({"width": 1366, "height": 900})
        page.locator("[data-workspace-content]").evaluate("node=>node.scrollTop=0")
        page.screenshot(path=str(frontend.parent / "outputs/ads-thumbnails-aligned.png"), full_page=True)
        for width, theme in ((1920, "light"), (390, "dark")):
            page.set_viewport_size({"width": width, "height": 1080 if width > 1000 else 844})
            page.evaluate("theme=>{document.documentElement.className=theme;document.documentElement.dataset.theme=theme}", theme)
            page.locator(".ads-performance-table").get_by_role("button", name="A", exact=True).click()
            thumbnail_dialog = page.get_by_role("dialog")
            modal_image = thumbnail_dialog.get_by_role("table", name="Selected record metrics", exact=True).locator("[data-ad-thumbnail]")
            expect(modal_image.locator("img")).to_be_visible()
            box = modal_image.bounding_box()
            assert box and abs(box["width"] - 36) < 1 and abs(box["height"] - 36) < 1, (width, box)
            page.screenshot(path=str(output / f"ad-row-thumbnail-{theme}.png"))
            thumbnail_dialog.get_by_role("navigation", name="Ads record hierarchy").get_by_role("button", name="Alpha Ad Set", exact=True).click()
            nested_ads = thumbnail_dialog.get_by_role("table", name="Ad set ads", exact=True)
            expect(nested_ads.locator("[data-ad-thumbnail]")).to_have_count(2)
            nested_ads.get_by_role("button", name="A very long ad name that must truncate inside the available text column", exact=True).click()
            missing_image = thumbnail_dialog.get_by_role("table", name="Selected record metrics", exact=True).locator("[data-ad-thumbnail]")
            expect(missing_image).to_be_visible()
            expect(missing_image.locator("img")).to_have_count(0)
            assert thumbnail_dialog.evaluate("node=>node.scrollWidth<=node.clientWidth+1"), "Thumbnails must not overflow the modal"
            thumbnail_dialog.get_by_role("button", name="Close modal", exact=True).click()
            page.locator(".ads-performance-table").get_by_role("button", name="Paused Creative", exact=True).click()
            broken_image = page.get_by_role("dialog").get_by_role("table", name="Selected record metrics", exact=True).locator("[data-ad-thumbnail]")
            expect(broken_image).to_be_visible()
            expect(broken_image.locator("img")).to_be_hidden()
            page.get_by_role("dialog").get_by_role("button", name="Close modal", exact=True).click()
        centered_context.close()
        preview_context = browser.new_context(viewport={"width": 1366, "height": 900}, timezone_id="Asia/Kolkata")
        preview_context.add_init_script(fixture_auth)
        page = preview_context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.route("**/*", respond)
        page.goto("https://ads-fixture.test/?no-preview")
        page.get_by_role("tab", name="Ads", exact=True).click()
        expect(page.locator(".ads-performance-table [data-ad-thumbnail]")).to_have_count(0)
        page.locator(".ads-performance-table").get_by_role("button", name="A", exact=True).click()
        expect(page.get_by_role("dialog").locator("[data-ad-thumbnail]")).to_have_count(0)
        expect(page.get_by_role("dialog").get_by_role("button", name="Open creative preview", exact=True)).to_have_count(0)
        preview_context.close()
        mode.update(centered_custom=False, thumbnail_alignment=False)
        task_context = browser.new_context(viewport={"width": 1366, "height": 900}, timezone_id="Asia/Kolkata")
        task_context.add_init_script(fixture_auth)
        page = task_context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.route("**/*", respond)
        page.goto("https://ads-fixture.test/?task-flow")
        set_navigation(False, False)
        page.locator(".ads-performance-table").get_by_role("button", name="Alpha Campaign", exact=True).first.click()
        task_dialog = page.get_by_role("dialog")
        for label in ("Subtasks", "Checklist", "Files & Sheets", "Activity"):
            task_dialog.get_by_role("button", name=label, exact=False).first.click()
            expect(task_dialog.get_by_role("button", name="Create task", exact=True)).to_have_count(0)
            expect(task_dialog.get_by_role("textbox", name="Write a comment", exact=True)).to_be_visible()
            if label == "Subtasks":
                expect(task_dialog.get_by_role("button", name="Add subtask", exact=True).first).to_be_visible()
                expect(task_dialog.get_by_text("No subtasks yet.", exact=True)).to_be_visible()
                expect(task_dialog.get_by_role("table")).to_have_count(0)
                expect(task_dialog.get_by_role("tablist", name="Subtasks view", exact=True)).to_have_count(0)
                for theme in ("light", "dark"):
                    page.evaluate("theme=>{document.documentElement.className=theme;document.documentElement.dataset.theme=theme}", theme)
                    assert task_dialog.evaluate("node=>node.scrollWidth<=node.clientWidth+1"), "Empty subtasks fit the popup"
                    page.screenshot(path=str(output / f"empty-subtasks-{theme}.png"))
                task_dialog.get_by_role("button", name="Add subtask", exact=True).click()
                task_dialog.get_by_role("textbox", name="New subtask name", exact=True).press("Escape")
                expect(task_dialog.get_by_role("button", name="Add subtask", exact=True)).to_be_visible()
            elif label == "Checklist":
                expect(task_dialog.get_by_placeholder("Add a rule, then Enter", exact=True)).to_be_visible()
            elif label == "Files & Sheets":
                empty_file_input = task_dialog.get_by_placeholder("Paste a Google Sheet, Doc, Drive or any link, then Enter", exact=True)
                expect(empty_file_input).to_be_visible()
                empty_file_input.fill("not a URL")
                empty_file_input.press("Enter")
                expect(task_dialog.get_by_role("alert")).to_contain_text("Enter a valid link")
                empty_file_input.fill("")
            page.screenshot(path=str(output / f"empty-{label.lower().replace(' & ', '-').replace(' ', '-')}.png"))
        expect(task_dialog.get_by_text("Sample manager", exact=True)).to_have_count(0)
        assert not page.evaluate("window.__taskHarness.requests.filter(req=>req.method==='POST')")
        comment_input = task_dialog.get_by_role("textbox", name="Write a comment", exact=True)
        comment_input.fill("Campaign first comment")
        comment_input.press("Control+Enter")
        expect(task_dialog.get_by_role("alert")).to_contain_text("Google Sheets is not connected")
        expect(comment_input).to_have_value("Campaign first comment")
        expect(task_dialog.get_by_role("button", name="Comment", exact=True)).to_be_enabled()
        page.evaluate("window.__taskHarness.failCreate=false;window.__taskHarness.holdBoard=true")
        comment_input.press("Control+Enter")
        expect(task_dialog.get_by_label("Record task", exact=True)).to_be_visible()
        linked_task_id = task_dialog.get_by_label("Record task", exact=True).input_value()
        task_dialog.get_by_role("button", name="Files & Sheets", exact=False).first.click()
        file_input = task_dialog.get_by_placeholder("Paste a Google Sheet, Doc, Drive or any link, then Enter", exact=True)
        expect(file_input).to_be_visible()
        page.evaluate("window.__taskHarness.holdBoard=false;window.__taskHarness.release.splice(0).forEach(resolve=>resolve())")
        file_input.fill("https://example.test/campaign-plan")
        file_input.press("Enter")
        expect(task_dialog.locator('a[href="https://example.test/campaign-plan"]')).to_be_visible()
        task_dialog.get_by_role("button", name="Subtasks", exact=False).first.click()
        expect(task_dialog.get_by_role("button", name="Use real task", exact=True)).to_have_count(0)
        task_dialog.get_by_role("button", name="Add subtask", exact=True).first.click()
        task_dialog.get_by_role("textbox", name="New subtask name", exact=True).fill("Review campaign creative")
        task_dialog.get_by_role("textbox", name="New subtask name", exact=True).press("Enter")
        expect(task_dialog.get_by_text("Review campaign creative", exact=True)).to_be_visible()
        expect(task_dialog.get_by_text("No subtasks yet.", exact=True)).to_have_count(0)
        expect(task_dialog.locator(".tm-stepsheet table")).to_be_visible()
        task_dialog.get_by_role("button", name="Checklist", exact=False).first.click()
        task_dialog.get_by_placeholder("Add a rule, then Enter", exact=True).fill("Campaign copy approved")
        task_dialog.get_by_placeholder("Add a rule, then Enter", exact=True).press("Enter")
        expect(task_dialog.get_by_text("Campaign copy approved", exact=True)).to_be_visible()
        task_dialog.get_by_role("button", name="Activity", exact=False).first.click()
        expect(task_dialog.get_by_text("Campaign first comment", exact=True)).to_be_visible()
        task_dialog.get_by_role("textbox", name="Write a comment", exact=True).fill("Campaign review ready")
        task_dialog.get_by_role("textbox", name="Write a comment", exact=True).press("Control+Enter")
        expect(task_dialog.get_by_text("Campaign review ready", exact=True)).to_be_visible()
        expect(task_dialog.get_by_label("Record task", exact=True)).to_have_value(linked_task_id)
        page.screenshot(path=str(output / "linked-task-activity.png"))
        task_dialog.get_by_role("button", name="Info", exact=True).click()
        task_dialog.get_by_role("table", name="Campaign ad sets", exact=True).get_by_role("button", name="Alpha Ad Set", exact=True).click()
        task_dialog.get_by_role("button", name="Checklist", exact=False).first.click()
        expect(task_dialog.get_by_text("Campaign copy approved", exact=True)).to_have_count(0)
        checklist_input = task_dialog.get_by_placeholder("Add a rule, then Enter", exact=True)
        checklist_input.fill("Ad set copy approved")
        checklist_input.press("Enter")
        expect(task_dialog.get_by_text("Ad set copy approved", exact=True)).to_be_visible()
        task_dialog.get_by_role("button", name="Info", exact=True).click()
        task_dialog.get_by_role("table", name="Ad set ads", exact=True).get_by_role("button", name="Alpha Creative", exact=True).click()
        task_dialog.get_by_role("button", name="Files & Sheets", exact=False).first.click()
        page.evaluate("window.__taskHarness.sheetWarning=true")
        ad_file_input = task_dialog.get_by_placeholder("Paste a Google Sheet, Doc, Drive or any link, then Enter", exact=True)
        ad_file_input.fill("https://example.test/ad-plan")
        ad_file_input.press("Enter")
        ad_file_input.press("Enter")
        expect(task_dialog.get_by_role("alert")).to_contain_text("Task saved, but Google Sheet delivery is unconfirmed")
        expect(task_dialog.locator('a[href="https://example.test/ad-plan"]')).to_have_count(1)
        task_dialog.get_by_role("button", name="Info", exact=True).click()
        task_dialog.get_by_role("navigation", name="Ads record hierarchy").get_by_role("button", name="Alpha Campaign", exact=True).click()
        task_dialog.get_by_role("button", name="Files & Sheets", exact=False).first.click()
        expect(task_dialog.get_by_label("Record task", exact=True)).to_have_value(linked_task_id)
        expect(task_dialog.locator('a[href="https://example.test/campaign-plan"]')).to_be_visible()
        expect(task_dialog.locator('a[href="https://example.test/ad-plan"]')).to_have_count(0)
        task_dialog.get_by_role("button", name="Close modal", exact=True).click()
        page.evaluate("window.__taskHarness.sheetWarning=false")
        page.locator(".ads-performance-table").get_by_role("button", name="Alpha Campaign", exact=True).last.click()
        task_dialog.get_by_role("button", name="Subtasks", exact=False).first.click()
        expect(task_dialog.get_by_text("Review campaign creative", exact=True)).to_have_count(0)
        task_dialog.get_by_role("button", name="Add subtask", exact=True).first.click()
        task_dialog.get_by_role("textbox", name="New subtask name", exact=True).fill("First subtask on another campaign")
        task_dialog.get_by_role("textbox", name="New subtask name", exact=True).press("Enter")
        expect(task_dialog.get_by_text("First subtask on another campaign", exact=True)).to_be_visible()
        calls = page.evaluate("window.__taskHarness.requests.filter(req=>req.url==='/v1/designer/pipeline/items')")
        assert [call["body"]["style"] for call in calls] == ["Ads: campaign:c1", "Ads: campaign:c1", "Ads: adset:s1", "Ads: ad:a1", "Ads: campaign:c4"], calls
        assert not page.evaluate("window.__taskHarness.requests.filter(req=>req.url.startsWith('/task-management/tasks/0'))")
        task_dialog.get_by_role("button", name="Close modal", exact=True).click()
        task_context.close()
        assert not errors, errors
        browser.close()
print("Ads browser checks passed: functional/security regressions, 20 available-width/sidebar/zoom layouts, coarse-pointer targets and search, plus short-viewport table/page scrolling.")
