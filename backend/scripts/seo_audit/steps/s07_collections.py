"""Step 7 - collections: empty collections, collection page SEO, pagination."""
import json, os, re
from concurrent.futures import ThreadPoolExecutor
from bs4 import BeautifulSoup
import config as C
from common import fetch, log, replace_tab


def check(c):
    u = f"{C.BASE}/collections/{c['handle']}"
    probs = []
    r, ms = fetch(u, allow_redirects=True)
    if isinstance(r, Exception) or r.status_code != 200:
        return u, c, [("Page does not load", str(getattr(r, "status_code", r))[:60])], []
    soup = BeautifulSoup(r.text, "lxml")
    t = re.sub(r"\s+", " ", soup.title.string or "").strip() if soup.title and soup.title.string else ""
    if not t: probs.append(("Missing title", ""))
    elif not C.TITLE_MIN <= len(t) <= C.TITLE_MAX: probs.append(("Title length", f"{len(t)} chars: {t}"))
    md = soup.find("meta", attrs={"name": "description"}); d = (md.get("content") or "").strip() if md else ""
    if not d: probs.append(("Missing meta description", ""))
    elif not C.DESC_MIN <= len(d) <= C.DESC_MAX: probs.append(("Meta description length", f"{len(d)} chars"))
    h1 = len(soup.find_all("h1"))
    if h1 != 1: probs.append(("H1 issue", f"{h1} H1 tags"))
    cn = soup.find("link", rel="canonical"); cn = cn.get("href", "") if cn else ""
    if cn.rstrip("/") != r.url.split("?")[0].rstrip("/"): probs.append(("Canonical issue", cn or "missing"))
    rb = soup.find("meta", attrs={"name": "robots"})
    if rb and "noindex" in (rb.get("content") or "").lower(): probs.append(("Noindex", rb.get("content")))
    if len(re.sub(r"<[^>]+>", " ", c.get("descriptionHtml") or "").split()) < 30: probs.append(("Thin collection description", "under 30 words"))
    # pagination: page 2 should load, self-canonicalise, be linked from page 1
    pag = []
    if soup.select('a[href*="page=2"]'):
        r2, _ = fetch(u + "?page=2")
        if isinstance(r2, Exception) or r2.status_code != 200: pag.append((u + "?page=2", "Page 2 does not load"))
        else:
            s2 = BeautifulSoup(r2.text, "lxml"); c2 = s2.find("link", rel="canonical"); c2 = c2.get("href", "") if c2 else ""
            if "page=2" not in c2: pag.append((u + "?page=2", f"Page 2 canonical points to {c2 or 'nothing'} (products deeper than page 1 lose crawl paths)"))
            rb2 = s2.find("meta", attrs={"name": "robots"})
            if rb2 and "noindex" in (rb2.get("content") or "").lower(): pag.append((u + "?page=2", "Page 2 is noindex"))
    return u, c, probs, pag


def run(args):
    cols = [json.loads(l) for l in open(os.path.join(C.DATA, "collections.jsonl"), encoding="utf-8")]
    pub = [c for c in cols if c.get("published")]
    log(f"collections: {len(cols)} total, {len(pub)} published")
    empty = [[f"{C.BASE}/collections/{c['handle']}", c["title"], 0] for c in pub if (c.get("productsCount") or {}).get("count", 0) == 0]
    replace_tab("Empty Collections", empty)
    todo = [c for c in pub if (c.get("productsCount") or {}).get("count", 0) > 0][: args.limit or None]
    issues, pag = [], []
    with ThreadPoolExecutor(C.WORKERS) as ex:
        for n, (u, c, probs, pg) in enumerate(ex.map(check, todo), 1):
            issues += [[u, c["title"], p, d] for p, d in probs]
            pag += [[pu, c["title"], p] for pu, p in pg]
            if n % 500 == 0: log(f"  collections {n}/{len(todo)}")
    replace_tab("Collection Issues", issues)
    replace_tab("Pagination Issues", pag)
