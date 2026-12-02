"""
CAPTCHA and bot-protection checks for storefront pages and suspicious sites.
"""
from __future__ import annotations

from datetime import datetime
import json
import re
from typing import Any
from urllib.parse import urljoin

import httpx

from database import get_db


STORE_DOMAINS = {
    "tdo": "https://www.thedressoutlet.com",
    "wdo": "https://www.wholesaledressoutlet.com",
    "kos": "https://www.discountdresses.com",
    "im": "https://www.immediateapparel.com",
}

PAGE_PATHS = {
    "home": "/",
    "login": "/account/login",
    "register": "/account/register",
    "cart": "/cart",
    "contact": "/pages/contact-us",
    "challenge": "/challenge",
}

CAPTCHA_PATTERNS = {
    "recaptcha": [
        "google.com/recaptcha",
        "www.google.com/recaptcha",
        "g-recaptcha",
        "grecaptcha",
        "recaptcha/api.js",
    ],
    "hcaptcha": [
        "hcaptcha.com",
        "h-captcha",
        "js.hcaptcha.com",
    ],
    "turnstile": [
        "challenges.cloudflare.com",
        "cf-turnstile",
        "turnstile",
    ],
    "shopify_challenge": [
        "shopify-challenge",
        "/challenge",
        "shopify captcha",
    ],
    "generic": [
        "captcha",
        "verify you are human",
        "not a robot",
        "human verification",
        "bot protection",
        "security check",
    ],
}


def detect_captcha(html: str, final_url: str = "") -> dict[str, Any]:
    """Return detected CAPTCHA providers/evidence from rendered or raw HTML."""
    lower = (html or "").lower()
    final_lower = (final_url or "").lower()
    matches: list[dict[str, str]] = []

    for provider, patterns in CAPTCHA_PATTERNS.items():
        for pattern in patterns:
            if pattern in lower or pattern in final_lower:
                matches.append({"provider": provider, "evidence": pattern})

    providers = []
    evidence = []
    for match in matches:
        if match["provider"] not in providers:
            providers.append(match["provider"])
        if match["evidence"] not in evidence:
            evidence.append(match["evidence"])

    return {
        "captcha_present": bool(matches),
        "provider": ", ".join(providers),
        "evidence": ", ".join(evidence[:8]),
        "matches": matches,
    }


def detect_forms(html: str) -> dict[str, bool]:
    """Detect login/payment/account forms that increase phishing risk."""
    lower = (html or "").lower()
    return {
        "login_form_found": bool(re.search(r'type=["\']password["\']|name=["\']password["\']|/account/login|customer_login', lower)),
        "email_field_found": bool(re.search(r'type=["\']email["\']|name=["\']email["\']', lower)),
        "payment_form_found": any(token in lower for token in [
            "cardnumber", "card-number", "cc-number", "credit card", "payment", "billing",
            "checkout", "stripe", "paypal", "shopify_pay",
        ]),
    }


