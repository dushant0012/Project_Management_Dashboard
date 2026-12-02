"""Validated warehouse SLA policy; defaults remain visibly unconfirmed."""
from __future__ import annotations

from datetime import date, datetime, timezone
import json
import re
import sqlite3
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, ValidationError, field_validator, model_validator

from audit import record_audit
from database import get_db

TABLE = "shipstation_policy"
CONFIRMABLE_FIELDS = (
    "timezone", "daily_ship_cutoff", "business_days", "holidays",
    "ready_to_label_business_days", "label_to_acceptance_business_days",
    "no_movement_days", "inventory_followup_business_days", "fresh_minutes",
    "max_stale_hours", "priority_escalation",
)
_LABELS = {
    "timezone": "Warehouse timezone", "daily_ship_cutoff": "Daily shipping cutoff",
    "business_days": "Business weekdays", "holidays": "Warehouse holidays",
    "ready_to_label_business_days": "Ready-to-label business days",
    "label_to_acceptance_business_days": "Label-to-acceptance business days",
    "no_movement_days": "Carrier inactivity calendar days",
    "inventory_followup_business_days": "Inventory follow-up business days",
    "fresh_minutes": "Fresh source window (minutes)", "max_stale_hours": "Maximum last-good age (hours)",
    "priority_escalation": "Overdue priority escalation",
}


class PriorityEscalation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    overdue_high_hours: int = Field(default=0, ge=0, le=8760, strict=True)
    overdue_critical_hours: int = Field(default=48, ge=0, le=8760, strict=True)

    @model_validator(mode="after")
    def ordered_thresholds(self):
        if self.overdue_critical_hours < self.overdue_high_hours:
            raise ValueError("Critical escalation cannot precede High escalation")
        return self


class ShipStationPolicy(BaseModel):
    model_config = ConfigDict(extra="forbid")
    timezone: str = Field(default="America/Los_Angeles", min_length=1, max_length=80)
    daily_ship_cutoff: str = "14:00"
    business_days: list[StrictInt] = Field(default_factory=lambda: [0, 1, 2, 3, 4], min_length=1, max_length=7)
    holidays: list[str] = Field(default_factory=list, max_length=1000)
    ready_to_label_business_days: int = Field(default=0, ge=0, le=365, strict=True)
    label_to_acceptance_business_days: int = Field(default=1, ge=0, le=365, strict=True)
    no_movement_days: int = Field(default=3, ge=0, le=365, strict=True)
    inventory_followup_business_days: int = Field(default=2, ge=0, le=365, strict=True)
    fresh_minutes: int = Field(default=15, ge=1, le=1440, strict=True)
    max_stale_hours: int = Field(default=24, ge=1, le=8760, strict=True)
    priority_escalation: PriorityEscalation = Field(default_factory=PriorityEscalation)
    configured_stores: dict[str, str] = Field(default_factory=dict)
    auto_reconcile_enabled: StrictBool = False
    confirmed_defaults: list[str] = Field(default_factory=list)

    @field_validator("timezone")
    @classmethod
    def valid_timezone(cls, value: str) -> str:
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError) as exc:
            raise ValueError("Use an available IANA timezone such as America/Los_Angeles") from exc
        return value

    @field_validator("daily_ship_cutoff")
    @classmethod
    def valid_cutoff(cls, value: str) -> str:
        if not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", value):
            raise ValueError("Shipping cutoff must use HH:MM (00:00–23:59)")
        return value

    @field_validator("business_days")
    @classmethod
    def valid_business_days(cls, values: list[int]) -> list[int]:
        if any(day < 0 or day > 6 for day in values):
            raise ValueError("Business weekdays use Monday=0 through Sunday=6")
        return sorted(set(values))

    @field_validator("holidays")
    @classmethod
    def valid_holidays(cls, values: list[str]) -> list[str]:
        for value in values:
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
                raise ValueError("Holidays must use YYYY-MM-DD")
            date.fromisoformat(value)
        return sorted(set(values))

    @field_validator("configured_stores", mode="before")
    @classmethod
    def valid_store_mapping(cls, values):
        if not isinstance(values, dict):
            raise ValueError("Store mappings must be a store-code to external-ID object")
        result = {}
        for key, raw in values.items():
            code = str(key).strip().upper()
            if not re.fullmatch(r"[A-Z0-9_-]{1,40}", code):
                raise ValueError("Store codes must contain letters, numbers, hyphens or underscores")
            if not isinstance(raw, (str, int)) or isinstance(raw, bool) or not str(raw).strip():
                raise ValueError("Every configured store needs its real external store ID")
            value = str(raw).strip()
            if len(value) > 120 or code in result:
                raise ValueError("Store IDs must be at most 120 characters and store codes unique")
            result[code] = value
        if len(set(result.values())) != len(result):
            raise ValueError("One external store ID cannot be assigned to multiple store codes")
        return result

    @field_validator("confirmed_defaults")
    @classmethod
    def known_confirmations(cls, values: list[str]) -> list[str]:
        if set(values) - set(CONFIRMABLE_FIELDS):
            raise ValueError("Unknown policy confirmation field")
        return [key for key in CONFIRMABLE_FIELDS if key in values]

    @model_validator(mode="after")
    def stale_window_contains_fresh_window(self):
        if self.max_stale_hours * 60 < self.fresh_minutes:
            raise ValueError("Maximum last-good age cannot be shorter than the freshness window")
        return self


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def ensure_policy_schema() -> None:
    with get_db(write=True) as conn:
        conn.execute(f"""CREATE TABLE IF NOT EXISTS {TABLE} (
            id INTEGER PRIMARY KEY CHECK(id=1), policy_json TEXT NOT NULL,
            revision INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL, updated_by INTEGER
        )""")
        conn.execute(f"INSERT OR IGNORE INTO {TABLE}(id,policy_json,updated_at) VALUES(1,?,?)",
                     (ShipStationPolicy().model_dump_json(), _now()))


