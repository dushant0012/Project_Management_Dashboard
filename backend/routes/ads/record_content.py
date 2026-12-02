"""Team-shared content saved on Ads records (tags, notes and Work history).

Keyed by Meta object, `campaign:<id>`, `adset:<id>` or `ad:<id>`, so what the team
saves survives date-range changes and refreshes. Reading needs the same Ads
feature that opens the popup; saving also needs Ads edit access.
"""
from __future__ import annotations

import json
import re
import sqlite3
from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, TypeAdapter, ValidationError

from auth import check_section_access, require_dashboard_feature
from database import get_db

router = APIRouter(prefix="/api/ads/meta/records", tags=["meta-ads-records"])

RECORD_KEY_RE = re.compile(r"^(campaign|adset|ad):[A-Za-z0-9_-]{1,64}$")
MAX_VALUE_BYTES = 100_000
require_records_view = require_dashboard_feature("ads", "can_feature_ads_hierarchy")


class RecordContentUpdate(BaseModel):
    content_id: str = Field(..., min_length=1, max_length=120)
    content_kind: str = Field(..., min_length=1, max_length=40)
    value: dict[str, Any] = Field(default_factory=dict)
    base_entry_ids: list[int] | None = Field(default=None, max_length=10_000)


class WorkEntry(BaseModel):
    id: int = Field(gt=0, strict=True)
    customer_key: str
    customer_id: None
    author_name: str = Field(min_length=1, max_length=80)
    channel: str = Field(min_length=1, max_length=80)
    worked: bool = Field(strict=True)
    outcome: str = Field(min_length=1, max_length=80)
    notes: str = Field(max_length=500)
    occurred_at: str = Field(max_length=80)
    request_id: str | None = Field(default=None, min_length=1, max_length=64)


work_entries = TypeAdapter(list[WorkEntry])


def _work_entries(value: dict, key: str) -> dict[int, dict]:
    try:
        entries = work_entries.validate_python(value.get("entries"))
        for entry in entries:
            if entry.customer_key != key or not all(value.strip() for value in (entry.author_name, entry.channel, entry.outcome)):
                raise ValueError("Wrong Ads record or empty Work field")
            datetime.fromisoformat(entry.occurred_at.replace("Z", "+00:00"))
        ids = {entry.id for entry in entries}
        requests = [entry.request_id for entry in entries if entry.request_id]
        if len(ids) != len(entries) or len(set(requests)) != len(requests):
            raise ValueError("Duplicate Work entry")
    except (ValidationError, ValueError) as exc:
        raise HTTPException(status_code=422, detail="Invalid Work history entry.") from exc
    return {entry["id"]: entry for entry in value["entries"]}


def _check_work_update(key: str, payload: RecordContentUpdate, previous: dict, user: dict) -> None:
    incoming = _work_entries(payload.value, key)
    existing = _work_entries(previous, key)
    if incoming == existing:
        return  # A retry after a lost response has already saved this exact change.
    if payload.base_entry_ids is None:
        raise HTTPException(status_code=422, detail="Reload the modal before saving Work history.")
    if sorted(payload.base_entry_ids) != sorted(existing):
        raise HTTPException(status_code=409, detail="Work history changed. Review the latest entries and retry.")
    if user.get("role") != "admin":
        if any(incoming.get(entry_id) != entry for entry_id, entry in existing.items()):
            raise HTTPException(status_code=403, detail="Only an admin can remove or change a Work entry.")
        allowed = {str(user.get("name") or user.get("email") or "").strip().casefold(), "customer"}
        for entry_id in incoming.keys() - existing.keys():
            entry = incoming[entry_id]
            if entry["author_name"].strip().casefold() not in allowed or entry.get("assignees"):
                raise HTTPException(status_code=403, detail="You can only log your own reach outs or Customer contacts.")


def schema(conn) -> None:
    conn.execute("""CREATE TABLE IF NOT EXISTS ads_record_content (
        record_key TEXT NOT NULL, content_id TEXT NOT NULL, content_kind TEXT NOT NULL,
        value_json TEXT NOT NULL DEFAULT '{}', updated_by INTEGER, updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (record_key, content_id))""")


def _record_key(record_key: str) -> str:
    if not RECORD_KEY_RE.fullmatch(record_key):
        raise HTTPException(status_code=422, detail="Unknown Ads record")
    return record_key


def _decode(value_json: str | None) -> dict[str, Any]:
    try:
        value = json.loads(value_json or "{}")
    except (TypeError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


@router.get("/{record_key}/content")
def get_record_content(record_key: str, user: dict = Depends(require_records_view)):
    key = _record_key(record_key)
    with get_db() as conn:
        try:
            rows = conn.execute(
                "SELECT content_id, content_kind, value_json, updated_at FROM ads_record_content WHERE record_key = ?",
                (key,),
            ).fetchall()
        except sqlite3.OperationalError as exc:
            # The table is created by the first save; until then nothing is saved.
            if "no such table" not in str(exc):
                raise
            rows = []
    return {"items": {
        row["content_id"]: {"kind": row["content_kind"], "value": _decode(row["value_json"]), "updated_at": row["updated_at"]}
        for row in rows
    }}


@router.put("/{record_key}/content")
def save_record_content(record_key: str, payload: RecordContentUpdate, user: dict = Depends(require_records_view)):
    key = _record_key(record_key)
    if not check_section_access(user, "ads", need_edit=True):
        raise HTTPException(status_code=403, detail="You need edit access to Ads to change this.")
    encoded = json.dumps(payload.value, ensure_ascii=False, separators=(",", ":"))
    if len(encoded.encode("utf-8")) > MAX_VALUE_BYTES:
        raise HTTPException(status_code=413, detail="This content is too large to save.")
    with get_db(write=True) as conn:
        schema(conn)
        if payload.content_id == "connected-reachouts":
            if payload.content_kind != "reachouts":
                raise HTTPException(status_code=422, detail="Invalid Work history content kind.")
            previous = conn.execute(
                "SELECT value_json FROM ads_record_content WHERE record_key = ? AND content_id = ?",
                (key, payload.content_id),
            ).fetchone()
            _check_work_update(key, payload, _decode(previous["value_json"]) if previous else {"entries": []}, user)
        conn.execute(
            """INSERT INTO ads_record_content (record_key, content_id, content_kind, value_json, updated_by)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(record_key, content_id) DO UPDATE SET
                 content_kind = excluded.content_kind, value_json = excluded.value_json,
                 updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP""",
            (key, payload.content_id, payload.content_kind, encoded, user.get("id")),
        )
    return {"ok": True, "content_id": payload.content_id}
