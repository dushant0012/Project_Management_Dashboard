"""Cached, bounded, read-only listing checks for the Products Sync table.

Only mapped products on requested pages are fetched. Network work runs outside
the HTTP request, deduplicates concurrent readers and never changes listings.
"""
import json
import re
import sqlite3
import threading
import time
from collections import defaultdict
from contextlib import closing
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from html import unescape
from pathlib import Path

from config import settings
from database import get_db
from services.dashboard_visibility import visible_sql_for

STORES = ("tdo", "wdo", "kos", "im", "faire", "faire_im")
ISSUE_CODES = {"missing_images", "small_images", "missing_tags", "missing_description", "missing_sku", "unresolved_mapping", "deleted_listing"}
TTL = 6 * 3600
_pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="listing-checks")
_lock = threading.Lock()
_pending = set()
MAX_PENDING = 1200
_initialized = set()

SCHEMA = """CREATE TABLE IF NOT EXISTS product_listing_checks (
    style TEXT NOT NULL, store TEXT NOT NULL, product_id TEXT NOT NULL,
    checked_at REAL NOT NULL, result_json TEXT NOT NULL,
    PRIMARY KEY (style, store, product_id)
)"""


def initialize():
    path = str(Path(settings.DB_PATH).resolve())
    if path in _initialized:
        return
    with _lock:
        if path not in _initialized:
            # Normal startup already creates the schema. Do not take a write
            # lock on the first poll while startup syncs are writing to app.db.
            with get_db() as conn:
                names = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE name IN ('product_listing_checks', 'idx_listing_checks_checked_at')")}
            if len(names) != 2:
                with get_db(write=True, write_timeout_ms=1000) as conn:
                    conn.execute(SCHEMA)
                    conn.execute("CREATE INDEX IF NOT EXISTS idx_listing_checks_checked_at ON product_listing_checks(checked_at)")
            _initialized.add(path)


def _issue(code, label, detail, review=False):
    return {"code": code, "label": label, "detail": detail,
            "severity": "review" if review else "error"}


def inspect_listing(product, store, *, images_complete=True, variants_complete=True):
    """Pure checks. Partial slices can prove a problem, never a clean listing."""
    if product is None:
        return {"status": "checked", "issues": [_issue("unresolved_mapping", "Unresolved product mapping",
                "The saved product ID did not resolve in this store. Check its mapping or whether the listing was deleted.")], "complete": True}
    faire = store.startswith("faire")
    state = str(product.get("lifecycle_state") if faire else product.get("status") or "").upper()
    if state == "DELETED":
        return {"status": "checked", "issues": [_issue("deleted_listing", "Deleted listing",
                "The platform reports this product as deleted.")], "complete": True}
    issues = []
    description = product.get("description") if faire else product.get("descriptionHtml")
    # Markup, entities and nonbreaking spaces alone are not a description.
    if description is not None and not unescape(re.sub(r"<[^>]*>", "", description)).strip():
        issues.append(_issue("missing_description", "Missing description", "The product description is empty."))
    tags = product.get("tags")
    if not faire and tags is not None and not any(str(t).strip() for t in tags):
        issues.append(_issue("missing_tags", "Missing tags", "No product tags are set in this Shopify store."))
    images = product.get("images")
    variants = product.get("variants")
    if faire and images is not None:
        # Faire can attach photos to variants instead of the product gallery.
        unique = {str(i.get("id") or i.get("url") or index): i for index, i in enumerate(images)}
        for variant in variants or []:
            for image in variant.get("images") or []:
                unique.setdefault(str(image.get("id") or image.get("url") or len(unique)), image)
        images = list(unique.values())
    if images is not None:
        if not images and images_complete:
            issues.append(_issue("missing_images", "Missing images", "No product images were returned by this store."))
        small = []
        for i, image in enumerate(images):
            w, h = image.get("width"), image.get("height")
            if isinstance(w, int) and isinstance(h, int) and 0 < min(w, h) < 500:
                small.append(f"Image {i + 1}: {w} × {h}px")
        if small:
            issues.append(_issue("small_images", "Small images — review",
                "; ".join(small[:5]) + (f"; +{len(small) - 5} more" if len(small) > 5 else "")
                + ". One side is below 500px. Review product photos separately from size charts; this is not a platform rejection.", True))
    if variants is not None:
        missing = [str(v.get("name") or v.get("title") or v.get("id") or "Unnamed variant")
                   for v in variants if not str(v.get("sku") or "").strip()]
        if missing:
            issues.append(_issue("missing_sku", "Missing SKU",
                f"{len(missing)} checked variant(s) have no SKU: " + "; ".join(missing[:5])))
    complete = (description is not None and (faire or tags is not None) and images is not None
                and variants is not None and images_complete and variants_complete
                and all(isinstance(i.get("width"), int) and isinstance(i.get("height"), int)
                        and min(i["width"], i["height"]) > 0 for i in images))
    return {"status": "checked", "issues": issues, "complete": complete,
            "message": None if complete else "Image sizes or some listing information could not be fully verified."}


