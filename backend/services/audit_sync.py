"""
Background sync jobs for Staff & Store Audits.
Runs periodically under FastAPI BackgroundScheduler.
"""
import os
import json
import requests
from datetime import datetime, timedelta
from database import get_db, background_sync_context
from services.shopify_service import get_store_creds, get_valid_token, _shopify_get

def _fetch_events_page(creds: dict, token: str, endpoint: str) -> tuple[list[dict], str | None]:
    """Fetch a single page of Shopify events. Returns (events, next_page_info)."""
    import re
    api_version = creds.get("api_version") or "2024-10"
    url = f"https://{creds['shop_domain']}/admin/api/{api_version}/{endpoint}"
    headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}
    resp = requests.get(url, headers=headers, timeout=30)
    resp.raise_for_status()
    data = resp.json()
    events = data.get("events", [])

    # Parse Link header for next page — only follow rel="next"
    next_page = None
    link_header = resp.headers.get("Link", "")
    if link_header:
        for part in link_header.split(','):
            if 'rel="next"' in part:
                match = re.search(r'page_info=([^&>]+)', part)
                if match:
                    next_page = match.group(1)
                break
    return events, next_page


def sync_shopify_events():
    """Syncs recent shopify events via REST API with full pagination. Runs every 15 minutes."""
    print("[Audit Sync] Starting sync_shopify_events...")
    stores = ["tdo", "wdo", "kos", "im"]
    with background_sync_context():
        for store in stores:
            try:
                creds = get_store_creds(store)
                token = get_valid_token(store)
            except Exception as e:
                print(f"[Audit Sync] Credentials/Token fetch failed for {store}: {e}")
                continue

            config_key = f"last_synced_event_id_{store}"
            with get_db() as conn:
                row = conn.execute("SELECT value FROM audit_config WHERE key = ?", (config_key,)).fetchone()
                last_id = row["value"] if row else None

            feed_filter = "filter=Collection,Theme,Article,Blog,Page,App"

            def _sync_batch(start_endpoint):
                """Helper to paginate a batch and return (new_count, max_id)."""
                endpoint = start_endpoint
                batch_max_id = None
                batch_new = 0

                while endpoint:
                    try:
                        events, next_page = _fetch_events_page(creds, token, endpoint)
                        print(f"  [Audit Sync] Fetched page for {store} ({len(events)} events)")
                    except Exception as e:
                        print(f"[Audit Sync] Shopify events fetch error for {store}: {e}")
                        break

                    if not events:
                        break

                    with get_db() as conn:
                        for e in events:
                            raw_id = str(e.get("id"))
                            event_id = f"{store}_{raw_id}"
                            event_type = e.get("verb", "unknown")
                            subject_type = str(e.get("subject_type", "")).upper()
                            subject_id = str(e.get("subject_id", ""))
                            message = e.get("message", "")
                            occurred_at = e.get("created_at")

                            if subject_type not in ('COLLECTION', 'THEME', 'ARTICLE', 'BLOG', 'PAGE', 'APP'):
                                continue

                            try:
                                e_id_val = int(raw_id)
                                if batch_max_id is None or e_id_val > batch_max_id:
                                    batch_max_id = e_id_val
                            except Exception:
                                pass

                            exists = conn.execute("SELECT 1 FROM shopify_events_log WHERE id = ?", (event_id,)).fetchone()
                            if not exists:
                                conn.execute("""
                                    INSERT INTO shopify_events_log (id, store_name, event_type, subject_type, subject_id, message, occurred_at, raw_data)
                                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                                """, (event_id, store, event_type, subject_type, subject_id, message, occurred_at, json.dumps(e)))
                                batch_new += 1

                    if next_page:
                        endpoint = f"events.json?page_info={next_page}&limit=250"
                    else:
                        endpoint = None

                return batch_new, batch_max_id

            if last_id:
                # Incremental sync — fast
                ep = f"events.json?{feed_filter}&since_id={last_id}&limit=250"
                new_count, max_id = _sync_batch(ep)
                print(f"[Audit Sync] {store}: incremental sync, {new_count} new events")
                if max_id:
                    with get_db() as conn:
                        conn.execute("INSERT OR REPLACE INTO audit_config (key, value) VALUES (?, ?)", (config_key, str(max_id)))
            else:
                # Initial sync — newest first: 24h then remaining 60d
                print(f"[Audit Sync] {store}: initial sync (newest-first)...")
                now_24h = (datetime.utcnow() - timedelta(hours=24)).strftime('%Y-%m-%dT%H:%M:%SZ')
                sixty_days_ago = (datetime.utcnow() - timedelta(days=60)).strftime('%Y-%m-%dT%H:%M:%SZ')

                # Step 1: fetch last 24h
                ep1 = f"events.json?{feed_filter}&created_at_min={now_24h}&limit=250"
                new1, max_id1 = _sync_batch(ep1)
                print(f"[Audit Sync] {store} 24h batch: {new1} new events (max_id={max_id1})")

                # Step 2: fetch remaining 60d
                if max_id1:
                    ep2 = f"events.json?{feed_filter}&created_at_min={sixty_days_ago}&since_id={max_id1}&limit=250"
                    new2, max_id2 = _sync_batch(ep2)
                    print(f"[Audit Sync] {store} 60d catch-up: {new2} new events (max_id={max_id2})")
                    final_id = max_id2 or max_id1
                else:
                    final_id = max_id1

                if final_id:
                    with get_db() as conn:
                        conn.execute("INSERT OR REPLACE INTO audit_config (key, value) VALUES (?, ?)", (config_key, str(final_id)))


            print(f"[Audit Sync] Synced for {store}.")

