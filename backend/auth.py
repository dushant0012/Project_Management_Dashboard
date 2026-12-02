"""
JWT authentication + role-based access control.
"""
from datetime import datetime, timedelta, timezone
from typing import Optional
import hashlib
import hmac
import secrets
import threading
import time

import jwt
from fastapi import Depends, HTTPException, Request, status

from config import settings
from database import get_user_db
from models import ADMIN_ONLY_DASHBOARD_SECTIONS, SECTION_VIEW_FIELDS

ALGORITHM = "HS256"
# Repeated page loads all authenticate and then check section access. The rows
# change only when an admin edits the account, and those writes clear this.
_AUTH_CACHE_TTL = 20.0
_auth_cache_lock = threading.Lock()
_user_cache: dict[int, tuple[float, dict]] = {}
_rule_cache: dict[int, tuple[float, dict]] = {}

# This marker is created in Python after MCP authentication; JSON callers cannot supply it.
_TASK_MCP_IDENTITY = object()
TASK_MCP_USER_ID = -1
TASK_MCP_NAME = "MCP Task Integration"


def task_mcp_principal() -> dict:
    return {"id": TASK_MCP_USER_ID, "name": TASK_MCP_NAME, "role": "mcp",
            "_task_mcp_identity": _TASK_MCP_IDENTITY}


def is_task_mcp(user: dict) -> bool:
    return user.get("_task_mcp_identity") is _TASK_MCP_IDENTITY


def invalidate_auth_cache(user_id: int | None = None) -> None:
    """Drop a cached account, or every account when the id is omitted."""
    with _auth_cache_lock:
        if user_id is None:
            _user_cache.clear()
            _rule_cache.clear()
            return
        _user_cache.pop(int(user_id), None)
        _rule_cache.pop(int(user_id), None)


def _cached_user(user_id: int) -> dict | None:
    now = time.monotonic()
    with _auth_cache_lock:
        cached = _user_cache.get(user_id)
        if not cached or now - cached[0] >= _AUTH_CACHE_TTL:
            return None
        return dict(cached[1])


def _store_user(user_id: int, user: dict) -> None:
    with _auth_cache_lock:
        _user_cache[user_id] = (time.monotonic(), dict(user))


def _rules_for_user(user_id: int) -> dict:
    now = time.monotonic()
    with _auth_cache_lock:
        cached = _rule_cache.get(user_id)
        if cached and now - cached[0] < _AUTH_CACHE_TTL:
            return cached[1]
    with get_user_db() as conn:
        rows = conn.execute(
            "SELECT * FROM visibility_rules WHERE user_id = ?",
            (user_id,),
        ).fetchall()
    rules = {row["section"]: dict(row) for row in rows}
    with _auth_cache_lock:
        _rule_cache[user_id] = (time.monotonic(), rules)
    return rules


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    h = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 100_000)
    return f"{salt}:{h.hex()}"


def verify_password(password: str, hashed: str) -> bool:
    salt, h = hashed.split(":")
    check = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 100_000)
    return check.hex() == h


def _password_token_version(password_hash: str) -> str:
    return hmac.new(settings.SECRET_KEY.encode(), password_hash.encode(), hashlib.sha256).hexdigest()


def create_access_token(data: dict, expires_delta: Optional[timedelta] = None, *, password_hash: str) -> str:
    to_encode = data.copy()
    expire = datetime.now(timezone.utc) + (expires_delta or timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES))
    to_encode.update({"exp": expire, "pwdv": _password_token_version(password_hash)})
    return jwt.encode(to_encode, settings.SECRET_KEY, algorithm=ALGORITHM)


def decode_token(token: str) -> dict:
    try:
        payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[ALGORITHM])
        return payload
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Token expired")
    except jwt.InvalidTokenError as e:
        raise HTTPException(status_code=401, detail=f"Invalid token: {e}")


