"""Authenticated SSE invalidation signals; no account or permission data is sent."""
import asyncio
import json
import math
import time

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse

from auth import decode_token, get_current_user
from services.access_updates import password_version, snapshot_cache


router = APIRouter(prefix="/api/access-updates", tags=["access-updates"])
POLL_SECONDS = 1.0
HEARTBEAT_SECONDS = 15.0


def _event(name: str, value: dict) -> str:
    return f"event: {name}\ndata: {json.dumps(value, separators=(',', ':'))}\n\n"


async def access_events(request: Request, user: dict, expires_at: float, *, cache=None):
    cache = snapshot_cache if cache is None else cache
    initial_password = password_version(user.get("password_hash"))
    last_versions = None
    last_sent = time.monotonic()
    while not await request.is_disconnected():
        if time.time() >= expires_at:
            yield _event("session-ended", {"reason": "expired"})
            return
        try:
            snapshot = await cache.get()
        except Exception:
            # A transient DB outage does not revoke an otherwise valid session.
            # Avoid exposing DB errors, paths, hashes or account fields.
            if time.monotonic() - last_sent >= HEARTBEAT_SECONDS:
                yield ": waiting for access updates\n\n"
                last_sent = time.monotonic()
        else:
            if time.time() >= expires_at:
                yield _event("session-ended", {"reason": "expired"})
                return
            identity = snapshot.users.get(user["id"])
            if identity is None or not identity.active:
                yield _event("session-ended", {"reason": "account_unavailable"})
                return
            if identity.password_version != initial_password:
                yield _event("session-ended", {"reason": "credentials_changed"})
                return
            versions = {"access": identity.revision, "directory": snapshot.directory if identity.role == "admin" else 0, "menu": snapshot.menu, "reach_outs": snapshot.reach_outs, "audit": snapshot.audit}
            if versions != last_versions:
                yield _event("versions", versions)
                last_versions = versions
                last_sent = time.monotonic()
            elif time.monotonic() - last_sent >= HEARTBEAT_SECONDS:
                yield ": heartbeat\n\n"
                last_sent = time.monotonic()
        # No database connection or cache lock survives into this wait/yield.
        await asyncio.sleep(min(POLL_SECONDS, max(0.0, expires_at - time.time())))


@router.get("/stream")
async def stream_access_updates(request: Request, user: dict = Depends(get_current_user)):
    parts = request.headers.get("authorization", "").split()
    if len(parts) != 2 or parts[0].lower() != "bearer":
        raise HTTPException(status_code=401, detail="Bearer authentication required")
    payload = decode_token(parts[1])
    expires_at = payload.get("exp")
    if isinstance(expires_at, bool) or not isinstance(expires_at, (int, float)) or not math.isfinite(expires_at) or expires_at <= time.time():
        raise HTTPException(status_code=401, detail="Session expired. Please sign in again.")
    return StreamingResponse(
        access_events(request, user, float(expires_at)), media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )
