from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import RedirectResponse

from auth import get_current_user
import authz
from config import settings
from database import get_db
from services.google_drive_service import (
    get_user_authorization_url,
    exchange_code_for_token,
    store_user_token,
    get_user_token,
    get_drive_user_email,
    revoke_user_token,
)

router = APIRouter(prefix="/api/v1/drive/auth", tags=["drive-auth"])


@router.get("/url")
async def drive_auth_url(user: dict = Depends(authz.require_permission(authz.TOOLS_USE))):
    """Return the Google consent URL (Drive-only scope) for the current dashboard user."""
    try:
        url = get_user_authorization_url(int(user["id"]))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Could not build Google sign-in URL: {e}")
    return {"url": url}


@router.get("/callback")
def drive_auth_callback(code: str, state: str, error: str = None):
    """Google redirects the browser here after consent. Exchanges the code and returns to the app."""
    frontend = settings.FRONTEND_URL.rstrip("/")
    if error:
        print(f"[DRIVE AUTH] Google rejected the request: {error}")
        return RedirectResponse(f"{frontend}/drive?drive_auth=error&reason=google")
    try:
        user_id, token_dict = exchange_code_for_token(code, state)
    except Exception as e:
        print(f"[DRIVE AUTH] Token exchange FAILED: {type(e).__name__}: {e}")
        reason = "state" if "state" in str(e).lower() else "exchange"
        return RedirectResponse(f"{frontend}/drive?drive_auth=error&reason={reason}&detail={type(e).__name__}: {e}")
    store_user_token(user_id, "", token_dict)
    google_email = get_drive_user_email(user_id)
    if google_email:
        store_user_token(user_id, google_email, token_dict)
    # Reconnecting restores the user's previously hidden connections (disconnect only soft-hides them).
    with get_db() as conn:
        conn.execute("UPDATE drive_connections SET is_active = 1 WHERE owner_user_id = ?", (user_id,))
    print(f"[DRIVE AUTH] Linked user #{user_id} -> {google_email or '(email fetch failed)'}")
    return RedirectResponse(
        f"{frontend}/drive?drive_auth=success&email={google_email}"
    )


@router.get("/status")
async def drive_auth_status(user: dict = Depends(authz.require_permission(authz.TOOLS_USE))):
    """Whether the current dashboard user has linked a Google account."""
    info = get_user_token(int(user["id"]))
    return {
        "linked": bool(info),
        "googleEmail": (info or {}).get("google_email") or None,
    }


@router.post("/disconnect")
def drive_auth_disconnect(user: dict = Depends(authz.require_permission(authz.TOOLS_USE))):
    """Revoke the Google token and hide all connections owned by this user."""
    uid = int(user["id"])
    revoke_user_token(uid)
    with get_db(write=True) as conn:
        conn.execute("UPDATE drive_connections SET is_active = 0 WHERE owner_user_id = ?", (uid,))
    return {"ok": True}
