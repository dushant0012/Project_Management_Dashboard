"""
Security routes — audit logs, access monitoring, Shopify operations tracking.
"""
from datetime import datetime, timedelta
from fastapi import APIRouter, Depends, HTTPException, Query
from auth import require_dashboard_feature
import authz
from services.dashboard_features import enforce_dashboard_feature
from services.shopify_service import get_valid_token, _shopify_get, get_store_creds

router = APIRouter(prefix="/api/security", tags=["security"])

STORE_LABELS = {"tdo": "The Dress Outlet", "wdo": "Wholesale Dress Outlet", "kos": "Discount Dresses", "im": "Immediate Apparel"}
STORE_HANDLES = {"tdo": "thedressoutlet", "wdo": "wholesaledressoutlet", "kos": "discountdresses", "im": "immediateapparel"}

def fetch_and_save_human_product_events(hours: int = 720):
    """
    Fetch product events from all 4 stores, filter to human-only,
    save to shopify_events_log, return the list of saved events.
    Uses since_id for incremental sync; first sync fetches newest events first
    (24h, then remaining 30d) so 24h data appears immediately on the UI.
    Max 200 pages per store.
    """
    from database import get_db
    import json, re

    stores = ["tdo", "wdo", "kos", "im"]
    fetch_hours = max(hours, 720)
    since_time = (datetime.utcnow() - timedelta(hours=fetch_hours)).strftime("%Y-%m-%dT%H:%M:%SZ")
    now_24h = (datetime.utcnow() - timedelta(hours=24)).strftime("%Y-%m-%dT%H:%M:%SZ")
    all_saved = []

    def _paginate_store(store, start_endpoint, base_url, headers, max_pages=200):
        """Paginate through events for one store. Returns (saved_count, max_id)."""
        saved = 0
        max_id = None
        page_count = 0
        endpoint = start_endpoint
        import requests

        while endpoint:
            try:
                url = f"{base_url}/{endpoint}"
                resp = requests.get(url, headers=headers, timeout=30)
                resp.raise_for_status()
                data = resp.json()
                events = data.get("events", [])
            except Exception as e:
                print(f"[security] Fetch error for {store}: {e}")
                break

            if not events:
                break

            page_count += 1

            for e in events:
                author = e.get("author", "") or ""
                if not author or author.lower() in ("shopify", "unknown", ""):
                    continue
                verb = e.get("verb", "")
                if verb not in ("update", "destroy", "status_changed", "published", "unpublished"):
                    continue
                event_id = e.get("id")
                if not event_id:
                    continue

                try:
                    e_id_val = int(event_id)
                    if max_id is None or e_id_val > max_id:
                        max_id = e_id_val
                except Exception:
                    pass

                unique_id = f"{store}_{event_id}"
                subject_id = str(e.get("subject_id", ""))
                message = e.get("message") or ""
                occurred_at = e.get("created_at") or since_time

                try:
                    with get_db() as conn:
                        exists = conn.execute("SELECT 1 FROM shopify_events_log WHERE id = ?", (unique_id,)).fetchone()
                        if not exists:
                            conn.execute("""
                                INSERT INTO shopify_events_log (id, event_type, subject_type, subject_id, message, occurred_at, raw_data, store_name)
                                VALUES (?, ?, 'PRODUCT', ?, ?, ?, ?, ?)
                            """, (unique_id, verb, subject_id, message, occurred_at, json.dumps(e), store))
                            saved += 1
                            all_saved.append(e)
                except Exception as ex:
                    print(f"[security] DB insert error for {unique_id}: {ex}")

            if page_count >= max_pages:
                print(f"[security] {store}: hit page cap ({max_pages}), stopping (max_id={max_id})")
                break

            next_page = None
            link_header = resp.headers.get("Link", "")
            if link_header:
                for part in link_header.split(','):
                    if 'rel="next"' in part:
                        match = re.search(r'page_info=([^&>]+)', part)
                        if match:
                            next_page = match.group(1)
                        break
            if next_page:
                endpoint = f"events.json?page_info={next_page}&limit=250"
            else:
                endpoint = None

        return saved, max_id, page_count

    for store in stores:
        try:
            creds = get_store_creds(store)
            token = get_valid_token(store)
        except Exception as e:
            print(f"[security] Credentials failed for {store}: {e}")
            continue

        api_version = creds.get("api_version") or "2024-10"
        base_url = f"https://{creds['shop_domain']}/admin/api/{api_version}"
        headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}

        config_key = f"last_product_event_id_{store}"
        with get_db() as conn:
            row = conn.execute("SELECT value FROM audit_config WHERE key = ?", (config_key,)).fetchone()
            last_id = row["value"] if row else None

        if last_id:
            # Incremental sync — fast, only new events
            ep = f"events.json?filter=Product&since_id={last_id}&limit=250"
            saved, max_id, pages = _paginate_store(store, ep, base_url, headers, 200)
            print(f"[security] {store}: incremental sync, {saved} saved in {pages} pages")
            if max_id:
                with get_db() as conn:
                    conn.execute("INSERT OR REPLACE INTO audit_config (key, value) VALUES (?, ?)", (config_key, str(max_id)))
        else:
            # Initial sync — newest first: fetch 24h, then remaining 30d
            print(f"[security] {store}: initial sync (newest-first)...")

            # Step 1: fetch last 24h
            ep1 = f"events.json?filter=Product&created_at_min={now_24h}&limit=250"
            saved1, max_id1, pages1 = _paginate_store(store, ep1, base_url, headers, 200)
            print(f"[security] {store} 24h batch: {saved1} saved in {pages1} pages (max_id={max_id1})")

            # Step 2: fetch remaining 30d (30d ago to 24h ago) using since_id from step 1
            if max_id1:
                ep2 = f"events.json?filter=Product&created_at_min={since_time}&since_id={max_id1}&limit=250"
                saved2, max_id2, pages2 = _paginate_store(store, ep2, base_url, headers, 200)
                print(f"[security] {store} 30d catch-up: {saved2} saved in {pages2} pages (max_id={max_id2})")
                final_id = max_id2 or max_id1
            else:
                final_id = max_id1

            if final_id:
                with get_db() as conn:
                    conn.execute("INSERT OR REPLACE INTO audit_config (key, value) VALUES (?, ?)", (config_key, str(final_id)))
                print(f"[security] {store}: initial sync complete, saving max_id={final_id}")

    return all_saved


