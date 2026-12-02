"""Attribution models over the full Shopify customer journey.

last_non_direct  - Shopify's "Last non-direct click": walk the journey backwards
                   and credit the first visit that is not a direct hit. If the
                   whole journey is direct, the order is Direct.
last_click       - credit the final visit, direct included (what the earlier
                   workbooks used).
first_click      - credit the first visit.
linear           - split credit equally across every visit.

Channel names follow Shopify's own labels (Google Ads, Klaviyo, Meta Ads,
ChatGPT, ...) so the output lines up with the Attribution screen.
"""
import glob
import json
import os
from collections import defaultdict

import os  # noqa: E402
import sys  # noqa: E402
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paths  # noqa: E402


HERE = os.path.dirname(os.path.abspath(__file__))
# journeys2 is the complete 24-orders x 40-moments pass; journeys was the first
# 9 x 100 attempt that timed out at page 37.
JDIR = paths.cache_dir("shopdata", "journeys2")

DIRECT = "Direct"
NONE = "Unattributed"


def _u(visit):
    return visit.get("utmParameters") or {}


def is_direct(visit):
    src = (visit.get("source") or "").strip().lower()
    u = _u(visit)
    # A visit is direct only when there is no referrer and no campaign tagging.
    if u.get("source") or u.get("medium") or u.get("campaign"):
        return False
    return src in ("direct", "", "none", "an unknown source")


def channel(visit):
    """Shopify-style label for one visit."""
    if visit is None:
        return NONE
    u = _u(visit)
    us = (u.get("source") or "").strip()
    um = (u.get("medium") or "").strip().lower()
    usl = us.lower()
    src = (visit.get("source") or "").strip()
    srcl = src.lower()
    stype = (visit.get("sourceType") or "").strip().upper()
    ref = (visit.get("referrerUrl") or "").lower()
    paid = ("cpc", "ppc", "paid", "paid_social", "paidsocial")

    # --- paid social
    if usl in ("meta", "facebook", "instagram") and um in paid:
        return "Meta Ads"
    if ("facebook.com" in ref or "instagram.com" in ref) and um in paid:
        return "Meta Ads"
    if usl == "pinterest" and um in paid:
        return "Pinterest Ads"
    if usl == "pinterest" or srcl == "pinterest" or "pinterest.com" in ref:
        return "Pinterest"

    # --- paid search
    if usl == "google" and um in paid:
        return "Google Ads"
    if usl == "bing" and um in paid:
        return "Microsoft Ads"
    if "nabu_bing" in um or "nabu" in usl:
        return "Microsoft Ads"

    # --- email / sms
    if usl == "shopify_email" or stype == "NEWSLETTER":
        return "Shopify Email"
    if um == "email" or srcl == "email":
        return "Klaviyo"
    if um == "sms":
        return "SMS"

    # --- affiliate / partner networks
    if "dgtrk" in ref or usl.startswith("impact") or "impact" in usl:
        return "Impact Ads"
    # Capital One Shopping, SimplyCodes and the rest of the coupon sites run
    # through the Impact affiliate network, which is what Shopify labels them.
    if any(k in ref or k in srcl for k in
           ("capitaloneshopping", "simplycodes", "discountcodes", "modesens",
            "honey", "retailmenot", "slickdeals", "dgtrk")):
        return "Impact Ads"

    # --- AI assistants
    if "chatgpt" in usl or "chatgpt" in srcl or "chatgpt" in ref:
        return "ChatGPT"
    if "perplexity" in srcl or "perplexity" in ref:
        return "Perplexity"
    if any(k in srcl or k in ref for k in ("gemini", "copilot", "claude.ai")):
        return "AI Assistants"

    # --- shop surfaces
    if usl == "shop_campaigns":
        return "Shop Campaigns"
    if usl == "shop_app" or srcl == "shop" or "shop.app" in ref or "shopify.com" in ref:
        return "Shop"

    # --- organic / earned
    if stype == "SEO" or src in ("Google", "Bing", "Yahoo", "DuckDuckGo", "Ecosia") \
            or "googlequicksearchbox" in srcl:
        if src in ("Bing", "Yahoo"):
            return "Bing"
        if src == "DuckDuckGo":
            return "DuckDuckGo"
        return "Google"
    if "facebook.com" in ref or "instagram.com" in ref:
        return "Facebook"
    if is_direct(visit):
        return DIRECT
    if ref or src:
        return "Other Referral"
    return DIRECT


def load_journeys():
    """order gid -> ordered list of visits (oldest first)."""
    out = {}
    files = sorted(glob.glob(os.path.join(JDIR, "j_*.json")))
    for fp in files:
        data = json.load(open(fp, encoding="utf-8"))
        for n in data["nodes"]:
            j = n.get("customerJourneySummary") or {}
            edges = (j.get("moments") or {}).get("edges") or []
            visits = [e["node"] for e in edges if e.get("node")]
            visits = [v for v in visits if v.get("occurredAt")]
            visits.sort(key=lambda v: v["occurredAt"])
            out[n["id"]] = {
                "name": n.get("name"),
                "visits": visits,
                "count": (j.get("momentsCount") or {}).get("count"),
                "ready": j.get("ready"),
            }
    return out, len(files)


def last_non_direct(visits):
    if not visits:
        return NONE
    for v in reversed(visits):
        if not is_direct(v):
            return channel(v)
    return DIRECT


def last_click(visits):
    return channel(visits[-1]) if visits else NONE


def first_click(visits):
    return channel(visits[0]) if visits else NONE


def linear(visits):
    """-> {channel: weight} summing to 1.0"""
    if not visits:
        return {NONE: 1.0}
    w = defaultdict(float)
    share = 1.0 / len(visits)
    for v in visits:
        w[channel(v)] += share
    return dict(w)
