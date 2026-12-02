"""Step 9 - Merchant Center (via Viktor API): download the US feed (both ID formats), compare with Shopify,
check landing pages. Fills Mismatch, Disapproved, Missing from Merchant Center, GMC Landing Page Issues."""
import json, os
from concurrent.futures import ThreadPoolExecutor
import config as C
from common import fetch, live, load_products, log, num, replace_tab, viktor_run

# Runs inside Viktor. argv: account mode(shopify|alt) prefixes(comma) -> gmc.jsonl + stdout {prefix: finished}
VIKTOR_CODE = r'''
import asyncio, json, os, sys, time
from sdk.tools.pd_google_merchant_center import pd_google_merchant_center_proxy_post as post
ACC, MODE, PREFIXES = sys.argv[1], sys.argv[2], sys.argv[3].split(",")
T0 = time.time()
async def run(prefix):
    pat = f"online:en:US:shopify_US_{prefix}%" if MODE == "shopify" else f"online:en:US:{prefix}%"
    Q = ("SELECT product_view.id, product_view.price_micros, product_view.availability, product_view.aggregated_destination_status, "
         f"product_view.item_issues FROM ProductView WHERE product_view.id LIKE '{pat}'")
    rows, token, b = [], None, {}
    while time.time() - T0 < 420:
        body = {"query": Q, "pageSize": 1000}
        if token: body["pageToken"] = token
        for _ in range(3):
            b = json.loads((await post(url=f"/content/v2.1/{ACC}/reports/search", json_body=body, timeout_ms=120000))["content"])["body"]
            if "error" not in b: break
            await asyncio.sleep(5)
        if "error" in b: return prefix, rows, False
        for r in b.get("results", []):
            p = r["productView"]; i = p["id"]
            rows.append(json.dumps({"id": i.split("shopify_US_")[-1] if MODE == "shopify" else i[len("online:en:US:"):],
                                    "p": p.get("priceMicros"), "a": p.get("availability"), "s": p.get("aggregatedDestinationStatus"),
                                    "i": [((x.get("issueType") or {}).get("code", "") + (" (" + (x.get("issueType") or {}).get("canonicalAttribute", "").replace("n:", "") + ")" if (x.get("issueType") or {}).get("canonicalAttribute") else ""))
                                          for x in p.get("itemIssues", [])][:5]}))
        token = b.get("nextPageToken")
        if not token: return prefix, rows, True
    return prefix, rows, False
async def main():
    res = await asyncio.gather(*(run(p) for p in PREFIXES))
    with open(os.path.join(os.environ["VIKTOR_OUTPUT_DIR"], "gmc.jsonl"), "w") as f:
        for _, rows, _ in res:
            if rows: f.write("\n".join(rows) + "\n")
    print(json.dumps({p: done for p, _, done in res}))
asyncio.run(main())
'''


def download_feed():
    out = os.path.join(C.DATA, "gmc_us.jsonl")
    tmp = out + ".tmp"; open(tmp, "w").close()
    for mode in ("shopify", "alt"):
        queue = [str(d) for d in range(1, 10)]
        while queue:
            batches = [queue[i:i + 5] for i in range(0, len(queue), 5)]; queue = []
            def one(prefixes):
                try:
                    stdout, files = viktor_run(VIKTOR_CODE, [C.GMC_ACCOUNT, mode, ",".join(prefixes)])
                except RuntimeError as e:   # Viktor run timed out / failed: retry these parts as smaller pieces
                    log(f"  GMC run failed ({str(e)[:80]}) - splitting {prefixes} into smaller parts")
                    return {p: False for p in prefixes}, b""
                return json.loads(stdout.strip().splitlines()[-1]), (files[0] if files else b"")
            with ThreadPoolExecutor(3) as ex:
                for status, data in ex.map(one, batches):
                    with open(tmp, "ab") as f: f.write(data)
                    unfinished = [p for p, done in status.items() if not done]
                    queue += [p + str(d) for p in unfinished if len(p) < 14 for d in range(10)]
                    log(f"  GMC {mode}: {sum(status.values())} prefixes done, {len(unfinished)} split further")
    os.replace(tmp, out)


