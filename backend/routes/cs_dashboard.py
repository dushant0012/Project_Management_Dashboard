"""
Customer Service Dashboard — daily/weekly metrics API.

Serves the CEO's customer-service tracker (Mon→Sun + weekly total for every
CS responsibility).  Data-type rows are computed live from already-synced
tables (Freshdesk, Shopify refunds, Redo returns, ShipStation OOS); checkbox
rows are stored per (metric, day); one row is intentionally blank.

Access reuses the existing "tdo_sop" section, so anyone who can already see the
TDO SOP page can see this dashboard, and anyone with edit access can tick the
manual checkboxes.  No new permission wiring required.
"""
import hashlib
import json
import threading
import time
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from typing import Optional

from auth import require_section
from routes.sop_sheet import _enforce_sop_feature

router = APIRouter(prefix="/api/cs-dashboard", tags=["CS Dashboard"])

# The week grid reads several sheets and databases. A saved copy is returned
# immediately — including to a browser that has never opened SOP — and rebuilt
# in the background. A checkbox save or an explicit refresh drops it.
_WEEK_CACHE_TTL = 120
_week_cache: dict[str, tuple[float, dict]] = {}
_week_refreshing: set[str] = set()
_week_inflight: dict[str, dict] = {}
_week_lock = threading.Lock()
_WEEK_DISK = Path(__file__).resolve().parent.parent / ".cache" / "cs_week"


def _week_key(week_start: Optional[str], department: Optional[str]) -> str:
    return f"{(week_start or '')[:10]}|{(department or '').strip().lower()}"


def _week_path(key: str) -> Path:
    return _WEEK_DISK / f"{hashlib.sha256(key.encode()).hexdigest()}.json"


def _read_week_disk(key: str) -> dict | None:
    try:
        payload = json.loads(_week_path(key).read_text(encoding="utf-8"))
    except Exception:
        return None
    return payload if isinstance(payload, dict) and isinstance(payload.get("metrics"), list) else None


def _write_week_disk(key: str, result: dict) -> None:
    try:
        path = _week_path(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(result), encoding="utf-8")
        tmp.replace(path)
    except Exception as exc:
        print(f"[cs_dashboard] Could not persist week cache: {exc}")


def _clear_week_cache() -> None:
    _week_cache.clear()
    try:
        for path in _WEEK_DISK.glob("*.json"):
            path.unlink(missing_ok=True)
    except Exception:
        pass


def _store_week(key: str, result: dict) -> dict:
    _week_cache[key] = (time.monotonic() + _WEEK_CACHE_TTL, result)
    _write_week_disk(key, result)
    return result


def _refresh_week(week_start: Optional[str], department: Optional[str], key: str) -> None:
    try:
        from services.cs_dashboard_service import get_week as build_week
        _store_week(key, build_week(week_start, department))
    except Exception as exc:
        print(f"[cs_dashboard] Background week refresh failed: {exc}")
    finally:
        _week_refreshing.discard(key)


def _cached_week(week_start: Optional[str], department: Optional[str], force: bool) -> dict:
    key = _week_key(week_start, department)
    now = time.monotonic()
    if not force:
        hit = _week_cache.get(key)
        if hit and now < hit[0]:
            return hit[1]
        disk = _read_week_disk(key)
        if disk is not None:
            _week_cache[key] = (now + _WEEK_CACHE_TTL, disk)
            if key not in _week_refreshing:
                _week_refreshing.add(key)
                threading.Thread(target=_refresh_week, args=(week_start, department, key), daemon=True).start()
            return disk
    with _week_lock:
        flight = _week_inflight.get(key)
        if flight is None:
            flight = {"event": threading.Event(), "result": None, "error": None}
            _week_inflight[key] = flight
            owner = True
        else:
            owner = False
    if not owner:
        flight["event"].wait(180)
        if flight["result"] is not None:
            return flight["result"]
        if flight["error"] is not None:
            raise flight["error"]
        raise RuntimeError("Customer Service week could not be built")
    try:
        from services.cs_dashboard_service import get_week as build_week
        result = _store_week(key, build_week(week_start, department))
        flight["result"] = result
        return result
    except Exception as exc:
        flight["error"] = exc
        raise
    finally:
        flight["event"].set()
        with _week_lock:
            if _week_inflight.get(key) is flight:
                _week_inflight.pop(key, None)


# ── GET: weekly grid ─────────────────────────────────────────────────────────
@router.get("/week")
def get_week(
    week_start: Optional[str] = Query(None, description="Any date in the target week (YYYY-MM-DD); snapped to Monday."),
    department: Optional[str] = Query(None),
    refresh: bool = Query(False),
    user: dict = Depends(require_section(["tdo_sop", "sop"])),
):
    _enforce_sop_feature(user, "dept_customer_service", "all_departments", independent_sections=("tdo_sop",))
    if refresh:
        _enforce_sop_feature(user, "refresh", independent_sections=("tdo_sop",))
    try:
        return _cached_week(week_start, department, refresh)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to build week: {e}")


# ── GET: department pills ────────────────────────────────────────────────────
@router.get("/departments")
def get_departments(user: dict = Depends(require_section(["tdo_sop", "sop"]))):
    _enforce_sop_feature(user, "dept_customer_service", "all_departments", independent_sections=("tdo_sop",))
    from services.cs_dashboard_service import list_departments
    return {"departments": list_departments()}


# ── GET: diagnostics (which sheet tabs are found / reading OK) ────────────────
@router.get("/diag")
def diag(
    week_start: Optional[str] = Query(None),
    user: dict = Depends(require_section(["tdo_sop", "sop"])),
):
    from services.cs_dashboard_service import diagnose
    try:
        return diagnose(week_start)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"diag failed: {e}")


# ── GET: the actual tickets behind a FreshDesk day number (click-to-verify) ──
@router.get("/tickets")
def freshdesk_tickets(
    day: str = Query(..., description="YYYY-MM-DD"),
    user: dict = Depends(require_section(["tdo_sop", "sop"])),
):
    _enforce_sop_feature(user, "detail_tickets", independent_sections=("tdo_sop",))
    from services.cs_dashboard_service import freshdesk_day_tickets
    try:
        return freshdesk_day_tickets(day)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"tickets failed: {e}")


# ── PUT: toggle a manual checkbox ────────────────────────────────────────────
class CheckboxUpdate(BaseModel):
    metric_key: str
    day: str          # YYYY-MM-DD
    checked: bool


@router.put("/checkbox")
def update_checkbox(
    data: CheckboxUpdate,
    user: dict = Depends(require_section(["tdo_sop", "sop"], need_edit=True)),
):
    _enforce_sop_feature(user, "edit_rows", independent_sections=("tdo_sop",), need_edit=True)
    from services.cs_dashboard_service import set_checkbox
    try:
        saved = set_checkbox(data.metric_key, data.day, data.checked, user.get("email"))
        _clear_week_cache()
        return saved
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Checkbox update failed: {e}")
