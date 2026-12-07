"""Read-only MCP access to the Customer Master Work tab: reach-out logs,
a per-person scoreboard and each account's contact preference.

Nothing here writes. Backup contacts are reported as yes/no only, never their values.
"""
from __future__ import annotations

import json
from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone
from typing import Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from database import get_db

TOOL_NAME = "customer_reach_outs_data"
DEFAULT_TZ = "America/New_York"
MAX_DAYS = 366
_LINK_FIELDS = {
    "second_email": "has_second_email", "second_phone": "has_second_phone",
    "instagram_link": "has_instagram", "website_link": "has_website",
    "facebook_link": "has_facebook", "tiktok_link": "has_tiktok", "other_link": "has_other_link",
}


class ReachOutQuery(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["log", "scoreboard", "contacts"] = "log"
    since: date | None = None
    until: date | None = None
    timezone: str = DEFAULT_TZ
    author: str | None = Field(default=None, max_length=200)
    channel: str | None = Field(default=None, max_length=100)
    worked: bool | None = None
    store: str | None = Field(default=None, max_length=50)
    customer_id: int | None = Field(default=None, gt=0)
    customer_ids: list[int] | None = Field(default=None, min_length=1, max_length=200)
    customer: str | None = Field(default=None, min_length=2, max_length=200)
    include_notes: bool = True
    limit: int = Field(default=100, ge=1, le=500)
    offset: int = Field(default=0, ge=0)

    @model_validator(mode="after")
    def _check(self):
        try:
            ZoneInfo(self.timezone)
        except Exception as exc:
            raise ValueError(f"Unknown timezone: {self.timezone}") from exc
        if self.since and self.until and self.since > self.until:
            raise ValueError("since must be on or before until")
        if self.mode == "contacts" and not (self.customer_id or self.customer_ids or self.customer):
            raise ValueError("contacts mode needs customer_id, customer_ids or customer")
        return self


def tool_schema() -> dict:
    return {
        "name": TOOL_NAME,
        "description": (
            "READ-ONLY. Customer Master Work tab reach-out logs (wholesale and retail accounts in TDO DB). "
            "mode=log: who reached out to which customer, when, by which channel, whether it went through, "
            "outcome and notes. mode=scoreboard: per person per day counts (total, went through, unique "
            "customers, by channel) for a date range, e.g. who did their daily wake-ups. mode=contacts: an "
            "account's communication preference, backup contacts as yes/no (second email/phone, Instagram, "
            "website, Facebook, TikTok, other) and its last reach-out. Dates are calendar days in `timezone` "
            "(default America/New_York); without since/until the last 7 days are used. Nothing is ever changed."
        ),
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
        "inputSchema": {
            "type": "object",
            "properties": {
                "mode": {"type": "string", "enum": ["log", "scoreboard", "contacts"], "description": "Default log."},
                "since": {"type": "string", "format": "date", "description": "First day, YYYY-MM-DD (inclusive)."},
                "until": {"type": "string", "format": "date", "description": "Last day, YYYY-MM-DD (inclusive)."},
                "timezone": {"type": "string", "description": "IANA timezone for day boundaries. Default America/New_York."},
                "author": {"type": "string", "description": "Who reached out (exact name, case-insensitive)."},
                "channel": {"type": "string", "description": "Channel key or label, e.g. instagram, email, phone, whatsapp, website_form, sms."},
                "worked": {"type": "boolean", "description": "Only entries that went through (true) or did not (false)."},
                "store": {"type": "string", "description": "Customer store, e.g. FAIRE, IA, KOS, WDO."},
                "customer_id": {"type": "integer", "description": "Customer Master id."},
                "customer_ids": {"type": "array", "items": {"type": "integer"}, "maxItems": 200, "description": "Several Customer Master ids (contacts mode)."},
                "customer": {"type": "string", "description": "Customer or company name contains this text."},
                "include_notes": {"type": "boolean", "description": "log mode: include the free-text notes. Default true."},
                "limit": {"type": "integer", "minimum": 1, "maximum": 500, "description": "Rows per page. Default 100."},
                "offset": {"type": "integer", "minimum": 0, "description": "Paging offset."},
            },
            "additionalProperties": False,
        },
    }


def _range(q: ReachOutQuery) -> tuple[date, date, str, str]:
    tz = ZoneInfo(q.timezone)
    until = q.until or datetime.now(tz).date()
    since = q.since or (until - timedelta(days=6))
    if (until - since).days >= MAX_DAYS:
        raise ValueError(f"Date range is limited to {MAX_DAYS} days")
    # SQLite julianday() honours each stored timestamp's own UTC offset.
    start = datetime.combine(since, time.min, tz).astimezone(timezone.utc)
    end = datetime.combine(until + timedelta(days=1), time.min, tz).astimezone(timezone.utc)
    return since, until, start.strftime("%Y-%m-%d %H:%M:%S"), end.strftime("%Y-%m-%d %H:%M:%S")


def _labels(conn) -> tuple[dict, dict]:
    from services.customer_reach_outs import CHANNELS
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    channels = dict(CHANNELS)
    if "customer_reach_out_channels" in tables:
        channels.update({r["key"]: r["label"] for r in conn.execute("SELECT key, label FROM customer_reach_out_channels")})
    outcomes = {"replied": "Replied", "sent_info": "Sent Info", "requested_info": "Requested Info",
                "no_response": "No Response", "no_answer": "No Answer"}
    if "customer_reach_out_outcomes" in tables:
        outcomes.update({r["key"]: r["label"] for r in conn.execute("SELECT key, label FROM customer_reach_out_outcomes")})
    return channels, outcomes


def _channel_key(value: str, channels: dict) -> str:
    value = value.strip()
    for key, label in channels.items():
        if value.casefold() in (key.casefold(), str(label).casefold()):
            return key
    return value.lower()


def _filters(q: ReachOutQuery, conn, channels: dict) -> tuple[str, list]:
    since, until, start, end = _range(q)
    where = ["julianday(ro.occurred_at) >= julianday(?)", "julianday(ro.occurred_at) < julianday(?)"]
    args: list = [start, end]
    if q.author:
        where.append("ro.author_name = ? COLLATE NOCASE")
        args.append(q.author.strip())
    if q.channel:
        where.append("ro.channel = ?")
        args.append(_channel_key(q.channel, channels))
    if q.worked is not None:
        where.append("ro.worked = ?")
        args.append(int(q.worked))
    if q.store:
        where.append("cm.store = ? COLLATE NOCASE")
        args.append(q.store.strip())
    if q.customer_id:
        where.append("ro.customer_id = ?")
        args.append(q.customer_id)
    if q.customer:
        like = f"%{q.customer.strip()}%"
        where.append("(cm.customer_name LIKE ? OR cm.customer_company LIKE ? OR ro.customer_key LIKE ?)")
        args += [like, like, like]
    return " AND ".join(where), args


_FROM = "FROM customer_reach_outs ro LEFT JOIN customer_master cm ON cm.id = ro.customer_id"


def _local_day(stamp: str, tz: ZoneInfo) -> str:
    try:
        moment = datetime.fromisoformat(stamp.replace("Z", "+00:00").replace(" ", "T", 1))
    except ValueError:
        return stamp[:10]
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(tz).date().isoformat()


def _log(q: ReachOutQuery, conn) -> dict:
    channels, outcomes = _labels(conn)
    since, until, _, _ = _range(q)
    where, args = _filters(q, conn, channels)
    total = conn.execute(f"SELECT COUNT(*) {_FROM} WHERE {where}", args).fetchone()[0]
    rows = conn.execute(f"""SELECT ro.id, ro.occurred_at, ro.author_name, ro.channel, ro.worked, ro.outcome,
            ro.notes, ro.customer_id, ro.customer_key, cm.customer_name, cm.customer_company, cm.store
        {_FROM} WHERE {where}
        ORDER BY julianday(ro.occurred_at) DESC, ro.id DESC LIMIT ? OFFSET ?""", [*args, q.limit, q.offset]).fetchall()
    tz = ZoneInfo(q.timezone)
    entries = []
    for r in rows:
        entry = {
            "id": r["id"], "occurred_at": r["occurred_at"], "day": _local_day(r["occurred_at"], tz),
            "reached_out_by": r["author_name"], "channel": channels.get(r["channel"], r["channel"]),
            "went_through": bool(r["worked"]), "outcome": outcomes.get(r["outcome"] or "", r["outcome"] or ""),
            "customer_id": r["customer_id"], "customer_name": r["customer_name"] or r["customer_key"],
            "company": r["customer_company"], "store": r["store"],
            "customer_verified": r["customer_id"] is not None,
        }
        if q.include_notes:
            entry["notes"] = r["notes"] or ""
        entries.append(entry)
    return {"mode": "log", "since": since.isoformat(), "until": until.isoformat(), "timezone": q.timezone,
            "total": total, "limit": q.limit, "offset": q.offset,
            "has_more": q.offset + len(entries) < total, "entries": entries}


def _scoreboard(q: ReachOutQuery, conn) -> dict:
    channels, _ = _labels(conn)
    since, until, _, _ = _range(q)
    where, args = _filters(q, conn, channels)
    tz = ZoneInfo(q.timezone)
    rows = conn.execute(f"""SELECT ro.occurred_at, ro.author_name, ro.channel, ro.worked,
            COALESCE(CAST(ro.customer_id AS TEXT), 'name:' || ro.customer_key) AS who
        {_FROM} WHERE {where}""", args).fetchall()
    board: dict = defaultdict(lambda: {"total": 0, "went_through": 0, "customers": set(), "by_channel": defaultdict(int)})
    for r in rows:
        cell = board[(r["author_name"], _local_day(r["occurred_at"], tz))]
        cell["total"] += 1
        cell["went_through"] += int(bool(r["worked"]))
        cell["customers"].add(r["who"])
        cell["by_channel"][channels.get(r["channel"], r["channel"])] += 1
    people: dict = defaultdict(lambda: {"total": 0, "went_through": 0, "days": []})
    for (author, day), cell in sorted(board.items(), key=lambda kv: (kv[0][0].casefold(), kv[0][1])):
        person = people[author]
        person["total"] += cell["total"]
        person["went_through"] += cell["went_through"]
        person["days"].append({"day": day, "total": cell["total"], "went_through": cell["went_through"],
                               "unique_customers": len(cell["customers"]), "by_channel": dict(cell["by_channel"])})
    return {"mode": "scoreboard", "since": since.isoformat(), "until": until.isoformat(), "timezone": q.timezone,
            "total_entries": len(rows),
            "people": [{"reached_out_by": name, **data} for name, data in sorted(people.items(), key=lambda kv: -kv[1]["total"])]}


def _contacts(q: ReachOutQuery, conn) -> dict:
    channels, _ = _labels(conn)
    where, args = [], []
    ids = [*(q.customer_ids or []), *([q.customer_id] if q.customer_id else [])]
    if ids:
        where.append(f"cm.id IN ({','.join('?' for _ in ids)})")
        args += ids
    if q.customer:
        like = f"%{q.customer.strip()}%"
        where.append("(cm.customer_name LIKE ? OR cm.customer_company LIKE ?)")
        args += [like, like]
    if q.store:
        where.append("cm.store = ? COLLATE NOCASE")
        args.append(q.store.strip())
    sql_where = " AND ".join(where)
    total = conn.execute(f"SELECT COUNT(*) FROM customer_master cm WHERE {sql_where}", args).fetchone()[0]
    rows = conn.execute(f"""SELECT cm.id, cm.store, cm.customer_name,
            COALESCE(NULLIF(TRIM(cm.customer_company_override), ''), cm.customer_company) AS company,
            cm.communication_preference, cm.customer_links,
            (SELECT COUNT(*) FROM customer_reach_outs ro WHERE ro.customer_id = cm.id) AS reach_out_count,
            (SELECT ro.occurred_at FROM customer_reach_outs ro WHERE ro.customer_id = cm.id
                ORDER BY julianday(ro.occurred_at) DESC, ro.id DESC LIMIT 1) AS last_reach_out_at,
            (SELECT ro.channel FROM customer_reach_outs ro WHERE ro.customer_id = cm.id
                ORDER BY julianday(ro.occurred_at) DESC, ro.id DESC LIMIT 1) AS last_channel
        FROM customer_master cm WHERE {sql_where}
        ORDER BY cm.customer_name COLLATE NOCASE, cm.store, cm.id LIMIT ? OFFSET ?""", [*args, q.limit, q.offset]).fetchall()
    accounts = []
    for r in rows:
        try:
            links = json.loads(r["customer_links"] or "{}")
        except (TypeError, ValueError):
            links = {}
        if not isinstance(links, dict):
            links = {}
        accounts.append({
            "customer_id": r["id"], "store": r["store"], "customer_name": r["customer_name"], "company": r["company"],
            "communication_preference": [v.strip() for v in (r["communication_preference"] or "").split(",") if v.strip()],
            "backup_contacts": {flag: bool(str(links.get(field) or "").strip()) for field, flag in _LINK_FIELDS.items()},
            "reach_out_count": r["reach_out_count"], "last_reach_out_at": r["last_reach_out_at"],
            "last_channel": channels.get(r["last_channel"], r["last_channel"]) if r["last_channel"] else None,
        })
    return {"mode": "contacts", "total": total, "limit": q.limit, "offset": q.offset,
            "has_more": q.offset + len(accounts) < total, "accounts": accounts}


def read(arguments: dict | None) -> dict:
    try:
        q = ReachOutQuery.model_validate(arguments or {})
    except ValidationError as exc:
        raise ValueError(f"Invalid {TOOL_NAME} arguments: {exc.errors(include_url=False)}") from None
    with get_db() as conn:
        exists = conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='customer_reach_outs'").fetchone()
        if not exists:
            return {"mode": q.mode, "available": False, "note": "No reach-out log table in this database yet."}
        conn.execute("PRAGMA query_only = ON")
        try:
            handler = {"log": _log, "scoreboard": _scoreboard, "contacts": _contacts}[q.mode]
            payload = handler(q, conn)
        finally:
            conn.execute("PRAGMA query_only = OFF")
    payload["tool"] = TOOL_NAME
    payload["read_only"] = True
    return payload
