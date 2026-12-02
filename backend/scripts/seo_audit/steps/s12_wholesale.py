"""Step 12 - duplicate content between retail (TDO) and wholesale (WDO): same description text."""
import html, json, os, re
import config as C
from common import live, load_products, log, replace_tab

norm = lambda h: re.sub(r"[^a-z0-9 ]", "", re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", h or "")).lower())).strip()


def run(args):
    path = os.path.join(C.DATA, "wdo_products.jsonl")
    if not os.path.exists(path) or not os.path.getsize(path):
        raise SystemExit("data/wdo_products.jsonl missing - run step 1 (WDO export) first")
    W = [json.loads(l) for l in open(path, encoding="utf-8")]
    W = [w for w in W if w.get("status") == "ACTIVE" and w.get("onlineStoreUrl")]
    by_text, by_shingle = {}, {}
    for w in W:
        t = norm(w.get("descriptionHtml"))
        if len(t.split()) >= 20: by_text.setdefault(t, w)
    P = load_products()
    rows = []
    for h, p in P.items():
        if not live(p): continue
        t = norm(p.get("descriptionHtml"))
        if len(t.split()) < 20: continue
        w = by_text.get(t)
        if w: rows.append([f"{C.BASE}/products/{h}", p["title"], w["onlineStoreUrl"], "Identical description", 100])
    log(f"  WDO live products: {len(W)}, identical TDO descriptions: {len(rows)}")
    replace_tab("Retail vs Wholesale Duplicates", rows)
