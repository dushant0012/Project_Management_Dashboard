"""Step 6 - site-wide checks (one row each): duplicate-URL patterns, private pages indexable, http/www,
social tags, hreflang, robots.txt, tracking on non-product templates."""
import json, os, re
from bs4 import BeautifulSoup
import config as C
from common import S, fetch, log, replace_tab


def page(u):
    r, ms = fetch(u, allow_redirects=True)
    if isinstance(r, Exception): return None, None, str(r)[:80]
    return r, BeautifulSoup(r.text, "lxml"), None


def robots_meta(soup):
    m = soup.find("meta", attrs={"name": "robots"}) if soup else None
    return (m.get("content") or "") if m else "index (no tag)"


def canon(soup):
    c = soup.find("link", rel="canonical") if soup else None
    return c.get("href", "") if c else ""


def run(args):
    rows = []
    add = lambda check, result, fix="": rows.append([check, result, fix])
    urls = json.load(open(os.path.join(C.DATA, "sitemap.json")))
    prod = urls["products"][0]; coll = (urls["collections"] or [C.BASE + "/collections/all"])[0]
    robots_txt = S.get(C.BASE + "/robots.txt", timeout=30).text

    # http -> https, non-www -> www
    for label, u in (("HTTP → HTTPS redirect", C.BASE.replace("https://", "http://") + "/"),
                     ("non-www → www redirect", C.BASE.replace("www.", "") + "/")):
        r, _, err = page(u)
        ok = r is not None and r.url.startswith(C.BASE)
        add(label, f"OK ({len(r.history)} hop) → {r.url}" if ok else f"PROBLEM: ends at {r.url if r else err}",
            "" if ok else "Force HTTPS + primary www domain in Shopify Domains")

    # private / thin pages that must not be indexed
    for label, u, robots_rule in (("Search results (/search) indexable", C.BASE + "/search?q=dress", "/search"),
                                  ("Cart page indexable", C.BASE + "/cart", "/cart"),
                                  ("Account page indexable", C.BASE + "/account", "/account"),
                                  ("Checkout indexable", C.BASE + "/checkout", "/checkout")):
        r, soup, err = page(u)
        blocked = re.search(rf"Disallow:\s*{re.escape(robots_rule)}", robots_txt) is not None
        noidx = "noindex" in robots_meta(soup).lower()
        status = r.status_code if r is not None else err
        moved = r is not None and r.url.split("?")[0].rstrip("/") != u.split("?")[0].rstrip("/")
        bad = r is not None and r.status_code == 200 and not noidx and not moved
        add(label, f"{'INDEXABLE' if bad else 'OK'} - status {status}{f', redirects to {r.url}' if moved else ''}, robots meta '{robots_meta(soup)}', robots.txt {'blocks' if blocked else 'does not block'}",
            "Add noindex to this template (robots.txt block alone does not remove indexed pages)" if bad else "")

    # Shopify duplicate URL patterns
    tests = (("Collection-scoped product URL", f"{coll}/products/{prod.rsplit('/', 1)[-1]}", prod),
             ("Variant URL (?variant=)", prod + "?variant=1", prod),
             ("Tag-filter collection page", coll + "/" + "sale", coll),
             ("Sorted collection (?sort_by=)", coll + "?sort_by=price-ascending", coll),
             ("Paginated collection (?page=2)", coll + "?page=2", None))
    for label, u, expect in tests:
        r, soup, err = page(u)
        c = canon(soup)
        if r is None: add(label, f"error {err}"); continue
        if r.status_code != 200: add(label, f"OK - returns {r.status_code}"); continue
        if expect is None:
            ok = c.rstrip("/") in (u.rstrip("/"), "")
            add(label, f"canonical {c or 'missing'} ({'self - OK' if ok else 'points elsewhere'})", "" if ok else "Paginated pages should self-canonicalise")
            continue
        ok = c.rstrip("/") == expect.rstrip("/") or "noindex" in robots_meta(soup).lower()
        add(label, f"{'OK' if ok else 'DUPLICATE'} - canonical {c or 'missing'}, robots '{robots_meta(soup)}'",
            "" if ok else "Canonical must point to the main URL (or noindex this template)")

    # social tags & hreflang & tracking on templates
    for label, u in (("Homepage", C.BASE + "/"), ("Product page", prod), ("Collection page", coll)):
        r, soup, err = page(u)
        if soup is None: add(f"{label}: social tags", f"error {err}"); continue
        need = ["og:title", "og:description", "og:image", "og:url", "og:type"] + (["og:price:amount", "og:price:currency"] if label == "Product page" else [])
        miss = [p for p in need if not soup.find("meta", property=p)]
        tw = [n for n in ("twitter:card", "twitter:title", "twitter:image") if not soup.find("meta", attrs={"name": n})]
        add(f"{label}: Open Graph (Facebook/Pinterest)", "OK" if not miss else "Missing " + ", ".join(miss),
            "" if not miss else "Add the missing og: tags in the theme (Pinterest Rich Pins need og:price on products)")
        add(f"{label}: Twitter/X card", "OK" if not tw else "Missing " + ", ".join(tw), "" if not tw else "Add twitter: meta tags in the theme")
        pin = soup.find("meta", attrs={"name": "p:domain_verify"})
        if label == "Homepage": add("Pinterest domain verification", "OK" if pin else "Not found", "" if pin else "Claim the site in Pinterest Business")
        tr = [n for n, ok in (("GA4", re.search(r"G-[A-Z0-9]{6,}", r.text)), ("Google Ads", re.search(r"AW-\d{6,}", r.text)),
                              ("Klaviyo", "klaviyo" in r.text.lower())) if not ok]
        add(f"{label}: tracking (GA4, Google Ads, Klaviyo)", "OK" if not tr else "Missing " + ", ".join(tr), "" if not tr else "Add tag to theme")
        # hreflang
        alts = [(l.get("hreflang"), l.get("href")) for l in soup.find_all("link", rel="alternate", hreflang=True)]
        if not alts:
            add(f"{label}: hreflang", "None (single country/language) - OK if you only sell in one market")
        else:
            bad = []
            for lang, href in alts:
                rr, ss, e = page(href)
                if rr is None or rr.status_code != 200: bad.append(f"{lang} {href} → {rr.status_code if rr is not None else e}")
                elif not any(l.get("href", "").rstrip("/") == u.rstrip("/") for l in ss.find_all("link", rel="alternate", hreflang=True)):
                    bad.append(f"{lang} no return link")
            add(f"{label}: hreflang ({len(alts)} tags)", "OK" if not bad else "; ".join(bad)[:400],
                "" if not bad else "Each alternate must return 200 and link back")

    # robots.txt
    dis = re.findall(r"Disallow:\s*(\S+)", robots_txt)
    add("robots.txt", f"{len(dis)} Disallow rules; sitemap listed: {'yes' if 'Sitemap:' in robots_txt else 'no'}",
        "" if "Sitemap:" in robots_txt else "Add Sitemap: line")
    replace_tab("Site-wide Issues", rows)
