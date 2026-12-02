"""Step 3 - every product page once (unstable problems re-checked) + Admin data. Batched, resumable.
Fills the product-level tabs, then Duplicate Titles / Meta at the end."""
import html, json, os, re
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlparse
from urllib.robotparser import RobotFileParser
from bs4 import BeautifulSoup
import config as C
from common import S, TODAY, append_once, fetch, link_status, load_products, log, replace_tab, save_state, state

META = os.path.join(C.DATA, "pages_meta.jsonl")
STEP_TABS = ["404 - Dead Products", "Server Errors 5xx", "Redirect Chains", "Soft 404", "Slow Pages", "Missing Titles",
             "Title Length", "Missing Meta Descriptions", "Meta Description Length", "H1 Issues", "Canonical Issues",
             "Noindex Pages", "Blocked by Robots.txt", "Thin Content", "Missing Image Alt Text", "Oversized Images",
             "Broken Outbound Links", "Product Schema Issues", "Out of Stock Indexed", "Open Graph Missing",
             "Tracking Missing", "Mixed Content", "URL Format Issues"]
_rp = None
words = lambda h: len(html.unescape(re.sub(r"<[^>]+>", " ", h or "")).split())


def robots():
    global _rp
    if _rp is None:
        _rp = RobotFileParser(); _rp.parse(S.get(C.BASE + "/robots.txt", timeout=30).text.splitlines())
    return _rp


def schema_problems(soup, variant_prices):
    prod = None
    for s in soup.find_all("script", type="application/ld+json"):
        try: d = json.loads(s.string or "", strict=False)
        except Exception: continue
        for it in (d if isinstance(d, list) else d.get("@graph", [d])):
            if isinstance(it, dict) and it.get("@type") in ("Product", "ProductGroup"): prod = it
    if not prod: return "No Product schema"
    offers = []
    for v in prod.get("hasVariant", []) or [prod]:
        o = v.get("offers") or {}
        offers += o if isinstance(o, list) else [o]
    miss = [f for f, ok in (("price", any(o.get("price") not in (None, "") for o in offers)),
                            ("availability", any(o.get("availability") for o in offers)),
                            ("brand", bool(prod.get("brand")))) if not ok]
    msg = ("Missing: " + ", ".join(miss)) if miss else ""
    sp = {round(float(o["price"]), 2) for o in offers if str(o.get("price", "")).replace(".", "", 1).isdigit()}
    if sp and variant_prices and not sp <= variant_prices:
        msg += ("; " if msg else "") + f"Schema price {sorted(sp)[0]} not a live price ({sorted(variant_prices)[0]})"
    return msg


def a11y(soup):
    """Simple accessibility checks on the rendered HTML."""
    out = {}
    def add(k, n):
        if n: out[k] = n
    add("Buttons without accessible name", sum(1 for b in soup.find_all("button") if not b.get_text(strip=True) and not b.get("aria-label") and not b.get("aria-labelledby")))
    add("Links without text", sum(1 for a in soup.find_all("a", href=True) if not a.get_text(strip=True) and not a.get("aria-label") and not a.find("img", alt=True)))
    labelled = {l.get("for") for l in soup.find_all("label") if l.get("for")}
    add("Form fields without label", sum(1 for i in soup.find_all(["input", "select", "textarea"])
                                         if i.get("type") not in ("hidden", "submit", "button") and i.get("id") not in labelled
                                         and not i.get("aria-label") and not i.get("aria-labelledby") and not i.get("placeholder")))
    add("Images without alt attribute", sum(1 for i in soup.find_all("img") if i.get("alt") is None))
    if not (soup.html and soup.html.get("lang")): out["Missing page language"] = 1
    return out


