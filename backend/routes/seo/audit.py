"""
SEO Audit routes — trigger audits, view results, and check status.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, BackgroundTasks

from auth import require_section

router = APIRouter(prefix="/api/seo/audit", tags=["seo-audit"])


def _get_service():
    from services.seo.seo_audit_service import (
        cancel_ai_issues,
        cancel_run,
        generate_ai_issues,
        get_audit_issues,
        get_audit_pages,
        get_audit_runs,
        get_audit_summary,
        run_audit,
    )
    return {
        "run_audit": run_audit,
        "get_runs": get_audit_runs,
        "get_summary": get_audit_summary,
        "get_issues": get_audit_issues,
        "get_pages": get_audit_pages,
        "generate_ai_issues": generate_ai_issues,
        "cancel_ai_issues": cancel_ai_issues,
        "cancel_run": cancel_run,
    }


def _run_audit_background(store: str, days: int, limit: int | None, force: bool, run_id: int):
    svc = _get_service()
    svc["run_audit"](store=store, days=days, limit=limit, force=force, run_id=run_id)


def _run_ai_issues_background(run_id: int, limit: int):
    svc = _get_service()
    svc["generate_ai_issues"](run_id=run_id, limit=limit)


@router.post("/run")
def trigger_audit(
    background_tasks: BackgroundTasks,
    store: str = Query("tdo", description="Store code: tdo, wdo, kos, im"),
    days: int = Query(7, description="Lookback window in days for first run sitemap scanning"),
    limit: int = Query(100, ge=1, le=5000, description="Max pages to crawl per run to prevent server overload"),
    force: bool = Query(False, description="Clear cache to force a fresh sitemap crawl"),
    user: dict = Depends(require_section("analytics")),
):
    """Start a new SEO audit run. URLs come from sitemap.xml; only new/changed URLs are crawled."""
    from database import get_db
    from datetime import datetime

    # Check if there is already an active run in the DB to avoid starting one
    with get_db(write=True) as conn:
        active = conn.execute(
            "SELECT id, started_at FROM seo_audit_runs WHERE status='running' AND store=?",
            (store,),
        ).fetchone()
        if active:
            # Auto-cleanup if it has been running for more than 1 hour (3600 seconds)
            should_block = True
            try:
                started_str = active["started_at"]
                try:
                    started_dt = datetime.fromisoformat(started_str)
                except Exception:
                    started_dt = datetime.strptime(started_str, "%Y-%m-%d %H:%M:%S")
                duration = (datetime.now() - started_dt).total_seconds()
                if duration > 3600:
                    should_block = False
            except Exception:
                pass
            
            if should_block:
                raise HTTPException(
                    status_code=400,
                    detail=f"An audit run is already in progress (Run #{active['id']}). Please wait for it to complete."
                )
            else:
                conn.execute(
                    "UPDATE seo_audit_runs SET status='failed', error_log='Run timed out or got stuck', completed_at=datetime('now') WHERE id=?",
                    (active["id"],)
                )

    # Insert the running row first so the user gets the run_id immediately
    with get_db(write=True) as conn:
        cur = conn.execute(
            "INSERT INTO seo_audit_runs (store, status, total_urls, started_at) VALUES (?, 'running', ?, datetime('now'))",
            (store, limit or 0),
        )
        run_id = cur.lastrowid
        
    # Start the audit task in the background
    background_tasks.add_task(
        _run_audit_background,
        store=store,
        days=days,
        limit=limit,
        force=force,
        run_id=run_id
    )
    
    return {"run_id": run_id, "status": "running", "message": "Audit started in the background."}


@router.post("/ai-issues/{run_id}")
def trigger_ai_issues(
    background_tasks: BackgroundTasks,
    run_id: int,
    limit: int = Query(100, ge=1, le=5000, description="Max pages to analyze"),
    user: dict = Depends(require_section("analytics")),
):
    """Run AI analysis on already-crawled page data to generate SEO issues (no recrawl needed)."""
    from database import get_db
    from services.seo.seo_audit_service import get_audit_runs

    run = get_audit_runs(limit=9999)
    run = next((r for r in run if r["id"] == run_id), None)
    if not run:
        raise HTTPException(status_code=404, detail=f"Run #{run_id} not found")

    background_tasks.add_task(
        _run_ai_issues_background,
        run_id=run_id,
        limit=limit,
    )
    return {"run_id": run_id, "status": "processing", "message": "AI issue generation started in the background."}


@router.post("/ai-issues/{run_id}/cancel")
def cancel_ai_issues_endpoint(
    run_id: int,
    user: dict = Depends(require_section("analytics")),
):
    """Cancel a running AI issue generation for a run."""
    svc = _get_service()
    svc["cancel_ai_issues"](run_id)
    return {"run_id": run_id, "status": "cancelled", "message": "AI issue generation cancelled."}


@router.post("/run/{run_id}/cancel")
def cancel_audit_run_endpoint(
    run_id: int,
    user: dict = Depends(require_section("analytics")),
):
    """Cancel a running audit."""
    svc = _get_service()
    svc["cancel_run"](run_id)
    return {"run_id": run_id, "status": "cancelled", "message": "Audit run cancelled."}


@router.get("/runs")
def list_audit_runs(
    limit: int = Query(20, le=100),
    user: dict = Depends(require_section("analytics")),
):
    """List previous audit runs."""
    svc = _get_service()
    return {"runs": svc["get_runs"](limit=limit)}


@router.get("/summary/{run_id}")
def audit_summary(
    run_id: int,
    user: dict = Depends(require_section("analytics")),
):
    """Get aggregated summary for an audit run (severity/type counts, readability)."""
    svc = _get_service()
    result = svc["get_summary"](run_id)
    if "error" in result:
        raise HTTPException(status_code=404, detail=result["error"])
    return result


@router.get("/issues/{run_id}")
def audit_issues(
    run_id: int,
    severity: str | None = Query(None, pattern="^(critical|warning|info)$"),
    issue_type: str | None = Query(None),
    user: dict = Depends(require_section("analytics")),
):
    """Get all issues for an audit run, optionally filtered."""
    svc = _get_service()
    return {"issues": svc["get_issues"](run_id, severity=severity, issue_type=issue_type)}


@router.get("/pages/{run_id}")
def audit_pages(
    run_id: int,
    user: dict = Depends(require_section("analytics")),
):
    """Get per-page crawl results for an audit run."""
    svc = _get_service()
    return {"pages": svc["get_pages"](run_id)}


@router.delete("/run/{run_id}")
def delete_audit_run_endpoint(
    run_id: int,
    user: dict = Depends(require_section("analytics")),
):
    """Delete an audit run and all its related issues and page results."""
    from services.seo.seo_audit_service import delete_audit_run
    try:
        delete_audit_run(run_id)
        return {"success": True, "message": f"Run #{run_id} deleted successfully."}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