def snapshot_installed_apps():
    """GraphQL snapshot of currently installed apps. Runs every 6 hours."""
    print("[Audit Sync] Starting snapshot_installed_apps...")
    stores = ["tdo", "wdo", "kos", "im"]
    with background_sync_context():
        for store in stores:
            try:
                creds = get_store_creds(store)
                token = get_valid_token(store)
            except Exception as e:
                print(f"[Audit Sync] App snapshot failed for {store}: Credentials error: {e}")
                continue

            api_version = creds.get("api_version") or "2024-04"
            url = f"https://{creds['shop_domain']}/admin/api/{api_version}/graphql.json"
            headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}
            
            query = """
            {
              appInstallations(first: 100) {
                edges {
                  node {
                    id
                    app {
                      title
                      handle
                    }
                    accessScopes {
                      handle
                    }
                  }
                }
              }
            }
            """

            try:
                import requests
                resp = requests.post(url, json={"query": query}, headers=headers, timeout=20)
                resp.raise_for_status()
                data = resp.json().get("data", {}).get("appInstallations", {}).get("edges", [])
            except Exception as e:
                print(f"[Audit Sync] App snapshot GraphQL query error for {store}: {e}")
                continue

            current_apps = []
            for edge in data:
                node = edge.get("node", {})
                app = node.get("app", {})
                scopes = [s.get("handle") for s in node.get("accessScopes", [])]
                current_apps.append({
                    "id": node.get("id"),
                    "title": app.get("title", "Unknown App"),
                    "handle": app.get("handle", ""),
                    "scopes": scopes
                })

            now_str = datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")
            
            with get_db() as conn:
                # Fetch latest snapshot to compare
                prev_row = conn.execute("""
                    SELECT installed_apps FROM app_installation_snapshots 
                    WHERE store_name = ?
                    ORDER BY snapshot_time DESC LIMIT 1
                """, (store,)).fetchone()
                
                # Save new snapshot
                conn.execute("""
                    INSERT INTO app_installation_snapshots (store_name, installed_apps, snapshot_time)
                    VALUES (?, ?, ?)
                """, (store, json.dumps(current_apps), now_str))

                if prev_row:
                    try:
                        prev_apps = json.loads(prev_row["installed_apps"])
                    except Exception:
                        prev_apps = []

                    prev_map = {app["title"]: app for app in prev_apps}
                else:
                    prev_map = {}
                    for app in current_apps:
                        title = app["title"]
                        event_id = f"sync_app_existing_{store}_{app['handle']}_{datetime.utcnow().timestamp()}"
                        message = f"App {title} exists (baseline)"
                        conn.execute("""
                            INSERT OR IGNORE INTO shopify_events_log (id, store_name, event_type, subject_type, subject_id, message, occurred_at, raw_data)
                            VALUES (?, ?, 'EXISTING', 'APP', ?, ?, ?, ?)
                        """, (event_id, store, app["id"], message, now_str, json.dumps(app)))
                    print(f"[Audit Sync] App baseline snapshot for {store}: {len(current_apps)} apps logged.")
                    continue

                curr_map = {app["title"]: app for app in current_apps}

                # Apps added (INSTALLED)
                for title, app in curr_map.items():
                    if title not in prev_map:
                        desc = f"App installed: '{title}' (Handle: {app['handle']}). Scopes: {', '.join(app['scopes'])}."
                        conn.execute("""
                            INSERT INTO audit_alerts (alert_type, title, description, severity, metadata, resolved, created_at)
                            VALUES ('APP_INSTALLED', ?, ?, 'info', ?, 0, ?)
                        """, (f"App Installed ({store}): {title}", desc, json.dumps(app), now_str))
                        
                        conn.execute("""
                            INSERT INTO shopify_events_log (id, store_name, event_type, subject_type, subject_id, message, occurred_at, raw_data)
                            VALUES (?, ?, 'INSTALLED', 'APP', ?, ?, ?, ?)
                        """, (f"sync_installed_{store}_{app['handle']}_{datetime.utcnow().timestamp()}", store, app["id"], f"App {title} was installed", now_str, json.dumps(app)))

                # Apps removed (UNINSTALLED)
                for title, app in prev_map.items():
                    if title not in curr_map:
                        desc = f"App uninstalled: '{title}' (Handle: {app['handle']})."
                        conn.execute("""
                            INSERT INTO audit_alerts (alert_type, title, description, severity, metadata, resolved, created_at)
                            VALUES ('APP_UNINSTALLED', ?, ?, 'warning', ?, 0, ?)
                        """, (f"App Uninstalled ({store}): {title}", desc, json.dumps(app), now_str))
                        
                        conn.execute("""
                            INSERT INTO shopify_events_log (id, store_name, event_type, subject_type, subject_id, message, occurred_at, raw_data)
                            VALUES (?, ?, 'REMOVED', 'APP', ?, ?, ?, ?)
                        """, (f"sync_uninstalled_{store}_{app['handle']}_{datetime.utcnow().timestamp()}", store, app["id"], f"App {title} was removed", now_str, json.dumps(app)))

            print(f"[Audit Sync] App snapshot complete for {store}. Captured {len(current_apps)} apps.")