def page_check(u):
    """One GET -> (issues {(tab,key): extra}, unstable keys, meta)."""
    out, unstable = {}, set()
    r, ms = fetch(u, allow_redirects=True)
    if isinstance(r, Exception):
        k = ("Redirect Chains", "x") if "redirect" in str(type(r)).lower() else ("Server Errors 5xx", "x")
        return {k: ["Redirect loop", "10+"] if k[0] == "Redirect Chains" else ["No response"]}, {k}, {"url": u, "status": "error"}
    base = {"url": u, "status": r.status_code, "final": r.url}
    if r.status_code in (404, 410): k = ("404 - Dead Products", "x"); return {k: [r.status_code, "Sitemap"]}, {k}, base
    if r.status_code >= 500: k = ("Server Errors 5xx", "x"); return {k: [r.status_code]}, {k}, base
    if r.history:
        k = ("Redirect Chains", "x"); unstable.add(k)
        out[k] = [" → ".join([u] + [h.headers.get("Location", "") for h in r.history]), len(r.history)]
    soup = BeautifulSoup(r.text, "lxml"); page = r.text
    title = re.sub(r"\s+", " ", soup.title.string or "").strip() if soup.title and soup.title.string else ""
    if re.search(r"page not found|404 not found|^404\b", title.lower()):
        k = ("Soft 404", "x"); return {k: [title]}, {k}, {**base, "status": "soft404"}
    if ms > C.SLOW_MS: k = ("Slow Pages", "x"); out[k] = [ms]; unstable.add(k)
    if not title: out[("Missing Titles", "x")] = []
    elif not C.TITLE_MIN <= len(title) <= C.TITLE_MAX:
        out[("Title Length", "x")] = [title, len(title), "Too long" if len(title) > C.TITLE_MAX else "Too short"]
    md = soup.find("meta", attrs={"name": "description"}); desc = (md.get("content") or "").strip() if md else ""
    if not desc: out[("Missing Meta Descriptions", "x")] = []
    elif not C.DESC_MIN <= len(desc) <= C.DESC_MAX:
        out[("Meta Description Length", "x")] = [desc, len(desc), "Too long" if len(desc) > C.DESC_MAX else "Too short"]
    h1 = soup.find_all("h1")
    if len(h1) != 1: out[("H1 Issues", "x")] = [len(h1), "Missing" if not h1 else "Multiple"]
    c = soup.find("link", rel="canonical"); canon = c.get("href", "") if c else ""
    if not canon: out[("Canonical Issues", "x")] = ["", "Missing"]
    elif canon.rstrip("/") != r.url.split("?")[0].rstrip("/"): out[("Canonical Issues", "x")] = [canon, "Points to a different URL"]
    rb = soup.find("meta", attrs={"name": "robots"}); rbc = (rb.get("content") or "") if rb else ""
    noindex = "noindex" in rbc.lower()
    if noindex: out[("Noindex Pages", "x")] = [rbc]
    if not robots().can_fetch("*", u): out[("Blocked by Robots.txt", "x")] = []
    path = urlparse(u).path
    if path != path.lower(): out[("URL Format Issues", "x")] = ["Uppercase letters"]
    elif re.search(r"[^a-z0-9/\-]", path): out[("URL Format Issues", "x")] = ["Special characters"]
    m = re.findall(r'(?:src|href)=["\'](http://[^"\']+)', page)
    if m: out[("Mixed Content", "x")] = [m[0]]
    og = [p for p in ("og:title", "og:description", "og:image", "og:price:amount") if not soup.find("meta", property=p)]
    if og: out[("Open Graph Missing", "x")] = [", ".join(og)]
    tr = [n for n, ok in (("GA4", re.search(r"G-[A-Z0-9]{6,}", page)), ("Google Ads", re.search(r"AW-\d{6,}", page)),
                          ("Klaviyo", "klaviyo" in page.lower())) if not ok]
    if tr: out[("Tracking Missing", "x")] = [", ".join(tr)]
    return out, unstable, {**base, "title": title, "desc": desc, "noindex": noindex, "a11y": a11y(soup), "soup": soup}


