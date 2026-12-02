"""Step 2 - read the live sitemap, save URL lists, fill Missing from Sitemap."""
import json, os
import xml.etree.ElementTree as ET
import config as C
from common import S, load_products, live, log, replace_tab

NS = {"s": "http://www.sitemaps.org/schemas/sitemap/0.9"}


def sitemap_urls():
    idx = ET.fromstring(S.get(C.BASE + "/sitemap.xml", timeout=60).content)
    out = {"products": [], "collections": [], "pages": [], "blogs": []}
    for sm in [l.text for l in idx.findall(".//s:loc", NS) if l.text]:
        kind = next((k for k in out if f"sitemap_{k}" in sm), None)
        if not kind: continue
        root = ET.fromstring(S.get(sm, timeout=120).content)
        out[kind] += [l.text for l in root.findall("s:url/s:loc", NS) if l.text]
    return out


def run(args):
    urls = sitemap_urls()
    urls["products"] = [u for u in urls["products"] if "/products/" in u]
    json.dump(urls, open(os.path.join(C.DATA, "sitemap.json"), "w"))
    log("sitemap:", {k: len(v) for k, v in urls.items()})
    inmap = {u.rstrip("/").rsplit("/", 1)[-1] for u in urls["products"]}
    rows = []
    for p in load_products().values():
        if p["status"] == "ACTIVE" and p["handle"] not in inmap:
            rows.append([f"{C.BASE}/products/{p['handle']}", p["title"],
                         "Live on site but not in sitemap" if p.get("onlineStoreUrl") else "Active but not published to Online Store"])
    rows.sort(key=lambda r: r[2] != "Live on site but not in sitemap")
    replace_tab("Missing from Sitemap", rows)
