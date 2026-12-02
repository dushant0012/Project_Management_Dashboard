"""
FastAPI router for Shopify API-only operations auditing.
"""
import os
import json
import httpx
import hmac
import hashlib
from datetime import date, datetime
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, Header, Request, Query
from auth import get_current_user, require_dashboard_feature
from services.dashboard_features import enforce_dashboard_feature
from config import settings
from database import get_db

router = APIRouter(prefix="/api/audit", tags=["audit"])

# Dashboard Facing Endpoints
@router.get("/events")
def get_events(
    days: int = 7, subject_type: str = "ALL", refresh: bool = False,
    current_user: dict = Depends(require_dashboard_feature("security", "can_feature_security_audit_feed")),
    date_from: date | None = None, date_to: date | None = None,
):
    if refresh:
        enforce_dashboard_feature(current_user, "security", "can_feature_security_audit_feed_refresh")
    if subject_type.upper() == "PRODUCT":
        enforce_dashboard_feature(current_user, "security", "can_feature_security_shopify_logs")
    if date_from and date_to and date_from > date_to:
        raise HTTPException(status_code=422, detail="Start date must be on or before the end date")
    query = """
        SELECT id, subject_type, subject_id, event_type, message, occurred_at, store_name,
               COALESCE(json_extract(raw_data, '$.author'), 'Unknown') as author
        FROM shopify_events_log
        WHERE 1=1
    """
    params = []
    if date_from or date_to:
        if date_from:
            query += " AND DATE(occurred_at) >= ?"
            params.append(date_from.isoformat())
        if date_to:
            query += " AND DATE(occurred_at) <= ?"
            params.append(date_to.isoformat())
    else:
        query += " AND REPLACE(SUBSTR(occurred_at, 1, 19), 'T', ' ') >= datetime('now', ?)"
        params.append(f"-{days} days")
    if subject_type == "ALL":
        query += " AND subject_type NOT IN ('PRODUCT')"
    else:
        query += " AND subject_type = ?"
        params.append(subject_type.upper())
    query += " ORDER BY occurred_at DESC"

    with get_db() as conn:
        rows = conn.execute(query, tuple(params)).fetchall()
        return [dict(r) for r in rows]

@router.get("/app-diff")
def get_app_diff(refresh: bool = False, current_user: dict = Depends(require_dashboard_feature("security", "can_feature_security_audit_apps"))):
    if refresh:
        enforce_dashboard_feature(current_user, "security", "can_feature_security_audit_apps_refresh")
    with get_db() as conn:
        # Fetch the two most recent snapshots
        snapshots = conn.execute("""
            SELECT * FROM app_installation_snapshots 
            ORDER BY snapshot_time DESC LIMIT 2
        """).fetchall()
        
        if len(snapshots) == 0:
            return {"installed": [], "removed": [], "count_current": 0, "current_apps": [], "snapshot_time": None}
            
        try:
            latest = json.loads(snapshots[0]["installed_apps"])
        except Exception:
            latest = []
        latest_snapshot_time = snapshots[0]["snapshot_time"]
            
        if len(snapshots) < 2:
            return {
                "installed": [],
                "removed": [],
                "count_current": len(latest),
                "current_apps": latest,
                "snapshot_time": latest_snapshot_time
            }
            
        try:
            prev = json.loads(snapshots[1]["installed_apps"])
        except Exception:
            prev = []

        latest_map = {app["title"]: app for app in latest}
        prev_map = {app["title"]: app for app in prev}

        installed = [app for title, app in latest_map.items() if title not in prev_map]
        removed = [app for title, app in prev_map.items() if title not in latest_map]

        return {
            "installed": installed,
            "removed": removed,
            "count_current": len(latest),
            "current_apps": latest,
            "snapshot_time": latest_snapshot_time
        }

@router.get("/permission-diff")
def get_permission_diff(current_user: dict = Depends(get_current_user)):
    with get_db() as conn:
        rows = conn.execute("""
            SELECT * FROM permission_diffs 
            ORDER BY detected_at DESC
        """).fetchall()
        return [dict(r) for r in rows]

@router.get("/staff-list")
def get_staff_list(current_user: dict = Depends(get_current_user)):
    with get_db() as conn:
        row = conn.execute("""
            SELECT staff_data FROM staff_permission_snapshots 
            ORDER BY snapshot_time DESC LIMIT 1
        """).fetchone()
        if not row:
            return []
        try:
            return json.loads(row["staff_data"])
        except Exception:
            return []

