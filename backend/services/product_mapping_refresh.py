"""Verify store mappings against live IDs and exact SKUs; never edit stores."""
import json
import logging
import re
import sqlite3
import threading
import uuid
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor

from services.product_listing_checks import STORES, _shopify_query, resolve_targets
from config import settings

_refresh_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="mapping-refresh")
_refresh_lock = threading.Lock()
_refreshing = set()
_refresh_errors = {}

REFERENCE_QUERY = """query($ids:[ID!]!) { nodes(ids:$ids) { ... on Product {
 id title handle status vendor variants(first:5) { nodes { sku } }
} } }"""
SEARCH_QUERY = """query($q:String!,$after:String) {
 productVariants(first:50,query:$q,after:$after) {
 nodes { sku product { id title handle status vendor } }
 pageInfo { hasNextPage endCursor }
 } }"""


def style_skus(style, products):
    """Do not use fuzzy titles or neighbouring style prefixes as identity."""
    result = []
    for product in products:
        for variant in product.get("variants", []):
            sku = str(variant.get("sku") or "").strip()
            clean = sku[2:] if sku.upper().startswith("DD") else sku
            key = style.casefold()
            if sku and (clean.casefold() == key or clean.casefold().startswith(key + "-")):
                if sku not in result:
                    result.append(sku)
    return result[:5]


def exact_candidates(skus, variants):
    expected = {sku.casefold() for sku in skus}
    matches = {}
    for variant in variants:
        sku = str(variant.get("sku") or "").strip()
        product = variant.get("product") or {}
        if sku.casefold() in expected and product.get("id"):
            key = str(product["id"]).rsplit("/", 1)[-1]
            entry = matches.setdefault(key, {**product, "id": key, "matched_skus": []})
            if sku not in entry["matched_skus"]:
                entry["matched_skus"].append(sku)
    return list(matches.values())


def _references(store, targets):
    ids = sorted({pid for (_, s), target in targets.items() if s == store for pid in target["ids"]})
    result = {}
    for start in range(0, len(ids), 10):
        batch = ids[start:start + 10]
        nodes = _shopify_query(store, REFERENCE_QUERY, {"ids": ["gid://shopify/Product/" + pid for pid in batch]}).get("nodes")
        if not isinstance(nodes, list) or len(nodes) != len(batch):
            raise ValueError("Incomplete product-ID response")
        for pid, product in zip(batch, nodes):
            if product:
                product = {**product, "variants": (product.get("variants") or {}).get("nodes", [])}
            result[pid] = product
    return result


def _variant_search(store, query):
    # Query variants, not the first variant of a product-search result. The
    # matching SKU may be far beyond the product's first variant page.
    variants = []
    cursor = None
    seen = set()
    for _ in range(10):
        value = _shopify_query(store, SEARCH_QUERY, {"q": query, "after": cursor}).get("productVariants")
        if not isinstance(value, dict) or not isinstance(value.get("nodes"), list):
            raise ValueError("Incomplete SKU response")
        variants.extend(value["nodes"])
        page = value.get("pageInfo") or {}
        if page.get("hasNextPage") is False:
            return variants
        cursor = page.get("endCursor")
        if not cursor or cursor in seen:
            raise ValueError("Incomplete SKU pagination")
        seen.add(cursor)
    raise ValueError("SKU search exceeded its bounded page limit")


def _search_shopify(store, skus):
    query = " OR ".join("sku:" + json.dumps(sku) for sku in skus[:2])
    return exact_candidates(skus[:2], _variant_search(store, query))


def verify_absence(store, style):
    """Check all style variants before declaring that an exact-SKU miss is absent.

    Shopify supports SKU prefix searches. Post-filter the returned full SKUs so
    searching 136 cannot map style 136 to 1362 or a numbered retailer suffix.
    """
    if not re.fullmatch(r"[A-Za-z0-9_.-]+", style):
        raise ValueError("Style cannot be safely searched as an SKU prefix")
    variants = _variant_search(store, f"sku:{style}* OR sku:DD{style}*")
    compatible = style_skus(style, [{"variants": variants}])
    return exact_candidates(compatible, variants)