def is_active_user(user: dict) -> bool:
    """True when the user record's active flag is explicitly enabled.

    NULL (legacy rows) is treated as active so historical signup-created
    accounts without an explicit flag are not locked out.
    """
    value = user.get("is_active")
    if value is None:
        return True
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes"}
    return bool(value)


def get_current_user(request: Request):
    auth_header = request.headers.get("authorization") or request.headers.get("Authorization")

    # SSE endpoints can't send headers — support ?token= query param as fallback
    if not auth_header:
        token_param = request.query_params.get("token")
        if token_param:
            auth_header = f"Bearer {token_param}"

    if not auth_header:
        raise HTTPException(status_code=401, detail="Not authenticated - no Authorization header")

    # Support "Bearer <token>" or raw token
    parts = auth_header.split()
    if len(parts) == 2 and parts[0].lower() == "bearer":
        token = parts[1]
    elif len(parts) == 1:
        token = parts[0]
    else:
        raise HTTPException(status_code=401, detail="Invalid Authorization header format")

    try:
        payload = decode_token(token)
    except HTTPException as e:
        print(f"[AUTH DEBUG]   decode FAILED: {e.detail}")
        # Also check which jwt library is loaded
        print(f"[AUTH DEBUG]   jwt module file: {jwt.__file__}")
        print(f"[AUTH DEBUG]   jwt version: {getattr(jwt, '__version__', 'unknown')}")
        raise
    user_id = payload.get("sub")
    if not user_id:
        raise HTTPException(status_code=401, detail="Invalid token - no sub claim")
    user_id = int(user_id)
    user = _cached_user(user_id)
    if user is None:
        with get_user_db() as conn:
            row = conn.execute("SELECT * FROM users_data WHERE id = ?", (user_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=401, detail=f"User not found for id={user_id}")
        user = dict(row)
        _store_user(user_id, user)
    if not is_active_user(user):
        raise HTTPException(status_code=403, detail="Account is inactive")
    # Password changes revoke existing sessions without a second lookup or a
    # separately maintained token blacklist. Unbound legacy tokens must sign in again.
    token_version = payload.get("pwdv")
    stored_hash = user["password_hash"] or ""
    if not isinstance(token_version, str) or not stored_hash or not hmac.compare_digest(
        token_version, _password_token_version(stored_hash)
    ):
        raise HTTPException(status_code=401, detail="Session expired. Please sign in again.")
    return dict(user)


async def require_admin(user: dict = Depends(get_current_user)):
    if user["role"] != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")
    return user


def check_section_access(
    user: dict, section: str, need_edit: bool = False, need_sub_edit: bool = False,
    need_sub_edit_prices: bool = False, need_sub_edit_push: bool = False, need_sub_edit_details: bool = False,
    need_sub_edit_graphs: bool = False, need_sub_edit_inventory: bool = False, need_sub_edit_notes: bool = False,
    need_sub_edit_push_view_tags: bool = False, need_sub_edit_push_edit_tags: bool = False,
    need_sub_edit_push_view_google_label: bool = False, need_sub_edit_push_edit_google_label: bool = False,
    need_sub_edit_push_view_status: bool = False, need_sub_edit_push_edit_status: bool = False,
    need_sub_edit_push_view_price: bool = False, need_sub_edit_push_edit_price: bool = False,
    need_sub_edit_push_view_publish_channels: bool = False, need_sub_edit_push_edit_publish_channels: bool = False,
    need_sub_edit_push_view_notes: bool = False, need_sub_edit_push_edit_notes: bool = False,
    need_sub_view: Optional[str] = None
) -> bool:
    """Check if user has visibility access to a section."""
    if is_task_mcp(user):
        return section == "task_management"
    if user["role"] == "admin":
        return True
    if section in ADMIN_ONLY_DASHBOARD_SECTIONS:
        return False
    rule = _rules_for_user(int(user["id"])).get(section)
    if not rule or not bool(rule["can_view"]):
        return False
    if need_edit and not bool(rule["can_edit"]):
        return False
    if need_sub_view and (
        not need_sub_view.startswith("can_sub_view_")
        or need_sub_view not in rule.keys()
        or not bool(rule[need_sub_view])
    ):
        return False
    
    requested = {
        key.replace("need_", "can_", 1)
        for key, enabled in locals().items()
        if key.startswith("need_") and key != "need_sub_view" and enabled
    }
    push_columns = {key for key in requested if key.startswith("can_sub_edit_push_")}
    if push_columns:
        requested.add("can_sub_edit_push")
    view_fields = SECTION_VIEW_FIELDS.get(section, ())
    writes = any(key.startswith("can_sub_edit") and key not in view_fields for key in requested)
    if writes:
        requested.add("can_edit")
    for key in push_columns:
        if key.startswith("can_sub_edit_push_edit_"):
            requested.add(key.replace("_edit_push_edit_", "_edit_push_view_", 1))
    return all(key in rule.keys() and bool(rule[key]) for key in requested)


def require_dashboard_feature(section: str, key: str):
    """Require a live registered feature, its section access, and parent grants."""
    def checker(user: dict = Depends(get_current_user)):
        from services.dashboard_features import enforce_dashboard_feature
        enforce_dashboard_feature(user, section, key)
        return user
    return checker


def require_section(
    section: str | list[str], need_edit: bool = False, need_sub_edit: bool = False,
    need_sub_edit_prices: bool = False, need_sub_edit_push: bool = False, need_sub_edit_details: bool = False,
    need_sub_edit_graphs: bool = False, need_sub_edit_inventory: bool = False, need_sub_edit_notes: bool = False,
    need_sub_edit_push_view_tags: bool = False, need_sub_edit_push_edit_tags: bool = False,
    need_sub_edit_push_view_google_label: bool = False, need_sub_edit_push_edit_google_label: bool = False,
    need_sub_edit_push_view_status: bool = False, need_sub_edit_push_edit_status: bool = False,
    need_sub_edit_push_view_price: bool = False, need_sub_edit_push_edit_price: bool = False,
    need_sub_edit_push_view_publish_channels: bool = False, need_sub_edit_push_edit_publish_channels: bool = False,
    need_sub_edit_push_view_notes: bool = False, need_sub_edit_push_edit_notes: bool = False,
    need_sub_view: str | dict[str, str] | None = None
):
    """Dependency that checks section access.
    Pass a list of sections to allow access if the user has ANY of them.
    """
    sections = [section] if isinstance(section, str) else section

    async def checker(user: dict = Depends(get_current_user)):
        if user["role"] == "admin":
            return user
        for sec in sections:
            if check_section_access(
                user, sec, need_edit, need_sub_edit,
                need_sub_edit_prices, need_sub_edit_push, need_sub_edit_details,
                need_sub_edit_graphs, need_sub_edit_inventory, need_sub_edit_notes,
                need_sub_edit_push_view_tags, need_sub_edit_push_edit_tags,
                need_sub_edit_push_view_google_label, need_sub_edit_push_edit_google_label,
                need_sub_edit_push_view_status, need_sub_edit_push_edit_status,
                need_sub_edit_push_view_price, need_sub_edit_push_edit_price,
                need_sub_edit_push_view_publish_channels, need_sub_edit_push_edit_publish_channels,
                need_sub_edit_push_view_notes, need_sub_edit_push_edit_notes,
                need_sub_view=need_sub_view.get(sec) if isinstance(need_sub_view, dict) else need_sub_view
            ):
                return user
        raise HTTPException(status_code=403, detail=f"Access denied for section: {sections[0]}")
    return checker


def settings_user_names() -> list[str]:
    """Active people from Settings › User management, for Assignee / Owner pickers."""
    from database import get_user_db
    try:
        with get_user_db() as conn:
            rows = conn.execute("SELECT * FROM users_data").fetchall()
    except Exception:
        return []
    names = {str(r["name"]).strip() for r in rows if str(r["name"] or "").strip() and is_active_user(dict(r))}
    return sorted(names, key=str.lower)