def resolve_targets(styles):
    """Use server-owned IDs, including every mapping for a style, never client IDs."""
    targets = {(style, store): {"ids": set(), "expected": False} for style in styles for store in STORES}
    with closing(sqlite3.connect(Path(settings.DATA_DB_PATH).resolve().as_uri() + "?mode=ro", uri=True)) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(f"SELECT * FROM dashboard WHERE style IN ({','.join('?' for _ in styles)}) AND {visible_sql_for(conn)}", styles).fetchall()
        visible = {str(r["style"]) for r in rows}
        for row in rows:
            for store in STORES:
                target = targets[(str(row["style"]), store)]
                keys = row.keys()
                pid = str(row[f"{store}_product_id"] or "").strip() if f"{store}_product_id" in keys else ""
                status = str(row[f"{store}_status"] or "").strip().lower() if f"{store}_status" in keys else ""
                link = row[f"{store}_store_link"] if f"{store}_store_link" in keys else None
                target["expected"] |= bool(pid or link or status not in {"", "none", "unavailable", "not listed"})
                if re.fullmatch(r"p_[A-Za-z0-9]+" if store.startswith("faire") else r"[0-9]+", pid):
                    target["ids"].add(pid)
    return {key: value for key, value in targets.items() if key[0] in visible}


def _read(styles):
    with get_db() as conn:
        return {(r["style"], r["store"], r["product_id"]): (r["checked_at"], json.loads(r["result_json"]))
                for r in conn.execute(f"SELECT * FROM product_listing_checks WHERE style IN ({','.join('?' for _ in styles)})", styles)}


def _save(key, result):
    with get_db(write=True) as conn:
        conn.execute("INSERT OR REPLACE INTO product_listing_checks VALUES (?, ?, ?, ?, ?)",
                     (*key, time.time(), json.dumps(result)))


SHOPIFY_FIELDS = """id status tags descriptionHtml
 images(first:20) { nodes { id width height } pageInfo { hasNextPage endCursor } }
 variants(first:50) { nodes { id title sku } pageInfo { hasNextPage endCursor } }"""
SHOPIFY_QUERY = "query($ids:[ID!]!) { nodes(ids:$ids) { ... on Product { " + SHOPIFY_FIELDS + " } } }"


def _shopify_query(store, query, variables):
    from services.shopify_service import get_creds_with_valid_token, _post_graphql_with_retry, _pace_shopify_store
    from services.live_api_mcp_tools import _shopify_domain
    creds = get_creds_with_valid_token(store)
    domain = _shopify_domain(creds["shop_domain"])
    _pace_shopify_store(store)
    response = _post_graphql_with_retry(
        f"https://{domain}/admin/api/{creds.get('api_version') or settings.SHOPIFY_API_VERSION}/graphql.json",
        {"X-Shopify-Access-Token": creds["access_token"]},
        {"query": query, "variables": variables}, timeout=25, context="Sync listing checks")
    if response is None or response.status_code != 200:
        raise ValueError("Store listing data is unavailable. Check this store's connection.")
    body = response.json()
    if body.get("errors") or not isinstance(body.get("data"), dict):
        raise ValueError("Store listing data could not be checked.")
    return body["data"]


def _connection(value):
    if not isinstance(value, dict) or not isinstance(value.get("nodes"), list):
        raise ValueError("Incomplete store response")
    page = value.get("pageInfo") or {}
    if not isinstance(page.get("hasNextPage"), bool):
        raise ValueError("Missing pagination information")
    return list(value["nodes"]), page


def _shopify_product(store, product):
    if product is None:
        return inspect_listing(None, store)
    normalized = dict(product)
    complete = {}
    for field, selection in (("images", "id width height"), ("variants", "id title sku")):
        nodes, page = _connection(product.get(field))
        seen = set()
        for _ in range(20):
            if not page["hasNextPage"]:
                break
            cursor = page.get("endCursor")
            if not cursor or cursor in seen:
                raise ValueError("Invalid pagination information")
            seen.add(cursor)
            query = f"query($id:ID!,$after:String!) {{ product(id:$id) {{ {field}(first:250,after:$after) {{ nodes {{ {selection} }} pageInfo {{ hasNextPage endCursor }} }} }} }}"
            next_product = _shopify_query(store, query, {"id": product["id"], "after": cursor}).get("product")
            if next_product is None:
                raise ValueError("Product changed while checking")
            more, page = _connection(next_product.get(field))
            nodes.extend(more)
        normalized[field] = nodes
        complete[field] = not page["hasNextPage"]
    return inspect_listing(normalized, store, images_complete=complete["images"], variants_complete=complete["variants"])


