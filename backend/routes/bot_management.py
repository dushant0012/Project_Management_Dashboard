from datetime import date
from fastapi import APIRouter, Depends, HTTPException, Query
from typing import Literal, Optional
from auth import require_admin
from services import bot_management as service

router = APIRouter(prefix="/api/bot-management", tags=["Bot Management"], dependencies=[Depends(require_admin)])


def read(operation):
    try:
        return operation()
    except PermissionError as exc:
        raise HTTPException(403, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(503, "Could not load Google Sheet data. Check sharing permissions and retry.") from exc


@router.get("")
def get_activity(refresh: bool = False):
    return read(lambda: service.activity(force_refresh=refresh))


@router.get("/reports/{report_id}")
def get_tabs(report_id: str):
    return read(lambda: {"tabs": [{"id": s["sheetId"], "title": s["title"]} for s in service.authorized_report(report_id)]})


@router.get("/reports/{report_id}/{gid}")
def get_rows(
    report_id: str, gid: int, offset: int = Query(0, ge=0), limit: int = Query(100, ge=1, le=200),
    refresh: bool = False, period: Optional[Literal["7d", "30d", "60d", "90d", "12m"]] = None,
    start: Optional[date] = None, end: Optional[date] = None,
):
    return read(lambda: service.report_rows(
        report_id, gid, offset, limit, force_refresh=refresh, period=period, start_date=start, end_date=end,
    ))
