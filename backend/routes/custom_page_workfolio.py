"""Review API for Workfolio custom pages."""
from __future__ import annotations

import json
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, model_validator

import authz
from auth import check_section_access, get_current_user
from database import get_db, get_user_db
from services.dashboard_features import enforce_dashboard_feature
from services import custom_page_workfolio_review as reviews
from services import workfolio_api, workfolio_screenshots
from services.custom_page_workfolio_source import fetch_workfolio_apps, fetch_workfolio_snapshot


router = APIRouter(prefix="/api/custom-pages/{page_id}/workfolio", tags=["custom_page_workfolio"],
                   dependencies=[Depends(authz.require_permission(authz.TOOLS_USE))])


class WorkfolioReviewRules(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool = False
    daily_idle_minutes: float | None = Field(default=None, gt=0, le=1440, allow_inf_nan=False)
    unproductive_minutes: float | None = Field(default=None, gt=0, le=1440, allow_inf_nan=False)
    unproductive_percent: float | None = Field(default=None, gt=0, le=100, allow_inf_nan=False)
    recurrence_days: int = Field(default=3, ge=2, le=92)

    @model_validator(mode="after")
    def enabled_has_threshold(self):
        if self.enabled and all(value is None for value in (self.daily_idle_minutes, self.unproductive_minutes, self.unproductive_percent)):
            raise ValueError("Configure at least one threshold before enabling review rules")
        return self


class WorkfolioReviewUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["flagged", "reviewed", "explained", "confirmed_issue", "follow_up_completed"]
    explanation: str = Field(default="", max_length=20000)
    assignee_id: int | None = Field(default=None, ge=1)
    next_action: str = Field(default="", max_length=2000)
    expected_updated_at: str | None = Field(..., max_length=64)
    start_date: str
    end_date: str


class WorkfolioMonitoringUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool


def _can_manage(user: dict) -> bool:
    return str(user.get("role") or "").lower() in {"admin", "manager"} and all(
        check_section_access(user, section, need_edit=True) for section in ("custom_pages", "productivity")
    )


def _page_access(page_id: str, user: dict, need_edit: bool = False) -> dict:
    if not all(check_section_access(user, section) for section in ("custom_pages", "productivity")):
        raise HTTPException(status_code=403, detail="Custom page and Workfolio access required")
    enforce_dashboard_feature(user, "productivity", "can_feature_productivity_overview", require_dashboard_enabled=False)
    with get_db() as conn:
        columns = {column[1] for column in conn.execute("PRAGMA table_info(custom_pages)").fetchall()}
        creator_column = "created_by" if "created_by" in columns else "NULL AS created_by"
        row = conn.execute(f"SELECT template_type,data_source_id,workspace_config,{creator_column} FROM custom_pages WHERE id=?", (page_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Custom page not found")
    data_source_id = str(row["data_source_id"] or row["template_type"] or "").strip().lower()
    if data_source_id != "workfolio":
        raise HTTPException(status_code=400, detail="This endpoint requires the Workfolio data source")
    try:
        config = json.loads(row["workspace_config"] or "{}")
    except (TypeError, ValueError):
        config = {}
    config = config if isinstance(config, dict) else {}
    raw_audience = config.get("reach_out_user_ids")
    audience = {int(value) for value in raw_audience if str(value).isdigit() and int(value) > 0} if isinstance(raw_audience, list) else set()
    if audience and user.get("role") != "admin" and int(user["id"]) not in audience and user["id"] != row["created_by"]:
        raise HTTPException(status_code=403, detail="This custom page is restricted to its selected users")
    if need_edit and not _can_manage(user):
        raise HTTPException(status_code=403, detail="A manager with Custom Pages and Workfolio edit access is required")
    return {"audience": audience, "created_by": row["created_by"]}


def _owners(page: dict) -> list[dict]:
    with get_user_db() as conn:
        rows = conn.execute("""SELECT id,name,email,role FROM users_data WHERE COALESCE(is_active,1)=1
            AND role IN ('admin','manager') ORDER BY name COLLATE NOCASE,id""").fetchall()
    audience = page["audience"]
    return [{key: row[key] for key in ("id", "name", "email")} for row in rows
            if not audience or row["role"] == "admin" or row["id"] in audience or row["id"] == page["created_by"]]


def _range(start_date: str, end_date: str):
    try:
        return reviews.parse_range(start_date, end_date)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _capture_access(page_id: str, user: dict, need_edit: bool = False) -> None:
    _page_access(page_id, user, need_edit=need_edit)
    if user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Admin access required for Workfolio screenshots")
    enforce_dashboard_feature(user, "productivity", "can_feature_productivity_screenshots", require_dashboard_enabled=False)


def _monitoring(user: dict) -> dict:
    result = {"available": False, "enabled": None, "activated_at": None, "last_poll_at": None,
              "last_completed_at": None, "pending_count": None, "failed_count": None, "last_error": None,
              "scope": "global", "can_manage": _can_manage(user),
              "limitation": "Viktor screenshot monitoring is shared across the Workfolio account, not owned by this custom page."}
    try:
        state = workfolio_screenshots.get_monitoring_state()
        with get_db() as conn:
            row = conn.execute("""SELECT
                MAX(CASE WHEN status='done' THEN NULLIF(analyzed_at,'') END) AS last_completed_at,
                COUNT(CASE WHEN status='pending' THEN 1 END) AS pending_count,
                COUNT(CASE WHEN status='failed' THEN 1 END) AS failed_count
                FROM workfolio_screenshot_verdicts""").fetchone()
        return {**result, **state, **dict(row), "available": True,
                "last_error": "Some screenshot analyses failed; their recorded measurements are unchanged." if row["failed_count"] else None}
    except Exception:
        return {**result, "limitation": "Viktor screenshot monitoring status could not be verified. No settings were changed."}


@router.get("/monitoring")
def get_workfolio_monitoring(page_id: str, user: dict = Depends(get_current_user)):
    _capture_access(page_id, user)
    return _monitoring(user)


@router.put("/monitoring")
def update_workfolio_monitoring(page_id: str, payload: WorkfolioMonitoringUpdate, user: dict = Depends(get_current_user)):
    _capture_access(page_id, user, need_edit=True)
    try:
        workfolio_screenshots.set_monitoring_enabled(payload.enabled)
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Viktor screenshot monitoring could not be updated. Refresh its status before retrying.") from exc
    return _monitoring(user)


@router.get("/capture-analysis")
def get_workfolio_capture_analysis(page_id: str, email: str, date: str, user: dict = Depends(get_current_user)):
    _capture_access(page_id, user)
    try:
        target = workfolio_api._one_email(email)
        day = workfolio_api.parse_single_date(date)
    except workfolio_api.WorkfolioDateError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    try:
        workfolio_screenshots.ensure_schema()
        with get_db() as conn:
            rows = conn.execute("""SELECT id,NULLIF(file_hash,'') AS capture_key,captured_at,app,status,analyzed_at,classification,reason
                FROM workfolio_screenshot_verdicts WHERE employee_email=? AND capture_day=?
                ORDER BY captured_at DESC,id DESC""", (target, day.isoformat())).fetchall()
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Saved screenshot analysis could not be verified. Please retry.") from exc
    return {"email": target, "date": day.isoformat(), "results": [
        {**dict(row), "analyzed_at": row["analyzed_at"] or None,
         "classification": row["classification"] if row["status"] == "done" else None,
         "reason": row["reason"] if row["status"] == "done" else None} for row in rows], "monitoring": _monitoring(user)}


@router.get("/screenshots")
def get_workfolio_screenshots(page_id: str, email: str, date: str, offset: int = Query(0, ge=0),
                             limit: int = Query(24, ge=1, le=48), force_refresh: bool = False,
                             user: dict = Depends(get_current_user)):
    _capture_access(page_id, user)
    try:
        target = workfolio_api._one_email(email)
        day = workfolio_api.parse_single_date(date)
    except workfolio_api.WorkfolioDateError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    try:
        result = workfolio_api.fetch_screenshot_page(target, day, offset=offset, limit=limit,
                                                     force_refresh=force_refresh, raise_transient=True)
    except workfolio_api.WorkfolioApiError as exc:
        raise HTTPException(status_code=503, detail="Screenshot source is temporarily busy. Retry shortly.",
                            headers={"Retry-After": str(max(3, workfolio_api.retry_after_seconds()))}) from exc
    captures = []
    skipped = 0
    for shot in result.get("screenshots") or []:
        if str(shot.get("email") or "").strip().lower() != target:
            skipped += 1
            continue
        captured = workfolio_screenshots._timestamp(shot.get("captured_at"))
        image_url = shot.get("image_url")
        capture_key = workfolio_screenshots._capture_key(target, captured.isoformat(), image_url) if captured and image_url else None
        captures.append({**shot, "capture_key": capture_key})
    limitation = result.get("limitation")
    if skipped:
        limitation = " ".join(filter(None, [limitation, "Some returned captures belonged to another employee and were omitted."]))
    return {**result, "screenshots": captures, "limitation": limitation}


@router.get("/productivity")
def get_workfolio_productivity(page_id: str, start_date: str, end_date: str, force_refresh: bool = False,
                              user: dict = Depends(get_current_user)):
    _page_access(page_id, user)
    if force_refresh:
        enforce_dashboard_feature(user, "productivity", "can_feature_productivity_refresh", require_dashboard_enabled=False)
    start, end = _range(start_date, end_date)
    return fetch_workfolio_snapshot(start, end, force_refresh=force_refresh)


@router.get("/apps")
def get_workfolio_apps(page_id: str, email: str, start_date: str, end_date: str, force_refresh: bool = False,
                       include_records: bool = False, resumable: bool = False,
                       continuation: str | None = Query(None, min_length=32, max_length=32, pattern="^[a-f0-9]+$"),
                       user: dict = Depends(get_current_user)):
    _page_access(page_id, user)
    if force_refresh:
        enforce_dashboard_feature(user, "productivity", "can_feature_productivity_refresh", require_dashboard_enabled=False)
    start, end = _range(start_date, end_date)
    return fetch_workfolio_apps(start, end, email, force_refresh=force_refresh, include_records=include_records,
                                resumable=resumable, continuation=continuation)


@router.get("/reviews")
def get_workfolio_reviews(page_id: str, start_date: str, end_date: str, user: dict = Depends(get_current_user)):
    page = _page_access(page_id, user)
    start, end = _range(start_date, end_date)
    try:
        result = reviews.reviews_for_range(page_id, start, end, user)
    except Exception as exc:
        # Source errors must not look like an empty, healthy review queue.
        if isinstance(exc, HTTPException):
            raise
        raise HTTPException(status_code=502, detail="Workfolio review data could not be loaded. Please retry.") from exc
    return {**result, "can_manage": _can_manage(user), "owners": _owners(page)}


@router.get("/review-summary")
def get_workfolio_review_summary(page_id: str, start_date: str, end_date: str, user: dict = Depends(get_current_user)):
    _page_access(page_id, user)
    start, end = _range(start_date, end_date)
    return reviews.review_summary_for_range(page_id, start, end, user)


@router.put("/rules")
def update_workfolio_review_rules(page_id: str, payload: WorkfolioReviewRules, user: dict = Depends(get_current_user)):
    _page_access(page_id, user, need_edit=True)
    return reviews.save_rules(page_id, payload.model_dump(), user)


@router.put("/reviews/{flag_key}")
def update_workfolio_review(page_id: str, flag_key: str, payload: WorkfolioReviewUpdate, user: dict = Depends(get_current_user)):
    page = _page_access(page_id, user, need_edit=True)
    _range(payload.start_date, payload.end_date)
    try:
        return reviews.save_review(page_id, flag_key, payload.model_dump(), user, {int(owner["id"]) for owner in _owners(page)})
    except reviews.ReviewConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
