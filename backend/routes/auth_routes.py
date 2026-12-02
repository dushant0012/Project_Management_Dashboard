"""
Auth routes — login, signup, user management.
"""
from fastapi import APIRouter, Depends, HTTPException
from models import UserCreate, UserLogin, UserOut, Token, AdminUserCreate
from auth import hash_password, verify_password, create_access_token, get_current_user, require_admin, is_active_user
from database import get_db, get_user_db, get_identity_admin_db
from pydantic import BaseModel, Field
from typing import Optional
from routes.admin import (
    _ensure_unique_email, _ensure_admin_remains, _seed_visibility, _clear_manager_links,
    create_user as create_admin_user, reset_password as reset_admin_password,
)
import authz
from audit import (
    record_audit,
    ACTION_USER_CREATE,
    ACTION_USER_DELETE,
    ACTION_USER_ROLE_UPDATE,
    ACTION_USER_PASSWORD_RESET,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])


class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str = Field(min_length=6)


@router.post("/signup", response_model=Token)
def signup(data: UserCreate):
    from v2 import access as v2_access

    with get_identity_admin_db() as conn:
        _ensure_unique_email(conn, data.email)
        count = conn.execute("SELECT COUNT(*) FROM users_data").fetchone()[0]
        # The owner can close sign-ups (Access page): then only invited people get an account.
        if count and v2_access.signup_closed():
            v2_access.log({"name": data.email}, "refused", "sign-up", "sign-ups are closed")
            raise HTTPException(status_code=403, detail="Sign-ups are closed. Ask the owner for an invite.")
        role = "admin" if count == 0 else "employee"
        hashed = hash_password(data.password)
        record_audit(user=None, action=ACTION_USER_CREATE, resource_type="user",
                     new_value={"email": data.email, "name": data.name, "role": role},
                     reason="Account self-registration", conn=conn)
        conn.execute(
            "INSERT INTO users_data (email, name, password, role, is_active, created_at) VALUES (?, ?, ?, ?, 1, datetime('now'))",
            (data.email, data.name, hashed, role),
        )
        user = dict(conn.execute("SELECT * FROM users_data WHERE lower(email) = ?", (data.email,)).fetchone())
        _seed_visibility(conn, user["id"], role)
    token = create_access_token({"sub": str(user["id"]), "role": role}, password_hash=user["password_hash"])
    return Token(access_token=token, user=UserOut(id=user["id"], email=user["email"], name=user["name"], role=role))


def _password_matches(password: str, hashed: str | None) -> bool:
    if not hashed or ":" not in str(hashed):
        return False
    try:
        return verify_password(password, hashed)
    except Exception:
        return False


@router.post("/login", response_model=Token)
def login(data: UserLogin):
    """Runs in a worker thread so a busy product query cannot freeze sign-in."""
    from v2 import access as v2_access

    email_key = data.email.strip().lower()
    if v2_access.locked(email_key):
        raise HTTPException(status_code=429, detail="Too many wrong passwords. Try again in 15 minutes.")
    with get_user_db() as conn:
        row = conn.execute(
            "SELECT * FROM users_data WHERE lower(email) = ?",
            (data.email.strip().lower(),),
        ).fetchone()
    user = dict(row) if row else None
    if not user or not _password_matches(data.password, user.get("password")):
        v2_access.failed_sign_in(email_key)
        raise HTTPException(status_code=401, detail="Invalid email or password")
    if not is_active_user(user):
        raise HTTPException(status_code=403, detail="Account is inactive")
    password_hash = user.get("password_hash") or user.get("password") or ""
    token = create_access_token(
        {"sub": str(user["id"]), "role": user["role"]},
        password_hash=password_hash,
    )
    v2_access.signed_in(user)
    # Department name lives in the catalogue database. Resolving it here made
    # sign-in wait behind product queries. /auth/me fills it in after the session exists.
    user_out = UserOut(
        id=user["id"],
        email=user["email"],
        name=user["name"],
        role=user["role"],
        department_id=user.get("department_id"),
        department_name=None,
    )
    return Token(
        access_token=token,
        user=user_out,
        department_id=user_out.department_id,
        department_name=user_out.department_name,
    )


@router.get("/me", response_model=UserOut)
def me(user: dict = Depends(get_current_user)):
    department_name = None
    if user.get("department_id"):
        with get_db() as conn:
            dept = conn.execute("SELECT name FROM departments WHERE id = ?", (user["department_id"],)).fetchone()
            department_name = dept["name"] if dept else None
    return UserOut(id=user["id"], email=user["email"], name=user["name"], role=user["role"],
                   department_id=user.get("department_id"), department_name=department_name)