def snapshot_staff_permissions():
    """Shopify staff members snapshot via GraphQL (requires read_users scope on Plus/Advanced)."""
    print("[Audit Sync] Starting snapshot_staff_permissions...")
    with background_sync_context():
        with get_db() as conn:
            # Clear the old disable flag so we retry
            conn.execute("DELETE FROM audit_config WHERE key = 'disable_permissions_sync'")

        try:
            creds = get_store_creds("tdo")
            token = get_valid_token("tdo")
        except Exception as e:
            print(f"[Audit Sync] Permissions snapshot failed: Credentials error: {e}")
            return

        api_version = creds.get("api_version") or "2024-10"
        url = f"https://{creds['shop_domain']}/admin/api/{api_version}/graphql.json"
        headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}

        query = """{
          staffMembers(first: 50) {
            edges {
              node {
                id
                name
                email
                firstName
                lastName
                accountType
                active
                isShopOwner
              }
            }
          }
        }"""

        try:
            resp = requests.post(url, json={"query": query}, headers=headers, timeout=20)
            result = resp.json()
        except Exception as e:
            print(f"[Audit Sync] GraphQL request failed: {e}")
            return

        if "errors" in result:
            err_msg = result["errors"][0].get("message", "")
            err_code = result["errors"][0].get("extensions", {}).get("code", "")
            print(f"[Audit Sync] GraphQL error: {err_msg} (code={err_code})")
            return

        edges = result.get("data", {}).get("staffMembers", {}).get("edges", [])
        users_data = []
        for e in edges:
            node = e.get("node", {})
            users_data.append({
                "id": node.get("id"),
                "email": node.get("email"),
                "first_name": node.get("firstName"),
                "last_name": node.get("lastName"),
                "name": node.get("name"),
                "account_type": node.get("accountType"),
                "active": node.get("active"),
                "is_shop_owner": node.get("isShopOwner"),
            })

        now_str = datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")

        with get_db() as conn:
            prev_row = conn.execute("""
                SELECT staff_data FROM staff_permission_snapshots 
                ORDER BY snapshot_time DESC LIMIT 1
            """).fetchone()

            # Save new snapshot
            conn.execute("""
                INSERT INTO staff_permission_snapshots (staff_data, snapshot_time)
                VALUES (?, ?)
            """, (json.dumps(users_data), now_str))

            if prev_row:
                try:
                    prev_users = json.loads(prev_row["staff_data"])
                except Exception:
                    prev_users = []

                prev_map = {u.get("email"): u for u in prev_users if u.get("email")}
                curr_map = {u.get("email"): u for u in users_data if u.get("email")}

                # Users added
                for email, u in curr_map.items():
                    name = u.get("name") or f"{u.get('first_name', '')} {u.get('last_name', '')}".strip() or "Unnamed"
                    if email not in prev_map:
                        desc = f"New staff member added: {name} ({email})."
                        conn.execute("""
                            INSERT INTO audit_alerts (alert_type, title, description, severity, metadata, resolved, created_at)
                            VALUES ('STAFF_ADDED', ?, ?, 'info', ?, 0, ?)
                        """, (f"Staff Added: {name}", desc, json.dumps(u), now_str))

                # Users removed
                for email, u in prev_map.items():
                    name = u.get("name") or f"{u.get('first_name', '')} {u.get('last_name', '')}".strip() or "Unnamed"
                    if email not in curr_map:
                        desc = f"Staff member removed: {name} ({email})."
                        conn.execute("""
                            INSERT INTO audit_alerts (alert_type, title, description, severity, metadata, resolved, created_at)
                            VALUES ('STAFF_REMOVED', ?, ?, 'info', ?, 0, ?)
                        """, (f"Staff Removed: {name}", desc, json.dumps(u), now_str))

        print(f"[Audit Sync] Staff permissions snapshot complete. Cached {len(users_data)} staff members.")

