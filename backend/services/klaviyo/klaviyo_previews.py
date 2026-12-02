"""
Auto-captures a creative screenshot for Klaviyo email campaigns.

Klaviyo's API has no "give me a preview image" endpoint for email (the
campaign-message `image` relationship is push/SMS only — confirmed against
the live API). What it does have is the campaign's compiled template HTML
(`GET /templates/{id}/`), so we render that HTML with the same headless
Playwright browser already used for clone-detection screenshots
(see clone_detection_service.py::_take_screenshot) and screenshot it.

Cache key is the Klaviyo message id: uploads/klaviyo-previews/<message_id>.jpg
existing means "already captured" — never re-rendered.
"""
import logging
from pathlib import Path

import requests

PREVIEW_DIR = Path(__file__).parent.parent.parent / "uploads" / "klaviyo-previews"
PREVIEW_URL_PREFIX = "/uploads/klaviyo-previews"


def _template_html(template_id: str, headers: dict) -> str | None:
    try:
        resp = requests.get(
            f"https://a.klaviyo.com/api/templates/{template_id}/",
            headers=headers, timeout=25,
        )
        resp.raise_for_status()
        return resp.json().get("data", {}).get("attributes", {}).get("html") or None
    except Exception as e:
        logging.warning(f"[KlaviyoPreviews] Could not fetch template {template_id}: {e}")
        return None


def capture_campaign_previews(msg_metadata: dict, api_key: str, cap: int = 200) -> dict[str, str]:
    """
    For campaign entries in msg_metadata that have a template_id, ensure a
    cached screenshot exists (capturing up to `cap` new ones this call) and
    return {message_id: preview_url} for every message that has one —
    whether captured just now or already cached from a prior sync.
    """
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)

    candidates = {
        msg_id: meta["template_id"]
        for msg_id, meta in msg_metadata.items()
        if meta.get("template_id")
    }

    preview_map: dict[str, str] = {}
    to_capture: list[str] = []
    for msg_id in candidates:
        out_path = PREVIEW_DIR / f"{msg_id}.jpg"
        if out_path.exists():
            preview_map[msg_id] = f"{PREVIEW_URL_PREFIX}/{msg_id}.jpg"
        else:
            to_capture.append(msg_id)

    # ponytail: capped batch per sync run, converges over repeated daily
    #
    # syncs — swap for a background job queue if instant full backfill is
    # ever needed.
    to_capture = to_capture[:cap]
    if not to_capture:
        return preview_map

    headers = {
        "Authorization": f"Klaviyo-API-Key {api_key}",
        "accept": "application/json",
        "revision": "2026-04-15",
    }

    try:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            try:
                for msg_id in to_capture:
                    html = _template_html(candidates[msg_id], headers)
                    if not html:
                        continue
                    out_path = PREVIEW_DIR / f"{msg_id}.jpg"
                    page = browser.new_page(viewport={"width": 650, "height": 900})
                    try:
                        page.set_content(html, wait_until="networkidle", timeout=20000)
                        # Top-of-email "hero" fold only, not the whole scrolling page —
                        # matches how every email client shows a preview, and keeps the
                        # thumbnail/enlarge-modal aspect ratio sane for very long emails.
                        page.screenshot(path=str(out_path), full_page=False, type="jpeg", quality=80)
                        preview_map[msg_id] = f"{PREVIEW_URL_PREFIX}/{msg_id}.jpg"
                    except Exception as e:
                        logging.warning(f"[KlaviyoPreviews] Screenshot failed for {msg_id}: {e}")
                    finally:
                        page.close()
            finally:
                browser.close()
    except Exception as e:
        logging.error(f"[KlaviyoPreviews] Preview capture batch failed: {e}")

    return preview_map
