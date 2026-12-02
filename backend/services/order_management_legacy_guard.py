"""Keep dedicated Order pages out of unsafe generic custom-page endpoints.

Install this dependency on the legacy custom-pages router only. It is scoped
to Order pages; in particular it must not add login requirements to unrelated
token-authenticated webhook routes.
"""
from __future__ import annotations

from typing import Any

from fastapi import HTTPException, Request
from starlette.concurrency import run_in_threadpool

from auth import check_section_access, get_current_user
from database import get_db


_ORDER_ONLY_MESSAGE = "Use the dedicated Order workspace for this action. Generic custom-page endpoints cannot read or modify Order pages."


def _is_order_page(page_id: str) -> bool:
    with get_db() as conn:
        page = conn.execute("SELECT data_source_id,template_type FROM custom_pages WHERE id=?", (page_id,)).fetchone()
    return bool(page and str(page["data_source_id"] or page["template_type"] or "") == "order")


def _requests_order(payload: Any) -> bool:
    return isinstance(payload, dict) and str(payload.get("data_source_id") or payload.get("template_type") or "") == "order"


async def guard_legacy_order_page(request: Request) -> None:
    """Allow only authorized deletion/placement through the legacy router.

    Request.json() uses Starlette's cached body, so reading creation/update
    payloads here does not consume the downstream Pydantic request body.
    Database/auth calls run in the threadpool, not on the async event loop.
    """
    route_path = str(getattr(request.scope.get("route"), "path", "")).rstrip("/")
    method = request.method.upper()
    page_id = str(request.path_params.get("page_id") or "")
    is_page_root = route_path == "/api/custom-pages/{page_id}"
    is_create = route_path == "/api/custom-pages" and method == "POST"

    if is_create or (is_page_root and method == "PUT"):
        try:
            payload = await request.json()
        except (ValueError, UnicodeError):
            # Preserve the endpoint's normal malformed-body validation.
            payload = None
        if _requests_order(payload):
            await run_in_threadpool(get_current_user, request)
            raise HTTPException(status_code=409, detail=_ORDER_ONLY_MESSAGE)

    if not page_id or not await run_in_threadpool(_is_order_page, page_id):
        return

    user = await run_in_threadpool(get_current_user, request)
    allowed = (is_page_root and method == "DELETE") or (
        route_path == "/api/custom-pages/{page_id}/sidebar-placement" and method == "PATCH"
    )
    # The shared Products-style renderer uses only the safe snapshot projection,
    # workspace preferences and row-content configuration. Source writes remain
    # on the dedicated Order endpoints with optimistic concurrency checks.
    presentation = (
        (method == "GET" and route_path in {"/api/custom-pages/{page_id}/data", "/api/custom-pages/{page_id}/workspace", "/api/custom-pages/{page_id}/row-content"})
        or (method == "PUT" and route_path in {"/api/custom-pages/{page_id}/workspace", "/api/custom-pages/{page_id}/row-content"})
    )
    if presentation:
        if not await run_in_threadpool(check_section_access, user, "custom_pages", need_edit=method != "GET"):
            raise HTTPException(status_code=403, detail="Custom-page access is required")
        return
    if not allowed:
        raise HTTPException(status_code=409, detail=_ORDER_ONLY_MESSAGE)
    if not await run_in_threadpool(check_section_access, user, "custom_pages", need_edit=True):
        raise HTTPException(status_code=403, detail="Editing Order Management pages requires custom-page edit access")