def sync_active_theme():
    """Fetches the active theme and alerts if it changes. Runs periodically."""
    print("[Audit Sync] Starting sync_active_theme...")
    with background_sync_context():
        try:
            creds = get_store_creds("tdo")
            token = get_valid_token("tdo")
        except Exception as e:
            print(f"[Audit Sync] Active theme fetch failed: Credentials error: {e}")
            return

        try:
            themes_data = _shopify_get("tdo", "themes.json")
            themes = themes_data.get("themes", [])
        except Exception as e:
            print(f"[Audit Sync] Shopify themes fetch error: {e}")
            return

        active_theme = None
        for theme in themes:
            if theme.get("role") == "main":
                active_theme = theme
                break

        if not active_theme:
            print("[Audit Sync] No active theme found.")
            return

        theme_id = str(active_theme.get("id"))
        theme_name = active_theme.get("name", "Unknown Theme")
        now_str = datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")

        with get_db() as conn:
            # Get previous active theme
            prev_id_row = conn.execute("SELECT value FROM audit_config WHERE key = 'active_theme_id'").fetchone()
            prev_name_row = conn.execute("SELECT value FROM audit_config WHERE key = 'active_theme_name'").fetchone()

            prev_id = prev_id_row["value"] if prev_id_row else None
            prev_name = prev_name_row["value"] if prev_name_row else None

            # Update database config
            conn.execute("INSERT OR REPLACE INTO audit_config (key, value) VALUES ('active_theme_id', ?)", (theme_id,))
            conn.execute("INSERT OR REPLACE INTO audit_config (key, value) VALUES ('active_theme_name', ?)", (theme_name,))

            # If there was a previous theme and it changed
            if prev_id and prev_id != theme_id:
                desc = f"Live theme changed to '{theme_name}' (ID: {theme_id}). Previous theme was '{prev_name}' (ID: {prev_id})."
                conn.execute("""
                    INSERT INTO audit_alerts (alert_type, title, description, severity, metadata, resolved, created_at)
                    VALUES ('THEME_CHANGED', 'Live Theme Changed', ?, 'warning', ?, 0, ?)
                """, (desc, json.dumps({"old_id": prev_id, "old_name": prev_name, "new_id": theme_id, "new_name": theme_name}), now_str))
                
                # Also log as an event in shopify_events_log
                conn.execute("""
                    INSERT INTO shopify_events_log (id, event_type, subject_type, subject_id, message, occurred_at, raw_data)
                    VALUES (?, 'theme_changed', 'THEME', ?, ?, ?, ?)
                """, (f"sync_theme_changed_{theme_id}_{datetime.utcnow().timestamp()}", theme_id, f"Live theme changed to: {theme_name}", now_str, json.dumps(active_theme)))

        print(f"[Audit Sync] Active theme checked: '{theme_name}' (ID: {theme_id}).")

