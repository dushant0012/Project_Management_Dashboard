"""Authenticated menu reads and admin-only availability management."""
from typing import Any, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt

from auth import get_current_user, require_admin
from services.dashboard_menu import change_dashboard, change_dashboard_tab, menu_snapshot


router = APIRouter(prefix="/dashboard-menu", tags=["dashboard-menu"])


class DashboardFeatureOut(BaseModel):
    key: str
    label: str
    kind: Literal["tab", "modal", "action"]
    access: Literal["view", "edit"]
    parent_key: str | None = None


class DashboardTabOut(BaseModel):
    key: str
    label: str
    locked: bool
    enabled: bool
    revision: int
    integration_detached: bool = False


class DashboardOut(BaseModel):
    id: str
    path: str
    label: str
    description: str
    group: str
    icon: str
    section: str | None
    access_sections: list[str]
    default_enabled: bool
    enabled: bool
    removed: bool
    locked: bool
    admin_only: bool
    navigation: bool
    component: str | None
    export_name: str
    props: dict[str, Any]
    redirect: str | None
    revision: int
    features: list[DashboardFeatureOut] = Field(default_factory=list)
    tabs: list[DashboardTabOut] = Field(default_factory=list)


class CapabilityOut(BaseModel):
    section: str
    label: str
    description: str
    group: str
    icon: str
    owner_sections: list[str]


class MenuSnapshotOut(BaseModel):
    dashboards: list[DashboardOut]
    capabilities: list[CapabilityOut]
    revision: int


class DashboardUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: StrictBool
    expected_revision: StrictInt = Field(ge=0)


@router.get("", response_model=MenuSnapshotOut)
def get_dashboard_menu(user: dict = Depends(get_current_user)):
    return menu_snapshot()


@router.patch("/{dashboard_id}", response_model=MenuSnapshotOut)
def update_dashboard_menu(dashboard_id: str, data: DashboardUpdate, admin: dict = Depends(require_admin)):
    return change_dashboard(dashboard_id, data.expected_revision, admin, enabled=data.enabled)


@router.patch("/{dashboard_id}/tabs/{tab_key}", response_model=MenuSnapshotOut)
def update_dashboard_tab(dashboard_id: str, tab_key: str, data: DashboardUpdate, admin: dict = Depends(require_admin)):
    return change_dashboard_tab(dashboard_id, tab_key, data.expected_revision, admin, enabled=data.enabled)
