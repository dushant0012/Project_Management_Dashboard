"""Step 4 - request every product image file of live products; confirmed failures -> Broken Images."""
from concurrent.futures import ThreadPoolExecutor
import config as C
from common import link_status, live, load_products, log, replace_tab


def run(args):
    P = load_products()
    imgs = []
    for p in P.values():
        if not live(p): continue
        for i in p["_img"]:
            url = (i.get("image") or {}).get("url")
            if i.get("status") == "FAILED": imgs.append((p, url or i["id"], "failed"))
            elif url: imgs.append((p, url, None))
    if args.limit: imgs = imgs[:args.limit]
    log(f"images to check: {len(imgs)}")
    bad = []

    def check(item):
        p, url, pre = item
        if pre: return item, "Processing failed in Shopify"
        st = link_status(url)[0]
        if st == 200: return item, None
        st2 = link_status(url)[0]          # confirm
        return item, (st2 if st2 != 200 else None)

    with ThreadPoolExecutor(16) as ex:
        for n, (item, st) in enumerate(ex.map(check, imgs), 1):
            if st: bad.append([f"{C.BASE}/products/{item[0]['handle']}", item[0]["title"], item[1], st])
            if n % 20000 == 0: log(f"  images {n}/{len(imgs)}, broken so far {len(bad)}")
    replace_tab("Broken Images", bad)