def _fetch_all_pages(store_name: str, base_endpoint: str, limit: int = 250) -> list[dict]:
    """Paginate through a Shopify REST endpoint, returning all items."""
    items = []
    page_info = None
    while True:
        endpoint = base_endpoint
        if page_info:
            endpoint += f"&page_info={page_info}"
        data = _shopify_get(store_name, endpoint)
        # Determine the resource key from the endpoint
        if "custom_collections" in base_endpoint:
            key = "custom_collections"
        elif "smart_collections" in base_endpoint:
            key = "smart_collections"
        elif "customers" in base_endpoint:
            key = "customers"
        else:
            # Fallback: take the first array key
            for v in data.values():
                if isinstance(v, list):
                    key = list(data.keys())[0]
                    break
            else:
                break

        batch = data.get(key, [])
        items.extend(batch)

        # Check Link header for next page (handled by _shopify_get if it returns link info)
        # _shopify_get doesn't expose pagination, so fallback to created_at_min approach
        break  # Single page for now; rely on time-based fallback

    return items


def sync_customer_changes():
    """Fetch recently created/updated customers from Shopify REST API.
    Logs changes as events into shopify_events_log.
    Runs every 6 hours."""
    print("[Audit Sync] Starting sync_customer_changes...")
    with background_sync_context():
        try:
            creds = get_store_creds("tdo")
            token = get_valid_token("tdo")
        except Exception as e:
            print(f"[Audit Sync] Customer sync failed: Credentials error: {e}")
            return

        # Get last checked time
        with get_db() as conn:
            row = conn.execute("SELECT value FROM audit_config WHERE key = 'customer_sync_last_checked'").fetchone()
            last_checked = row["value"] if row else None

        if last_checked:
            since_time = last_checked
        else:
            since_time = (datetime.utcnow() - timedelta(days=60)).strftime("%Y-%m-%dT%H:%M:%SZ")

        now_str = datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")
        endpoint = f"customers.json?updated_at_min={since_time}&limit=250"

        try:
            data = _shopify_get("tdo", endpoint)
            customers = data.get("customers", [])
        except Exception as e:
            print(f"[Audit Sync] Customer fetch error: {e}")
            return

        if not customers:
            print("[Audit Sync] No customer changes found.")
            # Still update the last checked time to avoid re-scanning
            with get_db() as conn:
                conn.execute("INSERT OR REPLACE INTO audit_config (key, value) VALUES ('customer_sync_last_checked', ?)", (now_str,))
            return

        new_count = 0
        with get_db() as conn:
            for c in customers:
                cust_id = str(c.get("id"))
                email = c.get("email", "unknown@unknown.com")
                name = f"{c.get('first_name', '')} {c.get('last_name', '')}".strip() or email
                updated_at = c.get("updated_at", now_str)
                created_at = c.get("created_at", "")

                # Determine if new or updated
                is_new = False
                if created_at and last_checked:
                    try:
                        created_dt = datetime.strptime(created_at.replace("T", " ").split("+")[0].split("Z")[0], "%Y-%m-%d %H:%M:%S")
                        last_dt = datetime.strptime(last_checked.replace("T", " ").split("+")[0].split("Z")[0], "%Y-%m-%d %H:%M:%S") if "T" in last_checked else datetime.strptime(last_checked, "%Y-%m-%d %H:%M:%S")
                        is_new = created_dt > last_dt
                    except Exception:
                        pass
                elif created_at and not last_checked:
                    is_new = True

                event_type = "customer_created" if is_new else "customer_updated"
                event_id = f"sync_customer_{cust_id}_{datetime.utcnow().timestamp()}"
                message = f"{'New customer created' if is_new else 'Customer updated'}: {name} ({email})"

                # Check if already logged
                conn.execute("""
                    INSERT OR IGNORE INTO shopify_events_log (id, event_type, subject_type, subject_id, message, occurred_at, raw_data)
                    VALUES (?, ?, 'CUSTOMER', ?, ?, ?, ?)
                """, (event_id, event_type, cust_id, message, updated_at, json.dumps(c)))
                new_count += 1

            # Update last checked time
            conn.execute("INSERT OR REPLACE INTO audit_config (key, value) VALUES ('customer_sync_last_checked', ?)", (now_str,))

        print(f"[Audit Sync] Synced {len(customers)} customer changes (new/updated).")