def run(args):
    if not args.skip_download: download_feed()
    G = {}
    for line in open(os.path.join(C.DATA, "gmc_us.jsonl"), encoding="utf-8"):
        if line.strip(): o = json.loads(line); G[o["id"]] = o
    log(f"GMC US items: {len(G)}")
    P = load_products()
    meta = {}
    mp = os.path.join(C.DATA, "pages_meta.jsonl")
    if os.path.exists(mp):
        for line in open(mp, encoding="utf-8"): m = json.loads(line); meta[m["url"].rstrip("/").rsplit("/", 1)[-1]] = m
    rows = {t: [] for t in ("Merchant Center Mismatch", "Merchant Center Disapproved", "Missing from Merchant Center", "GMC Landing Page Issues")}
    landing = []
    for h, p in P.items():
        url, pid = f"{C.BASE}/products/{h}", num(p["id"])
        found, mism, bad, instock_gmc = [], [], [], False
        for v in p["_var"]:
            g = G.get(f"{pid}_{num(v['id'])}") or G.get(f"{pid}_{(v.get('sku') or '').lower()}")
            if not g: continue
            found.append(v); instock_gmc |= g["a"] == "IN_STOCK"
            site_prices = {round(float(x), 2) for x in (v.get("price"), v.get("compareAtPrice")) if x}
            gp = round(int(g["p"] or 0) / 1e6, 2)
            sa = "In stock" if v.get("availableForSale") else "Out of stock"
            ga = {"IN_STOCK": "In stock", "OUT_OF_STOCK": "Out of stock"}.get(g["a"], (g["a"] or "").title())
            if gp not in site_prices or sa != ga: mism.append([v.get("sku") or num(v["id"]), float(v["price"]), gp, sa, ga])
            if g.get("s") and g["s"] != "ELIGIBLE": bad.append((g["s"], g.get("i") or []))
        if not live(p):
            if found and p["status"] != "ACTIVE": rows["GMC Landing Page Issues"].append([url, p["title"], f"Product is {p['status'].lower()} in Shopify but still in Merchant Center"])
            continue
        if not found:
            rows["Missing from Merchant Center"].append([url, p["title"], "In stock" if any(v.get("availableForSale") for v in p["_var"]) else "Sold out", len(p["_var"])]); continue
        if mism: rows["Merchant Center Mismatch"].append([url, p["title"]] + mism[0] + [f"{len(mism)} of {len(found)}"])
        if bad:
            iss = sorted({i for _, ii in bad for i in ii if i})
            rows["Merchant Center Disapproved"].append([url, p["title"], bad[0][0].replace("_", " ").title(), ", ".join(iss)[:300], f"{len(bad)} of {len(found)}"])
        if instock_gmc: landing.append((url, p, meta.get(h)))
    # landing pages of in-stock GMC products must load, be indexable and buyable
    def check(item):
        url, p, m = item
        if m is None:
            r, _ = fetch(url, allow_redirects=True)
            m = {"status": getattr(r, "status_code", "error"), "noindex": "noindex" in getattr(r, "text", "")[:20000].lower() and 'name="robots"' in getattr(r, "text", "")}
        probs = []
        if m.get("status") not in (200,): probs.append(f"Page returns {m.get('status')}")
        if m.get("noindex"): probs.append("Page is noindex")
        if m.get("final") and m["final"].split("?")[0].rstrip("/") != url: probs.append(f"Redirects to {m['final']}")
        if not any(v.get("availableForSale") for v in p["_var"]): probs.append("Sold out on site but in stock in Merchant Center")
        return [url, p["title"], "; ".join(probs)] if probs else None
    with ThreadPoolExecutor(C.WORKERS) as ex:
        rows["GMC Landing Page Issues"] += [r for r in ex.map(check, landing[: args.limit or None]) if r]
    rows["Missing from Merchant Center"].sort(key=lambda r: r[2] != "In stock")
    for t, r in rows.items(): replace_tab(t, r)
