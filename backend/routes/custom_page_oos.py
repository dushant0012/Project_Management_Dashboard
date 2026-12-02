"""API surface for the Out of Stock custom-page template."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from auth import require_section
from database import get_db
from services.custom_page_oos import get_oos_note, save_oos_note, style_details


router = APIRouter(prefix="/api/custom-page-oos", tags=["custom_page_oos"])


class OosNoteRequest(BaseModel):
    note: str = Field(default="", max_length=20000)


def _oos_page(page_id: str) -> None:
    with get_db() as conn:
        columns = {str(row[1]) for row in conn.execute("PRAGMA table_info(custom_pages)").fetchall()}
        source_select = "data_source_id" if "data_source_id" in columns else "template_type AS data_source_id"
        page = conn.execute(
            f"SELECT template_type, {source_select} FROM custom_pages WHERE id=?",
            (page_id,),
        ).fetchone()
    if not page:
        raise HTTPException(status_code=404, detail="Custom page not found")
    source_id = str(page["data_source_id"] or page["template_type"] or "")
    if source_id != "oos" and str(page["template_type"] or "") != "oos":
        raise HTTPException(status_code=400, detail="This endpoint is available only for Out of Stock custom pages")


@router.get("/{page_id}/styles/{style:path}")
def get_oos_style(
    page_id: str,
    style: str,
    current_user: dict = Depends(require_section("custom_pages")),
):
    _oos_page(page_id)
    payload = {**style_details(style)}  # copy: the details dict is shared cache
    payload["note"] = get_oos_note(page_id, style)
    return payload


@router.put("/{page_id}/styles/{style:path}/note")
def update_oos_note(
    page_id: str,
    style: str,
    payload: OosNoteRequest,
    current_user: dict = Depends(require_section("custom_pages", need_edit=True)),
):
    _oos_page(page_id)
    user_id = int(current_user["id"]) if current_user.get("id") else None
    return save_oos_note(page_id, style, payload.note, user_id)
