"""BUG-120/121: actual Audit and Add Task components, with intercepted API reads."""
import json
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

frontend = Path(__file__).resolve().parents[1]
output = frontend.parent / "outputs" / "bugs-119-121"
output.mkdir(parents=True, exist_ok=True)
bundle = output / "appearance.js"
if "--reuse" not in sys.argv:
    fixture = """
import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {Provider} from 'react-redux';import {MemoryRouter} from 'react-router-dom';import {store} from './src/store';import {DashboardMenuProvider} from './src/context/DashboardMenuContext';
import AuditPage from './src/pages/AuditPage';import CreateTaskModal from './src/components/task_tracker/modals/CreateTaskModal';import './src/index.css';
const meta={departments:[{id:1,name:'Marketing'}],assignees:[{id:7,name:'Fixture Person',email:'fixture@example.test',department:'Marketing',is_active:true}],priorities:['Low','Medium','High'],tags:{store:['TDO'],process:['Product Update'],system:['Shopify']}};
function Fixture(){const[open,setOpen]=useState(true);const[created,setCreated]=useState<number|null>(null);return location.search.includes('120')?<main style={{marginLeft:innerWidth>768?280:60,height:'100vh'}}><AuditPage auth={{user:{id:1,role:'admin'}}}/></main>:open?<CreateTaskModal meta={meta} onCreated={id=>{setCreated(id);setOpen(false)}} onClose={()=>setOpen(false)}/>:<p>{created?`Task ${created} created`:'Task dialog closed'}</p>}
createRoot(document.getElementById('root')).render(<Provider store={store}><MemoryRouter><DashboardMenuProvider sessionKey="appearance-test"><Fixture/></DashboardMenuProvider></MemoryRouter></Provider>);
"""
    builder = """
import {build} from 'esbuild';import {readFileSync} from 'node:fs';await build({stdin:{contents:readFileSync(0,'utf8'),resolveDir:process.cwd(),loader:'tsx'},outfile:process.argv[1],bundle:true,format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{}','import.meta.hot':'undefined'},plugins:[{name:'fixture-route-catalog',setup(builder){builder.onResolve({filter:/dashboardPages$/},()=>({path:'pages',namespace:'fixture'}));builder.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const installedPageNames=new Set();export function prefetchDashboardPage(){}export function dashboardPage(){return null}',loader:'js'}));}}],loader:{'.svg':'dataurl','.png':'dataurl'},logLevel:'warning'});
"""
    subprocess.run(["node", "--input-type=module", "-e", builder, str(bundle)], input=fixture, text=True, cwd=frontend, check=True)
    subprocess.run(["node", "node_modules/tailwindcss/lib/cli.js", "-i", str(bundle.with_suffix(".css")), "-o", str(output / "appearance.css"), "--content", "./src/**/*.{ts,tsx}"], cwd=frontend, check=True, capture_output=True)
