"""Ads (/v2/ads): every Meta campaign in the date range, with the ads inside it.

Numbers come from the same Meta read the old Ads page uses (get_campaign_issues:
spend, revenue, ROAS, CPA, CTR, frequency and the issue flags). Each good read
is kept, so when Meta can't be reached the page shows the last one and says
when it was read instead of going blank.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from typing import Any

import requests

from v2 import store
from v2.contract import Field, Source, row

PAGE = "ads"
KEEP = "ads-last-read"

_PROBLEM = {"critical", "high"}

FIELDS = [
    Field("status", "Delivery", "status", description="Running or paused in Meta."),
    Field("spend", "Spend", "currency", "sum"),
    Field("revenue", "Revenue", "currency", "sum", "Purchase value Meta reports for the ads."),
    Field("roas", "ROAS", "number", description="Revenue ÷ spend."),
    Field("purchases", "Purchases", "number", "sum"),
    Field("cpa", "Cost / purchase", "currency"),
    Field("ctr", "Click rate", "percent"),
    Field("cpc", "Cost / click", "currency"),
    Field("frequency", "Frequency", "number", description="How many times the same person saw it, on average."),
    Field("impressions", "Impressions", "number", "sum"),
    Field("clicks", "Clicks", "number", "sum"),
    Field("add_to_cart", "Add to cart", "number", "sum"),
    Field("daily_budget", "Daily budget", "currency", "sum"),
    Field("efficiency", "Spend vs result"),
    Field("adset", "Ad set"),
    Field("landing_page", "Landing page", "url"),
    Field("image", "Creative", "image"),
]

_EFFICIENCY = {"LOW_SPEND_HIGH_PERF": "Small spend, strong result", "HIGH_SPEND_LOW_PERF": "Big spend, weak result", "NORMAL": ""}

# What to do about each Meta flag. Shown as the task's checklist.
_FIX = {
    "ZERO_PURCHASES": ["Open the ad in Ads Manager and check the pixel fired a purchase on a test order", "If tracking works, pause the ad set and move its budget to one that sells"],
    "AUDIENCE_MISMATCH": ["Look at where the clicks land: does the page show what the ad shows?", "Narrow the audience or change the landing page to the exact collection in the ad"],
    "LOW_ROAS": ["Compare with the best campaign this month: audience, creative, offer", "Cut the daily budget until ROAS is back above 1.5x"],
    "HIGH_CPA": ["Find the ad with the highest cost per purchase and pause it", "Test a new creative for the same audience"],
    "FATIGUE_RISK": ["Swap in a fresh creative; the same people have seen this one too often", "Or widen the audience"],
    "LOW_CTR": ["Change the first image or video frame and the first line of text", "Check the ad shows the product and price clearly"],
    "LOW_INTENT": ["People click but don't add to cart: check price, sizes and stock on the landing page"],
}


def _range(start: str | None, end: str | None) -> tuple[str, str]:
    e = date.fromisoformat(end) if end else date.today()
    s = date.fromisoformat(start) if start else e - timedelta(days=29)
    return s.isoformat(), e.isoformat()


def _read(start: str, end: str) -> tuple[dict[str, Any] | None, str]:
    """Meta's answer and why it failed ("" when it worked)."""
    from services.ads.meta_ads_service import get_campaign_issues

    for attempt in range(2):
        try:
            return get_campaign_issues(start, end), ""
        except (requests.Timeout, requests.ConnectionError):
            if attempt == 0:
                continue  # Retry a transient failure once; never retry mutations.
            return None, "Meta did not respond after two attempts. Try Refresh again shortly."
        except Exception:
            # HTTP exception strings can include access tokens. Never render them.
            return None, "Meta could not return campaign data. Check the connection and account access."
    return None, "Meta could not be reached."


