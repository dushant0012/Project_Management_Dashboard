"""Step 10 - Core Web Vitals, mobile usability and accessibility.
PageSpeed Insights (mobile) on a sample of pages + accessibility counts collected on every product page in step 3."""
import json, os, random, time
from collections import Counter
import requests
import config as C
from common import log, replace_tab

PSI = "https://www.googleapis.com/pagespeedonline/v5/runPagespeed"
MOBILE_AUDITS = ("viewport", "font-size", "tap-targets")


class QuotaOut(Exception):
    pass


def psi(u):
    params = [("url", u), ("strategy", "mobile")] + [("category", c) for c in ("performance", "accessibility", "seo")]
    if C.env("PAGESPEED_API_KEY"): params.append(("key", C.env("PAGESPEED_API_KEY")))
    for a in range(4):
        r = requests.get(PSI, params=params, timeout=180)
        if r.status_code == 429 and "per day" in r.text: raise QuotaOut()
        if r.status_code == 429: time.sleep(60 * (a + 1)); continue
        if r.ok: return r.json()
        time.sleep(10)
    return None


def run(args):
    urls = json.load(open(os.path.join(C.DATA, "sitemap.json")))
    random.seed(1)
    n = args.limit or C.PAGESPEED_SAMPLE
    sample = [(C.BASE + "/", "Homepage")] + [(u, "Collection") for u in urls["collections"][:10]] + \
             [(u, "Product") for u in random.sample(urls["products"], min(n, len(urls["products"])))]
    rows, a11y_rows, quota_msg = [], [], ""
    if not C.PAGESPEED_ENABLED: sample = []; log('  page speed is switched off (config.PAGESPEED_ENABLED) - accessibility only')
    for i, (u, kind) in enumerate(sample, 1):
        try: d = psi(u)
        except QuotaOut:
            quota_msg = "PageSpeed daily quota used up - add PAGESPEED_API_KEY to .env and run --step 10 again"
            log("  " + quota_msg); break
        if not d: rows.append([u, kind, "PageSpeed API failed", "", "", "", "", "", ""]); continue
        lr = d["lighthouseResult"]; au = lr["audits"]; cat = lr["categories"]
        sc = lambda k: round((cat.get(k, {}).get("score") or 0) * 100)
        val = lambda k: au.get(k, {}).get("numericValue")
        mob = [au[k]["title"] for k in MOBILE_AUDITS if k in au and au[k].get("score") not in (None, 1)]
        rows.append([u, kind, sc("performance"), round((val("largest-contentful-paint") or 0) / 1000, 2),
                     round(val("cumulative-layout-shift") or 0, 3), round(val("total-blocking-time") or 0), sc("accessibility"), sc("seo"),
                     "; ".join(mob) or "OK"])
        for ref in cat.get("accessibility", {}).get("auditRefs", []):
            a = au.get(ref["id"], {})
            if a.get("score") == 0: a11y_rows.append([u, kind, a.get("title", ref["id"]), len((a.get("details") or {}).get("items", [])) or 1])
        if i % 20 == 0: log(f"  pagespeed {i}/{len(sample)}")
        time.sleep(0 if C.env("PAGESPEED_API_KEY") else 4)
    if C.PAGESPEED_ENABLED and (rows or not quota_msg): replace_tab("Page Speed & Core Web Vitals", rows)

    # accessibility from every product page (step 3): template-wide problems -> one summary row
    mp = os.path.join(C.DATA, "pages_meta.jsonl"); per = Counter(); pages = 0; examples = {}
    if os.path.exists(mp):
        for line in open(mp, encoding="utf-8"):
            m = json.loads(line)
            if "a11y" not in m: continue
            pages += 1
            for k, v in m["a11y"].items(): per[k] += 1; examples.setdefault(k, (m["url"], v))
    for k, cnt in per.most_common():
        url, v = examples[k]
        a11y_rows.append([f"All product pages ({cnt} of {pages})" if cnt > 0.9 * pages else url, "Product (template)" if cnt > 0.9 * pages else "Product",
                          k, cnt if cnt > 0.9 * pages else v])
    replace_tab("Accessibility Issues", a11y_rows)
    if quota_msg: raise SystemExit(quota_msg)
