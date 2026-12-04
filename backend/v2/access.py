"""Who may open which new dashboard, which of its tabs are locked for them,
a log of what people did, and the regular safety checks.

- v2_access: one row per person per page: level "view" or "edit", and the
  tabs hidden from them. Admins see everything; everyone else sees only the
  pages they were given. Checked on the server for every v2 request.
- v2_activity: sign-ins, failed sign-ins, refused requests, every change made
  on a v2 page, and every access change.
- Settings ("access:settings" in v2_workspace): whether anyone may create an
  account themselves (sign-up) or only invited people can.
"""

from __future__ import annotations

import json
import os
import secrets
import time
from datetime import datetime, timedelta, timezone
from typing import Any

from database import get_db, get_user_db

LEVELS = ("view", "edit")
MONEY_PAGES = ("bookkeeping", "sales")
# Pages only one person may see, admins included. Granting them to anyone else is refused.
OWNER_ONLY_PAGES = {"bookkeeping": "felyasof@thedressoutlet.com"}
_ready = False
_grants_cache: dict[int, tuple[float, dict[str, dict[str, Any]]]] = {}
_failed: dict[str, list[float]] = {}
LOCK_AFTER, LOCK_MINUTES = 5, 15


def ensure_schema() -> None:
    global _ready
    if _ready:
        return
    with get_db(write=True) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS v2_access (
                user_id     INTEGER NOT NULL,
                page        TEXT NOT NULL,
                level       TEXT NOT NULL DEFAULT 'view',
                hidden_tabs TEXT NOT NULL DEFAULT '[]',
                updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
                updated_by  TEXT,
                PRIMARY KEY (user_id, page)
            );
            CREATE TABLE IF NOT EXISTS v2_activity (
                id        INTEGER PRIMARY KEY AUTOINCREMENT,
                at        TEXT NOT NULL DEFAULT (datetime('now')),
                user_id   INTEGER,
                user_name TEXT,
                action    TEXT NOT NULL,
                page      TEXT,
                detail    TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_v2_activity_at ON v2_activity(at DESC);
            """
        )
    _ready = True


# ── grants ───────────────────────────────────────────────────────────────


def grants_for(user_id: int) -> dict[str, dict[str, Any]]:
    hit = _grants_cache.get(user_id)
    if hit and time.time() - hit[0] < 20:
        return hit[1]
    ensure_schema()
    with get_db() as conn:
        rows = conn.execute("SELECT page, level, hidden_tabs FROM v2_access WHERE user_id = ?", (user_id,)).fetchall()
    out = {r["page"]: {"level": r["level"], "hidden_tabs": json.loads(r["hidden_tabs"] or "[]")} for r in rows}
    _grants_cache[user_id] = (time.time(), out)
    return out


def owner_blocked(user: dict, page: str) -> bool:
    """True when the page belongs to one named person and this isn't them. Beats admin."""
    owner = OWNER_ONLY_PAGES.get(page)
    return bool(owner) and str(user.get("email") or "").strip().lower() != owner


def blocked_pages(user: dict) -> list[str]:
    return [p for p in OWNER_ONLY_PAGES if owner_blocked(user, p)]


def may(user: dict, page: str, need_edit: bool = False) -> bool:
    if owner_blocked(user, page):
        return False
    if user.get("role") == "admin":
        return True
    g = grants_for(int(user["id"])).get(page)
    return bool(g) and (not need_edit or g["level"] == "edit")


def hidden_tabs(user: dict, page: str) -> list[str]:
    if user.get("role") == "admin":
        return []
    return (grants_for(int(user["id"])).get(page) or {}).get("hidden_tabs", [])


def set_grants(user_id: int, grants: dict[str, Any], by: dict) -> None:
    """grants: {page: {"level": "view"|"edit"|None, "hidden_tabs": [...]}}; level None removes the page."""
    ensure_schema()
    who = by.get("name") or by.get("email") or ""
    with get_db(write=True) as conn:
        for page, g in grants.items():
            level = (g or {}).get("level")
            if level not in LEVELS or page in OWNER_ONLY_PAGES:
                conn.execute("DELETE FROM v2_access WHERE user_id = ? AND page = ?", (user_id, page))
                continue
            tabs = json.dumps([str(t)[:60] for t in (g.get("hidden_tabs") or [])][:30])
            conn.execute(
                "INSERT INTO v2_access (user_id, page, level, hidden_tabs, updated_by) VALUES (?,?,?,?,?)"
                " ON CONFLICT(user_id, page) DO UPDATE SET level = excluded.level, hidden_tabs = excluded.hidden_tabs, updated_by = excluded.updated_by, updated_at = datetime('now')",
                (user_id, str(page)[:60], level, tabs, who),
            )
    _grants_cache.pop(user_id, None)


# ── activity ─────────────────────────────────────────────────────────────


def log(user: dict | None, action: str, page: str = "", detail: str = "") -> None:
    try:
        ensure_schema()
        with get_db(write=True) as conn:
            conn.execute("INSERT INTO v2_activity (user_id, user_name, action, page, detail) VALUES (?,?,?,?,?)",
                         ((user or {}).get("id"), (user or {}).get("name") or (user or {}).get("email") or "", action, page, str(detail)[:300]))
    except Exception:
        pass  # the log must never break the request it describes


def recent(limit: int = 80) -> list[dict[str, Any]]:
    ensure_schema()
    with get_db() as conn:
        return [dict(r) for r in conn.execute("SELECT * FROM v2_activity ORDER BY id DESC LIMIT ?", (limit,))]


# ── sign-in guard ────────────────────────────────────────────────────────


def locked(email: str) -> bool:
    cut = time.time() - LOCK_MINUTES * 60
    tries = [t for t in _failed.get(email, []) if t > cut]
    _failed[email] = tries
    return len(tries) >= LOCK_AFTER


def failed_sign_in(email: str) -> None:
    _failed.setdefault(email, []).append(time.time())
    log({"name": email}, "sign-in failed", detail="locked for 15 minutes" if locked(email) else "")


def signed_in(user: dict) -> None:
    _failed.pop(str(user.get("email") or "").lower(), None)
    log(user, "signed in")


# ── settings ─────────────────────────────────────────────────────────────


def settings() -> dict[str, Any]:
    from v2 import store

    s = store.get_workspace("access:settings", None)
    # Sign-ups are CLOSED unless someone opens them on purpose: V2_SIGNUPS=open in .env sets the
    # default to open; the Access page can change it either way. (The very first account is always allowed.)
    default = "open" if os.environ.get("V2_SIGNUPS", "").strip().lower() == "open" else "closed"
    return {"signup": s.get("signup", default)}


def save_settings(data: dict[str, Any], by: dict) -> dict[str, Any]:
    from v2 import store

    cur = settings()
    if data.get("signup") in ("open", "closed"):
        cur["signup"] = data["signup"]
    store.save_workspace("access:settings", cur, by=by.get("name") or by.get("email") or "")
    log(by, "changed a safety setting", detail=f"sign-up {cur['signup']}")
    return cur


def signup_closed() -> bool:
    try:
        return settings()["signup"] == "closed"
    except Exception:
        # If the setting cannot be read, stay closed (the first account is exempt in the route).
        return True


# ── people + safety checks ───────────────────────────────────────────────


def people() -> list[dict[str, Any]]:
    ensure_schema()
    with get_user_db() as conn:
        rows = [dict(r) for r in conn.execute("SELECT * FROM users_data ORDER BY lower(name)")]
    with get_db() as conn:
        grants: dict[int, dict[str, Any]] = {}
        for r in conn.execute("SELECT user_id, page, level, hidden_tabs FROM v2_access"):
            grants.setdefault(r["user_id"], {})[r["page"]] = {"level": r["level"], "hidden_tabs": json.loads(r["hidden_tabs"] or "[]")}
        seen = {r["user_id"]: r["at"] for r in conn.execute("SELECT user_id, MAX(at) at FROM v2_activity WHERE action = 'signed in' GROUP BY user_id")}
    out = []
    for u in rows:
        active = u.get("is_active")
        out.append({
            "id": u["id"], "name": u.get("name") or "", "email": u.get("email") or "", "role": u.get("role") or "employee",
            "active": True if active is None else str(active).lower() in ("1", "true", "yes"),
            "last_seen": seen.get(u["id"]) or u.get("last_login") or "", "created_at": u.get("created_at") or "",
            "must_change_password": bool(u.get("must_change_password")), "grants": grants.get(u["id"], {}),
        })
    return out


def _days_since(stamp: str) -> int | None:
    if not stamp:
        return None
    try:
        d = datetime.fromisoformat(str(stamp).replace("Z", "+00:00").replace(" ", "T"))
        if d.tzinfo is None:
            d = d.replace(tzinfo=timezone.utc)
        return (datetime.now(timezone.utc) - d).days
    except ValueError:
        return None


def checks(users: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The regular safety checks. tone: bad (fix now), warn (look at it), good."""
    out: list[dict[str, Any]] = []
    active = [u for u in users if u["active"]]

    def add(key: str, tone: str, title: str, text: str, fix: str = "", who: list | None = None, action: str = "") -> None:
        out.append({"key": key, "tone": tone, "title": title, "text": text, "fix": fix, "who": who or [], "action": action})

    if settings()["signup"] == "open":
        add("signup", "bad", "Anyone can create an account", "The sign-in page has a Sign Up tab. Whoever finds the address can make an employee account.",
            "Close sign-ups so only people you invite get in.", action="close-signup")
    else:
        add("signup", "good", "Only invited people can get in", "Sign-ups are closed.")

    admins = [u for u in active if u["role"] == "admin"]
    add("admins", "warn" if len(admins) > 2 else "good", f"{len(admins)} admin{'s' if len(admins) != 1 else ''}",
        "Admins see every page, every cost and can change anyone's access." + (" Keep this to the one or two people who need it." if len(admins) > 2 else ""),
        "Change the others to Employee in Admin → Users." if len(admins) > 2 else "", [{"id": u["id"], "name": u["name"] or u["email"]} for u in admins])

    stale = [u for u in active if u["role"] != "admin" and (_days_since(u["last_seen"]) or 0) >= 60]
    add("stale", "warn" if stale else "good", f"{len(stale)} account{'s' if len(stale) != 1 else ''} not used in 60 days" if stale else "No unused accounts",
        "An account nobody uses is a door left open." if stale else "Everyone active has signed in within 60 days, or hasn't signed in since this log started.",
        "Turn off the ones who left." if stale else "", [{"id": u["id"], "name": u["name"] or u["email"]} for u in stale], "deactivate" if stale else "")

    temp = [u for u in active if u["role"] != "admin" and u["must_change_password"] and (_days_since(u["created_at"]) or 0) >= 7]
    if temp:
        add("temp", "warn", f"{len(temp)} invite{'s' if len(temp) != 1 else ''} never finished", "They still have the temporary password from a week or more ago.",
            "Remind them, or turn the account off.", [{"id": u["id"], "name": u["name"] or u["email"]} for u in temp], "deactivate")

    money = [u for u in active if u["role"] != "admin" and any(p in u["grants"] for p in MONEY_PAGES)]
    add("money", "warn" if len(money) > 2 else "good", f"{len(money)} employee{'s' if len(money) != 1 else ''} can see money pages",
        "Bookkeeping and Sales show what the company earns and spends.", "Check this list is who you expect." if money else "", [{"id": u["id"], "name": u["name"] or u["email"]} for u in money])

    since = (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%Y-%m-%d %H:%M:%S")
    with get_db() as conn:
        fails = conn.execute("SELECT COUNT(*) FROM v2_activity WHERE action = 'sign-in failed' AND at >= ?", (since,)).fetchone()[0]
        refused = conn.execute("SELECT COUNT(*) FROM v2_activity WHERE action = 'refused' AND at >= ?", (since,)).fetchone()[0]
    add("fails", "warn" if fails >= 10 else "good", f"{fails} failed sign-in{'s' if fails != 1 else ''} in 24 hours",
        f"After {LOCK_AFTER} wrong passwords an email is locked for {LOCK_MINUTES} minutes." + (" This many can mean someone is guessing." if fails >= 10 else ""))
    if refused:
        add("refused", "warn" if refused >= 10 else "good", f"{refused} request{'s' if refused != 1 else ''} refused in 24 hours", "Someone tried to open or change a page they don't have. See the activity log below.")

    try:
        from config import settings as cfg

        weak = len(str(getattr(cfg, "SECRET_KEY", "") or "")) < 32
    except Exception:
        weak = False
    if weak:
        add("secret", "bad", "The sign-in secret is too short", "The key that signs everyone's session is short or a default, so sessions could be forged.", "A developer sets a long random SECRET_KEY on the server.")

    add("password", "warn", "Passwords can be 6 characters", "Short passwords are easy to guess, and there is no second step (a code on the phone) at sign-in.",
        "In the developer handoff: 10+ characters, and a second step for admins.")
    if os.environ.get("LOCAL_NO_PUSH") == "1":
        add("push", "good", "This copy can't change the live stores", "It runs with the push guard on.")
    return out


def invite(name: str, email: str, grants: dict[str, Any], by: dict) -> dict[str, Any]:
    """Create the account with a temporary password the person must change at first sign-in."""
    from models import AdminUserCreate
    from routes.admin import create_user

    temp = secrets.token_urlsafe(9)
    created = create_user(AdminUserCreate(username=name, email=email, password=temp, role="employee"), admin=by)
    uid = created["id"] if isinstance(created, dict) else created.id
    try:
        from database import get_identity_admin_db

        with get_identity_admin_db() as conn:
            conn.execute("UPDATE users_data SET must_change_password = 1 WHERE id = ?", (uid,))
    except Exception:
        pass
    set_grants(uid, grants, by)
    log(by, "invited", detail=f"{email} · {', '.join(sorted(k for k, g in grants.items() if (g or {}).get('level'))) or 'no pages yet'}")
    return {"id": uid, "temp_password": temp}


def set_active(user_id: int, active: bool, by: dict) -> None:
    from models import AdminUserUpdate
    from routes.admin import update_user

    update_user(user_id, AdminUserUpdate(is_active=active), admin=by)
    log(by, "turned an account on" if active else "turned an account off", detail=str(user_id))