def fetch_page_security_details(url: str, use_browser: bool = False, timeout: int = 12) -> dict[str, Any]:
    """Fetch a page and return security evidence used by CAPTCHA/phishing checks."""
    details: dict[str, Any] = {
        "url": url,
        "final_url": url,
        "status_code": None,
        "page_title": "",
        "meta_description": "",
        "captcha_present": False,
        "captcha_provider": "",
        "captcha_evidence": "",
        "login_form_found": False,
        "email_field_found": False,
        "payment_form_found": False,
        "html_preview": "",
        "fetch_error": "",
    }

    html = ""
    try:
        with httpx.Client(follow_redirects=True, timeout=timeout, headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        }) as client:
            resp = client.get(url)
            details["status_code"] = resp.status_code
            details["final_url"] = str(resp.url)
            html = resp.text or ""
    except Exception as exc:
        details["fetch_error"] = str(exc)

    if use_browser:
        try:
            from playwright.sync_api import sync_playwright
            with sync_playwright() as p:
                browser = p.chromium.launch(headless=True)
                page = browser.new_page(viewport={"width": 1280, "height": 800})
                page.goto(url, timeout=20000, wait_until="domcontentloaded")
                page.wait_for_timeout(2500)
                details["final_url"] = page.url
                html = page.content()
                browser.close()
        except Exception as exc:
            if not details["fetch_error"]:
                details["fetch_error"] = f"browser fallback failed: {exc}"

    lower = html.lower()
    title_match = re.search(r"<title[^>]*>(.*?)</title>", html, re.I | re.S)
    if title_match:
        details["page_title"] = re.sub(r"\s+", " ", title_match.group(1)).strip()[:220]

    meta_match = re.search(
        r'<meta[^>]+(?:name|property)=["\'](?:description|og:description)["\'][^>]+content=["\']([^"\']+)["\']',
        html,
        re.I,
    )
    if meta_match:
        details["meta_description"] = meta_match.group(1).strip()[:320]

    captcha = detect_captcha(lower, details["final_url"])
    forms = detect_forms(lower)
    details.update({
        "captcha_present": captcha["captcha_present"],
        "captcha_provider": captcha["provider"],
        "captcha_evidence": captcha["evidence"],
        "captcha_matches": captcha["matches"],
        "html_preview": re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", html)).strip()[:500],
    })
    details.update(forms)
    return details


def check_store_captcha(store_name: str = "tdo", use_browser: bool = False) -> list[dict[str, Any]]:
    """Check standard storefront pages, save results, and return latest rows."""
    store = store_name.lower()
    if store not in STORE_DOMAINS:
        raise ValueError(f"Unknown store: {store_name}")

    base_url = STORE_DOMAINS[store].rstrip("/")
    checked_at = datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")
    results = []

    for page_type, path in PAGE_PATHS.items():
        url = urljoin(base_url + "/", path.lstrip("/"))
        details = fetch_page_security_details(url, use_browser=use_browser)
        row = {
            "store_name": store,
            "page_type": page_type,
            "url": url,
            "final_url": details["final_url"],
            "status_code": details["status_code"],
            "captcha_present": bool(details["captcha_present"]),
            "provider": details["captcha_provider"],
            "evidence": details["captcha_evidence"],
            "checked_at": checked_at,
            "raw_details": details,
        }
        results.append(row)

    with get_db() as conn:
        conn.execute("DELETE FROM security_captcha_checks WHERE store_name = ?", (store,))
        for row in results:
            conn.execute("""
                INSERT INTO security_captcha_checks
                    (store_name, page_type, url, final_url, status_code, captcha_present, provider, evidence, raw_details, checked_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (
                row["store_name"],
                row["page_type"],
                row["url"],
                row["final_url"],
                row["status_code"],
                1 if row["captcha_present"] else 0,
                row["provider"],
                row["evidence"],
                json.dumps(row["raw_details"]),
                row["checked_at"],
            ))

    return results


def get_latest_captcha_status(store_name: str = "tdo") -> dict[str, Any]:
    store = store_name.lower()
    with get_db() as conn:
        rows = conn.execute("""
            SELECT store_name, page_type, url, final_url, status_code, captcha_present,
                   provider, evidence, raw_details, checked_at
            FROM security_captcha_checks
            WHERE store_name = ?
            ORDER BY checked_at DESC, id ASC
        """, (store,)).fetchall()

    pages = []
    latest_checked = None
    for row in rows:
        if latest_checked is None:
            latest_checked = row["checked_at"]
        pages.append({
            "store_name": row["store_name"],
            "page_type": row["page_type"],
            "url": row["url"],
            "final_url": row["final_url"],
            "status_code": row["status_code"],
            "captcha_present": bool(row["captcha_present"]),
            "provider": row["provider"] or "",
            "evidence": row["evidence"] or "",
            "checked_at": row["checked_at"],
        })

    protected_count = sum(1 for p in pages if p["captcha_present"])
    return {
        "store_name": store,
        "last_checked": latest_checked,
        "protected_pages": protected_count,
        "unprotected_pages": max(0, len(pages) - protected_count),
        "pages": pages,
    }
