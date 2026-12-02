"""Step 5 - old URLs: Search Console 404 list + every Shopify URL redirect, live-checked twice.
Adds rows (Source = Search Console / Shopify redirect) to 404 - Dead Products, Redirect Chains, Server Errors 5xx.

Search Console list: put the dashboard export in data/gsc_pages.json (SEO dashboard -> Pages, not indexed)
or keep data/gsc_404_raw.txt. Format: {"data": {"rows": [{"url":..., "coverage":...}]}}."""
import json, os
from concurrent.futures import ThreadPoolExecutor
import config as C
from common import S, log, name_from_url, read_tab, replace_tab
import requests

TABS = ("404 - Dead Products", "Redirect Chains", "Server Errors 5xx")


def gsc_urls():
    for fn in ("gsc_pages.json", "gsc_404_raw.txt"):
        path = os.path.join(C.DATA, fn)
        if not os.path.exists(path): path = os.path.join(C.ROOT, fn)
        if os.path.exists(path):
            raw = open(path, encoding="utf-8").read()
            d = json.loads(raw[raw.index("{"):]); d = d.get("data", d)
            return [r["url"] for r in d["rows"] if r.get("coverage", "Not found (404)") in
                    ("Not found (404)", "Redirect error", "Server error (5xx)", "Page with redirect", "Soft 404")]
    log("  no Search Console export found (data/gsc_pages.json) - using Shopify redirects only")
    return []


def check(u):
    for a in range(3):
        try:
            r = S.get(u, timeout=30, allow_redirects=True)
            if r.status_code == 429: import time; time.sleep(15 * (a + 1)); continue
            return r.status_code, [h.headers.get("Location", "") for h in r.history], r.url
        except requests.TooManyRedirects: return "Redirect loop", [], ""
        except requests.RequestException: pass
    return "No response", [], ""


def both(u):
    a, b = check(u), check(u)
    return a if a[0] == b[0] else None


def run(args):
    sources = {u: "Search Console" for u in gsc_urls()}
    path = os.path.join(C.DATA, "redirects.jsonl")
    if os.path.exists(path):
        for line in open(path, encoding="utf-8"):
            o = json.loads(line); sources.setdefault(C.BASE + o["path"], "Shopify redirect")
    urls = list(sources)[: args.limit or None]
    log(f"old URLs to check: {len(urls)}")
    with ThreadPoolExecutor(C.WORKERS) as ex: res = dict(zip(urls, ex.map(both, urls)))
    rows = {t: [] for t in TABS}
    for u in urls:
        r = res[u]
        if not r: continue
        st, hops, final = r
        src = sources[u]
        if st in (404, 410): rows["404 - Dead Products"].append([u, name_from_url(u), st, f"{src}{' (redirect target is dead)' if hops else ''}"])
        elif st == "No response" or (isinstance(st, int) and st >= 500): rows["Server Errors 5xx"].append([u, name_from_url(u), st])
        elif st == "Redirect loop": rows["Redirect Chains"].append([u, name_from_url(u), "Redirect loop (never reaches a page)", "10+"])
        elif len(hops) >= 2:
            rows["Redirect Chains"].append([u, name_from_url(u), " → ".join([u] + hops) + f"  (ends {st})", len(hops)])
    # keep the sitemap rows from step 3, replace only this step's rows
    for t in TABS:
        keep = [r[:-1] for r in read_tab(t) if not any(s in " ".join(r) for s in ("Search Console", "Shopify redirect"))
                and not (t != "404 - Dead Products" and r and r[0] in sources)]
        replace_tab(t, keep + rows[t])