def _unavailable(message="Store listing data is unavailable. Check the connection and retry."):
    return {"status": "unavailable", "issues": [], "complete": False, "message": message}


def _refresh(store, keys):
    """One bounded job per store; failures never become a missing-image/tag error."""
    remaining = set(keys)
    try:
        if store.startswith("faire"):
            from routes.products import _faire_im_service, _import_faire_service
            FaireService, _ = _import_faire_service()
            try:
                service = _faire_im_service(FaireService) if store == "faire_im" else FaireService()
            except ValueError:
                for key in keys:
                    _save(key, _unavailable("This Faire account's access token is not configured."))
                return
            try:
                for key in keys:
                    try:
                        product = service._get("products/" + key[2])
                        if not isinstance(product, dict) or str(product.get("id")) != key[2]:
                            raise ValueError("Incomplete product response")
                        result = inspect_listing(product, store)
                    except Exception as exc:
                        status = getattr(getattr(exc, "response", None), "status_code", None)
                        result = inspect_listing(None, store) if status == 404 else _unavailable()
                    _save(key, result)
                    remaining.discard(key)
            finally:
                service.session.close()
        else:
            for start in range(0, len(keys), 10):
                batch = keys[start:start + 10]
                ids = list(dict.fromkeys(k[2] for k in batch))
                data = _shopify_query(store, SHOPIFY_QUERY, {"ids": ["gid://shopify/Product/" + pid for pid in ids]})
                nodes = data.get("nodes")
                if not isinstance(nodes, list) or len(nodes) != len(ids):
                    raise ValueError("Incomplete store response")
                results = {}
                for pid, product in zip(ids, nodes):
                    try:
                        results[pid] = _shopify_product(store, product)
                    except Exception:
                        results[pid] = _unavailable()
                for key in batch:
                    _save(key, results[key[2]])
                    remaining.discard(key)
    except Exception:
        for key in remaining:
            _save(key, _unavailable())
    finally:
        with _lock:
            _pending.difference_update(keys)


def request_checks(styles, refresh=False):
    initialize()
    from services.product_mapping_refresh import queue_mapping_refresh, refreshing_styles, mapping_refresh_errors
    if refresh:
        queue_mapping_refresh(styles)
    mapping_pending = refreshing_styles()
    mapping_errors = mapping_refresh_errors()
    targets = resolve_targets(styles)
    now = time.time()
    jobs = defaultdict(list)
    with _lock:
        cached = _read(styles)
        for (style, store), target in targets.items():
            if style in mapping_pending:
                continue
            for pid in sorted(target["ids"]):
                key = (style, store, pid)
                timestamp, _ = cached.get(key, (0, {}))
                # Opening/filtering the page reads saved checks. Only missing
                # snapshots or an explicit recheck should start store requests.
                needs_check = not timestamp or (refresh and now - timestamp > 60)
                if needs_check and key not in _pending and len(_pending) < MAX_PENDING:
                    _pending.add(key)
                    jobs[store].append(key)
        pending = set(_pending)
    for store, keys in jobs.items():
        _pool.submit(_refresh, store, keys)
    output = {}
    for (style, store), target in targets.items():
        states = []
        for pid in sorted(target["ids"]):
            key = (style, store, pid)
            timestamp, result = cached.get(key, (0, {"status": "pending", "issues": [], "complete": False}))
            states.append({**result, "checked_at": datetime.fromtimestamp(timestamp, timezone.utc).isoformat() if timestamp else None,
                           "stale": bool(timestamp and now - timestamp > TTL), "pending": key in pending or not timestamp or style in mapping_pending})
        if not states:
            store_label = {"faire": "Faire", "faire_im": "Faire IM"}.get(store, store.upper())
            timestamp, verified = cached.get((style, store, ""), (0, None))
            states = [{**verified, "checked_at": datetime.fromtimestamp(timestamp, timezone.utc).isoformat(),
                       "stale": now - timestamp > TTL, "pending": style in mapping_pending}] if verified else [{"status": "checked", "complete": True,
                       "pending": style in mapping_pending, "stale": False, "checked_at": None,
                       "issues": [_issue("unresolved_mapping", "Missing product mapping",
                           f"No valid {store_label} product ID is saved. Confirm the store listing and link its product ID; this does not prove the listing was deleted.", True)]}]
        issues = {}
        for state in states:
            for issue in state["issues"]:
                if issue["code"] not in issues:
                    issues[issue["code"]] = dict(issue)
                elif issue["detail"] not in issues[issue["code"]]["detail"]:
                    issues[issue["code"]]["detail"] += " " + issue["detail"]
        output.setdefault(style, {})[store] = {
            "status": "unavailable" if any(s["status"] == "unavailable" for s in states) else "pending" if any(s["status"] == "pending" for s in states) else states[0]["status"],
            "issues": list(issues.values()), "complete": all(s["complete"] for s in states),
            "pending": any(s["pending"] for s in states), "stale": any(s["stale"] for s in states),
            "checked_at": min((s["checked_at"] for s in states if s["checked_at"]), default=None),
            "message": next((s["message"] for s in states if s.get("message")), None),
        }
        if style in mapping_errors and style not in mapping_pending:
            output[style][store].update(status="unavailable", complete=False, message=mapping_errors[style])
    return {"products": output, "pending": any(s["pending"] for p in output.values() for s in p.values())}


