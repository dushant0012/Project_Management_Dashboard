"""Small Shopify Admin GraphQL client for Pick Desk.

Credentials come from store_credentials. A missing or rejected token is renewed
using the app it belongs to, with fallback to other credentials for the same shop.
"""
from __future__ import annotations

from typing import Any, Callable

from .shopify_ingest import STORE_NAMES


class ShopifyError(RuntimeError):
    pass


def credential_candidates(store: str) -> list[dict]:
    from services.shopify_service import get_store_credential_candidates
    candidates = [creds for creds in get_store_credential_candidates(STORE_NAMES[store]) if creds.get("shop_domain")]
    if not candidates:
        raise ShopifyError(f"{STORE_NAMES[store]}: no Shopify store credentials configured")
    shop_domain = candidates[0]["shop_domain"].casefold()
    return [creds for creds in candidates if (creds.get("shop_domain") or "").casefold() == shop_domain]


def store_readiness(store: str) -> dict:
    """What is set up for a store, without exposing any secret."""
    try:
        creds = credential_candidates(store)[0]
    except Exception:
        return {"credentials": False, "token": False, "webhook_secret": False}
    return {"credentials": True, "token": bool(str(creds.get("access_token") or "").strip()),
            "webhook_secret": bool(str(creds.get("client_secret") or "").strip())}


def graphql(store: str, query: str, variables: dict | None = None, *, post: Callable[..., Any] | None = None,
            timeout: int = 30) -> dict:
    """Retry a rejected token with a fresh token from the same app, then try fallback credentials."""
    import requests
    from config import settings as app_settings
    from services.shopify_service import _mark_credential_auth_failed, refresh_token
    post = post or requests.post
    name = STORE_NAMES[store]
    rejected: set[str] = set()
    for creds in credential_candidates(store):
        version = creds.get("api_version") or app_settings.SHOPIFY_API_VERSION
        url = f"https://{creds['shop_domain']}/admin/api/{version}/graphql.json"
        for renew in (False, True):
            token = refresh_token(name, credentials=creds) if renew else creds.get("access_token")
            token = (token or "").strip()
            if not token:
                continue
            if token in rejected:
                _mark_credential_auth_failed({**creds, "access_token": token})
                continue
            resp = post(url, json={"query": query, "variables": variables or {}}, timeout=timeout,
                        headers={"X-Shopify-Access-Token": token, "Content-Type": "application/json"})
            if resp.status_code == 401:
                rejected.add(token)
                _mark_credential_auth_failed({**creds, "access_token": token})
                continue
            if resp.status_code != 200:
                raise ShopifyError(f"{name}: Shopify answered {resp.status_code}")
            body = resp.json()
            if body.get("errors"):
                raise ShopifyError(f"{name}: {str(body['errors'])[:300]}")
            return body.get("data") or {}
    raise ShopifyError(f"{name}: Shopify authentication failed after automatic renewal. Check the Shopify app installation and client credentials.")