def sync_collection_changes():
    """Fetch recently created/updated collections (custom + smart) from Shopify REST API.
    Logs changes as events into shopify_events_log.
    Runs every 6 hours."""
    print("[Audit Sync] Starting sync_collection_changes...")
    with background_sync_context():
        try:
            creds = get_store_creds("tdo")
            token = get_valid_token("tdo")
        except Exception as e:
            print(f"[Audit Sync] Collection sync failed: Credentials error: {e}")
            return

        with get_db() as conn:
            row = conn.execute("SELECT value FROM audit_config WHERE key = 'collection_sync_last_checked'").fetchone()
            last_checked = row["value"] if row else None

        if last_checked:
            since_time = last_checked
        else:
            since_time = (datetime.utcnow() - timedelta(days=60)).strftime("%Y-%m-%dT%H:%M:%SZ")

        now_str = datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")
        new_count = 0

        # Fetch both custom and smart collections
        for coll_type, endpoint_key in [("custom", f"custom_collections.json?updated_at_min={since_time}&limit=250"),
                                         ("smart", f"smart_collections.json?updated_at_min={since_time}&limit=250")]:
            try:
                data = _shopify_get("tdo", endpoint_key)
                collections = data.get("custom_collections" if coll_type == "custom" else "smart_collections", [])
            except Exception as e:
                print(f"[Audit Sync] {coll_type} collection fetch error: {e}")
                continue

            if not collections:
                continue

            with get_db() as conn:
                for c in collections:
                    coll_id = str(c.get("id"))
                    title = c.get("title", "Untitled Collection")
                    updated_at = c.get("updated_at", now_str)
                    created_at = c.get("created_at", "")

                    # Determine if new or updated
                    is_new = False
                    if created_at and last_checked:
                        try:
                            created_dt = datetime.strptime(created_at.replace("T", " ").split("+")[0].split("Z")[0], "%Y-%m-%d %H:%M:%S")
                            last_dt = datetime.strptime(last_checked.replace("T", " ").split("+")[0].split("Z")[0], "%Y-%m-%d %H:%M:%S") if "T" in last_checked else datetime.strptime(last_checked, "%Y-%m-%d %H:%M:%S")
                            is_new = created_dt > last_dt
                        except Exception:
                            pass
                    elif created_at and not last_checked:
                        is_new = True

                    event_type = f"collection_{'created' if is_new else 'updated'}"
                    event_id = f"sync_{coll_type}_collection_{coll_id}_{datetime.utcnow().timestamp()}"
                    message = f"{'New collection created' if is_new else 'Collection updated'}: {title} ({coll_type})"

                    conn.execute("""
                        INSERT OR IGNORE INTO shopify_events_log (id, event_type, subject_type, subject_id, message, occurred_at, raw_data)
                        VALUES (?, ?, 'COLLECTION', ?, ?, ?, ?)
                    """, (event_id, event_type, coll_id, message, updated_at, json.dumps(c)))
                    new_count += 1

                # Update last checked time
                conn.execute("INSERT OR REPLACE INTO audit_config (key, value) VALUES ('collection_sync_last_checked', ?)", (now_str,))

        print(f"[Audit Sync] Synced {new_count} collection changes.")