@router.get("/shopify-logs")
def get_shopify_logs(
    store_name: str = "all",
    hours: int = 168,
    refresh: bool = False,
    current_user: dict = Depends(require_dashboard_feature("security", "can_feature_security_shopify_logs")),
):
    if refresh:
        enforce_dashboard_feature(current_user, "security", "can_feature_security_refresh")
    from database import get_db

    try:
        store_lower = store_name.lower()
        if store_lower not in ["tdo", "wdo", "kos", "im", "all"]:
            raise HTTPException(status_code=400, detail="Invalid store name")

        base_query = """
            SELECT id, subject_type, subject_id, event_type, message, occurred_at, store_name,
                   json_extract(raw_data, '$.author') as author,
                   json_extract(raw_data, '$.description') as description,
                   json_extract(raw_data, '$.subject_id') as raw_subject_id
            FROM shopify_events_log
            WHERE subject_type='PRODUCT'
              AND event_type IN ('update','destroy','status_changed','published','unpublished')
              AND REPLACE(SUBSTR(occurred_at, 1, 19), 'T', ' ') >= datetime('now', ?)
        """
        params = [f"-{hours} hours"]

        store_filter = ""
        if store_lower != "all":
            store_filter = "AND store_name = ? "
            params.append(store_lower)

        query = base_query + store_filter + "ORDER BY occurred_at DESC LIMIT 500"

        with get_db() as conn:
            rows = conn.execute(query, tuple(params)).fetchall()

        product_ids_by_store = {}
        logs = []
        for r in rows:
            author = (r["author"] or "").strip()
            if not author or author.lower() in ("shopify", "unknown", ""):
                continue

            s_name = r["store_name"] or "tdo"
            store_handle = STORE_HANDLES.get(s_name, s_name)
            subject_id = r["subject_id"] or ""
            verb = r["event_type"] or "update"
            message = r["message"] or ""

            admin_url = None
            if subject_id and verb != "destroy":
                admin_url = f"https://admin.shopify.com/store/{store_handle}/products/{subject_id}"
                s = s_name
                if s not in product_ids_by_store:
                    product_ids_by_store[s] = set()
                product_ids_by_store[s].add(subject_id)

            logs.append({
                "id": r["id"] or "",
                "subject_id": subject_id,
                "store_name": s_name,
                "product_title": message or verb,
                "verb": verb,
                "author": author,
                "created_at": r["occurred_at"],
                "description": (r["description"] or "").strip(),
                "image_url": None,
                "admin_url": admin_url,
            })

        # Fetch images via GraphQL grouped by store
        if product_ids_by_store:
            for s_name, pids in product_ids_by_store.items():
                try:
                    creds = get_store_creds(s_name)
                    shop_domain = creds.get("shop_domain", "")
                    api_version = creds.get("api_version") or "2024-04"
                    gids = [f"gid://shopify/Product/{pid}" for pid in pids]
                    import httpx
                    headers = {"X-Shopify-Access-Token": get_valid_token(s_name), "Content-Type": "application/json"}
                    resp = httpx.post(
                        f"https://{shop_domain}/admin/api/{api_version}/graphql.json",
                        json={"query": "query getImages($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { id media(first: 1) { edges { node { preview { image { url } } } } } } } }", "variables": {"ids": gids}},
                        headers=headers, timeout=10
                    )
                    if resp.status_code == 200:
                        for node in resp.json().get("data", {}).get("nodes", []):
                            if node and node.get("media", {}).get("edges"):
                                pid_str = node["id"].split("/")[-1]
                                img_url = node["media"]["edges"][0]["node"]["preview"]["image"]["url"]
                                for log in logs:
                                    if log["subject_id"] == pid_str:
                                        log["image_url"] = img_url
                except Exception as e:
                    print(f"Image fetch error for {s_name}: {e}")

        return logs

    except Exception as e:
        print(f"[security] Error: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/authors")
