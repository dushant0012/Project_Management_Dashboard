"""Admin-managed productivity rules for Workfolio screenshot analysis."""

from __future__ import annotations

import re
import sqlite3
from datetime import datetime, timezone
from urllib.parse import urlsplit

from database import app_tables_exist, get_db, remember_app_tables

CLASSIFICATIONS = {"productive", "unproductive"}
MATCH_TYPES = {"domain", "app", "keyword"}
_MAX_VALUE = 160


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _email(value: str | None) -> str:
    email = (value or "").strip().lower()
    if email and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise ValueError("Enter a valid employee email")
    return email


def normalize_value(match_type: str, value: str) -> str:
    kind = (match_type or "").strip().lower()
    if kind not in MATCH_TYPES:
        raise ValueError("Match type must be domain, app, or keyword")
    cleaned = " ".join((value or "").strip().split())
    if not cleaned:
        raise ValueError("Rule value is required")
    if len(cleaned) > _MAX_VALUE:
        raise ValueError(f"Rule value must be {_MAX_VALUE} characters or fewer")
    if kind == "domain":
        parsed = urlsplit(cleaned if "://" in cleaned else f"//{cleaned}")
        host = (parsed.hostname or "").lower().rstrip(".")
        if host.startswith("www."):
            host = host[4:]
        if not host or "." not in host:
            raise ValueError("Enter a valid website or domain")
        return host
    return cleaned.lower()


def ensure_schema() -> None:
    if app_tables_exist(None, "workfolio_productivity_rules"):
        return
    with get_db(write=True) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS workfolio_productivity_rules (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                employee_email TEXT NOT NULL DEFAULT '',
                classification TEXT NOT NULL CHECK(classification IN ('productive', 'unproductive')),
                match_type TEXT NOT NULL CHECK(match_type IN ('domain', 'app', 'keyword')),
                value TEXT NOT NULL,
                normalized_value TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                effective_from TEXT NOT NULL,
                created_by TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE(employee_email, match_type, normalized_value)
            )
            """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_workfolio_rules_scope "
            "ON workfolio_productivity_rules(employee_email, enabled, classification)"
        )
    remember_app_tables(None, "workfolio_productivity_rules")


def _as_dict(row) -> dict:
    result = dict(row)
    result["enabled"] = bool(result["enabled"])
    result["scope"] = "employee" if result["employee_email"] else "global"
    return result


def list_rules(employee_email: str | None = None) -> list[dict]:
    ensure_schema()
    email = _email(employee_email)
    with get_db() as conn:
        if email:
            rows = conn.execute(
                """
                SELECT * FROM workfolio_productivity_rules
                WHERE employee_email IN ('', ?)
                ORDER BY employee_email, classification, match_type, normalized_value
                """,
                (email,),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM workfolio_productivity_rules "
                "WHERE employee_email = '' ORDER BY classification, match_type, normalized_value"
            ).fetchall()
    return [_as_dict(row) for row in rows]


def create_rule(
    *,
    employee_email: str | None,
    classification: str,
    match_type: str,
    value: str,
    created_by: str = "",
) -> dict:
    ensure_schema()
    email = _email(employee_email)
    classification = (classification or "").strip().lower()
    match_type = (match_type or "").strip().lower()
    if classification not in CLASSIFICATIONS:
        raise ValueError("Classification must be productive or unproductive")
    normalized = normalize_value(match_type, value)
    display_value = normalized if match_type == "domain" else " ".join(value.strip().split())
    now = _now()
    try:
        with get_db(write=True) as conn:
            cursor = conn.execute(
                """
                INSERT INTO workfolio_productivity_rules
                    (employee_email, classification, match_type, value, normalized_value,
                     enabled, effective_from, created_by, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
                """,
                (email, classification, match_type, display_value, normalized, now, created_by, now, now),
            )
            rule_id = cursor.lastrowid
    except sqlite3.IntegrityError as exc:
        raise ValueError("This rule already exists for the selected scope") from exc
    return get_rule(rule_id)


def get_rule(rule_id: int) -> dict:
    ensure_schema()
    with get_db() as conn:
        row = conn.execute(
            "SELECT * FROM workfolio_productivity_rules WHERE id = ?",
            (rule_id,),
        ).fetchone()
    if row is None:
        raise KeyError(rule_id)
    return _as_dict(row)


def update_rule(rule_id: int, *, classification: str | None = None, enabled: bool | None = None) -> dict:
    current = get_rule(rule_id)
    next_classification = current["classification"] if classification is None else classification.strip().lower()
    if next_classification not in CLASSIFICATIONS:
        raise ValueError("Classification must be productive or unproductive")
    next_enabled = current["enabled"] if enabled is None else bool(enabled)
    now = _now()
    effective_from = now if next_enabled and (
        not current["enabled"] or next_classification != current["classification"]
    ) else current["effective_from"]
    with get_db(write=True) as conn:
        conn.execute(
            """
            UPDATE workfolio_productivity_rules
            SET classification = ?, enabled = ?, effective_from = ?, updated_at = ?
            WHERE id = ?
            """,
            (next_classification, int(next_enabled), effective_from, now, rule_id),
        )
    return get_rule(rule_id)


def delete_rule(rule_id: int) -> None:
    ensure_schema()
    with get_db(write=True) as conn:
        cursor = conn.execute("DELETE FROM workfolio_productivity_rules WHERE id = ?", (rule_id,))
    if cursor.rowcount == 0:
        raise KeyError(rule_id)


def active_rule_snapshot() -> list[dict]:
    ensure_schema()
    with get_db() as conn:
        rows = conn.execute(
            "SELECT * FROM workfolio_productivity_rules WHERE enabled = 1 ORDER BY id"
        ).fetchall()
    return [_as_dict(row) for row in rows]


def effective_rules(snapshot: list[dict], employee_email: str, captured_at: str | None) -> list[dict]:
    email = _email(employee_email)
    captured = captured_at or ""
    applicable = [
        rule for rule in snapshot
        if rule["employee_email"] in ("", email)
        and (not captured or rule["effective_from"] <= captured)
    ]
    employee_keys = {
        (rule["match_type"], rule["normalized_value"])
        for rule in applicable
        if rule["employee_email"] == email
    }
    applicable = [
        rule for rule in applicable
        if rule["employee_email"] == email
        or (rule["match_type"], rule["normalized_value"]) not in employee_keys
    ]
    priority = {"domain": 0, "app": 1, "keyword": 2}
    return sorted(
        applicable,
        key=lambda rule: (
            0 if rule["employee_email"] == email else 1,
            priority[rule["match_type"]],
            rule["id"],
        ),
    )


def match_app_hint(app_hint: str, rules: list[dict]) -> dict | None:
    hint = " ".join((app_hint or "").strip().lower().split())
    if not hint:
        return None
    for rule in rules:
        value = rule["normalized_value"]
        if rule["match_type"] == "domain":
            if re.search(rf"(?<![a-z0-9.-]){re.escape(value)}(?![a-z0-9.-])", hint):
                return rule
        elif value in hint:
            return rule
    return None


def rules_for_prompt(rules: list[dict]) -> list[dict]:
    return [
        {
            "id": rule["id"],
            "classification": rule["classification"],
            "match_type": rule["match_type"],
            "value": rule["value"],
            "scope": rule["scope"],
        }
        for rule in rules
    ]