def confirm_style_candidates(style, store, candidates, targets):
    """Different colours may occur beyond the reference product's first slice.

    Confirm candidate SKUs against a live product already mapped in another
    store. A matching title or SKU prefix alone never authorizes a repair.
    """
    confirmed = []
    for candidate in candidates:
        for reference_store in STORES[:4]:
            if reference_store == store:
                continue
            ids = targets.get((style, reference_store), {}).get("ids", set())
            if not ids:
                continue
            try:
                matches = _search_shopify(reference_store, candidate.get("matched_skus") or [])
            except Exception:
                continue
            matching = next((p for p in matches if p["id"] in ids), None)
            if matching:
                confirmed.append({**candidate, "matched_skus": matching["matched_skus"],
                                  "reference_store": reference_store, "reference_product_id": matching["id"]})
                break
    return confirmed


def audit_shopify_store(store, styles, targets, references, reference_skus, progress=None):
    report = {}
    if references.get(store) is None:
        return {style: {"status": "unavailable", "existing_ids": sorted(targets.get((style, store), {}).get("ids", [])),
                        "reason": "Store connection could not be verified"} for style in styles}
    failed = False
    for index, style in enumerate(styles):
        ids = sorted(targets.get((style, store), {}).get("ids", []))
        known = [references.get(store, {}).get(pid) for pid in ids]
        if ids and all(product is not None for product in known):
            report[style] = {"status": "verified", "existing_ids": ids, "products": known}
        elif not reference_skus.get(style):
            report[style] = {"status": "unverified", "existing_ids": ids, "reason": "No live, style-specific reference SKU is available"}
        elif failed:
            report[style] = {"status": "unavailable", "existing_ids": ids, "reason": "Store lookup is unavailable; no repair made"}
        else:
            try:
                candidates = _search_shopify(store, reference_skus[style])
                wider = verify_absence(store, style) if not candidates else []
                if not candidates and wider:
                    candidates = confirm_style_candidates(style, store, wider, targets)
                report[style] = {"status": "matched" if len(candidates) == 1 else "ambiguous" if candidates or wider else "not_listed",
                                 "existing_ids": ids, "candidates": candidates, "searched_skus": reference_skus[style][:2],
                                 "style_candidates": wider, "style_search_complete": not candidates}
            except Exception:
                failed = True
                report[style] = {"status": "unavailable", "existing_ids": ids, "reason": "Live SKU lookup failed; no repair made"}
        if progress and (index + 1) % 10 == 0:
            progress(store, index + 1)
    return report


def _faire_catalog(service):
    products = []
    params = {"limit": 50}
    seen = set()
    for page in range(1, 201):
        payload = service._get("products", params=params)
        rows = payload.get("products")
        if not isinstance(rows, list):
            raise ValueError("Incomplete Faire catalogue")
        products.extend({"id": p["id"], "title": p.get("name"), "status": p.get("lifecycle_state"),
                         "variants": [{"sku": v.get("sku")} for v in p.get("variants", [])]} for p in rows)
        cursor = payload.get("cursor")
        if cursor:
            if cursor in seen:
                raise ValueError("Repeated Faire cursor")
            seen.add(cursor)
            params = {"limit": 50, "cursor": cursor}
        elif len(rows) < 50:
            return products
        else:
            params = {"limit": 50, "page": page + 1}
    raise ValueError("Faire catalogue exceeded its bounded page limit")


