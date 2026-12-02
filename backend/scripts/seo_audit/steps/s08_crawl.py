"""Step 8 - internal links: crawl from the homepage (breadth-first) to find each product's click depth;
products not reached within MAX_CLICK_DEPTH clicks -> Crawl Depth over 3; live products in no published
collection and not linked anywhere in the crawl -> Orphan Products."""
import json, os
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urljoin, urlparse, parse_qs
from bs4 import BeautifulSoup
import config as C
from common import fetch, live, load_products, log, replace_tab

SKIP = ("/cart", "/account", "/search", "/checkout", "/policies", "/apps/", "/tools/", "/cdn/")


def norm(base, href):
    u = urljoin(base, href.split("#")[0])
    p = urlparse(u)
    if p.netloc not in (urlparse(C.BASE).netloc, urlparse(C.BASE).netloc.replace("www.", "")): return None
    if p.path.startswith(SKIP) or p.path.endswith((".jpg", ".png", ".pdf", ".xml")): return None
    if "/products/" in p.path: return C.BASE + "/products/" + p.path.rstrip("/").rsplit("/", 1)[-1]
    q = parse_qs(p.query).get("page")
    return C.BASE + p.path.rstrip("/") + (f"?page={q[0]}" if q else "")


def links(u):
    r, _ = fetch(u, allow_redirects=True)
    if isinstance(r, Exception) or r.status_code != 200: return u, []
    soup = BeautifulSoup(r.text, "lxml")
    return u, [x for x in (norm(r.url, a["href"]) for a in soup.find_all("a", href=True)) if x]


def run(args):
    depth = {C.BASE: 0}; product_depth = {}; linked_products = set()
    frontier = [C.BASE]; fetched = 0; cap = args.limit or 20000
    for d in range(C.MAX_CLICK_DEPTH):
        nxt = []
        with ThreadPoolExecutor(C.WORKERS) as ex:
            for u, outs in ex.map(links, frontier[: max(0, cap - fetched)]):
                fetched += 1
                for o in outs:
                    if "/products/" in o:
                        linked_products.add(o); product_depth.setdefault(o, d + 1)
                    elif o not in depth:
                        depth[o] = d + 1; nxt.append(o)
        log(f"  depth {d + 1}: {len(nxt)} new pages, {len(product_depth)} products reached, {fetched} pages fetched")
        frontier = nxt
    P = load_products()
    cols = {json.loads(l)["handle"] for l in open(os.path.join(C.DATA, "collections.jsonl"), encoding="utf-8")
            if json.loads(l).get("published")}
    sitemap = json.load(open(os.path.join(C.DATA, "sitemap.json")))["products"]
    deep, orphan = [], []
    for u in sitemap:
        h = u.rstrip("/").rsplit("/", 1)[-1]; p = P.get(h)
        key = C.BASE + "/products/" + h
        if key not in product_depth:
            deep.append([u, (p or {}).get("title", h), f"more than {C.MAX_CLICK_DEPTH}"])
        if p and live(p) and not (set(p["_col"]) & cols) and key not in linked_products:
            orphan.append([u, p["title"], "Not in any published collection and no internal link found"])
    log(f"  reached {len(product_depth)} of {len(sitemap)} products within {C.MAX_CLICK_DEPTH} clicks")
    replace_tab("Crawl Depth over 3", deep)
    replace_tab("Orphan Products", orphan)