@router.get("/summary")
def get_audit_summary(current_user: dict = Depends(require_dashboard_feature("security", "can_feature_security_security_audit"))):
    with get_db() as conn:
        # 1. Get active theme name and id
        theme_name_row = conn.execute("SELECT value FROM audit_config WHERE key = 'active_theme_name'").fetchone()
        theme_id_row = conn.execute("SELECT value FROM audit_config WHERE key = 'active_theme_id'").fetchone()
        active_theme_name = theme_name_row["value"] if theme_name_row else "Unknown"
        active_theme_id = theme_id_row["value"] if theme_id_row else "Unknown"

        # 2. Get current app count
        app_snapshot = conn.execute("SELECT installed_apps FROM app_installation_snapshots ORDER BY snapshot_time DESC LIMIT 1").fetchone()
        app_count = 0
        if app_snapshot:
            try:
                app_count = len(json.loads(app_snapshot["installed_apps"]))
            except Exception:
                pass

        # 3. Store events (7d)
        events_7d = conn.execute("""
            SELECT COUNT(*) as count FROM shopify_events_log 
            WHERE occurred_at >= datetime('now', '-7 days')
        """).fetchone()["count"]

        # 4. App changes (7d)
        app_changes_7d = conn.execute("""
            SELECT COUNT(*) as count FROM audit_alerts 
            WHERE alert_type IN ('APP_INSTALLED', 'APP_UNINSTALLED')
            AND created_at >= datetime('now', '-7 days')
        """).fetchone()["count"]

        # 5. Permission changes (7d)
        perm_changes_7d = conn.execute("""
            SELECT COUNT(*) as count FROM audit_alerts 
            WHERE alert_type = 'PERMISSION_CHANGED'
            AND created_at >= datetime('now', '-7 days')
        """).fetchone()["count"]

        # 6. Unresolved staff alerts only
        conn.execute("DELETE FROM audit_alerts WHERE alert_type = 'FEATURE_UNAVAILABLE'")
        unresolved_alerts = conn.execute("""
            SELECT * FROM audit_alerts 
            WHERE resolved = 0 AND alert_type IN ('STAFF_ADDED', 'STAFF_REMOVED')
            ORDER BY created_at DESC
        """).fetchall()

        return {
            "active_theme_name": active_theme_name,
            "active_theme_id": active_theme_id,
            "app_count": app_count,
            "events_7d": events_7d,
            "app_changes_7d": app_changes_7d,
            "perm_changes_7d": perm_changes_7d,
            "unresolved_alerts": [dict(a) for a in unresolved_alerts]
        }

@router.patch("/alerts/{alert_id}/resolve")
def resolve_alert(alert_id: int, current_user: dict = Depends(get_current_user)):
    with get_db(write=True) as conn:
        cursor = conn.execute("UPDATE audit_alerts SET resolved = 1 WHERE id = ?", (alert_id,))
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Alert not found")
    return {"status": "success"}

@router.post("/sync")
async def trigger_audit_sync(current_user: dict = Depends(require_dashboard_feature("security", "can_feature_security_sync"))):
    """Trigger all audit sync functions incrementally. Returns counts of new data."""
    import asyncio
    from services.audit_sync import sync_shopify_events, sync_collection_changes, sync_theme_changes, sync_active_theme, snapshot_installed_apps, snapshot_staff_permissions

    results = {}

    try:
        await asyncio.to_thread(sync_shopify_events)
        results["events"] = "ok"
    except Exception as e:
        results["events"] = f"error: {e}"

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

    return results


@router.post("/webhook/app-uninstalled")
async def app_uninstalled_webhook(request: Request):
    # Verify Shopify HMAC signature
    shopify_hmac = request.headers.get("X-Shopify-Hmac-SHA256")
    if not shopify_hmac:
        raise HTTPException(status_code=401, detail="Missing HMAC header")

    body = await request.body()
    webhook_secrets = []
    shared_secret = (settings.SHOPIFY_WEBHOOK_SECRET or os.getenv("SHOPIFY_WEBHOOK_SECRET") or "").strip()
    if shared_secret:
        webhook_secrets.append(shared_secret)
    for store_secret in (settings.SHOPIFY_WEBHOOK_SECRETS or {}).values():
        store_secret = (store_secret or "").strip()
        if store_secret and store_secret not in webhook_secrets:
            webhook_secrets.append(store_secret)

    if webhook_secrets:
        import base64
        matched = False
        for webhook_secret in webhook_secrets:
            hash_calc = hmac.new(webhook_secret.encode('utf-8'), body, hashlib.sha256).digest()
            calc_hmac_b64 = base64.b64encode(hash_calc).decode('utf-8')
            if hmac.compare_digest(shopify_hmac, calc_hmac_b64):
                matched = True
                break
        if not matched:
            raise HTTPException(status_code=401, detail="HMAC verification failed")

    # Parse Payload
    payload = json.loads(body)
    app_title = payload.get("title", "Unknown App")
    
    now_str = datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")
    with get_db(write=True) as conn:
        # Log to events log
        conn.execute("""
            INSERT INTO shopify_events_log (id, event_type, subject_type, subject_id, message, occurred_at, raw_data)
            VALUES (?, 'app_uninstalled', 'APP', ?, ?, ?, ?)
        """, (f"webhook_uninstalled_{app_title}_{datetime.utcnow().timestamp()}", payload.get("id", ""), f"App uninstalled: {app_title}", now_str, json.dumps(payload)))

        # Log warning alert
        conn.execute("""
            INSERT INTO audit_alerts (alert_type, title, description, severity, metadata, resolved, created_at)
            VALUES ('APP_UNINSTALLED', ?, ?, 'warning', ?, 0, ?)
        """, (f"App Uninstalled: {app_title}", f"Third-party app '{app_title}' was uninstalled from Shopify.", json.dumps(payload), now_str))

    return {"status": "success"}