def audit_faire_store(store, styles, targets, reference_skus):
    from routes.products import _faire_im_service
    from faire_service import FaireService
    try:
        service = _faire_im_service(FaireService) if store == "faire_im" else FaireService()
    except ValueError:
        return {style: {"status": "unavailable", "reason": "Faire account token is not configured",
                        "existing_ids": sorted(targets.get((style, store), {}).get("ids", []))} for style in styles}
    try:
        products = _faire_catalog(service)
        by_id = {p["id"]: p for p in products}
        by_sku = defaultdict(list)
        for p in products:
            if str(p.get("status") or "").upper() == "DELETED":
                continue
            for variant in p["variants"]:
                sku = str(variant.get("sku") or "").strip()
                clean = sku[2:] if sku.upper().startswith("DD") else sku
                by_sku[clean.casefold()].append({"sku": clean, "product": p})
        report = {}
        for style in styles:
            ids = sorted(targets.get((style, store), {}).get("ids", []))
            for pid in ids:
                if pid not in by_id:
                    try:
                        p = service._get("products/" + pid)
                        by_id[pid] = {"id": p["id"], "title": p.get("name"), "status": p.get("lifecycle_state"), "variants": []}
                    except Exception:
                        pass
            known = [by_id.get(pid) for pid in ids]
            deleted = ids and all(p is not None and str(p.get("status")).upper() == "DELETED" for p in known)
            if ids and all(p is not None for p in known) and not deleted:
                state = "deleted" if all(str(p.get("status")).upper() == "DELETED" for p in known) else "verified"
                report[style] = {"status": state, "existing_ids": ids, "products": known}
                continue
            skus = [s[2:] if s.upper().startswith("DD") else s for s in reference_skus.get(style, [])[:2]]
            variants = [v for sku in skus for v in by_sku.get(sku.casefold(), [])]
            candidates = exact_candidates(skus, variants)
            wider = [v for sku, values in by_sku.items() if sku == style.casefold() or sku.startswith(style.casefold() + "-") for v in values]
            report[style] = {"status": ("matched" if len(candidates) == 1 else "ambiguous" if candidates or wider else "deleted" if deleted else "not_listed") if skus else "unverified",
                             "existing_ids": ids, "candidates": candidates, "searched_skus": skus, "style_search_complete": True}
        return report
    except Exception:
        return {style: {"status": "unavailable", "reason": "Live Faire catalogue could not be fully verified",
                        "existing_ids": sorted(targets.get((style, store), {}).get("ids", []))} for style in styles}
    finally:
        service.session.close()


def audit_mappings(styles, progress=None):
    targets = resolve_targets(styles)
    references = {}
    with ThreadPoolExecutor(max_workers=4) as pool:
        jobs = {store: pool.submit(_references, store, targets) for store in STORES[:4]}
        for store, job in jobs.items():
            try:
                references[store] = job.result()
            except Exception:
                references[store] = None
    reference_skus = {}
    for style in styles:
        known = [(references.get(store) or {}).get(pid) for store in STORES[:4]
                 for pid in targets.get((style, store), {}).get("ids", [])]
        reference_skus[style] = style_skus(style, [p for p in known if p])
    with ThreadPoolExecutor(max_workers=6) as pool:
        jobs = {store: pool.submit(audit_shopify_store, store, styles, targets, references, reference_skus, progress) for store in STORES[:4]}
        jobs.update({store: pool.submit(audit_faire_store, store, styles, targets, reference_skus) for store in STORES[4:]})
        results = {store: job.result() for store, job in jobs.items()}
    return {"styles": styles, "reference_skus": reference_skus, "stores": results}


def repair_plan(rows, report, vendor="Master Products"):
    """Only one exact live SKU candidate can change an ID. Never guess a link."""
    plan = []
    for row in rows:
        style = str(row["style"])
        for store in STORES:
            item = report.get("stores", {}).get(store, {}).get(style, {})
            if item.get("status") != "matched":
                continue
            candidates = item.get("candidates") or []
            if len(candidates) != 1 or not candidates[0].get("matched_skus"):
                continue
            candidate = candidates[0]
            old = str(row[f"{store}_product_id"] or "")
            new = str(candidate["id"])
            audited_ids = set(item.get("existing_ids") or [])
            if old == new or (old and old not in audited_ids) or (not old and row["vendor"] != vendor):
                continue
            plan.append({"row_id": row["id"], "style": style, "store": store, "old_id": old,
                         "new_id": new, "product": candidate,
                         "before": {key: row[key] for key in (f"{store}_product_id", f"{store}_admin_link", f"{store}_store_link", f"{store}_status")}})
    return plan


