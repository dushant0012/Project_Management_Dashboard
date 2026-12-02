from __future__ import annotations

import json
import uuid
from typing import Any

import requests

from config import settings


def _mcp_url() -> str:
    return (getattr(settings, "DASHBOARD_MCP_URL", "") or "http://127.0.0.1:8000/mcp").rstrip("/")


def _headers() -> dict[str, str]:
    headers = {
        "Accept": "application/json, text/event-stream",
        "Content-Type": "application/json",
    }
    token = (getattr(settings, "DASHBOARD_MCP_TOKEN", "") or "").strip()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


def call_dashboard_mcp_tool(tool_name: str, arguments: dict[str, Any]) -> dict[str, Any]:
    body = {
        "jsonrpc": "2.0",
        "id": str(uuid.uuid4()),
        "method": "tools/call",
        "params": {"name": tool_name, "arguments": arguments},
    }
    resp = requests.post(_mcp_url(), headers=_headers(), json=body, timeout=getattr(settings, "DASHBOARD_MCP_TIMEOUT_SECONDS", 10))
    resp.raise_for_status()
    payload = resp.json()
    if isinstance(payload, dict) and payload.get("error"):
        raise RuntimeError(payload["error"].get("message") or "MCP tool call failed")
    result = payload.get("result") if isinstance(payload, dict) else None
    if not isinstance(result, dict):
        raise RuntimeError("MCP server returned no result")
    return result


def text_from_tool_result(result: dict[str, Any]) -> str:
    parts: list[str] = []
    for item in result.get("content") or []:
        if isinstance(item, dict) and item.get("type") == "text":
            parts.append(str(item.get("text") or ""))
    return "\n".join(part for part in parts if part).strip()


def dashboard_context_from_mcp(question: str) -> str:
    result = call_dashboard_mcp_tool("dashboard_context", {"question": question})
    text = text_from_tool_result(result)
    if not text:
        return ""
    try:
        parsed = json.loads(text)
        return json.dumps(parsed, ensure_ascii=False, default=str, indent=2)
    except ValueError:
        return text
