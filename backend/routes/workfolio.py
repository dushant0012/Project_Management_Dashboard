from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from auth import require_admin, require_section
import authz
from services.dashboard_features import enforce_dashboard_feature
from services.workfolio_api import (
    WorkfolioAccessError,
    WorkfolioDateError,
    api_configured,
    build_employee_apps,
    fetch_screenshot_page,
    list_directory,
    parse_single_date,
    resolve_date_range,
    resolve_screenshot_email,
)
from services.workfolio_screenshots import (
    get_monitoring_state,
    get_unproductive_image,
    list_screenshot_verdicts,
    list_unproductive_screenshots,
    set_monitoring_enabled,
)
from services.workfolio_productivity_rules import (
    create_rule,
    delete_rule,
    list_rules,
    update_rule,
)
from services.workfolio_service import fetch_workfolio_productivity

router = APIRouter(prefix="/api/workfolio", tags=["workfolio"], dependencies=[Depends(authz.require_permission(authz.TOOLS_USE))])


class ProductivityRuleCreate(BaseModel):
    employee_email: str = Field(default="", max_length=320)
    classification: Literal["productive", "unproductive"]
    match_type: Literal["domain", "app", "keyword"]
    value: str = Field(min_length=1, max_length=160)


class ProductivityRuleUpdate(BaseModel):
    classification: Literal["productive", "unproductive"] | None = None
    enabled: bool | None = None


class ScreenshotMonitoringUpdate(BaseModel):
    enabled: bool


def _require_productivity_data(
    force_refresh: bool = False,
    user: dict = Depends(require_section("productivity")),
):
    # Overview and Sheet Info both consume this response; neither requires
    # permission to open the other. Their catalog parent retains the main tab.
    for key in ("can_feature_productivity_overview", "can_feature_productivity_sheet_info"):
        try:
            enforce_dashboard_feature(user, "productivity", key)
            break
        except HTTPException as exc:
            if exc.status_code != 403:
                raise
    else:
        raise HTTPException(status_code=403, detail="Productivity data access required")
    if force_refresh:
        enforce_dashboard_feature(user, "productivity", "can_feature_productivity_refresh")
    return user


def _require_screenshots(user: dict = Depends(require_admin)):
    enforce_dashboard_feature(user, "productivity", "can_feature_productivity_screenshots")
    return user


def _metadata(data: dict) -> dict:
    return {
        "title": data.get("title"),
        "period": data.get("period"),
        "employee_count": len(data.get("employees") or {}),
        "dates": [],
        "employees": {},
        "source": data.get("source"),
        "fallback_reason": data.get("fallback_reason"),
        "requested_start": data.get("requested_start"),
        "requested_end": data.get("requested_end"),
        "date_filter_applied": data.get("date_filter_applied"),
        "apps_status": data.get("apps_status"),
        "apps_notice": data.get("apps_notice"),
        "scoped_to_self": data.get("scoped_to_self"),
        "scope_notice": data.get("scope_notice"),
    }


@router.get("/productivity")
def get_workfolio_productivity(
    force_refresh: bool = False,
    start_date: str | None = None,
    end_date: str | None = None,
    user: dict = Depends(_require_productivity_data),
):
    try:
        enforce_dashboard_feature(user, "productivity", "can_feature_productivity_overview")
        can_view_overview = True
    except HTTPException as exc:
        if exc.status_code != 403:
            raise
        can_view_overview = False
    try:
        data = fetch_workfolio_productivity(
            force_refresh=force_refresh,
            start_date=start_date,
            end_date=end_date,
            viewer=user,
        )
    except WorkfolioDateError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if can_view_overview:
        return data
    # Sheet Info only displays source metadata and the header's employee count.
    # Do not expose the Overview's employee records through that alternate read.
    return _metadata(data)


@router.get("/apps")
def get_workfolio_apps(
    email: str,
    start_date: str,
    end_date: str,
    force_refresh: bool = False,
    user: dict = Depends(_require_productivity_data),
):
    enforce_dashboard_feature(user, "productivity", "can_feature_productivity_overview")
    if force_refresh:
        enforce_dashboard_feature(user, "productivity", "can_feature_productivity_refresh")
    try:
        start, end = resolve_date_range(start_date, end_date)
        target = email.strip().lower()
    except WorkfolioDateError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not api_configured():
        return {"email": target, "appDays": {}, "weeklyApps": [], "apps_status": "sheet", "apps_notice": None}
    try:
        return build_employee_apps(start, end, target, force_refresh=force_refresh)
    except WorkfolioDateError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/directory")