@router.get("/users", response_model=list[UserOut])
def list_users(user: dict = Depends(require_admin)):
    with get_user_db() as conn:
        rows = conn.execute("SELECT * FROM users_data ORDER BY id").fetchall()
    return [UserOut(id=r["id"], email=r["email"], name=r["name"], role=r["role"]) for r in rows]


@router.put("/users/{user_id}/role")
def update_role(user_id: int, role: str, admin: dict = Depends(require_admin)):
    if role not in authz.VALID_ROLES:
        raise HTTPException(status_code=400, detail="Invalid role")
    with get_identity_admin_db() as conn:
        row = conn.execute("SELECT * FROM users_data WHERE id = ?", (user_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="User not found")
        _ensure_admin_remains(conn, dict(row), role, is_active_user(dict(row)))
        record_audit(user=admin, action=ACTION_USER_ROLE_UPDATE, resource_type="user",
                     resource_id=str(user_id), old_value=row["role"], new_value=role,
                     reason="User role updated by admin", conn=conn)
        conn.execute("UPDATE users_data SET role = ? WHERE id = ?", (role, user_id))
        if role != "manager":
            _clear_manager_links(conn, user_id, admin)
    return {"success": True}


@router.delete("/users/{user_id}")
def delete_user(user_id: int, admin: dict = Depends(require_admin)):
    if admin["id"] == user_id:
        raise HTTPException(status_code=400, detail="Cannot delete yourself")
    with get_identity_admin_db() as conn:
        row = conn.execute("SELECT * FROM users_data WHERE id = ?", (user_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="User not found")
        old = dict(row)
        _ensure_admin_remains(conn, old, old["role"], False)
        doomed = {key: old.get(key) for key in ("id", "name", "email", "role", "is_active", "created_at")}
        record_audit(user=admin, action=ACTION_USER_DELETE, resource_type="user",
                     resource_id=str(user_id), old_value=doomed, reason="User deleted by admin", conn=conn)
        _clear_manager_links(conn, user_id, admin)
        conn.execute("DELETE FROM visibility_rules WHERE user_id = ?", (user_id,))
        conn.execute("DELETE FROM user_dashboard_feature_grants WHERE user_id = ?", (user_id,))
        conn.execute("DELETE FROM permissions WHERE principal_type = 'user' AND principal_id = ?", (str(user_id),))
        conn.execute("DELETE FROM users_data WHERE id = ?", (user_id,))
    from routes.recycle_bin import record_deletion
    record_deletion(admin, "user", str(user_id), f"Account {doomed.get('name') or doomed.get('email')}",
                    doomed, surface="Settings")
    return {"success": True}


@router.put("/users/{user_id}/password")
def update_password(user_id: int, data: dict, admin: dict = Depends(require_admin)):
    return reset_admin_password(user_id, {"new_password": data.get("password")}, admin)


@router.post("/users")
def create_user(data: UserCreate, admin: dict = Depends(require_admin)):
    result = create_admin_user(AdminUserCreate(username=data.name, email=data.email,
                                              password=data.password, role=data.role), admin)
    return UserOut(id=result["id"], email=result["email"], name=result["username"], role=result["role"],
                   department_id=result["department_id"], department_name=result["department_name"])


@router.post("/change-password")
def change_password(data: ChangePasswordRequest, user: dict = Depends(get_current_user)):
    if user["role"] == "employee":
        raise HTTPException(status_code=403, detail="Employees cannot change their password. Contact your admin.")
    with get_identity_admin_db() as conn:
        row = conn.execute("SELECT password FROM users_data WHERE id = ?", (user["id"],)).fetchone()
        if not row or not verify_password(data.current_password, row["password"]):
            raise HTTPException(status_code=401, detail="Current password is incorrect")
        hashed = hash_password(data.new_password)
        record_audit(user=user, action=ACTION_USER_PASSWORD_RESET, resource_type="user",
                     resource_id=str(user["id"]), reason="User changed their own password", conn=conn)
        conn.execute("UPDATE users_data SET password_hash = ?, password = ?, updated_at = datetime('now') WHERE id = ?",
                     (hashed, hashed, user["id"]))
    from auth import invalidate_auth_cache
    invalidate_auth_cache(int(user["id"]))
    return {"success": True}
