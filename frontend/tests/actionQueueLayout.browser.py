"""BUG-118: real Action Queue dialog layout and subtask interactions; no live API calls."""
import json
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

frontend = Path(__file__).resolve().parents[1]
output = frontend.parent / "outputs" / "bug-118"
output.mkdir(parents=True, exist_ok=True)
bundle = output / "fixture.js"
if "--reuse" not in sys.argv:
    fixture = """
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Provider} from 'react-redux';
import {MemoryRouter} from 'react-router-dom';
import {store} from './src/store';
import ExceptionModal from './src/components/shipstation-exceptions/ExceptionModal';
import './src/index.css';
const row={id:'fixture',order_number:'225145',store:'TDO',review_reasons:[],priority_label:'High',priority:'High',status:'Open',stage:'New',issue_family:'shipping',issue_type:'Label missing'};
function Fixture(){const [open,setOpen]=useState(true),[tab,setTab]=useState('steps');return open?<ExceptionModal row={row} people={['Unassigned']} stages={['New','In Progress','Waiting','Resolved']} canEdit={!location.search.includes('readonly')} selectedTab={tab} onTabChange={setTab} onSaved={()=>{}} onClose={()=>setOpen(false)}/>:<p>Dialog closed</p>}
createRoot(document.getElementById('root')).render(<Provider store={store}><MemoryRouter><Fixture/></MemoryRouter></Provider>);
"""
    builder = """
import {build} from 'esbuild';import {readFileSync} from 'node:fs';
await build({stdin:{contents:readFileSync(0,'utf8'),resolveDir:process.cwd(),loader:'tsx'},outfile:process.argv[1],bundle:true,format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{}','import.meta.hot':'undefined'},plugins:[{name:'fixture-route-catalog',setup(builder){builder.onResolve({filter:/dashboardPages$/},()=>({path:'pages',namespace:'fixture'}));builder.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const installedPageNames=new Set();export function prefetchDashboardPage(){}export function dashboardPage(){return null}',loader:'js'}));}}],loader:{'.svg':'dataurl','.png':'dataurl'},logLevel:'warning'});
"""
    subprocess.run(["node", "--input-type=module", "-e", builder, str(bundle)], input=fixture, text=True, cwd=frontend, check=True)
    subprocess.run(["node", "node_modules/tailwindcss/lib/cli.js", "-i", str(bundle.with_suffix(".css")), "-o", str(output / "styles.css"), "--content", "./src/**/*.{ts,tsx}"], cwd=frontend, check=True, capture_output=True)