def sync_theme_changes():
    """Shopify themes snapshot. Diff for changes and log them.
    Runs every 30 minutes."""
    print("[Audit Sync] Starting sync_theme_changes...")
    with background_sync_context():
        try:
            creds = get_store_creds("tdo")
            token = get_valid_token("tdo")
        except Exception as e:
            print(f"[Audit Sync] Theme snapshot failed: Credentials error: {e}")
            return

        try:
            data = _shopify_get("tdo", "themes.json")
            current_themes = data.get("themes", [])
        except Exception as e:
            print(f"[Audit Sync] Themes fetch error: {e}")
            return

        now_str = datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")

        with get_db() as conn:
            # Get previous snapshot
            prev_row = conn.execute("""
                SELECT themes_json FROM theme_snapshots ORDER BY snapshot_at DESC LIMIT 1
            """).fetchone()

            if prev_row:
                try:
                    prev_themes = json.loads(prev_row["themes_json"])
                except Exception:
                    prev_themes = []
            else:
                prev_themes = []

            # Save current snapshot
            conn.execute("INSERT INTO theme_snapshots (snapshot_at, themes_json) VALUES (?, ?)",
                         (now_str, json.dumps(current_themes)))

            if not prev_themes:
                for t in current_themes:
                    theme_id = str(t.get("id"))
                    name = t.get("name", "Unknown")
                    event_id = f"sync_theme_existing_{theme_id}_{datetime.utcnow().timestamp()}"
                    message = f"Theme {name} exists (baseline)"
                    conn.execute("""
                        INSERT OR IGNORE INTO shopify_events_log (id, event_type, subject_type, subject_id, message, occurred_at, raw_data)
                        VALUES (?, 'EXISTING', 'THEME', ?, ?, ?, ?)
                    """, (event_id, theme_id, message, now_str, json.dumps(t)))
                print(f"[Audit Sync] Theme baseline snapshot: {len(current_themes)} themes logged.")
                return

            # Compare with previous snapshot
            prev_map = {t.get("id"): t for t in prev_themes}
            curr_map = {t.get("id"): t for t in current_themes}

            changes = 0

            # Themes added
            for tid, t in curr_map.items():
                if tid not in prev_map:
                    name = t.get("name", "Unknown")
                    event_id = f"sync_theme_added_{tid}_{datetime.utcnow().timestamp()}"
                    message = f"Theme {name} was added"
                    conn.execute("""
                        INSERT OR IGNORE INTO shopify_events_log (id, event_type, subject_type, subject_id, message, occurred_at, raw_data)
                        VALUES (?, 'CREATED', 'THEME', ?, ?, ?, ?)
                    """, (event_id, tid, message, now_str, json.dumps(t)))
                    changes += 1

            # Themes removed
            for tid, t in prev_map.items():
                if tid not in curr_map:
                    name = t.get("name", "Unknown")
                    event_id = f"sync_theme_removed_{tid}_{datetime.utcnow().timestamp()}"
                    message = f"Theme {name} was deleted"
                    conn.execute("""
                        INSERT OR IGNORE INTO shopify_events_log (id, event_type, subject_type, subject_id, message, occurred_at, raw_data)
                        VALUES (?, 'DELETED', 'THEME', ?, ?, ?, ?)
                    """, (event_id, tid, message, now_str, json.dumps(t)))
                    changes += 1

            # Themes changed (name, role, or updatedAt)
            for tid, t in curr_map.items():
                if tid in prev_map:
                    prev_t = prev_map[tid]
                    prev_name = prev_t.get("name", "")
                    curr_name = t.get("name", "")
                    prev_role = prev_t.get("role", "")
                    curr_role = t.get("role", "")
                    prev_updated_at = prev_t.get("updated_at", "")
                    curr_updated_at = t.get("updated_at", "")

                    if prev_role != "main" and curr_role == "main":
                        event_id = f"sync_theme_published_{tid}_{datetime.utcnow().timestamp()}"
                        message = f"Theme {curr_name} was published"
                        conn.execute("""
                            INSERT OR IGNORE INTO shopify_events_log (id, event_type, subject_type, subject_id, message, occurred_at, raw_data)
                            VALUES (?, 'PUBLISHED', 'THEME', ?, ?, ?, ?)
                        """, (event_id, tid, message, now_str, json.dumps(t)))
                        changes += 1
                    elif prev_updated_at != curr_updated_at:
                        event_id = f"sync_theme_updated_{tid}_{datetime.utcnow().timestamp()}"
                        message = f"Theme {curr_name} was modified"
                        conn.execute("""
                            INSERT OR IGNORE INTO shopify_events_log (id, event_type, subject_type, subject_id, message, occurred_at, raw_data)
                            VALUES (?, 'UPDATED', 'THEME', ?, ?, ?, ?)
                        """, (event_id, tid, message, now_str, json.dumps(t)))
                        changes += 1

            if changes:
                print(f"[Audit Sync] Theme snapshot: {changes} changes detected.")
            else:
                print(f"[Audit Sync] Theme snapshot: no changes. ({len(current_themes)} themes)")