def get_all_authors(current_user: dict = Depends(require_dashboard_feature("security", "can_feature_security_shopify_logs"))):
    """Returns unique human authors across all stores from local DB."""
    stores = ["tdo", "wdo", "kos", "im"]
    store_labels = {"tdo": "The Dress Outlet", "wdo": "Wholesale Dress Outlet", "kos": "Discount Dresses", "im": "Immediate Apparel"}
    author_store_map = {}

    try:
        from database import get_db
        import json
        with get_db() as conn:
            rows = conn.execute("SELECT store_name, raw_data FROM shopify_events_log").fetchall()
            system_users = ("shopify", "unknown", "", "facebook & instagram", "shipping team", "shopify automation", "pinterest", "tiktok")
            for row in rows:
                if not row["raw_data"]: continue
                try:
                    data = json.loads(row["raw_data"])
                    author = data.get("author", "")
                    if author and author.lower() not in system_users:
                        if author not in author_store_map:
                            author_store_map[author] = set()
                        author_store_map[author].add(row["store_name"])
                except Exception:
                    pass
    except Exception as e:
        print(f"Error fetching authors: {e}")

    result = []
    for author, stores_set in sorted(author_store_map.items()):
        result.append({
            "author": author,
            "stores": sorted(list(stores_set)),
            "store_labels": [store_labels.get(s, s) for s in sorted(stores_set)]
        })
    return result


@router.post("/captcha/check")
async def trigger_captcha_check(
    store_name: str = Query("tdo"),
    use_browser: bool = Query(False),
    current_user: dict = Depends(require_dashboard_feature("security", "can_feature_security_clone_captcha_check")),
):
    """Check storefront pages for CAPTCHA/bot protection and save latest results."""
    try:
        import asyncio
        from services.captcha_check_service import check_store_captcha

        results = await asyncio.to_thread(check_store_captcha, store_name, use_browser)
        protected = sum(1 for r in results if r["captcha_present"])
        return {
            "status": "ok",
            "store_name": store_name,
            "checked": len(results),
            "last_checked": results[0]["checked_at"] if results else None,
            "protected_pages": protected,
            "unprotected_pages": len(results) - protected,
            "pages": results,
        }
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"CAPTCHA check failed: {exc}")


@router.get("/captcha/status")
async def get_captcha_status(
    store_name: str = Query("tdo"),
    current_user: dict = Depends(require_dashboard_feature("security", "can_feature_security_clone_detection")),
):
    """Return latest stored CAPTCHA/bot-protection check results."""
    try:
        from services.captcha_check_service import get_latest_captcha_status

        return get_latest_captcha_status(store_name)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.get("/sync-times")
