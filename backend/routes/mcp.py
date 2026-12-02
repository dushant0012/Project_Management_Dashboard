from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Header, HTTPException, Request
from fastapi.concurrency import run_in_threadpool

from config import settings
from services import assistant_tool_registry


router = APIRouter(prefix="/mcp", tags=["mcp"])

PROTOCOL_VERSION = "2025-06-18"


def _check_auth(authorization: str | None) -> None:
    token = (getattr(settings, "DASHBOARD_MCP_TOKEN", "") or "").strip()
    if not token:
        return
    expected = f"Bearer {token}"
    if authorization != expected:
        raise HTTPException(status_code=401, detail="Invalid MCP bearer token")


def _result(request_id: Any, result: dict[str, Any]) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": request_id, "result": result}


def _error(request_id: Any, code: int, message: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": message}}


def _handle_message(message: dict[str, Any]) -> dict[str, Any] | None:
    request_id = message.get("id")
    method = str(message.get("method") or "")
    params = message.get("params") if isinstance(message.get("params"), dict) else {}

    if not request_id and method.startswith("notifications/"):
        return None

    try:
        if method == "initialize":
            return _result(
                request_id,
                {
                    "protocolVersion": PROTOCOL_VERSION,
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "tdo-dashboard-mcp", "version": "1.0.0"},
                },
            )
        if method == "tools/list":
            return _result(request_id, {"tools": assistant_tool_registry.list_tools()})
        if method == "tools/call":
            name = str(params.get("name") or "")
            from services.live_api_mcp_tools import TOOL_NAMES as LIVE_API_TOOLS
            if name in LIVE_API_TOOLS and not (getattr(settings, "DASHBOARD_MCP_TOKEN", "") or "").strip():
                raise ValueError("Configure DASHBOARD_MCP_TOKEN before exposing live API tools over MCP")
            arguments = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
            from services import task_management_mcp_tools
            if name in task_management_mcp_tools.TOOL_NAMES:
                user = task_management_mcp_tools.resolve_principal()
                return _result(request_id, assistant_tool_registry.call_tool(name, arguments, task_user=user))
            return _result(request_id, assistant_tool_registry.call_tool(name, arguments))
        if method == "ping":
            return _result(request_id, {})
        return _error(request_id, -32601, f"Method not found: {method}")
    except ValueError as exc:
        return _error(request_id, -32602, str(exc))
    except Exception as exc:
        return _error(request_id, -32000, f"MCP tool failed: {exc}")


@router.get("")
def mcp_info(authorization: str | None = Header(default=None)):
    _check_auth(authorization)
    return {
        "ok": True,
        "transport": "streamable-http-jsonrpc",
        "protocolVersion": PROTOCOL_VERSION,
        "tools": [tool["name"] for tool in assistant_tool_registry.list_tools()],
    }


@router.post("")
async def mcp_endpoint(request: Request, authorization: str | None = Header(default=None)):
    _check_auth(authorization)
    payload = await request.json()
    if isinstance(payload, list):
        responses = [await run_in_threadpool(_handle_message, item) for item in payload if isinstance(item, dict)]
        return [item for item in responses if item is not None]
    if not isinstance(payload, dict):
        return _error(None, -32600, "Invalid JSON-RPC request")
    response = await run_in_threadpool(_handle_message, payload)
    return response or {}
