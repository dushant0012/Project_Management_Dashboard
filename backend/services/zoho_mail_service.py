"""Zoho Mail API helpers for the Inventory Update feed."""
from __future__ import annotations

import html
import re
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable

import requests

from config import settings


INVENTORY_UPDATE_INBOXES = ("sales@thedressoutlet.com", "info@thedressoutlet.com")
INVENTORY_UPDATE_WINDOW_DAYS = 7

_ACCESS_TOKEN: str | None = None
_ACCESS_TOKEN_EXPIRES_AT = 0.0

_IMAGE_EXTS = (
    ".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp",
    ".heic", ".heif", ".svg", ".tif", ".tiff", ".ico",
)


def is_configured() -> bool:
    return bool(settings.ZOHO_ACCOUNT_ID and (settings.ZOHO_ACCESS_TOKEN or (
        settings.ZOHO_CLIENT_ID and settings.ZOHO_CLIENT_SECRET
    )))


def _region() -> str:
    region = (settings.ZOHO_REGION or "com").strip().lower().lstrip(".")
    return region or "com"


def _accounts_base_url() -> str:
    return f"https://accounts.zoho.{_region()}"


def _mail_base_url() -> str:
    return f"https://mail.zoho.{_region()}/api"


def _access_token() -> str:
    global _ACCESS_TOKEN, _ACCESS_TOKEN_EXPIRES_AT
    if settings.ZOHO_ACCESS_TOKEN:
        return settings.ZOHO_ACCESS_TOKEN
    if not (settings.ZOHO_CLIENT_ID and settings.ZOHO_CLIENT_SECRET and settings.ZOHO_REFRESH_TOKEN):
        return _client_credentials_token()
    now = time.time()
    if _ACCESS_TOKEN and now < _ACCESS_TOKEN_EXPIRES_AT - 60:
        return _ACCESS_TOKEN
    resp = requests.post(
        f"{_accounts_base_url()}/oauth/v2/token",
        params={
            "refresh_token": settings.ZOHO_REFRESH_TOKEN,
            "grant_type": "refresh_token",
            "client_id": settings.ZOHO_CLIENT_ID,
            "client_secret": settings.ZOHO_CLIENT_SECRET,
        },
        timeout=20,
    )
    resp.raise_for_status()
    data = resp.json()
    token = data.get("access_token")
    if not token:
        raise RuntimeError(f"Zoho token response did not include access_token: {data}")
    _ACCESS_TOKEN = token
    _ACCESS_TOKEN_EXPIRES_AT = now + int(data.get("expires_in") or 3600)
    return token


def _client_credentials_token() -> str:
    global _ACCESS_TOKEN, _ACCESS_TOKEN_EXPIRES_AT
    now = time.time()
    if _ACCESS_TOKEN and now < _ACCESS_TOKEN_EXPIRES_AT - 60:
        return _ACCESS_TOKEN
    soid = settings.ZOHO_SOID or settings.ZOHO_ACCOUNT_ID
    resp = requests.post(
        f"{_accounts_base_url()}/oauth/v2/token",
        params={
            "client_id": settings.ZOHO_CLIENT_ID,
            "client_secret": settings.ZOHO_CLIENT_SECRET,
            "grant_type": "client_credentials",
            "scope": settings.ZOHO_SCOPE,
            "soid": soid,
        },
        timeout=20,
    )
    resp.raise_for_status()
    data = resp.json()
    token = data.get("access_token")
    if not token:
        raise RuntimeError(f"Zoho client-credentials response did not include access_token: {data}")
    _ACCESS_TOKEN = token
    _ACCESS_TOKEN_EXPIRES_AT = now + int(data.get("expires_in") or 3600)
    return token


def _headers() -> dict[str, str]:
    return {"Authorization": f"Zoho-oauthtoken {_access_token()}", "Accept": "application/json"}


def _get(path: str, params: dict[str, Any] | None = None) -> Any:
    resp = requests.get(f"{_mail_base_url()}{path}", headers=_headers(), params=params or {}, timeout=30)
    resp.raise_for_status()
    return resp.json()


def _payload_data(payload: Any) -> Any:
    if isinstance(payload, dict):
        return payload.get("data") if "data" in payload else payload
    return payload


def _html_to_text(raw: str) -> str:
    if not raw:
        return ""
    text = re.sub(r"<(br|/p|/div|/li)\b[^>]*>", "\n", raw, flags=re.I)
    text = re.sub(r"<[^>]+>", " ", text)
    return html.unescape(re.sub(r"\s+", " ", text)).strip()


def _date_value(msg: dict[str, Any]) -> str:
    for key in ("receivedTime", "received_time", "sentDateInGMT", "sentDate", "date", "receivedDate"):
        value = msg.get(key)
        if value:
            return str(value)
    return ""


def _parse_date(value: str) -> datetime | None:
    if not value:
        return None
    value = str(value).strip()
    if value.isdigit():
        try:
            stamp = int(value)
            if stamp > 10_000_000_000:
                stamp = stamp / 1000
            return datetime.fromtimestamp(stamp, tz=timezone.utc).replace(tzinfo=None)
        except Exception:
            return None
    for fmt in ("%Y-%m-%dT%H:%M:%SZ", "%Y-%m-%dT%H:%M:%S%z", "%Y-%m-%d %H:%M:%S"):
        try:
            parsed = datetime.strptime(value, fmt)
            return parsed.replace(tzinfo=None)
        except Exception:
            pass
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).replace(tzinfo=None)
    except Exception:
        return None


