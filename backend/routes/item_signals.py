"""Signals on any item (Grok's "lights, flags and tags"): a traffic light, flags, a stage icon and tags.

One store for every page that shows them — Task Management, Audit Template / Google health, the health
pages, Product Sync and the Onboarding Tracker — kept in item_overrides (field 'signals') under the
page's scope and the item's own key, so the bots' sheets are never touched. Who may see / change them
follows the page's own section.
"""
from __future__ import annotations

import json
import re

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from auth import check_section_access, get_current_user
from database import get_db

router = APIRouter(prefix="/api/signals", tags=["Signals"])

LIGHTS = {"green", "yellow", "red", "grey"}
MAX_PICKS, MAX_TAG = 12, 40
# scope -> the section whose view / edit access its signals follow
SECTIONS = {
    "tasks": "task_management", "task_template": "task_management", "audit": "audit", "onboarding": "onboarding_tracker", "product_sync": "products",
    "ops_health:inventory": "products", "ops_health:customer_service": "customer_service", "ops_health:listings": "product_errors",
    "ops_health:returns": "returns", "ops_health:vendor_tracker": "product_errors", "ops_health:incoming_batch": "product_errors", "ops_health:missing_items": "product_errors",
    "ops_health:listing_queue": "product_errors", "ops_health:vendor_coverage": "product_errors", "ops_health:product_listing": "product_errors", "ops_health:verified_sources": "product_errors",
    "ops_health:ads_campaigns": "ads", "ops_health:ads_adsets": "ads", "ops_health:ads_ads": "ads", "ops_health:ads_live_conversions": "ads", "ops_health:ads_order_tracking": "ads", "ops_health:shipstation_exceptions": "shipstation_exceptions", "ops_health:order_shipping": "shipstation_exceptions", "ops_health:order_shipping_requests": "shipstation_exceptions", "ops_health:order_shipping_exceptions": "shipstation_exceptions",
    "ops_health:order_shipping_vchecks": "shipstation_exceptions", "ops_health:order_shipping_vendors": "shipstation_exceptions", "ops_health:order_shipping_runs": "shipstation_exceptions", "ops_health:order_shipping_ignore": "shipstation_exceptions",
    "ops_health:seo_issues": "seo", "ops_health:seo_pages": "seo", "ops_health:seo_sitemaps": "seo", "ops_health:seo_enhancements": "seo", "ops_health:google_listing_health": "product_errors", "ops_health:klaviyo_overview": "email", "ops_health:oos": "customer_service", "ops_health:images": "products",
}


def _section(scope: str, user: dict, edit: bool) -> None:
    if scope == "ops_health:pick_desk":  # Pick Desk follows its own pick_desk.* permissions
        from routes.pick_desk import has_level
        if not has_level(user, "lead" if edit else "picker"):
            raise HTTPException(403, "Access denied for section: pick_desk")
        return
    section = SECTIONS.get(scope)
    if not section:
        raise HTTPException(404, "No such page")
    if not check_section_access(user, section, need_edit=edit):
        raise HTTPException(403, f"Access denied for section: {section}")


def clean(raw) -> dict:
    if not isinstance(raw, dict):
        raise HTTPException(422, "signals must be an object")
    light = str(raw.get("light") or "")
    if light and light not in LIGHTS:
        raise HTTPException(422, "light must be green, yellow, red or grey")
    out: dict = {"light": light, "auto": bool(raw.get("auto"))}
    for field in ("flags", "tags"):
        items = raw.get(field) or []
        if not isinstance(items, list) or len(items) > MAX_PICKS:
            raise HTTPException(422, f"{field} must be a list of at most {MAX_PICKS}")
        picked = []
        for item in items:
            text = " ".join(str(item).split())[:MAX_TAG]
            if text and text not in picked:
                picked.append(text)
        out[field] = picked
    out["stage"] = " ".join(str(raw.get("stage") or "").split())[:MAX_TAG]
    return out


class SignalsIn(BaseModel):
    key: str
    signals: dict


@router.get("/{scope}")
def read_signals(scope: str, user: dict = Depends(get_current_user)):
    _section(scope, user, edit=False)
    with get_db() as conn:
        rows = conn.execute("SELECT item_key, value FROM item_overrides WHERE scope = ? AND field = 'signals'", (scope,)).fetchall()
    return {"can_edit": check_section_access(user, SECTIONS[scope], need_edit=True),
            "items": {row["item_key"]: json.loads(row["value"]) for row in rows}}


@router.put("/{scope}")
def save_signals(scope: str, payload: SignalsIn, user: dict = Depends(get_current_user)):
    _section(scope, user, edit=True)
    key = payload.key.strip()
    if not key or len(key) > 200 or not re.fullmatch(r"[^\s].*", key):
        raise HTTPException(422, "key must be 1-200 characters")
    signals = clean(payload.signals)
    empty = not (signals["light"] or signals["flags"] or signals["stage"] or signals["tags"])
    who = user.get("name") or user.get("email") or str(user.get("id"))
    with get_db(write=True) as conn:
        if empty:
            conn.execute("DELETE FROM item_overrides WHERE scope = ? AND item_key = ? AND field = 'signals'", (scope, key))
        else:
            conn.execute(
                "INSERT INTO item_overrides (scope, item_key, field, value, updated_by, updated_at) VALUES (?, ?, 'signals', ?, ?, CURRENT_TIMESTAMP) "
                "ON CONFLICT(scope, item_key, field) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
                (scope, key, json.dumps(signals), who))
    return {"key": key, "signals": signals}


if __name__ == "__main__":  # self-check, from backend/: python -m routes.item_signals
    assert clean({"light": "red", "flags": ["🔥 Urgent", "🔥 Urgent"], "stage": "🚀 Live", "tags": [" TDO "]}) == \
        {"light": "red", "auto": False, "flags": ["🔥 Urgent"], "stage": "🚀 Live", "tags": ["TDO"]}
    for bad in ({"light": "blue"}, {"flags": "x"}, []):
        try:
            clean(bad)
        except HTTPException as exc:
            assert exc.status_code == 422
        else:
            raise AssertionError(bad)
    print("item_signals ok")