def audit(u, P):
    p = P.get(u.rstrip("/").rsplit("/", 1)[-1])
    iss, unstable, meta = page_check(u)
    if unstable:  # confirm status / redirect / speed problems with a second request
        iss2, _, meta2 = page_check(u)
        iss = {k: (iss2[k] if k in iss2 else v) for k, v in iss.items() if k not in unstable or k in iss2}
        meta = meta if meta.get("soup") else meta2
    name = (p or {}).get("title") or meta.get("title", "")
    soup = meta.pop("soup", None)
    if p and soup is not None:
        w = words(p.get("descriptionHtml"))
        if w < C.THIN_WORDS: iss[("Thin Content", "x")] = [w]
        if not any(v.get("availableForSale") for v in p["_var"]) and not meta["noindex"]:
            iss[("Out of Stock Indexed", "x")] = ["Sold out (all variants)"]
        imgs = p["_img"]
        no_alt = [i for i in imgs if not (i.get("alt") or "").strip()]
        if no_alt: iss[("Missing Image Alt Text", "x")] = [len(no_alt), len(imgs)]
        for i in imgs:
            size = (i.get("originalSource") or {}).get("fileSize") or 0
            if size > C.OVERSIZED_BYTES: iss[("Oversized Images", i["id"])] = [(i.get("image") or {}).get("url", ""), size // 1024]
        for a in BeautifulSoup(p.get("descriptionHtml") or "", "lxml").find_all("a", href=True):
            h = a["href"].strip()
            if h.startswith("http") and "thedressoutlet.com" not in urlparse(h).netloc:
                st, _ = link_status(h)
                if (st == "No response" or st in (404, 410) or (isinstance(st, int) and st >= 500)) and link_status(h)[0] == st:
                    iss[("Broken Outbound Links", h)] = [h, st]
        prob = schema_problems(soup, {round(float(v["price"]), 2) for v in p["_var"]})
        if (p.get("vendor") or "").strip().lower() in C.GTIN_VENDORS:
            nob = sum(1 for v in p["_var"] if not (v.get("barcode") or "").strip())
            if nob: prob = (prob + "; " if prob else "") + f"Missing GTIN/barcode on {nob} of {len(p['_var'])} variants"
        if prob: iss[("Product Schema Issues", "x")] = [prob]
    meta["name"] = name
    return name, iss, meta


def run(args):
    st = state()
    if args.fresh or st.get("pages_run") is None:
        for t in STEP_TABS: replace_tab(t, [])
        if os.path.exists(META): os.remove(META)
        st = state(); st.update(pages_run=TODAY, pages_done=[], written=[w for w in st.get("written", []) if not w.startswith("p")]); save_state(st)
    urls = json.load(open(os.path.join(C.DATA, "sitemap.json")))["products"]
    if args.limit: urls = urls[:args.limit]
    P = load_products()
    done = set(state().get("pages_done", []))
    log(f"page checks: {len(urls)} products, {len(done)} batches already done")
    for start in range(0, len(urls), C.BATCH):
        key = f"p{start}"
        if key in done: continue
        batch = urls[start:start + C.BATCH]
        with ThreadPoolExecutor(C.WORKERS) as ex: res = list(ex.map(lambda u: audit(u, P), batch))
        rows = {}
        with open(META, "a", encoding="utf-8") as mf:
            for u, (name, iss, meta) in zip(batch, res):
                mf.write(json.dumps(meta) + "\n")
                for k, extra in iss.items(): rows.setdefault(k[0], []).append([u, name] + extra)
        for t, r in rows.items(): append_once(t, r, key)
        st = state(); st.setdefault("pages_done", []).append(key); save_state(st)
        log(f"PROGRESS {min(start + C.BATCH, len(urls))}/{len(urls)}  {sum(map(len, rows.values()))} issues")
    duplicates()


def duplicates():
    """Duplicate Titles / Meta from unique pages (re-runnable)."""
    meta = {}
    for line in open(META, encoding="utf-8"):
        m = json.loads(line); meta[m["url"]] = m
    for t, field in (("Duplicate Titles", "title"), ("Duplicate Meta Descriptions", "desc")):
        groups = {}
        for m in meta.values():
            if m.get(field): groups.setdefault(m[field], []).append(m)
        rows = [[m["url"], m.get("name") or m.get("title", ""), v, len(ms)] for v, ms in groups.items() if len(ms) > 1 for m in ms]
        rows.sort(key=lambda r: (r[2], r[0]))
        replace_tab(t, rows)