def styles_with_issues(issue=None):
    """Include known listing findings in Sync's existing Needs attention filter."""
    if issue is not None and issue not in ISSUE_CODES:
        raise ValueError("Invalid listing issue filter")
    initialize()
    with get_db() as conn:
        sql = "SELECT DISTINCT style FROM product_listing_checks WHERE json_array_length(result_json, '$.issues') > 0"
        params = []
        if issue in ISSUE_CODES:
            sql += " AND EXISTS (SELECT 1 FROM json_each(result_json, '$.issues') AS issue WHERE json_extract(issue.value, '$.code') = ?)"
            params.append(issue)
        result = {r[0] for r in conn.execute(sql, params)}
    if issue is None or issue == "unresolved_mapping":
        result.update(missing_mapping_styles())
    return result


def cache_revision():
    initialize()
    with get_db() as conn:
        return conn.execute("SELECT COALESCE(MAX(checked_at), 0) FROM product_listing_checks").fetchone()[0]


def verified_unlisted_styles(store):
    initialize()
    with get_db() as conn:
        return {row[0] for row in conn.execute("""SELECT style FROM product_listing_checks
            WHERE store=? AND product_id='' AND checked_at >= ?
                AND json_extract(result_json, '$.status')='not_listed'
                AND json_extract(result_json, '$.mapping_verified')=1""", (store, time.time() - TTL))}


def issue_style_sets():
    """One saved-data pass; a style is counted once per issue, not per store."""
    initialize()
    result = {code: set() for code in ISSUE_CODES}
    with get_db() as conn:
        for row in conn.execute("""SELECT DISTINCT p.style, json_extract(issue.value, '$.code') AS code
                FROM product_listing_checks p, json_each(p.result_json, '$.issues') issue"""):
            if row["code"] in result:
                result[row["code"]].add(row["style"])
    result["unresolved_mapping"].update(missing_mapping_styles())
    return result


def count_issue_styles(style_weights, issue_sets):
    """Count matching catalogue rows, using the same style predicate as filtering."""
    return {code: sum(style_weights.get(style, 0) for style in styles) for code, styles in issue_sets.items()}


def missing_mapping_styles():
    """Read actual missing IDs for every store, independently of API check coverage."""
    initialize()
    with get_db() as app_conn:
        # A verified absent listing needs no mapping. A failed verification is
        # unknown, not a proven mapping defect; its cell stays Not checked.
        excluded = {(r["style"], r["store"]) for r in app_conn.execute("""SELECT style, store FROM product_listing_checks
            WHERE product_id='' AND (json_extract(result_json, '$.status')='not_listed'
                OR (json_extract(result_json, '$.status')='unavailable' AND json_extract(result_json, '$.mapping_verified')=0))""")}
    with closing(sqlite3.connect(Path(settings.DATA_DB_PATH).resolve().as_uri() + "?mode=ro", uri=True)) as conn:
        columns = {row[1] for row in conn.execute("PRAGMA table_info(dashboard)")}
        missing = []
        projections = []
        for store in STORES:
            field = f"{store}_product_id"
            if field not in columns:
                missing.append("1=1")
                projections.append(f"0 AS has_{store}")
                continue
            value = f"TRIM(COALESCE(CAST({field} AS TEXT), ''))"
            valid = (f"substr({value}, 1, 2) = 'p_' AND length({value}) > 2 AND substr({value}, 3) NOT GLOB '*[^A-Za-z0-9]*'"
                     if store.startswith("faire") else f"{value} != '' AND {value} NOT GLOB '*[^0-9]*'")
            missing.append(f"MAX(CASE WHEN {valid} THEN 1 ELSE 0 END) = 0")
            projections.append(f"MAX(CASE WHEN {valid} THEN 1 ELSE 0 END) AS has_{store}")
        query = f"SELECT style, {','.join(projections)} FROM dashboard WHERE {visible_sql_for(conn)} GROUP BY style HAVING {' OR '.join(missing)}"
        return {str(row[0]) for row in conn.execute(query)
                if any(not row[index + 1] and (str(row[0]), store) not in excluded for index, store in enumerate(STORES))}