def _findings(issues: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [{
        "key": i.get("code", "").lower(), "label": i.get("label", ""),
        "severity": "problem" if i.get("severity") in _PROBLEM else "attention",
        "message": i.get("detail", ""), "source": "Meta", "fix": _FIX.get(i.get("code", ""), []),
        "human": "Pausing or changing budget is the ads owner's call.",
    } for i in issues or []]


def _review(item: dict[str, Any], findings: list[dict[str, Any]], flagged_ads: int = 0) -> dict[str, Any] | None:
    good = [f"{p.get('label')}: {p.get('detail')}" for p in item.get("positives") or []]
    if not good and not findings and not flagged_ads:
        return None
    bad = [f["message"] for f in findings]
    if flagged_ads:
        bad.append(f"{flagged_ads} ad{'s' if flagged_ads != 1 else ''} inside {'have' if flagged_ads != 1 else 'has'} something to fix.")
    tone = "bad" if any(f["severity"] == "problem" for f in findings) else "warn" if bad else "good"
    verdict = {"bad": "Losing money as it runs.", "warn": "Works, with something to fix.", "good": "Doing well."}[tone]
    if findings and findings[0]["fix"]:
        nxt = findings[0]["fix"][0]
    else:
        nxt = "Open the ads inside and fix the flagged ones." if flagged_ads else "Keep it running and watch ROAS."
    return {"verdict": verdict, "tone": tone, "good": good, "wrong": bad, "next": nxt}


def _numbers(x: dict[str, Any]) -> dict[str, Any]:
    return {k: x.get(k) for k in ("spend", "revenue", "roas", "purchases", "cpa", "ctr", "cpc", "frequency", "impressions", "clicks", "add_to_cart")}


def _rows(data: dict[str, Any]) -> list[dict[str, Any]]:
    out = []
    for c in data.get("campaigns") or []:
        cid = f"c:{c.get('id') or c.get('name')}"
        status = str(c.get("status") or "").title()
        findings = _findings(c.get("issues"))
        out.append(row(cid, {
            "name": c.get("name"), "status": status, **_numbers(c), "daily_budget": c.get("daily_budget") or None,
            "efficiency": _EFFICIENCY.get(c.get("efficiency_tag") or "", ""),
        }, group="active" if status == "Active" else "paused", title=c.get("name"), subtitle=f"{status} campaign",
            findings=findings, review=_review(c, findings, sum(1 for a in c.get("ads") or [] if a.get("issues")))))
        for a in c.get("ads") or []:
            af = _findings(a.get("issues"))
            out.append(row(f"a:{a.get('id')}", {
                "name": a.get("name"), "status": str(a.get("effective_status") or "").title(), **_numbers(a),
                "adset": a.get("adset_name") or "", "landing_page": a.get("landing_page_url") or "", "image": a.get("thumbnail_url") or "",
            }, parent_id=cid, group="active" if status == "Active" else "paused", title=a.get("name"),
                subtitle=a.get("adset_name") or "Ad", findings=af, review=_review(a, af)))
    return out


def load(start: str | None = None, end: str | None = None, **_: Any) -> dict[str, Any]:
    s, e = _range(start, end)
    data, error = _read(s, e)
    cache_key = f"{KEEP}:{s}:{e}"
    note = ""
    read_at = ""
    failed = not isinstance(data, dict) or not isinstance(data.get("campaigns"), list)
    if not failed:
        read_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
        store.save_workspace(cache_key, {"data": data, "read_at": read_at, "start": s, "end": e}, by="ads page")
    else:
        kept = store.get_workspace(KEEP, None)
        data, read_at = kept.get("data"), kept.get("read_at", "")
        # Meta is down: the stored days for exactly these dates beat an older read of other dates.
        try:
            from v2 import history

            stored = history.ads_from_history(s, e)
        except Exception:
            stored = None
        if stored and (not data or (kept.get("start"), kept.get("end")) != (s, e)):
            data, read_at = stored, history.last_ok("ads-history") or ""
            note = f"Meta could not be reached, so these are the totals stored from daily syncs (last sync {read_at[:16].replace('T', ' ')} UTC). Flags and per-ad detail need Meta. Reason: {error}"
        elif data:
            span = f", for {kept.get('start')} to {kept.get('end')}" if (kept.get("start"), kept.get("end")) != (s, e) else ""
            note = f"Meta could not be reached, so these are the numbers read on {read_at[:16].replace('T', ' ')} UTC{span}. Reason: {error}"
    rows = _rows(data or {})
    summary = (data or {}).get("summary") or {}
    return {
        "fields": [f.to_dict() for f in FIELDS],
        "rows": rows,
        "meta": {
            "start": s, "end": e,
            "groups": [{"key": "active", "label": "Running"}, {"key": "paused", "label": "Paused"}],
            "last_synced_at": read_at or None,
            "data_error": failed,
            "notice": note,
            "wasted_spend": summary.get("wasted_spend"),
        },
    }


SOURCE = Source(key=PAGE, section="ads", load=load)


def _self_check() -> None:
    fake = {"campaigns": [{"id": "1", "name": "Spring", "status": "ACTIVE", "spend": 10, "revenue": 0, "purchases": 0,
                           "issues": [{"code": "ZERO_PURCHASES", "severity": "critical", "label": "Zero Purchases", "detail": "$10 spent"}],
                           "positives": [], "ads": [{"id": "9", "name": "Video", "effective_status": "PAUSED", "issues": []}]}]}
    rows = _rows(fake)
    assert [r["id"] for r in rows] == ["c:1", "a:9"]
    assert rows[1]["parent_id"] == "c:1" and rows[0]["group"] == "active"
    assert rows[0]["findings"][0]["severity"] == "problem" and rows[0]["findings"][0]["fix"]
    assert rows[0]["review"]["tone"] == "bad"
    quiet = {"campaigns": [{"id": "2", "name": "Fall", "status": "PAUSED", "issues": [], "ads": [{"id": "8", "name": "A", "issues": [{"code": "LOW_CTR", "severity": "low", "label": "Low CTR", "detail": "0.2%"}]}]}]}
    assert _rows(quiet)[0]["review"]["tone"] == "warn" and _rows(quiet)[0]["group"] == "paused"
    print("ok")


if __name__ == "__main__":
    _self_check()
