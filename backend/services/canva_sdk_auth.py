"""Verification for Canva-issued Apps SDK user and design JWTs."""
from __future__ import annotations

import json
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass

import jwt
from fastapi import HTTPException, Request

from config import settings

_JWKS_CACHE_SECONDS = 3600
_JWKS_LOCK = threading.Lock()
_jwks_cache: tuple[float, dict] | None = None
_ALGORITHMS = ("RS256",)


@dataclass(frozen=True)
class CanvaIdentity:
    user_id: str
    brand_id: str


def _load_jwks(*, force: bool = False) -> dict:
    global _jwks_cache
    now = time.monotonic()
    with _JWKS_LOCK:
        if not force and _jwks_cache and now - _jwks_cache[0] < _JWKS_CACHE_SECONDS:
            return _jwks_cache[1]
        request = urllib.request.Request(
            settings.CANVA_JWKS_URL,
            headers={"Accept": "application/json"},
            method="GET",
        )
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                payload = json.loads(response.read().decode("utf-8"))
        except (urllib.error.URLError, TimeoutError, ValueError) as exc:
            raise HTTPException(status_code=503, detail="Canva authentication is temporarily unavailable") from exc
        if not isinstance(payload, dict) or not isinstance(payload.get("keys"), list):
            raise HTTPException(status_code=503, detail="Canva authentication is temporarily unavailable")
        _jwks_cache = (now, payload)
        return payload


def _verification_key(token: str):
    try:
        header = jwt.get_unverified_header(token)
    except jwt.PyJWTError as exc:
        raise HTTPException(status_code=401, detail="Invalid Canva token") from exc
    kid = header.get("kid")
    algorithm = header.get("alg")
    if not kid or algorithm not in _ALGORITHMS:
        raise HTTPException(status_code=401, detail="Invalid Canva token")

    for force in (False, True):
        jwks = _load_jwks(force=force)
        key_data = next((key for key in jwks["keys"] if key.get("kid") == kid), None)
        if key_data:
            try:
                return jwt.algorithms.RSAAlgorithm.from_jwk(json.dumps(key_data))
            except (ValueError, TypeError) as exc:
                raise HTTPException(status_code=401, detail="Invalid Canva token") from exc
    raise HTTPException(status_code=401, detail="Invalid Canva token")


def verify_canva_token(token: str) -> dict:
    """Verify signature, time bounds and app audience for a Canva JWT."""
    if not token or len(token) > 16_384:
        raise HTTPException(status_code=401, detail="Invalid Canva token")
    try:
        return jwt.decode(
            token,
            _verification_key(token),
            algorithms=list(_ALGORITHMS),
            audience=settings.CANVA_APP_ID,
            options={"require": ["exp", "aud"]},
        )
    except jwt.PyJWTError as exc:
        raise HTTPException(status_code=401, detail="Invalid or expired Canva token") from exc


def verify_canva_user_token(token: str) -> CanvaIdentity:
    payload = verify_canva_token(token)
    user_id = str(payload.get("userId") or "").strip()
    brand_id = str(payload.get("brandId") or "").strip()
    if not user_id or not brand_id:
        raise HTTPException(status_code=401, detail="Invalid Canva user token")
    return CanvaIdentity(user_id=user_id, brand_id=brand_id)


def verify_canva_design_token(token: str) -> str:
    payload = verify_canva_token(token)
    design_id = str(payload.get("designId") or "").strip()
    if not design_id:
        raise HTTPException(status_code=401, detail="Invalid Canva design token")
    return design_id


def get_canva_sdk_identity(request: Request) -> CanvaIdentity:
    authorization = request.headers.get("Authorization", "")
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise HTTPException(status_code=401, detail="Canva authentication required")
    return verify_canva_user_token(token.strip())


def clear_canva_jwks_cache() -> None:
    """Test helper; production code relies on bounded automatic caching."""
    global _jwks_cache
    with _JWKS_LOCK:
        _jwks_cache = None