# shortcut: --reuse requires assets rebuilt after the last application change.
javascript = bundle.read_text(encoding="utf-8")
css = (output / "appearance.css").read_text(encoding="utf-8")
selected = set(sys.argv[1:]) - {"--reuse"} or {"120", "121"}
assert selected <= {"120", "121"}, selected

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(channel="msedge", headless=True)
    page = browser.new_page(viewport={"width": 1920, "height": 1080})
    page.add_init_script("localStorage.setItem('tdo_user',JSON.stringify({id:1,role:'admin'}))")
    errors = []
    created_tasks = []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def respond(route):
        path = urlparse(route.request.url).path
        if path == "/fixture.js":
            return route.fulfill(body=javascript, content_type="text/javascript")
        if path == "/fixture.css":
            return route.fulfill(body=css, content_type="text/css")
        if not path.startswith("/api/"):
            return route.fulfill(body='<html class="light" data-theme="light"><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script src="/fixture.js"></script></html>', content_type="text/html")
        if route.request.method == "POST" and path == "/api/custom-tasks":
            created_tasks.append(route.request.post_data_json)
            return route.fulfill(json={"id": 42, "work_order_id": 84})
        assert route.request.method == "GET" or path.startswith("/api/preferences/"), "Only intercepted fixture tasks and preferences may be written"
        result = {}
        if "/preferences/" in path:
            result = {"value": None}
        elif path.endswith("/dashboard-menu"):
            result = {"dashboards": [], "capabilities": [], "revision": 1}
        elif path == "/api/audits/merchant_center/items":
            result = {"audit": {"key": "merchant_center", "label": "Google health", "fields": []}, "items": [{"id": 1, "data": {"code": "AUD-1", "main_category": "Monitoring", "check": "Verify account status", "tool": "Merchant Center", "priority": "High", "status": "open"}}], "can_edit": True, "people": []}
        elif "panel-columns" in path:
            result = {"columns": [], "values": {}, "can_edit": True}
        elif path.rstrip("/") == "/api/products":
            result = {"products": [{"style_number": "ST-123"}]}
        elif "department-assignees" in path:
            result = {"assignees": ["Fixture Person"]}
        elif path == "/api/custom-tasks/departments":
            result = [{"id": 1, "name": "Marketing"}]
        elif path == "/api/work-orders/assignees":
            result = [{"id": 7, "name": "Fixture Person", "department_id": 1, "is_active": True}]
        return route.fulfill(json=result)

    page.route("**/*", respond)
    cases = ((1920, "light"), (1366, "dark"), (390, "light"), (390, "dark"))
    if "120" in selected:
        for width, theme in cases:
            page.set_viewport_size({"width": width, "height": 1080 if width == 1920 else 900})
            page.goto("http://localhost/?bug=120")
            page.evaluate("theme=>{document.documentElement.className=theme;document.documentElement.dataset.theme=theme}", theme)
            search = page.get_by_role("searchbox", name="Search audit checks, keywords, tools…", exact=True)
            expect(search).to_be_visible()
            fit = search.evaluate("""e=>{const s=getComputedStyle(e),c=document.createElement('canvas').getContext('2d');c.font=s.font;return {text:c.measureText(e.placeholder).width,available:e.clientWidth-parseFloat(s.paddingLeft)-parseFloat(s.paddingRight),height:e.getBoundingClientRect().height}}""")
            assert fit["available"] >= fit["text"], fit
            assert abs(fit["height"] - 36) < 1, fit
            search.fill("no matching audit")
            expect(page.get_by_text("No audit checks match these filters.", exact=False)).to_be_visible()
            search.fill("Verify account")
            expect(page.locator("tbody")).to_contain_text("Verify account status")
            search.clear()
            page.screenshot(path=str(output / f"BUG-120-{theme}-{width}.png"))
            columns = page.get_by_role("button", name="Columns", exact=True)
            expect(columns).to_have_count(1)
            # Finish the mobile page scroll before opening a menu that dismisses on outside scroll.
            columns.scroll_into_view_if_needed()
            columns.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
            columns.click()
            assert not errors, errors
            expect(columns).to_have_attribute("aria-expanded", "true")
            menu = page.get_by_role("dialog", name="Visible columns", exact=True)
            expect(menu).to_be_visible()
            expect(menu).to_be_in_viewport()
            expect(menu.get_by_role("button", name="Add column", exact=False)).to_be_visible()
            page.keyboard.press("Escape")
            expect(menu).to_have_count(0)
        print("BUG-120 PASS: full placeholder fits on desktop/mobile, both themes; search filters and clears", flush=True)

    if "121" in selected:
        workflows = (("Hourly task", "hourly", ("Expected hours", "Due date")),
                     ("Custom task", "custom", ("Due date",)),
                     ("Repeated task", "repeated", ("Repeat frequency", "Start date")),
                     ("Multi-output task", "multi", ("Output target", "Due date")))
        statuses = (("Not started", "Not Started", "open"), ("In progress", "Working on it", "in_progress"),
                    ("In review", "In review", "pending_approval"), ("Completed", "Done", "completed"))
        for index, (width, theme) in enumerate(cases):
            page.set_viewport_size({"width": width, "height": 1080 if width == 1920 else 900})
            page.goto("http://localhost/?bug=121")
            page.evaluate("theme=>{document.documentElement.className=theme;document.documentElement.dataset.theme=theme}", theme)
            dialog = page.get_by_role("dialog", name="Create task", exact=True)
            expect(dialog).to_be_visible()
            palette = dialog.evaluate("""e=>{const color=name=>{const s=document.createElement('span');s.style.color='rgb(var('+name+'))';e.append(s);const value=getComputedStyle(s).color;s.remove();return value};return {primary:color('--text'),secondary:color('--text2'),font:getComputedStyle(document.body).fontFamily}}""")

            def field(label, selector="input"):
                return dialog.get_by_text(label, exact=True).locator("..").locator(selector).first

            dialog.get_by_role("button", name="Create task", exact=True).click()
            expect(dialog.get_by_text("Enter a task name with at least 3 characters.", exact=True)).to_be_visible()
            title = dialog.get_by_role("textbox", name="Task name", exact=True)
            title.fill("Review campaign")
            assert title.evaluate("e=>getComputedStyle(e).color") == palette["primary"], palette
            for label in ("Task name", "Image links", "Video links", "Reference links", "Status", "Task type", "Assignee", "Description"):
                actual = dialog.get_by_text(label, exact=True).evaluate("e=>{const s=getComputedStyle(e);return {color:s.color,weight:s.fontWeight,font:s.fontFamily,spacing:parseFloat(s.letterSpacing)}}")
                assert actual["color"] == palette["secondary"] and actual["weight"] == "600", (label, actual)
                assert actual["font"] == palette["font"] and actual["spacing"] <= 0.5, (label, actual)
            for placeholder in ("Enter a task name", "Paste an image link", "Paste a video link", "Paste a reference link", "Describe the task and expected outcome", "Enter store", "Enter process", "Enter system"):
                control = dialog.get_by_placeholder(placeholder, exact=True)
                actual = control.evaluate("e=>{const s=getComputedStyle(e),p=getComputedStyle(e,'::placeholder');return {color:s.color,placeholder:p.color,font:s.fontFamily,size:s.fontSize,weight:s.fontWeight,placeholderWeight:p.fontWeight}}")
                assert actual == dict(color=palette["primary"], placeholder=palette["secondary"], font=palette["font"], size="13px", weight="400", placeholderWeight="400"), (placeholder, actual)

            dialog.get_by_role("button", name="Select style", exact=True).click()
            style_search = dialog.get_by_placeholder("Search styles", exact=True)
            style_search.fill("missing-style")
            expect(dialog.get_by_text("No styles found.", exact=True)).to_be_visible()
            style_search.fill("ST-123")
            style_option = dialog.get_by_role("button", name="ST-123", exact=True)
            assert style_option.evaluate("e=>getComputedStyle(e).fontSize") == "13px"
            style_option.click()
            dialog.get_by_label("Department", exact=True).select_option("1")
            dialog.get_by_role("button", name="Unassigned", exact=True).click()
            assignee_search = dialog.get_by_placeholder("Search assignees", exact=True)
            assignee_search.fill("missing-assignee")
            expect(dialog.get_by_text("No matching assignees.", exact=True)).to_be_visible()
            assignee_search.clear()
            assignee_option = dialog.get_by_text("Fixture Person", exact=True)
            assert assignee_option.evaluate("e=>getComputedStyle(e).fontSize") == "13px"
            assignee_option.click()
            field("Priority", "select").select_option("High")
            status = field("Status", "select")
            assert status.locator("option").all_text_contents() == [label for label, _, _ in statuses]
            for label, value, _ in statuses:
                status.select_option(label=label)
                expect(status).to_have_value(value)
            status.select_option(label=statuses[index][0])
            reference = dialog.get_by_placeholder("Paste a reference link", exact=True)
            reference.fill("https://example.test/brief")
            reference.locator("../..").get_by_role("button", name="Add", exact=True).click()
            expect(dialog.get_by_text("https://example.test/brief", exact=True)).to_be_visible()
            expect(reference).to_have_value("")
            dialog.get_by_placeholder("Describe the task and expected outcome", exact=True).fill("Review the requirements and prepare the final files.")
            for name, value in (("Enter store", "TDO"), ("Enter process", "Product Update"), ("Enter system", "Shopify")):
                dialog.get_by_placeholder(name, exact=True).fill(value)

            for name, _, labels in workflows:
                radio = dialog.get_by_role("radio", name=name, exact=False)
                radio.click()
                expect(radio).to_have_attribute("aria-checked", "true")
                for label in labels:
                    expect(dialog.get_by_text(label, exact=True)).to_be_visible()
                date_field = field("Start date" if name == "Repeated task" else "Due date")
                expect(date_field).to_have_attribute("type", "datetime-local" if name == "Hourly task" else "date")
                expect(date_field.locator("..").locator("svg")).to_have_count(0)
                indicator = date_field.evaluate("e=>{const s=getComputedStyle(e,'::-webkit-calendar-picker-indicator');return {display:s.display,visibility:s.visibility,opacity:s.opacity}}")
                assert indicator["display"] != "none" and indicator["visibility"] == "visible" and float(indicator["opacity"]) > 0, indicator
                for option in dialog.locator("select option").all():
                    assert option.evaluate("e=>getComputedStyle(e).fontSize") == "13px"
            name, workflow, _ = workflows[index]
            dialog.get_by_role("radio", name=name, exact=False).click()
            if workflow == "hourly":
                field("Expected hours").fill("4")
            elif workflow == "repeated":
                field("Repeat frequency", "select").select_option("Biweekly")
            elif workflow == "multi":
                field("Output target").fill("5")
            date_field = field("Start date" if workflow == "repeated" else "Due date")
            date_value = "2026-11-25T15:30" if workflow == "hourly" else "2026-11-25"
            date_field.fill(date_value)
            expect(date_field).to_have_value(date_value)
            expected_deadline = page.evaluate("value=>new Date(value).toISOString()", date_value if workflow == "hourly" else date_value + "T18:00")
            date_field.screenshot(path=str(output / f"due-date-{theme}-{width}.png"))
            heavy = dialog.evaluate("""e=>[...e.querySelectorAll('*')].filter(n=>n.getClientRects().length&&[...n.childNodes].some(c=>c.nodeType===3&&c.textContent.trim())&&parseInt(getComputedStyle(n).fontWeight)>700).map(n=>n.textContent.trim().slice(0,80))""")
            assert not heavy, heavy
            dialog.get_by_text("Task type", exact=True).scroll_into_view_if_needed()
            page.screenshot(path=str(output / f"BUG-121-{theme}-{width}.png"))
            dialog.get_by_role("button", name="Create task", exact=True).click()
            expect(page.get_by_text("Task 42 created", exact=True)).to_be_visible()
            payload = created_tasks[-1]
            assert payload["workflow"] == workflow and payload["title"] == "Review campaign", payload
            assert payload["department_id"] == 1 and payload["assignee_id"] == 7 and payload["style"] == "ST-123", payload
            assert payload["priority"] == "High" and payload["status"] == statuses[index][2], payload
            assert payload["reference_links"] == ["https://example.test/brief"] and payload["tag_store"] == "TDO", payload
            assert payload["expected_hours"] == (4 if workflow == "hourly" else 0), payload
            assert payload["recurrence"] == ("Biweekly" if workflow == "repeated" else None), payload
            assert payload["output_target"] == (5 if workflow == "multi" else 0), payload
            assert payload["deadline"] == expected_deadline, payload
            page.reload()
            page.get_by_role("button", name="Close create task", exact=True).click()
            expect(page.get_by_text("Task dialog closed", exact=True)).to_be_visible()
        print("SOP Create task PASS: consistent typography/copy in both themes and sizes; all four workflows submit correct mocked payloads", flush=True)
    assert not errors, errors
    browser.close()
