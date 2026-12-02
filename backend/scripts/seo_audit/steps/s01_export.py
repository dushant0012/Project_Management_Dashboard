"""Step 1 - Shopify Admin exports (read-only): TDO products (bulk), collections (paged), URL redirects (bulk),
WDO products (bulk)."""
import json, os, time
import config as C
from common import bulk_export, gql, log

PRODUCTS = '''{ products { edges { node {
  id handle title vendor status templateSuffix onlineStoreUrl descriptionHtml
  seo { title description }
  collections { edges { node { handle } } }
  media { edges { node { ... on MediaImage { id alt status image { url } originalSource { fileSize } } } } }
  variants { edges { node { id price compareAtPrice barcode sku availableForSale } } }
} } } }'''
COLLECTIONS_PAGE = '''query($after:String){ collections(first:250, after:$after){ pageInfo{hasNextPage endCursor}
  nodes{ id handle title updatedAt productsCount{count} seo{title description} descriptionHtml } } }'''
REDIRECTS = "{ urlRedirects { edges { node { id path target } } } }"
WDO_PRODUCTS = "{ products { edges { node { id handle title vendor status onlineStoreUrl descriptionHtml } } } }"


def export_collections(store, path):
    """Paged query (bulk export of collections fails on Shopify's side). Published = listed in the live sitemap."""
    sm = os.path.join(C.DATA, "sitemap.json")
    if os.path.exists(sm): cols = json.load(open(sm))["collections"]
    else:
        from s02_sitemap import sitemap_urls
        cols = sitemap_urls()["collections"]
    published = {u.rstrip("/").rsplit("/", 1)[-1] for u in cols}
    out, after = [], None
    while True:
        d = gql(store, COLLECTIONS_PAGE, {"after": after})
        if d.get("errors"): raise SystemExit(f"collections query error: {d['errors'][:1]}")
        c = d["data"]["collections"]
        out += c["nodes"]
        if not c["pageInfo"]["hasNextPage"]: break
        after = c["pageInfo"]["endCursor"]
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        for n in out:
            n["published"] = n["handle"] in published if published else True
            f.write(json.dumps(n) + "\n")
    os.replace(path + ".tmp", path)
    log(f"  collections: {len(out)} ({sum(1 for n in out if n['published'])} published)")


def run(args):
    jobs = [(C.STORE, PRODUCTS, "products.jsonl"), (C.STORE, None, "collections.jsonl"),
            (C.STORE, REDIRECTS, "redirects.jsonl"), (C.WHOLESALE_STORE, WDO_PRODUCTS, "wdo_products.jsonl")]
    failed = []
    for store, q, fn in jobs:
        path = os.path.join(C.DATA, fn)
        if not args.fresh and os.path.exists(path) and os.path.getsize(path) and time.time() - os.path.getmtime(path) < 12 * 3600:
            log(f"export {fn}: already exported in the last 12 h - skip"); continue
        log(f"export {store} -> {fn}")
        try:
            export_collections(store, path) if q is None else bulk_export(store, q, path)
        except (Exception, SystemExit) as e:  # keep going; the step that needs this file will say so
            log(f"  FAILED {fn}: {e}"); failed.append(fn)
    if failed: raise SystemExit(f"exports failed: {failed} (other steps still run)")