def get_sync_times(current_user: dict = Depends(require_dashboard_feature("security", "can_feature_security_connection_sheet"))):
    """Return only authorized Connection Sheet source metadata, never data rows."""
    from database import get_db

    def _allowed(key: str):
        try:
            enforce_dashboard_feature(current_user, "security", key)
            if key == "can_feature_security_cs_clone_candidates":
                # This timestamp previously came from the clone router, whose
                # existing Tools Use policy must still apply to this source.
                authz.enforce_access(current_user, authz.TOOLS_USE)
            return True
        except HTTPException as exc:
            if exc.status_code != 403:
                raise
            return False

    try:
        sources = {}
        source_queries = (
            ("shopify_product_logs", "can_feature_security_cs_product_logs",
             "SELECT MAX(occurred_at) FROM shopify_events_log WHERE subject_type = 'PRODUCT'"),
            ("security_audit_feed", "can_feature_security_cs_audit_feed",
             "SELECT MAX(occurred_at) FROM shopify_events_log WHERE subject_type != 'PRODUCT'"),
            ("installed_apps", "can_feature_security_cs_audit_apps",
             "SELECT MAX(snapshot_time) FROM app_installation_snapshots"),
            ("captcha_checks", "can_feature_security_cs_clone_captcha",
             "SELECT MAX(checked_at) FROM security_captcha_checks"),
            ("clone_detection", "can_feature_security_cs_clone_candidates",
             "SELECT MAX(scanned_at) FROM clone_detection_results"),
        )
        with get_db() as conn:
            for source, key, sql in source_queries:
                if not _allowed(key):
                    continue
                row = conn.execute(sql).fetchone()
                timestamp = row[0] if row else None
                sources[source] = {"last_sync_at": timestamp, "status": "synced" if timestamp else "never_synced"}
        if "shopify_product_logs" in sources:
            sources["shopify_product_images"] = {"last_sync_at": None, "status": "live"}
        return {"sources": sources}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Failed to load sync times: {exc}")


@router.post("/sync-shopify-logs")
async def trigger_shopify_logs_sync(current_user: dict = Depends(require_dashboard_feature("security", "can_feature_security_sync"))):
    """Trigger an incremental sync of Shopify product events from all stores."""
    try:
        saved = fetch_and_save_human_product_events(168)
        return {"status": "ok", "message": f"Synced {len(saved)} product events across all stores"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Sync failed: {str(e)}")

@router.post("/sync-all")
async def trigger_full_sync(current_user: dict = Depends(require_dashboard_feature("security", "can_feature_security_sync"))):
    """Unified sync: product logs + audit events + apps + collections + themes + staff."""
    import asyncio
    from services.audit_sync import sync_shopify_events, sync_collection_changes, sync_theme_changes, sync_active_theme, snapshot_installed_apps, snapshot_staff_permissions
    results = {}

    try:
        saved = await asyncio.to_thread(fetch_and_save_human_product_events, 720)
        results["product_logs"] = f"synced {len(saved)} events"
    except Exception as e:
        results["product_logs"] = f"error: {e}"

    try:
        await asyncio.to_thread(sync_shopify_events)
        results["audit_events"] = "ok"
    except Exception as e:
        results["audit_events"] = f"error: {e}"

    try:
        await asyncio.to_thread(sync_collection_changes)
        results["collections"] = "ok"
    except Exception as e:
        results["collections"] = f"error: {e}"

    try:
        await asyncio.to_thread(sync_theme_changes)
        results["themes"] = "ok"
    except Exception as e:
        results["themes"] = f"error: {e}"

    try:
        await asyncio.to_thread(sync_active_theme)
        results["active_theme"] = "ok"
    except Exception as e:
        results["active_theme"] = f"error: {e}"

    try:
        await asyncio.to_thread(snapshot_installed_apps)
        results["apps"] = "ok"
    except Exception as e:
        results["apps"] = f"error: {e}"

    try:
        await asyncio.to_thread(snapshot_staff_permissions)
        results["staff"] = "ok"
    except Exception as e:
        results["staff"] = f"error: {e}"

    return {"status": "ok", "results": results}