def sync_store_settings():
    """Shopify store settings snapshot for password enablement.
    Runs every 30 minutes."""
    print("[Audit Sync] Starting sync_store_settings...")
    with background_sync_context():
        try:
            creds = get_store_creds("tdo")
            token = get_valid_token("tdo")
        except Exception as e:
            print(f"[Audit Sync] Store settings snapshot failed: Credentials error: {e}")
            return

        try:
            data = _shopify_get("tdo", "shop.json")
            shop = data.get("shop", {})
        except Exception as e:
            print(f"[Audit Sync] Store settings fetch error: {e}")
            return

        now_str = datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")
        password_enabled = str(shop.get("password_enabled", False)).lower()

        with get_db() as conn:
            # Get previous setting
            prev_row = conn.execute("""
                SELECT value FROM audit_config WHERE key = 'store_password_enabled'
            """).fetchone()

            prev_value = prev_row["value"] if prev_row else None

            if prev_value is not None and prev_value != password_enabled:
                action_text = "enabled" if password_enabled == "true" else "disabled"
                message = f"Store password was {action_text}"
                
                # Log to events
                event_id = f"sync_shop_password_{datetime.utcnow().timestamp()}"
                conn.execute("""
                    INSERT INTO shopify_events_log (id, event_type, subject_type, subject_id, message, occurred_at, raw_data)
                    VALUES (?, 'UPDATED', 'SHOP', ?, ?, ?, ?)
                """, (event_id, shop.get("id", "0"), message, now_str, json.dumps(shop)))

                # Create audit alert
                conn.execute("""
                    INSERT INTO audit_alerts (alert_type, title, description, severity, metadata, resolved, created_at)
                    VALUES ('STORE_PASSWORD_CHANGED', ?, ?, 'warning', ?, 0, ?)
                """, ("Store Password Changed", message, json.dumps({"password_enabled": password_enabled}), now_str))
                
                print(f"[Audit Sync] Store password change detected: {message}")

            # Save current setting
            conn.execute("INSERT OR REPLACE INTO audit_config (key, value) VALUES ('store_password_enabled', ?)",
                         (password_enabled,))
