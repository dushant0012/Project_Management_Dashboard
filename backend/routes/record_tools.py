"""Shared order tools. Layouts are separate from each order's work data."""
import hashlib
import json
import re
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from auth import get_current_user, check_section_access
from database import get_db, get_user_db
from services.work_item_ops import apply_ops, OpError

router = APIRouter(prefix="/api/record-tools", tags=["record-tools"])
Source = Literal["action-queue", "risky-orders", "pre-orders", "shipping-cost"]
SECTIONS = {
    "action-queue": ["shipstation_exceptions", "warehouse", "operations"],
    "risky-orders": ["risky_orders"], "pre-orders": ["preorder_dashboard"],
    "shipping-cost": ["warehouse", "product_errors"],
}


class Identity(BaseModel):
    order: str = Field(default="", max_length=150)
    store: str = Field(default="", max_length=150)
    scope: Literal["record", "page"] = "record"


class Tool(BaseModel):
    kind: Literal["analytics", "checklist", "subtasks"]
    title: str = Field(min_length=1, max_length=80)
    placement: Literal["tab", "inline"] = "tab"
    chart: Literal["line", "bar", "pie"] = "bar"
    group: str = Field(default="", max_length=100)
    metric: str = Field(default="count", max_length=100)


class LayoutWrite(Identity):
    tools: list[Tool] = Field(max_length=3)
    apply_to_all: bool = False
    expected_version: int = Field(ge=0)
    expected_layout_version: int = Field(default=0, ge=0)


class OpsWrite(Identity):
    ops: list[dict] = Field(min_length=1, max_length=100)
    expected_version: int = Field(ge=0)


def allowed(user, source, edit=False):
    return any(check_section_access(user, section, need_edit=edit) for section in SECTIONS[source])


def authorize(user, source, edit=False):
    if not allowed(user, source, edit):
        raise HTTPException(403, "Order source access required" if not edit else "Order source edit access required")


def record_key(source, identity):
    if identity.scope == "page":
        return f"page:{source}"
    order = re.sub(r"^(order\s*|#\s*)", "", identity.order.strip(), flags=re.I).lstrip("#").strip().lower()
    if not order:
        raise HTTPException(422, "An order number is required")
    store = re.sub(r"[^a-z0-9]", "", re.sub(r"\.myshopify\.com/?$", "", re.sub(r"https?://", "", identity.store.lower())))
    store = {"thedressoutlet": "tdo", "wholesaledressoutlet": "wdo", "wholesale": "wdo", "discountdresses": "kos", "immediateapparel": "ia", "im": "ia"}.get(store, store)
    # Unidentified stores never merge across sources on an order-number guess.
    return hashlib.sha256(json.dumps([store or f"source:{source}", order]).encode()).hexdigest()


def schema(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS record_tool_documents (
        key TEXT PRIMARY KEY, value_json TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0,
        updated_by INTEGER, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)""")


def read(conn, key, fallback):
    row = conn.execute("SELECT value_json, version FROM record_tool_documents WHERE key=?", (key,)).fetchone()
    return (json.loads(row[0]), row[1]) if row else (fallback, 0)


def write(conn, key, value, expected, user):
    _, version = read(conn, key, None)
    if version != expected:
        raise HTTPException(409, "A teammate changed this data. Refresh before retrying.")
    encoded = json.dumps(value)
    if len(encoded) > 500000:
        raise HTTPException(422, "Tool data is too large")
    conn.execute("""INSERT INTO record_tool_documents(key,value_json,version,updated_by) VALUES(?,?,?,?)
        ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,version=excluded.version,
        updated_by=excluded.updated_by,updated_at=CURRENT_TIMESTAMP""", (key, encoded, version + 1, user.get("id")))


def snapshot(conn, source, identity, user):
    key = record_key(source, identity)
    defaults, default_version = read(conn, f"layout:{source}:default", [])
    own, layout_version = read(conn, f"layout:{source}:{key}", None)
    state, version = read(conn, f"work:{key}", {"steps": [], "checklist": [], "tags": []})
    return {"tools": own if own is not None else defaults if identity.scope == "record" else [],
            "layout_version": layout_version, "default_version": default_version,
            "inherited": own is None and identity.scope == "record", "state": state, "version": version,
            "can_edit": allowed(user, source, True)}


@router.get("/{source}/state")
def get_state(source: Source, identity: Identity = Depends(), user: dict = Depends(get_current_user)):
    authorize(user, source)
    with get_db(write=True) as conn:
        schema(conn)
        result = snapshot(conn, source, identity, user)
    with get_user_db() as conn:
        result["people"] = [row[0] for row in conn.execute("SELECT COALESCE(NULLIF(name,''),username) FROM users_data ORDER BY name") if row[0]]
    return result


@router.put("/{source}/layout")
def put_layout(source: Source, payload: LayoutWrite, user: dict = Depends(get_current_user)):
    authorize(user, source, True)
    if len({tool.kind for tool in payload.tools}) != len(payload.tools):
        raise HTTPException(422, "Each tool can be added once")
    if payload.apply_to_all and payload.scope != "record":
        raise HTTPException(422, "Shared popup layouts require an order")
    with get_db(write=True) as conn:
        schema(conn)
        key = record_key(source, payload)
        if payload.apply_to_all and read(conn, f"layout:{source}:{key}", None)[1] != payload.expected_layout_version:
            raise HTTPException(409, "This record's layout changed. Refresh before retrying.")
        target = "default" if payload.apply_to_all else key
        write(conn, f"layout:{source}:{target}", [tool.model_dump() for tool in payload.tools], payload.expected_version, user)
        # Using the shared layout replaces this record's layout override, never its work data.
        if payload.apply_to_all:
            conn.execute("DELETE FROM record_tool_documents WHERE key=?", (f"layout:{source}:{key}",))
        return snapshot(conn, source, payload, user)


@router.post("/{source}/ops")
def post_ops(source: Source, payload: OpsWrite, user: dict = Depends(get_current_user)):
    authorize(user, source, True)
    if len(json.dumps(payload.ops)) > 100000 or any(op.get("target") not in ("steps", "checklist", "tags") for op in payload.ops):
        raise HTTPException(422, "Unsupported tool operation")
    with get_db(write=True) as conn:
        schema(conn)
        key = record_key(source, payload)
        state, version = read(conn, f"work:{key}", {"steps": [], "checklist": [], "tags": []})
        if version != payload.expected_version:
            raise HTTPException(409, "A teammate changed this data. Refresh before retrying.")
        try:
            apply_ops(state, payload.ops)
        except (OpError, TypeError, KeyError, ValueError) as exc:
            raise HTTPException(422, str(exc)) from exc
        write(conn, f"work:{key}", state, version, user)
        return snapshot(conn, source, payload, user)