def _envelope(row) -> dict:
    policy = ShipStationPolicy.model_validate_json(row["policy_json"]).model_dump(mode="json")
    defaults = ShipStationPolicy().model_dump(mode="json")
    unconfirmed = [key for key in CONFIRMABLE_FIELDS if key not in policy["confirmed_defaults"]]
    return {
        "policy": policy, "revision": row["revision"], "updated_at": row["updated_at"], "updated_by": row["updated_by"],
        "defaults": defaults, "confirmable_fields": list(CONFIRMABLE_FIELDS),
        "unconfirmed_defaults": unconfirmed,
        "setup": {"stores_configured": bool(policy["configured_stores"]), "unconfirmed_defaults": len(unconfirmed)},
        "default_metadata": {key: {"label": _LABELS[key], "default": defaults[key],
                                    "confirmed": key in policy["confirmed_defaults"]} for key in CONFIRMABLE_FIELDS},
    }


def get_policy() -> dict:
    try:
        with get_db() as conn:
            row = conn.execute(f"SELECT * FROM {TABLE} WHERE id=1").fetchone()
    except sqlite3.OperationalError as exc:
        if "no such table" not in str(exc).lower():
            raise
        row = None
    if row is None:
        ensure_policy_schema()
        with get_db() as conn:
            row = conn.execute(f"SELECT * FROM {TABLE} WHERE id=1").fetchone()
    return _envelope(row)


def _write(conn, payload: dict, user: dict, *, expected_revision: int | None, action: str) -> dict:
    old = conn.execute(f"SELECT * FROM {TABLE} WHERE id=1").fetchone()
    if expected_revision is not None and old["revision"] != expected_revision:
        raise HTTPException(409, "Policy changed. Reload the latest rules before saving.")
    stamp = _now()
    conn.execute(f"UPDATE {TABLE} SET policy_json=?,revision=revision+1,updated_at=?,updated_by=? WHERE id=1",
                 (json.dumps(payload), stamp, user.get("id")))
    record_audit(user=user, action=action, resource_type="shipstation_policy", resource_id="1",
                 old_value=json.loads(old["policy_json"]), new_value=payload, conn=conn)
    return _envelope(conn.execute(f"SELECT * FROM {TABLE} WHERE id=1").fetchone())


def save_policy(payload: ShipStationPolicy | dict, user: dict, *, expected_revision: int | None = None) -> dict:
    """Ordinary edits cannot activate automation; rule changes turn it off."""
    ensure_policy_schema()
    updates = payload.model_dump(mode="json") if isinstance(payload, ShipStationPolicy) else payload
    with get_db(write=True) as conn:
        old = json.loads(conn.execute(f"SELECT policy_json FROM {TABLE} WHERE id=1").fetchone()[0])
        if "auto_reconcile_enabled" in updates and updates["auto_reconcile_enabled"] != old["auto_reconcile_enabled"]:
            raise HTTPException(403, "Automatic reconciliation requires the administrator preview confirmation flow")
        try:
            revised = ShipStationPolicy.model_validate({**old, **updates}).model_dump(mode="json")
        except ValidationError as exc:
            raise HTTPException(422, exc.errors(include_context=False)) from exc
        changed = {key for key in revised if revised[key] != old[key]} - {"confirmed_defaults", "auto_reconcile_enabled"}
        if changed:
            revised["auto_reconcile_enabled"] = False
            if "confirmed_defaults" not in updates:
                revised["confirmed_defaults"] = [key for key in revised["confirmed_defaults"] if key not in changed]
        return _write(conn, revised, user, expected_revision=expected_revision, action="shipstation.policy.update")


def set_auto_reconcile_enabled(enabled: bool, user: dict, *, expected_revision: int | None = None) -> dict:
    """Called after the reconciliation service validates a fresh, reviewed preview."""
    if user.get("role") != "admin":
        raise HTTPException(403, "Only an administrator may confirm automatic reconciliation")
    if not isinstance(enabled, bool):
        raise HTTPException(422, "Automation state must be a boolean")
    ensure_policy_schema()
    with get_db(write=True) as conn:
        policy = json.loads(conn.execute(f"SELECT policy_json FROM {TABLE} WHERE id=1").fetchone()[0])
        policy["auto_reconcile_enabled"] = enabled
        return _write(conn, policy, user, expected_revision=expected_revision, action="shipstation.policy.automation")
