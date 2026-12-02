"""Business logic for secure StyleHub-to-Canva placement requests."""
from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import secrets
import socket
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse
from uuid import uuid4

import jwt
from fastapi import HTTPException

from config import settings
from database import get_db
from services.canva_placement_schema import init_canva_placement_schema
from services.canva_service import get_canva_design
from services.stylehub_assets_service import asset_metadata, get_asset_row
from services.stylehub_r2_service import create_read_url, ensure_canva_thumbnail, open_object

FINAL_REQUEST_STATUSES = {"completed", "completed_with_errors", "failed", "expired", "cancelled"}
FINAL_ITEM_STATUSES = {"placed", "failed", "ambiguous", "skipped"}
SUPPORTED_MIME_TYPES = {"image/jpeg", "image/png", "image/webp"}


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(value: datetime) -> str:
    return value.isoformat()


def _hash_secret(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _issue_claim_capability(
    *, request_id: str, design_id: str, canva_user_id: str, canva_brand_id: str
) -> tuple[str, datetime]:
    expires_at = _now() + timedelta(seconds=settings.CANVA_PLACEMENT_CAPABILITY_TTL_SECONDS)
    token = jwt.encode(
        {
            "purpose": "canva-placement-claim",
            "request_id": request_id,
            "design_id": design_id,
            "canva_user_id": canva_user_id,
            "canva_brand_id": canva_brand_id,
            "jti": uuid4().hex,
            "exp": expires_at,
        },
        settings.SECRET_KEY,
        algorithm="HS256",
    )
    return token, expires_at


def _verify_claim_capability(
    token: str, *, request_id: str, design_id: str, canva_user_id: str, canva_brand_id: str
) -> None:
    try:
        payload = jwt.decode(token, settings.SECRET_KEY, algorithms=["HS256"])
    except jwt.ExpiredSignatureError as exc:
        raise HTTPException(status_code=410, detail="Placement claim capability has expired") from exc
    except jwt.PyJWTError as exc:
        raise HTTPException(status_code=401, detail="Invalid placement claim") from exc
    expected = {
        "purpose": "canva-placement-claim",
        "request_id": request_id,
        "design_id": design_id,
        "canva_user_id": canva_user_id,
        "canva_brand_id": canva_brand_id,
    }
    if any(payload.get(key) != value for key, value in expected.items()):
        raise HTTPException(status_code=401, detail="Invalid placement claim")


def _request_fingerprint(user_id: int, asset_ids: list[str], design_id: str) -> str:
    payload = json.dumps(
        {"user_id": user_id, "asset_ids": asset_ids, "design_id": design_id},
        separators=(",", ":"),
        sort_keys=True,
    )
    return _hash_secret(payload)


def _normalized_mime_type(asset: dict) -> str:
    mime_type = str(asset.get("mime_type") or "").split(";", 1)[0].lower().strip()
    if mime_type in SUPPORTED_MIME_TYPES:
        return mime_type
    filename = str(asset.get("original_filename") or "").lower()
    if filename.endswith((".jpg", ".jpeg")):
        return "image/jpeg"
    if filename.endswith(".png"):
        return "image/png"
    if filename.endswith(".webp"):
        return "image/webp"
    raise HTTPException(status_code=422, detail=f"Unsupported Canva image type for asset '{asset.get('id')}'")


def _validate_public_https_url(value: str) -> str:
    try:
        parsed = urlparse(value)
        if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
            raise ValueError
        addresses = {item[4][0] for item in socket.getaddrinfo(parsed.hostname, parsed.port or 443)}
        if not addresses:
            raise ValueError
        for address in addresses:
            ip = ipaddress.ip_address(address)
            if not ip.is_global:
                raise ValueError
    except (ValueError, OSError):
        raise HTTPException(status_code=422, detail="External asset URL is not a public HTTPS resource")
    return value


def _load_request(conn, request_id: str):
    return conn.execute(
        "SELECT * FROM canva_placement_requests WHERE id = ?", (request_id,)
    ).fetchone()


def _load_items(conn, request_id: str):
    return conn.execute(
        """SELECT i.*, a.display_name, a.asset_type, a.vendor, a.created_at,
                  s.style_number, s.vendor AS style_vendor
           FROM canva_placement_items i
           LEFT JOIN stylehub_assets a ON a.id=i.stylehub_asset_id
           LEFT JOIN stylehub_styles s ON s.id=a.style_id
           WHERE i.placement_request_id = ? ORDER BY i.ordinal""",
        (request_id,),
    ).fetchall()


def _counts(items) -> dict[str, int]:
    counts = {name: 0 for name in ("pending", "inserting", "placed", "failed", "ambiguous", "skipped")}
    for item in items:
        status = str(item["status"])
        if status in counts:
            counts[status] += 1
    return counts


def _expire_request(conn, request) -> object:
    now = _now()
    if request["status"] == "pending" and datetime.fromisoformat(request["claim_expires_at"]) <= now:
        conn.execute(
            "UPDATE canva_placement_requests SET status='expired', updated_at=? WHERE id=? AND status='pending'",
            (_iso(now), request["id"]),
        )
        return _load_request(conn, request["id"])
    if request["status"] in {"claimed", "processing"} and request["session_expires_at"]:
        if datetime.fromisoformat(request["session_expires_at"]) <= now:
            conn.execute(
                """UPDATE canva_placement_items
                   SET status='ambiguous', completed_at=?, error_code='SESSION_EXPIRED',
                       error_message='Placement session expired while insertion was in progress'
                   WHERE placement_request_id=? AND status='inserting'""",
                (_iso(now), request["id"]),
            )
            items = _load_items(conn, request["id"])
            counts = _counts(items)
            terminal = "completed_with_errors" if counts["placed"] else "failed"
            conn.execute(
                """UPDATE canva_placement_requests
                   SET status=?, completed_at=?, updated_at=?, error_code='SESSION_EXPIRED',
                       error_message='Placement session expired'
                   WHERE id=? AND status IN ('claimed','processing')""",
                (terminal, _iso(now), _iso(now), request["id"]),
            )
            return _load_request(conn, request["id"])
    return request


def create_placement_request(
    *, user_id: int, asset_ids: list[str], destination_design_id: str, idempotency_key: str | None
) -> dict:
    init_canva_placement_schema()
    if not asset_ids:
        raise HTTPException(status_code=422, detail="Select at least one StyleHub asset")
    if len(asset_ids) > settings.CANVA_PLACEMENT_MAX_ASSETS:
        raise HTTPException(
            status_code=422,
            detail=f"A Canva placement can contain at most {settings.CANVA_PLACEMENT_MAX_ASSETS} assets",
        )
    if len(set(asset_ids)) != len(asset_ids):
        raise HTTPException(status_code=422, detail="Duplicate asset IDs are not allowed")
    clean_design_id = destination_design_id.strip()
    if not clean_design_id or len(clean_design_id) > 200:
        raise HTTPException(status_code=422, detail="A valid destination design is required")

    assets = []
    for asset_id in asset_ids:
        asset = get_asset_row(asset_id)
        if asset.get("media_type") != "image":
            raise HTTPException(status_code=422, detail=f"Asset '{asset_id}' is not an image")
        asset["normalized_mime_type"] = _normalized_mime_type(asset)
        assets.append(asset)

    design = get_canva_design(clean_design_id)
    design_types = [str(value).lower() for value in design.get("design_types") or []]
    if not any("whiteboard" in value for value in design_types):
        raise HTTPException(status_code=422, detail="The selected Canva design is not a Whiteboard")

    now = _now()
    fingerprint = _request_fingerprint(user_id, asset_ids, clean_design_id)
    idempotency_hash = _hash_secret(idempotency_key.strip()) if idempotency_key else None
    if idempotency_hash:
        with get_db() as conn:
            existing = conn.execute(
                "SELECT * FROM canva_placement_requests WHERE idempotency_key_hash = ?",
                (idempotency_hash,),
            ).fetchone()
            if existing:
                if existing["request_fingerprint"] != fingerprint or int(existing["created_by"]) != user_id:
                    raise HTTPException(status_code=409, detail="Idempotency key was already used for another request")
                return _creation_response(existing, replayed=True)

    request_id = f"plr_{uuid4().hex}"
    claim_expires_at = now + timedelta(seconds=settings.CANVA_PLACEMENT_CLAIM_TTL_SECONDS)
    try:
        with get_db() as conn:
            conn.execute(
                """INSERT INTO canva_placement_requests(
                       id, created_by, destination_design_id, destination_design_title,
                       destination_design_type, status, claim_token_hash, claim_expires_at,
                       idempotency_key_hash, request_fingerprint, created_at, updated_at
                   ) VALUES(?,?,?,?,?,'pending',?,?,?,?,?,?)""",
                (
                    request_id, user_id, clean_design_id, design["title"], "whiteboard",
                    _hash_secret(secrets.token_urlsafe(32)), _iso(claim_expires_at), idempotency_hash,
                    fingerprint, _iso(now), _iso(now),
                ),
            )
            conn.executemany(
                """INSERT INTO canva_placement_items(
                       id, placement_request_id, stylehub_asset_id, original_asset_id,
                       ordinal, filename, media_type, mime_type, byte_size, status
                   ) VALUES(?,?,?,?,?,?,?,?,?,'pending')""",
                [
                    (
                        f"pli_{uuid4().hex}", request_id, asset["id"], asset["id"], ordinal,
                        asset["original_filename"], "image", asset["normalized_mime_type"],
                        int(asset.get("byte_size") or 0),
                    )
                    for ordinal, asset in enumerate(assets)
                ],
            )
            created = _load_request(conn, request_id)
    except Exception as exc:
        if idempotency_hash and "UNIQUE" in str(exc).upper():
            with get_db() as conn:
                existing = conn.execute(
                    "SELECT * FROM canva_placement_requests WHERE idempotency_key_hash = ?",
                    (idempotency_hash,),
                ).fetchone()
            if existing and existing["request_fingerprint"] == fingerprint and int(existing["created_by"]) == user_id:
                return _creation_response(existing, replayed=True)
        raise
    return _creation_response(created, replayed=False, edit_url=design.get("edit_url"))


def _creation_response(request, *, replayed: bool, edit_url: str | None = None) -> dict:
    with get_db() as conn:
        asset_count = conn.execute(
            "SELECT COUNT(*) FROM canva_placement_items WHERE placement_request_id=?",
            (request["id"],),
        ).fetchone()[0]
    return {
        "request_id": request["id"],
        "status": request["status"],
        "destination": {
            "design_id": request["destination_design_id"],
            "title": request["destination_design_title"],
            "edit_url": edit_url,
        },
        "asset_count": int(asset_count),
        "claim_expires_at": request["claim_expires_at"],
        "replayed": replayed,
    }


def discover_pending_placement(
    *, design_id: str, canva_user_id: str, canva_brand_id: str
) -> dict:
    """Bind and expose the oldest pending request for the verified Canva context.

    The returned capability is short-lived and is replaced on each discovery. It
    is never created by, or exposed to, the StyleHub browser.
    """
    init_canva_placement_schema()
    now = _now()
    now_iso = _iso(now)
    with get_db() as conn:
        conn.execute(
            """UPDATE canva_placement_requests
               SET status='expired', updated_at=?
               WHERE status='pending' AND claim_expires_at <= ?""",
            (now_iso, now_iso),
        )
        request = conn.execute(
            """SELECT * FROM canva_placement_requests
               WHERE destination_design_id=? AND status='pending'
                 AND claim_expires_at > ?
                 AND ((canva_user_id IS NULL AND canva_brand_id IS NULL)
                      OR (canva_user_id=? AND canva_brand_id=?))
               ORDER BY created_at ASC LIMIT 1""",
            (design_id, now_iso, canva_user_id, canva_brand_id),
        ).fetchone()
        if not request:
            return {"request": None}
        cursor = conn.execute(
            """UPDATE canva_placement_requests
               SET canva_user_id=?, canva_brand_id=?, updated_at=?
               WHERE id=? AND status='pending'
                 AND ((canva_user_id IS NULL AND canva_brand_id IS NULL)
                      OR (canva_user_id=? AND canva_brand_id=?))""",
            (
                canva_user_id, canva_brand_id, now_iso, request["id"],
                canva_user_id, canva_brand_id,
            ),
        )
        if cursor.rowcount != 1:
            raise HTTPException(status_code=409, detail="Pending placement changed; refresh the app")
        items = _load_items(conn, request["id"])
    capability, capability_expires_at = _issue_claim_capability(
        request_id=request["id"], design_id=design_id,
        canva_user_id=canva_user_id, canva_brand_id=canva_brand_id,
    )
    return {
        "request": {
            "request_id": request["id"],
            "destination_design_id": design_id,
            "destination_title": request["destination_design_title"],
            "asset_count": len(items),
            "items": [
                {"item_id": item["id"], "filename": item["filename"], "status": item["status"],
                 **asset_metadata(item)}
                for item in items
            ],
            "claim_capability": capability,
            "claim_capability_expires_at": _iso(capability_expires_at),
        }
    }


def get_placement_status(request_id: str, *, user: dict) -> dict:
    init_canva_placement_schema()
    with get_db() as conn:
        request = _load_request(conn, request_id)
        if not request:
            raise HTTPException(status_code=404, detail="Placement request not found")
        if int(request["created_by"]) != int(user.get("id") or 0) and str(user.get("role")) not in {"admin", "manager", "owner"}:
            raise HTTPException(status_code=403, detail="You cannot access this placement request")
        request = _expire_request(conn, request)
        items = _load_items(conn, request_id)
        counts = _counts(items)
        return {
            "request_id": request_id,
            "status": request["status"],
            "destination": {
                "design_id": request["destination_design_id"],
                "title": request["destination_design_title"],
            },
            "total": len(items),
            **counts,
            "items": [
                {
                    "item_id": item["id"], "asset_id": item["original_asset_id"],
                    "filename": item["filename"], "status": item["status"],
                    **asset_metadata(item),
                    "error_code": item["error_code"], "error_message": item["error_message"],
                }
                for item in items
            ],
        }


def _thumbnail_url(object_key: str, public_base_url: str, expires: int) -> str:
    expires_at = _now() + timedelta(seconds=expires)
    token = jwt.encode(
        {"purpose": "canva-placement-thumbnail", "object_key": object_key, "exp": expires_at},
        settings.SECRET_KEY,
        algorithm="HS256",
    )
    base = public_base_url.rstrip("/")
    return _validate_public_https_url(
        f"{base}/api/v1/canva/sdk/placement-requests/thumbnails/{token}"
    )

def open_canva_thumbnail(token: str) -> dict:
    try:
        payload = jwt.decode(token, settings.SECRET_KEY, algorithms=["HS256"])
    except jwt.ExpiredSignatureError as exc:
        raise HTTPException(status_code=410, detail="Canva thumbnail URL has expired") from exc
    except jwt.PyJWTError as exc:
        raise HTTPException(status_code=404, detail="Canva thumbnail is unavailable") from exc
    object_key = str(payload.get("object_key") or "")
    if (
        payload.get("purpose") != "canva-placement-thumbnail"
        or not object_key.startswith(f"{settings.STYLEHUB_R2_PREFIX}/")
        or not object_key.endswith(".canva-thumbnail.jpg")
    ):
        raise HTTPException(status_code=404, detail="Canva thumbnail is unavailable")
    return open_object(object_key)


def _asset_payload(
    item, session_expires_at: str, public_base_url: str | None = None
) -> dict | None:
    try:
        asset = get_asset_row(item["stylehub_asset_id"])
        mime_type = _normalized_mime_type(asset)
        remaining = max(60, int((datetime.fromisoformat(session_expires_at) - _now()).total_seconds()))
        if asset.get("object_key"):
            url = create_read_url(
                asset["object_key"],
                asset["original_filename"],
                expires=min(900, remaining),
            )

            thumbnail_key = ensure_canva_thumbnail(asset["object_key"])

            thumbnail_url = (
                _thumbnail_url(
                    thumbnail_key,
                    public_base_url,
                    min(900, remaining),
                )
                if public_base_url
                else create_read_url(
                    thumbnail_key,
                    f"{asset['original_filename']}.jpg",
                    expires=min(900, remaining),
                )
            )
        else:
            url = _validate_public_https_url(str(asset.get("external_url") or ""))
            thumbnail_url = url
        metadata = asset_metadata(asset)
        return {
            "item_id": item["id"], "asset_id": item["original_asset_id"],
            "filename": item["filename"], "media_type": "image", "mime_type": mime_type,
            "byte_size": int(item["byte_size"] or 0), "url": url, "thumbnail_url": thumbnail_url,
            **metadata,
            "alt_text": metadata["assetName"] or item["filename"],
            "ai_disclosure": "none", "ordinal": int(item["ordinal"]),
        }
    except HTTPException as exc:
        with get_db() as conn:
            conn.execute(
                """UPDATE canva_placement_items SET status='failed', completed_at=?,
                   error_code='ASSET_UNAVAILABLE', error_message=? WHERE id=? AND status='pending'""",
                (_iso(_now()), str(exc.detail)[:500], item["id"]),
            )
        return None


def claim_placement_request(
    *, request_id: str, claim_token: str, design_id: str, canva_user_id: str,
    canva_brand_id: str, public_base_url: str | None = None,
) -> dict:
    init_canva_placement_schema()
    if not claim_token or len(claim_token) > 2048:
        raise HTTPException(status_code=401, detail="Invalid placement claim")
    _verify_claim_capability(
        claim_token, request_id=request_id, design_id=design_id,
        canva_user_id=canva_user_id, canva_brand_id=canva_brand_id,
    )
    now = _now()
    session_token = secrets.token_urlsafe(32)
    session_expires_at = now + timedelta(seconds=settings.CANVA_PLACEMENT_SESSION_TTL_SECONDS)
    with get_db() as conn:
        request = _load_request(conn, request_id)
        if not request:
            raise HTTPException(status_code=404, detail="Placement request not found")
        request = _expire_request(conn, request)
        if request["destination_design_id"] != design_id:
            raise HTTPException(status_code=409, detail="Open the selected Canva Whiteboard before claiming")
        if request["status"] == "expired":
            raise HTTPException(status_code=410, detail="Placement request has expired")
        if request["status"] != "pending" or request["claim_consumed_at"]:
            raise HTTPException(status_code=409, detail="Placement request has already been claimed")
        if request["canva_user_id"] != canva_user_id or request["canva_brand_id"] != canva_brand_id:
            raise HTTPException(status_code=403, detail="Canva identity does not match this placement")
        cursor = conn.execute(
            """UPDATE canva_placement_requests
               SET status='claimed', claim_consumed_at=?, session_token_hash=?,
                   session_expires_at=?, canva_user_id=?, canva_brand_id=?, claimed_at=?, updated_at=?
               WHERE id=? AND status='pending' AND claim_consumed_at IS NULL
                 AND claim_expires_at > ?""",
            (
                _iso(now), _hash_secret(session_token), _iso(session_expires_at), canva_user_id,
                canva_brand_id, _iso(now), _iso(now), request_id, _iso(now),
            ),
        )
        if cursor.rowcount != 1:
            raise HTTPException(status_code=409, detail="Placement request has already been claimed")
        items = _load_items(conn, request_id)

    assets = [
        payload
        for item in items
        if (payload := _asset_payload(item, _iso(session_expires_at), public_base_url))
    ]
    return {
        "request_id": request_id,
        "status": "claimed",
        "destination_design_id": design_id,
        "session_token": session_token,
        "session_expires_at": _iso(session_expires_at),
        "assets": assets,
    }


def _authorize_session(
    *, request_id: str, session_token: str, design_id: str, canva_user_id: str, canva_brand_id: str
):
    if not session_token or len(session_token) > 256:
        raise HTTPException(status_code=401, detail="Invalid placement session")
    with get_db() as conn:
        request = _load_request(conn, request_id)
        if not request:
            raise HTTPException(status_code=404, detail="Placement request not found")
        request = _expire_request(conn, request)
        if request["destination_design_id"] != design_id:
            raise HTTPException(status_code=409, detail="Current Canva design does not match this placement")
        if request["canva_user_id"] != canva_user_id or request["canva_brand_id"] != canva_brand_id:
            raise HTTPException(status_code=403, detail="Canva identity does not match this placement")
        if not request["session_token_hash"] or not hmac.compare_digest(
            request["session_token_hash"], _hash_secret(session_token)
        ):
            raise HTTPException(status_code=401, detail="Invalid placement session")
        if request["status"] in FINAL_REQUEST_STATUSES:
            return request
        if datetime.fromisoformat(request["session_expires_at"]) <= _now():
            raise HTTPException(status_code=410, detail="Placement session has expired")
        return request


def start_item(
    *, request_id: str, item_id: str, attempt_id: str, session_token: str,
    design_id: str, canva_user_id: str, canva_brand_id: str,
) -> dict:
    if not attempt_id or len(attempt_id) > 200:
        raise HTTPException(status_code=422, detail="A valid attempt ID is required")
    request = _authorize_session(
        request_id=request_id, session_token=session_token, design_id=design_id,
        canva_user_id=canva_user_id, canva_brand_id=canva_brand_id,
    )
    if request["status"] in FINAL_REQUEST_STATUSES:
        raise HTTPException(status_code=409, detail="Placement request is already finished")
    now = _iso(_now())
    with get_db() as conn:
        item = conn.execute(
            "SELECT * FROM canva_placement_items WHERE id=? AND placement_request_id=?",
            (item_id, request_id),
        ).fetchone()
        if not item:
            raise HTTPException(status_code=404, detail="Placement item not found")
        if item["status"] == "inserting" and item["attempt_id"] == attempt_id:
            return {"item_id": item_id, "status": "inserting", "attempt_id": attempt_id}
        if item["status"] != "pending":
            raise HTTPException(status_code=409, detail="Placement item cannot be started again")
        cursor = conn.execute(
            """UPDATE canva_placement_items SET status='inserting', attempt_id=?, started_at=?
               WHERE id=? AND placement_request_id=? AND status='pending'""",
            (attempt_id, now, item_id, request_id),
        )
        if cursor.rowcount != 1:
            raise HTTPException(status_code=409, detail="Placement item cannot be started again")
        conn.execute(
            "UPDATE canva_placement_requests SET status='processing', updated_at=? WHERE id=? AND status='claimed'",
            (now, request_id),
        )
    return {"item_id": item_id, "status": "inserting", "attempt_id": attempt_id}


def _safe_error(value: str | None) -> str | None:
    if not value:
        return None
    text = " ".join(str(value).replace("\r", " ").replace("\n", " ").split())
    if "http://" in text.lower() or "https://" in text.lower() or "bearer " in text.lower():
        return "Canva placement operation failed"
    return text[:500]


def record_item_result(
    *, request_id: str, item_id: str, attempt_id: str, status: str,
    error_code: str | None, error_message: str | None, session_token: str,
    design_id: str, canva_user_id: str, canva_brand_id: str,
) -> dict:
    if status not in {"placed", "failed"}:
        raise HTTPException(status_code=422, detail="Item result must be placed or failed")
    request = _authorize_session(
        request_id=request_id, session_token=session_token, design_id=design_id,
        canva_user_id=canva_user_id, canva_brand_id=canva_brand_id,
    )
    if request["status"] in FINAL_REQUEST_STATUSES:
        with get_db() as conn:
            item = conn.execute("SELECT * FROM canva_placement_items WHERE id=? AND placement_request_id=?", (item_id, request_id)).fetchone()
        if item and item["attempt_id"] == attempt_id and item["status"] == status:
            return {"item_id": item_id, "status": status, "attempt_id": attempt_id}
        raise HTTPException(status_code=409, detail="Placement request is already finished")
    with get_db() as conn:
        item = conn.execute(
            "SELECT * FROM canva_placement_items WHERE id=? AND placement_request_id=?",
            (item_id, request_id),
        ).fetchone()
        if not item:
            raise HTTPException(status_code=404, detail="Placement item not found")
        if item["attempt_id"] == attempt_id and item["status"] == status:
            return {"item_id": item_id, "status": status, "attempt_id": attempt_id}
        if item["status"] != "inserting" or item["attempt_id"] != attempt_id:
            raise HTTPException(status_code=409, detail="Placement result conflicts with the active attempt")
        now = _iso(_now())
        conn.execute(
            """UPDATE canva_placement_items SET status=?, completed_at=?, error_code=?, error_message=?
               WHERE id=? AND placement_request_id=? AND status='inserting' AND attempt_id=?""",
            (
                status, now, _safe_error(error_code), _safe_error(error_message),
                item_id, request_id, attempt_id,
            ),
        )
        conn.execute("UPDATE canva_placement_requests SET updated_at=? WHERE id=?", (now, request_id))
    return {"item_id": item_id, "status": status, "attempt_id": attempt_id}


def finish_placement(
    *, request_id: str, session_token: str, design_id: str,
    canva_user_id: str, canva_brand_id: str,
) -> dict:
    request = _authorize_session(
        request_id=request_id, session_token=session_token, design_id=design_id,
        canva_user_id=canva_user_id, canva_brand_id=canva_brand_id,
    )
    with get_db() as conn:
        if request["status"] not in FINAL_REQUEST_STATUSES:
            now = _iso(_now())
            conn.execute(
                """UPDATE canva_placement_items SET status='ambiguous', completed_at=?,
                   error_code='RESULT_NOT_REPORTED', error_message='Insertion result was not reported'
                   WHERE placement_request_id=? AND status='inserting'""",
                (now, request_id),
            )
            conn.execute(
                """UPDATE canva_placement_items SET status='skipped', completed_at=?,
                   error_code='NOT_ATTEMPTED', error_message='Item was not attempted'
                   WHERE placement_request_id=? AND status='pending'""",
                (now, request_id),
            )
            items = _load_items(conn, request_id)
            counts = _counts(items)
            if counts["placed"] == len(items) and items:
                final_status = "completed"
            elif counts["placed"]:
                final_status = "completed_with_errors"
            else:
                final_status = "failed"
            conn.execute(
                "UPDATE canva_placement_requests SET status=?, completed_at=?, updated_at=? WHERE id=?",
                (final_status, now, now, request_id),
            )
        else:
            items = _load_items(conn, request_id)
            counts = _counts(items)
            final_status = request["status"]
    return {"request_id": request_id, "status": final_status, "total": len(items), **counts}