def apply_repairs(report, backup_path, vendor="Master Products"):
    """Repair local links only, with a row-level backup and concurrent-edit guard."""
    from services.shopify_service import get_store_creds
    from services.live_api_mcp_tools import _shopify_domain
    with closing(sqlite3.connect(settings.DATA_DB_PATH, timeout=10)) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute("SELECT * FROM dashboard WHERE style IN (SELECT value FROM json_each(?))",
                            (json.dumps(report["styles"]),)).fetchall()
        plan = repair_plan(rows, report, vendor)
        # Keep the exact previous values before touching the database.
        Path(backup_path).write_text(json.dumps({"created_at": datetime.now(timezone.utc).isoformat(), "repairs": plan}, indent=2), encoding="utf-8")
        applied = []
        domains = {}
        with conn:
            for change in plan:
                store, product = change["store"], change["product"]
                pid = change["new_id"]
                if store.startswith("faire"):
                    admin_link = f"https://www.faire.com/brand-portal/products/{pid}"
                    store_link = f"https://www.faire.com/product/{pid}"
                else:
                    if store not in domains:
                        domains[store] = _shopify_domain(get_store_creds(store)["shop_domain"])
                    domain = domains[store]
                    admin_link = f"https://admin.shopify.com/store/{domain.split('.')[0]}/products/{pid}"
                    store_link = f"https://{domain}/products/{product['handle']}" if product.get("handle") else None
                cursor = conn.execute(f"""UPDATE dashboard SET {store}_product_id=?, {store}_admin_link=?,
                        {store}_store_link=?, {store}_status=?
                        WHERE id=? AND COALESCE(CAST({store}_product_id AS TEXT),'')=?""",
                        (pid, admin_link, store_link, str(product.get("status") or "").lower(), change["row_id"], change["old_id"]))
                if cursor.rowcount:
                    applied.append(change)
        return applied


def save_verification(report, repaired_pairs=()):
    """Publish fresh absence evidence and invalidate snapshots tied to old IDs."""
    from database import get_db
    from services.product_listing_checks import initialize, _save, _unavailable
    initialize()
    with get_db(write=True) as conn:
        for style, store in repaired_pairs:
            conn.execute("DELETE FROM product_listing_checks WHERE style=? AND store=?", (style, store))
    for store, rows in report["stores"].items():
        for style, item in rows.items():
            # An ID that no longer resolves remains an unresolved mapping; a
            # missing ID with a complete negative lookup is genuinely not listed.
            if item["status"] == "not_listed" and not item.get("existing_ids") and item.get("style_search_complete"):
                _save((style, store, ""), {"status": "not_listed", "complete": True, "issues": [],
                    "message": "No matching store listing was found by a fresh SKU and style search.", "mapping_verified": True})
            elif item["status"] in {"unavailable", "unverified", "ambiguous"} and not item.get("existing_ids"):
                result = _unavailable(item.get("reason") or "No unique live SKU match could be verified. Manual review is needed.")
                if item["status"] == "ambiguous":
                    result["issues"] = [{"code": "unresolved_mapping", "label": "Unresolved product mapping",
                        "detail": "Store listings with this style exist, but their SKUs do not uniquely match the reference product. Review the candidate listing before linking it.", "severity": "review"}]
                _save((style, store, ""), {**result, "mapping_verified": item["status"] == "ambiguous"})