def get_workfolio_directory(user: dict = Depends(_require_screenshots)):
    return list_directory(user)


@router.get("/screenshots")
def get_workfolio_screenshots(
    date: str = Query(..., description="Calendar day, YYYY-MM-DD"),
    email: str | None = None,
    offset: int = Query(0, ge=0),
    limit: int = Query(24, ge=1, le=48),
    user: dict = Depends(_require_screenshots),
):
    try:
        target = resolve_screenshot_email(user, email)
        day = parse_single_date(date)
    except WorkfolioDateError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except WorkfolioAccessError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    return fetch_screenshot_page(target, day, offset=offset, limit=limit)


@router.get("/screenshot-verdicts")
def get_workfolio_screenshot_verdicts(
    hour: str | None = None,
    user: dict = Depends(_require_screenshots),
):
    try:
        return list_screenshot_verdicts(hour)
    except ValueError:
        raise HTTPException(status_code=400, detail="hour must be an ISO timestamp") from None


@router.get("/productivity-rules")
def get_productivity_rules(
    email: str | None = None,
    _user: dict = Depends(_require_screenshots),
):
    try:
        return {"email": (email or "").strip().lower(), "rules": list_rules(email)}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/screenshot-monitoring")
def get_screenshot_monitoring(_user: dict = Depends(_require_screenshots)):
    return get_monitoring_state()


@router.put("/screenshot-monitoring")
def update_screenshot_monitoring(
    payload: ScreenshotMonitoringUpdate,
    _user: dict = Depends(_require_screenshots),
):
    return set_monitoring_enabled(payload.enabled)


@router.post("/productivity-rules", status_code=201)
def add_productivity_rule(
    payload: ProductivityRuleCreate,
    user: dict = Depends(_require_screenshots),
):
    try:
        return create_rule(
            employee_email=payload.employee_email,
            classification=payload.classification,
            match_type=payload.match_type,
            value=payload.value,
            created_by=str(user.get("email") or user.get("id") or ""),
        )
    except ValueError as exc:
        status = 409 if "already exists" in str(exc) else 400
        raise HTTPException(status_code=status, detail=str(exc)) from exc


@router.patch("/productivity-rules/{rule_id}")
def edit_productivity_rule(
    rule_id: int,
    payload: ProductivityRuleUpdate,
    _user: dict = Depends(_require_screenshots),
):
    if payload.classification is None and payload.enabled is None:
        raise HTTPException(status_code=400, detail="No rule changes supplied")
    try:
        return update_rule(rule_id, classification=payload.classification, enabled=payload.enabled)
    except KeyError:
        raise HTTPException(status_code=404, detail="Productivity rule not found") from None
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/productivity-rules/{rule_id}")
def remove_productivity_rule(
    rule_id: int,
    _user: dict = Depends(_require_screenshots),
):
    try:
        delete_rule(rule_id)
    except KeyError:
        raise HTTPException(status_code=404, detail="Productivity rule not found") from None
    return {"deleted": True}


@router.get("/unproductive")
def get_workfolio_unproductive(
    date: str = Query(..., description="Calendar day, YYYY-MM-DD"),
    email: str = Query(...),
    user: dict = Depends(_require_screenshots),
):
    try:
        target = resolve_screenshot_email(user, email)
        day = parse_single_date(date)
    except WorkfolioDateError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except WorkfolioAccessError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    return list_unproductive_screenshots(target, day.isoformat())


@router.get("/unproductive/{verdict_id}/image")
def get_workfolio_unproductive_image(
    verdict_id: int,
    user: dict = Depends(_require_screenshots),
):
    try:
        path, media_type = get_unproductive_image(verdict_id)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Unproductive screenshot not found") from None
    return FileResponse(
        str(path),
        media_type=media_type,
        headers={"Cache-Control": "private, no-store", "Content-Disposition": "inline"},
    )
