"""
Clone Detection API routes â€” scan for cloned/phishing websites and view results.
"""
from fastapi import APIRouter, Depends, HTTPException, Query, BackgroundTasks
from auth import get_current_user, require_dashboard_feature
import authz
from database import get_db
from datetime import datetime

router = APIRouter(prefix="/api/clone-detection", tags=["clone-detection"], dependencies=[Depends(authz.require_permission(authz.TOOLS_USE))])

ACTIONABLE_CLONE_SQL = """
    status IN ('Likely Clone', 'Suspicious')
    AND (
        COALESCE(domain_similarity, 0) >= 50
        OR COALESCE(image_match, 0) >= 40
        OR COALESCE(logo_match, 0) >= 40
        OR COALESCE(screenshot_similarity, 0) >= 40
        OR COALESCE(structure_similarity, 0) >= 40
    )
"""

SCAN_STATE = {
    "running": False,
    "store": None,
    "started_at": None,
    "finished_at": None,
    "status": "idle",
    "message": "",
    "result_count": None,
    "error": "",
}

@router.post("/scan")
async def trigger_scan(background_tasks: BackgroundTasks, store: str = Query("tdo"), current_user: dict = Depends(require_dashboard_feature("security", "can_feature_security_clone_scan"))):
    """Run a clone detection scan in the background."""
    from services.clone_detection_service import run_scan

    if SCAN_STATE["running"]:
        return {
            "status": "already_running",
            "message": f"Scan already running for {SCAN_STATE.get('store') or store}.",
            "scan_state": SCAN_STATE,
        }

    SCAN_STATE.update({
        "running": True,
        "store": store,
        "started_at": datetime.utcnow().isoformat() + "Z",
        "finished_at": None,
        "status": "running",
        "message": "Scan running in background. It can take 10-20 minutes.",
        "result_count": None,
        "error": "",
    })
    
    def _run_bg():
        try:
            print("[CloneScan] Starting background scan from API...")
            results = run_scan(store)
            SCAN_STATE.update({
                "running": False,
                "finished_at": datetime.utcnow().isoformat() + "Z",
                "status": "completed",
                "message": f"Scan completed. {len(results)} domains scanned.",
                "result_count": len(results),
                "error": "",
            })
            print("[CloneScan] Background scan complete.")
        except Exception as e:
            SCAN_STATE.update({
                "running": False,
                "finished_at": datetime.utcnow().isoformat() + "Z",
                "status": "failed",
                "message": "Scan failed. Check backend logs for details.",
                "result_count": None,
                "error": str(e),
            })
            print(f"[CloneScan] Background scan error: {e}")

    background_tasks.add_task(_run_bg)
    return {"status": "started", "message": SCAN_STATE["message"], "scan_state": SCAN_STATE}

@router.get("/scan-state")
async def get_scan_state(current_user: dict = Depends(require_dashboard_feature("security", "can_feature_security_clone_scan"))):
    """Return current in-process clone scan state."""
    return SCAN_STATE

@router.get("/results")
def get_results(current_user: dict = Depends(require_dashboard_feature("security", "can_feature_security_clone_detection"))):
    """Return the latest clone detection results."""
    with get_db() as conn:
        rows = conn.execute("""
            SELECT id, domain, risk_score, text_match, image_match, logo_match,
                   domain_similarity, screenshot_similarity, structure_similarity,
                   status, details, scanned_at
            FROM clone_detection_results
            WHERE """ + ACTIONABLE_CLONE_SQL + """
            ORDER BY risk_score DESC, scanned_at DESC
        """).fetchall()
        return [dict(r) for r in rows]

@router.get("/status")
def get_status(current_user: dict = Depends(require_dashboard_feature("security", "can_feature_security_clone_detection"))):
    """Return scan status and summary."""
    with get_db() as conn:
        row = conn.execute("""
            SELECT SUM(CASE WHEN """ + ACTIONABLE_CLONE_SQL + """ THEN 1 ELSE 0 END) as total,
                   SUM(CASE WHEN status = 'Likely Clone' AND (
                        COALESCE(domain_similarity, 0) >= 50
                        OR COALESCE(image_match, 0) >= 40
                        OR COALESCE(logo_match, 0) >= 40
                        OR COALESCE(screenshot_similarity, 0) >= 40
                        OR COALESCE(structure_similarity, 0) >= 40
                   ) THEN 1 ELSE 0 END) as high_risk,
                   SUM(CASE WHEN status = 'Suspicious' AND (
                        COALESCE(domain_similarity, 0) >= 50
                        OR COALESCE(image_match, 0) >= 40
                        OR COALESCE(logo_match, 0) >= 40
                        OR COALESCE(screenshot_similarity, 0) >= 40
                        OR COALESCE(structure_similarity, 0) >= 40
                   ) THEN 1 ELSE 0 END) as medium_risk,
                   SUM(CASE WHEN status = 'Low Risk' THEN 1 ELSE 0 END) as low_risk,
                   MAX(scanned_at) as last_scan
            FROM clone_detection_results
        """).fetchone()
        return dict(row) if row else {"total": 0, "high_risk": 0, "medium_risk": 0, "low_risk": 0, "last_scan": None}

@router.get("/alerts")
def get_alerts(current_user: dict = Depends(require_dashboard_feature("security", "can_feature_security_clone_detection"))):
    """Return unacknowledged clone alerts."""
    with get_db() as conn:
        rows = conn.execute("""
            SELECT id, type, domain, message, risk_score, acknowledged, created_at
            FROM clone_alerts
            WHERE acknowledged = 0
            ORDER BY created_at DESC
        """).fetchall()
        return [dict(r) for r in rows]

@router.post("/alerts/{alert_id}/acknowledge")
def acknowledge_alert(alert_id: int, current_user: dict = Depends(get_current_user)):
    """Mark an alert as acknowledged."""
    with get_db(write=True) as conn:
        conn.execute("UPDATE clone_alerts SET acknowledged = 1 WHERE id = ?", (alert_id,))
    return {"status": "ok"}