def refresh_repaired_inventory(changes):
    """Refresh derived price/stock for the repaired IDs, not the whole catalogue."""
    from database import background_sync_context, get_db
    from routes.products import _refresh_live_inventory_one_product, _faire_variants_for_db, _save_live_store_inventory
    from faire_service import FaireService, normalize_sku
    shopify = {}
    faire = {}
    for change in changes:
        style, store = change["style"], change["store"]
        if store.startswith("faire"):
            faire[(style, store)] = change["new_id"]
        else:
            shopify[(style, store)] = change["new_id"]
    results = {}
    if shopify:
        products, saved = [], 0
        with ThreadPoolExecutor(max_workers=4) as pool:
            jobs = {key: pool.submit(_refresh_live_inventory_one_product, key[1], pid) for key, pid in shopify.items()}
            values = {key: job.result() for key, job in jobs.items()}
        for (style, store), outcome in values.items():
            products.append({"style_number": style, "errors": {store: outcome["error"]} if outcome.get("error") else {}})
            if not outcome.get("error"):
                # This helper already persists the variants and returns the count.
                saved += outcome.get("saved_variants", 0)
        results["shopify"] = {"saved_variants": saved, "products": products}
    if faire:
        from routes.products import _faire_im_service
        services = {}
        try:
            for (style, store), pid in faire.items():
                if store not in services:
                    services[store] = _faire_im_service(FaireService) if store == "faire_im" else FaireService()
                product = services[store]._get("products/" + pid)
                variants = _faire_variants_for_db([{**v, "product_id": pid} for v in product.get("variants", [])], normalize_sku)
                with background_sync_context(), get_db() as conn:
                    _save_live_store_inventory(conn, store, f"{store}:{style}", variants, datetime.now(timezone.utc).isoformat())
                results[f"{store}:{style}"] = len(variants)
        finally:
            for service in services.values():
                service.session.close()
    return results


def refresh_mappings(styles):
    """Called by the existing Recheck listings action; external APIs are read-only."""
    from services.product_listing_checks import _refresh
    from redis_cache import cache_delete_pattern
    report = audit_mappings(styles)
    directory = Path(__file__).resolve().parents[2] / "output" / "mapping-refresh"
    directory.mkdir(parents=True, exist_ok=True)
    name = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S") + "_" + uuid.uuid4().hex[:8]
    changes = apply_repairs(report, directory / f"{name}_backup.json")
    save_verification(report, {(c["style"], c["store"]) for c in changes})
    inventory_error = None
    try:
        refresh_repaired_inventory(changes)
    except Exception:
        inventory_error = "Some repaired price/stock snapshots could not be refreshed. Recheck inventory."
    # Refresh all listing checks using the freshly resolved IDs before polling
    # reports completion, so the user never receives the stale failed lookup.
    targets = resolve_targets(styles)
    with ThreadPoolExecutor(max_workers=2) as pool:
        jobs = [pool.submit(_refresh, store, [(style, store, pid) for (style, s), t in targets.items() if s == store for pid in t["ids"]]) for store in STORES]
        for job in jobs:
            job.result()
    report["inventory_error"] = inventory_error
    report["repaired_rows"] = len(changes)
    (directory / f"{name}_audit.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    cache_delete_pattern("products:*")
    return report


def queue_mapping_refresh(styles):
    with _refresh_lock:
        new = [style for style in styles if style not in _refreshing]
        if not new or len(_refreshing) + len(new) > 200:
            return
        _refreshing.update(new)
        for style in new:
            _refresh_errors.pop(style, None)

    def run():
        try:
            refresh_mappings(new)
        except Exception as exc:
            logging.getLogger(__name__).warning("Mapping refresh could not complete (%s)", type(exc).__name__)
            with _refresh_lock:
                for style in new:
                    _refresh_errors[style] = "The live mapping refresh could not complete. Retry Recheck listings."
        finally:
            with _refresh_lock:
                _refreshing.difference_update(new)
    _refresh_pool.submit(run)


def refreshing_styles():
    with _refresh_lock:
        return set(_refreshing)


def mapping_refresh_errors():
    with _refresh_lock:
        return dict(_refresh_errors)
