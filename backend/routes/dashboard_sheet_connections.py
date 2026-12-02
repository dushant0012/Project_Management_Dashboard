from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from auth import get_current_user
from dashboard_section_registry import can_manage_sheet_connections, can_view_dashboard, dashboard_section
from services.dashboard_sheet_connections import delete_connection, discover, list_connections, load_default_connection_tabs, save_connection

router = APIRouter(prefix="/api/dashboard-sheet-connections", tags=["Dashboard Sheet Connections"])


class DiscoveryRequest(BaseModel):
    sheet_url: str = Field(..., min_length=1, max_length=1000)


class TabConfig(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    label: str = Field(default="", max_length=200)
    enabled: bool = True
    show_as_tab: bool = True


class ConnectionRequest(BaseModel):
    connection_id: str = Field(default="", max_length=80)
    name: str = Field(default="Google Sheet", min_length=1, max_length=100)
    sheet_url: str = Field(..., min_length=1, max_length=1000)
    tabs: list[TabConfig] = Field(default_factory=list, max_length=250)


def _registration(dashboard_id: str):
    registration = dashboard_section(dashboard_id)
    if not registration or not registration.scoped_sheet_connections:
        raise HTTPException(status_code=404, detail="Dashboard Sheet connections are not supported")
    return registration


def _can_manage(dashboard_id: str, user: dict) -> bool:
    return can_manage_sheet_connections(user, _registration(dashboard_id))


@router.get("/{dashboard_id}")
def get_connections(dashboard_id: str, user: dict = Depends(get_current_user)):
    registration = _registration(dashboard_id)
    if not can_view_dashboard(user, registration):
        raise HTTPException(status_code=403, detail="Dashboard access is required")
    return {"connections": list_connections(dashboard_id), "can_manage": _can_manage(dashboard_id, user)}


@router.get("/{dashboard_id}/data")
def get_connection_data(dashboard_id: str, user: dict = Depends(get_current_user)):
    registration = _registration(dashboard_id)
    if not can_view_dashboard(user, registration):
        raise HTTPException(status_code=403, detail="Dashboard access is required")
    try:
        return load_default_connection_tabs(dashboard_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Unable to load the selected Google Sheet worksheets.") from exc


@router.post("/{dashboard_id}/discover")
def discover_connection(dashboard_id: str, payload: DiscoveryRequest, user: dict = Depends(get_current_user)):
    if not _can_manage(dashboard_id, user):
        raise HTTPException(status_code=403, detail="Dashboard access is required")
    try:
        return discover(payload.sheet_url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Unable to read that Google Sheet. Confirm its sharing permissions.") from exc


@router.put("/{dashboard_id}")
def put_connection(dashboard_id: str, payload: ConnectionRequest, user: dict = Depends(get_current_user)):
    if not _can_manage(dashboard_id, user):
        raise HTTPException(status_code=403, detail="Dashboard access is required")
    try:
        found = discover(payload.sheet_url)
        discovered_titles = {item["title"] for item in found["tabs"]}
        selected = [item.model_dump() for item in payload.tabs if item.title in discovered_titles]
        saved = save_connection(dashboard_id, found["spreadsheet_id"], selected, user.get("id"), connection_id=payload.connection_id, name=payload.name)
        return {**saved, "connections": list_connections(dashboard_id), "can_manage": True, "discovered_tabs": found["tabs"]}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Unable to save that Google Sheet connection.") from exc


@router.delete("/{dashboard_id}/{connection_id}")
def remove_connection(dashboard_id: str, connection_id: str, user: dict = Depends(get_current_user)):
    if not _can_manage(dashboard_id, user):
        raise HTTPException(status_code=403, detail="Dashboard access is required")
    try:
        delete_connection(dashboard_id, connection_id)
        return {"ok": True, "connections": list_connections(dashboard_id)}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