def _email_addr(value: Any) -> str:
    if isinstance(value, dict):
        return str(value.get("address") or value.get("emailAddress") or value.get("email") or value.get("mailId") or value.get("name") or "")
    if isinstance(value, list):
        return ", ".join(_email_addr(v) for v in value if _email_addr(v))
    return str(value or "")


def _message_id(msg: dict[str, Any]) -> str:
    return str(msg.get("messageId") or msg.get("id") or msg.get("mailId") or msg.get("msgId") or "")


def _folder_id(msg: dict[str, Any]) -> str:
    return str(msg.get("folderId") or msg.get("folder_id") or "")


def _attachments(msg: dict[str, Any], detail: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for src in (msg, detail or {}):
        raw = src.get("attachments") or src.get("attachmentInfo") or src.get("attachmentsInfo") or []
        if isinstance(raw, dict):
            raw = list(raw.values())
        if isinstance(raw, list):
            out.extend([a for a in raw if isinstance(a, dict)])
    return out


def _attachment_is_image(att: dict[str, Any]) -> bool:
    name = str(att.get("attachmentName") or att.get("fileName") or att.get("name") or "").lower()
    content_type = str(att.get("contentType") or att.get("content_type") or "").lower()
    return content_type.startswith("image/") or name.endswith(_IMAGE_EXTS)


def _classify_attachments(atts: list[dict[str, Any]], has_attachment_flag: bool) -> tuple[bool, str]:
    if not atts:
        return has_attachment_flag, "doc" if has_attachment_flag else "none"
    return True, "doc" if any(not _attachment_is_image(a) for a in atts) else "image"


def _list_messages(limit: int) -> list[dict[str, Any]]:
    data = _payload_data(_get(
        f"/accounts/{settings.ZOHO_ACCOUNT_ID}/messages/view",
        {"start": 1, "limit": limit},
    ))
    if isinstance(data, list):
        return [m for m in data if isinstance(m, dict)]
    if isinstance(data, dict):
        for key in ("messages", "list", "messageList"):
            value = data.get(key)
            if isinstance(value, list):
                return [m for m in value if isinstance(m, dict)]
    return []


def _message_detail(message_id: str, folder_id: str = "") -> dict[str, Any]:
    params = {"folderId": folder_id} if folder_id else {}
    data = _payload_data(_get(f"/accounts/{settings.ZOHO_ACCOUNT_ID}/messages/{message_id}", params))
    return data if isinstance(data, dict) else {}


def fetch_inventory_update_emails(
    keyword_patterns: Iterable[tuple[str, str]],
    inventory_pattern: str,
    exclude_subject_re: re.Pattern[str],
    exclude_order_re: re.Pattern[str],
    inboxes: Iterable[str] = INVENTORY_UPDATE_INBOXES,
    window_days: int = INVENTORY_UPDATE_WINDOW_DAYS,
    limit: int = 200,
) -> dict[str, Any]:
    if not is_configured():
        return {"emails": [], "error": "Zoho Mail is not configured"}

    cutoff = datetime.utcnow() - timedelta(days=window_days)
    inbox_set = {i.lower() for i in inboxes if i}
    compiled = [(name, re.compile(pattern, re.I)) for name, pattern in keyword_patterns]
    inv_re = re.compile(inventory_pattern, re.I)
    emails: list[dict[str, Any]] = []

    for msg in _list_messages(limit):
        msg_id = _message_id(msg)
        if not msg_id:
            continue
        detail: dict[str, Any] = {}
        try:
            detail = _message_detail(msg_id, _folder_id(msg))
        except Exception:
            detail = {}

        subject = str(detail.get("subject") or msg.get("subject") or "")
        body = _html_to_text(str(
            detail.get("content")
            or detail.get("htmlContent")
            or detail.get("summary")
            or detail.get("body")
            or msg.get("summary")
            or msg.get("snippet")
            or ""
        ))
        blob = f"{subject}\n{body}"
        if exclude_subject_re.search(subject) or exclude_order_re.search(blob):
            continue

        received = _date_value(detail) or _date_value(msg)
        parsed_date = _parse_date(received)
        if parsed_date and parsed_date < cutoff:
            continue

        to_addr = _email_addr(
            detail.get("toAddress")
            or detail.get("toAddressList")
            or msg.get("toAddress")
            or msg.get("toAddressList")
        )
        if inbox_set and to_addr and not any(inbox in to_addr.lower() for inbox in inbox_set):
            continue

        matched = [name for name, rx in compiled if rx.search(blob)]
        inv_mention = bool(inv_re.search(blob))
        atts = _attachments(msg, detail)
        has_flag = bool(
            msg.get("hasAttachment")
            or msg.get("hasAttachments")
            or detail.get("hasAttachment")
            or detail.get("hasAttachments")
            or atts
        )
        has_att, kind = _classify_attachments(atts, has_flag)
        has_doc = kind == "doc"
        if not (has_doc or inv_mention or matched):
            continue

        categories: list[str] = []
        if has_doc:
            categories.append("inventory")
        if matched:
            categories.append("new_update")

        emails.append({
            "ticket_id": f"zoho:{msg_id}",
            "source": "zoho",
            "subject": subject,
            "from": _email_addr(detail.get("fromAddress") or msg.get("fromAddress") or msg.get("sender")),
            "to": to_addr,
            "date": received,
            "status": str(detail.get("status") or msg.get("status") or "Zoho Mail"),
            "has_attachments": has_att,
            "attachment_kind": kind,
            "matched_keywords": matched,
            "inventory_mention": inv_mention,
            "categories": categories,
            "snippet": body[:220],
            "designer": "",
        })

    return {"emails": emails}