# shortcut: --reuse requires a bundle rebuilt after the last application change.
javascript = bundle.read_text(encoding="utf-8")
css = (output / "styles.css").read_text(encoding="utf-8")

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(channel="msedge", headless=True)
    page = browser.new_page(viewport={"width": 1920, "height": 1080})
    page.add_init_script("""if(!localStorage.getItem('tdo_user')) {localStorage.setItem('tdo_user',JSON.stringify({id:1,role:'admin'}));localStorage.setItem('tdo.task_management.steps_view','board')}""")
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def respond(route):
        path = urlparse(route.request.url).path
        if path == "/fixture.js":
            return route.fulfill(body=javascript, content_type="text/javascript")
        if path == "/fixture.css":
            return route.fulfill(body=css, content_type="text/css")
        if path.startswith("/api/"):
            assert route.request.method == "GET", "Layout checks must not write workflow data"
            return route.fulfill(json={"events": [], "history": [], "entries": []})
        return route.fulfill(body='<html class="light" data-theme="light"><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script src="/fixture.js"></script></html>', content_type="text/html")

    page.route("**/*", respond)

    def check_spacing(dialog, content):
        bar = dialog.locator(".tm-vbar").bounding_box()
        box = dialog.locator(content).bounding_box()
        assert box["y"] - bar["y"] - bar["height"] >= 11.5, (bar, box)

    for width, theme, sidebar in ((1920, "light", 210), (1366, "dark", 60), (390, "light", 60), (390, "dark", 60)):
        page.set_viewport_size({"width": width, "height": 1080 if width == 1920 else 900})
        page.goto("http://localhost/")
        page.evaluate("({theme,sidebar})=>{document.documentElement.className=theme;document.documentElement.dataset.theme=theme;document.documentElement.style.setProperty('--tdo-sidebar-w',sidebar+'px')}", {"theme": theme, "sidebar": sidebar})
        dialog = page.get_by_role("dialog", name="Action Queue: Order #225145", exact=True)
        expect(dialog).to_be_visible()
        link = dialog.get_by_role("link", name="Shopify", exact=True)
        badge = dialog.locator("span.tm-pillbtn").filter(has_text=re.compile(r"^Action Queue$"))
        a, b = link.bounding_box(), badge.bounding_box()
        assert abs(a["height"] - b["height"]) < 1, (a, b)
        assert abs(a["y"] - b["y"]) < 1, (a, b)
        assert dialog.get_by_role("heading", name="Order #225145", exact=True).bounding_box()["height"] <= 32, "Short order title wraps in the header"
        assert badge.evaluate("e => e.scrollHeight <= e.clientHeight + 1"), "Action Queue label wraps outside its pill"
        assert link.evaluate("""e=>{const text=[...e.childNodes].find(n=>n.nodeType===Node.TEXT_NODE&&n.textContent.trim());const range=document.createRange();range.selectNode(text);const a=range.getBoundingClientRect(),b=e.querySelector('svg').getBoundingClientRect();return Math.abs(a.y+a.height/2-b.y-b.height/2)<2}"""), "Shopify icon and label do not share a line"
        expect(link).to_have_attribute("href", "https://admin.shopify.com/store/thedressoutlet/orders?query=225145")
        expect(link).to_have_attribute("target", "_blank")
        expect(link).to_have_attribute("rel", "noopener noreferrer")
        close = dialog.get_by_role("button", name="Close (Esc)", exact=True)
        expect(close).to_be_in_viewport()
        actions = close.locator("..").bounding_box()
        assert a["x"] + a["width"] <= actions["x"] - 7 or a["y"] + a["height"] <= actions["y"] - 7, (a, actions)
        dialog.get_by_role("tab", name="Board", exact=True).click()
        check_spacing(dialog, ".tm-kan")
        if width == 1920:
            dialog.get_by_role("button", name="Add subtask", exact=True).first.click()
            field = dialog.get_by_role("textbox", name="New subtask name", exact=True)
            field.fill("Verify shipping label")
            field.press("Enter")
            expect(dialog.get_by_role("button", name="Open Verify shipping label", exact=True)).to_be_visible()
        dialog.get_by_role("tab", name="Sheet", exact=True).click()
        check_spacing(dialog, ".tm-stepsheet")
        expect(dialog.get_by_text("Verify shipping label", exact=True).first).to_be_visible()
        if width == 1920:
            page.reload()
            expect(dialog.get_by_role("tab", name="Sheet", exact=True)).to_have_attribute("aria-selected", "true")
            expect(dialog.get_by_text("Verify shipping label", exact=True).first).to_be_visible()
        dialog.get_by_role("tab", name="Board", exact=True).click()
        check_spacing(dialog, ".tm-kan")
        page.screenshot(path=str(output / f"fixed-{theme}-{width}.png"))
        close.click()
        expect(page.get_by_text("Dialog closed", exact=True)).to_be_visible()

    page.goto("http://localhost/?readonly")
    dialog = page.get_by_role("dialog", name="Action Queue: Order #225145", exact=True)
    expect(dialog).to_be_visible()
    expect(dialog.get_by_role("button", name="Add subtask", exact=True)).to_have_count(0)
    check_spacing(dialog, ".tm-kan")
    assert not errors, errors
    browser.close()
    print("BUG-118 PASS: aligned header, 12px view gaps, light/dark desktop/mobile, add/view/persist/close and read-only access", flush=True)
